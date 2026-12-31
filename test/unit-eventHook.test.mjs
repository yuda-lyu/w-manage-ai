import './tools/testHome.mjs'
import path from 'path'
import assert from 'assert'
import { fileURLToPath } from 'url'
import { ATTENDED_ENV, isAttended, formatHookSummary, getEventHookConfig } from '../src/eventHook.mjs'


//eventHook之純函式(不起中樞、不連線): 互動判定、事件摘要之版面、Stop hook設定片段與其參數驗證
describe('unit-eventHook', function() {
    let errCode = (fn) => {
        try {
            fn()
        }
        catch (err) {
            return err.code
        }
        return null
    }
    let errMsg = (fn) => {
        try {
            fn()
        }
        catch (err) {
            return err.message
        }
        return null
    }
    let fwd = (p) => p.split(path.sep).join('/')

    describe('isAttended', () => {
        it('只有環境變數為字串"1"或呼叫端明示attended===true才視為互動', () => {
            assert.strictEqual(ATTENDED_ENV, 'CLAUDE_CODE_SESSION_ATTENDED')
            assert.strictEqual(isAttended({ [ATTENDED_ENV]: '1' }, false), true)
            for (let v of ['0', '', 'true', 'yes', 1, true, undefined, null]) {
                assert.strictEqual(isAttended({ [ATTENDED_ENV]: v }, false), false, String(v))
            }
            assert.strictEqual(isAttended({}, true), true)
            assert.strictEqual(isAttended({}, 'true'), false)
            assert.strictEqual(isAttended({}, 1), false)
            //env本身無效: 不拋錯而視為非互動
            assert.strictEqual(isAttended(null, false), false)
            assert.strictEqual(isAttended('1', false), false)
            assert.strictEqual(isAttended(undefined, false), false)
            assert.strictEqual(isAttended(null, true), true)
        })
    })

    describe('formatHookSummary', () => {
        let mk = (id, over = {}) => ({ id, type: 'task', source: '', content: 'hello', ...over })
        let inboxDir = path.join('some', 'inbox', 'main')

        it('首行說明數量與收件匣位置(路徑以正斜線), 其後每則一行, 末行說明確認方式', () => {
            let text = formatHookSummary({ target: 'main', inboxDir, events: [{ ev: mk('e1'), reminder: false }], remindMin: 30, ackCmd: 'node ack.mjs --target main' })
            let lines = text.split('\n')
            assert.strictEqual(lines.length, 3)
            assert.strictEqual(lines[0], `[事件通知] 對象 main 有 1 則待處理事件, 完整內容見收件匣 ${fwd(inboxDir)}/<id>.json`)
            assert.strictEqual(lines[1], '- e1 task hello')
            assert.strictEqual(lines[2], '處理後請確認: node ack.mjs --target main <id>...; 未確認者每 30 分鐘提醒一次')
            assert.ok(!lines[0].includes('其中'))
        })

        it('提醒者標[提醒]並於首行計其數; source非空者以括號附於type之後(逾32字元截斷); 內容逾80字元截斷', () => {
            let events = [
                { ev: mk('e1', { source: 'ci' }), reminder: false },
                { ev: mk('e2', { source: 's'.repeat(40), content: 'x'.repeat(100) }), reminder: true },
                { ev: mk('e3', { content: 'line1\nline2' }), reminder: true },
            ]
            let text = formatHookSummary({ target: 'main', inboxDir, events, remindMin: 5, ackCmd: 'ack' })
            let lines = text.split('\n')
            assert.strictEqual(lines.length, 5)
            assert.ok(lines[0].includes('有 3 則待處理事件(其中 2 則為提醒: 先前已通知而未確認)'))
            assert.strictEqual(lines[1], '- e1 task (ci) hello')
            assert.strictEqual(lines[2], `- e2 task (${'s'.repeat(32)}...) ${'x'.repeat(80)}... [提醒]`)
            //內容內之換行不得拆成多行(摘要一則一行)
            assert.ok(!lines[3].includes('\n') && lines[3].startsWith('- e3 task line1') && lines[3].endsWith(' [提醒]'))
            assert.ok(lines[3].includes('line2'))
            assert.strictEqual(lines[4], '處理後請確認: ack <id>...; 未確認者每 5 分鐘提醒一次')
        })

        it('type與source內之控制字元(換行、跳脫字元)不得拆行或偽造摘要行; 逾長者截斷(收到之事件未必經buildEvent檢測)', () => {
            let events = [
                { ev: mk('e1', { type: 'a\n- forged-id fake line' }), reminder: false },
                { ev: mk('e2', { type: `t\u001b[31m${'z'.repeat(80)}`, source: 'x\ry' }), reminder: false },
            ]
            let text = formatHookSummary({ target: 'main', inboxDir, events, remindMin: 30, ackCmd: 'ack' })
            let lines = text.split('\n')
            assert.strictEqual(lines.length, 4, text)
            assert.strictEqual(lines[1], '- e1 a - forged-id fake line hello')
            assert.ok(!/\p{Cc}/u.test(lines[2]), JSON.stringify(lines[2]))
            //type逾64字元截斷(控制字元先換成空白): 前64字元為't [31m'加58個z
            assert.strictEqual(lines[2], `- e2 t [31m${'z'.repeat(58)}... (x y) hello`)
        })
    })

    describe('getEventHookConfig', () => {
        let nodePath = path.join(path.parse(process.cwd()).root, 'tools', 'node.exe')
        let scriptPath = path.join(path.parse(process.cwd()).root, 'pkg dir', 'eventWait.mjs')

        it('預設值: timeout 3600秒, 等候59分鐘, 提醒30分鐘; 設定為hooks.Stop之command hook且asyncRewake; 命令之路徑以雙引號包住並用正斜線', () => {
            let r = getEventHookConfig({ target: 'alpha', nodePath, scriptPath })
            assert.strictEqual(r.timeoutMin, 59)
            assert.strictEqual(r.command, `"${fwd(nodePath)}" "${fwd(scriptPath)}" --target alpha --hook --timeout-min 59 --remind-min 30`)
            assert.deepStrictEqual(r.settings, {
                hooks: { Stop: [{ hooks: [{ type: 'command', command: r.command, timeout: 3600, asyncRewake: true }] }] },
            })
            //預設之node與腳本為目前之node與本套件根目錄之eventWait.mjs
            let d = getEventHookConfig({ target: 'alpha' })
            assert.ok(d.command.startsWith(`"${fwd(process.execPath)}" "`))
            assert.ok(d.command.includes(`"${fwd(fileURLToPath(new URL('../eventWait.mjs', import.meta.url)))}"`))
        })

        it('選項依序附加: --port、--event-root(以雙引號與正斜線)、--attended; 未給者不附', () => {
            let base = getEventHookConfig({ target: 'alpha', nodePath, scriptPath }).command
            let evRoot = path.join(path.parse(process.cwd()).root, 'ev root')
            assert.strictEqual(getEventHookConfig({ target: 'alpha', nodePath, scriptPath, port: 9001 }).command, `${base} --port 9001`)
            assert.strictEqual(getEventHookConfig({ target: 'alpha', nodePath, scriptPath, eventRoot: evRoot }).command, `${base} --event-root "${fwd(evRoot)}"`)
            assert.strictEqual(getEventHookConfig({ target: 'alpha', nodePath, scriptPath, attended: true }).command, `${base} --attended`)
            assert.strictEqual(getEventHookConfig({ target: 'alpha', nodePath, scriptPath, attended: false }).command, base)
            assert.strictEqual(
                getEventHookConfig({ target: 'alpha', nodePath, scriptPath, port: 9001, eventRoot: evRoot, attended: true }).command,
                `${base} --port 9001 --event-root "${fwd(evRoot)}" --attended`
            )
        })

        it('timeoutSec: 120至86400之整數; 等候分鐘數為(秒/60取整)減1(至少1, 故等候時間必小於hook之timeout)', () => {
            let cases = [[120, 1], [121, 1], [179, 1], [180, 2], [181, 2], [3600, 59], [86400, 1439]]
            for (let [sec, min] of cases) {
                let r = getEventHookConfig({ target: 'alpha', timeoutSec: sec, nodePath, scriptPath })
                assert.strictEqual(r.timeoutMin, min, String(sec))
                assert.ok(r.command.includes(` --timeout-min ${min} `), String(sec))
                assert.strictEqual(r.settings.hooks.Stop[0].hooks[0].timeout, sec)
                //等候時間(分鐘)須小於hook之timeout(分鐘), 於hook被終止前自行結束
                assert.ok(r.timeoutMin * 60 < sec, String(sec))
            }
            //60秒(等候1分鐘即與hook之timeout相等)及以下、逾上限、非整數、非數字皆拒絕
            for (let bad of [119, 90, 60, 59, 86401, 0, -60, 3600.5, 'x3600', '', '3600.5', true, NaN, Infinity, null]) {
                assert.strictEqual(errCode(() => getEventHookConfig({ target: 'alpha', timeoutSec: bad })), 'EVENT_INVALID', String(bad))
            }
            assert.strictEqual(errMsg(() => getEventHookConfig({ target: 'alpha', timeoutSec: 119 })), 'timeoutSec須為120至86400之整數')
            //數字字串同數字(設定片段內為數值)
            let s = getEventHookConfig({ target: 'alpha', timeoutSec: '180', remindMin: '1e1', port: ' 9001 ', nodePath, scriptPath })
            assert.strictEqual(s.settings.hooks.Stop[0].hooks[0].timeout, 180)
            assert.strictEqual(s.timeoutMin, 2)
            assert.ok(s.command.endsWith('--timeout-min 2 --remind-min 10 --port 9001'), s.command)
        })

        it('remindMin: 0至525600之有限數字(0為每次再提醒, 僅供測試); 負數、逾上限、非數字、NaN、無限大拒絕', () => {
            for (let ok of [0, 0.5, 30, 1440, 525600]) {
                let r = getEventHookConfig({ target: 'alpha', remindMin: ok, nodePath, scriptPath })
                assert.ok(r.command.endsWith(`--remind-min ${ok}`), String(ok))
            }
            for (let bad of [-1, -0.1, 525601, 1e9, NaN, Infinity, -Infinity, 'x30', '', null, true]) {
                assert.strictEqual(errCode(() => getEventHookConfig({ target: 'alpha', remindMin: bad })), 'EVENT_INVALID', String(bad))
            }
            assert.strictEqual(errMsg(() => getEventHookConfig({ target: 'alpha', remindMin: -1 })), 'remindMin須為0至525600之數字')
        })

        it('port與eventRoot: 有給者須為1至65535之整數與非空字串, 否則拒絕(與命令列之參數驗證一致, 不產出必然失敗之命令)', () => {
            for (let ok of [1, 8717, 65535]) {
                assert.ok(getEventHookConfig({ target: 'alpha', port: ok, nodePath, scriptPath }).command.endsWith(`--port ${ok}`), String(ok))
            }
            for (let bad of [0, 65536, -1, 8717.5, 'x8717', '', '0', NaN, Infinity, null]) {
                assert.strictEqual(errCode(() => getEventHookConfig({ target: 'alpha', port: bad })), 'EVENT_INVALID', `port ${String(bad)}`)
            }
            assert.strictEqual(errMsg(() => getEventHookConfig({ target: 'alpha', port: 0 })), 'port須為1至65535之整數')
            for (let bad of ['', 5, null, {}, 'a\0b']) {
                assert.strictEqual(errCode(() => getEventHookConfig({ target: 'alpha', eventRoot: bad })), 'EVENT_INVALID', `eventRoot ${String(bad)}`)
            }
            assert.strictEqual(errMsg(() => getEventHookConfig({ target: 'alpha', eventRoot: '' })), 'eventRoot須為非空字串')
        })

        it('命令以雙引號包住路徑: nodePath、scriptPath、eventRoot含雙引號、反引號、$、%或控制字元者拒絕(空格與中文可)', () => {
            let root = path.parse(process.cwd()).root
            for (let ch of ['"', '`', '$', '%', '\n', '\t']) {
                for (let key of ['nodePath', 'scriptPath', 'eventRoot']) {
                    let cfg = { target: 'alpha', nodePath, scriptPath, [key]: `${root}x${ch}y` }
                    assert.strictEqual(errCode(() => getEventHookConfig(cfg)), 'EVENT_INVALID', `${key} ${JSON.stringify(ch)}`)
                }
            }
            assert.ok(errMsg(() => getEventHookConfig({ target: 'alpha', nodePath: `${root}x"y`, scriptPath })).startsWith('nodePath須為非空路徑'))
            let okRoot = path.join(root, '含 空格', '事件根')
            assert.ok(getEventHookConfig({ target: 'alpha', nodePath, scriptPath, eventRoot: okRoot }).command.includes(`--event-root "${fwd(okRoot)}"`))
        })

        it('owner先轉為絕對路徑再檢查: 相對路徑所併入之目前工作目錄含不可用之字元者拒絕, 不產出命令; 絕對路徑不受目前工作目錄影響', () => {
            let root = path.parse(process.cwd()).root
            let orig = process.cwd
            try {
                for (let ch of ['$1', '`', '%x%']) {
                    process.cwd = () => path.join(root, `work${ch}dir`)
                    for (let owner of ['.', 'proj', './proj']) {
                        assert.strictEqual(errMsg(() => getEventHookConfig({ target: 'alpha', nodePath, scriptPath, owner })), 'owner須為非空路徑, 且不得含雙引號、反引號、$、%與控制字元(hook命令以雙引號包住路徑)', `${ch} ${owner}`)
                    }
                    let abs = path.join(root, 'proj dir')
                    assert.ok(getEventHookConfig({ target: 'alpha', nodePath, scriptPath, owner: abs }).command.endsWith(` --owner "${fwd(abs)}"`))
                }
                process.cwd = () => path.join(root, 'work dir')
                assert.ok(getEventHookConfig({ target: 'alpha', nodePath, scriptPath, owner: 'proj' }).command.endsWith(` --owner "${fwd(path.join(root, 'work dir', 'proj'))}"`))
            }
            finally {
                process.cwd = orig
            }
            for (let bad of ['', 5, null, 'a\0b', 'a"b']) {
                assert.strictEqual(errCode(() => getEventHookConfig({ target: 'alpha', nodePath, scriptPath, owner: bad })), 'EVENT_INVALID', String(bad))
            }
        })

        it('極小之remindMin以十進位小數寫入命令, 不寫成科學記號', () => {
            for (let [v, s] of [[1e-7, '0.0000001'], ['1e-7', '0.0000001'], [2.5e-10, '0.00000000025'], [0.000001, '0.000001'], [0.5, '0.5']]) {
                let { command } = getEventHookConfig({ target: 'alpha', nodePath, scriptPath, remindMin: v })
                assert.ok(command.endsWith(` --remind-min ${s}`), command)
            }
        })

        it('對象名須合法, 且不可為_all(_all只供發布)或Windows保留名', () => {
            for (let bad of ['', '_all', 'a/b', 'a b', 'x'.repeat(65), undefined, 5, 'nul', 'COM1']) {
                assert.strictEqual(errCode(() => getEventHookConfig({ target: bad })), 'EVENT_INVALID', String(bad))
            }
            assert.strictEqual(getEventHookConfig({ target: 'x'.repeat(64), nodePath, scriptPath }).command.includes(`--target ${'x'.repeat(64)} `), true)
        })
    })
})
