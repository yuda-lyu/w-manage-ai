import fs from 'fs'
import path from 'path'
import isestr from 'wsemi/src/isestr.mjs'
import isobj from 'wsemi/src/isobj.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import getTrace from 'wsemi/src/getTrace.mjs'
import getDiagBriefErr from 'wsemi/src/getDiagBriefErr.mjs'
import getQuotaClaude from 'w-dispatch-ai/src/quota/getQuotaClaude.mjs'
import { getClaudePaths } from './claudePaths.mjs'
import { withDirLocks } from './dirLock.mjs'
import { readJsonFile, writeTextAtomic, normEmail, isEmail, slotDirOf, readSlot, getCredInfo } from './claudeStore.mjs'
import { getActiveClaude, switchClaude } from './claudeAccounts.mjs'


//getBlocked, 取額度結果內已達門檻之視窗; 預設只看全帳號視窗(scope為空), 單一模型之視窗(如Fable)不計
function getBlocked(q, threshold, includeScoped) {
    let ws = Array.isArray(q.windows) ? q.windows : []
    return ws.filter((w) => {
        if (!isobj(w) || typeof w.usedPercent !== 'number') {
            return false
        }
        if (!includeScoped && isestr(w.scope)) {
            return false
        }
        return w.usedPercent >= threshold
    })
}


//getUntil, 被擋視窗之最晚重置時刻(毫秒), 無可解析者回傳null
function getUntil(blocked) {
    let ts = blocked.map((w) => Date.parse(w.resetAt)).filter((t) => Number.isFinite(t))
    return ts.length > 0 ? Math.max(...ts) : null
}


//getUsedMax, 納入判斷之視窗中最高之使用百分比, 無視窗回傳null(代表額度未知)
function getUsedMax(q, includeScoped) {
    let ws = Array.isArray(q.windows) ? q.windows : []
    let vs = ws.filter((w) => isobj(w) && typeof w.usedPercent === 'number' && (includeScoped || !isestr(w.scope))).map((w) => w.usedPercent)
    return vs.length > 0 ? Math.max(...vs) : null
}


//parseRotateOpt, 解析輪換參數(每鍵只讀一次); 各鍵皆決定是否改寫使用中之憑證, 給了而無效即拋錯, 不改用預設
function parseRotateOpt(opt, fn) {
    let rd = getOptReader(`w-manage-ai ${fn}`, opt)
    let arr = rd.strict('emails', null, (v) => Array.isArray(v) && v.length > 0 && v.length <= 1000, 'a non-empty array of email addresses')
    if (arr === null) {
        throw new Error('invalid opt.emails: must be a non-empty array of email addresses')
    }
    let emails = []
    for (let i = 0; i < arr.length; i++) {
        if (!isEmail(arr[i])) {
            throw new Error(`invalid opt.emails[${i}]: must be an email address`)
        }
        let e = normEmail(arr[i])
        if (!emails.includes(e)) {
            emails.push(e)
        }
    }
    let threshold = rd.strictNum('threshold', 100, { gt: 0, max: 100 }, 'a number greater than 0 and at most 100')
    let includeScoped = rd.strict('includeScoped', false, (v) => typeof v === 'boolean', 'a boolean')
    let funGetQuota = rd.strict('funGetQuota', getQuotaClaude, isfun, 'a function')
    let p = getClaudePaths(opt)
    return { emails, threshold, includeScoped, funGetQuota, p, rd }
}


