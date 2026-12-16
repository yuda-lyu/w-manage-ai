# 累積經驗

本檔為執行工作時特有之累積經驗,留給後續之嘗試、執行與判斷,由agent自行編列、擴充與維護.過長時抽出舊者為`experience_<年月日>.md`,並於本檔註明何時抽出.

## 一、執行中之 `claude -p` 遇 `switchClaude` 換帳號(2026-12-13 實測)

- **作法**:兩個槽位(A 使用中、B 另一帳號,兩者皆有額度).以 `claude -p --model claude-haiku-5-5 --output-format stream-json --verbose` 起一個只讀小檔之探針(逐步讀檔 6 次,每步一個請求),於第 1 個工具呼叫時以 `switchClaude(B, { expectFrom: A })` 切到 B,第 4 個工具呼叫時切回 A;依 stream-json 之 `rate_limit_event`(各帳號之 `utilization` 與 `resetsAt` 不同)判定各請求算在哪個帳號.
- **結果**:
  - 切到 B 後之下一個請求即算在 B(7 日窗 `utilization` 0.79 → 0.12、`resetsAt` 改為 B 之值);切回 A 後之下一個請求即回到 A.
  - 行程不中斷:`result` 為 `success`、`DONE`、7 輪、離開碼 0;stdout 與 stderr 皆無「can't continue」類字樣.
  - `rate_limit_event` 只在額度狀態改變時發出(首個請求、換帳號後之首個請求),其間未發者沿用同一帳號.
- **結論**:執行中之 Claude Code 行程每個請求都重新讀取使用中帳號之憑證.換帳號會使本機**所有**執行中之 Claude Code 行程(主 session 與各派工)於其下一個請求起改用新帳號,**不會**因舊帳號仍有額度而留在舊帳號.輪換之設計因此不必等派工結束才切,但也無法只讓部分行程換帳號;要讓某派工固定在某帳號,須以該帳號之 `CLAUDE_CONFIG_DIR` 另起(未實測).(本結論係 Claude Code 2.1.345 以前及不續接之行程;自 2.1.346 起已開啟之 session 另受帳號綁定,見 §三.)
- **不切換而查非使用中帳號之額度**(同日實測):以 B 之槽位資料夾為 `CLAUDE_CONFIG_DIR` 跑一次最小 `claude -p --output-format stream-json --verbose`(槽位之 `.credentials.json`、只含 `oauthAccount` 之 `.claude.json` 即為合法設定資料夾),`rate_limit_event` 回 B 之 7 日窗(`utilization` 0.12、B 之 `resetsAt`、`status: allowed`),結果 `OK`、離開碼 0,使用中帳號全程維持 A.**副作用**:Claude Code 於槽位內新建 `backups`、`cache`、`plugins`、`projects`、`sessions`、`skills` 六個資料夾(`readSlot` 只讀三檔,不受影響;實測後已移除).**未驗**:該次 B 之 access token 仍有效,`.credentials.json` 修改時間未變;「過期時由 Claude Code 自行刷新並寫回槽位」須待權杖過期後再測.要做成程式時,宜改以暫存之設定資料夾承接上述副作用,但權杖刷新會輪替 refresh token,不得以槽位之複本跑(複本刷新後槽位之 refresh token 即失效),須直接指向槽位並於事後清除新建之資料夾.
- **陷阱**:探針若用 `sleep` 等待,會被使用者全域之 hook 擋下(「standalone sleep」),改以逐步讀檔產生多個請求;以 `spawn` 起 `claude -p` 時提示詞須寫入 stdin 並 `end()`,否則 3 秒後報「Input must be provided」並以離開碼 1 結束.

## 二、1.0.4 開發:監看者、開機監看與實機驗收(2026-12-13)

