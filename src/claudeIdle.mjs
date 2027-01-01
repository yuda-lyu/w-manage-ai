import fs from 'fs'
import os from 'os'
import path from 'path'
import isobj from 'wsemi/src/isobj.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import fsGetFileHash from 'wsemi/src/fsGetFileHash.mjs'
import fsCopyFileSafe from 'wsemi/src/fsCopyFileSafe.mjs'
import fsDeleteFileSafe from 'wsemi/src/fsDeleteFileSafe.mjs'
import fsIsSameFile from 'wsemi/src/fsIsSameFile.mjs'
import getQuotaClaude from 'w-dispatch-ai/src/quota/getQuotaClaude.mjs'
import { getClaudePaths } from './claudePaths.mjs'
import { readJsonFile, listSlotDirs } from './claudeStore.mjs'
import { nameOf, profileEmail, accountOf } from './claudeSlots.mjs'
import { withSlotsLock, settleSlots, hasLeft, hasRenewing, SLOTS_WAIT_MS } from './claudeSlotsLock.mjs'
import { canSwitchTo, detectExternal } from './claudeAccounts.mjs'
import { isUnfinished } from './claudeOwner.mjs'
import { getUsedMax, askActive, askSlot } from './claudeQuota.mjs'
import { readSwitchLogOpt } from './claudeSwitchLog.mjs'
import { getWatch } from './claudeWatch.mjs'
import { toAccounts } from './claudeRotate.mjs'
import { readState, whyInUse, getRenewEnv } from './claudeKeep.mjs'
import { addBorrow, removeBorrow, sweepBorrows, borrowsOf } from './claudeBorrow.mjs'


//不切換使用中之帳號, 讓單次之Claude Code行程使用另一個帳號(R21): 以該帳號之槽位為其設定資料夾(CLAUDE_CONFIG_DIR), 期間登記為借用中(見claudeBorrow), 其對話紀錄於結束後移回使用中之設定資料夾, 始可由使用中帳號續接
//本套件不執行Claude Code, 不複製憑證: 只交出環境變數與引數, 換新由該次之Claude Code自行寫回槽位


//OPEN_TRIES, 查額度期間使用中帳號改變, 或所選者皆已不可用而重新挑選之次數上限(含第一次)
let OPEN_TRIES = 3


//KEEP_ENV, 子行程照樣繼承之變數: 只是工具之位置, 與登入、設定無關
let KEEP_ENV = ['CLAUDE_CODE_GIT_BASH_PATH']


//SESSION_ID, Claude Code之對話識別(uuid), 亦即其紀錄檔名: 須驗證後才組成路徑
let SESSION_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
let isSessionId = (v) => typeof v === 'string' && SESSION_ID.test(v)


//PROJECTS, 設定資料夾內存放對話紀錄之夾: 其下每個專案一夾, 夾內<對話識別>.jsonl與同名資料夾(子代理與工具之輸出)
let PROJECTS = 'projects'


let no = (reason) => ({ ok: false, reason })


//takeHooks, 取設定物件之hooks當下內容(之後改動原物件者不影響), 沒有者為空; 不是「各事件為陣列之物件」者拋錯, 不得悄悄略過: 其中可能有防護用之hook
function takeHooks(settings, name) {
    let hooks = null
    try {
        hooks = JSON.parse(JSON.stringify(settings.hooks ?? {}))
    }
    catch (err) {
        //無法轉為JSON者(循環、函數、讀取拋錯)依不合格式處理
    }
    if (!isobj(hooks) || !Object.values(hooks).every((v) => Array.isArray(v))) {
        throw new Error(`invalid ${name}: hooks must be an object of arrays`)
    }
    return hooks
}


//getSettingsText, 該次所用之設定檔內容: 只含hooks, 依序為全域設定檔(<configDir>/settings.json, 不存在者沒有)與使用端所給者, 同一事件者相接; 全域設定檔讀不到或格式不合者拋錯
async function getSettingsText(p, extras) {
    let r = await readJsonFile(path.join(p.configDir, 'settings.json'))
    if (r !== null && !isobj(r.json)) {
        throw new Error('invalid settings.json: must be an object')
    }
    let events = new Map()
    for (let hooks of [...(r === null ? [] : [takeHooks(r.json, 'settings.json')]), ...extras]) {
        for (let [k, v] of Object.entries(hooks)) {
            events.set(k, [...(events.get(k) ?? []), ...v])
        }
    }
    return JSON.stringify({ hooks: Object.fromEntries(events) })
}


