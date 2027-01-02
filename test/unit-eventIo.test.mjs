import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import assert from 'assert'
import mqtt from 'mqtt'
import * as common from '../src/eventCommon.mjs'
import { writeTextAtomic } from '../src/claudeStore.mjs'
import { writeInbox, listInbox, readNotified, dueEvents, markNotified, acquireTargetLock, acquireTargetLockHandover } from '../src/eventInbox.mjs'
import { readOwner, claimOwner, releaseOwner } from '../src/eventOwner.mjs'
import { waitEvent, streamEvent, closeTarget } from '../src/eventWait.mjs'
import { runHook } from '../src/eventHook.mjs'
import { eventSend } from '../src/eventSend.mjs'
import { withTimeout, clearBounded } from '../src/eventClient.mjs'
import { createEventFixture, getFreePort, sleep, waitFor } from './tools/eventFixture.mjs'
import { sysErr, createStubs, holdFile } from './tools/faultFixture.mjs'


//事件類讀寫本機檔之失敗處置(R15): 「不存在」「毀損」「讀不到」分辨, 讀不到者不得當成不存在或空、不得覆寫; 對象鎖之心跳容許一時讀不到; 原子寫入於占用時重試
//common以命名空間匯入: 本輪新增之函數於改前之src不存在時, 只使用到它之案轉紅

let { getEventPaths, writeFileAtomic, prepareEventToken } = common

let fx = null
let paths = null
let stubs = null

//mkEv, 造一則合法事件(時間與內容逐則相異)
let mkEv = (n, o = {}) => ({ id: `ev${n}`, target: 'alpha', type: 'test', source: `src${n}`, time: `2026-12-17T01:00:0${n}.000Z`, content: `內容${n}`, meta: null, ...o })

let ids = (list) => list.map((x) => (x.ev ? x.ev.id : x.id))

let read = (fp) => fs.readFileSync(fp, 'utf8')

let put = (fp, text) => {
    fs.mkdirSync(path.dirname(fp), { recursive: true })
    fs.writeFileSync(fp, text)
}

//failRead, 使讀取fp者拋出系統錯誤(code)共times次; 回傳{ n }為已失敗之次數
let failRead = (fp, code, times = Infinity) => {
    let c = { n: 0 }
    let orig = stubs.stub(fs, 'readFileSync', (f, ...args) => {
        if (path.resolve(String(f)) === path.resolve(fp) && c.n < times) {
            c.n++
            throw sysErr(code)
        }
        return orig(f, ...args)
    })
    return c
}

//isIo, 是否為讀寫本機檔失敗之固定訊息(含錯誤碼, 不含路徑)
let isIo = (code, re) => (err) => {
    assert.strictEqual(err.name, 'EventError')
    assert.strictEqual(err.code, 'EVENT_IO')
    assert.match(err.message, re)
    assert.ok(err.message.includes(`code ${code}`), err.message)
    assert.ok(!err.message.includes('SENTINEL-PATH') && !err.message.includes(fx.root), err.message)
    return true
}


