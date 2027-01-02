import fs from 'fs'
import path from 'path'
import isestr from 'wsemi/src/isestr.mjs'
import isobj from 'wsemi/src/isobj.mjs'
import delay from 'wsemi/src/delay.mjs'
import fsReadJson from 'wsemi/src/fsReadJson.mjs'
import fsWriteTextAtomic from 'wsemi/src/fsWriteTextAtomic.mjs'
import fsDeleteFileSafe from 'wsemi/src/fsDeleteFileSafe.mjs'
import fsAppendLine from 'wsemi/src/fsAppendLine.mjs'
import isFileName from 'wsemi/src/isFileName.mjs'
import genErr from 'wsemi/src/genErr.mjs'
import getDiagBriefErr from 'wsemi/src/getDiagBriefErr.mjs'
import { isLockBusyCode } from './dirLock.mjs'
import { maskCtl } from './cliCommon.mjs'


//codeOf, 錯誤值之代碼, 供訊息之「code X」: 只取已知之系統代碼(wsemi getDiagBriefErr), 沒有、不在其列或讀取即拋錯者皆為'unknown'; 不拋錯
let codeOf = (err) => getDiagBriefErr(err).errCode ?? 'unknown'


/**
 * 讀取JSON檔, 解析失敗時(可能遇到他方寫到一半)重試
 *
 * @param {String} fp 輸入檔案路徑
 * @param {Object} [opt={}] 輸入設定物件
 * @param {Number} [opt.retries=5] 輸入解析失敗重試次數
 * @param {Function} [opt.parse=JSON.parse] 輸入解析函數, 格式為(text)=>json, 供逐列為JSON之檔; 拋出之Error帶line(列號)者, 訊息另附該列號
 * @returns {Promise} 回傳Promise, resolve為{ text, json }, 檔案不存在時resolve為null, 其餘reject為Error(訊息不含檔案內容)
 */
async function readJsonFile(fp, opt = {}) {
    let retries = opt.retries ?? 5
    let parse = opt.parse ?? JSON.parse
    for (let i = 0; ; i++) {
        let text = null
        try {
            text = fs.readFileSync(fp, 'utf8')
        }
        catch (err) {
            if (err.code === 'ENOENT') {
                return null
            }
            if (i >= retries) {
                throw new Error(`can not read ${path.basename(fp)} (code ${err.code})`)
            }
            await delay(100)
            continue
        }
        try {
            let json = parse(text.replace(/^\u{FEFF}/u, ''))
            return { text, json }
        }
        catch (err) {
            if (i >= retries) {
                throw new Error(parseText(fp, err.line))
            }
            await delay(100)
        }
    }
}


//parseText, 內容不合之錯誤訊息; line為列號(逐列為JSON之檔), 沒有者不附
let parseText = (fp, line) => `can not parse ${path.basename(fp)}${Number.isInteger(line) ? ` (line ${line})` : ''}`


//toJson, 檔案原文轉JSON, 先去除單一檔首BOM(同readJsonFile); 不是合法JSON者為null, 其錯誤不外拋(JSON.parse之訊息帶原文片段)
function toJson(text) {
    try {
        return JSON.parse(text.replace(/^\u{FEFF}/u, ''))
    }
    catch (err) {
        return null
    }
}


/**
 * 於檔尾附加一列(wsemi fsAppendLine), 被占用者重試, 失敗即拋錯; 互斥由呼叫端以鎖為之
 *
 * @param {String} fp 輸入檔案路徑
 * @param {String} line 輸入一列文字, 不含換行
 * @returns {Promise} 回傳Promise, 寫入後resolve, 失敗reject為Error(訊息不含路徑, 系統錯誤代碼保留於code)
 */
async function appendLine(fp, line) {
    for (let i = 0; ; i++) {
        let { error } = fsAppendLine(fp, line)
        if (!error) {
            return
        }
        let text = `can not write ${path.basename(fp)}`
        if (!isestr(error.code)) {
            throw new Error(text)
        }
        if (i >= 5 || !isLockBusyCode(error.code)) {
            throw genErr(error.code, `${text} (code ${error.code})`)
        }
        await delay(100)
    }
}


