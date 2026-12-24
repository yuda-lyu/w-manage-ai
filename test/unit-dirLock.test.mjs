import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import assert from 'assert'
import { acquireDirLock, withDirLocks, lockNotes, isLockBusyCode } from '../src/dirLock.mjs'
import { sysErr, createStubs, holdFile } from './tools/faultFixture.mjs'


//資料夾鎖(R2)之取鎖: 被占用、殘留鎖之接手(先改名搬走、核對後才刪)與搬不走、查詢不到之立即重試, 任何情形皆有界且不停住事件迴圈; 持有期間之當場核對(chkHeld)與釋放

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

//beforeTake, 於受測函數動到鎖資料夾本身(改名搬走或直接刪除)之前執行fn一次, 模擬他方恰於「判定殘留」與「接手」之間動作; 以真實檔案操作為之, 回傳是否已執行
function beforeTake(fn) {
    let done = false
    let once = () => {
        if (!done) {
            done = true
            fn()
        }
    }
    let rename = stub(fs, 'renameSync', (a, b) => {
        if (a === dir) {
            once()
        }
        return rename(a, b)
    })
    let rm = stub(fs, 'rmSync', (p, o) => {
        if (p === dir) {
            once()
        }
        return rm(p, o)
    })
    return () => done
}

//spyMoves, 記錄涉及鎖資料夾之改名[由, 至], 暫名之變動部分以*代替; hook於每次真正改名前執行(拋錯即該次失敗)
function spyMoves(hook = () => {}) {
    let moves = []
    let name = (p) => path.basename(p).replace(/\.stale-\d+-\d+-[0-9a-f]{8}$/, '.stale-*')
    let real = stub(fs, 'renameSync', (a, b) => {
        moves.push([name(a), name(b)])
        hook(a, b, moves.length)
        return real(a, b)
    })
    return moves
}

//takeOver, 他方接手鎖d: 移除後重建, 並設為與持有者所設不同之時間; 回傳其修改時間
function takeOver(d = dir) {
    fs.rmdirSync(d)
    fs.mkdirSync(d)
    let t = new Date(Date.now() + 2000)
    fs.utimesSync(d, t, t)
    return fs.statSync(d).mtimeMs
}

