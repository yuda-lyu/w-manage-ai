import fs from 'fs'
import path from 'path'
import { spawn } from 'child_process'
import isestr from 'wsemi/src/isestr.mjs'
import isobj from 'wsemi/src/isobj.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import fsDeleteFolder from 'wsemi/src/fsDeleteFolder.mjs'
import getQuotaClaude from 'w-dispatch-ai/src/quota/getQuotaClaude.mjs'
import { getClaudePaths, resolveClaudeExe } from './claudePaths.mjs'
import { getQuota, pickWindows } from './claudeQuota.mjs'
import { withDirLocks } from './dirLock.mjs'
import { readJsonFile, writeTextAtomic, getCredInfo, normEmail, isEmail, slotDirOf, readSlot, writeSlot, listSlotDirs, stringifyLike } from './claudeStore.mjs'
import { SESSION_HINT, readSwitchLogOpt, openSwitchLog, safeEmail } from './claudeSwitchLog.mjs'


function runInherit(exe, args, env) {
    return new Promise((resolve) => {
        let cp = spawn(exe, args, { stdio: 'inherit', env, windowsHide: false })
        cp.on('error', (err) => resolve({ code: null, error: err }))
        cp.on('exit', (code) => resolve({ code, error: null }))
    })
}


/**
 * 以Anthropic官方登入流程(claude auth login)登入一個Claude帳號並存成槽位, 不動目前使用中之帳號
 *
 * 作法: 以暫存之CLAUDE_CONFIG_DIR執行`claude auth login --claudeai`(互動, 開瀏覽器), 登入完成後自該暫存資料夾取出憑證與帳號資訊存入槽位, 再刪除暫存資料夾
 *
 * @param {Object} [opt={}] 輸入設定物件
 * @param {String} [opt.email=''] 輸入預填於登入頁之email, 非email視為未給, 預設''
 * @param {String} [opt.claudeExe] 輸入claude執行檔, 見resolveClaudeExe
 * @param {String} [opt.slotsRoot] 輸入槽位根目錄, 見getClaudePaths
 * @returns {Promise} 回傳Promise, resolve為{ email, slotDir, info, warnings }, reject為Error(登入後於暫存資料夾找不到憑證或帳號資訊時, Error另帶staging為該暫存資料夾路徑)
 */
async function loginClaude(opt) {
    let rd = getOptReader('w-manage-ai loginClaude', opt)
    let preEmail = rd('email', '', isEmail, 'an email address', `''`)
    let { slotsRoot } = getClaudePaths(opt)
    let exe = resolveClaudeExe(opt)

    let staging = path.join(slotsRoot, `_login-${Date.now()}`)
    fs.mkdirSync(staging, { recursive: true })
    let failStaging = (msg) => Object.assign(new Error(msg), { staging })

    let args = ['auth', 'login', '--claudeai']
    if (preEmail !== '') {
        args.push('--email', preEmail.trim())
    }
    let env = { ...process.env, CLAUDE_CONFIG_DIR: staging }
    delete env.ANTHROPIC_API_KEY
    delete env.ANTHROPIC_AUTH_TOKEN
    delete env.CLAUDE_CODE_OAUTH_TOKEN

    //登入前記下使用中之帳號, 登入後比對(登入應只寫入暫存資料夾, 若使用中之帳號被改動即警告)
    let livePaths = getClaudePaths({})
    let before = await readLive(livePaths)
    let fp = (live) => `${live.cred ? live.cred.text : ''}|${live.oauthAccount ? live.oauthAccount.accountUuid : ''}`

    let r = await runInherit(exe, args, env)
    if (r.error) {
        throw new Error(`can not start claude (code ${r.error.code})`)
    }
    if (r.code !== 0) {
        throw new Error(`claude auth login exited with code ${r.code}`)
    }

    let c = await readJsonFile(path.join(staging, '.credentials.json'))
    if (!c || !getCredInfo(c.json).valid) {
        throw failStaging('login finished but no valid credentials found in staging folder')
    }
    let g = await readJsonFile(path.join(staging, '.claude.json'))
    let oauthAccount = g && isobj(g.json.oauthAccount) ? g.json.oauthAccount : null
    if (!oauthAccount || !isestr(oauthAccount.emailAddress)) {
        throw failStaging('login finished but account profile (oauthAccount) not found in staging folder')
    }

    let email = normEmail(oauthAccount.emailAddress)
    let slotDir = slotDirOf(slotsRoot, email)
    writeSlot(slotDir, { credText: c.text, oauthAccount, source: 'login' })

    let d = fsDeleteFolder(staging)
    let warnings = []
    let after = await readLive(livePaths)
    if (fp(before) !== fp(after)) {
        warnings.push('the live account files changed during login (maybe Claude Code refreshed its token, or login wrote outside the staging folder); run claudeList to check the active account')
    }
    if (d.error) {
        warnings.push('staging folder not removed, please delete it manually')
    }
    return { email, slotDir, info: getCredInfo(c.json), warnings }
}


