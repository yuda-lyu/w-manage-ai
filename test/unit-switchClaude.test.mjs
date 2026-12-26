import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import assert from 'assert'
import WManageAi from '../src/WManageAi.mjs'
import { sysErr, createStubs } from './tools/faultFixture.mjs'


let { switchClaude, listClaude, captureClaude, getActiveClaude, rotateClaude, getClaudePaths } = WManageAi


//全程用假憑證與暫存資料夾(明給configDir、slotsRoot; 全域設定預設為<configDir>/.claude.json), 不碰真實之~/.claude

let baseDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '_tmp')
let root = ''

//期限一律自同一時刻起算: 以呼叫當下起算者, 先寫之檔與後寫之檔差數毫秒, 哪一份較新隨機器快慢而變. tag為帳號與第幾次換新(A0、A1), 同一次登入之換新其登入期限相同, access token逐次晚1分鐘
let T0 = Date.now()
let mkCred = (uuid, tag, rtExpDays = 30) => JSON.stringify({ claudeAiOauth: { accessToken: `fake-at-${tag}`, refreshToken: `fake-rt-${tag}`, expiresAt: T0 + 3600000 + (parseInt(tag.slice(1), 10) || 0) * 60000, refreshTokenExpiresAt: T0 + rtExpDays * 86400000, scopes: ['a'], subscriptionType: 'max', accountUuid: uuid, organizationUuid: `org-${uuid}` } })
let mkOa = (uuid, email) => ({ accountUuid: uuid, emailAddress: email, organizationUuid: `org-${uuid}`, displayName: email })
let readJ = (fp) => JSON.parse(fs.readFileSync(fp, 'utf8'))

function setup(name, { liveTag = 'A1', liveUuid = 'uA', liveEmail = 'a@x.com', slots = ['A', 'B'], gcIndent = 2, liveOa = true } = {}) {
    let base = path.join(root, name)
    let configDir = path.join(base, 'cfg')
    let slotsRoot = path.join(base, 'slots')
    fs.mkdirSync(configDir, { recursive: true })
    fs.writeFileSync(path.join(configDir, '.credentials.json'), mkCred(liveUuid, liveTag))
    let gc = { numStartups: 7, theme: 'dark', projects: { 'C:/p': { a: 1 } } }
    if (liveOa) {
        gc.oauthAccount = mkOa(liveUuid, liveEmail)
    }
    gc.zzzLast = true
    fs.writeFileSync(path.join(configDir, '.claude.json'), JSON.stringify(gc, null, gcIndent) + '\n')
    let defs = { A: ['uA', 'a@x.com', 'A0'], B: ['uB', 'b@x.com', 'B0'], E: ['uE', 'e@x.com', 'E0'] }
    for (let s of slots) {
        let [uuid, email, tag] = defs[s]
        let d = path.join(slotsRoot, email)
        fs.mkdirSync(d, { recursive: true })
        fs.writeFileSync(path.join(d, '.credentials.json'), mkCred(uuid, tag, s === 'E' ? -1 : 30))
        fs.writeFileSync(path.join(d, '.claude.json'), JSON.stringify({ oauthAccount: mkOa(uuid, email) }, null, 2))
    }
    return { configDir, slotsRoot }
}

let liveRt = (o) => readJ(path.join(o.configDir, '.credentials.json')).claudeAiOauth.refreshToken


