import fs from 'fs'
import path from 'path'
import isestr from 'wsemi/src/isestr.mjs'
import isobj from 'wsemi/src/isobj.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import genErr from 'wsemi/src/genErr.mjs'
import addMonth from 'wsemi/src/addMonth.mjs'
import getMonthLastDay from 'wsemi/src/getMonthLastDay.mjs'
import timeTZ2ms from 'wsemi/src/timeTZ2ms.mjs'
import time2msTZ from 'wsemi/src/time2msTZ.mjs'
import datems2strTZ from 'wsemi/src/datems2strTZ.mjs'
import { getClaudePaths } from './claudePaths.mjs'
import { withDirLocks } from './dirLock.mjs'
import { readJsonFile, parseText, appendLine, writeTextAtomic, normEmail, isEmail } from './claudeStore.mjs'
import { nameOf, scanSlots, accountOf, targetOf } from './claudeSlots.mjs'
import { readLive } from './claudeOwner.mjs'


//各帳號每月贈送之API額度(R20): 官方只於Console之Billing頁顯示餘額而沒有查詢介面, 故記下使用者所見之餘額, 減去其後已知之花費, 推算剩餘; 不連網
//與訂閱之5小時、7天額度無關, 自動切換(rotateClaude)與維持登入(keepClaude)皆不讀此處


//CREDIT_FILE, 各帳號之設定: { <帳號名稱>: { amount, remaining, resetAt, timeZone, seenAt } }; 底線開頭, 列出槽位時略過
let CREDIT_FILE = '_credit.json'


//USAGE_FILE, 花費紀錄, 一列一筆: { email, at, usd, empty }, empty為true時才有; 只附加, 不改寫既有之列
let USAGE_FILE = '_credit.jsonl'


//CREDIT_LOCK, 寫入兩檔者互斥(各次只寫一小段, 不與槽位鎖共用, 換新或切換進行中亦可記花費); 等候之上限(約16至32秒)大於殘留判定, 等得到接手
let CREDIT_LOCK = { name: '_credit.lock', staleMs: 10000 }
let LOCK_WAIT = { retries: 400, minWaitMs: 40, maxWaitMs: 80 }


let MOMENT = 'a time with its offset like 2027-01-20T09:30:00+08:00, or milliseconds'


//momentMs, 時刻轉毫秒: 毫秒數值, 或帶時差之字串(YYYY-MM-DDTHH:mm:ss[.SSS]加Z或±HH:mm); 無效, 或年份不在0000至9999者為null
function momentMs(v) {
    let ms = typeof v === 'number' ? v : timeTZ2ms(v)
    return Number.isSafeInteger(ms) && datems2strTZ(ms, 'UTC') !== '' ? ms : null
}


let isMoment = (v) => momentMs(v) !== null


let isZone = (v) => isestr(v) && datems2strTZ(0, v) !== ''


//localZone, 本機時區之名稱
let localZone = () => new Intl.DateTimeFormat().resolvedOptions().timeZone


let toIso = (ms) => new Date(ms).toISOString()


//toFixed6, 去除浮點運算之尾數
let toFixed6 = (v) => Number(v.toFixed(6))


//need, 必給之鍵: read為讀取函數(rd.strict或rd.strictNum), 未給者與無效者同一訊息
function need(name, read, key, spec, desc) {
    let v = read(key, null, spec, desc)
    if (v === null) {
        throw new Error(`invalid ${name}.${key}: must be ${desc}`)
    }
    return v
}


/**
 * 檢測一筆設定, 時刻轉為毫秒; 使用者所給者與檔內所存者共用
 *
 * @param {Object} v 輸入{ amount, remaining, resetAt, timeZone, seenAt }
 * @param {Object} [def={}] 輸入未給時之預設{ timeZone, seenAt }, 沒有預設者為必給
 * @returns {Object} 回傳{ amount, remaining, resetAt, timeZone, seenAt }, 任一無效者拋錯
 */
