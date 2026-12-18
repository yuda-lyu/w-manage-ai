import fs from 'fs'
import os from 'os'
import path from 'path'
import crypto from 'crypto'
import isestr from 'wsemi/src/isestr.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'


//本機事件通知共用: 常數、路徑、對象名與事件之檢測、中樞憑證(token)、錯誤型別

//DEFAULT_PORT, 中樞預設監聽埠(只綁127.0.0.1); 選自未列於跨套件埠表、非常見服務埠且不在Windows排除範圍者
let DEFAULT_PORT = 8717

//HOST, 中樞與各端點之連線位址(只綁本機)
let HOST = '127.0.0.1'

//TARGET_ALL, 廣播對象
let TARGET_ALL = '_all'

//TOPIC_PREFIX, 事件主題前綴: event/<對象名>; TOPIC_TIMER, 排程事件之控制主題(只有中樞之內部用戶端訂閱)
let TOPIC_PREFIX = 'event/'
let TOPIC_TIMER = 'event-ctl/timer'

//HUB_CLIENT_ID, 中樞內部用戶端之持久clientId; 接收端為event-<對象名>(對象名不含小數點, 兩者不可能相同)
let HUB_CLIENT_ID = 'w-manage-ai-event-hub'

//CONTENT_MAX_BYTES, 事件內容(UTF-8)上限; META_MAX_BYTES, meta序列化後之上限
let CONTENT_MAX_BYTES = 16384
let META_MAX_BYTES = 4096

//DONE_KEEP_MS, 已確認事件(_done/)保留期間
let DONE_KEEP_MS = 7 * 24 * 3600000

//EVENT_EXIT, 事件類命令列之離開碼: 0=成功(有事件、已發布、已確認等)、1=其他失敗(含中樞不可連)、2=參數錯誤、3=eventWait等候逾時、4=對象已有接收端(或本接收端已交接給他接收端)、5=對象屬他專案;
//0、1、2之意義與claude類命令列相同; 3、4、5為本類命令列自有(各命令列之離開碼以其說明為準, 不與claude類之3、4混用)
let EVENT_EXIT = { ok: 0, fail: 1, usage: 2, timeout: 3, busy: 4, owner: 5 }

//HOOK_WAKE, eventWait --hook(Stop hook, asyncRewake)以此離開碼結束即叫醒Claude, 摘要為stderr之內容
let HOOK_WAKE = 2

//MSG_HUB_DOWN, 中樞不可連時之提示(不自動啟動中樞)
let MSG_HUB_DOWN = '中樞不可連, 請以 eventHub --ensure 啟動(node eventHub.mjs --ensure)'


//isPathStr, 路徑字串: 非空且不含NUL
let isPathStr = (v) => isestr(v) && !v.includes('\0')


/**
 * 取得中樞連線埠: opt.port > DEFAULT_PORT; 給了而無效(非1至65535之整數)即拋錯, 不改用預設(改用預設會使訊息送往另一個服務)
 *
 * @param {Object} [opt={}] 輸入設定物件
 * @param {Number} [opt.port] 輸入中樞埠
 * @returns {Number} 回傳埠
 */
function getEventPort(opt) {
    let rd = getOptReader('w-manage-ai getEventPort', opt)
    return rd.strictInt('port', DEFAULT_PORT, { use: 'port' }, 'an integer from 1 to 65535')
}


//EventError, 事件類函數拋出之錯誤: code為'EVENT_INVALID'(參數無效)、'HUB_UNREACHABLE'(中樞不可連)、'HUB_TIMEOUT'(中樞無回應)、'HUB_START'(中樞無法啟動, 如埠已被占用或資料庫已被另一個中樞鎖住)、'EVENT_IO'(讀寫本機檔失敗);
//對象已有接收端不是錯誤, 以結果之state為'busy'回傳(命令列離開碼4)
class EventError extends Error {
    constructor(code, message) {
        super(message)
        this.name = 'EventError'
        this.code = code
    }
}


/**
 * 取得本機事件通知之路徑
 *
 * 根目錄: opt.eventRoot > ~/.w-manage-ai/event; 給了而無效(非字串、空字串、含NUL)即拋錯, 不改用預設
 *
 * @param {Object} [opt={}] 輸入設定物件
 * @param {String} [opt.eventRoot] 輸入事件根目錄
 * @returns {Object} 回傳{ root, dbDir, tokenFile, hubLog, hubPid, timersFile, inboxRoot, lockRoot, ownerRoot, inboxDir(target), doneDir(target), notifiedFile(target), hubDownFile(target), lockFile(target), handoverFile(target), ownerFile(target) }
 */
