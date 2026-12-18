import { realHome, testHome } from './tools/testHome.mjs'
import fs from 'fs'
import os from 'os'
import path from 'path'
import assert from 'assert'
import { fileURLToPath } from 'url'
import { getEventPaths } from '../src/eventCommon.mjs'
import { getClaudePaths } from '../src/claudePaths.mjs'


let testDir = path.dirname(fileURLToPath(import.meta.url))

//under, p是否在dir之內(不分大小寫, Windows路徑)
let under = (p, dir) => path.resolve(p).toLowerCase().startsWith(`${path.resolve(dir).toLowerCase()}${path.sep}`)

//firstImportSource, 取原始碼之第一個import敘述所載入之模組路徑; 無import者回''
let firstImportSource = (src) => {
    let m = /^import\s+(?:[^'"]*?\sfrom\s+)?'([^']+)'/m.exec(src) //from之前不得含引號, 免跨越到下一個import
    return m ? m[1] : ''
}


describe('測試行程之家目錄防護', () => {
    it('測試行程內os.homedir()不是使用者之真實家目錄, 而是test/_tmp內之假家目錄; CLAUDE_CONFIG_DIR未設', () => {
        assert.notStrictEqual(path.resolve(os.homedir()).toLowerCase(), path.resolve(realHome).toLowerCase())
        assert.strictEqual(path.resolve(os.homedir()), path.resolve(testHome))
        assert.ok(under(os.homedir(), path.join(testDir, '_tmp')), os.homedir())
        assert.strictEqual(process.env.CLAUDE_CONFIG_DIR, undefined)
    })

    it('未給eventRoot、slotsRoot、configDir者之預設路徑皆落在假家目錄', () => {
        let ev = getEventPaths()
        let cl = getClaudePaths()
        for (let p of [ev.root, cl.configDir, cl.globalConfigPath, cl.slotsRoot]) {
            assert.ok(under(p, testHome), p)
        }
    })

    it('每個test/*.test.mjs之第一個import皆為./tools/testHome.mjs', () => {
        //自我檢查: 判定式對「先載入受測模組」之寫法須認出
        assert.strictEqual(firstImportSource(`import fs from 'fs'\nimport './tools/testHome.mjs'\n`), 'fs')
        assert.strictEqual(firstImportSource(`import './tools/testHome.mjs'\nimport fs from 'fs'\n`), './tools/testHome.mjs')
        let files = fs.readdirSync(testDir).filter((f) => f.endsWith('.test.mjs'))
        assert.ok(files.length >= 15, `測試檔數${files.length}`)
        let bad = files.filter((f) => firstImportSource(fs.readFileSync(path.join(testDir, f), 'utf8')) !== './tools/testHome.mjs')
        assert.deepStrictEqual(bad, [])
    })
})
