import path from 'path'
import { EVENT_EXIT, EventError, getEventPaths, isTarget, isPathStr } from './eventCommon.mjs'
import { appendLog, fmtTime, toNum, toInt } from './cliCommon.mjs'
import { startEventHub, ensureEventHub } from './eventHub.mjs'
import { eventSend } from './eventSend.mjs'
import { waitEvent, streamEvent, ackEvent } from './eventWait.mjs'
import { runHook, getEventHookConfig } from './eventHook.mjs'


//事件通知之命令列(eventHub、eventSend、eventWait、eventStream、eventAck、eventHookConfig)之參數解析與執行; 各run*Cli皆可注入out、err、now、opt, 回傳離開碼


//parseEventFlags, 解析命令列: values為帶值之參數, flags為不帶值之參數, positional為true時收位置引數('--'之後一律為位置引數); 不認得、缺值、重複者拋錯
function parseEventFlags(args, { values = [], flags = [], positional = false }) {
    let o = {}
    let pos = []
    let rest = false
    for (let i = 0; i < args.length; i++) {
        let k = args[i]
        if (rest) {
            pos.push(k)
        }
        else if (k === '--') {
            rest = true
        }
        else if (flags.includes(k)) {
            if (k in o) {
                throw new Error(`參數重複: ${k}`)
            }
            o[k] = true
        }
        else if (values.includes(k)) {
            let v = args[i + 1]
            if (v === undefined || v.startsWith('--')) {
                throw new Error(`參數缺值: ${k}`)
            }
            if (k in o) {
                throw new Error(`參數重複: ${k}`)
            }
            o[k] = v
            i++
        }
        else if (positional && !k.startsWith('--')) {
            pos.push(k)
        }
        else {
            throw new Error(`不認得的參數: ${k}`)
        }
    }
    return { o, pos }
}


//readPortRoot, 自解析結果取共用之--port與--event-root, 組成函數用之opt片段
function readPortRoot(o, usePort = true) {
    let r = {}
    if (usePort && o['--port'] !== undefined) {
        let p = toInt(o['--port'])
        if (!(p >= 1 && p <= 65535)) {
            throw new Error('--port 須為1至65535之整數')
        }
        r.port = p
    }
    if (o['--event-root'] !== undefined) {
        if (!isPathStr(o['--event-root'])) {
            throw new Error('--event-root 須為非空之資料夾路徑(空字串會被解析為目前之工作目錄)')
        }
        r.eventRoot = path.resolve(o['--event-root'])
    }
    return r
}


//readTarget, 取--target(必給, 須為合法對象名且不可為_all)
function readTarget(o) {
    if (o['--target'] === undefined) {
        throw new Error('缺少 --target')
    }
    if (!isTarget(o['--target'])) {
        throw new Error('--target 須為英數、底線、連字號組成之1至64字元(不可為_all)')
    }
    return o['--target']
}


//readMinutes, 取分鐘數參數(十進位非負數, 可含小數); 未給用預設; positive為true時須大於0
function readMinutes(o, key, dflt, positive) {
    if (o[key] === undefined) {
        return dflt
    }
    let n = toNum(o[key])
    if (!Number.isFinite(n) || (positive && n <= 0) || n > 525600) {
        throw new Error(`${key} 須為${positive ? '大於0' : '不小於0'}且不超過525600之數字(分鐘)`)
    }
    return n
}


//printUsageError, 參數錯誤之輸出
function printUsageError(env, err, usage) {
    let printErr = env.err ?? ((s) => console.error(s))
    printErr(`${err.message}\n${usage}`)
    return EVENT_EXIT.usage
}


//lineOf, 事件輸出之一行JSON(接收端之輸出格式)
let lineOf = ({ ev, reminder }) => JSON.stringify({ id: ev.id, target: ev.target, type: ev.type, source: ev.source, time: ev.time, content: ev.content, meta: ev.meta ?? null, reminder })


//readStdin, 讀hook之stdin(至多1 MB、2秒; 終端機互動時不讀); 取不到回傳空字串
function readStdin() {
    return new Promise((resolve) => {
        if (process.stdin.isTTY) {
            resolve('')
            return
        }
        let chunks = []
        let size = 0
        let done = () => {
            clearTimeout(t)
            process.stdin.pause()
            resolve(Buffer.concat(chunks).toString('utf8'))
        }
        let t = setTimeout(done, 2000)
        process.stdin.on('data', (b) => {
            chunks.push(b)
            size += b.length
            if (size > 1048576) {
                done()
            }
        })
        process.stdin.on('end', done)
        process.stdin.on('error', done)
    })
}


