import { getEventPaths } from './eventCommon.mjs'
import { startEventHub, ensureEventHub } from './eventHub.mjs'
import { eventSend } from './eventSend.mjs'
import { waitEvent, streamEvent, ackEvent, closeTarget } from './eventWait.mjs'
import { runHook, getEventHookConfig } from './eventHook.mjs'


/**
 * 本機事件通知(中樞、發布、接收、Stop hook叫醒)
 *
 * 與WManageAi分開匯出(以 w-manage-ai/src/WManageAiEvent.mjs 匯入): 本命名空間經w-pubsub依賴MQTT與LevelDB原生模組, 無法併入WManageAi之預建UMD bundle
 * (dist/w-manage-ai.umd.js; 併入後bundle自165 KB增至約770 KB, 且其內之網路與資料庫函數於bundle內無法執行), 故不經WManageAi.mjs匯出
 *
 * @namespace WManageAiEvent
 */
let WManageAiEvent = {
    getEventPaths,
    startEventHub,
    ensureEventHub,
    eventSend,
    waitEvent,
    streamEvent,
    ackEvent,
    closeTarget,
    runHook,
    getEventHookConfig,
}


export default WManageAiEvent
