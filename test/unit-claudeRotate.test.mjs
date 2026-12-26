import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import assert from 'assert'
import WManageAi from '../src/WManageAi.mjs'
import { getBlocked, getUsedMax, pickWindows } from '../src/claudeQuota.mjs'


let { rotateClaude, switchClaude } = WManageAi


//全程用假憑證與暫存資料夾(明給configDir、globalConfigPath、slotsRoot), 額度以funGetQuota注入, 不連外、不碰真實帳號

let baseDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '_tmp')
let root = ''
let opt = null
let calls = []

let cred = (n, o = {}) => JSON.stringify({ claudeAiOauth: { accessToken: `fake-at-${n}`, refreshToken: `fake-rt-${n}`, accountUuid: `uuid-${n}`, expiresAt: Date.now() + 3600000, refreshTokenExpiresAt: Date.now() + 86400000, ...o } })
let profile = (n) => ({ emailAddress: `${n}@x.com`, accountUuid: `uuid-${n}` })
let resetAt = (ms) => new Date(Date.now() + ms).toISOString()
let win = (usedPercent, o = {}) => ({ key: 'weekly_all', usedPercent, resetAt: resetAt(3600000), scope: '', ...o })

function putSlot(n, o) {
    let d = path.join(root, 'slots', `${n}@x.com`)
    fs.mkdirSync(d, { recursive: true })
    fs.writeFileSync(path.join(d, '.credentials.json'), cred(n, o))
    fs.writeFileSync(path.join(d, '.claude.json'), JSON.stringify({ oauthAccount: profile(n) }))
}

function putLive(n) {
    fs.mkdirSync(opt.configDir, { recursive: true })
    fs.writeFileSync(path.join(opt.configDir, '.credentials.json'), cred(n))
    fs.writeFileSync(opt.globalConfigPath, JSON.stringify({ other: 1, oauthAccount: profile(n) }, null, 2))
}

//resetLive, 案中把使用中帳號換回n作下一步之前置(非模擬外部切換): 一併移除使用中帳號紀錄, 否則下一次輪換判為外部切換而標記先前帳號槽位
function resetLive(n) {
    putLive(n)
    fs.rmSync(path.join(opt.slotsRoot, '_active.json'), { force: true })
}

let liveUuid = () => JSON.parse(fs.readFileSync(path.join(opt.configDir, '.credentials.json'), 'utf8')).claudeAiOauth.accountUuid

//liveUuidOrNone, 同liveUuid, 無使用中憑證者為空字串
let liveUuidOrNone = () => (fs.existsSync(path.join(opt.configDir, '.credentials.json')) ? liveUuid() : '')

//quota, 依帳號給視窗陣列; 值為函數則執行之(供模擬拋錯或查詢期間之變動)
function quota(m) {
    return async (email) => {
        calls.push(email)
        let v = m[email.split('@')[0]]
        if (typeof v === 'function') {
            return v(email)
        }
        return { ok: true, email, windows: v }
    }
}

let run = (names, m, o = {}) => rotateClaude({ ...opt, emails: names.map((n) => `${n}@x.com`), funGetQuota: quota(m), ...o })


