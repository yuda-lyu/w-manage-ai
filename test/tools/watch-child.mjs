import fs from 'fs'
import path from 'path'
import { getClaudePaths } from '../../src/claudePaths.mjs'
import { registerWatch } from '../../src/claudeWatch.mjs'


//測試用子行程(unit-watchClaude使用): 於事件閘門放行後同步登錄為監看者, 印出結果, 其後持續存活直到結束旗標出現, 使兩個同時起跑者之勝者於敗者判定時仍存活
//環境變數: WMA_ROOT為暫存根, WMA_GATE為閘門旗標檔(出現即放行), WMA_EXIT為結束旗標檔(出現即結束)

let root = process.env.WMA_ROOT
let gate = process.env.WMA_GATE
let exitFlag = process.env.WMA_EXIT
let wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

let p = getClaudePaths({ configDir: path.join(root, 'cfg'), globalConfigPath: path.join(root, 'claude.json'), slotsRoot: path.join(root, 'slots') })

console.log('READY')

//防懸置上限30秒
let t0 = Date.now()
while (!fs.existsSync(gate) && Date.now() - t0 < 30000) {
    wait(1)
}

try {
    let id = registerWatch(p, { mode: 'forever', threshold: 99.5, intervalMs: 60000, log: '' })
    console.log(`OK ${id.pid}`)
}
catch (err) {
    console.log(`FAIL ${err.message}`)
}

let t1 = Date.now()
while (!fs.existsSync(exitFlag) && Date.now() - t1 < 30000) {
    wait(20)
}
