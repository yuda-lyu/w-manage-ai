# 規則帳本

本檔為套件設計與開發階段之規則帳本(藍圖),為要求程式碼須長成什麼樣,或由規格產出之測試(項目/說明/流程)有哪些,包含軸、單一擁有者、已知限制、破壞性變更紀錄,以及對應是哪些測試檔案或指令等,由agent自行編列、擴充與維護.當前已做到哪些記於`sgud/state/state.md`.過長時依類型拆為`rulebook_<類型>.md`,本檔只留索引.

## Claude 多帳號

| 規則 | 內容 | 盤點 |
|---|---|---|
| R1 不刷新權杖 | 本套件不呼叫任何權杖端點、不送推論請求、不送暖機訊息;過期之 access token 一律由 Claude Code 自行以 refresh token 刷新.登入只走 `claude auth login`(Anthropic 官方流程) | `git grep -n -E "oauth/token\|v1/messages\|refresh_token" src/` 應為 0 |
| R2 寫使用中檔案必持 Claude Code 之鎖 | 寫 `.credentials.json`、`.claude.json` 前依序取 `<configDir>/.oauth_refresh.lock`、`<configDir>.lock`、`<configDir>/.storage-write.lock`、`<全域設定>.lock`(資料夾鎖,與 proper-lockfile 相容:憑證鎖殘留判定 60 秒、設定鎖 10 秒,持有期間每 5 秒更新);任一鎖取不到即整次放棄、不動任何檔,已取得者全部釋放 | `src/claudePaths.mjs` 之 `credLocks`、`configLock`;`src/dirLock.mjs` |
| R3 先存再換、原文照寫、只換一鍵 | 換出前於鎖內重讀使用中憑證寫回其槽位(保住最新輪替之 refresh token);憑證原文照寫不重新序列化;全域設定只替換 `oauthAccount`,其餘鍵與順序、縮排、換行原樣;寫入皆原子(wsemi `fsWriteTextAtomic`);寫後回讀核對 | `src/claudeAccounts.mjs` 之 `switchClaude` |
| R4 不輸出權杖 | 回傳值、訊息、記錄(含 `--log` 檔、監看登錄與切換日誌)皆不含 accessToken、refreshToken | 輸出 grep 權杖樣式應為 0 |
| R5 登入不動使用中帳號 | 登入以暫存 `CLAUDE_CONFIG_DIR` 執行,登入前後比對使用中帳號之檔案,有變即警告 | `loginClaude` |
| R6 自動輪換 | 見下〈R6〉 | `src/claudeRotate.mjs`;`test/unit-claudeRotate.test.mjs`、`test/unit-listClaude.test.mjs`、`test/unit-cliClaude.test.mjs` |
| R7 定時輪換以事件可觀察 | 見下〈R7〉 | `src/claudeRotate.mjs`;`test/unit-startRotateClaude.test.mjs` |
| R8 參數檢測 | 依 dspec〈輸入參數之檢測機制〉,opt 一律經 wsemi `getOptReader` 讀取;決定寫入目標或是否改寫憑證之鍵(`configDir`、`globalConfigPath`、`slotsRoot`、`claudeExe`、`expectFrom`、`threshold`、`includeScoped`、`funGetQuota`,及給了即有意義之 `emails`)屬 K3 之例外,給了而無效即拒(`invalid opt.<鍵>: must be <種類>`,不回顯值);`emails` 未給(`undefined`、`null`)為「全部槽位」,給了而無效仍拒;其餘(`email` 預填、`intervalMs`、`onResult`、`onTrace`、`stopAfterSwitch`、`singleton`、`stopPollMs`、`logPath`、`withQuota`、`timeoutMs`、`pollMs`、`switchLog`、`trigger`)非預期即視為未給;`switchClaude`、`rotateClaude`、`startRotateClaude` 之 `claudeExe` 只供取版本記入切換日誌(R11),給了而無效時版本記「未知」、不起任何程式、不拒絕;槽位缺漏之 email 放 `err.missing`,登入失敗之暫存夾放 `err.staging`,不寫入訊息 | `grep -rn "getOptReader" src/`;`test/unit-*.test.mjs` 之 rejects 案 |
| R9 一台一個監看者 | 見下〈R9〉 | `src/claudeWatch.mjs`;`test/unit-watchClaude.test.mjs`、`test/unit-cliClaude.test.mjs` |
| R10 開機常駐監看(選配) | 見下〈R10〉 | `src/claudeAutostart.mjs`、`src/cliAutostart.mjs`;`test/unit-claudeAutostart.test.mjs` |
| R11 切換步驟日誌 | 見下〈R11〉 | `src/claudeSwitchLog.mjs`、`src/claudeAccounts.mjs`;`test/unit-switchLog.test.mjs` |
| R12 切換後之提示 | 見下〈R12〉 | `src/claudeSwitchLog.mjs`、`src/cliSwitch.mjs`、`src/cliRotate.mjs`;`test/unit-switchLog.test.mjs`、`test/unit-cliClaude.test.mjs` |

