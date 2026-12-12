import fs from 'fs'
import os from 'os'
import path from 'path'
import assert from 'assert'
import WManageAi from '../src/WManageAi.mjs'


let { rotateClaude, switchClaude } = WManageAi


//全程用假憑證與暫存資料夾(明給configDir、globalConfigPath、slotsRoot), 額度以funGetQuota注入, 不連外、不碰真實帳號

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

let liveUuid = () => JSON.parse(fs.readFileSync(path.join(opt.configDir, '.credentials.json'), 'utf8')).claudeAiOauth.accountUuid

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
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'wma-rotate-'))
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

    it('keeps the active account below the threshold (default 100) and asks only for its quota', async function() {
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
        let r = await run(['a', 'b'], { a: [win(100)], b: [win(0)] })
        assert.strict.equal(r.action, 'exhausted')
        assert.strict.equal(r.candidates[0].state, 'login-expired')
        assert.strict.equal(liveUuid(), 'uuid-a')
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

    it('a second rotation running at the same time is refused as busy', async function() {
        let inner = null
        let r = await run(['a', 'b'], {
            a: async (email) => {
                inner = await run(['a', 'b'], { a: [win(100)], b: [win(0)] })
                return { ok: true, email, windows: [win(0)] }
            },
        })
        assert.strict.equal(inner.action, 'busy')
        assert.strict.equal(r.action, 'keep')
        assert.strict.equal(liveUuid(), 'uuid-a')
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
            [{ emails: null }, 'invalid opt.emails: must be a non-empty array of email addresses'],
            [{ threshold: 0 }, 'invalid opt.threshold: must be a number greater than 0 and at most 100'],
            [{ threshold: 101 }, 'invalid opt.threshold: must be a number greater than 0 and at most 100'],
            [{ threshold: 'x80' }, 'invalid opt.threshold: must be a number greater than 0 and at most 100'],
            [{ threshold: true }, 'invalid opt.threshold: must be a number greater than 0 and at most 100'],
            [{ includeScoped: 1 }, 'invalid opt.includeScoped: must be a boolean'],
            [{ includeScoped: 'true' }, 'invalid opt.includeScoped: must be a boolean'],
            [{ funGetQuota: 1 }, 'invalid opt.funGetQuota: must be a function'],
            [{ slotsRoot: '' }, 'invalid opt.slotsRoot: must be a non-empty string without NUL'],
        ]
        for (let [o, msg] of cases) {
            await assert.rejects(run(['a', 'b'], { a: [win(0)] }, o), (err) => err.message === msg, JSON.stringify(o))
        }
        for (let bad of [undefined, null, [], 'x', new Map()]) {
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

})
