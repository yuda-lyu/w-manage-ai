# 規則帳本

本檔為套件設計與開發階段之規則帳本(藍圖),為要求程式碼須長成什麼樣,或由規格產出之測試(項目/說明/流程)有哪些,包含軸、單一擁有者、已知限制、破壞性變更紀錄,以及對應是哪些測試檔案或指令等,由agent自行編列、擴充與維護.當前已做到哪些記於`sgud/state/state.md`.過長時依類型拆為`rulebook_<類型>.md`,本檔只留索引.

## Claude 多帳號

| 規則 | 內容 | 盤點 |
|---|---|---|
| R1 不刷新權杖 | 本套件不呼叫任何權杖端點、不送推論請求、不送暖機訊息;過期之 access token 一律由 Claude Code 自行以 refresh token 刷新(沒在使用之帳號亦同:以其槽位為設定資料夾執行 `claude mcp list` 使其換新,〈R18〉).登入只走 `claude auth login`(Anthropic 官方流程) | `git grep -n -E "oauth/token\|v1/messages\|refresh_token" src/` 應為 0 |
| R2 寫使用中檔案必持 Claude Code 之鎖 | 寫 `.credentials.json`、`.claude.json` 前依序取 `<configDir>/.oauth_refresh.lock`、`<configDir>.lock`、`<configDir>/.storage-write.lock`、`<全域設定>.lock`(資料夾鎖,與 proper-lockfile 相容:憑證鎖殘留判定 60 秒、設定鎖 10 秒,持有期間每 5 秒更新,單次更新失敗不算失去);建立或查詢得 `EPERM`、`EACCES`、`EBUSY` 同視為占用而重試;任一鎖取不到即整次放棄、不動任何檔,已取得者全部釋放;殘留鎖先改名搬走、核對後才刪,移除失敗與被占用同樣計入重試次數並非阻塞等候,用盡即拋 `can not remove stale lock <鎖名> (code X)`(不帶路徑),鎖恰好消失時之立即重試一次取鎖合計至多 3 次;寫入各檔之前以 `chkHeld()` 當場核對仍持有,已失去即拋 `code: 'LOCK_LOST'` 不再寫.細則見下〈R2〉 | `src/claudePaths.mjs` 之 `credLocks`、`configLock`;`src/dirLock.mjs`;`test/unit-dirLock.test.mjs` |
| R3 先存再換、原文照寫、只換一鍵、失敗即還原 | 換出前於鎖內重讀使用中憑證寫回其槽位(保住最新輪替之 refresh token;槽位為較新之登入者不寫回,見〈R3〉);備份全域設定並產生其新內容後,才寫入目標憑證;寫入全域設定失敗即還原使用中憑證,寫入憑證之前先留未完成切換之標記(細則見下〈R3〉〈R16〉);憑證原文照寫不重新序列化;全域設定只替換 `oauthAccount`,其餘鍵與順序、縮排、換行原樣;寫入皆原子(wsemi `fsWriteTextAtomic`);寫後回讀核對 | `src/claudeAccounts.mjs` 之 `switchClaude`、`prepareConfig`、`restoreCred`、`finishActive`、`fixProfile`;`test/unit-switchClaude.test.mjs` |
| R4 不輸出權杖 | 回傳值、訊息、記錄(含 `--log` 檔、監看登錄與切換日誌)皆不含 accessToken、refreshToken | 輸出 grep 權杖樣式應為 0 |
| R5 登入不動使用中帳號 | 登入以暫存 `CLAUDE_CONFIG_DIR` 執行,登入前後比對使用中帳號之檔案,有變即警告(登入前之讀取先於建立暫存夾,讀不到或全域設定不是物件者不起登入) | `loginClaude` |
| R6 自動輪換 | 見下〈R6〉 | `src/claudeRotate.mjs`;`test/unit-claudeRotate.test.mjs`、`test/unit-listClaude.test.mjs`、`test/unit-cliClaude.test.mjs` |
| R7 定時輪換以事件可觀察 | 見下〈R7〉 | `src/claudeRotate.mjs`;`test/unit-startRotateClaude.test.mjs` |
| R8 參數檢測 | 依 dspec〈輸入參數之檢測機制〉,opt 一律經 wsemi `getOptReader` 讀取;決定寫入目標或是否改寫憑證之鍵(`configDir`、`globalConfigPath`、`slotsRoot`、`claudeExe`、`expectFrom`、`threshold`、`includeScoped`、`funGetQuota`,及給了即有意義之 `emails`)屬 K3 之例外,給了而無效即拒(`invalid opt.<鍵>: must be <種類>`,不回顯值);`emails` 未給(`undefined`、`null`)為「全部槽位」,給了而無效仍拒;其餘(`email` 預填、`intervalMs`、`onResult`、`onTrace`、`stopAfterSwitch`、`singleton`、`stopPollMs`、`logPath`、`withQuota`、`timeoutMs`、`pollMs`、`switchLog`、`trigger`)非預期即視為未給;`switchClaude`、`rotateClaude`、`startRotateClaude` 之 `claudeExe` 供取版本記入切換日誌(R11),給了而無效時版本記「未知」、不起任何程式、不拒絕;`startRotateClaude` 另供順帶之維持登入(R18),給了而無效者該次換新記為失敗,不影響輪換;`keepClaude` 之 `claudeExe` 給了而無效即拒;槽位缺漏之 email 放 `err.missing`,登入失敗之暫存夾放 `err.staging`,不寫入訊息 | `grep -rn "getOptReader" src/`;`test/unit-*.test.mjs` 之 rejects 案 |
| R9 一台一個監看者 | 見下〈R9〉 | `src/claudeWatch.mjs`;`test/unit-watchClaude.test.mjs`、`test/unit-cliClaude.test.mjs` |
| R10 開機常駐監看(選配) | 見下〈R10〉 | `src/claudeAutostart.mjs`、`src/cliAutostart.mjs`;`test/unit-claudeAutostart.test.mjs` |
| R11 切換步驟日誌 | 見下〈R11〉 | `src/claudeSwitchLog.mjs`、`src/claudeAccounts.mjs`;`test/unit-switchLog.test.mjs` |
| R12 切換後之提示 | 見下〈R12〉 | `src/claudeSwitchLog.mjs`、`src/cliSwitch.mjs`、`src/cliRotate.mjs`;`test/unit-switchLog.test.mjs`、`test/unit-cliClaude.test.mjs`、`test/unit-claudeActive.test.mjs` |
| R13 本機事件通知 | 見下〈R13〉(與 Claude 多帳號各規則無關,獨立功能) | `src/event*.mjs`、`src/cliEvent.mjs`、根目錄 `event*.mjs`;`test/unit-eventInbox.test.mjs`、`test/unit-eventHook.test.mjs`、`test/unit-eventHub.test.mjs`、`test/unit-eventCli.test.mjs`、`test/unit-eventOwner.test.mjs` |
| R14 外部切換偵測與槽位可能過期 | 見下〈R14〉 | `src/claudeActive.mjs`、`src/claudeAccounts.mjs`、`src/claudeRotate.mjs`、`src/cliList.mjs`;`test/unit-claudeActive.test.mjs` |
| R15 事件類讀檔分三種狀態 | 見下〈R15〉 | `src/eventCommon.mjs`(`readJsonState`、`readJsonRetry`、`readTokenState`)、`src/eventTimers.mjs`;`test/unit-eventTimers.test.mjs`、`test/unit-eventIo.test.mjs` |
| R16 使用中憑證之認定與未完成切換之標記 | 見下〈R16〉 | `src/claudeOwner.mjs`、`src/claudeAccounts.mjs`、`src/claudeRotate.mjs`;`test/unit-claudeOwner.test.mjs` |
| R17 槽位內之檔毀損 | 見下〈R17〉 | `src/claudeStore.mjs`、`src/claudeAccounts.mjs`、`src/cliList.mjs`;`test/unit-slotFiles.test.mjs` |
| R18 維持各帳號之登入 | 見下〈R18〉 | `src/claudeKeep.mjs`、`src/execTree.mjs`、`src/cliKeep.mjs`、`src/claudeStore.mjs`(槽位鎖、判準)、`src/claudeLoop.mjs`;`test/unit-claudeKeep.test.mjs`、`test/unit-cliKeep.test.mjs` |
| R19 使用中之登入之認定、比較與存回 | 見下〈R19〉 | `src/claudeSlots.mjs`(帳號之名稱)、`src/claudeLiveOwner.mjs`、`src/claudeStore.mjs`(比較、槽位之寫入)、`src/claudeAccounts.mjs`、`src/claudeKeep.mjs`、`src/claudeRotate.mjs`;`test/unit-claudeSlots.test.mjs`、`test/unit-slotWrite.test.mjs`、`test/unit-claudeLivePaths.test.mjs`、`test/unit-claudeLiveOwner.test.mjs`、`test/unit-claudeKeep.test.mjs` |
| R20 每月贈送之 API 額度 | 見下〈R20〉 | `src/claudeCredit.mjs`、`src/cliCredit.mjs`、`src/cliList.mjs`、`src/claudeAccounts.mjs`(`listClaude`);`test/unit-claudeCredit.test.mjs`、`test/unit-cliCredit.test.mjs` |

### R2 帳號類目錄鎖

與 Claude Code 之 proper-lockfile 共用同一路徑,故協定不變:建資料夾成功即取得,持有期間定時更新其修改時間,逾殘留判定未更新者視為殘留.

- **接手殘留**:先改名搬走(同一資料夾,暫名 `<鎖名>.stale-<搬走時刻毫秒>-<pid>-<隨機碼>`),核對搬走者之修改時間即判定殘留時所見才刪;不同者為判定後他方重建或更新之鎖,搬回並視為他方持有.原位已有新鎖者不搬回,只清自己搬走者.直接依路徑刪除會刪到他方剛取得之鎖,不得使用.
- **暫名之清理**:取得鎖後清理同一鎖之殘留暫名,只清搬走時刻已逾該鎖殘留判定者(他方可能正在核對),名稱不全合格式者不動.
- **剛建立即不在原位**:恰被另一方依先前所見搬走核對,視為未取得,照被占用等候重試.
- **視為占用之錯誤碼** `isLockBusyCode`(`EEXIST`、`EPERM`、`EACCES`、`EBUSY`;與〈R9〉之登錄互斥共用,不各列一份):Windows 上他方正在刪除該資料夾之瞬間,建立或查詢同名者得 `EPERM` 等,不是權限問題,故照被占用等候重試;重試用盡而最後一次仍為該類者,拋 `can not create lock <鎖名> (code X)` 或 `can not stat lock <鎖名> (code X)`.其餘錯誤碼(如上層資料夾不存在)不重試,立即拋錯.
- **失去之判定**:原位之鎖不見、修改時間已不是自己上次所設,或距最後一次成功更新已達該鎖之殘留判定而仍更新不了,三者之一才算失去;查詢或更新單次失敗(如被防毒暫時占用)只於 1 秒後再試.未達殘留判定者他方不得接手,故仍為持有.時刻取動作之前者,不高估剩餘時間.
- **持有核對** `chkHeld([dirs])`(`withDirLocks` 傳給其函數):當場查各鎖之修改時間是否為自己上次所設,不只看定時器所留之旗標(行程停頓或長時間同步工作後,定時器尚未執行);仍持有者順帶更新時間(切換各步皆同步,占用重試可達數秒,其間定時器不執行).已失去者拋 `code: 'LOCK_LOST'`、`lock lost: <鎖名, …>`.
- **呼叫點**:寫回槽位(連同槽位鎖,傳入 `settleLive`)、留下標記、寫入目標憑證、更新標記、寫入全域設定、還原使用中憑證(只核對憑證鎖)、補寫全域設定,各於寫入之前.寫入各檔之前皆核對,一次動作連寫數檔者每檔各一次:槽位之三檔與寫入前之移走舊憑證(`writeSlot` 收 `chkHeld`,存回、收錄、登入共用;次序見〈R19〉之〈槽位之寫入次序〉),換新後之每次寫入與刪除(〈R18〉).取得鎖後隨即執行之復原(`recoverSlots`)與備份之汰舊(`backupText`)不逐項核對.
- **釋放**:不看先前是否判定失去,當場核對,仍為自己者即刪除,已被他方接手者不刪;查詢或刪除失敗者至多再試 5 次、每次隔 20 毫秒(`RELEASE_RETRIES`、`RELEASE_WAIT_MS`,與〈R9〉之登錄互斥共用);仍查不到而最後一次成功更新未達殘留判定者,他方不得接手,直接刪除;已達者或刪不掉者留待殘留判定,`withDirLocks` 之結果以 `left` 列出鎖名.
- **警告** `lockNotes({ compromised, left })`(單一擁有者):最後一次寫入之後才被接手者(切換結果仍有效)為 `lock taken over while held: …`,留下鎖者為 `lock not released: … (others wait until it is stale)`;`switchClaude`、外部切換偵測、`rotateClaude` 與紀錄之鎖皆經此.
- **標記與鎖推演**(skill role-coder-for-validate Step 6):中止於搬走之後、刪除之前,只留暫名而原位已空,他方可立即取得,暫名由下次取鎖者清理;兩方同判殘留者只有一方搬得走,後到者搬到他方新鎖時搬回;核對與寫入之間仍有極短空窗(proper-lockfile 協定本身之限制),以寫入原子與回讀核對兜底.
- **盤點**:`git grep --untracked -n "chkHeld(" -- src`(呼叫 26 處:`claudeStore.mjs` 4〔`writeSlot`:開始時、移走舊憑證之後、其後兩檔之前〕、`claudeAccounts.mjs` 8〔`settleLive` 之覆寫前備份,與寫回槽位以外之各呼叫點〕、`claudeKeep.mjs` 11〔`renewSlot` 及其所用者 9,標記全域設定所記帳號之槽位、記下「已核對為最新」各 1〕、`claudeSlotsLock.mjs` 1〔`removeExtras`〕、`claudeCredit.mjs` 2〔改寫設定、附加花費〕;另 2 處為說明);`git grep --untracked -n -E "rmSync|renameSync" -- src/dirLock.mjs`(刪除只有 `removeMoved` 與 `release`);`git grep --untracked -n "isLockBusyCode(" -- src`(命中 6:`dirLock.mjs` 之建立與查詢、`claudeWatch.mjs` 之建立、接手與寫入登錄、`claudeStore.mjs` 之 `appendLine`),`git grep --untracked -n "'EPERM'" -- 'src/claude*.mjs' src/dirLock.mjs`(只有 `isLockBusyCode` 之定義);`git grep --untracked -n "lockNotes(" -- src`(呼叫 11,在 10 行:`claudeAccounts.mjs` 5、`claudeActive.mjs` 2、`claudeKeep.mjs` 2、`claudeRotate.mjs` 1、`claudeSlotsLock.mjs` 1;每個 `withDirLocks`、`withSlotsLock`、`acquireSlotsLock` 之使用點皆有,唯 `claudeCredit.mjs` 刻意不用:回傳沒有 `warnings`,留下之鎖於 10 秒後由下一次寫入接手).測試 `test/unit-dirLock.test.mjs`(25 案)、`test/unit-switchClaude.test.mjs`.

### R3 切換之次序、還原與補寫

