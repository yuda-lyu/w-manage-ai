import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import delay from 'wsemi/src/delay.mjs'
import isPidAlive from 'wsemi/src/isPidAlive.mjs'
import isPlainObj from 'wsemi/src/isPlainObj.mjs'
import { DONE_KEEP_MS, TARGET_ALL, EventError, chkTarget, isEventId, isEventShape, writeFileAtomic, readJsonState } from './eventCommon.mjs'
import { closedBefore } from './eventOwner.mjs'


//本機事件之收件匣: <事件根>/inbox/<對象>/<id>.json(寫入以暫存名再改名), _done/(已確認, 保留7天), _notified.json(各事件上次通知時間); 以及對象鎖與交接請求
//同一收件匣有兩個寫入者: 中樞(代收)與該對象之接收端


//writeInbox, 事件寫入收件匣(暫存名再改名); 回傳'new'(新寫入)、'dup'(收件匣已有同id, 不覆寫)、'done-already'(_done/已有同id, 不再通知)、'closed'(事件早於對象最後一次--close-target釋放, 不寫入); 寫入失敗拋出原錯誤(呼叫端不得確認)
function writeInbox(paths, target, ev) {
    chkTarget(target)
    if (!isEventShape(ev)) {
        throw new EventError('EVENT_INVALID', '事件不合格式, 不寫入收件匣')
    }
    let dir = paths.inboxDir(target)
    let fp = path.join(dir, `${ev.id}.json`)
    let done = path.join(paths.doneDir(target), `${ev.id}.json`)
    if (fs.existsSync(done)) {
        return 'done-already'
    }
    let closed = 0
    try {
        closed = closedBefore(paths, target)
    }
    catch (err) {
        //釋放紀錄毀損或讀不到者照常寫入(不寫會遺失事件); 是否早於釋放於交付時(dueEvents)再核對
    }
    if (Date.parse(ev.time) <= closed) {
        return 'closed'
    }
    if (fs.existsSync(fp)) {
        return 'dup'
    }
    fs.mkdirSync(dir, { recursive: true })
    try {
        writeFileAtomic(fp, JSON.stringify(ev))
    }
    catch (err) {
        //另一寫入者同時寫入同一事件(Windows上改名取代開啟中之檔會失敗): 檔已在即視為重複
        if (fs.existsSync(fp)) {
            return 'dup'
        }
        throw err
    }
    //寫入期間另一寫入者可能已寫入同一事件且已被確認(確認即移入_done/): 改名後再核對一次, 已確認者不留在收件匣
    if (fs.existsSync(done)) {
        try {
            fs.rmSync(fp, { force: true })
        }
        catch (err) {
            //刪不掉時留待下次確認
        }
        return 'done-already'
    }
    return 'new'
}


//listInboxIds, 列出收件匣內之事件檔(<id>.json; 略過以_或.起首之檔與寫入中之暫存檔)之id; 收件匣不存在者為空, 讀不到者拋EVENT_IO(不得當成沒有事件)
function listInboxIds(paths, target) {
    let names = []
    try {
        names = fs.readdirSync(paths.inboxDir(target))
    }
    catch (err) {
        if (err.code !== 'ENOENT') {
            throw new EventError('EVENT_IO', `對象 ${target} 之收件匣讀不到(code ${err.code})`)
        }
    }
    return names.filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5)).filter((id) => isEventId(id))
}


//listInbox, 列出收件匣內之事件(依time、id排序); 單一事件檔不存在(剛被確認)、毀損或讀不到者略過該則(檔案不動, 讀不到者於下次核對時再列)
function listInbox(paths, target) {
    chkTarget(target)
    let dir = paths.inboxDir(target)
    let list = []
    for (let id of listInboxIds(paths, target)) {
        let r = readJsonState(path.join(dir, `${id}.json`), (v) => isEventShape(v) && v.id === id)
        if (r.state === 'ok') {
            list.push(r.value)
        }
    }
    list.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    return list
}


//readNotified, 讀各事件上次通知之毫秒時間戳({ id: ms }); 不存在或毀損者為空(事件至多再通知一次); 讀不到者拋EVENT_IO(當成空會使全部事件重複通知, 且其後之存檔會覆寫掉原紀錄)
function readNotified(paths, target) {
    let r = readJsonState(paths.notifiedFile(target), isPlainObj)
    if (r.state === 'unreadable') {
        throw new EventError('EVENT_IO', `對象 ${target} 之已通知紀錄讀不到(code ${r.code})`)
    }
    return r.value ?? {}
}