describe('unit-eventIo', function() {
    this.timeout(60000)

    beforeEach(() => {
        fx = createEventFixture('io')
        paths = getEventPaths({ eventRoot: fx.eventRoot })
        stubs = createStubs()
    })

    afterEach(async () => {
        stubs.restore()
        await fx.cleanup()
    })

    describe('讀JSON之狀態', () => {
        let isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

        it('readJsonState: 不存在、毀損(空檔、截斷、內容不合格)、讀不到(資料夾、占用)、可讀(含BOM)各為一種狀態; 非ok者value為null', () => {
            let fp = path.join(fx.root, 'a.json')
            let table = [
                [null, 'missing', null],
                ['', 'corrupt', null],
                ['{"a":1', 'corrupt', null],
                ['[1]', 'corrupt', null],
                ['null', 'corrupt', null],
                ['"x"', 'corrupt', null],
                ['{"a":1}', 'ok', { a: 1 }],
                ['\u{FEFF}{"a":2}', 'ok', { a: 2 }],
            ]
            for (let [text, state, value] of table) {
                if (text !== null) {
                    fs.writeFileSync(fp, text)
                }
                let r = common.readJsonState(fp, isObj)
                assert.deepStrictEqual(r, { state, value, code: state === 'missing' ? 'ENOENT' : '' }, String(text)) //無系統錯誤碼者為空字串
            }
            let r = common.readJsonState(fx.root, isObj)
            assert.deepStrictEqual(r, { state: 'unreadable', value: null, code: 'EISDIR' })
            failRead(fp, 'EBUSY')
            assert.deepStrictEqual(common.readJsonState(fp, isObj), { state: 'unreadable', value: null, code: 'EBUSY' })
        })

        it('readJsonState: 上層是檔案者為不存在(系統回ENOENT或ENOTDIR皆同); 路徑無效者為讀不到, 不當成不存在', () => {
            let fp = path.join(fx.root, 'a.json')
            fs.writeFileSync(fp, '{}')
            let r = common.readJsonState(path.join(fp, 'b.json'), isObj)
            assert.deepStrictEqual([r.state, r.value], ['missing', null])
            failRead(fp, 'ENOTDIR')
            assert.deepStrictEqual(common.readJsonState(fp, isObj), { state: 'missing', value: null, code: 'ENOTDIR' })
            for (let v of ['', 'a\0b', null, undefined, 5]) {
                assert.deepStrictEqual(common.readJsonState(v, isObj), { state: 'unreadable', value: null, code: '' }, String(v))
            }
        })

        it('readJsonRetry: 一時讀不到者以非阻塞等待重試而讀得; 持續讀不到者約2.5秒後回unreadable; 不存在與毀損者不等', async () => {
            let fp = path.join(fx.root, 'a.json')
            let waits = []
            let orig = stubs.stub(globalThis, 'setTimeout', (fn, w, ...args) => {
                waits.push(w)
                return orig(fn, w, ...args)
            })
            assert.strictEqual((await common.readJsonRetry(fp, isObj)).state, 'missing')
            fs.writeFileSync(fp, '{')
            assert.strictEqual((await common.readJsonRetry(fp, isObj)).state, 'corrupt')
            assert.deepStrictEqual(waits, [], '不等待')
            stubs.restore()
            fs.writeFileSync(fp, '{"a":3}')
            let c = failRead(fp, 'EBUSY', 3)
            assert.deepStrictEqual((await common.readJsonRetry(fp, isObj)).value, { a: 3 })
            assert.strictEqual(c.n, 3)
            stubs.restore()

            let fires = 0
            let timer = setInterval(() => {
                fires++
            }, 50)
            failRead(fp, 'EPERM')
            let t0 = Date.now()
            let r = await common.readJsonRetry(fp, isObj)
            let ms = Date.now() - t0
            clearInterval(timer)
            assert.deepStrictEqual(r, { state: 'unreadable', value: null, code: 'EPERM' })
            assert.ok(ms >= 2400 && ms < 10000, `ms=${ms}`)
            assert.ok(fires >= 10, `等待期間事件迴圈照常, fires=${fires}`)
        })
    })

    it('讀不到者之重試: 每0.2秒一次, 未滿2.5秒續試, 恰滿即止', async () => {
        let fp = path.join(fx.root, 'a.json')
        fs.writeFileSync(fp, '{}')
        let clock = Date.now()
        let steps = [2499, 1, 5000]
        let n = 0
        stubs.stub(Date, 'now', () => clock)
        let orig = stubs.stub(fs, 'readFileSync', (f, ...args) => {
            if (String(f) === fp) {
                clock += steps[n]
                n++
                throw sysErr('EBUSY')
            }
            return orig(f, ...args)
        })
        let waits = []
        let origTimer = stubs.stub(globalThis, 'setTimeout', (fn, ms, ...args) => {
            waits.push(ms)
            return origTimer(fn, ms, ...args)
        })
        let r = await common.readJsonRetry(fp, () => true)
        stubs.restore()
        assert.deepStrictEqual([r.state, n, waits], ['unreadable', 2, [200]])
    })

    describe('對象鎖之心跳', () => {
        let STALE = 30000
        let tick = null
        let clock = 0
        let stopped = 0

        //openLock, 取得鎖並攔下心跳計時器(tick()即執行一次)與時刻(clock)
        let openLock = (o = {}) => {
            clock = Date.now()
            stopped = 0
            stubs.stub(Date, 'now', () => clock)
            stubs.stub(globalThis, 'setInterval', (fn) => {
                tick = fn
                return { id: 'beat' }
            })
            stubs.stub(globalThis, 'clearInterval', (t) => {
                stopped += t?.id === 'beat' ? 1 : 0
            })
            let lock = acquireTargetLock(paths, 'alpha', { staleMs: STALE, ...o })
            assert.strictEqual(lock.busy, false)
            return lock
        }

        //beatAt, 時刻推進ms後執行一次心跳
        let beatAt = (ms) => {
            clock += ms
            tick()
        }

        it('讀鎖檔一次失敗後恢復: 不判定被接手, 其後照常更新鎖檔時間; 容許時間自最近一次成功起算', () => {
            let lock = openLock()
            let fp = paths.lockFile('alpha')
            let old = new Date(clock - 20000)
            fs.utimesSync(fp, old, old)
            failRead(fp, 'EBUSY', 1)
            beatAt(5000)
            assert.strictEqual(lock.isCompromised(), false, '一次失敗')
            assert.ok(Math.abs(fs.statSync(fp).mtimeMs - old.getTime()) < 5, '讀不到時不更新鎖檔時間')
            beatAt(5000)
            assert.strictEqual(lock.isCompromised(), false)
            assert.ok(fs.statSync(fp).mtimeMs > old.getTime() + 10000, '恢復後更新鎖檔時間')
            failRead(fp, 'EBUSY')
            beatAt(STALE / 2 - 1)
            assert.strictEqual(lock.isCompromised(), false, '自最近一次成功起未滿一半')
            assert.strictEqual(stopped, 0)
            beatAt(1)
            assert.strictEqual(lock.isCompromised(), true, '自最近一次成功起滿一半')
            assert.strictEqual(stopped, 1, '判定後停止心跳')
        })

        it('持續讀不到或毀損: 未滿staleMs之一半不判定, 滿一半即判定', () => {
            let cases = {
                讀不到: () => failRead(paths.lockFile('alpha'), 'EPERM'),
                空檔: () => fs.writeFileSync(paths.lockFile('alpha'), ''),
                截斷: () => fs.writeFileSync(paths.lockFile('alpha'), '{"pid":1,"ow'),
                非物件: () => fs.writeFileSync(paths.lockFile('alpha'), '[]'),
                更新不了時間: () => stubs.stub(fs, 'utimesSync', () => {
                    throw sysErr('EPERM')
                }),
            }
            for (let [name, make] of Object.entries(cases)) {
                let lock = openLock()
                make()
                beatAt(1)
                assert.strictEqual(lock.isCompromised(), false, `${name}: 首次`)
                beatAt(STALE / 2 - 2)
                assert.strictEqual(lock.isCompromised(), false, `${name}: 差1毫秒滿一半`)
                beatAt(1)
                assert.strictEqual(lock.isCompromised(), true, `${name}: 滿一半`)
                stubs.restore()
                fs.rmSync(paths.lockFile('alpha'), { force: true })
            }
        })

        it('鎖檔屬他人、已不存在(含更新時間時才消失): 立即判定', () => {
            let cases = {
                他人: () => fs.writeFileSync(paths.lockFile('alpha'), JSON.stringify({ pid: process.pid, owner: 'other' })),
                無owner: () => fs.writeFileSync(paths.lockFile('alpha'), '{}'),
                不存在: () => fs.rmSync(paths.lockFile('alpha')),
                更新時消失: () => stubs.stub(fs, 'utimesSync', () => {
                    throw sysErr('ENOENT')
                }),
            }
            for (let [name, make] of Object.entries(cases)) {
                let lock = openLock()
                make()
                beatAt(1)
                assert.strictEqual(lock.isCompromised(), true, name)
                assert.strictEqual(stopped, 1, name)
                stubs.restore()
                fs.rmSync(paths.lockFile('alpha'), { force: true })
            }
        })

        it('真實持檔: 他行程不共用地開著鎖檔期間心跳連續失敗亦不判定, 釋放後恢復更新', async () => {
            let lock = acquireTargetLock(paths, 'alpha', { staleMs: 40000, heartbeatMs: 50 })
            let fp = paths.lockFile('alpha')
            let fails = 0
            let orig = stubs.stub(fs, 'readFileSync', (f, ...args) => {
                try {
                    return orig(f, ...args)
                }
                catch (err) {
                    fails += String(f) === fp ? 1 : 0
                    throw err
                }
            })
            let release = await holdFile(fp)
            await waitFor(() => fails >= 3, 15000, '心跳讀不到3次')
            assert.strictEqual(lock.isCompromised(), false)
            await release()
            let t = Date.now()
            await waitFor(() => fs.statSync(fp).mtimeMs > t, 15000, '恢復更新')
            assert.strictEqual(lock.isCompromised(), false)
            lock.release()
            assert.strictEqual(fs.existsSync(fp), false)
        })

        it('交接請求一時讀不到或毀損者本次不交接, 下次心跳讀得到即交接(一次)', () => {
            let n = 0
            openLock({ onHandover: () => n++ })
            let owner = JSON.parse(read(paths.lockFile('alpha'))).owner
            let fp = paths.handoverFile('alpha')
            fs.writeFileSync(fp, '{')
            beatAt(1)
            fs.writeFileSync(fp, JSON.stringify({ holder: owner, by: process.pid }))
            failRead(fp, 'EBUSY', 1)
            beatAt(1)
            assert.strictEqual(n, 0)
            beatAt(1)
            beatAt(1)
            assert.strictEqual(n, 1)
        })

        it('請求交接者之行程存活與否查詢不了(未知錯誤)者視為存活', () => {
            let n = 0
            openLock({ onHandover: () => n++ })
            let owner = JSON.parse(read(paths.lockFile('alpha'))).owner
            fs.writeFileSync(paths.handoverFile('alpha'), JSON.stringify({ holder: owner, by: 4321 }))
            stubs.stub(process, 'kill', () => {
                throw sysErr('EUNKNOWN')
            })
            beatAt(1)
            assert.strictEqual(n, 1)
        })
    })

    describe('對象鎖之取得、釋放與交接', () => {
        it('釋放: 確認屬自己者刪除; 讀不到、毀損或屬他人者不刪; 刪不掉者不拋錯', () => {
            let fp = paths.lockFile('alpha')
            acquireTargetLock(paths, 'alpha').release()
            assert.strictEqual(fs.existsSync(fp), false)

            let lock = acquireTargetLock(paths, 'alpha')
            failRead(fp, 'EBUSY')
            lock.release()
            stubs.restore()
            assert.strictEqual(fs.existsSync(fp), true, '讀不到')
            fs.rmSync(fp)

            for (let text of ['', '[]', JSON.stringify({ owner: 'other' })]) {
                lock = acquireTargetLock(paths, 'alpha')
                fs.writeFileSync(fp, text)
                lock.release()
                assert.strictEqual(read(fp), text)
                fs.rmSync(fp)
            }

            lock = acquireTargetLock(paths, 'alpha')
            stubs.stub(fs, 'rmSync', () => {
                throw sysErr('EPERM')
            })
            lock.release()
            stubs.restore()
            assert.strictEqual(fs.existsSync(fp), true)
        })

        it('持有者行程之存活查詢得未知錯誤者視為存活(busy), 只有確知不存在者才接手', () => {
            let fp = paths.lockFile('alpha')
            put(fp, JSON.stringify({ pid: 4321, owner: 'h1' }))
            stubs.stub(process, 'kill', () => {
                throw sysErr('EUNKNOWN')
            })
            assert.deepStrictEqual(acquireTargetLock(paths, 'alpha'), { busy: true, holder: { pid: 4321, owner: 'h1' } })
            stubs.restore()
            stubs.stub(process, 'kill', () => {
                throw sysErr('ESRCH')
            })
            assert.strictEqual(acquireTargetLock(paths, 'alpha').busy, false)
        })

        it('他人之鎖檔讀不到或毀損者只依時間: 新者為busy(holder為null), 逾staleMs者接手', () => {
            let fp = paths.lockFile('alpha')
            let make = {
                毀損: () => put(fp, '{"pid":'),
                讀不到: () => {
                    put(fp, JSON.stringify({ pid: process.pid, owner: 'h1' }))
                    failRead(fp, 'EBUSY')
                },
            }
            for (let [name, fun] of Object.entries(make)) {
                fun()
                assert.deepStrictEqual(acquireTargetLock(paths, 'alpha'), { busy: true, holder: null }, name)
                let old = new Date(Date.now() - 60000)
                fs.utimesSync(fp, old, old)
                let lock = acquireTargetLock(paths, 'alpha')
                assert.strictEqual(lock.busy, false, name)
                stubs.restore()
                assert.strictEqual(JSON.parse(read(fp)).pid, process.pid, name)
                assert.deepStrictEqual(fs.readdirSync(paths.lockRoot), ['alpha.lock'], `${name}: 移開之檔已清除`)
                lock.release()
            }
        })

        it('接手毀損之殘留鎖時, 移開者已換成他方新建之鎖(可讀或仍毀損)則放回, 不刪他方之鎖', () => {
            let fp = paths.lockFile('alpha')
            for (let fresh of [JSON.stringify({ pid: process.pid, owner: 'new' }), '{"pid":']) {
                put(fp, '')
                let old = new Date(Date.now() - 60000)
                fs.utimesSync(fp, old, old)
                let orig = stubs.stub(fs, 'renameSync', (a, b) => {
                    if (a === fp && String(b).includes('.stale-')) {
                        fs.rmSync(fp)
                        fs.writeFileSync(fp, fresh)
                        stubs.restore()
                    }
                    return orig(a, b)
                })
                assert.strictEqual(acquireTargetLock(paths, 'alpha').busy, true, fresh)
                assert.strictEqual(read(fp), fresh)
                assert.deepStrictEqual(fs.readdirSync(paths.lockRoot), ['alpha.lock'])
                fs.rmSync(fp)
            }
        })

        it('接手毀損之殘留鎖時, 移開者為同一檔而時間已更新(持有者仍在寫)則放回', () => {
            let fp = paths.lockFile('alpha')
            put(fp, '{"pid":')
            let old = new Date(Date.now() - 60000)
            fs.utimesSync(fp, old, old)
            let orig = stubs.stub(fs, 'renameSync', (a, b) => {
                if (a === fp && String(b).includes('.stale-')) {
                    let now = new Date()
                    fs.utimesSync(fp, now, now)
                    stubs.restore()
                }
                return orig(a, b)
            })
            assert.deepStrictEqual(acquireTargetLock(paths, 'alpha'), { busy: true, holder: null })
            assert.strictEqual(read(fp), '{"pid":')
            assert.deepStrictEqual(fs.readdirSync(paths.lockRoot), ['alpha.lock'])
        })

        it('接手殘留鎖時, 移開者讀得到且持有者識別相同即為所見之鎖(不因鎖檔時間於移開前剛更新而放回)', () => {
            let fp = paths.lockFile('alpha')
            put(fp, JSON.stringify({ pid: process.pid, owner: 'h1' }))
            let old = new Date(Date.now() - 60000)
            fs.utimesSync(fp, old, old)
            let orig = stubs.stub(fs, 'renameSync', (a, b) => {
                if (a === fp && String(b).includes('.stale-')) {
                    let now = new Date()
                    fs.utimesSync(fp, now, now)
                    stubs.restore()
                }
                return orig(a, b)
            })
            let lock = acquireTargetLock(paths, 'alpha')
            assert.strictEqual(lock.busy, false)
            assert.notStrictEqual(JSON.parse(read(fp)).owner, 'h1')
            assert.deepStrictEqual(fs.readdirSync(paths.lockRoot), ['alpha.lock'])
            lock.release()
        })

        it('等候交接: 每次再取鎖前依pollMs非阻塞等候(預設0.2秒), 至逾時為止, 不空轉', async () => {
            let holder = acquireTargetLock(paths, 'alpha')
            let waits = []
            //時鐘由本案推進, 次數不受機器負載影響: 每次等候推進所等之毫秒(實際只讓出一次), 每讀一次推進1毫秒(不等候而空轉者亦會至逾時而結束)
            let clock = Date.now()
            stubs.stub(Date, 'now', () => (clock += 1))
            let orig = stubs.stub(globalThis, 'setTimeout', (fn, ms, ...args) => {
                waits.push(ms)
                clock += ms
                return orig(fn, 0, ...args)
            })
            let run = async (o) => {
                waits = []
                let r = await acquireTargetLockHandover(paths, 'alpha', {}, o)
                assert.strictEqual(r.busy, true)
                return waits
            }
            let a = await run({ timeoutMs: 400, pollMs: 60 })
            assert.deepStrictEqual([...new Set(a)], [60])
            assert.ok(a.length >= 2 && a.length <= 7, `等候${a.length}次`)
            assert.deepStrictEqual([...new Set(await run({ timeoutMs: 300 }))], [200])
            stubs.restore()
            holder.release()
        })

        it('交接請求之收尾: 屬自己者刪除; 讀不到、毀損或屬他人者留下(可能為他方之請求)', async () => {
            let fp = paths.handoverFile('alpha')
            let holder = acquireTargetLock(paths, 'alpha')
            let ask = () => acquireTargetLockHandover(paths, 'alpha', {}, { timeoutMs: 150, pollMs: 20 })
            assert.strictEqual((await ask()).busy, true)
            assert.strictEqual(fs.existsSync(fp), false, '屬自己')

            let c = failRead(fp, 'EBUSY')
            await ask()
            stubs.restore()
            assert.strictEqual(c.n, 1)
            assert.strictEqual(JSON.parse(read(fp)).by, process.pid, '讀不到')

            for (let text of ['{', JSON.stringify({ holder: 'x', by: process.pid }), JSON.stringify({ holder: JSON.parse(read(paths.lockFile('alpha'))).owner, by: 1 })]) {
                let pm = ask()
                await sleep(60)
                fs.writeFileSync(fp, text)
                await pm
                assert.strictEqual(read(fp), text)
            }
            holder.release()
        })
    })

    describe('收件匣與已通知紀錄', () => {
        it('收件匣讀不到者拋EVENT_IO(不當成沒有事件); 不存在者為空', () => {
            assert.deepStrictEqual(listInbox(paths, 'alpha'), [])
            writeInbox(paths, 'alpha', mkEv(1))
            let orig = stubs.stub(fs, 'readdirSync', (d, ...args) => {
                if (d === paths.inboxDir('alpha')) {
                    throw sysErr('EPERM')
                }
                return orig(d, ...args)
            })
            assert.throws(() => listInbox(paths, 'alpha'), isIo('EPERM', /^對象 alpha 之收件匣讀不到/))
            assert.throws(() => dueEvents(paths, 'alpha', { remindMs: 1000, now: 1 }), isIo('EPERM', /收件匣讀不到/))
        })

        it('單一事件檔讀不到者只略過該則且檔案不動, 恢復後再列出; 內容id與檔名不符者不列', () => {
            writeInbox(paths, 'alpha', mkEv(1))
            writeInbox(paths, 'alpha', mkEv(2))
            put(path.join(paths.inboxDir('alpha'), 'ev3.json'), JSON.stringify(mkEv(4)))
            failRead(path.join(paths.inboxDir('alpha'), 'ev1.json'), 'EBUSY')
            assert.deepStrictEqual(ids(listInbox(paths, 'alpha')), ['ev2'])
            stubs.restore()
            assert.deepStrictEqual(ids(listInbox(paths, 'alpha')), ['ev1', 'ev2'])
        })

        it('已通知紀錄: 不存在或毀損者為空; 讀不到者readNotified、dueEvents、markNotified皆拋EVENT_IO, 原紀錄位元組不變', () => {
            let fp = paths.notifiedFile('alpha')
            writeInbox(paths, 'alpha', mkEv(1))
            assert.deepStrictEqual(readNotified(paths, 'alpha'), {})
            for (let text of ['', '{"ev1":', '[1]']) {
                fs.writeFileSync(fp, text)
                assert.deepStrictEqual(readNotified(paths, 'alpha'), {}, text)
            }
            let text = '{"ev1":12345}'
            fs.writeFileSync(fp, text)
            failRead(fp, 'EBUSY')
            let re = /^對象 alpha 之已通知紀錄讀不到/
            assert.throws(() => readNotified(paths, 'alpha'), isIo('EBUSY', re))
            assert.throws(() => dueEvents(paths, 'alpha', { remindMs: 1000, now: 12346 }), isIo('EBUSY', re))
            assert.throws(() => markNotified(paths, 'alpha', ['ev1'], 99999), isIo('EBUSY', re))
            stubs.restore()
            assert.strictEqual(read(fp), text)
        })

        it('markNotified: 事件檔一時讀不到或毀損者保留其通知時間(只清掉已無對應檔者)', () => {
            for (let n of [1, 2, 3]) {
                writeInbox(paths, 'alpha', mkEv(n))
            }
            markNotified(paths, 'alpha', ['ev1', 'ev2'], 1111)
            fs.rmSync(path.join(paths.inboxDir('alpha'), 'ev2.json'))
            failRead(path.join(paths.inboxDir('alpha'), 'ev1.json'), 'EBUSY')
            markNotified(paths, 'alpha', ['ev3'], 2222)
            stubs.restore()
            assert.deepStrictEqual(readNotified(paths, 'alpha'), { ev1: 1111, ev3: 2222 })
        })

        it('擁有者紀錄毀損或讀不到: 事件照常寫入收件匣(不遺失), 交付時拋EVENT_IO而不逕行交付', () => {
            let fp = paths.ownerFile('alpha')
            put(fp, '{"closedAt":')
            assert.strictEqual(writeInbox(paths, 'alpha', mkEv(1)), 'new')
            assert.throws(() => dueEvents(paths, 'alpha', { remindMs: 0, now: 1 }), (err) => err.code === 'EVENT_IO' && /擁有者紀錄無法讀取\(毀損\)/.test(err.message))
            fs.writeFileSync(fp, JSON.stringify({ closedAt: Date.parse(mkEv(2).time) }))
            failRead(fp, 'EBUSY')
            assert.strictEqual(writeInbox(paths, 'alpha', mkEv(2)), 'new')
            assert.throws(() => dueEvents(paths, 'alpha', { remindMs: 0, now: 1 }), isIo('EBUSY', /擁有者紀錄無法讀取/))
            stubs.restore()
            assert.deepStrictEqual(dueEvents(paths, 'alpha', { remindMs: 0, now: 1 }), [], '恢復後依釋放時刻核對: 不早於釋放者才交付')
        })

        it('擁有者紀錄毀損者之寫入判定與無紀錄者相同(未曾釋放, 釋放時刻以0計): 事件時刻0與1毫秒之界線亦同', () => {
            let fp = paths.ownerFile('alpha')
            let evs = [0, 1].map((ms) => mkEv(ms, { time: new Date(ms).toISOString() }))
            let expected = evs.map((ev) => writeInbox(paths, 'alpha', ev))
            assert.deepStrictEqual(expected, ['closed', 'new'])
            fs.rmSync(paths.inboxDir('alpha'), { recursive: true })
            put(fp, '{"closedAt":')
            assert.deepStrictEqual(evs.map((ev) => writeInbox(paths, 'alpha', ev)), expected)
        })

        it('listInbox: 對象名無效者拒絕, 不以之組路徑', () => {
            for (let v of ['../x', '_all', '', undefined]) {
                assert.throws(() => listInbox(paths, v), { code: 'EVENT_INVALID' }, String(v))
            }
        })
    })

    describe('擁有者紀錄', () => {
        let project = { root: 'C:/proj-a', key: 'c:/proj-a' }

        it('readOwner: 不存在為null; 讀不到與毀損之訊息各異(前者請排除占用, 後者可釋放); allowCorrupt只放行毀損', () => {
            let fp = paths.ownerFile('alpha')
            assert.strictEqual(readOwner(paths, 'alpha'), null)
            for (let text of ['', '{', '[]', '{}', '{"project":""}', '{"project":5}', '{"closedAt":"x"}']) {
                put(fp, text)
                assert.throws(() => readOwner(paths, 'alpha'), (err) => {
                    assert.strictEqual(err.code, 'EVENT_IO')
                    assert.strictEqual(err.message, '對象 alpha 之擁有者紀錄無法讀取(毀損), 不視為無主; 確認後以 node eventAck.mjs --close-target alpha 釋放')
                    return true
                }, text)
                assert.strictEqual(readOwner(paths, 'alpha', { allowCorrupt: true }), null, text)
            }
            for (let o of [{ project: 'C:/x' }, { closedAt: 5 }]) {
                put(fp, JSON.stringify(o))
                assert.deepStrictEqual(readOwner(paths, 'alpha'), o)
            }
            failRead(fp, 'EBUSY')
            for (let allowCorrupt of [false, true]) {
                assert.throws(() => readOwner(paths, 'alpha', { allowCorrupt }), (err) => {
                    assert.strictEqual(err.message, '對象 alpha 之擁有者紀錄無法讀取(code EBUSY), 不視為無主; 排除占用或權限問題後再試')
                    return err.code === 'EVENT_IO'
                })
            }
        })

        it('closeTarget: 毀損之擁有者紀錄可釋放並改寫為釋放紀錄; 讀不到者拒絕且紀錄不變(可能屬他專案)', async () => {
            let fp = paths.ownerFile('alpha')
            let opt = { eventRoot: fx.eventRoot }
            put(fp, '{"project":')
            let r = await closeTarget({ target: 'alpha', owner: fx.root }, opt)
            assert.strictEqual(r.state, 'closed')
            assert.strictEqual(Number.isFinite(JSON.parse(read(fp)).closedAt), true)

            fs.rmSync(fp)
            claimOwner(paths, 'alpha', project)
            let text = read(fp)
            failRead(fp, 'EPERM')
            await assert.rejects(closeTarget({ target: 'alpha', owner: 'C:/proj-a' }, opt), isIo('EPERM', /擁有者紀錄無法讀取/))
            stubs.restore()
            assert.strictEqual(read(fp), text)
            assert.strictEqual(fs.existsSync(paths.lockFile('alpha')), false)

            //解除後: 他專案仍拒絕, 同專案可釋放
            r = await closeTarget({ target: 'alpha', owner: 'C:/proj-b' }, opt)
            assert.deepStrictEqual([r.state, r.ownerRoot, read(fp)], ['owner', project.root, text])
            r = await closeTarget({ target: 'alpha', owner: project.root }, opt)
            assert.strictEqual(r.state, 'closed')
        })
    })

    describe('中樞憑證', () => {
        it('憑證檔讀不到者: 建立端以HUB_START失敗而不覆寫; 發布端以HUB_UNREACHABLE失敗並寫明讀不到(非尚未啟動過)', async () => {
            fs.mkdirSync(paths.root, { recursive: true })
            let t = prepareEventToken(paths)
            t.save()
            let text = read(paths.tokenFile)
            failRead(paths.tokenFile, 'EBUSY')
            assert.throws(() => prepareEventToken(paths), (err) => {
                assert.strictEqual(err.code, 'HUB_START')
                assert.strictEqual(err.message, '中樞憑證讀不到(code EBUSY), 不覆寫既有憑證, 中樞未啟動')
                return true
            })
            await assert.rejects(eventSend({ target: 'alpha', type: 't', content: 'x' }, { eventRoot: fx.eventRoot, port: await getFreePort() }), (err) => err.code === 'HUB_UNREACHABLE' && err.message.endsWith('(中樞憑證檔讀不到, code EBUSY)'))
            stubs.restore()
            assert.strictEqual(read(paths.tokenFile), text)
            assert.strictEqual(prepareEventToken(paths).token, t.token)
            assert.deepStrictEqual(fs.readdirSync(paths.root), ['token'])
            fs.rmSync(paths.tokenFile)
            await assert.rejects(eventSend({ target: 'alpha', type: 't', content: 'x' }, { eventRoot: fx.eventRoot, port: await getFreePort() }), (err) => err.code === 'HUB_UNREACHABLE' && err.message.endsWith('(此事件根目錄尚未啟動過中樞)'))
        })
    })

    describe('等候與串流遇紀錄一時讀不到', () => {
        let port = 0
        let opt = null

        beforeEach(async () => {
            port = await getFreePort()
            opt = { port, eventRoot: fx.eventRoot, settleMs: 100, recheckMs: 60000 }
        })

        //seed, 收件匣有ev1(剛通知過, 未逾提醒時間)與ev2(未通知)
        let seed = () => {
            writeInbox(paths, 'alpha', mkEv(1))
            markNotified(paths, 'alpha', ['ev1'], Date.now())
            writeInbox(paths, 'alpha', mkEv(2))
        }

        it('等候: 已通知紀錄一時讀不到者重試後只回未通知者(不重複通知); 中樞可連與不可連皆同', async () => {
            seed()
            let c = failRead(paths.notifiedFile('alpha'), 'EBUSY', 2)
            let r = await waitEvent({ target: 'alpha', timeoutMin: 1 }, opt)
            assert.deepStrictEqual([r.state, r.hubDown, ids(r.events), c.n], ['events', true, ['ev2'], 2])
            stubs.restore()

            await fx.startHub({ port })
            writeInbox(paths, 'alpha', mkEv(3))
            c = failRead(paths.notifiedFile('alpha'), 'EBUSY', 3)
            r = await waitEvent({ target: 'alpha', timeoutMin: 1 }, opt)
            assert.deepStrictEqual([r.state, r.hubDown, ids(r.events), c.n], ['events', false, ['ev3'], 3])
            stubs.restore()
            assert.deepStrictEqual(Object.keys(readNotified(paths, 'alpha')).sort(), ['ev1', 'ev2', 'ev3'])
        })

        it('等候: 持續讀不到者約2.5秒後以EVENT_IO結束(不等到逾時), 已釋放對象鎖, 原紀錄不變', async () => {
            seed()
            await fx.startHub({ port })
            let text = read(paths.notifiedFile('alpha'))
            let c = failRead(paths.notifiedFile('alpha'), 'EPERM')
            let t0 = Date.now()
            await assert.rejects(waitEvent({ target: 'alpha', timeoutMin: 1 }, opt), isIo('EPERM', /已通知紀錄讀不到/))
            let ms = Date.now() - t0
            assert.ok(ms >= 2400 && ms < 20000, `ms=${ms}`)
            assert.ok(c.n >= 3 && c.n <= 16, `每0.2秒至多再試一次(多處觸發者共用一個計時器), 讀取${c.n}次`)
            assert.strictEqual(fs.existsSync(paths.lockFile('alpha')), false)
            stubs.restore()
            assert.strictEqual(read(paths.notifiedFile('alpha')), text)
        })

        it('等候: 中樞不可連且持續讀不到者亦約2.5秒後以EVENT_IO結束(每0.2秒再試, 不空轉), 已釋放對象鎖', async () => {
            seed()
            let c = failRead(paths.notifiedFile('alpha'), 'EBUSY')
            let fires = 0
            let timer = setInterval(() => {
                fires++
            }, 50)
            let t0 = Date.now()
            let err = null
            try {
                await waitEvent({ target: 'alpha', timeoutMin: 1 }, opt)
            }
            catch (e) {
                err = e
            }
            clearInterval(timer)
            let ms = Date.now() - t0
            assert.ok(isIo('EBUSY', /已通知紀錄讀不到/)(err))
            assert.ok(ms >= 2400 && ms < 20000, `ms=${ms}`)
            assert.ok(c.n >= 3 && c.n <= 16, `讀取${c.n}次`)
            assert.ok(fires >= 10, `等待期間事件迴圈照常, fires=${fires}`)
            assert.strictEqual(fs.existsSync(paths.lockFile('alpha')), false)
        })

        it('等候: 再試之合計恰滿2.5秒即結束(中樞可連與不可連皆同)', async () => {
            seed()
            //jumpRead, 每次讀取失敗時時刻恰推進2.5秒
            let jumpRead = () => {
                let clock = Date.now()
                let c = { n: 0 }
                stubs.stub(Date, 'now', () => clock)
                let orig = stubs.stub(fs, 'readFileSync', (f, ...args) => {
                    if (String(f) === paths.notifiedFile('alpha')) {
                        c.n++
                        clock += c.n === 1 ? c.first : 2500
                        throw sysErr('EBUSY')
                    }
                    return orig(f, ...args)
                })
                return c
            }
            //不可連: 上限自開始讀取起算, 首次失敗時即恰滿
            let c = jumpRead()
            c.first = 2500
            await assert.rejects(waitEvent({ target: 'alpha', timeoutMin: 1 }, opt), { code: 'EVENT_IO' })
            stubs.restore()
            assert.strictEqual(c.n, 1)
            //可連: 上限自首次失敗起算, 第二次失敗時恰滿
            await fx.startHub({ port })
            c = jumpRead()
            c.first = 0
            await assert.rejects(waitEvent({ target: 'alpha', timeoutMin: 1 }, opt), { code: 'EVENT_IO' })
            stubs.restore()
            assert.strictEqual(c.n, 2)
        })

        it('等候: 再試之計時器於結束時清除, 結束後不再讀取紀錄', async () => {
            writeInbox(paths, 'alpha', mkEv(1))
            markNotified(paths, 'alpha', ['ev1'], Date.now())
            await fx.startHub({ port })
            let c = failRead(paths.notifiedFile('alpha'), 'EBUSY')
            let ctrl = new AbortController()
            let pm = waitEvent({ target: 'alpha', timeoutMin: 1, signal: ctrl.signal }, opt)
            await waitFor(() => c.n >= 3, 15000, '再試中')
            ctrl.abort()
            assert.strictEqual((await pm).state, 'aborted')
            let n = c.n
            await sleep(600)
            assert.strictEqual(c.n, n)
        })

        it('等候: 定期核對短於再試間隔時, 再試共用一個計時器而不逐次累積', async () => {
            writeInbox(paths, 'alpha', mkEv(1))
            markNotified(paths, 'alpha', ['ev1'], Date.now())
            await fx.startHub({ port })
            let c = failRead(paths.notifiedFile('alpha'), 'EBUSY')
            await assert.rejects(waitEvent({ target: 'alpha', timeoutMin: 1 }, { ...opt, recheckMs: 50 }), { code: 'EVENT_IO' })
            //2.5秒內每50毫秒核對一次, 至多約50次; 逐次累積者達數百次
            assert.ok(c.n >= 3 && c.n <= 80, `讀取${c.n}次`)
        })

        it('等候: 稍候(settleMs)自第一則到達起算, 其間到達者一併回傳; 沒有待通知者時不先起算', async () => {
            await fx.startHub({ port })
            let pm = waitEvent({ target: 'alpha', timeoutMin: 1 }, { ...opt, settleMs: 1500 })
            await waitFor(() => fs.existsSync(paths.lockFile('alpha')), 15000, '取得鎖')
            await sleep(1000)
            await eventSend({ id: 'b1', target: 'alpha', type: 't', content: 'x' }, opt)
            await sleep(800)
            await eventSend({ id: 'b2', target: 'alpha', type: 't', content: 'y' }, opt)
            assert.deepStrictEqual(ids((await pm).events).sort(), ['b1', 'b2'])
        })

        it('串流: 新事件到達與定期核對皆於0.1秒後取出; 沒有待通知者時不呼叫輸出函數', async () => {
            await fx.startHub({ port })
            let delays = []
            let started = false
            let orig = stubs.stub(globalThis, 'setTimeout', (fn, ms, ...args) => {
                if (String(fn).includes('tFlush')) {
                    delays.push(ms)
                }
                started = started || ms === 60000 //maxMinutes之計時器, 與定期核對同時設定
                return orig(fn, ms, ...args)
            })
            let run = async (recheckMs, act, exp = [100]) => {
                let got = []
                delays = []
                let ctrl = new AbortController()
                let pm = streamEvent({ target: 'alpha', maxMinutes: 1, onEvents: (d) => got.push(ids(d)), signal: ctrl.signal }, { ...opt, recheckMs })
                try {
                    await act()
                }
                finally {
                    ctrl.abort()
                }
                assert.strictEqual((await pm).state, 'ended')
                assert.deepStrictEqual([...new Set(delays)], exp)
                return got
            }
            //未到核對時間且無新事件: 不取出
            assert.deepStrictEqual(await run(60000, async () => {
                await waitFor(() => started, 15000, '靜候結束而開始等候')
                await sleep(400)
            }, []), [])
            //只有定期核對
            assert.deepStrictEqual(await run(200, () => waitFor(() => delays.length >= 3, 15000, '定期核對')), [])
            //只有新事件到達
            let sent = []
            let got = await run(60000, async () => {
                for (let i = 0; i < 40 && delays.length === 0; i++) {
                    sent.push(`n${i}`)
                    await eventSend({ id: `n${i}`, target: 'alpha', type: 't', content: 'x' }, opt)
                    await sleep(200)
                }
                await sleep(400)
            })
            assert.ok(got.every((d) => d.length > 0))
            assert.deepStrictEqual(got.flat().sort(), sent.sort())
        })

        it('串流: 連線後靜候期間被請求交接者, 以handover結束而不印出亦不記為已通知(留給接手者)', async () => {
            writeInbox(paths, 'alpha', mkEv(1))
            await fx.startHub({ port })
            let calls = 0
            let pm = streamEvent({ target: 'alpha', maxMinutes: 1, onEvents: () => calls++ }, { ...opt, settleMs: 1500, lockHeartbeatMs: 50 })
            await waitFor(() => fs.existsSync(paths.lockFile('alpha')), 15000, '取得鎖')
            let [r, next] = await Promise.all([pm, acquireTargetLockHandover(paths, 'alpha', {}, { timeoutMs: 20000, pollMs: 50 })])
            next.release()
            assert.deepStrictEqual([r.state, calls, next.busy === true], ['handover', 0, false])
            assert.deepStrictEqual(readNotified(paths, 'alpha'), {})
        })

        it('等候與串流: 連線期間即失敗者以該錯誤結束並釋放鎖, 不成為未處理之拒絕', async () => {
            await fx.startHub({ port })
            let unhandled = []
            let onUnhandled = (err) => unhandled.push(String(err))
            process.on('unhandledRejection', onUnhandled)
            try {
                let make = {
                    wait: (o) => waitEvent({ target: 'alpha', timeoutMin: 1 }, o),
                    stream: (o) => streamEvent({ target: 'alpha', maxMinutes: 1, onEvents: () => {} }, o),
                }
                for (let [name, run] of Object.entries(make)) {
                    //先建立持久session再離線發布: 重連時事件即送達, 其核對取時刻時拋錯
                    await waitEvent({ target: 'alpha', timeoutMin: 0.005 }, opt)
                    await eventSend({ id: `off-${name}`, target: 'alpha', type: 't', content: 'x' }, opt)
                    //訂閱之確認扣到拋錯後再過兩輪事件迴圈才交付: 兩者之先後不受送達快慢影響, 失敗必於連線期間發生
                    let order = []
                    let open = null
                    let gate = new Promise((resolve) => {
                        open = resolve
                    })
                    let subscribe = stubs.stub(mqtt.MqttClient.prototype, 'subscribe', function(topic, o, cb) {
                        return subscribe.call(this, topic, o, (...args) => gate.then(() => {
                            order.push('subscribed')
                            cb(...args)
                        }))
                    })
                    let n = 0
                    let now = () => {
                        n++
                        if (n > 1) {
                            if (order.length === 0) {
                                order.push('failed')
                                setImmediate(() => setImmediate(open))
                            }
                            throw new Error(`clock-${name}`)
                        }
                        return Date.now()
                    }
                    await assert.rejects(run({ ...opt, now, settleMs: 600 }), { message: `clock-${name}` })
                    stubs.restore()
                    await new Promise((resolve) => setImmediate(resolve))
                    await new Promise((resolve) => setImmediate(resolve))
                    assert.deepStrictEqual(order, ['failed', 'subscribed'], name)
                    assert.strictEqual(fs.existsSync(paths.lockFile('alpha')), false, name)
                    assert.deepStrictEqual(unhandled, [], name)
                }
            }
            finally {
                process.off('unhandledRejection', onUnhandled)
            }
        })

        it('等候: 記下已通知時一時讀不到者重試, 事件照常回傳且已記下', async () => {
            writeInbox(paths, 'alpha', mkEv(1))
            await fx.startHub({ port })
            //第1、2次讀取為核對待通知者(連線後與稍候後), 其後為記下時之讀取
            let n = 0
            let orig = stubs.stub(fs, 'readFileSync', (f, ...args) => {
                if (String(f) === paths.notifiedFile('alpha')) {
                    n++
                    if (n >= 3 && n <= 5) {
                        throw sysErr('EBUSY')
                    }
                }
                return orig(f, ...args)
            })
            let r = await waitEvent({ target: 'alpha', timeoutMin: 1 }, { ...opt, settleMs: 300 })
            stubs.restore()
            assert.deepStrictEqual(ids(r.events), ['ev1'])
            assert.ok(n >= 6, `n=${n}`)
            assert.deepStrictEqual(Object.keys(readNotified(paths, 'alpha')), ['ev1'])
        })

        it('等候: 中樞不可連時, 一時讀不到者亦重試至記下已通知才回傳(回傳後不再有未完之寫入)', async () => {
            writeInbox(paths, 'alpha', mkEv(1))
            //第1次讀取為核對待通知者, 其後為記下時之讀取
            let n = 0
            let orig = stubs.stub(fs, 'readFileSync', (f, ...args) => {
                if (String(f) === paths.notifiedFile('alpha') && ++n >= 2 && n <= 3) {
                    throw sysErr('EBUSY')
                }
                return orig(f, ...args)
            })
            let r = await waitEvent({ target: 'alpha', timeoutMin: 1 }, opt)
            stubs.restore()
            assert.deepStrictEqual([r.state, r.hubDown, ids(r.events), n], ['events', true, ['ev1'], 4])
            assert.deepStrictEqual(Object.keys(readNotified(paths, 'alpha')), ['ev1'])
        })

        it('串流: 啟動時與其後一時讀不到者皆重試後印出(不重複、不漏); 持續讀不到者以EVENT_IO結束並釋放鎖', async () => {
            seed()
            await fx.startHub({ port })
            let got = []
            let c1 = failRead(paths.notifiedFile('alpha'), 'EBUSY', 2)
            let done = streamEvent({ target: 'alpha', maxMinutes: 1, onEvents: (d) => got.push(...ids(d)) }, opt)
            done.catch(() => {})
            await waitFor(() => got.length > 0, 15000, '啟動時印出')
            assert.deepStrictEqual([got, c1.n], [['ev2'], 2])
            stubs.restore()

            let c2 = failRead(paths.notifiedFile('alpha'), 'EBUSY', 3)
            await eventSend({ id: 'live1', target: 'alpha', type: 't', content: 'x' }, opt)
            await waitFor(() => got.length > 1, 15000, '其後印出')
            assert.deepStrictEqual([got, c2.n], [['ev2', 'live1'], 3])
            stubs.restore()

            failRead(paths.notifiedFile('alpha'), 'EPERM')
            let t0 = Date.now()
            await eventSend({ id: 'live2', target: 'alpha', type: 't', content: 'x' }, opt)
            await assert.rejects(done, isIo('EPERM', /已通知紀錄讀不到/))
            let ms = Date.now() - t0
            assert.ok(ms >= 2400 && ms < 20000, `ms=${ms}`)
            assert.deepStrictEqual(got, ['ev2', 'live1'])
            assert.strictEqual(fs.existsSync(paths.lockFile('alpha')), false)
        })

        it('讀不到之累計時間於讀到後歸零: 兩段各未滿2.5秒之占用不合計', async () => {
            writeInbox(paths, 'alpha', mkEv(1))
            markNotified(paths, 'alpha', ['ev1'], Date.now())
            await fx.startHub({ port })
            let ctrl = new AbortController()
            let state = ''
            let pm = waitEvent({ target: 'alpha', timeoutMin: 1, signal: ctrl.signal }, { ...opt, recheckMs: 100 })
            pm.then((r) => {
                state = r.state
            }, (err) => {
                state = err.code
            })
            await waitFor(() => fs.existsSync(paths.lockFile('alpha')), 15000, '取得鎖')
            await sleep(500)
            for (let i = 0; i < 2; i++) {
                failRead(paths.notifiedFile('alpha'), 'EBUSY')
                await sleep(1500)
                stubs.restore()
                await sleep(400)
            }
            assert.strictEqual(state, '')
            ctrl.abort()
            assert.strictEqual((await pm).state, 'aborted')
        })
    })

    describe('Stop hook之不可連紀錄', () => {
        let env = { CLAUDE_CODE_SESSION_ATTENDED: '1' }
        let opt = null

        beforeEach(async () => {
            opt = { port: await getFreePort(), eventRoot: fx.eventRoot, settleMs: 50 }
        })

        it('不存在、毀損或時刻不合格者視為未叫醒過: 叫醒並重寫紀錄; 界內不再叫醒', async () => {
            let fp = paths.hubDownFile('alpha')
            for (let text of [null, '', '[]', '{"at":"x"}']) {
                if (text === null) {
                    fs.rmSync(fp, { force: true })
                }
                else {
                    put(fp, text)
                }
                let r = await runHook({ target: 'alpha' }, env, { ...opt, now: () => 5000000 })
                assert.deepStrictEqual([r.code, r.state], [2, 'hub-down'], String(text))
                assert.deepStrictEqual(JSON.parse(read(fp)), { at: 5000000 }, String(text))
            }
            let r = await runHook({ target: 'alpha' }, env, { ...opt, now: () => 5000001 })
            assert.strictEqual(r.state, 'hub-down-quiet')
        })

        it('無紀錄者一律叫醒, 不因現在時刻之數值小於提醒間隔而視為剛叫醒過', async () => {
            let r = await runHook({ target: 'alpha' }, env, { ...opt, now: () => 1000 })
            assert.deepStrictEqual([r.code, r.state], [2, 'hub-down'])
            assert.deepStrictEqual(JSON.parse(read(paths.hubDownFile('alpha'))), { at: 1000 })
        })

        it('未給attended、handover、owner者: 依環境變數判定互動、不請現有接收端交接、以CLAUDE_PROJECT_DIR為擁有者', async () => {
            assert.deepStrictEqual(await runHook({ target: 'alpha' }, {}, opt), { code: 0, stderr: '', state: 'non-interactive' })
            let asked = 0
            let holder = acquireTargetLock(paths, 'alpha', {
                heartbeatMs: 30,
                onHandover: () => {
                    asked++
                },
            })
            assert.strictEqual((await runHook({ target: 'alpha' }, env, { ...opt, handoverTimeoutMs: 400 })).state, 'busy')
            holder.release()
            assert.strictEqual(asked, 0)
            let proj = path.join(fx.root, 'proj')
            fs.mkdirSync(path.join(proj, '.git'), { recursive: true })
            assert.strictEqual((await runHook({ target: 'beta' }, { ...env, CLAUDE_PROJECT_DIR: proj }, opt)).state, 'hub-down')
            assert.strictEqual(path.resolve(readOwner(paths, 'beta').project), path.resolve(proj))
        })

        it('中樞已可連者清除舊紀錄(其後再不可連時照常叫醒)', async () => {
            await fx.startHub({ port: opt.port })
            put(paths.hubDownFile('alpha'), JSON.stringify({ at: 1 }))
            assert.strictEqual((await runHook({ target: 'alpha', timeoutMin: 0.005 }, env, opt)).state, 'timeout')
            assert.strictEqual(fs.existsSync(paths.hubDownFile('alpha')), false)
        })

        it('讀不到者不叫醒亦不覆寫: 有限重試後以EVENT_IO拋出, 訊息兼述中樞不可連; 一時讀不到者照常依紀錄判斷', async () => {
            let fp = paths.hubDownFile('alpha')
            let text = JSON.stringify({ at: 5000000 })
            put(fp, text)
            let o = { ...opt, now: () => 5000001 }
            let c = failRead(fp, 'EBUSY', 2)
            assert.strictEqual((await runHook({ target: 'alpha' }, env, o)).state, 'hub-down-quiet')
            assert.strictEqual(c.n, 2)
            stubs.restore()
            failRead(fp, 'EBUSY')
            await assert.rejects(runHook({ target: 'alpha' }, env, o), isIo('EBUSY', /^中樞不可連.*; 上次叫醒之紀錄讀不到\(code EBUSY\), 本次不叫醒$/))
            stubs.restore()
            assert.strictEqual(read(fp), text)
        })

        it('中樞已可連而舊紀錄刪不掉者: 事件照常叫醒', async () => {
            await fx.startHub({ port: opt.port })
            put(paths.hubDownFile('alpha'), JSON.stringify({ at: 1 }))
            writeInbox(paths, 'alpha', mkEv(1))
            let orig = stubs.stub(fs, 'rmSync', (f, ...args) => {
                if (String(f) === paths.hubDownFile('alpha')) {
                    throw sysErr('EPERM')
                }
                return orig(f, ...args)
            })
            let r = await runHook({ target: 'alpha' }, env, opt)
            assert.deepStrictEqual([r.code, r.state], [2, 'events'])
            assert.match(r.stderr, /ev1/)
        })
    })

    describe('原子寫入與殘留之暫存檔', () => {
        it('目標一時被占用(改名EPERM)者重試後寫入; 持續被占用者有限次後拋出錯誤碼, 原內容不變且不留暫存檔', () => {
            let fp = path.join(fx.root, 'a.json')
            fs.writeFileSync(fp, 'old')
            let n = 0
            let limit = 2
            let orig = stubs.stub(fs, 'renameSync', (a, b) => {
                n++
                if (n <= limit) {
                    throw sysErr('EPERM')
                }
                return orig(a, b)
            })
            writeFileAtomic(fp, 'new')
            assert.deepStrictEqual([read(fp), n], ['new', 3])

            n = 0
            limit = Infinity
            let waits = []
            let wait = stubs.stub(Atomics, 'wait', (...a) => {
                waits.push(a[3])
                return wait(...a)
            })
            assert.throws(() => writeFileAtomic(fp, 'newer'), (err) => err.code === 'EPERM')
            assert.deepStrictEqual(waits, [50, 100, 150], '同步等待須短(事件迴圈)')
            assert.strictEqual(n, 4, '首次加3次重試')
            assert.strictEqual(read(fp), 'new')
            assert.deepStrictEqual(fs.readdirSync(fx.root).sort(), ['a.json', 'home'])
        })

        it('帳號類之writeTextAtomic: 未給retries者重試10次(第n次前等50n毫秒)後拋錯, 訊息帶檔名與錯誤碼而不帶路徑; 給了retries者照所給', () => {
            let fp = path.join(fx.root, 'b.json')
            fs.writeFileSync(fp, 'old')
            stubs.stub(fs, 'renameSync', () => {
                throw sysErr('EPERM')
            })
            let waits = []
            stubs.stub(Atomics, 'wait', (...a) => {
                waits.push(a[3])
                return 'timed-out' //不實等
            })
            let fail = (err) => err.code === 'EPERM' && err.message.startsWith('can not write b.json: ') && !err.message.includes(fx.root)
            assert.throws(() => writeTextAtomic(fp, 'new'), fail)
            assert.deepStrictEqual(waits, [50, 100, 150, 200, 250, 300, 350, 400, 450, 500])
            waits.length = 0
            assert.throws(() => writeTextAtomic(fp, 'new', { retries: 2 }), fail)
            assert.deepStrictEqual(waits, [50, 100])
            assert.strictEqual(read(fp), 'old')
        })

        it('帳號類之writeTextAtomic: 失敗原因為系統錯誤者, 所拋錯誤之code同該代碼; 其餘為一般Error而無code鍵; 訊息全文固定, 帶檔名而不帶所在目錄', () => {
            let fail = (...args) => {
                try {
                    writeTextAtomic(...args)
                }
                catch (err) {
                    return err
                }
                return null
            }
            let fp = path.join(fx.root, 'b.json')
            fs.writeFileSync(fp, 'old')
            for (let code of ['EPERM', 'ENOSPC']) {
                stubs.stub(fs, 'renameSync', () => {
                    throw sysErr(code)
                })
                let err = fail(fp, 'new', { retries: 0 })
                stubs.restore()
                assert.ok(err instanceof Error, code)
                assert.deepStrictEqual([err.name, err.code, err.message], ['Error', code, `can not write b.json: operation failed (code ${code})`])
                assert.strictEqual(read(fp), 'old')
            }
            //目標為資料夾: 未進到寫入即被拒, code為EISDIR(wsemi 1.9.128起)
            let err = fail(fx.root, 'x')
            assert.ok(err instanceof Error)
            assert.deepStrictEqual([err.name, err.code, err.message], ['Error', 'EISDIR', `can not write ${path.basename(fx.root)}: invalid fp: must be a file or not exist`])
        })

        it('寫入中之暫存檔(現行與舊形式)不被當成事件', () => {
            writeInbox(paths, 'alpha', mkEv(1))
            let dir = paths.inboxDir('alpha')
            for (let name of ['ev2.json.4321-mbx1k2-a1b2.tmp', '.tmp-4321-0a1b2c3d']) {
                fs.writeFileSync(path.join(dir, name), JSON.stringify(mkEv(2)))
            }
            assert.deepStrictEqual(ids(listInbox(paths, 'alpha')), ['ev1'])
        })

        //putTemps, 各夾放一個暫存檔(現行、舊、憑證建立用三種形式), ageMs為其修改時間距今
        let putTemps = (ageMs) => {
            let list = [
                path.join(paths.root, `timers.json.4321-mbx1k2-a1b2.tmp`),
                path.join(paths.root, '.tmp-token-4321-0a1b2c3d'),
                path.join(paths.lockRoot, '.tmp-4321-0a1b2c3d'),
                path.join(paths.ownerRoot, 'alpha.json.4321-mbx1k2-z.tmp'),
                path.join(paths.inboxDir('alpha'), 'ev9.json.4321-mbx1k2-a1b2.tmp'),
                path.join(paths.inboxDir('beta'), '.tmp-4321-0a1b2c3d'),
            ]
            let d = new Date(Date.now() - ageMs)
            for (let fp of list) {
                put(fp, 'x')
                fs.utimesSync(fp, d, d)
            }
            return list
        }

        it('cleanTemps: 各夾逾24小時之暫存檔(現行與舊形式)清除, 未逾者與名稱不符者保留; 刪不掉者略過', () => {
            let DAY = 24 * 3600000
            assert.strictEqual(common.cleanTemps(paths), 0, '夾不存在')
            let list = putTemps(DAY - 60000)
            assert.strictEqual(common.cleanTemps(paths), 0, '未逾保留期間')
            putTemps(DAY + 60000)
            let keep = [
                path.join(paths.root, 'a.tmp'),
                path.join(paths.root, 'timers.json'),
                path.join(paths.root, '.tmp-abc-0a1b2c3d'),
                path.join(paths.inboxDir('alpha'), 'ev1.json'),
                path.join(paths.inboxDir('alpha'), 'ev1.json.4321-mbx1k2-a1b2.tmp.json'),
            ]
            let old = new Date(Date.now() - 2 * DAY)
            for (let fp of keep) {
                put(fp, 'x')
                fs.utimesSync(fp, old, old)
            }
            let orig = stubs.stub(fs, 'rmSync', (f, ...args) => {
                if (f === list[0]) {
                    throw sysErr('EPERM')
                }
                return orig(f, ...args)
            })
            assert.strictEqual(common.cleanTemps(paths), 5)
            stubs.restore()
            assert.deepStrictEqual(list.map((fp) => fs.existsSync(fp)), [true, false, false, false, false, false])
            assert.deepStrictEqual(keep.map((fp) => fs.existsSync(fp)), keep.map(() => true))
        })

        it('cleanTemps: 保留期間恰為24小時(恰滿者保留, 逾1毫秒者清除)', () => {
            let at = 1700000000000
            let [fp] = putTemps(0)
            fs.utimesSync(fp, new Date(at), new Date(at))
            let clock = at + 24 * 3600000
            stubs.stub(Date, 'now', () => clock)
            assert.deepStrictEqual([common.cleanTemps(paths), fs.existsSync(fp)], [0, true])
            clock++
            assert.deepStrictEqual([common.cleanTemps(paths), fs.existsSync(fp)], [1, false])
        })

        it('中樞、等候與串流啟動時皆清除逾期之暫存檔', async () => {
            let port = await getFreePort()
            let opt = { port, eventRoot: fx.eventRoot, settleMs: 50 }
            let left = (list) => list.filter((fp) => fs.existsSync(fp))
            let list = putTemps(48 * 3600000)
            assert.strictEqual((await waitEvent({ target: 'alpha', timeoutMin: 1 }, opt)).state, 'hub-down')
            assert.deepStrictEqual(left(list), [], '等候')
            list = putTemps(48 * 3600000)
            assert.strictEqual((await streamEvent({ target: 'alpha', maxMinutes: 1, onEvents: () => {} }, opt)).state, 'hub-down')
            assert.deepStrictEqual(left(list), [], '串流')
            list = putTemps(48 * 3600000)
            await fx.startHub({ port })
            assert.deepStrictEqual(left(list), [], '中樞')
        })
    })

    describe('連線與關閉之等候上限', () => {
        it('withTimeout: 先完成者回傳其值, 先失敗者原樣拋出, 逾時者以所給之錯誤拋出', async () => {
            let late = () => new Error('late')
            assert.strictEqual(await withTimeout(Promise.resolve(7), 5000, late), 7)
            await assert.rejects(withTimeout(Promise.reject(new Error('own')), 5000, late), { message: 'own' })
            let t0 = Date.now()
            await assert.rejects(withTimeout(new Promise(() => {}), 80, late), { message: 'late' })
            assert.ok(Date.now() - t0 >= 75)
        })

        it('clearBounded: 等到關閉完成才返回; 不完成者至多等所給毫秒(預設3000); 關閉失敗不拋錯', async () => {
            let done = 0
            let clear = async () => {
                await sleep(80)
                done++
            }
            await clearBounded({ clear })
            assert.strictEqual(done, 1)
            await clearBounded({ clear: () => Promise.reject(new Error('x')) })
            let waits = []
            let orig = stubs.stub(globalThis, 'setTimeout', (fn, w, ...args) => {
                waits.push(w)
                return orig(fn, w, ...args)
            })
            let t0 = Date.now()
            await clearBounded({ clear: () => new Promise(() => {}) }, 80)
            assert.ok(Date.now() - t0 >= 75)
            await clearBounded({ clear: async () => {} })
            assert.deepStrictEqual(waits, [80, 3000])
        })
    })

    it('釋放紀錄寫入後仍可由同名對象再登記(保留釋放時刻)', () => {
        releaseOwner(paths, 'alpha', 777)
        assert.strictEqual(claimOwner(paths, 'alpha', { root: 'C:/proj-b', key: 'c:/proj-b' }), '')
        let r = readOwner(paths, 'alpha')
        assert.deepStrictEqual([r.project, r.closedAt], ['C:/proj-b', 777])
    })
})
