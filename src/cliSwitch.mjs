import delay from 'wsemi/src/delay.mjs'
import fsReadJson from 'wsemi/src/fsReadJson.mjs'
import isestr from 'wsemi/src/isestr.mjs'
import WManageAi from './WManageAi.mjs'
import { countUsable, isSingle } from './claudeMulti.mjs'
import { scanSlots, accountOf, targetOf } from './claudeSlots.mjs'
import { readLive, readMarker, isUnfinished } from './claudeOwner.mjs'
import { listRenewing } from './claudeSlotsLock.mjs'
import { EXIT, maskCtl, singleHelp } from './cliCommon.mjs'
import { getSessionHint } from './claudeSwitchLog.mjs'


let { listClaude, switchClaude, getClaudePaths } = WManageAi


//isExempt, 可用帳號不足2個而仍照常執行所指定之切換者: 有未完成之切換(含標記讀不到者), 切換使其了結; 有未完成換新之紀錄者, 切換時先予復原, 目標可能隨即可用; 使用中之登入已被清空而其槽位可用者, 切換過去即恢復
async function isExempt(opt, email, rows) {
    let p = getClaudePaths(opt)
    if (listRenewing(p.slotsRoot).length > 0) {
        return true
    }
    let live = await readLive(p)
    let target = targetOf(email.trim().toLowerCase(), live, await scanSlots(p.slotsRoot))
    return rows.some((r) => r.signedOut && r.switchable && r.email === target?.email) || isUnfinished(await readMarker(p, live))
}


/**
 * 執行claudeSwitch.mjs(可注入, 供測試); 回傳離開碼
 *
 * @param {Array} args 輸入命令列參數, 第1個為目標email
 * @param {Object} [env={}] 輸入執行環境: opt為轉傳各函數之設定, out與err為輸出函數, observeMs為切換後再看一次全域設定之等待毫秒(預設3000, 0為不看), env為切換後提示所讀之環境變數(預設process.env)
 * @returns {Promise} 回傳Promise, resolve為離開碼: 0=已切換或已是該帳號; 1=用法錯誤或切換失敗; 4=本機可用帳號不足2個(說明後結束, 不切換; 不受此限而照常執行者見isExempt)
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
        let usable = countUsable(rows)
        if (isSingle(usable) && !(await isExempt(opt, email, rows))) {
            for (let line of singleHelp(usable, rows.length)) {
                out(line)
            }
            return EXIT.single
        }
        let r = await switchClaude(email, { ...opt, trigger: 'manual' })
        if (r.already) {
            out(`目前已是 ${r.to}, 未切換(${r.slotKept ? '槽位所存者較新, 未同步' : '已同步其最新憑證至槽位'})`)
        }
        else {
            out(`已切換: ${maskCtl(r.from) || '(無)'} -> ${r.to}`)
        }
        for (let w of r.warnings) {
            out(`注意: ${w}`)
        }
        if (!r.already && !r.changed) {
            out(getSessionHint(env.env ?? process.env))
        }

        //再看一次全域設定之帳號是否被Claude Code改回(僅供觀察: 切換已完成, 此時讀不到或解析不了只提示, 不算切換失敗)
        if (!r.already && observeMs > 0) {
            await delay(observeMs)
            let p = getClaudePaths(opt)
            let gc = fsReadJson(p.globalConfigPath)
            if (gc.error) {
                out(`注意: ${observeMs / 1000}秒後讀不到全域設定(${gc.error.code ?? 'invalid json'}), 未能確認帳號是否被改回; 切換已完成`)
                return EXIT.ok
            }
            let oauthAccount = gc.success?.oauthAccount
            let e = isestr(oauthAccount?.emailAddress) ? accountOf({ oauthAccount }, await scanSlots(p.slotsRoot).catch(() => [])).email : '(無)'
            out(`${observeMs / 1000}秒後全域設定之帳號: ${maskCtl(e)}${e === r.to ? '' : '(已被改回, 請回報)'}`)
        }
        return EXIT.ok
    }
    catch (e) {
        err(`切換失敗(${email}): ${e.message}`)
        for (let w of e.warnings ?? []) {
            err(`注意: ${w}`)
        }
        return EXIT.fail
    }
}


export { runSwitchCli }
