import fs from 'fs'
import path from 'path'
import maskDiagCtrl from 'wsemi/src/maskDiagCtrl.mjs'
import { MIN_ACCOUNTS } from './claudeMulti.mjs'


//命令列共用: 離開碼、時間格式(UTC+8)、log檔(逾1MB輪替)、參數解析、帳號不足之說明
let EXIT = { ok: 0, fail: 1, usage: 2, exhausted: 3, single: 4, relogin: 5 }
let LOG_MAX_BYTES = 1048576


//fmtTime, 毫秒時間戳轉UTC+8之'YYYY-MM-DD HH:mm:ss'; 無法解析者回傳'?'
function fmtTime(v) {
    let t = typeof v === 'number' ? v : Date.parse(v)
    if (!Number.isFinite(t)) {
        return '?'
    }
    return new Date(t + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ')
}


//appendLog, 追加一行至log檔; 追加前檔案已逾maxBytes者改名為<檔>.1(只留一份舊檔)再續寫; 失敗時回傳錯誤代碼字串(不拋錯, 不影響主流程)
function appendLog(fp, text, maxBytes = LOG_MAX_BYTES) {
    try {
        fs.mkdirSync(path.dirname(fp), { recursive: true })
        let size = 0
        try {
            size = fs.statSync(fp).size
        }
        catch (err) {
            //檔案不存在或無法查詢時size維持初值0, 不輪替
        }
        if (size > maxBytes) {
            try {
                fs.rmSync(`${fp}.1`, { force: true })
                fs.renameSync(fp, `${fp}.1`)
            }
            catch (err) {
                //輪替失敗仍續寫, 不遺失輸出
            }
        }
        fs.appendFileSync(fp, `${text}\n`)
        return ''
    }
    catch (err) {
        return String(err.code || 'unknown')
    }
}


//makeEmit, 產生逐行輸出函數: 印出(加UTC+8時戳)並於有log檔時追加寫入同一行; log檔之位置於呼叫本函數時即定
function makeEmit({ out, logPath, now }) {
    let warned = false
    let fp = logPath ? path.resolve(logPath) : ''
    return (line) => {
        let text = `${fmtTime((now ?? Date.now)())} ${line}`
        out(text)
        if (fp !== '') {
            let e = appendLog(fp, text)
            if (e !== '' && !warned) {
                warned = true
                out(`注意: 無法寫入log檔(${e})`)
            }
        }
    }
}


//parseFlags, 依規格解析命令列: values為帶值之參數, flags為不帶值之參數; 不認得、缺值、重複者拋錯
function parseFlags(args, { values = [], flags = [] }) {
    let o = {}
    for (let i = 0; i < args.length; i++) {
        let k = args[i]
        if (flags.includes(k)) {
            if (k in o) {
                throw new Error(`參數重複: ${k}`)
            }
            o[k] = true
        }
        else if (values.includes(k)) {
            let v = args[i + 1]
            if (v === undefined || v.startsWith('--')) {
                throw new Error(`參數缺值: ${k}`)
            }
            if (k in o) {
                throw new Error(`參數重複: ${k}`)
            }
            o[k] = v
            i++
        }
        else {
            throw new Error(`不認得的參數: ${k}`)
        }
    }
    return o
}


//maskCtl, 單行顯示用: 連續之控制字元(換行、定位等)換成一個空白, 其餘不可見之格式字元(雙向控制、零寬、行段分隔)各換成?
function maskCtl(v) {
    return maskDiagCtrl(String(v).replace(/\p{Cc}+/gu, ' '))
}


//BAD_NAME_REMEDY, 槽位夾之名稱不合現行規則(claudeStore之BAD_NAME)者之處置(claudeList與claudeKeep共用); 其內容不動, 清單照列
let BAD_NAME_REMEDY = '其名稱不可作帳號名稱(含控制或格式字元、以點結尾, 或為 Windows 保留名), 不可切換亦不維持, 內容未動; 該帳號之 email 合規則者, 請使用者執行 node claudeLogin.mjs 重新登入另建槽位, 確認後再刪除此資料夾'


//toNum, 十進位非負數字串(整數或小數)轉數字, 其餘(十六進位、科學記號、空白、正負號, 位數多到成為Infinity者)回傳NaN, 避免Number()對怪異字串靜默得出值
function toNum(s) {
    let n = typeof s === 'string' && /^\d+(?:\.\d+)?$/.test(s) ? Number(s) : NaN
    return Number.isFinite(n) ? n : NaN
}


//toDecimal, 非負數轉十進位小數字串, 供寫入命令列之參數(命令列以toNum讀, 不收科學記號): 小於1e-6者String()得科學記號, 改寫為小數; 不低於1e21者亦得科學記號, 各參數之上限遠低於此, 不處理
function toDecimal(v) {
    let s = String(Number(v))
    let m = /^(\d)(?:\.(\d+))?e-(\d+)$/.exec(s)
    return m === null ? s : `0.${'0'.repeat(Number(m[3]) - 1)}${m[1]}${m[2] ?? ''}`
}


//toInt, 十進位非負整數字串轉數字, 其餘回傳NaN
function toInt(s) {
    return typeof s === 'string' && /^\d+$/.test(s) ? Number(s) : NaN
}


//watcherLines, 監看者登錄(見claudeWatch)之顯示(逐行); 維持登入之監看者沒有門檻, 不列
function watcherLines(w) {
    return [
        `pid: ${w.pid}`,
        `模式: ${w.mode}`,
        `起始: ${fmtTime(w.startedAt)}`,
        `心跳: ${fmtTime(w.heartbeatAt)}`,
        `間隔: ${w.intervalMs / 60000}分鐘${w.threshold === null ? '' : `, 門檻: ${w.threshold}%`}`,
        `log: ${w.log === '' ? '(無)' : w.log}`,
    ]
}


//stopWaitText, 已請監看者停止而開始等候時之說明
let stopWaitText = (timeoutMs) => `監看者若正在換新, 處理完才停止, 最多約 ${Math.ceil(timeoutMs / 1000)} 秒`


//signedOutText, 使用中之登入已被清空之帳號之處置(claudeList與claudeKeep共用); 其槽位之現況: state同keepClaude之slot.state, 因名稱不合規則而不可用者(claudeStore之BAD_NAME)由呼叫端給'bad-name', switchable為可切換過去, reason為讀不到之檔名或本次換新未成之原因, stale為標記可能過期(換新未成者與之並列)
function signedOutText(email, { state, switchable, reason = '', stale = false }) {
    let slot = {
        'usable': switchable ? [] : ['其槽位之登入仍可用, 而正由另一行程借用, 該行程結束後才可切換過去'],
        'stale': ['其槽位可能過期, 到期後自動試換'],
        'unreadable': [`其槽位讀不到 ${reason}`],
        'bad-name': ['其槽位之名稱不可作帳號名稱'],
        'relogin': ['其槽位亦須重新登入'],
        'failed': [...(stale ? ['其槽位可能過期, 到期後自動試換'] : []), `其槽位換新未成(${reason}), 下次再試`],
    }[state]
    return [`使用中之登入已失效: 請使用者於 Claude Code 執行 /login${switchable ? `, 或執行 node claudeSwitch.mjs ${email} 切換過去(槽位之登入仍可用)` : ''}`, ...slot].join('; ')
}


//fmtMinute, 時刻轉'YYYY-MM-DD HH:mm(UTC+8)'
let fmtMinute = (v) => `${fmtTime(v).slice(0, 16)}(UTC+8)`


//creditText, 一個帳號每月贈送之API額度(listClaudeCredits之元素)之顯示(claudeList與claudeCredit共用)
function creditText(c) {
    let notes = ['推算', ...(c.empty ? ['官方已回餘額不足'] : []), ...(c.unknown > 0 ? [`另有${c.unknown}筆花費查不到金額`] : [])]
    return `剩 ${c.remaining.toFixed(2)} / ${c.amount} 美元(${notes.join(', ')})  重置: ${fmtMinute(c.resetAt)}`
}


//onStopSignals, 接收停止訊號(SIGINT、SIGTERM): 第一次執行first(印說明並要求停止), 其後重複者只接住, 不結束行程(進行中之換新被中斷, 可能遺失剛核發之權杖); 回傳移除監聽之函數, 於工作結束後呼叫
function onStopSignals(first) {
    let sigs = ['SIGINT', 'SIGTERM']
    let got = false
    let onSignal = () => {
        if (!got) {
            got = true
            first()
        }
    }
    for (let sig of sigs) {
        process.on(sig, onSignal)
    }
    return () => {
        for (let sig of sigs) {
            process.off(sig, onSignal)
        }
    }
}


//stopWatchText, 停止監看者之結果(stopWatchClaude之回傳)之顯示
function stopWatchText(r) {
    let pid = r.watcher === null ? '' : r.watcher.pid
    return {
        'none': '無存活之監看者, 不需停止',
        'stopped': `監看者(pid ${pid})已停止並移除登錄`,
        'gone': `監看者(pid ${pid})之行程已不存在`,
        'timeout': `停止請求逾時, 監看者(pid ${pid})尚未結束(請求已撤回)`,
    }[r.state]
}


//singleHelp, 本機帳號不足以輪換或切換時之說明(逐行); n為可用帳號數(判定所用, 見claudeMulti之countUsable), slots為槽位數, 兩者不同時另寫明其餘槽位不可用之原因
function singleHelp(n, slots = n) {
    let head = slots === n
        ? [`本機目前只有 ${n} 個帳號, 自動輪換與切換至少需要 ${MIN_ACCOUNTS} 個帳號`]
        : [
            `本機目前有 ${slots} 個槽位, 其中 ${n} 個可用, 自動輪換與切換至少需要 ${MIN_ACCOUNTS} 個可用帳號`,
            '其餘槽位不可用: 憑證不完整、登入已過期或標記[可能過期], 以 node claudeLogin.mjs <email> 重新登入後即可用',
        ]
    return [
        ...head,
        '請先備妥第二個帳號:',
        '  1. 收錄目前使用中之帳號: node claudeCapture.mjs',
        '  2. 登入其他帳號: node claudeLogin.mjs <email>(會開啟瀏覽器, 須由使用者在終端機操作完成登入)',
        `備妥後以 node claudeList.mjs 確認已有至少${MIN_ACCOUNTS}個帳號`,
    ]
}


export { EXIT, LOG_MAX_BYTES, fmtTime, appendLog, makeEmit, parseFlags, maskCtl, BAD_NAME_REMEDY, toNum, toDecimal, toInt, watcherLines, stopWaitText, stopWatchText, signedOutText, fmtMinute, creditText, onStopSignals, singleHelp }
