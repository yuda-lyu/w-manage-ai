import fs from 'fs'
import path from 'path'
import { spawn } from 'child_process'
import { fileURLToPath } from 'url'
import WPubsubServer from 'w-pubsub/src/WPubsubServer.mjs'
import WPubsubClient from 'w-pubsub/src/WPubsubClient.mjs'
import delay from 'wsemi/src/delay.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import isPidAlive from 'wsemi/src/isPidAlive.mjs'
import {
    HOST, TOPIC_PREFIX, TOPIC_TIMER, HUB_CLIENT_ID, EventError, getEventPaths, getEventPort, prepareEventToken, readEventToken, isTarget, isDateMs, isEventShape, cleanTemps
} from './eventCommon.mjs'
import { writeInbox } from './eventInbox.mjs'
import { openTimers, listKeptTimers } from './eventTimers.mjs'
import { withTimeout, clearBounded, probeHub } from './eventClient.mjs'


//本機事件中樞: 只綁127.0.0.1之MQTT broker(w-pubsub, LevelDB持久化, 以隨機token驗證)與排程事件之計時服務;
//另代收事件: 發至單一對象之事件寫入該對象之收件匣(接收端尚未訂閱過時亦留得住, 首次訂閱時收到; 是否交付仍依對象擁有者, 見eventOwner)


//TICK_MAX_MS, 計時服務單次等待之上限(到期時間再遠亦每隔此時間重新核對, 以免休眠後漂移)
let TICK_MAX_MS = 30000

//HOLD_MAX_TRIES, 代收寫入收件匣失敗時之嘗試次數上限(不確認, 由broker重送); 用盡即放棄該則之代收(記錄後確認), 不讓單一對象之收件匣故障擋住其他事件與排程
let HOLD_MAX_TRIES = 5

//READY_WAIT_MS, --ensure發現中樞可連而尚未就緒(hub.pid未寫下)時之最長等候
let READY_WAIT_MS = 5000


/**
 * 啟動事件中樞(同一事件根目錄與埠只容一個: 埠被占用或資料庫被他方鎖住者拋錯)
 *
 * 中樞綁127.0.0.1, 資料庫於<事件根>/db, 憑證於<事件根>/token(沒有或內容不合格者隨機產生, 於本中樞已綁埠且持有資料庫後才寫檔: 因他方中樞執行中而啟動失敗者不動憑證檔); 內含計時服務:
 * 發布端送至控制主題之排程事件存入<事件根>/timers.json, 到期時以QoS 1發布(收到PUBACK才自檔內移除), 中樞重啟後重新載入, 已到期者立即發布
 *
 * 排程檔毀損者改名保留(<事件根>/timers.json.corrupt-<時刻>)後以空排程啟動; 讀不到(占用、權限, 3秒內有限重試)或無法改名保留者不啟動;
 * 個別條目不合格者略過該筆, 下一次存檔前先複製保留(timers.json.invalid-<時刻>); 皆記於log(見eventTimers)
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
    let { token, save: saveToken } = prepareEventToken(paths)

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

    //timers, 於監聽成功(已為此根目錄之唯一中樞)後才載入, 載入不得者關閉伺服器並拋錯
    let book = null
    try {
        book = await openTimers(paths, { log, now })
    }
    catch (err) {
        await clearBounded(server, 5000)
        throw err
    }
    let { timers, save: saveTimers } = book
    cleanTemps(paths)

    let stopped = false
    let tTimer = null
    let firing = false

    //arm, 排定下一次核對(到期最近者, 至多TICK_MAX_MS後); fire失敗者1秒後重試
    let arm = (retryMs = 0) => {
        clearTimeout(tTimer)
        if (stopped || timers.size === 0) {
            return
        }
        let next = Infinity
        for (let { dueAt } of timers.values()) { //逐筆比較, 不展開成引數(筆數逾引數上限即拋錯, 其後全部排程皆不發布)
            next = Math.min(next, dueAt)
        }
        let delayMs = retryMs > 0 ? retryMs : Math.min(Math.max(0, next - now()), TICK_MAX_MS)
        tTimer = setTimeout(() => {
            fireDue().catch((err) => log(`timer-error: ${err && err.code ? err.code : 'unknown'}`))
        }, delayMs)
    }

    //hold, 代收: 發至單一對象之事件寫入其收件匣(_all廣播不代收); 寫入失敗者拋錯使broker重送, 至多HOLD_MAX_TRIES次
    let holdFails = new Map()
    let hold = (topic, message) => {
        let target = topic.slice(TOPIC_PREFIX.length)
        if (!isTarget(target) || !isEventShape(message) || message.target !== target) {
            return
        }
        let key = `${target}/${message.id}` //不同對象可用同一事件id, 失敗次數分別計
        try {
            if (writeInbox(paths, target, message) === 'new') {
                log(`hold: ${message.id} -> ${target}`)
            }
            holdFails.delete(key)
        }
        catch (err) {
            let n = (holdFails.get(key) ?? 0) + 1
            let code = err && err.code ? err.code : 'unknown'
            if (n < HOLD_MAX_TRIES) {
                holdFails.set(key, n)
                log(`hold-retry: ${message.id} -> ${target} (${code})`)
                throw err
            }
            holdFails.delete(key)
            log(`hold-failed: ${message.id} -> ${target} (${code})`)
        }
    }

    //client, 中樞內部用戶端: 訂閱控制主題收排程事件(到期時發布事件)與各對象之事件主題(代收)
    let client = new WPubsubClient({
        url: `mqtt://${HOST}`,
        port,
        token,
        clientId: HUB_CLIENT_ID,
        timeReconnect: 500,
        handleMessage: ({ topic, message }) => {
            //不在此等待任何發布(同一連線依序處理, 於內等待發布會互鎖); 只存檔並排定計時
            if (topic.startsWith(TOPIC_PREFIX)) {
                hold(topic, message)
                return
            }
            if (topic !== TOPIC_TIMER) {
                return
            }
            let ok = message !== null && typeof message === 'object' && message.kind === 'timer' && isDateMs(message.dueAt) && isEventShape(message.event)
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
        await withTimeout(client.subscribe([TOPIC_TIMER, `${TOPIC_PREFIX}+`], 1), 15000, () => new EventError('HUB_START', '中樞內部用戶端訂閱逾時'))
        saveToken() //至此才確定為此事件根目錄之唯一中樞(已綁埠, 且資料庫可用)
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
 * 確保中樞在執行: 已可連則不動作; 否則以隱藏視窗之獨立行程(detached)啟動中樞, 等到可連且該行程已寫下hub.pid(內部訂閱完成, 代收已生效)為止(逾時回報失敗)
 *
 * @param {Object} [opt={}] 輸入設定物件
 * @param {Number} [opt.port=8717] 輸入中樞埠
 * @param {String} [opt.eventRoot] 輸入事件根目錄
 * @param {Number} [opt.timeoutMs=20000] 輸入等待可連之逾時毫秒數
 * @param {String} [opt.hubScript] 輸入中樞命令列(eventHub.mjs)路徑, 預設為本套件根目錄之eventHub.mjs
 * @returns {Promise} 回傳Promise, resolve為{ state: 'running'|'started', port, pid }(running為本來即可連, pid為0); 事件根目錄內有已保留之毀損排程檔者另帶keptTimers為其檔名陣列(無者無此鍵); reject為EventError
 */
