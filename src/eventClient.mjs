import WPubsubClient from 'w-pubsub/src/WPubsubClient.mjs'
import { HOST, EventError, MSG_HUB_DOWN } from './eventCommon.mjs'


//事件類之MQTT用戶端共用: 受限之關閉、逾時包裝、中樞可連性探測、連線錯誤分類


//sleepMs, 等待毫秒
let sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms))


//withTimeout, 等待pm至多ms毫秒, 逾時以onTimeout()之回傳值reject; 計時器於結束時清除
function withTimeout(pm, ms, onTimeout) {
    return new Promise((resolve, reject) => {
        let t = setTimeout(() => reject(onTimeout()), ms)
        pm.then((v) => {
            clearTimeout(t)
            resolve(v)
        }, (err) => {
            clearTimeout(t)
            reject(err)
        })
    })
}


//clearBounded, 關閉用戶端(或中樞之伺服器, 凡有clear()者)並至多等ms毫秒(clear之收尾不應拖住命令列之結束); 等待用之計時器於結束時清除, 不殘留
async function clearBounded(wpc, ms = 3000) {
    let t = null
    try {
        await Promise.race([
            Promise.resolve(wpc.clear()).catch(() => {}),
            new Promise((resolve) => {
                t = setTimeout(resolve, ms)
            }),
        ])
    }
    finally {
        clearTimeout(t)
    }
}


//isConnRefused, 錯誤是否為連線被拒或位址不通(中樞未啟動); mqtt.js可能以AggregateError包住多個位址之錯誤
function isConnRefused(err) {
    if (err === null || typeof err !== 'object') {
        return false
    }
    let codes = ['ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'EADDRNOTAVAIL']
    if (codes.includes(err.code)) {
        return true
    }
    return Array.isArray(err.errors) && err.errors.some((e) => e !== null && typeof e === 'object' && codes.includes(e.code))
}


//isAuthRefused, 錯誤是否為憑證(token)被拒(CONNACK 4或5)
function isAuthRefused(err) {
    return err !== null && typeof err === 'object' && (err.code === 4 || err.code === 5 || /not authorized|bad user name/i.test(String(err.message)))
}


/**
 * 探測中樞是否可連: 以憑證作MQTT連線, 於timeoutMs內連上即為可連(隨即關閉); 憑證為空字串(中樞未於此根目錄啟動過)直接回false
 *
 * @param {Object} opt 輸入{ port, token, timeoutMs }
 * @returns {Promise} 回傳Promise, resolve為布林
 */
async function probeHub({ port, token, timeoutMs = 2000 }) {
    if (token === '') {
        return false
    }
    let wpc = new WPubsubClient({ url: `mqtt://${HOST}`, port, token, timeReconnect: 200 })
    wpc.on('error', () => {})
    let ok = await new Promise((resolve) => {
        let t = setTimeout(() => resolve(false), timeoutMs)
        wpc.on('connect', () => {
            clearTimeout(t)
            resolve(true)
        })
    })
    await clearBounded(wpc)
    return ok
}


//hubDownError, 中樞不可連之錯誤(訊息指向eventHub --ensure, 不自動啟動中樞)
function hubDownError(extra = '') {
    return new EventError('HUB_UNREACHABLE', `${MSG_HUB_DOWN}${extra}`)
}


export { sleepMs, withTimeout, clearBounded, isConnRefused, isAuthRefused, probeHub, hubDownError }
