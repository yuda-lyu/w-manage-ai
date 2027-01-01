import path from 'path'
import isestr from 'wsemi/src/isestr.mjs'
import isobj from 'wsemi/src/isobj.mjs'
import genErr from 'wsemi/src/genErr.mjs'
import str2sha from 'wsemi/src/str2sha.mjs'
import fsDeleteFileSafe from 'wsemi/src/fsDeleteFileSafe.mjs'
import { readJsonFile, writeTextAtomic, getCredInfo, tokenOf, isEmail, isMailShape, normEmail, isBadName } from './claudeStore.mjs'
import { nameOf, profileEmail, credOf, slotUuid, isProfileOf, accountOf } from './claudeSlots.mjs'
import { recordKey, readRecord, stampOf, isRenewed } from './claudeActive.mjs'


//使用中憑證之讀取與「屬於哪個帳號」之認定, 以及未完成切換之標記(R16); 切換、收錄、列表、輪換共用
//切換須改兩份檔(憑證、全域設定), 停在兩者之間而憑證又不帶accountUuid者, 只看全域設定之email會誤認為先前帳號;
//故寫入目標憑證之前先留下標記(<槽位根>/_switching-<憑證檔路徑之雜湊>.json, 內容{ from, to, at, record, wrote: false }, 不含權杖), 憑證寫妥後改為wrote: true, 其後才寫全域設定, 兩檔皆寫妥或已完整還原後移除. 槽位根可由多個設定資料夾共用, 故依憑證檔路徑分檔
//分兩階段之理由: 停在寫入憑證之前者兩份檔未動, 使用中者仍為先前帳號; 不分階段則其後換發之權杖會被認成目標帳號


//LIVE_RETRIES, 使用中之憑證於讀取期間又變時重讀之次數上限
let LIVE_RETRIES = 5


//readLive, 讀取使用中之憑證與帳號資訊, 兩者須為同一時刻者: 讀全域設定之後再讀一次憑證, 與先前所讀不同者(其間由Claude Code換新或登入)重讀, 一再改變者拋錯. 只讀不取鎖, 不使Claude Code等候. credText為憑證檔原文(檔案不存在為null; 檔案存在而無有效登入時cred為null, credText仍為其原文); 全域設定之帳號資訊沒有emailAddress(非空字串)者oauthAccount為null, 有而不是email者照樣帶出(不可存入槽位, 見claudeSlots之isProfileOf); 全域設定存在而根不是一般物件者以固定訊息拋錯
async function readLive(p) {
    let { cred, gc } = await readBoth(p)
    let credText = cred ? cred.text : null
    if (cred && !getCredInfo(cred.json).valid) {
        cred = null
    }
    if (gc && !isobj(gc.json)) {
        throw new Error('invalid global config: must be a JSON object')
    }
    let oauthAccount = gc && isobj(gc.json.oauthAccount) && isestr(gc.json.oauthAccount.emailAddress) ? gc.json.oauthAccount : null
    return { cred, credText, gc, oauthAccount }
}


//readBoth, 讀取使用中之兩份檔(readJsonFile之結果, 不存在為null), 見readLive
async function readBoth(p) {
    let cred = await readJsonFile(p.credPath)
    for (let i = 0; i <= LIVE_RETRIES; i++) {
        let gc = await readJsonFile(p.globalConfigPath)
        let again = await readJsonFile(p.credPath)
        if ((again?.text ?? null) === (cred?.text ?? null)) {
            return { cred, gc }
        }
        cred = again
    }
    throw new Error('the live credentials keep changing, please try again later')
}


//markerName, 標記之檔名: 底線開頭, 列出槽位時略過
let markerName = (p) => `_switching-${str2sha(recordKey(p), 256).slice(0, 12)}.json`


let markerPath = (p) => path.join(p.slotsRoot, markerName(p))


let isMarker = (m) => isobj(m) && typeof m.from === 'string' && isEmail(m.to) && isestr(m.at) && typeof m.record === 'string' && typeof m.wrote === 'boolean'


