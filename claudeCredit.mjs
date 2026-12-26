//各Claude帳號每月贈送之API額度: 記下使用者於Console之Billing頁所見之餘額與其後之花費, 推算剩餘(官方沒有查詢介面, 為上限); 不連網
//用法: node claudeCredit.mjs
//      node claudeCredit.mjs --set <email> --amount 200 --remaining 120.75 --reset "2027-01-20 09:30"
//      node claudeCredit.mjs --add <email> --usd 1.23
//      node claudeCredit.mjs --remove <email>
//  不帶參數   逐帳號印推算之剩餘、重置時刻(UTC+8)與所依之餘額為何時所見
//  --set      記下現在所見之餘額, 其前之花費不再計; --amount為每月總額, --remaining為剩餘(美元), --reset為頁面所示之重置時刻, 依本機時區解讀
//  --add      記一筆花費(美元)
//  --remove   移除該帳號之設定
//<email>須為本機已知之帳號(有槽位或使用中); 贈送額度不適用於互動使用之Claude Code, 自動切換不看它
//離開碼: 0=完成; 1=執行失敗(帳號不明、檔案讀不到或寫不進); 2=參數錯誤
import { runCreditCli } from './src/cliCredit.mjs'


process.exitCode = await runCreditCli(process.argv.slice(2))
