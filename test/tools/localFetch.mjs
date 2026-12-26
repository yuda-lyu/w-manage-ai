//全域fetch只許連本機(127.0.0.1、localhost、[::1]): 維持登入、切換、輪換與收錄會以Anthropic端點查詢權杖所屬帳號, 案中漏給funGetQuota者一律連線失敗, 不得外連
//由testHome.mjs載入於測試行程, 並經NODE_OPTIONS使測試所起之子行程(根目錄之進入檔、另起行程執行受測函數者)亦先載入本檔
let realFetch = globalThis.fetch
globalThis.fetch = async (input, init) => {
    let url = new URL(typeof input === 'object' && input !== null && 'url' in input ? input.url : String(input))
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
        throw new TypeError(`blocked in tests: ${url.hostname}`)
    }
    return realFetch(input, init)
}
