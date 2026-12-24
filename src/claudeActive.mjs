import fs from 'fs'
import path from 'path'
import isestr from 'wsemi/src/isestr.mjs'
import isobj from 'wsemi/src/isobj.mjs'
import genID from 'wsemi/src/genID.mjs'
import { withDirLocks, lockNotes } from './dirLock.mjs'
import { readJsonFile, writeTextAtomic, getCredInfo, isEmail, normEmail, slotDirOf, readSlot } from './claudeStore.mjs'


//偵測未經本套件之帳號切換(VS Code擴充功能或/login): 本套件每次切換後記下使用中帳號(<槽位根>/_active.json, 依憑證檔路徑分筆); 之後claudeList、claudeSwitch、claudeRotate、claudeCapture發現使用中帳號與紀錄不符,
//即把紀錄中之先前帳號槽位標記「可能過期」(meta.json之stale): 該帳號最新之權杖未寫回槽位, 舊refresh token可能已失效. claudeCapture、claudeLogin或本套件切換時寫回該帳號(重寫槽位)即清除
//只比對帳號識別(accountUuid、email)與時間(紀錄之at、槽位之source與savedAt), 不讀權杖內容


let fpRecords = (p) => path.join(p.slotsRoot, '_active.json')


//recordKey, 紀錄之鍵: 憑證檔路徑(Windows不分大小寫)
let recordKey = (p) => {
    let k = path.resolve(p.credPath)
    return process.platform === 'win32' ? k.toLowerCase() : k
}


let recordLock = (p) => [{ dir: path.join(p.slotsRoot, '_active.lock'), staleMs: 10000 }]


//identityOf, 使用中帳號之識別; 憑證與帳號資訊不屬同一帳號或缺一者回null(不判定)
function identityOf(live) {
    if (!live.cred || !live.oauthAccount || !isEmail(live.oauthAccount.emailAddress)) {
        return null
    }
    let info = getCredInfo(live.cred.json)
    let uuid = isestr(live.oauthAccount.accountUuid) ? live.oauthAccount.accountUuid : ''
    if (info.accountUuid && uuid !== '' && info.accountUuid !== uuid) {
        return null
    }
    return { email: normEmail(live.oauthAccount.emailAddress), accountUuid: info.accountUuid || uuid }
}


let sameIdentity = (rec, id) => (rec.accountUuid && id.accountUuid ? rec.accountUuid === id.accountUuid : rec.email === id.email)


let isRec = (r) => isobj(r) && isEmail(r.email) && isestr(r.at)


//readRecords, 讀取全部紀錄; 不存在為空; 毀損者回corrupt(由呼叫端記警告後重建), 讀不到者拋錯(本次不判定, 不覆寫)
async function readRecords(p) {
    let r = null
    try {
        r = await readJsonFile(fpRecords(p))
    }
    catch (err) {
        if (/^can not parse /.test(err.message)) {
            return { records: {}, corrupt: true }
        }
        throw err
    }
    if (r === null) {
        return { records: {}, corrupt: false }
    }
    return isobj(r.json) ? { records: r.json, corrupt: false } : { records: {}, corrupt: true }
}


//readRecord, 本憑證檔之紀錄{ email, accountUuid, at, id }, 沒有或內容毀損者為null, 存在而讀不到者拋錯(由呼叫端定其處置)
async function readRecord(p) {
    let { records } = await readRecords(p)
    let rec = records[recordKey(p)]
    return isRec(rec) ? rec : null
}


//toRecord, 一筆新紀錄; id為每次寫入皆不同之隨機識別, 供辨認紀錄其後是否更新過: 時刻不足以辨認(同一毫秒內寫兩次, 或時鐘回調後恰為同一時刻)
let toRecord = (id, now) => ({ email: id.email, accountUuid: id.accountUuid, at: new Date(now).toISOString(), id: genID(16) })


//stampOf, 紀錄之識別: 其id, 沒有者(1.0.23以前所寫)為時刻原字串; 沒有紀錄(null)為''
let stampOf = (rec) => (rec === null ? '' : (isestr(rec.id) ? rec.id : rec.at))


//isRenewed, 現有之紀錄是否已不是識別為stamp之那一筆(即其後更新過); 沒有紀錄或讀不到(null)者無從得知, 為否
let isRenewed = (rec, stamp) => rec !== null && stampOf(rec) !== stamp


let writeRecords = (p, records) => writeTextAtomic(fpRecords(p), JSON.stringify(records, null, 2))


//needsDetect, 是否需要在鎖內判定(無紀錄、紀錄毀損、或使用中帳號與紀錄不符); 不寫任何檔; 槽位根目錄不存在(尚無任何槽位)者不判定, 不為此建立資料夾
async function needsDetect(p, live) {
    let id = identityOf(live)
    if (id === null || !fs.existsSync(p.slotsRoot)) {
        return false
    }
    let { records, corrupt } = await readRecords(p)
    let rec = records[recordKey(p)]
    return corrupt || !isRec(rec) || !sameIdentity(rec, id)
}