//bindSignals, 將SIGINT與SIGTERM接為中止(handleSignals為true時); 回傳AbortSignal
function bindSignals(env) {
    let ac = new AbortController()
    if (env.handleSignals) {
        for (let sig of ['SIGINT', 'SIGTERM']) {
            process.once(sig, () => ac.abort())
        }
    }
    return ac.signal
}


let usageHub = '用法: node eventHub.mjs [--ensure [--timeout-sec N]] [--port N] [--event-root 資料夾]'

/**
 * 執行eventHub.mjs(可注入, 供測試); 無--ensure為前景執行中樞(收到停止訊號或onStart取得之handle.stop()後結束), --ensure為確保中樞在執行
 *
 * @param {Array} args 輸入命令列參數
 * @param {Object} [env={}] 輸入執行環境: opt為轉傳各函數之設定, out與err為輸出函數, now為取現在時間之函數, onStart為中樞啟動後以控制代碼呼叫之函數, handleSignals為是否接收SIGINT與SIGTERM並正常停止
 * @returns {Promise} 回傳Promise, resolve為離開碼: 0=成功(中樞已在執行、已啟動、前景結束), 1=失敗(埠被占用、逾時未可連等), 2=參數錯誤
 */
async function runHubCli(args, env = {}) {
    let out = env.out ?? ((s) => console.log(s))
    let printErr = env.err ?? ((s) => console.error(s))
    let cfg = null
    try {
        let { o } = parseEventFlags(args, { values: ['--port', '--event-root', '--timeout-sec'], flags: ['--ensure'] })
        if (o['--timeout-sec'] !== undefined && !o['--ensure']) {
            throw new Error('--timeout-sec 須配 --ensure')
        }
        let ts = o['--timeout-sec'] === undefined ? 20 : toInt(o['--timeout-sec'])
        if (!(ts >= 1 && ts <= 600)) {
            throw new Error('--timeout-sec 須為1至600之整數秒')
        }
        cfg = { ensure: o['--ensure'] === true, timeoutSec: ts, opt: readPortRoot(o) }
    }
    catch (err) {
        return printUsageError(env, err, usageHub)
    }
    let opt = { ...(env.opt ?? {}), ...cfg.opt }

    if (cfg.ensure) {
        try {
            let r = await ensureEventHub({ ...opt, timeoutMs: cfg.timeoutSec * 1000 })
            out(r.state === 'running' ? `中樞已在執行(127.0.0.1:${r.port})` : `已啟動中樞(127.0.0.1:${r.port}, pid ${r.pid})`)
            return EVENT_EXIT.ok
        }
        catch (err) {
            printErr(`執行失敗: ${err.message}`)
            return EVENT_EXIT.fail
        }
    }

    let paths = getEventPaths(opt)
    let now = env.now ?? Date.now
    let log = (line) => {
        let text = `${fmtTime(now())} ${line}`
        out(text)
        appendLog(paths.hubLog, text)
    }
    let handle = null
    try {
        handle = await startEventHub({ ...opt, log })
    }
    catch (err) {
        log(`中樞啟動失敗: ${err.message}`)
        return EVENT_EXIT.fail
    }
    if (env.onStart) {
        env.onStart(handle)
    }
    if (env.handleSignals) {
        for (let sig of ['SIGINT', 'SIGTERM']) {
            process.once(sig, () => {
                handle.stop()
            })
        }
    }
    await handle.done
    return EVENT_EXIT.ok
}


let usageSend = '用法: node eventSend.mjs --target <名稱|_all> --type <類型> [--source <來源>] [--at <ISO時間> | --after-min <分鐘>] [--timeout-sec N] [--port N] [--event-root 資料夾] [--] <內容>'

/**
 * 執行eventSend.mjs(可注入, 供測試): 發布一則事件, 收到中樞確認才回傳0
 *
 * @param {Array} args 輸入命令列參數
 * @param {Object} [env={}] 輸入執行環境: opt為轉傳eventSend之設定, out與err為輸出函數
 * @returns {Promise} 回傳Promise, resolve為離開碼: 0=已發布(或已交中樞排程), 1=中樞不可連或逾時未確認, 2=參數錯誤(含內容逾16 KiB)
 */