function getEventPaths(opt) {
    let rd = getOptReader('w-manage-ai getEventPaths', opt)
    let optRoot = rd.strict('eventRoot', '', isPathStr, 'a non-empty string without NUL')
    let root = path.resolve(optRoot || path.join(os.homedir(), '.w-manage-ai', 'event'))
    let inboxRoot = path.join(root, 'inbox')
    let lockRoot = path.join(root, 'locks')
    let ownerRoot = path.join(root, 'owners')
    return {
        root,
        dbDir: path.join(root, 'db'),
        tokenFile: path.join(root, 'token'),
        hubLog: path.join(root, 'hub.log'),
        hubPid: path.join(root, 'hub.pid'),
        timersFile: path.join(root, 'timers.json'),
        inboxRoot,
        lockRoot,
        ownerRoot,
        inboxDir: (target) => path.join(inboxRoot, target),
        doneDir: (target) => path.join(inboxRoot, target, '_done'),
        notifiedFile: (target) => path.join(inboxRoot, target, '_notified.json'),
        hubDownFile: (target) => path.join(inboxRoot, target, '_hubdown.json'),
        lockFile: (target) => path.join(lockRoot, `${target}.lock`),
        handoverFile: (target) => path.join(lockRoot, `${target}.handover`),
        ownerFile: (target) => path.join(ownerRoot, `${target}.json`),
    }
}


//reTarget, 對象名: 英數、底線、連字號, 1至64字元(用於主題、clientId與資料夾名, 不含小數點、斜線與萬用字元)
let reTarget = /^[A-Za-z0-9_-]{1,64}$/

//reEventId, 事件id: 英數起首, 其後英數、底線、連字號, 共1至128字元(用於檔名; 不得以底線起首, 以免與收件匣內之_notified.json、_hubdown.json、_done/相撞)
let reEventId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/


//isTarget, 是否為合法之對象名(接收端對象名不得為_all)
function isTarget(v, allowAll = false) {
    return typeof v === 'string' && reTarget.test(v) && (allowAll || v !== TARGET_ALL)
}


//chkTarget, 檢測對象名; 不合者拋EVENT_INVALID(訊息固定, 不含傳入之值)
function chkTarget(v, allowAll = false) {
    if (!isTarget(v, allowAll)) {
        throw new EventError('EVENT_INVALID', `target須為英數、底線、連字號組成之1至64字元${allowAll ? '(_all為廣播)' : '(不可為_all)'}`)
    }
    return v
}


//isEventId, 是否為合法之事件id
function isEventId(v) {
    return typeof v === 'string' && reEventId.test(v)
}


//byteLen, UTF-8位元組數
let byteLen = (s) => Buffer.byteLength(s, 'utf8')


//hasCtl, 是否含控制字元(換行、NUL等)
let hasCtl = (s) => /\p{Cc}/u.test(s)


/**
 * 建立並檢測一則事件(未帶time者由發布當下補)
 *
 * @param {Object} msg 輸入{ target, type, source, content, meta, id }
 * @returns {Object} 回傳{ id, target, type, source, content, meta, time }(time為空字串, 待發布時補)
 */
function buildEvent(msg) {
    if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) {
        throw new EventError('EVENT_INVALID', '事件須為物件')
    }
    let { target, type, source = '', content, meta, id } = msg
    chkTarget(target, true)
    if (typeof type !== 'string' || type === '' || type.length > 64 || /\s/.test(type) || hasCtl(type)) {
        throw new EventError('EVENT_INVALID', 'type須為1至64字元之非空字串, 不可含空白與控制字元')
    }
    if (typeof source !== 'string' || source.length > 64 || hasCtl(source)) {
        throw new EventError('EVENT_INVALID', 'source須為至多64字元之字串, 不可含控制字元')
    }
    if (typeof content !== 'string') {
        throw new EventError('EVENT_INVALID', 'content須為字串')
    }
    if (byteLen(content) > CONTENT_MAX_BYTES) {
        throw new EventError('EVENT_INVALID', `content逾${CONTENT_MAX_BYTES}位元組(16 KiB)上限`)
    }
    let m = null
    if (meta !== undefined && meta !== null) {
        if (typeof meta !== 'object' || Array.isArray(meta)) {
            throw new EventError('EVENT_INVALID', 'meta須為一般物件')
        }
        let j = ''
        try {
            j = JSON.stringify(meta)
        }
        catch (err) {
            throw new EventError('EVENT_INVALID', 'meta須可序列化為JSON')
        }
        if (typeof j !== 'string') {
            //toJSON回傳undefined(或函式、symbol)者JSON.stringify得undefined, 不可序列化
            throw new EventError('EVENT_INVALID', 'meta須可序列化為JSON')
        }
        if (byteLen(j) > META_MAX_BYTES) {
            throw new EventError('EVENT_INVALID', `meta序列化後逾${META_MAX_BYTES}位元組上限`)
        }
        m = JSON.parse(j)
    }
    let eid = id === undefined ? crypto.randomUUID() : id
    if (!isEventId(eid)) {
        throw new EventError('EVENT_INVALID', 'id須為英數、底線、連字號組成之1至128字元, 且以英數起首')
    }
    return { id: eid, target, type, source, time: '', content, meta: m }
}


