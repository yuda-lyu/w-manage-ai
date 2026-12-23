import fs from 'fs'
import path from 'path'
import maskDiagCtrl from 'wsemi/src/maskDiagCtrl.mjs'
import { MIN_ACCOUNTS } from './claudeMulti.mjs'


//命令列共用: 離開碼、時間格式(UTC+8)、log檔(逾1MB輪替)、參數解析、帳號不足之說明
let EXIT = { ok: 0, fail: 1, usage: 2, exhausted: 3, single: 4 }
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


//makeEmit, 產生逐行輸出函數: 印出(加UTC+8時戳)並於有log檔時追加寫入同一行
function makeEmit({ out, logPath, now }) {
    let warned = false
    return (line) => {
        let text = `${fmtTime((now ?? Date.now)())} ${line}`
        out(text)
        if (logPath) {
            let e = appendLog(logPath, text)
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


//toNum, 十進位非負數字串(整數或小數)轉數字, 其餘(十六進位、科學記號、空白、正負號)回傳NaN, 避免Number()對怪異字串靜默得出值
function toNum(s) {
    return typeof s === 'string' && /^\d+(?:\.\d+)?$/.test(s) ? Number(s) : NaN
}


//toInt, 十進位非負整數字串轉數字, 其餘回傳NaN
function toInt(s) {
    return typeof s === 'string' && /^\d+$/.test(s) ? Number(s) : NaN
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


export { EXIT, LOG_MAX_BYTES, fmtTime, appendLog, makeEmit, parseFlags, maskCtl, toNum, toInt, singleHelp }