/**
 * 把目前使用中(Claude Code正在用)之帳號存成槽位
 *
 * @param {Object} [opt={}] 輸入設定物件, 見getClaudePaths
 * @returns {Promise} 回傳Promise, resolve為{ email, slotDir, info }, reject為Error
 */
async function captureClaude(opt) {
    let p = getClaudePaths(opt)
    let live = await readLive(p)
    if (!live.cred) {
        throw new Error('no live credentials: please sign in with Claude Code first')
    }
    if (!live.oauthAccount) {
        throw new Error('no live account profile (oauthAccount) in global config')
    }
    let info = getCredInfo(live.cred.json)
    if (info.accountUuid && isestr(live.oauthAccount.accountUuid) && info.accountUuid !== live.oauthAccount.accountUuid) {
        throw new Error('live credentials and account profile belong to different accounts, please retry later')
    }
    let email = normEmail(live.oauthAccount.emailAddress)
    let slotDir = slotDirOf(p.slotsRoot, email)
    writeSlot(slotDir, { credText: live.cred.text, oauthAccount: live.oauthAccount, source: 'capture' })
    return { email, slotDir, info }
}


async function readLive(p) {
    let cred = await readJsonFile(p.credPath)
    if (cred && !getCredInfo(cred.json).valid) {
        cred = null
    }
    let gc = await readJsonFile(p.globalConfigPath)
    let oauthAccount = gc && isobj(gc.json.oauthAccount) && isestr(gc.json.oauthAccount.emailAddress) ? gc.json.oauthAccount : null
    return { cred, gc, oauthAccount }
}


async function readAllSlots(slotsRoot) {
    let slots = []
    for (let dir of listSlotDirs(slotsRoot)) {
        let s = await readSlot(dir)
        if (s) {
            slots.push({ ...s, slotDir: dir, info: getCredInfo(s.cred) })
        }
    }
    return slots
}


//切換前備份全域設定原文至<slotsRoot>/_backup, 只留最近5份
function backupGlobalConfig(slotsRoot, text) {
    let dir = path.join(slotsRoot, '_backup')
    let ts = new Date().toISOString().replace(/[:.]/g, '-')
    writeTextAtomic(path.join(dir, `claude.json.${ts}.bak`), text)
    let olds = fs.readdirSync(dir).filter((n) => /^claude\.json\..+\.bak$/.test(n)).sort()
    for (let n of olds.slice(0, Math.max(0, olds.length - 5))) {
        try {
            fs.unlinkSync(path.join(dir, n))
        }
        catch (err) {
            //刪不掉之舊備份留待下次
        }
    }
}


function sameAccount(info, oauthAccount, slot) {
    if (info.accountUuid && slot.info.accountUuid) {
        return info.accountUuid === slot.info.accountUuid
    }
    let e = oauthAccount && isestr(oauthAccount.emailAddress) ? oauthAccount.emailAddress.toLowerCase() : ''
    return e !== '' && e === slot.email
}