describe('unit-switchClaude', function() {
    this.timeout(60000)

    beforeEach(function() {
        fs.mkdirSync(baseDir, { recursive: true })
        root = fs.mkdtempSync(path.join(baseDir, 'switch-'))
    })

    afterEach(function() {
        fs.rmSync(root, { recursive: true, force: true })
    })

    it('switches A to B: live credentials and oauthAccount become B, other keys, order and format are kept', async function() {
        let o = setup('t1')
        let r = await switchClaude('B@X.com', o)
        let live = readJ(path.join(o.configDir, '.credentials.json'))
        let gcText = fs.readFileSync(path.join(o.configDir, '.claude.json'), 'utf8')
        let gc = JSON.parse(gcText)
        assert.strict.deepEqual(r, { from: 'a@x.com', to: 'b@x.com', already: false, changed: false, warnings: [] })
        assert.strict.equal(live.claudeAiOauth.accountUuid, 'uB')
        assert.strict.equal(live.claudeAiOauth.refreshToken, 'fake-rt-B0')
        assert.strict.equal(gc.oauthAccount.emailAddress, 'b@x.com')
        assert.strict.deepEqual(Object.keys(gc), ['numStartups', 'theme', 'projects', 'oauthAccount', 'zzzLast'])
        assert.strict.equal(gc.projects['C:/p'].a, 1)
        assert.ok(gcText.startsWith('{\n  "') && gcText.endsWith('}\n'))
        assert.strict.equal(fs.readdirSync(path.join(o.slotsRoot, '_backup')).length, 1)
        assert.strict.equal(await getActiveClaude(o), 'b@x.com')
    })

    it('saves the latest live credentials of A into its slot before switching, and switching back uses them', async function() {
        let o = setup('t1b')
        await switchClaude('b@x.com', o)
        assert.strict.equal(readJ(path.join(o.slotsRoot, 'a@x.com', '.credentials.json')).claudeAiOauth.refreshToken, 'fake-rt-A1')
        let r2 = await switchClaude('a@x.com', o)
        assert.strict.equal(r2.from, 'b@x.com')
        assert.strict.equal(liveRt(o), 'fake-rt-A1')
    })

    it('releases every lock after switching', async function() {
        let o = setup('t1c')
        await switchClaude('b@x.com', o)
        let p = getClaudePaths(o)
        for (let l of [...p.credLocks, p.configLock]) {
            assert.ok(!fs.existsSync(l.dir), l.dir)
        }
    })

    it('listClaude marks the active account and returns no token', async function() {
        let o = setup('t1d')
        await switchClaude('b@x.com', o)
        let ls = await listClaude(o)
        assert.strict.equal(ls.find((x) => x.email === 'b@x.com').active, true)
        assert.strict.equal(ls.find((x) => x.email === 'a@x.com').active, false)
        assert.ok(!/fake-(at|rt)/.test(JSON.stringify(ls)))
    })

    it('switching to the active account reports already and changes nothing', async function() {
        let o = setup('t2')
        let r = await switchClaude('a@x.com', o)
        assert.strict.equal(r.already, true)
        assert.strict.equal(liveRt(o), 'fake-rt-A1')
    })

    it('rejects a target that is not in slots, or whose login has expired, without touching the live account', async function() {
        let o = setup('t3', { slots: ['A', 'E'] })
        await assert.rejects(switchClaude('zz@x.com', o), /not found in slots/)
        await assert.rejects(switchClaude('e@x.com', o), /expired/)
        assert.strict.equal(liveRt(o), 'fake-rt-A1')
    })

    it('saves a live account that is not in slots automatically', async function() {
        let o = setup('t5', { liveUuid: 'uC', liveEmail: 'c@x.com', liveTag: 'C1' })
        let r = await switchClaude('b@x.com', o)
        assert.ok(fs.existsSync(path.join(o.slotsRoot, 'c@x.com', '.credentials.json')))
        assert.strict.equal(r.from, 'c@x.com')
        assert.strict.equal(r.warnings.length, 1)
    })

    it('refuses to overwrite a live account it can not identify', async function() {
        let o = setup('t6', { liveUuid: 'uC', liveTag: 'C1', liveOa: false })
        await assert.rejects(switchClaude('b@x.com', o), /identify/)
        assert.strict.equal(liveRt(o), 'fake-rt-C1')
    })

    it('expectFrom not matching the live account changes nothing', async function() {
        let o = setup('t6b')
        let r = await switchClaude('b@x.com', { ...o, expectFrom: 'b@x.com' })
        assert.strict.equal(r.changed, true)
        assert.strict.equal(r.from, 'a@x.com')
        assert.strict.equal(liveRt(o), 'fake-rt-A1')
    })

    it('a fresh lock held by others makes it give up, keeps their lock and releases its own', async function() {
        let o = setup('t7')
        let lk = path.join(o.configDir, '.oauth_refresh.lock')
        fs.mkdirSync(lk)
        await assert.rejects(switchClaude('b@x.com', o), /lock busy/)
        assert.strict.equal(liveRt(o), 'fake-rt-A1')
        assert.ok(fs.existsSync(lk))
        assert.ok(!fs.existsSync(`${o.configDir}.lock`))
    })

    it('when the last lock (global config) is held by a live holder, the credential locks already taken are all released', async function() {
        let o = setup('t7b')
        let cfgLock = path.join(o.configDir, '.claude.json') + '.lock'
        fs.mkdirSync(cfgLock)
        //模擬活著之持有者(Claude Code每5秒更新鎖之時間)
        let holder = setInterval(() => {
            let n = new Date()
            fs.utimesSync(cfgLock, n, n)
        }, 2000)
        try {
            await assert.rejects(switchClaude('b@x.com', o), /lock busy/)
        }
        finally {
            clearInterval(holder)
        }
        let left = [path.join(o.configDir, '.oauth_refresh.lock'), `${o.configDir}.lock`, path.join(o.configDir, '.storage-write.lock')].filter((d) => fs.existsSync(d))
        assert.strict.deepEqual(left, [])
        assert.ok(fs.existsSync(cfgLock))
    })

    it('a stale lock (not updated for over 60 s) is removed and the switch goes on', async function() {
        let o = setup('t8')
        let lk = path.join(o.configDir, '.oauth_refresh.lock')
        fs.mkdirSync(lk)
        let old = new Date(Date.now() - 120000)
        fs.utimesSync(lk, old, old)
        let r = await switchClaude('b@x.com', o)
        assert.strict.equal(r.to, 'b@x.com')
        assert.ok(!fs.existsSync(lk))
    })

    it('waits for a lock released by its holder and then switches', async function() {
        let o = setup('t9')
        let lk = path.join(o.configDir, '.claude.json') + '.lock'
        fs.mkdirSync(lk)
        //持有者於首次重試前後釋放; 等待上限(10次、每次1~2秒)遠大於此
        setTimeout(() => fs.rmSync(lk, { recursive: true, force: true }), 1500)
        let r = await switchClaude('b@x.com', o)
        assert.strict.equal(r.to, 'b@x.com')
    })

    it('captureClaude saves the live account under its lower-case email', async function() {
        let o = setup('t10', { liveUuid: 'uC', liveEmail: 'C@X.com', liveTag: 'C1', slots: [] })
        let r = await captureClaude(o)
        assert.strict.equal(r.email, 'c@x.com')
        assert.ok(fs.existsSync(path.join(o.slotsRoot, 'c@x.com', 'meta.json')))
        assert.ok(!/fake-(at|rt)/.test(JSON.stringify(r)))
    })

    it('rejects invalid email, opt and path options without echoing the given value', async function() {
        let o = setup('t11')
        for (let bad of [undefined, '', '   ', 'noat', 'a/b@x.com', 'a@b@x.com', 123, 'evil\u0000@x.com']) {
            await assert.rejects(switchClaude(bad, o), (err) => /^invalid email: must be an email address$/.test(err.message), String(bad))
        }
        for (let badOpt of ['notobj', [], 1, new Map()]) {
            await assert.rejects(switchClaude('b@x.com', badOpt), /^Error: invalid opt: must be a readable object$/)
        }
        for (let k of ['configDir', 'globalConfigPath', 'slotsRoot']) {
            for (let [v, why] of [['', 'must be a non-empty string'], [1, 'must be a non-empty string'], ['C:/x\u0000y', 'must not contain a NUL character']]) {
                await assert.rejects(switchClaude('b@x.com', { ...o, [k]: v }), (err) => err.message === `invalid opt.${k}: ${why}`, `${k}=${v}`)
            }
        }
        await assert.rejects(switchClaude('b@x.com', { ...o, expectFrom: 'secret-value' }), (err) => err.message === 'invalid opt.expectFrom: must be an email address')
        assert.strict.equal(liveRt(o), 'fake-rt-A1')
    })

    //切換中途失敗、重試與失去鎖: 使用中憑證與全域設定須同屬一帳號, 或以固定代碼告知不一致且再切換一次即修復
    describe('a switch that fails half way', function() {

        let { stub, restore } = createStubs()

        afterEach(restore)

        let credPath = (o) => path.join(o.configDir, '.credentials.json')
        let gcPath = (o) => path.join(o.configDir, '.claude.json')
        let read = (fp) => fs.readFileSync(fp, 'utf8')
        let liveFiles = (o) => [credPath(o), gcPath(o)].map((fp) => (fs.existsSync(fp) ? read(fp) : null))
        let logLines = (o) => read(path.join(o.slotsRoot, '_switch.log')).split('\n').filter((x) => x !== '').map((x) => x.replace(/^.*?\[pid \d+\] /, ''))
        let slotRt = (o, email) => readJ(path.join(o.slotsRoot, email, '.credentials.json')).claudeAiOauth.refreshToken
        let INCOMPLETE = 'switch incomplete: the live credentials and the global config (oauthAccount) belong to different accounts, please run the switch again'
        let REWRITTEN = 'global config oauthAccount was not the active account, rewritten'

        //onRename, 於原子寫入之就位(改名至目標)前後執行; before拋錯即該次就位失敗
        let onRename = (before, after = () => {}) => {
            let real = stub(fs, 'renameSync', (a, b) => {
                before(path.resolve(b))
                real(a, b)
                after(path.resolve(b))
            })
        }

        //failWrites, 使指定檔案之寫入(就位)一律失敗(EPERM屬占用類, 原子寫入會重試約2.75秒才放棄, 故此類案較慢)
        let failWrites = (...fps) => {
            let set = fps.map((fp) => path.resolve(fp))
            onRename((b) => {
                if (set.includes(b)) {
                    throw sysErr('EPERM')
                }
            })
        }

        //takeOver, 他方接手鎖: 移除後重建(時間與持有者所設不同)
        let takeOver = (dir) => {
            fs.rmdirSync(dir)
            fs.mkdirSync(dir)
            let t = new Date(Date.now() + 2000)
            fs.utimesSync(dir, t, t)
        }

        //halfDone, 造出「憑證已換為B、全域設定仍為A」: 寫入全域設定失敗, 且還原憑證亦失敗(第2次寫入憑證檔起)
        let halfDone = async (o) => {
            let n = 0
            onRename((b) => {
                if (b === path.resolve(gcPath(o)) || (b === path.resolve(credPath(o)) && ++n > 1)) {
                    throw sysErr('EPERM')
                }
            })
            let err = await switchClaude('b@x.com', o).then(() => null, (e) => e)
            restore()
            return err
        }

        it('the backup can not be written: refused before the live files are touched, and a retry after removing the cause switches normally', async function() {
            let o = setup('h1')
            fs.writeFileSync(path.join(o.slotsRoot, '_backup'), 'not a folder')
            let before = liveFiles(o)
            await assert.rejects(switchClaude('b@x.com', o), /^Error: can not write claude\.json\./)
            assert.strict.deepEqual(liveFiles(o), before)
            assert.strict.equal(await getActiveClaude(o), 'a@x.com')
            assert.strict.deepEqual(logLines(o).slice(-2).map((x) => x.replace(/失敗.*$/, '失敗')), ['步驟2 備份全域設定並產生新內容: 失敗', '切換結束: 失敗'])
            fs.unlinkSync(path.join(o.slotsRoot, '_backup'))
            let r = await switchClaude('b@x.com', o)
            assert.strict.deepEqual(r, { from: 'a@x.com', to: 'b@x.com', already: false, changed: false, warnings: [] })
            assert.strict.equal(await getActiveClaude(o), 'b@x.com')
        })

        it('a global config whose root is not an object (null included): switching, capturing, listing, rotating and asking for the active account refuse with a fixed message, nothing is written', async function() {
            for (let text of ['[1,2]', '12345', '"SENTINEL"', 'null', 'true']) {
                let o = setup(`h2-${text.replace(/\W/g, '')}`)
                fs.writeFileSync(gcPath(o), text)
                let files = () => [...liveFiles(o), ...['a@x.com', 'b@x.com'].map((n) => read(path.join(o.slotsRoot, n, '.credentials.json'))), fs.existsSync(path.join(o.slotsRoot, '_backup')), fs.existsSync(path.join(o.slotsRoot, '_active.json'))]
                let before = files()
                let funGetQuota = () => assert.fail('no quota query')
                for (let fn of [() => switchClaude('b@x.com', o), () => captureClaude(o), () => listClaude(o), () => rotateClaude({ ...o, funGetQuota }), () => getActiveClaude(o)]) {
                    await assert.rejects(fn(), (err) => err.message === 'invalid global config: must be a JSON object', `${text} ${fn}`)
                }
                assert.strict.deepEqual(files(), before, text)
            }
        })

        it('the global config can not be written: the live credentials are put back as they were, the original error is thrown and the log says so', async function() {
            let o = setup('h3')
            let before = liveFiles(o)
            failWrites(gcPath(o))
            await assert.rejects(switchClaude('b@x.com', o), (err) => err.message === 'can not write .claude.json: operation failed (code EPERM)' && err.code === 'EPERM')
            restore()
            assert.strict.deepEqual(liveFiles(o), before, '兩份檔皆同切換前之原文')
            assert.strict.equal(await getActiveClaude(o), 'a@x.com')
            assert.strict.deepEqual(logLines(o).slice(-4), ['步驟3 寫入目標憑證: 成功', '步驟4 寫入全域設定之oauthAccount: 失敗 (Error EPERM)', '還原使用中憑證: 成功(已還原為切換前之內容)', '切換結束: 失敗'])
            //排除原因後可直接再切換, 切離之帳號不被當成外部切換
            let r = await switchClaude('b@x.com', o)
            assert.strict.deepEqual([r.already, r.warnings], [false, []])
            assert.strict.deepEqual((await listClaude(o)).map((x) => [x.email, x.active, x.stale === true]), [['a@x.com', false, false], ['b@x.com', true, false]])
        })

        it('no credentials before the switch: putting back means removing the file just written; a file without a login is put back as it was', async function() {
            let o = setup('h4')
            fs.unlinkSync(credPath(o))
            let before = liveFiles(o)
            failWrites(gcPath(o))
            await assert.rejects(switchClaude('b@x.com', o), { code: 'EPERM' })
            restore()
            assert.strict.deepEqual(liveFiles(o), before)
            assert.strict.equal(fs.existsSync(credPath(o)), false)

            //已登出而憑證檔仍有其他內容者
            let text = '{ "mcpOAuth": { "srv": { "k": 1 } } }\n'
            fs.writeFileSync(credPath(o), text)
            failWrites(gcPath(o))
            await assert.rejects(switchClaude('b@x.com', o), { code: 'EPERM' })
            restore()
            assert.strict.equal(read(credPath(o)), text)
        })

        it('putting back fails too: code SWITCH_INCOMPLETE with a fixed message and the original error as cause, also when the file just written can not be removed', async function() {
            let o = setup('h5')
            let err = await halfDone(o)
            assert.strict.deepEqual([err.code, err.message, err.cause.code, err.cause.message], ['SWITCH_INCOMPLETE', INCOMPLETE, 'EPERM', 'can not write .claude.json: operation failed (code EPERM)'])
            assert.strict.equal(liveRt(o), 'fake-rt-B0')
            assert.strict.equal(readJ(gcPath(o)).oauthAccount.emailAddress, 'a@x.com')
            assert.strict.deepEqual(logLines(o).slice(-3), ['步驟4 寫入全域設定之oauthAccount: 失敗 (Error EPERM)', '還原使用中憑證: 失敗 (Error EPERM); 使用中憑證與全域設定不一致, 須再執行一次切換', '切換結束: 失敗'])

            let o2 = setup('h5b')
            fs.unlinkSync(credPath(o2))
            failWrites(gcPath(o2))
            let real = stub(fs, 'unlinkSync', (fp) => {
                if (path.resolve(fp) === path.resolve(credPath(o2))) {
                    throw sysErr('EACCES')
                }
                return real(fp)
            })
            await assert.rejects(switchClaude('b@x.com', o2), (e) => e.code === 'SWITCH_INCOMPLETE' && e.message === INCOMPLETE)
            restore()
            assert.strict.equal(logLines(o2).at(-2), '還原使用中憑證: 失敗 (Error EACCES); 使用中憑證與全域設定不一致, 須再執行一次切換')
        })

        it('switching again after an incomplete switch repairs the global config: only oauthAccount is replaced, with a backup and a warning, and the previous slot stays usable', async function() {
            let o = setup('h6')
            await halfDone(o)
            assert.strict.equal(await getActiveClaude(o), '', '修復前認不出使用中帳號')
            let gc = read(gcPath(o))
            let backups = () => fs.readdirSync(path.join(o.slotsRoot, '_backup')).length
            let n = backups()
            let r = await switchClaude('b@x.com', o)
            assert.strict.deepEqual(r, { from: 'b@x.com', to: 'b@x.com', already: true, changed: false, warnings: [REWRITTEN] })
            assert.strict.equal(read(gcPath(o)), JSON.stringify({ ...JSON.parse(gc), oauthAccount: mkOa('uB', 'b@x.com') }, null, 2) + '\n')
            assert.strict.equal(backups(), n + 1)
            assert.strict.equal(await getActiveClaude(o), 'b@x.com')
            assert.strict.deepEqual(logLines(o).slice(-3), ['補寫全域設定之oauthAccount: 成功', `警告: ${REWRITTEN}`, '切換結束: 未切換(目前已是 b@x.com, 其最新憑證已同步至槽位)'])
            //a之最新憑證已於失敗之那一次寫回槽位: 不得標記可能過期, 可切回
            assert.strict.equal(slotRt(o, 'a@x.com'), 'fake-rt-A1')
            assert.strict.deepEqual((await listClaude(o)).map((x) => [x.email, x.active, x.switchable, x.stale === true]), [['a@x.com', false, true, false], ['b@x.com', true, false, false]])
            //已修復者再切換一次即無警告、不再改寫
            let text = read(gcPath(o))
            assert.strict.deepEqual((await switchClaude('b@x.com', o)).warnings, [])
            assert.strict.equal(read(gcPath(o)), text)
            assert.strict.equal((await switchClaude('a@x.com', o)).to, 'a@x.com')
            assert.strict.equal(liveRt(o), 'fake-rt-A1')
        })

        it('the same repair when the credentials carry no accountUuid: they are recognized by their text and not saved into the slot of the previous account', async function() {
            let o = setup('h7')
            let noUuid = (fp) => {
                let c = readJ(fp)
                delete c.claudeAiOauth.accountUuid
                fs.writeFileSync(fp, JSON.stringify(c))
            }
            for (let fp of [credPath(o), path.join(o.slotsRoot, 'a@x.com', '.credentials.json'), path.join(o.slotsRoot, 'b@x.com', '.credentials.json')]) {
                noUuid(fp)
            }
            assert.strict.equal((await halfDone(o)).code, 'SWITCH_INCOMPLETE')
            let r = await switchClaude('b@x.com', o)
            assert.strict.deepEqual([r.from, r.already, r.warnings], ['b@x.com', true, [REWRITTEN]])
            assert.strict.deepEqual([slotRt(o, 'a@x.com'), slotRt(o, 'b@x.com')], ['fake-rt-A1', 'fake-rt-B0'])
            assert.strict.equal(readJ(path.join(o.slotsRoot, 'b@x.com', '.claude.json')).oauthAccount.emailAddress, 'b@x.com')
            assert.strict.equal(readJ(gcPath(o)).oauthAccount.emailAddress, 'b@x.com')
        })

        it('the active account is the target but its profile is missing or belongs to another: written; without a global config only a warning', async function() {
            let o = setup('h8', { liveUuid: 'uB', liveTag: 'B1', liveOa: false })
            let r1 = await switchClaude('b@x.com', o)
            assert.strict.deepEqual([r1.already, r1.warnings], [true, [REWRITTEN]])
            assert.strict.equal(readJ(gcPath(o)).oauthAccount.emailAddress, 'b@x.com')
            assert.strict.equal(slotRt(o, 'b@x.com'), 'fake-rt-B1')

            fs.unlinkSync(gcPath(o))
            let r2 = await switchClaude('b@x.com', o)
            assert.strict.deepEqual([r2.already, r2.warnings], [true, ['global config not found, oauthAccount not written']])
            assert.strict.equal(fs.existsSync(gcPath(o)), false)
        })

        it('a repair whose write fails is an error, not a success; the state is unchanged and can be repaired later', async function() {
            let o = setup('h9')
            await halfDone(o)
            let before = liveFiles(o)
            failWrites(gcPath(o))
            await assert.rejects(switchClaude('b@x.com', o), { message: 'can not write .claude.json: operation failed (code EPERM)' })
            restore()
            assert.strict.deepEqual(liveFiles(o), before)
            assert.strict.equal(logLines(o).at(-2), '核對全域設定之oauthAccount: 失敗 (Error EPERM)')
            assert.strict.deepEqual((await switchClaude('b@x.com', o)).warnings, [REWRITTEN])
        })

        it('a repair when the previous account was not saved since it became active (not an unfinished switch of this package): its slot is marked stale', async function() {
            let o = setup('h10')
            await switchClaude('a@x.com', o) //紀錄: a
            let meta = path.join(o.slotsRoot, 'a@x.com', 'meta.json')
            let at = Object.values(readJ(path.join(o.slotsRoot, '_active.json')))[0].at
            let run = async (m) => {
                let recs = readJ(path.join(o.slotsRoot, '_active.json'))
                let k = Object.keys(recs)[0]
                fs.writeFileSync(path.join(o.slotsRoot, '_active.json'), JSON.stringify({ [k]: { email: 'a@x.com', accountUuid: 'uA', at } }))
                fs.writeFileSync(meta, JSON.stringify({ email: 'a@x.com', ...m }))
                fs.writeFileSync(credPath(o), mkCred('uB', 'B1'))
                fs.writeFileSync(gcPath(o), JSON.stringify({ oauthAccount: mkOa('uA', 'a@x.com') }))
                let r = await switchClaude('b@x.com', o)
                return [r.warnings.length, readJ(meta).stale === true]
            }
            let t = (ms) => new Date(Date.parse(at) + ms).toISOString()
            assert.strict.deepEqual(await run({ source: 'switch-out', savedAt: t(-1) }), [2, true], '紀錄之前寫回者: 標記')
            assert.strict.deepEqual(await run({ source: 'switch-out', savedAt: t(0) }), [1, false], '紀錄當下寫回者: 不標記')
            assert.strict.deepEqual(await run({ source: 'capture', savedAt: t(1000) }), [2, true], '非本套件切換所寫回者: 標記')
        })

        it('a lock taken over before a step: that step and the later ones write nothing, the message is fixed and the lock of the other holder stays', async function() {
            let p = (o) => getClaudePaths(o)
            let MSG = 'lock lost: .claude.json.lock'
            //步驟1之前(偵測寫下使用中帳號紀錄之後)
            let o1 = setup('k1')
            let before = liveFiles(o1)
            onRename(() => {}, (b) => b.endsWith('_active.json') && takeOver(p(o1).configLock.dir))
            await assert.rejects(switchClaude('b@x.com', o1), (err) => err.message === MSG && err.code === 'LOCK_LOST')
            restore()
            assert.strict.deepEqual(liveFiles(o1), before)
            assert.strict.equal(slotRt(o1, 'a@x.com'), 'fake-rt-A0', '未寫回槽位')
            assert.strict.equal(logLines(o1).at(-2), `步驟1 寫回使用中帳號至槽位: 失敗 (Error) ${MSG}`)
            assert.ok(fs.existsSync(p(o1).configLock.dir))
            assert.ok(!fs.existsSync(p(o1).credLocks[0].dir))

            //步驟1之前, 使用中帳號不在槽位者(自動收錄)
            let o1b = setup('k1b', { liveUuid: 'uC', liveEmail: 'c@x.com', liveTag: 'C1' })
            onRename(() => {}, (b) => b.endsWith('_active.json') && takeOver(p(o1b).credLocks[0].dir))
            await assert.rejects(switchClaude('b@x.com', o1b), { message: 'lock lost: .oauth_refresh.lock' })
            restore()
            assert.strict.equal(fs.existsSync(path.join(o1b.slotsRoot, 'c@x.com')), false)

            //步驟3之前(備份之後)
            let o3 = setup('k3')
            before = liveFiles(o3)
            onRename(() => {}, (b) => b.endsWith('.bak') && takeOver(p(o3).configLock.dir))
            await assert.rejects(switchClaude('b@x.com', o3), { message: MSG, code: 'LOCK_LOST' })
            restore()
            assert.strict.deepEqual(liveFiles(o3), before)
            assert.strict.equal(logLines(o3).at(-2), `步驟3 寫入目標憑證: 失敗 (Error) ${MSG}`)

            //補寫之前(備份之後)
            let o4 = setup('k4')
            await halfDone(o4)
            before = liveFiles(o4)
            onRename(() => {}, (b) => b.endsWith('.bak') && takeOver(p(o4).configLock.dir))
            await assert.rejects(switchClaude('b@x.com', o4), { message: MSG, code: 'LOCK_LOST' })
            restore()
            assert.strict.deepEqual(liveFiles(o4), before)
        })

        it('a lock taken over between the two live files: the global config is not written; the credentials are put back while their own locks are still held, otherwise SWITCH_INCOMPLETE', async function() {
            let o = setup('k5')
            let before = liveFiles(o)
            let cp = path.resolve(credPath(o))
            let once = (fn) => {
                let done = false
                return (b) => {
                    if (b === cp && !done) {
                        done = true
                        fn()
                    }
                }
            }
            onRename(() => {}, once(() => takeOver(getClaudePaths(o).configLock.dir)))
            await assert.rejects(switchClaude('b@x.com', o), { message: 'lock lost: .claude.json.lock', code: 'LOCK_LOST' })
            restore()
            assert.strict.deepEqual(liveFiles(o), before)
            assert.strict.equal(logLines(o).at(-2), '還原使用中憑證: 成功(已還原為切換前之內容)')
            fs.rmSync(getClaudePaths(o).configLock.dir, { recursive: true, force: true })

            //憑證鎖已失去: 憑證檔可能已由他方改寫, 不得寫回舊原文
            onRename(() => {}, once(() => {
                takeOver(getClaudePaths(o).credLocks[1].dir)
                fs.writeFileSync(cp, mkCred('uB', 'B-refreshed-by-other'))
            }))
            await assert.rejects(switchClaude('b@x.com', o), (err) => err.code === 'SWITCH_INCOMPLETE' && err.cause.code === 'LOCK_LOST')
            restore()
            assert.strict.equal(liveRt(o), 'fake-rt-B-refreshed-by-other')
            assert.strict.equal(read(gcPath(o)), before[1])
        })

        let lockDirs = (o) => {
            let p = getClaudePaths(o)
            return [...p.credLocks, p.configLock].map((l) => l.dir)
        }

        it('updating the time of a lock fails once: the switch still finishes and leaves no lock', async function() {
            let o = setup('k6')
            let failed = []
            let real = stub(fs, 'utimesSync', (fp, ...a) => {
                if (lockDirs(o).includes(fp) && !failed.includes(fp)) {
                    failed.push(fp)
                    throw sysErr('EPERM')
                }
                return real(fp, ...a)
            })
            let r = await switchClaude('b@x.com', o)
            restore()
            assert.strict.deepEqual(failed, lockDirs(o), '四個鎖各失敗一次')
            assert.strict.deepEqual(r, { from: 'a@x.com', to: 'b@x.com', already: false, changed: false, warnings: [] })
            assert.strict.deepEqual([...lockDirs(o), path.join(o.slotsRoot, '_active.lock')].filter((d) => fs.existsSync(d)), [])
        })

        it('a check or a removal that fails once while the locks are released is tried again: no lock is left and there is no warning', async function() {
            let o = setup('k8')
            let all = [...lockDirs(o), path.join(o.slotsRoot, '_active.lock')]
            let releasing = false
            let failed = { rmSync: [], statSync: [] }
            for (let method of ['rmSync', 'statSync']) {
                let real = stub(fs, method, (fp, ...a) => {
                    releasing = releasing || (method === 'rmSync' && fp === lockDirs(o).at(-1)) //設定鎖最後取得, 最先釋放
                    if (all.includes(fp) && !failed[method].includes(fp) && (method === 'rmSync' || releasing)) {
                        failed[method].push(fp)
                        throw sysErr('EPERM')
                    }
                    return real(fp, ...a)
                })
            }
            let r = await switchClaude('b@x.com', o)
            restore()
            assert.strict.deepEqual(failed.rmSync.toSorted(), all.toSorted(), '各鎖刪除皆失敗過一次')
            assert.strict.deepEqual(failed.statSync.toSorted(), lockDirs(o).toSorted(), '釋放時查詢皆失敗過一次')
            assert.strict.deepEqual(r.warnings, [])
            assert.strict.deepEqual(all.filter((d) => fs.existsSync(d)), [])
        })

        it('a lock that can not be removed is named in the warnings and in the log of every caller; the switch itself is done', async function() {
            let o = setup('k9')
            let first = lockDirs(o)[0]
            let name = path.basename(first)
            let kept = [first]
            let real = stub(fs, 'rmSync', (fp, ...a) => {
                if (kept.includes(fp)) {
                    throw sysErr('EPERM')
                }
                return real(fp, ...a)
            })
            let note = (n) => `lock not released: ${n} (others wait until it is stale)`
            let clear = () => {
                for (let d of kept) {
                    fs.rmdirSync(d)
                }
            }
            onRename(() => {}, (b) => {
                if (b === path.resolve(gcPath(o))) {
                    kept.push(path.join(o.slotsRoot, '_active.lock')) //記下使用中帳號之鎖
                }
            })
            let r = await switchClaude('b@x.com', o)
            assert.strict.deepEqual([r.to, r.warnings], ['b@x.com', [note('_active.lock'), note(name)]])
            assert.strict.deepEqual(logLines(o).filter((s) => s.startsWith('警告: ')), [`警告: ${note('_active.lock')}`, `警告: ${note(name)}`])
            assert.strict.deepEqual(kept.map((d) => fs.existsSync(d)), [true, true])
            clear()

            //外部切換之偵測(以收錄觸發)
            fs.writeFileSync(credPath(o), mkCred('uA', 'A8'))
            fs.writeFileSync(gcPath(o), JSON.stringify({ oauthAccount: mkOa('uA', 'a@x.com') }))
            let c = await captureClaude(o)
            assert.strict.deepEqual(c.warnings.filter((w) => w.startsWith('lock ')), [note('_active.lock'), note(name)])
            clear()

            //輪換
            kept.splice(0, 2, path.join(o.slotsRoot, '_rotate.lock'))
            fs.rmSync(path.join(o.slotsRoot, 'b@x.com', 'meta.json'))
            let q = await rotateClaude({ ...o, funGetQuota: async (email) => ({ ok: true, email, windows: [{ key: 'weekly_all', usedPercent: 1, scope: '' }] }) })
            assert.strict.deepEqual([q.action, q.warnings], ['keep', [note('_rotate.lock')]])
            restore()
            clear()
        })

        it('updating the time of a lock keeps failing: LOCK_LOST only once its stale time has passed since the last update that worked; nothing is written then and no lock is left', async function() {
            let o = setup('k7')
            let before = liveFiles(o)
            let cfgLock = getClaudePaths(o).configLock.dir
            let late = 0
            let realNow = stub(Date, 'now', () => realNow() + late)
            let real = stub(fs, 'utimesSync', (fp, ...a) => {
                if (fp === cfgLock) {
                    throw sysErr('EPERM')
                }
                return real(fp, ...a)
            })
            onRename(() => {}, (b) => {
                if (b.endsWith('.bak')) {
                    late = 10001 //備份之後、步驟3之前
                }
            })
            await assert.rejects(switchClaude('b@x.com', o), { message: 'lock lost: .claude.json.lock', code: 'LOCK_LOST' })
            restore()
            assert.strict.deepEqual(liveFiles(o), before)
            assert.strict.deepEqual(logLines(o).slice(-4).map((x) => x.replace(/失敗.*$/, '失敗')), ['步驟1 寫回使用中帳號至槽位: 成功(a@x.com)', '步驟2 備份全域設定並產生新內容: 成功', '步驟3 寫入目標憑證: 失敗', '切換結束: 失敗'])
            assert.strict.deepEqual(lockDirs(o).filter((d) => fs.existsSync(d)), [])
        })

        //failReads, 全域設定寫妥之後, 讀取which之前times次失敗
        let failReads = (o, which, times) => {
            let on = false
            let n = 0
            onRename(() => {}, (b) => {
                on = on || b === path.resolve(gcPath(o))
            })
            let real = stub(fs, 'readFileSync', (fp, ...a) => {
                if (on && typeof fp === 'string' && path.resolve(fp) === path.resolve(which) && ++n <= times) {
                    throw sysErr('EBUSY')
                }
                return real(fp, ...a)
            })
        }

        it('the files can not be read back after both were written: a fixed message with code SWITCH_UNVERIFIED; the record already names the target, so the previous slot is not marked stale and stays usable', async function() {
            for (let [name, fpOf] of [['v1', credPath], ['v2', gcPath]]) {
                let o = setup(name)
                failReads(o, fpOf(o), Infinity)
                let err = await switchClaude('b@x.com', o).then(() => null, (e) => e)
                restore()
                assert.strict.deepEqual([err?.code, err?.message, err?.cause?.message], ['SWITCH_UNVERIFIED', 'switched, but the live files could not be read back to verify; run claudeList to check the active account', `can not read ${path.basename(fpOf(o))} (code EBUSY)`])
                assert.strict.deepEqual(logLines(o).slice(-3), ['步驟5 回讀核對: 失敗 (Error)', '使用中憑證與全域設定皆已寫為目標帳號, 只是未能回讀核對', '切換結束: 失敗'])
                assert.strict.deepEqual([liveRt(o), readJ(gcPath(o)).oauthAccount.emailAddress], ['fake-rt-B0', 'b@x.com'])
                assert.strict.deepEqual(Object.values(readJ(path.join(o.slotsRoot, '_active.json'))).map((x) => x.email), ['b@x.com'])
                assert.strict.deepEqual(fs.readdirSync(o.slotsRoot).filter((n) => n.startsWith('_switching')), [])
                assert.strict.deepEqual(await switchClaude('b@x.com', o), { from: 'b@x.com', to: 'b@x.com', already: true, changed: false, warnings: [] })
                assert.strict.deepEqual((await listClaude(o)).map((x) => [x.email, x.active, x.switchable, x.stale === true]), [['a@x.com', false, true, false], ['b@x.com', true, false, false]])
                assert.strict.equal((await switchClaude('a@x.com', o)).to, 'a@x.com')
            }
        })

        it('reading back is held for a moment: read again and the switch succeeds without a warning', async function() {
            let o = setup('v3')
            failReads(o, credPath(o), 3)
            assert.strict.deepEqual(await switchClaude('b@x.com', o), { from: 'a@x.com', to: 'b@x.com', already: false, changed: false, warnings: [] })
        })

        it('reading back gives other credentials: refused as before; the record already names the target', async function() {
            let o = setup('v4')
            onRename(() => {}, (b) => {
                if (b === path.resolve(gcPath(o))) {
                    fs.writeFileSync(credPath(o), mkCred('uC', 'C9'))
                }
            })
            await assert.rejects(switchClaude('b@x.com', o), { message: 'verify failed: live credentials are not the target account after writing' })
            restore()
            assert.strict.deepEqual(Object.values(readJ(path.join(o.slotsRoot, '_active.json'))).map((x) => x.email), ['b@x.com'])
        })

    })

})