describe('unit-claudeRotate', function() {
    this.timeout(60000)

    beforeEach(function() {
        fs.mkdirSync(baseDir, { recursive: true })
        root = fs.mkdtempSync(path.join(baseDir, 'rotate-'))
        opt = { configDir: path.join(root, 'cfg'), globalConfigPath: path.join(root, 'claude.json'), slotsRoot: path.join(root, 'slots') }
        calls = []
        putLive('a')
        putSlot('a')
        putSlot('b')
        putSlot('c')
    })

    afterEach(function() {
        fs.rmSync(root, { recursive: true, force: true })
    })

    it('keeps the active account below the threshold (default 99.5) and asks only for its quota', async function() {
        let r = await run(['a', 'b'], { a: [win(99)] })
        assert.strict.equal(r.action, 'keep')
        assert.strict.equal(r.usedPercent, 99)
        assert.strict.deepEqual(calls, ['a@x.com'])
        assert.strict.equal(liveUuid(), 'uuid-a')
    })

    it('switches at exactly the threshold to the next account in the list', async function() {
        let r = await run(['a', 'b', 'c'], { a: [win(80)], b: [win(79)], c: [win(0)] }, { threshold: 80 })
        assert.strict.equal(r.action, 'switched')
        assert.strict.equal(r.to, 'b@x.com')
        assert.strict.equal(liveUuid(), 'uuid-b')
        let g = JSON.parse(fs.readFileSync(opt.globalConfigPath, 'utf8'))
        assert.strict.equal(g.oauthAccount.emailAddress, 'b@x.com')
        assert.strict.equal(g.other, 1)
    })

    it('any all-model window reaching the threshold triggers the switch, not only the first one', async function() {
        let r = await run(['a', 'b'], { a: [win(10, { key: 'five_hour' }), win(100)], b: [win(5)] })
        assert.strict.equal(r.action, 'switched')
        assert.strict.equal(r.usedPercent, 100)
    })

    it('a single-model window is ignored by default and counted with includeScoped', async function() {
        let m = { a: [win(10), win(100, { scope: 'Fable' })], b: [win(5)] }
        assert.strict.equal((await run(['a', 'b'], m)).action, 'keep')
        assert.strict.equal((await run(['a', 'b'], m, { includeScoped: true })).action, 'switched')
    })

    it('the order wraps around from the active account', async function() {
        putLive('b')
        let r = await run(['a', 'b', 'c'], { a: [win(1)], b: [win(100)], c: [win(100)] })
        assert.strict.equal(r.to, 'a@x.com')
        assert.strict.deepEqual(calls, ['b@x.com', 'c@x.com', 'a@x.com'])
    })

    it('an account at its threshold is not asked again nor switched back to before its reset time', async function() {
        let m = { a: [win(100)], b: [win(100)] }
        let r1 = await run(['a', 'b'], m)
        assert.strict.equal(r1.action, 'exhausted')
        assert.strict.equal(liveUuid(), 'uuid-a')
        calls = []
        let r2 = await run(['a', 'b'], m)
        assert.strict.equal(r2.action, 'exhausted')
        assert.strict.deepEqual(calls, ['a@x.com'])
    })

    it('an account is usable again after its reset time', async function() {
        assert.strict.equal((await run(['a', 'b'], { a: [win(100)], b: [win(100, { resetAt: resetAt(-1000) })] })).action, 'exhausted')
        let r = await run(['a', 'b'], { a: [win(100)], b: [win(0)] })
        assert.strict.equal(r.action, 'switched')
        assert.strict.equal(r.to, 'b@x.com')
    })

    it('a known available account is preferred over one whose access token has expired', async function() {
        putSlot('b', { expiresAt: Date.now() - 1000 })
        let r = await run(['a', 'b', 'c'], { a: [win(100)], c: [win(50)] })
        assert.strict.equal(r.to, 'c@x.com')
        assert.strict.deepEqual(calls, ['a@x.com', 'c@x.com'])
    })

    it('falls back to an account of unknown quota when no known one is available', async function() {
        putSlot('b', { expiresAt: Date.now() - 1000 })
        let r = await run(['a', 'b', 'c'], { a: [win(100)], c: [win(100)] })
        assert.strict.equal(r.action, 'switched')
        assert.strict.equal(r.to, 'b@x.com')
        assert.ok(r.reason.includes('unknown'))
    })

    it('never switches to an account whose login has expired', async function() {
        putSlot('b', { refreshTokenExpiresAt: Date.now() - 1000 })
        let r = await run(['a', 'b', 'c'], { a: [win(100)], b: [win(0)], c: [win(100)] })
        assert.strict.equal(r.action, 'exhausted')
        assert.strict.equal(r.candidates[0].state, 'login-expired')
        assert.strict.equal(liveUuid(), 'uuid-a')
    })

    //R6: 帳號不足以「可用帳號」計(使用中者, 及憑證完整、登入未過期且未標記可能過期之槽位), 與列表、切換同一計數
    it('an account whose login has expired does not count: 2 in the list and 1 usable is single, nothing queried', async function() {
        putSlot('b', { refreshTokenExpiresAt: Date.now() - 1000 })
        let r = await run(['a', 'b'], { a: [win(100)], b: [win(0)] })
        assert.strict.equal(r.action, 'single')
        assert.strict.equal(r.accounts, 1)
        assert.strict.equal(r.slots, 2)
        assert.strict.equal(r.reason, 'only 1 usable of 2 accounts in the list, at least 2 required')
        assert.strict.deepEqual(calls, [])
        //未給emails者同
        fs.rmSync(path.join(opt.slotsRoot, 'c@x.com'), { recursive: true })
        let r2 = await rotateClaude({ ...opt, funGetQuota: quota({}) })
        assert.strict.deepEqual([r2.action, r2.accounts, r2.slots], ['single', 1, 2])
        //無使用中帳號時, 兩個可切換之槽位即足夠(不因沒有使用中者而少算或多算)
        putSlot('b')
        fs.rmSync(path.join(opt.configDir, '.credentials.json'))
        assert.strict.notEqual((await rotateClaude({ ...opt, funGetQuota: quota({}) })).action, 'single')
        assert.strict.equal(liveUuidOrNone(), '')
    })

    it('two slot folders holding the same account count as one account when emails is omitted', async function() {
        fs.cpSync(path.join(opt.slotsRoot, 'a@x.com'), path.join(opt.slotsRoot, 'a2@x.com'), { recursive: true })
        for (let n of ['b', 'c']) {
            fs.rmSync(path.join(opt.slotsRoot, `${n}@x.com`), { recursive: true })
        }
        let r = await rotateClaude({ ...opt, funGetQuota: quota({ a: [win(1)] }) })
        assert.strict.deepEqual([r.action, r.accounts, r.slots], ['single', 1, 2])
        assert.strict.deepEqual(calls, [])
        //給了emails者同; 有第三個帳號者輪換至該帳號而不換到同一帳號之另一個槽位
        r = await rotateClaude({ ...opt, emails: ['a@x.com', 'a2@x.com'], funGetQuota: quota({ a: [win(1)] }) })
        assert.strict.deepEqual([r.action, r.accounts, r.slots], ['single', 1, 1])
        putSlot('b')
        r = await rotateClaude({ ...opt, funGetQuota: quota({ a: [win(100)], b: [win(1)] }) })
        assert.strict.deepEqual([r.action, r.from, r.to, r.candidates.map((c) => c.email)], ['switched', 'a@x.com', 'b@x.com', ['b@x.com']])
        //非使用中者取可切換過去之槽位: 排在前者已標記可能過期時取另一個
        fs.writeFileSync(path.join(opt.slotsRoot, 'a2@x.com', 'meta.json'), JSON.stringify({ stale: true, staleAt: new Date().toISOString() }))
        fs.rmSync(path.join(opt.slotsRoot, '_rotate.json'))
        r = await rotateClaude({ ...opt, funGetQuota: quota({ a: [win(1)], b: [win(100)] }) })
        assert.strict.deepEqual([r.action, r.from, r.to, r.candidates.map((c) => c.email)], ['switched', 'b@x.com', 'a@x.com', ['a@x.com']])
    })

    it('the active account counts even when its slot copy has expired: with one more usable slot the rotation goes on', async function() {
        putSlot('a', { refreshTokenExpiresAt: Date.now() - 1000 })
        let r = await run(['a', 'b'], { a: [win(1)], b: [win(0)] })
        assert.strict.equal(r.action, 'keep')
    })

    it('single: every documented field, for a list of one and for a list with too few usable accounts', async function() {
        let base = { action: 'single', from: '', to: '', usedPercent: null, candidates: [], warnings: [] }
        assert.strict.deepEqual(await run(['a'], {}), { ...base, reason: 'only 1 account in the list, at least 2 required', accounts: 1, slots: 1 })
        putSlot('b', { refreshTokenExpiresAt: Date.now() - 1000 })
        assert.strict.deepEqual(await run(['a', 'b'], {}), { ...base, reason: 'only 1 usable of 2 accounts in the list, at least 2 required', accounts: 1, slots: 2 })
    })

    //R8: 比例須為有限數字, NaN與無限大之視窗不得當成額度已知
    it('a window whose used percent is not a finite number is ignored, not taken as known quota', function() {
        for (let v of [NaN, Infinity, -Infinity, '99', null]) {
            let q = { windows: [win(v), win(3)] }
            assert.strict.deepEqual(getBlocked(q, 99.5, false), [], String(v))
            assert.strict.equal(getUsedMax(q, false), 3, String(v))
            assert.strict.equal(getUsedMax({ windows: [win(v)] }, false), null, String(v))
            assert.strict.deepEqual(pickWindows(q).map((w) => w.usedPercent), [null, 3], String(v))
        }
        assert.strict.equal(getBlocked({ windows: [win(100)] }, 99.5, false).length, 1)
    })

    it('does nothing when the quota of the active account can not be read', async function() {
        let cases = {
            'failed': () => ({ ok: false, errorType: 'timeout' }),
            'thrown': () => {
                throw new Error('x')
            },
            'no window': (email) => ({ ok: true, email, windows: [] }),
            'other account': () => ({ ok: true, email: 'c@x.com', windows: [win(100)] }),
        }
        for (let k of Object.keys(cases)) {
            let r = await run(['a', 'b'], { a: cases[k], b: [win(0)] })
            assert.strict.equal(r.action, 'quota-error', k)
            assert.strict.equal(liveUuid(), 'uuid-a', k)
        }
    })

    it('does nothing when the active account is not in the list', async function() {
        let r = await run(['b', 'c'], { b: [win(0)] })
        assert.strict.equal(r.action, 'not-in-list')
        assert.strict.deepEqual(calls, [])
        assert.strict.equal(liveUuid(), 'uuid-a')
    })

    it('does not override a switch made by the user while deciding', async function() {
        let r = await run(['a', 'b', 'c'], {
            a: [win(100)],
            b: async (email) => {
                await switchClaude('c@x.com', opt)
                return { ok: true, email, windows: [win(0)] }
            },
        })
        assert.strict.equal(r.action, 'changed')
        assert.strict.equal(liveUuid(), 'uuid-c')
    })

    it('a second rotation running at the same time is refused as busy, at once (no waiting for the lock)', async function() {
        let inner = null
        let innerMs = -1
        let r = await run(['a', 'b'], {
            a: async (email) => {
                let t0 = Date.now()
                inner = await run(['a', 'b'], { a: [win(100)], b: [win(0)] })
                innerMs = Date.now() - t0
                return { ok: true, email, windows: [win(0)] }
            },
        })
        assert.strict.equal(inner.action, 'busy')
        //預設之重試(10次、每次等1至2秒)會使回覆晚10秒以上: 常駐監看每輪之檢查不得因另一個輪換而卡住
        assert.ok(innerMs >= 0 && innerMs < 500, `the busy answer took ${innerMs} ms`)
        assert.strict.equal(r.action, 'keep')
        assert.strict.equal(liveUuid(), 'uuid-a')
    })

    it('getUsedMax counts scoped windows only when asked', function() {
        let q = { windows: [win(50), win(80, { scope: 'Fable' })] }
        assert.strict.equal(getUsedMax(q, false), 50)
        assert.strict.equal(getUsedMax(q, true), 80)
    })

    it('getBlocked counts numeric windows only(a string, a null or a non-object window is ignored) and scoped windows only when asked', function() {
        let ws = [null, 'x', 7, { usedPercent: '100', scope: '' }, { usedPercent: 100, scope: '' }, { usedPercent: 100, scope: 'Fable' }, { usedPercent: 99.4, scope: '' }]
        assert.strict.deepEqual(getBlocked({ windows: ws }, 99.5, false), [{ usedPercent: 100, scope: '' }])
        assert.strict.deepEqual(getBlocked({ windows: ws }, 99.5, true), [{ usedPercent: 100, scope: '' }, { usedPercent: 100, scope: 'Fable' }])
        assert.strict.deepEqual(getBlocked({ windows: ws }, 99.4, false).map((w) => w.usedPercent), [100, 99.4], 'at exactly the threshold is blocked')
        assert.strict.deepEqual(getBlocked({}, 50, true), [])
    })

    it('a corrupted ledger is treated as empty', async function() {
        fs.writeFileSync(path.join(opt.slotsRoot, '_rotate.json'), '{bad')
        let r = await run(['a', 'b'], { a: [win(100)], b: [win(0)] })
        assert.strict.equal(r.action, 'switched')
    })

    it('rejects every given but invalid option (no fallback to defaults) without echoing the value', async function() {
        let cases = [
            [{ emails: [] }, 'invalid opt.emails: must be a non-empty array of email addresses'],
            [{ emails: 'a@x.com' }, 'invalid opt.emails: must be a non-empty array of email addresses'],
            [{ emails: ['a@x.com', 'secret-bad'] }, 'invalid opt.emails[1]: must be an email address'],
            [{ emails: {} }, 'invalid opt.emails: must be a non-empty array of email addresses'],
            [{ emails: 0 }, 'invalid opt.emails: must be a non-empty array of email addresses'],
            [{ threshold: 0 }, 'invalid opt.threshold: must be a number greater than 0 and at most 100'],
            [{ threshold: 101 }, 'invalid opt.threshold: must be a number greater than 0 and at most 100'],
            [{ threshold: 'x80' }, 'invalid opt.threshold: must be a number greater than 0 and at most 100'],
            [{ threshold: true }, 'invalid opt.threshold: must be a number greater than 0 and at most 100'],
            [{ includeScoped: 1 }, 'invalid opt.includeScoped: must be a boolean'],
            [{ includeScoped: 'true' }, 'invalid opt.includeScoped: must be a boolean'],
            [{ funGetQuota: 1 }, 'invalid opt.funGetQuota: must be a function'],
            [{ slotsRoot: '' }, 'invalid opt.slotsRoot: must be a non-empty string'],
            [{ slotsRoot: 'secret\0x' }, 'invalid opt.slotsRoot: must not contain a NUL character'],
        ]
        for (let [o, msg] of cases) {
            await assert.rejects(run(['a', 'b'], { a: [win(0)] }, o), (err) => err.message === msg, JSON.stringify(o))
        }
        //opt本身非物件仍拒收(undefined、null視為未給任何選項, 因emails可省略而合法, 但會讀本機真實槽位, 於此不呼叫, 由unit-cliClaude以假家目錄之子行程涵蓋)
        for (let bad of [[], 'x', new Map(), 0, true]) {
            await assert.rejects(rotateClaude(bad), /invalid opt/)
        }
        assert.strict.deepEqual(calls, [])
        assert.strict.equal(liveUuid(), 'uuid-a')
    })

    it('a numeric string threshold is accepted as its number', async function() {
        let r = await run(['a', 'b'], { a: [win(80)], b: [win(0)] }, { threshold: ' 80 ' })
        assert.strict.equal(r.action, 'switched')
    })

    it('lists every missing account in err.missing, not in the message', async function() {
        await assert.rejects(run(['a', 'y', 'z'], { a: [win(0)] }), (err) => {
            assert.strict.deepEqual(err.missing, ['y@x.com', 'z@x.com'])
            assert.ok(!err.message.includes('@'))
            return true
        })
        assert.strict.deepEqual(calls, [])
    })

    it('duplicated emails are taken once', async function() {
        let r = await run(['a', 'A', 'b', 'b'], { a: [win(100)], b: [win(0)] })
        assert.strict.equal(r.to, 'b@x.com')
        assert.strict.deepEqual(r.candidates.map((c) => c.email), ['b@x.com'])
    })

    it('results, ledger and errors never contain any token', async function() {
        let r = await run(['a', 'b'], { a: [win(100)], b: [win(0)] })
        let t = JSON.stringify(r) + fs.readFileSync(path.join(opt.slotsRoot, '_rotate.json'), 'utf8')
        assert.ok(!/fake-(at|rt)/.test(t))
    })

    //R6: 門檻預設99.5(額度端點之精確值為小數一位, 真到100時進行中之請求已會被拒)
    it('the default threshold is 99.5: 99.4 keeps, 99.5 switches, and an explicit 100 keeps at 99.9', async function() {
        assert.strict.equal((await run(['a', 'b'], { a: [win(99.4)], b: [win(0)] })).action, 'keep')
        let r = await run(['a', 'b'], { a: [win(99.5)], b: [win(0)] })
        assert.strict.equal(r.action, 'switched')
        assert.strict.equal(r.usedPercent, 99.5)
        resetLive('a')
        assert.strict.equal((await run(['a', 'b'], { a: [win(99.9)], b: [win(0)] }, { threshold: 100 })).action, 'keep')
    })

    //R6: opt.emails可不給(undefined、null), 取全部槽位(順序同listClaude)
    it('omitted emails (undefined or null) takes all slots in listClaude order', async function() {
        for (let o of [{}, { emails: null }, { emails: undefined }]) {
            resetLive('a')
            calls = []
            let r = await rotateClaude({ ...opt, funGetQuota: quota({ a: [win(100)], b: [win(100)], c: [win(5)] }), ...o })
            assert.strict.equal(r.action, 'switched', JSON.stringify(o))
            assert.strict.equal(r.to, 'c@x.com')
            assert.strict.deepEqual(r.candidates.map((c) => c.email), ['b@x.com', 'c@x.com'])
            fs.rmSync(path.join(opt.slotsRoot, '_rotate.json'), { force: true })
        }
    })

    it('with omitted emails every check rereads the slots: an account logged in later is included', async function() {
        fs.rmSync(path.join(opt.slotsRoot, 'c@x.com'), { recursive: true })
        let m = { a: [win(100)], b: [win(100)], c: [win(0)] }
        let r1 = await rotateClaude({ ...opt, funGetQuota: quota(m) })
        assert.strict.equal(r1.action, 'exhausted')
        putSlot('c')
        let r2 = await rotateClaude({ ...opt, funGetQuota: quota(m) })
        assert.strict.equal(r2.action, 'switched')
        assert.strict.equal(r2.to, 'c@x.com')
    })

    it('with omitted emails a slot with invalid credentials is not taken', async function() {
        let d = path.join(opt.slotsRoot, 'c@x.com')
        fs.writeFileSync(path.join(d, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'only-at' } }))
        let r = await rotateClaude({ ...opt, funGetQuota: quota({ a: [win(100)], b: [win(100)], c: [win(0)] }) })
        assert.strict.equal(r.action, 'exhausted')
        assert.strict.deepEqual(r.candidates.map((c) => c.email), ['b@x.com'])
    })

    //R6: 有效清單少於2個帳號即不動作(single), 判定只有此一處
    it('fewer than 2 accounts: action single with a reason naming the count, nothing is queried or changed', async function() {
        let r1 = await rotateClaude({ ...opt, funGetQuota: quota({ a: [win(100)] }), emails: ['a@x.com'] })
        assert.strict.equal(r1.action, 'single')
        assert.strict.equal(r1.accounts, 1)
        assert.strict.equal(r1.reason, 'only 1 account in the list, at least 2 required')
        //清單給1個, 即使該槽位不存在亦為single而非缺漏
        let r2 = await rotateClaude({ ...opt, funGetQuota: quota({}), emails: ['zz@x.com'] })
        assert.strict.equal(r2.action, 'single')
        //未給emails: 只剩1個槽位, 以及0個槽位
        fs.rmSync(path.join(opt.slotsRoot, 'b@x.com'), { recursive: true })
        fs.rmSync(path.join(opt.slotsRoot, 'c@x.com'), { recursive: true })
        let r3 = await rotateClaude({ ...opt, funGetQuota: quota({ a: [win(100)] }) })
        assert.strict.equal(r3.action, 'single')
        assert.strict.equal(r3.accounts, 1)
        //憑證無效之槽位不計為可用, 但計入槽位數(同列表與切換)
        putSlot('b', { refreshToken: '' })
        let r5 = await rotateClaude({ ...opt, funGetQuota: quota({}) })
        assert.strict.deepEqual([r5.action, r5.accounts, r5.slots, r5.reason], ['single', 1, 2, 'only 1 usable of 2 accounts in the list, at least 2 required'])
        fs.rmSync(path.join(opt.slotsRoot, 'b@x.com'), { recursive: true })
        fs.rmSync(path.join(opt.slotsRoot, 'a@x.com'), { recursive: true })
        let r4 = await rotateClaude({ ...opt, funGetQuota: quota({ a: [win(100)] }) })
        assert.strict.equal(r4.action, 'single')
        assert.strict.equal(r4.accounts, 0)
        assert.strict.equal(r4.reason, 'only 0 accounts in the list, at least 2 required')
        assert.strict.deepEqual(calls, [])
        assert.strict.equal(liveUuid(), 'uuid-a')
        assert.ok(!fs.existsSync(path.join(opt.slotsRoot, '_rotate.json')))
    })

    it('two valid accounts are enough to act', async function() {
        fs.rmSync(path.join(opt.slotsRoot, 'c@x.com'), { recursive: true })
        let r = await rotateClaude({ ...opt, funGetQuota: quota({ a: [win(100)], b: [win(0)] }) })
        assert.strict.equal(r.action, 'switched')
    })

})
