//維持本機已存之每個Claude帳號之登入有效: 使用中帳號之較新憑證存回其槽位; 其餘帳號之access token到期者由Claude Code自行換新(以槽位為CLAUDE_CONFIG_DIR執行claude mcp list, 不送訊息、不耗額度)
//用法: node claudeKeep.mjs                 執行一次, 逐帳號印結果(供排程定時呼叫, 建議每10分鐘一次)
//      node claudeKeep.mjs --interval 10   每N分鐘(1至1440之整數)執行一次並常駐; 一台一個, 已有者即印其資訊並離開. 已有自動切換之監看者(claudeRotate.mjs --interval)者亦不另起: 它已順帶執行
//      node claudeKeep.mjs --status        印本機現存之維持登入監看者或「無」
//      node claudeKeep.mjs --stop          請其自行停止並等待結果(不以殺行程停止); 正在換新者處理完該帳號才停止, 最多約120秒
//使用中之登入屬於另一帳號(不是全域設定所記者)時, 存回該帳號之槽位(沒有槽位或槽位讀不到者備份), 全域設定不動, 並以「注意」說明處置: 以claudeSwitch.mjs切換到要使用之帳號(沒有槽位、槽位讀不到、其登入已不可用或可能過期者, 須先以claudeLogin.mjs登入), 切換會先保住使用中之登入
//登入約30天有效, 換新不延長; 到期或登入憑證已作廢者須由使用者重新登入(claudeLogin.mjs, 使用中者於Claude Code執行/login)
//呼叫端之時限: 每個待換新之帳號約3至15秒(隨機器負載而變), 至多約110秒(某帳號逾時者, 該次其餘帳號不再試); 自設時限者請給帳號數乘110秒以上
//請勿強制結束本行程(taskkill、工作管理員、過短之時限): 恰在新權杖已核發而尚未寫入槽位時, 該帳號須重新登入. 停止常駐者用--stop; 按Ctrl+C時(執行一次者與常駐者皆同), 處理完進行中之帳號才結束, 其間再按亦不中斷
//離開碼: 0=正常(含沒有動作、使用中之登入屬於另一帳號而已存回其槽位或備份、未能確認使用中之登入屬於哪個帳號、已有監看者、監看正常結束、--status、--stop成功); 1=執行失敗、有帳號未成或槽位讀不到、認不出使用中之登入屬於哪個帳號(已備份)、前一次切換未完成、停止請求逾時; 2=參數錯誤; 5=有帳號須重新登入(只執行一次時)
import { runKeepCli } from './src/cliKeep.mjs'


process.exitCode = await runKeepCli(process.argv.slice(2), { handleSignals: true })