/**
 * 檢查使用中帳號之額度, 達門檻即切換至清單中下一個可用之帳號; 執行一次即返回, 供排程呼叫; 要常駐定時檢查用startRotateClaude
 *
 * 額度以w-dispatch-ai之getQuotaClaude唯讀查詢, 不刷新權杖、不送推論請求.
 * 候選依清單順序自使用中帳號之下一個起算: 先取已知未達門檻者; 皆無時取額度未知者(其access token已過期, 切換後由Claude Code自行刷新, 下一輪再查); 已知達門檻者於其重置時刻前不再查.
 * 各參數皆決定是否改寫使用中之憑證, 給了而無效即reject, 不改用預設.
 *
 * @param {Object} opt 輸入設定物件, 另收getClaudePaths之configDir、globalConfigPath、slotsRoot
 * @param {Array} opt.emails 輸入輪換之email陣列(依序, 重複者只取一次), 皆須已登入或收錄為槽位
 * @param {Number} [opt.threshold=100] 輸入切換門檻百分比, 須大於0且不超過100, 任一全帳號視窗(5小時、7天)之使用率大於等於此值即切換, 預設100
 * @param {Boolean} [opt.includeScoped=false] 輸入是否將單一模型之視窗納入判斷, 預設false
 * @param {Function} [opt.funGetQuota=getQuotaClaude] 輸入額度查詢函數, 格式同w-dispatch-ai之getQuotaClaude(email, { configDir }), 回傳Promise之{ ok, email, windows: [{ usedPercent, resetAt, scope }] }, 供測試或外部額度來源注入, 預設getQuotaClaude
 * @returns {Promise} 回傳Promise, resolve為{ action, from, to, usedPercent, reason, candidates, warnings }, action為'keep'(未達門檻)、'switched'(已切換)、'not-in-list'(使用中帳號不在清單, 不動作)、'quota-error'(查不到使用中帳號之額度, 不動作)、'exhausted'(清單內無可用帳號)、'changed'(判斷期間使用中帳號已被他方切換, 不動作)或'busy'(另一個輪換正在執行); reject為Error, 槽位缺漏時Error另帶missing為缺漏之email陣列
 */
async function rotateClaude(opt) {
    let cfg = parseRotateOpt(opt, 'rotateClaude')
    return rotateWith(cfg)
}


async function rotateWith(cfg) {
    let { emails, p } = cfg

    //槽位須先備妥, 缺者一次列出
    let slots = {}
    let missing = []
    for (let e of emails) {
        let s = await readSlot(slotDirOf(p.slotsRoot, e))
        if (!s || !getCredInfo(s.cred).valid) {
            missing.push(e)
        }
        else {
            slots[e] = s
        }
    }
    if (missing.length > 0) {
        throw Object.assign(new Error('accounts not found in slots, please run login first'), { missing })
    }

    //同時只容許一個輪換, 避免排程與常駐並存時重複切換
    let lock = { dir: path.join(p.slotsRoot, '_rotate.lock'), staleMs: 60000 }
    let r = null
    try {
        r = await withDirLocks([lock], () => core({ ...cfg, slots }), { retries: 0 })
    }
    catch (err) {
        if (/^lock busy: _rotate\.lock/.test(err.message)) {
            return { action: 'busy', from: '', to: '', usedPercent: null, reason: 'another rotation is running', candidates: [], warnings: [] }
        }
        throw err
    }
    if (r.compromised.length > 0) {
        r.result.warnings.push(`lock taken over while held: ${r.compromised.join(', ')}`)
    }
    return r.result
}


