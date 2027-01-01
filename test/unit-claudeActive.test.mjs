import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import assert from 'assert'
import { listClaude, switchClaude, captureClaude } from '../src/claudeAccounts.mjs'
import { scanSlot } from '../src/claudeSlots.mjs'
import { rotateClaude } from '../src/claudeRotate.mjs'
import { writeSlot } from '../src/claudeStore.mjs'
import { getClaudePaths } from '../src/claudePaths.mjs'
import { recordKey, markLeft, needsLeft } from '../src/claudeActive.mjs'
import { runListCli } from '../src/cliList.mjs'
import { runSwitchCli } from '../src/cliSwitch.mjs'
import { runRotateCli } from '../src/cliRotate.mjs'
import { createFixture, cred, profile, win } from './tools/claudeFixture.mjs' //cred之屬性給undefined者於JSON中省略
import { sysErr, createStubs } from './tools/faultFixture.mjs'


//偵測未經套件之帳號切換(擴充功能或/login)並標記「可能過期」之槽位, 及切換後之提示; 全程假憑證與暫存資料夾, 不碰真實帳號


let fx = null
let { stub, restore } = createStubs()

//INCOMPLETE, 使槽位不完整之.claude.json(null為移除): 有憑證而沒有可用之帳號資訊, 與讀不到同樣處置
let INCOMPLETE = [null, '{broken', '{"oauthAccount":{}}', '{"oauthAccount":{"emailAddress":5}}']
let putFile = (n, file, content) => {
    let fp = path.join(fx.opt.slotsRoot, `${n}@x.com`, file)
    fs.rmSync(fp, { force: true })
    if (content !== null) {
        fs.writeFileSync(fp, content)
    }
}
//lockMeta, 槽位n之meta.json寫不進去(EROFS不重試)
let lockMeta = (n) => {
    let real = stub(fs, 'renameSync', (a, b) => {
        if (b === path.join(fx.opt.slotsRoot, `${n}@x.com`, 'meta.json')) {
            throw sysErr('EROFS')
        }
        return real(a, b)
    })
}
//UNMARKED, 切換時標記不了之警告: 指名帳號與處置
let UNMARKED = (n) => `the slot of ${n}@x.com can not be read or marked as possibly stale (code EROFS), sign it in again (claudeLogin) before using it`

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
        restore()
        fx.cleanup()
    })

    //externalSwitch, 模擬未經套件之切換(直接改寫使用中之憑證與帳號資訊)
    let externalSwitch = (n) => fx.putLive(n)
    let recorded = () => Object.values(JSON.parse(fs.readFileSync(path.join(fx.opt.slotsRoot, '_active.json'), 'utf8')))[0].email[0]
    //toFreshB, 重建b之槽位(不留先前之標記)後切換過去
    let toFreshB = async () => {
        fs.rmSync(path.join(fx.opt.slotsRoot, 'b@x.com'), { recursive: true })
        fx.putSlot('b')
        await switchClaude('b@x.com', fx.opt)
    }
    let isMarked = (n) => {
        let fp = path.join(fx.opt.slotsRoot, `${n}@x.com`, 'meta.json')
        return fs.existsSync(fp) && JSON.parse(fs.readFileSync(fp, 'utf8')).stale === true
    }

    it('先前帳號之槽位標記寫不進去: 切換照常完成而只警告(指名該帳號與處置), 每次切換只警告一次; 目標正是該帳號者仍拒絕(其權杖可能已失效), 使用中之檔不動', async () => {
        for (let to of ['a', 'b']) {
            await switchClaude('b@x.com', fx.opt)
            externalSwitch('c')
            lockMeta('b')
            let r = await switchClaude(`${to}@x.com`, fx.opt).catch((err) => err)
            restore()
            assert.deepStrictEqual([r.code, r.warnings.filter((w) => w.includes('b@x.com')), fx.liveUuid(), isMarked('b')], [to === 'b' ? 'SLOT_STALE' : undefined, [UNMARKED('b')], to === 'b' ? 'uuid-c' : 'uuid-a', false], to)
        }
    })

    it('先前帳號之槽位標記寫不進去而不是切換(claudeList): 不更新紀錄, 下次再判而補標', async () => {
        await switchClaude('b@x.com', fx.opt)
        externalSwitch('c')
        lockMeta('b')
        await listRows()
        restore()
        assert.deepStrictEqual([recorded(), isMarked('b')], ['b', false])
        assert.deepStrictEqual([await staleNames(), recorded()], [['b'], 'c'])
    })

    it('先前帳號之槽位不完整(有憑證而.claude.json不見、毀損或沒有可用之email): 同讀不到者, claudeList不更新紀錄而下次再判, claudeSwitch一律標記; 空夾或只剩meta.json者略過', async () => {
        for (let content of INCOMPLETE) {
            await toFreshB()
            externalSwitch('c')
            putFile('b', '.claude.json', content)
            await listRows()
            assert.deepStrictEqual([recorded(), isMarked('b')], ['b', false], String(content))
            let r = await switchClaude('a@x.com', fx.opt)
            assert.deepStrictEqual([isMarked('b'), recorded(), r.warnings.filter((w) => w.startsWith('account switched outside')).length], [true, 'a', 1], String(content))

            await toFreshB()
            externalSwitch('c')
            putFile('b', '.claude.json', content)
            await listRows()
            putFile('b', '.claude.json', JSON.stringify({ oauthAccount: profile('b') })) //其後恢復
            assert.deepStrictEqual([await staleNames(), recorded()], [['b'], 'c'], String(content))
        }
        for (let left of [null, '{"email":"b@x.com"}']) {
            await toFreshB()
            externalSwitch('c')
            for (let file of ['.credentials.json', '.claude.json']) {
                putFile('b', file, null)
            }
            putFile('b', 'meta.json', left)
            await listRows()
            assert.deepStrictEqual([recorded(), fs.readdirSync(path.join(fx.opt.slotsRoot, 'b@x.com')), isMarked('b')], ['c', left === null ? [] : ['meta.json'], false], String(left))
        }
    })

    it('外部切換後: claudeList標記先前使用中帳號之槽位(僅該槽位), 該列不可切換; claudeSwitch拒絕且不改使用中帳號; 該帳號使用中時claudeCapture清除', async () => {
        await switchClaude('b@x.com', fx.opt) //紀錄: b
        externalSwitch('c')
        let rows = await listRows()
        assert.strictEqual(row(rows, 'b').stale, true)
        assert.strictEqual(row(rows, 'b').switchable, false)
        assert.strictEqual(row(rows, 'a').stale, undefined)
        assert.strictEqual(row(rows, 'c').stale, undefined)

        await assert.rejects(() => switchClaude('b@x.com', fx.opt), (e) => /stale/.test(e.message) && !/claudeCapture/.test(e.message) && /claudeLogin/.test(e.message))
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
        let n = 0
        let funGetQuota = fx.quota({
            a: [win(100)],
            b: () => {
                if (n++ > 3) {
                    throw new Error('asked too many times') //被拒之候選一再被重選者於此停下, 由次數之斷言轉紅, 不致無窮重試
                }
                mark()
                return { ok: true, windows: [win(1)] }
            },
            c: [win(2)],
        })
        let r = await rotateClaude({ ...fx.opt, funGetQuota })
        assert.strictEqual(r.action, 'switched', JSON.stringify(r))
        assert.strictEqual(r.to, 'c@x.com')
        assert.strictEqual(fx.liveUuid(), 'uuid-c')
        assert.strictEqual(n, 1, '被拒之候選不再重選')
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
        assert.ok(!text.includes('claudeCapture') && text.includes('claudeLogin'), text)
        let errs = []
        let code = await runSwitchCli(['b@x.com'], { opt: fx.opt, out: () => {}, err: (s) => errs.push(s), observeMs: 0 })
        assert.strictEqual(code, 1)
        assert.ok(!errs.join('\n').includes('claudeCapture') && errs.join('\n').includes('claudeLogin'), errs.join('\n'))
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

    //查得使用中憑證已不屬全域設定所記之帳號(a)而兩份檔比對不出者之標記; 四條路徑之接線在unit-claudeLiveOwner
    describe('markLeft: 全域設定仍記先前帳號時之標記', () => {
        let MIN = 60000
        let T = Date.UTC(2026, 11, 25, 0, 0, 0)
        let p = null
        let dir = ''
        let iso = (t) => new Date(t).toISOString()
        let putRecord = (n, at, id = 'r1') => fs.writeFileSync(path.join(fx.opt.slotsRoot, '_active.json'), JSON.stringify({ [recordKey(p)]: { email: `${n}@x.com`, accountUuid: `uuid-${n}`, at: iso(at), id } }))
        //putA, a之槽位: 來源、存入時刻(相對於紀錄之時刻T)、access token到期(相對於T)
        let putA = (source, savedAt, expiresAt = 60 * MIN) => {
            fx.putSlot('a', { expiresAt: T + expiresAt })
            fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ email: 'a@x.com', source, savedAt: iso(T + savedAt) }))
        }
        let metaText = () => fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')
        let meta = () => JSON.parse(metaText())
        let mark = (now = MIN, o = {}) => markLeft(p, 'a@x.com', { now: T + now, ...o })
        let NONE = { marked: [], unmarked: [], warnings: [] }
        let MARKED = { ...NONE, marked: ['a@x.com'] }
        let left = async (now = MIN) => needsLeft(await scanSlot(dir), JSON.parse(fs.readFileSync(path.join(fx.opt.slotsRoot, '_active.json'), 'utf8'))[recordKey(p)], T + now)

        beforeEach(() => {
            p = getClaudePaths(fx.opt)
            dir = path.join(fx.opt.slotsRoot, 'a@x.com')
            putRecord('a', T)
        })

        it('判準同外部切換偵測: 紀錄之後以claudeLogin寫入、由維持登入換新或核對為最新(且距到期逾10分鐘)者不標, 其餘標記(含切換未成而只寫回其槽位者: 其後該帳號仍在使用); 使用中帳號之紀錄不變', async () => {
            for (let [source, savedAt, expiresAt, marked] of [
                ['capture', 1, 60 * MIN, true], ['', 1, 60 * MIN, true],
                ['login', 1, 0, false], ['login', 0, 0, true],
                ['renew', 1, 0, false], ['renew', 0, 0, true],
                ['switch-out', 1, 60 * MIN, true],
                ['keep', 0, 11 * MIN + 1, false], ['keep', 0, 11 * MIN, true], ['keep', -1, 60 * MIN, true],
            ]) {
                putA(source, savedAt, expiresAt)
                let rec = fs.readFileSync(path.join(fx.opt.slotsRoot, '_active.json'), 'utf8')
                let label = `${source} ${savedAt} ${expiresAt}`
                assert.deepStrictEqual(await mark(), marked ? MARKED : NONE, label)
                assert.deepStrictEqual([meta().stale, meta().staleAt, meta().source, fs.readFileSync(path.join(fx.opt.slotsRoot, '_active.json'), 'utf8')], [marked ? true : undefined, marked ? iso(T + MIN) : undefined, source, rec], label)
            }
        })

        it('已標記者不重寫; 第一次即判為最新者, 其後不因時間過去而改標, 至紀錄更新或槽位重寫為止', async () => {
            putA('capture', 1)
            await mark()
            assert.deepStrictEqual([await mark(2 * MIN), meta().staleAt, await left()], [NONE, iso(T + MIN), false])

            putA('keep', 0)
            assert.strictEqual(await left(), true)
            assert.deepStrictEqual([await mark(), meta().stale, await left(), await left(59 * MIN)], [NONE, undefined, false, false])
            assert.deepStrictEqual([await mark(59 * MIN), meta().stale], [NONE, undefined])
            putRecord('a', T, 'r2') //其間a又使用過
            assert.deepStrictEqual([await left(59 * MIN), (await mark(59 * MIN)).marked], [true, ['a@x.com']])

            putA('keep', 0)
            await mark()
            writeSlot(dir, { credText: cred('a'), oauthAccount: profile('a'), source: 'capture' })
            assert.deepStrictEqual((await mark()).marked, ['a@x.com'])
        })

        it('沒有紀錄、紀錄為另一帳號、沒有槽位(含空夾、只剩meta.json): 無從判定, 不標記', async () => {
            putA('capture', 1)
            putRecord('b', T)
            assert.deepStrictEqual([await left(), await mark()], [false, NONE])
            fs.rmSync(path.join(fx.opt.slotsRoot, '_active.json'))
            assert.deepStrictEqual([await mark(), meta().stale], [NONE, undefined])
            putRecord('a', T)
            for (let file of ['.credentials.json', '.claude.json', 'meta.json']) {
                fs.rmSync(path.join(dir, file))
                let names = fs.readdirSync(dir)
                if (file !== '.credentials.json') {
                    assert.deepStrictEqual([await mark(), await mark(MIN, { force: true }), fs.readdirSync(dir), names.length === 1 && meta().stale], [NONE, NONE, names, names.length === 1 ? undefined : false], file)
                }
            }
            fs.rmSync(dir, { recursive: true })
            assert.deepStrictEqual([await mark(), await mark(MIN, { force: true }), fs.existsSync(dir)], [NONE, NONE, false])
        })

        it('槽位不完整: 有憑證而.claude.json不見、毀損或沒有可用之email者同讀不到(force者一律標記而保留meta.json其餘內容, 其餘拋錯而不動); 缺憑證檔而有帳號資訊者照常標記', async () => {
            for (let content of INCOMPLETE) {
                putA('login', 1)
                putFile('a', '.claude.json', content)
                let before = metaText()
                await assert.rejects(() => mark(), { file: '.claude.json' }, String(content))
                assert.strictEqual(metaText(), before, String(content))
                assert.deepStrictEqual([await mark(MIN, { force: true }), meta()], [MARKED, { ...JSON.parse(before), stale: true, staleAt: iso(T + MIN) }], String(content))
            }
            putA('capture', 1)
            putFile('a', '.credentials.json', null)
            assert.deepStrictEqual([await mark(), meta().stale], [MARKED, true])
        })

        it('標記寫不進去: 供切換使用者(force)只警告並列於unmarked, 其餘拋錯, 下次再判; 判為最新而記不下者(keptFor), 供切換使用者不影響', async () => {
            putA('capture', 1)
            lockMeta('a')
            await assert.rejects(() => mark(), { code: 'EROFS' })
            assert.deepStrictEqual([await mark(MIN, { force: true }), meta().stale], [{ marked: [], unmarked: ['a@x.com'], warnings: [UNMARKED('a')] }, undefined])
            restore()
            putA('keep', 0)
            lockMeta('a')
            await assert.rejects(() => mark(), { code: 'EROFS' })
            assert.deepStrictEqual([await mark(MIN, { force: true }), meta().keptFor], [NONE, undefined])
        })

        it('槽位讀不到: 供切換使用者(force)一律標記, meta.json亦讀不到者重建; 其餘拋錯而不動, 下次再判; 紀錄為另一帳號者不讀不標', async () => {
            putA('login', 1)
            fs.writeFileSync(path.join(dir, 'meta.json'), 'x')
            putRecord('b', T)
            assert.deepStrictEqual([await mark(), await mark(MIN, { force: true }), metaText()], [NONE, NONE, 'x'])
            putRecord('a', T)
            await assert.rejects(() => mark(), /can not parse meta\.json/)
            assert.strictEqual(metaText(), 'x')
            assert.deepStrictEqual([await mark(MIN, { force: true }), meta()], [MARKED, { email: 'a@x.com', stale: true, staleAt: iso(T + MIN) }])
        })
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
