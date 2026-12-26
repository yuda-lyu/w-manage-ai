import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import assert from 'assert/strict'
import WManageAi from '../src/WManageAi.mjs'
import { getClaudePaths } from '../src/claudePaths.mjs'
import { slotStateOf, saveLogin } from '../src/claudeAccounts.mjs'
import { scanSlot } from '../src/claudeSlots.mjs'
import { keepWith } from '../src/claudeKeep.mjs'
import { createFixture, cred, profile } from './tools/claudeFixture.mjs'
import { createStubs } from './tools/faultFixture.mjs'


//寫入槽位(claudeStore之writeSlot)之次序為帳號資訊、憑證、來源: 於任一步之後中斷(行程被強制結束, 或槽位鎖被他方接手)者, 不得留下讀不到之新槽位, 不得成為「甲之憑證配乙之帳號資訊」而仍可切換
//各中斷點 × 槽位原狀 × 其後之維持、列表與切換之結果, 為規則帳本R19所列之表


let { captureClaude, listClaude, switchClaude } = WManageAi

let fx = null
let p = null
let { stub, restore } = createStubs()
let NEW_A = { emailAddress: 'b@x.com', accountUuid: 'uuid-a' }

let slotDir = () => path.join(p.slotsRoot, 'a@x.com')
let slotFp = (file) => path.join(slotDir(), file)
let read = (fp) => fs.readFileSync(fp, 'utf8')
let tagOf = (text) => JSON.parse(text).claudeAiOauth.refreshToken.replace('fake-rt-', '')
let lockDir = () => path.join(p.slotsRoot, '_slots.lock')

//state, 槽位a之內容: <憑證>|<帳號資訊之email>/<其accountUuid>|<來源>, 沒有該檔(或該欄)者為'-', 毀損者為'?'
let state = () => {
    let part = (file, get) => {
        if (!fs.existsSync(slotFp(file))) {
            return '-'
        }
        try {
            return get(read(slotFp(file)))
        }
        catch (err) {
            return '?'
        }
    }
    return [
        part('.credentials.json', tagOf),
        part('.claude.json', (t) => ((oa) => `${oa.emailAddress[0]}/${oa.accountUuid?.at(-1) ?? '-'}`)(JSON.parse(t).oauthAccount)),
        part('meta.json', (t) => JSON.parse(t).source ?? ''),
    ].join('|')
}

//putSlot, 槽位a(夾名a@x.com)之原狀; tag為憑證, oauth為帳號資訊, 憑證皆不帶accountUuid(同真實之憑證檔)
let putSlot = (tag, oauth = profile('a')) => {
    fs.mkdirSync(slotDir(), { recursive: true })
    fs.writeFileSync(slotFp('.credentials.json'), cred(tag, { accountUuid: undefined }))
    fs.writeFileSync(slotFp('.claude.json'), JSON.stringify({ oauthAccount: oauth }))
    fs.writeFileSync(slotFp('meta.json'), JSON.stringify({ source: 'login', savedAt: '2026-01-01T00:00:00.000Z' }))
}
let putLive = (tag, oauth) => {
    fs.mkdirSync(p.configDir, { recursive: true })
    fs.writeFileSync(p.credPath, cred(tag, { accountUuid: undefined }))
    fs.writeFileSync(p.globalConfigPath, JSON.stringify({ oauthAccount: oauth }, null, 2))
}

//run, 執行act, 於槽位a之第k項寫入或移除之後使槽位鎖被他方接手(0為不中斷); 回傳{ ops, err }
let run = async (act, k) => {
    let ops = []
    for (let [key, op, at] of [['renameSync', '寫', 1], ['unlinkSync', '移走', 0]]) {
        let real = stub(fs, key, (...a) => {
            let r = real(...a)
            if (path.dirname(String(a[at])) === slotDir()) {
                ops.push(`${op} ${path.basename(a[at])}`)
                if (ops.length === k) {
                    fs.rmSync(lockDir(), { recursive: true, force: true })
                }
            }
            return r
        })
    }
    try {
        await act()
        return { ops, err: null }
    }
    catch (err) {
        return { ops, err }
    }
    finally {
        restore()
    }
}

