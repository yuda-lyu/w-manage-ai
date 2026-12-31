import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import assert from 'assert/strict'
import { spawn } from 'child_process'
import { fileURLToPath } from 'url'
import isPidAlive from 'wsemi/src/isPidAlive.mjs'
import getQuotaClaude from 'w-dispatch-ai/src/quota/getQuotaClaude.mjs'
import WManageAi from '../src/WManageAi.mjs'
import { keepOnce, keepWith, getRenewEnv, IN_USE, RENEWED, LIVE_GONE, NOT_OWNER, KEEP_EVERY_MS, SETTLE_MS, RENEW_TIMEOUT_MS, ACCOUNT_MAX_MS } from '../src/claudeKeep.mjs'
import { saveLogin } from '../src/claudeAccounts.mjs'
import { startRotate } from '../src/claudeRotate.mjs'
import { STOP_WAIT_MS } from '../src/claudeWatch.mjs'
import { isExpired, needsLogin, isSameLogin, isSlotNewer } from '../src/claudeStore.mjs'
import { acquireSlotsLock, SLOTS_STALE_MS, SLOTS_WAIT_MS, KEEP_WAIT_MS, TMP_STALE_MS } from '../src/claudeSlotsLock.mjs'
import { execTree, LIST_TIMEOUT_MS, END_WAIT_MS } from '../src/execTree.mjs'
import { acquireDirLock } from '../src/dirLock.mjs'
import { createFixture, cred, profile, win, names, recorder } from './tools/claudeFixture.mjs'
import { createStubs, sysErr } from './tools/faultFixture.mjs'
import { createClaudeStub } from './tools/claudeStub.mjs'


let { keepClaude, listClaude, switchClaude, captureClaude, rotateClaude, startRotateClaude, getClaudePaths } = WManageAi


//維持登入(R18). 全程用假憑證、暫存資料夾與claude執行檔之替身(tools/claudeStub.mjs), 不連網
//行程清單: 除行程樹之案與「自動輪換」之首案外以空清單代替(noList), 免每案各起數次PowerShell(忙碌時一次數秒); 該兩處用真實清單

let fx = null
let stub = null
let stubs = null
let p = null
let DAY = 86400000


let slotDir = (n) => path.join(fx.opt.slotsRoot, `${n}@x.com`)
let slotFp = (n, file = '.credentials.json') => path.join(slotDir(n), file)
let text = (fp) => fs.readFileSync(fp, 'utf8')
let readJ = (fp) => JSON.parse(text(fp))
let slotAuth = (n) => readJ(slotFp(n)).claudeAiOauth
let meta = (n) => (fs.existsSync(slotFp(n, 'meta.json')) ? readJ(slotFp(n, 'meta.json')) : {})
let setMeta = (n, o) => fs.writeFileSync(slotFp(n, 'meta.json'), JSON.stringify({ email: `${n}@x.com`, source: 'capture', savedAt: new Date(Date.now() - 7200000).toISOString(), ...o }))
let markStale = (n) => setMeta(n, { stale: true, staleAt: new Date().toISOString() })
let live = () => [p.credPath, p.globalConfigPath]
let age = (fp, ms) => {
    let t = new Date(Date.now() - ms)
    fs.utimesSync(fp, t, t)
}
//settle, 使用中之兩份檔皆已靜止
let settle = () => live().forEach((fp) => age(fp, SETTLE_MS + 5000))
let putLiveCred = (t) => {
    fs.mkdirSync(fx.opt.configDir, { recursive: true })
    fs.writeFileSync(p.credPath, t)
}
let putLiveConfig = (o) => fs.writeFileSync(p.globalConfigPath, JSON.stringify(o))
//setRecord, 使用中帳號之紀錄(_active.json): 帳號n, 於ms毫秒前記下; 回傳其時刻字串
let setRecord = (n, ms) => {
    let at = new Date(Date.now() - ms).toISOString()
    fs.writeFileSync(path.join(p.slotsRoot, '_active.json'), JSON.stringify({ [process.platform === 'win32' ? path.resolve(p.credPath).toLowerCase() : path.resolve(p.credPath)]: { email: `${n}@x.com`, accountUuid: `uuid-${n}`, at, id: 'i' } }))
    return at
}
//expired, 已到期之槽位
let putExpired = (n, o = {}) => fx.putSlot(n, { expiresAt: Date.now() - 1000, ...o })
let logLines = () => (fs.existsSync(path.join(p.slotsRoot, '_switch.log')) ? text(path.join(p.slotsRoot, '_switch.log')).split('\n').filter((s) => s !== '').map((s) => s.replace(/^.*?\[pid \d+\] /, '')) : [])
let keepLines = () => logLines().filter((s) => s.startsWith('維持登入: ')).map((s) => s.slice(6))
let backups = (name) => {
    let d = path.join(p.slotsRoot, '_backup')
    return fs.existsSync(d) ? fs.readdirSync(d).filter((n) => n.startsWith(`${name}.`)).map((n) => text(path.join(d, n))) : []
}
//cutSwitch, 造出未完成之切換(使用中憑證已為b, 全域設定仍為a); 回傳其標記之檔名
let cutSwitch = async () => {
    let real = stubs.stub(fs, 'renameSync', (a, b) => {
        if (b === p.globalConfigPath || (b === p.credPath && text(a).includes('fake-rt-a'))) {
            throw sysErr('EROFS')
        }
        return real(a, b)
    })
    await assert.rejects(switchClaude('b@x.com', fx.opt), { code: 'SWITCH_INCOMPLETE' })
    stubs.restore()
    return fs.readdirSync(p.slotsRoot).find((n) => n.startsWith('_switching-'))
}
let noList = { listProcess: async () => [], snapMs: 50 }
//asks, 查詢使用中之權杖屬於哪個帳號之呼叫; answer為其答案(字串為帳號代號, ''為問不到, 函數則執行之), 未設者視為不該問(拋錯)
let asks = []
let answer = null
let funGetQuota = async (...a) => {
    asks.push(a)
    if (answer === null) {
        throw new Error('unexpected query')
    }
    return typeof answer === 'function' ? answer() : { ok: true, email: answer === '' ? '' : `${answer}@x.com`, windows: [] }
}
let run = (o = {}) => keepWith({ p, getExe: () => stub.exe, funGetQuota, yieldMs: 0, exec: noList, ...o })
//brief, 結果摘要: 每帳號「名[*]:state」, *為使用中
let brief = (r) => r.accounts.map((a) => `${a.email.split('@')[0]}${a.active ? '*' : ''}:${a.state}`).join(' ')
let row = (r, n) => r.accounts.find((a) => a.email === `${n}@x.com`)
let calledSlots = () => stub.calls().map((c) => c.slot.split('@')[0])
let until = async (cond, label) => {
    let t0 = Date.now()
    while (!cond()) {
        if (Date.now() - t0 > 20000) {
            throw new Error(`not seen: ${label}`)
        }
        await new Promise((resolve) => setTimeout(resolve, 10))
    }
}


