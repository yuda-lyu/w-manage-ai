import fs from 'fs'
import path from 'path'
import { spawn } from 'child_process'
import isestr from 'wsemi/src/isestr.mjs'
import isobj from 'wsemi/src/isobj.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import genErr from 'wsemi/src/genErr.mjs'
import j2o from 'wsemi/src/j2o.mjs'
import delay from 'wsemi/src/delay.mjs'
import fsReadText from 'wsemi/src/fsReadText.mjs'
import fsReadJson from 'wsemi/src/fsReadJson.mjs'
import fsDeleteFolder from 'wsemi/src/fsDeleteFolder.mjs'
import getQuotaClaude from 'w-dispatch-ai/src/quota/getQuotaClaude.mjs'
import { getClaudePaths, resolveClaudeExe, toExePath } from './claudePaths.mjs'
import { askActive, askSlot, pickWindows } from './claudeQuota.mjs'
import { withDirLocks, lockNotes } from './dirLock.mjs'
import { readJsonFile, writeTextAtomic, removeFile, getCredInfo, isExpired, needsLogin, loginGap, compareCred, normEmail, isMailShape, isEmail, hasProfile, slotDirOf, BAD_NAME, isBlank, isOwnCred, toJson, writeSlot, stringifyLike } from './claudeStore.mjs'
import { nameOf, profileEmail, scanSlot, scanSlots, credOf, slotUuid, mailOf, isProfileOf, accountOf, targetOf } from './claudeSlots.mjs'
import { withSlotsLock, settleSlots, hasLeft, SLOTS_WAIT_MS } from './claudeSlotsLock.mjs'
import { readBorrows, borrowOf, borrowedErr } from './claudeBorrow.mjs'
import { getSessionHint, readSwitchLogOpt, openSwitchLog, appendSwitchNote, safeEmail, errBrief } from './claudeSwitchLog.mjs'
import { identityOf, needsDetect, detectSwitch, markLeft, recordSwitch, isStale } from './claudeActive.mjs'
import { readLive, readMarker, isUnfinished, markerBadErr, markerTexts, writeMarker, removeMarker, findOwner, isGuess } from './claudeOwner.mjs'
import { identifyLive, withAnswer, ownerNote } from './claudeLiveOwner.mjs'
import { readCreditOf } from './claudeCredit.mjs'


function runInherit(exe, args, env) {
    return new Promise((resolve) => {
        try {
            let cp = spawn(exe, args, { stdio: 'inherit', env, windowsHide: false })
            cp.on('error', (err) => resolve({ code: null, error: err }))
            cp.on('exit', (code) => resolve({ code, error: null }))
        }
        catch (err) {
            resolve({ code: null, error: err }) //部分起不來之情形由spawn同步拋出(如EACCES、UNKNOWN)
        }
    })
}


//LOGIN_ENV_DROP, 登入之子行程不得帶入之環境變數(帶入者登入流程會改用其憑證); CLAUDE_CONFIG_DIR另指定為暫存資料夾
let LOGIN_ENV_DROP = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CONFIG_DIR']


//getLoginEnv, 登入子行程之環境變數; Windows之環境變數名不分大小寫, 故Anthropic_Api_Key等寫法亦清除
function getLoginEnv(env, staging, platform = process.platform) {
    let fold = (k) => (platform === 'win32' ? k.toUpperCase() : k)
    let kept = Object.entries(env).filter(([k]) => !LOGIN_ENV_DROP.includes(fold(k)))
    return { ...Object.fromEntries(kept), CLAUDE_CONFIG_DIR: staging }
}


//LOGIN_WAIT_MS, 登入完成後等候槽位鎖之上限: 登入已由使用者於瀏覽器完成, 寧可多等也不讓其重來
let LOGIN_WAIT_MS = 120000


//saveLogin, 登入取得之憑證存入該帳號之槽位(見claudeSlots之accountOf; 與換新、切換、收錄互斥); 等不到槽位鎖者拋出code為'SLOTS_BUSY'之Error; 該帳號借用中者不寫, 拋出code為'ACCOUNT_BORROWED'之Error; 存入未完成者拋出之Error皆帶staging(暫存資料夾仍在, 內有該次登入); 回傳{ email: 帳號名稱, slotDir, warnings }
async function saveLogin({ slotsRoot, credText, oauthAccount, staging }, waitMs = LOGIN_WAIT_MS) {
    try {
        let r = await withSlotsLock(slotsRoot, async (chkHeld, notes) => {
            let { email, slot } = accountOf({ oauthAccount }, await scanSlots(slotsRoot))
            let slotDir = slot === null ? slotDirOf(slotsRoot, email) : slot.slotDir
            let rec = borrowOf(await readBorrows(slotsRoot), slotDir)
            if (rec !== null) {
                throw borrowedErr(email, rec, 'so this login was not saved to its slot and is kept in the staging folder', 'run claudeLogin again and delete that folder')
            }
            //槽位原有者不是該帳號者(夾名為該email而屬另一帳號, 毀損或不知屬誰), 寫入即移走: 先備份. 同一帳號重新登入者, 原有者即為所取代之登入, 不備份; 已被清空而沒有權杖者無可保留
            let old = fsReadJson(path.join(slotDir, '.credentials.json')).success
            let isCleared = isobj(old) && !isestr(old.claudeAiOauth?.refreshToken)
            if (!isCleared && !isOwnCred(slotDir, toJson(credText), oauthAccount)) {
                chkHeld()
                let { kept, note } = await keepReplaced(slotsRoot, slotDir, credText, REPLACED)
                notes.push(...(kept ? [`the slot of ${safeEmail(email)} held credentials that can not be told to be of this account, a copy of them was kept in the _backup folder of the slots root (${REPLACED}.<time>.bak)`] : []), ...(note === '' ? [] : [note]))
            }
            writeSlot(slotDir, { credText, oauthAccount, source: 'login' }, chkHeld)
            return { email, slotDir, notes }
        }, waitMs)
        let { email, slotDir, notes } = r.result
        return { email, slotDir, warnings: [...notes, ...lockNotes(r)] }
    }
    catch (err) {
        if (err.code !== 'SLOTS_BUSY') {
            throw Object.assign(err, { staging })
        }
        throw genErr('SLOTS_BUSY', 'login finished but the account slots are being written by another process, the login is kept in the staging folder: run claudeLogin again later, then delete that folder', { staging })
    }
}


/**
 * 以Anthropic官方登入流程(claude auth login)登入一個Claude帳號並存成槽位, 不動目前使用中之帳號
 *
 * 作法: 以暫存之CLAUDE_CONFIG_DIR執行`claude auth login --claudeai`(互動, 開瀏覽器), 登入完成後自該暫存資料夾取出憑證與帳號資訊存入槽位, 再刪除暫存資料夾
 * 該帳號(accountUuid相同)已有槽位者存回該槽位, 其email其後改過者亦同, 不另建
 * 存入槽位與換新、切換、收錄互斥(槽位鎖, 見claudeSlotsLock), 最多等約120秒; 仍等不到者reject之Error之code為'SLOTS_BUSY', 該次登入留在暫存資料夾(Error帶staging)
 * 該帳號正由另一行程借用(見openClaudeIdle)者不寫入其槽位, reject之Error之code為'ACCOUNT_BORROWED', 該次登入留在暫存資料夾(Error帶staging)
 * 槽位原有之憑證不是該帳號者(夾名為該email而屬另一帳號, 毀損或無從確認)重寫之前先備份至<slotsRoot>/_backup/replaced-credentials.json.<時間>.bak並警告(與captureClaude共用份數, 只留最近5份), 備份寫不進去即reject而不重寫槽位; 同一帳號重新登入者, 及原有者已被清空而沒有權杖者不備份
 * 登入期間使用中之帳號(opt.configDir與opt.globalConfigPath所指之檔)被改動者警告
 *
 * @param {Object} [opt={}] 輸入設定物件, 另收getClaudePaths之configDir、globalConfigPath
 * @param {String} [opt.email=''] 輸入預填於登入頁之email, 非email視為未給, 預設''
 * @param {String} [opt.claudeExe] 輸入claude執行檔, 見resolveClaudeExe
 * @param {String} [opt.slotsRoot] 輸入槽位根目錄, 見getClaudePaths
 * @returns {Promise} 回傳Promise, resolve為{ email, slotDir, info, warnings }, email為帳號之名稱(槽位夾名), reject為Error: 登入行程起不來或未完成者刪除暫存資料夾; 暫存資料夾留著時(其中已有憑證檔, 登入後找不到憑證或帳號資訊, 未能完整存入槽位, 或刪不掉), Error另帶staging為其路徑
 */
async function loginClaude(opt) {
    let rd = getOptReader('w-manage-ai loginClaude', opt)
    let preEmail = rd('email', '', isEmail, 'an email address', `''`)
    let p = getClaudePaths(opt)
    let { slotsRoot } = p
    let exe = toExePath(resolveClaudeExe(opt))

    //登入前記下使用中之帳號(opt所指之設定資料夾), 登入後比對(登入應只寫入暫存資料夾, 若使用中之帳號被改動即警告)
    let before = await readLive(p)
    let fp = (live) => `${live.cred ? live.cred.text : ''}|${live.oauthAccount ? live.oauthAccount.accountUuid : ''}`

    let staging = path.join(slotsRoot, `_login-${Date.now()}`)
    fs.mkdirSync(staging, { recursive: true })
    let failStaging = (msg) => Object.assign(new Error(msg), { staging })

    //failLogin, 登入行程起不來或未完成: 暫存資料夾內沒有憑證檔者刪除該夾, 已有者(可能已登入)保留; 夾仍在者Error帶staging
    let failLogin = (msg) => (fs.existsSync(path.join(staging, '.credentials.json')) || fsDeleteFolder(staging).error ? failStaging(msg) : new Error(msg))

    //readStaging, 讀取登入所寫之一檔; 讀不到或不是合法JSON者, Error帶staging
    let readStaging = (file) => readJsonFile(path.join(staging, file)).catch((err) => {
        throw Object.assign(err, { staging })
    })

    let args = ['auth', 'login', '--claudeai']
    if (preEmail !== '') {
        args.push('--email', preEmail.trim())
    }
    let env = getLoginEnv(process.env, staging)

    let r = await runInherit(exe, args, env)
    if (r.error) {
        throw failLogin(`can not start claude (code ${r.error.code})`)
    }
    if (r.code !== 0) {
        throw failLogin(`claude auth login exited with code ${r.code}`)
    }

    let c = await readStaging('.credentials.json')
    if (!c || !getCredInfo(c.json).valid) {
        throw failStaging('login finished but no valid credentials found in staging folder')
    }
    let g = await readStaging('.claude.json')
    let oauthAccount = g && isobj(g.json) ? g.json.oauthAccount : null
    if (!hasProfile(oauthAccount)) {
        throw failStaging(isMailShape(oauthAccount?.emailAddress) ? 'login finished but the email of this account can not be used as an account name' : 'login finished but account profile (oauthAccount) not found in staging folder')
    }

    let { email, slotDir, warnings } = await saveLogin({ slotsRoot, credText: c.text, oauthAccount, staging })

    let d = fsDeleteFolder(staging)
    let after = await readLive(p)
    if (fp(before) !== fp(after)) {
        warnings.push('the live account files changed during login (maybe Claude Code refreshed its token, or login wrote outside the staging folder); run claudeList to check the active account')
    }
    if (d.error) {
        warnings.push('staging folder not removed, please delete it manually')
    }
    return { email, slotDir, info: getCredInfo(c.json), warnings }
}


