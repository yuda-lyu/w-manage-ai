import fs from 'fs'
import path from 'path'
import isobj from 'wsemi/src/isobj.mjs'
import isestr from 'wsemi/src/isestr.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import isPidAlive from 'wsemi/src/isPidAlive.mjs'
import delay from 'wsemi/src/delay.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import getTrace from 'wsemi/src/getTrace.mjs'
import pm2resolve from 'wsemi/src/pm2resolve.mjs'
import genErr from 'wsemi/src/genErr.mjs'
import fsReadText from 'wsemi/src/fsReadText.mjs'
import fsDeleteFolder from 'wsemi/src/fsDeleteFolder.mjs'
import fsDeleteFileSafe from 'wsemi/src/fsDeleteFileSafe.mjs'
import getQuotaClaude from 'w-dispatch-ai/src/quota/getQuotaClaude.mjs'
import { getClaudePaths, resolveClaudeExe, toExePath } from './claudePaths.mjs'
import { lockNotes } from './dirLock.mjs'
import { readJsonFile, writeTextAtomic, getCredInfo, tokenOf, isExpired, needsLogin, loginGap, compareCred, SAME_LOGIN_MS, hasProfile, isSameId, isBlank, isRefusedName, BAD_NAME, writeSlotProfile, writeSlotMeta } from './claudeStore.mjs'
import { nameOf, scanSlot, scanSlots, credOf, slotUuid, isProfileOf, accountOf, isTwin } from './claudeSlots.mjs'
import { SLOTS_LOCK, KEEP_WAIT_MS, CLAUDE_LOCK_NAMES, WORK_NAME, acquireSlotsLock, withSlotsLock, settleSlots, hasLeft, hasRenewing, writeRenewing, removeRenewing, removeExtras } from './claudeSlotsLock.mjs'
import { readBorrows, borrowOf } from './claudeBorrow.mjs'
import { settleLive, SAVED_OTHER, backupCred, slotStateOf, detectExternal, noteLeft, unknownLiveErr } from './claudeAccounts.mjs'
import { recordKey, isRec, readRecords, profileOf, identityOf, isVerified, isStale, needsLeft } from './claudeActive.mjs'
import { readLive, readMarker, isUnfinished, incompleteReason } from './claudeOwner.mjs'
import { identifyLive, withAnswer, ownerNote } from './claudeLiveOwner.mjs'
import { readSwitchLogOpt, appendSwitchNote, safeEmail, errReason } from './claudeSwitchLog.mjs'
import { getWatch, KEEP_WATCH_NAME } from './claudeWatch.mjs'
import { startLoop } from './claudeLoop.mjs'
import { execTree, END_WAIT_MS } from './execTree.mjs'


//維持本機已存之每個Claude帳號之登入有效(R18): 使用中者由Claude Code自行換新, 只寫在它自己之設定夾, 故把較新之憑證存回槽位; 其餘以其槽位為CLAUDE_CONFIG_DIR執行claude mcp list, 由Claude Code自行換新並寫回
//本套件不呼叫權杖端點、不送推論請求(R1). 換新後舊refresh token立即作廢, 故換新與切換、收錄、登入互斥(槽位鎖, 見claudeSlotsLock), 且同一份憑證只可由一處換新: 其他設定資料夾使用中者不換
//憑證不帶帳號識別時, 全域設定之email不足以證明憑證屬於該帳號(登入時兩份檔各自寫入): 本機檔案佐證不了者, 存回之前問一次權杖屬於誰(見claudeLiveOwner); 屬另一帳號者存回該帳號之槽位, 全域設定不動(R19)


//KEEP_EVERY_MS, 常駐時維持一次之間隔
let KEEP_EVERY_MS = 600000


//SETTLE_MS, 使用中之檔須滿此毫秒未再變動才存回: 登入或切換進行中時, 兩檔可能分屬兩個帳號(全域設定另有放寬, 見settlingFile)
let SETTLE_MS = 60000


//RENEW_TIMEOUT_MS, 換新一個帳號之時限
let RENEW_TIMEOUT_MS = 60000


//ACCOUNT_MAX_MS, 處理一個帳號之最長時間: 等候槽位鎖、換新時限、確認行程樹結束(含列不出行程者). 停止監看者之等候(claudeWatch之STOP_WAIT_MS)與呼叫端之時限須大於此; 各處文件所寫之秒數由守門測試核對
let ACCOUNT_MAX_MS = KEEP_WAIT_MS + RENEW_TIMEOUT_MS + END_WAIT_MS


//YIELD_MS, 釋放槽位鎖至下次取得之間隔: 等候本鎖之切換每250毫秒試一次, 須留給它取得之機會
let YIELD_MS = 1000


//HOLD_POLL_MS、HOLD_MAX_MS, 換新之子行程結束不了時續持槽位鎖(它仍可能改寫槽位), 每隔前者查其是否已結束, 至多後者
let HOLD_POLL_MS = 1000
let HOLD_MAX_MS = 300000


//CLAUDE_LOCKS_STALE_MS, 槽位內Claude Code之鎖逾此毫秒未更新者為其行程被強制結束所留(同getClaudePaths之憑證鎖)
let CLAUDE_LOCKS_STALE_MS = 60000


//IN_USE, 帳號正由他處使用而不換新之原因(命令列依此分辨文字)
let IN_USE = {
    borrowed: 'another run is using this account',
    other: 'another settings folder is using this account',
    live: 'the live credentials belong to this account',
    mixed: 'the live credentials and the global config do not belong to the same account yet',
    noFile: 'this account is in the global config but its credentials file was not found',
    unsure: 'the live login can not be identified and may be the one of this account',
}


//RENEWED, 換新成功之附註(命令列依此分辨文字)
let RENEWED = {
    cleared: 'the stale mark was cleared',
    earlier: 'it had been renewed before, the stale mark was cleared',
}


//LIVE_GONE, 使用中之登入已不可用之原因; relogin為登入期限已到, 其餘為已被清空而依其槽位分(見goneOf), 其中unreadable與failed另附檔名或原因
let LIVE_GONE = {
    relogin: 'the live login can not be used any more',
    cleared: 'the live login was cleared and the slot of this account has no usable login either',
    usable: 'the live login was cleared, but the slot of this account still holds a usable login: switch to this account to use it',
    borrowed: 'the live login was cleared; the slot of this account holds a usable login that another run is using: switch to this account when that run has ended',
    stale: 'the live login was cleared and the slot of this account may be stale, it will be tried once when its access token has expired',
    unreadable: 'the live login was cleared and the slot of this account can not be read',
    failed: 'the live login was cleared and the slot of this account could not be renewed',
}


//NOT_OWNER, 使用中之登入屬另一帳號(不是全域設定所記者)時之原因(命令列依此分辨文字); 其狀態為該帳號之槽位之處置結果, 不算失敗
let NOT_OWNER = 'the live login belongs to another account'


let failed = (reason) => ({ state: 'failed', reason })


let codeOf = (err) => (isobj(err) || err instanceof Error) && isestr(err.code) ? err.code : 'unknown'


/**
 * 換新之子行程之環境變數: 移除全部CLAUDE與ANTHROPIC開頭者(不分大小寫; 帶入者Claude Code會改用其憑證或設定), 另指定槽位為設定資料夾
 *
 * @param {Object} env 輸入本行程之環境變數
 * @param {String} slotDir 輸入槽位資料夾
 * @param {Array} [keeps=[]] 輸入不移除之變數名(大寫)
 * @returns {Object} 回傳供execCli合併之物件, 值為undefined者為移除
 */
function getRenewEnv(env, slotDir, keeps = []) {
    let drops = Object.keys(env).filter((k) => /^(?:CLAUDE|ANTHROPIC)/i.test(k) && !keeps.includes(k.toUpperCase())).map((k) => [k, undefined])
    return { ...Object.fromEntries(drops), CLAUDE_CONFIG_DIR: slotDir }
}


//isSameCred, 兩份有效憑證之權杖與期限是否相同(其他欄位不計)
let isSameCred = (a, b) => ['accessToken', 'refreshToken', 'expiresAt'].every((k) => a.claudeAiOauth[k] === b.claudeAiOauth[k])


