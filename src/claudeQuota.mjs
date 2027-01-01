import isestr from 'wsemi/src/isestr.mjs'
import isobj from 'wsemi/src/isobj.mjs'
import pm2resolve from 'wsemi/src/pm2resolve.mjs'
import { isExpired } from './claudeStore.mjs'
import { mailOf } from './claudeSlots.mjs'


//getBlocked, 取額度結果內已達門檻之視窗; 預設只看全帳號視窗(scope為空), 單一模型之視窗(如Fable)不計
function getBlocked(q, threshold, includeScoped) {
    let ws = Array.isArray(q.windows) ? q.windows : []
    return ws.filter((w) => {
        if (!isobj(w) || !Number.isFinite(w.usedPercent)) {
            return false
        }
        if (!includeScoped && isestr(w.scope)) {
            return false
        }
        return w.usedPercent >= threshold
    })
}


//getUntil, 被擋視窗之最晚重置時刻(毫秒), 無可解析者回傳null
function getUntil(blocked) {
    let ts = blocked.map((w) => Date.parse(w.resetAt)).filter((t) => Number.isFinite(t))
    return ts.length > 0 ? Math.max(...ts) : null
}


//getUsedMax, 納入判斷之視窗中最高之使用百分比(非有限數字者不計, 如NaN、Infinity), 無視窗回傳null(代表額度未知)
function getUsedMax(q, includeScoped) {
    let ws = Array.isArray(q.windows) ? q.windows : []
    let vs = ws.filter((w) => isobj(w) && Number.isFinite(w.usedPercent) && (includeScoped || !isestr(w.scope))).map((w) => w.usedPercent)
    return vs.length > 0 ? Math.max(...vs) : null
}


//getQuota, 查詢函數拋錯視同查詢失敗; 回傳之帳號須為所問者(額度查詢之單一擁有者, 各函數經askActive與askSlot使用)
async function getQuota(fun, email, opt) {
    //核對亦在內: 讀取回傳物件之欄位即拋錯者同為查詢失敗
    let r = await pm2resolve(async () => {
        let q = await fun(email, opt)
        if (!isobj(q)) {
            return { ok: false, errorType: 'invalid-result' }
        }
        if (q.ok && isestr(q.email) && q.email.toLowerCase() !== email) {
            return { ok: false, errorType: 'account-mismatch' }
        }
        return q
    })()
    return r.state === 'success' ? r.msg : { ok: false, errorType: 'exception' }
}


//askActive, 查使用中帳號之額度(rotateClaude、listClaude、openClaudeIdle共用): mail為全域設定所記之email, p為getClaudePaths之結果; 設定資料夾為預設者不給configDir
let askActive = (fun, mail, p) => getQuota(fun, mail, p.relocated ? { configDir: p.configDir } : {})


//askSlot, 查沒在使用之槽位(scanSlots之元素)之額度(共用同上): access token已到期或將於60秒內到期者不查, 回傳null; 查詢函數核對者為該槽位所記之email
async function askSlot(fun, slot, now) {
    return isExpired(slot.info.expiresAt, now) ? null : getQuota(fun, mailOf(slot), { configDir: slot.slotDir })
}


//pickWindows, 取額度視窗之公開欄位(label、usedPercent、resetAt、scope), 不帶其餘欄位
function pickWindows(q) {
    let ws = Array.isArray(q.windows) ? q.windows : []
    return ws.filter((w) => isobj(w)).map((w) => ({
        label: isestr(w.label) ? w.label : '',
        usedPercent: Number.isFinite(w.usedPercent) ? w.usedPercent : null,
        resetAt: isestr(w.resetAt) ? w.resetAt : '',
        scope: isestr(w.scope) ? w.scope : '',
    }))
}


export { getBlocked, getUntil, getUsedMax, askActive, askSlot, pickWindows }
