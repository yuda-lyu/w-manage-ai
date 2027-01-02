import './tools/testHome.mjs'
import fs from 'fs'
import path from 'path'
import assert from 'assert/strict'
import genPm from 'wsemi/src/genPm.mjs'
import WManageAi from '../src/WManageAi.mjs'
import { startLoop } from '../src/claudeLoop.mjs'
import { startKeep } from '../src/claudeKeep.mjs'
import { getClaudePaths } from '../src/claudePaths.mjs'
import { createFixture, recorder, observe, names, win } from './tools/claudeFixture.mjs'


let { startRotateClaude } = WManageAi


//常駐監看者之停止(R7): 只執行一次, 每次呼叫(重複、於'stop'事件之回調內、失敗後)皆得同一個Promise. 以事件為同步點, 全程用暫存資料夾

let fx = null
let p = null
let loops = []
let unhandled = []
let onUnhandled = (err) => unhandled.push(err)


let fpWatch = () => path.join(p.slotsRoot, '_watch.json')
let info = { mode: 'forever', threshold: 99.5, intervalMs: 20, log: '' }

//loop, 以真實登錄起一個計時迴圈; o可覆寫trace與onTick
let loop = (o = {}) => {
    let h = startLoop({ p, info, singleton: true, intervalMs: 20, stopPollMs: 20, trace: null, startInfo: {}, onTick: async () => {}, ...o })
    loops.push(h)
    return h
}

//result, Promise之結果(成功或失敗), 逾時者為'pending'
let result = (pm, ms = 5000) => Promise.race([pm.then((v) => ['ok', v], (err) => ['err', err]), observe(ms).then(() => ['pending'])])