/**
 * 讀取未完成切換之標記, 不改任何檔
 *
 * 全域設定之帳號仍為標記之from者, 先核對使用中帳號之紀錄是否即留下標記時之那一筆(標記之record): 未完成期間不更新紀錄, 故已換過者(不論現為哪個帳號)該次切換已了結而標記刪不掉, 其後又以先前帳號登入, 視為作廢;
 * 只比對識別而不比時刻(時鐘可能回調); 沒有紀錄或讀不到者無從得知, 仍視為未完成
 *
 * @param {Object} p 輸入getClaudePaths之結果
 * @param {Object} live 輸入readLive之結果
 * @returns {Promise} 回傳Promise, resolve為{ state, name, to, at, record, wrote, text }, name為標記檔名; state為'none'(無標記)、'pending'(切換未完成: 全域設定之帳號仍為標記之from)、'void'(作廢: 全域設定之帳號已不是from, 即兩檔已寫妥只差移除, 或他方已重新登入或補寫; 或該切換已了結)或'bad'(內容毀損或讀不到, 讀不到不等於沒有); 'pending'與'void'者另有to為標記之目標帳號、at為其時刻、record為留下標記時使用中帳號紀錄之識別、wrote為目標憑證是否確已寫入、text為原文
 */
async function readMarker(p, live) {
    let name = markerName(p)
    let r = null
    try {
        r = await readJsonFile(markerPath(p))
    }
    catch (err) {
        return { state: 'bad', name }
    }
    if (r === null) {
        return { state: 'none', name }
    }
    if (!isMarker(r.json)) {
        return { state: 'bad', name }
    }
    let m = { state: 'void', name, to: normEmail(r.json.to), at: r.json.at, record: r.json.record, wrote: r.json.wrote, text: r.text }
    if (r.json.from === profileEmail(live.oauthAccount)) {
        let rec = await readRecord(p).catch(() => null)
        if (!isRenewed(rec, m.record)) {
            m.state = 'pending'
        }
    }
    return m
}


//isUnfinished, 是否有未完成之切換(含標記讀不到而不明者)
let isUnfinished = (marker) => marker.state === 'pending' || marker.state === 'bad'


//incompleteReason, 有未完成之切換而不動作時之原因(輪換與維持登入共用); name為標記檔名, 只在其讀不到時帶入
let incompleteReason = (name = '') => (name === '' ? 'the last switch did not finish, switch to an account by hand to finish it' : `the record of an unfinished switch (${name}) can not be read, switch to an account by hand to see how to proceed`)


//markerBadErr, 標記毀損或讀不到時之錯誤; 只帶檔名(另見其marker鍵)與備份之說明, 不帶路徑; kept為拒絕之前之備份結果(見claudeAccounts之keepBeforeRefuse)
//前次切換之目標帳號不是重新登入者時, 其最新權杖可能只在使用中憑證(重新登入即被蓋掉)與其備份內, 槽位內者為舊, 故另述其處置
//次序不可調換: 處置其槽位須先於刪除標記並切換, 否則重試之切換若正是切往該帳號, 裝入使用中者即為舊權杖, 其後切離時又蓋回剛處置好之槽位
let markerBadErr = (marker, kept) => genErr('SWITCH_MARKER_UNREADABLE', `the record of an unfinished switch (${marker.name}) can not be read: ${kept}sign in to Claude Code again with the account you want to use. Next, if the account that switch was going to is another one, its slot may hold an old token: sign in to it again with claudeLogin, or, once you are sure that a credentials.json.<time>.bak in the _backup folder belongs to it, copy that file over .credentials.json in its slot. Only after that, delete the file that can not be read from the slots root and try again`, { marker: marker.name })


//markerTexts, 標記兩階段之原文: before於寫入目標憑證之前留下, after於憑證寫妥後取代之; from為當下全域設定所記之email(原樣, 只供比對全域設定其後是否改過), 無者為''; to為目標帳號之名稱(槽位夾名); record為當下使用中帳號紀錄之識別, 沒有紀錄或內容毀損者為''; 紀錄存在而讀不到者拋錯(記為''者, 其後讀得到即被判為已了結), 呼叫端須於任何寫入之前呼叫
async function markerTexts(p, live, to) {
    let m = { from: profileEmail(live.oauthAccount), to, at: new Date().toISOString(), record: stampOf(await readRecord(p)) }
    return { before: JSON.stringify({ ...m, wrote: false }), after: JSON.stringify({ ...m, wrote: true }) }
}


//writeMarker, 寫入標記(原子); 寫不進去即拋錯(訊息固定, 保留系統錯誤代碼)
function writeMarker(p, text) {
    try {
        writeTextAtomic(markerPath(p), text)
    }
    catch (err) {
        let msg = 'can not write the switch marker, nothing was switched'
        throw isestr(err.code) ? genErr(err.code, msg) : new Error(msg)
    }
}


