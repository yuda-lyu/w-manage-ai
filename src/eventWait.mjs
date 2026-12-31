import delay from 'wsemi/src/delay.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import isAbortSignal from 'wsemi/src/isAbortSignal.mjs'
import fs from 'fs'
import { MINUTES, IO_WAIT_MS, IO_RETRY_MS, EventError, getEventPaths, chkTarget, chkMinutes, cleanTemps } from './eventCommon.mjs'
import { dueEvents, markNotified, cleanDone, acquireTargetLock, acquireTargetLockHandover, listInbox, ackInbox } from './eventInbox.mjs'
import { onAborted } from './eventClient.mjs'
import { openReceiver } from './eventReceiver.mjs'
import { resolveProject, readOwner, ownedByOther, claimOwner, releaseOwner, ownerMessage } from './eventOwner.mjs'


//事件之等候(eventWait)、串流(eventStream)、確認(eventAck)與釋放(eventAck --close-target)之核心; 兩種接收方式共用同一接收端與判準:
//只通知「從未通知過」與「通知後逾remindMin仍未確認」之事件. 對象名只屬一個專案(eventOwner), 他專案以同名訂閱回傳state為'owner'


//readCommon, 讀取兩種接收方式共用之設定
function readCommon(opt) {
    let rd = getOptReader('w-manage-ai receive', opt)
    return {
        now: rd.strict('now', Date.now, isfun, 'a function'),
        settleMs: rd.int('settleMs', 300, { use: 'timer', min: 1 }, 'a positive integer of milliseconds'),
        recheckMs: rd.int('recheckMs', 60000, { use: 'timer', min: 1 }, 'a positive integer of milliseconds'),
        lockOpt: {
            staleMs: rd.int('lockStaleMs', 30000, { use: 'timer', min: 1 }, 'a positive integer of milliseconds'),
            heartbeatMs: rd.int('lockHeartbeatMs', 5000, { use: 'timer', min: 1 }, 'a positive integer of milliseconds'),
        },
        handoverTimeoutMs: rd.int('handoverTimeoutMs', 10000, { use: 'timer', min: 1 }, 'a positive integer of milliseconds'),
    }
}


//readSignal, 中止訊號: undefined與null為未給(null); 給了而不是AbortSignal者拒絕(當成未給者, 呼叫端之中止永不生效而無從得知)
function readSignal(signal) {
    if (signal === undefined || signal === null) {
        return null
    }
    if (!isAbortSignal(signal)) {
        throw new EventError('EVENT_INVALID', 'invalid opt.signal: must be an AbortSignal')
    }
    return signal
}


//takeLock, 取得接收端之對象鎖: 先核對擁有者(他專案者不動鎖), 取得鎖後登記為本專案(已有接收端且handover為true者請其交接); 回傳{ lock }、{ busy, holder }、{ ownerRoot }或{ aborted }(等候交接期間中止, 不留鎖)
async function takeLock(paths, target, project, lockOpt, { handover, handoverTimeoutMs, isAborted }) {
    let claimed = () => ownedByOther(readOwner(paths, target), project)
    let other = claimed()
    if (other !== '') {
        return { ownerRoot: other }
    }
    let lock = handover
        ? await acquireTargetLockHandover(paths, target, lockOpt, { timeoutMs: handoverTimeoutMs, canAsk: () => !isAborted() && claimed() === '' })
        : acquireTargetLock(paths, target, lockOpt)
    if (isAborted()) {
        lock.release?.()
        return { aborted: true }
    }
    if (lock.busy) {
        //預先核對之後才被他專案占用者回報owner, 不回busy
        other = claimed()
        return other !== '' ? { ownerRoot: other } : { busy: true, holder: lock.holder }
    }
    try {
        other = claimOwner(paths, target, project)
    }
    catch (err) {
        lock.release()
        throw err
    }
    if (other !== '') {
        lock.release()
        return { ownerRoot: other }
    }
    return { lock }
}


//toMs, 分鐘數(可含小數)轉毫秒; 0表示0毫秒
let toMs = (min) => Math.round(min * 60000)

//MAX_TIMER_MS, setTimeout之延時上限(2^31-1毫秒, 約24.8天); 逾此值Node會將其改為1毫秒(立即觸發), 故計時用之毫秒數一律以此封頂
let MAX_TIMER_MS = 2147483647

//toTimerMs, 分鐘數轉計時器用之毫秒(封頂於MAX_TIMER_MS)
let toTimerMs = (min) => Math.min(toMs(min), MAX_TIMER_MS)


