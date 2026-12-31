import fs from 'fs'
import path from 'path'
import isestr from 'wsemi/src/isestr.mjs'
import isobj from 'wsemi/src/isobj.mjs'
import genID from 'wsemi/src/genID.mjs'
import { withDirLocks, lockNotes } from './dirLock.mjs'
import { readJsonFile, writeTextAtomic, getCredInfo, isEmail, hasProfile, isSameId, normEmail, readSlotFile, isBlank, isBadName } from './claudeStore.mjs'
import { nameOf, scanSlots, isProfileOf, accountOf } from './claudeSlots.mjs'


//偵測未經本套件之帳號切換(VS Code擴充功能或/login): 本套件每次切換後記下使用中帳號(<槽位根>/_active.json, 依憑證檔路徑分筆); 之後claudeList、claudeSwitch、claudeRotate、claudeCapture發現使用中帳號與紀錄不符,
//即把紀錄中之先前帳號槽位標記「可能過期」(meta.json之stale): 該帳號最新之權杖未寫回槽位, 舊refresh token可能已失效. claudeCapture、claudeLogin或本套件切換時寫回該帳號(重寫槽位)即清除
//只比對帳號識別(accountUuid、email)與時間(紀錄之at、槽位之source與savedAt), 不讀權杖內容. 全域設定仍記先前帳號而使用中憑證經查證已屬另一帳號者, 比對不出, 由查得者標記(見markLeft)
//紀錄之email為全域設定所記者(帳號現在之email), 其所指之槽位一律經claudeSlots之判定取得(見profileOf), 不以之為夾名


let fpRecords = (p) => path.join(p.slotsRoot, '_active.json')


//recordKey, 紀錄之鍵: 憑證檔路徑(Windows不分大小寫)
let recordKey = (p) => {
    let k = path.resolve(p.credPath)
    return process.platform === 'win32' ? k.toLowerCase() : k
}


let recordLock = (p) => [{ dir: path.join(p.slotsRoot, '_active.lock'), staleMs: 10000 }]


//identityOf, 使用中帳號之識別; 憑證與帳號資訊不屬同一帳號或缺一者回null(不判定)
function identityOf(live) {
    if (!live.cred || !hasProfile(live.oauthAccount)) {
        return null
    }
    let info = getCredInfo(live.cred.json)
    let uuid = isestr(live.oauthAccount.accountUuid) ? live.oauthAccount.accountUuid : ''
    if (info.accountUuid && uuid !== '' && info.accountUuid !== uuid) {
        return null
    }
    return { email: normEmail(live.oauthAccount.emailAddress), accountUuid: info.accountUuid || uuid }
}


//profileOf, 一筆紀錄所記之帳號(同帳號資訊之形式, 供claudeSlots之判定使用)
let profileOf = (rec) => ({ emailAddress: rec.email, accountUuid: rec.accountUuid })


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
    return corrupt || !isRec(rec) || !isSameId(rec, id)
}


//KEPT_MARGIN_MS, 維持登入所存回之槽位, 其access token距到期逾此毫秒者視為切離當下之最新憑證; 前提為Claude Code不早於到期前此毫秒換新(未實測)
let KEPT_MARGIN_MS = 600000


//isVerified, 槽位是否於紀錄之後由維持登入(claudeKeep)存回, 或核對為與使用中憑證相同(皆記為source: 'keep')
let isVerified = (meta, rec) => meta.source === 'keep' && Date.parse(meta.savedAt) >= Date.parse(rec.at)


//isKeptFresh, 槽位是否於紀錄之後核對為最新(isVerified), 且其後Claude Code尚不致換新: 切離時之最新憑證即在槽位, 不算過期
let isKeptFresh = (slot, rec, now) => {
    let { expiresAt } = getCredInfo(slot.cred)
    return isVerified(slot.meta, rec) && expiresAt !== null && expiresAt > now + KEPT_MARGIN_MS
}


let writeMeta = (dir, meta) => writeTextAtomic(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2))


let writeStale = (dir, meta, now) => writeMeta(dir, { ...meta, stale: true, staleAt: new Date(now).toISOString() })