describe('unit-claudeLoop', function() {
    this.timeout(60000)

    beforeEach(function() {
        fx = createFixture('loop')
        p = getClaudePaths(fx.opt)
        fs.mkdirSync(p.slotsRoot, { recursive: true })
        loops = []
        unhandled = []
        process.on('unhandledRejection', onUnhandled)
    })

    afterEach(async function() {
        await Promise.allSettled(loops.map(async (h) => result(h.stop('end'))))
        process.removeListener('unhandledRejection', onUnhandled)
        fx.cleanup()
    })

    it('同步重入: 於stop事件之回調內再呼叫stop者, 事件只發一次, 得同一個Promise, 原因為第一次者; 登錄移除', async function() {
        let stops = []
        let inner = []
        let h = loop({
            trace: (type, e) => {
                if (type === 'stop') {
                    stops.push(e)
                    if (stops.length < 5) {
                        inner.push(h.stop('again')) //上限供不合規格之實作結束
                    }
                }
            }
        })
        assert.ok(fs.existsSync(fpWatch()))
        let pm = h.stop('first')
        assert.equal(stops.length, 1)
        assert.deepEqual(stops, [{ n: 0, reason: 'first' }])
        assert.equal(inner.length, 1)
        assert.ok(inner[0] === pm, 'the same promise')
        assert.deepEqual(await result(pm), ['ok', undefined])
        assert.deepEqual(await h.done, { reason: 'first', n: 0 })
        assert.ok(!fs.existsSync(fpWatch()))
        assert.equal(stops.length, 1)
    })

    it('重複呼叫: 進行中、同一輪接連、結束後再呼叫皆得同一個Promise; 等進行中之執行結束才落定, 其後不再執行', async function() {
        let gate = genPm()
        let entered = genPm()
        let types = []
        let ticks = 0
        let h = loop({
            trace: (type) => types.push(type),
            onTick: async () => {
                ticks++
                entered.resolve()
                await gate
            },
        })
        await entered
        let pms = [h.stop('a'), h.stop('b')]
        assert.ok(pms[0] === pms[1], 'the same promise')
        assert.deepEqual(await result(pms[0], 50), ['pending'])
        assert.ok(fs.existsSync(fpWatch()), 'registered until the running check ends')
        gate.resolve()
        assert.deepEqual(await result(pms[0]), ['ok', undefined])
        assert.ok(h.stop('c') === pms[0], 'the same promise after the end')
        assert.deepEqual(await h.done, { reason: 'a', n: 1 })
        assert.ok(!fs.existsSync(fpWatch()))
        await observe(100)
        assert.deepEqual([ticks, types.filter((t) => t === 'stop').length, types.at(-1)], [1, 1, 'stop'])
    })

    it('非同步失敗: 進行中之執行失敗者, 每次呼叫皆得同一個以該錯誤拒絕之Promise; 登錄照常移除, done照常落定, 不留未處理之拒絕', async function() {
        let gate = genPm()
        let entered = genPm()
        let stops = 0
        let h = loop({
            trace: (type) => {
                stops += type === 'stop' ? 1 : 0
            },
            onTick: async () => {
                entered.resolve()
                await gate
            },
        })
        await entered
        let pms = [h.stop('a'), h.stop('b')]
        assert.ok(pms[0] === pms[1], 'the same promise')
        let err = new Error('tick failed')
        gate.reject(err)
        let r = await result(pms[0])
        assert.equal(r[0], 'err')
        assert.ok(r[1] === err, 'the original error')
        assert.ok(h.stop('c') === pms[0], 'the same promise after the failure')
        assert.deepEqual(await result(h.done), ['ok', { reason: 'a', n: 1 }])
        assert.ok(!fs.existsSync(fpWatch()))
        assert.equal(stops, 1)
        await observe(50)
        assert.deepEqual(unhandled, [])
    })

    it('同步拋錯: stop事件之函數拋錯者不同步拋出, 每次呼叫皆得同一個以該錯誤拒絕之Promise; 計時已停, 登錄移除, done落定', async function() {
        let err = new Error('trace failed')
        let stops = 0
        let ticks = 0
        let h = loop({
            trace: (type) => {
                if (type === 'stop') {
                    stops++
                    if (stops <= 2) { //上限使收尾得以停止不合規格之實作
                        throw err
                    }
                }
            },
            onTick: async () => {
                ticks++
            },
        })
        let pms = [h.stop('a'), h.stop('b')] //首次執行之前即停止
        assert.ok(pms[0] === pms[1], 'the same promise')
        let r = await result(pms[0])
        assert.equal(r[0], 'err')
        assert.ok(r[1] === err, 'the original error')
        assert.deepEqual(await result(h.done), ['ok', { reason: 'a', n: 0 }])
        assert.ok(!fs.existsSync(fpWatch()))
        await observe(100)
        assert.deepEqual([stops, ticks, unhandled], [1, 0, []])
    })

    it('stop事件發出時計時已停: 回調內核對isStopped為true', async function() {
        let seen = []
        let isStopped = null
        let h = loop({
            trace: (type) => {
                if (type === 'stop') {
                    seen.push(isStopped())
                }
            },
            onTick: async (o) => {
                isStopped = o.isStopped
                o.stop('inside')
            },
        })
        assert.deepEqual(await h.done, { reason: 'inside', n: 1 })
        assert.deepEqual(seen, [true])
    })

    it('startRotateClaude、startKeep: onTrace於stop事件再呼叫stop者同', async function() {
        fx.putLive('a')
        fx.putSlot('a')
        fx.putSlot('b')
        let starts = {
            rotate: (o) => startRotateClaude({ ...fx.opt, emails: names(['a', 'b']), threshold: 100, intervalMs: 3600000, singleton: true, funGetQuota: fx.quota({ a: [win(1)], b: [win(1)] }), ...o }),
            keep: (o) => startKeep({ ...fx.opt, claudeExe: process.execPath, intervalMs: 3600000, funGetQuota: async () => ({ ok: true, email: 'a@x.com', windows: [] }), ...o }),
        }
        for (let [name, start] of Object.entries(starts)) {
            let rec = recorder()
            let inner = []
            let h = start({
                onTrace: (e) => {
                    rec.onTrace(e)
                    if (e.type === 'stop' && inner.length < 5) {
                        inner.push(h.stop())
                    }
                }
            })
            loops.push(h)
            await rec.waitFor((e) => e.type === 'result', `${name} result`)
            let pm = h.stop()
            assert.equal(rec.events.filter((e) => e.type === 'stop').length, 1, name)
            assert.equal(inner.length, 1, name)
            assert.ok(inner[0] === pm, `${name}: the same promise`)
            assert.deepEqual(await result(pm), ['ok', undefined], name)
            assert.deepEqual(await h.done, { reason: 'manual', n: 1 }, name)
            assert.equal(rec.events.at(-1).type, 'stop', name)
        }
    })
})