async function runSendCli(args, env = {}) {
    let out = env.out ?? ((s) => console.log(s))
    let printErr = env.err ?? ((s) => console.error(s))
    let cfg = null
    try {
        let { o, pos } = parseEventFlags(args, { values: ['--target', '--type', '--source', '--at', '--after-min', '--timeout-sec', '--port', '--event-root'], positional: true })
        if (o['--target'] === undefined || o['--type'] === undefined) {
            throw new Error('缺少 --target 或 --type')
        }
        if (pos.length === 0) {
            throw new Error('缺少事件內容')
        }
        if (o['--at'] !== undefined && o['--after-min'] !== undefined) {
            throw new Error('--at 與 --after-min 不可並用')
        }
        let timeoutSec = o['--timeout-sec'] === undefined ? 5 : toNum(o['--timeout-sec'])
        if (!(timeoutSec > 0 && timeoutSec <= 600)) {
            throw new Error('--timeout-sec 須為大於0且不超過600之數字')
        }
        cfg = {
            msg: {
                target: o['--target'],
                type: o['--type'],
                source: o['--source'] ?? '',
                content: pos.join(' '),
                ...(o['--at'] === undefined ? {} : { at: o['--at'] }),
                ...(o['--after-min'] === undefined ? {} : { afterMin: readMinutes(o, '--after-min', 0, true) }),
            },
            opt: { ...readPortRoot(o), timeoutMs: Math.round(timeoutSec * 1000) },
        }
    }
    catch (err) {
        return printUsageError(env, err, usageSend)
    }
    try {
        let r = await eventSend(cfg.msg, { ...(env.opt ?? {}), ...cfg.opt })
        out(r.timed ? `已排程: ${r.id}(${r.target}, ${r.type}, 到期 ${fmtTime(r.dueAt)})` : `已發布: ${r.id}(${r.target}, ${r.type})`)
        return EVENT_EXIT.ok
    }
    catch (err) {
        if (err instanceof EventError && err.code === 'EVENT_INVALID') {
            return printUsageError(env, err, usageSend)
        }
        printErr(`執行失敗: ${err.message}`)
        return EVENT_EXIT.fail
    }
}


let usageWait = '用法: node eventWait.mjs --target <名稱> [--timeout-min N] [--remind-min N] [--hook [--attended]] [--port N] [--event-root 資料夾]'

/**
 * 執行eventWait.mjs(可注入, 供測試): 單次等候事件
 *
 * 一般模式: 有待通知之事件即逐則以一行JSON印出並回傳0; 逾時回傳3; 對象已有接收端回傳4; 中樞不可連回傳1
 * --hook模式(Stop hook, asyncRewake): 非互動session不等候, 立即回傳0; 有事件時於stderr印摘要並回傳2(叫醒Claude), 逾時或已有接收端回傳0
 *
 * @param {Array} args 輸入命令列參數
 * @param {Object} [env={}] 輸入執行環境: opt為轉傳各函數之設定, out與err為輸出函數, env為hook行程之環境變數(預設process.env), stdinText為hook之stdin(未給則讀process.stdin), handleSignals為是否接收SIGINT與SIGTERM並正常停止
 * @returns {Promise} 回傳Promise, resolve為離開碼: 0=有事件(或hook之不叫醒), 1=其他失敗(含中樞不可連), 2=參數錯誤(hook模式為叫醒Claude), 3=逾時, 4=對象已有接收端
 */