function toCredit(v, def = {}) {
    let name = 'credit'
    let rd = getOptReader('w-manage-ai credit', v, { name })
    let amount = need(name, rd.strictNum, 'amount', { gt: 0 }, 'a positive number')
    let remaining = need(name, rd.strictNum, 'remaining', { min: 0, max: amount }, 'a number from 0 to credit.amount')
    let resetAt = momentMs(need(name, rd.strict, 'resetAt', isMoment, MOMENT))
    let timeZone = rd.strict('timeZone', def.timeZone ?? null, isZone, 'an IANA time zone name like Asia/Taipei')
    let seenAt = momentMs(rd.strict('seenAt', def.seenAt ?? null, isMoment, MOMENT))
    if (timeZone === null || seenAt === null) {
        throw new Error('invalid credit: timeZone or seenAt missing')
    }
    if (resetAt <= seenAt) {
        throw new Error('invalid credit.resetAt: must be later than credit.seenAt')
    }
    return { amount, remaining, resetAt, timeZone, seenAt }
}


/**
 * 檢測一筆花費, 時刻轉為毫秒; 使用者所給者與檔內所存者共用
 *
 * @param {Object} v 輸入{ usd, at, empty }, usd須明給(查不到金額者為null)
 * @param {Number|null} [defAt=null] 輸入at未給時之預設毫秒, 沒有者為必給
 * @returns {Object} 回傳{ at, usd, empty }, 任一無效者拋錯
 */
function toUsage(v, defAt = null) {
    let name = 'usage'
    let rd = getOptReader('w-manage-ai usage', v, { name })
    let usd = rd.assertOpt().read('usd') === null ? null : need(name, rd.strictNum, 'usd', { min: 0 }, 'a non-negative number or null')
    let at = momentMs(need(name, (key, def, ...rest) => rd.strict(key, defAt, ...rest), 'at', isMoment, MOMENT))
    let empty = rd.strict('empty', false, (x) => typeof x === 'boolean', 'a boolean')
    return { at, usd, empty }
}


//readStored, 讀取並檢測一檔, 檔案不存在為null; 讀不到或內容不合者拋錯(訊息固定, 只帶檔名與列號), 另帶file為檔名
async function readStored(slotsRoot, name, parse, check) {
    let fp = path.join(slotsRoot, name)
    try {
        let r = await readJsonFile(fp, { parse })
        if (r === null) {
            return null
        }
        try {
            return check(r.json)
        }
        catch (err) {
            throw new Error(parseText(fp, err.line))
        }
    }
    catch (err) {
        throw Object.assign(err, { file: name })
    }
}


//readCredits, 讀取各帳號之設定{ <帳號名稱>: toCredit之結果 }, 檔案不存在為空物件; 任一帳號之設定不合者整檔視為讀不到
async function readCredits(slotsRoot) {
    let r = await readStored(slotsRoot, CREDIT_FILE, JSON.parse, (json) => {
        if (!isobj(json)) {
            throw new Error('not an object')
        }
        return Object.fromEntries(Object.entries(json).map(([email, c]) => {
            if (normEmail(email) !== email) {
                throw new Error('not an account name')
            }
            return [email, toCredit(c)]
        }))
    })
    return r ?? {}
}


//atLine, 執行fn, 拋錯者改拋帶line(列號)之Error
function atLine(line, fn) {
    try {
        return fn()
    }
    catch (err) {
        throw Object.assign(new Error('bad line'), { line })
    }
}


//readUsages, 讀取花費紀錄[{ email, at, usd, empty }], 檔案不存在為空陣列, 空白列略過; 任一列不合者整檔視為讀不到(略過該列即少算花費)
async function readUsages(slotsRoot) {
    let parse = (text) => text.split('\n').map((s, i) => ({ s, line: i + 1 })).filter(({ s }) => s.trim() !== '').map(({ s, line }) => ({ line, json: atLine(line, () => JSON.parse(s)) }))
    let r = await readStored(slotsRoot, USAGE_FILE, parse, (rows) => rows.map(({ line, json }) => atLine(line, () => {
        if (!isobj(json) || normEmail(json.email) !== json.email) {
            throw new Error('not a usage of an account')
        }
        return { email: json.email, ...toUsage(json) }
    })))
    return r ?? []
}


//monthsAfter, 時刻(毫秒)於該時區所示者之n個月後同日同時, 該月沒有這一天者取月底; 當地時刻因夏令時間而不存在者往後推移, 出現兩次者取較早(time2msTZ之預設)
function monthsAfter(ms, n, timeZone) {
    let wall = datems2strTZ(ms, timeZone) //YYYY-MM-DDTHH:mm:ss.SSS±HH:mm
    let month = addMonth(wall.slice(0, 7), n)
    let day = `${month}${wall.slice(7, 10)}`
    let last = getMonthLastDay(month)
    let r = time2msTZ(`${day > last ? last : day}${wall.slice(10, 23)}`, timeZone)
    if (r === null) {
        throw new Error('can not compute the next reset of the credit')
    }
    return r
}


