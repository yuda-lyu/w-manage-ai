# 狀態

本檔記當前已開發功能之最新狀態(現況),藍圖見 `sgud/rule/rulebook.md`.

## Claude 多帳號(package.json 1.0.7;切換日誌與切換後提示〔R11、R12〕已開發,待使用者發布)

| 功能 | 進入點 | 狀態 | 規則 |
|---|---|---|---|
| 以官方流程登入帳號並存槽位 | `claudeLogin.mjs [email]`、`loginClaude(opt)` | 完成,真實登入實測通過(2026-12-12);互動登入無 mocha 測試,登入子行程之環境變數清除與登入前之讀取檢查有 `test/unit-loginClaude.test.mjs` 5 案(以替身行程執行) | R1、R4、R5、R8、R17 |
| 收錄目前使用中之帳號 | `claudeCapture.mjs`、`captureClaude(opt)` | 完成,真實收錄實測通過;沒有未完成之切換者不讀其他槽位,可用以重建毀損之槽位;覆寫槽位前先備份其原有之憑證(與使用中者不同時,檔名 `replaced-credentials.json`,不與猜測警告所指者共用份數;晚於 1.0.23);有者憑證所屬帳號之認定同切換,讀不到之槽位略過並警告;回傳帶 `warnings`(晚於 1.0.23);`test/unit-switchClaude.test.mjs`、`test/unit-claudeOwner.test.mjs`、`test/unit-slotFiles.test.mjs` | R3、R4、R16、R17 |
| 列出槽位(可切換標示、額度) | `claudeList.mjs [--quota]`、`listClaude(opt)`(`switchable`、`withQuota`、`funGetQuota`) | 完成;`test/unit-listClaude.test.mjs` 24 案、`test/unit-cliClaude.test.mjs`;使用中帳號之剩餘時間取自使用中之憑證;可用帳號不足 2 個時印說明(槽位數與可用數);晚於 1.0.23:槽位內之檔讀不到、毀損或內容不是物件者,該列標讀不到(`unreadable`)而其餘照常,`test/unit-slotFiles.test.mjs` 14 案 | R4、R6、R8、R17 |
| 依 email 切換使用中帳號 | `claudeSwitch.mjs <email>`、`switchClaude(email, opt)` | 完成,`test/unit-switchClaude.test.mjs` 34 案(假憑證,含鎖占用、殘留鎖、等鎖、expectFrom、切換中途失敗之還原與重試、回讀核對失敗);晚於 1.0.23:備份與產生新內容先於寫入憑證、寫入全域設定失敗即還原使用中憑證(還原亦失敗者 `SWITCH_INCOMPLETE`)、目標即使用中帳號時補寫不符之 `oauthAccount`、各步寫入前當場核對鎖(`LOCK_LOST`)、釋放鎖時短暫重試而留下者於 `warnings` 註明、使用中帳號之紀錄先於回讀更新(讀不到者 `SWITCH_UNVERIFIED`)、全域設定不是物件者、使用中帳號之紀錄存在而讀不到者以固定訊息拒絕;可用帳號不足 2 個時說明並以離開碼 4 結束,前一次切換未完成者除外(照常切換,使其在命令列即可了結)(`test/unit-cliClaude.test.mjs`);切換成功後之觀察讀取失敗只提示,離開碼仍為 0;VS Code 對話中途換帳號實測通過(2026-12-12,見下) | R1～R4、R8;細則〈R2〉〈R3〉 |
| 未完成切換之標記與使用中憑證之認定(晚於 1.0.23) | `src/claudeOwner.mjs`;標記 `<slotsRoot>/_switching-<雜湊>.json`;`switchClaude`、`captureClaude`、`listClaude`、`getActiveClaude`、`rotateClaude`、`startRotateClaude` | 完成,`test/unit-claudeOwner.test.mjs` 60 案(假憑證,含子行程於寫入憑證之前與兩份檔之間強制結束);標記分兩階段(`wrote`),刪不掉者以使用中帳號紀錄之識別(標記之 `record`,不比時刻)判定已了結而作廢;切換失敗已還原而標記移除不了者改回 `wrote: false`;收錄所發之警告寫明須先切換一次;未完成時自動輪換回 `switch-incomplete` 而不動作,標記毀損或讀不到者備份兩份憑證後拒絕切換與收錄(`SWITCH_MARKER_UNREADABLE`),訊息依序寫明重新登入、處置前次目標帳號之槽位、最後才刪除標記並重試 | R16 |
| 依額度輪換一次 | `claudeRotate.mjs [--emails …] [--threshold N]`、`rotateClaude(opt)` | 完成,`test/unit-claudeRotate.test.mjs` 33 案(假憑證、注入額度;含 `emails` 未給、`single`);門檻預設 99.5 | R6、R8 |
| 常駐定時輪換、偵測並自動切換 | `claudeRotate.mjs --interval N [--until-switched] [--log 檔]`、`startRotateClaude(opt)`(`stopAfterSwitch`、`singleton`、`stopPollMs`、`logPath`;回傳 `{ stop, done }`) | 完成,`test/unit-startRotateClaude.test.mjs` 19 案(以 onTrace 事件同步);真實帳號驗收(2026-12-13,1.0.3):注入主帳號虛擬 100%,計時器首次檢查即切至第二帳號 | R6、R7、R8 |
| 一台一個監看者 | `getWatchClaude(opt)`、`stopWatchClaude(opt)`、`claudeRotate.mjs --status`、`--stop`;登錄 `<slotsRoot>/_watch.json` | 完成,`test/unit-watchClaude.test.mjs` 69 案(含真實雙行程同時起跑、被接手即停、停止請求、殘留鎖;檔案系統錯誤與固定時鐘之界線案);`test/unit-cliClaude.test.mjs` 85 案(含以假家目錄起真實 CLI) | R9 |
| 開機常駐監看(選配) | `claudeAutostart.mjs --xml <檔> [--threshold N] [--interval N]`、`--status`、`--remove`(Windows) | 完成,`test/unit-claudeAutostart.test.mjs` 42 案(XML 逐元素、編碼、SID 與 schtasks csv 輸出解析〔含真實擷取之夾具〕、CLI);**只產 XML、印指令、唯讀查詢,不自行註冊或刪除**;尚未由使用者註冊,故開機自動啟動之實際行為未驗 | R10 |
| 切換步驟日誌 | `switchClaude` 內;`<slotsRoot>/_switch.log`、`opt.switchLog`(路徑或 `false`)、`opt.trigger`、`opt.claudeExe` | 完成(`src/claudeSwitchLog.mjs`),`test/unit-switchLog.test.mjs` 55 案(步驟行、各類未切換與失敗、觸發來源、版本取得與上限、輪替、寫入失敗、哨兵假權杖不入日誌);命令列無路徑旗標 | R11 |
| 切換後之提示(已開啟之 session 能否接續依 `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG`;附本行程所見之值;晚於 1.0.12) | `claudeSwitch.mjs`、`claudeRotate.mjs` 之輸出與切換日誌,文字由 `getSessionHint(env)` 一處產生 | 完成,`test/unit-switchLog.test.mjs`、`test/unit-cliClaude.test.mjs`;僅實際切換後印 | R12 |
| 偵測未經本套件之帳號切換並標記槽位「可能過期」(晚於 1.0.12) | `claudeList`、`claudeSwitch`、`claudeRotate`、`claudeCapture`(`src/claudeActive.mjs`;紀錄 `<slotsRoot>/_active.json`) | 完成,`test/unit-claudeActive.test.mjs` 30 案(替身設定夾與槽位夾);前一次切換未完成而以第三個帳號重新登入者,標記該次切換之目標帳號(晚於 1.0.23,`test/unit-claudeOwner.test.mjs`);真實帳號與真實外部切換未實測 | R14 |

