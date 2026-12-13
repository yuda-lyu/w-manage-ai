import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { getClaudePaths } from './claudePaths.mjs'
import { TASK_NAME, buildWatchTaskXml, encodeTaskXml, getUserSid, queryTask } from './claudeAutostart.mjs'
import { EXIT, parseFlags, toNum, toInt } from './cliCommon.mjs'


let usage = '用法: node claudeAutostart.mjs --xml <檔> [--threshold 99.5] [--interval 1] | --status | --remove'


/**
 * 解析claudeAutostart.mjs之命令列參數(須恰給--xml、--status、--remove其中之一; --threshold與--interval只能搭配--xml)
 *
 * @param {Array} args 輸入參數陣列
 * @returns {Object} 回傳{ mode, xml, threshold, interval }, mode為'xml'、'status'或'remove', interval單位為分鐘
 */
function parseAutostartArgs(args) {
    let o = parseFlags(args, { values: ['--xml', '--threshold', '--interval'], flags: ['--status', '--remove'] })
    let modes = ['--xml', '--status', '--remove'].filter((k) => k in o)
    if (modes.length !== 1) {
        throw new Error('須恰給 --xml、--status、--remove 其中之一')
    }
    if (modes[0] !== '--xml' && ('--threshold' in o || '--interval' in o)) {
        throw new Error('--threshold 與 --interval 只能搭配 --xml')
    }
    let threshold = o['--threshold'] === undefined ? 99.5 : toNum(o['--threshold'])
    if (!(threshold > 0 && threshold <= 100)) {
        throw new Error('--threshold 須為大於0且不超過100之數字')
    }
    let interval = o['--interval'] === undefined ? 1 : toInt(o['--interval'])
    if (!(Number.isInteger(interval) && interval >= 1 && interval <= 1440)) {
        throw new Error('--interval 須為1至1440之整數分鐘數')
    }
    return { mode: modes[0].slice(2), xml: o['--xml'] ?? '', threshold, interval }
}


/**
 * 執行claudeAutostart.mjs(可注入, 供測試); 回傳離開碼. 只在Windows有效; 本命令只產XML、印指令與唯讀查詢, 不自行註冊、不自行刪除工作排程
 *
 * @param {Array} args 輸入命令列參數
 * @param {Object} [env={}] 輸入執行環境: opt為轉傳getClaudePaths之設定, platform為平台名(預設process.platform), nodePath為node路徑(預設process.execPath), scriptPath為claudeRotate.mjs路徑, funSid為取SID之函數, funQuery為schtasks查詢函數, out與err為輸出函數
 * @returns {Promise} 回傳Promise, resolve為離開碼: 0=完成; 1=平台不支援或執行失敗(如取不到SID); 2=參數錯誤
 */
async function runAutostartCli(args, env = {}) {
    let out = env.out ?? ((s) => console.log(s))
    let err = env.err ?? ((s) => console.error(s))
    let cfg = null
    try {
        cfg = parseAutostartArgs(args)
    }
    catch (e) {
        err(`${e.message}\n${usage}`)
        return EXIT.usage
    }
    let platform = env.platform ?? process.platform
    if (platform !== 'win32') {
        out(`開機自動監看使用Windows工作排程器, 本平台(${platform})不支援`)
        return EXIT.fail
    }

    if (cfg.mode === 'remove') {
        out(`本命令不自行刪除工作排程; 要刪除請在「以系統管理員身分執行」之終端機執行(刪除可能須管理員):\n  schtasks /delete /tn "${TASK_NAME}" /f`)
        return EXIT.ok
    }

    if (cfg.mode === 'status') {
        try {
            let q = await queryTask(env.funQuery)
            if (!q.registered) {
                out(`未註冊: 工作排程「${TASK_NAME}」${q.detail ? `(schtasks回報: ${q.detail})` : ''}`)
                out('要註冊請先 node claudeAutostart.mjs --xml <檔> 產製XML並依指示註冊')
                return EXIT.ok
            }
            out(`已註冊: 工作排程「${TASK_NAME}」\n  狀態: ${q.info.status}\n  下次執行: ${q.info.nextRun}\n  上次執行: ${q.info.lastRun}\n  上次結果: ${q.info.lastResult}(${q.info.lastResultHex})`)
            return EXIT.ok
        }
        catch (e) {
            err(`查詢失敗: ${e.message}`)
            return EXIT.fail
        }
    }

    try {
        let sid = await getUserSid(env.funSid)
        let p = getClaudePaths(env.opt ?? {})
        let scriptPath = env.scriptPath ?? fileURLToPath(new URL('../claudeRotate.mjs', import.meta.url))
        let logPath = path.join(p.slotsRoot, '_watch.log')
        let xml = buildWatchTaskXml({ nodePath: env.nodePath ?? process.execPath, scriptPath, sid, threshold: cfg.threshold, intervalMin: cfg.interval, logPath })
        let fp = path.resolve(cfg.xml)
        fs.mkdirSync(path.dirname(fp), { recursive: true })
        fs.writeFileSync(fp, encodeTaskXml(xml))
        out(`已寫出工作排程XML: ${fp}`)
        out(`本命令不自行註冊. 請在「以系統管理員身分執行」之終端機執行(LogonType為S4U, 註冊須管理員):\n  schtasks /create /tn "${TASK_NAME}" /xml "${fp}"\n已註冊而要覆寫者加 /f`)
        out('註冊後以 node claudeAutostart.mjs --status 檢查; 之後開機自動監看, 並每10分鐘以心跳確認(已有監看者時新起者立即離開)')
        return EXIT.ok
    }
    catch (e) {
        err(`產製失敗: ${e.message}`)
        return EXIT.fail
    }
}


export { parseAutostartArgs, runAutostartCli }
