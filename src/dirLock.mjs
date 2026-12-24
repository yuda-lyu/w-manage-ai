import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import delay from 'wsemi/src/delay.mjs'
import genErr from 'wsemi/src/genErr.mjs'


//STALE_TAG, 接手殘留鎖時搬走者之暫名為<鎖名><STALE_TAG><搬走時刻毫秒>-<pid>-<隨機碼>, 與鎖同一資料夾; 時刻供清理時判定是否已無人處理
let STALE_TAG = '.stale-'


//PUT_BACK_TRIES, 搬錯者搬回失敗(如被防毒暫時占用)時之嘗試次數
let PUT_BACK_TRIES = 5


//QUICK_RETRIES, 鎖剛被釋放或殘留已移除時, 不等候即重試之次數上限(整次取鎖合計); 用完者照被占用計次並等候(鎖之路徑為失效連結時, 建立恆為已存在而查詢恆為不存在)
let QUICK_RETRIES = 3


//RETOUCH_MS, 持有期間更新鎖之時間失敗者, 隔此毫秒再更新(同proper-lockfile; 定時間隔較短者依定時間隔)
let RETOUCH_MS = 1000


//RELEASE_RETRIES, 釋放時查不到鎖或刪不掉(如被防毒暫時占用)者之重試次數, 每次重試前等候RELEASE_WAIT_MS毫秒; 與claudeWatch之登錄鎖共用
let RELEASE_RETRIES = 5
let RELEASE_WAIT_MS = 20


//isLockBusyCode, 建立鎖資料夾失敗之錯誤碼是否視為他方占用: 除已存在外, Windows上他方正在刪除該資料夾之瞬間得EPERM等; 本檔與claudeWatch共用
let isLockBusyCode = (code) => ['EEXIST', 'EPERM', 'EBUSY', 'EACCES'].includes(code)


//statText, 查詢鎖資料夾失敗之錯誤訊息
let statText = (dir, code) => `can not stat lock ${path.basename(dir)} (code ${code})`


//statLock, 查詢鎖資料夾, 不存在回傳null
function statLock(dir) {
    try {
        return fs.statSync(dir)
    }
    catch (err) {
        if (err.code === 'ENOENT') {
            return null
        }
        throw new Error(statText(dir, err.code), { cause: err })
    }
}


//removeMoved, 刪除已搬走之暫名資料夾; 刪不掉者不影響取鎖, 留待cleanMoved
function removeMoved(moved) {
    try {
        fs.rmSync(moved, { recursive: true, force: true, maxRetries: 0, retryDelay: 0 }) //不用rmSync內層之同步等候
    }
    catch (err) {
        //見cleanMoved
    }
}


//cleanMoved, 清理殘留之暫名(接手者於搬走後、刪除前結束, 或當時刪不掉): 只清搬走時刻已逾staleMs者, 不動他方正在核對者
function cleanMoved(dir, staleMs) {
    let parent = path.dirname(dir)
    let prefix = `${path.basename(dir)}${STALE_TAG}`
    let names = []
    try {
        names = fs.readdirSync(parent)
    }
    catch (err) {
        return //列不出者留待下次取鎖
    }
    for (let name of names) {
        let m = name.startsWith(prefix) ? /^(\d+)-\d+-[0-9a-f]+$/.exec(name.slice(prefix.length)) : null
        if (m && Date.now() - Number(m[1]) > staleMs) {
            removeMoved(path.join(parent, name))
        }
    }
}


//putBack, 把搬錯者搬回原位; 原位已有新鎖者不搬回(先查再改名: POSIX之改名會取代空資料夾), 只清自己搬走者
async function putBack(moved, dir) {
    for (let i = 0; i < PUT_BACK_TRIES && !fs.existsSync(dir); i++) {
        try {
            fs.renameSync(moved, dir)
            return
        }
        catch (err) {
            await delay(20)
        }
    }
    removeMoved(moved)
}