/**
 * 列出全部槽位與目前使用中之帳號(不含任何權杖)
 *
 * switchable為可切換: 非使用中、槽位憑證有效, 且登入(refresh token)未過期.
 * opt.withQuota為true時另以額度查詢函數唯讀查各帳號之額度(access token剩60秒以上者才查; 使用中帳號用Claude Code之設定資料夾, 其餘用槽位資料夾), 不刷新權杖、不送推論請求.
 *
 * @param {Object} [opt={}] 輸入設定物件, 見getClaudePaths
 * @param {Boolean} [opt.withQuota=false] 輸入是否查詢各帳號之額度, 非布林視為未給, 預設false
 * @param {Function} [opt.funGetQuota=getQuotaClaude] 輸入額度查詢函數, 格式同rotateClaude之opt.funGetQuota, 非函數視為未給, 預設getQuotaClaude
 * @returns {Promise} 回傳Promise, resolve為[{ email, active, switchable, subscriptionType, accessTokenExpiresInMin, refreshTokenExpiresInDays, source, savedAt }]; withQuota為true時每列另帶quotaState與quota: quotaState為'ok'(已查到, quota為{ ok, windows: [{ label, usedPercent, resetAt, scope }], error })、'expired'(access token已過期或將於60秒內過期, 不查, quota為null)、'error'(查詢失敗, quota為{ ok: false, windows: [], error: 錯誤類別 })
 */
async function listClaude(opt) {
    let rd = getOptReader('w-manage-ai listClaude', opt)
    let withQuota = rd('withQuota', false, (v) => typeof v === 'boolean', 'a boolean', 'false')
    let funGetQuota = rd('funGetQuota', getQuotaClaude, isfun, 'a function', 'getQuotaClaude')
    let p = getClaudePaths(opt)
    let live = await readLive(p)
    let liveInfo = live.cred ? getCredInfo(live.cred.json) : null
    let slots = await readAllSlots(p.slotsRoot)
    let now = Date.now()
    let rows = slots.map((s) => {
        let active = liveInfo ? sameAccount(liveInfo, live.oauthAccount, s) : false
        let loginOk = !s.info.refreshTokenExpiresAt || s.info.refreshTokenExpiresAt > now
        return {
            email: s.email,
            active,
            switchable: !active && s.info.valid && loginOk,
            subscriptionType: s.info.subscriptionType,
            accessTokenExpiresInMin: s.info.expiresAt ? Math.round((s.info.expiresAt - now) / 60000) : null,
            refreshTokenExpiresInDays: s.info.refreshTokenExpiresAt ? Math.round((s.info.refreshTokenExpiresAt - now) / 864000) / 100 : null,
            source: s.meta.source || '',
            savedAt: s.meta.savedAt || '',
        }
    })
    if (withQuota) {
        for (let i = 0; i < rows.length; i++) {
            let row = rows[i]
            let s = slots[i]
            if (!s.info.valid) {
                row.quota = { ok: false, windows: [], error: 'invalid-credentials' }
                row.quotaState = 'error'
                continue
            }
            let expiresAt = row.active && liveInfo ? liveInfo.expiresAt : s.info.expiresAt
            if (!(expiresAt && expiresAt > now + 60000)) {
                row.quota = null
                row.quotaState = 'expired'
                continue
            }
            let q = await getQuota(funGetQuota, row.email, row.active ? (p.relocated ? { configDir: p.configDir } : {}) : { configDir: slotDirOf(p.slotsRoot, row.email) })
            if (q.ok) {
                row.quota = { ok: true, windows: pickWindows(q), error: '' }
                row.quotaState = 'ok'
            }
            else {
                row.quota = { ok: false, windows: [], error: isestr(q.errorType) ? q.errorType : 'unknown' }
                row.quotaState = 'error'
            }
        }
    }
    return rows
}


/**
 * 取得Claude Code使用中帳號之email(不含任何權杖)
 *
 * @param {Object} [opt={}] 輸入設定物件, 見getClaudePaths
 * @returns {Promise} 回傳Promise, resolve為email字串, 未登入或憑證與帳號資訊不屬同一帳號時為空字串
 */
async function getActiveClaude(opt) {
    let live = await readLive(getClaudePaths(opt))
    if (!live.cred || !live.oauthAccount) {
        return ''
    }
    let info = getCredInfo(live.cred.json)
    if (info.accountUuid && isestr(live.oauthAccount.accountUuid) && info.accountUuid !== live.oauthAccount.accountUuid) {
        return ''
    }
    return live.oauthAccount.emailAddress.trim().toLowerCase()
}


