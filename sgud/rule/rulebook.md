# 規則帳本

本檔為套件設計與開發階段之規則帳本(藍圖),為要求程式碼須長成什麼樣,或由規格產出之測試(項目/說明/流程)有哪些,包含軸、單一擁有者、已知限制、破壞性變更紀錄,以及對應是哪些測試檔案或指令等,由agent自行編列、擴充與維護.當前已做到哪些記於`sgud/state/state.md`.過長時依類型拆為`rulebook_<類型>.md`,本檔只留索引.

## Claude 多帳號

| 規則 | 內容 | 盤點 |
|---|---|---|
| R1 不刷新權杖 | 本套件不呼叫任何權杖端點、不送推論請求、不送暖機訊息;過期之 access token 一律由 Claude Code 自行以 refresh token 刷新.登入只走 `claude auth login`(Anthropic 官方流程) | `git grep -n -E "oauth/token\|v1/messages\|refresh_token" src/` 應為 0 |
| R2 寫使用中檔案必持 Claude Code 之鎖 | 寫 `.credentials.json`、`.claude.json` 前依序取 `<configDir>/.oauth_refresh.lock`、`<configDir>.lock`、`<configDir>/.storage-write.lock`、`<全域設定>.lock`(資料夾鎖,與 proper-lockfile 相容:憑證鎖殘留判定 60 秒、設定鎖 10 秒,持有期間每 5 秒更新,單次更新失敗不算失去);建立或查詢得 `EPERM`、`EACCES`、`EBUSY` 同視為占用而重試;任一鎖取不到即整次放棄、不動任何檔,已取得者全部釋放;殘留鎖先改名搬走、核對後才刪,移除失敗與被占用同樣計入重試次數並非阻塞等候,用盡即拋 `can not remove stale lock <鎖名> (code X)`(不帶路徑),鎖恰好消失時之立即重試一次取鎖合計至多 3 次;寫入各檔之前以 `chkHeld()` 當場核對仍持有,已失去即拋 `code: 'LOCK_LOST'` 不再寫.細則見下〈R2〉 | `src/claudePaths.mjs` 之 `credLocks`、`configLock`;`src/dirLock.mjs`;`test/unit-dirLock.test.mjs` |
| R3 先存再換、原文照寫、只換一鍵、失敗即還原 | 換出前於鎖內重讀使用中憑證寫回其槽位(保住最新輪替之 refresh token);備份全域設定並產生其新內容後,才寫入目標憑證;寫入全域設定失敗即還原使用中憑證,寫入憑證之前先留未完成切換之標記(細則見下〈R3〉〈R16〉);憑證原文照寫不重新序列化;全域設定只替換 `oauthAccount`,其餘鍵與順序、縮排、換行原樣;寫入皆原子(wsemi `fsWriteTextAtomic`);寫後回讀核對 | `src/claudeAccounts.mjs` 之 `switchClaude`、`prepareConfig`、`restoreCred`、`finishActive`、`fixProfile`;`test/unit-switchClaude.test.mjs` |
| R4 不輸出權杖 | 回傳值、訊息、記錄(含 `--log` 檔、監看登錄與切換日誌)皆不含 accessToken、refreshToken | 輸出 grep 權杖樣式應為 0 |
| R5 登入不動使用中帳號 | 登入以暫存 `CLAUDE_CONFIG_DIR` 執行,登入前後比對使用中帳號之檔案,有變即警告(登入前之讀取先於建立暫存夾,讀不到或全域設定不是物件者不起登入) | `loginClaude` |
| R6 自動輪換 | 見下〈R6〉 | `src/claudeRotate.mjs`;`test/unit-claudeRotate.test.mjs`、`test/unit-listClaude.test.mjs`、`test/unit-cliClaude.test.mjs` |
| R7 定時輪換以事件可觀察 | 見下〈R7〉 | `src/claudeRotate.mjs`;`test/unit-startRotateClaude.test.mjs` |
| R8 參數檢測 | 依 dspec〈輸入參數之檢測機制〉,opt 一律經 wsemi `getOptReader` 讀取;決定寫入目標或是否改寫憑證之鍵(`configDir`、`globalConfigPath`、`slotsRoot`、`claudeExe`、`expectFrom`、`threshold`、`includeScoped`、`funGetQuota`,及給了即有意義之 `emails`)屬 K3 之例外,給了而無效即拒(`invalid opt.<鍵>: must be <種類>`,不回顯值);`emails` 未給(`undefined`、`null`)為「全部槽位」,給了而無效仍拒;其餘(`email` 預填、`intervalMs`、`onResult`、`onTrace`、`stopAfterSwitch`、`singleton`、`stopPollMs`、`logPath`、`withQuota`、`timeoutMs`、`pollMs`、`switchLog`、`trigger`)非預期即視為未給;`switchClaude`、`rotateClaude`、`startRotateClaude` 之 `claudeExe` 只供取版本記入切換日誌(R11),給了而無效時版本記「未知」、不起任何程式、不拒絕;槽位缺漏之 email 放 `err.missing`,登入失敗之暫存夾放 `err.staging`,不寫入訊息 | `grep -rn "getOptReader" src/`;`test/unit-*.test.mjs` 之 rejects 案 |
| R9 一台一個監看者 | 見下〈R9〉 | `src/claudeWatch.mjs`;`test/unit-watchClaude.test.mjs`、`test/unit-cliClaude.test.mjs` |
| R10 開機常駐監看(選配) | 見下〈R10〉 | `src/claudeAutostart.mjs`、`src/cliAutostart.mjs`;`test/unit-claudeAutostart.test.mjs` |
| R11 切換步驟日誌 | 見下〈R11〉 | `src/claudeSwitchLog.mjs`、`src/claudeAccounts.mjs`;`test/unit-switchLog.test.mjs` |
| R12 切換後之提示 | 見下〈R12〉 | `src/claudeSwitchLog.mjs`、`src/cliSwitch.mjs`、`src/cliRotate.mjs`;`test/unit-switchLog.test.mjs`、`test/unit-cliClaude.test.mjs`、`test/unit-claudeActive.test.mjs` |
| R13 本機事件通知 | 見下〈R13〉(與 Claude 多帳號各規則無關,獨立功能) | `src/event*.mjs`、`src/cliEvent.mjs`、根目錄 `event*.mjs`;`test/unit-eventInbox.test.mjs`、`test/unit-eventHook.test.mjs`、`test/unit-eventHub.test.mjs`、`test/unit-eventCli.test.mjs`、`test/unit-eventOwner.test.mjs` |
| R14 外部切換偵測與槽位可能過期 | 見下〈R14〉 | `src/claudeActive.mjs`、`src/claudeAccounts.mjs`、`src/claudeRotate.mjs`、`src/cliList.mjs`;`test/unit-claudeActive.test.mjs` |
| R15 事件類讀檔分三種狀態 | 見下〈R15〉 | `src/eventCommon.mjs`(`readJsonState`、`readJsonRetry`、`readTokenState`)、`src/eventTimers.mjs`;`test/unit-eventTimers.test.mjs`、`test/unit-eventIo.test.mjs` |
| R16 使用中憑證之認定與未完成切換之標記 | 見下〈R16〉 | `src/claudeOwner.mjs`、`src/claudeAccounts.mjs`、`src/claudeRotate.mjs`;`test/unit-claudeOwner.test.mjs` |
| R17 槽位內之檔毀損 | 見下〈R17〉 | `src/claudeStore.mjs`、`src/claudeAccounts.mjs`、`src/cliList.mjs`;`test/unit-slotFiles.test.mjs` |

### R2 帳號類目錄鎖

與 Claude Code 之 proper-lockfile 共用同一路徑,故協定不變:建資料夾成功即取得,持有期間定時更新其修改時間,逾殘留判定未更新者視為殘留.

- **接手殘留**:先改名搬走(同一資料夾,暫名 `<鎖名>.stale-<搬走時刻毫秒>-<pid>-<隨機碼>`),核對搬走者之修改時間即判定殘留時所見才刪;不同者為判定後他方重建或更新之鎖,搬回並視為他方持有.原位已有新鎖者不搬回,只清自己搬走者.直接依路徑刪除會刪到他方剛取得之鎖,不得使用.
- **暫名之清理**:取得鎖後清理同一鎖之殘留暫名,只清搬走時刻已逾該鎖殘留判定者(他方可能正在核對),名稱不全合格式者不動.
- **剛建立即不在原位**:恰被另一方依先前所見搬走核對,視為未取得,照被占用等候重試.
- **視為占用之錯誤碼** `isLockBusyCode`(`EEXIST`、`EPERM`、`EACCES`、`EBUSY`;與〈R9〉之登錄互斥共用,不各列一份):Windows 上他方正在刪除該資料夾之瞬間,建立或查詢同名者得 `EPERM` 等,不是權限問題,故照被占用等候重試;重試用盡而最後一次仍為該類者,拋 `can not create lock <鎖名> (code X)` 或 `can not stat lock <鎖名> (code X)`.其餘錯誤碼(如上層資料夾不存在)不重試,立即拋錯.
- **失去之判定**:原位之鎖不見、修改時間已不是自己上次所設,或距最後一次成功更新已達該鎖之殘留判定而仍更新不了,三者之一才算失去;查詢或更新單次失敗(如被防毒暫時占用)只於 1 秒後再試.未達殘留判定者他方不得接手,故仍為持有.時刻取動作之前者,不高估剩餘時間.
- **持有核對** `chkHeld([dirs])`(`withDirLocks` 傳給其函數):當場查各鎖之修改時間是否為自己上次所設,不只看定時器所留之旗標(行程停頓或長時間同步工作後,定時器尚未執行);仍持有者順帶更新時間(切換各步皆同步,占用重試可達數秒,其間定時器不執行).已失去者拋 `code: 'LOCK_LOST'`、`lock lost: <鎖名, …>`.
- **呼叫點**:寫回槽位(已在槽位者、自動收錄者)、留下標記、寫入目標憑證、更新標記、寫入全域設定、還原使用中憑證(只核對憑證鎖)、補寫全域設定,各於寫入之前.
- **釋放**:不看先前是否判定失去,當場核對,仍為自己者即刪除,已被他方接手者不刪;查詢或刪除失敗者至多再試 5 次、每次隔 20 毫秒(`RELEASE_RETRIES`、`RELEASE_WAIT_MS`,與〈R9〉之登錄互斥共用);仍查不到而最後一次成功更新未達殘留判定者,他方不得接手,直接刪除;已達者或刪不掉者留待殘留判定,`withDirLocks` 之結果以 `left` 列出鎖名.
- **警告** `lockNotes({ compromised, left })`(單一擁有者):最後一次寫入之後才被接手者(切換結果仍有效)為 `lock taken over while held: …`,留下鎖者為 `lock not released: … (others wait until it is stale)`;`switchClaude`、外部切換偵測、`rotateClaude` 與紀錄之鎖皆經此.
- **標記與鎖推演**(skill role-coder-for-validate Step 6):中止於搬走之後、刪除之前,只留暫名而原位已空,他方可立即取得,暫名由下次取鎖者清理;兩方同判殘留者只有一方搬得走,後到者搬到他方新鎖時搬回;核對與寫入之間仍有極短空窗(proper-lockfile 協定本身之限制),以寫入原子與回讀核對兜底.
- **盤點**:`git grep --untracked -n "chkHeld(" src/`(`claudeAccounts.mjs` 之呼叫 8 處,即上列呼叫點);`git grep --untracked -n -E "rmSync|renameSync" -- src/dirLock.mjs`(刪除只有 `removeMoved` 與 `release`);`git grep --untracked -n "isLockBusyCode(" -- src`(命中 5:`dirLock.mjs` 之建立與查詢、`claudeWatch.mjs` 之建立、接手與寫入登錄),`git grep --untracked -n "'EPERM'" -- 'src/claude*.mjs' src/dirLock.mjs`(只有 `isLockBusyCode` 之定義);`git grep --untracked -n "lockNotes(" -- src`(呼叫 5:`claudeAccounts.mjs` 2、`claudeActive.mjs` 2、`claudeRotate.mjs` 1;每個 `withDirLocks` 之呼叫點皆有).測試 `test/unit-dirLock.test.mjs`(25 案)、`test/unit-switchClaude.test.mjs`.