### R11 切換步驟日誌

- **範圍**:凡經 `switchClaude` 之切換皆寫——手動 `claudeSwitch.mjs`、`rotateClaude`、`startRotateClaude`(含 `claudeRotate.mjs` 之單次與監看)、程式庫呼叫;寫入點只在 `switchClaude`,格式與位置之唯一擁有者為 `src/claudeSwitchLog.mjs`,命令列與輪換不另寫一份.
- **位置與開關**:預設 `<slotsRoot>/_switch.log`(與 `_watch.log` 同夾);`opt.switchLog` 給非空且不含 NUL 之字串為路徑,給 `false` 關閉,其餘(含未給)一律用預設.`rotateClaude`、`startRotateClaude` 原樣轉傳.
- **寫法**:追加一行一次,沿用 `cliCommon.mjs` 之 `appendLog`(逾 1 MB 改名 `<檔>.1`,只留一份);每行 `YYYY-MM-DD HH:mm:ss`(UTC+8)加 `[pid N]` 加訊息.
- **觸發來源**:`opt.trigger` 為 `manual`(`claudeSwitch.mjs`)、`rotate-once`(`rotateClaude`)、`rotate-watch`(`startRotateClaude`),其餘(含未給)為 `library`;日誌寫作「手動」「輪換(單次)」「輪換(監看)」「程式庫呼叫」.
- **行**:開始(來源、`from -> to`、Claude Code 版本);取得鎖;步驟 1 寫回使用中帳號至槽位、步驟 2 寫入目標憑證、步驟 3 備份並替換全域設定之 `oauthAccount`、步驟 4 回讀核對,各一行成敗(略過者寫原因);`warnings` 逐項一行;失敗為「`<步驟>`: 失敗 (錯誤類別 代碼)」(wsemi `getDiagBriefErr`,**不寫 `err.message`**——`JSON.parse` 之錯誤訊息可帶原文;鎖之錯誤另寫鎖名,其訊息只含資料夾名);結束為 `切換結束: 已切換`、`切換結束: 未切換(原因)`(原因:已是該帳號、使用中帳號不符預期、目標槽位不存在、目標憑證無效、目標登入已過期)或 `切換結束: 失敗`.
- **不寫者**:引數無效(`email`、`opt` 之 K3 鍵)於任何日誌之前即拒絕,不寫(此時呼叫端程式有誤,且未必能定出日誌位置);`rotateClaude` 未走到 `switchClaude` 之結果(`keep`、`exhausted`、`single` 等)非切換,不寫.
- **Claude Code 版本**:只在取鎖**之前**取得(持鎖期間不起子行程);執行檔依 `opt.claudeExe`(見 `resolveClaudeExe`),其路徑含 VS Code 外掛資料夾名 `anthropic.claude-code-x.y.z` 者,執行檔存在時直接取該版本(不起行程)、不存在記未知(2026-12-16 主控依 C 類外審補:原以路徑名記出假版本),否則執行 `<exe> --version`(wsemi `execCli`,上限 5 秒;另給 `exitGraceMs` 500 毫秒,該行程已結束而其衍生行程仍握著輸出管道時即定案並銷毀管道,命令列不因此退不出去);取不到、`claudeExe` 給了而無效(不改用預設執行檔)記「未知」,不中斷切換;日誌關閉時不取.
- **不寫入**:權杖、憑證原文、槽位內之檔;email 照 `_watch.log` 之寫法;email 形狀不符者寫 `?`,不讓槽位或全域設定之任意字串進日誌.
- **寫入失敗**:切換照常完成,回傳之 `warnings` 多一筆 `switch log not written (code …)`(至多一筆).
- **盤點**:`git grep --untracked -n "_switch\.log\|openSwitchLog" src/`(檔名與建立點只在 `claudeSwitchLog.mjs`、`claudeAccounts.mjs`).

