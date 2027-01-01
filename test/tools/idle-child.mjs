import './testHome.mjs'
import fs from 'fs'
import path from 'path'


//測試用子行程(unit-claudeIdle使用): 於事件閘門放行後執行一個動作, 印出結果, 其後持續存活直到結束旗標出現(借到者不呼叫close, 供測試「持有者結束後登記失效」)
//環境變數: WMA_ROOT為暫存根(配置同claudeFixture), WMA_GATE為閘門旗標檔(出現即放行), WMA_EXIT為結束旗標檔(出現即結束), WMA_ACT為動作: 'open'(借用, 上限1)或'switch'(切換至b)
//額度以替身回答, 不連網; 測試行程須先載入testHome.mjs(受測模組以動態匯入)

let root = process.env.WMA_ROOT
let { default: WManageAi } = await import('../../src/WManageAi.mjs')
let sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

//until, 等旗標檔出現; 防懸置上限60秒
let until = async (fp, ms) => {
    for (let t0 = Date.now(); !fs.existsSync(fp) && Date.now() - t0 < 60000;) {
        await sleep(ms)
    }
}

let used = { a: 50, b: 96 }
let opt = {
    configDir: path.join(root, 'cfg'),
    globalConfigPath: path.join(root, 'claude.json'),
    slotsRoot: path.join(root, 'slots'),
    switchLog: false,
    funGetQuota: async (email) => ({ ok: true, email, windows: [{ usedPercent: used[email[0]], resetAt: '', scope: '' }] }),
}

console.log('READY')
await until(process.env.WMA_GATE, 1)
let r = null
try {
    r = process.env.WMA_ACT === 'open' ? await WManageAi.openClaudeIdle({ ...opt, maxRuns: 1 }) : await WManageAi.switchClaude('b@x.com', opt)
    console.log(`RESULT ${JSON.stringify(process.env.WMA_ACT === 'open' ? { ok: r.ok, reason: r.reason ?? '', dir: r.env?.CLAUDE_CONFIG_DIR ?? '' } : { ok: !r.already })}`)
}
catch (err) {
    console.log(`RESULT ${JSON.stringify({ ok: false, reason: err.code ?? err.message })}`)
}
await until(process.env.WMA_EXIT, 20)
