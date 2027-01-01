import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import { spawnSync } from 'child_process'
import { mock } from 'node:test'
import assert from 'assert/strict'
import WManageAi from '../src/WManageAi.mjs'
import { getClaudePaths } from '../src/claudePaths.mjs'
import { readBorrows, addBorrow, removeBorrow, sweepBorrows, borrowsOf, borrowOf } from '../src/claudeBorrow.mjs'
import { saveLogin } from '../src/claudeAccounts.mjs'
import { keepWith } from '../src/claudeKeep.mjs'
import { countUsable } from '../src/claudeMulti.mjs'
import { SLACK_MS } from '../src/execTree.mjs'
import { signedOutText } from '../src/cliCommon.mjs'
import { accountText } from '../src/cliKeep.mjs'
import { runListCli } from '../src/cliList.mjs'
import { runRotateCli } from '../src/cliRotate.mjs'
import { createFixture, cred, profile, win } from './tools/claudeFixture.mjs'
import { createStubs, sysErr } from './tools/faultFixture.mjs'
import { createClaudeStub } from './tools/claudeStub.mjs'


//借用登記之失效, 與借用期間其他函數之保護(R21); 借用本身在unit-claudeIdle
//全程用假憑證、假家目錄、額度替身與claude執行檔之替身, 不連網


let { switchClaude, captureClaude, rotateClaude, listClaude } = WManageAi

let fx = null
let p = null
let { stub, restore } = createStubs()

let slotDir = (n) => path.join(p.slotsRoot, `${n}@x.com`)
let slotCred = (n) => path.join(slotDir(n), '.credentials.json')
let read = (fp) => fs.readFileSync(fp, 'utf8')
let dir = () => path.join(p.slotsRoot, '_borrow')
let files = () => (fs.existsSync(dir()) ? fs.readdirSync(dir()).sort() : [])
let backups = (name) => {
    let d = path.join(p.slotsRoot, '_backup')
    return fs.existsSync(d) ? fs.readdirSync(d).filter((n) => n.startsWith(`${name}.`)).map((n) => read(path.join(d, n))) : []
}

//lend, 本行程登記借用帳號n, 回傳釋放函數
let lend = (n) => {
    let { id } = addBorrow(p.slotsRoot, { slot: `${n}@x.com`, settingsText: '{"hooks":{}}' })
    return () => assert.equal(removeBorrow(p.slotsRoot, id), '')
}

//putRecord, 直接寫一筆登記(原文或物件)與其設定檔
let ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
let putRecord = (v, id = ID) => {
    fs.mkdirSync(dir(), { recursive: true })
    fs.writeFileSync(path.join(dir(), `${id}.json`), typeof v === 'string' ? v : JSON.stringify(v))
    fs.writeFileSync(path.join(dir(), `${id}.settings.json`), '{}')
}

//snap, 使用中之兩份檔與各槽位之全部內容
let snap = () => {
    let fps = [p.credPath, p.globalConfigPath]
    for (let n of fs.readdirSync(p.slotsRoot).filter((s) => !s.startsWith('_'))) {
        fps.push(...fs.readdirSync(path.join(p.slotsRoot, n)).map((s) => path.join(p.slotsRoot, n, s)))
    }
    return fps.map((fp) => `${path.relative(fx.root, fp)}=${read(fp)}`)
}

//putTwin, 為帳號n另建一個同內容之槽位(夾名old@x.com)並登記借用它
let putTwin = (n) => {
    fs.cpSync(slotDir(n), path.join(p.slotsRoot, 'old@x.com'), { recursive: true })
    addBorrow(p.slotsRoot, { slot: 'old@x.com', settingsText: '{}' })
}

let BUSY = (n) => new RegExp(`^${n}@x\\.com is being used by another run \\(pid ${process.pid}\\), `)


