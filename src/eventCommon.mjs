import fs from 'fs'
import os from 'os'
import path from 'path'
import crypto from 'crypto'
import delay from 'wsemi/src/delay.mjs'
import fsReadJson from 'wsemi/src/fsReadJson.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import isenum from 'wsemi/src/isenum.mjs'
import isFileName from 'wsemi/src/isFileName.mjs'
import isPlainObj from 'wsemi/src/isPlainObj.mjs'
import strTruncate from 'wsemi/src/strTruncate.mjs'
import { writeTextAtomic } from './claudeStore.mjs'
import { maskCtl } from './cliCommon.mjs'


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

//TEMP_KEEP_MS, 原子寫入中斷而殘留之暫存檔保留期間(寫入僅需數秒, 逾此者必為殘留)
let TEMP_KEEP_MS = 24 * 3600000

//MAX_MINUTES, 分鐘數參數之上限(一年); MINUTES, 各分鐘數參數之預設(命令列與函數共用)
let MAX_MINUTES = 525600
let MINUTES = { wait: 30, hook: 55, stream: 29, remind: 30 }

//EVENT_EXIT, 事件類命令列之離開碼: 0=成功(有事件、已發布、已確認等)、1=其他失敗(含中樞不可連)、2=參數錯誤、3=eventWait等候逾時、4=對象已有接收端(或本接收端已交接給他接收端)、5=對象屬他專案;
//0、1、2之意義與claude類命令列相同; 3、4、5為本類命令列自有(各命令列之離開碼以其說明為準, 不與claude類之3、4混用)
let EVENT_EXIT = { ok: 0, fail: 1, usage: 2, timeout: 3, busy: 4, owner: 5 }

//HOOK_WAKE, eventWait --hook(Stop hook, asyncRewake)以此離開碼結束即叫醒Claude, 摘要為stderr之內容
let HOOK_WAKE = 2

//MSG_HUB_DOWN, 中樞不可連時之提示(不自動啟動中樞)
let MSG_HUB_DOWN = '中樞不可連, 請以 eventHub --ensure 啟動(node eventHub.mjs --ensure)'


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


/**
 * 檢測分鐘數參數(數字或數字字串, 可含小數); 給了而無效者拋EVENT_INVALID(訊息固定, 不含傳入之值), 不改用預設(時間長短決定何時放棄等待與何時提醒)
 *
 * @param {Number} v 輸入分鐘數, undefined與null為未給
 * @param {String} name 輸入訊息中之參數名
 * @param {Boolean} positive 輸入是否須大於0(否則可為0)
 * @param {Number} dflt 輸入未給時之預設值
 * @returns {Number} 回傳分鐘數
 */
function chkMinutes(v, name, positive, dflt) {
    if (v === undefined || v === null) {
        return dflt
    }
    if (!isenum(v, { max: MAX_MINUTES, ...(positive ? { gt: 0 } : { min: 0 }) })) {
        throw new EventError('EVENT_INVALID', `${name}須為${positive ? '大於0' : '不小於0'}且不超過${MAX_MINUTES}之數字(分鐘)`)
    }
    return Number(v)
}


//isDateMs, 是否為Date可表示之毫秒時間戳(有限且絕對值不逾8.64e15; 逾者new Date(v).toISOString()拋RangeError)
let isDateMs = (v) => Number.isFinite(v) && Math.abs(v) <= 8.64e15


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
    let optRoot = rd.strictPath('eventRoot', '')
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


//isTarget, 是否為合法之對象名(接收端對象名不得為_all); 對象名作收件匣之資料夾名與各檔名, 故另拒Windows保留裝置名(CON、NUL、COM1等, 不分大小寫), 不分平台(同一對象名可能跨機使用)
function isTarget(v, allowAll = false) {
    return typeof v === 'string' && reTarget.test(v) && isFileName(v, { platform: 'win32', win32Strict: true }) && (allowAll || v !== TARGET_ALL)
}


