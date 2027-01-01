import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import assert from 'assert'
import isPidAlive from 'wsemi/src/isPidAlive.mjs'
import WPubsubClient from 'w-pubsub/src/WPubsubClient.mjs'
import { getEventPaths, readEventToken, prepareEventToken, HOST, TOPIC_TIMER } from '../src/eventCommon.mjs'
import { ensureEventHub } from '../src/eventHub.mjs'
import { listKeptTimers } from '../src/eventTimers.mjs'
import { probeHub } from '../src/eventClient.mjs'
import { eventSend } from '../src/eventSend.mjs'
import { createEventFixture, getFreePort, waitFor } from './tools/eventFixture.mjs'
import { sysErr, createStubs, holdFile } from './tools/faultFixture.mjs'


//排程檔timers.json(R13)之載入與保留: 不存在、毀損、讀不到、個別條目不合格; 真實中樞(空閒埠、暫存事件根)


let fx = null
let paths = null
let logs = []
let { stub, restore } = createStubs()

let mkEv = (id) => ({ id, target: 'alpha', type: 't', source: '', time: '', content: `內容 ${id}`, meta: null })
let mkTimer = (id) => ({ dueAt: Date.now() + 3600000, event: mkEv(id) })

let start = (o = {}, opt = {}) => fx.startHub({ ...o, opt: { log: (l) => logs.push(l), ...opt } })
let kept = () => fs.readdirSync(paths.root).filter((n) => n.startsWith('timers.json.')).sort()
let savedIds = () => Object.keys(JSON.parse(fs.readFileSync(paths.timersFile, 'utf8'))).sort()

//addTimer, 排一則新排程並等到中樞收下
async function addTimer(hub, id, count) {
    await eventSend({ target: 'alpha', type: 't', content: 'x', id, afterMin: 60 }, { port: hub.port, eventRoot: fx.eventRoot })
    await waitFor(() => hub.timerCount() === count, 10000, `排程 ${id} 已收下`)
}

let errOf = async (pm) => {
    try {
        await pm
    }
    catch (err) {
        return err
    }
    return null
}


