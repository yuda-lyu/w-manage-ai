import './tools/testHome.mjs'
import fs from 'fs'
import net from 'net'
import path from 'path'
import assert from 'assert/strict'
import { getEventListeners } from 'events'
import { registerHooks } from 'module'
import { EventError, getEventPaths } from '../src/eventCommon.mjs'
import { onAborted } from '../src/eventClient.mjs'
import { writeInbox, readNotified, acquireTargetLock } from '../src/eventInbox.mjs'
import { waitEvent, streamEvent } from '../src/eventWait.mjs'
import { createEventFixture, getFreePort, sleep, waitFor } from './tools/eventFixture.mjs'
import { sysErr, createStubs } from './tools/faultFixture.mjs'


//等候與串流之中止(signal)與收尾: 何時中止皆隨即結束而不回hub-down, 釋放對象鎖與連線, 移除監聽; 結束之後不再排程、不再輸出、不再寫通知紀錄; 心跳間隔不長於殘留判定之三分之一
//eventWait之?stub為以替身取代接收端(eventReceiver)者, 供重現接收端停止期間才到達之事件

let STUB = `data:text/javascript,${encodeURIComponent('export let openReceiver = (target, opt) => globalThis.__openReceiverStub(target, opt)')}`

let fx = null
let paths = null
let stubs = null
let opt = null

let MSG_SIGNAL = 'invalid opt.signal: must be an AbortSignal'

//KINDS, 兩種接收方式: run為執行, done為中止時之結果
let KINDS = {
    waitEvent: {
        run: (cfg, o, fun = waitEvent) => fun({ target: 'alpha', timeoutMin: 1, ...cfg }, o),
        done: { state: 'aborted', events: [], hubDown: false, message: '', holder: null },
    },
    streamEvent: {
        run: (cfg, o, fun = streamEvent) => fun({ target: 'alpha', maxMinutes: 1, onEvents: () => {}, ...cfg }, o),
        done: { state: 'ended', message: '', holder: null },
    },
}

let mkEv = (n) => ({ id: `ev${n}`, target: 'alpha', type: 'test', source: `src${n}`, time: `2026-12-17T01:00:0${n}.000Z`, content: `內容${n}`, meta: null })

let isLocked = () => fs.existsSync(paths.lockFile('alpha'))

let listenersOf = (signal) => getEventListeners(signal, 'abort').length

