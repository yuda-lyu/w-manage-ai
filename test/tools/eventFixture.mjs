import fs from 'fs'
import net from 'net'
import path from 'path'
import { spawn } from 'child_process'
import { fileURLToPath } from 'url'
import { startEventHub } from '../../src/eventHub.mjs'


//事件通知測試共用夾具: 假家目錄與事件根、自動選空閒埠之真實中樞、真實命令列子行程(家目錄指向假家目錄); 全程不碰真實之~/.w-manage-ai/event, 不用預設埠與8899

let baseDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '_tmp')
let rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

//防懸置上限用模組載入時保存之真實計時器
let realSetTimeout = setTimeout
let realClearTimeout = clearTimeout

let sleep = (ms) => new Promise((resolve) => realSetTimeout(resolve, ms))


//getFreePort, 向作業系統要一個空閒埠(listen(0)後立即關閉)
function getFreePort() {
    return new Promise((resolve, reject) => {
        let s = net.createServer()
        s.on('error', reject)
        s.listen(0, '127.0.0.1', () => {
            let p = s.address().port
            s.close(() => resolve(p))
        })
    })
}


//PORT_TRIES, 自動取埠之中樞啟動嘗試次數上限
let PORT_TRIES = 5

//isPortInUse, startEventHub因埠被占用而失敗(另一種啟動失敗為資料庫被鎖, 其訊息不含「已被占用」)
let isPortInUse = (err) => err?.code === 'HUB_START' && String(err.message).includes('已被占用')


//createEventFixture, 建暫存根: <root>/home為假家目錄, 事件根為<home>/.w-manage-ai/event(與USERPROFILE指向假家目錄之命令列子行程所解析者一致)
//pickPort僅供測試換用取埠方式
function createEventFixture(name, { pickPort = getFreePort } = {}) {
    fs.mkdirSync(baseDir, { recursive: true })
    let root = fs.mkdtempSync(path.join(baseDir, `${name}-`))
    let home = path.join(root, 'home')
    let eventRoot = path.join(home, '.w-manage-ai', 'event')
    fs.mkdirSync(home, { recursive: true })
    let hubs = []
    let children = []

    //startHub, 於空閒埠(或指定埠)啟動真實中樞, 事件根為夾具之事件根
    //自動取埠者: 取得之埠於中樞監聽前可能被他方占走, 此時換埠重取(至多PORT_TRIES次); 指定埠者(重啟同一中樞)不換埠
    let startHub = async (o = {}) => {
        let tries = o.port === undefined ? PORT_TRIES : 1
        for (let i = 1; ; i++) {
            let port = o.port ?? await pickPort()
            try {
                let hub = await startEventHub({ port, eventRoot, ...(o.opt ?? {}) })
                hubs.push(hub)
                return hub
            }
            catch (err) {
                if (i >= tries || !isPortInUse(err)) {
                    throw err
                }
            }
        }
    }

    //cli, 以夾具之假家目錄執行根目錄之命令列腳本(子行程); env之值為undefined者自環境移除; 逾timeoutMs未結束者終止並以timedOut標記
    let cli = (script, args, o = {}) => new Promise((resolve) => {
        let env = { ...process.env, USERPROFILE: home, HOME: home, ...(o.env ?? {}) }
        for (let [k, v] of Object.entries(env)) {
            if (v === undefined) {
                delete env[k]
            }
        }
        let child = spawn(process.execPath, [path.join(rootDir, script), ...args], { env, cwd: o.cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
        children.push(child)
        let stdout = ''
        let stderr = ''
        let timedOut = false
        let t0 = Date.now()
        child.stdout.on('data', (b) => {
            stdout += b
        })
        child.stderr.on('data', (b) => {
            stderr += b
        })
        child.stdin.on('error', () => {})
        child.stdin.end(o.input ?? '')
        let t = realSetTimeout(() => {
            timedOut = true
            child.kill()
        }, o.timeoutMs ?? 60000)
        child.on('close', (code) => {
            realClearTimeout(t)
            resolve({ code, stdout, stderr, timedOut, ms: Date.now() - t0 })
        })
        if (o.onSpawn) {
            o.onSpawn(child)
        }
    })

    let cleanup = async () => {
        for (let c of children) {
            if (c.exitCode === null) {
                c.kill()
            }
        }
        for (let h of hubs) {
            await h.stop()
        }
        //Windows上行程剛結束時其檔案控制代碼可能稍後才釋放(EPERM/EBUSY), 有限次重試
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
    }

    return { root, home, eventRoot, startHub, cli, cleanup }
}


//waitFor, 輪詢至fn()為真(最多ms毫秒); 逾時拋錯
async function waitFor(fn, ms = 10000, what = 'condition') {
    let t0 = Date.now()
    for (;;) {
        let v = await fn()
        if (v) {
            return v
        }
        if (Date.now() - t0 > ms) {
            throw new Error(`逾時未達: ${what}`)
        }
        await sleep(50)
    }
}


export { sleep, getFreePort, createEventFixture, waitFor }
