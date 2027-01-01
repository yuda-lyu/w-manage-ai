import delay from 'wsemi/src/delay.mjs'
import execCli from 'wsemi/src/execCli.mjs'
import execProcessList from 'wsemi/src/execProcessList.mjs'
import execProcessKillPid from 'wsemi/src/execProcessKillPid.mjs'
import isPidAlive from 'wsemi/src/isPidAlive.mjs'
import pmTimeout from 'wsemi/src/pmTimeout.mjs'


//執行外部程式並確認其整棵行程樹皆已結束: execCli於逾時時結束行程樹, 但中間層已先結束而留下之後代不在該樹內, 正常離開時亦不檢查後代
//作法: 執行期間間歇列出行程, 記下後代之pid與起始時刻; 結束後再列, 自已知之pid補找其子行程(Windows之ppid於父行程結束後仍留在子行程上), 直到全部不在. 正常結束而沒有後代者, 結束後只列一次: 列一次行程常逾1秒, 為換新耗時之大宗


//LIST_TIMEOUT_MS, 單次列出行程之上限; KILL_TIMEOUT_MS, 結束單一行程(含核對起始時刻)之上限
let LIST_TIMEOUT_MS = 15000
let KILL_TIMEOUT_MS = 15000


//END_WAIT_MS, 執行結束後確認行程樹皆已結束之總期限, 含其間各次列出與結束行程: 容得下列出一次、結束仍存活者後再列一次
let END_WAIT_MS = 2 * LIST_TIMEOUT_MS


//SLACK_MS, 比對起始時刻之寬容: 部分平台之起始時刻只到秒且可早近2秒
let SLACK_MS = 3000


let isSameStart = (a, b) => Math.abs(a - b) <= (process.platform === 'win32' ? 0 : SLACK_MS)


/**
 * 執行外部程式, 並於其結束後確認整棵行程樹皆已結束; 仍有後代者先短等其自然結束, 再核對起始時刻後結束之
 *
 * 不重試. 只結束自己所起之行程樹內者: 後代須自根行程之pid逐層相連, 起始時刻不早於起動之時, 且結束前核對起始時刻(pid可能已由他行程重用).
 * 全程不逾timeoutMs與endWaitMs之和: 確認階段每次列出與結束行程皆受所餘時間約束, 到期即以已知之pid是否存在判定(unsure為true).
 *
 * @param {String} exe 輸入執行檔
 * @param {Array} args 輸入參數陣列
 * @param {Object} o 輸入設定物件
 * @param {String} o.cwd 輸入工作目錄
 * @param {Object} o.env 輸入另加或移除(值為undefined)之環境變數
 * @param {Number} o.timeoutMs 輸入時限毫秒, 逾時即結束行程樹
 * @param {Number} [o.quietMs=2000] 輸入後代自然結束之等候毫秒(逾時者不等)
 * @param {Number} [o.endWaitMs=30000] 輸入確認行程樹結束之總期限毫秒, 自執行結束(逾時者為其時限)起算
 * @param {Number} [o.snapMs=2000] 輸入執行期間列出行程之間隔毫秒
 * @param {Function} [o.listProcess=execProcessList] 輸入列出行程之函數
 * @param {Function} [o.killProcess=execProcessKillPid] 輸入結束行程之函數
 * @returns {Promise} 回傳Promise, resolve為{ r, left, unsure }: r為execCli之結果, left為到限仍存活者之pid陣列, unsure為最後一次列不出行程(只能以已知之pid判定, 可能漏掉後代); 不reject
 */
