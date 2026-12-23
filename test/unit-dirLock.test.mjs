import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import assert from 'assert'
import { withDirLocks } from '../src/dirLock.mjs'
import { sysErr, createStubs, holdFile } from './tools/faultFixture.mjs'


//資料夾鎖(R4)之取鎖: 被占用、殘留鎖之移除與移除失敗、查詢不到之立即重試; 任何情形皆有界且不停住事件迴圈

//GUARD, 受測函數若無界空轉(同步迴圈, 計時器與mocha之逾時皆無從介入), 替身於第GUARD次呼叫時解除障礙使其結束, 由次數之斷言轉紅
let GUARD = 60

let baseDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '_tmp')
let root = ''
let dir = ''
let { stub, restore } = createStubs()


//putLock, 造他方之鎖, 時間為ageMs毫秒前
function putLock(ageMs) {
    fs.mkdirSync(dir)
    let d = new Date(Date.now() - ageMs)
    fs.utimesSync(dir, d, d)
}

//acquire, 取鎖一次(取得即釋放), 回傳{ got, message, ticks, ms, waits }; ticks為期間5毫秒計時器之觸發次數(事件迴圈停住者為0), waits為各次重試前所等候之毫秒數
async function acquire(o = {}) {
    let ticks = 0
    let waits = []
    let real = globalThis.setTimeout
    globalThis.setTimeout = (fn, ms, ...a) => {
        waits.push(ms)
        return real(fn, ms, ...a)
    }
    let t = setInterval(() => {
        ticks++
    }, 5)
    let t0 = Date.now()
    try {
        await withDirLocks([{ dir, staleMs: 10000 }], () => {}, { retries: 3, minWaitMs: 40, maxWaitMs: 40, ...o })
        return { got: true, message: '', ticks, ms: Date.now() - t0, waits }
    }
    catch (err) {
        return { got: false, message: err.message, ticks, ms: Date.now() - t0, waits }
    }
    finally {
        clearInterval(t)
        globalThis.setTimeout = real
    }
}


