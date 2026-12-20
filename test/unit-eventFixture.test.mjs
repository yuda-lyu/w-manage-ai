import './tools/testHome.mjs'
import net from 'net'
import assert from 'assert'
import { createEventFixture, getFreePort } from './tools/eventFixture.mjs'


//測試輔助tools/eventFixture.mjs之守門: 夾具中樞之取埠


describe('unit-eventFixture', function() {
    this.timeout(120000)

    describe('夾具中樞之取埠', () => {
        let fx = null
        let busy = null

        beforeEach(async () => {
            busy = net.createServer()
            await new Promise((resolve) => busy.listen(0, '127.0.0.1', resolve))
        })

        afterEach(async () => {
            await new Promise((resolve) => busy.close(resolve))
            await fx.cleanup()
        })

        //picker, 依序回傳ports(用盡後一直回傳最後一個), 並記錄取號次數
        let picker = (ports) => {
            let st = { calls: 0 }
            st.pickPort = async () => ports[Math.min(st.calls++, ports.length - 1)]
            return st
        }

        it('取得之埠於監聽前被占走者換埠重取', async () => {
            let free = await getFreePort()
            let st = picker([busy.address().port, free])
            fx = createEventFixture('fixture-port', { pickPort: st.pickPort })
            let hub = await fx.startHub()
            assert.strictEqual(hub.port, free)
            assert.strictEqual(st.calls, 2)
        })

        it('一直被占用者至多取5次即拋出原錯誤; 指定埠者不換埠', async () => {
            let st = picker([busy.address().port])
            fx = createEventFixture('fixture-port', { pickPort: st.pickPort })
            await assert.rejects(fx.startHub(), (err) => err.code === 'HUB_START' && err.message.includes('已被占用'))
            assert.strictEqual(st.calls, 5)
            await assert.rejects(fx.startHub({ port: busy.address().port }), (err) => err.code === 'HUB_START')
            assert.strictEqual(st.calls, 5)
        })

        it('與埠無關之啟動失敗(資料庫被同一事件根之中樞鎖住)不重取', async () => {
            let st = picker([await getFreePort(), await getFreePort()])
            fx = createEventFixture('fixture-port', { pickPort: st.pickPort })
            await fx.startHub()
            await assert.rejects(fx.startHub(), (err) => err.code === 'HUB_START' && !err.message.includes('已被占用'))
            assert.strictEqual(st.calls, 2)
        })
    })
})
