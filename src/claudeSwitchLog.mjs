import path from 'path'
import isestr from 'wsemi/src/isestr.mjs'
import execCli from 'wsemi/src/execCli.mjs'
import getDiagBriefErr from 'wsemi/src/getDiagBriefErr.mjs'
import fsIsFile from 'wsemi/src/fsIsFile.mjs'
import chkPath from 'wsemi/src/chkPath.mjs'
import pmTimeout from 'wsemi/src/pmTimeout.mjs'
import strTruncate from 'wsemi/src/strTruncate.mjs'
import { resolveClaudeExe, toExePath } from './claudePaths.mjs'
import { isMailShape } from './claudeStore.mjs'
import { appendLog, fmtTime, maskCtl } from './cliCommon.mjs'


//切換步驟日誌(R11)與切換後之提示(R12)之單一擁有者; 切換步驟之寫入點只在switchClaude, 另外部切換之偵測結果以appendSwitchNote寫同一日誌


//DIALOG_ENV, 此環境變數為'1'者Claude Code不詢問帳號切換
let DIALOG_ENV = 'CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG'


//getSessionHint, 切換成功後之提示(2026-12-18實測: 該變數生效者已開啟之session於新帳號接續), 附本行程所見之變數值; claudeSwitch.mjs、claudeRotate.mjs之輸出與切換日誌共用
function getSessionHint(env = process.env) {
    let v = env === null || typeof env !== 'object' ? undefined : env[DIALOG_ENV]
    let seen = '(未設)'
    if (v !== undefined && v !== null) {
        let t = maskCtl(v)
        seen = t === '' ? '(空字串)' : strTruncate(t, 32, { byCodePoint: true })
    }
    return `提示: 環境變數${DIALOG_ENV}=1生效者, 已開啟之Claude Code session於新帳號接續; 未生效者, 命令列互動session停在帳號選單(Exit／Change login／Copy／Continue and don't ask again), claude -p以--resume/--continue續接他帳號開始之session須加--allow-account-switch. 本行程所見 ${DIALOG_ENV}=${seen}`
}


//SWITCH_LOG_NAME, 預設之日誌檔名(在槽位根目錄, 與_watch.log同夾)
let SWITCH_LOG_NAME = '_switch.log'


//VERSION_TIMEOUT_MS, 取Claude Code版本之上限
let VERSION_TIMEOUT_MS = 5000


//VERSION_EXIT_GRACE_MS, --version之行程已結束而其衍生行程仍握著輸出管道時, 再等此毫秒即以已收到之輸出定案並銷毀管道; 不銷毀則命令列須等衍生行程結束才能退出
let VERSION_EXIT_GRACE_MS = 500


//TRIGGERS, 觸發來源(opt.trigger)與其日誌寫法
let TRIGGERS = { 'manual': '手動', 'rotate-once': '輪換(單次)', 'rotate-watch': '輪換(監看)', 'library': '程式庫呼叫' }


//isSwitchLogOpt, opt.switchLog之合格值: 路徑字串(非空、不含NUL)或false
let isSwitchLogOpt = (v) => v === false || chkPath(v, 'switchLog') === ''


//safeEmail, 可寫入日誌與訊息之帳號字樣: 合email之形狀者取小寫(含不可作帳號名稱者, 否則看不出是哪個帳號; 不可見之字元遮蔽); 空值為'(無)'; 其餘為'?', 不讓槽位或全域設定內之任意字串進日誌
function safeEmail(v) {
    if (isMailShape(v)) {
        return maskCtl(v.trim().toLowerCase())
    }
    return v ? '?' : '(無)'
}


//errBrief, 錯誤摘要: 只取錯誤類別與代碼, 不取訊息(JSON.parse等之訊息可帶原文); 鎖之錯誤訊息只含鎖資料夾名, 另附之
function errBrief(err) {
    let brief = getDiagBriefErr(err, { format: 'text' })
    let msg = err !== null && typeof err === 'object' && isestr(err.message) ? err.message : ''
    let lock = /^(?:lock busy: |lock lost: |can not (?:create|stat|remove stale) lock )[^\r\n]*$/.test(msg) ? ` ${msg}` : ''
    return `${brief}${lock}`
}


//errReason, 供結果之reason顯示之錯誤說明; 系統錯誤只留類別與代碼(其訊息含路徑)
function errReason(err) {
    //isobj不收Error實例(其標籤為[object Error]), 故以typeof判定
    let isErrObj = err !== null && typeof err === 'object'
    if (isErrObj && isestr(err.syscall)) {
        return `system error ${getDiagBriefErr(err, { format: 'text' })}`
    }
    return isErrObj && isestr(err.message) ? err.message : 'unknown error'
}