### R12 切換後之提示

- **理由**:Claude Code 2.1.346 起,session 綁定其開始時之帳號(紀錄檔之 `session-owner`);整台換帳號後,以原帳號開始而仍開啟之互動 session 不能接續(2.1.347 起 VS Code 改為先詢問),要續用須 `/fork` 或開新 session;`claude -p` 以 `--resume`/`--continue` 續接他帳號開始之 session 須加 `--allow-account-switch`(官方 changelog).新開之 session 與不續接之 `claude -p` 不受影響.
- **文字單一常數** `SESSION_HINT`(`src/claudeSwitchLog.mjs`);實際切換成功後(`switched`,非 `already`、`changed`)`claudeSwitch.mjs`、`claudeRotate.mjs` 各印一行,切換日誌亦記一行.命令列之既有輸出行與離開碼不變(只增行).
- **盤點**:`git grep --untracked -n "SESSION_HINT" src/`(定義一處,使用者為 `cliSwitch.mjs`、`cliRotate.mjs` 與日誌本身).

### R6 自動輪換

- **資料來源**:以 w-dispatch-ai 之 `getQuotaClaude` 唯讀查額度(`opt.funGetQuota` 可注入外部額度來源,供測試以虛擬額度驗證切換).
- **門檻**:任一全帳號視窗(5 小時、7 天)之使用率大於等於門檻即換,**預設 99.5%**(單一模型視窗預設不計,`includeScoped` 才計).
  - **理由(1.0.4,由 100 改為 99.5)**:額度端點之精確值為小數一位,真到 100 時進行中之請求已會被拒;提早 0.5% 換之代價至多 0.5% 週額度.換帳號對新開之 session 與不續接之 `claude -p` 不中斷(見 `sgud/exp/experience.md` 一);2.1.346 起,以原帳號開始而仍開啟之互動 session 不能接續(R12、`sgud/exp/experience.md` 三).
- **清單**:`opt.emails` 選用.未給(`undefined`、`null`)時取全部槽位(順序同 `listClaude`,憑證無效者不取),**每次檢查重讀槽位**,其後新登入之帳號自動納入;給了而無效(非陣列、含非 email 項、含未收錄者)仍拒.清單內之 email 依序、重複者只取一次.
- **帳號不足**:有效帳號(清單內且憑證有效)不足 2 個時**不動作**,回傳 `action: 'single'`、`reason`(寫明帳號數)與 `accounts`(帳號數).此判斷唯一擁有者為 `src/claudeMulti.mjs`(`MIN_ACCOUNTS`、`isSingle`、`singleReason`),輪換內由 `rotateWith` 於取得清單後、查額度之前判定(故不查額度、不取鎖、不動檔).
- **不動作情形**:查不到使用中帳號之額度、使用中帳號不在清單、判斷期間已被他方切換者皆不動作.
- **已達門檻帳本**:已達門檻者記於 `_rotate.json` 至其重置時刻,期間不換回;同時只容許一個輪換(`_rotate.lock`).
- **偵測並自動切換**:`startRotateClaude({ intervalMs: 60000, stopAfterSwitch: true, singleton: true })`;`stopAfterSwitch` 於某次檢查為 `switched` 且目標額度已知未達門檻時自動停止(換到額度未知之帳號者不停,待之後某次檢查確認使用中帳號額度已知且未達門檻,或再換到已知者才停);`exhausted` 等其餘結果不停.
- **命令列**(`src/cliRotate.mjs`,進入點 `claudeRotate.mjs`):`--emails`(選用)、`--threshold N`(預設 99.5)、`--interval N`(整數分鐘 1～1440,常駐,一律 singleton)、`--until-switched`(須配 `--interval`)、`--log <檔>`(每行亦追加寫入,逾 1 MB 輪替為 `<檔>.1`,時戳 UTC+8)、`--status`、`--stop`(此二者不可與其他參數並用);不認得之參數(含 `--help`)、缺值、重複、非整數之 `--interval` 一律以離開碼 2 拒絕.常駐於自動停止後印最後一行原因並離開.
- **離開碼**(唯一擁有者 `src/cliCommon.mjs` 之 `EXIT`):`0` 正常、`1` 執行失敗、`2` 參數錯誤、`3` 清單內已無可用帳號、`4` 本機帳號不足 2 個.
- **列表與切換之配合**:`claudeList.mjs` 標示可切換者(`switchable`:本機至少 2 個帳號且該帳號憑證有效),`--quota`(`withQuota`)另列額度,登入已過期者(access token 剩 60 秒以下;使用中帳號取使用中憑證之期限)標示 `expired` 而不查額度,查詢失敗為 `error`;`claudeSwitch.mjs` 於槽位不足 2 個時印說明並以離開碼 4 結束、不切換.
- **盤點**:`grep -rn "MIN_ACCOUNTS\|isSingle" src/`(帳號不足之判斷站點:`claudeRotate.mjs`、`cliList.mjs`、`cliSwitch.mjs`);`git grep -n "99.5" src/ README.md`(預設門檻站點).

