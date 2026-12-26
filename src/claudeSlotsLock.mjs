import fs from 'fs'
import path from 'path'
import isestr from 'wsemi/src/isestr.mjs'
import isobj from 'wsemi/src/isobj.mjs'
import genErr from 'wsemi/src/genErr.mjs'
import fsReadText from 'wsemi/src/fsReadText.mjs'
import fsDeleteFolder from 'wsemi/src/fsDeleteFolder.mjs'
import fsDeleteFileSafe from 'wsemi/src/fsDeleteFileSafe.mjs'
import { acquireDirLock, withDirLocks, lockNotes } from './dirLock.mjs'
import { writeTextAtomic, hasProfile, writeSlotProfile, listSlotDirs, SLOT_FILES } from './claudeStore.mjs'
import { safeEmail } from './claudeSwitchLog.mjs'


//槽位鎖(<slotsRoot>/_slots.lock, 資料夾鎖): 寫入槽位內之憑證者(換新、存回、切換、收錄、登入)互斥, 使切換不致裝上正被換新而隨即作廢之憑證(R18)
//取鎖次序: _rotate.lock -> _slots.lock -> Claude Code之憑證鎖與設定鎖 -> _active.lock; 已持有後者時不得再取前者. 等候本鎖期間不持有Claude Code之鎖, 使用中之Claude Code不受影響
//持鎖者定時更新鎖之時間(每5秒), 逾SLOTS_STALE_MS未更新者即已異常結束而可接手; 等候上限皆須大於殘留判定, 使等候者等得到接手
//取得後先據前次中斷所留者復原(recoverSlots), 才執行其後之動作
let SLOTS_LOCK = '_slots.lock'
let SLOTS_STALE_MS = 15000
let SLOTS_POLL_MS = 250


//SLOTS_WAIT_MS, 切換與收錄等候槽位鎖之上限: 換新一個帳號之持鎖時間隨機器負載而變, 忙碌時約15秒, 故較KEEP_WAIT_MS寬
let SLOTS_WAIT_MS = 30000


//KEEP_WAIT_MS, 維持登入等候槽位鎖之上限: 等不到者下次再處理, 不必久等
let KEEP_WAIT_MS = 20000


//SLOTS_BUSY_TEXT, 等不到槽位鎖時之錯誤訊息: 換新之子行程結束不了時至多持有數分鐘(見claudeKeep)
let SLOTS_BUSY_TEXT = 'the account slots are being renewed or written by another process, please try again in a few minutes'


//CLAUDE_LOCK_NAMES, 槽位內Claude Code之鎖(換新時由其所建)
let CLAUDE_LOCK_NAMES = ['.oauth_refresh.lock', '.storage-write.lock']


//WORK_NAME, 換新之子行程之工作目錄(於槽位根, 每次重建為空夾): 免讀到專案之.mcp.json
let WORK_NAME = '_renew'


//TMP_NAME, 原子寫入(wsemi fsWriteTextAtomic)之暫存檔名: 「目標.行程pid-時間戳-隨機碼.tmp」; 寫入中途被強制結束者留下, 內容可能為憑證原文之副本
//TMP_STALE_MS, 暫存檔逾此毫秒者其寫入必已結束(writeTextAtomic之全部重試合計不逾3秒)
let TMP_NAME = /\.\d+-[0-9a-z]+-[0-9a-z]{1,4}\.tmp$/
let TMP_STALE_MS = 10000


let codeOf = (err) => (isobj(err) || err instanceof Error) && isestr(err.code) ? err.code : 'unknown'


let listNames = (dir) => {
    try {
        return fs.readdirSync(dir)
    }
    catch (err) {
        return [] //不存在或列不出者留待下次
    }
}


//未完成換新之紀錄(<slotsRoot>/_renewing-<槽位夾名>.json, 內容{ slot, oauthAccount, names, at }, 不含權杖): 換新時由Claude Code直接寫入槽位, 本行程於其途中被強制結束者, 槽位可能留下半份之.claude.json與多出之檔
//故起子行程之前先記下換新前之帳號資訊(oauthAccount)與頂層檔名(names), 復原後才刪除; 下一次取得槽位鎖者據以復原(recoverSlots)
let renewingPath = (slotsRoot, slotDir) => path.join(slotsRoot, `_renewing-${path.basename(slotDir)}.json`)


let hasRenewing = (slotsRoot, slotDir) => fs.existsSync(renewingPath(slotsRoot, slotDir))


//listRenewing, 留有未完成換新之紀錄之槽位夾名
let listRenewing = (slotsRoot) => listNames(slotsRoot).map((n) => /^_renewing-(.+)\.json$/.exec(n)).filter((m) => m !== null).map((m) => m[1])


//writeRenewing, 起子行程之前寫入, 寫不進去即拋錯
function writeRenewing(slotsRoot, { slotDir, oauthAccount, names }) {
    writeTextAtomic(renewingPath(slotsRoot, slotDir), JSON.stringify({ slot: path.basename(slotDir), oauthAccount, names, at: new Date().toISOString() }, null, 2))
}