async function runWaitCli(args, env = {}) {
    let out = env.out ?? ((s) => console.log(s))
    let printErr = env.err ?? ((s) => console.error(s))
    let cfg = null
    try {
        let { o } = parseEventFlags(args, { values: ['--target', '--timeout-min', '--remind-min', '--port', '--event-root'], flags: ['--hook', '--attended'] })
        if (o['--attended'] && !o['--hook']) {
            throw new Error('--attended 須配 --hook')
        }
        let hook = o['--hook'] === true
        cfg = {
            target: readTarget(o),
            hook,
            attended: o['--attended'] === true,
            timeoutMin: readMinutes(o, '--timeout-min', hook ? 55 : 30, true),
            remindMin: readMinutes(o, '--remind-min', 30, false),
            opt: readPortRoot(o),
        }
    }
    catch (err) {
        return printUsageError(env, err, usageWait)
    }
    let opt = { ...(env.opt ?? {}), ...cfg.opt }

    if (cfg.hook) {
        try {
            //hook之stdin為Claude Code傳入之事件JSON; 互動判定依環境變數(見README), stdin僅讀取並丟棄, 使寫入端不致卡住
            if (env.stdinText === undefined) {
                await readStdin()
            }
            let r = await runHook({ target: cfg.target, timeoutMin: cfg.timeoutMin, remindMin: cfg.remindMin, attended: cfg.attended }, env.env ?? process.env, opt)
            if (r.stderr !== '') {
                printErr(r.stderr)
            }
            return r.code
        }
        catch (err) {
            printErr(`[事件通知] 執行失敗: ${err.message}`)
            return EVENT_EXIT.fail
        }
    }

    try {
        let r = await waitEvent({ target: cfg.target, timeoutMin: cfg.timeoutMin, remindMin: cfg.remindMin, signal: bindSignals(env) }, opt)
        if (r.state === 'events') {
            for (let x of r.events) {
                out(lineOf(x))
            }
            if (r.hubDown) {
                printErr(`注意: ${r.message}`)
            }
            return EVENT_EXIT.ok
        }
        if (r.state === 'timeout') {
            printErr('等候逾時, 沒有待通知之事件')
            return EVENT_EXIT.timeout
        }
        if (r.state === 'busy') {
            printErr(`對象 ${cfg.target} 已有接收端在等候${r.holder && r.holder.pid ? `(pid ${r.holder.pid})` : ''}`)
            return EVENT_EXIT.busy
        }
        if (r.state === 'aborted') {
            printErr('已中止')
            return EVENT_EXIT.fail
        }
        printErr(`執行失敗: ${r.message}`)
        return EVENT_EXIT.fail
    }
    catch (err) {
        printErr(`執行失敗: ${err.message}`)
        return EVENT_EXIT.fail
    }
}


let usageStream = '用法: node eventStream.mjs --target <名稱> [--max-minutes N] [--remind-min N] [--port N] [--event-root 資料夾]'

/**
 * 執行eventStream.mjs(可注入, 供測試): 供Monitor使用之串流, 啟動時先印待通知之事件, 其後每有新事件(或到期之提醒)即印一行JSON; 滿--max-minutes(預設29)結束
 *
 * @param {Array} args 輸入命令列參數
 * @param {Object} [env={}] 輸入執行環境: opt為轉傳各函數之設定, out與err為輸出函數, handleSignals為是否接收SIGINT與SIGTERM並正常停止, signal為測試用之AbortSignal
 * @returns {Promise} 回傳Promise, resolve為離開碼: 0=正常結束(滿時或被中止), 1=失敗(含中樞不可連), 2=參數錯誤, 4=對象已有接收端
 */
async function runStreamCli(args, env = {}) {
    let out = env.out ?? ((s) => console.log(s))
    let printErr = env.err ?? ((s) => console.error(s))
    let cfg = null
    try {
        let { o } = parseEventFlags(args, { values: ['--target', '--max-minutes', '--remind-min', '--port', '--event-root'] })
        cfg = {
            target: readTarget(o),
            maxMinutes: readMinutes(o, '--max-minutes', 29, true),
            remindMin: readMinutes(o, '--remind-min', 30, false),
            opt: readPortRoot(o),
        }
    }
    catch (err) {
        return printUsageError(env, err, usageStream)
    }
    let opt = { ...(env.opt ?? {}), ...cfg.opt }
    try {
        let signal = env.signal ?? bindSignals(env)
        let r = await streamEvent({ target: cfg.target, maxMinutes: cfg.maxMinutes, remindMin: cfg.remindMin, signal, onEvents: (list) => list.forEach((x) => out(lineOf(x))) }, opt)
        if (r.state === 'busy') {
            printErr(`對象 ${cfg.target} 已有接收端在等候${r.holder && r.holder.pid ? `(pid ${r.holder.pid})` : ''}`)
            return EVENT_EXIT.busy
        }
        if (r.state === 'hub-down') {
            printErr(`執行失敗: ${r.message}`)
            return EVENT_EXIT.fail
        }
        return EVENT_EXIT.ok
    }
    catch (err) {
        printErr(`執行失敗: ${err.message}`)
        return EVENT_EXIT.fail
    }
}


let usageAck = '用法: node eventAck.mjs --target <名稱> [--event-root 資料夾] <事件id>...'

