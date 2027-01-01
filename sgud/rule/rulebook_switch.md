# 規則帳本:帳號類目錄鎖、切換與外部切換偵測

本檔為 `rulebook.md` 之分冊(2026-12-30 起,只搬移),總說明與索引見該檔.內文之「本檔」「上節」「下表」等為拆分前之說法,所引之條號與節依索引找到所在之檔.

以下各條原在 〈Claude 多帳號〉 之下.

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
- **盤點**:`git grep --untracked -n "chkHeld(" -- src`(呼叫 28 處:`claudeIdle.mjs` 1〔`borrow` 登記之前,〈R21〉〕、`claudeStore.mjs` 4〔`writeSlot`:開始時、移走舊憑證之後、其後兩檔之前〕、`claudeAccounts.mjs` 9〔`settleLive` 與 `saveLogin` 之覆寫前備份,與寫回槽位以外之各呼叫點〕、`claudeKeep.mjs` 11〔`renewSlot` 及其所用者 9,標記全域設定所記帳號之槽位、記下「已核對為最新」各 1〕、`claudeSlotsLock.mjs` 1〔`removeExtras`〕、`claudeCredit.mjs` 2〔改寫設定、附加花費〕;另 2 處為說明);`git grep --untracked -n -E "rmSync|renameSync" -- src/dirLock.mjs`(刪除只有 `removeMoved` 與 `release`);`git grep --untracked -n "isLockBusyCode(" -- src`(命中 6:`dirLock.mjs` 之建立與查詢、`claudeWatch.mjs` 之建立、接手與寫入登錄、`claudeStore.mjs` 之 `appendLine`),`git grep --untracked -n "'EPERM'" -- 'src/claude*.mjs' src/dirLock.mjs`(只有 `isLockBusyCode` 之定義);`git grep --untracked -n "lockNotes(" -- src`(呼叫 11,在 10 行:`claudeAccounts.mjs` 5、`claudeActive.mjs` 2、`claudeKeep.mjs` 2、`claudeRotate.mjs` 1、`claudeSlotsLock.mjs` 1;每個 `withDirLocks`、`withSlotsLock`、`acquireSlotsLock` 之使用點皆有,唯 `claudeCredit.mjs` 刻意不用:回傳沒有 `warnings`,留下之鎖於 10 秒後由下一次寫入接手).測試 `test/unit-dirLock.test.mjs`(25 案)、`test/unit-switchClaude.test.mjs`.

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
- **盤點**:`git grep --untracked -n -E "detectSwitch\(|detectExternal\(|recordSwitch\(|markLeft\(|noteLeft\(|isStale\(" -- src`(偵測站點:`claudeAccounts.mjs` 之 `detectLive`〔`detectExternal` 與 `switchClaude` 共用〕與 `finishActive`;`detectExternal` 之呼叫者為 `captureClaude`、`listClaude`、`claudeRotate.mjs` 之 `rotateWith`、`claudeKeep.mjs` 之 `keepWith`、`claudeIdle.mjs` 之 `openClaudeIdle`;`markLeft` 之呼叫 2:`switchClaude`、`noteLeft`,後者之呼叫 2:`captureLive`、`keepLogin`;`git grep --untracked -n "isVerified(" -- src` 為 2 處:〔不標記〕之判定與〔已核對為最新〕之判定;`isStale` 之使用者:`listClaude`、`slotStateOf`、`switchClaude`、`needsLeft`、`rotate` 候選迴圈、`claudeKeep.mjs` 6 處,另 `startRotateClaude` 首次檢查以 `.some(isStale)` 使用).