/**
 * 推算一個帳號現在之剩餘
 *
 * 本期之起點為看到之時刻, 餘額為所見者; 重置時刻一到即改以該次重置為起點, 餘額為總額. 下次重置皆由所記之重置時刻加整月推得, 故該月沒有這一天者取月底, 下個月仍回到原日.
 * 花費取[起點, 下次重置)之間者, 恰於起點者計入(無從得知所見之餘額是否已含, 取較少之剩餘).
 *
 * @param {Object} c 輸入toCredit之結果
 * @param {Array} usages 輸入該帳號之花費紀錄
 * @param {Number} now 輸入現在時刻毫秒
 * @returns {Object} 回傳{ amount, remaining, usedPercent, resetAt, seenAt, unknown, empty, estimated }
 */
function estimate(c, usages, now) {
    let from = c.seenAt
    let base = c.remaining
    let resetAt = c.resetAt
    for (let n = 1; resetAt <= now; n++) {
        from = resetAt
        base = c.amount
        resetAt = monthsAfter(c.resetAt, n, c.timeZone)
    }
    let own = usages.filter((u) => u.at >= from && u.at < resetAt)
    let empty = own.some((u) => u.empty)
    let spent = own.reduce((sum, u) => sum + (u.usd ?? 0), 0)
    let remaining = empty ? 0 : toFixed6(Math.max(0, base - spent))
    return {
        amount: c.amount,
        remaining,
        usedPercent: toFixed6((c.amount - remaining) / c.amount * 100),
        resetAt: toIso(resetAt),
        seenAt: toIso(c.seenAt),
        unknown: own.filter((u) => u.usd === null).length,
        empty,
        estimated: true,
    }
}


//estimateAll, 推算各帳號[{ email, ...estimate之結果 }]
let estimateAll = (credits, usages, now) => Object.entries(credits).map(([email, c]) => ({ email, ...estimate(c, usages.filter((u) => u.email === email), now) }))


/**
 * 各帳號之贈送額度, 供listClaude逐列取用; 讀不到者不拋錯
 *
 * @param {String} slotsRoot 輸入槽位根目錄
 * @param {Number} now 輸入現在時刻毫秒
 * @returns {Promise} 回傳Promise, resolve為(email)=>值之函數, email為帳號名稱; 值為推算之結果(同listClaudeCredits之元素, 不含email)、null(未設定)或{ error }(讀不到, error為固定訊息). 設定檔讀不到者, 無從得知哪些帳號有設定, 一律為error
 */
async function readCreditOf(slotsRoot, now) {
    let credits = {}
    try {
        credits = await readCredits(slotsRoot)
        if (Object.keys(credits).length === 0) {
            return () => null
        }
        let found = new Map(estimateAll(credits, await readUsages(slotsRoot), now).map(({ email, ...rest }) => [email, rest]))
        return (email) => found.get(email) ?? null
    }
    catch (err) {
        let isAll = err.file === CREDIT_FILE
        return (email) => (isAll || Object.hasOwn(credits, email) ? { error: err.message } : null)
    }
}


//accountName, 使用者所指定之帳號(email: 名稱或現在之email, 已正規化)之名稱(見claudeSlots): 有槽位者為槽位名, 使用中而沒有槽位者為其email; 皆不是者拋錯, 帶known為本機已知之名稱
async function accountName(p, email) {
    let live = await readLive(p)
    let slots = await scanSlots(p.slotsRoot)
    let slot = targetOf(email, live, slots)
    if (slot !== null) {
        return slot.email
    }
    let used = accountOf(live, slots).email
    if (used === email) {
        return used
    }
    let known = [...new Set([...slots.filter((s) => nameOf(s) === s.email).map((s) => s.email), used].filter(isEmail))]
    let text = known.length === 0 ? 'no account is stored or in use on this computer' : `must be an account with a slot or the one in use (${known.join(', ')})`
    throw genErr('ACCOUNT_NOT_FOUND', `account not found: ${text}`, { known })
}


//withCreditLock, 持鎖執行fn(chkHeld); 槽位根目錄不存在者先建立(使用中而沒有槽位之帳號亦可設定)
async function withCreditLock(slotsRoot, fn) {
    fs.mkdirSync(slotsRoot, { recursive: true })
    let r = await withDirLocks([{ dir: path.join(slotsRoot, CREDIT_LOCK.name), staleMs: CREDIT_LOCK.staleMs }], fn, LOCK_WAIT)
    return r.result
}