//look, 依本機檔案判定可否借用(不連網): 不可者為{ reason }, 可者為{ st, email, list }, st為claudeKeep之readState之結果, email為使用中帳號之名稱, list為可借之槽位(不論已借用數)
async function look(p) {
    if (getWatch(p) !== null) {
        return { reason: 'watching' }
    }
    let st = await readState(p)
    if (isUnfinished(st.marker)) {
        return { reason: 'switch-incomplete' }
    }
    if (st.view.kind !== 'active') {
        return { reason: 'active-unknown' } //未登入, 已登出, 或兩份使用中之檔不屬同一帳號
    }
    let now = Date.now()
    let { email, slot: used } = accountOf(st.live, st.slots)
    //其餘使用中者(使用中之憑證屬於它, 或他設定資料夾正在使用)不借; 已借出者另計次數
    let isFree = (s) => s !== used && canSwitchTo(s, now) && !hasRenewing(p.slotsRoot, s.slotDir) && whyInUse({ ...st, borrows: [] }, s) === ''
    let list = toAccounts(st.slots, used, now).filter(isFree)
    return list.length === 0 ? { reason: 'none' } : { st, email, list }
}


//pick, 依額度挑選: 不合者為{ reason }, 合者為{ picks: [{ slot, used }] }, 已用最多者在前; 使用中帳號先查, 不借者不查其餘
async function pick({ p, funGetQuota, minUsed, maxActiveUsed }, { st, list }) {
    let usedOf = (q) => (q !== null && q.ok ? getUsedMax(q, false) : null)
    let active = usedOf(await askActive(funGetQuota, profileEmail(st.live.oauthAccount), p))
    if (active === null) {
        return { reason: 'active-unknown' }
    }
    if (active >= maxActiveUsed) {
        return { reason: 'active-high' }
    }
    let rows = []
    for (let slot of list) {
        rows.push({ slot, used: usedOf(await askSlot(funGetQuota, slot, Date.now())) })
    }
    let lefts = rows.filter((r) => r.used === null || r.used < 100)
    if (lefts.length === 0) {
        return { reason: 'empty' }
    }
    let knowns = lefts.filter((r) => r.used !== null)
    if (knowns.length === 0) {
        return { reason: 'idle-unknown' }
    }
    let picks = knowns.filter((r) => r.used >= minUsed).sort((a, b) => b.used - a.used)
    return picks.length === 0 ? { reason: 'not-near' } : { picks }
}


//borrow, 於槽位鎖內重讀重判後登記: 回傳{ slot, used, id, settings }或{ reason }; 使用中帳號已改變, 或所選者皆已不可借者為null, 須重新挑選
async function borrow({ p, maxRuns }, email, picks, settingsText) {
    let r = await withSlotsLock(p.slotsRoot, async (chkHeld) => {
        let now = await look(p)
        if (now.reason !== undefined) {
            return now
        }
        let rest = picks.filter(({ slot }) => now.list.some((s) => s.slotDir === slot.slotDir))
        if (now.email !== email || rest.length === 0) {
            return null
        }
        let { borrows, slots } = now.st
        let limitOf = (used) => maxRuns ?? Math.max(1, Math.ceil(100 - used))
        let one = rest.find(({ slot, used }) => borrowsOf(borrows, slot.slotDir, slots).length < limitOf(used))
        if (one === undefined) {
            return no('busy')
        }
        chkHeld()
        sweepBorrows(p.slotsRoot, borrows)
        return { ...one, ...addBorrow(p.slotsRoot, { slot: nameOf(one.slot), settingsText }) }
    })
    return r.result
}


