//依額度自動輪換Claude Code使用中之帳號
//用法: node claudeRotate.mjs --emails a@x.com,b@x.com [--threshold 100] [--interval 5]
//  --emails     輪換清單(逗號分隔, 依序), 皆須先以claudeLogin.mjs或claudeCapture.mjs備妥
//  --threshold  達此使用百分比即切換, 預設100
//  --interval   每幾分鐘檢查一次並常駐執行; 未給則只檢查一次即結束(供工作排程器定時呼叫)
//離開碼(只檢查一次時): 0=未達門檻、已切換、使用中帳號不在清單或另一個輪換正在執行; 1=執行失敗或查不到額度; 2=參數錯誤; 3=清單內已無可用帳號
import WManageAi from './src/WManageAi.mjs'


let { rotateClaude, startRotateClaude } = WManageAi


let usage = '用法: node claudeRotate.mjs --emails a@x.com,b@x.com [--threshold 100] [--interval 5]'

function parseArgs(args) {
    let o = {}
    for (let i = 0; i < args.length; i += 2) {
        let k = args[i]
        let v = args[i + 1]
        if (!['--emails', '--threshold', '--interval'].includes(k)) {
            throw new Error(`不認得的參數: ${k}`)
        }
        if (v === undefined || v.startsWith('--')) {
            throw new Error(`參數缺值: ${k}`)
        }
        o[k.slice(2)] = v
    }
    if (!o.emails) {
        throw new Error('缺 --emails')
    }
    let emails = o.emails.split(',').map((s) => s.trim()).filter((s) => s !== '')
    let threshold = o.threshold === undefined ? 100 : Number(o.threshold)
    if (!(threshold > 0 && threshold <= 100)) {
        throw new Error('--threshold 須為大於0且不超過100之數字')
    }
    let interval = o.interval === undefined ? 0 : Number(o.interval)
    if (o.interval !== undefined && !(interval >= 1 && interval <= 1440)) {
        throw new Error('--interval 須為1至1440之分鐘數')
    }
    return { emails, threshold, interval }
}

let now = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ')

function toText(r, threshold) {
    let used = r.usedPercent === null ? '未知' : `${r.usedPercent}%`
    let cs = r.candidates.map((c) => {
        let s = { 'ok': '可用', 'blocked': '已達門檻', 'unknown': '額度未知', 'login-expired': '登入已過期' }[c.state]
        return `${c.email}:${s}${c.usedPercent === undefined ? '' : ` ${c.usedPercent}%`}${c.until ? ` 至${c.until}` : ''}`
    }).join('; ')
    let t = {
        'keep': `未達門檻, 續用 ${r.from}(${used} / ${threshold}%)`,
        'switched': `已切換: ${r.from}(${used}) -> ${r.to}${r.reason ? '(其額度未知, 下次檢查時確認)' : ''}`,
        'not-in-list': `使用中帳號 ${r.from || '(無)'} 不在清單內, 不動作`,
        'quota-error': `查不到 ${r.from} 之額度, 不動作: ${r.reason}`,
        'exhausted': `${r.from} 已達門檻(${used}), 但清單內已無可用帳號`,
        'changed': `判斷期間使用中帳號已被他方切換, 不動作`,
        'busy': `另一個輪換正在執行, 本次略過`,
        'error': `執行失敗: ${r.reason}${Array.isArray(r.missing) && r.missing.length > 0 ? `(未收錄: ${r.missing.join(', ')})` : ''}`,
    }[r.action]
    return `${t}${cs ? ` [${cs}]` : ''}${r.warnings.map((w) => `\n  注意: ${w}`).join('')}`
}

let cfg = null
try {
    cfg = parseArgs(process.argv.slice(2))
}
catch (err) {
    console.error(`${err.message}\n${usage}`)
    process.exit(2)
}

let errText = (err) => `執行失敗: ${err.message}${Array.isArray(err.missing) ? `(未收錄: ${err.missing.join(', ')})` : ''}`

if (cfg.interval === 0) {
    try {
        let r = await rotateClaude({ emails: cfg.emails, threshold: cfg.threshold })
        console.log(`${now()} ${toText(r, cfg.threshold)}`)
        process.exitCode = { 'quota-error': 1, 'exhausted': 3 }[r.action] ?? 0
    }
    catch (err) {
        console.log(`${now()} ${errText(err)}`)
        process.exitCode = 1
    }
}
else {
    try {
        startRotateClaude({
            emails: cfg.emails,
            threshold: cfg.threshold,
            intervalMs: cfg.interval * 60000,
            onResult: (r) => console.log(`${now()} ${toText(r, cfg.threshold)}`),
        })
        console.log(`${now()} 開始常駐, 每${cfg.interval}分鐘檢查一次, 門檻${cfg.threshold}%, 清單: ${cfg.emails.join(', ')}`)
    }
    catch (err) {
        console.log(`${now()} ${errText(err)}`)
        process.exitCode = 1
    }
}
