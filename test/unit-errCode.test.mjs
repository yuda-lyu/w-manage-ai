import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import assert from 'assert/strict'
import * as store from '../src/claudeStore.mjs'
import { keepWith } from '../src/claudeKeep.mjs'
import { acquireSlotsLock } from '../src/claudeSlotsLock.mjs'
import { getClaudePaths } from '../src/claudePaths.mjs'
import { createFixture, profile } from './tools/claudeFixture.mjs'
import { createStubs, sysErr } from './tools/faultFixture.mjs'


//訊息所附之錯誤碼(R18): 只取已知之系統代碼, 其餘為unknown; 錯誤值本身讀取即拋錯者亦同, 不以該例外取代原本之處置

let codeOf = (v) => store.codeOf(v)
let fx = null
let p = null
let stubs = null

//hostile, 讀取code即拋錯之錯誤值: 名稱 → 產生函數
let revoked = () => {
    let r = Proxy.revocable(new Error('x'), {})
    r.revoke()
    return r.proxy
}
let hostile = {
    'code之存取器拋錯之Error': () => Object.defineProperty(new Error('x'), 'code', {
        get() {
            throw new Error('SENTINEL-CODE')
        }
    }),
    'code之存取器拋錯之物件': () => ({
        get code() {
            throw new Error('SENTINEL-CODE')
        }
    }),
    '已撤銷之Proxy': revoked,
    '取值即拋錯之Proxy': () => new Proxy({}, {
        get() {
            throw new Error('SENTINEL-CODE')
        }
    }),
}


describe('unit-errCode', function() {
    this.timeout(60000)

    beforeEach(function() {
        fx = createFixture('errcode')
        p = getClaudePaths(fx.opt)
        stubs = createStubs()
    })

    afterEach(function() {
        stubs.restore()
        fx.cleanup()
    })

    it('codeOf: 系統代碼原樣; 沒有代碼、不是字串、不在已知代碼之列者為unknown', function() {
        for (let c of ['ENOENT', 'EACCES', 'EPERM', 'EBUSY', 'EROFS', 'ENOSPC', 'EISDIR', 'ENOTDIR', 'ENOTEMPTY', 'EXDEV', 'EIO', 'UNKNOWN', 'ERR_INVALID_ARG_VALUE']) {
            assert.equal(codeOf(sysErr(c)), c)
            assert.equal(codeOf({ code: c }), c)
        }
        for (let v of [undefined, null, 0, 1, '', 'ENOENT', true, Symbol('x'), 1n, [], {}, () => {}, new Error('x'), { code: '' }, { code: 5 }, { code: null }, { code: 'some text' }, sysErr('OWN_CODE')]) {
            assert.equal(codeOf(v), 'unknown')
        }
    })

    it('codeOf: 讀取即拋錯之錯誤值為unknown, 不拋錯', function() {
        for (let [name, make] of Object.entries(hostile)) {
            assert.equal(codeOf(make()), 'unknown', name)
        }
    })

    for (let [name, make] of Object.entries({ ...hostile, '系統錯誤': () => sysErr('EIO') })) {
        let code = name === '系統錯誤' ? 'EIO' : 'unknown'

        it(`維持登入: 列不出槽位之檔者該帳號記為失敗並附代碼, 不中斷(${name})`, async function() {
            fx.putLive('a')
            fx.putSlot('a')
            fx.putSlot('b', { expiresAt: Date.now() - 1000 })
            let dir = path.join(p.slotsRoot, 'b@x.com')
            let real = stubs.stub(fs, 'readdirSync', (d, ...args) => {
                if (d === dir && args.length === 0) {
                    throw make()
                }
                return real(d, ...args)
            })
            let started = 0
            let r = await keepWith({
                p,
                getExe: () => process.execPath,
                funGetQuota: async () => ({ ok: true, email: 'a@x.com', windows: [] }),
                yieldMs: 0,
                exec: {
                    listProcess: async () => {
                        started++
                        return []
                    }
                }
            })
            stubs.restore()
            let b = r.accounts.find((v) => v.email === 'b@x.com')
            assert.deepEqual([b.state, b.reason], ['failed', `can not write the renewal record (code ${code})`])
            assert.equal(started, 0)
        })

        it(`取得槽位鎖時之復原: 列不出槽位之檔者以警告附代碼, 照常取得(${name})`, async function() {
            fx.putSlot('b')
            fs.writeFileSync(path.join(p.slotsRoot, '_renewing-b@x.com.json'), JSON.stringify({ slot: 'b@x.com', oauthAccount: profile('b'), names: [], at: '' }))
            let dir = path.join(p.slotsRoot, 'b@x.com')
            let real = stubs.stub(fs, 'readdirSync', (d, ...args) => {
                if (d === dir) {
                    throw make()
                }
                return real(d, ...args)
            })
            let lk = await acquireSlotsLock(p.slotsRoot, 0)
            stubs.restore()
            await lk.release()
            assert.equal(lk.notes.length, 1)
            assert.match(lk.notes[0], new RegExp(`^the slot of .+ could not be checked for files left by claude \\(code ${code}\\)$`))
        })
    }
})
