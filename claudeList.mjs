//列出已存之Claude帳號槽位與目前使用中之帳號(不顯示任何權杖)
//用法: node claudeList.mjs
import WManageAi from './src/WManageAi.mjs'


let { listClaude } = WManageAi

try {
    let rs = await listClaude()
    if (rs.length === 0) {
        console.log('尚無槽位, 請先執行 node claudeLogin.mjs 或 node claudeCapture.mjs')
    }
    for (let r of rs) {
        let at = r.accessTokenExpiresInMin === null ? '?' : (r.accessTokenExpiresInMin > 0 ? `${r.accessTokenExpiresInMin}分後過期` : '已過期(使用時由Claude Code自行刷新)')
        let rt = r.refreshTokenExpiresInDays === null ? '?' : `${r.refreshTokenExpiresInDays}天`
        console.log(`${r.active ? '*' : ' '} ${r.email}  方案:${r.subscriptionType || '?'}  access token:${at}  登入剩:${rt}  來源:${r.source}  存於:${r.savedAt}`)
    }
    console.log('(* 為目前使用中)')
}
catch (err) {
    console.error(`列出失敗: ${err.message}`)
    process.exitCode = 1
}
