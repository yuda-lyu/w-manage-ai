//發布一則本機事件至事件中樞(QoS 1): 收到中樞確認才結束; 不自動啟動中樞(不可連時請先 node eventHub.mjs --ensure)
//用法: node eventSend.mjs --target <名稱|_all> --type <類型> [--source <來源>] [--at <ISO時間> | --after-min <分鐘>] [--timeout-sec N] [--port N] [--event-root 資料夾] [--] <內容>
//  --target       接收對象名(英數、底線、連字號, 1至64字元, 不可為Windows保留名, 如CON、NUL; 命名: <專案名> 或 <專案名>_<任務>); _all為廣播給所有已訂閱之對象(不代收); 單一對象尚未訂閱過者由中樞代收, 首次訂閱時收到
//  --type         事件類型(1至64字元, 不含空白)
//  --source       來源名(至多64字元), 預設空
//  --at           排程於此時間發布(ISO 8601, 如2026-12-17T10:00:00+08:00), 已過者視同立即; --after-min為N分鐘後發布; 兩者擇一, 皆省略為立即
//  --timeout-sec  等候中樞確認之秒數, 預設5; 逾時視為失敗(不重試, 事件不視為已送出)
//  <內容>         事件內容(UTF-8至多16 KiB, 逾者拒絕); 多個位置引數以單一空白相連; 內容以--起首者前面加 --
//離開碼: 0=已發布(或已交中樞排程); 1=中樞不可連、逾時未確認; 2=參數錯誤(含內容逾16 KiB)
import { runSendCli } from './src/cliEvent.mjs'


process.exitCode = await runSendCli(process.argv.slice(2))
setTimeout(() => process.exit(), 5000).unref()
