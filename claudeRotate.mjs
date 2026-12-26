//依額度自動輪換Claude Code使用中之帳號, 並可常駐監看; 換帳號為整台生效(新開之session與不續接之claude -p用新帳號; 已開啟之session能否接續取決於環境變數CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG, 切換後另印提示)
//每次檢查先偵測未經本套件之切換(擴充功能或/login); 被切離之帳號槽位標記可能過期, 候選略過(處置見claudeList.mjs)
//常駐者另於每滿10分鐘順帶維持各帳號之登入(同claudeKeep.mjs執行一次), 有動作或須處置者印出並記於切換日誌, 狀態未變者不重複
//用法: node claudeRotate.mjs [--emails a@x.com,b@x.com] [--threshold 99.5] [--interval 1 [--until-switched]] [--log 檔]
//      node claudeRotate.mjs --status      印本機現存之監看者(pid、模式、起始時間、log路徑)或「無」
//      node claudeRotate.mjs --stop        請現存之監看者自行停止並等待結果(不以殺行程停止); 正在換新者處理完該帳號才停止, 最多約120秒
//請勿強制結束常駐者: 恰在換新途中者, 該帳號可能須重新登入. 按Ctrl+C者, 處理完進行中之帳號才結束(同--stop), 其間再按亦不中斷
//切換之前須查證使用中之登入屬於哪個帳號而問不到者, 該次不切換, 下次再判
//  --emails          輪換清單(逗號分隔, 依序); 省略則取全部槽位(每次檢查重讀, 其後新登入之帳號自動納入); 帳號皆須先以claudeLogin.mjs或claudeCapture.mjs備妥
//  --threshold       達此使用百分比即切換, 預設99.5(額度端點之精確值為小數一位, 真到100時進行中之請求已會被拒)
//  --interval        每N分鐘(1至1440之整數)檢查一次並常駐執行; 未給則只檢查一次即結束(供工作排程器定時呼叫); 常駐一律為本機唯一之監看者, 已有監看者即印其資訊並離開, 不另起
//  --until-switched  須配--interval: 切換至額度已知未達門檻之帳號後即停止並結束行程(換到額度未知之帳號者待確認後才停)
//  --log             每行輸出亦追加寫入此檔(UTC+8時戳); 檔逾1 MB改名為<檔>.1再續寫, 只留一份舊檔
//本機不足2個帳號時印說明(收錄目前帳號: claudeCapture.mjs; 登入其他帳號: claudeLogin.mjs <email>)
//離開碼: 0=正常(未達門檻、已切換、使用中帳號不在清單、另一個輪換正在執行、槽位正在換新或寫入、已有監看者、監看正常結束、--status、--stop成功); 1=執行失敗、查不到額度、未能確認使用中之登入屬於哪個帳號(只檢查一次時)、前一次切換未完成(只檢查一次時)、停止請求逾時; 2=參數錯誤; 3=清單內已無可用帳號(只檢查一次時); 4=本機帳號不足2個(說明後結束)
import { runRotateCli } from './src/cliRotate.mjs'


process.exitCode = await runRotateCli(process.argv.slice(2), { handleSignals: true })