describe('unit-claudeBorrow', function() {
    this.timeout(60000)

    beforeEach(() => {
        fx = createFixture('borrow')
        p = getClaudePaths(fx.opt)
        fx.putLive('a')
        for (let n of ['a', 'b', 'c']) {
            fx.putSlot(n)
        }
    })
    afterEach(() => {
        mock.timers.reset()
        restore()
        fx.cleanup()
    })


    describe('登記之存活(R21)', () => {

        //rows, 列出行程之替身: 記下呼叫次數
        let rows = (list) => {
            let fun = async () => {
                fun.n++
                return typeof list === 'function' ? list() : list
            }
            fun.n = 0
            return fun
        }

        it('沒有登記, 或只有本行程之登記者, 不列出行程', async () => {
            let listProcess = rows([])
            assert.deepEqual(await readBorrows(p.slotsRoot, { listProcess }), [])
            fs.mkdirSync(dir())
            assert.deepEqual(await readBorrows(p.slotsRoot, { listProcess }), [])
            lend('b')
            assert.deepEqual((await readBorrows(p.slotsRoot, { listProcess })).map((r) => [r.pid, r.slot]), [[process.pid, 'b@x.com']])
            assert.equal(listProcess.n, 0)
        })

        it('持有者之行程已結束者視為已釋放, 兩檔一併刪去, 不列出行程', async () => {
            let listProcess = rows([])
            let dead = spawnSync(process.execPath, ['-e', ''], { windowsHide: true }).pid
            putRecord({ pid: dead, startMs: Date.now(), slot: 'b@x.com' })
            assert.deepEqual(await readBorrows(p.slotsRoot, { listProcess }), [])
            assert.deepEqual([files(), listProcess.n], [[], 0])
        })

        it('行程代號已由他行程重用者視為已釋放: 該代號之行程晚於所記者起始, 容差之內者仍為持有者', async () => {
            let at = Date.now() - 600000
            for (let [startMs, want] of [[at - 5000, 1], [at, 1], [at + SLACK_MS, 1], [at + SLACK_MS + 1, 0]]) {
                putRecord({ pid: process.ppid, startMs: at, slot: 'b@x.com' })
                let r = await readBorrows(p.slotsRoot, { listProcess: rows([{ pid: process.ppid, startMs }]) })
                assert.deepEqual([r.length, files().length], [want, want * 2], String(startMs - at))
            }
            //本行程恰得到先前持有者之代號
            putRecord({ pid: process.pid, startMs: at - 86400000, slot: 'b@x.com' })
            assert.deepEqual([await readBorrows(p.slotsRoot), files()], [[], []])
        })

        it('無從分辨者視為仍在借用: 列不出行程, 清單沒有該行程, 該行程沒有起始時刻, 逾時', async () => {
            putRecord({ pid: process.ppid, startMs: Date.now() - 600000, slot: 'b@x.com' })
            let bad = () => {
                throw new Error('x')
            }
            for (let listProcess of [rows(bad), bad, rows([]), rows([{ pid: process.ppid, startMs: null }]), rows([{ pid: process.ppid }])]) {
                assert.equal((await readBorrows(p.slotsRoot, { listProcess })).length, 1)
            }
            let called = null
            let begun = new Promise((resolve) => {
                called = resolve
            })
            mock.timers.enable({ apis: ['setTimeout'] })
            let never = (o) => {
                called(o)
                return new Promise(() => {})
            }
            let t = readBorrows(p.slotsRoot, { listProcess: never })
            assert.deepEqual(await begun, { timeout: 10000 })
            mock.timers.tick(10000)
            assert.equal((await t).length, 1)
        })

        it('讀不到或毀損者拋錯並寫明處置, 不得當成沒有登記; 訊息不帶路徑', async () => {
            let ok = { pid: 1, startMs: 1, slot: 'b@x.com' }
            for (let v of ['{', '[]', 'null', '', { ...ok, pid: '1' }, { ...ok, pid: 0 }, { ...ok, pid: 1.5 }, { ...ok, startMs: null }, { ...ok, slot: '' }, { pid: 1 }]) {
                putRecord(v)
                await assert.rejects(readBorrows(p.slotsRoot), (err) => err.message.endsWith('delete this file in _borrow of the slots root if no run is using a borrowed account') && err.message.includes(`${ID}.json`) && !err.message.includes(fx.root), JSON.stringify(v))
                assert.equal(files().length, 2)
            }
            await assert.rejects(switchClaude('b@x.com', fx.opt), /delete this file in _borrow/)
            await assert.rejects(listClaude(fx.opt), /delete this file in _borrow/)
            assert.equal(fx.liveUuid(), 'uuid-a')
        })

        it('登記夾列不出者拋錯; 列出之後才釋放者不算', async () => {
            lend('b')
            let real = stub(fs, 'readdirSync', (d, ...a) => {
                if (path.basename(String(d)) === '_borrow') {
                    throw sysErr('EACCES')
                }
                return real(d, ...a)
            })
            await assert.rejects(readBorrows(p.slotsRoot), { message: 'can not list _borrow in the slots root (code EACCES)' })
            restore()
            let real2 = stub(fs, 'readdirSync', (d, ...a) => {
                let r = real2(d, ...a)
                return path.basename(String(d)) === '_borrow' ? [...r, `${ID}.json`] : r
            })
            assert.equal((await readBorrows(p.slotsRoot)).length, 1)
        })

        it('sweepBorrows: 只刪不屬任何存活登記之檔', async () => {
            lend('b')
            let keeps = files()
            for (let n of [`${ID}.settings.json`, `${ID}.json.tmp-1`, 'x']) {
                fs.writeFileSync(path.join(dir(), n), '')
            }
            sweepBorrows(p.slotsRoot, await readBorrows(p.slotsRoot))
            assert.deepEqual(files(), keeps)
        })

        it('borrowsOf、borrowOf: 依夾名(不分大小寫), 沒有者為空與null', async () => {
            let recs = [{ id: '1', slot: 'b@x.com' }, { id: '2', slot: 'b@x.com' }, { id: '3', slot: 'c@x.com' }]
            assert.deepEqual(borrowsOf(recs, path.join(p.slotsRoot, 'B@x.com')).map((r) => r.id), ['1', '2'])
            assert.deepEqual([borrowOf(recs, slotDir('c')).id, borrowOf(recs, slotDir('a')), borrowOf([], slotDir('c'))], ['3', null, null])
        })

    })


    describe('switchClaude', () => {

        it('切換至借用中之帳號即拒絕(ACCOUNT_BORROWED), 任何檔皆未動且未取Claude Code之鎖; 釋放後可切換', async () => {
            let end = lend('b')
            let before = snap()
            await assert.rejects(switchClaude('b@x.com', fx.opt), (err) => err.code === 'ACCOUNT_BORROWED' && BUSY('b').test(err.message) && err.message.endsWith('so it can not be switched to: wait until that run has ended, then switch again'))
            assert.deepEqual(snap(), before)
            let log = read(path.join(p.slotsRoot, '_switch.log'))
            assert.match(log, /目標帳號正由另一行程借用/)
            assert.doesNotMatch(log, /取得Claude Code之鎖: 成功/)
            end()
            assert.equal((await switchClaude('b@x.com', fx.opt)).already, false)
            assert.equal(fx.liveUuid(), 'uuid-b')
        })

        it('目標即使用中帳號而借用中者亦拒絕; 同一帳號之另一個槽位借用中者亦拒絕', async () => {
            lend('a')
            await assert.rejects(switchClaude('a@x.com', fx.opt), { code: 'ACCOUNT_BORROWED' })
            fx.putSlot('b')
            putTwin('b')
            await assert.rejects(switchClaude('b@x.com', fx.opt), { code: 'ACCOUNT_BORROWED' })
            assert.equal(fx.liveUuid(), 'uuid-a')
        })

        it('使用中帳號於借用期間切換到第三個帳號: 照常切換, 登記與所借之槽位不變', async () => {
            lend('b')
            let [b, recs] = [read(slotCred('b')), files()]
            assert.equal((await switchClaude('c@x.com', fx.opt)).already, false)
            assert.deepEqual([fx.liveUuid(), read(slotCred('b')), files()], ['uuid-c', b, recs])
        })

        it('使用中帳號之槽位借用中(借用之後才另行登入該帳號)而切往別處: 不寫回該槽位, 改備份使用中之憑證並警告', async () => {
            lend('b')
            fx.resetLive('b')
            fs.writeFileSync(p.credPath, cred('b9', { accountUuid: 'uuid-b' }))
            let b = read(slotCred('b'))
            let r = await switchClaude('c@x.com', fx.opt)
            assert.deepEqual([fx.liveUuid(), read(slotCred('b')), backups('credentials.json')], ['uuid-c', b, [cred('b9', { accountUuid: 'uuid-b' })]])
            assert.ok(r.warnings.some((w) => w.includes('credentials that another run is using')), JSON.stringify(r.warnings))
            assert.match(read(path.join(p.slotsRoot, '_switch.log')), /略過\(b@x\.com正由另一行程借用, 已備份使用中之憑證\)/)
        })

    })


    describe('captureClaude與keepClaude', () => {

        let stubExe = null
        let keep = () => keepWith({ p, getExe: () => stubExe.exe, funGetQuota: async () => ({ ok: false, email: '', windows: [] }), yieldMs: 0, exec: { listProcess: async () => [], snapMs: 50 } })
        let rowOf = (r, n) => r.accounts.find((a) => a.email === `${n}@x.com`)
        let settle = () => [p.credPath, p.globalConfigPath].forEach((fp) => {
            let t = new Date(Date.now() - 3600000)
            fs.utimesSync(fp, t, t)
        })
        beforeEach(() => {
            stubExe = createClaudeStub(fx.root)
        })

        it('captureClaude: 所屬槽位借用中者不覆寫而備份使用中之憑證(slotKept); 權杖相同者視為已存', async () => {
            lend('a')
            let a = read(slotCred('a'))
            assert.equal((await captureClaude(fx.opt)).slotKept, undefined)
            fs.writeFileSync(p.credPath, cred('a9', { accountUuid: 'uuid-a' }))
            let r = await captureClaude(fx.opt)
            assert.deepEqual([r.slotKept, read(slotCred('a')), backups('kept-live-credentials.json')], [true, a, [cred('a9', { accountUuid: 'uuid-a' })]])
            assert.ok(r.warnings.some((w) => w.includes('credentials that another run is using')), JSON.stringify(r.warnings))
        })

        it('keepClaude: 借用中而access token已到期者不換新, 為in-use; 釋放後照常換新', async () => {
            fx.putSlot('b', { expiresAt: Date.now() - 1000 })
            settle()
            let end = lend('b')
            let b = read(slotCred('b'))
            let row = rowOf(await keep(), 'b')
            assert.deepEqual([row.state, row.reason, read(slotCred('b')), stubExe.calls()], ['in-use', 'another run is using this account', b, []])
            end()
            assert.equal(rowOf(await keep(), 'b').state, 'renewed')
        })

        it('keepClaude: 同一帳號之另一個槽位借用中者亦不換新', async () => {
            fx.putSlot('b', { expiresAt: Date.now() - 1000 })
            putTwin('b')
            settle()
            let b = read(slotCred('b'))
            let rows = (await keep()).accounts.filter((a) => a.state === 'in-use')
            assert.deepEqual([rows.map((a) => a.reason), read(slotCred('b')), stubExe.calls()], [['another run is using this account', 'another run is using this account'], b, []])
        })

        it('keepClaude: 使用中帳號之槽位借用中者不覆寫', async () => {
            lend('a')
            fs.writeFileSync(p.credPath, cred('a9', { accountUuid: 'uuid-a' }))
            settle()
            let a = read(slotCred('a'))
            let r = await keep()
            assert.deepEqual([rowOf(r, 'a').state, read(slotCred('a')), backups('kept-live-credentials.json').length], ['current', a, 1])
            assert.ok(r.warnings.some((w) => w.includes('credentials that another run is using')), JSON.stringify(r.warnings))
        })

        it('keepClaude: 使用中之登入已被清空而其槽位借用中者, 說明須待該行程結束才可切換過去', async () => {
            lend('a')
            fs.writeFileSync(p.credPath, JSON.stringify({ claudeAiOauth: { accessToken: '', refreshToken: '', expiresAt: 0 } }))
            settle()
            let row = rowOf(await keep(), 'a')
            assert.deepEqual([row.state, row.reason, row.slot], ['relogin', 'the live login was cleared; the slot of this account holds a usable login that another run is using: switch to this account when that run has ended', { state: 'usable', reason: '', switchable: false }])
        })

    })


    describe('rotateClaude', () => {

        let rotate = (table) => rotateClaude({ ...fx.opt, funGetQuota: fx.quota(table) })

        it('借用中者不列為候選, 亦不查其額度; 只有它可換者不切換', async () => {
            lend('b')
            let r = await rotate({ a: [win(100)], b: [win(1)], c: [win(2)] })
            assert.deepEqual([r.action, r.to, r.candidates.map((c) => [c.email[0], c.state]), fx.calls], ['switched', 'c@x.com', [['b', 'borrowed'], ['c', 'ok']], ['a@x.com', 'c@x.com']])
            fx.resetLive('a')
            lend('c')
            r = await rotate({ a: [win(100)], b: [win(1)], c: [win(2)] })
            assert.deepEqual([r.to, r.candidates.map((c) => c.state), fx.liveUuid()], ['', ['borrowed', 'borrowed'], 'uuid-a'])
            assert.notEqual(r.action, 'switched')
        })

        it('同一帳號之另一個槽位借用中者亦不列為候選, 不查其額度', async () => {
            putTwin('b')
            let r = await rotateClaude({ ...fx.opt, emails: ['a@x.com', 'b@x.com', 'c@x.com'], funGetQuota: fx.quota({ a: [win(100)], b: [win(1)], c: [win(2)] }) })
            assert.deepEqual([r.to, r.candidates.map((c) => [c.email[0], c.state]), fx.calls], ['c@x.com', [['b', 'borrowed'], ['c', 'ok']], ['a@x.com', 'c@x.com']])
        })

        it('claudeRotate之輸出標示借用中者', async () => {
            lend('b')
            let out = []
            await runRotateCli([], { opt: { ...fx.opt, funGetQuota: fx.quota({ a: [win(100)], c: [win(2)] }) }, out: (s) => out.push(s), env: {} })
            assert.match(out.join('\n'), /已切換: a@x\.com\(100%\) -> c@x\.com \[b@x\.com:借用中\(略過\); c@x\.com:可用 2%\]/)
        })

        it('claudeRotate之輸出逐一寫明各候選之狀態: 借用中、已達門檻、登入已過期、額度未知', async () => {
            lend('b')
            fx.putSlot('d', { refreshTokenExpiresAt: Date.now() - 1 })
            fx.putSlot('e')
            let out = []
            let funGetQuota = fx.quota({ a: [win(100)], c: [win(100)], e: () => ({ ok: false, errorType: 'network' }) })
            await runRotateCli(['--emails', 'a@x.com,b@x.com,c@x.com,d@x.com,e@x.com'], { opt: { ...fx.opt, funGetQuota }, out: (s) => out.push(s), env: {} })
            assert.match(out.join('\n'), /\[b@x\.com:借用中\(略過\); c@x\.com:已達門檻 100% 至\S+; d@x\.com:登入已過期; e@x\.com:額度未知\]/)
        })

        it('切換被拒之後又釋放而再度借出者不一再重選: 該候選略過, 改選下一個', async () => {
            let end = null
            let n = 0
            let r = await rotate({
                a: (email) => {
                    end = end?.() ?? null
                    return { ok: true, email, windows: [win(100)] }
                },
                b: (email) => {
                    if (n++ > 3) {
                        throw new Error('asked too many times')
                    }
                    end = lend('b')
                    return { ok: true, email, windows: [win(1)] }
                },
                c: [win(2)],
            })
            assert.deepEqual([r.action, r.to, r.candidates.map((c) => [c.email[0], c.state]), n], ['switched', 'c@x.com', [['b', 'borrowed'], ['c', 'ok']], 1])
        })

        it('判斷之後才借出者: 切換被拒而改選下一個', async () => {
            let once = true
            let r = await rotate({
                a: [win(100)],
                b: (email) => {
                    if (once) {
                        once = false
                        lend('b')
                    }
                    return { ok: true, email, windows: [win(1)] }
                },
                c: [win(2)],
            })
            assert.deepEqual([r.action, r.to, r.candidates.map((c) => [c.email[0], c.state])], ['switched', 'c@x.com', [['b', 'borrowed'], ['c', 'ok']]])
        })

    })


    describe('登入與列表', () => {

        it('登入借用中之帳號: 不寫入其槽位, 該次登入留在暫存資料夾, 訊息寫明處置; 登入其他帳號者照常', async () => {
            lend('b')
            let b = read(slotCred('b'))
            let login = (n) => saveLogin({ slotsRoot: p.slotsRoot, credText: cred(`${n}9`, { accountUuid: `uuid-${n}` }), oauthAccount: profile(n), staging: 'STAGING' })
            await assert.rejects(login('b'), (err) => err.code === 'ACCOUNT_BORROWED' && err.staging === 'STAGING' && BUSY('b').test(err.message) && err.message.includes('kept in the staging folder'))
            assert.equal(read(slotCred('b')), b)
            assert.equal((await login('c')).email, 'c@x.com')
        })

        it('listClaude: 借用中之列帶borrowed而不可切換, 其餘各列沒有此鍵; 額度照查', async () => {
            let end = lend('b')
            let brief = (rows) => rows.map((r) => [r.email[0], r.switchable, r.borrowed])
            assert.deepEqual(brief(await listClaude(fx.opt)), [['a', false, undefined], ['b', false, true], ['c', true, undefined]])
            assert.deepEqual((await listClaude(fx.opt)).map((r) => Object.hasOwn(r, 'borrowed')), [false, true, false])
            let rows = await listClaude({ ...fx.opt, withQuota: true, funGetQuota: fx.quota({ a: [win(1)], b: [win(2)], c: [win(3)] }) })
            assert.deepEqual(rows.map((r) => r.quotaState), ['ok', 'ok', 'ok'])
            end()
            assert.deepEqual(brief(await listClaude(fx.opt)), [['a', false, undefined], ['b', true, undefined], ['c', true, undefined]])
        })

        it('claudeList之輸出標示借用中, 且不因此報為帳號不足', async () => {
            fs.rmSync(slotDir('c'), { recursive: true })
            let show = async () => {
                let out = []
                let errs = []
                let code = await runListCli([], { opt: fx.opt, out: (s) => out.push(s), err: (s) => errs.push(s) })
                return { code, text: [...out, ...errs].join('\n') }
            }
            let before = await show()
            lend('b')
            let r = await show()
            assert.match(r.text, /b@x\.com {2}\[不可切換\]\[借用中\]/)
            assert.match(r.text, /另一行程正借用此帳號執行 Claude Code, 該行程結束後才可切換過去/)
            assert.equal(r.code, before.code)
            assert.equal(r.text.split('\n').length, before.text.split('\n').length + 1)
        })

        it('命令列之文字: 借用中者不換新; 使用中之登入已失效而其槽位借用中者, 不建議切換過去', () => {
            let reason = 'another run is using this account'
            assert.equal(accountText({ email: 'a@x.com', active: false, state: 'in-use', reason }), '另一行程正借用此帳號執行 Claude Code, 不換新')
            assert.deepEqual([false, true].map((switchable) => signedOutText('a@x.com', { state: 'usable', switchable })), [
                '使用中之登入已失效: 請使用者於 Claude Code 執行 /login; 其槽位之登入仍可用, 而正由另一行程借用, 該行程結束後才可切換過去',
                '使用中之登入已失效: 請使用者於 Claude Code 執行 /login, 或執行 node claudeSwitch.mjs a@x.com 切換過去(槽位之登入仍可用)',
            ])
        })

        it('countUsable: 借用中而其餘條件皆合者計入, 已不可用者不計', () => {
            let lent = { active: false, switchable: false, borrowed: true }
            let rows = [lent, { ...lent, stale: true }, { ...lent, relogin: true }, { ...lent, unreadable: '.claude.json' }, { active: false, switchable: false }]
            assert.deepEqual(rows.map((r) => countUsable([r])), [1, 0, 0, 0, 0])
        })

    })

})