//detectNotes, 偵測結果轉成警告字樣(不含任何權杖)
let detectNotes = (det) => [
    ...det.warnings,
    ...det.marked.map((email) => `account switched outside this package (was ${email}); the slot of ${email} may be stale: sign it in again (claudeLogin)`),
]


//detectLive, 於鎖內判定外部切換並移除已作廢之標記(live為鎖內所讀); 有未完成之切換者不判定(兩份使用中之檔可能不屬同一帳號); 回傳{ marker, unmarked, warnings }, marker為readMarker之結果, unmarked見detectSwitch
//作廢之標記而目標憑證確已寫入者, 其後使用中者即標記之目標帳號, 不是紀錄所記之先前帳號(見detectSwitch之left); 尚未寫入憑證即中斷者使用中一直是先前帳號, 照一般之外部切換判定
//先判定再移除: 判定失敗或使用中帳號不可辨時留著標記, 下次再判
//force見detectSwitch
async function detectLive(p, live, force = false) {
    let marker = await readMarker(p, live)
    if (isUnfinished(marker)) {
        return { marker, unmarked: [], warnings: [] }
    }
    let left = marker.state === 'void' && marker.wrote ? { email: marker.to, at: marker.at, record: marker.record } : null
    let det = await detectSwitch(p, live, { left, force })
    let warnings = detectNotes(det)
    if (marker.state === 'void' && det.judged) {
        let code = await removeMarker(p, marker.text)
        if (code !== '') {
            warnings.push(markerLeft(code))
        }
    }
    return { marker, unmarked: det.unmarked, warnings }
}


//detectExternal, 偵測未經本套件之切換(見claudeActive): 先不取鎖比對, 不符或標記已作廢者於Claude Code之鎖內處置; 失敗不中斷呼叫端, 回傳警告並記於切換日誌
async function detectExternal(p, switchLog) {
    let warnings = []
    try {
        let live = await readLive(p)
        let marker = await readMarker(p, live)
        if (isUnfinished(marker) || (marker.state === 'none' && !(await needsDetect(p, live)))) {
            return warnings
        }
        let r = await withDirLocks([...p.credLocks, p.configLock], async () => detectLive(p, await readLive(p)))
        warnings.push(...r.result.warnings, ...lockNotes(r))
    }
    catch (err) {
        warnings.push(`external switch check failed (${errBrief(err)}), will retry next time`)
    }
    for (let w of warnings) {
        appendSwitchNote(switchLog, p.slotsRoot, `外部切換偵測: ${w}`)
    }
    return warnings
}


//isCutHere, 全域設定所記之帳號是否由本套件未完成之切換切離(目標憑證已寫入): 其最新憑證已於該次步驟1存回, 不算外部切離
let isCutHere = (marker) => marker.state === 'pending' && marker.wrote


//noteLeft, 查得使用中憑證不屬全域設定所記之帳號(email為其名稱)時, 標記該帳號之槽位(見claudeActive之markLeft)並記於切換日誌(收錄與維持登入共用; 切換者自行標記, 失敗即中止); 呼叫端須持有槽位鎖
//失敗不中斷呼叫端, 同detectExternal; 回傳{ marked: 本次是否標記, warnings }
async function noteLeft(p, email, switchLog) {
    let marked = false
    let warnings = []
    try {
        let left = await markLeft(p, email)
        marked = left.marked.length > 0
        warnings = detectNotes(left)
    }
    catch (err) {
        warnings = [`external switch check failed (${errBrief(err)}), will retry next time`]
    }
    for (let w of warnings) {
        appendSwitchNote(switchLog, p.slotsRoot, `外部切換偵測: ${w}`)
    }
    return { marked, warnings }
}


/**
 * 把目前使用中(Claude Code正在用)之帳號存成槽位(重寫該槽位, 清除其「可能過期」標記); 之前先偵測外部切換
 *
 * 沒有未完成之切換者存入全域設定所記帳號之槽位, 可用以重建該帳號毀損之槽位, 亦不因其他槽位毀損而失敗
 * 同一accountUuid即同一帳號: 該帳號之email其後改過者存入其原有之槽位, 不另建; 該新email恰為另一帳號之槽位夾名者, 不寫入該槽位(見claudeSlots之accountOf)
 * 使用中之憑證屬於誰, 與switchClaude、keepClaude同一認定(見claudeLiveOwner): 其權杖與任一槽位(含讀不到而憑證檔可讀者)所存者相同即屬該帳號, 不連網; 本機檔案不足以佐證者, 存入之前先以opt.funGetQuota問一次該權杖屬於誰(連網, 只讀, 最多10秒, 不持槽位鎖). 問不到者照全域設定所記存入並警告
 * 屬另一帳號者不存入全域設定所記之帳號: 先存回其所屬帳號之槽位(判定同switchClaude之步驟1; 沒有槽位或槽位讀不到者備份至<slotsRoot>/_backup/kept-live-credentials.json.<時間>.bak), 再以code為'OWNER_MISMATCH'之Error reject, 訊息指名兩個帳號、存放處與處置; 全域設定所記帳號之槽位比照外部切換標記「可能過期」(見claudeActive)
 * 槽位所存者較新(其後另以claudeLogin重新登入, 或同一次登入而其後又換新)者不覆寫: 結果另帶slotKept: true並警告
 * 前一次切換未完成者, 憑證屬於哪個帳號之認定同switchClaude: 屬其目標帳號者存入該帳號之槽位, 不存入全域設定所記之先前帳號; 其他槽位讀不到或格式不合者於warnings註明. 收錄不了結該次切換(標記仍在), 只憑標記或email認定而未能查證者之警告寫明須先切換一次
 * 認不出使用中之憑證屬於誰者, 先備份之(同上之kept-live-credentials.json)再reject, 訊息寫明備份與處置
 * 槽位原有之憑證與所存者不同時, 重寫之前先備份至<slotsRoot>/_backup/replaced-credentials.json.<時間>.bak(與既有備份相同者不重複備份, 只留最近5份); 備份寫不進去即reject而不重寫槽位
 * 該帳號之槽位正由另一行程借用(見openClaudeIdle)者不覆寫: 改備份使用中之憑證(同上之kept-live-credentials.json), 結果帶slotKept: true並警告; 兩者權杖相同者不必寫, 視為已存
 * 與換新、切換、登入互斥(槽位鎖, 見claudeSlotsLock), 最多等約30秒; 仍等不到者以code為'SLOTS_BUSY'之Error reject, 槽位未動
 *
 * @param {Object} [opt={}] 輸入設定物件, 見getClaudePaths
 * @param {Function} [opt.funGetQuota=getQuotaClaude] 輸入查詢使用中之權杖屬於哪個帳號之函數, 見keepClaude; 給了而無效即reject, 預設getQuotaClaude
 * @param {String|Boolean} [opt.switchLog] 輸入切換日誌之路徑, 給false為關閉, 見switchClaude
 * @returns {Promise} 回傳Promise, resolve為{ email, slotDir, info, warnings }(email為帳號之名稱, 即槽位夾名; 槽位所存者較新而未覆寫者另帶slotKept: true), reject為Error(其前已有警告者另帶warnings, 為字串陣列, 請一併顯示)
 */
async function captureClaude(opt) {
    let rd = getOptReader('w-manage-ai captureClaude', opt)
    let { switchLog } = readSwitchLogOpt(rd)
    let funGetQuota = rd.strict('funGetQuota', getQuotaClaude, isfun, 'a function')
    let p = getClaudePaths(opt)
    let warnings = await detectExternal(p, switchLog)
    let live0 = await readLive(p)
    chkSignedIn(live0) //沒有登入者不必取鎖
    let peek = async (answerOf) => {
        let marker = await readMarker(p, live0)
        if (marker.state !== 'bad') { //標記讀不到者於鎖內必拒絕, 不問
            identifyLive({ live: live0, slots: await scanSlots(p.slotsRoot), marker, answerOf })
        }
    }
    try {
        let res = await withAnswer({ p, funGetQuota }, peek, async (answerOf) => {
            let r = await withSlotsLock(p.slotsRoot, async (chkHeld, notes) => {
                warnings.push(...notes)
                return captureLive({ p, answerOf, chkHeld, switchLog, warnings })
            })
            warnings.push(...lockNotes(r))
            return r.result
        })
        return { ...res, warnings }
    }
    catch (err) {
        if (warnings.length > 0) {
            err.warnings = warnings
        }
        throw err
    }
}


//captureLive, 收錄之本體, 於槽位鎖內執行: 認定所屬(identifyLive)、比較新舊並存回(settleLive)之後, 才判定是否拒絕; 須先問帳號而尚無答案者不寫檔即返回null(見withAnswer); 警告寫入warnings
async function captureLive({ p, answerOf, chkHeld, switchLog, warnings }) {
    let live = await readLive(p)
    chkSignedIn(live)
    let marker = await readMarker(p, live)
    if (marker.state === 'bad') {
        throw markerBadErr(marker, await keepBeforeRefuse(p, live))
    }
    let pending = marker.state === 'pending'
    let info = getCredInfo(live.cred.json)
    if (!pending && live.oauthAccount && info.accountUuid && isestr(live.oauthAccount.accountUuid) && info.accountUuid !== live.oauthAccount.accountUuid) {
        throw new Error('live credentials and account profile belong to different accounts, please retry later')
    }
    let slots = await scanSlots(p.slotsRoot)
    let who = identifyLive({ live, slots, marker, answerOf })
    if (who === null) {
        return null
    }
    if (who.state === 'none') {
        throw unknownLiveErr({ p, live, slots })
    }
    let { named } = who
    warnings.push(...(pending ? skippedNotes(slots) : []))
    let r = await settleLive({ p, live, who, marker, chkHeld, borrows: await readBorrows(p.slotsRoot), source: 'capture', make: true, rebuild: true, replacedName: REPLACED, texts: GUESSED_CAPTURE })
    warnings.push(...r.warnings)

    //屬另一帳號者拒絕; 未完成之切換而即其目標帳號者, 已存入該帳號之槽位, 不算
    if (who.email !== named && (!pending || who.by === 'asked' || r.state === 'no-slot')) {
        if (named === '') {
            throw new Error(`no live account profile (oauthAccount) in global config; ${ownerNote(who.email, named)}; ${r.how}`)
        }
        warnings.push(...(isCutHere(marker) ? [] : (await noteLeft(p, named, switchLog)).warnings))
        throw genErr('OWNER_MISMATCH', refuseText({ who, r }))
    }
    if (r.state === 'unreadable') {
        throw unreadableErr(who.slot, r.kept, 'capture')
    }
    if (r.state === 'no-slot') {
        throw new Error(notSavedNote(who.email, r))
    }
    let slotKept = r.state !== 'saved'
    if (who.state === 'unknown' && !r.guessed) {
        warnings.push(unsureNote(who, r, true))
    }
    else if (r.asideNote !== '') {
        warnings.push(r.asideNote)
    }
    else if (slotKept) {
        warnings.push(`the slot of ${safeEmail(who.email)} ${r.state === 'current' ? 'already holds newer credentials of the login in use' : 'holds a newer login than the one in use'}, so the slot was left as it is`)
    }
    if (r.note !== '') {
        warnings.push(r.note)
    }
    return { email: who.email, slotDir: r.slotDir, info, ...(slotKept ? { slotKept } : {}) }
}


