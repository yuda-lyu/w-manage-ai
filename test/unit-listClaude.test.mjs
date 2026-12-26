import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import assert from 'assert'
import WManageAi from '../src/WManageAi.mjs'
import { createFixture } from './tools/claudeFixture.mjs'


let { listClaude } = WManageAi

//listClaude: switchable(可切換)欄位與withQuota/funGetQuota(唯讀額度, 附quotaState)
//全程用假憑證與暫存資料夾, 額度以funGetQuota注入; 凡withQuota為true之案一律注入funGetQuota(不得走預設之真實查詢)

let fx = null
let seen = []

//額度替身: 依帳號回傳表中之結果, 並記錄(email, 選項); 表值為函數則執行之
let quotaOf = (table) => async (email, o) => {
    seen.push({ email, configDir: o && o.configDir })
    let v = table[email.split('@')[0]]
    if (typeof v === 'function') {
        return v(email)
    }
    return v
}
let okq = (email, windows) => ({ ok: true, email, windows })
let w = (label, usedPercent, extra = {}) => ({ label, usedPercent, resetAt: '2026-12-14T05:00:00.000Z', scope: '', ...extra })
let row = (rows, n) => rows.find((r) => r.email === `${n}@x.com`)


describe('unit-listClaude', function() {
    this.timeout(60000)

    beforeEach(function() {
        fx = createFixture('list')
        seen = []
        fx.putLive('a')
        fx.putSlot('a')
        fx.putSlot('b')
        fx.putSlot('c')
    })

    afterEach(function() {
        fx.cleanup()
    })


    describe('switchable', function() {

        it('every row has the documented fields; the active account is not switchable, the others with valid credentials are', async function() {
            let rows = await listClaude(fx.opt)
            assert.strict.equal(rows.length, 3)
            for (let r of rows) {
                assert.strict.deepEqual(Object.keys(r).sort(), ['accessTokenExpiresInMin', 'active', 'email', 'refreshTokenExpiresInDays', 'savedAt', 'source', 'subscriptionType', 'switchable'])
            }
            assert.strict.equal(row(rows, 'a').active, true)
            assert.strict.equal(row(rows, 'a').switchable, false)
            assert.strict.equal(row(rows, 'b').active, false)
            assert.strict.equal(row(rows, 'b').switchable, true)
            assert.strict.equal(row(rows, 'c').switchable, true)
        })

        it('an account whose login (refresh token) has expired is not switchable, even with a valid access token', async function() {
            fx.putSlot('b', { refreshTokenExpiresAt: Date.now() - 1000 })
            let rows = await listClaude(fx.opt)
            assert.strict.equal(row(rows, 'b').switchable, false)
            assert.strict.equal(row(rows, 'c').switchable, true)
        })

        it('an account whose refresh token expires later is switchable (boundary just inside)', async function() {
            fx.putSlot('b', { refreshTokenExpiresAt: Date.now() + 120000 })
            assert.strict.equal(row(await listClaude(fx.opt), 'b').switchable, true)
        })

        it('an account whose credentials are not valid is not switchable', async function() {
            fs.writeFileSync(path.join(fx.opt.slotsRoot, 'b@x.com', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'only-at' } }))
            let rows = await listClaude(fx.opt)
            //列仍在(使用者要看得到壞掉之槽位), 但不可切換
            assert.strict.equal(rows.length, 3)
            assert.strict.equal(row(rows, 'b').switchable, false)
            assert.strict.equal(row(rows, 'c').switchable, true)
        })

        it('without a live account nobody is active and every valid slot is switchable', async function() {
            fs.rmSync(path.join(fx.opt.configDir, '.credentials.json'))
            let rows = await listClaude(fx.opt)
            assert.ok(rows.every((r) => r.active === false && r.switchable === true))
        })

        it('no slots: an empty array, with or without withQuota (and nothing is queried)', async function() {
            fs.rmSync(fx.opt.slotsRoot, { recursive: true })
            assert.strict.deepEqual(await listClaude(fx.opt), [])
            assert.strict.deepEqual(await listClaude({ ...fx.opt, withQuota: true, funGetQuota: quotaOf({}) }), [])
            assert.strict.deepEqual(seen, [])
        })

    })


    describe('withQuota', function() {

        it('is off by default: no quota fields and the quota function is never called', async function() {
            let rows = await listClaude({ ...fx.opt, funGetQuota: quotaOf({}) })
            assert.ok(rows.every((r) => !('quota' in r) && !('quotaState' in r)))
            assert.strict.deepEqual(seen, [])
            //非布林視為未給
            for (let v of ['yes', 1, 'true', null, {}]) {
                let rs = await listClaude({ ...fx.opt, withQuota: v, funGetQuota: quotaOf({}) })
                assert.ok(rs.every((r) => !('quota' in r)), String(v))
            }
            assert.strict.deepEqual(seen, [])
        })

        it('queries every account: state ok with only the public window fields (label, usedPercent, resetAt, scope)', async function() {
            let rows = await listClaude({
                ...fx.opt,
                withQuota: true,
                funGetQuota: quotaOf({
                    a: (e) => okq(e, [w('5h', 10), w('7d', 20.5, { scope: 'Fable', accessToken: 'fake-at-leak', extra: 1 })]),
                    b: (e) => okq(e, [w('5h', 99.5)]),
                    c: (e) => okq(e, []),
                }),
            })
            assert.strict.deepEqual(rows.map((r) => r.quotaState), ['ok', 'ok', 'ok'])
            assert.strict.deepEqual(row(rows, 'a').quota, { ok: true, windows: [{ label: '5h', usedPercent: 10, resetAt: '2026-12-14T05:00:00.000Z', scope: '' }, { label: '7d', usedPercent: 20.5, resetAt: '2026-12-14T05:00:00.000Z', scope: 'Fable' }], error: '' })
            assert.strict.deepEqual(row(rows, 'b').quota.windows.map((x) => x.usedPercent), [99.5])
            assert.strict.deepEqual(row(rows, 'c').quota, { ok: true, windows: [], error: '' })
            assert.ok(!/fake-(at|rt)|leak/.test(JSON.stringify(rows)))
        })

        it('the active account is queried with the Claude Code config folder, the others with their own slot folder', async function() {
            await listClaude({ ...fx.opt, withQuota: true, funGetQuota: quotaOf({ a: (e) => okq(e, []), b: (e) => okq(e, []), c: (e) => okq(e, []) }) })
            let by = Object.fromEntries(seen.map((s) => [s.email, s.configDir]))
            assert.strict.equal(by['a@x.com'], fx.opt.configDir)
            assert.strict.equal(by['b@x.com'], path.join(fx.opt.slotsRoot, 'b@x.com'))
            assert.strict.equal(by['c@x.com'], path.join(fx.opt.slotsRoot, 'c@x.com'))
            assert.strict.equal(seen.length, 3)
        })

        it('an account whose access token is expired or expires within 60 seconds is not queried: state expired, quota null', async function() {
            fx.putSlot('b', { expiresAt: Date.now() - 1000 })
            fx.putSlot('c', { expiresAt: Date.now() + 30000 })
            let rows = await listClaude({ ...fx.opt, withQuota: true, funGetQuota: quotaOf({ a: (e) => okq(e, []), b: (e) => okq(e, []), c: (e) => okq(e, []) }) })
            assert.strict.equal(row(rows, 'b').quotaState, 'expired')
            assert.strict.equal(row(rows, 'b').quota, null)
            assert.strict.equal(row(rows, 'c').quotaState, 'expired')
            assert.strict.equal(row(rows, 'c').quota, null)
            assert.strict.equal(row(rows, 'a').quotaState, 'ok')
            assert.strict.deepEqual(seen.map((s) => s.email), ['a@x.com'])
        })

        it('an access token with more than 60 seconds left is queried (boundary just inside)', async function() {
            fx.putSlot('b', { expiresAt: Date.now() + 120000 })
            let rows = await listClaude({ ...fx.opt, withQuota: true, funGetQuota: quotaOf({ a: (e) => okq(e, []), b: (e) => okq(e, []), c: (e) => okq(e, []) }) })
            assert.strict.equal(row(rows, 'b').quotaState, 'ok')
        })

        it('the expiry of the active account is taken from the live credentials, not from its (older) slot', async function() {
            //槽位內之a已過期, 但使用中之憑證(Claude Code已刷新)仍有效 => 查詢
            fx.putSlot('a', { expiresAt: Date.now() - 1000 })
            let rows = await listClaude({ ...fx.opt, withQuota: true, funGetQuota: quotaOf({ a: (e) => okq(e, []), b: (e) => okq(e, []), c: (e) => okq(e, []) }) })
            assert.strict.equal(row(rows, 'a').active, true)
            assert.strict.equal(row(rows, 'a').quotaState, 'ok')
            //反之: 使用中之憑證已過期而槽位仍有效 => 不查
            seen.length = 0
            fs.writeFileSync(path.join(fx.opt.configDir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'fake-at-a', refreshToken: 'fake-rt-a', accountUuid: 'uuid-a', expiresAt: Date.now() - 1000, refreshTokenExpiresAt: Date.now() + 86400000 } }))
            let rows2 = await listClaude({ ...fx.opt, withQuota: true, funGetQuota: quotaOf({ a: (e) => okq(e, []), b: (e) => okq(e, []), c: (e) => okq(e, []) }) })
            assert.strict.equal(row(rows2, 'a').quotaState, 'expired')
            assert.ok(!seen.some((s) => s.email === 'a@x.com'))
        })

        it('a failed query is state error with the error type; one failure does not hide the other accounts', async function() {
            let rows = await listClaude({
                ...fx.opt,
                withQuota: true,
                funGetQuota: quotaOf({
                    a: () => ({ ok: false, errorType: 'network', detail: 'fake-at-leak' }),
                    b: () => ({ ok: false }),
                    c: (e) => okq(e, [w('5h', 1)]),
                }),
            })
            assert.strict.deepEqual(row(rows, 'a').quota, { ok: false, windows: [], error: 'network' })
            assert.strict.equal(row(rows, 'a').quotaState, 'error')
            assert.strict.deepEqual(row(rows, 'b').quota, { ok: false, windows: [], error: 'unknown' })
            assert.strict.equal(row(rows, 'c').quotaState, 'ok')
            assert.ok(!/leak/.test(JSON.stringify(rows)))
        })

        it('a throwing quota function, a non-object result and a result of another account are state error (never thrown, never taken)', async function() {
            let rows = await listClaude({
                ...fx.opt,
                withQuota: true,
                funGetQuota: quotaOf({
                    a: () => {
                        throw new Error('boom fake-at-leak')
                    },
                    b: () => 'x',
                    c: () => okq('zz@x.com', [w('5h', 1)]),
                }),
            })
            assert.strict.equal(row(rows, 'a').quota.error, 'exception')
            assert.strict.equal(row(rows, 'b').quota.error, 'invalid-result')
            assert.strict.equal(row(rows, 'c').quota.error, 'account-mismatch')
            assert.ok(rows.every((r) => r.quotaState === 'error' && r.quota.ok === false && r.quota.windows.length === 0))
            assert.ok(!/leak/.test(JSON.stringify(rows)))
        })

        it('an account with invalid credentials is state error invalid-credentials and is not queried', async function() {
            fs.writeFileSync(path.join(fx.opt.slotsRoot, 'c@x.com', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'only-at', expiresAt: Date.now() + 3600000 } }))
            let rows = await listClaude({ ...fx.opt, withQuota: true, funGetQuota: quotaOf({ a: (e) => okq(e, []), b: (e) => okq(e, []), c: (e) => okq(e, []) }) })
            let c = row(rows, 'c')
            assert.strict.equal(c.quotaState, 'error')
            assert.strict.deepEqual(c.quota, { ok: false, windows: [], error: 'invalid-credentials' })
            assert.ok(!seen.some((s) => s.email === 'c@x.com'))
        })

        it('the result carries no token at all, even if the credentials and the quota result do', async function() {
            let rows = await listClaude({ ...fx.opt, withQuota: true, funGetQuota: quotaOf({ a: (e) => ({ ...okq(e, [w('5h', 1)]), accessToken: 'fake-at-leak' }), b: (e) => okq(e, []), c: (e) => okq(e, []) }) })
            assert.ok(!/fake-(at|rt)|leak/.test(JSON.stringify(rows)))
        })

        it('read-only: the slots and the live account are unchanged by a listing with quota', async function() {
            let snap = () => JSON.stringify([fs.readFileSync(path.join(fx.opt.configDir, '.credentials.json'), 'utf8'), fs.readFileSync(fx.opt.globalConfigPath, 'utf8'), ...['a', 'b', 'c'].flatMap((n) => ['.credentials.json', '.claude.json'].map((f) => fs.readFileSync(path.join(fx.opt.slotsRoot, `${n}@x.com`, f), 'utf8'))), fs.readdirSync(fx.opt.slotsRoot).filter((s) => s !== '_active.json').sort()])
            let before = snap()
            await listClaude({ ...fx.opt, withQuota: true, funGetQuota: quotaOf({ a: (e) => okq(e, []), b: (e) => okq(e, []), c: (e) => okq(e, []) }) })
            assert.strict.equal(snap(), before)
            //槽位根唯一新增者為使用中帳號紀錄(外部切換偵測用), 只含帳號識別與時間, 不含權杖
            let rec = fs.readFileSync(path.join(fx.opt.slotsRoot, '_active.json'), 'utf8')
            assert.ok(rec.includes('a@x.com') && !/fake-(at|rt)/.test(rec), rec)
        })

    })

    //固定「現在」(只換Date.now, 於finally還原), 使恰等於界線之案可重現
    describe('boundaries and displayed values (fixed clock)', function() {

        let atFixed = async (T, fun) => {
            let real = Date.now
            Date.now = () => T
            try {
                return await fun()
            }
            finally {
                Date.now = real
            }
        }
        let qall = { a: (e) => okq(e, []), b: (e) => okq(e, []), c: (e) => okq(e, []) }

        it('a login that expires exactly now is expired (not switchable); one millisecond later it is still valid', async function() {
            let T = Date.now()
            fx.putSlot('b', { refreshTokenExpiresAt: T })
            fx.putSlot('c', { refreshTokenExpiresAt: T + 1 })
            let rows = await atFixed(T, () => listClaude(fx.opt))
            assert.strict.equal(row(rows, 'b').switchable, false)
            assert.strict.equal(row(rows, 'c').switchable, true)
        })

        it('an access token is queried only with more than 60 seconds left: exactly 60 s is expired, 1 ms more is queried', async function() {
            let T = Date.now()
            fx.putSlot('b', { expiresAt: T + 60000 })
            fx.putSlot('c', { expiresAt: T + 60001 })
            let rows = await atFixed(T, () => listClaude({ ...fx.opt, withQuota: true, funGetQuota: quotaOf(qall) }))
            assert.strict.equal(row(rows, 'b').quotaState, 'expired')
            assert.strict.equal(row(rows, 'c').quotaState, 'ok')
            assert.ok(!seen.some((s) => s.email === 'b@x.com'))
        })

        it('remaining times: the access token in whole minutes, the login in days with 2 decimals (both rounded); none given is null', async function() {
            let T = Date.now()
            fx.putSlot('b', { expiresAt: T + 90 * 60000, refreshTokenExpiresAt: T + 86400000 })
            fx.putSlot('c', { expiresAt: T + 3600000, refreshTokenExpiresAt: T + 106660800 })
            let rows = await atFixed(T, () => listClaude(fx.opt))
            assert.strict.equal(row(rows, 'b').accessTokenExpiresInMin, 90)
            assert.strict.equal(row(rows, 'b').refreshTokenExpiresInDays, 1)
            assert.strict.equal(row(rows, 'c').accessTokenExpiresInMin, 60)
            //106660800 ms = 123.45 x 864000 ms: 小數2位取整為1.23日
            assert.strict.equal(row(rows, 'c').refreshTokenExpiresInDays, 1.23)
            //遠期者之換算不失準(每分鐘60000毫秒、每0.01日864000毫秒)
            fx.putSlot('b', { expiresAt: T + 1000000 * 60000, refreshTokenExpiresAt: T + 10000 * 86400000 })
            let far = row(await atFixed(T, () => listClaude(fx.opt)), 'b')
            assert.strict.deepEqual([far.accessTokenExpiresInMin, far.refreshTokenExpiresInDays], [1000000, 10000])
            fx.putSlot('b', { refreshTokenExpiresAt: undefined })
            let rows2 = await atFixed(T, () => listClaude(fx.opt))
            assert.strict.equal(row(rows2, 'b').refreshTokenExpiresInDays, null)
            assert.strict.equal(row(rows2, 'b').switchable, true, 'no login expiry recorded is not an expired login')
        })

        //putLiveCred, 改寫使用中憑證之效期(模擬Claude Code自行刷新, 槽位副本仍為舊者)
        let putLiveCred = (o) => fs.writeFileSync(path.join(fx.opt.configDir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'fake-at-a2', refreshToken: 'fake-rt-a2', accountUuid: 'uuid-a', ...o } }))

        it('the remaining times of the active account come from the live credentials: an expired slot copy is not shown as expired', async function() {
            let T = Date.now()
            fx.putSlot('a', { expiresAt: T - 3600000, refreshTokenExpiresAt: T - 86400000 })
            putLiveCred({ expiresAt: T + 45 * 60000, refreshTokenExpiresAt: T + 5 * 86400000 })
            let rows = await atFixed(T, () => listClaude(fx.opt))
            assert.strict.deepEqual([row(rows, 'a').active, row(rows, 'a').accessTokenExpiresInMin, row(rows, 'a').refreshTokenExpiresInDays], [true, 45, 5])
            //反之: 使用中者已過期而槽位副本仍有效, 顯示已過期
            fx.putSlot('a', { expiresAt: T + 3600000, refreshTokenExpiresAt: T + 86400000 })
            putLiveCred({ expiresAt: T - 60000, refreshTokenExpiresAt: T - 86400000 })
            let rows2 = await atFixed(T, () => listClaude(fx.opt))
            assert.strict.deepEqual([row(rows2, 'a').accessTokenExpiresInMin, row(rows2, 'a').refreshTokenExpiresInDays], [-1, -1])
            //使用中者未記效期即為null, 不以槽位副本代之; 非使用中者仍取自槽位
            putLiveCred({})
            fx.putSlot('b', { expiresAt: T + 120000 })
            let rows3 = await atFixed(T, () => listClaude(fx.opt))
            assert.strict.deepEqual([row(rows3, 'a').accessTokenExpiresInMin, row(rows3, 'a').refreshTokenExpiresInDays], [null, null])
            assert.strict.equal(row(rows3, 'b').accessTokenExpiresInMin, 2)
        })

        it('an expiry that is not a finite number counts as not recorded (null), not as valid forever', async function() {
            //JSON之1e999解析為Infinity
            let raw = (n) => `{"claudeAiOauth":{"accessToken":"fake-at-${n}","refreshToken":"fake-rt-${n}","accountUuid":"uuid-${n}","expiresAt":1e999,"refreshTokenExpiresAt":1e999}}`
            fs.writeFileSync(path.join(fx.opt.slotsRoot, 'b@x.com', '.credentials.json'), raw('b'))
            let rows = await listClaude({ ...fx.opt, withQuota: true, funGetQuota: quotaOf(qall) })
            assert.strict.deepEqual([row(rows, 'b').accessTokenExpiresInMin, row(rows, 'b').refreshTokenExpiresInDays, row(rows, 'b').quotaState], [null, null, 'expired'])
            assert.ok(!seen.some((s) => s.email === 'b@x.com'))
        })

        it('source and saved time come from meta.json of the slot, and are empty strings when the slot has none', async function() {
            let rows = await listClaude(fx.opt)
            assert.ok(rows.every((r) => r.source === '' && r.savedAt === ''), JSON.stringify(rows.map((r) => [r.source, r.savedAt])))
            fs.writeFileSync(path.join(fx.opt.slotsRoot, 'b@x.com', 'meta.json'), JSON.stringify({ email: 'b@x.com', source: 'login', savedAt: '2026-12-01T00:00:00.000Z' }))
            let rows2 = await listClaude(fx.opt)
            assert.strict.equal(row(rows2, 'b').source, 'login')
            assert.strict.equal(row(rows2, 'b').savedAt, '2026-12-01T00:00:00.000Z')
            assert.strict.equal(row(rows2, 'c').source, '')
            assert.strict.equal(row(rows2, 'c').savedAt, '')
        })

    })

    it('slotState tells what the slot of an account holds, and only for the account whose live login was cleared', async function() {
        let fp = (n) => path.join(fx.opt.slotsRoot, 'a@x.com', n)
        let meta = (o) => fs.writeFileSync(fp('meta.json'), JSON.stringify({ email: 'a@x.com', source: 'login', savedAt: '2026-12-01T00:00:00.000Z', ...o }))
        assert.strict.deepEqual((await listClaude(fx.opt)).map((r) => ['slotState' in r, 'signedOut' in r]), [[false, false], [false, false], [false, false]])
        fs.writeFileSync(path.join(fx.opt.configDir, '.credentials.json'), '{}')
        for (let [prep, state, switchable] of [
            [() => meta({}), 'usable', true],
            [() => meta({ stale: true }), 'stale', false],
            [() => fx.putSlot('a', { refreshTokenExpiresAt: Date.now() - 1000 }), 'relogin', false],
            [() => fs.writeFileSync(fp('meta.json'), 'x'), 'unreadable', false],
        ]) {
            prep()
            let rows = await listClaude(fx.opt)
            assert.strict.deepEqual([row(rows, 'a').signedOut, row(rows, 'a').slotState, row(rows, 'a').switchable, 'slotState' in row(rows, 'b')], [true, state, switchable, false], state)
        }
    })

    it('rejects an opt that is not an object', async function() {
        await assert.rejects(listClaude([]), /invalid opt/)
        await assert.rejects(listClaude('x'), /invalid opt/)
    })

})