//removeRenewing, 復原後刪除; 回傳警告陣列
function removeRenewing(slotsRoot, slotDir) {
    let r = fsDeleteFileSafe(renewingPath(slotsRoot, slotDir), { retries: 10 })
    return r.error ? [`the renewal record of ${safeEmail(path.basename(slotDir))} could not be removed (code ${codeOf(r.error)}), will retry next time`] : []
}


let isRenewing = (o) => isobj(o) && hasProfile(o.oauthAccount) && Array.isArray(o.names) && o.names.every((n) => typeof n === 'string')


let toJson = (text) => {
    try {
        return JSON.parse(text)
    }
    catch (err) {
        return null
    }
}


//restoreProfile, 槽位之.claude.json復原為只含該帳號之資訊; 回傳警告陣列
function restoreProfile(slotDir, oauthAccount) {
    try {
        writeSlotProfile(slotDir, oauthAccount)
        return []
    }
    catch (err) {
        return [`the account profile in the slot of ${safeEmail(path.basename(slotDir))} was not restored (code ${codeOf(err)})`]
    }
}


//removeExtras, 移除換新期間多出之檔案與資料夾(換新前即有者names、套件自己之檔與Claude Code之鎖不動); 刪不掉者不拋錯, 回傳警告陣列; chkHeld為核對槽位鎖仍為自己持有之函數, 刪除每項之前各呼叫一次, 其錯誤照拋(剛取得鎖而復原者不必給)
function removeExtras(slotDir, names, chkHeld = () => {}) {
    let who = safeEmail(path.basename(slotDir))
    let keeps = [...names, ...SLOT_FILES, ...CLAUDE_LOCK_NAMES]
    let items = []
    try {
        items = fs.readdirSync(slotDir, { withFileTypes: true })
    }
    catch (err) {
        return [`the slot of ${who} could not be checked for files left by claude (code ${codeOf(err)})`]
    }
    let left = []
    for (let d of items.filter((x) => !keeps.includes(x.name))) {
        let fp = path.join(slotDir, d.name)
        chkHeld()
        let r = d.isDirectory() ? fsDeleteFolder(fp) : fsDeleteFileSafe(fp, { retries: 10 })
        if (r.error) {
            left.push(d.name)
        }
    }
    return left.length > 0 ? [`files left in the slot of ${who} could not be removed: ${left.join(', ')}`] : []
}


//listStaleTmps, 槽位根、備份與各槽位內, 寫入中途被強制結束而留下之暫存檔(路徑陣列)
function listStaleTmps(slotsRoot, slotDirs) {
    let old = (fp) => {
        try {
            return Date.now() - fs.statSync(fp).mtimeMs > TMP_STALE_MS
        }
        catch (err) {
            return false //已不存在
        }
    }
    return [slotsRoot, path.join(slotsRoot, '_backup'), ...slotDirs].flatMap((dir) => listNames(dir).filter((n) => TMP_NAME.test(n)).map((n) => path.join(dir, n))).filter(old)
}


//recoverOne, 依一筆未完成換新之紀錄復原該槽位; 紀錄讀不到者留待下次, 毀損者無從復原而刪除, 槽位已不存在者刪除; 回傳警告陣列
function recoverOne(slotsRoot, name, slotDirs) {
    let who = safeEmail(name)
    let fp = path.join(slotsRoot, `_renewing-${name}.json`)
    let r = fsReadText(fp)
    if (r.error) {
        return r.error.code === 'ENOENT' ? [] : [`the renewal record of ${who} can not be read (code ${codeOf(r.error)}), will retry next time`]
    }
    let rec = toJson(r.success)
    let slotDir = slotDirs.find((d) => path.basename(d) === name) //須為實際列出之槽位夾: 檔名不得決定其他路徑
    if (!isRenewing(rec) || slotDir === undefined) {
        return [...(isRenewing(rec) ? [] : [`the renewal record of ${who} was damaged and has been removed, check that account with claudeList`]), ...removeRenewing(slotsRoot, name)]
    }
    let notes = restoreProfile(slotDir, rec.oauthAccount)
    let kept = notes.length === 0
    notes.push(...removeExtras(slotDir, rec.names))
    return [...notes, ...(kept ? removeRenewing(slotsRoot, name) : [])] //帳號資訊只在此紀錄內, 未復原者留待下次
}


/**
 * 取得槽位鎖後, 先據前次中斷(行程被強制結束等)所留者復原: 有未完成換新之紀錄者, 重寫該槽位之.claude.json(只含帳號資訊)、移除多出之檔案與資料夾, 再刪除紀錄; 另移除已逾時之原子寫入暫存檔
 *
 * 各步各自防錯, 不拋錯; 不判定亦不改動憑證檔
 *
 * @param {String} slotsRoot 輸入槽位根目錄
 * @returns {Array} 回傳警告陣列
 */
