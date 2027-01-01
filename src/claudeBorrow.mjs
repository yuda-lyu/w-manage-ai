import fs from 'fs'
import path from 'path'
import { randomUUID } from 'crypto'
import isestr from 'wsemi/src/isestr.mjs'
import isobj from 'wsemi/src/isobj.mjs'
import genErr from 'wsemi/src/genErr.mjs'
import isPidAlive from 'wsemi/src/isPidAlive.mjs'
import pmTimeout from 'wsemi/src/pmTimeout.mjs'
import execProcessList from 'wsemi/src/execProcessList.mjs'
import fsDeleteFileSafe from 'wsemi/src/fsDeleteFileSafe.mjs'
import { readJsonFile, writeTextAtomic } from './claudeStore.mjs'
import { nameOf, isTwin } from './claudeSlots.mjs'
import { safeEmail } from './claudeSwitchLog.mjs'
import { SLACK_MS } from './execTree.mjs'


//借用之登記(R21): 沒在使用之帳號正由某行程以其槽位為設定資料夾執行Claude Code者, 於<slotsRoot>/_borrow留一檔<識別>.json, 內容{ pid, startMs, slot }(行程代號、該行程之起始時刻、槽位夾名), 不含權杖; 同一帳號可有數筆
//同一份登入分在兩處使用者, 換新其一即使另一作廢, 故借用中之帳號不切換過去、不換新、不寫入其槽位
//登記之判定與建立須在槽位鎖內(見claudeIdle); 釋放不需鎖(檔名各筆相異). 持有者之行程已結束者即視為已釋放, 其檔由其後讀到者刪去
//另一檔<識別>.settings.json為該次借用所用之設定(只含hooks), 隨登記一併刪除


let BORROW_DIR = '_borrow'


//LIST_MS, 列出行程之上限: 判定時持有槽位鎖, 須小於其他行程等候該鎖之上限
let LIST_MS = 10000


//SELF_START, 本行程之起始時刻
let SELF_START = Math.round(Date.now() - process.uptime() * 1000)


let RECORD_NAME = /^([0-9a-f-]{36})\.json$/


let borrowDir = (slotsRoot) => path.join(slotsRoot, BORROW_DIR)
let recordPath = (slotsRoot, id) => path.join(borrowDir(slotsRoot), `${id}.json`)
let settingsPath = (slotsRoot, id) => path.join(borrowDir(slotsRoot), `${id}.settings.json`)


let isRecord = (o) => isobj(o) && Number.isInteger(o.pid) && o.pid > 0 && Number.isFinite(o.startMs) && isestr(o.slot)


//listFiles, 登記夾內之檔名, 沒有該夾者為空; 列不出者拋錯, 不得當成沒有登記
function listFiles(slotsRoot) {
    try {
        return fs.readdirSync(borrowDir(slotsRoot))
    }
    catch (err) {
        if (err.code === 'ENOENT') {
            return []
        }
        throw new Error(`can not list ${BORROW_DIR} in the slots root (code ${err.code})`)
    }
}


//readRecord, 讀一筆登記, 其間已釋放者為null; 讀不到或毀損者不得當成沒有登記, 拋錯並寫明處置
async function readRecord(slotsRoot, id) {
    let r = null
    try {
        r = await readJsonFile(recordPath(slotsRoot, id))
    }
    catch (err) {
        throw new Error(`${err.message}: delete this file in ${BORROW_DIR} of the slots root if no run is using a borrowed account`)
    }
    if (r !== null && !isRecord(r.json)) {
        throw new Error(`invalid ${id}.json: delete this file in ${BORROW_DIR} of the slots root if no run is using a borrowed account`)
    }
    return r === null ? null : { id, pid: r.json.pid, startMs: r.json.startMs, slot: r.json.slot }
}


//listStarts, 各行程之起始時刻(pid -> 毫秒); 列不出者為null
async function listStarts(listProcess) {
    try {
        let rows = await pmTimeout(listProcess({ timeout: LIST_MS }), LIST_MS)
        return new Map(rows.map((r) => [r.pid, r.startMs]))
    }
    catch (err) {
        return null
    }
}


/**
 * 讀取存活之借用登記; 持有者之行程已結束者不列, 其檔一併刪去
 *
 * 行程代號可能已由他行程重用: 以起始時刻分辨(作法同execTree), 該代號現有之行程晚於所記者起始即不是持有者. 所記為持有者自己所見, 不早於系統所記, 故只比「是否較晚」. 列不出行程或該行程沒有起始時刻者無從分辨, 視為仍在借用.
 * 沒有登記者只列一次資料夾, 不列行程; 只有本行程所登記者亦不列.
 *
 * @param {String} slotsRoot 輸入槽位根目錄
 * @param {Object} [o={}] 輸入設定物件
 * @param {Function} [o.listProcess=execProcessList] 輸入列出行程之函數(測試用)
 * @returns {Promise} 回傳Promise, resolve為[{ id, pid, startMs, slot }], 列不出或讀不到登記者reject為Error(訊息固定, 不帶路徑)
 */
