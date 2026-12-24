import fs from 'fs'
import path from 'path'
import isestr from 'wsemi/src/isestr.mjs'
import isobj from 'wsemi/src/isobj.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import getTrace from 'wsemi/src/getTrace.mjs'
import getDiagBriefErr from 'wsemi/src/getDiagBriefErr.mjs'
import getQuotaClaude from 'w-dispatch-ai/src/quota/getQuotaClaude.mjs'
import { getClaudePaths } from './claudePaths.mjs'
import { withDirLocks, lockNotes } from './dirLock.mjs'
import { readJsonFile, writeTextAtomic, normEmail, isEmail, slotDirOf, readSlot, getCredInfo } from './claudeStore.mjs'
import { getActiveClaude, switchClaude, readAllSlots, canSwitchTo, detectExternal } from './claudeAccounts.mjs'
import { isStale } from './claudeActive.mjs'
import { readLive, readMarker, isUnfinished } from './claudeOwner.mjs'
import { getBlocked, getUntil, getUsedMax, getQuota } from './claudeQuota.mjs'
import { countUsable, isSingle, singleReason } from './claudeMulti.mjs'
import { readSwitchLogOpt, appendSwitchNote, safeEmail } from './claudeSwitchLog.mjs'
import { registerWatch, heartbeatWatch, unregisterWatch, readStopRequest, removeStopRequest } from './claudeWatch.mjs'


//parseRotateOpt, 解析輪換參數(每鍵只讀一次); 各鍵皆決定是否改寫使用中之憑證, 給了而無效即拋錯, 不改用預設; emails未給(undefined、null)時為null, 代表取全部槽位
function parseRotateOpt(opt, fn) {
    let rd = getOptReader(`w-manage-ai ${fn}`, opt)
    let arr = rd.strict('emails', null, (v) => Array.isArray(v) && v.length > 0 && v.length <= 1000, 'a non-empty array of email addresses')
    let emails = null
    if (arr !== null) {
        emails = []
        for (let i = 0; i < arr.length; i++) {
            if (!isEmail(arr[i])) {
                throw new Error(`invalid opt.emails[${i}]: must be an email address`)
            }
            let e = normEmail(arr[i])
            if (!emails.includes(e)) {
                emails.push(e)
            }
        }
    }
    let threshold = rd.strictNum('threshold', 99.5, { gt: 0, max: 100 }, 'a number greater than 0 and at most 100')
    let includeScoped = rd.strict('includeScoped', false, (v) => typeof v === 'boolean', 'a boolean')
    let funGetQuota = rd.strict('funGetQuota', getQuotaClaude, isfun, 'a function')
    let p = getClaudePaths(opt)
    //切換日誌之設定, 原樣轉傳switchClaude; 觸發來源由本模組依呼叫之函數決定
    let { switchLog, claudeExe } = readSwitchLogOpt(rd)
    let trigger = fn === 'startRotateClaude' ? 'rotate-watch' : 'rotate-once'
    return { emails, threshold, includeScoped, funGetQuota, p, rd, switchLog, claudeExe, trigger }
}


