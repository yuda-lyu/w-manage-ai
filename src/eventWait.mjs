import getOptReader from 'wsemi/src/getOptReader.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import { EventError, getEventPaths, chkTarget } from './eventCommon.mjs'
import { dueEvents, markNotified, cleanDone, acquireTargetLock, ackInbox } from './eventInbox.mjs'
import { openReceiver } from './eventReceiver.mjs'
import { sleepMs } from './eventClient.mjs'


//事件之等候(eventWait)、串流(eventStream)與確認(eventAck)之核心; 兩種接收方式共用同一接收端與判準:
//只通知「從未通知過」與「通知後逾remindMin仍未確認」之事件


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
    }
}


//toMs, 分鐘數(可含小數)轉毫秒; 0表示0毫秒
let toMs = (min) => Math.round(min * 60000)

//MAX_TIMER_MS, setTimeout之延時上限(2^31-1毫秒, 約24.8天); 逾此值Node會將其改為1毫秒(立即觸發), 故計時用之毫秒數一律以此封頂
let MAX_TIMER_MS = 2147483647

//toTimerMs, 分鐘數轉計時器用之毫秒(封頂於MAX_TIMER_MS)
let toTimerMs = (min) => Math.min(toMs(min), MAX_TIMER_MS)


/**
 * 單次等候: 對象之事件中, 有「從未通知過」或「通知後逾remindMin仍未確認」者即結束並回傳(逾時回傳逾時)
 *
 * 同一對象同時只容一個接收端(eventWait與eventStream共用對象鎖), 已有者回傳busy; 中樞不可連者(收件匣內無待通知事件時)回傳hub-down, 不自動啟動中樞;
 * 回傳之事件已記為「已通知」(通知時間存於收件匣之_notified.json)
 *
 * @param {Object} cfg 輸入{ target, timeoutMin, remindMin, hook, signal }; timeoutMin逾2147483647毫秒(約35791分鐘, 計時器之上限)者以該上限計; remindMin為0表示已通知而未確認者每次皆再列出(僅供測試, 於hook模式會於每個回合結束連續叫醒); signal為AbortSignal(中止即結束並回傳aborted)
 * @param {Object} [opt={}] 輸入設定物件(port, eventRoot, connectTimeoutMs, timeReconnect, now, settleMs, recheckMs, lockStaleMs, lockHeartbeatMs)
 * @returns {Promise} 回傳Promise, resolve為{ state, events, hubDown, message, holder }: state為'events'(events為[{ ev, reminder }])、'timeout'、'busy'、'hub-down'或'aborted';
 *  hubDown為本次是否連不上中樞(state為events時, 事件為先前已在收件匣者); reject為EventError(參數無效等)
 */