async function readBorrows(slotsRoot, { listProcess = execProcessList } = {}) {
    let recs = []
    for (let id of listFiles(slotsRoot).map((n) => RECORD_NAME.exec(n)?.[1]).filter(isestr)) {
        let rec = await readRecord(slotsRoot, id)
        if (rec !== null) {
            recs.push(rec)
        }
    }
    let isOther = (r) => r.pid !== process.pid && isPidAlive(r.pid)
    let starts = recs.some(isOther) ? await listStarts(listProcess) : null
    let startOf = (r) => (r.pid === process.pid ? SELF_START : starts?.get(r.pid) ?? null)
    let isLive = (r) => {
        if (!isPidAlive(r.pid)) {
            return false
        }
        let at = startOf(r)
        return at === null || at <= r.startMs + SLACK_MS
    }
    let lives = recs.filter(isLive)
    for (let r of recs.filter((x) => !lives.includes(x))) {
        removeBorrow(slotsRoot, r.id) //刪不掉者下次再刪
    }
    return lives
}


//addBorrow, 登記本行程借用一個槽位(slot為其夾名), 並寫入該次之設定檔(settingsText); 呼叫端須持有槽位鎖且已判定可借. 先登記再寫設定檔: 其間本行程被強制結束者, 兩檔皆由其後讀到者刪去; 設定檔寫不進去者撤回登記後拋錯. 回傳{ id, settings }, settings為設定檔之路徑
function addBorrow(slotsRoot, { slot, settingsText }) {
    let id = randomUUID()
    let settings = settingsPath(slotsRoot, id)
    writeTextAtomic(recordPath(slotsRoot, id), JSON.stringify({ pid: process.pid, startMs: SELF_START, slot }))
    try {
        writeTextAtomic(settings, settingsText)
    }
    catch (err) {
        removeBorrow(slotsRoot, id)
        throw err
    }
    return { id, settings }
}


//removeBorrow, 釋放一筆登記並刪去其設定檔; 設定檔先刪(登記仍在者, 其後讀到者會再刪). 回傳登記刪不掉之錯誤代碼, 已刪者為''
function removeBorrow(slotsRoot, id) {
    fsDeleteFileSafe(settingsPath(slotsRoot, id), { retries: 3 })
    let r = fsDeleteFileSafe(recordPath(slotsRoot, id), { retries: 10 }) //重試次數同writeTextAtomic
    return r.error ? (r.error.code ?? 'unknown') : ''
}


//sweepBorrows, 刪去登記夾內不屬任何存活登記(lives, 即readBorrows之結果)之檔: 先前刪不掉之設定檔, 寫入中途被強制結束而留下之暫存檔; 呼叫端須持有槽位鎖(只有持鎖者會在此建檔)
function sweepBorrows(slotsRoot, lives) {
    for (let name of listFiles(slotsRoot).filter((n) => !lives.some((r) => n.startsWith(r.id)))) {
        fsDeleteFileSafe(path.join(borrowDir(slotsRoot), name), { retries: 3 })
    }
}


//borrowsOf, 槽位夾(slotDir)之帳號現有之借用登記(borrows為readBorrows之結果); slots為scanSlots之結果, 給了者同一帳號之另一個槽位(見claudeSlots之isTwin)借用中亦算
function borrowsOf(borrows, slotDir, slots = []) {
    let name = path.basename(slotDir).toLowerCase()
    let own = slots.find((s) => nameOf(s) === name)
    let names = [name, ...(own === undefined ? [] : slots.filter((s) => isTwin(s, own)).map(nameOf))]
    return borrows.filter((r) => names.includes(r.slot))
}


//borrowOf, 同上, 只取第一筆, 沒有為null
let borrowOf = (borrows, slotDir, slots) => borrowsOf(borrows, slotDir, slots)[0] ?? null


//borrowedErr, 對借用中之帳號(name為槽位夾名, rec為其登記)所為之動作被拒之錯誤; what為被拒之動作, next為其後之處置
let borrowedErr = (name, rec, what, next) => genErr('ACCOUNT_BORROWED', `${safeEmail(name)} is being used by another run (pid ${rec.pid}), ${what}: wait until that run has ended, then ${next}`)


export { BORROW_DIR, readBorrows, addBorrow, removeBorrow, sweepBorrows, borrowsOf, borrowOf, borrowedErr }
