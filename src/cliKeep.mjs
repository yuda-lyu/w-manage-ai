import WManageAi from './WManageAi.mjs'
import { keepOnce, startKeep, IN_USE, RENEWED, NOT_OWNER, KEEP_EVERY_MS } from './claudeKeep.mjs'
import { NO_COPY } from './claudeAccounts.mjs'
import { getWatch, stopWatch, KEEP_WATCH_NAME, STOP_WAIT_MS } from './claudeWatch.mjs'
import { isRefusedName, BAD_NAME } from './claudeStore.mjs'
import { EXIT, makeEmit, parseFlags, maskCtl, BAD_NAME_REMEDY, toInt, watcherLines, stopWaitText, stopWatchText, signedOutText, onStopSignals } from './cliCommon.mjs'


let { getClaudePaths, getWatchClaude } = WManageAi


let usage = '用法: node claudeKeep.mjs [--interval 10] | --status | --stop'


/**
 * 解析claudeKeep.mjs之命令列參數(不認得、缺值、重複、組合不當者拋錯)
 *
 * @param {Array} args 輸入參數陣列
 * @returns {Object} 回傳{ mode, interval }, mode為'once'、'watch'、'status'或'stop', interval單位為分鐘(未給為0)
 */
function parseKeepArgs(args) {
    let o = parseFlags(args, { values: ['--interval'], flags: ['--status', '--stop'] })
    if (Object.keys(o).length > 1) {
        throw new Error('--interval、--status 與 --stop 不可並用')
    }
    if (o['--status'] || o['--stop']) {
        return { mode: o['--status'] ? 'status' : 'stop', interval: 0 }
    }
    if (o['--interval'] === undefined) {
        return { mode: 'once', interval: 0 }
    }
    let interval = toInt(o['--interval'])
    if (!(interval >= 1 && interval <= 1440)) {
        throw new Error('--interval 須為1至1440之整數(分鐘)')
    }
    return { mode: 'watch', interval }
}


let inUseText = {
    [IN_USE.borrowed]: '另一行程正借用此帳號執行 Claude Code, 不換新',
    [IN_USE.other]: '另一設定資料夾正在使用此帳號, 不換新',
    [IN_USE.live]: 'Claude Code 正在使用此帳號, 不換新',
    [IN_USE.mixed]: '使用中之憑證與全域設定尚不屬同一帳號(登入或切換進行中), 不換新',
    [IN_USE.noFile]: '全域設定記為此帳號而找不到其憑證檔, 不換新',
    [IN_USE.unsure]: '認不出使用中之登入屬於哪個帳號, 可能即此帳號, 不換新',
}


//blockedText, 切換到該帳號(a)必遭拒絕之原因, 可切換者為''
function blockedText(a) {
    if (isRefusedName(a.email)) {
        return '此帳號之 email 不可作帳號名稱'
    }
    if (a.noSlot) {
        return '此帳號沒有槽位'
    }
    if (a.unreadable) {
        return `此帳號之槽位讀不到 ${a.unreadable}`
    }
    if (a.relogin) {
        return '此帳號之槽位之登入已不可用'
    }
    return a.stale ? '此帳號之槽位可能過期' : ''
}


//notOwnerText, 使用中之登入屬於另一帳號者(a為全域設定所記之帳號)之結果與處置: 切換時會先保住使用中之登入; 此帳號切換過去必遭拒絕(見blockedText)者不建議切換到它, 改為先登入; 所屬帳號見同時印出之警告
function notOwnerText(a) {
    let why = blockedText(a)
    let done = {
        'saved': '已存回該帳號之槽位',
        'current': '該帳號之槽位已是最新',
        'slot-newer': '該帳號之槽位之登入較新, 不以舊登入覆寫',
        'no-slot': `該帳號沒有槽位, 已備份使用中之登入; ${why === ''
            ? '請執行 node claudeSwitch.mjs <email> 切換到要使用之帳號(會先備份), 或執行 node claudeLogin.mjs 收錄該帳號'
            : '請執行 node claudeLogin.mjs 收錄該帳號, 或執行 node claudeSwitch.mjs <email> 切換到此帳號以外之帳號(會先備份)'}`,
    }[a.state]
    let use = a.state === 'no-slot' ? [] : [`要使用此帳號請執行 node claudeSwitch.mjs ${a.email}`]
    let first = [isRefusedName(a.email) ? `${why}, 不可切換過去` : `${why}, 切換過去之前請先執行 node claudeLogin.mjs ${a.email} ${a.noSlot ? '' : '重新'}登入(會開瀏覽器)`]
    return ['使用中之登入屬於另一帳號, ' + done, ...(why === '' ? use : first)].join('; ')
}