//saveCredits, 改寫設定檔; 呼叫端須持鎖, 且credits取自本次持鎖後所讀者(讀不到者已拋錯, 不致以空物件覆寫)
function saveCredits(slotsRoot, credits, chkHeld) {
    let json = Object.fromEntries(Object.entries(credits).map(([email, c]) => [email, { amount: c.amount, remaining: c.remaining, resetAt: toIso(c.resetAt), timeZone: c.timeZone, seenAt: toIso(c.seenAt) }]))
    chkHeld()
    writeTextAtomic(path.join(slotsRoot, CREDIT_FILE), JSON.stringify(json, null, 2))
}


/**
 * 記下一個Claude帳號每月贈送之API額度: 使用者以該帳號登入Console(platform.claude.com)後, 於Billing頁所見之總額、剩餘與重置時刻
 *
 * 官方沒有查詢介面, 故其後之剩餘為推算(見listClaudeCredits); 日後再看到新的餘額時重新呼叫即可, 以新的seenAt為起點, 先前之花費不再計.
 * 每月之重置按resetAt於timeZone所示之當地日期與時刻推算.
 * 存於<slotsRoot>/_credit.json, 只有帳號名稱、金額、時刻與時區. 該檔讀不到或內容不合者拋錯, 不覆寫. 槽位移除後設定仍留著, 以removeClaudeCredit移除.
 *
 * @param {String} email 輸入帳號: 其名稱(槽位夾名)或現在之email, 不分大小寫; 須為本機已知者(有槽位或使用中)
 * @param {Object} credit 輸入Billing頁所見之數字
 * @param {Number} credit.amount 輸入每月總額(美元), 須大於0
 * @param {Number} credit.remaining 輸入所見之剩餘(美元), 0至amount
 * @param {String|Number} credit.resetAt 輸入重置時刻, 為毫秒, 或帶時差之字串(如2027-01-20T09:30:00+08:00), 須晚於seenAt
 * @param {String|Number} [credit.seenAt=現在] 輸入看到該餘額之時刻, 格式同resetAt, 不可晚於現在
 * @param {String} [credit.timeZone=本機時區] 輸入Billing頁顯示重置時刻所用之時區(IANA名稱, 如Asia/Taipei), 每月同日同時以此時區為準, 夏令時間亦依之
 * @param {Object} [opt={}] 輸入設定物件, 見getClaudePaths
 * @returns {Promise} 回傳Promise, resolve為{ email, amount, remaining, resetAt, seenAt }, email為帳號名稱, 時刻為ISO字串(UTC), reject為Error: 參數無效; 帳號不是本機已知者code為'ACCOUNT_NOT_FOUND'而known為已知名稱之陣列; 設定檔讀不到者另帶file為檔名
 */
async function setClaudeCredit(email, credit, opt) {
    let to = normEmail(email)
    let now = Date.now()
    let c = toCredit(credit, { timeZone: localZone(), seenAt: now })
    if (c.seenAt > now) {
        throw new Error('invalid credit.seenAt: must be now or earlier')
    }
    let p = getClaudePaths(opt)
    let name = await accountName(p, to)
    await withCreditLock(p.slotsRoot, async (chkHeld) => {
        saveCredits(p.slotsRoot, { ...await readCredits(p.slotsRoot), [name]: c }, chkHeld)
    })
    return { email: name, amount: c.amount, remaining: c.remaining, resetAt: toIso(c.resetAt), seenAt: toIso(c.seenAt) }
}


/**
 * 記下一個Claude帳號之一筆API花費, 自其贈送額度之推算剩餘扣除
 *
 * 附加於<slotsRoot>/_credit.jsonl, 一筆一列; 多個行程可同時呼叫. 尚未以setClaudeCredit設定之帳號亦可先記, 設定後其seenAt以後者計入.
 *
 * @param {String} email 輸入帳號, 同setClaudeCredit; 槽位已移除而設定仍在者亦可
 * @param {Object} usage 輸入花費
 * @param {Number|null} usage.usd 輸入金額(美元), 不小於0; 查不到金額者須明給null, 只計次數(見listClaudeCredits之unknown)
 * @param {String|Number} [usage.at=現在] 輸入花費之時刻, 為毫秒或帶時差之字串
 * @param {Boolean} [usage.empty=false] 輸入官方是否已回覆餘額不足, 為true者其後之剩餘為0, 直到下一次重置或重新設定
 * @param {Object} [opt={}] 輸入設定物件, 見getClaudePaths
 * @returns {Promise} 回傳Promise, resolve為{ email, at, usd, empty }, email為帳號名稱, at為ISO字串(UTC), reject為Error: 參數無效; 帳號不明(code為'ACCOUNT_NOT_FOUND'); 沒有該帳號之槽位而設定檔讀不到或內容不合, 無從確認(另帶file為檔名); 寫不進(code為系統錯誤代碼)
 */
