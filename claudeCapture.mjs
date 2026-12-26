//把目前Claude Code使用中之帳號存成槽位
//用法: node claudeCapture.mjs
//重寫該帳號之槽位, 並清除其「可能過期」標記; 之前先偵測未經本套件之切換(擴充功能或/login), 被切離之帳號槽位標記可能過期(處置見claudeList.mjs). 槽位所存者較新(其後另以claudeLogin.mjs重新登入, 或已另行換新)者不覆寫, 並以「注意」說明
//本機檔案不足以佐證使用中之登入屬於哪個帳號者(如尚無槽位), 存入之前先查詢一次(連網, 只讀, 最多10秒), 與另一帳號之槽位所存者為同一份者不必查詢; 問不到者照全域設定所記存入並以「注意」說明
//屬另一帳號者: 先存回該帳號之槽位(沒有槽位或槽位讀不到者備份), 再以離開碼1拒絕收錄為全域設定所記之帳號; 訊息寫明存於何處與處置(以claudeSwitch.mjs切換到要使用之帳號, 或以claudeLogin.mjs收錄該帳號)
//認不出屬於哪個帳號者, 先備份使用中之憑證再拒絕, 訊息寫明備份之檔名與處置
import WManageAi from './src/WManageAi.mjs'


let { captureClaude } = WManageAi

try {
    let r = await captureClaude()
    console.log(`${r.slotKept ? '槽位所存者較新, 未覆寫' : '已存入槽位'}: ${r.email}(方案: ${r.info.subscriptionType || '(未知)'})`)
    for (let w of r.warnings) {
        console.log(`注意: ${w}`)
    }
}
catch (err) {
    console.error(`收錄失敗: ${err.message}`)
    for (let w of err.warnings ?? []) {
        console.error(`注意: ${w}`)
    }
    process.exitCode = 1
}