//mtimeOf, 檔案之修改時間, 不存在或查不到為null
let mtimeOf = (fp) => {
    try {
        return fs.statSync(fp).mtimeMs
    }
    catch (err) {
        return null
    }
}


//settlingFile, 使用中之兩份檔中尚未靜止者之檔名, 皆已靜止為''
//憑證檔須滿SETTLE_MS未變, 且讀取之前(before)後修改時間相同. 全域設定檔由Claude Code隨時改寫(與帳號無關之內容), 故另有一途: 其帳號(id, 見claudeActive之identityOf)即使用中帳號之紀錄(rec)所記者, 且該紀錄已滿SETTLE_MS;
//後半不可省: 剛登入他帳號者, 外部切換偵測會先把紀錄改成新帳號, 而憑證可能尚未寫入
let liveFiles = (p) => [p.credPath, p.globalConfigPath]
function settlingFile(p, { before, id, rec }, now) {
    let isSettled = (fp, i) => {
        let t = mtimeOf(fp)
        return t === before[i] && (t === null || now - t >= SETTLE_MS)
    }
    if (!isSettled(p.credPath, 0)) {
        return path.basename(p.credPath)
    }
    let known = rec !== null && id !== null && isSameId(rec, id) && now - Date.parse(rec.at) >= SETTLE_MS
    return known || isSettled(p.globalConfigPath, 1) ? '' : path.basename(p.globalConfigPath)
}


//readOthers, 共用同一槽位根之其他設定資料夾, 其使用中之帳號[{ email, uuid, cred, info }](records為全部之使用中帳號紀錄; email為帳號之名稱); 該夾之憑證檔已不存在或已無登入者不算使用中, 讀不到者以紀錄為準(cred為null)
async function readOthers(p, records, slots) {
    let others = []
    for (let [credPath, rec] of Object.entries(records)) {
        if (credPath === recordKey(p) || !isRec(rec)) {
            continue
        }
        let cred = null
        try {
            let r = await readJsonFile(credPath)
            if (r === null || !getCredInfo(r.json).valid) {
                continue
            }
            cred = r.json
        }
        catch (err) {
            //讀不到或寫到一半者, 仍依紀錄視為使用中
        }
        let info = getCredInfo(cred)
        others.push({ email: accountOf({ oauthAccount: profileOf(rec) }, slots).email, uuid: info.accountUuid, cred, info })
    }
    return others
}


/**
 * 認定使用中者: kind為'none'(未登入)、'active'(憑證與全域設定皆有)、'signed-out'(憑證檔在而已無登入)、'no-file'(沒有憑證檔而全域設定仍有帳號)、'mixed'(兩份檔屬不同帳號, 即登入或切換進行中)或'unnamed'(有憑證而全域設定沒有帳號)
 *
 * 帳號依全域設定(同captureClaude, 其時沒有未完成之切換), email為其名稱(見claudeSlots之accountOf), 槽位(own)以資料夾名相符者為準, 不另建; 內容全空者(isBlank)視為沒有槽位, own為null.
 */
function seeActive(live, slots) {
    let { email } = accountOf(live, slots)
    let own = email === '' ? null : (slots.find((s) => nameOf(s) === email && !isBlank(s)) ?? null)
    if (!live.cred) {
        return { kind: email === '' ? 'none' : (live.credText === null ? 'no-file' : 'signed-out'), email, own }
    }
    let info = getCredInfo(live.cred.json)
    let uuid = live.oauthAccount && isestr(live.oauthAccount.accountUuid) ? live.oauthAccount.accountUuid : ''
    let known = info.accountUuid !== '' && uuid !== ''
    let kind = email === '' ? 'unnamed' : (known && info.accountUuid !== uuid ? 'mixed' : 'active')
    return { kind, email, own, cred: live.cred.json, info, uuid: info.accountUuid, sure: known }
}


//readState, 讀取判定所需之全部檔; 任一使用中之檔或槽位根讀不到即拋錯
async function readState(p) {
    let before = liveFiles(p).map(mtimeOf)
    let live = await readLive(p)
    let marker = await readMarker(p, live)
    let slots = await scanSlots(p.slotsRoot)
    let { records } = await readRecords(p)
    let rec = isRec(records[recordKey(p)]) ? records[recordKey(p)] : null
    let others = await readOthers(p, records, slots)
    let borrows = await readBorrows(p.slotsRoot)
    let view = seeActive(live, slots)
    return { live, marker, slots, others, borrows, view, rec, hasRoot: fs.existsSync(p.slotsRoot), settling: settlingFile(p, { before, id: identityOf(live), rec }, Date.now()) }
}


//isOtherLogin, 憑證u之登入是否即槽位s所存之那一次: 登入期限相差在寬容內, 且比使用中帳號自己之槽位(own)更接近
let isOtherLogin = (u, s, own) => {
    let gap = loginGap(u.info, s.info)
    return gap <= SAME_LOGIN_MS && !(own && !own.err && loginGap(u.info, own.info) <= gap)
}


//isHeldBy, 憑證u(使用中者或他設定資料夾使用中者)是否屬槽位s之帳號: refresh token相同, 或帳號識別相同; 識別不明者看登入期限
let isHeldBy = (u, s, own = null) => {
    if (u.cred !== null && s.info.valid && tokenOf(u.cred) === tokenOf(s.cred)) {
        return true
    }
    let uuid = slotUuid(s)
    return u.uuid !== '' && uuid !== '' ? u.uuid === uuid : isOtherLogin(u, s, own)
}


//ofOther, 使用中之登入屬另一帳號(email)時之結果: state與how見settleLive; config為全域設定所記帳號之名稱(沒有為''), own為其槽位(沒有者為null), stale為它是否標記可能過期; 警告指名兩個帳號, 並寫明先保住使用中之登入之處置
//全域設定所記帳號之槽位不存在、讀不到、其登入已不可用或可能過期者, 切換過去必遭拒絕: 不建議切換到它, 只寫可行之作法(切換到所屬帳號), 另註明先以claudeLogin登入才可切換過去; 結果分別帶noSlot、unreadable(檔名)、relogin、stale
function ofOther({ config, email, state, how, own, stale, warnings = [] }) {
    let named = config === '' ? '' : safeEmail(config)
    let who = safeEmail(email)
    let noSlot = named !== '' && own === null
    let slotState = own === null ? '' : slotStateOf(own, Date.now())
    let unreadable = slotState === 'unreadable' ? own.err.file : ''
    let relogin = slotState === 'relogin'
    let isRefused = isRefusedName(config) //登入亦存不進槽位, 不建議以claudeLogin登入
    let why = ''
    if (isRefused) {
        why = `the email of ${named} can not be used as an account name, so it can not be switched to`
    }
    else if (noSlot) {
        why = `${named} has no slot`
    }
    else if (unreadable !== '') {
        why = `the slot of ${named} can not be read (${unreadable})`
    }
    else if (relogin) {
        why = `the login in the slot of ${named} can not be used any more`
    }
    else if (stale) {
        why = `the slot of ${named} may be stale`
    }
    let toUse = why === '' ? `to use ${named}, run claudeSwitch` : `to keep using ${who}, run claudeSwitch to it`
    let add = isRefusedName(email) ? '' : `run claudeLogin to add ${who}`
    let toSwitch = `run claudeSwitch to ${why === '' ? 'the account you want to use' : `an account other than ${named}`} (it keeps a copy first)`
    let todo = {
        'no-slot': (why === '' ? [toSwitch, add] : [add, toSwitch]).filter((s) => s !== '').join(', or '),
        'unreadable': `sign in to ${who} again with claudeLogin`,
    }[state] ?? (named === '' ? `run claudeSwitch to ${who} to put it in the global config` : toUse)
    let first = why === '' ? '' : `; ${why}${isRefused ? '' : ', so sign in to it with claudeLogin before switching to it'}`
    return { state, reason: NOT_OWNER, other: email, stale, noSlot, unreadable, relogin, warnings: [...warnings, `${ownerNote(email, config)}; ${how}; ${todo}${first}`] }
}