describe('unit-eventTimers', function() {
    this.timeout(120000)

    beforeEach(() => {
        fx = createEventFixture('timers')
        paths = getEventPaths({ eventRoot: fx.eventRoot })
        fs.mkdirSync(paths.root, { recursive: true })
        logs = []
    })

    afterEach(async () => {
        restore()
        await fx.cleanup()
    })

    it('不存在: 空排程啟動, 不留保留檔亦無紀錄; 狀態查詢無keptTimers', async () => {
        let hub = await start()
        assert.strictEqual(hub.timerCount(), 0)
        assert.deepStrictEqual(kept(), [])
        assert.deepStrictEqual(logs.filter((l) => l.startsWith('timers-')), [])
        assert.deepStrictEqual(await ensureEventHub({ port: hub.port, eventRoot: fx.eventRoot }), { state: 'running', port: hub.port, pid: 0 })
    })

    for (let [name, text] of [['空檔', ''], ['截斷之JSON', '{"a":{"dueAt":1,'], ['陣列', '[]'], ['null', 'null'], ['字串', '"x"']]) {
        it(`毀損(${name}): 原檔逐位元組改名保留, 以空排程啟動並記一行, 狀態查詢看得到; 其後新排程於重啟後仍在`, async () => {
            fs.writeFileSync(paths.timersFile, text)
            let hub = await start()
            let names = kept()
            assert.strictEqual(names.length, 1, JSON.stringify(names))
            assert.match(names[0], /^timers\.json\.corrupt-\d{17}$/)
            assert.strictEqual(fs.readFileSync(path.join(paths.root, names[0]), 'utf8'), text)
            assert.strictEqual(fs.existsSync(paths.timersFile), false)
            assert.strictEqual(hub.timerCount(), 0)
            assert.deepStrictEqual(logs.filter((l) => l.startsWith('timers-')), [`timers-corrupt-kept: ${names[0]}`])
            let st = await ensureEventHub({ port: hub.port, eventRoot: fx.eventRoot })
            assert.deepStrictEqual(st, { state: 'running', port: hub.port, pid: 0, keptTimers: names })

            await addTimer(hub, 'n-1', 1)
            await hub.stop()
            let hub2 = await start({ port: hub.port })
            assert.strictEqual(hub2.timerCount(), 1)
            assert.deepStrictEqual(savedIds(), ['n-1'])
            assert.deepStrictEqual(kept(), names, '保留檔不變, 亦不再增加')
        })
    }

    it('保留檔名帶時刻(UTC); 已有同名者另加序號而不覆寫', async () => {
        let now = () => Date.UTC(2026, 11, 23, 1, 2, 3, 45)
        fs.writeFileSync(`${paths.timersFile}.corrupt-20261223010203045`, 'bad1')
        fs.writeFileSync(paths.timersFile, 'bad2')
        let hub = await start({}, { now })
        await hub.stop()
        fs.writeFileSync(paths.timersFile, 'bad3')
        await start({}, { now })
        assert.deepStrictEqual(kept().map((n) => [n, fs.readFileSync(path.join(paths.root, n), 'utf8')]), [
            ['timers.json.corrupt-20261223010203045', 'bad1'],
            ['timers.json.corrupt-20261223010203045-2', 'bad2'],
            ['timers.json.corrupt-20261223010203045-3', 'bad3'],
        ])
    })

    it('listKeptTimers: 只列保留檔(依名稱排序); 無者或事件根目錄查詢不了者為空陣列', () => {
        assert.deepStrictEqual(listKeptTimers(paths), [])
        for (let n of ['timers.json', 'timers.json.invalid-2', 'timers.json.corrupt-1', 'timers.json.old', 'hub.log']) {
            fs.writeFileSync(path.join(paths.root, n), '')
        }
        assert.deepStrictEqual(listKeptTimers(paths), ['timers.json.corrupt-1', 'timers.json.invalid-2'])
        assert.deepStrictEqual(listKeptTimers({ root: path.join(paths.root, 'none') }), [])
    })

    it('毀損而無法改名保留: 中樞不啟動(HUB_START), 原檔不動, 埠與資料庫已釋放; 排除後可啟動', async () => {
        fs.writeFileSync(paths.timersFile, '{bad')
        let port = await getFreePort()
        let orig = stub(fs, 'renameSync', (a, b) => {
            if (a === paths.timersFile) {
                throw sysErr('EACCES')
            }
            return orig(a, b)
        })
        let waits = []
        let origTimer = stub(globalThis, 'setTimeout', (fn, ms, ...args) => {
            waits.push(ms)
            return origTimer(fn, ms, ...args)
        })
        let err = await errOf(start({ port }))
        assert.ok(waits.includes(5000), `放棄啟動時等伺服器關閉至多5秒: ${waits.join(',')}`)
        assert.strictEqual(err?.code, 'HUB_START')
        assert.match(err.message, /^排程檔毀損且無法改名保留\(code EACCES\), 中樞未啟動/)
        assert.ok(!err.message.includes('SENTINEL'))
        assert.strictEqual(fs.readFileSync(paths.timersFile, 'utf8'), '{bad')
        assert.deepStrictEqual(kept(), [])
        assert.strictEqual(fs.existsSync(paths.hubPid), false)
        restore()
        await start({ port })
        assert.strictEqual(kept().length, 1)
    })

    it('個別條目不合格: 略過該筆而其他照常, 原檔於下一次存檔前複製保留一份(只一份); 重啟後合格者與新排程皆在', async () => {
        let good = mkTimer('g-1')
        let bads = {
            'b-str': 'x',
            'b-null': null,
            'b-due': { dueAt: 9e15, event: mkEv('b-due') }, //逾Date可表示之範圍
            'b-nodue': { event: mkEv('b-nodue') },
            'b-event': { dueAt: good.dueAt, event: { id: 'b-event' } },
            'b-id': { dueAt: good.dueAt, event: mkEv('other') },
        }
        let text = JSON.stringify({ ...bads, 'g-1': good })
        fs.writeFileSync(paths.timersFile, text)
        let hub = await start()
        assert.strictEqual(hub.timerCount(), 1)
        assert.deepStrictEqual(logs.filter((l) => l.startsWith('timers-')), ['timers-invalid: 6'])
        assert.deepStrictEqual(kept(), [], '存檔之前原檔未動, 不需保留')
        assert.strictEqual(fs.readFileSync(paths.timersFile, 'utf8'), text)

        await addTimer(hub, 'n-1', 2)
        let names = kept()
        assert.strictEqual(names.length, 1)
        assert.match(names[0], /^timers\.json\.invalid-\d{17}$/)
        assert.strictEqual(fs.readFileSync(path.join(paths.root, names[0]), 'utf8'), text)
        assert.deepStrictEqual(logs.filter((l) => l.startsWith('timers-')), ['timers-invalid: 6', `timers-invalid-kept: ${names[0]}`])
        await addTimer(hub, 'n-2', 3)
        assert.deepStrictEqual(kept(), names, '第二次存檔不再複製')
        assert.deepStrictEqual((await ensureEventHub({ port: hub.port, eventRoot: fx.eventRoot })).keptTimers, names)

        await hub.stop()
        logs = []
        let hub2 = await start({ port: hub.port })
        assert.strictEqual(hub2.timerCount(), 3)
        assert.deepStrictEqual(savedIds(), ['g-1', 'n-1', 'n-2'])
        assert.deepStrictEqual(logs.filter((l) => l.startsWith('timers-')), [])
    })

    it('不合格條目之原檔複製不了者: 存檔失敗而原檔不動(該排程不確認, 由broker重送), 排除後照常保留與存檔', async () => {
        let { openTimers } = await import('../src/eventTimers.mjs')
        let text = JSON.stringify({ 'bad': 1, 'g-1': mkTimer('g-1') })
        fs.writeFileSync(paths.timersFile, text)
        let book = await openTimers(paths, { log: (l) => logs.push(l), now: Date.now })
        assert.deepStrictEqual(logs, ['timers-invalid: 1'])
        let orig = stub(fs, 'copyFileSync', () => {
            throw sysErr('ENOSPC')
        })
        assert.throws(() => book.save(), { code: 'ENOSPC' })
        assert.strictEqual(fs.readFileSync(paths.timersFile, 'utf8'), text)
        stub(fs, 'copyFileSync', orig)
        book.save()
        assert.strictEqual(kept().length, 1)
        assert.deepStrictEqual(savedIds(), ['g-1'])
    })

    it('不合格條目之保留檔名於查詢後才被他方建立者: 不覆寫該檔(存檔失敗), 下次另取名保留', async () => {
        let { openTimers } = await import('../src/eventTimers.mjs')
        let text = JSON.stringify({ 'bad': 1, 'g-1': mkTimer('g-1') })
        fs.writeFileSync(paths.timersFile, text)
        let book = await openTimers(paths, { log: () => {}, now: () => Date.UTC(2026, 11, 23, 1, 2, 3, 45) })
        let other = `${paths.timersFile}.invalid-20261223010203045`
        let orig = stub(fs, 'existsSync', (f) => {
            if (f === other) {
                fs.writeFileSync(other, 'other')
                return false
            }
            return orig(f)
        })
        assert.throws(() => book.save(), { code: 'EEXIST' })
        restore()
        assert.strictEqual(fs.readFileSync(other, 'utf8'), 'other')
        assert.strictEqual(fs.readFileSync(paths.timersFile, 'utf8'), text)
        book.save()
        assert.strictEqual(fs.readFileSync(`${other}-2`, 'utf8'), text)
        assert.strictEqual(fs.readFileSync(other, 'utf8'), 'other')
    })

    it('被另一行程以不共用方式開著: 3秒內有限重試後不啟動(HUB_START), 原檔逐位元組不動且無保留檔, 埠已釋放; 解除後以原排程啟動', async () => {
        let text = JSON.stringify({ 'g-1': mkTimer('g-1') })
        fs.writeFileSync(paths.timersFile, text)
        let port = await getFreePort()
        let release = await holdFile(paths.timersFile)
        let ticks = 0
        let t = setInterval(() => {
            ticks++
        }, 20)
        let t0 = Date.now()
        let err = null
        try {
            err = await errOf(start({ port }))
        }
        finally {
            clearInterval(t)
        }
        let ms = Date.now() - t0
        let up = await probeHub({ port, token: readEventToken(paths), timeoutMs: 500 })
        await release() //先解除占用再斷言: 斷言失敗時收尾之刪除才不會被占用擋住
        assert.strictEqual(err?.code, 'HUB_START')
        assert.match(err.message, /^排程檔讀不到\(code (EBUSY|EPERM|EACCES)\), 中樞未啟動/)
        assert.ok(ms >= 2400 && ms < 9000, `重試約2.5秒: ms=${ms}`)
        assert.ok(ticks >= 40, `重試期間事件迴圈照常運轉: ticks=${ticks}`)
        assert.strictEqual(up, false)
        assert.strictEqual(fs.readFileSync(paths.timersFile, 'utf8'), text)
        assert.deepStrictEqual(kept(), [])
        let hub = await start({ port })
        assert.strictEqual(hub.timerCount(), 1)
        assert.deepStrictEqual(kept(), [])
    })

    it('一時被占用而於重試期間解除: 照常以原排程啟動, 其後新排程與原排程並存', async () => {
        fs.writeFileSync(paths.timersFile, JSON.stringify({ 'g-1': mkTimer('g-1') }))
        let release = await holdFile(paths.timersFile)
        let pm = start()
        await waitFor(() => fs.existsSync(paths.dbDir), 10000, '中樞已開始啟動')
        await release()
        let hub = await pm
        assert.strictEqual(hub.timerCount(), 1)
        await addTimer(hub, 'n-1', 2)
        assert.deepStrictEqual(savedIds(), ['g-1', 'n-1'])
    })

    it('ensureEventHub: 所連到之中樞於啟動中放棄(排程檔讀不到)者為失敗, 不誤報為執行中; 可連而無hub.pid者仍為執行中', async () => {
        fs.writeFileSync(paths.timersFile, '{}')
        prepareEventToken(paths).save() //先前啟動過之事件根目錄: 啟動中之中樞已可以既有憑證連上
        let port = await getFreePort()
        let release = await holdFile(paths.timersFile)
        let pm = errOf(start({ port }))
        await waitFor(() => probeHub({ port, token: readEventToken(paths), timeoutMs: 300 }), 10000, '啟動中之中樞已可連')
        let err = await errOf(ensureEventHub({ port, eventRoot: fx.eventRoot, hubScript: path.join(fx.root, 'none.mjs') }))
        assert.strictEqual(err?.code, 'HUB_START')
        assert.match(err.message, /^中樞於啟動中結束, 詳見hub\.log/)
        assert.strictEqual((await pm)?.code, 'HUB_START')
        await release()

        let hub = await start({ port })
        fs.rmSync(paths.hubPid)
        assert.strictEqual((await ensureEventHub({ port: hub.port, eventRoot: fx.eventRoot, timeoutMs: 300 })).state, 'running')
    })

    it('eventHub --ensure: 有保留檔者於stderr提示檔名, stdout與離開碼不變; 移走後不再提示', async () => {
        fs.writeFileSync(paths.timersFile, '{bad')
        fs.writeFileSync(`${paths.timersFile}.invalid-20200101000000000`, '{}') //先前已保留者
        let hub = await start()
        let args = ['--ensure', '--port', String(hub.port)]
        let r = await fx.cli('eventHub.mjs', args)
        assert.deepStrictEqual([r.code, r.stdout.trim()], [0, `中樞已在執行(127.0.0.1:${hub.port})`])
        assert.strictEqual(kept().length, 2)
        assert.strictEqual(r.stderr.trim(), `注意: 曾有毀損之排程檔已保留(位於事件根目錄: ${kept().join(', ')}), 其中不合格之排程未載入; 處理後移走該檔即不再提示`)
        for (let name of kept()) {
            fs.rmSync(path.join(paths.root, name))
        }
        let r2 = await fx.cli('eventHub.mjs', args)
        assert.deepStrictEqual([r2.code, r2.stdout.trim(), r2.stderr], [0, `中樞已在執行(127.0.0.1:${hub.port})`, ''])
    })

    it('前景啟動(命令列)遇排程檔讀不到: 離開碼1, 訊息記入hub.log, 不寫hub.pid', async () => {
        fs.writeFileSync(paths.timersFile, '{}')
        let release = await holdFile(paths.timersFile)
        try {
            let r = await fx.cli('eventHub.mjs', ['--port', String(await getFreePort())])
            assert.strictEqual(r.code, 1, r.stderr)
            assert.match(r.stdout, /中樞啟動失敗: 排程檔讀不到/)
            assert.match(fs.readFileSync(paths.hubLog, 'utf8'), /排程檔讀不到/)
            assert.strictEqual(fs.existsSync(paths.hubPid), false)
        }
        finally {
            await release()
        }
    })

    it('排程時間逾Date可表示之範圍: 發布端拒絕; 直接送至中樞者丟棄並記錄, 不留於排程檔', async () => {
        let hub = await start()
        let opt = { port: hub.port, eventRoot: fx.eventRoot }
        assert.strictEqual((await errOf(eventSend({ target: 'alpha', type: 't', content: 'x', at: 8.64e15 + 1 }, opt)))?.code, 'EVENT_INVALID')
        let wpc = new WPubsubClient({ url: `mqtt://${HOST}`, port: hub.port, token: readEventToken(paths) })
        wpc.on('error', () => {})
        try {
            await new Promise((resolve) => wpc.on('connect', resolve))
            await wpc.publish(TOPIC_TIMER, { kind: 'timer', dueAt: 9e15, event: mkEv('far') }, 1)
            await waitFor(() => logs.some((l) => l.startsWith('timer-')), 10000, '中樞已處理')
        }
        finally {
            await wpc.clear()
        }
        assert.ok(logs.some((l) => l === 'timer-drop: 無效之排程訊息'), JSON.stringify(logs))
        assert.strictEqual(hub.timerCount(), 0)
        //界線上之時刻仍可排程
        await eventSend({ target: 'alpha', type: 't', content: 'x', id: 'edge', at: 8.64e15 }, opt)
        await waitFor(() => hub.timerCount() === 1, 10000, '界線上之排程')
    })

    it('排程筆數極多(20萬筆)時照常啟動並排定: 到期者發布, 其餘留存', async () => {
        //於子行程起中樞: 筆數逾引數上限而拋錯者, 該行程連同中樞一併結束
        let n = 200000
        let script = path.join(fx.root, 'manyTimers.mjs')
        fs.writeFileSync(script, [
            `import fs from 'fs'`,
            `import { startEventHub } from ${JSON.stringify(new URL('../src/eventHub.mjs', import.meta.url).href)}`,
            `let mk = (id, dueAt) => ({ dueAt, event: { id, target: 'a', type: 't', source: '', time: '', content: 'x', meta: null } })`,
            `let far = Date.now() + 3600000`,
            `let o = {}`,
            `for (let i = 0; i < ${n}; i++) { o['t' + i] = mk('t' + i, far + i) }`,
            `o.due = mk('due', Date.now() - 1000)`,
            `fs.writeFileSync(${JSON.stringify(paths.timersFile)}, JSON.stringify(o))`,
            `let fired = null`,
            `let done = new Promise((resolve) => { fired = resolve })`,
            `let hub = await startEventHub({ port: ${await getFreePort()}, eventRoot: ${JSON.stringify(fx.eventRoot)}, log: (l) => l.startsWith('timer-fire') && fired(l) })`,
            `let line = await done`,
            `console.log(JSON.stringify([line, hub.timerCount()]))`,
            `await hub.stop()`,
            `process.exit(0)`,
        ].join('\n'))
        let r = await fx.cli(path.relative(path.join(fx.root, '..', '..', '..'), script), [], { timeoutMs: 90000 })
        assert.deepStrictEqual([r.code, r.stdout.trim()], [0, JSON.stringify(['timer-fire: due -> a', n])], r.stderr.slice(0, 500))
    })

    it('ensureEventHub: 等待逐次以固定間隔(就緒0.1秒、啟動0.25秒、行程結束後0.3秒), 不空轉; 未就緒者之再次探測至多2秒', async () => {
        //run, 執行一次並記下所設計時器之毫秒數與經過時間
        let run = async (o) => {
            let waits = []
            let orig = stub(globalThis, 'setTimeout', (fn, ms, ...args) => {
                waits.push(ms)
                return orig(fn, ms, ...args)
            })
            let t0 = Date.now()
            let r = null
            let err = await errOf((async () => {
                r = await ensureEventHub({ eventRoot: fx.eventRoot, ...o })
            })())
            let ms = Date.now() - t0
            restore()
            return { r, err, ms, n: (v) => waits.filter((x) => x === v).length }
        }
        let hub = await start()
        //hub.pid所記之行程存活即為就緒: 不等候, 不再探測
        assert.strictEqual(fs.readFileSync(paths.hubPid, 'utf8').trim(), String(process.pid))
        let ready = await run({ port: hub.port, timeoutMs: 3000 })
        assert.deepStrictEqual([ready.r?.state, ready.n(100), ready.n(2000)], ['running', 0, 1])
        fs.rmSync(paths.hubPid)
        let a = await run({ port: hub.port, timeoutMs: 300 })
        assert.strictEqual(a.r?.state, 'running')
        assert.ok(a.n(100) >= 1 && a.ms >= 95 * a.n(100), `就緒: ${a.n(100)}次, ${a.ms}毫秒`)
        assert.ok(a.n(2000) >= 2, `起始與未就緒各探測一次: ${a.n(2000)}`)
        await hub.stop()

        //所起之行程隨即結束(無此腳本)
        let b = await run({ port: await getFreePort(), hubScript: path.join(fx.root, 'none.mjs') })
        assert.match(b.err?.message ?? '', /^中樞啟動後立即結束, 詳見hub\.log/)
        assert.ok(b.n(250) >= 1 && b.n(300) === 1, `啟動${b.n(250)}次, 結束後${b.n(300)}次`)
        assert.ok(b.ms >= 240 * b.n(250) + 290, `${b.ms}毫秒`)
    })

    it('ensureEventHub: 所起之中樞可連而未寫下hub.pid(寫不下)者, 滿逾時仍回報started與該行程之pid', async () => {
        let port = await getFreePort()
        let script = path.join(fx.root, 'noPidHub.mjs')
        let fpPid = path.join(fx.root, 'child-pid')
        let fpReady = path.join(fx.root, 'child-ready')
        fs.writeFileSync(script, [
            `import fs from 'fs'`,
            `import net from 'net'`,
            `import WPubsubServer from 'w-pubsub/src/WPubsubServer.mjs'`,
            `import { getEventPaths, prepareEventToken } from ${JSON.stringify(new URL('../src/eventCommon.mjs', import.meta.url).href)}`,
            `fs.writeFileSync(${JSON.stringify(fpPid)}, String(process.pid))`,
            `let paths = getEventPaths({ eventRoot: ${JSON.stringify(fx.eventRoot)} })`,
            `let tk = prepareEventToken(paths)`,
            `tk.save()`,
            `new WPubsubServer({ port: ${port}, host: '127.0.0.1', storage: paths.dbDir, tokens: [tk.token] })`,
            `let t = setInterval(() => {`,
            `    let s = net.connect(${port}, '127.0.0.1', () => {`,
            `        clearInterval(t)`,
            `        s.destroy()`,
            `        fs.writeFileSync(${JSON.stringify(fpReady)}, '1')`,
            `    })`,
            `    s.on('error', () => {})`,
            `}, 50)`,
            `setTimeout(() => process.exit(0), 90000)`,
        ].join('\n'))
        //時限60秒不實等(作法同下一案): 子行程自己連得上後又滿3輪才把時刻推過時限, 其間至少探測過2次; 子行程起動之快慢不影響結果
        let skew = 0
        let turns = 0
        let nowOrig = stub(Date, 'now', () => nowOrig() + skew)
        let orig = stub(globalThis, 'setTimeout', (fn, ms, ...args) => {
            if (ms === 250 && fs.existsSync(fpReady) && ++turns >= 3) {
                skew = 60000
            }
            return orig(fn, ms, ...args)
        })
        let r = null
        let pid = 0
        try {
            r = await ensureEventHub({ port, eventRoot: fx.eventRoot, hubScript: script, timeoutMs: 60000 })
        }
        finally {
            restore()
            pid = Number(fs.readFileSync(fpPid, 'utf8'))
            process.kill(pid)
            await waitFor(() => !isPidAlive(pid), 15000, '所起之行程結束')
        }
        assert.deepStrictEqual(r, { state: 'started', port, pid })
    })

    it('ensureEventHub: 所起之行程已寫下hub.pid而仍不可連者不得回報started: 續等至逾時, 以固定訊息拒絕', async () => {
        prepareEventToken(paths).save() //已有憑證: 每次皆實際連線探測
        let script = path.join(fx.root, 'deafHub.mjs')
        fs.writeFileSync(script, [
            `import fs from 'fs'`,
            `fs.writeFileSync(${JSON.stringify(paths.hubPid)}, String(process.pid))`,
            `setTimeout(() => process.exit(0), 20000)`,
        ].join('\n'))
        let pidOf = () => {
            try {
                return Number(fs.readFileSync(paths.hubPid, 'utf8'))
            }
            catch (err) {
                return 0
            }
        }
        //時限60秒不實等: hub.pid寫下後又滿兩輪(每輪先等250毫秒)才把時刻推過時限, 故其間至少探測過一次
        let skew = 0
        let turns = 0
        let nowOrig = stub(Date, 'now', () => nowOrig() + skew)
        let orig = stub(globalThis, 'setTimeout', (fn, ms, ...args) => {
            if (ms === 250 && pidOf() > 0 && ++turns >= 2) {
                skew = 60000
            }
            return orig(fn, ms, ...args)
        })
        let r = null
        let err = null
        let pid = 0
        let alive = false
        try {
            err = await errOf((async () => {
                r = await ensureEventHub({ port: await getFreePort(), eventRoot: fx.eventRoot, hubScript: script, timeoutMs: 60000 })
            })())
        }
        finally {
            restore()
            pid = pidOf()
            alive = pid > 0 && isPidAlive(pid)
            if (alive) {
                process.kill(pid)
                await waitFor(() => !isPidAlive(pid), 15000, '所起之行程結束')
            }
        }
        assert.strictEqual(r, null)
        assert.deepStrictEqual([err?.code, err?.message], ['HUB_START', '等候逾60秒中樞仍不可連, 詳見hub.log(位於事件根目錄)'])
        assert.deepStrictEqual([turns, alive], [2, true], '判定時該行程仍存活且hub.pid已寫下')
    })

    it('ensureEventHub: 所起之行程已結束而他方中樞於其後0.3秒內才寫下憑證並可連者, 等過再探測而回報running', async () => {
        let port = await getFreePort()
        //他方中樞於該0.3秒之等待開始後才啟動(另起一輪事件迴圈), 等待於其可連後才結束; 不等即探測者此時尚無憑證, 立即得不可連
        let other = null
        let orig = stub(globalThis, 'setTimeout', (fn, ms, ...args) => {
            if (ms === 300 && other === null) {
                other = new Promise((resolve) => orig(resolve, 0)).then(() => start({ port }))
                return orig(() => other.then(() => fn(), () => fn()), 0)
            }
            return orig(fn, ms, ...args)
        })
        let r = null
        let err = null
        try {
            err = await errOf((async () => {
                r = await ensureEventHub({ port, eventRoot: fx.eventRoot, hubScript: path.join(fx.root, 'none.mjs') })
            })())
        }
        finally {
            restore()
            await other
        }
        assert.strictEqual(err, null, String(err?.message))
        assert.deepStrictEqual(r, { state: 'running', port, pid: 0 })
    })

    it('hubScript給了而無效者以固定訊息拒絕, 不起行程', async () => {
        for (let [v, why] of [['', 'must be a non-empty string'], [5, 'must be a non-empty string'], ['a\0b', 'must not contain a NUL character']]) {
            let err = await errOf(ensureEventHub({ port: await getFreePort(), eventRoot: fx.eventRoot, hubScript: v }))
            assert.strictEqual(err?.message, `invalid opt.hubScript: ${why}`)
        }
    })
})
