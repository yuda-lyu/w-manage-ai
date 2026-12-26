import fs from 'fs'
import path from 'path'


//claude執行檔之替身(unit-claudeKeep、unit-cliKeep使用): 於指定資料夾建立啟動檔, 供opt.claudeExe指定; 行為見claudeStubCli.mjs
//Windows為npm全域安裝所產生之claude.cmd形式(execCli認得此形式, 改以node直接執行其入口檔), 其他平台為shebang檔

/**
 * 建立替身
 *
 * @param {String} root 輸入測試之暫存根
 * @returns {Object} 回傳{ dir, exe, plan, calls, fp }: plan(o)寫入各槽位之行為({ default, '<槽位名>': { mode, code, expiresIn, extras } }), calls()為至今之呼叫紀錄陣列, fp(name)為替身資料夾內之檔案路徑
 */
function createClaudeStub(root) {
    let dir = path.join(root, 'bin')
    let entry = path.join(dir, 'node_modules', 'claude-stub', 'cli.mjs')
    fs.mkdirSync(path.dirname(entry), { recursive: true })
    let code = `globalThis.claudeStubDir = ${JSON.stringify(dir)}\nawait import(${JSON.stringify(new URL('./claudeStubCli.mjs', import.meta.url).href)})\n`
    fs.writeFileSync(entry, code)
    let exe = path.join(dir, process.platform === 'win32' ? 'claude.cmd' : 'claude')
    if (process.platform === 'win32') {
        fs.writeFileSync(exe, [
            '@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0', '',
            'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"', '  SET PATHEXT=%PATHEXT:;.JS;=;%', ')', '',
            'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\claude-stub\\cli.mjs" %*', '',
        ].join('\r\n'))
    }
    else {
        fs.writeFileSync(exe, `#!${process.execPath}\nimport(${JSON.stringify(entry)})\n`, { mode: 0o755 })
    }
    let fp = (name) => path.join(dir, name)
    let plan = (o) => fs.writeFileSync(fp('plan.json'), JSON.stringify(o))
    let calls = () => (fs.existsSync(fp('calls.jsonl')) ? fs.readFileSync(fp('calls.jsonl'), 'utf8').trim().split('\n').map((s) => JSON.parse(s)) : [])
    plan({})
    return { dir, exe, plan, calls, fp }
}


export { createClaudeStub }
