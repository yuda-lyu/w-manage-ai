import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import assert from 'assert/strict'
import WManageAi from '../src/WManageAi.mjs'
import { getClaudePaths } from '../src/claudePaths.mjs'
import { recordKey } from '../src/claudeActive.mjs'
import { writeMarker } from '../src/claudeOwner.mjs'
import { keepWith } from '../src/claudeKeep.mjs'
import { runListCli } from '../src/cliList.mjs'
import { runSwitchCli } from '../src/cliSwitch.mjs'
import { createFixture, cred, profile, win } from './tools/claudeFixture.mjs'
import { createClaudeStub } from './tools/claudeStub.mjs'


//同一帳號(accountUuid相同)而其email已改者: 收錄、維持、切換、列表、輪換、getActiveClaude皆當成同一帳號, 名稱一律為槽位夾名(R19)
//情境: 帳號A原為a@x.com(槽位夾a@x.com), 其後email改為b@x.com而accountUuid不變(uuid-a), Claude Code已把全域設定更新為新email; 另一帳號B可能先後用過b@x.com(槽位夾b@x.com, uuid-b)
//真實之憑證檔不帶accountUuid(只有帳號資訊有), 故各案除帶者外另以不帶者各跑一次


let { captureClaude, listClaude, switchClaude, rotateClaude, getActiveClaude } = WManageAi

let FILES = ['.credentials.json', '.claude.json', 'meta.json']
let NEW_A = { emailAddress: 'b@x.com', accountUuid: 'uuid-a' }
let noId = (mail) => ({ emailAddress: `${mail}@x.com` })

let fx = null
let p = null
let read = (fp) => fs.readFileSync(fp, 'utf8')
let slotDir = (n) => path.join(p.slotsRoot, `${n}@x.com`)
let slotFp = (n, file = '.credentials.json') => path.join(slotDir(n), file)
let slotTexts = (n) => FILES.map((f) => (fs.existsSync(slotFp(n, f)) ? read(slotFp(n, f)) : null))
let tokenIn = (fp) => JSON.parse(read(fp)).claudeAiOauth.refreshToken.replace('fake-rt-', '')
let slotTag = (n) => tokenIn(slotFp(n))
let slotOauth = (n) => JSON.parse(read(slotFp(n, '.claude.json'))).oauthAccount
let slotNames = () => fs.readdirSync(p.slotsRoot).filter((n) => !n.startsWith('_')).sort()
let metaOf = (n) => (fs.existsSync(slotFp(n, 'meta.json')) ? JSON.parse(read(slotFp(n, 'meta.json'))) : {})
let config = () => JSON.parse(read(p.globalConfigPath)).oauthAccount
let logText = () => (fs.existsSync(path.join(p.slotsRoot, '_switch.log')) ? read(path.join(p.slotsRoot, '_switch.log')) : '')

//put, 一個槽位; uuid為憑證是否帶accountUuid, oauth為帳號資訊
let put = (n, uuid, oauth = profile(n), tag = n) => {
    fs.mkdirSync(slotDir(n), { recursive: true })
    fs.writeFileSync(slotFp(n), cred(tag, { accountUuid: uuid ? oauth.accountUuid : undefined }))
    fs.writeFileSync(slotFp(n, '.claude.json'), JSON.stringify({ oauthAccount: oauth }))
}
let putConfig = (oauth) => fs.writeFileSync(p.globalConfigPath, JSON.stringify(oauth === null ? { k: 1 } : { k: 1, oauthAccount: oauth }, null, 2))
let putLive = (tag, uuid, oauth) => {
    fs.mkdirSync(p.configDir, { recursive: true })
    fs.writeFileSync(p.credPath, cred(tag, { accountUuid: uuid ? `uuid-${tag[0]}` : undefined }))
    putConfig(oauth)
}

