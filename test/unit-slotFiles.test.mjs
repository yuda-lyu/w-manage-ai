import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import assert from 'assert/strict'
import WManageAi from '../src/WManageAi.mjs'
import { writeSlot } from '../src/claudeStore.mjs'
import { runListCli } from '../src/cliList.mjs'
import { createFixture, cred, profile, win } from './tools/claudeFixture.mjs'
import { sysErr, createStubs } from './tools/faultFixture.mjs'


//槽位內任一檔毀損(不是合法JSON, 或內容不是物件, 如null)時之行為: 收錄不受影響並可修復自己之槽位, 列表標為讀不到而不使整份失敗; 切換只須目標與使用中帳號之槽位可讀, 否則以帶槽位名之固定訊息拒絕而不動使用中之檔, 其餘槽位讀不到者為警告; 皆不外洩原始錯誤
//全程用假憑證與暫存資料夾


let { captureClaude, listClaude, switchClaude, rotateClaude, getActiveClaude } = WManageAi

let FILES = ['.credentials.json', '.claude.json', 'meta.json']

//BADS, 毀損之內容與其固定訊息; 內容帶哨兵者另驗不回顯
let BADS = [
    ['{SENTINEL', (f) => `can not parse ${f}`],
    ['null', (f) => `invalid ${f}: must be a JSON object`],
    ['["SENTINEL"]', (f) => `invalid ${f}: must be a JSON object`],
    ['"SENTINEL"', (f) => `invalid ${f}: must be a JSON object`],
]

let fx = null
let { stub, restore } = createStubs()

let credPath = () => path.join(fx.opt.configDir, '.credentials.json')
let read = (fp) => fs.readFileSync(fp, 'utf8')
let slotFile = (n, name) => path.join(fx.opt.slotsRoot, `${n}@x.com`, name)
let slotText = (n) => FILES.map((f) => read(slotFile(n, f)))
let liveText = () => [read(credPath()), read(fx.opt.globalConfigPath)]
let putMeta = (n) => fs.writeFileSync(slotFile(n, 'meta.json'), JSON.stringify({ email: `${n}@x.com`, source: 'login', savedAt: '2026-01-01T00:00:00.000Z' }))

//putLive, 使用中帳號a, 憑證為與槽位不同之較新者; uuid為false者憑證不帶accountUuid
let putLive = (uuid = true) => {
    fs.mkdirSync(fx.opt.configDir, { recursive: true })
    fs.writeFileSync(credPath(), cred('a9', { accountUuid: uuid ? 'uuid-a' : undefined }))
    fs.writeFileSync(fx.opt.globalConfigPath, JSON.stringify({ oauthAccount: profile('a') }, null, 2))
}

//put, 起始狀態: a、b、c三個槽位, a使用中
let put = (uuid) => {
    fs.rmSync(fx.opt.slotsRoot, { recursive: true, force: true })
    for (let n of ['a', 'b', 'c']) {
        fx.putSlot(n, uuid === false ? { accountUuid: undefined } : {})
        putMeta(n)
    }
    putLive(uuid)
}

//backups, 某類備份之原文, 由舊至新; 預設為收錄重寫槽位之前所備份者
let backupDir = () => path.join(fx.opt.slotsRoot, '_backup')
let backups = (name = 'replaced-credentials.json') => (fs.existsSync(backupDir()) ? fs.readdirSync(backupDir()).filter((n) => n.startsWith(`${name}.`) && n.endsWith('.bak')).sort().map((n) => read(path.join(backupDir(), n))) : [])

//cutHalf, 停在兩份檔之間(使用中憑證已為b, 全域設定仍為a): 寫入全域設定失敗而憑證亦還原不了
let cutHalf = async () => {
    let n = 0
    let real = stub(fs, 'renameSync', (a, b) => {
        if (path.resolve(b) === path.resolve(fx.opt.globalConfigPath) || (path.resolve(b) === path.resolve(credPath()) && ++n > 1)) {
            throw sysErr('ENOSPC')
        }
        return real(a, b)
    })
    await assert.rejects(switchClaude('b@x.com', fx.opt), { code: 'SWITCH_INCOMPLETE' })
    restore()
}


