import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import assert from 'assert/strict'
import { spawn } from 'child_process'
import { mock } from 'node:test'
import WManageAi from '../src/WManageAi.mjs'
import { cred, profile, win, createFixture, recorder } from './tools/claudeFixture.mjs'
import { sysErr, createStubs } from './tools/faultFixture.mjs'


let { listClaude, setClaudeCredit, addClaudeCreditUsage, listClaudeCredits, removeClaudeCredit, rotateClaude, startRotateClaude, keepClaude } = WManageAi

//各帳號每月贈送之API額度(R20): 記下使用者所見之餘額與其後之花費, 據以推算; 全程用假憑證與暫存資料夾, 金額皆為編造

let fx = null
let { stub, restore } = createStubs()

let fpOf = (name) => path.join(fx.opt.slotsRoot, name)
let SET = '_credit.json'
let LOG = '_credit.jsonl'
let read = (name) => fs.readFileSync(fpOf(name), 'utf8')
let write = (name, text) => fs.writeFileSync(fpOf(name), text)
let made = () => fs.readdirSync(fx.opt.slotsRoot).filter((n) => n.startsWith('_credit')).sort()

//atTime, 於指定之現在時刻執行(只換Date, 計時器照常)
async function atTime(now, fn) {
    mock.timers.enable({ apis: ['Date'], now })
    try {
        return await fn()
    }
    finally {
        mock.timers.reset()
    }
}

let T = (s) => Date.parse(`${s}+08:00`)
let iso = (s) => new Date(typeof s === 'number' ? s : T(s)).toISOString()

//C, 一筆設定: 2026-12-26 10:00看到剩150, 2027-01-20 09:30重置
let C = { amount: 200, remaining: 150, resetAt: '2027-01-20T09:30:00+08:00', seenAt: '2026-12-26T10:00:00+08:00', timeZone: 'Asia/Taipei' }
let NOW = T('2026-12-27T00:00:00')

let set = (n, o = {}, now = NOW) => atTime(now, () => setClaudeCredit(`${n}@x.com`, { ...C, ...o }, fx.opt))
let add = (n, at, usd, o = {}) => addClaudeCreditUsage(`${n}@x.com`, { usd, at: T(at), ...o }, fx.opt)
let listAt = (now) => atTime(typeof now === 'number' ? now : T(now), () => listClaudeCredits(fx.opt))
let oneAt = async (now) => (await listAt(now))[0]
//briefAt, 推算之要項[剩餘, 下次重置, 已用完, 查不到金額之筆數]
let briefAt = async (now) => {
    let c = await oneAt(now)
    return [c.remaining, c.resetAt, c.empty, c.unknown]
}


