import './tools/testHome.mjs'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawn } from 'child_process'
import { fileURLToPath } from 'url'
import assert from 'assert/strict'
import WManageAi from '../src/WManageAi.mjs'
import { getClaudePaths } from '../src/claudePaths.mjs'
import { registerWatch, unregisterWatch } from '../src/claudeWatch.mjs'
import { writeMarker } from '../src/claudeOwner.mjs'
import { createFixture, cred, profile, win } from './tools/claudeFixture.mjs'
import { createStubs, sysErr } from './tools/faultFixture.mjs'


//openClaudeIdle、restoreClaudeSession: 不切換使用中帳號而借另一個帳號供單次行程使用(R21); 借用期間其他函數之保護在unit-claudeBorrow
//全程用假憑證、假家目錄與額度替身, 不執行claude


let { openClaudeIdle, restoreClaudeSession, switchClaude } = WManageAi

let ID = '11111111-2222-4333-8444-555555555555'
let ID2 = '11111111-2222-4333-8444-666666666666'
let GONE = { ok: false }
let fx = null
let p = null
let { stub, restore } = createStubs()

let slotDir = (n) => path.join(p.slotsRoot, `${n}@x.com`)
let borrowFiles = () => (fs.existsSync(path.join(p.slotsRoot, '_borrow')) ? fs.readdirSync(path.join(p.slotsRoot, '_borrow')).sort() : [])
let put = (fp, text) => {
    fs.mkdirSync(path.dirname(fp), { recursive: true })
    fs.writeFileSync(fp, text)
}
let read = (fp) => fs.readFileSync(fp, 'utf8')

//open, 借用; table為各帳號之已用百分比(數字)、視窗陣列或函數(見createFixture之quota), 不在表內者查詢失敗
let open = (table, o = {}) => {
    let t = Object.fromEntries(Object.entries(table).map(([k, v]) => [k, Number.isFinite(v) ? [win(v)] : v]))
    let fun = fx.quota(t)
    return openClaudeIdle({ ...fx.opt, switchLog: false, funGetQuota: async (email, x) => (t[email[0]] === undefined ? (fx.calls.push(email), { ok: false, errorType: 'network' }) : fun(email, x)), ...o })
}