- **解析外部輸出之函數,夾具須取自真實輸出**:`schtasks /query /tn <名> /fo list /v` 於欄位前另有空行與「資料夾:」標頭列,依行位置取欄會整體錯位(下次執行被解成工作名稱);初版之單元測試假資料不含該列而全綠,至對 60 筆內建工作實跑才現形.改用 `/fo csv /v /nh`(一列,欄位依位置,不受語系與標頭影響);`schtasks` 之輸出與錯誤字串為 cp950,以 `execProcess(..., { codeCmd: 'auto' })` 可正確解碼(「錯誤: 系統找不到指定的檔案。」).測試夾具另放一份真實擷取之 list 輸出,斷言「不接受」而非錯位解讀.
- **`git grep` 不含未追蹤之檔**:新增而尚未 `git add` 之 `src/*.mjs`,`git grep -n … src/` 恆為 0;盤點(含 R1)須加 `--untracked`,或改用 Grep 工具.
- **被接手之監看者不得再切換帳號**:心跳於每次檢查開始時執行,若發現登錄已被他方接手(`superseded`),該次檢查須直接返回;初版仍往下執行一次輪換.測試以極長之 `stopPollMs` 使「被接手」只能由檢查開始時之心跳察覺(正是出錯之路徑),判別性斷言為「額度查詢次數 = result 事件數」.
- **登錄互斥鎖之等候上限須大於殘留判定**(標記與鎖 (d)):初版殘留 30 秒、等候 5 秒,持有者被強制結束後,殘留期間起跑者與心跳皆等候逾時;改為殘留 10 秒(臨界區為同步毫秒級)、等候 15 秒,並匯出兩常數以一個測試守住其關係.同步等候用 `Atomics.wait`(臨界區須無 `await`).
- **兩行程同時起跑之測試**:兩個真實子行程於事件閘門(檔案)放行後同時登錄,勝者與敗者皆保持存活(以離開旗標檔收尾),使敗者判定時勝者之登錄必為存活者;連跑 3 輪,恰一個 `OK`、一個 `FAIL another watcher is already running`.只靠單一行程內之連續呼叫測不出競爭.
- **命令列數字須嚴格解析**:`Number('')` 為 0、`Number('0x10')` 為 16、`Number('1e2')` 為 100,且函數層會把非整數之分鐘數靜默改回預設(5 分鐘);`--interval`、`--threshold` 先以正則限定十進位字面(`--interval` 另須為整數)再轉數字,其餘拒絕.
- **`rotateClaude(undefined)` 與 `rotateClaude(null)` 自 1.0.4 起合法**(`emails` 未給即取全部槽位);測試無效 `opt` 須改用 `[]`、`'x'`、`new Map()`、`0`、`true` 等非物件.
- **實機唯讀驗收(2026-12-13,兩個帳號,A 為使用中)**:`claudeList.mjs` 標 A「不可切換」(使用中)、B「可切換」;`--quota` 兩帳號各回 7 天視窗與單一模型(Fable)視窗,並抓到額度來源之 `label` 已含範圍字樣而被重複印出(已修,見回饋);`claudeRotate.mjs --status` 回「無」;`claudeAutostart.mjs --xml` 產出之檔首兩位元組為 `FF FE`(UTF-16LE 含 BOM)、內容逐項如規則帳本 R10;`--status` 回「未註冊」;`--remove` 只印刪除指令.全程未註冊、未刪除、未切換、未啟動真實輪換.
- **背景重跑被中止時**:被 `TaskStop` 結束之 mocha 會在 `test/_tmp/` 留下假憑證之暫存夾,收尾前須清除並回驗;`npm test` 全套約 1.5 分鐘,連跑與各新增測試檔連跑(每檔 20 次)須以 `timeout` 明給之背景指令執行.
- **README 之 API 一覽由 `toolg/modifyReadme.mjs` 依 JSDoc 重產**(只動標記間之表);命令列與用法段為手寫.
- **mutcheck(2026-12-13,對新增與改動行抽樣 200 變異)**:殺 157、存活 42、逾時 1;存活者多為「錯誤分支與邊界」(檔案系統錯誤之處置、`>`／`>=` 界線、預設值、輸出文字之細節),補案後逐一以 `--rerun --ids` 驗證.①**讀預設值之函數簽章**:wsemi 之讀取器為 `rd(key, default, check, desc, defDesc)`(5 個引數),mutcheck 預設會把描述字串當預設值變異,須加 `--default-fns rd:1,strict:1,strictNum:1,int:1`.②**真缺陷**:變異 `fs.renameSync(dir, moved)` 刪除後測試懸置——殘留鎖搬不動時(改名一再失敗)取得鎖之迴圈既無等候上限、亦不稍候而空轉;改為失敗後落到等候上限與稍候(`claudeWatch.mjs` `acquireGuard`),並以「改名恆失敗之替身」案守住(試次數有限且逾 `guardWaitMs` 即拋 `lock busy`).③**檔案系統錯誤分支之測試法**:對 `fs` 預設匯出物(被測碼與測試共用同一物件)換掉個別方法,只對指定路徑生效、設次數上限(超過即改走真實實作,使被破壞之版本以斷言失敗而非無窮空轉)、每案 `afterEach` 還原;以 `Atomics.wait` 計數驗「有稍候」、以 `readFileSync` 計數驗重試次數.④**界線案**:換掉 `Date.now` 為固定值(`finally` 還原),使「恰等於界線」可重現(登入逾期、額度查詢之 60 秒、`isLive` 以參數注入現在);等待類以每次輪詢把時鐘撥到指定值驗「恰等於 `timeoutMs` 即逾時」.⑤**等價變異**:不可達之防衛條件(`poll` 之 `stopped || !id`:輪詢計時器只在有登錄時建、且停止時同步清除)、冗餘賦值(變數初值已同值,改為註解式空 `catch`)、語意同值(`Atomics.wait` 之預期值 `undefined` 經 `ToInt32` 為 0;`then(() => {})` 對不取引數之後續回呼等同 `then(undefined)`).⑥**測試之速度即變異之判殺速度**:掛起或空轉之變異靠測試內之上限與短 `guardWaitMs` 於數秒內現形,不靠 mutcheck 之逾時.⑦**修正本身要再變異**:為存活者修改 src(`acquireGuard`)後,被改動之區域產生一批新變異,須以 `--at <檔:起-迄>` 對該區域另跑一輪(本次 65 變異得存活 16、逾時 4,補 4 案後 7 項轉殺、其餘為等價或懸置),不能只重跑原存活 id.⑧**同步懸置之逾時變異**(如 `sleepSync(undefined)` 永久等待、搬走者放回後空轉)事件迴圈被擋,mocha 之時限與 `--bail` 皆無效,判殺不了:以 `--custom <規格>` 搭 `--test-cmd "mocha … --reporter spec"` 重跑該變異,看 `<out>/custom/*.log` 末列之已通過案,其下一案即懸置之案,記為 `偵測(懸置):<測試檔>#<案名>`.⑨**固定時鐘之替身設讀取次數上限**(超過即拋錯),使「應於恰好等於界線時結束而未結束」之空轉於十數步內以斷言失敗現形,不致無窮空轉而成逾時;隨機稍候之範圍以 `Math.random` 取 0 與 0.9999999 兩端驗(`10 + floor(r * 30)` 得 10 與 39).⑩**搬走用之私有名稱**(`<鎖>.stale-<pid>-<隨機尾碼>`)之尾碼進位與切片長度不是契約,其變異為等價(證據於該輪之 mutcheck 夾之 evidence).