//isEventShape, 接收到之訊息是否為合法事件(id、target、type、source、content皆合buildEvent之規則); 不合者接收端記錄後丟棄(重送亦不會變合法)
function isEventShape(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v) && isEventId(v.id) && isTarget(v.target, true) &&
        typeof v.type === 'string' && v.type !== '' && v.type.length <= 64 && !/\s/.test(v.type) && !hasCtl(v.type) &&
        typeof v.source === 'string' && v.source.length <= 64 && !hasCtl(v.source) &&
        typeof v.content === 'string' && byteLen(v.content) <= CONTENT_MAX_BYTES && typeof v.time === 'string'
}


//writeFileAtomic, 同夾暫存名再改名(同步); 暫存名以.起首, 清單與接收端皆略過; 失敗時清除暫存檔並拋出
function writeFileAtomic(fp, text) {
    let tmp = path.join(path.dirname(fp), `.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`)
    try {
        fs.writeFileSync(tmp, text)
        fs.renameSync(tmp, fp)
    }
    catch (err) {
        try {
            fs.rmSync(tmp, { force: true })
        }
        catch (err2) {
            //暫存檔清不掉時留待人工處理(以.tmp-起首, 不影響讀取)
        }
        throw err
    }
}


//readJson, 讀JSON檔; 不存在或解析失敗回傳fallback
function readJson(fp, fallback = null) {
    try {
        return JSON.parse(fs.readFileSync(fp, 'utf8'))
    }
    catch (err) {
        return fallback
    }
}


/**
 * 讀取中樞憑證(token); 檔案不存在(中樞尚未於此根目錄啟動過)回傳空字串
 *
 * @param {Object} paths 輸入getEventPaths之結果
 * @returns {String} 回傳token或空字串
 */
function readEventToken(paths) {
    try {
        let t = fs.readFileSync(paths.tokenFile, 'utf8').trim()
        return /^[A-Za-z0-9_-]{16,256}$/.test(t) ? t : ''
    }
    catch (err) {
        return ''
    }
}


/**
 * 取得中樞憑證; 不存在時隨機產生並以「暫存檔加hard link」建立(建立即互斥, 兩個中樞同時首次啟動者以先建者為準)
 *
 * @param {Object} paths 輸入getEventPaths之結果
 * @returns {String} 回傳token
 */
function ensureEventToken(paths) {
    let t = readEventToken(paths)
    if (t !== '') {
        return t
    }
    fs.mkdirSync(paths.root, { recursive: true })
    let fresh = crypto.randomBytes(32).toString('hex')
    let tmp = path.join(paths.root, `.tmp-token-${process.pid}-${crypto.randomBytes(4).toString('hex')}`)
    fs.writeFileSync(tmp, `${fresh}\n`, { mode: 0o600 })
    try {
        fs.linkSync(tmp, paths.tokenFile)
    }
    catch (err) {
        if (err.code !== 'EEXIST') {
            throw err
        }
        //已有他方先建(或內容無效而殘留): 有效者以其為準, 無效者(空或破損)覆蓋
        let cur = readEventToken(paths)
        if (cur === '') {
            fs.renameSync(tmp, paths.tokenFile)
            return fresh
        }
        return cur
    }
    finally {
        fs.rmSync(tmp, { force: true })
    }
    return fresh
}


//sanitizeLine, 摘要用: 換行與控制字元換成空白並截斷(避免多行內容偽造摘要行)
function sanitizeLine(s, max = 80) {
    let t = String(s).replace(/\p{Cc}+/gu, ' ').trim()
    return t.length > max ? `${t.slice(0, max)}...` : t
}


export {
    DEFAULT_PORT, HOST, TARGET_ALL, TOPIC_PREFIX, TOPIC_TIMER, HUB_CLIENT_ID, CONTENT_MAX_BYTES, META_MAX_BYTES, DONE_KEEP_MS, EVENT_EXIT, HOOK_WAKE, MSG_HUB_DOWN,
    EventError, getEventPaths, getEventPort, isTarget, chkTarget, isEventId, buildEvent, isEventShape, writeFileAtomic, readJson, readEventToken, ensureEventToken, sanitizeLine, isPathStr
}
