import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import assert from 'assert'
import { fileURLToPath } from 'url'
import { TASK_NAME, buildWatchTaskXml, encodeTaskXml, parseWhoamiUser, getUserSid, parseSchtasksCsv, queryTask } from '../src/claudeAutostart.mjs'
import { parseAutostartArgs, runAutostartCli } from '../src/cliAutostart.mjs'
import { parseRotateArgs } from '../src/cliRotate.mjs'
import { parseXml, child, childs, dig } from './tools/xmlLite.mjs'
import { createFixture } from './tools/claudeFixture.mjs'


//開機自動監看(R10): 工作排程XML(型態B常駐: BootTrigger加10分鐘心跳之TimeTrigger、PT0S、IgnoreNew、S4U)由純函數產製, 逐元素斷言; 本命令不註冊、不刪除任何排程工作(以注入之函數驗證只產檔與印指令)
//全程不呼叫真實之schtasks與whoami(皆以注入之函數替身)

let SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001'
let NODE = 'C:\\Program Files\\nodejs\\node.exe'
let SCRIPT = 'C:\\proj\\w-manage-ai\\claudeRotate.mjs'
let LOG = 'C:\\Users\\u\\.w-manage-ai\\claude\\_watch.log'
let good = { nodePath: NODE, scriptPath: SCRIPT, sid: SID, threshold: 99.5, intervalMin: 1, logPath: LOG }

let fx = null