async function ensureEventHub(opt = {}) {
    let rd = getOptReader('w-manage-ai ensureEventHub', opt)
    let timeoutMs = rd.int('timeoutMs', 20000, { use: 'timer', min: 1 }, 'a positive integer of milliseconds')
    let hubScript = path.resolve(rd.strictPath('hubScript', fileURLToPath(new URL('../eventHub.mjs', import.meta.url)))) //探測之後才起子行程, 其間切換工作目錄者不變
    let port = getEventPort(opt)
    let paths = getEventPaths(opt)

    //toResult, 回報中樞狀態; 有已保留之毀損排程檔者一併列出
    let toResult = (state, pid) => {
        let kept = listKeptTimers(paths)
        return { state, port, pid, ...(kept.length > 0 ? { keptTimers: kept } : {}) }
    }
    //hubAlive, hub.pid所記之行程存活(中樞完成內部訂閱後才寫下, 即代收已生效)
    let hubAlive = () => {
        try {
            return isPidAlive(fs.readFileSync(paths.hubPid, 'utf8').trim())
        }
        catch (err) {
            return false
        }
    }
    //alreadyRunning, 中樞可連但可能剛由他行程啟動而尚未就緒: 至多等READY_WAIT_MS(逾時照常回報, 例如pid檔寫不下者)
    let alreadyRunning = async () => {
        let end = Date.now() + Math.min(timeoutMs, READY_WAIT_MS)
        while (!hubAlive() && Date.now() < end) {
            await delay(100)
        }
        //該行程可能於可連之後才放棄啟動(如排程檔讀不到): 未就緒者再探測一次
        if (!hubAlive() && !(await probeHub({ port, token: readEventToken(paths), timeoutMs: 2000 }))) {
            throw new EventError('HUB_START', `中樞於啟動中結束, 詳見${path.basename(paths.hubLog)}(位於事件根目錄)`)
        }
        return toResult('running', 0)
    }

    if (await probeHub({ port, token: readEventToken(paths), timeoutMs: 2000 })) {
        return alreadyRunning()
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

    //hubReady, 本行程啟動之中樞已寫下hub.pid
    let hubReady = () => {
        try {
            return fs.readFileSync(paths.hubPid, 'utf8').trim() === String(child.pid)
        }
        catch (err) {
            return false
        }
    }

    let deadline = Date.now() + timeoutMs
    let reachable = false
    while (Date.now() < deadline) {
        await delay(250)
        if (spawnErr !== null) {
            throw new EventError('HUB_START', `無法啟動中樞(code ${spawnErr.code ?? 'unknown'})`)
        }
        reachable = await probeHub({ port, token: readEventToken(paths), timeoutMs: 1000 })
        if (reachable && hubReady()) {
            return toResult('started', child.pid)
        }
        if (exited) {
            //啟動之行程已結束: 可能是另一個中樞搶先啟動(埠被占), 最後再探測一次; 中樞就緒後才寫憑證, 故尚無憑證者至多等READY_WAIT_MS
            let end = Math.min(deadline, Date.now() + READY_WAIT_MS)
            do {
                await delay(300)
            }
            while (readEventToken(paths) === '' && Date.now() < end)
            if (await probeHub({ port, token: readEventToken(paths), timeoutMs: 2000 })) {
                return alreadyRunning()
            }
            throw new EventError('HUB_START', `中樞啟動後立即結束, 詳見${path.basename(paths.hubLog)}(位於事件根目錄)`)
        }
    }
    if (reachable) {
        return toResult('started', child.pid) //可連而hub.pid寫不下者(記錄於hub.log)
    }
    throw new EventError('HUB_START', `等候逾${Math.round(timeoutMs / 1000)}秒中樞仍不可連, 詳見${path.basename(paths.hubLog)}(位於事件根目錄)`)
}


export { startEventHub, ensureEventHub }
