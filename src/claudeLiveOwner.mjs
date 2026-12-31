import isestr from 'wsemi/src/isestr.mjs'
import isobj from 'wsemi/src/isobj.mjs'
import pmTimeout from 'wsemi/src/pmTimeout.mjs'
import { getCredInfo, loginGap, isSameLogin, isMailShape, isBlank } from './claudeStore.mjs'
import { credOf, slotUuid, profileEmail, accountOf, slotOfMail } from './claudeSlots.mjs'
import { findOwner } from './claudeOwner.mjs'
import { safeEmail } from './claudeSwitchLog.mjs'


//使用中之登入屬於誰(R19): 維持、切換、自動輪換(經切換)、收錄四條路徑之第一步, 一律由identifyLive認定, 其後之比較新舊與存回見claudeAccounts之settleLive; 各路徑只決定其後自己之事
//本機檔案之認定(claudeOwner之findOwner)在憑證不帶accountUuid時只能信全域設定之email, 而登入時兩份檔各自寫入, 可能分屬兩個帳號; 認定無法由本機內容佐證者, 以w-dispatch-ai之getQuotaClaude(opt.useProfile)問一次該權杖屬於誰
//只在須問時連網(isUnsure): 平常之切換、維持與收錄不連網, 離線可用. 問與不問皆不看哪一份較新: 使用中者可能是另一帳號之登入, 認定所屬之後才談得上孰新


//ASK_MS, 問一次之時限
let ASK_MS = 10000


//MAX_ASKS, 一次動作最多問幾次: 問得之後憑證又變者再問一次, 仍變者視為問不到
let MAX_ASKS = 2


//askOwner, 問一次使用中之權杖屬於哪個帳號(只讀, 不換新; 呼叫端不得持有槽位鎖與Claude Code之鎖): 回傳{ email, why }, 問不到者email為'', why為原因類別
async function askOwner({ p, funGetQuota, askMs = ASK_MS }) {
    let q = null
    try {
        q = await pmTimeout(Promise.resolve(funGetQuota('', { useProfile: true, timeoutMs: askMs, ...(p.relocated ? { configDir: p.configDir } : {}) })), askMs)
    }
    catch (err) {
        return { email: '', why: err instanceof Error && err.code === 'TIMEOUT' ? 'timeout' : 'exception' }
    }
    if (isobj(q) && isMailShape(q.email)) {
        return { email: q.email.trim().toLowerCase(), why: '' } //不合現行規則者亦為答案(所屬已確定), 不為其建立槽位, 見settleLive
    }
    let why = isobj(q) ? [q.profileErrorType, q.errorType].find((v) => isestr(v) && /^[a-z-]{1,40}$/.test(v)) : undefined
    return { email: '', why: why ?? 'unknown' }
}


//loginInfoOf, 槽位所存之登入(getCredInfo之結果), 見credOf
let loginInfoOf = (slot) => getCredInfo(credOf(slot))


/**
 * 所認定之帳號是否須連網查證
 *
 * 不須者: 憑證帶accountUuid且即全域設定或該槽位所記者; 憑證與該槽位所存者逐字相同(權杖相同者已由findOwner認出); 登入期限與該槽位完全相同(即同一次登入之換發)而沒有其他槽位相差在60秒以內.
 *
 * 與該槽位之期限只差數秒者仍須問: 另一帳號於一分鐘內登入而該帳號之槽位仍存舊登入者, 離線看來與同一次登入無異.
 *
 * @param {Object} o 輸入{ live, owner, slots }, live為readLive之結果(cred不可為null), owner為所認定者{ email, slot }(沒有槽位者slot為null), slots為scanSlots之結果(含讀不到者)
 * @returns {Boolean} 回傳是否須查證
 */
function isUnsure({ live, owner, slots }) {
    let info = getCredInfo(live.cred.json)
    let { slot } = owner
    let known = [live.oauthAccount ? live.oauthAccount.accountUuid : '', slot === null ? '' : slotUuid(slot)]
    if (info.accountUuid !== '' && known.includes(info.accountUuid)) {
        return false
    }
    if (slot !== null && slot.credText === live.cred.text) {
        return false
    }
    return slot === null || loginGap(info, loginInfoOf(slot)) !== 0 || slots.some((s) => s !== slot && isSameLogin(info, loginInfoOf(s)))
}


