# 規則帳本:維持各帳號之登入

本檔為 `rulebook.md` 之分冊(2026-12-30 起,只搬移),總說明與索引見該檔.內文之「本檔」「上節」「下表」等為拆分前之說法,所引之條號與節依索引找到所在之檔.

以下各條原在 〈Claude 多帳號〉 之下.

### R18 維持各帳號之登入

access token 約 8 小時到期.沒在使用之帳號無人換新,其後查不到額度;使用中者由 Claude Code 換新,只寫在它自己之設定資料夾,槽位內者漸舊.`keepClaude` 執行一次即返回,逐帳號處置;一個帳號失敗不影響其他;執行期間之錯誤以結果表達,只有參數無效者 reject.不延長登入期限(約 30 天,到期須重新登入),不代為收錄尚無槽位者.

- **使用中帳號**:兩份使用中之檔皆已靜止者,依〈R19〉之前三步處置(`judgeLive` 先認定屬於誰,才比較與其槽位孰新;`keepLogin` 存回或備份):使用中者較新者存回其槽位(`source: 'keep'`),槽位較新或分不出孰新者不寫(使用中者仍在,切離時才須保住;任一份沒有登入期限而槽位較晚到期者另備份使用中者並警告,〈R19〉);尚無槽位或槽位讀不到者不建立、不重建,備份使用中之憑證.**不得以槽位之期限較晚為由略過認定**:全域設定所記帳號之槽位較晚到期,與使用中之登入是否屬該帳號無關.內容相同者見〈R14〉之〈已核對為最新〉.
- **靜止**(`settlingFile`):憑證檔滿 60 秒(`SETTLE_MS`)未再變動,且讀取前後之修改時間相同;全域設定亦滿 60 秒未再變動,**或**其帳號與使用中帳號之紀錄相同(`isSameId`)而該紀錄之 `at` 已滿 60 秒.理由:登入或切換須改兩份檔,改到一半時憑證與全域設定分屬兩個帳號;而全域設定由 Claude Code 隨時改寫與帳號無關之內容,只看其修改時間者,同時開多個時永遠不靜止.後半[紀錄已滿 60 秒]不可省:剛登入他帳號者,外部切換偵測會先把紀錄改成新帳號,而憑證可能尚未寫入.**尚未靜止者一律先回 `settling`**(不問、不寫、不備份):沒有槽位、槽位根目錄尚不存在、槽位讀不到、與槽位相同等皆於靜止後才回報;使用者可能正在登入,此時指引收錄會收到分屬兩個帳號之兩份檔.登入已不可用(`relogin`)者不受此限,先回報.
- **權杖屬於哪個帳號之查證**:見〈R19〉.查得即全域設定所記者存回其槽位;屬另一帳號者**存回實際所屬帳號之槽位**(`keepLogin`),不算失敗,見〈R19〉;查不到者為 `unconfirmed`,只寫下次再試,離開碼不算失敗,不記日誌.
- **任何指引不得使使用中之登入未經保存即被覆寫**:警告、錯誤訊息、說明文字皆不得叫使用者逕於 Claude Code 重新登入(`/login` 會蓋掉使用中之登入,而它可能是該帳號唯一有效之一份),亦不得稱「不必切換」.要改用其他帳號者一律指向 `claudeSwitch`(先存回或備份),要補收沒有槽位者指向 `claudeLogin`(不動使用中之登入).可叫使用者執行 `/login` 者只有三種:使用中之登入已被清空或已過期;本套件已先備份使用中之憑證(〈R16〉之 `bad` 與〈猜測〉);認不出所屬帳號者,且須先備份使用中之憑證,同一則訊息寫明備份之檔名與先以 `claudeLogin` 為該帳號另存一份(`unknownLiveErr`,四條路徑共用).
- **使用中之登入已被清空**(憑證檔在而沒有完整權杖,即換新被拒):該帳號之結果為 `relogin`.其槽位不再與使用中者相關,照沒在使用者處理(到期者換新,成功與失敗照記日誌);`reason` 與 `slot`(`{ state, reason, switchable }`)依其現況分五種(`goneOf`):可切換過去(`usable`)、可能過期而於到期後自動試換(`stale`)、讀不到(`unreadable`,附檔名)、本次換新未成(`failed`,附原因;仍可切換過去或仍標記可能過期者一併寫明)、亦須重新登入(`relogin`).除 `failed` 外之四種由 `slotStateOf` 一處判定,`listClaude` 與可否切換之判準(`canSwitchTo`)共用.`listClaude` 於該列帶 `signedOut: true` 與 `slotState`,`active` 為 `false`,`switchable` 依槽位本身;兩個指令之文字由 `signedOutText` 一處產生.
- **憑證不帶 `accountUuid` 者另以登入期限認帳號**:換新不改變登入期限(`refreshTokenExpiresAt`),故與他槽位相差 60 秒以內(`SAME_LOGIN_MS`)者,全域設定之 email 即不足採,先查證(〈R19〉),不逕判為他帳號:兩個帳號先後於一分鐘內登入者亦如此.與他槽位之 refresh token 相同者不必查即知屬該帳號(〈R16〉之 `findOwner`).
- **沒在使用之帳號**:access token 已到期(`isExpired`,與 `listClaude` 之 `expired` 同一判準:剩 60 秒以下)而登入未過期者,含標記「可能過期」者,以槽位為 `CLAUDE_CONFIG_DIR` 執行 `claude mcp list`.尚未到期者 Claude Code 不換新,故不試.
- **同一份登入只可由一處換新**:換新後舊 refresh token 立即作廢.下列皆不換新(`in-use`):使用中憑證屬該槽位之帳號(識別、refresh token 或登入期限);兩份使用中之檔屬不同帳號時所牽涉之兩個帳號;沒有憑證檔而全域設定仍記之帳號;共用同一槽位根之其他設定資料夾正在使用者(依 `_active.json` 逐筆讀其現行憑證,已登出或不存在者不算,讀不到者以紀錄為準);正由另一行程借用者(`IN_USE.borrowed`,〈R21〉;晚於 1.0.28).兩槽位存有同一份者皆不換新(`failed`),以 `credOf` 比對,含 `.claude.json` 或 `meta.json` 讀不到而憑證檔可讀之槽位.有憑證而全然無從辨認屬於誰(全域設定沒有帳號,憑證又沒有識別與登入期限可與各槽位相較),或使用中之檔尚未靜止等而未能判定者(`isBlind`):換新任一槽位皆可能使使用中者作廢,故一律不換新、不記為已核對,而**其餘帳號照常列出**(原應換新或記下者為 `in-use`,`IN_USE.unsure`;其他狀態照原判定),不得整次以錯誤結束(晚於 1.0.27;以前 `accounts` 為空).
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
- **盤點**:`git grep --untracked -n -E "withSlotsLock\(|acquireSlotsLock\(" -- src`(使用點 6:`saveLogin`、`captureClaude`、`switchClaude`、`renewSlot`、`saveActive`,即寫入槽位之全部入口,與 `borrow`〔只登記借用,不寫槽位,〈R21〉〕;另 `settleSlots` 1,只為復原);`git grep --untracked -n -E "settleSlots\(|recoverSlots\(" -- src`(`settleSlots` 之呼叫 4:`keepWith`、`switchClaude`、`rotateWith`、`openClaudeIdle`;`recoverSlots` 之呼叫 2:兩種取鎖函數各 1);`git grep --untracked -n -E "writeSlot\(|writeSlotProfile\(|writeSlotMeta\(" -- src`(寫入點皆在上列寫入槽位之五者與復原〔`restoreProfile`〕之內;標記可能過期者另只改 `meta.json`,〈R14〉);`git grep --untracked -n "onStopSignals(" -- src`(呼叫 3:`cliKeep.mjs` 2、`cliRotate.mjs` 1),`git grep --untracked -n "process.once(" -- src`(只在 `cliEvent.mjs`,事件類,不涉換新);`git grep --untracked -n "'mcp', 'list'" -- src`(1);`git grep --untracked -n -E "isExpired\(|needsLogin\(|isSlotNewer\(" -- src`(`isExpired` 3:`listClaude`、`judgeIdle`、`askSlot`;`needsLogin` 4、`isSlotNewer` 1,於 `compareCred`);`git grep --untracked -n -E "slotStateOf\(|canSwitchTo\(" -- src`(`slotStateOf` 之呼叫 4:`canSwitchTo`、`listClaude`、`ofOther`、`goneOf`;`canSwitchTo` 4:`listClaude`、`toAccounts`、`rotateWith`、`look`〔〈R21〉〕).測試 `test/unit-claudeKeep.test.mjs`(132 案)、`test/unit-cliKeep.test.mjs`(35 案;只有 1 案用真實之行程清單,其餘注入,以免隨機器負載而慢);`claude` 執行檔以 `test/tools/claudeStub.mjs` 之替身代替.
