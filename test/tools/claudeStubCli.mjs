import fs from 'fs'
import path from 'path'
import { spawn } from 'child_process'


//claude執行檔之替身(由claudeStub.mjs所建之啟動檔載入, 於獨立行程執行): 只讀寫CLAUDE_CONFIG_DIR所指之假槽位, 不連網
//行為依<stubDir>/plan.json: { <槽位名>: { mode, code, expiresIn, extras } }, 沒有者用default; 每次呼叫記一行於<stubDir>/calls.jsonl
//refresh token只能用一次: 用過者(記於<stubDir>/used, 由mode為'spent'者寫入)再用即被拒而清空憑證, 同真實之權杖端點

let stubDir = globalThis.claudeStubDir
let dir = process.env.CLAUDE_CONFIG_DIR ?? ''
let plans = JSON.parse(fs.readFileSync(path.join(stubDir, 'plan.json'), 'utf8'))
let plan = { mode: 'renew', code: 0, expiresIn: 28800000, extras: true, ...plans.default, ...plans[path.basename(dir)] }

//防懸置: 不論何種行為, 至多存活30秒
let maxMs = 30000
let sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let until = async (name) => {
    for (let t0 = Date.now(); !fs.existsSync(path.join(stubDir, name)) && Date.now() - t0 < maxMs;) {
        await sleep(10)
    }
}

let fpCred = path.join(dir, '.credentials.json')
let fpConf = path.join(dir, '.claude.json')
let credText0 = fs.readFileSync(fpCred, 'utf8')
let n = fs.existsSync(path.join(stubDir, 'calls.jsonl')) ? fs.readFileSync(path.join(stubDir, 'calls.jsonl'), 'utf8').split('\n').length : 1
fs.appendFileSync(path.join(stubDir, 'calls.jsonl'), `${JSON.stringify({
    slot: path.basename(dir),
    args: process.argv.slice(2),
    cwd: process.cwd(),
    cwdItems: fs.readdirSync(process.cwd()),
    env: Object.keys(process.env).filter((k) => /claude|anthropic/i.test(k)),
    configDir: dir,
    pid: process.pid,
    slotItems: fs.readdirSync(dir).sort(),
})}\n`)
console.log(`STUB-STDOUT-SENTINEL ${credText0}`)

let token0 = JSON.parse(credText0).claudeAiOauth?.refreshToken ?? ''
let fpUsed = path.join(stubDir, 'used')
if (fs.existsSync(fpUsed) && fs.readFileSync(fpUsed, 'utf8').split('\n').includes(token0)) {
    plan.mode = 'clear'
}

//renewed, 換新後之憑證原文: 權杖與期限更換, 登入期限等其餘不變
let renewed = (o = {}) => {
    let c = JSON.parse(credText0)
    c.claudeAiOauth = { ...c.claudeAiOauth, accessToken: `${c.claudeAiOauth.accessToken}+${n}`, refreshToken: `${c.claudeAiOauth.refreshToken}+${n}`, expiresAt: Date.now() + plan.expiresIn, ...o }
    return JSON.stringify(c)
}

//litter, Claude Code自建之檔案與資料夾, 及加寫之設定鍵
let litter = (o = {}) => {
    if (!plan.extras) {
        return
    }
    fs.mkdirSync(path.join(dir, 'backups', 'deep'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'backups', 'deep', 'x.json'), '{}')
    fs.writeFileSync(path.join(dir, 'stats-cache.json'), '{}')
    let conf = JSON.parse(fs.readFileSync(fpConf, 'utf8'))
    fs.writeFileSync(fpConf, JSON.stringify({ ...conf, projects: {}, numStartups: 1, ...o }))
}

if (plan.mode === 'late') {
    //中間層先結束, 其後代晚寫憑證: 根行程 -> 中間層 -> 後代
    let grand = `let fs = require('fs'); setTimeout(() => { fs.writeFileSync(process.argv[1], process.argv[2]); }, 1500); setTimeout(() => process.exit(), 1700)`
    let middle = `require('child_process').spawn(process.execPath, ['-e', process.argv[1], process.argv[2], process.argv[3]], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); setTimeout(() => process.exit(), 700)`
    let cp = spawn(process.execPath, ['-e', middle, grand, fpCred, renewed()], { stdio: 'ignore', windowsHide: true })
    await new Promise((resolve) => cp.on('exit', resolve))
}
else if (plan.mode === 'hang') {
    fs.writeFileSync(path.join(stubDir, 'hanging'), String(process.pid))
    await sleep(maxMs)
}
else if (plan.mode === 'orphan') {
    //根行程正常結束而留下不結束之後代
    let cp = spawn(process.execPath, ['-e', `setTimeout(() => {}, ${maxMs})`], { detached: true, stdio: 'ignore', windowsHide: true })
    fs.writeFileSync(path.join(stubDir, 'orphan.pid'), String(cp.pid))
    cp.unref()
    fs.writeFileSync(fpCred, renewed())
    await sleep(1500)
}
else if (plan.mode === 'written') {
    //已寫妥新憑證, 其自建之檔與設定寫到一半而未結束
    fs.writeFileSync(fpCred, renewed())
    litter()
    fs.writeFileSync(fpConf, fs.readFileSync(fpConf, 'utf8').slice(0, 20))
    fs.writeFileSync(path.join(stubDir, 'started'), '')
    await until('gate')
}
else if (plan.mode !== 'same') {
    if (plan.mode === 'spent') {
        fs.appendFileSync(fpUsed, `${token0}\n`) //權杖端點已核發新者(舊者自此作廢), 尚未寫檔
    }
    if (['gate', 'gate-same', 'spent'].includes(plan.mode)) {
        fs.writeFileSync(path.join(stubDir, 'started'), '')
        await until('gate')
    }
    let texts = {
        'gate-same': credText0,
        'clear': '{}',
        'clear-all': JSON.stringify({ claudeAiOauth: null }),
        'junk': '{"claudeAiOauth":',
        'array': '[]',
        'other': renewed({ accountUuid: 'uuid-z' }),
        'other-profile': renewed(),
    }
    if (plan.mode === 'remove') {
        fs.rmSync(fpCred)
    }
    else {
        fs.writeFileSync(fpCred, texts[plan.mode] ?? renewed())
    }
    litter({
        'clear-all': { oauthAccount: undefined },
        'other-profile': { oauthAccount: { emailAddress: 'z@x.com', accountUuid: 'uuid-z' } },
    }[plan.mode])
}
process.exit(plan.code)