//judgeLive, 使用中之登入(kind為'active'或'unnamed')本次之處置, 鎖外預判與鎖內重判共用, 不寫檔: 先認定屬於誰(identifyLive), 才談得上與其槽位孰新(compareCred)
//回傳{ state, reason }為不必動作; 或以todo表示應執行者: 'ask'(先問權杖屬於誰, 見withAnswer)、'mark'(與槽位相同, 記下「已核對為最新」)、'settle'(存回或備份, 另帶who為identifyLive之結果, 見keepLogin)或'unknown'(認不出屬於誰, 須先備份)
//使用中之檔尚未靜止者(settling)不問亦不寫, 其餘情形(沒有槽位、槽位讀不到、與槽位相同等)皆於靜止後才回報: 使用者可能正在登入, 兩份檔此時可能分屬兩個帳號; 登入已不可用者除外
function judgeLive({ live, view, slots, marker, rec, hasRoot, settling }, now, answerOf) {
    let { own, cred, info, email } = view
    if (view.kind === 'signed-out' || needsLogin(info, now)) {
        return { state: 'relogin', reason: LIVE_GONE.relogin }
    }
    if (settling !== '') {
        return { state: 'settling', reason: settling }
    }
    //rest, 全域設定所記之帳號沒有可寫之槽位時之狀態
    let rest = null
    if (view.kind === 'active' && own === null) {
        rest = { state: 'no-slot', reason: '' }
    }
    if (view.kind === 'active' && own !== null && own.err) {
        rest = { state: 'unreadable', reason: own.err.file }
    }
    if (rest !== null && !hasRoot) {
        return rest //尚無任何槽位者, 不為此建立資料夾
    }
    let who = identifyLive({ live, slots, marker, answerOf })
    if (who === null) {
        return { todo: 'ask' }
    }
    if (who.state === 'none') {
        return { todo: 'unknown' }
    }

    //屬另一帳號
    let rel = who.slot === null ? 'none' : compareCred(credOf(who.slot), cred)
    if (who.email !== email) {
        //已存回所屬帳號之槽位, 且全域設定所記帳號之槽位已判定過者, 不必取鎖
        let left = own !== null && !own.err && needsLeft(own, rec, now)
        if (rel === 'same' && !who.slot.err && !left) {
            return ofOther({ config: email, email: who.email, state: 'current', how: SAVED_OTHER, own, stale: own !== null && isStale(own) })
        }
        return { todo: 'settle', who }
    }

    //屬全域設定所記之帳號
    if (isRefusedName(email)) {
        return { state: 'unreadable', reason: BAD_NAME } //其email不合現行規則: 不論有無舊槽位皆存不進去, 不為此每次備份(切換前才備份)
    }
    if (rest !== null) {
        return { todo: 'settle', who }
    }
    if (who.slot === null) {
        return failed('the slot of this email belongs to another account')
    }
    if (slots.some((s) => s !== own && !isTwin(s, own) && tokenOf(credOf(s)) === tokenOf(cred))) {
        return failed('the live credentials match the slot of another account')
    }
    if (who.state === 'unknown') {
        return { state: 'unconfirmed', reason: who.why }
    }
    if (rel === 'same') {
        //切入之後第一次核對為相同者記下, 其後切離時才認得出槽位即最新者(claudeActive之isKeptFresh)
        return rec !== null && !isVerified(own.meta, rec) ? { todo: 'mark' } : { state: 'current', reason: '' }
    }
    if (['newer-login', 'newer', 'tie'].includes(rel) || info.expiresAt === null) {
        return { state: rel === 'newer-login' ? 'slot-newer' : 'current', reason: '' } //分不出孰新者亦不寫: 使用中之登入仍在使用中, 切離時才須保住
    }
    return { todo: 'settle', who }
}


//whyInUse, 槽位s之帳號正由他處使用而不得換新之原因, 沒有為''
function whyInUse({ view, slots, others, borrows }, s) {
    if (borrowOf(borrows, s.slotDir, slots) !== null) {
        return IN_USE.borrowed
    }
    if (view.kind === 'no-file') {
        return view.own === s ? IN_USE.noFile : ''
    }
    if (view.kind === 'mixed' && (view.own === s || isHeldBy(view, s))) {
        return IN_USE.mixed
    }
    if (['active', 'unnamed'].includes(view.kind) && isHeldBy(view, s, view.own)) {
        return IN_USE.live
    }
    //他夾之憑證沒有帳號識別者, 紀錄之email相同亦算
    let ownOf = (u) => slots.find((x) => nameOf(x) === u.email) ?? null
    return others.some((u) => isHeldBy(u, s, ownOf(u)) || (ownOf(u) === s && (u.uuid === '' || slotUuid(s) === ''))) ? IN_USE.other : ''
}


//judgeIdle, 沒在使用之帳號本次之處置: 回傳{ state, reason }, 或{ todo: 'renew' }為應換新、{ todo: 'record' }為先前已換新而紀錄未更新; 只查憑證檔之修改時間, 不寫檔
function judgeIdle(st, s, now) {
    if (s.err) {
        return { state: 'unreadable', reason: s.err.file }
    }
    if (needsLogin(s.info, now)) {
        return { state: 'relogin', reason: 'the saved login can not be used any more' }
    }
    let why = whyInUse(st, s)
    if (why !== '') {
        return { state: 'in-use', reason: why }
    }
    if (!isExpired(s.info.expiresAt, now)) {
        let at = mtimeOf(path.join(s.slotDir, '.credentials.json'))
        return isStale(s) && at !== null && at > Date.parse(s.meta.staleAt) ? { todo: 'record' } : { state: 'valid', reason: '' }
    }
    if (st.slots.some((x) => x !== s && tokenOf(credOf(x)) === tokenOf(s.cred))) {
        return failed('another slot holds the same credentials') //含讀不到而憑證檔可讀之槽位
    }
    return { todo: 'renew' }
}


//sweepLocks, 移除槽位內Claude Code之殘留鎖(其行程曾被強制結束); 未逾殘留判定者不動; chkHeld見removeExtras
function sweepLocks(slotDir, chkHeld) {
    for (let dir of [...CLAUDE_LOCK_NAMES.map((n) => path.join(slotDir, n)), `${slotDir}.lock`]) {
        let t = mtimeOf(dir)
        if (t !== null && Date.now() - t > CLAUDE_LOCKS_STALE_MS) {
            chkHeld()
            fsDeleteFolder(dir)
        }
    }
}


//readAfter, 換新後之憑證檔: kind為'ok'(有效, 帶cred與info)、'empty'(合法之JSON物件而無有效登入, 即換新被拒而遭清空)、'broken'(不見, 或不是合法之JSON物件, 帶text, 不見者為null)或'unread'(讀不到, 帶code)
async function readAfter(slotDir) {
    let fp = path.join(slotDir, '.credentials.json')
    let r = fsReadText(fp)
    for (let i = 0; r.error && r.error.code !== 'ENOENT' && i < 5; i++) {
        await delay(100)
        r = fsReadText(fp)
    }
    if (r.error) {
        return r.error.code === 'ENOENT' ? { kind: 'broken', text: null } : { kind: 'unread', code: codeOf(r.error) }
    }
    let text = r.success
    let cred = null
    try {
        cred = JSON.parse(text.replace(/^\u{FEFF}/u, ''))
    }
    catch (err) {
        return { kind: 'broken', text }
    }
    if (!isobj(cred)) {
        return { kind: 'broken', text }
    }
    let info = getCredInfo(cred)
    return { kind: info.valid ? 'ok' : 'empty', text, cred, info }
}


//isForeign, 換新後之憑證是否屬他帳號: 憑證與槽位皆有帳號識別者比對之, 否則看換新後之.claude.json所記之帳號; 皆不明者視為同一帳號
async function isForeign(s, after) {
    let uuid = slotUuid(s)
    if (after.info.accountUuid !== '' && uuid !== '') {
        return after.info.accountUuid !== uuid
    }
    let oa = null
    try {
        let g = await readJsonFile(path.join(s.slotDir, '.claude.json'), { retries: 0 })
        oa = g !== null && isobj(g.json) && isobj(g.json.oauthAccount) ? g.json.oauthAccount : null
    }
    catch (err) {
        //讀不到者無從得知
    }
    if (oa === null) {
        return false
    }
    if (isestr(oa.accountUuid) && uuid !== '') {
        return oa.accountUuid !== uuid
    }
    return hasProfile(oa) && !isProfileOf(oa, s)
}