- **槽位鎖**:全程持有(〈R18〉),先於 Claude Code 之鎖取得,故等候期間不影響使用中之 Claude Code;寫回槽位與寫入目標憑證之前各以 `chkSlots()` 核對仍為自己持有(目標憑證讀自槽位,鎖已被接手者該憑證可能正被換新而作廢).等不到者以 `code: 'SLOTS_BUSY'` 拒絕,各檔未動.
- **步驟①認定、比較、存回**(〈R19〉之前三步,與維持、收錄共用 `identifyLive`、`settleLive`):槽位所存者較新者不寫回,日誌記略過;槽位為較新之登入而切往別處者先備份使用中之憑證並警告;取代另一次登入或分不出孰新者先備份槽位原有之憑證;目標即使用中帳號而未寫回者另以 `warnings` 註明,結果帶 `slotKept: true`.
- **步驟①先於其後一切拒絕**(目標可能過期、使用中帳號之紀錄讀不到):取得鎖之後因此而切換未成者,使用中之登入亦已存回所屬之槽位或備份,拒絕之 `Error` 帶其警告(指名帳號與存放處).理由:查得使用中者屬另一帳號之後才拒絕而未存者,使用者依指引處置即蓋掉該帳號唯一之登入.不在此列者四種,為鎖外先行之目標檢查:目標槽位不存在、憑證無效、登入已過期、讀不到;在認定之前即拒絕,使用中之檔與槽位皆未動,使用中之登入未存回亦未備份.故其訊息一律指名 `claudeLogin <帳號>`,不得只寫重新登入:使用者照字面於 Claude Code 執行 `/login` 即蓋掉使用中之登入.
- **目標槽位**(`readTarget`,鎖外與鎖內各讀一次):以夾名比對,比不到者依 `targetOf`(〈R19〉之〈帳號之名稱〉)對到其帳號之槽位,其後之結果、標記、紀錄與日誌之 `to` 皆為該槽位之名稱,日誌記一行;仍對不到者才為 `target account not found in slots: run claudeLogin <帳號> to add it first`;檔讀不到、毀損,或有憑證而沒有帳號資訊者,拋與使用中者相同之訊息(帶槽位夾名與檔名,〈R17〉).
- **次序**:①認定並寫回使用中帳號至槽位 ②取標記之內容(使用中帳號之紀錄存在而讀不到者於此拒絕,〈R16〉),備份全域設定並產生只替換 `oauthAccount` 之新內容 ③留下未完成切換之標記(〈R16〉,`wrote: false`)後寫入目標憑證,寫妥即把標記改為 `wrote: true` ④寫入全域設定,記下使用中帳號之紀錄,再移除標記 ⑤回讀核對.寫入目標憑證為止失敗者(含標記寫不進去)兩份使用中之檔皆未動.
- **全域設定之根不是一般物件者**(含 `null`、陣列、字串):`readLive` 以 `invalid global config: must be a JSON object` 拒絕,先於任何寫入;讀使用中之檔者皆經 `readLive`,故列表、收錄、輪換、登入亦同,不外洩 `TypeError`.
- **步驟⑤**:紀錄先於回讀更新,故核對失敗不致把先前帳號之槽位誤標過期.讀不到檔者先依 `readJsonFile` 既有之重試,仍讀不到即拋 `code: 'SWITCH_UNVERIFIED'`(`cause` 為原錯誤;兩份檔皆已是目標帳號);讀得到而內容不符者拋 `verify failed: …`.
- **憑證寫妥後失敗**(更新標記失敗、步驟④失敗,同一路徑):以切換前之原文還原使用中憑證(原子寫入;切換前無憑證檔者移除剛寫入者;有檔而無有效登入者寫回其原文),以原錯誤拒絕,日誌寫明已還原.還原亦失敗者拋 `code: 'SWITCH_INCOMPLETE'`(`cause` 為原錯誤),訊息與日誌寫明須再執行一次切換.憑證鎖已被接手者不還原(憑證檔可能已由他方改寫),同為 `SWITCH_INCOMPLETE`.還原不了而標記尚未改為 `wrote: true` 者再試一次改寫;已還原而標記移除不了者改回 `wrote: false`(〈R16〉).
- **補寫**:目標即使用中帳號而全域設定之 `oauthAccount` 不屬該帳號(`isProfileOf`:以 `accountUuid` 比對,任一方沒有者比對 email;同一帳號只是 email 改過者不算不屬)時,備份後補寫,`already` 仍為 `true`,`warnings` 註明;所屬帳號係以全域設定認定者(`isOfConfig`:依其所記之帳號認定,或該帳號沒有槽位〔含夾名為該 email 而屬 `accountUuid` 不同之帳號者〕而 `owner.slot` 為 `null`),兩份使用中之檔本來一致,不補寫,寫回槽位時亦以全域設定之帳號資訊為準,不用槽位內之舊者;`owner.slot` 為 `null` 而該槽位標記過期者照拒(`SLOT_STALE`,只是 email 相同不算目標即使用中帳號);沒有全域設定檔者只警告、不建檔;補寫失敗即拒絕.
- **使用中憑證所屬之槽位**:認定見〈R16〉,本機檔案佐證不了者之查證、比較新舊與備份見〈R19〉.寫回之帳號資訊亦須屬該槽位之帳號,否則沿用槽位原有者.
- **測試**:`test/unit-switchClaude.test.mjs` 之〈a switch that fails half way〉19 案、`test/unit-claudeOwner.test.mjs`;較新者不覆寫、先存回再拒絕於 `test/unit-claudeLivePaths.test.mjs`,另 `test/unit-claudeKeep.test.mjs` 之〈切換〉2 案.夾具之期限一律以固定時刻起算(以當下之時鐘產生者,兩份憑證孰新隨執行快慢而變,且先寫者恆較舊,驗不出覆寫較新者).

### R11 切換步驟日誌

- **範圍**:凡經 `switchClaude` 之切換皆寫——手動 `claudeSwitch.mjs`、`rotateClaude`、`startRotateClaude`(含 `claudeRotate.mjs` 之單次與監看)、程式庫呼叫;寫入點只在 `switchClaude`,格式與位置之唯一擁有者為 `src/claudeSwitchLog.mjs`,命令列與輪換不另寫一份.
- **位置與開關**:預設 `<slotsRoot>/_switch.log`(與 `_watch.log` 同夾);`opt.switchLog` 給非空且不含 NUL 之字串為路徑,給 `false` 關閉,其餘(含未給)一律用預設.`rotateClaude`、`startRotateClaude` 原樣轉傳.
- **寫法**:追加一行一次,沿用 `cliCommon.mjs` 之 `appendLog`(逾 1 MB 改名 `<檔>.1`,只留一份);每行 `YYYY-MM-DD HH:mm:ss`(UTC+8)加 `[pid N]` 加訊息.
- **觸發來源**:`opt.trigger` 為 `manual`(`claudeSwitch.mjs`)、`rotate-once`(`rotateClaude`)、`rotate-watch`(`startRotateClaude`),其餘(含未給)為 `library`;日誌寫作「手動」「輪換(單次)」「輪換(監看)」「程式庫呼叫」.
- **行**:開始(來源、`from -> to`、Claude Code 版本);所給之目標不是夾名而對到某槽位者一行「目標 <所給者> 為槽位 <名稱> 之帳號」;須查證者於取鎖之前一行「查詢使用中之憑證屬於哪個帳號」之結果(帳號,或 `問不到(<原因類別>)`,〈R19〉);取得鎖(其間憑證已變而再問一次者重取一次,各記一行);步驟 1 寫回使用中帳號至槽位、步驟 2 備份全域設定並產生新內容、步驟 3 寫入目標憑證(標記寫不進去者,失敗行之步驟名為「步驟3 留下未完成切換之標記」,憑證寫妥後改寫不了者為「步驟3 更新未完成切換之標記」,成功皆不另記)、步驟 4 寫入全域設定之 `oauthAccount`、步驟 5 回讀核對,各一行成敗(略過者寫原因);更新標記或步驟 4 失敗者其後一行寫還原使用中憑證之結果,步驟 5 讀不到檔者其後一行寫兩份檔皆已為目標帳號;目標即使用中帳號而補寫全域設定者一行「補寫全域設定之oauthAccount」;`warnings` 逐項一行;失敗為「`<步驟>`: 失敗 (錯誤類別 代碼)」(wsemi `getDiagBriefErr`,**不寫 `err.message`**——`JSON.parse` 之錯誤訊息可帶原文;鎖之錯誤另寫鎖名,其訊息只含資料夾名);結束為 `切換結束: 已切換`、`切換結束: 未切換(原因)`(原因:已是該帳號、使用中帳號不符預期、目標槽位不存在、目標憑證無效、目標登入已過期、目標槽位可能過期、前一次切換未完成、未完成切換之標記讀不到、未能查證使用中之憑證屬於哪個帳號)或 `切換結束: 失敗`.
- **不寫者**:引數無效(`email`、`opt` 之 K3 鍵)於任何日誌之前即拒絕,不寫(此時呼叫端程式有誤,且未必能定出日誌位置);`rotateClaude` 未走到 `switchClaude` 之結果(`keep`、`exhausted`、`single` 等,及使用中帳號之槽位讀不到而拒絕者)非切換,不寫;唯監看於 `switch-incomplete` 出現與解除時各寫一行(〈R16〉).維持登入之動作與失敗另以 `維持登入: …` 各寫一行(〈R18〉),沒有動作者不寫.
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
- **紀錄**:`<slotsRoot>/_active.json`,以憑證檔路徑(Windows 不分大小寫)分筆 `{ email, accountUuid, at, id }`,不含權杖;`id` 每次寫入皆換新之隨機識別(wsemi `genID`),供辨認紀錄其後是否更新過(`stampOf`、`isRenewed`;沒有 `id` 之舊紀錄以 `at` 原字串代之);`email` 為當時全域設定所記者,帳號之 email 改過者與其槽位夾名不同,故其槽位一律經 `accountOf`、`isProfileOf` 取得(〈R19〉),不以 `email` 比對夾名;讀寫以 `<slotsRoot>/_active.lock`(資料夾鎖,殘留 10 秒)保護.寫入者:`switchClaude`(成功與已是該帳號兩路之前者;已是該帳號者由偵測更新,補寫全域設定或了結未完成之切換者於其後一律更新時刻)、偵測本身(紀錄不存在、毀損或不符時).
- **有未完成之切換者不判定**(〈R16〉之標記為未完成或不明):此時兩份使用中之檔不屬同一帳號,判定只會標錯槽位或以先前帳號重建紀錄;待其完成或標記作廢後才判定.
- **偵測點**:`listClaude`、`captureClaude`、`rotateWith`(每次輪換,含監看之每次檢查)、`switchClaude`(於鎖內).判定一律於 Claude Code 之憑證鎖與設定鎖內重讀;鎖外只做不寫檔之初判(`readMarker`、`needsDetect`),無不符且無作廢之標記者不取鎖.槽位根不存在時不判定、不建夾.`listClaude`、`captureClaude`、`rotateWith` 之偵測失敗不中斷(記切換日誌,下次再判);`switchClaude` 之偵測失敗(取不到紀錄之鎖,紀錄讀不到或寫不進去)即中止切換(目標可能正是應標記者);只是標記不了先前帳號之槽位者不中止,見下〈標記〉.
- **標記**:使用中帳號與紀錄不符(`isSameId`:`accountUuid` 皆有者比對之,否則比對 email;只是 email 改過者相符) ⇒ 紀錄中之先前帳號槽位 `meta.json` 加 `stale: true`、`staleAt`;紀錄之後才以 `claudeLogin` 寫入之槽位(`source: 'login'` 且 `savedAt` 晚於紀錄)不標記;維持登入(〈R18〉)於紀錄之後由槽位自己換新者(`source: 'renew'` 且 `savedAt` 晚於紀錄)亦不標記,存回者與核對為相同者(皆記 `source: 'keep'`,見下〈已核對為最新〉)於紀錄當下或之後所記(`isVerified`)且 access token 距到期逾 10 分鐘(`KEPT_MARGIN_MS`)者不標記:其後 Claude Code 應尚未換新,切離時之最新憑證即在槽位(以[Claude Code 不早於到期前 10 分鐘換新]為前提,未實測;不成立時該槽位之權杖可能已作廢而未標記,換回後由 Claude Code 要求重新登入);`switchClaude` 完成前一次未完成之切換時(`finishActive`),以及下一點之情形(`keepSavedOut`),另不標記紀錄當下或之後由本套件寫回者(`source: 'switch-out'`:該不一致多為前一次切換未完成,其步驟 1 已保住先前帳號之最新憑證);標記失敗即拋錯且不更新紀錄.`switchClaude` 之偵測(`force`)例外:其後紀錄即更新為切換之目標而不會再判,故先前帳號之槽位標記失敗者一律不中止切換(`markUnread`):讀不到或不完整(有憑證檔而 `.claude.json` 不見、毀損或沒有可用之 email,〈R17〉)而無從判定者一律標記(`meta.json` 亦讀不到者重建之),寫不進去者警告指名該帳號與處置(`claudeLogin`)並列於 `unmarked`,切換之目標正是該帳號者比照已標記者以 `SLOT_STALE` 拒絕.沒有槽位夾或夾內容全空(〈R17〉之 `isBlank`)者才略過;不完整者不得當成沒有槽位而略過後又更新紀錄.
- **已核對為最新**:維持登入見使用中憑證與槽位相同、兩份使用中之檔皆已靜止,而槽位尚未於紀錄之後記為 `keep` 者(其他來源,或 `savedAt` 早於紀錄),於槽位鎖內把 `meta.json` 之 `source` 記為 `keep`、`savedAt` 記為現在(不重寫憑證,不印不記日誌,記不下者下次再記).理由:切換裝入之憑證與目標槽位本就相同,以[內容不同才存回]為準者永遠不記,其後於 Claude Code 內改登另一帳號即被標記過期而拒絕切回,而槽位實為最新.每換一次帳號只多寫一次;紀錄之前所記之 `keep` 不算數(其後該帳號可能已於他處換新).
- **被切離者以作廢之標記為準**(`detectSwitch` 之 `left`):〈R16〉之標記作廢、其 `wrote` 為 `true` 且紀錄自留下標記起未更新過(`isRenewed` 為否,與〈R16〉之判定同一函數,不比時刻)者,其後使用中者是標記之 `to` 而紀錄尚未記到.使用中帳號不是 `to`(以第三個帳號重新登入)⇒ 標記 `to` 之槽位過期(其後以 `claudeLogin` 寫入者除外);紀錄中之先前帳號係切換時剛寫回,不標記.`wrote` 為 `false` 者目標憑證從未寫入,照一般之外部切換判定.
- **查得使用中之登入屬於另一帳號者**(`markLeft`,〈R19〉之「另一帳號」):全域設定仍記甲而權杖屬於乙,甲實已於本套件以外被切離,只看全域設定之偵測看不出.維持登入、切換、自動輪換(經切換)、收錄四條路徑於使用中之登入存回或備份之後,一律標記甲之槽位,不標記之條件與上述共用同一函數(`judgeLeft`).
  - 全域設定未變,故**不更新紀錄**:更新者,下次偵測即判為又切換一次而誤標乙.此狀態持續期間每次執行皆會再判:已標記者不重寫;第一次即判為[近期由維持登入確認]者,於 `meta.json` 記下 `keptFor`(該筆紀錄之識別),其後不因 access token 之剩餘時間減少而改標;任何重寫槽位者一併清除之.
  - 紀錄不是甲者(從未記到甲曾使用中)不判定,同外部切換偵測.甲係由本套件未完成之切換切離者(`isCutHere`:標記為 `pending` 而 `wrote` 為 `true`)不標記:其最新憑證已於該次步驟 1 存回.
  - 標記失敗者:切換不中止而只警告(`force`,同其偵測),其餘只警告,下次再判(`noteLeft`).目標即實際所屬之帳號者由 `finishActive` 之偵測處理.
  - 甲仍為全域設定所記者期間,維持登入視它為使用中而不試換其槽位;切換一次(切往乙者只更正全域設定)之後才照常試換.
