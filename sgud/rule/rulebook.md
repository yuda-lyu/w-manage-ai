# 規則帳本

本檔為套件設計與開發階段之規則帳本(藍圖),為要求程式碼須長成什麼樣,或由規格產出之測試(項目/說明/流程)有哪些,包含軸、單一擁有者、已知限制、破壞性變更紀錄,以及對應是哪些測試檔案或指令等,由agent自行編列、擴充與維護.當前已做到哪些記於`sgud/state/state.md`.過長時依類型拆為`rulebook_<類型>.md`,本檔只留索引.

## 分冊索引

2026-12-30 起依類型分冊(只搬移,條號、節號、標題與內容不變).他處所引之「rulebook.md 之某條」依下表找到所在之檔.新增時編號續用、寫入所屬分冊,並更新本表.

| 檔 | 內容 | 條號或節 |
|---|---|---|
| `rulebook.md`(本檔) | R1～R23 之總表(R1、R4、R5、R8 只在此表)、R23 相對路徑於呼叫當時定案、測試之跑法、單一擁有者、破壞性變更紀錄 | 〈Claude 多帳號〉之總表、R23、〈測試之跑法〉、〈單一擁有者〉、〈破壞性變更紀錄〉 |
| `rulebook_switch.md` | R2 帳號類目錄鎖(取得、接手殘留、持有核對、釋放);R3 切換之次序、還原與補寫;R11 切換步驟日誌;R12 切換後之提示;R14 外部切換偵測與槽位可能過期 | R2、R3、R11、R12、R14 |
| `rulebook_owner.md` | R16 使用中憑證之認定與未完成切換之標記(`_switching-<雜湊>.json`);R17 槽位內之檔毀損(`readSlot`、`scanSlots`);R22 使用中之兩份檔須為同一時刻者(`readLive`) | R16、R17、R22 |
| `rulebook_keep.md` | R18 維持各帳號之登入(`keepClaude`、槽位鎖、換新與中斷後之復原) | R18 |
| `rulebook_live.md` | R19 使用中之登入之認定、比較與存回(`identifyLive`、`compareCred`、`settleLive`、帳號之名稱、寫入槽位之次序) | R19 |
| `rulebook_rotate.md` | R6 自動輪換(門檻、已達門檻帳本);R7 定時輪換以事件可觀察;R9 一台一個監看者;R10 開機常駐監看(選配);R20 每月贈送之 API 額度 | R20、R6、R7、R9、R10 |
| `rulebook_idle.md` | R21 借用沒在使用之帳號(`openClaudeIdle`、`restoreClaudeSession`、借用登記與其間之保護) | R21 |
| `rulebook_event.md` | R13 本機事件通知(中樞、發布、接收、Stop hook、對象名與鎖、盤點表);R15 事件類讀檔分三種狀態 | R13、R15 |

## Claude 多帳號

本節之 R2、R3、R6、R7、R9～R22 已分冊,所在之檔見〈分冊索引〉.