async function core({ p, emails, threshold, includeScoped, funGetQuota, slots }) {
    let res = { action: '', from: '', to: '', usedPercent: null, reason: '', candidates: [], warnings: [] }
    let po = { configDir: p.configDir, globalConfigPath: p.globalConfigPath, slotsRoot: p.slotsRoot }

    //使用中帳號
    let from = await getActiveClaude(po)
    res.from = from
    if (!emails.includes(from)) {
        res.action = 'not-in-list'
        res.reason = from === '' ? 'no active account' : 'active account is not in the list'
        return res
    }

    //使用中帳號之額度, 查不到即不動作(不因查詢失敗而切換)
    let q = await getQuota(funGetQuota, from, p.relocated ? { configDir: p.configDir } : {})
    res.usedPercent = getUsedMax(q, includeScoped)
    if (!q.ok || res.usedPercent === null) {
        res.action = 'quota-error'
        res.reason = q.ok ? 'no usable window in quota' : `quota query failed (${q.errorType || 'unknown'})`
        return res
    }
    let blocked = getBlocked(q, threshold, includeScoped)
    if (blocked.length === 0) {
        res.action = 'keep'
        return res
    }

    //ledger, 已達門檻者記至其重置時刻, 期間不再查也不換回
    let ledger = await readLedger(p)
    let now = Date.now()
    ledger[from] = getUntil(blocked) ?? now + 3600000

    //候選
    let i0 = emails.indexOf(from)
    let order = [...emails.slice(i0 + 1), ...emails.slice(0, i0)]
    let unknown = ''
    let to = ''
    for (let e of order) {
        let info = getCredInfo(slots[e].cred)
        if (info.refreshTokenExpiresAt && info.refreshTokenExpiresAt <= now) {
            res.candidates.push({ email: e, state: 'login-expired' })
            continue
        }
        if (ledger[e] > now) {
            res.candidates.push({ email: e, state: 'blocked', until: new Date(ledger[e]).toISOString() })
            continue
        }
        delete ledger[e]
        let qc = null
        if (info.expiresAt && info.expiresAt > now + 60000) {
            qc = await getQuota(funGetQuota, e, { configDir: slotDirOf(p.slotsRoot, e) })
        }
        let used = qc && qc.ok ? getUsedMax(qc, includeScoped) : null
        if (used === null) {
            res.candidates.push({ email: e, state: 'unknown' })
            unknown = unknown || e
            continue
        }
        let bs = getBlocked(qc, threshold, includeScoped)
        if (bs.length > 0) {
            ledger[e] = getUntil(bs) ?? now + 3600000
            res.candidates.push({ email: e, state: 'blocked', usedPercent: used, until: new Date(ledger[e]).toISOString() })
            continue
        }
        res.candidates.push({ email: e, state: 'ok', usedPercent: used })
        to = e
        break
    }
    writeLedger(p, ledger)
    to = to || unknown
    if (to === '') {
        res.action = 'exhausted'
        res.reason = 'no available account in the list'
        return res
    }

    //切換, 鎖內核對使用中帳號仍是判斷時者
    let s = await switchClaude(to, { ...po, expectFrom: from })
    res.warnings.push(...s.warnings)
    if (s.changed) {
        res.action = 'changed'
        res.reason = 'active account was changed by others'
        return res
    }
    res.action = 'switched'
    res.to = to
    res.reason = to === unknown ? 'target quota unknown, will be checked next time' : ''
    return res
}


//getQuota, 查詢函數拋錯視同查詢失敗; 回傳之帳號須為所問者
async function getQuota(fun, email, opt) {
    try {
        let q = await fun(email, opt)
        if (!isobj(q)) {
            return { ok: false, errorType: 'invalid-result' }
        }
        if (q.ok && isestr(q.email) && q.email.toLowerCase() !== email) {
            return { ok: false, errorType: 'account-mismatch' }
        }
        return q
    }
    catch (err) {
        return { ok: false, errorType: 'exception' }
    }
}


let fpLedger = (p) => path.join(p.slotsRoot, '_rotate.json')


async function readLedger(p) {
    let o = {}
    try {
        let r = await readJsonFile(fpLedger(p))
        if (r && isobj(r.json) && isobj(r.json.blocked)) {
            for (let k of Object.keys(r.json.blocked)) {
                let t = Date.parse(r.json.blocked[k])
                if (Number.isFinite(t)) {
                    o[k] = t
                }
            }
        }
    }
    catch (err) {
        //壞檔視同無紀錄: 只影響是否多查一次額度, 不影響憑證
        o = {}
    }
    return o
}


function writeLedger(p, ledger) {
    let blocked = {}
    for (let k of Object.keys(ledger)) {
        blocked[k] = new Date(ledger[k]).toISOString()
    }
    fs.mkdirSync(p.slotsRoot, { recursive: true })
    writeTextAtomic(fpLedger(p), JSON.stringify({ blocked }, null, 2))
}


//errResult, 檢查拋錯時之結果; 系統錯誤只留類別與代碼(其訊息含路徑)
function errResult(err) {
    //isobj不收Error實例(其標籤為[object Error]), 故以typeof判定
    let isErrObj = err !== null && typeof err === 'object'
    let isSys = isErrObj && isestr(err.syscall)
    let reason = isSys ? `system error ${getDiagBriefErr(err, { format: 'text' })}` : (isErrObj && isestr(err.message) ? err.message : 'unknown error')
    let missing = isErrObj && Array.isArray(err.missing) ? [...err.missing] : []
    return { action: 'error', from: '', to: '', usedPercent: null, reason, candidates: [], warnings: [], missing }
}