//judgeLeft, 紀錄(rec)所記之帳號已被切離時, 其槽位所存是否即切離當下之最新憑證: 'latest'(是, 不標記)、'fresh'(依現在之時刻判定為是, 見isKeptFresh)或'stale'(無從得知, 應標記可能過期)
//'latest'者: 紀錄之後才以claudeLogin寫入(另一次登入之權杖, 不受本次切離影響)或由維持登入換新(source為'renew': 權杖由槽位自己換得); 已就同一筆紀錄判定過為'fresh'者(keptFor, 見markLeft);
//keepSavedOut為true時另含紀錄當下或之後由本套件寫回者(source為'switch-out')
function judgeLeft({ cred, meta }, rec, now, keepSavedOut) {
    let savedAt = Date.parse(meta.savedAt)
    let at = Date.parse(rec.at)
    if ((['login', 'renew'].includes(meta.source) && savedAt > at) || (keepSavedOut && meta.source === 'switch-out' && savedAt >= at) || meta.keptFor === stampOf(rec)) {
        return 'latest'
    }
    return isKeptFresh({ cred, meta }, rec, now) ? 'fresh' : 'stale'
}


//markStale, 標記先前使用中帳號之槽位(slot, 見judgeLeft); 讀不到或有憑證而沒有可用之帳號資訊者拋錯(帶file); 回傳已標記之帳號陣列
function markStale(slot, rec, now, keepSavedOut) {
    if (slot.err) {
        throw slot.err
    }
    if (judgeLeft(slot, rec, now, keepSavedOut) !== 'stale') {
        return []
    }
    writeStale(slot.slotDir, slot.meta, now)
    return [slot.email]
}


//markUnread, 供切換使用(opt.force): 標記先前帳號之槽位(slot)失敗(err)者一律不中止切換, 因其後紀錄即更新為切換之目標, 不會再判. 槽位讀不到或不完整(只有讀取之錯誤帶file)而無從判定是否為最新者一律標記, meta.json亦讀不到者重建之
//寫不進去者只警告(指名該帳號與處置)並列於unmarked: 切換之目標正是該帳號者, 呼叫端比照已標記者拒絕
async function markUnread({ slotDir, email }, now, err) {
    let cause = err
    if (isestr(err.file)) {
        let m = await readSlotFile(slotDir, 'meta.json').catch(() => null)
        try {
            writeStale(slotDir, m === null ? { email } : m.json, now)
            return { marked: [email], unmarked: [], warnings: [] }
        }
        catch (errWrite) {
            cause = errWrite
        }
    }
    return { marked: [], unmarked: [email], warnings: [`the slot of ${email} can not be read or marked as possibly stale (code ${cause.code ?? 'unknown'}), sign it in again (claudeLogin) before using it`] }
}


//detectSwitch, 判定並更新紀錄(呼叫端須持有Claude Code之憑證鎖與設定鎖, live為鎖內所讀): 使用中帳號與紀錄不符者先標記先前帳號槽位, 再更新紀錄(標記失敗即拋錯且不更新, 下次再判)
//opt.force, 供switchClaude使用: 標記失敗者不中止切換, 見markUnread
//opt.keepSavedOut, 供switchClaude補寫全域設定之帳號資訊後使用: 該不一致多為本套件前一次切換未完成所致, 其步驟1已把先前帳號之最新憑證寫回槽位, 該槽位不算過期; 並一律更新紀錄之時刻(未完成之切換至此了結, 標記刪不掉者憑此作廢, 見claudeOwner之readMarker)
//opt.left, 已作廢而目標憑證確已寫入之標記{ email: 其to(槽位夾名), at, record }(見claudeOwner), 無則為null; 其後使用中者即該帳號, 紀錄自留下標記起未更新過者(見isRenewed)尚未記到: 被切離者改以它為準(與使用中帳號相同者不標記), 紀錄中之帳號比照keepSavedOut
//沒有槽位(含內容全空, 見isBlank)之帳號不標記
//回傳{ judged: 是否已判定, marked: 已標記之email陣列, unmarked: 應標記而標記不了之email陣列(只有force者), warnings }; 使用中帳號不可辨者不判定
async function detectSwitch(p, live, { now = Date.now(), keepSavedOut = false, left = null, force = false } = {}) {
    let id = identityOf(live)
    let out = { judged: false, marked: [], unmarked: [], warnings: [] }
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
        let isMoved = isRec(rec) && !isSameId(rec, id)
        let slots = cut !== null || isMoved ? await scanSlots(p.slotsRoot) : []
        let marks = [] //[槽位, 判定所據(紀錄或標記), keepSavedOut]
        if (cut !== null && cut.email !== accountOf(live, slots).email) {
            marks.push([slots.find((s) => nameOf(s) === cut.email && !isBlank(s)) ?? null, cut, false])
        }
        if (isMoved) {
            let { slot } = accountOf({ oauthAccount: profileOf(rec) }, slots)
            marks.push(...(marks.some(([s]) => s === slot) ? [] : [[slot, rec, keepSavedOut || cut !== null]]))
        }
        for (let [slot, prev, keep] of marks.filter(([s]) => s !== null)) {
            try {
                out.marked.push(...markStale(slot, prev, now, keep))
            }
            catch (err) {
                if (!force) {
                    throw err
                }
                let r1 = await markUnread(slot, now, err)
                out.marked.push(...r1.marked)
                out.unmarked.push(...r1.unmarked)
                out.warnings.push(...r1.warnings)
            }
        }
        if (corrupt || !isRec(rec) || isMoved || cut !== null || keepSavedOut) {
            records[recordKey(p)] = toRecord(id, now)
            writeRecords(p, records)
        }
        out.judged = true
    })
    out.warnings.push(...lockNotes({ compromised: [], left: r.left }))
    return out
}


