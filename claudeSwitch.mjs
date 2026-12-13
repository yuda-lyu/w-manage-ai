//切換Claude Code使用中之帳號
//用法: node claudeSwitch.mjs <email>
//本機槽位不足2個時印說明並結束(不切換); 離開碼: 0=已切換或已是該帳號; 1=用法錯誤或切換失敗; 4=本機帳號不足2個
import { runSwitchCli } from './src/cliSwitch.mjs'


process.exitCode = await runSwitchCli(process.argv.slice(2))
