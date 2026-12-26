import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'


//測試共用夾具(unit-watchClaude、unit-listClaude、unit-cliClaude使用): 假憑證、暫存根、額度替身、事件記錄器; 全程用假憑證與暫存資料夾, 不碰真實帳號

//防懸置上限用模組載入時保存之真實計時器(測試可能換假時鐘)
let realSetTimeout = setTimeout
let realClearTimeout = clearTimeout

//暫存根: test/_tmp(已gitignore), 各測試以createFixture建專用子夾並於cleanup刪除
let baseDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '_tmp')


//expiryAt, access token之到期時刻; n之首字母以外為第幾次換新(a為0, a9為9, a-new等無數字者為1), 逐次晚1秒. 一律自本模組載入起算: 以呼叫當下起算者, 先寫之檔與後寫之檔差數毫秒, 槽位與使用中者孰新即隨機器快慢而變
//loginAt, 登入期限; n之首字母為其帳號: 同一帳號者完全相同(同一次登入之換發), 不同帳號者依字母各晚5分鐘(各自登入). 不同帳號而期限相近, 或同一帳號而期限不同者, 憑證不帶accountUuid即離線分不清是哪一次登入而須連網查證(見claudeLiveOwner)
let T0 = Date.now()
let expiryAt = (n) => T0 + 3600000 + (n.length === 1 ? 0 : parseInt(n.replace(/\D/g, ''), 10) || 1) * 1000
let loginAt = (n) => T0 + 86400000 + (n.charCodeAt(0) - 97) * 300000
let cred = (n, o = {}) => JSON.stringify({ claudeAiOauth: { accessToken: `fake-at-${n}`, refreshToken: `fake-rt-${n}`, accountUuid: `uuid-${n}`, expiresAt: expiryAt(n), refreshTokenExpiresAt: loginAt(n), ...o } })
let profile = (n) => ({ emailAddress: `${n}@x.com`, accountUuid: `uuid-${n}` })
let win = (usedPercent, o = {}) => ({ key: 'weekly_all', usedPercent, resetAt: new Date(Date.now() + 3600000).toISOString(), scope: '', ...o })
let names = (ns) => ns.map((n) => `${n}@x.com`)


//createFixture, 建暫存根與對應之opt; o.home為true時採「假家目錄」配置(opt指向<root>/home下之預設相對位置), 供以環境變數USERPROFILE、HOME、CLAUDE_CONFIG_DIR指向fx.home之真實命令列子行程使用
function createFixture(name, o = {}) {
    fs.mkdirSync(baseDir, { recursive: true })
    let root = fs.mkdtempSync(path.join(baseDir, `${name}-`))
    let home = path.join(root, 'home')
    let optHome = { configDir: path.join(home, '.claude'), globalConfigPath: path.join(home, '.claude', '.claude.json'), slotsRoot: path.join(home, '.w-manage-ai', 'claude') }
    let optRoot = { configDir: path.join(root, 'cfg'), globalConfigPath: path.join(root, 'claude.json'), slotsRoot: path.join(root, 'slots') }
    let opt = o.home === true ? optHome : optRoot
    let calls = []

    let putSlot = (n, o = {}) => {
        let d = path.join(opt.slotsRoot, `${n}@x.com`)
        fs.mkdirSync(d, { recursive: true })
        fs.writeFileSync(path.join(d, '.credentials.json'), cred(n, o))
        fs.writeFileSync(path.join(d, '.claude.json'), JSON.stringify({ oauthAccount: profile(n) }))
    }

    let putLive = (n) => {
        fs.mkdirSync(opt.configDir, { recursive: true })
        fs.writeFileSync(path.join(opt.configDir, '.credentials.json'), cred(n))
        fs.writeFileSync(opt.globalConfigPath, JSON.stringify({ oauthAccount: profile(n) }, null, 2))
    }

    //resetLive, 案中把使用中帳號換回n作下一步之前置(非模擬外部切換): 一併移除使用中帳號紀錄, 否則下一次操作判為外部切換而標記先前帳號槽位
    let resetLive = (n) => {
        putLive(n)
        fs.rmSync(path.join(opt.slotsRoot, '_active.json'), { force: true })
    }

    let liveUuid = () => JSON.parse(fs.readFileSync(path.join(opt.configDir, '.credentials.json'), 'utf8')).claudeAiOauth.accountUuid

    //quota, 依帳號查目前之虛擬額度表(可於測試中途改值), 值為函數則執行之; 每次查詢記入calls
    let quota = (table) => {
        return async (email) => {
            calls.push(email)
            let v = table[email.split('@')[0]]
            if (typeof v === 'function') {
                return v(email)
            }
            return { ok: true, email, windows: v }
        }
    }

    //asker, 「使用中之權杖屬於哪個帳號」之替身: answer為所屬帳號之字母, ''為問不到(errorType為network), 函數則執行之(收第幾次, 由1起)並以其回傳值為準; 每次之參數記入asks
    let asks = []
    let asker = (answer) => async (email, o) => {
        asks.push([email, o])
        let v = typeof answer === 'function' ? await answer(asks.length) : answer
        return v === '' ? { ok: false, email: '', errorType: 'network' } : { ok: true, email: `${v}@x.com`, windows: [] }
    }

    let cleanup = () => {
        fs.rmSync(root, { recursive: true, force: true })
    }

    return { root, home, opt, calls, asks, putSlot, putLive, resetLive, liveUuid, quota, asker, cleanup }
}


//recorder, 收集onTrace事件並提供「等到符合條件之事件」(同步點以事件為準; limitMs為防懸置上限, 預設20秒, 被測之動作自身之上限更長者須給得更長)
function recorder(limitMs = 20000) {
    let events = []
    let waiters = []
    let onTrace = (e) => {
        events.push(e)
        for (let w of [...waiters]) {
            if (w.pred(e)) {
                waiters.splice(waiters.indexOf(w), 1)
                realClearTimeout(w.t)
                w.resolve(e)
            }
        }
    }
    let waitFor = (pred, label) => {
        let hit = events.find(pred)
        if (hit) {
            return Promise.resolve(hit)
        }
        return new Promise((resolve, reject) => {
            let w = { pred, resolve }
            w.t = realSetTimeout(() => {
                waiters.splice(waiters.indexOf(w), 1)
                reject(new Error(`event not seen: ${label}; got ${JSON.stringify(events.map((e) => e.type))}`))
            }, limitMs)
            waiters.push(w)
        })
    }
    return { events, onTrace, waitFor }
}


//observe, 否定斷言用之觀察窗(以真實計時器, 不受假時鐘影響)
let observe = (ms) => new Promise((resolve) => realSetTimeout(resolve, ms))


export { cred, profile, win, names, createFixture, recorder, observe }
