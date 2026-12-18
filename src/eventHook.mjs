import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import { EVENT_EXIT, HOOK_WAKE, EventError, getEventPaths, chkTarget, sanitizeLine, readJson, writeFileAtomic, isPathStr } from './eventCommon.mjs'
import { waitEvent } from './eventWait.mjs'


//Stop hook(asyncRewake)之接收端: 互動session之回合結束時背景等候事件, 有事件即以離開碼2叫醒Claude, 摘要寫在stderr


//ATTENDED_ENV, Claude Code設於hook行程之環境變數: 互動session為'1', claude -p為'0'(本套件於Claude Code 2.1.351實測; 見README)
let ATTENDED_ENV = 'CLAUDE_CODE_SESSION_ATTENDED'


//isAttended, 是否為互動session: 只認ATTENDED_ENV為'1'(CLAUDE_CODE_ENTRYPOINT於VS Code內起之claude -p亦繼承為claude-vscode, 不可靠), 或呼叫端明示attended
let isAttended = (env, attended) => attended === true || (env !== null && typeof env === 'object' && env[ATTENDED_ENV] === '1')


//toFwd, 路徑轉正斜線(hook命令由bash或cmd執行, 反斜線於bash內會被當跳脫字元)
let toFwd = (p) => p.split(path.sep).join('/')


/**
 * 組出事件摘要(寫入hook之stderr, 由Claude Code以系統提醒呈現給Claude): 首行說明數量與收件匣位置, 其後每則事件一行(id、type、source、內容前綴), 末行說明確認方式
 *
 * @param {Object} o 輸入{ target, inboxDir, events, remindMin, ackCmd }; events為[{ ev, reminder }]
 * @returns {String} 回傳多行字串
 */
function formatHookSummary({ target, inboxDir, events, remindMin, ackCmd }) {
    let nRemind = events.filter((x) => x.reminder).length
    let lines = [`[事件通知] 對象 ${target} 有 ${events.length} 則待處理事件${nRemind > 0 ? `(其中 ${nRemind} 則為提醒: 先前已通知而未確認)` : ''}, 完整內容見收件匣 ${toFwd(inboxDir)}/<id>.json`]
    for (let { ev, reminder } of events) {
        lines.push(`- ${ev.id} ${sanitizeLine(ev.type, 64)}${ev.source === '' ? '' : ` (${sanitizeLine(ev.source, 32)})`} ${sanitizeLine(ev.content, 80)}${reminder ? ' [提醒]' : ''}`)
    }
    lines.push(`處理後請確認: ${ackCmd} <id>...; 未確認者每 ${remindMin} 分鐘提醒一次`)
    return lines.join('\n')
}


/**
 * 執行Stop hook之等候(eventWait --hook): 回傳離開碼與要寫入stderr之文字
 *
 * 非互動session(claude -p等, 環境變數CLAUDE_CODE_SESSION_ATTENDED不為'1')不等候, 立即回傳0; 同一對象已有接收端者回傳0;
 * 有待通知之事件回傳2(叫醒Claude); 逾時或交接給他接收端回傳0; 中樞不可連者回傳2並說明, 且同一對象於remindMin內不再以此叫醒(回傳0);
 * 對象屬他專案者回傳5(非阻擋性錯誤, 不叫醒)並於stderr說明
 *
 * @param {Object} cfg 輸入{ target, timeoutMin, remindMin, attended, handover, owner, cwd }; attended為true時不檢查環境變數(供未設該變數之宿主); owner為專案根(未給者取env.CLAUDE_PROJECT_DIR, 再取cwd之專案根)
 * @param {Object} [env={}] 輸入hook行程之環境變數
 * @param {Object} [opt={}] 輸入設定物件(同waitEvent, 另有now)
 * @returns {Promise} 回傳Promise, resolve為{ code, stderr, state }, state為'non-interactive'、'busy'、'timeout'、'handover'、'owner'、'events'、'hub-down'或'hub-down-quiet'
 */
async function runHook(cfg, env = {}, opt = {}) {
    let { target, timeoutMin, remindMin, attended = false, handover = false, owner = '', cwd } = cfg
    chkTarget(target)
    let rd = getOptReader('w-manage-ai runHook', opt)
    let now = rd.strict('now', Date.now, isfun, 'a function')
    let paths = getEventPaths(opt)

    if (!isAttended(env, attended)) {
        return { code: EVENT_EXIT.ok, stderr: '', state: 'non-interactive' }
    }

    let r = await waitEvent({ target, timeoutMin, remindMin, hook: true, handover, owner, cwd, env }, opt)
    if (r.state === 'busy') {
        return { code: EVENT_EXIT.ok, stderr: '', state: 'busy' }
    }
    if (r.state === 'owner') {
        return { code: EVENT_EXIT.owner, stderr: `[事件通知] ${r.message}`, state: 'owner' }
    }
    if (r.state === 'handover') {
        return { code: EVENT_EXIT.ok, stderr: '', state: 'handover' }
    }
    let fpDown = paths.hubDownFile(target)
    if (r.state !== 'hub-down' && !r.hubDown) {
        fs.rmSync(fpDown, { force: true }) //中樞已可連, 清除不可連之提示記錄
    }
    if (r.state === 'timeout') {
        return { code: EVENT_EXIT.ok, stderr: '', state: 'timeout' }
    }
    if (r.state === 'events') {
        let ackCmd = `node "${toFwd(fileURLToPath(new URL('../eventAck.mjs', import.meta.url)))}" --target ${target}${opt.eventRoot ? ` --event-root "${toFwd(paths.root)}"` : ''}`
        let text = formatHookSummary({ target, inboxDir: paths.inboxDir(target), events: r.events, remindMin, ackCmd })
        return { code: HOOK_WAKE, stderr: r.hubDown ? `${text}\n(注意: ${r.message})` : text, state: 'events' }
    }

    //hub-down: 同一對象於remindMin內只叫醒一次
    let last = readJson(fpDown, null)
    let at = last !== null && Number.isFinite(last.at) ? last.at : 0
    if (at > 0 && now() - at < Math.round(remindMin * 60000)) {
        return { code: EVENT_EXIT.ok, stderr: '', state: 'hub-down-quiet' }
    }
    fs.mkdirSync(paths.inboxDir(target), { recursive: true })
    writeFileAtomic(fpDown, JSON.stringify({ at: now() }))
    return { code: HOOK_WAKE, stderr: `[事件通知] 對象 ${target}: ${r.message}`, state: 'hub-down' }
}


