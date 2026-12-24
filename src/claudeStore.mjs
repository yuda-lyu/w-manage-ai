import fs from 'fs'
import path from 'path'
import isestr from 'wsemi/src/isestr.mjs'
import isobj from 'wsemi/src/isobj.mjs'
import delay from 'wsemi/src/delay.mjs'
import fsWriteTextAtomic from 'wsemi/src/fsWriteTextAtomic.mjs'
import genErr from 'wsemi/src/genErr.mjs'


/**
 * 讀取JSON檔, 解析失敗時(可能遇到他方寫到一半)重試
 *
 * @param {String} fp 輸入檔案路徑
 * @param {Object} [opt={}] 輸入設定物件
 * @param {Number} [opt.retries=5] 輸入解析失敗重試次數
 * @returns {Promise} 回傳Promise, resolve為{ text, json }, 檔案不存在時resolve為null, 其餘reject為Error(訊息不含檔案內容)
 */
async function readJsonFile(fp, opt = {}) {
    let retries = opt.retries ?? 5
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
            let json = JSON.parse(text.replace(/^\u{FEFF}/u, ''))
            return { text, json }
        }
        catch (err) {
            if (i >= retries) {
                throw new Error(`can not parse ${path.basename(fp)}`)
            }
            await delay(100)
        }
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


//isEmail, 可當槽位名之email: 非空字串, 去頭尾空白後為單一@且不含空白與不能當資料夾名之字元
function isEmail(v) {
    return isestr(v) && /^[^\s@\\/:*?"<>|\0]+@[^\s@\\/:*?"<>|\0]+$/.test(v.trim())
}


function slotDirOf(slotsRoot, email) {
    return path.join(slotsRoot, normEmail(email))
}


//readSlotFile, 讀取槽位內之一檔, 內容須為JSON物件(null、陣列、字串等同毀損), 檔案不存在為null; 失敗時拋出之Error另帶file為檔名
async function readSlotFile(slotDir, file) {
    try {
        let r = await readJsonFile(path.join(slotDir, file))
        if (r !== null && !isobj(r.json)) {
            throw new Error(`invalid ${file}: must be a JSON object`)
        }
        return r
    }
    catch (err) {
        throw Object.assign(err, { file })
    }
}


/**
 * 讀取槽位
 *
 * @param {String} slotDir 輸入槽位資料夾
 * @returns {Promise} 回傳Promise, resolve為{ email, credText, cred, oauthAccount, meta }, 槽位不存在或不完整時resolve為null; 任一檔讀不到、不是合法JSON或內容不是物件者reject為Error(訊息固定, 只帶檔名), 另帶file為檔名
 */
async function readSlot(slotDir) {
    let c = await readSlotFile(slotDir, '.credentials.json')
    let g = await readSlotFile(slotDir, '.claude.json')
    let m = await readSlotFile(slotDir, 'meta.json')
    if (!c || !g || !isobj(g.json.oauthAccount)) {
        return null
    }
    return {
        email: isestr(g.json.oauthAccount.emailAddress) ? g.json.oauthAccount.emailAddress.toLowerCase() : '',
        credText: c.text,
        cred: c.json,
        oauthAccount: g.json.oauthAccount,
        meta: m ? m.json : {},
    }
}


/**
 * 寫入槽位: .credentials.json原樣保存(不重新序列化), .claude.json只存oauthAccount, meta.json存來源與時間
 *
 * @param {String} slotDir 輸入槽位資料夾
 * @param {Object} slot 輸入{ credText, oauthAccount, source }
 */
function writeSlot(slotDir, { credText, oauthAccount, source }) {
    let cred = JSON.parse(credText)
    if (!getCredInfo(cred).valid) {
        throw new Error('invalid credentials: claudeAiOauth.accessToken or refreshToken missing')
    }
    if (!isobj(oauthAccount) || !isestr(oauthAccount.emailAddress)) {
        throw new Error('invalid oauthAccount: emailAddress missing')
    }
    writeTextAtomic(path.join(slotDir, '.credentials.json'), credText)
    writeTextAtomic(path.join(slotDir, '.claude.json'), JSON.stringify({ oauthAccount }, null, 2))
    writeTextAtomic(path.join(slotDir, 'meta.json'), JSON.stringify({ email: oauthAccount.emailAddress.toLowerCase(), source, savedAt: new Date().toISOString() }, null, 2))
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


export { readJsonFile, writeTextAtomic, getCredInfo, normEmail, isEmail, slotDirOf, readSlot, writeSlot, listSlotDirs, stringifyLike }