//notSavedNote, 使用中者即全域設定所記之帳號(email)而沒有可存之槽位(其email不合現行規則)時之說明(切換與收錄共用); r為settleLive之結果
let notSavedNote = (email, r) => `the live credentials of ${safeEmail(email)} were not saved to a slot; ${r.how}`


//refuseText, 使用中之憑證不屬全域設定所記之帳號而不收錄時之訊息(r為settleLive之結果): 指名兩個帳號, 寫明已存於何處與其後之處置
let refuseText = ({ who, r }) => {
    let email = safeEmail(who.email)
    let head = who.asked || who.slot !== null || who.by === 'text' ? ownerNote(who.email, who.named) : `the last switch did not finish and the live credentials are taken as ${email}`
    let todo = {
        'no-slot': `${isEmail(who.email) ? `run claudeLogin to add ${email}, or ` : ''}run claudeSwitch to the account you want to use (it keeps a copy of the login in use first)`,
        'unreadable': `sign in to ${email} again with claudeLogin`,
    }[r.state] ?? `run claudeSwitch to ${email} to keep using it, or to another account you want to use`
    return `${head}, so they were not saved as ${safeEmail(who.named)}; ${r.how}; ${todo}`
}


//chkSignedIn, 使用中之憑證須存在, 否則無從收錄
function chkSignedIn(live) {
    if (!live.cred) {
        throw new Error('no live credentials: please sign in with Claude Code first')
    }
}


/**
 * 使用中之登入之比較新舊與存回(R19之第二、三步), 維持、切換(含自動輪換)與收錄共用; 不動全域設定, 不判定可否切換或收錄; 呼叫端須持有槽位鎖, 且已由identifyLive認定所屬(認不出者見unknownLiveErr)
 *
 * 槽位所存者較新者不寫(見compareCred): 其後另以claudeLogin重新登入者, 或同一次登入而其後又換新者(寫入即以已作廢之權杖覆寫). 其中使用中者可能仍有用而別處沒有者, 改為備份使用中之憑證: 任一沒有登入期限而槽位較晚到期者(無從確認是否同一次登入); 屬另一帳號而其槽位沒有到期時刻者(無從比較, 視為槽位較新); 槽位為較新之登入而即將切往別處(leaving)者, 其後使用中之檔即被覆寫.
 * 其餘寫入所屬帳號之槽位, 帳號資訊沿用該槽位自己的(屬全域設定所記之帳號者以全域設定為準); 槽位原有者不是同一次登入之較早憑證(另一次登入, 無從確認是否同一次登入, 或分不出孰新)者, 先備份至<slotsRoot>/_backup.
 * 沒有槽位(含槽位夾內容全空)、槽位讀不到(含沒有可用之帳號資訊)者備份使用中之憑證, 不代為建立或重建; make與rebuild可使全域設定所記之帳號例外, 但讀不到之槽位其憑證檔可讀而較新者仍不重建.
 *
 * @param {Object} o 輸入設定物件
 * @param {Object} o.p 輸入getClaudePaths之結果
 * @param {Object} o.live 輸入readLive之結果, 憑證須存在
 * @param {Object} o.who 輸入identifyLive之結果, state為'sure'或'unknown'; 'unknown'者將被覆寫之憑證一律先備份(unconfirmed-credentials.json), 因槽位較新而不寫者改備份使用中之憑證(它可能是另一帳號之最新登入)
 * @param {Object} o.marker 輸入readMarker之結果; 有未完成之切換而只憑標記或email認定者, 兩份憑證皆先備份(見keepGuessed)
 * @param {Function} o.chkHeld 輸入核對所需之鎖仍為自己持有之函數
 * @param {Array} o.borrows 輸入存活之借用登記(claudeBorrow之readBorrows之結果, 持有槽位鎖後所讀); 所屬槽位借用中者不寫, 權杖相同者視為已存回, 其餘改備份使用中之憑證
 * @param {String} o.source 輸入寫入meta.json之來源
 * @param {Boolean} [o.make=false] 輸入全域設定所記之帳號沒有槽位時是否建立
 * @param {Boolean} [o.rebuild=false] 輸入全域設定所記之帳號其槽位讀不到時是否重建
 * @param {String} [o.keepName=KEPT_LIVE] 輸入備份使用中憑證之檔名主幹
 * @param {Boolean} [o.leaving=false] 輸入其後是否即以另一帳號之憑證覆寫使用中者(切往別處)
 * @param {String} [o.replacedName=''] 輸入槽位原有憑證之備份檔名主幹, 給予者凡與所存者不同即備份; 空字串為依上述規則
 * @param {Object} [o.texts=GUESSED] 輸入只憑標記或email認定時之警告文字
 * @returns {Promise} 回傳Promise, resolve為{ state, how, held, note, asideNote, kept, made, guessed, slotDir, warnings }, state為'saved'(已存回)、'slot-newer'(槽位為較新之登入)、'current'(槽位已有同一次登入之較新憑證, 或視為較新、或其帳號借用中〔另帶borrowed: true〕而已備份使用中者)、'no-slot'(沒有槽位, 已備份)或'unreadable'(槽位讀不到, 已備份), how為接於ownerNote之後之說明, held為槽位不寫時其所存者之說法(見HELD, 沒有為''), note為槽位原有憑證無從備份之警告(沒有為''), asideNote為不寫槽位而改備份使用中憑證時之警告(沒有為''; 已另以how說明者不必再印), kept為代替存回而備份使用中憑證之檔名主幹(沒有為''), made為是否新建槽位, guessed為是否只憑標記或email認定; reject為Error(備份或寫入失敗)
 */
async function settleLive({ p, live, who, marker, chkHeld, borrows, source, make = false, rebuild = false, keepName = KEPT_LIVE, leaving = false, replacedName = '', texts = GUESSED }) {
    let { slot } = who
    let isNamed = who.email === who.named
    let isUsable = slot !== null || isEmail(who.email) //其email不合現行規則者沒有可用之槽位, 亦不可為其建立
    let slotDir = slot !== null ? slot.slotDir : (isUsable ? slotDirOf(p.slotsRoot, who.email) : '')
    let guessed = isGuess(who, marker) && !who.asked
    let warnings = guessed ? [keepGuessed(p.slotsRoot, live, who, texts)] : []
    let done = (state, how, o = {}) => ({ state, how, held: '', note: '', asideNote: '', kept: '', made: false, guessed, slotDir, warnings, ...o })
    let keep = (state, why) => {
        backupCred(p.slotsRoot, keepName, live.cred.text)
        return done(state, `they were kept in the _backup folder of the slots root (${keepName}.<time>.bak), because ${why}`, { kept: keepName })
    }
    let aside = (state, held, why) => {
        let r = keep(state, why)
        return { ...r, held, asideNote: `the live credentials of ${safeEmail(who.email)} were not saved to its slot; ${r.how}` }
    }
    if (!isUsable) {
        return keep('no-slot', 'its email can not be used as an account name')
    }
    if (slot === null && !(make && isNamed)) {
        return keep('no-slot', 'that account has no slot')
    }

    let rel = slot === null ? 'none' : compareCred(credOf(slot), live.cred.json)
    let isUndated = rel === 'no-expiry' && !isNamed
    let isNewer = isUndated || HELD[rel] !== undefined
    let oauthAccount = isOfConfig(who) || isProfileOf(live.oauthAccount, slot) ? live.oauthAccount : slot.oauthAccount
    if (slot !== null && slot.err && (isNewer || !(rebuild && isNamed))) {
        return keep('unreadable', `the slot of that account can not be read (${slot.err.file})`)
    }
    if (isNewer) {
        let state = rel === 'newer-login' ? 'slot-newer' : 'current'
        let held = HELD[rel] ?? ''
        let why = isUndated ? 'the slot of that account does not say when its access token expires and is taken as the newer one' : `the slot of that account ${rel === 'newer' ? 'already ' : ''}holds ${held}`
        if (!isUndated && rel !== 'maybe-newer' && who.state !== 'unknown' && !(leaving && rel === 'newer-login')) {
            return done(state, `they were not saved, because ${why}`, { held })
        }
        return aside(state, held, why)
    }
    if (borrowOf(borrows, slotDir) !== null) {
        return rel === 'same' ? done('saved', SAVED_OTHER) : { ...aside('current', HELD_BORROWED, `the slot of that account holds ${HELD_BORROWED}`), borrowed: true }
    }

    let name = replacedName
    if (name === '' && guessed) {
        name = slot === null ? 'slot-credentials.json' : '' //有槽位者已於keepGuessed備份; 夾名為該email而屬accountUuid不同之帳號者(不算其槽位)於此備份
    }
    else if (name === '') {
        name = who.state === 'unknown' ? 'unconfirmed-credentials.json' : (['same', 'older'].includes(rel) ? '' : 'kept-credentials.json')
    }
    chkHeld()
    let note = name === '' ? '' : (await keepReplaced(p.slotsRoot, slotDir, live.cred.text, name)).note
    writeSlot(slotDir, { credText: live.cred.text, oauthAccount, source }, chkHeld)
    return done('saved', SAVED_OTHER, { note, made: slot === null })
}


//HELD, 槽位所存者較新而不覆寫時, 其所存者之說法(鍵為compareCred之結果)
let HELD = {
    'newer': 'newer credentials of the same login',
    'newer-login': 'a newer login',
    'maybe-newer': 'credentials that expire later, and it can not be told whether they are of the same login',
}


//HELD_BORROWED, 槽位借用中而不覆寫時, 其所存者之說法
let HELD_BORROWED = 'credentials that another run is using'


//SAVED_OTHER, 已存回所屬帳號之槽位之說明
let SAVED_OTHER = 'they were saved to the slot of that account'


