# w-manage-ai
A tool for managing multiple AI subscription accounts: login, switching, and automatic rotation by quota.

![language](https://img.shields.io/badge/language-JavaScript-orange.svg)
[![npm version](http://img.shields.io/npm/v/w-manage-ai.svg?style=flat)](https://npmjs.org/package/w-manage-ai)
[![license](https://img.shields.io/npm/l/w-manage-ai.svg?style=flat)](https://npmjs.org/package/w-manage-ai)
[![npm download](https://img.shields.io/npm/dt/w-manage-ai.svg)](https://npmjs.org/package/w-manage-ai)
[![npm download](https://img.shields.io/npm/dm/w-manage-ai.svg)](https://npmjs.org/package/w-manage-ai)
[![jsdelivr download](https://img.shields.io/jsdelivr/npm/hm/w-manage-ai.svg)](https://www.jsdelivr.com/package/npm/w-manage-ai)

## 定位
管理多個AI訂閱帳號之登入、切換與依額度自動輪換

另含本機事件通知(中樞、發布、接收,並以 Stop hook 叫醒閒置中之互動 Claude Code,見〈事件通知(本機)〉)

## 何時用 / 不適用
- 適用:同一台電腦有多個 Claude 訂閱帳號,要預先登入各帳號並存成槽位,之後一行指令切換 Claude Code(含 VS Code 外掛)使用中之帳號.
- 適用:要在使用中帳號之額度(5 小時、7 天視窗)用盡時,自動換到清單中下一個仍有額度之帳號(單次檢查供排程呼叫,或常駐定時檢查);預設門檻 99.5%,不給 `emails` 即取全部槽位.
- 適用:要查目前使用中之帳號與各槽位之登入期限、各帳號可否切換(`switchable`)與額度,而不印出任何權杖.
- 適用:要開機後常駐監看(Windows 工作排程器,本套件只產 XML 與唯讀查詢,不自行註冊).
- 適用:要讓本機之程式、排程或另一個 session 對某個互動中之 Claude Code session 發出事件,並在它閒置時叫醒它處理(本機 MQTT 中樞,只綁 127.0.0.1,見〈事件通知(本機)〉).
- 前提:切換與輪換至少要登入 2 個帳號;**可用**帳號(使用中者,以及憑證完整、登入未過期且未標記「可能過期」之槽位)不足 2 個時各函數與指令皆不動作並說明(輪換回傳 `action: 'single'`,指令離開碼 4);唯前一次切換未完成時,`claudeSwitch.mjs` 仍照常切換(見〈切換失敗與重試〉).
- 不適用:要讓已開啟之 Claude Code session 一律不中斷地改用另一帳號(能否接續取決於環境變數 `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG`,非本套件所能控制,見〈切換後已開啟之 session〉).
- 不適用:派發 AI 任務、多家遞補、查詢額度本身,請用 w-dispatch-ai(本套件之額度查詢即經其 `getQuotaClaude`).
- 不適用:API 金鑰計費之帳號(本套件只處理訂閱登入之 OAuth 憑證);也不刷新權杖、不送推論請求,過期之 access token 由 Claude Code 自行刷新.
- 不適用(事件通知):跨機器之訊息傳遞(中樞只綁本機迴路位址)、讓 `claude -p` 等非互動 session 等候事件(它們不等候).

## API 一覽
<!-- wpt:api:start files=WManageAi.mjs -->

| 名稱 | 參數 | 說明 |
| --- | --- | --- |
| WManageAi.getClaudePaths | [opt], [opt.configDir], [opt.globalConfigPath], [opt.slotsRoot] | 取得Claude Code相關路徑與本套件之帳號槽位根目錄 |
| WManageAi.resolveClaudeExe | [opt], [opt.claudeExe] | 解析claude執行檔: opt.claudeExe > VS Code外掛內建之最新版claude.exe > PATH上之claude |
| WManageAi.loginClaude | [opt], [opt.email], [opt.claudeExe], [opt.slotsRoot] | 以Anthropic官方登入流程(claude auth login)登入一個Claude帳號並存成槽位, 不動目前使用中之帳號 |
| WManageAi.captureClaude | [opt], [opt.switchLog] | 把目前使用中(Claude Code正在用)之帳號存成槽位(重寫該槽位, 清除其「可能過期」標記); 之前先偵測外部切換 |
| WManageAi.listClaude | [opt], [opt.withQuota], [opt.funGetQuota], [opt.switchLog] | 列出全部槽位與目前使用中之帳號(不含任何權杖) |
| WManageAi.getActiveClaude | [opt] | 取得Claude Code使用中帳號之email(不含任何權杖) |
| WManageAi.switchClaude | email, [opt], [opt.expectFrom], [opt.switchLog], [opt.trigger], [opt.claudeExe] | 切換Claude Code使用中之帳號為指定email之槽位(不刷新任何權杖, 過期之access token由Claude Code自行以refresh token刷新) |
| WManageAi.rotateClaude | [opt], [opt.emails], [opt.threshold], [opt.includeScoped], [opt.funGetQuota], [opt.switchLog], [opt.claudeExe] | 檢查使用中帳號之額度, 達門檻即切換至清單中下一個可用之帳號; 執行一次即返回, 供排程呼叫; 要常駐定時檢查用startRotateClaude |
| WManageAi.startRotateClaude | [opt], [opt.intervalMs], [opt.onResult], [opt.onTrace], [opt.stopAfterSwitch], [opt.singleton], [opt.stopPollMs], [opt.logPath] | 常駐定時檢查並依額度自動輪換帳號: 啟動後立即檢查一次, 其後於每次檢查結束後隔intervalMs再檢查(不重疊); 每次檢查同rotateClaude |
| WManageAi.getWatchClaude | [opt] | 取得本機現存且存活之監看者登錄(即以singleton啟動之startRotateClaude, 如claudeRotate.mjs --interval) |
| WManageAi.stopWatchClaude | [opt], [opt.timeoutMs], [opt.pollMs], [opt.onTrace] | 請現存之監看者自行停止, 並等它結束(不以殺行程停止: 殺在切換中途會使憑證與oauthAccount不一致) |

<!-- wpt:api:end -->

## Installation

### Using npm(ES6 module):
```alias
npm i w-manage-ai
```

Note:
- 只在 Node 執行(讀寫 `~/.claude` 之憑證與 `~/.claude.json`),Windows、macOS、Linux 皆以 Claude Code 之預設路徑為準;`CLAUDE_CONFIG_DIR` 有設時改用之.
- 槽位預設存於 `~/.w-manage-ai/claude/<email>/`,內含該帳號之憑證原文,權限同 `~/.claude`,請勿同步或上傳.
- 事件通知相依 `w-pubsub`(MQTT broker 與用戶端,內含 LevelDB 原生模組),使 `node_modules` 增約 21 MB、79 個套件;其函數只經 `w-manage-ai/src/WManageAiEvent.mjs` 匯入,不在 `WManageAi` 預建 bundle(`dist/`)內.
- 切換時取用 Claude Code 自身之資料夾鎖(`.oauth_refresh.lock` 等),與其權杖刷新互斥;切換前把使用中帳號之最新憑證寫回其槽位,保住已輪替之 refresh token;寫入各檔之前當場核對鎖仍為自己持有,已被他方接手即不再寫入(見〈切換失敗與重試〉).
- 與 w-dispatch-ai 之訂閱額度閘門並用時:其額度帳記有帳號識別,換帳號後於最長 30 分鐘(`accountCheckMs`)內自動作廢;要立即生效,切換後呼叫 w-dispatch-ai 之 `forgetQuota(store, 'claude')`.

## 用法

### 命令列
```alias
node claudeLogin.mjs b@x.com                  //開官方登入頁登入第二個帳號並存成槽位(不動使用中之帳號)
node claudeCapture.mjs                        //把目前使用中之帳號存成槽位
node claudeList.mjs                           //列出槽位與使用中帳號, 標示可切換者(不含權杖); 可用帳號不足2個時另印說明(寫明槽位數與其中可用者)
node claudeList.mjs --quota                   //另列各帳號額度(唯讀查詢, 不刷新權杖; 登入已過期者標示過期, 不查)
node claudeSwitch.mjs b@x.com                 //切換使用中帳號; 可用帳號不足2個時印說明並以離開碼4結束, 不切換(前一次切換未完成者除外, 照常切換)
node claudeRotate.mjs                         //檢查一次, 達99.5%即換下一個(全部槽位, 供工作排程器呼叫)
node claudeRotate.mjs --emails a@x.com,b@x.com --threshold 95   //只在指定清單內輪換, 自訂門檻
node claudeRotate.mjs --interval 1 --until-switched             //每1分鐘檢查, 切換成功後結束(偵測並自動切換)
node claudeRotate.mjs --interval 5 --log ./watch.log            //常駐, 每5分鐘檢查, 並記錄於檔(逾1 MB輪替為 .1)
node claudeRotate.mjs --status                //查本機監看者(pid、模式、心跳、間隔、門檻、log)
node claudeRotate.mjs --stop                  //請監看者自行停止並等其結束(不殺行程)
node claudeAutostart.mjs --xml ./watch.xml    //產製開機常駐監看之工作排程XML(Windows; 只產檔與印註冊指令, 不自行註冊)
node claudeAutostart.mjs --status             //唯讀查詢該工作排程是否已註冊與其狀態
node claudeAutostart.mjs --remove             //只印刪除指令, 不自行刪除
```

`claudeRotate.mjs` 之參數:

| 參數 | 說明 |
| --- | --- |
| `--emails a@x.com,b@x.com` | 輪換清單(依序),至少 2 個;不給即取全部槽位,每次檢查重讀,之後新登入之帳號自動納入 |
| `--threshold N` | 切換門檻百分比,大於 0 且不超過 100,預設 99.5(任一全帳號視窗之使用率大於等於此值即換) |
| `--interval N` | 常駐,每 N 分鐘檢查一次(1 至 1440 之整數);常駐一律本機唯一(singleton),已有監看者即印其資訊並離開,不另起 |
| `--until-switched` | 須配 `--interval`:切換成功(且目標額度已知未達門檻)後自動停止,印出最後一行原因並離開 |
| `--log <檔>` | 另記一份於檔,逾 1 MB 輪替為 `<檔>.1` |
| `--status` / `--stop` | 查詢/請求停止本機之監看者;不可與其他參數並用 |

離開碼:`0` 正常(未達門檻、已切換、已有監看者、監看正常結束);`1` 執行失敗、查不到額度、前一次切換未完成(只檢查一次時)、停止請求逾時;`2` 參數錯誤(不認得之參數,如 `--help`,亦屬此類);`3` 清單內已無可用帳號;`4` 本機可用帳號不足 2 個.

開機常駐監看:`claudeAutostart.mjs --xml` 產出之工作排程(型態 B 常駐,`PT0S` 不限時,`IgnoreNew`,開機觸發加每 10 分鐘心跳,`S4U` 於 session 0 執行故無視窗,UTF-16LE 含 BOM),依其印出之 `schtasks /create` 指令於**系統管理員終端機**註冊(S4U 註冊須管理員);已有監看者時心跳新起者立即離開,不會疊加.切換為整機生效,故整機一個監看者即足;新開之 session 與不續接之 `claude -p` 改用新帳號,已開啟之 session 能否接續見下節.

### 切換後已開啟之 session
整台換帳號(手動或自動輪換)後,已開啟之 session 能否接續取決於環境變數 `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG`(2026-12-18 實測):

- **生效者**(值為 `1`,須在該 session 之行程啟動時即有):已開啟之 session 於新帳號接續(接續即把對話紀錄送至新帳號).
- **未生效者**:命令列互動 session 停在帳號選單(Exit／Change login／Copy／Continue and don't ask again),須有人選擇;`claude -p` 以 `--resume`/`--continue` 續接他帳號開始之 session 須加 `--allow-account-switch`.
- 新開之 session 與不續接之 `claude -p` 不受影響.

`claudeSwitch.mjs` 與 `claudeRotate.mjs` 於實際切換後另印一行提示,並附**本行程所見**之該變數值(`1`、`(未設)` 等;其他 session 之行程所見可能不同).

### 外部切換偵測(槽位可能過期)
以 VS Code 外掛或 `/login` 切換帳號不經本套件,切離之帳號最新之權杖未寫回其槽位;Claude Code 使用中會輪替 refresh token,之後以槽位換回該帳號即可能裝入已失效之權杖.

- 本套件每次切換後記下使用中帳號(`<槽位根>/_active.json`,只含 email、帳號識別、時間與每次更新皆不同之隨機識別);`claudeList`、`claudeSwitch`、`claudeRotate`(每次檢查)與 `claudeCapture` 先比對使用中帳號與紀錄,不符即把**紀錄中之先前帳號槽位**標記「可能過期」,並更新紀錄.前一次切換停在寫入目標憑證之後,而其後以第三個帳號重新登入者,被切離的是該次切換之目標帳號:標記其槽位,切換時剛寫回之先前帳號槽位不標記.
- `claudeList` 於該列標 `[可能過期]` 並印處置;`claudeSwitch`(`switchClaude`)拒絕切到該槽位(目前使用中者除外,**不設強制旗標**);`claudeRotate` 略過該候選,並於輸出與切換日誌註明.
- 處置:請使用者重新登入該帳號(`node claudeLogin.mjs <email>`),或於該帳號使用中時執行 `node claudeCapture.mjs`;本套件切換時寫回該帳號亦清除標記.
- 限制:兩次本套件操作之間切走又切回(A→B→A)偵測不到;本套件首次看到之前就發生之切換偵測不到.

### 切換失敗與重試
切換須改兩份檔:使用中憑證(`.credentials.json`)與全域設定(`.claude.json`)之 `oauthAccount`,兩者須屬同一帳號.`switchClaude` 之 Promise 於下列情形拒絕(`claudeSwitch.mjs` 以離開碼 1 結束).失敗之前已有警告者,錯誤另帶 `warnings`(字串陣列),`claudeSwitch.mjs` 於失敗訊息之後以「注意: …」列出;重試時不一定再出現,請當次處置:

| 情形 | 兩份檔之狀態 | 處置 |
|---|---|---|
| 使用中帳號之紀錄(`_active.json`)存在而讀不到(訊息為 `can not read _active.json (code …)`),備份全域設定失敗,寫不進下述之標記,或全域設定之內容不是 JSON 物件(含 `null`) | 皆未動 | 排除原因後再切換 |
| 憑證寫妥後更新下述之標記失敗,或寫入全域設定失敗 | 使用中憑證已還原為切換前之原文(切換前沒有憑證檔者,移除剛寫入之檔),以原錯誤拒絕 | 排除原因後再切換 |
| 上一列之還原亦失敗 | 不一致:使用中憑證為目標帳號,全域設定仍為原帳號;錯誤之 `code` 為 `SWITCH_INCOMPLETE`,`cause` 為原錯誤 | 對同一目標再執行一次切換 |
| 持鎖期間鎖被他方接手(如行程停頓過久),或鎖之時間連續更新失敗已達其殘留判定(單次失敗只於稍後再更新) | 不再寫入該鎖所保護之檔;錯誤之 `code` 為 `LOCK_LOST`.此時已寫入目標憑證者,憑證鎖仍在即還原,否則為 `SWITCH_INCOMPLETE` | 再執行一次切換 |
| 回讀核對失敗:兩份檔皆已寫入,而核對時讀不到檔(被他方占用等,已重試) | 皆已是目標帳號,使用中帳號之紀錄亦已更新;錯誤之 `code` 為 `SWITCH_UNVERIFIED`,`cause` 為原錯誤 | 以 `claudeList` 查看使用中帳號,通常不必重做 |
| 回讀核對失敗:讀得到而使用中憑證不是目標帳號 | 核對前已被他方改寫;訊息為 `verify failed: …` | 以 `claudeList` 查看使用中帳號後再決定是否切換 |
| 行程於寫入兩份檔之間被強制結束 | 不一致,同 `SWITCH_INCOMPLETE`;Claude Code 之四個鎖資料夾亦留在原位 | 等約 1 分鐘(逾鎖之殘留判定)再對同一目標執行一次切換;立即重試者會以 `lock busy` 拒絕 |
| 未完成切換之標記毀損或讀不到 | 皆未動,槽位亦未動;錯誤之 `code` 為 `SWITCH_MARKER_UNREADABLE`,訊息指出檔名.拒絕之前已把使用中憑證與全域設定所記帳號之槽位憑證備份至 `<槽位根>/_backup/`(檔名同下述) | 依序:**①**於 Claude Code 以要使用之帳號重新登入;**②**前次切換之目標帳號(見切換日誌)若不是重新登入者,其槽位可能是舊權杖,**以 `claudeLogin` 重新登入該帳號**,或確認 `_backup/` 內之 `credentials.json.<時間>.bak`(取重新登入之前所備份者)屬該帳號後,蓋回其槽位之 `.credentials.json`;**③**最後才自槽位根目錄刪除該檔並切換.略過①者,使用中憑證會當成全域設定所記帳號之憑證存入其槽位;②移到③之後者,③若正是切往該帳號,裝入使用中者即為舊權杖,下次切離時又蓋回②所處置之槽位 |
| 槽位內之檔讀不到、不是合法 JSON 或內容不是物件(含 `null`) | 皆未動;訊息為 `can not read …`、`can not parse …` 或 `invalid …: must be a JSON object`,只帶檔名 | 以 `claudeList` 查看哪個槽位標 `[讀不到 <檔名>]`;該帳號使用中者執行 `claudeCapture` 即重建,否則以 `claudeLogin` 重新登入該帳號 |

- **未完成切換之標記**:寫入目標憑證之前,先於槽位根目錄留下 `_switching-<憑證檔路徑之雜湊>.json`(`{ from, to, at, record, wrote: false }`,不含權杖;`record` 為當時使用中帳號紀錄之識別,沒有紀錄或其內容毀損者為空字串;紀錄存在而讀不到者不切換),憑證寫妥後改為 `wrote: true`,其後才寫全域設定,兩份檔皆寫妥或已還原後移除;故停在中途時,之後仍知道目標憑證是否已寫入、使用中憑證屬於哪個帳號.使用中憑證已還原而標記移除不了者,改回 `wrote: false`(其後不會再把使用中憑證認成目標帳號),並於切換日誌註明;自動輪換因而暫停,至下一次手動切換為止.
- **使用中憑證屬於哪個帳號**(切換寫回槽位、`claudeCapture` 共用):依序為憑證之 `accountUuid`、原文與某槽位逐字相同、有標記、其 `wrote` 為 `true` 且全域設定之帳號仍為 `from` 者為其 `to`、全域設定之 email.全域設定之帳號已不是 `from`(他方已重新登入或補寫),或使用中帳號之紀錄於留下標記之後更新過(該次切換已了結,只是標記刪不掉;比對紀錄之識別,不比時刻,故不受時鐘回調影響)者,標記作廢並移除;沒有紀錄或讀不到者仍視為未完成.`claudeCapture` 於沒有未完成之切換時不讀其他槽位,直接存入全域設定所記之帳號,故其他槽位毀損不影響收錄,亦可用以重建自己毀損之槽位;有未完成之切換時,讀不到之槽位略過並於 `warnings` 註明.
- **收錄覆寫槽位之前先備份**:所存槽位原有之憑證與使用中者不同時(同一帳號換發權杖後之收錄亦然),先存於 `<槽位根>/_backup/replaced-credentials.json.<時間>.bak`,與既有者相同時只留新存之一份,留最近 5 份;檔名與下述警告所指者不同,故反覆收錄不會擠掉後者.備份寫不進去即拒絕,槽位不動;原有之憑證讀不到者(已重試)仍重寫,並於 `warnings` 註明未留備份.
- **對同一目標再執行一次即修復**:憑證存回目標帳號之槽位(不寫進先前帳號之槽位),先備份再補寫全域設定之 `oauthAccount`,`already` 仍為 `true`,`warnings` 有一筆 `global config oauthAccount was not the active account, rewritten`.直接切換至其他帳號亦可.此時 `claudeSwitch.mjs` 不受「可用帳號至少 2 個」之限制,照常執行所指定之切換(沒有未完成之切換者仍以離開碼 4 結束).
- **有未完成之切換而只憑標記或全域設定之 email 認定者**(憑證不帶 `accountUuid` 且權杖已換發):離線無從分辨下列三種可能,故寫回槽位之前先把兩份原文存於 `<槽位根>/_backup/`:使用中憑證(`credentials.json.<時間>.bak`)與所認定帳號之槽位原有之憑證(`slot-credentials.json.<時間>.bak`),各留最近 5 份(剛寫入者一定保留,不因時鐘回調而被當成最舊者刪除;內容與既有者相同時亦重寫,故警告所指者為最近一份),`warnings` 另有一筆 `the last switch did not finish and …`,寫明認定為哪一個帳號與其後之處置;處置依警告來自切換或收錄而不同,見表下.備份含權杖,請勿外傳.

  | 可能 | 使用中憑證屬於 | 與警告所寫之帳號不同時,自 `_backup` 還原 |
  |---|---|---|
  | 切換完成到一半:目標憑證已寫入,全域設定未改 | 該次切換之目標帳號 | `credentials.json.<時間>.bak` 蓋回**目標帳號**之槽位之 `.credentials.json`;`slot-credentials.json.<時間>.bak` 放回警告所寫帳號之槽位 |
  | 寫入目標憑證之前即中斷 | 先前帳號(全域設定所記者) | 前者蓋回**先前帳號**之槽位,後者放回警告所寫帳號之槽位 |
  | 其間曾於 Claude Code 重新登入 | 重新登入之帳號 | 前者蓋回**重新登入之帳號**之槽位;後者**不放回**:警告所寫之帳號若於重新登入之前已使用過,該備份可能是已失效之舊權杖,改以 `claudeLogin` 重新登入該帳號 |

  - **切換所發之警告**(`claudeSwitch`):標記已隨切換完成而移除,可直接處理.只在這兩個帳號目前皆非使用中、槽位亦未標記「可能過期」時依上表以檔案還原(使用中者之槽位於下次切換時會被使用中憑證蓋掉);否則,或不確定屬於哪一個時,重新登入這兩個帳號:使用中者於 Claude Code 重新登入後執行 `claudeCapture`,另一個以 `claudeLogin`.
  - **收錄所發之警告**(`claudeCapture`):收錄不了結前一次切換,標記仍在,此時重新登入再收錄,仍依標記認定而再次存錯.故**先**以 `claudeSwitch` 對任一帳號切換一次,標記即移除;使用中憑證與警告所寫之帳號不同者,**再**重新登入這兩個帳號:要使用者於 Claude Code 重新登入後執行 `claudeCapture`,另一個以 `claudeLogin`.重新登入之前所做之切換,以這兩個帳號之一為宜:切往其他帳號者,其後於 Claude Code 重新登入會使該帳號之槽位標記「可能過期」.
- **自動輪換不猜測**:有標記(含讀不到者)時,`rotateClaude` 回傳 `action: 'switch-incomplete'`(`reason` 寫明原因)而不查額度、不切換,須先手動切換一次;常駐監看於此狀態出現與解除時各於切換日誌記一行(`輪換暫停: …`、`輪換恢復: …`),不逐次重複.

### 切換日誌
凡經 `switchClaude` 之切換(`claudeSwitch.mjs`、`claudeRotate.mjs` 之單次與監看、程式庫呼叫)皆追加步驟日誌,供事後查「換了沒、哪一步失敗」:

- 位置:預設 `<槽位根>/_switch.log`(即 `~/.w-manage-ai/claude/_switch.log`,與 `_watch.log` 同夾);逾 1 MB 改名為 `_switch.log.1`(只留一份舊檔).
- 程式庫以 `opt.switchLog` 改路徑,給 `false` 關閉(命令列無此旗標,一律用預設).
- 內容:觸發來源(手動、輪換(單次)、輪換(監看)、程式庫呼叫)、from -> to、本機 Claude Code 版本、取鎖與各步驟之成敗、警告、失敗時之錯誤類別與代碼(取鎖失敗、鎖被接手者另附鎖檔名)、還原使用中憑證之結果、結束結果(已切換、未切換及原因、失敗);`claudeList`、`claudeRotate`、`claudeCapture` 偵測到外部切換時另記一行「外部切換偵測: …」;常駐監看因前一次切換未完成而暫停、恢復時各記一行.
- 不含任何權杖或憑證內容;帳號以 email 記.
- 版本:`claude` 執行檔位於 VS Code 外掛資料夾者取自資料夾名(不起行程;該執行檔不存在者記「未知」),否則執行 `claude --version`(在取 Claude Code 之資料夾鎖之前,切換最多因此多等 5 秒;輪換時於其單一實例鎖內取得),取不到記「未知」.
- 寫不進時照常切換,回傳之 `warnings` 多一筆 `switch log not written (code …)`.
- 參數不合法(email 格式錯等)而於動作前拒收者不記.

```alias
2026-01-01 10:00:00 [pid 1234] 切換開始: 來源=手動, a@x.com -> b@x.com, Claude Code版本=2.1.347
2026-01-01 10:00:00 [pid 1234] 取得Claude Code之鎖: 成功
2026-01-01 10:00:00 [pid 1234] 步驟1 寫回使用中帳號至槽位: 成功(a@x.com)
2026-01-01 10:00:00 [pid 1234] 步驟2 備份全域設定並產生新內容: 成功
2026-01-01 10:00:00 [pid 1234] 步驟3 寫入目標憑證: 成功
2026-01-01 10:00:00 [pid 1234] 步驟4 寫入全域設定之oauthAccount: 成功
2026-01-01 10:00:00 [pid 1234] 步驟5 回讀核對: 成功
2026-01-01 10:00:00 [pid 1234] 切換結束: 已切換 a@x.com -> b@x.com
2026-01-01 10:00:00 [pid 1234] 提示: 環境變數CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1生效者, 已開啟之Claude Code session於新帳號接續; 未生效者, …. 本行程所見 CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1
```

### 程式
```js
import wma from 'w-manage-ai'

//列出槽位與使用中帳號(switchable: 本機至少2個帳號, 且該帳號登入有效、未標記可能過期, 才可切換; 標記者另帶stale: true, 槽位內有檔讀不到或格式不合者另帶unreadable: 檔名)
let ls = await wma.listClaude()
console.log(ls.map((s) => `${s.email}${s.active ? ' *' : ''}${s.switchable ? ' (可切換)' : ''}`))

//另帶額度(唯讀查詢): 每列多quota與quotaState('ok'、'expired'、'error')
let lq = await wma.listClaude({ withQuota: true })

//檢查一次: 不給emails即取全部槽位, 門檻預設99.5; 可用帳號不足2個時回傳action 'single'(不動作; accounts為可用帳號數, slots為清單之帳號數)
let r = await wma.rotateClaude()
console.log(r.action, r.reason)

//常駐定時檢查: 使用中帳號任一全帳號視窗達threshold即換下一個可用帳號, 切換後自動停止
let h = wma.startRotateClaude({
    intervalMs: 60000,
    stopAfterSwitch: true, //切換成功後自動停止
    singleton: true, //本機唯一之監看者, 已有存活者即同步拋錯(錯誤帶watcher)
    onResult: (r) => {
        console.log(r.action, r.from, r.to, r.usedPercent)
        // => keep a@x.com  54
    },
})
//done於停止(手動或自動)並移除登錄後resolve
let d = await h.done
console.log(d.reason) // => 'switched'、'manual'、'requested'或'superseded'
//手動停止(等進行中之檢查結束): await h.stop()

//查詢與請求停止本機之監看者(以寫請求檔通知它自行結束, 不殺行程)
let w = await wma.getWatchClaude() // => { pid, mode, threshold, intervalMs, startedAt, heartbeatAt, log } 或 null
let s = await wma.stopWatchClaude() // => { ok, state: 'none'|'stopped'|'gone'|'timeout', watcher }
```

測試或改接其他額度來源時,以 `funGetQuota` 注入額度(格式同 w-dispatch-ai 之 `getQuotaClaude`),例如虛擬「使用中帳號已達 100%」以驗證自動切換;以 `onTrace` 觀察每次檢查之事件(`start`、`check`、`result`、`error`、`heartbeat`、`wait`、`stop`).

## 事件通知(本機)

讓本機之程式、排程或另一個 session 對某個「對象」(通常是一個互動中之 Claude Code session)發出事件,並在該 session 閒置時叫醒它處理.與帳號管理互相獨立,不讀寫任何憑證或槽位.

```alias
發布者 --eventSend--> 本機中樞(127.0.0.1, MQTT QoS 1, 持久化) --> 接收端 --> 收件匣檔 --> 通知對象 --> eventAck
                                                              (eventWait / eventStream / Stop hook)
```

- **中樞**:`eventHub.mjs`,只綁 `127.0.0.1`,以首次啟動時隨機產生之 token 驗證連線,資料持久化於 LevelDB;內含計時服務(排程事件)。單例由埠綁定決定(埠已被占用即啟動失敗).預設埠 **8717**,以 `--port` 改(發布端與接收端須一致);事件根目錄預設 `~/.w-manage-ai/event/`,以 `--event-root` 改(測試與多套環境用;須為非空路徑,空字串會被拒絕,不致落到目前之工作目錄).
- **不自動啟動中樞**:發布端與接收端連不上中樞時失敗並提示 `node eventHub.mjs --ensure`,不代為啟動.
- **對象名**:慣例為 `<專案名>`(專案常駐之接收端)與 `<專案名>_<任務>`(同一專案同時各等各事之 session;以 `_` 分隔,因專案名常含 `-`),整名至多 64 字元,字元規則同下.
- **對象名綁定專案**:首次以某名訂閱即記下該接收端之專案根為擁有者(`<事件根>/owners/<對象>.json`);同一專案之新 session 照常接手,**不同專案以同名訂閱即拒絕(離開碼 5,訊息列出目前擁有者)**,事件不受影響.專案根為接收端之 cwd 往上最近之含 `.git` 之資料夾(無則 cwd);`--hook` 模式優先以 `CLAUDE_PROJECT_DIR` 為起點(hook 之 cwd 未必是專案根);`--owner <資料夾>` 明給者照用(呼叫端明示其專案根;本綁定防的是不同專案誤用同名,不是存取控制,同機行程本可讀寫事件根).比較前正規化(解析實體路徑、去尾端分隔字元,Windows 不分大小寫).綁定前既有之收件匣:第一個訂閱者成為擁有者.任務結束以 `eventAck --close-target <名>` 釋放:收件匣內未確認者移入 `_done/`(不再通知,保留 7 天),擁有者紀錄改為釋放時刻(其後任何專案皆可訂閱此名;釋放前發布而尚未送達之事件不交給新擁有者;釋放當下之後才發布者留給下一個訂閱者;已排程之事件不取消,到期仍投遞).
- **交接(`--handover`)**:`eventWait`、`eventStream`、hook 對已有接收端之對象加 `--handover`,即寫入交接請求;持有者於其心跳(至多 5 秒)看到後自行結束(不殺行程),新接收端接手,10 秒內未交接者回傳忙碌(離開碼 4).持有者為 `eventStream` 者,結束前尚未印出之事件不確認為已通知、由新接收端取得.無持有者時照常訂閱;舊版接收端不理會請求(新者 10 秒後回忙碌).
- **中樞代收**:寄給具名對象之事件,中樞於轉發之同時寫入該對象之收件匣,故對象從未有接收端連過時,首次訂閱即收到;`_all` 不代收(對象集合無法事先得知).代收之事件屬其後成為擁有者之專案(他專案仍被拒).寫收件匣失敗最多重送 5 次,之後記 `hold-failed` 於 `hub.log` 並放行(不使中樞停滯).`eventHub.mjs --ensure` 回報「已執行」前會等中樞就緒(代收之訂閱已完成,至多 5 秒).
- **事件**:`{ id, target, type, source, time, content, meta }`.`target` 為對象名(英數、底線、連字號,1 至 64 字元)或 `_all`(廣播,各對象各收一份);`type` 1 至 64 字元、不含空白;`content` 為字串,**上限 16 KiB(UTF-8 位元組,逾者拒絕)**;`meta` 為選用之一般物件(序列化後至多 4096 位元組);`id` 預設為 UUID,可自給(英數、底線、連字號,1 至 128 字元,**須以英數起首**——以底線起首者會與收件匣內之記帳檔如 `_notified.json` 相撞;同 `id` 重送只通知一次);`time` 為發布之實際時間(排程者為到期發布時).
- **送達語意**:QoS 1,至少一次,接收端依 `id` 去重(已在收件匣或 `_done/` 者不再通知).發布端等到中樞確認(PUBACK)才算成功,逾時(預設 5 秒)即失敗且**不重試、不視為已送出**(要重試請自給 `id` 後重送).接收端先把事件寫入收件匣檔(暫存名再改名)成功後才向中樞確認,寫入失敗即不確認、由中樞重送.

### 命令列
```alias
node eventHub.mjs --ensure                    //確保中樞在執行: 已可連則不動作; 否則以隱藏視窗之獨立行程啟動並等到可連(預設至多 20 秒, --timeout-sec 改)
node eventHub.mjs                             //前景執行中樞(日誌印出並記於 hub.log)
node eventSend.mjs --target main --type task --source ci "建置失敗, 請看 log"      //立即發布, 收到中樞確認才結束
node eventSend.mjs --target main --type remind --after-min 30 "查看部署"          //30 分鐘後由中樞發布(--at 2026-12-17T10:00:00+08:00 為指定時刻)
node eventWait.mjs --target main              //單次等候: 有待通知之事件即逐則印一行 JSON 並結束
node eventStream.mjs --target main            //供 Monitor 使用之串流: 先印待通知者, 其後每有新事件即印一行, 滿 29 分鐘結束
node eventAck.mjs --target main <id>...       //確認已處理(移入 _done/)
node eventWait.mjs --target main --handover   //對象已有接收端時, 請其結束並接手
node eventAck.mjs --close-target main_build   //任務結束, 釋放對象名(擁有者專案才可)
node eventHookConfig.mjs --target main        //印出 Stop hook 設定片段(不寫任何設定檔)
```

- `eventSend.mjs`:`--target`、`--type` 必給;`--source` 選用;`--at <ISO 時間>` 與 `--after-min N` 擇一(不給即立即發布);`--timeout-sec N` 等中樞確認之上限(預設 5);內容為其餘位置引數(以空白相接,內容以 `--` 開頭者放在單獨之 `--` 之後).排程事件交中樞存於 `timers.json`,到期時發布;中樞重啟後重新載入,已到期者立即發布;`at` 已過者視同立即發布;`at` 之日期須存在(如 2 月 30 日即拒絕).
- `eventWait.mjs`:`--timeout-min N`(預設 30;`--hook` 時預設 55;分鐘數至多 525600,等候時間以計時器上限 2147483647 毫秒即約 35791 分鐘封頂)、`--remind-min N`(預設 30)、`--hook`、`--attended`、`--handover`、`--owner <資料夾>`(`eventStream.mjs` 之 `--handover`、`--owner` 同).**只通知兩種事件**:從未通知過者,以及通知後逾 `--remind-min` 分鐘仍未確認者(輸出標 `"reminder":true`);通知時間記於 `_notified.json`.輸出每則一行 JSON:`{"id":…,"target":…,"type":…,"source":…,"time":…,"content":…,"meta":…,"reminder":false}`.
- `eventStream.mjs`:`--max-minutes N`(預設 29,Monitor 單次上限為 30 分鐘,到期重掛)、`--remind-min N`;通知準則同上,先印待通知者,其後每有新事件(及每分鐘核對之逾期提醒)即印一行.**未於真實 `Monitor` 實測**,只驗行為(`test/unit-eventCli.test.mjs`).
- 同一對象同時只容一個接收端(`eventWait`、`eventStream`、`--hook` 共用對象鎖;殘留鎖——行程已不在或心跳逾 30 秒——不阻擋新來者).

離開碼:

| 命令 | 0 | 1 | 2 | 3 | 4 | 5 |
| --- | --- | --- | --- | --- | --- | --- |
| `eventHub` | 已執行(`--ensure`:已在執行或已啟動,有已保留之毀損排程檔者於 stderr 另印一行注意;前景:正常結束) | 失敗(埠被占用、`--ensure` 逾時未可連、`timers.json` 或 `token` 讀不到) | 參數錯誤 | — | — | — |
| `eventSend` | 已發布或已交中樞排程 | 中樞不可連、逾時未確認 | 參數錯誤(含內容逾 16 KiB) | — | — | — |
| `eventWait` | 有事件並已印出 | 其他失敗(含中樞不可連、擁有者紀錄毀損或讀不到、收件匣或通知紀錄讀不到) | 參數錯誤 | 等候逾時,無待通知事件 | 對象已有接收端;或本接收端已交接給 `--handover` 者 | 對象由他專案使用 |
| `eventStream` | 正常結束(滿時或被中止) | 失敗(同上) | 參數錯誤 | — | 同上 | 對象由他專案使用 |
| `eventAck` | 全部已確認(含先前已確認者);`--close-target` 已釋放 | 有查無之 id | 參數錯誤 | — | `--close-target` 時接收端未能交接 | `--close-target` 時非擁有者專案 |
| `eventHookConfig` | 已印出 | — | 參數錯誤 | — | — | — |
| `eventWait --hook` | 不叫醒(非互動 session、已有等候者、已交接、逾時、中樞不可連之提示未到期) | 擁有者紀錄毀損等失敗 | **叫醒 Claude**(stderr 為摘要) | — | — | 對象由他專案使用(stderr 列擁有者) |

`0`、`1`、`2` 之意義同 `claude*` 命令;`3`、`4`、`5` 為事件命令專用(`3`、`4` 與 `claudeRotate.mjs` 之「3 無可用帳號、4 帳號不足」數字相同、意義不同).

### 資料夾
```alias
~/.w-manage-ai/event/
    db/                      中樞之 LevelDB(持久化之訂閱與待送訊息)
    token                    隨機憑證(首次啟動中樞時建立; 本機同一使用者之程式持有它即可發布與接收)
    hub.log、hub.pid         中樞日誌(逾 1 MB 輪替為 hub.log.1)與行程編號
    timers.json              排程中之事件
    timers.json.corrupt-<時刻>   毀損而改名保留之排程檔(其中排程未載入)
    timers.json.invalid-<時刻>   含不合格條目之排程檔, 於下一次存檔前複製保留
    inbox/<對象>/<id>.json   收件匣(待處理之事件, 完整內容)
    inbox/<對象>/_done/      已確認之事件(保留 7 天, 接收端啟動時清除逾期者)
    inbox/<對象>/_notified.json   各事件上次通知時間
    inbox/<對象>/_hubdown.json    hook 因中樞不可連而叫醒之紀錄
    owners/<對象>.json       對象之擁有者專案根(或釋放時刻)
    locks/<對象>.lock        對象鎖
    locks/<對象>.handover    交接請求(接手後移除)
```

### Stop hook 叫醒閒置之 Claude Code
Claude Code 之 Stop hook 加上 `asyncRewake: true`,即在每個回合結束後於背景執行該命令;命令以離開碼 2 結束時,Claude 被叫醒,stderr 成為系統提醒(2.1.351 實測).本套件之 `eventWait.mjs --hook` 即此命令:

1. 確保中樞在執行:`node eventHub.mjs --ensure`.
2. 產出設定片段:`node eventHookConfig.mjs --target main`(`--timeout-sec` 預設 3600、須為 120 至 86400 之整數;`--remind-min` 預設 30、0 至 525600;命令內之 node 與腳本皆為絕對路徑,以正斜線書寫並以雙引號包住,故路徑不得含雙引號、反引號、`$`、`%` 與控制字元).
3. 把輸出之 `hooks` 合併貼入您選定之 Claude Code 設定檔,或另存為檔案後以 `claude --settings hook.json` 啟動(**本命令不寫任何設定檔**).
4. 之後事件以 `node eventSend.mjs --target main --type … "…"` 發出,閒置之 session 於數秒內被叫醒並於系統提醒中看到摘要(數量、收件匣位置、每則之 id、type、source、內容前 80 字、確認指令);處理後以 `node eventAck.mjs --target main <id>` 確認,未確認者每 30 分鐘提醒一次.

行為與限制(Claude Code 2.1.351,haiku,Windows ConPTY 互動 session 實測):

- 閒置 25 秒後發布事件:約 5 秒內叫醒(含模型回覆);**連續叫醒 11 輪皆成功**(每輪:新 hook 就位 → 發布 → 叫醒 → 確認,無上限跡象;文件載之「Stop hook `decision: block` 連續 8 次」限制未見適用於 `asyncRewake`).本套件另測之用量:12 次請求,輸入 5.6k、輸出 2.2k、快取讀 1.5m、快取寫 53.3k token.
- **只有互動 session 等候**:hook 依環境變數 `CLAUDE_CODE_SESSION_ATTENDED`(互動為 `1`,`claude -p` 為 `0`)判定,不為 `1` 者立即以 0 結束,不取對象鎖、不連中樞、不標記通知(`claude -p` 帶同一設定檔實測:4 至 6 秒完成,從未取得對象鎖,事件原封留在中樞).`CLAUDE_CODE_ENTRYPOINT` 不可靠(自 VS Code 起之 `claude -p` 亦繼承為 `claude-vscode`),不用.未設該變數之宿主(本套件未實測 VS Code 外掛之互動 session)可在 `eventHookConfig.mjs` 加 `--attended`,命令即一律視為互動.
- 每個回合結束都會起一個新 hook:同一對象已有等候者(上一個 hook、`eventWait`、`eventStream`)時,新起者立即以 0 結束,不叫醒、不搶事件.
- 等候時間為 `timeout` 減 1 分鐘(至少 1 分鐘,故 `timeout` 下限為 120 秒),於 hook 被終止前自行以 0 結束(本套件之實測用 `timeout` 900,`eventHookConfig.mjs` 預設 3600);逾時不叫醒,下個回合結束再起.
- 中樞不可連時叫醒一次並說明(含 `eventHub --ensure`),同一對象於 `--remind-min` 內不再以此叫醒;中樞恢復後清除該記錄.收件匣已有待通知者仍照常叫醒並附注意.
- `--remind-min 0` 為已通知者每個回合結束都再叫醒,**僅供測試**.
- 事件進入 Claude 之上下文(系統提醒),屬他處輸入:不要把來源不可信之文字當指令發給對象(見下〈限制與注意〉).

### 程式
```js
import wmaEvent from 'w-manage-ai/src/WManageAiEvent.mjs'

//中樞(通常以 eventHub.mjs 起; 程式內起者回傳 { port, stop(), done, timerCount() })
let hub = await wmaEvent.startEventHub({ port: 8717 })

//發布: 收到中樞確認才 resolve; 中樞不可連(code 'HUB_UNREACHABLE')、逾時(code 'HUB_TIMEOUT')、參數無效(code 'EVENT_INVALID') 皆 reject(EventError)
let r = await wmaEvent.eventSend({ target: 'main', type: 'task', source: 'ci', content: '建置失敗', meta: { job: 12 } })
await wmaEvent.eventSend({ target: 'main', type: 'remind', afterMin: 30, content: '查看部署' })

//單次等候: state 為 'events'、'timeout'、'busy'、'hub-down'、'aborted'、'owner'(他專案使用中)、'handover'(已交接給他端)
let w = await wmaEvent.waitEvent({ target: 'main', timeoutMin: 10, remindMin: 30 }) //另收 handover、owner、cwd
for (let { ev, reminder } of w.events ?? []) {
    console.log(ev.id, ev.type, ev.content, reminder)
}
wmaEvent.ackEvent('main', w.events.map((x) => x.ev.id))

//Stop hook 設定片段(只回傳物件, 不寫檔)
let { settings, command } = wmaEvent.getEventHookConfig({ target: 'main' })
await hub.stop()
```

匯出:`getEventPaths`、`startEventHub`、`ensureEventHub`、`eventSend`、`waitEvent`、`streamEvent`、`ackEvent`、`closeTarget`、`runHook`、`getEventHookConfig`;各函數之參數見其 JSDoc.測試時以 `opt.eventRoot` 與 `opt.port` 隔離(自動選空閒埠、暫存夾),不碰真實之 `~/.w-manage-ai/event/`.

### 限制與注意
- **中樞代收之前提**:首次訂閱前之事件由中樞寫入收件匣,須中樞本身為本版(正在執行之舊版中樞要結束後重新 `--ensure`);`_all` 廣播不代收,只送達當時已建立持久 session 之接收端.
- 中樞只綁本機迴路位址,但任何能讀 `token` 檔之本機行程皆可發布與接收;事件內容會進入接收端(含 Claude)之上下文,**只在信任之本機程式間使用**,不要轉送來源不可信之文字.
- 排程事件之 `time` 為到期時實際發布之時間,不是排程時間;中樞休眠或停機期間到期者,於中樞恢復時立即發布.
- **排程檔毀損或讀不到**:`timers.json` 不是合法 JSON 者,中樞啟動時改名保留為 `timers.json.corrupt-<時刻>` 並以空排程啟動(改名失敗即不啟動);被占用或無權限而讀不到者,於 3 秒內重試,仍讀不到即不啟動,不以空排程覆寫.個別條目不合格者只略過該筆,並於下一次存檔前複製保留原檔.保留檔存在期間,`eventHub --ensure` 於 stderr 提示其檔名,`ensureEventHub()` 之結果另帶 `keptTimers`;處理後移走該檔即不再提示.
- 一個對象同時只容一個接收端;要同時有 hook 與 `eventStream` 時用不同對象名,或改由其中一個負責.
- 對象名與 `id` 區分大小寫(主題與 clientId 亦然),但收件匣、對象鎖與收件匣內之檔以其為資料夾與檔名:於不分大小寫之檔案系統(如 Windows 之 NTFS,本套件於 Windows 實測 `Main` 與 `main` 為同一資料夾),僅大小寫不同者共用同一資料夾與鎖(只交付事件之 `target` 與訂閱名完全相同者及 `_all`),請固定使用同一寫法(建議全小寫).
- 中樞代收寫入收件匣失敗而重送者,若晚於接收端啟動時之首次核對,由週期核對(60 秒)通知.
- 命名規則(`<專案名>`、`<專案名>_<任務>`)為慣例,程式不驗前綴.
- `token` 檔一時讀不到(占用、權限)者不覆寫:中樞不啟動,發布端與接收端以「中樞不可連」回報並附原因.
- 中樞已在執行時若 `token` 檔被刪除或損毀,再執行 `eventHub.mjs --ensure` 所起之新行程會先寫入新 token 才因埠被占用而結束,原中樞仍以舊 token 運作而與新 token 不符,連線會失敗:此時結束原中樞(`hub.pid` 記其行程編號)後重新 `--ensure`.
- Claude session 被強制結束(如 `taskkill`)時,其已起之 hook 行程可能留下,持有該對象之接收端位置至其 `timeout` 結束,期間新 session 之 hook 因「已有等候者」而不叫醒;該行程之 pid 記於事件根目錄 `locks/<對象>.lock`,結束它即可(持有者已不存在之鎖立即可被接手).
- 發布端對「連線被拒」快速失敗;對「連得上卻不回應」則等滿 `timeoutMs` 才失敗.中樞停止時,接收端與 hook 於數秒內回報(每次最多約 3 至 5 秒收尾).
- 不含 `eventChannel`(MCP channel)與 `eventAutostart`(開機自動啟動中樞),中樞之常駐由使用者自行安排.

## Breaking changes

After 1.0.23:
- `switchClaude` backs up the global config and builds its new content before it writes the target credentials. If either fails, the switch is refused and neither live file has changed.
- `switchClaude` refuses a global config whose content is not a JSON object (`invalid global config: must be a JSON object`).
- When the global config can not be written, the live credentials are put back as they were before the switch and the original error is thrown. They used to stay on the target account. If putting them back also fails, the error has `code: 'SWITCH_INCOMPLETE'` and the original error as `cause`: run the same switch again.
- Switching to the account that is already active now checks `oauthAccount` in the global config. If it belongs to another account it is rewritten (with a backup) and `warnings` says so; `already` is still `true`.
- A lock that another process took over during the switch now stops the remaining writes with `code: 'LOCK_LOST'`. It used to be only a warning after everything was written. A lock taken over after the last write is still a warning.
- A stale lock folder is renamed to `<lock name>.stale-<time>-<pid>-<random>` in the same folder and checked before it is deleted; if it turns out to be a newer lock it is put back and counted as busy.
- The steps in the switch log are now numbered 1 to 5 (they were 1 to 4), and a line with the result of putting the credentials back follows a failed step 4.
- `switchClaude` leaves a small record (`_switching-<hash>.json` in the slots root: `{ from, to, at, record, wrote: false }`, no token) before it writes the target credentials, sets `wrote: true` once they are written, and removes it once both live files are written or put back. If it can not be written, nothing is switched; if it can not be updated, the live credentials are put back and the switch is refused. If the live credentials were put back but the record can not be removed, it is set back to `wrote: false`, and automatic rotation stays paused until the next switch by hand. While it is there with `wrote: true`, credentials without an `accountUuid` are taken as the account the unfinished switch was going to; they used to be saved into the slot of the previous account. With `wrote: false` the target credentials were never written, so they are taken as the account in the global config. In both cases the live credentials and the slot content they replace are first copied to `_backup` (the last 5 of each are kept), and `warnings` lists the three possible cases and what to do. If you signed in again in the meantime, the copy of the slot content may be an old token: sign in to that account again instead of putting it back. The advice of `captureClaude` differs from that of `switchClaude`: a capture leaves the record in place, so run `switchClaude` once, to any account, before you sign in again.
- An unfinished switch: `rotateClaude` and `startRotateClaude` return the new `action: 'switch-incomplete'` without querying any quota (it used to be `'not-in-list'`, or another account when the credentials had no `accountUuid`), and `claudeRotate.mjs` run once exits with 1. `switchClaude` with `expectFrom` rejects with `code: 'SWITCH_PENDING'`. `getActiveClaude` returns `''`, and `listClaude` marks the account the credentials belong to as active. If the record can not be read, `switchClaude` and `captureClaude` reject with `code: 'SWITCH_MARKER_UNREADABLE'`, after copying the live credentials and the slot credentials of the account in the global config to `_backup`; the message says what to do and in which order: sign in again, then put the slot of the account that switch was going to in order, and only then delete the record.
- When `switchClaude` fails after it had something to warn about, the error has a new key `warnings` (an array of texts), and `claudeSwitch.mjs` prints them after the reason.
- `captureClaude` finds the account of the live credentials the same way as `switchClaude`, so after an unfinished switch it saves them into the slot they belong to; a slot it can not read is then skipped and named in `warnings`. Without an unfinished switch it reads no other slot, as before. Its result has a new key `warnings`.
- `claudeSwitch.mjs` no longer exits with 4 for fewer than 2 usable accounts while a switch is unfinished: it runs the given switch, so that the unfinished one can be settled from the command line.
- `switchClaude` refuses to switch when `_active.json` exists but can not be read, also after an unfinished switch; nothing has changed then.
- `captureClaude` copies the credentials it replaces in the slot to `_backup` (`replaced-credentials.json.<time>.bak`, the last 5 are kept) first when they differ from the live ones (also when the same account only got a new token). If that copy can not be written, it rejects and the slot stays as it was; if the old credentials can not be read, the slot is still written and `warnings` says that no copy was kept.
- Each record in `_active.json` has a new key `id`, a random value that changes with every update. An unfinished switch counts as settled once that record has been updated since; the time in it is not compared. Records without `id` are still read.
- After an unfinished switch that had written the target credentials, a sign-in to a third account marks the slot of the account that switch was going to as possibly stale. It used to mark the previous account, whose slot had just been saved.
- A slot with a file that can not be read, is not valid JSON or does not contain an object (`null` included) no longer makes `listClaude` fail: its row has the new key `unreadable` (the file name), `email` is the folder name, `switchable` is `false`, and with `withQuota` the quota error is `'unreadable-slot'`. `switchClaude` and `rotateClaude` still refuse, now with a fixed message where `null` used to end in a `TypeError`; `loginClaude` likewise for the files of its staging folder.
- `switchClaude` updates the record of the active account before it reads the live files back. If they can not be read back after the usual retries, the error has `code: 'SWITCH_UNVERIFIED'` (it used to be the read error, and the previous slot was then marked stale).
- One failed update of the time of a lock no longer counts as losing the lock: it is updated again later, and `LOCK_LOST` is thrown only when the lock is gone, belongs to another process, or could not be updated for its whole stale time. The lock is then still removed at the end if it is our own. A check or removal that fails while a lock is released is retried for a moment; a lock that is still left behind is named in `warnings` (`lock not released: …`).
- Starting a watcher when the slots root is not writable now fails after the usual wait with `can not create lock _watch.lock (code X)`; it used to retry without a limit and block the process.
- Taking a lock: `EPERM`, `EACCES` and `EBUSY` (on Windows, another process is just deleting the lock folder) now count as busy and are retried. After the usual retries the message is the same as before (`can not create lock <name> (code X)`), so a folder that is really not writable is reported about 15 seconds later than before.
- A global config whose content is not a JSON object (`null` included) is now refused with the same fixed message by `listClaude`, `captureClaude`, `getActiveClaude`, `rotateClaude` and `loginClaude` too, before anything is written. `null` used to end in a `TypeError`.

After 1.0.20:
- Event functions called directly (`waitEvent`, `streamEvent`, `runHook`): `timeoutMin`, `remindMin` and `maxMinutes` that are given but invalid now reject with `EVENT_INVALID`. They used to be replaced by the default value. Omit the option (`undefined` or `null`) to get the default.
- `eventSend`: `at` rejects dates that do not exist (such as February 30) and times outside the range of `Date`; `meta` must be a plain object (a `Map`, `Date`, array or class instance is rejected).
- Event hub: a corrupt `timers.json` is kept as `timers.json.corrupt-<time>` instead of being overwritten. If `timers.json` or `token` exists but can not be read, the hub does not start (`HUB_START`); it used to start with no scheduled events.
- Event receivers: an inbox, notification record or owner record that can not be read makes the call fail with `EVENT_IO` instead of being treated as empty.
- "Not enough accounts" is now counted the same way everywhere: only usable accounts count (the active one, plus slots whose credentials are complete, whose login has not expired and which are not marked stale). `claudeSwitch.mjs` and `claudeRotate.mjs` exit with 4, and `rotateClaude` returns `action: 'single'`, when fewer than 2 accounts are usable even if more slots exist. The `single` result also has `slots` (number of accounts in the list).
- `listClaude`: `accessTokenExpiresInMin` and `refreshTokenExpiresInDays` of the active account come from the credentials in use, not from the copy in its slot.
- Path options (`configDir`, `slotsRoot`, `eventRoot`, `owner`, `hubScript` and so on) that are given but invalid are rejected instead of being replaced by the default.
- A stale lock folder that can not be removed now fails with `can not remove stale lock <name> (code X)` after the usual retries; it used to retry without a limit and block the event loop.

晚於 1.0.12 起:
- 事件接收端以對象名訂閱時綁定專案:不同專案同名即拒絕(離開碼 5);`EVENT_EXIT` 增 `owner: 5`.
- 中樞代收寄給具名對象之事件(首次訂閱即收到);收件匣因而可能含從未有接收端之對象.
- `switchClaude` 拒絕切到標記「可能過期」之槽位;`listClaude`、`captureClaude`、`rotateClaude`、`startRotateClaude` 會偵測外部切換、寫 `<槽位根>/_active.json`、於必要時取 Claude Code 之鎖並改槽位之 `meta.json`;`listClaude` 之列於標記時多 `stale: true` 且 `switchable` 為 `false`.
- 切換後提示改寫(附本行程所見之 `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG`).

1.0.4 起:
- 切換門檻預設由 100 改為 99.5(要維持舊行為請明給 `threshold: 100`).
- `emails` 改為選用,不給即取全部槽位(給了但無效者仍拒收).
- 有效帳號不足 2 個時回傳新之 `action: 'single'`(附 `reason`),不再嘗試切換.
- `startRotateClaude` 回傳由 `{ stop }` 增為 `{ stop, done }`,`stop` 事件新增 `reason`.
- `claudeRotate.mjs --interval` 須為整數分鐘,不認得之參數即拒收(離開碼 2).
- 新增相依套件 `w-data-csv`(解析 `schtasks` 之 CSV 輸出).

## Documentation
To view documentation or get support, visit [docs](https://yuda-lyu.github.io/w-manage-ai/global.html).
