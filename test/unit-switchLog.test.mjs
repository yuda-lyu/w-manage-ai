import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import cp from 'child_process'
import { syncBuiltinESMExports } from 'module'
import { EventEmitter } from 'events'
import { PassThrough } from 'stream'
import { mock } from 'node:test'
import assert from 'assert'
import WManageAi from '../src/WManageAi.mjs'
import { getSessionHint, errBrief, safeEmail, getClaudeVersion } from '../src/claudeSwitchLog.mjs'
import { writeTextAtomic } from '../src/claudeStore.mjs'
import { fmtTime } from '../src/cliCommon.mjs'
import { runSwitchCli } from '../src/cliSwitch.mjs'
import { runRotateCli } from '../src/cliRotate.mjs'
import { createFixture, cred, profile, win, recorder, observe } from './tools/claudeFixture.mjs'


//切換步驟日誌(R11)與切換後提示(R12); 全程假憑證與暫存資料夾, 不碰真實帳號
//Claude Code版本以claudeExe指定假的VS Code外掛路徑(版本由資料夾名取得, 不起行程), 要驗起行程者才以node本身充當claude


let { switchClaude, rotateClaude, startRotateClaude, getClaudePaths } = WManageAi


let fx = null
let restores = []


//extExe, 假的VS Code外掛內建claude.exe路徑, 版本取自資料夾名; 預設建立空檔(資料夾名之版本只在執行檔存在時採用), make:false則不建
let extExe = (v, { make = true } = {}) => {
    let fp = path.join(fx.root, 'extensions', `anthropic.claude-code-${v}-win32-x64`, 'resources', 'native-binary', 'claude.exe')
    if (make && !fs.existsSync(fp)) {
        fs.mkdirSync(path.dirname(fp), { recursive: true })
        fs.writeFileSync(fp, '')
    }
    return fp
}


//base, 各案共用之opt: 假claude版本9.8.7
let base = (o = {}) => ({ ...fx.opt, claudeExe: extExe('9.8.7'), ...o })


let logPath = () => path.join(fx.opt.slotsRoot, '_switch.log')


let LINE = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) \[pid (\d+)\] (.*)$/


//readLog, 日誌之訊息部分(驗每行皆為「時戳 [pid N] 訊息」且pid為本行程)
let readLog = (fp = logPath()) => {
    let lines = fs.readFileSync(fp, 'utf8').split('\n').filter((s) => s !== '')
    return lines.map((s) => {
        let m = LINE.exec(s)
        assert.ok(m, `line format: ${s}`)
        assert.strict.equal(Number(m[2]), process.pid)
        return m[3]
    })
}


//SESSION_HINT, 本行程之環境變數下之切換後提示
let SESSION_HINT = getSessionHint()


let START = (src, from, to, ver = '9.8.7') => `切換開始: 來源=${src}, ${from} -> ${to}, Claude Code版本=${ver}`
let LOCKED = '取得Claude Code之鎖: 成功'
let S1 = '步驟1 寫回使用中帳號至槽位'
let S2 = '步驟2 備份全域設定並產生新內容'
let S3 = '步驟3 寫入目標憑證'
let S4 = '步驟4 寫入全域設定之oauthAccount'
let S5 = '步驟5 回讀核對'


let OK_LINES = (src, from = 'a@x.com', to = 'b@x.com', ver = '9.8.7') => [
    START(src, from, to, ver), LOCKED, `${S1}: 成功(${from})`, `${S2}: 成功`, `${S3}: 成功`, `${S4}: 成功`, `${S5}: 成功`, `切換結束: 已切換 ${from} -> ${to}`, SESSION_HINT,
]


//flush, 讓已就緒之事件與微任務跑完(setImmediate不受假時鐘影響)
let flush = async () => {
    for (let i = 0; i < 5; i++) {
        await new Promise((resolve) => setImmediate(resolve))
    }
}


//ended, 子行程是否於上限(真實時間)內結束
let ended = async (proc, ms) => {
    if (proc.exitCode !== null || proc.signalCode !== null) {
        return true
    }
    return await Promise.race([new Promise((resolve) => proc.once('exit', () => resolve(true))), observe(ms).then(() => false)])
}


//patch, 換掉物件之方法並於afterEach還原
let patch = (obj, name, fn) => {
    let real = obj[name]
    obj[name] = fn(real)
    restores.push(() => {
        obj[name] = real
    })
}


//spyVersionSpawn, 攔截取版本之子行程(args含--version); alt給了即改起該程式碼, 回傳紀錄(每次起時任一Claude Code之鎖是否已存在)
function spyVersionSpawn(alt, onProc) {
    let seen = []
    let p = getClaudePaths(fx.opt)
    let locks = [...p.credLocks, p.configLock].map((l) => l.dir)
    let real = cp.spawn
    cp.spawn = (file, args, o) => {
        if (Array.isArray(args) && args.includes('--version')) {
            seen.push({ lockHeld: locks.some((d) => fs.existsSync(d)) })
            if (typeof alt === 'function') {
                return alt()
            }
            if (alt) {
                let proc = real(process.execPath, ['-e', alt], o)
                if (onProc) {
                    onProc(proc)
                }
                return proc
            }
        }
        return real(file, args, o)
    }
    syncBuiltinESMExports()
    restores.push(() => {
        cp.spawn = real
        syncBuiltinESMExports()
    })
    return seen
}