//isIoErr, 是否為收件匣或其紀錄一時讀不到之錯誤(可再試)
let isIoErr = (err) => err instanceof EventError && err.code === 'EVENT_IO'


//retryIo, 執行讀寫收件匣之同步函數fun; 讀不到者以非阻塞等待有限重試(至多IO_WAIT_MS), 用盡仍讀不到或為其他錯誤者拋出
async function retryIo(fun) {
    let end = Date.now() + IO_WAIT_MS
    for (;;) {
        try {
            return fun()
        }
        catch (err) {
            if (!isIoErr(err) || Date.now() >= end) {
                throw err
            }
        }
        await delay(IO_RETRY_MS)
    }
}


//genIoGuard, 產生計時器與回呼內讀寫收件匣之包裝(fun)=>陣列: 讀不到者回空陣列並以again(IO_RETRY_MS)安排再試, 連續逾IO_WAIT_MS仍讀不到或為其他錯誤者以fail(err)結束等候;
//計時器內之例外不得成為未捕捉之例外(finally不會執行, 接收端與對象鎖不釋放)
function genIoGuard(fail, again) {
    let since = 0
    return (fun) => {
        try {
            let r = fun()
            since = 0
            return r
        }
        catch (err) {
            since = since || Date.now()
            if (!isIoErr(err) || Date.now() - since >= IO_WAIT_MS) {
                fail(err)
            }
            else {
                again(IO_RETRY_MS)
            }
            return []
        }
    }
}


/**
 * 單次等候: 對象之事件中, 有「從未通知過」或「通知後逾remindMin仍未確認」者即結束並回傳(逾時回傳逾時)
 *
 * 同一對象同時只容一個接收端(eventWait與eventStream共用對象鎖), 已有者回傳busy; handover為true時請現有持有者結束並接手;
 * 對象屬他專案者回傳owner; 中樞不可連者(收件匣內無待通知事件時)回傳hub-down, 不自動啟動中樞;
 * 回傳之事件已記為「已通知」(通知時間存於收件匣之_notified.json);
 * 中止(signal)隨時有效: 已中止者不取鎖、不連線即回傳, 等候交接、連線與等候期間中止者隨即結束, 釋放對象鎖與連線, 皆回傳aborted(不回傳hub-down或busy, 其間之事件不記為已通知)
 *
 * @param {Object} cfg 輸入{ target, timeoutMin, remindMin, hook, signal, handover, owner, cwd, env }; timeoutMin為等候分鐘數, 須大於0且不超過525600, 未給為30(hook為true時55), 逾2147483647毫秒(約35791分鐘, 計時器之上限)者以該上限計; remindMin為提醒間隔分鐘數, 須不小於0且不超過525600, 未給為30; 兩者給了而無效即reject(EVENT_INVALID), 不改用預設; remindMin為0表示已通知而未確認者每次皆再列出(僅供測試, 於hook模式會於每個回合結束連續叫醒); signal為AbortSignal(中止即結束並回傳aborted), undefined與null為未給, 其餘不是AbortSignal者reject(EVENT_INVALID), 結束時移除監聽, 可重複使用;
 *  owner為專案根(未給者自cwd(hook為env.CLAUDE_PROJECT_DIR優先)往上找含.git之夾)
 * @param {Object} [opt={}] 輸入設定物件(port, eventRoot, connectTimeoutMs, timeReconnect, now, settleMs, recheckMs, lockStaleMs, lockHeartbeatMs, handoverTimeoutMs); 對象鎖之更新間隔取lockHeartbeatMs(預設5000)與lockStaleMs(預設30000)三分之一之較小者
 * @returns {Promise} 回傳Promise, resolve為{ state, events, hubDown, message, holder }: state為'events'(events為[{ ev, reminder }])、'timeout'、'busy'、'owner'(另有ownerRoot)、'handover'(已交接給他接收端)、'hub-down'或'aborted';
 *  hubDown為本次是否連不上中樞(state為events時, 事件為先前已在收件匣者); reject為EventError(參數無效、擁有者紀錄無法讀取等)
 */