describe('unit-claudeKeep', function() {
    this.timeout(60000)

    beforeEach(function() {
        fx = createFixture('keep')
        stub = createClaudeStub(fx.root)
        stubs = createStubs()
        asks = []
        answer = null
        p = getClaudePaths(fx.opt)
        fx.putSlot('a')
        fx.putLive('a')
        fs.copyFileSync(p.credPath, slotFp('a')) //使用中者之槽位已是最新
        settle()
    })

    afterEach(function() {
        stubs.restore()
        fx.cleanup()
    })


    describe('判準之界線', function() {

        it('access token剩60秒以上才算未到期(與listClaude之expired同一判準); 沒有期限者視為已到期', function() {
            let t = 1800000000000
            assert.deepEqual([t + 60001, t + 60000, t - 1, null].map((v) => isExpired(v, t)), [false, true, true, true])
        })

        it('須重新登入: 沒有完整權杖, 或登入期限已到(含恰到); 沒有登入期限者不算', function() {
            let t = 1800000000000
            assert.deepEqual([[true, t + 1], [true, t], [true, t - 1], [true, null], [false, t + 1]].map(([valid, refreshTokenExpiresAt]) => needsLogin({ valid, refreshTokenExpiresAt }, t)), [false, true, true, false, true])
        })

        it('同一次登入: 登入期限相差60秒以內; 槽位之登入較新: 晚逾1天; 任一沒有期限者皆否', function() {
            let at = (v) => ({ refreshTokenExpiresAt: v })
            let t = 1800000000000
            assert.deepEqual([[t, t + 60000], [t + 60000, t], [t, t + 60001], [null, t], [t, null], [null, null]].map(([a, b]) => isSameLogin(at(a), at(b))), [true, true, false, false, false, false])
            assert.deepEqual([[t + DAY + 1, t], [t + DAY, t], [t, t + 2 * DAY], [null, t], [t, null]].map(([a, b]) => isSlotNewer(at(a), at(b))), [true, false, false, false, false])
        })

        it('槽位鎖之殘留判定小於等候上限: 持鎖者異常結束後, 等候者等得到接手; 切換與收錄之等候較維持者寬', function() {
            assert.ok(SLOTS_STALE_MS + 1000 < SLOTS_WAIT_MS, `${SLOTS_STALE_MS} ${SLOTS_WAIT_MS}`)
            assert.ok(SLOTS_STALE_MS + 1000 < KEEP_WAIT_MS && KEEP_WAIT_MS < SLOTS_WAIT_MS, `${KEEP_WAIT_MS}`)
            assert.deepEqual([KEEP_EVERY_MS, SLOTS_WAIT_MS], [600000, 30000])
        })

        it('停止監看者之等候大於一個帳號之最長處理時間(等鎖、換新時限、確認行程結束三者之和)並留餘裕; 確認行程結束之期限容得下列兩次行程; 各處文件所寫之秒數皆同', function() {
            assert.equal(ACCOUNT_MAX_MS, KEEP_WAIT_MS + RENEW_TIMEOUT_MS + END_WAIT_MS)
            assert.ok(END_WAIT_MS >= 2 * LIST_TIMEOUT_MS, `${END_WAIT_MS} ${LIST_TIMEOUT_MS}`)
            assert.ok(STOP_WAIT_MS >= ACCOUNT_MAX_MS + 5000, `${STOP_WAIT_MS} ${ACCOUNT_MAX_MS}`)
            let [stop, max, ...parts] = [STOP_WAIT_MS, ACCOUNT_MAX_MS, KEEP_WAIT_MS, RENEW_TIMEOUT_MS, END_WAIT_MS].map((ms) => ms / 1000)
            for (let [file, regex, n, want] of [
                ['README.md', /(?:停止|同上), 最多約(\d+)秒/g, 2, [stop]],
                ['README.md', /上限約 (\d+) 秒\(等槽位鎖 (\d+) 秒、執行時限 (\d+) 秒、[^)]*?(\d+) 秒\)/g, 1, [max, ...parts]],
                ['README.md', /帳號數 × (\d+) 秒/g, 1, [max]],
                ['claudeKeep.mjs', /停止, 最多約(\d+)秒/g, 1, [stop]],
                ['claudeKeep.mjs', /至多約(\d+)秒[^\n]*帳號數乘(\d+)秒以上/g, 1, [max, max]],
                ['claudeRotate.mjs', /停止, 最多約(\d+)秒/g, 1, [stop]],
                ['src/claudeKeep.mjs', /最長約(\d+)秒\(等候槽位鎖(\d+)秒、換新(\d+)秒、確認行程結束(\d+)秒\); [^\n]*帳號數乘(\d+)秒以上/g, 1, [max, ...parts, max]],
                ['src/claudeWatch.mjs', /opt\.timeoutMs=(\d+)\][^\n]*預設(\d+)\(/g, 1, [STOP_WAIT_MS, STOP_WAIT_MS]],
            ]) {
                let got = [...text(fileURLToPath(new URL(`../${file}`, import.meta.url))).matchAll(regex)].map((m) => m.slice(1).map(Number))
                assert.deepEqual(got, Array(n).fill(want), `${file} ${regex}`)
            }
        })
    })


    describe('沒在使用之帳號: 換新之結果只看換新後之憑證內容', function() {

        beforeEach(function() {
            putExpired('b')
        })

        it('換得有效憑證: renewed; 憑證檔為Claude Code所寫之原文, 來源記為renew, 其後可切換', async function() {
            let r = await run()
            assert.deepEqual([r.action, brief(r), row(r, 'b').reason, r.warnings], ['done', 'a*:current b:renewed', '', []])
            assert.deepEqual([slotAuth('b').refreshToken, meta('b').source, meta('b').email], ['fake-rt-b+1', 'renew', 'b@x.com'])
            assert.deepEqual(keepLines(), ['換新 b@x.com 成功'])
            assert.deepEqual((await listClaude(fx.opt)).map((x) => [x.email, x.switchable, x.accessTokenExpiresInMin > 400]), [['a@x.com', false, false], ['b@x.com', true, true]])
            assert.deepEqual(backups('renew-credentials.json'), [])
        })

        it('不看離開碼: 非零而憑證已換新者為renewed; 零而憑證未變者為failed, 原憑證不變, 下次再試', async function() {
            stub.plan({ default: { code: 7 } })
            assert.equal(brief(await run()), 'a*:current b:renewed')
            putExpired('b')
            let before = text(slotFp('b'))
            stub.plan({ default: { mode: 'same', code: 0 } })
            let r = await run()
            assert.deepEqual([row(r, 'b').state, row(r, 'b').reason], ['failed', 'the credentials did not change (claude exited with code 0)'])
            assert.equal(text(slotFp('b')), before)
            assert.equal(keepLines().at(-1), '換新 b@x.com 未成(the credentials did not change (claude exited with code 0)), 下次再試')
            stub.plan({})
            assert.equal(brief(await run()), 'a*:current b:renewed')
        })

        it('換得之憑證已到期或沒有期限: failed, 保留新檔(舊者已作廢)', async function() {
            for (let expiresIn of [-1000, null]) {
                putExpired('b')
                stub.plan({ default: { expiresIn: expiresIn ?? -Date.now() } })
                let r = await run()
                assert.deepEqual([row(r, 'b').state, row(r, 'b').reason], ['failed', 'the new credentials are already expired'], String(expiresIn))
                assert.ok(slotAuth('b').refreshToken.startsWith('fake-rt-b+'), String(expiresIn))
            }
        })

        it('未變而尚餘數秒(已進入將到期之60秒內): valid, 不記日誌', async function() {
            fx.putSlot('b', { expiresAt: Date.now() + 40000 })
            stub.plan({ default: { mode: 'same' } })
            let r = await run()
            assert.deepEqual([brief(r), calledSlots(), keepLines()], ['a*:current b:valid', ['b'], []])
        })

        it('遭清空(被拒): relogin, 換新前之原文備份, 維持清空; 其後不再試, 日誌只一行; claudeList標明須重新登入; 重新登入後即恢復', async function() {
            for (let mode of ['clear', 'clear-all']) {
                fs.rmSync(path.join(p.slotsRoot, '_backup'), { recursive: true, force: true })
                putExpired('b')
                let before = text(slotFp('b'))
                let n = calledSlots().length
                let m = keepLines().length
                stub.plan({ default: { mode } })
                let r = await run()
                assert.deepEqual([brief(r), backups('renew-credentials.json')], ['a*:current b:relogin', [before]], mode)
                assert.equal(readJ(slotFp('b')).claudeAiOauth ?? null, null, mode)
                stub.plan({})
                assert.equal(brief(await run()), 'a*:current b:relogin', mode)
                assert.deepEqual([calledSlots().length - n, keepLines().slice(m)], [1, ['b@x.com 須重新登入(登入憑證已不可用), 不再嘗試']], mode)
                assert.deepEqual((await listClaude(fx.opt)).map((x) => [x.email, x.relogin, x.switchable]), [['a@x.com', undefined, false], ['b@x.com', true, false]], mode)
            }
            await saveLogin({ slotsRoot: p.slotsRoot, credText: cred('b'), oauthAccount: profile('b'), staging: '' })
            assert.equal(brief(await run()), 'a*:current b:valid')
        })

        it('損壞、非物件或不見: failed, 損壞者先備份再還原換新前之原文, 下次再試', async function() {
            for (let [mode, kept] of [['junk', ['{"claudeAiOauth":']], ['array', ['[]']], ['remove', []]]) {
                fs.rmSync(path.join(p.slotsRoot, '_backup'), { recursive: true, force: true })
                putExpired('b')
                let before = text(slotFp('b'))
                stub.plan({ default: { mode } })
                let r = await run()
                assert.deepEqual([row(r, 'b').state, row(r, 'b').reason], ['failed', 'the credentials were damaged or removed and have been put back'], mode)
                assert.deepEqual([text(slotFp('b')), backups('renew-credentials.json')], [before, kept], mode)
            }
        })

        it('換得他帳號之憑證(依帳號識別, 或沒有識別時依換新後所記之帳號): failed, 現檔備份後還原', async function() {
            for (let [mode, o] of [['other', {}], ['other-profile', { accountUuid: undefined }]]) {
                fs.rmSync(path.join(p.slotsRoot, '_backup'), { recursive: true, force: true })
                putExpired('b', o)
                let before = text(slotFp('b'))
                stub.plan({ default: { mode } })
                let r = await run()
                assert.deepEqual([row(r, 'b').state, row(r, 'b').reason], ['failed', 'the credentials belonged to another account and have been put back'], mode)
                assert.equal(text(slotFp('b')), before, mode)
                assert.ok(backups('renew-credentials.json').length === 1 && backups('renew-credentials.json')[0].includes('fake-rt-b+'), mode)
                assert.deepEqual(readJ(slotFp('b', '.claude.json')), { oauthAccount: profile('b') }, mode)
            }
        })

        it('換新後讀不到憑證檔: failed帶錯誤代碼, 不還原亦不刪', async function() {
            let real = stubs.stub(fs, 'readFileSync', (f, ...a) => {
                if (f === slotFp('b') && fs.existsSync(stub.fp('calls.jsonl'))) { //替身已執行
                    throw sysErr('EACCES')
                }
                return real(f, ...a)
            })
            let r = await run()
            stubs.restore()
            assert.deepEqual([row(r, 'b').state, row(r, 'b').reason], ['failed', 'can not read the credentials after renewal (code EACCES)'])
            assert.deepEqual([stub.calls().length, slotAuth('b').refreshToken], [1, 'fake-rt-b+1'])
        })

        it('損壞而還原亦失敗: failed而不稱已還原, 警告指出備份; 現檔與換新前之原文皆有備份', async function() {
            putExpired('b')
            let before = text(slotFp('b'))
            stub.plan({ default: { mode: 'junk' } })
            let real = stubs.stub(fs, 'renameSync', (a, b) => {
                if (b === slotFp('b')) {
                    throw sysErr('EROFS')
                }
                return real(a, b)
            })
            let r = await run()
            stubs.restore()
            assert.deepEqual([row(r, 'b').state, row(r, 'b').reason, r.warnings], ['failed', 'the credentials were damaged or removed', ['the credentials of b@x.com could not be put back (code EROFS), see renew-credentials.json.<time>.bak in the _backup folder']])
            assert.deepEqual(backups('renew-credentials.json').sort(), ['{"claudeAiOauth":', before].sort())
        })

        it('執行檔不存在: failed, 憑證不變; 起不來之原因不帶路徑', async function() {
            let r = await run({ getExe: () => path.join(fx.root, 'no-claude.exe') })
            assert.deepEqual([row(r, 'b').state, row(r, 'b').reason], ['failed', 'claude executable not found'])
        })

        it('已換新而紀錄寫不進去: 仍為renewed並警告; 標記可能過期者, 下次補記而不再換新', async function() {
            markStale('b')
            let real = stubs.stub(fs, 'renameSync', (a, b) => {
                if (b === slotFp('b', 'meta.json')) {
                    throw sysErr('EROFS')
                }
                return real(a, b)
            })
            let r = await run()
            stubs.restore()
            assert.deepEqual([brief(r), r.warnings, meta('b').stale], ['a*:current b:renewed', ['the slot of b@x.com was renewed but its record was not updated (code EROFS)'], true])
            let r2 = await run()
            assert.deepEqual([brief(r2), row(r2, 'b').reason, meta('b').stale, meta('b').source, calledSlots()], ['a*:current b:renewed', RENEWED.earlier, undefined, 'renew', ['b']])
            assert.equal(keepLines().at(-1), 'b@x.com 先前已換新, 已清除「可能過期」標記')
        })
    })


    describe('沒在使用之帳號: 何時換新', function() {

        it('尚未到期者不換新; 登入已過期、憑證不完整者須重新登入; 讀不到者略過: 皆不起執行檔、不記日誌', async function() {
            fx.putSlot('b')
            putExpired('c', { refreshTokenExpiresAt: Date.now() - 1 })
            putExpired('d', { refreshToken: '' })
            putExpired('e')
            fs.writeFileSync(slotFp('e', '.claude.json'), 'not json')
            let r = await run()
            assert.equal(brief(r), 'a*:current b:valid c:relogin d:relogin e:unreadable')
            assert.equal(row(r, 'e').reason, '.claude.json')
            assert.deepEqual([stub.calls(), keepLines()], [[], []])
        })

        it('可能過期之槽位: 尚未到期者不試而仍標記; 到期後換新成功即清除標記而可切換; 被拒者為須重新登入', async function() {
            fx.putSlot('b')
            markStale('b')
            age(slotFp('b'), 5000)
            putExpired('c')
            markStale('c')
            putExpired('d')
            markStale('d')
            stub.plan({ 'd@x.com': { mode: 'clear' } })
            let r = await run()
            assert.deepEqual(r.accounts.slice(1).map((x) => [x.email[0], x.state, x.stale]), [['b', 'valid', true], ['c', 'renewed', undefined], ['d', 'relogin', true]])
            assert.equal(row(r, 'c').reason, RENEWED.cleared)
            assert.ok(keepLines().includes('換新 c@x.com 成功, 已清除「可能過期」標記'), keepLines().join('\n'))
            assert.deepEqual((await listClaude(fx.opt)).map((x) => [x.email[0], x.switchable, x.stale === true]), [['a', false, false], ['b', false, true], ['c', true, false], ['d', false, true]])
        })

        it('一個帳號失敗不影響其他帳號; 結果依槽位次序', async function() {
            for (let n of ['b', 'c', 'd']) {
                putExpired(n)
            }
            stub.plan({ 'b@x.com': { mode: 'junk' }, 'c@x.com': { mode: 'same', code: 1 } })
            let r = await run()
            assert.deepEqual([brief(r), calledSlots()], ['a*:current b:failed c:failed d:renewed', ['b', 'c', 'd']])
        })

        it('兩槽位存有同一份憑證: 換新其一即使另一作廢, 皆不換新; 另一槽位讀不到而其憑證檔可讀者亦同, 不起子行程', async function() {
            putExpired('b')
            putExpired('c', { refreshToken: 'fake-rt-b' })
            let r = await run()
            assert.deepEqual([brief(r), row(r, 'b').reason, stub.calls()], ['a*:current b:failed c:failed', 'another slot holds the same credentials', []])
            for (let [file, content] of [['.claude.json', '{broken'], ['.claude.json', null], ['.claude.json', '{"oauthAccount":{}}'], ['meta.json', '{broken']]) {
                putExpired('c', { refreshToken: 'fake-rt-b' })
                fs.rmSync(slotFp('c', file), { force: true })
                if (content !== null) {
                    fs.writeFileSync(slotFp('c', file), content)
                }
                let r1 = await run()
                assert.deepEqual([brief(r1), row(r1, 'b').reason, stub.calls()], ['a*:current b:failed c:unreadable', 'another slot holds the same credentials', []], `${file} ${content}`)
            }
            fs.rmSync(slotDir('c'), { recursive: true })
            fx.putSlot('c')
            assert.deepEqual([brief(await run()), calledSlots()], ['a*:current b:renewed c:valid', ['b']]) //對照
        })

        it('沒有任何槽位: 帳號清單為空, 不建立槽位根', async function() {
            fs.rmSync(p.slotsRoot, { recursive: true })
            fs.rmSync(fx.opt.configDir, { recursive: true })
            fs.rmSync(p.globalConfigPath)
            assert.deepEqual([await run(), fs.existsSync(p.slotsRoot)], [{ action: 'done', reason: '', accounts: [], warnings: [] }, false])
        })
    })


    describe('換新之子行程', function() {

        it('環境變數: CLAUDE與ANTHROPIC開頭者不分大小寫皆移除, 只另給CLAUDE_CONFIG_DIR為槽位; 工作目錄為空夾; 參數為mcp list', async function() {
            putExpired('b')
            let adds = { CLAUDE_CODE_OAUTH_TOKEN: 's1', Claude_Mixed_Case: 's2', ANTHROPIC_API_KEY: 's3', anthropic_auth_token: 's4', WMA_CLAUDE_OTHER: 'keep' }
            Object.assign(process.env, adds)
            try {
                await run()
            }
            finally {
                Object.keys(adds).forEach((k) => delete process.env[k])
            }
            let c = stub.calls()[0]
            assert.deepEqual([c.args, c.env.sort(), c.configDir, c.cwdItems, c.cwd], [['mcp', 'list'], ['CLAUDE_CONFIG_DIR', 'WMA_CLAUDE_OTHER'], slotDir('b'), [], path.join(p.slotsRoot, '_renew')])
            let env = { Claude_Config_Dir: 'x', ANTHROPIC_X: 'y', Path: 'z' }
            assert.deepEqual([getRenewEnv(env, 'S'), env.Claude_Config_Dir], [{ Claude_Config_Dir: undefined, ANTHROPIC_X: undefined, CLAUDE_CONFIG_DIR: 'S' }, 'x'])
        })

        it('工作目錄之殘留內容於執行前清空, 執行後移除; 標準輸出與權杖不進日誌與結果', async function() {
            putExpired('b')
            fs.mkdirSync(path.join(p.slotsRoot, '_renew'))
            fs.writeFileSync(path.join(p.slotsRoot, '_renew', '.mcp.json'), '{}')
            let r = await run()
            assert.deepEqual([stub.calls()[0].cwdItems, fs.existsSync(path.join(p.slotsRoot, '_renew'))], [[], false])
            assert.ok(!/STUB-STDOUT-SENTINEL|fake-(?:at|rt)/.test(JSON.stringify(r) + logLines().join('\n')))
            assert.ok(logLines().length > 0)
        })

        it('工作目錄清不掉: 不起執行檔, failed帶錯誤代碼; 執行後移除不了者只警告', async function() {
            putExpired('b')
            let work = path.join(p.slotsRoot, '_renew')
            fs.mkdirSync(work)
            let block = (cond) => {
                let real = stubs.stub(fs, 'rmSync', (f, ...a) => {
                    if (f === work && cond()) {
                        throw sysErr('EBUSY')
                    }
                    return real(f, ...a)
                })
            }
            block(() => true)
            let r = await run()
            stubs.restore()
            assert.deepEqual([row(r, 'b').reason, stub.calls()], ['can not empty the work folder _renew (code EBUSY)', []])
            assert.deepEqual(fs.readdirSync(p.slotsRoot).filter((n) => n.startsWith('_renewing-')), []) //沒有起執行檔者不留未完成換新之紀錄
            block(() => fs.existsSync(stub.fp('calls.jsonl')))
            let r2 = await run()
            stubs.restore()
            assert.deepEqual([brief(r2), r2.warnings], ['a*:current b:renewed', ['the work folder _renew could not be removed (code EBUSY)']])
        })

        it('槽位復原: 多出之檔與資料夾移除, 換新前即有者不動; .claude.json只含帳號資訊; 失敗與清空之各種結果亦同', async function() {
            for (let mode of ['renew', 'clear', 'clear-all', 'junk', 'remove', 'other']) {
                putExpired('b')
                fs.mkdirSync(path.join(slotDir('b'), 'mine'), { recursive: true })
                fs.writeFileSync(slotFp('b', 'note.txt'), 'keep me')
                stub.plan({ default: { mode } })
                let r = await run()
                let items = fs.readdirSync(slotDir('b')).filter((n) => n !== 'meta.json').sort()
                assert.deepEqual([items, readJ(slotFp('b', '.claude.json')), r.warnings], [['.claude.json', '.credentials.json', 'mine', 'note.txt'], { oauthAccount: profile('b') }, []], mode)
                assert.deepEqual(fs.readdirSync(p.slotsRoot).filter((n) => !['a@x.com', 'b@x.com', '_backup', '_switch.log', '_active.json'].includes(n)), [], mode)
            }
        })

        it('多出者刪不掉: 結果不變, 警告列出檔名', async function() {
            putExpired('b')
            let real = stubs.stub(fs, 'unlinkSync', (f) => {
                if (path.basename(String(f)) === 'stats-cache.json') {
                    throw sysErr('EROFS')
                }
                return real(f)
            })
            let r = await run()
            stubs.restore()
            assert.deepEqual([brief(r), r.warnings], ['a*:current b:renewed', ['files left in the slot of b@x.com could not be removed: stats-cache.json']])
        })

        it('Claude Code之鎖: 未逾殘留判定者不動(可能仍被持有), 已逾者於執行前移除', async function() {
            putExpired('b')
            let fresh = path.join(slotDir('b'), '.storage-write.lock')
            let olds = [path.join(slotDir('b'), '.oauth_refresh.lock'), `${slotDir('b')}.lock`]
            for (let d of [fresh, ...olds]) {
                fs.mkdirSync(d)
            }
            olds.forEach((d) => age(d, 61000))
            await run()
            assert.deepEqual([[fresh, ...olds].map((d) => fs.existsSync(d)), stub.calls()[0].slotItems.filter((n) => n.endsWith('.lock'))], [[true, false, false], ['.storage-write.lock']])
        })

        it('槽位寫不進去: 不起執行檔(換得之新權杖存不下來即遺失), failed帶錯誤代碼', async function() {
            putExpired('b')
            let real = stubs.stub(fs, 'renameSync', (a, b) => {
                if (path.dirname(b) === slotDir('b')) {
                    throw sysErr('EROFS')
                }
                return real(a, b)
            })
            let r = await run()
            stubs.restore()
            assert.deepEqual([row(r, 'b').state, row(r, 'b').reason, stub.calls()], ['failed', 'can not write to the slot (code EROFS)', []])
            assert.deepEqual(fs.readdirSync(p.slotsRoot).filter((n) => n.startsWith('_renewing-')), [])
            assert.deepEqual(fs.readdirSync(slotDir('b')).sort(), ['.claude.json', '.credentials.json'])
        })

        it('逾時(真實行程清單): 結束行程後才返回, 原憑證不變, 槽位鎖已釋放; 同次其餘待換新者不再試且不記日誌, 尚未到期者照常', async function() {
            for (let n of ['b', 'c']) {
                putExpired(n)
            }
            fx.putSlot('d')
            stub.plan({ 'b@x.com': { mode: 'hang' } })
            let before = text(slotFp('b'))
            let r = await run({ timeoutMs: 3000, exec: { snapMs: 500 } })
            assert.deepEqual([brief(r), row(r, 'b').reason], ['a*:current b:failed c:failed d:valid', 'claude did not finish within 3 seconds'])
            assert.equal(row(r, 'c').reason, 'skipped: claude did not finish for another account in this run')
            assert.equal(isPidAlive(Number(text(stub.fp('hanging')))), false)
            assert.deepEqual([text(slotFp('b')), fs.existsSync(path.join(p.slotsRoot, '_slots.lock')), calledSlots()], [before, false, ['b']])
            assert.deepEqual(keepLines(), ['換新 b@x.com 未成(claude did not finish within 3 seconds), 下次再試'])
        })

        it('中間層先結束而其後代晚寫憑證(真實行程清單): 等後代結束後才判定, 不誤判為未變', async function() {
            putExpired('b')
            stub.plan({ default: { mode: 'late', extras: false } })
            let r = await run({ exec: { snapMs: 100, quietMs: 8000 } })
            assert.deepEqual([brief(r), slotAuth('b').refreshToken], ['a*:current b:renewed', 'fake-rt-b+1'])
        })

        it('正常結束而留下後代(真實行程清單): 等候後核對起始時刻並結束之, 返回時已不存在', async function() {
            putExpired('b')
            stub.plan({ default: { mode: 'orphan' } })
            let r = await run({ exec: { snapMs: 100, quietMs: 300 } })
            assert.deepEqual([brief(r), isPidAlive(Number(text(stub.fp('orphan.pid'))))], ['a*:current b:renewed', false])
        })

        it('後代結束不了: failed, 不寫不刪槽位內之檔; 續持槽位鎖至其結束才釋放並記日誌, 達上限者亦釋放', async function() {
            for (let [endsItself, line] of [[true, '已結束'], [false, '仍未結束而已達續持上限']]) {
                putExpired('b')
                fs.rmSync(path.join(slotDir('b'), 'backups'), { recursive: true, force: true })
                let other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { windowsHide: true, stdio: 'ignore' })
                try {
                    //替身清單: 該行程恆列為執行檔之子行程, 結束函數不作用
                    let list = async () => [{ pid: other.pid, ppid: stub.calls().at(-1)?.pid ?? 0, name: 'x', startMs: Date.now() }]
                    let startMs = Date.now()
                    let kills = []
                    let r = await run({
                        exec: { listProcess: async () => (await list()).map((x) => ({ ...x, startMs })), killProcess: async (pid) => kills.push(pid), snapMs: 20, quietMs: 0, endWaitMs: 300 },
                        holdPollMs: 20,
                        holdMaxMs: endsItself ? 60000 : 400,
                    })
                    assert.deepEqual([row(r, 'b').state, row(r, 'b').reason], ['failed', `claude could not be stopped (pid ${other.pid}), the slot was left as it is`])
                    assert.ok(kills.includes(other.pid))
                    assert.deepEqual([fs.existsSync(path.join(p.slotsRoot, '_slots.lock')), fs.existsSync(path.join(slotDir('b'), 'backups'))], [true, true])
                    if (endsItself) {
                        other.kill()
                    }
                    await until(() => !fs.existsSync(path.join(p.slotsRoot, '_slots.lock')), 'release')
                    await until(() => keepLines().at(-1).includes('釋放槽位鎖'), 'log')
                    assert.equal(keepLines().at(-1), `換新 b@x.com 之子行程${line}, 釋放槽位鎖`)
                    assert.ok(fs.existsSync(path.join(p.slotsRoot, '_renewing-b@x.com.json'))) //槽位未復原, 紀錄留給其後取得槽位鎖者
                }
                finally {
                    other.kill()
                }
            }
        })

        it('行程樹: 只結束自根行程逐層相連且起始不早於起動者(含隔代); 起始較早、不明, 或pid已由他行程重用者不動', async function() {
            let killed = []
            let fpPid = path.join(fx.root, 'root.pid')
            let t = Date.now()
            let late = t + 60000
            let listProcess = async () => {
                if (!fs.existsSync(fpPid)) {
                    return []
                }
                let root = Number(text(fpPid))
                return [
                    { pid: 900001, ppid: root, startMs: t - 60000 }, //早於起動(父行程之pid為重用者)
                    { pid: 900002, ppid: 900001, startMs: t + 1000 }, //其父不是後代
                    { pid: 900003, ppid: 4, startMs: t + 1000 },
                    { pid: 900004, ppid: root, startMs: null }, //起始不明
                    { pid: 900005, ppid: root, startMs: t + 1000 }, //對照: 後代
                    { pid: 900006, ppid: 900005, startMs: t + 1001 }, //對照: 隔代之後代
                    { pid: 900005, ppid: 4, startMs: late, reused: true }, //結束後pid由他行程重用
                ].filter((x) => (x.pid !== 900005 && x.pid !== 900006) || killed.includes(x.pid) === (x.reused === true))
            }
            let code = `require('fs').writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 300)`
            let r = await execTree(process.execPath, ['-e', code, fpPid], { cwd: fx.root, timeoutMs: 10000, listProcess, killProcess: async (pid) => killed.push(pid), snapMs: 50, quietMs: 0 })
            assert.deepEqual([r.r.ok, r.left, r.unsure, killed.sort()], [true, [], false, [900005, 900006]])
        })

        it('確認行程結束有總期限: 自起動起至多為換新時限加此期限, 清單或結束函數永不返回亦然; 逾期者以pid判定何者仍存活, 並註明不能確定', async function() {
            this.timeout(30000)
            let other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { windowsHide: true, stdio: 'ignore' })
            let startMs = 0
            let never = () => new Promise(() => {})
            let fpPid = path.join(fx.root, 'root.pid')
            let code = `require('fs').writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 60000)`
            try {
                for (let [label, listProcess, killProcess, left, unsure] of [
                    ['清單永不返回', never, never, () => [], true],
                    ['結束函數永不返回', async () => (fs.existsSync(fpPid) ? [{ pid: other.pid, ppid: Number(text(fpPid)), startMs }] : []), never, () => [other.pid], true],
                    ['結束後之清單永不返回', () => (fs.existsSync(fpPid) && !isPidAlive(Number(text(fpPid))) ? never() : Promise.resolve([])), never, () => [], true],
                ]) {
                    fs.rmSync(fpPid, { force: true })
                    let waits = []
                    let t0 = Date.now()
                    startMs = t0
                    let list = (o) => {
                        waits.push([Date.now() + o.timeout, o.timeout])
                        return listProcess(o)
                    }
                    let r = await execTree(process.execPath, ['-e', code, fpPid], { cwd: fx.root, timeoutMs: 1000, endWaitMs: 5000, snapMs: 50, killProcess, listProcess: list })
                    let ms = Date.now() - t0
                    assert.deepEqual([r.r.failReason, r.left, r.unsure], ['timeout', left(), unsure], label)
                    assert.ok(ms < 7500, `${label}: ${ms}`) //1000 + 5000, 另留排程之餘裕
                    assert.ok(waits.at(-1)[1] > 0 && waits.at(-1)[1] <= 5000 && waits.at(-1)[0] <= t0 + 6050, `${label}: ${JSON.stringify(waits.at(-1))}`) //結束後之清單, 其時限不逾所餘
                }
            }
            finally {
                other.kill()
            }
        })

        it('正常結束而沒有後代: 結束後只列一次行程, 且不等執行期間尚未列完者', async function() {
            putExpired('b')
            let calls = []
            let second = null
            let started = new Promise((resolve) => {
                second = resolve
            })
            //執行期間之第一次於結束後之那一次開始後才列完: 依序列者在此等到上限
            let listProcess = async () => {
                calls.push(isPidAlive(stub.calls()[0]?.pid ?? process.pid))
                if (calls.length > 1) {
                    second('parallel')
                    return []
                }
                calls.push(await Promise.race([started, new Promise((resolve) => setTimeout(resolve, 5000, 'waited'))]))
                return []
            }
            let r = await run({ exec: { listProcess, snapMs: 600000 } })
            assert.deepEqual([brief(r), r.warnings, calls], ['a*:current b:renewed', [], [true, false, 'parallel']])
        })

        it('行程清單取不到: 仍判定結果, 並警告未能確認', async function() {
            putExpired('b')
            let r = await run({ exec: { snapMs: 50, listProcess: async () => Promise.reject(new Error('no list')) } })
            assert.equal(brief(r), 'a*:current b:renewed')
            assert.deepEqual(r.warnings, ['the processes started while renewing b@x.com could not be listed, so it is not certain that all of them have ended'])
        })
    })


    describe('使用中帳號', function() {

        //newer, 使用中者已由Claude Code換新: 同一次登入, 權杖與期限較新
        let newer = (o = {}) => putLiveCred(cred('a', { accessToken: 'live-at', refreshToken: 'live-rt', expiresAt: Date.now() + 2 * 3600000, refreshTokenExpiresAt: slotAuth('a').refreshTokenExpiresAt, ...o }))

        it('換新過而兩份檔皆已靜止: 存回槽位, 來源記為keep; 同一次登入之換發不備份; 再執行即為最新而不記日誌', async function() {
            newer()
            settle()
            let r = await run()
            assert.deepEqual([brief(r), text(slotFp('a')), meta('a').source, backups('kept-credentials.json')], ['a*:saved', text(p.credPath), 'keep', []])
            assert.deepEqual([brief(await run()), keepLines()], ['a*:current', ['存回 a@x.com 成功']])
        })

        it('任一份檔剛變動: 未滿60秒者不存回, 滿60秒者存回', async function() {
            for (let [i, file] of [[0, '.credentials.json'], [1, 'claude.json']]) {
                newer()
                settle()
                age(live()[i], SETTLE_MS - 3000)
                let before = text(slotFp('a'))
                let r = await run()
                assert.deepEqual([brief(r), row(r, 'a').reason, text(slotFp('a')) === before], ['a*:settling', file, true])
                age(live()[i], SETTLE_MS)
                assert.equal(brief(await run()), 'a*:saved')
                fs.writeFileSync(slotFp('a'), before)
            }
        })

        it('全域設定一直在變(多個Claude Code同時在用): 其帳號與紀錄相同且紀錄已滿60秒者, 第一次即存回; 紀錄未滿60秒者不存回', async function() {
            for (let [ms, state] of [[SETTLE_MS - 3000, 'settling'], [SETTLE_MS, 'saved']]) {
                fx.resetLive('a')
                fx.putSlot('a')
                newer()
                settle()
                age(p.globalConfigPath, 30000)
                setRecord('a', ms)
                let r = await run()
                assert.deepEqual([brief(r), row(r, 'a').reason], [`a*:${state}`, state === 'saved' ? '' : 'claude.json'], String(ms))
            }
            //憑證檔不在此限: 未滿60秒者一律不存回
            newer({ refreshToken: 'live-2', expiresAt: Date.now() + 3 * 3600000 })
            age(p.credPath, SETTLE_MS - 3000)
            assert.equal(row(await run(), 'a').reason, '.credentials.json')
        })

        it('任一份檔剛變動者一律先為settling: 沒有槽位(含空夾、尚無槽位根目錄)、槽位讀不到、與槽位相同者皆於靜止後才回報; 其間不問、不備份、不寫; 登入已失效者仍為relogin', async function() {
            let cases = [
                ['no-slot', '沒有槽位夾', () => fs.rmSync(slotDir('a'), { recursive: true })],
                ['no-slot', '空夾', () => fs.readdirSync(slotDir('a')).forEach((n) => fs.rmSync(slotFp('a', n)))],
                ['no-slot', '尚無槽位根目錄', () => fs.rmSync(p.slotsRoot, { recursive: true })],
                ['unreadable', 'meta.json毀損', () => fs.writeFileSync(slotFp('a', 'meta.json'), '{broken')],
                ['unreadable', '帳號資訊沒有email', () => fs.writeFileSync(slotFp('a', '.claude.json'), '{"oauthAccount":{}}')],
                ['current', '與槽位相同', () => {}],
                ['relogin', '已被清空', () => putLiveCred('{}')],
                ['relogin', '登入期限已到', () => putLiveCred(cred('a', { refreshTokenExpiresAt: Date.now() - 1 }))],
            ]
            for (let [state, label, put] of cases) {
                for (let [i, file] of [[0, '.credentials.json'], [1, 'claude.json']]) {
                    fs.rmSync(p.slotsRoot, { recursive: true, force: true })
                    fx.putSlot('a')
                    fx.putLive('a')
                    fs.copyFileSync(p.credPath, slotFp('a'))
                    put()
                    settle()
                    let hasRoot = fs.existsSync(p.slotsRoot)
                    let before = hasRoot && fs.existsSync(slotDir('a')) ? fs.readdirSync(slotDir('a')).map((n) => text(slotFp('a', n))) : null
                    age(live()[i], 1000)
                    let r = await run()
                    assert.deepEqual([row(r, 'a').state, row(r, 'a').reason === file], state === 'relogin' ? ['relogin', false] : ['settling', true], `${label} ${file}`)
                    assert.deepEqual([fs.existsSync(p.slotsRoot), backups('kept-live-credentials.json'), before === null ? null : fs.readdirSync(slotDir('a')).map((n) => text(slotFp('a', n)))], [hasRoot, [], before], `${label} ${file}`)
                    settle()
                    let r2 = await run()
                    assert.deepEqual([row(r2, 'a').state, backups('kept-live-credentials.json').length, asks], [state, hasRoot && ['no-slot', 'unreadable'].includes(state) ? 1 : 0, []], `${label} ${file} 靜止後`)
                }
            }
        })

        it('改登他帳號而全域設定先寫、憑證後寫: 憑證仍為先前帳號者時不存回, 亦不詢問; 紀錄已被改成新帳號亦然', async function() {
            let noUuid = { accountUuid: undefined }
            fx.putSlot('a', { ...noUuid, refreshTokenExpiresAt: Date.now() + 3 * DAY })
            fx.putSlot('b', { ...noUuid, refreshTokenExpiresAt: Date.now() + 9 * DAY })
            setRecord('a', 600000)
            putLiveCred(cred('a', { ...noUuid, refreshToken: 'a-live', expiresAt: Date.now() + 2 * 3600000, refreshTokenExpiresAt: Date.now() + 20 * DAY }))
            putLiveConfig({ oauthAccount: profile('b') })
            age(p.credPath, 600000)
            let before = text(slotFp('b'))
            let r = await run() //其間外部切換偵測已把紀錄改成b
            assert.deepEqual([row(r, 'b').state, row(r, 'b').reason, Object.values(readJ(path.join(p.slotsRoot, '_active.json')))[0].email], ['settling', 'claude.json', 'b@x.com'])
            //偵測不成(先前帳號之槽位讀不到)而紀錄仍為先前帳號者: 紀錄雖早已滿60秒, 不是全域設定所記之帳號即不算
            setRecord('a', 600000)
            fs.writeFileSync(slotFp('a', 'meta.json'), '{')
            let r1 = await run()
            assert.deepEqual([row(r1, 'b').state, row(r1, 'b').reason, Object.values(readJ(path.join(p.slotsRoot, '_active.json')))[0].email, asks], ['settling', 'claude.json', 'a@x.com', []])
            setMeta('a', {})
            //其後憑證才寫入: 憑證未滿60秒, 全域設定已滿
            setRecord('b', SETTLE_MS + 5000)
            age(p.globalConfigPath, SETTLE_MS + 5000)
            putLiveCred(cred('b', { ...noUuid, refreshToken: 'b-live', expiresAt: Date.now() + 2 * 3600000, refreshTokenExpiresAt: Date.now() + 25 * DAY }))
            let r2 = await run()
            assert.deepEqual([row(r2, 'b').state, row(r2, 'b').reason, text(slotFp('b')) === before, asks], ['settling', '.credentials.json', true, []])
        })

        it('讀取期間又變動者不存回', async function() {
            newer()
            settle()
            let n = 0
            let real = stubs.stub(fs, 'statSync', (f, ...a) => {
                let st = real(f, ...a)
                if (f === p.credPath) {
                    st.mtimeMs += n++ //每次查皆不同(仍早於60秒前)
                }
                return st
            })
            let r = await run()
            stubs.restore()
            assert.deepEqual([brief(r), row(r, 'a').reason], ['a*:settling', '.credentials.json'])
        })

        it('到期不較晚(內容不同而較舊, 或沒有期限)者不存回', async function() {
            for (let expiresAt of [slotAuth('a').expiresAt, slotAuth('a').expiresAt - 5000, undefined]) {
                newer({ expiresAt })
                settle()
                assert.equal(brief(await run()), 'a*:current', String(expiresAt))
            }
            assert.equal(slotAuth('a').refreshToken, 'fake-rt-a')
        })

        it('尚無槽位: 只回報, 不建立; 列於最後', async function() {
            fs.renameSync(slotDir('a'), slotDir('b'))
            fx.putSlot('b')
            let r = await run()
            assert.deepEqual([brief(r), fs.existsSync(slotDir('a'))], ['b:valid a*:no-slot', false])
        })

        it('登入已不可用(遭清空, 或登入期限已到): 須重新登入, 不動槽位; 其餘帳號照常換新', async function() {
            putExpired('b')
            for (let t of ['{}', cred('a', { refreshTokenExpiresAt: Date.now() - 1 })]) {
                putExpired('b')
                let before = text(slotFp('a'))
                putLiveCred(t)
                settle()
                let r = await run()
                assert.deepEqual([brief(r), text(slotFp('a')) === before], ['a*:relogin b:renewed', true])
            }
        })

        it('槽位讀不到: unreadable帶檔名', async function() {
            newer()
            settle()
            fs.writeFileSync(slotFp('a', 'meta.json'), 'not json')
            let r = await run()
            assert.deepEqual([brief(r), row(r, 'a').reason], ['a*:unreadable', 'meta.json'])
        })

        it('槽位為其後另以claudeLogin重新登入者(登入期限晚逾1天): 不以舊登入覆寫; 相差1天以內者存回', async function() {
            let base = slotAuth('a').refreshTokenExpiresAt
            newer()
            settle()
            fx.putSlot('a', { refreshToken: 'relogin-rt', refreshTokenExpiresAt: base + DAY + 1000 })
            assert.deepEqual([brief(await run()), slotAuth('a').refreshToken], ['a*:slot-newer', 'relogin-rt'])
            fx.putSlot('a', { refreshToken: 'relogin-rt', refreshTokenExpiresAt: base + DAY })
            assert.deepEqual([brief(await run()), slotAuth('a').refreshToken], ['a*:saved', 'live-rt'])
            //不同次登入者, 槽位原有者可能仍有效, 先備份
            assert.ok(backups('kept-credentials.json').length === 1 && backups('kept-credentials.json')[0].includes('relogin-rt'))
        })

        it('寫入失敗: failed帶原因, 記日誌', async function() {
            newer()
            settle()
            let real = stubs.stub(fs, 'renameSync', (a, b) => {
                if (b === slotFp('a')) {
                    throw sysErr('EROFS')
                }
                return real(a, b)
            })
            let r = await run()
            stubs.restore()
            assert.equal(brief(r), 'a*:failed')
            assert.ok(keepLines()[0].startsWith('存回 a@x.com 未成('), keepLines()[0])
            assert.ok(!keepLines().join('').includes('SENTINEL-PATH') && !row(r, 'a').reason.includes('fake-'))
        })
    })


    describe('使用中之登入不是槽位所存之那一次而憑證不帶帳號識別: 存回之前問權杖屬於誰', function() {

        let noUuid = { accountUuid: undefined }
        //relogin, 於Claude Code重新登入: 權杖屬帳號n, 登入期限與各槽位皆不同, 全域設定所記為a; 皆已靜止
        let relogin = (n, o = {}) => {
            putLiveCred(cred(n, { ...noUuid, refreshToken: `${n}-new`, expiresAt: Date.now() + 2 * 3600000, refreshTokenExpiresAt: Date.now() + 25 * DAY, ...o }))
            settle()
        }

        beforeEach(function() {
            fx.putSlot('a', { ...noUuid, refreshTokenExpiresAt: Date.now() + 5 * DAY })
            fx.putSlot('b', { ...noUuid, refreshTokenExpiresAt: Date.now() + 15 * DAY })
        })

        let who = (n) => `the live credentials belong to ${n}@x.com while the global config names a@x.com`
        let KEEP_B = 'to keep using b@x.com, run claudeSwitch to it'
        let ADD_D = 'run claudeLogin to add d@x.com, or run claudeSwitch to an account other than a@x.com (it keeps a copy first)'
        let FIRST = '; the slot of a@x.com may be stale, so sign in to it with claudeLogin before switching to it'
        let LEFT = 'account switched outside this package (was a@x.com); the slot of a@x.com may be stale: sign it in again (claudeLogin)'

        it('屬另一帳號(他帳號之新登入, 而全域設定仍為先前帳號): 存回該帳號之槽位(帳號資訊沿用該槽位自己的; 取代另一次登入者先備份), 不算失敗, 警告指名兩帳號與處置; 全域設定不動, 其帳號之槽位憑證不動而標記可能過期', async function() {
            fs.writeFileSync(slotFp('b', '.claude.json'), JSON.stringify({ oauthAccount: { ...profile('b'), organizationName: 'kept' } }))
            relogin('b')
            answer = 'b'
            let before = [text(slotFp('a')), text(p.globalConfigPath), text(p.credPath)]
            let old = text(slotFp('b'))
            let r = await run()
            assert.deepEqual([brief(r), row(r, 'a')], ['a*:saved b:in-use', { email: 'a@x.com', active: true, state: 'saved', reason: NOT_OWNER, stale: true }])
            assert.deepEqual(r.warnings, [`${who('b')}; they were saved to the slot of that account; ${KEEP_B}${FIRST}`])
            assert.deepEqual([[text(slotFp('a')), text(p.globalConfigPath), text(p.credPath)], text(slotFp('b')) === text(p.credPath), backups('kept-credentials.json')], [before, true, [old]])
            assert.deepEqual([meta('a').stale, meta('b').source, meta('b').stale, readJ(slotFp('b', '.claude.json')).oauthAccount.organizationName], [true, 'keep', undefined, 'kept'])
            assert.deepEqual([keepLines(), logLines().includes(`外部切換偵測: ${LEFT}`)], [['存回 b@x.com 成功', `警告: ${r.warnings[0]}`], true])
            //問法: 不帶email, 以profile端點所答者為準; 設定資料夾由外部指定者一併帶入
            assert.deepEqual(asks, [['', { useProfile: true, timeoutMs: 10000, configDir: p.configDir }]])
        })

        it('已存回所屬帳號之槽位者: 其後不再問、不寫檔、不記日誌, 仍警告處置; 使用中者其後換發即再存回(槽位原有者已作廢, 不備份)', async function() {
            relogin('b')
            answer = 'b'
            await run()
            let lines = logLines().length
            let files = ['a', 'b'].flatMap((n) => ['.credentials.json', 'meta.json'].map((f) => slotFp(n, f)))
            files.forEach((fp) => age(fp, 3600000))
            let times = () => files.map((fp) => fs.statSync(fp).mtimeMs)
            let t = times()
            let r = await run()
            assert.deepEqual([brief(r), row(r, 'a').reason, row(r, 'a').stale, asks.length, logLines().length, times()], ['a*:current b:in-use', NOT_OWNER, true, 1, lines, t])
            assert.deepEqual(r.warnings, [`${who('b')}; they were saved to the slot of that account; ${KEEP_B}${FIRST}`])

            relogin('b', { refreshToken: 'b-new2', expiresAt: Date.now() + 3 * 3600000, refreshTokenExpiresAt: slotAuth('b').refreshTokenExpiresAt })
            let r2 = await run()
            assert.deepEqual([brief(r2), row(r2, 'a').stale, r2.warnings, slotAuth('b').refreshToken, asks.length, backups('kept-credentials.json').length], ['a*:saved b:in-use', true, r.warnings, 'b-new2', 2, 1])
        })

        it('全域設定所記帳號之槽位近期由維持登入核對為最新者: 不標記可能過期, 警告只須切換; 切換過去即兩份登入皆保留', async function() {
            let at = setRecord('a', SETTLE_MS + 5000)
            setMeta('a', { source: 'keep', savedAt: at })
            relogin('b')
            answer = 'b'
            let r = await run()
            assert.deepEqual([row(r, 'a'), r.warnings, meta('a').stale], [{ email: 'a@x.com', active: true, state: 'saved', reason: NOT_OWNER }, [`${who('b')}; they were saved to the slot of that account; to use a@x.com, run claudeSwitch`], undefined])
            assert.deepEqual([brief(await run()), meta('a').stale], ['a*:current b:in-use', undefined])
            await switchClaude('a@x.com', { ...fx.opt, funGetQuota })
            assert.deepEqual([readJ(p.credPath).claudeAiOauth.refreshToken, slotAuth('b').refreshToken, slotAuth('a').refreshToken], ['fake-rt-a', 'b-new', 'fake-rt-a'])
        })

        it('所屬帳號之槽位為較新之登入, 或已有同一次登入之較新憑證: 不寫、不備份, 警告同切換; 單次執行者不記日誌', async function() {
            relogin('b')
            answer = 'b'
            for (let [o, state, how] of [
                [{ refreshTokenExpiresAt: Date.now() + 27 * DAY }, 'slot-newer', 'they were not saved, because the slot of that account holds a newer login'],
                [{ refreshTokenExpiresAt: readJ(p.credPath).claudeAiOauth.refreshTokenExpiresAt, expiresAt: Date.now() + 3 * 3600000 }, 'current', 'they were not saved, because the slot of that account already holds newer credentials of the same login'],
            ]) {
                fx.putSlot('b', { ...noUuid, ...o })
                let old = text(slotFp('b'))
                let r = await run()
                assert.deepEqual([row(r, 'a').state, row(r, 'a').reason, r.warnings, text(slotFp('b')) === old, backups('kept-credentials.json'), backups('credentials.json'), keepLines()], [state, NOT_OWNER, [`${who('b')}; ${how}; ${KEEP_B}${FIRST}`], true, [], [], []], state)
            }
        })

        it('存回後標記不了全域設定所記帳號之槽位: 已存回者仍算數, 另警告下次再判而不稱其可能過期; 下次補標', async function() {
            relogin('b')
            answer = 'b'
            let real = stubs.stub(fs, 'renameSync', (x, y) => {
                if (y === slotFp('a', 'meta.json')) {
                    throw sysErr('EROFS')
                }
                return real(x, y)
            })
            let r = await run()
            stubs.restore()
            assert.deepEqual([row(r, 'a').state, row(r, 'a').reason, row(r, 'a').stale, text(slotFp('b')) === text(p.credPath), meta('a').stale], ['saved', NOT_OWNER, undefined, true, undefined])
            assert.deepEqual([r.warnings.length, r.warnings.includes(`${who('b')}; they were saved to the slot of that account; to use a@x.com, run claudeSwitch`)], [2, true], r.warnings.join('\n'))
            assert.ok(r.warnings.some((w) => /^external switch check failed \(.*EROFS.*\), will retry next time$/.test(w)), r.warnings.join('\n'))
            let r2 = await run()
            assert.deepEqual([row(r2, 'a').reason, row(r2, 'a').stale, meta('a').stale, r2.warnings, asks.length], [NOT_OWNER, true, true, [`${who('b')}; they were saved to the slot of that account; ${KEEP_B}${FIRST}`], 1])
        })

        it('所屬帳號沒有槽位: 備份使用中之登入(重複執行只留一份), 不代建槽位, 不算失敗, 警告請切換或收錄; 其槽位讀不到者亦備份而為failed帶檔名', async function() {
            relogin('d')
            answer = 'd'
            for (let i = 0; i < 2; i++) {
                let r = await run()
                assert.deepEqual([brief(r), row(r, 'a').reason, r.warnings], ['a*:no-slot b:valid', NOT_OWNER, [`${who('d')}; they were kept in the _backup folder of the slots root (kept-live-credentials.json.<time>.bak), because that account has no slot; ${ADD_D}${FIRST}`]])
                assert.deepEqual([backups('kept-live-credentials.json'), backups('credentials.json'), fs.existsSync(slotDir('d')), keepLines()], [[text(p.credPath)], [], false, []])
            }

            relogin('b')
            answer = 'b'
            fs.writeFileSync(slotFp('b', 'meta.json'), 'x')
            let old = text(slotFp('b'))
            let r = await run()
            assert.deepEqual([brief(r), row(r, 'a').reason], ['a*:failed b:unreadable', 'the slot of the account the live login belongs to can not be read (meta.json)'])
            assert.deepEqual([r.warnings, text(slotFp('b')) === old, backups('kept-live-credentials.json').includes(text(p.credPath))], [[`${who('b')}; they were kept in the _backup folder of the slots root (kept-live-credentials.json.<time>.bak), because the slot of that account can not be read (meta.json); sign in to b@x.com again with claudeLogin${FIRST}`], true, true])
        })

        it('全域設定所記帳號沒有槽位: 警告不建議切換到它(必得不存在), 改為先以claudeLogin登入, 該列帶noSlot; 使用中之登入照樣存回所屬帳號之槽位, 該帳號亦沒有槽位者備份; 照警告切換到所屬帳號即可', async function() {
            let first = '; a@x.com has no slot, so sign in to it with claudeLogin before switching to it'
            for (let [n, state, how, todo] of [
                ['b', 'saved', 'they were saved to the slot of that account', KEEP_B],
                ['b', 'current', 'they were saved to the slot of that account', KEEP_B], //已存回, 不必取鎖
                ['d', 'no-slot', 'they were kept in the _backup folder of the slots root (kept-live-credentials.json.<time>.bak), because that account has no slot', ADD_D],
            ]) {
                fs.rmSync(slotDir('a'), { recursive: true, force: true })
                if (state !== 'current') {
                    relogin(n)
                }
                answer = n
                let r = await run()
                assert.deepEqual([row(r, 'a'), r.warnings], [{ email: 'a@x.com', active: true, state, reason: NOT_OWNER, noSlot: true }, [`${who(n)}; ${how}; ${todo}${first}`]], `${n} ${state}`)
                assert.ok(!r.warnings[0].includes('to use a@x.com, run claudeSwitch'), state)
            }
            await assert.rejects(switchClaude('a@x.com', { ...fx.opt, funGetQuota }), { message: 'target account not found in slots: run claudeLogin a@x.com to add it first' })
            relogin('b')
            answer = 'b'
            assert.deepEqual([(await switchClaude('b@x.com', { ...fx.opt, funGetQuota })).already, readJ(p.globalConfigPath).oauthAccount.emailAddress], [true, 'b@x.com'])
        })

        it('全域設定所記帳號之槽位讀不到(任一檔毀損, 或沒有可用之帳號資訊): 該列帶unreadable, 警告不建議切換到它(必遭拒絕), 改為先以claudeLogin登入; 使用中之登入照樣存回所屬帳號之槽位, 沒有槽位者備份; 照警告切換到所屬帳號即可', async function() {
            for (let [file, content] of [['.credentials.json', '{x'], ['.claude.json', '{x'], ['.claude.json', '{"oauthAccount":{}}'], ['meta.json', '{x']]) {
                for (let [n, state, how, todo] of [
                    ['d', 'no-slot', 'they were kept in the _backup folder of the slots root (kept-live-credentials.json.<time>.bak), because that account has no slot', ADD_D],
                    ['b', 'saved', 'they were saved to the slot of that account', KEEP_B],
                    ['b', 'current', 'they were saved to the slot of that account', KEEP_B], //已存回, 不必取鎖
                ]) {
                    if (state !== 'current') {
                        fx.putSlot('b', { ...noUuid, refreshTokenExpiresAt: Date.now() + 15 * DAY })
                        fx.putSlot('a', noUuid)
                        fs.writeFileSync(slotFp('a', file), content)
                        putLiveConfig({ oauthAccount: profile('a') })
                        relogin(n)
                    }
                    answer = n
                    let r = await run()
                    assert.deepEqual([row(r, 'a'), r.warnings], [{ email: 'a@x.com', active: true, state, reason: NOT_OWNER, unreadable: file }, [`${who(n)}; ${how}; ${todo}; the slot of a@x.com can not be read (${file}), so sign in to it with claudeLogin before switching to it`]], `${file} ${content} ${n} ${state}`)
                }
                await assert.rejects(switchClaude('a@x.com', { ...fx.opt, funGetQuota }), { file })
                assert.deepEqual([(await switchClaude('b@x.com', { ...fx.opt, funGetQuota })).already, readJ(p.globalConfigPath).oauthAccount.emailAddress], [true, 'b@x.com'])
                fs.rmSync(path.join(p.slotsRoot, '_active.json'))
            }
        })

        it('全域設定所記帳號之槽位之登入已不可用(登入期限已到, 沒有憑證檔, 或憑證無效): 該列帶relogin, 警告同樣不建議切換到它, 改為先以claudeLogin登入', async function() {
            for (let [label, put] of [
                ['登入期限已到', () => fx.putSlot('a', { ...noUuid, refreshTokenExpiresAt: Date.now() - 1 })],
                ['沒有憑證檔', () => fs.rmSync(slotFp('a'))],
                ['憑證無效', () => fs.writeFileSync(slotFp('a'), '{}')],
            ]) {
                fs.rmSync(p.slotsRoot, { recursive: true })
                fx.putSlot('b', { ...noUuid, refreshTokenExpiresAt: Date.now() + 15 * DAY })
                fx.putSlot('a', noUuid)
                put()
                putLiveConfig({ oauthAccount: profile('a') })
                relogin('b')
                answer = 'b'
                for (let state of ['saved', 'current']) {
                    let r = await run()
                    let a = row(r, 'a')
                    assert.deepEqual([a.state, a.reason, a.relogin], [state, NOT_OWNER, true], label)
                    assert.equal(r.warnings.at(-1), `${who('b')}; they were saved to the slot of that account; ${KEEP_B}; the login in the slot of a@x.com can not be used any more, so sign in to it with claudeLogin before switching to it`, `${label} ${state}`)
                }
                await assert.rejects(switchClaude('a@x.com', { ...fx.opt, funGetQuota }), /claudeLogin a@x\.com/, label)
            }
        })

        it('與另一槽位所存者為同一份: 不必問即知屬該帳號; 尚未靜止者仍不寫; 全域設定所記帳號之槽位亦存同一份者分不出, 不寫', async function() {
            fs.copyFileSync(slotFp('b'), p.credPath)
            settle()
            age(p.credPath, 1000)
            let r = await run()
            assert.deepEqual([brief(r), row(r, 'a').reason, meta('a').stale], ['a*:settling b:in-use', '.credentials.json', undefined])
            settle()
            let r2 = await run()
            assert.deepEqual([brief(r2), row(r2, 'a').reason, meta('a').stale, asks], ['a*:saved b:in-use', NOT_OWNER, true, []])

            let j = readJ(slotFp('b')).claudeAiOauth
            fs.writeFileSync(slotFp('a'), JSON.stringify({ claudeAiOauth: { ...j, expiresAt: j.expiresAt - 1000 } }))
            let r3 = await run()
            assert.deepEqual([row(r3, 'a').state, row(r3, 'a').reason, asks], ['failed', 'the live credentials match the slot of another account', []])
        })

        it('常駐者: 屬另一帳號之各狀態於第一次見到時記一行日誌與其警告, 狀態未變者不重複; 單次執行者只記存回', async function() {
            let noted = new Map()
            relogin('d')
            answer = 'd'
            for (let i = 0; i < 3; i++) {
                await run({ noted })
            }
            relogin('b')
            answer = 'b'
            fx.putSlot('b', { ...noUuid, refreshTokenExpiresAt: Date.now() + 27 * DAY })
            await run({ noted })
            await run({ noted })
            fx.putSlot('b', { ...noUuid, refreshTokenExpiresAt: Date.now() + 15 * DAY })
            await run({ noted })
            await run({ noted })
            assert.deepEqual(keepLines().filter((s) => !s.startsWith('警告: ')), ['使用中之登入屬於 d@x.com, 該帳號沒有槽位, 已備份使用中之憑證', '使用中之登入屬於 b@x.com, 其槽位為較新之登入, 不以舊登入覆寫', '存回 b@x.com 成功'])
            assert.equal(keepLines().length, 6)
        })

        it('與全域設定相同(以/login重新登入同一帳號): 存回, 槽位原有者備份; 其後不再問', async function() {
            relogin('a')
            answer = 'a'
            let old = text(slotFp('a'))
            let r = await run()
            assert.deepEqual([brief(r), text(slotFp('a')) === text(p.credPath), meta('a').source, backups('kept-credentials.json'), r.warnings], ['a*:saved b:valid', true, 'keep', [old], []])
            assert.deepEqual([brief(await run()), asks.length, keepLines()], ['a*:current b:valid', 1, ['存回 a@x.com 成功']])
        })

        it('問不到(沒有答案、拋錯、逾時): unconfirmed帶原因類別, 不存、不記日誌、不警告; 下次再問, 問到即存回', async function() {
            relogin('a')
            let old = text(slotFp('a'))
            let q = (o) => () => ({ ok: true, email: '', windows: [], ...o })
            for (let [f, why] of [
                [q({}), 'unknown'],
                [q({ profileErrorType: 'network' }), 'network'],
                [q({ ok: false, errorType: 'timeout', profileErrorType: 'auth' }), 'auth'], //查帳號與查額度之原因不同者取前者
                [q({ ok: false, errorType: 'unauthorized' }), 'unauthorized'],
                [q({ profileErrorType: 'Bearer fake-rt-a' }), 'unknown'], //不是類別字樣者不回顯
                [q({ email: 'not an email' }), 'unknown'],
                [() => null, 'unknown'],
                [() => Promise.reject(new Error('SENTINEL')), 'exception'],
                [() => new Promise(() => {}), 'timeout'],
            ]) {
                answer = f
                let r = await run({ askMs: 80 })
                assert.deepEqual([brief(r), row(r, 'a').reason, r.warnings], ['a*:unconfirmed b:valid', why, []], why)
            }
            assert.deepEqual([text(slotFp('a')) === old, asks.length, keepLines()], [true, 9, []])
            answer = 'a'
            assert.equal(brief(await run()), 'a*:saved b:valid')
        })

        it('問到一半憑證已改變(兩份檔仍已靜止: 以內容而不只以時間辨認): 前一答案作廢, 再問一次而以新答案為準; 仍變者視為問不到, 至多問兩次', async function() {
            let q = (who) => ({ ok: true, email: who === '' ? '' : `${who}@x.com`, windows: [] })
            for (let [n, second, state, reason] of [['b', 'b', 'saved', NOT_OWNER], ['b', '', 'unconfirmed', 'unknown'], ['a', 'a', 'saved', '']]) {
                fx.putSlot('b', { ...noUuid, refreshTokenExpiresAt: Date.now() + 15 * DAY })
                relogin('a')
                let old = text(slotFp('a'))
                asks = []
                answer = () => {
                    if (asks.length > 1) {
                        return q(second)
                    }
                    relogin(n, { refreshToken: 'second' })
                    return q('a') //答的是已換掉之權杖
                }
                let r = await run()
                assert.deepEqual([brief(r), row(r, 'a').reason, asks.length, text(slotFp('a')) === (n === 'a' ? text(p.credPath) : old), text(slotFp('b')) === text(p.credPath)], [`a*:${state} b:${second === 'b' ? 'in-use' : 'valid'}`, reason, 2, true, second === 'b'], state)
            }
            fx.putSlot('a', { ...noUuid, refreshTokenExpiresAt: Date.now() + 5 * DAY })
            relogin('a')
            let old = text(slotFp('a'))
            asks = []
            answer = () => {
                relogin('a', { refreshToken: `again-${asks.length}` })
                return q('a')
            }
            let r = await run()
            assert.deepEqual([brief(r), row(r, 'a').reason, asks.length, text(slotFp('a')) === old], ['a*:unconfirmed b:valid', 'changed', 2, true])
        })

        it('自己之槽位憑證已被清空: 視為不是同一次登入而問; 相符即存回', async function() {
            relogin('a')
            for (let [ans, b] of [['b', 'in-use'], ['a', 'valid']]) {
                fx.putSlot('b', { ...noUuid, refreshTokenExpiresAt: Date.now() + 15 * DAY })
                fs.writeFileSync(slotFp('a'), '{}')
                answer = ans
                assert.equal(brief(await run()), `a*:saved b:${b}`)
                assert.equal(text(slotFp(ans)) === text(p.credPath), true, ans)
            }
            assert.equal(asks.length, 2)
        })

        it('憑證帶帳號識別, 或登入期限與自己槽位相同(同一次登入之換發)者不問即存回, 到期不較晚者不寫; 尚未靜止者不問', async function() {
            for (let o of [{ refreshTokenExpiresAt: slotAuth('a').refreshTokenExpiresAt }, { accountUuid: 'uuid-a' }]) {
                relogin('a', o)
                assert.equal(brief(await run()), 'a*:saved b:valid', JSON.stringify(o))
            }
            relogin('a', { expiresAt: slotAuth('a').expiresAt })
            assert.equal(brief(await run()), 'a*:current b:valid')
            relogin('a', { expiresAt: Date.now() + 4 * 3600000 })
            age(p.credPath, 1000)
            assert.equal(brief(await run()), 'a*:settling b:valid')
            assert.deepEqual(asks, [])
        })

        it('詢問期間不持有槽位鎖與Claude Code之鎖; 設定資料夾為預設者不帶configDir', async function() {
            relogin('a')
            let held = []
            answer = () => {
                held = [path.join(p.slotsRoot, '_slots.lock'), ...p.credLocks.map((l) => l.dir), p.configLock.dir].filter((d) => fs.existsSync(d))
                return { ok: true, email: 'A@x.com ', windows: [] } //email之大小寫與空白不計
            }
            assert.equal(brief(await run({ p: { ...p, relocated: false } })), 'a*:saved b:valid')
            assert.deepEqual([held, asks], [[], [['', { useProfile: true, timeoutMs: 10000 }]]])
        })

        it('預設之getQuotaClaude: 所裝之版本須認得useProfile(不認得者會取本機帳號檔之email, 即恆為相符); 連不上者為unconfirmed', async function() {
            assert.equal((await getQuotaClaude('', { useProfile: 'x', configDir: p.configDir })).errorType, 'params')
            relogin('b')
            let old = text(slotFp('a'))
            let r = await keepClaude({ ...fx.opt, claudeExe: stub.exe }) //測試中不得外連(見testHome)
            assert.deepEqual([brief(r), row(r, 'a').reason, text(slotFp('a')) === old], ['a*:unconfirmed b:valid', 'network', true])
        })

        it('keepClaude: 以opt.funGetQuota問; 給了而不是函數者reject, 不動槽位', async function() {
            relogin('a')
            let old = text(slotFp('a'))
            await assert.rejects(keepClaude({ ...fx.opt, claudeExe: stub.exe, funGetQuota: 'x' }), /invalid opt\.funGetQuota/)
            assert.equal(text(slotFp('a')), old)
            answer = 'a'
            assert.deepEqual([brief(await keepClaude({ ...fx.opt, claudeExe: stub.exe, funGetQuota })), asks.length], ['a*:saved b:valid', 1])
        })
    })


    describe('使用中之登入已被清空(換新被拒)', function() {

        let rowOf = async (n) => (await listClaude(fx.opt)).find((x) => x.email === `${n}@x.com`)

        beforeEach(function() {
            putLiveCred('{}')
            settle()
        })

        it('其槽位照沒在使用者換新; 結果為relogin而寫明可切換過去; claudeList標明該列且可切換; 切換後即恢復', async function() {
            putExpired('a')
            putExpired('b')
            let r = await run()
            assert.deepEqual([brief(r), row(r, 'a').reason, calledSlots()], ['a*:relogin b:renewed', LIVE_GONE.usable, ['a', 'b']])
            assert.deepEqual([slotAuth('a').refreshToken, keepLines()], ['fake-rt-a+1', ['換新 a@x.com 成功', '換新 b@x.com 成功']])
            let a = await rowOf('a')
            assert.deepEqual([a.active, a.switchable, a.signedOut, a.relogin], [false, true, true, undefined])
            assert.equal((await rowOf('b')).signedOut, undefined)
            await switchClaude('a@x.com', fx.opt)
            assert.deepEqual([readJ(p.credPath).claudeAiOauth.refreshToken, (await rowOf('a')).signedOut], ['fake-rt-a+1', undefined])
            settle()
            assert.equal(brief(await run()), 'a*:current b:valid')
        })

        it('槽位尚未到期者不換新而仍可切換過去; 可能過期者不可切換而於到期後自動試換; 已被清空者亦須重新登入; 讀不到者帶檔名; 結果另帶slot, 其state與switchable皆與claudeList一致', async function() {
            for (let [prep, reason, slot] of [
                [() => fx.putSlot('a'), LIVE_GONE.usable, { state: 'usable', reason: '', switchable: true }],
                [() => fs.writeFileSync(slotFp('a'), '{}'), LIVE_GONE.cleared, { state: 'relogin', reason: '', switchable: false }],
                [() => [fx.putSlot('a'), markStale('a'), age(slotFp('a'), 5000)], LIVE_GONE.stale, { state: 'stale', reason: '', switchable: false }],
                [() => [fx.putSlot('a', { refreshTokenExpiresAt: Date.now() - 1 }), markStale('a')], LIVE_GONE.cleared, { state: 'relogin', reason: '', switchable: false }], //登入已過期者, 到期後亦不會試換
                [() => [fx.putSlot('a'), fs.writeFileSync(slotFp('a', '.claude.json'), 'x')], `${LIVE_GONE.unreadable} (.claude.json)`, { state: 'unreadable', reason: '.claude.json', switchable: false }],
            ]) {
                fs.rmSync(slotFp('a', 'meta.json'), { force: true })
                prep()
                let r = await run({ noted: new Map() })
                let a = await rowOf('a')
                assert.deepEqual([brief(r), row(r, 'a').reason, row(r, 'a').slot, a.switchable, a.signedOut, a.slotState, row(r, 'a').stale === true], ['a*:relogin', reason, slot, slot.switchable, true, slot.state, a.stale === true])
            }
            let line = '使用中之 a@x.com 須重新登入(於Claude Code執行/login)'
            assert.deepEqual(keepLines(), [`${line}, 其槽位之登入仍可用, 可切換過去`, line, `${line}, 其槽位可能過期, 到期後自動試換`, line, `${line}, 其槽位讀不到 .claude.json`])
            assert.deepEqual(stub.calls(), [])
        })

        it('槽位換新未成者帶其原因: 登入未過期而未標記可能過期者仍可切換過去(同claudeList), 標記者不可; 其警告列於結果; 常駐者之日誌各記一行', async function() {
            stub.plan({ default: { mode: 'same', code: 1 } })
            let why = 'the credentials did not change (claude exited with code 1)'
            let real = stubs.stub(fs, 'renameSync', (a, b) => {
                if (b === slotFp('a', '.claude.json')) {
                    throw sysErr('EROFS')
                }
                return real(a, b)
            })
            for (let stale of [false, true]) {
                fx.putSlot('a', { expiresAt: Date.now() - 1000 })
                if (stale) {
                    stubs.restore()
                    markStale('a')
                    age(slotFp('a'), 5000)
                }
                let n = keepLines().length
                let r = await run({ noted: new Map() })
                assert.deepEqual([row(r, 'a').state, row(r, 'a').reason, row(r, 'a').slot, (await rowOf('a')).switchable], [
                    'relogin',
                    `${LIVE_GONE.failed} (${why})${stale ? ', it may be stale' : ', but it can still be switched to'}`,
                    { state: 'failed', reason: why, switchable: !stale },
                    !stale,
                ])
                assert.deepEqual([row(r, 'a').stale === true, (await rowOf('a')).slotState], stale ? [true, 'stale'] : [false, 'usable'])
                assert.deepEqual(r.warnings, stale ? [] : ['the account profile in the slot of a@x.com was not restored (code EROFS)'])
                assert.deepEqual(keepLines().slice(n), [`換新 a@x.com 未成(${why}), 下次再試`, ...r.warnings.map((w) => `警告: ${w}`), `使用中之 a@x.com 須重新登入(於Claude Code執行/login)${stale ? ', 其槽位可能過期, 到期後自動試換' : ', 其槽位之登入仍可用, 可切換過去'}`])
            }
        })

        it('槽位標記可能過期而已到期: 換新成功即清除標記, 結果不再標明', async function() {
            putExpired('a')
            markStale('a')
            age(slotFp('a'), 5000)
            let r = await run()
            assert.deepEqual([row(r, 'a'), (await rowOf('a')).switchable], [{ email: 'a@x.com', active: true, state: 'relogin', reason: LIVE_GONE.usable, slot: { state: 'usable', reason: '', switchable: true } }, true])
        })

        it('槽位換新被拒者: 須重新登入, 日誌記其槽位之結果', async function() {
            putExpired('a')
            stub.plan({ default: { mode: 'clear' } })
            let r = await run()
            assert.deepEqual([brief(r), row(r, 'a').reason, keepLines()], ['a*:relogin', LIVE_GONE.cleared, ['a@x.com 須重新登入(登入憑證已不可用), 不再嘗試']])
        })

        it('登入期限已到(未遭清空)者不在此列: 槽位仍屬使用中者, 不換新', async function() {
            putExpired('a')
            putLiveCred(cred('a', { refreshTokenExpiresAt: Date.now() - 1 }))
            settle()
            let r = await run()
            assert.deepEqual([brief(r), row(r, 'a').reason, stub.calls(), (await rowOf('a')).signedOut], ['a*:relogin', LIVE_GONE.relogin, [], undefined])
        })
    })


    describe('認定帳號: 兩份檔可能不屬同一帳號時, 不寫錯槽位、不換新使用中者', function() {

        let noUuid = { accountUuid: undefined }

        it('使用中憑證與另一槽位為同一份: 不存回全域設定所記之帳號; 該槽位之帳號使用中, 雖已到期亦不換新', async function() {
            putExpired('b', noUuid)
            putLiveCred(text(slotFp('b')))
            settle()
            let before = text(slotFp('a'))
            let r = await run()
            assert.deepEqual([brief(r), row(r, 'a').reason, row(r, 'b').reason], ['a*:saved b:in-use', NOT_OWNER, IN_USE.live])
            assert.deepEqual([text(slotFp('a')) === before, stub.calls()], [true, []])
        })

        it('不帶識別之憑證其登入期限與另一槽位相同(全域設定仍為先前帳號, 已滿60秒; 他方已換發): 問過才判, 屬該帳號者存回該帳號之槽位, 問不到者不寫入, 即全域設定所記者存回; 該槽位視為使用中而不換新', async function() {
            let at = Date.now() + 20 * DAY
            putExpired('b', { ...noUuid, refreshTokenExpiresAt: at })
            putLiveCred(cred('b', { ...noUuid, refreshToken: 'b-new', expiresAt: Date.now() + 2 * 3600000, refreshTokenExpiresAt: at + 60000 }))
            settle()
            let liveText = text(p.credPath)
            for (let [near, late] of [[false, false], [false, true], [true, false], [true, true]]) { //near, 自己之槽位之登入期限: 不相同, 或亦相同(兩槽位皆在寬容內, 離線分不出); late, 自己之槽位到期較晚者: 仍須先問, 不得逕當成槽位已是最新而不警告
                for (let [ans, state] of [['b', 'saved'], ['', 'unconfirmed'], ['a', near && late ? 'current' : 'saved']]) { //同一次登入而槽位較晚者才算槽位較新; 使用中為較新之登入者, 槽位之access token到期雖較晚仍存回
                    fx.putSlot('a', { ...noUuid, ...(near ? { refreshTokenExpiresAt: at + 60000 } : {}), ...(late ? { expiresAt: Date.now() + 3 * 3600000 } : {}) })
                    putExpired('b', { ...noUuid, refreshTokenExpiresAt: at })
                    let before = text(slotFp('a'))
                    let beforeB = text(slotFp('b'))
                    asks = []
                    answer = ans
                    let r = await run()
                    let label = `${near} ${late} ${ans}`
                    assert.deepEqual([row(r, 'a').state, asks.length, text(slotFp('a')) === (ans === 'a' && state === 'saved' ? liveText : before), near && ans !== 'b' ? true : text(slotFp('b')) === (ans === 'b' ? liveText : beforeB)], [state, 1, true, true], label)
                    assert.equal(r.warnings.length, ans === 'b' ? 1 : 0, label)
                    if (!near) {
                        assert.deepEqual([row(r, 'b').state, stub.calls()], ['in-use', []], label)
                    }
                }
            }
        })

        it('兩份檔之帳號識別不同(登入或切換進行中): 只跳過所牽涉之兩帳號, 其餘照常', async function() {
            putExpired('b')
            putExpired('c')
            putExpired('a')
            putLiveCred(cred('b', { refreshToken: 'b-new' }))
            settle()
            let r = await run()
            assert.deepEqual([brief(r), row(r, 'a').reason, row(r, 'b').reason], ['a:in-use b:in-use c:renewed', IN_USE.mixed, IN_USE.mixed])
        })

        it('沒有憑證檔而全域設定仍有帳號: 該帳號不換新; 兩者皆無(未登入)者全部照常換新', async function() {
            putExpired('a')
            putExpired('b')
            fs.rmSync(p.credPath)
            let r = await run()
            assert.deepEqual([brief(r), row(r, 'a').reason], ['a:in-use b:renewed', IN_USE.noFile])
            assert.deepEqual((await listClaude(fx.opt)).map((x) => x.signedOut), [undefined, undefined]) //沒有憑證檔者不是登入被清空
            putLiveConfig({})
            assert.equal(brief(await run()), 'a:renewed b:valid')
        })

        it('有憑證而全域設定沒有帳號: 依識別、權杖或登入期限認出者不換新, 其餘照常; 完全無從辨認者各帳號照列而一律不換新、不改寫, 另列認不出者一列並警告', async function() {
            putExpired('b')
            putExpired('a', { refreshTokenExpiresAt: Date.now() + 9 * DAY })
            putLiveConfig({})
            for (let o of [{ refreshToken: 'x' }, { ...noUuid, refreshToken: 'fake-rt-a', refreshTokenExpiresAt: undefined }, { ...noUuid, refreshToken: 'x', refreshTokenExpiresAt: slotAuth('a').refreshTokenExpiresAt }]) {
                putExpired('b')
                putLiveCred(cred('a', o))
                assert.equal(brief(await run()), 'a:in-use b:renewed', JSON.stringify(o))
            }
            putExpired('b')
            putLiveCred(cred('a', { ...noUuid, refreshToken: 'x', refreshTokenExpiresAt: undefined }))
            fx.putSlot('c')
            putExpired('d', { refreshToken: '' })
            putExpired('e')
            fs.writeFileSync(slotFp('e', '.claude.json'), 'null')
            let n = stub.calls().length
            let before = ['a', 'b', 'c', 'd', 'e'].map((k) => [text(slotFp(k)), text(slotFp(k, '.claude.json')), meta(k)])
            let why = 'can not identify the live account while a slot can not be read (slot e@x.com: invalid .claude.json: must be a JSON object); a copy of its credentials was kept in the _backup folder of the slots root (kept-live-credentials.json.<time>.bak). First sign in to that account with claudeLogin, so that its slot holds a login of its own, and only then sign in with Claude Code again'
            let r = await run()
            assert.deepEqual([r.action, r.reason, r.accounts[0], brief({ accounts: r.accounts.slice(1) }), stub.calls().length - n], ['done', '', { email: '', active: true, state: 'unknown', reason: r.accounts[0].reason }, 'a:in-use b:in-use c:valid d:relogin e:unreadable', 0])
            assert.deepEqual([row(r, 'a').reason, row(r, 'b').reason], [IN_USE.unsure, IN_USE.unsure])
            assert.equal(r.accounts[0].reason, why)
            assert.equal(r.warnings.filter((w) => w === why).length, 1)
            assert.deepEqual([backups('kept-live-credentials.json'), asks], [[text(p.credPath)], []])
            assert.deepEqual(['a', 'b', 'c', 'd', 'e'].map((k) => [text(slotFp(k)), text(slotFp(k, '.claude.json')), meta(k)]), before)
        })

        it('有憑證而全域設定沒有帳號且無從辨認: 使用中之檔剛變動者同樣照列而不換新; 認得出(任一槽位之權杖相同)者其他帳號照常換新', async function() {
            putExpired('b')
            putLiveConfig({})
            putLiveCred(cred('a', { ...noUuid, refreshToken: 'x', refreshTokenExpiresAt: undefined }))
            for (let still of [true, false]) {
                if (still) {
                    settle()
                }
                let r = await run()
                assert.deepEqual([r.action, r.accounts[0].email, r.accounts[0].state, brief({ accounts: r.accounts.slice(1) }), row(r, 'b').reason], ['done', '', 'unknown', 'a:valid b:in-use', IN_USE.unsure], String(still))
                putLiveCred(cred('a', { ...noUuid, refreshToken: 'x', refreshTokenExpiresAt: undefined }))
            }
            assert.deepEqual(stub.calls(), [])
            putLiveCred(cred('a', { ...noUuid, refreshToken: slotAuth('a').refreshToken, refreshTokenExpiresAt: undefined }))
            settle()
            assert.equal(brief(await run()), 'a:in-use b:renewed')
        })

        it('有憑證而全域設定沒有帳號之日誌與警告: 認不出者常駐時記一行而狀態未變不重複, 單次執行不記; 等到槽位鎖後檔案才變動者, 鎖之警告照樣帶回; 認得出而存不進去者記所屬帳號', async function() {
            let lock = path.join(p.slotsRoot, '_slots.lock')
            let blind = () => putLiveCred(cred('a', { ...noUuid, refreshToken: 'x', refreshTokenExpiresAt: undefined }))
            putLiveConfig({})
            blind()
            settle()
            assert.deepEqual([(await run()).accounts[0].state, keepLines()], ['unknown', []])
            let noted = new Map()
            for (let i = 0; i < 3; i++) {
                await run({ noted })
            }
            assert.deepEqual(keepLines(), ['認不出使用中之登入屬於哪個帳號'])

            let mkdir = stubs.stub(fs, 'mkdirSync', (d, ...a) => {
                let v = mkdir(d, ...a)
                if (path.resolve(String(d)) === path.resolve(lock)) {
                    blind()
                }
                return v
            })
            let rm = stubs.stub(fs, 'rmSync', (d, ...a) => {
                if (path.resolve(String(d)) === path.resolve(lock)) {
                    throw sysErr('EBUSY')
                }
                return rm(d, ...a)
            })
            let r = await run()
            stubs.restore()
            assert.deepEqual([r.accounts[0].state, r.warnings.filter((w) => w.startsWith('lock '))], ['unknown', ['lock not released: _slots.lock (others wait until it is stale)']])
            fs.rmSync(lock, { recursive: true })

            putExpired('b')
            putLiveCred(cred('b', { refreshToken: 'b-new' }))
            settle()
            let rename = stubs.stub(fs, 'renameSync', (a, b) => {
                if (b === slotFp('b')) {
                    throw sysErr('EROFS')
                }
                return rename(a, b)
            })
            await run({ noted })
            stubs.restore()
            assert.match(keepLines().at(-1), /^存回 b@x\.com 未成\(/)
        })

        it('另一設定資料夾正在使用之帳號不換新; 該夾之憑證檔已不存在或已登出者照常換新', async function() {
            let other = getClaudePaths({ ...fx.opt, configDir: path.join(fx.root, 'cfg2'), globalConfigPath: path.join(fx.root, 'claude2.json') })
            fs.mkdirSync(other.configDir)
            fs.writeFileSync(other.credPath, cred('b', { refreshToken: 'b-new' }))
            fs.writeFileSync(other.globalConfigPath, JSON.stringify({ oauthAccount: profile('b') }))
            await listClaude({ configDir: other.configDir, globalConfigPath: other.globalConfigPath, slotsRoot: p.slotsRoot }) //記下該夾之使用中帳號
            putExpired('b')
            let r = await run()
            assert.deepEqual([brief(r), row(r, 'b').reason], ['a*:current b:in-use', IN_USE.other])
            fs.writeFileSync(other.credPath, 'half writ') //讀不到者依紀錄視為使用中
            assert.equal(brief(await run()), 'a*:current b:in-use')
            fs.writeFileSync(other.credPath, '{}')
            assert.equal(brief(await run()), 'a*:current b:renewed')
            putExpired('b')
            fs.rmSync(other.credPath)
            assert.equal(brief(await run()), 'a*:current b:renewed')
        })

        it('同一email之槽位其實屬他帳號(識別不同): 不存回', async function() {
            putLiveCred(cred('a', { accountUuid: 'uuid-new', refreshToken: 'n', expiresAt: Date.now() + 2 * 3600000 }))
            putLiveConfig({ oauthAccount: { ...profile('a'), accountUuid: 'uuid-new' } })
            settle()
            let before = text(slotFp('a'))
            let r = await run()
            assert.deepEqual([brief(r), row(r, 'a').reason, text(slotFp('a')) === before], ['a*:failed', 'the slot of this email belongs to another account', true])
        })
    })


    describe('整次不動作', function() {

        it('前一次切換未完成: switch-incomplete, 同rotateClaude之原因; 不動任何檔、不記日誌', async function() {
            putExpired('b')
            putExpired('c')
            let marker = await cutSwitch()
            let snap = () => JSON.stringify(['a', 'b', 'c'].map((n) => text(slotFp(n))).concat(live().map(text), logLines()))
            let before = snap()
            let r = await run()
            assert.deepEqual([r, snap() === before, stub.calls()], [{ action: 'switch-incomplete', reason: 'the last switch did not finish, switch to an account by hand to finish it', accounts: [], warnings: [] }, true, []])
            let q = await rotateClaude({ ...fx.opt, funGetQuota: fx.quota({}) })
            assert.deepEqual([q.action, q.reason], [r.action, r.reason])
            //標記讀不到者亦同
            fs.writeFileSync(path.join(p.slotsRoot, marker), 'x')
            let r2 = await run()
            assert.equal(r2.action, 'switch-incomplete')
            assert.ok(r2.reason.includes(marker))
        })

        it('使用中之檔讀不到或格式不合: error, 不換新任何槽位', async function() {
            putExpired('b')
            putLiveCred('half writ')
            let r = await run()
            assert.deepEqual([r.action, r.reason, r.accounts, stub.calls()], ['error', 'can not parse .credentials.json', [], []])
            putLiveCred(cred('a'))
            fs.writeFileSync(p.globalConfigPath, '[]')
            assert.deepEqual((await run()).reason, 'invalid global config: must be a JSON object')
        })

        it('keepClaude: 參數無效者reject(不回顯其值), 不動任何檔; 其餘錯誤以結果表達', async function() {
            for (let o of [{ configDir: '' }, { slotsRoot: 5 }, { globalConfigPath: 'a\u{0}SENTINEL' }, { claudeExe: '' }, { claudeExe: 'a\u{0}SENTINEL' }]) {
                await assert.rejects(keepClaude({ ...fx.opt, ...o }), (err) => /^invalid opt\./.test(err.message) && !err.message.includes('SENTINEL'), Object.keys(o)[0])
            }
            await assert.rejects(keepClaude([]), /invalid opt/)
            putLiveCred('half writ')
            assert.equal((await keepClaude({ ...fx.opt, claudeExe: stub.exe })).action, 'error')
        })

        it('keepClaude: 以opt.claudeExe換新; opt.switchLog指定日誌路徑或關閉', async function() {
            //keepClaude即不帶內部設定之keepOnce; 行程清單以替身給予: 真實者列不出或逾時即多一行警告, 隨機器負載而異
            let keep = (o) => keepOnce({ ...fx.opt, claudeExe: stub.exe, ...o }, { exec: noList })
            putExpired('b')
            let fp = path.join(fx.root, 'my.log')
            let r = await keep({ switchLog: fp })
            assert.deepEqual([brief(r), logLines(), /維持登入: 換新 b@x\.com 成功\n$/.test(text(fp))], ['a*:current b:renewed', [], true])
            putExpired('b')
            assert.equal(brief(await keep({ switchLog: false })), 'a*:current b:renewed')
            assert.deepEqual(logLines(), [])
        })
    })


    describe('與切換、收錄、登入互斥', function() {

        let lockDir = () => path.join(p.slotsRoot, '_slots.lock')

        it('換新進行中之切換等它完成, 裝上使用中者為換新後之憑證; 其間不占用Claude Code之鎖', async function() {
            putExpired('b')
            stub.plan({ default: { mode: 'gate' } })
            let pk = run()
            await until(() => fs.existsSync(stub.fp('started')), 'started')
            assert.deepEqual([...p.credLocks, p.configLock].map((l) => fs.existsSync(l.dir)), [false, false, false, false])
            let ps = switchClaude('b@x.com', fx.opt)
            await new Promise((resolve) => setTimeout(resolve, 600)) //切換已在等候(否定斷言之觀察窗)
            assert.equal(fx.liveUuid(), 'uuid-a')
            assert.deepEqual([...p.credLocks, p.configLock].map((l) => fs.existsSync(l.dir)), [false, false, false, false])
            fs.writeFileSync(stub.fp('gate'), '')
            assert.equal(brief(await pk), 'a*:current b:renewed')
            assert.equal((await ps).to, 'b@x.com')
            assert.equal(readJ(p.credPath).claudeAiOauth.refreshToken, 'fake-rt-b+1')
        })

        it('取得鎖後重讀重判: 等候期間已由他方換新者不再換新, 已被切換為使用中者不換新', async function() {
            putExpired('b')
            let lk = await acquireSlotsLock(p.slotsRoot)
            let pk = run()
            await new Promise((resolve) => setTimeout(resolve, 400)) //已於鎖外判為應換新而在等候
            fx.putSlot('b')
            await lk.release()
            assert.deepEqual([brief(await pk), stub.calls()], ['a*:current b:valid', []])

            putExpired('b')
            let lk2 = await acquireSlotsLock(p.slotsRoot)
            let pk2 = run()
            await new Promise((resolve) => setTimeout(resolve, 400))
            putLiveCred(text(slotFp('b')))
            putLiveConfig({ oauthAccount: profile('b') })
            await lk2.release()
            let r2 = await pk2
            assert.deepEqual([row(r2, 'b').state, row(r2, 'b').reason, stub.calls()], ['in-use', IN_USE.live, []])
        })

        it('等候期間使用中帳號已改變: 不存回, 兩槽位皆不動', async function() {
            fx.putSlot('c')
            let at = slotAuth('a').refreshTokenExpiresAt
            putLiveCred(cred('a', { refreshToken: 'a-live', expiresAt: Date.now() + 2 * 3600000, refreshTokenExpiresAt: at }))
            settle()
            let before = ['a', 'c'].map((n) => text(slotFp(n)))
            let lk = await acquireSlotsLock(p.slotsRoot)
            let pk = run()
            await new Promise((resolve) => setTimeout(resolve, 400)) //已於鎖外判為應存回而在等候
            putLiveCred(cred('c', { refreshToken: 'c-live', expiresAt: Date.now() + 3 * 3600000 }))
            putLiveConfig({ oauthAccount: profile('c') })
            settle()
            await lk.release()
            let r = await pk
            assert.deepEqual([row(r, 'a').state, row(r, 'a').reason, ['a', 'c'].map((n) => text(slotFp(n)))], ['settling', 'claude.json', before])
        })

        it('他方持有至等候上限: 維持者busy且同次不再等; 切換與收錄以SLOTS_BUSY拒絕而各檔未動; 輪換為busy; 登入保留暫存資料夾', async function() {
            for (let n of ['b', 'c']) {
                putExpired(n)
            }
            let lk = await acquireSlotsLock(p.slotsRoot)
            let snap = () => JSON.stringify(['a', 'b', 'c'].map((n) => text(slotFp(n))).concat(live().map(text)))
            let before = snap()
            let t0 = Date.now()
            let busy = { code: 'SLOTS_BUSY', message: 'the account slots are being renewed or written by another process, please try again in a few minutes' }
            let [r, , , q, login] = await Promise.all([
                run(),
                assert.rejects(switchClaude('b@x.com', fx.opt), busy),
                assert.rejects(captureClaude(fx.opt), busy),
                rotateClaude({ ...fx.opt, funGetQuota: fx.quota({ a: [win(100)] }) }),
                saveLogin({ slotsRoot: p.slotsRoot, credText: cred('b'), oauthAccount: profile('b'), staging: 'STAGING' }, 500).catch((err) => err),
            ])
            assert.deepEqual([brief(r), stub.calls()], ['a*:current b:busy c:busy', []])
            assert.deepEqual([q.action, q.to, q.reason], ['busy', '', 'the account slots are being renewed or written by another process'])
            assert.deepEqual([login.code, login.staging, login.message.startsWith('login finished but ')], ['SLOTS_BUSY', 'STAGING', true])
            assert.equal(snap(), before)
            assert.ok(Date.now() - t0 >= SLOTS_WAIT_MS && Date.now() - t0 < 2 * SLOTS_WAIT_MS, String(Date.now() - t0))
            assert.deepEqual([fs.existsSync(lockDir()), keepLines()], [true, []])
            await lk.release()
            assert.equal(brief(await run()), 'a*:current b:renewed c:renewed')
        })

        it('持鎖者異常結束而留下之鎖: 逾殘留判定即接手', async function() {
            putExpired('b')
            fs.mkdirSync(lockDir())
            age(lockDir(), SLOTS_STALE_MS - 1500)
            assert.equal(brief(await run()), 'a*:current b:renewed')
            assert.equal(fs.existsSync(lockDir()), false)
        })

        it('等候期間出現未完成之切換(標記): 不存回亦不換新, 皆為busy而寫明原因; 各檔未動', async function() {
            fx.putSlot('b')
            let name = await cutSwitch() //只取其標記之檔名
            fs.rmSync(path.join(p.slotsRoot, name))
            fx.resetLive('a')
            putExpired('b')
            putLiveCred(cred('a', { refreshToken: 'a-live', expiresAt: Date.now() + 2 * 3600000, refreshTokenExpiresAt: slotAuth('a').refreshTokenExpiresAt }))
            settle()
            let before = ['a', 'b'].map((n) => text(slotFp(n)))
            let lk = await acquireSlotsLock(p.slotsRoot)
            let pk = run()
            await new Promise((resolve) => setTimeout(resolve, 400)) //已於鎖外判為應存回而在等候
            fs.writeFileSync(path.join(p.slotsRoot, name), 'x')
            await lk.release()
            let r = await pk
            assert.deepEqual([brief(r), r.accounts.map((a) => a.reason.includes(name)), ['a', 'b'].map((n) => text(slotFp(n))), stub.calls()], ['a*:busy b:busy', [true, true], before, []])
            fs.rmSync(path.join(p.slotsRoot, name))
            assert.equal(brief(await run()), 'a*:saved b:renewed') //對照
        })

        //steal, 他方接手槽位鎖(修改時間與原者不同)
        let steal = () => {
            fs.rmdirSync(lockDir())
            fs.mkdirSync(lockDir())
            age(lockDir(), 2000)
        }

        it('記下「已核對為最新」之前鎖被接手: 不寫槽位, 結果仍為current(下次再記)', async function() {
            setRecord('a', 600000)
            setMeta('a')
            let before = text(slotFp('a', 'meta.json'))
            let done = false
            let real = stubs.stub(fs, 'readFileSync', (f, ...a) => {
                let v = real(f, ...a)
                if (!done && f === slotFp('a', 'meta.json') && fs.existsSync(lockDir())) {
                    done = true
                    steal()
                }
                return v
            })
            let r = await run()
            stubs.restore()
            assert.deepEqual([done, brief(r), text(slotFp('a', 'meta.json')) === before, fs.existsSync(lockDir())], [true, 'a*:current', true, true])
            fs.rmdirSync(lockDir())
            await run()
            assert.equal(meta('a').source, 'keep') //對照: 沒有被接手者記下
        })

        it('取得鎖後本行程停頓而鎖已被接手: 不起子行程, failed; 動槽位之前即失去者不留紀錄, 已留紀錄者由其後取得鎖者復原; 不刪他方之鎖', async function() {
            let rec = path.join(p.slotsRoot, '_renewing-b@x.com.json')
            putExpired('b')
            let before = text(slotFp('b'))
            let check = (r, hasRec) => {
                assert.deepEqual([row(r, 'b').state, row(r, 'b').reason, stub.calls()], ['failed', 'lock lost: _slots.lock', []])
                assert.deepEqual([fs.existsSync(rec), text(slotFp('b')) === before, fs.existsSync(lockDir())], [hasRec, true, true])
                fs.rmdirSync(lockDir())
            }
            let getExe = () => {
                steal()
                return stub.exe
            }
            check(await run({ getExe }), false)

            let real = stubs.stub(fs, 'mkdirSync', (d, ...a) => {
                let v = real(d, ...a)
                if (path.basename(String(d)) === '_renew') { //工作夾: 起子行程前之最後一步
                    steal()
                }
                return v
            })
            let r = await run()
            stubs.restore()
            check(r, true)

            let r2 = await run()
            assert.deepEqual([brief(r2), calledSlots(), fs.existsSync(rec)], ['a*:current b:renewed', ['b'], false])
        })

        it('起子行程之前之各步(留下未完成之紀錄、試寫槽位、清空工作夾)之間鎖被接手: 其後各步不做, 不起子行程, failed', async function() {
            putExpired('b')
            await run({ getExe: () => 'x:\\none.exe' }) //使用中者先記下已核對, 其後只有b須取槽位鎖
            for (let [at, after] of [['寫 _renewing-b@x.com.json', '寫 b@x.com/.keep-probe'], ['刪 b@x.com/.keep-probe', '建 _renew']]) {
                fs.rmSync(path.join(p.slotsRoot, '_renewing-b@x.com.json'), { force: true })
                let trace = async (isTaken) => {
                    let ops = []
                    for (let [key, op, i] of [['renameSync', '寫', 1], ['unlinkSync', '刪', 0], ['rmSync', '刪', 0], ['mkdirSync', '建', 0]]) {
                        let real = stubs.stub(fs, key, (...a) => {
                            let v = real(...a)
                            let name = path.relative(p.slotsRoot, a[i]).replaceAll('\\', '/')
                            if (/^(?:_renew|b@x\.com\/)/.test(name)) {
                                ops.push(`${op} ${name}`)
                                if (isTaken && ops.at(-1) === at) {
                                    steal()
                                }
                            }
                            return v
                        })
                    }
                    let r = await run(isTaken ? {} : { getExe: () => 'x:\\none.exe' })
                    stubs.restore()
                    return { ops, r }
                }
                let { ops, r } = await trace(true)
                assert.deepEqual([ops.at(-1), row(r, 'b').state, row(r, 'b').reason, stub.calls()], [at, 'failed', 'lock lost: _slots.lock', []])
                fs.rmdirSync(lockDir())
                let all = (await trace(false)).ops //對照: 沒有被接手者, 下一步即為after
                assert.equal(all[all.indexOf(at) + 1], after, all.join('\n'))
            }
        })

        it('換新期間鎖被接手: 不寫不刪槽位內之檔, 不刪他方之鎖', async function() {
            putExpired('b')
            stub.plan({ default: { mode: 'gate' } })
            let pk = run()
            await until(() => fs.existsSync(stub.fp('started')), 'started')
            fs.rmdirSync(lockDir())
            let other = await acquireDirLock(lockDir(), { staleMs: SLOTS_STALE_MS })
            age(lockDir(), 2000) //他方之鎖, 修改時間與原者不同
            fs.writeFileSync(stub.fp('gate'), '')
            let r = await pk
            assert.deepEqual([row(r, 'b').state, row(r, 'b').reason], ['failed', 'lock lost: _slots.lock'])
            assert.deepEqual([fs.existsSync(lockDir()), fs.existsSync(path.join(slotDir('b'), 'backups')), meta('b').source], [true, true, undefined])
            fs.rmdirSync(lockDir())
            await other.release()
        })

        it('寫入槽位之三檔, 每檔之前各核對仍持有鎖: 寫妥其一後鎖被接手者, 其後各檔不寫(存回、切換、收錄、登入皆同)', async function() {
            let FILES = ['.claude.json', '.credentials.json', 'meta.json']
            let acts = {
                '存回': run,
                '切換': () => switchClaude('b@x.com', fx.opt),
                '收錄': () => captureClaude(fx.opt),
                '登入': () => saveLogin({ slotsRoot: p.slotsRoot, credText: cred('a', { refreshToken: 'login-rt' }), oauthAccount: profile('a'), staging: '' }),
            }
            for (let [label, act] of Object.entries(acts)) {
                for (let i of [0, 1, 2]) { //2為對照: 三檔皆寫妥後才被接手
                    fx.putSlot('a')
                    fx.putSlot('b')
                    putLiveCred(cred('a', { refreshToken: 'live-rt', expiresAt: Date.now() + 2 * 3600000, refreshTokenExpiresAt: slotAuth('a').refreshTokenExpiresAt }))
                    putLiveConfig({ oauthAccount: profile('a') })
                    settle()
                    let writes = []
                    let real = stubs.stub(fs, 'renameSync', (a, b) => {
                        let v = real(a, b)
                        if (path.dirname(b) === slotDir('a')) {
                            writes.push(path.basename(b))
                            if (writes.length === i + 1) {
                                steal()
                            }
                        }
                        return v
                    })
                    let r = await act().catch((err) => err)
                    stubs.restore()
                    assert.deepEqual(writes, FILES.slice(0, i + 1), `${label} ${i}`)
                    if (i < 2) {
                        assert.deepEqual(label === '存回' ? [row(r, 'a').state, row(r, 'a').reason] : [r.code, r.message], [label === '存回' ? 'failed' : 'LOCK_LOST', 'lock lost: _slots.lock'], `${label} ${i}`)
                    }
                    fs.rmdirSync(lockDir())
                    fx.resetLive('a')
                }
            }
        })

        it('登入所存回之槽位原有者不是該帳號而須先備份: 備份之前鎖被接手者, 不備份亦不寫', async function() {
            let backups = () => {
                let dir = path.join(p.slotsRoot, '_backup')
                return fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.startsWith('replaced-credentials.')).length : 0
            }
            let login = () => saveLogin({ slotsRoot: p.slotsRoot, credText: cred('a', { refreshToken: 'login-rt' }), oauthAccount: profile('a'), staging: '' })
            fx.putSlot('a')
            fs.writeFileSync(slotFp('a'), cred('b'))
            let before = text(slotFp('a'))
            let isStolen = false
            let real = stubs.stub(fs, 'readFileSync', (fp, ...rest) => {
                let v = real(fp, ...rest)
                if (!isStolen && path.resolve(String(fp)) === path.resolve(slotFp('a'))) {
                    isStolen = true
                    steal()
                }
                return v
            })
            let err = await login().catch((err) => err)
            stubs.restore()
            assert.deepEqual([isStolen, err.code, err.message, text(slotFp('a')) === before, backups()], [true, 'LOCK_LOST', 'lock lost: _slots.lock', true, 0])
            fs.rmdirSync(lockDir())
            await login() //對照: 沒有被接手者先備份再寫
            assert.deepEqual([text(slotFp('a')) === cred('a', { refreshToken: 'login-rt' }), backups()], [true, 1])
        })

        it('換新後之復原, 每次寫入與刪除之前各核對仍持有鎖: 於任一步之後被接手者, 其後不寫不刪, failed, 未完成之紀錄留給其後取得鎖者復原', async function() {
            this.timeout(170000)
            let rec = '_renewing-b@x.com.json'
            //ops, 子行程結束後本行程於槽位根內之改名(寫入)與刪除, 依序; 第k項之後鎖被接手(0為不接手). 槽位內另有Claude Code之殘留鎖
            let trace = async (mode, k) => {
                fs.rmSync(path.join(p.slotsRoot, rec), { force: true })
                fs.rmSync(path.join(p.slotsRoot, '_backup'), { recursive: true, force: true }) //留著者, 同一次登入之舊份於寫入新份後刪去, 步數即與基準不同
                fs.rmSync(slotDir('b'), { recursive: true, force: true })
                putExpired('b')
                fs.rmSync(stub.fp('calls.jsonl'), { force: true })
                stub.plan({ default: { mode } })
                let ops = []
                let note = (op, fp) => {
                    let name = path.relative(p.slotsRoot, fp).replaceAll('\\', '/').replace(/\.\d{4}-.*\.bak$/, '')
                    if (!fs.existsSync(stub.fp('calls.jsonl')) || name.startsWith('..') || name.startsWith('_slots.lock') || name.startsWith('_active') || name.startsWith('_switch.log')) {
                        return
                    }
                    ops.push(`${op} ${name}`)
                    if (ops.length === 1) {
                        for (let n of ['.oauth_refresh.lock', '.storage-write.lock']) {
                            fs.mkdirSync(slotFp('b', n))
                            age(slotFp('b', n), 3600000)
                        }
                    }
                    if (ops.length === k) {
                        steal()
                    }
                }
                for (let [key, op, at] of [['renameSync', '寫', 1], ['unlinkSync', '刪', 0], ['rmSync', '刪', 0]]) {
                    let real = stubs.stub(fs, key, (...a) => {
                        let v = real(...a)
                        note(op, a[at])
                        return v
                    })
                }
                let r = await run()
                stubs.restore()
                return { ops, r }
            }
            for (let [mode, state, mids] of [
                ['renew', 'renewed', ['寫 b@x.com/meta.json']],
                ['clear', 'relogin', ['寫 _backup/renew-credentials.json']],
                ['junk', 'failed', ['寫 _backup/renew-credentials.json', '寫 b@x.com/.credentials.json']],
            ]) {
                let { ops, r } = await trace(mode, 0)
                assert.equal(row(r, 'b').state, state, mode)
                assert.deepEqual([ops[0], mids.filter((x) => !ops.includes(x)), ops.at(-1)], ['寫 b@x.com/.claude.json', [], `刪 ${rec}`], ops.join('\n'))
                for (let x of ['backups', 'stats-cache.json', '.oauth_refresh.lock', '.storage-write.lock'].map((n) => `刪 b@x.com/${n}`)) {
                    assert.ok(ops.includes(x), `${mode} ${x}: ${ops.join('\n')}`)
                }
                for (let k = 1; k < ops.length; k++) {
                    let { ops: got, r: r1 } = await trace(mode, k)
                    assert.deepEqual(got, ops.slice(0, k), `${mode} ${k}`)
                    assert.deepEqual([row(r1, 'b').state, row(r1, 'b').reason, fs.existsSync(path.join(p.slotsRoot, rec)), fs.existsSync(lockDir())], ['failed', 'lock lost: _slots.lock', true, true], `${mode} ${k}`)
                    fs.rmdirSync(lockDir())
                }
            }
        })

        it('換新逾時而行程清單又列不出, 其後於復原途中鎖被接手: 先前之警告照樣帶出, 同次其餘待換新者不再試', async function() {
            for (let n of ['b', 'c']) {
                putExpired(n)
            }
            stub.plan({ 'b@x.com': { mode: 'hang' } })
            let real = stubs.stub(fs, 'renameSync', (a, b) => {
                let v = real(a, b)
                if (b === slotFp('b', '.claude.json')) {
                    steal()
                }
                return v
            })
            let r = await run({ timeoutMs: 1500, exec: { snapMs: 50, listProcess: async () => Promise.reject(new Error('no list')) } })
            stubs.restore()
            assert.deepEqual([row(r, 'b').state, row(r, 'b').reason], ['failed', 'lock lost: _slots.lock'])
            assert.deepEqual([row(r, 'c').state, row(r, 'c').reason], ['failed', 'skipped: claude did not finish for another account in this run'])
            assert.deepEqual([r.warnings, calledSlots()], [['the processes started while renewing b@x.com could not be listed, so it is not certain that all of them have ended'], ['b']])
            fs.rmdirSync(lockDir())
        })

        it('補記先前之換新(只改meta.json)之前鎖被接手: 不寫, failed, 下次再記', async function() {
            fx.putSlot('b')
            await run() //使用中者先記下已核對, 其後只有b須取槽位鎖
            setMeta('b', { stale: true, staleAt: new Date(Date.now() - 60000).toISOString() })
            let before = text(slotFp('b', 'meta.json'))
            let done = false
            let real = stubs.stub(fs, 'readFileSync', (f, ...a) => {
                let v = real(f, ...a)
                if (!done && f === slotFp('b', 'meta.json') && fs.existsSync(lockDir())) {
                    done = true
                    steal()
                }
                return v
            })
            let r = await run()
            stubs.restore()
            assert.deepEqual([done, row(r, 'b').state, row(r, 'b').reason, text(slotFp('b', 'meta.json')) === before], [true, 'failed', 'lock lost: _slots.lock', true])
            fs.rmdirSync(lockDir())
            assert.deepEqual([row(await run(), 'b').state, meta('b').stale], ['renewed', undefined])
        })

        it('切換與存回途中槽位鎖被接手: 不再寫入(目標憑證讀自槽位, 可能正被換新), 以LOCK_LOST拒絕或記為failed', async function() {
            fx.putSlot('b')
            let stealAt = (match) => {
                let done = false
                let real = stubs.stub(fs, 'renameSync', (a, b) => {
                    let r = real(a, b)
                    if (!done && match(b)) {
                        done = true
                        steal()
                    }
                    return r
                })
            }
            let before = live().map(text)
            stealAt((b) => b === slotFp('a', 'meta.json')) //步驟1寫妥之後
            await assert.rejects(switchClaude('b@x.com', fx.opt), { code: 'LOCK_LOST' })
            stubs.restore()
            assert.deepEqual([live().map(text), fs.existsSync(lockDir())], [before, true])
            fs.rmdirSync(lockDir())

            putLiveCred(cred('a', { refreshToken: 'live-rt', expiresAt: Date.now() + 2 * 3600000, refreshTokenExpiresAt: Date.now() + 20 * DAY }))
            settle()
            let slot = text(slotFp('a'))
            stealAt((b) => path.basename(b).startsWith('kept-credentials.json')) //備份寫妥之後, 寫入槽位之前
            let r = await run()
            stubs.restore()
            assert.deepEqual([brief(r), row(r, 'a').reason, text(slotFp('a')) === slot], ['a*:failed b:valid', 'lock lost: _slots.lock', true])
            fs.rmdirSync(lockDir())
        })

        it('使用中之登入屬另一帳號而存回其槽位之途中槽位鎖被接手: 備份之後者不寫入該槽位(維持與切換皆同), 存妥之後者不再標記全域設定所記帳號之槽位', async function() {
            let noUuid = { accountUuid: undefined }
            let stealAfter = async (match, act) => {
                fx.putSlot('a', { ...noUuid, refreshTokenExpiresAt: Date.now() + 5 * DAY })
                fx.putSlot('b', { ...noUuid, refreshTokenExpiresAt: Date.now() + 15 * DAY })
                putLiveCred(cred('b', { ...noUuid, refreshToken: 'b-new', expiresAt: Date.now() + 2 * 3600000, refreshTokenExpiresAt: Date.now() + 25 * DAY }))
                putLiveConfig({ oauthAccount: profile('a') })
                setMeta('a')
                setRecord('a', SETTLE_MS)
                settle()
                let done = false
                let real = stubs.stub(fs, 'renameSync', (x, y) => {
                    let r = real(x, y)
                    if (!done && match(y)) {
                        done = true
                        steal()
                    }
                    return r
                })
                let r = await act().catch((err) => err)
                stubs.restore()
                assert.equal(done, true)
                fs.rmdirSync(lockDir())
                return r
            }
            answer = 'b'
            let isBackup = (f) => path.basename(f).startsWith('kept-credentials.json')
            let r = await stealAfter(isBackup, run)
            assert.deepEqual([row(r, 'a').state, row(r, 'a').reason, slotAuth('b').refreshToken, meta('a').stale], ['failed', 'lock lost: _slots.lock', 'fake-rt-b', undefined])
            let r2 = await stealAfter((f) => f === slotFp('b', 'meta.json'), run)
            assert.deepEqual([row(r2, 'a').state, row(r2, 'a').reason, slotAuth('b').refreshToken, meta('a').stale], ['failed', 'lock lost: _slots.lock', 'b-new', undefined])
            fx.putSlot('c')
            let r3 = await stealAfter(isBackup, () => switchClaude('c@x.com', { ...fx.opt, funGetQuota }))
            assert.deepEqual([r3.code, slotAuth('b').refreshToken, readJ(p.credPath).claudeAiOauth.refreshToken], ['LOCK_LOST', 'fake-rt-b', 'b-new'])
        })

        it('兩行程同時維持同一帳號: 只換新一次(取得鎖後重判), 皆正常結束', async function() {
            putExpired('b')
            let code = `
                import fs from 'fs'
                let [opt, exe, gate] = JSON.parse(process.argv[1])
                let { default: w } = await import(${JSON.stringify(new URL('../src/WManageAi.mjs', import.meta.url).href)})
                console.log('READY')
                while (!fs.existsSync(gate)) {
                    await new Promise((resolve) => setTimeout(resolve, 1))
                }
                let r = await w.keepClaude({ ...opt, claudeExe: exe })
                console.log('STATE ' + r.accounts[1].state)
            `
            let gate = path.join(fx.root, 'go')
            let start = () => {
                let cp = spawn(process.execPath, ['--input-type=module', '-e', code, JSON.stringify([fx.opt, stub.exe, gate])], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] })
                let o = { out: '', done: null }
                cp.stdout.on('data', (d) => {
                    o.out += d
                })
                o.done = new Promise((resolve) => cp.on('close', resolve))
                return o
            }
            let ps = [start(), start()]
            await until(() => ps.every((x) => x.out.includes('READY')), 'ready')
            fs.writeFileSync(gate, '')
            assert.deepEqual(await Promise.all(ps.map((x) => x.done)), [0, 0])
            assert.deepEqual(ps.map((x) => /STATE (\S+)/.exec(x.out)[1]).sort(), ['renewed', 'valid'])
            assert.equal(stub.calls().length, 1)
        })

        it('換新途中本行程被強制結束: 憑證未遺失, 其後再執行即可接手並換新', async function() {
            putExpired('b')
            stub.plan({ default: { mode: 'gate' } })
            let code = `
                let [opt, exe] = JSON.parse(process.argv[1])
                let { default: w } = await import(${JSON.stringify(new URL('../src/WManageAi.mjs', import.meta.url).href)})
                await w.keepClaude({ ...opt, claudeExe: exe })
            `
            let cp = spawn(process.execPath, ['--input-type=module', '-e', code, JSON.stringify([fx.opt, stub.exe])], { windowsHide: true, stdio: 'ignore' })
            let closed = new Promise((resolve) => cp.on('close', resolve))
            await until(() => fs.existsSync(stub.fp('started')), 'started')
            cp.kill('SIGKILL')
            await closed
            let child = stub.calls()[0].pid
            fs.writeFileSync(stub.fp('gate'), '')
            await until(() => !isPidAlive(child), 'stub ended')
            assert.equal(fs.existsSync(lockDir()), true)
            age(lockDir(), SLOTS_STALE_MS + 1000)
            //Windows上子行程隨本行程結束, 故未換新而於此換新; 其他平台之原子行程仍存續, 可能已換新(槽位有效而不再換新). 兩者之憑證皆須有效且可切換
            let r = await run()
            assert.ok((process.platform === 'win32' ? ['renewed'] : ['valid', 'renewed']).includes(row(r, 'b').state), row(r, 'b').state)
            assert.equal((await listClaude(fx.opt))[1].switchable, true)
        })
    })


    describe('被強制結束與前次中斷之復原', function() {

        let fpRec = (n) => path.join(p.slotsRoot, `_renewing-${n}@x.com.json`)
        let lockDir = () => path.join(p.slotsRoot, '_slots.lock')
        let rootItems = () => fs.readdirSync(p.slotsRoot).filter((n) => !/^(?:.@x\.com|_backup|_switch\.log|_active\.json|_rotate\.json)$/.test(n))

        //killKeeper, 於獨立行程維持, 待替身到達其停點(started)即強制結束維持行程, 並等替身結束(Windows上隨之結束, 其他平台另予結束); 回傳強制結束前之未完成紀錄原文
        let killKeeper = async () => {
            let code = `
                let [opt, exe] = JSON.parse(process.argv[1])
                let { default: w } = await import(${JSON.stringify(new URL('../src/WManageAi.mjs', import.meta.url).href)})
                await w.keepClaude({ ...opt, claudeExe: exe })
            `
            let cp = spawn(process.execPath, ['--input-type=module', '-e', code, JSON.stringify([fx.opt, stub.exe])], { windowsHide: true, stdio: 'ignore' })
            let closed = new Promise((resolve) => cp.on('close', resolve))
            await until(() => fs.existsSync(stub.fp('started')), 'started')
            let rec = text(fpRec('b'))
            cp.kill('SIGKILL')
            await closed
            let child = stub.calls()[0].pid
            if (process.platform !== 'win32') {
                process.kill(child, 'SIGKILL')
            }
            await until(() => !isPidAlive(child), 'stub ended') //替身停在未放行之閘門, 上限30秒: 於此結束者即隨維持行程結束
            //剛被結束之行程, 其工作目錄之控制代碼可能稍後才釋放而刪不掉: 等到刪得掉再放回, 免與其後之復原競爭
            let work = path.join(p.slotsRoot, '_renew')
            await until(() => {
                try {
                    fs.rmdirSync(work)
                    return true
                }
                catch (err) {
                    return false
                }
            }, 'work folder released')
            fs.mkdirSync(work)
            age(lockDir(), SLOTS_STALE_MS + 1000)
            return rec
        }

        //interrupted, 前次換新寫妥憑證後中斷所留: .claude.json只寫到一半, 多出檔案與資料夾, 另有未完成之紀錄
        let interrupted = (n, o = {}) => {
            fs.rmSync(slotDir(n), { recursive: true, force: true })
            fx.putSlot(n)
            setMeta(n)
            fs.writeFileSync(slotFp(n, 'mine.txt'), 'keep me')
            let names = fs.readdirSync(slotDir(n))
            fs.writeFileSync(slotFp(n, '.claude.json'), '{"oauthAccount":{"em')
            fs.writeFileSync(slotFp(n, 'stats-cache.json'), '{}')
            fs.mkdirSync(path.join(slotDir(n), 'backups', 'deep'), { recursive: true })
            fs.mkdirSync(path.join(p.slotsRoot, '_renew'), { recursive: true })
            fs.writeFileSync(fpRec(n), JSON.stringify({ slot: `${n}@x.com`, oauthAccount: profile(n), names, at: new Date().toISOString(), ...o }))
        }
        let isClean = (n) => assert.deepEqual([fs.readdirSync(slotDir(n)).sort(), readJ(slotFp(n, '.claude.json')), rootItems()], [['.claude.json', '.credentials.json', 'meta.json', 'mine.txt'], { oauthAccount: profile(n) }, []], n)

        it('已換發而尚未寫檔時被強制結束: 子行程隨之結束, 新權杖遺失而槽位仍為已作廢者; 下一次明確為relogin, 不致反覆重試', async function() {
            putExpired('b')
            stub.plan({ default: { mode: 'spent' } })
            let before = text(slotFp('b'))
            let rec = await killKeeper()
            assert.deepEqual([text(slotFp('b')), rootItems().sort()], [before, ['_renew', '_renewing-b@x.com.json', '_slots.lock']])
            //紀錄只含復原所需者, 不含權杖
            assert.deepEqual((({ at, ...o }) => [Number.isFinite(Date.parse(at)), o])(JSON.parse(rec)), [true, { slot: 'b@x.com', oauthAccount: profile('b'), names: ['.claude.json', '.credentials.json'] }])
            assert.ok(!/fake-(?:at|rt)/.test(rec))
            stub.plan({})
            let r = await run()
            assert.deepEqual([brief(r), row(r, 'b').reason, rootItems()], ['a*:current b:relogin', 'the login was refused, sign in again', []])
            assert.equal(brief(await run()), 'a*:current b:relogin')
            assert.equal(stub.calls().length, 2)
        })

        it('已寫妥新憑證而槽位尚未復原時被強制結束: 下一次即復原, 新憑證留用而不再換新', async function() {
            putExpired('b')
            stub.plan({ default: { mode: 'written' } })
            await killKeeper()
            assert.throws(() => readJ(slotFp('b', '.claude.json')), SyntaxError)
            let r = await run()
            assert.deepEqual([brief(r), r.warnings, slotAuth('b').refreshToken, stub.calls().length], ['a*:current b:valid', [], 'fake-rt-b+1', 1])
            assert.deepEqual([fs.readdirSync(slotDir('b')).sort(), readJ(slotFp('b', '.claude.json')), rootItems()], [['.claude.json', '.credentials.json'], { oauthAccount: profile('b') }, []])
            assert.equal((await listClaude(fx.opt))[1].switchable, true)
        })

        it('下一次取得槽位鎖者即復原: 維持、切換(至該帳號, 或至他帳號)、收錄、登入皆然; 憑證與換新前即有之檔不動', async function() {
            fx.putSlot('c')
            for (let [label, act] of [
                ['keep', () => run()],
                ['switch to it', () => switchClaude('b@x.com', fx.opt)],
                ['switch to another', () => switchClaude('c@x.com', fx.opt)],
                ['capture', () => captureClaude(fx.opt)],
                ['login', () => saveLogin({ slotsRoot: p.slotsRoot, credText: cred('c'), oauthAccount: profile('c'), staging: '' })],
                ['keepClaude', () => keepClaude({ ...fx.opt, claudeExe: stub.exe })],
            ]) {
                fx.resetLive('a')
                fs.copyFileSync(p.credPath, slotFp('a'))
                interrupted('b')
                let before = text(slotFp('b'))
                let r = await act()
                assert.deepEqual([text(slotFp('b')), text(slotFp('b', 'mine.txt')), Array.isArray(r) ? r : r.warnings], [before, 'keep me', []], label)
                isClean('b')
            }
        })

        it('單次輪換: 判斷之前即先復原(同切換), 該帳號照常為候選; 未達門檻而不切換者亦復原; 復原之警告列於結果', async function() {
            fx.putSlot('c')
            for (let [used, brief] of [[1, ['keep', '', []]], [100, ['switched', 'b@x.com', ['ok']]]]) {
                interrupted('b')
                let r = await rotateClaude({ ...fx.opt, funGetQuota: fx.quota({ a: [win(used)], b: [win(1)], c: [win(1)] }) })
                assert.deepEqual([r.action, r.to, r.candidates.map((x) => x.state), r.warnings], [...brief, []])
                isClean('b')
            }
            fs.writeFileSync(fpRec('c'), '{')
            let r = await rotateClaude({ ...fx.opt, funGetQuota: fx.quota({ b: [win(1)] }) })
            assert.deepEqual([r.action, r.warnings], ['keep', ['the renewal record of c@x.com was damaged and has been removed, check that account with claudeList']])
        })

        it('紀錄毀損: 無從復原, 移除並警告(其帳號資訊沒有可用之email者同, 不寫入槽位); 紀錄之帳號已無槽位、或其名不是槽位者, 只刪除紀錄; 讀不到者留待下次', async function() {
            for (let oauthAccount of [{}, { emailAddress: 'x' }]) {
                fx.putSlot('b')
                fs.writeFileSync(fpRec('b'), JSON.stringify({ slot: 'b@x.com', oauthAccount, names: ['.credentials.json', '.claude.json'] }))
                let before = text(slotFp('b', '.claude.json'))
                let r0 = await run()
                assert.deepEqual([r0.warnings, brief(r0), text(slotFp('b', '.claude.json')), fs.existsSync(fpRec('b'))], [['the renewal record of b@x.com was damaged and has been removed, check that account with claudeList'], 'a*:current b:valid', before, false])
            }
            interrupted('b')
            fs.writeFileSync(fpRec('b'), '{"slot":')
            fs.writeFileSync(fpRec('z'), JSON.stringify({ slot: 'z@x.com', oauthAccount: profile('z'), names: [] }))
            fs.mkdirSync(path.join(p.slotsRoot, '_backup'), { recursive: true })
            fs.writeFileSync(path.join(p.slotsRoot, '_backup', 'x'), 'x')
            fs.writeFileSync(path.join(p.slotsRoot, '_renewing-_backup.json'), JSON.stringify({ slot: '_backup', oauthAccount: profile('z'), names: [] }))
            let r = await run()
            assert.deepEqual([r.warnings, brief(r), row(r, 'b').reason], [['the renewal record of b@x.com was damaged and has been removed, check that account with claudeList'], 'a*:current b:unreadable', '.claude.json'])
            assert.deepEqual([rootItems(), fs.existsSync(slotDir('z')), fs.readdirSync(path.join(p.slotsRoot, '_backup'))], [[], false, ['x']])

            interrupted('b')
            let real = stubs.stub(fs, 'readFileSync', (f, ...a) => {
                if (f === fpRec('b')) {
                    throw sysErr('EACCES')
                }
                return real(f, ...a)
            })
            let r2 = await run()
            stubs.restore()
            assert.deepEqual([r2.warnings, fs.existsSync(fpRec('b'))], [['the renewal record of b@x.com can not be read (code EACCES), will retry next time'], true])
            assert.equal(brief(await run()), 'a*:current b:valid')
            isClean('b')
        })

        it('切換與收錄先行復原時之警告列於其結果', async function() {
            fx.putSlot('b')
            let warnings = ['the renewal record of b@x.com was damaged and has been removed, check that account with claudeList']
            fs.writeFileSync(fpRec('b'), '{')
            let c = await captureClaude(fx.opt)
            assert.deepEqual([c.email, c.warnings], ['a@x.com', warnings])
            fs.writeFileSync(fpRec('b'), '{')
            let r = await switchClaude('b@x.com', fx.opt)
            assert.deepEqual([r.to, r.warnings], ['b@x.com', warnings])
        })

        it('寫入中途被結束而留下之暫存檔(內容為憑證副本): 逾時者移除, 未逾時者與他人之檔不動; 沒有紀錄者亦清', async function() {
            fx.putSlot('b')
            await run() //先記下使用中帳號與「已核對為最新」, 其後之執行沒有其他須取槽位鎖之事
            let dirs = [p.slotsRoot, path.join(p.slotsRoot, '_backup'), slotDir('b')]
            dirs.forEach((d) => fs.mkdirSync(d, { recursive: true }))
            let olds = dirs.map((d) => path.join(d, '.credentials.json.1234-mb1x2y3z-9k2a.tmp'))
            let keeps = [path.join(slotDir('b'), '.credentials.json.99-mb1x2y3z-1.tmp'), path.join(slotDir('b'), 'mine.tmp')]
            for (let fp of [...olds, ...keeps]) {
                fs.writeFileSync(fp, 'fake-rt-copy')
            }
            for (let fp of [...olds, keeps[1]]) {
                age(fp, TMP_STALE_MS + 1000)
            }
            let r = await run()
            assert.deepEqual([brief(r), r.warnings, olds.map((fp) => fs.existsSync(fp)), keeps.map((fp) => fs.existsSync(fp))], ['a*:current b:valid', [], [false, false, false], [true, true]])
            assert.ok(TMP_STALE_MS >= 5000, String(TMP_STALE_MS)) //須大於原子寫入之全部重試
        })

        it('換新後復原不了: 結果仍為renewed, 只警告, 紀錄留著; 下一次復原後移除', async function() {
            putExpired('b')
            let real = stubs.stub(fs, 'renameSync', (a, b) => {
                if (b === slotFp('b', '.claude.json')) {
                    throw sysErr('EROFS')
                }
                return real(a, b)
            })
            let r = await run()
            assert.deepEqual([brief(r), r.warnings, fs.existsSync(fpRec('b'))], ['a*:current b:renewed', ['the account profile in the slot of b@x.com was not restored (code EROFS)'], true])
            let r2 = await run()
            assert.deepEqual([r2.warnings, fs.existsSync(fpRec('b'))], [['the account profile in the slot of b@x.com was not restored (code EROFS)'], true])
            stubs.restore()
            let r3 = await run()
            assert.deepEqual([brief(r3), r3.warnings, readJ(slotFp('b', '.claude.json')), rootItems()], ['a*:current b:valid', [], { oauthAccount: profile('b') }, []])
        })

        it('清理各步各自防錯: 多出之檔、紀錄、暫存檔刪不掉者各列警告, 其餘各步與換新照常', async function() {
            interrupted('b')
            putExpired('c')
            let tmp = path.join(p.slotsRoot, '_active.json.1-mb1x2y3z-9k2a.tmp')
            fs.writeFileSync(tmp, 'x')
            age(tmp, TMP_STALE_MS + 1000)
            let real = stubs.stub(fs, 'unlinkSync', (f) => {
                if ([slotFp('b', 'stats-cache.json'), fpRec('b'), tmp].includes(f)) {
                    throw sysErr('EROFS')
                }
                return real(f)
            })
            let r = await run()
            stubs.restore()
            assert.deepEqual([brief(r), [...new Set(r.warnings)]], ['a*:current b:valid c:renewed', [
                'files left in the slot of b@x.com could not be removed: stats-cache.json',
                'the renewal record of b@x.com could not be removed (code EROFS), will retry next time',
                'temporary files of an interrupted write could not be removed: _active.json.1-mb1x2y3z-9k2a.tmp',
            ]])
            await run()
            isClean('b')
        })

        it('紀錄寫不進去: 不起執行檔, failed帶錯誤代碼, 槽位不動', async function() {
            putExpired('b')
            let real = stubs.stub(fs, 'renameSync', (a, b) => {
                if (b === fpRec('b')) {
                    throw sysErr('EROFS')
                }
                return real(a, b)
            })
            let r = await run()
            stubs.restore()
            assert.deepEqual([row(r, 'b').state, row(r, 'b').reason, stub.calls()], ['failed', 'can not write the renewal record (code EROFS)', []])
        })

        it('他方正在換新(紀錄在而槽位鎖等不到): 該帳號為busy, 不以寫到一半之內容判為讀不到; 輪換整次為busy, 不查額度', async function() {
            interrupted('b')
            let lk = await acquireDirLock(lockDir(), { staleMs: SLOTS_STALE_MS })
            let [r, q] = await Promise.all([run(), rotateClaude({ ...fx.opt, funGetQuota: fx.quota({ a: [win(100)], b: [win(1)] }) })])
            await lk.release()
            assert.deepEqual([brief(r), fs.existsSync(fpRec('b'))], ['a*:current b:busy', true])
            assert.deepEqual([q.action, q.reason, fx.calls], ['busy', 'the account slots are being renewed or written by another process', []])
        })

        it('內容不完整之槽位不得略過: 沒有憑證檔(含空夾)者須重新登入, 有憑證而沒有帳號資訊者讀不到; 夾名不是email者不是槽位', async function() {
            for (let n of ['b', 'c', 'd']) {
                putExpired(n)
            }
            fs.rmSync(slotFp('b'))
            fs.rmSync(slotFp('c', '.claude.json'))
            fs.writeFileSync(slotFp('d', '.claude.json'), '{}')
            fs.mkdirSync(slotDir('e'))
            fs.mkdirSync(path.join(p.slotsRoot, 'notes'))
            let r = await run()
            assert.deepEqual([brief(r), row(r, 'c').reason, stub.calls()], ['a*:current b:relogin c:unreadable d:unreadable e:relogin', '.claude.json', []])
            assert.deepEqual((await listClaude(fx.opt)).map((x) => [x.email[0], x.switchable, x.relogin, x.unreadable]), [
                ['a', false, undefined, undefined], ['b', false, true, undefined], ['c', false, undefined, '.claude.json'], ['d', false, undefined, '.claude.json'], ['e', false, true, undefined],
            ])
        })
    })


    describe('日誌與停止', function() {

        it('給了noted(常駐)者相同之失敗只記一次, 原因改變或成功後再失敗者再記; 未給者每次皆記', async function() {
            putExpired('b')
            let noted = new Map()
            stub.plan({ default: { mode: 'same', code: 3 } })
            await run({ noted })
            await run({ noted })
            assert.equal(keepLines().length, 1)
            stub.plan({ default: { mode: 'same', code: 4 } })
            await run({ noted })
            assert.equal(keepLines().length, 2)
            stub.plan({})
            await run({ noted })
            putExpired('b')
            stub.plan({ default: { mode: 'same', code: 4 } })
            await run({ noted })
            assert.deepEqual([keepLines().length, noted.size], [4, 1])
            await run()
            await run()
            assert.equal(keepLines().length, 6)
        })

        it('須處置之狀態(須重新登入、讀不到): 常駐者第一次見到即各記一行, 不重複; 恢復後再發生者再記; 單次執行者不記', async function() {
            let bad = () => {
                putExpired('b', { refreshTokenExpiresAt: Date.now() - 1 }) //自然到期
                fs.writeFileSync(slotFp('c'), 'x')
                putLiveCred('{}')
                settle()
            }
            fx.putSlot('c')
            bad()
            await run()
            assert.deepEqual(keepLines(), [])
            let noted = new Map()
            let lines = ['使用中之 a@x.com 須重新登入(於Claude Code執行/login), 其槽位之登入仍可用, 可切換過去', 'b@x.com 須重新登入(登入憑證已不可用), 不再嘗試', 'c@x.com 之槽位讀不到 .credentials.json']
            await run({ noted })
            await run({ noted })
            assert.deepEqual(keepLines(), lines)
            for (let n of ['b', 'c']) {
                fx.putSlot(n)
            }
            fx.resetLive('a')
            fs.copyFileSync(p.credPath, slotFp('a'))
            settle()
            await run({ noted })
            assert.deepEqual([keepLines().length, noted.size], [3, 0])
            bad()
            await run({ noted })
            assert.deepEqual(keepLines().slice(3), lines)
        })

        it('停止: 進行中之帳號處理完即返回, 未輪到者不處理亦不列', async function() {
            for (let n of ['b', 'c']) {
                putExpired(n)
            }
            let r = await run({ isStopped: () => stub.calls().length > 0 })
            assert.deepEqual([brief(r), calledSlots()], ['a*:current b:renewed', ['b']])
        })
    })


    describe('外部切換後之標記', function() {

        //leave, 於Claude Code以c登入(外部切離a)
        let leave = () => {
            fx.putSlot('c')
            putLiveCred(cred('c'))
            putLiveConfig({ oauthAccount: profile('c') })
        }
        let staleOf = async (n) => (await listClaude(fx.opt)).find((x) => x.email === `${n}@x.com`).stale === true

        it('切離之前已由維持登入存回, 且該憑證距到期尚久: 槽位即切離時之最新者, 不標記; 將到期(10分鐘以內)者其後可能又換新, 照標記', async function() {
            for (let [expiresIn, stale] of [[2 * 3600000, false], [9 * 60000, true]]) {
                fx.resetLive('a')
                fx.putSlot('a', { expiresAt: Date.now() - 1000 })
                putLiveCred(cred('a', { refreshToken: 'live', expiresAt: Date.now() + expiresIn }))
                settle()
                await listClaude(fx.opt) //記下a為使用中
                assert.equal(brief(await run()).split(' ')[0], 'a*:saved')
                leave()
                assert.equal(await staleOf('a'), stale, String(expiresIn))
            }
        })

        it('由槽位自己換新者(紀錄之後)不標記, 紀錄之前所存者照標記; 由維持登入存回者亦須在紀錄之時或之後', async function() {
            for (let [source, dt, stale] of [['renew', 1, false], ['renew', 0, true], ['keep', 0, false], ['keep', -1, true]]) {
                fx.resetLive('a')
                fx.putSlot('a')
                let at = setRecord('a', 5000)
                setMeta('a', { source, savedAt: new Date(Date.parse(at) + dt).toISOString() })
                leave()
                assert.equal(await staleOf('a'), stale, `${source} ${dt}`)
            }
        })

        it('切換過去後核對為與槽位相同: 記一次「已核對為最新」(憑證檔不重寫、不記日誌), 其後不再寫; 於Claude Code改登他帳號後仍可切換回來', async function() {
            fx.putSlot('b')
            await switchClaude('b@x.com', fx.opt)
            let lines = logLines()
            let m0 = meta('b')
            let at = () => fs.statSync(slotFp('b')).mtimeMs
            let t0 = at()
            assert.equal(brief(await run()), 'a:valid b*:settling')
            assert.deepEqual(meta('b'), m0) //尚未靜止者不記
            settle()
            assert.equal(brief(await run()), 'a:valid b*:current')
            let m1 = meta('b')
            let rec = Object.values(readJ(path.join(p.slotsRoot, '_active.json')))[0]
            assert.deepEqual([m1.source, Date.parse(m1.savedAt) >= Date.parse(rec.at), at(), logLines()], ['keep', true, t0, lines])
            let writes = 0
            let real = stubs.stub(fs, 'renameSync', (a, b) => {
                writes++
                return real(a, b)
            })
            assert.equal(brief(await run()), 'a:valid b*:current')
            stubs.restore()
            assert.deepEqual([writes, meta('b')], [0, m1])
            leave()
            assert.equal(await staleOf('b'), false)
            assert.equal((await switchClaude('b@x.com', fx.opt)).to, 'b@x.com')
        })

        it('核對時槽位鎖等不到: 仍為current而不記, 下次再記; 標記可能過期而核對為相同者一併清除', async function() {
            settle()
            await run()
            setRecord('a', 5000)
            setMeta('a', { stale: true, staleAt: new Date().toISOString() })
            let lk = await acquireSlotsLock(p.slotsRoot)
            let r = await run()
            assert.deepEqual([brief(r), row(r, 'a').stale, meta('a').source], ['a*:current', true, 'capture'])
            await lk.release()
            let r2 = await run()
            assert.deepEqual([brief(r2), row(r2, 'a').stale, meta('a').source, meta('a').stale], ['a*:current', undefined, 'keep', undefined])
        })
    })


    describe('切換: 不以使用中之舊登入覆寫槽位較新之登入', function() {

        beforeEach(function() {
            fx.putSlot('b')
        })

        it('槽位之登入期限晚逾1天: 切換照常, 該槽位不寫回, 先備份使用中之登入並警告, 記於日誌; 1天以內者照常寫回', async function() {
            let base = readJ(p.credPath).claudeAiOauth.refreshTokenExpiresAt
            fx.putSlot('a', { refreshToken: 'relogin-rt', refreshTokenExpiresAt: base + DAY + 1000 })
            let live = text(p.credPath)
            let r = await switchClaude('b@x.com', fx.opt)
            assert.deepEqual([r.from, r.to, r.warnings, slotAuth('a').refreshToken], ['a@x.com', 'b@x.com', ['the live credentials of a@x.com were not saved to its slot; they were kept in the _backup folder of the slots root (credentials.json.<time>.bak), because the slot of that account holds a newer login'], 'relogin-rt'])
            assert.deepEqual(backups('credentials.json'), [live])
            assert.ok(logLines().includes('步驟1 寫回使用中帳號至槽位: 略過(a@x.com之槽位為較新之登入, 不以使用中之舊登入覆寫, 已備份使用中之憑證)'), logLines().join('\n'))
            assert.ok(!logLines().some((s) => s.startsWith('步驟1 寫回使用中帳號至槽位: 成功')))
            fx.resetLive('a')
            let base2 = readJ(p.credPath).claudeAiOauth.refreshTokenExpiresAt
            fx.putSlot('a', { refreshToken: 'relogin-rt', refreshTokenExpiresAt: base2 + DAY })
            await switchClaude('b@x.com', fx.opt)
            assert.equal(slotAuth('a').refreshToken, 'fake-rt-a')
        })

        it('目標即使用中帳號而其槽位之登入較新: 不寫回, 警告並註明處置, 結果帶slotKept', async function() {
            fx.putSlot('a', { refreshToken: 'relogin-rt', refreshTokenExpiresAt: Date.now() + 9 * DAY })
            let r = await switchClaude('a@x.com', fx.opt)
            assert.deepEqual([r.already, r.slotKept, r.warnings.length, slotAuth('a').refreshToken, fx.liveUuid()], [true, true, 1, 'relogin-rt', 'uuid-a'])
            assert.ok(r.warnings[0].includes('switch to another account and back'))
            assert.equal(logLines().at(-1), '切換結束: 未切換(目前已是 a@x.com, 槽位所存者較新, 未同步)')
        })
    })


    describe('自動輪換', function() {

        let handles = []
        let start = (o, fun = (opt) => startRotate(opt, { exec: noList, yieldMs: 0 })) => {
            let h = fun({ ...fx.opt, claudeExe: stub.exe, intervalMs: 20, funGetQuota: fx.quota({ a: [win(1)], b: [win(1)], c: [win(1)] }), ...o })
            handles.push(h)
            return h
        }
        //jump, 把現在時間撥快ms
        let jump = (ms) => {
            let real = Date.now
            stubs.stub(Date, 'now', () => real() + ms)
        }

        afterEach(async function() {
            await Promise.all(handles.map((h) => h.stop()))
            handles = []
        })

        it('首次檢查不執行; 滿10分鐘後之檢查於結果之後執行一次, 之後重新起算; 事件只帶計數(公開函數, 真實行程清單)', async function() {
            this.timeout(2 * ACCOUNT_MAX_MS) //忙碌時真實清單一次即可達數秒
            putExpired('b')
            fx.putSlot('c')
            let rec = recorder(ACCOUNT_MAX_MS)
            start({ onTrace: rec.onTrace }, startRotateClaude)
            await rec.waitFor((e) => e.type === 'wait' && e.n === 2, 'wait 2')
            assert.deepEqual([rec.events.filter((e) => e.type === 'keep'), stub.calls()], [[], []])
            jump(KEEP_EVERY_MS)
            let e = await rec.waitFor((x) => x.type === 'keep', 'keep')
            assert.deepEqual({ ...e }, { type: 'keep', n: e.n, action: 'done', saved: 0, renewed: 1, relogin: 0, failed: 0 })
            await rec.waitFor((x) => x.type === 'wait' && x.n === e.n + 2, 'later')
            assert.deepEqual(rec.events.filter((x) => x.n === e.n).map((x) => x.type), ['check', 'result', 'keep', 'wait'])
            assert.equal(rec.events.filter((x) => x.type === 'keep').length, 1)
        })

        it('switchLog為false者不寫日誌; 同一失敗只記一次; 每次維持之結果以opt.onKeep通知, 其拋錯不影響輪換', async function() {
            fx.putSlot('c')
            for (let [o, lines] of [[{ switchLog: false }, []], [{}, ['換新 b@x.com 未成(the credentials did not change (claude exited with code 3)), 下次再試']]]) {
                putExpired('b')
                stub.plan({ default: { mode: 'same', code: 3 } })
                let rec = recorder()
                let ks = []
                let h = start({
                    ...o,
                    onTrace: rec.onTrace,
                    onKeep: (k) => {
                        ks.push(brief(k))
                        throw new Error('boom')
                    },
                })
                await rec.waitFor((e) => e.type === 'wait' && e.n === 1, 'wait 1')
                jump(KEEP_EVERY_MS)
                let e1 = await rec.waitFor((e) => e.type === 'keep', 'keep 1')
                stubs.restore()
                jump(2 * KEEP_EVERY_MS)
                let e2 = await rec.waitFor((e) => e.type === 'keep' && e.n > e1.n, 'keep 2')
                await rec.waitFor((e) => e.type === 'result' && e.n > e2.n, 'result after')
                await h.stop()
                stubs.restore()
                assert.deepEqual([e1.failed, e2.failed, ks, keepLines()], [1, 1, ['a*:current b:failed c:valid', 'a*:current b:failed c:valid'], lines])
            }
        })

        it('順帶維持時以自己之funGetQuota問使用中之權杖屬於誰', async function() {
            fx.putSlot('b')
            fx.putSlot('a', { accountUuid: undefined, refreshTokenExpiresAt: Date.now() + 5 * DAY })
            putLiveCred(cred('a', { accountUuid: undefined, refreshToken: 'a-new', expiresAt: Date.now() + 9 * 3600000, refreshTokenExpiresAt: Date.now() + 25 * DAY }))
            let q = fx.quota({ a: [win(1)], b: [win(1)] })
            let whos = []
            let rec = recorder()
            start({
                onTrace: rec.onTrace,
                funGetQuota: async (email, o) => {
                    if (email !== '') {
                        return q(email, o)
                    }
                    whos.push(o.useProfile)
                    return { ok: true, email: 'a@x.com', windows: [] }
                },
            })
            await rec.waitFor((e) => e.type === 'wait' && e.n === 1, 'wait 1')
            jump(KEEP_EVERY_MS)
            let e = await rec.waitFor((x) => x.type === 'keep', 'keep')
            assert.deepEqual([e.saved, whos, slotAuth('a').refreshToken], [1, [true], 'a-new'])
        })

        it('首次檢查而留有未完成之換新: 檢查自行先復原再判, 不致誤報帳號不足', async function() {
            fx.putSlot('b')
            fs.writeFileSync(path.join(p.slotsRoot, '_renewing-b@x.com.json'), JSON.stringify({ slot: 'b@x.com', oauthAccount: profile('b'), names: ['.claude.json', '.credentials.json'], at: '' }))
            fs.rmSync(slotFp('b', '.claude.json'))
            let rec = recorder()
            let results = []
            start({ onTrace: rec.onTrace, intervalMs: 60000, onResult: (r) => results.push(r.action) })
            await rec.waitFor((e) => e.type === 'wait' && e.n === 1, 'wait 1')
            assert.deepEqual([rec.events.map((e) => e.type), results, readJ(slotFp('b', '.claude.json'))], [['start', 'check', 'result', 'wait'], ['keep'], { oauthAccount: profile('b') }])
        })

        it('維持登入之執行檔無效、使用中之檔讀不到: 只記失敗, 輪換照常', async function() {
            putExpired('b')
            fx.putSlot('c')
            let rec = recorder()
            start({ onTrace: rec.onTrace, claudeExe: '' })
            await rec.waitFor((e) => e.type === 'wait' && e.n === 1, 'wait 1')
            jump(KEEP_EVERY_MS)
            let e = await rec.waitFor((x) => x.type === 'keep', 'keep')
            assert.deepEqual([e.action, e.failed], ['done', 1])
            assert.equal((await rec.waitFor((x) => x.type === 'result' && x.n > e.n, 'next result')).action, 'keep')
        })

        it('首次檢查即帳號不足而有槽位標記可能過期: 先維持一次再判, 換新成功者即可輪換; 換新不成者照報帳號不足', async function() {
            for (let [mode, actions] of [['renew', ['keep']], ['clear', ['single']]]) {
                putExpired('b')
                markStale('b')
                stub.plan({ default: { mode } })
                let rec = recorder()
                let results = []
                let h = start({ onTrace: rec.onTrace, intervalMs: 60000, onResult: (r) => results.push(r.action) })
                await rec.waitFor((e) => e.type === 'wait' && e.n === 1, 'wait 1')
                assert.deepEqual([rec.events.map((e) => e.type), results], [['start', 'check', 'keep', 'result', 'wait'], actions], mode)
                await h.stop()
            }
        })

        it('帳號不足而沒有標記可能過期者: 不執行維持, 直接回報', async function() {
            let rec = recorder()
            start({ onTrace: rec.onTrace, intervalMs: 60000 })
            await rec.waitFor((e) => e.type === 'wait' && e.n === 1, 'wait 1')
            assert.deepEqual(rec.events.map((e) => e.type), ['start', 'check', 'result', 'wait'])
        })

        it('維持進行中停止: 該帳號處理完才結束, 其後沒有事件', async function() {
            putExpired('b')
            putExpired('c')
            stub.plan({ default: { mode: 'gate' } })
            let rec = recorder()
            let h = start({ onTrace: rec.onTrace, funGetQuota: fx.quota({ a: [win(1)] }) })
            await rec.waitFor((e) => e.type === 'wait' && e.n === 1, 'wait 1')
            jump(KEEP_EVERY_MS)
            await until(() => fs.existsSync(stub.fp('started')), 'started')
            let pm = h.stop()
            fs.writeFileSync(stub.fp('gate'), '')
            await pm
            assert.deepEqual([rec.events.at(-1).type, calledSlots(), meta('b').source, fs.existsSync(path.join(p.slotsRoot, '_slots.lock'))], ['stop', ['b'], 'renew', false])
        })

        it('給了清單而其中一帳號須重新登入: 該候選略過, 不使整份清單停擺; 沒有槽位者仍列為缺漏', async function() {
            fx.putSlot('b')
            fs.writeFileSync(slotFp('b'), '{}')
            fx.putSlot('c')
            let quota = fx.quota({ a: [win(100)], c: [win(1)] })
            let r = await rotateClaude({ ...fx.opt, emails: names(['a', 'b', 'c']), funGetQuota: quota })
            assert.deepEqual([r.action, r.to, r.candidates], ['switched', 'c@x.com', [{ email: 'b@x.com', state: 'invalid-credentials' }, { email: 'c@x.com', state: 'ok', usedPercent: 1 }]])
            await assert.rejects(rotateClaude({ ...fx.opt, emails: names(['a', 'b', 'z']), funGetQuota: quota }), (err) => JSON.stringify(err.missing) === '["z@x.com"]')
        })
    })


})
