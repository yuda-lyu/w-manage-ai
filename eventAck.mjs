//確認本機事件已處理: 事件自收件匣移入_done/(保留7天, 接收端啟動時清除逾期者), 其後不再通知; 或於任務結束時釋放對象名
//用法: node eventAck.mjs --target <名稱> [--event-root 資料夾] <事件id>...
//      node eventAck.mjs --close-target <名稱> [--owner 專案資料夾] [--event-root 資料夾]
//  --close-target  釋放對象名(限擁有者專案; 無擁有者或擁有者紀錄毀損者亦可): 先請存活之接收端結束(10秒內), 未確認事件移入_done/, 其後任何專案皆可訂閱此名,
//                  釋放前發布之事件不再交給新擁有者(尚未到期之排程事件不取消, 到期時照常發布)
//  --owner         須配--close-target: 指定本專案根(預設為cwd往上含.git之夾, 無者為cwd)
//離開碼: 0=全部已確認(含先前已確認者)或已釋放; 1=有查無之id或其他失敗; 2=參數錯誤; 4=釋放時接收端未交接; 5=對象屬他專案, 不可釋放
import { runAckCli } from './src/cliEvent.mjs'


process.exitCode = await runAckCli(process.argv.slice(2))