/**
 * 認定使用中之登入屬於誰, 不寫檔: 先以本機檔案認定(findOwner: 帳號識別、權杖與任一槽位相同、未完成切換之目標、全域設定之email), 佐證不了者(isUnsure)與完全認不出者以該權杖問一次
 *
 * @param {Object} o 輸入{ live, slots, marker, answerOf }, live為readLive之結果(cred不可為null), slots為scanSlots之結果(含讀不到者: 其憑證檔可讀者照比), marker為readMarker之結果, answerOf見withAnswer
 * @returns {Object} 回傳null為須先問(見withAnswer); 否則為{ state, by, asked, email, slot, named, why }: state為'sure'(本機檔案足以認定, 或已問得)、'unknown'(問不到, 以本機檔案所認定者為準, why為原因類別)或'none'(認不出: 本機檔案無從認定而又問不到, email為''); by同findOwner, 問得為另一帳號者為'asked'; asked為是否由問得之答案認定; email與named為使用中之登入所屬、全域設定所記之帳號之名稱(見claudeSlots之accountOf; 後者沒有為''), 相同者即同一帳號; slot為所屬帳號之槽位(可能為讀不到者, 帶err), 沒有槽位者為null, 槽位夾內容全空(見claudeStore之isBlank)者亦是
 */
function identifyLive({ live, slots, marker, answerOf }) {
    let config = accountOf(live, slots)
    let named = config.email
    let { accountUuid } = getCredInfo(live.cred.json)
    let owner = findOwner({ live, slots, marker })
    let none = (why) => ({ state: 'none', by: '', asked: false, email: '', slot: null, named, why })
    let ofOwner = (o) => ({ by: owner.by, email: owner.email, slot: owner.slot !== null && isBlank(owner.slot) ? null : owner.slot, named, why: '', ...o })
    if (owner !== null && (['uuid', 'text'].includes(owner.by) || !isUnsure({ live, owner, slots }))) {
        return ofOwner({ state: 'sure', asked: false })
    }
    if (owner === null && accountUuid !== '') {
        return none('mixed') //憑證自帶識別而與全域設定及各槽位皆不合者, 亦可能為登入進行中, 不問
    }
    let a = answerOf(live.cred.text)
    if (a === null) {
        return null
    }
    if (a.email === '') {
        return owner === null ? none(a.why) : ofOwner({ state: 'unknown', asked: false, why: a.why })
    }
    //答案為該帳號現在之email: 即全域設定所記者為該帳號, 否則依槽位所記對到帳號, 沒有槽位記有者為尚無槽位之帳號
    let isConfig = a.email === profileEmail(live.oauthAccount)
    let slot = isConfig ? config.slot : slotOfMail(a.email, slots, accountUuid)
    let email = isConfig ? named : (slot?.email ?? a.email)
    if (!isConfig && slot === null && [named, owner?.email].includes(email)) {
        return none('name-taken') //尚無槽位之帳號, 其現在之email恰為全域設定所記(或本機檔案所認定)之帳號之槽位夾名: 不得當成該帳號
    }
    if (owner !== null && email === owner.email) {
        return ofOwner({ state: 'sure', asked: true })
    }
    return { state: 'sure', by: email === named ? 'email' : 'asked', asked: true, email, slot, named, why: '' }
}


/**
 * 執行一個可能須先問帳號之動作(run, 於槽位鎖內重讀重判並寫入); 問時不持有任何槽位鎖或Claude Code之鎖
 *
 * 先以peek於鎖外試判, 須問者問一次再執行run; run於鎖內所見之憑證不是問過之那一份者(其間已變), 不寫入即返回, 再問一次後重新執行; 仍變者視為問不到.
 *
 * @param {Object} o 輸入{ p, funGetQuota, askMs, onAsked }, p為getClaudePaths之結果, funGetQuota見keepClaude, onAsked為每次問得後以{ email, why }呼叫之函數(可不給)
 * @param {Function} peek 輸入鎖外試判之函數(answerOf) => Promise, 須呼叫answerOf而不寫任何檔; 拋錯忽略(由run重判時拋出)
 * @param {Function} run 輸入執行函數(answerOf) => Promise; answerOf(憑證原文)回傳{ email, why }(email為''者問不到), 回傳null者須先問, run應不寫入任何檔即返回(其回傳值不用), 稍後會再被呼叫
 * @returns {Promise} 回傳Promise, resolve為run之結果
 */
async function withAnswer({ p, funGetQuota, askMs, onAsked }, peek, run) {
    let asked = null
    let count = 0
    let need = null //待問之憑證原文
    let answerOf = (credText) => {
        if (asked !== null && asked.credText === credText) {
            return asked
        }
        if (count >= MAX_ASKS) {
            return { email: '', why: 'changed' }
        }
        need = credText
        return null
    }
    try {
        await peek(answerOf)
    }
    catch (err) {
        //試判不出者由run於鎖內重判
    }
    for (;;) {
        if (need !== null) {
            let credText = need
            need = null
            count++
            asked = { credText, ...await askOwner({ p, funGetQuota, askMs }) }
            onAsked?.(asked)
        }
        let r = await run(answerOf)
        if (need === null) {
            return r
        }
    }
}


//ownerNote, 使用中之登入不屬全域設定所記之帳號(named, 沒有為'')時, 各處警告與錯誤共用之前半句
let ownerNote = (email, named) => `the live credentials belong to ${safeEmail(email)} while the global config names ${named === '' ? 'no account' : safeEmail(named)}`


export { isUnsure, identifyLive, withAnswer, ownerNote }
