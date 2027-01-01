import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import assert from 'assert/strict'
import WManageAi from '../src/WManageAi.mjs'
import { getClaudePaths } from '../src/claudePaths.mjs'
import { readLive } from '../src/claudeOwner.mjs'
import { createFixture, cred, profile } from './tools/claudeFixture.mjs'
import { createStubs } from './tools/faultFixture.mjs'


//使用中之憑證與全域設定分兩次讀取, 其間Claude Code換新或登入者, 兩份內容可能分屬兩個帳號: 一併採用即把甲之憑證存進乙之槽位(R22)
//全程用假憑證與暫存資料夾; 權杖屬於誰以替身回答


let { captureClaude, keepClaude } = WManageAi

let noUuid = { accountUuid: undefined }
let fx = null
let p = null
let { stub, restore } = createStubs()

let same = (a, b) => path.resolve(String(a)) === path.resolve(String(b))
let tokenIn = (fp) => JSON.parse(fs.readFileSync(fp, 'utf8')).claudeAiOauth.refreshToken
let slotToken = (n) => tokenIn(path.join(p.slotsRoot, `${n}@x.com`, '.credentials.json'))
let putGc = (n) => fs.writeFileSync(p.globalConfigPath, JSON.stringify({ k: 1, oauthAccount: profile(n) }))

//reset, 起始狀態: a、b兩個槽位, 使用中者為a之另一次登入(權杖不在任何槽位, 登入期限與槽位不同); o為憑證之其他欄位
let reset = (o) => {
    fs.rmSync(p.slotsRoot, { recursive: true, force: true })
    fx.putSlot('a', o)
    fx.putSlot('b', o)
    fx.putLive('a')
    fs.writeFileSync(p.credPath, cred('a9', { ...o, refreshTokenExpiresAt: JSON.parse(cred('a')).claudeAiOauth.refreshTokenExpiresAt + 7000 }))
}

//toB, 改登入b: 兩份檔皆換成b者
let toB = (o) => {
    fs.writeFileSync(p.credPath, cred('b9', o))
    putGc('b')
}

//onRead, 第at次讀取使用中之憑證之後執行fn(收第幾次); at為0者每次皆執行. 回傳取得讀取次數之函數
let onRead = (at, fn) => {
    let n = 0
    let orig = stub(fs, 'readFileSync', (fp, ...a) => {
        let r = orig(fp, ...a)
        if (same(fp, p.credPath)) {
            n++
            if (at === 0 || n === at) {
                fn(n)
            }
        }
        return r
    })
    return () => n
}


describe('使用中之兩份檔須為同一時刻者(R22)', function() {

    before(() => {
        fx = createFixture('liveread')
        p = getClaudePaths(fx.opt)
    })
    afterEach(() => restore())
    after(() => fx.cleanup())

    it('readLive: 讀憑證與讀全域設定之間改登入他帳號者, 兩份皆為改登入後者', async () => {
        reset(noUuid)
        onRead(1, () => toB(noUuid))
        let live = await readLive(p)
        assert.equal(live.cred.json.claudeAiOauth.refreshToken, 'fake-rt-b9')
        assert.equal(live.oauthAccount.emailAddress, 'b@x.com')
    })

    it('readLive: 期間登出(憑證檔消失)者視為沒有憑證, 不採用已消失者', async () => {
        reset(noUuid)
        onRead(1, () => fs.rmSync(p.credPath))
        let live = await readLive(p)
        assert.equal(live.cred, null)
        assert.equal(live.credText, null)
    })

    it('readLive: 憑證一直在變者至多重讀5次即拋錯(訊息固定), 不採用任何一份', async () => {
        reset(noUuid)
        let count = onRead(0, (n) => fs.writeFileSync(p.credPath, cred(`a${n + 10}`, noUuid)))
        await assert.rejects(readLive(p), { message: 'the live credentials keep changing, please try again later' })
        assert.equal(count(), 7) //第一次, 與其後每輪各一次(1+5)
    })

    it('readLive: 沒有變動者憑證只多讀一次', async () => {
        reset(noUuid)
        let count = onRead(0, () => {})
        let live = await readLive(p)
        assert.equal(live.cred.json.claudeAiOauth.refreshToken, 'fake-rt-a9')
        assert.equal(count(), 2)
    })

    //任一次讀取之後改登入: 帶不帶帳號識別、問得到(答為當下使用中者)或問不到, 各槽位皆不得存入他帳號之權杖
    for (let [label, o] of [['帶帳號識別', {}], ['不帶帳號識別', noUuid]]) {
        for (let asked of [true, false]) {
            it(`captureClaude: 任一次讀取憑證之後改登入他帳號者, 各槽位只存自己之權杖(${label}, ${asked ? '問得到屬於誰' : '問不到'})`, async () => {
                let hits = 0
                for (let at = 1; at <= 12; at++) {
                    reset(o)
                    let moved = false
                    onRead(at, () => {
                        moved = true
                        toB(o)
                    })
                    let r = await captureClaude({ ...fx.opt, switchLog: false, funGetQuota: fx.asker(() => (asked ? tokenIn(p.credPath).replace('fake-rt-', '')[0] : '')) }).catch((err) => err)
                    restore()
                    hits += moved ? 1 : 0
                    assert.match(slotToken('a'), /^fake-rt-a/, `第${at}次: 槽位a為${slotToken('a')}(${r.message ?? r.email})`)
                    assert.match(slotToken('b'), /^fake-rt-b/, `第${at}次: 槽位b為${slotToken('b')}(${r.message ?? r.email})`)
                }
                assert.ok(hits >= 4, `改登入只發生${hits}次`)
            })
        }
    }

    it('keepClaude: 已靜止之使用中登入, 於讀取期間改登入他帳號者回settling, 各槽位不變', async () => {
        for (let at = 1; at <= 3; at++) {
            reset(noUuid)
            let old = new Date(Date.now() - 600000)
            fs.utimesSync(p.credPath, old, old)
            fs.utimesSync(p.globalConfigPath, old, old)
            onRead(at, () => toB(noUuid))
            let r = await keepClaude({ ...fx.opt, switchLog: false, funGetQuota: fx.asker('') })
            restore()
            assert.equal(r.accounts.find((x) => x.active)?.state, 'settling', `第${at}次: ${JSON.stringify(r)}`)
            assert.equal(slotToken('a'), 'fake-rt-a')
            assert.equal(slotToken('b'), 'fake-rt-b')
        }
    })

})