describe('openClaudeIdle: 借另一個帳號供單次行程使用(R21)', function() {

    beforeEach(() => {
        fx = createFixture('idle')
        p = getClaudePaths(fx.opt)
        fx.putLive('a')
        for (let n of ['a', 'b', 'c']) {
            fx.putSlot(n)
        }
    })
    afterEach(() => {
        restore()
        fx.cleanup()
    })


    describe('借到者之結果', () => {

        it('回傳帳號名稱、已用百分比、環境變數、引數與close; 使用中之兩份檔與各槽位之憑證不變', async () => {
            let fps = [p.credPath, p.globalConfigPath, ...['a', 'b', 'c'].map((n) => path.join(slotDir(n), '.credentials.json'))]
            let before = fps.map(read)
            let r = await open({ a: 10, b: 30, c: 20 })
            assert.deepEqual(Object.keys(r).sort(), ['args', 'close', 'email', 'env', 'ok', 'used'])
            assert.equal(r.ok, true)
            assert.equal(r.email, 'b@x.com')
            assert.equal(r.used, 30)
            assert.equal(typeof r.close, 'function')
            assert.deepEqual(fps.map(read), before)
        })

        it('env: 繼承之CLAUDE與ANTHROPIC開頭者(不分大小寫)一律移除, CLAUDE_CODE_GIT_BASH_PATH除外; 其餘只列所給之三項', async () => {
            let extra = { CLAUDE_CODE_OAUTH_TOKEN: 'x1', ANTHROPIC_API_KEY: 'x2', Anthropic_Base_Url: 'x3', CLAUDECODE: '1', CLAUDE_CODE_GIT_BASH_PATH: 'C:/x/bash.exe', MY_CLAUDE: 'keep' }
            let olds = Object.fromEntries(Object.keys(extra).map((k) => [k, process.env[k]]))
            Object.assign(process.env, extra)
            try {
                let r = await open({ a: 10, b: 30, c: 20 })
                let { CLAUDE_CONFIG_DIR, CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD, CLAUDE_CODE_DISABLE_AUTO_MEMORY, ...drops } = r.env
                assert.equal(CLAUDE_CONFIG_DIR, slotDir('b'))
                assert.equal(CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD, '1')
                assert.equal(CLAUDE_CODE_DISABLE_AUTO_MEMORY, '1')
                assert.deepEqual(Object.values(drops).filter((v) => v !== undefined), [])
                for (let k of ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'Anthropic_Base_Url', 'CLAUDECODE']) {
                    assert.ok(Object.hasOwn(drops, k), k)
                }
                assert.equal(Object.hasOwn(r.env, 'CLAUDE_CODE_GIT_BASH_PATH'), false)
                assert.equal(Object.hasOwn(r.env, 'MY_CLAUDE'), false)
            }
            finally {
                for (let [k, v] of Object.entries(olds)) {
                    if (v === undefined) {
                        delete process.env[k]
                    }
                    else {
                        process.env[k] = v
                    }
                }
            }
        })

        it('args: 設定檔與家目錄; 設定檔只含hooks, 依序為全域設定檔與所給者, 同一事件相接', async () => {
            put(path.join(p.configDir, 'settings.json'), JSON.stringify({ model: 'x', env: { A: '1' }, hooks: { Stop: [{ n: 1 }], PreToolUse: [{ n: 2 }] } }))
            let settings = [{ hooks: { Stop: [{ n: 3 }] }, permissions: {} }, {}, { hooks: { Stop: [{ n: 4 }], PostToolUse: [{ n: 5 }] } }]
            let t = open({ a: 10, b: 30, c: 20 }, { settings })
            settings[0].hooks.Stop.push({ n: 99 }) //呼叫之後改動者不影響
            let r = await t
            assert.deepEqual([r.args[0], ...r.args.slice(2)], ['--settings', '--add-dir', os.homedir()])
            assert.ok(path.isAbsolute(r.args[1]))
            assert.deepEqual(JSON.parse(read(r.args[1])), { hooks: { Stop: [{ n: 1 }, { n: 3 }, { n: 4 }], PreToolUse: [{ n: 2 }], PostToolUse: [{ n: 5 }] } })
        })

        it('沒有全域設定檔, 或其沒有hooks者, 設定檔之hooks為空物件', async () => {
            let r = await open({ a: 10, b: 30, c: 20 })
            assert.deepEqual(JSON.parse(read(r.args[1])), { hooks: {} })
            await r.close()
            put(path.join(p.configDir, 'settings.json'), '{"model":"x"}')
            r = await open({ a: 10, b: 30, c: 20 })
            assert.deepEqual(JSON.parse(read(r.args[1])), { hooks: {} })
        })

        it('登記檔只有行程代號、起始時刻與槽位名; 登記檔與設定檔不含權杖', async () => {
            await open({ a: 10, b: 30, c: 20 })
            let names = borrowFiles()
            assert.equal(names.length, 2)
            let rec = JSON.parse(read(path.join(p.slotsRoot, '_borrow', names.find((n) => !n.includes('settings')))))
            assert.deepEqual(Object.keys(rec).sort(), ['pid', 'slot', 'startMs'])
            assert.equal(rec.pid, process.pid)
            assert.equal(rec.slot, 'b@x.com')
            assert.ok(Math.abs(rec.startMs - (Date.now() - process.uptime() * 1000)) < 1000)
            for (let n of names) {
                assert.doesNotMatch(read(path.join(p.slotsRoot, '_borrow', n)), /fake-(?:at|rt)/)
            }
        })

    })


    describe('挑選', () => {

        it('取已用最多者; 單一模型之視窗不計, 多個視窗取最高者', async () => {
            let r = await open({ a: [win(10), win(99, { scope: 'Fable' })], b: [win(30), win(98, { scope: 'Fable' })], c: [win(5), win(31)] })
            assert.deepEqual([r.email, r.used], ['c@x.com', 31])
        })

        it('未給maxRuns者上限為剩餘百分比進位: 剩0.5%為1, 滿者改借次多者, 皆滿為busy', async () => {
            let t = { a: 10, b: 99.5, c: 98.2 }
            let got = []
            for (let i = 0; i < 4; i++) {
                let r = await open(t)
                got.push(r.ok ? r.email[0] : r.reason)
            }
            assert.deepEqual(got, ['b', 'c', 'c', 'busy'])
        })

        it('maxRuns: 給了者以其為準; 釋放一筆後可再借', async () => {
            let t = { a: 10, b: 99.5, c: 100 }
            let r1 = await open(t, { maxRuns: 2 })
            let r2 = await open(t, { maxRuns: 2 })
            assert.deepEqual([r1.ok, r2.ok, await open(t, { maxRuns: 2 })], [true, true, { ok: false, reason: 'busy' }])
            await r1.close()
            assert.equal((await open(t, { maxRuns: 2 })).ok, true)
        })

        it('選項為null或未給者取預設, 數字字串轉為數值', async () => {
            assert.equal((await open({ a: 89, b: 0 }, { minUsed: null, maxActiveUsed: null, maxRuns: null, settings: null })).ok, true)
            assert.deepEqual(await open({ a: 50, b: 0 }, { maxActiveUsed: '50' }), { ok: false, reason: 'active-high' })
        })

        it('使用中帳號先查, 不借者不查其餘; access token已到期之槽位不查', async () => {
            await open({ a: 95, b: 30, c: 20 })
            assert.deepEqual(fx.calls, ['a@x.com'])
            fx.calls.length = 0
            fx.putSlot('b', { expiresAt: Date.now() + 30000 })
            let r = await open({ a: 10, b: 30, c: 20 })
            assert.deepEqual([r.email, fx.calls], ['c@x.com', ['a@x.com', 'c@x.com']])
        })

        it('須重新登入, 可能過期, 讀不到, 或他設定資料夾正在使用之帳號不借', async () => {
            fx.putSlot('b', { refreshTokenExpiresAt: Date.now() - 1 })
            fs.writeFileSync(path.join(slotDir('c'), 'meta.json'), JSON.stringify({ stale: true, staleAt: new Date().toISOString() }))
            assert.deepEqual(await open({ a: 10, b: 30, c: 20 }), { ok: false, reason: 'none' })
            fx.putSlot('b')
            fs.writeFileSync(path.join(slotDir('b'), '.credentials.json'), 'x')
            assert.deepEqual(await open({ a: 10, b: 30, c: 20 }), { ok: false, reason: 'none' })
            fx.putSlot('b')
            let other = path.join(fx.root, 'cfg2', '.credentials.json')
            put(other, cred('b'))
            fs.writeFileSync(path.join(p.slotsRoot, '_active.json'), JSON.stringify({ [other]: { email: 'b@x.com', accountUuid: 'uuid-b', at: new Date().toISOString() } }))
            let r = await open({ a: 10, b: 30, c: 20 })
            assert.deepEqual(r, { ok: false, reason: 'none' })
        })

        it('同一帳號有數個槽位者算一個帳號, 取其中可用者', async () => {
            fs.rmSync(slotDir('c'), { recursive: true })
            fx.putSlot('b', { refreshTokenExpiresAt: Date.now() - 1 })
            fx.putSlot('d', { accountUuid: 'uuid-b' })
            put(path.join(slotDir('d'), '.claude.json'), JSON.stringify({ oauthAccount: profile('b') }))
            let r = await open({ a: 10, b: 30 })
            assert.deepEqual([r.ok, r.email, r.env.CLAUDE_CONFIG_DIR], [true, 'd@x.com', slotDir('d')])
        })

        it('前次換新中斷而留下者先復原, 該帳號照樣可借', async () => {
            fs.rmSync(slotDir('c'), { recursive: true })
            put(path.join(p.slotsRoot, '_renewing-b@x.com.json'), JSON.stringify({ slot: 'b@x.com', oauthAccount: profile('b'), names: ['.claude.json', '.credentials.json'], at: '' }))
            fs.rmSync(path.join(slotDir('b'), '.claude.json'))
            let r = await open({ a: 10, b: 30 })
            assert.deepEqual([r.ok, r.email, JSON.parse(read(path.join(slotDir('b'), '.claude.json')))], [true, 'b@x.com', { oauthAccount: profile('b') }])
        })

        it('使用中帳號已於他處切換(未經本套件)者: 剛被切離之帳號不借, 其槽位之登入可能已作廢', async () => {
            await switchClaude('b@x.com', { ...fx.opt, switchLog: false })
            fx.putLive('a')
            let r = await open({ a: 10, b: 30, c: 20 })
            assert.deepEqual([r.ok, r.email], [true, 'c@x.com'])
        })

        it('登記之前槽位鎖已失去者不登記', async () => {
            let lock = path.join(p.slotsRoot, '_slots.lock')
            let real = stub(fs, 'readdirSync', (dir, ...a) => {
                if (path.basename(String(dir)) === '_borrow') {
                    fs.rmSync(lock, { recursive: true, force: true })
                }
                return real(dir, ...a)
            })
            await assert.rejects(open({ a: 10, b: 30 }), { code: 'LOCK_LOST' })
            restore()
            assert.deepEqual(borrowFiles(), [])
        })

        it('借用時清除先前刪不掉而留下之設定檔, 存活之登記不動', async () => {
            let one = await open({ a: 10, b: 30 })
            let kept = borrowFiles()
            put(path.join(p.slotsRoot, '_borrow', `${ID}.settings.json`), '{}')
            let two = await open({ a: 10, b: 30 })
            assert.deepEqual([one.ok, two.ok, borrowFiles().length, borrowFiles().includes(`${ID}.settings.json`)], [true, true, 4, false])
            assert.deepEqual(kept.filter((n) => !borrowFiles().includes(n)), [])
        })

        it('查額度期間使用中帳號切換到所選者: 重新挑選, 不借使用中者', async () => {
            let first = true
            let r = await open({
                a: 10,
                c: 20,
                b: async (email) => {
                    if (first) {
                        first = false
                        await switchClaude('b@x.com', { ...fx.opt, switchLog: false })
                    }
                    return { ok: true, email, windows: [win(30)] }
                },
            })
            assert.deepEqual([r.ok, r.email], [true, 'c@x.com'])
        })

        it('查額度期間所選者成為不可借者改借次多者; 使用中帳號一再改變者回active-unknown', async () => {
            let r = await open({
                a: 10,
                b: 30,
                c: (email) => {
                    fs.rmSync(slotDir('b'), { recursive: true })
                    return { ok: true, email, windows: [win(20)] }
                },
            })
            assert.deepEqual([r.ok, r.email], [true, 'c@x.com'])
            await r.close()

            fx.putSlot('b')
            let n = 0
            let move = async (email) => {
                n++
                let to = fx.liveUuid() === 'uuid-a' ? 'b' : 'a'
                await switchClaude(`${to}@x.com`, { ...fx.opt, switchLog: false })
                return { ok: true, email, windows: [win(20)] }
            }
            assert.deepEqual(await open({ a: 10, b: 10, c: move }), { ok: false, reason: 'active-unknown' })
            assert.equal(n, 3)
            assert.deepEqual(borrowFiles(), [])
        })

    })


    describe('沒借到之原因', () => {

        let watching = () => {
            let id = registerWatch(p, { mode: 'forever', threshold: 99.5, intervalMs: 60000, log: '' })
            return () => unregisterWatch(p, id)
        }
        let cases = [
            ['watching', '有自動切換之監看者', () => watching(), { a: 10, b: 30 }, {}],
            ['switch-incomplete', '前一次切換未完成', () => writeMarker(p, JSON.stringify({ from: 'a@x.com', to: 'b@x.com', at: new Date().toISOString(), record: '', wrote: false })), { a: 10, b: 30 }, {}],
            ['active-unknown', '使用中帳號之額度查詢失敗', () => {}, { b: 30 }, {}],
            ['active-unknown', '使用中帳號之額度沒有全帳號之視窗', () => {}, { a: [win(1, { scope: 'Fable' })], b: 30 }, {}],
            ['active-unknown', '未登入', () => fs.rmSync(p.credPath), { a: 10, b: 30 }, {}],
            ['active-high', '使用中帳號恰達預設之90', () => {}, { a: 90, b: 30 }, {}],
            ['active-high', '使用中帳號達所給之maxActiveUsed', () => {}, { a: 40, b: 30 }, { maxActiveUsed: 40 }],
            ['none', '沒有其他帳號', () => ['b', 'c'].forEach((n) => fs.rmSync(slotDir(n), { recursive: true })), { a: 10 }, {}],
            ['empty', '其他帳號皆已用盡', () => {}, { a: 10, b: 100, c: 101 }, {}],
            ['idle-unknown', '其他帳號皆查不到額度', () => {}, { a: 10 }, {}],
            ['idle-unknown', '其他帳號一個用盡, 其餘查不到', () => {}, { a: 10, b: 100 }, {}],
            ['not-near', '其他帳號皆未達minUsed', () => {}, { a: 10, b: 94.9, c: 100 }, { minUsed: 95 }],
            ['not-near', '查得到者未達minUsed, 其餘查不到', () => {}, { a: 10, b: 94.9 }, { minUsed: 95 }],
        ]
        for (let [reason, when, arrange, table, o] of cases) {
            it(`${reason}: ${when}; 不留登記`, async () => {
                let undo = arrange()
                assert.deepEqual(await open(table, o), { ...GONE, reason })
                assert.deepEqual(borrowFiles(), [])
                if (typeof undo === 'function') {
                    undo()
                }
            })
        }

        it('查額度期間起了監看者: 取得槽位鎖後重判, 不借', async () => {
            let undo = null
            let b = (email) => {
                undo = undo ?? watching()
                return { ok: true, email, windows: [win(30)] }
            }
            assert.deepEqual(await open({ a: 10, b }), { ok: false, reason: 'watching' })
            assert.deepEqual(borrowFiles(), [])
            undo()
        })

        it('界線: 使用中89.9%且另一帳號恰為minUsed者借出', async () => {
            let r = await open({ a: 89.9, b: 95 }, { minUsed: 95 })
            assert.deepEqual([r.ok, r.email, r.used], [true, 'b@x.com', 95])
        })

    })


    describe('無效者reject, 不借亦不留登記', () => {

        let loop = { Stop: [] }
        loop.Stop.push(loop)
        let bads = [
            ...[-1, 101, NaN, 'x', true].flatMap((v) => [[{ minUsed: v }, /^invalid opt\.minUsed: must be a number from 0 to 100$/], [{ maxActiveUsed: v }, /^invalid opt\.maxActiveUsed: must be a number from 0 to 100$/]]),
            ...[0, -1, 1.5, 'x', Infinity].map((v) => [{ maxRuns: v }, /^invalid opt\.maxRuns: must be a positive integer$/]),
            ...[{}, 'x', 1].map((v) => [{ settings: v }, /^invalid opt\.settings: must be an array of settings objects$/]),
            ...[1, null, [], 'x'].map((v) => [{ settings: [{}, v] }, /^invalid opt\.settings\[1\]: must be an object$/]),
            ...['x', 1, [], { Stop: {} }, { Stop: 'x' }, { Stop: null }, () => {}, loop].map((v) => [{ settings: [{ hooks: v }] }, /^invalid opt\.settings\[0\]: hooks must be an object of arrays$/]),
            [{ funGetQuota: 1 }, /^invalid opt\.funGetQuota: must be a function$/],
            [{ configDir: '' }, /^invalid opt\.configDir/],
            [{ slotsRoot: 1 }, /^invalid opt\.slotsRoot/],
        ]
        it(`無效之選項(${bads.length}格)`, async () => {
            for (let [o, message] of bads) {
                await assert.rejects(open({ a: 10, b: 30 }, o), { message }, Object.keys(o)[0])
            }
            assert.deepEqual([borrowFiles(), fx.calls], [[], []])
        })

        for (let [label, text, message] of [
            ['不是JSON', '{', 'can not parse settings.json'],
            ['不是物件', '[]', 'invalid settings.json: must be an object'],
            ['hooks不合格式', '{"hooks":{"Stop":{}}}', 'invalid settings.json: hooks must be an object of arrays'],
        ]) {
            it(`全域設定檔${label}者不悄悄略過其中之hooks`, async () => {
                put(path.join(p.configDir, 'settings.json'), text)
                await assert.rejects(open({ a: 10, b: 30 }), { message })
                assert.deepEqual(borrowFiles(), [])
            })
        }

        it('設定檔寫不進去者撤回登記', async () => {
            let real = stub(fs, 'renameSync', (a, b) => {
                if (String(b).endsWith('.settings.json')) {
                    throw sysErr('ENOSPC')
                }
                return real(a, b)
            })
            await assert.rejects(open({ a: 10, b: 30 }), (err) => err.code === 'ENOSPC' && !err.message.includes(p.slotsRoot))
            restore()
            assert.deepEqual(borrowFiles(), [])
        })

    })


    describe('close', () => {

        let jsonl = (n, id = ID) => path.join(slotDir(n), 'projects', 'C--work', `${id}.jsonl`)
        let home = (id = ID) => path.join(p.configDir, 'projects', 'C--work', `${id}.jsonl`)

        it('給sessionId: 該對話移回使用中之設定資料夾, 其他對話不動; 刪除設定檔並釋放登記', async () => {
            let r = await open({ a: 10, b: 30 })
            put(jsonl('b'), 'line1\n')
            put(path.join(slotDir('b'), 'projects', 'C--work', ID, 'subagents', 'x.jsonl'), 'sub')
            put(jsonl('b', ID2), 'other')
            put(jsonl('c'), 'in c') //只看所借之槽位
            assert.deepEqual(await r.close({ sessionId: ID }), { moved: 2, left: 0 })
            assert.equal(read(home()), 'line1\n')
            assert.equal(read(path.join(p.configDir, 'projects', 'C--work', ID, 'subagents', 'x.jsonl')), 'sub')
            assert.deepEqual(fs.readdirSync(path.dirname(jsonl('b'))), [`${ID2}.jsonl`])
            assert.equal(read(jsonl('c')), 'in c')
            assert.deepEqual([fs.existsSync(r.args[1]), borrowFiles()], [false, []])
        })

        it('先移回後釋放: 移回期間仍為借用中', async () => {
            let r = await open({ a: 10, b: 30 })
            put(jsonl('b'), 'x')
            let seen = -1
            let real = stub(fs, 'utimesSync', (fp, ...a) => {
                if (path.resolve(String(fp)) === home()) {
                    seen = borrowFiles().length
                }
                return real(fp, ...a)
            })
            assert.deepEqual(await r.close({ sessionId: ID }), { moved: 1, left: 0 })
            restore()
            assert.deepEqual([seen, borrowFiles()], [2, []])
        })

        it('不給(含undefined、null)者只釋放, 紀錄不動; 重複與同時呼叫無作用', async () => {
            for (let args of [[], [undefined], [{}], [{ sessionId: null }]]) {
                let r = await open({ a: 10, b: 30 })
                put(jsonl('b'), 'x')
                assert.deepEqual(await r.close(...args), { moved: 0, left: 0 })
                assert.deepEqual(borrowFiles(), [])
                assert.deepEqual(await r.close({ sessionId: ID }), { moved: 0, left: 0 })
                assert.equal(read(jsonl('b')), 'x')
            }
            let r = await open({ a: 10, b: 30 })
            assert.deepEqual(await Promise.all([r.close({ sessionId: ID }), r.close({ sessionId: ID })]), [{ moved: 1, left: 0 }, { moved: 0, left: 0 }])
        })

        it('sessionId不是uuid者仍釋放而後reject, 不以其組成路徑', async () => {
            for (let sessionId of ['', 'x', '..', `${ID}x`, `../${ID}`, 1, {}, [ID]]) {
                let r = await open({ a: 10, b: 30 })
                await assert.rejects(r.close({ sessionId }), { message: 'invalid opt.sessionId: must be a uuid' })
                assert.deepEqual(borrowFiles(), [])
            }
        })

        it('登記刪不掉者(含錯誤沒有代碼者)reject, 訊息不帶路徑; 可再呼叫', async () => {
            let r = await open({ a: 10, b: 30 })
            let err = sysErr('EPERM')
            let real = stub(fs, 'unlinkSync', (fp, ...a) => {
                if (path.dirname(String(fp)).endsWith('_borrow')) {
                    throw err
                }
                return real(fp, ...a)
            })
            stub(fs, 'rmSync', () => {
                throw err
            })
            await assert.rejects(r.close(), { message: 'the borrow record could not be removed (code EPERM), please close again' })
            err = new Error('no code')
            await assert.rejects(r.close(), { message: /^the borrow record could not be removed \(code \w+\), please close again$/ })
            restore()
            assert.deepEqual(await r.close(), { moved: 0, left: 0 })
            assert.deepEqual(borrowFiles(), [])
        })

    })


    describe('多行程(以事件閘門同時起跑)', function() {
        this.timeout(120000)

        let childFp = fileURLToPath(new URL('./tools/idle-child.mjs', import.meta.url))
        let kids = []

        //start, 起一個子行程, 備妥後resolve為{ result: Promise, kill, ended }
        let start = (act, gate, exit) => new Promise((resolve, reject) => {
            let cp = spawn(process.execPath, [childFp], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, WMA_ROOT: fx.root, WMA_GATE: gate, WMA_EXIT: exit, WMA_ACT: act } })
            let text = ''
            let done = null
            let result = new Promise((resolve) => {
                done = resolve
            })
            let ended = new Promise((resolve) => cp.on('close', resolve))
            cp.stdout.on('data', (d) => {
                text += d
                if (text.includes('READY')) {
                    resolve({ result, ended, pid: cp.pid, kill: () => cp.kill('SIGKILL') })
                }
                let m = /RESULT (.+)\n/.exec(text)
                if (m) {
                    done(JSON.parse(m[1]))
                }
            })
            ended.then(() => {
                reject(new Error('the child ended before READY'))
                done({ ok: false, reason: 'ENDED' })
            })
            kids.push(ended)
        })

        afterEach(async () => {
            fs.writeFileSync(path.join(fx.root, 'exit'), '')
            await Promise.all(kids)
            kids = []
        })

        let race = async (acts) => {
            let gate = path.join(fx.root, 'gate')
            let list = await Promise.all(acts.map((act) => start(act, gate, path.join(fx.root, 'exit'))))
            fs.writeFileSync(gate, '')
            return { list, results: await Promise.all(list.map((k) => k.result)) }
        }

        it('兩行程同時借同一帳號而上限為1: 恰一個借到, 另一個為busy', async () => {
            fs.rmSync(slotDir('c'), { recursive: true })
            let { results } = await race(['open', 'open'])
            assert.deepEqual(results.map((r) => r.reason).sort(), ['', 'busy'])
            assert.equal(borrowFiles().length, 2)
        })

        it('借用與切換到該帳號同時發生: 只有一方成功', async () => {
            fs.rmSync(slotDir('c'), { recursive: true })
            let { results: [o, s] } = await race(['open', 'switch'])
            assert.deepEqual([o.ok, s.ok].sort(), [false, true], JSON.stringify([o, s]))
            if (o.ok) {
                assert.deepEqual([s.reason, fx.liveUuid()], ['ACCOUNT_BORROWED', 'uuid-a'])
            }
            else {
                assert.deepEqual([fx.liveUuid(), borrowFiles()], ['uuid-b', []])
            }
        })

        it('持有者被強制結束: 登記自動失效而可再借, 設定檔隨之刪除, 其對話以restoreClaudeSession移回', async () => {
            fs.rmSync(slotDir('c'), { recursive: true })
            let { list: [kid], results: [r] } = await race(['open'])
            assert.equal(r.ok, true)
            put(path.join(r.dir, 'projects', 'C--work', `${ID}.jsonl`), 'half')
            assert.deepEqual(await open({ a: 10, b: 96 }, { maxRuns: 1 }), { ok: false, reason: 'busy' })
            let olds = borrowFiles()
            kid.kill()
            await kid.ended
            let again = await open({ a: 10, b: 96 }, { maxRuns: 1 })
            assert.equal(again.ok, true)
            assert.deepEqual(borrowFiles().filter((n) => olds.includes(n)), [])
            await again.close()
            assert.deepEqual(await restoreClaudeSession(ID, fx.opt), { moved: 1, left: 0 })
            assert.equal(read(path.join(p.configDir, 'projects', 'C--work', `${ID}.jsonl`)), 'half')
        })

    })

})


