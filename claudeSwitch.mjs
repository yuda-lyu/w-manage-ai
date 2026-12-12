//切換Claude Code使用中之帳號
//用法: node claudeSwitch.mjs <email>
import fs from 'fs'
import WManageAi from './src/WManageAi.mjs'


let { switchClaude, getClaudePaths } = WManageAi

let email = process.argv[2]
if (!email) {
    console.error('用法: node claudeSwitch.mjs <email>')
    process.exit(1)
}
try {
    let r = await switchClaude(email)
    if (r.already) {
        console.log(`目前已是 ${r.to}, 未切換(已同步其最新憑證至槽位)`)
    }
    else {
        console.log(`已切換: ${r.from || '(無)'} -> ${r.to}`)
    }
    for (let w of r.warnings) {
        console.log(`注意: ${w}`)
    }

    //3秒後再看一次全域設定之帳號是否被Claude Code改回(僅供觀察)
    if (!r.already) {
        await new Promise((resolve) => setTimeout(resolve, 3000))
        let p = getClaudePaths()
        let gc = JSON.parse(fs.readFileSync(p.globalConfigPath, 'utf8'))
        let e = gc.oauthAccount && gc.oauthAccount.emailAddress ? gc.oauthAccount.emailAddress.toLowerCase() : '(無)'
        console.log(`3秒後全域設定之帳號: ${e}${e === r.to ? '' : '(已被改回, 請回報)'}`)
    }
}
catch (err) {
    console.error(`切換失敗(${email}): ${err.message}`)
    process.exitCode = 1
}
