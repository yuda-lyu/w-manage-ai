import time2msTZ from 'wsemi/src/time2msTZ.mjs'
import WManageAi from './WManageAi.mjs'
import { isEmail } from './claudeStore.mjs'
import { localZone } from './claudeCredit.mjs'
import { EXIT, parseFlags, maskCtl, toNum, fmtMinute, creditText } from './cliCommon.mjs'


let { getClaudePaths, setClaudeCredit, addClaudeCreditUsage, listClaudeCredits, removeClaudeCredit } = WManageAi


let SET_USAGE = '--set <email> --amount <總額> --remaining <剩餘> --reset "YYYY-MM-DD HH:mm"'


let usage = `用法: node claudeCredit.mjs [${SET_USAGE}] | --add <email> --usd <金額> | --remove <email>`


//PARTNERS, 各動作另須給之參數
let PARTNERS = { '--set': ['--amount', '--remaining', '--reset'], '--add': ['--usd'], '--remove': [] }


//localMs, 本機時區之時刻(YYYY-MM-DD HH:mm, 可另帶秒, 可以T分隔)轉毫秒; 格式不合, 或因夏令時間開始而不存在之時刻為null, 因夏令時間結束而出現兩次者取較早
function localMs(s) {
    let m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(:\d{2})?$/.exec(s)
    if (m === null) {
        return null
    }
    let wall = `${m[1]}T${m[2]}${m[3] ?? ':00'}`
    let ms = time2msTZ(wall, localZone())
    return ms === time2msTZ(wall, localZone(), { disambiguation: 'earlier' }) ? ms : null //不存在者, 兩種取法各往後與往前推移
}


/**
 * 解析claudeCredit.mjs之參數
 *
 * @param {Array} args 輸入命令列參數
 * @param {Number} now 輸入現在時刻毫秒
 * @returns {Object} 回傳{ action, email, amount, remaining, resetAt, usd }, action為'list'、'set'、'add'或'remove'(只帶該動作所用者); 參數不合者拋錯, 訊息不帶輸入值(不認得之參數除外)
 */
function parseCreditArgs(args, now) {
    let o = parseFlags(args, { values: Object.entries(PARTNERS).flat(2) })
    let acts = Object.keys(PARTNERS).filter((k) => k in o)
    if (acts.length > 1) {
        throw new Error('--set、--add 與 --remove 只能擇一')
    }
    for (let [act, keys] of Object.entries(PARTNERS)) {
        let extra = acts[0] === act ? undefined : keys.find((k) => k in o)
        if (extra !== undefined) {
            throw new Error(`${extra} 須配 ${act}`)
        }
    }
    if (acts.length === 0) {
        return { action: 'list' }
    }
    let act = acts[0]
    if (PARTNERS[act].some((k) => !(k in o))) {
        throw new Error(`${act} 須另給 ${act === '--set' ? '--amount、--remaining 與 --reset' : '--usd'}`)
    }
    let email = o[act]
    if (!isEmail(email)) {
        throw new Error(`${act} 之值須為email`)
    }
    if (act === '--remove') {
        return { action: 'remove', email }
    }
    if (act === '--add') {
        let usd = toNum(o['--usd'])
        if (Number.isNaN(usd)) {
            throw new Error('--usd 須為不小於0之數字')
        }
        return { action: 'add', email, usd }
    }
    let amount = toNum(o['--amount'])
    if (!(amount > 0)) {
        throw new Error('--amount 須為大於0之數字')
    }
    let remaining = toNum(o['--remaining'])
    if (!(remaining <= amount)) {
        throw new Error('--remaining 須為0至 --amount 之數字')
    }
    let resetAt = localMs(o['--reset'])
    if (resetAt === null) {
        throw new Error('--reset 須為本機時區之時刻, 格式 "YYYY-MM-DD HH:mm"')
    }
    if (resetAt <= now) {
        throw new Error('--reset 須晚於現在')
    }
    return { action: 'set', email, amount, remaining, resetAt }
}


//ACTIONS, 各動作之執行, 回傳輸出之各行
let ACTIONS = {
    set: async ({ email, amount, remaining, resetAt }, opt) => {
        let r = await setClaudeCredit(email, { amount, remaining, resetAt }, opt)
        return [`已記下 ${r.email}: 剩 ${r.remaining.toFixed(2)} / ${r.amount} 美元, 重置 ${fmtMinute(r.resetAt)}`]
    },
    add: async ({ email, usd }, opt) => {
        let r = await addClaudeCreditUsage(email, { usd }, opt)
        return [`已記下 ${r.email} 之花費 ${r.usd} 美元`]
    },
    remove: async ({ email }, opt) => {
        let r = await removeClaudeCredit(email, opt)
        return [r.removed ? `已移除 ${r.email} 之設定` : `${r.email} 沒有設定, 未變更`]
    },
    list: async (o, opt) => {
        let rows = await listClaudeCredits(opt)
        if (rows.length === 0) {
            return [
                '尚未設定任何帳號之贈送額度',
                '請以該帳號登入 Console(platform.claude.com)之 Billing 頁, 看其總額、剩餘與重置時刻後, 執行:',
                `  node claudeCredit.mjs ${SET_USAGE}`,
            ]
        }
        return [
            ...rows.map((c) => `${maskCtl(c.email)}  ${creditText(c)}  依 ${fmtMinute(c.seenAt)} 所見`),
            '(推算 = 所見之餘額 - 其後記下之花費, 為上限; 確切數字見各帳號之 Console Billing 頁)',
        ]
    },
}


/**
 * 執行claudeCredit.mjs(可注入, 供測試); 回傳離開碼
 *
 * @param {Array} args 輸入命令列參數, 見usage
 * @param {Object} [env={}] 輸入執行環境: opt為轉傳各函數之設定, out與err為輸出函數
 * @returns {Promise} 回傳Promise, resolve為離開碼: 0=完成(含沒有設定可移除); 1=執行失敗(帳號不明、檔案讀不到或寫不進); 2=參數錯誤
 */
async function runCreditCli(args, env = {}) {
    let out = env.out ?? ((s) => console.log(s))
    let err = env.err ?? ((s) => console.error(s))
    let o = null
    try {
        o = parseCreditArgs(args, Date.now())
    }
    catch (e) {
        err(`${e.message}\n${usage}`)
        return EXIT.usage
    }
    try {
        for (let line of await ACTIONS[o.action](o, env.opt)) {
            out(line)
        }
        return EXIT.ok
    }
    catch (e) {
        err(`執行失敗: ${e.message}`)
        if (e.file) {
            err(`請修正槽位根目錄(${getClaudePaths(env.opt).slotsRoot})內之 ${e.file}, 或刪除該檔後以 node claudeCredit.mjs --set 依 Billing 頁重新設定`)
        }
        return EXIT.fail
    }
}


export { runCreditCli }
