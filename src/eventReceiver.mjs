import WPubsubClient from 'w-pubsub/src/WPubsubClient.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import { HOST, TARGET_ALL, TOPIC_PREFIX, getEventPaths, getEventPort, chkTarget, isEventShape } from './eventCommon.mjs'
import { writeInbox } from './eventInbox.mjs'
import { withTimeout, clearBounded, onAborted, isConnRefused, isAuthRefused, hubDownError, needToken } from './eventClient.mjs'


/**
 * 開啟接收端(eventWait與eventStream共用): 以固定clientId(event-<對象名>)之持久session連線, 訂閱event/<對象名>與event/_all(QoS 1);
 * 每則事件先寫入收件匣(暫存名再改名)成功後才向中樞確認(寫入失敗者不確認, 由中樞於重連後重送); 已在_done/或早於--close-target釋放者不通知;
 * 收件匣已有者(中樞代收先寫入, 或重送)仍呼叫onNew, 是否通知由呼叫端依「已通知」紀錄判定
 *
 * 不自動啟動中樞: 中樞不可連者reject(code為HUB_UNREACHABLE)
 *
 * @param {String} target 輸入對象名(不可為_all)
 * @param {Object} [opt={}] 輸入設定物件
 * @param {Number} [opt.port=8717] 輸入中樞埠
 * @param {String} [opt.eventRoot] 輸入事件根目錄
 * @param {Number} [opt.connectTimeoutMs=5000] 輸入連線並完成訂閱之逾時毫秒數
 * @param {Number} [opt.timeReconnect=2000] 輸入斷線重連間隔毫秒數(含處理失敗後之重送等待)
 * @param {Function} [opt.onNew] 輸入事件在收件匣後之通知函數(ev) => void
 * @param {Function} [opt.log] 輸入記錄函數(line) => void
 * @param {AbortSignal|null} [opt.signal=null] 輸入中止訊號(由呼叫端核對過): 連線期間中止者關閉連線後以其reason reject; 連上之後不再看
 * @returns {Promise} 回傳Promise, resolve為{ stop() }, reject為EventError或中止之reason
 */
async function openReceiver(target, opt = {}) {
    chkTarget(target)
    let rd = getOptReader('w-manage-ai openReceiver', opt)
    let connectTimeoutMs = rd.int('connectTimeoutMs', 5000, { use: 'timer', min: 1 }, 'a positive integer of milliseconds')
    let timeReconnect = rd.int('timeReconnect', 2000, { use: 'timer', min: 1 }, 'a positive integer of milliseconds')
    let onNew = rd.strict('onNew', () => {}, isfun, 'a function')
    let log = rd.strict('log', () => {}, isfun, 'a function')
    let port = getEventPort(opt)
    let paths = getEventPaths(opt)

    let token = needToken(paths)

    let wpc = new WPubsubClient({
        url: `mqtt://${HOST}`,
        port,
        token,
        clientId: `event-${target}`,
        timeReconnect,
        handleMessage: ({ topic, message }) => {
            //無效之訊息重送亦不會變合法: 記錄後確認(丟棄)
            let okTopic = topic === `${TOPIC_PREFIX}${target}` || topic === `${TOPIC_PREFIX}${TARGET_ALL}`
            if (!okTopic || !isEventShape(message) || (message.target !== target && message.target !== TARGET_ALL)) {
                log('receive-drop: 無效之事件訊息')
                return
            }
            //先寫入收件匣, 成功才返回(返回後才向中樞確認); 失敗則拋出, 不確認, 中樞於重連後重送
            let r = writeInbox(paths, target, message)
            if (r === 'new' || r === 'dup') {
                try {
                    onNew(message)
                }
                catch (err) {
                    log('receive-notify-failed') //通知端出錯不影響確認(事件已在收件匣)
                }
            }
        },
    })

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
        else {
            log(`receive-error: ${err && err.code ? err.code : 'unknown'}`)
        }
    })

    let { signal = null } = opt
    let offAborted = onAborted(signal, () => failNow(signal.reason))
    try {
        await Promise.race([
            withTimeout(wpc.subscribe([`${TOPIC_PREFIX}${target}`, `${TOPIC_PREFIX}${TARGET_ALL}`], 1), connectTimeoutMs, () => hubDownError('(連線逾時)')),
            pmFail,
        ])
    }
    catch (err) {
        pmFail.catch(() => {})
        await clearBounded(wpc)
        throw err
    }
    finally {
        offAborted()
    }
    pmFail.catch(() => {}) //上線後之連線錯誤由重連處理, 不再中止
    return { stop: () => clearBounded(wpc) }
}


export { openReceiver }