//STATE_TEXT, 各狀態之文字(a為keepClaude之結果之一列); STATE_EXIT, 各狀態於執行一次時之離開碼; 兩者之鍵須等於程式會回之全部狀態(守門測試取自原始碼)
let STATE_TEXT = {
    'current': () => '槽位已是最新',
    'saved': () => '已把較新之憑證存回槽位',
    'settling': (a) => `${a.reason} 剛變動未滿 60 秒, 本次不存回`,
    'no-slot': () => '尚無槽位(以 node claudeCapture.mjs 收錄)',
    'slot-newer': () => '槽位之登入較新(曾以 claudeLogin 重新登入), 不以舊登入覆寫',
    'unconfirmed': (a) => `未能確認這次登入屬於哪個帳號(${a.reason}), 下次再試`,
    'unknown': (a) => `認不出這次登入屬於哪個帳號, ${a.reason.includes(NO_COPY) ? '且未能備份使用中之憑證(槽位根目錄之 _backup 寫不進去)' : '已備份使用中之憑證(槽位根目錄之 _backup/kept-live-credentials.json.<時間>.bak)'}; 請執行 node claudeLogin.mjs <email> 登入要使用之帳號(會開瀏覽器), 其後再於 Claude Code 登入`,
    'valid': (a) => `access token 尚未到期, 不需換新${a.stale ? '; 可能過期, 到期後自動試換' : ''}`,
    'renewed': (a) => (a.reason === RENEWED.earlier ? '先前已換新, 已清除「可能過期」標記' : `已換新${a.reason === RENEWED.cleared ? ', 已清除「可能過期」標記' : ''}`),
    'in-use': (a) => inUseText[a.reason],
    'failed': (a) => (a.active ? `存回未成(${a.reason})` : `換新未成(${a.reason}), 下次再試`),
    'relogin': (a) => `須重新登入: 請使用者${a.active ? '於 Claude Code 執行 /login' : `執行 node claudeLogin.mjs ${a.email}(會開瀏覽器)`}`,
    'busy': () => '槽位正由另一行程使用, 本次略過',
    'unreadable': (a) => (a.reason === BAD_NAME ? BAD_NAME_REMEDY : `讀不到 ${a.reason}, 本次略過: 請使用者執行 node claudeLogin.mjs ${a.email} 重新登入(會開瀏覽器)`),
}
let STATE_EXIT = {
    'current': EXIT.ok,
    'saved': EXIT.ok,
    'settling': EXIT.ok,
    'no-slot': EXIT.ok,
    'slot-newer': EXIT.ok,
    'unconfirmed': EXIT.ok,
    'unknown': EXIT.fail,
    'valid': EXIT.ok,
    'renewed': EXIT.ok,
    'in-use': EXIT.ok,
    'failed': EXIT.fail,
    'relogin': EXIT.relogin,
    'busy': EXIT.ok,
    'unreadable': EXIT.fail,
}


//accountText, 一個帳號之結果; 使用中者之處置與其餘者不同, 其登入已被清空者(帶slot)之說法同claudeList
function accountText(a) {
    if (a.state === 'relogin' && a.slot) {
        return signedOutText(a.email, { ...a.slot, ...(a.slot.reason === BAD_NAME ? { state: 'bad-name' } : {}), stale: a.stale === true })
    }
    if (a.reason === NOT_OWNER) {
        return `使用中, ${notOwnerText(a)}`
    }
    return (a.active ? '使用中, ' : '') + STATE_TEXT[a.state](a)
}


let accountLine = (a) => `${a.active ? '*' : ' '} ${maskCtl(a.email) || '(全域設定沒有帳號)'}  ${accountText(a)}`