- 帳號類測試 495 案(各檔:claudeActive 30、claudeAutostart 42、claudeOwner 60、claudeRotate 33、cliClaude 85、dirLock 25、listClaude 24、loginClaude 5、slotFiles 14、startRotateClaude 19、switchClaude 34、switchLog 55、watchClaude 69),假憑證、注入額度,不連網;含真實子行程者以假家目錄(`USERPROFILE`、`HOME`、`CLAUDE_CONFIG_DIR`)隔離,不碰真實帳號.
- 測試行程本身之家目錄防護:各 `test/*.test.mjs` 之第一個 import 為 `./tools/testHome.mjs`,於受測模組載入前把 `USERPROFILE`、`HOME`、`APPDATA`、`LOCALAPPDATA` 指向本行程專用之 `test/_tmp/home-*`,移除 `CLAUDE_CONFIG_DIR`,並自 PATH 移除位於真實家目錄之下者(只比對路徑,不列舉其內容)與含 `claude` 執行檔之資料夾(未給 `claudeExe` 之切換會以它取版本),故行程內呼叫漏給 `eventRoot`、`slotsRoot`、`configDir` 者落在假家目錄(無中樞權杖、無帳號資料),碰不到真實事件根、`~/.claude` 與槽位;守門 `test/unit-testHome.test.mjs`(6 案,含各測試檔不用系統暫存夾).全套 `npm test` 共 756 案(帳號 493、事件 254、家目錄守門 6、夾具取埠 3,見下〈測試之跑法〉).
- 槽位位置:`%USERPROFILE%\.w-manage-ai\claude\<email>\`(`.credentials.json` 原文、`.claude.json` 只含 `oauthAccount`、`meta.json`);備份於 `_backup\`,四類各留 5 份(剛寫入者一定保留),不分帳號:全域設定(`claude.json`);未完成之切換只憑標記或全域設定之 email 認定時,及標記毀損而拒絕之前之使用中憑證(`credentials.json`)與槽位原有之憑證(`slot-credentials.json`);收錄覆寫槽位之前其原有之憑證(`replaced-credentials.json`),後三類含權杖;使用中帳號之紀錄 `_active.json`、未完成切換之標記 `_switching-<雜湊>.json`;輪換帳本 `_rotate.json`、輪換鎖 `_rotate.lock`;監看登錄 `_watch.json`、停止請求 `_watch.stop`、登錄互斥 `_watch.lock`;開機監看之預設 log `_watch.log`(由 `claudeAutostart.mjs` 之 XML 指定).
- 已知缺口:①Claude Code 2.1.346 之 `.storage-write.lock` 位置與參數未實測(現取 `<configDir>/.storage-write.lock`);②`startRotateClaude` 之系統錯誤摘要分支(`errResult` 之 `syscall`)無測試;③開機自動執行已提供 XML 產製與唯讀查詢,但註冊須管理員,由使用者執行,開機觸發與心跳之實機行為未驗;④`SIGINT`、`SIGTERM` 之處理於 Windows 無法測試;⑤被他方接手之監看者,進行中之那一次檢查無法中止(R9 已知限制);⑥提示所述「2.1.347 起 VS Code 改為詢問」未經本套件實測;⑦切換日誌之版本若走 `claude --version`(執行檔非 VS Code 外掛內附時),於取鎖前最多多等 5 秒(實測約 40 毫秒);⑧切換日誌不記參數不合法而於動作前拒收之呼叫,亦不記帳號不足 2 個而未呼叫 `switchClaude` 之情形(命令列與輪換另有輸出);⑨前一次切換未完成時自動輪換不修復,須手動切換一次;憑證不帶 `accountUuid` 而權杖已換發者只能憑標記或全域設定之 email 認定,恰於此時重新登入者可能存進錯的槽位(兩份憑證皆有備份與警告);⑩`captureClaude` 寫槽位不持 Claude Code 之鎖;⑪未完成之切換於目標帳號使用過後改以先前帳號重新登入(全域設定之帳號仍為原帳號)者,目標帳號之槽位不標記可能過期;⑫取鎖時建立成功而隨即查詢失敗者,以錯誤結束並留下該鎖,至殘留判定為止;⑬其他槽位毀損時切換與輪換仍拒絕,訊息只帶檔名,須以列表查出是哪個槽位;⑭系統時鐘回調期間,先前帳號之槽位可能多標一次過期(以時刻判斷寫回之先後;保守方向,重新登入或收錄即清除);⑮標記未了結期間每次換發即收錄者,每次皆為猜測而各備份一次(各有警告),逾 5 次即擠掉最早者;時鐘回調期間連續備份者,只保證最後一次寫入者留下.
- 帳號類各目錄鎖(`src/dirLock.mjs`):殘留鎖先改名搬走、核對後才刪(晚於 1.0.23),搬不走者計入嘗試次數並照一般等待,用盡時拋 `can not remove stale lock <名> (code X)`;建立或查詢得 `EPERM`、`EACCES`、`EBUSY` 者視為占用而重試;寫入前以 `chkHeld` 當場核對並更新時間,單次查詢或更新失敗只於 1 秒後再試,鎖不見、已是他方所設,或連續失敗達殘留判定才算失去;釋放時當場核對,仍為自己者即刪除,查詢或刪除失敗者短暫重試,仍留下者於 `warnings` 註明鎖名.監看登錄之互斥(`_watch.lock`)之取得受等候上限約束(含槽位根不可寫者),釋放亦短暫重試.
- VS Code 對話中途換帳號之實測(2026-12-12,外掛 2.1.346,於對話閒置時切換):行程與 session 不變,對話紀錄接續同一檔;切換後第一個請求起,對話紀錄內每筆請求之帳號指紋即改為目標帳號;系統提示與工具不變而快取重建一次(約 24 萬 token);`oauthAccount` 未被改回.本次目標恰為該 session 之建立帳號(`session-owner`),故「This session belongs to another account」詢問框之反應不在本次涵蓋.**換到非建立帳號者,自 2.1.346 起該 session 不能接續**(2026-12-16 查證,見經驗 §三);「行程與 session 不變、接續同一檔」之結果僅適用於換回建立帳號或 2.1.345 以前.

## 事件通知(本機;package.json 版本未動,待使用者發布;新增依賴 `w-pubsub`)

本機事件中樞、發布、接收與 Claude Code Stop hook 叫醒;規則 R13(`sgud/rule/rulebook.md`),使用說明見 README〈事件通知(本機)〉.與 Claude 多帳號互不相干(不讀寫憑證、槽位).

| 功能 | 進入點 | 狀態 | 規則 |
|---|---|---|---|
| 事件中樞(只綁 127.0.0.1、token、單例、排程事件存檔與重載;`--ensure` 以 detached 啟動並等到可連) | `eventHub.mjs [--ensure] [--port N] [--event-root 夾]`、`startEventHub`、`ensureEventHub` | 完成,`test/unit-eventHub.test.mjs`(真實中樞於自動選取之空閒埠)、`test/unit-eventCli.test.mjs`(`--ensure` 之命令列) | R13 |
| 排程檔 `timers.json` 毀損、讀不到、條目不合格之處置(晚於 1.0.20):毀損者改名保留後以空排程啟動,讀不到者重試約 2.5 秒後不啟動,不合格條目略過且於下次存檔前保留原檔;保留檔於 `--ensure` 之 stderr 與 `keptTimers` 提示 | `src/eventTimers.mjs` | 完成,`test/unit-eventTimers.test.mjs`(含他行程不共用地持檔);命令列無純查詢之狀態旗標(待裁示) | R15 |
| 事件類讀檔分「不存在、毀損、讀不到」三種狀態,逐站定值(晚於 1.0.20) | `readJsonState`、`readJsonRetry`、`readTokenState`(`src/eventCommon.mjs`) | 完成,`test/unit-eventIo.test.mjs`;站點表見 R15 | R15 |
| 發布(QoS 1、PUBACK 後才算送出、5 秒逾時不重試;`--at`、`--after-min` 排程) | `eventSend.mjs --target <名|_all> --type <類型> …`、`eventSend` | 完成,`unit-eventHub`、`unit-eventCli`(含內容 16384 位元組邊界) | R13 |
| 接收與收件匣(固定 clientId 持久 session、二段確認、去重) | `openReceiver`(`src/eventReceiver.mjs`)、`src/eventInbox.mjs` | 完成,`unit-eventInbox`(43)、`unit-eventIo`、`unit-eventHub` | R13 |
| 等候(逾時 3、對象已有接收端 4、對象屬他專案 5)、串流、確認 | `eventWait.mjs`、`eventStream.mjs`、`eventAck.mjs` | 完成,`unit-eventHub`、`unit-eventCli`、`unit-eventOwner`(子行程流程);`eventStream` 未以真實 `Monitor` 實測 | R13 |
| 對象名綁定專案、釋放(`--close-target`)(晚於 1.0.12) | `src/eventOwner.mjs`;各接收端之 `--owner`、`CLAUDE_PROJECT_DIR`、hook 之 `cwd` | 完成,`unit-eventOwner` | R13 |
| 交接(`--handover`)(晚於 1.0.12) | `eventWait`、`eventStream`、`eventWait --hook` | 完成,`unit-eventOwner`;舊版持有者不認得交接請求 | R13 |
| 中樞代收首次訂閱前之事件(晚於 1.0.12;執行中之舊版中樞須重啟) | `src/eventHub.mjs` | 完成,`unit-eventOwner`;只代收指定對象者,不含 `_all` | R13 |
| Stop hook 叫醒 | `eventWait.mjs --hook`、`eventHookConfig.mjs`(只印設定片段,不寫設定檔) | 完成,`unit-eventCli`(非互動略過、互動叫醒、提醒間隔、同對象、中樞不可連叫醒一次)、`unit-eventHook`(設定片段與摘要之純函式);**真實 Claude Code 實測見下** | R13 |

- 事件類測試 254 案(`unit-eventInbox` 43、`unit-eventHook` 11〔純函式〕、`unit-eventHub` 33、`unit-eventCli` 34、`unit-eventOwner` 37、`unit-eventArgs` 16〔參數與字串〕、`unit-eventIo` 57〔讀寫失敗〕、`unit-eventTimers` 23〔排程檔與中樞啟動〕),除純函式與注入讀寫失敗之案外皆為真實中樞行程與真實命令列子行程,事件根在 `test/_tmp/` 之暫存假家目錄,不用預設埠 8717 與 8899、不碰真實 `~/.w-manage-ai/event`.另以真實命令列、隔離中樞與兩個暫存專案資料夾走過四個情境(2026-12-18):同專案接手與他專案被拒(5)、交接(舊持有者約 3 秒自行結束)、首次訂閱前發布之事件收得到、非擁有者釋放被拒而擁有者釋放後他專案可用.
- **真實 Claude Code 叫醒實測**(2026-12-17,Claude Code 2.1.351、`--model haiku`、Windows ConPTY 互動 session,設定片段由 `eventHookConfig.mjs` 產出):①互動 session 閒置時 `eventSend` → hook 叫醒,Claude 於約 5 秒內讀到事件內容(以系統提醒呈現「Stop hook feedback」);②`claude -p`(繼承環境與乾淨環境各一)預排事件:hook 於數秒內離開碼 0、不取鎖、不記通知時間、不叫醒,事件仍留在收件匣供其後之接收端取得;③連續 11 輪事件皆叫醒(延遲 1.8～5 秒、無權限提示,整段約 143 秒,12 次請求、約 2.2k 輸出 token),未見連續叫醒之上限.驅動腳本含本機路徑,不入庫.
- 已知缺口:見 R13〈已知限制〉(中樞尚未執行時發布之事件與 `_all` 廣播不代收、孤兒 hook 持鎖至逾時、VS Code 外掛內互動判定與 `eventStream` 於真實 `Monitor` 未測、回合進行中事件抵達時之行為未測、中樞在執行而 `token` 檔遺失或毀損時新行程先寫新 token 後才因埠被占用而結束〔限制 8,程式未改,待裁示〕、舊版持有者不理交接請求、專案資料夾改名視為另一專案).
- 預建 bundle:事件函式不在 `WManageAi.mjs` 與 `dist/`(bundle 將由 165 KB 增至 772 KB 且載入失敗),`dist/` 未重建;由 `w-manage-ai/src/WManageAiEvent.mjs` 匯入.新增依賴 `w-pubsub`(79 個套件、node_modules 約增 21 MB).
- 已知缺口(上游,晚於 1.0.16 查明,未修):中樞在用戶端剛訂閱完即停止(`stop()`)時,aedes 對保留訊息之讀取若仍在進行,行程會拋出未捕捉之 `LEVEL_DATABASE_NOT_OPEN`(中樞行程或呼叫 `startEventHub(...).stop()` 之行程因此異常結束).成因在 aedes 之訂閱處理與 `w-pubsub` 之 `WPubsubServer.clear()`,待 `w-pubsub` 修正,本套件未在本地繞道(見 `sgud/feedback/feedback.md`、經驗 §八).

## 測試之跑法(晚於 1.0.16)

| 事項 | 狀態 | 對應 |
|---|---|---|
| `npm test` 之指令 | 跨套件之限定字串,本套件不另加旗標 | `package.json` |
| 全套輸出中途截斷、無 `N passing` 而離開碼 0(高負載下曾發生) | 成因在 `w-pubsub`／`aedes`(上節〈事件通知〉之已知缺口)與 mocha 行程池(閒置之 worker 異常結束後收尾不了結);防線由主控之跟跑工具提供(連動跟跑判失敗、安靜執行器提出警告).直接跑 `npm test` 者不能只看離開碼,須看有無 `N passing` | 經驗 §八 |
| 起中樞之測試取埠被搶走即換埠重試 | 完成:`fx.startHub()` 未指定埠者最多試 5 個,只對「已被占用」重試;指定埠者不換埠 | `test/tools/eventFixture.mjs`、`test/unit-eventFixture.test.mjs`(3 案) |

- 未處理:自行先取埠再交給子行程之案(`ensureEventHub`、命令列起中樞)仍有「取埠到綁定」之空窗(未觀測到發生).

## 驗證紀錄(Claude 多帳號,1.0.4 開發時;事件通知之驗證見上節)

- 備份內容相同者改為重寫一份並刪去舊者、失敗時之錯誤附先前之警告(`err.warnings`)而命令列一併印出(2026-12-24,晚於 1.0.23):受影響之 4 檔(claudeOwner 60、slotFiles 14、cliClaude 85、switchClaude 34)皆綠;新增與改寫之案於改前之 `src` 轉紅.
- 標記毀損之處置次序、收錄前備份之檔名、刪舊時排除剛寫入者、留標記時讀不到紀錄即拒絕、第三種可能之舊權杖、命令列之帳號數限制(2026-12-24,晚於 1.0.23):帳號類 13 檔(493 案)與家目錄守門(6 案)各跑一次皆綠;事件類 254 案與夾具 3 案未跑(未改其程式),全套未連跑;自訂變異 17 項全數轉紅;新增與改寫之案於改前之程式轉紅.標記毀損後照訊息所寫逐步處置之走查(七種中斷與其間外部登入之狀態、憑證帶與不帶 `accountUuid`、重試之目標、重新登入之帳號、處置方式與次序之組合,共 376 格):改前依原訊息之次序有 20 格不符(皆為重試時切往前次切換之目標帳號),改後依新次序 0 格.十四種中斷或失敗點之矩陣 3024 格逐格與改前比對,無一格不同.真實帳號未實測.
- 收錄所發警告之處置、還原後標記移除不了、以紀錄識別判定已了結、標記毀損之處置、收錄前備份(2026-12-24,晚於 1.0.23):帳號類 11 檔(415 案)與家目錄守門(6 案)皆綠,其餘 2 檔(目錄鎖 25 案、開機監看 42 案,不涉改動之模組)未跑;事件類 254 案與夾具 3 案未跑(未改其程式);自訂變異 22 項全數轉紅;新增與改寫之案於改前之程式轉紅.十四種中斷或失敗點、憑證帶與不帶 `accountUuid`、十八種其後之外部變化、六種其後之操作,共 3024 格,逐格與改前比對:不符由 565 格減為 518 格;矩陣內權杖存進他帳號之槽位而無備份與警告者仍只有標記遭他方刪除之情形(18 格,同改前;矩陣以外之一種,即留標記時讀不到使用中帳號之紀錄,已於其後修正);改前無而改後有之不符 12 格,皆為還原後以前次之目標帳號重新登入時,先前帳號之保守過期標記(與一般之外部切換相同).同一矩陣於紀錄之時刻較現在晚 1 小時(時鐘回調)再跑一次,與未回調者之差異(272 格)只在先前帳號之保守過期標記.真實帳號未實測.
- 標記分兩階段與作廢之判定、毀損之槽位、釋放鎖之重試、登錄互斥之等候上限、同一 email 而 `accountUuid` 不同之帳號(2026-12-24,晚於 1.0.23):只跑帳號類 13 檔與家目錄守門(470 與 6 案)皆綠,事件類 254 案與夾具 3 案未跑(未改其程式);自訂變異 60 項全數轉紅;新增與改寫之案於改前之程式轉紅.十種中斷或失敗點、憑證帶與不帶 `accountUuid`、十四種其後之外部變化、六種其後之操作,共 1680 格,逐格與改前比對:權杖存進他帳號之槽位而無備份與警告者,只餘標記遭他方刪除之情形(同 1.0.23);改前無而改後有之不符,除該情形外皆為保守之過期標記.真實帳號未實測.
- 未完成切換之標記與認定、鎖之更新失敗、回讀核對、取鎖得占用類錯誤碼、全域設定不是物件(2026-12-24,晚於 1.0.23):只跑帳號類 12 檔與家目錄守門(433 與 6 案)皆綠,事件類 254 案與夾具 3 案未跑(未改其程式);自訂變異 51 項,50 項轉紅,1 項等價(未完成時列表仍取鎖判定,結果相同只多取一次鎖);切換之 40 種失敗點與前置狀態組合,重試與切回後兩份檔皆屬同一帳號、各槽位無他帳號之憑證;三方搶鎖並隨機停頓之探測,重疊寫入為 0.真實帳號未實測.
- 切換之次序與還原、鎖之接手與當場核對(2026-12-24,晚於 1.0.23):只跑帳號類與家目錄守門之測試檔(當時 394 與 4 案)皆綠,事件類 254 案與夾具 3 案未跑(未改其程式);自訂變異 42 項與測試防護 1 項全數轉紅;三方搶鎖並隨機停頓逾殘留判定之探測,重疊寫入為 0(改前之程式同條件 31 次).
- wm1497、wm1497b(2026-12-23,晚於 1.0.20;讀檔三狀態、排程檔保留、殘留鎖移除失敗、帳號計數收斂與同批小缺陷):程式、文件與驗證皆已完成.
  - 全套 `npm test` 631 案綠、離開碼 0(同日另以同一指令直呼 mocha 一次,亦 631 案綠);`unit-eventIo`、`unit-eventTimers`、`unit-eventArgs` 各單獨連跑 5 次皆 0 失敗.
  - 變異檢查:改動行 1368 項全數判定;存活與逾時 202 列皆有處置(補案 163 列重跑皆轉被殺、等價 38 列附證據、偵測懸置 1 列).
  - 新舊版中樞與客戶端互通(發布、等待、確認、交接)通過.
- 起中樞夾具換埠重取加入後(2026-12-20,晚於 1.0.16):`npm test`(限定字串)連跑 2 次皆 509 案綠、離開碼 0.
- 最近一次驗證(2026-12-13,1.0.4 開發):全套 260 案綠;全套連跑 5 輪與 5 個新增測試檔各單跑 20 次皆 0 失敗;發布包解開目錄之全套 260 案綠(`claude` 不在 PATH,沙箱守門已掛);唯讀實機驗收已跑(列表、額度、狀態、開機監看之 XML 與讀回);R1 盤點為 0;變異檢查首輪抽樣 200(殺 157、存活 42、逾時 1),補案與逐筆處置後無未處置之存活者,另對 `acquireGuard` 全量 65(其中 4 個同步懸置者記為偵測懸置,9 個等價附證據).修前紅:新增模組於舊版不存在,其測試檔於舊版載入即失敗,舊版對現行測試為 `unit-claudeRotate` 7/27、`unit-startRotateClaude` 6/19、`unit-listClaude` 16/22 案紅,`unit-switchClaude` 15/15 不變.