### R7 定時輪換以事件可觀察

- `startRotateClaude` 啟動即檢查一次,其後於前一次結束後隔 `intervalMs` 再查(不重疊);參數於呼叫時解析一次;檢查拋錯不中止計時器.
- 回傳 `{ stop, done }`:`stop()` 回傳 Promise(等進行中之檢查結束,重複呼叫回傳同一個),`done` 於計時器停止並移除登錄後 resolve 為 `{ reason, n }`;停止原因 `reason`:`manual`(呼叫 `stop`)、`switched`(`stopAfterSwitch` 自動停止)、`requested`(收到停止請求)、`superseded`(登錄被他方接手).
- `opt.onTrace` 依 dspec〈計時器相關函數之觀察回調與測試〉(wsemi `getTrace`、凍結之原始值事件、回調錯誤隔離、`stop` 後無事件).事件:`start`、`check`、`result`、`error`、`heartbeat`(singleton 時)、`wait`、`stop`(最後一個,帶 `reason`).
- 測試以事件同步,不以等待時間判定(唯「停止後無新檢查」之否定斷言以遠大於間隔之時間觀察).

### R9 一台一個監看者

換帳號為整機生效(下一個請求起;對已開啟之互動 session 之影響見 R12),故整機一個監看者即足,多個只會互搶.