/**
 * 切換Claude Code使用中之帳號為指定email之槽位(不刷新任何權杖, 過期之access token由Claude Code自行以refresh token刷新)
 *
 * 步驟(皆在Claude Code之憑證鎖與設定鎖內): 1.重讀使用中憑證並寫回其所屬槽位(保住最新輪替之refresh token) 2.原子寫入目標憑證 3.全域設定只替換oauthAccount 4.回讀核對
 *
 * 切換後, 以原帳號開始而仍開啟之Claude Code互動session不能接續(Claude Code 2.1.346起), 要續用須/fork或開新session.
 *
 * 每次呼叫皆追加步驟日誌(預設<slotsRoot>/_switch.log, 逾1MB改名為<檔>.1): 開始(觸發來源、from -> to、本機Claude Code版本)、各步驟之成敗、警告、失敗時之錯誤類別與代碼、結束結果, 不含任何權杖; 寫不進時照常切換, warnings多一筆. 版本只在取鎖之前取得(上限5秒), 取不到記未知.
 *
 * @param {String} email 輸入目標帳號email
 * @param {Object} [opt={}] 輸入設定物件, 見getClaudePaths
 * @param {String} [opt.expectFrom] 輸入預期之使用中帳號email, 給予時於鎖內核對, 不符即不切換並回傳changed為true, 供自動輪換避免蓋掉使用者剛做之切換
 * @param {String|Boolean} [opt.switchLog] 輸入切換日誌之路徑, 給false為關閉, 非預期之輸入視為未給, 預設<slotsRoot>/_switch.log
 * @param {String} [opt.trigger='library'] 輸入觸發來源, 'manual'(手動)、'rotate-once'(輪換單次)、'rotate-watch'(輪換監看)或'library'(程式庫呼叫), 只記入日誌, 非預期之輸入視為未給, 預設'library'
 * @param {String} [opt.claudeExe] 輸入claude執行檔, 只供取版本記入日誌, 見resolveClaudeExe; 給了而無效時版本記未知
 * @returns {Promise} 回傳Promise, resolve為{ from, to, already, changed, warnings }, reject為Error
 */
