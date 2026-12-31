import { testHome } from './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import assert from 'assert'
import EventEmitter from 'events'
import childProcess from 'child_process'
import { syncBuiltinESMExports } from 'module'
import * as accounts from '../src/claudeAccounts.mjs'
import { resolveClaudeExe } from '../src/claudePaths.mjs'
import { createFixture, cred, profile } from './tools/claudeFixture.mjs'
import { createStubs, sysErr } from './tools/faultFixture.mjs'


//登入(loginClaude): 登入子行程之環境變數不得帶入既有憑證, 名稱於Windows不分大小寫
//全程以假spawn代替登入行程(不起真實之claude), 家目錄為假家目錄

let fx = null
let stubs = null

describe('unit-loginClaude', function() {
    this.timeout(60000)

    beforeEach(function() {
        fx = createFixture('login')
        stubs = createStubs()
    })

    afterEach(function() {
        stubs.restore()
        syncBuiltinESMExports()
        fx.cleanup()
    })

    it('getLoginEnv: 憑證類變數於Windows不分大小寫清除, 他平台只清除完全相同之名稱; CLAUDE_CONFIG_DIR一律為暫存資料夾; 傳入之物件不變', function() {
        let env = {
            ANTHROPIC_API_KEY: 'k1',
            Anthropic_Api_Key: 'k2',
            anthropic_auth_token: 'k3',
            ANTHROPIC_AUTH_TOKEN: 'k4',
            Claude_Code_OAuth_Token: 'k5',
            CLAUDE_CODE_OAUTH_TOKEN: 'k6',
            claude_config_dir: 'old1',
            CLAUDE_CONFIG_DIR: 'old2',
            ANTHROPIC_API_KEY_X: 'keep1',
            Path: 'keep2',
        }
        let copy = { ...env }
        assert.deepStrictEqual(accounts.getLoginEnv(env, 'S', 'win32'), { ANTHROPIC_API_KEY_X: 'keep1', Path: 'keep2', CLAUDE_CONFIG_DIR: 'S' })
        assert.deepStrictEqual(accounts.getLoginEnv(env, 'S', 'linux'), {
            Anthropic_Api_Key: 'k2', anthropic_auth_token: 'k3', Claude_Code_OAuth_Token: 'k5', claude_config_dir: 'old1', ANTHROPIC_API_KEY_X: 'keep1', Path: 'keep2', CLAUDE_CONFIG_DIR: 'S',
        })
        assert.deepStrictEqual(env, copy)
    })

    it('loginClaude: 起登入子行程時之環境變數已清除既有憑證(含大小寫不同之寫法); 登入完成後存成槽位並刪除暫存資料夾', async function() {
        let spawns = []
        stubs.stub(childProcess, 'spawn', (exe, args, opt) => {
            spawns.push({ exe, args, env: opt.env })
            let dir = opt.env.CLAUDE_CONFIG_DIR
            fs.writeFileSync(path.join(dir, '.credentials.json'), cred('n'))
            fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ oauthAccount: profile('n') }))
            let cp = new EventEmitter()
            setImmediate(() => cp.emit('exit', 0))
            return cp
        })
        syncBuiltinESMExports()
        let key = process.platform === 'win32' ? 'Anthropic_Api_Key' : 'ANTHROPIC_API_KEY'
        let orig = process.env[key]
        process.env[key] = 'SENTINEL'
        try {
            let r = await accounts.loginClaude({ slotsRoot: fx.opt.slotsRoot, claudeExe: 'fake-claude-not-existing', email: 'n@x.com' })
            assert.strictEqual(r.email, 'n@x.com')
            assert.deepStrictEqual(r.warnings, [])
        }
        finally {
            if (orig === undefined) {
                delete process.env[key]
            }
            else {
                process.env[key] = orig
            }
        }
        assert.strictEqual(spawns.length, 1)
        assert.deepStrictEqual([spawns[0].exe, spawns[0].args], ['fake-claude-not-existing', ['auth', 'login', '--claudeai', '--email', 'n@x.com']])
        assert.deepStrictEqual(Object.keys(spawns[0].env).filter((k) => /^(anthropic_|claude_code_oauth)/i.test(k)), [])
        assert.strictEqual(path.dirname(spawns[0].env.CLAUDE_CONFIG_DIR), path.resolve(fx.opt.slotsRoot))
        assert.deepStrictEqual(fs.readdirSync(fx.opt.slotsRoot), ['n@x.com'])
    })

    it('loginClaude: 登入後暫存資料夾內之憑證或帳號資訊內容為null、非物件或缺欄位者, 以固定訊息拒絕並帶staging, 不寫槽位; 槽位原已毀損者登入完成即重建', async function() {
        let files = {}
        stubs.stub(childProcess, 'spawn', (exe, args, opt) => {
            for (let [name, text] of Object.entries(files)) {
                fs.writeFileSync(path.join(opt.env.CLAUDE_CONFIG_DIR, name), text)
            }
            let cp = new EventEmitter()
            setImmediate(() => cp.emit('exit', 0))
            return cp
        })
        syncBuiltinESMExports()
        let good = { '.credentials.json': cred('n'), '.claude.json': JSON.stringify({ oauthAccount: profile('n') }) }
        let login = () => accounts.loginClaude({ slotsRoot: fx.opt.slotsRoot, claudeExe: 'fake-claude-not-existing' })
        let slot = path.join(fx.opt.slotsRoot, 'n@x.com')
        for (let [name, message] of [
            ['.credentials.json', 'login finished but no valid credentials found in staging folder'],
            ['.claude.json', 'login finished but account profile (oauthAccount) not found in staging folder'],
        ]) {
            for (let text of ['null', '[]', '"SENTINEL"', '{}', ...(name === '.claude.json' ? ['{"oauthAccount":{}}', '{"oauthAccount":{"emailAddress":5}}', '{"oauthAccount":{"emailAddress":" "}}', '{"oauthAccount":{"emailAddress":"n"}}'] : [])]) {
                files = { ...good, [name]: text }
                await assert.rejects(login(), (err) => err.name === 'Error' && err.message === message && path.dirname(err.staging) === path.resolve(fx.opt.slotsRoot), `${name} ${text}`)
                assert.strictEqual(fs.existsSync(slot), false)
            }
        }
        files = good
        fs.mkdirSync(slot, { recursive: true })
        for (let name of ['.credentials.json', '.claude.json', 'meta.json']) {
            fs.writeFileSync(path.join(slot, name), 'null')
        }
        await login()
        assert.deepStrictEqual((await accounts.listClaude(fx.opt)).map((r) => [r.email, r.switchable, r.unreadable, r.source]), [['n@x.com', true, undefined, 'login']])
    })

    it('loginClaude: email其後已改之帳號(accountUuid不變)重新登入者, 存回其原有之槽位, 不另建, 不寫入夾名恰為新email而屬另一帳號之槽位; 沒有槽位之帳號以其email新建', async function() {
        let oauthAccount = null
        stubs.stub(childProcess, 'spawn', (exe, args, opt) => {
            fs.writeFileSync(path.join(opt.env.CLAUDE_CONFIG_DIR, '.credentials.json'), cred('n9', { accountUuid: undefined }))
            fs.writeFileSync(path.join(opt.env.CLAUDE_CONFIG_DIR, '.claude.json'), JSON.stringify({ oauthAccount }))
            let cp = new EventEmitter()
            setImmediate(() => cp.emit('exit', 0))
            return cp
        })
        syncBuiltinESMExports()
        let fp = (n, name) => path.join(fx.opt.slotsRoot, `${n}@x.com`, name)
        for (let n of ['a', 'b']) {
            fs.mkdirSync(path.dirname(fp(n, 'x')), { recursive: true })
            fs.writeFileSync(fp(n, '.credentials.json'), cred(n, { accountUuid: undefined }))
            fs.writeFileSync(fp(n, '.claude.json'), JSON.stringify({ oauthAccount: profile(n) }))
        }
        let before = fs.readFileSync(fp('b', '.credentials.json'), 'utf8')
        for (let [oauth, n, slots] of [
            [{ emailAddress: 'b@x.com', accountUuid: 'uuid-a' }, 'a', ['a@x.com', 'b@x.com']],
            [{ emailAddress: 'd@x.com', accountUuid: 'uuid-d' }, 'd', ['a@x.com', 'b@x.com', 'd@x.com']],
        ]) {
            oauthAccount = oauth
            let r = await accounts.loginClaude({ slotsRoot: fx.opt.slotsRoot, claudeExe: 'fake-claude-not-existing' })
            assert.deepStrictEqual([r.email, r.slotDir, r.warnings], [`${n}@x.com`, path.dirname(fp(n, 'x')), []])
            assert.deepStrictEqual([JSON.parse(fs.readFileSync(fp(n, '.credentials.json'), 'utf8')).claudeAiOauth.refreshToken, JSON.parse(fs.readFileSync(fp(n, '.claude.json'), 'utf8')).oauthAccount], ['fake-rt-n9', oauth])
            assert.deepStrictEqual([fs.readdirSync(fx.opt.slotsRoot).sort(), fs.readFileSync(fp('b', '.credentials.json'), 'utf8')], [slots, before])
        }
    })

    //fakeLogin, 登入子行程之替身: files為其寫入暫存資料夾之各檔; code為離開碼, 'error'為以error事件回報起不來, 'throw'為spawn同步拋錯; onLogin於寫檔之後執行
    let fakeLogin = ({ files = {}, code = 0, onLogin = () => {} } = {}) => {
        stubs.stub(childProcess, 'spawn', (exe, args, opt) => {
            for (let [name, text] of Object.entries(files)) {
                fs.writeFileSync(path.join(opt.env.CLAUDE_CONFIG_DIR, name), text)
            }
            onLogin(opt.env.CLAUDE_CONFIG_DIR)
            if (code === 'throw') {
                throw sysErr('EACCES')
            }
            let cp = new EventEmitter()
            setImmediate(() => (code === 'error' ? cp.emit('error', sysErr('ENOENT')) : cp.emit('exit', code)))
            return cp
        })
        syncBuiltinESMExports()
    }
    let loginFiles = (n, o = {}) => ({ '.credentials.json': cred(n), '.claude.json': JSON.stringify({ oauthAccount: { ...profile(n), ...o } }) })
    let login = (o = {}) => accounts.loginClaude({ ...fx.opt, claudeExe: 'fake-claude-not-existing', ...o })
    let errOf = async (pm) => pm.then(() => null, (err) => err)
    let stagings = () => fs.readdirSync(fx.opt.slotsRoot).filter((n) => n.startsWith('_login-'))
    let backups = () => {
        let dir = path.join(fx.opt.slotsRoot, '_backup')
        return fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.startsWith('replaced-credentials.json.')).map((n) => fs.readFileSync(path.join(dir, n), 'utf8')) : []
    }

    for (let [name, code, message] of [
        ['以非零結束', 3, 'claude auth login exited with code 3'],
        ['起不來(error事件)', 'error', 'can not start claude (code ENOENT)'],
        ['起不來(同步拋錯)', 'throw', 'can not start claude (code EACCES)'],
    ]) {
        it(`loginClaude: 登入子行程${name}: 暫存資料夾內沒有憑證檔者刪除該夾, 錯誤不帶staging; 已有憑證檔者保留並以staging回報`, async function() {
            fakeLogin({ code, files: { '.claude.json': '{}' } })
            let err = await errOf(login())
            assert.strict.deepEqual([err?.message, 'staging' in err, stagings()], [message, false, []])
            stubs.restore()

            fakeLogin({ code, files: loginFiles('n') })
            err = await errOf(login())
            assert.strict.deepEqual([err?.message, stagings()], [message, [path.basename(err.staging)]])
            assert.strict.equal(path.dirname(err.staging), path.resolve(fx.opt.slotsRoot))
            assert.ok(fs.readFileSync(path.join(err.staging, '.credentials.json'), 'utf8') === cred('n'))
        })
    }

    it('loginClaude: 登入子行程失敗而暫存資料夾刪不掉者, 以staging回報其位置', async function() {
        let holder = null
        let onLogin = (dir) => {
            holder = path.join(dir, 'held')
            stubs.stub(fs, 'rmSync', () => {
                throw sysErr('EPERM')
            })
            fs.mkdirSync(holder)
        }
        fakeLogin({ code: 1, onLogin })
        let err = await errOf(login())
        stubs.restore()
        assert.strict.deepEqual([err?.message, err.staging], ['claude auth login exited with code 1', path.dirname(holder)])
        assert.strict.equal(fs.existsSync(holder), true)
    })

    it('loginClaude: 登入完成而暫存資料夾內之檔讀不出者, 錯誤帶staging, 訊息不含內容', async function() {
        for (let name of ['.credentials.json', '.claude.json']) {
            fakeLogin({ files: { ...loginFiles('n'), [name]: '{"SENTINEL' } })
            let err = await errOf(login())
            stubs.restore()
            assert.strict.deepEqual([err?.message, fs.existsSync(path.join(err.staging, name))], [`can not parse ${name}`, true])
            fs.rmSync(err.staging, { recursive: true })
        }
    })

    it('loginClaude: 登入期間使用中之帳號被改動之警告, 以opt所指之設定資料夾為準; 其他位置之變動不警告', async function() {
        let changed = 'the live account files changed during login'
        fx.putLive('a')
        fakeLogin({ files: loginFiles('n'), onLogin: () => fx.putLive('a9') })
        let r = await login()
        stubs.restore()
        assert.strict.deepEqual([r.warnings.length, r.warnings[0]?.startsWith(changed)], [1, true])

        //預設位置(假家目錄)之檔於登入期間才出現
        let dirs = [path.join(testHome, '.claude'), path.join(testHome, '.claude.json')]
        let onLogin = () => {
            fs.mkdirSync(dirs[0], { recursive: true })
            fs.writeFileSync(path.join(dirs[0], '.credentials.json'), cred('z'))
            fs.writeFileSync(dirs[1], JSON.stringify({ oauthAccount: profile('z') }))
        }
        try {
            fakeLogin({ files: loginFiles('n'), onLogin })
            assert.strict.deepEqual((await login()).warnings, [])
        }
        finally {
            dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true }))
        }
    })

    it('loginClaude: 所存回之槽位原有者不是該帳號之憑證(屬另一帳號、毀損、帳號資訊不可用), 重寫之前先備份原文並警告; 同一帳號重新登入、原無憑證、已被清空者不備份', async function() {
        let dir = path.join(fx.opt.slotsRoot, 'n@x.com')
        let put = (credText, profileText) => {
            fs.rmSync(fx.opt.slotsRoot, { recursive: true, force: true })
            fs.mkdirSync(dir, { recursive: true })
            for (let [name, text] of [['.credentials.json', credText], ['.claude.json', profileText]]) {
                if (text !== null) {
                    fs.writeFileSync(path.join(dir, name), text)
                }
            }
        }
        let prof = (n) => JSON.stringify({ oauthAccount: profile(n) })
        let note = 'the slot of n@x.com held credentials that can not be told to be of this account, a copy of them was kept in the _backup folder of the slots root (replaced-credentials.json.<time>.bak)'
        let run = async (credText, profileText) => {
            put(credText, profileText)
            fakeLogin({ files: loginFiles('n') })
            let r = await login()
            stubs.restore()
            assert.strict.equal(r.email, 'n@x.com')
            assert.ok(fs.readFileSync(path.join(dir, '.credentials.json'), 'utf8') === cred('n'))
            return { warnings: r.warnings, backups: backups() }
        }
        for (let [name, credText, profileText] of [
            ['憑證屬另一帳號', cred('b'), prof('n')],
            ['憑證與帳號資訊皆屬另一帳號', cred('b'), JSON.stringify({ oauthAccount: { ...profile('b'), emailAddress: 'n@x.com' } })],
            ['憑證毀損', '{"claudeAiOauth":', prof('n')],
            ['憑證為null', 'null', prof('n')],
            ['帳號資訊毀損', cred('n8'), 'null'],
            ['沒有帳號資訊', cred('n8'), null],
        ]) {
            let r = await run(credText, profileText)
            assert.strict.deepEqual([r.warnings, r.backups.length, r.backups[0] === credText], [[note], 1, true], name)
        }
        let same = (n) => cred(n, { accountUuid: 'uuid-n' })
        for (let [name, credText, profileText] of [
            ['同一帳號先前之登入', same('n8'), prof('n')],
            ['沒有憑證檔', null, prof('n')],
            ['已被清空而沒有權杖', JSON.stringify({ claudeAiOauth: { accessToken: '', refreshToken: '', expiresAt: 0 } }), prof('n')],
            ['沒有登入之欄位', '{}', prof('n')],
        ]) {
            assert.strict.deepEqual(await run(credText, profileText), { warnings: [], backups: [] }, name)
        }
    })

    it('loginClaude: 覆寫前之備份寫不進去者不重寫槽位, 該次登入留在暫存資料夾', async function() {
        fx.putSlot('n')
        let fp = path.join(fx.opt.slotsRoot, 'n@x.com', '.credentials.json')
        fs.writeFileSync(fp, cred('b'))
        fs.writeFileSync(path.join(fx.opt.slotsRoot, '_backup'), 'not a folder')
        fakeLogin({ files: loginFiles('n') })
        let err = await errOf(login())
        assert.ok(err !== null && fs.readFileSync(fp, 'utf8') === cred('b'))
        assert.ok(fs.readFileSync(path.join(err.staging, '.credentials.json'), 'utf8') === cred('n'))
    })

    it('loginClaude: 憑證檔帶檔首BOM者照原文存入槽位', async function() {
        let text = `\u{FEFF}${cred('n')}`
        fakeLogin({ files: { ...loginFiles('n'), '.credentials.json': text } })
        let r = await login()
        assert.strict.deepEqual([r.email, r.warnings], ['n@x.com', []])
        assert.ok(fs.readFileSync(path.join(r.slotDir, '.credentials.json'), 'utf8') === text)
        assert.strict.deepEqual((await accounts.listClaude(fx.opt)).map((x) => [x.email, x.switchable]), [['n@x.com', true]])
    })

    it('loginClaude: 帳號之email不能當帳號名稱者, 以說明此事之固定訊息拒絕並帶staging, 不寫槽位', async function() {
        for (let v of ['nul.a@x.com', 'a\u{200B}@x.com', 'a@x.com.']) {
            fakeLogin({ files: loginFiles('n', { emailAddress: v }) })
            let err = await errOf(login())
            stubs.restore()
            assert.strict.deepEqual([err?.message, fs.readdirSync(fx.opt.slotsRoot)], ['login finished but the email of this account can not be used as an account name', [path.basename(err.staging)]])
            fs.rmSync(err.staging, { recursive: true })
        }
    })

    it('loginClaude: 使用中之全域設定不是一般物件者, 於建立暫存資料夾與起登入行程之前即以固定訊息拒絕', async function() {
        let spawns = 0
        stubs.stub(childProcess, 'spawn', () => {
            spawns++
            let cp = new EventEmitter()
            setImmediate(() => cp.emit('exit', 1))
            return cp
        })
        syncBuiltinESMExports()
        let fp = path.join(testHome, '.claude.json')
        try {
            for (let text of ['null', '[]', '"SENTINEL"']) {
                fs.writeFileSync(fp, text)
                await assert.rejects(accounts.loginClaude({ slotsRoot: fx.opt.slotsRoot, claudeExe: 'fake-claude-not-existing' }), { message: 'invalid global config: must be a JSON object' }, text)
            }
        }
        finally {
            fs.rmSync(fp, { force: true })
        }
        assert.deepStrictEqual([spawns, fs.existsSync(fx.opt.slotsRoot)], [0, false])
    })

    it('resolveClaudeExe: 未給者取擴充資料夾內版本最新而執行檔存在者, 皆無則為指令名claude; 給了而無效即拒且不回顯該值', function() {
        assert.strictEqual(resolveClaudeExe(), 'claude')
        let ext = path.join(testHome, '.vscode', 'extensions')
        let bin = process.platform === 'win32' ? 'claude.exe' : 'claude'
        let exeOf = (v) => path.join(ext, `anthropic.claude-code-${v}-x64`, 'resources', 'native-binary', bin)
        try {
            for (let v of ['2.1.9', '2.1.10', '2.0.99']) {
                fs.mkdirSync(path.dirname(exeOf(v)), { recursive: true })
                fs.writeFileSync(exeOf(v), '')
            }
            fs.mkdirSync(path.dirname(exeOf('3.0.0')), { recursive: true }) //較新而無執行檔者不採用
            assert.strictEqual(resolveClaudeExe(), exeOf('2.1.10'))
            assert.strictEqual(resolveClaudeExe({ claudeExe: 'D:/x/claude.exe' }), 'D:/x/claude.exe')
            for (let v of ['', 5, 'a\u{0}SENTINEL']) {
                assert.throws(() => resolveClaudeExe({ claudeExe: v }), (err) => /claudeExe/.test(err.message) && !/SENTINEL/.test(err.message))
            }
        }
        finally {
            fs.rmSync(path.join(testHome, '.vscode'), { recursive: true, force: true })
        }
    })
})
