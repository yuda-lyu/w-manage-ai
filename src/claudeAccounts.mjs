import fs from 'fs'
import path from 'path'
import { spawn } from 'child_process'
import isestr from 'wsemi/src/isestr.mjs'
import isobj from 'wsemi/src/isobj.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import genErr from 'wsemi/src/genErr.mjs'
import delay from 'wsemi/src/delay.mjs'
import fsReadText from 'wsemi/src/fsReadText.mjs'
import fsDeleteFolder from 'wsemi/src/fsDeleteFolder.mjs'
import fsDeleteFileSafe from 'wsemi/src/fsDeleteFileSafe.mjs'
import getQuotaClaude from 'w-dispatch-ai/src/quota/getQuotaClaude.mjs'
import { getClaudePaths, resolveClaudeExe } from './claudePaths.mjs'
import { getQuota, pickWindows } from './claudeQuota.mjs'
import { withDirLocks, lockNotes } from './dirLock.mjs'
import { readJsonFile, writeTextAtomic, getCredInfo, normEmail, isEmail, slotDirOf, readSlot, writeSlot, listSlotDirs, stringifyLike } from './claudeStore.mjs'
import { getSessionHint, readSwitchLogOpt, openSwitchLog, appendSwitchNote, safeEmail, errBrief } from './claudeSwitchLog.mjs'
import { identityOf, needsDetect, detectSwitch, recordSwitch, isStale } from './claudeActive.mjs'
import { readLive, profileEmail, sameAccount, isProfileOf, readMarker, isUnfinished, markerBadErr, markerTexts, writeMarker, removeMarker, findOwner, isGuess } from './claudeOwner.mjs'


