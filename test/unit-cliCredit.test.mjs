import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import assert from 'assert/strict'
import { spawnSync } from 'child_process'
import { fileURLToPath } from 'url'
import WManageAi from '../src/WManageAi.mjs'
import { runCreditCli } from '../src/cliCredit.mjs'
import { runListCli } from '../src/cliList.mjs'
import { createFixture } from './tools/claudeFixture.mjs'


let { setClaudeCredit, addClaudeCreditUsage, listClaudeCredits } = WManageAi

//claudeCredit.mjs與claudeList.mjs --quota之贈送額度列(R20): 參數、離開碼、輸出; 另以假家目錄之真實子行程驗根目錄之進入檔與本機時區之解讀

let fx = null
let HOUR = 3600000
let USAGE = '用法: node claudeCredit.mjs [--set <email> --amount <總額> --remaining <剩餘> --reset "YYYY-MM-DD HH:mm"] | --add <email> --usd <金額> | --remove <email>'

//run, 執行命令列函數; 回傳[離開碼, 標準輸出各行, 錯誤輸出各行]
async function run(fun, args, opt = {}) {
    let out = []
    let errs = []
    let code = await fun(args, { opt: { ...fx.opt, ...opt }, out: (s) => out.push(s), err: (s) => errs.push(...s.split('\n')) })
    return [code, out, errs]
}
let credit = (...args) => run(runCreditCli, args)