/**
 * 原子寫入文字檔(wsemi fsWriteTextAtomic), 失敗即拋錯
 *
 * @param {String} fp 輸入檔案路徑
 * @param {String} text 輸入內容
 * @param {Object} [opt={}] 輸入設定物件
 * @param {Number} [opt.retries=10] 輸入目標被占用時之重試次數(同步等候, 第n次重試前等50*n毫秒)
 */
function writeTextAtomic(fp, text, { retries = 10 } = {}) {
    let r = fsWriteTextAtomic(fp, text, { retries })
    if (r.error) {
        let msg = isestr(r.error) ? r.error : (r.error.message || 'write failed')
        //系統錯誤代碼保留於code, 供切換日誌之錯誤摘要(只取類別與代碼)
        let text = `can not write ${path.basename(fp)}: ${msg}`
        throw isestr(r.error.code) ? genErr(r.error.code, text) : new Error(text)
    }
}


//removeFile, 刪除檔案, 不存在者視同已刪, 失敗即拋錯(系統錯誤代碼保留於code); 重試次數同writeTextAtomic
function removeFile(fp) {
    let r = fsDeleteFileSafe(fp, { retries: 10 })
    if (r.error) {
        let text = `can not remove ${path.basename(fp)}`
        throw isestr(r.error.code) ? genErr(r.error.code, text) : new Error(text)
    }
}


/**
 * 自憑證物件取出非機密資訊(不含任何權杖)
 *
 * @param {Object} cred 輸入.credentials.json之物件
 * @returns {Object} 回傳{ valid, accountUuid, subscriptionType, expiresAt, refreshTokenExpiresAt }
 */
function getCredInfo(cred) {
    let o = isobj(cred) ? cred.claudeAiOauth : null
    let valid = isobj(o) && isestr(o.accessToken) && isestr(o.refreshToken)
    return {
        valid,
        accountUuid: valid && isestr(o.accountUuid) ? o.accountUuid : '',
        subscriptionType: valid && isestr(o.subscriptionType) ? o.subscriptionType : '',
        expiresAt: valid && Number.isFinite(o.expiresAt) ? o.expiresAt : null,
        refreshTokenExpiresAt: valid && Number.isFinite(o.refreshTokenExpiresAt) ? o.refreshTokenExpiresAt : null,
    }
}


//tokenOf, 憑證物件之refresh token(只供本機比對是否同一份, 不輸出), 沒有有效登入者為''
let tokenOf = (cred) => (getCredInfo(cred).valid ? cred.claudeAiOauth.refreshToken : '')


//isExpired, access token是否已到期或將於60秒內到期(沒有期限者視為已到期); 額度查詢與維持登入(claudeKeep)同一判準
let isExpired = (expiresAt, now) => !(expiresAt && expiresAt > now + 60000)


//needsLogin, 憑證(getCredInfo之結果)是否已不可用而須重新登入: 沒有完整之權杖(如換新被拒而遭Claude Code清空), 或登入(refresh token)已過期; 沒有登入期限者視為未過期
let needsLogin = (info, now) => !info.valid || Boolean(info.refreshTokenExpiresAt && info.refreshTokenExpiresAt <= now)


//SAME_LOGIN_MS, 兩份憑證之登入期限相差不逾此毫秒者視為同一次登入: 換新只換權杖、不延長登入, 其期限不變
let SAME_LOGIN_MS = 60000


//NEWER_LOGIN_MS, 槽位之登入期限晚於使用中者逾此毫秒者, 視為其後另以claudeLogin重新登入
let NEWER_LOGIN_MS = 86400000


//loginGap, 兩份憑證之登入期限相差之毫秒, 任一沒有期限者為Infinity
let loginGap = (a, b) => (a.refreshTokenExpiresAt && b.refreshTokenExpiresAt ? Math.abs(a.refreshTokenExpiresAt - b.refreshTokenExpiresAt) : Infinity)


