import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import { spawn } from 'child_process'
import { fileURLToPath } from 'url'
import assert from 'assert/strict'
import { toExePath } from '../src/claudePaths.mjs'
import { createFixture, cred, profile } from './tools/claudeFixture.mjs'
import { createClaudeStub } from './tools/claudeStub.mjs'
import { getFreePort } from './tools/eventFixture.mjs'


//對外函數所收之相對路徑於呼叫當時即定案(R23): 呼叫之後切換工作目錄者, 讀寫與執行者仍為呼叫當時所指
//以子行程於甲夾呼叫後立即切換到乙夾(tools/late-child.mjs), 兩夾有同名項目; 不在測試行程內切換工作目錄


let childFp = fileURLToPath(new URL('./tools/late-child.mjs', import.meta.url))
let fx = null
let A = ''
let B = '' //與甲夾深度不同

let put = (fp, text) => {
    fs.mkdirSync(path.dirname(fp), { recursive: true })
    fs.writeFileSync(fp, text)
}
let read = (fp) => fs.readFileSync(fp, 'utf8')

//snap, 資料夾內全部檔案之相對路徑與內容
let snap = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => path.join(d.parentPath, d.name)).sort().map((fp) => `${path.relative(dir, fp)}=${read(fp)}`)

//run, 執行一案, 回傳{ value }或{ error }
let run = async (name, env = {}) => {
    let text = ''
    let cp = spawn(process.execPath, [childFp], { cwd: A, windowsHide: true, timeout: 60000, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, WMA_ROOT: fx.root, WMA_B: B, WMA_CASE: name, ...env } })
    cp.stdout.on('data', (d) => {
        text += d
    })
    await new Promise((resolve) => cp.on('close', resolve))
    let m = /RESULT (.+)\n/.exec(text)
    assert.ok(m, `no result: ${text}`)
    return JSON.parse(m[1])
}

//putRoots, 於兩夾各放一套使用中之檔與槽位(相對路徑之案)
let putRoots = () => {
    for (let d of [A, B]) {
        fs.cpSync(fx.opt.configDir, path.join(d, 'cfg'), { recursive: true })
        fs.cpSync(fx.opt.globalConfigPath, path.join(d, 'claude.json'))
        fs.cpSync(fx.opt.slotsRoot, path.join(d, 'slots'), { recursive: true })
    }
}
let liveOf = (d) => JSON.parse(read(path.join(d, 'cfg', '.credentials.json'))).claudeAiOauth.accountUuid
let SESSION = '11111111-2222-4333-8444-555555555555'
let putSession = (d) => put(path.join(d, 'slots', 'b@x.com', 'projects', 'P', `${SESSION}.jsonl`), path.basename(d))


