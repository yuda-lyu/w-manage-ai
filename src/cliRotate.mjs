import WManageAi from './WManageAi.mjs'
import { isEmail } from './claudeStore.mjs'
import { MIN_ACCOUNTS } from './claudeMulti.mjs'
import { getSessionHint } from './claudeSwitchLog.mjs'
import { SLOTS_BUSY_REASON, ALREADY_REASON } from './claudeRotate.mjs'
import { STOP_WAIT_MS } from './claudeWatch.mjs'
import { createKeepShow } from './cliKeep.mjs'
import { EXIT, makeEmit, parseFlags, maskCtl, toNum, toInt, watcherLines, stopWaitText, stopWatchText, onStopSignals, singleHelp } from './cliCommon.mjs'


let { rotateClaude, startRotateClaude, getWatchClaude, stopWatchClaude } = WManageAi


let usage = '用法: node claudeRotate.mjs [--emails a@x.com,b@x.com] [--threshold 99.5] [--interval 1 [--until-switched]] [--log 檔] | --status | --stop'


/**
 * 解析claudeRotate.mjs之命令列參數(不認得、缺值、重複、組合不當者拋錯)
 *
 * @param {Array} args 輸入參數陣列
 * @returns {Object} 回傳{ mode, emails, threshold, interval, untilSwitched, log }, mode為'once'、'watch'、'status'或'stop', emails未給為null, interval單位為分鐘(未給為0)
 */
function parseRotateArgs(args) {
    let o = parseFlags(args, { values: ['--emails', '--threshold', '--interval', '--log'], flags: ['--until-switched', '--status', '--stop'] })
    if (o['--status'] || o['--stop']) {
        if (o['--status'] && o['--stop']) {
            throw new Error('--status 與 --stop 不可並用')
        }
        if (Object.keys(o).length > 1) {
            throw new Error(`${o['--status'] ? '--status' : '--stop'} 不可與其他參數並用`)
        }
        return { mode: o['--status'] ? 'status' : 'stop', emails: null, threshold: 99.5, interval: 0, untilSwitched: false, log: '' }
    }
    let emails = null
    if (o['--emails'] !== undefined) {
        emails = o['--emails'].split(',').map((s) => s.trim()).filter((s) => s !== '')
        if (emails.length === 0) {
            throw new Error('--emails 須為逗號分隔之email')
        }
        for (let e of emails) {
            if (!isEmail(e)) {
                throw new Error('--emails 內有不是email之項目')
            }
        }
    }
    let threshold = o['--threshold'] === undefined ? 99.5 : toNum(o['--threshold'])
    if (!(threshold > 0 && threshold <= 100)) {
        throw new Error('--threshold 須為大於0且不超過100之數字')
    }
    let interval = 0
    if (o['--interval'] !== undefined) {
        interval = toInt(o['--interval'])
        if (!(interval >= 1 && interval <= 1440)) {
            throw new Error('--interval 須為1至1440之整數分鐘數')
        }
    }
    if (o['--until-switched'] && interval === 0) {
        throw new Error('--until-switched 須配 --interval')
    }
    return { mode: interval > 0 ? 'watch' : 'once', emails, threshold, interval, untilSwitched: o['--until-switched'] === true, log: o['--log'] ?? '' }
}


