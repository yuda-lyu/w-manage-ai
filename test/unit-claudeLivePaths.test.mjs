import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import assert from 'assert/strict'
import WManageAi from '../src/WManageAi.mjs'
import { getClaudePaths } from '../src/claudePaths.mjs'
import { compareCred } from '../src/claudeStore.mjs'
import { backupCred } from '../src/claudeAccounts.mjs'
import { keepWith } from '../src/claudeKeep.mjs'
import { runRotateCli } from '../src/cliRotate.mjs'
import { createFixture, cred, profile, win } from './tools/claudeFixture.mjs'
import { sysErr, createStubs } from './tools/faultFixture.mjs'


//四條路徑(維持、切換、自動輪換、收錄)對使用中之登入之處置一致(R19): 認定所屬、比較新舊、存回或備份為同一組函數, 路徑只決定其後之事
//情境一律為: 全域設定記a, 而使用中之登入屬於b(登入時兩份檔各自寫入, 只有憑證寫妥); 切換與輪換之目標為c
//全程用假憑證與暫存資料夾, 憑證皆不帶accountUuid, 以標籤辨識(refreshToken為fake-rt-<標籤>); 期限自測試檔載入起算, 不隨機器快慢而變


let { switchClaude, captureClaude, rotateClaude, startRotateClaude, listClaude } = WManageAi

let MIN = 60000
let DAY = 86400000
let T = Date.now()
//使用中之登入: 登入期限與access token到期時刻
let LOGIN = T + 20 * DAY
let UNTIL = T + 120 * MIN
let fx = null
let p = null
let { stub, restore } = createStubs()

let read = (fp) => fs.readFileSync(fp, 'utf8')
let tagOf = (text) => JSON.parse(text).claudeAiOauth.refreshToken.replace('fake-rt-', '')
let slotDir = (n) => path.join(p.slotsRoot, `${n}@x.com`)
let slotFp = (n, file = '.credentials.json') => path.join(slotDir(n), file)
//credOf, loginAt給null者沒有登入期限, expiresAt給null者沒有到期時刻(給undefined者為預設值)
let credOf = (tag, loginAt = LOGIN, expiresAt = UNTIL) => cred(tag, { accountUuid: undefined, refreshTokenExpiresAt: loginAt, expiresAt })
let putCred = (n, tag, loginAt, expiresAt) => fs.writeFileSync(slotFp(n), credOf(tag, loginAt, expiresAt))
let putGc = (n) => fs.writeFileSync(p.globalConfigPath, JSON.stringify(n === '' ? { k: 1 } : { k: 1, oauthAccount: profile(n) }, null, 2))
let slotTag = (n) => {
    try {
        return tagOf(read(slotFp(n)))
    }
    catch (err) {
        return ''
    }
}

//backups, 各備份(全域設定者不計): <檔名主幹>:<標籤>, 毀損者標籤為'?'
let backups = () => {
    let d = path.join(p.slotsRoot, '_backup')
    let tag = (text) => {
        try {
            return tagOf(text)
        }
        catch (err) {
            return '?'
        }
    }
    return fs.existsSync(d) ? fs.readdirSync(d).filter((n) => !n.startsWith('claude.json.')).sort().map((n) => `${n.split('.json.')[0]}:${tag(read(path.join(d, n)))}`) : []
}
let logText = () => (fs.existsSync(path.join(p.slotsRoot, '_switch.log')) ? read(path.join(p.slotsRoot, '_switch.log')) : '')

//reset, 起始狀態: a、b、c三個槽位(各為自己之登入), 全域設定記a, 使用中為b之登入b-live; aLate為a之槽位其登入期限與access token到期是否皆較使用中者晚(否則皆較早)
let reset = (aLate = false) => {
    fs.rmSync(p.slotsRoot, { recursive: true, force: true })
    for (let n of ['a', 'b', 'c']) {
        fx.putSlot(n, { accountUuid: undefined })
    }
    putCred('a', 'a', T + (aLate ? 26 : 9) * DAY, UNTIL + (aLate ? 30 : -30) * MIN)
    putCred('c', 'c', T + 14 * DAY)
    fs.writeFileSync(p.credPath, credOf('b-live'))
    putGc('a')
    fx.asks.length = 0
}

//quota, a與b之額度已用完, c有餘; 查使用中之權杖屬於誰(email為'')者以ans回答
let quota = (ans) => {
    let [q, ask] = [fx.quota({ a: [win(100)], b: [win(100)], c: [win(1)], d: [win(2)] }), fx.asker(ans)]
    return (email, o) => (email === '' ? ask(email, o) : q(email, o))
}

//keep, 使用中之兩份檔已靜止後維持一次
let keep = (funGetQuota, switchLog = path.join(p.slotsRoot, '_switch.log')) => {
    for (let fp of [p.credPath, p.globalConfigPath]) {
        fs.utimesSync(fp, new Date(Date.now() - 120000), new Date(Date.now() - 120000))
    }
    return keepWith({ p, getExe: () => process.execPath, funGetQuota, switchLog, yieldMs: 0, exec: { listProcess: async () => [] } })
}

//PATHS, 四條路徑: live為備份使用中憑證之檔名主幹, replaced為取代另一次登入前所備份者之主幹, run執行一次
let PATHS = {
    '維持': { live: 'kept-live-credentials', replaced: 'kept-credentials', run: (ans) => keep(quota(ans)) },
    '切換': { live: 'credentials', replaced: 'kept-credentials', run: (ans) => switchClaude('c@x.com', { ...fx.opt, funGetQuota: quota(ans) }) },
    '輪換': { live: 'credentials', replaced: 'kept-credentials', run: (ans) => rotateClaude({ ...fx.opt, funGetQuota: quota(ans) }) },
    '收錄': { live: 'kept-live-credentials', replaced: 'replaced-credentials', run: (ans) => captureClaude({ ...fx.opt, funGetQuota: quota(ans) }) },
}

//tell, 執行一條路徑, 回傳{ r, err, text }, text為使用者看得到之全部字樣(錯誤訊息與警告)
let tell = async (label, ans) => {
    let r = null
    let err = null
    try {
        r = await PATHS[label].run(ans)
    }
    catch (e) {
        err = e
    }
    return { r, err, text: [err?.message, r?.reason, ...(r?.warnings ?? err?.warnings ?? [])].filter((x) => x).join('\n') }
}

let WHO = 'the live credentials belong to b@x.com while the global config names a@x.com'
let MAYBE = 'the slot of that account holds credentials that expire later, and it can not be told whether they are of the same login'
let UNKNOWN_TODO = 'First sign in to that account with claudeLogin, so that its slot holds a login of its own, and only then sign in with Claude Code again'
let UNKNOWN = `can not identify the live account; a copy of its credentials was kept in the _backup folder of the slots root (kept-live-credentials.json.<time>.bak). ${UNKNOWN_TODO}`

