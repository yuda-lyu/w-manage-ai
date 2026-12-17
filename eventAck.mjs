//確認本機事件已處理: 事件自收件匣移入_done/(保留7天, 接收端啟動時清除逾期者), 其後不再通知
//用法: node eventAck.mjs --target <名稱> [--event-root 資料夾] <事件id>...
//離開碼: 0=全部已確認(含先前已確認者); 1=有查無之id; 2=參數錯誤
import { runAckCli } from './src/cliEvent.mjs'


process.exitCode = await runAckCli(process.argv.slice(2))
