import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import assert from 'assert'
import { EVENT_EXIT, getEventPaths } from '../src/eventCommon.mjs'
import { writeInbox, listInbox, acquireTargetLock } from '../src/eventInbox.mjs'
import { waitEvent, streamEvent, closeTarget } from '../src/eventWait.mjs'
import { readOwner, resolveProject, ownedByOther } from '../src/eventOwner.mjs'
import { spawnSync } from 'child_process'
import { eventSend } from '../src/eventSend.mjs'
import { ensureEventHub } from '../src/eventHub.mjs'
import { getEventHookConfig, ATTENDED_ENV } from '../src/eventHook.mjs'
import { runHookConfigCli, runAckCli, runWaitCli } from '../src/cliEvent.mjs'
import { createEventFixture, getFreePort, waitFor, sleep } from './tools/eventFixture.mjs'


//對象名之擁有者(B)、交接(C)、中樞代收(D): 以真實命令列子行程與兩個暫存專案資料夾(各含.git使git根即該夾)驗離開碼與訊息; 隔離中樞(自動選埠, 事件根在暫存假家目錄)


let fx = null
let paths = null
let port = 0
let hub = null

let P = () => ['--port', String(port), '--event-root', fx.eventRoot]

//opt, 各函數共用之設定
let opt = (o = {}) => ({ port, eventRoot: fx.eventRoot, timeReconnect: 300, lockHeartbeatMs: 200, ...o })

//baseEnv, 子行程不繼承本session之專案根與互動判定變數
let baseEnv = { CLAUDE_PROJECT_DIR: undefined, [ATTENDED_ENV]: undefined }

//project, 建一個暫存專案夾(含.git, 使專案根即該夾), 回傳其實體路徑
let project = (name) => {
    let d = path.join(fx.root, 'proj', name)
    fs.mkdirSync(path.join(d, '.git'), { recursive: true })
    return fs.realpathSync.native(d)
}

//wait, 以真實命令列子行程單次等候(逾時短)
let wait = (cwd, target, extra = [], o = {}) => fx.cli('eventWait.mjs', ['--target', target, '--timeout-min', '0.02', ...P(), ...extra], { cwd, env: { ...baseEnv, ...(o.env ?? {}) } })

//cliRun, 以真實命令列子行程執行任一命令
let cliRun = (script, cwd, args, o = {}) => fx.cli(script, [...args, ...P()], { cwd, env: { ...baseEnv, ...(o.env ?? {}) }, ...o.spawnOpt })

let ackRun = (cwd, args) => fx.cli('eventAck.mjs', [...args, '--event-root', fx.eventRoot], { cwd, env: baseEnv })

let send = (target, content, id, extra = {}) => eventSend({ target, type: 'test', source: 'unit', content, id, ...extra }, { port, eventRoot: fx.eventRoot })

let outIds = (s) => s.split(/\r?\n/).filter((x) => x.trim() !== '').map((x) => JSON.parse(x).id)

let held = (target, id) => waitFor(() => fs.existsSync(path.join(paths.inboxDir(target), `${id}.json`)), 8000, `中樞代收 ${target}/${id}`)

let lockExists = (target) => waitFor(() => fs.existsSync(paths.lockFile(target)), 20000, `對象鎖 ${target}`)

let ev = (id, target, content = 'x') => ({ id, target, type: 'test', source: 'unit', time: new Date().toISOString(), content, meta: null })


