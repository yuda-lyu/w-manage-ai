import fs from 'fs'
import os from 'os'
import path from 'path'
import assert from 'assert'
import WManageAi from '../src/WManageAi.mjs'


let { startRotateClaude } = WManageAi


//全程用假憑證與暫存資料夾, 額度以funGetQuota注入(外部回傳之虛擬額度); 以opt.onTrace之事件為同步點, 不以等待時間判定

//防懸置上限用模組載入時保存之真實計時器
let realSetTimeout = setTimeout
let realClearTimeout = clearTimeout

let root = ''
let opt = null
let calls = []
let handles = []

let cred = (n, o = {}) => JSON.stringify({ claudeAiOauth: { accessToken: `fake-at-${n}`, refreshToken: `fake-rt-${n}`, accountUuid: `uuid-${n}`, expiresAt: Date.now() + 3600000, refreshTokenExpiresAt: Date.now() + 86400000, ...o } })
let profile = (n) => ({ emailAddress: `${n}@x.com`, accountUuid: `uuid-${n}` })
let win = (usedPercent) => ({ key: 'weekly_all', usedPercent, resetAt: new Date(Date.now() + 3600000).toISOString(), scope: '' })

function putSlot(n) {
    let d = path.join(root, 'slots', `${n}@x.com`)
    fs.mkdirSync(d, { recursive: true })
    fs.writeFileSync(path.join(d, '.credentials.json'), cred(n))
    fs.writeFileSync(path.join(d, '.claude.json'), JSON.stringify({ oauthAccount: profile(n) }))
}

function putLive(n) {
    fs.mkdirSync(opt.configDir, { recursive: true })
    fs.writeFileSync(path.join(opt.configDir, '.credentials.json'), cred(n))
    fs.writeFileSync(opt.globalConfigPath, JSON.stringify({ oauthAccount: profile(n) }, null, 2))
}

let liveUuid = () => JSON.parse(fs.readFileSync(path.join(opt.configDir, '.credentials.json'), 'utf8')).claudeAiOauth.accountUuid

//quota, 依帳號查目前之虛擬額度表(可於測試中途改值), 值為函數則執行之
function quota(table) {
    return async (email) => {
        calls.push(email)
        let v = table[email.split('@')[0]]
        if (typeof v === 'function') {
            return v(email)
        }
        return { ok: true, email, windows: v }
    }
}

//recorder, 收集事件並提供「等到符合條件之事件」
function recorder() {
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
            }, 20000)
            waiters.push(w)
        })
    }
    return { events, onTrace, waitFor }
}

let start = (o) => {
    let h = startRotateClaude({ ...opt, ...o })
    handles.push(h)
    return h
}

let names = (ns) => ns.map((n) => `${n}@x.com`)