describe('unit-claudeCredit', function() {
    this.timeout(60000)

    beforeEach(function() {
        fx = createFixture('credit')
        fx.putLive('a')
        fx.putSlot('a')
        fx.putSlot('b')
        fx.putSlot('c')
    })

    afterEach(function() {
        restore()
        mock.timers.reset()
        fx.cleanup()
    })


    describe('推算', function() {

        it('沒有任何設定者為空陣列, 不建立任何檔', async function() {
            assert.deepEqual(await listClaudeCredits(fx.opt), [])
            assert.deepEqual(made(), [])
        })

        it('設定後列出: 各欄位、檔案之形狀; 檔內只有帳號名稱、金額、時刻與時區', async function() {
            assert.deepEqual(await set('a'), { email: 'a@x.com', amount: 200, remaining: 150, resetAt: iso('2027-01-20T09:30:00'), seenAt: iso('2026-12-26T10:00:00') })
            assert.deepEqual(await listAt(NOW), [{ email: 'a@x.com', amount: 200, remaining: 150, usedPercent: 25, resetAt: iso('2027-01-20T09:30:00'), seenAt: iso('2026-12-26T10:00:00'), unknown: 0, empty: false, estimated: true }])
            assert.deepEqual(JSON.parse(read(SET)), { 'a@x.com': { amount: 200, remaining: 150, resetAt: iso('2027-01-20T09:30:00'), timeZone: 'Asia/Taipei', seenAt: iso('2026-12-26T10:00:00') } })
            assert.deepEqual(made(), [SET]) //鎖已釋放, 沒有花費者不建花費檔
        })

        it('剩餘 = 看到之餘額 - 其後之花費: 看到之前者與別的帳號者不計, 恰於看到之時刻者計入', async function() {
            await set('a')
            await set('b', { remaining: 20 })
            await add('a', '2026-12-26T09:59:59.999', 99)
            await add('a', '2026-12-26T10:00:00', 0.1)
            await add('a', '2026-12-26T12:00:00', 0.2)
            await add('b', '2026-12-26T12:00:00', 5)
            assert.deepEqual((await listAt(NOW)).map((c) => [c.email, c.remaining, c.usedPercent]), [['a@x.com', 149.7, 25.15], ['b@x.com', 15, 92.5]])
            assert.deepEqual(read(LOG).split('\n').map((s) => (s === '' ? '' : JSON.parse(s))), [
                { email: 'a@x.com', at: iso('2026-12-26T09:59:59.999'), usd: 99 },
                { email: 'a@x.com', at: iso('2026-12-26T10:00:00'), usd: 0.1 },
                { email: 'a@x.com', at: iso('2026-12-26T12:00:00'), usd: 0.2 },
                { email: 'b@x.com', at: iso('2026-12-26T12:00:00'), usd: 5 },
                '',
            ])
        })

        it('重置時刻一到回到全額, 只計該次重置後之花費, 下次重置按月推算: 前一毫秒、恰為重置、跨多個月', async function() {
            await set('a')
            await add('a', '2027-01-20T09:29:59.999', 40)
            await add('a', '2027-01-20T09:30:00', 3)
            await add('a', '2027-02-10T00:00:00', 7)
            await add('a', '2027-02-20T09:30:00', 1)
            let R = [1, 2, 3, 6].map((m) => iso(`2027-0${m}-20T09:30:00`))
            assert.deepEqual(await briefAt(T('2027-01-20T09:30:00') - 1), [110, R[0], false, 0])
            assert.deepEqual(await briefAt('2027-01-20T09:30:00'), [190, R[1], false, 0]) //已記於該期者一律計入, 不看其時刻是否晚於現在
            assert.deepEqual(await briefAt(T('2027-02-20T09:30:00') - 1), [190, R[1], false, 0])
            assert.deepEqual(await briefAt('2027-02-20T09:30:00'), [199, R[2], false, 0])
            assert.deepEqual(await briefAt('2027-06-01T00:00:00'), [200, R[3], false, 0])
            assert.equal((await oneAt('2027-06-01T00:00:00')).seenAt, iso('2026-12-26T10:00:00'))
            assert.equal(JSON.parse(read(SET))['a@x.com'].resetAt, R[0]) //只推算, 不改寫設定
        })

        it('每月同日同時; 該月沒有這一天者取月底, 下個月回到原日; 閏年之2月取29日', async function() {
            await set('a', { resetAt: '2027-01-31T10:00:00+08:00' })
            let resetAfter = async (s) => (await oneAt(s)).resetAt
            assert.equal(await resetAfter('2027-01-31T10:00:00'), iso('2027-02-28T10:00:00'))
            assert.equal(await resetAfter('2027-02-28T10:00:00'), iso('2027-03-31T10:00:00'))
            assert.equal(await resetAfter('2027-03-31T10:00:00'), iso('2027-04-30T10:00:00'))
            assert.equal(await resetAfter('2027-12-31T10:00:00'), iso('2028-01-31T10:00:00'))
            assert.equal(await resetAfter('2028-01-31T10:00:00'), iso('2028-02-29T10:00:00'))
        })

        it('以所示當地時刻之日為準, 不是UTC之日: 當地1日凌晨而UTC為前一日者', async function() {
            await set('a', { resetAt: '2027-03-01T00:30:00+08:00' })
            assert.equal((await oneAt('2027-03-01T00:30:00')).resetAt, iso('2027-04-01T00:30:00'))
            await set('a', { resetAt: '2027-01-31T20:00:00-05:00', timeZone: 'America/New_York' })
            assert.equal((await oneAt(Date.parse('2027-02-01T01:00:00Z'))).resetAt, '2027-03-01T01:00:00.000Z') //2月28日20:00, UTC為3月1日
        })

        it('含夏令時間之時區: 當地時刻不變; 該時刻恰被跳過者往後推移, 出現兩次者取較早, 再下個月回到原時刻', async function() {
            let ny = (s) => set('a', { resetAt: s, timeZone: 'America/New_York' })
            let next = async (s) => (await oneAt(Date.parse(s))).resetAt
            await ny('2027-02-20T09:30:00-05:00')
            assert.equal(await next('2027-02-20T14:30:00Z'), '2027-03-20T13:30:00.000Z') //3月14日起為-04:00
            assert.equal(await next('2027-03-20T13:30:00Z'), '2027-04-20T13:30:00.000Z')
            assert.equal(await next('2027-10-20T13:30:00Z'), '2027-11-20T14:30:00.000Z') //11月7日起回到-05:00
            await ny('2027-02-14T02:30:00-05:00')
            assert.equal(await next('2027-02-14T07:30:00Z'), '2027-03-14T07:30:00.000Z') //當日02:30不存在, 為03:30-04:00
            assert.equal(await next('2027-03-14T07:30:00Z'), '2027-04-14T06:30:00.000Z')
            await ny('2027-10-07T01:30:00-04:00')
            assert.equal(await next('2027-10-07T05:30:00Z'), '2027-11-07T05:30:00.000Z') //當日01:30有兩次, 取-04:00者
            assert.equal(await next('2027-11-07T05:30:00Z'), '2027-12-07T06:30:00.000Z')
        })

        it('官方回餘額不足後為0, 其後另有花費亦同, 直到下一次重置', async function() {
            await set('a')
            await add('a', '2026-12-26T12:00:00', 1)
            await add('a', '2026-12-26T13:00:00', 0, { empty: true })
            await add('a', '2026-12-26T14:00:00', 2)
            let c = await oneAt(NOW)
            assert.deepEqual([c.remaining, c.usedPercent, c.empty], [0, 100, true])
            assert.deepEqual(await briefAt(T('2027-01-20T09:30:00') - 1), [0, iso('2027-01-20T09:30:00'), true, 0])
            assert.deepEqual(await briefAt('2027-01-20T09:30:00'), [200, iso('2027-02-20T09:30:00'), false, 0])
            assert.deepEqual(JSON.parse(read(LOG).split('\n')[1]), { email: 'a@x.com', at: iso('2026-12-26T13:00:00'), usd: 0, empty: true })
        })

        it('花費超過者為0而不為負, 不算官方已回餘額不足; 查不到金額者只計次數, 只計本期', async function() {
            await set('a')
            await add('a', '2026-12-25T00:00:00', null)
            await add('a', '2026-12-26T12:00:00', null)
            await add('a', '2026-12-26T12:00:00', null)
            assert.deepEqual((await briefAt(NOW)), [150, iso('2027-01-20T09:30:00'), false, 2])
            await add('a', '2026-12-26T12:00:00', 150.01)
            assert.deepEqual((await briefAt(NOW)), [0, iso('2027-01-20T09:30:00'), false, 2])
            assert.deepEqual((await briefAt('2027-01-20T09:30:00')), [200, iso('2027-02-20T09:30:00'), false, 0])
        })

        it('重新設定以新的看到時刻為起點: 先前之花費與餘額不足皆不再計; 其他帳號之設定不變', async function() {
            await set('b', { remaining: 20 })
            await set('a')
            await add('a', '2026-12-26T12:00:00', 30)
            await add('a', '2026-12-26T13:00:00', null, { empty: true })
            await set('a', { amount: 100, remaining: 80.5, seenAt: '2026-12-26T14:00:00+08:00' })
            await add('a', '2026-12-26T15:00:00', 0.5)
            let rows = await listAt(NOW)
            assert.deepEqual(rows.map((c) => [c.email, c.amount, c.remaining, c.empty, c.unknown]), [['b@x.com', 200, 20, false, 0], ['a@x.com', 100, 80, false, 0]])
        })

        it('看到之時刻與花費之時刻未給者為現在; 毫秒與帶毫秒之字串皆可; 字串型數字以數值存入', async function() {
            let r = await atTime(NOW, () => setClaudeCredit('a@x.com', { amount: '200', remaining: '120.75', resetAt: T('2027-01-20T09:30:00') }, fx.opt))
            assert.deepEqual([r.amount, r.remaining, r.seenAt, r.resetAt], [200, 120.75, iso(NOW), iso('2027-01-20T09:30:00')])
            let u = await atTime(NOW + 5, () => addClaudeCreditUsage('a@x.com', { usd: '1.5' }, fx.opt))
            assert.deepEqual(u, { email: 'a@x.com', at: iso(NOW + 5), usd: 1.5, empty: false })
            await addClaudeCreditUsage('a@x.com', { usd: 0.49, at: '2026-12-27T00:00:00.006+08:00' }, fx.opt)
            assert.equal((await oneAt(NOW + 10)).remaining, 118.76)
            assert.equal(JSON.parse(read(SET))['a@x.com'].timeZone, new Intl.DateTimeFormat().resolvedOptions().timeZone)
        })

        it('移除設定: 該帳號不再列出, 其餘不變; 沒有設定者不寫檔並回報未移除', async function() {
            await set('a')
            await set('b')
            assert.deepEqual(await removeClaudeCredit('a@x.com', fx.opt), { email: 'a@x.com', removed: true })
            assert.deepEqual((await listAt(NOW)).map((c) => c.email), ['b@x.com'])
            let text = read(SET)
            assert.deepEqual(await removeClaudeCredit('a@x.com', fx.opt), { email: 'a@x.com', removed: false })
            assert.equal(read(SET), text)
            fs.rmSync(fpOf(SET))
            assert.deepEqual(await removeClaudeCredit('a@x.com', fx.opt), { email: 'a@x.com', removed: false })
            assert.deepEqual(made(), [])
        })

    })


    describe('帳號', function() {

        let calls = {
            set: (email) => setClaudeCredit(email, { ...C, seenAt: undefined, resetAt: Date.now() + 86400000 }, fx.opt),
            add: (email) => addClaudeCreditUsage(email, { usd: 1 }, fx.opt),
            remove: (email) => removeClaudeCredit(email, fx.opt),
        }

        for (let [name, fn] of Object.entries(calls)) {
            it(`${name}: 不是本機已知之帳號者拒絕並列出已知之名稱, 不寫任何檔`, async function() {
                fx.putLive('d') //使用中而沒有槽位者亦為已知
                await assert.rejects(fn('z@x.com'), (err) => {
                    assert.deepEqual([err.code, err.known], ['ACCOUNT_NOT_FOUND', ['a@x.com', 'b@x.com', 'c@x.com', 'd@x.com']])
                    assert.equal(err.message, 'account not found: must be an account with a slot or the one in use (a@x.com, b@x.com, c@x.com, d@x.com)')
                    return true
                })
                assert.deepEqual(made(), [])
            })
        }

        it('本機沒有任何帳號者拒絕; 槽位根目錄不存在者不為此建立', async function() {
            fs.rmSync(fx.opt.slotsRoot, { recursive: true })
            fs.rmSync(fx.opt.globalConfigPath)
            await assert.rejects(calls.set('a@x.com'), { code: 'ACCOUNT_NOT_FOUND', message: 'account not found: no account is stored or in use on this computer' })
            assert.equal(fs.existsSync(fx.opt.slotsRoot), false)
            assert.deepEqual(await listClaudeCredits(fx.opt), [])
        })

        it('不分大小寫, 去頭尾空白; 使用中而沒有槽位(含沒有槽位根目錄)者可設定', async function() {
            for (let [name, fn] of Object.entries(calls)) {
                assert.equal((await fn(' A@X.com ')).email, 'a@x.com', name)
            }
            fs.rmSync(fx.opt.slotsRoot, { recursive: true })
            assert.deepEqual(await calls.remove('a@x.com'), { email: 'a@x.com', removed: false })
            assert.equal(fs.existsSync(fx.opt.slotsRoot), false) //沒有可移除者不建立槽位根目錄
            assert.equal((await calls.set('a@x.com')).email, 'a@x.com')
            assert.equal((await calls.add('a@x.com')).email, 'a@x.com')
            assert.equal((await listClaudeCredits(fx.opt))[0].remaining, 149)
        })

        it('帳號之email其後改過者: 以其名稱(槽位夾名)或現在之email指定皆為同一筆, 一律記於名稱之下', async function() {
            let renamed = { emailAddress: 'new@x.com', accountUuid: 'uuid-b' }
            await calls.set('b@x.com')
            fs.writeFileSync(path.join(fx.opt.slotsRoot, 'b@x.com', '.claude.json'), JSON.stringify({ oauthAccount: renamed }))
            assert.equal((await calls.add('new@x.com')).email, 'b@x.com')
            assert.equal((await calls.set('new@x.com')).email, 'b@x.com')
            assert.equal((await calls.add('b@x.com')).email, 'b@x.com')
            assert.deepEqual((await listClaudeCredits(fx.opt)).map((c) => [c.email, c.remaining]), [['b@x.com', 149]])
            assert.deepEqual(await calls.remove('new@x.com'), { email: 'b@x.com', removed: true })
        })

        it('槽位移除後設定留著: 照樣列出、可記花費、可移除; 要重新設定須先有槽位', async function() {
            await calls.set('b@x.com')
            fs.rmSync(path.join(fx.opt.slotsRoot, 'b@x.com'), { recursive: true })
            assert.equal((await calls.add('b@x.com')).email, 'b@x.com')
            assert.deepEqual((await listClaudeCredits(fx.opt)).map((c) => [c.email, c.remaining]), [['b@x.com', 149]])
            await assert.rejects(calls.set('b@x.com'), { code: 'ACCOUNT_NOT_FOUND' })
            assert.deepEqual(await calls.remove('b@x.com'), { email: 'b@x.com', removed: true })
            await assert.rejects(calls.add('b@x.com'), { code: 'ACCOUNT_NOT_FOUND' })
        })

        it('兩檔與其鎖不當成槽位: 帳號清單、切換候選不受影響', async function() {
            await calls.set('a@x.com')
            await calls.add('a@x.com')
            fs.mkdirSync(fpOf('_credit.lock'))
            assert.deepEqual((await listClaude(fx.opt)).map((r) => r.email), ['a@x.com', 'b@x.com', 'c@x.com'])
        })

        it('尚未設定之帳號先記花費: 不列出; 其後設定而看到之時刻較早者計入', async function() {
            await add('a', '2026-12-26T12:00:00', 10)
            assert.deepEqual(await listAt(NOW), [])
            await set('a')
            assert.equal((await oneAt(NOW)).remaining, 140)
        })

    })


    describe('參數', function() {

        let getterErr = (key, o) => Object.defineProperty({ ...o }, key, {
            enumerable: true,
            get: () => {
                throw new Error('SENTINEL')
            },
        })
        let MOMENT = 'a time with its offset like 2027-01-20T09:30:00+08:00, or milliseconds'
        let badNums = [-1, NaN, Infinity, 'x', '', '0x10', true, [], {}, 5n]
        let badTimes = ['', 'x', '2027-01-20', '2027-01-20 09:30', '2027-01-20T09:30:00', '2027-02-30T09:30:00+08:00', '2027-01-20T09:30:00+25:00', NaN, Infinity, 1800000000000.5, 8.64e15 + 2, -8.64e15, '1800000000000', true, [], new Date()]

        //rejectsAll, 逐一以無效值呼叫, 皆以該訊息拒絕, 訊息不帶輸入值, 不寫任何檔
        async function rejectsAll(call, cases) {
            for (let [args, message] of cases) {
                await assert.rejects(async () => call(...args), (err) => {
                    assert.equal(err.message, message)
                    return true
                })
            }
            assert.deepEqual(made(), [])
        }

        it('email無效者拒絕(三個函數)', async function() {
            let message = 'invalid email: must be an email address'
            for (let v of [undefined, null, '', 'x', 5, 'a@b@c', '../a@x.com', ['a@x.com']]) {
                await rejectsAll(setClaudeCredit, [[[v, C, fx.opt], message]])
                await rejectsAll(addClaudeCreditUsage, [[[v, { usd: 1 }, fx.opt], message]])
                await rejectsAll(removeClaudeCredit, [[[v, fx.opt], message]])
            }
        })

        it('設定之各鍵未給、無效、讀取拋錯者拒絕', async function() {
            let AMOUNT = 'invalid credit.amount: must be a positive number'
            let REMAINING = 'invalid credit.remaining: must be a number from 0 to credit.amount'
            let c = (o) => ['a@x.com', { ...C, ...o }, fx.opt]
            await rejectsAll(setClaudeCredit, [
                ...[undefined, null, {}].map((v) => [['a@x.com', v, fx.opt], AMOUNT]),
                ...[[], 'x', 5, new Map(), () => {}].map((v) => [['a@x.com', v, fx.opt], 'invalid credit: must be a readable object']),
                ...[undefined, null, 0, ...badNums].map((v) => [c({ amount: v }), AMOUNT]),
                ...[undefined, null, 200.01, '201', ...badNums].map((v) => [c({ remaining: v }), REMAINING]),
                ...[undefined, null, ...badTimes].map((v) => [c({ resetAt: v }), `invalid credit.resetAt: must be ${MOMENT}`]),
                ...badTimes.map((v) => [c({ seenAt: v }), `invalid credit.seenAt: must be ${MOMENT}`]),
                ...['', 'No/Such', 8, true, []].map((v) => [c({ timeZone: v }), 'invalid credit.timeZone: must be an IANA time zone name like Asia/Taipei']),
                ...[C.seenAt, '2026-12-26T09:59:59+08:00', 0].map((v) => [c({ resetAt: v }), 'invalid credit.resetAt: must be later than credit.seenAt']),
                [c({ seenAt: Date.now() + 3600000, resetAt: Date.now() + 7200000 }), 'invalid credit.seenAt: must be now or earlier'],
                [['a@x.com', getterErr('amount', C), fx.opt], AMOUNT],
                [['a@x.com', getterErr('seenAt', C), fx.opt], `invalid credit.seenAt: must be ${MOMENT}`],
            ])
        })

        it('設定之界值: 剩餘可為0與總額; 重置只晚一毫秒亦可', async function() {
            for (let o of [{ remaining: 0 }, { remaining: 200 }, { amount: 0.01, remaining: 0 }, { resetAt: Date.parse(C.seenAt) + 1 }]) {
                await set('a', o)
            }
            assert.deepEqual([(await oneAt(Date.parse(C.seenAt))).resetAt], [iso(Date.parse(C.seenAt) + 1)])
        })

        it('花費之各鍵無效、讀取拋錯, 或金額未給者拒絕; null與0有效', async function() {
            let USD = 'invalid usage.usd: must be a non-negative number or null'
            let u = (o) => ['a@x.com', { usd: 1, ...o }, fx.opt]
            await rejectsAll(addClaudeCreditUsage, [
                ...[undefined, null, {}].map((v) => [['a@x.com', v, fx.opt], USD]),
                ...[[], 'x', 5].map((v) => [['a@x.com', v, fx.opt], 'invalid usage: must be a readable object']),
                ...[undefined, ...badNums].map((v) => [u({ usd: v }), USD]),
                ...badTimes.map((v) => [u({ at: v }), `invalid usage.at: must be ${MOMENT}`]),
                ...['yes', 'true', 1, 0, [], {}].map((v) => [u({ empty: v }), 'invalid usage.empty: must be a boolean']),
                [['a@x.com', getterErr('usd', {}), fx.opt], USD],
                [['a@x.com', getterErr('empty', { usd: 1 }), fx.opt], 'invalid usage.empty: must be a boolean'],
            ])
            assert.equal((await addClaudeCreditUsage(...u({ usd: null, at: null, empty: null }))).usd, null)
            assert.equal((await addClaudeCreditUsage(...u({ usd: 0 }))).usd, 0)
        })

        it('設定物件給了而無效者拒絕(四個函數)', async function() {
            for (let [opt, message] of [[[], 'invalid opt: must be a readable object'], [{ ...fx.opt, slotsRoot: '' }, 'invalid opt.slotsRoot: must be a non-empty string']]) {
                await rejectsAll(setClaudeCredit, [[['a@x.com', C, opt], message]])
                await rejectsAll(addClaudeCreditUsage, [[['a@x.com', { usd: 1 }, opt], message]])
                await rejectsAll(removeClaudeCredit, [[['a@x.com', opt], message]])
                await rejectsAll(listClaudeCredits, [[[opt], message]])
            }
        })

        it('不改寫呼叫端之物件', async function() {
            let credit = Object.freeze({ ...C })
            let usage = Object.freeze({ usd: 1 })
            await setClaudeCredit('a@x.com', credit, Object.freeze({ ...fx.opt }))
            await addClaudeCreditUsage('a@x.com', usage, Object.freeze({ ...fx.opt }))
        })

    })


    describe('檔案之狀態', function() {

        let good = { amount: 200, remaining: 150, resetAt: '2027-01-20T01:30:00.000Z', timeZone: 'Asia/Taipei', seenAt: '2026-12-26T02:00:00.000Z' }
        let quota = () => ({ ...fx.opt, withQuota: true, funGetQuota: async (email) => ({ ok: true, email, windows: [win(1)] }) })
        let creditsOf = async () => (await atTime(NOW, () => listClaude(quota()))).map((r) => r.apiCredit)

        //設定檔之各種毀損: [說明, 內容]
        let badSets = [
            ['空檔', ''],
            ['寫到一半', '{ "a@x.com": { "amount": 200, "rem'],
            ...[null, [], 'x', 5].map((v) => [`內容為${JSON.stringify(v)}`, JSON.stringify(v)]),
            ...[null, [], 'x', {}].map((v) => [`某帳號為${JSON.stringify(v)}`, JSON.stringify({ 'a@x.com': good, 'b@x.com': v })]),
            ...['A@x.com', 'x', '__proto__'].map((k) => [`鍵為${k}`, `{ ${JSON.stringify(k)}: ${JSON.stringify(good)} }`]),
            ...Object.keys(good).map((k) => [`缺${k}`, JSON.stringify({ 'a@x.com': { ...good, [k]: undefined } })]),
            ...[['amount', 0], ['remaining', 201], ['remaining', -1], ['resetAt', 'x'], ['seenAt', null], ['resetAt', good.seenAt], ['timeZone', 'No/Such']].map(([k, v]) => [`${k}為${v}`, JSON.stringify({ 'a@x.com': { ...good, [k]: v } })]),
        ]

        it('設定檔不是合法JSON或形狀不合: 列出、設定、移除皆拒絕而不覆寫; 帳號清單照常, 各列為error; 花費照樣記入', async function() {
            let error = 'can not parse _credit.json'
            for (let [label, text] of badSets) {
                write(SET, text)
                await assert.rejects(listAt(NOW), { message: error }, label)
                await assert.rejects(set('a'), { message: error }, label)
                await assert.rejects(removeClaudeCredit('a@x.com', fx.opt), { message: error }, label)
                assert.equal(read(SET), text, label)
                assert.deepEqual(await creditsOf(), [{ error }, { error }, { error }], label)
            }
            await add('a', '2026-12-26T12:00:00', 1)
            assert.deepEqual(made(), [SET, LOG])
        })

        it('槽位已移除而設定檔讀不到或內容不合: 記花費者以該檔之錯誤拒絕, 不報成帳號不明, 不寫花費', async function() {
            await set('b')
            fs.rmSync(path.join(fx.opt.slotsRoot, 'b@x.com'), { recursive: true, force: true })
            write(SET, '{')
            await assert.rejects(addClaudeCreditUsage('b@x.com', { usd: 1 }, fx.opt), { message: 'can not parse _credit.json', file: '_credit.json' })
            assert.deepEqual(made(), [SET])
        })

        it('設定檔讀不到(該處為資料夾): 同上', async function() {
            let error = 'can not read _credit.json (code EISDIR)'
            fs.mkdirSync(fpOf(SET))
            await assert.rejects(listAt(NOW), { message: error })
            await assert.rejects(set('a'), { message: error })
            await assert.rejects(removeClaudeCredit('a@x.com', fx.opt), { message: error })
            assert.deepEqual(await creditsOf(), [{ error }, { error }, { error }])
        })

        //花費檔第2列之各種毀損: [說明, 該列]
        let row = { email: 'b@x.com', at: '2026-12-26T04:00:00.000Z', usd: 1 }
        let badRows = [
            ['寫到一半', '{"email":"a@x.com","at":"2026-12'],
            ...[null, [], 'x', 5].map((v) => [`內容為${JSON.stringify(v)}`, JSON.stringify(v)]),
            ...Object.keys(row).map((k) => [`缺${k}`, JSON.stringify({ ...row, [k]: undefined })]),
            ...[['email', 'B@x.com'], ['email', 'x'], ['at', 'x'], ['at', null], ['usd', -1], ['usd', 'x'], ['empty', 'yes']].map(([k, v]) => [`${k}為${v}`, JSON.stringify({ ...row, [k]: v })]),
        ]

        it('花費檔有一列毀損: 列出者拒絕並指出列號, 不當成沒有花費; 帳號清單照常, 已設定者為error而未設定者為null; 設定與記花費照常且不改寫既有之列', async function() {
            let error = 'can not parse _credit.jsonl (line 2)'
            for (let [label, text] of badRows) {
                let head = `${JSON.stringify({ ...row, usd: 2 })}\n${text}\n`
                write(LOG, head)
                await set('a')
                await assert.rejects(listAt(NOW), { message: error }, label)
                assert.deepEqual(await creditsOf(), [{ error }, null, null], label)
                await add('a', '2026-12-26T12:00:00', 1)
                assert.equal(read(LOG), `${head}{"email":"a@x.com","at":"2026-12-26T04:00:00.000Z","usd":1}\n`, label)
            }
        })

        it('花費檔讀不到(該處為資料夾): 列出者拒絕, 記花費者拒絕, 訊息不帶路徑', async function() {
            let error = 'can not read _credit.jsonl (code EISDIR)'
            await set('a')
            fs.mkdirSync(fpOf(LOG))
            await assert.rejects(listAt(NOW), { message: error })
            assert.deepEqual(await creditsOf(), [{ error }, null, null])
            await assert.rejects(add('a', '2026-12-26T12:00:00', 1), (err) => /^can not write _credit\.jsonl(?: \(code [A-Z]+\))?$/.test(err.message))
        })

        it('沒有任何設定者不讀花費檔: 毀損亦為空陣列與null', async function() {
            write(LOG, 'x')
            assert.deepEqual(await listAt(NOW), [])
            assert.deepEqual(await creditsOf(), [null, null, null])
        })

        it('空白列、檔首之BOM、最末列沒有換行者皆可讀; 其後附加之列另起一列', async function() {
            await set('a')
            let a = JSON.stringify({ ...row, email: 'a@x.com' })
            write(LOG, `\u{FEFF}${a}\r\n\n  \n${a}`)
            assert.equal((await oneAt(NOW)).remaining, 148)
            await add('a', '2026-12-26T12:00:00', 3)
            assert.equal((await oneAt(NOW)).remaining, 145)
        })

        it('讀到他行程附加到一半之列者稍候再讀, 不報毀損', async function() {
            await set('a')
            await add('a', '2026-12-26T12:00:00', 1)
            let n = 0
            let real = stub(fs, 'readFileSync', (fp, ...o) => {
                let text = real(fp, ...o)
                return path.basename(String(fp)) === LOG && ++n <= 2 ? text.slice(0, -10) : text
            })
            assert.deepEqual([(await oneAt(NOW)).remaining, n], [149, 3])
        })

        it('花費檔暫時被占用者重試後記入恰一次; 一直寫不進者拒絕並帶code, 訊息不帶路徑', async function() {
            let n = 0
            let fails = 2
            let real = stub(fs, 'openSync', (fp, ...o) => {
                if (path.basename(String(fp)) === LOG && ++n <= fails) {
                    throw sysErr('EBUSY')
                }
                return real(fp, ...o)
            })
            await add('a', '2026-12-26T12:00:00', 1)
            assert.deepEqual([n, read(LOG).trim().split('\n').length], [3, 1])
            fails = Infinity
            await assert.rejects(add('a', '2026-12-26T12:00:00', 1), { code: 'EBUSY', message: 'can not write _credit.jsonl (code EBUSY)' })
            assert.deepEqual(made(), [LOG]) //鎖已釋放
        })

        it('設定檔寫不進者拒絕, 原有之設定不變', async function() {
            await set('a')
            let text = read(SET)
            let real = stub(fs, 'renameSync', (x, y) => {
                if (path.basename(String(y)) === SET) {
                    throw sysErr('ENOSPC')
                }
                return real(x, y)
            })
            await assert.rejects(set('b'), { code: 'ENOSPC' })
            assert.equal(read(SET), text)
        })

    })


    describe('並行', function() {

        //runKids, 同時起數個行程, 各執行同一段程式(a為[opt, 第幾個]); 任一離開碼非0即拋錯
        let runKids = (count, code) => Promise.all(Array.from({ length: count }, (x, i) => new Promise((resolve, reject) => {
            let src = `import WManageAi from ${JSON.stringify(new URL('../src/WManageAi.mjs', import.meta.url).href)}\nlet a = JSON.parse(process.argv[1])\n${code}`
            let cp = spawn(process.execPath, ['--input-type=module', '-e', src, JSON.stringify([fx.opt, i])], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
            let err = ''
            cp.stderr.on('data', (s) => {
                err += s
            })
            cp.on('close', (c) => (c === 0 ? resolve() : reject(new Error(err))))
        })))

        it('多個行程同時記花費: 一筆不少, 各列完整', async function() {
            await set('a')
            await runKids(5, `for (let i = 0; i < 8; i++) { await WManageAi.addClaudeCreditUsage('a@x.com', { usd: a[1] + 1 + i / 100, at: '2026-12-26T12:00:00+08:00' }, a[0]) }`)
            let got = read(LOG).trim().split('\n').map((s) => JSON.parse(s).usd).sort((x, y) => x - y)
            assert.deepEqual(got, [1, 2, 3, 4, 5].flatMap((k) => Array.from({ length: 8 }, (x, i) => k + i / 100)))
            assert.deepEqual(made(), [SET, LOG])
        })

        it('同時設定不同帳號: 皆存下', async function() {
            let names = ['a', 'b', 'c']
            await runKids(3, `await WManageAi.setClaudeCredit(['a@x.com', 'b@x.com', 'c@x.com'][a[1]], ${JSON.stringify(C)}, a[0])`)
            assert.deepEqual((await listAt(NOW)).map((c) => c.email).sort(), names.map((n) => `${n}@x.com`))
        })

        it('他方結束前留下之鎖: 判為殘留後接手, 花費照樣記入', async function() {
            let dir = fpOf('_credit.lock')
            fs.mkdirSync(dir)
            let old = new Date(Date.now() - 9500) //再約0.5秒即逾殘留判定之10秒
            fs.utimesSync(dir, old, old)
            await add('a', '2026-12-26T12:00:00', 1)
            assert.deepEqual(made(), [LOG])
        })

    })


    describe('listClaude之apiCredit', function() {

        it('withQuota為true時每列皆有, 未設定者為null, 不論該帳號之額度查得到與否; 未給withQuota者沒有此欄', async function() {
            fx.putSlot('b', { expiresAt: Date.now() - 1000 })
            fx.putSlot('d', { refreshToken: '' })
            fx.putSlot('e')
            fx.putSlot('f')
            write('e@x.com/.claude.json', '{')
            for (let n of ['a', 'b', 'c', 'd']) {
                await set(n)
            }
            await set('e')
            let q = async (email) => (email === 'c@x.com' ? { ok: false, errorType: 'network' } : { ok: true, email, windows: [win(1)] })
            let rows = await listClaude({ ...fx.opt, withQuota: true, funGetQuota: q })
            assert.deepEqual(rows.map((r) => [r.email[0], r.quotaState, r.apiCredit === null ? null : r.apiCredit.remaining]), [['a', 'ok', 150], ['b', 'expired', 150], ['c', 'error', 150], ['d', 'error', 150], ['e', 'error', 150], ['f', 'ok', null]])
            let { email, ...rest } = (await listClaudeCredits(fx.opt))[0]
            assert.deepEqual([email, rows[0].apiCredit], ['a@x.com', rest])
            assert.ok((await listClaude(fx.opt)).every((r) => !('apiCredit' in r)))
        })

    })


    describe('自動切換與維持登入不看贈送額度', function() {

        //bodies, 各種狀態之兩檔: 未設定、已用完、讀不到
        let bodies = {
            '未設定': () => {},
            '已用完': () => {
                let at = new Date(Date.now() - 60000).toISOString()
                let c = { amount: 200, remaining: 0, resetAt: new Date(Date.now() + 86400000).toISOString(), timeZone: 'UTC', seenAt: at }
                write(SET, JSON.stringify(Object.fromEntries(['a', 'b', 'c'].map((n) => [`${n}@x.com`, c]))))
                write(LOG, ['a', 'b', 'c'].map((n) => `${JSON.stringify({ email: `${n}@x.com`, at, usd: 0, empty: true })}\n`).join(''))
            },
            '讀不到': () => {
                write(SET, '{')
                write(LOG, '{')
            },
        }

        //sameForAll, 三種狀態下run之結果須完全相同, 且兩檔不變; 每次皆由相同之起點開始
        async function sameForAll(run) {
            let outs = []
            for (let [label, put] of Object.entries(bodies)) {
                fx.cleanup()
                fx = createFixture('credit')
                fx.putLive('a')
                for (let n of ['a', 'b', 'c']) {
                    fx.putSlot(n)
                }
                put()
                let before = made().map((n) => [n, read(n)])
                outs.push([label, await run()])
                assert.deepEqual(made().map((n) => [n, read(n)]), before, label)
            }
            for (let [label, out] of outs) {
                assert.deepEqual(out, outs[0][1], label)
            }
            return outs[0][1]
        }

        it('rotateClaude: 未達門檻續用、已達門檻切換至下一個、全部用盡, 三種判斷皆相同', async function() {
            let run = (table) => async () => {
                let r = await rotateClaude({ ...fx.opt, switchLog: false, funGetQuota: fx.quota(table) })
                return [r, fx.liveUuid(), fx.calls]
            }
            assert.deepEqual((await sameForAll(run({ a: [win(10)], b: [win(1)], c: [win(1)] })))[0].action, 'keep')
            let [r, uuid] = await sameForAll(run({ a: [win(100)], b: [win(100, { resetAt: '2027-01-01T00:00:00.000Z' })], c: [win(1)] }))
            assert.deepEqual([r.action, r.to, uuid], ['switched', 'c@x.com', 'uuid-c'])
            let full = win(100, { resetAt: '2027-01-01T00:00:00.000Z' })
            assert.equal((await sameForAll(run({ a: [full], b: [full], c: [full] })))[0].action, 'exhausted')
        })

        let watch = null //未自行停止者於afterEach停止, 不留下計時器
        afterEach(async function() {
            await watch?.stop()
            watch = null
        })

        it('startRotateClaude: 切換之結果相同', async function() {
            let results = await sameForAll(async () => {
                let out = []
                let rec = recorder()
                watch = startRotateClaude({ ...fx.opt, switchLog: false, intervalMs: 60000, stopAfterSwitch: true, onTrace: rec.onTrace, onResult: (r) => out.push(r), funGetQuota: fx.quota({ a: [win(100)], b: [win(1)], c: [win(1)] }) })
                let d = await watch.done
                return [out, d.reason, fx.liveUuid()]
            })
            assert.deepEqual([results[0].map((r) => [r.action, r.to]), results[1], results[2]], [[['switched', 'b@x.com']], 'switched', 'uuid-b'])
        })

        it('keepClaude: 各帳號之結果相同', async function() {
            let r = await sameForAll(async () => {
                fs.writeFileSync(path.join(fx.opt.configDir, '.credentials.json'), cred('a2', { accountUuid: profile('a').accountUuid, refreshTokenExpiresAt: JSON.parse(cred('a')).claudeAiOauth.refreshTokenExpiresAt }))
                return keepClaude({ ...fx.opt, switchLog: false, funGetQuota: fx.asker('a') })
            })
            assert.deepEqual([r.action, r.accounts.map((a) => a.email)], ['done', ['a@x.com', 'b@x.com', 'c@x.com']])
        })

    })

})