//skippedNotes, 讀不到、格式不合或名稱不合規則(claudeStore之BAD_NAME)而略過之槽位之警告
let skippedNotes = (slots) => slots.filter((s) => s.err).map((s) => (s.err.file === BAD_NAME ? `${s.err.message}, skipped` : `slot ${path.basename(s.slotDir)} skipped: ${s.err.file} can not be read`))


//NO_COPY, 使用中之憑證備份不成之說明(命令列依此分辨文字)
let NO_COPY = 'no copy of its credentials could be kept'


//unknownLiveErr, 認不出使用中之憑證屬於哪個帳號時之錯誤(四條路徑共用): 先備份使用中之憑證, 訊息寫明備份與處置; 於Claude Code重新登入會蓋掉使用中之登入, 故須先為該帳號另存一份登入. 所屬者可能正是讀不到之槽位, 一併列出
function unknownLiveErr({ p, live, slots }) {
    let kept = `a copy of its credentials was kept in the _backup folder of the slots root (${KEPT_LIVE}.<time>.bak)`
    try {
        backupCred(p.slotsRoot, KEPT_LIVE, live.cred.text)
    }
    catch (err) {
        kept = `${NO_COPY} in the _backup folder of the slots root (code ${err.code ?? 'unknown'})`
    }
    let bads = slots.filter((s) => s.err)
    let which = bads.length === 0 ? '' : ` while a slot can not be read (${bads.map((s) => s.err.message).join('; ')})`
    return new Error(`can not identify the live account${which}; ${kept}. First sign in to that account with claudeLogin, so that its slot holds a login of its own, and only then sign in with Claude Code again`)
}


//unreadableErr, 所屬帳號之槽位(s)讀不到時之錯誤(切換、輪換與收錄共用): 處置一律為重新登入該帳號, 不指向另一個同樣會拒絕之指令; kept為已備份使用中憑證者之檔名主幹(輪換於查額度之前即拒絕, 使用中之檔與槽位皆未動, 不備份)
function unreadableErr(s, kept = '', action = 'switch') {
    let copy = kept === '' ? '' : `a copy of its credentials was kept in the _backup folder of the slots root (${kept}.<time>.bak); `
    return new Error(`the slot of the account in use can not be read (${s.err.message}): ${copy}sign in to ${safeEmail(nameOf(s))} again with claudeLogin, then ${action} again`)
}


//listBackups, 某name既有之備份檔名(由舊至新)
let listBackups = (dir, name) => fs.readdirSync(dir).filter((n) => n.startsWith(`${name}.`) && n.endsWith('.bak')).sort()


//backupText, 覆寫前備份原文至<slotsRoot>/_backup/<name>.<時間>.bak, 各name只留剛寫入者與其餘最近4份(剛寫入者另計: 時鐘回調後其時間可能早於全部既有者, 一併排序即當場被刪); dups為內容相同之舊檔名, 寫妥後刪去, 不占其餘之份數
function backupText(slotsRoot, name, text, dups = []) {
    let dir = path.join(slotsRoot, '_backup')
    let ts = new Date().toISOString().replace(/[:.]/g, '-')
    let file = `${name}.${ts}.bak`
    writeTextAtomic(path.join(dir, file), text)
    let olds = listBackups(dir, name).filter((n) => n !== file)
    let keeps = olds.filter((n) => !dups.includes(n)).slice(-4)
    for (let n of olds.filter((n) => !keeps.includes(n))) {
        try {
            fs.unlinkSync(path.join(dir, n))
        }
        catch (err) {
            //刪不掉之舊備份留待下次
        }
    }
}


//isReplaced, 既有備份old(憑證物件)是否由憑證cred取代: 同一次登入(登入期限完全相同)之較早或相同憑證, 換新後其權杖已作廢; 既有者較新, 或任一沒有登入期限(無從確認是否同一次登入)者否
let isReplaced = (old, cred) => loginGap(getCredInfo(old), getCredInfo(cred)) === 0 && ['same', 'older'].includes(compareCred(old, cred))


//backupCred, 備份憑證原文, 全部憑證備份檔名(name為檔名主幹)共用; 既有備份與本份相同, 或由本份取代(isReplaced)者, 以現在之時間重寫一份並刪去舊者: 反覆重試或連續換新皆不致把其他備份擠掉, 而警告所指者恆為剛寫入之一份(留用舊檔者, 使用者取最近一份即取到別份, 且可能下一次即被刪除); 原文不是合法JSON或沒有有效登入者只比原文
function backupCred(slotsRoot, name, text) {
    let dir = path.join(slotsRoot, '_backup')
    let cred = j2o(text.replace(/^\u{FEFF}/u, ''))
    let names = []
    try {
        names = listBackups(dir, name)
    }
    catch (err) {
        //備份資料夾尚不存在或列舉不了者照常備份
    }
    let dups = names.filter((n) => fsReadText(path.join(dir, n)).success === text || isReplaced(fsReadJson(path.join(dir, n)).success, cred)) //讀不到之備份視為不同
    backupText(slotsRoot, name, text, dups)
}


//KEPT_LIVE, 維持與收錄時、以及認不出所屬者時, 所備份之使用中憑證之檔名主幹: 兩者由排程反覆執行, 不與切換所留者(credentials.json)共用份數
let KEPT_LIVE = 'kept-live-credentials.json'


//REPLACED, 收錄與登入重寫槽位之前, 所備份之槽位原有憑證之檔名主幹
let REPLACED = 'replaced-credentials.json'


//guessed, 只憑標記或全域設定之email認定憑證所屬帳號時之警告; who為所認定之帳號, todo為其後之處置
let guessed = (who, todo) => `the last switch did not finish and the live credentials can not be told apart offline, so they were taken as ${who}. Three cases are possible: 1. the switch stopped after the new credentials were written: they belong to the account it was switching to; 2. it stopped before that: they belong to the previous account; 3. you signed in again in the meantime: they belong to the account you signed in with. Both the live credentials (credentials.json.<time>.bak) and the slot content they replaced (slot-credentials.json.<time>.bak) were kept in the _backup folder of the slots root. ${todo}`


//byGuess, 依認定方式(findOwner之by)之警告
let byGuess = (todo) => ({
    marker: guessed('the account it was switching to', todo),
    email: guessed('the account in the global config', todo),
})


//GUESSED, 切換所發者: 切換完成後標記即移除, 可直接以檔案還原或重新登入
let GUESSED = byGuess('If they belong to another account than the one above: when neither of the two accounts is active now, copy the former over .credentials.json in the slot of the account they belong to and the latter back to the slot of the account above (in case 3 the latter may be an old token that no longer works: do not copy it back, sign in to the account above again with claudeLogin instead); otherwise sign in to both accounts again, the active one in Claude Code and the other with claudeLogin')


//GUESSED_CAPTURE, 收錄所發者: 收錄不移除標記, 其間重新登入再收錄仍依標記認定而存錯, 故須先切換一次使其了結
let GUESSED_CAPTURE = byGuess('That switch is still recorded as unfinished (claudeCapture does not settle it), so first run claudeSwitch (switchClaude in the API) once, to any account. If the credentials belong to another account than the one above, then sign in to both accounts again: the one you want to use in Claude Code, followed by claudeCapture, and the other one with claudeLogin. For the switch, one of these two accounts is the best choice: signing in to another account in Claude Code marks the account that was active as possibly stale')


//keepGuessed, 只憑標記或全域設定之email認定者, 寫回槽位之前先備份使用中憑證與該槽位原有之憑證: 切換停在哪一步、其間有無重新登入, 離線無從分辨, 兩份皆留則任一種情形都救得回來; 回傳警告(texts為GUESSED或GUESSED_CAPTURE)
function keepGuessed(slotsRoot, live, owner, texts) {
    backupCred(slotsRoot, 'credentials.json', live.cred.text)
    if (owner.slot !== null && owner.slot.credText !== '') {
        backupCred(slotsRoot, 'slot-credentials.json', owner.slot.credText)
    }
    return texts[owner.by]
}


//keepReplaced, 重寫槽位之前, 其原有之憑證與所存者(text)不同時先備份原文(name為備份檔名主幹), 不論其內容是否合法(毀損之槽位亦可收錄重建); 讀不到者重試後仍不行即無從備份; 回傳{ kept: 是否已備份, note: 無從備份之警告, 無則為'' }
//另用一個檔名: 正常收錄同一帳號之換發權杖亦備份, 與keepGuessed共用份數者, 連續收錄數次即擠掉其警告所指之備份
async function keepReplaced(slotsRoot, slotDir, text, name) {
    let fp = path.join(slotDir, '.credentials.json')
    let r = fsReadText(fp)
    for (let i = 0; r.error && r.error.code !== 'ENOENT' && i < 5; i++) { //重試次數與間隔同readJsonFile
        await delay(100)
        r = fsReadText(fp)
    }
    if (r.error) {
        return { kept: false, note: r.error.code === 'ENOENT' ? '' : `the credentials this slot had could not be read (code ${r.error.code ?? 'unknown'}), so no copy of them was kept in the _backup folder` }
    }
    let kept = r.success !== text
    if (kept) {
        backupCred(slotsRoot, name, r.success)
    }
    return { kept, note: '' }
}


//unsureNote, 問不到使用中之憑證屬於誰而照全域設定所記者(who)處理時之警告; r為settleLive之結果, isCapture為收錄(否則為切換)
function unsureNote(who, r, isCapture = false) {
    let email = safeEmail(who.email)
    let head = `could not confirm which account the live credentials belong to (${who.why}), so they were ${isCapture && r.state === 'saved' ? 'saved to the slot of' : 'taken as'} ${email}, the account in the global config`
    let tail = 'If they turn out to belong to another account, sign in to both accounts again with claudeLogin'
    if (r.state !== 'saved') {
        return `${head}, and were not saved because its slot holds ${r.held}; they were kept in the _backup folder of the slots root (${isCapture ? KEPT_LIVE : 'credentials.json'}.<time>.bak). ${tail}`
    }
    let kept = ''
    if (isCapture && who.slot !== null) {
        kept = `; other credentials that slot had were kept in the _backup folder of the slots root (${REPLACED}.<time>.bak)`
    }
    if (!isCapture && who.slot !== null && who.slot.credText !== '') {
        kept = `; ${r.note === '' ? 'the credentials its slot had were kept in the _backup folder of the slots root (unconfirmed-credentials.json.<time>.bak)' : r.note}`
    }
    return `${head}${kept}. ${tail}`
}


