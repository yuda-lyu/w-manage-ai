import fs from 'fs'
import path from 'path'
import isestr from 'wsemi/src/isestr.mjs'
import { EventError, writeFileAtomic, sanitizeLine } from './eventCommon.mjs'


//對象名之擁有者: 一個對象名只屬一個專案(以專案根辨識), 由第一次訂閱者成為擁有者, 他專案以同名訂閱即拒; 紀錄存於<事件根>/owners/<target>.json = { project, claimedAt, closedAt }
//專案根: 給owner者即採該夾; 否則自起算夾(cwd; Stop hook優先採CLAUDE_PROJECT_DIR)往上找含.git(資料夾或檔)之夾, 找不到即起算夾本身


//findProjectRoot, 自dir往上找含.git之夾; 找不到回傳dir本身
function findProjectRoot(dir, hasMarker = (d) => fs.existsSync(path.join(d, '.git'))) {
    let base = path.resolve(dir)
    let cur = base
    for (;;) {
        if (hasMarker(cur)) {
            return cur
        }
        let up = path.dirname(cur)
        if (up === cur) {
            return base
        }
        cur = up
    }
}


//projectKey, 比對用之鍵: 取實體路徑(取不到者用解析後之路徑), 去尾端分隔字元; Windows不分大小寫
function projectKey(dir, platform = process.platform) {
    let p = path.resolve(dir)
    try {
        p = fs.realpathSync.native(p)
    }
    catch (err) {
        //不存在或不可讀者以解析後之路徑比對
    }
    if (p.length > path.parse(p).root.length) {
        p = p.replace(/[\\/]+$/, '')
    }
    return platform === 'win32' ? p.toLowerCase() : p
}


//resolveProject, 取本次訂閱所屬專案; owner為明給之專案根(命令列--owner), hook為Stop hook模式
function resolveProject({ owner, cwd, env, hook = false } = {}) {
    //非非空字串之owner、cwd視為未給
    let here = isestr(cwd) ? cwd : process.cwd()
    let root = ''
    if (isestr(owner)) {
        root = path.resolve(here, owner)
    }
    else {
        let base = hook && isestr(env?.CLAUDE_PROJECT_DIR) ? env.CLAUDE_PROJECT_DIR : here
        root = findProjectRoot(base)
    }
    return { root, key: projectKey(root) }
}


let isRecord = (o) => o !== null && typeof o === 'object' && !Array.isArray(o) &&
    (typeof o.project === 'string' && o.project !== '' || Number.isFinite(o.closedAt))


//readOwner, 嚴格讀取: 無紀錄回null; 讀不到或格式不符拋EventError(不得當成無主而覆寫)
function readOwner(paths, target) {
    let text = ''
    try {
        text = fs.readFileSync(paths.ownerFile(target), 'utf8')
    }
    catch (err) {
        if (err.code === 'ENOENT') {
            return null
        }
        throw ownerUnreadable(target)
    }
    let o = null
    try {
        o = JSON.parse(text)
    }
    catch (err) {
        throw ownerUnreadable(target)
    }
    if (!isRecord(o)) {
        throw ownerUnreadable(target)
    }
    return o
}


let ownerUnreadable = (target) => new EventError('EVENT_IO', `對象 ${target} 之擁有者紀錄無法讀取(毀損或無權限), 不視為無主; 確認後以 node eventAck.mjs --close-target ${target} 釋放`)


//ownedByOther, 紀錄之擁有者為他專案時回傳其專案根, 否則''(無紀錄、已釋放或同專案)
function ownedByOther(record, project) {
    if (record === null || typeof record.project !== 'string' || record.project === '') {
        return ''
    }
    return projectKey(record.project) === project.key ? '' : record.project
}


//claimOwner, 將對象登記予專案(呼叫端須持有對象鎖); 已是本專案者不改寫; 保留closedAt(釋放前之事件仍不得交給新擁有者)
function claimOwner(paths, target, project) {
    let cur = readOwner(paths, target)
    let other = ownedByOther(cur, project)
    if (other !== '') {
        return other
    }
    if (cur === null || typeof cur.project !== 'string' || cur.project === '') {
        let rec = { project: project.root, claimedAt: new Date().toISOString() }
        if (cur !== null && Number.isFinite(cur.closedAt)) {
            rec.closedAt = cur.closedAt
        }
        writeRecord(paths, target, rec)
    }
    return ''
}


let writeRecord = (paths, target, rec) => {
    fs.mkdirSync(paths.ownerRoot, { recursive: true })
    writeFileAtomic(paths.ownerFile(target), JSON.stringify(rec))
}


//releaseOwner, 寫下釋放紀錄(呼叫端須持有對象鎖)
function releaseOwner(paths, target, now = Date.now()) {
    writeRecord(paths, target, { closedAt: now })
}


//closedBefore, 對象釋放之時刻(毫秒); 無紀錄、未曾釋放或讀不到者回0
function closedBefore(paths, target) {
    try {
        let o = JSON.parse(fs.readFileSync(paths.ownerFile(target), 'utf8'))
        return o !== null && Number.isFinite(o.closedAt) ? o.closedAt : 0
    }
    catch (err) {
        return 0
    }
}


//ownerMessage, 不同專案以同名訂閱時之固定訊息
let ownerMessage = (target, ownerRoot) => `對象 ${target} 已由他專案使用(擁有者專案根: ${sanitizeLine(ownerRoot, 4096)}), 不同專案不得以同名訂閱; 請改用本專案之對象名(<專案名> 或 <專案名>_<任務>); 任務已結束者由擁有者專案以 node eventAck.mjs --close-target ${target} 釋放`


export { findProjectRoot, projectKey, resolveProject, readOwner, ownedByOther, claimOwner, releaseOwner, closedBefore, ownerMessage }
