# 狀態

本檔記當前已開發功能之最新狀態(現況),藍圖見 `sgud/rule/rulebook.md`.

## Claude 多帳號(package.json 1.0.7;切換日誌與切換後提示〔R11、R12〕已開發,待使用者發布)

| 功能 | 進入點 | 狀態 | 規則 |
|---|---|---|---|
| 以官方流程登入帳號並存槽位 | `claudeLogin.mjs [email]`、`loginClaude(opt)` | 完成,真實登入實測通過(2026-12-12);互動登入無 mocha 測試,登入子行程之環境變數清除有 `test/unit-loginClaude.test.mjs` 3 案(以替身行程執行) | R1、R4、R5、R8 |
| 收錄目前使用中之帳號 | `claudeCapture.mjs`、`captureClaude(opt)` | 完成,真實收錄實測通過;`test/unit-switchClaude.test.mjs` | R3、R4 |
| 列出槽位(可切換標示、額度) | `claudeList.mjs [--quota]`、`listClaude(opt)`(`switchable`、`withQuota`、`funGetQuota`) | 完成;`test/unit-listClaude.test.mjs` 24 案、`test/unit-cliClaude.test.mjs`;使用中帳號之剩餘時間取自使用中之憑證;可用帳號不足 2 個時印說明(槽位數與可用數) | R4、R6、R8 |
| 依 email 切換使用中帳號 | `claudeSwitch.mjs <email>`、`switchClaude(email, opt)` | 完成,`test/unit-switchClaude.test.mjs` 15 案(假憑證,含鎖占用、殘留鎖、等鎖、expectFrom);可用帳號不足 2 個時說明並以離開碼 4 結束(`test/unit-cliClaude.test.mjs`);切換成功後之觀察讀取失敗只提示,離開碼仍為 0;VS Code 對話中途換帳號實測通過(2026-12-12,見下) | R1～R4、R8 |
| 依額度輪換一次 | `claudeRotate.mjs [--emails …] [--threshold N]`、`rotateClaude(opt)` | 完成,`test/unit-claudeRotate.test.mjs` 33 案(假憑證、注入額度;含 `emails` 未給、`single`);門檻預設 99.5 | R6、R8 |
| 常駐定時輪換、偵測並自動切換 | `claudeRotate.mjs --interval N [--until-switched] [--log 檔]`、`startRotateClaude(opt)`(`stopAfterSwitch`、`singleton`、`stopPollMs`、`logPath`;回傳 `{ stop, done }`) | 完成,`test/unit-startRotateClaude.test.mjs` 19 案(以 onTrace 事件同步);真實帳號驗收(2026-12-13,1.0.3):注入主帳號虛擬 100%,計時器首次檢查即切至第二帳號 | R6、R7、R8 |
| 一台一個監看者 | `getWatchClaude(opt)`、`stopWatchClaude(opt)`、`claudeRotate.mjs --status`、`--stop`;登錄 `<slotsRoot>/_watch.json` | 完成,`test/unit-watchClaude.test.mjs` 63 案(含真實雙行程同時起跑、被接手即停、停止請求、殘留鎖;檔案系統錯誤與固定時鐘之界線案);`test/unit-cliClaude.test.mjs` 78 案(含以假家目錄起真實 CLI) | R9 |
| 開機常駐監看(選配) | `claudeAutostart.mjs --xml <檔> [--threshold N] [--interval N]`、`--status`、`--remove`(Windows) | 完成,`test/unit-claudeAutostart.test.mjs` 42 案(XML 逐元素、編碼、SID 與 schtasks csv 輸出解析〔含真實擷取之夾具〕、CLI);**只產 XML、印指令、唯讀查詢,不自行註冊或刪除**;尚未由使用者註冊,故開機自動啟動之實際行為未驗 | R10 |
| 切換步驟日誌 | `switchClaude` 內;`<slotsRoot>/_switch.log`、`opt.switchLog`(路徑或 `false`)、`opt.trigger`、`opt.claudeExe` | 完成(`src/claudeSwitchLog.mjs`),`test/unit-switchLog.test.mjs` 55 案(步驟行、各類未切換與失敗、觸發來源、版本取得與上限、輪替、寫入失敗、哨兵假權杖不入日誌);命令列無路徑旗標 | R11 |
| 切換後之提示(已開啟之 session 能否接續依 `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG`;附本行程所見之值;晚於 1.0.12) | `claudeSwitch.mjs`、`claudeRotate.mjs` 之輸出與切換日誌,文字由 `getSessionHint(env)` 一處產生 | 完成,`test/unit-switchLog.test.mjs`、`test/unit-cliClaude.test.mjs`;僅實際切換後印 | R12 |
| 偵測未經本套件之帳號切換並標記槽位「可能過期」(晚於 1.0.12) | `claudeList`、`claudeSwitch`、`claudeRotate`、`claudeCapture`(`src/claudeActive.mjs`;紀錄 `<slotsRoot>/_active.json`) | 完成,`test/unit-claudeActive.test.mjs` 30 案(替身設定夾與槽位夾);真實帳號與真實外部切換未實測 | R14 |