/**
 * 不切換使用中之帳號, 借另一個沒在使用之帳號供單次之Claude Code行程使用: 挑選帳號, 登記為本行程借用中, 交出該次行程之環境變數與引數. 本函數不執行Claude Code, 由使用端以所交出者執行, 結束後呼叫close
 *
 * 同一份登入分在兩處使用者, 換新其一即使另一作廢, 故借用期間: switchClaude切換到該帳號即拒絕(code為'ACCOUNT_BORROWED'), rotateClaude不列為候選, keepClaude不換新它(為'in-use'), loginClaude登入該帳號者留在暫存資料夾而不存入槽位(code同上), listClaude之該列帶borrowed: true. 使用中帳號於借用期間切換到第三個帳號, 不影響借用.
 * 登記隨close釋放; 本行程已結束(含被強制結束)者自動失效, 不須另行清理. 故本行程須活到該次Claude Code結束為止.
 * 可借者: 可切換過去(見listClaude之switchable)而沒有其他設定資料夾正在使用. 已用百分比之算法同rotateClaude(全帳號視窗中最高者, 單一模型之視窗不計); 數個符合者取已用最多而未達借用上限者. access token已到期者不代為換新, 視為查不到額度(定時執行keepClaude者不致如此).
 * 該次行程之設定資料夾為該帳號之槽位, 沒有使用端之全域設定與記憶, 故另以args帶入: 家目錄(其CLAUDE.md與技能), 與一個只含hooks之設定檔(全域設定檔之hooks與opt.settings之hooks依序相接); 全域設定之其餘各項(權限、環境變數、模型等)不帶入, 須由使用端自行給予.
 * 該次之對話紀錄寫在槽位內, close時給sessionId者移回使用中之設定資料夾, 始可由使用中帳號續接(claude --resume); 途中被終止而未移回者以restoreClaudeSession移回.
 * 注意: env之CLAUDE_CONFIG_DIR含帳號名稱(email), args含家目錄; 寫入紀錄檔或顯示之前須遮去, 結果之email亦同.
 *
 * @param {Object} [opt={}] 輸入設定物件, 另收getClaudePaths之configDir、globalConfigPath、slotsRoot; 給了而無效者一律reject, 不改用預設
 * @param {Number} [opt.minUsed=0] 輸入所借帳號至少須已用之百分比, 0至100; 如給95為只用快用盡者
 * @param {Number} [opt.maxActiveUsed=90] 輸入使用中帳號已用達此百分比者不借, 0至100: 其即將換帳號, 所借者可能正是要換過去者
 * @param {Number} [opt.maxRuns=null] 輸入同一帳號同時借用之上限, 正整數; 未給(null)為剩餘百分比無條件進位(剩0.5%為1), 至少1: 剩餘額度不多者, 同時用盡之行程愈多, 須續接者愈多
 * @param {Array} [opt.settings=[]] 輸入另要併入之設定物件陣列, 只取各物件之hooks(格式同Claude Code之settings.json), 於呼叫當下取其內容
 * @param {Function} [opt.funGetQuota=getQuotaClaude] 輸入額度查詢函數, 見rotateClaude
 * @param {String|Boolean} [opt.switchLog] 輸入切換日誌之路徑(記外部切換之偵測結果), 給false為關閉, 見switchClaude
 * @returns {Promise} 回傳Promise, 借到者resolve為{ ok: true, email, used, env, args, close }: email為帳號之名稱, used為其已用百分比, env為該次行程之環境變數中與本行程不同者(值為undefined者為須移除: 本行程所繼承之CLAUDE與ANTHROPIC開頭者, 但CLAUDE_CODE_GIT_BASH_PATH照樣繼承), args為須加入之引數陣列, close為釋放函數; 沒借到者resolve為{ ok: false, reason }, reason依判定次序為'watching'(本機有自動切換之監看者)、'switch-incomplete'(前一次切換未完成)、'active-unknown'(沒有使用中帳號, 查不到其額度, 或判定期間一再改變)、'none'(沒有其他可借之帳號)、'active-high'(使用中帳號已用達opt.maxActiveUsed)、'empty'(其他帳號皆已用盡)、'idle-unknown'(未用盡者皆查不到額度)、'not-near'(查得到者皆未達opt.minUsed)或'busy'(符合者之借用數皆已達上限); reject為Error: 選項無效, 檔案讀不到或格式不合, 或等不到槽位鎖(code為'SLOTS_BUSY')
 * close(o)回傳Promise, resolve為{ moved, left }(同restoreClaudeSession): 須於該次Claude Code結束後呼叫. o.sessionId給了者先把該對話之紀錄移回使用中之設定資料夾; 其後刪除所建之設定檔並釋放登記. 未給者只釋放, 兩數皆為0. 已釋放後再呼叫無作用. o.sessionId不是uuid者仍釋放而後reject; 登記刪不掉者reject, 可再呼叫
 * @example
 *
 * import w from 'w-manage-ai'
 *
 * let r = await w.openClaudeIdle({ minUsed: 95 })
 * if (r.ok) {
 *     try {
 *         //以{ ...process.env, ...r.env }為環境變數, 並加入r.args, 執行claude -p
 *     }
 *     finally {
 *         await r.close({ sessionId: '00000000-0000-4000-8000-000000000000' })
 *     }
 * }
 *
 */
