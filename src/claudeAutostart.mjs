import path from 'path'
import isestr from 'wsemi/src/isestr.mjs'
import isenum from 'wsemi/src/isenum.mjs'
import iseint from 'wsemi/src/iseint.mjs'
import chkPath from 'wsemi/src/chkPath.mjs'
import htmlEncode from 'wsemi/src/htmlEncode.mjs'
import execProcess from 'wsemi/src/execProcess.mjs'
import WDataCsv from 'w-data-csv/src/WDataCsv.mjs'
import { toDecimal } from './cliCommon.mjs'


//開機自動監看(R10): 以Windows工作排程器常駐執行claudeRotate.mjs --interval; 本檔為可測之純函數(XML產製、SID與schtasks輸出之解析)與取SID之執行包裝, 不註冊、不刪除任何排程工作
let TASK_NAME = 'w-manage-ai claude watch'


//escXml, 跳脫為數字參照(如&#x26;); 不用具名參照: 反引號之具名參照(&grave;)不在XML預定義之五種內, 整份XML即不合法
let escXml = (s) => htmlEncode(String(s), { onlySymbols: true })


let isPlainPath = (v) => chkPath(v, 'path') === '' && !v.includes('"')


/**
 * 產製常駐監看之工作排程XML(型態B常駐): 開機觸發加每10分鐘之時間觸發作心跳, ExecutionTimeLimit為PT0S, MultipleInstancesPolicy為IgnoreNew, LogonType為S4U(session 0, 無視窗, 註冊須管理員); 動作為以node執行claudeRotate.mjs --interval, 工作目錄為腳本所在資料夾
 *
 * @param {Object} o 輸入設定物件, 皆必給
 * @param {String} o.nodePath 輸入node執行檔路徑
 * @param {String} o.scriptPath 輸入claudeRotate.mjs之絕對路徑
 * @param {String} o.sid 輸入執行帳號之SID(S-1-...)
 * @param {Number} o.threshold 輸入切換門檻百分比, 大於0且不超過100
 * @param {Number} o.intervalMin 輸入檢查間隔分鐘, 1至1440之整數
 * @param {String} o.logPath 輸入log檔路徑
 * @returns {String} 回傳XML字串(宣告為UTF-16, 寫檔須用encodeTaskXml)
 */
function buildWatchTaskXml(o) {
    if (!isPlainPath(o.nodePath)) {
        throw new Error('invalid nodePath: must be a non-empty string without quote or NUL')
    }
    if (!isPlainPath(o.scriptPath)) {
        throw new Error('invalid scriptPath: must be a non-empty string without quote or NUL')
    }
    if (!isPlainPath(o.logPath)) {
        throw new Error('invalid logPath: must be a non-empty string without quote or NUL')
    }
    if (!isestr(o.sid) || !/^S-1-\d+(?:-\d+)+$/.test(o.sid)) {
        throw new Error('invalid sid: must be a Windows SID')
    }
    if (!isenum(o.threshold, { gt: 0, max: 100 })) {
        throw new Error('invalid threshold: must be a number greater than 0 and at most 100')
    }
    if (!iseint(o.intervalMin, { min: 1, max: 1440 })) {
        throw new Error('invalid intervalMin: must be an integer from 1 to 1440')
    }
    let args = `"${o.scriptPath}" --interval ${Number(o.intervalMin)} --threshold ${toDecimal(o.threshold)} --log "${o.logPath}"`
    let lines = [
        '<?xml version="1.0" encoding="UTF-16"?>',
        '<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
        '  <RegistrationInfo>',
        '    <Description>w-manage-ai: watch the quota of the active Claude account and switch to the next account</Description>',
        '  </RegistrationInfo>',
        '  <Triggers>',
        '    <BootTrigger>',
        '      <Enabled>true</Enabled>',
        '    </BootTrigger>',
        '    <TimeTrigger>',
        '      <Repetition>',
        '        <Interval>PT10M</Interval>',
        '        <StopAtDurationEnd>false</StopAtDurationEnd>',
        '      </Repetition>',
        '      <StartBoundary>2026-01-01T00:00:00</StartBoundary>',
        '      <Enabled>true</Enabled>',
        '    </TimeTrigger>',
        '  </Triggers>',
        '  <Principals>',
        '    <Principal id="Author">',
        `      <UserId>${escXml(o.sid)}</UserId>`,
        '      <LogonType>S4U</LogonType>',
        '      <RunLevel>LeastPrivilege</RunLevel>',
        '    </Principal>',
        '  </Principals>',
        '  <Settings>',
        '    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>',
        '    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>',
        '    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>',
        '    <AllowHardTerminate>true</AllowHardTerminate>',
        '    <StartWhenAvailable>true</StartWhenAvailable>',
        '    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>',
        '    <AllowStartOnDemand>true</AllowStartOnDemand>',
        '    <Enabled>true</Enabled>',
        '    <Hidden>false</Hidden>',
        '    <WakeToRun>false</WakeToRun>',
        '    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>',
        '  </Settings>',
        '  <Actions Context="Author">',
        '    <Exec>',
        `      <Command>${escXml(o.nodePath)}</Command>`,
        `      <Arguments>${escXml(args)}</Arguments>`,
        `      <WorkingDirectory>${escXml(path.win32.dirname(o.scriptPath))}</WorkingDirectory>`,
        '    </Exec>',
        '  </Actions>',
        '</Task>',
    ]
    return `${lines.join('\r\n')}\r\n`
}


