import './tools/testHome.mjs'
import fs from 'fs'
import os from 'os'
import path from 'path'
import assert from 'assert'
import WManageAi from '../src/WManageAi.mjs'


let { switchClaude, listClaude, captureClaude, getActiveClaude, getClaudePaths } = WManageAi


//全程用假憑證與暫存資料夾(明給configDir、slotsRoot; 全域設定預設為<configDir>/.claude.json), 不碰真實之~/.claude

let root = ''

let mkCred = (uuid, tag, rtExpDays = 30) => JSON.stringify({ claudeAiOauth: { accessToken: `fake-at-${tag}`, refreshToken: `fake-rt-${tag}`, expiresAt: Date.now() + 3600000, refreshTokenExpiresAt: Date.now() + rtExpDays * 86400000, scopes: ['a'], subscriptionType: 'max', accountUuid: uuid, organizationUuid: `org-${uuid}` } })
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
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'wma-switch-'))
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

})