/**
 * 檢查使用中帳號之額度, 達門檻即切換至清單中下一個可用之帳號; 執行一次即返回, 供排程呼叫; 要常駐定時檢查用startRotateClaude
 *
 * 額度以w-dispatch-ai之getQuotaClaude唯讀查詢, 不刷新權杖、不送推論請求.
 * 預設門檻99.5%: 額度端點之精確值為小數一位, 真到100%時進行中之請求已會被拒; 提早0.5%換之代價至多0.5%之週額度.
 * 切換後已開啟之Claude Code session能否接續取決於環境變數CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG(見getSessionHint); 切換之步驟記於切換日誌(見switchClaude).
 * 每次執行先偵測未經本套件之切換(見claudeActive); 槽位標記「可能過期」之候選略過(state為'stale', 不查額度).
 * 候選依清單順序自使用中帳號之下一個起算: 先取已知未達門檻者; 皆無時取額度未知者(其access token已過期, 切換後由Claude Code自行刷新, 下一輪再查); 已知達門檻者於其重置時刻前不再查.
 * 前一次切換未完成(或其標記讀不到)者, 使用中憑證屬於哪個帳號未定, 不猜測亦不動作(action為'switch-incomplete'); 處置為以switchClaude切換至任一帳號.
 * 清單內(或未給emails時之全部槽位)可用之帳號不足2個即不動作(action為'single'); 可用者為使用中之帳號, 及憑證完整、登入未過期且未標記可能過期之槽位.
 * 各參數皆決定是否改寫使用中之憑證, 給了而無效即reject, 不改用預設.
 *
 * @param {Object} [opt={}] 輸入設定物件, 另收getClaudePaths之configDir、globalConfigPath、slotsRoot
 * @param {Array} [opt.emails] 輸入輪換之email陣列(依序, 重複者只取一次), 皆須已登入或收錄為槽位; 未給(undefined、null)時取全部槽位(順序同listClaude, 憑證無效者不取), 每次檢查重讀槽位, 其後新登入之帳號自動納入; 給了而無效即reject
 * @param {Number} [opt.threshold=99.5] 輸入切換門檻百分比, 須大於0且不超過100, 任一全帳號視窗(5小時、7天)之使用率大於等於此值即切換, 預設99.5
 * @param {Boolean} [opt.includeScoped=false] 輸入是否將單一模型之視窗納入判斷, 預設false
 * @param {Function} [opt.funGetQuota=getQuotaClaude] 輸入額度查詢函數, 格式同w-dispatch-ai之getQuotaClaude(email, { configDir }), 回傳Promise之{ ok, email, windows: [{ usedPercent, resetAt, scope }] }, 供測試或外部額度來源注入, 預設getQuotaClaude
 * @param {String|Boolean} [opt.switchLog] 輸入切換日誌之路徑, 給false為關閉, 見switchClaude
 * @param {String} [opt.claudeExe] 輸入claude執行檔, 只供取版本記入切換日誌, 見switchClaude
 * @returns {Promise} 回傳Promise, resolve為{ action, from, to, usedPercent, reason, candidates, warnings }, action為'keep'(未達門檻)、'switched'(已切換)、'single'(可用帳號不足2個, 不動作, reason寫明可用帳號數, 另帶accounts為可用帳號數、slots為清單之帳號數, 未給emails者為全部槽位數)、'not-in-list'(使用中帳號不在清單, 不動作)、'quota-error'(查不到使用中帳號之額度, 不動作)、'exhausted'(清單內無可用帳號)、'changed'(判斷期間使用中帳號已被他方切換, 不動作)、'switch-incomplete'(前一次切換未完成, 不動作)或'busy'(另一個輪換正在執行); reject為Error, 槽位缺漏時Error另帶missing為缺漏之email陣列
 */
async function rotateClaude(opt) {
    let cfg = parseRotateOpt(opt, 'rotateClaude')
    return rotateWith(cfg)
}


//incomplete, 前一次切換未完成時之結果; name為標記檔名(只在其讀不到時帶入原因)
let incomplete = (name = '') => ({
    action: 'switch-incomplete',
    from: '',
    to: '',
    usedPercent: null,
    reason: name === '' ? 'the last switch did not finish, switch to an account by hand to finish it' : `the record of an unfinished switch (${name}) can not be read, switch to an account by hand to see how to proceed`,
    candidates: [],
    warnings: [],
})


