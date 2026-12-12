//登入一個Claude帳號並存成槽位(不影響目前VS Code使用中之帳號)
//用法: node claudeLogin.mjs [email]
import WManageAi from './src/WManageAi.mjs'


let { loginClaude } = WManageAi

let email = process.argv[2]
console.log('即將開啟Claude官方登入頁, 請以要加入之帳號完成登入...')
try {
    let r = await loginClaude(email ? { email } : {})
    console.log(`已存入槽位: ${r.email}`)
    console.log(`方案: ${r.info.subscriptionType || '(未知)'}, refresh token 剩 ${r.info.refreshTokenExpiresAt ? ((r.info.refreshTokenExpiresAt - Date.now()) / 86400000).toFixed(1) : '?'} 天`)
    for (let w of r.warnings) {
        console.log(`注意: ${w}`)
    }
}
catch (err) {
    console.error(`登入失敗: ${err.message}${err.staging ? `(暫存資料夾: ${err.staging})` : ''}`)
    process.exitCode = 1
}
