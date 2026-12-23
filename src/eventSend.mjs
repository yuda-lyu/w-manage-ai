import WPubsubClient from 'w-pubsub/src/WPubsubClient.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import isday from 'wsemi/src/isday.mjs'
import isenum from 'wsemi/src/isenum.mjs'
import { HOST, TOPIC_PREFIX, TOPIC_TIMER, MAX_MINUTES, EventError, getEventPaths, getEventPort, isDateMs, buildEvent } from './eventCommon.mjs'
import { withTimeout, clearBounded, isConnRefused, isAuthRefused, hubDownError, needToken } from './eventClient.mjs'


//toDueMs, 排程時間(ISO字串、Date或毫秒)轉毫秒; 無法解析、日期不存在(如2月30日, Date.parse會順延至3月)或超出Date可表示之範圍者拋EVENT_INVALID
function toDueMs(at) {
    let t = null
    if (typeof at === 'number') {
        t = at
    }
    else if (at instanceof Date) {
        t = at.getTime()
    }
    else if (typeof at === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(at) && isday(at.slice(0, 10))) {
        t = Date.parse(at)
    }
    if (!isDateMs(t)) {
        throw new EventError('EVENT_INVALID', 'at須為ISO 8601時間(如2026-12-17T10:00:00+08:00)、Date或毫秒時間戳')
    }
    return t
}


/**
 * 發布一則事件至本機中樞(QoS 1): 收到中樞確認(PUBACK)才resolve; 逾時(預設5秒)reject且不重試, 逾時之發布不視為成功
 *
 * 不自動啟動中樞: 中樞不可連者reject(code為HUB_UNREACHABLE), 訊息指向 node eventHub.mjs --ensure
 * 排程(at或afterMin)之事件先送至中樞之計時服務, 到期時由中樞發布(time為實際發布時間); at已過者視同立即發布
 *
 * @param {Object} msg 輸入事件{ id, target, type, source, content, meta, at, afterMin }; id選用(預設隨機UUID; 自給者須英數起首, 其後英數、底線、連字號, 共1至128字元; 同id重送接收端只通知一次); target為對象名或_all(廣播); content為字串, 上限16 KiB; at與afterMin擇一(皆省略為立即發布)
 * @param {Object} [opt={}] 輸入設定物件
 * @param {Number} [opt.port=8717] 輸入中樞埠
 * @param {String} [opt.eventRoot] 輸入事件根目錄
 * @param {Number} [opt.timeoutMs=5000] 輸入等候中樞確認之毫秒數
 * @param {Function} [opt.now] 輸入取現在毫秒時間之函數
 * @returns {Promise} 回傳Promise, resolve為{ id, target, type, timed, dueAt }(timed為是否交由中樞排程, dueAt為排程毫秒時間, 立即發布者為0), reject為EventError
 */
async function eventSend(msg, opt = {}) {
    let rd = getOptReader('w-manage-ai eventSend', opt)
    let timeoutMs = rd.int('timeoutMs', 5000, { use: 'timer', min: 1 }, 'a positive integer of milliseconds')
    let now = rd.strict('now', Date.now, isfun, 'a function')
    let port = getEventPort(opt)
    let paths = getEventPaths(opt)

    //排程參數
    let { at, afterMin } = msg ?? {}
    if (at !== undefined && afterMin !== undefined) {
        throw new EventError('EVENT_INVALID', 'at與afterMin不可並用')
    }
    let dueAt = 0
    if (at !== undefined) {
        dueAt = toDueMs(at)
    }
    else if (afterMin !== undefined) {
        if (!isenum(afterMin, { gt: 0, max: MAX_MINUTES })) {
            throw new EventError('EVENT_INVALID', `afterMin須為大於0且不超過${MAX_MINUTES}(一年)之數字(分鐘)`)
        }
        dueAt = now() + Math.round(Number(afterMin) * 60000)
    }
    let timed = dueAt > now()
    let ev = buildEvent(msg)

    let token = needToken(paths)

    let wpc = new WPubsubClient({ url: `mqtt://${HOST}`, port, token, timeReconnect: 500 })
    let failNow = null
    let pmFail = new Promise((resolve, reject) => {
        failNow = reject
    })
    wpc.on('error', (err) => {
        if (isAuthRefused(err)) {
            failNow(hubDownError('(憑證不符, 該埠上非本事件根目錄之中樞)'))
        }
        else if (isConnRefused(err)) {
            failNow(hubDownError())
        }
    })
    try {
        let topic = `${TOPIC_PREFIX}${ev.target}`
        let payload = ev
        if (timed) {
            topic = TOPIC_TIMER
            payload = { kind: 'timer', dueAt, event: ev }
        }
        else {
            ev.time = new Date(now()).toISOString()
        }
        await Promise.race([
            withTimeout(wpc.publish(topic, payload, 1), timeoutMs, () => new EventError('HUB_TIMEOUT', `中樞逾${Math.round(timeoutMs / 100) / 10}秒未確認收到, 事件未視為已送出`)),
            pmFail,
        ])
        return { id: ev.id, target: ev.target, type: ev.type, timed, dueAt: timed ? dueAt : 0 }
    }
    catch (err) {
        if (err instanceof EventError) {
            throw err
        }
        throw new EventError('HUB_TIMEOUT', `發布失敗(${typeof err === 'string' ? err : (err && err.message) || 'unknown'}), 事件未視為已送出`)
    }
    finally {
        pmFail.catch(() => {})
        await clearBounded(wpc)
    }
}


export { eventSend }