async function openClaudeIdle(opt) {
    let rd = getOptReader('w-manage-ai openClaudeIdle', opt)
    let minUsed = rd.strictNum('minUsed', 0, { min: 0, max: 100 }, 'a number from 0 to 100')
    let maxActiveUsed = rd.strictNum('maxActiveUsed', 90, { min: 0, max: 100 }, 'a number from 0 to 100')
    let maxRuns = rd.strictInt('maxRuns', null, { min: 1 }, 'a positive integer')
    let extras = rd.strictArr('settings', [], { check: isobj, desc: 'an object' }, 'an array of settings objects').map((o, i) => takeHooks(o, `opt.settings[${i}]`))
    let funGetQuota = rd.strict('funGetQuota', getQuotaClaude, isfun, 'a function')
    let { switchLog } = readSwitchLogOpt(rd)
    let p = getClaudePaths(opt)
    let cfg = { p, minUsed, maxActiveUsed, maxRuns, funGetQuota }

    if (hasLeft(p.slotsRoot)) {
        await settleSlots(p.slotsRoot, SLOTS_WAIT_MS) //前次換新中斷而留下者先復原: 可借者可能正是該槽位
    }
    await detectExternal(p, switchLog) //先標記被切離之帳號: 其槽位之登入可能已作廢, 不可借

    for (let i = 0; i < OPEN_TRIES; i++) {
        let now = await look(p)
        if (now.reason !== undefined) {
            return no(now.reason)
        }
        let { reason, picks } = await pick(cfg, now)
        if (reason !== undefined) {
            return no(reason)
        }
        let one = await borrow(cfg, now.email, picks, await getSettingsText(p, extras))
        if (one !== null) {
            return one.reason === undefined ? opened(p, one) : no(one.reason)
        }
    }
    return no('active-unknown')
}