- **清除**:任何重寫槽位者(`writeSlot`:`login`、`capture`、`switch-out`、`keep`)重寫 `meta.json`,標記隨之消失;維持登入換新成功者(`renew`)只重寫 `meta.json`,同樣清除.標記之槽位於 access token 到期後由維持登入試換一次,已失效者改為須重新登入(〈R18〉).
- **使用**:`switchClaude` 拒絕切到標記之槽位(目前使用中帳號即目標者除外;**不設強制旗標**;訊息、`STALE_REMEDY`、偵測與維持之警告皆只指向 `claudeLogin`:全域設定記該帳號而權杖屬於他人者,收錄必拒絕,指向收錄即無解);`rotateClaude` 之候選 `state: 'stale'`(不查額度);`listClaude` 之列 `stale: true`(只於標記時帶此鍵)、`switchable: false`,`claudeList.mjs` 標 `[可能過期]` 並印 `STALE_REMEDY`.`switchClaude` 寫入之目標憑證以鎖內重讀者為準(鎖外讀取後 `claudeLogin` 可能已改寫,重讀後無效即拒).`rotateClaude` 略過之槽位於切換日誌寫一行(`輪換略過可能過期之槽位: …; 改選 …`);判斷之後、切換之前才被標記者(`switchClaude` 拋 `code: 'SLOT_STALE'`)更新快照後重新挑選,不以錯誤結束.
- **取用之欄位**(不讀、不印任何權杖值):憑證檔 `claudeAiOauth.accountUuid`(經 `getCredInfo`,該函式另只判 `accessToken`、`refreshToken` 是否為非空字串);全域設定 `oauthAccount.emailAddress`、`oauthAccount.accountUuid`;槽位 `meta.json` 之 `source`、`savedAt`、`stale`、`keptFor`;紀錄之 `email`、`accountUuid`、`at`、`id`.
- **標記與鎖推演**(skill role-coder-for-validate Step 6):紀錄寫入原子(暫存加改名);毀損即重建並警告(其前之外部切換偵測不到);`_active.lock` 只包讀-判-寫之毫秒級臨界區;中止於標記之後、紀錄更新之前,下次重判重標(冪等).
- **已知限制**:兩次本套件操作之間 A→B→A 偵測不到;紀錄建立前之切換偵測不到;系統時鐘回調期間,以時刻比較之「紀錄當下或之後寫回者不標記」會判錯,先前帳號之槽位可能多標一次過期(保守方向,重新登入或收錄即清除).
- **盤點**:`git grep --untracked -n -E "detectSwitch\(|detectExternal\(|recordSwitch\(|markLeft\(|noteLeft\(|isStale\(" -- src`(偵測站點:`claudeAccounts.mjs` 之 `detectLive`〔`detectExternal` 與 `switchClaude` 共用〕與 `finishActive`;`detectExternal` 之呼叫者為 `captureClaude`、`listClaude`、`claudeRotate.mjs` 之 `rotateWith`、`claudeKeep.mjs` 之 `keepWith`;`markLeft` 之呼叫 2:`switchClaude`、`noteLeft`,後者之呼叫 2:`captureLive`、`keepLogin`;`git grep --untracked -n "isVerified(" -- src` 為 2 處:〔不標記〕之判定與〔已核對為最新〕之判定;`isStale` 之使用者:`listClaude`、`slotStateOf`、`switchClaude`、`needsLeft`、`rotate` 候選迴圈、`claudeKeep.mjs` 6 處,另 `startRotateClaude` 首次檢查以 `.some(isStale)` 使用).

### R16 使用中憑證之認定與未完成切換之標記

- **理由**:切換須改兩份檔.停在兩者之間(行程被強制結束、還原亦失敗)而憑證不帶 `accountUuid` 者,Claude Code 其後換發之權杖既不屬全域設定所記之帳號,原文亦與任何槽位不同;只看全域設定之 email 會把目標帳號之新權杖寫進先前帳號之槽位,先前帳號最新之 refresh token 即遺失.
- **標記**:`<slotsRoot>/_switching-<雜湊>.json`,內容恰為 `{ from, to, at, record, wrote }`(`from` 為留下當時全域設定之 email,無者為空字串;`to` 為目標之槽位夾名;`record` 為留下當時使用中帳號紀錄之識別〔`stampOf`〕,沒有紀錄或其內容毀損者為空字串;`wrote` 為布林,目標憑證是否確已寫入;`at` 只供人查看,不作判定),不含權杖,原子寫入.雜湊取自憑證檔路徑(`recordKey`,Windows 不分大小寫)之 SHA-256 前 12 碼:槽位根可由多個設定資料夾共用,各記各的.底線開頭,列出槽位時略過.
  - **留下**(`wrote: false`):寫入目標憑證之前;寫不進去即不切換(`can not write the switch marker, nothing was switched`,保留系統錯誤碼).
  - **留下之前讀不到紀錄者拒絕**:其內容(`markerTexts`)於寫回槽位(步驟①,〈R3〉)之後、寫入任何使用中之檔之前取,紀錄存在而讀不到者以 `can not read _active.json (code …)` 拒絕(與沒有未完成之切換而偵測時讀不到者同一訊息),使用中之檔與標記皆未動.理由:記為空字串而該次又停在兩份檔之間者,其後紀錄讀得到即被誤判為已了結,目標帳號換發之權杖會存進先前帳號之槽位.步驟①已把使用中憑證寫回槽位,重試時權杖相同而不再警告,故此次之警告附於該 `Error`(見下〈失敗時不丟警告〉).目標即使用中帳號者不留標記,不因此拒絕.
  - **更新**(`wrote: true`,其餘不變):憑證寫妥之後、寫入全域設定之前;寫不進去即還原使用中憑證並拒絕(〈R3〉).分兩階段之理由:停在寫入憑證之前者兩份檔未動,使用中者仍為先前帳號,不分則其後換發之權杖會被認成目標帳號.
  - **移除**:兩份檔皆寫妥並記下使用中帳號之紀錄後;憑證寫入失敗,或寫入全域設定失敗而已還原者.動工前即有未完成之切換而本次未動使用中之檔或已還原者,改回原有之標記而不移除(該狀態仍在).只動內容仍為自己所寫者.兩份檔皆已寫妥而移除失敗者只警告,下次再移除(`markerLeft`).
  - **已還原而移除不了**:標記停在 `wrote: true` 會使其後換發之權杖被認成目標帳號,故改回 `wrote: false`(留下當時之原文);此標記仍為 `pending`、不會自行移除,日誌如實寫自動輪換暫停至下一次手動切換(`markerPending`),不寫「下次再移除」.改寫亦失敗者維持原狀,日誌相同.
- **狀態**(`readMarker`):`none` 無標記;`pending` 未完成(全域設定之帳號仍為 `from`);`void` 作廢(已不是 `from`:兩份檔已寫妥只差移除,或他方已重新登入、補寫;或該次切換已了結,見下);`bad` 內容毀損(含缺 `record`、`wrote`)或讀不到,不當成沒有.作廢者於 Claude Code 之鎖內先判定外部切換再移除(`detectLive`;判定失敗或使用中帳號不可辨者留待下次).
  - **已了結而標記刪不掉**:使用中帳號之紀錄(〈R14〉)已不是標記之 `record` 所指之那一筆(`isRenewed`)者,全域設定之帳號雖仍為 `from`(其後以先前帳號重新登入)亦為 `void`.未完成期間不更新紀錄,故紀錄換過即表示該次已了結.不比時刻(時鐘回調者會把已了結與未完成顛倒,同一毫秒寫兩次者時刻相同);不看「紀錄已為 `to`」,因重新登入經偵測後紀錄即改為先前帳號.判定時沒有紀錄或讀不到者無從得知,仍為 `pending`.`record` 須於鎖內、偵測外部切換之後取(偵測可能更新紀錄).
- **認定** `findOwner`(單一擁有者 `src/claudeOwner.mjs`;切換寫回槽位與收錄一律用之,列表與 `readActive`〔`getActiveClaude`、輪換共用〕於有未完成之切換時用之),依序:①憑證之 `accountUuid` ②refresh token 與某槽位所存者相同(不看檔內其他內容:使用中之檔多一個頂層鍵者照認;給予讀不到之槽位時,其憑證檔可讀者照比;數個槽位相同者依序取標記之 `to`、全域設定所記者) ③`pending` 且 `wrote` 為 `true` 者為標記之 `to` ④全域設定所記之帳號(`accountOf`,〈R19〉;`wrote` 為 `false` 者由此).`accountUuid` 皆已知而不同者不採;`bad` 者只採①②.認不出即拒絕,不寫任何檔.
- **收錄之認定與切換、維持相同**(`identifyLive`,〈R19〉):以權杖與全部槽位比對,含讀不到而憑證檔可讀者;他人之槽位毀損不影響收錄,自己之槽位毀損者以收錄重建(其憑證檔可讀而較新者除外).憑證與全域設定之 `accountUuid` 相牴觸而沒有未完成之切換者拒絕(登入進行中).`pending` 者讀不到或格式不合之槽位另於 `warnings` 註明(`slot <槽位名> skipped: <檔名> can not be read`).
- **收錄覆寫之前先備份**(`keepReplaced`):所存槽位原有之 `.credentials.json` 與使用中者不同時,以原文備份為 `replaced-credentials.json.<時間>.bak`(沿用 `backupCred`;**不與猜測警告所指之 `slot-credentials.json` 共用檔名**:正常收錄同一帳號之換發權杖亦備份,共用份數者連續收錄數次即擠掉尚待還原之那一份),不論其內容是否合法;備份寫不進去即拒絕而不重寫槽位;重試後仍讀不到者照常重寫,並於 `warnings` 註明未留備份(毀損之槽位須能以收錄重建).
- **猜測** `isGuess`(`pending` 而由③或④認定,且未經〈R19〉查得其帳號者):離線無從分辨三種可能——切換完成到一半、寫入憑證之前即中斷、其間重新登入——故寫回槽位之前把使用中憑證與所認定帳號之槽位原有之憑證各備份一份至 `<slotsRoot>/_backup/`(`credentials.json.<時間>.bak`、`slot-credentials.json.<時間>.bak`,各留 5 份,見下〈備份之份數〉),`warnings` 加一則固定訊息,列出三種可能與其後之處置;備份寫不進去即不寫回.處置依來源分兩則:切換所發者(`GUESSED`)標記已隨切換完成而移除,可直接以檔案還原或重新登入(其間曾重新登入者,所認定帳號之備份可能是已失效之舊權杖,不放回而以 `claudeLogin` 重新登入該帳號);收錄所發者(`GUESSED_CAPTURE`)標記仍在,**須先切換一次使其了結**,再重新登入兩個帳號(未切換即重新登入再收錄者,仍依標記認定而再次存錯).
- **備份之份數**(`backupText`、`backupCred`;`_backup` 之 `claude.json`、`credentials.json`、`slot-credentials.json`、`replaced-credentials.json`、`unconfirmed-credentials.json`、`kept-credentials.json`、`kept-live-credentials.json` 各自計數;〈R18〉之兩種亦同):各留 5 份,為剛寫入者與其餘依檔名時間最近之 4 份;剛寫入者不列入排序刪除(時鐘回調後其時間可能早於全部既有者,一併排序即當場被刪,而警告仍稱已保留).憑證類之取代由 `backupCred` 依所給之原文自行判定(`isReplaced`),**不分檔名,呼叫端不得另傳判準**:既有備份與新份相同,或為同一次登入(登入期限完全相同)之較早或相同憑證者,以現在之時間重寫一份並刪去舊者;既有者較新、登入期限差任何一點、任一份沒有登入期限或讀不到者皆留.理由:反覆重試不擠掉其他內容之備份,而警告所指者恆為最近一份(留用舊檔者,使用者依常理取最近一份即取到別的帳號之權杖,且該份若為最舊,下一次備份即被刪);使用中者每隔數小時即換新,換新後舊份之權杖已作廢,逐份保留即以同一登入占滿份數,擠掉別的帳號唯一之一份,而切換與自動輪換遭拒前亦備份,任一檔名皆可能如此反覆.由排程反覆所做之備份另用檔名(`kept-live-credentials.json`),不與切換所留者共用份數.時鐘回調期間仍以檔名時間排序,最近一份不一定是剛寫入者.
- **失敗時不丟警告**:`switchClaude` 取得鎖之後才失敗者,已累積之 `warnings` 附於該 `Error`(沒有警告者不加此鍵),`runSwitchCli` 於失敗訊息之後逐則印出:猜測而把使用中憑證寫進槽位之後才失敗者,重試時改由原文相同認出而不再警告,只記日誌者使用者無從得知.
- **命令列之帳號數限制不適用於未完成者**(`isExempt`):可用帳號不足 2 個而有未完成之切換(`isUnfinished`,含標記讀不到者)時,`runSwitchCli` 照常呼叫 `switchClaude`(另兩種情形亦同,見〈R18〉:有未完成換新之紀錄者,切換時先予復原而目標可能隨即可用;使用中之登入已被清空而指定者〔`targetOf`〕即其可用之槽位),使警告與輪換所寫之「手動切換一次」在命令列做得到;標記讀不到者因此印出其處置而不是帳號不足之說明.未給 email 者仍印用法;沒有未完成之切換者照舊以離開碼 4 結束.
- **自動輪換不猜測**:`pending`、`bad` 者 `rotateClaude`(含監看)回傳 `action: 'switch-incomplete'`,不查額度、不切換;判斷之後才出現者由 `switchClaude` 於鎖內以 `code: 'SWITCH_PENDING'`(給了 `expectFrom` 者)擋下,結果相同.監看只於狀態改變時於切換日誌記一行(`輪換暫停: …`、`輪換恢復: 已無未完成之切換`),檢查失敗(`error`、`busy`)不算改變;命令列監看同一文字不重複印.
- **`bad` 之手動處置**:`switchClaude`、`captureClaude` 拋 `code: 'SWITCH_MARKER_UNREADABLE'`,訊息指出檔名(不含路徑).拒絕之前(`keepBeforeRefuse`)先把使用中憑證與全域設定所記帳號之槽位憑證備份至 `_backup`(檔名同上;任一讀不到者只備份其餘,訊息如實說明;寫不進去者訊息帶錯誤碼並要求先排除,仍以同一 `code` 拒絕):其後之處置會蓋掉兩者之一.處置之次序固定為:①於 Claude Code 以要使用之帳號重新登入;②前次切換之目標帳號若不是重新登入者,其最新權杖只在備份內,槽位為舊,以 `claudeLogin` 重新登入該帳號,或確認備份屬該帳號後蓋回其槽位;③最後才刪除該檔並切換.②不可移到③之後:重試之切換若正是切往該帳號,裝入使用中者即為舊權杖,其後切離時步驟①又以它蓋回剛處置好之槽位,且無警告.
- **標記與鎖推演**(skill role-coder-for-validate Step 6):
  - (a)中止一致性:中止於留下標記之後、寫入憑證之前者,兩份檔未動而標記為 `pending`,憑證原文與先前帳號之槽位相同(步驟①剛寫回),由②認出,其後先前帳號換發者由①④認出;中止於兩份檔之間者由①②③認出;中止於憑證寫妥而標記尚未更新之極短期間者,尚未換發時由②認出,已換發者由④誤認為先前帳號(有備份與警告);中止於寫妥之後、移除之前者為 `void`,下次移除.
  - (b)先查後寫:標記之寫入與移除皆於 Claude Code 之四個鎖內.
  - (c)無法解析即不明:見 `bad`.
  - (e)無標記而已不一致(舊版留下者):照④,與無標記時同.
  - (f)核對持有者:留下標記前後與更新標記前各呼叫一次 `chkHeld`;移除前比對內容仍為自己所寫(失去鎖後他方可能已寫入其標記).
  - (d)(g)(h)(i)(j)不適用:標記不作互斥之用,互斥由〈R2〉之鎖負責.
