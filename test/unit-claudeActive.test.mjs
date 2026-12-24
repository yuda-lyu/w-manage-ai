import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import assert from 'assert'
import { listClaude, switchClaude, captureClaude } from '../src/claudeAccounts.mjs'
import { rotateClaude } from '../src/claudeRotate.mjs'
import { writeSlot } from '../src/claudeStore.mjs'
import { getClaudePaths } from '../src/claudePaths.mjs'
import { runListCli } from '../src/cliList.mjs'
import { runSwitchCli } from '../src/cliSwitch.mjs'
import { runRotateCli } from '../src/cliRotate.mjs'
import { createFixture, cred, profile, win } from './tools/claudeFixture.mjs' //cred之屬性給undefined者於JSON中省略


//偵測未經套件之帳號切換(擴充功能或/login)並標記「可能過期」之槽位, 及切換後之提示; 全程假憑證與暫存資料夾, 不碰真實帳號


let fx = null

let row = (rows, n) => rows.find((r) => r.email === `${n}@x.com`)
let listRows = () => listClaude(fx.opt)
let staleNames = async (opt = fx.opt) => (await listClaude(opt)).filter((r) => r.stale === true).map((r) => r.email.split('@')[0])


describe('unit-claudeActive', function() {
    this.timeout(60000)

    beforeEach(() => {
        fx = createFixture('active')
        fx.putSlot('a')
        fx.putSlot('b')
        fx.putSlot('c')
        fx.putLive('a')
    })

    afterEach(() => {
        fx.cleanup()
    })

    //externalSwitch, 模擬未經套件之切換(直接改寫使用中之憑證與帳號資訊)
    let externalSwitch = (n) => fx.putLive(n)

    it('外部切換後: claudeList標記先前使用中帳號之槽位(僅該槽位), 該列不可切換; claudeSwitch拒絕且不改使用中帳號; 該帳號使用中時claudeCapture清除', async () => {
        await switchClaude('b@x.com', fx.opt) //紀錄: b
        externalSwitch('c')
        let rows = await listRows()
        assert.strictEqual(row(rows, 'b').stale, true)
        assert.strictEqual(row(rows, 'b').switchable, false)
        assert.strictEqual(row(rows, 'a').stale, undefined)
        assert.strictEqual(row(rows, 'c').stale, undefined)

        await assert.rejects(() => switchClaude('b@x.com', fx.opt), (e) => /stale/.test(e.message) && /claudeCapture/.test(e.message) && /claudeLogin/.test(e.message))
        assert.strictEqual(fx.liveUuid(), 'uuid-c', '拒絕切換不得改動使用中帳號')

        externalSwitch('b') //使用者重新登入b
        await captureClaude(fx.opt)
        assert.strictEqual(row(await listRows(), 'b').stale, undefined)
        externalSwitch('c')
        await listRows() //b又被外部切離: 再次標記
        assert.strictEqual(row(await listRows(), 'b').stale, true)
    })

    it('claudeSwitch本身即偵測(其間未列過清單): 切回外部切離之帳號被拒, 切至其他帳號照常; 切換紀錄寫未切換原因', async () => {
        await switchClaude('b@x.com', fx.opt)
        externalSwitch('c')
        await assert.rejects(() => switchClaude('b@x.com', fx.opt), /stale/)
        assert.strictEqual(fx.liveUuid(), 'uuid-c')
        let log = fs.readFileSync(path.join(fx.opt.slotsRoot, '_switch.log'), 'utf8')
        assert.ok(log.includes('目標槽位可能過期'), log)
        let r = await switchClaude('a@x.com', fx.opt)
        assert.strictEqual(r.from, 'c@x.com')
        assert.strictEqual(fx.liveUuid(), 'uuid-a')
    })

    it('外部切換至目標帳號本身: 已是該帳號(寫回其槽位), 先前帳號標記', async () => {
        await switchClaude('b@x.com', fx.opt)
        externalSwitch('c')
        let r = await switchClaude('c@x.com', fx.opt)
        assert.strictEqual(r.already, true)
        assert.deepStrictEqual(await staleNames(), ['b'])
    })

    it('經套件切換寫回該帳號(步驟1)即清除標記', async () => {
        await switchClaude('b@x.com', fx.opt)
        externalSwitch('c')
        assert.deepStrictEqual(await staleNames(), ['b'])
        externalSwitch('b') //使用者重新登入b
        await switchClaude('a@x.com', fx.opt) //步驟1寫回b
        assert.strictEqual((await staleNames()).includes('b'), false)
    })

    it('首次執行(無紀錄)只建立紀錄; 經套件切換不標記任何槽位', async () => {
        assert.deepStrictEqual(await staleNames(), [])
        await switchClaude('b@x.com', fx.opt)
        await switchClaude('c@x.com', fx.opt)
        assert.deepStrictEqual(await staleNames(), [])
    })

    it('紀錄之後才以claudeLogin寫入之槽位不標記(其權杖較紀錄新)', async () => {
        await switchClaude('b@x.com', fx.opt)
        await new Promise((resolve) => setTimeout(resolve, 20))
        let d = path.join(fx.opt.slotsRoot, 'b@x.com')
        writeSlot(d, { credText: cred('b'), oauthAccount: profile('b'), source: 'login' })
        externalSwitch('c')
        assert.deepStrictEqual(await staleNames(), [])
    })

    it('使用中帳號不可辨(憑證與帳號資訊不屬同一帳號)時不判定, 亦不改紀錄', async () => {
        await switchClaude('b@x.com', fx.opt)
        externalSwitch('c')
        fs.writeFileSync(fx.opt.globalConfigPath, JSON.stringify({ oauthAccount: profile('a') }))
        assert.deepStrictEqual(await staleNames(), [])
        externalSwitch('c')
        assert.deepStrictEqual(await staleNames(), ['b'])
    })

    it('紀錄依設定資料夾分開: 他設定資料夾之使用中帳號不影響本設定資料夾之判定', async () => {
        await switchClaude('b@x.com', fx.opt)
        let other = { ...fx.opt, configDir: path.join(fx.root, 'cfg2'), globalConfigPath: path.join(fx.root, 'claude2.json') }
        fs.mkdirSync(other.configDir, { recursive: true })
        fs.writeFileSync(path.join(other.configDir, '.credentials.json'), cred('c'))
        fs.writeFileSync(other.globalConfigPath, JSON.stringify({ oauthAccount: profile('c') }))
        assert.deepStrictEqual(await staleNames(other), [])
        assert.deepStrictEqual(await staleNames(), [])
    })

    it('claudeRotate略過可能過期之候選(candidates記stale, 警告), 換至下一個', async () => {
        await switchClaude('b@x.com', fx.opt)
        externalSwitch('a') //b被外部切離
        let r = await rotateClaude({ ...fx.opt, funGetQuota: fx.quota({ a: [win(100)], b: [win(1)], c: [win(2)] }) })
        assert.strictEqual(r.action, 'switched', JSON.stringify(r))
        assert.strictEqual(r.to, 'c@x.com')
        assert.deepStrictEqual(r.candidates.map((c) => `${c.email}:${c.state}`), ['b@x.com:stale', 'c@x.com:ok'])
        assert.ok(r.warnings.some((w) => w.includes('b@x.com') && w.includes('stale')), JSON.stringify(r.warnings))
        assert.strictEqual(fx.calls.includes('b@x.com'), false, '過期候選不查額度')
    })

    it('claudeRotate略過者於切換日誌寫明', async () => {
        await switchClaude('b@x.com', fx.opt)
        externalSwitch('a')
        let r = await rotateClaude({ ...fx.opt, funGetQuota: fx.quota({ a: [win(100)], c: [win(2)] }) })
        assert.strictEqual(r.action, 'switched', JSON.stringify(r))
        let log = fs.readFileSync(path.join(fx.opt.slotsRoot, '_switch.log'), 'utf8')
        assert.ok(/輪換略過可能過期之槽位: b@x\.com/.test(log), log)
    })

    it('claudeRotate判斷之後候選槽位才被標記可能過期: 改試下一個, 不以錯誤結束', async () => {
        let mark = () => fs.writeFileSync(path.join(fx.opt.slotsRoot, 'b@x.com', 'meta.json'), JSON.stringify({ email: 'b@x.com', stale: true }))
        let funGetQuota = fx.quota({
            a: [win(100)],
            b: () => {
                mark()
                return { ok: true, windows: [win(1)] }
            },
            c: [win(2)],
        })
        let r = await rotateClaude({ ...fx.opt, funGetQuota })
        assert.strictEqual(r.action, 'switched', JSON.stringify(r))
        assert.strictEqual(r.to, 'c@x.com')
        assert.strictEqual(fx.liveUuid(), 'uuid-c')
    })

    it('claudeSwitch於鎖內以重讀之目標槽位寫入(鎖外讀取後claudeLogin改寫者以新內容為準)', async () => {
        let lockDir = getClaudePaths(fx.opt).configLock.dir
        let orig = fs.mkdirSync
        let done = false
        fs.mkdirSync = (p, ...rest) => {
            if (p === lockDir && !done) {
                done = true
                writeSlot(path.join(fx.opt.slotsRoot, 'b@x.com'), { credText: cred('b', { accessToken: 'fake-at-b-new', refreshToken: 'fake-rt-b-new' }), oauthAccount: profile('b'), source: 'login' })
            }
            return orig(p, ...rest)
        }
        try {
            await switchClaude('b@x.com', fx.opt)
        }
        finally {
            fs.mkdirSync = orig
        }
        let live = JSON.parse(fs.readFileSync(path.join(fx.opt.configDir, '.credentials.json'), 'utf8'))
        assert.strictEqual(live.claudeAiOauth.accessToken, 'fake-at-b-new')
    })

    it('claudeSwitch鎖內重讀時目標憑證已無效者拒絕, 不改使用中帳號', async () => {
        let lockDir = getClaudePaths(fx.opt).configLock.dir
        let orig = fs.mkdirSync
        let done = false
        fs.mkdirSync = (p, ...rest) => {
            if (p === lockDir && !done) {
                done = true
                fs.writeFileSync(path.join(fx.opt.slotsRoot, 'b@x.com', '.credentials.json'), '{}')
            }
            return orig(p, ...rest)
        }
        try {
            await assert.rejects(() => switchClaude('b@x.com', fx.opt), /invalid credentials/)
        }
        finally {
            fs.mkdirSync = orig
        }
        assert.strictEqual(fx.liveUuid(), 'uuid-a')
    })

    it('claudeRotate於未達門檻之輪次亦偵測', async () => {
        await switchClaude('b@x.com', fx.opt)
        externalSwitch('a')
        let r = await rotateClaude({ ...fx.opt, funGetQuota: fx.quota({ a: [win(1)] }) })
        assert.strictEqual(r.action, 'keep')
        assert.deepStrictEqual(await staleNames(), ['b'])
    })

    it('claudeList.mjs顯示標記與處置; claudeSwitch.mjs拒絕並附處置(離開碼1); claudeRotate.mjs顯示略過', async () => {
        await switchClaude('b@x.com', fx.opt)
        externalSwitch('a')
        let out = []
        assert.strictEqual(await runListCli([], { opt: fx.opt, out: (s) => out.push(s), err: (s) => out.push(s) }), 0)
        let text = out.join('\n')
        assert.ok(/b@x\.com.*可能過期/.test(text), text)
        assert.ok(text.includes('claudeCapture') && text.includes('claudeLogin'), text)
        let errs = []
        let code = await runSwitchCli(['b@x.com'], { opt: fx.opt, out: () => {}, err: (s) => errs.push(s), observeMs: 0 })
        assert.strictEqual(code, 1)
        assert.ok(errs.join('\n').includes('claudeCapture'), errs.join('\n'))
        let rout = []
        let rc = await runRotateCli([], { opt: { ...fx.opt, funGetQuota: fx.quota({ a: [win(100)], b: [win(1)], c: [win(2)] }) }, out: (s) => rout.push(s), err: (s) => rout.push(s) })
        assert.strictEqual(rc, 0, rout.join('\n'))
        assert.ok(rout.join('\n').includes('b@x.com:槽位可能過期(略過)'), rout.join('\n'))
    })

    //switchLogText, 讀取切換日誌(不存在回'')
    let switchLogText = () => {
        let fp = path.join(fx.opt.slotsRoot, '_switch.log')
        return fs.existsSync(fp) ? fs.readFileSync(fp, 'utf8') : ''
    }
    let recordPath = () => path.join(fx.opt.slotsRoot, '_active.json')
    let slotMeta = (n) => JSON.parse(fs.readFileSync(path.join(fx.opt.slotsRoot, `${n}@x.com`, 'meta.json'), 'utf8'))
    //putLiveNoUuid, 使用中帳號之憑證與帳號資訊皆不帶accountUuid(舊版Claude Code之寫法)
    let putLiveNoUuid = (n) => {
        fs.writeFileSync(path.join(fx.opt.configDir, '.credentials.json'), cred(n, { accountUuid: undefined }))
        fs.writeFileSync(fx.opt.globalConfigPath, JSON.stringify({ oauthAccount: { emailAddress: `${n}@x.com` } }))
    }

    it('使用中帳號與紀錄一致時偵測不取Claude Code之鎖', async () => {
        await switchClaude('b@x.com', fx.opt)
        let lockDir = getClaudePaths(fx.opt).configLock.dir
        let orig = fs.mkdirSync
        let locked = 0
        fs.mkdirSync = (p, ...rest) => {
            if (p === lockDir) {
                locked++
            }
            return orig(p, ...rest)
        }
        try {
            await listRows()
        }
        finally {
            fs.mkdirSync = orig
        }
        assert.strictEqual(locked, 0)
    })

    it('偵測期間鎖被他方接手者記警告', async () => {
        await switchClaude('b@x.com', fx.opt)
        externalSwitch('c')
        let lockDir = getClaudePaths(fx.opt).configLock.dir
        let busy = path.join(fx.opt.slotsRoot, '_active.lock')
        fs.mkdirSync(busy) //使偵測於鎖內等候
        let origInterval = global.setInterval
        global.setInterval = (fn, ms) => origInterval(fn, ms === 5000 ? 20 : ms) //鎖之心跳加速
        let t1 = setTimeout(() => fs.utimesSync(lockDir, new Date(0), new Date(0)), 300)
        let t2 = setTimeout(() => fs.rmdirSync(busy), 700)
        try {
            await listRows()
        }
        finally {
            global.setInterval = origInterval
            clearTimeout(t1)
            clearTimeout(t2)
        }
        assert.ok(switchLogText().includes('外部切換偵測: lock taken over while held'), switchLogText())
    })

    it('紀錄讀不到: claudeList照常, 切換日誌記原因, 紀錄不改(下次再判)', async () => {
        await switchClaude('b@x.com', fx.opt)
        externalSwitch('c')
        let before = fs.readFileSync(recordPath(), 'utf8')
        let orig = fs.readFileSync
        fs.readFileSync = (p, ...rest) => {
            if (p === recordPath()) {
                throw Object.assign(new Error('denied'), { code: 'EACCES' })
            }
            return orig(p, ...rest)
        }
        let rows = null
        try {
            rows = await listRows()
        }
        finally {
            fs.readFileSync = orig
        }
        assert.strictEqual(rows.length, 3)
        assert.ok(/外部切換偵測: external switch check failed \([^)\s][^\n]*, will retry/.test(switchLogText()), switchLogText())
        assert.strictEqual(fs.readFileSync(recordPath(), 'utf8'), before)
        assert.deepStrictEqual(await staleNames(), ['b'], '可讀後補判')
    })

    it('紀錄毀損: 記警告並重建', async () => {
        await switchClaude('b@x.com', fx.opt)
        fs.writeFileSync(recordPath(), 'not json')
        await listRows()
        assert.ok(switchLogText().includes('record was unreadable, rebuilt'), switchLogText())
        assert.strictEqual(Object.values(JSON.parse(fs.readFileSync(recordPath(), 'utf8')))[0].email, 'b@x.com')
    })

    it('claudeCapture先偵測外部切換', async () => {
        await switchClaude('b@x.com', fx.opt)
        externalSwitch('c')
        await captureClaude(fx.opt)
        assert.strictEqual(slotMeta('b').stale, true)
    })

    it('claudeSwitch切換後寫不下紀錄者: 照常切換並附警告', async () => {
        await switchClaude('b@x.com', fx.opt)
        let orig = fs.renameSync
        fs.renameSync = (from, to) => {
            if (to === recordPath()) {
                throw Object.assign(new Error('denied'), { code: 'EACCES' })
            }
            return orig(from, to)
        }
        let r = null
        try {
            r = await switchClaude('c@x.com', fx.opt)
        }
        finally {
            fs.renameSync = orig
        }
        assert.strictEqual(fx.liveUuid(), 'uuid-c')
        assert.ok(r.warnings.some((w) => w.includes('active account record not written')), JSON.stringify(r.warnings))
    })

    it('帳號無accountUuid者以email判定; 其後帳號資訊補上uuid亦視為同一帳號', async () => {
        await switchClaude('b@x.com', fx.opt)
        fs.rmSync(recordPath())
        putLiveNoUuid('b')
        await listRows()
        assert.deepStrictEqual(await staleNames(), [], '同一帳號')
        externalSwitch('b') //同一帳號, 資訊補上uuid
        assert.deepStrictEqual(await staleNames(), [])
        putLiveNoUuid('c')
        assert.deepStrictEqual(await staleNames(), ['b'])
    })

    it('claudeSwitch切換無accountUuid之帳號後補上uuid: 不標記', async () => {
        let dir = path.join(fx.opt.slotsRoot, 'b@x.com')
        fs.writeFileSync(path.join(dir, '.credentials.json'), cred('b', { accountUuid: undefined }))
        fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'b@x.com' } }))
        await switchClaude('b@x.com', fx.opt)
        externalSwitch('b')
        assert.deepStrictEqual(await staleNames(), [])
    })

    it('claudeLogin寫入時刻與紀錄時刻相同者仍標記(須晚於紀錄才不標記)', async () => {
        await switchClaude('b@x.com', fx.opt)
        let at = Object.values(JSON.parse(fs.readFileSync(recordPath(), 'utf8')))[0].at
        fs.writeFileSync(path.join(fx.opt.slotsRoot, 'b@x.com', 'meta.json'), JSON.stringify({ email: 'b@x.com', source: 'login', savedAt: at }))
        externalSwitch('c')
        assert.deepStrictEqual(await staleNames(), ['b'])
    })

    it('claudeRotate切換時鎖內失敗非過期者照實拋出, 不改試下一個', async () => {
        let broke = () => fs.writeFileSync(path.join(fx.opt.slotsRoot, 'b@x.com', '.credentials.json'), '{}')
        let funGetQuota = fx.quota({
            a: [win(100)],
            b: () => {
                broke()
                return { ok: true, windows: [win(1)] }
            },
            c: [win(2)],
        })
        await assert.rejects(() => rotateClaude({ ...fx.opt, funGetQuota }), /invalid credentials/)
        assert.strictEqual(fx.liveUuid(), 'uuid-a')
    })

    it('claudeRotate帳號不足時仍帶偵測警告', async () => {
        fs.rmSync(path.join(fx.opt.slotsRoot, 'b@x.com'), { recursive: true, force: true })
        fs.rmSync(path.join(fx.opt.slotsRoot, 'c@x.com'), { recursive: true, force: true })
        await listRows() //紀錄: a
        externalSwitch('b')
        let r = await rotateClaude(fx.opt)
        assert.strictEqual(r.action, 'single', JSON.stringify(r))
        assert.strictEqual(r.from, '')
        assert.ok(r.warnings.some((w) => w.includes('a@x.com') && w.includes('stale')), JSON.stringify(r.warnings))
    })

    it('claudeRotate.mjs: 已達門檻之候選照列原因', async () => {
        let out = []
        await runRotateCli([], { opt: { ...fx.opt, funGetQuota: fx.quota({ a: [win(100)], b: [win(100)], c: [win(100)] }) }, out: (s) => out.push(s), err: (s) => out.push(s) })
        assert.ok(out.join('\n').includes('b@x.com:已達門檻'), out.join('\n'))
    })

    describe('切換後之提示', () => {
        let hintOf = async (env) => {
            let out = []
            let code = await runSwitchCli(['b@x.com'], { opt: fx.opt, out: (s) => out.push(s), err: (s) => out.push(s), observeMs: 0, env })
            assert.strictEqual(code, 0, out.join('\n'))
            return out.join('\n')
        }

        it('claudeSwitch.mjs: 依2026-12-18實測之說明, 並印出本行程所見之CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG值', async () => {
            let on = await hintOf({ CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '1' })
            assert.ok(on.includes('本行程所見 CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1'), on)
            for (let s of ['新帳號接續', '帳號選單', 'Exit', 'Change login', 'Copy', 'Continue and don\'t ask again', '--allow-account-switch', 'claude -p']) {
                assert.ok(on.includes(s), `${s}: ${on}`)
            }
            for (let s of ['2.1.346', '2.1.347', '/fork', '不能接續']) {
                assert.ok(!on.includes(s), `${s}: ${on}`)
            }
        })

        it('未設者印(未設); 控制字元代換、過長截斷', async () => {
            let off = await hintOf({})
            assert.ok(off.includes('本行程所見 CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=(未設)'), off)
            await switchClaude('a@x.com', fx.opt) //回到a, 再切b以重印提示
            let odd = await hintOf({ CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: `x\n${'y'.repeat(100)}` })
            let line = odd.split('\n').find((s) => s.includes('本行程所見'))
            assert.ok(line && line.length < 600 && !line.includes('y'.repeat(50)), odd)
        })

        it('claudeRotate.mjs切換後亦印同一提示', async () => {
            let out = []
            let code = await runRotateCli([], { opt: { ...fx.opt, funGetQuota: fx.quota({ a: [win(100)], b: [win(1)], c: [win(2)] }) }, out: (s) => out.push(s), err: (s) => out.push(s), env: { CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '1' } })
            assert.strictEqual(code, 0, out.join('\n'))
            assert.ok(out.join('\n').includes('本行程所見 CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1'), out.join('\n'))
        })
    })
})