//takeStale, 接手殘留鎖: 先改名搬走(同時判定殘留者只有一方搬得走), 核對搬走者之修改時間即判定時所見(mtimeMs)才刪; 不同者為判定後他方重建或更新之鎖, 搬回並視為他方持有
//直接依路徑刪除會刪到他方剛取得之鎖. 回傳同checkHeld
async function takeStale(dir, mtimeMs) {
    let moved = `${dir}${STALE_TAG}${Date.now()}-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
    try {
        fs.renameSync(dir, moved)
    }
    catch (err) {
        return err.code === 'ENOENT' ? { state: 'gone' } : { state: 'stuck', code: err.code }
    }
    let st = null
    try {
        st = fs.statSync(moved)
    }
    catch (err) {
        await putBack(moved, dir) //無從核對者不刪
        return { state: 'stuck', code: err.code }
    }
    if (st.mtimeMs !== mtimeMs) {
        await putBack(moved, dir)
        return { state: 'held' }
    }
    removeMoved(moved)
    return { state: 'gone' }
}


//checkHeld, 鎖已存在時之處置: 回傳'gone'(他方剛釋放, 或殘留已搬走)、'held'(他方持有中)、'hidden'(查詢得占用類錯誤碼)或'stuck'(殘留而搬不走), 後兩者之code為錯誤碼
async function checkHeld(dir, staleMs) {
    let st = null
    try {
        st = statLock(dir)
    }
    catch (err) {
        if (!isLockBusyCode(err.cause.code)) {
            throw err
        }
        return { state: 'hidden', code: err.cause.code }
    }
    if (st === null) {
        return { state: 'gone' }
    }
    if (Date.now() - st.mtimeMs <= staleMs) {
        return { state: 'held' }
    }
    return takeStale(dir, st.mtimeMs)
}


//makeLock, 建立鎖資料夾(非遞迴, 已存在即拋EEXIST, 此即互斥); 回傳''為由本次建立, 否則為視為他方占用之錯誤碼
function makeLock(dir) {
    try {
        fs.mkdirSync(dir)
        return ''
    }
    catch (err) {
        if (!isLockBusyCode(err.code)) {
            throw new Error(`can not create lock ${path.basename(dir)} (code ${err.code})`)
        }
        return err.code
    }
}


//busyText, 重試用盡時之錯誤訊息, held為最後一次之處置結果
function busyText(dir, held) {
    let name = path.basename(dir)
    return {
        held: `lock busy: ${name}`,
        gone: `lock busy: ${name}`,
        stuck: `can not remove stale lock ${name} (code ${held.code})`,
        denied: `can not create lock ${name} (code ${held.code})`,
        hidden: statText(dir, held.code),
    }[held.state]
}


/**
 * 取得資料夾鎖(與proper-lockfile相容: 建資料夾成功即取得, 持有期間定時更新資料夾時間, 逾staleMs未更新者視為殘留)
 *
 * 殘留鎖先改名搬走(同資料夾, 暫名見STALE_TAG), 核對搬走者即判定殘留時所見者才刪, 不同即搬回並視為他方持有; 取得後另清理殘留之暫名
 *
 * 被占用(含他方正在刪除該資料夾之瞬間, 建立或查詢所得之EPERM、EACCES、EBUSY)、殘留鎖搬不走皆計入重試次數並於每次重試前非阻塞等候; 次數用盡時reject為'lock busy: <鎖名>', 最後一次為EPERM等者為'can not create lock <鎖名> (code <錯誤碼>)'或'can not stat lock <鎖名> (code <錯誤碼>)', 搬不走者為'can not remove stale lock <鎖名> (code <錯誤碼>)'
 *
 * 持有期間單次更新時間失敗只於稍後再更新, 不算失去; 原位之鎖不見、時間已不是自己所設、或距最後一次成功更新已達staleMs而仍更新不了者才算失去
 *
 * @param {String} dir 輸入鎖資料夾路徑
 * @param {Object} [opt={}] 輸入設定物件
 * @param {Number} [opt.staleMs=10000] 輸入殘留判定毫秒數
 * @param {Number} [opt.retries=10] 輸入被占用或殘留鎖搬不走時之重試次數
 * @param {Number} [opt.minWaitMs=1000] 輸入重試前最短等待毫秒數
 * @param {Number} [opt.maxWaitMs=2000] 輸入重試前最長等待毫秒數
 * @param {Number} [opt.updateMs=5000] 輸入持有期間更新資料夾時間之間隔毫秒數
 * @returns {Promise} 回傳Promise, resolve為鎖物件{ dir, isHeld(), release() }, reject為Error; isHeld為當場查鎖之修改時間仍為自己上次所設(是者順帶更新時間), 不只看定時器所留之結果; release不看先前之判定, 當場核對仍為自己者即刪除, 已被他方接手者不刪, 查不到或刪不掉者短暫重試, 仍查不到而距最後一次成功更新未達staleMs者(他方不得接手)直接刪除, 回傳Promise, resolve為是否留下鎖(留待殘留判定), 不reject
 */
async function acquireDirLock(dir, opt = {}) {
    let staleMs = opt.staleMs ?? 10000
    let retries = opt.retries ?? 10
    let minWaitMs = opt.minWaitMs ?? 1000
    let maxWaitMs = opt.maxWaitMs ?? 2000
    let updateMs = opt.updateMs ?? 5000

    let quick = 0
    let attempt = 0
    let lastTouch = 0 //鎖之修改時間, 以自己上次所設者為準
    let touchedAt = 0 //最後一次成功更新(或取得)之時刻, 取動作之前者
    for (;;) {
        let held = { state: 'held' }
        touchedAt = Date.now()
        let code = makeLock(dir)
        if (code === '') {
            let st = statLock(dir)
            if (st !== null) {
                lastTouch = st.mtimeMs
                break
            }
            //剛建立即不在原位: 恰被另一方依先前所見之殘留搬走核對, 無從確認其後在原位者為自己所建, 視為未取得
        }
        else {
            held = code === 'EEXIST' ? await checkHeld(dir, staleMs) : { state: 'denied', code }
        }
        if (held.state === 'gone' && quick < QUICK_RETRIES) {
            quick++
            continue
        }
        if (attempt >= retries) {
            throw new Error(busyText(dir, held))
        }
        attempt++
        await delay(minWaitMs + Math.random() * (maxWaitMs - minWaitMs))
    }
    cleanMoved(dir, staleMs)

    let released = false
    let lost = false
    let timer = null
    let retry = null

    //look, 當場查鎖: 'mine'(修改時間仍為自己上次所設)、'gone'(不見, 或已是他方所設)或'unsure'(查詢失敗)
    let look = () => {
        try {
            return Math.abs(fs.statSync(dir).mtimeMs - lastTouch) > 1 ? 'gone' : 'mine'
        }
        catch (err) {
            return err.code === 'ENOENT' ? 'gone' : 'unsure'
        }
    }

    //renew, 核對仍為自己之鎖後更新其時間; 回傳'kept'(已更新)、'gone'或'unsure'(查詢或更新失敗, 未能確認已失去)
    let renew = () => {
        let state = look()
        if (state !== 'mine') {
            return state
        }
        let now = new Date()
        try {
            fs.utimesSync(dir, now, now)
        }
        catch (err) {
            return err.code === 'ENOENT' ? 'gone' : 'unsure'
        }
        lastTouch = now.getTime()
        touchedAt = lastTouch
        try {
            lastTouch = fs.statSync(dir).mtimeMs //檔案系統實際存下之時間
        }
        catch (err) {
            //查不到時以所設之時間為準
        }
        return 'kept'
    }

    let stopTimers = () => {
        clearInterval(timer)
        clearTimeout(retry)
    }

    //touch, 核對並更新, 回傳是否仍持有; 持有期間定時呼叫, 寫入前亦呼叫(行程停頓或長時間同步工作後定時器尚未執行, 鎖可能已被接手或將被判殘留)
    //未能確認者稍後再更新; 他方須待鎖逾staleMs未更新才能接手, 故距最後一次成功更新未達staleMs者仍為持有
    let touch = () => {
        if (released || lost) {
            return false
        }
        let state = renew()
        lost = state === 'gone' || (state === 'unsure' && Date.now() - touchedAt >= staleMs)
        if (lost) {
            stopTimers()
        }
        else if (state === 'unsure') {
            clearTimeout(retry)
            retry = setTimeout(touch, Math.min(updateMs, RETOUCH_MS))
            retry.unref?.()
        }
        return !lost
    }

    timer = setInterval(touch, updateMs)
    if (timer.unref) {
        timer.unref()
    }

    let release = async () => {
        if (released) {
            return false
        }
        released = true
        stopTimers()
        for (let i = 0; ; i++) {
            let last = i >= RELEASE_RETRIES
            let state = look()
            if (state === 'gone') {
                return false //已被他方接手(不刪他方之鎖)或已不在
            }
            if (state === 'mine' || (last && Date.now() - touchedAt < staleMs)) {
                try {
                    fs.rmSync(dir, { recursive: true, force: true })
                    return false
                }
                catch (err) {
                    //刪不掉者再試
                }
            }
            if (last) {
                return true
            }
            await delay(RELEASE_WAIT_MS)
        }
    }

    return {
        dir,
        isHeld: touch,
        release,
    }
}


/**
 * 依序取得多個資料夾鎖後執行fn, 結束(含拋錯)後依反序釋放
 *
 * fn收到chkHeld([dirs]): 於每次寫入受鎖保護之檔之前呼叫, 當場核對各鎖仍為自己持有(見acquireDirLock之isHeld), 任一已失去即拋錯(code為'LOCK_LOST', 訊息為'lock lost: <鎖名, …>'), 使其後之寫入不執行; dirs為只核對其中幾個鎖之資料夾路徑陣列, 不給即全部
 *
 * @param {Array} locks 輸入鎖陣列[{ dir, staleMs }]
 * @param {Function} fn 輸入持鎖期間執行之函數(可為async), 格式為(chkHeld)=>{}
 * @param {Object} [opt={}] 輸入設定物件, 轉傳acquireDirLock(staleMs以各鎖自身為準)
 * @returns {Promise} 回傳Promise, resolve為{ result, compromised, left }, compromised為fn結束時已被接手之鎖名陣列, left為釋放不了而留下之鎖名陣列
 */
async function withDirLocks(locks, fn, opt = {}) {
    let held = []
    let left = []
    try {
        for (let lk of locks) {
            let h = await acquireDirLock(lk.dir, { ...opt, staleMs: lk.staleMs })
            held.push(h)
        }
        let getLost = (hs) => hs.filter((h) => !h.isHeld()).map((h) => path.basename(h.dir))
        let chkHeld = (dirs = null) => {
            let lost = getLost(held.filter((h) => dirs === null || dirs.includes(h.dir)))
            if (lost.length > 0) {
                throw genErr('LOCK_LOST', `lock lost: ${lost.join(', ')}`)
            }
        }
        let result = await fn(chkHeld)
        return { result, compromised: getLost(held), left }
    }
    finally {
        for (let h of held.reverse()) {
            if (await h.release()) {
                left.push(path.basename(h.dir))
            }
        }
    }
}


//lockNotes, withDirLocks結果之警告: 持有期間被接手者, 及釋放不了而留下者(其後取鎖者須等到它被判殘留)
let lockNotes = ({ compromised, left }) => [
    ...(compromised.length > 0 ? [`lock taken over while held: ${compromised.join(', ')}`] : []),
    ...(left.length > 0 ? [`lock not released: ${left.join(', ')} (others wait until it is stale)`] : []),
]


export { acquireDirLock, withDirLocks, lockNotes, isLockBusyCode, RELEASE_RETRIES, RELEASE_WAIT_MS }