/**
 * 執行eventAck.mjs(可注入, 供測試): 確認事件已處理(移入_done/, 保留7天)
 *
 * @param {Array} args 輸入命令列參數
 * @param {Object} [env={}] 輸入執行環境: opt為轉傳之設定, out與err為輸出函數
 * @returns {Promise} 回傳Promise, resolve為離開碼: 0=全部已確認(含先前已確認者), 1=有查無之id, 2=參數錯誤
 */
async function runAckCli(args, env = {}) {
    let out = env.out ?? ((s) => console.log(s))
    let printErr = env.err ?? ((s) => console.error(s))
    let cfg = null
    try {
        let { o, pos } = parseEventFlags(args, { values: ['--target', '--event-root'], positional: true })
        if (pos.length === 0) {
            throw new Error('缺少事件id')
        }
        cfg = { target: readTarget(o), ids: pos, opt: readPortRoot(o, false) }
    }
    catch (err) {
        return printUsageError(env, err, usageAck)
    }
    try {
        let r = ackEvent(cfg.target, cfg.ids, { ...(env.opt ?? {}), ...cfg.opt })
        if (r.acked.length > 0) {
            out(`已確認: ${r.acked.join(' ')}`)
        }
        if (r.already.length > 0) {
            out(`先前已確認: ${r.already.join(' ')}`)
        }
        if (r.missing.length > 0) {
            printErr(`查無此事件: ${r.missing.join(' ')}`)
            return EVENT_EXIT.fail
        }
        return EVENT_EXIT.ok
    }
    catch (err) {
        if (err instanceof EventError && err.code === 'EVENT_INVALID') {
            return printUsageError(env, err, usageAck)
        }
        printErr(`執行失敗: ${err.message}`)
        return EVENT_EXIT.fail
    }
}


let usageHookConfig = '用法: node eventHookConfig.mjs --target <名稱> [--timeout-sec N] [--remind-min N] [--attended] [--port N] [--event-root 資料夾]'

/**
 * 執行eventHookConfig.mjs(可注入, 供測試): 印出Stop hook之設定片段(JSON, 輸出至out); 使用說明另輸出至err; 不寫任何設定檔
 *
 * @param {Array} args 輸入命令列參數
 * @param {Object} [env={}] 輸入執行環境: out與err為輸出函數, nodePath與scriptPath為測試用之覆寫
 * @returns {Promise} 回傳Promise, resolve為離開碼: 0=已印出, 2=參數錯誤
 */
async function runHookConfigCli(args, env = {}) {
    let out = env.out ?? ((s) => console.log(s))
    let printErr = env.err ?? ((s) => console.error(s))
    let cfg = null
    let r = null
    try {
        let { o } = parseEventFlags(args, { values: ['--target', '--timeout-sec', '--remind-min', '--port', '--event-root'], flags: ['--attended'] })
        let timeoutSec = o['--timeout-sec'] === undefined ? 3600 : toInt(o['--timeout-sec'])
        if (!(timeoutSec >= 120 && timeoutSec <= 86400)) {
            throw new Error('--timeout-sec 須為120至86400之整數秒')
        }
        cfg = { target: readTarget(o), timeoutSec, remindMin: readMinutes(o, '--remind-min', 30, false), attended: o['--attended'] === true, ...readPortRoot(o) }
        //設定片段之驗證(路徑含不支援之字元等)亦屬參數錯誤, 一併以用法錯誤回報
        r = getEventHookConfig({ ...cfg, ...(env.nodePath ? { nodePath: env.nodePath } : {}), ...(env.scriptPath ? { scriptPath: env.scriptPath } : {}) })
    }
    catch (err) {
        return printUsageError(env, err, usageHookConfig)
    }
    out(JSON.stringify(r.settings, null, 2))
    printErr([
        '以上為Stop hook之設定片段(本命令不寫任何設定檔): 將其hooks合併貼入您選定之Claude Code設定檔(如專案或使用者之settings.json),',
        '或另存為檔案(如 hook.json)後以 claude --settings hook.json 啟動. 只有互動session會等候事件(claude -p 不等候).',
        '使用前須先以 node eventHub.mjs --ensure 確保中樞在執行(其埠與事件根目錄須與本片段一致).',
    ].join('\n'))
    return EVENT_EXIT.ok
}


export { parseEventFlags, runHubCli, runSendCli, runWaitCli, runStreamCli, runAckCli, runHookConfigCli }