//markStale, 標記先前使用中帳號之槽位; 槽位不存在者略過; 紀錄之後才以claudeLogin寫入之槽位(另一次登入之權杖, 不受本次切換影響)不標記; 回傳已標記之email或''
//keepSavedOut為true者, 紀錄當下或之後由本套件寫回之槽位(source為'switch-out')亦不標記
async function markStale(p, rec, now, keepSavedOut) {
    let dir = slotDirOf(p.slotsRoot, rec.email)
    let slot = await readSlot(dir)
    if (!slot) {
        return ''
    }
    let meta = isobj(slot.meta) ? slot.meta : {}
    if (meta.source === 'login' && Date.parse(meta.savedAt) > Date.parse(rec.at)) {
        return ''
    }
    if (keepSavedOut && meta.source === 'switch-out' && Date.parse(meta.savedAt) >= Date.parse(rec.at)) {
        return ''
    }
    writeTextAtomic(path.join(dir, 'meta.json'), JSON.stringify({ ...meta, stale: true, staleAt: new Date(now).toISOString() }, null, 2))
    return normEmail(rec.email)
}


//detectSwitch, 判定並更新紀錄(呼叫端須持有Claude Code之憑證鎖與設定鎖, live為鎖內所讀): 使用中帳號與紀錄不符者先標記先前帳號槽位, 再更新紀錄(標記失敗即拋錯且不更新, 下次再判)
//opt.keepSavedOut, 供switchClaude補寫全域設定之帳號資訊後使用: 該不一致多為本套件前一次切換未完成所致, 其步驟1已把先前帳號之最新憑證寫回槽位, 該槽位不算過期; 並一律更新紀錄之時刻(未完成之切換至此了結, 標記刪不掉者憑此作廢, 見claudeOwner之readMarker)
//opt.left, 已作廢而目標憑證確已寫入之標記{ email: 其to, at, record }(見claudeOwner), 無則為null; 其後使用中者即該帳號, 紀錄自留下標記起未更新過者(見isRenewed)尚未記到: 被切離者改以它為準(與使用中帳號相同者不標記), 紀錄中之帳號比照keepSavedOut
//回傳{ judged: 是否已判定, marked: 已標記之email陣列, warnings }; 使用中帳號不可辨者不判定
async function detectSwitch(p, live, { now = Date.now(), keepSavedOut = false, left = null } = {}) {
    let id = identityOf(live)
    let out = { judged: false, marked: [], warnings: [] }
    if (id === null || !fs.existsSync(p.slotsRoot)) {
        return out
    }
    let r = await withDirLocks(recordLock(p), async () => {
        let { records, corrupt } = await readRecords(p)
        if (corrupt) {
            out.warnings.push('active account record was unreadable, rebuilt (a switch made outside this package before now cannot be detected)')
        }
        let rec = records[recordKey(p)]
        let cut = left !== null && !isRenewed(isRec(rec) ? rec : null, left.record) ? left : null
        let marks = []
        if (cut !== null && cut.email !== id.email) {
            marks.push([cut, false])
        }
        if (isRec(rec) && !sameIdentity(rec, id) && !marks.some(([e]) => e.email === normEmail(rec.email))) {
            marks.push([rec, keepSavedOut || cut !== null])
        }
        for (let [prev, keep] of marks) {
            let email = await markStale(p, prev, now, keep)
            if (email !== '') {
                out.marked.push(email)
            }
        }
        if (corrupt || !isRec(rec) || !sameIdentity(rec, id) || cut !== null || keepSavedOut) {
            records[recordKey(p)] = toRecord(id, now)
            writeRecords(p, records)
        }
        out.judged = true
    })
    out.warnings.push(...lockNotes({ compromised: [], left: r.left }))
    return out
}


//recordSwitch, 本套件切換後記下使用中帳號(呼叫端須持有Claude Code之鎖); 回傳警告陣列
async function recordSwitch(p, id, now = Date.now()) {
    let r = await withDirLocks(recordLock(p), async () => {
        let { records } = await readRecords(p)
        records[recordKey(p)] = toRecord({ email: normEmail(id.email), accountUuid: id.accountUuid || '' }, now)
        writeRecords(p, records)
    })
    return lockNotes({ compromised: [], left: r.left })
}


//isStale, 槽位是否標記可能過期
let isStale = (slot) => isobj(slot.meta) && slot.meta.stale === true


//STALE_REMEDY, 可能過期槽位之處置(命令列顯示用)
let STALE_REMEDY = '該帳號曾被本套件以外之方式(擴充功能或/login)切離, 槽位之權杖可能已失效; 請使用者重新登入該帳號(node claudeLogin.mjs <email>), 或於該帳號使用中時執行 node claudeCapture.mjs'


export { recordKey, readRecord, stampOf, isRenewed, identityOf, needsDetect, detectSwitch, recordSwitch, isStale, STALE_REMEDY }
