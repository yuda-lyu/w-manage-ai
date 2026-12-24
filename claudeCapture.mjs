//把目前Claude Code使用中之帳號存成槽位
//用法: node claudeCapture.mjs
//重寫該帳號之槽位, 並清除其「可能過期」標記; 之前先偵測未經本套件之切換(擴充功能或/login), 被切離之帳號槽位標記可能過期(處置見claudeList.mjs)
import WManageAi from './src/WManageAi.mjs'


let { captureClaude } = WManageAi

try {
    let r = await captureClaude()
    console.log(`已存入槽位: ${r.email}(方案: ${r.info.subscriptionType || '(未知)'})`)
    for (let w of r.warnings) {
        console.log(`注意: ${w}`)
    }
}
catch (err) {
    console.error(`收錄失敗: ${err.message}`)
    process.exitCode = 1
}
