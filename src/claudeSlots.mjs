import path from 'path'
import isestr from 'wsemi/src/isestr.mjs'
import fsReadJson from 'wsemi/src/fsReadJson.mjs'
import { getCredInfo, tokenOf, loginGap, hasProfile, isSameId, listSlotDirs, loadSlot, isBlank, isBadName } from './claudeStore.mjs'


//全部槽位之讀取, 與「帳號資訊屬於哪個帳號、該帳號叫什麼名稱」之判定(R19); 收錄、維持、切換、列表、輪換、登入與外部切換偵測共用
//帳號之名稱只由accountOf推得: 已有槽位者為其槽位夾名(帳號之email其後改過者亦同, 不另建槽位、不改夾名), 沒有槽位者才為帳號資訊之email
//現在之email另見mailOf: 只供向服務端查詢額度, 及比對服務端所答與使用者所指定者


//nameOf, 槽位資料夾名(即正規化之email)
let nameOf = (slot) => path.basename(slot.slotDir).toLowerCase()


//profileEmail, 帳號資訊(oauthAccount)之email(去頭尾空白、小寫), 無帳號資訊為''
let profileEmail = (oauthAccount) => (oauthAccount ? oauthAccount.emailAddress.trim().toLowerCase() : '')


//scanSlot, 讀取一個槽位(見claudeStore之loadSlot), 另帶slotDir與info; 任一檔讀不到或格式不合, 或有憑證而沒有可用之帳號資訊者不拋錯, 其email為槽位名、憑證視為無效, 並帶err(其file為檔名), 而壞的不是帳號資訊檔者oauthAccount仍取其內容(據以認出帳號, 見slotUuid); 沒有該槽位者為null
async function scanSlot(dir) {
    let s = null
    try {
        s = await loadSlot(dir)
    }
    catch (err) {
        let oa = err.file === '.claude.json' ? null : fsReadJson(path.join(dir, '.claude.json')).success?.oauthAccount
        s = { email: path.basename(dir).toLowerCase(), credText: '', cred: null, oauthAccount: hasProfile(oa) ? oa : {}, meta: {}, err }
    }
    return s === null ? null : { ...s, slotDir: dir, info: getCredInfo(s.cred) }
}


//scanSlots, 讀取全部槽位(見scanSlot)
async function scanSlots(slotsRoot) {
    let slots = []
    for (let dir of listSlotDirs(slotsRoot)) {
        let s = await scanSlot(dir)
        if (s !== null) {
            slots.push(s)
        }
    }
    return slots
}


//credOf, 槽位(scanSlots之元素)所存之憑證物件: 讀不到而壞的不是憑證檔者(另兩檔之一, 含沒有帳號資訊), 仍取其憑證檔之內容; 沒有或讀不到者為null
let credOf = (slot) => (!slot.err || slot.err.file === '.credentials.json' ? slot.cred : fsReadJson(path.join(slot.slotDir, '.credentials.json')).success ?? null)


//slotUuid, 槽位帳號之accountUuid: 以憑證所記者優先, 其次帳號資訊, 皆無為''
let slotUuid = (slot) => getCredInfo(credOf(slot)).accountUuid || (isestr(slot.oauthAccount.accountUuid) ? slot.oauthAccount.accountUuid : '')


//mailOf, 槽位之帳號現在之email: 其帳號資訊所記者(帳號改過email者與夾名不同), 沒有帳號資訊者為夾名
let mailOf = (slot) => (hasProfile(slot.oauthAccount) ? profileEmail(slot.oauthAccount) : slot.email)


//isProfileOf, 帳號資訊(oauthAccount)是否屬該槽位之帳號: 兩者皆有accountUuid時比對之, 否則其email須為該槽位所記者或夾名; 不可用者(沒有可當槽位名之email, 見claudeStore之hasProfile)一律為否, 不得取以存入槽位
function isProfileOf(oauthAccount, slot) {
    return hasProfile(oauthAccount) && [mailOf(slot), slot.email].some((email) => isSameId({ email: profileEmail(oauthAccount), accountUuid: oauthAccount.accountUuid }, { email, accountUuid: slotUuid(slot) }))
}


