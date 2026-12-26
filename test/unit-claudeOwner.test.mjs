import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import assert from 'assert/strict'
import { mock } from 'node:test'
import { spawnSync } from 'child_process'
import WManageAi from '../src/WManageAi.mjs'
import { getClaudePaths } from '../src/claudePaths.mjs'
import { writeSlot } from '../src/claudeStore.mjs'
import { createFixture, cred, profile, win, recorder } from './tools/claudeFixture.mjs'
import { sysErr, createStubs } from './tools/faultFixture.mjs'


//未完成切換之標記與使用中憑證屬於哪個帳號之認定(R16): 憑證不帶accountUuid、切換停在兩份檔之間、其後權杖又被換發者, 不得寫進先前帳號之槽位
//全程用假憑證與暫存資料夾; 各憑證以標籤辨識(refreshToken為fake-rt-<標籤>), 標籤首字母即其帳號


let { switchClaude, listClaude, captureClaude, getActiveClaude, rotateClaude, startRotateClaude } = WManageAi

//guessed, 離線無從分辨而認定為who時之警告: 列出三種可能, 及認錯時之處置todo: 切換所發者(標記已移除)為自_backup還原或重新登入, 收錄所發者(標記仍在)為先切換一次再重新登入並收錄
let TODO_SWITCH = 'If they belong to another account than the one above: when neither of the two accounts is active now, copy the former over .credentials.json in the slot of the account they belong to and the latter back to the slot of the account above (in case 3 the latter may be an old token that no longer works: do not copy it back, sign in to the account above again with claudeLogin instead); otherwise sign in to both accounts again, the active one in Claude Code and the other with claudeLogin'
let TODO_CAPTURE = 'That switch is still recorded as unfinished (claudeCapture does not settle it), so first run claudeSwitch (switchClaude in the API) once, to any account. If the credentials belong to another account than the one above, then sign in to both accounts again: the one you want to use in Claude Code, followed by claudeCapture, and the other one with claudeLogin. For the switch, one of these two accounts is the best choice: signing in to another account in Claude Code marks the account that was active as possibly stale'
let guessed = (who, todo) => `the last switch did not finish and the live credentials can not be told apart offline, so they were taken as ${who}. Three cases are possible: 1. the switch stopped after the new credentials were written: they belong to the account it was switching to; 2. it stopped before that: they belong to the previous account; 3. you signed in again in the meantime: they belong to the account you signed in with. Both the live credentials (credentials.json.<time>.bak) and the slot content they replaced (slot-credentials.json.<time>.bak) were kept in the _backup folder of the slots root. ${todo}`
let GUESSED = guessed('the account it was switching to', TODO_SWITCH)
let GUESSED_PROFILE = guessed('the account in the global config', TODO_SWITCH)
let CAPTURED = guessed('the account it was switching to', TODO_CAPTURE)
let CAPTURED_PROFILE = guessed('the account in the global config', TODO_CAPTURE)
let REWRITTEN = 'global config oauthAccount was not the active account, rewritten'
let PENDING = 'the last switch did not finish, switch to an account by hand to finish it'

let fx = null
let { stub, restore } = createStubs()

let credPath = (o = fx.opt) => path.join(o.configDir, '.credentials.json')
let read = (fp) => fs.readFileSync(fp, 'utf8')
let readJ = (fp) => JSON.parse(read(fp))
let tagOf = (text) => JSON.parse(text).claudeAiOauth.refreshToken.replace('fake-rt-', '')

//mk, 不帶accountUuid之憑證(uuid給了才帶)
let mk = (tag, uuid) => cred(tag, { accountUuid: uuid })
let putCred = (tag, uuid) => fs.writeFileSync(credPath(), mk(tag, uuid))
let putGc = (n, o = fx.opt) => fs.writeFileSync(o.globalConfigPath, JSON.stringify({ k: 1, oauthAccount: profile(n) }, null, 2))

let slotFile = (n, name) => path.join(fx.opt.slotsRoot, `${n}@x.com`, name)
let backups = (prefix) => {
    let d = path.join(fx.opt.slotsRoot, '_backup')
    return fs.existsSync(d) ? fs.readdirSync(d).filter((n) => n.startsWith(`${prefix}.`)).sort().map((n) => tagOf(read(path.join(d, n)))) : []
}
let markers = () => fs.readdirSync(fx.opt.slotsRoot).filter((n) => n.startsWith('_switching'))
let markerPath = () => path.join(fx.opt.slotsRoot, markers()[0])
let logLines = () => read(path.join(fx.opt.slotsRoot, '_switch.log')).split('\n').filter((x) => x !== '').map((x) => x.replace(/^.*?\[pid \d+\] /, ''))

//snap, 兩份使用中之檔與各槽位之狀態: 憑證標籤、全域設定之帳號、a與b與c槽位之憑證標籤與帳號
let snap = () => {
    let slot = (n) => `${tagOf(read(slotFile(n, '.credentials.json')))}/${readJ(slotFile(n, '.claude.json')).oauthAccount.emailAddress[0]}`
    return `${tagOf(read(credPath()))} ${readJ(fx.opt.globalConfigPath).oauthAccount.emailAddress[0]} | ${['a', 'b', 'c'].map(slot).join(' ')}`
}

let rowsText = async () => (await listClaude(fx.opt)).map((r) => `${r.email[0]}${r.active ? '*' : ''}${r.switchable ? '' : '-'}${r.stale === true ? '!' : ''}`).join(' ')

//onRename, 於原子寫入之就位(改名至目標)前執行; 拋錯即該次就位失敗
let onRename = (before, after = () => {}) => {
    let real = stub(fs, 'renameSync', (a, b) => {
        before(path.resolve(b))
        real(a, b)
        after(path.resolve(b))
    })
}

//backupPath, 某類備份中最新一份之路徑
let backupPath = (prefix) => {
    let d = path.join(fx.opt.slotsRoot, '_backup')
    return path.join(d, fs.readdirSync(d).filter((n) => n.startsWith(`${prefix}.`)).sort().at(-1))
}

//seedLater, 造n份檔名時間在未來之既有備份(即其後時鐘回調), 標籤為<tag>1起(由舊至新)
let seedLater = (prefix, tag, n) => {
    let dir = path.join(fx.opt.slotsRoot, '_backup')
    fs.mkdirSync(dir, { recursive: true })
    for (let i = 1; i <= n; i++) {
        fs.writeFileSync(path.join(dir, `${prefix}.${new Date(Date.now() + 3600000 + i * 1000).toISOString().replace(/[:.]/g, '-')}.bak`), mk(`${tag}${i}`))
    }
}

//blockRecord, 使使用中帳號之紀錄存在而讀不到(被他方占用)
let blockRecord = () => {
    let real = stub(fs, 'readFileSync', (f, ...a) => {
        if (path.resolve(String(f)) === recordFp()) {
            throw sysErr('EBUSY')
        }
        return real(f, ...a)
    })
}

//isMarkerPath, 是否為標記檔之路徑
let isMarkerPath = (b) => path.basename(b).startsWith('_switching-')

//failGc, 使寫入全域設定失敗; undo為false者還原憑證亦失敗(第2次寫入憑證檔起); 用不屬占用類之代碼, 不經重試之等候
let failGc = (undo) => {
    let n = 0
    onRename((b) => {
        if (b === path.resolve(fx.opt.globalConfigPath) || (!undo && b === path.resolve(credPath()) && ++n > 1)) {
            throw sysErr('ENOSPC')
        }
    })
}

//login, 模擬以claudeLogin重新登入n(同其最後一步: 以登入所得之憑證重寫槽位)
let login = (n, tag, uuid) => writeSlot(path.dirname(slotFile(n, 'meta.json')), { credText: mk(tag, uuid), oauthAccount: profile(n), source: 'login' })

//signIn, 模擬於Claude Code以n登入: 使用中之兩份檔皆換掉
let signIn = (n, tag, uuid) => {
    putCred(tag, uuid)
    putGc(n)
}

//records, 使用中帳號紀錄之檔; editRecord, 改寫本憑證檔之紀錄(fun收原紀錄, 回傳新者)
let recordFp = () => path.join(fx.opt.slotsRoot, '_active.json')
let editRecord = (fun) => fs.writeFileSync(recordFp(), JSON.stringify(Object.fromEntries(Object.entries(readJ(recordFp())).map(([k, r]) => [k, fun(r)]))))

//keepMarker, 使標記移除不了(不屬占用類之代碼, 不經重試之等候); 寫入時之暫存檔照常可刪
let keepMarker = () => {
    let real = stub(fs, 'unlinkSync', (f) => {
        if (isMarkerPath(String(f)) && String(f).endsWith('.json')) {
            throw sysErr('EROFS')
        }
        return real(f)
    })
}

//cut, 由套件自身造出未完成之切換: 憑證已換為to、全域設定仍為原帳號
let cut = async (to = 'b') => {
    failGc(false)
    await assert.rejects(switchClaude(`${to}@x.com`, fx.opt), { code: 'SWITCH_INCOMPLETE' })
    restore()
}

//kill, 以真實子行程切換至to, 於某檔就位(改名至目標)之前強制結束行程: at為'cred'(使用中憑證)、'mark'(標記之第二次寫入)或'gc'(全域設定); 其後把留下之鎖改為已逾殘留判定
let kill = (at, to = 'b') => {
    let code = `
        import fs from 'fs'
        import path from 'path'
        let [opt, at, to] = JSON.parse(process.argv[1])
        let real = fs.renameSync
        let marks = 0
        fs.renameSync = (a, b) => {
            let k = path.resolve(b) === path.resolve(opt.globalConfigPath) ? 'gc' : (path.resolve(b) === path.resolve(opt.configDir, '.credentials.json') ? 'cred' : (path.basename(b).startsWith('_switching-') && ++marks === 2 ? 'mark' : ''))
            return k === at ? process.exit(9) : real(a, b)
        }
        let { default: w } = await import(${JSON.stringify(new URL('../src/WManageAi.mjs', import.meta.url).href)})
        await w.switchClaude(to + '@x.com', opt)
    `
    let r = spawnSync(process.execPath, ['--input-type=module', '-e', code, JSON.stringify([fx.opt, at, to])], { encoding: 'utf8', windowsHide: true })
    assert.equal(r.status, 9, r.stderr)
    let p = getClaudePaths(fx.opt)
    let locks = [path.join(p.slotsRoot, '_slots.lock'), ...[...p.credLocks, p.configLock].map((l) => l.dir)] //槽位鎖與Claude Code之四把
    assert.deepEqual(locks.map((d) => fs.existsSync(d)), [true, true, true, true, true])
    let old = new Date(Date.now() - 61000)
    for (let d of locks) {
        fs.utimesSync(d, old, old)
    }
    return locks
}