//ASIDE, 使用中之登入屬全域設定所記之a, 其槽位視為較新而改備份使用中者時之警告
let ASIDE = (name, why) => `the live credentials of a@x.com were not saved to its slot; they were kept in the _backup folder of the slots root (${name}.json.<time>.bak), because ${why}`

//putBackup, 於_backup預置一份既有之備份, 時間早於本次所寫者
let putBackup = (name, text, day = '01') => {
    fs.mkdirSync(path.join(p.slotsRoot, '_backup'), { recursive: true })
    fs.writeFileSync(path.join(p.slotsRoot, '_backup', `${name}.json.2026-01-${day}T00-00-00-000Z.bak`), text)
}


describe('unit-claudeLivePaths', function() {
    this.timeout(120000)

    beforeEach(function() {
        fx = createFixture('livepaths')
        p = getClaudePaths(fx.opt)
        fs.mkdirSync(fx.opt.configDir, { recursive: true })
        reset()
    })

    afterEach(function() {
        restore()
        fx.cleanup()
    })


    describe('比較新舊', function() {

        it('槽位所存者與使用中者: 同一次登入依access token之到期時刻, 不同次登入依登入期限; 差在1天以內者須兩個期限皆較晚才算較新之登入; 任一沒有登入期限者亦依到期時刻, 惟另成一類(無從確認是否同一次登入)', function() {
            let c = (o) => ({ claudeAiOauth: { accessToken: 'x', refreshToken: 'y', refreshTokenExpiresAt: LOGIN, expiresAt: UNTIL, ...o } })
            let cases = [
                ['none', null], ['none', c({ refreshToken: '' })],
                ['same', c({})], ['same', { ...c({}), other: 1 }], ['same', c({ scopes: ['a'] })], ['same', c({ refreshTokenExpiresAt: LOGIN + 2 * DAY })],
                ['newer', c({ refreshToken: 'z', expiresAt: UNTIL + 1 })], ['older', c({ refreshToken: 'z', expiresAt: UNTIL - 1 })],
                ['newer', c({ refreshToken: 'z', expiresAt: UNTIL + 1, refreshTokenExpiresAt: LOGIN - 60000 })], //登入期限差在1分鐘以內者為同一次登入
                ['tie', c({ refreshToken: 'z' })], ['no-expiry', c({ refreshToken: 'z', expiresAt: null })],
                ['newer-login', c({ refreshTokenExpiresAt: LOGIN + DAY + 1, expiresAt: UNTIL - 1 })],
                ['newer-login', c({ refreshTokenExpiresAt: LOGIN + 60001, expiresAt: UNTIL + 1 })], ['other-login', c({ refreshToken: 'z', refreshTokenExpiresAt: LOGIN + DAY })], ['newer-login', c({ refreshTokenExpiresAt: LOGIN + 60001, expiresAt: null })],
                ['other-login', c({ refreshTokenExpiresAt: LOGIN + DAY, expiresAt: UNTIL - 1 })], ['other-login', c({ refreshTokenExpiresAt: LOGIN - 60001, expiresAt: UNTIL + 1 })],
                ['maybe-newer', c({ refreshTokenExpiresAt: undefined, refreshToken: 'z', expiresAt: UNTIL + 1 })], ['maybe-older', c({ refreshTokenExpiresAt: undefined, refreshToken: 'z', expiresAt: UNTIL - 1 })],
                ['tie', c({ refreshTokenExpiresAt: undefined, refreshToken: 'z' })], ['no-expiry', c({ refreshTokenExpiresAt: undefined, expiresAt: undefined })],
            ]
            assert.deepEqual(cases.map(([, slot]) => compareCred(slot, c({}))), cases.map(([want]) => want))
            assert.equal(compareCred(c({ refreshToken: 'z' }), c({ expiresAt: null })), 'tie') //使用中者沒有到期時刻
            for (let slot of [LOGIN, undefined]) { //使用中者沒有登入期限, 不論槽位有無
                let rels = [1, 0, -1, null].map((d) => compareCred(c({ refreshTokenExpiresAt: slot, refreshToken: 'z', expiresAt: d === null ? null : UNTIL + d }), c({ refreshTokenExpiresAt: undefined })))
                assert.deepEqual(rels, ['maybe-newer', 'tie', 'maybe-older', 'no-expiry'], String(slot))
            }
            assert.equal(compareCred(c({ refreshToken: 'z' }), c({ refreshTokenExpiresAt: undefined, expiresAt: null })), 'tie')
        })
    })


    describe('矩陣: 路徑 × 所屬帳號之槽位 × 全域設定所記帳號之槽位期限', function() {

        let noNewer = '不適用: 該槽位沒有較新之憑證, 可寫或無從寫'
        let bad = (file, tag, expiresAt) => () => {
            putCred('b', tag, LOGIN, expiresAt)
            fs.writeFileSync(slotFp('b', file), '{x')
        }
        let noEmail = (oauthAccount, tag, expiresAt) => () => {
            putCred('b', tag, LOGIN, expiresAt)
            fs.writeFileSync(slotFp('b', '.claude.json'), JSON.stringify({ oauthAccount }))
        }
        let empty = () => {
            fs.rmSync(slotDir('b'), { recursive: true })
            fs.mkdirSync(slotDir('b'))
        }
        let onlyMeta = () => {
            empty()
            fs.writeFileSync(slotFp('b', 'meta.json'), '{"email":"b@x.com"}')
        }
        let bak = (why) => (o) => `they were kept in the _backup folder of the slots root (${o.live}.json.<time>.bak), because ${why}`

        //CASES, 所屬帳號b之槽位之各狀態: put造出該狀態; copy為動作之後使用中之登入之有效副本在何處('slot'為該槽位即使用中者, 'newer'為該槽位所存同帳號之較新者, 'backup'為備份);
        //copy與how依o.leaves(其後即切往別處者: 切換與輪換)而異者以函數給; newer為該槽位之較新者須原封不動(true), 或不適用之理由; how為警告所寫之存放處; row為維持之該列之state(未給者依copy); asks為詢問次數(權杖與槽位所存者相同者不連網); replaced為另一次登入被取代而須留備份者之標籤; refused為切換與輪換是否拒絕
        let CASES = {
            '較舊(同一次登入)': { put: () => putCred('b', 'b-old', LOGIN, UNTIL - 30 * MIN), copy: 'slot', newer: noNewer, how: () => 'they were saved to the slot of that account', asks: 1 },
            '較新(同一次登入)': { put: () => putCred('b', 'b-next', LOGIN, UNTIL + 30 * MIN), copy: 'newer', newer: true, how: () => 'they were not saved, because the slot of that account already holds newer credentials of the same login', asks: 1 },
            '較新(其後另行登入)': { put: () => putCred('b', 'b-again', LOGIN + 2 * DAY, UNTIL - 30 * MIN), copy: (o) => (o.leaves ? 'backup' : 'newer'), newer: true, how: (o) => (o.leaves ? bak('the slot of that account holds a newer login')(o) : 'they were not saved, because the slot of that account holds a newer login'), row: 'slot-newer', asks: 1 },
            '沒有登入期限, 較早到期': { put: () => putCred('b', 'b-endless', null, UNTIL - 30 * MIN), copy: 'slot', newer: noNewer, how: () => 'they were saved to the slot of that account', asks: 1, replaced: 'b-endless' },
            '沒有登入期限, 較晚到期(視為較新)': { put: () => putCred('b', 'b-endless', null, UNTIL + 30 * MIN), copy: 'backup', newer: true, how: bak(MAYBE), row: 'current', asks: 1 },
            '沒有到期時刻(視為較新)': { put: () => putCred('b', 'b-undated', LOGIN, null), copy: 'backup', newer: true, row: 'current', how: bak('the slot of that account does not say when its access token expires and is taken as the newer one'), asks: 1 },
            '同一份': { put: () => putCred('b', 'b-live'), copy: 'slot', newer: noNewer, how: () => 'they were saved to the slot of that account', asks: 0 },
            '另一次登入(較早)': { put: () => putCred('b', 'b-prev', LOGIN - 5 * DAY, UNTIL + 30 * MIN), copy: 'slot', newer: noNewer, how: () => 'they were saved to the slot of that account', asks: 1, replaced: 'b-prev' },
            '空夾': { put: empty, copy: 'backup', newer: noNewer, how: bak('that account has no slot'), asks: 1 },
            '只剩meta.json': { put: onlyMeta, copy: 'backup', newer: noNewer, how: bak('that account has no slot'), asks: 1 },
            '沒有': { put: () => fs.rmSync(slotDir('b'), { recursive: true }), copy: 'backup', newer: noNewer, how: bak('that account has no slot'), asks: 1 },
            '憑證壞': { put: bad('.credentials.json', 'b-old'), copy: 'backup', newer: '不適用: 憑證讀不到, 無從比較', how: bak('the slot of that account can not be read (.credentials.json)'), asks: 1, refused: true },
            '帳號資訊壞, 權杖相同': { put: bad('.claude.json', 'b-live'), copy: 'backup', newer: noNewer, how: bak('the slot of that account can not be read (.claude.json)'), asks: 0, refused: true },
            '帳號資訊壞, 憑證較新': { put: bad('.claude.json', 'b-next', UNTIL + 30 * MIN), copy: 'backup', newer: true, how: bak('the slot of that account can not be read (.claude.json)'), asks: 1, refused: true },
            '帳號資訊為空物件, 權杖相同': { put: noEmail({}, 'b-live'), copy: 'backup', newer: noNewer, how: bak('the slot of that account can not be read (.claude.json)'), asks: 0, refused: true },
            '帳號資訊之email不是字串, 憑證較新': { put: noEmail({ emailAddress: 5 }, 'b-next', UNTIL + 30 * MIN), copy: 'backup', newer: true, how: bak('the slot of that account can not be read (.claude.json)'), asks: 1, refused: true },
            '帳號資訊之email為空字串, 憑證較舊': { put: noEmail({ emailAddress: '' }, 'b-old', UNTIL - 30 * MIN), copy: 'backup', newer: noNewer, how: bak('the slot of that account can not be read (.claude.json)'), asks: 1, refused: true },
        }

        for (let label of Object.keys(PATHS)) {
            it(`${label}: 使用中之登入在動作之後仍有有效副本, 槽位之較新者未被覆寫, 警告指名兩個帳號與存放處; 全域設定所記帳號之槽位期限早晚皆同`, async function() {
                let done = []
                for (let [state, o] of Object.entries(CASES)) {
                    for (let aLate of [false, true]) {
                        let cell = `${label} / ${state} / 全域設定所記帳號之槽位${aLate ? '較晚' : '較早'}`
                        reset(aLate)
                        o.put()
                        let slotBefore = fs.existsSync(slotFp('b')) ? read(slotFp('b')) : ''
                        let [gcBefore, aBefore] = [read(p.globalConfigPath), read(slotFp('a'))]
                        let { r, err, text } = await tell(label, 'b')

                        //使用中之登入之有效副本
                        let { live, replaced } = PATHS[label]
                        let leaves = ['切換', '輪換'].includes(label)
                        let copy = typeof o.copy === 'function' ? o.copy({ leaves }) : o.copy
                        let inBackup = backups().includes(`${live}:b-live`)
                        assert.deepEqual({
                            slot: () => [slotTag('b'), inBackup],
                            newer: () => [slotTag('b') !== 'b-live' && read(slotFp('b')) === slotBefore, inBackup],
                            backup: () => [inBackup, slotBefore === '' ? !fs.existsSync(slotFp('b')) : read(slotFp('b')) === slotBefore],
                        }[copy](), { slot: ['b-live', false], newer: [true, false], backup: [true, true] }[copy], `${cell}: 副本`)

                        //較新者未被覆寫; 被取代之另一次登入留有備份
                        assert.ok(o.newer === true ? read(slotFp('b')) === slotBefore : o.newer.startsWith('不適用: '), `${cell}: 較新者`)
                        assert.equal(backups().includes(`${replaced}:${o.replaced ?? 'b-prev'}`), o.replaced !== undefined, `${cell}: ${backups().join()}`)

                        //警告; 槽位讀不到者之處置一律為重新登入該帳號
                        assert.ok(text.includes(`${WHO}`) && text.includes(o.how({ live, leaves })), `${cell}: ${text}`)
                        assert.ok(!text.includes('were not saved to its slot'), `${cell}: 存放處只說一次, 不另以[屬全域設定所記帳號]之說法重複: ${text}`)
                        assert.equal(text.includes('sign in to b@x.com again with claudeLogin'), o.refused === true, `${cell}: ${text}`)
                        assert.ok(!text.includes('claudeCapture'), `${cell}: ${text}`)
                        assert.equal(fx.asks.length, o.asks, `${cell}: 詢問次數`)

                        //全域設定所記帳號之槽位不動; 全域設定只有切換成功者改寫, 其後之結果由路徑決定
                        assert.equal(read(slotFp('a')), aBefore, cell)
                        let moved = leaves && !o.refused
                        assert.deepEqual([read(p.globalConfigPath) === gcBefore, tagOf(read(p.credPath))], moved ? [false, 'c'] : [true, 'b-live'], cell)
                        let code = err === null ? '' : (err.code ?? 'Error')
                        assert.equal(code, label === '收錄' ? 'OWNER_MISMATCH' : (label === '維持' || !o.refused ? '' : 'Error'), cell)
                        assert.equal(r === null || label !== '維持' || r.accounts.find((x) => x.email === 'a@x.com').state === (o.refused ? 'failed' : o.row ?? { 'backup': 'no-slot', 'newer': 'current', 'slot': 'saved' }[copy]), true, `${cell}: ${JSON.stringify(r?.accounts)}`)
                        done.push(cell)
                    }
                }
                assert.equal(new Set(done).size, 34)
            })
        }

        it('使用中之檔另有他鍵(頂層多一個鍵)而權杖與b之槽位相同: 四條路徑皆不連網即認出', async function() {
            for (let label of Object.keys(PATHS)) {
                reset()
                putCred('b', 'b-live')
                fs.writeFileSync(p.credPath, JSON.stringify({ ...JSON.parse(credOf('b-live')), organizationUuid: 'org' }))
                let { text } = await tell(label, 'c')
                assert.deepEqual([fx.asks.length, slotTag('a'), slotTag('b'), text.includes(WHO)], [0, 'a', 'b-live', true], `${label}: ${text}`)
            }
        })
    })


    describe('不完整之槽位', function() {

        //liveIsA, 使用中之登入即a之槽位所存者
        let liveIsA = () => fs.copyFileSync(slotFp('a'), p.credPath)
        //snap, 槽位根與使用中之兩份檔之全部內容(切換日誌不計)
        let snap = () => {
            let walk = (d) => fs.readdirSync(d, { withFileTypes: true }).filter((x) => x.name !== '_switch.log').sort((a, b) => (a.name < b.name ? -1 : 1)).flatMap((x) => (x.isDirectory() ? [x.name, ...walk(path.join(d, x.name))] : [`${x.name}=${read(path.join(d, x.name))}`]))
            return [read(p.credPath), read(p.globalConfigPath), ...walk(p.slotsRoot)]
        }

        it('帳號資訊沒有可用之email(空物件; email缺、非字串、空字串、空白、不是email)者視同讀不到: 切換於取得鎖之前即拒絕而不動任何檔, 輪換略過, 維持與列表列為讀不到, 收錄重建使用中帳號自己之槽位', async function() {
            for (let oauthAccount of [{}, { accountUuid: 'uuid-c' }, { emailAddress: null }, { emailAddress: 5 }, { emailAddress: '' }, { emailAddress: ' ' }, { emailAddress: 'c' }]) {
                let label = JSON.stringify(oauthAccount)
                let bad = (n) => {
                    reset()
                    liveIsA()
                    fs.writeFileSync(slotFp(n, '.claude.json'), JSON.stringify({ oauthAccount }))
                }
                bad('c')
                let before = snap()
                await assert.rejects(PATHS['切換'].run('a'), { message: 'slot c@x.com: .claude.json has no account profile (oauthAccount): sign in to c@x.com again with claudeLogin', file: '.claude.json' }, label)
                assert.deepEqual([snap(), fx.asks.length], [before, 0], label)

                let r = await PATHS['輪換'].run('a')
                assert.deepEqual([r.action, r.candidates.find((x) => x.email === 'c@x.com')?.state, JSON.parse(read(p.globalConfigPath)).oauthAccount, tagOf(read(p.credPath))], ['exhausted', 'unreadable', profile('a'), 'a'], label)

                let k = await PATHS['維持'].run('a')
                assert.deepEqual(k.accounts.map((x) => [x.email, x.state, x.reason])[2], ['c@x.com', 'unreadable', '.claude.json'], label)
                assert.deepEqual((await listClaude(fx.opt)).map((x) => [x.email, x.switchable, x.unreadable])[2], ['c@x.com', false, '.claude.json'], label)

                bad('a')
                let c = await PATHS['收錄'].run('a')
                assert.deepEqual([c.email, c.warnings, JSON.parse(read(slotFp('a', '.claude.json'))), slotTag('a')], ['a@x.com', [], { oauthAccount: profile('a') }, 'a'], label)
            }
        })

        it('全域設定所記之a其槽位夾為空, 或只剩meta.json: 四條路徑之結果皆與沒有槽位夾者相同; 維持與輪換不寫入該夾, 切換與收錄只在使用中之登入屬a時為其建立', async function() {
            let META = JSON.stringify({ email: 'a@x.com', source: 'capture', stale: true, staleAt: new Date(T).toISOString() })
            for (let label of Object.keys(PATHS)) {
                for (let owner of ['a', 'b', 'd']) {
                    let results = []
                    for (let left of [null, [], ['meta.json']]) {
                        reset()
                        fs.writeFileSync(p.credPath, credOf(`${owner}-live`))
                        fs.rmSync(slotDir('a'), { recursive: true })
                        if (left !== null) {
                            fs.mkdirSync(slotDir('a'))
                            left.forEach((n) => fs.writeFileSync(slotFp('a', n), META))
                        }
                        let { r, err, text } = await tell(label, owner)
                        let made = fs.existsSync(slotFp('a'))
                        assert.equal(made, owner === 'a' && ['切換', '收錄'].includes(label), `${label} ${owner} ${left}`)
                        assert.deepEqual(made ? ['a-live', profile('a'), undefined] : (fs.existsSync(slotDir('a')) ? fs.readdirSync(slotDir('a')).map((n) => read(slotFp('a', n))) : null), made ? [slotTag('a'), JSON.parse(read(slotFp('a', '.claude.json'))).oauthAccount, JSON.parse(read(slotFp('a', 'meta.json'))).stale] : left?.map(() => META) ?? null, `${label} ${owner} ${left}`)
                        results.push({ err: err && [err.code, err.message], text, action: r?.action, from: r?.from, to: r?.to, accounts: r?.accounts, asks: fx.asks.length, backups: backups(), slots: ['b', 'c'].map(slotTag), live: tagOf(read(p.credPath)) })
                    }
                    assert.deepEqual(results.slice(1), [results[0], results[0]], `${label} ${owner}`)
                    if (label === '維持') {
                        let row = { email: 'a@x.com', active: true, state: { a: 'no-slot', b: 'saved', d: 'no-slot' }[owner], reason: owner === 'a' ? '' : 'the live login belongs to another account', ...(owner === 'a' ? {} : { noSlot: true }) }
                        assert.deepEqual([results[1].accounts.filter((x) => x.email === 'a@x.com'), results[1].backups], [[row], [owner === 'b' ? 'kept-credentials:b' : `kept-live-credentials:${owner}-live`]], owner)
                        assert.ok(!results[1].text.includes('to use a@x.com'), results[1].text)
                    }
                }
            }
        })

        it('切換之目標其槽位夾為空, 或只剩meta.json: 同沒有槽位, 不動任何檔', async function() {
            for (let left of [[], ['meta.json']]) {
                reset()
                liveIsA()
                fs.rmSync(slotDir('c'), { recursive: true })
                fs.mkdirSync(slotDir('c'))
                left.forEach((n) => fs.writeFileSync(slotFp('c', n), '{"email":"c@x.com"}'))
                let before = snap()
                await assert.rejects(PATHS['切換'].run('a'), { message: 'target account not found in slots: run claudeLogin c@x.com to add it first' }, left.join())
                assert.deepEqual(snap(), before)
            }
        })
    })


    describe('連續動作', function() {

        it('使用中之登入為b之舊權杖而b之槽位已另行換新: 切往b後再切往c, 或由自動輪換切離, 皆不以舊權杖覆寫槽位; 再切回b即用槽位之較新者', async function() {
            for (let leave of ['切換', '輪換']) {
                reset()
                putCred('b', 'b-next', LOGIN, UNTIL + 30 * MIN)
                let r = await switchClaude('b@x.com', { ...fx.opt, funGetQuota: quota('b') })
                assert.deepEqual([r.already, r.slotKept, slotTag('b'), tagOf(read(p.credPath))], [true, true, 'b-next', 'b-live'], leave)
                let { r: r2 } = await tell(leave, 'b')
                assert.deepEqual([r2.from, r2.to, slotTag('b'), tagOf(read(p.credPath))], ['b@x.com', 'c@x.com', 'b-next', 'c'], leave)
                await switchClaude('b@x.com', { ...fx.opt, funGetQuota: quota('b') })
                assert.equal(tagOf(read(p.credPath)), 'b-next', leave)
            }
        })

        it('全域設定與使用中之登入同屬a, a之槽位由外部換新或重新登入: 切離時不覆寫, 重新登入者另備份使用中之登入並警告存於何處; 到期相同而內容不同者無從分辨, 寫入並先備份原有者', async function() {
            for (let [tag, login, until, after, kept, warnings = []] of [
                ['a-next', LOGIN, UNTIL + 1, 'a-next', []],
                ['a-again', LOGIN + 2 * DAY, UNTIL - 30 * MIN, 'a-again', ['credentials:a-live'], [ASIDE('credentials', 'the slot of that account holds a newer login')]],
                ['a-old', LOGIN, UNTIL - 1, 'a-live', []],
                ['a-tie', LOGIN, UNTIL, 'a-live', ['kept-credentials:a-tie']],
                ['a-undated', LOGIN, null, 'a-live', ['kept-credentials:a-undated']],
            ]) {
                reset()
                fs.writeFileSync(p.credPath, credOf('a-live'))
                putCred('a', tag, login, until)
                let r = await switchClaude('c@x.com', { ...fx.opt, funGetQuota: quota('a') })
                assert.deepEqual([r.from, slotTag('a'), backups(), r.warnings], ['a@x.com', after, kept, warnings], tag)
            }
        })

        it('a之槽位為較新之登入而使用中者為a先前之登入: 切換與輪換切往c皆先備份使用中者, 日誌寫明; 切往a自己(不離開)、維持、收錄皆不備份; 槽位皆不覆寫', async function() {
            let why = 'the slot of that account holds a newer login'
            for (let [label, run] of [...Object.entries(PATHS).map(([k, v]) => [k, v.run]), ['切往自己', (ans) => switchClaude('a@x.com', { ...fx.opt, funGetQuota: quota(ans) })]]) {
                reset()
                fs.writeFileSync(p.credPath, credOf('a-live'))
                putCred('a', 'a-again', LOGIN + 2 * DAY, UNTIL - 30 * MIN)
                let leaves = ['切換', '輪換'].includes(label)
                let r = await run('a')
                assert.deepEqual([slotTag('a'), tagOf(read(p.credPath)), backups()], leaves ? ['a-again', 'c', ['credentials:a-live']] : ['a-again', 'a-live', []], label)
                assert.deepEqual(r.warnings.filter((x) => x.includes('_backup')), leaves ? [ASIDE('credentials', why)] : [], label)
                assert.equal(logText().includes('略過(a@x.com之槽位為較新之登入, 不以使用中之舊登入覆寫, 已備份使用中之憑證)'), leaves, `${label}: ${logText()}`)
            }
        })

        it('維持: 使用中者、槽位、兩者沒有登入期限, 使用中者每次換新後皆存回, 槽位原有者先備份; 其後於Claude Code改登b, a之槽位即其最新者', async function() {
            for (let [state, slotEnd, liveEnd] of [['使用中者', LOGIN, null], ['槽位', null, LOGIN], ['兩者', null, null]]) {
                reset()
                putCred('a', 'a-r0', slotEnd, UNTIL)
                for (let i = 1; i <= 3; i++) {
                    fs.writeFileSync(p.credPath, credOf(`a-r${i}`, liveEnd, UNTIL + i * MIN))
                    let r = await keep(quota('a'))
                    assert.deepEqual([r.accounts.find((x) => x.email === 'a@x.com').state, slotTag('a'), r.warnings], ['saved', `a-r${i}`, []], `${state} ${i}`)
                }
                assert.ok(backups().includes('kept-credentials:a-r0'), `${state}: ${backups().join()}`)
                fs.writeFileSync(p.credPath, credOf('b-live'))
                putGc('b')
                await keep(quota('b'))
                assert.deepEqual([slotTag('a'), slotTag('b')], ['a-r3', 'b-live'], state)
            }
        })

        it('任一份沒有登入期限而a之槽位較晚到期: 四條路徑皆不覆寫槽位, 改備份使用中者並警告存於何處; 重複執行不另增備份; 到期相同者照舊(維持不寫不備份, 其餘寫入並備份原有者)', async function() {
            for (let label of Object.keys(PATHS)) {
                let { live, replaced } = PATHS[label]
                for (let [state, slotEnd, liveEnd] of [['使用中者', LOGIN, null], ['槽位', null, LOGIN], ['兩者', null, null]]) {
                    let cell = `${label} ${state}`
                    reset()
                    for (let i = 1; i <= 2; i++) {
                        fs.writeFileSync(p.credPath, credOf('a-live', liveEnd))
                        putGc('a')
                        fs.rmSync(path.join(p.slotsRoot, '_active.json'), { force: true })
                        putCred('a', 'a-next', slotEnd, UNTIL + MIN)
                        let { r, err } = await tell(label, 'a')
                        assert.deepEqual([err, r.warnings, slotTag('a'), backups()], [null, [ASIDE(live, MAYBE)], 'a-next', [`${live}:a-live`]], `${cell} ${i}`)
                        assert.equal(label !== '維持' || r.accounts.find((x) => x.email === 'a@x.com').state === 'current', true, cell)
                        assert.equal(r.slotKept, label === '收錄' ? true : undefined, cell)
                    }

                    reset()
                    fs.writeFileSync(p.credPath, credOf('a-live', liveEnd))
                    putCred('a', 'a-tie', slotEnd, UNTIL)
                    await tell(label, 'a')
                    assert.deepEqual([slotTag('a'), backups()], label === '維持' ? ['a-tie', []] : ['a-live', [`${replaced}:a-tie`]], `${cell} 到期相同`)
                }
            }
            //切往a自己: 仍為該帳號, 另說明如何改用槽位所存者
            reset()
            fs.writeFileSync(p.credPath, credOf('a-live', null))
            putCred('a', 'a-next', LOGIN, UNTIL + MIN)
            let r = await switchClaude('a@x.com', { ...fx.opt, funGetQuota: quota('a') })
            assert.deepEqual([r.already, r.slotKept, r.warnings, tagOf(read(p.credPath)), slotTag('a')], [true, true, [ASIDE('credentials', MAYBE), 'the slot of a@x.com holds credentials taken as newer than the ones in use, so the slot was left as it is; to use them, switch to another account and back'], 'a-live', 'a-next'])
        })

        it('問不到使用中之登入屬於誰而槽位較新(同一次登入、較新之登入、無從確認是否同一次登入): 手動切換與收錄皆備份使用中者, 警告依所存者寫明', async function() {
            for (let [tag, login, until, held] of [
                ['a-next', LOGIN + MIN / 2, UNTIL + MIN, 'newer credentials of the same login'],
                ['a-again', LOGIN + 2 * DAY, UNTIL - MIN, 'a newer login'],
                ['a-endless', null, UNTIL + MIN, 'credentials that expire later, and it can not be told whether they are of the same login'],
            ]) {
                for (let label of ['切換', '收錄']) {
                    reset()
                    fs.writeFileSync(p.credPath, credOf('a-live'))
                    putCred('a', tag, login, until)
                    let { live } = PATHS[label]
                    let { r } = await tell(label, '')
                    assert.deepEqual([slotTag('a'), backups(), r.warnings], [tag, [`${live}:a-live`], [`could not confirm which account the live credentials belong to (network), so they were taken as a@x.com, the account in the global config, and were not saved because its slot holds ${held}; they were kept in the _backup folder of the slots root (${live}.json.<time>.bak). If they turn out to belong to another account, sign in to both accounts again with claudeLogin`]], `${label} ${tag}`)
                }
            }
        })

        it('維持: 使用中之登入連續換新六次, 每次皆存回; 屬沒有槽位之帳號者備份只留自己最新之一份, 不擠掉別的帳號之備份(含登入時刻只差半分鐘者)', async function() {
            for (let n of ['a', 'd']) {
                reset()
                fs.mkdirSync(path.join(p.slotsRoot, '_backup'), { recursive: true })
                fs.writeFileSync(path.join(p.slotsRoot, '_backup', 'kept-live-credentials.json.2026-01-01T00-00-00-000Z.bak'), credOf('e-only', T + 3 * DAY))
                fs.writeFileSync(path.join(p.slotsRoot, '_backup', 'kept-live-credentials.json.2026-01-02T00-00-00-000Z.bak'), credOf('g-only', LOGIN + MIN / 2, UNTIL - 30 * MIN))
                fs.writeFileSync(path.join(p.slotsRoot, '_backup', 'credentials.json.2026-01-01T00-00-00-000Z.bak'), credOf('f-only', T + 4 * DAY))
                for (let i = 1; i <= 6; i++) {
                    fs.writeFileSync(p.credPath, credOf(`${n}-r${i}`, LOGIN, UNTIL + i * MIN))
                    await keep(quota(n))
                }
                let others = ['kept-live-credentials:e-only', 'kept-live-credentials:g-only']
                assert.deepEqual([slotTag('a'), backups()], n === 'a' ? ['a-r6', ['credentials:f-only', 'kept-credentials:a', ...others]] : ['a', ['credentials:f-only', ...others, 'kept-live-credentials:d-r6']], n)
            }
        })

        it('切換與輪換每次皆遭拒而使用中者連續換新六次(目標c可能過期; 所屬帳號b之槽位讀不到): 備份只留使用中者最新之一份, 不擠掉別的帳號之備份', async function() {
            for (let [label, owner, code, put] of [
                ['切換', 'd', 'SLOT_STALE', () => fs.writeFileSync(slotFp('c', 'meta.json'), JSON.stringify({ email: 'c@x.com', stale: true, staleAt: new Date().toISOString() }))],
                ['輪換', 'b', undefined, () => fs.writeFileSync(slotFp('b', '.claude.json'), '{broken')],
                ['切換', 'b', undefined, () => fs.writeFileSync(slotFp('b', '.credentials.json'), '{broken')],
            ]) {
                reset()
                put()
                putBackup('credentials', credOf('e-only', T + 3 * DAY))
                for (let i = 1; i <= 6; i++) {
                    fs.writeFileSync(p.credPath, credOf(`${owner}-r${i}`, LOGIN, UNTIL + i * MIN))
                    let { err } = await tell(label, owner)
                    assert.ok(err !== null && err.code === code, `${label} ${owner} ${i}: ${err}`)
                    assert.deepEqual([backups(), tagOf(read(p.credPath))], [['credentials:e-only', `credentials:${owner}-r${i}`], `${owner}-r${i}`], `${label} ${owner} ${i}`)
                }
            }
        })

        it('槽位原有憑證之備份(收錄、問不到而切換)於使用中者連續換新六次後, 同一次登入亦只留最新之一份, 不擠掉別的帳號之備份', async function() {
            for (let [label, name] of [['收錄', 'replaced-credentials'], ['切換', 'unconfirmed-credentials']]) {
                reset()
                putCred('b', 'b', LOGIN + MIN / 2) //另一帳號於半分鐘內登入: 每次皆須問
                putBackup(name, credOf('e-only', T + 3 * DAY))
                for (let i = 1; i <= 6; i++) {
                    fs.writeFileSync(p.credPath, credOf(`a-r${i}`, LOGIN, UNTIL + i * MIN))
                    putGc('a')
                    fs.rmSync(path.join(p.slotsRoot, '_active.json'), { force: true })
                    await tell(label, '')
                }
                assert.deepEqual([slotTag('a'), backups()], ['a-r6', [`${name}:e-only`, `${name}:a`, `${name}:a-r5`]], label)
            }
        })

        it('備份之取代, 全部憑證備份檔名一體適用: 同一次登入(登入期限完全相同)之較早者與相同者由新份取代; 較新者、差數秒者、別次登入者、沒有登入期限者、毀損者皆留', function() {
            let NAMES = ['credentials', 'kept-live-credentials', 'kept-credentials', 'replaced-credentials', 'slot-credentials', 'unconfirmed-credentials', 'renew-credentials']
            for (let name of NAMES) {
                let put = (text) => backupCred(p.slotsRoot, `${name}.json`, text)
                let only = () => backups().map((x) => x.replace(`${name}:`, ''))
                let step = (text) => {
                    put(text)
                    return only()
                }
                fs.rmSync(path.join(p.slotsRoot, '_backup'), { recursive: true, force: true })
                putBackup(name, credOf('e-only', LOGIN + 1), '01') //另一帳號, 登入期限只差1毫秒
                assert.deepEqual(step(credOf('d-r1', LOGIN, UNTIL)), ['e-only', 'd-r1'], name)
                assert.deepEqual(step(credOf('d-r2', LOGIN, UNTIL + MIN)), ['e-only', 'd-r2'], `${name}: 較早者由較新者取代`)
                assert.deepEqual(step(credOf('d-r1', LOGIN, UNTIL)), ['e-only', 'd-r2', 'd-r1'], `${name}: 較新者不被較早者取代`)
                assert.deepEqual(step(`\u{FEFF}${JSON.stringify({ ...JSON.parse(credOf('d-r2', LOGIN, UNTIL + MIN)), other: 1 })}`).length, 2, `${name}: 相同憑證而檔內他鍵不同, 有BOM`)

                fs.rmSync(path.join(p.slotsRoot, '_backup'), { recursive: true, force: true })
                putBackup(name, '{broken', '01')
                putBackup(name, credOf('d-r1', null, UNTIL), '02')
                assert.deepEqual(step(credOf('d-r2', null, UNTIL + MIN)), ['?', 'd-r1', 'd-r2'], `${name}: 沒有登入期限者無從認定`)
                assert.deepEqual(step('{broken'), ['d-r1', 'd-r2', '?'], `${name}: 毀損者只比原文`)
            }
        })

        it('維持: 使用中之檔換回同一次登入之較早憑證(如還原舊檔)者, 所屬帳號沒有槽位時照樣備份, 較新之備份不被取代', async function() {
            for (let [tag, until] of [['d-r1', 1], ['d-r2', 2], ['d-r1', 1]]) {
                fs.writeFileSync(p.credPath, credOf(tag, LOGIN, UNTIL + until * MIN))
                await keep(quota('d'))
            }
            assert.deepEqual(backups(), ['kept-live-credentials:d-r2', 'kept-live-credentials:d-r1'])
        })

        it('維持: 所屬帳號b之槽位由外部換新, 其後使用中者又換新: 前者不覆寫, 後者存回', async function() {
            let steps = []
            for (let [tag, until] of [['b-next', 30], ['b-later', 60]]) {
                putCred('b', tag, LOGIN, UNTIL + until * MIN)
                await keep(quota('b'))
                steps.push(slotTag('b'))
                fs.writeFileSync(p.credPath, credOf(`${tag}-renewed`, LOGIN, UNTIL + (until + 10) * MIN))
                await keep(quota('b'))
                steps.push(slotTag('b'))
            }
            assert.deepEqual([steps, backups()], [['b-next', 'b-next-renewed', 'b-later', 'b-later-renewed'], []])
        })
    })


    describe('拒絕與失敗', function() {

        it('切換: 目標c早已標記可能過期者, 先把使用中之登入存回所屬帳號之槽位(沒有槽位者備份)才拒絕, 錯誤帶出存於何處; 使用中之檔與目標不動', async function() {
            for (let [owner, how, slot, kept] of [
                ['b', 'they were saved to the slot of that account', 'b-live', ['kept-credentials:b']],
                ['d', 'they were kept in the _backup folder of the slots root (credentials.json.<time>.bak), because that account has no slot: sign in to it with claudeLogin to use it again', 'b', ['credentials:b-live']],
            ]) {
                reset()
                fs.writeFileSync(slotFp('c', 'meta.json'), JSON.stringify({ email: 'c@x.com', stale: true, staleAt: new Date().toISOString() }))
                await assert.rejects(switchClaude('c@x.com', { ...fx.opt, funGetQuota: quota(owner) }), {
                    code: 'SLOT_STALE',
                    warnings: [
                        'account switched outside this package (was a@x.com); the slot of a@x.com may be stale: sign it in again (claudeLogin)',
                        `the live credentials belong to ${owner}@x.com while the global config names a@x.com; ${how}; the credentials in the slot of the account in the global config were left as they are`,
                    ],
                }, owner)
                assert.deepEqual([slotTag('b'), backups(), slotTag('c'), tagOf(read(p.credPath)), JSON.parse(read(p.globalConfigPath)).oauthAccount.emailAddress], [slot, kept, 'c', 'b-live', 'a@x.com'], owner)
            }
        })

        it('未完成切換之標記毀損: 四條路徑皆必拒絕或不動作, 故不查詢使用中之權杖屬於誰(0次); 對照: 沒有標記者查1次', async function() {
            let name = ''
            let real = stub(fs, 'renameSync', (a, b) => {
                name = path.basename(b).startsWith('_switching-') ? path.basename(b) : name
                return real(a, b)
            })
            await PATHS['切換'].run('b')
            restore()
            for (let label of Object.keys(PATHS)) {
                for (let isBad of [false, true]) {
                    reset()
                    if (isBad) {
                        fs.writeFileSync(path.join(p.slotsRoot, name), '{broken')
                    }
                    let { r, err } = await tell(label, 'b')
                    let code = err?.code ?? r.action ?? ''
                    let wants = isBad ? { '維持': 'switch-incomplete', '輪換': 'switch-incomplete' }[label] ?? 'SWITCH_MARKER_UNREADABLE' : { '維持': 'done', '切換': '', '輪換': 'switched' }[label] ?? 'OWNER_MISMATCH'
                    assert.deepEqual([code, fx.asks.length], [wants, isBad ? 0 : 1], `${label} ${isBad}`)
                }
            }
        })

        it('輪換: 所選目標於判斷之後才被標記可能過期而改選他帳號, 前一次所存回與標記之警告不遺失', async function() {
            fx.putSlot('d', { accountUuid: undefined, refreshTokenExpiresAt: T + 16 * DAY })
            let q = quota('b')
            let funGetQuota = async (email, o) => {
                if (email === 'c@x.com') {
                    fs.writeFileSync(slotFp('c', 'meta.json'), JSON.stringify({ email, stale: true, staleAt: new Date().toISOString() }))
                }
                return q(email, o)
            }
            let r = await rotateClaude({ ...fx.opt, funGetQuota })
            assert.deepEqual([r.action, r.from, r.to, slotTag('b')], ['switched', 'b@x.com', 'd@x.com', 'b-live'])
            assert.deepEqual(r.warnings, [
                'account switched outside this package (was a@x.com); the slot of a@x.com may be stale: sign it in again (claudeLogin)',
                `${WHO}; they were saved to the slot of that account; the credentials in the slot of the account in the global config were left as they are`,
            ])
        })

        it('輪換之命令列: 因所屬帳號之槽位讀不到而失敗者, 警告(存於何處)一併印出; 常駐者交給onResult之結果亦帶', async function() {
            fs.writeFileSync(slotFp('b', 'meta.json'), 'x')
            let out = []
            let code = await runRotateCli([], { opt: { ...fx.opt, funGetQuota: quota('b') }, out: (s) => out.push(s), err: (s) => out.push(s) })
            assert.equal(code, 1)
            assert.match(out.join('\n'), /執行失敗: the slot of the account in use can not be read \(slot b@x\.com: can not parse meta\.json\): .*\n(?: {2}注意: .*\n)* {2}注意: the live credentials belong to b@x\.com while the global config names a@x\.com; they were kept in the _backup folder/)

            let watcher = null
            let r = await new Promise((resolve) => {
                watcher = startRotateClaude({ ...fx.opt, funGetQuota: quota('b'), intervalMs: 60000, onResult: resolve })
            })
            watcher.stop()
            await watcher.done
            assert.deepEqual([r.action, r.warnings.filter((x) => x.startsWith(`${WHO}; they were kept in the _backup folder`)).length], ['error', 1])
        })

        it('認不出使用中之登入屬於誰(全域設定沒有帳號, 亦查不到): 各路徑先備份再拒絕, 訊息一字不差, 重試不另增備份; 自動輪換於此之前即因沒有使用中帳號而不動作', async function() {
            putGc('')
            let before = ['a', 'b', 'c'].map(slotTag)
            for (let label of ['維持', '切換', '收錄', '切換', '維持']) {
                let { r, err } = await tell(label, '')
                assert.deepEqual([label === '維持' ? [r.action, r.reason] : err.message, backups(), ['a', 'b', 'c'].map(slotTag), tagOf(read(p.credPath))], [label === '維持' ? ['done', ''] : UNKNOWN, ['kept-live-credentials:b-live'], before, 'b-live'], label)
                if (label === '維持') { //結果另有一列, 呼叫端不必看警告文字即分得出; 其餘帳號照常
                    assert.ok(r.warnings.includes(UNKNOWN), label)
                    assert.deepEqual([r.accounts[0], r.accounts.slice(1).map((x) => [x.email, x.active, x.state])], [{ email: '', active: true, state: 'unknown', reason: UNKNOWN }, ['a', 'b', 'c'].map((n) => [`${n}@x.com`, false, 'valid'])], label)
                }
            }
            let r = await rotateClaude({ ...fx.opt, funGetQuota: quota('') })
            assert.deepEqual([r.action, r.reason, backups()], ['not-in-list', 'no active account', ['kept-live-credentials:b-live']])
        })

        it('認不出使用中之登入屬於誰, 而備份資料夾又寫不進去: 維持、切換、收錄之訊息寫明沒有留下備份(附代碼), 處置照寫; 使用中之檔與槽位不動', async function() {
            putGc('')
            fs.writeFileSync(path.join(p.slotsRoot, '_backup'), 'a file, not a folder')
            for (let label of ['維持', '切換', '收錄']) {
                let { r, err } = await tell(label, '')
                let text = label === '維持' ? r.warnings.find((x) => x.startsWith('can not identify')) : err.message
                assert.match(text, /^can not identify the live account; no copy of its credentials could be kept in the _backup folder of the slots root \(code [A-Z]+\)\. /, label)
                assert.ok(text.endsWith(UNKNOWN_TODO), `${label}: ${text}`)
                assert.deepEqual([['a', 'b', 'c'].map(slotTag), tagOf(read(p.credPath))], [['a', 'b', 'c'], 'b-live'], label)
            }
        })

        it('維持: 全域設定所記之a沒有槽位或其槽位讀不到者, 亦先認定使用中之登入屬於誰, 屬b即存回b之槽位, 屬a即備份; 尚無槽位根目錄者不為此建立', async function() {
            for (let [state, put] of [
                ['no-slot', () => fs.rmSync(slotDir('a'), { recursive: true })],
                ['unreadable', () => fs.writeFileSync(slotFp('a', 'meta.json'), '{broken')],
            ]) {
                for (let owner of ['b', 'a']) {
                    reset()
                    fs.writeFileSync(p.credPath, credOf(`${owner}-live`))
                    put()
                    let r = await keep(quota(owner))
                    assert.deepEqual([slotTag('b'), backups()], owner === 'b' ? ['b-live', ['kept-credentials:b']] : ['b', ['kept-live-credentials:a-live']], `${state} ${owner}`)
                    assert.equal(r.warnings.filter((x) => x.startsWith(`${WHO}; they were saved to the slot of that account`)).length, owner === 'b' ? 1 : 0, `${state} ${owner}`)
                }
            }

            reset()
            fs.rmSync(p.slotsRoot, { recursive: true })
            await keep(quota('a'), false)
            assert.deepEqual([fs.existsSync(p.slotsRoot), fx.asks.length], [false, 0])
        })

        it('維持: 寫入所屬帳號b之槽位失敗, 結果與日誌指名b, 不指名全域設定所記之a', async function() {
            let real = stub(fs, 'renameSync', (a, b) => {
                if (path.resolve(b) === path.resolve(slotFp('b'))) {
                    throw sysErr('ENOSPC')
                }
                return real(a, b)
            })
            let r = await keep(quota('b'))
            restore()
            assert.deepEqual([r.accounts.find((x) => x.email === 'a@x.com').state, slotTag('b')], ['failed', 'b'])
            assert.match(logText(), /維持登入: 存回 b@x\.com 未成\(/)
            assert.doesNotMatch(logText(), /存回 a@x\.com/)
        })

        it('收錄: a之槽位之帳號資訊毀損者, 所存憑證較舊即重建; 較新者不覆寫, 備份使用中者而拒絕, 處置為重新登入', async function() {
            for (let [tag, until, after] of [['a-old', UNTIL - MIN, 'a-live'], ['a-next', UNTIL + MIN, 'a-next']]) {
                reset()
                fs.writeFileSync(p.credPath, credOf('a-live'))
                putCred('a', tag, LOGIN, until)
                fs.writeFileSync(slotFp('a', '.claude.json'), '{broken')
                let { r, err } = await tell('收錄', 'a')
                assert.deepEqual([r?.email, err?.message, slotTag('a'), backups()], tag === 'a-old'
                    ? ['a@x.com', undefined, after, ['replaced-credentials:a-old']]
                    : [undefined, 'the slot of the account in use can not be read (slot a@x.com: can not parse .claude.json): a copy of its credentials was kept in the _backup folder of the slots root (kept-live-credentials.json.<time>.bak); sign in to a@x.com again with claudeLogin, then capture again', after, ['kept-live-credentials:a-live']], tag)
            }
        })

        it('收錄: a之槽位所存者較新者不覆寫, 結果帶slotKept並警告; 其「可能過期」標記照舊', async function() {
            for (let [tag, login, until, why] of [['a-next', LOGIN, UNTIL + 1, 'already holds newer credentials of the login in use'], ['a-again', LOGIN + 2 * DAY, UNTIL - 1, 'holds a newer login than the one in use']]) {
                reset()
                fs.writeFileSync(p.credPath, credOf('a-live'))
                putCred('a', tag, login, until)
                let r = await captureClaude({ ...fx.opt, funGetQuota: quota('a') })
                assert.deepEqual([r.email, r.slotKept, r.warnings, slotTag('a'), backups()], ['a@x.com', true, [`the slot of a@x.com ${why}, so the slot was left as it is`], tag, []])
            }
            fs.writeFileSync(p.credPath, credOf('a-renewed', LOGIN + 2 * DAY, UNTIL + MIN))
            let r = await captureClaude({ ...fx.opt, funGetQuota: quota('a') })
            assert.deepEqual([Object.hasOwn(r, 'slotKept'), r.warnings, slotTag('a')], [false, [], 'a-renewed'])
            assert.deepEqual((await listClaude(fx.opt)).map((x) => [x.email, x.active]), [['a@x.com', true], ['b@x.com', false], ['c@x.com', false]])
        })
    })

})