describe('unit-claudeAutostart', function() {
    this.timeout(60000)

    beforeEach(function() {
        fx = createFixture('autostart', { home: true })
    })

    afterEach(function() {
        fx.cleanup()
    })


    describe('buildWatchTaskXml (element by element)', function() {

        let xml = () => buildWatchTaskXml(good)
        let root = () => parseXml(xml())

        it('is well-formed (every tag balanced, one root), declared UTF-16, root Task with the 2004/02 schema', function() {
            let r = root()
            assert.strict.equal(r.name, 'Task')
            assert.strict.equal(r.decl, '<?xml version="1.0" encoding="UTF-16"?>')
            assert.strict.equal(r.attrs.version, '1.4')
            assert.strict.equal(r.attrs.xmlns, 'http://schemas.microsoft.com/windows/2004/02/mit/task')
            assert.strict.deepEqual(r.children.map((c) => c.name), ['RegistrationInfo', 'Triggers', 'Principals', 'Settings', 'Actions'])
        })

        it('every line ends with CRLF (no bare LF), and the text ends with a CRLF', function() {
            let t = xml()
            assert.ok(t.endsWith('\r\n'))
            assert.ok(!/(^|[^\r])\n/.test(t), 'a bare LF')
            assert.ok(t.startsWith('<?xml version="1.0" encoding="UTF-16"?>\r\n'))
        })

        it('RegistrationInfo has a description', function() {
            assert.ok(dig(root(), 'RegistrationInfo', 'Description').text.length > 0)
        })

        it('Triggers: a BootTrigger and a TimeTrigger, in this order and nothing else', function() {
            let ts = dig(root(), 'Triggers')
            assert.strict.deepEqual(ts.children.map((c) => c.name), ['BootTrigger', 'TimeTrigger'])
        })

        it('BootTrigger is enabled and has no delay or repetition', function() {
            let b = dig(root(), 'Triggers', 'BootTrigger')
            assert.strict.deepEqual(b.children.map((c) => [c.name, c.text]), [['Enabled', 'true']])
        })

        it('TimeTrigger is the 10 minute heartbeat: repeats every PT10M with no duration (forever), start in the past, enabled', function() {
            let t = dig(root(), 'Triggers', 'TimeTrigger')
            assert.strict.equal(dig(t, 'Repetition', 'Interval').text, 'PT10M')
            assert.strict.equal(dig(t, 'Repetition', 'StopAtDurationEnd').text, 'false')
            assert.strict.equal(childs(dig(t, 'Repetition'), 'Duration').length, 0, 'no Duration means forever')
            assert.strict.equal(child(t, 'StartBoundary').text, '2026-01-01T00:00:00')
            assert.strict.equal(child(t, 'Enabled').text, 'true')
        })

        it('Principal: the given SID, S4U (session 0, no window, no password), least privilege', function() {
            let pr = dig(root(), 'Principals', 'Principal')
            assert.strict.equal(pr.attrs.id, 'Author')
            assert.strict.equal(dig(pr, 'UserId').text, SID)
            assert.strict.equal(dig(pr, 'LogonType').text, 'S4U')
            assert.strict.equal(dig(pr, 'RunLevel').text, 'LeastPrivilege')
            assert.strict.deepEqual(pr.children.map((c) => c.name), ['UserId', 'LogonType', 'RunLevel'])
            assert.strict.equal(childs(dig(root(), 'Principals'), 'Principal').length, 1)
        })

        it('Settings: a resident task (no time limit), IgnoreNew, runs on battery, starts when available', function() {
            let s = dig(root(), 'Settings')
            let v = Object.fromEntries(s.children.map((c) => [c.name, c.text]))
            assert.strict.equal(v.ExecutionTimeLimit, 'PT0S')
            assert.strict.equal(v.MultipleInstancesPolicy, 'IgnoreNew')
            assert.strict.equal(v.DisallowStartIfOnBatteries, 'false')
            assert.strict.equal(v.StopIfGoingOnBatteries, 'false')
            assert.strict.equal(v.StartWhenAvailable, 'true')
            assert.strict.equal(v.RunOnlyIfNetworkAvailable, 'false')
            assert.strict.equal(v.AllowStartOnDemand, 'true')
            assert.strict.equal(v.AllowHardTerminate, 'true')
            assert.strict.equal(v.Enabled, 'true')
            assert.strict.equal(v.WakeToRun, 'false')
            assert.strict.equal(s.children.length, new Set(s.children.map((c) => c.name)).size, 'no duplicated setting')
        })

        it('Actions: one Exec, Context Author; Command is the node path alone, Arguments the script and the options, WorkingDirectory the script folder', function() {
            let a = dig(root(), 'Actions')
            assert.strict.equal(a.attrs.Context, 'Author')
            assert.strict.equal(a.children.length, 1)
            let ex = dig(a, 'Exec')
            assert.strict.equal(dig(ex, 'Command').text, NODE)
            assert.strict.equal(dig(ex, 'Arguments').text, `"${SCRIPT}" --interval 1 --threshold 99.5 --log "${LOG}"`)
            assert.strict.equal(dig(ex, 'WorkingDirectory').text, 'C:\\proj\\w-manage-ai')
            assert.strict.deepEqual(ex.children.map((c) => c.name), ['Command', 'Arguments', 'WorkingDirectory'])
        })

        it('the threshold and the interval are written as given', function() {
            let r = parseXml(buildWatchTaskXml({ ...good, threshold: 90, intervalMin: 15 }))
            assert.ok(dig(r, 'Actions', 'Exec', 'Arguments').text.includes('--interval 15 --threshold 90 '))
            let r2 = parseXml(buildWatchTaskXml({ ...good, threshold: 100, intervalMin: 1440 }))
            assert.ok(dig(r2, 'Actions', 'Exec', 'Arguments').text.includes('--interval 1440 --threshold 100 '))
            let r3 = parseXml(buildWatchTaskXml({ ...good, threshold: 0.5 }))
            assert.ok(dig(r3, 'Actions', 'Exec', 'Arguments').text.includes('--interval 1 --threshold 0.5 '))
        })

        it('special characters in paths are escaped and read back unchanged (&, <, >, apostrophe, spaces, Chinese)', function() {
            let script = 'C:\\開源 & <test>\\it\'s\\claudeRotate.mjs'
            let node = 'D:\\a&b\\node.exe'
            let log = 'C:\\x<y>\\_watch.log'
            let t = buildWatchTaskXml({ ...good, nodePath: node, scriptPath: script, logPath: log })
            let r = parseXml(t)
            let ex = dig(r, 'Actions', 'Exec')
            assert.strict.equal(dig(ex, 'Command').text, node)
            assert.strict.equal(dig(ex, 'Arguments').text, `"${script}" --interval 1 --threshold 99.5 --log "${log}"`)
            assert.strict.equal(dig(ex, 'WorkingDirectory').text, 'C:\\開源 & <test>\\it\'s')
            assert.ok(!t.includes('& <test>'), 'raw & and < must not appear')
        })

        it('every special character of XML and the backtick is written as a numeric reference, so the file is well formed for any legal path', function() {
            let dir = 'C:\\a&b <c> it\'s `d` 中文 &amp; &#38;'
            let t = buildWatchTaskXml({ ...good, nodePath: `${dir}\\node.exe`, scriptPath: `${dir}\\claudeRotate.mjs`, logPath: `${dir}\\_watch.log` })
            let ex = dig(parseXml(t), 'Actions', 'Exec')
            assert.strict.equal(dig(ex, 'Command').text, `${dir}\\node.exe`)
            assert.strict.equal(dig(ex, 'Arguments').text, `"${dir}\\claudeRotate.mjs" --interval 1 --threshold 99.5 --log "${dir}\\_watch.log"`)
            assert.strict.equal(dig(ex, 'WorkingDirectory').text, dir)
            assert.deepStrictEqual([...new Set(t.match(/&[^;]*;/g))].sort(), ['&#x22;', '&#x26;', '&#x27;', '&#x3C;', '&#x3E;', '&#x60;'])
        })

        it('rejects every invalid input and names the field', function() {
            let bad = [
                [{ nodePath: '' }, /invalid nodePath/], [{ nodePath: 5 }, /invalid nodePath/], [{ nodePath: 'a"b' }, /invalid nodePath/], [{ nodePath: 'a\0b' }, /invalid nodePath/], [{ nodePath: undefined }, /invalid nodePath/],
                [{ scriptPath: '' }, /invalid scriptPath/], [{ scriptPath: 'a"b' }, /invalid scriptPath/], [{ scriptPath: null }, /invalid scriptPath/],
                [{ logPath: '' }, /invalid logPath/], [{ logPath: 'a"b' }, /invalid logPath/], [{ logPath: 'a\0' }, /invalid logPath/],
                [{ sid: '' }, /invalid sid/], [{ sid: 'S-1' }, /invalid sid/], [{ sid: 'x' }, /invalid sid/], [{ sid: 'S-1-5-21-1" /><x' }, /invalid sid/], [{ sid: 5 }, /invalid sid/],
                [{ threshold: 0 }, /invalid threshold/], [{ threshold: 100.1 }, /invalid threshold/], [{ threshold: 'x99' }, /invalid threshold/], [{ threshold: null }, /invalid threshold/], [{ threshold: NaN }, /invalid threshold/], [{ threshold: -1 }, /invalid threshold/],
                [{ intervalMin: 0 }, /invalid intervalMin/], [{ intervalMin: 1.5 }, /invalid intervalMin/], [{ intervalMin: 1441 }, /invalid intervalMin/], [{ intervalMin: 'x1' }, /invalid intervalMin/], [{ intervalMin: '1.5' }, /invalid intervalMin/], [{ intervalMin: NaN }, /invalid intervalMin/],
            ]
            for (let [o, re] of bad) {
                assert.throws(() => buildWatchTaskXml({ ...good, ...o }), re, JSON.stringify(o))
            }
        })

        it('numeric strings are taken as their numbers (written as plain numbers)', function() {
            let r = parseXml(buildWatchTaskXml({ ...good, threshold: ' 98.5 ', intervalMin: '1e1' }))
            assert.ok(dig(r, 'Actions', 'Exec', 'Arguments').text.includes('--interval 10 --threshold 98.5 '))
        })

        it('a very small threshold is written as a plain decimal, and the written arguments are accepted by claudeRotate', function() {
            for (let [threshold, text] of [[1e-7, '0.0000001'], ['1e-7', '0.0000001'], [2.5e-9, '0.0000000025']]) {
                let args = dig(parseXml(buildWatchTaskXml({ ...good, threshold })), 'Actions', 'Exec', 'Arguments').text
                assert.strict.equal(args, `"${SCRIPT}" --interval 1 --threshold ${text} --log "${LOG}"`)
                let r = parseRotateArgs(args.slice(SCRIPT.length + 3).replace(/"/g, '').split(' '))
                assert.strict.deepEqual([r.mode, r.interval, r.threshold], ['watch', 1, Number(threshold)])
            }
        })

        it('the invalid-input messages never echo the value', function() {
            for (let o of [{ nodePath: 'secret"path' }, { sid: 'secret-sid' }, { logPath: 'secret"log' }]) {
                assert.throws(() => buildWatchTaskXml({ ...good, ...o }), (err) => !/secret/.test(err.message))
            }
        })

    })


    describe('encodeTaskXml', function() {

        it('UTF-16LE with a BOM: FF FE first, then the text as UTF-16LE (Chinese and astral characters round-trip)', function() {
            let t = buildWatchTaskXml({ ...good, scriptPath: 'C:\\開源𠀀\\claudeRotate.mjs' })
            let b = encodeTaskXml(t)
            assert.strict.equal(b[0], 0xff)
            assert.strict.equal(b[1], 0xfe)
            assert.strict.equal(b.length, 2 + t.length * 2)
            assert.strict.equal(b.subarray(2).toString('utf16le'), t)
            assert.ok(parseXml(b.subarray(2).toString('utf16le')))
        })

        it('is not UTF-8: the first text byte is followed by a zero byte', function() {
            let b = encodeTaskXml('<a/>')
            assert.strict.deepEqual([...b], [0xff, 0xfe, 0x3c, 0x00, 0x61, 0x00, 0x2f, 0x00, 0x3e, 0x00])
        })

    })


    describe('parseWhoamiUser and getUserSid', function() {

        let en = 'USER INFORMATION\r\n----------------\r\n\r\nUser Name     SID\r\n============= ==============================================\r\nhost\\user      S-1-5-21-1111111111-2222222222-3333333333-1001\r\n'
        let zh = '使用者資訊\r\n----------------\r\n\r\n使用者名稱     SID\r\n============= ==============================================\r\nhost\\user      S-1-5-21-1111111111-2222222222-3333333333-1001\r\n'

        it('takes the SID from the English and the Chinese output', function() {
            assert.strict.equal(parseWhoamiUser(en), SID)
            assert.strict.equal(parseWhoamiUser(zh), SID)
        })

        it('throws (never guesses) when there is no SID', function() {
            for (let t of ['', 'nothing here', 'S-1', undefined, null, 5, 'ERROR: x']) {
                assert.throws(() => parseWhoamiUser(t), /^Error: can not determine the SID of the current user from whoami output$/, String(t))
            }
        })

        it('getUserSid: uses the injected runner; a failing runner and an output without SID both throw with a fixed message', async function() {
            assert.strict.equal(await getUserSid(async () => en), 'S-1-5-21-1111111111-2222222222-3333333333-1001')
            await assert.rejects(getUserSid(async () => {
                throw new Error('boom secret')
            }), (err) => err.message === 'can not run whoami /user to get the SID of the current user')
            await assert.rejects(getUserSid(async () => 'no sid'), /can not determine the SID/)
        })

    })


    describe('parseSchtasksCsv and queryTask', function() {

        //真實擷取之形狀(2026-12-13, 繁中Windows之 schtasks /query /tn <名> /fo csv /v /nh, 取自內建工作, 主機名稱已改為HOST): 一列, 欄位全以雙引號包住,
        //依序為主機名稱、工作名稱、下次執行時間、狀態、登入模式、上次執行時間、上次結果、作者…; 解析依位置取第3(下次)、4(狀態)、6(上次)、7(上次結果)欄
        let realRow = '"HOST","\\Microsoft\\Windows\\AccountHealth\\RecoverabilityToastTask","不適用","就緒","互動/背景","2026/12/12 18:29:11","-2147221164","Microsoft Corporation","COM 處理常式","不適用","AccountHealth 工作處理程式會評估 Microsoft 帳戶的狀態，並採取任何必要的修復動作","已啟用","已停用","在電池模式時停止","INTERACTIVE","已停用","72:00:00","排程資料無法以此格式提供。","當事件發生時","不適用","不適用","不適用","不適用","不適用","不適用","不適用","不適用","不適用"\r\n'
        //同一命令之list格式於欄位前另有空行與「資料夾:」標頭列(同日擷取), 曾使依行位置之解析整體錯位(下次執行被解成工作名稱)
        let realList = '\r\n資料夾: \\Microsoft\\Windows\\AccountHealth\r\n主機名稱:                             HOST\r\n工作名稱:                             \\Microsoft\\Windows\\AccountHealth\\RecoverabilityToastTask\r\n下次執行時間:                         不適用\r\n狀態:                                 就緒\r\n登入模式:                             互動/背景\r\n上次執行時間:                         2026/12/12 18:29:11\r\n上次結果:                             -2147221164\r\n作者:                                 Microsoft Corporation\r\n'
        let mk = (next, status, last, res) => `"HOST","\\w-manage-ai claude watch","${next}","${status}","僅限互動式","${last}","${res}","HOST\\user"\r\n`

        //CSV之解析由自有套件w-data-csv之parseCsv負責(此處不mock, 走真實解析)
        it('reads the fields of a really captured row by position', async function() {
            assert.strict.deepEqual(await parseSchtasksCsv(realRow), { nextRun: '不適用', status: '就緒', lastRun: '2026/12/12 18:29:11', lastResult: -2147221164, lastResultHex: '0x80040154' })
        })

        it('reads by position in any language; the time keeps its colons; leading lines that are not a row (a warning) are skipped', async function() {
            let zh = await parseSchtasksCsv(mk('2026/12/14 上午 12:10:00', '就緒', '2026/12/13 上午 11:59:00', '0'))
            assert.strict.deepEqual(zh, { nextRun: '2026/12/14 上午 12:10:00', status: '就緒', lastRun: '2026/12/13 上午 11:59:00', lastResult: 0, lastResultHex: '0x00000000' })
            let en = await parseSchtasksCsv(`WARNING: something\r\n\r\n${mk('12/14/2026 12:10:00 AM', 'Ready', '12/13/2026 11:59:00 AM', '0')}`)
            assert.strict.deepEqual(en, { nextRun: '12/14/2026 12:10:00 AM', status: 'Ready', lastRun: '12/13/2026 11:59:00 AM', lastResult: 0, lastResultHex: '0x00000000' })
        })

        it('a field with a comma or a doubled quote inside is read as one field', async function() {
            let r = await parseSchtasksCsv('"HOST","\\t","Dec 14, 2026","Ready, idle","x","Dec 13, 2026","5","a ""quoted"" author"\r\n')
            assert.strict.deepEqual(r, { nextRun: 'Dec 14, 2026', status: 'Ready, idle', lastRun: 'Dec 13, 2026', lastResult: 5, lastResultHex: '0x00000005' })
        })

        it('the last result is a signed decimal: negative values are shown as the 32-bit hex', async function() {
            let hex = async (res) => (await parseSchtasksCsv(mk('n', 's', 'l', res))).lastResultHex
            assert.strict.deepEqual([await hex('-2147024894'), (await parseSchtasksCsv(mk('n', 's', 'l', '-2147024894'))).lastResult], ['0x80070002', -2147024894])
            assert.strict.equal(await hex('267009'), '0x00041301')
            assert.strict.equal(await hex('-1073741510'), '0xc000013a')
        })

        it('a non-numeric or empty last result is null and empty hex (empty is not 0)', async function() {
            for (let res of ['N/A', '']) {
                let r = await parseSchtasksCsv(mk('n', 's', 'l', res))
                assert.strict.equal(r.lastResult, null, res)
                assert.strict.equal(r.lastResultHex, '', res)
            }
        })

        it('the list format output (with its folder header line) is not accepted: it rejects instead of being read at shifted positions', async function() {
            await assert.rejects(parseSchtasksCsv(realList), /^Error: can not parse schtasks output$/)
        })

        it('fewer than 7 fields, no row, or not text rejects with a fixed message', async function() {
            for (let t of ['', 'x', '"a","b","c","d","e","f"\r\n', undefined, null, 5]) {
                await assert.rejects(parseSchtasksCsv(t), /^Error: can not parse schtasks output$/, String(t))
            }
        })

        it('queryTask: registered with the parsed info; the runner is the only thing called', async function() {
            let calls = 0
            let q = await queryTask(async () => {
                calls++
                return mk('2026/12/14 上午 12:10:00', '就緒', '2026/12/13 上午 11:59:00', '0')
            })
            assert.strict.equal(calls, 1)
            assert.strict.equal(q.registered, true)
            assert.strict.equal(q.info.status, '就緒')
            assert.strict.equal(q.detail, '')
        })

        it('queryTask: a failing runner means not registered; the first line of the error is dropped and the rest is kept (at most 200 characters)', async function() {
            //execProcess失敗時以字串reject(非Error物件)
            let q = await queryTask(async () => {
                return Promise.reject('Error: exit code 1\nERROR: The system cannot find the file specified.\n')
            })
            assert.strict.deepEqual(q, { registered: false, info: null, detail: 'ERROR: The system cannot find the file specified.' })
            let q2 = await queryTask(async () => {
                return Promise.reject('x\n' + 'y'.repeat(500))
            })
            assert.strict.equal(q2.detail.length, 200)
            let q3 = await queryTask(async () => {
                throw new Error('object error')
            })
            assert.strict.deepEqual(q3, { registered: false, info: null, detail: '' })
        })

        it('queryTask: an output that can not be parsed throws (not mistaken for "not registered")', async function() {
            await assert.rejects(queryTask(async () => 'garbage'), /can not parse schtasks output/)
        })

        it('the task name is fixed', function() {
            assert.strict.equal(TASK_NAME, 'w-manage-ai claude watch')
        })

    })


    describe('parseAutostartArgs', function() {

        it('--xml with the defaults, with options, --status, --remove', function() {
            assert.strict.deepEqual(parseAutostartArgs(['--xml', 'a.xml']), { mode: 'xml', xml: 'a.xml', threshold: 99.5, interval: 1 })
            assert.strict.deepEqual(parseAutostartArgs(['--xml', 'a.xml', '--threshold', '98', '--interval', '5']), { mode: 'xml', xml: 'a.xml', threshold: 98, interval: 5 })
            //--status與--remove不帶檔案: xml為空字串, 其餘取預設
            assert.strict.deepEqual(parseAutostartArgs(['--status']), { mode: 'status', xml: '', threshold: 99.5, interval: 1 })
            assert.strict.deepEqual(parseAutostartArgs(['--remove']), { mode: 'remove', xml: '', threshold: 99.5, interval: 1 })
        })

        it('--interval accepts exactly 1 and 1440 minutes (the limits), --threshold accepts exactly 100', function() {
            assert.strict.equal(parseAutostartArgs(['--xml', 'a.xml', '--interval', '1']).interval, 1)
            assert.strict.equal(parseAutostartArgs(['--xml', 'a.xml', '--interval', '1440']).interval, 1440)
            assert.strict.equal(parseAutostartArgs(['--xml', 'a.xml', '--threshold', '100']).threshold, 100)
        })

        it('every invalid combination throws', function() {
            let cases = [
                [[], /須恰給 --xml、--status、--remove 其中之一/],
                [['--help'], /不認得的參數: --help/],
                [['--xml'], /參數缺值: --xml/],
                [['--xml', 'a.xml', '--status'], /須恰給/],
                [['--status', '--remove'], /須恰給/],
                [['--status', '--threshold', '99'], /只能搭配 --xml/],
                [['--remove', '--interval', '2'], /只能搭配 --xml/],
                [['--xml', 'a.xml', '--threshold', '0'], /--threshold 須為/],
                [['--xml', 'a.xml', '--threshold', '101'], /--threshold 須為/],
                [['--xml', 'a.xml', '--threshold', '0x10'], /--threshold 須為/],
                [['--xml', 'a.xml', '--interval', '0'], /--interval 須為1至1440之整數分鐘數/],
                [['--xml', 'a.xml', '--interval', '1.5'], /--interval 須為1至1440之整數分鐘數/],
                [['--xml', 'a.xml', '--interval', '1441'], /--interval 須為1至1440之整數分鐘數/],
                [['--xml', 'a.xml', '--xml', 'b.xml'], /參數重複: --xml/],
            ]
            for (let [args, re] of cases) {
                assert.throws(() => parseAutostartArgs(args), re, JSON.stringify(args))
            }
        })

    })


    describe('runAutostartCli (never registers, never deletes)', function() {

        let run = async (args, o = {}) => {
            let out = []
            let errs = []
            let log = { sid: 0, query: 0 }
            let code = await runAutostartCli(args, {
                opt: fx.opt,
                platform: 'win32',
                nodePath: NODE,
                scriptPath: SCRIPT,
                funSid: async () => {
                    log.sid++
                    return `host\\user ${SID}`
                },
                funQuery: async () => {
                    log.query++
                    return Promise.reject('Error\nERROR: not found')
                },
                out: (s) => out.push(s),
                err: (s) => errs.push(s),
                ...o,
            })
            return { code, out, errs, log }
        }

        it('--xml writes a UTF-16LE (BOM) task file that reads back as the expected task, and prints the registration command with the absolute path', async function() {
            let fp = path.join(fx.root, 'out', 'task.xml')
            let r = await run(['--xml', fp, '--threshold', '98', '--interval', '3'])
            assert.strict.equal(r.code, 0)
            let b = fs.readFileSync(fp)
            assert.strict.deepEqual([b[0], b[1]], [0xff, 0xfe])
            let t = parseXml(b.subarray(2).toString('utf16le'))
            assert.strict.equal(dig(t, 'Principals', 'Principal', 'UserId').text, SID)
            let ex = dig(t, 'Actions', 'Exec')
            assert.strict.equal(dig(ex, 'Command').text, NODE)
            assert.strict.equal(dig(ex, 'Arguments').text, `"${SCRIPT}" --interval 3 --threshold 98 --log "${path.join(fx.opt.slotsRoot, '_watch.log')}"`)
            let text = r.out.join('\n')
            assert.ok(text.includes(`schtasks /create /tn "${TASK_NAME}" /xml "${path.resolve(fp)}"`), text)
            assert.ok(text.includes('以系統管理員身分執行'), text)
            //三則輸出: 寫出之檔、註冊指令、註冊後之檢查方式與心跳說明
            assert.strict.equal(r.out.length, 3, text)
            assert.ok(r.out[2].startsWith('註冊後以 node claudeAutostart.mjs --status 檢查') && r.out[2].includes('每10分鐘'), r.out[2])
            assert.strict.deepEqual(r.log, { sid: 1, query: 0 })
            assert.strict.deepEqual(r.errs, [])
        })

        it('--xml with a relative path resolves it against the current directory; the default script is claudeRotate.mjs next to the package root', async function() {
            //相對於目前工作目錄之路徑, 解析後落在夾具內(不於工作目錄留檔)
            let abs = path.join(fx.root, 'rel', 't.xml')
            let rel = path.relative(process.cwd(), abs)
            assert.ok(!path.isAbsolute(rel))
            let r = await run(['--xml', rel], { scriptPath: undefined })
            assert.strict.equal(r.code, 0)
            let b = fs.readFileSync(abs)
            let t = parseXml(b.subarray(2).toString('utf16le'))
            let script = fileURLToPath(new URL('../claudeRotate.mjs', import.meta.url))
            assert.ok(dig(t, 'Actions', 'Exec', 'Arguments').text.startsWith(`"${script}" `), dig(t, 'Actions', 'Exec', 'Arguments').text)
            assert.ok(r.out.join('\n').includes(abs))
        })

        it('--xml: a failing SID lookup is exit 1 with a fixed message and no file is written', async function() {
            let fp = path.join(fx.root, 'no.xml')
            let r = await run(['--xml', fp], {
                funSid: async () => {
                    throw new Error('x')
                },
            })
            assert.strict.equal(r.code, 1)
            assert.ok(r.errs[0].startsWith('產製失敗: can not run whoami /user'), r.errs[0])
            assert.ok(!fs.existsSync(fp))
        })

        it('--xml: an invalid path of the node or the script (a quote) is exit 1 and no file is written', async function() {
            let fp = path.join(fx.root, 'no2.xml')
            let r = await run(['--xml', fp], { nodePath: 'C:\\a"b\\node.exe' })
            assert.strict.equal(r.code, 1)
            assert.ok(r.errs[0].includes('invalid nodePath'), r.errs[0])
            assert.ok(!fs.existsSync(fp))
        })

        it('--status, not registered: exit 0 with the reason; registered: the fields; the query runner is the only external call', async function() {
            let r = await run(['--status'])
            assert.strict.equal(r.code, 0)
            assert.ok(r.out[0].startsWith(`未註冊: 工作排程「${TASK_NAME}」(schtasks回報: ERROR: not found)`), r.out[0])
            assert.strict.deepEqual(r.log, { sid: 0, query: 1 })

            let text = '"H","\\t","2026/12/14 上午 12:10:00","就緒","x","2026/12/13 上午 11:59:00","-2147024894"\r\n'
            let r2 = await run(['--status'], { funQuery: async () => text })
            assert.strict.equal(r2.code, 0)
            assert.ok(r2.out[0].includes('已註冊') && r2.out[0].includes('狀態: 就緒') && r2.out[0].includes('上次結果: -2147024894(0x80070002)'), r2.out[0])
        })

        it('--status with output that can not be parsed: exit 1', async function() {
            let r = await run(['--status'], { funQuery: async () => 'garbage' })
            assert.strict.equal(r.code, 1)
            assert.ok(r.errs[0].startsWith('查詢失敗: can not parse schtasks output'), r.errs[0])
        })

        it('--remove prints the delete command only: nothing is called, nothing is written', async function() {
            let r = await run(['--remove'])
            assert.strict.equal(r.code, 0)
            assert.ok(r.out[0].includes(`schtasks /delete /tn "${TASK_NAME}" /f`), r.out[0])
            assert.ok(r.out[0].includes('本命令不自行刪除'))
            assert.strict.deepEqual(r.log, { sid: 0, query: 0 })
        })

        it('a platform other than win32: exit 1 and the message, for every mode, nothing written', async function() {
            let fp = path.join(fx.root, 'lin.xml')
            for (let args of [['--xml', fp], ['--status'], ['--remove']]) {
                let r = await run(args, { platform: 'linux' })
                assert.strict.equal(r.code, 1, JSON.stringify(args))
                assert.ok(r.out[0].includes('本平台(linux)不支援'), r.out[0])
                assert.strict.deepEqual(r.log, { sid: 0, query: 0 })
            }
            assert.ok(!fs.existsSync(fp))
        })

        it('an invalid argument: exit 2, the usage on stderr, nothing called', async function() {
            for (let args of [[], ['--help'], ['--status', '--interval', '1'], ['--xml', 'a.xml', '--interval', '0']]) {
                let r = await run(args)
                assert.strict.equal(r.code, 2, JSON.stringify(args))
                assert.ok(r.errs[0].includes('用法: node claudeAutostart.mjs'), r.errs[0])
                assert.strict.deepEqual(r.log, { sid: 0, query: 0 })
                assert.strict.deepEqual(r.out, [])
            }
        })

    })

})
