import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import './localFetch.mjs'


//測試行程之家目錄防護: 各test/*.test.mjs以第一個import載入本檔, 於任何受測模組載入前把家目錄指向本行程專用之空夾
//(test/_tmp/home-*)。漏給eventRoot、slotsRoot、configDir之行程內呼叫只會落在假家目錄(無中樞權杖、無帳號資料),
//碰不到使用者之真實事件根、~/.claude與槽位; mocha --parallel之各worker行程各自載入並各得一夾
//另自PATH移除真實家目錄之下之項目(只比對路徑, 不讀其內容)與其餘含claude執行檔之資料夾: 未給claudeExe之切換會以PATH上之claude取版本, 測試不得執行使用者之claude, 亦不得列出真實家目錄內之資料夾
//全域fetch只許連本機, 所起之子行程亦同(見localFetch.mjs)
//本檔只可依賴Node內建模組與localFetch.mjs(受測模組須在本檔之後載入)

//realHome, 取自作業系統之帳號資料, 不受USERPROFILE與HOME影響
let realHome = os.userInfo().homedir

let baseDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '_tmp')
fs.mkdirSync(baseDir, { recursive: true })
let testHome = fs.mkdtempSync(path.join(baseDir, 'home-'))

process.env.USERPROFILE = testHome //Windows上os.homedir()之依據
process.env.HOME = testHome //POSIX上os.homedir()之依據
process.env.APPDATA = path.join(testHome, 'AppData', 'Roaming')
process.env.LOCALAPPDATA = path.join(testHome, 'AppData', 'Local')
delete process.env.CLAUDE_CONFIG_DIR //有值時claudePaths不經家目錄而直接採用, 須一併移除

//plain, PATH項目之資料夾路徑(Windows之項目可能帶雙引號)
let plain = (d) => path.resolve(d.replace(/"/g, ''))

//inRealHome, PATH項目是否為真實家目錄或在其下(Windows不分大小寫)
let inRealHome = (d) => {
    let fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p)
    let r = path.relative(fold(plain(realHome)), fold(plain(d)))
    return !path.isAbsolute(r) && r.split(path.sep)[0] !== '..'
}

//hasClaude, 資料夾內是否有名為claude之執行檔(不分副檔名)
let hasClaude = (d) => {
    try {
        return fs.readdirSync(plain(d)).some((n) => /^claude(?:\.[a-z0-9]+)?$/i.test(n))
    }
    catch (err) {
        return false
    }
}
process.env.PATH = (process.env.PATH ?? '').split(path.delimiter).filter((d) => d !== '' && !inRealHome(d) && !hasClaude(d)).join(path.delimiter)

let preload = `--import=${new URL('./localFetch.mjs', import.meta.url).href}` //URL已編碼, 不含空白
if (!(process.env.NODE_OPTIONS ?? '').includes(preload)) {
    process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} ${preload}`.trim()
}

process.on('exit', () => {
    try {
        fs.rmSync(testHome, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
    }
    catch (err) {
        //清不掉只留下空暫存夾, 不影響測試結果
    }
})


export { realHome, testHome }