let ask = (mail) => async () => ({ ok: true, email: mail, windows: [] })
let keep = async (mail) => {
    for (let fp of [p.credPath, p.globalConfigPath]) {
        fs.utimesSync(fp, new Date(Date.now() - 120000), new Date(Date.now() - 120000))
    }
    let r = await keepWith({ p, getExe: () => process.execPath, funGetQuota: ask(mail), switchLog: false, yieldMs: 0, exec: { listProcess: async () => [] } })
    let a = r.accounts.find((x) => x.email === 'a@x.com')
    return `${a.state}${['failed', 'unreadable'].includes(a.state) ? `(${a.reason})` : ''}`
}

//toA, 使用中者已換為c之後切換至a: 'ok'為切換成功(此時使用中之憑證與全域設定須屬同一帳號), 否則為拒絕之原因
let toA = async () => {
    fs.rmSync(path.join(p.slotsRoot, '_active.json'), { force: true })
    putLive('c', profile('c'))
    try {
        await switchClaude('a@x.com', { ...fx.opt, funGetQuota: ask('c@x.com') })
    }
    catch (err) {
        return /invalid credentials|can not (?:parse|read)|must be a JSON object/.exec(err.message)?.[0] ?? err.message
    }
    let oa = JSON.parse(read(p.globalConfigPath)).oauthAccount
    assert.equal(tagOf(read(p.credPath))[0], oa.accountUuid.at(-1), '使用中之憑證與全域設定不屬同一帳號')
    return 'ok'
}