describe('unit-eventOwner', function() {
    this.timeout(150000)

    beforeEach(async () => {
        fx = createEventFixture('owner')
        paths = getEventPaths({ eventRoot: fx.eventRoot })
        hub = await fx.startHub()
        port = hub.port
    })

    afterEach(async () => {
        await fx.cleanup()
    })

    describe('B 對象名綁專案', () => {
        it('同一專案之新session(含子資料夾)照常接手', async () => {
            let a = project('a')
            let sub = path.join(a, 'sub')
            fs.mkdirSync(sub)
            assert.strictEqual((await wait(a, 'own-1')).code, EVENT_EXIT.timeout)
            assert.strictEqual((await wait(sub, 'own-1')).code, EVENT_EXIT.timeout)
            assert.strictEqual((await wait(a, 'own-1')).code, EVENT_EXIT.timeout)
        })

        it('不同專案以同名訂閱即拒: eventWait、eventStream、hook皆離開碼5且訊息列現有擁有者; 拒絕者不建立對象鎖', async () => {
            let a = project('a')
            let b = project('b')
            assert.strictEqual((await wait(a, 'own-2')).code, EVENT_EXIT.timeout)
            let rw = await wait(b, 'own-2')
            assert.strictEqual(rw.code, 5, rw.stderr)
            assert.ok(rw.stderr.includes(a), rw.stderr)
            assert.strictEqual(rw.stdout, '')
            let rs = await cliRun('eventStream.mjs', b, ['--target', 'own-2', '--max-minutes', '0.02'])
            assert.strictEqual(rs.code, 5, rs.stderr)
            assert.ok(rs.stderr.includes(a), rs.stderr)
            let rh = await cliRun('eventWait.mjs', b, ['--target', 'own-2', '--hook', '--attended', '--timeout-min', '0.02'])
            assert.strictEqual(rh.code, 5, rh.stderr)
            assert.ok(rh.stderr.includes(a), rh.stderr)
            assert.strictEqual(fs.existsSync(paths.lockFile('own-2')), false)
        })

        it('拒絕者不收走事件: 事件仍由擁有者收到', async () => {
            let a = project('a')
            let b = project('b')
            assert.strictEqual((await wait(a, 'own-3')).code, EVENT_EXIT.timeout)
            await send('own-3', '只給a', 'own3-e1')
            let rb = await wait(b, 'own-3')
            assert.strictEqual(rb.code, 5, rb.stderr)
            assert.strictEqual(rb.stdout, '')
            let ra = await wait(a, 'own-3')
            assert.strictEqual(ra.code, 0, ra.stderr)
            assert.deepStrictEqual(outIds(ra.stdout), ['own3-e1'])
        })

        it('--close-target限同專案(他專案5); 釋放後他專案可用, 未確認事件移入_done/且不交給新擁有者', async () => {
            let a = project('a')
            let b = project('b')
            assert.strictEqual((await wait(a, 'own-4')).code, EVENT_EXIT.timeout)
            await send('own-4', '舊任務', 'own4-e1')
            assert.strictEqual((await wait(a, 'own-4')).code, 0) //收到而未確認
            let rb = await ackRun(b, ['--close-target', 'own-4'])
            assert.strictEqual(rb.code, 5, rb.stderr)
            assert.ok(rb.stderr.includes(a), rb.stderr)
            assert.strictEqual(listInbox(paths, 'own-4').length, 1, '他專案之close不得動事件')
            let ra = await ackRun(a, ['--close-target', 'own-4'])
            assert.strictEqual(ra.code, 0, ra.stderr)
            assert.ok(ra.stdout.includes('1 則'), ra.stdout)
            assert.strictEqual(listInbox(paths, 'own-4').length, 0)
            assert.strictEqual(fs.existsSync(path.join(paths.doneDir('own-4'), 'own4-e1.json')), true)
            let rb2 = await wait(b, 'own-4')
            assert.strictEqual(rb2.code, EVENT_EXIT.timeout, `${rb2.stdout}${rb2.stderr}`)
            let ra2 = await wait(a, 'own-4')
            assert.strictEqual(ra2.code, 5, ra2.stderr)
        })

        it('--close-target先令存活之持有者結束(不殺行程), 再釋放', async () => {
            let a = project('a')
            let child = null
            let pm = cliRun('eventStream.mjs', a, ['--target', 'own-5', '--max-minutes', '2'], { spawnOpt: { onSpawn: (c) => (child = c) } })
            await lockExists('own-5')
            let r = await ackRun(a, ['--close-target', 'own-5'])
            assert.strictEqual(r.code, 0, r.stderr)
            let h = await pm
            assert.strictEqual(h.code, 4, h.stderr)
            assert.strictEqual(child.killed, false)
            assert.strictEqual(fs.existsSync(paths.lockFile('own-5')), false)
        })

        it('本版前已有收件匣之對象: 由第一次訂閱者成為擁有者', async () => {
            let a = project('a')
            let b = project('b')
            writeInbox(paths, 'own-6', ev('own6-e1', 'own-6'))
            let ra = await wait(a, 'own-6')
            assert.strictEqual(ra.code, 0, ra.stderr)
            assert.deepStrictEqual(outIds(ra.stdout), ['own6-e1'])
            assert.strictEqual((await wait(b, 'own-6')).code, 5)
        })

        it('--owner覆寫專案根; 不同大小寫與分隔字元視為同一專案(Windows)', async () => {
            let a = project('a')
            let b = project('b')
            assert.strictEqual((await wait(a, 'own-7')).code, EVENT_EXIT.timeout)
            let r = await wait(b, 'own-7', ['--owner', a])
            assert.strictEqual(r.code, EVENT_EXIT.timeout, r.stderr)
            if (process.platform === 'win32') {
                let r2 = await wait(b, 'own-7', ['--owner', `${a.toUpperCase().replace(/\\/g, '/')}/`])
                assert.strictEqual(r2.code, EVENT_EXIT.timeout, r2.stderr)
            }
            assert.strictEqual((await wait(b, 'own-7', ['--owner', b])).code, 5)
        })

        it('hook未給--owner者以CLAUDE_PROJECT_DIR為專案根(hook之cwd未必是專案根)', async () => {
            let a = project('a')
            let b = project('b')
            assert.strictEqual((await wait(a, 'own-8')).code, EVENT_EXIT.timeout)
            let args = ['--target', 'own-8', '--hook', '--attended', '--timeout-min', '0.02']
            let r1 = await cliRun('eventWait.mjs', b, args, { env: { CLAUDE_PROJECT_DIR: a } })
            assert.strictEqual(r1.code, 0, r1.stderr)
            let r2 = await cliRun('eventWait.mjs', a, args, { env: { CLAUDE_PROJECT_DIR: b } })
            assert.strictEqual(r2.code, 5, r2.stderr)
        })

        it('擁有者紀錄毀損不視為無主: 接收端失敗(1)且不覆寫; --close-target可釋放', async () => {
            let a = project('a')
            let b = project('b')
            fs.mkdirSync(path.join(paths.root, 'owners'), { recursive: true })
            let fp = path.join(paths.root, 'owners', 'own-9.json')
            fs.writeFileSync(fp, '{ broken')
            let r = await wait(b, 'own-9')
            assert.strictEqual(r.code, EVENT_EXIT.fail, r.stderr)
            assert.ok(r.stderr.includes('對象 own-9 之擁有者紀錄'), r.stderr)
            assert.ok(r.stderr.includes('--close-target own-9'), r.stderr)
            assert.strictEqual(fs.readFileSync(fp, 'utf8'), '{ broken')
            assert.strictEqual((await ackRun(a, ['--close-target', 'own-9'])).code, 0)
            assert.strictEqual((await wait(b, 'own-9')).code, EVENT_EXIT.timeout)
        })

        it('擁有者紀錄內容不合格式者一律不視為無主', () => {
            fs.mkdirSync(paths.ownerRoot, { recursive: true })
            let fp = paths.ownerFile('own-10')
            for (let text of ['null', '[]', '"x"', '5', '{}', '{"project":""}', '{"project":5}', '{"closedAt":"1"}']) {
                fs.writeFileSync(fp, text)
                assert.throws(() => readOwner(paths, 'own-10'), (e) => e.code === 'EVENT_IO', text)
            }
            for (let rec of [{ project: 'p' }, { closedAt: 1 }]) {
                fs.writeFileSync(fp, JSON.stringify(rec))
                assert.deepStrictEqual(readOwner(paths, 'own-10'), rec)
            }
        })

        it('--close-target參數: 不可與--target或事件id並用, 缺名稱或名稱不合即離開碼2', async () => {
            //各案斷言對應之訊息: 只看離開碼2者於「旗標根本不認得」時亦成立
            let cases = [
                [['--close-target', 'x', '--target', 'x'], '--close-target 不可與 --target 或事件id並用'],
                [['--close-target', 'x', 'id1'], '--close-target 不可與 --target 或事件id並用'],
                [['--close-target'], '參數缺值: --close-target'],
                [['--close-target', '_all'], '--close-target 須為'],
                [['--close-target', 'a b'], '--close-target 須為'],
                [['--target', 'x', '--owner', fx.root, 'id1'], '--owner 須配 --close-target'],
                [['--close-target', 'x', '--owner', ''], '--owner 須為非空之資料夾路徑'],
            ]
            for (let [args, want] of cases) {
                let out = []
                let err = []
                let code = await runAckCli([...args, '--event-root', fx.eventRoot], { out: (s) => out.push(s), err: (s) => err.push(s) })
                assert.strictEqual(code, EVENT_EXIT.usage, `${args.join(' ')}: ${err.join(' ')}`)
                assert.ok(err.join('\n').includes(want), `${args.join(' ')}: ${err.join(' ')}`)
                assert.ok(err.join('\n').includes('用法:'), args.join(' '))
            }
        })

        it('--handover、--owner之參數檢查: --owner空字串與缺值即離開碼2', async () => {
            for (let [args, want] of [[['--target', 'x', '--owner', ''], '--owner 須為非空之資料夾路徑'], [['--target', 'x', '--owner'], '參數缺值: --owner']]) {
                let err = []
                let code = await runWaitCli([...args, '--event-root', fx.eventRoot], { out: () => {}, err: (s) => err.push(s) })
                assert.strictEqual(code, EVENT_EXIT.usage, err.join(' '))
                assert.ok(err.join('\n').includes(want), err.join(' '))
            }
        })
    })

    describe('D 中樞代收', () => {
        it('首次訂閱前發布之事件於首次訂閱時收到', async () => {
            let a = project('a')
            await send('hold-1', '訂閱前', 'hold1-e1')
            await held('hold-1', 'hold1-e1')
            let r = await wait(a, 'hold-1')
            assert.strictEqual(r.code, 0, r.stderr)
            assert.deepStrictEqual(outIds(r.stdout), ['hold1-e1'])
        })

        it('代收不繞過B: 代收之事件歸屬之後成為擁有者之專案, 他專案取不到', async () => {
            let a = project('a')
            let b = project('b')
            await send('hold-2', '秘', 'hold2-e1')
            await held('hold-2', 'hold2-e1')
            assert.strictEqual((await wait(a, 'hold-2')).code, 0)
            let r = await wait(b, 'hold-2')
            assert.strictEqual(r.code, 5, r.stderr)
            assert.strictEqual(r.stdout, '')
        })

        it('排程事件於首次訂閱前到期亦代收', async () => {
            let a = project('a')
            await send('hold-3', '稍後', 'hold3-e1', { at: new Date(Date.now() + 1500).toISOString() })
            await held('hold-3', 'hold3-e1')
            let r = await wait(a, 'hold-3')
            assert.strictEqual(r.code, 0, r.stderr)
            assert.deepStrictEqual(outIds(r.stdout), ['hold3-e1'])
        })

        it('_all廣播不代收(只發給已訂閱者); 不建立_all收件匣', async () => {
            await send('_all', '廣播', 'all-e1')
            await send('hold-4', '單發', 'hold4-e1')
            await held('hold-4', 'hold4-e1') //同一連線依序處理, 此件已代收即表示前一件已處理
            assert.deepStrictEqual(listInbox(paths, 'hold-4').map((e) => e.id), ['hold4-e1'])
            assert.strictEqual(fs.existsSync(path.join(paths.inboxRoot, '_all')), false)
        })

        it('已訂閱而離線之對象: 中樞代收與broker補送只通知一次', async () => {
            let a = project('a')
            assert.strictEqual((await wait(a, 'hold-5')).code, EVENT_EXIT.timeout)
            await send('hold-5', '離線期間', 'hold5-e1')
            await held('hold-5', 'hold5-e1')
            let r = await wait(a, 'hold-5')
            assert.strictEqual(r.code, 0, r.stderr)
            assert.deepStrictEqual(outIds(r.stdout), ['hold5-e1'])
            assert.strictEqual((await ackRun(a, ['--target', 'hold-5', 'hold5-e1'])).code, 0)
            assert.strictEqual((await wait(a, 'hold-5')).code, EVENT_EXIT.timeout)
        })

        it('中樞先寫入收件匣者, 在線之接收端仍即時喚醒(不待週期核對)', async () => {
            let pm = waitEvent({ target: 'hold-6', timeoutMin: 0.2, remindMin: 30 }, opt({ recheckMs: 600000, connectTimeoutMs: 8000 }))
            await lockExists('hold-6')
            await sleep(1500)
            let e = ev('hold6-e1', 'hold-6')
            writeInbox(paths, 'hold-6', e) //中樞代收先到
            await send('hold-6', e.content, e.id)
            let w = await pm
            assert.strictEqual(w.state, 'events', JSON.stringify(w))
            assert.deepStrictEqual(w.events.map((x) => x.ev.id), ['hold6-e1'])
        })

        it('--ensure回報已啟動前, 等中樞寫下自己之pid(代收之訂閱已完成)', async () => {
            let fx2 = createEventFixture('ensure')
            let pid = 0
            try {
                let p2 = await getFreePort()
                let script = path.join(fx2.root, 'slowHub.mjs')
                let pidLate = path.join(fx2.root, 'pid-written')
                let src = [
                    `import fs from 'fs'`,
                    `import WPubsubServer from ${JSON.stringify(new URL('../node_modules/w-pubsub/src/WPubsubServer.mjs', import.meta.url).href)}`,
                    `import { getEventPaths, prepareEventToken } from ${JSON.stringify(new URL('../src/eventCommon.mjs', import.meta.url).href)}`,
                    `let paths = getEventPaths({ eventRoot: ${JSON.stringify(fx2.eventRoot)} })`,
                    `fs.mkdirSync(paths.root, { recursive: true })`,
                    `let tk = prepareEventToken(paths)`,
                    `tk.save()`,
                    `new WPubsubServer({ port: ${p2}, host: '127.0.0.1', storage: paths.dbDir, tokens: [tk.token] })`,
                    `setTimeout(() => { fs.writeFileSync(${JSON.stringify(pidLate)}, '1'); fs.writeFileSync(paths.hubPid, String(process.pid)) }, 2500)`,
                    `setTimeout(() => process.exit(0), 20000)`,
                ].join('\n')
                fs.writeFileSync(script, src)
                let r = await ensureEventHub({ port: p2, eventRoot: fx2.eventRoot, hubScript: script, timeoutMs: 15000 })
                pid = r.pid
                assert.strictEqual(r.state, 'started')
                assert.strictEqual(fs.existsSync(pidLate), true, '回報時中樞尚未完成啟動')
            }
            finally {
                if (pid > 0) {
                    try {
                        process.kill(pid)
                    }
                    catch (err) {
                        //已結束
                    }
                }
                await sleep(1000)
                await fx2.cleanup()
            }
        })
    })

    describe('釋放、代收與交接之交錯', () => {
        it('釋放後才落檔之早先事件(寫入與釋放交錯)不交給新擁有者', async () => {
            let a = project('a')
            let b = project('b')
            assert.strictEqual((await wait(a, 'rel-1')).code, EVENT_EXIT.timeout)
            let old = ev('rel1-old', 'rel-1')
            await sleep(20)
            assert.strictEqual((await ackRun(a, ['--close-target', 'rel-1'])).code, 0)
            fs.mkdirSync(paths.inboxDir('rel-1'), { recursive: true })
            fs.writeFileSync(path.join(paths.inboxDir('rel-1'), 'rel1-old.json'), JSON.stringify(old)) //已通過釋放核對後才落檔之寫入
            let r = await wait(b, 'rel-1')
            assert.strictEqual(r.code, EVENT_EXIT.timeout, r.stdout)
            assert.strictEqual(r.stdout, '')
        })

        it('釋放期間發布(時刻晚於釋放)之事件不移入_done/, 由下一個訂閱者收到', async () => {
            let a = project('a')
            let b = project('b')
            assert.strictEqual((await wait(a, 'rel-2')).code, EVENT_EXIT.timeout)
            writeInbox(paths, 'rel-2', ev('rel2-new', 'rel-2'))
            let r = await closeTarget({ target: 'rel-2', owner: a }, opt({ now: () => Date.now() - 60000 }))
            assert.strictEqual(r.state, 'closed', JSON.stringify(r))
            assert.deepStrictEqual(r.moved, [])
            let w = await wait(b, 'rel-2')
            assert.strictEqual(w.code, 0, w.stderr)
            assert.deepStrictEqual(outIds(w.stdout), ['rel2-new'])
        })

        it('釋放時刻之邊界: 時間等於釋放時刻者移入_done/, 晚1毫秒者留下', async () => {
            let a = project('a')
            let at = Date.parse('2026-01-02T03:04:05.000Z')
            writeInbox(paths, 'rel-3', { ...ev('rel3-at', 'rel-3'), time: new Date(at).toISOString() })
            writeInbox(paths, 'rel-3', { ...ev('rel3-after', 'rel-3'), time: new Date(at + 1).toISOString() })
            let r = await closeTarget({ target: 'rel-3', owner: a }, opt({ now: () => at }))
            assert.deepStrictEqual(r.moved, ['rel3-at'], JSON.stringify(r))
            assert.deepStrictEqual(listInbox(paths, 'rel-3').map((e) => e.id), ['rel3-after'])
        })

        it('僅大小寫不同之對象名(Windows上同一收件匣夾)之事件不交給本對象', async () => {
            let a = project('a')
            writeInbox(paths, 'case-1', ev('case1-other', 'Case-1'))
            writeInbox(paths, 'case-1', ev('case1-mine', 'case-1'))
            let r = await wait(a, 'case-1')
            assert.strictEqual(r.code, 0, r.stderr)
            assert.deepStrictEqual(outIds(r.stdout), ['case1-mine'])
        })

        it('代收與接收端同時寫同一事件而其間已確認者: 收件匣不再留該事件', () => {
            let e = ev('race-e1', 'race-1')
            let dst = path.join(paths.inboxDir('race-1'), 'race-e1.json')
            let orig = fs.renameSync
            fs.renameSync = (from, to) => {
                if (to === dst) {
                    fs.mkdirSync(paths.doneDir('race-1'), { recursive: true })
                    fs.writeFileSync(path.join(paths.doneDir('race-1'), 'race-e1.json'), JSON.stringify(e))
                }
                return orig(from, to)
            }
            try {
                assert.strictEqual(writeInbox(paths, 'race-1', e), 'done-already')
            }
            finally {
                fs.renameSync = orig
            }
            assert.strictEqual(fs.existsSync(dst), false)
        })

        it('中樞已可連而尚未寫下存活之pid(代收未就緒)時, --ensure等就緒才回報running', async () => {
            let dead = spawnSync(process.execPath, ['-e', ''], { windowsHide: true }).pid
            fs.writeFileSync(paths.hubPid, String(dead)) //前一個中樞遺留之pid
            let late = false
            let t = setTimeout(() => {
                late = true
                fs.writeFileSync(paths.hubPid, String(process.pid))
            }, 1500)
            try {
                let r = await ensureEventHub({ port, eventRoot: fx.eventRoot, timeoutMs: 10000 })
                assert.strictEqual(r.state, 'running')
                assert.strictEqual(late, true, '回報時中樞尚未就緒')
            }
            finally {
                clearTimeout(t)
            }
        })

        it('中樞可連而始終無pid檔者: --ensure逾時限後仍回報running', async () => {
            fs.rmSync(paths.hubPid, { force: true })
            let t0 = Date.now()
            let r = await ensureEventHub({ port, eventRoot: fx.eventRoot, timeoutMs: 1200 })
            assert.strictEqual(r.state, 'running')
            let ms = Date.now() - t0
            assert.ok(ms >= 1000 && ms < 8000, `ms=${ms}`)
        })

        it('預先核對之後、寫交接請求之前才被他專案占用者: 回報owner且不要求持有者交接', async () => {
            let a = project('a')
            let b = project('b')
            let handed = false
            let held = acquireTargetLock(paths, 'ho-6', {
                role: 'stream',
                heartbeatMs: 100,
                onHandover: () => {
                    handed = true
                }
            })
            let lockFile = paths.lockFile('ho-6')
            let orig = fs.openSync
            let done = false
            fs.openSync = (p, ...rest) => {
                if (p === lockFile && rest[0] === 'wx' && !done) {
                    done = true
                    fs.mkdirSync(paths.ownerRoot, { recursive: true })
                    fs.writeFileSync(paths.ownerFile('ho-6'), JSON.stringify({ project: a, claimedAt: new Date().toISOString() }))
                }
                return orig(p, ...rest)
            }
            try {
                let w = await waitEvent({ target: 'ho-6', timeoutMin: 0.05, remindMin: 30, handover: true, owner: b }, opt({ handoverTimeoutMs: 1500 }))
                assert.strictEqual(w.state, 'owner', JSON.stringify(w))
                assert.strictEqual(handed, false)
                assert.strictEqual(fs.existsSync(paths.handoverFile('ho-6')), false)
            }
            finally {
                fs.openSync = orig
                held.release()
            }
        })

        it('close-target於預先核對之後才被他專案占用者: 回報owner且不要求持有者交接', async () => {
            let a = project('a')
            let b = project('b')
            let handed = false
            let held = acquireTargetLock(paths, 'ho-7', {
                role: 'stream',
                heartbeatMs: 100,
                onHandover: () => {
                    handed = true
                }
            })
            let lockFile = paths.lockFile('ho-7')
            let orig = fs.openSync
            let done = false
            fs.openSync = (p, ...rest) => {
                if (p === lockFile && rest[0] === 'wx' && !done) {
                    done = true
                    fs.mkdirSync(paths.ownerRoot, { recursive: true })
                    fs.writeFileSync(paths.ownerFile('ho-7'), JSON.stringify({ project: a, claimedAt: new Date().toISOString() }))
                }
                return orig(p, ...rest)
            }
            try {
                let r = await closeTarget({ target: 'ho-7', owner: b }, opt({ handoverTimeoutMs: 1500 }))
                assert.strictEqual(r.state, 'owner', JSON.stringify(r))
                assert.strictEqual(r.ownerRoot, a, JSON.stringify(r))
                assert.strictEqual(handed, false)
            }
            finally {
                fs.openSync = orig
                held.release()
            }
        })

        it('拒絕訊息列出完整之擁有者專案根(深層路徑不截斷)', async () => {
            let a = project(path.join('deep-directory-name-0123456789', 'deep-directory-name-0123456789', 'a'))
            let b = project('b')
            assert.ok(a.length > 80)
            assert.strictEqual((await wait(a, 'own-9')).code, EVENT_EXIT.timeout)
            let r = await wait(b, 'own-9')
            assert.strictEqual(r.code, 5, r.stderr)
            assert.ok(r.stderr.includes(a), r.stderr)
        })

        it('代收寫入失敗: 由broker重送至多5次後放棄該則並記錄, 失敗次數依對象與id分別計, 不擋其他事件', async () => {
            let lines = []
            let fx2 = createEventFixture('holdfail')
            let p2 = getEventPaths({ eventRoot: fx2.eventRoot })
            let h2 = await fx2.startHub({ opt: { log: (l) => lines.push(l) } })
            let port2 = h2.port
            try {
                for (let t of ['bad-a', 'bad-b']) {
                    fs.mkdirSync(p2.inboxRoot, { recursive: true })
                    fs.writeFileSync(p2.inboxDir(t), 'x') //收件匣路徑被檔案占住, 寫入必失敗
                }
                let s = (target, id) => eventSend({ target, type: 'test', source: 'unit', content: 'x', id }, { port: port2, eventRoot: fx2.eventRoot })
                await s('bad-a', 'same-id')
                await s('bad-b', 'same-id')
                await s('good', 'good-1')
                let count = (re) => lines.filter((l) => re.test(l)).length
                await waitFor(() => count(/^hold-failed: same-id -> bad-a /) === 1 && count(/^hold-failed: same-id -> bad-b /) === 1, 60000, '兩對象皆放棄')
                assert.strictEqual(count(/^hold-retry: same-id -> bad-a \([A-Z]+\)$/), 4, lines.join('\n'))
                assert.strictEqual(count(/^hold-retry: same-id -> bad-b \([A-Z]+\)$/), 4, lines.join('\n'))
                assert.strictEqual(count(/^hold-failed: same-id -> bad-a \([A-Z]+\)$/), 1, lines.join('\n'))
                //放棄後失敗次數歸零: 同一事件再送一次仍先重送4次
                await s('bad-a', 'same-id')
                await waitFor(() => count(/^hold-failed: same-id -> bad-a /) === 2, 60000, '第二輪亦放棄')
                assert.strictEqual(count(/^hold-retry: same-id -> bad-a /), 8, lines.join('\n'))
                await waitFor(() => fs.existsSync(path.join(p2.inboxDir('good'), 'good-1.json')), 20000, '其他對象照常代收')
            }
            finally {
                await h2.stop()
                await fx2.cleanup()
            }
        })
    })

    describe('C 交接', () => {
        it('--handover: 持有者(eventStream)自行結束, 新接收端10秒內接手', async () => {
            let a = project('a')
            let child = null
            let pm = cliRun('eventStream.mjs', a, ['--target', 'ho-1', '--max-minutes', '2'], { spawnOpt: { onSpawn: (c) => (child = c) } })
            await lockExists('ho-1')
            await sleep(500)
            let r = await wait(a, 'ho-1', ['--handover'])
            assert.strictEqual(r.code, EVENT_EXIT.timeout, r.stderr)
            assert.ok(r.ms < 12000, `ms=${r.ms}`)
            let h = await pm
            assert.strictEqual(h.code, 4, h.stderr)
            assert.ok(h.stderr.includes('交接'), h.stderr)
            assert.strictEqual(child.killed, false)
        })

        it('串流持有者交接時不遺失事件: 尚未印出者由新接收端收到', async () => {
            let a = project('a')
            let oldSeen = []
            let newSeen = []
            let ac = new AbortController()
            let cfg = { maxMinutes: 2, remindMin: 30, owner: a }
            //舊持有者心跳取短(20ms, 遠小於串流合併印出之100ms): 交接請求寫入後才抵達舊持有者之事件, 其印出計時器之到期必晚於下一次心跳, 舊持有者必先交接
            let pmOld = streamEvent({ ...cfg, target: 'ho-2', onEvents: (l) => l.forEach((x) => oldSeen.push(x.ev.id)) }, opt({ recheckMs: 600000, settleMs: 100, lockHeartbeatMs: 20 }))
            await lockExists('ho-2')
            await send('ho-2', 'probe', 'ho2-probe')
            await waitFor(() => oldSeen.includes('ho2-probe'), 20000, '持有者已上線')
            await sleep(500) //probe抵達時可能另排了一次合併印出(100ms, 同一事件迴圈依到期順序執行): 待其跑完, 下一則才確定不由舊持有者印出
            writeInbox(paths, 'ho-2', ev('ho2-unprinted', 'ho-2')) //已收入收件匣而未印出
            let pmNew = streamEvent({
                ...cfg,
                target: 'ho-2',
                handover: true,
                onEvents: (l) => {
                    l.forEach((x) => newSeen.push(x.ev.id))
                },
                signal: ac.signal
            }, opt({ settleMs: 100 }))
            let sent = []
            for (let i = 0; i < 6; i++) {
                await send('ho-2', `burst${i}`, `ho2-b${i}`)
                sent.push(`ho2-b${i}`)
                await sleep(400)
            }
            let old = await pmOld
            assert.strictEqual(old.state, 'handover', JSON.stringify(old))
            await waitFor(() => ['ho2-unprinted', ...sent].every((id) => oldSeen.includes(id) || newSeen.includes(id)), 20000, '每則事件皆已印出')
            assert.ok(newSeen.includes('ho2-unprinted'), `old=${oldSeen} new=${newSeen}`)
            ac.abort()
            assert.strictEqual((await pmNew).state, 'ended')
        })

        it('持有者為hook: 交接時以0結束且不叫醒; 持有者為eventWait: 以4結束', async () => {
            let a = project('a')
            let pmHook = cliRun('eventWait.mjs', a, ['--target', 'ho-3', '--hook', '--attended', '--timeout-min', '2'])
            await lockExists('ho-3')
            await sleep(500)
            let r = await wait(a, 'ho-3', ['--handover'])
            assert.strictEqual(r.code, EVENT_EXIT.timeout, r.stderr)
            let h = await pmHook
            assert.strictEqual(h.code, 0, h.stderr)
            assert.strictEqual(h.stderr, '')

            let pmWait = cliRun('eventWait.mjs', a, ['--target', 'ho-3b', '--timeout-min', '2'])
            await lockExists('ho-3b')
            await sleep(500)
            let r2 = await wait(a, 'ho-3b', ['--handover'])
            assert.strictEqual(r2.code, EVENT_EXIT.timeout, r2.stderr)
            let h2 = await pmWait
            assert.strictEqual(h2.code, 4, h2.stderr)
            assert.ok(h2.stderr.includes('交接'), h2.stderr)
        })

        it('無持有者時--handover照常', async () => {
            let a = project('a')
            let r = await wait(a, 'ho-4', ['--handover'])
            assert.strictEqual(r.code, EVENT_EXIT.timeout, r.stderr)
        })

        it('持有者未回應(舊版接收端)者逾時回busy, 並撤回請求', async () => {
            let a = project('a')
            let lock = acquireTargetLock(paths, 'ho-5', { role: 'stream' }) //舊版持有者: 不理會交接請求
            assert.strictEqual(lock.busy, false)
            try {
                let fp = path.join(paths.lockRoot, 'ho-5.handover')
                let pm = waitEvent({ target: 'ho-5', timeoutMin: 0.1, remindMin: 30, handover: true, owner: a }, opt({ handoverTimeoutMs: 1200 }))
                await waitFor(() => fs.existsSync(fp), 5000, '交接請求已寫入')
                let w = await pm
                assert.strictEqual(w.state, 'busy', JSON.stringify(w))
                assert.strictEqual(fs.existsSync(fp), false, '逾時後撤回請求')
            }
            finally {
                lock.release()
            }
        })

        it('函式庫之handover、owner、cwd給了非預期值視為未給: 非true不請求交接, 非非空字串之owner以cwd判定專案', async () => {
            let a = project('a')
            let asked = 0
            let lock = acquireTargetLock(paths, 'ho-k3', {
                role: 'stream',
                heartbeatMs: 100,
                onHandover: () => {
                    asked++
                }
            })
            try {
                for (let handover of ['false', 1, 'true']) {
                    let w = await waitEvent({ target: 'ho-k3', timeoutMin: 0.02, remindMin: 30, handover, owner: a }, opt({ handoverTimeoutMs: 600 }))
                    assert.strictEqual(w.state, 'busy', JSON.stringify(w))
                }
                assert.strictEqual(asked, 0)
            }
            finally {
                lock.release()
            }
            let ownerOf = (t) => JSON.parse(fs.readFileSync(paths.ownerFile(t), 'utf8')).project
            for (let [t, owner] of [['k3-num', 123], ['k3-null', null], ['k3-empty', '']]) {
                let w = await waitEvent({ target: t, timeoutMin: 0.02, remindMin: 30, owner, cwd: a }, opt({ settleMs: 100 }))
                assert.strictEqual(w.state, 'timeout', JSON.stringify(w))
                assert.strictEqual(ownerOf(t), a)
            }
            let w = await waitEvent({ target: 'k3-cwd', timeoutMin: 0.02, remindMin: 30, cwd: 5 }, opt({ settleMs: 100 }))
            assert.strictEqual(w.state, 'timeout', JSON.stringify(w))
            assert.strictEqual(ownerOf('k3-cwd'), fs.realpathSync.native(process.cwd()))
        })

        it('專案根之比對鍵: 尚不存在之資料夾, 經連結與直接所指者視為同一專案; 懸空之連結依其所指; 循環之連結以所給之路徑比對', () => {
            let dir = path.join(fs.realpathSync.native(fx.root), 'keys')
            let real = path.join(dir, 'real')
            fs.mkdirSync(real, { recursive: true })
            let links = { link: real, hang: path.join(dir, 'gone'), loop1: path.join(dir, 'loop2'), loop2: path.join(dir, 'loop1') }
            let made = []
            let same = (x, y) => {
                let px = resolveProject({ owner: x })
                assert.strictEqual(px.root, path.resolve(x), '專案根照所給之路徑記錄')
                assert.strictEqual(px.key, resolveProject({ owner: y }).key, x)
                assert.strictEqual(ownedByOther({ project: y }, px), '')
                assert.strictEqual(ownedByOther({ project: x }, resolveProject({ owner: y })), '')
            }
            try {
                for (let [k, target] of Object.entries(links)) {
                    fs.symlinkSync(target, path.join(dir, k), 'junction')
                    made.push(path.join(dir, k))
                }
                same(path.join(dir, 'link'), real)
                same(path.join(dir, 'link', 'sub', 'deep'), path.join(real, 'sub', 'deep'))
                same(path.join(dir, 'link', 'sub') + path.sep, path.join(real, 'sub'))
                same(path.join(dir, 'hang'), path.join(dir, 'gone'))
                same(path.join(dir, 'hang', 'sub'), path.join(dir, 'gone', 'sub'))
                let p1 = resolveProject({ owner: path.join(dir, 'link', 'sub') })
                assert.strictEqual(ownedByOther({ project: path.join(real, 'sub2') }, p1), path.join(real, 'sub2'), '不同資料夾為他專案')
                let fold = (s) => (process.platform === 'win32' ? s.toLowerCase() : s)
                assert.strictEqual(resolveProject({ owner: path.join(dir, 'loop1', 'x') }).key, fold(path.join(dir, 'loop1', 'x')))
            }
            finally {
                made.forEach((fp) => fs.unlinkSync(fp))
            }
            assert.ok(fs.existsSync(real))
        })

        it('eventHookConfig之--handover與--owner帶入hook命令; 未給則不帶', async () => {
            let a = project('a')
            let base = getEventHookConfig({ target: 'x' })
            assert.ok(!base.command.includes('--handover') && !base.command.includes('--owner'))
            let c = getEventHookConfig({ target: 'x', handover: true, owner: a })
            assert.ok(c.command.includes(' --handover'), c.command)
            assert.ok(c.command.includes(`--owner "${a.split(path.sep).join('/')}"`), c.command)
            let out = []
            let code = await runHookConfigCli(['--target', 'x', '--handover', '--owner', a], { out: (s) => out.push(s), err: () => {} })
            assert.strictEqual(code, 0)
            assert.ok(out.join('').includes('--handover'), out.join(''))
            assert.throws(() => getEventHookConfig({ target: 'x', owner: 'a"b' }), (e) => e.code === 'EVENT_INVALID')
        })
    })
})
