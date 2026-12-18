import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'


//測試行程之家目錄防護: 各test/*.test.mjs以第一個import載入本檔, 於任何受測模組載入前把家目錄指向本行程專用之空夾
//(test/_tmp/home-*)。漏給eventRoot、slotsRoot、configDir之行程內呼叫只會落在假家目錄(無中樞權杖、無帳號資料),
//碰不到使用者之真實事件根、~/.claude與槽位; mocha --parallel之各worker行程各自載入並各得一夾
//本檔只可依賴Node內建模組(受測模組須在本檔之後載入)

//realHome, 取自作業系統之帳號資料, 不受USERPROFILE與HOME影響
let realHome = os.userInfo().homedir

let baseDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '_tmp')
fs.mkdirSync(baseDir, { recursive: true })
let testHome = fs.mkdtempSync(path.join(baseDir, 'home-'))

process.env.USERPROFILE = testHome //Windows上os.homedir()之依據
process.env.HOME = testHome //POSIX上os.homedir()之依據
delete process.env.CLAUDE_CONFIG_DIR //有值時claudePaths不經家目錄而直接採用, 須一併移除

process.on('exit', () => {
    try {
        fs.rmSync(testHome, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
    }
    catch (err) {
        //清不掉只留下空暫存夾, 不影響測試結果
    }
})


export { realHome, testHome }