| 規則 | 內容 | 盤點 |
|---|---|---|
| R1 不刷新權杖 | 本套件不呼叫任何權杖端點、不送推論請求、不送暖機訊息;過期之 access token 一律由 Claude Code 自行以 refresh token 刷新(沒在使用之帳號亦同:以其槽位為設定資料夾執行 `claude mcp list` 使其換新,〈R18〉).登入只走 `claude auth login`(Anthropic 官方流程) | `git grep -n -E "oauth/token\|v1/messages\|refresh_token" src/` 應為 0 |
| R2 寫使用中檔案必持 Claude Code 之鎖 | 寫 `.credentials.json`、`.claude.json` 前依序取 `<configDir>/.oauth_refresh.lock`、`<configDir>.lock`、`<configDir>/.storage-write.lock`、`<全域設定>.lock`(資料夾鎖,與 proper-lockfile 相容:憑證鎖殘留判定 60 秒、設定鎖 10 秒,持有期間每 5 秒更新,單次更新失敗不算失去);建立或查詢得 `EPERM`、`EACCES`、`EBUSY` 同視為占用而重試;任一鎖取不到即整次放棄、不動任何檔,已取得者全部釋放;殘留鎖先改名搬走、核對後才刪,移除失敗與被占用同樣計入重試次數並非阻塞等候,用盡即拋 `can not remove stale lock <鎖名> (code X)`(不帶路徑),鎖恰好消失時之立即重試一次取鎖合計至多 3 次;寫入各檔之前以 `chkHeld()` 當場核對仍持有,已失去即拋 `code: 'LOCK_LOST'` 不再寫.細則見下〈R2〉 | `src/claudePaths.mjs` 之 `credLocks`、`configLock`;`src/dirLock.mjs`;`test/unit-dirLock.test.mjs` |
| R3 先存再換、原文照寫、只換一鍵、失敗即還原 | 換出前於鎖內重讀使用中憑證寫回其槽位(保住最新輪替之 refresh token;槽位為較新之登入者不寫回,見〈R3〉);備份全域設定並產生其新內容後,才寫入目標憑證;寫入全域設定失敗即還原使用中憑證,寫入憑證之前先留未完成切換之標記(細則見下〈R3〉〈R16〉);憑證原文照寫不重新序列化;全域設定只替換 `oauthAccount`,其餘鍵與順序、縮排、換行原樣;寫入皆原子(wsemi `fsWriteTextAtomic`);寫後回讀核對 | `src/claudeAccounts.mjs` 之 `switchClaude`、`prepareConfig`、`restoreCred`、`finishActive`、`fixProfile`;`test/unit-switchClaude.test.mjs` |
| R4 不輸出權杖 | 回傳值、訊息、記錄(含 `--log` 檔、監看登錄與切換日誌)皆不含 accessToken、refreshToken | 輸出 grep 權杖樣式應為 0 |
| R5 登入不動使用中帳號 | 登入以暫存 `CLAUDE_CONFIG_DIR` 執行,登入前後比對使用中帳號(`opt` 所指之 `configDir`、`globalConfigPath`,不是預設路徑)之檔案,有變即警告(登入前之讀取先於建立暫存夾,讀不到或全域設定不是物件者不起登入).登入行程起不來(含 `spawn` 同步拋錯)或非零結束者:暫存夾內沒有憑證檔即刪除該夾,已有者保留;夾仍在者 `err.staging` 為其路徑,命令列據以提示 | `loginClaude`;`test/unit-loginClaude.test.mjs` |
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
| R21 借用:不切換而讓單次行程使用另一帳號 | 見下〈R21〉 | `src/claudeIdle.mjs`、`src/claudeBorrow.mjs`、`src/claudeQuota.mjs`(`askActive`、`askSlot`)與各寫入槽位之函數;`test/unit-claudeIdle.test.mjs`、`test/unit-claudeBorrow.test.mjs` |
| R22 使用中之兩份檔須為同一時刻者 | 見下〈R22〉 | `src/claudeOwner.mjs`(`readLive`、`readBoth`);`test/unit-claudeLiveRead.test.mjs` |
| R23 相對路徑於呼叫當時定案 | 見下〈R23〉 | `src/claudePaths.mjs`(`getClaudePaths`、`toExePath`)、`src/claudeSwitchLog.mjs`(`readSwitchLogOpt`)、`src/cliCommon.mjs`(`makeEmit`)、`src/eventCommon.mjs`(`getEventPaths`)、`src/eventHub.mjs`、`src/eventHook.mjs`;`test/unit-latePath.test.mjs` |

### R23 相對路徑於呼叫當時定案

- **規則**:使用端所給之路徑,於檢測之後、第一次等待之前以 `path.resolve` 轉為絕對路徑;其後才使用者(鎖、日誌、子行程、常駐之每次執行、回傳之方法)一律用轉換後者.理由:呼叫之後使用端(或同行程之他段程式)切換工作目錄者,相對路徑即指向別處:日誌寫到別的資料夾,或執行到別的資料夾內同名之執行檔.絕對路徑者行為不變;錯誤訊息不回顯路徑.
- **執行檔**(`toExePath`):含路徑者才轉;不含路徑之指令名(如 `claude`)由系統依 PATH 尋找,轉了反而找不到.
- **寫入設定而日後於他處執行者**(Stop hook 之命令):寫入前轉,且檢測轉換後之字串(工作目錄本身可能含不允許之字元).
- **站點全集**(收路徑之入口;全套件掃描之候選逐一判讀,2027-01-01):

| 站點 | 收入之鍵 | 狀態 |
|---|---|---|
| `readSwitchLogOpt`:`captureClaude`、`listClaude`、`switchClaude`、`rotateClaude`、`startRotateClaude`、`keepClaude`、常駐之維持登入、`openClaudeIdle` | `switchLog`、`claudeExe` | 已套 |
| `loginClaude`、`keepOnce` | `claudeExe`(經 `resolveClaudeExe` 之結果) | 已套 |
| `getClaudePaths`:帳號類全部函數,皆於第一次等待之前呼叫 | `configDir`、`globalConfigPath`、`slotsRoot` | 已套 |
| `getEventPaths`:事件類全部函數,皆於第一次等待之前呼叫 | `eventRoot` | 已套 |
| `ensureEventHub` | `hubScript` | 已套 |
| `getEventHookConfig` | `eventRoot`、`owner` | 已套 |
| `makeEmit`(`claudeRotate.mjs --log`) | `logPath` | 已套 |
| `claudeAutostart.mjs --xml` | 檔名 | 已套(檢測後隨即寫檔,其間沒有等待) |
| `startRotateClaude` 之 `logPath` | 只記入監看者登錄供顯示 | 刻意不套:本函數不寫該檔,記使用端原字串 |
| `getEventHookConfig` 之 `nodePath`、`scriptPath` | 寫入命令 | 刻意不套:介面規定為絕對路徑 |

