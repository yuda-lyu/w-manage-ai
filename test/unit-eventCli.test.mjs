import './tools/testHome.mjs'
import fs from 'fs'
import os from 'os'
import net from 'net'
import path from 'path'
import assert from 'assert'
import isPidAlive from 'wsemi/src/isPidAlive.mjs'
import { spawn } from 'child_process'
import { fileURLToPath } from 'url'
import { getEventPaths, readEventToken, DEFAULT_PORT, EVENT_EXIT, HOOK_WAKE } from '../src/eventCommon.mjs'
import { listInbox, readNotified } from '../src/eventInbox.mjs'
import { openReceiver } from '../src/eventReceiver.mjs'
import { runHook, ATTENDED_ENV } from '../src/eventHook.mjs'
import { waitEvent, streamEvent, ackEvent, closeTarget } from '../src/eventWait.mjs'
import { eventSend } from '../src/eventSend.mjs'
import { probeHub } from '../src/eventClient.mjs'
import { runHubCli, runSendCli, runWaitCli, runStreamCli, runAckCli, runHookConfigCli, parseEventFlags } from '../src/cliEvent.mjs'
import { createEventFixture, getFreePort, sleep, waitFor } from './tools/eventFixture.mjs'


//事件通知之命令列與Stop hook(R13): 真實命令列子行程(家目錄指向暫存假家目錄, 連自動選埠之真實中樞)驗離開碼、輸出與hook行為; 參數錯誤另以行程內呼叫逐項驗證(含用法文字之正向證據)


let rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

let fx = null
let paths = null
let port = 0
let hub = null

//於子行程環境明確設定(或移除)互動判定之環境變數; 本測試所在之session可能已設為'0'或'1', 不可繼承
let attendedEnv = (v) => ({ [ATTENDED_ENV]: v })

let P = () => ['--port', String(port)]

//register, 讓對象先訂閱(建立持久session)後離線: 首次連線之前發布之事件中樞不保留
async function register(...targets) {
    for (let t of targets) {
        let rcv = await openReceiver(t, { port, eventRoot: fx.eventRoot })
        await rcv.stop()
    }
}

//send, 以真實命令列子行程發布
let send = (args) => fx.cli('eventSend.mjs', [...P(), ...args])

//cap, 行程內呼叫run*Cli並收集輸出
async function cap(fn, args, env = {}) {
    let out = []
    let err = []
    let code = await fn(args, { ...env, out: (s) => out.push(s), err: (s) => err.push(s) })
    return { code, out: out.join('\n'), err: err.join('\n') }
}

let jsonLines = (s) => s.split(/\r?\n/).filter((x) => x.trim() !== '').map((x) => JSON.parse(x))


