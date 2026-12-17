//印出Claude Code之Stop hook設定片段(JSON): 以hooks.Stop掛一個asyncRewake之command hook, 命令為本套件之eventWait.mjs --hook(node與腳本皆為絕對路徑); 不寫任何設定檔
//用法: node eventHookConfig.mjs --target <名稱> [--timeout-sec N] [--remind-min N] [--attended] [--port N] [--event-root 資料夾]
//  --target       對象名(英數、底線、連字號, 1至64字元; 不可為_all)
//  --timeout-sec  hook之timeout秒數(60至86400之整數), 預設3600(已實測可用); 等候時間為其減1分鐘
//  --remind-min   已通知而未確認之事件之提醒間隔分鐘數, 預設30
//  --attended     命令加--attended(於未設CLAUDE_CODE_SESSION_ATTENDED之宿主強制視為互動session)
//輸出: 設定片段於stdout(可重導向存檔), 使用說明於stderr; 將hooks合併貼入您選定之設定檔, 或另存後以 claude --settings <檔> 啟動
//離開碼: 0=已印出; 2=參數錯誤
import { runHookConfigCli } from './src/cliEvent.mjs'


process.exitCode = await runHookConfigCli(process.argv.slice(2))
