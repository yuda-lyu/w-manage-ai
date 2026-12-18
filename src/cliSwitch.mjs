import fs from 'fs'
import WManageAi from './WManageAi.mjs'
import { isSingle } from './claudeMulti.mjs'
import { EXIT, singleHelp } from './cliCommon.mjs'
import { getSessionHint } from './claudeSwitchLog.mjs'


let { listClaude, switchClaude, getClaudePaths } = WManageAi


/**
 * 執行claudeSwitch.mjs(可注入, 供測試); 回傳離開碼
 *
 * @param {Array} args 輸入命令列參數, 第1個為目標email
 * @param {Object} [env={}] 輸入執行環境: opt為轉傳各函數之設定, out與err為輸出函數, observeMs為切換後再看一次全域設定之等待毫秒(預設3000, 0為不看), env為切換後提示所讀之環境變數(預設process.env)
 * @returns {Promise} 回傳Promise, resolve為離開碼: 0=已切換或已是該帳號; 1=用法錯誤或切換失敗; 4=本機槽位不足2個(說明後結束, 不切換)
 */
async function runSwitchCli(args, env = {}) {
    let opt = env.opt ?? {}
    let out = env.out ?? ((s) => console.log(s))
    let err = env.err ?? ((s) => console.error(s))
    let observeMs = env.observeMs ?? 3000
    let email = args[0]
    if (!email) {
        err('用法: node claudeSwitch.mjs <email>')
        return EXIT.fail
    }
    try {
        let rows = await listClaude(opt)
        if (isSingle(rows.length)) {
            for (let line of singleHelp(rows.length)) {
                out(line)
            }
            return EXIT.single
        }
        let r = await switchClaude(email, { ...opt, trigger: 'manual' })
        if (r.already) {
            out(`目前已是 ${r.to}, 未切換(已同步其最新憑證至槽位)`)
        }
        else {
            out(`已切換: ${r.from || '(無)'} -> ${r.to}`)
        }
        for (let w of r.warnings) {
            out(`注意: ${w}`)
        }
        if (!r.already && !r.changed) {
            out(getSessionHint(env.env ?? process.env))
        }

        //再看一次全域設定之帳號是否被Claude Code改回(僅供觀察)
        if (!r.already && observeMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, observeMs))
            let p = getClaudePaths(opt)
            let gc = JSON.parse(fs.readFileSync(p.globalConfigPath, 'utf8'))
            let e = gc.oauthAccount && gc.oauthAccount.emailAddress ? gc.oauthAccount.emailAddress.toLowerCase() : '(無)'
            out(`${observeMs / 1000}秒後全域設定之帳號: ${e}${e === r.to ? '' : '(已被改回, 請回報)'}`)
        }
        return EXIT.ok
    }
    catch (e) {
        err(`切換失敗(${email}): ${e.message}`)
        return EXIT.fail
    }
}


export { runSwitchCli }
