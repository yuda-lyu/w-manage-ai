import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import assert from 'assert/strict'
import WManageAi from '../src/WManageAi.mjs'
import { isEmail, isMailShape, isPastName, toJson, writeSlot, BAD_NAME } from '../src/claudeStore.mjs'
import { saveLogin } from '../src/claudeAccounts.mjs'
import { markLeft } from '../src/claudeActive.mjs'
import { getClaudePaths } from '../src/claudePaths.mjs'
import { acquireSlotsLock } from '../src/claudeSlotsLock.mjs'
import { toDecimal, toNum } from '../src/cliCommon.mjs'
import { runListCli } from '../src/cliList.mjs'
import { runKeepCli } from '../src/cliKeep.mjs'
import { createFixture, cred, profile, win } from './tools/claudeFixture.mjs'


//帳號名稱(槽位夾名)之規則, 與1.0.27以前所建而不合現行規則之槽位: 列表照列並標示, 其餘帳號不受影響
//憑證檔帶檔首BOM者: 收錄、切換、復原皆可用, 原文照存; 內容不是JSON者之錯誤為固定訊息
//全程用假憑證與暫存資料夾


let { captureClaude, listClaude, switchClaude, rotateClaude, keepClaude, getActiveClaude, listClaudeCredits, setClaudeCredit, removeClaudeCredit } = WManageAi

let BOM = '\u{FEFF}'
let ODD = 'o\u{200B}@x.com' //零寬空白: 可建資料夾, 而顯示時看不出
let ODD_SHOWN = 'o?@x.com'
let ODD_ERR = `slot ${ODD_SHOWN}: its name can not be used as an account name`
let FILES = ['.credentials.json', '.claude.json']

let fx = null
let credPath = () => path.join(fx.opt.configDir, '.credentials.json')
let read = (fp) => fs.readFileSync(fp, 'utf8')
let slotFile = (name, file = '.credentials.json') => path.join(fx.opt.slotsRoot, name, file)

//putOdd, 名稱不合現行規則之槽位: name為夾名, email為其帳號資訊所記者
let putOdd = (name = ODD, email = ODD) => {
    fs.mkdirSync(path.dirname(slotFile(name)), { recursive: true })
    fs.writeFileSync(slotFile(name), cred('o'))
    fs.writeFileSync(slotFile(name, '.claude.json'), JSON.stringify({ oauthAccount: { ...profile('o'), emailAddress: email } }))
}
let oddText = (name = ODD) => FILES.map((f) => read(slotFile(name, f)))

let cap = async (fn, args, env) => {
    let out = []
    let code = await fn(args, { opt: fx.opt, out: (s) => out.push(s), err: (s) => out.push(s), ...env })
    return { code, out }
}