describe('restoreClaudeSession: 把對話紀錄移回使用中之設定資料夾(R21)', function() {

    let src = (n, ...rest) => path.join(slotDir(n), 'projects', 'P', ...rest)
    let dst = (...rest) => path.join(p.configDir, 'projects', 'P', ...rest)

    beforeEach(() => {
        fx = createFixture('restore')
        p = getClaudePaths(fx.opt)
        fx.putLive('a')
        fx.putSlot('a')
        fx.putSlot('b')
    })
    afterEach(() => {
        restore()
        fx.cleanup()
    })

    it('於任一槽位找到者移回, 修改時間不變; 沒找到(含槽位根不存在)回{ moved: 0, left: 0 }', async () => {
        assert.deepEqual(await restoreClaudeSession(ID, fx.opt), { moved: 0, left: 0 })
        put(src('b', `${ID}.jsonl`), 'x')
        put(src('b', ID, 'a', 'b.txt'), 'y')
        let at = new Date(Date.now() - 86400000)
        fs.utimesSync(src('b', `${ID}.jsonl`), at, at)
        assert.deepEqual(await restoreClaudeSession(ID.toUpperCase(), fx.opt), { moved: 2, left: 0 })
        assert.deepEqual([read(dst(`${ID}.jsonl`)), read(dst(ID, 'a', 'b.txt'))], ['x', 'y'])
        assert.ok(Math.abs(fs.statSync(dst(`${ID}.jsonl`)).mtimeMs - at.getTime()) < 2000)
        assert.deepEqual(fs.readdirSync(src('b')), [])
        assert.deepEqual(await restoreClaudeSession(ID, { ...fx.opt, slotsRoot: path.join(fx.root, 'none') }), { moved: 0, left: 0 })
    })

    it('sessionId不是uuid者拒絕; 選項無效者拒絕', async () => {
        for (let id of [undefined, null, '', '*', '..', `${ID}.jsonl`, `${ID}\n`, ` ${ID}`, 1, [ID], { toString: () => ID }]) {
            await assert.rejects(restoreClaudeSession(id, fx.opt), { message: 'invalid sessionId: must be a uuid' })
        }
        await assert.rejects(restoreClaudeSession(ID, { slotsRoot: '' }), /invalid opt\.slotsRoot/)
    })

    it('目標已有同名檔: 內容相同者只刪除來源, 內容不同者兩邊皆留', async () => {
        put(src('b', `${ID}.jsonl`), 'same')
        put(dst(`${ID}.jsonl`), 'same')
        put(src('b', ID, '1.txt'), 'slot')
        put(dst(ID, '1.txt'), 'home')
        put(src('b', ID, '2.txt'), 'new')
        assert.deepEqual(await restoreClaudeSession(ID, fx.opt), { moved: 2, left: 1 })
        assert.deepEqual([read(src('b', ID, '1.txt')), read(dst(ID, '1.txt')), read(dst(ID, '2.txt'))], ['slot', 'home', 'new'])
        assert.deepEqual([fs.existsSync(src('b', `${ID}.jsonl`)), fs.readdirSync(src('b', ID))], [false, ['1.txt']])
    })

    it('目標處為資料夾而來源為檔案, 或相反者, 皆不動', async () => {
        put(src('b', `${ID}.jsonl`), 'x')
        put(dst(`${ID}.jsonl`, 'in.txt'), 'dir')
        put(src('b', ID, 'deep', '1.txt'), 'y')
        put(dst(ID, 'deep'), 'file')
        assert.deepEqual(await restoreClaudeSession(ID, fx.opt), { moved: 0, left: 2 })
        assert.deepEqual([read(src('b', `${ID}.jsonl`)), read(src('b', ID, 'deep', '1.txt')), read(dst(ID, 'deep'))], ['x', 'y', 'file'])
    })

    it('目錄連結不跟進亦不刪: 對話夾內之連結, 對話夾本身為連結, 專案夾為連結', async () => {
        let outer = path.join(fx.root, 'outer')
        put(path.join(outer, 'keep.txt'), 'keep')
        put(path.join(outer, `${ID}.jsonl`), 'outer')
        put(src('b', ID, '1.txt'), 'y')
        fs.symlinkSync(outer, src('b', ID, 'link'), 'junction')
        fs.symlinkSync(outer, path.join(slotDir('b'), 'projects', 'Q'), 'junction')
        assert.deepEqual(await restoreClaudeSession(ID, fx.opt), { moved: 1, left: 1 })
        assert.deepEqual([fs.readdirSync(outer).sort(), fs.readdirSync(src('b', ID)), fs.existsSync(dst(ID, 'link'))], [[`${ID}.jsonl`, 'keep.txt'], ['link'], false])

        fs.rmdirSync(src('b', ID, 'link'))
        fs.rmdirSync(src('b', ID))
        fs.symlinkSync(outer, src('b', ID), 'junction')
        assert.deepEqual(await restoreClaudeSession(ID, fx.opt), { moved: 0, left: 1 })
        assert.deepEqual([fs.readdirSync(outer).sort(), fs.lstatSync(src('b', ID)).isSymbolicLink()], [[`${ID}.jsonl`, 'keep.txt'], true])
    })

    it('槽位之projects本身為連結者不跟進', async () => {
        let outer = path.join(fx.root, 'outer')
        put(path.join(outer, 'P', `${ID}.jsonl`), 'outer')
        fs.symlinkSync(outer, path.join(slotDir('b'), 'projects'), 'junction')
        assert.deepEqual(await restoreClaudeSession(ID, fx.opt), { moved: 0, left: 0 })
        assert.deepEqual([read(path.join(outer, 'P', `${ID}.jsonl`)), fs.existsSync(dst(`${ID}.jsonl`))], ['outer', false])
    })

    it('目標即來源本身(設定資料夾之projects為指向槽位之連結)者不刪', async () => {
        put(src('b', `${ID}.jsonl`), 'x')
        fs.symlinkSync(path.join(slotDir('b'), 'projects'), path.join(p.configDir, 'projects'), 'junction')
        assert.deepEqual(await restoreClaudeSession(ID, fx.opt), { moved: 0, left: 1 })
        assert.equal(read(src('b', `${ID}.jsonl`)), 'x')
    })

    it('複製期間來源又有寫入者不刪來源; 寫不進去者亦留著', async () => {
        put(src('b', `${ID}.jsonl`), 'x')
        let real = stub(fs, 'utimesSync', (fp, ...a) => {
            fs.appendFileSync(src('b', `${ID}.jsonl`), 'more')
            return real(fp, ...a)
        })
        assert.deepEqual(await restoreClaudeSession(ID, fx.opt), { moved: 0, left: 1 })
        restore()
        assert.deepEqual([read(src('b', `${ID}.jsonl`)), read(dst(`${ID}.jsonl`))], ['xmore', 'x'])

        put(src('b', `${ID2}.jsonl`), 'z')
        let rename = stub(fs, 'renameSync', (a, b) => {
            if (String(b).endsWith(`${ID2}.jsonl`)) {
                throw sysErr('ENOSPC')
            }
            return rename(a, b)
        })
        assert.deepEqual(await restoreClaudeSession(ID2, fx.opt), { moved: 0, left: 1 })
        restore()
        assert.deepEqual([read(src('b', `${ID2}.jsonl`)), fs.existsSync(dst(`${ID2}.jsonl`))], ['z', false])
    })

    it('列不出之資料夾計入left, 其餘照移', async () => {
        put(src('a', `${ID}.jsonl`), 'x')
        put(src('b', `${ID}.jsonl`), 'y')
        put(src('b', ID, '1.txt'), 'z')
        for (let [bad, want] of [[path.join(slotDir('a'), 'projects'), { moved: 2, left: 1 }], [src('a'), { moved: 0, left: 1 }]]) {
            let real = stub(fs, 'readdirSync', (d, ...a) => {
                if (path.resolve(String(d)) === path.resolve(bad)) {
                    throw sysErr('EACCES')
                }
                return real(d, ...a)
            })
            assert.deepEqual(await restoreClaudeSession(ID, fx.opt), want)
            restore()
        }
        put(src('b', ID, '2.txt'), 'w')
        let real = stub(fs, 'readdirSync', (d, ...a) => {
            if (path.resolve(String(d)) === path.resolve(src('b', ID))) {
                throw sysErr('EACCES')
            }
            return real(d, ...a)
        })
        assert.deepEqual(await restoreClaudeSession(ID, fx.opt), { moved: 0, left: 2 }) //a之同名檔內容不同者亦留著
        restore()
        assert.deepEqual([read(dst(`${ID}.jsonl`)), read(src('a', `${ID}.jsonl`)), read(src('b', ID, '2.txt'))], ['y', 'x', 'w'])
    })

    it('槽位之projects狀態讀不到者不當成連結而略過: 列得出者照移, 列不出者計入left', async () => {
        let bad = path.join(slotDir('b'), 'projects')
        for (let [names, want] of [[['lstatSync', 'readdirSync'], { moved: 0, left: 1 }], [['lstatSync'], { moved: 1, left: 0 }]]) {
            put(src('b', `${ID}.jsonl`), 'x')
            for (let name of names) {
                let real = stub(fs, name, (fp, ...a) => {
                    if (path.resolve(String(fp)) === bad) {
                        throw sysErr('EACCES')
                    }
                    return real(fp, ...a)
                })
            }
            assert.deepEqual(await restoreClaudeSession(ID, fx.opt), want, names.join())
            restore()
        }
    })

    it('列出之後檔案已不存在(另一方同時移回)者不計', async () => {
        let fp = src('b', `${ID}.jsonl`)
        let r = await openClaudeIdle({ ...fx.opt, switchLog: false, funGetQuota: fx.quota({ a: [win(10)], b: [win(30)] }) })
        for (let run of [() => restoreClaudeSession(ID, fx.opt), () => r.close({ sessionId: ID })]) {
            put(fp, 'x')
            let real = stub(fs, 'lstatSync', (f, ...a) => {
                if (path.resolve(String(f)) === fp && fs.existsSync(fp)) {
                    fs.unlinkSync(fp)
                }
                return real(f, ...a)
            })
            assert.deepEqual(await run(), { moved: 0, left: 0 })
            restore()
            assert.deepEqual([fs.existsSync(fp), fs.existsSync(dst(`${ID}.jsonl`))], [false, false])
        }
    })

    it('讀取狀態之後來源又有寫入者計入left, 來源保留', async () => {
        let fp = src('b', `${ID}.jsonl`)
        put(fp, 'x')
        let real = stub(fs, 'lstatSync', (f, ...a) => {
            let st = real(f, ...a)
            if (path.resolve(String(f)) === fp && read(fp) === 'x') {
                fs.appendFileSync(fp, 'y')
            }
            return st
        })
        assert.deepEqual(await restoreClaudeSession(ID, fx.opt), { moved: 0, left: 1 })
        restore()
        assert.equal(read(fp), 'xy')
    })

    it('狀態讀不到之檔計入left, 來源與目標皆不動', async () => {
        for (let pick of [src, (n, ...rest) => dst(...rest)]) {
            put(src('b', `${ID}.jsonl`), 'same')
            put(dst(`${ID}.jsonl`), 'same')
            let bad = pick('b', `${ID}.jsonl`)
            let real = stub(fs, 'lstatSync', (fp, ...a) => {
                if (path.resolve(String(fp)) === bad) {
                    throw sysErr('EACCES')
                }
                return real(fp, ...a)
            })
            assert.deepEqual(await restoreClaudeSession(ID, fx.opt), { moved: 0, left: 1 })
            restore()
            assert.deepEqual([read(src('b', `${ID}.jsonl`)), read(dst(`${ID}.jsonl`))], ['same', 'same'])
        }
    })

    it('來源之帳號資訊與憑證不動', async () => {
        put(src('b', `${ID}.jsonl`), 'x')
        await restoreClaudeSession(ID, fx.opt)
        assert.equal(read(path.join(slotDir('b'), '.credentials.json')), cred('b'))
        assert.deepEqual(JSON.parse(read(path.join(slotDir('b'), '.claude.json'))), { oauthAccount: profile('b') })
    })

})
