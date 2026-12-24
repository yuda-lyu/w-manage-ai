//切換Claude Code使用中之帳號
//用法: node claudeSwitch.mjs <email>
//目標槽位標記「可能過期」(該帳號曾被本套件以外之方式切離)者拒絕切換, 不設強制旗標; 處置: 重新登入(claudeLogin.mjs)或於該帳號使用中時claudeCapture.mjs
//本機可用帳號不足2個時印說明並結束(不切換); 有未完成之切換者不受此限, 照常執行所指定之切換使其了結; 離開碼: 0=已切換或已是該帳號; 1=用法錯誤或切換失敗(含上述拒絕); 4=本機可用帳號不足2個
import { runSwitchCli } from './src/cliSwitch.mjs'


process.exitCode = await runSwitchCli(process.argv.slice(2))
