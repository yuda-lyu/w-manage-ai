//列出已存之Claude帳號槽位與目前使用中之帳號(不顯示任何權杖), 並標出可切換者
//用法: node claudeList.mjs [--quota]
//  --quota  另唯讀查詢各帳號之額度, 每列印各視窗之精確百分比與重置時刻(UTC+8); access token將過期者不查
//列出前先偵測未經本套件之切換(擴充功能或/login): 被切離之帳號槽位標記[可能過期], 該列之下另印處置(claudeLogin.mjs重登, 或該帳號使用中時claudeCapture.mjs)
//本機不足2個帳號時另印說明; 離開碼: 0=已列出; 1=列出失敗; 2=參數錯誤
import { runListCli } from './src/cliList.mjs'


process.exitCode = await runListCli(process.argv.slice(2))