async function rotateWith(cfg) {
    let { p } = cfg

    //偵測未經本套件之切換(見claudeActive), 須在讀槽位之前, 使候選帶得到「可能過期」標記
    let notes = await detectExternal(p, cfg.switchLog)

    //前一次切換未完成者不動作
    let marker = await readMarker(p, await readLive(p))
    if (isUnfinished(marker)) {
        return { ...incomplete(marker.state === 'bad' ? marker.name : ''), warnings: notes }
    }

    //清單: 未給emails取全部有效槽位(每次重讀), 給了則槽位須先備妥, 缺者一次列出
    let emails = cfg.emails
    let slots = {}
    let total = 0 //清單之帳號數; 未給emails者為全部槽位數(含憑證無效者, 同列表與切換)
    if (emails === null) {
        emails = []
        let all = await readAllSlots(p.slotsRoot)
        total = all.length
        for (let s of all) {
            if (s.info.valid && isestr(s.email) && !emails.includes(s.email)) {
                emails.push(s.email)
                slots[s.email] = s
            }
        }
    }
    else {
        total = emails.length
    }
    let single = (n) => ({ action: 'single', from: '', to: '', usedPercent: null, reason: singleReason(n, total), candidates: [], warnings: notes, accounts: n, slots: total })
    if (cfg.emails !== null && isSingle(emails.length)) {
        return single(emails.length) //清單本身不足2個, 不必看槽位
    }
    if (cfg.emails !== null) {
        let missing = []
        for (let e of emails) {
            let s = await readSlot(slotDirOf(p.slotsRoot, e))
            let info = s ? getCredInfo(s.cred) : { valid: false }
            if (!info.valid) {
                missing.push(e)
            }
            else {
                slots[e] = { ...s, info }
            }
        }
        if (missing.length > 0) {
            throw Object.assign(new Error('accounts not found in slots, please run login first'), { missing })
        }
    }

    //可用帳號不足2個者不動作(計數同列表與切換)
    let active = await getActiveClaude(p)
    let now = Date.now()
    let usable = countUsable(emails.map((e) => ({ active: e === active, switchable: canSwitchTo(slots[e], now) })))
    if (isSingle(usable)) {
        return single(usable)
    }

    //同時只容許一個輪換, 避免排程與常駐並存時重複切換
    let lock = { dir: path.join(p.slotsRoot, '_rotate.lock'), staleMs: 60000 }
    let r = null
    try {
        r = await withDirLocks([lock], () => core({ ...cfg, emails, slots }), { retries: 0 })
    }
    catch (err) {
        if (/^lock busy: _rotate\.lock/.test(err.message)) {
            return { action: 'busy', from: '', to: '', usedPercent: null, reason: 'another rotation is running', candidates: [], warnings: notes }
        }
        throw err
    }
    r.result.warnings.unshift(...notes)
    r.result.warnings.push(...lockNotes(r))
    return r.result
}


