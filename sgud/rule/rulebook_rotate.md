# 規則帳本:自動輪換、監看者、開機監看與贈送額度

本檔為 `rulebook.md` 之分冊(2026-12-30 起,只搬移),總說明與索引見該檔.內文之「本檔」「上節」「下表」等為拆分前之說法,所引之條號與節依索引找到所在之檔.

以下各條原在 〈Claude 多帳號〉 之下.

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
  - **理由(1.0.4,由 100 改為 99.5)**:額度端點之精確值為小數一位,真到 100 時進行中之請求已會被拒;提早 0.5% 換之代價至多 0.5% 週額度.換帳號對新開之 session 與不續接之 `claude -p` 不中斷(見 `sgud/exp/experience_switch.md` 一);已開啟之 session 能否接續取決於環境變數(R12).
- **候選之略過**:`invalid-credentials`(憑證無效,須重新登入)、`login-expired`(登入過期)、`stale`(槽位可能過期,R14)、`unreadable`(槽位內之檔讀不到,R17)、`borrowed`(正由另一行程借用,R21)、`blocked`(已達門檻帳本),皆不查額度.判斷之後才標記可能過期或才借出者,由 `switchClaude` 拒絕(`SLOT_STALE`、`ACCOUNT_BORROWED`),記於該次之快照後重新挑選:每次至少少一個候選,故必結束.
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
- 回傳 `{ stop, done }`:`stop()` 回傳 Promise(等進行中之檢查結束),**停止只執行一次**:`stop` 事件只發一次,原因以第一次呼叫者為準,其後之呼叫(含於 `stop` 事件之回調內)皆回傳同一個 Promise;發出事件前計時已停、`isStopped()` 已為 true,不論其後成敗皆移除登錄並使 `done` 落定.`done` 於計時器停止並移除登錄後 resolve 為 `{ reason, n }`;停止原因 `reason`:`manual`(呼叫 `stop`)、`switched`(`stopAfterSwitch` 自動停止)、`requested`(收到停止請求)、`superseded`(登錄被他方接手).
- `opt.onTrace` 依 dspec〈計時器相關函數之觀察回調與測試〉(wsemi `getTrace`、凍結之原始值事件、回調錯誤隔離、`stop` 後無事件).事件:`start`、`check`、`result`、`error`、`keep`(順帶之維持登入已執行,只帶計數)、`heartbeat`(singleton 時)、`wait`、`stop`(最後一個,帶 `reason`).
- 測試以事件同步,不以等待時間判定(唯「停止後無新檢查」之否定斷言以遠大於間隔之時間觀察).停止之同步重入、重複呼叫、非同步失敗、同步拋錯各有一案,`startRotateClaude` 與維持登入之常駐各有一案重入:`test/unit-claudeLoop.test.mjs`.
- **盤點**:`git grep --untracked -n "startLoop(" -- src`(命中 3:定義 1、`claudeKeep` 1、`claudeRotate` 1);`git grep --untracked -n "trace('stop'" -- src/claudeLoop.mjs`(命中 1).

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
- **XML 形狀**(skill role-handler-for-schedule-windows 型態 B 常駐):動作為以 node 執行 `claudeRotate.mjs --interval N --threshold T --log <slotsRoot>/_watch.log`;`ExecutionTimeLimit` 為 `PT0S`、`MultipleInstancesPolicy` 為 `IgnoreNew`;觸發為 `BootTrigger` 加每 10 分鐘之 `TimeTrigger`(心跳,已有監看者時新起者立即離開,見 R9);`LogonType` 為 `S4U`(session 0,無視窗,不需密碼),`UserId` 為 `whoami.exe /user` 取得之 SID;檔案編碼 UTF-16LE 含 BOM.任務名 `w-manage-ai claude watch`.填入之值一律經 `escXml`(wsemi `htmlEncode`,`onlySymbols`)跳脫為數字參照;不用具名參照:反引號之具名參照 `&grave;` 不在 XML 預定義之五種內,整份 XML 即不合法.
- **查詢**:`schtasks /query /tn <任務名> /fo csv /v /nh`,輸出為系統碼頁(繁中 Windows 為 cp950),以自動偵測解碼;一列 CSV(解析交自有套件 w-data-csv 之 `parseCsv`,不自寫,依全域「自寫通用函數前先查既有」),欄位依位置取(第 3 欄下次執行、第 4 欄狀態、第 6 欄上次執行、第 7 欄上次結果;上次結果為有號十進位,另以十六進位顯示).**不用 `/fo list`**:其輸出於欄位前另有空行與「資料夾:」標頭列,依行位置取會整體錯位(2026-12-13 實機驗收所見:下次執行被解成工作名稱;單元測試之假資料未含該標頭列而未察覺——解析器之測試須含真實擷取之輸出,見 `test/unit-claudeAutostart.test.mjs` 之 `realRow`、`realList`).查無者回報未註冊並附 `schtasks` 之原文(實測:「錯誤: 系統找不到指定的檔案。」,經 cp950 正確解碼).
- **不適用**:非 Windows 平台以離開碼 1 說明結束.
- **盤點**:`git grep -n -E "schtasks (/create|/delete)" src/`(僅應出現在印給使用者之指令字串,不得有以 `spawn`/`exec` 執行者).
