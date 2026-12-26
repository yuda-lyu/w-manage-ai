import { realHome, testHome } from './tools/testHome.mjs'
import fs from 'fs'
import os from 'os'
import path from 'path'
import http from 'http'
import assert from 'assert'
import { spawnSync } from 'child_process'
import { fileURLToPath, pathToFileURL } from 'url'
import { getEventPaths } from '../src/eventCommon.mjs'
import { getClaudePaths } from '../src/claudePaths.mjs'


let testDir = path.dirname(fileURLToPath(import.meta.url))

//loadTestHome, 於子行程載入testHome.mjs, 其真實家目錄以fakeHome代替(不倚賴本機之家目錄與已安裝之程式); 回傳{ PATH: 載入後之PATH, seen: 期間傳給fs各函數之路徑 }
let loadTestHome = (fakeHome, dirs) => {
    let code = `
        import fs from 'fs'
        import os from 'os'
        os.userInfo = () => ({ homedir: ${JSON.stringify(fakeHome)} })
        let seen = []
        for (let k of Object.keys(fs).filter((k) => /^[a-z]/.test(k) && typeof fs[k] === 'function')) {
            let real = fs[k]
            fs[k] = function(...a) {
                seen.push(String(a[0]))
                return Reflect.apply(real, this, a)
            }
        }
        await import(${JSON.stringify(pathToFileURL(path.join(testDir, 'tools', 'testHome.mjs')).href)})
        console.log(JSON.stringify({ PATH: process.env.PATH, seen }))
    `
    let r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', windowsHide: true, env: { ...process.env, PATH: dirs.join(path.delimiter) } })
    assert.strictEqual(r.status, 0, r.stderr)
    return JSON.parse(r.stdout)
}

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

    it('全域fetch不得外連: 本機以外之主機一律拒絕(字串、URL、Request皆同), 本機者照常送出', async () => {
        for (let v of ['https://api.anthropic.com/api/oauth/profile', new URL('http://example.com/'), new Request('https://127.0.0.1.example.com/')]) {
            await assert.rejects(fetch(v), /^TypeError: blocked in tests: /, String(v))
        }
        let srv = http.createServer((q, s) => s.end('ok')).listen(0, '127.0.0.1')
        await new Promise((resolve) => srv.on('listening', resolve))
        try {
            assert.strictEqual(await (await fetch(`http://127.0.0.1:${srv.address().port}/`)).text(), 'ok')
        }
        finally {
            srv.closeAllConnections()
            srv.close()
        }
    })

    it('測試所起之node子行程亦不得外連', () => {
        let code = `fetch('http://blocked.invalid/').then(() => 'sent', (err) => err.message).then((s) => console.log(s))`
        let r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', windowsHide: true })
        assert.strictEqual(r.stdout.trim(), 'blocked in tests: blocked.invalid', r.stderr)
    })

    it('未給eventRoot、slotsRoot、configDir者之預設路徑皆落在假家目錄', () => {
        let ev = getEventPaths()
        let cl = getClaudePaths()
        for (let p of [ev.root, cl.configDir, cl.globalConfigPath, cl.slotsRoot]) {
            assert.ok(under(p, testHome), p)
        }
    })

    it('APPDATA與LOCALAPPDATA皆在假家目錄內; 載入後之PATH不含有claude執行檔之資料夾, 其餘資料夾照留', () => {
        for (let k of ['APPDATA', 'LOCALAPPDATA']) {
            assert.ok(under(process.env[k], testHome), k)
        }
        //於子行程驗證: PATH先放入有claude之夾, 不倚賴本機是否已安裝
        let dirs = ['claude', 'claude.exe', 'claude.cmd', 'other.exe'].map((n) => {
            let d = path.join(testHome, `bin-${n}`)
            fs.mkdirSync(d, { recursive: true })
            fs.writeFileSync(path.join(d, n), '')
            return d
        })
        assert.strictEqual(loadTestHome(path.join(testHome, 'nobody'), dirs).PATH, dirs[3])
    })

    it('PATH內位於真實家目錄之下之項目(不論有無claude)只以路徑比對移除, 不列出亦不讀取其內容; 名稱相近之他資料夾照留', () => {
        let fakeHome = path.join(testHome, 'real-user')
        let mk = (...a) => {
            let d = path.join(testHome, ...a)
            fs.mkdirSync(d, { recursive: true })
            return d
        }
        let inside = [mk('real-user', '.local', 'bin'), mk('real-user', 'AppData', 'Roaming', 'npm'), mk('real-user')]
        let outside = [mk('real-user-2', 'bin'), mk('..real', 'bin'), testHome]
        fs.writeFileSync(path.join(inside[0], 'claude.exe'), '')
        let dirs = [...inside, ...outside, `${inside[1]}${path.sep}`]
        if (process.platform === 'win32') {
            dirs.push(inside[0].toUpperCase(), `"${inside[1]}"`)
        }
        let r = loadTestHome(fakeHome, dirs)
        assert.strictEqual(r.PATH, outside.join(path.delimiter))
        let touched = r.seen.map((p) => p.replace(/"/g, '')).filter((p) => under(p, fakeHome) || path.resolve(p).toLowerCase() === fakeHome.toLowerCase())
        assert.deepStrictEqual(touched, [])
        //對照: 其餘資料夾確有列出(記錄有效)
        assert.deepStrictEqual(outside.filter((d) => !r.seen.includes(d)), [])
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

    it('測試檔與工具不用系統暫存夾(暫存一律放test/_tmp)', () => {
        let usesTemp = (src) => /\btmpdir\s*\(/.test(src)
        assert.strictEqual(usesTemp(['os.tmpdir', '()'].join('')), true)
        let files = [testDir, path.join(testDir, 'tools')].flatMap((d) => fs.readdirSync(d).filter((f) => f.endsWith('.mjs')).map((f) => path.join(d, f)))
        assert.ok(files.length >= 20, `檔數${files.length}`)
        assert.deepStrictEqual(files.filter((f) => usesTemp(fs.readFileSync(f, 'utf8'))).map((f) => path.basename(f)), [])
    })
})