describe('unit-latePath', function() {
    this.timeout(90000)

    beforeEach(() => {
        fx = createFixture('late')
        A = path.join(fx.root, 'a')
        B = path.join(fx.root, 'x', 'b')
        fs.mkdirSync(A)
        fs.mkdirSync(B, { recursive: true })
        fx.putLive('a')
        for (let n of ['a', 'b', 'c']) {
            fx.putSlot(n)
        }
    })
    afterEach(() => {
        fs.rmSync(fx.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    })

    it('switchClaude之switchLog與claudeExe(取版本): 寫入甲夾之日誌, 執行甲夾之執行檔; 乙夾不變', async () => {
        for (let [d, v] of [[A, '1.1.1'], [B, '9.9.9']]) {
            put(path.join(d, 'sw.log'), '')
            createClaudeStub(d)
            fs.writeFileSync(path.join(d, 'bin', 'node_modules', 'claude-stub', 'cli.mjs'), `console.log('${v} (Claude Code)')\n`)
        }
        let before = snap(B)
        assert.equal((await run('switch')).value.to, 'b@x.com')
        assert.deepEqual(snap(B), before)
        assert.match(read(path.join(A, 'sw.log')), /1\.1\.1/)
        assert.match(read(path.join(A, 'sw.log')), /切換結束/)
    })

    it('listClaude之switchLog: 外部切換之偵測結果寫入甲夾', async () => {
        for (let d of [A, B]) {
            put(path.join(d, 'sw.log'), '')
        }
        let key = path.resolve(fx.opt.configDir, '.credentials.json')
        put(path.join(fx.opt.slotsRoot, '_active.json'), JSON.stringify({ [process.platform === 'win32' ? key.toLowerCase() : key]: { email: 'c@x.com', accountUuid: 'uuid-c', at: new Date(Date.now() - 60000).toISOString(), id: 'i' } }))
        assert.equal((await run('list')).value.length, 3)
        assert.deepEqual([read(path.join(A, 'sw.log')).includes('外部切換偵測'), read(path.join(B, 'sw.log'))], [true, ''])
    })

    it('configDir、globalConfigPath、slotsRoot: 切換甲夾之帳號, 乙夾不變', async () => {
        putRoots()
        let before = snap(B)
        assert.equal((await run('switch-roots')).value.to, 'b@x.com')
        assert.deepEqual([liveOf(A), liveOf(B), snap(B)], ['uuid-b', 'uuid-a', before])
    })

    for (let name of ['keep', 'start-keep']) {
        it(`${name === 'keep' ? 'keepClaude' : '常駐之維持登入'}之claudeExe: 以甲夾之執行檔換新`, async () => {
            fx.putSlot('b', { expiresAt: Date.now() - 1000 })
            let [a, b] = [A, B].map(createClaudeStub)
            assert.equal((await run(name)).error, undefined)
            assert.deepEqual([a.calls().map((c) => c.slot), b.calls()], [['b@x.com'], []])
        })
    }

    it('loginClaude之claudeExe: 執行呼叫當時所指之執行檔', async () => {
        //替身: 以node為執行檔, 引數auth即其工作目錄(乙夾)內之auth.js
        put(path.join(B, 'auth.js'), [
            `let fs = require('fs')`,
            `fs.writeFileSync(process.env.CLAUDE_CONFIG_DIR + '/.credentials.json', ${JSON.stringify(cred('n'))})`,
            `fs.writeFileSync(process.env.CLAUDE_CONFIG_DIR + '/.claude.json', ${JSON.stringify(JSON.stringify({ oauthAccount: profile('n') }))})`,
        ].join('\n'))
        assert.equal((await run('login')).value?.email, 'n@x.com')
    })

    it('openClaudeIdle: 所交出之路徑皆為甲夾內之絕對路徑, close亦作用於甲夾; 乙夾不變', async () => {
        putRoots()
        ;[A, B].forEach(putSession)
        let before = snap(B)
        let { value: r } = await run('idle')
        assert.deepEqual([r.email, r.dir, path.dirname(r.settings), r.moved, r.left], ['b@x.com', path.join(A, 'slots', 'b@x.com'), path.join(A, 'slots', '_borrow'), 1, 0])
        assert.equal(read(path.join(A, 'cfg', 'projects', 'P', `${SESSION}.jsonl`)), 'a')
        assert.deepEqual([snap(B), fs.readdirSync(path.join(A, 'slots', '_borrow'))], [before, []])
    })

    it('restoreClaudeSession: 移回甲夾之紀錄, 乙夾不變', async () => {
        putRoots()
        ;[A, B].forEach(putSession)
        let before = snap(B)
        assert.deepEqual(await run('restore'), { value: { moved: 1, left: 0 } })
        assert.equal(read(path.join(A, 'cfg', 'projects', 'P', `${SESSION}.jsonl`)), 'a')
        assert.deepEqual(snap(B), before)
    })

    it('claudeRotate之--log: 寫入甲夾', async () => {
        for (let d of [A, B]) {
            put(path.join(d, 'run.log'), '')
        }
        assert.deepEqual(await run('rotate-log'), { value: 0 })
        assert.deepEqual([read(path.join(A, 'run.log')) !== '', read(path.join(B, 'run.log'))], [true, ''])
    })

    it('ensureEventHub之hubScript: 執行甲夾之中樞', async () => {
        for (let d of [A, B]) {
            put(path.join(d, 'hub.mjs'), `import fs from 'fs'\nfs.writeFileSync(new URL('./ran', import.meta.url), '')\n`)
        }
        assert.equal((await run('hub', { WMA_PORT: String(await getFreePort()) })).error, 'HUB_START')
        assert.deepEqual([A, B].map((d) => fs.existsSync(path.join(d, 'ran'))), [true, false])
    })

    it('getEventHookConfig之eventRoot: 命令內為絕對路徑', async () => {
        assert.ok((await run('hook')).value.includes(`--event-root "${path.join(A, 'ev').replace(/\\/g, '/')}"`))
    })

    it('toExePath: 含路徑者轉為絕對路徑; 絕對路徑、不含路徑之指令名與非字串照原樣', () => {
        assert.equal(toExePath(path.join('bin', 'claude')), path.resolve('bin', 'claude'))
        for (let v of [process.execPath, 'claude', 'claude.cmd', '', undefined, null, 1]) {
            assert.equal(toExePath(v), v)
        }
    })

})