//targetRule, 對象名規則之說明(各入口之錯誤訊息共用)
let targetRule = (allowAll = false) => `須為英數、底線、連字號組成之1至64字元(${allowAll ? '_all為廣播; 不可為Windows保留名, 如CON、NUL' : '不可為_all或Windows保留名, 如CON、NUL'})`


//chkTarget, 檢測對象名; 不合者拋EVENT_INVALID(訊息固定, 不含傳入之值)
function chkTarget(v, allowAll = false) {
    if (!isTarget(v, allowAll)) {
        throw new EventError('EVENT_INVALID', `target${targetRule(allowAll)}`)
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
        if (!isPlainObj(meta)) {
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


//writeFileAtomic, 同夾暫存名(<目標>.<pid>-<時間>-<隨機>.tmp)再改名(同步); 目標被占用者有限重試(合計約0.3秒, 不久占事件迴圈); 失敗時清除暫存檔並拋出(code為系統錯誤碼)
function writeFileAtomic(fp, text) {
    writeTextAtomic(fp, text, { retries: 3 })
}


//reTemp, 原子寫入之暫存檔名: 現行形式, 及1.0.20以前之.tmp-<pid>-<8碼>與憑證建立用之.tmp-token-<pid>-<8碼>
let reTemp = /^\.tmp-(?:token-)?\d+-[0-9a-f]{8}$|\.\d+-[0-9a-z]+-[0-9a-z]{1,4}\.tmp$/


/**
 * 清除事件根目錄下(根、locks、owners與各對象之收件匣)寫入中斷而殘留逾保留期間之暫存檔; 於中樞與接收端啟動時執行, 查詢不了或刪不掉者略過(留待下次)
 *
 * @param {Object} paths 輸入getEventPaths之結果
 * @returns {Number} 回傳清除之檔數
 */
function cleanTemps(paths) {
    let list = (dir) => {
        try {
            return fs.readdirSync(dir).map((name) => path.join(dir, name))
        }
        catch (err) {
            return []
        }
    }
    let n = 0
    for (let dir of [paths.root, paths.lockRoot, paths.ownerRoot, ...list(paths.inboxRoot)]) {
        for (let fp of list(dir).filter((v) => reTemp.test(path.basename(v)))) {
            try {
                if (Date.now() - fs.statSync(fp).mtimeMs > TEMP_KEEP_MS) {
                    fs.rmSync(fp)
                    n++
                }
            }
            catch (err) {
                //查詢不了或刪不掉者留待下次啟動
            }
        }
    }
    return n
}


/**
 * 讀取JSON檔並分辨結果(本套件事件類讀JSON之單一擁有者; 呼叫端須依state處置, 不得把毀損或讀不到當成不存在)
 *
 * @param {String} fp 輸入檔案路徑
 * @param {Function} isShape 輸入內容是否合格之判定函數(v) => Boolean
 * @returns {Object} 回傳{ state, value, code }: state為'ok'(value為內容)、'missing'(不存在)、'corrupt'(讀得到而不是合法JSON或內容不合格)或'unreadable'(占用、權限等, code為系統錯誤碼); 非'ok'者value為null
 */
function readJsonState(fp, isShape) {
    let r = fsReadJson(fp)
    if (r.error) {
        let state = r.error instanceof SyntaxError ? 'corrupt' : (r.error.code === 'ENOENT' ? 'missing' : 'unreadable')
        return { state, value: null, code: r.error.code ?? '' }
    }
    return isShape(r.success) ? { state: 'ok', value: r.success, code: '' } : { state: 'corrupt', value: null, code: '' }
}


//IO_WAIT_MS, 一時讀不到(占用)時重試之合計上限; IO_RETRY_MS, 各次之間隔(非阻塞)
let IO_WAIT_MS = 2500
let IO_RETRY_MS = 200


//readJsonRetry, 同readJsonState; 讀不到者以非阻塞等待有限重試, 用盡仍讀不到才回傳'unreadable'
async function readJsonRetry(fp, isShape) {
    let end = Date.now() + IO_WAIT_MS
    for (;;) {
        let r = readJsonState(fp, isShape)
        if (r.state !== 'unreadable' || Date.now() >= end) {
            return r
        }
        await delay(IO_RETRY_MS)
    }
}


/**
 * 讀取中樞憑證(token)並分辨取不到之原因
 *
 * @param {Object} paths 輸入getEventPaths之結果
 * @returns {Object} 回傳{ token, code }: token為空字串者取不到憑證, 其code為系統錯誤碼(讀不到, 如占用)或空字串(不存在即中樞尚未於此根目錄啟動過, 或內容不合格)
 */
function readTokenState(paths) {
    try {
        let t = fs.readFileSync(paths.tokenFile, 'utf8').trim()
        return { token: /^[A-Za-z0-9_-]{16,256}$/.test(t) ? t : '', code: '' }
    }
    catch (err) {
        return { token: '', code: err.code === 'ENOENT' ? '' : err.code }
    }
}


//readEventToken, 讀取中樞憑證; 取不到(不論原因)回傳空字串, 只供探測中樞是否可連
let readEventToken = (paths) => readTokenState(paths).token


/**
 * 備妥中樞之憑證: 憑證檔已有合格者沿用, 不存在或內容不合格者隨機產生; 此時不寫檔, 由save寫入. 讀不到者兩步皆拋錯(不以新憑證覆寫既有者, 否則已啟動之各端皆無法連線)
 *
 * save須於該中樞已綁埠且持有資料庫之後才呼叫(同一事件根目錄只有一個中樞做得到): 先寫者, 他方中樞執行中而憑證檔遺失或毀損時, 啟動失敗之一方已把憑證檔換成執行中者不認得之值
 *
 * @param {Object} paths 輸入getEventPaths之結果, 事件根目錄須已存在
 * @returns {Object} 回傳{ token, save() }: save以暫存檔加改名寫入token, 檔內已是該值者不寫, 為他值者以本中樞者為準; 寫不進去者拋HUB_START
 */
function prepareEventToken(paths) {
    let read = () => {
        let r = readTokenState(paths)
        if (r.code !== '') {
            throw new EventError('HUB_START', `中樞憑證讀不到(code ${r.code}), 不覆寫既有憑證, 中樞未啟動`)
        }
        return r.token
    }
    let token = read() || crypto.randomBytes(32).toString('hex')
    let save = () => {
        if (read() === token) {
            return
        }
        let tmp = path.join(paths.root, `.tmp-token-${process.pid}-${crypto.randomBytes(4).toString('hex')}`)
        try {
            fs.writeFileSync(tmp, `${token}\n`, { mode: 0o600 })
            fs.renameSync(tmp, paths.tokenFile)
        }
        catch (err) {
            throw new EventError('HUB_START', `中樞憑證寫不進去(code ${err.code}), 中樞未啟動`)
        }
        finally {
            fs.rmSync(tmp, { force: true })
        }
    }
    return { token, save }
}


//sanitizeLine, 摘要用: 換行與控制字元換成空白、雙向控制等不可見字元換成?(避免內容偽造摘要行或顛倒顯示次序), 並以字元為單位截斷(不切開代理對)
function sanitizeLine(s, max = 80) {
    return strTruncate(maskCtl(s).trim(), max, { byCodePoint: true })
}


export {
    DEFAULT_PORT, HOST, TARGET_ALL, TOPIC_PREFIX, TOPIC_TIMER, HUB_CLIENT_ID, CONTENT_MAX_BYTES, META_MAX_BYTES, DONE_KEEP_MS, TEMP_KEEP_MS, MAX_MINUTES, MINUTES, IO_WAIT_MS, IO_RETRY_MS, EVENT_EXIT, HOOK_WAKE, MSG_HUB_DOWN,
    EventError, getEventPaths, getEventPort, isTarget, targetRule, chkTarget, chkMinutes, isDateMs, isEventId, buildEvent, isEventShape, writeFileAtomic, cleanTemps, readJsonState, readJsonRetry, readTokenState, readEventToken, prepareEventToken, sanitizeLine
}
