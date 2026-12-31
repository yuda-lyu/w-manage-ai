import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import assert from 'assert/strict'
import { getEventPaths, readEventToken, prepareEventToken } from '../src/eventCommon.mjs'
import { ensureEventHub } from '../src/eventHub.mjs'
import { probeHub } from '../src/eventClient.mjs'
import { createEventFixture, getFreePort } from './tools/eventFixture.mjs'
import { sysErr, createStubs } from './tools/faultFixture.mjs'


//中樞憑證(token)之建立時機(R13): 先綁埠並持有資料庫, 才寫憑證檔; 啟動失敗之一方不得改動憑證檔, 否則執行中之中樞與其後之各端即不相認


let fx = null
let paths = null
let { stub, restore } = createStubs()

let read = (fp) => fs.readFileSync(fp, 'utf8')
let tokenText = () => (fs.existsSync(paths.tokenFile) ? read(paths.tokenFile) : null)
let tmps = () => fs.readdirSync(paths.root).filter((n) => n.startsWith('.tmp'))

let errOf = async (pm) => {
    try {
        await pm
    }
    catch (err) {
        return err
    }
    return null
}


describe('unit-eventToken', function() {
    this.timeout(60000)

    beforeEach(() => {
        fx = createEventFixture('token')
        paths = getEventPaths({ eventRoot: fx.eventRoot })
        fs.mkdirSync(paths.root, { recursive: true })
    })

    afterEach(async () => {
        restore()
        await fx.cleanup()
    })

    it('prepareEventToken: 備妥而未寫檔, save才寫入(64個十六進位字元); 已有合格者沿用而不重寫', () => {
        let a = prepareEventToken(paths)
        assert.match(a.token, /^[0-9a-f]{64}$/)
        assert.deepEqual([tokenText(), readEventToken(paths)], [null, ''])
        assert.notEqual(prepareEventToken(paths).token, a.token, '各次隨機')
        a.save()
        assert.deepEqual([tokenText(), readEventToken(paths), tmps()], [`${a.token}\n`, a.token, []])

        let b = prepareEventToken(paths)
        assert.equal(b.token, a.token)
        let writes = 0
        for (let k of ['writeFileSync', 'renameSync']) {
            let orig = stub(fs, k, (...args) => {
                writes++
                return orig(...args)
            })
        }
        b.save()
        a.save()
        restore()
        assert.deepEqual([writes, tokenText()], [0, `${a.token}\n`])
    })

    it('prepareEventToken: 內容不合格者另產生, save後取代; 其間檔案改為他值者以本中樞者為準', () => {
        fs.writeFileSync(paths.tokenFile, 'short')
        let a = prepareEventToken(paths)
        assert.deepEqual([/^[0-9a-f]{64}$/.test(a.token), tokenText()], [true, 'short'])
        a.save()
        assert.equal(readEventToken(paths), a.token)
        fs.writeFileSync(paths.tokenFile, 'x'.repeat(32))
        a.save()
        assert.equal(readEventToken(paths), a.token)
    })

    it('prepareEventToken: 暫存名為.tmp-token-<pid>-<隨機8碼>, 以0o600建立且用畢清除; 讀不到與寫不進去皆以HUB_START之固定訊息拋出, 不動既有檔案, 不留暫存檔', () => {
        let names = []
        let modes = []
        let orig = stub(fs, 'writeFileSync', (p, ...rest) => {
            names.push(path.basename(String(p)))
            modes.push(rest[1]?.mode)
            return orig(p, ...rest)
        })
        let a = prepareEventToken(paths)
        a.save()
        restore()
        assert.equal(names.length, 1)
        assert.match(names[0], new RegExp(`^\\.tmp-token-${process.pid}-[0-9a-f]{8}$`))
        assert.deepEqual([modes, tmps()], [[0o600], []]) //Windows之mode不具存取控制效果, 故以寫入參數驗
        if (process.platform !== 'win32') {
            assert.equal(fs.statSync(paths.tokenFile).mode & 0o077, 0)
        }

        //改名不成, 或暫存檔寫不進去
        for (let k of ['renameSync', 'writeFileSync']) {
            fs.writeFileSync(paths.tokenFile, 'damaged')
            let b = prepareEventToken(paths)
            stub(fs, k, () => {
                throw sysErr('EACCES')
            })
            assert.throws(() => b.save(), { code: 'HUB_START', message: '中樞憑證寫不進去(code EACCES), 中樞未啟動' }, k)
            restore()
            assert.deepEqual([tokenText(), tmps()], ['damaged', []], k)
        }

        //讀不到: 備妥與寫入兩步皆拒絕
        fs.writeFileSync(paths.tokenFile, `${a.token}\n`)
        let real = stub(fs, 'readFileSync', (p, ...rest) => {
            if (String(p) === paths.tokenFile) {
                throw sysErr('EBUSY')
            }
            return real(p, ...rest)
        })
        for (let fn of [() => prepareEventToken(paths), () => a.save()]) {
            assert.throws(fn, { code: 'HUB_START', message: '中樞憑證讀不到(code EBUSY), 不覆寫既有憑證, 中樞未啟動' })
        }
        restore()
        assert.deepEqual([tokenText(), tmps()], [`${a.token}\n`, []])
    })

    for (let [name, text] of [['遺失', null], ['毀損', 'short']]) {
        it(`中樞執行中而憑證檔${name}: 再起者(同埠或他埠)啟動失敗, 憑證檔維持原狀; 執行中者仍以原憑證可連, 停止後重啟即重建`, async () => {
            let hub = await fx.startHub()
            assert.equal(tokenText(), `${hub.token}\n`)
            for (let port of [hub.port, await getFreePort()]) {
                fs.rmSync(paths.tokenFile, { force: true })
                if (text !== null) {
                    fs.writeFileSync(paths.tokenFile, text)
                }
                let err = await errOf(fx.startHub({ port }))
                assert.deepEqual([err?.code, tokenText(), tmps()], ['HUB_START', text, []], String(port === hub.port))
            }
            assert.equal(await probeHub({ port: hub.port, token: hub.token, timeoutMs: 5000 }), true)
            await hub.stop()
            let hub2 = await fx.startHub()
            assert.deepEqual([tokenText(), hub2.token === hub.token], [`${hub2.token}\n`, false])
            assert.equal(await probeHub({ port: hub2.port, token: readEventToken(paths), timeoutMs: 5000 }), true)
        })
    }

    it('首次啟動而埠已被占用: 不建立憑證檔', async () => {
        let other = createEventFixture('token-b')
        try {
            let hub = await other.startHub()
            let err = await errOf(fx.startHub({ port: hub.port }))
            assert.deepEqual([err?.code, tokenText(), tmps()], ['HUB_START', null, []])
        }
        finally {
            await other.cleanup()
        }
    })

    it('數個中樞同時於同一事件根目錄首次啟動: 恰一個成功, 憑證檔即其所持者', async () => {
        let rs = await Promise.allSettled([fx.startHub(), fx.startHub(), fx.startHub()])
        let oks = rs.filter((r) => r.status === 'fulfilled').map((r) => r.value)
        assert.equal(oks.length, 1)
        assert.deepEqual(rs.filter((r) => r.status === 'rejected').map((r) => r.reason.code), ['HUB_START', 'HUB_START'])
        assert.deepEqual([tokenText(), tmps()], [`${oks[0].token}\n`, []])
        assert.equal(await probeHub({ port: oks[0].port, token: readEventToken(paths), timeoutMs: 5000 }), true)
    })

    it('ensureEventHub: 所起之行程已結束而他方中樞尚未寫下憑證者, 續等至其寫下並可連而回報running; 始終沒有憑證者於寬限後拒絕, 不等滿逾時', async () => {
        let port = await getFreePort()
        //他方中樞於首次0.3秒之等待後, 再過兩輪仍未寫下憑證
        let turns = 0
        let other = null
        let orig = stub(globalThis, 'setTimeout', (fn, ms, ...args) => {
            if (ms === 300 && ++turns === 3) {
                other = fx.startHub({ port })
                return orig(() => other.then(() => fn(), () => fn()), 0)
            }
            return orig(fn, ms, ...args)
        })
        let r = null
        let err = await errOf((async () => {
            r = await ensureEventHub({ port, eventRoot: fx.eventRoot, hubScript: path.join(fx.root, 'none.mjs') })
        })())
        restore()
        await other
        assert.deepEqual([err, r, turns], [null, { state: 'running', port, pid: 0 }, 3])
        await (await other).stop()

        fs.rmSync(paths.tokenFile)
        let t0 = Date.now()
        err = await errOf(ensureEventHub({ port, eventRoot: fx.eventRoot, hubScript: path.join(fx.root, 'none.mjs'), timeoutMs: 1500 }))
        assert.match(err?.message ?? '', /^中樞啟動後立即結束, 詳見hub\.log/)
        assert.ok(Date.now() - t0 < 10000)
    })
})