//troubleText, 整輪未執行者之說明, 已執行者為''
let troubleText = (r) => ({
    'switch-incomplete': `前一次切換未完成, 不動作(以 node claudeSwitch.mjs <email> 切換至任一帳號即可處置): ${r.reason}`,
    'error': `執行失敗: ${r.reason}`,
}[r.action] ?? '')


//isWorthShown, 常駐者是否印該帳號之結果: 有動作或須處置者; 使用中之登入屬於另一帳號而其槽位已是最新者, 處置已於警告寫明, 不另印
let isWorthShown = (a) => ['saved', 'renewed', 'relogin', 'failed', 'unreadable', 'unconfirmed', 'unknown'].includes(a.state) || (a.reason === NOT_OWNER && a.state !== 'current')


//createKeepShow, 常駐者(本檔與claudeRotate)印維持登入之結果: 只印有動作或須處置者, 與上次相同者不重複
function createKeepShow(emit) {
    let shown = new Map()
    let show = (key, text) => {
        if (text !== '' && shown.get(key) !== text) {
            emit(text)
        }
        shown.set(key, text)
    }
    return (r) => {
        show('trouble', troubleText(r))
        for (let a of r.accounts) {
            show(`account ${a.email}`, isWorthShown(a) ? accountLine(a) : '')
        }
        show('warnings', r.warnings.map((w) => `注意: ${w}`).join('\n'))
    }
}


//exitOf, 執行一次之離開碼: 各帳號之離開碼(STATE_EXIT)中, 須重新登入者優先, 其次為未成者
function exitOf(r) {
    if (r.action !== 'done') {
        return EXIT.fail
    }
    let codes = r.accounts.map((a) => STATE_EXIT[a.state])
    return [EXIT.relogin, EXIT.fail].find((code) => codes.includes(code)) ?? EXIT.ok
}


//coveredLines, 已有自動切換之監看者時之說明(逐行): 它每次檢查後查距上次維持是否已滿KEEP_EVERY_MS, 故實際間隔為其檢查間隔之整數倍
function coveredLines(w) {
    let i = w.intervalMs / 60000
    let every = KEEP_EVERY_MS / 60000
    return [
        `已有自動切換之監看者在執行, 它約每${Math.max(i, Math.ceil(every / i) * i)}分鐘順帶維持各帳號之登入, 不另起:`,
        ...watcherLines(w).map((line) => `  ${line}`),
        ...(w.mode === 'until-switched' ? ['該監看者切換後即結束, 屆時須另行啟動 claudeKeep'] : []),
    ]
}


/**
 * 執行claudeKeep.mjs(可注入, 供測試); 回傳離開碼
 *
 * @param {Array} args 輸入命令列參數
 * @param {Object} [env={}] 輸入執行環境: opt為轉傳各函數之設定(slotsRoot、configDir、globalConfigPath、claudeExe、funGetQuota、switchLog), inner為keepWith之內部設定(測試用), extra為另轉傳startKeep之設定, stopOpt為停止時之設定, out與err為輸出函數, now為取現在時間之函數, onStart為常駐啟動後以控制代碼呼叫之函數, handleSignals為是否接收SIGINT與SIGTERM並正常停止(進行中之帳號處理完才結束, 其間再收到者不中斷)
 * @returns {Promise} 回傳Promise, resolve為離開碼: 0=正常(含沒有動作、使用中之登入屬於另一帳號而已存回其槽位或備份、未能確認使用中之登入屬於哪個帳號、已有監看者、監看正常結束); 1=執行失敗、有帳號未成或讀不到、認不出使用中之登入屬於哪個帳號、前一次切換未完成、停止請求逾時; 2=參數錯誤; 5=有帳號須重新登入(只執行一次時)
 */