//CASES, 槽位原狀: put為建立, oauth為全域設定所記(帳號皆為uuid-a, 使用中之憑證為a9); points為依序各中斷點: [步驟, 中斷後之槽位, 現況(slotStateOf), 其後切換至該帳號之結果, 其後維持之狀態, 維持後之槽位]
let OTHERS = 'failed(the slot of this email belongs to another account)'
let CASES = {
    '沒有槽位': {
        put: () => {},
        points: [
            ['寫 .claude.json', '-|a/a|-', 'relogin', 'invalid credentials', 'saved', 'a9|a/a|keep'],
            ['寫 .credentials.json', 'a9|a/a|-', 'usable', 'ok', 'current', 'a9|a/a|keep'],
            ['寫 meta.json', 'a9|a/a|capture', 'usable', 'ok', 'current', 'a9|a/a|keep'],
        ],
    },
    '該帳號之槽位': {
        put: () => putSlot('a'),
        points: [
            ['寫 .claude.json', 'a|a/a|login', 'usable', 'ok', 'saved', 'a9|a/a|keep'],
            ['寫 .credentials.json', 'a9|a/a|login', 'usable', 'ok', 'current', 'a9|a/a|keep'],
            ['寫 meta.json', 'a9|a/a|capture', 'usable', 'ok', 'current', 'a9|a/a|keep'],
        ],
    },
    '該帳號之槽位, 其email其後已改': {
        put: () => putSlot('a'),
        oauth: NEW_A,
        points: [
            ['寫 .claude.json', 'a|b/a|login', 'usable', 'ok', 'saved', 'a9|b/a|keep'],
            ['寫 .credentials.json', 'a9|b/a|login', 'usable', 'ok', 'current', 'a9|b/a|keep'],
            ['寫 meta.json', 'a9|b/a|capture', 'usable', 'ok', 'current', 'a9|b/a|keep'],
        ],
    },
    '別的帳號之槽位(夾名相同而accountUuid不同)': {
        put: () => putSlot('z', { emailAddress: 'a@x.com', accountUuid: 'uuid-z' }),
        points: [
            ['移走 .credentials.json', '-|a/z|login', 'relogin', 'invalid credentials', OTHERS, '-|a/z|login'],
            ['寫 .claude.json', '-|a/a|login', 'relogin', 'invalid credentials', 'saved', 'a9|a/a|keep'],
            ['寫 .credentials.json', 'a9|a/a|login', 'usable', 'ok', 'current', 'a9|a/a|keep'],
            ['寫 meta.json', 'a9|a/a|capture', 'usable', 'ok', 'current', 'a9|a/a|keep'],
        ],
    },
    '憑證毀損之槽位': {
        put: () => {
            putSlot('a')
            fs.writeFileSync(slotFp('.credentials.json'), 'not json')
        },
        points: [
            ['移走 .credentials.json', '-|a/a|login', 'relogin', 'invalid credentials', 'saved', 'a9|a/a|keep'],
            ['寫 .claude.json', '-|a/a|login', 'relogin', 'invalid credentials', 'saved', 'a9|a/a|keep'],
            ['寫 .credentials.json', 'a9|a/a|login', 'usable', 'ok', 'current', 'a9|a/a|keep'],
            ['寫 meta.json', 'a9|a/a|capture', 'usable', 'ok', 'current', 'a9|a/a|keep'],
        ],
    },
    '憑證自帶別的帳號之識別之槽位': {
        put: () => {
            putSlot('a')
            fs.writeFileSync(slotFp('.credentials.json'), cred('z', { accountUuid: 'uuid-z' }))
        },
        points: [
            ['移走 .credentials.json', '-|a/a|login', 'relogin', 'invalid credentials', 'saved', 'a9|a/a|keep'],
            ['寫 .claude.json', '-|a/a|login', 'relogin', 'invalid credentials', 'saved', 'a9|a/a|keep'],
            ['寫 .credentials.json', 'a9|a/a|login', 'usable', 'ok', 'current', 'a9|a/a|keep'],
            ['寫 meta.json', 'a9|a/a|capture', 'usable', 'ok', 'current', 'a9|a/a|keep'],
        ],
    },
    '帳號資訊沒有識別而email屬別的帳號之槽位': {
        put: () => putSlot('z', { emailAddress: 'z@x.com' }),
        points: [
            ['移走 .credentials.json', '-|z/-|login', 'relogin', 'invalid credentials', 'saved', 'a9|a/a|keep'],
            ['寫 .claude.json', '-|a/a|login', 'relogin', 'invalid credentials', 'saved', 'a9|a/a|keep'],
            ['寫 .credentials.json', 'a9|a/a|login', 'usable', 'ok', 'current', 'a9|a/a|keep'],
            ['寫 meta.json', 'a9|a/a|capture', 'usable', 'ok', 'current', 'a9|a/a|keep'],
        ],
    },
    '帳號資訊毀損之槽位(其憑證不知屬誰)': {
        put: () => {
            putSlot('z')
            fs.writeFileSync(slotFp('.claude.json'), 'not json')
        },
        points: [
            ['移走 .credentials.json', '-|?|login', 'unreadable', 'can not parse', 'unreadable(.claude.json)', '-|?|login'],
            ['寫 .claude.json', '-|a/a|login', 'relogin', 'invalid credentials', 'saved', 'a9|a/a|keep'],
            ['寫 .credentials.json', 'a9|a/a|login', 'usable', 'ok', 'current', 'a9|a/a|keep'],
            ['寫 meta.json', 'a9|a/a|capture', 'usable', 'ok', 'current', 'a9|a/a|keep'],
        ],
    },
    '來源毀損之槽位': {
        put: () => {
            putSlot('a')
            fs.writeFileSync(slotFp('meta.json'), 'not json')
        },
        points: [
            ['寫 .claude.json', 'a|a/a|?', 'unreadable', 'can not parse', 'unreadable(meta.json)', 'a|a/a|?'],
            ['寫 .credentials.json', 'a9|a/a|?', 'unreadable', 'can not parse', 'unreadable(meta.json)', 'a9|a/a|?'],
            ['寫 meta.json', 'a9|a/a|capture', 'usable', 'ok', 'current', 'a9|a/a|keep'],
        ],
    },
}