/**
 * 常駐定時檢查並依額度自動輪換帳號: 啟動後立即檢查一次, 其後於每次檢查結束後隔intervalMs再檢查(不重疊); 每次檢查同rotateClaude
 *
 * 參數同rotateClaude, 於呼叫時解析一次(其後改動opt不影響), 給了而無效即同步拋錯、不啟動; 檢查拋錯(如槽位缺漏)不中止計時器, 以action為'error'之結果通知.
 *
 * 觀察回調opt.onTrace之事件(凍結物件{ type, ... }, 同步呼叫, 回調拋錯與回傳之rejection忽略, 呼叫stop後不再呼叫):
 * 'start' { intervalMs, accounts }: 啟動時, accounts為輪換清單之帳號數
 * 'check' { n }: 第n次檢查開始
 * 'result' { n, action, from, to, usedPercent, reason }: 第n次檢查完成(欄位同rotateClaude之結果)
 * 'error' { n, reason }: 第n次檢查拋錯
 * 'wait' { n, delayMs }: 第n次檢查後已排定下一次
 * 'stop' { n }: 呼叫stop時, 為最後一個事件
 *
 * @param {Object} opt 輸入設定物件, 另收rotateClaude之全部參數
 * @param {Integer} [opt.intervalMs=300000] 輸入檢查間隔毫秒, 須為正整數且不超過2147483647, 非預期之輸入視為未給, 預設300000(5分鐘)
 * @param {Function} [opt.onResult=null] 輸入每次檢查完成之回調函數, 格式為(r)=>{}, r同rotateClaude之結果, 檢查拋錯時r.action為'error'、r.reason為錯誤摘要、r.missing為缺漏之槽位; 回調拋錯忽略, 預設null
 * @param {Function} [opt.onTrace=null] 輸入觀察回調函數, 格式為(e)=>{}, e為凍結之事件物件, 預設null
 * @returns {Object} 回傳{ stop }, stop()停止計時器並回傳Promise, 於進行中之檢查結束後resolve; 重複呼叫回傳同一個Promise
 */
function startRotateClaude(opt) {
    let cfg = parseRotateOpt(opt, 'startRotateClaude')
    let intervalMs = cfg.rd.int('intervalMs', 300000, { use: 'timer', min: 1 }, 'a positive integer of milliseconds')
    let onResult = cfg.rd('onResult', null, isfun, 'a function', 'null')
    let trace = getTrace({ onTrace: cfg.rd('onTrace', null, isfun, 'a function', 'null') })

    let stopped = false
    let pmStop = null
    let n = 0
    let timer = null
    let running = null

    let notify = (r) => {
        if (!onResult) {
            return
        }
        try {
            let t = onResult(r)
            if (t && isfun(t.catch)) {
                t.catch(() => {})
            }
        }
        catch (err) {
            //使用端回調之錯誤不影響計時器
        }
    }

    let tick = async () => {
        timer = null
        n++
        let k = n
        if (trace) {
            trace('check', { n: k })
        }
        let r = null
        try {
            r = await rotateWith(cfg)
        }
        catch (err) {
            r = errResult(err)
        }
        if (stopped) {
            return
        }
        if (trace) {
            if (r.action === 'error') {
                trace('error', { n: k, reason: r.reason })
            }
            else {
                trace('result', { n: k, action: r.action, from: r.from, to: r.to, usedPercent: r.usedPercent, reason: r.reason })
            }
        }
        notify(r)
        if (stopped) {
            return
        }
        timer = setTimeout(run, intervalMs)
        if (trace) {
            trace('wait', { n: k, delayMs: intervalMs })
        }
    }

    let run = () => {
        running = tick().finally(() => {
            running = null
        })
    }

    let stop = () => {
        if (pmStop) {
            return pmStop
        }
        if (trace) {
            trace('stop', { n })
        }
        stopped = true
        if (timer) {
            clearTimeout(timer)
            timer = null
        }
        pmStop = running ? running.then(() => {}) : Promise.resolve()
        return pmStop
    }

    if (trace) {
        trace('start', { intervalMs, accounts: cfg.emails.length })
    }
    timer = setTimeout(run, 0)

    return { stop }
}


export { rotateClaude, startRotateClaude }