- **已知限制**:①猜測可能不對(恰於未完成期間重新登入,或中止於憑證寫妥而標記尚未更新之極短期間),由備份與警告救回;②他方切換進行中之毫秒級期間,列表與輪換於鎖外可能讀到 `pending`,輪換該次不動作,下次即恢復;③`captureClaude` 寫槽位不持 Claude Code 之鎖;④標記遺失(遭他方刪除)而憑證不帶 `accountUuid` 者無從得知切換未完成,照全域設定認定,收錄亦同(登入期限與該槽位不符者另經〈R19〉查證,查得他帳號即不致存錯);⑤目標帳號之權杖使用過後,使用者於未完成期間以先前帳號重新登入,全域設定之帳號仍為 `from`,標記不作廢:憑證帶 `accountUuid` 者認得出是先前帳號,但目標帳號之槽位不標記過期;⑥已還原而標記既移除不了亦改寫不了(檔持續被他方占用)者停在 `wrote: true`,其後換發之權杖會被認成目標帳號,由備份與警告救回;⑦`_backup` 各名只留 5 份且不分帳號:標記未了結期間每次換發即收錄者,每次皆為猜測(各有警告與備份),逾 5 次即擠掉較早者;時鐘回調期間連續備份者,只保證最後一次寫入者留下;沒有登入期限之憑證無從認定是否同一次登入,每次換新各占一份.
- **盤點**:`git grep --untracked -n -E "findOwner\(|writeMarker\(|removeMarker\(|keepGuessed\(|keepBeforeRefuse\(" -- src`(`findOwner` 之呼叫 3:`identifyLive`〔四條路徑共用,〈R19〉〕、`listClaude`、`readActive`;`writeMarker` 2:留下與更新;`removeMarker` 6:`detectLive`、`finishActive`、`switchClaude` 4;`keepGuessed` 1:`settleLive`;`keepBeforeRefuse` 2:`captureLive`、`switchClaude`);`git grep --untracked -n -E "keepReplaced\(|isRenewed\(|stampOf\(" -- src`(`keepReplaced` 1:`settleLive`〔〈R19〉〕;`isRenewed` 2:`detectSwitch`、`readMarker`;`stampOf` 4:`isRenewed`、`markerTexts`、`judgeLeft`、`markLeft`);`git grep --untracked -n -E "backupText\(|backupCred\(|readRecord\(|isExempt\(" -- src`(`backupText` 之呼叫 2:`backupCred`、`prepareConfig`;`backupCred` 8:`keepGuessed` 2、`keepReplaced` 1、`keepBeforeRefuse` 2、`settleLive` 1 與 `unknownLiveErr` 1〔〈R19〉〕、`claudeKeep.mjs` 1〔〈R18〉〕;`readRecord` 3:`readMarker`〔讀不到者視同沒有〕、`markerTexts`〔讀不到者拒絕〕、`markLeft`〔〈R14〉〕;`isExempt` 1:`runSwitchCli`);`git grep --untracked -n "_switching-" -- src`(檔名只在 `claudeOwner.mjs`).測試 `test/unit-claudeOwner.test.mjs`(60 案)、`test/unit-slotFiles.test.mjs`、`test/unit-cliClaude.test.mjs`.

### R17 槽位內之檔毀損

- **判定**:`readSlot`(`src/claudeStore.mjs`)讀槽位之 `.credentials.json`、`.claude.json`、`meta.json`,任一讀不到、不是合法 JSON 或內容不是物件(`null`、陣列、字串)者,以固定訊息拋錯(`can not read …`、`can not parse …`、`invalid …: must be a JSON object`,只帶槽位夾名與檔名,格式為 `slot <槽位夾名>: …`)並帶 `file`;不外洩原始之 `TypeError`,不回顯內容.
- **只有要用到之槽位才擋**:一個槽位之檔毀損不得使無關之動作停擺,故讀全部槽位者一律用 `scanSlots`(`src/claudeSlots.mjs`,不中斷),其餘讀不到者只警告(`skippedNotes`,`slot <槽位夾名> skipped: <檔名> can not be read`).
- **帳號資訊是否可用只有一個判定**(`hasProfile`):`oauthAccount` 為物件且其 `emailAddress` 為 email.槽位、全域設定、登入所得、換新之紀錄皆用之.理由:`oauthAccount` 為 `{}` 或 `emailAddress` 缺、非字串、空字串者若當成完整槽位,切換到它會成功而把全域設定之帳號清空.
- **內容不完整之槽位不得無聲略過**(`readPartial`,經 `loadSlot`):夾名為 email 而沒有憑證檔者列為須重新登入;有憑證檔而 `.claude.json` 不見或沒有可用之帳號資訊者視同讀不到(檔名 `.claude.json`),不得當成沒有該槽位(否則列表看不到、維持登入不處理、切換回「找不到帳號」),亦不得當成完整槽位;四條路徑、列表、登入、輪換候選皆同,切換於取得鎖之前即拒絕.
- **槽位夾為空或只剩 `meta.json` 者視為沒有槽位**(`isBlank`),不論是否全域設定所記之帳號:認定與存回使用中之登入、標記可能過期、切換之目標皆同.維持登入不寫入該夾(備份使用中之憑證,`no-slot`);切換與收錄依〈R19〉可為全域設定所記之帳號建立.列表、維持登入之其餘帳號與輪換候選仍列為須重新登入(不得無聲略過).
- **逐一處置**(站點全集):

| 站點 | 讀法 | 毀損時 |
|---|---|---|
| `listClaude` | `scanSlots`(不中斷) | 該列 `unreadable: <檔名>`、`email` 為槽位名、不可切換、額度為 `error` 之 `unreadable-slot`;`claudeList.mjs` 標 `[讀不到 <檔名>]` 並附處置,其餘列照常 |
| `captureClaude`(認定所屬) | `scanSlots` | 他人之槽位:其憑證檔可讀者照比,其餘不影響、不警告(有未完成之切換者另警告,〈R16〉);自己之槽位以收錄重建,唯其憑證檔可讀而較新者先備份使用中之憑證再拒絕,處置為 `claudeLogin`;認不出屬於誰者先備份再拒絕(〈R19〉) |
| `keepClaude`、`rotateClaude`(每次檢查) | `scanSlots`、`scanSlot` | 該帳號為 `unreadable` 而略過,其餘照常;輪換列入候選並略過(`state: 'unreadable'`),唯使用中帳號之槽位讀不到者拒絕(〈R6〉) |
| `switchClaude` 之目標 | `scanSlot` | 以固定訊息拒絕(沒有可用之帳號資訊者亦同;夾內容全空者同沒有槽位),不動使用中之檔 |
| `switchClaude` 之使用中帳號(步驟 1 寫回) | `scanSlots` 經 `identifyLive` | 所屬之槽位讀不到者(含權杖與其憑證檔相同而認出者)先備份使用中之憑證再拒絕,處置為 `claudeLogin <該帳號>`(`unreadableErr`);認不出所屬,或只憑全域設定之 email 認定而須查證者查不到,又有槽位之憑證檔讀不到者,同樣先備份再拒絕並列出槽位名(該槽位可能正是所屬者;`unknownLiveErr`);與此無關之槽位只警告 |
| `keepClaude` 存回使用中之登入(`keepLogin`) | `scanSlots` | 備份使用中之憑證;屬全域設定所記之帳號者該列為 `unreadable`,屬另一帳號者為 `failed` 並警告,處置皆為以 `claudeLogin` 重新登入該帳號(〈R19〉) |
| `getActiveClaude`、輪換之使用中帳號(`readActive`) | `scanSlots` | 名稱照由帳號資訊推得(所屬槽位讀不到者亦為其夾名);有未完成之切換時,認定略過讀不到者 |
| `captureClaude`(覆寫前備份) | 所存槽位之 `.credentials.json` 原文(`fsReadText`,不解析) | 內容毀損者照樣備份;讀不到者警告而仍重寫(〈R16〉) |
| `detectSwitch`、`markLeft`(外部切換偵測) | `scanSlots` | 須標記之槽位讀不到者為偵測失敗(其餘不影響),`listClaude`、`captureClaude`、輪換、維持登入記切換日誌而不中斷;`switchClaude` 一律標記而不中止(〈R14〉之 `force`) |
| `startRotateClaude` 首次檢查 | `scanSlots` | 視為沒有標記 |
| `setClaudeCredit`、`addClaudeCreditUsage`、`removeClaudeCredit`(`accountName`) | `scanSlots` | 照認其夾名,不拒絕亦不警告(不用其內容) |
| `loginClaude`(暫存資料夾) | `readJsonFile` | 視同沒有憑證或帳號資訊,以既有之固定訊息拒絕並帶 `staging` |

- **修復**:一律以 `claudeLogin` 重新登入該帳號(不分是否使用中;各訊息不得互相指向另一個同樣會拒絕之指令).該帳號使用中而其權杖認得出者,收錄亦可重建;換新中途被結束而留下者,執行一次維持登入即復原(〈R18〉之〈未完成換新之紀錄〉),列表對這類槽位印此處置;兩者皆不解析既有內容即重寫三檔,收錄另先備份原有之憑證.
- **憑證檔為合法之物件而沒有完整權杖者不是毀損**:為登入已不可用(換新被拒而遭 Claude Code 清空),`listClaude` 之列帶 `relogin: true`(登入期限已過者亦同),`claudeList.mjs` 標 `[須重新登入]` 並附處置(同時標記可能過期者只印此一行).
- **盤點**:`git grep --untracked -n -E "scanSlots\(|scanSlot\(|loadSlot\(|readSlot\(|readPartial\(|skippedNotes\(" -- src`(`readSlot`、`readPartial` 只由 `loadSlot` 呼叫;`loadSlot` 只由 `scanSlot` 呼叫,其餘皆經 `scanSlots`、`scanSlot`);`git grep --untracked -n -E "hasProfile\(|isBlank\(" -- src`(`hasProfile` 之使用 13:`claudeStore.mjs` 5〔`readSlot`、`readPartial`、`isBlank`、`isOwnCred`、`writeSlot`〕、`claudeSlots.mjs` 3〔`scanSlot`、`mailOf`、`isProfileOf`〕、`findOwner`、`loginClaude`、`identityOf`、`isRenewing`、換新後是否屬他帳號之判定各 1;`isBlank` 10:`claudeSlots.mjs` 4〔`accountOf`、`slotOfMail`、`targetOf` 2〕、`readTarget` 2、`detectSwitch`、`markLeft`、`seeActive`、`identifyLive`);`git grep --untracked -n "unreadableErr(" -- src`(使用中帳號之槽位讀不到時之訊息,一處產生,使用者為 `captureLive`、`switchClaude`、`claudeRotate.mjs` 各 1;輪換於查額度之前即拒絕,不備份,常駐者由其順帶之維持登入備份).測試 `test/unit-slotFiles.test.mjs`(21 案)、`test/unit-loginClaude.test.mjs`.

### R18 維持各帳號之登入

access token 約 8 小時到期.沒在使用之帳號無人換新,其後查不到額度;使用中者由 Claude Code 換新,只寫在它自己之設定資料夾,槽位內者漸舊.`keepClaude` 執行一次即返回,逐帳號處置;一個帳號失敗不影響其他;執行期間之錯誤以結果表達,只有參數無效者 reject.不延長登入期限(約 30 天,到期須重新登入),不代為收錄尚無槽位者.

- **使用中帳號**:兩份使用中之檔皆已靜止者,依〈R19〉之前三步處置(`judgeLive` 先認定屬於誰,才比較與其槽位孰新;`keepLogin` 存回或備份):使用中者較新者存回其槽位(`source: 'keep'`),槽位較新或分不出孰新者不寫(使用中者仍在,切離時才須保住;任一份沒有登入期限而槽位較晚到期者另備份使用中者並警告,〈R19〉);尚無槽位或槽位讀不到者不建立、不重建,備份使用中之憑證.**不得以槽位之期限較晚為由略過認定**:全域設定所記帳號之槽位較晚到期,與使用中之登入是否屬該帳號無關.內容相同者見〈R14〉之〈已核對為最新〉.
- **靜止**(`settlingFile`):憑證檔滿 60 秒(`SETTLE_MS`)未再變動,且讀取前後之修改時間相同;全域設定亦滿 60 秒未再變動,**或**其帳號與使用中帳號之紀錄相同(`isSameId`)而該紀錄之 `at` 已滿 60 秒.理由:登入或切換須改兩份檔,改到一半時憑證與全域設定分屬兩個帳號;而全域設定由 Claude Code 隨時改寫與帳號無關之內容,只看其修改時間者,同時開多個時永遠不靜止.後半[紀錄已滿 60 秒]不可省:剛登入他帳號者,外部切換偵測會先把紀錄改成新帳號,而憑證可能尚未寫入.**尚未靜止者一律先回 `settling`**(不問、不寫、不備份):沒有槽位、槽位根目錄尚不存在、槽位讀不到、與槽位相同等皆於靜止後才回報;使用者可能正在登入,此時指引收錄會收到分屬兩個帳號之兩份檔.登入已不可用(`relogin`)者不受此限,先回報.
- **權杖屬於哪個帳號之查證**:見〈R19〉.查得即全域設定所記者存回其槽位;屬另一帳號者**存回實際所屬帳號之槽位**(`keepLogin`),不算失敗,見〈R19〉;查不到者為 `unconfirmed`,只寫下次再試,離開碼不算失敗,不記日誌.
- **任何指引不得使使用中之登入未經保存即被覆寫**:警告、錯誤訊息、說明文字皆不得叫使用者逕於 Claude Code 重新登入(`/login` 會蓋掉使用中之登入,而它可能是該帳號唯一有效之一份),亦不得稱「不必切換」.要改用其他帳號者一律指向 `claudeSwitch`(先存回或備份),要補收沒有槽位者指向 `claudeLogin`(不動使用中之登入).可叫使用者執行 `/login` 者只有三種:使用中之登入已被清空或已過期;本套件已先備份使用中之憑證(〈R16〉之 `bad` 與〈猜測〉);認不出所屬帳號者,且須先備份使用中之憑證,同一則訊息寫明備份之檔名與先以 `claudeLogin` 為該帳號另存一份(`unknownLiveErr`,四條路徑共用).
- **使用中之登入已被清空**(憑證檔在而沒有完整權杖,即換新被拒):該帳號之結果為 `relogin`.其槽位不再與使用中者相關,照沒在使用者處理(到期者換新,成功與失敗照記日誌);`reason` 與 `slot`(`{ state, reason, switchable }`)依其現況分五種(`goneOf`):可切換過去(`usable`)、可能過期而於到期後自動試換(`stale`)、讀不到(`unreadable`,附檔名)、本次換新未成(`failed`,附原因;仍可切換過去或仍標記可能過期者一併寫明)、亦須重新登入(`relogin`).除 `failed` 外之四種由 `slotStateOf` 一處判定,`listClaude` 與可否切換之判準(`canSwitchTo`)共用.`listClaude` 於該列帶 `signedOut: true` 與 `slotState`,`active` 為 `false`,`switchable` 依槽位本身;兩個指令之文字由 `signedOutText` 一處產生.
- **憑證不帶 `accountUuid` 者另以登入期限認帳號**:換新不改變登入期限(`refreshTokenExpiresAt`),故與他槽位相差 60 秒以內(`SAME_LOGIN_MS`)者,全域設定之 email 即不足採,先查證(〈R19〉),不逕判為他帳號:兩個帳號先後於一分鐘內登入者亦如此.與他槽位之 refresh token 相同者不必查即知屬該帳號(〈R16〉之 `findOwner`).
- **沒在使用之帳號**:access token 已到期(`isExpired`,與 `listClaude` 之 `expired` 同一判準:剩 60 秒以下)而登入未過期者,含標記「可能過期」者,以槽位為 `CLAUDE_CONFIG_DIR` 執行 `claude mcp list`.尚未到期者 Claude Code 不換新,故不試.
- **同一份登入只可由一處換新**:換新後舊 refresh token 立即作廢.下列皆不換新(`in-use`):使用中憑證屬該槽位之帳號(識別、refresh token 或登入期限);兩份使用中之檔屬不同帳號時所牽涉之兩個帳號;沒有憑證檔而全域設定仍記之帳號;共用同一槽位根之其他設定資料夾正在使用者(依 `_active.json` 逐筆讀其現行憑證,已登出或不存在者不算,讀不到者以紀錄為準).兩槽位存有同一份者皆不換新(`failed`),以 `credOf` 比對,含 `.claude.json` 或 `meta.json` 讀不到而憑證檔可讀之槽位.有憑證而全然無從辨認屬於誰者整次不動作.
- **成敗只看換新後之憑證內容**,不看離開碼(`settleRenew`,站點全集):

