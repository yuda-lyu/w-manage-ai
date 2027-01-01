import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import assert from 'assert/strict'
import { fileURLToPath } from 'url'
import { spawnSync } from 'child_process'
import WManageAi from '../src/WManageAi.mjs'
import { startKeep, IN_USE, RENEWED, LIVE_GONE, NOT_OWNER, KEEP_EVERY_MS, ACCOUNT_MAX_MS } from '../src/claudeKeep.mjs'
import { registerWatch, stopWatch, readWatchFile, KEEP_WATCH_NAME, STOP_WAIT_MS } from '../src/claudeWatch.mjs'
import { parseKeepArgs, accountText, STATE_TEXT, STATE_EXIT, runKeepCli } from '../src/cliKeep.mjs'
import { BAD_NAME } from '../src/claudeStore.mjs'
import { runListCli } from '../src/cliList.mjs'
import { runRotateCli } from '../src/cliRotate.mjs'
import { runSwitchCli } from '../src/cliSwitch.mjs'
import { acquireSlotsLock } from '../src/claudeSlotsLock.mjs'
import { createFixture, cred, win, recorder } from './tools/claudeFixture.mjs'
import { createStubs, sysErr } from './tools/faultFixture.mjs'
import { createClaudeStub } from './tools/claudeStub.mjs'


let { getClaudePaths, startRotateClaude } = WManageAi


//命令列claudeKeep.mjs(R18): 參數、輸出、離開碼、常駐; 以注入之env驅動, 另以假家目錄之真實子行程驗根目錄之進入檔. claude執行檔皆為替身, 不連網
//行程清單以空清單代替(inner), 免每案各起數次PowerShell, 其耗時隨機器負載而變; 只留一案(逐帳號一行)用真實清單

let T = Date.UTC(2026, 11, 13, 4, 5, 6) //UTC+8為2026-12-13 12:05:06
let strip = (s) => s.replace(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d /, '')

let fx = null
let stub = null
let stubs = null
let p = null
let pk = null //維持登入監看者之登錄所用
let inner = { exec: { listProcess: async () => [], snapMs: 50 }, yieldMs: 0 }

let slotFp = (n, file = '.credentials.json') => path.join(fx.opt.slotsRoot, `${n}@x.com`, file)
let putExpired = (n, o = {}) => fx.putSlot(n, { expiresAt: Date.now() - 1000, ...o })
let settle = () => [p.credPath, p.globalConfigPath].forEach((fp) => {
    let t = new Date(Date.now() - 65000)
    fs.utimesSync(fp, t, t)
})

let logLines = () => {
    let fp = path.join(p.slotsRoot, '_switch.log')
    return fs.existsSync(fp) ? fs.readFileSync(fp, 'utf8').split('\n').filter((s) => s !== '').map((s) => s.replace(/^.*?\[pid \d+\] /, '')) : []
}
let until = async (cond, label) => {
    for (let t0 = Date.now(); !cond();) {
        assert.ok(Date.now() - t0 < 20000, `not seen: ${label}`)
        await new Promise((resolve) => setTimeout(resolve, 10))
    }
}
//signalTwice, 送兩次訊號(只觸發受測者所加之監聽, 不動測試執行器者; 以rawListeners取得, 才看得出只接一次之監聽): 第一次之後監聽須仍在
let signalTwice = (sig, before) => {
    let mine = () => process.rawListeners(sig).filter((f) => !before.includes(f))
    let [fn, ...rest] = mine()
    assert.deepEqual([typeof fn, rest], ['function', []])
    fn()
    assert.deepEqual(mine(), [fn], `${sig}: 第一次之後監聽仍在`)
    fn()
    assert.deepEqual(mine(), [fn], `${sig}: 第二次之後監聽仍在`)
}
let STOP_LINE = `監看者若正在換新, 處理完才停止, 最多約 ${STOP_WAIT_MS / 1000} 秒`

//signOut, 使用中之登入已被清空
let signOut = () => {
    fs.writeFileSync(p.credPath, '{}')
    settle()
}

//liveIsOfB, 使用中之憑證為b之另一次登入(不帶accountUuid)而全域設定仍記a, 兩檔皆已靜止
let liveIsOfB = () => {
    fx.putSlot('a', { accountUuid: undefined })
    fx.putSlot('b', { accountUuid: undefined })
    fs.writeFileSync(p.credPath, cred('b9', { accountUuid: undefined, expiresAt: Date.now() + 7200000, refreshTokenExpiresAt: Date.now() + 20 * 86400000 }))
    settle()
}
//notOwner, 使用中之登入屬另一帳號之文字(done為所屬帳號之槽位之處置)與警告; 全域設定所記之a, 其槽位已標記可能過期, 故不建議切換到它
let SWITCH_A = '要使用此帳號請執行 node claudeSwitch.mjs a@x.com'
let NO_SLOT = '該帳號沒有槽位, 已備份使用中之登入; 請執行 node claudeSwitch.mjs <email> 切換到要使用之帳號(會先備份), 或執行 node claudeLogin.mjs 收錄該帳號'
let NO_SLOT_OTHER = '該帳號沒有槽位, 已備份使用中之登入; 請執行 node claudeLogin.mjs 收錄該帳號, 或執行 node claudeSwitch.mjs <email> 切換到此帳號以外之帳號(會先備份)'
let FIRST = '此帳號之槽位可能過期, 切換過去之前請先執行 node claudeLogin.mjs a@x.com 重新登入(會開瀏覽器)'
let UNREADABLE_A = '此帳號之槽位讀不到 meta.json, 切換過去之前請先執行 node claudeLogin.mjs a@x.com 重新登入(會開瀏覽器)'
let ADD_A = '此帳號沒有槽位, 切換過去之前請先執行 node claudeLogin.mjs a@x.com 登入(會開瀏覽器)'
let notOwner = (done) => `* a@x.com  使用中, 使用中之登入屬於另一帳號, ${done}; ${FIRST}`
let notOwnerWarning = (n, how) => `注意: the live credentials belong to ${n}@x.com while the global config names a@x.com; ${how}; the slot of a@x.com may be stale, so sign in to it with claudeLogin before switching to it`
let SAVED_WARNING = notOwnerWarning('b', 'they were saved to the slot of that account; to keep using b@x.com, run claudeSwitch to it')
let NO_SLOT_WARNING = notOwnerWarning('d', 'they were kept in the _backup folder of the slots root (kept-live-credentials.json.<time>.bak), because that account has no slot; run claudeLogin to add d@x.com, or run claudeSwitch to an account other than a@x.com (it keeps a copy first)')

//runKeep, 執行runKeepCli, 回傳{ code, lines(去時戳), raw, errs }
async function runKeep(args, o = {}) {
    let raw = []
    let errs = []
    let code = await runKeepCli(args, { opt: { ...fx.opt, claudeExe: stub.exe }, out: (s) => raw.push(s), err: (s) => errs.push(s), now: () => T, inner, ...o })
    return { code, raw, lines: raw.map(strip), errs }
}