//whyNot, 憑證未變時之原因(r為execCli之結果)
function whyNot(r, timeoutMs) {
    if (isHung(r)) {
        return `claude did not finish within ${timeoutMs / 1000} seconds`
    }
    if (r.failReason === 'error') {
        return r.errorCode === 'ENOENT' ? 'claude executable not found' : `can not start claude (code ${r.errorCode ?? 'unknown'})`
    }
    return `the credentials did not change (claude exited with code ${r.code ?? 'unknown'})`
}


let isHung = (r) => ['timeout', 'stuck'].includes(r.failReason)


/**
 * 依換新後之憑證內容判定結果並復原槽位(不看離開碼); 呼叫端須持有槽位鎖(chkHeld為其核對, 每次寫入之前各呼叫一次, 其錯誤照拋), 且子行程已全部結束
 *
 * @returns {Promise} 回傳Promise, resolve為{ state, reason, restored }, restored為槽位之帳號資訊(.claude.json)是否已復原; 復原失敗只加入warnings, 不改變換新成敗之判定
 */
async function settleRenew({ p, s, r, timeoutMs, chkHeld, warnings }) {
    let email = safeEmail(s.email)
    let attempt = (fn, toWarning) => {
        chkHeld()
        try {
            fn()
            return true
        }
        catch (err) {
            warnings.push(toWarning(codeOf(err)))
            return false
        }
    }
    let backup = (text) => attempt(() => backupCred(p.slotsRoot, 'renew-credentials.json', text), (code) => `no copy of the credentials of ${email} was kept in the _backup folder (code ${code})`)

    //putBack, 還原換新前之憑證, 之前先備份現有內容(若有); 還原不了者另備份換新前之內容
    let putBack = (text, reason) => {
        if (text !== null) {
            backup(text)
        }
        if (attempt(() => writeTextAtomic(path.join(s.slotDir, '.credentials.json'), s.credText), (code) => `the credentials of ${email} could not be put back (code ${code}), see renew-credentials.json.<time>.bak in the _backup folder`)) {
            return failed(`${reason} and have been put back`)
        }
        backup(s.credText)
        return failed(reason)
    }

    let after = await readAfter(s.slotDir)
    let changed = after.kind === 'ok' && !isSameCred(after.cred, s.cred)
    let foreign = changed && await isForeign(s, after)
    let now = Date.now()

    //.claude.json恢復為只含換新前之帳號資訊
    let restored = attempt(() => writeSlotProfile(s.slotDir, s.oauthAccount), (code) => `the account profile in the slot of ${email} was not restored (code ${code})`)
    if (changed && !foreign && after.info.expiresAt !== null && after.info.expiresAt > now) {
        //憑證檔由Claude Code寫妥, 不重寫: 再寫一次只多一個失敗之機會
        attempt(() => writeSlotMeta(s.slotDir, { oauthAccount: s.oauthAccount, source: 'renew' }), (code) => `the slot of ${email} was renewed but its record was not updated (code ${code})`)
        return { state: 'renewed', reason: isStale(s) ? RENEWED.cleared : '', restored }
    }

    let judge = () => {
        if (after.kind === 'unread') {
            return failed(`can not read the credentials after renewal (code ${after.code})`)
        }
        if (after.kind === 'broken') {
            return putBack(after.text, 'the credentials were damaged or removed')
        }
        if (after.kind === 'empty') {
            backup(s.credText)
            return { state: 'relogin', reason: 'the login was refused, sign in again', refused: true }
        }
        if (foreign) {
            return putBack(after.text, 'the credentials belonged to another account')
        }
        if (changed) {
            return failed('the new credentials are already expired')
        }
        return after.info.expiresAt !== null && after.info.expiresAt > now ? { state: 'valid', reason: '' } : failed(whyNot(r, timeoutMs))
    }
    return { ...judge(), restored }
}


/**
 * 換新一個槽位: 於槽位鎖內重讀重判, 仍應換新者才執行
 *
 * @param {Object} o 輸入keepWith之設定
 * @param {Object} s0 輸入鎖外所讀之槽位
 * @returns {Promise} 回傳Promise, resolve為{ state, reason, warnings, hung, refused }, hung為Claude Code逾時未結束; 等不到槽位鎖者reject之Error之code為'SLOTS_BUSY'
 */
async function renewSlot(o, s0) {
    let { p, getExe, timeoutMs = RENEW_TIMEOUT_MS, exec = {}, holdPollMs = HOLD_POLL_MS, holdMaxMs = HOLD_MAX_MS, onHoldEnd } = o
    let lk = await acquireSlotsLock(p.slotsRoot, KEEP_WAIT_MS)
    let holding = false
    let hung = false
    let warnings = [...lk.notes]

    //chkHeld, 取鎖後本行程曾停頓(如電腦睡眠)者, 鎖可能已被他方接手: 每次寫入或刪除之前, 及起子行程之前, 各當場核對; 已被接手者其後不寫不刪, 未完成之紀錄留給現持鎖者或其後取得者復原
    let chkHeld = () => {
        if (!lk.isHeld()) {
            throw genErr('LOCK_LOST', `lock lost: ${SLOTS_LOCK}`)
        }
    }

    let run = async () => {
        let st = await readState(p)
        if (isUnfinished(st.marker)) {
            return { state: 'busy', reason: incompleteReason(st.marker.state === 'bad' ? st.marker.name : '') }
        }
        let s = st.slots.find((x) => x.slotDir === s0.slotDir)
        if (!s) {
            return failed('the slot does not exist any more')
        }
        let v = st.view.kind === 'active' && st.view.own === s ? { state: 'in-use', reason: IN_USE.live } : judgeIdle(st, s, Date.now())
        if (v.todo === 'record') {
            chkHeld()
            writeSlotMeta(s.slotDir, { oauthAccount: s.oauthAccount, source: 'renew' })
            return { state: 'renewed', reason: RENEWED.earlier }
        }
        if (v.todo !== 'renew') {
            return v
        }
        return renewIt(s)
    }

    //renewIt, 換新已判定應換新之槽位
    let renewIt = async (s) => {
        let exe = getExe()
        let who = safeEmail(s.email)
        sweepLocks(s.slotDir, chkHeld)

        //留下未完成換新之紀錄: 本行程於其後任一時點被強制結束者, 下一次取得槽位鎖者據以復原
        let names = [] //換新前即有之頂層檔名
        chkHeld()
        try {
            names = fs.readdirSync(s.slotDir)
            writeRenewing(p.slotsRoot, { slotDir: s.slotDir, oauthAccount: s.oauthAccount, names })
        }
        catch (err) {
            return failed(`can not write the renewal record (code ${codeOf(err)})`)
        }
        let drop = () => {
            chkHeld()
            warnings.push(...removeRenewing(p.slotsRoot, s.slotDir))
        }

        //先確認槽位可寫: Claude Code換得新權杖而寫不進去者, 舊權杖已作廢, 該登入即遺失
        let probe = path.join(s.slotDir, '.keep-probe')
        chkHeld()
        try {
            writeTextAtomic(probe, 'x'.repeat(s.credText.length))
            let d = fsDeleteFileSafe(probe, { retries: 10 })
            if (d.error) {
                throw d.error
            }
        }
        catch (err) {
            drop()
            return failed(`can not write to the slot (code ${codeOf(err)})`)
        }
        let work = path.join(p.slotsRoot, WORK_NAME)
        chkHeld()
        try {
            let d = fsDeleteFolder(work)
            if (d.error) {
                throw d.error
            }
            fs.mkdirSync(work, { recursive: true })
        }
        catch (err) {
            drop()
            return failed(`can not empty the work folder ${WORK_NAME} (code ${codeOf(err)})`)
        }

        chkHeld() //已被接手者不起子行程: 換新即使該槽位現有之權杖作廢, 而現持鎖者可能正在使用
        let { r, left, unsure } = await execTree(exe, ['mcp', 'list'], { ...exec, cwd: work, env: getRenewEnv(process.env, s.slotDir), timeoutMs })
        if (left.length > 0) {
            //仍可能改寫槽位: 不寫不刪(紀錄亦留著, 由其後取得槽位鎖者復原), 續持鎖至其結束
            holding = true
            holdLock({ lk, pids: left, pollMs: holdPollMs, maxMs: holdMaxMs, onEnd: (gone) => onHoldEnd?.(s.email, gone) })
            return { ...failed(`claude could not be stopped (pid ${left.join(', ')}), the slot was left as it is`), hung: true }
        }
        hung = isHung(r)
        if (unsure) {
            warnings.push(`the processes started while renewing ${who} could not be listed, so it is not certain that all of them have ended`)
        }
        let { restored, ...res } = await settleRenew({ p, s, r, timeoutMs, chkHeld, warnings })
        warnings.push(...removeExtras(s.slotDir, names, chkHeld))
        sweepLocks(s.slotDir, chkHeld)
        chkHeld()
        let d = fsDeleteFolder(work)
        if (d.error) {
            warnings.push(`the work folder ${WORK_NAME} could not be removed (code ${codeOf(d.error)})`)
        }
        if (restored) {
            drop() //帳號資訊未復原者留著紀錄, 由其後取得槽位鎖者再試
        }
        return { ...res, hung }
    }

    try {
        let res = await run()
        return { ...res, warnings }
    }
    catch (err) {
        if (err.code !== 'LOCK_LOST') {
            throw err
        }
        return { ...failed(err.message), hung, warnings }
    }
    finally {
        if (!holding && await lk.release()) {
            warnings.push(...lockNotes({ compromised: [], left: [SLOTS_LOCK] }))
        }
    }
}