let isSameLogin = (a, b) => loginGap(a, b) <= SAME_LOGIN_MS


//isSlotNewer, 槽位之登入是否較使用中者新(兩者皆有期限, 且晚逾1天): 使用中者為先前之登入, 寫回即以舊登入覆寫新登入
let isSlotNewer = (slotInfo, liveInfo) => Boolean(slotInfo.refreshTokenExpiresAt && liveInfo.refreshTokenExpiresAt) && slotInfo.refreshTokenExpiresAt - liveInfo.refreshTokenExpiresAt > NEWER_LOGIN_MS


/**
 * 比較槽位所存之憑證與使用中之憑證孰新(R19之第二步, 四條路徑共用)
 *
 * @param {Object} slotCred 輸入槽位所存之憑證物件, 沒有者為null
 * @param {Object} liveCred 輸入使用中之憑證物件, 須有有效登入
 * @returns {String} 回傳'none'(槽位沒有可用之憑證)、'same'(同一份: 權杖與access token之到期時刻皆相同, 不看其他鍵)、'newer-login'(槽位為較新之登入: 登入期限晚逾1天, 或較晚而access token亦較晚到期〔任一沒有到期時刻者視同較晚〕)、'other-login'(另一次登入而槽位不較新); 登入期限相同者依access token之到期時刻: 'newer'(槽位較晚, 即其後又換新者)或'older'(槽位較早); 任一沒有登入期限者亦依之, 惟無從確認是否同一次登入: 'maybe-newer'(槽位較晚)或'maybe-older'(槽位較早); 分不出孰新者: 'no-expiry'(槽位沒有到期時刻)或'tie'(到期相同, 或使用中者沒有到期時刻)
 */
function compareCred(slotCred, liveCred) {
    let s = getCredInfo(slotCred)
    let v = getCredInfo(liveCred)
    if (!s.valid) {
        return 'none'
    }
    if (['accessToken', 'refreshToken', 'expiresAt'].every((k) => slotCred.claudeAiOauth[k] === liveCred.claudeAiOauth[k])) {
        return 'same'
    }
    let gap = loginGap(s, v)
    if (gap > SAME_LOGIN_MS && gap !== Infinity) {
        let isLate = s.expiresAt === null || v.expiresAt === null || s.expiresAt > v.expiresAt
        return isSlotNewer(s, v) || (isLate && s.refreshTokenExpiresAt > v.refreshTokenExpiresAt) ? 'newer-login' : 'other-login'
    }
    if (s.expiresAt === null) {
        return 'no-expiry'
    }
    if (v.expiresAt === null || s.expiresAt === v.expiresAt) {
        return 'tie'
    }
    let rel = s.expiresAt > v.expiresAt ? 'newer' : 'older'
    return gap === Infinity ? `maybe-${rel}` : rel
}


/**
 * 正規化email為槽位名稱(小寫、去頭尾空白), 並擋掉不能當資料夾名之字元
 *
 * @param {String} email 輸入email
 * @param {String} [name='email'] 輸入錯誤訊息中之參數名稱
 * @returns {String} 回傳槽位名稱
 */
function normEmail(email, name = 'email') {
    if (!isEmail(email)) {
        throw new Error(`invalid ${name}: must be an email address`)
    }
    return email.trim().toLowerCase()
}


//isMailShape, email之形狀: 非空字串, 去頭尾空白後為單一@且不含空白與不能當資料夾名之字元(1.0.27以前之isEmail只看此)
function isMailShape(v) {
    return isestr(v) && /^[^\s@\\/:*?"<>|\0]+@[^\s@\\/:*?"<>|\0]+$/.test(v.trim())
}


//isEmail, 可當槽位名之email: 合上述形狀, 去頭尾空白後另不含控制字元與格式字元(零寬、雙向控制等, 顯示時看不出或顛倒次序), 且可作Windows之資料夾名(結尾不為點, 不為保留裝置名; 不分平台, 因槽位根可能搬到他機)
function isEmail(v) {
    return isMailShape(v) && !/[\p{Cc}\p{Cf}]/u.test(v.trim()) && isFileName(v.trim(), { platform: 'win32', win32Strict: true })
}


