//持續串流本機事件(供Claude Code之Monitor使用): 啟動時先印待通知之事件, 其後每有新事件(與到期之提醒)即印一行JSON; 判準與eventWait相同
//用法: node eventStream.mjs --target <名稱> [--max-minutes N] [--remind-min N] [--port N] [--event-root 資料夾]
//  --target       對象名(英數、底線、連字號, 1至64字元; 不可為_all)
//  --max-minutes  最長串流分鐘數(可含小數), 預設29(Monitor單次最長30分鐘); 滿時正常結束, 需要時重掛
//  --remind-min   已通知而未確認之事件, 逾此分鐘數再印出(標reminder), 預設30
//輸出: 每則事件一行JSON{ id, target, type, source, time, content, meta, reminder }; 確認事件用 node eventAck.mjs --target <名稱> <id>
//離開碼: 0=正常結束(滿時或被停止); 1=失敗(含中樞不可連, 不自動啟動中樞); 2=參數錯誤; 4=對象已有接收端
import { runStreamCli } from './src/cliEvent.mjs'


process.exitCode = await runStreamCli(process.argv.slice(2), { handleSignals: true })
setTimeout(() => process.exit(), 5000).unref()