//opened, 已登記者之結果
function opened(p, { slot, used, id, settings }) {
    let closed = false
    let last = Promise.resolve()

    //release, 釋放登記; 設定檔刪不掉者由其後借用者再刪(見claudeBorrow之sweepBorrows)
    let release = () => {
        let code = removeBorrow(p.slotsRoot, id)
        if (code !== '') {
            throw new Error(`the borrow record could not be removed (code ${code}), please close again`)
        }
        closed = true
    }

    let run = async (o) => {
        if (closed) {
            return { moved: 0, left: 0 }
        }
        try {
            let sessionId = getOptReader('w-manage-ai close', o).strict('sessionId', '', isSessionId, 'a uuid')
            return sessionId === '' ? { moved: 0, left: 0 } : await moveSession(path.join(slot.slotDir, PROJECTS), path.join(p.configDir, PROJECTS), sessionId)
        }
        finally {
            release()
        }
    }

    //close, 逐次執行: 同時呼叫數次者, 後者等前者結束
    let close = (o) => {
        let t = last.then(() => run(o))
        last = t.catch(() => {})
        return t
    }

    return {
        ok: true,
        email: slot.email,
        used,
        env: { ...getRenewEnv(process.env, slot.slotDir, KEEP_ENV), CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' },
        args: ['--settings', settings, '--add-dir', os.homedir()],
        close,
    }
}


/**
 * 把借用另一帳號執行(見openClaudeIdle)之對話紀錄, 自各槽位移回使用中之設定資料夾, 使其可由使用中帳號續接; 供該次途中被終止而未呼叫close者補救
 *
 * 於各槽位之projects內找<sessionId>.jsonl與同名資料夾, 移至<configDir>/projects內之相同位置(資料夾不存在者建立).
 * 逐檔複製, 確認兩檔內容相同後才刪除來源. 目標已有同名檔而內容相同者只刪除來源; 內容不同者不覆寫, 來源亦留著. 符號連結與目錄連結不跟進, 亦不刪除.
 * 須於該次Claude Code結束後才呼叫: 執行中者仍在寫入其紀錄.
 *
 * @param {String} sessionId 輸入對話識別, 須為uuid
 * @param {Object} [opt={}] 輸入設定物件, 見getClaudePaths
 * @returns {Promise} 回傳Promise, resolve為{ moved, left }: moved為已移回之檔數, left為留在槽位之項目數(目標已有不同內容, 連結, 讀不到或寫不進去者), 沒找到者皆為0; reject為Error(sessionId不是uuid, 選項無效, 或槽位根列不出)
 * @example
 *
 * import w from 'w-manage-ai'
 *
 * let r = await w.restoreClaudeSession('00000000-0000-4000-8000-000000000000')
 * console.log(r.moved, r.left)
 *
 */
async function restoreClaudeSession(sessionId, opt) {
    if (!isSessionId(sessionId)) {
        throw new Error('invalid sessionId: must be a uuid')
    }
    let p = getClaudePaths(opt)
    let to = path.join(p.configDir, PROJECTS)
    let sum = { moved: 0, left: 0 }
    for (let dir of listSlotDirs(p.slotsRoot)) {
        let r = await moveSession(path.join(dir, PROJECTS), to, sessionId)
        sum.moved += r.moved
        sum.left += r.left
    }
    return sum
}


//listItems, 資料夾內之項目(Dirent陣列): 不存在者為空, 列不出者為null
function listItems(dir) {
    try {
        return fs.readdirSync(dir, { withFileTypes: true })
    }
    catch (err) {
        return err.code === 'ENOENT' ? [] : null
    }
}


//lstatOf, 項目本身之狀態(不跟進連結), 不存在者為null, 讀不到者拋錯
function lstatOf(fp) {
    try {
        return fs.lstatSync(fp)
    }
    catch (err) {
        if (err.code === 'ENOENT') {
            return null
        }
        throw err
    }
}


//isLink, 路徑本身是否為連結; 不存在或讀不到者為否(其後列出時再判)
function isLink(fp) {
    try {
        return lstatOf(fp)?.isSymbolicLink() === true
    }
    catch (err) {
        return false
    }
}


//moveSession, 把一個對話之紀錄自from移至to(皆為projects夾), 規則見restoreClaudeSession; from或其專案夾為連結者不跟進. 不拋錯, 移不了者計入left
async function moveSession(from, to, id) {
    let sum = { moved: 0, left: 0 }
    let names = [`${id}.jsonl`, id].map((n) => n.toLowerCase())
    let projects = isLink(from) ? [] : listItems(from)
    if (projects === null) {
        return { moved: 0, left: 1 }
    }
    for (let d of projects.filter((x) => x.isDirectory())) {
        let items = listItems(path.join(from, d.name))
        if (items === null) {
            sum.left++ //列不出者不知其內有無該對話
            continue
        }
        for (let item of items.filter((x) => names.includes(x.name.toLowerCase()))) {
            await moveItem(path.join(from, d.name, item.name), path.join(to, d.name, item.name), item, sum)
        }
    }
    return sum
}


//moveItem, 移動一個檔案, 或一個資料夾之內容(移完而已空者移除該夾); item為其Dirent, 結果計入sum
async function moveItem(src, dst, item, sum) {
    if (item.isDirectory()) {
        let items = listItems(src)
        if (items === null) {
            sum.left++
            return
        }
        for (let x of items) {
            await moveItem(path.join(src, x.name), path.join(dst, x.name), x, sum)
        }
        try {
            fs.rmdirSync(src)
        }
        catch (err) {
            //尚有未移走者
        }
        return
    }
    let state = item.isFile() ? await moveFile(src, dst) : 'left'
    if (state !== '') {
        sum[state]++
    }
}


//moveFile, 移動一個檔案: 回傳'moved', 'left', 或''(其間已不存在, 如另一方同時移回)
async function moveFile(src, dst) {
    try {
        let st = lstatOf(src)
        if (st === null) {
            return ''
        }
        let sha256 = await hashOf(src)
        if (lstatOf(dst) === null) {
            let r = fsCopyFileSafe(src, dst, { expected: { sha256, size: st.size } })
            if (r.error) {
                return 'left'
            }
            fs.utimesSync(dst, st.atime, st.mtime) //claude --continue依修改時間取最近之對話
        }
        //目標即來源本身(經連結或硬連結)者不刪; 複製期間來源又有寫入者, 兩檔內容即不同
        if (fsIsSameFile(src, dst, { whenUnknown: true }) || await hashOf(dst) !== await hashOf(src)) {
            return 'left'
        }
        return fsDeleteFileSafe(src, { retries: 10 }).error ? 'left' : 'moved'
    }
    catch (err) {
        return 'left'
    }
}


let hashOf = (fp) => fsGetFileHash(fp, { type: 'sha256' })


export { openClaudeIdle, restoreClaudeSession }
