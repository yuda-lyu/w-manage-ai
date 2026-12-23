import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import assert from 'assert'
import { getEventPaths, buildEvent, sanitizeLine, writeFileAtomic } from '../src/eventCommon.mjs'
import { writeInbox, markNotified } from '../src/eventInbox.mjs'
import { waitEvent, streamEvent } from '../src/eventWait.mjs'
import { runHook, formatHookSummary } from '../src/eventHook.mjs'
import { eventSend } from '../src/eventSend.mjs'
import { runWaitCli, runStreamCli, runHookConfigCli } from '../src/cliEvent.mjs'
import { getSessionHint } from '../src/claudeSwitchLog.mjs'
import { createEventFixture, getFreePort } from './tools/eventFixture.mjs'
import { createStubs } from './tools/faultFixture.mjs'


//直接呼叫函數時之參數檢測(R13〈參數〉): 分鐘數、排程時刻、meta給了而無效即拒絕(不改用預設), 訊息固定且不含傳入之值; 摘要文字不受控制字元與雙向控制影響

let fx = null
let paths = null
let opt = null
let stubs = null

let mkEv = (n, o = {}) => ({ id: `ev${n}`, target: 'alpha', type: 'test', source: '', time: `2026-12-17T01:00:0${n}.000Z`, content: `內容${n}`, meta: null, ...o })

//isInvalid, 是否為參數無效之固定訊息
let isInvalid = (message) => (err) => {
    assert.strictEqual(err.name, 'EventError')
    assert.strictEqual(err.code, 'EVENT_INVALID')
    assert.strictEqual(err.message, message)
    return true
}

//BAD, 分鐘數之無效值(須大於0者另加0)
let BAD = [-1, 525600.001, NaN, Infinity, -Infinity, '', ' ', 'SENTINEL', '1x', true, false, [], [5], {}, () => 5, 5n]


