import WManageAi from './WManageAi.mjs'
import { countUsable, isSingle } from './claudeMulti.mjs'
import { EXIT, fmtTime, parseFlags, singleHelp } from './cliCommon.mjs'
import { STALE_REMEDY } from './claudeActive.mjs'


let { listClaude } = WManageAi


//UNREADABLE_REMEDY, 讀不到或格式不合之槽位之處置: 該帳號使用中者收錄即重建, 否則重新登入
let UNREADABLE_REMEDY = '該槽位內之檔讀不到或格式不合; 該帳號使用中者執行 node claudeCapture.mjs 即重建, 否則請使用者重新登入該帳號(node claudeLogin.mjs <email>)'


let usage = '用法: node claudeList.mjs [--quota]'


function quotaLines(r) {
    if (r.quotaState === 'expired') {
        return ['    額度: access token 已過期或即將過期, 不查(使用時由Claude Code自行刷新)']
    }
    if (r.quotaState === 'error') {
        return [`    額度: 查詢失敗(${r.quota.error})`]
    }
    if (r.quota.windows.length === 0) {
        return ['    額度: 無視窗資料']
    }
    //額度來源之label可能已帶範圍字樣(如7天(Fable)), 已以該範圍結尾者不再重複
    let nameOf = (w) => `${w.label || '?'}${w.scope && !w.label.endsWith(`(${w.scope})`) ? `(${w.scope})` : ''}`
    return r.quota.windows.map((w) => `    額度 ${nameOf(w)}: ${w.usedPercent === null ? '?' : `${w.usedPercent}%`}  重置: ${w.resetAt ? fmtTime(w.resetAt) : '?'}(UTC+8)`)
}


/**
 * 執行claudeList.mjs(可注入, 供測試); 回傳離開碼
 *
 * @param {Array} args 輸入命令列參數, 可給--quota
 * @param {Object} [env={}] 輸入執行環境: opt為轉傳listClaude之設定, out與err為輸出函數
 * @returns {Promise} 回傳Promise, resolve為離開碼: 0=已列出(可用帳號不足2個者另印說明, 寫明槽位數與其中可用者); 1=列出失敗; 2=參數錯誤
 */
async function runListCli(args, env = {}) {
    let out = env.out ?? ((s) => console.log(s))
    let err = env.err ?? ((s) => console.error(s))
    let o = null
    try {
        o = parseFlags(args, { flags: ['--quota'] })
    }
    catch (e) {
        err(`${e.message}\n${usage}`)
        return EXIT.usage
    }
    try {
        let rs = await listClaude({ ...(env.opt ?? {}), withQuota: o['--quota'] === true })
        if (rs.length === 0) {
            out('尚無槽位, 請先執行 node claudeLogin.mjs 或 node claudeCapture.mjs')
        }
        for (let r of rs) {
            let at = r.accessTokenExpiresInMin === null ? '?' : (r.accessTokenExpiresInMin > 0 ? `${r.accessTokenExpiresInMin}分後過期` : '已過期(使用時由Claude Code自行刷新)')
            let rt = r.refreshTokenExpiresInDays === null ? '?' : `${r.refreshTokenExpiresInDays}天`
            out(`${r.active ? '*' : ' '} ${r.email}  ${r.switchable ? '[可切換]' : '[不可切換]'}${r.stale ? '[可能過期]' : ''}${r.unreadable ? `[讀不到 ${r.unreadable}]` : ''}  方案:${r.subscriptionType || '?'}  access token:${at}  登入剩:${rt}  來源:${r.source}  存於:${r.savedAt}`)
            if (r.stale) {
                out(`    ${STALE_REMEDY}`)
            }
            if (r.unreadable) {
                out(`    ${UNREADABLE_REMEDY}`)
            }
            if (o['--quota']) {
                for (let line of quotaLines(r)) {
                    out(line)
                }
            }
        }
        out(`(* 為目前使用中; 可切換 = 非使用中、憑證有效且登入未過期${rs.some((r) => r.stale) ? ', 未標記[可能過期]' : ''})`)
        let usable = countUsable(rs)
        if (isSingle(usable)) {
            for (let line of singleHelp(usable, rs.length)) {
                out(line)
            }
        }
        return EXIT.ok
    }
    catch (e) {
        err(`列出失敗: ${e.message}`)
        return EXIT.fail
    }
}


export { runListCli }