async function waitEvent(cfg, opt = {}) {
    let { target, timeoutMin, remindMin, hook = false, signal } = cfg
    chkTarget(target)
    let c = readCommon(opt)
    let paths = getEventPaths(opt)
    let timeoutMs = toTimerMs(timeoutMin)
    let remindMs = toMs(remindMin)

    let lock = acquireTargetLock(paths, target, { role: hook ? 'hook' : 'wait', ...c.lockOpt })
    if (lock.busy) {
        return { state: 'busy', events: [], hubDown: false, message: '', holder: lock.holder }
    }
    let rcv = null
    let tSettle = null
    let tTimeout = null
    let tRecheck = null
    try {
        cleanDone(paths, { now: c.now() })
        let finish = null
        let pm = new Promise((resolve) => {
            finish = resolve
        })
        let check = () => {
            if (tSettle !== null || dueEvents(paths, target, { remindMs, now: c.now() }).length === 0) {
                return
            }
            //有待通知者: 稍候(settleMs)讓同批到達之事件一併寫入再回傳
            tSettle = setTimeout(() => {
                tSettle = null
                let d = dueEvents(paths, target, { remindMs, now: c.now() })
                if (d.length > 0) {
                    finish({ state: 'events', events: d, hubDown: false, message: '', holder: null })
                }
            }, c.settleMs)
        }

        try {
            rcv = await openReceiver(target, { ...opt, onNew: check })
        }
        catch (err) {
            if (!(err instanceof EventError) || err.code !== 'HUB_UNREACHABLE') {
                throw err
            }
            let d = dueEvents(paths, target, { remindMs, now: c.now() })
            if (d.length > 0) {
                markNotified(paths, target, d.map((x) => x.ev.id), c.now())
                return { state: 'events', events: d, hubDown: true, message: err.message, holder: null }
            }
            return { state: 'hub-down', events: [], hubDown: true, message: err.message, holder: null }
        }

        check()
        tTimeout = setTimeout(() => finish({ state: 'timeout', events: [], hubDown: false, message: '', holder: null }), timeoutMs)
        tRecheck = setInterval(check, c.recheckMs)
        if (signal) {
            let abort = () => finish({ state: 'aborted', events: [], hubDown: false, message: '', holder: null })
            if (signal.aborted) {
                abort()
            }
            signal.addEventListener('abort', abort, { once: true })
        }
        let res = await pm
        if (res.state === 'events') {
            markNotified(paths, target, res.events.map((x) => x.ev.id), c.now())
        }
        return res
    }
    finally {
        clearTimeout(tSettle)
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
 * 對象鎖與接收端同waitEvent
 *
 * @param {Object} cfg 輸入{ target, maxMinutes, remindMin, onEvents, signal }; onEvents([{ ev, reminder }])為輸出函數(拋錯即結束串流並將該錯誤拋出, 已釋放接收端與對象鎖); maxMinutes之上限同waitEvent之timeoutMin; signal為AbortSignal(中止即結束)
 * @param {Object} [opt={}] 輸入設定物件(同waitEvent)
 * @returns {Promise} 回傳Promise, resolve為{ state, message, holder }: state為'ended'(滿時或被中止)、'busy'或'hub-down'
 */
async function streamEvent(cfg, opt = {}) {
    let { target, maxMinutes, remindMin, onEvents, signal } = cfg
    chkTarget(target)
    let c = readCommon(opt)
    let paths = getEventPaths(opt)
    let remindMs = toMs(remindMin)

    let lock = acquireTargetLock(paths, target, { role: 'stream', ...c.lockOpt })
    if (lock.busy) {
        return { state: 'busy', message: '', holder: lock.holder }
    }
    let rcv = null
    let tFlush = null
    let tMax = null
    let tRecheck = null
    try {
        cleanDone(paths, { now: c.now() })
        let finish = null
        let fail = null
        let pm = new Promise((resolve, reject) => {
            finish = resolve
            fail = reject
        })
        pm.catch(() => {}) //於await pm之前(連線與靜候期間)即可能被拒絕, 先掛上處理以免成為未處理之拒絕; await時仍會拋出
        let flush = () => {
            let d = dueEvents(paths, target, { remindMs, now: c.now() })
            if (d.length > 0) {
                markNotified(paths, target, d.map((x) => x.ev.id), c.now())
                onEvents(d)
            }
        }
        let schedule = () => {
            if (tFlush === null) {
                tFlush = setTimeout(() => {
                    tFlush = null
                    try {
                        flush()
                    }
                    catch (err) {
                        //計時器內之例外不得成為未捕捉之例外(finally不會執行, 接收端與對象鎖不釋放): 改使等候中止並拋出, 由finally收尾
                        fail(err)
                    }
                }, 100)
            }
        }
        try {
            rcv = await openReceiver(target, { ...opt, onNew: schedule })
        }
        catch (err) {
            if (!(err instanceof EventError) || err.code !== 'HUB_UNREACHABLE') {
                throw err
            }
            return { state: 'hub-down', message: err.message, holder: null }
        }

        await sleepMs(c.settleMs) //連線後中樞補送之離線事件一併收齊
        flush()
        tMax = setTimeout(() => finish(null), toTimerMs(maxMinutes))
        tRecheck = setInterval(schedule, c.recheckMs)
        if (signal) {
            if (signal.aborted) {
                finish(null)
            }
            signal.addEventListener('abort', () => finish(null), { once: true })
        }
        await pm
        return { state: 'ended', message: '', holder: null }
    }
    finally {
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


export { waitEvent, streamEvent, ackEvent, toMs, toTimerMs, MAX_TIMER_MS } //toMs、toTimerMs、MAX_TIMER_MS僅供測試直接驗證換算(未經WManageAiEvent.mjs匯出)