async function execTree(exe, args, { cwd, env, timeoutMs, quietMs = 2000, endWaitMs = END_WAIT_MS, snapMs = 2000, listProcess = execProcessList, killProcess = execProcessKillPid }) {
    let t0 = Date.now()
    let deadline = Infinity //執行結束後才定
    let root = null
    let spawnedAt = 0
    let seen = new Map() //已知之行程樹成員: pid -> 起始時刻
    let unsure = false

    //isOurs, 該列是否為行程樹成員: 已記者須起始時刻相同(否則為pid已由他行程重用); 未記者須其ppid為成員且起始不早於起動之時, 而該ppid目前若另有行程, 須仍為所記之成員
    let isOurs = (row, rows) => {
        if (row.startMs === null || row.startMs < t0 - SLACK_MS) {
            return false
        }
        if (seen.has(row.pid)) {
            return isSameStart(seen.get(row.pid), row.startMs)
        }
        if (row.pid === root) {
            return row.startMs <= spawnedAt + SLACK_MS
        }
        if (row.ppid !== root && !seen.has(row.ppid)) {
            return false
        }
        let parent = rows.get(row.ppid)
        return parent === undefined || !seen.has(row.ppid) || isSameStart(seen.get(row.ppid), parent.startMs) || row.startMs < parent.startMs
    }

    //within, 執行fn(ms)至多maxMs且不逾總期限(ms為兩者之較小者), 失敗、逾時或已到期者為null; 不只憑所呼叫者自己之時限: 其逾時後仍須結束所起之行程才返回
    let within = async (fn, maxMs) => {
        let ms = Math.min(maxMs, deadline - Date.now())
        if (ms <= 0) {
            return null
        }
        try {
            return await pmTimeout(fn(ms), ms)
        }
        catch (err) {
            return null
        }
    }

    //fetchList, 列出行程; 列不出者為null
    let fetchList = () => within((timeout) => listProcess({ timeout }), LIST_TIMEOUT_MS)

    //mark, 依一次列出之結果補記成員, 回傳其中存活之成員[{ pid, startMs }]; 列不出者回傳null
    let mark = (list) => {
        unsure = list === null
        if (unsure) {
            return null
        }
        let rows = new Map(list.map((row) => [row.pid, row]))
        let alive = new Map()
        for (let more = true; more;) {
            more = false
            for (let row of list) {
                if (!alive.has(row.pid) && isOurs(row, rows)) {
                    seen.set(row.pid, row.startMs)
                    alive.set(row.pid, row.startMs)
                    more = true
                }
            }
        }
        return [...alive].map(([pid, startMs]) => ({ pid, startMs }))
    }

    //執行期間之間歇快照: 中間層先結束者, 其後代只能由結束之前所見之成員認出
    let wake = null
    let state = { running: true }
    let ended = new Promise((resolve) => {
        wake = resolve
    })
    let watch = async () => {
        while (state.running) {
            mark(await fetchList())
            await new Promise((resolve) => {
                let timer = setTimeout(resolve, snapMs)
                ended.then(() => {
                    clearTimeout(timer)
                    resolve()
                })
            })
        }
    }
    let watching = null
    let r = await execCli(exe, args, {
        cwd,
        env,
        timeoutMs,
        maxRetries: 0,
        exitGraceMs: 1000,
        onTrace: (e) => {
            if (e.type === 'spawn' && Number.isInteger(e.pid)) {
                root = e.pid
                spawnedAt = Date.now()
                watching = watch()
            }
        },
    })
    state.running = false
    wake()
    if (root === null) {
        return { r, left: [], unsure: false } //未能起動
    }

    //結束後隨即列一次, 不等執行期間最後一次列完才開始; 判讀則依先後(先補記後代, 再看何者仍存活)
    let t1 = Date.now()
    deadline = Math.min(t1, t0 + timeoutMs) + endWaitMs
    let first = fetchList()
    await within(() => watching, endWaitMs)

    let patient = !['timeout', 'stuck'].includes(r.failReason)
    for (;;) {
        let alive = mark(await (first ?? fetchList()))
        first = null
        if (alive === null) {
            alive = [...new Set([root, ...seen.keys()])].filter((pid) => isPidAlive(pid)).map((pid) => ({ pid, startMs: seen.get(pid) ?? null }))
        }
        let now = Date.now()
        if (alive.length === 0 || now >= deadline) {
            return { r, left: alive.map((x) => x.pid), unsure }
        }
        if (!patient || now - t1 >= quietMs) {
            for (let { pid, startMs } of alive.filter((x) => x.startMs !== null)) { //起始時刻不明者無從核對, 不結束
                await within((timeout) => killProcess(pid, { startMs, returnDetail: true, timeout }), KILL_TIMEOUT_MS) //結束不了者由下一次快照看出
            }
        }
        await delay(Math.max(0, Math.min(200, deadline - Date.now())))
    }
}


export { execTree, LIST_TIMEOUT_MS, END_WAIT_MS, SLACK_MS }