//isRefusedName, 是否為合email之形狀而不合現行規則者(1.0.27以前可作帳號名稱): 既有之槽位夾名、使用中帳號之email
let isRefusedName = (v) => isMailShape(v) && !isEmail(v)


//isPastName, 既有檔案所記之帳號名稱(已正規化者): 只看形狀, 使1.0.27以前所記而不合現行規則者不致連累同檔之其他帳號
let isPastName = (v) => isMailShape(v) && v.trim().toLowerCase() === v


//hasProfile, 帳號資訊(oauthAccount)是否可用: 為物件且有可當槽位名之email; 槽位、全域設定與登入所得者之唯一判定
let hasProfile = (oauthAccount) => isobj(oauthAccount) && isEmail(oauthAccount.emailAddress)


//isSameId, 兩個帳號識別{ email, accountUuid }是否同一帳號之唯一判定: 同一accountUuid即同一帳號(email其後改過者亦同), 任一沒有者比對email
let isSameId = (a, b) => (isestr(a.accountUuid) && isestr(b.accountUuid) ? a.accountUuid === b.accountUuid : a.email === b.email)


function slotDirOf(slotsRoot, email) {
    return path.join(slotsRoot, normEmail(email))
}


//SLOT_FILES, 套件自己寫入槽位之檔
let SLOT_FILES = ['.credentials.json', '.claude.json', 'meta.json']


//readSlotFile, 讀取槽位內之一檔, 內容須為JSON物件(null、陣列、字串等同毀損), 檔案不存在為null; 失敗時拋出之Error之訊息冠以槽位名(資料夾名), 另帶file為檔名
async function readSlotFile(slotDir, file) {
    try {
        let r = await readJsonFile(path.join(slotDir, file))
        if (r !== null && !isobj(r.json)) {
            throw new Error(`invalid ${file}: must be a JSON object`)
        }
        return r
    }
    catch (err) {
        throw Object.assign(new Error(`slot ${path.basename(slotDir)}: ${err.message}`), { file })
    }
}


/**
 * 讀取槽位
 *
 * @param {String} slotDir 輸入槽位資料夾
 * @returns {Promise} 回傳Promise, resolve為{ email, credText, cred, oauthAccount, meta }, email為帳號名稱(夾名; 夾名不是email者為帳號資訊所記者), 槽位不存在或不完整(缺憑證檔, 或沒有可用之帳號資訊, 見hasProfile)時resolve為null; 任一檔讀不到、不是合法JSON或內容不是物件者reject為Error(訊息固定, 只帶槽位名與檔名), 另帶file為檔名
 */
async function readSlot(slotDir) {
    let c = await readSlotFile(slotDir, '.credentials.json')
    let g = await readSlotFile(slotDir, '.claude.json')
    let m = await readSlotFile(slotDir, 'meta.json')
    let name = path.basename(slotDir)
    if (!c || !g || !hasProfile(g.json.oauthAccount)) {
        if (c && !isEmail(name) && isMailShape(g?.json.oauthAccount?.emailAddress)) {
            throw badNameErr(name) //夾名不是email者, 其名稱取自帳號資訊
        }
        return null
    }
    return {
        email: normEmail(isEmail(name) ? name : g.json.oauthAccount.emailAddress),
        credText: c.text,
        cred: c.json,
        oauthAccount: g.json.oauthAccount,
        meta: m ? m.json : {},
    }
}