//localText, 毫秒轉本機時區之'YYYY-MM-DD HH:mm', 即Billing頁所示者
let localText = (ms) => {
    let d = new Date(ms)
    let two = (n) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`
}
let minute = (ms) => Math.floor(ms / 60000) * 60000
let utc8 = (ms) => new Date(ms + 8 * HOUR).toISOString().slice(0, 16).replace('T', ' ')


describe('unit-cliCredit', function() {
    this.timeout(60000)

    beforeEach(function() {
        fx = createFixture('clicredit', { home: true })
        fx.putLive('a')
        fx.putSlot('a')
        fx.putSlot('b')
    })

    afterEach(function() {
        fx.cleanup()
    })


    describe('claudeCredit.mjs', function() {

        it('不帶參數而沒有設定者: 說明如何設定, 離開碼0', async function() {
            let [code, out, errs] = await credit()
            assert.deepEqual([code, errs], [0, []])
            assert.deepEqual(out, [
                '尚未設定任何帳號之贈送額度',
                '請以該帳號登入 Console(platform.claude.com)之 Billing 頁, 看其總額、剩餘與重置時刻後, 執行:',
                '  node claudeCredit.mjs --set <email> --amount <總額> --remaining <剩餘> --reset "YYYY-MM-DD HH:mm"',
            ])
        })

        it('--set、--add、不帶參數、--remove: 依序記下、扣除、列出、移除', async function() {
            let reset = minute(Date.now()) + 48 * HOUR
            assert.deepEqual(await credit('--set', 'A@x.com', '--amount', '200', '--remaining', '120.75', '--reset', localText(reset)), [0, [`已記下 a@x.com: 剩 120.75 / 200 美元, 重置 ${utc8(reset)}(UTC+8)`], []])
            assert.deepEqual(await credit('--add', 'a@x.com', '--usd', '1.23'), [0, ['已記下 a@x.com 之花費 1.23 美元'], []])
            let [c] = await listClaudeCredits(fx.opt)
            assert.deepEqual([c.remaining, c.resetAt], [119.52, new Date(reset).toISOString()])
            assert.deepEqual(await credit(), [0, [
                `a@x.com  剩 119.52 / 200 美元(推算)  重置: ${utc8(reset)}(UTC+8)  依 ${utc8(Date.parse(c.seenAt))}(UTC+8) 所見`,
                '(推算 = 所見之餘額 - 其後記下之花費, 為上限; 確切數字見各帳號之 Console Billing 頁)',
            ], []])
            assert.deepEqual(await credit('--remove', 'a@x.com'), [0, ['已移除 a@x.com 之設定'], []])
            assert.deepEqual(await credit('--remove', 'a@x.com'), [0, ['a@x.com 沒有設定, 未變更'], []])
        })

        it('官方已回餘額不足、有查不到金額之花費者註明', async function() {
            let seenAt = Date.now() - HOUR
            let resetAt = Date.now() + 48 * HOUR
            for (let n of ['a', 'b']) {
                await setClaudeCredit(`${n}@x.com`, { amount: 100, remaining: 50, resetAt, seenAt }, fx.opt)
            }
            await addClaudeCreditUsage('a@x.com', { usd: null, empty: true }, fx.opt)
            await addClaudeCreditUsage('b@x.com', { usd: null }, fx.opt)
            await addClaudeCreditUsage('b@x.com', { usd: null }, fx.opt)
            let [, out] = await credit()
            assert.deepEqual(out.slice(0, 2).map((s) => s.split('  ')[1]), ['剩 0.00 / 100 美元(推算, 官方已回餘額不足, 另有1筆花費查不到金額)', '剩 50.00 / 100 美元(推算, 另有2筆花費查不到金額)'])
        })

        it('參數錯誤: 離開碼2, 印原因與用法, 不寫任何檔', async function() {
            let reset = localText(Date.now() + 48 * HOUR)
            let set = (o = {}) => Object.entries({ '--set': 'a@x.com', '--amount': '200', '--remaining': '120.75', '--reset': reset, ...o }).filter(([, v]) => v !== null).flat()
            let RESET = '--reset 須為本機時區之時刻, 格式 "YYYY-MM-DD HH:mm"'
            let cases = [
                [['--help'], '不認得的參數: --help'],
                [['a@x.com'], '不認得的參數: a@x.com'],
                [['--set'], '參數缺值: --set'],
                [['--add', 'a@x.com', '--add', 'a@x.com'], '參數重複: --add'],
                [['--set', 'a@x.com', '--remove', 'a@x.com'], '--set、--add 與 --remove 只能擇一'],
                [['--amount', '200'], '--amount 須配 --set'],
                [['--add', 'a@x.com', '--usd', '1', '--reset', reset], '--reset 須配 --set'],
                [set({ '--usd': '1' }), '--usd 須配 --add'],
                [['--usd', '1'], '--usd 須配 --add'],
                [['--remove', 'a@x.com', '--usd', '1'], '--usd 須配 --add'],
                ...['--amount', '--remaining', '--reset'].map((k) => [set({ [k]: null }), '--set 須另給 --amount、--remaining 與 --reset']),
                [['--add', 'a@x.com'], '--add 須另給 --usd'],
                [set({ '--set': 'x' }), '--set 之值須為email'],
                [['--add', 'x', '--usd', '1'], '--add 之值須為email'],
                [['--remove', 'x'], '--remove 之值須為email'],
                ...['0', '-1', 'x', '1e3', '0x10'].map((v) => [set({ '--amount': v }), '--amount 須為大於0之數字']),
                ...['-1', '200.01', 'x'].map((v) => [set({ '--remaining': v }), '--remaining 須為0至 --amount 之數字']),
                ...['-1', 'x', '1e-3', '9'.repeat(400)].map((v) => [['--add', 'a@x.com', '--usd', v], '--usd 須為不小於0之數字']),
                [set({ '--amount': '9'.repeat(400) }), '--amount 須為大於0之數字'],
                ...['x', '2027-01-20', '2027-02-30 09:30', '2027-01-20 24:00', '2027-01-20 09:30+08:00', '2027/01/22 09:30'].map((v) => [set({ '--reset': v }), RESET]),
                [set({ '--reset': localText(Date.now() - HOUR) }), '--reset 須晚於現在'],
            ]
            for (let [args, message] of cases) {
                assert.deepEqual(await credit(...args), [2, [], [message, USAGE]], args.join(' '))
            }
            assert.deepEqual(fs.readdirSync(fx.opt.slotsRoot).filter((n) => n.startsWith('_credit')), [])
        })

        it('執行失敗: 離開碼1; 帳號不是本機已知者列出已知之名稱; 檔案毀損者另印處置, 記花費不受設定檔毀損影響', async function() {
            let UNKNOWN = '執行失敗: account not found: must be an account with a slot or the one in use (a@x.com, b@x.com)'
            assert.deepEqual(await credit('--add', 'z@x.com', '--usd', '1'), [1, [], [UNKNOWN]])
            let remedy = (name) => `請修正槽位根目錄(${fx.opt.slotsRoot})內之 ${name}, 或刪除該檔後以 node claudeCredit.mjs --set 依 Billing 頁重新設定`
            fs.writeFileSync(path.join(fx.opt.slotsRoot, '_credit.json'), '{')
            let lines = ['執行失敗: can not parse _credit.json', remedy('_credit.json')]
            assert.deepEqual(await credit(), [1, [], lines])
            assert.deepEqual(await credit('--remove', 'a@x.com'), [1, [], lines])
            assert.equal((await credit('--add', 'a@x.com', '--usd', '1'))[0], 0)
            fs.rmSync(path.join(fx.opt.slotsRoot, '_credit.json'))
            await setClaudeCredit('a@x.com', { amount: 1, remaining: 1, resetAt: Date.now() + HOUR }, fx.opt)
            fs.appendFileSync(path.join(fx.opt.slotsRoot, '_credit.jsonl'), 'x\n')
            assert.deepEqual(await credit(), [1, [], ['執行失敗: can not parse _credit.jsonl (line 2)', remedy('_credit.jsonl')]])
        })

    })


    describe('claudeList.mjs --quota', function() {

        let quota = { funGetQuota: async (email) => ({ ok: true, email, windows: [{ label: '5h', usedPercent: 10, resetAt: '2026-12-14T05:00:00.000Z', scope: '' }] }) }
        let NOTE = '    額度 5h: 10%  重置: 2026-12-14 13:00:00(UTC+8)'

        it('各帳號之額度列之後多一列; 未設定者不印; 沒有--quota者不印', async function() {
            let resetAt = minute(Date.now()) + 48 * HOUR
            await setClaudeCredit('a@x.com', { amount: 200, remaining: 120.75, resetAt }, fx.opt)
            let [code, out] = await run(runListCli, ['--quota'], quota)
            let quotas = out.filter((s) => s.includes('額度') && s.startsWith('    '))
            assert.deepEqual([code, quotas], [0, [NOTE, `    額度 API 贈送(每月): 剩 120.75 / 200 美元(推算)  重置: ${utc8(resetAt)}(UTC+8)`, NOTE]])
            assert.ok(out.indexOf(quotas[1]) === out.indexOf(NOTE) + 1 && out[out.indexOf(NOTE) - 1].startsWith('* a@x.com'), out.join('\n'))
            assert.ok(!(await run(runListCli, []))[1].join('\n').includes('贈送'))
        })

        it('讀不到者印原因與處置, 清單照常, 離開碼0', async function() {
            fs.writeFileSync(path.join(fx.opt.slotsRoot, '_credit.json'), '{')
            let [code, out] = await run(runListCli, ['--quota'], quota)
            let line = '    額度 API 贈送(每月): 讀不到(can not parse _credit.json); 處置見 node claudeCredit.mjs'
            assert.deepEqual([code, out.filter((s) => s.includes('贈送'))], [0, [line, line]])
        })

    })


    describe('根目錄之進入檔(假家目錄之真實子行程)', function() {

        let cli = (args, env = {}) => {
            let r = spawnSync(process.execPath, [fileURLToPath(new URL('../claudeCredit.mjs', import.meta.url)), ...args], {
                env: { ...process.env, USERPROFILE: fx.home, HOME: fx.home, CLAUDE_CONFIG_DIR: fx.opt.configDir, ...env },
                cwd: fx.root,
                encoding: 'utf8',
                windowsHide: true,
                timeout: 60000,
            })
            return [r.status, r.stdout.trim().split(/\r?\n/), r.stderr.trim()]
        }

        it('--reset 依本機時區解讀(含夏令時間), 記下該時區; 夏令時間開始而不存在之時刻拒絕', async function() {
            let y = new Date().getUTCFullYear() + 1 //明年之7月必晚於現在
            let set = (reset, TZ) => cli(['--set', 'a@x.com', '--amount', '200', '--remaining', '1', '--reset', reset], { TZ })
            let saved = () => {
                let c = JSON.parse(fs.readFileSync(path.join(fx.opt.slotsRoot, '_credit.json'), 'utf8'))['a@x.com']
                return [c.resetAt, c.timeZone]
            }
            for (let [reset, TZ, at] of [
                [`${y}-07-20 09:30`, 'America/New_York', `${y}-07-20T13:30:00.000Z`],
                [`${y}-12-20 09:30`, 'America/New_York', `${y}-12-20T14:30:00.000Z`],
                [`${y}-07-20 09:30`, 'Asia/Taipei', `${y}-07-20T01:30:00.000Z`],
                [`${y}-07-20 09:30`, 'UTC', `${y}-07-20T09:30:00.000Z`],
            ]) {
                let [code, out, err] = set(reset, TZ)
                assert.deepEqual([code, out], [0, [`已記下 a@x.com: 剩 1.00 / 200 美元, 重置 ${utc8(Date.parse(at))}(UTC+8)`]], err)
                assert.deepEqual(saved(), [at, TZ])
            }
            //美國夏令時間始於3月之第2個週日02:00, 該日02:30不存在
            let first = new Date(Date.UTC(y, 2, 1)).getUTCDay()
            let sunday = String(1 + (7 - first) % 7 + 7).padStart(2, '0')
            let [code, , err] = set(`${y}-03-${sunday} 02:30`, 'America/New_York')
            assert.deepEqual([code, err.split(/\r?\n/)[0]], [2, '--reset 須為本機時區之時刻, 格式 "YYYY-MM-DD HH:mm"'])
            assert.equal(set(`${y}-03-${sunday} 03:30`, 'America/New_York')[0], 0)
        })

        it('--add、不帶參數、參數錯誤之離開碼與輸出', function() {
            assert.deepEqual(cli(['--add', 'a@x.com', '--usd', '1.5']), [0, ['已記下 a@x.com 之花費 1.5 美元'], ''])
            assert.equal(cli([])[1][0], '尚未設定任何帳號之贈送額度')
            assert.equal(cli(['--help'])[0], 2)
        })

    })

})