function recoverSlots(slotsRoot) {
    let slotDirs = []
    try {
        slotDirs = listSlotDirs(slotsRoot)
    }
    catch (err) {
        return [err.message]
    }
    let names = listRenewing(slotsRoot)
    let notes = names.flatMap((name) => recoverOne(slotsRoot, name, slotDirs))
    if (names.length > 0) {
        fsDeleteFolder(path.join(slotsRoot, WORK_NAME)) //刪不掉者下次換新之前另行清空
    }
    let left = listStaleTmps(slotsRoot, slotDirs).filter((fp) => fsDeleteFileSafe(fp, { retries: 3 }).error)
    return [...notes, ...(left.length > 0 ? [`temporary files of an interrupted write could not be removed: ${left.map((fp) => path.basename(fp)).join(', ')}`] : [])]
}


//hasLeft, 是否有前次中斷所留而待復原者(未完成換新之紀錄, 或已逾時之暫存檔); 換新進行中者亦有紀錄, 故須取得槽位鎖後才可復原
function hasLeft(slotsRoot) {
    try {
        return listRenewing(slotsRoot).length > 0 || listStaleTmps(slotsRoot, listSlotDirs(slotsRoot)).length > 0
    }
    catch (err) {
        return false
    }
}


//slotsRetry, 等候waitMs毫秒之重試設定
let slotsRetry = (waitMs) => ({ retries: Math.ceil(waitMs / SLOTS_POLL_MS), minWaitMs: SLOTS_POLL_MS, maxWaitMs: SLOTS_POLL_MS })


//toSlotsErr, 等不到槽位鎖者改以code為'SLOTS_BUSY'之錯誤表達, 其餘錯誤原樣
let toSlotsErr = (err) => (err.message === `lock busy: ${SLOTS_LOCK}` ? genErr('SLOTS_BUSY', SLOTS_BUSY_TEXT) : err)


/**
 * 取得槽位鎖並復原前次中斷所留者; 等不到者拋出code為'SLOTS_BUSY'之Error
 *
 * @param {String} slotsRoot 輸入槽位根目錄(不存在者建立)
 * @param {Number} [waitMs=30000] 輸入最多等候毫秒
 * @returns {Promise} 回傳Promise, resolve為acquireDirLock之結果{ dir, isHeld, release }另帶notes(復原之警告陣列)
 */
async function acquireSlotsLock(slotsRoot, waitMs = SLOTS_WAIT_MS) {
    fs.mkdirSync(slotsRoot, { recursive: true })
    let lk = null
    try {
        lk = await acquireDirLock(path.join(slotsRoot, SLOTS_LOCK), { ...slotsRetry(waitMs), staleMs: SLOTS_STALE_MS })
    }
    catch (err) {
        throw toSlotsErr(err)
    }
    return { ...lk, notes: recoverSlots(slotsRoot) }
}


/**
 * 於槽位鎖內復原前次中斷所留者後執行fn; 等不到者拋出code為'SLOTS_BUSY'之Error(fn未執行)
 *
 * @param {String} slotsRoot 輸入槽位根目錄(不存在者建立)
 * @param {Function} fn 輸入執行函數(chkHeld, notes) => Promise, chkHeld()核對鎖仍為自己持有, 已被接手者拋出code為'LOCK_LOST'之Error, 寫入槽位之前須呼叫; notes為復原之警告陣列
 * @param {Number} [waitMs=30000] 輸入最多等候毫秒
 * @returns {Promise} 回傳Promise, resolve為withDirLocks之結果{ result, compromised, left }
 */
async function withSlotsLock(slotsRoot, fn, waitMs = SLOTS_WAIT_MS) {
    fs.mkdirSync(slotsRoot, { recursive: true })
    let entered = false
    try {
        return await withDirLocks([{ dir: path.join(slotsRoot, SLOTS_LOCK), staleMs: SLOTS_STALE_MS }], (chkHeld) => {
            entered = true
            return fn(chkHeld, recoverSlots(slotsRoot))
        }, slotsRetry(waitMs))
    }
    catch (err) {
        throw entered ? err : toSlotsErr(err)
    }
}


//settleSlots, 只為復原前次中斷所留者而取槽位鎖; 回傳警告陣列, 等不到者拋出code為'SLOTS_BUSY'之Error
async function settleSlots(slotsRoot, waitMs) {
    let r = await withSlotsLock(slotsRoot, async (chkHeld, notes) => notes, waitMs)
    return [...r.result, ...lockNotes(r)]
}


export {
    SLOTS_LOCK, SLOTS_STALE_MS, SLOTS_WAIT_MS, KEEP_WAIT_MS, CLAUDE_LOCK_NAMES, WORK_NAME, TMP_STALE_MS,
    acquireSlotsLock, withSlotsLock, settleSlots, hasLeft, hasRenewing, listRenewing, writeRenewing, removeRenewing, restoreProfile, removeExtras
}