async function runKeepCli(args, env = {}) {
    let opt = env.opt ?? {}
    let out = env.out ?? ((s) => console.log(s))
    let printErr = env.err ?? ((s) => console.error(s))
    let cfg = null
    try {
        cfg = parseKeepArgs(args)
    }
    catch (err) {
        printErr(`${err.message}\n${usage}`)
        return EXIT.usage
    }
    try {
        let keepPaths = () => ({ ...getClaudePaths(opt), watchName: KEEP_WATCH_NAME })
        if (cfg.mode === 'status') {
            let w = getWatch(keepPaths())
            out(w === null ? '無(本機沒有存活之維持登入監看者)' : `維持登入之監看者執行中:\n  ${watcherLines(w).join('\n  ')}`)
            return EXIT.ok
        }
        if (cfg.mode === 'stop') {
            let trace = (type, e) => {
                if (type === 'request') {
                    out(stopWaitText(e.timeoutMs))
                }
            }
            let r = await stopWatch(keepPaths(), { ...env.stopOpt, trace })
            out(stopWatchText(r))
            return r.ok ? EXIT.ok : EXIT.fail
        }
        if (cfg.mode === 'once') {
            let { r, stopped } = await runOnce({ ...env, opt, out })
            let trouble = troubleText(r)
            let count = r.accounts.filter((a) => a.email !== '').length //全域設定沒有帳號而認不出使用中之登入者之列(email為'')不是帳號
            if (trouble !== '') {
                out(trouble)
            }
            else if (stopped) {
                out(`已停止, 處理了 ${count} 個帳號, 其餘未處理`)
            }
            else if (count === 0) {
                out('尚無槽位, 請先執行 node claudeLogin.mjs 或 node claudeCapture.mjs')
            }
            for (let line of [...r.accounts.map(accountLine), ...r.warnings.map((w) => `  注意: ${w}`)]) {
                out(line)
            }
            return exitOf(r)
        }
        return await runWatch(cfg, { ...env, opt, out })
    }
    catch (err) {
        printErr(`執行失敗: ${err.message}`)
        return EXIT.fail
    }
}


//runOnce, 執行一次; 收到停止訊號者, 進行中之帳號處理完才結束(中斷換新可能遺失剛核發之權杖), 其餘不再開始. 監聽器留到結束為止: 再按一次亦不中斷
async function runOnce({ opt, inner, out, handleSignals }) {
    let stopped = false
    let off = handleSignals
        ? onStopSignals(() => {
            stopped = true
            out('收到停止訊號, 進行中之帳號處理完即結束')
        })
        : null
    try {
        let r = await keepOnce(opt, { ...inner, isStopped: () => stopped })
        return { r, stopped }
    }
    finally {
        off?.()
    }
}


//runWatch, 常駐: 一台一個; 已有自動切換之監看者者不另起(它已順帶執行), 執行中才出現者該次略過而不結束
async function runWatch(cfg, env) {
    let { opt, out } = env
    let emit = makeEmit({ out, logPath: '', now: env.now })
    let lines = (texts) => texts.forEach((t) => emit(t))
    let rotating = await getWatchClaude(opt)
    if (rotating !== null) {
        lines(coveredLines(rotating))
        return EXIT.ok
    }

    let show = createKeepShow(emit)
    let covered = false
    let onResult = (r) => {
        if (r.action === 'covered') {
            if (!covered) {
                emit('自動切換之監看者已啟動, 由它順帶維持, 本監看者其間略過')
            }
            covered = true
            return
        }
        if (covered) {
            emit('自動切換之監看者已不在, 恢復由本監看者維持')
        }
        covered = false
        show(r)
    }

    let handle = null
    try {
        handle = startKeep({ ...opt, intervalMs: cfg.interval * 60000, ...(env.extra ?? {}), onResult }, env.inner)
    }
    catch (err) {
        if (err.watcher) {
            lines(['已有維持登入之監看者在執行, 不另起:', ...watcherLines(err.watcher).map((line) => `  ${line}`)])
            return EXIT.ok
        }
        throw err
    }
    emit(`開始常駐, 每${cfg.interval}分鐘維持一次各帳號之登入`)
    env.onStart?.(handle)
    let off = env.handleSignals
        ? onStopSignals(() => {
            emit(stopWaitText(STOP_WAIT_MS))
            handle.stop()
        })
        : null
    let d = await handle.done
    off?.()
    emit(`維持登入之監看已停止: ${{ manual: '手動停止', requested: '收到停止請求', superseded: '登錄被他方接手' }[d.reason]}`)
    return d.reason === 'superseded' ? EXIT.fail : EXIT.ok
}


export { parseKeepArgs, accountText, STATE_TEXT, STATE_EXIT, createKeepShow, runKeepCli }
