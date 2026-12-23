import './tools/testHome.mjs'
import fs from 'fs'
import os from 'os'
import net from 'net'
import path from 'path'
import { spawn } from 'child_process'
import assert from 'assert'
import isPidAlive from 'wsemi/src/isPidAlive.mjs'
import WPubsubClient from 'w-pubsub/src/WPubsubClient.mjs'
import { getEventPaths, readEventToken, HOST } from '../src/eventCommon.mjs'
import { writeInbox, listInbox, readNotified, ackInbox } from '../src/eventInbox.mjs'
import { startEventHub, ensureEventHub } from '../src/eventHub.mjs'
import { eventSend } from '../src/eventSend.mjs'
import { openReceiver } from '../src/eventReceiver.mjs'
import { waitEvent, streamEvent, ackEvent, toMs, toTimerMs, MAX_TIMER_MS } from '../src/eventWait.mjs'
import { probeHub, clearBounded } from '../src/eventClient.mjs'
import { createEventFixture, getFreePort, sleep, waitFor } from './tools/eventFixture.mjs'


//事件通知之網路部分(R13): 真實中樞(自動選空閒埠、事件根為暫存夾, 不碰真實之~/.w-manage-ai/event, 不用預設埠與8899)上之投遞與去重、離線補收、中樞重啟、排程、發布逾時、二段確認、單例、憑證、只綁本機、對象鎖與通知判準


let fx = null
let paths = null
let port = 0
let hub = null


//opt, 各函數共用之設定(接收端重連間隔縮短以加速重送)
let opt = (o = {}) => ({ port, eventRoot: fx.eventRoot, timeReconnect: 300, ...o })

//send, 發布一則事件(夾具之中樞)
let send = (msg, o = {}) => eventSend({ type: 'test', source: 'unit', ...msg }, opt(o))

//register, 讓對象先訂閱(建立持久session)後離線: 首次連線之前發布之事件中樞不保留
async function register(...targets) {
    for (let t of targets) {
        let rcv = await openReceiver(t, opt())
        await rcv.stop()
    }
}

let codeOf = async (pm) => {
    try {
        await pm
    }
    catch (err) {
        return err.code
    }
    return ''
}


