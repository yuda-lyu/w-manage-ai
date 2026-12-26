import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import assert from 'assert/strict'
import WManageAi from '../src/WManageAi.mjs'
import { getClaudePaths } from '../src/claudePaths.mjs'
import { isUnsure } from '../src/claudeLiveOwner.mjs'
import { SLOTS_LOCK, writeRenewing } from '../src/claudeSlotsLock.mjs'
import { acquireDirLock } from '../src/dirLock.mjs'
import { keepWith, NOT_OWNER } from '../src/claudeKeep.mjs'
import { runRotateCli } from '../src/cliRotate.mjs'
import { createFixture, cred, profile, win, recorder } from './tools/claudeFixture.mjs'
import { sysErr, createStubs } from './tools/faultFixture.mjs'


//使用中之權杖屬於哪個帳號之查證(R19): 切換、輪換與收錄寫入槽位之前, 本機檔案佐證不了者先問一次; 維持者之案在unit-claudeKeep, 四條路徑須一致者(標記可能過期、內容全空之槽位)在此
//全程用假憑證與暫存資料夾; 詢問以替身回答(fx.asker, 次數與參數見fx.asks). 憑證皆不帶accountUuid, 以標籤辨識(refreshToken為fake-rt-<標籤>)


let { switchClaude, captureClaude, rotateClaude, getActiveClaude, listClaude } = WManageAi

let DAY = 86400000
let noUuid = { accountUuid: undefined }
let fx = null
let p = null
let { stub, restore } = createStubs()

let read = (fp) => fs.readFileSync(fp, 'utf8')
let readJ = (fp) => JSON.parse(read(fp))
let slotFp = (n, file = '.credentials.json') => path.join(p.slotsRoot, `${n}@x.com`, file)
let tagOf = (text) => JSON.parse(text).claudeAiOauth.refreshToken.replace('fake-rt-', '')
let putGc = (n) => fs.writeFileSync(p.globalConfigPath, JSON.stringify({ k: 1, oauthAccount: profile(n) }, null, 2))

//relogin, 使用中之憑證為n之另一次登入(登入期限與各槽位皆不同), 全域設定仍記a: 登入時兩份檔各自寫入, 後者未寫妥
let relogin = (n, o = {}) => {
    fs.writeFileSync(p.credPath, cred(`${n}-new`, { ...noUuid, refreshTokenExpiresAt: Date.now() + 25 * DAY, ...o }))
    putGc('a')
}

//state, 各檔之現況: 使用中憑證之標籤、全域設定之帳號、各槽位之憑證標籤與帳號
let state = () => {
    let slots = fs.readdirSync(p.slotsRoot).filter((n) => n.endsWith('@x.com')).sort().map((d) => `${tagOf(read(path.join(p.slotsRoot, d, '.credentials.json')))}/${readJ(path.join(p.slotsRoot, d, '.claude.json')).oauthAccount.emailAddress[0]}`)
    return `${tagOf(read(p.credPath))} ${readJ(p.globalConfigPath).oauthAccount.emailAddress[0]} | ${slots.join(' ')}`
}
let backups = () => {
    let d = path.join(p.slotsRoot, '_backup')
    return fs.existsSync(d) ? fs.readdirSync(d).filter((n) => !n.startsWith('claude.json.')).sort().map((n) => `${n.split('.json.')[0]}:${tagOf(read(path.join(d, n)))}`) : []
}
let logLines = () => (fs.existsSync(path.join(p.slotsRoot, '_switch.log')) ? read(path.join(p.slotsRoot, '_switch.log')).split('\n').filter((x) => x !== '').map((x) => x.replace(/^.*?\[pid \d+\] /, '')) : [])

//reset, 起始狀態: a、b、c三個槽位, 無紀錄、標記、備份與日誌, 不計先前之詢問
let reset = () => {
    fs.rmSync(p.slotsRoot, { recursive: true, force: true })
    for (let n of ['a', 'b', 'c']) {
        fx.putSlot(n, noUuid)
    }
    fx.asks.length = 0
    fx.calls.length = 0
}

//cut, 造出未完成之切換(標記之目標為b, 使用中憑證已為b, 全域設定仍為a)
let cut = async () => {
    fs.copyFileSync(slotFp('a'), p.credPath)
    putGc('a')
    let n = 0
    let real = stub(fs, 'renameSync', (a, b) => {
        if (path.resolve(b) === path.resolve(p.globalConfigPath) || (path.resolve(b) === path.resolve(p.credPath) && ++n > 1)) {
            throw sysErr('ENOSPC')
        }
        return real(a, b)
    })
    await assert.rejects(switchClaude('b@x.com', fx.opt), { code: 'SWITCH_INCOMPLETE' })
    restore()
}

//markedOf, 標記可能過期之槽位
let markedOf = () => fs.readdirSync(p.slotsRoot).filter((n) => n.endsWith('@x.com')).sort().filter((d) => fs.existsSync(path.join(p.slotsRoot, d, 'meta.json')) && read(path.join(p.slotsRoot, d, 'meta.json')).includes('"stale": true')).map((d) => d[0]).join('')

//verify, 槽位n於使用中帳號(全域設定所記者)之紀錄之後, 由維持登入核對為最新者
let verify = async (n) => {
    await listClaude(fx.opt) //先有紀錄
    fs.writeFileSync(slotFp(n, 'meta.json'), JSON.stringify({ email: `${n}@x.com`, source: 'keep', savedAt: new Date().toISOString() }))
}

//settle, 使用中之兩份檔已靜止, 維持登入才存回
let settle = () => {
    for (let fp of [p.credPath, p.globalConfigPath]) {
        fs.utimesSync(fp, new Date(Date.now() - 120000), new Date(Date.now() - 120000))
    }
}

let keep = (funGetQuota) => {
    settle()
    return keepWith({ p, getExe: () => process.execPath, funGetQuota, yieldMs: 0, exec: { listProcess: async () => [] } })
}

let who = (n) => `the live credentials belong to ${n}@x.com while the global config names a@x.com`
let KEPT = 'the credentials in the slot of the account in the global config were left as they are'
let LEFT = (n) => `account switched outside this package (was ${n}@x.com); the slot of ${n}@x.com may be stale: sign it in again (claudeLogin)`
//BAK, 使用中之憑證已備份之說明; SAVED, 已存回所屬帳號之槽位之說明
let BAK = (name, why) => `they were kept in the _backup folder of the slots root (${name}.json.<time>.bak), because ${why}`
let SAVED = 'they were saved to the slot of that account'
//UNKNOWN, 認不出使用中之憑證屬於誰而拒絕: 先備份, 訊息寫明備份與處置(四條路徑一字不差)
let UNKNOWN = (which = '') => `can not identify the live account${which}; a copy of its credentials was kept in the _backup folder of the slots root (kept-live-credentials.json.<time>.bak). First sign in to that account with claudeLogin, so that its slot holds a login of its own, and only then sign in with Claude Code again`
//REFUSED, 收錄之拒絕: 使用中之登入已先存回其所屬帳號之槽位, 沒有槽位者已備份
let REFUSED = (n, head) => ({
    code: 'OWNER_MISMATCH',
    message: `${head}, so they were not saved as a@x.com; ${n === 'd'
        ? `${BAK('kept-live-credentials', 'that account has no slot')}; run claudeLogin to add d@x.com, or run claudeSwitch to the account you want to use (it keeps a copy of the login in use first)`
        : `${SAVED}; run claudeSwitch to ${n}@x.com to keep using it, or to another account you want to use`}`,
})
let MISMATCH = (n) => ({ ...REFUSED(n, who(n)), warnings: [LEFT('a')] })
let unknown = (why) => `could not confirm which account the live credentials belong to (${why}), so they were taken as a@x.com, the account in the global config`
let TAIL = 'If they turn out to belong to another account, sign in to both accounts again with claudeLogin'