| 換新後之憑證檔 | 結果 | 處置 |
|---|---|---|
| 有效、已變、同帳號、未到期 | `renewed`(其後之清理失敗只列警告,不改變此判定) | 憑證檔由 Claude Code 寫妥,不重寫;`meta.json` 之 `source` 改為 `renew`,標記清除.紀錄寫不進去者警告,下次補記 |
| 有效、已變而已到期或沒有期限 | `failed` | 保留新檔(舊者已作廢) |
| 未變而尚未到期 | `valid` | 無 |
| 未變而已到期 | `failed`(附離開碼、逾時或起不來之原因) | 原憑證不變,下次再試 |
| 合法物件而無完整權杖(換新被拒,Claude Code 自行清空) | `relogin` | 換新前之原文備份,維持清空,其後不再嘗試 |
| 不見、不是合法 JSON 或不是物件 | `failed` | 現檔備份(若有)後還原換新前之原文 |
| 屬他帳號(`accountUuid` 不同;任一方不明者看換新後 `.claude.json` 所記) | `failed` | 現檔備份後還原 |
| 讀不到 | `failed` | 不還原亦不刪:其內容可能為已換新者 |

- **槽位之復原**:結果之後 `.claude.json` 恢復為只含 `oauthAccount`,移除換新期間多出之檔與資料夾;換新前即有者、套件之三檔與 Claude Code 之鎖不動.各步各自防錯,失敗只列警告.
- **未完成換新之紀錄** `<slotsRoot>/_renewing-<槽位夾名>.json`(`{ slot, oauthAccount, names, at }`,不含權杖;單一擁有者 `src/claudeSlotsLock.mjs`):起子行程之前寫妥(寫不進去即不換新),槽位復原後才移除.理由:換新由 Claude Code 直接寫入槽位,中途被強制結束者可能留下半份之 `.claude.json` 與多出之檔,帳號資訊只在該檔,遺失即認不出槽位.
  - 復原(`recoverSlots`)於**每次取得槽位鎖之後、其後之動作之前**執行(維持、切換、收錄、登入):重寫 `.claude.json`、移除 `names` 以外多出者、移除紀錄;不判定亦不改動憑證檔.帳號資訊未能復原者留著紀錄,下次再試;紀錄毀損者無從復原,移除並警告;紀錄所指之槽位須為實際列出者,檔名不得決定其他路徑.
  - 同時移除中斷之原子寫入所留之暫存檔(槽位根、`_backup`、各槽位內,逾 10 秒者;其中可能為憑證之副本).
  - `keepClaude`、`switchClaude`、`rotateClaude`(單次與每次檢查)於讀槽位判定之前先看有無所留者(`hasLeft`),有則先取鎖復原(`settleSlots`).換新進行中者亦有紀錄,故一律取得鎖後才復原.
- **執行前先確認槽位可寫**(`.keep-probe`,與憑證等長):Claude Code 換得新權杖而寫不進去者,該登入即遺失.
- **每次寫入與刪除之前當場核對槽位鎖**(`renewSlot` 內之 `chkHeld`):寫紀錄、試寫、清空工作夾、起子行程之前,及其結束後之每一步(〈槽位之復原〉、清除殘留鎖、刪工作夾、移除紀錄、補記先前之換新)各一次.取鎖後本行程停頓(如電腦睡眠)逾殘留判定者鎖可能已由他方接手,此時換新會使現持鎖者正在使用之權杖作廢,寫入會蓋掉他方所寫.已失去者為 `failed`(`lock lost: …`),其後不起子行程、不寫不刪,紀錄留給現持鎖者或其後取得者復原.
- **子行程**(`execTree`):工作目錄為每次重建之空夾 `<slotsRoot>/_renew`(免載入專案之 `.mcp.json`);環境變數以 `CLAUDE`、`ANTHROPIC` 開頭者不分大小寫全部移除,只另給 `CLAUDE_CONFIG_DIR`;`windowsHide`;時限 60 秒.逾時者結束整棵行程樹;正常結束而仍有後代者(中間層先結束,其後代仍可能寫憑證)先等 2 秒,再核對起始時刻後結束之.確認全部結束後才判定並釋放槽位鎖;整段確認受一個總期限約束(`END_WAIT_MS` 30 秒,自執行結束〔逾時者為其時限〕起算,含各次列出與結束行程,到期以 pid 是否存在判定).結束不了者不寫不刪槽位內之檔,續持鎖至其結束(至多 5 分鐘).此上限只在本行程仍在執行時成立:續持之計時器不阻止行程結束(單次執行者照常返回),行程結束後鎖於殘留判定(15 秒)之後即可由他方接手,其時該子行程可能仍在.輸出不進結果與日誌.某次逾時者,同次其餘待換新者不再試(多為網路不通).
- **槽位鎖** `<slotsRoot>/_slots.lock`(資料夾鎖,〈R2〉之機制):凡寫入槽位內之憑證者互斥——換新、存回、切換、收錄、登入.
  - 取鎖次序:`_rotate.lock` → `_slots.lock` → Claude Code 之憑證鎖與設定鎖 → `_active.lock`;已持有後者時不得再取前者.等候本鎖期間不持有 Claude Code 之鎖,換新期間亦不取,使用中之 Claude Code 不受影響.
  - 殘留判定 15 秒(`SLOTS_STALE_MS`);等候上限:切換與收錄 30 秒(`SLOTS_WAIT_MS`),維持登入 20 秒(`KEEP_WAIT_MS`,等不到者下次再處理,不必久等),登入 120 秒,皆大於殘留判定(由測試守住).切換者較長:換新一個帳號之持鎖時間隨機器負載而變,忙碌時接近 20 秒.等不到者為 `code: 'SLOTS_BUSY'`:維持登入該帳號為 `busy` 且同次不再等,輪換為 `busy`,切換與收錄拒絕,登入拒絕而保留 `staging`.
  - 逐帳號取放,兩次之間隔 1 秒(`YIELD_MS`),使等候中之切換取得機會;取得後一律重讀重判.
- **一個帳號之最長處理時間** `ACCOUNT_MAX_MS` 110 秒,由三個常數相加得出(等鎖 `KEEP_WAIT_MS` 20、換新 `RENEW_TIMEOUT_MS` 60、確認行程結束 `END_WAIT_MS` 30,後者為列出行程之單次上限 `LIST_TIMEOUT_MS` 15 秒之兩倍);停止監看者之預設等候 `STOP_WAIT_MS` 120 秒(〈R9〉)須大於它並留餘裕.各常數之關係與 README、JSDoc、命令列所寫之秒數皆由測試以常數之和核對,不寫死數字.
- **行程清單**:正常結束而未見後代者,結束後只列一次行程(列一次常逾 1 秒,忙碌時數秒,為耗時之大宗).
- **結果與命令列**:`{ action, reason, accounts: [{ email, active, state, reason, stale, noSlot, unreadable, relogin, slot }], warnings }`(`email` 為帳號之名稱,〈R19〉;`slot` 只在使用中之登入已被清空而有槽位時才有;`noSlot`、`unreadable`、`relogin` 見〈R19〉);全域設定沒有帳號而使用中之登入認不出屬於誰者,`accounts` 最前為 `{ email: '', active: true, state: 'unknown', reason }`,`reason` 並列於 `warnings`,其餘帳號照常:呼叫端與離開碼不看警告文字即分得出;命令列寫作[(全域設定沒有帳號)],不計入帳號數;`action` 為 `done`、`switch-incomplete`(同〈R16〉,不動作)或 `error`(使用中之檔或槽位根讀不到、認不出使用中帳號,不動作);`state` 共 14 種,見 JSDoc;命令列之文字(`STATE_TEXT`)與離開碼(`STATE_EXIT`)之鍵、JSDoc 與 README 之表須等於程式會回之全部狀態,由守門測試自原始碼取得清單核對.`claudeKeep.mjs` 之離開碼:有 `relogin` 者 5(優先),有 `failed`、`unreadable`、`unknown` 或整次不動作者 1,`unconfirmed`、`busy`、`in-use` 等略過者 0.每種須處置者(`relogin`、`unreadable`、`unconfirmed`、`unknown`、`failed`)之該行附處置;`unknown`(使用中之登入認不出屬於誰,已備份)之處置為以 `claudeLogin` 登入要使用之帳號;標記可能過期而尚未到期者寫明到期後自動試換.
- **訊號**(`onStopSignals`,單次與常駐之 `claudeKeep.mjs`、常駐之 `claudeRotate.mjs` 共用):接 `SIGINT`、`SIGTERM`,進行中之帳號處理完才結束(不中斷子行程),其餘不處理.第一次收到即印一行說明(常駐者寫明最多約 120 秒);監聽留到工作結束才移除(`process.on`,**不得用 `process.once`**:第二次即以系統預設結束行程,中斷換新),其後重複者不另作用.
- **常駐**:`startRotateClaude` 自啟動或上次執行起每滿 10 分鐘(`KEEP_EVERY_MS`)順帶執行一次,不設選項;`rotateClaude` 不執行.結果經 `opt.onKeep` 交給呼叫端(`claudeRotate.mjs` 據以印出),不經 `onResult`.首次檢查即為 `single` 而有槽位標記「可能過期」者,先執行一次再重新檢查(前次換新中斷所留者已由該次檢查先行復原,〈R6〉).`claudeKeep.mjs --interval` 以 `startKeep` 常駐(〈R9〉之機制):已有自動輪換之監看者即不另起,執行中才出現者其間略過而不結束.
- **日誌**:存回、換新成功、須重新登入、未成各一行(`維持登入: …`),沒有動作、略過者不寫;`relogin`、`unreadable` 為持續之狀態:常駐者(含自動輪換所順帶者)於第一次見到時各印一行、各記一行日誌,其後未變者不重複(`noted`;相同之 `failed` 亦同),恢復後再發生者重新記;單次執行者只印不記(由排程反覆呼叫,記了即一直重複),換新當次被拒者除外.使用中之登入屬於另一帳號者:存回時記一行(所屬之帳號),未寫入槽位者(`slot-newer`、`no-slot`)比照持續之狀態,只有常駐者於第一次見到時記.
- **標記與鎖推演**(skill role-coder-for-validate Step 6):
  - (a)中止一致性:Windows 上本行程被強制結束時,換新之子行程**隨之結束**(系統之工作物件;測試以其 pid 於數十毫秒內消失證實),槽位依當時之進度為三者之一:尚未送出換新者,原憑證仍有效,下次再換;已寫妥者,為新憑證;**新權杖已核發而尚未寫檔者,舊權杖已作廢而新權杖遺失,下次換新即被拒,為 `relogin`,該帳號須重新登入**.末者本套件無從補救,故呼叫端之時限不得短於所需時間、停止常駐者一律用停止請求、單次執行者接訊號而不立即結束.`_slots.lock` 逾 15 秒由他方接手;半份之 `.claude.json`、多出之檔與暫存檔依〈未完成換新之紀錄〉復原.他平台之子行程是否隨之結束未測.
  - (b)先查後寫:判定應存回、應換新、應記為已核對者,皆於取得槽位鎖後重讀重判.
  - (c)無法解析即不明:切換之標記讀不到者整次不動作;未完成換新之紀錄讀不到者留待下次(毀損者移除並警告);他設定資料夾之憑證讀不到者視為使用中.
  - (d)等候上限大於殘留判定.
  - (e)無紀錄而有多出之檔者(舊版中斷所留):無從分辨是否換新前即有,不動.
  - (f)換新與存回皆於每次寫入、刪除之前 `chkHeld()`,已被接手者其後不寫不刪.
  - (g)(h)同〈R2〉;(i)(j)不適用.