async function switchClaude(email, opt) {
    let to = normEmail(email)
    let rd = getOptReader('w-manage-ai switchClaude', opt)
    let expectFrom = rd.strict('expectFrom', '', isEmail, 'an email address')
    expectFrom = expectFrom === '' ? '' : normEmail(expectFrom)
    let p = getClaudePaths(opt)
    let log = await openSwitchLog({ opt: readSwitchLogOpt(rd), slotsRoot: p.slotsRoot, to, funFrom: () => getActiveClaude(p) })

    //step, 目前所在之步驟(失敗時寫入日誌); refused, 切換前拒絕之原因
    let step = '讀取目標槽位'
    let refused = ''
    try {
        let target = await readSlot(slotDirOf(p.slotsRoot, to))
        if (!target) {
            refused = '目標槽位不存在'
            throw new Error('target account not found in slots, please run login first')
        }
        let tInfo = getCredInfo(target.cred)
        if (!tInfo.valid) {
            refused = '目標憑證無效'
            throw new Error('target slot has invalid credentials, please run login again')
        }
        if (tInfo.refreshTokenExpiresAt && tInfo.refreshTokenExpiresAt <= Date.now()) {
            refused = '目標登入已過期'
            throw new Error('target login has expired, please run login again')
        }

        step = '取得鎖'
        let locks = [...p.credLocks, p.configLock]
        let { result, compromised } = await withDirLocks(locks, async () => {
            log.write('取得Claude Code之鎖: 成功')
            step = '讀取使用中帳號'
            let warnings = []
            let warn = (w) => {
                warnings.push(w)
                log.write(`警告: ${w}`)
            }
            let live = await readLive(p)
            let from = ''

            //核對使用中帳號仍為預期者, 不符即不動任何檔
            if (expectFrom !== '') {
                let cur = live.cred && live.oauthAccount ? live.oauthAccount.emailAddress.trim().toLowerCase() : ''
                if (cur !== expectFrom) {
                    log.write(`切換結束: 未切換(使用中帳號不符預期: 預期 ${expectFrom}, 現為 ${safeEmail(cur)})`)
                    return { from: cur, to, already: false, changed: true, warnings }
                }
            }

            //1.使用中之帳號寫回其槽位
            step = '步驟1 寫回使用中帳號至槽位'
            if (live.cred) {
                let liveInfo = getCredInfo(live.cred.json)
                let slots = await readAllSlots(p.slotsRoot)
                let own = slots.find((s) => sameAccount(liveInfo, live.oauthAccount, s))
                let profileOk = live.oauthAccount && (!liveInfo.accountUuid || !isestr(live.oauthAccount.accountUuid) || live.oauthAccount.accountUuid === liveInfo.accountUuid)
                if (own) {
                    from = own.email
                    let oa = profileOk ? live.oauthAccount : own.oauthAccount
                    writeSlot(own.slotDir, { credText: live.cred.text, oauthAccount: oa, source: 'switch-out' })
                }
                else if (profileOk) {
                    from = normEmail(live.oauthAccount.emailAddress)
                    writeSlot(slotDirOf(p.slotsRoot, from), { credText: live.cred.text, oauthAccount: live.oauthAccount, source: 'switch-out' })
                    warn('live account was not in slots, saved it automatically')
                }
                else {
                    throw new Error('can not identify the live account, refuse to overwrite it; run capture or login first')
                }
                log.write(`${step}: 成功(${safeEmail(from)})`)
                if (from === to) {
                    log.write(`切換結束: 未切換(目前已是 ${to}, 其最新憑證已同步至槽位)`)
                    return { from, to, already: true, changed: false, warnings }
                }
            }
            else {
                log.write(`${step}: 略過(無使用中憑證)`)
                warn('no live credentials, nothing saved before switching')
            }

            //2.寫入目標憑證(原文照寫)
            step = '步驟2 寫入目標憑證'
            writeTextAtomic(p.credPath, target.credText)
            log.write(`${step}: 成功`)

            //3.全域設定只替換oauthAccount
            step = '步驟3 備份並替換全域設定之oauthAccount'
            if (live.gc) {
                backupGlobalConfig(p.slotsRoot, live.gc.text)
                let json = live.gc.json
                json.oauthAccount = target.oauthAccount
                writeTextAtomic(p.globalConfigPath, stringifyLike(live.gc.text, json))
                log.write(`${step}: 成功`)
            }
            else {
                log.write(`${step}: 略過(找不到全域設定)`)
                warn('global config not found, oauthAccount not written')
            }

            //4.回讀核對
            step = '步驟4 回讀核對'
            let after = await readLive(p)
            let aInfo = after.cred ? getCredInfo(after.cred.json) : null
            if (!aInfo || (tInfo.accountUuid && aInfo.accountUuid !== tInfo.accountUuid) || (!tInfo.accountUuid && after.cred.text !== target.credText)) {
                throw new Error('verify failed: live credentials are not the target account after writing')
            }
            log.write(`${step}: 成功`)
            if (live.gc && (!after.oauthAccount || after.oauthAccount.emailAddress.toLowerCase() !== to)) {
                warn('verify: global config oauthAccount is not the target account')
            }
            log.write(`切換結束: 已切換 ${safeEmail(from)} -> ${to}`)
            log.write(SESSION_HINT)
            return { from, to, already: false, changed: false, warnings }
        })
        if (compromised.length > 0) {
            let w = `lock taken over while held: ${compromised.join(', ')}`
            result.warnings.push(w)
            log.write(`警告: ${w}`)
        }
        if (log.errorCode() !== '') {
            result.warnings.push(`switch log not written (code ${log.errorCode()})`)
        }
        return result
    }
    catch (err) {
        if (refused !== '') {
            log.write(`切換結束: 未切換(${refused})`)
        }
        else {
            log.failure(step, err)
        }
        throw err
    }
}


export { loginClaude, captureClaude, listClaude, getActiveClaude, switchClaude, readAllSlots }