async function core({ p, emails, threshold, includeScoped, funGetQuota, slots, switchLog, claudeExe, trigger }) {
    let res = { action: '', from: '', to: '', usedPercent: null, reason: '', candidates: [], warnings: [] }
    let po = { configDir: p.configDir, globalConfigPath: p.globalConfigPath, slotsRoot: p.slotsRoot }

    //使用中帳號
    let from = await getActiveClaude(po)
    res.from = from
    if (!emails.includes(from)) {
        res.action = 'not-in-list'
        res.reason = from === '' ? 'no active account' : 'active account is not in the list'
        return res
    }

    //使用中帳號之額度, 查不到即不動作(不因查詢失敗而切換)
    let q = await getQuota(funGetQuota, from, p.relocated ? { configDir: p.configDir } : {})
    res.usedPercent = getUsedMax(q, includeScoped)
    if (!q.ok || res.usedPercent === null) {
        res.action = 'quota-error'
        res.reason = q.ok ? 'no usable window in quota' : `quota query failed (${q.errorType || 'unknown'})`
        return res
    }
    let blocked = getBlocked(q, threshold, includeScoped)
    if (blocked.length === 0) {
        res.action = 'keep'
        return res
    }

    //ledger, 已達門檻者記至其重置時刻, 期間不再查也不換回
    let ledger = await readLedger(p)
    let now = Date.now()
    ledger[from] = getUntil(blocked) ?? now + 3600000

    //候選
    let i0 = emails.indexOf(from)
    let order = [...emails.slice(i0 + 1), ...emails.slice(0, i0)]
    let unknown = ''
    let to = ''
    for (let e of order) {
        let info = getCredInfo(slots[e].cred)
        if (isStale(slots[e])) {
            res.candidates.push({ email: e, state: 'stale' })
            continue
        }
        if (info.refreshTokenExpiresAt && info.refreshTokenExpiresAt <= now) {
            res.candidates.push({ email: e, state: 'login-expired' })
            continue
        }
        if (ledger[e] > now) {
            res.candidates.push({ email: e, state: 'blocked', until: new Date(ledger[e]).toISOString() })
            continue
        }
        delete ledger[e]
        let qc = null
        if (info.expiresAt && info.expiresAt > now + 60000) {
            qc = await getQuota(funGetQuota, e, { configDir: slotDirOf(p.slotsRoot, e) })
        }
        let used = qc && qc.ok ? getUsedMax(qc, includeScoped) : null
        if (used === null) {
            res.candidates.push({ email: e, state: 'unknown' })
            unknown = unknown || e
            continue
        }
        let bs = getBlocked(qc, threshold, includeScoped)
        if (bs.length > 0) {
            ledger[e] = getUntil(bs) ?? now + 3600000
            res.candidates.push({ email: e, state: 'blocked', usedPercent: used, until: new Date(ledger[e]).toISOString() })
            continue
        }
        res.candidates.push({ email: e, state: 'ok', usedPercent: used })
        to = e
        break
    }
    writeLedger(p, ledger)
    to = to || unknown
    if (to === '') {
        res.action = 'exhausted'
        res.reason = 'no available account in the list'
        return res
    }

    //略過之可能過期槽位於切換日誌寫明
    let stale = res.candidates.filter((c) => c.state === 'stale').map((c) => safeEmail(c.email))
    if (stale.length > 0) {
        appendSwitchNote(switchLog, p.slotsRoot, `輪換略過可能過期之槽位: ${stale.join(', ')}; 改選 ${safeEmail(to)}`)
    }

    //切換, 鎖內核對使用中帳號仍是判斷時者
    let s = null
    try {
        s = await switchClaude(to, { ...po, expectFrom: from, switchLog, claudeExe, trigger })
    }
    catch (err) {
        //判斷之後才出現未完成之切換者(他方切換中斷)
        if (err.code === 'SWITCH_PENDING' || err.code === 'SWITCH_MARKER_UNREADABLE') {
            return { ...incomplete(err.marker), candidates: res.candidates }
        }
        if (err.code !== 'SLOT_STALE') {
            throw err
        }
        //判斷之後才被標記可能過期者: 更新快照後重新挑選(每次至少多排除一個候選)
        slots[to] = { ...slots[to], meta: { ...slots[to].meta, stale: true } }
        return core({ p, emails, threshold, includeScoped, funGetQuota, slots, switchLog, claudeExe, trigger })
    }
    res.warnings.push(...s.warnings)
    if (s.changed) {
        res.action = 'changed'
        res.reason = 'active account was changed by others'
        return res
    }
    res.action = 'switched'
    res.to = to
    res.reason = to === unknown ? 'target quota unknown, will be checked next time' : ''
    return res
}


let fpLedger = (p) => path.join(p.slotsRoot, '_rotate.json')


async function readLedger(p) {
    let o = {}
    try {
        let r = await readJsonFile(fpLedger(p))
        if (r && isobj(r.json) && isobj(r.json.blocked)) {
            for (let k of Object.keys(r.json.blocked)) {
                let t = Date.parse(r.json.blocked[k])
                if (Number.isFinite(t)) {
                    o[k] = t
                }
            }
        }
    }
    catch (err) {
        //壞檔視同無紀錄: 只影響是否多查一次額度, 不影響憑證
        o = {}
    }
    return o
}


