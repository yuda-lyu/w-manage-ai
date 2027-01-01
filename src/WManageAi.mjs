import { getClaudePaths, resolveClaudeExe } from './claudePaths.mjs'
import { loginClaude, captureClaude, listClaude, getActiveClaude, switchClaude } from './claudeAccounts.mjs'
import { keepClaude } from './claudeKeep.mjs'
import { setClaudeCredit, addClaudeCreditUsage, listClaudeCredits, removeClaudeCredit } from './claudeCredit.mjs'
import { rotateClaude, startRotateClaude } from './claudeRotate.mjs'
import { openClaudeIdle, restoreClaudeSession } from './claudeIdle.mjs'
import { getWatchClaude, stopWatchClaude } from './claudeWatch.mjs'


/**
 * 管理多個AI訂閱帳號之登入、切換與依額度自動輪換
 *
 * @namespace WManageAi
 */
let WManageAi = {
    getClaudePaths,
    resolveClaudeExe,
    loginClaude,
    captureClaude,
    listClaude,
    getActiveClaude,
    switchClaude,
    keepClaude,
    rotateClaude,
    startRotateClaude,
    openClaudeIdle,
    restoreClaudeSession,
    getWatchClaude,
    stopWatchClaude,
    setClaudeCredit,
    addClaudeCreditUsage,
    listClaudeCredits,
    removeClaudeCredit,
}


export default WManageAi