- **已知限制**:①共用槽位根之其他設定資料夾,其使用中帳號從未經本套件記錄者認不出;②查詢權杖屬於哪個帳號者須連網,查不到期間使用中者之新登入不存回(`unconfirmed`),下次再試;③標記「可能過期」者至 access token 到期(最長約 8 小時)才試;④行程清單列不出(含到總期限為止仍列不出)者無從確認後代皆已結束,照常判定並警告;⑤舊版不取槽位鎖,新舊並存時不互斥;⑥換新被拒而清空、斷網時不變,以及登入期限於換新前後不變(認他槽位者容許相差 60 秒;與自己之槽位只差數秒者須查證,〈R19〉),為對 Claude Code 行為之依據,版本改變時須重驗;⑦使用中之登入已被清空而槽位之 access token 尚未到期者,槽位之登入是否亦已作廢無從得知,先列為可切換過去(標記可能過期者除外),到期試換後才知.
- **盤點**:`git grep --untracked -n -E "withSlotsLock\(|acquireSlotsLock\(" -- src`(使用點 5:`saveLogin`、`captureClaude`、`switchClaude`、`renewSlot`、`saveActive`,即寫入槽位之全部入口;另 `settleSlots` 1,只為復原);`git grep --untracked -n -E "settleSlots\(|recoverSlots\(" -- src`(`settleSlots` 之呼叫 3:`keepWith`、`switchClaude`、`rotateWith`;`recoverSlots` 之呼叫 2:兩種取鎖函數各 1);`git grep --untracked -n -E "writeSlot\(|writeSlotProfile\(|writeSlotMeta\(" -- src`(寫入點皆在上列五者與復原〔`restoreProfile`〕之內;標記可能過期者另只改 `meta.json`,〈R14〉);`git grep --untracked -n "onStopSignals(" -- src`(呼叫 3:`cliKeep.mjs` 2、`cliRotate.mjs` 1),`git grep --untracked -n "process.once(" -- src`(只在 `cliEvent.mjs`,事件類,不涉換新);`git grep --untracked -n "'mcp', 'list'" -- src`(1);`git grep --untracked -n -E "isExpired\(|needsLogin\(|isSlotNewer\(" -- src`(`isExpired` 2、`needsLogin` 4、`isSlotNewer` 1,於 `compareCred`);`git grep --untracked -n -E "slotStateOf\(|canSwitchTo\(" -- src`(`slotStateOf` 之呼叫 4:`canSwitchTo`、`listClaude`、`ofOther`、`goneOf`;`canSwitchTo` 3:`listClaude`、`toAccounts`、`rotateWith`).測試 `test/unit-claudeKeep.test.mjs`(132 案)、`test/unit-cliKeep.test.mjs`(35 案;只有 1 案用真實之行程清單,其餘注入,以免隨機器負載而慢);`claude` 執行檔以 `test/tools/claudeStub.mjs` 之替身代替.

### R19 使用中之登入之認定、比較與存回

- **理由**:憑證檔與全域設定由 Claude Code 分別寫入,可能長時間分屬兩個帳號;憑證不帶 `accountUuid` 者,只以全域設定之 email 認定即把甲之權杖存進乙之槽位,乙原有之登入隨之失去.
- **四步**(凡讀取使用中之憑證而可能寫入槽位者:維持登入、`switchClaude` 之步驟 1、自動輪換〔經切換〕、`captureClaude`):①**認定所屬**(`identifyLive`)②**比較新舊**(`compareCred`)③**存回或備份**(`settleLive`;認不出者 `unknownLiveErr`)④該路徑自己之事(判目標可否切、更正設定、拒絕、回報).**路徑只決定④,不得自行重做①～③,亦不得於①之前以期限新舊略過,或於取得鎖之後、③之前因目標而拒絕.** 切換於取得鎖之前即拒絕之四種目標(槽位不存在、憑證無效、登入已過期、槽位讀不到)不在此列:不動任何檔,使用中之登入未存回亦未備份(〈R3〉).理由:只在一處修正而其餘照舊者,另一條路徑仍會存錯或遺失;次序亦同——以全域設定所記帳號之槽位較晚到期而略過認定者,使用中之另一帳號之登入永不存回;查得屬另一帳號之後才拒絕而未存者,使用者依指引處置即蓋掉它.
- **帳號之名稱**(單一擁有者 `src/claudeSlots.mjs`;登入、維持、切換、輪換、收錄、列表、`getActiveClaude`、外部切換偵測皆由它取得,不得自行以 email 比對夾名):
  - **同一帳號**:兩者皆有 `accountUuid` 者比對之,任一沒有者比對 email(`isSameId`、`isProfileOf`、`isTwin`).
  - **名稱**(`accountOf`,唯一之推得處):已有槽位者為**槽位夾名**,帳號之 email 其後改過者亦同,不另建槽位、不改夾名;沒有槽位者才為全域設定之 email.夾名為該 email 而屬 `accountUuid` 不同之帳號者不是其槽位.一個帳號有數個槽位者(舊版於改 email 後另建)依序取識別、權杖、登入期限、所記 email、夾名相同者.
  - **使用者所給之 email**(`targetOf`:切換之目標、`expectFrom`、輪換清單):夾名相同者、唯一一個記有該 email 之槽位、全域設定所記即該 email 者之槽位,依序取之.
  - **服務端所答之 email**(`slotOfMail`):只看槽位所記者(`mailOf`),夾名相同而所記已是另一 email 者不算.查得之帳號尚無槽位,而其 email 恰為全域設定所記帳號之槽位夾名者,不得混為同一帳號,視同認不出(`none`).
  - **查詢額度**以現在之 email(`mailOf`、全域設定所記者)為參數:查詢函數以該資料夾之帳號檔核對.
  - 理由:收錄認得而維持、切換、列表、輪換當成另一帳號者,訊息即要人切換到不存在之槽位;只看夾名者,則把登入存進先前用過同一 email 之另一帳號之槽位.
- **①之比對**:先以權杖(refresh token)與**全部**槽位比對(〈R16〉之 `findOwner`),含帳號資訊或 `meta.json` 讀不到而憑證檔可讀之槽位(`credOf`),不看憑證檔內其他鍵(使用中之檔多一個頂層鍵者照認),比對得出者不連網;比對不到而本機檔案佐證不了者才問.
- **何時須問**(`isUnsure`;其餘不連網,離線可用):憑證不帶 `accountUuid`(或帶者與全域設定、槽位所記皆不同),且權杖不在任何槽位,並為下列之一——登入期限與該槽位**不完全相同**、尚無該槽位、該槽位沒有憑證或憑證無效;或另有任一槽位之登入期限相差在 60 秒以內(`isSameLogin`).只差數秒者不得視為同一次登入之換發:另一帳號於一分鐘內登入,而該帳號之槽位仍存先前之登入者,離線看來並無二致,不問即存錯且不留備份.換新會使登入期限移動數秒之版本,每次換新後多問一次(唯讀),離線者為 `unconfirmed`.壞掉之槽位其憑證檔仍可讀者照比.
- **怎麼問**(`withAnswer`、`askOwner`):以 `opt.funGetQuota('', { useProfile: true, timeoutMs, configDir })` 問該權杖屬於誰(唯讀,不換新,時限 10 秒 `ASK_MS`),**問時不持有槽位鎖與 Claude Code 之鎖**(自動輪換仍持有輪換鎖 `_rotate.lock`,其間另一次輪換為 `busy`).先於鎖外試判,須問者問得答案後才取鎖;鎖內重讀重判,憑證已非所問之那一份者不寫入即放開鎖,再問一次(至多 2 次 `MAX_ASKS`),仍變者視為問不到.鎖內必拒絕、不切換或不動作者(標記讀不到〔四條路徑皆同〕、給了 `expectFrom` 而切換未完成或帳號不符)不問.
- **答案之來源**:只看回傳之 `email`,須為權杖實際所屬者,不得取自本機檔案(注入者之責任,寫入 README);原因類別只收小寫字母與連字號,其餘記 `unknown`,不輸出回應之內容.
- **答案之處置**(站點全集;文字共用 `ownerNote`):

| 認定 | 維持登入 | `switchClaude` 步驟 1 | `captureClaude` |
|---|---|---|---|
| 屬全域設定所記之帳號 | 存回 | 寫回該帳號之槽位(尚無槽位者建立) | 存入(尚無槽位者建立,讀不到者重建) |
| 屬另一帳號,有其槽位 | 依下表存回實際所屬之槽位,全域設定不動;`state` 為 `saved`、`current` 或 `slot-newer`,`reason` 為 `NOT_OWNER`,不算失敗;警告指名兩個帳號與處置;該槽位讀不到者備份使用中憑證而為 `failed` | 依下表寫回實際所屬之槽位;全域設定所記帳號之槽位之憑證不動;警告指名兩個帳號與存放處,`from` 為實際所屬者;其後目標可切者繼續,不可切者拒絕;該槽位讀不到者備份後拒絕 | 依下表存回實際所屬之槽位後 `code: 'OWNER_MISMATCH'`,不寫全域設定所記帳號之槽位;訊息寫明存放處並指向 `claudeSwitch`(`refuseText`) |
| 屬另一帳號,沒有其槽位(含夾為空或只剩 `meta.json`) | 備份使用中憑證(`kept-live-credentials.json`),為 `no-slot`,警告請以 `claudeSwitch` 切換到要使用之帳號,或以 `claudeLogin` 收錄該帳號 | 備份使用中憑證(`credentials.json`),繼續切換,警告請以 `claudeLogin` 登入該帳號 | 同維持登入備份後 `OWNER_MISMATCH`,訊息另指向 `claudeLogin` |
| 問不到(`unknown`) | `unconfirmed`,下次再試(使用中者仍在) | 給了 `expectFrom`(自動輪換)者 `code: 'OWNER_UNCONFIRMED'`,不切換;否則照所認定者寫回,之前先備份該槽位原有之憑證(`unconfirmed-credentials.json`;槽位較新而不寫回者改備份使用中憑證)並警告,備份寫不進去即不切換;只憑 email 認定而又有槽位之憑證檔讀不到者,視同認不出 | 照全域設定所記存入(`replaced-credentials.json` 之備份照舊)並警告 |
| 認不出(`none`:本機檔案無從認定而又問不到,或憑證自帶之識別與各處皆不合) | 三路徑相同(`unknownLiveErr`):先備份使用中憑證(`kept-live-credentials.json`),訊息寫明備份之檔名,並請先以 `claudeLogin` 為該帳號另存一份,之後才於 Claude Code 重新登入;維持登入另列一列(`state: 'unknown'`,全域設定沒有帳號者 `email` 為空字串,〈R18〉)而其餘帳號照常,離開碼 `1`(憑證又沒有識別與登入期限可與各槽位相較者整次不動作,`action: 'error'`) | 拒絕 | 拒絕 |

- **②③之處置**(`compareCred` 之結果,站點全集;不分路徑):

| 所屬帳號之槽位 | 處置 |
|---|---|
| `same` 同一份(權杖與 access token 之到期時刻皆相同,不看其他鍵) | 切換與收錄照寫(清除標記),維持不寫 |
| `newer-login` 較新之登入(登入期限晚逾 1 天,或較晚而 access token 亦較晚到期) | 不寫,`slot-newer`;切往別處(`leaving`:切換與輪換而目標不是所屬帳號)者先備份使用中憑證並警告存於何處:該登入可能仍有效,而使用中之檔即將被覆寫 |
| `newer` 同一次登入而其後又換新(access token 較晚到期) | 不寫,`current`:使用中者之權杖已作廢,寫入即以之覆寫 |
| `no-expiry` 槽位沒有到期時刻 | 屬另一帳號者視為較新而不寫,另備份使用中憑證(無從比較,兩份皆留);屬全域設定所記之帳號者照寫並先備份槽位原有者 |
| `maybe-newer` 任一份沒有登入期限,而槽位之 access token 較晚到期 | 不寫,`current`,另備份使用中憑證並警告:無從確認是否同一次登入,使用中者可能仍有效 |
| `older` 同一次登入之較早憑證 | 寫入,不備份(其權杖已作廢) |
| `maybe-older` 任一份沒有登入期限,而槽位之 access token 較早到期 | 先備份槽位原有者(`kept-credentials.json`)再寫入,維持亦同.不得視為分不出而不寫:使用中者換新後之憑證即永不存回 |
| `other-login` 另一次登入而不較新、`tie` 分不出孰新(到期時刻相同,或使用中者沒有到期時刻) | 先備份槽位原有者(`kept-credentials.json`)再寫入;維持對自己帳號之 `tie` 不寫 |
| `none` 沒有可用之憑證 | 寫入 |
| 讀不到 | 不寫,備份使用中憑證(收錄自己之帳號者重建,唯其憑證檔可讀而較新者仍不寫) |
| 沒有槽位 | 備份使用中憑證;切換與收錄對全域設定所記之帳號建立槽位 |

- **槽位之寫入次序**(`writeSlot`,存回、收錄、登入共用):`.claude.json` → `.credentials.json` → `meta.json`,每步之前核對鎖;原有之憑證不屬所寫帳號者(`isOwnCred`:別的帳號、毀損、不知屬誰)先移走,移不走者拒絕而槽位原狀.其備份為呼叫端之責:收錄與切換於此前已備份(收錄為 `replaced-credentials.json`,切換依認定之情形為 `kept-credentials.json`、`unconfirmed-credentials.json` 或 `slot-credentials.json`),登入覆寫者不備份.理由:先寫憑證者,中斷後為讀不到之槽位,維持不再存回;不先移走者,中斷後為甲之憑證配乙之帳號資訊而仍可切換.
- **寫到一半之結果**(行程被強制結束或失去鎖;站點全集,由 `test/unit-slotWrite.test.mjs` 逐格守住):

| 槽位原狀 | 中斷於此步之後 | 槽位 | 現況(`slotStateOf`;列表於該帳號非使用中時所標) | 其後改登他帳號而切換至該帳號 | 該帳號使用中而下一次維持 |
|---|---|---|---|---|---|
| 沒有槽位 | 寫 `.claude.json` | 有帳號資訊而沒有憑證 | 須重新登入 | 拒絕(憑證無效) | 存回(`saved`) |
| 該帳號之槽位(含 email 改過者) | 寫 `.claude.json` | 舊憑證 | 可切換 | 可 | 存回(`saved`) |
| 別的帳號之槽位(夾名同而 `accountUuid` 不同) | 移走憑證 | 別的帳號之帳號資訊而沒有憑證 | 須重新登入 | 拒絕(憑證無效) | `failed`(該 email 之槽位屬另一帳號),須再收錄或登入一次 |
| 同上 | 寫 `.claude.json` | 所寫帳號之帳號資訊而沒有憑證 | 須重新登入 | 拒絕(憑證無效) | 存回(`saved`) |
| 憑證毀損;憑證自帶別的帳號之識別;帳號資訊沒有識別而 email 屬別的帳號 | 移走憑證、寫 `.claude.json` | 有帳號資訊而沒有憑證 | 須重新登入 | 拒絕(憑證無效) | 存回(`saved`) |
| 帳號資訊毀損 | 移走憑證 | 帳號資訊仍毀損 | 讀不到(`.claude.json`) | 拒絕 | `unreadable`,同中斷之前 |
| 同上 | 寫 `.claude.json` | 有帳號資訊而沒有憑證 | 須重新登入 | 拒絕(憑證無效) | 存回(`saved`) |
| `meta.json` 毀損 | 寫 `.claude.json`、寫 `.credentials.json` | `meta.json` 仍毀損 | 讀不到(`meta.json`) | 拒絕 | `unreadable`,同中斷之前 |
| 各種(`meta.json` 毀損者除外) | 寫 `.credentials.json` | 所寫之憑證,`meta.json` 為舊者或沒有 | 可切換 | 可 | 相同(`current`) |
| 各種 | 寫 `meta.json` | 寫妥 | 可切換 | 可 | 相同(`current`) |

  任一格之後,該帳號使用中而再收錄一次者皆重建該槽位;收錄所取代之別的帳號之憑證皆在 `_backup` 內.
