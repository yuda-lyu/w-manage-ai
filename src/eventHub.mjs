import fs from 'fs'
import path from 'path'
import { spawn } from 'child_process'
import { fileURLToPath } from 'url'
import WPubsubServer from 'w-pubsub/src/WPubsubServer.mjs'
import WPubsubClient from 'w-pubsub/src/WPubsubClient.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import {
    HOST, TOPIC_PREFIX, TOPIC_TIMER, HUB_CLIENT_ID, EventError, getEventPaths, getEventPort, ensureEventToken, readEventToken, isEventShape, writeFileAtomic, readJson
} from './eventCommon.mjs'
import { sleepMs, withTimeout, clearBounded, probeHub } from './eventClient.mjs'


//本機事件中樞: 只綁127.0.0.1之MQTT broker(w-pubsub, LevelDB持久化, 以隨機token驗證)與排程事件之計時服務


//TICK_MAX_MS, 計時服務單次等待之上限(到期時間再遠亦每隔此時間重新核對, 以免休眠後漂移)
let TICK_MAX_MS = 30000


/**
 * 啟動事件中樞(同一事件根目錄與埠只容一個: 埠被占用或資料庫被他方鎖住者拋錯)
 *
 * 中樞綁127.0.0.1, 資料庫於<事件根>/db, 憑證於<事件根>/token(首次啟動時隨機產生); 內含計時服務:
 * 發布端送至控制主題之排程事件存入<事件根>/timers.json, 到期時以QoS 1發布(收到PUBACK才自檔內移除), 中樞重啟後重新載入, 已到期者立即發布
 *
 * @param {Object} [opt={}] 輸入設定物件
 * @param {Number} [opt.port=8717] 輸入監聽埠
 * @param {String} [opt.eventRoot] 輸入事件根目錄(預設~/.w-manage-ai/event)
 * @param {Function} [opt.log] 輸入記錄函數(line) => void
 * @param {Function} [opt.now] 輸入取現在毫秒時間之函數
 * @param {Number} [opt.publishTimeoutMs=10000] 輸入到期事件發布之逾時毫秒數
 * @returns {Promise} 回傳Promise, resolve為{ port, paths, token, stop(), timerCount() }, reject為EventError
 */