/**
 * 取得該對象目前應通知之事件: 從未通知者, 以及通知後已逾remindMs仍未確認者(reminder為true)
 *
 * @param {Object} paths 輸入getEventPaths之結果
 * @param {String} target 輸入對象名
 * @param {Object} opt 輸入{ remindMs, now }; remindMs為0表示每次皆再通知
 * @returns {Array} 回傳[{ ev, reminder }]; 收件匣、已通知紀錄或釋放紀錄讀不到者拋EVENT_IO(無從判定何者應通知)
 */
function dueEvents(paths, target, { remindMs, now }) {
    let notified = readNotified(paths, target)
    let closed = closedBefore(paths, target)
    let list = []
    for (let ev of listInbox(paths, target)) {
        //只交付本對象與廣播者(僅大小寫不同之對象名於Windows上共用收件匣夾); 釋放前發布者(寫入與釋放交錯而落檔)不交給新擁有者
        if ((ev.target !== target && ev.target !== TARGET_ALL) || Date.parse(ev.time) <= closed) {
            continue
        }
        let t = notified[ev.id]
        if (typeof t !== 'number') {
            list.push({ ev, reminder: false })
        }
        else if (now - t >= remindMs) {
            list.push({ ev, reminder: true })
        }
    }
    return list
}


//markNotified, 記錄已通知(同時清掉收件匣已無對應事件檔者之記錄); 既有紀錄讀不到者拋EVENT_IO而不寫
function markNotified(paths, target, ids, now) {
    let present = new Set(listInboxIds(paths, target))
    let o = readNotified(paths, target)
    let next = {}
    for (let [k, v] of Object.entries(o)) {
        if (present.has(k) && typeof v === 'number') {
            next[k] = v
        }
    }
    for (let id of ids) {
        next[id] = now
    }
    fs.mkdirSync(paths.inboxDir(target), { recursive: true })
    writeFileAtomic(paths.notifiedFile(target), JSON.stringify(next))
}


/**
 * 確認事件已處理: 自收件匣移入_done/
 *
 * @param {Object} paths 輸入getEventPaths之結果
 * @param {String} target 輸入對象名
 * @param {Array} ids 輸入事件id陣列
 * @returns {Object} 回傳{ acked, already, missing }(已移入、先前已確認、查無之id陣列)
 */
function ackInbox(paths, target, ids) {
    chkTarget(target)
    let acked = []
    let already = []
    let missing = []
    for (let id of ids) {
        if (!isEventId(id)) {
            throw new EventError('EVENT_INVALID', 'id須為英數、底線、連字號組成之1至128字元, 且以英數起首')
        }
        let src = path.join(paths.inboxDir(target), `${id}.json`)
        let dst = path.join(paths.doneDir(target), `${id}.json`)
        if (fs.existsSync(src)) {
            fs.mkdirSync(paths.doneDir(target), { recursive: true })
            fs.renameSync(src, dst)
            try {
                //改名不改修改時間: 保留期間自確認時起算, 不自事件寫入收件匣時起算(久未確認之事件確認後不致於下次清除即被刪)
                let d = new Date()
                fs.utimesSync(dst, d, d)
            }
            catch (err) {
                //無法更新修改時間時照常確認(只影響保留期間之起算)
            }
            acked.push(id)
        }
        else if (fs.existsSync(dst)) {
            already.push(id)
        }
        else {
            missing.push(id)
        }
    }
    return { acked, already, missing }
}


/**
 * 清除各對象_done/內逾保留期間(預設7天, 以檔案修改時間計)之檔; 於接收端啟動時執行
 *
 * @param {Object} paths 輸入getEventPaths之結果
 * @param {Object} [opt={}] 輸入{ now, keepMs }
 * @returns {Number} 回傳清除之檔數
 */
function cleanDone(paths, { now = Date.now(), keepMs = DONE_KEEP_MS } = {}) {
    let n = 0
    let targets = []
    try {
        targets = fs.readdirSync(paths.inboxRoot)
    }
    catch (err) {
        return 0
    }
    for (let t of targets) {
        let dir = path.join(paths.inboxRoot, t, '_done')
        let names = []
        try {
            names = fs.readdirSync(dir)
        }
        catch (err) {
            continue
        }
        for (let name of names) {
            let fp = path.join(dir, name)
            try {
                if (now - fs.statSync(fp).mtimeMs > keepMs) {
                    fs.rmSync(fp, { force: true })
                    n++
                }
            }
            catch (err) {
                //單檔無法查詢或刪除時略過, 下次啟動再試
            }
        }
    }
    return n
}


