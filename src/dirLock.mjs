import fs from 'fs'
import path from 'path'
import delay from 'wsemi/src/delay.mjs'


/**
 * 取得資料夾鎖(與proper-lockfile相容: 建資料夾成功即取得, 持有期間定時更新資料夾時間, 逾staleMs未更新者視為殘留)
 *
 * @param {String} dir 輸入鎖資料夾路徑
 * @param {Object} [opt={}] 輸入設定物件
 * @param {Number} [opt.staleMs=10000] 輸入殘留判定毫秒數
 * @param {Number} [opt.retries=10] 輸入被占用時之重試次數
 * @param {Number} [opt.minWaitMs=1000] 輸入重試前最短等待毫秒數
 * @param {Number} [opt.maxWaitMs=2000] 輸入重試前最長等待毫秒數
 * @param {Number} [opt.updateMs=5000] 輸入持有期間更新資料夾時間之間隔毫秒數
 * @returns {Promise} 回傳Promise, resolve為鎖物件{ dir, isCompromised(), release() }, reject為Error
 */
async function acquireDirLock(dir, opt = {}) {
    let staleMs = opt.staleMs ?? 10000
    let retries = opt.retries ?? 10
    let minWaitMs = opt.minWaitMs ?? 1000
    let maxWaitMs = opt.maxWaitMs ?? 2000
    let updateMs = opt.updateMs ?? 5000

    for (let attempt = 0; ; attempt++) {
        try {
            fs.mkdirSync(dir) //非遞迴, 已存在即拋EEXIST, 此即互斥
            break
        }
        catch (err) {
            if (err.code !== 'EEXIST') {
                throw new Error(`can not create lock ${path.basename(dir)} (code ${err.code})`)
            }
        }

        //已被持有: 判斷是否殘留
        let st = null
        try {
            st = fs.statSync(dir)
        }
        catch (err) {
            if (err.code === 'ENOENT') {
                continue //剛好被釋放, 立即重試
            }
            throw new Error(`can not stat lock ${path.basename(dir)} (code ${err.code})`)
        }
        if (Date.now() - st.mtimeMs > staleMs) {
            //殘留: 移除前再確認一次仍為同一份殘留(時間未被更新)
            try {
                let st2 = fs.statSync(dir)
                if (st2.mtimeMs === st.mtimeMs) {
                    fs.rmSync(dir, { recursive: true, force: true })
                }
            }
            catch (err) {
                //已被他方移除或更新, 重試即可
            }
            continue
        }

        if (attempt >= retries) {
            throw new Error(`lock busy: ${path.basename(dir)}`)
        }
        await delay(minWaitMs + Math.random() * (maxWaitMs - minWaitMs))
    }

    //持有: 定時更新時間, 更新前核對時間仍為自己上次所設(被接手即停)
    let lastTouch = fs.statSync(dir).mtimeMs
    let compromised = false
    let timer = setInterval(() => {
        try {
            let st = fs.statSync(dir)
            if (Math.abs(st.mtimeMs - lastTouch) > 1) {
                compromised = true
                clearInterval(timer)
                return
            }
            let now = new Date()
            fs.utimesSync(dir, now, now)
            lastTouch = fs.statSync(dir).mtimeMs
        }
        catch (err) {
            compromised = true
            clearInterval(timer)
        }
    }, updateMs)
    if (timer.unref) {
        timer.unref()
    }

    let released = false
    let release = () => {
        if (released) {
            return
        }
        released = true
        clearInterval(timer)
        if (compromised) {
            return //已被他方接手, 不刪他方之鎖
        }
        try {
            fs.rmSync(dir, { recursive: true, force: true })
        }
        catch (err) {
            //釋放失敗時留待殘留判定
        }
    }

    return {
        dir,
        isCompromised: () => compromised,
        release,
    }
}


/**
 * 依序取得多個資料夾鎖後執行fn, 結束(含拋錯)後依反序釋放
 *
 * @param {Array} locks 輸入鎖陣列[{ dir, staleMs }]
 * @param {Function} fn 輸入持鎖期間執行之函數(可為async)
 * @param {Object} [opt={}] 輸入設定物件, 轉傳acquireDirLock(staleMs以各鎖自身為準)
 * @returns {Promise} 回傳Promise, resolve為{ result, compromised }, compromised為持有期間被接手之鎖名陣列
 */
async function withDirLocks(locks, fn, opt = {}) {
    let held = []
    try {
        for (let lk of locks) {
            let h = await acquireDirLock(lk.dir, { ...opt, staleMs: lk.staleMs })
            held.push(h)
        }
        let result = await fn()
        let compromised = held.filter((h) => h.isCompromised()).map((h) => path.basename(h.dir))
        return { result, compromised }
    }
    finally {
        for (let h of held.reverse()) {
            h.release()
        }
    }
}


export { acquireDirLock, withDirLocks }