//reset, 起始狀態: slots為各槽位之字母, 使用中為A之較新憑證(a9, 同一次登入之換發), 全域設定記其新email
let reset = (uuid, slots) => {
    fs.rmSync(p.slotsRoot, { recursive: true, force: true })
    for (let n of slots) {
        put(n, uuid)
    }
    putLive('a9', uuid, NEW_A)
    fx.asks.length = 0
}
let age = () => {
    for (let fp of [p.credPath, p.globalConfigPath]) {
        let t = new Date(Date.now() - 120000)
        fs.utimesSync(fp, t, t)
    }
}

//service, 服務端之替身, 行為同getQuotaClaude: 額度依設定夾之帳號檔回報其email(與所問者不同者由呼叫端判為account-mismatch); 問權杖屬於誰(useProfile)者依權杖回答該帳號現在之email. used為各帳號(字母)之用量
let MAIL = { a: 'b@x.com', b: 'b-new@x.com', c: 'c@x.com', d: 'd@x.com', z: 'a@x.com' }
let service = (used = {}) => async (email, o = {}) => {
    let dir = o.configDir ?? p.configDir
    let isLive = path.resolve(dir) === path.resolve(p.configDir)
    let tag = tokenIn(isLive ? p.credPath : path.join(dir, '.credentials.json'))[0]
    fx.asks.push([email, isLive ? 'live' : path.basename(dir)])
    if (o.useProfile) {
        return { ok: true, email: MAIL[tag], windows: [] }
    }
    let oa = JSON.parse(read(isLive ? p.globalConfigPath : path.join(dir, '.claude.json'))).oauthAccount
    return { ok: true, email: oa.emailAddress, windows: [win(used[tag] ?? 1)] }
}
let opt = (used) => ({ ...fx.opt, funGetQuota: service(used) })
let keepNow = (exe = process.execPath) => keepWith({ p, getExe: () => exe, funGetQuota: service(), switchLog: path.join(p.slotsRoot, '_switch.log'), yieldMs: 0, exec: { listProcess: async () => [] } })
let keep = (exe) => {
    age()
    return keepNow(exe)
}
//putRecord, 一個設定資料夾(以其憑證檔識別)之使用中帳號紀錄, 於一小時前記下
let putRecord = (credPath, { emailAddress, accountUuid }) => fs.writeFileSync(path.join(p.slotsRoot, '_active.json'), JSON.stringify({ [recordKey({ credPath })]: { email: emailAddress, accountUuid, at: new Date(Date.now() - 3600000).toISOString(), id: 'x' } }))
let brief = (r) => r.accounts.map((a) => `${a.email[0]}${a.active ? '*' : ''}:${a.state}`).join(' ')
let forUuid = async (fn) => {
    for (let uuid of [false, true]) {
        await fn(uuid, `憑證${uuid ? '帶' : '不帶'}accountUuid`)
    }
}