/**
 * 取得對象鎖(同一對象同時只容一個接收端): 以「排他建立之鎖檔」互斥, 內含pid與持有者識別, 持有期間定時更新鎖檔時間;
 * 持有者行程已不存在, 或鎖檔逾staleMs未更新者視為殘留, 可被後到者接手(先改名移開再核對, 避免誤刪他方新建之鎖)
 *
 * 持有期間每次更新前先讀鎖檔: 屬他人或已不存在者立即判定被接手; 讀不到或毀損者先當成一時占用, 連續達staleMs之一半仍未能確認並更新才判定
 * (他方須待鎖檔逾staleMs未更新才能接手, 故以其半為限, 早於他方接手而判定)
 *
 * 更新間隔之實際值取heartbeatMs與staleMs三分之一之較小者(至少1毫秒): 間隔長於殘留判定者, 存活之持有者會被視為殘留而遭接手
 *
 * @param {Object} paths 輸入getEventPaths之結果
 * @param {String} target 輸入對象名
 * @param {Object} [opt={}] 輸入{ role, staleMs=30000, heartbeatMs=5000, onHandover }; onHandover為他接收端要求交接時(心跳發現交接請求指向本持有者且請求行程存活)呼叫一次之函數
 * @returns {Object} 回傳{ busy: true, holder }或{ busy: false, release(), isCompromised() }
 */
function acquireTargetLock(paths, target, { role = 'wait', staleMs = 30000, heartbeatMs = 5000, onHandover } = {}) {
    chkTarget(target)
    let fp = paths.lockFile(target)
    fs.mkdirSync(path.dirname(fp), { recursive: true })
    let owner = crypto.randomBytes(8).toString('hex')
    let body = JSON.stringify({ pid: process.pid, owner, role, startedAt: Date.now() })

    //readHolder, 鎖檔現況{ st, o }; o為持有者紀錄, 讀不到或毀損(含剛建立而未寫完)者為null; 查詢不了者回null(只會再試建立, 不移開鎖檔)
    let readHolder = () => {
        try {
            return { st: fs.statSync(fp), o: readJsonState(fp, isPlainObj).value }
        }
        catch (err) {
            return null
        }
    }

    //isSameLock, 移開之檔是否即判定為殘留時所見者: 兩次皆讀得到內容者比對持有者識別, 否則比對檔案識別與修改時間(改名不改此二者)
    let isSameLock = (h, moved) => {
        let o2 = readJsonState(moved, isPlainObj).value
        if (h.o !== null && o2 !== null) {
            return o2.owner === h.o.owner
        }
        let st2 = fs.statSync(moved)
        return st2.ino === h.st.ino && st2.mtimeMs === h.st.mtimeMs
    }

    let acquired = false
    for (let attempt = 0; attempt < 8 && !acquired; attempt++) {
        try {
            let fd = fs.openSync(fp, 'wx')
            try {
                fs.writeSync(fd, body)
            }
            finally {
                fs.closeSync(fd)
            }
            acquired = true
            break
        }
        catch (err) {
            if (!['EEXIST', 'EPERM', 'EBUSY', 'EACCES'].includes(err.code)) {
                throw new EventError('EVENT_IO', `無法建立對象鎖(code ${err.code})`)
            }
        }
        let h = readHolder()
        if (h === null) {
            continue //剛好被釋放
        }
        let fresh = Date.now() - h.st.mtimeMs <= staleMs
        let alive = h.o !== null ? isPidAlive(h.o.pid) : fresh //內容讀不到或毀損者(含剛建立中)只依時間
        if (alive && fresh) {
            return { busy: true, holder: h.o }
        }
        //殘留: 改名移開(僅一方成功), 核對移開者即所見之殘留鎖, 否則(移到了他方新建之鎖)放回
        let moved = `${fp}.stale-${crypto.randomBytes(4).toString('hex')}`
        try {
            fs.renameSync(fp, moved)
        }
        catch (err) {
            continue
        }
        if (isSameLock(h, moved)) {
            fs.rmSync(moved, { force: true })
        }
        else {
            try {
                fs.linkSync(moved, fp)
            }
            catch (err) {
                //已有新鎖(放回失敗): 該持有者之心跳會發現鎖檔被換而停止
            }
            fs.rmSync(moved, { force: true })
        }
    }
    if (!acquired) {
        return { busy: true, holder: null }
    }

    //beat, 核對鎖檔仍為自己並更新其時間: 回傳'kept'(已更新)、'lost'(屬他人或已不存在)或'unsure'(讀不到、毀損或更新不了)
    let beat = () => {
        let r = readJsonState(fp, isPlainObj)
        if (r.state === 'missing' || (r.state === 'ok' && r.value.owner !== owner)) {
            return 'lost'
        }
        if (r.state !== 'ok') {
            return 'unsure'
        }
        try {
            let now = new Date()
            fs.utimesSync(fp, now, now)
            return 'kept'
        }
        catch (err) {
            return err.code === 'ENOENT' ? 'lost' : 'unsure'
        }
    }

    let compromised = false
    let handed = false
    let keptAt = Date.now()
    let timer = setInterval(() => {
        let state = beat()
        if (state === 'kept') {
            keptAt = Date.now()
        }
        if (state === 'lost' || Date.now() - keptAt >= staleMs / 2) {
            compromised = true
            clearInterval(timer)
            return
        }
        if (onHandover !== undefined && !handed) {
            //交接請求不存在、毀損或讀不到者本次不交接, 下次心跳再看
            let q = readJsonState(paths.handoverFile(target), isPlainObj)
            if (q.state === 'ok' && q.value.holder === owner && isPidAlive(q.value.by)) {
                handed = true
                onHandover()
            }
        }
    }, Math.max(1, Math.min(heartbeatMs, Math.floor(staleMs / 3))))
    if (timer.unref) {
        timer.unref()
    }
    let released = false
    return {
        busy: false,
        isCompromised: () => compromised,
        release: () => {
            if (released) {
                return
            }
            released = true
            clearInterval(timer)
            //只刪確認屬自己者; 讀不到或毀損者不刪(可能已屬他人), 留待殘留判定
            let r = readJsonState(fp, isPlainObj)
            if (r.state === 'ok' && r.value.owner === owner) {
                try {
                    fs.rmSync(fp, { force: true })
                }
                catch (err) {
                    //刪不掉時留待殘留判定
                }
            }
        },
    }
}