//holdLock, 子行程結束不了時續持槽位鎖: 每pollMs查其是否已結束, 全部結束或已達maxMs才釋放; 計時器不阻止本行程結束(本行程先結束者, 鎖於殘留判定後可由他方接手)
function holdLock({ lk, pids, pollMs, maxMs, onEnd }) {
    let t0 = Date.now()
    let timer = setInterval(() => {
        let gone = !pids.some((pid) => isPidAlive(pid))
        if (!gone && Date.now() - t0 < maxMs) {
            return
        }
        clearInterval(timer)
        lk.release().then(() => onEnd(gone))
    }, pollMs)
    timer.unref()
}


//settling, 使用中之檔尚未靜止而本次不存回之結果
let settling = (fp) => ({ state: 'settling', reason: path.basename(fp) })


//keepLogin, 使用中之登入(屬who)之存回或備份(settleLive)與其結果; 屬另一帳號者另標記全域設定所記帳號之槽位(見noteLeft); 於槽位鎖內執行, 全域設定不動
async function keepLogin({ p, st, who, switchLog, chkHeld }) {
    let { view, live, marker } = st
    let { own } = view
    let isOther = who.email !== view.email
    let r = null
    try {
        r = await settleLive({ p, live, who, marker, chkHeld, borrows: st.borrows, source: 'keep' })
    }
    catch (err) {
        return { ...failed(errReason(err)), ...(isOther ? { other: who.email } : {}) }
    }
    let notes = [...r.warnings, r.note, isOther ? '' : r.asideNote].filter((w) => w !== '')
    if (!isOther) {
        return { state: r.state, reason: r.state === 'unreadable' ? own.err.file : '', cleared: r.state === 'saved', warnings: notes }
    }
    chkHeld()
    let left = own === null || own.err ? { marked: false, warnings: [] } : await noteLeft(p, view.email, switchLog)
    let res = ofOther({ config: view.email, email: who.email, state: r.state, how: r.how, own, stale: left.marked || (own !== null && isStale(own)), warnings: [...notes, ...(left.marked ? [] : left.warnings)] }) //標記者已於其警告寫明
    return r.state === 'unreadable' ? { ...res, ...failed(`the slot of the account the live login belongs to can not be read (${who.slot.err.file})`) } : res
}


//saveHeld, saveActive之本體, 於槽位鎖內執行: 重讀重判後才寫入; 須先問而尚無答案者(answerOf回傳null)不寫入, 其回傳值不用
async function saveHeld({ p, email, answerOf, switchLog, chkHeld }) {
    let st = await readState(p)
    let { view, live, marker, slots } = st
    if (isUnfinished(marker)) {
        return { state: 'busy', reason: incompleteReason(marker.state === 'bad' ? marker.name : '') }
    }
    if (!['active', 'unnamed'].includes(view.kind) || view.email !== email) {
        return settling(p.globalConfigPath) //其間使用中帳號已改變
    }
    let v = judgeLive(st, Date.now(), answerOf)
    if (v.todo === 'ask') {
        return settling(p.credPath)
    }
    if (v.todo === 'unknown') {
        return { state: 'unknown', reason: unknownLiveErr({ p, live, slots }).message }
    }
    if (v.todo === 'settle') {
        return keepLogin({ p, st, who: v.who, switchLog, chkHeld })
    }
    if (v.todo === 'mark') {
        chkHeld()
        writeSlotMeta(view.own.slotDir, { oauthAccount: live.oauthAccount, source: 'keep' })
        return { state: 'current', reason: '', cleared: true }
    }
    return v
}


//saveActive, 使用中者之較新憑證存回其槽位, 或只記下「已核對為最新」(憑證檔不重寫): 於槽位鎖內重讀重判, 仍應執行者才寫入(寫入同captureClaude); 同一次登入之換發, 槽位原有者已作廢, 不備份
//answerOf見withAnswer
async function saveActive({ p, switchLog }, email, answerOf) {
    let r = await withSlotsLock(p.slotsRoot, async (chkHeld, notes) => {
        let v = await saveHeld({ p, email, answerOf, switchLog, chkHeld })
        return { ...v, warnings: [...notes, ...(v.warnings ?? [])] }
    }, KEEP_WAIT_MS)
    return { ...r.result, warnings: [...r.result.warnings, ...lockNotes(r)] }
}


//goneOf, 使用中之登入已被清空時, 依其槽位(s為現況, 即scanSlot之結果; v為本次照沒在使用者處理之結果)分五種: slotStateOf(與claudeList共用)之四種, 另有'failed'(本次換新未成, 附原因); 'usable'而借用中者不可切換過去; stale為該槽位仍標記可能過期
function goneOf(s, v) {
    let state = slotStateOf(s, Date.now())
    let isLent = v.reason === IN_USE.borrowed
    let switchable = state === 'usable' && !isLent
    let stale = isStale(s)
    if (state === 'unreadable') {
        return { reason: `${LIVE_GONE.unreadable} (${s.err.file})`, slot: { state, reason: s.err.file, switchable }, stale }
    }
    if (v.state === 'failed') {
        let more = { 'usable': ', but it can still be switched to', 'stale': ', it may be stale' }[state] ?? ''
        return { reason: `${LIVE_GONE.failed} (${v.reason})${more}`, slot: { state: 'failed', reason: v.reason, switchable }, stale }
    }
    return { reason: { 'usable': isLent ? LIVE_GONE.borrowed : LIVE_GONE.usable, 'stale': LIVE_GONE.stale, 'relogin': LIVE_GONE.cleared }[state], slot: { state, reason: '', switchable }, stale }
}


//LASTING, 持續至有人處置為止之狀態: 常駐者只於第一次見到(或內容改變)時記一行日誌
let LASTING = ['failed', 'relogin', 'unreadable', 'unknown']


//logText, 一個帳號本次結果之日誌字樣, 不必記者為''; 須處置之狀態(不是本次之動作)只有常駐者(resident)記, 單次執行者由排程反覆呼叫, 記了即一直重複
function logText(email, active, r, resident) {
    let who = safeEmail(email)
    if (r.reason === NOT_OWNER) {
        let of = `使用中之登入屬於 ${safeEmail(r.other)}`
        return {
            'saved': `存回 ${safeEmail(r.other)} 成功`,
            'slot-newer': resident ? `${of}, 其槽位為較新之登入, 不以舊登入覆寫` : '',
            'no-slot': resident ? `${of}, 該帳號沒有槽位, 已備份使用中之憑證` : '',
        }[r.state] ?? ''
    }
    if (r.state === 'saved') {
        return `存回 ${who} 成功`
    }
    if (r.state === 'renewed') {
        return r.reason === RENEWED.earlier ? `${who} 先前已換新, 已清除「可能過期」標記` : `換新 ${who} 成功${r.reason === RENEWED.cleared ? ', 已清除「可能過期」標記' : ''}`
    }
    if (r.state === 'relogin' && active) {
        let of = r.slot ? `${r.slot.state === 'unreadable' ? `, 其槽位讀不到 ${r.slot.reason}` : ''}${r.slot.state !== 'unreadable' && r.slot.state !== 'relogin' && r.stale ? ', 其槽位可能過期, 到期後自動試換' : ''}${r.slot.switchable ? ', 其槽位之登入仍可用, 可切換過去' : ''}` : ''
        return resident ? `使用中之 ${who} 須重新登入(於Claude Code執行/login)${of}` : ''
    }
    if (r.state === 'relogin') {
        return resident || r.refused ? `${who} 須重新登入(登入憑證已不可用), 不再嘗試` : ''
    }
    if (r.state === 'unreadable') {
        return resident ? `${who} 之槽位讀不到 ${r.reason}` : ''
    }
    if (r.state === 'unknown') {
        return resident ? '認不出使用中之登入屬於哪個帳號' : ''
    }
    if (r.state === 'failed' && !r.skipped) {
        return active ? `存回 ${r.other ? safeEmail(r.other) : who} 未成(${r.reason})` : `換新 ${who} 未成(${r.reason}), 下次再試`
    }
    return ''
}