- **備份之檔名依由誰所做而分**:由排程反覆執行之維持(與收錄、認不出者)為 `kept-live-credentials.json`,切換與自動輪換為 `credentials.json`;不論檔名,同一次登入只留最新一份(〈R16〉之〈備份之份數〉).
- **槽位較新而改備份使用中者之警告**(`asideNote`):使用中之登入屬全域設定所記之帳號者,四條路徑皆以此說明存於何處與原因;屬另一帳號者由 `ownerNote` 之同一則警告帶出(`how`),查不到者由 `unsureNote` 帶出(所存者之說法共用 `HELD`),三者只印其一.
- **維持之警告不建議切換到必遭拒絕之帳號**(`ofOther`、`notOwnerText`):全域設定所記帳號之槽位不存在、讀不到、其登入已不可用或標記可能過期者,切換過去必被拒絕,故同一句內只寫可行之作法(切換到使用中之登入所屬帳號;該帳號亦沒有槽位者為先以 `claudeLogin` 收錄它,或切換到此二者以外之帳號),另註明原因與須先以 `claudeLogin` 登入全域設定所記之帳號才可切換過去;該列分別帶 `noSlot: true`、`unreadable`(檔名)、`relogin: true`、`stale: true` 供命令列之文字分辨.

- **全域設定所記帳號之槽位**:判為另一帳號者,三欄皆於使用中之登入存回或備份之後依〈R14〉之 `markLeft` 標記可能過期.切換之目標即該帳號者因而以 `SLOT_STALE` 拒絕(使用中之登入此前已存回,錯誤帶其警告),故維持登入之警告於該槽位已標記時寫明須先以 `claudeLogin` 重新登入它.
- **已存回者不再動作**:維持登入見所屬槽位已存同一份憑證,且全域設定所記帳號之槽位已處置者,不取鎖、不問、不寫檔、不記日誌,只重複警告處置(`current`).
- **目標即查得之帳號**:照「目前已是該帳號」處理,並補寫全域設定之 `oauthAccount`(〈R3〉之補寫).
- **未完成之切換**(〈R16〉):認定改由標記得出者同樣查證;查得者不再是猜測,不另備份兩份、不發三種可能之警告.收錄查得即標記之目標帳號者存入該槽位,不算 `OWNER_MISMATCH`.
- **已知限制**:①問不到而使用者下的切換與收錄仍照全域設定認定,可能存錯,由備份與警告救回;②首次收錄尚無槽位之帳號者(憑證不帶識別)須連網問一次,離線者存入並警告;③使用中者之權杖不在任何可讀之槽位(尚無槽位、槽位之憑證檔讀不到、槽位所存者較新)期間,維持登入每次執行皆再問一次,離線者為 `unconfirmed` 或維持原狀態;④只憑標記認定(〈R16〉)而另有槽位讀不到者,維持以標記為準,不因可能即屬該槽位而拒絕;⑤使用中帳號已達門檻而問不到期間(`owner-unconfirmed`),常駐之自動輪換每次檢查皆於切換日誌記一次未切換之紀錄(開始、查證之結果、取鎖、未切換之原因),直到連線恢復,不去重:日誌逾 1 MB 輪替並只留一份舊檔,較早之紀錄可能因此提早被擠掉;⑥憑證自帶帳號識別而與全域設定所記者不同者:維持不動作、收錄拒絕,皆不備份.現行 Claude Code 之憑證不帶此識別,且同一狀態亦代表登入進行中(兩份檔只寫了一份),故不視為屬另一帳號;⑦槽位根目錄尚不存在者,維持不為備份而建立之;⑧沒有登入期限之憑證,其備份無從判定是否同一次登入,連續換新仍各占一份,逾 5 份即擠掉同檔名之較早備份(可能為別的帳號唯一之一份);此種憑證每次存回亦因此另備份槽位原有者;⑨取得鎖之前即因目標而拒絕之四種(見〈四步〉),使用中之登入未存回亦未備份;⑩服務端之 email 已改,而全域設定與槽位所記皆仍為舊者(Claude Code 尚未更新),且須查證者:所答之 email 比不到,暫時報為另一帳號(使用中之登入已備份,不寫入任何槽位),待全域設定更新後即認得;⑪憑證與全域設定、槽位任一方沒有 `accountUuid` 而 email 又改過者,仍當成另一帳號(離線無從分辨);⑫登入覆寫別的帳號之槽位(夾名同而 `accountUuid` 不同)者,不備份其原有之憑證.
- **盤點**:`git grep --untracked -n -E "withAnswer\(|identifyLive\(|settleLive\(|compareCred\(|isUnsure\(|askOwner\(" -- src`(`withAnswer` 之呼叫 3:`captureClaude`、`switchClaude`、`keepActive`;`identifyLive` 5:收錄與切換各於鎖外試判與鎖內各 1、`judgeLive`〔鎖外預判與鎖內重判共用〕;`settleLive` 3:`captureLive`、`switchClaude`、`keepLogin`;`compareCred` 3:`settleLive`、`isReplaced`〔備份之取代,〈R16〉〕、`judgeLive`〔只供鎖外判定是否須取鎖〕;`isUnsure` 1:`identifyLive`;`askOwner` 1:`withAnswer`);`git grep --untracked -n -E "isReplaced\(|unknownLiveErr\(" -- src`(`isReplaced` 之呼叫 1:`backupCred`;`unknownLiveErr` 4:`captureLive`、`switchClaude`、`claudeKeep.mjs` 2);`git grep --untracked -n -E "accountOf\(|targetOf\(|slotOfMail\(|isTwin\(" -- src`(`accountOf` 之呼叫 16:`claudeAccounts.mjs` 6〔`saveLogin`、`keepBeforeRefuse`、`listClaude`、`readActive`、`switchClaude` 2〕、`claudeActive.mjs` 2〔`detectSwitch`〕、`claudeKeep.mjs` 2〔`readOthers`、`seeActive`〕、`identifyLive`、`findOwner`、`rotateWith`、`targetOf`、`cliSwitch.mjs`、`claudeCredit.mjs` 之 `accountName` 各 1;`targetOf` 5:`switchClaude` 2、`rotateWith`、`isExempt`、`accountName`;`slotOfMail` 1:`identifyLive`;`isTwin` 3:`judgeLive`、`toAccounts` 2;`test/unit-claudeSlots.test.mjs` 之守門案核對 `accountOf` 只定義一處,並逐檔核對取用帳號資訊之 email 之處數,新增一處者須先確認應否改由 `accountOf` 取得);`git grep --untracked -n "useProfile" -- src`(程式只在 `claudeLiveOwner.mjs`,其餘為說明).測試 `test/unit-claudeLivePaths.test.mjs`(四條路徑 × 所屬帳號之槽位 17 種狀態 × 全域設定所記帳號之槽位期限早晚之矩陣:使用中之登入於動作之後仍至少有一份有效副本、較新者未被覆寫、有對應之警告;另有連續動作、不完整之槽位、標記毀損時之查詢次數各案)、`test/unit-claudeSlots.test.mjs`(19 案)、`test/unit-slotWrite.test.mjs`(12 案)、`test/unit-claudeLiveOwner.test.mjs`(39 案)、`test/unit-claudeKeep.test.mjs` 之存回各案.

### R20 每月贈送之 API 額度

- **只能推算**:官方只於 Console 之 Billing 頁顯示餘額,沒有查詢介面(https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers ,2026-12-26 查).故記下使用者所見之餘額(`setClaudeCredit`),減去其後記下之花費(`addClaudeCreditUsage`);沒有記下者無從扣除,結果為上限,一律帶 `estimated: true`,顯示處一律寫「推算」.不連網.
- **與切換無關**:互動使用之 Claude Code 不適用這筆額度.`claudeRotate.mjs`、`claudeKeep.mjs`、`switchClaude` 不得讀取之;測試以「未設定」「已用完」「讀不到」三種狀態跑 `rotateClaude`(續用、切換、用盡)、`startRotateClaude`、`keepClaude`,結果須逐欄相同.
- **推算**(`estimate`,唯一實作):本期自 `seenAt`(餘額為所見者)起;重置時刻一到(`resetAt <= now`)即改自該次重置(餘額為總額)起.花費取 [起點, 下次重置):恰於起點者計入(無從得知所見之餘額是否已含,取較少之剩餘);晚於現在而仍在本期者亦計.有任一筆 `empty` 者為 0;`usd` 為 `null` 者只計入 `unknown`.剩餘不小於 0,四捨五入至小數 6 位以去除浮點尾數.
- **下次重置**(`monthsAfter`):一律由所記之 `resetAt` 加 n 個整月,不由上一次重置逐次加(1 月 31 日 → 2 月 28 日 → 3 月 31 日).以 `timeZone` 所示之當地日期與時刻計,該月沒有這一天者取月底;當地時刻因夏令時間開始而不存在者往後推移,出現兩次者取較早(wsemi `time2msTZ` 之預設),再下個月回到原時刻.時區未給者取設定時之本機時區並存檔,故不因讀取之機器改時區而變;只有時差不足以推算夏令時間,故不以字串所帶之時差代替.
- **儲存**(`<slotsRoot>` 之下,底線開頭,`listSlotDirs` 略過):`_credit.json` 為 `{ "<帳號名稱>": { amount, remaining, resetAt, timeZone, seenAt } }`,時刻為 UTC 之 ISO 字串,原子寫入;`_credit.jsonl` 一列一筆 `{ email, at, usd }`,`empty` 為 `true` 時才有該鍵,只附加、不改寫、不自動清理.不得有金鑰、組織編號、權杖.
- **互斥**:兩檔之寫入皆持 `_credit.lock`(`withDirLocks`,寫入前 `chkHeld()`),設定於鎖內重讀再改寫.不用槽位鎖:換新一個帳號可能持有槽位鎖逾一分鐘,記花費不得因此等候;持本鎖期間不取其他鎖.
- **檔案狀態**:

| 狀態 | `listClaudeCredits` | `setClaudeCredit`、`removeClaudeCredit` | `addClaudeCreditUsage` | `listClaude` 之 `apiCredit` |
|---|---|---|---|---|
| `_credit.json` 不存在 | 空陣列(不讀花費檔) | 建立;移除者 `removed: false`、不寫檔 | 照記 | 皆 `null` |
| `_credit.json` 讀不到、不是合法 JSON、任一帳號之形狀不合 | 拒絕,帶 `file` | 拒絕,不覆寫 | 照記(沒有槽位之帳號無從確認,以該檔之錯誤拒絕,帶 `file`,不報成帳號不明) | 全部列 `{ error }`(無從得知誰有設定) |
| `_credit.jsonl` 不存在 | 沒有花費 | 照常 | 建立 | 照常 |
| `_credit.jsonl` 讀不到,或任一列不合 | 拒絕,寫明列號,帶 `file` | 照常 | 附加於其後(檔尾缺換行者先補) | 已設定者 `{ error }`,其餘 `null` |

- **一列不合即整檔視為讀不到**:略過該列即少算花費,剩餘偏多而不自知.
- **不合法之 JSON 會重試**(`readJsonFile` 既有之約 0.5 秒,涵蓋讀到他行程附加到一半之列),形狀不合者不重試.
- **帳號之名稱**(`accountName`):依〈R19〉之 `targetOf`、`accountOf`,記於槽位夾名(使用中而沒有槽位者為其 email)之下;不是本機已知者以 `ACCOUNT_NOT_FOUND` 拒絕,`err.known` 與訊息列出已知之名稱,不建立任何檔.槽位移除後設定**留著**(本套件不提供移除槽位之函數,且刪槽位夾重新登入為常見之處置,不得因此遺失):可列出、可記花費、可移除,重新設定則須先有槽位或為使用中.
- **參數**(〈R8〉之 K3 例外,給了而無效即拒,不回顯值):`credit`、`usage` 之各鍵皆決定金額或口徑.`usd` 未給(`undefined`)亦拒,查不到金額者須明給 `null`,以免漏給而無聲少計.時刻只收毫秒或帶時差之字串(wsemi `timeTZ2ms`),`Date` 物件與沒有時差之字串皆拒.
- **命令列**:`--reset` 為本機時區之當地時刻,因夏令時間開始而不存在者拒絕;離開碼 0、1、2(〈cliCommon〉之 `EXIT`);讀不到者另印檔案位置與處置.
- **已知限制**:①花費檔只增不減,每次列出全讀(每筆約 80 位元組);②寫入該列途中斷電或磁碟已滿者留下不完整之列,其後列出即拒絕,須依處置修正;③同一筆花費重複呼叫即重複計,由呼叫端避免;④官方之重置若不是每月同日同時(如改方案),推算之重置即不準,須重新設定.
- **盤點**:`git grep --untracked -n -E "_credit|claudeCredit\.mjs" -- src '*.mjs'`(檔名只定義於 `src/claudeCredit.mjs`;匯入該檔者只有 `claudeAccounts.mjs`、`WManageAi.mjs`、`cliCredit.mjs`);`git grep --untracked -n -E "[cC]redit" -- src/claudeRotate.mjs src/claudeKeep.mjs src/claudeSlots.mjs src/claudeQuota.mjs`(應只有 `credentials` 之字樣而無 `_credit`、`apiCredit`、`readCreditOf`).測試 `test/unit-claudeCredit.test.mjs`(43 案)、`test/unit-cliCredit.test.mjs`(9 案,含假家目錄之真實子行程與 `TZ`).

### R6 自動輪換

- **資料來源**:以 w-dispatch-ai 之 `getQuotaClaude` 唯讀查額度(`opt.funGetQuota` 可注入外部額度來源,供測試以虛擬額度驗證切換).
- **門檻**:任一全帳號視窗(5 小時、7 天)之使用率大於等於門檻即換,**預設 99.5%**(單一模型視窗預設不計,`includeScoped` 才計).
  - **理由(1.0.4,由 100 改為 99.5)**:額度端點之精確值為小數一位,真到 100 時進行中之請求已會被拒;提早 0.5% 換之代價至多 0.5% 週額度.換帳號對新開之 session 與不續接之 `claude -p` 不中斷(見 `sgud/exp/experience.md` 一);已開啟之 session 能否接續取決於環境變數(R12).