describe('unit-slotFiles', function() {
    this.timeout(60000)

    beforeEach(function() {
        fx = createFixture('slotfiles')
        put()
    })

    afterEach(function() {
        restore()
        fx.cleanup()
    })


    describe('收錄', function() {

        it('自己或他人之槽位毀損任一檔(憑證、帳號資訊、來源)皆可收錄, 不帶警告: 自己之槽位三檔重建(原有之憑證先備份, 毀損者亦照原文), 他人之槽位不動; 憑證帶不帶accountUuid皆同, 只有自己之槽位沒有可比對之憑證者須問一次該權杖屬於誰', async function() {
            for (let uuid of [true, false]) {
                for (let n of ['a', 'b']) {
                    for (let file of FILES) {
                        for (let [text] of BADS) {
                            let label = `${uuid} ${n} ${file} ${text}`
                            put(uuid)
                            fs.writeFileSync(slotFile(n, file), text)
                            let others = [slotText('b'), slotText('c')]
                            let old = slotText('a')[0]
                            fx.asks.length = 0
                            let r = await captureClaude({ ...fx.opt, funGetQuota: fx.asker('a') })
                            assert.deepEqual([r.email, r.slotDir, r.warnings], ['a@x.com', path.join(fx.opt.slotsRoot, 'a@x.com'), []], label)
                            assert.equal(fx.asks.length, !uuid && n === 'a' && file === '.credentials.json' ? 1 : 0, label)
                            let [credText, profileText, metaText] = slotText('a')
                            assert.equal(credText, read(credPath()), label)
                            assert.deepEqual([JSON.parse(profileText), JSON.parse(metaText).source], [{ oauthAccount: profile('a') }, 'capture'], label)
                            assert.deepEqual([slotText('b'), slotText('c'), backups()], [...others, [old]], label)
                        }
                    }
                }
            }
        })

        it('其他槽位正被占用而讀不到者不影響收錄; 憑證與全域設定之accountUuid不同者照舊拒絕, 不備份', async function() {
            let real = stub(fs, 'readFileSync', (f, ...a) => {
                if (String(f) === slotFile('b', '.credentials.json')) {
                    throw sysErr('EBUSY')
                }
                return real(f, ...a)
            })
            let r = await captureClaude(fx.opt)
            assert.deepEqual([r.email, r.warnings, slotText('a')[0]], ['a@x.com', [], read(credPath())])
            restore()
            fs.writeFileSync(credPath(), cred('b9', { accountUuid: 'uuid-b' }))
            let before = [slotText('a'), backups()]
            await assert.rejects(captureClaude(fx.opt), { message: 'live credentials and account profile belong to different accounts, please retry later' })
            assert.deepEqual([slotText('a'), backups()], before)
        })

        it('重寫槽位之前備份其原有之憑證: 內容相同或尚無槽位者不備份, 與既有備份相同者移為最近一份而不重複, 只留最近5份(各為不同次之登入); 檔名與猜測警告所指者不同', async function() {
            let first = slotText('a')[0]
            let texts = []
            for (let i = 1; i <= 7; i++) {
                let text = cred(`a${i}`, { accountUuid: 'uuid-a', refreshTokenExpiresAt: JSON.parse(first).claudeAiOauth.refreshTokenExpiresAt + i * 86400000 })
                fs.writeFileSync(credPath(), text)
                assert.deepEqual((await captureClaude(fx.opt)).warnings, [])
                assert.equal(slotText('a')[0], text)
                texts.push(text)
                assert.deepEqual(backups(), [first, ...texts.slice(0, -1)].slice(-5), `第${i}次`)
                await captureClaude(fx.opt)
                assert.deepEqual(backups(), [first, ...texts.slice(0, -1)].slice(-5), `第${i}次, 內容相同`)
            }

            //槽位被換回與某一份備份相同之內容者
            let kept = backups()
            for (let text of [kept.at(-1), kept[2], kept[0]]) { //最近一份、中間、最舊
                fs.writeFileSync(slotFile('a', '.credentials.json'), text)
                await captureClaude(fx.opt)
                kept = [...kept.filter((t) => t !== text), text]
                assert.deepEqual([backups(), slotText('a')[0]], [kept, texts.at(-1)])
            }
            assert.deepEqual([backups('slot-credentials.json'), backups('credentials.json')], [[], []])

            //尚無槽位者, 及有槽位夾而無憑證檔者
            fs.rmSync(backupDir(), { recursive: true })
            fs.rmSync(path.dirname(slotFile('a', 'meta.json')), { recursive: true })
            await captureClaude(fx.opt)
            fs.rmSync(slotFile('a', '.credentials.json'))
            assert.deepEqual((await captureClaude(fx.opt)).warnings, [])
            assert.deepEqual([slotText('a')[0], fs.existsSync(backupDir())], [texts.at(-1), false])
        })

        it('猜測而警告之後, 使用中帳號每次換發即收錄, 連續6次: 警告所指之兩份備份仍在', async function() {
            for (let via of ['切換', '收錄']) {
                put(false)
                await cutHalf()
                fs.writeFileSync(credPath(), cred('b9', { accountUuid: undefined }))
                let [bText, live] = [slotText('b')[0], read(credPath())]
                if (via === '收錄') {
                    assert.match((await captureClaude(fx.opt)).warnings[0], /^the last switch did not finish /)
                }
                let r = await switchClaude('c@x.com', fx.opt)
                assert.equal(r.warnings.length, via === '切換' ? 1 : 0)
                let texts = []
                for (let i = 1; i <= 6; i++) {
                    let text = cred(`c${i}`, { accountUuid: undefined })
                    fs.writeFileSync(credPath(), text)
                    assert.deepEqual((await captureClaude(fx.opt)).warnings, [], `${via} 第${i}次`)
                    texts.push(text)
                }
                assert.deepEqual([backups('credentials.json'), backups('slot-credentials.json')], [[live], [bText]], via)
                assert.deepEqual(backups(), [...(via === '收錄' ? [bText] : []), texts.at(-2)], `${via}: 同一次登入之換發只留最新一份, 不擠掉b之槽位原有者`)
            }
        })

        it('既有5份備份之檔名時間皆在未來(其後時鐘回調): 剛寫入者仍在, 其餘依時間由舊者刪起, 合計5份; 其後內容相同者不重複備份', async function() {
            let old = slotText('a')[0]
            fs.mkdirSync(backupDir())
            for (let i = 1; i <= 5; i++) {
                fs.writeFileSync(path.join(backupDir(), `replaced-credentials.json.${new Date(Date.now() + 3600000 + i * 1000).toISOString().replace(/[:.]/g, '-')}.bak`), `later${i}`)
            }
            for (let i = 1; i <= 2; i++) {
                fs.writeFileSync(slotFile('a', '.credentials.json'), old)
                await captureClaude(fx.opt)
                assert.deepEqual(backups(), [old, 'later2', 'later3', 'later4', 'later5'], `第${i}次`)
            }
        })

        it('備份寫不進去: 拒絕而不重寫槽位; 原有之憑證讀不到者重試, 仍讀不到即照常收錄並警告', async function() {
            let before = slotText('a')
            let real = stub(fs, 'renameSync', (a, b) => {
                if (path.basename(path.dirname(b)) === '_backup') {
                    throw sysErr('ENOSPC')
                }
                return real(a, b)
            })
            await assert.rejects(captureClaude(fx.opt), (err) => err.code === 'ENOSPC' && !err.message.includes('SENTINEL'))
            restore()
            assert.deepEqual(slotText('a'), before)

            //failRead, 使該槽位憑證之前times次讀取失敗(所拋之錯誤為err)
            let failRead = (times, err = sysErr('EBUSY')) => {
                let n = 0
                let real = stub(fs, 'readFileSync', (f, ...a) => {
                    if (String(f) === slotFile('a', '.credentials.json') && ++n <= times) {
                        throw err
                    }
                    return real(f, ...a)
                })
            }
            failRead(3)
            assert.deepEqual((await captureClaude(fx.opt)).warnings, [])
            restore()
            assert.deepEqual([slotText('a')[0], backups()], [read(credPath()), [before[0]]])

            fs.writeFileSync(slotFile('a', '.credentials.json'), before[0])
            fs.rmSync(backupDir(), { recursive: true })
            for (let [err, code] of [[sysErr('EBUSY'), 'EBUSY'], [new Error('SENTINEL-PATH'), 'unknown']]) { //錯誤不帶代碼者寫為unknown
                failRead(Infinity, err)
                assert.deepEqual((await captureClaude(fx.opt)).warnings, [`the credentials this slot had could not be read (code ${code}), so no copy of them was kept in the _backup folder`])
                restore()
                assert.deepEqual([slotText('a')[0], backups()], [read(credPath()), []])
            }
        })

        it('先前使用中帳號之槽位毀損而無從標記過期: 偵測記警告(不含內容), 仍收錄目前之帳號', async function() {
            await listClaude(fx.opt)
            fx.putLive('b')
            fs.writeFileSync(slotFile('a', 'meta.json'), '["SENTINEL"]')
            let r = await captureClaude(fx.opt)
            assert.deepEqual([r.email, r.warnings.length], ['b@x.com', 1])
            assert.match(r.warnings[0], /^external switch check failed .*, will retry next time$/)
            assert.ok(!r.warnings[0].includes('SENTINEL'))
            assert.equal(read(slotFile('b', '.credentials.json')), read(credPath()))
        })

        it('前一次切換未完成而須比對槽位: 毀損者略過並於警告註明槽位名與檔名, 其餘照常認定; 目標帳號(即使用中者所屬)之槽位本身毀損者備份使用中之憑證後以固定訊息拒絕, 各槽位與使用中之檔不動', async function() {
            put(false)
            await cutHalf()
            fs.writeFileSync(credPath(), cred('b9', { accountUuid: undefined }))

            let bText = slotText('b')
            fs.writeFileSync(slotFile('a', 'meta.json'), 'null')
            fs.writeFileSync(slotFile('c', '.claude.json'), '{SENTINEL')
            let r = await captureClaude(fx.opt)
            assert.equal(r.email, 'b@x.com')
            assert.deepEqual(r.warnings.slice(0, 2), ['slot a@x.com skipped: meta.json can not be read', 'slot c@x.com skipped: .claude.json can not be read'])
            assert.match(r.warnings[2], /^the last switch did not finish /)
            assert.equal(r.warnings.length, 3)
            assert.deepEqual([backups('slot-credentials.json'), backups()], [[bText[0]], [bText[0]]], '猜測與收錄各依其檔名備份一次')
            assert.equal(read(slotFile('b', '.credentials.json')), read(credPath()))

            fs.writeFileSync(slotFile('b', '.credentials.json'), 'null')
            fs.writeFileSync(slotFile('b', 'meta.json'), bText[2])
            let before = [slotText('a'), slotText('b'), slotText('c'), liveText()]
            await assert.rejects(captureClaude(fx.opt), { message: 'the slot of the account in use can not be read (slot b@x.com: invalid .credentials.json: must be a JSON object): a copy of its credentials was kept in the _backup folder of the slots root (kept-live-credentials.json.<time>.bak); sign in to b@x.com again with claudeLogin, then capture again' })
            assert.deepEqual([slotText('a'), slotText('b'), slotText('c'), liveText()], before)
            assert.deepEqual(backups('kept-live-credentials.json'), [read(credPath())])
        })

        it('寫入槽位之函數(writeSlot): 帳號資訊沒有可用之email, 或憑證缺權杖者拒絕, 三檔皆不寫', function() {
            let dir = path.dirname(slotFile('b', 'meta.json'))
            let before = slotText('b')
            for (let oauthAccount of [undefined, null, 'x', {}, { emailAddress: 5 }, { emailAddress: ' ' }, { emailAddress: 'b' }]) {
                assert.throws(() => writeSlot(dir, { credText: cred('b', { accessToken: 'fake-at-new' }), oauthAccount, source: 'login' }), { message: 'invalid oauthAccount: emailAddress missing' }, JSON.stringify(oauthAccount))
            }
            assert.throws(() => writeSlot(dir, { credText: cred('b', { refreshToken: '' }), oauthAccount: profile('b'), source: 'login' }), /^Error: invalid credentials: /)
            assert.deepEqual(slotText('b'), before)
        })
    })


    describe('列表', function() {

        it('毀損之槽位標為讀不到(unreadable為檔名), 不可切換, email為槽位名; 其他列照常且無此鍵; 使用中帳號之槽位毀損者仍為使用中, 效期取自使用中之憑證', async function() {
            for (let n of ['a', 'b']) {
                for (let file of FILES) {
                    for (let [text] of BADS) {
                        let label = `${n} ${file} ${text}`
                        put()
                        fs.writeFileSync(credPath(), cred('a9', { accountUuid: 'uuid-a', expiresAt: Date.now() + 3600000 })) //夾具之期限自測試檔載入起算, 剩餘分鐘數須自此刻起算
                        fs.writeFileSync(slotFile(n, file), text)
                        let rows = await listClaude(fx.opt)
                        assert.deepEqual(rows.map((r) => [r.email, r.active, r.switchable, r.unreadable, Object.hasOwn(r, 'unreadable')]), ['a', 'b', 'c'].map((m) => [`${m}@x.com`, m === 'a', m !== 'a' && m !== n, m === n ? file : undefined, m === n]), label)
                        let row = rows.find((r) => r.unreadable)
                        assert.deepEqual([row.subscriptionType, row.source, row.savedAt, row.accessTokenExpiresInMin], ['', '', '', n === 'a' ? 60 : null], label)
                        assert.ok(!JSON.stringify(rows).includes('SENTINEL'), label)
                    }
                }
            }
        })

        it('讀不到(不是毀損)者同樣標記; 使用中之兩份檔不屬同一帳號時, 毀損之槽位不當成使用中', async function() {
            fs.rmSync(slotFile('b', 'meta.json'))
            fs.mkdirSync(slotFile('b', 'meta.json')) //路徑為資料夾, 讀取即失敗
            assert.deepEqual((await listClaude(fx.opt)).map((r) => r.unreadable), [undefined, 'meta.json', undefined])
            fs.writeFileSync(slotFile('a', 'meta.json'), 'null')
            fs.writeFileSync(credPath(), cred('c9', { accountUuid: 'uuid-c' }))
            assert.deepEqual((await listClaude(fx.opt)).map((r) => r.active), [false, false, true])
        })

        it('查額度時毀損之槽位不查, 為error之unreadable-slot, 其餘照查', async function() {
            fs.writeFileSync(slotFile('b', '.claude.json'), 'null')
            let rows = await listClaude({ ...fx.opt, withQuota: true, funGetQuota: fx.quota({ a: [win(1)], b: [win(1)], c: [win(1)] }) })
            assert.deepEqual(rows.map((r) => r.quotaState), ['ok', 'error', 'ok'])
            assert.deepEqual(rows[1].quota, { ok: false, windows: [], error: 'unreadable-slot' })
            assert.deepEqual(fx.calls, ['a@x.com', 'c@x.com'])
        })

        it('命令列: 該列標[讀不到 檔名]並附處置, 離開碼0; 重建後恢復正常; 沒有毀損者無此字樣', async function() {
            let run = async () => {
                let out = []
                let code = await runListCli([], { opt: fx.opt, out: (s) => out.push(s), err: (s) => out.push(s) })
                return [code, out]
            }
            fs.writeFileSync(slotFile('a', '.credentials.json'), 'null')
            let [code, out] = await run()
            assert.equal(code, 0)
            let i = out.findIndex((s) => s.includes('a@x.com'))
            assert.ok(out[i].startsWith('* a@x.com  [不可切換][讀不到 .credentials.json]  方案:?'), out[i])
            assert.equal(out[i + 1], '    該槽位內之檔讀不到或格式不合; 請使用者重新登入該帳號(node claudeLogin.mjs <email>)')
            assert.equal(out.filter((s) => s.includes('讀不到')).length, 2)
            await captureClaude(fx.opt)
            let [code2, out2] = await run()
            assert.deepEqual([code2, out2.filter((s) => s.includes('讀不到'))], [0, []])
        })
    })


    describe('切換與輪換', function() {

        it('切換停在兩份檔之間而使用中之憑證已被清空: 列表不把全域設定所記之帳號標為登入已失效(所清空者可能是目標帳號之登入)', async function() {
            await cutHalf()
            fs.writeFileSync(credPath(), '{}')
            assert.deepEqual((await listClaude(fx.opt)).map((x) => [x.email[0], x.active, x.signedOut]), [['a', false, undefined], ['b', false, undefined], ['c', false, undefined]])
        })

        it('目標或使用中帳號之槽位毀損: 以帶槽位名之固定訊息拒絕(不含內容、不是原始之TypeError), 處置皆為重新登入該帳號, 使用中之兩份檔不變', async function() {
            let KEPT = 'a copy of its credentials was kept in the _backup folder of the slots root (credentials.json.<time>.bak); '
            let wraps = {
                b: (s) => `slot b@x.com: ${s}: sign in to b@x.com again with claudeLogin`,
                a: (s) => `the slot of the account in use can not be read (slot a@x.com: ${s}): ${KEPT}sign in to a@x.com again with claudeLogin, then switch again`,
            }
            for (let n of ['b', 'a']) {
                for (let file of FILES) {
                    for (let [text, msg] of BADS.slice(0, 2)) {
                        put()
                        fs.writeFileSync(slotFile(n, file), text)
                        let before = liveText()
                        await assert.rejects(switchClaude('b@x.com', fx.opt), { name: 'Error', message: wraps[n](msg(file)) }, `${n} ${file} ${text}`)
                        assert.deepEqual([liveText(), backups('credentials.json')], [before, n === 'a' ? [before[0]] : []])
                    }
                }
            }
        })

        it('目標槽位之內容不完整: 有憑證而沒有可用之帳號資訊(含沒有email)者訊息帶槽位名與檔名(同使用中者), 有槽位夾而沒有憑證檔者須重新登入, 沒有該槽位夾或其內容全空者才為找不到; 皆不動使用中之兩份檔', async function() {
            let before = liveText()
            for (let [breakIt, message] of [
                [() => fs.rmSync(slotFile('b', '.claude.json')), 'slot b@x.com: .claude.json has no account profile (oauthAccount): sign in to b@x.com again with claudeLogin'],
                [() => fs.writeFileSync(slotFile('b', '.claude.json'), '{"oauthAccount":"x"}'), 'slot b@x.com: .claude.json has no account profile (oauthAccount): sign in to b@x.com again with claudeLogin'],
                [() => fs.writeFileSync(slotFile('b', '.claude.json'), '{"oauthAccount":{}}'), 'slot b@x.com: .claude.json has no account profile (oauthAccount): sign in to b@x.com again with claudeLogin'],
                [() => fs.writeFileSync(slotFile('b', '.claude.json'), '{"oauthAccount":{"emailAddress":" "}}'), 'slot b@x.com: .claude.json has no account profile (oauthAccount): sign in to b@x.com again with claudeLogin'],
                [() => {
                    fs.rmSync(slotFile('b', '.credentials.json'))
                    fs.writeFileSync(slotFile('b', '.claude.json'), JSON.stringify({ oauthAccount: profile('b') }))
                }, 'target slot has invalid credentials: run claudeLogin b@x.com to sign in to it again'],
                [() => fs.rmSync(slotFile('b', '.claude.json')), 'target account not found in slots: run claudeLogin b@x.com to add it first'],
                [() => fs.rmSync(path.dirname(slotFile('b', 'meta.json')), { recursive: true }), 'target account not found in slots: run claudeLogin b@x.com to add it first'],
            ]) {
                breakIt()
                await assert.rejects(switchClaude('b@x.com', fx.opt), { message })
                assert.deepEqual(liveText(), before, message)
            }
            fs.rmSync(slotFile('a', '.claude.json'))
            await assert.rejects(switchClaude('c@x.com', fx.opt), { message: 'the slot of the account in use can not be read (slot a@x.com: .claude.json has no account profile (oauthAccount)): a copy of its credentials was kept in the _backup folder of the slots root (credentials.json.<time>.bak); sign in to a@x.com again with claudeLogin, then switch again' })
            assert.deepEqual(liveText(), before)
        })

        it('目標與使用中帳號以外之槽位毀損: 照常切換並寫回使用中者之槽位, 警告帶該槽位名與檔名(不含內容), 毀損之槽位不動', async function() {
            for (let file of FILES) {
                for (let [text] of BADS.slice(0, 2)) {
                    put()
                    fs.writeFileSync(slotFile('c', file), text)
                    let bad = slotText('c')
                    let live = read(credPath())
                    let r = await switchClaude('b@x.com', fx.opt)
                    assert.deepEqual([r.from, r.to, r.warnings], ['a@x.com', 'b@x.com', [`slot c@x.com skipped: ${file} can not be read`]], `${file} ${text}`)
                    assert.deepEqual([await getActiveClaude(fx.opt), read(slotFile('a', '.credentials.json')) === live, slotText('c')], ['b@x.com', true, bad])
                }
            }
        })

        it('外部切離之先前帳號其槽位毀損: 不中止切換, 仍標記該槽位可能過期(其後紀錄改為切換之目標, 不會再判)', async function() {
            for (let file of ['meta.json', '.credentials.json']) {
                put()
                await listClaude(fx.opt) //記下使用中者為a
                fx.putLive('c')
                fs.writeFileSync(slotFile('a', file), '{SENTINEL')
                let r = await switchClaude('b@x.com', fx.opt)
                assert.deepEqual([r.from, r.to, r.changed], ['c@x.com', 'b@x.com', false], file)
                assert.equal(r.warnings.join().includes('SENTINEL'), false)
                assert.equal(JSON.parse(read(slotFile('a', 'meta.json'))).stale, true)
                await assert.rejects(switchClaude('a@x.com', fx.opt), file === 'meta.json' ? { code: 'SLOT_STALE' } : { message: `slot a@x.com: can not parse ${file}: sign in to a@x.com again with claudeLogin` })
            }
        })

        it('使用中之憑證不帶帳號識別: 毀損之槽位可能即其所屬者(憑證檔相同)則拒絕並指名, 認得出屬他槽位者照常切換', async function() {
            put(false)
            fs.copyFileSync(slotFile('c', '.credentials.json'), credPath())
            fs.writeFileSync(slotFile('c', 'meta.json'), 'null')
            let before = liveText()
            await assert.rejects(switchClaude('b@x.com', fx.opt), { message: 'the slot of the account in use can not be read (slot c@x.com: invalid meta.json: must be a JSON object): a copy of its credentials was kept in the _backup folder of the slots root (credentials.json.<time>.bak); sign in to c@x.com again with claudeLogin, then switch again' })
            assert.deepEqual(liveText(), before)
            fs.copyFileSync(slotFile('a', '.credentials.json'), credPath())
            assert.equal((await switchClaude('b@x.com', fx.opt)).from, 'a@x.com')
            //無從認定所屬(全域設定沒有帳號, 內容亦不同於任何槽位): 所屬者可能即讀不到者, 拒絕並列出
            put(false)
            fs.writeFileSync(fx.opt.globalConfigPath, '{}')
            fs.writeFileSync(slotFile('c', 'meta.json'), 'null')
            let before2 = liveText()
            await assert.rejects(switchClaude('b@x.com', fx.opt), { message: 'can not identify the live account while a slot can not be read (slot c@x.com: invalid meta.json: must be a JSON object); a copy of its credentials was kept in the _backup folder of the slots root (kept-live-credentials.json.<time>.bak). First sign in to that account with claudeLogin, so that its slot holds a login of its own, and only then sign in with Claude Code again' })
            assert.deepEqual(liveText(), before2)
        })

        it('輪換: 讀不到之候選者略過, 結果標為unreadable, 不查其額度; 其餘候選者照常切換', async function() {
            for (let emails of [undefined, ['c@x.com', 'a@x.com', 'b@x.com']]) { //兩者之a之後皆先輪到b
                put()
                fx.calls.length = 0
                fs.writeFileSync(slotFile('b', '.claude.json'), 'null')
                let r = await rotateClaude({ ...fx.opt, ...(emails ? { emails } : {}), funGetQuota: fx.quota({ a: [win(100)], c: [win(1)] }) })
                assert.deepEqual([r.action, r.to, r.candidates], ['switched', 'c@x.com', [{ email: 'b@x.com', state: 'unreadable' }, { email: 'c@x.com', state: 'ok', usedPercent: 1 }]], String(emails))
                assert.equal(fx.calls.includes('b@x.com'), false)
                assert.equal(await getActiveClaude(fx.opt), 'c@x.com')
            }
        })

        it('輪換: 使用中帳號之槽位讀不到者以固定訊息失敗(同切換), 不論是否達門檻; 不查任何額度、不進入切換(切換日誌不增), 使用中之檔不變', async function() {
            fs.writeFileSync(slotFile('a', '.claude.json'), 'null')
            let before = liveText()
            for (let used of [1, 100]) {
                await assert.rejects(rotateClaude({ ...fx.opt, funGetQuota: fx.quota({ a: [win(used)], b: [win(1)] }) }), { message: 'the slot of the account in use can not be read (slot a@x.com: invalid .claude.json: must be a JSON object): sign in to a@x.com again with claudeLogin, then switch again' })
            }
            assert.deepEqual([fx.calls, fs.existsSync(path.join(fx.opt.slotsRoot, '_switch.log'))], [[], false])
            assert.equal(await getActiveClaude(fx.opt), 'a@x.com')
            assert.deepEqual(liveText(), before)
        })
    })

})