- **盤點**:`git grep --untracked -n -E "toExePath\(|path\.resolve\(" -- src`(`toExePath` 之呼叫 3:`loginClaude`、`keepOnce`、`readSwitchLogOpt`);新增收路徑之鍵者加入上表,並於 `test/unit-latePath.test.mjs` 加一案.
- **測試**:`test/unit-latePath.test.mjs`:每案起一個子行程,於甲夾以相對路徑呼叫後**立即**切換到乙夾,斷言結果寫入甲夾、執行甲夾之執行檔,乙夾逐檔不變;不在測試行程內切換工作目錄.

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
| 維持登入與槽位復原之訊息所帶之錯誤代碼(`code X`;只取已知之系統代碼,其餘與讀不到者為 `unknown`,不拋錯) | `src/claudeStore.mjs`(`codeOf`) |
| 使用中之登入之存回與備份、認不出者之備份與訊息 | `src/claudeAccounts.mjs`(`settleLive`、`unknownLiveErr`) |
| 監看者之登錄、計時、心跳與停止原因(兩種監看者共用) | `src/claudeLoop.mjs`(`startLoop`) |
| 每月贈送之 API 額度(兩檔之名稱與形狀、推算、下次重置) | `src/claudeCredit.mjs`;顯示文字於 `src/cliCommon.mjs`(`creditText`) |
| 每次輪換檢查所做之事 | `src/claudeRotate.mjs`(`startRotateClaude`) |
| 維持登入之判定、換新與槽位復原 | `src/claudeKeep.mjs` |
| 槽位各檔之寫入、到期與登入新舊之判準 | `src/claudeStore.mjs` |
| 可作帳號名稱之 email、既有名稱之形狀、憑證原文之解析 | `src/claudeStore.mjs`(`isEmail`、`isMailShape`、`isPastName`、`toJson`) |
| 對象名之規則與其說明文字、中樞憑證之備妥與寫入 | `src/eventCommon.mjs`(`isTarget`、`targetRule`、`prepareEventToken`) |
| 中止訊號之監聽與移除 | `src/eventClient.mjs`(`onAborted`) |
| 寫入命令列之小數 | `src/cliCommon.mjs`(`toDecimal`) |
| 槽位鎖、其等候上限、未完成換新之紀錄與中斷後之復原 | `src/claudeSlotsLock.mjs` |
| 使用中之登入已被清空者之處置文字、等候停止之說明、停止訊號之接收 | `src/cliCommon.mjs` |
| 起外部程式並確認整棵行程樹結束 | `src/execTree.mjs` |
| 額度查詢(使用中帳號 `askActive`、槽位 `askSlot`)、已用百分比之算法與狀態(`ok`/`expired`/`error`) | `src/claudeQuota.mjs`;列表帶額度於 `src/claudeAccounts.mjs` 之 `listClaude` |
| 借用登記(存活之判定、建立、釋放、清除)與借用中之拒絕訊息 | `src/claudeBorrow.mjs` |
| 借用之判定與挑選、所交出之環境與引數、對話紀錄之移回 | `src/claudeIdle.mjs` |
| 使用端所給執行檔與切換日誌之絕對路徑 | `src/claudePaths.mjs`(`toExePath`)、`src/claudeSwitchLog.mjs`(`readSwitchLogOpt`) |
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

### 晚於 1.0.29

逐項見 README〈Breaking changes〉之 After 1.0.29:停止只執行一次,於 `stop` 事件之回調內再呼叫 `stop` 者得同一個 Promise(R7);對象名之專案根以實際位置比對,含尚未存在者與連結所指之處不存在者(R13);事件類讀檔之上層是檔案者為「不存在」(R15);工作排程 XML 之特殊字元寫為數字參照,解析後之值不變(R10);維持登入與槽位復原之訊息,`code` 只為已知之系統代碼或 `unknown`.

### 晚於 1.0.28

逐項見 README〈Breaking changes〉之 After 1.0.28:新增 `openClaudeIdle`、`restoreClaudeSession` 與其間之保護(`ACCOUNT_BORROWED`、候選之 `borrowed`、`listClaude` 之 `borrowed`);使用中之兩份檔於讀取期間一再變動者拒絕;相對路徑於呼叫當時定案;`getEventHookConfig` 之 `eventRoot` 轉絕對後才檢測與寫入.沒有任何借用登記時,各函數之結果與改前相同.

### 晚於 1.0.27

逐項見 README〈Breaking changes〉之 After 1.0.27:對象名不得為 Windows 保留之裝置名;可作帳號名稱之 email 另拒控制與格式字元、結尾之點、Windows 保留之裝置名(既有槽位照列而標示,不可用);`waitEvent`、`streamEvent` 之 `signal` 給了而非 `AbortSignal` 者拒絕,連線前與連線期間亦生效;登入未完成而沒有憑證者刪除暫存資料夾;登入覆寫別的帳號之槽位前先備份;全域設定沒有帳號而認不出使用中之登入者,維持登入照列其餘帳號;中樞憑證於啟動成功後才寫入;`writeSlot` 不以 `JSON.parse` 之訊息拒絕.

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