/**
 * keepClaude之本體(參數已解析): 執行一次, 不拋錯
 *
 * @param {Object} o 輸入設定物件
 * @param {Object} o.p 輸入getClaudePaths之結果
 * @param {Function} o.getExe 輸入取得claude執行檔之函數, 於第一次需換新時才呼叫, 拋錯者該帳號記為failed
 * @param {Function} o.funGetQuota 輸入查詢使用中之權杖屬於哪個帳號之函數, 見keepClaude
 * @param {String|Boolean} [o.switchLog] 輸入切換日誌之路徑, false為關閉
 * @param {Function} [o.isStopped] 輸入是否已停止之函數, 每個帳號之前查一次, 已停止者其餘帳號不處理亦不列
 * @param {Map} [o.noted=null] 輸入各帳號上次記入日誌之失敗或須處置之狀態(鍵 -> 字樣), 給予時相同者不重複記, 供常駐者使用; 未給者每次失敗皆記, 而不記須處置之狀態
 * @param {Number} [o.timeoutMs]、[o.askMs]、[o.yieldMs]、[o.exec]、[o.holdPollMs]、[o.holdMaxMs] 輸入內部時限與行程函數(測試用)
 * @returns {Promise} 回傳Promise, resolve同keepClaude
 */
async function keepWith(o) {
    let { p, switchLog, isStopped = () => false, noted = null, yieldMs = YIELD_MS } = o
    let warnings = []
    let done = (action, reason, accounts = []) => ({ action, reason, accounts, warnings })
    let log = (text) => appendSwitchNote(switchLog, p.slotsRoot, `維持登入: ${text}`)
    let locked = false //本次已取過槽位鎖
    let busy = '' //本次已等不到槽位鎖之原因
    let hung = false //本次已有Claude Code逾時未結束者
    let onHoldEnd = (email, gone) => log(`換新 ${safeEmail(email)} 之子行程${gone ? '已結束' : '仍未結束而已達續持上限'}, 釋放槽位鎖`)

    //act, 取槽位鎖並執行; 已等不到過者不再等
    let act = async (fn) => {
        if (busy !== '') {
            return { state: 'busy', reason: busy }
        }
        if (locked) {
            await delay(yieldMs)
        }
        locked = true
        try {
            return await fn()
        }
        catch (err) {
            if (err.code !== 'SLOTS_BUSY') {
                return failed(errReason(err))
            }
            busy = err.message
            return { state: 'busy', reason: busy }
        }
    }

    let st = null
    try {
        if (hasLeft(p.slotsRoot)) {
            //前次換新中斷而留下者先復原, 再判定各槽位
            let r = await act(async () => ({ state: '', warnings: await settleSlots(p.slotsRoot, KEEP_WAIT_MS) }))
            warnings.push(...(r.state === 'failed' ? [`what an interrupted renewal left could not be cleaned up: ${r.reason}`] : (r.warnings ?? [])))
        }
        warnings.push(...await detectExternal(p, switchLog)) //先標記被切離之帳號
        st = await readState(p)
    }
    catch (err) {
        return done('error', errReason(err))
    }
    if (isUnfinished(st.marker)) {
        return done('switch-incomplete', incompleteReason(st.marker.state === 'bad' ? st.marker.name : ''))
    }
    let { view } = st

    //note, 記一行日誌與其警告; 常駐者同一鍵之相同字樣不重複
    let note = (key, text, r) => {
        if (text !== '' && noted?.get(key) !== text) {
            log(text)
            for (let w of r.warnings ?? []) {
                log(`警告: ${w}`)
            }
        }
        if ((LASTING.includes(r.state) || r.reason === NOT_OWNER) && !r.skipped) {
            noted?.set(key, text)
        }
        else if (r.state !== 'busy' && !r.skipped) {
            noted?.delete(key)
        }
    }

    //keepIdle, 處理一個沒在使用之帳號
    let keepIdle = async (s) => {
        if (busy !== '' && hasRenewing(p.slotsRoot, s.slotDir)) {
            return { state: 'busy', reason: busy } //他方正在換新, 或前次中斷而未能復原: 槽位內容未定
        }
        let v = judgeIdle(st, s, Date.now())
        if (v.todo && isBlind) {
            return { state: 'in-use', reason: IN_USE.unsure }
        }
        if (v.todo === 'renew' && hung) {
            return { ...failed('skipped: claude did not finish for another account in this run'), skipped: true }
        }
        if (!v.todo) {
            return v
        }
        let r = await act(() => renewSlot({ ...o, onHoldEnd }, s))
        hung = hung || r.hung === true
        return r
    }

    //keepActive, 處理使用中之帳號
    let keepActive = async (s, email) => {
        if (view.kind === 'signed-out' && s !== null) {
            //使用中之登入已被清空: 其槽位不再與使用中者相關, 照沒在使用者處理, 使其可供切換過去
            let v = await keepIdle(s)
            if (['renewed', 'failed'].includes(v.state) || v.refused) {
                note(`${email} slot`, logText(email, false, v, noted !== null), v)
            }
            return { state: 'relogin', ...goneOf(await scanSlot(s.slotDir) ?? s, v), warnings: v.warnings ?? [], cleared: v.state === 'renewed', logged: true }
        }
        return keepUsed(email)
    }

    //keepUsed, 使用中之登入: 存回所屬帳號之槽位或備份, 須問者先問
    let keepUsed = async (email) => {
        let v = judgeLive(st, Date.now(), () => null)
        if (!v.todo) {
            return v
        }
        let peek = async (answerOf) => {
            if (v.todo === 'ask') {
                answerOf(st.live.credText)
            }
        }
        let r = await withAnswer(o, peek, (answerOf) => act(() => saveActive(o, email, answerOf)))
        return v.todo === 'mark' && ['busy', 'failed'].includes(r.state) ? { state: 'current', reason: '' } : r //只是記不下, 下次再記
    }

    //reread, 使用中之登入剛存回另一帳號(email)之槽位: 其後輪到該帳號時以新內容判定
    let reread = async (email) => {
        let i = st.slots.findIndex((s) => nameOf(s) === email)
        let s = i < 0 ? null : await scanSlot(st.slots[i].slotDir)
        if (s !== null) {
            st.slots[i] = s
        }
    }

    //全域設定沒有帳號: 使用中之登入之結果列於警告; 認不出屬於誰者另列一列(email為''), 使呼叫端不看警告文字亦分得出
    //isBlind, 其中憑證又沒有識別與登入期限可與各槽位相較者: 換新任一槽位皆可能使使用中者作廢, 故其餘帳號照常列出而一律不換新; 使用中之檔尚未靜止等而未判定者亦同, 皆以認不出列之
    let accounts = []
    let isBlind = false
    if (view.kind === 'unnamed') {
        let r = await keepUsed('')
        if (r.state === 'saved') {
            await reread(r.other)
        }
        isBlind = r.reason !== NOT_OWNER && view.uuid === '' && !view.info.refreshTokenExpiresAt && !st.slots.some((s) => !s.err && isHeldBy(view, s))
        if (isBlind && r.state !== 'unknown') {
            r = { state: 'unknown', reason: unknownLiveErr({ p, live: st.live, slots: st.slots }).message, warnings: r.warnings }
        }
        note('', logText('', true, r, noted !== null), r)
        warnings.push(...(r.warnings ?? []))
        if (r.state === 'unknown') {
            warnings.push(r.reason)
            accounts.push({ email: '', active: true, state: r.state, reason: r.reason })
        }
    }

    //使用中帳號沒有槽位者另列一列; 其槽位夾內容全空者(見seeActive)以該列代之
    let hasActive = ['active', 'signed-out'].includes(view.kind)
    let isAdded = hasActive && view.own === null
    let list = st.slots.filter((s) => !(isAdded && nameOf(s) === view.email)).map((s) => ({ dir: s.slotDir, email: s.email, active: hasActive && s === view.own }))
    if (isAdded) {
        list.push({ dir: '', email: view.email, active: true })
    }

    for (let { dir, email, active } of list) {
        if (isStopped()) {
            break
        }
        let s = st.slots.find((x) => x.slotDir === dir) ?? null
        let r = active ? await keepActive(s, email) : await keepIdle(s)
        warnings.push(...(r.warnings ?? []))
        note(email, logText(email, active, r, noted !== null), r.logged ? { ...r, warnings: [] } : r)
        if (r.state === 'saved' && r.other) {
            await reread(r.other)
        }
        let stale = r.stale ?? (s !== null && isStale(s) && r.state !== 'renewed' && !r.cleared)
        accounts.push({ email, active, state: r.state, reason: r.reason, ...(stale ? { stale } : {}), ...(r.noSlot ? { noSlot: true } : {}), ...(r.unreadable ? { unreadable: r.unreadable } : {}), ...(r.relogin ? { relogin: true } : {}), ...(r.slot ? { slot: r.slot } : {}) })
    }
    return done('done', '', accounts)
}