describe('unit-startRotateClaude', function() {
    this.timeout(60000)

    beforeEach(function() {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'wma-timer-'))
        opt = { configDir: path.join(root, 'cfg'), globalConfigPath: path.join(root, 'claude.json'), slotsRoot: path.join(root, 'slots') }
        calls = []
        handles = []
        putLive('a')
        putSlot('a')
        putSlot('b')
    })

    afterEach(async function() {
        await Promise.all(handles.map((h) => h.stop()))
        fs.rmSync(root, { recursive: true, force: true })
    })

    it('switches automatically when the injected quota of the active account is 100%', async function() {
        let rec = recorder()
        start({ emails: names(['a', 'b']), funGetQuota: quota({ a: [win(100)], b: [win(10)] }), intervalMs: 60000, onTrace: rec.onTrace })
        let e = await rec.waitFor((x) => x.type === 'result' && x.n === 1, 'result 1')
        assert.strict.deepEqual({ ...e }, { type: 'result', n: 1, action: 'switched', from: 'a@x.com', to: 'b@x.com', usedPercent: 100, reason: '' })
        assert.strict.equal(liveUuid(), 'uuid-b')
        await rec.waitFor((x) => x.type === 'wait' && x.n === 1, 'wait 1')
        assert.strict.deepEqual(rec.events.map((x) => x.type), ['start', 'check', 'result', 'wait'])
        assert.strict.deepEqual({ ...rec.events[0] }, { type: 'start', intervalMs: 60000, accounts: 2 })
    })

    it('keeps below the threshold, and a later timer check switches once the quota reaches 100%', async function() {
        let rec = recorder()
        let table = { a: [win(50)], b: [win(10)] }
        start({ emails: names(['a', 'b']), funGetQuota: quota(table), intervalMs: 20, onTrace: rec.onTrace })
        let e1 = await rec.waitFor((x) => x.type === 'result' && x.n === 1, 'result 1')
        assert.strict.equal(e1.action, 'keep')
        assert.strict.equal(e1.usedPercent, 50)
        assert.strict.equal(liveUuid(), 'uuid-a')
        table.a = [win(100)]
        let e2 = await rec.waitFor((x) => x.type === 'result' && x.action === 'switched', 'switched')
        assert.ok(e2.n >= 2)
        assert.strict.equal(e2.from, 'a@x.com')
        assert.strict.equal(e2.to, 'b@x.com')
        assert.strict.equal(liveUuid(), 'uuid-b')
        //切換後下一次檢查以新帳號為使用中帳號
        let e3 = await rec.waitFor((x) => x.type === 'result' && x.n === e2.n + 1, 'result after switch')
        assert.strict.equal(e3.action, 'keep')
        assert.strict.equal(e3.from, 'b@x.com')
    })

    it('checks never overlap: the next check starts only after the previous one ended', async function() {
        let rec = recorder()
        start({ emails: names(['a', 'b']), funGetQuota: quota({ a: [win(10)] }), intervalMs: 1, onTrace: rec.onTrace })
        await rec.waitFor((x) => x.type === 'result' && x.n === 5, 'result 5')
        let seq = rec.events.filter((x) => x.type === 'check' || x.type === 'result').map((x) => `${x.type}${x.n}`)
        assert.strict.deepEqual(seq.slice(0, 10), ['check1', 'result1', 'check2', 'result2', 'check3', 'result3', 'check4', 'result4', 'check5', 'result5'])
    })

    it('an error in a check (missing slot) is reported and the timer goes on', async function() {
        let rec = recorder()
        let results = []
        start({ emails: names(['a', 'b', 'z']), funGetQuota: quota({ a: [win(100)], b: [win(0)], z: [win(0)] }), intervalMs: 20, onTrace: rec.onTrace, onResult: (r) => results.push(r) })
        let e1 = await rec.waitFor((x) => x.type === 'error' && x.n === 1, 'error 1')
        assert.strict.equal(e1.reason, 'accounts not found in slots, please run login first')
        await rec.waitFor((x) => x.type === 'wait' && x.n === 1, 'wait 1')
        assert.strict.equal(results[0].action, 'error')
        assert.strict.deepEqual(results[0].missing, ['z@x.com'])
        assert.strict.equal(liveUuid(), 'uuid-a')
        putSlot('z')
        let e2 = await rec.waitFor((x) => x.type === 'result', 'result after fixing slot')
        assert.strict.equal(e2.action, 'switched')
        assert.strict.equal(liveUuid(), 'uuid-b')
    })

    it('onResult receives the full result of each check', async function() {
        let rec = recorder()
        let results = []
        start({ emails: names(['a', 'b']), funGetQuota: quota({ a: [win(100)], b: [win(10)] }), intervalMs: 60000, onTrace: rec.onTrace, onResult: (r) => results.push(r) })
        await rec.waitFor((x) => x.type === 'wait' && x.n === 1, 'wait 1')
        assert.strict.equal(results.length, 1)
        assert.strict.equal(results[0].action, 'switched')
        assert.strict.deepEqual(results[0].candidates, [{ email: 'b@x.com', state: 'ok', usedPercent: 10 }])
    })

    it('throwing or rejecting callbacks do not stop the timer nor change the result', async function() {
        let seen = []
        let onTrace = (e) => {
            seen.push(e)
            if (e.type === 'check') {
                throw new Error('trace boom')
            }
            return Promise.reject(new Error('trace reject'))
        }
        let rec = recorder()
        start({
            emails: names(['a', 'b']),
            funGetQuota: quota({ a: [win(100)], b: [win(10)] }),
            intervalMs: 20,
            onTrace: (e) => {
                rec.onTrace(e)
                return onTrace(e)
            },
            onResult: () => {
                throw new Error('result boom')
            },
        })
        await rec.waitFor((x) => x.type === 'result' && x.n === 2, 'result 2')
        assert.strict.equal(rec.events.find((x) => x.n === 1 && x.type === 'result').action, 'switched')
        assert.strict.equal(liveUuid(), 'uuid-b')
    })

    it('events are frozen snapshots of primitive values only and never contain any token', async function() {
        let rec = recorder()
        start({ emails: names(['a', 'b']), funGetQuota: quota({ a: [win(100)], b: [win(10)] }), intervalMs: 60000, onTrace: rec.onTrace })
        await rec.waitFor((x) => x.type === 'wait' && x.n === 1, 'wait 1')
        for (let e of rec.events) {
            assert.ok(Object.isFrozen(e))
            for (let v of Object.values(e)) {
                assert.ok(v === null || ['string', 'number', 'boolean'].includes(typeof v), JSON.stringify(e))
            }
        }
        assert.ok(!/fake-(at|rt)/.test(JSON.stringify(rec.events)))
    })

    it('stop before the first check: no check runs and stop is the last event', async function() {
        let rec = recorder()
        let h = start({ emails: names(['a', 'b']), funGetQuota: quota({ a: [win(100)] }), intervalMs: 20, onTrace: rec.onTrace })
        await h.stop()
        assert.strict.deepEqual(rec.events.map((x) => x.type), ['start', 'stop'])
        assert.strict.deepEqual(calls, [])
    })

    it('stop during a check resolves after that check ends, and no event follows stop', async function() {
        let rec = recorder()
        let release = null
        let gate = new Promise((resolve) => {
            release = resolve
        })
        let h = start({
            emails: names(['a', 'b']),
            funGetQuota: quota({
                a: async (email) => {
                    await gate
                    return { ok: true, email, windows: [win(10)] }
                },
            }),
            intervalMs: 1,
            onTrace: rec.onTrace,
        })
        await rec.waitFor((x) => x.type === 'check' && x.n === 1, 'check 1')
        let stopped = false
        let pm = h.stop().then(() => {
            stopped = true
        })
        assert.strict.equal(h.stop(), h.stop())
        await Promise.resolve()
        assert.strict.equal(stopped, false)
        release()
        await pm
        assert.strict.deepEqual(rec.events.map((x) => x.type), ['start', 'check', 'stop'])
        //停止後之否定斷言無事件可等, 以遠大於間隔之時間觀察無新檢查
        let n = calls.length
        await new Promise((resolve) => realSetTimeout(resolve, 200))
        assert.strict.equal(calls.length, n)
        assert.strict.deepEqual(rec.events.map((x) => x.type), ['start', 'check', 'stop'])
    })

    it('invalid rotation options throw synchronously before any timer starts', function() {
        let rec = recorder()
        for (let o of [{ emails: [] }, { emails: ['bad'] }, { threshold: 0 }, { funGetQuota: 'x' }, { includeScoped: 'y' }, { configDir: '' }]) {
            assert.throws(() => startRotateClaude({ ...opt, emails: names(['a', 'b']), onTrace: rec.onTrace, ...o }), /^Error: invalid opt\./, JSON.stringify(o))
        }
        assert.throws(() => startRotateClaude([]), /^Error: invalid opt: must be a readable object$/)
        assert.strict.deepEqual(rec.events, [])
    })

    it('an unexpected intervalMs is treated as not given (default 5 minutes)', async function() {
        for (let v of ['x', 0, -1, 1.5, 2 ** 31, true]) {
            let rec = recorder()
            let h = startRotateClaude({ ...opt, emails: names(['a', 'b']), funGetQuota: quota({}), intervalMs: v, onTrace: rec.onTrace })
            await h.stop()
            assert.strict.equal(rec.events[0].intervalMs, 300000, String(v))
        }
        let rec = recorder()
        let h = startRotateClaude({ ...opt, emails: names(['a', 'b']), funGetQuota: quota({}), intervalMs: '1000', onTrace: rec.onTrace })
        await h.stop()
        assert.strict.equal(rec.events[0].intervalMs, 1000)
    })

    it('options are read once at start: changing opt afterwards has no effect', async function() {
        let rec = recorder()
        let o = { ...opt, emails: names(['a', 'b']), funGetQuota: quota({ a: [win(100)], b: [win(10)] }), intervalMs: 60000, onTrace: rec.onTrace }
        let h = startRotateClaude(o)
        handles.push(h)
        o.emails = ['zz@x.com']
        o.funGetQuota = null
        let e = await rec.waitFor((x) => x.type === 'result' && x.n === 1, 'result 1')
        assert.strict.equal(e.action, 'switched')
    })

})