/**
 * 取得本機Claude Code之版本(不連網); 取不到回傳''
 *
 * 執行檔依resolveClaudeExe(opt.claudeExe), 其路徑含VS Code外掛資料夾名anthropic.claude-code-x.y.z者, 執行檔存在時直接取該版本(不起行程)、不存在回傳'', 否則執行<exe> --version, 上限timeoutMs.
 *
 * @param {String} [claudeExe] 輸入claude執行檔路徑, 未給(undefined、null)時由resolveClaudeExe決定; 給了而無效回傳''(不改用預設執行檔)
 * @param {Object} [opt={}] 輸入設定物件
 * @param {Number} [opt.timeoutMs=5000] 輸入上限毫秒
 * @returns {Promise} 回傳Promise, resolve為版本字串(如'2.1.347')或'', 不reject
 */
async function getClaudeVersion(claudeExe, { timeoutMs = VERSION_TIMEOUT_MS } = {}) {
    try {
        //undefined、null由resolveClaudeExe視為未給; 給了而無效由它拋錯, 此處記為取不到
        let exe = resolveClaudeExe({ claudeExe })
        //資料夾名之版本只在執行檔存在時採用(給了不存在之路徑記為取不到, 不由路徑名記出假版本)
        let m = /anthropic\.claude-code-(\d+\.\d+\.\d+)/.exec(exe)
        if (m) {
            return fsIsFile(exe, { followLink: true }) ? m[1] : ''
        }
        let r = await pmTimeout(execCli(exe, ['--version'], { timeoutMs, exitGraceMs: VERSION_EXIT_GRACE_MS }), timeoutMs) //逾時者拋錯, 記為取不到
        let v = r && r.ok ? /\d+\.\d+\.\d+/.exec(r.stdout) : null
        return v ? v[0] : ''
    }
    catch (err) {
        return ''
    }
}


//readSwitchLogOpt, 讀日誌相關之opt(rd為呼叫端之getOptReader, 每鍵只讀一次); 回傳之鍵可原樣轉傳switchClaude. 兩個路徑皆轉為絕對路徑, 呼叫端須於任何等待之前呼叫: 其後切換工作目錄者, 所寫之日誌與所執行者不變
function readSwitchLogOpt(rd) {
    let switchLog = rd('switchLog', undefined, isSwitchLogOpt, 'a path string or false')
    let trigger = rd.enum('trigger', 'library', Object.keys(TRIGGERS), 'a trigger name')
    //claudeExe只供取版本, 原樣保留(無效值由getClaudeVersion記為取不到, 不改用預設執行檔)
    let claudeExe = toExePath(rd.read('claudeExe'))
    return { switchLog: isestr(switchLog) ? path.resolve(switchLog) : switchLog, trigger, claudeExe }
}


//appendSwitchNote, 在切換日誌寫一行(switchLog為false者不寫); 寫不進時忽略
function appendSwitchNote(switchLog, slotsRoot, msg) {
    if (switchLog === false) {
        return
    }
    appendLog(switchLog ?? path.join(slotsRoot, SWITCH_LOG_NAME), `${fmtTime(Date.now())} [pid ${process.pid}] ${msg}`)
}


/**
 * 建立一次切換之日誌, 並寫開始行
 *
 * 關閉時(switchLog為false)各方法皆為空操作, 且不取版本、不預讀使用中帳號.
 *
 * @param {Object} o 輸入{ opt, slotsRoot, to, funFrom }, opt為readSwitchLogOpt之結果, funFrom為取目前使用中帳號email之async函數(拋錯時記'?')
 * @returns {Promise} 回傳Promise, resolve為{ write(msg), failure(step, err, note), errorCode() }, failure之note為失敗後處置之說明(未給者不寫該行), errorCode回傳寫入失敗之代碼(未失敗為'')
 */
async function openSwitchLog({ opt, slotsRoot, to, funFrom }) {
    let { switchLog, trigger, claudeExe } = opt
    let fp = switchLog === false ? '' : (switchLog ?? path.join(slotsRoot, SWITCH_LOG_NAME))
    let code = ''
    let write = (msg) => {
        if (fp === '') {
            return
        }
        let e = appendLog(fp, `${fmtTime(Date.now())} [pid ${process.pid}] ${msg}`)
        code = code || e
    }
    if (fp !== '') {
        let from = '(未辨識)'
        try {
            let a = await funFrom()
            if (a) {
                from = safeEmail(a)
            }
        }
        catch (err) {
            //讀不到使用中帳號時仍要切換與記錄, 其後之步驟行會寫明失敗處
        }
        let ver = await getClaudeVersion(claudeExe)
        write(`切換開始: 來源=${TRIGGERS[trigger]}, ${from} -> ${safeEmail(to)}, Claude Code版本=${ver || '未知'}`)
    }
    return {
        write,
        failure: (step, err, note = '') => {
            write(`${step}: 失敗 ${errBrief(err)}`)
            if (note !== '') {
                write(note)
            }
            write('切換結束: 失敗')
        },
        errorCode: () => code,
    }
}


export { getSessionHint, readSwitchLogOpt, openSwitchLog, appendSwitchNote, getClaudeVersion, safeEmail, errBrief, errReason }