/**
 * 維持本機已存之每個Claude帳號之登入有效: 執行一次即返回, 供排程或迴圈呼叫(建議每10分鐘一次); startRotateClaude已順帶執行, 不必另行呼叫
 *
 * 各列之email為帳號之名稱, 即槽位夾名(同listClaude): 帳號之email其後改過者(accountUuid不變)仍為其原有之槽位, 不另建.
 * 使用中帳號: 由Claude Code自行換新, 最新憑證只在其設定資料夾. 使用中之檔已靜止者, 依序: 認定使用中之登入屬於哪個帳號, 與該帳號之槽位比較新舊, 較新者存回; 三步與switchClaude之步驟1、captureClaude共用, 不因槽位之期限較晚而略過認定.
 * 槽位所存者較新或分不出孰新者不寫; 任一份沒有登入期限而槽位較晚到期者(無從確認是否同一次登入)亦不寫, 另備份使用中之憑證並警告. 沒有槽位者不代為建立, 槽位讀不到者不代為重建, 兩者皆改為備份使用中之憑證至<slotsRoot>/_backup/kept-live-credentials.json.<時間>.bak(同一次登入之舊份由新份取代; 槽位根目錄尚不存在者不備份, 不為此建立).
 * 使用中之檔尚未靜止者一律先為'settling', 沒有槽位、槽位讀不到等皆於靜止後才回報(可能正在登入, 此時收錄會收到分屬兩個帳號之兩份檔); 登入已不可用者除外.
 * 靜止之判定: 憑證檔滿60秒未變; 全域設定檔亦滿60秒未變, 或其帳號與本套件之使用中帳號紀錄相同而該紀錄已滿60秒(Claude Code同時開多個者, 全域設定可能一直在變).
 * 屬哪個帳號之判定: 權杖與任一槽位(含讀不到而憑證檔可讀者)所存者相同即屬該帳號, 不連網; 其餘憑證不帶帳號識別, 且其登入期限與槽位所存者不同(不是同一次登入之換發), 或與另一槽位所存者相差在一分鐘以內者, 存回之前以opt.funGetQuota問一次該權杖屬於誰(連網, 只讀, 最多10秒, 不持槽位鎖; 問得之後憑證又變者再問一次): 即全域設定之帳號才存回; 問不到者不存, 為'unconfirmed', 下次再試. 切換、輪換與收錄寫入槽位之前依同一判定(見switchClaude、captureClaude).
 * 使用中之登入屬另一帳號者(問得, 或權杖與該帳號之槽位所存者相同而不必問): 存回該帳號之槽位(槽位所存者較新者不寫; 取代另一次登入者先備份; 沒有槽位或槽位讀不到者備份使用中之憑證), 全域設定不動, 不算失敗; 警告指名兩個帳號與處置: 要使用全域設定所記之帳號, 或改用其他帳號, 皆以switchClaude切換(切換會先保住使用中之登入). 全域設定所記帳號之槽位不存在、讀不到、其登入已不可用或標記「可能過期」者, 切換過去必遭拒絕: 警告不建議切換到它, 改為切換到所屬帳號, 並註明須先以loginClaude登入; 該列另分別帶noSlot: true、unreadable(檔名)、relogin: true、stale: true.
 * 上項之全域設定所記帳號已於本套件以外被切離, 其槽位比照外部切換標記「可能過期」(近期由本函數核對為最新者不標, 見claudeActive); 已標記者須先以loginClaude重新登入, 才可切換過去.
 * 使用中憑證與槽位相同者, 每次換帳號後記一次「已核對為最新」(只改meta.json): 其後於Claude Code內改登他帳號時, 該槽位不致標記「可能過期」而可切換回來.
 * 使用中之登入已被清空(換新被拒)者為'relogin'; 其槽位不再與使用中者相關, 照其餘帳號處理, reason寫明其現況(可切換過去、可能過期而於到期後自動試換、讀不到、換新未成, 或亦須重新登入), 另帶slot; 其現況之判定與listClaude共用.
 * 其餘帳號: access token已到期(與listClaude之'expired'同一判準)而登入未過期者, 以其槽位為CLAUDE_CONFIG_DIR執行claude mcp list, 由Claude Code自行換新並寫回槽位; 不呼叫權杖端點、不送推論請求、不耗額度. 成敗只看換新後之憑證內容, 不看離開碼.
 * 標記「可能過期」之槽位於到期後同樣換新一次, 成功即清除標記. 登入已作廢者(Claude Code清空該槽位之憑證)為'relogin', 須重新登入, 不再嘗試; 網路不通、逾時等暫時失敗者原有憑證不變, 下次再試.
 * 換新之子行程以空夾為工作目錄, 不帶入CLAUDE與ANTHROPIC開頭之環境變數, 時限60秒, 逾時即結束整棵行程樹並確認結束後才釋放槽位鎖; 其輸出不寫入日誌. 某次逾時者, 同次其餘待換新者不再試. 結束後槽位只留套件之檔與換新前即有者.
 * 耗時隨機器負載而變: 每個待換新之帳號實測約3至15秒, 最長約110秒(等候槽位鎖20秒、換新60秒、確認行程結束30秒); 呼叫端自設時限者須給帳號數乘110秒以上. 請勿於執行中強制結束本行程: Windows上換新之子行程隨之結束, 恰在新權杖已核發而尚未寫檔時, 該帳號須重新登入; 其餘時點所留下之半份檔案, 由下一次取得槽位鎖者復原.
 * 與切換、收錄、登入互斥(槽位鎖, 見claudeSlotsLock): 本函數最多等約20秒, 等不到者該帳號為'busy'; 換新期間切換與收錄最多等約30秒. 不取Claude Code之鎖, 不影響使用中之Claude Code.
 * 前一次切換未完成(或其標記讀不到)者, 使用中憑證屬於哪個帳號未定, 不動作(同rotateClaude).
 * 有動作或失敗者於切換日誌各記一行(不含權杖), 沒有動作者不記. 一個帳號失敗不影響其他帳號; 執行期間之錯誤以結果表達, 只有參數無效者reject.
 *
 * @param {Object} [opt={}] 輸入設定物件, 另收getClaudePaths之configDir、globalConfigPath、slotsRoot
 * @param {String} [opt.claudeExe] 輸入claude執行檔, 見resolveClaudeExe, 給了而無效即reject
 * @param {Function} [opt.funGetQuota=getQuotaClaude] 輸入查詢使用中之權杖屬於哪個帳號之函數, 格式同w-dispatch-ai之getQuotaClaude, 以('', { useProfile: true, timeoutMs, configDir })呼叫(configDir只在設定資料夾由opt或環境變數指定時才給), 回傳Promise之{ email }須為該權杖實際所屬之帳號, 不得為本機檔案所記者, 問不到為''; 決定是否改寫槽位, 給了而無效即reject, 預設getQuotaClaude
 * @param {String|Boolean} [opt.switchLog] 輸入切換日誌之路徑, 給false為關閉, 見switchClaude
 * @returns {Promise} 回傳Promise, resolve為{ action, reason, accounts, warnings }, action為'done'(已執行)、'switch-incomplete'(前一次切換未完成, 不動作)或'error'(使用中之檔或槽位根讀不到, 不動作; 認不出使用中帳號者為'done', accounts另有其列, 其餘帳號照常; 其憑證又無從與各槽位相較者, 其餘帳號照常列出而一律不換新), 後兩者之accounts為空陣列; accounts為[{ email, active, state, reason, stale, noSlot, unreadable, relogin, slot }], stale為true者槽位仍標記「可能過期」(否則無此鍵), noSlot、unreadable、relogin只在使用中之登入屬另一帳號, 而該列(全域設定所記)之帳號沒有槽位(noSlot為true)、其槽位讀不到(unreadable為檔名)或其登入已不可用(relogin為true)時才有, 須先登入才可切換過去, slot只在使用中之登入已被清空而有槽位時才有, 為{ state, reason, switchable }: state為'usable'(可切換過去)、'stale'(可能過期, access token到期後自動試換一次)、'unreadable'(讀不到, reason為檔名)、'failed'(本次換新未成, reason為原因; 仍標記可能過期者stale為true)或'relogin'(亦須重新登入), switchable為是否可切換過去(同listClaude; 'usable'而正由另一行程借用者為false); accounts之state為:
 * 使用中帳號: 'current'(槽位已是最新; 分不出孰新, 或槽位視為較新而另備份使用中之憑證並警告者同)、'saved'(已存回)、'settling'(使用中之檔剛變動, 本次不存回, reason為檔名)、'unconfirmed'(未能確認這次登入屬於哪個帳號, 本次不存回, reason為原因類別)、'unknown'(認不出這次登入屬於哪個帳號, 已備份使用中之憑證, reason寫明備份與處置: 先以claudeLogin登入要使用之帳號; 全域設定沒有帳號者之email為''且列於最前, 同一說明另列於warnings)、'no-slot'(尚無槽位, 已備份使用中之憑證)、'slot-newer'(槽位為其後另以claudeLogin重新登入者, 不以舊登入覆寫)
 * 使用中之登入屬另一帳號者: 該列為全域設定所記之帳號, reason為'the live login belongs to another account', state改為所屬帳號之槽位之處置: 'saved'(已存回)、'current'(該槽位已是最新; 該槽位沒有到期時刻, 或任一份沒有登入期限而該槽位較晚到期, 故視為較新者同, 另備份使用中之憑證)、'slot-newer'(該槽位為較新之登入, 未寫)或'no-slot'(該帳號沒有槽位, 已備份使用中之憑證); 該槽位讀不到者為'failed', 亦已備份
 * 其餘帳號: 'valid'(尚未到期, 不需換新)、'renewed'(已換新)、'in-use'(他處正在使用, 正由另一行程借用〔見openClaudeIdle〕, 或使用中之登入認不出屬於誰而可能即此帳號, 不換新, reason寫明何者)
 * 兩者皆有: 'relogin'(登入憑證已不可用, 須重新登入)、'failed'(未成, reason為原因)、'busy'(槽位正由另一行程使用, 本次略過)、'unreadable'(槽位內之檔讀不到、格式不合或沒有帳號資訊, reason為檔名; 名稱不合規則者reason為'folder name', 見listClaude; 使用中帳號者已備份使用中之憑證, 須以claudeLogin重新登入)
 */
