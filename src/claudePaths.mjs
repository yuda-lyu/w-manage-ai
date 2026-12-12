import fs from 'fs'
import os from 'os'
import path from 'path'
import isestr from 'wsemi/src/isestr.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'


//isPathStr, 路徑字串: 非空且不含NUL
let isPathStr = (v) => isestr(v) && !v.includes('\0')


/**
 * 取得Claude Code相關路徑與本套件之帳號槽位根目錄
 *
 * configDir: opt.configDir > 環境變數CLAUDE_CONFIG_DIR > ~/.claude
 * globalConfigPath: opt.globalConfigPath > (有CLAUDE_CONFIG_DIR時為<configDir>/.claude.json, 否則~/.claude.json)
 * slotsRoot: opt.slotsRoot > ~/.w-manage-ai/claude
 *
 * 三者皆為寫入目標(憑證、全域設定、槽位), 給了而無效(非字串、空字串、含NUL)即拋錯, 不改用預設; opt給了而非一般物件亦拋錯
 *
 * @param {Object} [opt={}] 輸入設定物件
 * @param {String} [opt.configDir] 輸入Claude Code設定資料夾(憑證所在)
 * @param {String} [opt.globalConfigPath] 輸入Claude Code全域設定檔(.claude.json)路徑
 * @param {String} [opt.slotsRoot] 輸入帳號槽位根目錄
 * @returns {Object} 回傳{ configDir, relocated, credPath, globalConfigPath, slotsRoot, credLocks, configLock }, relocated為設定資料夾是否由opt或環境變數指定
 */
function getClaudePaths(opt) {
    let rd = getOptReader('w-manage-ai getClaudePaths', opt)
    let desc = 'a non-empty string without NUL'
    let optConfigDir = rd.strict('configDir', '', isPathStr, desc)
    let optGlobalConfigPath = rd.strict('globalConfigPath', '', isPathStr, desc)
    let optSlotsRoot = rd.strict('slotsRoot', '', isPathStr, desc)

    let home = os.homedir()
    let envDir = process.env.CLAUDE_CONFIG_DIR
    let hasEnvDir = isestr(envDir)

    let configDir = path.resolve(optConfigDir || (hasEnvDir ? envDir : path.join(home, '.claude')))
    let globalConfigPath = path.resolve(optGlobalConfigPath || (hasEnvDir || optConfigDir ? path.join(configDir, '.claude.json') : path.join(home, '.claude.json')))
    let slotsRoot = path.resolve(optSlotsRoot || path.join(home, '.w-manage-ai', 'claude'))

    //Claude Code之鎖皆為資料夾鎖(proper-lockfile), 建資料夾成功即取得
    //憑證鎖: <configDir>/.oauth_refresh.lock(主), <configDir>.lock(舊版, 即~/.claude.lock), <configDir>/.storage-write.lock(2.1.346起見於程式字串, 位置待實測)
    //設定鎖: <globalConfigPath>.lock(即~/.claude.json.lock)
    let credLocks = [
        { dir: path.join(configDir, '.oauth_refresh.lock'), staleMs: 60000 },
        { dir: `${configDir}.lock`, staleMs: 60000 },
        { dir: path.join(configDir, '.storage-write.lock'), staleMs: 60000 },
    ]
    let configLock = { dir: `${globalConfigPath}.lock`, staleMs: 10000 }

    return {
        configDir,
        relocated: hasEnvDir || optConfigDir !== '',
        credPath: path.join(configDir, '.credentials.json'),
        globalConfigPath,
        slotsRoot,
        credLocks,
        configLock,
    }
}


/**
 * 解析claude執行檔: opt.claudeExe > VS Code外掛內建之最新版claude.exe > PATH上之claude
 *
 * opt.claudeExe決定所執行之程式, 給了而無效即拋錯, 不改用預設
 *
 * @param {Object} [opt={}] 輸入設定物件
 * @param {String} [opt.claudeExe] 輸入claude執行檔路徑
 * @returns {String} 回傳執行檔路徑或指令名
 */
function resolveClaudeExe(opt) {
    let rd = getOptReader('w-manage-ai resolveClaudeExe', opt)
    let claudeExe = rd.strict('claudeExe', '', isPathStr, 'a non-empty string without NUL')
    if (claudeExe !== '') {
        return claudeExe
    }

    let extRoot = path.join(os.homedir(), '.vscode', 'extensions')
    let best = null
    let names = []
    try {
        names = fs.readdirSync(extRoot)
    }
    catch (err) {
        names = []
    }
    for (let name of names) {
        let m = /^anthropic\.claude-code-(\d+)\.(\d+)\.(\d+)/.exec(name)
        if (!m) {
            continue
        }
        let exe = path.join(extRoot, name, 'resources', 'native-binary', process.platform === 'win32' ? 'claude.exe' : 'claude')
        if (!fs.existsSync(exe)) {
            continue
        }
        let ver = [Number(m[1]), Number(m[2]), Number(m[3])]
        let newer = !best || ver[0] > best.ver[0] || (ver[0] === best.ver[0] && (ver[1] > best.ver[1] || (ver[1] === best.ver[1] && ver[2] > best.ver[2])))
        if (newer) {
            best = { ver, exe }
        }
    }
    if (best) {
        return best.exe
    }
    return 'claude'
}


export { getClaudePaths, resolveClaudeExe }