function writeLedger(p, ledger) {
    let blocked = {}
    for (let k of Object.keys(ledger)) {
        blocked[k] = new Date(ledger[k]).toISOString()
    }
    fs.mkdirSync(p.slotsRoot, { recursive: true })
    writeTextAtomic(fpLedger(p), JSON.stringify({ blocked }, null, 2))
}


//errResult, 檢查拋錯時之結果; 系統錯誤只留類別與代碼(其訊息含路徑)
function errResult(err) {
    //isobj不收Error實例(其標籤為[object Error]), 故以typeof判定
    let isErrObj = err !== null && typeof err === 'object'
    let isSys = isErrObj && isestr(err.syscall)
    let reason = isSys ? `system error ${getDiagBriefErr(err, { format: 'text' })}` : (isErrObj && isestr(err.message) ? err.message : 'unknown error')
    let missing = isErrObj && Array.isArray(err.missing) ? [...err.missing] : []
    return { action: 'error', from: '', to: '', usedPercent: null, reason, candidates: [], warnings: [], missing }
}


/**
 * 常駐定時檢查並依額度自動輪換帳號: 啟動後立即檢查一次, 其後於每次檢查結束後隔intervalMs再檢查(不重疊); 每次檢查同rotateClaude
 *
 * 參數同rotateClaude, 於呼叫時解析一次(其後改動opt不影響; emails未給時每次檢查重讀槽位), 給了而無效即同步拋錯、不啟動; 檢查拋錯(如槽位缺漏)不中止計時器, 以action為'error'之結果通知.
 *
 * 'switch-incomplete'於出現與解除(或原因改變)時各於切換日誌記一行, 不逐次重複.
 *
 * opt.stopAfterSwitch為true時: 某次檢查為'switched'且目標額度已知未達門檻(reason為空)即自動停止; 換到額度未知之帳號者不停, 待之後某次檢查確認使用中帳號額度已知且未達門檻('keep'), 或再換到已知者, 才停; 'exhausted'等其餘結果不停.
 *
 * opt.singleton為true時(R9): 一台一個監看者. 啟動時讀<slotsRoot>/_watch.json, 其pid仍存活且心跳未逾3倍間隔加60秒者即同步拋錯(Error帶watcher, 為該登錄, 不含權杖), 否則以排他方式登錄自己; 每次檢查與等待期間更新心跳, 更新前核對登錄仍是自己(被接手即停止, reason為'superseded'); 等待期間每stopPollMs毫秒檢查停止請求(見stopWatchClaude), 只回應指名自己者(reason為'requested'); 停止時只刪除仍屬自己之登錄.
 *
 * 觀察回調opt.onTrace之事件(凍結物件{ type, ... }, 同步呼叫, 回調拋錯與回傳之rejection忽略, 呼叫stop後不再呼叫):
 * 'start' { intervalMs, accounts }: 啟動時, accounts為輪換清單之帳號數, 未給emails時為null
 * 'check' { n }: 第n次檢查開始
 * 'result' { n, action, from, to, usedPercent, reason }: 第n次檢查完成(欄位同rotateClaude之結果)
 * 'error' { n, reason }: 第n次檢查拋錯
 * 'heartbeat' { n }: singleton時心跳已更新(n為已開始之檢查次數)
 * 'wait' { n, delayMs }: 第n次檢查後已排定下一次
 * 'stop' { n, reason }: 計時器停止, 為最後一個事件; reason為'manual'(呼叫stop)、'switched'(stopAfterSwitch之自動停止)、'requested'(收到停止請求)、'superseded'(登錄被他方接手)
 *
 * @param {Object} [opt={}] 輸入設定物件, 另收rotateClaude之全部參數
 * @param {Number} [opt.intervalMs=300000] 輸入檢查間隔毫秒, 須為正整數且不超過2147483647, 非預期之輸入視為未給, 預設300000(5分鐘)
 * @param {Function} [opt.onResult=null] 輸入每次檢查完成之回調函數, 格式為(r)=>{}, r同rotateClaude之結果, 檢查拋錯時r.action為'error'、r.reason為錯誤摘要、r.missing為缺漏之槽位; 回調拋錯忽略, 預設null
 * @param {Function} [opt.onTrace=null] 輸入觀察回調函數, 格式為(e)=>{}, e為凍結之事件物件, 預設null
 * @param {Boolean} [opt.stopAfterSwitch=false] 輸入是否於切換成功(且目標額度已知未達門檻)後自動停止, 非布林視為未給, 預設false
 * @param {Boolean} [opt.singleton=false] 輸入是否為本機唯一之監看者(已有存活者即同步拋錯), 非布林視為未給, 預設false
 * @param {Number} [opt.stopPollMs=2000] 輸入singleton時檢查停止請求與更新心跳之間隔毫秒, 須為正整數且不超過2147483647, 非預期之輸入視為未給, 預設2000
 * @param {String} [opt.logPath=''] 輸入log檔路徑, 僅記入登錄供查詢, 本函數不寫入, 非預期之輸入視為未給, 預設''
 * @returns {Object} 回傳{ stop, done }: stop()停止計時器並回傳Promise, 於進行中之檢查結束後resolve, 重複呼叫回傳同一個Promise; done為Promise, 於計時器停止(手動或自動)並移除登錄後resolve為{ reason, n }
 */