describe('unit-switchLog', function() {
    this.timeout(60000)

    beforeEach(function() {
        fx = createFixture('swlog')
        for (let n of ['a', 'b', 'c']) {
            fx.putSlot(n)
        }
        fx.putLive('a')
    })

    afterEach(function() {
        for (let r of restores.splice(0).reverse()) {
            r()
        }
        fx.cleanup()
    })


    describe('one switch, every step on its own line', function() {

        it('a successful switch: the default file <slotsRoot>/_switch.log, start line, lock, steps 1 to 5, result and the hint', async function() {
            let t0 = fmtTime(Date.now())
            let r = await switchClaude('B@X.com', base())
            let t1 = fmtTime(Date.now())
            assert.strict.deepEqual(r, { from: 'a@x.com', to: 'b@x.com', already: false, changed: false, warnings: [] })
            assert.strict.deepEqual(readLog(), OK_LINES('程式庫呼叫'))
            for (let s of fs.readFileSync(logPath(), 'utf8').split('\n').filter((x) => x !== '')) {
                let at = LINE.exec(s)[1]
                assert.ok(at >= t0 && at <= t1, `UTC+8 time ${at} not within ${t0} .. ${t1}`)
            }
        })

        it('switching to the active account: one reason line, no steps 2 to 5, no hint', async function() {
            let r = await switchClaude('a@x.com', base())
            assert.strict.equal(r.already, true)
            assert.strict.deepEqual(readLog(), [START('程式庫呼叫', 'a@x.com', 'a@x.com'), LOCKED, `${S1}: 成功(a@x.com)`, '切換結束: 未切換(目前已是 a@x.com, 其最新憑證已同步至槽位)'])
        })

        it('expectFrom not matching (changed): one reason line with the expected and the current account', async function() {
            let r = await switchClaude('c@x.com', base({ expectFrom: 'b@x.com' }))
            assert.strict.equal(r.changed, true)
            assert.strict.deepEqual(readLog(), [START('程式庫呼叫', 'a@x.com', 'c@x.com'), LOCKED, '切換結束: 未切換(使用中帳號不符預期: 預期 b@x.com, 現為 a@x.com)'])
        })

        it('expectFrom while there is no active credential: the current account is named as none', async function() {
            fs.rmSync(path.join(fx.opt.configDir, '.credentials.json'))
            await switchClaude('b@x.com', base({ expectFrom: 'a@x.com' }))
            assert.strict.equal(readLog().at(-1), '切換結束: 未切換(使用中帳號不符預期: 預期 a@x.com, 現為 (無))')
        })

        it('a target that is not a slot: one reason line, nothing locked, the error is unchanged', async function() {
            await assert.rejects(switchClaude('zz@x.com', base()), (e) => e.message === 'target account not found in slots: run claudeLogin zz@x.com to add it first')
            assert.strict.deepEqual(readLog(), [START('程式庫呼叫', 'a@x.com', 'zz@x.com'), '切換結束: 未切換(目標槽位不存在)'])
        })

        it('a target with invalid credentials: one reason line', async function() {
            fs.writeFileSync(path.join(fx.opt.slotsRoot, 'b@x.com', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'fake-at-b' } }))
            await assert.rejects(switchClaude('b@x.com', base()), (e) => e.message === 'target slot has invalid credentials: run claudeLogin b@x.com to sign in to it again')
            assert.strict.deepEqual(readLog(), [START('程式庫呼叫', 'a@x.com', 'b@x.com'), '切換結束: 未切換(目標憑證無效)'])
        })

        it('a target whose login has expired: one reason line', async function() {
            fx.putSlot('b', { refreshTokenExpiresAt: Date.now() - 1000 })
            await assert.rejects(switchClaude('b@x.com', base()), (e) => e.message === 'target login has expired: run claudeLogin b@x.com to sign in to it again')
            assert.strict.deepEqual(readLog(), [START('程式庫呼叫', 'a@x.com', 'b@x.com'), '切換結束: 未切換(目標登入已過期)'])
        })

        it('an unreadable target slot file is a failure of the reading step (not a reason line)', async function() {
            fs.writeFileSync(path.join(fx.opt.slotsRoot, 'b@x.com', '.claude.json'), '{broken')
            await assert.rejects(switchClaude('b@x.com', base()), { name: 'Error', message: 'slot b@x.com: can not parse .claude.json: sign in to b@x.com again with claudeLogin' })
            assert.strict.deepEqual(readLog(), [START('程式庫呼叫', 'a@x.com', 'b@x.com'), '讀取目標槽位: 失敗 (Error)', '切換結束: 失敗'])
        })

        it('no live credentials: step 1 is skipped with its warning, the rest goes on; the previous account is none', async function() {
            fs.rmSync(path.join(fx.opt.configDir, '.credentials.json'))
            await switchClaude('b@x.com', base())
            assert.strict.deepEqual(readLog(), [
                START('程式庫呼叫', '(未辨識)', 'b@x.com'), LOCKED, `${S1}: 略過(無使用中憑證)`, '警告: no live credentials, nothing saved before switching',
                `${S2}: 成功`, `${S3}: 成功`, `${S4}: 成功`, `${S5}: 成功`, '切換結束: 已切換 (無) -> b@x.com', SESSION_HINT,
            ])
        })

        it('no global config: steps 2 and 4 are skipped, with one warning', async function() {
            fs.rmSync(fx.opt.globalConfigPath)
            await switchClaude('b@x.com', base())
            let lines = readLog()
            assert.strict.deepEqual(lines.slice(3, 8), [`${S2}: 略過(找不到全域設定)`, `${S3}: 成功`, `${S4}: 略過(找不到全域設定)`, '警告: global config not found, oauthAccount not written', `${S5}: 成功`])
            assert.strict.equal(lines.at(-1), SESSION_HINT)
        })

        it('a live account that is not in slots is saved, with its warning', async function() {
            fx.putLive('z')
            await switchClaude('b@x.com', base())
            assert.strict.deepEqual(readLog().slice(1, 4), [LOCKED, '警告: live account was not in slots, saved it automatically', `${S1}: 成功(z@x.com)`])
        })

        it('a verification warning after writing (the global config is not the target) is logged; the same account under a changed email is the target', async function() {
            fs.writeFileSync(path.join(fx.opt.slotsRoot, 'b@x.com', '.claude.json'), JSON.stringify({ oauthAccount: { ...profile('b'), emailAddress: 'other@x.com' } }))
            assert.strict.deepEqual((await switchClaude('b@x.com', base())).warnings, [])
            fx.resetLive('a')
            let real = fs.renameSync
            fs.renameSync = (a, b) => {
                real(a, b)
                if (path.resolve(b) === path.resolve(fx.opt.globalConfigPath)) {
                    fs.writeFileSync(b, JSON.stringify({ oauthAccount: profile('c') })) //寫妥後即被他方改為另一帳號
                }
            }
            try {
                let r = await switchClaude('b@x.com', base())
                assert.strict.deepEqual(r.warnings, ['verify: global config oauthAccount is not the target account'])
            }
            finally {
                fs.renameSync = real
            }
            assert.ok(readLog().includes('警告: verify: global config oauthAccount is not the target account'))
        })

        it('a live account that can not be identified: the step 1 failure line and the result line', async function() {
            fs.writeFileSync(fx.opt.globalConfigPath, JSON.stringify({ other: 1 }))
            fs.writeFileSync(path.join(fx.opt.configDir, '.credentials.json'), cred('z'))
            await assert.rejects(switchClaude('b@x.com', base()), /identify/)
            assert.strict.deepEqual(readLog(), [START('程式庫呼叫', '(未辨識)', 'b@x.com'), LOCKED, `${S1}: 失敗 (Error)`, '切換結束: 失敗'])
        })

        it('a lock that can not be created: the lock step fails and names the lock', async function() {
            fs.rmSync(fx.opt.configDir, { recursive: true })
            await assert.rejects(switchClaude('b@x.com', base()), /can not create lock/)
            assert.strict.deepEqual(readLog(), [START('程式庫呼叫', '(未辨識)', 'b@x.com'), '取得鎖: 失敗 (Error) can not create lock .oauth_refresh.lock (code ENOENT)', '切換結束: 失敗'])
        })

        it('writing the target credentials fails: the step 3 failure line carries the system error code', async function() {
            let cp0 = path.join(fx.opt.configDir, '.credentials.json')
            patch(fs, 'renameSync', (real) => (a, b) => {
                if (path.resolve(b) === path.resolve(cp0)) {
                    throw Object.assign(new Error('denied'), { code: 'EPERM' })
                }
                return real(a, b)
            })
            await assert.rejects(switchClaude('b@x.com', base()), { message: 'can not write .credentials.json: operation failed (code EPERM)' })
            assert.strict.deepEqual(readLog().slice(-3), [`${S2}: 成功`, `${S3}: 失敗 (Error EPERM)`, '切換結束: 失敗'])
        })

        it('a target file held for a moment: the write is retried up to 10 times and then succeeds; one more failure gives up', async function() {
            let fp = path.join(fx.opt.configDir, 'held.json')
            let n = 0
            let limit = 10
            patch(fs, 'renameSync', (real) => (a, b) => {
                if (path.resolve(b) === path.resolve(fp) && ++n <= limit) {
                    throw Object.assign(new Error('denied'), { code: 'EPERM' })
                }
                return real(a, b)
            })
            writeTextAtomic(fp, 'x')
            assert.strict.deepEqual([fs.readFileSync(fp, 'utf8'), n], ['x', 11])
            n = 0
            limit = 11
            assert.throws(() => writeTextAtomic(fp, 'y'), { code: 'EPERM', message: 'can not write held.json: operation failed (code EPERM)' })
            assert.strict.deepEqual([fs.readFileSync(fp, 'utf8'), n], ['x', 11])
        })

        it('writing the global config fails: step 3 stays logged as done, then the step 4 failure line and the line that the credentials were restored', async function() {
            let gp = path.resolve(fx.opt.globalConfigPath)
            patch(fs, 'renameSync', (real) => (a, b) => {
                if (path.resolve(b) === gp) {
                    throw Object.assign(new Error('denied'), { code: 'EPERM' })
                }
                return real(a, b)
            })
            await assert.rejects(switchClaude('b@x.com', base()), { message: `can not write ${path.basename(gp)}: operation failed (code EPERM)` })
            assert.strict.deepEqual(readLog().slice(-4), [`${S3}: 成功`, `${S4}: 失敗 (Error EPERM)`, '還原使用中憑證: 成功(已還原為切換前之內容)', '切換結束: 失敗'])
        })

        it('reading back gives another account: the step 5 failure line', async function() {
            let cp0 = path.resolve(fx.opt.configDir, '.credentials.json')
            let old = fs.readFileSync(cp0, 'utf8')
            let written = false
            patch(fs, 'renameSync', (real) => (a, b) => {
                real(a, b)
                if (path.resolve(b) === cp0) {
                    written = true
                }
            })
            patch(fs, 'readFileSync', (real) => (fp, ...a) => {
                if (written && typeof fp === 'string' && path.resolve(fp) === cp0) {
                    return old //寫入後之回讀得到舊帳號
                }
                return real(fp, ...a)
            })
            await assert.rejects(switchClaude('b@x.com', base()), /verify failed/)
            assert.strict.deepEqual(readLog().slice(-2), [`${S5}: 失敗 (Error)`, '切換結束: 失敗'])
        })

        it('locks taken over after the last write: the warning names them all, in the result and in the log', async function() {
            let lockDirs = ['.oauth_refresh.lock', '.storage-write.lock'].map((n) => path.join(fx.opt.configDir, n))
            let cp0 = path.resolve(fx.opt.configDir, '.credentials.json')
            let gp = path.resolve(fx.opt.globalConfigPath)
            let broken = false
            patch(globalThis, 'setInterval', (real) => (fn, ms, ...a) => real(fn, ms === 5000 ? 10 : ms, ...a))
            patch(fs, 'renameSync', (real) => (a, b) => {
                real(a, b)
                if (path.resolve(b) === gp) {
                    let past = new Date(Date.now() - 60000)
                    for (let d of lockDirs) {
                        fs.utimesSync(d, past, past) //他方接手
                    }
                    broken = true
                }
            })
            patch(fs, 'readFileSync', (real) => (fp, ...a) => {
                if (broken && typeof fp === 'string' && path.resolve(fp) === cp0) {
                    broken = false
                    return '{' //回讀一次解析失敗而稍候, 讓鎖之計時器有機會察覺
                }
                return real(fp, ...a)
            })
            let r = await switchClaude('b@x.com', base())
            assert.strict.deepEqual(r.warnings, ['lock taken over while held: .oauth_refresh.lock, .storage-write.lock'])
            assert.strict.equal(readLog().at(-1), '警告: lock taken over while held: .oauth_refresh.lock, .storage-write.lock')
        })

    })


    describe('where the log goes and when it is off', function() {

        it('switchLog false: no log file, no version process, no error', async function() {
            let seen = spyVersionSpawn()
            let r = await switchClaude('b@x.com', base({ switchLog: false, claudeExe: process.execPath }))
            assert.strict.deepEqual(r.warnings, [])
            assert.ok(!fs.existsSync(logPath()))
            assert.strict.deepEqual(seen, [])
        })

        it('switchLog false with a failing switch: still no log file', async function() {
            await assert.rejects(switchClaude('zz@x.com', base({ switchLog: false })), /not found/)
            assert.ok(!fs.existsSync(logPath()))
        })

        it('switchLog as a path: written there (the folder is created) and nothing in the default place', async function() {
            let fp = path.join(fx.root, 'logs', 'deep', 's.log')
            await switchClaude('b@x.com', base({ switchLog: fp }))
            assert.strict.deepEqual(readLog(fp), OK_LINES('程式庫呼叫'))
            assert.ok(!fs.existsSync(logPath()))
        })

        it('switchLog of an unexpected value counts as not given: the default file is used', async function() {
            for (let v of [undefined, null, '', 123, true, 'a\u0000b', {}]) {
                fs.rmSync(logPath(), { force: true })
                fx.resetLive('a')
                await switchClaude('b@x.com', base({ switchLog: v }))
                assert.strict.equal(readLog().length, 9, `switchLog=${String(v)}`)
            }
        })

        it('with opt.debug an unexpected switchLog or trigger is warned about, without echoing the value', async function() {
            let msgs = []
            await switchClaude('b@x.com', base({ debug: true, funLog: (m) => msgs.push(m), switchLog: 123, trigger: 'zzz' }))
            assert.strict.deepEqual(msgs, [
                '[w-manage-ai switchClaude] invalid opt.switchLog: must be a path string or false, using the default',
                '[w-manage-ai switchClaude] invalid opt.trigger: must be a trigger name, using default \'library\'',
            ])
        })

        it('the log rotates at 1 MB: the old file is renamed to .1 and writing goes on in a new one', async function() {
            fs.writeFileSync(logPath(), 'x'.repeat(1048577))
            await switchClaude('b@x.com', base())
            assert.strict.equal(fs.statSync(`${logPath()}.1`).size, 1048577)
            assert.strict.deepEqual(readLog(), OK_LINES('程式庫呼叫'))
        })

        it('a log that can not be written does not stop the switch: one warning, once', async function() {
            let dir = path.join(fx.root, 'is-a-folder')
            fs.mkdirSync(dir)
            let r = await switchClaude('b@x.com', base({ switchLog: dir }))
            assert.strict.equal(r.to, 'b@x.com')
            assert.strict.equal(fx.liveUuid(), 'uuid-b')
            assert.strict.deepEqual(r.warnings, ['switch log not written (code EISDIR)'])
        })

        it('a log that can not be written with the other outcomes (already, changed): one warning too', async function() {
            let dir = path.join(fx.root, 'is-a-folder')
            fs.mkdirSync(dir)
            let r1 = await switchClaude('a@x.com', base({ switchLog: dir }))
            assert.strict.deepEqual(r1.warnings, ['switch log not written (code EISDIR)'])
            let r2 = await switchClaude('b@x.com', base({ switchLog: dir, expectFrom: 'c@x.com' }))
            assert.strict.deepEqual(r2.warnings, ['switch log not written (code EISDIR)'])
        })

        it('a log that can not be written keeps the error of a failing switch unchanged', async function() {
            let dir = path.join(fx.root, 'is-a-folder')
            fs.mkdirSync(dir)
            await assert.rejects(switchClaude('zz@x.com', base({ switchLog: dir })), (e) => e.message === 'target account not found in slots: run claudeLogin zz@x.com to add it first')
        })

    })


    describe('trigger source', function() {

        it('the values of opt.trigger are written in Chinese; anything else (and none) is a library call', async function() {
            let want = [['manual', '手動'], ['rotate-once', '輪換(單次)'], ['rotate-watch', '輪換(監看)'], ['library', '程式庫呼叫'], ['nope', '程式庫呼叫'], ['toString', '程式庫呼叫'], [1, '程式庫呼叫'], [undefined, '程式庫呼叫']]
            for (let [v, label] of want) {
                fs.rmSync(logPath(), { force: true })
                fx.resetLive('a')
                await switchClaude('b@x.com', base({ trigger: v }))
                assert.strict.equal(readLog()[0], START(label, 'a@x.com', 'b@x.com'), `trigger=${String(v)}`)
            }
        })

        it('claudeSwitch.mjs writes manual', async function() {
            let out = []
            let code = await runSwitchCli(['b@x.com'], { opt: base({ trigger: 'rotate-watch' }), out: (s) => out.push(s), err: () => {}, observeMs: 0 })
            assert.strict.equal(code, 0)
            assert.strict.deepEqual(readLog(), OK_LINES('手動'))
        })

        it('rotateClaude writes a single rotation, whatever opt.trigger says', async function() {
            let r = await rotateClaude(base({ funGetQuota: fx.quota({ a: [win(100)], b: [win(0)], c: [win(0)] }), trigger: 'manual' }))
            assert.strict.equal(r.action, 'switched')
            assert.strict.deepEqual(readLog(), OK_LINES('輪換(單次)'))
        })

        it('startRotateClaude writes a watching rotation', async function() {
            let rec = recorder()
            let h = startRotateClaude(base({ funGetQuota: fx.quota({ a: [win(100)], b: [win(0)], c: [win(0)] }), intervalMs: 20, stopAfterSwitch: true, onTrace: rec.onTrace }))
            await h.done
            assert.strict.deepEqual(readLog(), OK_LINES('輪換(監看)'))
        })

        it('claudeRotate.mjs once and watching write their own source', async function() {
            let env = () => ({ opt: base({ funGetQuota: fx.quota({ a: [win(100)], b: [win(0)], c: [win(0)] }) }), out: () => {} })
            assert.strict.equal(await runRotateCli([], env()), 0)
            assert.strict.equal(readLog()[0], START('輪換(單次)', 'a@x.com', 'b@x.com'))
            fx.resetLive('a')
            fs.rmSync(logPath())
            fs.rmSync(path.join(fx.opt.slotsRoot, '_rotate.json'))
            assert.strict.equal(await runRotateCli(['--interval', '1', '--until-switched'], { ...env(), extra: { intervalMs: 20, stopPollMs: 5 } }), 0)
            assert.strict.equal(readLog()[0], START('輪換(監看)', 'a@x.com', 'b@x.com'))
        })

        it('rotation passes switchLog on: false writes nothing, a path is used', async function() {
            let q = () => fx.quota({ a: [win(100)], b: [win(0)], c: [win(0)] })
            await rotateClaude(base({ funGetQuota: q(), switchLog: false }))
            assert.ok(!fs.existsSync(logPath()))
            assert.strict.equal(fx.liveUuid(), 'uuid-b')
            fx.resetLive('a')
            fs.rmSync(path.join(fx.opt.slotsRoot, '_rotate.json'))
            let fp = path.join(fx.root, 'r.log')
            await rotateClaude(base({ funGetQuota: q(), switchLog: fp }))
            assert.strict.deepEqual(readLog(fp), OK_LINES('輪換(單次)'))
            assert.ok(!fs.existsSync(logPath()))
        })

        it('a rotation that does not reach a switch writes nothing', async function() {
            let r = await rotateClaude(base({ funGetQuota: fx.quota({ a: [win(10)], b: [win(0)], c: [win(0)] }) }))
            assert.strict.equal(r.action, 'keep')
            assert.ok(!fs.existsSync(logPath()))
        })

        it('a rotation overtaken by another switch records the reason', async function() {
            let table = {
                a: [win(100)],
                b: () => {
                    fx.putLive('c') //判斷期間他方切換
                    return { ok: true, windows: [win(0)] }
                },
                c: [win(0)],
            }
            let r = await rotateClaude(base({ funGetQuota: fx.quota(table) }))
            assert.strict.equal(r.action, 'changed')
            assert.strict.equal(readLog().at(-1), '切換結束: 未切換(使用中帳號不符預期: 預期 a@x.com, 現為 c@x.com)')
        })

    })


    describe('Claude Code version in the start line', function() {

        it('the folder name of the VS Code extension is the version (no process), and the newest extension is used by default', async function() {
            let seen = spyVersionSpawn()
            assert.strict.equal(await getClaudeVersion(extExe('2.1.346')), '2.1.346')
            let home = path.join(fx.root, 'fakehome')
            for (let v of ['1.2.3', '1.10.0']) {
                let dir = path.join(home, '.vscode', 'extensions', `anthropic.claude-code-${v}-win32-x64`, 'resources', 'native-binary')
                fs.mkdirSync(dir, { recursive: true })
                fs.writeFileSync(path.join(dir, process.platform === 'win32' ? 'claude.exe' : 'claude'), '')
            }
            for (let k of ['USERPROFILE', 'HOME']) {
                let bak = process.env[k]
                restores.push(() => {
                    if (bak === undefined) {
                        delete process.env[k]
                    }
                    else {
                        process.env[k] = bak
                    }
                })
                process.env[k] = home
            }
            assert.strict.equal(await getClaudeVersion(undefined), '1.10.0')
            assert.strict.equal(await getClaudeVersion(null), '1.10.0')
            assert.strict.deepEqual(seen, [])
        })

        it('a given extension path whose claude.exe does not exist gives no version, without running a process', async function() {
            let seen = spyVersionSpawn()
            assert.strict.equal(await getClaudeVersion(extExe('2.1.346', { make: false })), '')
            await switchClaude('b@x.com', base({ claudeExe: extExe('3.4.5', { make: false }) }))
            assert.strict.equal(readLog()[0], START('程式庫呼叫', 'a@x.com', 'b@x.com', '未知'))
            assert.strict.deepEqual(seen, [])
        })

        it('otherwise <exe> --version is run, before any Claude Code lock is taken', async function() {
            //版本查詢之時限固定為5秒, 整機負載高時真子行程可能來不及起好: 以立即印出並結束之替身代之; 真子行程之讀取由「the output is read for x.y.z」驗
            let seen = spyVersionSpawn(() => {
                let proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() })
                setImmediate(() => {
                    proc.stdout.on('end', () => proc.emit('close', 0, null))
                    proc.stdout.end('3.4.5 (Claude Code)\n')
                })
                return proc
            })
            await switchClaude('b@x.com', base({ claudeExe: process.execPath }))
            assert.strict.equal(readLog()[0], START('程式庫呼叫', 'a@x.com', 'b@x.com', '3.4.5'))
            assert.strict.deepEqual(seen, [{ lockHeld: false }])
        })

        it('an executable that can not run, or an invalid claudeExe, gives unknown and no process runs for an invalid one', async function() {
            let seen = spyVersionSpawn()
            for (let v of ['', 123, 'a\u0000b', {}]) {
                assert.strict.equal(await getClaudeVersion(v), '', `claudeExe=${String(v)}`)
            }
            assert.strict.deepEqual(seen, [])
            assert.strict.equal(await getClaudeVersion(path.join(fx.root, 'no-such-claude.exe')), '')
            await switchClaude('b@x.com', base({ claudeExe: 123 }))
            assert.strict.equal(readLog()[0], START('程式庫呼叫', 'a@x.com', 'b@x.com', '未知'))
            assert.strict.equal(fx.liveUuid(), 'uuid-b')
        })

        it('a non-zero exit or an output without a version gives unknown', async function() {
            spyVersionSpawn('console.log("9.9.9"); process.exit(1)')
            assert.strict.equal(await getClaudeVersion(process.execPath), '')
            restores.splice(0).reverse().forEach((r) => r())
            spyVersionSpawn('console.log("no version here")')
            assert.strict.equal(await getClaudeVersion(process.execPath), '')
        })

        it('the output is read for x.y.z', async function() {
            spyVersionSpawn('console.log("3.4.5 (Claude Code)")')
            assert.strict.equal(await getClaudeVersion(process.execPath, { timeoutMs: 60000 }), '3.4.5')
        })

        //子行程印出版本後即結束, 其衍生行程仍握著輸出管道9秒
        //衍生行程須detached: Windows上libuv會隨父行程結束而終止非detached之子行程, 管道隨即關閉
        let holdPipe = 'console.log("3.4.5"); let c = require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 9000)"], { stdio: ["ignore", "inherit", "inherit"], detached: true, windowsHide: true }); c.unref()'

        it('a grandchild that keeps the pipe open does not hold the lookup, and the pipe is released so the command line can exit', async function() {
            let proc = null
            spyVersionSpawn(holdPipe, (p) => {
                proc = p
            })
            let t0 = Date.now()
            assert.strict.equal(await getClaudeVersion(process.execPath), '3.4.5')
            let ms = Date.now() - t0
            assert.ok(ms < 4000, `took ${ms} ms`)
            assert.strict.equal(proc.stdout.destroyed, true)
            assert.strict.equal(proc.stderr.destroyed, true)
        })

        it('the cap is 5 s by default when the process does not end, and the process is terminated then', async function() {
            let proc = null
            spyVersionSpawn('setTimeout(() => {}, 30000)', (p) => {
                proc = p
            })
            mock.timers.enable({ apis: ['setTimeout'] })
            try {
                let done = null
                getClaudeVersion(process.execPath).then((v) => {
                    done = v
                })
                await flush()
                mock.timers.tick(4999)
                await flush()
                assert.strict.equal(done, null)
                mock.timers.tick(1)
                await flush()
                assert.strict.equal(done, '')
            }
            finally {
                mock.timers.reset()
            }
            assert.strict.equal(await ended(proc, 5000), true)
        })

        it('the grace for a held pipe is 500 ms after the process ended', async function() {
            let proc = null
            spyVersionSpawn(holdPipe, (p) => {
                proc = p
            })
            mock.timers.enable({ apis: ['setTimeout'] })
            try {
                let done = null
                getClaudeVersion(process.execPath).then((v) => {
                    done = v
                })
                await flush()
                assert.strict.equal(await ended(proc, 10000), true)
                await observe(200) //讓已寫出之stdout讀入(真實計時器)
                mock.timers.tick(499)
                await flush()
                assert.strict.equal(done, null)
                mock.timers.tick(1)
                await flush()
                assert.strict.equal(done, '3.4.5')
            }
            finally {
                mock.timers.reset()
            }
        })

        it('no timer of the lookup stays behind to delay the exit of the command line', async function() {
            spyVersionSpawn('console.log("3.4.5")')
            let count = () => process.getActiveResourcesInfo().filter((x) => x === 'Timeout').length
            await flush() //mocha於async案之第一個await之後才建該案之逾時計時器
            let n = count()
            assert.strict.equal(await getClaudeVersion(process.execPath), '3.4.5')
            assert.ok(count() <= n, `timers ${n} -> ${count()}`)
        })

        it('the cap is the given one, also while the output of an ended process is not settled yet', async function() {
            spyVersionSpawn(holdPipe)
            let t0 = Date.now()
            assert.strict.equal(await getClaudeVersion(process.execPath, { timeoutMs: 400 }), '')
            let ms = Date.now() - t0
            assert.ok(ms < 2500, `took ${ms} ms`)
        })

    })


    describe('no credential ever reaches the log', function() {

        let SENT = ['SENTINEL-ACCESS-71f3', 'SENTINEL-REFRESH-9c2e', 'SENTINEL-EXTRA-44ab', 'SENTINEL-BROKEN-5d0a']

        let sentinelCred = (n) => cred(n, { accessToken: `${SENT[0]}-${n}`, refreshToken: `${SENT[1]}-${n}`, extra: `${SENT[2]}-${n}` })

        it('with sentinel tokens in every credential file, after success, already, changed, refusals and failures, the log has none of them', async function() {
            for (let n of ['a', 'b', 'c']) {
                fs.writeFileSync(path.join(fx.opt.slotsRoot, `${n}@x.com`, '.credentials.json'), sentinelCred(n))
            }
            fs.writeFileSync(path.join(fx.opt.configDir, '.credentials.json'), sentinelCred('a'))
            await switchClaude('b@x.com', base())
            await switchClaude('b@x.com', base())
            await switchClaude('c@x.com', base({ expectFrom: 'a@x.com' }))
            await assert.rejects(switchClaude('zz@x.com', base()))
            //目標槽位之憑證為壞JSON(內含哨兵), 使用中憑證亦然
            fs.writeFileSync(path.join(fx.opt.slotsRoot, 'c@x.com', '.credentials.json'), `{"claudeAiOauth": "${SENT[3]}`)
            await assert.rejects(switchClaude('c@x.com', base()))
            fs.writeFileSync(path.join(fx.opt.configDir, '.credentials.json'), `{"claudeAiOauth": "${SENT[3]}`)
            await assert.rejects(switchClaude('a@x.com', base()))
            let text = fs.readFileSync(logPath(), 'utf8')
            assert.ok(text.includes('切換結束: 已切換 a@x.com -> b@x.com') && text.includes('切換結束: 失敗'))
            for (let s of [...SENT, 'accessToken', 'refreshToken', 'claudeAiOauth', 'fake-at', 'fake-rt']) {
                assert.ok(!text.includes(s), s)
            }
        })

        it('an email field that is not an email is written as ?', async function() {
            let bad = { ...profile('a'), emailAddress: 'SENTINEL-MAIL not an email' }
            let fpSlot = path.join(fx.opt.slotsRoot, 'a@x.com', '.claude.json')
            let old = fs.readFileSync(fpSlot, 'utf8')
            fs.writeFileSync(fx.opt.globalConfigPath, JSON.stringify({ oauthAccount: bad }))
            //使用中帳號之槽位亦如此者視同讀不到, 拒絕
            fs.writeFileSync(fpSlot, JSON.stringify({ oauthAccount: bad }))
            await assert.rejects(switchClaude('b@x.com', base()), /the slot of the account in use can not be read/)
            //只有全域設定如此者: 自動輪換不切換, 手動切換依權杖認出所屬帳號
            fs.writeFileSync(fpSlot, old)
            assert.strict.equal((await switchClaude('c@x.com', base({ expectFrom: 'a@x.com' }))).changed, true)
            assert.strict.equal((await switchClaude('b@x.com', base())).from, 'a@x.com')
            let text = fs.readFileSync(logPath(), 'utf8')
            assert.ok(!text.includes('SENTINEL-MAIL'), text)
            assert.ok(text.includes('預期 a@x.com, 現為 ?') && text.includes(`${S1}: 成功(a@x.com)`) && text.includes('切換結束: 已切換 a@x.com -> b@x.com'), text)
        })

        it('safeEmail: an email is lower-cased and trimmed; empty values are none; anything else is ?', function() {
            assert.strict.equal(safeEmail(' A@X.com '), 'a@x.com')
            assert.strict.equal(safeEmail(''), '(無)')
            assert.strict.equal(safeEmail(undefined), '(無)')
            assert.strict.equal(safeEmail('a b@x.com'), '?')
            assert.strict.equal(safeEmail('a@x.com\nfake line'), '?')
            assert.strict.equal(safeEmail(' Con.A@x.com '), 'con.a@x.com') //不可作帳號名稱者照印, 使訊息看得出是哪個帳號
            assert.strict.equal(safeEmail('a\u{202E}b\u{1B}@x.com'), 'a?b @x.com') //其不可見之字元遮蔽
        })

        it('errBrief: class and code only; the message is added only for the lock errors of this package', function() {
            let e = new SyntaxError('Unexpected token in JSON: {"accessToken":"SENTINEL"}')
            assert.strict.equal(errBrief(e), '(SyntaxError)')
            assert.strict.equal(errBrief(Object.assign(new Error('secret SENTINEL'), { code: 'EACCES' })), '(Error EACCES)')
            assert.strict.equal(errBrief(new Error('lock busy: .claude.json.lock')), '(Error) lock busy: .claude.json.lock')
            assert.strict.equal(errBrief(new Error('can not create lock .oauth_refresh.lock (code EPERM)')), '(Error) can not create lock .oauth_refresh.lock (code EPERM)')
            assert.strict.equal(errBrief(new Error('can not stat lock x.lock (code EPERM)')), '(Error) can not stat lock x.lock (code EPERM)')
            assert.strict.equal(errBrief(new Error('can not remove stale lock x.lock (code EPERM)')), '(Error) can not remove stale lock x.lock (code EPERM)')
            assert.strict.equal(errBrief(Object.assign(new Error('lock lost: .claude.json.lock'), { code: 'LOCK_LOST' })), '(Error) lock lost: .claude.json.lock')
            assert.strict.equal(errBrief(new Error('lock busy: a\nSENTINEL')), '(Error)')
            assert.strict.equal(errBrief(new Error('other can not create lock x')), '(Error)')
            assert.strict.equal(errBrief(null), '(null)')
            assert.strict.equal(errBrief('SENTINEL'), '(string)')
        })

    })


    describe('the hint after a switch', function() {

        it('the text says what open sessions can do, with and without the environment variable, and what this process sees', function() {
            //規格(2026-12-18實測): 變數生效者已開啟之session於新帳號接續; 未生效者互動session停在帳號選單, claude -p續接須加旗標; 並印本行程所見之值
            let v = getSessionHint({ CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '1' })
            for (let s of ['CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1生效者', '新帳號接續', '帳號選單', 'Exit', 'Change login', 'Copy', 'Continue and don\'t ask again', 'claude -p', '--allow-account-switch', '本行程所見 CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1']) {
                assert.ok(v.includes(s), s)
            }
            assert.ok(getSessionHint({}).endsWith('本行程所見 CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=(未設)'))
            assert.ok(getSessionHint({ CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '' }).endsWith('=(空字串)'))
            assert.ok(getSessionHint({ CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '0' }).endsWith('=0'))
            //值過長者截短(32字), 控制字元換成空白, 提示恒為一行
            let long = getSessionHint({ CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: `a\nb\r\tc${'y'.repeat(80)}` })
            assert.ok(long.endsWith(`=a b c${'y'.repeat(27)}...`), long)
            assert.ok(!/\p{Cc}/u.test(long))
            //雙向控制與零寬等不可見字元換成?(不得顛倒其後文字之顯示次序); 截短不切開代理對
            assert.ok(getSessionHint({ CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '\u202Eab\u200Bc' }).endsWith('=?ab?c'))
            assert.ok(getSessionHint({ CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: `${'z'.repeat(31)}\u{20000}y` }).endsWith(`=${'z'.repeat(31)}\u{20000}...`))
            //32字者原樣, 33字者截短
            assert.ok(getSessionHint({ CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: 'z'.repeat(32) }).endsWith(`=${'z'.repeat(32)}`))
            assert.ok(getSessionHint({ CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: 'z'.repeat(33) }).endsWith(`=${'z'.repeat(32)}...`))
            //未給env者讀process.env
            assert.strict.equal(getSessionHint(), getSessionHint(process.env))
        })

        let runSw = async (args, o = {}) => {
            let out = []
            let errs = []
            let code = await runSwitchCli(args, { opt: base(), out: (s) => out.push(s), err: (s) => errs.push(s), observeMs: 0, ...o })
            return { code, out, errs }
        }

        it('claudeSwitch.mjs prints it after a switch, once, after the other lines of the result', async function() {
            let r = await runSw(['b@x.com'])
            assert.strict.deepEqual(r.out, ['已切換: a@x.com -> b@x.com', SESSION_HINT])
        })

        it('claudeSwitch.mjs does not print it when nothing changed (already, changed) or on a failure', async function() {
            let r1 = await runSw(['a@x.com'])
            assert.ok(!r1.out.includes(SESSION_HINT), r1.out.join('\n'))
            let r2 = await runSw(['b@x.com'], { opt: base({ expectFrom: 'c@x.com' }) })
            assert.ok(!r2.out.includes(SESSION_HINT), r2.out.join('\n'))
            assert.strict.equal(fx.liveUuid(), 'uuid-a')
            let r3 = await runSw(['zz@x.com'])
            assert.ok(![...r3.out, ...r3.errs].includes(SESSION_HINT))
        })

        let rotate = async (args, table, o = {}) => {
            let out = []
            let code = await runRotateCli(args, { opt: base({ funGetQuota: fx.quota(table) }), out: (s) => out.push(s), ...o })
            return { code, lines: out.map((s) => s.slice(20)) }
        }

        it('claudeRotate.mjs prints it after a switch, once and watching; not for keep, exhausted or changed', async function() {
            let r = await rotate([], { a: [win(100)], b: [win(0)], c: [win(0)] })
            assert.strict.deepEqual(r.lines.length, 2)
            assert.ok(r.lines[0].startsWith('已切換: a@x.com(100%) -> b@x.com'), r.lines[0])
            assert.strict.equal(r.lines[1], SESSION_HINT)

            let reset = () => {
                fs.rmSync(path.join(fx.opt.slotsRoot, '_rotate.json'), { force: true })
                fx.resetLive('a')
            }
            reset()
            let keep = await rotate([], { a: [win(1)], b: [win(0)], c: [win(0)] })
            assert.ok(!keep.lines.includes(SESSION_HINT))

            reset()
            let ex = await rotate([], { a: [win(100)], b: [win(100)], c: [win(100)] })
            assert.strict.equal(ex.code, 3)
            assert.ok(!ex.lines.includes(SESSION_HINT))

            reset()
            let changed = await rotate([], {
                a: [win(100)],
                b: () => {
                    fx.putLive('c')
                    return { ok: true, windows: [win(0)] }
                },
                c: [win(0)],
            })
            assert.ok(changed.lines[0].includes('已被他方切換'), changed.lines[0])
            assert.ok(!changed.lines.includes(SESSION_HINT))

            reset()
            let w = await rotate(['--interval', '1', '--until-switched'], { a: [win(100)], b: [win(0)], c: [win(0)] }, { extra: { intervalMs: 20, stopPollMs: 5 } })
            assert.strict.equal(w.lines.filter((s) => s === SESSION_HINT).length, 1)
            assert.strict.equal(w.lines.at(-2), SESSION_HINT)
        })

    })

})