async function waitEvent(cfg, opt = {}) {
    let { target, timeoutMin, remindMin, hook = false, handover = false, owner = '', cwd, env } = cfg
    chkTarget(target)
    let c = readCommon(opt)
    let paths = getEventPaths(opt)
    let timeoutMs = toTimerMs(chkMinutes(timeoutMin, 'timeoutMin', true, hook ? MINUTES.hook : MINUTES.wait))
    let remindMs = toMs(chkMinutes(remindMin, 'remindMin', false, MINUTES.remind))
    let project = resolveProject({ owner, cwd, env, hook })
    let signal = readSignal(cfg.signal)
    let isAborted = () => signal !== null && signal.aborted
    let ABORTED = { state: 'aborted', events: [], hubDown: false, message: '', holder: null }
    if (isAborted()) {
        return ABORTED
    }

    //交接請求可能於finish建立前即到達, 先記下
    let handed = false
    let onHanded = () => {}
    let lockOpt = {
        role: hook ? 'hook' : 'wait',
        ...c.lockOpt,
        onHandover: () => {
            handed = true
            onHanded()
        },
    }
    let got = await takeLock(paths, target, project, lockOpt, { handover: handover === true, handoverTimeoutMs: c.handoverTimeoutMs, isAborted })
    if (got.aborted) {
        return ABORTED
    }
    if (got.ownerRoot !== undefined) {
        return { state: 'owner', events: [], hubDown: false, message: ownerMessage(target, got.ownerRoot), holder: null, ownerRoot: got.ownerRoot }
    }
    if (got.busy) {
        return { state: 'busy', events: [], hubDown: false, message: '', holder: got.holder }
    }
    let lock = got.lock
    let rcv = null
    let tSettle = null
    let tAgain = null
    let tLate = null
    let tTimeout = null
    let tRecheck = null
    let offAborted = () => {}
    let ended = false //已結束(收尾中): 停止接收端期間仍可能有事件到達, 不再排程與讀寫收件匣
    try {
        cleanDone(paths, { now: c.now() })
        cleanTemps(paths)
        let finish = null
        let fail = null
        let pm = new Promise((resolve, reject) => {
            finish = resolve
            fail = reject
        })
        pm.catch(() => {}) //於await pm之前(連線期間)即可能被拒絕, 先掛上處理以免成為未處理之拒絕; await時仍會拋出
        offAborted = onAborted(signal, () => finish(ABORTED))
        onHanded = () => finish({ state: 'handover', events: [], hubDown: false, message: '', holder: null })
        if (handed) {
            onHanded()
        }
        let due = () => (isAborted() ? [] : dueEvents(paths, target, { remindMs, now: c.now() }))
        let mark = (list) => retryIo(() => markNotified(paths, target, list.map((x) => x.ev.id), c.now()))
        let guard = genIoGuard(fail, (ms) => {
            clearTimeout(tAgain)
            tAgain = setTimeout(check, ms)
        })
        let check = () => {
            if (ended || tSettle !== null || guard(due).length === 0) {
                return
            }
            //有待通知者: 稍候(settleMs)讓同批到達之事件一併寫入再回傳
            tSettle = setTimeout(() => {
                tSettle = null
                let d = guard(due)
                if (d.length > 0) {
                    finish({ state: 'events', events: d, hubDown: false, message: '', holder: null })
                }
            }, c.settleMs)
        }

        try {
            rcv = await openReceiver(target, { ...opt, onNew: check, signal })
        }
        catch (err) {
            if (!isAborted() && (!(err instanceof EventError) || err.code !== 'HUB_UNREACHABLE')) {
                throw err
            }
            let d = await retryIo(due)
            if (isAborted()) {
                return ABORTED
            }
            if (d.length > 0) {
                await mark(d)
                return { state: 'events', events: d, hubDown: true, message: err.message, holder: null }
            }
            return { state: 'hub-down', events: [], hubDown: true, message: err.message, holder: null }
        }

        check()
        tLate = setTimeout(check, c.settleMs) //訂閱完成前一刻發布者由中樞代收寫入, 可能晚於上面之核對
        tTimeout = setTimeout(() => finish({ state: 'timeout', events: [], hubDown: false, message: '', holder: null }), timeoutMs)
        tRecheck = setInterval(check, c.recheckMs)
        let res = await pm
        if (res.state === 'events') {
            await mark(res.events)
        }
        return res
    }
    finally {
        ended = true
        offAborted()
        clearTimeout(tSettle)
        clearTimeout(tAgain)
        clearTimeout(tLate)
        clearTimeout(tTimeout)
        clearInterval(tRecheck)
        if (rcv !== null) {
            await rcv.stop()
        }
        lock.release()
    }
}