function toText(r, threshold) {
    let used = r.usedPercent === null ? '未知' : `${r.usedPercent}%`
    let cs = r.candidates.map((c) => {
        let s = { 'ok': '可用', 'blocked': '已達門檻', 'unknown': '額度未知', 'login-expired': '登入已過期', 'borrowed': '借用中(略過)', 'stale': '槽位可能過期(略過)', 'invalid-credentials': '須重新登入(略過)', 'unreadable': '槽位讀不到(略過)' }[c.state]
        return `${maskCtl(c.email)}:${s}${c.usedPercent === undefined ? '' : ` ${c.usedPercent}%`}${c.until ? ` 至${c.until}` : ''}`
    }).join('; ')
    let t = {
        'keep': `未達門檻, 續用 ${r.from}(${used} / ${threshold}%)`,
        'switched': `已切換: ${r.from}(${used}) -> ${r.to}${r.reason ? '(其額度未知, 下次檢查時確認)' : ''}`,
        'single': `帳號不足, 不動作: ${r.reason}`,
        'not-in-list': `使用中帳號 ${maskCtl(r.from) || '(無)'} 不在清單內, 不動作`,
        'quota-error': `查不到 ${r.from} 之額度, 不動作: ${r.reason}`,
        'exhausted': `${r.from} 已達門檻(${used}), 但清單內已無可用帳號`,
        'changed': r.reason === ALREADY_REASON ? `使用中之登入經查證本即屬 ${r.from}, 已更正全域設定, 不需切換` : '判斷期間使用中帳號已被他方切換, 不動作',
        'owner-unconfirmed': `未能確認使用中之登入屬於哪個帳號, 不切換, 下次再試: ${r.reason}`,
        'switch-incomplete': `前一次切換未完成, 不動作(以 node claudeSwitch.mjs <email> 切換至任一帳號即可處置): ${r.reason}`,
        'busy': r.reason === SLOTS_BUSY_REASON ? '槽位正在換新或寫入, 本次略過' : '另一個輪換正在執行, 本次略過',
        'error': `執行失敗: ${r.reason}${Array.isArray(r.missing) && r.missing.length > 0 ? `(未收錄: ${r.missing.join(', ')})` : ''}`,
    }[r.action]
    return `${t}${cs ? ` [${cs}]` : ''}${r.warnings.map((w) => `\n  注意: ${w}`).join('')}`
}


let errText = (err) => `執行失敗: ${err.message}${Array.isArray(err.missing) ? `(未收錄: ${err.missing.join(', ')})` : ''}${(err.warnings ?? []).map((w) => `\n  注意: ${w}`).join('')}`


let stopText = {
    'switched': '已切換至額度可用之帳號, 監看結束(until-switched)',
    'manual': '手動停止',
    'requested': '收到停止請求',
    'superseded': '登錄被他方接手',
}


/**
 * 執行claudeRotate.mjs(可注入, 供測試); 回傳離開碼
 *
 * @param {Array} args 輸入命令列參數
 * @param {Object} [env={}] 輸入執行環境: opt為轉傳各函數之設定(slotsRoot、configDir、globalConfigPath、funGetQuota), extra為另轉傳startRotateClaude之設定, out為輸出函數, now為取現在時間之函數, onStart為常駐啟動後以控制代碼呼叫之函數, handleSignals為是否接收SIGINT與SIGTERM並正常停止(進行中之檢查與維持處理完才結束, 其間再收到者不中斷), env為切換後提示所讀之環境變數(預設process.env)
 * @returns {Promise} 回傳Promise, resolve為離開碼: 0=正常(未達門檻、已切換、不在清單、另一個輪換執行中、已有監看者、監看正常結束); 1=執行失敗、查不到額度、前一次切換未完成、未能確認使用中之登入屬於哪個帳號(以上只檢查一次時)、停止請求逾時; 2=參數錯誤; 3=清單內已無可用帳號; 4=本機可用帳號不足2個
 */