/**
 * 產出Stop hook之設定片段(只產出內容, 不寫任何設定檔): 以hooks.Stop掛一個asyncRewake之command hook, 命令為本套件之eventWait.mjs --hook
 *
 * @param {Object} cfg 輸入{ target, timeoutSec, remindMin, port, eventRoot, attended, handover, owner, nodePath, scriptPath }
 * @param {String} cfg.target 輸入對象名
 * @param {Number} [cfg.timeoutSec=3600] 輸入hook之timeout(秒, 120至86400之整數; 3600已實測可用); 等候時間為其減1分鐘(至少1分鐘, 故下限為120秒), 於hook被終止前自行結束
 * @param {Number} [cfg.remindMin=30] 輸入未確認事件之提醒間隔(分鐘, 0至525600)
 * @param {Number} [cfg.port] 輸入中樞埠(1至65535之整數; 未給則用預設)
 * @param {String} [cfg.eventRoot] 輸入事件根目錄(非空字串; 未給則用預設)
 * @param {Boolean} [cfg.attended=false] 輸入是否加--attended(於未設CLAUDE_CODE_SESSION_ATTENDED之宿主強制視為互動)
 * @param {Boolean} [cfg.handover=false] 輸入是否加--handover(每次回合結束起之hook皆請現有接收端交接, 含本session自己之eventStream)
 * @param {String} [cfg.owner] 輸入專案根(非空字串, 寫入命令前轉為絕對路徑; 未給則hook以CLAUDE_PROJECT_DIR或cwd判定)
 * @param {String} [cfg.nodePath] 輸入node絕對路徑(預設為目前之node)
 * @param {String} [cfg.scriptPath] 輸入eventWait.mjs絕對路徑(預設為本套件根目錄之eventWait.mjs)
 * @returns {Object} 回傳{ settings, command, timeoutMin }, settings為可貼入settings.json之物件; 命令以雙引號包住路徑, 故nodePath、scriptPath、eventRoot、owner不得含雙引號、反引號、$、%與控制字元(拋EVENT_INVALID)
 */
function getEventHookConfig(cfg) {
    let { target, timeoutSec = 3600, remindMin = 30, port, eventRoot, attended = false, handover = false, owner, nodePath = process.execPath, scriptPath = fileURLToPath(new URL('../eventWait.mjs', import.meta.url)) } = cfg
    chkTarget(target)
    if (!Number.isInteger(timeoutSec) || timeoutSec < 120 || timeoutSec > 86400) {
        throw new EventError('EVENT_INVALID', 'timeoutSec須為120至86400之整數')
    }
    if (typeof remindMin !== 'number' || !Number.isFinite(remindMin) || remindMin < 0 || remindMin > 525600) {
        throw new EventError('EVENT_INVALID', 'remindMin須為0至525600之數字')
    }
    if (port !== undefined && !(Number.isInteger(port) && port >= 1 && port <= 65535)) {
        throw new EventError('EVENT_INVALID', 'port須為1至65535之整數')
    }
    if (eventRoot !== undefined && !isPathStr(eventRoot)) {
        throw new EventError('EVENT_INVALID', 'eventRoot須為非空字串')
    }
    for (let [k, v] of [['nodePath', nodePath], ['scriptPath', scriptPath], ['eventRoot', eventRoot], ['owner', owner]]) {
        if (v !== undefined && (!isPathStr(v) || /["`$%\p{Cc}]/u.test(v))) {
            throw new EventError('EVENT_INVALID', `${k}須為非空路徑, 且不得含雙引號、反引號、$、%與控制字元(hook命令以雙引號包住路徑)`)
        }
    }
    let timeoutMin = Math.max(1, Math.floor(timeoutSec / 60) - 1)
    let parts = [`"${toFwd(nodePath)}"`, `"${toFwd(scriptPath)}"`, '--target', target, '--hook', '--timeout-min', String(timeoutMin), '--remind-min', String(remindMin)]
    if (port !== undefined) {
        parts.push('--port', String(port))
    }
    if (eventRoot !== undefined) {
        parts.push('--event-root', `"${toFwd(eventRoot)}"`)
    }
    if (attended === true) {
        parts.push('--attended')
    }
    if (handover === true) {
        parts.push('--handover')
    }
    if (owner !== undefined) {
        parts.push('--owner', `"${toFwd(path.resolve(owner))}"`)
    }
    let command = parts.join(' ')
    let settings = { hooks: { Stop: [{ hooks: [{ type: 'command', command, timeout: timeoutSec, asyncRewake: true }] }] } }
    return { settings, command, timeoutMin }
}


export { ATTENDED_ENV, isAttended, formatHookSummary, runHook, getEventHookConfig }