//keepBeforeRefuse, 標記毀損而拒絕之前, 先備份使用中憑證與全域設定所記帳號之槽位憑證: 其後之處置(重新登入、刪除標記再切換)會蓋掉兩者之一; 回傳拒絕訊息中之備份說明
async function keepBeforeRefuse(p, live) {
    let kept = []
    let slot = null
    try {
        let own = accountOf(live, await scanSlots(p.slotsRoot)).slot
        slot = own === null ? null : await readJsonFile(path.join(own.slotDir, '.credentials.json'))
    }
    catch (err) {
        //槽位之憑證已毀損或讀不到者無從備份
    }
    try {
        if (live.cred) {
            backupCred(p.slotsRoot, 'credentials.json', live.cred.text)
            kept.push('the live credentials')
        }
        if (slot) {
            backupCred(p.slotsRoot, 'slot-credentials.json', slot.text)
            kept.push('the slot credentials of the account in the global config')
        }
    }
    catch (err) {
        return `the credentials could not be copied to the _backup folder of the slots root (code ${err.code ?? 'unknown'}), solve that first; then `
    }
    return kept.length === 0 ? '' : `${kept.join(' and ')} were copied to the _backup folder of the slots root; `
}


//prepareConfig, 備份全域設定並產生只替換oauthAccount之新內容; 須於寫入任何使用中之檔之前呼叫, 失敗時使用中憑證與全域設定皆未動
function prepareConfig(slotsRoot, gc, oauthAccount) {
    let text = stringifyLike(gc.text, { ...gc.json, oauthAccount })
    backupText(slotsRoot, 'claude.json', gc.text)
    return text
}


//restoreCred, 還原使用中憑證為切換前之原文; 切換前無此檔者(credText為null)移除剛寫入之檔
function restoreCred(credPath, credText) {
    if (credText !== null) {
        writeTextAtomic(credPath, credText)
        return
    }
    removeFile(credPath)
}


//slotStateOf, 沒在使用之槽位(scanSlots之元素)之現況: 'unreadable'(讀不到)、'relogin'(憑證不完整或登入已過期)、'stale'(標記可能過期; 其access token到期後由claudeKeep試換一次)或'usable'(可切換過去); 切換、輪換、claudeList與claudeKeep共用
function slotStateOf(s, now) {
    if (s.err) {
        return 'unreadable'
    }
    if (needsLogin(s.info, now)) {
        return 'relogin'
    }
    return isStale(s) ? 'stale' : 'usable'
}


//canSwitchTo, 槽位(scanSlots之元素)是否可切換過去
let canSwitchTo = (s, now) => slotStateOf(s, now) === 'usable'


/**
 * 列出全部槽位與目前使用中之帳號(不含任何權杖)
 *
 * 各列之email為帳號之名稱, 即槽位夾名(與switchClaude、keepClaude、rotateClaude、getActiveClaude所回者相同); 帳號之email其後改過者(accountUuid不變)仍為其原有之槽位夾名, 查詢額度則以其現在之email為之.
 * switchable為可切換: 非使用中、槽位憑證有效、登入(refresh token)未過期, 且未標記「可能過期」.
 * 列出前先偵測未經本套件之切換(見claudeActive): 使用中帳號與本套件紀錄不符者, 把紀錄中之先前帳號槽位標記可能過期, 該列另帶stale: true(未標記者無此鍵).
 * 登入憑證已不可用(沒有完整之權杖, 如換新被拒而遭Claude Code清空; 或登入已過期)者, 該列另帶relogin: true, 須重新登入(其餘者無此鍵).
 * 使用中之登入已被清空(憑證檔仍在而沒有完整之權杖, 如換新被拒)者, 全域設定所記帳號之列另帶signedOut: true(其餘者無此鍵): 該列之active為false, switchable仍依槽位本身判定, 為true者可直接切換過去, 否則須於Claude Code執行/login; 另帶slotState為其槽位之現況(同keepClaude之slot.state): 'usable'(可切換過去)、'stale'(可能過期, access token到期後由claudeKeep自動試換)、'unreadable'(讀不到)或'relogin'(亦須重新登入).
 * 槽位內任一檔讀不到或格式不合(不是合法JSON, 或內容不是物件)者不使整份清單失敗: 該列之email為槽位名, 不可切換, 另帶unreadable為該檔名(讀得到者無此鍵), 其額度為error之'unreadable-slot'. 槽位夾名為email而內容不完整者照列: 沒有憑證檔者(含空夾)為relogin, 有憑證而沒有可用之帳號資訊(oauthAccount不存在, 或其emailAddress不是email)者為unreadable.
 * 槽位之名稱(夾名; 夾名不是email者為帳號資訊所記之email)為email之形狀而含控制或格式字元, 以點結尾或為Windows保留名者(1.0.27以前可建立, 其後各函數皆不收)不得略過: 照列, unreadable為'folder name', 不可切換, 其內容不動.
 * 正由另一行程借用(見openClaudeIdle)之帳號, 該列另帶borrowed: true(其餘者無此鍵)且不可切換; 該行程結束後即恢復.
 * opt.withQuota為true時另以額度查詢函數唯讀查各帳號之額度(access token剩60秒以上者才查; 使用中帳號用Claude Code之設定資料夾, 其餘用槽位資料夾), 不刷新權杖、不送推論請求.
 * opt.withQuota為true時每列另帶apiCredit, 為該帳號每月贈送之API額度(見setClaudeCredit與listClaudeCredits), 由本機紀錄推算, 不論quotaState為何; 讀不到者不使整份清單失敗.
 *
 * @param {Object} [opt={}] 輸入設定物件, 見getClaudePaths
 * @param {Boolean} [opt.withQuota=false] 輸入是否查詢各帳號之額度, 非布林視為未給, 預設false
 * @param {Function} [opt.funGetQuota=getQuotaClaude] 輸入額度查詢函數, 格式同rotateClaude之opt.funGetQuota, 非函數視為未給, 預設getQuotaClaude
 * @param {String|Boolean} [opt.switchLog] 輸入切換日誌之路徑(記偵測結果), 給false為關閉, 見switchClaude
 * @returns {Promise} 回傳Promise, resolve為[{ email, active, switchable, subscriptionType, accessTokenExpiresInMin, refreshTokenExpiresInDays, source, savedAt, stale, relogin, signedOut, slotState, unreadable, borrowed }]; withQuota為true時每列另帶quotaState與quota: quotaState為'ok'(已查到, quota為{ ok, windows: [{ label, usedPercent, resetAt, scope }], error })、'expired'(access token已過期或將於60秒內過期, 不查, quota為null)、'error'(查詢失敗, quota為{ ok: false, windows: [], error: 錯誤類別 }); 亦另帶apiCredit: 未設定者為null, 已設定者同listClaudeCredits之元素(不含email), 讀不到者為{ error }(固定訊息, 只帶檔名與列號)
 */