- **登錄**:`<slotsRoot>/_watch.json`(`{ pid, mode, threshold, intervalMs, startedAt, heartbeatAt, log }`,不含權杖,寫入原子);識別為 `(pid, startedAt)`;`mode` 為 `until-switched` 或 `forever`.
- **存活**:`isPidAlive(pid)` 且心跳(`heartbeatAt`)未逾 `3 × intervalMs + 60 秒`.存活者在即**同步拋錯**(`err.watcher` 為其登錄);殘留(pid 不存在或心跳逾時)者接手;登錄存在而**無法解析即拋錯**(訊息寫明刪除之條件),不當成沒有、不取其中之 pid.
- **互斥**:登錄之「讀-判斷-寫」以 `_watch.lock`(資料夾鎖,同步 `mkdir` 取得,臨界區內無 `await`)保護;殘留判定 10 秒、**等候上限 15 秒(大於殘留判定)**;殘留者先改名搬走再核對搬走者之修改時間即判定時所見者,不同即放回(兩方同時判定殘留時不誤收他方剛取得之鎖);`EEXIST`、`EPERM`、`EBUSY`、`EACCES` 同視為占用而重試;**殘留者搬不動**(改名一再失敗,如被防毒或索引暫時占用)時不得空轉:失敗後落到等候上限與每次 10 至 40 毫秒之稍候,逾上限即拋 `lock busy`(mutcheck 發現初版於此無上限、無稍候,見 experience).唯讀之 `getWatchClaude`、`stopWatchClaude` 之讀取不取鎖.
- **心跳**:每次檢查前後,以及等待期間每 `min(intervalMs, 60 秒)`;更新前於鎖內核對登錄仍是自己,**被接手即停止**(reason `superseded`),且檢查開始時之心跳若發現被接手,**該次檢查不再執行**(不得於已停止後仍切換帳號);登錄被刪除時補回自己之登錄;心跳讀寫失敗(如登錄暫時讀不到)留待下次.
- **停止**:`stopWatchClaude` 寫 `<slotsRoot>/_watch.stop`(指名目標之 `pid` 與 `startedAt`),監看者每 `stopPollMs`(預設 2 秒)檢查,**只回應指名自己者**,結束前刪除請求檔並移除登錄;呼叫端輪詢登錄是否移除,逾時(預設 30 秒)即撤回請求並回報失敗.**不殺行程**:殺在切換中途會使憑證與 `oauthAccount` 不一致.結果 `state`:`none`、`stopped`、`gone`、`timeout`.
- **只刪自己之物**:停止時只刪除識別仍屬自己之登錄與請求檔.
- **標記與鎖推演(skill role-coder-for-validate Step 6)**:
  - (a)中止一致性:登錄於首次檢查前即寫,中止於任何時點(登錄前、登錄後首次檢查前、數次檢查後)皆只留殘留登錄,下次啟動依 pid 或心跳判殘留接手,不被自己擋住(測試:殘留登錄接手各案).
  - (b)先查後寫:`registerWatch` 與 `heartbeatWatch` 之讀、判斷、寫皆在鎖內且無 `await`;並行起跑之真實雙行程案(事件閘門,3 輪)恰一個成功、一個以 `another watcher is already running` 被拒.
  - (c)無法解析即拋錯:`readWatchFile` 無法解析重試 3 次後拋錯;心跳遇之不覆寫.
  - (d)等候上限(15 秒)大於殘留判定(10 秒);穩態之唯讀查詢不取鎖,唯一週期取鎖者為單一監看者之心跳.
  - (e)無標記而已有舊產物:不適用(監看者之產物為帳號切換,其一致性由 R2、R3 與 `_rotate.lock` 保護,與登錄無關).
  - (f)心跳前核對持有者記號:`heartbeatWatch` 之 `sameId`.
  - (g)持有者紀錄暫時讀不到:登錄原子寫,讀不到重試後拋錯,不退回以時間判殘留;`_watch.lock` 本身不記持有者,僅依修改時間判殘留(臨界區為毫秒級).
  - (h)兩方同判殘留:搬走後核對修改時間,不同即放回.
  - (i)空資料夾不等於無人使用:`_watch.lock` 為空資料夾即為鎖本身,取得後立即進臨界區;不清理共用上層.
  - (j)取號迴圈:不適用(無編號).
- **已知限制**:①pid 被其他行程重用且心跳尚新(最長 `3 × intervalMs + 60 秒`)時,新監看者被擋,至心跳逾時;②登錄被他方接手時,進行中之那一次檢查無法中止(其後不再通知、不再檢查;切換本身受 `_rotate.lock` 與 `expectFrom` 保護,不會雙重切換);③進入臨界區之行程被凍結逾 10 秒(如機器睡眠)時,其鎖可被判殘留而接手(登錄本身以原子寫與識別核對保護);④Windows 上無法測試 `SIGINT`、`SIGTERM` 之處理(`handleSignals` 為可注入之接線,真實訊號未測).
- **盤點**:`git grep -n "_watch\.\(json\|stop\|lock\)" src/`(三個檔名之使用站點應只在 `claudeWatch.mjs` 及說明文字);`git grep -n "singleton" src/`.

### R10 開機常駐監看(選配)