### R3 切換之次序、還原與補寫

- **次序**:先取標記之內容(使用中帳號之紀錄存在而讀不到者於此拒絕,〈R16〉),再①寫回使用中帳號至槽位 ②備份全域設定並產生只替換 `oauthAccount` 之新內容 ③留下未完成切換之標記(〈R16〉,`wrote: false`)後寫入目標憑證,寫妥即把標記改為 `wrote: true` ④寫入全域設定,記下使用中帳號之紀錄,再移除標記 ⑤回讀核對.寫入目標憑證為止失敗者(含標記寫不進去)兩份使用中之檔皆未動.
- **全域設定之根不是一般物件者**(含 `null`、陣列、字串):`readLive` 以 `invalid global config: must be a JSON object` 拒絕,先於任何寫入;讀使用中之檔者皆經 `readLive`,故列表、收錄、輪換、登入亦同,不外洩 `TypeError`.
- **步驟⑤**:紀錄先於回讀更新,故核對失敗不致把先前帳號之槽位誤標過期.讀不到檔者先依 `readJsonFile` 既有之重試,仍讀不到即拋 `code: 'SWITCH_UNVERIFIED'`(`cause` 為原錯誤;兩份檔皆已是目標帳號);讀得到而內容不符者拋 `verify failed: …`.
- **憑證寫妥後失敗**(更新標記失敗、步驟④失敗,同一路徑):以切換前之原文還原使用中憑證(原子寫入;切換前無憑證檔者移除剛寫入者;有檔而無有效登入者寫回其原文),以原錯誤拒絕,日誌寫明已還原.還原亦失敗者拋 `code: 'SWITCH_INCOMPLETE'`(`cause` 為原錯誤),訊息與日誌寫明須再執行一次切換.憑證鎖已被接手者不還原(憑證檔可能已由他方改寫),同為 `SWITCH_INCOMPLETE`.還原不了而標記尚未改為 `wrote: true` 者再試一次改寫;已還原而標記移除不了者改回 `wrote: false`(〈R16〉).
- **補寫**:目標即使用中帳號而全域設定之 `oauthAccount` 不屬該帳號(以 `accountUuid` 比對,任一方沒有者比對 email)時,備份後補寫,`already` 仍為 `true`,`warnings` 註明;所屬帳號係以全域設定認定者(`isOfConfig`:依其 email 認定,或該 email 之槽位屬 `accountUuid` 不同之帳號而 `owner.slot` 為 `null`),兩份使用中之檔本來一致,不補寫,寫回槽位時亦以全域設定之帳號資訊為準,不用槽位內之舊者;`owner.slot` 為 `null` 而該槽位標記過期者照拒(`SLOT_STALE`,只是 email 相同不算目標即使用中帳號);沒有全域設定檔者只警告、不建檔;補寫失敗即拒絕.
- **使用中憑證所屬之槽位**:見〈R16〉.寫回之帳號資訊亦須屬該槽位之帳號,否則沿用槽位原有者.
- **測試**:`test/unit-switchClaude.test.mjs` 之〈a switch that fails half way〉19 案、`test/unit-claudeOwner.test.mjs`.

### R11 切換步驟日誌

- **範圍**:凡經 `switchClaude` 之切換皆寫——手動 `claudeSwitch.mjs`、`rotateClaude`、`startRotateClaude`(含 `claudeRotate.mjs` 之單次與監看)、程式庫呼叫;寫入點只在 `switchClaude`,格式與位置之唯一擁有者為 `src/claudeSwitchLog.mjs`,命令列與輪換不另寫一份.
- **位置與開關**:預設 `<slotsRoot>/_switch.log`(與 `_watch.log` 同夾);`opt.switchLog` 給非空且不含 NUL 之字串為路徑,給 `false` 關閉,其餘(含未給)一律用預設.`rotateClaude`、`startRotateClaude` 原樣轉傳.
- **寫法**:追加一行一次,沿用 `cliCommon.mjs` 之 `appendLog`(逾 1 MB 改名 `<檔>.1`,只留一份);每行 `YYYY-MM-DD HH:mm:ss`(UTC+8)加 `[pid N]` 加訊息.
- **觸發來源**:`opt.trigger` 為 `manual`(`claudeSwitch.mjs`)、`rotate-once`(`rotateClaude`)、`rotate-watch`(`startRotateClaude`),其餘(含未給)為 `library`;日誌寫作「手動」「輪換(單次)」「輪換(監看)」「程式庫呼叫」.
- **行**:開始(來源、`from -> to`、Claude Code 版本);取得鎖;步驟 1 寫回使用中帳號至槽位、步驟 2 備份全域設定並產生新內容、步驟 3 寫入目標憑證(標記寫不進去者,失敗行之步驟名為「步驟3 留下未完成切換之標記」,憑證寫妥後改寫不了者為「步驟3 更新未完成切換之標記」,成功皆不另記)、步驟 4 寫入全域設定之 `oauthAccount`、步驟 5 回讀核對,各一行成敗(略過者寫原因);更新標記或步驟 4 失敗者其後一行寫還原使用中憑證之結果,步驟 5 讀不到檔者其後一行寫兩份檔皆已為目標帳號;目標即使用中帳號而補寫全域設定者一行「補寫全域設定之oauthAccount」;`warnings` 逐項一行;失敗為「`<步驟>`: 失敗 (錯誤類別 代碼)」(wsemi `getDiagBriefErr`,**不寫 `err.message`**——`JSON.parse` 之錯誤訊息可帶原文;鎖之錯誤另寫鎖名,其訊息只含資料夾名);結束為 `切換結束: 已切換`、`切換結束: 未切換(原因)`(原因:已是該帳號、使用中帳號不符預期、目標槽位不存在、目標憑證無效、目標登入已過期、目標槽位可能過期、前一次切換未完成、未完成切換之標記讀不到)或 `切換結束: 失敗`.
- **不寫者**:引數無效(`email`、`opt` 之 K3 鍵)於任何日誌之前即拒絕,不寫(此時呼叫端程式有誤,且未必能定出日誌位置);`rotateClaude` 未走到 `switchClaude` 之結果(`keep`、`exhausted`、`single` 等)非切換,不寫;唯監看於 `switch-incomplete` 出現與解除時各寫一行(〈R16〉).
- **Claude Code 版本**:只在取鎖**之前**取得(持鎖期間不起子行程);執行檔依 `opt.claudeExe`(見 `resolveClaudeExe`),其路徑含 VS Code 外掛資料夾名 `anthropic.claude-code-x.y.z` 者,執行檔存在時直接取該版本(不起行程)、不存在記未知(2026-12-16 主控依 C 類外審補:原以路徑名記出假版本),否則執行 `<exe> --version`(wsemi `execCli`,上限 5 秒;另給 `exitGraceMs` 500 毫秒,該行程已結束而其衍生行程仍握著輸出管道時即定案並銷毀管道,命令列不因此退不出去);取不到、`claudeExe` 給了而無效(不改用預設執行檔)記「未知」,不中斷切換;日誌關閉時不取.
- **不寫入**:權杖、憑證原文、槽位內之檔;email 照 `_watch.log` 之寫法;email 形狀不符者寫 `?`,不讓槽位或全域設定之任意字串進日誌.
- **寫入失敗**:切換照常完成,回傳之 `warnings` 多一筆 `switch log not written (code …)`(至多一筆).
- **盤點**:`git grep --untracked -n "_switch\.log\|openSwitchLog" src/`(檔名與建立點只在 `claudeSwitchLog.mjs`、`claudeAccounts.mjs`).

### R12 切換後之提示