describe('unit-slotName', function() {
    this.timeout(60000)

    beforeEach(function() {
        fx = createFixture('name')
        for (let n of ['a', 'b', 'c']) {
            fx.putSlot(n)
        }
        fx.putLive('a')
    })

    afterEach(function() {
        fx.cleanup()
    })


    describe('帳號名稱之規則', function() {

        it('合格者: 單一@之email, 頭尾空白不計, 非英文字母亦可; 只是含保留名之字樣者照收', function() {
            for (let v of ['a@x.com', ' A.b+c_d-e@X.co.jp ', 'o\'neil@x.com', '使用者@例子.tw', 'con@x.com', 'nul-1@x.com', 'xcon.a@x.com', 'com10.a@x.com']) {
                assert.deepEqual([isEmail(v), isMailShape(v)], [true, true], v)
            }
        })

        it('拒收: 含控制字元或格式字元(零寬、雙向控制、軟連字號)、結尾為點、作Windows檔名時為保留裝置名者; 其形狀仍為email', function() {
            for (let v of ['a\u{1}@x.com', 'a\u{7F}@x.com', 'a\u{85}@x.com', 'a\u{AD}@x.com', 'a\u{200B}@x.com', 'a\u{200D}@x.com', 'a\u{202E}@x.com', 'a@x.com\u{2066}', 'a\u{E0041}@x.com', 'a@x.com.', 'a@x.com..', 'con.a@x.com', 'NUL.b@x.com', 'Com1.c@x.com', 'lpt9.d@x.com']) {
                assert.deepEqual([isEmail(v), isMailShape(v)], [false, true], JSON.stringify(v))
            }
            for (let v of ['', ' ', 'a', '@x', 'a@', 'a@b@c', 'a b@x.com', 'a/b@x.com', 'a\\b@x.com', 'a:b@x.com', 'a\u{0}@x.com', 5, null, undefined, {}, ['a@x.com']]) {
                assert.deepEqual([isEmail(v), isMailShape(v)], [false, false], JSON.stringify(v))
            }
            //規則不分平台(同一槽位可能跨機使用)
            let platform = Object.getOwnPropertyDescriptor(process, 'platform')
            try {
                Object.defineProperty(process, 'platform', { ...platform, value: 'linux' })
                assert.deepEqual(['con.a@x.com', 'NUL.b@x.com', 'a@x.com.', 'a@x.com'].map(isEmail), [false, false, false, true])
            }
            finally {
                Object.defineProperty(process, 'platform', platform)
            }
        })

        it('既有檔案所記之名稱: 只看形狀, 且須為已去頭尾空白之小寫', function() {
            assert.deepEqual(['a@x.com', ODD, 'con.a@x.com', 'A@x.com', ' a@x.com', 'a', 5].map(isPastName), [true, true, true, false, false, false, false])
        })

        it('以不合規則之名稱指定帳號者拒絕(切換、輪換、額度), 不寫任何檔', async function() {
            let before = fs.readdirSync(fx.opt.slotsRoot).sort()
            let live = read(credPath())
            for (let v of [ODD, 'con.a@x.com', 'b@x.com.']) {
                await assert.rejects(switchClaude(v, fx.opt), /^Error: invalid email/, v)
                await assert.rejects(rotateClaude({ ...fx.opt, emails: ['a@x.com', v], funGetQuota: fx.quota({}) }), /^Error: invalid opt\.emails\[1\]: must be an email address$/, v)
                await assert.rejects(setClaudeCredit(v, { amount: 1, remaining: 1, resetAt: Date.now() + 86400000 }, fx.opt), /^Error: invalid email/, v)
            }
            assert.deepEqual([fs.readdirSync(fx.opt.slotsRoot).sort(), read(credPath()) === live, fx.calls], [before, true, []])
        })
    })


    describe('名稱不合現行規則之既有槽位', function() {

        it('列表照列並標示(unreadable為folder name), 不可切換, 不查其額度; 其餘帳號照常, 內容不動', async function() {
            for (let [name, email] of [[ODD, ODD], ['old-folder', ODD]]) {
                putOdd(name, email)
                let before = oddText(name)
                let rows = await listClaude({ ...fx.opt, withQuota: true, funGetQuota: fx.quota({ a: [win(1)], b: [win(1)], c: [win(1)] }) })
                assert.deepEqual(rows.map((r) => [r.email, r.switchable, r.unreadable, r.quotaState]).sort((x, y) => (x[0] < y[0] ? -1 : 1)), [
                    ['a@x.com', false, undefined, 'ok'], ['b@x.com', true, undefined, 'ok'], ['c@x.com', true, undefined, 'ok'], [name, false, BAD_NAME, 'error'],
                ], name)
                assert.deepEqual(oddText(name), before)
                fs.rmSync(path.dirname(slotFile(name)), { recursive: true })
            }
            assert.equal(BAD_NAME, 'folder name')
        })

        it('命令列claudeList: 該列標[名稱不合規則]並附處置, 名稱中看不出之字元以?代之, 不說成讀不到; 離開碼0', async function() {
            putOdd()
            let { code, out } = await cap(runListCli, [])
            let i = out.findIndex((s) => s.includes(ODD_SHOWN))
            assert.equal(code, 0)
            assert.ok(out[i].startsWith(`  ${ODD_SHOWN}  [不可切換][名稱不合規則]  方案:?`), out[i])
            assert.match(out[i + 1], /^ {4}其名稱不可作帳號名稱\(含控制或格式字元、以點結尾, 或為 Windows 保留名\), 不可切換亦不維持, 內容未動; /)
            assert.deepEqual([out.join('\n').includes('\u{200B}'), out.some((s) => s.includes('讀不到'))], [false, false])
        })

        it('維持登入: 該帳號列為讀不到而不換新, 內容不動, 其餘照常; 命令列之文字亦代換看不出之字元', async function() {
            putOdd()
            fs.writeFileSync(slotFile(ODD), cred('o', { expiresAt: Date.now() - 1000 }))
            let before = oddText()
            let r = await keepClaude({ ...fx.opt, claudeExe: path.join(fx.root, 'none.exe'), funGetQuota: fx.quota({}) })
            assert.deepEqual([r.action, r.accounts.filter((x) => x.email === ODD).map((x) => [x.state, x.reason]), r.accounts.filter((x) => x.email !== ODD && !x.active).map((x) => x.state)], ['done', [['unreadable', BAD_NAME]], ['valid', 'valid']])
            assert.deepEqual(oddText(), before)
            let { out } = await cap(runKeepCli, [], { opt: { ...fx.opt, claudeExe: path.join(fx.root, 'none.exe'), funGetQuota: fx.quota({}) } })
            assert.equal(out.filter((s) => s.includes(`  ${ODD_SHOWN}  其名稱不可作帳號名稱`)).length, 1, out.join('\n'))
            assert.equal(out.join('\n').includes('\u{200B}'), false)
        })

        it('切換與收錄他帳號: 照常完成, 警告註明略過該槽位', async function() {
            putOdd()
            let before = oddText()
            let r = await switchClaude('b@x.com', fx.opt)
            assert.deepEqual([r.to, r.warnings], ['b@x.com', [`${ODD_ERR}, skipped`]])
            assert.equal(await getActiveClaude(fx.opt), 'b@x.com')
            assert.equal((await captureClaude(fx.opt)).email, 'b@x.com')
            assert.deepEqual(oddText(), before)
        })

        it('輪換: 列為讀不到之候選者而略過, 不查其額度, 其餘候選者照常切換', async function() {
            fs.rmSync(path.join(fx.opt.slotsRoot, 'b@x.com'), { recursive: true })
            fs.rmSync(path.join(fx.opt.slotsRoot, 'c@x.com'), { recursive: true })
            putOdd('b\u{200B}@x.com', 'b\u{200B}@x.com')
            fx.putSlot('c')
            let r = await rotateClaude({ ...fx.opt, funGetQuota: fx.quota({ a: [win(100)], c: [win(1)] }) })
            assert.deepEqual([r.action, r.to, r.candidates], ['switched', 'c@x.com', [{ email: 'b\u{200B}@x.com', state: 'unreadable' }, { email: 'c@x.com', state: 'ok', usedPercent: 1 }]])
            assert.deepEqual(fx.calls.filter((e) => !['a@x.com', 'c@x.com'].includes(e)), [])
        })

        it('每月額度之兩檔記有舊名稱者: 其他帳號照列、照記, 舊名稱者照列', async function() {
            let c = { amount: 200, remaining: 150, resetAt: Date.now() + 86400000, seenAt: Date.now() - 60000 }
            await setClaudeCredit('a@x.com', c, fx.opt)
            let fp = path.join(fx.opt.slotsRoot, '_credit.json')
            let set = JSON.parse(read(fp))
            fs.writeFileSync(fp, JSON.stringify({ ...set, [ODD]: set['a@x.com'] }))
            fs.writeFileSync(path.join(fx.opt.slotsRoot, '_credit.jsonl'), `${JSON.stringify({ email: ODD, at: new Date().toISOString(), usd: 7 })}\n`)
            let rows = await listClaudeCredits(fx.opt)
            assert.deepEqual(rows.map((r) => [r.email, r.remaining]).sort((x, y) => x[1] - y[1]), [[ODD, 143], ['a@x.com', 150]])
            assert.deepEqual(await removeClaudeCredit('a@x.com', fx.opt), { email: 'a@x.com', removed: true })
            assert.deepEqual(Object.keys(JSON.parse(read(fp))), [ODD])
        })
    })


    describe('名稱不合現行規則之槽位, 其帳號之email已合規則者: 另建槽位', function() {

        //put, 夾名不合規則而帳號資訊所記為o@x.com之槽位, 使用中者即該帳號; 真實憑證不帶accountUuid
        let put = () => {
            putOdd('con.a@x.com', 'o@x.com')
            fs.writeFileSync(slotFile('con.a@x.com'), cred('o', { accountUuid: undefined }))
        }
        let putLive = (n) => {
            fs.writeFileSync(credPath(), cred(n, { accountUuid: undefined }))
            fs.writeFileSync(fx.opt.globalConfigPath, JSON.stringify({ oauthAccount: profile('o') }))
        }
        let row = async (email) => (await listClaude(fx.opt)).filter((r) => r.email === email).map((r) => [r.active, r.switchable, r.unreadable])

        it('登入: 存入以現在之email為名之新槽位, 可切換過去; 原夾不寫入而照列', async function() {
            put()
            let before = oddText('con.a@x.com')
            let r = await saveLogin({ slotsRoot: fx.opt.slotsRoot, credText: cred('o9'), oauthAccount: profile('o'), staging: '' })
            assert.deepEqual([r.email, path.basename(r.slotDir), r.warnings, read(slotFile('o@x.com')) === cred('o9')], ['o@x.com', 'o@x.com', [], true])
            assert.deepEqual([oddText('con.a@x.com'), fs.readdirSync(path.join(fx.opt.slotsRoot, 'con.a@x.com')).sort()], [before, FILES.toSorted()])
            assert.deepEqual([await row('o@x.com'), await row('con.a@x.com')], [[[false, true, undefined]], [[false, false, BAD_NAME]]])
            assert.equal((await switchClaude('o@x.com', fx.opt)).to, 'o@x.com')
        })

        it('收錄: 同樣另建; 權杖與原夾所存者相同時不必問帳號, 不同者以問得者為準', async function() {
            for (let [n, asks] of [['o', 0], ['o9', 1]]) {
                put()
                putLive(n)
                fx.asks.length = 0
                let before = oddText('con.a@x.com')
                let r = await captureClaude({ ...fx.opt, funGetQuota: fx.asker('o') })
                assert.deepEqual([r.email, path.basename(r.slotDir), r.slotKept, fx.asks.length], ['o@x.com', 'o@x.com', undefined, asks], n)
                assert.deepEqual([read(slotFile('o@x.com')) === read(credPath()), oddText('con.a@x.com')], [true, before], n)
                fs.rmSync(path.join(fx.opt.slotsRoot, 'o@x.com'), { recursive: true })
            }
        })

        it('切換到他帳號: 使用中之登入存入新槽位後照常切換, 其後不再標記或改寫原夾', async function() {
            put()
            putLive('o')
            let before = oddText('con.a@x.com')
            let r = await switchClaude('b@x.com', { ...fx.opt, funGetQuota: fx.asker('o') })
            assert.deepEqual([r.from, r.to, r.warnings], ['o@x.com', 'b@x.com', ['slot con.a@x.com: its name can not be used as an account name, skipped', 'live account was not in slots, saved it automatically']])
            assert.deepEqual([read(slotFile('o@x.com')) === cred('o', { accountUuid: undefined }), oddText('con.a@x.com'), fs.existsSync(slotFile('con.a@x.com', 'meta.json'))], [true, before, false])
        })

        it('先前使用中者為此種帳號而於本套件以外被切離: 原夾不標記不改寫, 不警告標記失敗', async function() {
            put()
            putLive('o')
            await listClaude(fx.opt) //記下使用中帳號
            fx.putLive('a')
            let r = await switchClaude('b@x.com', fx.opt)
            assert.deepEqual([r.warnings, fs.existsSync(slotFile('con.a@x.com', 'meta.json'))], [['slot con.a@x.com: its name can not be used as an account name, skipped'], false])
        })

        it('全域設定所記者為他帳號, 而問得使用中之登入屬於此帳號: 視為沒有槽位, 以現在之email稱之並建議claudeLogin; 原夾不動', async function() {
            put()
            fs.writeFileSync(credPath(), cred('o9', { accountUuid: undefined }))
            let before = oddText('con.a@x.com')
            await assert.rejects(captureClaude({ ...fx.opt, funGetQuota: fx.asker('o') }), { code: 'OWNER_MISMATCH', message: 'the live credentials belong to o@x.com while the global config names a@x.com, so they were not saved as a@x.com; they were kept in the _backup folder of the slots root (kept-live-credentials.json.<time>.bak), because that account has no slot; run claudeLogin to add o@x.com, or run claudeSwitch to the account you want to use (it keeps a copy of the login in use first)' })
            assert.deepEqual([fx.asks.length > 0, oddText('con.a@x.com'), fs.existsSync(slotFile('con.a@x.com', 'meta.json')), fs.existsSync(slotFile('o@x.com'))], [true, before, false, false])
        })

        it('標記被切離之帳號: 其夾名不合規則者不標記不改寫, 亦不回報標記失敗(切換與其他呼叫端皆同)', async function() {
            put()
            putLive('o')
            await listClaude(fx.opt) //記下使用中帳號
            for (let force of [false, true]) {
                assert.deepEqual(await markLeft(getClaudePaths(fx.opt), 'con.a@x.com', { force }), { marked: [], unmarked: [], warnings: [] }, String(force))
                assert.equal(fs.existsSync(slotFile('con.a@x.com', 'meta.json')), false, String(force))
            }
            //對照: 名稱合規則者只標記該帳號之槽位, 列於其前之他帳號槽位不動
            fx.resetLive('b')
            for (let n of ['a', 'b']) {
                fx.putSlot(n)
            }
            await listClaude(fx.opt)
            assert.deepEqual(await markLeft(getClaudePaths(fx.opt), 'b@x.com'), { marked: ['b@x.com'], unmarked: [], warnings: [] })
            assert.deepEqual([JSON.parse(read(slotFile('b@x.com', 'meta.json'))).stale, fs.existsSync(slotFile('a@x.com', 'meta.json'))], [true, false])
        })
    })


    describe('使用中帳號之email不合現行規則', function() {
        let BAD = 'con.a@x.com'
        let KEPT = (name) => `they were kept in the _backup folder of the slots root (${name}.<time>.bak), because its email can not be used as an account name`

        //putBad, 使用中者為此種帳號; hasSlot為1.0.27以前已收錄其登入; uuid為憑證是否自帶識別
        let putBad = (hasSlot, uuid) => {
            let text = cred('o', uuid ? {} : { accountUuid: undefined })
            if (hasSlot) {
                putOdd(BAD, BAD)
                fs.writeFileSync(slotFile(BAD), text)
            }
            fs.writeFileSync(credPath(), text)
            fs.writeFileSync(fx.opt.globalConfigPath, JSON.stringify({ oauthAccount: { ...profile('o'), emailAddress: BAD } }))
            return text
        }
        let backups = (name) => {
            let dir = path.join(fx.opt.slotsRoot, '_backup')
            return fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.startsWith(`${name}.`)).map((n) => read(path.join(dir, n))) : []
        }
        let answers = { '問得': async () => ({ ok: true, email: BAD, windows: [] }), '問不到': async () => ({ ok: false, email: '', errorType: 'network' }) }
        let reset = () => {
            for (let n of ['_backup', BAD]) {
                fs.rmSync(path.join(fx.opt.slotsRoot, n), { recursive: true, force: true })
            }
        }

        it('可切換到其他帳號: 先備份使用中之登入並警告; 不為其建立或改寫槽位(有無槽位、憑證有無識別、問得到與否皆同)', async function() {
            for (let hasSlot of [true, false]) {
                for (let uuid of [true, false]) {
                    for (let [k, funGetQuota] of Object.entries(answers)) {
                        let name = JSON.stringify([hasSlot, uuid, k])
                        reset()
                        fx.putSlot('b')
                        let text = putBad(hasSlot, uuid)
                        let before = hasSlot ? oddText(BAD) : null
                        let r = await switchClaude('b@x.com', { ...fx.opt, funGetQuota })
                        assert.deepEqual([r.from, r.to, r.changed, await getActiveClaude(fx.opt)], [BAD, 'b@x.com', false, 'b@x.com'], name)
                        assert.ok(r.warnings.includes(`the live credentials of ${BAD} were not saved to a slot; ${KEPT('credentials.json')}: sign in to it with Claude Code to use it again`), `${name} ${r.warnings.join(' | ')}`)
                        assert.equal(backups('credentials.json').includes(text), true, name)
                        assert.deepEqual([fs.existsSync(path.join(fx.opt.slotsRoot, BAD)), hasSlot ? oddText(BAD) : null, fs.existsSync(slotFile(BAD, 'meta.json'))], [hasSlot, before, false], name)
                    }
                }
            }
        })

        it('收錄: 以說明此事之固定訊息拒絕, 使用中之登入已備份, 不建立或改寫槽位', async function() {
            for (let hasSlot of [true, false]) {
                reset()
                let text = putBad(hasSlot, false)
                let before = hasSlot ? oddText(BAD) : null
                await assert.rejects(captureClaude({ ...fx.opt, funGetQuota: answers['問得'] }), (err) => err.message === `the live credentials of ${BAD} were not saved to a slot; ${KEPT('kept-live-credentials.json')}`, String(hasSlot))
                assert.deepEqual([backups('kept-live-credentials.json'), fs.existsSync(path.join(fx.opt.slotsRoot, BAD)), hasSlot ? oddText(BAD) : null], [[text], hasSlot, before], String(hasSlot))
            }
        })

        it('維持登入: 該列為unreadable(folder name)而不寫入, 其餘帳號照常; 命令列寫明名稱不合規則', async function() {
            for (let hasSlot of [true, false]) {
                reset()
                putBad(hasSlot, false)
                let before = hasSlot ? oddText(BAD) : null
                let old = new Date(Date.now() - 600000)
                for (let fp of [credPath(), fx.opt.globalConfigPath]) {
                    fs.utimesSync(fp, old, old) //已靜止
                }
                let opt = { ...fx.opt, claudeExe: path.join(fx.root, 'none.exe'), funGetQuota: answers['問得'] }
                let r = await keepClaude(opt)
                assert.deepEqual([r.action, r.accounts.map((a) => [a.email, a.active, a.state, a.reason])], ['done', [...['a', 'b', 'c'].map((n) => [`${n}@x.com`, false, 'valid', '']), [BAD, true, 'unreadable', BAD_NAME]]], String(hasSlot))
                assert.deepEqual([fs.existsSync(path.join(fx.opt.slotsRoot, BAD)), hasSlot ? oddText(BAD) : null], [hasSlot, before], String(hasSlot))
                let { out } = await cap(runKeepCli, [], { opt })
                assert.equal(out.filter((s) => s.startsWith(`* ${BAD}  使用中, 其名稱不可作帳號名稱`)).length, 1, out.join('\n'))
            }
        })

        it('輪換: 不自動切離, 以說明此事與處置之固定訊息拒絕, 不查額度', async function() {
            putBad(true, false)
            await assert.rejects(rotateClaude({ ...fx.opt, funGetQuota: fx.quota({ b: [win(1)] }) }), (err) => err.message === `the email of the account in use (${BAD}) can not be used as an account name, so it is not switched automatically: switch to another account with claudeSwitch`)
            assert.deepEqual(fx.calls, [])
        })

        //keepRest, 使用中之兩檔皆已靜止時維持一次
        let keepRest = async (funGetQuota) => {
            let old = new Date(Date.now() - 600000)
            for (let fp of [credPath(), fx.opt.globalConfigPath]) {
                fs.utimesSync(fp, old, old)
            }
            let opt = { ...fx.opt, claudeExe: path.join(fx.root, 'none.exe'), funGetQuota }
            let r = await keepClaude(opt)
            return { row: r.accounts.find((a) => a.active), warnings: r.warnings, out: (await cap(runKeepCli, [], { opt })).out }
        }

        it('全域設定所記者為此種帳號而使用中之登入屬於他帳號: 不建議以claudeLogin登入或切換到它', async function() {
            for (let hasSlot of [true, false]) {
                reset()
                putBad(hasSlot, false)
                for (let fp of [credPath(), slotFile('b@x.com')]) {
                    fs.writeFileSync(fp, cred('b', { accountUuid: undefined })) //憑證自帶識別者, 與全域設定不合即視為登入進行中, 不在此列
                }
                let { row, warnings, out } = await keepRest(answers['問不到'])
                assert.deepEqual([row.email, row.state], [BAD, 'current'], String(hasSlot))
                assert.equal(warnings.filter((s) => s.startsWith(`the live credentials belong to b@x.com while the global config names ${BAD}`) && s.endsWith(`; to keep using b@x.com, run claudeSwitch to it; the email of ${BAD} can not be used as an account name, so it can not be switched to`)).length, 1, warnings.join(' | '))
                assert.equal(out.filter((s) => s.startsWith(`* ${BAD}  使用中, 使用中之登入屬於另一帳號`) && s.endsWith('; 此帳號之 email 不可作帳號名稱, 不可切換過去')).length, 1, out.join('\n'))
            }
        })

        it('使用中之登入屬於此種帳號而全域設定所記者為他帳號: 三處皆只備份, 不建議以claudeLogin收錄; 其權杖已在該夾者不必問', async function() {
            for (let hasSlot of [true, false]) {
                let start = () => {
                    reset()
                    fs.rmSync(path.join(fx.opt.slotsRoot, '_active.json'), { force: true })
                    fx.putSlot('a')
                    let text = putBad(hasSlot, false)
                    fs.writeFileSync(fx.opt.globalConfigPath, JSON.stringify({ oauthAccount: profile('a') }))
                    return text
                }
                let asked = 0
                let funGetQuota = async (...a) => {
                    asked++
                    return answers['問得'](...a)
                }
                let head = `the live credentials belong to ${BAD} while the global config names a@x.com`

                let text = start()
                let { row, warnings } = await keepRest(funGetQuota)
                assert.deepEqual([row.email, row.state, backups('kept-live-credentials.json')], ['a@x.com', 'no-slot', [text]], String(hasSlot))
                assert.equal(warnings.filter((s) => s === `${head}; ${KEPT('kept-live-credentials.json')}; run claudeSwitch to an account other than a@x.com (it keeps a copy first); the slot of a@x.com may be stale, so sign in to it with claudeLogin before switching to it`).length, 1, warnings.join(' | '))

                start()
                await assert.rejects(captureClaude({ ...fx.opt, funGetQuota }), { code: 'OWNER_MISMATCH', message: `${head}, so they were not saved as a@x.com; ${KEPT('kept-live-credentials.json')}; run claudeSwitch to the account you want to use (it keeps a copy of the login in use first)` }, String(hasSlot))

                start()
                let r = await switchClaude('b@x.com', { ...fx.opt, funGetQuota })
                assert.equal(r.warnings.filter((s) => s === `${head}; ${KEPT('credentials.json')}: sign in to it with Claude Code to use it again; the credentials in the slot of the account in the global config were left as they are`).length, 1, r.warnings.join(' | '))
                assert.deepEqual([asked > 0, fs.existsSync(path.join(fx.opt.slotsRoot, BAD))], [!hasSlot, hasSlot])
            }
        })

        it('使用中之登入已被清空: 不說成讀不到某檔', async function() {
            putBad(true, false)
            fs.writeFileSync(credPath(), '{}')
            for (let fn of [runListCli, runKeepCli]) {
                let { out } = await cap(fn, [], { opt: { ...fx.opt, claudeExe: path.join(fx.root, 'none.exe'), funGetQuota: answers['問得'] } })
                assert.deepEqual([out.some((s) => s.includes('其槽位之名稱不可作帳號名稱')), out.join('\n').includes(BAD_NAME)], [true, false], out.join('\n'))
            }
        })
    })


    describe('檔首BOM與不是JSON之內容', function() {

        it('toJson: 去單一檔首BOM; 不是JSON者(含兩個BOM)為null', function() {
            assert.deepEqual(['{"a":1}', `${BOM}{"a":1}`, `${BOM}${BOM}{"a":1}`, `{"a":1}${BOM}`, `${BOM}`, '', '{SENTINEL'].map(toJson), [{ a: 1 }, { a: 1 }, null, null, null, null, null])
        })

        it('收錄: 使用中之憑證檔帶BOM者照原文存入槽位(尚無槽位, 或槽位已有較舊者)', async function() {
            let text = `${BOM}${cred('a9', { accountUuid: 'uuid-a' })}`
            fs.writeFileSync(credPath(), text)
            for (let has of [false, true]) {
                if (!has) {
                    fs.rmSync(path.join(fx.opt.slotsRoot, 'a@x.com'), { recursive: true })
                }
                let r = await captureClaude(fx.opt)
                assert.deepEqual([r.email, r.warnings, read(slotFile('a@x.com')) === text], ['a@x.com', [], true], String(has))
                fx.putSlot('a')
            }
        })

        it('切換: 使用中者與目標槽位之憑證皆帶BOM, 切換後兩份皆為原文', async function() {
            let [mine, theirs] = [`${BOM}${cred('a9', { accountUuid: 'uuid-a' })}`, `${BOM}${cred('b')}`]
            fs.writeFileSync(credPath(), mine)
            fs.writeFileSync(slotFile('b@x.com'), theirs)
            let r = await switchClaude('b@x.com', fx.opt)
            assert.deepEqual([r.from, r.to, r.warnings], ['a@x.com', 'b@x.com', []])
            assert.deepEqual([read(slotFile('a@x.com')) === mine, read(credPath()) === theirs], [true, true])
        })

        it('writeSlot: 憑證原文不是JSON或沒有登入者, 以固定訊息拒絕(不含內容), 不寫任何檔', function() {
            let dir = path.join(fx.opt.slotsRoot, 'd@x.com')
            for (let credText of ['{SENTINEL', `${BOM}{SENTINEL`, `${BOM}${BOM}${cred('d')}`, 'null', '"SENTINEL"', '']) {
                assert.throws(() => writeSlot(dir, { credText, oauthAccount: profile('d'), source: 'login' }), (err) => err.name === 'Error' && err.message === 'invalid credentials: claudeAiOauth.accessToken or refreshToken missing', JSON.stringify(credText).slice(0, 30))
            }
            assert.equal(fs.existsSync(dir), false)
        })

        it('未完成換新之紀錄帶BOM者照常復原; 不是JSON者移除並警告, 訊息不含內容', async function() {
            let fp = path.join(fx.opt.slotsRoot, '_renewing-b@x.com.json')
            let run = async (text) => {
                fs.writeFileSync(slotFile('b@x.com', '.claude.json'), '{}')
                fs.writeFileSync(fp, text)
                let lk = await acquireSlotsLock(fx.opt.slotsRoot)
                await lk.release()
                return [lk.notes, JSON.parse(read(slotFile('b@x.com', '.claude.json'))), fs.existsSync(fp)]
            }
            let rec = JSON.stringify({ slot: 'b@x.com', oauthAccount: profile('b'), names: FILES, at: '' })
            assert.deepEqual(await run(`${BOM}${rec}`), [[], { oauthAccount: profile('b') }, false])
            assert.deepEqual(await run('{SENTINEL'), [['the renewal record of b@x.com was damaged and has been removed, check that account with claudeList'], {}, false])
        })

        it('未完成換新之紀錄其帳號之email不合現行規則者(1.0.27以前留下): 照常復原其帳號資訊, 不當成毀損而刪除', async function() {
            let oauthAccount = { ...profile('o'), emailAddress: 'con.a@x.com' }
            let fp = path.join(fx.opt.slotsRoot, '_renewing-con.a@x.com.json')
            putOdd('con.a@x.com', 'con.a@x.com')
            fs.writeFileSync(slotFile('con.a@x.com', '.claude.json'), '{}')
            fs.writeFileSync(fp, JSON.stringify({ slot: 'con.a@x.com', oauthAccount, names: FILES, at: '' }))
            let lk = await acquireSlotsLock(fx.opt.slotsRoot)
            await lk.release()
            assert.deepEqual([lk.notes, JSON.parse(read(slotFile('con.a@x.com', '.claude.json'))), fs.existsSync(fp)], [[], { oauthAccount }, false])
        })
    })


    it('toDecimal: 寫入命令列之數字一律為十進位小數, 讀回同值; 數字字串亦可', function() {
        for (let [v, s] of [[0, '0'], [1, '1'], [99.5, '99.5'], [525600, '525600'], [0.1, '0.1'], [0.000001, '0.000001'], [1e-7, '0.0000001'], [1.25e-7, '0.000000125'], ['1e-7', '0.0000001'], [' 5e-1 ', '0.5'], [2.5e-10, '0.00000000025'], [1e-21, `0.${'0'.repeat(20)}1`]]) {
            assert.deepEqual([toDecimal(v), toNum(toDecimal(v))], [s, Number(v)], String(v))
        }
        for (let v of [5e-324, 1.7976931348623157e-300]) {
            assert.equal(toNum(toDecimal(v)), v)
        }
    })
})