/**
 * 取得對象鎖, 有存活之持有者時寫交接請求(<鎖根>/<對象>.handover)請其自行結束, 持有者於心跳時看到即結束並釋放(不殺行程); 逾timeoutMs仍未取得者回傳busy(持有者可能為不支援交接之舊版)
 *
 * @param {Object} paths 輸入getEventPaths之結果
 * @param {String} target 輸入對象名
 * @param {Object} [opt={}] 輸入同acquireTargetLock
 * @param {Object} [o={}] 輸入{ timeoutMs=10000, pollMs=200, canAsk }; canAsk回false時不再要求持有者交接(例如對象已屬他專案)
 * @returns {Promise} 回傳Promise, resolve同acquireTargetLock
 */
async function acquireTargetLockHandover(paths, target, opt = {}, { timeoutMs = 10000, pollMs = 200, canAsk = () => true } = {}) {
    let fp = paths.handoverFile(target)
    let asked = ''
    let deadline = Date.now() + timeoutMs
    let lock = acquireTargetLock(paths, target, opt)
    while (lock.busy && Date.now() < deadline && canAsk()) {
        let holder = lock.holder && typeof lock.holder.owner === 'string' ? lock.holder.owner : ''
        if (holder !== '' && holder !== asked) {
            writeFileAtomic(fp, JSON.stringify({ holder, by: process.pid, at: Date.now() }))
            asked = holder
        }
        await delay(pollMs)
        lock = acquireTargetLock(paths, target, opt)
    }
    if (asked !== '') {
        //只刪確認屬自己之請求; 讀不到或毀損者不刪(可能為他方之請求)
        let q = readJsonState(fp, isPlainObj)
        if (q.state === 'ok' && q.value.holder === asked && q.value.by === process.pid) {
            try {
                fs.rmSync(fp, { force: true })
            }
            catch (err) {
                //刪不掉之請求指向已結束之持有者識別, 不影響後續持有者
            }
        }
    }
    return lock
}


export { writeInbox, listInbox, readNotified, dueEvents, markNotified, ackInbox, cleanDone, acquireTargetLock, acquireTargetLockHandover }