/**
 * 帳號資訊屬於哪個帳號, 及該帳號之名稱(名稱唯一之推得處): 屬某槽位之帳號(isProfileOf)者為該槽位, 名稱為其夾名; 沒有槽位者名稱為帳號資訊之email
 *
 * 一個帳號有數個槽位者(舊版於帳號改email後另建), 依序取: accountUuid相同(帳號資訊亦記為該識別者先於只有憑證帶該識別者), 其中所存權杖與使用中者相同, 登入期限與使用中者相同(同一次登入), 所記之email相同, 夾名相同; 皆同者取第一個.
 *
 * @param {Object} live 輸入{ cred, oauthAccount }, 即readLive之結果; cred為使用中之憑證{ json }(供上述比較, 不屬使用中者不給), oauthAccount為帳號資訊(沒有者為null)
 * @param {Array} slots 輸入scanSlots之結果
 * @returns {Object} 回傳{ email, slot }, 沒有帳號資訊者email為''; slot為該帳號之槽位(可能帶err), 沒有者(含夾內全空, 名稱不合規則〔isBadName〕, 及夾名為該email而屬accountUuid不同之帳號者)為null
 */
function accountOf({ cred = null, oauthAccount }, slots) {
    let info = getCredInfo(cred?.json)
    let token = tokenOf(cred?.json)
    let email = profileEmail(oauthAccount)
    let uuid = isestr(oauthAccount?.accountUuid) ? oauthAccount.accountUuid : ''
    let rank = (s) => {
        let isSame = uuid !== '' && slotUuid(s) === uuid
        let isKept = isSame && s.oauthAccount.accountUuid === uuid
        let isToken = isSame && token !== '' && tokenOf(credOf(s)) === token
        let isLogin = isSame && loginGap(getCredInfo(credOf(s)), info) === 0
        return [isSame, isKept, isToken, isLogin, mailOf(s) === email, nameOf(s) === email].reduce((n, b) => n * 2 + (b ? 1 : 0), 0)
    }
    let fits = (s) => uuid !== '' || info.accountUuid === '' || ['', info.accountUuid].includes(slotUuid(s)) //帳號資訊沒有識別而憑證帶有者
    let own = slots.filter((s) => !isBlank(s) && !isBadName(s) && isProfileOf(oauthAccount, s) && fits(s)).map((s) => ({ s, n: rank(s) })).sort((a, b) => b.n - a.n)
    let slot = own.length === 0 ? null : own[0].s
    return { email: slot === null ? email : slot.email, slot }
}


//slotOfMail, 服務端所答之email(該帳號現在者)屬哪個槽位: 只看槽位所記之email, 夾名相同而所記已是另一email者不算; uuid為憑證之accountUuid, 已知者不取不同者; 記有該email者不屬同一帳號而分不出者, 與沒有者同為null
function slotOfMail(email, slots, uuid = '') {
    let own = slots.filter((s) => !isBlank(s) && !isBadName(s) && mailOf(s) === email && (uuid === '' || ['', uuid].includes(slotUuid(s))))
    return own.every((s) => slotUuid(s) === slotUuid(own[0])) ? (own.find((s) => nameOf(s) === email) ?? own[0] ?? null) : null
}


//isTwin, 兩個槽位是否同一帳號(舊版於帳號改email後另建者, 或複製槽位夾所得者)
let isTwin = (a, b) => isSameId({ email: mailOf(a), accountUuid: slotUuid(a) }, { email: mailOf(b), accountUuid: slotUuid(b) })


//targetOf, 使用者所指定之帳號(email: 切換之目標、輪換清單、預期之使用中帳號)之槽位: 依序為夾名相同者、唯一一個帳號資訊記有該email者、全域設定所記即該email者其帳號之槽位(剛改email而槽位尚未記下), 皆無而有同名之空夾者為該空夾, 沒有為null
function targetOf(email, live, slots) {
    let own = slots.filter((s) => nameOf(s) === s.email) //夾名不是email者無從指定
    let named = own.find((s) => s.email === email)
    if (named !== undefined && !isBlank(named)) {
        return named
    }
    let mails = own.filter((s) => !isBlank(s) && mailOf(s) === email)
    if (mails.length === 1) {
        return mails[0]
    }
    return (profileEmail(live.oauthAccount) === email ? accountOf(live, slots).slot : null) ?? named ?? null
}


export { nameOf, profileEmail, scanSlot, scanSlots, credOf, slotUuid, mailOf, isProfileOf, accountOf, slotOfMail, isTwin, targetOf }