- **範圍**:只在 Windows;`claudeAutostart.mjs --xml <檔> [--threshold N] [--interval N]` 產製工作排程 XML 並印出註冊指令,`--status` 唯讀查詢(`schtasks /query`),`--remove` 只印刪除指令.**本套件不自行註冊、不自行刪除任何排程工作**(註冊與刪除須管理員,由使用者於系統管理員終端機執行).
- **XML 形狀**(skill role-handler-for-schedule-windows 型態 B 常駐):動作為以 node 執行 `claudeRotate.mjs --interval N --threshold T --log <slotsRoot>/_watch.log`;`ExecutionTimeLimit` 為 `PT0S`、`MultipleInstancesPolicy` 為 `IgnoreNew`;觸發為 `BootTrigger` 加每 10 分鐘之 `TimeTrigger`(心跳,已有監看者時新起者立即離開,見 R9);`LogonType` 為 `S4U`(session 0,無視窗,不需密碼),`UserId` 為 `whoami.exe /user` 取得之 SID;檔案編碼 UTF-16LE 含 BOM.任務名 `w-manage-ai claude watch`.
- **查詢**:`schtasks /query /tn <任務名> /fo csv /v /nh`,輸出為系統碼頁(繁中 Windows 為 cp950),以自動偵測解碼;一列 CSV(解析交自有套件 w-data-csv 之 `parseCsv`,不自寫,依全域「自寫通用函數前先查既有」),欄位依位置取(第 3 欄下次執行、第 4 欄狀態、第 6 欄上次執行、第 7 欄上次結果;上次結果為有號十進位,另以十六進位顯示).**不用 `/fo list`**:其輸出於欄位前另有空行與「資料夾:」標頭列,依行位置取會整體錯位(2026-12-13 實機驗收所見:下次執行被解成工作名稱;單元測試之假資料未含該標頭列而未察覺——解析器之測試須含真實擷取之輸出,見 `test/unit-claudeAutostart.test.mjs` 之 `realRow`、`realList`).查無者回報未註冊並附 `schtasks` 之原文(實測:「錯誤: 系統找不到指定的檔案。」,經 cp950 正確解碼).
- **不適用**:非 Windows 平台以離開碼 1 說明結束.
- **盤點**:`git grep -n -E "schtasks (/create|/delete)" src/`(僅應出現在印給使用者之指令字串,不得有以 `spawn`/`exec` 執行者).

## 單一擁有者

| 事項 | 擁有者 |
|---|---|
| 帳號不足之判斷與說明詞彙 | `src/claudeMulti.mjs` |
| 監看者登錄、存活、互斥、停止請求 | `src/claudeWatch.mjs` |
| 檢查與計時、停止原因 | `src/claudeRotate.mjs`(`startRotateClaude`) |
| 額度查詢與狀態(`ok`/`expired`/`error`) | `src/claudeQuota.mjs`;列表帶額度於 `src/claudeAccounts.mjs` 之 `listClaude` |
| 命令列之離開碼、log 輪替、旗標解析、時間格式 | `src/cliCommon.mjs` |
| 工作排程 XML 與 schtasks 輸出解析 | `src/claudeAutostart.mjs` |

## 破壞性變更紀錄

### 1.0.4

- `rotateClaude`、`startRotateClaude`、`claudeRotate.mjs` 之**門檻預設由 100 改為 99.5**(要維持舊行為請明給 `threshold: 100`,見 R6 理由).
- `opt.emails` **改為選用**:未給(`undefined`、`null`)即取全部槽位;先前 `null` 為被拒之無效值,現為「未給」.給了而無效仍拒.
- 有效帳號不足 2 個時,`rotateClaude` 回傳新之 `action: 'single'`(不查額度、不動作;先前無此 action);呼叫端依 `action` 分流者須補此分支.
- `startRotateClaude` 回傳由 `{ stop }` 增為 `{ stop, done }`;`stop` 事件新增 `reason`;新增 `heartbeat` 事件.
- 新增直接依賴 `w-data-csv`(解析 `schtasks` 之 CSV 輸出,R10).
- 新增匯出 `getWatchClaude`、`stopWatchClaude`;`listClaude` 新增 `switchable`、`withQuota`、`funGetQuota`、`quota`、`quotaState`.
- `claudeRotate.mjs`:`--emails` 改為選用;`--interval` 須為 1～1440 之整數分鐘(先前非整數被函數靜默改用預設);新增 `--until-switched`、`--log`、`--status`、`--stop`;離開碼新增 4(帳號不足);常駐一律 singleton.
- 新增 `claudeAutostart.mjs`(Windows).