describe('unit-claudeLiveOwner', function() {
    this.timeout(60000)

    beforeEach(function() {
        fx = createFixture('liveowner')
        p = getClaudePaths(fx.opt)
        fs.mkdirSync(fx.opt.configDir, { recursive: true })
        reset()
        relogin('a')
    })

    afterEach(function() {
        restore()
        fx.cleanup()
    })


    describe('何時須問', function() {

        it('不問: 帳號識別相符, 與槽位所存者逐字相同, 或與該槽位之登入期限完全相同而沒有其他槽位相差在60秒以內; 登入期限不同(只差1毫秒亦然)、沒有槽位、槽位之憑證無效、另一槽位亦在60秒以內者須問', function() {
            let t = 1800000000000
            let slot = (n, at, o = {}) => {
                let json = { claudeAiOauth: { accessToken: 'x', refreshToken: n, refreshTokenExpiresAt: at, ...o } }
                return { slotDir: `C:/none/${n}@x.com`, email: `${n}@x.com`, cred: json, credText: JSON.stringify(json), oauthAccount: { emailAddress: `${n}@x.com`, ...(o.uuidOf ? { accountUuid: o.uuidOf } : {}) }, info: { valid: o.accessToken !== '', accountUuid: '', refreshTokenExpiresAt: at } }
            }
            let ask = (live, own, others = [], gcUuid = undefined) => isUnsure({
                live: { cred: { text: JSON.stringify(live.cred), json: live.cred }, oauthAccount: { emailAddress: 'a@x.com', accountUuid: gcUuid } },
                owner: { email: 'a@x.com', slot: own },
                slots: [...(own === null ? [] : [own]), ...others],
            })
            let live = slot('n', t)
            let named = slot('n', t, { accountUuid: 'u1' })
            assert.deepEqual([
                ask(named, slot('a', t + 9 * DAY), [], 'u1'), //識別即全域設定所記者
                ask(named, slot('a', t + 9 * DAY, { uuidOf: 'u1' })), //識別即槽位所記者
                ask(live, live, [slot('b', t)]), //逐字相同
                ask(live, slot('a', t)), ask(live, slot('a', t), [slot('b', t + 60001)]), //同一次登入
            ], [false, false, false, false, false])
            assert.deepEqual([
                ask(named, slot('a', t + 9 * DAY), [], 'u2'), //識別不相符
                ask(live, slot('a', t + 1)),
                ask(live, slot('a', t + 60001)),
                ask(live, slot('a', null)),
                ask(live, null),
                ask(live, slot('a', t), [slot('b', t - 60000)]),
            ], [true, true, true, true, true, true])
        })

        it('不須問者切換、輪換、收錄皆不連網(詢問0次): 帶accountUuid、與槽位逐字相同、同一次登入之換發、沒有使用中之憑證', async function() {
            let lives = {
                'uuid': () => fs.writeFileSync(p.credPath, cred('a-new', { accountUuid: 'uuid-a', refreshTokenExpiresAt: Date.now() + 25 * DAY })),
                'same text': () => fs.copyFileSync(slotFp('a'), p.credPath),
                'same login': () => fs.writeFileSync(p.credPath, cred('a-rotated', noUuid)),
            }
            let used = fx.quota({ a: [win(100)], b: [win(1)], c: [win(1)] })
            let funGetQuota = (email, o) => (email === '' ? fx.asker('b')(email, o) : used(email, o))
            for (let [label, put] of Object.entries(lives)) {
                let acts = [() => switchClaude('b@x.com', { ...fx.opt, funGetQuota }), () => rotateClaude({ ...fx.opt, funGetQuota }), () => captureClaude({ ...fx.opt, funGetQuota })]
                for (let act of acts) {
                    reset()
                    putGc('a')
                    put()
                    let live = read(p.credPath)
                    let r = await act()
                    assert.deepEqual([fx.asks.length, read(slotFp('a')) === live, r.warnings, backups().filter((s) => !s.startsWith('replaced-'))], [0, true, [], label === 'uuid' && act !== acts[2] ? ['kept-credentials:a'] : []], label) //槽位原有者為另一次登入者先備份
                }
            }
            reset()
            fs.rmSync(p.credPath)
            assert.equal((await switchClaude('b@x.com', { ...fx.opt, funGetQuota })).to, 'b@x.com')
            assert.equal(fx.asks.length, 0)
        })

        it('切換於問之前即可判定必拒絕或不切換者不問: 目標不可用、使用中帳號不符預期、前一次切換未完成而為輪換、標記毀損', async function() {
            let o = { ...fx.opt, funGetQuota: fx.asker('a') }
            await assert.rejects(switchClaude('z@x.com', o), /not found in slots/)
            assert.equal((await switchClaude('b@x.com', { ...o, expectFrom: 'c@x.com' })).changed, true)
            await cut()
            relogin('b')
            await assert.rejects(switchClaude('c@x.com', { ...o, expectFrom: 'a@x.com' }), { code: 'SWITCH_PENDING' })
            let marker = path.join(p.slotsRoot, fs.readdirSync(p.slotsRoot).find((n) => n.startsWith('_switching-')))
            fs.writeFileSync(marker, 'x')
            await assert.rejects(switchClaude('c@x.com', o), { code: 'SWITCH_MARKER_UNREADABLE' })
            assert.equal(fx.asks.length, 0)
        })

        it('問時不持有槽位鎖與Claude Code之鎖; 以(\'\', { useProfile: true })問, 時限10秒, 設定資料夾由opt指定者一併帶入; 給了而不是函數者拒絕', async function() {
            let locks = () => [path.join(p.slotsRoot, '_slots.lock'), ...p.credLocks.map((l) => l.dir), p.configLock.dir].filter((d) => fs.existsSync(d))
            for (let act of [(o) => switchClaude('b@x.com', o), captureClaude]) {
                reset()
                relogin('a')
                let held = null
                let funGetQuota = fx.asker(() => {
                    held = locks()
                    return 'a'
                })
                assert.deepEqual((await act({ ...fx.opt, funGetQuota })).warnings, [])
                assert.deepEqual([held, fx.asks], [[], [['', { useProfile: true, timeoutMs: 10000, configDir: p.configDir }]]])
                let before = state()
                await assert.rejects(act({ ...fx.opt, funGetQuota: 'x' }), /invalid opt\.funGetQuota/)
                assert.equal(state(), before)
            }
        })
    })


    describe('切換', function() {

        it('即全域設定所記者: 寫回該槽位(原有者為另一次登入, 先備份), 不警告; 日誌記查詢之結果', async function() {
            let r = await switchClaude('c@x.com', { ...fx.opt, funGetQuota: fx.asker('a') })
            assert.deepEqual([r, state(), backups(), fx.asks.length], [{ from: 'a@x.com', to: 'c@x.com', already: false, changed: false, warnings: [] }, 'c c | a-new/a b/b c/c', ['kept-credentials:a'], 1])
            assert.deepEqual([logLines()[1], logLines().includes('步驟1 寫回使用中帳號至槽位: 成功(a@x.com)')], ['查詢使用中之憑證屬於哪個帳號: a@x.com', true])
        })

        it('屬另一帳號而有其槽位: 寫回實際所屬之槽位(帳號資訊沿用該槽位自己的; 被取代之另一次登入先備份), 全域設定所記帳號之槽位憑證不動而標記可能過期; 繼續切換, 警告指名兩個帳號, from為實際所屬者', async function() {
            relogin('b')
            fs.writeFileSync(slotFp('b', '.claude.json'), JSON.stringify({ oauthAccount: { ...profile('b'), organizationName: 'kept' } }))
            let r = await switchClaude('c@x.com', { ...fx.opt, funGetQuota: fx.asker('b') })
            assert.deepEqual([r, state(), backups(), markedOf()], [{ from: 'b@x.com', to: 'c@x.com', already: false, changed: false, warnings: [LEFT('a'), `${who('b')}; they were saved to the slot of that account; ${KEPT}`] }, 'c c | a/a b-new/b c/c', ['kept-credentials:b'], 'a'])
            assert.deepEqual(readJ(slotFp('b', '.claude.json')).oauthAccount, { ...profile('b'), organizationName: 'kept' })
            assert.ok(['步驟1 寫回使用中帳號至槽位: 成功(b@x.com)', ...r.warnings.map((w) => `警告: ${w}`)].every((x) => logLines().includes(x)), logLines().join('\n'))
        })

        it('屬另一帳號而其槽位所存為同一次登入: 使用中者較新即存回(原有者已作廢, 不備份), 槽位已較新者不以作廢之權杖覆寫並寫明; 目標即該帳號者註明槽位未同步', async function() {
            let at = Date.now() + 25 * DAY
            let put = (min) => {
                reset()
                fx.putSlot('b', { ...noUuid, refreshTokenExpiresAt: at, expiresAt: Date.now() + min * 60000 })
                relogin('b', { refreshTokenExpiresAt: at, expiresAt: Date.now() + 60 * 60000 })
            }
            put(30)
            let r = await switchClaude('c@x.com', { ...fx.opt, funGetQuota: fx.asker('b') })
            assert.deepEqual([r.warnings[1], state(), backups()], [`${who('b')}; they were saved to the slot of that account; ${KEPT}`, 'c c | a/a b-new/b c/c', []])
            put(90)
            let r2 = await switchClaude('c@x.com', { ...fx.opt, funGetQuota: fx.asker('b') })
            assert.deepEqual([r2.warnings[1], state(), backups()], [`${who('b')}; they were not saved, because the slot of that account already holds newer credentials of the same login; ${KEPT}`, 'c c | a/a b/b c/c', []])
            assert.ok(logLines().includes('步驟1 寫回使用中帳號至槽位: 略過(b@x.com之槽位已有同一次登入之較新憑證)'), logLines().join('\n'))
            put(90)
            let r3 = await switchClaude('b@x.com', { ...fx.opt, funGetQuota: fx.asker('b') })
            assert.deepEqual([r3.already, r3.slotKept, r3.warnings.at(-1), state()], [true, true, 'the slot of b@x.com already holds newer credentials of the login in use, so the slot was left as it is; to use them, switch to another account and back', 'b-new b | a/a b/b c/c'])
        })

        it('屬另一帳號而目標即全域設定所記者: 其槽位近期由維持登入核對為最新者, 兩份登入皆保留而真的換過去(不是「目前已是該帳號」); 否則該帳號已於本套件以外被切離, 標記可能過期並拒絕(拒絕之前使用中之登入已存回所屬帳號, 錯誤帶出其警告), 重新登入後即可', async function() {
            relogin('b')
            await verify('a')
            let r = await switchClaude('a@x.com', { ...fx.opt, funGetQuota: fx.asker('b') })
            assert.deepEqual([r.from, r.to, r.already, r.warnings.length, state(), markedOf()], ['b@x.com', 'a@x.com', false, 1, 'a a | a/a b-new/b c/c', ''])

            reset()
            relogin('b')
            await assert.rejects(switchClaude('a@x.com', { ...fx.opt, funGetQuota: fx.asker('b') }), { code: 'SLOT_STALE', message: 'target slot may be stale (that account was switched away outside this package, its saved token may no longer work): sign it in again with claudeLogin', warnings: [LEFT('a'), `${who('b')}; ${SAVED}; ${KEPT}`] })
            assert.deepEqual([state(), backups(), markedOf()], ['b-new a | a/a b-new/b c/c', ['kept-credentials:b'], 'a'])
            fx.putSlot('a', { ...noUuid, refreshToken: 'fake-rt-a2', refreshTokenExpiresAt: Date.now() + 29 * DAY }) //以claudeLogin重新登入
            fs.writeFileSync(slotFp('a', 'meta.json'), JSON.stringify({ email: 'a@x.com', source: 'login', savedAt: new Date(Date.now() + 1000).toISOString() }))
            let r2 = await switchClaude('a@x.com', { ...fx.opt, funGetQuota: fx.asker('b') })
            assert.deepEqual([r2.to, r2.warnings.length, state()], ['a@x.com', 1, 'a2 a | a2/a b-new/b c/c'])
        })

        it('屬另一帳號而其槽位為較新之登入: 不覆寫, 照常切換並寫明; 讀不到該槽位者備份使用中之登入並以指名之訊息拒絕, 使用中之檔與各槽位之憑證不動', async function() {
            relogin('b')
            fx.putSlot('b', { ...noUuid, refreshToken: 'fake-rt-b-newer', refreshTokenExpiresAt: Date.now() + 27 * DAY })
            let r = await switchClaude('c@x.com', { ...fx.opt, funGetQuota: fx.asker('b') })
            assert.deepEqual([r.from, r.warnings, state()], ['b@x.com', [LEFT('a'), `${who('b')}; ${BAK('credentials', 'the slot of that account holds a newer login')}; ${KEPT}`], 'c c | a/a b-newer/b c/c'])
            assert.deepEqual(backups(), ['credentials:b-new']) //其後使用中之檔即被覆寫

            reset()
            relogin('b')
            let before = state()
            fs.writeFileSync(slotFp('b', 'meta.json'), 'x')
            await assert.rejects(switchClaude('c@x.com', { ...fx.opt, funGetQuota: fx.asker('b') }), {
                message: 'the slot of the account in use can not be read (slot b@x.com: can not parse meta.json): a copy of its credentials was kept in the _backup folder of the slots root (credentials.json.<time>.bak); sign in to b@x.com again with claudeLogin, then switch again',
                warnings: ['slot b@x.com skipped: meta.json can not be read', LEFT('a'), `${who('b')}; ${BAK('credentials', 'the slot of that account can not be read (meta.json)')}; ${KEPT}`],
            })
            assert.deepEqual([state(), backups()], [before, ['credentials:b-new']])
            assert.ok(logLines().includes('步驟1 寫回使用中帳號至槽位: 略過(b@x.com之槽位讀不到, 已備份使用中之憑證)'), logLines().join('\n'))
        })

        it('屬另一帳號而沒有其槽位: 使用中之憑證備份至_backup, 不代建槽位, 其餘槽位不動; 照常切換, 警告請以claudeLogin登入', async function() {
            relogin('d')
            let r = await switchClaude('c@x.com', { ...fx.opt, funGetQuota: fx.asker('d') })
            assert.deepEqual([r.from, r.to, r.warnings, state(), backups()], ['d@x.com', 'c@x.com', [LEFT('a'), `${who('d')}; they were kept in the _backup folder of the slots root (credentials.json.<time>.bak), because that account has no slot: sign in to it with claudeLogin to use it again; ${KEPT}`], 'c c | a/a b/b c/c', ['credentials:d-new']])
            assert.deepEqual(logLines().filter((x) => x.startsWith('步驟1 ')), ['步驟1 寫回使用中帳號至槽位: 略過(d@x.com沒有槽位, 已備份使用中之憑證)']) //只此一行, 不另記成功
        })

        it('目標即實際所屬者: 照「目前已是該帳號」處理, 最新憑證存入其槽位, 並修正全域設定之帳號資訊(只替換oauthAccount)', async function() {
            relogin('b')
            let r = await switchClaude('b@x.com', { ...fx.opt, funGetQuota: fx.asker('b') })
            assert.deepEqual([r.from, r.to, r.already, state(), readJ(p.globalConfigPath).k], ['b@x.com', 'b@x.com', true, 'b-new b | a/a b-new/b c/c', 1])
            assert.ok(r.warnings.includes('global config oauthAccount was not the active account, rewritten'), r.warnings.join('\n'))
            assert.equal(await getActiveClaude(fx.opt), 'b@x.com')
        })

        it('問不到而由使用者切換: 照全域設定所記寫回, 覆寫前先備份該槽位原有之憑證, 並警告帶原因; 備份寫不進去即拒絕而各檔不動', async function() {
            relogin('b')
            let r = await switchClaude('c@x.com', { ...fx.opt, funGetQuota: fx.asker('') })
            assert.deepEqual([r.from, r.warnings, state(), backups()], ['a@x.com', [`${unknown('network')}; the credentials its slot had were kept in the _backup folder of the slots root (unconfirmed-credentials.json.<time>.bak). ${TAIL}`], 'c c | b-new/a b/b c/c', ['unconfirmed-credentials:a']])
            assert.equal(logLines()[1], '查詢使用中之憑證屬於哪個帳號: 問不到(network)')

            reset()
            relogin('b')
            let before = state()
            let real = stub(fs, 'renameSync', (a, b) => {
                if (path.basename(b).startsWith('unconfirmed-credentials.json')) {
                    throw sysErr('ENOSPC')
                }
                return real(a, b)
            })
            await assert.rejects(switchClaude('c@x.com', { ...fx.opt, funGetQuota: fx.asker('') }), { code: 'ENOSPC' })
            restore()
            assert.equal(state(), before)
        })

        it('問不到而該槽位為較新之登入(不寫回)者: 改備份使用中之憑證; 該帳號尚無槽位者自動存入並警告', async function() {
            fx.putSlot('a', { ...noUuid, refreshToken: 'fake-rt-a-newer', refreshTokenExpiresAt: Date.now() + 27 * DAY })
            let r = await switchClaude('c@x.com', { ...fx.opt, funGetQuota: fx.asker('') })
            assert.deepEqual([r.warnings, state(), backups()], [[`${unknown('network')}, and were not saved because its slot holds a newer login; they were kept in the _backup folder of the slots root (credentials.json.<time>.bak). ${TAIL}`], 'c c | a-newer/a b/b c/c', ['credentials:a-new']])

            reset()
            fs.rmSync(path.dirname(slotFp('a')), { recursive: true })
            relogin('a')
            let r2 = await switchClaude('c@x.com', { ...fx.opt, funGetQuota: fx.asker('') })
            assert.deepEqual([r2.warnings, state(), backups()], [[`${unknown('network')}. ${TAIL}`, 'live account was not in slots, saved it automatically'], 'c c | a-new/a b/b c/c', []])
        })

        it('問不到而給了expectFrom(自動輪換): 以OWNER_UNCONFIRMED拒絕, 不切換, 各檔不動亦不備份; 日誌寫明原因', async function() {
            relogin('b')
            let before = state()
            await assert.rejects(switchClaude('c@x.com', { ...fx.opt, expectFrom: 'a@x.com', funGetQuota: fx.asker('') }), { code: 'OWNER_UNCONFIRMED', message: 'could not confirm which account the live credentials belong to (network), nothing was switched' })
            assert.deepEqual([state(), backups(), logLines().at(-1)], [before, [], '切換結束: 未切換(未能查證使用中之憑證屬於哪個帳號(network))'])
        })

        it('問得之帳號雖有同email之槽位, 而該槽位屬accountUuid不同之帳號: 不寫入該槽位, 視同沒有槽位而備份', async function() {
            relogin('b', { accountUuid: 'uuid-b2' })
            fs.writeFileSync(p.globalConfigPath, JSON.stringify({ k: 1, oauthAccount: { emailAddress: 'a@x.com' } }, null, 2)) //全域設定沒有識別, 故不能逕判為兩份檔不屬同一帳號
            let r = await switchClaude('c@x.com', { ...fx.opt, funGetQuota: fx.asker('b') })
            assert.deepEqual([r.from, state(), backups(), fx.asks.length], ['b@x.com', 'c c | a/a b/b c/c', ['credentials:b-new'], 1])
        })

        it('目標即問得之帳號, 而其槽位屬同email、accountUuid不同之帳號且標記可能過期: 不算同一帳號, 照樣以SLOT_STALE拒絕; 使用中之憑證已備份, 各檔不動', async function() {
            relogin('b', { accountUuid: 'uuid-b2' })
            fs.writeFileSync(p.globalConfigPath, JSON.stringify({ k: 1, oauthAccount: { emailAddress: 'a@x.com' } }, null, 2))
            fs.writeFileSync(slotFp('b', 'meta.json'), JSON.stringify({ email: 'b@x.com', stale: true, staleAt: new Date().toISOString() }))
            let before = state()
            await assert.rejects(switchClaude('b@x.com', { ...fx.opt, funGetQuota: fx.asker('b') }), { code: 'SLOT_STALE', warnings: [`${who('b')}; ${BAK('credentials', 'that account has no slot')}: sign in to it with claudeLogin to use it again; ${KEPT}`] })
            assert.deepEqual([state(), backups(), readJ(slotFp('b', 'meta.json')).stale], [before, ['credentials:b-new'], true])
        })

        it('登入期限與該槽位相同而另一槽位亦在寬容內: 離線分不出, 須問; 依答案寫回', async function() {
            for (let [ans, after] of [['a', 'c c | a-new/a b/b c/c'], ['b', 'c c | a/a b-new/b c/c']]) {
                reset()
                let at = Date.now() + 25 * DAY
                fx.putSlot('a', { ...noUuid, refreshTokenExpiresAt: at })
                fx.putSlot('b', { ...noUuid, refreshTokenExpiresAt: at - 50000 })
                relogin(ans, { refreshTokenExpiresAt: at })
                await switchClaude('c@x.com', { ...fx.opt, funGetQuota: fx.asker(ans) })
                assert.deepEqual([state(), fx.asks.length], [after, 1], ans)
            }
        })

        it('另一帳號於一分鐘內登入而其槽位仍存先前之登入(登入期限與所認定之槽位只差數秒): 須問, 四種操作皆不存錯; 問不到者手動切換先備份該槽位原有者', async function() {
            let used = fx.quota({ a: [win(100)], b: [win(100)], c: [win(1)] })
            let put = () => {
                reset()
                let at = Date.now() + 25 * DAY
                fx.putSlot('a', { ...noUuid, refreshTokenExpiresAt: at })
                relogin('b', { refreshTokenExpiresAt: at + 30000, expiresAt: Date.now() + 7200000 })
            }
            for (let ans of ['b', '']) {
                let funGetQuota = (email, o) => (email === '' ? fx.asker(ans)(email, o) : used(email, o))
                put()
                let before = state()
                let r = await keep(funGetQuota)
                assert.deepEqual([r.accounts.find((x) => x.email === 'a@x.com').state, state(), fx.asks.length, backups()], ans === 'b' ? ['saved', 'b-new a | a/a b-new/b c/c', 1, ['kept-credentials:b']] : ['unconfirmed', before, 1, []], ans)

                put()
                let cap = captureClaude({ ...fx.opt, funGetQuota })
                await (ans === 'b' ? assert.rejects(cap, MISMATCH('b')) : cap)
                assert.deepEqual([state(), backups()], ans === 'b' ? ['b-new a | a/a b-new/b c/c', ['replaced-credentials:b']] : ['b-new a | b-new/a b/b c/c', ['replaced-credentials:a']], ans)

                put()
                let rot = await rotateClaude({ ...fx.opt, funGetQuota })
                assert.deepEqual([rot.action, state()], ans === 'b' ? ['switched', 'c c | a/a b-new/b c/c'] : ['owner-unconfirmed', before], ans)

                put()
                await switchClaude('c@x.com', { ...fx.opt, funGetQuota })
                assert.deepEqual([state(), backups()], ans === 'b' ? ['c c | a/a b-new/b c/c', ['kept-credentials:b']] : ['c c | b-new/a b/b c/c', ['unconfirmed-credentials:a']], ans)
            }
        })

        it('問得之後憑證又變: 前一答案作廢, 再問一次而以新答案為準; 仍變者視為問不到; 同一警告不重複', async function() {
            fs.writeFileSync(slotFp('c', 'meta.json'), 'x') //另有一則略過槽位之警告, 於每次重判皆會出現
            let skipped = 'slot c@x.com skipped: meta.json can not be read'
            let once = fx.asker((n) => {
                if (n === 1) {
                    relogin('d')
                }
                return n === 1 ? 'a' : 'd'
            })
            let r = await switchClaude('b@x.com', { ...fx.opt, funGetQuota: once })
            assert.deepEqual([r.from, fx.asks.length, backups(), r.warnings.length, r.warnings.filter((w) => w === skipped).length, tagOf(read(slotFp('a')))], ['d@x.com', 2, ['credentials:d-new'], 3, 1, 'a'])

            reset()
            relogin('a')
            let always = fx.asker((n) => {
                relogin('d', { refreshToken: `fake-rt-d${n}` })
                return 'a'
            })
            let r2 = await switchClaude('b@x.com', { ...fx.opt, funGetQuota: always })
            assert.deepEqual([r2.from, fx.asks.length, backups(), state()], ['a@x.com', 2, ['unconfirmed-credentials:a'], 'b b | d2/a b/b c/c'])
            assert.ok(r2.warnings[0].startsWith(unknown('changed')), r2.warnings[0])
        })

        it('有槽位之憑證檔讀不到: 問不到而只憑email認定者拒絕(所屬者可能正是該槽位), 登入期限相符或問得到者照常; 壞的是另兩檔者不在此限', async function() {
            let bad = (file) => {
                reset()
                fs.writeFileSync(slotFp('b', file), 'x')
            }
            let warnings = (file) => [`slot b@x.com skipped: ${file} can not be read`]
            bad('.credentials.json')
            relogin('a')
            let before = [read(p.credPath), read(slotFp('a'))]
            await assert.rejects(switchClaude('c@x.com', { ...fx.opt, funGetQuota: fx.asker('') }), { message: UNKNOWN(' while a slot can not be read (slot b@x.com: can not parse .credentials.json)') })
            assert.deepEqual([read(p.credPath), read(slotFp('a')), backups()], [...before, ['kept-live-credentials:a-new']])
            let r = await switchClaude('c@x.com', { ...fx.opt, funGetQuota: fx.asker('a') })
            assert.deepEqual([r.from, r.warnings, tagOf(read(slotFp('a')))], ['a@x.com', warnings('.credentials.json'), 'a-new'])

            bad('.credentials.json')
            fs.writeFileSync(p.credPath, cred('a-rotated', noUuid))
            putGc('a')
            let r2 = await switchClaude('c@x.com', { ...fx.opt, funGetQuota: fx.asker('') })
            assert.deepEqual([r2.warnings, tagOf(read(slotFp('a'))), fx.asks.length], [warnings('.credentials.json'), 'a-rotated', 0])

            bad('meta.json')
            relogin('a')
            let r3 = await switchClaude('c@x.com', { ...fx.opt, funGetQuota: fx.asker('') })
            assert.deepEqual([r3.warnings.length, r3.warnings[0], tagOf(read(slotFp('a')))], [2, warnings('meta.json')[0], 'a-new'])

            //壞的是另兩檔者, 其登入期限仍可比對: 與使用中者相同即須問
            bad('meta.json')
            fs.copyFileSync(slotFp('a'), slotFp('b'))
            fs.writeFileSync(p.credPath, cred('a-rotated', noUuid))
            putGc('a')
            await switchClaude('c@x.com', { ...fx.opt, funGetQuota: fx.asker('a') })
            assert.equal(fx.asks.length, 1)
        })

        it('前一次切換未完成而使用中憑證已另行登入: 依答案寫回實際所屬者並了結該次切換, 不再以猜測警告; 問不到者照舊認定、備份並警告', async function() {
            for (let [ans, from, after, warned] of [
                ['a', 'a@x.com', 'c c | x-new/a b/b c/c', []],
                ['b', 'b@x.com', 'c c | a/a x-new/b c/c', [`${who('b')}; they were saved to the slot of that account; ${KEPT}`]],
                ['', 'b@x.com', 'c c | a/a x-new/b c/c', null],
            ]) {
                reset()
                await cut()
                relogin('x')
                let r = await switchClaude('c@x.com', { ...fx.opt, funGetQuota: fx.asker(ans) })
                assert.deepEqual([r.from, state(), fs.readdirSync(p.slotsRoot).filter((n) => n.startsWith('_switching-'))], [from, after, []], ans)
                if (warned === null) {
                    assert.deepEqual([r.warnings.length, r.warnings[0].startsWith('the last switch did not finish '), backups()], [1, true, ['credentials:x-new', 'slot-credentials:b']])
                }
                else {
                    assert.deepEqual([r.warnings, backups()], [warned, [`kept-credentials:${ans}`]], ans)
                }
            }
        })
    })


    describe('收錄', function() {

        it('即全域設定所記者存入; 屬另一帳號者(不論有無其槽位)先存回其所屬帳號之槽位(沒有槽位者備份)再以OWNER_MISMATCH拒絕, 全域設定所記帳號之槽位憑證不動; 問不到者照全域設定所記存入並警告, 原有者備份', async function() {
            for (let [ans, warnings] of [['a', []], ['', [`could not confirm which account the live credentials belong to (network), so they were saved to the slot of a@x.com, the account in the global config; other credentials that slot had were kept in the _backup folder of the slots root (replaced-credentials.json.<time>.bak). ${TAIL}`]]]) {
                reset()
                relogin('a')
                let r = await captureClaude({ ...fx.opt, funGetQuota: fx.asker(ans) })
                assert.deepEqual([r.email, r.warnings, state(), backups(), fx.asks.length], ['a@x.com', warnings, 'a-new a | a-new/a b/b c/c', ['replaced-credentials:a'], 1], ans)
            }
            for (let n of ['b', 'd']) {
                reset()
                relogin(n)
                await assert.rejects(captureClaude({ ...fx.opt, funGetQuota: fx.asker(n) }), MISMATCH(n))
                assert.deepEqual([state(), backups()], n === 'b' ? ['b-new a | a/a b-new/b c/c', ['replaced-credentials:b']] : ['d-new a | a/a b/b c/c', ['kept-live-credentials:d-new']])
                //照訊息之處置(切換至要使用之帳號): 使用中之登入仍在其槽位, 沒有槽位者另備份一份
                await switchClaude('c@x.com', { ...fx.opt, funGetQuota: fx.asker(n) })
                assert.deepEqual([state(), backups()], n === 'b' ? ['c c | a/a b-new/b c/c', ['replaced-credentials:b']] : ['c c | a/a b/b c/c', ['credentials:d-new', 'kept-live-credentials:d-new']], n)
            }
        })

        it('使用中憑證與另一帳號之槽位所存者逐字相同: 不連網即以OWNER_MISMATCH拒絕, 沒有自己之槽位者亦同; 全域設定所記帳號之槽位亦存同一份者分不出, 憑證帶帳號識別而與全域設定相符者以識別為準, 皆照常收錄', async function() {
            let put = () => {
                reset()
                fs.copyFileSync(slotFp('b'), p.credPath)
                putGc('a')
            }
            put()
            let before = state()
            await assert.rejects(captureClaude({ ...fx.opt, funGetQuota: fx.asker('b') }), MISMATCH('b'))
            assert.deepEqual([fx.asks.length, state(), backups()], [0, before, []])

            put()
            fs.rmSync(path.dirname(slotFp('a')), { recursive: true })
            await assert.rejects(captureClaude({ ...fx.opt, funGetQuota: fx.asker('b') }), REFUSED('b', who('b')))
            assert.deepEqual([fx.asks.length, state()], [0, 'b a | b/b c/c'])

            put()
            fs.copyFileSync(slotFp('b'), slotFp('a'))
            let r = await captureClaude({ ...fx.opt, funGetQuota: fx.asker('b') })
            assert.deepEqual([r.email, r.warnings, fx.asks.length], ['a@x.com', [], 0])

            reset()
            relogin('a', { accountUuid: 'uuid-a' })
            fs.copyFileSync(p.credPath, slotFp('b')) //b之槽位誤存a之憑證
            let r2 = await captureClaude({ ...fx.opt, funGetQuota: fx.asker('b') })
            assert.deepEqual([r2.email, r2.warnings, fx.asks.length, state()], ['a@x.com', [], 0, 'a-new a | a-new/a a-new/b c/c'])
        })

        it('等候槽位鎖期間使用中之登入被清空或登出: 鎖內重查而拒絕, 槽位不動', async function() {
            for (let gone of [() => fs.writeFileSync(p.credPath, '{"claudeAiOauth":{}}'), () => fs.rmSync(p.credPath)]) {
                reset()
                relogin('a')
                let lock = await acquireDirLock(path.join(p.slotsRoot, SLOTS_LOCK), { staleMs: 60000 })
                let before = read(slotFp('a'))
                let cap = null
                await new Promise((resolve) => {
                    let funGetQuota = fx.asker(() => {
                        gone() //已問得而尚未取得鎖
                        resolve()
                        return 'a'
                    })
                    cap = captureClaude({ ...fx.opt, funGetQuota })
                    cap.catch(resolve) //未問即結束者不致空等, 由下方之斷言判定
                })
                await lock.release()
                await assert.rejects(cap, { message: 'no live credentials: please sign in with Claude Code first' })
                assert.deepEqual([read(slotFp('a')), backups()], [before, []])
            }
        })

        it('尚無槽位者亦問: 相符即建立, 問不到即建立並警告(沒有可備份者不提), 屬另一帳號者不建立而存回所屬帳號', async function() {
            for (let [ans, slots] of [['a', 'a-new/a b/b c/c'], ['', 'a-new/a b/b c/c'], ['b', 'a-new/b c/c']]) {
                reset()
                fs.rmSync(path.dirname(slotFp('a')), { recursive: true })
                relogin('a')
                let r = await captureClaude({ ...fx.opt, funGetQuota: fx.asker(ans) }).catch((err) => err)
                assert.deepEqual([state(), backups(), fx.asks.length, r.code], [`a-new a | ${slots}`, ans === 'b' ? ['replaced-credentials:b'] : [], 1, ans === 'b' ? 'OWNER_MISMATCH' : undefined], ans)
                assert.deepEqual(r.warnings ?? [], ans === '' ? [`could not confirm which account the live credentials belong to (network), so they were saved to the slot of a@x.com, the account in the global config. ${TAIL}`] : [], ans)
            }
        })

        it('問得之後憑證又變: 再問一次而以新答案為準', async function() {
            let ask = fx.asker((n) => {
                if (n === 1) {
                    relogin('b')
                }
                return n === 1 ? 'a' : 'b'
            })
            await assert.rejects(captureClaude({ ...fx.opt, funGetQuota: ask }), MISMATCH('b'))
            assert.deepEqual([state(), fx.asks.length], ['b-new a | a/a b-new/b c/c', 2])
        })

        it('前一次切換未完成而使用中憑證已另行登入: 答案為標記之目標或全域設定所記者存入各該槽位而不以猜測警告; 為第三個帳號者存回該帳號而拒絕', async function() {
            for (let [ans, after] of [['b', 'x-new a | a/a x-new/b c/c'], ['a', 'x-new a | x-new/a b/b c/c'], ['c', 'x-new a | a/a b/b x-new/c']]) {
                reset()
                await cut()
                relogin('x')
                let r = await captureClaude({ ...fx.opt, funGetQuota: fx.asker(ans) }).catch((err) => err)
                assert.deepEqual([state(), r.code, r.warnings, fx.asks.length], [after, ...(ans === 'c' ? ['OWNER_MISMATCH', undefined] : [undefined, []]), 1], ans)
            }
        })
    })


    describe('四條路徑一致', function() {

        let used = () => fx.quota({ a: [win(100)], b: [win(100)], c: [win(1)] })
        let quota = (ans) => {
            let [q, ask] = [used(), fx.asker(ans)]
            return (email, o) => (email === '' ? ask(email, o) : q(email, o))
        }
        //paths, 會查得使用中之登入屬於誰之四條路徑, 皆回傳警告陣列(收錄者取自拒絕之錯誤)
        let paths = {
            '切換': async (ans) => (await switchClaude('c@x.com', { ...fx.opt, funGetQuota: quota(ans) })).warnings,
            '輪換': async (ans) => (await rotateClaude({ ...fx.opt, funGetQuota: quota(ans) })).warnings,
            '收錄': async (ans) => (await captureClaude({ ...fx.opt, funGetQuota: quota(ans) }).catch((err) => err)).warnings ?? [],
            '維持': async (ans) => (await keep(quota(ans))).warnings,
        }

        it('查得屬另一帳號: 全域設定所記帳號之槽位標記可能過期(憑證不動), 記於切換日誌, 其後不可切換; 近期由維持登入核對為最新者不標, 且其後access token將到期亦不改標', async function() {
            for (let [label, run] of Object.entries(paths)) {
                reset()
                relogin('b')
                let warnings = await run('b')
                assert.deepEqual([markedOf(), tagOf(read(slotFp('a')))], ['a', 'a'], label)
                assert.ok(warnings.some((w) => w.includes('the slot of a@x.com may be stale')), `${label}: ${warnings.join('\n')}`)
                assert.ok(logLines().some((x) => x.endsWith(LEFT('a'))), `${label}: ${logLines().join('\n')}`)
                assert.equal((await listClaude(fx.opt)).find((x) => x.email === 'a@x.com').stale, true, label)

                reset()
                relogin('b')
                await verify('a')
                let w2 = await run('b')
                assert.deepEqual([markedOf(), w2.filter((w) => w.includes('may be stale'))], ['', []], label)
            }
            //同一狀態持續: 第一次已判為最新者, 其後不因時間過去而改標
            reset()
            relogin('b')
            await verify('a')
            await paths['收錄']('b')
            let j = readJ(slotFp('a'))
            fs.writeFileSync(slotFp('a'), JSON.stringify({ claudeAiOauth: { ...j.claudeAiOauth, expiresAt: Date.now() + 60000 } }))
            await paths['收錄']('b')
            await paths['維持']('b')
            assert.equal(markedOf(), '')
        })

        it('前一次切換未完成: 目標憑證已寫入者, 全域設定所記帳號係由本套件切離而最新憑證已存回, 不標記; 停在寫入目標憑證之前者, 其後該帳號仍在使用, 照樣標記', async function() {
            for (let label of ['切換', '收錄']) {
                for (let wrote of [true, false]) {
                    reset()
                    await cut()
                    let marker = path.join(p.slotsRoot, fs.readdirSync(p.slotsRoot).find((n) => n.startsWith('_switching-')))
                    fs.writeFileSync(marker, JSON.stringify({ ...readJ(marker), wrote }))
                    relogin('c')
                    let warnings = label === '切換' ? (await switchClaude('b@x.com', { ...fx.opt, funGetQuota: fx.asker('c') })).warnings : await paths['收錄']('c')
                    assert.deepEqual([markedOf(), warnings.includes(LEFT('a'))], wrote ? ['', false] : ['a', true], `${label} ${wrote}: ${warnings.join('\n')}`)
                }
            }
        })

        it('該槽位讀不到, 或有憑證而沒有可用之帳號資訊: 切換仍標記(meta.json毀損者重建), 收錄只警告而仍以OWNER_MISMATCH拒絕, 下次再判', async function() {
            for (let [file, content] of [['meta.json', 'x'], ['.claude.json', 'x'], ['.claude.json', '{"oauthAccount":{}}'], ['.claude.json', null]]) {
                for (let label of ['切換', '收錄']) {
                    reset()
                    relogin('b')
                    fs.rmSync(slotFp('a', file), { force: true })
                    if (content !== null) {
                        fs.writeFileSync(slotFp('a', file), content)
                    }
                    let warnings = await paths[label]('b')
                    assert.deepEqual([markedOf(), warnings.filter((w) => w.startsWith('external switch check failed ')).length], label === '切換' ? ['a', 0] : ['', 1], `${label} ${file} ${content}: ${warnings.join('\n')}`)
                }
            }
        })

        it('該槽位讀得到而標記寫不進去: 切換照常完成, 警告指名該帳號與處置; 切往該帳號者仍以SLOT_STALE拒絕而使用中之登入已存回所屬帳號; 收錄只警告, 下次再判', async function() {
            let NOTE = 'the slot of a@x.com can not be read or marked as possibly stale (code EROFS), sign it in again (claudeLogin) before using it'
            let lock = () => {
                let real = stub(fs, 'renameSync', (a, b) => {
                    if (b === slotFp('a', 'meta.json')) {
                        throw sysErr('EROFS')
                    }
                    return real(a, b)
                })
            }
            let put = () => {
                reset()
                relogin('b')
                lock()
            }
            put()
            let r = await switchClaude('c@x.com', { ...fx.opt, funGetQuota: fx.asker('b') })
            restore()
            assert.deepEqual([r.from, r.to, r.warnings.filter((w) => w === NOTE).length, state(), markedOf()], ['b@x.com', 'c@x.com', 1, 'c c | a/a b-new/b c/c', ''])
            put()
            let err = await switchClaude('a@x.com', { ...fx.opt, funGetQuota: fx.asker('b') }).catch((e) => e)
            restore()
            assert.deepEqual([err.code, err.warnings.filter((w) => w === NOTE).length, state(), markedOf()], ['SLOT_STALE', 1, 'b-new a | a/a b-new/b c/c', ''])
            put()
            let warnings = await paths['收錄']('b')
            restore()
            assert.deepEqual([warnings, state(), markedOf()], [['external switch check failed ((Error EROFS)), will retry next time'], 'b-new a | a/a b-new/b c/c', ''])
        })

        it('所屬帳號之槽位夾為空, 或只剩meta.json: 視為沒有槽位, 備份使用中之登入並繼續(收錄備份後照沒有槽位拒絕), 不在其內寫入; 尚有帳號資訊而缺憑證檔者照常存回', async function() {
            for (let [label, run] of Object.entries(paths)) {
                for (let left of [[], ['meta.json']]) {
                    reset()
                    relogin('b')
                    for (let n of ['.credentials.json', '.claude.json']) {
                        fs.rmSync(slotFp('b', n))
                    }
                    if (left.length > 0) {
                        fs.writeFileSync(slotFp('b', 'meta.json'), JSON.stringify({ email: 'b@x.com' }))
                    }
                    let warnings = await run('b')
                    let msg = `${label} ${left}: ${warnings.join('\n')}`
                    assert.deepEqual([fs.readdirSync(path.dirname(slotFp('b'))), backups()], [left, [`${['切換', '輪換'].includes(label) ? 'credentials' : 'kept-live-credentials'}:b-new`]], msg)
                    assert.equal(tagOf(read(p.credPath)), ['切換', '輪換'].includes(label) ? 'c' : 'b-new', msg)
                    assert.equal(warnings.some((w) => w.includes('because that account has no slot')), label !== '收錄', msg) //收錄者寫於拒絕之訊息
                }
                reset()
                relogin('b')
                fs.rmSync(slotFp('b'))
                let r = await run('b')
                assert.equal(tagOf(read(slotFp('b'))), 'b-new', `${label}: ${r.join('\n')}`)
            }
        })

        it('前一次切換未完成而其目標之槽位夾內容全空, 又問不到: 切換備份使用中之登入並了結, 收錄以沒有槽位拒絕; 皆不把目標之登入存進先前帳號之槽位', async function() {
            let put = async () => {
                reset()
                await cut()
                relogin('b')
                for (let n of fs.readdirSync(path.dirname(slotFp('b')))) {
                    fs.rmSync(slotFp('b', n))
                }
                fs.rmSync(path.join(p.slotsRoot, '_backup'), { recursive: true, force: true })
            }
            await put()
            await assert.rejects(captureClaude({ ...fx.opt, funGetQuota: fx.asker('') }), { code: 'OWNER_MISMATCH', message: `the last switch did not finish and the live credentials are taken as b@x.com, so they were not saved as a@x.com; ${BAK('kept-live-credentials', 'that account has no slot')}; run claudeLogin to add b@x.com, or run claudeSwitch to the account you want to use (it keeps a copy of the login in use first)` })
            assert.deepEqual([tagOf(read(slotFp('a'))), fs.readdirSync(path.dirname(slotFp('b'))), backups()], ['a', [], ['credentials:b-new', 'kept-live-credentials:b-new']])
            await put()
            let r = await switchClaude('c@x.com', { ...fx.opt, funGetQuota: fx.asker('') })
            assert.deepEqual([r.from, r.to, tagOf(read(slotFp('a'))), fs.readdirSync(path.dirname(slotFp('b'))), backups()], ['b@x.com', 'c@x.com', 'a', [], ['credentials:b-new']])
        })
    })


    describe('輪換', function() {

        //rotor, 額度替身: a與b已達門檻與否由table給, 帳號之詢問(email為'')由ans答
        let rotor = (table, ans) => {
            let [q, ask] = [fx.quota(table), fx.asker(ans)]
            return (email, o) => (email === '' ? ask(email, o) : q(email, o))
        }

        it('維持剛判為他帳號之後達門檻而切換: 使用中之登入寫回實際所屬者, 兩份登入皆保留; from與已達門檻之紀錄皆為實際所屬者', async function() {
            relogin('b')
            let funGetQuota = rotor({ a: [win(100)], b: [win(100)], c: [win(1)] }, 'b')
            let k = await keep(funGetQuota)
            assert.deepEqual([k.accounts[0].state, k.accounts[0].reason, state()], ['saved', NOT_OWNER, 'b-new a | a/a b-new/b c/c'])
            let r = await rotateClaude({ ...fx.opt, funGetQuota })
            assert.deepEqual([r.action, r.from, r.to, state(), fx.asks.length], ['switched', 'b@x.com', 'c@x.com', 'c c | a/a b-new/b c/c', 1]) //已存回者即以該槽位認得出, 不再問
            assert.deepEqual(Object.keys(readJ(path.join(p.slotsRoot, '_rotate.json')).blocked), ['b@x.com'])
        })

        it('問不到: owner-unconfirmed, 不切換而各檔不動; 下次問到即切換; 命令列寫明原因, 離開碼1', async function() {
            let table = { a: [win(100)], b: [win(100)], c: [win(1)] }
            relogin('b')
            let before = state()
            let r = await rotateClaude({ ...fx.opt, funGetQuota: rotor(table, '') })
            assert.deepEqual([r.action, r.from, r.to, r.reason, state(), backups()], ['owner-unconfirmed', 'a@x.com', '', 'could not confirm which account the live credentials belong to (network), nothing was switched', before, []])
            let out = []
            let code = await runRotateCli([], { opt: { ...fx.opt, funGetQuota: rotor(table, '') }, out: (s) => out.push(s) })
            assert.deepEqual([code, out.length, out[0].includes('未能確認使用中之登入屬於哪個帳號, 不切換, 下次再試: could not confirm ')], [1, 1, true], out.join('\n'))
            let r2 = await rotateClaude({ ...fx.opt, funGetQuota: rotor(table, 'b') })
            assert.deepEqual([r2.action, r2.from, state()], ['switched', 'b@x.com', 'c c | a/a b-new/b c/c'])
        })

        it('問不到而不切換: 其前已有之警告照樣帶於結果', async function() {
            relogin('b')
            fs.writeFileSync(slotFp('b', 'meta.json'), 'x')
            let r = await rotateClaude({ ...fx.opt, funGetQuota: rotor({ a: [win(100)], c: [win(1)] }, '') })
            assert.deepEqual([r.action, r.warnings], ['owner-unconfirmed', ['slot b@x.com skipped: meta.json can not be read']])
        })

        it('有前次換新中斷而留下者, 且槽位鎖短暫被他方持有: 單次輪換等到鎖, 復原後照常切換', async function() {
            relogin('a')
            let extra = path.join(path.dirname(slotFp('b')), 'left.txt')
            writeRenewing(p.slotsRoot, { slotDir: path.dirname(slotFp('b')), oauthAccount: profile('b'), names: fs.readdirSync(path.dirname(slotFp('b'))) })
            fs.writeFileSync(extra, 'x')
            let lock = await acquireDirLock(path.join(p.slotsRoot, SLOTS_LOCK), { staleMs: 60000 })
            let t = setTimeout(() => lock.release(), 600)
            try {
                let r = await rotateClaude({ ...fx.opt, funGetQuota: rotor({ a: [win(100)], b: [win(1)], c: [win(1)] }, 'a') })
                assert.deepEqual([r.action, r.to, fs.existsSync(extra), fs.readdirSync(p.slotsRoot).filter((n) => n.startsWith('_renewing-'))], ['switched', 'b@x.com', false, []])
            }
            finally {
                clearTimeout(t)
            }
        })

        it('所選之帳號即實際所屬者: 只更正全域設定, 為changed而reason寫明, 不誤報他方切換; 下一次即以該帳號判斷', async function() {
            relogin('b')
            let r = await rotateClaude({ ...fx.opt, funGetQuota: rotor({ a: [win(100)], b: [win(1)], c: [win(1)] }, 'b') })
            assert.deepEqual([r.action, r.from, r.to, r.reason, state()], ['changed', 'b@x.com', '', 'the live login already belongs to the chosen account, only the global config was corrected', 'b-new b | a/a b-new/b c/c'])
            let out = []
            reset()
            relogin('b')
            await runRotateCli([], { opt: { ...fx.opt, funGetQuota: rotor({ a: [win(100)], b: [win(1)], c: [win(1)] }, 'b') }, out: (s) => out.push(s) })
            assert.ok(out[0].includes('使用中之登入經查證本即屬 b@x.com, 已更正全域設定, 不需切換'), out[0])
            let r2 = await rotateClaude({ ...fx.opt, funGetQuota: rotor({ b: [win(100)], c: [win(1)] }, 'z') })
            assert.deepEqual([r2.action, r2.from, r2.to], ['switched', 'b@x.com', 'c@x.com'])
        })

        it('常駐者: 使用中帳號之槽位讀不到、未能確認帳號, 皆於第一次見到時印一行, 狀態未變者不重複, 恢復後再出現者再印; 其間不寫切換日誌、不查額度', async function() {
            fs.copyFileSync(slotFp('a'), p.credPath)
            putGc('a')
            await listClaude(fx.opt)
            let rec = recorder()
            let lines = []
            let h = null
            let table = { a: [win(1)], b: [win(100)], c: [win(1)] }
            let done = runRotateCli(['--interval', '1'], {
                opt: { ...fx.opt, funGetQuota: rotor(table, '') },
                out: (s) => lines.push(s.slice(20)),
                extra: { intervalMs: 20, stopPollMs: 5, onTrace: rec.onTrace },
                onStart: (x) => {
                    h = x
                },
            })
            let checks = () => rec.events.filter((e) => ['result', 'error'].includes(e.type)).length
            //passed, 等到其後又完成n次檢查(進行中之一次可能仍依先前之檔案判斷, 不計)
            let passed = async (n) => {
                let from = checks()
                await rec.waitFor(() => checks() > from + n, `${n} more checks`)
            }
            let ERR = '執行失敗: the slot of the account in use can not be read (slot a@x.com: can not parse meta.json): sign in to a@x.com again with claudeLogin, then switch again'
            let count = (s) => lines.filter((x) => x.startsWith(s)).length
            try {
                await passed(1)
                let logs = logLines().length
                fs.writeFileSync(slotFp('a', 'meta.json'), 'x')
                await passed(1)
                fx.calls.length = 0
                await passed(3)
                assert.deepEqual([count(ERR), fx.calls, logLines().length], [1, [], logs])
                fs.rmSync(slotFp('a', 'meta.json'))
                await passed(2)
                fs.writeFileSync(slotFp('a', 'meta.json'), 'x')
                await passed(3)
                assert.equal(count(ERR), 2)
                fs.rmSync(slotFp('a', 'meta.json'))
                await passed(1)
                relogin('b')
                table.a = [win(100)]
                await passed(4)
                assert.deepEqual([count('未能確認使用中之登入屬於哪個帳號, 不切換, 下次再試: '), state()], [1, 'b-new a | a/a b/b c/c'])
            }
            finally {
                await h.stop()
                await done
            }
        })
    })
})