describe('unit-eventHub', function() {
    this.timeout(120000)

    beforeEach(async () => {
        fx = createEventFixture('hub')
        paths = getEventPaths({ eventRoot: fx.eventRoot })
        hub = await fx.startHub()
        port = hub.port
    })

    afterEach(async () => {
        await fx.cleanup()
    })

    describe('投遞與離線補收', () => {
        it('發布後接收端收到並寫入收件匣; 同id重送只通知一次, 確認後同id再到亦不再通知(去重)', async () => {
            await register('alpha')
            let r1 = await send({ target: 'alpha', content: '第一則', id: 'dup-1', meta: { k: 'v' } })
            assert.strictEqual(r1.id, 'dup-1')
            assert.strictEqual(r1.timed, false)
            await send({ target: 'alpha', content: '第一則', id: 'dup-1' }) //重送(發布端重試)
            let w = await waitEvent({ target: 'alpha', timeoutMin: 0.3, remindMin: 30 }, opt())
            assert.strictEqual(w.state, 'events')
            assert.deepStrictEqual(w.events.map((x) => x.ev.id), ['dup-1'])
            let ev = w.events[0].ev
            assert.deepStrictEqual({ target: ev.target, type: ev.type, source: ev.source, content: ev.content, meta: ev.meta }, { target: 'alpha', type: 'test', source: 'unit', content: '第一則', meta: { k: 'v' } })
            assert.match(ev.time, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
            assert.strictEqual(listInbox(paths, 'alpha').length, 1)

            //確認後同id再到: 不再通知、不再寫入收件匣
            assert.deepStrictEqual(ackEvent('alpha', ['dup-1'], opt()).acked, ['dup-1'])
            await send({ target: 'alpha', content: '第一則', id: 'dup-1' })
            let w2 = await waitEvent({ target: 'alpha', timeoutMin: 0.05, remindMin: 0 }, opt())
            assert.strictEqual(w2.state, 'timeout')
            assert.strictEqual(listInbox(paths, 'alpha').length, 0)
        })

        it('離線補收: 接收端不在線期間發布之事件(含_all廣播)於重連後依序補收; 廣播各對象各收一份', async () => {
            await register('alpha', 'beta')
            await send({ target: 'alpha', content: 'a1', id: 'off-1' })
            await sleep(20)
            await send({ target: '_all', content: 'all1', id: 'off-2' })
            await sleep(20)
            await send({ target: 'alpha', content: 'a2', id: 'off-3' })
            await send({ target: 'beta', content: 'b1', id: 'off-4' })
            let wa = await waitEvent({ target: 'alpha', timeoutMin: 0.3, remindMin: 30 }, opt())
            assert.deepStrictEqual(wa.events.map((x) => x.ev.id), ['off-1', 'off-2', 'off-3'])
            assert.ok(wa.events.every((x) => x.reminder === false))
            let wb = await waitEvent({ target: 'beta', timeoutMin: 0.3, remindMin: 30 }, opt())
            assert.deepStrictEqual(wb.events.map((x) => x.ev.id).sort(), ['off-2', 'off-4'])
        })

        it('在線等候中收到之事件即時回傳(不必等逾時)', async () => {
            await register('alpha')
            let t0 = Date.now()
            let pm = waitEvent({ target: 'alpha', timeoutMin: 1, remindMin: 30 }, opt())
            await sleep(1000)
            await send({ target: 'alpha', content: 'live', id: 'live-1' })
            let w = await pm
            assert.strictEqual(w.state, 'events')
            assert.deepStrictEqual(w.events.map((x) => x.ev.content), ['live'])
            assert.ok(Date.now() - t0 < 10000)
        })

        it('無效之訊息(缺欄位、對象不符)記錄後確認丟棄, 不阻擋其後之有效事件', async () => {
            await register('alpha')
            let wpc = new WPubsubClient({ url: `mqtt://${HOST}`, port, token: readEventToken(paths) })
            try {
                await wpc.publish('event/alpha', { foo: 1 }, 1)
                await wpc.publish('event/alpha', { id: 'bad-t', target: 'beta', type: 't', source: '', time: '', content: 'x' }, 1) //對象不是alpha
                await wpc.publish('event/alpha', 'plain string', 1)
            }
            finally {
                await clearBounded(wpc)
            }
            await send({ target: 'alpha', content: 'good', id: 'good-1' })
            let w = await waitEvent({ target: 'alpha', timeoutMin: 0.3, remindMin: 30 }, opt())
            assert.deepStrictEqual(w.events.map((x) => x.ev.id), ['good-1'])
            assert.deepStrictEqual(fs.readdirSync(paths.inboxDir('alpha')).filter((n) => n.endsWith('.json') && !n.startsWith('_')), ['good-1.json'])
        })

        it('代收: 對象相符而形狀不符之訊息與_all廣播皆不寫入收件匣亦不重送(中樞記錄無hold-retry、hold-failed)', async () => {
            await hub.stop()
            let logs = []
            hub = await fx.startHub({ port, opt: { log: (l) => logs.push(l) } })
            await register('alpha')
            let wpc = new WPubsubClient({ url: `mqtt://${HOST}`, port, token: readEventToken(paths) })
            try {
                await wpc.publish('event/alpha', { target: 'alpha' }, 1) //對象相符而缺其他欄位
                await wpc.publish('event/_all', { id: 'all-1', target: '_all', type: 't', source: '', time: new Date().toISOString(), content: 'x' }, 1)
            }
            finally {
                await clearBounded(wpc)
            }
            await send({ target: 'alpha', content: 'good', id: 'good-2' })
            await waitFor(() => logs.includes('hold: good-2 -> alpha'), 10000, '中樞已處理至good-2') //同一連線依序處理, 此件已代收即表示前兩件已處理
            assert.deepStrictEqual(logs.filter((l) => /^hold-(retry|failed)/.test(l)), [])
            assert.strictEqual(fs.existsSync(paths.inboxDir('_all')), false)
        })

        it('二段確認: 寫入收件匣失敗者不向中樞確認, 排除障礙後由中樞重送而收到(不遺失)', async () => {
            await register('alpha')
            fs.mkdirSync(paths.inboxRoot, { recursive: true })
            fs.rmSync(paths.inboxDir('alpha'), { recursive: true, force: true })
            fs.writeFileSync(paths.inboxDir('alpha'), 'blocker') //收件匣路徑被一般檔占據, 寫入必失敗
            let news = []
            let logs = []
            let rcv = await openReceiver('alpha', opt({ onNew: (ev) => news.push(ev.id), log: (l) => logs.push(l) }))
            try {
                await send({ target: 'alpha', content: '會先失敗', id: 'ack-1' })
                await sleep(1500)
                assert.deepStrictEqual(news, [], '寫入失敗時不得通知')
                assert.strictEqual(fs.statSync(paths.inboxDir('alpha')).isFile(), true)

                fs.rmSync(paths.inboxDir('alpha'), { force: true })
                await waitFor(() => news.includes('ack-1'), 20000, '重送後收到')
                assert.strictEqual(listInbox(paths, 'alpha').length, 1)
                assert.strictEqual(listInbox(paths, 'alpha')[0].content, '會先失敗')
            }
            finally {
                await rcv.stop()
            }
        })
    })

    describe('中樞重啟與排程', () => {
        it('中樞停止時發布者以HUB_UNREACHABLE失敗(不視為成功); 重啟後離線期間已存之事件仍可補收', async () => {
            await register('alpha')
            await send({ target: 'alpha', content: '停機前', id: 'rs-1' })
            await hub.stop()
            let t0 = Date.now()
            assert.strictEqual(await codeOf(send({ target: 'alpha', content: '停機中', id: 'rs-2' })), 'HUB_UNREACHABLE')
            assert.ok(Date.now() - t0 < 5000, '連線被拒應快速失敗, 不等滿逾時')
            hub = await fx.startHub({ port })
            await send({ target: 'alpha', content: '重啟後', id: 'rs-3' })
            let w = await waitEvent({ target: 'alpha', timeoutMin: 0.3, remindMin: 30 }, opt())
            assert.deepStrictEqual(w.events.map((x) => x.ev.id), ['rs-1', 'rs-3'], '停機中之rs-2不得出現')
        })

        it('發布逾時(中樞收了連線卻不回應)reject為HUB_TIMEOUT, 不視為成功且不重試', async () => {
            let fx2 = createEventFixture('blackhole')
            let socks = []
            let srv = net.createServer((s) => {
                socks.push(s)
            })
            await new Promise((resolve) => srv.listen(0, HOST, resolve))
            try {
                let p2 = getEventPaths({ eventRoot: fx2.eventRoot })
                fs.mkdirSync(p2.root, { recursive: true })
                fs.writeFileSync(p2.tokenFile, 'b'.repeat(64))
                let t0 = Date.now()
                let code = await codeOf(eventSend({ target: 'alpha', type: 't', content: 'x' }, { port: srv.address().port, eventRoot: fx2.eventRoot, timeoutMs: 600 }))
                let ms = Date.now() - t0
                assert.strictEqual(code, 'HUB_TIMEOUT')
                assert.ok(ms >= 550 && ms < 8000, `ms=${ms}`)
                assert.strictEqual(socks.length, 1, '只連一次(確有連到假中樞, 且逾時後不重試)')
            }
            finally {
                for (let s of socks) {
                    s.destroy()
                }
                await new Promise((resolve) => srv.close(resolve))
                await fx2.cleanup()
            }
        })

        it('排程: afterMin與未來之at交中樞計時, 到期才發布(time為實際發布時間); at已過者視同立即發布', async () => {
            await register('alpha')
            let t0 = Date.now()
            let r = await send({ target: 'alpha', content: '稍後', id: 'tm-1', afterMin: 0.1 })
            assert.strictEqual(r.timed, true)
            assert.ok(r.dueAt >= t0 + 5900 && r.dueAt <= Date.now() + 6000)
            assert.strictEqual(listInbox(paths, 'alpha').length, 0)

            let r2 = await send({ target: 'alpha', content: '已過', id: 'tm-2', at: new Date(Date.now() - 60000).toISOString() })
            assert.strictEqual(r2.timed, false)
            let r3 = await send({ target: 'alpha', content: '未來at', id: 'tm-3', at: new Date(Date.now() + 4000).toISOString() })
            assert.strictEqual(r3.timed, true)

            let w1 = await waitEvent({ target: 'alpha', timeoutMin: 0.3, remindMin: 30 }, opt())
            assert.ok(Date.now() < r3.dueAt, '前提: 第一次等候於排程到期前結束(機器過慢時此案無意義)')
            assert.deepStrictEqual(w1.events.map((x) => x.ev.id), ['tm-2'], '到期前只收到立即發布者')
            //接收端須在線(或於到期後上線)才寫入收件匣; 此處保持在線至兩則排程皆到
            let rcv = await openReceiver('alpha', opt())
            try {
                await waitFor(() => listInbox(paths, 'alpha').length === 3, 20000, '三則皆到')
            }
            finally {
                await rcv.stop()
            }
            let byId = Object.fromEntries(listInbox(paths, 'alpha').map((e) => [e.id, e]))
            assert.ok(Date.parse(byId['tm-1'].time) >= r.dueAt, `time=${byId['tm-1'].time}`)
            assert.ok(Date.parse(byId['tm-3'].time) >= r3.dueAt, `time=${byId['tm-3'].time}`)
            await waitFor(() => hub.timerCount() === 0, 10000, '到期之排程已自中樞移除')
            await waitFor(() => Object.keys(JSON.parse(fs.readFileSync(paths.timersFile, 'utf8'))).length === 0, 10000, 'timers.json已清空')
        })

        it('排程參數無效者拒絕: at與afterMin並用、afterMin非正數或過大、at無法解析', async () => {
            for (let bad of [{ at: '2999-01-01T00:00:00Z', afterMin: 1 }, { afterMin: 0 }, { afterMin: -1 }, { afterMin: 'x' }, { afterMin: 525601 }, { at: 'tomorrow' }, { at: '2026-12-17' }, { at: NaN }]) {
                assert.strictEqual(await codeOf(send({ target: 'alpha', content: 'x', ...bad })), 'EVENT_INVALID', JSON.stringify(bad))
            }
        })

        it('計時器之等待時間: 為距最近到期之毫秒數且單次至多30秒(不空轉); 最近者變動即重新排定', async () => {
            await hub.stop()
            let T0 = Date.parse('2026-12-17T00:00:00Z')
            let delays = []
            let origSet = globalThis.setTimeout
            globalThis.setTimeout = (fn, ms, ...rest) => {
                delays.push(ms)
                return origSet(fn, ms, ...rest)
            }
            try {
                //中樞與發布端皆用固定時鐘: 排程一律不到期, 只觀察中樞排定之等待
                hub = await fx.startHub({ port, opt: { now: () => T0 } })
                await send({ target: 'alpha', content: 'far', id: 'arm-far', at: new Date(T0 + 3600000) }, { now: () => T0 })
                await waitFor(() => hub.timerCount() === 1, 10000, '遠期排程已收下')
                assert.ok(delays.includes(30000), `遠於30秒者單次等30秒: ${JSON.stringify(delays.filter((d) => d >= 1000))}`)
                await send({ target: 'alpha', content: 'near', id: 'arm-near', at: new Date(T0 + 12345) }, { now: () => T0 })
                await waitFor(() => hub.timerCount() === 2, 10000, '近期排程已收下')
                assert.ok(delays.includes(12345), `改以最近到期者為準: ${JSON.stringify(delays.filter((d) => d >= 1000))}`)
            }
            finally {
                globalThis.setTimeout = origSet
            }
        })

        it('排程存檔失敗: 中樞不確認該排程訊息、不留於記憶體, 排除障礙後由broker重送而收下(不遺失)', async () => {
            await hub.stop()
            let logs = []
            hub = await fx.startHub({ port, opt: { log: (l) => logs.push(l) } })
            //排程檔路徑被資料夾占據: 改名取代必失敗
            fs.mkdirSync(paths.timersFile, { recursive: true })
            await send({ target: 'alpha', content: 'x', id: 'sv-1', afterMin: 5 })
            await sleep(2000)
            assert.strictEqual(hub.timerCount(), 0, '存檔失敗者不得留於記憶體')
            assert.ok(!logs.some((l) => l.startsWith('timer-add: sv-1')), '存檔失敗者不得記為已加入')
            fs.rmSync(paths.timersFile, { recursive: true, force: true })
            await waitFor(() => hub.timerCount() === 1, 20000, '重送後收下')
            assert.deepStrictEqual(Object.keys(JSON.parse(fs.readFileSync(paths.timersFile, 'utf8'))), ['sv-1'])
            assert.ok(logs.some((l) => l.startsWith('timer-add: sv-1')))
        })

        it('中樞重啟後排程重新載入: 停機期間已到期者於重啟後立即發布; 未到期者續等', async () => {
            await register('alpha')
            await send({ target: 'alpha', content: '停機中到期', id: 'tr-1', afterMin: 0.03 })
            await send({ target: 'alpha', content: '重啟後才到期', id: 'tr-2', afterMin: 0.5 })
            //PUBACK不代表中樞內部用戶端已處理: 檔案可能尚未建立
            await waitFor(() => fs.existsSync(paths.timersFile) && Object.keys(JSON.parse(fs.readFileSync(paths.timersFile, 'utf8'))).length === 2, 10000, '兩筆排程已存檔')
            await hub.stop()
            let saved = JSON.parse(fs.readFileSync(paths.timersFile, 'utf8'))
            assert.deepStrictEqual(Object.keys(saved).sort(), ['tr-1', 'tr-2'])
            await sleep(2300) //tr-1於停機期間到期
            let tRestart = Date.now()
            hub = await fx.startHub({ port })
            let w = await waitEvent({ target: 'alpha', timeoutMin: 0.3, remindMin: 30 }, opt())
            assert.deepStrictEqual(w.events.map((x) => x.ev.id), ['tr-1'])
            assert.ok(Date.parse(w.events[0].ev.time) >= tRestart - 100, '到期事件於重啟後才發布')
            await waitFor(() => hub.timerCount() === 1, 10000, '已發布者自中樞移除, 未到期者仍在')
            await waitFor(() => Object.keys(JSON.parse(fs.readFileSync(paths.timersFile, 'utf8'))).join() === 'tr-2', 10000, 'timers.json只剩未到期者')
        })
    })

    describe('中樞', () => {
        it('單例: 同埠第二個中樞啟動失敗(HUB_START)而第一個照常運作; 同事件根(資料庫被鎖)不同埠亦失敗', async () => {
            let err1 = await startEventHub({ port, eventRoot: fx.eventRoot }).catch((e) => e)
            assert.strictEqual(err1.code, 'HUB_START')
            assert.match(err1.message, /已被占用|無法啟動/)
            let port2 = await getFreePort()
            let err2 = await startEventHub({ port: port2, eventRoot: fx.eventRoot }).catch((e) => e)
            assert.strictEqual(err2.code, 'HUB_START')
            //第一個不受影響
            await register('alpha')
            await send({ target: 'alpha', content: 'still ok', id: 'sg-1' })
            let w = await waitEvent({ target: 'alpha', timeoutMin: 0.3, remindMin: 30 }, opt())
            assert.deepStrictEqual(w.events.map((x) => x.ev.id), ['sg-1'])
        })

        it('憑證: 以隨機token驗證; 錯誤之token連不上; token檔被換成他值則發布與接收皆以HUB_UNREACHABLE失敗', async () => {
            let token = readEventToken(paths)
            assert.match(token, /^[0-9a-f]{64}$/)
            assert.strictEqual(await probeHub({ port, token, timeoutMs: 3000 }), true)
            assert.strictEqual(await probeHub({ port, token: 'c'.repeat(64), timeoutMs: 1500 }), false)
            assert.strictEqual(await probeHub({ port, token: '', timeoutMs: 1500 }), false)

            fs.writeFileSync(paths.tokenFile, `${'d'.repeat(64)}\n`)
            assert.strictEqual(await codeOf(send({ target: 'alpha', content: 'x' })), 'HUB_UNREACHABLE')
            assert.strictEqual(await codeOf(openReceiver('alpha', opt({ connectTimeoutMs: 3000 }))), 'HUB_UNREACHABLE')
            fs.writeFileSync(paths.tokenFile, `${token}\n`)
            assert.strictEqual(await probeHub({ port, token, timeoutMs: 3000 }), true)
        })

        it('只綁127.0.0.1: 本機之非迴路位址連不上該埠', async function() {
            let ip = Object.values(os.networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal)
            if (!ip) {
                this.skip()
            }
            let res = await new Promise((resolve) => {
                let s = net.connect({ host: ip.address, port })
                s.on('connect', () => {
                    s.destroy()
                    resolve('connected')
                })
                s.on('error', (e) => resolve(e.code))
                setTimeout(() => {
                    s.destroy()
                    resolve('timeout')
                }, 5000)
            })
            assert.strictEqual(res, 'ECONNREFUSED')
            let ok = await new Promise((resolve) => {
                let s = net.connect({ host: HOST, port }, () => {
                    s.destroy()
                    resolve(true)
                })
                s.on('error', () => resolve(false))
            })
            assert.strictEqual(ok, true)
        })

        it('ensureEventHub: 不可連時以獨立行程啟動並等到可連, 再呼叫則回running; 埠被他程式占用者失敗且不遺留行程', async () => {
            let fx3 = createEventFixture('ensure')
            let port3 = await getFreePort()
            let pid = 0
            try {
                let r = await ensureEventHub({ port: port3, eventRoot: fx3.eventRoot, timeoutMs: 40000 })
                assert.strictEqual(r.state, 'started')
                assert.strictEqual(r.port, port3)
                assert.ok(r.pid > 0)
                pid = r.pid
                let p3 = getEventPaths({ eventRoot: fx3.eventRoot })
                assert.strictEqual(await probeHub({ port: port3, token: readEventToken(p3), timeoutMs: 3000 }), true)
                await waitFor(() => fs.existsSync(p3.hubPid), 10000, 'hub.pid')
                assert.strictEqual(Number(fs.readFileSync(p3.hubPid, 'utf8')), pid)
                await waitFor(() => fs.existsSync(p3.hubLog) && /hub-start/.test(fs.readFileSync(p3.hubLog, 'utf8')), 10000, 'hub.log含hub-start')

                let r2 = await ensureEventHub({ port: port3, eventRoot: fx3.eventRoot, timeoutMs: 20000 })
                assert.strictEqual(r2.state, 'running')
                assert.strictEqual(r2.pid, 0)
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
                await fx3.cleanup()
            }
            //埠已釋放
            let freed = await new Promise((resolve) => {
                let s = net.connect({ host: HOST, port: port3 })
                s.on('connect', () => {
                    s.destroy()
                    resolve(false)
                })
                s.on('error', () => resolve(true))
            })
            assert.strictEqual(freed, true)

            //埠被非中樞程式占用: 啟動之行程因EADDRINUSE結束, 最終失敗
            let fx4 = createEventFixture('ensure-busy')
            let busySocks = []
            let busy = net.createServer((s) => {
                busySocks.push(s) //不讀取之連線不會自行結束, 結束時須主動斷開才關得掉伺服器
            })
            await new Promise((resolve) => busy.listen(0, HOST, resolve))
            try {
                let err = await ensureEventHub({ port: busy.address().port, eventRoot: fx4.eventRoot, timeoutMs: 30000 }).catch((e) => e)
                assert.strictEqual(err.code, 'HUB_START')
                assert.match(err.message, /立即結束|逾\d+秒/)
            }
            finally {
                for (let s of busySocks) {
                    s.destroy()
                }
                await new Promise((resolve) => busy.close(resolve))
                await fx4.cleanup()
            }
        })
    })

    describe('接收端: 對象鎖與通知判準', () => {
        it('同一對象第二個接收端為busy(不影響第一個); 第一個結束後可再取得', async () => {
            await register('alpha')
            let first = waitEvent({ target: 'alpha', timeoutMin: 1, remindMin: 30 }, opt())
            await sleep(1200)
            let second = await waitEvent({ target: 'alpha', timeoutMin: 0.1, remindMin: 30 }, opt())
            assert.strictEqual(second.state, 'busy')
            assert.strictEqual(second.holder.pid, process.pid)
            let sm = await streamEvent({ target: 'alpha', maxMinutes: 0.1, remindMin: 30, onEvents: () => {} }, opt())
            assert.strictEqual(sm.state, 'busy')
            await send({ target: 'alpha', content: 'x', id: 'bz-1' })
            let w = await first
            assert.deepStrictEqual(w.events.map((x) => x.ev.id), ['bz-1'])
            let third = await waitEvent({ target: 'alpha', timeoutMin: 0.03, remindMin: 30 }, opt())
            assert.strictEqual(third.state, 'timeout')
        })

        it('行程已結束者留下之殘留鎖不阻擋後到之接收端', async () => {
            let dead = spawn(process.execPath, ['-e', '0'], { windowsHide: true, stdio: 'ignore' })
            await new Promise((resolve) => dead.on('close', resolve))
            fs.mkdirSync(path.dirname(paths.lockFile('alpha')), { recursive: true })
            fs.writeFileSync(paths.lockFile('alpha'), JSON.stringify({ pid: dead.pid, owner: 'ghost', role: 'wait', startedAt: Date.now() }))
            let w = await waitEvent({ target: 'alpha', timeoutMin: 0.03, remindMin: 30 }, opt())
            assert.strictEqual(w.state, 'timeout')
            assert.strictEqual(fs.existsSync(paths.lockFile('alpha')), false, '結束時釋放鎖')
        })

        it('通知判準: 從未通知者回傳; 已通知未逾remindMin者不回傳(逾時); 逾remindMin者回傳並標reminder; remindMin為0則立即再回傳; 確認後不再回傳', async () => {
            await register('alpha')
            await send({ target: 'alpha', content: '待確認', id: 'rm-1' })
            let t0 = Date.now()
            let w1 = await waitEvent({ target: 'alpha', timeoutMin: 0.3, remindMin: 30 }, opt())
            assert.deepStrictEqual(w1.events.map((x) => [x.ev.id, x.reminder]), [['rm-1', false]])
            assert.ok(readNotified(paths, 'alpha')['rm-1'] >= t0)

            //未逾提醒時間: 不回傳
            let w2 = await waitEvent({ target: 'alpha', timeoutMin: 0.05, remindMin: 30 }, opt())
            assert.strictEqual(w2.state, 'timeout')

            //逾提醒時間(以注入之時鐘快轉31分鐘): 立即回傳並標reminder
            let later = Date.now() + 31 * 60000
            let w3 = await waitEvent({ target: 'alpha', timeoutMin: 0.3, remindMin: 30 }, opt({ now: () => later }))
            assert.deepStrictEqual(w3.events.map((x) => [x.ev.id, x.reminder]), [['rm-1', true]])

            //remindMin為0: 已通知者立即再回傳
            let w4 = await waitEvent({ target: 'alpha', timeoutMin: 0.3, remindMin: 0 }, opt({ now: () => later + 1 }))
            assert.deepStrictEqual(w4.events.map((x) => [x.ev.id, x.reminder]), [['rm-1', true]])

            ackEvent('alpha', ['rm-1'], opt())
            let w5 = await waitEvent({ target: 'alpha', timeoutMin: 0.05, remindMin: 0 }, opt({ now: () => later + 99999999 }))
            assert.strictEqual(w5.state, 'timeout')
        })

        it('等候逾時: 回傳timeout且約在timeoutMin內; 中止訊號(signal)使其結束並釋放鎖', async () => {
            await register('alpha')
            let t0 = Date.now()
            let w = await waitEvent({ target: 'alpha', timeoutMin: 0.05, remindMin: 30 }, opt())
            let ms = Date.now() - t0
            assert.strictEqual(w.state, 'timeout')
            assert.ok(ms >= 2900 && ms < 15000, `ms=${ms}`)

            let ac = new AbortController()
            let pm = waitEvent({ target: 'alpha', timeoutMin: 5, remindMin: 30, signal: ac.signal }, opt())
            await sleep(1000)
            ac.abort()
            assert.strictEqual((await pm).state, 'aborted')
            assert.strictEqual(fs.existsSync(paths.lockFile('alpha')), false)
        })

        it('等候結束時已釋放接收端之連線與鎖(返回前即完成, 不留待後續非同步收尾)', async () => {
            await register('alpha')
            await send({ target: 'alpha', content: '待收', id: 'rel-1' })
            await sleep(500) //發布端之連線收尾
            let tcpCount = () => process.getActiveResourcesInfo().filter((x) => x === 'TCPSocketWrap').length
            let before = tcpCount()
            let w = await waitEvent({ target: 'alpha', timeoutMin: 0.3, remindMin: 30 }, opt())
            assert.strictEqual(w.state, 'events')
            //返回之當下接收端連線(用戶端與中樞端各一)皆已關閉, 不多於等候前; 鎖亦已釋放
            assert.ok(tcpCount() <= before, `返回時連線數 ${tcpCount()} 多於等候前 ${before}`)
            assert.strictEqual(fs.existsSync(paths.lockFile('alpha')), false)
        })

        it('中樞不可連: 收件匣無待通知者回傳hub-down(訊息指向eventHub --ensure, 不自動啟動中樞); 收件匣已有待通知者仍回傳之(hubDown為真)', async () => {
            await hub.stop()
            let w = await waitEvent({ target: 'alpha', timeoutMin: 0.1, remindMin: 30 }, opt({ connectTimeoutMs: 3000 }))
            assert.strictEqual(w.state, 'hub-down')
            assert.strictEqual(w.hubDown, true)
            assert.strictEqual(w.holder, null, '非busy者holder為null')
            assert.deepStrictEqual(w.events, [])
            assert.match(w.message, /eventHub --ensure/)
            assert.strictEqual(await probeHub({ port, token: readEventToken(paths), timeoutMs: 1000 }), false, '不得自動啟動中樞')

            writeInbox(paths, 'alpha', { id: 'local-1', target: 'alpha', type: 't', source: '', time: '2026-12-17T00:00:00.000Z', content: '先前已到', meta: null })
            let w2 = await waitEvent({ target: 'alpha', timeoutMin: 0.1, remindMin: 30 }, opt({ connectTimeoutMs: 3000 }))
            assert.strictEqual(w2.state, 'events')
            assert.strictEqual(w2.hubDown, true)
            assert.strictEqual(w2.holder, null)
            assert.match(w2.message, /eventHub --ensure/)
            assert.deepStrictEqual(w2.events.map((x) => x.ev.id), ['local-1'])
        })

        it('發布端與接收端不自動啟動中樞: 中樞不可連時eventSend與openReceiver皆HUB_UNREACHABLE, 訊息指向eventHub --ensure', async () => {
            await hub.stop()
            for (let pm of [send({ target: 'alpha', content: 'x' }), openReceiver('alpha', opt({ connectTimeoutMs: 3000 }))]) {
                let err = await pm.catch((e) => e)
                assert.strictEqual(err.code, 'HUB_UNREACHABLE')
                assert.match(err.message, /中樞不可連/)
                assert.match(err.message, /eventHub --ensure/)
            }
            assert.strictEqual(fs.existsSync(path.join(paths.root, 'hub.log')), false)
        })
    })

    describe('接收端: 斷線重連', () => {
        it('未給timeReconnect時, 中樞斷線後以預設2000毫秒之間隔排定重連(不為0而空轉重連)', async () => {
            await register('alpha')
            let delays = []
            let origSet = globalThis.setTimeout
            let origInt = globalThis.setInterval
            globalThis.setTimeout = (fn, ms, ...rest) => {
                delays.push(ms)
                return origSet(fn, ms, ...rest)
            }
            globalThis.setInterval = (fn, ms, ...rest) => {
                delays.push(ms)
                return origInt(fn, ms, ...rest)
            }
            let rcv = null
            try {
                rcv = await openReceiver('alpha', opt({ timeReconnect: undefined }))
                await hub.stop()
                await waitFor(() => delays.includes(2000), 15000, '斷線後排定重連')
            }
            finally {
                globalThis.setTimeout = origSet
                globalThis.setInterval = origInt
                if (rcv !== null) {
                    await rcv.stop()
                }
            }
        })
    })

    describe('串流(streamEvent)', () => {
        it('啟動時先印待通知者, 其後每有新事件即印; 逾期未確認者依remind再印(reminder); 滿maxMinutes結束', async () => {
            await register('alpha')
            await send({ target: 'alpha', content: '先前', id: 'sm-1' })
            let seen = []
            let t0 = Date.now()
            let later = 0
            let pm = streamEvent({ target: 'alpha', maxMinutes: 0.12, remindMin: 30, onEvents: (l) => l.forEach((x) => seen.push(`${x.ev.id}${x.reminder ? '*' : ''}`)) }, opt({ recheckMs: 500, now: () => Date.now() + later }))
            await waitFor(() => seen.includes('sm-1'), 15000, '啟動時印出先前之事件')
            await send({ target: 'alpha', content: '新的', id: 'sm-2' })
            await waitFor(() => seen.includes('sm-2'), 15000, '新事件即時印出')
            assert.deepStrictEqual(seen, ['sm-1', 'sm-2'])
            later = 31 * 60000 //快轉: 兩則皆逾提醒
            await waitFor(() => seen.length >= 4, 15000, '提醒')
            assert.deepStrictEqual(seen.slice(2).sort(), ['sm-1*', 'sm-2*'])
            let r = await pm
            assert.strictEqual(r.state, 'ended')
            let ms = Date.now() - t0
            assert.ok(ms >= 6500 && ms < 30000, `ms=${ms}`)
            assert.strictEqual(fs.existsSync(paths.lockFile('alpha')), false)
        })

        it('中止訊號使串流結束; 中樞不可連者回傳hub-down', async () => {
            await register('alpha')
            let ac = new AbortController()
            let pm = streamEvent({ target: 'alpha', maxMinutes: 5, remindMin: 30, onEvents: () => {}, signal: ac.signal }, opt())
            await sleep(1000)
            ac.abort()
            assert.strictEqual((await pm).state, 'ended')
            await hub.stop()
            let r = await streamEvent({ target: 'alpha', maxMinutes: 0.05, remindMin: 30, onEvents: () => {} }, opt({ connectTimeoutMs: 3000 }))
            assert.strictEqual(r.state, 'hub-down')
            assert.match(r.message, /eventHub --ensure/)
        })
    })

    describe('串流(streamEvent): 輸出失敗與計時上限', () => {
        it('onEvents拋錯: 啟動時之輸出與其後計時器內之輸出皆使串流以該錯誤reject(不成為未捕捉之例外), 並釋放接收端與對象鎖', async () => {
            await register('alpha')
            await send({ target: 'alpha', content: '先前', id: 'th-0' })
            let failWith = (msg) => () => {
                throw new Error(msg)
            }
            await assert.rejects(streamEvent({ target: 'alpha', maxMinutes: 5, remindMin: 30, onEvents: failWith('輸出失敗-啟動') }, opt()), /輸出失敗-啟動/)
            assert.strictEqual(fs.existsSync(paths.lockFile('alpha')), false)

            let calls = 0
            let onTimerFail = failWith('輸出失敗-計時器')
            let onEvents = (l) => {
                calls++
                onTimerFail(l)
            }
            let pm = streamEvent({ target: 'alpha', maxMinutes: 5, remindMin: 30, onEvents }, opt())
            pm.catch(() => {}) //避免於await前被視為未處理
            await sleep(1000) //接收端已就緒, 啟動時無待通知者(th-0已記為已通知)
            assert.strictEqual(calls, 0)
            await send({ target: 'alpha', content: '新的', id: 'th-1' })
            await assert.rejects(pm, /輸出失敗-計時器/)
            assert.strictEqual(calls, 1)
            assert.strictEqual(fs.existsSync(paths.lockFile('alpha')), false)
            //鎖已釋放: 同一對象可再取得接收端
            let w = await waitEvent({ target: 'alpha', timeoutMin: 0.05, remindMin: 30 }, opt())
            assert.notStrictEqual(w.state, 'busy')
        })

        it('maxMinutes與timeoutMin逾計時器上限(約35791分鐘)者以上限計: 不因毫秒數溢位而立即結束', async () => {
            await register('alpha')
            let ac = new AbortController()
            let done = ''
            let pm = waitEvent({ target: 'alpha', timeoutMin: 40000, remindMin: 30, signal: ac.signal }, opt())
            pm.then((r) => {
                done = r.state
            })
            let ac2 = new AbortController()
            let done2 = ''
            let pm2 = streamEvent({ target: 'alpha2', maxMinutes: 40000, remindMin: 30, onEvents: () => {}, signal: ac2.signal }, opt())
            pm2.then((r) => {
                done2 = r.state
            })
            await sleep(1500) //溢位時Node將延時改為1毫秒, 早已回傳timeout或ended
            assert.strictEqual(done, '', `等候提前回傳 ${done}`)
            assert.strictEqual(done2, '', `串流提前回傳 ${done2}`)
            ac.abort()
            ac2.abort()
            assert.strictEqual((await pm).state, 'aborted')
            assert.strictEqual((await pm2).state, 'ended')
        })

        it('toMs與toTimerMs: 分鐘數轉毫秒(四捨五入), 逾計時器上限者封頂於2147483647毫秒(約35791分鐘)', () => {
            assert.strictEqual(MAX_TIMER_MS, 2147483647)
            assert.strictEqual(toMs(0), 0)
            assert.strictEqual(toMs(1), 60000)
            assert.strictEqual(toMs(0.5), 30000)
            assert.strictEqual(toMs(0.0001), 6)
            assert.strictEqual(toTimerMs(1), 60000)
            assert.strictEqual(toTimerMs(35791), 2147460000)
            assert.strictEqual(toTimerMs(35792), MAX_TIMER_MS)
            assert.strictEqual(toTimerMs(525600), MAX_TIMER_MS)
        })

        it('waitEvent與streamEvent啟動時清除_done/之逾期檔: 依注入之now判定, 未逾期者保留', async () => {
            await register('alpha')
            let DAY = 24 * 3600000
            let dir = paths.doneDir('alpha')
            fs.mkdirSync(dir, { recursive: true })
            //注入之now為真實時間+8天: 檔齡以注入之now計, 真實時間下為3天(old)與-5天(new)
            let put = (name, mtimeMs) => {
                fs.writeFileSync(path.join(dir, name), '{}')
                fs.utimesSync(path.join(dir, name), new Date(mtimeMs), new Date(mtimeMs))
            }
            let fresh = () => {
                put('old.json', Date.now() - 3 * DAY) //注入之now下齡11天(逾7天)
                put('new.json', Date.now() + 2 * DAY) //注入之now下齡6天(未逾7天)
            }
            let names = () => fs.readdirSync(dir).sort()
            let o = opt({ now: () => Date.now() + 8 * DAY, settleMs: 50 })

            fresh()
            let w = await waitEvent({ target: 'alpha', timeoutMin: 0.02, remindMin: 30 }, o)
            assert.strictEqual(w.state, 'timeout')
            assert.deepStrictEqual(names(), ['new.json'], 'waitEvent: 逾期者刪除、未逾期者保留')

            fresh()
            let ac = new AbortController()
            let pm = streamEvent({ target: 'alpha', maxMinutes: 5, remindMin: 30, onEvents: () => {}, signal: ac.signal }, o)
            await sleep(1200)
            ac.abort()
            assert.strictEqual((await pm).state, 'ended')
            assert.deepStrictEqual(names(), ['new.json'], 'streamEvent: 逾期者刪除、未逾期者保留')
        })

        it('onEvents於連線後之靜候期間即拋錯(計時器先於await觸發): 串流仍以該錯誤reject, 不產生未處理之拒絕', async () => {
            await register('alpha')
            await send({ target: 'alpha', content: '離線期間', id: 'st-0' }) //連線後由中樞補送, 於靜候期間即觸發輸出
            let rejections = []
            let onRej = (err) => rejections.push(err)
            process.on('unhandledRejection', onRej)
            try {
                let onEvents = () => {
                    throw new Error('輸出失敗-靜候期間')
                }
                let pm = streamEvent({ target: 'alpha', maxMinutes: 5, remindMin: 30, onEvents }, opt({ settleMs: 1500 }))
                await assert.rejects(pm, /輸出失敗-靜候期間/)
                await sleep(300) //未處理之拒絕於其後之事件迴圈輪次才通報
            }
            finally {
                process.off('unhandledRejection', onRej)
            }
            assert.deepStrictEqual(rejections, [])
            assert.strictEqual(fs.existsSync(paths.lockFile('alpha')), false)
        })
    })

    it('ackEvent: 空陣列或無效對象者拋EVENT_INVALID', () => {
        assert.throws(() => ackEvent('alpha', [], opt()), (e) => e.code === 'EVENT_INVALID')
        assert.throws(() => ackEvent('_all', ['x'], opt()), (e) => e.code === 'EVENT_INVALID')
        assert.deepStrictEqual(ackInbox(paths, 'alpha', ['none']).missing, ['none'])
    })
})