function runInherit(exe, args, env) {
    return new Promise((resolve) => {
        let cp = spawn(exe, args, { stdio: 'inherit', env, windowsHide: false })
        cp.on('error', (err) => resolve({ code: null, error: err }))
        cp.on('exit', (code) => resolve({ code, error: null }))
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

    //登入前記下使用中之帳號, 登入後比對(登入應只寫入暫存資料夾, 若使用中之帳號被改動即警告)
    let livePaths = getClaudePaths({})
    let before = await readLive(livePaths)
    let fp = (live) => `${live.cred ? live.cred.text : ''}|${live.oauthAccount ? live.oauthAccount.accountUuid : ''}`

    let staging = path.join(slotsRoot, `_login-${Date.now()}`)
    fs.mkdirSync(staging, { recursive: true })
    let failStaging = (msg) => Object.assign(new Error(msg), { staging })

    let args = ['auth', 'login', '--claudeai']
    if (preEmail !== '') {
        args.push('--email', preEmail.trim())
    }
    let env = getLoginEnv(process.env, staging)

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
    let oauthAccount = g && isobj(g.json) && isobj(g.json.oauthAccount) ? g.json.oauthAccount : null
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


//detectNotes, 偵測結果轉成警告字樣(不含任何權杖)
let detectNotes = (det) => [
    ...det.warnings,
    ...det.marked.map((email) => `account switched outside this package (was ${email}); the slot of ${email} may be stale: sign it in again (claudeLogin) or run claudeCapture while it is active`),
]


//detectLive, 於鎖內判定外部切換並移除已作廢之標記(live為鎖內所讀); 有未完成之切換者不判定(兩份使用中之檔可能不屬同一帳號); 回傳{ marker, warnings }, marker為readMarker之結果
//作廢之標記而目標憑證確已寫入者, 其後使用中者即標記之目標帳號, 不是紀錄所記之先前帳號(見detectSwitch之left); 尚未寫入憑證即中斷者使用中一直是先前帳號, 照一般之外部切換判定
//先判定再移除: 判定失敗或使用中帳號不可辨時留著標記, 下次再判
async function detectLive(p, live) {
    let marker = await readMarker(p, live)
    if (isUnfinished(marker)) {
        return { marker, warnings: [] }
    }
    let left = marker.state === 'void' && marker.wrote ? { email: marker.to, at: marker.at, record: marker.record } : null
    let det = await detectSwitch(p, live, { left })
    let warnings = detectNotes(det)
    if (marker.state === 'void' && det.judged) {
        let code = await removeMarker(p, marker.text)
        if (code !== '') {
            warnings.push(markerLeft(code))
        }
    }
    return { marker, warnings }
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


/**
 * 把目前使用中(Claude Code正在用)之帳號存成槽位(重寫該槽位, 清除其「可能過期」標記); 之前先偵測外部切換
 *
 * 沒有未完成之切換者直接存入全域設定所記帳號之槽位, 不讀其他槽位, 故可用以重建該帳號毀損之槽位, 亦不因其他槽位毀損而失敗
 * 前一次切換未完成者, 憑證屬於哪個帳號之認定同switchClaude: 屬其目標帳號者存入該帳號之槽位, 不存入全域設定所記之先前帳號; 此時須比對各槽位, 讀不到或格式不合者略過並於warnings註明. 收錄不了結該次切換(標記仍在), 只憑標記或email認定者之警告寫明須先切換一次
 * 槽位原有之憑證與所存者不同時, 重寫之前先備份至<slotsRoot>/_backup/replaced-credentials.json.<時間>.bak(與既有備份相同者不重複備份, 只留最近5份); 備份寫不進去即reject而不重寫槽位
 *
 * @param {Object} [opt={}] 輸入設定物件, 見getClaudePaths
 * @param {String|Boolean} [opt.switchLog] 輸入切換日誌之路徑, 給false為關閉, 見switchClaude
 * @returns {Promise} 回傳Promise, resolve為{ email, slotDir, info, warnings }, reject為Error
 */
async function captureClaude(opt) {
    let rd = getOptReader('w-manage-ai captureClaude', opt)
    let { switchLog } = readSwitchLogOpt(rd)
    let p = getClaudePaths(opt)
    let warnings = await detectExternal(p, switchLog)
    let live = await readLive(p)
    if (!live.cred) {
        throw new Error('no live credentials: please sign in with Claude Code first')
    }
    if (!live.oauthAccount) {
        throw new Error('no live account profile (oauthAccount) in global config')
    }
    let marker = await readMarker(p, live)
    if (marker.state === 'bad') {
        throw markerBadErr(marker, await keepBeforeRefuse(p, live))
    }
    let info = getCredInfo(live.cred.json)
    let own = null //憑證所屬之槽位, 只在全域設定之帳號不是憑證所屬者時有值
    if (marker.state === 'pending') {
        let all = await scanSlots(p.slotsRoot)
        warnings.push(...all.filter((s) => s.err).map((s) => `slot ${path.basename(s.slotDir)} skipped: ${s.err.file} can not be read`))
        let owner = findOwner({ live, slots: all.filter((s) => !s.err), marker })
        if (owner === null) {
            throw new Error('can not identify the live account, please sign in with Claude Code again')
        }
        if (isGuess(owner, marker)) {
            warnings.push(keepGuessed(p.slotsRoot, live, owner, GUESSED_CAPTURE))
        }
        if (owner.slot !== null && owner.email !== profileEmail(live.oauthAccount) && !isProfileOf(live.oauthAccount, owner.slot)) {
            own = owner.slot
        }
    }
    else if (info.accountUuid && isestr(live.oauthAccount.accountUuid) && info.accountUuid !== live.oauthAccount.accountUuid) {
        throw new Error('live credentials and account profile belong to different accounts, please retry later')
    }
    let email = own ? own.email : normEmail(live.oauthAccount.emailAddress)
    let slotDir = own ? own.slotDir : slotDirOf(p.slotsRoot, email)
    let note = await keepReplaced(p.slotsRoot, slotDir, live.cred.text)
    if (note !== '') {
        warnings.push(note)
    }
    writeSlot(slotDir, { credText: live.cred.text, oauthAccount: own ? own.oauthAccount : live.oauthAccount, source: 'capture' })
    return { email, slotDir, info, warnings }
}


//scanSlots, 讀取全部槽位, 每筆另帶slotDir與info; 任一檔讀不到或格式不合之槽位不中斷, 該筆之email為槽位名、憑證視為無效, 並帶err(其file為檔名)
async function scanSlots(slotsRoot) {
    let slots = []
    for (let dir of listSlotDirs(slotsRoot)) {
        let s = null
        try {
            s = await readSlot(dir)
        }
        catch (err) {
            s = { email: path.basename(dir).toLowerCase(), credText: '', cred: null, oauthAccount: {}, meta: {}, err }
        }
        if (s) {
            slots.push({ ...s, slotDir: dir, info: getCredInfo(s.cred) })
        }
    }
    return slots
}


//readAllSlots, 讀取全部槽位, 任一槽位讀不到或格式不合即拋出該錯誤
async function readAllSlots(slotsRoot) {
    let slots = await scanSlots(slotsRoot)
    let bad = slots.find((s) => s.err)
    if (bad) {
        throw bad.err
    }
    return slots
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


//backupCred, 備份憑證原文; 與既有備份相同者以現在之時間重寫一份並刪去舊者: 同一狀態下反覆重試不致把其他備份擠掉, 而警告所指者恆為剛寫入之一份(留用舊檔者, 使用者取最近一份即取到別份, 且可能下一次即被刪除)
function backupCred(slotsRoot, name, text) {
    let dir = path.join(slotsRoot, '_backup')
    let names = []
    try {
        names = listBackups(dir, name)
    }
    catch (err) {
        //備份資料夾尚不存在或列舉不了者照常備份
    }
    let dups = names.filter((n) => fsReadText(path.join(dir, n)).success === text) //讀不到之備份視為不同
    backupText(slotsRoot, name, text, dups)
}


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
    if (owner.slot !== null) {
        backupCred(slotsRoot, 'slot-credentials.json', owner.slot.credText)
    }
    return texts[owner.by]
}


//keepReplaced, 收錄重寫槽位之前, 其原有之憑證與所存者(text)不同時先備份原文, 不論其內容是否合法(毀損之槽位亦可收錄重建); 讀不到者重試後仍不行即無從備份; 回傳警告, 無則為''
//另用一個檔名: 正常收錄同一帳號之換發權杖亦備份, 與keepGuessed共用份數者, 連續收錄數次即擠掉其警告所指之備份
async function keepReplaced(slotsRoot, slotDir, text) {
    let fp = path.join(slotDir, '.credentials.json')
    let r = fsReadText(fp)
    for (let i = 0; r.error && r.error.code !== 'ENOENT' && i < 5; i++) { //重試次數與間隔同readJsonFile
        await delay(100)
        r = fsReadText(fp)
    }
    if (r.error) {
        return r.error.code === 'ENOENT' ? '' : `the credentials this slot had could not be read (code ${r.error.code ?? 'unknown'}), so no copy of them was kept in the _backup folder`
    }
    if (r.success !== text) {
        backupCred(slotsRoot, 'replaced-credentials.json', r.success)
    }
    return ''
}


//keepBeforeRefuse, 標記毀損而拒絕之前, 先備份使用中憑證與全域設定所記帳號之槽位憑證: 其後之處置(重新登入、刪除標記再切換)會蓋掉兩者之一; 回傳拒絕訊息中之備份說明
async function keepBeforeRefuse(p, live) {
    let kept = []
    let email = profileEmail(live.oauthAccount)
    let slot = null
    try {
        slot = isEmail(email) ? await readJsonFile(path.join(slotDirOf(p.slotsRoot, email), '.credentials.json')) : null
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
    let r = fsDeleteFileSafe(credPath, { retries: 10 }) //重試次數同writeTextAtomic
    if (r.error) {
        let text = `can not remove ${path.basename(credPath)}`
        throw isestr(r.error.code) ? genErr(r.error.code, text) : new Error(text)
    }
}


//canSwitchTo, 槽位(readAllSlots之元素)是否可切換過去: 憑證完整、登入未過期且未標記可能過期
function canSwitchTo(s, now) {
    let loginOk = !s.info.refreshTokenExpiresAt || s.info.refreshTokenExpiresAt > now
    return s.info.valid && loginOk && !isStale(s)
}


/**
 * 列出全部槽位與目前使用中之帳號(不含任何權杖)
 *
 * switchable為可切換: 非使用中、槽位憑證有效、登入(refresh token)未過期, 且未標記「可能過期」.
 * 列出前先偵測未經本套件之切換(見claudeActive): 使用中帳號與本套件紀錄不符者, 把紀錄中之先前帳號槽位標記可能過期, 該列另帶stale: true(未標記者無此鍵).
 * 槽位內任一檔讀不到或格式不合(不是合法JSON, 或內容不是物件)者不使整份清單失敗: 該列之email為槽位名, 不可切換, 另帶unreadable為該檔名(讀得到者無此鍵), 其額度為error之'unreadable-slot'.
 * opt.withQuota為true時另以額度查詢函數唯讀查各帳號之額度(access token剩60秒以上者才查; 使用中帳號用Claude Code之設定資料夾, 其餘用槽位資料夾), 不刷新權杖、不送推論請求.
 *
 * @param {Object} [opt={}] 輸入設定物件, 見getClaudePaths
 * @param {Boolean} [opt.withQuota=false] 輸入是否查詢各帳號之額度, 非布林視為未給, 預設false
 * @param {Function} [opt.funGetQuota=getQuotaClaude] 輸入額度查詢函數, 格式同rotateClaude之opt.funGetQuota, 非函數視為未給, 預設getQuotaClaude
 * @param {String|Boolean} [opt.switchLog] 輸入切換日誌之路徑(記偵測結果), 給false為關閉, 見switchClaude
 * @returns {Promise} 回傳Promise, resolve為[{ email, active, switchable, subscriptionType, accessTokenExpiresInMin, refreshTokenExpiresInDays, source, savedAt, stale, unreadable }]; withQuota為true時每列另帶quotaState與quota: quotaState為'ok'(已查到, quota為{ ok, windows: [{ label, usedPercent, resetAt, scope }], error })、'expired'(access token已過期或將於60秒內過期, 不查, quota為null)、'error'(查詢失敗, quota為{ ok: false, windows: [], error: 錯誤類別 })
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
    let owner = live.cred && isUnfinished(marker) ? findOwner({ live, slots: slots.filter((s) => !s.err), marker }) : null
    let isActive = (s) => {
        if (isUnfinished(marker)) {
            return owner !== null && owner.slot === s
        }
        if (s.err) {
            return identityOf(live) !== null && s.email === profileEmail(live.oauthAccount)
        }
        return sameAccount(liveInfo, live.oauthAccount, s)
    }
    let now = Date.now()
    let rows = slots.map((s) => {
        let active = liveInfo ? isActive(s) : false
        let info = active ? liveInfo : s.info //使用中者之效期取自使用中之憑證(Claude Code刷新後槽位副本仍為舊者)
        return {
            email: s.email,
            active,
            switchable: !active && canSwitchTo(s, now),
            subscriptionType: s.info.subscriptionType,
            accessTokenExpiresInMin: info.expiresAt ? Math.round((info.expiresAt - now) / 60000) : null,
            refreshTokenExpiresInDays: info.refreshTokenExpiresAt ? Math.round((info.refreshTokenExpiresAt - now) / 864000) / 100 : null,
            source: s.meta.source || '',
            savedAt: s.meta.savedAt || '',
            ...(isStale(s) ? { stale: true } : {}),
            ...(s.err ? { unreadable: s.err.file } : {}),
        }
    })
    if (withQuota) {
        for (let i = 0; i < rows.length; i++) {
            let row = rows[i]
            let s = slots[i]
            if (!s.info.valid) {
                row.quota = { ok: false, windows: [], error: s.err ? 'unreadable-slot' : 'invalid-credentials' }
                row.quotaState = 'error'
                continue
            }
            let expiresAt = row.active ? liveInfo.expiresAt : s.info.expiresAt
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
 * @returns {Promise} 回傳Promise, resolve為email字串, 未登入或憑證與帳號資訊不屬同一帳號(含前一次切換未完成)時為空字串
 */
async function getActiveClaude(opt) {
    let p = getClaudePaths(opt)
    let live = await readLive(p)
    if (!live.cred || !live.oauthAccount) {
        return ''
    }
    let email = profileEmail(live.oauthAccount)
    let info = getCredInfo(live.cred.json)
    if (info.accountUuid && isestr(live.oauthAccount.accountUuid)) {
        return info.accountUuid === live.oauthAccount.accountUuid ? email : ''
    }
    let marker = await readMarker(p, live)
    if (isUnfinished(marker)) {
        let owner = findOwner({ live, slots: await readAllSlots(p.slotsRoot), marker })
        return owner !== null && owner.email === email ? email : ''
    }
    return email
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
 * 步驟(皆在Claude Code之憑證鎖與設定鎖內): 偵測未經本套件之切換(見claudeActive) 1.重讀使用中憑證並寫回其所屬槽位(保住最新輪替之refresh token) 2.備份全域設定並產生只替換oauthAccount之新內容 3.留下未完成切換之標記(不含權杖, wrote為false)後原子寫入目標憑證, 再把標記改為wrote: true 4.原子寫入全域設定, 記下使用中帳號並移除標記 5.回讀核對
 * 步驟1之前先讀使用中帳號之紀錄(供標記記下其識別; 目標即使用中帳號者不需), 紀錄存在而讀不到者即拒絕, 使用中之檔與槽位皆未動.
 * 步驟1至3之寫入目標憑證為止失敗者(含標記寫不進去)使用中憑證與全域設定皆未動; 其後之改寫標記或步驟4失敗者以切換前之原文還原使用中憑證(原無憑證檔者移除剛寫入者)後以原錯誤reject, 還原亦失敗者reject之Error之code為'SWITCH_INCOMPLETE'(兩份檔不一致, 須再執行一次切換), cause為原錯誤.
 * 步驟5讀不到檔(他方占用等, 已重試)者兩份檔皆已是目標帳號, 只是未能核對, reject之Error之code為'SWITCH_UNVERIFIED', cause為原錯誤; 讀得到而內容不符者另以'verify failed: …'reject.
 * 使用中憑證屬於哪個帳號(步驟1)之認定次序: 憑證之accountUuid、原文與某槽位逐字相同、有未完成切換之標記而其wrote為true者為標記之目標帳號、全域設定之email; 有未完成之切換而只憑後兩者認定者, 先把使用中憑證與該槽位原有之憑證備份至<slotsRoot>/_backup, 並於warnings註明三種可能與各自之還原方式.
 * 標記讀不到或毀損者, 先把使用中憑證與全域設定所記帳號之槽位憑證備份至同一資料夾, 再以code為'SWITCH_MARKER_UNREADABLE'之Error reject, 不切換.
 * 寫入槽位、憑證與全域設定之前皆當場核對各鎖仍為自己持有, 已被他方接手者不再寫入受該鎖保護之檔, 以code為'LOCK_LOST'之Error reject.
 * 目標即使用中帳號時, 全域設定之oauthAccount不屬該帳號者(前一次切換未完成)補寫並於warnings註明, already仍為true.
 * 目標槽位標記「可能過期」(且非目前使用中)者拒絕切換, 不設強制旗標; 處置為claudeLogin重登, 或該帳號使用中時claudeCapture.
 *
 * 切換後, 已開啟之Claude Code session能否接續取決於環境變數CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG(見getSessionHint).
 *
 * 每次呼叫皆追加步驟日誌(預設<slotsRoot>/_switch.log, 逾1MB改名為<檔>.1): 開始(觸發來源、from -> to、本機Claude Code版本)、各步驟之成敗、警告、失敗時之錯誤類別與代碼、結束結果, 不含任何權杖; 寫不進時照常切換, warnings多一筆. 版本只在取鎖之前取得(上限5秒), 取不到記未知.
 *
 * @param {String} email 輸入目標帳號email
 * @param {Object} [opt={}] 輸入設定物件, 見getClaudePaths
 * @param {String} [opt.expectFrom] 輸入預期之使用中帳號email, 給予時於鎖內核對, 不符即不切換並回傳changed為true, 供自動輪換避免蓋掉使用者剛做之切換; 前一次切換未完成者使用中帳號未定, 亦不切換而以code為'SWITCH_PENDING'之Error reject
 * @param {String|Boolean} [opt.switchLog] 輸入切換日誌之路徑, 給false為關閉, 非預期之輸入視為未給, 預設<slotsRoot>/_switch.log
 * @param {String} [opt.trigger='library'] 輸入觸發來源, 'manual'(手動)、'rotate-once'(輪換單次)、'rotate-watch'(輪換監看)或'library'(程式庫呼叫), 只記入日誌, 非預期之輸入視為未給, 預設'library'
 * @param {String} [opt.claudeExe] 輸入claude執行檔, 只供取版本記入日誌, 見resolveClaudeExe; 給了而無效時版本記未知
 * @returns {Promise} 回傳Promise, resolve為{ from, to, already, changed, warnings }, reject為Error; 取得鎖之後才失敗而其前已有警告者, 該Error另帶warnings(字串陣列): 重試時不一定再出現, 請一併顯示
 */
async function switchClaude(email, opt) {
    let to = normEmail(email)
    let rd = getOptReader('w-manage-ai switchClaude', opt)
    let expectFrom = rd.strict('expectFrom', '', isEmail, 'an email address')
    expectFrom = expectFrom === '' ? '' : normEmail(expectFrom)
    let p = getClaudePaths(opt)
    let log = await openSwitchLog({ opt: readSwitchLogOpt(rd), slotsRoot: p.slotsRoot, to, funFrom: () => getActiveClaude(p) })

    //step, 目前所在之步驟(失敗時寫入日誌); refused, 切換前拒絕之原因; undo, 憑證寫妥後之失敗(更新標記或步驟4)之還原結果或步驟5讀不到檔之說明{ err: 原錯誤, note: 日誌說明 }
    let step = '讀取目標槽位'
    let refused = ''
    let undo = null
    let warnings = []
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
        let held = await withDirLocks(locks, async (chkHeld) => {
            log.write('取得Claude Code之鎖: 成功')
            step = '讀取使用中帳號'
            let warn = (w) => {
                warnings.push(w)
                log.write(`警告: ${w}`)
            }
            let live = await readLive(p)
            let from = ''

            //偵測未經本套件之切換(失敗即中止切換: 目標可能正是應標記者)
            step = '偵測外部切換'
            let { marker, warnings: notes } = await detectLive(p, live)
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
            if (expectFrom !== '') {
                let cur = live.cred && live.oauthAccount ? live.oauthAccount.emailAddress.trim().toLowerCase() : ''
                if (cur !== expectFrom) {
                    log.write(`切換結束: 未切換(使用中帳號不符預期: 預期 ${expectFrom}, 現為 ${safeEmail(cur)})`)
                    return { from: cur, to, already: false, changed: true, warnings }
                }
            }

            //目標槽位以鎖內重讀者為準(鎖外讀取後claudeLogin可能已改寫)
            target = await readSlot(slotDirOf(p.slotsRoot, to))
            tInfo = target ? getCredInfo(target.cred) : { valid: false }
            if (!tInfo.valid) {
                refused = '目標憑證無效'
                throw new Error('target slot has invalid credentials, please run login again')
            }
            //owner, 使用中憑證所屬之帳號, 認不出者為null
            step = '步驟1 寫回使用中帳號至槽位'
            let owner = live.cred ? findOwner({ live, slots: await readAllSlots(p.slotsRoot), marker }) : null
            //目標槽位可能過期者拒絕(目標即使用中帳號者除外: 步驟1寫回其最新憑證; 只是email相同而accountUuid不同者, owner.slot為null, 不算同一帳號)
            if (isStale(target) && !(owner !== null && owner.slot !== null && owner.email === to)) {
                refused = '目標槽位可能過期'
                throw genErr('SLOT_STALE', 'target slot may be stale (that account was switched away outside this package, its saved token may no longer work): sign it in again with claudeLogin, or run claudeCapture while that account is active')
            }

            //marks, 標記兩階段之原文(目標即使用中帳號者不留標記); 於偵測外部切換(可能更新使用中帳號之紀錄)之後、寫回槽位之前取: 紀錄讀不到者在此拒絕, 使用中之檔與槽位皆未動
            step = '讀取使用中帳號之紀錄'
            let marks = owner !== null && owner.email === to ? null : await markerTexts(p, live, to)

            //1.使用中之帳號寫回其槽位
            step = '步驟1 寫回使用中帳號至槽位'
            if (live.cred) {
                if (owner === null) {
                    throw new Error('can not identify the live account, refuse to overwrite it; run capture or login first')
                }
                from = owner.email
                let own = owner.slot
                if (isGuess(owner, marker)) {
                    warn(keepGuessed(p.slotsRoot, live, owner, GUESSED))
                }
                if (own) {
                    chkHeld()
                    writeSlot(own.slotDir, { credText: live.cred.text, oauthAccount: isOfConfig(owner) || isProfileOf(live.oauthAccount, own) ? live.oauthAccount : own.oauthAccount, source: 'switch-out' })
                }
                else {
                    chkHeld()
                    writeSlot(slotDirOf(p.slotsRoot, from), { credText: live.cred.text, oauthAccount: live.oauthAccount, source: 'switch-out' })
                    warn('live account was not in slots, saved it automatically')
                }
                log.write(`${step}: 成功(${safeEmail(from)})`)
                if (from === to) {
                    step = '核對全域設定之oauthAccount'
                    await finishActive({ p, live, target, owner, marker, chkHeld, log, warn })
                    log.write(`切換結束: 未切換(目前已是 ${to}, 其最新憑證已同步至槽位)`)
                    return { from, to, already: true, changed: false, warnings }
                }
            }
            else {
                log.write(`${step}: 略過(無使用中憑證)`)
                warn('no live credentials, nothing saved before switching')
            }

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
                for (let w of await recordSwitch(p, { email: to, accountUuid: tInfo.accountUuid || (isestr(target.oauthAccount.accountUuid) ? target.oauthAccount.accountUuid : '') })) {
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
            if (live.gc && (!after.oauthAccount || after.oauthAccount.emailAddress.toLowerCase() !== to)) {
                warn('verify: global config oauthAccount is not the target account')
            }
            log.write(`切換結束: 已切換 ${safeEmail(from)} -> ${to}`)
            log.write(getSessionHint())
            return { from, to, already: false, changed: false, warnings }
        })
        let { result } = held
        for (let w of lockNotes(held)) {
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


export { getLoginEnv, loginClaude, captureClaude, listClaude, getActiveClaude, switchClaude, readAllSlots, canSwitchTo, detectExternal }
