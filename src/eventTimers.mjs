import fs from 'fs'
import path from 'path'
import isPlainObj from 'wsemi/src/isPlainObj.mjs'
import { EventError, isDateMs, isEventShape, readJsonRetry, writeFileAtomic } from './eventCommon.mjs'


//中樞之排程檔(<事件根>/timers.json = { <事件id>: { dueAt, event } })之單一擁有者: 載入、存檔與毀損時之保留
//排程只存於此檔, 故讀不到或毀損皆不得當成沒有排程而覆寫: 讀不到者不啟動; 毀損者改名保留後以空排程啟動; 個別條目不合格者略過該筆, 下一次存檔前先複製保留原檔


//isTimerEntry, 排程條目是否合格: 到期時間為Date可表示者, 事件合格, 且鍵即該事件之id
let isTimerEntry = (id, o) => isPlainObj(o) && isDateMs(o.dueAt) && isEventShape(o.event) && o.event.id === id


//genKeptPath, 保留檔之路徑: <排程檔>.<corrupt|invalid>-<UTC時刻>, 已有同名者另加序號(改名會蓋掉既有檔, 故先查)
function genKeptPath(paths, why, ms) {
    let base = `${paths.timersFile}.${why}-${new Date(ms).toISOString().replace(/\D/g, '')}`
    let fp = base
    for (let i = 2; fs.existsSync(fp); i++) {
        fp = `${base}-${i}`
    }
    return fp
}


/**
 * 列出事件根目錄內已保留之毀損排程檔
 *
 * @param {Object} paths 輸入getEventPaths之結果
 * @returns {Array} 回傳檔名陣列(依名稱排序), 無者或查詢不了者為空陣列(僅供提示)
 */
function listKeptTimers(paths) {
    try {
        return fs.readdirSync(paths.root).filter((name) => /^timers\.json\.(?:corrupt|invalid)-/.test(name)).sort()
    }
    catch (err) {
        return []
    }
}


/**
 * 載入排程檔; 呼叫端須已為該事件根目錄之唯一中樞(已持有資料庫與埠)
 *
 * 記錄之固定詞彙: 'timers-corrupt-kept: <檔名>'(整檔毀損, 已改名保留)、'timers-invalid: <筆數>'(略過之不合格條目)、'timers-invalid-kept: <檔名>'(存檔前已複製保留)
 *
 * @param {Object} paths 輸入getEventPaths之結果
 * @param {Object} o 輸入{ log, now }, 為記錄函數(line) => void與取現在毫秒時間之函數
 * @returns {Promise} 回傳Promise, resolve為{ timers, save() }: timers為Map(事件id → { dueAt, event }), save將其存回檔案(失敗即拋錯); 排程檔讀不到(已於3秒內有限重試)、或毀損而無法改名保留時reject為EventError(code為HUB_START)
 */
async function openTimers(paths, { log, now }) {
    let r = await readJsonRetry(paths.timersFile, isPlainObj)
    if (r.state === 'unreadable') {
        throw new EventError('HUB_START', `排程檔讀不到(code ${r.code}), 中樞未啟動(以空排程啟動會覆寫原排程); 排除占用或權限問題後再啟動`)
    }
    if (r.state === 'corrupt') {
        let fp = genKeptPath(paths, 'corrupt', now())
        try {
            fs.renameSync(paths.timersFile, fp)
        }
        catch (err) {
            throw new EventError('HUB_START', `排程檔毀損且無法改名保留(code ${err.code}), 中樞未啟動(以空排程啟動會覆寫原檔)`)
        }
        log(`timers-corrupt-kept: ${path.basename(fp)}`)
    }

    let entries = Object.entries(r.value ?? {})
    let timers = new Map(entries.filter(([id, o]) => isTimerEntry(id, o)).map(([id, o]) => [id, { dueAt: o.dueAt, event: o.event }]))
    let nInvalid = entries.length - timers.size
    if (nInvalid > 0) {
        log(`timers-invalid: ${nInvalid}`)
    }

    let save = () => {
        if (nInvalid > 0) {
            let fp = genKeptPath(paths, 'invalid', now())
            fs.copyFileSync(paths.timersFile, fp, fs.constants.COPYFILE_EXCL)
            nInvalid = 0
            log(`timers-invalid-kept: ${path.basename(fp)}`)
        }
        writeFileAtomic(paths.timersFile, JSON.stringify(Object.fromEntries(timers)))
    }
    return { timers, save }
}


export { openTimers, listKeptTimers }