- **候選之略過**:`invalid-credentials`(憑證無效,須重新登入)、`login-expired`(登入過期)、`stale`(槽位可能過期,R14)、`unreadable`(槽位內之檔讀不到,R17)、`blocked`(已達門檻帳本),皆不查額度.
- **先復原再判斷**:每次檢查先復原前次換新中斷所留者(`hasLeft`、`settleSlots`,〈R18〉),使用中帳號或候選之槽位可能正是該槽位;等不到槽位鎖者為 `busy`.
- **使用中帳號之槽位讀不到**:切換時無從寫回,必被拒絕,故於查額度之前即拒絕(訊息同〈R17〉),不進切換、不寫切換日誌;常駐者之結果為 `action: 'error'`,命令列(畫面與 `--log`)同一文字只印一次,改變後再印.
- **切換前之查證**(〈R19〉,沿用同一 `funGetQuota`):問不到者為 `action: 'owner-unconfirmed'`,不切換,下次再判;查得使用中之登入屬另一帳號者照常切換,`from` 與 `_rotate.json` 之已達門檻紀錄皆改記實際所屬者(所查之額度為該權杖者),全域設定所記帳號之槽位標記可能過期(〈R14〉);所選即實際所屬者只更正全域設定,為 `changed`(`ALREADY_REASON`).
- **槽位鎖等不到**:切換以 `SLOTS_BUSY` 被拒者(〈R18〉),該次結果為 `action: 'busy'`、`reason` 為 `SLOTS_BUSY_REASON`,下次再判.
- **清單**:`opt.emails` 選用.未給(`undefined`、`null`)時取全部槽位(順序同 `listClaude`,憑證無效者不取),**每次檢查重讀槽位**,其後新登入之帳號自動納入;給了而無效(非陣列、含非 email 項、含沒有槽位者)仍拒;有槽位而憑證無效或讀不到者不算缺漏,於候選略過(一個帳號須處置,不得使整份清單停擺).清單內之 email 依序、重複者只取一次,可給夾名或現在之 email(`targetOf`,〈R19〉);同一帳號有數個槽位者只算一個(`toAccounts`:使用中者取使用中之槽位,其餘取可切換過去者、第一個),換到同一帳號之另一個槽位額度不變.
- **帳號不足**:可用帳號不足 2 個時**不動作**,回傳 `action: 'single'`、`reason`、`accounts`(可用帳號數)與 `slots`(清單之帳號數,未給 `emails` 者為全部槽位數).**可用** = 使用中者(其憑證完整),以及憑證完整、登入未過期且未標記可能過期之槽位;輪換、列表、切換一律以 `countUsable` 計數,兩數不同時訊息一併寫明.此判斷唯一擁有者為 `src/claudeMulti.mjs`(`MIN_ACCOUNTS`、`countUsable`、`isSingle`、`singleReason`),輪換內由 `rotateWith` 於取得清單後、查額度之前判定(故不查額度、不取鎖、不動檔).
- **不動作情形**:前一次切換未完成(`action: 'switch-incomplete'`,先於帳號不足與額度查詢判定,見〈R16〉)、查不到使用中帳號之額度、使用中帳號不在清單、判斷期間已被他方切換者皆不動作.
- **已達門檻帳本**:已達門檻者記於 `_rotate.json` 至其重置時刻,期間不換回;同時只容許一個輪換(`_rotate.lock`).
- **偵測並自動切換**:`startRotateClaude({ intervalMs: 60000, stopAfterSwitch: true, singleton: true })`;`stopAfterSwitch` 於某次檢查為 `switched` 且目標額度已知未達門檻時自動停止(換到額度未知之帳號者不停,待之後某次檢查確認使用中帳號額度已知且未達門檻,或再換到已知者才停);`exhausted` 等其餘結果不停.
- **命令列**(`src/cliRotate.mjs`,進入點 `claudeRotate.mjs`):`--emails`(選用)、`--threshold N`(預設 99.5)、`--interval N`(整數分鐘 1～1440,常駐,一律 singleton)、`--until-switched`(須配 `--interval`)、`--log <檔>`(每行亦追加寫入,逾 1 MB 輪替為 `<檔>.1`,時戳 UTC+8)、`--status`、`--stop`(此二者不可與其他參數並用);不認得之參數(含 `--help`)、缺值、重複、非整數之 `--interval` 一律以離開碼 2 拒絕.常駐於自動停止後印最後一行原因並離開.
- **離開碼**(唯一擁有者 `src/cliCommon.mjs` 之 `EXIT`):`0` 正常、`1` 執行失敗(含單次檢查得 `switch-incomplete`、`owner-unconfirmed`,及 `claudeKeep.mjs` 執行一次而有帳號未成或讀不到)、`2` 參數錯誤、`3` 清單內已無可用帳號、`4` 本機可用帳號不足 2 個、`5` 有帳號須重新登入(`EXIT.relogin`,只有 `claudeKeep.mjs` 執行一次時).
- **列表與切換之配合**:`claudeList.mjs` 標示可切換者(`switchable`:本機至少 2 個帳號且該帳號憑證有效),`--quota`(`withQuota`)另列額度,登入已過期者(access token 剩 60 秒以下;使用中帳號取使用中憑證之期限)標示 `expired` 而不查額度,查詢失敗為 `error`;`claudeSwitch.mjs` 於可用帳號不足 2 個時印說明並以離開碼 4 結束、不切換(例外見〈R16〉之 `isExempt`);切換成功後之觀察讀取失敗只提示,離開碼仍為 0.列表之使用中帳號,其 `accessTokenExpiresInMin`、`refreshTokenExpiresInDays` 取自實際使用中之憑證,不取槽位副本.
- **盤點**:`git grep --untracked -n "countUsable(\|isSingle(" -- src`(命中 9:定義 2、`claudeRotate.mjs` 3〔`emails` 給了而不足 2 個者先判一次〕、`cliList.mjs` 2、`cliSwitch.mjs` 2);`git grep -n "99.5" src/ README.md`(預設門檻站點).

### R7 定時輪換以事件可觀察

- `startRotateClaude` 啟動即檢查一次,其後於前一次結束後隔 `intervalMs` 再查(不重疊);參數於呼叫時解析一次;檢查拋錯不中止計時器.
- 登錄、計時(不重疊)、心跳與停止為 `startLoop`(`src/claudeLoop.mjs`),與維持登入之監看者共用;本函數只提供每次檢查所做之事.
- 每滿 10 分鐘順帶維持各帳號之登入一次(〈R18〉),於該次檢查之結果與自動停止判定之後,不經 `onResult`,另以 `opt.onKeep(k)` 通知(`k` 同 `keepClaude` 之結果;回調拋錯忽略).
- 回傳 `{ stop, done }`:`stop()` 回傳 Promise(等進行中之檢查結束,重複呼叫回傳同一個),`done` 於計時器停止並移除登錄後 resolve 為 `{ reason, n }`;停止原因 `reason`:`manual`(呼叫 `stop`)、`switched`(`stopAfterSwitch` 自動停止)、`requested`(收到停止請求)、`superseded`(登錄被他方接手).
- `opt.onTrace` 依 dspec〈計時器相關函數之觀察回調與測試〉(wsemi `getTrace`、凍結之原始值事件、回調錯誤隔離、`stop` 後無事件).事件:`start`、`check`、`result`、`error`、`keep`(順帶之維持登入已執行,只帶計數)、`heartbeat`(singleton 時)、`wait`、`stop`(最後一個,帶 `reason`).
- 測試以事件同步,不以等待時間判定(唯「停止後無新檢查」之否定斷言以遠大於間隔之時間觀察).

### R9 一台一個監看者

換帳號為整機生效(下一個請求起;對已開啟之互動 session 之影響見 R12),故整機一個監看者即足,多個只會互搶.

- **登錄**:`<slotsRoot>/_watch.json`(`{ pid, mode, threshold, intervalMs, startedAt, heartbeatAt, log }`,不含權杖,寫入原子);識別為 `(pid, startedAt)`;`mode` 為 `until-switched` 或 `forever`.維持登入之監看者(`claudeKeep.mjs --interval`,〈R18〉)以同一機制另用 `_keep.json`、`_keep.stop`、`_keep.lock`(`p.watchName`,`KEEP_WATCH_NAME`),`mode` 為 `keep`、`threshold` 為 `null`;兩者互不為對方之登錄,`getWatchClaude`、`stopWatchClaude` 只管前者.
- **存活**:`isPidAlive(pid)` 且心跳(`heartbeatAt`)未逾 `3 × intervalMs + 60 秒`.存活者在即**同步拋錯**(`err.watcher` 為其登錄);殘留(pid 不存在或心跳逾時)者接手;登錄存在而**無法解析即拋錯**(訊息寫明刪除之條件),不當成沒有、不取其中之 pid.
- **互斥**:登錄之「讀-判斷-寫」以 `_watch.lock`(資料夾鎖,同步 `mkdir` 取得,臨界區內無 `await`)保護;殘留判定 10 秒、**等候上限 15 秒(大於殘留判定)**;殘留者先改名搬走再核對搬走者之修改時間即判定時所見者,不同即放回(兩方同時判定殘留時不誤收他方剛取得之鎖);**釋放前核對修改時間仍為取得時所記者**,不同即不刪(持有逾殘留判定而被他方接手時,不刪他方之鎖;取得時未能查得時間者照刪),查詢或刪除失敗者比照〈R2〉之釋放重試;`EEXIST`、`EPERM`、`EBUSY`、`EACCES` 同視為占用而重試(`isLockBusyCode`,見〈R2〉);**殘留者搬不動**(改名一再失敗,如被防毒或索引暫時占用)時不得空轉:失敗後落到等候上限與每次 10 至 40 毫秒之稍候,逾上限即拋 `lock busy`(mutcheck 發現初版於此無上限、無稍候,見 experience);**不等候即重試者**只有「剛被釋放」與「殘留已搬走」,一次取得合計至多 3 次(`GUARD_QUICK`),其餘每次重試之間皆稍候並受等候上限約束:建立持續得占用類錯誤碼而該資料夾並不存在者(如槽位根不可寫)到期拋 `can not create lock _watch.lock (code X)`;最後一次為「已存在」者拋 `lock busy: _watch.lock`.唯讀之 `getWatchClaude`、`stopWatchClaude` 之讀取不取鎖.
- **心跳**:每次檢查前後,以及等待期間每 `min(intervalMs, 60 秒)`;更新前於鎖內核對登錄仍是自己,**被接手即停止**(reason `superseded`),且檢查開始時之心跳若發現被接手,**該次檢查不再執行**(不得於已停止後仍切換帳號);登錄被刪除時補回自己之登錄;心跳讀寫失敗(如登錄暫時讀不到)留待下次.
- **停止**:`stopWatchClaude` 寫 `<slotsRoot>/_watch.stop`(指名目標之 `pid` 與 `startedAt`),監看者每 `stopPollMs`(預設 2 秒)檢查,**只回應指名自己者**,結束前刪除請求檔並移除登錄;呼叫端輪詢登錄是否移除,逾時(`STOP_WAIT_MS`,預設 120 秒,大於處理一個帳號之最長時間 110 秒〔〈R18〉〕)即撤回請求並回報失敗;監看者正在換新時處理完該帳號才停止,不中斷子行程,故兩個指令之 `--stop` 於開始等候時印出此事與上限(`request` 事件帶 `timeoutMs`).**不殺行程**:殺在換新途中可能使該帳號須重新登入(〈R18〉之(a)),殺在切換中途會使憑證與 `oauthAccount` 不一致,且無從自動還原(切換自己失敗者則會還原,見〈R3〉);此時四個鎖、槽位鎖(〈R18〉)與未完成切換之標記皆留在原位,輪換回 `switch-incomplete` 而不動作,待鎖逾殘留判定(約 1 分鐘)後對同一目標再執行一次 `switchClaude` 即修復(〈R16〉).結果 `state`:`none`、`stopped`、`gone`、`timeout`.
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
| 測試行程內亦不碰真實家目錄(事件類與帳號類) | `npx mocha test/unit-testHome.test.mjs` | 全部 `test/*.test.mjs`(29 個)之第一個 import 皆為 `./tools/testHome.mjs`,且皆不用系統暫存夾 | 行程內呼叫漏給 `eventRoot`、`slotsRoot`、`configDir` 者須落在 `test/_tmp/home-*`;新增測試檔須照做(守門案自動抓出);`testHome.mjs` 只可依賴 Node 內建模組.起因:一案把 `runHook(cfg, env, opt)` 寫成 `runHook(cfg, opt)`,選項落空而用了真實事件根與預設埠 |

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
| 同一帳號之判定、帳號之名稱、全部槽位之讀取 | `src/claudeSlots.mjs`(`accountOf`、`targetOf`、`scanSlots`) |
| 使用中憑證之讀取與所屬帳號之認定、未完成切換之標記 | `src/claudeOwner.mjs` |
| 使用中之登入屬於誰之認定(何時須問、怎麼問、答案之認定) | `src/claudeLiveOwner.mjs`(`identifyLive`、`withAnswer`) |
| 使用中之登入與槽位孰新之判準 | `src/claudeStore.mjs`(`compareCred`) |
| 使用中之登入之存回與備份、認不出者之備份與訊息 | `src/claudeAccounts.mjs`(`settleLive`、`unknownLiveErr`) |
| 監看者之登錄、計時、心跳與停止原因(兩種監看者共用) | `src/claudeLoop.mjs`(`startLoop`) |
| 每月贈送之 API 額度(兩檔之名稱與形狀、推算、下次重置) | `src/claudeCredit.mjs`;顯示文字於 `src/cliCommon.mjs`(`creditText`) |
| 每次輪換檢查所做之事 | `src/claudeRotate.mjs`(`startRotateClaude`) |
| 維持登入之判定、換新與槽位復原 | `src/claudeKeep.mjs` |
| 槽位各檔之寫入、到期與登入新舊之判準 | `src/claudeStore.mjs` |
| 槽位鎖、其等候上限、未完成換新之紀錄與中斷後之復原 | `src/claudeSlotsLock.mjs` |
| 使用中之登入已被清空者之處置文字、等候停止之說明、停止訊號之接收 | `src/cliCommon.mjs` |
| 起外部程式並確認整棵行程樹結束 | `src/execTree.mjs` |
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

### 晚於 1.0.24

逐項見 README〈Breaking changes〉之 After 1.0.24:寫入槽位者新增槽位鎖(`SLOTS_BUSY`,切換與收錄最多多等約 30 秒)、常駐之自動輪換順帶換新沒在使用之帳號、切換只須目標與使用中帳號之槽位可讀(其餘讀不到者改為警告)、停止監看者之預設等候 30 秒改為 120 秒、切換不以舊登入覆寫槽位較新之登入(`slotKept`)、清單內憑證無效者改為略過(`invalid-credentials`)、`listClaude` 之 `relogin` 與 `signedOut`、離開碼 5、`keep` 事件、寫入槽位之前可能連網查證一次(屬另一帳號者四條路徑皆存回實際所屬之槽位,全域設定所記帳號之槽位標記可能過期,收錄其後為 `OWNER_MISMATCH`;槽位所存者較新者一律不覆寫;切換被拒之前即已存回或備份;所屬槽位讀不到、標記可能過期者之處置只有 `claudeLogin`;輪換之 `owner-unconfirmed` 與 `OWNER_UNCONFIRMED`、切換之 `from` 為實際所屬者)、目標槽位沒有可用之帳號資訊(含沒有 email)者拒絕及其訊息、帳號以 `accountUuid` 認定而名稱一律為槽位夾名、全域設定沒有帳號而認不出使用中之登入者另列一列且離開碼 1、槽位三檔之寫入次序、常駐者重複收到停止訊號不中斷;升版前先停止執行中之監看者.

### 1.0.4

- `rotateClaude`、`startRotateClaude`、`claudeRotate.mjs` 之**門檻預設由 100 改為 99.5**(要維持舊行為請明給 `threshold: 100`,見 R6 理由).
- `opt.emails` **改為選用**:未給(`undefined`、`null`)即取全部槽位;先前 `null` 為被拒之無效值,現為「未給」.給了而無效仍拒.
- 有效帳號不足 2 個時,`rotateClaude` 回傳新之 `action: 'single'`(不查額度、不動作;先前無此 action);呼叫端依 `action` 分流者須補此分支.
- `startRotateClaude` 回傳由 `{ stop }` 增為 `{ stop, done }`;`stop` 事件新增 `reason`;新增 `heartbeat` 事件.
- 新增直接依賴 `w-data-csv`(解析 `schtasks` 之 CSV 輸出,R10).
- 新增匯出 `getWatchClaude`、`stopWatchClaude`;`listClaude` 新增 `switchable`、`withQuota`、`funGetQuota`、`quota`、`quotaState`.
- `claudeRotate.mjs`:`--emails` 改為選用;`--interval` 須為 1～1440 之整數分鐘(先前非整數被函數靜默改用預設);新增 `--until-switched`、`--log`、`--status`、`--stop`;離開碼新增 4(帳號不足);常駐一律 singleton.
- 新增 `claudeAutostart.mjs`(Windows).