describe('unit-dirLock', function() {
    this.timeout(60000)

    beforeEach(function() {
        fs.mkdirSync(baseDir, { recursive: true })
        root = fs.mkdtempSync(path.join(baseDir, 'dirlock-'))
        dir = path.join(root, 'x.lock')
    })

    afterEach(function() {
        restore()
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    })

    it('殘留鎖可移除者: 移除後立即取得, 不等候', async function() {
        putLock(60000)
        fs.writeFileSync(path.join(dir, 'left.txt'), 'x') //資料夾內有殘留檔亦移除(寫檔會更新資料夾時間, 故再設一次)
        let old = new Date(Date.now() - 60000)
        fs.utimesSync(dir, old, old)
        let r = await acquire()
        assert.strictEqual(r.got, true, r.message)
        assert.deepStrictEqual(r.waits, [])
        assert.strictEqual(fs.existsSync(dir), false)
    })

    it('殘留鎖一直移除不掉者: 失敗計入重試並於每次重試前等候, 用盡時以固定訊息拋出(帶錯誤碼、不帶路徑), 事件迴圈未停住', async function() {
        putLock(60000)
        let opts = []
        let orig = stub(fs, 'rmSync', (p, o) => {
            if (p !== dir) {
                return orig(p, o)
            }
            opts.push(o)
            if (opts.length >= GUARD) {
                return orig(p, o)
            }
            throw sysErr('EPERM')
        })
        let r = await acquire()
        assert.strictEqual(r.got, false, `移除${opts.length}次後取得`)
        assert.strictEqual(r.message, 'can not remove stale lock x.lock (code EPERM)')
        assert.strictEqual(opts.length, 4, 'retries為3者共試4次')
        assert.deepStrictEqual(r.waits, [40, 40, 40], '每次重試前各等候一次')
        assert.ok(r.ms >= 110, `ms=${r.ms}`)
        assert.ok(r.ticks >= 5, `事件迴圈於等候期間照常運轉: ticks=${r.ticks}`)
        //rmSync自身之重試為同步等候, 須關閉(重試只由取鎖之迴圈以非阻塞等候進行)
        assert.deepStrictEqual(opts[0], { recursive: true, force: true, maxRetries: 0, retryDelay: 0 })
        assert.strictEqual(fs.existsSync(dir), true)
    })

    it('真實之移除失敗(他行程不共用地開著鎖內之檔): 於有限次數內以固定訊息拋出, 事件迴圈未停住; 解除後可取得', async function() {
        putLock(60000)
        let fp = path.join(dir, 'held.txt')
        fs.writeFileSync(fp, 'x')
        let old = new Date(Date.now() - 60000)
        let release = await holdFile(fp, 4000) //受測函數同步空轉時, 持有者4秒後自行結束
        fs.utimesSync(dir, old, old)
        let r = await acquire()
        assert.strictEqual(r.got, false)
        assert.match(r.message, /^can not remove stale lock x\.lock \(code E(PERM|BUSY|NOTEMPTY|ACCES)\)$/)
        assert.ok(r.ticks >= 5, `ticks=${r.ticks}`)
        await release()
        fs.utimesSync(dir, old, old)
        assert.strictEqual((await acquire()).got, true)
    })

    it('移除時剛好被他方釋放(移除回報失敗而鎖已不在): 等候一次後取得', async function() {
        putLock(60000)
        let n = 0
        let orig = stub(fs, 'rmSync', (p, o) => {
            if (p === dir && n++ === 0) {
                orig(p, o)
                throw sysErr('EPERM')
            }
            return orig(p, o)
        })
        let r = await acquire()
        assert.strictEqual(r.got, true, r.message)
        assert.deepStrictEqual(r.waits, [40])
    })

    it('兩次查詢之間被他方移除、或時間被更新(持有者仍存活): 前者立即取得; 後者視為占用而不移除', async function() {
        putLock(60000)
        let n = 0
        let orig = stub(fs, 'statSync', (p, ...a) => {
            if (p === dir && ++n === 2) {
                fs.rmdirSync(dir)
            }
            return orig(p, ...a)
        })
        let r1 = await acquire()
        assert.strictEqual(r1.got, true, r1.message)
        assert.deepStrictEqual(r1.waits, [])
        restore()

        putLock(60000)
        n = 0
        let orig2 = stub(fs, 'statSync', (p, ...a) => {
            if (p === dir && ++n === 2) {
                fs.utimesSync(dir, new Date(), new Date())
            }
            return orig2(p, ...a)
        })
        let r2 = await acquire({ retries: 0 })
        assert.deepStrictEqual([r2.got, r2.message], [false, 'lock busy: x.lock'])
        assert.strictEqual(fs.existsSync(dir), true)
    })

    it('建立恆為已存在而查詢恆為不存在(鎖之路徑為失效之目錄連結): 立即重試至多3次, 其後照常等候與計次, 用盡即拋出', async function() {
        let gone = path.join(root, 'gone')
        fs.mkdirSync(gone)
        fs.symlinkSync(gone, dir, 'junction')
        fs.rmdirSync(gone)
        let n = 0
        let orig = stub(fs, 'statSync', (p, ...a) => {
            if (p === dir && ++n >= GUARD && fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) {
                fs.unlinkSync(dir)
            }
            return orig(p, ...a)
        })
        let r = await acquire()
        assert.strictEqual(r.got, false, `查詢${n}次後取得`)
        assert.strictEqual(r.message, 'lock busy: x.lock')
        assert.strictEqual(n, 7, '立即重試3次, 其後為retries加1次')
        assert.ok(r.ticks >= 5, `ticks=${r.ticks}`)
    })

    it('他方持有中: 不移除, 重試用盡為lock busy; 釋放後取得; 恰staleMs者仍為持有中, 多1毫秒即為殘留', async function() {
        putLock(0)
        let made = 0
        let orig = stub(fs, 'mkdirSync', (p, ...a) => {
            made += p === dir ? 1 : 0
            return orig(p, ...a)
        })
        let r = await acquire({ retries: 2 })
        assert.deepStrictEqual([r.got, r.message, made], [false, 'lock busy: x.lock', 3])
        assert.strictEqual(fs.existsSync(dir), true)
        setTimeout(() => fs.rmdirSync(dir), 60)
        assert.strictEqual((await acquire({ retries: 20 })).got, true)

        putLock(0)
        let m = fs.statSync(dir).mtimeMs
        stub(Date, 'now', () => m + 10000)
        assert.strictEqual((await acquire({ retries: 0 })).message, 'lock busy: x.lock')
        stub(Date, 'now', () => m + 10001)
        assert.strictEqual((await acquire({ retries: 0 })).got, true)
    })

    it('查詢之其他錯誤(權限等): 以固定訊息拋出, 帶錯誤碼、不帶路徑', async function() {
        putLock(0)
        let orig = stub(fs, 'statSync', (p, ...a) => {
            if (p === dir) {
                throw sysErr('EACCES')
            }
            return orig(p, ...a)
        })
        assert.strictEqual((await acquire()).message, 'can not stat lock x.lock (code EACCES)')
    })
})
