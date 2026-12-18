import './tools/testHome.mjs'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawn, spawnSync } from 'child_process'
import { fileURLToPath } from 'url'
import assert from 'assert'
import {
    DEFAULT_PORT, CONTENT_MAX_BYTES, DONE_KEEP_MS, EVENT_EXIT, HOOK_WAKE, EventError, getEventPaths, getEventPort, isTarget, chkTarget, isEventId, buildEvent, isEventShape,
    writeFileAtomic, readJson, readEventToken, ensureEventToken, sanitizeLine
} from '../src/eventCommon.mjs'
import { writeInbox, listInbox, readNotified, dueEvents, markNotified, ackInbox, cleanDone, isAlive, acquireTargetLock, acquireTargetLockHandover } from '../src/eventInbox.mjs'
import { releaseOwner } from '../src/eventOwner.mjs'
import { createEventFixture, sleep, waitFor } from './tools/eventFixture.mjs'


//事件通知之本機部分(R13): 路徑、對象名與事件之檢測、中樞憑證、收件匣(寫入、清單、通知判準、確認、_done清除)、對象鎖; 不起中樞, 全程暫存資料夾


let fx = null
let paths = null

//mkEv, 造一則合法事件(時間與內容逐則相異)
let mkEv = (n, o = {}) => ({ id: `ev${n}`, target: 'alpha', type: 'test', source: `src${n}`, time: `2026-12-17T01:00:0${n}.000Z`, content: `內容${n}`, meta: null, ...o })

let errCode = (fn) => {
    try {
        fn()
    }
    catch (err) {
        return err.code
    }
    return ''
}


