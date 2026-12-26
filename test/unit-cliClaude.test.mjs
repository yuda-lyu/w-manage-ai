import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import assert from 'assert'
import { fileURLToPath } from 'url'
import { spawn, spawnSync } from 'child_process'
import WManageAi from '../src/WManageAi.mjs'
import { getClaudePaths } from '../src/claudePaths.mjs'
import { registerWatch, readWatchFile } from '../src/claudeWatch.mjs'
import { countUsable } from '../src/claudeMulti.mjs'
import { EXIT, fmtTime, appendLog, makeEmit, parseFlags, toNum, toInt, singleHelp } from '../src/cliCommon.mjs'
import { parseRotateArgs, runRotateCli } from '../src/cliRotate.mjs'
import { runListCli } from '../src/cliList.mjs'
import { runSwitchCli } from '../src/cliSwitch.mjs'
import { getSessionHint } from '../src/claudeSwitchLog.mjs'
import { cred, win, createFixture, recorder } from './tools/claudeFixture.mjs'
import { sysErr } from './tools/faultFixture.mjs'


let { stopWatchClaude } = WManageAi

//SESSION_HINT, 本行程之環境變數下之切換後提示
let SESSION_HINT = getSessionHint()

//命令列(claudeRotate.mjs、claudeList.mjs、claudeSwitch.mjs): 參數、離開碼、輸出、log輪替; 皆以注入之env驅動(額度以funGetQuota注入), 另以假家目錄之真實子行程驗根目錄之進入檔
//全程用假憑證與暫存資料夾, 不碰真實帳號, 不連網

let T = Date.UTC(2026, 11, 13, 4, 5, 6) //UTC+8為2026-12-13 12:05:06
let stamp = '2026-12-13 12:05:06 '
let strip = (s) => s.replace(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d /, '')

let fx = null
let p = null

let fpWatch = () => path.join(p.slotsRoot, '_watch.json')

//runRot, 執行runRotateCli, 回傳{ code, lines(去時戳), raw(含時戳), errs }
async function runRot(args, table, o = {}) {
    let raw = []
    let errs = []
    let code = await runRotateCli(args, { opt: { ...fx.opt, funGetQuota: fx.quota(table) }, out: (s) => raw.push(s), err: (s) => errs.push(s), now: () => T, ...o })
    return { code, raw, lines: raw.map(strip), errs }
}

let tab = (a, b, c) => ({ a: [win(a)], b: [win(b)], c: [win(c)] })

let singleLines = (n) => singleHelp(n)

//cutSwitch, 由套件自身造出未完成之切換(憑證已換為b, 全域設定仍為a): 寫入全域設定失敗, 且還原憑證亦失敗; 回傳標記之路徑
async function cutSwitch() {
    let real = fs.renameSync
    let n = 0
    fs.renameSync = (a, b) => {
        if (path.resolve(b) === p.globalConfigPath || (path.resolve(b) === p.credPath && ++n > 1)) {
            throw sysErr('ENOSPC')
        }
        return real(a, b)
    }
    try {
        await assert.rejects(WManageAi.switchClaude('b@x.com', fx.opt), { code: 'SWITCH_INCOMPLETE' })
    }
    finally {
        fs.renameSync = real
    }
    return path.join(p.slotsRoot, fs.readdirSync(p.slotsRoot).find((x) => x.startsWith('_switching-')))
}


