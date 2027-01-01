import WManageAi from './WManageAi.mjs'
import { countUsable, isSingle } from './claudeMulti.mjs'
import { EXIT, fmtTime, parseFlags, maskCtl, BAD_NAME_REMEDY, signedOutText, creditText, singleHelp } from './cliCommon.mjs'
import { BAD_NAME } from './claudeStore.mjs'
import { STALE_REMEDY } from './claudeActive.mjs'
import { listRenewing } from './claudeSlotsLock.mjs'


let { listClaude, getClaudePaths } = WManageAi


//UNREADABLE_REMEDY, 讀不到或格式不合之槽位之處置, 不論該帳號是否使用中皆同
let UNREADABLE_REMEDY = '該槽位內之檔讀不到或格式不合; 請使用者重新登入該帳號(node claudeLogin.mjs <email>)'


//RENEWING_REMEDY, 讀不到而有未完成換新之紀錄者之處置: 其下一次維持或切換時即復原
let RENEWING_REMEDY = '該槽位正在換新, 或前次換新中途被結束; 執行 node claudeKeep.mjs 即復原'


//reloginText, 登入憑證已不可用之帳號之處置
let reloginText = (r) => `登入憑證已不可用: ${r.active ? '請使用者於 Claude Code 執行 /login' : `請使用者執行 node claudeLogin.mjs ${r.email} 重新登入(會開瀏覽器)`}`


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


//creditLines, 該帳號每月贈送之API額度, 未設定者不印
function creditLines(c) {
    if (c === null) {
        return []
    }
    return [`    額度 API 贈送(每月): ${c.error ? `讀不到(${c.error}); 處置見 node claudeCredit.mjs` : creditText(c)}`]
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
            let isBadName = r.unreadable === BAD_NAME
            let rt = r.refreshTokenExpiresInDays === null ? '?' : `${r.refreshTokenExpiresInDays}天`
            out(`${r.active ? '*' : ' '} ${maskCtl(r.email)}  ${r.switchable ? '[可切換]' : '[不可切換]'}${r.borrowed ? '[借用中]' : ''}${r.stale ? '[可能過期]' : ''}${r.relogin ? '[須重新登入]' : ''}${r.signedOut ? '[使用中之登入已失效]' : ''}${r.unreadable ? (isBadName ? '[名稱不合規則]' : `[讀不到 ${r.unreadable}]`) : ''}  方案:${r.subscriptionType || '?'}  access token:${at}  登入剩:${rt}  來源:${r.source}  存於:${r.savedAt}`)
            if (r.signedOut) {
                out(`    ${signedOutText(r.email, { state: isBadName ? 'bad-name' : r.slotState, switchable: r.switchable, reason: r.unreadable })}`) //槽位之登入亦不可用或可能過期者, 處置相同
            }
            else if (r.relogin) {
                out(`    ${reloginText(r)}`) //同時標記可能過期者, 處置相同, 只印此
            }
            else if (r.stale) {
                out(`    ${STALE_REMEDY}`)
            }
            else if (r.borrowed) {
                out('    另一行程正借用此帳號執行 Claude Code, 該行程結束後才可切換過去')
            }
            if (isBadName) {
                out(`    ${BAD_NAME_REMEDY}`)
            }
            else if (r.unreadable) {
                let renewing = listRenewing(getClaudePaths(env.opt).slotsRoot).some((n) => n.toLowerCase() === r.email)
                out(`    ${renewing ? RENEWING_REMEDY : UNREADABLE_REMEDY}`)
            }
            if (o['--quota']) {
                for (let line of [...quotaLines(r), ...creditLines(r.apiCredit)]) {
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
