//單次等候本機事件: 對象有「從未通知過」或「通知後逾--remind-min仍未確認」之事件即結束; 同一對象同時只容一個接收端(eventWait與eventStream共用)
//用法: node eventWait.mjs --target <名稱> [--timeout-min N] [--remind-min N] [--hook [--attended]] [--port N] [--event-root 資料夾]
//  --target       對象名(英數、底線、連字號, 1至64字元; 不可為_all)
//  --timeout-min  最久等候分鐘數(可含小數), 預設30(--hook時預設55)
//  --remind-min   已通知而未確認之事件, 逾此分鐘數再列出(標reminder), 預設30; 0為每次皆再列出(僅供測試)
//  --hook         作為Claude Code之Stop hook命令(asyncRewake): 非互動session(claude -p)不等候, 立即以0結束; 有事件時摘要寫stderr並以2結束(叫醒Claude)
//  --attended     須配--hook: 不檢查環境變數CLAUDE_CODE_SESSION_ATTENDED, 一律視為互動session(供未設該變數之宿主)
//輸出: 一般模式每則事件一行JSON{ id, target, type, source, time, content, meta, reminder }; 確認事件用 node eventAck.mjs --target <名稱> <id>
//離開碼: 0=有事件(或--hook之逾時、已有等候者、非互動); 1=其他失敗(含中樞不可連, 不自動啟動中樞); 2=參數錯誤(--hook模式為叫醒Claude); 3=等候逾時; 4=對象已有接收端
import { runWaitCli } from './src/cliEvent.mjs'


process.exitCode = await runWaitCli(process.argv.slice(2), { handleSignals: true })
setTimeout(() => process.exit(), 5000).unref()