describe('unit-cliClaude', function() {
    this.timeout(60000)

    beforeEach(function() {
        fx = createFixture('cli', { home: true })
        p = getClaudePaths(fx.opt)
        fx.putLive('a')
        fx.putSlot('a')
        fx.putSlot('b')
        fx.putSlot('c')
    })

    afterEach(function() {
        fx.cleanup()
    })


    describe('cliCommon', function() {

        it('fmtTime: UTC+8 text; the day rolls over; unparsable gives ?', function() {
            assert.strict.equal(fmtTime(T), '2026-12-13 12:05:06')
            assert.strict.equal(fmtTime('2026-12-13T16:30:00.000Z'), '2026-12-14 00:30:00')
            assert.strict.equal(fmtTime('2026-12-31T16:00:00.000Z'), '2027-01-01 00:00:00')
            for (let v of ['x', '', undefined, null, NaN]) {
                assert.strict.equal(fmtTime(v), '?', String(v))
            }
        })

        it('toNum accepts plain decimal numbers only; toInt plain non-negative integers only', function() {
            for (let [s, n] of [['99.5', 99.5], ['100', 100], ['0', 0], ['0.5', 0.5], ['007', 7]]) {
                assert.strict.equal(toNum(s), n, s)
            }
            for (let s of ['', ' 5', '5 ', '-1', '+1', '0x10', '1e2', '5%', '.5', '5.', 'NaN', 'Infinity', '1,5', '9'.repeat(400), null, undefined, 5]) {
                assert.ok(Number.isNaN(toNum(s)), String(s))
            }
            for (let [s, n] of [['1', 1], ['1440', 1440], ['0', 0], ['05', 5]]) {
                assert.strict.equal(toInt(s), n, s)
            }
            for (let s of ['', '1.5', '1.0', ' 1', '-1', '+1', '0x1', '1e1', 'x', null, undefined, 1]) {
                assert.ok(Number.isNaN(toInt(s)), String(s))
            }
        })

        it('parseFlags: flags, values, a value may start with a single dash; unknown, missing value and duplicates throw', function() {
            let spec = { values: ['--a', '--b'], flags: ['--f'] }
            assert.strict.deepEqual(parseFlags([], spec), {})
            assert.strict.deepEqual(parseFlags(['--a', 'x', '--f', '--b', '-5'], spec), { '--a': 'x', '--f': true, '--b': '-5' })
            assert.throws(() => parseFlags(['--zz'], spec), /^Error: 不認得的參數: --zz$/)
            assert.throws(() => parseFlags(['x'], spec), /^Error: 不認得的參數: x$/)
            assert.throws(() => parseFlags(['--a'], spec), /^Error: 參數缺值: --a$/)
            assert.throws(() => parseFlags(['--a', '--f'], spec), /^Error: 參數缺值: --a$/)
            assert.throws(() => parseFlags(['--f', '--f'], spec), /^Error: 參數重複: --f$/)
            assert.throws(() => parseFlags(['--a', '1', '--a', '2'], spec), /^Error: 參數重複: --a$/)
        })

        it('appendLog: creates the folder, appends one line per call, and never throws (an error code is returned)', function() {
            let fp = path.join(fx.root, 'logs', 'sub', 'w.log')
            assert.strict.equal(appendLog(fp, 'one'), '')
            assert.strict.equal(appendLog(fp, 'two'), '')
            assert.strict.equal(fs.readFileSync(fp, 'utf8'), 'one\ntwo\n')
            //路徑之上層為檔案: 失敗但不拋錯
            let file = path.join(fx.root, 'afile')
            fs.writeFileSync(file, 'x')
            let code = appendLog(path.join(file, 'x.log'), 'x')
            assert.ok(typeof code === 'string' && code !== '', code)
        })

        it('appendLog: an error without a code is reported as unknown (still a failure for the caller, and makeEmit reports it once)', function() {
            let real = fs.appendFileSync
            fs.appendFileSync = () => {
                throw new Error('no code')
            }
            try {
                assert.strict.equal(appendLog(path.join(fx.root, 'u.log'), 'x'), 'unknown')
                let out = []
                let emit = makeEmit({ out: (s) => out.push(s), logPath: path.join(fx.root, 'u2.log'), now: () => T })
                emit('x')
                emit('y')
                assert.strict.deepEqual(out, [`${stamp}x`, '注意: 無法寫入log檔(unknown)', `${stamp}y`])
            }
            finally {
                fs.appendFileSync = real
            }
        })

        it('appendLog: a file over the limit is renamed to <file>.1 (replacing an older .1) and writing goes on in a new file; at exactly the limit it is not rotated', function() {
            let fp = path.join(fx.root, 'r.log')
            //恰10位元組(含換行)不輪替
            fs.writeFileSync(fp, '123456789\n')
            appendLog(fp, 'next', 10)
            assert.ok(!fs.existsSync(`${fp}.1`))
            assert.strict.equal(fs.readFileSync(fp, 'utf8'), '123456789\nnext\n')
            //逾限(15位元組 > 10)輪替, 舊之.1被取代
            fs.writeFileSync(`${fp}.1`, 'OLDER\n')
            appendLog(fp, 'after', 10)
            assert.strict.equal(fs.readFileSync(`${fp}.1`, 'utf8'), '123456789\nnext\n')
            assert.strict.equal(fs.readFileSync(fp, 'utf8'), 'after\n')
            //只留一份舊檔
            assert.strict.deepEqual(fs.readdirSync(fx.root).filter((f) => f.startsWith('r.log')).sort(), ['r.log', 'r.log.1'])
        })

        it('appendLog: the default limit is 1 MB', function() {
            let fp = path.join(fx.root, 'big.log')
            fs.writeFileSync(fp, 'x'.repeat(1048576))
            appendLog(fp, 'a')
            assert.ok(!fs.existsSync(`${fp}.1`), 'exactly 1 MB is not over the limit')
            appendLog(fp, 'b')
            assert.ok(fs.existsSync(`${fp}.1`), 'over 1 MB is rotated')
            assert.strict.equal(fs.readFileSync(fp, 'utf8'), 'b\n')
        })

        it('makeEmit: prints with the UTC+8 stamp and appends the same line to the log; a broken log is reported once and the output goes on', function() {
            let out = []
            let fp = path.join(fx.root, 'e.log')
            let emit = makeEmit({ out: (s) => out.push(s), logPath: fp, now: () => T })
            emit('hello')
            emit('world')
            assert.strict.deepEqual(out, [`${stamp}hello`, `${stamp}world`])
            assert.strict.equal(fs.readFileSync(fp, 'utf8'), `${stamp}hello\n${stamp}world\n`)

            let file = path.join(fx.root, 'afile')
            fs.writeFileSync(file, 'x')
            let out2 = []
            let emit2 = makeEmit({ out: (s) => out2.push(s), logPath: path.join(file, 'x.log'), now: () => T })
            emit2('one')
            emit2('two')
            assert.strict.equal(out2.length, 3)
            assert.strict.equal(out2[0], `${stamp}one`)
            assert.ok(/^注意: 無法寫入log檔\(\w+\)$/.test(out2[1]), out2[1])
            assert.strict.equal(out2[2], `${stamp}two`)

            let out3 = []
            makeEmit({ out: (s) => out3.push(s), logPath: '', now: () => T })('x')
            assert.strict.deepEqual(out3, [`${stamp}x`])
        })

        it('singleHelp names the count, the minimum and how to get a second account', function() {
            let t = singleHelp(1).join('\n')
            assert.ok(t.includes('只有 1 個帳號'))
            assert.ok(t.includes('至少需要 2 個'))
            assert.ok(t.includes('claudeCapture.mjs'))
            assert.ok(t.includes('claudeLogin.mjs'))
            assert.ok(singleHelp(0).join('\n').includes('只有 0 個帳號'))
        })

        it('singleHelp with more slots than usable accounts states both numbers and why the others do not count; the rest is the same', function() {
            let t = singleHelp(1, 3)
            assert.strict.equal(t[0], '本機目前有 3 個槽位, 其中 1 個可用, 自動輪換與切換至少需要 2 個可用帳號')
            assert.strict.equal(t[1], '其餘槽位不可用: 憑證不完整、登入已過期或標記[可能過期], 以 node claudeLogin.mjs <email> 重新登入後即可用')
            assert.strict.deepEqual(t.slice(2), singleHelp(1).slice(1))
            assert.strict.deepEqual(singleHelp(1, 1), singleHelp(1))
        })

        it('EXIT codes are fixed', function() {
            assert.strict.deepEqual({ ...EXIT }, { ok: 0, fail: 1, usage: 2, exhausted: 3, single: 4, relogin: 5 })
        })

    })


    describe('parseRotateArgs', function() {

        it('defaults: one check, all slots, threshold 99.5', function() {
            assert.strict.deepEqual(parseRotateArgs([]), { mode: 'once', emails: null, threshold: 99.5, interval: 0, untilSwitched: false, log: '' })
        })

        it('every option together', function() {
            assert.strict.deepEqual(parseRotateArgs(['--emails', 'a@x.com, B@x.com', '--threshold', '98.5', '--interval', '3', '--until-switched', '--log', 'w.log']), { mode: 'watch', emails: ['a@x.com', 'B@x.com'], threshold: 98.5, interval: 3, untilSwitched: true, log: 'w.log' })
            assert.strict.deepEqual(parseRotateArgs(['--interval', '1440']).interval, 1440)
            assert.strict.equal(parseRotateArgs(['--threshold', '100']).threshold, 100)
            assert.strict.equal(parseRotateArgs(['--status']).mode, 'status')
            assert.strict.equal(parseRotateArgs(['--stop']).mode, 'stop')
        })

        it('every invalid combination throws a message about that argument', function() {
            let cases = [
                [['--help'], /不認得的參數: --help/],
                [['-h'], /不認得的參數: -h/],
                [['a@x.com'], /不認得的參數: a@x.com/],
                [['--emails'], /參數缺值: --emails/],
                [['--emails', '--interval', '1'], /參數缺值: --emails/],
                [['--emails', ''], /--emails 須為逗號分隔之email/],
                [['--emails', ',,'], /--emails 須為逗號分隔之email/],
                [['--emails', 'a@x.com,bad'], /--emails 內有不是email之項目/],
                [['--emails', 'a@x.com', '--emails', 'b@x.com'], /參數重複: --emails/],
                [['--threshold', '0'], /--threshold 須為大於0且不超過100之數字/],
                [['--threshold', '100.1'], /--threshold 須為大於0且不超過100之數字/],
                [['--threshold', '101'], /--threshold 須為大於0且不超過100之數字/],
                [['--threshold', 'x'], /--threshold 須為/],
                [['--threshold', '-5'], /--threshold 須為/],
                [['--threshold', '0x10'], /--threshold 須為/],
                [['--threshold', '1e2'], /--threshold 須為/],
                [['--threshold', '50%'], /--threshold 須為/],
                [['--threshold', ''], /--threshold 須為/],
                [['--interval', '0'], /--interval 須為1至1440之整數分鐘數/],
                [['--interval', '1441'], /--interval 須為1至1440之整數分鐘數/],
                [['--interval', '1.5'], /--interval 須為1至1440之整數分鐘數/],
                [['--interval', '1.0000001'], /--interval 須為/],
                [['--interval', 'x'], /--interval 須為/],
                [['--interval', '1e1'], /--interval 須為/],
                [['--interval', '-1'], /--interval 須為/],
                [['--until-switched'], /--until-switched 須配 --interval/],
                [['--status', '--stop'], /--status 與 --stop 不可並用/],
                [['--status', '--interval', '1'], /--status 不可與其他參數並用/],
                [['--stop', '--log', 'x'], /--stop 不可與其他參數並用/],
                [['--log'], /參數缺值: --log/],
                [['--until-switched', '--until-switched', '--interval', '1'], /參數重複: --until-switched/],
            ]
            for (let [args, re] of cases) {
                assert.throws(() => parseRotateArgs(args), re, JSON.stringify(args))
            }
        })

    })


    describe('runRotateCli, one check (exit codes and text)', function() {

        it('an invalid argument: exit 2, the message and the usage on stderr, nothing on stdout, nothing queried or created', async function() {
            for (let args of [['--help'], ['--threshold', '0'], ['--until-switched'], ['--interval', '1.5'], ['--emails', 'bad']]) {
                let r = await runRot(args, tab(100, 0, 0))
                assert.strict.equal(r.code, 2, JSON.stringify(args))
                assert.strict.equal(r.raw.length, 0)
                assert.strict.equal(r.errs.length, 1)
                assert.ok(r.errs[0].includes('用法: node claudeRotate.mjs'), r.errs[0])
            }
            assert.strict.deepEqual(fx.calls, [])
            assert.strict.equal(fx.liveUuid(), 'uuid-a')
            assert.ok(!fs.existsSync(path.join(p.slotsRoot, '_rotate.json')))
            assert.ok(!fs.existsSync(fpWatch()))
        })

        it('keep: exit 0, text with the used and the threshold; every line carries the UTC+8 stamp', async function() {
            let r = await runRot([], tab(40, 0, 0))
            assert.strict.equal(r.code, 0)
            assert.strict.deepEqual(r.lines, ['未達門檻, 續用 a@x.com(40% / 99.5%)'])
            assert.ok(r.raw[0].startsWith(stamp))
        })

        it('the default threshold is 99.5 at the command line: 99.4 keeps, 99.5 switches', async function() {
            assert.strict.equal((await runRot([], tab(99.4, 0, 0))).lines[0].startsWith('未達門檻'), true)
            let r = await runRot([], tab(99.5, 0, 0))
            assert.strict.equal(r.code, 0)
            assert.ok(r.lines[0].startsWith('已切換: a@x.com(99.5%) -> b@x.com'), r.lines[0])
            assert.strict.equal(fx.liveUuid(), 'uuid-b')
        })

        it('--threshold is passed on: 90 switches at 95%', async function() {
            let r = await runRot(['--threshold', '90'], tab(95, 0, 0))
            assert.ok(r.lines[0].startsWith('已切換: a@x.com(95%) -> b@x.com'), r.lines[0])
        })

        it('--emails limits and orders the list', async function() {
            let r = await runRot(['--emails', 'a@x.com,c@x.com'], tab(100, 0, 0))
            assert.ok(r.lines[0].startsWith('已切換: a@x.com(100%) -> c@x.com'), r.lines[0])
            assert.strict.equal(fx.liveUuid(), 'uuid-c')
        })

        it('switched to a target of unknown quota says so', async function() {
            let r = await runRot([], { a: [win(100)], b: () => ({ ok: false, errorType: 'network' }), c: [win(100)] })
            assert.strict.equal(r.code, 0)
            assert.ok(r.lines[0].includes('已切換: a@x.com(100%) -> b@x.com(其額度未知, 下次檢查時確認)'), r.lines[0])
        })

        it('exhausted: exit 3', async function() {
            let r = await runRot([], tab(100, 100, 100))
            assert.strict.equal(r.code, 3)
            assert.ok(r.lines[0].includes('a@x.com 已達門檻(100%), 但清單內已無可用帳號'), r.lines[0])
        })

        it('the quota of the active account is unknown: exit 1 and no change', async function() {
            let r = await runRot([], { a: () => ({ ok: false, errorType: 'network' }), b: [win(0)], c: [win(0)] })
            assert.strict.equal(r.code, 1)
            assert.ok(r.lines[0].includes('查不到 a@x.com 之額度, 不動作: quota query failed (network)'), r.lines[0])
            assert.strict.equal(fx.liveUuid(), 'uuid-a')
        })

        it('the active account is not in the list: exit 0, nothing changed', async function() {
            fx.putLive('z')
            let r = await runRot(['--emails', 'a@x.com,b@x.com'], tab(100, 0, 0))
            assert.strict.equal(r.code, 0)
            assert.ok(r.lines[0].includes('不在清單內, 不動作'), r.lines[0])
            assert.strict.equal(r.lines[0], '使用中帳號 z@x.com 不在清單內, 不動作')
            assert.strict.equal(fx.liveUuid(), 'uuid-z')
        })

        it('the last switch did not finish: exit 1, the text says what to do, nothing queried, nothing changed', async function() {
            let marker = await cutSwitch()
            let r = await runRot([], tab(100, 1, 1))
            assert.strict.deepEqual([r.code, r.lines], [1, ['前一次切換未完成, 不動作(以 node claudeSwitch.mjs <email> 切換至任一帳號即可處置): the last switch did not finish, switch to an account by hand to finish it']])
            assert.strict.deepEqual([fx.calls, fs.existsSync(marker)], [[], true])
        })

        it('no active account at all: exit 0, the text names none, nothing changed', async function() {
            fs.rmSync(path.join(fx.opt.configDir, '.credentials.json'))
            let r = await runRot([], tab(100, 0, 0))
            assert.strict.equal(r.code, 0)
            assert.strict.deepEqual(r.lines, ['使用中帳號 (無) 不在清單內, 不動作'])
            assert.strict.deepEqual(fx.calls, [])
        })

        it('an account of the list that is not a slot: exit 1 naming it', async function() {
            let r = await runRot(['--emails', 'a@x.com,zz@x.com'], tab(100, 0, 0))
            assert.strict.equal(r.code, 1)
            assert.strict.deepEqual(r.lines, ['執行失敗: accounts not found in slots: run claudeLogin for each of them first(未收錄: zz@x.com)'])
        })

        it('fewer than 2 accounts (one slot): exit 4 with the reason and the help, nothing queried, nothing changed', async function() {
            fs.rmSync(path.join(p.slotsRoot, 'b@x.com'), { recursive: true })
            fs.rmSync(path.join(p.slotsRoot, 'c@x.com'), { recursive: true })
            let r = await runRot([], tab(100, 0, 0))
            assert.strict.equal(r.code, 4)
            assert.strict.deepEqual(r.lines, ['帳號不足, 不動作: only 1 account in the list, at least 2 required', ...singleLines(1)])
            assert.strict.deepEqual(fx.calls, [])
            assert.strict.equal(fx.liveUuid(), 'uuid-a')
        })

        it('no slot at all: exit 4 and the help for 0 accounts', async function() {
            fs.rmSync(p.slotsRoot, { recursive: true })
            let r = await runRot([], tab(100, 0, 0))
            assert.strict.equal(r.code, 4)
            assert.strict.deepEqual(r.lines, ['帳號不足, 不動作: only 0 accounts in the list, at least 2 required', ...singleLines(0)])
        })

        it('a list of one account (--emails) while slots are enough: exit 4 with a message about the list, not about the slots', async function() {
            let r = await runRot(['--emails', 'a@x.com'], tab(100, 0, 0))
            assert.strict.equal(r.code, 4)
            assert.strict.deepEqual(r.lines, ['帳號不足, 不動作: only 1 account in the list, at least 2 required', '輪換清單(--emails)只有 1 個帳號, 至少需要 2 個; 請給至少 2 個帳號, 或省略 --emails 取全部槽位'])
            assert.strict.deepEqual(fx.calls, [])
        })

        it('enough slots but only one usable (expired login, incomplete credentials): exit 4 with both numbers, nothing queried', async function() {
            fx.putSlot('b', { refreshTokenExpiresAt: Date.now() - 1000 })
            fx.putSlot('c', { refreshToken: '' })
            let r = await runRot([], tab(100, 0, 0))
            assert.strict.equal(r.code, 4)
            assert.strict.deepEqual(r.lines, ['帳號不足, 不動作: only 1 usable of 3 accounts in the list, at least 2 required', ...singleHelp(1, 3)])
            let r2 = await runRot(['--emails', 'a@x.com,b@x.com'], tab(100, 0, 0))
            assert.strict.equal(r2.code, 4)
            assert.strict.deepEqual(r2.lines, ['帳號不足, 不動作: only 1 usable of 2 accounts in the list, at least 2 required', '輪換清單(--emails)有 2 個帳號, 其中 1 個可用, 至少需要 2 個可用帳號; 登入已過期或標記可能過期者以 node claudeLogin.mjs <email> 重新登入'])
            assert.strict.deepEqual(fx.calls, [])
            assert.strict.equal(fx.liveUuid(), 'uuid-a')
        })

        it('--log appends every printed line (with the stamp) to the file', async function() {
            let fp = path.join(fx.root, 'logs', 'w.log')
            let r = await runRot(['--log', fp], tab(40, 0, 0))
            assert.strict.deepEqual(fs.readFileSync(fp, 'utf8').split('\n').filter((s) => s !== ''), r.raw)
            await runRot(['--log', fp], tab(40, 0, 0))
            assert.strict.equal(fs.readFileSync(fp, 'utf8').split('\n').filter((s) => s !== '').length, 2)
        })

        it('the output never contains a token', async function() {
            let r = await runRot([], tab(100, 0, 0))
            assert.ok(!/fake-(at|rt)/.test(r.raw.join('\n') + r.errs.join('\n')))
        })

    })


    describe('runRotateCli, --status and --stop', function() {

        it('--status without a watcher: exit 0 and the text for none', async function() {
            let r = await runRot(['--status'], tab(0, 0, 0))
            assert.strict.equal(r.code, 0)
            assert.strict.deepEqual(r.lines, ['無(本機沒有存活之監看者)'])
        })

        it('--status with a watcher: pid, mode, start and heartbeat times (UTC+8), interval, threshold, log', async function() {
            registerWatch(p, { mode: 'until-switched', threshold: 98, intervalMs: 180000, log: 'w.log' })
            let r = await runRot(['--status'], tab(0, 0, 0))
            assert.strict.equal(r.code, 0)
            let t = r.lines.join('\n')
            assert.ok(t.includes('監看者執行中'))
            assert.ok(t.includes(`pid: ${process.pid}`))
            assert.ok(t.includes('模式: until-switched'))
            assert.ok(/起始: \d{4}-\d\d-\d\d \d\d:\d\d:\d\d/.test(t), t)
            assert.ok(/心跳: \d{4}-\d\d-\d\d \d\d:\d\d:\d\d/.test(t), t)
            assert.ok(t.includes('間隔: 3分鐘, 門檻: 98%'))
            assert.ok(t.includes('log: w.log'))
        })

        it('--status with an unparsable registry: exit 1 and the reason', async function() {
            fs.mkdirSync(p.slotsRoot, { recursive: true })
            fs.writeFileSync(fpWatch(), '{broken')
            let r = await runRot(['--status'], tab(0, 0, 0))
            assert.strict.equal(r.code, 1)
            assert.strict.deepEqual(r.lines, ['執行失敗: can not parse _watch.json, delete it if no watcher is running'])
        })

        it('--stop without a watcher: exit 0', async function() {
            let r = await runRot(['--stop'], tab(0, 0, 0))
            assert.strict.equal(r.code, 0)
            assert.strict.deepEqual(r.lines, ['無存活之監看者, 不需停止'])
        })

        it('--stop with a watcher that does not answer: exit 1 (request withdrawn), the record is kept', async function() {
            registerWatch(p, { mode: 'forever', threshold: 99.5, intervalMs: 60000, log: '' })
            let r = await runRot(['--stop'], tab(0, 0, 0), { stopOpt: { timeoutMs: 40, pollMs: 5 } })
            assert.strict.equal(r.code, 1)
            assert.strict.deepEqual(r.lines, ['監看者若正在換新, 處理完才停止, 最多約 1 秒', `停止請求逾時, 監看者(pid ${process.pid})尚未結束(請求已撤回)`])
            assert.ok(fs.existsSync(fpWatch()))
            assert.ok(!fs.existsSync(path.join(p.slotsRoot, '_watch.stop')))
        })

        it('--stop with a watcher whose process disappears while waiting: exit 0 and the text names the pid', async function() {
            let child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true, stdio: 'ignore' })
            try {
                let at = new Date().toISOString()
                fs.mkdirSync(p.slotsRoot, { recursive: true })
                fs.writeFileSync(fpWatch(), JSON.stringify({ pid: child.pid, mode: 'forever', threshold: 99.5, intervalMs: 60000, startedAt: at, heartbeatAt: at, log: '' }))
                let r = await runRot(['--stop'], tab(0, 0, 0), {
                    stopOpt: {
                        pollMs: 10,
                        timeoutMs: 30000,
                        onTrace: (e) => {
                            if (e.type === 'request') {
                                child.kill()
                            }
                        },
                    },
                })
                assert.strict.equal(r.code, 0)
                assert.strict.deepEqual(r.lines, ['監看者若正在換新, 處理完才停止, 最多約 30 秒', `監看者(pid ${child.pid})之行程已不存在`])
            }
            finally {
                child.kill()
            }
        })

        it('--stop with an unparsable registry: exit 1 and the reason, no request written', async function() {
            fs.mkdirSync(p.slotsRoot, { recursive: true })
            fs.writeFileSync(fpWatch(), '{broken')
            let r = await runRot(['--stop'], tab(0, 0, 0))
            assert.strict.equal(r.code, 1)
            assert.strict.deepEqual(r.lines, ['執行失敗: can not parse _watch.json, delete it if no watcher is running'])
            assert.ok(!fs.existsSync(path.join(p.slotsRoot, '_watch.stop')))
        })

    })


    describe('runRotateCli, resident (--interval)', function() {

        let extra = (rec) => ({ intervalMs: 20, stopPollMs: 5, onTrace: rec.onTrace })

        it('--until-switched: switches to a known target, prints the final reason line, exits 0 and removes the registry', async function() {
            let rec = recorder()
            let r = await runRot(['--interval', '1', '--until-switched'], tab(100, 10, 0), { extra: extra(rec) })
            assert.strict.equal(r.code, 0)
            assert.strict.equal(r.lines[0], '開始常駐, 每1分鐘檢查一次, 門檻99.5%, 模式until-switched(切換後結束), 清單: 全部槽位')
            assert.ok(r.lines[1].startsWith('已切換: a@x.com(100%) -> b@x.com'), r.lines[1])
            assert.strict.equal(r.lines.at(-1), '監看已停止: 已切換至額度可用之帳號, 監看結束(until-switched)')
            assert.strict.equal(r.lines[2], SESSION_HINT) //R12: 切換後之提示
            assert.strict.equal(r.lines.length, 4)
            assert.strict.equal(fx.liveUuid(), 'uuid-b')
            assert.ok(!fs.existsSync(fpWatch()))
            assert.strict.equal(rec.events.at(-1).reason, 'switched')
        })

        it('forever: keeps checking until stopped, then prints the stop line and exits 0', async function() {
            let rec = recorder()
            let r = await runRot(['--interval', '2', '--emails', 'a@x.com,b@x.com'], tab(10, 0, 0), {
                extra: extra(rec),
                onStart: (h) => {
                    rec.waitFor((x) => x.type === 'result' && x.n === 3, 'result 3').then(() => h.stop(), () => h.stop())
                },
            })
            assert.strict.equal(r.code, 0)
            assert.strict.equal(r.lines[0], '開始常駐, 每2分鐘檢查一次, 門檻99.5%, 模式forever, 清單: a@x.com, b@x.com')
            assert.ok(r.lines.filter((s) => s.startsWith('未達門檻')).length >= 3)
            //每輪之文字帶命令列之門檻
            assert.ok(r.lines.filter((s) => s === '未達門檻, 續用 a@x.com(10% / 99.5%)').length >= 3, r.lines.join('\n'))
            assert.strict.equal(r.lines.at(-1), '監看已停止: 手動停止')
            assert.ok(!fs.existsSync(fpWatch()))
        })

        it('the last switch did not finish: printed once while the state lasts, not at every check; later results are printed as usual', async function() {
            let marker = await cutSwitch()
            let rec = recorder()
            let h = null
            let lines = []
            let onStart = (x) => {
                h = x
            }
            let pm = runRot(['--interval', '1'], tab(1, 1, 1), { extra: { intervalMs: 5, onTrace: rec.onTrace }, out: (s) => lines.push(strip(s)), onStart })
            try {
                await rec.waitFor((e) => e.type === 'result' && e.n >= 3 && e.action === 'switch-incomplete', '3 rounds')
                assert.strict.equal(lines.filter((s) => s.startsWith('前一次切換未完成')).length, 1)
                fs.rmSync(marker)
                fx.resetLive('a')
                await rec.waitFor((e) => e.type === 'result' && e.action === 'keep', 'keep')
            }
            finally {
                h.stop() //斷言失敗時亦停止, 否則測試行程不結束
                await pm
            }
            assert.strict.equal(lines.filter((s) => s.startsWith('前一次切換未完成')).length, 1)
            assert.ok(lines.some((s) => s.startsWith('未達門檻')), lines.join('\n'))
        })

        it('the registry holds the command line settings while running (always a singleton)', async function() {
            let rec = recorder()
            let seen = null
            await runRot(['--interval', '2', '--threshold', '97', '--log', path.join(fx.root, 'w.log')], tab(10, 0, 0), {
                extra: { stopPollMs: 5, onTrace: rec.onTrace },
                onStart: (h) => {
                    rec.waitFor((x) => x.type === 'wait' && x.n === 1, 'wait 1').then(() => {
                        seen = readWatchFile(p)
                        return h.stop()
                    })
                },
            })
            assert.strict.equal(seen.pid, process.pid)
            assert.strict.equal(seen.mode, 'forever')
            assert.strict.equal(seen.threshold, 97)
            assert.strict.equal(seen.intervalMs, 120000)
            assert.strict.equal(seen.log, path.join(fx.root, 'w.log'))
        })

        it('another watcher is alive: prints its information, exits 0, starts nothing and leaves its registry alone', async function() {
            registerWatch(p, { mode: 'forever', threshold: 99.5, intervalMs: 60000, log: 'other.log' })
            let before = fs.readFileSync(fpWatch(), 'utf8')
            let r = await runRot(['--interval', '1'], tab(100, 0, 0), { extra: { intervalMs: 20 } })
            assert.strict.equal(r.code, 0)
            assert.strict.equal(r.lines.length, 1)
            for (let s of ['已有監看者在執行, 不另起:', `pid: ${process.pid}`, '模式: forever', '間隔: 1分鐘, 門檻: 99.5%', 'log: other.log']) {
                assert.ok(r.lines[0].includes(s), `${s} in ${r.lines[0]}`)
            }
            assert.strict.deepEqual(fx.calls, [])
            assert.strict.equal(fx.liveUuid(), 'uuid-a')
            assert.strict.equal(fs.readFileSync(fpWatch(), 'utf8'), before)
        })

        it('an unparsable registry: exit 1 with the reason, nothing started', async function() {
            fs.mkdirSync(p.slotsRoot, { recursive: true })
            fs.writeFileSync(fpWatch(), '{broken')
            let r = await runRot(['--interval', '1'], tab(100, 0, 0))
            assert.strict.equal(r.code, 1)
            assert.strict.deepEqual(r.lines, ['執行失敗: can not parse _watch.json, delete it if no watcher is running'])
            assert.strict.deepEqual(fx.calls, [])
        })

        it('fewer than 2 accounts at the first check: prints the help, stops, exits 4 and removes the registry', async function() {
            fs.rmSync(path.join(p.slotsRoot, 'b@x.com'), { recursive: true })
            fs.rmSync(path.join(p.slotsRoot, 'c@x.com'), { recursive: true })
            let rec = recorder()
            let r = await runRot(['--interval', '1'], tab(100, 0, 0), { extra: extra(rec) })
            assert.strict.equal(r.code, 4)
            assert.strict.deepEqual(r.lines.slice(1), ['帳號不足, 不動作: only 1 account in the list, at least 2 required', ...singleLines(1), '監看已停止: 本機帳號不足, 備妥後再啟動'])
            assert.ok(!fs.existsSync(fpWatch()))
            assert.strict.deepEqual(fx.calls, [])
            assert.strict.equal(rec.events.filter((x) => x.type === 'check').length, 1, 'no second check after the stop')
        })

        it('a stop request (--stop from another process): the watcher stops, prints the line and exits 0', async function() {
            let rec = recorder()
            let stopP = null
            let r = await runRot(['--interval', '1'], tab(10, 0, 0), {
                extra: extra(rec),
                onStart: () => {
                    stopP = rec.waitFor((x) => x.type === 'wait' && x.n === 1, 'wait 1').then(() => stopWatchClaude({ ...fx.opt, pollMs: 5 }))
                },
            })
            assert.strict.equal(r.code, 0)
            assert.strict.equal(r.lines.at(-1), '監看已停止: 收到停止請求')
            assert.strict.equal((await stopP).state, 'stopped')
            assert.ok(!fs.existsSync(fpWatch()))
        })

        it('the registry taken over by another: stops with reason superseded and exits 1', async function() {
            let rec = recorder()
            let r = await runRot(['--interval', '1'], tab(10, 0, 0), {
                extra: extra(rec),
                onStart: () => {
                    rec.waitFor((x) => x.type === 'wait' && x.n === 1, 'wait 1').then(() => {
                        let mine = readWatchFile(p)
                        fs.writeFileSync(fpWatch(), JSON.stringify({ ...mine, startedAt: new Date(Date.parse(mine.startedAt) + 9).toISOString() }))
                    })
                },
            })
            assert.strict.equal(r.code, 1)
            assert.strict.equal(r.lines.at(-1), '監看已停止: 登錄被他方接手')
            assert.ok(fs.existsSync(fpWatch()), 'the registry of the other is kept')
        })

        it('--log: every line printed by a resident run, including the final one, is in the file', async function() {
            let fp = path.join(fx.root, 'res.log')
            let rec = recorder()
            let r = await runRot(['--interval', '1', '--until-switched', '--log', fp], tab(100, 10, 0), { extra: extra(rec) })
            assert.strict.deepEqual(fs.readFileSync(fp, 'utf8').split('\n').filter((s) => s !== ''), r.raw)
        })

    })


    describe('runListCli', function() {

        let runList = async (args, o = {}) => {
            let out = []
            let errs = []
            let code = await runListCli(args, { opt: fx.opt, out: (s) => out.push(s), err: (s) => errs.push(s), ...o })
            return { code, out, errs }
        }

        it('marks the active account and the switchable ones; no help when there are 2 or more', async function() {
            let r = await runList([])
            assert.strict.equal(r.code, 0)
            assert.strict.equal(r.out.length, 4)
            assert.ok(/^\* a@x\.com {2}\[不可切換\]/.test(r.out[0]), r.out[0])
            assert.ok(/^ {2}b@x\.com {2}\[可切換\]/.test(r.out[1]), r.out[1])
            assert.ok(/^ {2}c@x\.com {2}\[可切換\]/.test(r.out[2]), r.out[2])
            assert.strict.equal(r.out[3], '(* 為目前使用中; 可切換 = 非使用中、憑證有效且登入未過期)')
            assert.ok(!r.out.join('\n').includes('claudeCapture.mjs'))
            assert.ok(!/fake-(at|rt)/.test(r.out.join('\n')))
        })

        it('an account whose login expired is marked not switchable', async function() {
            fx.putSlot('b', { refreshTokenExpiresAt: Date.now() - 1000 })
            let r = await runList([])
            assert.ok(/^ {2}b@x\.com {2}\[不可切換\]/.test(r.out[1]), r.out[1])
        })

        it('a row prints the plan (? when unknown), the access token life, the login days left (? when unknown), the source and the saved time', async function() {
            fx.putSlot('b', { subscriptionType: 'max' })
            fx.putSlot('c', { refreshTokenExpiresAt: undefined })
            fs.writeFileSync(path.join(p.slotsRoot, 'b@x.com', 'meta.json'), JSON.stringify({ email: 'b@x.com', source: 'login', savedAt: '2026-12-01T00:00:00.000Z' }))
            let r = await runList([])
            assert.ok(/^ {2}b@x\.com {2}\[可切換\] {2}方案:max {2}access token:\d+分後過期 {2}登入剩:1天 {2}來源:login {2}存於:2026-12-01T00:00:00\.000Z$/.test(r.out[1]), r.out[1])
            assert.ok(/^ {2}c@x\.com {2}\[可切換\] {2}方案:\? {2}access token:\d+分後過期 {2}登入剩:\? {2}來源: {2}存於:$/.test(r.out[2]), r.out[2])
        })

        it('fewer than 2 slots: lists them, then the help; exit 0', async function() {
            fs.rmSync(path.join(p.slotsRoot, 'b@x.com'), { recursive: true })
            fs.rmSync(path.join(p.slotsRoot, 'c@x.com'), { recursive: true })
            let r = await runList([])
            assert.strict.equal(r.code, 0)
            assert.ok(r.out[0].startsWith('* a@x.com'))
            assert.strict.deepEqual(r.out.slice(-singleLines(1).length), singleLines(1))
        })

        it('enough slots but only one usable: lists every slot, then the help with both numbers; exit 0', async function() {
            fx.putSlot('b', { refreshTokenExpiresAt: Date.now() - 1000 })
            fx.putSlot('c', { refreshToken: '' })
            let r = await runList([])
            assert.strict.equal(r.code, 0)
            //登入過期與憑證不完整者皆標明須重新登入, 次行為處置
            assert.strict.deepEqual(r.out.slice(0, 5).map((s) => s.replace(/ {2}方案.*$/, '')), [
                '* a@x.com  [不可切換]',
                '  b@x.com  [不可切換][須重新登入]',
                '    登入憑證已不可用: 請使用者執行 node claudeLogin.mjs b@x.com 重新登入(會開瀏覽器)',
                '  c@x.com  [不可切換][須重新登入]',
                '    登入憑證已不可用: 請使用者執行 node claudeLogin.mjs c@x.com 重新登入(會開瀏覽器)',
            ])
            assert.strict.deepEqual(r.out.slice(6), singleHelp(1, 3))
            //標記可能過期者亦不可用
            fx.putSlot('c')
            fs.writeFileSync(path.join(p.slotsRoot, 'c@x.com', 'meta.json'), JSON.stringify({ stale: true }))
            let r2 = await runList([])
            assert.strict.deepEqual(r2.out.slice(-singleHelp(1, 3).length), singleHelp(1, 3))
        })

        it('no slot: says so, then the help for 0 accounts', async function() {
            fs.rmSync(p.slotsRoot, { recursive: true })
            let r = await runList([])
            assert.strict.equal(r.code, 0)
            assert.strict.equal(r.out[0], '尚無槽位, 請先執行 node claudeLogin.mjs 或 node claudeCapture.mjs')
            assert.strict.deepEqual(r.out.slice(-singleLines(0).length), singleLines(0))
        })

        it('--quota prints the windows of every account (reset time in UTC+8), expired and failed ones as such', async function() {
            fx.putSlot('b', { expiresAt: Date.now() - 1000 })
            let r = await runList(['--quota'], {
                opt: {
                    ...fx.opt,
                    funGetQuota: async (email) => {
                        if (email === 'c@x.com') {
                            return { ok: false, errorType: 'network' }
                        }
                        return { ok: true, email, windows: [{ label: '5h', usedPercent: 12.5, resetAt: '2026-12-14T05:00:00.000Z', scope: '' }, { label: '7d', usedPercent: 40, resetAt: '2026-12-20T05:00:00.000Z', scope: 'Fable' }] }
                    },
                },
            })
            assert.strict.equal(r.code, 0)
            let t = r.out.join('\n')
            assert.ok(t.includes('    額度 5h: 12.5%  重置: 2026-12-14 13:00:00(UTC+8)'), t)
            assert.ok(t.includes('    額度 7d(Fable): 40%  重置: 2026-12-20 13:00:00(UTC+8)'), t)
            assert.ok(t.includes('    額度: access token 已過期或即將過期, 不查'), t)
            assert.ok(t.includes('    額度: 查詢失敗(network)'), t)
        })

        //實機驗收所見: 額度來源之label已帶範圍字樣(如7天(Fable)), 不得再加一次範圍而印成7天(Fable)(Fable)
        it('--quota does not repeat the scope when the label already ends with it, and still adds a scope the label does not carry', async function() {
            let r = await runList(['--quota'], {
                opt: {
                    ...fx.opt,
                    funGetQuota: async (email) => ({ ok: true, email, windows: [{ label: '7天(Fable)', usedPercent: 0, resetAt: '2026-12-20T05:00:00.000Z', scope: 'Fable' }, { label: '7d(Fable2)', usedPercent: 3, resetAt: '2026-12-20T05:00:00.000Z', scope: 'Fable' }] }),
                },
            })
            assert.strict.equal(r.code, 0)
            let t = r.out.join('\n')
            assert.ok(t.includes('    額度 7天(Fable): 0%  重置: 2026-12-20 13:00:00(UTC+8)'), t)
            assert.ok(!t.includes('(Fable)(Fable)'), t)
            assert.ok(t.includes('    額度 7d(Fable2)(Fable): 3%  重置: 2026-12-20 13:00:00(UTC+8)'), t)
        })

        it('without --quota the quota function is never called', async function() {
            let n = 0
            await runList([], {
                opt: {
                    ...fx.opt,
                    funGetQuota: async () => {
                        n++
                        return { ok: true, windows: [] }
                    },
                },
            })
            assert.strict.equal(n, 0)
        })

        it('an invalid argument: exit 2 with the usage on stderr and no output; --help is not accepted', async function() {
            for (let args of [['--help'], ['--quota', '--quota'], ['b@x.com'], ['--quotas']]) {
                let r = await runList(args)
                assert.strict.equal(r.code, 2, JSON.stringify(args))
                assert.strict.deepEqual(r.out, [])
                assert.ok(r.errs[0].includes('用法: node claudeList.mjs [--quota]'), r.errs[0])
            }
        })

        it('a listing failure (invalid option) is exit 1 and not thrown', async function() {
            let r = await runList([], { opt: { ...fx.opt, slotsRoot: '' } })
            assert.strict.equal(r.code, 1)
            assert.ok(r.errs[0].startsWith('列出失敗: invalid opt.slotsRoot'), r.errs[0])
        })

    })


    describe('runSwitchCli', function() {

        let runSw = async (args, o = {}) => {
            let out = []
            let errs = []
            let code = await runSwitchCli(args, { opt: fx.opt, out: (s) => out.push(s), err: (s) => errs.push(s), observeMs: 0, ...o })
            return { code, out, errs }
        }

        it('switches: exit 0, the text with both accounts, the live account changed', async function() {
            let r = await runSw(['b@x.com'])
            assert.strict.equal(r.code, 0)
            assert.strict.deepEqual(r.out, ['已切換: a@x.com -> b@x.com', SESSION_HINT])
            assert.strict.equal(fx.liveUuid(), 'uuid-b')
        })

        it('observes the global config after the switch (observeMs > 0) and reports the account', async function() {
            let r = await runSw(['b@x.com'], { observeMs: 20 })
            assert.strict.equal(r.code, 0)
            assert.strict.equal(r.out.at(-1), '0.02秒後全域設定之帳號: b@x.com')
        })

        //觀察等待之計時器換成立即到期(只換observeMs那一支, 並於到期時先執行hook), 不實等數秒
        let observeWith = async (observeMs, shownMs, hook) => {
            let real = globalThis.setTimeout
            let seen = []
            globalThis.setTimeout = (fn, ms, ...a) => {
                if (ms === shownMs) {
                    seen.push(ms)
                    return real(() => {
                        hook() //於到期時才執行: 未等待即讀取者讀不到hook所改之內容
                        fn(...a)
                    }, 0)
                }
                return real(fn, ms, ...a)
            }
            try {
                let r = await runSw(['b@x.com'], { observeMs })
                return { ...r, seen }
            }
            finally {
                globalThis.setTimeout = real
            }
        }

        it('switching while there is no active account: the text names none', async function() {
            fs.rmSync(path.join(fx.opt.configDir, '.credentials.json'))
            let r = await runSw(['b@x.com'])
            assert.strict.equal(r.code, 0)
            assert.strict.deepEqual(r.out, ['已切換: (無) -> b@x.com', '注意: no live credentials, nothing saved before switching', SESSION_HINT])
            assert.strict.equal(fx.liveUuid(), 'uuid-b')
        })

        it('the observation after a switch waits 3 seconds by default', async function() {
            let r = await observeWith(undefined, 3000, () => {})
            assert.strict.equal(r.code, 0)
            assert.strict.deepEqual(r.seen, [3000])
            assert.strict.equal(r.out.at(-1), '3秒後全域設定之帳號: b@x.com')
        })

        it('the observation reports an account that was put back, or none (the global config lost its account), and asks to report it', async function() {
            let r = await observeWith(7777, 7777, () => {
                fs.writeFileSync(p.globalConfigPath, JSON.stringify({ other: 1 }))
            })
            assert.strict.equal(r.out.at(-1), '7.777秒後全域設定之帳號: (無)(已被改回, 請回報)')
            let r2 = await (async () => {
                fx.resetLive('a')
                return observeWith(7777, 7777, () => {
                    fs.writeFileSync(p.globalConfigPath, JSON.stringify({ oauthAccount: { emailAddress: 'A@X.com' } }))
                })
            })()
            assert.strict.equal(r2.out.at(-1), '7.777秒後全域設定之帳號: a@x.com(已被改回, 請回報)')
        })

        it('the global config can not be read or parsed during the observation: only a note, the switch is still reported as done (exit 0)', async function() {
            let cases = [
                [() => fs.writeFileSync(p.globalConfigPath, '{"oauthAccount":'), 'invalid json'],
                [() => fs.rmSync(p.globalConfigPath), 'ENOENT'],
                [() => {
                    fs.rmSync(p.globalConfigPath)
                    fs.mkdirSync(p.globalConfigPath)
                }, 'EISDIR'],
            ]
            for (let [hook, why] of cases) {
                let r = await observeWith(7777, 7777, hook)
                assert.strict.equal(r.code, 0, why)
                assert.strict.deepEqual(r.errs, [], why)
                assert.strict.equal(r.out[0], '已切換: a@x.com -> b@x.com', why)
                assert.strict.equal(r.out.at(-1), `注意: 7.777秒後讀不到全域設定(${why}), 未能確認帳號是否被改回; 切換已完成`)
                assert.strict.equal(fx.liveUuid(), 'uuid-b')
                fs.rmSync(p.globalConfigPath, { recursive: true, force: true })
                fx.resetLive('a')
            }
            //內容為null等而無帳號資訊者視為無
            let r = await observeWith(7777, 7777, () => fs.writeFileSync(p.globalConfigPath, 'null'))
            assert.strict.equal(r.out.at(-1), '7.777秒後全域設定之帳號: (無)(已被改回, 請回報)')
        })

        it('enough slots but only one usable: help with both numbers and exit 4, nothing switched', async function() {
            fx.putSlot('b', { refreshTokenExpiresAt: Date.now() - 1000 })
            fx.putSlot('c', { refreshToken: '' })
            let r = await runSw(['b@x.com'])
            assert.strict.equal(r.code, 4)
            assert.strict.deepEqual(r.out, singleHelp(1, 3))
            assert.strict.deepEqual(r.errs, [])
            assert.strict.equal(fx.liveUuid(), 'uuid-a')
        })

        it('an unfinished switch and only one usable account: the given switch still runs and settles it (any target); no email still gives the usage', async function() {
            for (let to of ['b', 'c']) {
                fx.resetLive('a')
                for (let n of ['a', 'b', 'c']) {
                    fx.putSlot(n)
                }
                let marker = await cutSwitch()
                if (to === 'b') {
                    //只有目標帳號b可用: 其餘之登入已過期
                    fx.putSlot('a', { refreshTokenExpiresAt: Date.now() - 1000 })
                    fx.putSlot('c', { refreshTokenExpiresAt: Date.now() - 1000 })
                }
                else {
                    //使用中之b沒有槽位, 只有c可用: 切換因認不出使用中者或目標無效而失敗時, 說明其原因
                    fx.putSlot('a', { refreshTokenExpiresAt: Date.now() - 1000 })
                    fs.rmSync(path.join(p.slotsRoot, 'b@x.com'), { recursive: true })
                }
                assert.strict.equal(countUsable(await WManageAi.listClaude(fx.opt)), 1, to)

                let usage = await runSw([])
                assert.strict.deepEqual([usage.code, usage.errs, fs.existsSync(marker)], [1, ['用法: node claudeSwitch.mjs <email>'], true], to)

                let r = await runSw([`${to}@x.com`])
                if (to === 'b') {
                    assert.strict.deepEqual([r.code, r.errs, fs.existsSync(marker), fx.liveUuid()], [0, [], false, 'uuid-b'])
                    assert.strict.deepEqual(r.out, ['目前已是 b@x.com, 未切換(已同步其最新憑證至槽位)', '注意: global config oauthAccount was not the active account, rewritten'])
                    //了結之後帳號數之限制照舊
                    assert.strict.equal((await runSw(['a@x.com'])).code, 4)
                }
                else {
                    assert.strict.deepEqual([r.code, r.out, r.errs], [1, [], ['切換失敗(c@x.com): can not identify the live account; a copy of its credentials was kept in the _backup folder of the slots root (kept-live-credentials.json.<time>.bak). First sign in to that account with claudeLogin, so that its slot holds a login of its own, and only then sign in with Claude Code again']])
                }
            }
        })

        it('a marker that can not be read and only one usable account: exit 1 with what to do about it, not the help', async function() {
            let marker = await cutSwitch()
            fs.writeFileSync(marker, '{')
            fs.rmSync(path.join(p.slotsRoot, 'c@x.com'), { recursive: true })
            fx.putSlot('a', { refreshTokenExpiresAt: Date.now() - 1000 })
            let r = await runSw(['b@x.com'])
            assert.strict.deepEqual([r.code, r.out, r.errs.length], [1, [], 1])
            assert.ok(r.errs[0].startsWith(`切換失敗(b@x.com): the record of an unfinished switch (${path.basename(marker)}) can not be read: `), r.errs[0])
        })

        it('switching to the active account: exit 0, already', async function() {
            let r = await runSw(['a@x.com'])
            assert.strict.equal(r.code, 0)
            assert.ok(r.out[0].startsWith('目前已是 a@x.com, 未切換'), r.out[0])
        })

        it('fewer than 2 slots: help and exit 4, nothing switched', async function() {
            fs.rmSync(path.join(p.slotsRoot, 'b@x.com'), { recursive: true })
            fs.rmSync(path.join(p.slotsRoot, 'c@x.com'), { recursive: true })
            let r = await runSw(['b@x.com'])
            assert.strict.equal(r.code, 4)
            assert.strict.deepEqual(r.out, singleLines(1))
            assert.strict.equal(fx.liveUuid(), 'uuid-a')
            assert.strict.deepEqual(r.errs, [])
        })

        it('a switch that fails after a warning: exit 1 with the reason, then the warning', async function() {
            for (let n of ['a', 'b', 'c']) {
                fx.putSlot(n, { accountUuid: undefined })
            }
            await cutSwitch()
            fs.writeFileSync(p.credPath, cred('b9', { accountUuid: undefined }))
            let real = fs.renameSync
            fs.renameSync = (a, b) => {
                if (path.resolve(b) === p.globalConfigPath) {
                    throw sysErr('ENOSPC')
                }
                return real(a, b)
            }
            let r = null
            try {
                r = await runSw(['c@x.com'])
            }
            finally {
                fs.renameSync = real
            }
            assert.strict.deepEqual([r.code, r.out, r.errs.length], [1, [], 2])
            assert.ok(r.errs[0].startsWith('切換失敗(c@x.com): '), r.errs[0])
            assert.ok(r.errs[1].startsWith('注意: the last switch did not finish '), r.errs[1])
        })

        it('a target that is not a slot: exit 1 and the live account is untouched', async function() {
            let r = await runSw(['zz@x.com'])
            assert.strict.equal(r.code, 1)
            assert.ok(r.errs[0].startsWith('切換失敗(zz@x.com): '), r.errs[0])
            assert.strict.equal(fx.liveUuid(), 'uuid-a')
        })

        it('no email given: exit 1 with the usage', async function() {
            let r = await runSw([])
            assert.strict.equal(r.code, 1)
            assert.strict.deepEqual(r.errs, ['用法: node claudeSwitch.mjs <email>'])
        })

    })


    //根目錄之進入檔以假家目錄之真實子行程執行(USERPROFILE、HOME、CLAUDE_CONFIG_DIR皆指向暫存夾), 只走不查額度之路徑(帳號不足、狀態、參數錯誤), 不連網
    describe('the real command lines (child processes, fake home)', function() {

        let rootOf = (f) => fileURLToPath(new URL(`../${f}`, import.meta.url))
        let cli = (file, args) => {
            let r = spawnSync(process.execPath, [rootOf(file), ...args], {
                env: { ...process.env, USERPROFILE: fx.home, HOME: fx.home, CLAUDE_CONFIG_DIR: fx.opt.configDir },
                cwd: fx.root,
                encoding: 'utf8',
                windowsHide: true,
                timeout: 60000,
            })
            return { code: r.status, out: r.stdout, err: r.stderr }
        }

        beforeEach(function() {
            fs.rmSync(path.join(p.slotsRoot, 'b@x.com'), { recursive: true })
            fs.rmSync(path.join(p.slotsRoot, 'c@x.com'), { recursive: true })
        })

        it('claudeRotate.mjs once with one account: exit 4 with the reason and the help', function() {
            let r = cli('claudeRotate.mjs', [])
            assert.strict.equal(r.code, 4, r.err)
            assert.ok(r.out.includes('帳號不足, 不動作: only 1 account in the list, at least 2 required'), r.out)
            assert.ok(r.out.includes('claudeCapture.mjs'), r.out)
            assert.strict.equal(fx.liveUuid(), 'uuid-a')
        })

        it('claudeRotate.mjs with no account at all: exit 4', function() {
            fs.rmSync(p.slotsRoot, { recursive: true })
            let r = cli('claudeRotate.mjs', [])
            assert.strict.equal(r.code, 4, r.err)
            assert.ok(r.out.includes('only 0 accounts in the list'), r.out)
        })

        it('claudeRotate.mjs --interval 1 --log with one account: prints the help, ends with the reason line, exit 4, registry removed, log written', function() {
            let fp = path.join(fx.root, 'child.log')
            let r = cli('claudeRotate.mjs', ['--interval', '1', '--log', fp])
            assert.strict.equal(r.code, 4, r.err)
            let lines = r.out.split(/\r?\n/).filter((s) => s !== '')
            assert.ok(lines.at(-1).endsWith('監看已停止: 本機帳號不足, 備妥後再啟動'), lines.at(-1))
            assert.ok(!fs.existsSync(fpWatch()))
            assert.strict.equal(fs.readFileSync(fp, 'utf8').split('\n').filter((s) => s !== '').length, lines.length)
        })

        it('claudeRotate.mjs --status and --stop with no watcher: exit 0', function() {
            let r1 = cli('claudeRotate.mjs', ['--status'])
            assert.strict.equal(r1.code, 0, r1.err)
            assert.ok(r1.out.includes('無(本機沒有存活之監看者)'), r1.out)
            let r2 = cli('claudeRotate.mjs', ['--stop'])
            assert.strict.equal(r2.code, 0, r2.err)
            assert.ok(r2.out.includes('無存活之監看者, 不需停止'), r2.out)
        })

        it('claudeRotate.mjs with an unknown argument (--help): exit 2, usage on stderr, nothing created', function() {
            let r = cli('claudeRotate.mjs', ['--help'])
            assert.strict.equal(r.code, 2)
            assert.ok(r.err.includes('不認得的參數: --help'), r.err)
            assert.ok(r.err.includes('用法: node claudeRotate.mjs'), r.err)
            assert.strict.equal(r.out, '')
            assert.ok(!fs.existsSync(fpWatch()))
        })

        it('claudeList.mjs with one account: lists it and prints the help, exit 0', function() {
            let r = cli('claudeList.mjs', [])
            assert.strict.equal(r.code, 0, r.err)
            assert.ok(r.out.includes('* a@x.com'), r.out)
            assert.ok(r.out.includes('本機目前只有 1 個帳號'), r.out)
        })

        it('claudeCapture.mjs: saves the active account; the warnings of the result are printed', async function() {
            let r1 = cli('claudeCapture.mjs', [])
            assert.strict.deepEqual([r1.code, r1.out.trim()], [0, '已存入槽位: a@x.com(方案: (未知))'], r1.err)
            fs.rmSync(path.join(p.slotsRoot, '_active.json'), { force: true })
            fx.putSlot('b', { accountUuid: undefined })
            await cutSwitch()
            fs.writeFileSync(p.credPath, cred('b1', { accountUuid: undefined }))
            let r2 = cli('claudeCapture.mjs', [])
            assert.strict.equal(r2.code, 0, r2.err)
            assert.match(r2.out, /^已存入槽位: b@x\.com\(方案: \(未知\)\)\r?\n注意: the last switch did not finish and /)
            assert.strict.equal(r2.out.trim().split('\n').length, 2)
        })

        it('claudeCapture.mjs: the slot already holds newer credentials of the same login: exit 0, says that nothing was overwritten and why; the slot is left as it is', function() {
            let fp = path.join(p.slotsRoot, 'a@x.com', '.credentials.json')
            fx.putSlot('a')
            fs.writeFileSync(p.credPath, cred('a'))
            fs.writeFileSync(fp, cred('a2', { accountUuid: 'uuid-a' }))
            let r = cli('claudeCapture.mjs', [])
            assert.strict.deepEqual([r.code, r.out.trim().split(/\r?\n/)], [0, [
                '槽位所存者較新, 未覆寫: a@x.com(方案: (未知))',
                '注意: the slot of a@x.com already holds newer credentials of the login in use, so the slot was left as it is',
            ]], r.err)
            assert.strict.equal(fs.readFileSync(fp, 'utf8'), cred('a2', { accountUuid: 'uuid-a' }))
        })

        it('claudeCapture.mjs: the login in use is the one another slot holds: exit 1 on stderr with where it is kept and what to do next, and the warnings that came before it; no slot credentials changed', function() {
            fs.writeFileSync(p.credPath, cred('a', { accountUuid: undefined }))
            fx.putSlot('b', { accountUuid: undefined })
            fs.copyFileSync(path.join(p.slotsRoot, 'b@x.com', '.credentials.json'), p.credPath)
            fs.rmSync(path.join(p.slotsRoot, '_active.json'), { force: true })
            let before = fs.readFileSync(path.join(p.slotsRoot, 'a@x.com', '.credentials.json'), 'utf8')
            let r = cli('claudeCapture.mjs', [])
            assert.strict.deepEqual([r.code, r.out], [1, ''])
            assert.strict.deepEqual(r.err.trim().split(/\r?\n/), [
                '收錄失敗: the live credentials belong to b@x.com while the global config names a@x.com, so they were not saved as a@x.com; they were saved to the slot of that account; run claudeSwitch to b@x.com to keep using it, or to another account you want to use',
                '注意: account switched outside this package (was a@x.com); the slot of a@x.com may be stale: sign it in again (claudeLogin)',
            ])
            assert.strict.equal(fs.readFileSync(path.join(p.slotsRoot, 'a@x.com', '.credentials.json'), 'utf8'), before)
        })

        it('claudeList.mjs --help: exit 2', function() {
            let r = cli('claudeList.mjs', ['--help'])
            assert.strict.equal(r.code, 2)
            assert.ok(r.err.includes('用法: node claudeList.mjs [--quota]'), r.err)
        })

        it('claudeSwitch.mjs with one account: help and exit 4, nothing switched', function() {
            let r = cli('claudeSwitch.mjs', ['b@x.com'])
            assert.strict.equal(r.code, 4, r.err)
            assert.ok(r.out.includes('claudeCapture.mjs'), r.out)
            assert.strict.equal(fx.liveUuid(), 'uuid-a')
        })

        it('claudeSwitch.mjs with an unfinished switch and one usable account: settles it, exit 0', async function() {
            fx.putSlot('b')
            let marker = await cutSwitch()
            fx.putSlot('a', { refreshTokenExpiresAt: Date.now() - 1000 })
            let r = cli('claudeSwitch.mjs', ['b@x.com'])
            assert.strict.deepEqual([r.code, fs.existsSync(marker), fx.liveUuid()], [0, false, 'uuid-b'], r.err)
            assert.ok(r.out.startsWith('目前已是 b@x.com, 未切換'), r.out)
        })

        it('claudeSwitch.mjs without an email: exit 1', function() {
            let r = cli('claudeSwitch.mjs', [])
            assert.strict.equal(r.code, 1)
            assert.ok(r.err.includes('用法: node claudeSwitch.mjs <email>'), r.err)
        })

    })

})