describe('unit-eventCli', function() {
    this.timeout(150000)

    beforeEach(async () => {
        fx = createEventFixture('cli')
        paths = getEventPaths({ eventRoot: fx.eventRoot })
        hub = await fx.startHub()
        port = hub.port
    })

    afterEach(async () => {
        await fx.cleanup()
    })

    describe('測試隔離', () => {
        it('夾具之事件根在暫存假家目錄(不是真實家目錄), 埠不是預設埠與8899', () => {
            assert.notStrictEqual(path.resolve(fx.eventRoot), path.resolve(path.join(os.userInfo().homedir, '.w-manage-ai', 'event'))) //真實家目錄(os.homedir已被testHome改指假夾)
            assert.ok(path.resolve(fx.eventRoot).startsWith(path.resolve(rootDir, 'test', '_tmp')))
            assert.ok(port !== DEFAULT_PORT && port !== 8899)
            assert.strictEqual(EVENT_EXIT.timeout, 3)
            assert.strictEqual(EVENT_EXIT.busy, 4)
            assert.strictEqual(HOOK_WAKE, 2)
        })
    })

    describe('參數錯誤(行程內, 離開碼2且於stderr印用法, stdout不輸出)', () => {
        let bad = async (fn, args, why) => {
            let r = await cap(fn, args, { opt: { eventRoot: fx.eventRoot, port } })
            assert.strictEqual(r.code, 2, `${why}: code=${r.code} err=${r.err}`)
            assert.match(r.err, /用法:/, why)
            assert.strictEqual(r.out, '', why)
        }

        it('parseEventFlags: 缺值、重複、不認得者拋錯; --之後一律為位置引數', () => {
            assert.throws(() => parseEventFlags(['--a'], { values: ['--a'] }), /缺值/)
            assert.throws(() => parseEventFlags(['--a', '--b'], { values: ['--a', '--b'] }), /缺值/)
            assert.throws(() => parseEventFlags(['--a', '1', '--a', '2'], { values: ['--a'] }), /重複/)
            assert.throws(() => parseEventFlags(['--f', '--f'], { flags: ['--f'] }), /重複/)
            assert.throws(() => parseEventFlags(['--x'], { values: ['--a'], positional: true }), /不認得/)
            let r = parseEventFlags(['--a', '1', 'p1', '--', '--p2', 'p3'], { values: ['--a'], positional: true })
            assert.deepStrictEqual(r.pos, ['p1', '--p2', 'p3'])
            assert.strictEqual(r.o['--a'], '1')
        })

        it('eventSend', async () => {
            await bad(runSendCli, [], '無參數')
            await bad(runSendCli, ['--target', 'a', '--type', 't'], '缺內容')
            await bad(runSendCli, ['--target', 'a', 'x'], '缺type')
            await bad(runSendCli, ['--type', 't', 'x'], '缺target')
            await bad(runSendCli, ['--target', 'a', '--type', 't', 'x', '--at', '2999-01-01T00:00:00Z', '--after-min', '1'], 'at與after-min並用')
            await bad(runSendCli, ['--target', 'a', '--type', 't', 'x', '--after-min', '0'], 'after-min為0')
            await bad(runSendCli, ['--target', 'a', '--type', 't', 'x', '--after-min', 'abc'], 'after-min非數字')
            await bad(runSendCli, ['--target', 'a', '--type', 't', 'x', '--at', 'tomorrow'], 'at無法解析')
            await bad(runSendCli, ['--target', 'a', '--type', 't', 'x', '--timeout-sec', '0'], 'timeout-sec為0')
            await bad(runSendCli, ['--target', 'a', '--type', 't', 'x', '--bogus'], '不認得之旗標')
            await bad(runSendCli, ['--target', 'a b', '--type', 't', 'x'], 'target含空白')
            await bad(runSendCli, ['--target', 'a', '--type', 'bad type', 'x'], 'type含空白')
            await bad(runSendCli, ['--target', 'a', '--type', 't', '--port', '70000', 'x'], 'port超界')
            await bad(runSendCli, ['--target', 'a', '--type', 't', 'x'.repeat(16385)], '內容16385位元組')
            await bad(runSendCli, ['--target', 'a', '--type', 't', '中'.repeat(5462)], '內容為16386位元組之多位元組字')
        })

        it('eventWait、eventStream、eventAck、eventHub、eventHookConfig', async () => {
            await bad(runWaitCli, [], '無參數')
            await bad(runWaitCli, ['--target', '_all'], 'target為_all')
            await bad(runWaitCli, ['--target', 'a', '--timeout-min', '0'], 'timeout-min為0')
            await bad(runWaitCli, ['--target', 'a', '--timeout-min', 'x'], 'timeout-min非數字')
            await bad(runWaitCli, ['--target', 'a', '--timeout-min'], 'timeout-min缺值')
            await bad(runWaitCli, ['--target', 'a', '--remind-min', '-1'], 'remind-min為負')
            await bad(runWaitCli, ['--target', 'a', '--attended'], 'attended未配hook')
            await bad(runWaitCli, ['--target', 'a', '--hook', '--hook'], 'hook重複')
            await bad(runWaitCli, ['--target', 'a', '--bogus'], '不認得之旗標')
            await bad(runStreamCli, [], '串流無參數')
            await bad(runStreamCli, ['--target', 'a', '--max-minutes', '0'], 'max-minutes為0')
            await bad(runAckCli, [], '確認無參數')
            await bad(runAckCli, ['--target', 'a'], '確認缺id')
            await bad(runAckCli, ['--target', 'a', 'a/b'], '確認id含斜線')
            await bad(runHubCli, ['--timeout-sec', '5'], 'timeout-sec未配ensure')
            await bad(runHubCli, ['--ensure', '--timeout-sec', '0'], 'timeout-sec為0')
            await bad(runHubCli, ['--bogus'], '中樞不認得之旗標')
            await bad(runHookConfigCli, [], '設定片段無參數')
            await bad(runHookConfigCli, ['--target', '_all'], '設定片段target為_all')
            await bad(runHookConfigCli, ['--target', 'a', '--timeout-sec', '59'], 'timeout-sec不足120')
            await bad(runHookConfigCli, ['--target', 'a', '--timeout-sec', '119'], 'timeout-sec為119(等候1分鐘將與hook之timeout相同)')
            await bad(runHookConfigCli, ['--target', 'a', '--remind-min', 'x'], 'remind-min非數字')
        })

        it('--event-root為空字串: 全部命令皆拒絕(path.resolve會把空字串解析為目前之工作目錄, 事件資料將落在工作目錄)', async () => {
            await bad(runSendCli, ['--target', 'a', '--type', 't', '--event-root', '', 'x'], 'eventSend')
            await bad(runWaitCli, ['--target', 'a', '--event-root', ''], 'eventWait')
            await bad(runWaitCli, ['--target', 'a', '--hook', '--event-root', ''], 'eventWait --hook')
            await bad(runStreamCli, ['--target', 'a', '--event-root', ''], 'eventStream')
            await bad(runAckCli, ['--target', 'a', 'x', '--event-root', ''], 'eventAck')
            await bad(runHubCli, ['--event-root', ''], 'eventHub')
            await bad(runHookConfigCli, ['--target', 'a', '--event-root', ''], 'eventHookConfig')
            //以該參數之固定訊息拒絕(正向證據: 不是其他檢查所擋)
            for (let [fn, args] of [[runSendCli, ['--target', 'a', '--type', 't', '--event-root', '', 'x']], [runHubCli, ['--event-root', '']]]) {
                let r = await cap(fn, args, { opt: { eventRoot: fx.eventRoot, port } })
                assert.match(r.err, /^--event-root 須為非空之資料夾路徑\(空字串會被解析為目前之工作目錄\)\n用法:/)
            }
        })

        it('對象名為Windows保留之裝置名: 全部命令以離開碼2拒絕並說明, 全部函數以EVENT_INVALID拒絕, 不連線、不建立任何檔案', async () => {
            let opt = { eventRoot: path.join(fx.root, 'unused'), port }
            //各命令之說明: 只有發布者可給_all(其對象由函數核對, 訊息不帶旗標之--)
            let ruleOf = (fn) => (fn === runSendCli ? /^target須為英數[^\n]*\(_all為廣播; 不可為Windows保留名[^\n]*\n用法:/ : /^--(?:close-)?target 須為英數[^\n]*\(不可為_all或Windows保留名[^\n]*\n用法:/)
            for (let v of ['nul', 'CON', 'Com1']) {
                for (let [fn, args] of [
                    [runSendCli, ['--target', v, '--type', 't', 'x']],
                    [runWaitCli, ['--target', v]],
                    [runWaitCli, ['--target', v, '--hook', '--attended']],
                    [runStreamCli, ['--target', v]],
                    [runAckCli, ['--target', v, 'ev1']],
                    [runAckCli, ['--close-target', v]],
                    [runHookConfigCli, ['--target', v]],
                ]) {
                    let r = await cap(fn, args, { opt })
                    assert.deepStrictEqual([r.code, r.out], [2, ''], `${fn.name} ${args.join(' ')}: ${r.err}`)
                    assert.match(r.err, ruleOf(fn), `${fn.name} ${args.join(' ')}`)
                }
                for (let [name, fn] of [
                    ['eventSend', () => eventSend({ target: v, type: 't', content: 'x' }, opt)],
                    ['waitEvent', () => waitEvent({ target: v, timeoutMin: 0.05 }, opt)],
                    ['streamEvent', () => streamEvent({ target: v, maxMinutes: 0.05 }, opt)],
                    ['runHook', () => runHook({ target: v, timeoutMin: 0.05, attended: true }, {}, opt)],
                    ['ackEvent', async () => ackEvent(v, ['ev1'], opt)],
                    ['closeTarget', () => closeTarget({ target: v }, opt)],
                ]) {
                    await assert.rejects(fn, { code: 'EVENT_INVALID', message: /Windows保留名/ }, `${name} ${v}`)
                }
            }
            assert.strictEqual(fs.existsSync(opt.eventRoot), false)
        })

        it('eventHookConfig --owner為相對路徑而工作目錄含$: 離開碼2, 不印出命令(真實命令列)', async () => {
            let cwd = path.join(fx.root, 'work$1dir')
            fs.mkdirSync(cwd)
            let r = await fx.cli('eventHookConfig.mjs', ['--target', 'a', '--owner', '.'], { cwd })
            assert.deepStrictEqual([r.code, r.stdout], [2, ''], r.stderr)
            assert.match(r.stderr, /^owner須為非空路徑/)
        })

        it('設定片段之命令可被eventWait之命令列接受: 極小之提醒間隔亦然', async () => {
            let r = await cap(runHookConfigCli, ['--target', 'a', '--remind-min', '0.0000001'])
            assert.strictEqual(r.code, 0, r.err)
            let m = /--target a --hook .*$/.exec(JSON.parse(r.out).hooks.Stop[0].hooks[0].command)
            assert.match(m[0], / --remind-min 0\.0000001(?: |$)/)
            let w = await cap(runWaitCli, m[0].split(' '), { opt: { eventRoot: fx.eventRoot, port }, env: attendedEnv('0'), stdinText: '' }) //非互動: 參數通過後立即以0結束
            assert.deepStrictEqual([w.code, w.err], [0, ''])
        })

        it('eventHookConfig: 設定片段之驗證失敗(命令用之路徑含雙引號)亦為用法錯誤(離開碼2、stdout無輸出), 不以例外結束', async () => {
            let outs = []
            let errs = []
            let code = await runHookConfigCli(['--target', 'a'], { out: (s) => outs.push(s), err: (s) => errs.push(s), nodePath: `${path.parse(process.cwd()).root}x"y`, scriptPath: path.join(rootDir, 'eventWait.mjs') })
            assert.strictEqual(code, 2)
            assert.deepStrictEqual(outs, [])
            assert.match(errs.join('\n'), /^nodePath須為非空路徑[\s\S]*用法:/)
        })

        it('內容邊界: 恰16384位元組(含多位元組字)可發布並完整收到, 內容以--隔開之位置引數可含--開頭之字', async () => {
            let opt = { eventRoot: fx.eventRoot, port }
            let rcv = await openReceiver('alpha', opt) //接收端在線才寫入收件匣
            let c1 = 'x'.repeat(16384)
            let c2 = '中'.repeat(5461) + 'a' //5461*3+1 = 16384位元組
            assert.strictEqual(Buffer.byteLength(c1), 16384)
            assert.strictEqual(Buffer.byteLength(c2), 16384)
            try {
                let r1 = await cap(runSendCli, ['--target', 'alpha', '--type', 't', c1], { opt })
                assert.strictEqual(r1.code, 0, r1.err)
                let r2 = await cap(runSendCli, ['--target', 'alpha', '--type', 't', c2], { opt })
                assert.strictEqual(r2.code, 0, r2.err)
                let r3 = await cap(runSendCli, ['--target', 'alpha', '--type', 't', '--source', 'src1', '--', '--weird', 'content'], { opt })
                assert.strictEqual(r3.code, 0, r3.err)
                await waitFor(() => listInbox(paths, 'alpha').length === 3, 20000, '三則皆到')
            }
            finally {
                await rcv.stop()
            }
            let list = listInbox(paths, 'alpha')
            assert.deepStrictEqual(list.map((e) => e.content).sort(), [c1, c2, '--weird content'].sort())
            assert.ok(list.some((e) => e.source === 'src1'))
        })
    })

    describe('命令列行程: 發布、等候、確認', () => {
        it('發布→等候→逾時→確認之完整流程與各離開碼', async () => {
            await register('alpha')
            let s = await send(['--target', 'alpha', '--type', 'task', '--source', 'tester', '請處理 A'])
            assert.strictEqual(s.code, 0, s.stderr)
            let m = /^已發布: ([0-9a-f-]{36})\(alpha, task\)$/m.exec(s.stdout)
            assert.ok(m, s.stdout)
            let id = m[1]

            //等候: 取得該事件, 一行JSON
            let w1 = await fx.cli('eventWait.mjs', [...P(), '--target', 'alpha', '--timeout-min', '0.3'])
            assert.strictEqual(w1.code, 0, w1.stderr)
            let rows = jsonLines(w1.stdout)
            assert.strictEqual(rows.length, 1)
            assert.deepStrictEqual({ id: rows[0].id, target: rows[0].target, type: rows[0].type, source: rows[0].source, content: rows[0].content, reminder: rows[0].reminder }, { id, target: 'alpha', type: 'task', source: 'tester', content: '請處理 A', reminder: false })
            assert.match(rows[0].time, /^\d{4}-\d{2}-\d{2}T/)

            //已通知而未確認: 未逾提醒時間不再回傳, 逾時為3
            let w2 = await fx.cli('eventWait.mjs', [...P(), '--target', 'alpha', '--timeout-min', '0.03'])
            assert.strictEqual(w2.code, 3, w2.stderr)
            assert.match(w2.stderr, /等候逾時/)
            assert.strictEqual(w2.stdout, '')

            //--remind-min 0: 已通知而未確認者即再回傳, 標reminder
            let w3 = await fx.cli('eventWait.mjs', [...P(), '--target', 'alpha', '--timeout-min', '0.3', '--remind-min', '0'])
            assert.strictEqual(w3.code, 0, w3.stderr)
            assert.deepStrictEqual(jsonLines(w3.stdout).map((x) => [x.id, x.reminder]), [[id, true]])

            //確認: 0; 再確認為「先前已確認」仍0; 查無之id為1; 不合法之id為2
            let a1 = await fx.cli('eventAck.mjs', ['--target', 'alpha', id])
            assert.strictEqual(a1.code, 0, a1.stderr)
            assert.match(a1.stdout, new RegExp(`已確認: ${id}`))
            assert.strictEqual(listInbox(paths, 'alpha').length, 0)
            assert.ok(fs.existsSync(path.join(paths.doneDir('alpha'), `${id}.json`)))
            let a2 = await fx.cli('eventAck.mjs', ['--target', 'alpha', id])
            assert.strictEqual(a2.code, 0)
            assert.match(a2.stdout, /先前已確認/)
            let a3 = await fx.cli('eventAck.mjs', ['--target', 'alpha', 'no-such-id'])
            assert.strictEqual(a3.code, 1)
            assert.match(a3.stderr, /查無此事件: no-such-id/)
            let a4 = await fx.cli('eventAck.mjs', ['--target', 'alpha', 'a/b'])
            assert.strictEqual(a4.code, 2)
            assert.match(a4.stderr, /用法:/)

            //確認後再等候: 逾時(已無待通知)
            let w4 = await fx.cli('eventWait.mjs', [...P(), '--target', 'alpha', '--timeout-min', '0.03', '--remind-min', '0'])
            assert.strictEqual(w4.code, 3)
        })

        it('排程發布: --after-min交中樞計時, 輸出「已排程」, 到期後可收到', async () => {
            await register('alpha')
            let s = await send(['--target', 'alpha', '--type', 'timer', '--after-min', '0.05', '稍後'])
            assert.strictEqual(s.code, 0, s.stderr)
            assert.match(s.stdout, /^已排程: [0-9a-f-]{36}\(alpha, timer, 到期 /m)
            assert.strictEqual(listInbox(paths, 'alpha').length, 0)
            let w = await fx.cli('eventWait.mjs', [...P(), '--target', 'alpha', '--timeout-min', '0.5'])
            assert.strictEqual(w.code, 0, w.stderr)
            assert.deepStrictEqual(jsonLines(w.stdout).map((x) => x.content), ['稍後'])
        })

        it('預設事件根為(假)家目錄下之.w-manage-ai/event: 未給--event-root時與夾具之中樞一致', async () => {
            //夾具之中樞以fx.eventRoot啟動; 命令列子行程以假家目錄解析預設根, 兩者相同才連得上
            let s = await send(['--target', 'beta', '--type', 't', 'hello'])
            assert.strictEqual(s.code, 0, s.stderr)
            assert.ok(fs.existsSync(path.join(fx.home, '.w-manage-ai', 'event', 'token')))
        })

        it('中樞不可連: 發布、等候、串流皆離開碼1, 訊息指向eventHub --ensure, 且不自動啟動中樞', async () => {
            await hub.stop()
            let s = await send(['--target', 'alpha', '--type', 't', 'x'])
            assert.strictEqual(s.code, 1)
            assert.match(s.stderr, /eventHub --ensure/)
            let w = await fx.cli('eventWait.mjs', [...P(), '--target', 'alpha', '--timeout-min', '0.05'])
            assert.strictEqual(w.code, 1)
            assert.match(w.stderr, /eventHub --ensure/)
            let st = await fx.cli('eventStream.mjs', [...P(), '--target', 'alpha', '--max-minutes', '0.05'])
            assert.strictEqual(st.code, 1)
            assert.match(st.stderr, /eventHub --ensure/)
            assert.strictEqual(await probeHub({ port, token: readEventToken(paths), timeoutMs: 1500 }), false)
        })

        it('對象已有接收端: eventWait與eventStream離開碼4(不影響原接收端)', async () => {
            await register('alpha')
            let first = null
            let onSpawn = (c) => {
                first = c
            }
            let pm1 = fx.cli('eventWait.mjs', [...P(), '--target', 'alpha', '--timeout-min', '1'], { onSpawn })
            await waitFor(() => fs.existsSync(paths.lockFile('alpha')), 30000, '第一個接收端取得對象鎖')
            let w = await fx.cli('eventWait.mjs', [...P(), '--target', 'alpha', '--timeout-min', '0.05'])
            assert.strictEqual(w.code, 4)
            assert.match(w.stderr, /已有接收端在等候/)
            let st = await fx.cli('eventStream.mjs', [...P(), '--target', 'alpha', '--max-minutes', '0.05'])
            assert.strictEqual(st.code, 4)
            //原接收端仍運作: 發布後收到
            let s = await send(['--target', 'alpha', '--type', 't', 'x'])
            assert.strictEqual(s.code, 0, s.stderr)
            let r1 = await pm1
            assert.strictEqual(r1.code, 0, r1.stderr)
            assert.strictEqual(jsonLines(r1.stdout).length, 1)
            assert.ok(first !== null)
        })
    })

    describe('eventStream', () => {
        it('啟動時先印待通知者, 其後每有新事件即印一行JSON, 滿--max-minutes以0結束', async () => {
            await register('alpha')
            assert.strictEqual((await send(['--target', 'alpha', '--type', 't', 'pre'])).code, 0)
            let buf = ''
            let onSpawn = (c) => {
                c.stdout.on('data', (b) => {
                    buf += b
                })
            }
            let pm = fx.cli('eventStream.mjs', [...P(), '--target', 'alpha', '--max-minutes', '0.2'], { onSpawn })
            await waitFor(() => /"content":"pre"/.test(buf), 30000, '啟動時印出先前之事件')
            assert.strictEqual((await send(['--target', 'alpha', '--type', 't', 'post'])).code, 0)
            await waitFor(() => /"content":"post"/.test(buf), 30000, '新事件即時印出')
            let r = await pm
            assert.strictEqual(r.code, 0, r.stderr)
            let rows = jsonLines(r.stdout)
            assert.deepStrictEqual(rows.map((x) => x.content), ['pre', 'post'])
            assert.ok(rows.every((x) => x.reminder === false))
        })
    })

    describe('eventHookConfig', () => {
        it('印出Stop hook設定片段: asyncRewake、timeout、絕對之node與eventWait.mjs路徑、--hook與--target; 不寫任何設定檔', async () => {
            let before = fs.readdirSync(fx.home)
            let r = await fx.cli('eventHookConfig.mjs', ['--target', 'alpha'])
            assert.strictEqual(r.code, 0, r.stderr)
            let cfg = JSON.parse(r.stdout)
            let stop = cfg.hooks.Stop
            assert.strictEqual(stop.length, 1)
            assert.strictEqual(stop[0].hooks.length, 1)
            let h = stop[0].hooks[0]
            assert.strictEqual(h.type, 'command')
            assert.strictEqual(h.asyncRewake, true)
            assert.strictEqual(h.timeout, 3600)
            let m = /^"([^"]+)" "([^"]+eventWait\.mjs)" --target alpha --hook --timeout-min 59 --remind-min 30$/.exec(h.command)
            assert.ok(m, h.command)
            assert.ok(path.isAbsolute(m[1]) && fs.existsSync(m[1]), 'node為存在之絕對路徑')
            assert.ok(path.isAbsolute(m[2]) && fs.existsSync(m[2]), 'eventWait.mjs為存在之絕對路徑')
            assert.strictEqual(path.resolve(m[2]), path.resolve(rootDir, 'eventWait.mjs'))
            assert.ok(!h.command.includes('\\'), '路徑一律正斜線(bash與cmd皆可執行)')
            assert.match(r.stderr, /不寫任何設定檔/)
            assert.match(r.stderr, /claude --settings/)
            assert.match(r.stderr, /claude -p 不等候/)
            assert.deepStrictEqual(fs.readdirSync(fx.home), before, '未於假家目錄寫任何檔')
        })

        it('選項: --timeout-sec與--remind-min、--port、--event-root、--attended轉入命令', async () => {
            let r = await fx.cli('eventHookConfig.mjs', ['--target', 'alpha', '--timeout-sec', '120', '--remind-min', '5', '--port', '12345', '--event-root', fx.eventRoot, '--attended'])
            assert.strictEqual(r.code, 0, r.stderr)
            let h = JSON.parse(r.stdout).hooks.Stop[0].hooks[0]
            assert.strictEqual(h.timeout, 120)
            assert.match(h.command, /--timeout-min 1 --remind-min 5 --port 12345 --event-root "[^"]+" --attended$/)
            assert.ok(h.command.includes(fx.eventRoot.split(path.sep).join('/')))
        })

        it('eventHookConfig --timeout-sec: 120至86400之整數秒(界線含兩端)轉入timeout; 界外、小數、十六進位與非數字以該參數之訊息拒絕(離開碼2、stdout無輸出)', async () => {
            for (let s of ['120', '121', '3600', '86399', '86400']) {
                let r = await cap(runHookConfigCli, ['--target', 'a', '--timeout-sec', s])
                assert.strictEqual(r.code, 0, `${s}: ${r.err}`)
                assert.strictEqual(JSON.parse(r.out).hooks.Stop[0].hooks[0].timeout, Number(s), s)
            }
            for (let s of ['119', '0', '86401', '1000000000', '120.5', '0x78', 'x']) {
                let r = await cap(runHookConfigCli, ['--target', 'a', '--timeout-sec', s])
                assert.strictEqual(r.code, 2, `${s}: code=${r.code}`)
                assert.strictEqual(r.out, '', s)
                assert.match(r.err, /^--timeout-sec 須為120至86400之整數秒\n用法:/, s)
            }
        })

        it('eventHookConfig: nodePath與scriptPath(測試用覆寫)原樣轉入命令之前兩段; 未覆寫者用預設之node與本套件之eventWait.mjs', async () => {
            let fwd = (p) => p.split(path.sep).join('/')
            let np = path.join(rootDir, 'README.md')
            let sp = path.join(rootDir, 'package.json')
            let r = await cap(runHookConfigCli, ['--target', 'a'], { nodePath: np, scriptPath: sp })
            assert.strictEqual(r.code, 0, r.err)
            let command = JSON.parse(r.out).hooks.Stop[0].hooks[0].command
            assert.ok(command.startsWith(`"${fwd(np)}" "${fwd(sp)}" --target a --hook `), command)
            let d = await cap(runHookConfigCli, ['--target', 'a'])
            assert.strictEqual(d.code, 0, d.err)
            let dc = JSON.parse(d.out).hooks.Stop[0].hooks[0].command
            assert.ok(dc.startsWith(`"${fwd(process.execPath)}" "${fwd(path.join(rootDir, 'eventWait.mjs'))}" --target a --hook `), dc)
        })

        it('產出之命令可由殼層直接執行(端到端): 互動之session有事件即離開碼2, 摘要於stderr', async () => {
            await register('alpha')
            assert.strictEqual((await send(['--target', 'alpha', '--type', 'task', '殼層執行'])).code, 0)
            let r = await fx.cli('eventHookConfig.mjs', ['--target', 'alpha', '--port', String(port), '--event-root', fx.eventRoot])
            let command = JSON.parse(r.stdout).hooks.Stop[0].hooks[0].command
            let res = await new Promise((resolve) => {
                let env = { ...process.env, USERPROFILE: fx.home, HOME: fx.home, [ATTENDED_ENV]: '1' }
                let c = spawn(command, { shell: true, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
                let stdout = ''
                let stderr = ''
                c.stdout.on('data', (b) => {
                    stdout += b
                })
                c.stderr.on('data', (b) => {
                    stderr += b
                })
                c.stdin.end(JSON.stringify({ hook_event_name: 'Stop', stop_hook_active: false }))
                c.on('close', (code) => resolve({ code, stdout, stderr }))
            })
            assert.strictEqual(res.code, 2, res.stderr)
            assert.match(res.stderr, /\[事件通知\] 對象 alpha 有 1 則待處理事件/)
            assert.match(res.stderr, /殼層執行/)
        })
    })

    describe('eventWait --hook(Stop hook, asyncRewake)', () => {
        let hook = (args, o = {}) => fx.cli('eventWait.mjs', [...P(), '--target', 'alpha', '--hook', ...args], { input: JSON.stringify({ session_id: 's1', hook_event_name: 'Stop', stop_hook_active: false }), ...o })

        it('非互動session(環境變數未設或為0)不等候: 立即離開碼0, 不連中樞、不標記通知; 即使收件匣有待通知者', async () => {
            await register('alpha')
            assert.strictEqual((await send(['--target', 'alpha', '--type', 't', 'pending'])).code, 0)
            for (let v of [undefined, '0', '', 'true']) {
                let t0 = Date.now()
                let r = await hook(['--timeout-min', '5'], { env: attendedEnv(v), timeoutMs: 20000 })
                assert.strictEqual(r.timedOut, false, `ATTENDED=${v}`)
                assert.strictEqual(r.code, 0, `ATTENDED=${v}: ${r.stderr}`)
                assert.strictEqual(r.stderr, '')
                assert.strictEqual(r.stdout, '')
                assert.ok(Date.now() - t0 < 15000, `ATTENDED=${v}不得等候(耗時${Date.now() - t0}ms)`)
            }
            assert.deepStrictEqual(readNotified(paths, 'alpha'), {}, '非互動者不得標記通知')
            assert.strictEqual(fs.existsSync(paths.lockFile('alpha')), false, '非互動者不得取得對象鎖')
        })

        it('互動session(ATTENDED=1)有事件: 離開碼2, stderr有摘要(數量、收件匣位置、id、type、source、內容前綴、確認指令), stdout無輸出, 並標記已通知', async () => {
            await register('alpha')
            let long = '0123456789'.repeat(12)
            let ids = []
            for (let [type, source, content] of [['task', 'planner', long], ['alert', '', '第二則\n含換行']]) {
                let s = await send(['--target', 'alpha', '--type', type, ...(source === '' ? [] : ['--source', source]), content])
                assert.strictEqual(s.code, 0, s.stderr)
                ids.push(/已發布: ([0-9a-f-]{36})/.exec(s.stdout)[1])
            }
            let r = await hook(['--timeout-min', '1'], { env: attendedEnv('1') })
            assert.strictEqual(r.code, 2, r.stderr)
            assert.strictEqual(r.stdout, '')
            let lines = r.stderr.trim().split(/\r?\n/)
            assert.strictEqual(lines.length, 4, r.stderr) //首行+2則+確認指令
            assert.match(lines[0], /^\[事件通知\] 對象 alpha 有 2 則待處理事件, 完整內容見收件匣 .+\/inbox\/alpha\/<id>\.json$/)
            assert.ok(lines[0].includes(paths.inboxDir('alpha').split(path.sep).join('/')))
            let byId = Object.fromEntries(lines.slice(1, 3).map((l) => [l.split(' ')[1], l]))
            assert.deepStrictEqual(Object.keys(byId).sort(), [...ids].sort())
            let l1 = byId[ids[0]]
            assert.ok(l1.includes(` task (planner) ${long.slice(0, 80)}...`), l1)
            assert.ok(!l1.includes(long.slice(0, 81)), '內容只留前80字')
            let l2 = byId[ids[1]]
            assert.ok(l2.includes(' alert 第二則 含換行'), l2)
            assert.match(lines[3], /^處理後請確認: node ".+eventAck\.mjs" --target alpha .*<id>\.\.\.; 未確認者每 30 分鐘提醒一次$/)
            assert.deepStrictEqual(Object.keys(readNotified(paths, 'alpha')).sort(), [...ids].sort())
            assert.strictEqual(fs.existsSync(paths.lockFile('alpha')), false, '結束後釋放對象鎖')
        })

        it('已通知而未逾提醒時間: 不再叫醒(逾時離開碼0, stderr空); --remind-min 0則再叫醒並標[提醒]; 確認後不再叫醒', async () => {
            await register('alpha')
            let s = await send(['--target', 'alpha', '--type', 't', 'once'])
            let id = /已發布: ([0-9a-f-]{36})/.exec(s.stdout)[1]
            let r1 = await hook(['--timeout-min', '1'], { env: attendedEnv('1') })
            assert.strictEqual(r1.code, 2, r1.stderr)
            let r2 = await hook(['--timeout-min', '0.03'], { env: attendedEnv('1') })
            assert.strictEqual(r2.code, 0, r2.stderr)
            assert.strictEqual(r2.stderr, '')
            let r3 = await hook(['--timeout-min', '1', '--remind-min', '0'], { env: attendedEnv('1') })
            assert.strictEqual(r3.code, 2, r3.stderr)
            assert.match(r3.stderr, /其中 1 則為提醒: 先前已通知而未確認/)
            assert.ok(r3.stderr.includes(`- ${id} t once [提醒]`), r3.stderr)
            assert.strictEqual((await fx.cli('eventAck.mjs', ['--target', 'alpha', id])).code, 0)
            let r4 = await hook(['--timeout-min', '0.03', '--remind-min', '0'], { env: attendedEnv('1') })
            assert.strictEqual(r4.code, 0, r4.stderr)
            assert.strictEqual(r4.stderr, '')
        })

        it('--attended: 未設環境變數之宿主可明示視為互動', async () => {
            await register('alpha')
            assert.strictEqual((await send(['--target', 'alpha', '--type', 't', 'x'])).code, 0)
            let r = await hook(['--timeout-min', '1', '--attended'], { env: attendedEnv(undefined) })
            assert.strictEqual(r.code, 2, r.stderr)
            assert.match(r.stderr, /待處理事件/)
        })

        it('同一對象已有接收端: hook不等候, 立即離開碼0(不叫醒, 不影響原接收端)', async () => {
            await register('alpha')
            let pm1 = fx.cli('eventWait.mjs', [...P(), '--target', 'alpha', '--timeout-min', '1'])
            await waitFor(() => fs.existsSync(paths.lockFile('alpha')), 30000, '既有接收端取得對象鎖')
            let t0 = Date.now()
            let r = await hook(['--timeout-min', '5'], { env: attendedEnv('1'), timeoutMs: 20000 })
            assert.strictEqual(r.timedOut, false)
            assert.strictEqual(r.code, 0, r.stderr)
            assert.strictEqual(r.stderr, '')
            assert.ok(Date.now() - t0 < 15000)
            assert.strictEqual((await send(['--target', 'alpha', '--type', 't', 'x'])).code, 0)
            assert.strictEqual((await pm1).code, 0)
        })

        it('中樞不可連: 叫醒一次並說明(含eventHub --ensure), 同一對象於提醒時間內不再以此叫醒; --remind-min 0則每次叫醒; 中樞恢復後清除記錄', async () => {
            await register('alpha')
            await hub.stop()
            let a = { env: attendedEnv('1') }
            let r1 = await hook(['--timeout-min', '0.05'], a)
            assert.strictEqual(r1.code, 2, r1.stderr)
            assert.match(r1.stderr, /\[事件通知\] 對象 alpha: .*eventHub --ensure/)
            assert.ok(fs.existsSync(paths.hubDownFile('alpha')))
            let r2 = await hook(['--timeout-min', '0.05'], a)
            assert.strictEqual(r2.code, 0, r2.stderr)
            assert.strictEqual(r2.stderr, '')
            let r3 = await hook(['--timeout-min', '0.05', '--remind-min', '0'], a)
            assert.strictEqual(r3.code, 2, r3.stderr)
            assert.match(r3.stderr, /eventHub --ensure/)

            hub = await fx.startHub({ port })
            let r4 = await hook(['--timeout-min', '0.03'], a)
            assert.strictEqual(r4.code, 0, r4.stderr)
            assert.strictEqual(fs.existsSync(paths.hubDownFile('alpha')), false, '中樞恢復後清除不可連之記錄')
        })

        it('中樞不可連但收件匣已有待通知事件: 仍叫醒並附注意', async () => {
            await register('alpha')
            assert.strictEqual((await send(['--target', 'alpha', '--type', 't', 'got-it'])).code, 0)
            let r0 = await fx.cli('eventWait.mjs', [...P(), '--target', 'alpha', '--timeout-min', '0.3', '--remind-min', '0'])
            assert.strictEqual(r0.code, 0, r0.stderr) //事件已入收件匣(並已通知一次)
            await hub.stop()
            let r = await hook(['--timeout-min', '0.05', '--remind-min', '0'], { env: attendedEnv('1') })
            assert.strictEqual(r.code, 2, r.stderr)
            assert.match(r.stderr, /got-it/)
            assert.match(r.stderr, /注意: .*eventHub --ensure/)
        })
    })

    describe('runHook(行程內, 注入時鐘)', () => {
        it('中樞不可連之單次叫醒以提醒時間為界: 界內hub-down-quiet、逾界再叫醒', async () => {
            await register('alpha')
            await hub.stop()
            let t = 1800000000000
            let opt = { port, eventRoot: fx.eventRoot, connectTimeoutMs: 2000, timeReconnect: 300, now: () => t }
            let env = { [ATTENDED_ENV]: '1' }
            let cfg = { target: 'alpha', timeoutMin: 0.05, remindMin: 30 }
            let a = await runHook(cfg, env, opt)
            assert.deepStrictEqual([a.code, a.state], [2, 'hub-down'])
            assert.match(a.stderr, /eventHub --ensure/)
            t += 29 * 60000
            let b = await runHook(cfg, env, opt)
            assert.deepStrictEqual([b.code, b.state, b.stderr], [0, 'hub-down-quiet', ''])
            t += 2 * 60000 //距上次叫醒31分鐘
            let c = await runHook(cfg, env, opt)
            assert.deepStrictEqual([c.code, c.state], [2, 'hub-down'])
        })

        it('各互動判定之值: 只有"1"(或attended=true)為互動', async () => {
            let opt = { port, eventRoot: fx.eventRoot }
            let cfg = { target: 'alpha', timeoutMin: 0.03, remindMin: 30 }
            for (let v of [undefined, '0', '', '2', 'yes', 1]) {
                let r = await runHook(cfg, v === undefined ? {} : { [ATTENDED_ENV]: v }, opt)
                assert.strictEqual(r.state, 'non-interactive', `值=${String(v)}`)
            }
            assert.strictEqual((await runHook(cfg, null, opt)).state, 'non-interactive')
            assert.strictEqual((await runHook({ ...cfg, attended: true }, {}, opt)).state, 'timeout')
            assert.strictEqual((await runHook(cfg, { [ATTENDED_ENV]: '1' }, opt)).state, 'timeout')
        })
    })

    describe('eventHub --ensure(命令列)', () => {
        it('--ensure: 不可連時啟動隱藏之獨立中樞並離開碼0, 再次執行為「已在執行」; 埠被占用者離開碼1', async () => {
            let fx2 = createEventFixture('cli-ensure')
            let port2 = await getFreePort()
            let pid = 0
            try {
                let a = await fx2.cli('eventHub.mjs', ['--ensure', '--port', String(port2)], { timeoutMs: 60000 })
                assert.strictEqual(a.code, 0, a.stderr)
                let m = /已啟動中樞\(127\.0\.0\.1:(\d+), pid (\d+)\)/.exec(a.stdout)
                assert.ok(m, a.stdout)
                assert.strictEqual(Number(m[1]), port2)
                pid = Number(m[2])
                assert.ok(isPidAlive(pid))
                let b = await fx2.cli('eventHub.mjs', ['--ensure', '--port', String(port2)], { timeoutMs: 60000 })
                assert.strictEqual(b.code, 0, b.stderr)
                assert.match(b.stdout, /中樞已在執行/)
                assert.strictEqual(isPidAlive(pid), true)
            }
            finally {
                if (pid > 0) {
                    try {
                        process.kill(pid)
                    }
                    catch (err) {
                        //已結束
                    }
                    await waitFor(() => !isPidAlive(pid), 15000, '中樞行程結束')
                }
                await fx2.cleanup()
            }

            let fx3 = createEventFixture('cli-ensure-busy')
            let busySocks = []
            let busy = net.createServer((s) => {
                busySocks.push(s) //不讀取之連線不會自行結束, 結束時須主動斷開才關得掉伺服器
            })
            await new Promise((resolve) => busy.listen(0, '127.0.0.1', resolve))
            try {
                let r = await fx3.cli('eventHub.mjs', ['--ensure', '--port', String(busy.address().port), '--timeout-sec', '5'], { timeoutMs: 60000 })
                assert.strictEqual(r.code, 1, r.stdout)
                assert.match(r.stderr, /執行失敗: /)
            }
            finally {
                for (let s of busySocks) {
                    s.destroy()
                }
                await new Promise((resolve) => busy.close(resolve))
                await fx3.cleanup()
            }
        })

        it('前景執行: 同埠已有中樞者離開碼1並記入hub.log', async () => {
            let r = await fx.cli('eventHub.mjs', [...P(), '--event-root', fx.eventRoot], { timeoutMs: 60000 })
            assert.strictEqual(r.code, 1, r.stdout)
            assert.match(r.stdout, /中樞啟動失敗: 埠\d+已被占用/)
            assert.match(fs.readFileSync(paths.hubLog, 'utf8'), /中樞啟動失敗/)
            await sleep(10)
        })
    })

    describe('交接、釋放與hook片段之輸出(R13)', () => {
        //project, 建一個含.git之暫存專案夾(git根即該夾)
        let project = (name) => {
            let d = path.join(fx.root, 'proj', name)
            fs.mkdirSync(path.join(d, '.git'), { recursive: true })
            return d
        }

        it('--handover使持有者以4結束且訊息指出對象名', async () => {
            let pm = fx.cli('eventStream.mjs', ['--target', 'hand-1', '--max-minutes', '2', ...P()], {})
            await waitFor(() => fs.existsSync(paths.lockFile('hand-1')), 20000, '持有者已持鎖')
            let r = await fx.cli('eventWait.mjs', ['--target', 'hand-1', '--handover', '--timeout-min', '0.02', ...P()], {})
            assert.strictEqual(r.code, EVENT_EXIT.timeout, r.stderr)
            let h = await pm
            assert.strictEqual(h.code, 4, h.stderr)
            assert.ok(h.stderr.includes('對象 hand-1 之本接收端已交接'), h.stderr)
        })

        it('runHook: 已有接收端者回busy; 持有者遇--handover請求回{ code: 0, state: handover }', async () => {
            let a = project('a')
            let opt = { port, eventRoot: fx.eventRoot, connectTimeoutMs: 5000, timeReconnect: 300, lockHeartbeatMs: 200 }
            let cfg = { target: 'hk-1', timeoutMin: 0.5, remindMin: 30, attended: true, owner: a }
            let pm = runHook(cfg, {}, opt)
            await waitFor(() => fs.existsSync(paths.lockFile('hk-1')), 20000, '持有者已持鎖')
            assert.deepStrictEqual(await runHook(cfg, {}, opt), { code: 0, stderr: '', state: 'busy' })
            let r = await fx.cli('eventWait.mjs', ['--target', 'hk-1', '--handover', '--timeout-min', '0.02', '--owner', a, ...P()], {})
            assert.strictEqual(r.code, EVENT_EXIT.timeout, r.stderr)
            assert.deepStrictEqual(await pm, { code: 0, stderr: '', state: 'handover' })
        })

        it('擁有者紀錄寫不下者接收端以1結束, 不留對象鎖', async () => {
            fs.writeFileSync(paths.ownerRoot, 'not a folder')
            let r = await fx.cli('eventWait.mjs', ['--target', 'bad-2', '--timeout-min', '0.02', ...P()], {})
            assert.strictEqual(r.code, EVENT_EXIT.fail, `${r.code} ${r.stderr}`)
            assert.strictEqual(fs.existsSync(paths.lockFile('bad-2')), false)
        })

        it('--close-target寫不出釋放紀錄者以1結束並說明', async () => {
            fs.writeFileSync(paths.ownerRoot, 'not a folder') //owners/為檔案: 紀錄無處可寫
            let r = await cap(runAckCli, ['--close-target', 'bad-1', '--event-root', fx.eventRoot])
            assert.strictEqual(r.code, EVENT_EXIT.fail, r.err)
            assert.match(r.err, /執行失敗: /)
        })

        it('hook設定片段: --owner帶入命令; 未給則不帶', async () => {
            let a = project('a')
            let w = await cap(runHookConfigCli, ['--target', 'hc-1', '--owner', a])
            assert.strictEqual(w.code, EVENT_EXIT.ok, w.err)
            let cmd = JSON.parse(w.out).hooks.Stop[0].hooks[0].command
            assert.ok(cmd.includes(`--owner "${path.resolve(a).split(path.sep).join('/')}"`), cmd)
            let n = await cap(runHookConfigCli, ['--target', 'hc-1'])
            assert.strictEqual(n.code, EVENT_EXIT.ok, n.err)
            assert.ok(!JSON.parse(n.out).hooks.Stop[0].hooks[0].command.includes('--owner'), n.out)
        })
    })
})