async function keepClaude(opt) {
    return keepOnce(opt)
}


//keepOnce, keepClaude之本體; inner為keepWith之內部設定(isStopped供命令列收到停止訊號時使用, 其餘供測試)
async function keepOnce(opt, inner = {}) {
    let rd = getOptReader('w-manage-ai keepClaude', opt)
    let { switchLog } = readSwitchLogOpt(rd)
    let funGetQuota = rd.strict('funGetQuota', getQuotaClaude, isfun, 'a function')
    let p = getClaudePaths(opt)
    let exe = toExePath(resolveClaudeExe(opt))
    return keepWith({ ...inner, p, getExe: () => exe, switchLog, funGetQuota })
}


/**
 * 常駐定時維持登入(claudeKeep.mjs --interval, 不由WManageAi匯出): 啟動後立即執行一次, 其後每次結束後隔intervalMs再執行; 本機只容許一個, 已有者即同步拋錯(Error帶watcher)
 *
 * 執行當下有自動切換之監看者(claudeRotate.mjs --interval)者, 它已順帶執行, 該次略過(結果之action為'covered', 另帶watcher).
 * 須重新登入與讀不到之帳號, 於第一次見到時各記一行日誌, 狀態未變者不重複.
 * 觀察回調之事件同claudeLoop, 另有'result' { n, action }.
 *
 * @param {Object} [opt={}] 輸入設定物件, 另收keepClaude之全部參數; 給了而無效即同步拋錯
 * @param {Number} [opt.intervalMs=600000] 輸入間隔毫秒
 * @param {Number} [opt.stopPollMs=2000] 輸入檢查停止請求與更新心跳之間隔毫秒
 * @param {Function} [opt.onResult=null] 輸入每次結束之回調函數, 格式為(r)=>{}, r同keepClaude之結果
 * @param {Function} [opt.onTrace=null] 輸入觀察回調函數, 格式為(e)=>{}
 * @param {Object} [inner={}] 輸入keepWith之內部設定(測試用)
 * @returns {Object} 回傳{ stop, done }, 同startRotateClaude
 */
function startKeep(opt, inner = {}) {
    let rd = getOptReader('w-manage-ai startKeep', opt)
    let { switchLog, claudeExe } = readSwitchLogOpt(rd)
    let funGetQuota = rd.strict('funGetQuota', getQuotaClaude, isfun, 'a function')
    let intervalMs = rd.int('intervalMs', KEEP_EVERY_MS, { use: 'timer', min: 1 }, 'a positive integer of milliseconds')
    let stopPollMs = rd.int('stopPollMs', 2000, { use: 'timer', min: 1 }, 'a positive integer of milliseconds')
    let onResult = rd('onResult', null, isfun, 'a function', 'null')
    let trace = getTrace({ onTrace: rd('onTrace', null, isfun, 'a function', 'null') })
    let p = getClaudePaths(opt)
    resolveClaudeExe(opt)
    let noted = new Map()

    //rotateWatcher, 存活之自動切換監看者; 登錄讀不到者視為沒有(照常執行: 兩者以槽位鎖互斥)
    let rotateWatcher = () => {
        try {
            return getWatch(p)
        }
        catch (err) {
            return null
        }
    }

    let onTick = async ({ n, isStopped }) => {
        let watcher = rotateWatcher()
        let r = watcher !== null
            ? { action: 'covered', reason: '', accounts: [], warnings: [], watcher }
            : await keepWith({ ...inner, p, getExe: () => resolveClaudeExe({ claudeExe }), switchLog, funGetQuota, isStopped, noted })
        if (isStopped()) {
            return
        }
        if (trace) {
            trace('result', { n, action: r.action })
        }
        if (onResult) {
            pm2resolve(onResult)(r) //不等待, 其錯誤不影響計時器
        }
    }

    let h = startLoop({
        p: { ...p, watchName: KEEP_WATCH_NAME },
        info: { mode: 'keep', threshold: null, intervalMs, log: '' },
        singleton: true,
        intervalMs,
        stopPollMs,
        trace,
        startInfo: { intervalMs },
        onTick,
    })
    return { stop: () => h.stop('manual'), done: h.done }
}


export { keepClaude, keepOnce, keepWith, readState, whyInUse, getRenewEnv, startKeep, IN_USE, RENEWED, LIVE_GONE, NOT_OWNER, KEEP_EVERY_MS, SETTLE_MS, RENEW_TIMEOUT_MS, ACCOUNT_MAX_MS, HOLD_MAX_MS }