- **理由**(2026-12-18 實測,取代前版「已開啟之 session 不能接續」):session 紀錄檔記其開始時之帳號(`session-owner`);環境變數 `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1` 生效者,切換後已開啟之 session 於新帳號接續;未生效者,命令列互動 session 停在帳號選單(Exit／Change login／Copy／Continue and don't ask again),`claude -p` 以 `--resume`/`--continue` 續接他帳號開始之 session 須加 `--allow-account-switch`.新開之 session 與不續接之 `claude -p` 不受影響.
- **文字單一擁有者** `getSessionHint(env)`(`src/claudeSwitchLog.mjs`):附**本行程所見**之該變數值(`(未設)`、`(空字串)`、值;控制字元換空白、超過 32 字截短);實際切換成功後(`switched`,非 `already`、`changed`)`claudeSwitch.mjs`、`claudeRotate.mjs` 各印一行,切換日誌亦記一行.命令列之既有輸出行與離開碼不變(只增行).
- **盤點**:`git grep --untracked -n "getSessionHint" src/`(定義一處,使用者為 `cliSwitch.mjs`、`cliRotate.mjs`、`claudeAccounts.mjs` 之日誌行).

### R14 外部切換偵測與槽位可能過期

- **理由**:擴充功能或 `/login` 之切換不經本套件,切離帳號最新之權杖未寫回槽位;其後以槽位換回即裝入可能已失效之 refresh token.
- **紀錄**:`<slotsRoot>/_active.json`,以憑證檔路徑(Windows 不分大小寫)分筆 `{ email, accountUuid, at, id }`,不含權杖;`id` 每次寫入皆換新之隨機識別(wsemi `genID`),供辨認紀錄其後是否更新過(`stampOf`、`isRenewed`;沒有 `id` 之舊紀錄以 `at` 原字串代之);讀寫以 `<slotsRoot>/_active.lock`(資料夾鎖,殘留 10 秒)保護.寫入者:`switchClaude`(成功與已是該帳號兩路之前者;已是該帳號者由偵測更新,補寫全域設定或了結未完成之切換者於其後一律更新時刻)、偵測本身(紀錄不存在、毀損或不符時).
- **有未完成之切換者不判定**(〈R16〉之標記為未完成或不明):此時兩份使用中之檔不屬同一帳號,判定只會標錯槽位或以先前帳號重建紀錄;待其完成或標記作廢後才判定.
- **偵測點**:`listClaude`、`captureClaude`、`rotateWith`(每次輪換,含監看之每次檢查)、`switchClaude`(於鎖內).判定一律於 Claude Code 之憑證鎖與設定鎖內重讀;鎖外只做不寫檔之初判(`readMarker`、`needsDetect`),無不符且無作廢之標記者不取鎖.槽位根不存在時不判定、不建夾.`listClaude`、`captureClaude`、`rotateWith` 之偵測失敗不中斷(記切換日誌,下次再判);`switchClaude` 之偵測失敗即中止切換(目標可能正是應標記者).
- **標記**:使用中帳號與紀錄不符 ⇒ 紀錄中之先前帳號槽位 `meta.json` 加 `stale: true`、`staleAt`;紀錄之後才以 `claudeLogin` 寫入之槽位(`source: 'login'` 且 `savedAt` 晚於紀錄)不標記;`switchClaude` 完成前一次未完成之切換時(`finishActive`),以及下一點之情形(`keepSavedOut`),另不標記紀錄當下或之後由本套件寫回者(`source: 'switch-out'`:該不一致多為前一次切換未完成,其步驟 1 已保住先前帳號之最新憑證);標記失敗即拋錯且不更新紀錄.
- **被切離者以作廢之標記為準**(`detectSwitch` 之 `left`):〈R16〉之標記作廢、其 `wrote` 為 `true` 且紀錄自留下標記起未更新過(`isRenewed` 為否,與〈R16〉之判定同一函數,不比時刻)者,其後使用中者是標記之 `to` 而紀錄尚未記到.使用中帳號不是 `to`(以第三個帳號重新登入)⇒ 標記 `to` 之槽位過期(其後以 `claudeLogin` 寫入者除外);紀錄中之先前帳號係切換時剛寫回,不標記.`wrote` 為 `false` 者目標憑證從未寫入,照一般之外部切換判定.
- **清除**:任何重寫槽位者(`writeSlot`:`login`、`capture`、`switch-out`)重寫 `meta.json`,標記隨之消失.
- **使用**:`switchClaude` 拒絕切到標記之槽位(目前使用中帳號即目標者除外;**不設強制旗標**;訊息含 `claudeLogin`、`claudeCapture`);`rotateClaude` 之候選 `state: 'stale'`(不查額度);`listClaude` 之列 `stale: true`(只於標記時帶此鍵)、`switchable: false`,`claudeList.mjs` 標 `[可能過期]` 並印 `STALE_REMEDY`.`switchClaude` 寫入之目標憑證以鎖內重讀者為準(鎖外讀取後 `claudeLogin` 可能已改寫,重讀後無效即拒).`rotateClaude` 略過之槽位於切換日誌寫一行(`輪換略過可能過期之槽位: …; 改選 …`);判斷之後、切換之前才被標記者(`switchClaude` 拋 `code: 'SLOT_STALE'`)更新快照後重新挑選,不以錯誤結束.
- **取用之欄位**(不讀、不印任何權杖值):憑證檔 `claudeAiOauth.accountUuid`(經 `getCredInfo`,該函式另只判 `accessToken`、`refreshToken` 是否為非空字串);全域設定 `oauthAccount.emailAddress`、`oauthAccount.accountUuid`;槽位 `meta.json` 之 `source`、`savedAt`、`stale`;紀錄之 `email`、`accountUuid`、`at`、`id`.
- **標記與鎖推演**(skill role-coder-for-validate Step 6):紀錄寫入原子(暫存加改名);毀損即重建並警告(其前之外部切換偵測不到);`_active.lock` 只包讀-判-寫之毫秒級臨界區;中止於標記之後、紀錄更新之前,下次重判重標(冪等).
- **已知限制**:兩次本套件操作之間 A→B→A 偵測不到;紀錄建立前之切換偵測不到;系統時鐘回調期間,以時刻比較之「紀錄當下或之後寫回者不標記」會判錯,先前帳號之槽位可能多標一次過期(保守方向,重新登入或收錄即清除).
- **盤點**:`git grep --untracked -n -E "detectSwitch\(|detectExternal\(|recordSwitch\(|isStale\(" -- src`(偵測站點:`claudeAccounts.mjs` 之 `detectLive`〔`detectExternal` 與 `switchClaude` 共用〕與 `finishActive`;`detectExternal` 之呼叫者為 `captureClaude`、`listClaude`、`claudeRotate.mjs` 之 `rotateWith`;`isStale` 之使用者:`listClaude`、`switchClaude`、`rotate` 候選迴圈).

### R16 使用中憑證之認定與未完成切換之標記

- **理由**:切換須改兩份檔.停在兩者之間(行程被強制結束、還原亦失敗)而憑證不帶 `accountUuid` 者,Claude Code 其後換發之權杖既不屬全域設定所記之帳號,原文亦與任何槽位不同;只看全域設定之 email 會把目標帳號之新權杖寫進先前帳號之槽位,先前帳號最新之 refresh token 即遺失.
- **標記**:`<slotsRoot>/_switching-<雜湊>.json`,內容恰為 `{ from, to, at, record, wrote }`(`from` 為留下當時全域設定之 email,無者為空字串;`record` 為留下當時使用中帳號紀錄之識別〔`stampOf`〕,沒有紀錄或其內容毀損者為空字串;`wrote` 為布林,目標憑證是否確已寫入;`at` 只供人查看,不作判定),不含權杖,原子寫入.雜湊取自憑證檔路徑(`recordKey`,Windows 不分大小寫)之 SHA-256 前 12 碼:槽位根可由多個設定資料夾共用,各記各的.底線開頭,列出槽位時略過.
  - **留下**(`wrote: false`):寫入目標憑證之前;寫不進去即不切換(`can not write the switch marker, nothing was switched`,保留系統錯誤碼).
  - **留下之前讀不到紀錄者拒絕**:其內容(`markerTexts`)於偵測外部切換之後、寫回槽位(步驟①)之前即取,紀錄存在而讀不到者以 `can not read _active.json (code …)` 拒絕(與沒有未完成之切換而偵測時讀不到者同一訊息),使用中之檔、槽位、標記與備份皆未動.理由:記為空字串而該次又停在兩份檔之間者,其後紀錄讀得到即被誤判為已了結,目標帳號換發之權杖會存進先前帳號之槽位;移到步驟①之後者,該步已把使用中憑證寫回槽位,重試時原文相同而不再警告.目標即使用中帳號者不留標記,不因此拒絕.
  - **更新**(`wrote: true`,其餘不變):憑證寫妥之後、寫入全域設定之前;寫不進去即還原使用中憑證並拒絕(〈R3〉).分兩階段之理由:停在寫入憑證之前者兩份檔未動,使用中者仍為先前帳號,不分則其後換發之權杖會被認成目標帳號.
  - **移除**:兩份檔皆寫妥並記下使用中帳號之紀錄後;憑證寫入失敗,或寫入全域設定失敗而已還原者.動工前即有未完成之切換而本次未動使用中之檔或已還原者,改回原有之標記而不移除(該狀態仍在).只動內容仍為自己所寫者.兩份檔皆已寫妥而移除失敗者只警告,下次再移除(`markerLeft`).
  - **已還原而移除不了**:標記停在 `wrote: true` 會使其後換發之權杖被認成目標帳號,故改回 `wrote: false`(留下當時之原文);此標記仍為 `pending`、不會自行移除,日誌如實寫自動輪換暫停至下一次手動切換(`markerPending`),不寫「下次再移除」.改寫亦失敗者維持原狀,日誌相同.
- **狀態**(`readMarker`):`none` 無標記;`pending` 未完成(全域設定之帳號仍為 `from`);`void` 作廢(已不是 `from`:兩份檔已寫妥只差移除,或他方已重新登入、補寫;或該次切換已了結,見下);`bad` 內容毀損(含缺 `record`、`wrote`)或讀不到,不當成沒有.作廢者於 Claude Code 之鎖內先判定外部切換再移除(`detectLive`;判定失敗或使用中帳號不可辨者留待下次).
  - **已了結而標記刪不掉**:使用中帳號之紀錄(〈R14〉)已不是標記之 `record` 所指之那一筆(`isRenewed`)者,全域設定之帳號雖仍為 `from`(其後以先前帳號重新登入)亦為 `void`.未完成期間不更新紀錄,故紀錄換過即表示該次已了結.不比時刻(時鐘回調者會把已了結與未完成顛倒,同一毫秒寫兩次者時刻相同);不看「紀錄已為 `to`」,因重新登入經偵測後紀錄即改為先前帳號.判定時沒有紀錄或讀不到者無從得知,仍為 `pending`.`record` 須於鎖內、偵測外部切換之後取(偵測可能更新紀錄).
- **認定** `findOwner`(單一擁有者 `src/claudeOwner.mjs`;切換寫回槽位與收錄一律用之,列表與 `getActiveClaude` 於有未完成之切換時用之),依序:①憑證之 `accountUuid` ②原文與某槽位逐字相同 ③`pending` 且 `wrote` 為 `true` 者為標記之 `to` ④全域設定之 email(`wrote` 為 `false` 者由此).`accountUuid` 皆已知而不同者不採;`bad` 者只採①②.認不出即拒絕,不寫任何檔.
- **收錄何時比對槽位**:沒有未完成之切換,且憑證與全域設定之 `accountUuid` 不相牴觸者,`captureClaude` 直接存入全域設定所記帳號之槽位,不讀其他槽位(他人之槽位毀損不影響收錄,自己之槽位毀損者以收錄重建);`pending` 者才比對,讀不到或格式不合之槽位略過並於 `warnings` 註明(`slot <槽位名> skipped: <檔名> can not be read`).
- **收錄覆寫之前先備份**(`keepReplaced`):所存槽位原有之 `.credentials.json` 與使用中者不同時,以原文備份為 `replaced-credentials.json.<時間>.bak`(沿用 `backupCred`;**不與猜測警告所指之 `slot-credentials.json` 共用檔名**:正常收錄同一帳號之換發權杖亦備份,共用份數者連續收錄數次即擠掉尚待還原之那一份),不論其內容是否合法;備份寫不進去即拒絕而不重寫槽位;重試後仍讀不到者照常重寫,並於 `warnings` 註明未留備份(毀損之槽位須能以收錄重建).
- **猜測** `isGuess`(`pending` 而由③或④認定):離線無從分辨三種可能——切換完成到一半、寫入憑證之前即中斷、其間重新登入——故寫回槽位之前把使用中憑證與所認定帳號之槽位原有之憑證各備份一份至 `<slotsRoot>/_backup/`(`credentials.json.<時間>.bak`、`slot-credentials.json.<時間>.bak`,各留 5 份,見下〈備份之份數〉),`warnings` 加一則固定訊息,列出三種可能與其後之處置;備份寫不進去即不寫回.處置依來源分兩則:切換所發者(`GUESSED`)標記已隨切換完成而移除,可直接以檔案還原或重新登入(其間曾重新登入者,所認定帳號之備份可能是已失效之舊權杖,不放回而以 `claudeLogin` 重新登入該帳號);收錄所發者(`GUESSED_CAPTURE`)標記仍在,**須先切換一次使其了結**,再重新登入兩個帳號(未切換即重新登入再收錄者,仍依標記認定而再次存錯).
- **備份之份數**(`backupText`、`backupCred`;`_backup` 之 `claude.json`、`credentials.json`、`slot-credentials.json`、`replaced-credentials.json` 各自計數):各留 5 份,為剛寫入者與其餘依檔名時間最近之 4 份;剛寫入者不列入排序刪除(時鐘回調後其時間可能早於全部既有者,一併排序即當場被刪,而警告仍稱已保留).憑證類與任一份既有備份相同者,以現在之時間重寫一份並刪去舊者:反覆重試不擠掉其他內容之備份,而警告所指者恆為最近一份(留用舊檔者,使用者依常理取最近一份即取到別的帳號之權杖,且該份若為最舊,下一次備份即被刪).時鐘回調期間仍以檔名時間排序,最近一份不一定是剛寫入者.
- **失敗時不丟警告**:`switchClaude` 取得鎖之後才失敗者,已累積之 `warnings` 附於該 `Error`(沒有警告者不加此鍵),`runSwitchCli` 於失敗訊息之後逐則印出:猜測而把使用中憑證寫進槽位之後才失敗者,重試時改由原文相同認出而不再警告,只記日誌者使用者無從得知.
- **命令列之帳號數限制不適用於未完成者**:可用帳號不足 2 個而有未完成之切換(`isUnfinished`,含標記讀不到者)時,`runSwitchCli` 照常呼叫 `switchClaude`,使警告與輪換所寫之「手動切換一次」在命令列做得到;標記讀不到者因此印出其處置而不是帳號不足之說明.未給 email 者仍印用法;沒有未完成之切換者照舊以離開碼 4 結束.
- **自動輪換不猜測**:`pending`、`bad` 者 `rotateClaude`(含監看)回傳 `action: 'switch-incomplete'`,不查額度、不切換;判斷之後才出現者由 `switchClaude` 於鎖內以 `code: 'SWITCH_PENDING'`(給了 `expectFrom` 者)擋下,結果相同.監看只於狀態改變時於切換日誌記一行(`輪換暫停: …`、`輪換恢復: 已無未完成之切換`),檢查失敗(`error`、`busy`)不算改變;命令列監看同一文字不重複印.
- **`bad` 之手動處置**:`switchClaude`、`captureClaude` 拋 `code: 'SWITCH_MARKER_UNREADABLE'`,訊息指出檔名(不含路徑).拒絕之前(`keepBeforeRefuse`)先把使用中憑證與全域設定所記帳號之槽位憑證備份至 `_backup`(檔名同上;任一讀不到者只備份其餘,訊息如實說明;寫不進去者訊息帶錯誤碼並要求先排除,仍以同一 `code` 拒絕):其後之處置會蓋掉兩者之一.處置之次序固定為:①於 Claude Code 以要使用之帳號重新登入;②前次切換之目標帳號若不是重新登入者,其最新權杖只在備份內,槽位為舊,以 `claudeLogin` 重新登入該帳號,或確認備份屬該帳號後蓋回其槽位;③最後才刪除該檔並切換.②不可移到③之後:重試之切換若正是切往該帳號,裝入使用中者即為舊權杖,其後切離時步驟①又以它蓋回剛處置好之槽位,且無警告.
- **標記與鎖推演**(skill role-coder-for-validate Step 6):
  - (a)中止一致性:中止於留下標記之後、寫入憑證之前者,兩份檔未動而標記為 `pending`,憑證原文與先前帳號之槽位相同(步驟①剛寫回),由②認出,其後先前帳號換發者由①④認出;中止於兩份檔之間者由①②③認出;中止於憑證寫妥而標記尚未更新之極短期間者,尚未換發時由②認出,已換發者由④誤認為先前帳號(有備份與警告);中止於寫妥之後、移除之前者為 `void`,下次移除.
  - (b)先查後寫:標記之寫入與移除皆於 Claude Code 之四個鎖內.
  - (c)無法解析即不明:見 `bad`.
  - (e)無標記而已不一致(舊版留下者):照④,與無標記時同.
  - (f)核對持有者:留下標記前後與更新標記前各呼叫一次 `chkHeld`;移除前比對內容仍為自己所寫(失去鎖後他方可能已寫入其標記).
  - (d)(g)(h)(i)(j)不適用:標記不作互斥之用,互斥由〈R2〉之鎖負責.
- **已知限制**:①猜測可能不對(恰於未完成期間重新登入,或中止於憑證寫妥而標記尚未更新之極短期間),由備份與警告救回;②他方切換進行中之毫秒級期間,列表與輪換於鎖外可能讀到 `pending`,輪換該次不動作,下次即恢復;③`captureClaude` 寫槽位不持 Claude Code 之鎖;④標記遺失(遭他方刪除)而憑證不帶 `accountUuid` 者無從得知切換未完成,照全域設定認定,收錄亦同;⑤目標帳號之權杖使用過後,使用者於未完成期間以先前帳號重新登入,全域設定之帳號仍為 `from`,標記不作廢:憑證帶 `accountUuid` 者認得出是先前帳號,但目標帳號之槽位不標記過期;⑥已還原而標記既移除不了亦改寫不了(檔持續被他方占用)者停在 `wrote: true`,其後換發之權杖會被認成目標帳號,由備份與警告救回;⑦`_backup` 各名只留 5 份且不分帳號:標記未了結期間每次換發即收錄者,每次皆為猜測(各有警告與備份),逾 5 次即擠掉較早者;時鐘回調期間連續備份者,只保證最後一次寫入者留下.
- **盤點**:`git grep --untracked -n -E "findOwner\(|writeMarker\(|removeMarker\(|keepGuessed\(|keepBeforeRefuse\(" -- src`(`findOwner` 之呼叫 4:`captureClaude`、`listClaude`、`getActiveClaude`、`switchClaude`;`writeMarker` 2:留下與更新;`removeMarker` 6:`detectLive`、`finishActive`、`switchClaude` 4;`keepGuessed`、`keepBeforeRefuse` 各 2:`captureClaude`、`switchClaude`);`git grep --untracked -n -E "keepReplaced\(|isRenewed\(|stampOf\(" -- src`(`keepReplaced` 1:`captureClaude`;`isRenewed` 2:`detectSwitch`、`readMarker`;`stampOf` 2:`isRenewed`、`markerTexts`);`git grep --untracked -n -E "backupText\(|backupCred\(|readRecord\(|hasUnfinished\(" -- src`(`backupText` 之呼叫 2:`backupCred`、`prepareConfig`;`backupCred` 5:`keepGuessed` 2、`keepReplaced` 1、`keepBeforeRefuse` 2;`readRecord` 2:`readMarker`〔讀不到者視同沒有〕、`markerTexts`〔讀不到者拒絕〕;`hasUnfinished` 1:`runSwitchCli`);`git grep --untracked -n "_switching-" -- src`(檔名只在 `claudeOwner.mjs`).測試 `test/unit-claudeOwner.test.mjs`(59 案)、`test/unit-slotFiles.test.mjs`、`test/unit-cliClaude.test.mjs`.

### R17 槽位內之檔毀損

- **判定**:`readSlot`(`src/claudeStore.mjs`)讀槽位之 `.credentials.json`、`.claude.json`、`meta.json`,任一讀不到、不是合法 JSON 或內容不是物件(`null`、陣列、字串)者,以固定訊息拋錯(`can not read …`、`can not parse …`、`invalid …: must be a JSON object`,只帶檔名)並帶 `file`;不外洩原始之 `TypeError`,不回顯內容.
- **逐一處置**(站點全集):

| 站點 | 讀法 | 毀損時 |
|---|---|---|
| `listClaude` | `scanSlots`(不中斷) | 該列 `unreadable: <檔名>`、`email` 為槽位名、不可切換、額度為 `error` 之 `unreadable-slot`;`claudeList.mjs` 標 `[讀不到 <檔名>]` 並附處置,其餘列照常 |
| `captureClaude`(認定所屬) | 無未完成之切換者不讀;否則 `scanSlots` | 略過並警告(〈R16〉) |
| `captureClaude`(覆寫前備份) | 所存槽位之 `.credentials.json` 原文(`fsReadText`,不解析) | 內容毀損者照樣備份;讀不到者警告而仍重寫(〈R16〉) |
| `switchClaude`、`getActiveClaude`、`rotateClaude` | `readAllSlots`(任一毀損即拋錯)、`readSlot` | 以固定訊息拒絕,不動使用中之檔 |
| `markStale`(外部切換偵測) | `readSlot` | 偵測失敗,`listClaude`、`captureClaude`、輪換記切換日誌而不中斷 |
| `loginClaude`(暫存資料夾) | `readJsonFile` | 視同沒有憑證或帳號資訊,以既有之固定訊息拒絕並帶 `staging` |

- **修復**:該帳號使用中者收錄,否則重新登入;兩者皆不解析既有內容即重寫三檔,收錄另先備份原有之憑證.
- **盤點**:`git grep --untracked -n -E "scanSlots\(|readAllSlots\(|readSlot\(" -- src`.測試 `test/unit-slotFiles.test.mjs`(14 案)、`test/unit-loginClaude.test.mjs`.

### R6 自動輪換

- **資料來源**:以 w-dispatch-ai 之 `getQuotaClaude` 唯讀查額度(`opt.funGetQuota` 可注入外部額度來源,供測試以虛擬額度驗證切換).
- **門檻**:任一全帳號視窗(5 小時、7 天)之使用率大於等於門檻即換,**預設 99.5%**(單一模型視窗預設不計,`includeScoped` 才計).
  - **理由(1.0.4,由 100 改為 99.5)**:額度端點之精確值為小數一位,真到 100 時進行中之請求已會被拒;提早 0.5% 換之代價至多 0.5% 週額度.換帳號對新開之 session 與不續接之 `claude -p` 不中斷(見 `sgud/exp/experience.md` 一);已開啟之 session 能否接續取決於環境變數(R12).
- **候選之略過**:`login-expired`(登入過期)、`stale`(槽位可能過期,R14)、`blocked`(已達門檻帳本),皆不查額度.
- **清單**:`opt.emails` 選用.未給(`undefined`、`null`)時取全部槽位(順序同 `listClaude`,憑證無效者不取),**每次檢查重讀槽位**,其後新登入之帳號自動納入;給了而無效(非陣列、含非 email 項、含未收錄者)仍拒.清單內之 email 依序、重複者只取一次.
- **帳號不足**:可用帳號不足 2 個時**不動作**,回傳 `action: 'single'`、`reason`、`accounts`(可用帳號數)與 `slots`(清單之帳號數,未給 `emails` 者為全部槽位數).**可用** = 使用中者(其憑證完整),以及憑證完整、登入未過期且未標記可能過期之槽位;輪換、列表、切換一律以 `countUsable` 計數,兩數不同時訊息一併寫明.此判斷唯一擁有者為 `src/claudeMulti.mjs`(`MIN_ACCOUNTS`、`countUsable`、`isSingle`、`singleReason`),輪換內由 `rotateWith` 於取得清單後、查額度之前判定(故不查額度、不取鎖、不動檔).
- **不動作情形**:前一次切換未完成(`action: 'switch-incomplete'`,先於帳號不足與額度查詢判定,見〈R16〉)、查不到使用中帳號之額度、使用中帳號不在清單、判斷期間已被他方切換者皆不動作.
- **已達門檻帳本**:已達門檻者記於 `_rotate.json` 至其重置時刻,期間不換回;同時只容許一個輪換(`_rotate.lock`).
- **偵測並自動切換**:`startRotateClaude({ intervalMs: 60000, stopAfterSwitch: true, singleton: true })`;`stopAfterSwitch` 於某次檢查為 `switched` 且目標額度已知未達門檻時自動停止(換到額度未知之帳號者不停,待之後某次檢查確認使用中帳號額度已知且未達門檻,或再換到已知者才停);`exhausted` 等其餘結果不停.
- **命令列**(`src/cliRotate.mjs`,進入點 `claudeRotate.mjs`):`--emails`(選用)、`--threshold N`(預設 99.5)、`--interval N`(整數分鐘 1～1440,常駐,一律 singleton)、`--until-switched`(須配 `--interval`)、`--log <檔>`(每行亦追加寫入,逾 1 MB 輪替為 `<檔>.1`,時戳 UTC+8)、`--status`、`--stop`(此二者不可與其他參數並用);不認得之參數(含 `--help`)、缺值、重複、非整數之 `--interval` 一律以離開碼 2 拒絕.常駐於自動停止後印最後一行原因並離開.
- **離開碼**(唯一擁有者 `src/cliCommon.mjs` 之 `EXIT`):`0` 正常、`1` 執行失敗(含單次檢查得 `switch-incomplete`)、`2` 參數錯誤、`3` 清單內已無可用帳號、`4` 本機可用帳號不足 2 個.
- **列表與切換之配合**:`claudeList.mjs` 標示可切換者(`switchable`:本機至少 2 個帳號且該帳號憑證有效),`--quota`(`withQuota`)另列額度,登入已過期者(access token 剩 60 秒以下;使用中帳號取使用中憑證之期限)標示 `expired` 而不查額度,查詢失敗為 `error`;`claudeSwitch.mjs` 於可用帳號不足 2 個時印說明並以離開碼 4 結束、不切換(有未完成之切換者除外,〈R16〉);切換成功後之觀察讀取失敗只提示,離開碼仍為 0.列表之使用中帳號,其 `accessTokenExpiresInMin`、`refreshTokenExpiresInDays` 取自實際使用中之憑證,不取槽位副本.
- **盤點**:`git grep --untracked -n "countUsable(\|isSingle(" -- src`(命中 9:定義 2、`claudeRotate.mjs` 3〔`emails` 給了而不足 2 個者先判一次〕、`cliList.mjs` 2、`cliSwitch.mjs` 2);`git grep -n "99.5" src/ README.md`(預設門檻站點).

### R7 定時輪換以事件可觀察

- `startRotateClaude` 啟動即檢查一次,其後於前一次結束後隔 `intervalMs` 再查(不重疊);參數於呼叫時解析一次;檢查拋錯不中止計時器.
- 回傳 `{ stop, done }`:`stop()` 回傳 Promise(等進行中之檢查結束,重複呼叫回傳同一個),`done` 於計時器停止並移除登錄後 resolve 為 `{ reason, n }`;停止原因 `reason`:`manual`(呼叫 `stop`)、`switched`(`stopAfterSwitch` 自動停止)、`requested`(收到停止請求)、`superseded`(登錄被他方接手).
- `opt.onTrace` 依 dspec〈計時器相關函數之觀察回調與測試〉(wsemi `getTrace`、凍結之原始值事件、回調錯誤隔離、`stop` 後無事件).事件:`start`、`check`、`result`、`error`、`heartbeat`(singleton 時)、`wait`、`stop`(最後一個,帶 `reason`).
- 測試以事件同步,不以等待時間判定(唯「停止後無新檢查」之否定斷言以遠大於間隔之時間觀察).

### R9 一台一個監看者

換帳號為整機生效(下一個請求起;對已開啟之互動 session 之影響見 R12),故整機一個監看者即足,多個只會互搶.

- **登錄**:`<slotsRoot>/_watch.json`(`{ pid, mode, threshold, intervalMs, startedAt, heartbeatAt, log }`,不含權杖,寫入原子);識別為 `(pid, startedAt)`;`mode` 為 `until-switched` 或 `forever`.
- **存活**:`isPidAlive(pid)` 且心跳(`heartbeatAt`)未逾 `3 × intervalMs + 60 秒`.存活者在即**同步拋錯**(`err.watcher` 為其登錄);殘留(pid 不存在或心跳逾時)者接手;登錄存在而**無法解析即拋錯**(訊息寫明刪除之條件),不當成沒有、不取其中之 pid.
- **互斥**:登錄之「讀-判斷-寫」以 `_watch.lock`(資料夾鎖,同步 `mkdir` 取得,臨界區內無 `await`)保護;殘留判定 10 秒、**等候上限 15 秒(大於殘留判定)**;殘留者先改名搬走再核對搬走者之修改時間即判定時所見者,不同即放回(兩方同時判定殘留時不誤收他方剛取得之鎖);**釋放前核對修改時間仍為取得時所記者**,不同即不刪(持有逾殘留判定而被他方接手時,不刪他方之鎖;取得時未能查得時間者照刪),查詢或刪除失敗者比照〈R2〉之釋放重試;`EEXIST`、`EPERM`、`EBUSY`、`EACCES` 同視為占用而重試(`isLockBusyCode`,見〈R2〉);**殘留者搬不動**(改名一再失敗,如被防毒或索引暫時占用)時不得空轉:失敗後落到等候上限與每次 10 至 40 毫秒之稍候,逾上限即拋 `lock busy`(mutcheck 發現初版於此無上限、無稍候,見 experience);**不等候即重試者**只有「剛被釋放」與「殘留已搬走」,一次取得合計至多 3 次(`GUARD_QUICK`),其餘每次重試之間皆稍候並受等候上限約束:建立持續得占用類錯誤碼而該資料夾並不存在者(如槽位根不可寫)到期拋 `can not create lock _watch.lock (code X)`;最後一次為「已存在」者拋 `lock busy: _watch.lock`.唯讀之 `getWatchClaude`、`stopWatchClaude` 之讀取不取鎖.
- **心跳**:每次檢查前後,以及等待期間每 `min(intervalMs, 60 秒)`;更新前於鎖內核對登錄仍是自己,**被接手即停止**(reason `superseded`),且檢查開始時之心跳若發現被接手,**該次檢查不再執行**(不得於已停止後仍切換帳號);登錄被刪除時補回自己之登錄;心跳讀寫失敗(如登錄暫時讀不到)留待下次.
- **停止**:`stopWatchClaude` 寫 `<slotsRoot>/_watch.stop`(指名目標之 `pid` 與 `startedAt`),監看者每 `stopPollMs`(預設 2 秒)檢查,**只回應指名自己者**,結束前刪除請求檔並移除登錄;呼叫端輪詢登錄是否移除,逾時(預設 30 秒)即撤回請求並回報失敗.**不殺行程**:殺在切換中途會使憑證與 `oauthAccount` 不一致,且無從自動還原(切換自己失敗者則會還原,見〈R3〉);此時四個鎖與未完成切換之標記皆留在原位,輪換回 `switch-incomplete` 而不動作,待鎖逾殘留判定(約 1 分鐘)後對同一目標再執行一次 `switchClaude` 即修復(〈R16〉).結果 `state`:`none`、`stopped`、`gone`、`timeout`.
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

### R13 本機事件通知

本機之事件中樞(hub)、發布(send)、接收(wait/stream)與 Claude Code Stop hook 叫醒.以 w-pubsub(aedes,MQTT 3.1.1)為傳輸;與 Claude 多帳號各規則互不相干,不讀、不寫任何憑證或槽位檔,不動既有 `claude*` 功能.**不做**:`eventChannel`(MCP channel)、`eventAutostart`(開機自動啟動中樞).

**語意**

- **發布(`eventSend`)**:QoS 1,**PUBACK 後才 resolve**,預設 5 秒逾時、不重試;逾時或中樞不可連即失敗(離開碼 1),事件不視為已送出.內容(UTF-8)≤ 16 KiB、`meta` 序列化後 ≤ 4096 位元組、`type` 1～64 字元不含空白與控制字元、`id` 須英數起首、其後英數底線連字號(1～128;不得以底線起首,以免與收件匣內之 `_notified.json`、`_hubdown.json` 相撞)、對象名為英數底線連字號 1～64(不含小數點、斜線;`_all` 只可發布不可接收).排程(`--at`、`--after-min`)事件由中樞存入 `timers.json`,到期以 QoS 1 轉發並於成功後才自檔移除,中樞重啟後重載;`time` 為實際轉發時間(非排定時間).
- **接收(`openReceiver`)**:固定 clientId `event-<對象>` 之持久 session,訂閱 `event/<對象>` 與 `event/_all`;**二段確認**——事件先以「暫存名再改名」寫入 `inbox/<對象>/<id>.json`,寫入成功才確認(MQTT ack),寫入失敗不確認而於重連後重送;以 `id` 去重(收件匣已有者為 `dup`、`_done/` 已有者為 `done-already`,皆確認但不重寫;`dup` 仍通知呼叫端——中樞已代收者——是否再印由 `_notified.json` 決定;`done-already`、`closed` 不通知);不合事件形狀之訊息記錄後丟棄並確認(重送亦不會變合法).**接收端須在線(或事後重連)事件才會落入收件匣**,離線期間事件留在中樞.
- **確認(`eventAck`)**:收件匣檔移入 `_done/`,**修改時間更新為確認當下**(保留 7 天自確認時起算;改名不改修改時間,不更新則久未確認者一確認即於下次清除被刪);`_done/` 於接收端啟動時清除逾期者.
- **通知判準(`dueEvents`)**:從未通知者,以及通知後已逾 `remindMs`(`--remind-min`,預設 30 分鐘)仍未確認者(標為提醒);通知時間記於 `inbox/<對象>/_notified.json`.
- **對象鎖**:同一對象同時只容一個接收端(`eventWait`、`eventStream`、hook 共用 `locks/<對象>.lock`,排他建立之鎖檔含 pid 與持有者識別,持有期間每 5 秒更新);持有者行程不存在或鎖檔逾 30 秒未更新者為殘留,可被後到者接手(先改名移開再核對內容,不誤刪他方新建之鎖);已有持有者之第二個接收端回報 `busy`(離開碼 4,hook 為 0).
- **交接(`--handover`)**:新接收端見持有者即原子寫 `locks/<對象>.handover`(`{ holder, by, at }`;持有者換人即改寫,取得後移除自己寫的);持有者之心跳(5 秒)讀到指名自己且請求行程存活之請求即自行結束(不殺行程),`timeoutMs` 10 秒內取不到鎖即回 `busy`.`eventStream` 持有者結束前不輸出也不記通知時間尚未印出之事件,由新接收端取得;`eventWait`/hook 持有者回 `handover`(`eventWait` 離開碼 4、hook 0).
- **對象名綁定專案**:擁有者記於 `<事件根>/owners/<對象>.json`(`{ project, claimedAt }`;釋放後 `{ closedAt }`,其後認領者保留 `closedAt`).專案根 = `--owner` 明給者,否則 hook 模式之 `CLAUDE_PROJECT_DIR`,否則 cwd 往上最近含 `.git` 之夾(無則起點);比對鍵 = `resolve` → `realpath` → 去尾端分隔字元 → win32 不分大小寫.取鎖前與取鎖後各查一次,他專案即 `owner`(離開碼 5),不建鎖不碰收件匣;等待交接期間對象改屬他專案者不再要求持有者交接(`canAsk`),回 `owner`;`--owner` 為呼叫端明示之專案根(非存取控制,本綁定防的是不同專案誤用同名);紀錄讀不到、毀損或形狀不符即拋錯(不當成無擁有者),訊息指向 `--close-target`.既有收件匣無紀錄者,第一個訂閱者成為擁有者.
- **釋放(`closeTarget` / `eventAck --close-target`)**:只有擁有者專案(或無紀錄、紀錄毀損)可做;以 handover 取得鎖(持有者自行結束,取不到回 `busy`),**先寫 `{ closedAt }` 再移** 收件匣內發布時間 ≤ `closedAt` 之事件入 `_done/`(其後發布者留給下一個訂閱者),清 `_hubdown.json`;`writeInbox` 丟棄發布時間 ≤ `closedAt` 之事件(`closed`),`dueEvents` 亦不交付(寫入與釋放交錯而落檔者);已排程之事件不取消.`dueEvents` 只交付 `target` 等於本對象或 `_all` 之事件(僅大小寫不同之對象名共用收件匣夾);`writeInbox` 改名就位後再核對 `_done/`(另一寫入者已寫且已確認者不留在收件匣).
- **中樞代收**:中樞內部用戶端另訂 `event/+`,寄給具名對象(不含 `_all`)之事件一律 `writeInbox`(與接收端同一函式、同一去重),故首次訂閱即收到;寫入失敗拋出使其重送,至多 5 次(依對象與 id 分別計)後記 `hold-failed` 放行;`ensureEventHub` 起中樞者等到子行程寫下 `hub.pid`(訂閱已就緒)才返回 `started`;中樞已可連者亦等 `hub.pid` 所記行程存活(至多 `READY_WAIT_MS` 5 秒,逾時照常回 `running`).接收端收到已代收之事件(`dup`)照常通知一次,並於訂閱後延遲再查一次收件匣(涵蓋中樞先落檔之時序).
- **中樞(`eventHub`)**:只綁 `127.0.0.1`,預設埠 8717(`--port` 可改);以隨機 token(64 位元十六進位,`token` 檔,暫存檔加 `linkSync` 建立即互斥)驗證;單例——同埠、同事件根(資料庫被鎖)之第二個中樞啟動失敗(`HUB_START`)而不影響第一個.**發布端與接收端皆不自動啟動中樞**,中樞不可連時回報 `eventHub.mjs --ensure` 之提示;只有 `--ensure`(`ensureEventHub`:`detached`、`windowsHide: true`、等到可連才返回)會起中樞行程.
- **Stop hook(`eventWait --hook`)**:非互動 session(環境變數 `CLAUDE_CODE_SESSION_ATTENDED` 不為 `1`,且未加 `--attended`)不等候、立即離開碼 0,且不取鎖、不記通知時間;同一對象已有接收端者離開碼 0;有待通知事件寫摘要至 stderr 並以離開碼 2 叫醒;逾時離開碼 0;**中樞不可連時於 `--remind-min` 內只叫醒一次**(記於 `inbox/<對象>/_hubdown.json`,中樞恢復連線即清除);hook 等候時間為 `timeout` 減 1 分鐘,於被終止前自行結束.摘要中事件內容經 `sanitizeLine` 截斷並去控制字元,完整內容在收件匣檔(**內容為不受信任之輸入**).
- **離開碼**(唯一擁有者 `src/eventCommon.mjs` 之 `EVENT_EXIT`、`HOOK_WAKE`):`0` 成功(有事件、已發布、已確認)、`1` 其他失敗(含中樞不可連)、`2` 參數錯誤、`3` `eventWait` 等候逾時、`4` 對象已有接收端或本接收端已交接(`eventWait`、`eventStream`)、`5` 對象由他專案使用(`eventWait`、`eventStream`、`eventAck --close-target`、hook);**3、4 與 `claudeRotate.mjs` 之 3(無可用帳號)、4(帳號不足)數值相同而語意不同,各以該命令列之說明為準**;`--hook` 以 `2` 叫醒 Claude(此 `2` 與「參數錯誤」同值,hook 之參數錯誤另寫 stderr 說明).
- **錯誤型別**:`EventError.code` 為 `EVENT_INVALID`(參數無效,訊息固定、不回顯傳入之值)、`HUB_UNREACHABLE`、`HUB_TIMEOUT`、`HUB_START`、`EVENT_IO`;對象已有接收端不是錯誤,以結果之 `state: 'busy'` 回傳.
- **參數**:opt 經 wsemi `getOptReader`,`port`、`eventRoot`、`owner`、`hubScript` 給了而無效即拋錯(不改用預設——改用預設會使事件送往另一個服務或寫到別處);分鐘數(`timeoutMin`、`remindMin`、`maxMinutes`、`afterMin`)給了而無效者同樣拒絕(`chkMinutes`,上限 525600;決定何時放棄等待與何時提醒),前三者之 `undefined`、`null` 為未給,預設取 `MINUTES`(命令列與函數共用),`afterMin` 只有 `undefined` 為未給;`at` 須為存在之日期且在 `Date` 可表示之範圍;`meta` 須為一般物件(wsemi `isPlainObj`);其餘依各函式 JSDoc.
- **匯出**:事件函式不在 `WManageAi.mjs` 與預建 `dist/`(經 w-pubsub 依賴 MQTT 與 LevelDB 原生模組,併入 UMD bundle 使其由 165 KB 增至 772 KB 且載入失敗),改由 `src/WManageAiEvent.mjs`(以 `w-manage-ai/src/WManageAiEvent.mjs` 匯入)提供.
- **事件形狀(同一規則,多處套用)**:`buildEvent`(發布端)、`isEventShape`(接收端、中樞載入排程、`writeInbox`)同一規則——`id`、對象名之字元集,`type` 1～64 字元且無空白與控制字元,`source` ≤ 64 字元且無控制字元,`content` ≤ 16 KiB(位元組);`writeInbox` 於組檔名前再驗事件形狀與對象名(縱深防禦);`formatHookSummary` 之 `type`、`source`、`content` 皆經 `sanitizeLine`(收到之事件未必經 `buildEvent`).`meta` 之 `toJSON` 回傳 `undefined` 者為不可序列化(`EVENT_INVALID`).
- **計時上限**:`waitEvent` 之 `timeoutMin`、`streamEvent` 之 `maxMinutes` 經 `toTimerMs` 封頂於 2147483647 毫秒(Node `setTimeout` 逾此值即改為 1 毫秒而立即觸發);命令列分鐘數至多 525600.`streamEvent` 之 `onEvents` 拋錯時,串流以該錯誤 reject(啟動時之輸出與計時器內之輸出皆然),`finally` 釋放接收端與對象鎖(不成為未捕捉之例外).
- **hook 設定與路徑參數之驗證**:`getEventHookConfig` 與命令列同規則——`timeoutSec` 120～86400 之整數(等候時間為其減 1 分鐘、至少 1 分鐘,故下限為 120;60 秒者等候時間會與 hook 之 timeout 相等)、`remindMin` 0～525600、`port` 1～65535、`eventRoot` 非空;命令以雙引號包住路徑,故 node、腳本、事件根路徑含 `"`、反引號、`$`、`%` 或控制字元者拒絕(`EVENT_INVALID`;命令列為用法錯誤、離開碼 2).命令列之 `--event-root` 空字串拒絕(`path.resolve('')` 為目前之工作目錄).
- **檔案配置**(事件根預設 `~/.w-manage-ai/event`,`--event-root` 可覆寫):`token`、`db/`(中樞持久化)、`hub.log`(逾 1 MB 輪替)、`hub.pid`、`timers.json`(保留檔 `timers.json.<corrupt|invalid>-<時刻>`,見 R15)、`locks/<對象>.lock`、`inbox/<對象>/{<id>.json,_done/,_notified.json,_hubdown.json}`.

**站點全集與判準**(盤點指令於 2026-12-23 實跑,命中數與下列相符;指令改動後須重跑核對)

| 規則 | 盤點指令 | 命中 | 判準 |
|---|---|---|---|
| 只綁本機 | `git grep --untracked -n -F -e 'mqtt://${HOST}' -e 'host: HOST' -- 'src/event*.mjs' src/cliEvent.mjs` | 5(`eventClient:61`、`eventHub:62`、`eventHub:141`、`eventReceiver:39`、`eventSend:70`) | 全部經 `HOST`(`eventCommon.mjs`,`127.0.0.1`)——已套 5/5 |
| 無對外位址 | `git grep --untracked -c -E "0\.0\.0\.0\|host: '::'" -- 'src/event*.mjs' src/cliEvent.mjs` | 0 檔 | 應為 0 |
| 不自動啟動 | `git grep --untracked -n -E "child_process\|spawn\(\|execFile\|fork\(" -- 'src/event*.mjs' src/cliEvent.mjs` | 2(`eventHub.mjs:3`、`:314`) | 起行程只在 `ensureEventHub`;`git grep --untracked -n "ensureEventHub(" -- src 'event*.mjs'` 之呼叫者只有 `cliEvent.mjs:196`(`--ensure`,另一命中為定義)——已套 |
| QoS 1 | `git grep --untracked -n -E "\.publish\(\|\.subscribe\(" -- 'src/event*.mjs'` | 4(發布 `eventHub:191`、`eventSend:94`;訂閱 `eventHub:215`、`eventReceiver:82`) | 皆 QoS 1——已套 4/4 |
| 二段確認 | `git grep --untracked -n "handleMessage" -- 'src/event*.mjs'` | 2(`eventHub:146`、`eventReceiver:44`) | 皆於處理成功後才返回(確認);失敗拋出使其重送(中樞代收有次數上限)——已套 2/2 |
| 對象鎖與擁有者 | `git grep --untracked -n -E "acquireTargetLock(Handover)?\(" -- src` | 7(定義 `eventInbox:250`、`:407`;`acquireTargetLockHandover` 內部 2;呼叫 `eventWait:39`、`:40`〔`takeLock`,接收端經此〕、`eventWait:401`〔`closeTarget`〕) | 接收端只經 `takeLock`(取鎖前後查擁有者)——已套 |
| 擁有者紀錄 | `git grep --untracked -n -E "readOwner\(\|claimOwner\(\|releaseOwner\(\|closedBefore\(" -- src` | 12(`eventOwner` 定義與內部 6;`eventInbox:29`、`:116`;`eventWait:33`、`:47`、`:395`、`:413`) | 寫入只在 `claimOwner`(取鎖後)、`releaseOwner`(取鎖後);`closedBefore` 之兩處為寫入端(`writeInbox`)與交付端(`dueEvents`)之釋放時刻守門——已套 |
| hook 之互動判定 | `git grep --untracked -n "SESSION_ATTENDED" -- src` | 1 檔(`eventHook.mjs` 之 `ATTENDED_ENV`) | 讀取點唯一;其餘命中為說明註解 |
| 不寫設定檔 | `git grep --untracked -n -E "settings(\.local)?\.json" -- 'src/event*.mjs' src/cliEvent.mjs 'event*.mjs'` | 2(`cliEvent.mjs:561`、`eventHook.mjs:128`) | 皆為說明文字,無寫入——已套 |
| 不碰憑證 | `git grep --untracked -n -i -E "credentials\|\.claude\.json\|claudePaths\|claudeAccounts\|slotsRoot" -- 'src/event*.mjs' src/cliEvent.mjs src/WManageAiEvent.mjs 'event*.mjs'` | 0 | 應為 0 |
| 預建 bundle 不含事件 | `git grep -n -i "event" -- src/WManageAi.mjs`;`git status --short -- dist` | 0;無變更 | 應為 0 與空 |
| 根目錄命令列 | `ls event*.mjs`;`git grep --untracked -n -E "exitCode\|process\.exit" -- 'event*.mjs'` | 6 檔;`process.exitCode = await run…Cli` 6 處,`setTimeout(() => process.exit(), 5000).unref()` 4 處(`eventHub`、`eventSend`、`eventStream`、`eventWait`;`eventAck`、`eventHookConfig` 不連網故無) | 進入點只解析並呼叫 `run…Cli`(`src/cliEvent.mjs`)——已套 |
| 測試不碰真實事件根 | `git grep --untracked -n "homedir" -- test/unit-event*.test.mjs test/tools/eventFixture.mjs`;`git grep --untracked -n -E "['\"]\./tmp\|/tmp/\|tmpdir" -- test/unit-event*.test.mjs test/tools/eventFixture.mjs` | 2(`unit-eventCli` 斷言夾具之事件根不是真實者〔以 `os.userInfo().homedir`〕、`unit-eventInbox` 只讀路徑計算);0 | 夾具於 `test/_tmp/<案名>-*` 建假家目錄,命令列子行程之 `USERPROFILE`、`HOME` 指向它;不用預設埠與 8899(`unit-eventCli`「夾具之事件根在暫存假家目錄…」案斷言) |
| 測試不執行使用者之 `claude` | `npx mocha test/unit-testHome.test.mjs` | `testHome.mjs` 載入後 PATH 不含有 `claude` 執行檔之資料夾;位於真實家目錄之下者只以路徑比對即移除,不列舉其內容 | 未給 `claudeExe` 之切換會以 PATH 上之 `claude` 取版本(R11),故由各測試檔共用之防護移除;`APPDATA`、`LOCALAPPDATA` 亦指向假家目錄 |
| 測試行程內亦不碰真實家目錄(事件類與帳號類) | `npx mocha test/unit-testHome.test.mjs` | 22 個 `test/*.test.mjs` 之第一個 import 皆為 `./tools/testHome.mjs`,且皆不用系統暫存夾 | 行程內呼叫漏給 `eventRoot`、`slotsRoot`、`configDir` 者須落在 `test/_tmp/home-*`;新增測試檔須照做(守門案自動抓出);`testHome.mjs` 只可依賴 Node 內建模組.起因:一案把 `runHook(cfg, env, opt)` 寫成 `runHook(cfg, opt)`,選項落空而用了真實事件根與預設埠 |

**已知限制**

1. **代收之範圍**:中樞代收寄給具名對象之事件,故首次訂閱前者不遺失;`event/_all` 不代收(對象集合無法事先得知,只送達當時已建立持久 session 者);代收須中樞為本版(舊版中樞執行中須結束後重起);中樞第一次啟動時於內部訂閱建立前之極短時間內發布者仍可能遺失(`ensureEventHub` 等到 `hub.pid` 寫出才返回).
2. **一個對象一個接收端**;第二個回報 `busy`.hook 行程於 Claude session 被強制結束(如 `taskkill`)時可成孤兒,持有該對象鎖至其 `timeout` 結束——期間新 session 之 hook 因 `busy` 而離開碼 0、不叫醒;以對象鎖檔內之 pid 結束該行程即可(持有者行程已不存在之鎖立即視為殘留、可接手).
3. 排程事件之 `time` 為實際轉發時間,非排定時間.
4. 互動判定依 `CLAUDE_CODE_SESSION_ATTENDED`(Claude Code 2.1.351 實測:互動 `1`、`claude -p` 為 `0`);`CLAUDE_CODE_ENTRYPOINT` 會由 VS Code 外掛繼承而不可靠;VS Code 外掛內互動 session 之值未實測,可加 `--attended` 強制.
5. 中樞 token 為同一使用者可讀之檔(建立時給 `0o600`,於 Windows 不具存取控制效果),用途是擋同機上不知 token 之其他程式誤連或亂發,不防同一使用者之惡意行程.
6. `eventStream` 未以真實 `Monitor` 實測(以子行程讀其 stdout 驗行為);asyncRewake 於事件在回合進行中抵達時之行為未測;連續叫醒實測 11 次(Claude Code 2.1.351,`--model haiku`)未見上限.
7. 對象名與 `id` 區分大小寫(主題、clientId),但於不分大小寫之檔案系統(Windows 之 NTFS 實測 `Main` 與 `main` 為同一資料夾)上,僅大小寫不同者共用收件匣資料夾與對象鎖;請固定同一寫法.Windows 之保留裝置名(`nul`、`CON`、`aux`、`com1`)作檔名與資料夾名於 Windows 11 實測可正常建立與改名,不另限制.
8. 中樞已在執行而 `token` 檔被刪除或損毀(讀得到而不合格;讀不到者不覆寫,見 R15)時,`ensureEventHub` 起之新行程於 `startEventHub` 先 `ensureEventToken`(寫入新 token)後才因埠被占用而結束,原中樞仍以舊 token 運作而與檔不符;須結束原中樞(`hub.pid`)後重新 `--ensure`.程式未改(要改須先綁埠、後寫 token),待使用者裁示.
9. 舊版之持有中接收端不理會 `--handover` 請求:新接收端等 10 秒後回忙碌,待舊接收端自行結束.
10. 對象名綁定以專案根路徑比對:同一套件搬移或更名資料夾後,視為另一專案(以 `eventAck --close-target --owner <舊路徑>` 或刪除該 `owners/<對象>.json` 處置).
11. 命名規則(`<專案名>`、`<專案名>_<任務>`)為慣例,程式不驗前綴是否本專案名;誤用同名由專案根綁定擋下.
12. 中樞代收寫入失敗之重送晚於接收端啟動時之首次核對者,該事件至週期核對(60 秒)才通知,不遺失.
13. `eventStream` 輸出函數拋錯(如 stdout 管線已斷)時,該批事件已記為已通知,至提醒間隔(30 分鐘)才再列出(本版未改,與 1.0.12 相同).

**測試**(皆以真實中樞行程於自動選取之空閒埠、事件根在 `test/_tmp/` 之暫存夾;事件類共 254 案,2026-12-23 以 `mocha --dry-run` 逐檔計〔2026-12-24 重計:帳號類 433 + 事件類 254 + 家目錄守門 6 + 夾具取埠 3 = 696〕)

- `test/unit-eventOwner.test.mjs`(37;其中 3 案為變異補案〔擁有者紀錄格式不合者不視為無主、釋放時刻之邊界等〕;外審補案含:釋放與寫入交錯、釋放期間發布、僅大小寫不同之對象名、代收與確認交錯、`--ensure` 就緒等候兩案、等待交接期間改屬他專案兩案、深層路徑之擁有者訊息、代收寫入失敗之重送與分別計數):專案根判定與比對鍵(`--owner`、`CLAUDE_PROJECT_DIR`、hook 之 `cwd`、git 根與 `package.json`;Windows 大小寫與分隔符)、擁有者認領與他專案拒絕(5)、同專案接手、`--close-target` 之擁有者限制與未確認事件之移轉、交接(`eventWait`、`eventStream`、hook;含無持有者與舊持有者自行結束)、中樞代收首次訂閱前之事件、代收不繞過綁定、參數錯誤訊息.

- `test/unit-eventInbox.test.mjs`(43;含交接請求之指向與存活核對、交接等候預算 0、釋放時刻邊界):常數與路徑、對象名與事件檢測、收件匣寫入去重與清單、通知判準、確認與保留、對象鎖(含另一行程持有、殘留、心跳、被換掉),及邊界、訊息與錯誤分支(常數值、`getEventPaths` 訊息、`buildEvent` 界線與 `meta` 不可序列化之訊息、`isEventShape` 之 `type`/`source`/`content` 界線、`writeInbox` 寫入前再驗事件形狀與對象名、`writeFileAtomic` 暫存名與清理、token 檔 `0o600`、`cleanDone` 保留界線、殘留鎖接手之競態與移開名、心跳持有者被換掉).
- `test/unit-eventHook.test.mjs`(11):`isAttended`、`formatHookSummary`(含 `type`、`source` 之控制字元與截斷)、`getEventHookConfig`(`timeoutSec` 120～86400 之界線與與等候時間之不變式、`remindMin` 上限、`port`、`eventRoot`、命令用路徑之字元限制、對象名之驗證與選項次序、預設值)之純函式案.
- `test/unit-eventHub.test.mjs`(33):投遞與去重、離線補收、二段確認、代收時對象相符而形狀不符之訊息與 `_all` 廣播不寫入收件匣亦不重送、中樞不可連與恢復(含 `holder`、`events`、提示字樣;逾時後不重試,只連一次)、逾時、等候結束時連線與鎖已釋放、排程與重啟重載(含計時器等待時間之界線、排程存檔失敗之不確認與重送)、單例、token、只綁本機、`ensureEventHub`、對象鎖、提醒判準、`eventStream`(含 `onEvents` 拋錯之 reject 與釋放、分鐘數逾計時器上限之封頂)、`ackEvent`、接收端斷線重連之預設間隔.
- `test/unit-eventCli.test.mjs`(34;含交接與釋放之輸出、`runHook` 之 `busy`／`handover` 回傳、擁有者紀錄寫不下):各命令列之參數錯誤表(含 `--event-root` 空字串對全部命令之拒絕)、內容邊界、發布/等候/確認/串流之子行程流程與離開碼、`eventHookConfig`(含以 shell 執行其命令、`--timeout-sec` 界線與訊息、設定片段驗證失敗為用法錯誤、`nodePath`/`scriptPath` 覆寫)、`eventWait --hook` 各狀態(非互動、互動、提醒、同對象、中樞不可連)、`eventHub --ensure`.
- `test/unit-eventArgs.test.mjs`(16):分鐘數、時刻、`meta`、`hook` 設定之數字與路徑、去控制字元與截斷.
- `test/unit-eventIo.test.mjs`(57):讀檔三狀態之各站點、對象鎖之心跳與接手、等候與串流遇一時讀不到、連線期間即失敗者不成為未處理之拒絕(扣住訂閱之確認使先後確定)、原子寫入與殘留暫存檔、帳號類 `writeTextAtomic` 失敗時之 `code` 與訊息全文.
- `test/unit-eventTimers.test.mjs`(23):排程檔之八種狀態、保留檔、狀態提示、`ensureEventHub` 之等待與回報(已寫下 `hub.pid` 而不可連者不回報 `started`;所起行程結束後他方中樞才可連者回報 `running`).
- 真實 Claude Code 叫醒之證據(互動 ConPTY、`claude -p` 略過、連續 11 次)為手動實測,驅動腳本含本機路徑而不入庫;結果見 `sgud/state/state.md`〈事件通知〉.

### R15 事件類讀檔分三種狀態

- **規則**:事件類讀本機 JSON 一律經 `readJsonState(fp, isShape)`(單一擁有者 `src/eventCommon.mjs`),分辨「不存在」(`missing`)、「毀損」(`corrupt`:讀得到而不是合法 JSON,或最外層形狀不合格)、「讀不到」(`unreadable`:占用、權限等,帶系統錯誤碼);呼叫端逐站定處置,**不得把毀損或讀不到當成不存在,讀不到者不得以空內容覆寫**.須等占用解除者用 `readJsonRetry`(非阻塞,合計 2.5 秒,間隔 0.2 秒).中樞憑證檔(純文字)以 `readTokenState` 作同樣分辨.
- **排程檔**(單一擁有者 `src/eventTimers.mjs`;排程只存於此檔):

| 情形 | 處置 | `hub.log` 之固定詞彙 |
|---|---|---|
| 不存在 | 空排程 | — |
| 毀損 | 改名保留為 `timers.json.corrupt-<時刻>`(同夾、不覆寫既有保留檔),以空排程啟動;改名失敗即不啟動(`HUB_START`) | `timers-corrupt-kept: <檔名>` |
| 讀不到 | `readJsonRetry` 後仍讀不到即不啟動(`HUB_START`) | — |
| 個別條目不合格 | 只略過該筆;下一次存檔前先複製保留為 `timers.json.invalid-<時刻>`,複製失敗則該次存檔失敗 | `timers-invalid: <筆數>`、`timers-invalid-kept: <檔名>` |

  保留檔存在期間,`ensureEventHub()` 之結果帶 `keptTimers`,`eventHub --ensure` 於 stderr 提示;無者無此鍵、不提示.
- **其餘站點**:

| 站點 | 不存在 | 毀損 | 讀不到 |
|---|---|---|---|
| 對象鎖之心跳(`eventInbox`) | 立即判定失去 | 與讀不到同:連續達 `staleMs` 之一半才判定失去 | 同左 |
| 對象鎖之釋放、交接請求之清除 | 不動作 | 不刪(無法確認為自己所寫) | 不刪 |
| 殘留鎖之接手 | 重試取鎖 | 以檔案識別(`ino`、修改時間)核對為同一份才移開 | 同左 |
| 收件匣清單 | 空 | 該筆略過,檔案保留 | 夾讀不到 ⇒ `EVENT_IO`;單筆讀不到 ⇒ 該筆略過,檔案保留 |
| 已通知紀錄 | 空 | 空(至多重複通知一次) | `EVENT_IO`,不覆寫 |
| 擁有者紀錄 | 無擁有者 | `EVENT_IO`(只有 `--close-target` 可處置) | `EVENT_IO` |
| hook 之中樞不可連紀錄 | 視為未曾叫醒 | 視為未曾叫醒並改寫 | `EVENT_IO`,不叫醒、不覆寫 |
| 中樞憑證 | 建立 | 改寫(見 R13 已知限制 8) | 中樞不啟動;各端回 `HUB_UNREACHABLE` 並附原因 |

- **盤點**:`git grep --untracked -n -E "readJsonState\(|readJsonRetry\(" -- src`(命中 14:定義 2、`readJsonRetry` 內 1、呼叫 11〔`eventHook` 1、`eventInbox` 8、`eventOwner` 1、`eventTimers` 1〕);`git grep --untracked -n "JSON.parse" -- 'src/event*.mjs'` 應為 1(`eventCommon.mjs` 之 `meta` 序列化核對),不得有讀檔者.

## 測試之跑法(晚於 1.0.16)

| 規則 | 盤點指令 | 期望 |
|---|---|---|
| `package.json` 之 test script 用跨套件之限定字串,本套件不另加旗標;「輸出截斷而無 `N passing`、離開碼 0」之防線由主控之跟跑工具提供(成因在 `w-pubsub`／`aedes`,見經驗 §八) | `git grep -n -F '"test":' -- package.json` | 值逐字為 `mocha --parallel "test/*.test.mjs" --timeout 180000` |
| 起中樞之案經 `fx.startHub()` 取埠,不自行先取埠再交給它(重起同一中樞之案例外:須沿用同一埠) | `git grep --untracked -n -E "fx2?\.startHub\(\{ port" -- 'test/unit-event*.test.mjs'`;夾具之換埠重取:`npx mocha test/unit-eventFixture.test.mjs` | 指令之命中只出現於「停止後以同一埠重起」之案(`unit-eventHub` 5 處、`unit-eventCli` 1 處);夾具 3 案全過 |

## 單一擁有者

| 事項 | 擁有者 |
|---|---|
| 帳號不足之判斷與說明詞彙 | `src/claudeMulti.mjs` |
| 監看者登錄、存活、互斥、停止請求 | `src/claudeWatch.mjs` |
| 帳號類目錄鎖(取得、接手殘留、持有核對、釋放)、視為占用之錯誤碼 | `src/dirLock.mjs` |
| 使用中憑證之讀取與所屬帳號之認定、未完成切換之標記 | `src/claudeOwner.mjs` |
| 檢查與計時、停止原因 | `src/claudeRotate.mjs`(`startRotateClaude`) |
| 額度查詢與狀態(`ok`/`expired`/`error`) | `src/claudeQuota.mjs`;列表帶額度於 `src/claudeAccounts.mjs` 之 `listClaude` |
| 命令列之離開碼、log 輪替、旗標解析、時間格式 | `src/cliCommon.mjs` |
| 工作排程 XML 與 schtasks 輸出解析 | `src/claudeAutostart.mjs` |
| 事件通知之常數(埠、主題、上限、離開碼)、路徑配置、對象名與事件檢測、中樞 token、`EventError` | `src/eventCommon.mjs` |
| 事件類讀檔之狀態分辨、原子寫入與暫存檔清除、分鐘數檢測 | `src/eventCommon.mjs` |
| 中樞排程檔之載入、保留與存檔 | `src/eventTimers.mjs` |
| 事件收件匣(寫入去重、清單、通知判準、確認與清除)、對象鎖與交接請求 | `src/eventInbox.mjs` |
| 對象名之擁有者(專案根判定與比對鍵、認領、釋放、他專案拒絕之訊息) | `src/eventOwner.mjs` |
| 外部切換之偵測、紀錄 `_active.json` 與其識別、「可能過期」之標記與補救文字 | `src/claudeActive.mjs` |
| 中樞(broker、排程計時、單例、`--ensure` 啟動) | `src/eventHub.mjs` |
| 與中樞之連線輔助(逾時、探測、不可連之判斷) | `src/eventClient.mjs` |
| 事件發布 | `src/eventSend.mjs` |
| 事件接收(持久 session、二段確認) | `src/eventReceiver.mjs` |
| 等候、串流、確認之流程 | `src/eventWait.mjs` |
| Stop hook 之行為與設定片段、互動判定 | `src/eventHook.mjs` |
| 事件類命令列之旗標解析、用法說明與離開碼對應 | `src/cliEvent.mjs`(離開碼值本身為 `src/eventCommon.mjs` 之 `EVENT_EXIT`) |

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