- 帳號類測試 371 案(各檔:claudeActive 30、claudeAutostart 42、claudeRotate 33、cliClaude 78、dirLock 8、listClaude 24、loginClaude 3、startRotateClaude 19、switchClaude 15、switchLog 55、watchClaude 64),假憑證、注入額度,不連網;含真實子行程者以假家目錄(`USERPROFILE`、`HOME`、`CLAUDE_CONFIG_DIR`)隔離,不碰真實帳號.
- 測試行程本身之家目錄防護:各 `test/*.test.mjs` 之第一個 import 為 `./tools/testHome.mjs`,於受測模組載入前把 `USERPROFILE`、`HOME` 指向本行程專用之 `test/_tmp/home-*` 並移除 `CLAUDE_CONFIG_DIR`,故行程內呼叫漏給 `eventRoot`、`slotsRoot`、`configDir` 者落在假家目錄(無中樞權杖、無帳號資料),碰不到真實事件根、`~/.claude` 與槽位;守門 `test/unit-testHome.test.mjs`(3 案).全套 `npm test` 共 631 案(帳號 371、事件 254、家目錄守門 3、夾具取埠 3,見下〈測試之跑法〉).
- 槽位位置:`%USERPROFILE%\.w-manage-ai\claude\<email>\`(`.credentials.json` 原文、`.claude.json` 只含 `oauthAccount`、`meta.json`);全域設定備份於 `_backup\`(留最近 5 份);輪換帳本 `_rotate.json`、輪換鎖 `_rotate.lock`;監看登錄 `_watch.json`、停止請求 `_watch.stop`、登錄互斥 `_watch.lock`;開機監看之預設 log `_watch.log`(由 `claudeAutostart.mjs` 之 XML 指定).
- 已知缺口:①Claude Code 2.1.346 之 `.storage-write.lock` 位置與參數未實測(現取 `<configDir>/.storage-write.lock`);②`startRotateClaude` 之系統錯誤摘要分支(`errResult` 之 `syscall`)無測試;③開機自動執行已提供 XML 產製與唯讀查詢,但註冊須管理員,由使用者執行,開機觸發與心跳之實機行為未驗;④`SIGINT`、`SIGTERM` 之處理於 Windows 無法測試;⑤被他方接手之監看者,進行中之那一次檢查無法中止(R9 已知限制);⑥提示所述「2.1.347 起 VS Code 改為詢問」未經本套件實測;⑦切換日誌之版本若走 `claude --version`(執行檔非 VS Code 外掛內附時),於取鎖前最多多等 5 秒(實測約 40 毫秒);⑧切換日誌不記參數不合法而於動作前拒收之呼叫,亦不記帳號不足 2 個而未呼叫 `switchClaude` 之情形(命令列與輪換另有輸出).
- 帳號類各目錄鎖(`src/dirLock.mjs`):殘留鎖移除不掉者計入嘗試次數並照一般等待,用盡時拋 `can not remove stale lock <名> (code X)`;持有者心跳查詢失敗一次即視為失去鎖(未改).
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

- wm1497、wm1497b(2026-12-23,晚於 1.0.20;讀檔三狀態、排程檔保留、殘留鎖移除失敗、帳號計數收斂與同批小缺陷):程式、文件與驗證皆已完成.
  - 全套 `npm test` 631 案綠、離開碼 0(同日另以同一指令直呼 mocha 一次,亦 631 案綠);`unit-eventIo`、`unit-eventTimers`、`unit-eventArgs` 各單獨連跑 5 次皆 0 失敗.
  - 變異檢查:改動行 1368 項全數判定;存活與逾時 202 列皆有處置(補案 163 列重跑皆轉被殺、等價 38 列附證據、偵測懸置 1 列).
  - 新舊版中樞與客戶端互通(發布、等待、確認、交接)通過.
- 起中樞夾具換埠重取加入後(2026-12-20,晚於 1.0.16):`npm test`(限定字串)連跑 2 次皆 509 案綠、離開碼 0.
- 最近一次驗證(2026-12-13,1.0.4 開發):全套 260 案綠;全套連跑 5 輪與 5 個新增測試檔各單跑 20 次皆 0 失敗;發布包解開目錄之全套 260 案綠(`claude` 不在 PATH,沙箱守門已掛);唯讀實機驗收已跑(列表、額度、狀態、開機監看之 XML 與讀回);R1 盤點為 0;變異檢查首輪抽樣 200(殺 157、存活 42、逾時 1),補案與逐筆處置後無未處置之存活者,另對 `acquireGuard` 全量 65(其中 4 個同步懸置者記為偵測懸置,9 個等價附證據).修前紅:新增模組於舊版不存在,其測試檔於舊版載入即失敗,舊版對現行測試為 `unit-claudeRotate` 7/27、`unit-startRotateClaude` 6/19、`unit-listClaude` 16/22 案紅,`unit-switchClaude` 15/15 不變.