function startRotateClaude(opt) {
    let cfg = parseRotateOpt(opt, 'startRotateClaude')
    let intervalMs = cfg.rd.int('intervalMs', 300000, { use: 'timer', min: 1 }, 'a positive integer of milliseconds')
    let onResult = cfg.rd('onResult', null, isfun, 'a function', 'null')
    let trace = getTrace({ onTrace: cfg.rd('onTrace', null, isfun, 'a function', 'null') })
    let isBool = (v) => typeof v === 'boolean'
    let stopAfterSwitch = cfg.rd('stopAfterSwitch', false, isBool, 'a boolean', 'false')
    let singleton = cfg.rd('singleton', false, isBool, 'a boolean', 'false')
    let stopPollMs = cfg.rd.int('stopPollMs', 2000, { use: 'timer', min: 1 }, 'a positive integer of milliseconds')
    let logPath = cfg.rd('logPath', '', isestr, 'a non-empty string', `''`)

    //登錄(同步, 已有存活之監看者即拋錯, 先於任何計時器)
    let info = { mode: stopAfterSwitch ? 'until-switched' : 'forever', threshold: cfg.threshold, intervalMs, log: logPath }
    let id = singleton ? registerWatch(cfg.p, info) : null

    let stopped = false
    let pmStop = null
    let n = 0
    let timer = null
    let poller = null
    let running = null
    let pending = false //已切換至額度未知之帳號, 待確認
    let lastBeat = Date.now()
    let resolveDone = null
    let done = new Promise((resolve) => {
        resolveDone = resolve
    })

    let notify = (r) => {
        if (!onResult) {
            return
        }
        try {
            let t = onResult(r)
            if (t && isfun(t.catch)) {
                t.catch(() => {})
            }
        }
        catch (err) {
            //使用端回調之錯誤不影響計時器
        }
    }

    //noteUnfinished, 未完成之切換出現、原因改變或解除時於切換日誌記一行; 'error'與'busy'看不出狀態, 視為未改變
    let unfinished = ''
    let noteUnfinished = (r) => {
        let now = r.action === 'switch-incomplete' ? r.reason : (['error', 'busy'].includes(r.action) ? unfinished : '')
        if (now === unfinished) {
            return
        }
        unfinished = now
        appendSwitchNote(cfg.switchLog, cfg.p.slotsRoot, now === '' ? '輪換恢復: 已無未完成之切換' : `輪換暫停: ${now}`)
    }

    //stopReasonOf, stopAfterSwitch之自動停止判定
    let stopReasonOf = (r) => {
        if (!stopAfterSwitch) {
            return ''
        }
        if (r.action === 'switched') {
            if (r.reason === '') {
                return 'switched'
            }
            pending = true
            return ''
        }
        if (r.action === 'keep' && pending) {
            return 'switched'
        }
        return ''
    }

    //beat, 更新心跳; 登錄被他方接手即停止; 讀寫失敗(如登錄暫時讀不到)留待下次
    let beat = () => {
        if (!id || stopped) {
            return
        }
        lastBeat = Date.now()
        let ok = true
        try {
            ok = heartbeatWatch(cfg.p, id, info)
        }
        catch (err) {
            return
        }
        if (!ok) {
            stop('superseded')
            return
        }
        if (trace) {
            trace('heartbeat', { n })
        }
    }

    let tick = async () => {
        timer = null
        n++
        let k = n
        if (trace) {
            trace('check', { n: k })
        }
        beat()
        if (stopped) {
            //心跳發現登錄已被他方接手而停止, 本次檢查不再執行(不得於已停止後仍切換帳號)
            return
        }
        let r = null
        try {
            r = await rotateWith(cfg)
        }
        catch (err) {
            r = errResult(err)
        }
        if (stopped) {
            return
        }
        noteUnfinished(r)
        if (trace) {
            if (r.action === 'error') {
                trace('error', { n: k, reason: r.reason })
            }
            else {
                trace('result', { n: k, action: r.action, from: r.from, to: r.to, usedPercent: r.usedPercent, reason: r.reason })
            }
        }
        notify(r)
        if (stopped) {
            return
        }
        let why = stopReasonOf(r)
        if (why !== '') {
            stop(why)
            return
        }
        beat()
        if (stopped) {
            return
        }
        timer = setTimeout(run, intervalMs)
        if (trace) {
            trace('wait', { n: k, delayMs: intervalMs })
        }
    }

    let run = () => {
        running = tick().finally(() => {
            running = null
        })
    }

    //poll, 等待與檢查期間每stopPollMs檢查停止請求(只回應指名自己者), 並於到期時更新心跳
    let poll = () => {
        if (stopped || !id) {
            return
        }
        let rq = readStopRequest(cfg.p)
        if (rq && rq.pid === id.pid && rq.startedAt === id.startedAt) {
            stop('requested')
            return
        }
        if (Date.now() - lastBeat >= Math.min(intervalMs, 60000)) {
            beat()
        }
    }

    let stop = (reason) => {
        if (pmStop) {
            return pmStop
        }
        if (trace) {
            trace('stop', { n, reason })
        }
        stopped = true
        if (timer) {
            clearTimeout(timer)
            timer = null
        }
        if (poller) {
            clearInterval(poller)
            poller = null
        }
        let m = n
        pmStop = (running ? running.then(() => {}) : Promise.resolve()).then(() => {
            if (id) {
                //結束前刪除指名自己之請求檔並移除登錄(只刪仍屬自己者); 失敗者留待他方依心跳判定殘留
                try {
                    removeStopRequest(cfg.p, id)
                    unregisterWatch(cfg.p, id)
                }
                catch (err) {
                    //登錄暫時無法讀寫
                }
            }
            resolveDone({ reason, n: m })
        })
        return pmStop
    }

    if (trace) {
        trace('start', { intervalMs, accounts: cfg.emails === null ? null : cfg.emails.length })
    }
    if (id) {
        poller = setInterval(poll, stopPollMs)
    }
    timer = setTimeout(run, 0)

    return { stop: () => stop('manual'), done }
}


export { rotateClaude, startRotateClaude }
