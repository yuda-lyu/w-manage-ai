import './testHome.mjs'
import path from 'path'


//測試用子行程(unit-latePath使用): 以甲夾為工作目錄啟動, 呼叫一個對外函數後立即切換到乙夾(同步之下一步), 等其結束後印出結果; 相對路徑須已於呼叫當時定案, 故只有甲夾內之同名項目被用到
//環境變數: WMA_ROOT為暫存根(其餘路徑同claudeFixture), WMA_B為乙夾, WMA_CASE為案名, WMA_PORT為空閒埠

let root = process.env.WMA_ROOT
let { default: WManageAi } = await import('../../src/WManageAi.mjs')
let { ensureEventHub } = await import('../../src/eventHub.mjs')
let { getEventHookConfig } = await import('../../src/eventHook.mjs')
let { startKeep } = await import('../../src/claudeKeep.mjs')
let { runRotateCli } = await import('../../src/cliRotate.mjs')

let SESSION = '11111111-2222-4333-8444-555555555555'
let exe = path.join('bin', process.platform === 'win32' ? 'claude.cmd' : 'claude')
let abs = { configDir: path.join(root, 'cfg'), globalConfigPath: path.join(root, 'claude.json'), slotsRoot: path.join(root, 'slots') }
let rel = { configDir: 'cfg', globalConfigPath: 'claude.json', slotsRoot: 'slots', switchLog: false }
let used = { a: 50, b: 60, c: 40 }
let funGetQuota = async (email) => ({ ok: true, email, windows: [{ usedPercent: used[email[0]], resetAt: '', scope: '' }] })

let cases = {
    'switch': () => WManageAi.switchClaude('b@x.com', { ...abs, switchLog: 'sw.log', claudeExe: exe, funGetQuota }),
    'list': () => WManageAi.listClaude({ ...abs, switchLog: 'sw.log' }),
    'switch-roots': () => WManageAi.switchClaude('b@x.com', { ...rel, funGetQuota }),
    'keep': () => WManageAi.keepClaude({ ...abs, switchLog: false, claudeExe: exe, funGetQuota }),
    'start-keep': () => {
        let done = null
        let t = new Promise((resolve) => {
            done = resolve
        })
        let k = startKeep({ ...abs, switchLog: false, claudeExe: exe, funGetQuota, onResult: () => done() })
        return t.then(() => k.stop())
    },
    'login': () => WManageAi.loginClaude({ ...abs, claudeExe: path.relative(process.cwd(), process.execPath) }), //登入直接起子行程, 不認得cmd檔, 故以node代之
    'idle': async () => {
        let t = WManageAi.openClaudeIdle({ ...rel, funGetQuota })
        process.chdir(process.env.WMA_B)
        let r = await t
        let to = { email: r.email, dir: r.env.CLAUDE_CONFIG_DIR, settings: r.args[1] }
        return { ...to, ...await r.close({ sessionId: SESSION }) }
    },
    'restore': () => WManageAi.restoreClaudeSession(SESSION, rel),
    'rotate-log': () => runRotateCli(['--log', 'run.log'], { opt: { ...abs, switchLog: false, funGetQuota }, out: () => {}, err: () => {} }),
    'hub': () => ensureEventHub({ port: Number(process.env.WMA_PORT), eventRoot: path.join(root, 'event'), hubScript: 'hub.mjs', timeoutMs: 20000 }),
    'hook': async () => getEventHookConfig({ target: 't', eventRoot: 'ev' }).command,
}

let t = cases[process.env.WMA_CASE]()
process.chdir(process.env.WMA_B)
let r = null
try {
    r = { value: await t }
}
catch (err) {
    r = { error: err.code ?? err.message }
}
console.log(`RESULT ${JSON.stringify(r)}`)