//reset, 案中回到起始狀態: a使用中, 各槽位為原內容, 無紀錄、標記與備份
let reset = () => {
    fs.rmSync(fx.opt.slotsRoot, { recursive: true, force: true })
    for (let n of ['a', 'b', 'c']) {
        fx.putSlot(n, { accountUuid: undefined })
    }
    putCred('a1')
    putGc('a')
}


describe('unit-claudeOwner', function() {
    this.timeout(60000)

    beforeEach(function() {
        fx = createFixture('owner')
        for (let n of ['a', 'b', 'c']) {
            fx.putSlot(n, { accountUuid: undefined })
        }
        fs.mkdirSync(fx.opt.configDir, { recursive: true })
        putCred('a1')
        putGc('a')
    })

    afterEach(function() {
        restore()
        fx.cleanup()
    })


    describe('標記', function() {

        it('寫入目標憑證之前即已留下, 內容恰為from、to、at、record(當時使用中帳號紀錄之識別)、wrote(false, 不含權杖), 檔名底線開頭; 憑證寫妥後、全域設定寫入前改為wrote: true, 其餘不變; 全域設定寫妥後移除, 不列為槽位', async function() {
            await listClaude(fx.opt) //先建立使用中帳號之紀錄
            let id = Object.values(readJ(recordFp()))[0].id
            assert.match(id, /^[0-9A-Za-z]{16}$/)
            let seen = []
            onRename((b) => {
                if (b === path.resolve(credPath()) || b === path.resolve(fx.opt.globalConfigPath)) {
                    seen.push(markers().map((n) => read(path.join(fx.opt.slotsRoot, n))))
                }
            }, (b) => {
                if (b === path.resolve(fx.opt.globalConfigPath)) {
                    seen.push(markers().length)
                }
            })
            let r = await switchClaude('B@X.com', fx.opt)
            restore()
            assert.deepEqual(r, { from: 'a@x.com', to: 'b@x.com', already: false, changed: false, warnings: [] })
            assert.equal(seen.length, 3)
            let m = JSON.parse(seen[0][0])
            assert.deepEqual([seen[0].length, Object.keys(m), m.from, m.to, m.record, m.wrote], [1, ['from', 'to', 'at', 'record', 'wrote'], 'a@x.com', 'b@x.com', id, false])
            assert.deepEqual([seen[1].length, JSON.parse(seen[1][0])], [1, { ...m, wrote: true }])
            assert.ok(Math.abs(Date.now() - Date.parse(m.at)) < 60000, m.at)
            assert.ok(!/fake-/.test(seen[0][0]))
            assert.equal(seen[2], 1, '全域設定就位時標記仍在')
            assert.deepEqual(markers(), [])
            assert.equal(snap(), 'b b | a1/a b/b c/c')
            let rec = Object.values(readJ(recordFp()))[0]
            assert.deepEqual([rec.email, /^[0-9A-Za-z]{16}$/.test(rec.id), rec.id === id], ['b@x.com', true, false], '紀錄每次更新即換識別')
        })

        it('寫不進去: 不切換, 訊息固定並保留系統錯誤代碼, 使用中之兩份檔不變; 排除後可正常切換', async function() {
            onRename((b) => {
                if (path.basename(b).startsWith('_switching-')) {
                    throw sysErr('ENOSPC')
                }
            })
            let before = [read(credPath()), read(fx.opt.globalConfigPath)]
            await assert.rejects(switchClaude('b@x.com', fx.opt), (err) => err.message === 'can not write the switch marker, nothing was switched' && err.code === 'ENOSPC')
            restore()
            assert.deepEqual([read(credPath()), read(fx.opt.globalConfigPath), markers()], [...before, []])
            assert.deepEqual(logLines().slice(-2), ['步驟3 留下未完成切換之標記: 失敗 (Error ENOSPC)', '切換結束: 失敗'])
            assert.deepEqual((await switchClaude('b@x.com', fx.opt)).warnings, [])
        })

        it('憑證寫入失敗, 或全域設定寫入失敗而憑證已還原: 標記移除; 還原亦失敗者留下', async function() {
            onRename((b) => {
                if (b === path.resolve(credPath())) {
                    throw sysErr('ENOSPC')
                }
            })
            await assert.rejects(switchClaude('b@x.com', fx.opt), { code: 'ENOSPC' })
            restore()
            assert.deepEqual([snap(), markers()], ['a1 a | a1/a b/b c/c', []])

            failGc(true)
            await assert.rejects(switchClaude('b@x.com', fx.opt), { code: 'ENOSPC' })
            restore()
            assert.deepEqual([snap(), markers()], ['a1 a | a1/a b/b c/c', []])

            await cut()
            assert.equal(snap(), 'b a | a1/a b/b c/c')
            assert.match(markers().join(), /^_switching-[0-9a-f]{12}\.json$/)
        })

        it('持鎖期間鎖被他方接手而他方已留下自己之標記(於本次留下標記之前或之後): 以LOCK_LOST拒絕, 使用中之兩份檔不變, 不覆寫亦不移除他方之標記', async function() {
            await cut()
            let fp = markerPath()
            let lock = getClaudePaths(fx.opt).credLocks[0].dir
            let other = JSON.stringify({ from: 'a@x.com', to: 'c@x.com', at: new Date(0).toISOString() })
            let takeOver = () => {
                fs.rmSync(lock, { recursive: true })
                fs.mkdirSync(lock)
                fs.utimesSync(lock, new Date(), new Date(Date.now() + 5000)) //與持有者所設不同之時間
                fs.writeFileSync(fp, other)
            }
            let isBackup = (b) => path.basename(b).startsWith('claude.json.')
            for (let hooks of [
                [() => {}, (b) => isBackup(b) && takeOver()],
                [() => {}, (b) => b === path.resolve(fp) && takeOver()],
            ]) {
                fs.rmSync(fp, { force: true })
                putCred('a1')
                onRename(...hooks)
                await assert.rejects(switchClaude('b@x.com', fx.opt), { code: 'LOCK_LOST' })
                restore()
                assert.deepEqual([snap(), read(fp)], ['a1 a | a1/a b/b c/c', other])
                fs.rmSync(lock, { recursive: true })
            }
        })

        it('憑證寫妥後、更新標記之前鎖被他方接手而他方已留下自己之標記: 不覆寫他方之標記; 憑證鎖仍在者還原使用中憑證, 否則為SWITCH_INCOMPLETE', async function() {
            let p = getClaudePaths(fx.opt)
            let other = JSON.stringify({ from: 'a@x.com', to: 'c@x.com', at: new Date(0).toISOString(), wrote: false })
            for (let [lock, code, live] of [[p.configLock.dir, 'LOCK_LOST', 'a1 a'], [p.credLocks[0].dir, 'SWITCH_INCOMPLETE', 'b a']]) {
                reset()
                let done = false
                onRename(() => {}, (b) => {
                    if (!done && b === path.resolve(credPath())) {
                        done = true
                        fs.rmSync(lock, { recursive: true })
                        fs.mkdirSync(lock)
                        fs.utimesSync(lock, new Date(), new Date(Date.now() + 5000)) //與持有者所設不同之時間
                        fs.writeFileSync(markerPath(), other)
                    }
                })
                await assert.rejects(switchClaude('b@x.com', fx.opt), (err) => (err.code === code && (err.cause ?? err).code === 'LOCK_LOST'), code)
                restore()
                assert.deepEqual([snap(), read(markerPath())], [`${live} | a1/a b/b c/c`, other], code)
                fs.rmSync(lock, { recursive: true })
            }
        })

        it('行程於兩份檔之間被強制結束: 標記與四個鎖皆留下; 逾殘留判定後再切換一次即修復, 其後不留標記與鎖', async function() {
            let locks = kill('gc')
            assert.deepEqual([snap(), markers().length, readJ(markerPath()).wrote], ['b a | a1/a b/b c/c', 1, true])
            putCred('b1')
            assert.equal((await switchClaude('b@x.com', fx.opt)).already, true)
            assert.deepEqual([snap(), markers(), locks.filter((d) => fs.existsSync(d))], ['b1 b | a1/a b1/b c/c', [], []])
        })

        it('憑證寫妥後標記改寫不了: 還原使用中憑證(原無此檔者移除)並以原錯誤拒絕, 不寫全域設定; 標記移除, 動工前即有未完成之切換者改回其標記', async function() {
            //failMark, 使標記之第2次(憑證寫妥後)寫入失敗
            let failMark = () => {
                let n = 0
                onRename((b) => {
                    if (isMarkerPath(b) && ++n === 2) {
                        assert.equal(tagOf(read(credPath())), 'c', '此時目標憑證已寫妥')
                        throw sysErr('ENOSPC')
                    }
                })
            }
            let run = async () => {
                failMark()
                await assert.rejects(switchClaude('c@x.com', fx.opt), { message: 'can not write the switch marker, nothing was switched', code: 'ENOSPC' })
                restore()
            }
            await run()
            assert.deepEqual([snap(), markers()], ['a1 a | a1/a b/b c/c', []])
            assert.deepEqual(logLines().slice(-3), ['步驟3 更新未完成切換之標記: 失敗 (Error ENOSPC)', '還原使用中憑證: 成功(已還原為切換前之內容)', '切換結束: 失敗'])

            fs.rmSync(credPath())
            await run()
            assert.deepEqual([fs.existsSync(credPath()), markers()], [false, []])

            putCred('a1')
            await cut()
            let before = read(markerPath())
            await run()
            assert.deepEqual([snap(), read(markerPath())], ['b a | a1/a b/b c/c', before])
        })

        it('標記改寫不了而憑證亦還原不了: 以SWITCH_INCOMPLETE拒絕, 並再試一次改寫; 改成者其後認得出目標帳號, 仍改不了者依全域設定認定而有備份與警告', async function() {
            for (let [times, wrote, slots, warnings, kept] of [
                [1, true, 'a1/a b1/b c/c', [GUESSED, REWRITTEN], [['b1'], ['b']]],
                [Infinity, false, 'b1/a b/b c/c', [GUESSED_PROFILE], [['b1'], ['a1']]],
            ]) {
                reset()
                let [creds, marks] = [0, 0]
                onRename((b) => {
                    let isCred = path.resolve(b) === path.resolve(credPath())
                    if ((isCred && ++creds > 1) || (isMarkerPath(b) && ++marks > 1 && marks <= 1 + times)) {
                        throw sysErr('ENOSPC')
                    }
                })
                await assert.rejects(switchClaude('b@x.com', fx.opt), { code: 'SWITCH_INCOMPLETE' })
                restore()
                assert.deepEqual([snap(), readJ(markerPath()).wrote], ['b a | a1/a b/b c/c', wrote])
                putCred('b1')
                let r = await switchClaude('b@x.com', fx.opt)
                assert.deepEqual([r.warnings, snap().split(' | ')[1]], [warnings, slots])
                assert.deepEqual([backups('credentials.json'), backups('slot-credentials.json')], kept)
            }
        })
    })


    describe('寫入全域設定失敗而使用中憑證已還原, 標記卻移除不了', function() {

        let KEPT = '警告: switch marker of this failed switch not removed (code EROFS), automatic rotation stays paused until the next switch by hand'

        //fail, 造出該狀態; writable為false者標記亦改寫不了(第3次寫入: 前兩次為留下與改為wrote: true)
        let fail = async (writable = true) => {
            reset()
            let marks = 0
            onRename((b) => {
                if (b === path.resolve(fx.opt.globalConfigPath) || (isMarkerPath(b) && ++marks > 2 && !writable)) {
                    throw sysErr('ENOSPC')
                }
            })
            keepMarker()
            await assert.rejects(switchClaude('b@x.com', fx.opt), { code: 'ENOSPC' })
            restore()
            assert.deepEqual([snap(), markers().length, readJ(markerPath()).wrote], ['a1 a | a1/a b/b c/c', 1, !writable])
        }

        it('標記改回wrote: false, 其餘不變; 日誌如實寫明自動輪換暫停至下次手動切換(不稱下次再移除)', async function() {
            for (let writable of [true, false]) {
                await fail(writable)
                assert.deepEqual(logLines().filter((s) => /^(警告|步驟4|還原|切換結束)/.test(s)), [KEPT, '步驟4 寫入全域設定之oauthAccount: 失敗 (Error ENOSPC)', '還原使用中憑證: 成功(已還原為切換前之內容)', '切換結束: 失敗'], String(writable))
                let m = readJ(markerPath())
                assert.deepEqual([Object.keys(m), m.from, m.to, m.record], [['from', 'to', 'at', 'record', 'wrote'], 'a@x.com', 'b@x.com', Object.values(readJ(recordFp()))[0].id])
                let rotate = async () => (await rotateClaude({ ...fx.opt, funGetQuota: fx.quota({ a: [win(1)], b: [win(1)], c: [win(1)] }) })).action
                await listClaude(fx.opt)
                assert.deepEqual([await rotate(), markers().length], ['switch-incomplete', 1])
                await switchClaude('a@x.com', fx.opt)
                assert.deepEqual([await rotate(), markers()], ['keep', []])
            }
        })

        it('其後先前帳號換發: 屬先前帳號, 不寫進目標帳號之槽位(不帶accountUuid者備份並警告)', async function() {
            for (let uuid of [undefined, 'uuid-a']) {
                for (let to of ['c', 'b']) {
                    let label = `${uuid} ${to}`
                    await fail()
                    putCred('a2', uuid)
                    assert.deepEqual([await getActiveClaude(fx.opt), await rowsText()], ['a@x.com', 'a*- b c'], label)
                    let r = await switchClaude(`${to}@x.com`, fx.opt)
                    assert.deepEqual([r.from, r.warnings, snap(), markers()], ['a@x.com', uuid ? [] : [GUESSED_PROFILE], `${to} ${to} | a2/a b/b c/c`, []], label)
                }
            }
        })

        it('其後以第三個帳號或目標帳號重新登入: 標記作廢並移除, 被切離者為先前帳號(標記過期), 目標帳號之槽位不標記', async function() {
            for (let n of ['c', 'b']) {
                for (let uuid of [undefined, `uuid-${n}`]) {
                    let label = `${n} ${uuid}`
                    await fail()
                    putCred('a2', uuid && 'uuid-a')
                    signIn(n, `${n}9`, uuid)
                    assert.deepEqual([await rowsText(), await getActiveClaude(fx.opt), markers()], [n === 'c' ? 'a-! b c*-' : 'a-! b*- c', `${n}@x.com`, []], label)
                    let to = n === 'c' ? 'b' : 'c'
                    let r = await switchClaude(`${to}@x.com`, fx.opt)
                    assert.deepEqual([r.from, r.warnings, snap()], [`${n}@x.com`, [], n === 'c' ? 'b b | a1/a b/b c9/c' : 'c c | a1/a b9/b c/c'], label)
                    await assert.rejects(switchClaude('a@x.com', fx.opt), { code: 'SLOT_STALE' }, label)
                }
            }
        })

        it('動工前即有未完成之切換而改不回原有之標記: 不改寫為wrote: false, 日誌同上', async function() {
            await cut()
            putCred('b1')
            let marks = 0
            onRename((b) => {
                if (b === path.resolve(fx.opt.globalConfigPath) || (isMarkerPath(b) && ++marks > 2)) {
                    throw sysErr('EROFS')
                }
            })
            await assert.rejects(switchClaude('c@x.com', fx.opt), { code: 'EROFS' })
            restore()
            assert.equal(marks, 3)
            assert.deepEqual([snap(), readJ(markerPath()).to, logLines().filter((s) => s === KEPT).length], ['b1 a | a1/a b1/b c/c', 'c@x.com', 1])
            assert.deepEqual([(await switchClaude('a@x.com', fx.opt)).from, snap()], ['b@x.com', 'a1 a | a1/a b1/b c/c'], '尚未換發者以原文認出')
        })
    })


    describe('停在寫入目標憑證之前(標記之wrote為false, 兩份檔未動)', function() {

        //stop, 停在該處, 其後使用中憑證換為tag(uuid給了才帶)、全域設定換為n
        let stop = (tag, uuid, n = 'a') => {
            reset()
            kill('cred')
            assert.deepEqual([snap(), readJ(markerPath()).wrote], ['a1 a | a1/a b/b c/c', false])
            putCred(tag, uuid)
            putGc(n)
        }

        it('先前帳號其後換發: 屬先前帳號, 不寫進標記之目標帳號; 不帶accountUuid者備份並警告; 切換至第三個帳號、標記之目標帳號或先前帳號皆同, 標記移除, 無槽位標記過期', async function() {
            for (let uuid of [undefined, 'uuid-a']) {
                for (let [to, live] of [['c', 'c c'], ['b', 'b b'], ['a', 'a2 a']]) {
                    let label = `${to} ${uuid}`
                    stop('a2', uuid)
                    assert.deepEqual([await getActiveClaude(fx.opt), await rowsText()], ['a@x.com', 'a*- b c'], label)
                    let r = await switchClaude(`${to}@x.com`, fx.opt)
                    assert.deepEqual([r.from, r.already, r.warnings], ['a@x.com', to === 'a', uuid ? [] : [GUESSED_PROFILE]], label)
                    assert.equal(snap(), `${live} | a2/a b/b c/c`, label)
                    assert.deepEqual([backups('credentials.json'), backups('slot-credentials.json')], uuid ? [[], []] : [['a2'], ['a1']], label)
                    assert.deepEqual([markers(), (await listClaude(fx.opt)).filter((x) => x.stale).length], [[], 0], label)
                }
            }
        })

        it('先前帳號其後換發而收錄: 存入先前帳號之槽位, 標記仍在', async function() {
            stop('a2')
            let r = await captureClaude(fx.opt)
            assert.deepEqual([r.email, r.warnings, snap(), markers().length], ['a@x.com', [CAPTURED_PROFILE], 'a2 a | a2/a b/b c/c', 1])
        })

        it('先前帳號之槽位已不存在: 切換與收錄皆存成該帳號之槽位; 只備份使用中憑證並警告', async function() {
            for (let [run, warning] of [[() => switchClaude('c@x.com', fx.opt), GUESSED_PROFILE], [() => captureClaude(fx.opt), CAPTURED_PROFILE]]) {
                stop('a2')
                fs.rmSync(path.dirname(slotFile('a', 'meta.json')), { recursive: true })
                let r = await run()
                assert.equal(r.warnings[0], warning)
                assert.deepEqual([snap().split(' | ')[1], backups('credentials.json'), backups('slot-credentials.json')], ['a2/a b/b c/c', ['a2'], []])
            }
        })

        it('其後以標記之目標帳號重新登入: 標記作廢並移除, 新權杖屬目標帳號; 先前帳號係由外部切離, 標記過期(不因標記而豁免)', async function() {
            for (let uuid of [undefined, 'uuid-b']) {
                stop('b1', uuid, 'b')
                assert.deepEqual([await getActiveClaude(fx.opt), await rowsText(), markers()], ['b@x.com', 'a-! b*- c', []], String(uuid))
                let r = await switchClaude('c@x.com', fx.opt)
                assert.deepEqual([r.from, r.warnings, snap()], ['b@x.com', [], 'c c | a1/a b1/b c/c'], String(uuid))
            }
        })

        it('其後以同一email而accountUuid不同之帳號重新登入, 再切換至該email: 不補寫全域設定, 紀錄為使用中之帳號識別, 其後不當成外部切換', async function() {
            stop('a2')
            let gc = { k: 1, oauthAccount: { emailAddress: 'a@x.com', accountUuid: 'uuid-new' } }
            fs.writeFileSync(fx.opt.globalConfigPath, JSON.stringify(gc))
            let r = await switchClaude('a@x.com', fx.opt)
            assert.deepEqual([r.already, r.warnings, readJ(fx.opt.globalConfigPath), markers()], [true, [GUESSED_PROFILE, 'live account was not in slots, saved it automatically'], gc, []])
            assert.deepEqual([backups('credentials.json'), backups('slot-credentials.json')], [['a2'], ['a1']]) //夾內為另一帳號之憑證, 照警告所寫備份
            assert.deepEqual([Object.values(readJ(path.join(fx.opt.slotsRoot, '_active.json'))).map((x) => x.accountUuid), await rowsText()], [['uuid-new'], 'a*- b c'])
        })

        it('自動輪換同樣不猜測', async function() {
            stop('a2')
            let r = await rotateClaude({ ...fx.opt, funGetQuota: fx.quota({ a: [win(100)], b: [win(1)], c: [win(1)] }) })
            assert.deepEqual([r.action, r.reason, snap()], ['switch-incomplete', PENDING, 'a2 a | a1/a b/b c/c'])
        })
    })


    describe('認定', function() {

        it('不帶accountUuid而權杖於中止後已換發: 認定為標記之目標帳號, 不寫進先前帳號之槽位; 再切換目標一次即修復, 先前帳號仍可切回', async function() {
            await cut()
            putCred('b1')
            let r = await switchClaude('b@x.com', fx.opt)
            assert.deepEqual(r, { from: 'b@x.com', to: 'b@x.com', already: true, changed: false, warnings: [GUESSED, REWRITTEN] })
            assert.equal(snap(), 'b1 b | a1/a b1/b c/c')
            assert.deepEqual([backups('credentials.json'), backups('slot-credentials.json')], [['b1'], ['b']], '使用中憑證與槽位原有者各備份一份')
            assert.deepEqual(markers(), [])
            assert.equal(await rowsText(), 'a b*- c')
            assert.deepEqual((await switchClaude('a@x.com', fx.opt)).warnings, [])
            assert.equal(snap(), 'a1 a | a1/a b1/b c/c')
        })

        it('未完成期間不判定外部切換: 使用中帳號之紀錄已不存在者, 列表不以先前帳號重建紀錄, 修復後先前帳號仍不標記過期', async function() {
            await cut()
            putCred('b1')
            let fp = path.join(fx.opt.slotsRoot, '_active.json')
            fs.rmSync(fp)
            await listClaude(fx.opt)
            assert.equal(fs.existsSync(fp), false)
            assert.deepEqual((await switchClaude('b@x.com', fx.opt)).warnings, [GUESSED, REWRITTEN])
            assert.deepEqual([Object.values(readJ(fp)).map((x) => x.email), await rowsText()], [['b@x.com'], 'a b*- c'])
        })

        it('同狀態直接切換至第三個帳號, 或切回先前帳號: 換發之權杖存回標記之目標帳號, 先前帳號之槽位不變', async function() {
            for (let to of ['c', 'a']) {
                await cut()
                putCred('b1')
                let r = await switchClaude(`${to}@x.com`, fx.opt)
                assert.deepEqual([r.from, r.already, r.warnings], ['b@x.com', false, [GUESSED]], to)
                assert.equal(snap(), to === 'c' ? 'c c | a1/a b1/b c/c' : 'a1 a | a1/a b1/b c/c', to)
                assert.deepEqual(markers(), [])
                assert.equal(await rowsText(), to === 'c' ? 'a b c*-' : 'a*- b c', to)
                //下一輪之前置
                fs.rmSync(path.join(fx.opt.slotsRoot, '_active.json'))
                fs.writeFileSync(slotFile('b', '.credentials.json'), mk('b'))
                putCred('a1')
                putGc('a')
            }
        })

        it('使用者恰於此狀態以先前帳號重新登入(離線無從分辨): 新登入之權杖與目標帳號原有之權杖皆在備份內; 備份各只留最近5份', async function() {
            let dir = path.join(fx.opt.slotsRoot, '_backup')
            fs.mkdirSync(dir, { recursive: true })
            for (let i = 1; i <= 6; i++) {
                fs.writeFileSync(path.join(dir, `credentials.json.2000-01-0${i}.bak`), mk(`o${i}`))
                fs.writeFileSync(path.join(dir, `slot-credentials.json.2000-01-0${i}.bak`), mk(`s${i}`))
            }
            await cut()
            putCred('a2')
            let r = await switchClaude('c@x.com', fx.opt)
            assert.deepEqual([r.from, r.warnings], ['b@x.com', [GUESSED]])
            assert.deepEqual(backups('credentials.json'), ['o3', 'o4', 'o5', 'o6', 'a2'])
            assert.deepEqual(backups('slot-credentials.json'), ['s3', 's4', 's5', 's6', 'b'])
            assert.equal(snap(), 'c c | a1/a a2/b c/c')

            //依警告所述還原: 使用中憑證之備份蓋回其所屬帳號之槽位, 被取代之槽位內容放回所認定帳號之槽位
            fs.copyFileSync(backupPath('credentials.json'), slotFile('a', '.credentials.json'))
            fs.copyFileSync(backupPath('slot-credentials.json'), slotFile('b', '.credentials.json'))
            assert.deepEqual([(await switchClaude('a@x.com', fx.opt)).warnings, snap()], [[], 'a2 a | a2/a b/b c/c'])
        })

        it('依警告處置而其間曾重新登入者: 所認定帳號之備份為已失效之舊權杖, 不放回而另以claudeLogin重新登入, 其後切換過去裝入者為新權杖', async function() {
            await cut()
            putCred('b1') //目標帳號b先換發(備份內之b已失效), 其後以先前帳號a重新登入
            signIn('a', 'a2')
            assert.deepEqual((await switchClaude('c@x.com', fx.opt)).warnings, [GUESSED])
            assert.deepEqual([backups('credentials.json'), backups('slot-credentials.json')], [['a2'], ['b']])
            fs.copyFileSync(backupPath('credentials.json'), slotFile('a', '.credentials.json'))
            login('b', 'b9')
            assert.deepEqual([(await switchClaude('b@x.com', fx.opt)).warnings, snap()], [[], 'b9 b | a2/a b9/b c/c'])
            assert.deepEqual([(await switchClaude('a@x.com', fx.opt)).warnings, snap()], [[], 'a2 a | a2/a b9/b c/c'])
        })

        it('既有5份備份之檔名時間皆在未來(其後時鐘回調): 剛寫入者仍在, 其餘依時間由舊者刪起, 合計5份; 切換與收錄之猜測、全域設定之備份皆同', async function() {
            for (let act of [() => switchClaude('c@x.com', fx.opt), () => captureClaude(fx.opt)]) {
                reset()
                await cut()
                fs.rmSync(path.join(fx.opt.slotsRoot, '_backup'), { recursive: true })
                putCred('b1')
                seedLater('credentials.json', 'x', 5)
                seedLater('slot-credentials.json', 'y', 5)
                seedLater('claude.json', 'z', 5)
                let r = await act()
                assert.match(r.warnings[0], /were kept in the _backup folder/)
                //排序依檔名之時間, 故剛寫入者排在最前
                assert.deepEqual(backups('credentials.json'), ['b1', 'x2', 'x3', 'x4', 'x5'])
                assert.deepEqual(backups('slot-credentials.json'), ['b', 'y2', 'y3', 'y4', 'y5'])
                let gcs = fs.readdirSync(path.join(fx.opt.slotsRoot, '_backup')).filter((n) => n.startsWith('claude.json.')).sort().map((n) => read(path.join(fx.opt.slotsRoot, '_backup', n)))
                assert.equal(gcs.length, 5)
                if (r.to) {
                    assert.equal(JSON.parse(gcs[0]).oauthAccount.emailAddress, 'a@x.com', '剛寫入之全域設定原文')
                    assert.deepEqual(gcs.slice(1).map(tagOf), ['z2', 'z3', 'z4', 'z5'])
                }
            }
        })

        it('備份寫不進去: 不寫回槽位, 使用中之檔不變, 標記仍在', async function() {
            await cut()
            putCred('b1')
            onRename((b) => {
                if (path.basename(b).startsWith('slot-credentials.json.')) {
                    throw sysErr('ENOSPC')
                }
            })
            await assert.rejects(switchClaude('c@x.com', fx.opt), { code: 'ENOSPC' })
            restore()
            assert.deepEqual([snap(), markers().length], ['b1 a | a1/a b/b c/c', 1])
        })

        it('憑證帶accountUuid者以之為準, 不看標記: 換發者存回其帳號, 以先前帳號重新登入者存回先前帳號; 皆無該警告與備份', async function() {
            await cut()
            putCred('b1', 'uuid-b')
            assert.deepEqual((await switchClaude('c@x.com', fx.opt)).warnings, [])
            assert.equal(snap(), 'c c | a1/a b1/b c/c')

            fs.rmSync(path.join(fx.opt.slotsRoot, '_active.json'))
            putCred('a1')
            putGc('a')
            await cut()
            putCred('a2', 'uuid-a')
            let r = await switchClaude('b@x.com', fx.opt)
            assert.deepEqual([r.from, r.already, r.warnings], ['a@x.com', false, []])
            assert.equal(snap(), 'b1 b | a2/a b1/b c/c')
            assert.deepEqual([backups('credentials.json'), backups('slot-credentials.json')], [[], []])
        })

        it('原文與某槽位逐字相同者即該帳號, 先於標記: 尚未換發者認出目標帳號; 寫入憑證之前即中止者認出先前帳號', async function() {
            await cut()
            assert.equal(await rowsText(), 'a b*- c')
            let [name, marker] = [markerPath(), read(markerPath())]
            let r1 = await switchClaude('b@x.com', fx.opt)
            assert.deepEqual([r1.from, r1.warnings], ['b@x.com', [REWRITTEN]])

            fs.rmSync(path.join(fx.opt.slotsRoot, '_active.json'))
            fs.copyFileSync(slotFile('a', '.credentials.json'), credPath())
            putGc('a')
            fs.writeFileSync(name, marker)
            assert.equal(await getActiveClaude(fx.opt), 'a@x.com')
            assert.equal(await rowsText(), 'a*- b c')
            let r2 = await switchClaude('c@x.com', fx.opt)
            assert.deepEqual([r2.from, r2.warnings], ['a@x.com', []])
            assert.deepEqual([backups('credentials.json'), snap(), markers()], [[], 'c c | a1/a b/b c/c', []])
        })

        it('accountUuid已知而不屬任何槽位, 亦與標記之目標帳號不同: 認不出, 拒絕切換與收錄(兩者訊息相同), 使用中之檔與槽位不動; 拒絕之前已備份使用中之憑證, 重試不另增', async function() {
            await cut()
            putCred('z1', 'uuid-z')
            let message = 'can not identify the live account; a copy of its credentials was kept in the _backup folder of the slots root (kept-live-credentials.json.<time>.bak). First sign in to that account with claudeLogin, so that its slot holds a login of its own, and only then sign in with Claude Code again'
            await assert.rejects(switchClaude('c@x.com', fx.opt), { message })
            await assert.rejects(captureClaude(fx.opt), { message })
            assert.deepEqual([snap(), markers().length, await getActiveClaude(fx.opt), await rowsText()], ['z1 a | a1/a b/b c/c', 1, '', 'a b c'])
            assert.deepEqual(backups('kept-live-credentials.json'), ['z1'])
        })

        it('全域設定已由他方補寫為目標帳號: 標記作廢並移除, 依email認定; 先前帳號之槽位不標記過期', async function() {
            await cut()
            putCred('b1')
            putGc('b')
            assert.equal(await rowsText(), 'a b*- c')
            assert.deepEqual(markers(), [])
            assert.deepEqual((await switchClaude('c@x.com', fx.opt)).warnings, [])
            assert.equal(snap(), 'c c | a1/a b1/b c/c')
        })

        it('全域設定已改為第三個帳號(他方重新登入): 標記作廢並移除, 依email認定, 不寫進標記之目標帳號; 被切離者為標記之目標帳號, 只標記其槽位過期, 切換時剛寫回之先前帳號不標記; 目標可能過期而拒絕者, 使用中之登入已先存回', async function() {
            let left = 'account switched outside this package (was b@x.com); the slot of b@x.com may be stale: sign it in again (claudeLogin)'
            for (let uuid of [undefined, 'uuid-c']) {
                let relogin = async () => {
                    reset()
                    await cut()
                    putCred('c1', uuid)
                    putGc('c')
                }
                await relogin()
                await assert.rejects(switchClaude('b@x.com', fx.opt), { code: 'SLOT_STALE' })
                assert.deepEqual([snap(), markers(), logLines().filter((s) => s.startsWith('警告: '))], ['c1 c | a1/a b/b c1/c', [], [`警告: ${left}`]], String(uuid))
                assert.deepEqual([(await switchClaude('a@x.com', fx.opt)).warnings, snap()], [[], 'a1 a | a1/a b/b c1/c'], String(uuid))

                await relogin()
                assert.deepEqual([await rowsText(), await rowsText(), markers()], ['a b-! c*-', 'a b-! c*-', []], String(uuid))
                let r = await rotateClaude({ ...fx.opt, funGetQuota: fx.quota({ a: [win(1)], b: [win(1)], c: [win(100)] }), emails: ['c@x.com', 'b@x.com', 'a@x.com'] })
                assert.deepEqual([r.action, r.to, snap()], ['switched', 'a@x.com', 'a1 a | a1/a b/b c1/c'], String(uuid))
            }
        })

        let notRemoved = 'switch marker not removed (code EROFS), will retry next time'

        it('同上而標記移除不了: 目標帳號其後重新登入(claudeLogin)之槽位不再標記; 於偵測之前即已重新登入者亦不標記', async function() {
            let login = () => {
                fs.writeFileSync(slotFile('b', '.credentials.json'), mk('b9'))
                fs.writeFileSync(slotFile('b', 'meta.json'), JSON.stringify({ email: 'b@x.com', source: 'login', savedAt: new Date(Date.now() + 1).toISOString() }))
            }
            for (let early of [false, true]) {
                reset()
                await cut()
                keepMarker()
                putCred('c1')
                putGc('c')
                if (!early) {
                    assert.equal(await rowsText(), 'a b-! c*-')
                }
                login()
                assert.deepEqual([await rowsText(), await rowsText(), markers().length], ['a b c*-', 'a b c*-', 1], `early: ${early}`)
                restore()
            }
        })

        it('同上而當下不能判定(兩份使用中之檔不屬同一帳號, 或目標帳號之槽位標記不了): 標記仍在, 可判定後才標記其槽位並移除標記', async function() {
            for (let why of ['identity', 'meta']) {
                reset()
                await cut()
                putCred('c1', why === 'identity' ? 'uuid-x' : 'uuid-c')
                putGc('c')
                if (why === 'meta') {
                    onRename((b) => {
                        if (b === path.resolve(slotFile('b', 'meta.json'))) {
                            throw sysErr('ENOSPC')
                        }
                    })
                }
                await listClaude(fx.opt)
                assert.deepEqual([markers().length, fs.existsSync(slotFile('b', 'meta.json')) && readJ(slotFile('b', 'meta.json')).stale === true], [1, false], why)
                restore()
                putCred('c1', 'uuid-c')
                assert.deepEqual([await rowsText(), markers()], ['a b-! c*-', []], why)
            }
        })

        it('同上而使用中帳號之紀錄自留下標記起未更新過且恰為該第三個帳號(前次之紀錄未寫成): 標記過期一次即更新紀錄, 其後各次不再重複標記與記錄警告', async function() {
            await cut()
            let { record } = readJ(markerPath())
            editRecord((r) => ({ ...r, email: 'c@x.com', accountUuid: '' }))
            keepMarker()
            putCred('c1')
            putGc('c')
            assert.deepEqual([await rowsText(), await rowsText(), markers().length], ['a b-! c*-', 'a b-! c*-', 1])
            assert.equal(logLines().filter((s) => s.includes('(was b@x.com)')).length, 1)
            let recs = Object.values(readJ(recordFp()))
            assert.deepEqual([recs.map((r) => r.email), recs.some((r) => r.id === record)], [['c@x.com'], false])
        })

        it('標記刪不掉而該切換已完成(使用中帳號之紀錄已為其目標帳號且不早於標記): 其後以先前帳號重新登入者視為作廢, 不當成未完成; 新權杖屬先前帳號, 目標帳號標記過期', async function() {
            for (let uuid of [undefined, 'uuid-a']) {
                for (let listed of [false, true]) {
                    let label = `${uuid} ${listed}`
                    reset()
                    keepMarker()
                    assert.deepEqual((await switchClaude('b@x.com', fx.opt)).warnings, [notRemoved])
                    putCred('a9', uuid)
                    putGc('a')
                    assert.equal(await getActiveClaude(fx.opt), 'a@x.com', label)
                    if (listed) {
                        //偵測後紀錄已改為先前帳號而標記仍在: 其後各次仍不當成未完成
                        assert.deepEqual([await rowsText(), await rowsText(), await getActiveClaude(fx.opt), markers().length], ['a*- b-! c', 'a*- b-! c', 'a@x.com', 1], label)
                        assert.equal((await rotateClaude({ ...fx.opt, funGetQuota: fx.quota({ a: [win(1)], c: [win(1)] }) })).action, 'keep', label)
                    }
                    restore()
                    let r = await switchClaude('c@x.com', fx.opt)
                    assert.deepEqual([r.from, r.warnings.length, snap()], ['a@x.com', listed ? 0 : 1, 'c c | a9/a b/b c/c'], label)
                    assert.deepEqual([await rowsText(), markers(), backups('credentials.json')], ['a b-! c*-', [], []], label)
                }
            }
        })

        it('補完未完成之切換後標記刪不掉: 該切換已了結, 其後不再當成未完成(不論補完為哪個帳號)', async function() {
            for (let to of ['b', 'a']) {
                reset()
                kill(to === 'b' ? 'gc' : 'cred')
                keepMarker()
                assert.deepEqual((await switchClaude(`${to}@x.com`, fx.opt)).warnings, [...(to === 'b' ? [REWRITTEN] : []), notRemoved], to)
                putCred(`${to}5`)
                assert.deepEqual([await getActiveClaude(fx.opt), await rowsText(), markers().length], [`${to}@x.com`, to === 'b' ? 'a b*- c' : 'a*- b c', 1], to)
                assert.equal((await rotateClaude({ ...fx.opt, funGetQuota: fx.quota({ a: [win(1)], b: [win(1)], c: [win(1)] }) })).action, 'keep', to)
                restore()
            }
        })

        it('是否已了結只看使用中帳號之紀錄是否仍為留下標記時之那一筆, 不比時刻: 同一筆(不論其時刻早晚)、沒有紀錄或讀不到者仍為未完成; 已換過者(不論帳號與時刻)為已了結', async function() {
            let state = async () => ((await getActiveClaude(fx.opt)) === '' ? '未完成' : '已了結')
            for (let old of [false, true]) {
                reset()
                await listClaude(fx.opt)
                if (old) {
                    editRecord(({ id, ...r }) => r) //1.0.23以前所寫之紀錄沒有id, 以時刻原字串為識別
                }
                await cut()
                putCred('b1')
                let rec = Object.values(readJ(recordFp()))[0]
                assert.deepEqual([rec.email, readJ(markerPath()).record], ['a@x.com', old ? rec.at : rec.id])
                assert.equal(await state(), '未完成')
                for (let [change, want] of [
                    [{ email: 'b@x.com' }, '未完成'],
                    [{ id: 'other' }, '已了結'],
                    [{ id: 'other', email: 'b@x.com' }, '已了結'],
                    [{ id: 'other', at: new Date(0).toISOString() }, '已了結'],
                    [{ id: 'other', at: new Date(Date.now() + 3600000).toISOString() }, '已了結'],
                    [{ at: new Date(0).toISOString() }, old ? '已了結' : '未完成'],
                    [{ at: new Date(Date.now() + 3600000).toISOString() }, old ? '已了結' : '未完成'],
                ]) {
                    editRecord(() => ({ ...rec, ...change }))
                    assert.equal(await state(), want, `${old} ${JSON.stringify(change)}`)
                }
                fs.writeFileSync(recordFp(), '{')
                assert.equal(await state(), '未完成', '紀錄毀損')
                fs.rmSync(recordFp())
                assert.equal(await state(), '未完成', '沒有紀錄')
            }
        })

        it('留下標記時沒有紀錄者其識別為空字串: 其後仍沒有紀錄者為未完成, 完成後有了紀錄者為已了結', async function() {
            //兩份使用中之檔不屬同一帳號(accountUuid不同)者不建紀錄
            putCred('a1', 'uuid-z')
            fs.writeFileSync(slotFile('a', '.credentials.json'), mk('a0', 'uuid-z'))
            await cut()
            assert.deepEqual([fs.existsSync(recordFp()), readJ(markerPath()).record], [false, ''])
            putCred('b1')
            assert.equal(await getActiveClaude(fx.opt), '')
            keepMarker()
            assert.deepEqual((await switchClaude('b@x.com', fx.opt)).warnings, [GUESSED, REWRITTEN, notRemoved])
            signIn('a', 'a9')
            assert.deepEqual([await getActiveClaude(fx.opt), markers().length], ['a@x.com', 1])
        })

        it('動工前已有未完成之切換而再切換時紀錄存在卻讀不到: 於寫入任何使用中之檔之前拒絕, 訊息同沒有未完成之切換者; 使用中之登入已先存回所屬之槽位(只憑標記認定者兩份皆先備份並警告), 使用中之檔與標記未動, 紀錄讀得到後再切換即認得出', async function() {
            blockRecord()
            let normal = await switchClaude('b@x.com', fx.opt).then(() => null, (err) => err) //沒有未完成之切換: 偵測外部切換時即因讀不到而拒絕
            restore()
            assert.deepEqual([normal.message, normal.code, snap()], ['can not read _active.json (code EBUSY)', undefined, 'a1 a | a/a b/b c/c'])

            await cut()
            putCred('b1')
            let [marker, live, slots] = [read(markerPath()), read(credPath()), await rowsText()]
            assert.equal(snap(), 'b1 a | a1/a b/b c/c')
            blockRecord()
            await assert.rejects(switchClaude('c@x.com', fx.opt), (err) => err.message === normal.message && err.code === normal.code && err.warnings.join() === GUESSED)
            restore()
            assert.deepEqual([snap(), read(credPath()), await rowsText(), markers().length, read(markerPath())], ['b1 a | a1/a b1/b c/c', live, slots, 1, marker])
            assert.deepEqual([backups('credentials.json'), backups('slot-credentials.json')], [['b1'], ['b']])
            assert.deepEqual(logLines().slice(-2), ['讀取使用中帳號之紀錄: 失敗 (Error)', '切換結束: 失敗'])

            //目標即使用中憑證所屬帳號者不留標記, 不因此拒絕(紀錄更新不了只警告)
            blockRecord()
            let r = await switchClaude('b@x.com', fx.opt)
            restore()
            assert.deepEqual([r.already, r.warnings[0], snap(), markers()], [true, REWRITTEN, 'b1 b | a1/a b1/b c/c', []]) //前次已存回, 槽位即佐證, 不再只憑標記
            assert.match(r.warnings[1], /^active account record not written /)
        })

        it('紀錄讀不到而拒絕後, 再切換又停在兩檔之間, 目標帳號其後換發: 仍為未完成, 換發之權杖屬該次之目標帳號且有備份與警告', async function() {
            await cut()
            putCred('b1')
            blockRecord()
            failGc(false)
            await assert.rejects(switchClaude('c@x.com', fx.opt), { message: 'can not read _active.json (code EBUSY)' })
            restore()
            await cut('c')
            assert.notEqual(readJ(markerPath()).record, '')
            putCred('c1')
            assert.deepEqual((await switchClaude('b@x.com', fx.opt)).warnings, [GUESSED])
            assert.deepEqual([snap(), backups('credentials.json')], ['b1 b | a1/a b1/b c1/c', ['b1', 'c1']])
        })

        it('屬猜測而其後才失敗者, 錯誤帶該則警告(重試時改由原文相同認出, 不再警告); 警告所指之兩份備份為最近一份; 沒有警告者不帶warnings', async function() {
            for (let [name, isAt] of [
                ['備份全域設定', (b) => path.basename(b).startsWith('claude.json.')],
                ['留下標記', isMarkerPath],
                ['寫入目標憑證', (b) => b === path.resolve(credPath())],
                ['寫入全域設定(已還原)', (b) => b === path.resolve(fx.opt.globalConfigPath)],
            ]) {
                reset()
                await cut()
                putCred('b1')
                let block = () => onRename((b) => {
                    if (isAt(b)) {
                        throw sysErr('ENOSPC')
                    }
                })
                block()
                let err = await switchClaude('c@x.com', fx.opt).then(() => null, (e) => e)
                restore()
                assert.deepEqual([err.code, err.warnings, snap()], ['ENOSPC', [GUESSED], 'b1 a | a1/a b1/b c/c'], name)
                assert.deepEqual([backups('credentials.json').at(-1), backups('slot-credentials.json').at(-1)], ['b1', 'b'], name)
                assert.deepEqual((await switchClaude('c@x.com', fx.opt)).warnings, [], name)

                //沒有未完成之切換而於同一處失敗
                block()
                err = await switchClaude('b@x.com', fx.opt).then(() => null, (e) => e)
                restore()
                assert.deepEqual([err.code, Object.hasOwn(err, 'warnings')], ['ENOSPC', false], name)
            }
        })

        it('留下標記時紀錄內容毀損者同沒有紀錄, 其識別為空字串, 不拒絕', async function() {
            await cut()
            fs.writeFileSync(recordFp(), '{')
            await cut('c')
            assert.deepEqual([readJ(markerPath()).to, readJ(markerPath()).record], ['c@x.com', ''])
        })

        it('紀錄之時刻在未來(其後時鐘回調; 含1.0.23以前所寫者): 停在兩檔之間仍為未完成, 換發之權杖屬目標帳號; 其後以第三個帳號重新登入者作廢, 被切離者為目標帳號', async function() {
            for (let old of [false, true]) {
                let start = async () => {
                    reset()
                    await listClaude(fx.opt)
                    editRecord(({ id, ...r }) => ({ ...r, at: new Date(Date.now() + 3600000).toISOString(), ...(old ? {} : { id }) }))
                    await cut()
                    putCred('b1')
                    assert.ok(Date.parse(Object.values(readJ(recordFp()))[0].at) > Date.parse(readJ(markerPath()).at))
                }
                await start()
                assert.deepEqual([await getActiveClaude(fx.opt), await rowsText()], ['', 'a b*- c'], String(old))
                assert.equal((await rotateClaude({ ...fx.opt, funGetQuota: fx.quota({ a: [win(100)], b: [win(1)], c: [win(1)] }) })).action, 'switch-incomplete', String(old))
                let r = await switchClaude('c@x.com', fx.opt)
                assert.deepEqual([r.from, r.warnings, snap(), markers()], ['b@x.com', [GUESSED], 'c c | a1/a b1/b c/c', []], String(old))

                await start()
                signIn('c', 'c9')
                await listClaude(fx.opt)
                assert.deepEqual([await getActiveClaude(fx.opt), readJ(slotFile('b', 'meta.json')).stale, markers()], ['c@x.com', true, []], String(old))
                login('b', 'b9')
                assert.deepEqual([(await switchClaude('b@x.com', fx.opt)).warnings, snap()], [[], 'b9 b | a1/a b9/b c9/c'], String(old))
            }
        })

        it('時鐘回調而切換已完成、標記刪不掉: 其後以先前帳號或第三個帳號重新登入皆為已了結, 新權杖屬重新登入者, 目標帳號標記過期', async function() {
            for (let how of ['直接完成', '停在兩檔之間再補完']) {
                for (let n of ['a', 'c']) {
                    let label = `${how} ${n}`
                    reset()
                    await listClaude(fx.opt)
                    editRecord((r) => ({ ...r, at: new Date(Date.now() + 3600000).toISOString() }))
                    if (how !== '直接完成') {
                        await cut()
                        putCred('b1')
                    }
                    keepMarker()
                    let r = await switchClaude('b@x.com', fx.opt)
                    assert.equal(r.warnings.at(-1), notRemoved, label)
                    let fp = markerPath()
                    //完成後時鐘又往回調: 紀錄之時刻早於標記
                    editRecord((r) => ({ ...r, at: new Date(Date.parse(readJ(fp).at) - 1000).toISOString() }))
                    signIn(n, `${n}9`)
                    for (let i = 0; i < 2; i++) { //偵測後紀錄已改為重新登入者而標記仍在, 其後仍為已了結
                        assert.deepEqual([(await listClaude(fx.opt)).filter((x) => x.active).map((x) => x.email), readJ(slotFile('b', 'meta.json')).stale, await getActiveClaude(fx.opt)], [[`${n}@x.com`], true, `${n}@x.com`], label)
                    }
                    restore()
                    let r2 = await captureClaude(fx.opt)
                    let b = how === '直接完成' ? 'b' : 'b1'
                    assert.deepEqual([r2.email, r2.warnings, snap(), markers()], [`${n}@x.com`, [], n === 'a' ? `a9 a | a9/a ${b}/b c/c` : `c9 c | a1/a ${b}/b c9/c`, []], label)
                }
            }
        })

        it('整次切換皆在同一毫秒內(前後兩筆紀錄之時刻相同)而標記刪不掉: 仍辨認得出已了結', async function() {
            mock.timers.enable({ apis: ['Date'], now: Date.now() })
            try {
                await listClaude(fx.opt)
                let at = Object.values(readJ(recordFp()))[0].at
                keepMarker()
                assert.deepEqual((await switchClaude('b@x.com', fx.opt)).warnings, [notRemoved])
                assert.deepEqual([Object.values(readJ(recordFp()))[0].at, readJ(markerPath()).at], [at, at])
                signIn('a', 'a9')
                assert.equal(await getActiveClaude(fx.opt), 'a@x.com')
                restore()
                let r = await switchClaude('c@x.com', fx.opt)
                assert.deepEqual([r.from, snap(), backups('credentials.json')], ['a@x.com', 'c c | a9/a b/b c/c', []])
            }
            finally {
                mock.timers.reset()
            }
        })

        it('同一email而accountUuid不同之槽位(該email改屬另一帳號): 兩份使用中之檔本來一致, 切換至該email即先存為該帳號(槽位原有之舊帳號之憑證先備份), 不論有無舊帳號之紀錄; 皆不把全域設定改回槽位之舊帳號', async function() {
            let gc = { k: 1, oauthAccount: { emailAddress: 'a@x.com', accountUuid: 'uuid-new' } }
            let put = () => {
                putCred('a7', 'uuid-new')
                fs.writeFileSync(fx.opt.globalConfigPath, JSON.stringify(gc))
            }
            fx.putSlot('a')
            putCred('a1', 'uuid-a')
            await listClaude(fx.opt)
            put()
            let r0 = await switchClaude('a@x.com', fx.opt)
            assert.deepEqual([r0.already, r0.warnings.at(-1)], [true, 'live account was not in slots, saved it automatically'])
            assert.deepEqual([snap(), readJ(fx.opt.globalConfigPath), backups('kept-credentials.json')], ['a7 a | a7/a b/b c/c', gc, ['a']])

            //憑證不帶accountUuid者依全域設定認定, 兩份使用中之檔同樣視為一致; 槽位之帳號資訊所記之accountUuid不同, 同樣不是該帳號之槽位
            for (let uuid of ['uuid-new', undefined]) {
                fs.rmSync(path.join(fx.opt.slotsRoot, '_active.json'))
                fx.putSlot('a', { accountUuid: uuid && 'uuid-a' })
                fs.rmSync(slotFile('a', 'meta.json'), { force: true })
                putCred('a7', uuid)
                fs.rmSync(path.join(fx.opt.slotsRoot, '_backup'), { recursive: true, force: true })
                let r = await switchClaude('a@x.com', { ...fx.opt, funGetQuota: fx.asker('a') })
                assert.deepEqual([r.already, r.warnings, backups('kept-credentials.json')], [true, ['live account was not in slots, saved it automatically'], ['a']], String(uuid))
                assert.deepEqual([snap(), readJ(fx.opt.globalConfigPath), readJ(slotFile('a', '.claude.json')).oauthAccount.accountUuid], ['a7 a | a7/a b/b c/c', gc, 'uuid-new'], String(uuid))
                //紀錄亦為使用中之帳號識別, 其後不當成外部切換
                assert.deepEqual([Object.values(readJ(path.join(fx.opt.slotsRoot, '_active.json'))).map((x) => x.accountUuid), await rowsText()], [['uuid-new'], 'a*- b c'], String(uuid))
            }
        })

        it('未完成時再切換而失敗(已還原): 改回原有之標記, 其後仍認得出; 該次亦停在兩檔之間者以新標記為準', async function() {
            await cut()
            let before = read(markerPath())
            putCred('b1')
            failGc(true)
            await assert.rejects(switchClaude('c@x.com', fx.opt), { code: 'ENOSPC' })
            restore()
            assert.deepEqual([snap(), read(markerPath())], ['b1 a | a1/a b1/b c/c', before])
            putCred('b2')
            assert.equal(await getActiveClaude(fx.opt), '')

            await cut('c')
            assert.deepEqual([snap(), readJ(markerPath()).to], ['c a | a1/a b2/b c/c', 'c@x.com'])
            putCred('c1')
            assert.deepEqual((await switchClaude('c@x.com', fx.opt)).warnings, [GUESSED, REWRITTEN])
            assert.equal(snap(), 'c1 c | a1/a b2/b c1/c')
        })

        it('沒有全域設定者亦留標記, 切換後移除; 中止後再切換目標一次即移除', async function() {
            fs.rmSync(fx.opt.globalConfigPath)
            fs.copyFileSync(slotFile('a', '.credentials.json'), credPath()) //與槽位逐字相同而認得出
            let [name, text] = ['', '']
            onRename(() => {}, (b) => {
                if (isMarkerPath(b)) {
                    [name, text] = [markerPath(), read(markerPath())]
                }
            })
            assert.equal((await switchClaude('b@x.com', fx.opt)).from, 'a@x.com')
            restore()
            assert.deepEqual([JSON.parse(text).from, JSON.parse(text).to, JSON.parse(text).wrote, markers()], ['', 'b@x.com', true, []])
            fs.writeFileSync(name, text)
            fs.rmSync(path.join(fx.opt.slotsRoot, '_active.json')) //中止於記下使用中帳號之前
            putCred('b1')
            let r = await switchClaude('b@x.com', fx.opt)
            assert.deepEqual([r.already, r.warnings, markers()], [true, [GUESSED, 'global config not found, oauthAccount not written'], []])
            assert.equal(tagOf(read(slotFile('b', '.credentials.json'))), 'b1')
        })

        it('槽位根由兩個設定資料夾共用: 一方之未完成切換不影響另一方之切換、輪換與列表', async function() {
            await cut()
            putCred('b1')
            let other = { ...fx.opt, configDir: path.join(fx.root, 'cfg2'), globalConfigPath: path.join(fx.root, 'claude2.json') }
            fs.mkdirSync(other.configDir)
            putGc('c', other)
            fs.copyFileSync(slotFile('c', '.credentials.json'), credPath(other))
            assert.equal(await getActiveClaude(other), 'c@x.com')
            assert.equal((await rotateClaude({ ...other, funGetQuota: fx.quota({ c: [win(1)] }) })).action, 'keep')
            assert.deepEqual((await switchClaude('a@x.com', other)).warnings, [])
            assert.equal(markers().length, 1)
            assert.deepEqual((await switchClaude('b@x.com', fx.opt)).warnings, [GUESSED, REWRITTEN])
        })

        it('收錄: 有標記時用同一認定, 換發之權杖存入目標帳號之槽位並備份與警告, 不寫進先前帳號; 帶accountUuid者依之存入其帳號', async function() {
            await cut()
            putCred('b1')
            let r = await captureClaude(fx.opt)
            assert.deepEqual([r.email, r.slotDir, r.warnings], ['b@x.com', path.join(fx.opt.slotsRoot, 'b@x.com'), [CAPTURED]])
            assert.deepEqual([snap(), readJ(slotFile('b', 'meta.json')).source, markers().length], ['b1 a | a1/a b1/b c/c', 'capture', 1])
            assert.deepEqual([backups('credentials.json'), backups('slot-credentials.json')], [['b1'], ['b']])
            putCred('b2', 'uuid-b')
            assert.deepEqual((await captureClaude(fx.opt)).warnings, [])
            assert.equal(snap(), 'b2 a | a1/a b2/b c/c')
        })

        it('收錄發出警告後, 照訊息所寫逐步做完(先切換一次, 再重新登入兩個帳號並收錄): 標記移除, 兩槽位各為自己之新權杖; 其後切往第三個帳號再切回皆正確', async function() {
            //wrong, 收錄認錯之兩種起始狀態: 停在兩檔之間而以先前帳號a重新登入(認定為目標帳號b); 目標憑證已寫入而標記未及改為wrote: true, 其後b換發(認定為a)
            let wrong = {
                marker: async () => {
                    await cut()
                    signIn('a', 'a2')
                    return [CAPTURED, 'a2 a | a1/a a2/b c/c']
                },
                email: async () => {
                    await cut()
                    fs.writeFileSync(markerPath(), JSON.stringify({ ...readJ(markerPath()), wrote: false }))
                    putCred('b1')
                    return [CAPTURED_PROFILE, 'b1 a | b1/a b/b c/c']
                },
            }
            for (let [by, start] of Object.entries(wrong)) {
                for (let to of ['a', 'b', 'c']) {
                    for (let n of ['a', 'b']) {
                        let first = (n === 'a') === (by === 'marker') ? '收錄' : '登入' //另一個帳號之claudeLogin在收錄之後或之前
                        let label = `${by} 切${to} ${n}於Claude Code 先${first}`
                        reset()
                        await listClaude(fx.opt)
                        let [warning, bad] = await start()
                        let r = await captureClaude(fx.opt)
                        assert.deepEqual([r.warnings, snap(), markers().length], [[warning], bad, 1], label)

                        //1. 先切換一次(任一帳號), 該次切換即了結
                        await switchClaude(`${to}@x.com`, fx.opt)
                        assert.deepEqual(markers(), [], label)

                        //2. 兩個帳號皆重新登入: 要使用者於Claude Code並收錄, 另一個以claudeLogin
                        let other = n === 'a' ? 'b' : 'a'
                        if (first === '登入') {
                            login(other, `${other}9`)
                        }
                        signIn(n, `${n}9`)
                        let c = await captureClaude(fx.opt)
                        assert.equal(c.email, `${n}@x.com`, label)
                        if (first === '收錄') {
                            login(other, `${other}9`)
                        }
                        assert.deepEqual([snap(), markers()], [`${n}9 ${n} | a9/a b9/b c/c`, []], label)

                        //切換時選兩者以外之帳號者, 該帳號由Claude Code切離而標記過期(訊息已述), 重新登入後可用
                        assert.equal(await rowsText(), ['a', 'b', 'c'].map((x) => `${x}${x === n ? '*-' : ''}${x === 'c' && to === 'c' ? '-!' : ''}`).join(' '), label)
                        if (to === 'c') {
                            login('c', 'c')
                        }

                        //3. 切往第三個帳號, 再逐一切回
                        for (let [next, live] of [['c', 'c c'], ['a', 'a9 a'], ['b', 'b9 b']]) {
                            let s = await switchClaude(`${next}@x.com`, fx.opt)
                            assert.deepEqual([s.warnings, snap()], [[], `${live} | a9/a b9/b c/c`], `${label} 切${next}`)
                        }
                    }
                }
            }
        })

        it('列表與使用中帳號: 未完成者使用中為憑證所屬之帳號, 與全域設定不同故getActiveClaude為空字串; 不移除標記', async function() {
            await cut()
            putCred('b1')
            assert.deepEqual([await rowsText(), await getActiveClaude(fx.opt), markers().length], ['a b*- c', '', 1])
        })
    })


    describe('標記毀損或讀不到', function() {

        //TODO, 拒絕訊息所述之處置, 次序為: 於Claude Code重新登入 -> 處置前次切換之目標帳號之槽位 -> 最後才刪除標記並重試
        let TODO = 'sign in to Claude Code again with the account you want to use. Next, if the account that switch was going to is another one, its slot may hold an old token: sign in to it again with claudeLogin, or, once you are sure that a credentials.json.<time>.bak in the _backup folder belongs to it, copy that file over .credentials.json in its slot. Only after that, delete the file that can not be read from the slots root and try again'

        it('手動切換與收錄以固定訊息拒絕(指出檔名, 不含路徑), 不改使用中之檔與槽位; 拒絕之前備份使用中憑證與全域設定所記帳號之槽位憑證, 重試不重複備份; 列表照常而不猜測; 刪除該檔後可切換', async function() {
            await cut()
            putCred('b1')
            let fp = markerPath()
            let good = readJ(fp)
            let bads = ['{', 'null', '[]', JSON.stringify({ ...good, from: 1 }), JSON.stringify({ ...good, to: 'x' }), JSON.stringify({ ...good, at: undefined }), JSON.stringify({ ...good, wrote: undefined }), JSON.stringify({ ...good, wrote: 'true' }), JSON.stringify({ ...good, record: undefined }), JSON.stringify({ ...good, record: 1 })]
            let message = `the record of an unfinished switch (${path.basename(fp)}) can not be read: the live credentials and the slot credentials of the account in the global config were copied to the _backup folder of the slots root; ${TODO}`
            for (let text of bads) {
                fs.writeFileSync(fp, text)
                await assert.rejects(switchClaude('c@x.com', fx.opt), (err) => err.message === message && err.code === 'SWITCH_MARKER_UNREADABLE', text)
                assert.deepEqual([snap(), read(fp)], ['b1 a | a1/a b/b c/c', text])
            }
            assert.equal(logLines().at(-1), `切換結束: 未切換(未完成切換之標記 ${path.basename(fp)} 讀不到)`)
            await assert.rejects(captureClaude(fx.opt), { message, code: 'SWITCH_MARKER_UNREADABLE' })
            assert.deepEqual([snap(), await rowsText(), await getActiveClaude(fx.opt)], ['b1 a | a1/a b/b c/c', 'a b c', ''])
            assert.deepEqual([backups('credentials.json'), backups('slot-credentials.json')], [['b1'], ['a1']])

            //讀不到(路徑為資料夾)
            fs.rmSync(fp)
            fs.mkdirSync(fp)
            await assert.rejects(switchClaude('c@x.com', fx.opt), { message, code: 'SWITCH_MARKER_UNREADABLE' })
            fs.rmdirSync(fp)
            //未先重新登入即刪除標記而切換者, 依全域設定認定: 先前帳號原有之權杖仍在備份內
            assert.equal((await switchClaude('c@x.com', fx.opt)).to, 'c@x.com')
            assert.deepEqual([snap(), backups('slot-credentials.json')], ['c c | b1/a b/b c/c', ['a1']])
        })

        it('依訊息處置: 先以要使用之帳號重新登入, 再刪除該檔並切換, 新權杖屬該帳號, 其他槽位不變', async function() {
            await cut()
            putCred('b1')
            let fp = markerPath()
            fs.writeFileSync(fp, '[]')
            await assert.rejects(switchClaude('b@x.com', fx.opt), { code: 'SWITCH_MARKER_UNREADABLE' })
            putCred('b9')
            putGc('b')
            fs.rmSync(fp)
            assert.equal((await switchClaude('c@x.com', fx.opt)).from, 'b@x.com')
            assert.equal(snap(), 'c c | a1/a b9/b c/c')
        })

        it('依訊息所寫之次序處置而重新登入者(a或c)不是前次切換之目標帳號b: 先以claudeLogin或使用中憑證之備份處置b之槽位, 最後才刪除標記並重試; 不論重試切往何者(含b), 其後切離b再切回, b仍為最新權杖', async function() {
            for (let n of ['a', 'c']) {
                for (let how of ['login', 'backup']) {
                    for (let to of ['b', n]) {
                        let label = `${n}重新登入 ${how} 重試切${to}`
                        reset()
                        await cut()
                        putCred('b1') //目標帳號b之最新權杖只在使用中憑證, 其槽位內者(b)為舊
                        let fp = markerPath()
                        fs.writeFileSync(fp, '[]')
                        await assert.rejects(switchClaude(`${to}@x.com`, fx.opt), { code: 'SWITCH_MARKER_UNREADABLE' }, label)

                        //1. 於Claude Code以要使用之帳號重新登入
                        signIn(n, `${n}9`)
                        //2. 處置前次切換之目標帳號之槽位
                        let want = how === 'login' ? 'b9' : 'b1'
                        if (how === 'login') {
                            login('b', want)
                        }
                        else {
                            fs.copyFileSync(backupPath('credentials.json'), slotFile('b', '.credentials.json'))
                        }
                        //3. 刪除標記並重試
                        fs.rmSync(fp)
                        let slots = `${n === 'a' ? 'a9' : 'a1'}/a ${want}/b ${n === 'c' ? 'c9' : 'c'}/c`
                        let live = { a: 'a9 a', b: `${want} b`, c: 'c9 c' }
                        assert.deepEqual([(await switchClaude(`${to}@x.com`, fx.opt)).already, snap()], [to === n, `${live[to]} | ${slots}`], label)

                        //其後切離再切回
                        for (let next of to === 'b' ? [n, 'b'] : ['b', n, 'b']) {
                            assert.deepEqual([(await switchClaude(`${next}@x.com`, fx.opt)).warnings, snap()], [[], `${live[next]} | ${slots}`], `${label} 其後切${next}`)
                        }
                    }
                }
            }
        })

        it('時鐘回調(既有備份之檔名時間在未來)後反覆重試: 只備份一次, 不因剛備份者排在最前而重複', async function() {
            await cut()
            putCred('b1')
            fs.writeFileSync(markerPath(), '[]')
            seedLater('credentials.json', 'x', 2)
            seedLater('slot-credentials.json', 'y', 2)
            for (let i = 0; i < 3; i++) {
                await assert.rejects(switchClaude('c@x.com', fx.opt), { code: 'SWITCH_MARKER_UNREADABLE' })
                assert.deepEqual([backups('credentials.json'), backups('slot-credentials.json')], [['b1', 'x1', 'x2'], ['a1', 'y1', 'y2']], `第${i + 1}次`)
            }
        })

        it('拒絕之前之備份: 只備份讀得到者並於訊息如實說明; 沒有可備份者不提; 備份寫不進去者訊息帶錯誤碼並要求先排除, 仍以同一code拒絕', async function() {
            await cut()
            let fp = markerPath()
            fs.writeFileSync(fp, '[]')
            let msg = async (fun) => {
                let err = await fun().then(() => null, (e) => e)
                assert.equal(err?.code, 'SWITCH_MARKER_UNREADABLE')
                assert.ok(err.message.endsWith(TODO), err.message)
                let m = /^the record of an unfinished switch \(_switching-[0-9a-f]{12}\.json\) can not be read: (.*)$/.exec(err.message.slice(0, -TODO.length))
                assert.ok(m, err.message)
                return m[1]
            }
            fs.writeFileSync(slotFile('a', '.credentials.json'), '{')
            assert.equal(await msg(() => captureClaude(fx.opt)), 'the live credentials were copied to the _backup folder of the slots root; ')
            fs.rmSync(credPath())
            assert.equal(await msg(() => switchClaude('c@x.com', fx.opt)), '')
            fs.writeFileSync(slotFile('a', '.credentials.json'), mk('a3'))
            assert.equal(await msg(() => switchClaude('c@x.com', fx.opt)), 'the slot credentials of the account in the global config were copied to the _backup folder of the slots root; ')
            assert.deepEqual([backups('credentials.json'), backups('slot-credentials.json')], [['b'], ['a3']])

            putCred('b5')
            onRename((b) => {
                if (path.basename(path.dirname(b)) === '_backup') {
                    throw sysErr('ENOSPC')
                }
            })
            for (let fun of [() => switchClaude('c@x.com', fx.opt), () => captureClaude(fx.opt)]) {
                assert.equal(await msg(fun), 'the credentials could not be copied to the _backup folder of the slots root (code ENOSPC), solve that first; then ')
            }
            restore()
            assert.equal(snap(), 'b5 a | a3/a b/b c/c')
        })

        it('作廢之標記移除不了: 照常切換並警告', async function() {
            await cut()
            putGc('b')
            let fp = markerPath()
            let real = stub(fs, 'unlinkSync', (f) => {
                if (path.resolve(f) === fp) {
                    throw sysErr('EROFS')
                }
                return real(f)
            })
            let r = await switchClaude('c@x.com', fx.opt)
            restore()
            assert.deepEqual([r.to, r.warnings], ['c@x.com', ['switch marker not removed (code EROFS), will retry next time', 'switch marker not removed (code EROFS), will retry next time']])
            //其標記之from(b)已非全域設定之帳號(c), 不影響其後之認定, 並於下次移除
            putCred('c1')
            assert.equal(await rowsText(), 'a b c*-')
            assert.deepEqual(markers(), [])
        })
    })


    describe('自動輪換不猜測', function() {

        it('有未完成之切換: action為switch-incomplete, 不查額度、不切換, 不論清單(含帳號不足者); 標記讀不到者原因帶檔名', async function() {
            await cut()
            putCred('b1')
            let run = (o = {}) => rotateClaude({ ...fx.opt, funGetQuota: fx.quota({ a: [win(100)], b: [win(100)], c: [win(1)] }), ...o })
            let want = (reason) => ({ action: 'switch-incomplete', from: '', to: '', usedPercent: null, reason, candidates: [], warnings: [] })
            for (let o of [{}, { emails: ['a@x.com', 'c@x.com'] }, { emails: ['a@x.com'] }]) {
                assert.deepEqual(await run(o), want(PENDING))
            }
            let fp = markerPath()
            fs.writeFileSync(fp, '[]')
            assert.deepEqual(await run(), want(`the record of an unfinished switch (${path.basename(fp)}) can not be read, switch to an account by hand to see how to proceed`))
            assert.deepEqual([snap(), fx.calls], ['b1 a | a1/a b/b c/c', []])
        })

        it('判斷期間才出現標記(他方切換中斷): 鎖內查得, 同樣不切換', async function() {
            await cut()
            let name = markers()[0]
            let mark = read(markerPath())
            fs.rmSync(path.join(fx.opt.slotsRoot, name))
            putCred('a1')
            for (let [text, reason] of [[mark, PENDING], ['[]', `the record of an unfinished switch (${name}) can not be read, switch to an account by hand to see how to proceed`]]) {
                let b = () => {
                    fs.writeFileSync(path.join(fx.opt.slotsRoot, name), text)
                    return { ok: true, windows: [win(1)] }
                }
                let r = await rotateClaude({ ...fx.opt, funGetQuota: fx.quota({ a: [win(100)], b, c: [win(1)] }) })
                assert.deepEqual([r.action, r.reason, r.to], ['switch-incomplete', reason, ''])
                assert.deepEqual([snap(), read(path.join(fx.opt.slotsRoot, name))], ['a1 a | a1/a b/b c/c', text])
                fs.rmSync(path.join(fx.opt.slotsRoot, name))
            }
            fs.writeFileSync(path.join(fx.opt.slotsRoot, name), mark)
            await assert.rejects(switchClaude('c@x.com', { ...fx.opt, expectFrom: 'a@x.com' }), { code: 'SWITCH_PENDING', message: 'the last switch did not finish, run a switch without expectFrom to finish it' })
            assert.equal(logLines().at(-1), '切換結束: 未切換(前一次切換未完成)')
        })

        it('監看: 狀態改變時各記一則切換日誌, 不逐次重複; 檢查失敗不算改變; 以手動切換完成後恢復輪換', async function() {
            await cut()
            putCred('b1')
            let rec = recorder()
            let notes = () => logLines().filter((s) => s.startsWith('輪換'))
            let h = startRotateClaude({ ...fx.opt, intervalMs: 5, onTrace: rec.onTrace, funGetQuota: fx.quota({ a: [win(1)], b: [win(1)], c: [win(1)] }) })
            try {
                await rec.waitFor((e) => e.type === 'result' && e.n >= 3 && e.action === 'switch-incomplete', '3 rounds')
                assert.deepEqual(notes(), [`輪換暫停: ${PENDING}`])

                //讀不到全域設定之一次檢查(action為error)不算解除
                let text = read(fx.opt.globalConfigPath)
                fs.writeFileSync(fx.opt.globalConfigPath, 'null')
                let e = await rec.waitFor((e) => e.type === 'error', 'an error round')
                assert.equal(e.reason, 'invalid global config: must be a JSON object')
                fs.writeFileSync(fx.opt.globalConfigPath, text)
                await rec.waitFor((x) => x.type === 'result' && x.n > e.n + 1, 'rounds after the error')
                assert.deepEqual(notes(), [`輪換暫停: ${PENDING}`])

                await switchClaude('b@x.com', fx.opt)
                await rec.waitFor((x) => x.type === 'result' && x.action === 'keep', 'back to normal')
                assert.deepEqual(notes(), [`輪換暫停: ${PENDING}`, '輪換恢復: 已無未完成之切換'])
            }
            finally {
                await h.stop()
            }
            assert.equal(snap(), 'b1 b | a1/a b1/b c/c')
        })
    })

})