async function runRotateCli(args, env = {}) {
    let opt = env.opt ?? {}
    let out = env.out ?? ((s) => console.log(s))
    let cfg = null
    try {
        cfg = parseRotateArgs(args)
    }
    catch (err) {
        let printErr = env.err ?? ((s) => console.error(s))
        printErr(`${err.message}\n${usage}`)
        return EXIT.usage
    }
    let emit = makeEmit({ out, logPath: cfg.log, now: env.now })
    //emitResult, 印一次輪換之結果; 實際切換後另印一行提示(已開啟之session能否接續取決於環境變數, 見getSessionHint)
    let emitResult = (r) => {
        emit(toText(r, cfg.threshold))
        if (r.action === 'switched') {
            emit(getSessionHint(env.env ?? process.env))
        }
    }
    //helpSingle, 帳號不足之說明; 數字取輪換判定所用者: r.accounts為可用帳號數, r.slots為清單之帳號數(未給--emails者為全部槽位數)
    let helpSingle = (r) => {
        if (cfg.emails !== null) {
            emit(r.slots === r.accounts
                ? `輪換清單(--emails)只有 ${r.accounts} 個帳號, 至少需要 ${MIN_ACCOUNTS} 個; 請給至少 ${MIN_ACCOUNTS} 個帳號, 或省略 --emails 取全部槽位`
                : `輪換清單(--emails)有 ${r.slots} 個帳號, 其中 ${r.accounts} 個可用, 至少需要 ${MIN_ACCOUNTS} 個可用帳號; 登入已過期或標記可能過期者以 node claudeLogin.mjs <email> 重新登入`)
            return
        }
        for (let line of singleHelp(r.accounts, r.slots)) {
            emit(line)
        }
    }

    if (cfg.mode === 'status') {
        try {
            let w = await getWatchClaude(opt)
            emit(w === null ? '無(本機沒有存活之監看者)' : `監看者執行中:\n  ${watcherLines(w).join('\n  ')}`)
            return EXIT.ok
        }
        catch (err) {
            emit(errText(err))
            return EXIT.fail
        }
    }

    if (cfg.mode === 'stop') {
        try {
            let r = await stopWatchClaude({
                ...opt,
                ...(env.stopOpt ?? {}),
                onTrace: (e) => {
                    if (e.type === 'request') {
                        emit(stopWaitText(e.timeoutMs))
                    }
                    env.stopOpt?.onTrace?.(e)
                },
            })
            emit(stopWatchText(r))
            return r.ok ? EXIT.ok : EXIT.fail
        }
        catch (err) {
            emit(errText(err))
            return EXIT.fail
        }
    }

    if (cfg.mode === 'once') {
        try {
            let r = await rotateClaude({ ...opt, emails: cfg.emails, threshold: cfg.threshold })
            emitResult(r)
            if (r.action === 'single') {
                helpSingle(r)
            }
            return { 'quota-error': EXIT.fail, 'switch-incomplete': EXIT.fail, 'owner-unconfirmed': EXIT.fail, 'exhausted': EXIT.exhausted, 'single': EXIT.single }[r.action] ?? EXIT.ok
        }
        catch (err) {
            emit(errText(err))
            return EXIT.fail
        }
    }

    //常駐: 一律singleton(已有監看者即印其資訊並離開, 不另起)
    let handle = null
    let single = false
    let first = true
    let shown = '' //上一次印出之未完成切換、錯誤或未能確認帳號, 狀態未變者不逐次重複
    try {
        handle = startRotateClaude({
            ...opt,
            emails: cfg.emails,
            threshold: cfg.threshold,
            intervalMs: cfg.interval * 60000,
            stopAfterSwitch: cfg.untilSwitched,
            singleton: true,
            logPath: cfg.log,
            onKeep: createKeepShow(emit), //順帶維持登入而有動作或須處置者
            ...(env.extra ?? {}),
            onResult: (r) => {
                let text = ['switch-incomplete', 'owner-unconfirmed', 'error'].includes(r.action) ? toText({ ...r, candidates: [] }, cfg.threshold) : '' //候選之明細每次可能不同, 不計
                if (text === '' || text !== shown) {
                    emitResult(r)
                }
                shown = text
                if (first) {
                    first = false
                    if (r.action === 'single') {
                        //本機帳號不足: 說明後結束(開機排程之心跳會於備妥帳號後重新拉起)
                        single = true
                        helpSingle(r)
                        handle.stop()
                    }
                }
            },
        })
    }
    catch (err) {
        if (err.watcher) {
            emit(`已有監看者在執行, 不另起:\n  ${watcherLines(err.watcher).join('\n  ')}`)
            return EXIT.ok
        }
        emit(errText(err))
        return EXIT.fail
    }
    emit(`開始常駐, 每${cfg.interval}分鐘檢查一次, 門檻${cfg.threshold}%, 模式${cfg.untilSwitched ? 'until-switched(切換後結束)' : 'forever'}, 清單: ${cfg.emails === null ? '全部槽位' : cfg.emails.join(', ')}`)
    if (env.onStart) {
        env.onStart(handle)
    }
    let off = env.handleSignals
        ? onStopSignals(() => {
            emit(stopWaitText(STOP_WAIT_MS))
            handle.stop()
        })
        : null
    let d = await handle.done
    off?.()
    emit(`監看已停止: ${single ? '本機帳號不足, 備妥後再啟動' : (stopText[d.reason] ?? d.reason)}`)
    if (single) {
        return EXIT.single
    }
    return d.reason === 'superseded' ? EXIT.fail : EXIT.ok
}


export { parseRotateArgs, runRotateCli }