async function startEventHub(opt = {}) {
    let rd = getOptReader('w-manage-ai startEventHub', opt)
    let log = rd.strict('log', () => {}, isfun, 'a function')
    let now = rd.strict('now', Date.now, isfun, 'a function')
    let publishTimeoutMs = rd.int('publishTimeoutMs', 10000, { use: 'timer', min: 1 }, 'a positive integer of milliseconds')
    let port = getEventPort(opt)
    let paths = getEventPaths(opt)

    fs.mkdirSync(paths.root, { recursive: true })
    let token = ensureEventToken(paths)

    //server
    let server = new WPubsubServer({ port, host: HOST, storage: paths.dbDir, tokens: [token] })
    server.on('server-error', (err) => log(`server-error: ${err && err.code ? err.code : 'unknown'}`))
    server.on('broker-error', (err) => log(`broker-error: ${err && err.code ? err.code : 'unknown'}`))
    let startErr = null
    await new Promise((resolve) => {
        let fin = (err) => {
            if (startErr === null && err) {
                startErr = err
            }
            resolve()
        }
        server.on('server-listen', () => fin(null))
        server.on('server-error', fin)
        server.on('broker-error', fin)
    })
    if (startErr !== null) {
        await clearBounded(server, 5000)
        let inUse = startErr.code === 'EADDRINUSE'
        throw new EventError('HUB_START', inUse ? `埠${port}已被占用(中樞已在執行, 或為其他程式占用)` : `中樞無法啟動(code ${startErr.code ?? 'unknown'}; 資料庫可能已被另一個中樞鎖住)`)
    }

    //timers: { id: { dueAt, event } }
    let timers = new Map()
    let loaded = readJson(paths.timersFile, {})
    if (loaded !== null && typeof loaded === 'object' && !Array.isArray(loaded)) {
        for (let [id, o] of Object.entries(loaded)) {
            if (o !== null && typeof o === 'object' && Number.isFinite(o.dueAt) && isEventShape(o.event) && o.event.id === id) {
                timers.set(id, { dueAt: o.dueAt, event: o.event })
            }
        }
    }
    let saveTimers = () => {
        writeFileAtomic(paths.timersFile, JSON.stringify(Object.fromEntries(timers)))
    }

    let stopped = false
    let tTimer = null
    let firing = false

    //arm, 排定下一次核對(到期最近者, 至多TICK_MAX_MS後); fire失敗者1秒後重試
    let arm = (retryMs = 0) => {
        clearTimeout(tTimer)
        if (stopped || timers.size === 0) {
            return
        }
        let next = Math.min(...[...timers.values()].map((t) => t.dueAt))
        let delayMs = retryMs > 0 ? retryMs : Math.min(Math.max(0, next - now()), TICK_MAX_MS)
        tTimer = setTimeout(() => {
            fireDue().catch((err) => log(`timer-error: ${err && err.code ? err.code : 'unknown'}`))
        }, delayMs)
    }

    //client, 中樞內部用戶端: 訂閱控制主題收排程事件, 到期時發布事件
    let client = new WPubsubClient({
        url: `mqtt://${HOST}`,
        port,
        token,
        clientId: HUB_CLIENT_ID,
        timeReconnect: 500,
        handleMessage: ({ topic, message }) => {
            //不在此等待任何發布(同一連線依序處理, 於內等待發布會互鎖); 只存檔並排定計時
            if (topic !== TOPIC_TIMER) {
                return
            }
            let ok = message !== null && typeof message === 'object' && message.kind === 'timer' && Number.isFinite(message.dueAt) && isEventShape(message.event)
            if (!ok) {
                log('timer-drop: 無效之排程訊息')
                return
            }
            if (!timers.has(message.event.id)) {
                timers.set(message.event.id, { dueAt: message.dueAt, event: message.event })
                try {
                    saveTimers()
                }
                catch (err) {
                    timers.delete(message.event.id)
                    throw err //不確認, broker於重連後重送
                }
                log(`timer-add: ${message.event.id} -> ${message.event.target} due ${new Date(message.dueAt).toISOString()}`)
            }
            arm()
        },
    })
    client.on('error', (err) => log(`hub-client-error: ${err && err.code ? err.code : 'unknown'}`))

    //fireDue, 發布已到期之排程事件(依到期時間先後逐一發布; 發布失敗即停, 稍後重試)
    let fireDue = async () => {
        if (firing || stopped) {
            return
        }
        firing = true
        let failed = false
        try {
            let due = [...timers.entries()].filter(([, t]) => t.dueAt <= now()).sort((a, b) => a[1].dueAt - b[1].dueAt)
            for (let [id, t] of due) {
                if (stopped) {
                    return
                }
                let ev = { ...t.event, time: new Date(now()).toISOString() }
                try {
                    await withTimeout(client.publish(`${TOPIC_PREFIX}${ev.target}`, ev, 1), publishTimeoutMs, () => new Error('publish timeout'))
                }
                catch (err) {
                    log(`timer-fire-failed: ${id}`)
                    failed = true
                    break
                }
                timers.delete(id)
                try {
                    saveTimers()
                }
                catch (err) {
                    log(`timer-save-failed: ${id}`) //已發布而檔內仍留: 下次載入會再發一次, 接收端依id去重
                }
                log(`timer-fire: ${id} -> ${ev.target}`)
            }
        }
        finally {
            firing = false
            arm(failed ? 1000 : 0)
        }
    }

    try {
        await withTimeout(client.subscribe(TOPIC_TIMER, 1), 15000, () => new EventError('HUB_START', '中樞內部用戶端訂閱逾時'))
    }
    catch (err) {
        stopped = true
        await clearBounded(client)
        await clearBounded(server, 5000)
        throw err instanceof EventError ? err : new EventError('HUB_START', '中樞內部用戶端無法連線')
    }

    //載入後立即核對(已到期者立即發布)
    arm()

    try {
        fs.writeFileSync(paths.hubPid, String(process.pid))
    }
    catch (err) {
        log('hub-pid-write-failed')
    }
    log(`hub-start: 127.0.0.1:${port} root-ready timers ${timers.size}`)

    let doneResolve = null
    let done = new Promise((resolve) => {
        doneResolve = resolve
    })
    let stop = async () => {
        if (stopped) {
            await done
            return
        }
        stopped = true
        clearTimeout(tTimer)
        await clearBounded(client)
        await clearBounded(server, 8000)
        try {
            if (fs.readFileSync(paths.hubPid, 'utf8').trim() === String(process.pid)) {
                fs.rmSync(paths.hubPid, { force: true })
            }
        }
        catch (err) {
            //pid檔不存在或已被他方改寫時略過
        }
        log('hub-stop')
        doneResolve()
    }

    return { port, paths, token, stop, done, timerCount: () => timers.size }
}