describe('unit-claudeSlots', function() {
    this.timeout(120000)

    beforeEach(function() {
        fx = createFixture('claudeslots')
        p = getClaudePaths(fx.opt)
    })

    afterEach(function() {
        fx.cleanup()
    })


    describe('帳號之email已改(accountUuid不變)', function() {

        it('收錄: 存入該帳號原有之槽位, 不寫入另一帳號而夾名恰為新email之槽位, 亦不另建槽位', async function() {
            await forUuid(async (uuid, label) => {
                for (let slots of [['a', 'b'], ['a']]) {
                    reset(uuid, slots)
                    let b0 = slotTexts('b')
                    let r = await captureClaude(opt())
                    assert.deepEqual([r.email, r.slotDir, r.warnings, fx.asks.length], ['a@x.com', slotDir('a'), [], 0], `${label} ${slots}`)
                    assert.deepEqual([slotTag('a'), slotOauth('a'), slotTexts('b'), slotNames()], ['a9', NEW_A, b0, slots.map((n) => `${n}@x.com`)], `${label} ${slots}`)
                }
            })
        })

        it('維持: 該列為槽位夾名, 較新之憑證存回原有槽位, 其後為已是最新; 不警告屬於另一帳號, 不另建槽位, 另一帳號之槽位不動', async function() {
            await forUuid(async (uuid, label) => {
                for (let slots of [['a', 'c'], ['a', 'b', 'c']]) {
                    reset(uuid, slots)
                    let rest = slots.filter((n) => n !== 'a')
                    let others = rest.map(slotTexts)
                    let idle = rest.map((n) => ` ${n}:valid`).join('')
                    let r1 = await keep()
                    assert.deepEqual([brief(r1), r1.warnings, slotTag('a')], [`a*:saved${idle}`, [], 'a9'], `${label} ${slots}`)
                    let r2 = await keep()
                    assert.deepEqual([brief(r2), r2.warnings, fx.asks], [`a*:current${idle}`, [], []], `${label} ${slots}`)
                    assert.deepEqual([slotNames(), rest.map(slotTexts)], [slots.map((n) => `${n}@x.com`), others], `${label} ${slots}`)
                }
            })
        })

        it('維持: 共用槽位根之其他設定資料夾正在使用該帳號(紀錄為其新email)者, 原有槽位不換新', async function() {
            reset(false, ['a', 'c'])
            putLive('c9', false, profile('c'))
            fs.writeFileSync(slotFp('a'), cred('a', { accountUuid: undefined, expiresAt: Date.now() - 1000 }))
            let other = path.join(p.configDir, '..', 'other', '.credentials.json')
            fs.mkdirSync(path.dirname(other))
            fs.writeFileSync(other, cred('e', { accountUuid: undefined })) //另一次登入: 權杖與登入期限皆與該槽位不同
            putRecord(other, NEW_A)
            assert.equal(brief(await keep()), 'a:in-use c*:saved')
        })

        it('維持: 全域設定剛更新為新email而憑證已靜止者, 帳號與紀錄相同, 不算尚未靜止', async function() {
            reset(false, ['a'])
            putRecord(p.credPath, profile('a'))
            age()
            putConfig(NEW_A)
            assert.equal(brief(await keepNow()), 'a*:saved')
        })

        it('切換: 切離者存回原有槽位; 以夾名或新email(槽位已記下, 或只有全域設定記著)指定皆為該帳號, 不必重新登入', async function() {
            await forUuid(async (uuid, label) => {
                for (let email of ['a@x.com', 'b@x.com', ' B@X.com ']) {
                    reset(uuid, ['a', 'c'])
                    let r = await switchClaude(email, opt())
                    assert.deepEqual([r.from, r.to, r.already, r.warnings, slotTag('a')], ['a@x.com', 'a@x.com', true, [], 'a9'], `${label} ${email} 已在使用`)
                    reset(uuid, ['a', 'c'])
                    r = await switchClaude('c@x.com', opt())
                    assert.deepEqual([r.from, r.to, r.warnings, slotTag('a'), slotOauth('a')], ['a@x.com', 'c@x.com', [], 'a9', NEW_A], `${label} ${email} 切離`)
                    r = await switchClaude(email, opt())
                    assert.deepEqual([r.from, r.to, r.already, r.warnings], ['c@x.com', 'a@x.com', false, []], `${label} ${email} 切回`)
                    assert.deepEqual([tokenIn(p.credPath), config(), slotNames()], ['a9', NEW_A, ['a@x.com', 'c@x.com']], `${label} ${email} 切回後`)
                    assert.deepEqual([await getActiveClaude(fx.opt), (await listClaude(opt())).map((x) => [x.email, x.active, x.stale])], ['a@x.com', [['a@x.com', true, undefined], ['c@x.com', false, undefined]]], `${label} ${email} 其後`)
                }
            })
        })

        it('切換之目標: 先比對夾名; 比不到而恰有一個槽位之帳號資訊記有該email者對到該槽位; 沒有或不只一個者為找不到, 不動任何檔', async function() {
            await forUuid(async (uuid, label) => {
                let at = async (slots) => {
                    fs.rmSync(p.slotsRoot, { recursive: true, force: true })
                    for (let [n, mail] of Object.entries(slots)) {
                        put(n, uuid, { ...profile(n), emailAddress: `${mail}@x.com` })
                    }
                    putLive('c9', uuid, profile('c'))
                    let before = [read(p.credPath), read(p.globalConfigPath), Object.keys(slots).map(slotTexts)]
                    try {
                        return (await switchClaude('b@x.com', opt())).to
                    }
                    catch (err) {
                        assert.deepEqual([read(p.credPath), read(p.globalConfigPath), Object.keys(slots).map(slotTexts)], before, label)
                        return err.message
                    }
                }
                let none = 'target account not found in slots: run claudeLogin b@x.com to add it first'
                assert.equal(await at({ c: 'c', a: 'b', b: 'b' }), 'b@x.com', label)
                assert.equal(await at({ c: 'c', a: 'b', b: 'z' }), 'b@x.com', label)
                assert.equal(await at({ c: 'c', a: 'b' }), 'a@x.com', label)
                assert.equal(await at({ c: 'c', a: 'b', d: 'b' }), none, label)
                assert.equal(await at({ c: 'c', a: 'a' }), none, label)
            })
        })

        it('expectFrom: 使用中帳號之夾名與其新email皆為相符; 另一帳號之槽位夾名者不符, 不切換', async function() {
            await forUuid(async (uuid, label) => {
                for (let [slots, expectFrom, changed] of [[['a', 'c'], 'a@x.com', false], [['a', 'c'], 'b@x.com', false], [['a', 'b', 'c'], 'a@x.com', false], [['a', 'b', 'c'], 'b@x.com', true]]) {
                    reset(uuid, slots)
                    let r = await switchClaude('c@x.com', { ...opt(), expectFrom })
                    assert.deepEqual([r.from, r.changed, tokenIn(p.credPath)], ['a@x.com', changed, changed ? 'a9' : 'c'], `${label} ${slots} ${expectFrom}`)
                }
                //只有A之槽位記有該email, 而它是另一帳號之夾名者: 仍以夾名為準
                reset(uuid, ['c'])
                put('a', uuid, NEW_A)
                put('b', uuid, { emailAddress: MAIL.b, accountUuid: 'uuid-b' })
                assert.equal((await switchClaude('c@x.com', { ...opt(), expectFrom: 'b@x.com' })).changed, true, label)
            })
        })

        it('列表與getActiveClaude: 使用中者為原有槽位之列, 不因另一帳號之槽位夾名恰為新email而認錯; 額度以該帳號現在之email查詢, 查得到', async function() {
            await forUuid(async (uuid, label) => {
                for (let slots of [['a', 'c'], ['a', 'b', 'c']]) {
                    reset(uuid, slots)
                    assert.equal(await getActiveClaude(fx.opt), 'a@x.com', label)
                    let rows = await listClaude({ ...opt({ a: 40, c: 5 }), withQuota: true })
                    assert.deepEqual(rows.map((r) => [r.email, r.active, r.quotaState]), slots.map((n) => [`${n}@x.com`, n === 'a', 'ok']), label)
                    assert.deepEqual(fx.asks.map(([email, dir]) => `${dir}:${email}`), ['live:b@x.com', ...slots.filter((n) => n !== 'a').map((n) => `${n}@x.com:${n}@x.com`)], label)
                    //切離後該帳號以槽位所記之email查詢
                    await switchClaude('c@x.com', opt())
                    fx.asks.length = 0
                    rows = await listClaude({ ...opt({ a: 40 }), withQuota: true })
                    assert.deepEqual([rows[0].email, rows[0].active, rows[0].quotaState, rows[0].quota.windows[0].usedPercent, fx.asks[0]], ['a@x.com', false, 'ok', 40, ['b@x.com', 'a@x.com']], label)
                }
            })
        })

        it('輪換: 切離與換回皆以槽位夾名回報, 額度查得到; emails可給夾名或新email, 指同一帳號者只算一個', async function() {
            await forUuid(async (uuid, label) => {
                for (let emails of [undefined, ['a@x.com', 'c@x.com'], ['b@x.com', 'c@x.com'], ['b@x.com', 'a@x.com', 'c@x.com']]) {
                    reset(uuid, ['a', 'c'])
                    await keep() //槽位記下新email
                    let r = await rotateClaude({ ...opt({ a: 100, c: 1 }), emails })
                    assert.deepEqual([r.action, r.from, r.to, r.usedPercent, r.warnings], ['switched', 'a@x.com', 'c@x.com', 100, []], `${label} ${emails}`)
                    fs.rmSync(path.join(p.slotsRoot, '_rotate.json'), { force: true })
                    r = await rotateClaude({ ...opt({ a: 1, c: 100 }), emails })
                    assert.deepEqual([r.action, r.from, r.to, r.candidates], ['switched', 'c@x.com', 'a@x.com', [{ email: 'a@x.com', state: 'ok', usedPercent: 1 }]], `${label} ${emails}`)
                }
                reset(uuid, ['a', 'c'])
                await keep()
                let r = await rotateClaude({ ...opt({ a: 100, c: 1 }), emails: ['a@x.com', 'b@x.com'] })
                assert.deepEqual([r.action, r.accounts, r.slots], ['single', 1, 1], label)
                await assert.rejects(rotateClaude({ ...opt(), emails: ['b@x.com', 'z@x.com'] }), (err) => err.missing.join() === 'z@x.com')
            })
        })

        it('於本套件以外切離者, 標記其原有槽位可能過期, 不標記另一帳號而夾名恰為新email之槽位', async function() {
            await forUuid(async (uuid, label) => {
                for (let slots of [['a', 'c'], ['a', 'b', 'c']]) {
                    reset(uuid, slots)
                    await listClaude(opt()) //記下使用中帳號
                    putLive('c', uuid, profile('c')) //兩份檔皆換為c
                    let rows = await listClaude(opt())
                    assert.deepEqual(rows.map((r) => [r.email, r.active, r.stale === true]), slots.map((n) => [`${n}@x.com`, n === 'c', n === 'a']), `${label} ${slots} 兩份檔皆換`)
                    assert.match(logText(), /account switched outside this package \(was a@x\.com\); the slot of a@x\.com may be stale/)

                    reset(uuid, slots)
                    await listClaude(opt())
                    putLive('c', false, NEW_A) //只有憑證換為c(登入時兩份檔各自寫入)
                    let r = await keep()
                    assert.deepEqual([brief(r).split(' ')[0], r.accounts[0].stale], ['a*:saved', true], `${label} ${slots} 只換憑證`)
                    assert.deepEqual(slots.map((n) => metaOf(n).stale === true), slots.map((n) => n === 'a'), `${label} ${slots} 只換憑證`)
                    assert.ok(r.warnings.some((w) => w.startsWith('the live credentials belong to c@x.com while the global config names a@x.com')), `${label} ${r.warnings}`)
                }
            })
        })

        it('問得使用中之登入屬於誰(服務端答現在之email): 答案為全域設定所記之新email者即該帳號; 為槽位所記者即該槽位之帳號, 夾名恰為該email而屬另一帳號者不算; 分不出者先備份再拒絕, 不寫入任何槽位', async function() {
            //另一次登入(期限不同), 離線佐證不了而須問
            reset(false, ['a', 'b', 'c'])
            fs.writeFileSync(p.credPath, cred('a9', { accountUuid: undefined, refreshTokenExpiresAt: Date.now() + 20 * 86400000 }))
            let b0 = slotTexts('b')
            let r = await captureClaude(opt())
            assert.deepEqual([r.email, r.warnings, fx.asks.length, slotTag('a'), slotTexts('b')], ['a@x.com', [], 1, 'a9', b0])

            //全域設定為c而使用中屬A(服務端答b@x.com)
            let NEW_B = { emailAddress: 'b-new@x.com', accountUuid: 'uuid-b' }
            putConfig(profile('c'))
            fs.writeFileSync(p.credPath, cred('a8', { accountUuid: undefined, refreshTokenExpiresAt: Date.now() + 25 * 86400000 }))
            let copies = () => fs.readdirSync(path.join(p.slotsRoot, '_backup')).filter((n) => n.startsWith('kept-live-credentials.json.')).map((n) => tokenIn(path.join(p.slotsRoot, '_backup', n)))
            //依序: 兩個槽位皆記有該email; 只有同名之夾而其所記已是另一email; 同上而該夾正是全域設定所記之帳號(名稱相同, 不得當成同一帳號)
            for (let [inA, inB, oauth, message] of [
                [NEW_A, profile('b'), profile('c'), /^Error: the live credentials belong to b@x\.com while the global config names c@x\.com, .*because that account has no slot; /],
                [profile('a'), NEW_B, profile('c'), /^Error: the live credentials belong to b@x\.com while the global config names c@x\.com, .*because that account has no slot; /],
                [profile('a'), NEW_B, NEW_B, /^Error: can not identify the live account; a copy of its credentials was kept/],
            ]) {
                put('a', false, inA)
                put('b', false, inB)
                putConfig(oauth)
                fs.rmSync(path.join(p.slotsRoot, '_backup'), { recursive: true, force: true })
                let before = ['a', 'b', 'c'].map((n) => slotTexts(n).slice(0, 2))
                await assert.rejects(captureClaude(opt()), message)
                assert.deepEqual([['a', 'b', 'c'].map((n) => slotTexts(n).slice(0, 2)), copies()], [before, ['a8']])
            }
            putConfig(profile('c'))
            put('a', false, NEW_A)
            put('b', false, NEW_B)
            await assert.rejects(captureClaude(opt()), (err) => err.code === 'OWNER_MISMATCH' && err.message.startsWith('the live credentials belong to a@x.com while the global config names c@x.com'))
            assert.deepEqual([slotTag('a'), slotTag('b'), slotOauth('b'), slotTag('c')], ['a8', 'b', NEW_B, 'c'])
        })

        it('未完成切換之標記毀損而拒絕切換: 一併備份者為該帳號原有槽位之憑證, 不是夾名恰為新email之槽位', async function() {
            reset(false, ['a', 'b', 'c'])
            writeMarker(p, 'not json')
            await assert.rejects(switchClaude('c@x.com', opt()), { code: 'SWITCH_MARKER_UNREADABLE' })
            let dir = path.join(p.slotsRoot, '_backup')
            assert.deepEqual(fs.readdirSync(dir).filter((n) => n.startsWith('slot-credentials.json.')).map((n) => tokenIn(path.join(dir, n))), ['a'])
        })

        it('使用中之登入已被清空: 列表與維持指明原有槽位可切換過去, 命令列以新email切換即恢復(本機只有該帳號可用亦同)', async function() {
            await forUuid(async (uuid, label) => {
                reset(uuid, ['a'])
                await keep()
                fs.writeFileSync(p.credPath, '{}')
                let rows = await listClaude(opt())
                assert.deepEqual(rows.map((r) => [r.email, r.active, r.signedOut, r.slotState]), [['a@x.com', false, true, 'usable']], label)
                let r = await keep()
                assert.deepEqual([brief(r), r.accounts[0].slot.state], ['a*:relogin', 'usable'], label)
                let out = []
                let code = await runSwitchCli(['b@x.com'], { opt: opt(), out: (s) => out.push(s), err: (s) => out.push(s), observeMs: 10, env: {} })
                assert.deepEqual([code, out[0]], [0, '已切換: (無) -> a@x.com'], `${label} ${out.join('\n')}`)
                assert.ok(out.some((s) => s.endsWith('後全域設定之帳號: a@x.com')), `${label} ${out.join('\n')}`)
                assert.equal(tokenIn(p.credPath), 'a9', label)
                out = []
                await runListCli([], { opt: opt(), out: (s) => out.push(s), err: (s) => out.push(s) })
                assert.ok(out[0].startsWith('* a@x.com'), out[0])
            })
        })

        it('槽位讀不到而其帳號資訊仍可讀者亦認得: 收錄重建原有槽位, 不另建', async function() {
            await forUuid(async (uuid, label) => {
                for (let [file, text] of [['meta.json', 'not json'], ['.credentials.json', 'not json']]) {
                    reset(uuid, ['a', 'c'])
                    fs.writeFileSync(slotFp('a', file), text)
                    let r = await captureClaude(opt())
                    assert.deepEqual([r.email, slotTag('a'), slotNames()], ['a@x.com', 'a9', ['a@x.com', 'c@x.com']], `${label} ${file}`)
                }
            })
        })

        it('先前已有兩個槽位屬同一帳號(舊版以新email另建)者: 各路徑名稱一致, 依序取權杖、登入與使用中相同者, 皆同或皆不同者取夾名為現在之email者', async function() {
            await forUuid(async (uuid, label) => {
                for (let [liveTag, tags, name] of [['a9', { a: 'a', b: 'a9' }, 'b'], ['a9', { a: 'a9', b: 'b' }, 'a'], ['a9', { a: 'a9', b: 'a' }, 'a'], ['a9', { a: 'a9', b: 'a9' }, 'b'], ['a9', { a: 'a', b: 'b' }, 'a'], ['a9', { a: 'e', b: 'f' }, 'b'], ['a9', { a: 'a', b: 'a' }, 'b']]) {
                    let at = `${label} ${JSON.stringify(tags)}`
                    reset(uuid, ['c'])
                    put('a', uuid, profile('a'), tags.a)
                    put('b', uuid, NEW_A, tags.b)
                    assert.equal(liveTag, tokenIn(p.credPath))
                    let email = `${name}@x.com`
                    assert.equal(await getActiveClaude(fx.opt), email, at)
                    assert.deepEqual((await listClaude(opt())).filter((r) => r.active).map((r) => r.email), [email], at)
                    let k = await keep()
                    assert.deepEqual([k.accounts.filter((a) => a.active).map((a) => [a.email, a.state === 'failed']), k.warnings], [[[email, false]], []], at) //另一槽位存有同一份者不算屬於另一帳號
                    assert.equal((await captureClaude(opt())).email, email, at)
                    assert.equal((await switchClaude('c@x.com', opt())).from, email, at)
                }
            })
            //登入皆不同者: 先取所記之email為現在者, 其次夾名為現在之email者
            for (let [slots, email] of [[{ a: profile('a'), d: NEW_A }, 'd@x.com'], [{ a: NEW_A, b: NEW_A }, 'b@x.com']]) {
                reset(false, ['c'])
                Object.entries(slots).forEach(([n, oauth], i) => put(n, false, oauth, 'ef'[i]))
                assert.equal(await getActiveClaude(fx.opt), email)
            }
        })
    })


    it('守門: 帳號之名稱只由accountOf一處推得, 其他原始碼取帳號資訊之email者只限下列用途', function() {
        //USES, 各檔取帳號資訊之email之處數(不計註解): 皆不是帳號之名稱. 新增一處者先確認應否改由accountOf取得
        let USES = {
            'claudeAccounts.mjs': 4, //額度以現在之email查詢(listClaude、readActive), 切換後之使用中帳號紀錄, 登入後不能當帳號名稱者之訊息
            'claudeActive.mjs': 2, //使用中帳號紀錄(記全域設定之email)之寫入與還原
            'claudeIdle.mjs': 1, //使用中帳號之額度以現在之email查詢(openClaudeIdle)
            'claudeLiveOwner.mjs': 1, //服務端所答之email是否即全域設定所記者
            'claudeOwner.mjs': 4, //全域設定有沒有帳號資訊, 所記者是否合email之形狀, 切換標記之from(只供比對全域設定其後是否改過)
            'claudeSlots.mjs': 5, //profileEmail之定義, mailOf, isProfileOf, accountOf, targetOf
            'claudeSlotsLock.mjs': 1, //未完成換新之紀錄之形狀
            'claudeStore.mjs': 6, //可否當槽位名(hasProfile與訊息), 夾名不是email之槽位(其名稱與不合規則者), isOwnCred, meta.json
            'cliSwitch.mjs': 1, //全域設定有沒有帳號資訊
        }
        let dir = fileURLToPath(new URL('../src/', import.meta.url))
        let codes = Object.fromEntries(fs.readdirSync(dir).filter((n) => n.endsWith('.mjs')).map((n) => [n, read(path.join(dir, n)).split('\n').filter((line) => !/^\s*(?:\/\/|\/?\*)/.test(line)).map((line) => line.replace(/ \/\/.*$/, '')).join('\n')]))
        let count = (re) => Object.fromEntries(Object.entries(codes).map(([n, code]) => [n, (code.match(re) ?? []).length]).filter(([, k]) => k > 0))
        assert.deepEqual(count(/\bfunction accountOf\b|\baccountOf =/g), { 'claudeSlots.mjs': 1 })
        assert.deepEqual(count(/^.*(?:\bemailAddress\b|\bprofileEmail\().*$/gm), USES)
    })


    describe('任一方沒有accountUuid', function() {

        it('全域設定沒有而憑證自帶者: 以憑證之識別為準, 該email之槽位屬另一帳號者不寫入, 亦不算使用中', async function() {
            reset(true, ['a', 'c'])
            putLive('z1', true, { emailAddress: 'a@x.com' }) //帳號Z現用A之舊email
            let a0 = slotTexts('a')
            let r = await keep()
            assert.deepEqual([brief(r), r.accounts.find((x) => x.active).reason], ['a*:failed c:valid', 'the slot of this email belongs to another account'])
            assert.deepEqual(slotTexts('a'), a0)
            assert.deepEqual((await listClaude(opt())).map((x) => x.active), [false, false])
            //全域設定亦有識別而與憑證不合者(登入進行中)同: 列表之使用中者為憑證所屬者
            put('z', true)
            putConfig(profile('a'))
            assert.deepEqual((await listClaude(opt())).filter((x) => x.active).map((x) => x.email), ['z@x.com'])
        })

        it('槽位所記之email與夾名不同者: 切換過去後不算又切換一次, 維持換新後仍為同一帳號', async function() {
            reset(false, ['c'])
            put('a', false, noId('b'))
            putLive('c9', false, profile('c'))
            assert.equal((await switchClaude('a@x.com', opt())).to, 'a@x.com')
            assert.deepEqual((await listClaude(opt())).map((x) => [x.email, x.active, x.stale]), [['a@x.com', true, undefined], ['c@x.com', false, undefined]])
            //換新
            reset(false, ['c'])
            put('a', false, noId('b'))
            fs.writeFileSync(slotFp('a'), cred('a', { accountUuid: undefined, expiresAt: Date.now() - 1000 }))
            putLive('c9', false, profile('c'))
            assert.equal(brief(await keep(createClaudeStub(path.dirname(p.configDir)).exe)), 'a:renewed c*:saved')
        })

        it('照email判定: 槽位所記或夾名為全域設定之email者即該帳號, 否則為另一個尚無槽位之帳號', async function() {
            for (let [oauth, slotAuth, email, made] of [
                [noId('b'), profile('a'), 'b@x.com', true], //全域設定沒有
                [NEW_A, noId('a'), 'b@x.com', true], //槽位沒有
                [noId('b'), noId('a'), 'b@x.com', true], //皆沒有
                [noId('a'), profile('a'), 'a@x.com', false],
                [profile('a'), noId('a'), 'a@x.com', false],
                [noId('b'), NEW_A, 'a@x.com', false], //槽位已記下新email
                [noId('a'), NEW_A, 'a@x.com', false], //同上而全域設定仍為舊email(夾名)
                [noId('a'), noId('b'), 'a@x.com', false],
                [NEW_A, noId('b'), 'a@x.com', false],
            ]) {
                let label = JSON.stringify([oauth, slotAuth])
                reset(false, ['c'])
                put('a', false, slotAuth)
                fs.writeFileSync(slotFp('a'), cred('a', { accountUuid: undefined }))
                putConfig(oauth)
                assert.equal(await getActiveClaude(fx.opt), email, label)
                assert.deepEqual((await listClaude(opt())).filter((x) => x.active).map((x) => x.email), made ? [] : [email], label)
                fs.writeFileSync(p.credPath, cred('a9', { accountUuid: undefined, refreshTokenExpiresAt: Date.now() + 20 * 86400000 }))
                let r = await captureClaude({ ...fx.opt, funGetQuota: async () => ({ ok: true, email: oauth.emailAddress, windows: [] }) })
                assert.deepEqual([r.email, slotNames().includes('b@x.com')], [email, made], label)
            }
        })
    })
})
