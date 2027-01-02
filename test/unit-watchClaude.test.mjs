import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import assert from 'assert'
import { fileURLToPath } from 'url'
import { spawn, spawnSync } from 'child_process'
import WManageAi from '../src/WManageAi.mjs'
import { getClaudePaths } from '../src/claudePaths.mjs'
import { registerWatch, heartbeatWatch, unregisterWatch, readWatchFile, readStopRequest, removeStopRequest } from '../src/claudeWatch.mjs'
import * as watchMod from '../src/claudeWatch.mjs'
import { win, names, createFixture, recorder, observe } from './tools/claudeFixture.mjs'


let { startRotateClaude, getWatchClaude, stopWatchClaude } = WManageAi

let fileKid = fileURLToPath(new URL('./tools/watch-child.mjs', import.meta.url))

//R9一台一個監看者: 登錄<slotsRoot>/_watch.json, 停止請求<slotsRoot>/_watch.stop, 登錄互斥<slotsRoot>/_watch.lock
//全程用假憑證與暫存資料夾, 額度以funGetQuota注入; 以onTrace事件為同步點, 否定斷言才用觀察窗

let fx = null
let p = null
let handles = []
let kids = []

let fpWatch = () => path.join(p.slotsRoot, '_watch.json')
let fpStop = () => path.join(p.slotsRoot, '_watch.stop')
let dirGuard = () => path.join(p.slotsRoot, '_watch.lock')
let iso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString()

//登錄內容(預設為本行程存活、剛更新心跳之監看者)
let recOf = (o = {}) => ({ pid: process.pid, mode: 'forever', threshold: 99.5, intervalMs: 60000, startedAt: iso(-1000), heartbeatAt: iso(), log: '', ...o })
let writeRec = (o = {}) => {
    fs.mkdirSync(p.slotsRoot, { recursive: true })
    fs.writeFileSync(fpWatch(), JSON.stringify(recOf(o), null, 2))
}
let readRaw = () => fs.readFileSync(fpWatch(), 'utf8')

//兩次取現在之間須確保時鐘已前進(以毫秒入鍵之判斷, 不以固定延時)
let tickClock = () => {
    let t = Date.now()
    while (Date.now() <= t + 1) {
        //空轉至時鐘前進
    }
}

//已結束之行程之pid(不存在)
let deadPid = () => spawnSync(process.execPath, ['-e', '0'], { windowsHide: true }).pid

let start = (o = {}) => {
    let h = startRotateClaude({ ...fx.opt, emails: names(['a', 'b']), funGetQuota: fx.quota({ a: [win(10)], b: [win(10)] }), intervalMs: 20, stopPollMs: 5, singleton: true, ...o })
    handles.push(h)
    return h
}