describe('unit-slotWrite', function() {
    this.timeout(170000)

    beforeEach(function() {
        fx = createFixture('slotwrite')
        p = getClaudePaths(fx.opt)
    })

    afterEach(function() {
        restore()
        fx.cleanup()
    })

    //begin, 起始狀態, 並於第k項之後中斷收錄
    let begin = async ({ put, oauth = profile('a') }, k) => {
        fs.rmSync(p.slotsRoot, { recursive: true, force: true })
        fx.putSlot('c')
        put()
        putLive('a9', oauth)
        let r = await run(() => captureClaude({ ...fx.opt, switchLog: false, funGetQuota: ask(oauth.emailAddress) }), k)
        fs.rmSync(lockDir(), { recursive: true, force: true })
        return { ...r, mail: oauth.emailAddress }
    }

    for (let [name, c] of Object.entries(CASES)) {
        it(`收錄寫入槽位時於各步之後中斷, 其後之列表、切換與維持: ${name}`, async function() {
            let steps = c.points.map(([step]) => step)
            for (let i = 0; i < c.points.length; i++) {
                let [step, after, now, to, kept, end] = c.points[i]
                let label = `${name} ${step}`
                let { ops, err, mail } = await begin(c, i + 1)
                assert.deepEqual(ops, steps.slice(0, i + 1), label)
                assert.equal(err?.code, i + 1 < steps.length ? 'LOCK_LOST' : undefined, label)
                let slot = await scanSlot(slotDir())
                assert.deepEqual([state(), slotStateOf(slot, Date.now())], [after, now], label)
                let row = (await listClaude({ ...fx.opt, switchLog: false })).find((x) => x.email === 'a@x.com')
                assert.deepEqual([row.active, row.unreadable], [!(name.startsWith('別的') && i === 0), now === 'unreadable' ? kept.slice(11, -1) : undefined], label)
                assert.equal(await toA(), to, label)
                //重來一次, 改為維持
                await begin(c, i + 1)
                assert.deepEqual([await keep(mail), state()], [kept, end], label)
            }
        })
    }

    it('再收錄一次即重建: 任一中斷點之後皆為完整之槽位, 被取代之他人憑證已於移走之前備份', async function() {
        for (let [name, c] of Object.entries(CASES)) {
            for (let i = 0; i < c.points.length; i++) {
                let { mail } = await begin(c, i + 1)
                let r = await captureClaude({ ...fx.opt, switchLog: false, funGetQuota: ask(mail) })
                assert.deepEqual([r.email, state().replace(/keep$/, 'capture')], ['a@x.com', `a9|${mail[0]}/a|capture`], `${name} ${i}`)
                if (/別的|不知屬誰/.test(name)) {
                    let dir = path.join(p.slotsRoot, '_backup')
                    let tags = fs.readdirSync(dir).filter((n) => n.startsWith('replaced-credentials.json.')).map((n) => tagOf(read(path.join(dir, n))))
                    assert.deepEqual(tags, ['z'], `${name} ${i}`)
                }
            }
        }
    })

    it('以新登入覆寫別的帳號之槽位: 同一次序, 任一步之後中斷皆不成為可切換而憑證與帳號資訊不屬同一帳號之槽位; 暫存資料夾之位置帶於錯誤', async function() {
        let login = () => saveLogin({ slotsRoot: p.slotsRoot, credText: cred('a9', { accountUuid: undefined }), oauthAccount: profile('a'), staging: 'STAGING' })
        for (let [i, after, now] of [[1, '-|a/z|login', 'relogin'], [2, '-|a/a|login', 'relogin'], [3, 'a9|a/a|login', 'usable']]) {
            fs.rmSync(p.slotsRoot, { recursive: true, force: true })
            putSlot('z', { emailAddress: 'a@x.com', accountUuid: 'uuid-z' })
            let { ops, err } = await run(login, i)
            fs.rmSync(lockDir(), { recursive: true, force: true })
            assert.deepEqual([ops.length, err.code, err.staging, state(), slotStateOf(await scanSlot(slotDir()), Date.now())], [i, 'LOCK_LOST', 'STAGING', after, now], String(i))
        }
    })

    it('別的帳號之憑證移不走者(他方占用): 不寫入任何檔即拒絕, 槽位維持原狀', async function() {
        fx.putSlot('c')
        putSlot('z', { emailAddress: 'a@x.com', accountUuid: 'uuid-z' })
        putLive('a9', profile('a'))
        let real = stub(fs, 'unlinkSync', (fp) => {
            if (String(fp) === slotFp('.credentials.json')) {
                throw Object.assign(new Error('EBUSY: SENTINEL-PATH'), { code: 'EBUSY' })
            }
            return real(fp)
        })
        await assert.rejects(captureClaude({ ...fx.opt, funGetQuota: ask('a@x.com') }), { code: 'EBUSY', message: 'can not remove .credentials.json' })
        assert.equal(state(), 'z|a/z|login')
    })
})
