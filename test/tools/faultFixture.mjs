import fs from 'fs'
import { spawn } from 'child_process'


//讀寫失敗類測試共用: 暫換物件之方法、造系統錯誤、以另一行程不共用地開著檔案(Windows上他行程之讀、改名、刪除皆失敗)

let realSetTimeout = setTimeout


//sysErr, 造帶系統錯誤碼之錯誤; 訊息含哨兵路徑, 供驗證對外訊息不帶路徑
let sysErr = (code) => Object.assign(new Error(`${code}: SENTINEL-PATH`), { code })


//createStubs, 暫換物件之方法, restore還原全部(後換者先還原)
function createStubs() {
    let restores = []
    let stub = (obj, key, fn) => {
        let orig = obj[key]
        obj[key] = fn
        restores.push(() => {
            obj[key] = orig
        })
        return orig
    }
    let restore = () => {
        while (restores.length > 0) {
            restores.pop()()
        }
    }
    return { stub, restore }
}


/**
 * 以另一行程不共用地開著檔案, resolve後即已開著
 *
 * @param {String} fp 輸入既有檔案路徑
 * @param {Number} [maxMs=20000] 輸入最長持有毫秒數, 逾時該行程自行結束(受測函數同步空轉而無從釋放時之上限)
 * @returns {Promise} 回傳Promise, resolve為release函數() => Promise(結束該行程並等到檔案已可讀)
 */
function holdFile(fp, maxMs = 20000) {
    //0x10000000為UV_FS_O_EXLOCK(Windows: 不與他人共用); Node一般之openSync帶共用旗標, 模擬不出占用
    let code = `require('fs').openSync(process.argv[1], require('fs').constants.O_RDONLY | 0x10000000); console.log('HELD'); setTimeout(() => process.exit(), ${maxMs})`
    let child = spawn(process.execPath, ['-e', code, fp], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] })
    let closed = new Promise((resolve) => child.on('close', resolve))
    let release = async () => {
        child.kill()
        await closed
        for (let i = 0; i < 100; i++) {
            try {
                fs.closeSync(fs.openSync(fp, 'r'))
                return
            }
            catch (err) {
                await new Promise((resolve) => realSetTimeout(resolve, 20))
            }
        }
        throw new Error('the held file is still not readable')
    }
    return new Promise((resolve, reject) => {
        child.stdout.once('data', () => resolve(release))
        closed.then(() => reject(new Error('the holder ended before holding the file')))
    })
}


export { sysErr, createStubs, holdFile }
