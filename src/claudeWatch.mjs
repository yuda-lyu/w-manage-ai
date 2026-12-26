import fs from 'fs'
import path from 'path'
import isestr from 'wsemi/src/isestr.mjs'
import isobj from 'wsemi/src/isobj.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import isPidAlive from 'wsemi/src/isPidAlive.mjs'
import delay from 'wsemi/src/delay.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import getTrace from 'wsemi/src/getTrace.mjs'
import { getClaudePaths } from './claudePaths.mjs'
import { writeTextAtomic } from './claudeStore.mjs'
import { isLockBusyCode, RELEASE_RETRIES, RELEASE_WAIT_MS } from './dirLock.mjs'


//一台一個監看者之登錄(R9): <slotsRoot>/_watch.json為登錄, _watch.stop為停止請求, _watch.lock為保護登錄「讀-判斷-寫」之短暫互斥(資料夾鎖, 同步取得, 臨界區內無await)
//維持登入之監看者(claudeKeep.mjs --interval, R18)另用一組檔名(KEEP_WATCH_NAME: _keep.json、_keep.stop、_keep.lock): 以p.watchName指定, 未給者為自動輪換者之_watch
//臨界區為同步之毫秒級讀寫, 殘留判定10秒已寬; 等候上限須大於殘留判定(標記與鎖(d)): 持有者被強制結束而留下鎖時, 殘留判定期間內起跑或心跳者等到它被判殘留並接手, 不先等候逾時
let GUARD_STALE_MS = 10000
let GUARD_WAIT_MS = 15000
let MODES = ['until-switched', 'forever', 'keep']
let KEEP_WATCH_NAME = '_keep'


//STOP_WAIT_MS, 停止監看者時等候之上限: 監看者若正在換新, 處理完該帳號才停止, 故須大於其最長處理時間(claudeKeep之ACCOUNT_MAX_MS)並留餘裕(監看者隔stopPollMs才查一次停止請求)
let STOP_WAIT_MS = 120000


//GUARD_QUICK, 互斥剛被釋放或殘留已搬走時, 不等候即重試之次數上限(整次取得合計); 用完者照被占用等候, 並受等候上限約束
let GUARD_QUICK = 3


let watchFile = (p, ext) => path.join(p.slotsRoot, `${p.watchName ?? '_watch'}.${ext}`)
let fpWatch = (p) => watchFile(p, 'json')
let fpStop = (p) => watchFile(p, 'stop')
let dirGuard = (p) => watchFile(p, 'lock')


//sleepSync, 同步等待毫秒(wsemi delay之同步模式; 只用於毫秒級之互斥重試, 期間阻塞事件迴圈)
let sleepSync = (ms) => delay(ms, { useSync: true })


//mtimeOf, 資料夾之修改時間; 不存在回傳undefined, 查不到(如暫時被占用)回傳null
let mtimeOf = (dir) => {
    try {
        return fs.statSync(dir).mtimeMs
    }
    catch (err) {
        return err.code === 'ENOENT' ? undefined : null
    }
}