//removeMarker, 移除標記; 給了back者改寫為該原文(本次切換未動使用中之檔或已還原, 而動工前即有未完成之切換: 該狀態仍在; 目標憑證已寫入而還原不了: 改為wrote: true者; 或已還原而標記移除不了: 改回wrote: false者); 只動內容仍為text者(失去鎖後他方可能已寫入自己之標記); 回傳錯誤代碼, 未失敗為''
async function removeMarker(p, text, back = '') {
    let fp = markerPath(p)
    try {
        let r = await readJsonFile(fp)
        if (r === null || r.text !== text) {
            return ''
        }
        if (back !== '') {
            writeTextAtomic(fp, back)
            return ''
        }
    }
    catch (err) {
        return err.code ?? 'unknown'
    }
    let r = fsDeleteFileSafe(fp, { retries: 10 }) //重試次數同writeTextAtomic
    return r.error ? (r.error.code ?? 'unknown') : ''
}


/**
 * 認定使用中憑證屬於哪個帳號, 依序: 1.憑證之accountUuid 2.權杖與某槽位所存者相同(不看檔內其他內容; 數個槽位相同者, 依序取未完成切換之目標、全域設定所記者、第一個) 3.有未完成之切換而目標憑證確已寫入者為其目標帳號 4.全域設定所記之帳號(見claudeSlots之accountOf)
 *
 * 標記讀不到者(不明)只採1與2; 憑證與所認定帳號之accountUuid皆已知而不同者不採.
 *
 * @param {Object} o 輸入{ live, slots, marker }, live為readLive之結果(cred不可為null), slots為scanSlots之結果(讀不到者一併給予時, 其憑證檔可讀者照比, 所得之slot可能帶err), marker為readMarker之結果
 * @returns {Object} 回傳{ by, email, slot }, by為'uuid'、'text'、'marker'或'email', email為帳號之名稱(有槽位者為槽位夾名), slot為所屬槽位(尚無槽位, 該email之槽位屬accountUuid不同之帳號, 或只有名稱不合規則之槽位〔isBadName〕者為null); 認不出者回傳null
 */
function findOwner({ live, slots, marker }) {
    let uuid = getCredInfo(live.cred.json).accountUuid
    let fits = (v) => uuid === '' || !isestr(v) || v === uuid
    let ofSlot = (by, slot) => (slot ? { by, email: slot.email, slot } : null)

    //named, 全域設定所記之帳號, 尚無槽位者slot為null; ofProfile, 以它認定者
    let named = accountOf(live, slots)
    //其email不合現行規則者亦認得(只看形狀): 不可為其建立槽位(見claudeAccounts之settleLive), 但仍須能備份其登入而切換到其他帳號
    let ofProfile = (by) => (isMailShape(live.oauthAccount?.emailAddress) && fits(live.oauthAccount.accountUuid) ? { by, ...named } : null)

    let cut = marker.state === 'pending' && marker.wrote //目標憑證確已寫入
    let token = tokenOf(live.cred.json)
    let hasToken = (s) => tokenOf(credOf(s)) === token
    let usable = slots.filter((s) => !isBadName(s))
    let twins = usable.filter(hasToken)
    let same = twins.find((s) => cut && nameOf(s) === marker.to) ?? twins.find((s) => s === named.slot) ?? twins[0]
    if (uuid !== '') {
        let own = usable.filter((s) => slotUuid(s) === uuid)
        if (own.length > 0) {
            return ofSlot('uuid', [named.slot, same].find((s) => own.includes(s)) ?? own[0])
        }
        if (live.oauthAccount && live.oauthAccount.accountUuid === uuid) {
            return ofProfile('uuid')
        }
    }
    if (same) {
        return ofSlot('text', same)
    }
    //held, 只有名稱不合規則之槽位存有此權杖: 所屬已確定, 惟該夾不作其槽位(slot為null). 全域設定所記者即該帳號(email其後改過)者名稱依全域設定
    let held = slots.find((s) => isBadName(s) && hasToken(s))
    if (held !== undefined) {
        return isProfileOf(live.oauthAccount, held) ? { by: 'text', ...named } : { by: 'text', email: held.email, slot: null }
    }
    if (marker.state === 'bad') {
        return null
    }
    if (cut) {
        return ofSlot('marker', usable.find((s) => nameOf(s) === marker.to && fits(slotUuid(s))))
    }
    return ofProfile('email')
}


//isGuess, 有未完成之切換而以其標記或全域設定之email認定者: 離線無從分辨, 寫回槽位之前須備份並警告
let isGuess = (owner, marker) => marker.state === 'pending' && (owner.by === 'marker' || owner.by === 'email')


export { readLive, readMarker, isUnfinished, incompleteReason, markerBadErr, markerTexts, writeMarker, removeMarker, findOwner, isGuess }
