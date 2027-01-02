import once from 'lodash-es/once.js'
import genPm from 'wsemi/src/genPm.mjs'
import { registerWatch, heartbeatWatch, unregisterWatch, readStopRequest, removeStopRequest } from './claudeWatch.mjs'


/**
 * 常駐監看者共用之計時迴圈(startRotateClaude與claudeKeep.mjs --interval): 啟動後立即執行一次, 其後於每次結束後隔intervalMs再執行(不重疊)
 *
 * singleton為true時(R9)先同步登錄為本機唯一之監看者(已有存活者即拋錯, 先於任何計時器), 每次執行與等待期間更新心跳(被他方接手即停止, reason為'superseded'), 每stopPollMs檢查指名自己之停止請求(reason為'requested'), 停止時只刪除仍屬自己之登錄.
 * 本函數發出之事件為'start'、'check'、'heartbeat'、'wait'、'stop'; 其餘由onTick自行發出. 呼叫stop後不再有事件.
 *
 * @param {Object} o 輸入設定物件
 * @param {Object} o.p 輸入getClaudePaths之結果(另可帶watchName為登錄之檔名主幹, 見claudeWatch)
 * @param {Object} o.info 輸入登錄內容{ mode, threshold, intervalMs, log }
 * @param {Boolean} o.singleton 輸入是否登錄為本機唯一之監看者
 * @param {Number} o.intervalMs 輸入間隔毫秒
 * @param {Number} o.stopPollMs 輸入檢查停止請求與更新心跳之間隔毫秒
 * @param {Function} o.trace 輸入getTrace之結果, 可為null
 * @param {Object} o.startInfo 輸入'start'事件之內容
 * @param {Function} o.onTick 輸入每次執行之async函數, 格式為({ n, isStopped, stop }) => Promise, 不得拋錯; 執行期間可能已停止, 每次等待後須以isStopped()核對
 * @returns {Object} 回傳{ stop, done }: stop(reason)停止並回傳Promise, 於進行中之執行結束後resolve, 重複呼叫(含於'stop'事件之回調內)回傳同一個Promise, 原因以第一次者為準; done為Promise, 於停止並移除登錄後resolve為{ reason, n }
 */
function startLoop({ p, info, singleton, intervalMs, stopPollMs, trace, startInfo, onTick }) {
    let id = singleton ? registerWatch(p, info) : null

    let stopped = false
    let pmStop = genPm()
    let n = 0
    let timer = null
    let poller = null
    let running = null
    let lastBeat = Date.now()
    let resolveDone = null
    let done = new Promise((resolve) => {
        resolveDone = resolve
    })
    let isStopped = () => stopped

    //beat, 更新心跳; 登錄被他方接手即停止; 讀寫失敗(如登錄暫時讀不到)留待下次
    let beat = () => {
        if (!id || stopped) {
            return
        }
        lastBeat = Date.now()
        let ok = true
        try {
            ok = heartbeatWatch(p, id, info)
        }
        catch (err) {
            return
        }
        if (!ok) {
            stop('superseded')
            return
        }
        if (trace) {
            trace('heartbeat', { n })
        }
    }

    let tick = async () => {
        timer = null
        n++
        let k = n
        if (trace) {
            trace('check', { n: k })
        }
        beat()
        if (stopped) {
            //心跳發現登錄已被他方接手而停止, 本次不再執行(不得於已停止後仍切換帳號)
            return
        }
        await onTick({ n: k, isStopped, stop })
        if (stopped) {
            return
        }
        beat()
        if (stopped) {
            return
        }
        timer = setTimeout(run, intervalMs)
        if (trace) {
            trace('wait', { n: k, delayMs: intervalMs })
        }
    }

    let run = () => {
        running = tick().finally(() => {
            running = null
        })
    }

    //poll, 等待與執行期間每stopPollMs檢查停止請求(只回應指名自己者), 並於到期時更新心跳
    let poll = () => {
        if (stopped || !id) {
            return
        }
        let rq = readStopRequest(p)
        if (rq && rq.pid === id.pid && rq.startedAt === id.startedAt) {
            stop('requested')
            return
        }
        if (Date.now() - lastBeat >= Math.min(intervalMs, 60000)) {
            beat()
        }
    }

    //close, 停止: 先停計時再發出事件, 不論其後成敗皆移除登錄並使done落定
    let close = async (reason) => {
        stopped = true
        if (timer) {
            clearTimeout(timer)
            timer = null
        }
        if (poller) {
            clearInterval(poller)
            poller = null
        }
        let m = n
        try {
            if (trace) {
                trace('stop', { n: m, reason })
            }
            await running
        }
        finally {
            if (id) {
                //結束前刪除指名自己之請求檔並移除登錄(只刪仍屬自己者); 失敗者留待他方依心跳判定殘留
                try {
                    removeStopRequest(p, id)
                    unregisterWatch(p, id)
                }
                catch (err) {
                    //登錄暫時無法讀寫
                }
            }
            resolveDone({ reason, n: m })
        }
    }

    //stop, 停止只執行一次, 每次呼叫皆得同一個Promise: 該Promise先於執行而存在, 故於'stop'事件之回調內再呼叫者亦同
    let closeOnce = once(async (reason) => {
        try {
            pmStop.resolve(await close(reason))
        }
        catch (err) {
            pmStop.reject(err)
        }
    })
    let stop = (reason) => {
        closeOnce(reason)
        return pmStop
    }

    if (trace) {
        trace('start', startInfo)
    }
    if (id) {
        poller = setInterval(poll, stopPollMs)
    }
    timer = setTimeout(run, 0)

    return { stop, done }
}


export { startLoop }