//openHole, 只接受連線而不回應之伺服器(使接收端停在連線期間); conns為現存之連線
let openHole = async () => {
    let conns = new Set()
    let total = 0
    let server = net.createServer((c) => {
        total++
        conns.add(c)
        c.on('error', () => {})
        c.on('close', () => conns.delete(c))
        c.resume()
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    return {
        port: server.address().port,
        conns,
        total: () => total,
        close: () => new Promise((resolve) => {
            conns.forEach((c) => c.destroy())
            server.close(resolve)
        }),
    }
}

let putToken = () => {
    fs.mkdirSync(paths.root, { recursive: true })
    fs.writeFileSync(paths.tokenFile, 'b'.repeat(64))
}


describe('unit-eventAbort', function() {
    this.timeout(60000)

    let hooks = null

    before(function() {
        hooks = registerHooks({
            resolve: (spec, ctx, next) => (spec === './eventReceiver.mjs' && String(ctx.parentURL).endsWith('?stub') ? { url: STUB, shortCircuit: true } : next(spec, ctx)),
        })
    })

    after(function() {
        hooks.deregister()
        delete globalThis.__openReceiverStub
    })

    beforeEach(async function() {
        fx = createEventFixture('abort')
        paths = getEventPaths({ eventRoot: fx.eventRoot })
        stubs = createStubs()
        opt = { port: await getFreePort(), eventRoot: fx.eventRoot, settleMs: 50 }
    })

    afterEach(async function() {
        stubs.restore()
        await fx.cleanup()
    })

    it('signal給了而不是AbortSignal者以固定訊息拒絕(不當成未給), 不取鎖; undefined與null為未給', async function() {
        for (let [name, { run }] of Object.entries(KINDS)) {
            for (let signal of ['SENTINEL', 0, false, {}, new AbortController(), { aborted: false, addEventListener: () => {} }]) {
                await assert.rejects(run({ signal }, opt), { name: 'EventError', code: 'EVENT_INVALID', message: MSG_SIGNAL }, `${name} ${typeof signal}`)
            }
            assert.equal(fs.existsSync(paths.lockRoot), false, name)
            for (let signal of [undefined, null]) {
                assert.equal((await run({ signal }, opt)).state, 'hub-down', `${name} ${signal}`)
            }
            fs.rmSync(paths.lockRoot, { recursive: true })
        }
    })

    it('已中止者即回中止之結果: 不取鎖、不登記擁有者、不連線, 不論中樞是否可連; 其他參數無效者仍先拒絕', async function() {
        let hole = await openHole()
        try {
            putToken()
            for (let [name, { run, done }] of Object.entries(KINDS)) {
                for (let port of [opt.port, hole.port]) {
                    assert.deepEqual(await run({ signal: AbortSignal.abort() }, { ...opt, port }), done, name)
                }
                assert.deepEqual([fs.readdirSync(paths.root), hole.total()], [['token'], 0], name)
                await assert.rejects(run({ signal: AbortSignal.abort(), remindMin: -1 }, opt), { code: 'EVENT_INVALID' }, name)
            }
        }
        finally {
            await hole.close()
        }
    })

    it('連線期間中止: 不待連線時限即回中止之結果(不是hub-down), 連線已關閉、對象鎖已釋放、監聽已移除', async function() {
        let hole = await openHole()
        try {
            putToken()
            let n = 0
            for (let [name, { run, done }] of Object.entries(KINDS)) {
                let ac = new AbortController()
                let t0 = Date.now()
                let pm = run({ signal: ac.signal }, { ...opt, port: hole.port, connectTimeoutMs: 40000 })
                n++
                await waitFor(() => hole.total() === n, 10000, '接收端連上')
                assert.equal(isLocked(), true, name)
                ac.abort()
                assert.deepEqual(await pm, done, name)
                assert.ok(Date.now() - t0 < 20000, `${name}: ${Date.now() - t0}`)
                assert.deepEqual([isLocked(), listenersOf(ac.signal)], [false, 0], name)
                await waitFor(() => hole.conns.size === 0, 5000, '連線已關閉')
            }
        }
        finally {
            await hole.close()
        }
    })

    it('連線期間中止而收件匣有待通知事件: 不回傳事件, 亦不記為已通知; 收件匣一時讀不到者亦不待重試用盡', async function() {
        writeInbox(paths, 'alpha', mkEv(1))
        for (let broken of [false, true]) {
            let ac = new AbortController()
            globalThis.__openReceiverStub = async () => {
                if (broken) {
                    let real = stubs.stub(fs, 'readdirSync', (dir, ...rest) => {
                        if (String(dir) === paths.inboxDir('alpha')) {
                            setImmediate(() => ac.abort())
                            throw sysErr('EBUSY')
                        }
                        return real(dir, ...rest)
                    })
                }
                else {
                    ac.abort()
                }
                throw new EventError('HUB_UNREACHABLE', 'x')
            }
            let { waitEvent: wait } = await import('../src/eventWait.mjs?stub')
            let t0 = Date.now()
            assert.deepEqual(await KINDS.waitEvent.run({ signal: ac.signal }, opt, wait), KINDS.waitEvent.done, String(broken))
            assert.ok(Date.now() - t0 < 2000, String(Date.now() - t0))
            stubs.restore()
            assert.deepEqual([readNotified(paths, 'alpha'), isLocked()], [{}, false], String(broken))
        }
    })

    it('等候交接期間中止: 不待交接時限即回中止之結果(不是busy), 撤回交接請求, 不動持有者之鎖', async function() {
        let lock = acquireTargetLock(paths, 'alpha', { role: 'wait' })
        try {
            for (let [name, { run, done }] of Object.entries(KINDS)) {
                let ac = new AbortController()
                let t0 = Date.now()
                let pm = run({ signal: ac.signal, handover: true }, { ...opt, handoverTimeoutMs: 40000 })
                await waitFor(() => fs.existsSync(paths.handoverFile('alpha')), 10000, '交接請求')
                ac.abort()
                assert.deepEqual(await pm, done, name)
                assert.ok(Date.now() - t0 < 20000, `${name}: ${Date.now() - t0}`)
                assert.deepEqual([fs.existsSync(paths.handoverFile('alpha')), isLocked(), lock.isCompromised(), listenersOf(ac.signal)], [false, true, false, 0], name)
            }
        }
        finally {
            lock.release()
        }
    })

    it('等候交接期間中止而持有者於同時釋放: 取得之鎖隨即釋放, 不登記擁有者、不連線', async function() {
        for (let [name, { run, done }] of Object.entries(KINDS)) {
            let lock = acquireTargetLock(paths, 'alpha', { role: 'wait' })
            let ac = new AbortController()
            let pm = run({ signal: ac.signal, handover: true }, { ...opt, handoverTimeoutMs: 40000 })
            await waitFor(() => fs.existsSync(paths.handoverFile('alpha')), 10000, '交接請求')
            lock.release()
            ac.abort()
            assert.deepEqual(await pm, done, name)
            assert.deepEqual([isLocked(), fs.existsSync(paths.ownerFile('alpha')), fs.existsSync(paths.handoverFile('alpha'))], [false, false, false], name)
        }
    })

    it('等候期間中止: 回中止之結果並釋放; 結束後signal不殘留監聽, 不論以何種結果結束(同一signal重複使用不累積)', async function() {
        let hub = await fx.startHub()
        let ac = new AbortController()
        let live = { ...opt, port: hub.port }
        for (let [name, { run, done }] of Object.entries(KINDS)) {
            let states = []
            let add = async (cfg, o) => {
                states.push((await run({ signal: ac.signal, ...cfg }, o)).state)
                assert.equal(listenersOf(ac.signal), 0, `${name} ${states.join(',')}`)
            }
            await add({ timeoutMin: 0.002, maxMinutes: 0.002 }, live)
            await add({}, opt) //無中樞
            let lock = acquireTargetLock(paths, 'alpha')
            await add({}, live)
            lock.release()
            assert.deepEqual(states, [name === 'waitEvent' ? 'timeout' : 'ended', 'hub-down', 'busy'], name)

            let one = new AbortController()
            let pm = run({ signal: one.signal }, live)
            await waitFor(() => listenersOf(one.signal) > 0, 10000, '等候中')
            await sleep(300)
            one.abort()
            assert.deepEqual(await pm, done, name)
            assert.deepEqual([listenersOf(one.signal), isLocked()], [0, false], name)
        }
        //輸出函數拋錯者
        writeInbox(paths, 'alpha', mkEv(2))
        await assert.rejects(KINDS.streamEvent.run({
            signal: ac.signal,
            onEvents: () => {
                throw new Error('輸出失敗')
            },
        }, live), { message: '輸出失敗' })
        assert.equal(listenersOf(ac.signal), 0)
    })

    it('串流: 連線後靜候期間中止者隨即結束, 不輸出亦不記為已通知(留給下一個接收端)', async function() {
        writeInbox(paths, 'alpha', mkEv(3))
        let { streamEvent: stream } = await import('../src/eventWait.mjs?stub')
        let ac = new AbortController()
        let got = []
        globalThis.__openReceiverStub = async () => {
            setTimeout(() => ac.abort(), 100)
            return { stop: async () => {} }
        }
        let timers = () => process.getActiveResourcesInfo().filter((v) => v === 'Timeout').length
        let t0 = Date.now()
        let before = timers()
        let r = await KINDS.streamEvent.run({ signal: ac.signal, onEvents: (d) => got.push(d) }, { ...opt, settleMs: 30000 }, stream)
        assert.deepEqual([r, got, readNotified(paths, 'alpha')], [KINDS.streamEvent.done, [], {}])
        assert.ok(Date.now() - t0 < 10000, String(Date.now() - t0))
        assert.ok(timers() <= before, `${timers()} ${before}`) //靜候之計時器已清除, 不使行程多留30秒(前面各案所留者可能於其間到期, 故只驗沒有增加)
    })

    it('結束之後(接收端停止期間)才到達之事件: 不輸出、不記為已通知、不再讀收件匣, 留給下一個接收端', async function() {
        let mod = await import('../src/eventWait.mjs?stub')
        let ends = [
            ['waitEvent', '中止', {}, KINDS.waitEvent.done],
            ['waitEvent', '逾時', { timeoutMin: 0.005 }, { ...KINDS.waitEvent.done, state: 'timeout' }],
            ['streamEvent', '中止', {}, KINDS.streamEvent.done],
            ['streamEvent', '滿時限', { maxMinutes: 0.005 }, KINDS.streamEvent.done],
        ]
        for (let [name, how, cfg, done] of ends) {
            let ac = new AbortController()
            let got = []
            let reads = 0
            let stops = 0
            globalThis.__openReceiverStub = async (target, o) => {
                if (how === '中止') {
                    setTimeout(() => ac.abort(), 200)
                }
                return {
                    stop: async () => {
                        stops++
                        assert.equal(writeInbox(paths, target, mkEv(4)), 'new')
                        let real = stubs.stub(fs, 'readdirSync', (dir, ...rest) => {
                            reads += String(dir) === paths.inboxDir('alpha') ? 1 : 0
                            return real(dir, ...rest)
                        })
                        o.onNew(mkEv(4))
                        await sleep(300)
                    },
                }
            }
            assert.deepEqual(await KINDS[name].run({ signal: ac.signal, onEvents: (d) => got.push(d), ...cfg }, opt, mod[name]), done, `${name} ${how}`)
            await sleep(300)
            stubs.restore()
            assert.deepEqual([stops, got, reads, readNotified(paths, 'alpha')], [1, [], 0, {}], `${name} ${how}`)
            fs.rmSync(paths.inboxDir('alpha'), { recursive: true })
        }
    })

    it('心跳之實際間隔: 所給之值與殘留判定三分之一取小者, 至少1毫秒; 預設5秒不變', function() {
        let waits = []
        stubs.stub(globalThis, 'setInterval', (fn, ms) => {
            waits.push(ms)
            return { id: 'beat' }
        })
        for (let o of [{}, { heartbeatMs: 1000 }, { heartbeatMs: 20000 }, { staleMs: 300 }, { staleMs: 1000, heartbeatMs: 333 }, { staleMs: 1000, heartbeatMs: 334 }, { staleMs: 3 }, { staleMs: 2 }, { staleMs: 1 }]) {
            acquireTargetLock(paths, 'alpha', o).release()
        }
        assert.deepEqual(waits, [5000, 1000, 10000, 100, 333, 333, 1, 1, 1])
    })

    it('殘留判定短於所給之心跳間隔時, 存活之持有者不被接手(兩種接收方式與釋放皆同)', async function() {
        let hub = await fx.startHub()
        let o = { ...opt, port: hub.port, lockStaleMs: 600, lockHeartbeatMs: 5000 }
        for (let [name, { run, done }] of Object.entries(KINDS)) {
            let ac = new AbortController()
            let pm = run({ signal: ac.signal }, o)
            await waitFor(isLocked, 10000, '持有鎖')
            await sleep(1500)
            assert.equal((await run({}, o)).state, 'busy', name)
            ac.abort()
            assert.deepEqual(await pm, done, name)
        }
    })

    it('中止之監聽(onAborted): 已中止者立即呼叫一次, 其後中止者只呼叫一次, 移除後不呼叫; 沒有signal者不動作; 皆回傳可呼叫之移除函數', function() {
        let n = 0
        let fun = () => n++
        onAborted(null, fun)()
        assert.equal(n, 0)
        onAborted(AbortSignal.abort(), fun)()
        assert.equal(n, 1)
        let ac = new AbortController()
        let off = onAborted(ac.signal, fun)
        ac.abort()
        ac.signal.dispatchEvent(new Event('abort'))
        off()
        assert.equal(n, 2)
        let ac2 = new AbortController()
        onAborted(ac2.signal, fun)()
        ac2.abort()
        assert.equal(n, 2)
    })

    it('夾具之事件根在暫存假家目錄', function() {
        assert.ok(paths.root.startsWith(path.join(import.meta.dirname, '_tmp')))
    })
})