/**
 * 持續串流: 先列出待通知之事件, 其後每有新事件即時列出(逐則呼叫onEvents), 並每recheckMs核對一次逾期未確認者之提醒; 滿maxMinutes結束
 *
 * 對象鎖、擁有者與交接同waitEvent; 交接時不再印出, 尚未印出之事件留在收件匣且未記為已通知, 由接手之接收端收到
 *
 * @param {Object} cfg 輸入{ target, maxMinutes, remindMin, onEvents, signal, handover, owner, cwd }; onEvents([{ ev, reminder }])為輸出函數(拋錯即結束串流並將該錯誤拋出, 已釋放接收端與對象鎖); maxMinutes為串流分鐘數, 未給為29, 其範圍、計時器上限與給了而無效之處置同waitEvent之timeoutMin; remindMin同waitEvent; signal為AbortSignal(中止即結束), 其檢測、何時有效與移除監聽同waitEvent; 靜候與等候期間中止者, 尚未輸出之事件不輸出亦不記為已通知
 * @param {Object} [opt={}] 輸入設定物件(同waitEvent)
 * @returns {Promise} 回傳Promise, resolve為{ state, message, holder }: state為'ended'(滿時, 或中止: 已中止、等候交接、連線、靜候與等候期間皆同)、'busy'、'owner'(另有ownerRoot)、'handover'或'hub-down'
 */
async function streamEvent(cfg, opt = {}) {
    let { target, maxMinutes, remindMin, onEvents, handover = false, owner = '', cwd } = cfg
    chkTarget(target)
    let c = readCommon(opt)
    let paths = getEventPaths(opt)
    let maxMs = toTimerMs(chkMinutes(maxMinutes, 'maxMinutes', true, MINUTES.stream))
    let remindMs = toMs(chkMinutes(remindMin, 'remindMin', false, MINUTES.remind))
    let project = resolveProject({ owner, cwd })
    let signal = readSignal(cfg.signal)
    let isAborted = () => signal !== null && signal.aborted
    let ENDED = { state: 'ended', message: '', holder: null }
    if (isAborted()) {
        return ENDED
    }

    let handed = false
    let onHanded = () => {}
    let lockOpt = {
        role: 'stream',
        ...c.lockOpt,
        onHandover: () => {
            handed = true
            onHanded()
        },
    }
    let got = await takeLock(paths, target, project, lockOpt, { handover: handover === true, handoverTimeoutMs: c.handoverTimeoutMs, isAborted })
    if (got.aborted) {
        return ENDED
    }
    if (got.ownerRoot !== undefined) {
        return { state: 'owner', message: ownerMessage(target, got.ownerRoot), holder: null, ownerRoot: got.ownerRoot }
    }
    if (got.busy) {
        return { state: 'busy', message: '', holder: got.holder }
    }
    let lock = got.lock
    let rcv = null
    let tSettle = null
    let tFlush = null
    let tMax = null
    let tRecheck = null
    let offAborted = () => {}
    let ended = false //已結束(收尾中): 停止接收端期間仍可能有事件到達, 不再排程, 故不再輸出亦不寫通知紀錄(留給下一個接收端)
    try {
        cleanDone(paths, { now: c.now() })
        cleanTemps(paths)
        let finish = null
        let fail = null
        let pm = new Promise((resolve, reject) => {
            finish = resolve
            fail = reject
        })
        pm.catch(() => {}) //於await pm之前(連線與靜候期間)即可能被拒絕, 先掛上處理以免成為未處理之拒絕; await時仍會拋出
        offAborted = onAborted(signal, () => finish(null))
        onHanded = () => finish('handover')
        if (handed) {
            onHanded()
        }
        //take, 取待通知之事件並記為已通知; print, 交給輸出函數
        let take = () => {
            if (handed || isAborted()) {
                return [] //交接中或已中止: 不再印出也不記為已通知, 留給接手者
            }
            let d = dueEvents(paths, target, { remindMs, now: c.now() })
            if (d.length > 0) {
                markNotified(paths, target, d.map((x) => x.ev.id), c.now())
            }
            return d
        }
        let print = (d) => {
            if (d.length > 0) {
                onEvents(d)
            }
        }
        let schedule = (ms) => {
            if (!ended && tFlush === null) {
                tFlush = setTimeout(() => {
                    tFlush = null
                    try {
                        print(guard(take))
                    }
                    catch (err) {
                        fail(err) //輸出函數拋錯: 改使等候中止並拋出, 由finally收尾
                    }
                }, ms)
            }
        }
        let guard = genIoGuard(fail, schedule)
        try {
            rcv = await openReceiver(target, { ...opt, onNew: () => schedule(100), signal })
        }
        catch (err) {
            if (isAborted()) {
                return ENDED
            }
            if (!(err instanceof EventError) || err.code !== 'HUB_UNREACHABLE') {
                throw err
            }
            return { state: 'hub-down', message: err.message, holder: null }
        }

        //靜候, 使連線後中樞補送之離線事件一併收齊; 其間中止、交接或失敗者不等滿
        await Promise.race([new Promise((resolve) => {
            tSettle = setTimeout(resolve, c.settleMs)
        }), pm])
        print(await retryIo(take))
        tMax = setTimeout(() => finish(null), maxMs)
        tRecheck = setInterval(() => schedule(100), c.recheckMs)
        let how = await pm
        return how === 'handover' ? { state: 'handover', message: '', holder: null } : ENDED
    }
    finally {
        ended = true
        offAborted()
        clearTimeout(tSettle)
        clearTimeout(tFlush)
        clearTimeout(tMax)
        clearInterval(tRecheck)
        if (rcv !== null) {
            await rcv.stop()
        }
        lock.release()
    }
}