describe('unit-eventArgs', function() {
    this.timeout(60000)

    beforeEach(async () => {
        fx = createEventFixture('args')
        paths = getEventPaths({ eventRoot: fx.eventRoot })
        opt = { port: await getFreePort(), eventRoot: fx.eventRoot, settleMs: 50 }
        stubs = createStubs()
    })

    afterEach(async () => {
        stubs.restore()
        await fx.cleanup()
    })

    describe('分鐘數', () => {
        let env = { CLAUDE_CODE_SESSION_ATTENDED: '1' }
        let MSG = (name, positive) => `${name}須為${positive ? '大於0' : '不小於0'}且不超過525600之數字(分鐘)`

        it('timeoutMin、remindMin、maxMinutes給了而無效: waitEvent、streamEvent、runHook以固定訊息reject, 不取對象鎖、不連線', async () => {
            let calls = [
                ['timeoutMin', true, (v) => waitEvent({ target: 'alpha', timeoutMin: v }, opt)],
                ['remindMin', false, (v) => waitEvent({ target: 'alpha', remindMin: v }, opt)],
                ['maxMinutes', true, (v) => streamEvent({ target: 'alpha', maxMinutes: v, onEvents: () => {} }, opt)],
                ['remindMin', false, (v) => streamEvent({ target: 'alpha', remindMin: v, onEvents: () => {} }, opt)],
                ['timeoutMin', true, (v) => runHook({ target: 'alpha', timeoutMin: v }, env, opt)],
                ['remindMin', false, (v) => runHook({ target: 'alpha', remindMin: v }, env, opt)],
            ]
            for (let [name, positive, call] of calls) {
                for (let v of [...BAD, ...(positive ? [0, '0'] : [])]) {
                    await assert.rejects(call(v), isInvalid(MSG(name, positive)), `${name} ${String(v)}`)
                }
            }
            assert.strictEqual(fs.existsSync(paths.root), false, '未建立任何檔')
        })

        it('命令列: 分鐘數無效者以離開碼2結束, 訊息首行指出該參數名', async () => {
            let calls = [
                [runWaitCli, '--timeout-min', true],
                [runWaitCli, '--remind-min', false],
                [runStreamCli, '--max-minutes', true],
                [runStreamCli, '--remind-min', false],
                [runHookConfigCli, '--remind-min', false],
            ]
            for (let [run, key, positive] of calls) {
                for (let v of ['-1', '525600.001', 'x', ...(positive ? ['0'] : [])]) {
                    let errs = []
                    let code = await run(['--target', 'alpha', key, v], { opt, out: () => {}, err: (s) => errs.push(s) })
                    assert.strictEqual(code, 2, `${key} ${v}`)
                    assert.strictEqual(errs.join('\n').split('\n')[0], MSG(`${key} `, positive))
                }
            }
        })

        it('有效值: 界線內之數字與數字字串; remindMin可為0', async () => {
            let calls = [
                ...[525600, 0.001, '5', '0.5', 1e-6].map((v) => () => waitEvent({ target: 'alpha', timeoutMin: v, remindMin: v }, opt)),
                () => waitEvent({ target: 'alpha', remindMin: 0 }, opt),
                () => waitEvent({ target: 'alpha', timeoutMin: null, remindMin: null }, opt),
                () => streamEvent({ target: 'alpha', maxMinutes: '525600', remindMin: '0', onEvents: () => {} }, opt),
            ]
            for (let call of calls) {
                assert.strictEqual((await call()).state, 'hub-down')
            }
            assert.strictEqual((await runHook({ target: 'alpha', timeoutMin: '1', remindMin: 0 }, env, opt)).state, 'hub-down')
        })

        it('未給者之預設: 等候30分鐘(hook與runHook為55)、串流29分鐘', async () => {
            await fx.startHub({ port: opt.port })
            let orig = globalThis.setTimeout
            let seen = []
            stubs.stub(globalThis, 'setTimeout', (fn, ms, ...args) => {
                seen.push(ms)
                return orig(fn, ms, ...args)
            })
            let run = async (fun) => {
                seen = []
                let ctrl = new AbortController()
                ctrl.abort()
                await fun(ctrl.signal)
                return seen.filter((ms) => ms > 600000)
            }
            assert.deepStrictEqual(await run((signal) => waitEvent({ target: 'alpha', signal }, opt)), [30 * 60000])
            assert.deepStrictEqual(await run((signal) => waitEvent({ target: 'alpha', signal, hook: true }, opt)), [55 * 60000])
            assert.deepStrictEqual(await run((signal) => streamEvent({ target: 'alpha', signal, onEvents: () => {} }, opt)), [29 * 60000])
            writeInbox(paths, 'alpha', mkEv(1)) //runHook不收signal: 有待通知者即結束
            assert.deepStrictEqual(await run(() => runHook({ target: 'alpha' }, env, opt)), [55 * 60000])
        })

        it('命令列未給者之預設: eventWait為30分鐘(--hook為55)、eventStream為29分鐘', async () => {
            await fx.startHub({ port: opt.port })
            let orig = globalThis.setTimeout
            let seen = []
            stubs.stub(globalThis, 'setTimeout', (fn, ms, ...args) => {
                seen.push(ms)
                return orig(fn, ms, ...args)
            })
            let ctrl = new AbortController()
            ctrl.abort()
            let calls = [
                [runWaitCli, [], 0, 30],
                [runWaitCli, ['--hook', '--attended'], 2, 55],
                [runStreamCli, [], 0, 29],
            ]
            for (let [i, [run, args, code, min]] of calls.entries()) {
                writeInbox(paths, 'alpha', mkEv(i + 1)) //有待通知者即結束
                seen = []
                let r = await run(['--target', 'alpha', ...args], { opt, out: () => {}, err: () => {}, env: {}, stdinText: '', signal: ctrl.signal })
                assert.deepStrictEqual([r, seen.filter((ms) => ms > 600000)], [code, [min * 60000]])
            }
        })

        it('未給者之預設: 提醒間隔30分鐘(恰30分鐘即提醒, 少1毫秒不提醒); 等候、hook與串流皆同', async () => {
            let T = 1800000000000
            writeInbox(paths, 'alpha', mkEv(1))
            let at = async (ms, fun) => {
                markNotified(paths, 'alpha', ['ev1'], T - ms)
                return fun({ ...opt, now: () => T })
            }
            let wait = async (o) => (await waitEvent({ target: 'alpha' }, o)).state
            let hook = async (o) => (await runHook({ target: 'alpha' }, env, o)).state
            assert.deepStrictEqual([await at(1800000 - 1, wait), await at(1800000, wait)], ['hub-down', 'events'])
            assert.deepStrictEqual([await at(1800000 - 1, hook), await at(1800000, hook)], ['hub-down', 'events'])

            await fx.startHub({ port: opt.port })
            let stream = async (o) => {
                let ctrl = new AbortController()
                ctrl.abort()
                let n = 0
                let onEvents = (d) => {
                    n += d.length
                }
                await streamEvent({ target: 'alpha', signal: ctrl.signal, onEvents }, o)
                return n
            }
            assert.deepStrictEqual([await at(1800000 - 1, stream), await at(1800000, stream)], [0, 1])
        })

        it('hook之摘要與不可連紀錄用同一提醒間隔: 未給為30, 數字字串亦可', async () => {
            writeInbox(paths, 'alpha', mkEv(1))
            let r = await runHook({ target: 'alpha' }, env, opt)
            assert.match(r.stderr, /未確認者每 30 分鐘提醒一次/)
            let T = 1800000000000
            fs.mkdirSync(paths.inboxDir('beta'), { recursive: true })
            writeFileAtomic(paths.hubDownFile('beta'), JSON.stringify({ at: T - 60000 }))
            assert.strictEqual((await runHook({ target: 'beta', remindMin: '1.001' }, env, { ...opt, now: () => T })).state, 'hub-down-quiet')
            assert.strictEqual((await runHook({ target: 'beta', remindMin: '1' }, env, { ...opt, now: () => T })).state, 'hub-down')
        })
    })

    describe('排程時刻', () => {
        let MSG = 'at須為ISO 8601時間(如2026-12-17T10:00:00+08:00)、Date或毫秒時間戳'
        let send = (at) => eventSend({ target: 'alpha', type: 't', content: 'x', at }, opt)

        it('不存在之日期、超出範圍或無法解析者以固定訊息拒絕(不順延、不改為立即發布), 於連線前即判定', async () => {
            let bads = [
                '2099-02-30T10:00:00Z', '2099-02-29T10:00:00+08:00', '2099-04-31T00:00', '2099-13-01T00:00:00Z', '2099-00-10T00:00:00Z', '2099-01-00T00:00:00Z',
                '2099-01-01T25:00:00Z', '2099-01-01T10:60:00Z', '2099-01-01', '2099/01/01 10:00', '2099-01-01 10:00:00', 'SENTINEL', '', ' 2099-01-01T00:00:00Z',
                8.64e15 + 1, -8.64e15 - 1, 1e300, NaN, Infinity, new Date(NaN), null, true, {}, [], 5n,
            ]
            for (let at of bads) {
                await assert.rejects(send(at), isInvalid(MSG), String(at))
            }
        })

        it('合法寫法(各種時區寫法、秒與小數選填)、Date與毫秒數: 交中樞排程且到期時刻相符', async () => {
            await fx.startHub({ port: opt.port })
            let ms = Date.UTC(2099, 0, 31, 2, 0, 0)
            let local = new Date(2099, 0, 31, 10, 0, 0).getTime()
            let table = [
                ['2099-01-31T10:00:00+08:00', ms],
                ['2099-01-31T10:00:00+0800', ms],
                ['2099-01-31T02:00:00Z', ms],
                ['2099-01-31T02:00Z', ms],
                ['2099-01-31T02:00:00.123Z', ms + 123],
                ['2099-01-31T10:00:00', local],
                ['2099-01-31T10:00', local],
                ['2096-02-29T02:00:00Z', Date.UTC(2096, 1, 29, 2)],
                ['2099-01-30T24:00:00Z', Date.UTC(2099, 0, 31)],
                [new Date(ms), ms],
                [ms, ms],
                [8.64e15, 8.64e15],
            ]
            for (let [at, dueAt] of table) {
                let r = await send(at)
                assert.deepStrictEqual([r.timed, r.dueAt], [true, dueAt], String(at))
            }
        })

        it('afterMin: 大於0且不超過525600之數字與數字字串; 其餘以固定訊息拒絕', async () => {
            let sendAfter = (afterMin) => eventSend({ target: 'alpha', type: 't', content: 'x', afterMin }, { ...opt, now: () => 1000 })
            for (let v of [...BAD, 0, '0', null]) {
                await assert.rejects(sendAfter(v), isInvalid('afterMin須為大於0且不超過525600(一年)之數字(分鐘)'), String(v))
            }
            await fx.startHub({ port: opt.port })
            let far = Date.now()
            for (let v of ['525600', 1, 0.5]) {
                let r = await eventSend({ target: 'alpha', type: 't', content: 'x', afterMin: v }, { ...opt, now: () => far })
                assert.strictEqual(r.dueAt, far + Number(v) * 60000, String(v))
            }
        })
    })

    describe('meta與摘要文字', () => {
        it('meta須為一般物件: Map、Set、Date、類別實例、陣列與基本型別拒絕(序列化後資料會遺失或變形)', () => {
            class A {
                constructor() {
                    this.a = 1
                }
            }
            for (let meta of [new Map([['a', 1]]), new Set([1]), new Date(0), new A(), [1], 'x', 5, true, () => 1]) {
                assert.throws(() => buildEvent({ target: 'alpha', type: 't', content: 'x', meta }), isInvalid('meta須為一般物件'))
            }
            assert.deepStrictEqual(buildEvent({ target: 'alpha', type: 't', content: 'x', meta: { a: { b: [1] } } }).meta, { a: { b: [1] } })
            assert.deepStrictEqual(buildEvent({ target: 'alpha', type: 't', content: 'x', meta: Object.assign(Object.create(null), { a: 1 }) }).meta, { a: 1 })
        })

        it('sanitizeLine: 換行等控制字元換成空白; 雙向控制、零寬與行段分隔換成?; 截斷以字元為單位, 不切開代理對', () => {
            assert.strictEqual(sanitizeLine('a\r\n\tb\u001b[31mc\u0085d'), 'a b [31mc d')
            assert.strictEqual(sanitizeLine('x\u{202E}y\u{2066}z\u{200F}w\u{200B}v\u{2028}u'), 'x?y?z?w?v?u')
            assert.strictEqual(sanitizeLine(' 中文 abc '), '中文 abc')
            let long = '\u{1F600}'.repeat(100)
            for (let max of [9, 10, 11, 80]) {
                assert.strictEqual(sanitizeLine(long, max), `${'\u{1F600}'.repeat(max)}...`)
            }
            assert.strictEqual(sanitizeLine('\u{1F600}'.repeat(5), 5), '\u{1F600}'.repeat(5))
        })

        it('hook摘要之type、source、內容皆經同一處置(雙向控制不得顛倒顯示次序)', () => {
            let ev = mkEv(1, { type: 'a\u{202E}b', source: 'c\u{2067}d', content: `e\u{202D}f\n- fake` })
            let lines = formatHookSummary({ target: 'alpha', inboxDir: '/x', events: [{ ev, reminder: false }], remindMin: 30, ackCmd: 'ack' }).split('\n')
            assert.strictEqual(lines.length, 3)
            assert.strictEqual(lines[1], '- ev1 a?b (c?d) e?f - fake')
        })

        it('切換後之提示: 環境變數之值亦經同一處置且不切開代理對', () => {
            let key = 'CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG'
            let s = getSessionHint({ [key]: `x\u{202E}${'\u{1F600}'.repeat(60)}` })
            assert.ok(s.includes('x?\u{1F600}'), s)
            assert.strictEqual(s.isWellFormed(), true)
            assert.strictEqual(/[\u{202E}]/u.test(s), false)
        })
    })

    it('runHookConfigCli: --attended與--handover皆寫入片段之指令, 未給者不出現', async () => {
        let command = async (...flags) => {
            let outs = []
            assert.strictEqual(await runHookConfigCli(['--target', 'alpha', ...flags], { out: (s) => outs.push(s), err: () => {} }), 0)
            return ` ${JSON.parse(outs.join('\n')).hooks.Stop[0].hooks[0].command} `
        }
        let has = (cmd) => ['--attended', '--handover'].filter((f) => cmd.includes(` ${f} `))
        assert.deepStrictEqual(has(await command()), [])
        assert.deepStrictEqual(has(await command('--attended')), ['--attended'])
        assert.deepStrictEqual(has(await command('--handover')), ['--handover'])
        assert.deepStrictEqual(has(await command('--attended', '--handover')), ['--attended', '--handover'])
    })

    it('暫存夾內之夾具路徑不為真實之事件根', () => {
        assert.ok(path.resolve(paths.root).startsWith(path.resolve(fx.root)))
    })
})