//acquireGuard, 同步取得登錄互斥; 殘留(資料夾時間逾staleMs)者先改名搬走並核對搬走者即判定時之那一份, 不同即放回(兩方同時判定殘留時不誤收他方剛取得之鎖)
//建立時持續得EPERM等占用類錯誤碼而資料夾並不存在者(如槽位根不可寫), 同樣於每次重試之間稍候並受等候上限約束, 到期拋出該錯誤碼
//回傳取得時之資料夾修改時間(供釋放前核對), 查不到時回傳null
function acquireGuard(dir, o) {
    let staleMs = o.guardStaleMs ?? GUARD_STALE_MS
    let waitMs = o.guardWaitMs ?? GUARD_WAIT_MS
    let t0 = Date.now()
    let quick = 0
    for (;;) {
        let code = ''
        try {
            fs.mkdirSync(dir)
            return mtimeOf(dir) ?? null
        }
        catch (err) {
            code = err.code
            if (!isLockBusyCode(code)) {
                throw new Error(`can not create lock ${path.basename(dir)} (code ${code})`)
            }
        }
        let st = null
        try {
            st = fs.statSync(dir)
        }
        catch (err) {
            if (err.code === 'ENOENT') {
                if (code === 'EEXIST' && quick < GUARD_QUICK) {
                    quick++
                    continue //剛被釋放
                }
            }
            else if (!isLockBusyCode(err.code)) {
                throw new Error(`can not stat lock ${path.basename(dir)} (code ${err.code})`)
            }
        }
        if (st && Date.now() - st.mtimeMs > staleMs) {
            let moved = `${dir}.stale-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
            try {
                fs.renameSync(dir, moved)
                let st2 = fs.statSync(moved)
                if (st2.mtimeMs === st.mtimeMs) {
                    fs.rmSync(moved, { recursive: true, force: true })
                }
                else {
                    fs.renameSync(moved, dir) //搬走者不是判定時之殘留, 放回
                }
                if (quick < GUARD_QUICK) {
                    quick++
                    continue
                }
            }
            catch (err) {
                //已被他方處理或搬不動(如被占用): 不立即重試, 落到下方之等候上限與稍候, 以免一再失敗而空轉
            }
        }
        if (Date.now() - t0 >= waitMs) {
            throw new Error(code === 'EEXIST' ? `lock busy: ${path.basename(dir)}` : `can not create lock ${path.basename(dir)} (code ${code})`)
        }
        sleepSync(10 + Math.floor(Math.random() * 30))
    }
}


//releaseGuard, 釋放登錄互斥; 持有期間逾殘留判定(如主機休眠)而被他方接手者, 鎖已是他方的, 修改時間與取得時(mtime)不同即不刪; 取得時未能查得者照刪
//查不到或刪不掉者短暫重試; 仍查不到而取得(at)後未達殘留判定者他方不得接手, 直接刪除; 皆不成者留待殘留判定
function releaseGuard(dir, mtime, at, staleMs) {
    for (let i = 0; ; i++) {
        let last = i >= RELEASE_RETRIES
        let cur = mtime === null ? null : mtimeOf(dir)
        if (cur !== null && cur !== mtime) {
            return
        }
        if (cur === mtime || (last && Date.now() - at < staleMs)) {
            try {
                fs.rmSync(dir, { recursive: true, force: true })
                return
            }
            catch (err) {
                //刪不掉者再試
            }
        }
        if (last) {
            return
        }
        sleepSync(RELEASE_WAIT_MS)
    }
}


function withGuard(p, fn, o = {}) {
    fs.mkdirSync(p.slotsRoot, { recursive: true })
    let dir = dirGuard(p)
    let mtime = acquireGuard(dir, o)
    let at = Date.now()
    try {
        return fn()
    }
    finally {
        releaseGuard(dir, mtime, at, o.guardStaleMs ?? GUARD_STALE_MS)
    }
}


//parseRecord, 登錄須為完整之物件, 否則視為無法解析; 維持登入之監看者(mode為'keep')沒有門檻, threshold須為null
function parseRecord(text) {
    let o = JSON.parse(text.replace(/^\u{FEFF}/u, ''))
    let ok = isobj(o) && Number.isInteger(o.pid) && o.pid > 0 && MODES.includes(o.mode) && (o.mode === 'keep' ? o.threshold === null : Number.isFinite(o.threshold)) &&
        Number.isFinite(o.intervalMs) && o.intervalMs > 0 && Number.isFinite(Date.parse(o.startedAt)) && Number.isFinite(Date.parse(o.heartbeatAt)) && typeof o.log === 'string'
    if (!ok) {
        throw new Error('invalid record')
    }
    return { pid: o.pid, mode: o.mode, threshold: o.threshold, intervalMs: o.intervalMs, startedAt: o.startedAt, heartbeatAt: o.heartbeatAt, log: o.log }
}


//readWatchFile, 登錄不存在回傳null; 存在而無法解析即拋錯(不得當成沒有登錄, 也不取其中之pid); 解析失敗先同步重試(防他方寫到一半)
function readWatchFile(p) {
    for (let i = 0; ; i++) {
        let text = null
        try {
            text = fs.readFileSync(fpWatch(p), 'utf8')
        }
        catch (err) {
            if (err.code === 'ENOENT') {
                return null
            }
            if (i >= 3) {
                throw new Error(`can not read ${path.basename(fpWatch(p))} (code ${err.code})`)
            }
            sleepSync(50)
            continue
        }
        try {
            return parseRecord(text)
        }
        catch (err) {
            if (i >= 3) {
                throw new Error(`can not parse ${path.basename(fpWatch(p))}, delete it if no watcher is running`)
            }
            sleepSync(50)
        }
    }
}


//isLive, pid仍存活且心跳未逾3倍間隔加60秒
function isLive(rec, now = Date.now()) {
    return isPidAlive(rec.pid) && now - Date.parse(rec.heartbeatAt) <= 3 * rec.intervalMs + 60000
}


let sameId = (rec, id) => rec.pid === id.pid && rec.startedAt === id.startedAt


function writeRecord(p, rec) {
    writeTextAtomic(fpWatch(p), JSON.stringify(rec, null, 2))
}


/**
 * 登錄為本機唯一之監看者(同步); 已有存活之監看者(pid存活且心跳未逾3倍間隔加60秒)即拋錯並帶watcher, 殘留之登錄(pid不存在或心跳逾時)則接手
 *
 * @param {Object} p 輸入getClaudePaths之結果
 * @param {Object} info 輸入{ mode, threshold, intervalMs, log }
 * @param {Object} [o={}] 輸入內部設定(測試用), guardStaleMs與guardWaitMs
 * @returns {Object} 回傳登錄識別{ pid, startedAt }
 */
function registerWatch(p, info, o = {}) {
    return withGuard(p, () => {
        let cur = readWatchFile(p)
        let now = Date.now()
        if (cur && isLive(cur, now)) {
            throw Object.assign(new Error('another watcher is already running'), { watcher: { ...cur } })
        }
        let startedAt = new Date(now).toISOString()
        if (cur && cur.startedAt === startedAt) {
            startedAt = new Date(now + 1).toISOString() //同行程接連登錄時識別不重複
        }
        writeRecord(p, { pid: process.pid, mode: info.mode, threshold: info.threshold, intervalMs: info.intervalMs, startedAt, heartbeatAt: startedAt, log: info.log })
        return { pid: process.pid, startedAt }
    }, o)
}


//heartbeatWatch, 更新心跳前先核對登錄仍是自己(被接手即回傳false並不寫入); 登錄被刪除時補回自己之登錄
function heartbeatWatch(p, id, info, o = {}) {
    return withGuard(p, () => {
        let cur = readWatchFile(p)
        let at = new Date().toISOString()
        if (cur && !sameId(cur, id)) {
            return false
        }
        let base = cur || { pid: id.pid, mode: info.mode, threshold: info.threshold, intervalMs: info.intervalMs, startedAt: id.startedAt, heartbeatAt: at, log: info.log }
        writeRecord(p, { ...base, heartbeatAt: at })
        return true
    }, o)
}


//unregisterWatch, 只刪除仍屬自己之登錄
function unregisterWatch(p, id, o = {}) {
    return withGuard(p, () => {
        let cur = readWatchFile(p)
        if (!cur || !sameId(cur, id)) {
            return false
        }
        for (let i = 0; ; i++) {
            try {
                fs.unlinkSync(fpWatch(p))
                return true
            }
            catch (err) {
                if (err.code === 'ENOENT') {
                    return true
                }
                if (i >= 10 || !isLockBusyCode(err.code)) {
                    throw new Error(`can not remove ${path.basename(fpWatch(p))} (code ${err.code})`)
                }
                sleepSync(20)
            }
        }
    }, o)
}


//readStopRequest, 讀停止請求; 不存在或無法解析回傳null(無法解析者不指名任何監看者, 不回應)
function readStopRequest(p) {
    try {
        let o = JSON.parse(fs.readFileSync(fpStop(p), 'utf8').replace(/^\u{FEFF}/u, ''))
        if (isobj(o) && Number.isInteger(o.pid) && isestr(o.startedAt)) {
            return { pid: o.pid, startedAt: o.startedAt }
        }
    }
    catch (err) {
        //不存在或無法解析
    }
    return null
}


//removeStopRequest, 只刪除指名該識別之請求(指名他人者不動)
function removeStopRequest(p, id) {
    let r = readStopRequest(p)
    if (!r || !sameId(r, id)) {
        return false
    }
    try {
        fs.unlinkSync(fpStop(p))
        return true
    }
    catch (err) {
        return false
    }
}


//getWatch, 取得存活之監看者登錄, 無則為null
function getWatch(p) {
    let cur = readWatchFile(p)
    return cur && isLive(cur) ? { ...cur } : null
}


/**
 * 取得本機現存且存活之監看者登錄(即以singleton啟動之startRotateClaude, 如claudeRotate.mjs --interval)
 *
 * 存活判定: 登錄之pid存在, 且心跳(heartbeatAt)未逾3倍檢查間隔加60秒; 登錄存在而無法解析時reject(不當成沒有)
 *
 * @param {Object} [opt={}] 輸入設定物件, 另收getClaudePaths之slotsRoot
 * @returns {Promise} 回傳Promise, resolve為{ pid, mode, threshold, intervalMs, startedAt, heartbeatAt, log }(mode為'until-switched'或'forever', 時刻為ISO字串, 不含任何權杖), 無存活之監看者時為null
 */
async function getWatchClaude(opt) {
    return getWatch(getClaudePaths(opt))
}


/**
 * 請現存之監看者自行停止, 並等它結束(不以殺行程停止: 殺在切換中途會使憑證與oauthAccount不一致)
 *
 * 作法: 寫入<slotsRoot>/_watch.stop(內含目標之pid與startedAt), 監看者於等待期間每stopPollMs毫秒檢查一次, 只回應指名自己者, 結束前刪除請求檔並移除登錄; 逾時即撤回請求並回傳失敗. 監看者正在切換或換新者處理完才停止, 不中斷進行中之子行程
 *
 * @param {Object} [opt={}] 輸入設定物件, 另收getClaudePaths之slotsRoot
 * @param {Number} [opt.timeoutMs=120000] 輸入等待毫秒數, 須為正整數且不超過2147483647, 非預期之輸入視為未給, 預設120000(大於換新一個帳號之最長處理時間)
 * @param {Number} [opt.pollMs=200] 輸入檢查登錄是否已移除之間隔毫秒數, 非預期之輸入視為未給, 預設200
 * @param {Function} [opt.onTrace=null] 輸入觀察回調函數, 格式為(e)=>{}, 事件'request' { pid, timeoutMs }(已寫入請求, 開始等候)、'poll' { n }(第n次檢查)、'settle' { state }(結束, state同回傳), 預設null
 * @returns {Promise} 回傳Promise, resolve為{ ok, state, watcher }: state為'none'(無存活之監看者, ok為true)、'stopped'(目標已結束並移除登錄, ok為true)、'gone'(目標行程已不存在, ok為true)、'timeout'(逾時, ok為false); watcher為目標之登錄(同getWatchClaude)或null
 */
async function stopWatchClaude(opt) {
    let rd = getOptReader('w-manage-ai stopWatchClaude', opt)
    let timeoutMs = rd.int('timeoutMs', STOP_WAIT_MS, { use: 'timer', min: 1 }, 'a positive integer of milliseconds')
    let pollMs = rd.int('pollMs', 200, { use: 'timer', min: 1 }, 'a positive integer of milliseconds')
    let trace = getTrace({ onTrace: rd('onTrace', null, isfun, 'a function', 'null') })
    return stopWatch(getClaudePaths(opt), { timeoutMs, pollMs, trace })
}


//stopWatch, stopWatchClaude之本體, 參數已解析(trace可為null)
async function stopWatch(p, { timeoutMs = STOP_WAIT_MS, pollMs = 200, trace = null } = {}) {
    let settle = (state, ok, watcher) => {
        if (trace) {
            trace('settle', { state })
        }
        return { ok, state, watcher }
    }

    let cur = readWatchFile(p)
    if (!cur || !isLive(cur)) {
        return settle('none', true, null)
    }
    let target = { ...cur }
    let id = { pid: target.pid, startedAt: target.startedAt }
    fs.mkdirSync(p.slotsRoot, { recursive: true })
    writeTextAtomic(fpStop(p), JSON.stringify({ ...id, requestedAt: new Date().toISOString() }))
    if (trace) {
        trace('request', { pid: target.pid, timeoutMs })
    }

    let t0 = Date.now()
    for (let n = 1; ; n++) {
        let c = readWatchFile(p)
        if (!c || !sameId(c, id)) {
            removeStopRequest(p, id)
            return settle('stopped', true, target)
        }
        if (!isPidAlive(id.pid)) {
            removeStopRequest(p, id)
            return settle('gone', true, target)
        }
        if (Date.now() - t0 >= timeoutMs) {
            removeStopRequest(p, id)
            return settle('timeout', false, target)
        }
        if (trace) {
            trace('poll', { n })
        }
        await delay(pollMs)
    }
}


export { getWatchClaude, stopWatchClaude, getWatch, stopWatch, registerWatch, heartbeatWatch, unregisterWatch, readStopRequest, removeStopRequest, readWatchFile, isLive, MODES, KEEP_WATCH_NAME, STOP_WAIT_MS, GUARD_STALE_MS, GUARD_WAIT_MS }