describe('unit-cliKeep', function() {
    this.timeout(60000)

    beforeEach(function() {
        fx = createFixture('clikeep', { home: true })
        stub = createClaudeStub(fx.root)
        stubs = createStubs()
        p = getClaudePaths(fx.opt)
        pk = { ...p, watchName: KEEP_WATCH_NAME }
        fx.putSlot('a')
        fx.putLive('a')
        fs.copyFileSync(p.credPath, slotFp('a'))
        settle()
    })

    afterEach(function() {
        stubs.restore()
        fx.cleanup()
    })


    describe('參數', function() {

        it('不給為執行一次; --interval須為1至1440之整數; --status、--stop', function() {
            assert.deepEqual([[], ['--interval', '1'], ['--interval', '1440'], ['--status'], ['--stop']].map(parseKeepArgs), [
                { mode: 'once', interval: 0 }, { mode: 'watch', interval: 1 }, { mode: 'watch', interval: 1440 }, { mode: 'status', interval: 0 }, { mode: 'stop', interval: 0 },
            ])
        })

        it('不認得、缺值、重複、超出範圍、組合不當: 離開碼2, 說明與用法於標準錯誤, 不動作', async function() {
            putExpired('b')
            for (let [args, text] of [
                [['--help'], '不認得的參數: --help'],
                [['--interval'], '--interval'],
                [['--interval', '0'], '1至1440'],
                [['--interval', '1441'], '1至1440'],
                [['--interval', '1.5'], '1至1440'],
                [['--interval', 'x'], '1至1440'],
                [['--interval', '1', '--interval', '2'], '--interval'],
                [['--interval', '1', '--stop'], '不可並用'],
                [['--status', '--stop'], '不可並用'],
            ]) {
                let r = await runKeep(args)
                assert.deepEqual([r.code, r.raw, r.errs.length], [2, [], 1], args.join(' '))
                assert.ok(r.errs[0].includes(text) && r.errs[0].endsWith('用法: node claudeKeep.mjs [--interval 10] | --status | --stop'), r.errs[0])
            }
            assert.deepEqual(stub.calls(), [])
        })
    })


    describe('執行一次', function() {

        it('每種結果之文字(帳號不可用者寫明由誰做什麼)', function() {
            let t = (state, reason = '', active = false, o = {}) => accountText({ email: 'a@x.com', active, state, reason, ...o })
            let badName = '其名稱不可作帳號名稱(含控制或格式字元、以點結尾, 或為 Windows 保留名), 不可切換亦不維持, 內容未動; 該帳號之 email 合規則者, 請使用者執行 node claudeLogin.mjs 重新登入另建槽位, 確認後再刪除此資料夾'
            let gone = (state, reason, switchable, o = {}) => t('relogin', 'x', true, { slot: { state, reason, switchable }, ...o })
            assert.deepEqual([
                t('current', '', true), t('saved', '', true), t('settling', 'claude.json', true), t('no-slot', '', true), t('slot-newer', '', true),
                t('failed', 'R', true), t('relogin', 'x', true), t('busy', 'x', true), t('unreadable', 'meta.json', true),
                t('valid'), t('renewed'), t('renewed', RENEWED.cleared), t('renewed', RENEWED.earlier),
                t('in-use', IN_USE.other), t('in-use', IN_USE.live), t('in-use', IN_USE.mixed), t('in-use', IN_USE.noFile), t('in-use', IN_USE.unsure),
                t('failed', 'R'), t('relogin', 'x'), t('busy', 'x'), t('unreadable', 'meta.json'), t('unreadable', BAD_NAME), t('unreadable', BAD_NAME, true),
                t('unconfirmed', 'timeout', true), t('valid', '', false, { stale: true }), t('relogin', LIVE_GONE.relogin, true),
                gone('relogin', '', false), gone('usable', '', true), gone('unreadable', 'meta.json', false), gone('failed', 'R', true), gone('failed', 'R', false),
                gone('stale', '', false, { stale: true }), gone('failed', 'R', false, { stale: true }), gone('relogin', '', false, { stale: true }),
            ], [
                '使用中, 槽位已是最新',
                '使用中, 已把較新之憑證存回槽位',
                '使用中, claude.json 剛變動未滿 60 秒, 本次不存回',
                '使用中, 尚無槽位(以 node claudeCapture.mjs 收錄)',
                '使用中, 槽位之登入較新(曾以 claudeLogin 重新登入), 不以舊登入覆寫',
                '使用中, 存回未成(R)',
                '使用中, 須重新登入: 請使用者於 Claude Code 執行 /login',
                '使用中, 槽位正由另一行程使用, 本次略過',
                '使用中, 讀不到 meta.json, 本次略過: 請使用者執行 node claudeLogin.mjs a@x.com 重新登入(會開瀏覽器)',
                'access token 尚未到期, 不需換新',
                '已換新',
                '已換新, 已清除「可能過期」標記',
                '先前已換新, 已清除「可能過期」標記',
                '另一設定資料夾正在使用此帳號, 不換新',
                'Claude Code 正在使用此帳號, 不換新',
                '使用中之憑證與全域設定尚不屬同一帳號(登入或切換進行中), 不換新',
                '全域設定記為此帳號而找不到其憑證檔, 不換新',
                '認不出使用中之登入屬於哪個帳號, 可能即此帳號, 不換新',
                '換新未成(R), 下次再試',
                '須重新登入: 請使用者執行 node claudeLogin.mjs a@x.com(會開瀏覽器)',
                '槽位正由另一行程使用, 本次略過',
                '讀不到 meta.json, 本次略過: 請使用者執行 node claudeLogin.mjs a@x.com 重新登入(會開瀏覽器)',
                badName,
                `使用中, ${badName}`,
                '使用中, 未能確認這次登入屬於哪個帳號(timeout), 下次再試',
                'access token 尚未到期, 不需換新; 可能過期, 到期後自動試換',
                '使用中, 須重新登入: 請使用者於 Claude Code 執行 /login',
                '使用中之登入已失效: 請使用者於 Claude Code 執行 /login; 其槽位亦須重新登入',
                '使用中之登入已失效: 請使用者於 Claude Code 執行 /login, 或執行 node claudeSwitch.mjs a@x.com 切換過去(槽位之登入仍可用)',
                '使用中之登入已失效: 請使用者於 Claude Code 執行 /login; 其槽位讀不到 meta.json',
                '使用中之登入已失效: 請使用者於 Claude Code 執行 /login, 或執行 node claudeSwitch.mjs a@x.com 切換過去(槽位之登入仍可用); 其槽位換新未成(R), 下次再試',
                '使用中之登入已失效: 請使用者於 Claude Code 執行 /login; 其槽位換新未成(R), 下次再試',
                '使用中之登入已失效: 請使用者於 Claude Code 執行 /login; 其槽位可能過期, 到期後自動試換',
                '使用中之登入已失效: 請使用者於 Claude Code 執行 /login; 其槽位可能過期, 到期後自動試換; 其槽位換新未成(R), 下次再試',
                '使用中之登入已失效: 請使用者於 Claude Code 執行 /login; 其槽位亦須重新登入',
            ])
            let other = (state, stale) => t(state, NOT_OWNER, true, stale ? { stale } : {})
            let pre = '使用中, 使用中之登入屬於另一帳號, '
            assert.deepEqual([other('saved'), other('current'), other('slot-newer'), other('no-slot'), other('saved', true), other('no-slot', true)], [
                `${pre}已存回該帳號之槽位; ${SWITCH_A}`,
                `${pre}該帳號之槽位已是最新; ${SWITCH_A}`,
                `${pre}該帳號之槽位之登入較新, 不以舊登入覆寫; ${SWITCH_A}`,
                `${pre}${NO_SLOT}`,
                `${pre}已存回該帳號之槽位; ${FIRST}`,
                `${pre}${NO_SLOT_OTHER}; ${FIRST}`,
            ])
            //此帳號沒有槽位, 或其槽位讀不到、登入已不可用者, 切換過去必遭拒絕, 不建議以claudeSwitch切換到它
            for (let [o, first] of [[{ noSlot: true }, ADD_A], [{ unreadable: 'meta.json' }, UNREADABLE_A], [{ relogin: true, stale: true }, '此帳號之槽位之登入已不可用, 切換過去之前請先執行 node claudeLogin.mjs a@x.com 重新登入(會開瀏覽器)']]) {
                assert.deepEqual(['saved', 'current', 'slot-newer', 'no-slot'].map((state) => t(state, NOT_OWNER, true, o)), [
                    `${pre}已存回該帳號之槽位; ${first}`,
                    `${pre}該帳號之槽位已是最新; ${first}`,
                    `${pre}該帳號之槽位之登入較新, 不以舊登入覆寫; ${first}`,
                    `${pre}${NO_SLOT_OTHER}; ${first}`,
                ])
            }
        })

        it('程式會回之每一種狀態(取自原始碼)皆有文字與離開碼, 且列於keepClaude之JSDoc與README之表; 沒有多餘者', function() {
            let read = (fp) => fs.readFileSync(fileURLToPath(new URL(`../${fp}`, import.meta.url)), 'utf8')
            let codeOf = (fp) => read(fp).split('\n').filter((line) => !/^\s*(?:\/\/|\/?\*)/.test(line)).join('\n')
            let quoted = (s) => [...s.replace(/={2,3} '[^']*'/g, '').matchAll(/'([a-z-]+)'/g)].map((m) => m[1]) //比較用之字面值不算
            let keep = codeOf('src/claudeKeep.mjs')
            let settle = /async function settleLive[^]*?\n}\n/.exec(codeOf('src/claudeAccounts.mjs'))[0]
            let states = new Set([
                ...[keep, settle].flatMap((s) => [...s.matchAll(/\bstate(?::| =) ([^,}\n]+)/g)].flatMap((m) => quoted(m[1]))),
                ...[...settle.matchAll(/\b(?:done|keep)\('([a-z-]+)'/g)].map((m) => m[1]),
            ])
            assert.deepEqual(['unknown', 'slot-newer', 'no-slot', 'failed'].filter((x) => !states.has(x)), [], '各種寫法皆取得到') //依序為直接回傳、條件式、settleLive之參數、共用之建構
            let all = [...states].sort()
            assert.deepEqual([Object.keys(STATE_TEXT).sort(), Object.keys(STATE_EXIT).sort()], [all, all])
            let doc = /accounts之state為:([^]*?)\*\//.exec(read('src/claudeKeep.mjs'))[1]
            assert.deepEqual([...new Set(quoted(doc))].sort(), all)
            let table = read('README.md').split('\n').filter((line) => /^\| (?:使用中|沒在使用|皆有) \|/.test(line)).join('\n')
            assert.deepEqual(all.filter((x) => !table.includes(`\`${x}\``)), [])
            for (let state of all) {
                assert.ok(!/undefined/.test(accountText({ email: 'a@x.com', active: true, state, reason: state === 'in-use' ? IN_USE.other : 'R' })), state)
            }
        })

        it('認不出使用中之登入屬於誰: 印出原因、備份之檔名與處置, 離開碼1(同讀不到者); 備份不成者照實寫明', async function() {
            for (let isKept of [true, false]) {
                fs.writeFileSync(p.credPath, cred('z', { accountUuid: undefined, expiresAt: Date.now() + 7200000, refreshTokenExpiresAt: Date.now() + 20 * 86400000 }))
                fs.writeFileSync(p.globalConfigPath, JSON.stringify({ oauthAccount: { emailAddress: 'not-an-email' } }))
                settle()
                if (!isKept) {
                    let real = stubs.stub(fs, 'renameSync', (a, b) => {
                        if (b.includes('_backup')) {
                            throw sysErr('EROFS')
                        }
                        return real(a, b)
                    })
                }
                let r = await runKeep([], { opt: { ...fx.opt, claudeExe: stub.exe, funGetQuota: fx.asker('') } })
                assert.deepEqual([r.code, r.raw.slice(1)], [1, [`* not-an-email  使用中, 認不出這次登入屬於哪個帳號, ${isKept ? '已備份使用中之憑證(槽位根目錄之 _backup/kept-live-credentials.json.<時間>.bak)' : '且未能備份使用中之憑證(槽位根目錄之 _backup 寫不進去)'}; 請執行 node claudeLogin.mjs <email> 登入要使用之帳號(會開瀏覽器), 其後再於 Claude Code 登入`]], String(isKept))
            }
        })

        it('認不出使用中之登入屬於誰而全域設定沒有帳號: 首列寫明原因與處置, 其餘帳號照常, 離開碼1; 已由查詢得知所屬者離開碼0, 沒有該列; 一個槽位亦無者仍寫明尚無槽位', async function() {
            let begin = () => {
                fs.writeFileSync(p.credPath, cred('z', { accountUuid: undefined, expiresAt: Date.now() + 7200000, refreshTokenExpiresAt: Date.now() + 20 * 86400000 }))
                fs.writeFileSync(p.globalConfigPath, '{}')
                settle()
            }
            let head = '* (全域設定沒有帳號)  使用中, 認不出這次登入屬於哪個帳號, '
            let act = (mail) => runKeep([], { opt: { ...fx.opt, claudeExe: stub.exe, funGetQuota: fx.asker(mail) } })
            putExpired('b')
            begin()
            let r = await act('')
            assert.deepEqual([r.code, r.raw.length, r.raw[0].startsWith(head), r.raw.slice(1, 3), r.raw[3].startsWith('  注意: can not identify the live account; ')], [1, 4, true, ['  a@x.com  access token 尚未到期, 不需換新', '  b@x.com  已換新'], true], r.raw.join('\n'))
            begin()
            r = await act('b')
            assert.deepEqual([r.code, r.raw.filter((s) => s.startsWith('*'))], [0, []], r.raw.join('\n'))
            for (let n of ['a', 'b']) {
                fs.rmSync(path.dirname(slotFp(n, 'meta.json')), { recursive: true })
            }
            begin()
            r = await act('')
            assert.deepEqual([r.code, r.raw[0], r.raw[1].startsWith(head)], [1, '尚無槽位, 請先執行 node claudeLogin.mjs 或 node claudeCapture.mjs', true], r.raw.join('\n'))
        })

        it('逐帳號一行, 使用中者標*; 離開碼0; 輸出不含權杖(真實行程清單)', async function() {
            this.timeout(2 * ACCOUNT_MAX_MS) //忙碌時真實清單一次即可達數秒
            putExpired('b')
            fx.putSlot('c')
            let r = await runKeep([], { inner: undefined })
            assert.deepEqual([r.code, r.raw, r.errs], [0, ['* a@x.com  使用中, 槽位已是最新', '  b@x.com  已換新', '  c@x.com  access token 尚未到期, 不需換新'], []])
            assert.ok(!/fake-(?:at|rt)/.test(r.raw.join('')))
        })

        it('有未成者離開碼1; 有須重新登入者離開碼5, 兩者皆有時仍為5; 其餘帳號照常', async function() {
            putExpired('b')
            putExpired('c')
            stub.plan({ 'b@x.com': { mode: 'same', code: 1 } })
            let r1 = await runKeep([])
            assert.deepEqual([r1.code, r1.raw.slice(1)], [1, ['  b@x.com  換新未成(the credentials did not change (claude exited with code 1)), 下次再試', '  c@x.com  已換新']])
            putExpired('c')
            stub.plan({ 'b@x.com': { mode: 'same', code: 1 }, 'c@x.com': { mode: 'clear' } })
            let r2 = await runKeep([])
            assert.deepEqual([r2.code, r2.raw.at(-1)], [5, '  c@x.com  須重新登入: 請使用者執行 node claudeLogin.mjs c@x.com(會開瀏覽器)'])
        })

        it('讀不到之槽位: 離開碼1並附處置; 未能確認使用中之登入屬於誰: 不算失敗, 離開碼0; 皆不寫日誌', async function() {
            fx.putSlot('b')
            fs.writeFileSync(slotFp('b'), 'x')
            let r = await runKeep([])
            assert.deepEqual([r.code, r.raw.at(-1)], [1, '  b@x.com  讀不到 .credentials.json, 本次略過: 請使用者執行 node claudeLogin.mjs b@x.com 重新登入(會開瀏覽器)'])
            fx.putSlot('b')
            fs.writeFileSync(p.credPath, cred('a', { accountUuid: undefined, refreshToken: 'n', expiresAt: Date.now() + 7200000, refreshTokenExpiresAt: Date.now() + 25 * 86400000 }))
            settle()
            let r2 = await runKeep([], { opt: { ...fx.opt, claudeExe: stub.exe, funGetQuota: async () => ({ ok: true, email: '', profileErrorType: 'network' }) } })
            assert.deepEqual([r2.code, r2.raw[0]], [0, '* a@x.com  使用中, 未能確認這次登入屬於哪個帳號(network), 下次再試'])
            assert.deepEqual(logLines(), [])
        })

        it('須重新登入(自然到期者與使用中者): 單次執行者每次皆印而不寫日誌, 離開碼5', async function() {
            putExpired('b', { refreshTokenExpiresAt: Date.now() - 1 })
            signOut()
            for (let i = 0; i < 2; i++) {
                let r = await runKeep([])
                assert.deepEqual([r.code, r.raw], [5, [
                    '* a@x.com  使用中之登入已失效: 請使用者於 Claude Code 執行 /login, 或執行 node claudeSwitch.mjs a@x.com 切換過去(槽位之登入仍可用)',
                    '  b@x.com  須重新登入: 請使用者執行 node claudeLogin.mjs b@x.com(會開瀏覽器)',
                ]])
            }
            assert.deepEqual(logLines(), [])
        })

        it('執行中收到SIGINT或SIGTERM: 進行中之帳號處理完才結束, 其餘不再開始; 離開碼依已處理者; 再按一次不中斷亦不重複說明; 結束後移除監聽', async function() {
            for (let [sig, mode, code, line] of [['SIGINT', 'gate', 0, '  b@x.com  已換新'], ['SIGTERM', 'spent', 0, '  b@x.com  已換新'], ['SIGINT', 'gate-same', 1, '  b@x.com  換新未成(the credentials did not change (claude exited with code 1)), 下次再試']]) {
                ;['started', 'gate', 'calls.jsonl', 'used'].forEach((n) => fs.rmSync(stub.fp(n), { force: true }))
                putExpired('b')
                putExpired('c')
                stub.plan({ default: { mode, code } })
                let before = process.rawListeners(sig)
                let pm = runKeep([], { handleSignals: true })
                await until(() => fs.existsSync(stub.fp('started')), 'started')
                signalTwice(sig, before)
                fs.writeFileSync(stub.fp('gate'), '')
                let r = await pm
                assert.deepEqual([r.code, r.raw], [code, ['收到停止訊號, 進行中之帳號處理完即結束', '已停止, 處理了 2 個帳號, 其餘未處理', '* a@x.com  使用中, 槽位已是最新', line]], `${sig} ${mode}`)
                assert.deepEqual([stub.calls().map((c) => c.slot), process.rawListeners(sig)], [['b@x.com'], before])
            }
        })

        it('略過之結果(槽位正由他方使用)不算失敗: 離開碼0', async function() {
            putExpired('b')
            let lk = await acquireSlotsLock(p.slotsRoot)
            let r = await runKeep([])
            await lk.release()
            assert.deepEqual([r.code, r.raw.at(-1)], [0, '  b@x.com  槽位正由另一行程使用, 本次略過'])
        })

        it('警告逐行印出; 使用中之登入屬另一帳號者, 兩種文字皆寫明已保住該登入與切換之處置, 離開碼0(已存回、已是最新、沒有槽位而備份皆同); 所屬帳號之槽位讀不到者離開碼1; 全域設定所記帳號之槽位可能過期、讀不到或沒有槽位者, 兩種文字皆不建議切換到它', async function() {
            liveIsOfB()
            let by = (n) => ({ opt: { ...fx.opt, claudeExe: stub.exe, funGetQuota: fx.asker(n) } })
            let bLine = '  b@x.com  Claude Code 正在使用此帳號, 不換新'
            let r = await runKeep([], by('b'))
            assert.deepEqual([r.code, r.raw], [0, [notOwner('已存回該帳號之槽位'), bLine, `  ${SAVED_WARNING}`]])
            let r2 = await runKeep([], by('b'))
            assert.deepEqual([r2.code, r2.raw], [0, [notOwner('該帳號之槽位已是最新'), bLine, `  ${SAVED_WARNING}`]])
            liveIsOfB()
            let r3 = await runKeep([], by('d'))
            assert.deepEqual([r3.code, r3.raw], [0, [notOwner(NO_SLOT_OTHER), '  b@x.com  access token 尚未到期, 不需換新', `  ${NO_SLOT_WARNING}`]])
            fs.writeFileSync(slotFp('b', 'meta.json'), 'x')
            assert.equal((await runKeep([], by('b'))).code, 1)

            fs.rmSync(slotFp('b', 'meta.json'))
            liveIsOfB()
            fs.writeFileSync(slotFp('a', 'meta.json'), 'x')
            let r5 = await runKeep([], by('b'))
            assert.deepEqual([r5.code, r5.raw], [0, [`* a@x.com  使用中, 使用中之登入屬於另一帳號, 已存回該帳號之槽位; ${UNREADABLE_A}`, bLine, '  注意: the live credentials belong to b@x.com while the global config names a@x.com; they were saved to the slot of that account; to keep using b@x.com, run claudeSwitch to it; the slot of a@x.com can not be read (meta.json), so sign in to it with claudeLogin before switching to it']])

            liveIsOfB()
            fs.rmSync(path.dirname(slotFp('a')), { recursive: true })
            let r4 = await runKeep([], by('b'))
            //a沒有槽位者排在最後, 判斷b時使用中之登入(另一次登入)尚未存回
            assert.deepEqual([r4.code, r4.raw], [0, ['  b@x.com  access token 尚未到期, 不需換新', `* a@x.com  使用中, 使用中之登入屬於另一帳號, 已存回該帳號之槽位; ${ADD_A}`, '  注意: the live credentials belong to b@x.com while the global config names a@x.com; they were saved to the slot of that account; to keep using b@x.com, run claudeSwitch to it; a@x.com has no slot, so sign in to it with claudeLogin before switching to it']])
        })

        it('尚無槽位: 說明如何收錄, 離開碼0; 整輪不動作者寫明原因, 離開碼1; 參數無效離開碼1', async function() {
            fs.writeFileSync(p.credPath, 'half')
            let r = await runKeep([])
            assert.deepEqual([r.code, r.raw[0]], [1, '執行失敗: can not parse .credentials.json'])
            fs.rmSync(p.credPath)
            fs.rmSync(p.globalConfigPath)
            fs.rmSync(p.slotsRoot, { recursive: true })
            let r2 = await runKeep([])
            assert.deepEqual([r2.code, r2.raw], [0, ['尚無槽位, 請先執行 node claudeLogin.mjs 或 node claudeCapture.mjs']])
            let r3 = await runKeep([], { opt: { ...fx.opt, slotsRoot: '' } })
            assert.deepEqual([r3.code, r3.raw, r3.errs.length], [1, [], 1])
        })

        it('前一次切換未完成: 處置方式與原因, 離開碼1', async function() {
            putExpired('b')
            let real = stubs.stub(fs, 'renameSync', (a, b) => {
                if (b === p.globalConfigPath || (b === p.credPath && fs.readFileSync(a, 'utf8').includes('fake-rt-a'))) {
                    throw sysErr('EROFS')
                }
                return real(a, b)
            })
            await assert.rejects(WManageAi.switchClaude('b@x.com', fx.opt), { code: 'SWITCH_INCOMPLETE' })
            stubs.restore()
            let r = await runKeep([])
            assert.deepEqual([r.code, r.raw, stub.calls()], [1, ['前一次切換未完成, 不動作(以 node claudeSwitch.mjs <email> 切換至任一帳號即可處置): the last switch did not finish, switch to an account by hand to finish it'], []])
        })
    })


    describe('常駐', function() {

        let handles = []
        //resident, 起常駐之命令列(o為env之其餘項目), 回傳{ h, lines, rec, done }
        let resident = async (args, extra = {}, o = {}) => {
            let rec = recorder()
            let lines = []
            let h = null
            let done = runKeepCli(args, {
                opt: { ...fx.opt, claudeExe: stub.exe },
                out: (s) => lines.push(strip(s)),
                now: () => T,
                extra: { intervalMs: 20, stopPollMs: 5, onTrace: rec.onTrace, ...extra },
                inner,
                onStart: (x) => {
                    h = x
                    handles.push(x)
                },
                ...o,
            })
            await rec.waitFor((e) => e.type === 'start', 'start')
            return { h, lines, rec, done }
        }

        afterEach(async function() {
            await Promise.all(handles.map((h) => h.stop()))
            handles = []
        })

        it('啟動即執行一次, 其後定時; 只印有動作或須處置者, 相同者不重複; 停止後移除登錄, 離開碼0', async function() {
            putExpired('b')
            putExpired('c')
            stub.plan({ 'c@x.com': { mode: 'clear' } })
            let o = await resident(['--interval', '10'])
            await o.rec.waitFor((e) => e.type === 'wait' && e.n === 3, 'wait 3')
            assert.deepEqual((({ mode, threshold, intervalMs }) => ({ mode, threshold, intervalMs }))(readWatchFile(pk)), { mode: 'keep', threshold: null, intervalMs: 20 })
            await o.h.stop()
            assert.equal(await o.done, 0)
            assert.deepEqual(o.lines, [
                '開始常駐, 每10分鐘維持一次各帳號之登入',
                '  b@x.com  已換新',
                '  c@x.com  須重新登入: 請使用者執行 node claudeLogin.mjs c@x.com(會開瀏覽器)',
                '維持登入之監看已停止: 手動停止',
            ])
            assert.deepEqual([readWatchFile(pk), stub.calls().length], [null, 2])
        })

        it('須重新登入(自然到期者與使用中者)與讀不到之帳號: 第一次見到各印一行並各寫一行日誌, 其後不重複', async function() {
            putExpired('b', { refreshTokenExpiresAt: Date.now() - 1 })
            fx.putSlot('c')
            fs.writeFileSync(slotFp('c', 'meta.json'), 'x')
            signOut()
            let o = await resident(['--interval', '10'])
            await o.rec.waitFor((e) => e.type === 'wait' && e.n === 4, 'wait 4')
            await o.h.stop()
            await o.done
            assert.deepEqual(o.lines.slice(1, -1), [
                '* a@x.com  使用中之登入已失效: 請使用者於 Claude Code 執行 /login, 或執行 node claudeSwitch.mjs a@x.com 切換過去(槽位之登入仍可用)',
                '  b@x.com  須重新登入: 請使用者執行 node claudeLogin.mjs b@x.com(會開瀏覽器)',
                '  c@x.com  讀不到 meta.json, 本次略過: 請使用者執行 node claudeLogin.mjs c@x.com 重新登入(會開瀏覽器)',
            ])
            assert.deepEqual(logLines(), [
                '維持登入: 使用中之 a@x.com 須重新登入(於Claude Code執行/login), 其槽位之登入仍可用, 可切換過去',
                '維持登入: b@x.com 須重新登入(登入憑證已不可用), 不再嘗試',
                '維持登入: c@x.com 之槽位讀不到 meta.json',
            ])
        })

        it('使用中者為另一次登入: 以opt.funGetQuota查其帳號, 相符即存回', async function() {
            fx.putSlot('a', { accountUuid: undefined, refreshTokenExpiresAt: Date.now() + 86400000 })
            fs.writeFileSync(p.credPath, cred('a', { accountUuid: undefined, refreshToken: 'new-login', expiresAt: Date.now() + 7200000, refreshTokenExpiresAt: Date.now() + 20 * 86400000 }))
            settle()
            let asks = []
            let funGetQuota = async (key, o) => {
                asks.push([key, o.useProfile])
                return { ok: true, email: 'a@x.com', windows: [] }
            }
            let o = await resident(['--interval', '10'], { funGetQuota })
            await o.rec.waitFor((e) => e.type === 'wait' && e.n === 2, 'wait 2')
            await o.h.stop()
            await o.done
            assert.deepEqual([o.lines.slice(1, -1), asks, fs.readFileSync(slotFp('a'), 'utf8')], [['* a@x.com  使用中, 已把較新之憑證存回槽位'], [['', true]], fs.readFileSync(p.credPath, 'utf8')])
        })

        it('警告與須處置之結果同樣只印一次; 恢復後再度出現者再印; 存回所屬帳號之槽位後, 其後各次不再印', async function() {
            liveIsOfB()
            let who = 'd'
            let o = await resident(['--interval', '10'], { funGetQuota: async (...a) => fx.asker(who)(...a) })
            let waits = () => o.rec.events.filter((e) => e.type === 'wait').length
            let after = async (n) => {
                let from = waits()
                await until(() => waits() > from + n, 'later')
            }
            let twice = [notOwner(NO_SLOT_OTHER), NO_SLOT_WARNING]
            await after(3)
            assert.deepEqual(o.lines.slice(1), twice)
            who = '' //其間問不到: 狀態已變
            await after(3)
            who = 'd'
            await after(3)
            who = 'b'
            await after(3)
            await o.h.stop()
            await o.done
            assert.deepEqual(o.lines.slice(1, -1), [...twice, '* a@x.com  使用中, 未能確認這次登入屬於哪個帳號(network), 下次再試', ...twice, notOwner('已存回該帳號之槽位'), SAVED_WARNING])
        })

        it('認不出使用中之登入屬於誰者亦印, 只印一次; 全域設定沒有帳號者同, 說明(警告)亦只印一次', async function() {
            for (let [config, heads] of [
                [{ oauthAccount: { emailAddress: 'not-an-email' } }, ['* not-an-email  使用中, 認不出這次登入屬於哪個帳號, ']],
                [{}, ['* (全域設定沒有帳號)  使用中, 認不出這次登入屬於哪個帳號, ', '注意: can not identify the live account; ']],
            ]) {
                fs.writeFileSync(p.credPath, cred('z', { accountUuid: undefined, expiresAt: Date.now() + 7200000, refreshTokenExpiresAt: Date.now() + 20 * 86400000 }))
                fs.writeFileSync(p.globalConfigPath, JSON.stringify(config))
                settle()
                let o = await resident(['--interval', '10'], { funGetQuota: fx.asker('') })
                await until(() => o.rec.events.filter((e) => e.type === 'wait').length > 3, 'later')
                await o.h.stop()
                await o.done
                let lines = o.lines.slice(1, -1)
                assert.deepEqual([lines.length, heads.every((h, i) => lines[i]?.startsWith(h))], [heads.length, true], o.lines.join('\n'))
            }
        })

        it('須處置之狀態解除後再度出現者(字樣相同)再印', async function() {
            fx.putSlot('b')
            let meta = slotFp('b', 'meta.json')
            fs.writeFileSync(meta, 'x')
            let o = await resident(['--interval', '10'])
            let count = () => o.lines.filter((s) => s === '  b@x.com  讀不到 meta.json, 本次略過: 請使用者執行 node claudeLogin.mjs b@x.com 重新登入(會開瀏覽器)').length
            let after = async (n) => {
                let from = o.rec.events.filter((e) => e.type === 'wait').length
                await until(() => o.rec.events.filter((e) => e.type === 'wait').length >= from + n, 'later')
            }
            await after(3)
            assert.equal(count(), 1)
            fs.rmSync(meta)
            await after(2)
            fs.writeFileSync(meta, 'x')
            await after(3)
            assert.equal(count(), 2)
        })

        it('claudeKeep與claudeRotate之常駐者收到SIGINT或SIGTERM: 第一次即印一行說明並停止, 進行中之工作處理完才結束; 其後重複者不中斷亦不重印, 監聽留到結束為止', async function() {
            for (let sig of ['SIGINT', 'SIGTERM']) {
                ;['started', 'gate', 'calls.jsonl'].forEach((n) => fs.rmSync(stub.fp(n), { force: true }))
                putExpired('b')
                putExpired('c')
                stub.plan({ default: { mode: 'gate' } })
                let before = process.rawListeners(sig)
                let o = await resident(['--interval', '10'], {}, { handleSignals: true })
                await until(() => fs.existsSync(stub.fp('started')), 'started')
                signalTwice(sig, before)
                fs.writeFileSync(stub.fp('gate'), '')
                assert.equal(await o.done, 0)
                assert.deepEqual(o.lines, ['開始常駐, 每10分鐘維持一次各帳號之登入', STOP_LINE, '維持登入之監看已停止: 手動停止'], sig)
                assert.deepEqual([stub.calls().map((c) => c.slot), JSON.parse(fs.readFileSync(slotFp('b'), 'utf8')).claudeAiOauth.expiresAt > Date.now(), process.rawListeners(sig)], [['b@x.com'], true, before], sig)

                //claudeRotate: 於查額度之途中收到
                let open = null
                let gate = new Promise((resolve) => {
                    open = resolve
                })
                let asked = false
                let lines = []
                let funGetQuota = async (email) => {
                    asked = true
                    await gate
                    return { ok: true, email, windows: [win(1)] }
                }
                let done = runRotateCli(['--interval', '1'], {
                    opt: { ...fx.opt, claudeExe: stub.exe, funGetQuota },
                    out: (s) => lines.push(strip(s)),
                    now: () => T,
                    extra: { stopPollMs: 5 },
                    onStart: (x) => handles.push(x),
                    handleSignals: true,
                })
                await until(() => asked, 'asked')
                signalTwice(sig, before)
                open()
                assert.equal(await done, 0)
                assert.deepEqual([lines.slice(1), process.rawListeners(sig)], [[STOP_LINE, '監看已停止: 手動停止'], before], sig)
            }
        })

        it('自動切換之監看者順帶維持者亦然: 有動作或須處置者各印一行, 不重複', async function() {
            fx.putSlot('b')
            putExpired('c')
            stub.plan({ default: { mode: 'clear' } })
            let rec = recorder()
            let lines = []
            let h = null
            let done = runRotateCli(['--interval', '1'], {
                opt: { ...fx.opt, claudeExe: stub.exe, funGetQuota: fx.quota({ a: [win(1)], b: [win(1)], c: [win(1)] }) },
                out: (s) => lines.push(strip(s)),
                now: () => T,
                extra: { intervalMs: 20, stopPollMs: 5, onTrace: rec.onTrace },
                onStart: (x) => {
                    h = x
                    handles.push(x)
                },
            })
            await rec.waitFor((e) => e.type === 'wait' && e.n === 1, 'wait 1')
            let real = Date.now
            let later = 0
            stubs.stub(Date, 'now', () => real() + later)
            for (let i = 1; i <= 2; i++) {
                later = i * KEEP_EVERY_MS
                await rec.waitFor(() => rec.events.filter((e) => e.type === 'keep').length === i, `keep ${i}`)
            }
            await h.stop()
            stubs.restore()
            await done
            assert.deepEqual(lines.filter((s) => s.includes('c@x.com')), ['  c@x.com  須重新登入: 請使用者執行 node claudeLogin.mjs c@x.com(會開瀏覽器)'])
            assert.deepEqual(logLines(), ['維持登入: c@x.com 須重新登入(登入憑證已不可用), 不再嘗試'])
        })

        it('startKeep之結果回調失敗(拋錯、回傳之Promise拒絕): 計時器照常, 不產生未處理之拒絕', async function() {
            let rejections = []
            let onRej = (err) => rejections.push(err.message)
            process.on('unhandledRejection', onRej)
            try {
                for (let fail of [() => {
                    throw new Error('sync')
                }, async () => {
                    throw new Error('async')
                }]) {
                    let rec = recorder()
                    let seen = []
                    let h = startKeep({
                        ...fx.opt,
                        claudeExe: stub.exe,
                        intervalMs: 20,
                        stopPollMs: 5,
                        onTrace: rec.onTrace,
                        onResult: (r) => {
                            seen.push(r.action)
                            return fail()
                        },
                    }, inner)
                    handles.push(h)
                    await rec.waitFor((e) => e.type === 'wait' && e.n === 2, 'wait 2')
                    await h.stop()
                    assert.deepEqual(seen.slice(0, 2), ['done', 'done'])
                }
            }
            finally {
                process.off('unhandledRejection', onRej)
            }
            assert.deepEqual(rejections, [])
        })

        it('不傳間隔於extra者依命令列之分鐘數', async function() {
            let o = await resident(['--interval', '7'], { intervalMs: 420000 })
            await o.rec.waitFor((e) => e.type === 'wait' && e.n === 1, 'wait 1')
            let e = o.rec.events.find((x) => x.type === 'start')
            assert.equal(e.intervalMs, 420000)
            let r = await runKeep(['--status'])
            assert.equal(r.code, 0)
            assert.ok(r.raw[0].startsWith(`維持登入之監看者執行中:\n  pid: ${process.pid}\n  模式: keep\n`) && r.raw[0].includes('間隔: 7分鐘\n'), r.raw[0])
        })

        it('一台一個: 已有者即印其資訊, 離開碼0, 不動作亦不改其登錄; 兩種監看者之登錄互不影響', async function() {
            putExpired('b')
            registerWatch(pk, { mode: 'keep', threshold: null, intervalMs: 600000, log: '' })
            let r = await runKeep(['--interval', '10'])
            assert.deepEqual([r.code, r.lines.slice(0, 3), stub.calls()], [0, ['已有維持登入之監看者在執行, 不另起:', `  pid: ${process.pid}`, '  模式: keep'], []])
            assert.equal(readWatchFile(pk).intervalMs, 600000)
            assert.equal(readWatchFile(p), null)
            assert.throws(() => startKeep({ ...fx.opt, claudeExe: stub.exe }), (err) => err.watcher.mode === 'keep')
        })

        it('已有自動切換之監看者: 不另起, 印其實際維持間隔(檢查間隔之整數倍而不小於10分鐘); 切換後即結束者註明須另行啟動', async function() {
            for (let [min, every, mode] of [[1, 10, 'forever'], [5, 10, 'forever'], [7, 14, 'forever'], [30, 30, 'until-switched']]) {
                fs.rmSync(path.join(p.slotsRoot, '_watch.json'), { force: true })
                registerWatch(p, { mode, threshold: 99.5, intervalMs: min * 60000, log: '' })
                let r = await runKeep(['--interval', '10'])
                assert.deepEqual([r.code, r.lines[0], r.lines.at(-1) === '該監看者切換後即結束, 屆時須另行啟動 claudeKeep'], [0, `已有自動切換之監看者在執行, 它約每${every}分鐘順帶維持各帳號之登入, 不另起:`, mode === 'until-switched'], String(min))
                assert.equal(readWatchFile(pk), null)
            }
        })

        it('執行中自動切換之監看者啟動: 其間略過而不結束, 只印一行; 其結束後恢復, 亦只印一行', async function() {
            let o = await resident(['--interval', '10'])
            await o.rec.waitFor((e) => e.type === 'result' && e.action === 'done', 'done')
            let rot = startRotateClaude({ ...fx.opt, claudeExe: stub.exe, singleton: true, intervalMs: 60000, stopPollMs: 5, funGetQuota: fx.quota({ a: [win(1)] }) })
            handles.push(rot)
            let c = await o.rec.waitFor((e) => e.type === 'result' && e.action === 'covered', 'covered')
            putExpired('b')
            await o.rec.waitFor((e) => e.type === 'result' && e.n === c.n + 3, 'covered later')
            assert.deepEqual(stub.calls(), [])
            await rot.stop()
            let d = await o.rec.waitFor((e) => e.type === 'result' && e.action === 'done' && e.n > c.n, 'done again')
            await o.rec.waitFor((e) => e.type === 'result' && e.n === d.n + 2, 'later')
            assert.deepEqual(o.lines, ['開始常駐, 每10分鐘維持一次各帳號之登入', '自動切換之監看者已啟動, 由它順帶維持, 本監看者其間略過', '自動切換之監看者已不在, 恢復由本監看者維持', '  b@x.com  已換新'])
        })

        it('--stop: 請其停止並等待, 離開碼0; 沒有監看者亦為0; 不回應者離開碼1; 不影響自動切換之監看者', async function() {
            let o = await resident(['--interval', '10'])
            let r = await runKeep(['--stop'], { stopOpt: { pollMs: 5 } })
            assert.deepEqual([r.code, r.raw], [0, [STOP_LINE, `監看者(pid ${process.pid})已停止並移除登錄`]])
            assert.deepEqual([await o.done, o.lines.at(-1)], [0, '維持登入之監看已停止: 收到停止請求'])
            registerWatch(p, { mode: 'forever', threshold: 99.5, intervalMs: 60000, log: '' })
            assert.deepEqual((await runKeep(['--stop'])).raw, ['無存活之監看者, 不需停止'])
            assert.deepEqual((await runKeep(['--status'])).raw, ['無(本機沒有存活之維持登入監看者)'])
            assert.equal(readWatchFile(p).mode, 'forever')
            registerWatch(pk, { mode: 'keep', threshold: null, intervalMs: 600000, log: '' })
            let q = await runKeep(['--stop'], { stopOpt: { timeoutMs: 50, pollMs: 5 } })
            assert.deepEqual([q.code, q.raw], [1, ['監看者若正在換新, 處理完才停止, 最多約 1 秒', `停止請求逾時, 監看者(pid ${process.pid})尚未結束(請求已撤回)`]])
            assert.equal((await stopWatch(pk, { timeoutMs: 30, pollMs: 5 })).state, 'timeout')
        })

        it('登錄被他方接手: 離開碼1; 登錄讀不到: 離開碼1且不起', async function() {
            let o = await resident(['--interval', '10'])
            await o.rec.waitFor((e) => e.type === 'wait' && e.n === 1, 'wait 1')
            let mine = readWatchFile(pk)
            let fp = path.join(p.slotsRoot, `${KEEP_WATCH_NAME}.json`)
            fs.writeFileSync(fp, JSON.stringify({ ...mine, startedAt: new Date(Date.parse(mine.startedAt) + 9).toISOString() }))
            assert.deepEqual([await o.done, o.lines.at(-1)], [1, '維持登入之監看已停止: 登錄被他方接手'])
            fs.writeFileSync(fp, '{broken')
            let r = await runKeep(['--interval', '10'])
            assert.deepEqual([r.code, r.errs], [1, ['執行失敗: can not parse _keep.json, delete it if no watcher is running']])
        })
    })


    describe('其他命令列之文字', function() {

        let list = async () => {
            let out = []
            await runListCli([], { opt: fx.opt, out: (s) => out.push(s) })
            return out
        }

        it('claudeList: 登入憑證已不可用者標[須重新登入]與處置; 使用中者之處置不同; 同時標記可能過期者只印一行處置', async function() {
            fx.putSlot('b')
            fs.writeFileSync(slotFp('b'), '{}')
            fs.writeFileSync(slotFp('b', 'meta.json'), JSON.stringify({ email: 'b@x.com', source: 'login', savedAt: new Date().toISOString(), stale: true, staleAt: new Date().toISOString() }))
            fx.putSlot('c')
            let out = await list()
            let i = out.findIndex((s) => s.includes('b@x.com'))
            assert.ok(out[i].startsWith('  b@x.com  [不可切換][可能過期][須重新登入]  '), out[i])
            assert.deepEqual([out[i + 1], out[i + 2].startsWith('  c@x.com  [可切換]')], ['    登入憑證已不可用: 請使用者執行 node claudeLogin.mjs b@x.com 重新登入(會開瀏覽器)', true])
            fs.writeFileSync(p.credPath, cred('a', { refreshTokenExpiresAt: Date.now() - 1 }))
            let out2 = await list()
            assert.ok(out2[0].startsWith('* a@x.com  [不可切換][須重新登入]  '), out2[0])
            assert.equal(out2[1], '    登入憑證已不可用: 請使用者於 Claude Code 執行 /login')
        })

        it('使用中之登入已被清空: claudeList與claudeKeep之說法一致(槽位可用、可能過期、讀不到、亦須重新登入), 標明已失效; 換新未成者claudeKeep另列原因; 只剩該槽位可用時claudeSwitch仍可切換過去', async function() {
            signOut()
            stub.plan({ default: { mode: 'same', code: 1 } })
            let stale = () => fs.writeFileSync(slotFp('a', 'meta.json'), JSON.stringify({ email: 'a@x.com', source: 'capture', savedAt: new Date().toISOString(), stale: true, staleAt: new Date(Date.now() + 1000).toISOString() }))
            let STALE_TAIL = '; 其槽位可能過期, 到期後自動試換'
            let FAILED_TAIL = '; 其槽位換新未成(the credentials did not change (claude exited with code 1)), 下次再試'
            for (let [breakIt, tags, tail, more = ''] of [
                [() => {}, '[可切換][使用中之登入已失效]  ', ', 或執行 node claudeSwitch.mjs a@x.com 切換過去(槽位之登入仍可用)'],
                [() => stale(), '[不可切換][可能過期][使用中之登入已失效]  ', STALE_TAIL],
                [() => [putExpired('a'), stale()], '[不可切換][可能過期][使用中之登入已失效]  ', STALE_TAIL, FAILED_TAIL],
                [() => fs.rmSync(slotFp('a', 'meta.json')), '[可切換][使用中之登入已失效]  ', ', 或執行 node claudeSwitch.mjs a@x.com 切換過去(槽位之登入仍可用)', FAILED_TAIL],
                [() => fs.writeFileSync(slotFp('a', 'meta.json'), 'x'), '[不可切換][使用中之登入已失效][讀不到 meta.json]  ', '; 其槽位讀不到 meta.json'],
                [() => ['meta.json', '.credentials.json'].forEach((n) => fs.writeFileSync(slotFp('a', n), '{}')), '[不可切換][須重新登入][使用中之登入已失效]  ', '; 其槽位亦須重新登入'],
            ]) {
                breakIt()
                let out = await list()
                let kept = await runKeep([])
                assert.ok(out[0].startsWith(`  a@x.com  ${tags}`), out[0])
                let text = `使用中之登入已失效: 請使用者於 Claude Code 執行 /login${tail}`
                assert.deepEqual([out[1].trim(), kept.raw[0].replace('* a@x.com  ', '')], [text, `${text}${more}`])
            }
            fx.putSlot('a')
            let sw = async (email) => {
                let texts = []
                let code = await runSwitchCli([email], { opt: fx.opt, out: (s) => texts.push(s), err: (s) => texts.push(s), observeMs: 0 })
                return [code, texts[0]]
            }
            assert.equal((await sw('b@x.com'))[0], 4) //其餘目標仍依帳號不足處置
            assert.deepEqual(await sw(' A@x.com'), [0, '已切換: (無) -> a@x.com'])
            assert.equal(fx.liveUuid(), 'uuid-a')
        })

        it('claudeList: 讀不到而留有未完成換新之紀錄者, 處置為執行claudeKeep(即復原); claudeSwitch於帳號不足時亦照常執行而先復原', async function() {
            fx.putSlot('b')
            fs.writeFileSync(slotFp('b', '.claude.json'), '{"oauth')
            let rec = path.join(p.slotsRoot, '_renewing-b@x.com.json')
            fs.writeFileSync(rec, JSON.stringify({ slot: 'b@x.com', oauthAccount: { emailAddress: 'b@x.com', accountUuid: 'uuid-b' }, names: ['.claude.json', '.credentials.json'], at: '' }))
            let out = await list()
            let i = out.findIndex((s) => s.includes('b@x.com'))
            assert.ok(out[i].startsWith('  b@x.com  [不可切換][讀不到 .claude.json]  '), out[i])
            assert.equal(out[i + 1], '    該槽位正在換新, 或前次換新中途被結束; 執行 node claudeKeep.mjs 即復原')
            let texts = []
            assert.equal(await runSwitchCli(['b@x.com'], { opt: fx.opt, out: (s) => texts.push(s), err: (s) => texts.push(s), observeMs: 0 }), 0, texts.join('\n'))
            assert.deepEqual([texts[0], fs.existsSync(rec), fx.liveUuid()], ['已切換: a@x.com -> b@x.com', false, 'uuid-b'])
        })

        it('claudeSwitch: 目標即使用中帳號而其槽位為較新之登入者, 寫明未同步; claudeRotate: 須重新登入與讀不到之候選者寫明略過', async function() {
            fx.putSlot('a', { refreshToken: 'newer', refreshTokenExpiresAt: Date.now() + 9 * 86400000 })
            fx.putSlot('b')
            let texts = []
            assert.equal(await runSwitchCli(['a@x.com'], { opt: fx.opt, out: (s) => texts.push(s), observeMs: 0 }), 0)
            assert.equal(texts[0], '目前已是 a@x.com, 未切換(槽位所存者較新, 未同步)')
            fs.writeFileSync(slotFp('b'), '{}')
            fx.putSlot('c')
            fs.writeFileSync(slotFp('c', '.claude.json'), 'null')
            fx.putSlot('d')
            let out = []
            let code = await runRotateCli(['--emails', 'a@x.com,b@x.com,c@x.com,d@x.com'], { opt: { ...fx.opt, funGetQuota: fx.quota({ a: [win(100)], d: [win(1)] }) }, out: (s) => out.push(strip(s)), now: () => T })
            assert.deepEqual([code, fx.liveUuid()], [0, 'uuid-d'])
            assert.ok(out[0].includes('[b@x.com:須重新登入(略過); c@x.com:槽位讀不到(略過); d@x.com:可用 1%]'), out[0])
        })

        it('claudeRotate: 槽位正在換新或寫入時略過, 與另一輪換進行中之字樣分辨', async function() {
            fx.putSlot('b')
            let lk = await acquireSlotsLock(p.slotsRoot)
            let out = []
            let code = await runRotateCli([], { opt: { ...fx.opt, funGetQuota: fx.quota({ a: [win(100)], b: [win(1)] }) }, out: (s) => out.push(strip(s)), now: () => T })
            await lk.release()
            assert.equal(fx.liveUuid(), 'uuid-a')
            assert.ok(out[0].startsWith('槽位正在換新或寫入, 本次略過'), out[0])
            assert.equal(code, 0)
        })
    })


    describe('進入檔(真實子行程, 假家目錄)', function() {

        //cli, 只走不換新之路徑: 真實執行檔不得被呼叫, PATH只留node所在(以替身之根為PATH, 找不到claude)
        let cli = (args) => {
            let drops = Object.keys(process.env).filter((k) => /^(?:path|CLAUDE.*|ANTHROPIC.*)$/i.test(k))
            let env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !drops.includes(k)))
            let r = spawnSync(process.execPath, [fileURLToPath(new URL('../claudeKeep.mjs', import.meta.url)), ...args], {
                env: { ...env, PATH: path.join(process.env.SystemRoot ?? '/usr/bin', 'System32'), USERPROFILE: fx.home, HOME: fx.home, CLAUDE_CONFIG_DIR: fx.opt.configDir },
                cwd: fx.root,
                encoding: 'utf8',
                windowsHide: true,
                timeout: 60000,
            })
            return { code: r.status, out: r.stdout, err: r.stderr }
        }

        it('執行一次: 離開碼0與逐帳號一行; 槽位須重新登入者離開碼5; 參數錯誤2; --status為0', function() {
            fx.putSlot('b')
            let r = cli([])
            assert.deepEqual([r.code, r.out.trim().split(/\r?\n/)[1]], [0, '  b@x.com  access token 尚未到期, 不需換新'], r.err)
            fs.writeFileSync(slotFp('b'), '{}')
            assert.deepEqual([cli([]).code, cli(['--help']).code, cli(['--status']).code], [5, 2, 0])
        })
    })
})
