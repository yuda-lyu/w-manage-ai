import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import assert from 'assert/strict'
import WManageAi from '../src/WManageAi.mjs'
import { runListCli } from '../src/cliList.mjs'
import { createFixture, cred, profile, win } from './tools/claudeFixture.mjs'
import { sysErr, createStubs } from './tools/faultFixture.mjs'


//槽位內任一檔毀損(不是合法JSON, 或內容不是物件, 如null)時之行為: 收錄不受影響並可修復自己之槽位, 列表標為讀不到而不使整份失敗, 切換以固定訊息拒絕而不動使用中之檔; 皆不外洩原始錯誤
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

//spyReads, 記下對各槽位檔之讀取
let spyReads = () => {
    let reads = []
    let real = stub(fs, 'readFileSync', (f, ...a) => {
        if (/[\\/][a-z]@x\.com[\\/]/.test(String(f))) {
            reads.push(path.relative(fx.opt.slotsRoot, String(f)))
        }
        return real(f, ...a)
    })
    return reads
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

        it('自己或他人之槽位毀損任一檔(憑證、帳號資訊、來源)皆可收錄, 不帶警告: 自己之槽位三檔重建(原有之憑證先備份, 毀損者亦照原文), 他人之槽位不動; 憑證帶不帶accountUuid皆同', async function() {
            for (let uuid of [true, false]) {
                for (let n of ['a', 'b']) {
                    for (let file of FILES) {
                        for (let [text] of BADS) {
                            let label = `${uuid} ${n} ${file} ${text}`
                            put(uuid)
                            fs.writeFileSync(slotFile(n, file), text)
                            let others = [slotText('b'), slotText('c')]
                            let old = slotText('a')[0]
                            let r = await captureClaude(fx.opt)
                            assert.deepEqual([r.email, r.slotDir, r.warnings], ['a@x.com', path.join(fx.opt.slotsRoot, 'a@x.com'), []], label)
                            let [credText, profileText, metaText] = slotText('a')
                            assert.equal(credText, read(credPath()), label)
                            assert.deepEqual([JSON.parse(profileText), JSON.parse(metaText).source], [{ oauthAccount: profile('a') }, 'capture'], label)
                            assert.deepEqual([slotText('b'), slotText('c'), backups()], [...others, [old]], label)
                        }
                    }
                }
            }
        })

        it('沒有未完成之切換者只讀所存槽位之憑證(供備份), 不讀其他槽位; 憑證與全域設定之accountUuid不同者照舊拒絕, 不備份', async function() {
            await listClaude(fx.opt) //先建立使用中帳號之紀錄, 其後之偵測不需判定
            let reads = spyReads()
            await captureClaude(fx.opt)
            assert.deepEqual(reads, [path.join('a@x.com', '.credentials.json')])
            restore()
            fs.writeFileSync(credPath(), cred('b9', { accountUuid: 'uuid-b' }))
            let before = [slotText('a'), backups()]
            await assert.rejects(captureClaude(fx.opt), { message: 'live credentials and account profile belong to different accounts, please retry later' })
            assert.deepEqual([slotText('a'), backups()], before)
        })

        it('重寫槽位之前備份其原有之憑證: 內容相同或尚無槽位者不備份, 與既有備份相同者移為最近一份而不重複, 只留最近5份; 檔名與猜測警告所指者不同', async function() {
            let first = slotText('a')[0]
            let texts = []
            for (let i = 1; i <= 7; i++) {
                let text = cred(`a${i}`, { accountUuid: 'uuid-a' })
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
                let replaced = [slotText('c')[0]]
                for (let i = 1; i <= 6; i++) {
                    let text = cred(`c${i}`, { accountUuid: undefined })
                    fs.writeFileSync(credPath(), text)
                    assert.deepEqual((await captureClaude(fx.opt)).warnings, [], `${via} 第${i}次`)
                    replaced.push(text)
                }
                assert.deepEqual([backups('credentials.json'), backups('slot-credentials.json')], [[live], [bText]], via)
                assert.deepEqual(backups(), replaced.slice(-6, -1), via)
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

            //failRead, 使該槽位憑證之前times次讀取失敗
            let failRead = (times) => {
                let n = 0
                let real = stub(fs, 'readFileSync', (f, ...a) => {
                    if (String(f) === slotFile('a', '.credentials.json') && ++n <= times) {
                        throw sysErr('EBUSY')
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
            failRead(Infinity)
            assert.deepEqual((await captureClaude(fx.opt)).warnings, ['the credentials this slot had could not be read (code EBUSY), so no copy of them was kept in the _backup folder'])
            restore()
            assert.deepEqual([slotText('a')[0], backups()], [read(credPath()), []])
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

        it('前一次切換未完成而須比對槽位: 毀損者略過並於警告註明槽位名與檔名, 其餘照常認定; 目標帳號之槽位本身毀損而認不出者以固定訊息拒絕, 不寫任何檔', async function() {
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
            await assert.rejects(captureClaude(fx.opt), { message: 'can not identify the live account, please sign in with Claude Code again' })
            assert.deepEqual([slotText('a'), slotText('b'), slotText('c'), liveText()], before)
        })
    })


    describe('列表', function() {

        it('毀損之槽位標為讀不到(unreadable為檔名), 不可切換, email為槽位名; 其他列照常且無此鍵; 使用中帳號之槽位毀損者仍為使用中, 效期取自使用中之憑證', async function() {
            for (let n of ['a', 'b']) {
                for (let file of FILES) {
                    for (let [text] of BADS) {
                        let label = `${n} ${file} ${text}`
                        put()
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

        it('命令列: 該列標[讀不到 檔名]並附處置, 離開碼0; 依處置收錄後恢復正常; 沒有毀損者無此字樣', async function() {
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
            assert.equal(out[i + 1], '    該槽位內之檔讀不到或格式不合; 該帳號使用中者執行 node claudeCapture.mjs 即重建, 否則請使用者重新登入該帳號(node claudeLogin.mjs <email>)')
            assert.equal(out.filter((s) => s.includes('讀不到')).length, 2)
            await captureClaude(fx.opt)
            let [code2, out2] = await run()
            assert.deepEqual([code2, out2.filter((s) => s.includes('讀不到'))], [0, []])
        })
    })


    describe('切換與輪換', function() {

        it('目標、使用中帳號或其他槽位毀損: 以固定訊息拒絕(不含內容、不是原始之TypeError), 使用中之兩份檔不變', async function() {
            for (let n of ['b', 'a', 'c']) {
                for (let file of FILES) {
                    for (let [text, msg] of BADS.slice(0, 2)) {
                        put()
                        fs.writeFileSync(slotFile(n, file), text)
                        let before = liveText()
                        await assert.rejects(switchClaude('b@x.com', fx.opt), { name: 'Error', message: msg(file) }, `${n} ${file} ${text}`)
                        assert.deepEqual(liveText(), before)
                    }
                }
            }
        })

        it('輪換與使用中帳號之查詢: 以同一固定訊息失敗, 不切換', async function() {
            fs.writeFileSync(slotFile('c', '.claude.json'), 'null')
            let before = liveText()
            await assert.rejects(rotateClaude({ ...fx.opt, funGetQuota: fx.quota({ a: [win(100)], b: [win(1)] }) }), { name: 'Error', message: 'invalid .claude.json: must be a JSON object' })
            assert.equal(await getActiveClaude(fx.opt), 'a@x.com')
            assert.deepEqual(liveText(), before)
        })
    })

})