//readPartial, 內容不完整之槽位(readSlot為null者): 資料夾不存在或夾名不是合格email者不是槽位, 回傳null; 沒有憑證檔者視為須重新登入(憑證無效), 有憑證而沒有可用之帳號資訊(hasProfile)者視同讀不到(拋錯, 帶file)
async function readPartial(dir) {
    let name = path.basename(dir)
    if (!isEmail(name) || !fs.existsSync(dir)) {
        return null
    }
    if (await readSlotFile(dir, '.credentials.json') !== null) {
        throw Object.assign(new Error(`slot ${name}: .claude.json has no account profile (oauthAccount)`), { file: '.claude.json' })
    }
    let g = await readSlotFile(dir, '.claude.json')
    let m = await readSlotFile(dir, 'meta.json')
    return { email: normEmail(name), credText: '', cred: null, oauthAccount: g !== null && hasProfile(g.json.oauthAccount) ? g.json.oauthAccount : {}, meta: m === null ? {} : m.json }
}


//BAD_NAME, 名稱不合現行規則之槽位其錯誤之file(不是檔名; 命令列依此分辨文字)
let BAD_NAME = 'folder name'


//badNameErr, 名稱合email之形狀而不合現行規則(見isEmail)之槽位(1.0.27以前所建, 或他方所建)之錯誤: 不可使用, 惟清單仍須列出, 不得當成沒有槽位
let badNameErr = (name) => Object.assign(new Error(`slot ${maskCtl(name)}: its name can not be used as an account name`), { file: BAD_NAME })


//isBadName, 槽位(claudeSlots之scanSlots之元素)之名稱是否不合現行規則: 不寫入亦不作任何帳號之槽位, 其帳號之email已合規則者另建槽位
let isBadName = (slot) => slot.err?.file === BAD_NAME


//loadSlot, 讀取槽位, 含內容不完整者(見readPartial): 沒有該槽位夾者為null, 讀不到、有憑證而沒有可用之帳號資訊或名稱不合規則(見badNameErr)者拋錯(帶file); 沒有憑證檔者其cred為null, 全空者見isBlank
async function loadSlot(dir) {
    let name = path.basename(dir)
    if (isRefusedName(name)) {
        throw badNameErr(name)
    }
    return await readSlot(dir) ?? await readPartial(dir)
}


//isBlank, 槽位夾內既沒有憑證亦沒有可用之帳號資訊(空夾, 或只剩meta.json): 沒有可沿用之內容, 不論是否全域設定所記之帳號, 認定與存回使用中之登入、標記可能過期、及切換之目標皆視為沒有槽位; 清單仍列出(須重新登入), 不得無聲略過
let isBlank = (slot) => !slot.err && slot.cred === null && !hasProfile(slot.oauthAccount)


//isOwnCred, 槽位原有之憑證(slotDir內)是否即所寫帳號者: 兩檔皆可讀而憑證有效、帳號資訊與所寫者(oauthAccount)為同一帳號(isSameId), 且憑證記有accountUuid者(原有者及所寫之cred)皆相同
function isOwnCred(slotDir, cred, oauthAccount) {
    let old = getCredInfo(fsReadJson(path.join(slotDir, '.credentials.json')).success)
    let oa = fsReadJson(path.join(slotDir, '.claude.json')).success?.oauthAccount
    if (!old.valid || !hasProfile(oa)) {
        return false
    }
    let idOf = (o) => ({ email: normEmail(o.emailAddress), accountUuid: o.accountUuid })
    let uuids = [old, getCredInfo(cred), oa, oauthAccount].map((o) => o.accountUuid).filter(isestr)
    return isSameId(idOf(oa), idOf(oauthAccount)) && new Set(uuids).size <= 1
}


/**
 * 寫入槽位: .claude.json只存oauthAccount, .credentials.json原樣保存(不重新序列化), meta.json存來源與時間, 依此次序
 *
 * 中斷(行程被強制結束, 或槽位鎖被他方接手)可能發生於任兩檔之間(見規則帳本R19之表), 故先寫帳號資訊: 只有憑證而沒有帳號資訊者即為讀不到之槽位, 維持登入不再存回; 只有帳號資訊者視為須重新登入, 下一次照常存回.
 * 原有之憑證不是所寫帳號者(見isOwnCred; 別的帳號、毀損、不知屬誰)先移走再寫, 否則中斷後即為一個帳號之憑證配另一個帳號之帳號資訊而仍可切換; 其備份為呼叫端之責.
 *
 * @param {String} slotDir 輸入槽位資料夾
 * @param {Object} slot 輸入{ credText, oauthAccount, source }; credText可有單一檔首BOM(讀檔端亦收), 照原文存; 不是合法JSON或沒有有效登入者以固定訊息拋錯(不帶內容), 不寫任何檔
 * @param {Function} [chkHeld=()=>{}] 輸入核對所需之鎖仍為自己持有之函數, 移走與每檔寫入之前各呼叫一次, 拋錯者其後各檔不寫
 */