let left = () => fs.readdirSync(root).sort()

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

    it('殘留鎖一直搬不走者: 失敗計入重試並於每次重試前等候, 用盡時以固定訊息拋出(帶錯誤碼、不帶路徑), 事件迴圈未停住', async function() {
        putLock(60000)
        let n = 0
        let orig = stub(fs, 'renameSync', (a, b) => {
            if (a !== dir || ++n >= GUARD) {
                return orig(a, b)
            }
            throw sysErr('EPERM')
        })
        let r = await acquire()
        assert.strictEqual(r.got, false, `搬走${n}次後取得`)
        assert.strictEqual(r.message, 'can not remove stale lock x.lock (code EPERM)')
        assert.strictEqual(n, 4, 'retries為3者共試4次')
        assert.deepStrictEqual(r.waits, [40, 40, 40], '每次重試前各等候一次')
        assert.ok(r.ms >= 110, `ms=${r.ms}`)
        assert.ok(r.ticks >= 5, `事件迴圈於等候期間照常運轉: ticks=${r.ticks}`)
        assert.strictEqual(fs.existsSync(dir), true)
    })

    it('殘留鎖搬走後刪不掉: 照常取得(原位已空); 所留之暫名於其後取鎖時清理, 只清搬走逾staleMs者, 不動他方剛搬走者與其他名稱', async function() {
        putLock(60000)
        let opts = []
        let orig = stub(fs, 'rmSync', (p, o) => {
            if (p !== dir && opts.length === 0) {
                opts.push(o)
                throw sysErr('EPERM')
            }
            return orig(p, o)
        })
        let r = await acquire()
        assert.deepStrictEqual([r.got, r.message, r.waits], [true, '', []])
        //rmSync自身之重試為同步等候, 須關閉
        assert.deepStrictEqual(opts, [{ recursive: true, force: true, maxRetries: 0, retryDelay: 0 }])
        restore()
        let [moved] = left()
        assert.match(moved, /^x\.lock\.stale-\d+-\d+-[0-9a-f]{8}$/, '暫名與鎖同一資料夾, 前綴固定')
        let at = Number(/stale-(\d+)-/.exec(moved)[1])

        //他方剛搬走者(時刻較新)、名稱不合者、他鎖之暫名皆不動
        let keep = [`x.lock.stale-${at + 10000}-1-abcdef01`, 'x.lock.stale-note', `x.lock.stale-${at}-note`, `y.lock.stale-${at}-1-abcdef01`]
        for (let n of keep) {
            fs.mkdirSync(path.join(root, n))
        }
        fs.writeFileSync(path.join(root, moved, 'left.txt'), 'x')
        let now = at + 10000
        stub(Date, 'now', () => now)
        assert.strictEqual((await acquire()).got, true)
        assert.deepStrictEqual(left(), [...keep, moved].sort(), '恰逾staleMs之界線: 不清')
        now = at + 10001
        assert.strictEqual((await acquire()).got, true)
        assert.deepStrictEqual(left(), keep.sort())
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

    it('搬走時剛好被他方釋放: 改名回報不存在者立即取得; 改名回報占用而鎖已不在者等候一次後取得', async function() {
        putLock(60000)
        let done = beforeTake(() => fs.rmdirSync(dir))
        let r1 = await acquire()
        assert.deepStrictEqual([r1.got, r1.message, r1.waits, done()], [true, '', [], true])
        restore()

        putLock(60000)
        let n = 0
        let orig = stub(fs, 'renameSync', (a, b) => {
            if (a === dir && n++ === 0) {
                fs.rmdirSync(dir)
                throw sysErr('EPERM')
            }
            return orig(a, b)
        })
        let r2 = await acquire()
        assert.strictEqual(r2.got, true, r2.message)
        assert.deepStrictEqual(r2.waits, [40])
    })

    it('判定殘留後、搬走前, 他方已移除並重建(或持有者更新了時間): 搬走者與判定時不同, 搬回並視為他方持有, 不刪他方之鎖', async function() {
        let cases = {
            '重建': () => {
                fs.rmdirSync(dir)
                fs.mkdirSync(dir)
            },
            '更新時間': () => fs.utimesSync(dir, new Date(), new Date()),
        }
        for (let [name, act] of Object.entries(cases)) {
            putLock(60000)
            let mtime = 0
            let done = beforeTake(() => {
                act()
                mtime = fs.statSync(dir).mtimeMs
            })
            let r = await acquire({ retries: 0 })
            assert.strictEqual(done(), true, name)
            assert.deepStrictEqual([r.got, r.message], [false, 'lock busy: x.lock'], name)
            assert.strictEqual(fs.statSync(dir).mtimeMs, mtime, `${name}: 他方之鎖仍在原位且時間不變(持有者下次核對仍視為自己之鎖)`)
            assert.deepStrictEqual(left(), ['x.lock'], `${name}: 不留暫名`)
            restore()
            fs.rmdirSync(dir)
        }
    })

    it('搬錯而原位已有第三方之新鎖: 不搬回, 只清自己搬走者, 新鎖不動', async function() {
        putLock(60000)
        let mtime = 0
        let moves = spyMoves((a, b, n) => {
            if (n === 1) {
                fs.utimesSync(dir, new Date(), new Date()) //判定後持有者更新時間
            }
        })
        let orig = stub(fs, 'statSync', (p, ...a) => {
            if (path.basename(p).startsWith('x.lock.stale-') && mtime === 0) {
                fs.mkdirSync(dir) //搬走後、核對前, 第三方取得
                mtime = orig(dir).mtimeMs
            }
            return orig(p, ...a)
        })
        let r = await acquire({ retries: 0 })
        assert.deepStrictEqual([r.got, r.message], [false, 'lock busy: x.lock'])
        assert.deepStrictEqual(moves, [['x.lock', 'x.lock.stale-*']], '未嘗試搬回')
        assert.deepStrictEqual(left(), ['x.lock'])
        assert.strictEqual(fs.statSync(dir).mtimeMs, mtime)
    })

    it('搬錯而搬回暫時失敗: 稍候再搬, 搬回後他方之鎖仍在; 無從核對搬走者(查詢失敗)亦搬回, 用盡時帶錯誤碼', async function() {
        putLock(60000)
        let mtime = 0
        let moves = spyMoves((a, b, n) => {
            if (n === 1) {
                fs.utimesSync(dir, new Date(), new Date())
                mtime = fs.statSync(dir).mtimeMs
            }
            if (n === 2) {
                throw sysErr('EBUSY')
            }
        })
        let r1 = await acquire({ retries: 0 })
        assert.deepStrictEqual([r1.got, r1.message], [false, 'lock busy: x.lock'])
        assert.deepStrictEqual(moves, [['x.lock', 'x.lock.stale-*'], ['x.lock.stale-*', 'x.lock'], ['x.lock.stale-*', 'x.lock']])
        assert.strictEqual(fs.statSync(dir).mtimeMs, mtime)
        assert.deepStrictEqual(left(), ['x.lock'])
        restore()
        fs.rmdirSync(dir)

        putLock(60000)
        let orig = stub(fs, 'statSync', (p, ...a) => {
            if (path.basename(p).startsWith('x.lock.stale-')) {
                throw sysErr('EACCES')
            }
            return orig(p, ...a)
        })
        let r2 = await acquire({ retries: 0 })
        assert.deepStrictEqual([r2.got, r2.message], [false, 'can not remove stale lock x.lock (code EACCES)'])
        assert.deepStrictEqual(left(), ['x.lock'])
    })

    it('剛建立之鎖恰被他方搬走核對: 視為未取得並等候重試, 不以帶路徑之系統錯誤拋出', async function() {
        let n = 0
        let orig = stub(fs, 'mkdirSync', (p, ...a) => {
            let r = orig(p, ...a)
            if (p === dir && ++n === 1) {
                fs.rmdirSync(dir)
            }
            return r
        })
        let r = await acquire()
        assert.deepStrictEqual([r.got, r.message, r.waits, n], [true, '', [40], 2])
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

    //failFor, 使fs之方法於對象為鎖資料夾時之前times次以code失敗; 回傳取得累計次數之函數
    let failFor = (method, code, times) => {
        let n = 0
        let orig = stub(fs, method, (p, ...a) => {
            if (p === dir && ++n <= times) {
                throw sysErr(code)
            }
            return orig(p, ...a)
        })
        return () => n
    }

    it('建立或查詢得占用類錯誤碼(他方正在刪除該資料夾之瞬間): 視為占用而等候重試, 解除後取得; 用盡時以固定訊息拋出, 帶錯誤碼、不帶路徑', async function() {
        for (let code of ['EPERM', 'EACCES', 'EBUSY']) {
            let count = failFor('mkdirSync', code, 2)
            assert.deepStrictEqual(await acquire().then((r) => [r.got, r.message, r.waits, count()]), [true, '', [40, 40], 3], code)
            restore()

            count = failFor('mkdirSync', code, Infinity)
            let r = await acquire()
            assert.deepStrictEqual([r.got, r.message, r.waits, count()], [false, `can not create lock x.lock (code ${code})`, [40, 40, 40], 4], code)
            assert.ok(r.ticks >= 5, `事件迴圈於等候期間照常運轉: ticks=${r.ticks}`)
            restore()

            putLock(60000)
            failFor('statSync', code, 1)
            assert.deepStrictEqual(await acquire().then((r) => [r.got, r.message, r.waits]), [true, '', [40]], code)
            restore()
        }
    })

    it('建立或查詢得其他錯誤碼(上層不存在等): 不重試, 立即以固定訊息拋出', async function() {
        for (let [method, code, message] of [['mkdirSync', 'ENOENT', 'can not create lock x.lock (code ENOENT)'], ['mkdirSync', 'ENOSPC', 'can not create lock x.lock (code ENOSPC)'], ['statSync', 'EIO', 'can not stat lock x.lock (code EIO)']]) {
            if (method === 'statSync') {
                putLock(0)
            }
            let count = failFor(method, code, Infinity)
            assert.deepStrictEqual(await acquire().then((r) => [r.got, r.message, r.waits, count()]), [false, message, [], 1], code)
            restore()
        }
    })

    it('占用類錯誤碼之判定(與claudeWatch之登錄鎖共用): 已存在、EPERM、EACCES、EBUSY, 其餘不是', function() {
        assert.deepStrictEqual(['EEXIST', 'EPERM', 'EACCES', 'EBUSY', 'ENOENT', 'ENOTDIR', 'ENOSPC', '', undefined].map(isLockBusyCode), [true, true, true, true, false, false, false, false, false])
    })


    describe('持有期間', function() {

        //定時更新之間隔遠大於案長: 失去鎖只可能由當場核對得知
        let slow = { updateMs: 600000 }

        it('chkHeld當場核對: 仍持有者不拋錯並更新時間; 被他方接手或被移除者於定時器執行前即以固定訊息拋出(code為LOCK_LOST)', async function() {
            let r = await withDirLocks([{ dir, staleMs: 10000 }], async (chkHeld) => {
                let t0 = fs.statSync(dir).mtimeMs
                await new Promise((resolve) => setTimeout(resolve, 40))
                chkHeld()
                let t1 = fs.statSync(dir).mtimeMs
                assert.ok(t1 > t0, '核對時順帶更新時間, 長時間同步工作期間不致被判殘留')
                chkHeld()
                return 'done'
            }, slow)
            assert.deepStrictEqual(r, { result: 'done', compromised: [], left: [] })
            assert.strictEqual(fs.existsSync(dir), false)

            for (let act of [() => takeOver(), () => fs.rmdirSync(dir)]) {
                await assert.rejects(withDirLocks([{ dir, staleMs: 10000 }], (chkHeld) => {
                    act()
                    chkHeld()
                    assert.fail('失去鎖後不得繼續')
                }, slow), (err) => err.message === 'lock lost: x.lock' && err.code === 'LOCK_LOST')
                fs.rmSync(dir, { recursive: true, force: true })
            }
        })

        it('多個鎖: 錯誤訊息列出全部已失去者; 給資料夾陣列者只核對其中幾個; 仍持有者照常釋放, 已被接手者不刪', async function() {
            let ds = ['a.lock', 'b.lock', 'c.lock'].map((n) => path.join(root, n))
            let seen = []
            let run = withDirLocks(ds.map((d) => ({ dir: d, staleMs: 10000 })), (chkHeld) => {
                takeOver(ds[0])
                takeOver(ds[2])
                chkHeld([ds[1]])
                for (let arg of [[ds[1], ds[2]], undefined]) {
                    try {
                        chkHeld(arg)
                    }
                    catch (err) {
                        seen.push(err.message)
                    }
                }
                throw new Error('stop')
            }, slow)
            await assert.rejects(run, /^Error: stop$/)
            assert.deepStrictEqual(seen, ['lock lost: c.lock', 'lock lost: a.lock, c.lock'])
            assert.deepStrictEqual(left(), ['a.lock', 'c.lock'])
        })

        it('未經chkHeld而於定時器執行前已被接手: 釋放時仍不刪他方之鎖, 結果列出該鎖名(fn成功)', async function() {
            let mtime = 0
            let r = await withDirLocks([{ dir, staleMs: 10000 }], () => {
                mtime = takeOver()
            }, slow)
            assert.deepStrictEqual(r.compromised, ['x.lock'])
            assert.strictEqual(fs.statSync(dir).mtimeMs, mtime)
            fs.rmdirSync(dir)

            await assert.rejects(withDirLocks([{ dir, staleMs: 10000 }], () => {
                mtime = takeOver()
                throw new Error('stop')
            }, slow), /^Error: stop$/)
            assert.strictEqual(fs.statSync(dir).mtimeMs, mtime)
        })

        it('定時更新: 持有期間資料夾時間持續更新, 不被判殘留', async function() {
            let t0 = 0
            await withDirLocks([{ dir, staleMs: 10000 }], async () => {
                t0 = fs.statSync(dir).mtimeMs
                for (let i = 0; i < 200 && fs.statSync(dir).mtimeMs === t0; i++) {
                    await new Promise((resolve) => setTimeout(resolve, 20))
                }
                assert.ok(fs.statSync(dir).mtimeMs > t0)
            }, { updateMs: 30 })
        })

        it('更新時間或查詢失敗一次(鎖仍在): 不算失去, 照常完成且釋放後不留鎖; 稍後自行再更新, 不待下一次定時', async function() {
            for (let method of ['utimesSync', 'statSync']) {
                let r = await withDirLocks([{ dir, staleMs: 10000 }], async (chkHeld) => {
                    let t0 = fs.statSync(dir).mtimeMs
                    let count = failFor(method, 'EPERM', 1)
                    chkHeld()
                    assert.strictEqual(count(), 1, method)
                    for (let i = 0; i < 250 && fs.statSync(dir).mtimeMs === t0; i++) {
                        await new Promise((resolve) => setTimeout(resolve, 20))
                    }
                    assert.ok(fs.statSync(dir).mtimeMs > t0, `${method}: 約1秒後已再更新(定時間隔為10分鐘)`)
                    chkHeld()
                    return 'done'
                }, slow)
                restore()
                assert.deepStrictEqual(r, { result: 'done', compromised: [], left: [] }, method)
                assert.deepStrictEqual(left(), [], method)
            }
        })

        it('更新連續失敗: 距最後一次成功更新未達staleMs者仍為持有, 已達者才以LOCK_LOST拒絕; 原位仍為自己之鎖者釋放時照樣刪除', async function() {
            let now = 0
            let run = withDirLocks([{ dir, staleMs: 10000 }], (chkHeld) => {
                chkHeld() //最後一次成功更新
                let t = fs.statSync(dir).mtimeMs
                failFor('utimesSync', 'EPERM', Infinity)
                stub(Date, 'now', () => now)
                now = t + 9990
                chkHeld()
                now = t + 10010
                chkHeld()
                assert.fail('失去鎖後不得繼續')
            }, slow)
            await assert.rejects(run, { message: 'lock lost: x.lock', code: 'LOCK_LOST' })
            restore()
            assert.deepStrictEqual(left(), [])
        })

        it('已判定失去者, 其後更新恢復亦不再視為持有; 釋放時當場核對: 仍為自己者刪除, 已被他方接手者不刪, 查不到者留待殘留判定', async function() {
            for (let [name, act, remain] of [
                ['仍為自己', () => {}, []],
                ['他方接手', () => takeOver(), ['x.lock']],
                ['查不到', () => failFor('statSync', 'EPERM', Infinity), ['x.lock']],
            ]) {
                let h = await acquireDirLock(dir, { staleMs: 10000, ...slow })
                failFor('utimesSync', 'EPERM', Infinity)
                let t = Date.now()
                stub(Date, 'now', () => t + 60000)
                assert.strictEqual(h.isHeld(), false, name)
                restore()
                assert.strictEqual(h.isHeld(), false, name)
                act()
                stub(Date, 'now', () => t + 60000) //釋放時亦已逾staleMs
                assert.strictEqual(await h.release(), name === '查不到', name)
                restore()
                assert.deepStrictEqual(left(), remain, name)
                fs.rmSync(dir, { recursive: true, force: true })
            }
        })

        it('釋放時查詢或刪除失敗一次: 短暫重試後刪除, 不留鎖; 重試期間已被他方接手者不刪; 已釋放者再釋放不動作', async function() {
            for (let method of ['statSync', 'rmSync']) {
                let h = await acquireDirLock(dir, { staleMs: 10000, ...slow })
                let count = failFor(method, 'EPERM', 1)
                assert.strictEqual(await h.release(), false, method)
                assert.ok(count() >= 2, `${method}: 失敗一次後已再試`)
                restore()
                assert.deepStrictEqual(left(), [], method)
            }

            let h = await acquireDirLock(dir, { staleMs: 10000, ...slow })
            let mtime = takeOver()
            failFor('statSync', 'EPERM', 1)
            assert.strictEqual(await h.release(), false)
            restore()
            assert.strictEqual(fs.statSync(dir).mtimeMs, mtime)
            assert.strictEqual(await h.release(), false)
            assert.deepStrictEqual(left(), ['x.lock'])
        })

        it('釋放時持續查不到: 距最後一次成功更新未達staleMs者(他方不得接手)直接刪除; 已達者或持續刪不掉者留下, 於有限次數內結束, 結果之left列出鎖名', async function() {
            //run, 持鎖期間先成功更新一次再注入故障; late為true者其後之時刻已逾staleMs
            let run = async (method, late) => {
                let count = () => 0
                let r = await withDirLocks([{ dir, staleMs: 10000 }], (chkHeld) => {
                    chkHeld()
                    let t = Date.now()
                    count = failFor(method, 'EPERM', Infinity)
                    if (late) {
                        stub(Date, 'now', () => t + 10010)
                    }
                }, slow)
                restore()
                let kept = left()
                fs.rmSync(dir, { recursive: true, force: true })
                return [r.compromised, r.left, kept, count() <= 20]
            }
            assert.deepStrictEqual(await run('statSync', false), [[], [], [], true])
            assert.deepStrictEqual(await run('statSync', true), [['x.lock'], ['x.lock'], ['x.lock'], true])
            assert.deepStrictEqual(await run('rmSync', false), [[], ['x.lock'], ['x.lock'], true])
        })

        it('lockNotes: 被接手者與留下者各成一則警告並列出全部鎖名, 皆無者為空', function() {
            assert.deepStrictEqual(lockNotes({ compromised: [], left: [] }), [])
            assert.deepStrictEqual(lockNotes({ compromised: ['a.lock', 'b.lock'], left: ['c.lock', 'd.lock'] }), ['lock taken over while held: a.lock, b.lock', 'lock not released: c.lock, d.lock (others wait until it is stale)'])
        })
    })
})