## 三、切換日誌與切換後提示(2026-12-16)

- **事實**:Claude Code 2.1.346 起 session 綁定其開始時之帳號(紀錄檔之 `session-owner`),整台換帳號後,已開啟之互動 session 每次送出皆被拒;§一「下一個請求起改用新帳號、不中斷」只及於不續接之行程.事後要查,看切換日誌與 session 紀錄檔之 `stored_login_refused`.
- **取版本不連網之兩法**:VS Code 外掛內附之執行檔路徑含版本(資料夾名),讀路徑即得(約 0.1 毫秒);其他執行 `--version`(約 40 毫秒).後者須另設上限並以 `Promise.race` 保底;**只有上限不夠**:行程結束而其衍生行程仍持有輸出管道時,等待方雖於上限返回,本行程卻要等衍生行程結束才能退出(實測:5.1 秒返回、9.2 秒才退出).wsemi `execCli` 之 `exitGraceMs` 會銷毀管道(同一情境 0.6 秒返回並退出);命令列工具起外部程式時一併給.
- **測試陷阱(Windows)**:非 `detached` 之孫行程於父行程結束時即被終止(libuv 之 job object),要造「行程結束而管道仍開」須以 `detached: true` 起,`stdio: ['ignore', 'inherit', 'inherit']`.
- **測試陷阱**:以「第幾次讀取」決定替身何時生效之寫法,改版增減讀取次數即失準(對舊版更不同);改以事件旗標(如「目標憑證改名之後」)切換.
- **鎖內子行程**:版本取得放在取鎖之前;持有 Claude Code 之資料夾鎖期間起子行程,會拉長他方之等待.以包住 `child_process.spawn` 並記錄當時鎖是否持有之案守住.
- **mutcheck**:改切換路徑時一律加 `--bail`——不加者,把切換改壞之變異使監看類測試逐案等 20 秒事件,整批逾時(每個約 50 秒且記為 timeout);加 `--bail` 後每個約 4 秒.取版本之上限與寬限以假時鐘(`mock.timers` 只假 `setTimeout`)驗恰為 5000、500 毫秒;行程是否被拖住以 `process.getActiveResourcesInfo()` 之 `Timeout` 數驗,基準須於第一個 `await` 之後取(mocha 於該時點才建案之逾時計時器).