/**
 * 確保中樞在執行: 已可連則不動作; 否則以隱藏視窗之獨立行程(detached)啟動中樞, 等到可連為止(逾時回報失敗)
 *
 * @param {Object} [opt={}] 輸入設定物件
 * @param {Number} [opt.port=8717] 輸入中樞埠
 * @param {String} [opt.eventRoot] 輸入事件根目錄
 * @param {Number} [opt.timeoutMs=20000] 輸入等待可連之逾時毫秒數
 * @param {String} [opt.hubScript] 輸入中樞命令列(eventHub.mjs)路徑, 預設為本套件根目錄之eventHub.mjs
 * @returns {Promise} 回傳Promise, resolve為{ state: 'running'|'started', port, pid }(running為本來即可連, pid為0), reject為EventError
 */
async function ensureEventHub(opt = {}) {
    let rd = getOptReader('w-manage-ai ensureEventHub', opt)
    let timeoutMs = rd.int('timeoutMs', 20000, { use: 'timer', min: 1 }, 'a positive integer of milliseconds')
    let hubScript = rd.strict('hubScript', fileURLToPath(new URL('../eventHub.mjs', import.meta.url)), (v) => typeof v === 'string' && v !== '', 'a non-empty string')
    let port = getEventPort(opt)
    let paths = getEventPaths(opt)

    if (await probeHub({ port, token: readEventToken(paths), timeoutMs: 2000 })) {
        return { state: 'running', port, pid: 0 }
    }

    let child = null
    try {
        child = spawn(process.execPath, [hubScript, '--port', String(port), '--event-root', paths.root], { detached: true, stdio: 'ignore', windowsHide: true })
    }
    catch (err) {
        throw new EventError('HUB_START', `無法啟動中樞(code ${err.code ?? 'unknown'})`)
    }
    let exited = false
    let spawnErr = null
    child.on('exit', () => {
        exited = true
    })
    child.on('error', (err) => {
        spawnErr = err
    })
    child.unref()

    let deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
        await sleepMs(250)
        if (spawnErr !== null) {
            throw new EventError('HUB_START', `無法啟動中樞(code ${spawnErr.code ?? 'unknown'})`)
        }
        if (await probeHub({ port, token: readEventToken(paths), timeoutMs: 1000 })) {
            return { state: 'started', port, pid: child.pid }
        }
        if (exited) {
            //啟動之行程已結束: 可能是另一個中樞搶先啟動(埠被占), 最後再探測一次
            await sleepMs(300)
            if (await probeHub({ port, token: readEventToken(paths), timeoutMs: 2000 })) {
                return { state: 'running', port, pid: 0 }
            }
            throw new EventError('HUB_START', `中樞啟動後立即結束, 詳見${path.basename(paths.hubLog)}(位於事件根目錄)`)
        }
    }
    throw new EventError('HUB_START', `等候逾${Math.round(timeoutMs / 1000)}秒中樞仍不可連, 詳見${path.basename(paths.hubLog)}(位於事件根目錄)`)
}


export { startEventHub, ensureEventHub }