/**
 * 確認事件已處理: 自收件匣移入_done/(保留7天, 接收端啟動時清除逾期者)
 *
 * @param {String} target 輸入對象名
 * @param {Array} ids 輸入事件id陣列
 * @param {Object} [opt={}] 輸入設定物件(eventRoot)
 * @returns {Object} 回傳{ acked, already, missing }
 */
function ackEvent(target, ids, opt = {}) {
    chkTarget(target)
    if (!Array.isArray(ids) || ids.length === 0) {
        throw new EventError('EVENT_INVALID', 'ids須為非空陣列')
    }
    return ackInbox(getEventPaths(opt), target, ids)
}


/**
 * 任務結束時釋放對象名(eventAck --close-target): 同專案(或無擁有者、擁有者紀錄毀損)者, 先請存活之持有者結束, 再寫下釋放紀錄並把未確認事件移入_done/;
 * 其後任何專案皆可訂閱同名對象, 釋放前發布之事件不再交給新擁有者(尚未到期之排程事件不取消, 到期時照常發布)
 *
 * @param {Object} cfg 輸入{ target, owner, cwd }
 * @param {Object} [opt={}] 輸入設定物件(eventRoot, now, lockStaleMs, lockHeartbeatMs, handoverTimeoutMs)
 * @returns {Promise} 回傳Promise, resolve為{ state, moved, message, holder }: state為'closed'(moved為移入_done/之事件id陣列)、'busy'(持有者未交接)或'owner'(屬他專案, 另有ownerRoot); reject為EventError或讀寫錯誤
 */
async function closeTarget(cfg, opt = {}) {
    let { target, owner = '', cwd } = cfg
    chkTarget(target)
    let c = readCommon(opt)
    let paths = getEventPaths(opt)
    let project = resolveProject({ owner, cwd })

    //毀損之擁有者紀錄允許由釋放覆寫; 讀不到者(可能屬他專案)拋錯, 不釋放
    let other = () => ownedByOther(readOwner(paths, target, { allowCorrupt: true }), project)
    let refused = (ownerRoot) => ({ state: 'owner', moved: [], message: ownerMessage(target, ownerRoot), holder: null, ownerRoot })
    let cur = other()
    if (cur !== '') {
        return refused(cur)
    }
    let lock = await acquireTargetLockHandover(paths, target, { role: 'close', ...c.lockOpt }, { timeoutMs: c.handoverTimeoutMs, canAsk: () => other() === '' })
    if (lock.busy) {
        cur = other()
        return cur !== '' ? refused(cur) : { state: 'busy', moved: [], message: '', holder: lock.holder }
    }
    try {
        cur = other()
        if (cur !== '') {
            return refused(cur)
        }
        //先寫釋放紀錄(其後寫入之早先事件被拒), 再移走收件匣內者
        let closedAt = c.now()
        releaseOwner(paths, target, closedAt)
        //時刻晚於釋放者(釋放期間發布)留在收件匣, 由下一個訂閱者收到
        let ids = listInbox(paths, target).filter((e) => !(Date.parse(e.time) > closedAt)).map((e) => e.id)
        let moved = ids.length > 0 ? ackInbox(paths, target, ids).acked : []
        fs.rmSync(paths.hubDownFile(target), { force: true })
        return { state: 'closed', moved, message: '', holder: null }
    }
    finally {
        lock.release()
    }
}


export { waitEvent, streamEvent, ackEvent, closeTarget, toMs, toTimerMs, MAX_TIMER_MS } //toMs、toTimerMs、MAX_TIMER_MS僅供測試直接驗證換算(未經WManageAiEvent.mjs匯出)