describe('unit-eventInbox', function() {
    this.timeout(60000)

    beforeEach(() => {
        fx = createEventFixture('inbox')
        paths = getEventPaths({ eventRoot: fx.eventRoot })
    })

    afterEach(async () => {
        await fx.cleanup()
    })

    describe('路徑與檢測', () => {
        it('預設事件根為~/.w-manage-ai/event, eventRoot可覆寫且無效者拋錯, 預設埠為8717且可由opt.port覆寫', () => {
            assert.strictEqual(getEventPaths().root, path.resolve(path.join(os.homedir(), '.w-manage-ai', 'event')))
            assert.strictEqual(getEventPaths({ eventRoot: fx.eventRoot }).root, path.resolve(fx.eventRoot))
            assert.throws(() => getEventPaths({ eventRoot: '' }), /eventRoot/)
            assert.throws(() => getEventPaths({ eventRoot: 12 }), /eventRoot/)
            assert.strictEqual(DEFAULT_PORT, 8717)
            assert.strictEqual(getEventPort({}), 8717)
            assert.strictEqual(getEventPort({ port: 9123 }), 9123)
            assert.throws(() => getEventPort({ port: 0 }), /port/)
            assert.throws(() => getEventPort({ port: 'x' }), /port/)
        })

        it('離開碼: 0成功、1失敗、2參數錯誤、3逾時、4已有接收端、5對象由他專案使用(0、1、2與claude類同義)', () => {
            assert.deepStrictEqual(EVENT_EXIT, { ok: 0, fail: 1, usage: 2, timeout: 3, busy: 4, owner: 5 })
        })

        it('對象名: 英數底線連字號1至64字元; _all只供發布; 含斜線、小數點、萬用字元、空白、空字串、65字元者無效', () => {
            for (let ok of ['a', 'A-b_9', 'x'.repeat(64)]) {
                assert.strictEqual(isTarget(ok), true, ok)
            }
            for (let bad of ['', 'x'.repeat(65), 'a/b', 'a.b', 'a+b', 'a#', 'a b', 'a:b', '中文', '..', null, 5]) {
                assert.strictEqual(isTarget(bad), false, String(bad))
            }
            assert.strictEqual(isTarget('_all'), false)
            assert.strictEqual(isTarget('_all', true), true)
            assert.strictEqual(errCode(() => chkTarget('a/b')), 'EVENT_INVALID')
        })

        it('buildEvent: 欄位檢測; content恰16384位元組可、16385位元組拒絕(以UTF-8位元組計); meta須為可序列化之一般物件且至多4096位元組', () => {
            let base = { target: 'alpha', type: 'deploy.done', source: 'ci', content: 'x' }
            let ev = buildEvent(base)
            assert.deepStrictEqual(Object.keys(ev).sort(), ['content', 'id', 'meta', 'source', 'target', 'time', 'type'])
            assert.strictEqual(ev.meta, null)
            assert.strictEqual(ev.time, '')
            assert.match(ev.id, /^[0-9a-f-]{36}$/)
            assert.notStrictEqual(buildEvent(base).id, ev.id)

            assert.strictEqual(buildEvent({ ...base, content: 'a'.repeat(CONTENT_MAX_BYTES) }).content.length, CONTENT_MAX_BYTES)
            assert.strictEqual(errCode(() => buildEvent({ ...base, content: 'a'.repeat(CONTENT_MAX_BYTES + 1) })), 'EVENT_INVALID')
            //三位元組字元: 5461個為16383位元組(可), 5462個為16386位元組(拒絕); 字元數未逾上限但位元組數逾
            assert.strictEqual(buildEvent({ ...base, content: '中'.repeat(5461) }).content.length, 5461)
            assert.strictEqual(errCode(() => buildEvent({ ...base, content: '中'.repeat(5462) })), 'EVENT_INVALID')

            assert.deepStrictEqual(buildEvent({ ...base, meta: { a: 1 } }).meta, { a: 1 })
            for (let bad of ['x', [1], 5]) {
                assert.strictEqual(errCode(() => buildEvent({ ...base, meta: bad })), 'EVENT_INVALID')
            }
            let circ = {}
            circ.self = circ
            assert.throws(() => buildEvent({ ...base, meta: circ }), (e) => e.code === 'EVENT_INVALID' && e.message === 'meta須可序列化為JSON')
            assert.throws(() => buildEvent({ ...base, meta: { n: 10n } }), (e) => e.code === 'EVENT_INVALID' && e.message === 'meta須可序列化為JSON')
            //toJSON回傳undefined者JSON.stringify得undefined(不可序列化): 須為EVENT_INVALID, 不得是TypeError
            assert.throws(() => buildEvent({ ...base, meta: { toJSON: () => undefined } }), (e) => e.code === 'EVENT_INVALID' && e.message === 'meta須可序列化為JSON')
            assert.strictEqual(errCode(() => buildEvent({ ...base, meta: { s: 'x'.repeat(4096) } })), 'EVENT_INVALID')

            for (let bad of [{ type: '' }, { type: 'a b' }, { type: 'x'.repeat(65) }, { type: 'a\nb' }, { source: 'x'.repeat(65) }, { source: 'a\nb' }, { content: 5 }, { target: 'a/b' }, { id: 'a/b' }, { id: '' }]) {
                assert.strictEqual(errCode(() => buildEvent({ ...base, ...bad })), 'EVENT_INVALID', JSON.stringify(bad))
            }
            assert.strictEqual(buildEvent({ ...base, target: '_all' }).target, '_all')
            assert.strictEqual(buildEvent({ ...base, id: 'fixed-id_1' }).id, 'fixed-id_1')
            assert.strictEqual(errCode(() => buildEvent(null)), 'EVENT_INVALID')
        })

        it('isEventShape與sanitizeLine: 接收到之訊息缺欄位者不合法; 摘要用之內容去換行並截斷', () => {
            assert.strictEqual(isEventShape(mkEv(1)), true)
            assert.strictEqual(isEventShape({ ...mkEv(1), id: 'a/b' }), false)
            assert.strictEqual(isEventShape({ ...mkEv(1), content: 5 }), false)
            assert.strictEqual(isEventShape({ ...mkEv(1), target: 'a.b' }), false)
            assert.strictEqual(isEventShape(null), false)
            assert.strictEqual(isEventShape([]), false)
            assert.strictEqual(isEventShape(Object.assign([], mkEv(1))), false, '帶有事件欄位之陣列亦非事件')
            assert.strictEqual(isEventShape({ ...mkEv(1), target: '_all' }), true, '廣播(_all)之事件合法')
            //與buildEvent同規則: type、source之長度與字元, content之位元組數; 其餘不合者(收到之訊息未必經buildEvent檢測)一律不合法
            let badShapes = [{ type: 'a b' }, { type: 'a\nb' }, { type: 'a\u001bb' }, { type: 'x'.repeat(65) }, { type: '' }, { source: 'x'.repeat(65) }, { source: 'a\nb' }, { content: 'a'.repeat(CONTENT_MAX_BYTES + 1) }, { content: '中'.repeat(5462) }, { time: 5 }]
            for (let bad of badShapes) {
                assert.strictEqual(isEventShape({ ...mkEv(1), ...bad }), false, JSON.stringify(bad).slice(0, 60))
            }
            assert.strictEqual(isEventShape({ ...mkEv(1), content: 'a'.repeat(CONTENT_MAX_BYTES) }), true)
            assert.strictEqual(isEventShape({ ...mkEv(1), type: 'x'.repeat(64), source: 's'.repeat(64) }), true)
            assert.strictEqual(sanitizeLine('a\r\nb\tc'), 'a b c')
            assert.strictEqual(sanitizeLine('x'.repeat(100), 10), `${'x'.repeat(10)}...`)
        })
    })

    describe('中樞憑證(token)', () => {
        it('首次建立隨機token(至少64個十六進位字元)並存於token檔, 其後重讀同值; 無檔回傳空字串', () => {
            assert.strictEqual(readEventToken(paths), '')
            let t = ensureEventToken(paths)
            assert.match(t, /^[0-9a-f]{64}$/)
            assert.strictEqual(fs.readFileSync(paths.tokenFile, 'utf8').trim(), t)
            assert.strictEqual(ensureEventToken(paths), t)
            assert.strictEqual(readEventToken(paths), t)
            assert.deepStrictEqual(fs.readdirSync(paths.root).filter((n) => n.startsWith('.tmp')), [])
        })

        it('兩個行程同時首次建立: 以先建者為準, 兩者取得相同token', async () => {
            let script = path.join(fx.root, 'tok.mjs')
            let mod = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'eventCommon.mjs')
            fs.writeFileSync(script, `import { pathToFileURL } from 'url'\nlet m = await import(pathToFileURL(${JSON.stringify(mod)}).href)\nconsole.log(m.ensureEventToken(m.getEventPaths({ eventRoot: ${JSON.stringify(fx.eventRoot)} })))\n`)
            let run = () => new Promise((resolve) => {
                let out = ''
                let c = spawn(process.execPath, [script], { windowsHide: true })
                c.stdout.on('data', (b) => {
                    out += b
                })
                c.on('close', () => resolve(out.trim()))
            })
            let [a, b, c] = await Promise.all([run(), run(), run()])
            assert.match(a, /^[0-9a-f]{64}$/)
            assert.strictEqual(a, b)
            assert.strictEqual(a, c)
            assert.strictEqual(readEventToken(paths), a)
        })

        it('token檔內容無效(過短或含非法字元)視為未建立, 重建後取代', () => {
            fs.mkdirSync(paths.root, { recursive: true })
            fs.writeFileSync(paths.tokenFile, 'short')
            assert.strictEqual(readEventToken(paths), '')
            let t = ensureEventToken(paths)
            assert.match(t, /^[0-9a-f]{64}$/)
            assert.strictEqual(readEventToken(paths), t)
        })
    })

    describe('收件匣', () => {
        it('寫入: 新事件以暫存名再改名(無暫存殘留); 同id再寫為dup(不覆寫); _done/已有者為done-already(不再寫入)', () => {
            assert.strictEqual(writeInbox(paths, 'alpha', mkEv(1)), 'new')
            let dir = paths.inboxDir('alpha')
            assert.deepStrictEqual(fs.readdirSync(dir), ['ev1.json'])
            assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'ev1.json'), 'utf8')).content, '內容1')

            assert.strictEqual(writeInbox(paths, 'alpha', mkEv(1, { content: '改過' })), 'dup')
            assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'ev1.json'), 'utf8')).content, '內容1')

            assert.deepStrictEqual(ackInbox(paths, 'alpha', ['ev1']), { acked: ['ev1'], already: [], missing: [] })
            assert.strictEqual(writeInbox(paths, 'alpha', mkEv(1)), 'done-already')
            assert.strictEqual(fs.existsSync(path.join(dir, 'ev1.json')), false)
            assert.strictEqual(listInbox(paths, 'alpha').length, 0)
        })

        it('寫入前再驗事件格式(縱深防禦): id含路徑分隔、跳出收件匣之字樣或事件不合格式者拋EVENT_INVALID, 不建立任何檔案', () => {
            let bads = [{ id: '../x' }, { id: 'a/b' }, { id: '_notified' }, { id: '' }, { id: 5 }, { type: 'a\nb' }, { content: 5 }, { source: undefined }, { time: undefined }]
            for (let bad of bads) {
                assert.strictEqual(errCode(() => writeInbox(paths, 'alpha', mkEv(1, bad))), 'EVENT_INVALID', JSON.stringify(bad))
            }
            assert.strictEqual(errCode(() => writeInbox(paths, 'alpha', null)), 'EVENT_INVALID')
            //事件不合格式之固定訊息(不回顯傳入之值)
            for (let ev of [mkEv(1, { id: '../x' }), null]) {
                assert.throws(() => writeInbox(paths, 'alpha', ev), (e) => e.code === 'EVENT_INVALID' && e.message === '事件不合格式, 不寫入收件匣')
            }
            //對象名亦再驗(不得跳出收件匣根目錄、不得為_all)
            for (let badTarget of ['../x', 'a/b', '_all', '']) {
                assert.strictEqual(errCode(() => writeInbox(paths, badTarget, mkEv(1))), 'EVENT_INVALID', badTarget)
            }
            assert.strictEqual(fs.existsSync(paths.inboxDir('alpha')), false)
            assert.strictEqual(fs.existsSync(path.join(paths.root, 'x.json')), false)
            assert.strictEqual(fs.existsSync(path.join(paths.root, 'x')), false)
        })

        it('寫入失敗拋出(不吞): 收件匣路徑被一般檔占據時拋錯, 不留暫存檔', () => {
            fs.mkdirSync(path.dirname(paths.inboxDir('alpha')), { recursive: true })
            fs.writeFileSync(paths.inboxDir('alpha'), 'blocker')
            assert.throws(() => writeInbox(paths, 'alpha', mkEv(1)))
            assert.strictEqual(fs.readFileSync(paths.inboxDir('alpha'), 'utf8'), 'blocker')
        })

        it('清單: 依time與id排序; 略過_起首、.起首、非.json、損壞與檔名和id不符者', () => {
            let dir = paths.inboxDir('alpha')
            writeInbox(paths, 'alpha', mkEv(3))
            writeInbox(paths, 'alpha', mkEv(1))
            writeInbox(paths, 'alpha', mkEv(2, { time: mkEv(1).time, id: 'ev2' })) //同time以id排
            fs.writeFileSync(path.join(dir, '_notified.json'), '{}')
            fs.writeFileSync(path.join(dir, '.tmp-x.json'), JSON.stringify(mkEv(4)))
            fs.writeFileSync(path.join(dir, 'note.txt'), 'x')
            fs.writeFileSync(path.join(dir, 'bad.json'), '{not json')
            fs.writeFileSync(path.join(dir, 'ev9.json'), JSON.stringify(mkEv(5))) //id為ev5, 與檔名不符
            assert.deepStrictEqual(listInbox(paths, 'alpha').map((e) => e.id), ['ev1', 'ev2', 'ev3'])
            assert.deepStrictEqual(listInbox(paths, 'nobody'), [])
        })

        it('通知判準: 從未通知者列出; 已通知而未逾remindMs者不列; 逾remindMs者列出並標reminder; remindMs為0則已通知者每次皆列(reminder)', () => {
            for (let n of [1, 2, 3]) {
                writeInbox(paths, 'alpha', mkEv(n))
            }
            let t0 = 1000000
            let pick = (o) => dueEvents(paths, 'alpha', o).map((x) => `${x.ev.id}${x.reminder ? '*' : ''}`)
            assert.deepStrictEqual(pick({ remindMs: 60000, now: t0 }), ['ev1', 'ev2', 'ev3'])

            markNotified(paths, 'alpha', ['ev1', 'ev2'], t0)
            assert.deepStrictEqual(pick({ remindMs: 60000, now: t0 }), ['ev3'])
            assert.deepStrictEqual(pick({ remindMs: 60000, now: t0 + 59999 }), ['ev3'])
            assert.deepStrictEqual(pick({ remindMs: 60000, now: t0 + 60000 }), ['ev1*', 'ev2*', 'ev3'])
            assert.deepStrictEqual(pick({ remindMs: 0, now: t0 }), ['ev1*', 'ev2*', 'ev3'])

            //再通知後重新起算
            markNotified(paths, 'alpha', ['ev1'], t0 + 60000)
            assert.deepStrictEqual(pick({ remindMs: 60000, now: t0 + 60001 }), ['ev2*', 'ev3'])
        })

        it('markNotified: 記於收件匣之_notified.json, 並清掉已不在收件匣之id; 確認後之事件不再列出', () => {
            writeInbox(paths, 'alpha', mkEv(1))
            writeInbox(paths, 'alpha', mkEv(2))
            markNotified(paths, 'alpha', ['ev1', 'ev2'], 5)
            assert.deepStrictEqual(readNotified(paths, 'alpha'), { ev1: 5, ev2: 5 })
            assert.strictEqual(paths.notifiedFile('alpha'), path.join(paths.inboxDir('alpha'), '_notified.json'))
            ackInbox(paths, 'alpha', ['ev1'])
            markNotified(paths, 'alpha', [], 6)
            assert.deepStrictEqual(readNotified(paths, 'alpha'), { ev2: 5 })
            assert.deepStrictEqual(dueEvents(paths, 'alpha', { remindMs: 0, now: 9 }).map((x) => x.ev.id), ['ev2'])
            fs.writeFileSync(paths.notifiedFile('alpha'), '[1,2]')
            assert.deepStrictEqual(readNotified(paths, 'alpha'), {})
        })

        it('確認: 移入_done/(acked)、先前已確認(already)、查無(missing)分列; id含路徑字元者拒絕', () => {
            writeInbox(paths, 'alpha', mkEv(1))
            writeInbox(paths, 'alpha', mkEv(2))
            assert.deepStrictEqual(ackInbox(paths, 'alpha', ['ev1', 'ev1', 'ev7']), { acked: ['ev1'], already: ['ev1'], missing: ['ev7'] })
            assert.strictEqual(fs.existsSync(path.join(paths.doneDir('alpha'), 'ev1.json')), true)
            assert.deepStrictEqual(ackInbox(paths, 'alpha', ['ev2']).acked, ['ev2'])
            assert.strictEqual(errCode(() => ackInbox(paths, 'alpha', ['../x'])), 'EVENT_INVALID')
            assert.strictEqual(errCode(() => ackInbox(paths, 'a/b', ['ev1'])), 'EVENT_INVALID')
        })

        it('_done/保留7天: 逾7天者於清除時刪除, 未逾者保留; 各對象皆處理; 以固定時鐘計', () => {
            let now = Date.parse('2026-12-17T00:00:00Z')
            let day = 24 * 3600000
            for (let [t, id, age] of [['alpha', 'old1', 7 * day + 1000], ['alpha', 'edge', 7 * day], ['alpha', 'new1', 6 * day], ['beta', 'old2', 30 * day], ['beta', 'new2', 1000]]) {
                writeInbox(paths, t, mkEv(1, { id, target: t }))
                ackInbox(paths, t, [id])
                let fp = path.join(paths.doneDir(t), `${id}.json`)
                let d = new Date(now - age)
                fs.utimesSync(fp, d, d)
            }
            assert.strictEqual(cleanDone(paths, { now }), 2)
            assert.deepStrictEqual(fs.readdirSync(paths.doneDir('alpha')).sort(), ['edge.json', 'new1.json'])
            assert.deepStrictEqual(fs.readdirSync(paths.doneDir('beta')), ['new2.json'])
            assert.strictEqual(cleanDone(paths, { now }), 0)
            assert.strictEqual(cleanDone(getEventPaths({ eventRoot: path.join(fx.root, 'none') }), { now }), 0)
        })

        it('_done/保留7天自確認時起算: 收件匣內放了10天才確認之事件, 確認後不被清除', () => {
            //spec: 確認後移入_done/並保留7天(自確認時起算, 非自事件寫入時起算)
            writeInbox(paths, 'alpha', mkEv(1, { id: 'slow' }))
            let old = new Date(Date.now() - 10 * 24 * 3600000)
            fs.utimesSync(path.join(paths.inboxDir('alpha'), 'slow.json'), old, old)
            ackInbox(paths, 'alpha', ['slow'])
            let fpDone = path.join(paths.doneDir('alpha'), 'slow.json')
            assert.ok(Date.now() - fs.statSync(fpDone).mtimeMs < 60000)
            assert.strictEqual(cleanDone(paths), 0)
            assert.strictEqual(fs.existsSync(fpDone), true)
        })
    })

    describe('對象鎖', () => {
        it('同一對象第二個取得者為busy(含同行程), 釋放後可取得; 不同對象互不影響', () => {
            let a = acquireTargetLock(paths, 'alpha')
            assert.strictEqual(a.busy, false)
            let b = acquireTargetLock(paths, 'alpha')
            assert.strictEqual(b.busy, true)
            assert.strictEqual(b.holder.pid, process.pid)
            let c = acquireTargetLock(paths, 'beta')
            assert.strictEqual(c.busy, false)
            c.release()
            a.release()
            a.release() //重複釋放無害
            let d = acquireTargetLock(paths, 'alpha')
            assert.strictEqual(d.busy, false)
            d.release()
            assert.strictEqual(fs.existsSync(paths.lockFile('alpha')), false)
        })

        it('持有者行程仍存活(另一行程)時為busy; 行程結束後之殘留鎖不阻擋後到者', async () => {
            let mod = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'eventInbox.mjs')
            let modC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'eventCommon.mjs')
            let script = path.join(fx.root, 'holder.mjs')
            fs.writeFileSync(script, [
                `import { pathToFileURL } from 'url'`,
                `let { acquireTargetLock } = await import(pathToFileURL(${JSON.stringify(mod)}).href)`,
                `let { getEventPaths } = await import(pathToFileURL(${JSON.stringify(modC)}).href)`,
                `let l = acquireTargetLock(getEventPaths({ eventRoot: ${JSON.stringify(fx.eventRoot)} }), 'alpha')`,
                `console.log(l.busy ? 'BUSY' : 'HELD')`,
                `setInterval(() => {}, 1000)`,
            ].join('\n'))
            let child = spawn(process.execPath, [script], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
            let out = ''
            child.stdout.on('data', (b) => {
                out += b
            })
            try {
                await waitFor(() => out.includes('HELD'), 15000, 'child holds lock')
                let h = acquireTargetLock(paths, 'alpha')
                assert.strictEqual(h.busy, true)
                assert.strictEqual(h.holder.pid, child.pid)
                assert.strictEqual(isAlive(child.pid), true)
            }
            finally {
                child.kill()
            }
            await waitFor(() => !isAlive(child.pid), 10000, 'child exit')
            //鎖檔仍在(持有者被強制結束未釋放), 但行程已不存在
            assert.strictEqual(fs.existsSync(paths.lockFile('alpha')), true)
            let l = acquireTargetLock(paths, 'alpha')
            assert.strictEqual(l.busy, false)
            l.release()
        })

        it('持有者行程存活但鎖檔逾staleMs未更新者視為殘留(可接手); 心跳持續更新者不被接手', async () => {
            let fp = paths.lockFile('alpha')
            fs.mkdirSync(path.dirname(fp), { recursive: true })
            //存活之pid(本行程)但鎖檔很舊
            fs.writeFileSync(fp, JSON.stringify({ pid: process.pid, owner: 'someone-else', role: 'wait', startedAt: 1 }))
            let old = new Date(Date.now() - 60000)
            fs.utimesSync(fp, old, old)
            let l = acquireTargetLock(paths, 'alpha', { staleMs: 30000 })
            assert.strictEqual(l.busy, false)
            l.release()

            //心跳: 持有期間鎖檔時間持續更新, 後到者不接手
            let h = acquireTargetLock(paths, 'alpha', { staleMs: 400, heartbeatMs: 100 })
            assert.strictEqual(h.busy, false)
            await sleep(1000)
            let m1 = fs.statSync(fp).mtimeMs
            assert.ok(Date.now() - m1 < 400, '心跳應使鎖檔時間保持新')
            assert.strictEqual(acquireTargetLock(paths, 'alpha', { staleMs: 400 }).busy, true)
            h.release()
        })

        it('鎖檔被他方換掉時持有者之心跳標記為compromised, 釋放時不刪他方之鎖', async () => {
            let h = acquireTargetLock(paths, 'alpha', { heartbeatMs: 100 })
            fs.writeFileSync(paths.lockFile('alpha'), JSON.stringify({ pid: process.pid, owner: 'other', role: 'wait', startedAt: 2 }))
            await waitFor(() => h.isCompromised(), 5000, 'compromised')
            h.release()
            assert.strictEqual(JSON.parse(fs.readFileSync(paths.lockFile('alpha'), 'utf8')).owner, 'other')
        })

        it('交接請求: 只有指向本持有者且請求行程存活者才呼叫onHandover, 且只呼叫一次', async () => {
            let calls = 0
            let h = acquireTargetLock(paths, 'alpha', { heartbeatMs: 30, onHandover: () => calls++ })
            let me = JSON.parse(fs.readFileSync(paths.lockFile('alpha'), 'utf8')).owner
            let gone = spawnSync(process.execPath, ['-e', '0'], { windowsHide: true }).pid //已結束之行程
            let fp = paths.handoverFile('alpha')
            for (let text of ['null', '"x"', '{ broken', JSON.stringify({ holder: 'other', by: process.pid }), JSON.stringify({ holder: me, by: gone }), JSON.stringify({ holder: me })]) {
                fs.writeFileSync(fp, text)
                await sleep(150)
                assert.strictEqual(calls, 0, text)
            }
            assert.strictEqual(h.isCompromised(), false)
            fs.writeFileSync(fp, JSON.stringify({ holder: me, by: process.pid }))
            await waitFor(() => calls > 0, 5000, 'onHandover')
            await sleep(150)
            assert.strictEqual(calls, 1)
            h.release()
        })

        it('交接等候之預算為0者: 不請求交接、不再問, 直接回busy', async () => {
            let h = acquireTargetLock(paths, 'alpha')
            let asks = 0
            let now = Date.now
            let t = now()
            let r = null
            Date.now = () => t //時鐘停住: 期限恰等於現在
            try {
                r = await acquireTargetLockHandover(paths, 'alpha', {}, { timeoutMs: 0, pollMs: 10, canAsk: () => ++asks < 5 })
            }
            finally {
                Date.now = now
            }
            assert.strictEqual(r.busy, true)
            assert.strictEqual(asks, 0)
            assert.strictEqual(fs.existsSync(paths.handoverFile('alpha')), false)
            h.release()
        })

        it('釋放時刻之邊界: 時間不晚於釋放者不寫入亦不交付, 晚1毫秒者照常', () => {
            let at = Date.parse('2026-01-02T03:04:05.000Z')
            releaseOwner(paths, 'alpha', at)
            let mk = (id, t) => ({ id, target: 'alpha', type: 't', source: 's', time: new Date(t).toISOString(), content: 'x', meta: null })
            assert.strictEqual(writeInbox(paths, 'alpha', mk('at', at)), 'closed')
            assert.strictEqual(writeInbox(paths, 'alpha', mk('after', at + 1)), 'new')
            fs.writeFileSync(path.join(paths.inboxDir('alpha'), 'old.json'), JSON.stringify(mk('old', at))) //釋放與寫入交錯而落檔者
            assert.deepStrictEqual(dueEvents(paths, 'alpha', { remindMs: 1000, now: at + 5 }).map((x) => x.ev.id), ['after'])
        })

        it('對象名無效者拋EVENT_INVALID', () => {
            assert.strictEqual(errCode(() => acquireTargetLock(paths, '../x')), 'EVENT_INVALID')
            assert.strictEqual(errCode(() => acquireTargetLock(paths, '_all')), 'EVENT_INVALID')
        })

        it('isAlive: 本行程為真; 不存在之pid、非整數、0與負數為假', () => {
            assert.strictEqual(isAlive(process.pid), true)
            assert.strictEqual(isAlive(0), false)
            assert.strictEqual(isAlive(-5), false)
            assert.strictEqual(isAlive(1.5), false)
            assert.strictEqual(isAlive('x'), false)
            assert.strictEqual(isAlive(2147483646), false)
        })
    })

    it('EventError帶code', () => {
        let e = new EventError('X', 'm')
        assert.strictEqual(e.code, 'X')
        assert.strictEqual(e.name, 'EventError')
        assert.ok(e instanceof Error)
    })

    //以下為對照變異檢查(mutcheck)存活者所補之邊界、訊息與錯誤分支案
    describe('邊界、訊息與錯誤分支', () => {
        let restores = []

        //stub, 暫換物件之方法(收於restores, afterEach還原)
        let stub = (obj, key, fn) => {
            let orig = obj[key]
            obj[key] = fn
            restores.push(() => {
                obj[key] = orig
            })
            return orig
        }

        afterEach(() => {
            while (restores.length > 0) {
                restores.pop()()
            }
        })

        it('常數: _done/保留期間為7天、hook叫醒之離開碼為2', () => {
            assert.strictEqual(DONE_KEEP_MS, 7 * 24 * 3600000)
            assert.strictEqual(HOOK_WAKE, 2)
        })

        it('getEventPaths: 無效之eventRoot訊息說明種類; 路徑含timers.json', () => {
            assert.throws(() => getEventPaths({ eventRoot: '' }), /must be a non-empty string without NUL/)
            assert.strictEqual(path.basename(paths.timersFile), 'timers.json')
            assert.strictEqual(path.dirname(paths.timersFile), paths.root)
        })

        it('chkTarget之訊息依是否允許_all而異; 事件id以英數起首(不得以底線或連字號起首), 上限128字元', () => {
            assert.throws(() => chkTarget('a/b'), /不可為_all/)
            assert.throws(() => chkTarget('a/b', true), /_all為廣播/)
            for (let ok of ['a', '0', 'Z_-9', 'x'.repeat(128)]) {
                assert.strictEqual(isEventId(ok), true, ok)
            }
            //與收件匣內之_notified.json、_hubdown.json相撞者與其他不合法者
            for (let bad of ['_notified', '_hubdown', '_x', '-x', '', 'x'.repeat(129), 'a b', 'a.b', 'a/b', 5, null]) {
                assert.strictEqual(isEventId(bad), false, String(bad))
            }
            let base = { target: 'alpha', type: 't', content: 'x' }
            assert.throws(() => buildEvent({ ...base, id: '_notified' }), /1至128字元, 且以英數起首/)
            assert.strictEqual(isEventShape({ ...mkEv(1), id: '_x' }), false)
        })

        it('buildEvent之界線: type與source至多64字元、source預設空字串、不含控制字元; meta恰4096位元組可而4097拒絕; 訊息帶上限', () => {
            let base = { target: 'alpha', type: 't', content: 'x' }
            assert.strictEqual(buildEvent({ ...base, type: 'x'.repeat(64) }).type.length, 64)
            assert.strictEqual(buildEvent({ ...base, source: 'x'.repeat(64) }).source.length, 64)
            assert.strictEqual(buildEvent(base).source, '')
            assert.strictEqual(errCode(() => buildEvent({ ...base, type: 'a\u0001b' })), 'EVENT_INVALID')
            assert.strictEqual(errCode(() => buildEvent({ ...base, source: 'a\u0001b' })), 'EVENT_INVALID')
            //{"s":"..."}之固定字元為8, 故4088個x為4096位元組
            assert.strictEqual(buildEvent({ ...base, meta: { s: 'x'.repeat(4088) } }).meta.s.length, 4088)
            assert.strictEqual(errCode(() => buildEvent({ ...base, meta: { s: 'x'.repeat(4089) } })), 'EVENT_INVALID')
            assert.throws(() => buildEvent({ ...base, content: 'a'.repeat(CONTENT_MAX_BYTES + 1) }), /16384位元組/)
            assert.throws(() => buildEvent({ ...base, meta: { s: 'x'.repeat(4089) } }), /4096位元組/)
        })

        it('sanitizeLine: 恰達上限者原樣, 逾上限者截斷加刪節號; readJson: 不存在或無法解析者回傳預設值', () => {
            assert.strictEqual(sanitizeLine('x'.repeat(80)), 'x'.repeat(80))
            assert.strictEqual(sanitizeLine('x'.repeat(81)), `${'x'.repeat(80)}...`)
            let fp = path.join(fx.root, 'r.json')
            assert.strictEqual(readJson(fp, 'fb'), 'fb')
            assert.strictEqual(readJson(fp), null)
            fs.writeFileSync(fp, '{bad')
            assert.strictEqual(readJson(fp, 'fb'), 'fb')
            fs.writeFileSync(fp, '{"a":1}')
            assert.deepStrictEqual(readJson(fp, 'fb'), { a: 1 })
        })

        it('writeFileAtomic: 暫存名為.tmp-<pid>-<隨機8碼>且每次相異; 改名失敗時拋出原錯誤並清除暫存檔; 目的夾不存在時亦拋出', () => {
            let names = []
            let origWrite = fs.writeFileSync
            stub(fs, 'writeFileSync', (p, ...rest) => {
                names.push(path.basename(String(p)))
                return origWrite(p, ...rest)
            })
            let fp = path.join(fx.root, 'a.json')
            writeFileAtomic(fp, '1')
            writeFileAtomic(fp, '2')
            assert.strictEqual(fs.readFileSync(fp, 'utf8'), '2')
            assert.strictEqual(names.length, 2)
            for (let n of names) {
                assert.match(n, new RegExp(`^\\.tmp-${process.pid}-[0-9a-f]{8}$`))
            }
            assert.notStrictEqual(names[0], names[1])

            //目的為資料夾: 改名失敗, 須拋出且不留暫存檔
            let dirTarget = path.join(fx.root, 'dirTarget')
            fs.mkdirSync(dirTarget)
            assert.throws(() => writeFileAtomic(dirTarget, 'x'))
            assert.deepStrictEqual(fs.readdirSync(fx.root).filter((n) => n.startsWith('.tmp-')), [])
            //目的夾不存在: 暫存檔寫入即失敗, 拋出之為原錯誤(ENOENT)
            let err = null
            try {
                writeFileAtomic(path.join(fx.root, 'none', 'x.json'), 'x')
            }
            catch (e) {
                err = e
            }
            assert.strictEqual(err !== null && err.code, 'ENOENT')
        })

        it('ensureEventToken: 暫存名為.tmp-token-<pid>-<隨機8碼>且用畢清除; link之非EEXIST錯誤拋出且不留暫存檔', () => {
            let names = []
            let modes = []
            let origWrite = fs.writeFileSync
            stub(fs, 'writeFileSync', (p, ...rest) => {
                names.push(path.basename(String(p)))
                modes.push(rest[1] && rest[1].mode)
                return origWrite(p, ...rest)
            })
            ensureEventToken(paths)
            assert.strictEqual(names.length, 1)
            assert.match(names[0], new RegExp(`^\\.tmp-token-${process.pid}-[0-9a-f]{8}$`))
            //憑證檔以0o600建立(Windows之mode不具存取控制效果, 故以寫入參數而非檔案實際權限驗)
            assert.strictEqual(modes[0], 0o600)
            assert.deepStrictEqual(fs.readdirSync(paths.root).filter((n) => n.startsWith('.tmp')), [])
            //非win32: 憑證檔權限不含群組與其他人(Windows之mode不具存取控制效果, 不驗)
            if (process.platform !== 'win32') {
                assert.strictEqual(fs.statSync(paths.tokenFile).mode & 0o077, 0)
            }

            fs.rmSync(paths.tokenFile)
            stub(fs, 'linkSync', () => {
                let e = new Error('denied')
                e.code = 'EACCES'
                throw e
            })
            assert.strictEqual(errCode(() => ensureEventToken(paths)), 'EACCES')
            assert.deepStrictEqual(fs.readdirSync(paths.root).filter((n) => n.startsWith('.tmp')), [])
        })

        it('清單排序: 依time先後(與檔名順序無關), 同time者依id之字串序(大小寫不混為一談)', () => {
            //NTFS之列舉依不分大小寫之碼位序: a1在B1之前; 字串序則B1在a1之前
            writeInbox(paths, 'alpha', mkEv(1, { id: 'a1', time: '2026-12-17T01:00:00.000Z' }))
            writeInbox(paths, 'alpha', mkEv(2, { id: 'B1', time: '2026-12-17T01:00:00.000Z' }))
            writeInbox(paths, 'alpha', mkEv(3, { id: 'c1', time: '2026-12-17T00:59:00.000Z' }))
            writeInbox(paths, 'alpha', mkEv(4, { id: 'd1', time: '2026-12-17T01:01:00.000Z' }))
            writeInbox(paths, 'alpha', mkEv(5, { id: 'b0', time: '2026-12-17T01:00:30.000Z' }))
            assert.deepStrictEqual(listInbox(paths, 'alpha').map((e) => e.id), ['c1', 'B1', 'a1', 'b0', 'd1'])
        })

        it('_done/保留期間之界線: 恰7天者保留, 逾100毫秒者刪除', () => {
            let now = Date.parse('2026-12-17T00:00:00Z')
            for (let [id, age] of [['edge', DONE_KEEP_MS], ['over', DONE_KEEP_MS + 100]]) {
                writeInbox(paths, 'alpha', mkEv(1, { id }))
                ackInbox(paths, 'alpha', [id])
                let d = new Date(now - age)
                fs.utimesSync(path.join(paths.doneDir('alpha'), `${id}.json`), d, d)
            }
            assert.strictEqual(cleanDone(paths, { now }), 1)
            assert.deepStrictEqual(fs.readdirSync(paths.doneDir('alpha')), ['edge.json'])
        })

        it('對象鎖之鎖檔內容: pid、16碼持有者識別、role(預設wait)、起始時間; 心跳預設5秒', () => {
            let delays = []
            let origSet = globalThis.setInterval
            stub(globalThis, 'setInterval', (fn, ms, ...rest) => {
                delays.push(ms)
                return origSet(fn, ms, ...rest)
            })
            let l = acquireTargetLock(paths, 'alpha')
            let body = JSON.parse(fs.readFileSync(paths.lockFile('alpha'), 'utf8'))
            assert.strictEqual(body.pid, process.pid)
            assert.match(body.owner, /^[0-9a-f]{16}$/)
            assert.strictEqual(body.role, 'wait')
            assert.ok(Math.abs(Date.now() - body.startedAt) < 10000)
            assert.strictEqual(delays.filter((d) => d === 5000).length, 1)
            assert.strictEqual(delays.filter((d) => d < 1000).length, 0)
            l.release()
            let h = acquireTargetLock(paths, 'alpha', { role: 'hook' })
            assert.strictEqual(JSON.parse(fs.readFileSync(paths.lockFile('alpha'), 'utf8')).role, 'hook')
            h.release()
        })

        it('對象鎖: 鎖檔反覆於讀取前消失(剛好被釋放)時至多嘗試8次後回傳busy(holder為null), 不空轉', () => {
            let n = 0
            let fp = paths.lockFile('alpha')
            let origOpen = fs.openSync
            stub(fs, 'openSync', (p, ...rest) => {
                if (p === fp) {
                    n++
                    if (n > 30) {
                        throw new Error('runaway')
                    }
                    let e = new Error('exists')
                    e.code = 'EEXIST'
                    throw e
                }
                return origOpen(p, ...rest)
            })
            let r = acquireTargetLock(paths, 'alpha')
            assert.strictEqual(r.busy, true)
            assert.strictEqual(r.holder, null)
            assert.strictEqual(n, 8)
        })

        it('對象鎖: 建立鎖檔時之非占用類錯誤以EVENT_IO拋出(訊息含系統代碼)', () => {
            let fp = paths.lockFile('alpha')
            let origOpen = fs.openSync
            stub(fs, 'openSync', (p, ...rest) => {
                if (p === fp) {
                    let e = new Error('disk full')
                    e.code = 'ENOSPC'
                    throw e
                }
                return origOpen(p, ...rest)
            })
            let err = null
            try {
                acquireTargetLock(paths, 'alpha')
            }
            catch (e) {
                err = e
            }
            assert.strictEqual(err !== null && err.code, 'EVENT_IO')
            assert.match(err.message, /ENOSPC/)
        })

        it('對象鎖: 鎖檔時間恰距現在staleMs者仍視為新(busy), 多1毫秒即為殘留(可接手)', () => {
            let fp = paths.lockFile('alpha')
            fs.mkdirSync(path.dirname(fp), { recursive: true })
            fs.writeFileSync(fp, JSON.stringify({ pid: process.pid, owner: 'other', role: 'wait', startedAt: 1 }))
            let m = fs.statSync(fp).mtimeMs
            stub(Date, 'now', () => m + 30000)
            assert.strictEqual(acquireTargetLock(paths, 'alpha', { staleMs: 30000 }).busy, true)
            restores.pop()()
            stub(Date, 'now', () => m + 30001)
            let l = acquireTargetLock(paths, 'alpha', { staleMs: 30000 })
            assert.strictEqual(l.busy, false)
            l.release()
        })

        it('對象鎖: 接手殘留鎖時移開者並非所見之殘留鎖(他方剛建新鎖)則放回, 不刪他方之鎖', () => {
            let fp = paths.lockFile('alpha')
            fs.mkdirSync(path.dirname(fp), { recursive: true })
            //所見之殘留鎖: 持有者行程不存在
            fs.writeFileSync(fp, JSON.stringify({ pid: 2147483646, owner: 'old', role: 'wait', startedAt: 1 }))
            let origRename = fs.renameSync
            let swapped = false
            stub(fs, 'renameSync', (a, b) => {
                if (a === fp && !swapped) {
                    swapped = true
                    //改名前一刻他方已換上自己之新鎖(持有者存活)
                    fs.writeFileSync(fp, JSON.stringify({ pid: process.pid, owner: 'new', role: 'wait', startedAt: 2 }))
                }
                return origRename(a, b)
            })
            let r = acquireTargetLock(paths, 'alpha')
            assert.strictEqual(r.busy, true)
            assert.strictEqual(r.holder.owner, 'new')
            assert.strictEqual(JSON.parse(fs.readFileSync(fp, 'utf8')).owner, 'new')
            assert.deepStrictEqual(fs.readdirSync(path.dirname(fp)).filter((n) => n.includes('.stale-')), [])
        })

        it('對象鎖: 接手殘留鎖時移開之暫存名為<鎖檔>.stale-<隨機8碼>且每次相異(兩方同時接手不互相覆蓋)', () => {
            let fp = paths.lockFile('alpha')
            fs.mkdirSync(path.dirname(fp), { recursive: true })
            let moved = []
            let origRename = fs.renameSync
            stub(fs, 'renameSync', (a, b) => {
                if (a === fp) {
                    moved.push(path.basename(String(b)))
                }
                return origRename(a, b)
            })
            for (let i = 0; i < 2; i++) {
                //持有者行程不存在之殘留鎖
                fs.writeFileSync(fp, JSON.stringify({ pid: 2147483646, owner: `old${i}`, role: 'wait', startedAt: 1 }))
                let l = acquireTargetLock(paths, 'alpha')
                assert.strictEqual(l.busy, false)
                l.release()
            }
            assert.strictEqual(moved.length, 2)
            for (let n of moved) {
                assert.match(n, /^alpha\.lock\.stale-[0-9a-f]{8}$/)
            }
            assert.notStrictEqual(moved[0], moved[1])
            assert.deepStrictEqual(fs.readdirSync(path.dirname(fp)).filter((n) => n.includes('.stale-')), [])
        })

        it('對象鎖: 心跳發現鎖檔已換為他方即標記compromised並停止計時器(不再空轉)', () => {
            let fp = paths.lockFile('alpha')
            let fake = { unref() {} }
            let tick = null
            let cleared = []
            stub(globalThis, 'setInterval', (fn) => {
                tick = fn
                return fake
            })
            stub(globalThis, 'clearInterval', (t) => {
                cleared.push(t)
            })
            let l = acquireTargetLock(paths, 'alpha')
            assert.strictEqual(typeof tick, 'function')
            //鎖被他方取代: 心跳須發現並停止, 不覆寫他方之鎖
            fs.writeFileSync(fp, JSON.stringify({ pid: process.pid, owner: 'someone-else', role: 'wait', startedAt: 3 }))
            tick()
            assert.strictEqual(l.isCompromised(), true)
            assert.deepStrictEqual(cleared, [fake])
            assert.strictEqual(JSON.parse(fs.readFileSync(fp, 'utf8')).owner, 'someone-else')
            l.release() //非自己之鎖: 只停計時器, 不刪檔
            assert.strictEqual(JSON.parse(fs.readFileSync(fp, 'utf8')).owner, 'someone-else')
        })

        it('對象鎖: 心跳遇檔案錯誤即標記compromised; 持有鎖而未釋放之行程可自行結束(計時器不拖住行程)', async () => {
            let fp = paths.lockFile('alpha')
            let origUtimes = fs.utimesSync
            let h = acquireTargetLock(paths, 'alpha', { heartbeatMs: 50 })
            stub(fs, 'utimesSync', (p, ...rest) => {
                if (p === fp) {
                    let e = new Error('gone')
                    e.code = 'ENOENT'
                    throw e
                }
                return origUtimes(p, ...rest)
            })
            await waitFor(() => h.isCompromised(), 5000, 'compromised by file error')
            restores.pop()()
            h.release()

            let mod = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'eventInbox.mjs')
            let modC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'eventCommon.mjs')
            let script = path.join(fx.root, 'exit-holder.mjs')
            fs.writeFileSync(script, [
                `import { pathToFileURL } from 'url'`,
                `let { acquireTargetLock } = await import(pathToFileURL(${JSON.stringify(mod)}).href)`,
                `let { getEventPaths } = await import(pathToFileURL(${JSON.stringify(modC)}).href)`,
                `acquireTargetLock(getEventPaths({ eventRoot: ${JSON.stringify(fx.eventRoot)} }), 'beta')`,
            ].join('\n'))
            let child = spawn(process.execPath, [script], { windowsHide: true, stdio: 'ignore' })
            let code = null
            child.on('close', (c) => {
                code = c
            })
            try {
                await waitFor(() => code !== null, 8000, 'holder exits by itself')
            }
            finally {
                child.kill()
            }
            assert.strictEqual(code, 0)
        })
    })
})