async function listClaude(opt) {
    let rd = getOptReader('w-manage-ai listClaude', opt)
    let withQuota = rd('withQuota', false, (v) => typeof v === 'boolean', 'a boolean', 'false')
    let funGetQuota = rd('funGetQuota', getQuotaClaude, isfun, 'a function', 'getQuotaClaude')
    let { switchLog } = readSwitchLogOpt(rd)
    let p = getClaudePaths(opt)
    await detectExternal(p, switchLog)
    let live = await readLive(p)
    let liveInfo = live.cred ? getCredInfo(live.cred.json) : null
    let slots = await scanSlots(p.slotsRoot)
    let marker = await readMarker(p, live)
    let config = accountOf(live, slots) //全域設定所記之帳號
    let gone = live.credText !== null && !live.cred && !isUnfinished(marker) ? config.email : '' //使用中之登入已被清空之帳號

    //findUsed, 使用中之登入所屬之槽位, 沒有為null: 有未完成之切換者見findOwner, 其餘為全域設定所記帳號者; 憑證自帶識別而與全域設定不合者(登入進行中)以憑證為準
    let findUsed = () => {
        if (liveInfo === null) {
            return null
        }
        if (isUnfinished(marker)) {
            return findOwner({ live, slots: slots.filter((s) => !s.err), marker })?.slot ?? null
        }
        let uuid = liveInfo.accountUuid
        return (identityOf(live) === null ? null : config.slot) ?? (uuid === '' ? null : slots.find((s) => !s.err && slotUuid(s) === uuid)) ?? null
    }
    let used = findUsed()
    let borrows = await readBorrows(p.slotsRoot)
    let now = Date.now()
    let rows = slots.map((s) => {
        let borrowed = borrowOf(borrows, s.slotDir, slots) !== null
        let active = s === used
        let info = active ? liveInfo : s.info //使用中者之效期取自使用中之憑證(Claude Code刷新後槽位副本仍為舊者)
        return {
            email: s.email,
            active,
            switchable: !active && !borrowed && canSwitchTo(s, now),
            subscriptionType: s.info.subscriptionType,
            accessTokenExpiresInMin: info.expiresAt ? Math.round((info.expiresAt - now) / 60000) : null,
            refreshTokenExpiresInDays: info.refreshTokenExpiresAt ? Math.round((info.refreshTokenExpiresAt - now) / 864000) / 100 : null,
            source: s.meta.source || '',
            savedAt: s.meta.savedAt || '',
            ...(isStale(s) ? { stale: true } : {}),
            ...(!s.err && needsLogin(info, now) ? { relogin: true } : {}),
            ...(gone !== '' && nameOf(s) === gone ? { signedOut: true, slotState: slotStateOf(s, now) } : {}),
            ...(s.err ? { unreadable: s.err.file } : {}),
            ...(borrowed ? { borrowed } : {}),
        }
    })
    if (withQuota) {
        let creditOf = await readCreditOf(p.slotsRoot, now)
        for (let i = 0; i < rows.length; i++) {
            let row = rows[i]
            let s = slots[i]
            row.apiCredit = creditOf(row.email)
            if (!s.info.valid) {
                row.quota = { ok: false, windows: [], error: s.err ? 'unreadable-slot' : 'invalid-credentials' }
                row.quotaState = 'error'
                continue
            }
            let q = null
            if (!row.active) {
                q = await askSlot(funGetQuota, s, now)
            }
            else if (!isExpired(liveInfo.expiresAt, now)) {
                q = await askActive(funGetQuota, s === config.slot ? profileEmail(live.oauthAccount) : mailOf(s), p) //查詢函數核對者為設定資料夾所記之email
            }
            if (q === null) {
                row.quota = null
                row.quotaState = 'expired'
            }
            else if (q.ok) {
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


//readActive, 使用中之帳號: email為其名稱(見claudeSlots之accountOf), mail為全域設定所記之email(查詢額度用); 未登入或憑證與帳號資訊不屬同一帳號(含前一次切換未完成)時皆為''
async function readActive(p) {
    let none = { email: '', mail: '' }
    let live = await readLive(p)
    if (!live.cred || !live.oauthAccount) {
        return none
    }
    let slots = await scanSlots(p.slotsRoot)
    let active = { email: accountOf(live, slots).email, mail: profileEmail(live.oauthAccount) }
    let info = getCredInfo(live.cred.json)
    if (info.accountUuid && isestr(live.oauthAccount.accountUuid)) {
        return info.accountUuid === live.oauthAccount.accountUuid ? active : none
    }
    let marker = await readMarker(p, live)
    if (isUnfinished(marker)) {
        let owner = findOwner({ live, slots: slots.filter((s) => !s.err), marker })
        return owner !== null && owner.email === active.email ? active : none
    }
    return active
}


/**
 * 取得Claude Code使用中帳號之名稱(不含任何權杖): 已有槽位者為其槽位夾名(同listClaude之email; 帳號之email其後改過者亦同), 沒有槽位者為全域設定所記之email
 *
 * @param {Object} [opt={}] 輸入設定物件, 見getClaudePaths
 * @returns {Promise} 回傳Promise, resolve為名稱字串, 未登入或憑證與帳號資訊不屬同一帳號(含前一次切換未完成)時為空字串
 */
async function getActiveClaude(opt) {
    return (await readActive(getClaudePaths(opt))).email
}


//fixProfile, 目標即使用中帳號而全域設定之oauthAccount不屬該帳號者(前一次切換未完成)補寫之; 呼叫端須持有Claude Code之鎖
function fixProfile({ p, live, target, chkHeld, log, warn }) {
    if (!live.gc) {
        warn('global config not found, oauthAccount not written')
        return
    }
    let text = prepareConfig(p.slotsRoot, live.gc, target.oauthAccount)
    chkHeld()
    writeTextAtomic(p.globalConfigPath, text)
    log.write('補寫全域設定之oauthAccount: 成功')
    warn('global config oauthAccount was not the active account, rewritten')
}


//noRecord, 使用中帳號紀錄寫不進時之警告
let noRecord = (err) => `active account record not written (${errBrief(err)}), the previous slot may be reported stale next time`


//markerLeft, 標記移除失敗時之警告(兩檔已屬同一帳號者該標記已作廢, 下次移除)
let markerLeft = (code) => `switch marker not removed (code ${code}), will retry next time`


//markerPending, 切換失敗而使用中之檔未動或已還原, 其標記卻收不回(移除或改回原有者失敗)時之日誌: 該標記仍為未完成, 不會自行移除, 自動輪換因而暫停
let markerPending = (code) => `switch marker of this failed switch not removed (code ${code}), automatic rotation stays paused until the next switch by hand`


//SAVED_LOG, 切換之步驟1之結果(見settleLive之state)於日誌之字樣; kept為是否已備份使用中之憑證
let SAVED_LOG = {
    'saved': (who) => `成功(${who})`,
    'slot-newer': (who, kept) => `略過(${who}之槽位為較新之登入, 不以使用中之舊登入覆寫${kept ? ', 已備份使用中之憑證' : ''})`,
    'current': (who, kept) => `略過(${who}之槽位${kept ? '所存者視為較新, 已備份使用中之憑證' : '已有同一次登入之較新憑證'})`,
    'borrowed': (who) => `略過(${who}正由另一行程借用, 已備份使用中之憑證)`,
    'no-slot': (who) => `略過(${who}沒有槽位, 已備份使用中之憑證)`,
    'unreadable': (who) => `略過(${who}之槽位讀不到, 已備份使用中之憑證)`,
}


//isOfConfig, 憑證所屬是否即以全域設定所記之帳號認定(依其email, 或尚無相符槽位): 兩份使用中之檔本來一致; 該email之槽位原屬accountUuid不同之帳號者, 槽位內之帳號資訊才是舊者, 以全域設定為準
let isOfConfig = (owner) => owner.slot === null || owner.by === 'email'


//finishActive, 目標即使用中帳號時之收尾: 補寫全域設定之帳號資訊(isOfConfig者不補寫), 記下使用中帳號, 並移除前一次未完成之標記(其切換至此完成)
async function finishActive({ p, live, target, owner, marker, chkHeld, log, warn }) {
    let same = isOfConfig(owner)
    let fix = !same && !isProfileOf(live.oauthAccount, target)
    if (fix) {
        fixProfile({ p, live, target, chkHeld, log, warn })
    }
    if ((fix && live.gc) || marker.state === 'pending') {
        try {
            for (let w of detectNotes(await detectSwitch(p, { cred: live.cred, oauthAccount: same ? live.oauthAccount : target.oauthAccount }, { keepSavedOut: true }))) {
                warn(w)
            }
        }
        catch (err) {
            warn(noRecord(err))
        }
    }
    if (marker.state === 'pending') {
        let code = await removeMarker(p, marker.text)
        if (code !== '') {
            warn(markerLeft(code))
        }
    }
}


/**
 * 切換Claude Code使用中之帳號為指定email之槽位(不刷新任何權杖, 過期之access token由Claude Code自行以refresh token刷新)
 *
 * 帳號之名稱為槽位夾名(同listClaude之email). 目標先以夾名比對; 比不到而恰有一個槽位之帳號資訊記有該email, 或該email即全域設定所記者(帳號之email其後改過, accountUuid不變), 對到該帳號之槽位.
 * 讀寫槽位期間持有槽位鎖(與換新、收錄、登入互斥, 見claudeSlotsLock), 先於Claude Code之鎖取得, 故等候期間不影響使用中之Claude Code; 最多等約30秒, 仍等不到者以code為'SLOTS_BUSY'之Error reject, 兩份使用中之檔與槽位皆未動. 前次換新中斷而留下者(見claudeSlotsLock)先予復原.
 * 只須目標與使用中帳號之槽位可讀(讀不到或有憑證而沒有可用之帳號資訊〔oauthAccount不存在, 或其emailAddress不是email〕者reject, 訊息帶槽位名與檔名; 處置一律為以claudeLogin重新登入該帳號, 使用中帳號者先備份其憑證); 其餘槽位讀不到或格式不合者略過並於warnings註明.
 * 步驟(皆在Claude Code之憑證鎖與設定鎖內): 偵測未經本套件之切換(見claudeActive) 1.重讀使用中憑證, 認定屬於哪個帳號, 與其槽位比較新舊後寫回(保住最新輪替之refresh token) 2.備份全域設定並產生只替換oauthAccount之新內容 3.留下未完成切換之標記(不含權杖, wrote為false)後原子寫入目標憑證, 再把標記改為wrote: true 4.原子寫入全域設定, 記下使用中帳號並移除標記 5.回讀核對
 * 步驟1之槽位所存者較新(其後另以claudeLogin重新登入, 或同一次登入而其後又換新)者不寫回: 使用中者為先前之登入或已作廢之權杖, 寫回即覆寫較新者; 記於切換日誌. 槽位為較新之登入而切往別處者, 或任一份沒有登入期限而槽位較晚到期者, 使用中者可能仍有效, 先備份之(_backup之credentials.json)並於warnings寫明存放處. 取代另一次登入, 無從確認是否同一次登入, 或分不出孰新者, 先備份槽位原有之憑證(_backup之kept-credentials.json).
 * 步驟1先於其後之拒絕(目標可能過期、使用中帳號之紀錄讀不到等): 取得鎖之後因此而拒絕者, 使用中之登入皆已存回或備份(同一次登入而槽位已有較新憑證者不必), 其存放處與所屬帳號記於該Error之warnings. 目標槽位不存在(含槽位夾為空或只剩meta.json)、憑證無效、登入已過期、讀不到等四種不在此列: 取得鎖之前即拒絕, 不動任何檔, 使用中之登入未存回亦未備份.
 * 步驟2之前先讀使用中帳號之紀錄(供標記記下其識別; 目標即使用中帳號者不需), 紀錄存在而讀不到者即拒絕, 使用中之檔未動.
 * 步驟1至3之寫入目標憑證為止失敗者(含標記寫不進去)使用中憑證與全域設定皆未動; 其後之改寫標記或步驟4失敗者以切換前之原文還原使用中憑證(原無憑證檔者移除剛寫入者)後以原錯誤reject, 還原亦失敗者reject之Error之code為'SWITCH_INCOMPLETE'(兩份檔不一致, 須再執行一次切換), cause為原錯誤.
 * 步驟5讀不到檔(他方占用等, 已重試)者兩份檔皆已是目標帳號, 只是未能核對, reject之Error之code為'SWITCH_UNVERIFIED', cause為原錯誤; 讀得到而內容不符者另以'verify failed: …'reject.
 * 使用中憑證屬於哪個帳號(步驟1)之認定次序: 憑證之accountUuid、權杖與某槽位所存者相同(含讀不到之槽位, 其憑證檔可讀者)、有未完成切換之標記而其wrote為true者為標記之目標帳號、全域設定之email; 有未完成之切換而只憑後兩者認定者, 先把使用中憑證與該槽位原有之憑證備份至<slotsRoot>/_backup, 並於warnings註明三種可能與各自之還原方式.
 * 本機檔案不足以佐證該認定者(憑證不帶accountUuid, 且其登入期限與該槽位所存者不同, 或與另一槽位所存者相差在一分鐘以內; 見claudeLiveOwner), 取得鎖之前先以opt.funGetQuota問一次該權杖屬於誰(連網, 只讀, 最多10秒), 其餘之切換不連網. 屬另一帳號者寫回該帳號之槽位(比較新舊同上; 該槽位沒有到期時刻者視為較新, 不寫而備份使用中之憑證; 沒有槽位, 或槽位夾內既無憑證亦無帳號資訊者, 改為備份使用中之憑證至_backup), 全域設定所記帳號之槽位憑證不動, 並於warnings指名兩個帳號, 結果之from為實際所屬者; 問不到者, 給了opt.expectFrom(自動輪換)即以code為'OWNER_UNCONFIRMED'之Error reject而不切換, 否則照上述認定寫回, 之前先備份該槽位原有之憑證並警告; 問不到而只憑email認定, 又有槽位之憑證檔讀不到者, 與認不出屬於誰者相同: 先備份使用中之憑證(_backup之kept-live-credentials.json)再拒絕, 訊息寫明備份與處置.
 * 使用中憑證不屬全域設定所記之帳號者, 該帳號已於本套件以外被切離: 其槽位比照外部切換偵測標記「可能過期」(近期由維持登入核對為最新者不標); 目標正是該帳號而被標記者, 以code為'SLOT_STALE'拒絕.
 * 標記先前帳號之槽位失敗(槽位讀不到, 或meta.json寫不進去)者不中止切換, 於warnings指名該帳號與處置; 目標正是未能標記之帳號者, 比照已標記者以'SLOT_STALE'拒絕.
 * 標記讀不到或毀損者, 先把使用中憑證與全域設定所記帳號之槽位憑證備份至同一資料夾, 再以code為'SWITCH_MARKER_UNREADABLE'之Error reject, 不切換.
 * 寫入槽位、憑證與全域設定之前皆當場核對各鎖仍為自己持有, 已被他方接手者不再寫入受該鎖保護之檔, 以code為'LOCK_LOST'之Error reject.
 * 目標即使用中帳號時, 全域設定之oauthAccount不屬該帳號者(前一次切換未完成)補寫並於warnings註明, already仍為true.
 * 目標槽位標記「可能過期」(且非目前使用中)者拒絕切換, 不設強制旗標; 處置為以claudeLogin重新登入該帳號.
 * 目標帳號正由另一行程借用(見openClaudeIdle)者, 以code為'ACCOUNT_BORROWED'之Error reject, 任何檔皆未動: 同一份登入分在兩處使用, 換新其一即使另一作廢; 等該行程結束後再切換. 使用中帳號之槽位借用中者(借用之後才在本套件以外登入該帳號), 步驟1不寫回而改備份使用中之憑證.
 *
 * 切換後, 已開啟之Claude Code session能否接續取決於環境變數CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG(見getSessionHint).
 *
 * 每次呼叫皆追加步驟日誌(預設<slotsRoot>/_switch.log, 逾1MB改名為<檔>.1): 開始(觸發來源、from -> to、本機Claude Code版本)、各步驟之成敗、警告、失敗時之錯誤類別與代碼、結束結果, 不含任何權杖; 寫不進時照常切換, warnings多一筆. 版本只在取鎖之前取得(上限5秒), 取不到記未知.
 *
 * @param {String} email 輸入目標帳號之名稱(槽位夾名)或其現在之email
 * @param {Object} [opt={}] 輸入設定物件, 見getClaudePaths
 * @param {String} [opt.expectFrom] 輸入預期之使用中帳號(比對方式同目標), 給予時於鎖內核對, 不符即不切換並回傳changed為true, 供自動輪換避免蓋掉使用者剛做之切換; 前一次切換未完成者使用中帳號未定, 亦不切換而以code為'SWITCH_PENDING'之Error reject; 須查證使用中憑證屬於誰而問不到者, 以code為'OWNER_UNCONFIRMED'之Error reject
 * @param {Function} [opt.funGetQuota=getQuotaClaude] 輸入查詢使用中之權杖屬於哪個帳號之函數, 見keepClaude; 給了而無效即reject, 預設getQuotaClaude
 * @param {String|Boolean} [opt.switchLog] 輸入切換日誌之路徑, 給false為關閉, 非預期之輸入視為未給, 預設<slotsRoot>/_switch.log
 * @param {String} [opt.trigger='library'] 輸入觸發來源, 'manual'(手動)、'rotate-once'(輪換單次)、'rotate-watch'(輪換監看)或'library'(程式庫呼叫), 只記入日誌, 非預期之輸入視為未給, 預設'library'
 * @param {String} [opt.claudeExe] 輸入claude執行檔, 只供取版本記入日誌, 見resolveClaudeExe; 給了而無效時版本記未知
 * @returns {Promise} 回傳Promise, resolve為{ from, to, already, changed, warnings }(from與to為帳號之名稱; 目標即使用中帳號而其槽位為較新之登入, 故未寫回者, 另帶slotKept: true), reject為Error; 取得鎖之後才失敗而其前已有警告者, 該Error另帶warnings(字串陣列): 重試時不一定再出現, 請一併顯示
 */
async function switchClaude(email, opt) {
    let to = normEmail(email)
    let rd = getOptReader('w-manage-ai switchClaude', opt)
    let expectFrom = rd.strict('expectFrom', '', isEmail, 'an email address')
    expectFrom = expectFrom === '' ? '' : normEmail(expectFrom)
    let funGetQuota = rd.strict('funGetQuota', getQuotaClaude, isfun, 'a function')
    let p = getClaudePaths(opt)
    let log = await openSwitchLog({ opt: readSwitchLogOpt(rd), slotsRoot: p.slotsRoot, to, funFrom: () => getActiveClaude(p) })

    //step, 目前所在之步驟(失敗時寫入日誌); refused, 切換前拒絕之原因; undo, 憑證寫妥後之失敗(更新標記或步驟4)之還原結果或步驟5讀不到檔之說明{ err: 原錯誤, note: 日誌說明 }
    let step = '讀取目標槽位'
    let refused = ''
    let undo = null
    let warnings = []
    let told = [] //釋放鎖而再問一次者, 其前已有之警告: 重判時不重複
    let warn = (w) => {
        if (!told.includes(w)) {
            warnings.push(w)
            log.write(`警告: ${w}`)
        }
    }

    //findTarget, 沒有以目標為名之槽位時, 依各槽位與全域設定所記之email對到其帳號之槽位(見claudeSlots之targetOf), 對不到或讀不到者照原樣(目標不存在)
    let findTarget = async () => {
        try {
            return targetOf(to, await readLive(p), await scanSlots(p.slotsRoot))
        }
        catch (err) {
            return null
        }
    }

    //readTarget, 讀取並核對目標槽位, 不可切換過去者拋錯, 訊息一律指名須以claudeLogin登入之帳號; 讀不到或內容不完整者另帶槽位名與檔名
    let target = null
    let tInfo = null
    let readTarget = async () => {
        target = await scanSlot(slotDirOf(p.slotsRoot, to))
        if (target === null || isBlank(target)) {
            target = await findTarget()
            if (target !== null && target.email !== to) {
                log.write(`目標 ${to} 為槽位 ${target.email} 之帳號`)
                to = target.email
            }
        }
        if (target === null || isBlank(target)) {
            refused = '目標槽位不存在'
            throw new Error(`target account not found in slots: run claudeLogin ${to} to add it first`)
        }
        if (target.err) {
            throw Object.assign(new Error(`${target.err.message}: sign in to ${to} again with claudeLogin`), { file: target.err.file })
        }
        tInfo = target.info
        if (!tInfo.valid) {
            refused = '目標憑證無效'
            throw new Error(`target slot has invalid credentials: run claudeLogin ${to} to sign in to it again`)
        }
        if (tInfo.refreshTokenExpiresAt && tInfo.refreshTokenExpiresAt <= Date.now()) {
            refused = '目標登入已過期'
            throw new Error(`target login has expired: run claudeLogin ${to} to sign in to it again`)
        }
    }

    //isExpected, 全域設定所記之帳號是否即opt.expectFrom所指者
    let isExpected = (live, slots) => accountOf(live, slots).email === (targetOf(expectFrom, live, slots)?.email ?? expectFrom)

    //peek, 取得鎖之前試判使用中憑證屬於誰, 須問者即先問; 其後於鎖內必拒絕或不切換者不問
    let peek = async (answerOf) => {
        let live = await readLive(p)
        let marker = await readMarker(p, live)
        let slots = await scanSlots(p.slotsRoot)
        let refuses = marker.state === 'bad' || (expectFrom !== '' && (marker.state === 'pending' || !isExpected(live, slots)))
        if (live.cred && !refuses) {
            identifyLive({ live, slots, marker, answerOf })
        }
    }
    let onAsked = (a) => log.write(`查詢使用中之憑證屬於哪個帳號: ${a.email === '' ? `問不到(${a.why})` : safeEmail(a.email)}`)

    try {
        if (hasLeft(p.slotsRoot)) {
            //前次換新中斷而留下者先復原: 目標槽位可能正是該槽位
            step = '取得鎖'
            for (let w of await settleSlots(p.slotsRoot, SLOTS_WAIT_MS)) {
                warn(w)
            }
            step = '讀取目標槽位'
        }
        await readTarget() //目標不能用者於此即拒絕, 尚未取得鎖, 不動任何檔(使用中之登入未存回亦未備份)

        //withBorrows, 目標帳號借用中者拒絕, 其餘執行fn; 於槽位鎖內而在取得Claude Code之鎖之前: 讀取借用登記可能須列出行程(常逾1秒), 不得使使用中之Claude Code等候
        let withBorrows = async (borrows, fn) => {
            let rec = borrows.length === 0 ? null : borrowOf(borrows, target.slotDir, await scanSlots(p.slotsRoot))
            if (rec !== null) {
                refused = '目標帳號正由另一行程借用'
                throw borrowedErr(to, rec, 'so it can not be switched to', 'switch again')
            }
            return fn(borrows)
        }

        //change, 於鎖內執行切換; 須先問帳號而尚無答案者不寫任何檔即返回null(見withAnswer)
        let locks = [...p.credLocks, p.configLock]
        let change = (answerOf) => withSlotsLock(p.slotsRoot, async (chkSlots, recovered) => withBorrows(await readBorrows(p.slotsRoot), (borrows) => withDirLocks(locks, async (chkHeld) => {
            log.write('取得Claude Code之鎖: 成功')
            for (let w of recovered) {
                warn(w)
            }
            step = '讀取使用中帳號'
            let live = await readLive(p)
            let from = ''

            //偵測未經本套件之切換(失敗即中止切換: 目標可能正是應標記者)
            step = '偵測外部切換'
            let { marker, unmarked, warnings: notes } = await detectLive(p, live, true)
            for (let w of notes) {
                warn(w)
            }
            step = '讀取使用中帳號'

            //前一次切換未完成: 標記讀不到者一律拒絕, 自動輪換(給了expectFrom)不猜測
            if (marker.state === 'bad') {
                refused = `未完成切換之標記 ${marker.name} 讀不到`
                throw markerBadErr(marker, await keepBeforeRefuse(p, live))
            }
            if (marker.state === 'pending' && expectFrom !== '') {
                refused = '前一次切換未完成'
                throw genErr('SWITCH_PENDING', 'the last switch did not finish, run a switch without expectFrom to finish it')
            }

            //核對使用中帳號仍為預期者, 不符即不動任何檔
            let slots = await scanSlots(p.slotsRoot)
            let named = accountOf(live, slots).email //全域設定所記之帳號
            if (expectFrom !== '' && !(live.cred && isExpected(live, slots))) {
                let cur = live.cred ? named : ''
                log.write(`切換結束: 未切換(使用中帳號不符預期: 預期 ${expectFrom}, 現為 ${safeEmail(cur)})`)
                return { from: cur, to, already: false, changed: true, warnings }
            }

            //1.使用中之登入: 認定屬於哪個帳號(owner), 比較新舊並存回其槽位; 先於其後之拒絕, 故取得鎖之後因目標而拒絕者, 使用中之登入皆已保住(取得鎖之前即因目標而拒絕者不在此列, 見上)
            step = '步驟1 寫回使用中帳號至槽位'
            for (let w of skippedNotes(slots)) {
                warn(w)
            }
            let owner = null
            let saved = null //settleLive之結果
            let isLeft = false //全域設定所記之帳號是否已於本套件以外被切離
            let isOther = false //是否另警告使用中之登入屬於誰與存於何處
            if (live.cred) {
                owner = identifyLive({ live, slots, marker, answerOf })
                if (owner === null) {
                    told = [...warnings]
                    return null
                }
                //憑證檔讀不到之槽位可能正是所屬者, 而除全域設定之email外別無佐證者, 視同認不出
                if (owner.state === 'none' || (owner.state === 'unknown' && owner.by === 'email' && slots.some((s) => s.err && s.err.file === '.credentials.json'))) {
                    throw unknownLiveErr({ p, live, slots })
                }
                if (owner.state === 'unknown' && expectFrom !== '') {
                    refused = `未能查證使用中之憑證屬於哪個帳號(${owner.why})`
                    throw genErr('OWNER_UNCONFIRMED', `could not confirm which account the live credentials belong to (${owner.why}), nothing was switched`)
                }
                from = owner.email
                isLeft = named !== '' && from !== named && from !== to && !isCutHere(marker)
                isOther = isLeft || (from !== named && owner.asked)
                let chkBoth = () => {
                    chkHeld()
                    chkSlots()
                }
                saved = await settleLive({ p, live, who: owner, marker, chkHeld: chkBoth, borrows, source: 'switch-out', make: true, keepName: 'credentials.json', leaving: from !== to })
                for (let w of saved.warnings) {
                    warn(w)
                }
                if (owner.state === 'unknown' && !saved.guessed && saved.state !== 'unreadable') {
                    warn(unsureNote(owner, saved))
                }
                else if (saved.note !== '') {
                    warn(saved.note)
                }
                else if (saved.asideNote !== '' && !isOther) {
                    warn(saved.asideNote)
                }
                if (saved.made) {
                    warn('live account was not in slots, saved it automatically')
                }
                log.write(`${step}: ${SAVED_LOG[saved.borrowed ? 'borrowed' : saved.state](safeEmail(from), saved.kept !== '')}`)
            }
            else {
                log.write(`${step}: 略過(無使用中憑證)`)
                warn('no live credentials, nothing saved before switching')
            }

            //使用中憑證不屬全域設定所記之帳號(named)者, 該帳號已於本套件以外被切離: 比照偵測外部切換標記其槽位(目標即使用中帳號者由finishActive標記並更正全域設定); 不論標記成敗皆警告使用中之登入屬於誰與存於何處
            try {
                if (isLeft) {
                    step = '偵測外部切換'
                    let left = await markLeft(p, named, { force: true })
                    unmarked = [...unmarked, ...left.unmarked]
                    for (let w of detectNotes(left)) {
                        warn(w)
                    }
                }
            }
            finally {
                let again = `: sign in to it with ${isEmail(from) ? 'claudeLogin' : 'Claude Code'} to use it again`
                if (!isOther && saved !== null && saved.state === 'no-slot') {
                    warn(`${notSavedNote(from, saved)}${again}`)
                }
                if (isOther) {
                    warn(`${ownerNote(from, named)}; ${saved.how}${saved.state === 'no-slot' ? again : ''}${named === '' ? '' : '; the credentials in the slot of the account in the global config were left as they are'}`)
                }
            }
            if (saved !== null && saved.state === 'unreadable') {
                step = '步驟1 寫回使用中帳號至槽位'
                throw unreadableErr(owner.slot, saved.kept)
            }

            //目標槽位以鎖內重讀者為準(鎖外讀取後claudeLogin可能已改寫, 步驟1可能剛寫入, 上列標記亦可能即標於目標)
            step = '讀取目標槽位'
            await readTarget()
            //目標槽位可能過期(含應標記而標記不了)者拒絕(目標即使用中帳號者除外: 步驟1寫回其最新憑證; 只是email相同而accountUuid不同者, owner.slot為null, 不算同一帳號)
            if ((isStale(target) || unmarked.includes(to)) && !(owner !== null && owner.slot !== null && from === to)) {
                refused = '目標槽位可能過期'
                throw genErr('SLOT_STALE', 'target slot may be stale (that account was switched away outside this package, its saved token may no longer work): sign it in again with claudeLogin')
            }

            if (owner !== null && from === to) {
                step = '核對全域設定之oauthAccount'
                await finishActive({ p, live, target, owner, marker, chkHeld, log, warn })
                let slotKept = saved.state !== 'saved'
                if (slotKept) {
                    let held = saved.asideNote === '' || saved.held === HELD.newer ? 'already holds newer credentials of the login in use' : 'holds credentials taken as newer than the ones in use'
                    warn(saved.state === 'current'
                        ? `the slot of ${to} ${held}, so the slot was left as it is; to use them, switch to another account and back`
                        : `the slot of ${to} holds a newer login than the one in use, so the slot was left as it is; to use the newer login, switch to another account and back`)
                }
                log.write(`切換結束: 未切換(目前已是 ${to}, ${slotKept ? '槽位所存者較新, 未同步' : '其最新憑證已同步至槽位'})`)
                return { from, to, already: true, changed: false, ...(slotKept ? { slotKept } : {}), warnings }
            }

            //marks, 標記兩階段之原文(目標即使用中帳號者不留標記); 於偵測外部切換(可能更新使用中帳號之紀錄)之後、寫入任何使用中之檔之前取: 紀錄讀不到者在此拒絕, 使用中之檔未動
            step = '讀取使用中帳號之紀錄'
            let marks = await markerTexts(p, live, to)

            //2.備份全域設定並產生其新內容(先於任何使用中之檔之寫入, 失敗即兩份檔皆未動)
            step = '步驟2 備份全域設定並產生新內容'
            let gcText = null
            if (live.gc) {
                gcText = prepareConfig(p.slotsRoot, live.gc, target.oauthAccount)
                log.write(`${step}: 成功`)
            }
            else {
                log.write(`${step}: 略過(找不到全域設定)`)
            }

            //3.留下標記後寫入目標憑證(原文照寫); 標記寫不進去或憑證寫入失敗者, 兩份檔皆未動
            step = '步驟3 寫入目標憑證'
            chkHeld()
            step = '步驟3 留下未完成切換之標記'
            writeMarker(p, marks.before)
            let mark = marks.before //目前標記之原文
            step = '步驟3 寫入目標憑證'
            //unmark, 使用中之檔未動或已還原時收回本次之標記; 動工前即有未完成之切換者改回其標記; 移除不了者改回wrote: false(目標憑證已不在使用中, 其後不得再認定為目標帳號)
            let unmark = async () => {
                let back = marker.state === 'pending' ? marker.text : ''
                let code = await removeMarker(p, mark, back)
                if (code === '') {
                    return
                }
                if (back === '' && mark === marks.after) {
                    await removeMarker(p, mark, marks.before)
                }
                log.write(`警告: ${markerPending(code)}`)
            }
            try {
                chkHeld()
                chkSlots() //目標憑證讀自槽位: 槽位鎖已被接手者, 該憑證可能正被換新而作廢
                writeTextAtomic(p.credPath, target.credText)
            }
            catch (err) {
                await unmark()
                throw err
            }
            log.write(`${step}: 成功`)

            //憑證已寫妥: 標記改為wrote: true; 其後4.寫入全域設定(只替換oauthAccount)
            //任一步失敗即還原使用中憑證, 使兩份檔仍同屬切換前之帳號(還原只寫憑證檔, 故只須憑證鎖仍為自己持有)
            step = '步驟3 更新未完成切換之標記'
            try {
                chkHeld()
                writeMarker(p, marks.after)
                mark = marks.after
                step = '步驟4 寫入全域設定之oauthAccount'
                if (gcText !== null) {
                    chkHeld()
                    writeTextAtomic(p.globalConfigPath, gcText)
                }
            }
            catch (err) {
                try {
                    chkHeld(p.credLocks.map((l) => l.dir))
                    restoreCred(p.credPath, live.credText)
                }
                catch (errUndo) {
                    //目標憑證仍在使用中: 標記尚未改寫者再試一次(內容仍為自己所寫才改), 使其後認得出憑證所屬
                    await removeMarker(p, marks.before, marks.after)
                    undo = { err, note: `還原使用中憑證: 失敗 ${errBrief(errUndo)}; 使用中憑證與全域設定不一致, 須再執行一次切換` }
                    throw genErr('SWITCH_INCOMPLETE', 'switch incomplete: the live credentials and the global config (oauthAccount) belong to different accounts, please run the switch again', { cause: err })
                }
                undo = { err, note: '還原使用中憑證: 成功(已還原為切換前之內容)' }
                await unmark()
                throw err
            }
            if (gcText !== null) {
                log.write(`${step}: 成功`)
            }
            else {
                log.write(`${step}: 略過(找不到全域設定)`)
                warn('global config not found, oauthAccount not written')
            }

            //兩份檔皆已寫妥: 先記下使用中帳號再移除標記(其後之核對失敗或中斷, 皆不致把切離之帳號誤判為外部切換)
            try {
                for (let w of await recordSwitch(p, { email: target.oauthAccount.emailAddress, accountUuid: slotUuid(target) })) {
                    warn(w)
                }
            }
            catch (err) {
                warn(noRecord(err))
            }
            let left = await removeMarker(p, mark)
            if (left !== '') {
                warn(markerLeft(left))
            }

            //5.回讀核對
            step = '步驟5 回讀核對'
            let after = null
            try {
                after = await readLive(p)
            }
            catch (err) {
                undo = { err, note: '使用中憑證與全域設定皆已寫為目標帳號, 只是未能回讀核對' }
                throw genErr('SWITCH_UNVERIFIED', 'switched, but the live files could not be read back to verify; run claudeList to check the active account', { cause: err })
            }
            let aInfo = after.cred ? getCredInfo(after.cred.json) : null
            if (!aInfo || (tInfo.accountUuid && aInfo.accountUuid !== tInfo.accountUuid) || (!tInfo.accountUuid && after.cred.text !== target.credText)) {
                throw new Error('verify failed: live credentials are not the target account after writing')
            }
            log.write(`${step}: 成功`)
            if (live.gc && !isProfileOf(after.oauthAccount, target)) {
                warn('verify: global config oauthAccount is not the target account')
            }
            log.write(`切換結束: 已切換 ${safeEmail(from)} -> ${to}`)
            log.write(getSessionHint())
            return { from, to, already: false, changed: false, warnings }
        })))

        let result = await withAnswer({ p, funGetQuota, onAsked }, peek, async (answerOf) => {
            step = '取得鎖'
            let slotsHeld = await change(answerOf)
            for (let w of [...lockNotes(slotsHeld.result), ...lockNotes(slotsHeld)]) {
                warn(w)
            }
            return slotsHeld.result.result
        })
        if (log.errorCode() !== '') {
            result.warnings.push(`switch log not written (code ${log.errorCode()})`)
        }
        return result
    }
    catch (err) {
        if (refused !== '') {
            log.write(`切換結束: 未切換(${refused})`)
        }
        else if (undo) {
            log.failure(step, undo.err, undo.note)
        }
        else {
            log.failure(step, err)
        }
        if (warnings.length > 0) {
            err.warnings = warnings
        }
        throw err
    }
}


export { getLoginEnv, saveLogin, loginClaude, captureClaude, listClaude, readActive, getActiveClaude, switchClaude, settleLive, SAVED_OTHER, KEPT_LIVE, noteLeft, slotStateOf, canSwitchTo, backupCred, detectExternal, unreadableErr, unknownLiveErr, NO_COPY }
