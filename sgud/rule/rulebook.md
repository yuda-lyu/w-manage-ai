# 規則帳本

本檔為套件設計與開發階段之規則帳本(藍圖),為要求程式碼須長成什麼樣,或由規格產出之測試(項目/說明/流程)有哪些,包含軸、單一擁有者、已知限制、破壞性變更紀錄,以及對應是哪些測試檔案或指令等,由agent自行編列、擴充與維護.當前已做到哪些記於`sgud/state/state.md`.過長時依類型拆為`rulebook_<類型>.md`,本檔只留索引.

## Claude 多帳號

| 規則 | 內容 | 盤點 |
|---|---|---|
| R1 不刷新權杖 | 本套件不呼叫任何權杖端點、不送推論請求、不送暖機訊息;過期之 access token 一律由 Claude Code 自行以 refresh token 刷新.登入只走 `claude auth login`(Anthropic 官方流程) | `grep -rn -E "oauth/token\|v1/messages\|refresh_token" src/` 應為 0 |
| R2 寫使用中檔案必持 Claude Code 之鎖 | 寫 `.credentials.json`、`.claude.json` 前依序取 `<configDir>/.oauth_refresh.lock`、`<configDir>.lock`、`<configDir>/.storage-write.lock`、`<全域設定>.lock`(資料夾鎖,與 proper-lockfile 相容:憑證鎖殘留判定 60 秒、設定鎖 10 秒,持有期間每 5 秒更新);任一鎖取不到即整次放棄、不動任何檔,已取得者全部釋放 | `src/claudePaths.mjs` 之 `credLocks`、`configLock`;`src/dirLock.mjs` |
| R3 先存再換、原文照寫、只換一鍵 | 換出前於鎖內重讀使用中憑證寫回其槽位(保住最新輪替之 refresh token);憑證原文照寫不重新序列化;全域設定只替換 `oauthAccount`,其餘鍵與順序、縮排、換行原樣;寫入皆原子(wsemi `fsWriteTextAtomic`);寫後回讀核對 | `src/claudeAccounts.mjs` 之 `switchClaude` |
| R4 不輸出權杖 | 回傳值、訊息、記錄皆不含 accessToken、refreshToken | 輸出 grep 權杖樣式應為 0 |
| R5 登入不動使用中帳號 | 登入以暫存 `CLAUDE_CONFIG_DIR` 執行,登入前後比對使用中帳號之檔案,有變即警告 | `loginClaude` |
| R6 自動輪換 | 以 w-dispatch-ai 之 `getQuotaClaude` 唯讀查額度(`opt.funGetQuota` 可注入外部額度來源,供測試以虛擬額度驗證切換);任一全帳號視窗達門檻(預設 100%)即換清單中下一個可用帳號(單一模型視窗預設不計);查不到使用中帳號之額度、使用中帳號不在清單、判斷期間已被他方切換者皆不動作;已達門檻者記於 `_rotate.json` 至其重置時刻,期間不換回;同時只容許一個輪換(`_rotate.lock`) | `src/claudeRotate.mjs`;`test/unit-claudeRotate.test.mjs` |
| R7 定時輪換以事件可觀察 | `startRotateClaude` 啟動即檢查一次,其後於前一次結束後隔 `intervalMs` 再查(不重疊);參數於呼叫時解析一次;檢查拋錯不中止計時器;`opt.onTrace` 依 dspec〈計時器相關函數之觀察回調與測試〉(wsemi `getTrace`、凍結之原始值事件、回調錯誤隔離、`stop` 後無事件);測試以事件同步,不以等待時間判定(唯「停止後無新檢查」之否定斷言以遠大於間隔之時間觀察) | `src/claudeRotate.mjs`;`test/unit-startRotateClaude.test.mjs` |
| R8 參數檢測 | 依 dspec〈輸入參數之檢測機制〉,opt 一律經 wsemi `getOptReader` 讀取;決定寫入目標或是否改寫憑證之鍵(`configDir`、`globalConfigPath`、`slotsRoot`、`claudeExe`、`expectFrom`、`emails`、`threshold`、`includeScoped`、`funGetQuota`)屬 K3 之例外,給了而無效即拒(`invalid opt.<鍵>: must be <種類>`,不回顯值);其餘(`email` 預填、`intervalMs`、`onResult`、`onTrace`)非預期即視為未給;槽位缺漏之 email 放 `err.missing`,登入失敗之暫存夾放 `err.staging`,不寫入訊息 | `grep -rn "getOptReader" src/`;`test/unit-*.test.mjs` 之 rejects 案 |