//makeKid, 起一個watch-child子行程, next()取其下一行輸出
function makeKid(r, gate, exitFlag) {
    let child = spawn(process.execPath, [fileKid], { env: { ...process.env, WMA_ROOT: r, WMA_GATE: gate, WMA_EXIT: exitFlag }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    kids.push(child)
    let lines = []
    let pending = []
    let buf = ''
    let err = ''
    child.stdout.on('data', (d) => {
        buf += d.toString('utf8')
        let parts = buf.split(/\r?\n/)
        buf = parts.pop()
        for (let l of parts) {
            let w = pending.shift()
            if (w) {
                w(l)
            }
            else {
                lines.push(l)
            }
        }
    })
    child.stderr.on('data', (d) => {
        err += d.toString('utf8')
    })
    let exited = new Promise((resolve) => {
        child.on('exit', (code) => resolve({ code, err }))
    })
    let next = () => {
        let line = lines.length > 0 ? Promise.resolve(lines.shift()) : new Promise((resolve) => pending.push(resolve))
        return Promise.race([line, exited.then((x) => {
            throw new Error(`child exited before output: code ${x.code} ${x.err}`)
        })])
    }
    return { child, next, exited }
}


describe('unit-watchClaude', function() {
    this.timeout(60000)

    beforeEach(function() {
        fx = createFixture('watch')
        p = getClaudePaths(fx.opt)
        handles = []
        kids = []
        fx.putLive('a')
        fx.putSlot('a')
        fx.putSlot('b')
    })

    afterEach(async function() {
        await Promise.all(handles.map((h) => h.stop()))
        for (let k of kids) {
            if (k.exitCode === null) {
                k.kill()
            }
        }
        fx.cleanup()
    })


    describe('getWatchClaude', function() {

        it('returns null when there is no registry', async function() {
            assert.strict.equal(await getWatchClaude(fx.opt), null)
            assert.ok(!fs.existsSync(fpWatch()), 'reading never creates the registry')
        })

        it('returns the record of a live watcher with the whitelisted fields only (extra fields in the file are dropped)', async function() {
            writeRec({ mode: 'until-switched', threshold: 90, intervalMs: 1000, log: 'w.log', accessToken: 'fake-at-leak' })
            let r = await getWatchClaude(fx.opt)
            assert.strict.deepEqual(Object.keys(r).sort(), ['heartbeatAt', 'intervalMs', 'log', 'mode', 'pid', 'startedAt', 'threshold'])
            assert.strict.equal(r.pid, process.pid)
            assert.strict.equal(r.mode, 'until-switched')
            assert.strict.equal(r.threshold, 90)
            assert.strict.equal(r.intervalMs, 1000)
            assert.strict.equal(r.log, 'w.log')
            assert.ok(!/fake-at/.test(JSON.stringify(r)))
            //回傳為副本
            r.pid = 1
            assert.strict.equal((await getWatchClaude(fx.opt)).pid, process.pid)
        })

        it('a record whose pid no longer exists is not a live watcher, even with a fresh heartbeat', async function() {
            writeRec({ pid: deadPid() })
            assert.strict.equal(await getWatchClaude(fx.opt), null)
        })

        it('a record with a live pid but a heartbeat older than 3 x interval + 60 s is not live (boundary)', async function() {
            //intervalMs 1000: 上限63000ms
            writeRec({ intervalMs: 1000, heartbeatAt: iso(-58000) })
            assert.ok(await getWatchClaude(fx.opt), 'just inside the limit')
            writeRec({ intervalMs: 1000, heartbeatAt: iso(-68000) })
            assert.strict.equal(await getWatchClaude(fx.opt), null)
            //間隔較大者上限隨之放寬: intervalMs 300000時上限960000ms
            writeRec({ intervalMs: 300000, heartbeatAt: iso(-900000) })
            assert.ok(await getWatchClaude(fx.opt), 'long interval, 15 minutes old')
            writeRec({ intervalMs: 300000, heartbeatAt: iso(-1020000) })
            assert.strict.equal(await getWatchClaude(fx.opt), null)
        })

        it('a registry that exists but can not be parsed rejects (it is never taken as "no watcher"), without echoing the content', async function() {
            for (let text of ['{bad secret-content', '[]', JSON.stringify({ ...recOf(), mode: 'x' }), JSON.stringify({ ...recOf(), pid: 0 }), JSON.stringify({ ...recOf(), heartbeatAt: 'no' }), '']) {
                fs.mkdirSync(p.slotsRoot, { recursive: true })
                fs.writeFileSync(fpWatch(), text)
                await assert.rejects(getWatchClaude(fx.opt), (err) => err.message === 'can not parse _watch.json, delete it if no watcher is running', JSON.stringify(text.slice(0, 12)))
            }
        })

        it('the numbers of a record: a pid and an interval of 1 are valid; 0, negative, missing and non-numeric ones are not', async function() {
            writeRec({ pid: 1 })
            await getWatchClaude(fx.opt) //可解析(是否存活另計), 不拋錯即合格
            writeRec({ intervalMs: 1 })
            assert.strict.equal((await getWatchClaude(fx.opt)).intervalMs, 1)
            for (let o of [{ pid: -5 }, { pid: 1.5 }, { pid: '5' }, { intervalMs: 0 }, { intervalMs: -1 }, { intervalMs: null }, { intervalMs: '60000' }, { threshold: null }, { threshold: '99' }, { startedAt: 'no' }, { log: 5 }]) {
                writeRec(o)
                await assert.rejects(getWatchClaude(fx.opt), { message: 'can not parse _watch.json, delete it if no watcher is running' }, JSON.stringify(o))
            }
        })

        it('a registry written with a BOM is read', async function() {
            fs.mkdirSync(p.slotsRoot, { recursive: true })
            fs.writeFileSync(fpWatch(), `\u{FEFF}${JSON.stringify(recOf())}`)
            assert.ok(await getWatchClaude(fx.opt))
        })

        it('rejects an opt that is not an object', async function() {
            await assert.rejects(getWatchClaude([]), /invalid opt/)
        })

    })


    describe('registry (registerWatch, heartbeatWatch, unregisterWatch)', function() {

        it('registers the caller: pid, mode, threshold, interval, log, equal start and heartbeat times', function() {
            let id = registerWatch(p, { mode: 'until-switched', threshold: 98, intervalMs: 5000, log: 'x.log' })
            assert.strict.equal(id.pid, process.pid)
            let r = readWatchFile(p)
            assert.strict.deepEqual(r, { pid: process.pid, mode: 'until-switched', threshold: 98, intervalMs: 5000, startedAt: id.startedAt, heartbeatAt: id.startedAt, log: 'x.log' })
            assert.ok(Number.isFinite(Date.parse(r.startedAt)))
            assert.ok(!fs.existsSync(dirGuard()), 'the guard is released')
        })

        it('a live watcher blocks a second registration: error carries the live record and the file is unchanged', function() {
            registerWatch(p, { mode: 'forever', threshold: 99.5, intervalMs: 60000, log: '' })
            let before = readRaw()
            let rec0 = readWatchFile(p)
            assert.throws(() => registerWatch(p, { mode: 'forever', threshold: 50, intervalMs: 1000, log: 'y' }), (err) => {
                assert.strict.equal(err.message, 'another watcher is already running')
                assert.strict.deepEqual(err.watcher, rec0)
                return true
            })
            assert.strict.equal(readRaw(), before)
            assert.ok(!fs.existsSync(dirGuard()))
        })

        it('a record with a dead pid is taken over', function() {
            writeRec({ pid: deadPid(), startedAt: iso(-5000) })
            let id = registerWatch(p, { mode: 'forever', threshold: 99.5, intervalMs: 60000, log: '' })
            assert.strict.equal(readWatchFile(p).pid, process.pid)
            assert.strict.equal(readWatchFile(p).startedAt, id.startedAt)
        })

        it('a record with an expired heartbeat is taken over', function() {
            writeRec({ intervalMs: 1000, heartbeatAt: iso(-70000), startedAt: iso(-90000) })
            let id = registerWatch(p, { mode: 'forever', threshold: 99.5, intervalMs: 60000, log: '' })
            assert.strict.equal(readWatchFile(p).startedAt, id.startedAt)
            assert.strict.equal(readWatchFile(p).intervalMs, 60000)
        })

        it('an identity never repeats: taking over a record of the same millisecond moves the start time by 1 ms', function() {
            let realNow = Date.now
            let t = realNow()
            let at = new Date(t).toISOString()
            writeRec({ pid: deadPid(), startedAt: at, heartbeatAt: at })
            Date.now = () => t
            try {
                let id = registerWatch(p, { mode: 'forever', threshold: 99.5, intervalMs: 60000, log: '' })
                assert.strict.equal(id.startedAt, new Date(t + 1).toISOString())
            }
            finally {
                Date.now = realNow
            }
        })

        it('an existing registry that can not be parsed throws and is neither taken over nor changed; the guard is released', function() {
            fs.mkdirSync(p.slotsRoot, { recursive: true })
            fs.writeFileSync(fpWatch(), '{broken')
            assert.throws(() => registerWatch(p, { mode: 'forever', threshold: 99.5, intervalMs: 60000, log: '' }), /^Error: can not parse _watch\.json, delete it if no watcher is running$/)
            assert.strict.equal(readRaw(), '{broken')
            assert.ok(!fs.existsSync(dirGuard()))
        })

        it('heartbeat of the owner updates only the heartbeat time', async function() {
            let info = { mode: 'forever', threshold: 99.5, intervalMs: 60000, log: '' }
            let id = registerWatch(p, info)
            let r0 = readWatchFile(p)
            tickClock()
            assert.strict.equal(heartbeatWatch(p, id, info), true)
            let r1 = readWatchFile(p)
            assert.ok(Date.parse(r1.heartbeatAt) > Date.parse(r0.heartbeatAt))
            assert.strict.deepEqual({ ...r1, heartbeatAt: '' }, { ...r0, heartbeatAt: '' })
        })

        it('heartbeat of a superseded watcher returns false and does not write (never refreshes the registry of another)', function() {
            let info = { mode: 'forever', threshold: 99.5, intervalMs: 60000, log: '' }
            let id = registerWatch(p, info)
            writeRec({ startedAt: new Date(Date.parse(id.startedAt) + 7).toISOString(), heartbeatAt: iso(-1000) })
            let before = readRaw()
            assert.strict.equal(heartbeatWatch(p, id, info), false)
            assert.strict.equal(readRaw(), before)
        })

        it('heartbeat restores the own record when the registry file was deleted', function() {
            let info = { mode: 'until-switched', threshold: 97, intervalMs: 3000, log: 'z.log' }
            let id = registerWatch(p, info)
            fs.rmSync(fpWatch())
            assert.strict.equal(heartbeatWatch(p, id, info), true)
            let r = readWatchFile(p)
            assert.strict.equal(r.pid, id.pid)
            assert.strict.equal(r.startedAt, id.startedAt)
            assert.strict.equal(r.mode, 'until-switched')
            assert.strict.equal(r.threshold, 97)
            assert.strict.equal(r.log, 'z.log')
        })

        it('heartbeat on an unparsable registry throws instead of overwriting it', function() {
            let info = { mode: 'forever', threshold: 99.5, intervalMs: 60000, log: '' }
            let id = registerWatch(p, info)
            fs.writeFileSync(fpWatch(), '{broken')
            assert.throws(() => heartbeatWatch(p, id, info), /can not parse _watch\.json/)
            assert.strict.equal(readRaw(), '{broken')
        })

        it('unregister deletes only the own record: the record of another watcher and a missing file are left alone', function() {
            let info = { mode: 'forever', threshold: 99.5, intervalMs: 60000, log: '' }
            let id = registerWatch(p, info)
            //他方之登錄
            writeRec({ startedAt: new Date(Date.parse(id.startedAt) + 3).toISOString() })
            let before = readRaw()
            assert.strict.equal(unregisterWatch(p, id), false)
            assert.strict.equal(readRaw(), before)
            assert.ok(!fs.existsSync(dirGuard()))
        })

        it('unregister of the own record removes the file; of a missing file returns false', function() {
            let info = { mode: 'forever', threshold: 99.5, intervalMs: 60000, log: '' }
            let id = registerWatch(p, info)
            assert.strict.equal(unregisterWatch(p, id), true)
            assert.ok(!fs.existsSync(fpWatch()))
            assert.strict.equal(unregisterWatch(p, id), false)
            assert.ok(!fs.existsSync(dirGuard()))
        })

        it('a busy guard (held by someone alive and fresh) makes the registration give up with lock busy, and leaves the guard and registry alone', function() {
            fs.mkdirSync(dirGuard(), { recursive: true })
            assert.throws(() => registerWatch(p, { mode: 'forever', threshold: 99.5, intervalMs: 60000, log: '' }, { guardWaitMs: 100 }), /^Error: lock busy: _watch\.lock$/)
            assert.ok(fs.existsSync(dirGuard()), 'the guard of the other holder is kept')
            assert.ok(!fs.existsSync(fpWatch()))
        })

        it('a stale guard (not updated for over the stale time) is reclaimed and the registration goes on', function() {
            fs.mkdirSync(dirGuard(), { recursive: true })
            let old = new Date(Date.now() - 3600000)
            fs.utimesSync(dirGuard(), old, old)
            let id = registerWatch(p, { mode: 'forever', threshold: 99.5, intervalMs: 60000, log: '' }, { guardWaitMs: 3000 })
            assert.strict.equal(readWatchFile(p).startedAt, id.startedAt)
            assert.ok(!fs.existsSync(dirGuard()))
            assert.strict.deepEqual(fs.readdirSync(p.slotsRoot).filter((f) => f.startsWith('_watch.lock')), [])
        })

        //標記與鎖(d): 持有者被強制結束而留下之鎖, 於殘留判定期間內起跑者須等到它被判殘留並接手, 不得先等候逾時
        it('a guard abandoned by a killed holder: a registration that starts inside the stale window waits until the guard is stale, then reclaims it and registers', function() {
            fs.mkdirSync(dirGuard(), { recursive: true })
            let t0 = Date.now()
            let id = registerWatch(p, { mode: 'forever', threshold: 99.5, intervalMs: 60000, log: '' }, { guardStaleMs: 150, guardWaitMs: 5000 })
            let dt = Date.now() - t0
            assert.ok(dt >= 100, `it must have waited for the guard to go stale (${dt} ms)`)
            assert.strict.equal(readWatchFile(p).startedAt, id.startedAt)
            assert.ok(!fs.existsSync(dirGuard()))
        })

        it('the default wait for the guard is longer than the default stale time (else every start inside the stale window gives up with lock busy)', function() {
            assert.ok(Number.isInteger(watchMod.GUARD_STALE_MS) && watchMod.GUARD_STALE_MS > 0, 'GUARD_STALE_MS is exported')
            assert.ok(Number.isInteger(watchMod.GUARD_WAIT_MS) && watchMod.GUARD_WAIT_MS > 0, 'GUARD_WAIT_MS is exported')
            assert.ok(watchMod.GUARD_WAIT_MS > watchMod.GUARD_STALE_MS, `wait ${watchMod.GUARD_WAIT_MS} must exceed stale ${watchMod.GUARD_STALE_MS}`)
        })

        it('stop requests: only a well-formed request is read, and only the named identity removes it', function() {
            assert.strict.equal(readStopRequest(p), null)
            fs.mkdirSync(p.slotsRoot, { recursive: true })
            fs.writeFileSync(fpStop(), '{bad')
            assert.strict.equal(readStopRequest(p), null)
            fs.writeFileSync(fpStop(), JSON.stringify({ pid: 1.5, startedAt: 'x' }))
            assert.strict.equal(readStopRequest(p), null)
            for (let text of ['', ' ', 'null', '5', '"x"', '[]', '{}', '{"pid":1}', '{"pid":1,"startedAt":""}', '{"pid":"1","startedAt":"x"}', '{"pid":1,"startedAt":5}', '\u{FEFF}', '\u{FEFF}\u{FEFF}{"pid":1,"startedAt":"x"}']) {
                fs.writeFileSync(fpStop(), text)
                assert.strict.equal(readStopRequest(p), null, JSON.stringify(text))
            }
            let id = { pid: process.pid, startedAt: iso() }
            fs.writeFileSync(fpStop(), `\u{FEFF}${JSON.stringify(id)}`)
            assert.strict.deepEqual(readStopRequest(p), id, 'a byte order mark is ignored')
            fs.writeFileSync(fpStop(), JSON.stringify({ ...id, requestedAt: iso() }))
            assert.strict.deepEqual(readStopRequest(p), id)
            assert.strict.equal(removeStopRequest(p, { pid: process.pid, startedAt: 'other' }), false)
            assert.ok(fs.existsSync(fpStop()))
            assert.strict.equal(removeStopRequest(p, id), true)
            assert.ok(!fs.existsSync(fpStop()))
        })

        //R9: 兩個行程同時起跑只有一個登錄成功(以事件閘門使兩者同時放行, 勝者於敗者判定時仍存活)
        it('two real processes starting at the same moment: exactly one registers, the other is refused with the live record', async function() {
            for (let round = 0; round < 3; round++) {
                let r = fs.mkdtempSync(path.join(fx.root, 'round-'))
                let gate = path.join(r, 'gate')
                let exitFlag = path.join(r, 'exit')
                let ks = [makeKid(r, gate, exitFlag), makeKid(r, gate, exitFlag)]
                let ready = await Promise.all(ks.map((k) => k.next()))
                assert.strict.deepEqual(ready, ['READY', 'READY'])
                fs.writeFileSync(gate, '1')
                let res = await Promise.all(ks.map((k) => k.next()))
                let oks = res.filter((s) => s.startsWith('OK '))
                let fails = res.filter((s) => s.startsWith('FAIL '))
                assert.strict.equal(oks.length, 1, JSON.stringify(res))
                assert.strict.equal(fails.length, 1, JSON.stringify(res))
                assert.strict.equal(fails[0], 'FAIL another watcher is already running')
                let winnerPid = Number(oks[0].slice(3))
                assert.ok(ks.some((k) => k.child.pid === winnerPid))
                let rec = readWatchFile(getClaudePaths({ configDir: path.join(r, 'cfg'), globalConfigPath: path.join(r, 'claude.json'), slotsRoot: path.join(r, 'slots') }))
                assert.strict.equal(rec.pid, winnerPid)
                fs.writeFileSync(exitFlag, '1')
                let ex = await Promise.all(ks.map((k) => k.exited))
                assert.ok(ex.every((x) => x.code === 0), JSON.stringify(ex))
            }
        })

    })


    describe('startRotateClaude with singleton', function() {

        it('registers on start and removes the registry on stop; done resolves; getWatchClaude follows', async function() {
            let rec = recorder()
            let h = start({ onTrace: rec.onTrace, logPath: 'w.log' })
            let r = readWatchFile(p)
            assert.strict.equal(r.pid, process.pid)
            assert.strict.equal(r.mode, 'forever')
            assert.strict.equal(r.threshold, 99.5)
            assert.strict.equal(r.intervalMs, 20)
            assert.strict.equal(r.log, 'w.log')
            assert.strict.deepEqual(await getWatchClaude(fx.opt), r)
            await rec.waitFor((x) => x.type === 'wait' && x.n === 1, 'wait 1')
            await h.stop()
            assert.strict.deepEqual(await h.done, { reason: 'manual', n: rec.events.filter((x) => x.type === 'check').length })
            assert.ok(!fs.existsSync(fpWatch()))
            assert.strict.equal(await getWatchClaude(fx.opt), null)
        })

        it('stopAfterSwitch gives mode until-switched; the given threshold is recorded', async function() {
            start({ stopAfterSwitch: true, threshold: 90, intervalMs: 60000 })
            let r = readWatchFile(p)
            assert.strict.equal(r.mode, 'until-switched')
            assert.strict.equal(r.threshold, 90)
        })

        it('the poll for stop requests runs every 2000 ms by default and every stopPollMs when given (one interval timer per watcher)', async function() {
            let real = globalThis.setInterval
            let seen = []
            globalThis.setInterval = (fn, ms, ...a) => {
                seen.push(ms)
                return real(fn, ms, ...a)
            }
            try {
                start({ stopPollMs: undefined, intervalMs: 60000 })
            }
            finally {
                globalThis.setInterval = real
            }
            assert.strict.deepEqual(seen, [2000])
            await Promise.all(handles.map((h) => h.stop()))
            seen = []
            globalThis.setInterval = (fn, ms, ...a) => {
                seen.push(ms)
                return real(fn, ms, ...a)
            }
            try {
                start({ stopPollMs: 1234, intervalMs: 60000 })
            }
            finally {
                globalThis.setInterval = real
            }
            assert.strict.deepEqual(seen, [1234])
        })

        it('a second singleton start throws synchronously with the live record, starts no timer and leaves the first running', async function() {
            let rec1 = recorder()
            let h1 = start({ onTrace: rec1.onTrace })
            let r1 = readWatchFile(p)
            let rec2 = recorder()
            assert.throws(() => startRotateClaude({ ...fx.opt, emails: names(['a', 'b']), funGetQuota: fx.quota({ a: [win(10)] }), singleton: true, onTrace: rec2.onTrace }), (err) => {
                assert.strict.equal(err.message, 'another watcher is already running')
                assert.strict.deepEqual(err.watcher, r1)
                return true
            })
            assert.strict.deepEqual(rec2.events, [])
            assert.strict.equal(readWatchFile(p).startedAt, r1.startedAt)
            //先於第二個之任何檢查, 第一個仍照常檢查
            await rec1.waitFor((x) => x.type === 'result' && x.n === 2, 'result 2')
            //停止第一個後可再起
            await h1.stop()
            let h3 = start()
            assert.ok(readWatchFile(p))
            await h3.stop()
        })

        it('a non-boolean singleton is treated as not given: no registry is written', async function() {
            let rec = recorder()
            let h = start({ singleton: 'yes', onTrace: rec.onTrace })
            await rec.waitFor((x) => x.type === 'wait' && x.n === 1, 'wait 1')
            assert.ok(!fs.existsSync(fpWatch()))
            await h.stop()
        })

        it('without singleton neither blocks nor registers, even while a singleton watcher is alive', async function() {
            let h1 = start()
            let rec = recorder()
            let h2 = start({ singleton: false, onTrace: rec.onTrace })
            await rec.waitFor((x) => x.type === 'wait' && x.n === 1, 'wait 1')
            await h2.stop()
            assert.ok(fs.existsSync(fpWatch()), 'the registry of the singleton watcher is untouched by a non-singleton one')
            await h1.stop()
        })

        it('a dead or expired registry is taken over by a new singleton watcher', async function() {
            writeRec({ pid: deadPid() })
            let h = start()
            assert.strict.equal(readWatchFile(p).pid, process.pid)
            await h.stop()
            writeRec({ intervalMs: 1000, heartbeatAt: iso(-100000), startedAt: iso(-200000) })
            let h2 = start()
            assert.strict.equal(readWatchFile(p).intervalMs, 20)
            await h2.stop()
        })

        it('an unparsable registry makes the start throw synchronously (no timer, nothing overwritten)', function() {
            fs.mkdirSync(p.slotsRoot, { recursive: true })
            fs.writeFileSync(fpWatch(), '{broken')
            let rec = recorder()
            assert.throws(() => startRotateClaude({ ...fx.opt, emails: names(['a', 'b']), funGetQuota: fx.quota({}), singleton: true, onTrace: rec.onTrace }), /can not parse _watch\.json/)
            assert.strict.deepEqual(rec.events, [])
            assert.strict.equal(readRaw(), '{broken')
        })

        it('heartbeat events follow each check and move the heartbeat time forward', async function() {
            let rec = recorder()
            let h = start({ onTrace: rec.onTrace })
            let r0 = readWatchFile(p)
            await rec.waitFor((x) => x.type === 'heartbeat' && x.n === 2, 'heartbeat 2')
            let r1 = readWatchFile(p)
            assert.ok(Date.parse(r1.heartbeatAt) >= Date.parse(r0.heartbeatAt))
            assert.strict.equal(r1.startedAt, r0.startedAt)
            await h.stop()
        })

        it('a registry deleted while running is restored by the next heartbeat (same identity)', async function() {
            let rec = recorder()
            let h = start({ onTrace: rec.onTrace })
            await rec.waitFor((x) => x.type === 'wait' && x.n === 1, 'wait 1')
            let r0 = readWatchFile(p)
            fs.rmSync(fpWatch())
            let n0 = rec.events.filter((x) => x.type === 'heartbeat').length
            await rec.waitFor((x) => x.type === 'heartbeat' && rec.events.filter((y) => y.type === 'heartbeat').length > n0 + 1, 'heartbeat after delete')
            let r1 = readWatchFile(p)
            assert.strict.equal(r1.startedAt, r0.startedAt)
            assert.strict.equal(r1.pid, r0.pid)
            await h.stop()
        })

        //R9: 登錄被他方接手即停止, 該輪檢查不再執行(不得於已停止後仍切換帳號)
        it('a watcher whose registry was taken over stops with reason superseded, runs no further check and leaves the other record alone', async function() {
            let rec = recorder()
            //停止請求輪詢設為極長, 使被接手只由檢查開始之心跳發現
            let h = start({ onTrace: rec.onTrace, stopPollMs: 2147483647, intervalMs: 20 })
            await rec.waitFor((x) => x.type === 'wait' && x.n === 1, 'wait 1')
            let mine = readWatchFile(p)
            let other = { ...mine, startedAt: new Date(Date.parse(mine.startedAt) + 5).toISOString() }
            fs.writeFileSync(fpWatch(), JSON.stringify(other))
            let d = await h.done
            assert.strict.equal(d.reason, 'superseded')
            assert.strict.deepEqual(readWatchFile(p), other)
            let types = rec.events.map((x) => x.type)
            assert.strict.equal(types.at(-1), 'stop')
            assert.strict.equal(rec.events.at(-1).reason, 'superseded')
            assert.ok(!types.slice(-3).includes('result'), 'no result after the registry was taken over')
            //被接手之該輪不得再查額度: 查詢次數等於已完成之檢查數
            assert.strict.equal(fx.calls.length, rec.events.filter((x) => x.type === 'result').length)
            let n = fx.calls.length
            await observe(120)
            assert.strict.equal(fx.calls.length, n)
            assert.strict.deepEqual(readWatchFile(p), other)
        })

        it('a stop request naming this watcher stops it (reason requested), and the request and the registry are removed', async function() {
            let rec = recorder()
            let h = start({ onTrace: rec.onTrace })
            await rec.waitFor((x) => x.type === 'wait' && x.n === 1, 'wait 1')
            let mine = readWatchFile(p)
            fs.writeFileSync(fpStop(), JSON.stringify({ pid: mine.pid, startedAt: mine.startedAt }))
            let d = await h.done
            assert.strict.equal(d.reason, 'requested')
            assert.ok(!fs.existsSync(fpStop()))
            assert.ok(!fs.existsSync(fpWatch()))
            assert.strict.equal(rec.events.at(-1).type, 'stop')
            assert.strict.equal(rec.events.at(-1).reason, 'requested')
        })

        it('a stop request naming another identity is ignored and left in place', async function() {
            let rec = recorder()
            let h = start({ onTrace: rec.onTrace, stopPollMs: 1 })
            await rec.waitFor((x) => x.type === 'wait' && x.n === 1, 'wait 1')
            let mine = readWatchFile(p)
            fs.writeFileSync(fpStop(), JSON.stringify({ pid: mine.pid, startedAt: new Date(Date.parse(mine.startedAt) + 1).toISOString() }))
            let n0 = rec.events.filter((x) => x.type === 'result').length
            await rec.waitFor((x) => x.type === 'result' && rec.events.filter((y) => y.type === 'result').length >= n0 + 3, '3 more results')
            assert.ok(!rec.events.some((x) => x.type === 'stop'))
            assert.ok(fs.existsSync(fpStop()), 'the request of another is kept')
            fs.writeFileSync(fpStop(), JSON.stringify({ pid: mine.pid, startedAt: mine.startedAt }))
            assert.strict.equal((await h.done).reason, 'requested')
        })

        it('stopWatchClaude asks a live watcher to stop and waits until it has removed its registry', async function() {
            let rec = recorder()
            let h = start({ onTrace: rec.onTrace })
            await rec.waitFor((x) => x.type === 'wait' && x.n === 1, 'wait 1')
            let r0 = readWatchFile(p)
            let tr = recorder()
            let s = await stopWatchClaude({ ...fx.opt, pollMs: 5, onTrace: tr.onTrace })
            assert.strict.equal(s.ok, true)
            assert.strict.equal(s.state, 'stopped')
            assert.strict.equal(s.watcher.pid, r0.pid)
            assert.strict.equal(s.watcher.startedAt, r0.startedAt)
            assert.strict.equal((await h.done).reason, 'requested')
            assert.ok(!fs.existsSync(fpWatch()))
            assert.ok(!fs.existsSync(fpStop()))
            assert.strict.deepEqual([tr.events[0].type, tr.events[0].pid, tr.events[0].timeoutMs], ['request', process.pid, watchMod.STOP_WAIT_MS]) //未給timeoutMs者
            assert.strict.equal(tr.events.at(-1).type, 'settle')
            assert.strict.equal(tr.events.at(-1).state, 'stopped')
        })

    })


    describe('stopWatchClaude', function() {

        it('with no watcher: state none, ok true, and no request file is written', async function() {
            let s = await stopWatchClaude(fx.opt)
            assert.strict.deepEqual(s, { ok: true, state: 'none', watcher: null })
            assert.ok(!fs.existsSync(fpStop()))
        })

        it('with a record whose pid is dead or whose heartbeat expired: state none, nothing written', async function() {
            writeRec({ pid: deadPid() })
            assert.strict.equal((await stopWatchClaude(fx.opt)).state, 'none')
            writeRec({ intervalMs: 1000, heartbeatAt: iso(-100000) })
            assert.strict.equal((await stopWatchClaude(fx.opt)).state, 'none')
            assert.ok(!fs.existsSync(fpStop()))
        })

        it('a watcher that never answers: state timeout, ok false, the request is withdrawn and the record is kept', async function() {
            writeRec()
            let tr = recorder()
            let s = await stopWatchClaude({ ...fx.opt, timeoutMs: 40, pollMs: 5, onTrace: tr.onTrace })
            assert.strict.equal(s.ok, false)
            assert.strict.equal(s.state, 'timeout')
            assert.strict.equal(s.watcher.pid, process.pid)
            assert.ok(!fs.existsSync(fpStop()), 'the request is withdrawn')
            assert.ok(fs.existsSync(fpWatch()))
            assert.strict.deepEqual(tr.events.map((x) => x.type).filter((t) => t !== 'poll'), ['request', 'settle'])
            assert.ok(tr.events.filter((x) => x.type === 'poll').length >= 1)
        })

        it('the target process disappears while waiting: state gone, ok true, the request is withdrawn', async function() {
            let child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true, stdio: 'ignore' })
            kids.push(child)
            writeRec({ pid: child.pid })
            let s = await stopWatchClaude({
                ...fx.opt,
                pollMs: 10,
                timeoutMs: 30000,
                onTrace: (e) => {
                    if (e.type === 'request') {
                        child.kill()
                    }
                },
            })
            assert.strict.equal(s.state, 'gone')
            assert.strict.equal(s.ok, true)
            assert.strict.equal(s.watcher.pid, child.pid)
            assert.ok(!fs.existsSync(fpStop()))
        })

        it('an unparsable registry rejects (a watcher may be running), and no request is written', async function() {
            fs.mkdirSync(p.slotsRoot, { recursive: true })
            fs.writeFileSync(fpWatch(), '{broken')
            await assert.rejects(stopWatchClaude(fx.opt), /can not parse _watch\.json/)
            assert.ok(!fs.existsSync(fpStop()))
        })

        it('options: an unexpected timeoutMs or pollMs is treated as not given; a non-object opt rejects', async function() {
            for (let v of ['x', 0, -1, 1.5, 2 ** 31, true]) {
                assert.strict.deepEqual(await stopWatchClaude({ ...fx.opt, timeoutMs: v, pollMs: v }), { ok: true, state: 'none', watcher: null }, String(v))
            }
            await assert.rejects(stopWatchClaude([]), /invalid opt/)
        })

        it('polls every 200 ms by default (not in a tight loop) and numbers the polls from 1', async function() {
            writeRec()
            //等待由本案推進時鐘並記下所求之毫秒數: 真實時間下機器忙時計時器晚到, 500毫秒內可能只輪詢1次
            let realNow = Date.now
            let realSet = globalThis.setTimeout
            let base = realNow()
            let off = 0
            let waits = []
            let tr = recorder()
            Date.now = () => base + off
            globalThis.setTimeout = (fn, ms, ...args) => {
                waits.push(ms)
                off += ms
                return realSet(fn, 0, ...args)
            }
            try {
                let s = await stopWatchClaude({ ...fx.opt, timeoutMs: 500, onTrace: tr.onTrace })
                assert.strict.equal(s.state, 'timeout')
            }
            finally {
                Date.now = realNow
                globalThis.setTimeout = realSet
            }
            assert.strict.deepEqual(waits, [200, 200, 200])
            assert.strict.deepEqual(tr.events.filter((x) => x.type === 'poll').map((x) => x.n), [1, 2, 3])
        })

        it('a wait of exactly timeoutMs ends in timeout at once (the boundary is inclusive)', async function() {
            writeRec()
            let real = Date.now
            let base = real()
            let off = 0
            Date.now = () => base + off
            let tr = recorder()
            try {
                //每次檢查把時鐘撥到指定之已等待時間: 第1次99、第2次100(恰等於timeoutMs)、第3次101
                let s = await stopWatchClaude({
                    ...fx.opt,
                    timeoutMs: 100,
                    pollMs: 5,
                    onTrace: (e) => {
                        tr.onTrace(e)
                        if (e.type === 'poll') {
                            off = 98 + e.n
                        }
                    },
                })
                assert.strict.equal(s.state, 'timeout')
            }
            finally {
                Date.now = real
            }
            assert.strict.deepEqual(tr.events.filter((x) => x.type === 'poll').map((x) => x.n), [1, 2])
        })

        it('when the watcher has removed its registry, the request file is removed as well (state stopped)', async function() {
            writeRec()
            let s = await stopWatchClaude({
                ...fx.opt,
                pollMs: 5,
                onTrace: (e) => {
                    if (e.type === 'request') {
                        fs.rmSync(fpWatch())
                    }
                },
            })
            assert.strict.equal(s.state, 'stopped')
            assert.ok(!fs.existsSync(fpStop()), 'the request is not left behind')
        })

    })


    //以替身模擬檔案系統之錯誤(只換預設匯出之fs物件之方法, 每案結束還原); 替身只對指定路徑生效且設有次數上限, 超過即改走真實實作, 使被破壞之版本失敗(而非無窮空轉)
    describe('fs errors and fixed clock (guard, registry, requests)', function() {

        let info = { mode: 'forever', threshold: 99.5, intervalMs: 60000, log: '' }
        let errOf = (code) => Object.assign(new Error(`fake ${code}`), { code })
        let undos = []

        //patch, 換掉fs[name]為make(原函數)所回傳者, 回傳還原函數
        let patch = (name, make) => {
            let real = fs[name]
            fs[name] = make(real)
            let undo = () => {
                fs[name] = real
            }
            undos.push(undo)
            return undo
        }

        //countWaits, 計Atomics.wait(sleepSync之睡眠)被呼叫之次數
        let countWaits = (fun) => {
            let real = Atomics.wait
            let n = 0
            Atomics.wait = (...a) => {
                n++
                return real(...a)
            }
            try {
                fun()
            }
            finally {
                Atomics.wait = real
            }
            return n
        }

        //withClock, 暫時把Date.now固定為now(讀取逾maxCalls次即拋錯, 使「應立即結束而未結束」之空轉於有限步內現形), finally還原
        let withClock = (now, maxCalls, fun) => {
            let real = Date.now
            let calls = 0
            Date.now = () => {
                if (++calls > maxCalls) {
                    throw new Error('clock stub: too many reads')
                }
                return now
            }
            try {
                return fun()
            }
            finally {
                Date.now = real
            }
        }

        afterEach(function() {
            while (undos.length > 0) {
                undos.pop()()
            }
        })

        it('guard: an error that is not a busy code is thrown with a fixed message and the code, at the first try (never swallowed, never retried)', function() {
            let n = 0
            patch('mkdirSync', (real) => (f, ...a) => {
                if (String(f) === dirGuard() && n++ < 50) {
                    throw errOf('ENOSPC')
                }
                return real(f, ...a)
            })
            assert.throws(() => registerWatch(p, info, { guardWaitMs: 200 }), /^Error: can not create lock _watch\.lock \(code ENOSPC\)$/)
            assert.strict.equal(n, 1)
            assert.ok(!fs.existsSync(fpWatch()))
        })

        it('guard: a guard that was released between the failed creation and the check is taken again at once (no sleep, no error)', function() {
            let n = 0
            patch('mkdirSync', (real) => (f, ...a) => {
                if (String(f) === dirGuard() && n++ === 0) {
                    throw errOf('EEXIST')
                }
                return real(f, ...a)
            })
            let id = null
            let waits = countWaits(() => {
                id = registerWatch(p, info)
            })
            assert.strict.equal(waits, 0)
            assert.strict.equal(readWatchFile(p).startedAt, id.startedAt)
            assert.strict.equal(n, 2)
        })

        it('guard: a check of the guard that fails with a code that is not a busy code is thrown with a fixed message and the code', function() {
            fs.mkdirSync(dirGuard(), { recursive: true })
            let n = 0
            patch('statSync', (real) => (f, ...a) => {
                if (String(f) === dirGuard() && n++ < 50) {
                    throw errOf('EIO')
                }
                return real(f, ...a)
            })
            assert.throws(() => registerWatch(p, info, { guardWaitMs: 150 }), /^Error: can not stat lock _watch\.lock \(code EIO\)$/)
            assert.strict.equal(n, 1)
            assert.ok(fs.existsSync(dirGuard()), 'the guard of the other holder is kept')
        })

        it('guard: waiting for a busy guard sleeps between the attempts (no busy loop)', function() {
            fs.mkdirSync(dirGuard(), { recursive: true })
            let n = 0
            patch('mkdirSync', (real) => (f, ...a) => {
                if (String(f) === dirGuard()) {
                    n++
                }
                return real(f, ...a)
            })
            assert.throws(() => registerWatch(p, info, { guardWaitMs: 200 }), /^Error: lock busy: _watch\.lock$/)
            //每次稍候10至40毫秒: 200毫秒內至多約21次嘗試
            assert.ok(n >= 2 && n <= 30, `${n} attempts in 200 ms`)
        })

        //檢查鎖時之錯誤碼為占用類(如暫時被占用之EPERM)者視為占用: 稍候重試, 由等候上限決定放棄, 不當成無法查詢而拋錯
        it('guard: a check of the guard that fails with a busy code is retried, not thrown (the wait limit decides)', function() {
            fs.mkdirSync(dirGuard(), { recursive: true })
            let n = 0
            patch('statSync', (real) => (f, ...a) => {
                if (String(f) === dirGuard() && n++ === 0) {
                    throw errOf('EPERM')
                }
                return real(f, ...a)
            })
            assert.throws(() => registerWatch(p, info, { guardWaitMs: 150 }), /^Error: lock busy: _watch\.lock$/)
            assert.ok(n >= 2, `${n} checks of the guard`)
            assert.ok(fs.existsSync(dirGuard()), 'the guard of the other holder is kept')
        })

        //等候上限之界線: 已等滿(此處上限為0, 時鐘固定)即放棄, 含等號, 不再多睡一輪
        it('guard: the wait ends at once when the elapsed time equals the limit exactly (inclusive boundary, no further sleep)', function() {
            fs.mkdirSync(dirGuard(), { recursive: true })
            let now = Date.now()
            let err = null
            let waits = countWaits(() => {
                try {
                    withClock(now, 20, () => registerWatch(p, info, { guardWaitMs: 0 }))
                }
                catch (e) {
                    err = e
                }
            })
            assert.ok(err && /^Error: lock busy: _watch\.lock$/.test(String(err)), String(err))
            assert.strict.equal(waits, 0)
        })

        //殘留之界線: 與鎖同齡於殘留時間者尚非殘留(不含等號), 再老1毫秒才算
        it('guard: a guard exactly as old as the stale time is not stale yet (exclusive boundary); one ms older is reclaimed', function() {
            fs.mkdirSync(dirGuard(), { recursive: true })
            let sec = Math.floor(Date.now() / 1000) - 3600
            fs.utimesSync(dirGuard(), sec, sec)
            let m = fs.statSync(dirGuard()).mtimeMs
            let err = null
            withClock(m + 1000, 20, () => {
                try {
                    registerWatch(p, info, { guardStaleMs: 1000, guardWaitMs: 0 })
                }
                catch (e) {
                    err = e
                }
            })
            assert.ok(err && /^Error: lock busy: _watch\.lock$/.test(String(err)), String(err))
            assert.ok(fs.existsSync(dirGuard()), 'the guard is kept')
            let id = withClock(m + 1001, 60, () => registerWatch(p, info, { guardStaleMs: 1000, guardWaitMs: 0 }))
            assert.strict.equal(readWatchFile(p).startedAt, id.startedAt)
            assert.ok(!fs.existsSync(dirGuard()))
        })

        //稍候之長度為10毫秒加隨機0至29毫秒(10 + floor(隨機 * 30)): 隨機取兩端值
        it('guard: the pause between attempts is 10 ms plus a random 0 to 29 ms', function() {
            fs.mkdirSync(dirGuard(), { recursive: true })
            let ask = (rnd) => {
                let realWait = Atomics.wait
                let realRnd = Math.random
                let ms = []
                Atomics.wait = (...a) => {
                    ms.push(a[3])
                    return 'timed-out'
                }
                Math.random = () => rnd
                try {
                    assert.throws(() => registerWatch(p, info, { guardWaitMs: 20 }), /^Error: lock busy: _watch\.lock$/)
                }
                finally {
                    Atomics.wait = realWait
                    Math.random = realRnd
                }
                return [...new Set(ms)]
            }
            assert.strict.deepEqual(ask(0), [10])
            assert.strict.deepEqual(ask(0.9999999), [39])
        })

        //一個無法搬走之殘留鎖(改名一再失敗, 如被防毒或索引暫時占用)不得使取得者空轉: 受等候上限約束並於每次失敗後稍候
        it('guard: a stale guard that can not be moved away does not make the caller spin; it gives up with lock busy at the wait limit', function() {
            fs.mkdirSync(dirGuard(), { recursive: true })
            let old = new Date(Date.now() - 3600000)
            fs.utimesSync(dirGuard(), old, old)
            let n = 0
            patch('renameSync', (real) => (a, b) => {
                if (String(a) === dirGuard() && n++ < 20000) {
                    throw errOf('EPERM')
                }
                return real(a, b)
            })
            let t0 = Date.now()
            assert.throws(() => registerWatch(p, info, { guardWaitMs: 150 }), /^Error: lock busy: _watch\.lock$/)
            assert.ok(Date.now() - t0 < 5000, `${Date.now() - t0} ms`)
            assert.ok(n >= 2 && n <= 60, `${n} attempts to move the guard in 150 ms`)
            assert.ok(fs.existsSync(dirGuard()), 'the guard is still there (nobody could move it)')
        })

        //標記與鎖(h): 兩方同時判定殘留時, 搬走者須核對搬走之物即判定時所見者, 不同即放回(不誤收他方剛取得之鎖)
        it('guard: a stale guard whose moved copy is not the one judged stale (changed in between) is put back, then reclaimed on the next round', function() {
            fs.mkdirSync(dirGuard(), { recursive: true })
            let old = new Date(Date.now() - 3600000)
            fs.utimesSync(dirGuard(), old, old)
            let moves = []
            let statMoved = 0
            patch('renameSync', (real) => (a, b) => {
                if (path.basename(String(a)).startsWith('_watch.lock')) {
                    moves.push([path.basename(String(a)).replace(/-[^-]+-[^-]+$/, '-X'), path.basename(String(b)).replace(/-[^-]+-[^-]+$/, '-X')])
                }
                return real(a, b)
            })
            patch('statSync', (real) => (f, ...a) => {
                let st = real(f, ...a)
                //第一次查被搬走者: 回報修改時間已不同(他方於判定與搬走之間更新了鎖)
                if (path.basename(String(f)).startsWith('_watch.lock.stale-') && statMoved++ === 0) {
                    return { mtimeMs: st.mtimeMs + 5000 }
                }
                return st
            })
            let id = registerWatch(p, info, { guardWaitMs: 3000 })
            assert.strict.equal(readWatchFile(p).startedAt, id.startedAt)
            assert.strict.deepEqual(moves, [['_watch.lock', '_watch.lock.stale-X'], ['_watch.lock.stale-X', '_watch.lock'], ['_watch.lock', '_watch.lock.stale-X']])
            assert.strict.equal(statMoved, 2)
            assert.ok(!fs.existsSync(dirGuard()))
            assert.strict.deepEqual(fs.readdirSync(p.slotsRoot).filter((f) => f.startsWith('_watch.lock')), [])
        })

        it('guard: a guard taken over by another holder while the record was being written (held over the stale time) is not removed on release; an untouched guard is removed', function() {
            let taken = 0
            let newer = new Date(Date.now() + 5000)
            let undo = patch('renameSync', (real) => (a, b) => {
                let r = real(a, b)
                if (String(b) === fpWatch() && taken++ === 0) {
                    fs.rmdirSync(dirGuard())
                    fs.mkdirSync(dirGuard())
                    fs.utimesSync(dirGuard(), newer, newer)
                }
                return r
            })
            let id = registerWatch(p, info)
            assert.strict.equal(taken, 1, 'the takeover happened inside the critical section')
            assert.strict.equal(readWatchFile(p).startedAt, id.startedAt)
            assert.ok(fs.existsSync(dirGuard()), 'the guard of the new holder is kept')
            undo()
            fs.rmdirSync(dirGuard())
            assert.strict.equal(heartbeatWatch(p, id, info), true)
            assert.ok(!fs.existsSync(dirGuard()), 'a guard that is still ours is removed')
        })

        it('guard: when the time of a guard just taken can not be read, the guard is still removed on release', function() {
            let n = 0
            patch('statSync', (real) => (f, ...a) => {
                if (String(f) === dirGuard()) {
                    n++
                    throw errOf('EBUSY')
                }
                return real(f, ...a)
            })
            registerWatch(p, info, { guardWaitMs: 200 })
            assert.strict.equal(n, 1, 'only the read right after taking the guard')
            assert.ok(!fs.existsSync(dirGuard()))
        })

        //持續得占用類錯誤碼而資料夾並不存在(槽位根不可寫等): 不得空轉, 每次重試之間讓出, 到等候上限以固定訊息拒絕並帶該錯誤碼; 替身之上限只供被破壞之版本結束
        it('guard: creating the guard keeps failing with a busy code while the folder does not exist: it gives up at the wait limit with a fixed message and the code, sleeping between the attempts', function() {
            for (let code of ['EPERM', 'EACCES', 'EBUSY']) {
                let n = 0
                let undo = patch('mkdirSync', (real) => (f, ...a) => {
                    if (String(f) === dirGuard() && n++ < 20000) {
                        throw errOf(code)
                    }
                    return real(f, ...a)
                })
                let waits = countWaits(() => {
                    assert.throws(() => registerWatch(p, info, { guardWaitMs: 150 }), { message: `can not create lock _watch.lock (code ${code})` })
                })
                undo()
                assert.ok(n >= 2 && n <= 30, `${code}: ${n} attempts in 150 ms`)
                assert.strict.equal(waits, n - 1, code)
                assert.strict.deepEqual([fs.existsSync(dirGuard()), fs.existsSync(fpWatch())], [false, false], code)
            }
            //其間恢復者照常取得
            let n = 0
            patch('mkdirSync', (real) => (f, ...a) => {
                if (String(f) === dirGuard() && n++ < 2) {
                    throw errOf('EPERM')
                }
                return real(f, ...a)
            })
            let id = registerWatch(p, info)
            assert.strict.equal(readWatchFile(p).startedAt, id.startedAt)
            assert.strict.equal(n, 3)
        })

        it('guard: "exists" on creation and "missing" on the check over and over (a dead link), or a stale guard that is back after every removal: at most 3 retries at once, then it waits and gives up with lock busy at the limit', function() {
            let old = new Date(Date.now() - 3600000)
            for (let back of [false, true]) {
                let n = 0
                let undo = patch('mkdirSync', (real) => (f, ...a) => {
                    if (String(f) === dirGuard() && n++ < 2000) {
                        if (back) {
                            real(f, { recursive: true })
                            fs.utimesSync(f, old, old)
                        }
                        throw errOf('EEXIST')
                    }
                    return real(f, ...a)
                })
                let waits = countWaits(() => {
                    assert.throws(() => registerWatch(p, info, { guardWaitMs: 150 }), { message: 'lock busy: _watch.lock' })
                })
                undo()
                assert.ok(n >= 4 && n <= 40, `${back}: ${n} attempts in 150 ms`)
                assert.strict.equal(waits, n - 1 - 3, String(back))
                fs.rmSync(dirGuard(), { recursive: true, force: true })
            }
        })

        it('guard: a check or a removal that fails on release is retried and no guard is left; when the check keeps failing the guard is removed only within the stale time (nobody else may have it)', function() {
            //run, 使釋放時對互斥資料夾之method失敗times次(statSync之第1次為取得後之查詢, 不計); 回傳是否留下互斥
            let run = (method, times, o = {}) => {
                let n = method === 'statSync' ? -1 : 0
                let undo = patch(method, (real) => (f, ...a) => {
                    if (String(f) === dirGuard() && ++n > 0 && n <= times) {
                        throw errOf('EPERM')
                    }
                    return real(f, ...a)
                })
                let id = registerWatch(p, info, o)
                undo()
                assert.strict.equal(readWatchFile(p).startedAt, id.startedAt)
                assert.ok(n >= 2 && n <= 10, `${method}: ${n} calls on release`)
                let kept = fs.existsSync(dirGuard())
                fs.rmSync(dirGuard(), { recursive: true, force: true })
                fs.rmSync(fpWatch())
                return kept
            }
            assert.strict.deepEqual([run('statSync', 1), run('rmSync', 1), run('statSync', Infinity), run('statSync', Infinity, { guardStaleMs: 0 }), run('rmSync', Infinity)], [false, false, false, true, true])
        })

        it('reading the registry: a read error that is not "missing" is retried 3 times with a pause (4 reads) and then thrown with a fixed message and the code', function() {
            fs.mkdirSync(p.slotsRoot, { recursive: true })
            fs.writeFileSync(fpWatch(), JSON.stringify(recOf()))
            let n = 0
            patch('readFileSync', (real) => (f, ...a) => {
                if (String(f) === fpWatch()) {
                    n++
                    throw errOf('EBUSY')
                }
                return real(f, ...a)
            })
            let t0 = Date.now()
            assert.throws(() => readWatchFile(p), /^Error: can not read _watch\.json \(code EBUSY\)$/)
            let dt = Date.now() - t0
            assert.strict.equal(n, 4)
            assert.ok(dt >= 100, `3 pauses of 50 ms took ${dt} ms`)
        })

        it('reading the registry: content that can not be parsed is read 4 times (3 retries with a pause) and then thrown; a half written file read well on the retry is accepted', function() {
            fs.mkdirSync(p.slotsRoot, { recursive: true })
            fs.writeFileSync(fpWatch(), '{broken')
            let n = 0
            let undo = patch('readFileSync', (real) => (f, ...a) => {
                if (String(f) === fpWatch()) {
                    n++
                }
                return real(f, ...a)
            })
            let t0 = Date.now()
            assert.throws(() => readWatchFile(p), /^Error: can not parse _watch\.json, delete it if no watcher is running$/)
            let dt = Date.now() - t0
            assert.strict.equal(n, 4)
            assert.ok(dt >= 100, `3 pauses of 50 ms took ${dt} ms`)
            undo()

            //寫到一半: 前2次讀到殘缺內容, 第3次讀到完整內容
            fs.writeFileSync(fpWatch(), JSON.stringify(recOf()))
            let m = 0
            patch('readFileSync', (real) => (f, ...a) => {
                if (String(f) === fpWatch() && m++ < 2) {
                    return '{"pid":'
                }
                return real(f, ...a)
            })
            assert.strict.equal(readWatchFile(p).pid, process.pid)
            assert.strict.equal(m, 3)
        })

        it('isLive: a heartbeat exactly 3 x interval + 60 s old is still live, 1 ms older is not; a dead pid is never live', function() {
            let rec = recOf({ intervalMs: 1000, heartbeatAt: '2026-12-13T00:00:00.000Z' })
            let at = Date.parse(rec.heartbeatAt)
            assert.strict.equal(watchMod.isLive(rec, at + 63000), true)
            assert.strict.equal(watchMod.isLive(rec, at + 63001), false)
            assert.strict.equal(watchMod.isLive({ ...rec, pid: deadPid() }, at), false)
        })

        it('unregister: a file that is already gone is a success after one try; a busy file is retried until it works; at most 10 retries; any other error is thrown at once', function() {
            let id = registerWatch(p, info)

            //已不存在(他方先刪)
            let n = 0
            let undo = patch('unlinkSync', (real) => (f, ...a) => {
                if (String(f) === fpWatch() && n++ < 50) {
                    throw errOf('ENOENT')
                }
                return real(f, ...a)
            })
            assert.strict.equal(unregisterWatch(p, id), true)
            assert.strict.equal(n, 1)
            undo()

            //被占用2次後成功
            n = 0
            undo = patch('unlinkSync', (real) => (f, ...a) => {
                if (String(f) === fpWatch() && n++ < 2) {
                    throw errOf('EBUSY')
                }
                return real(f, ...a)
            })
            assert.strict.equal(unregisterWatch(p, id), true)
            assert.strict.equal(n, 3)
            assert.ok(!fs.existsSync(fpWatch()))
            undo()

            //一直被占用: 重試10次後(共11次嘗試)拋錯
            id = registerWatch(p, info)
            n = 0
            undo = patch('unlinkSync', (real) => (f, ...a) => {
                if (String(f) === fpWatch() && n++ < 100) {
                    throw errOf('EBUSY')
                }
                return real(f, ...a)
            })
            assert.throws(() => unregisterWatch(p, id), /^Error: can not remove _watch\.json \(code EBUSY\)$/)
            assert.strict.equal(n, 11)
            undo()

            //非占用類之錯誤: 不重試
            n = 0
            undo = patch('unlinkSync', (real) => (f, ...a) => {
                if (String(f) === fpWatch() && n++ < 100) {
                    throw errOf('EIO')
                }
                return real(f, ...a)
            })
            assert.throws(() => unregisterWatch(p, id), /^Error: can not remove _watch\.json \(code EIO\)$/)
            assert.strict.equal(n, 1)
            assert.ok(!fs.existsSync(dirGuard()), 'the guard is released after every failure')
        })

        it('removeStopRequest: a request that can not be deleted is reported as not removed and stays', function() {
            fs.mkdirSync(p.slotsRoot, { recursive: true })
            let id = { pid: process.pid, startedAt: iso() }
            fs.writeFileSync(fpStop(), JSON.stringify(id))
            let undo = patch('unlinkSync', (real) => (f, ...a) => {
                if (String(f) === fpStop()) {
                    throw errOf('EPERM')
                }
                return real(f, ...a)
            })
            assert.strict.equal(removeStopRequest(p, id), false)
            undo()
            assert.ok(fs.existsSync(fpStop()))
            assert.strict.equal(removeStopRequest(p, id), true)
        })

    })

})