//encodeTaskXml, 工作排程XML之檔案內容須為UTF-16LE加BOM(無BOM之UTF-8會被schtasks拒收)
function encodeTaskXml(xml) {
    return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, 'utf16le')])
}


//parseWhoamiUser, 自whoami /user之輸出取SID; 取不到即拋錯(不猜)
function parseWhoamiUser(text) {
    let m = isestr(text) ? /\bS-1-\d+(?:-\d+)+\b/.exec(text) : null
    if (!m) {
        throw new Error('can not determine the SID of the current user from whoami output')
    }
    return m[0]
}


//getUserSid, 以whoami.exe /user取本機目前使用者之SID(run可注入)
async function getUserSid(run) {
    let exec = run ?? (() => execProcess(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'whoami.exe'), ['/user'], { codeCmd: 'auto', timeout: 15000 }))
    let text = ''
    try {
        text = await exec()
    }
    catch (err) {
        throw new Error('can not run whoami /user to get the SID of the current user')
    }
    return parseWhoamiUser(text)
}


//parseSchtasksCsv, CSV之解析交給自有套件w-data-csv之parseCsv(不自寫); 解析schtasks /query /tn <名> /fo csv /v /nh之輸出(2026-12-13於繁中Windows實測: 一列, 欄位順序固定為主機名稱、工作名稱、下次執行時間、狀態、登入模式、上次執行時間、上次結果; 標籤隨語系而異故不用標籤, 而改用csv依位置取, 不用list格式之原因: list輸出於欄位前另有「資料夾:」標頭列, 依行位置取會整體錯位); 上次結果為有號十進位
async function parseSchtasksCsv(text) {
    let line = (isestr(text) ? text : '').split(/\r?\n/).find((s) => s.startsWith('"'))
    let fields = []
    if (line !== undefined) {
        try {
            let mat = await WDataCsv.parseCsv(line, { mode: 'mat' })
            fields = Array.isArray(mat) && Array.isArray(mat[0]) ? mat[0] : []
        }
        catch (err) {
            //解析失敗時fields維持初值[], 由下方之欄位數檢查拋錯
        }
    }
    if (fields.length < 7) {
        throw new Error('can not parse schtasks output')
    }
    let n = fields[6].trim() === '' ? NaN : Number(fields[6])
    return {
        nextRun: fields[2],
        status: fields[3],
        lastRun: fields[5],
        lastResult: Number.isFinite(n) ? n : null,
        lastResultHex: Number.isFinite(n) ? `0x${(n >>> 0).toString(16).padStart(8, '0')}` : '',
    }
}


//queryTask, 唯讀查詢工作排程(schtasks /query), 回傳{ registered, info, detail }; run可注入
async function queryTask(run) {
    let exec = run ?? (() => execProcess('schtasks.exe', ['/query', '/tn', TASK_NAME, '/fo', 'csv', '/v', '/nh'], { codeCmd: 'auto', timeout: 30000 }))
    let text = ''
    try {
        text = await exec()
    }
    catch (err) {
        return { registered: false, info: null, detail: isestr(err) ? err.split('\n').slice(1).join(' ').trim().slice(0, 200) : '' }
    }
    return { registered: true, info: await parseSchtasksCsv(text), detail: '' }
}


export { TASK_NAME, buildWatchTaskXml, encodeTaskXml, parseWhoamiUser, getUserSid, parseSchtasksCsv, queryTask }