function writeSlot(slotDir, { credText, oauthAccount, source }, chkHeld = () => {}) {
    let cred = toJson(credText)
    if (!getCredInfo(cred).valid) {
        throw new Error('invalid credentials: claudeAiOauth.accessToken or refreshToken missing')
    }
    if (!hasProfile(oauthAccount)) {
        throw new Error('invalid oauthAccount: emailAddress missing')
    }
    let credPath = path.join(slotDir, '.credentials.json')
    chkHeld()
    if (!isOwnCred(slotDir, cred, oauthAccount)) {
        removeFile(credPath)
        chkHeld()
    }
    writeSlotProfile(slotDir, oauthAccount)
    chkHeld()
    writeTextAtomic(credPath, credText)
    chkHeld()
    writeSlotMeta(slotDir, { oauthAccount, source })
}


//writeSlotProfile, 寫入槽位之.claude.json, 只含oauthAccount
function writeSlotProfile(slotDir, oauthAccount) {
    writeTextAtomic(path.join(slotDir, '.claude.json'), JSON.stringify({ oauthAccount }, null, 2))
}


//writeSlotMeta, 重寫槽位之meta.json(來源與時間), 原有之「可能過期」標記一併清除
function writeSlotMeta(slotDir, { oauthAccount, source }) {
    writeTextAtomic(path.join(slotDir, 'meta.json'), JSON.stringify({ email: normEmail(oauthAccount.emailAddress), source, savedAt: new Date().toISOString() }, null, 2))
}


/**
 * 列出槽位根目錄下全部槽位資料夾(略過_開頭之暫存與備份)
 *
 * @param {String} slotsRoot 輸入槽位根目錄
 * @returns {Array} 回傳槽位資料夾路徑陣列
 */
function listSlotDirs(slotsRoot) {
    let names = []
    try {
        names = fs.readdirSync(slotsRoot, { withFileTypes: true })
    }
    catch (err) {
        if (err.code === 'ENOENT') {
            return []
        }
        throw new Error(`can not list slots (code ${err.code})`)
    }
    return names
        .filter((d) => d.isDirectory() && !d.name.startsWith('_'))
        .map((d) => path.join(slotsRoot, d.name))
}


/**
 * 依JSON原文之縮排與換行風格重新序列化
 *
 * @param {String} text 輸入原文
 * @param {Object} json 輸入物件
 * @returns {String} 回傳序列化字串
 */
function stringifyLike(text, json) {
    let m = /^\u{FEFF}?\{\r?\n([ \t]+)"/u.exec(text)
    let indent = m ? m[1] : undefined
    let out = JSON.stringify(json, null, indent)
    if (text.includes('\r\n')) {
        out = out.replace(/\n/g, '\r\n')
    }
    if (/\r?\n$/.test(text)) {
        out += text.includes('\r\n') ? '\r\n' : '\n'
    }
    return out
}


export {
    codeOf, readJsonFile, parseText, toJson, appendLine, writeTextAtomic, removeFile, getCredInfo, tokenOf, isExpired, needsLogin, loginGap, isSameLogin, isSlotNewer, compareCred, SAME_LOGIN_MS, NEWER_LOGIN_MS, normEmail, isMailShape, isEmail, isPastName, hasProfile, isSameId, slotDirOf, SLOT_FILES, readSlotFile, readSlot,
    isRefusedName, BAD_NAME, isBadName, loadSlot, isBlank, isOwnCred, writeSlot, writeSlotProfile, writeSlotMeta, listSlotDirs, stringifyLike
}
