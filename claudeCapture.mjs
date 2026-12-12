//把目前Claude Code使用中之帳號存成槽位
//用法: node claudeCapture.mjs
import WManageAi from './src/WManageAi.mjs'


let { captureClaude } = WManageAi

try {
    let r = await captureClaude()
    console.log(`已存入槽位: ${r.email}(方案: ${r.info.subscriptionType || '(未知)'})`)
}
catch (err) {
    console.error(`收錄失敗: ${err.message}`)
    process.exitCode = 1
}