//needsLeft, 使用中憑證已不屬全域設定所記之帳號而紀錄(rec)仍為它時, 其槽位(slot)是否尚待處置(見markLeft); 紀錄不是該帳號者無從得知它何時使用過, 同外部切換偵測不判定
let needsLeft = (slot, rec, now) => rec !== null && isProfileOf(profileOf(rec), slot) && !isStale(slot) && judgeLeft(slot, rec, now, false) !== 'latest'


//markLeft, 查得使用中憑證不屬全域設定所記之帳號(email為其名稱, 即槽位夾名)時(見claudeLiveOwner), 比照外部切換標記該帳號之槽位; 呼叫端須持有槽位鎖, 且由本套件未完成之切換切離者(標記為pending而wrote為true)不得呼叫: 其步驟1已存回最新憑證
//全域設定未變, 故不更新紀錄(更新者, 下次偵測即判為又切換一次而誤標另一帳號), 此狀態持續期間每次皆會再判: 已標記者不重寫; 第一次即判為最新者於其meta.json記下keptFor(該筆紀錄之識別), 其後不因時間過去而改標. 槽位重寫時兩者一併清除
//opt.force同detectSwitch(供切換使用): 標記失敗者不中止, 見markUnread; 其餘呼叫端則拋錯, 下次再判. 沒有槽位(含內容全空)者不標記. 回傳{ marked, unmarked, warnings }, 同detectSwitch
async function markLeft(p, email, { now = Date.now(), force = false } = {}) {
    let out = { marked: [], unmarked: [], warnings: [] }
    let rec = await readRecord(p)
    let slot = rec === null ? null : ((await scanSlots(p.slotsRoot)).find((s) => nameOf(s) === email && !isBlank(s) && !isBadName(s)) ?? null)
    if (slot === null || !isProfileOf(profileOf(rec), slot)) {
        return out
    }
    let isFresh = false
    try {
        if (slot.err) {
            throw slot.err
        }
        if (!needsLeft(slot, rec, now)) {
            return out
        }
        isFresh = judgeLeft(slot, rec, now, false) === 'fresh'
        writeMeta(slot.slotDir, isFresh ? { ...slot.meta, keptFor: stampOf(rec) } : { ...slot.meta, stale: true, staleAt: new Date(now).toISOString() })
        return isFresh ? out : { ...out, marked: [email] }
    }
    catch (err) {
        if (!force) {
            throw err
        }
        return isFresh ? out : markUnread(slot, now, err) //判為最新而只是記不下keptFor者: 其後紀錄即更新為切換之目標, 不再用到
    }
}


//recordSwitch, 本套件切換後記下使用中帳號(id為{ email: 全域設定所記之email, accountUuid }; 呼叫端須持有Claude Code之鎖); 回傳警告陣列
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
let STALE_REMEDY = '該帳號曾被本套件以外之方式(擴充功能或/login)切離, 槽位之權杖可能已失效; 請使用者重新登入該帳號(node claudeLogin.mjs <email>); access token 到期後 claudeKeep 會自動試一次, 成功即清除此標記'


export { recordKey, isRec, readRecords, readRecord, profileOf, stampOf, isRenewed, identityOf, needsDetect, detectSwitch, needsLeft, markLeft, recordSwitch, isVerified, isStale, STALE_REMEDY }