async function addClaudeCreditUsage(email, usage, opt) {
    let to = normEmail(email)
    let { at, usd, empty } = toUsage(usage, Date.now())
    let p = getClaudePaths(opt)
    let name = await accountName(p, to).catch(async (err) => {
        let credits = err.code === 'ACCOUNT_NOT_FOUND' ? await readCredits(p.slotsRoot) : {} //設定檔讀不到或內容不合者以該錯誤拒絕, 不當成沒有設定而報帳號不明
        if (Object.hasOwn(credits, to)) {
            return to
        }
        throw err
    })
    let row = { email: name, at: toIso(at), usd }
    await withCreditLock(p.slotsRoot, async (chkHeld) => {
        chkHeld()
        await appendLine(path.join(p.slotsRoot, USAGE_FILE), JSON.stringify(empty ? { ...row, empty } : row))
    })
    return { ...row, empty }
}


/**
 * 列出已設定之各Claude帳號每月贈送之API額度, 剩餘為推算, 不連網
 *
 * 剩餘 = 所見之餘額 - 其後以addClaudeCreditUsage記下之花費, 不小於0. 沒有記下之花費(於別處使用者、查不到金額者)無從扣除, 故為上限, 確切數字以Console之Billing頁為準.
 * 重置時刻一到即回到總額, 只計該次重置後之花費; 下次重置為每月同日同時, 該月沒有這一天者取月底.
 * 贈送額度不適用於互動使用之Claude Code, 與訂閱之5小時、7天額度無關, rotateClaude與keepClaude不看它.
 *
 * @param {Object} [opt={}] 輸入設定物件, 見getClaudePaths
 * @returns {Promise} 回傳Promise, resolve為[{ email, amount, remaining, usedPercent, resetAt, seenAt, unknown, empty, estimated }], 未設定者不列, 沒有任何設定者為空陣列; amount為每月總額, usedPercent為已用百分比, resetAt為下次重置, seenAt為所見餘額之時刻(皆為ISO字串, UTC), unknown為本期查不到金額之筆數, empty為官方是否已回覆餘額不足, estimated恆為true; 任一檔讀不到或內容不合者reject為Error, 另帶file為檔名, 不當成沒有設定或沒有花費
 */
async function listClaudeCredits(opt) {
    let { slotsRoot } = getClaudePaths(opt)
    let credits = await readCredits(slotsRoot)
    return Object.keys(credits).length === 0 ? [] : estimateAll(credits, await readUsages(slotsRoot), Date.now())
}


/**
 * 移除一個Claude帳號之贈送額度設定, 已記下之花費紀錄不動
 *
 * @param {String} email 輸入帳號, 同setClaudeCredit; 槽位已移除而設定仍在者亦可
 * @param {Object} [opt={}] 輸入設定物件, 見getClaudePaths
 * @returns {Promise} 回傳Promise, resolve為{ email, removed }, email為帳號名稱, removed為是否原有設定而已移除, reject為Error: 帳號不明(code為'ACCOUNT_NOT_FOUND'); 設定檔讀不到者不覆寫, 另帶file為檔名
 */
async function removeClaudeCredit(email, opt) {
    let to = normEmail(email)
    let p = getClaudePaths(opt)
    let credits = await readCredits(p.slotsRoot)
    let name = Object.hasOwn(credits, to) ? to : await accountName(p, to)
    if (!Object.hasOwn(credits, name)) {
        return { email: name, removed: false }
    }
    let removed = await withCreditLock(p.slotsRoot, async (chkHeld) => {
        let { [name]: old, ...rest } = await readCredits(p.slotsRoot)
        if (old !== undefined) {
            saveCredits(p.slotsRoot, rest, chkHeld)
        }
        return old !== undefined
    })
    return { email: name, removed }
}


export { setClaudeCredit, addClaudeCreditUsage, listClaudeCredits, removeClaudeCredit, readCreditOf, localZone }
