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
- 適用:要不切換使用中之帳號,讓單次之 `claude -p` 改用另一個沒在使用之帳號(如先用掉其他帳號快重置之額度;`openClaudeIdle`,見〈借用另一帳號執行一次〉).
- 適用:要讓每個已存之帳號(含平時沒在使用者)隨時可切換、可查額度:定時維持各帳號之登入(`claudeKeep.mjs`、`keepClaude`;常駐之自動輪換已順帶執行,見〈維持各帳號之登入〉).
- 適用:要查目前使用中之帳號與各槽位之登入期限、各帳號可否切換(`switchable`)與額度,而不印出任何權杖.
- 適用:要知道各帳號每月贈送之 API 額度大約還剩多少、何時重置(由使用者所見之餘額與其後記下之花費推算,不連網,見〈每月贈送之 API 額度〉).
- 適用:要開機後常駐監看(Windows 工作排程器,本套件只產 XML 與唯讀查詢,不自行註冊).
- 適用:要讓本機之程式、排程或另一個 session 對某個互動中之 Claude Code session 發出事件,並在它閒置時叫醒它處理(本機 MQTT 中樞,只綁 127.0.0.1,見〈事件通知(本機)〉).
- 前提:切換與輪換至少要登入 2 個帳號;**可用**帳號(使用中者,以及憑證完整、登入未過期且未標記「可能過期」之槽位)不足 2 個時各函數與指令皆不動作並說明(輪換回傳 `action: 'single'`,指令離開碼 4);唯前一次切換未完成、前次換新中途被結束而待復原,或使用中之登入已失效而其槽位仍可用時,`claudeSwitch.mjs` 仍照常切換(見〈切換失敗與重試〉〈維持各帳號之登入〉).
- 不適用:要讓已開啟之 Claude Code session 一律不中斷地改用另一帳號(能否接續取決於環境變數 `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG`,非本套件所能控制,見〈切換後已開啟之 session〉).
- 不適用:派發 AI 任務、多家遞補、查詢額度本身,請用 w-dispatch-ai(本套件之額度查詢即經其 `getQuotaClaude`).
- 不適用:API 金鑰計費之帳號(本套件只處理訂閱登入之 OAuth 憑證;每月贈送之 API 額度只記帳推算,不存金鑰、不呼叫 API);也不自行刷新權杖、不送推論請求,過期之 access token 一律由 Claude Code 刷新(維持登入亦是執行 Claude Code 使其自行換新).
- 不適用:延長登入期限.一次登入約 30 天有效,換新 access token 不延長;到期須由使用者重新登入.
- 不適用(事件通知):跨機器之訊息傳遞(中樞只綁本機迴路位址)、讓 `claude -p` 等非互動 session 等候事件(它們不等候).

## API 一覽
<!-- wpt:api:start files=WManageAi.mjs -->

| 名稱 | 參數 | 說明 |
| --- | --- | --- |
| WManageAi.getClaudePaths | [opt], [opt.configDir], [opt.globalConfigPath], [opt.slotsRoot] | 取得Claude Code相關路徑與本套件之帳號槽位根目錄 |
| WManageAi.resolveClaudeExe | [opt], [opt.claudeExe] | 解析claude執行檔: opt.claudeExe > VS Code外掛內建之最新版claude.exe > PATH上之claude |
| WManageAi.loginClaude | [opt], [opt.email], [opt.claudeExe], [opt.slotsRoot] | 以Anthropic官方登入流程(claude auth login)登入一個Claude帳號並存成槽位, 不動目前使用中之帳號 |
| WManageAi.captureClaude | [opt], [opt.funGetQuota], [opt.switchLog] | 把目前使用中(Claude Code正在用)之帳號存成槽位(重寫該槽位, 清除其「可能過期」標記); 之前先偵測外部切換 |
| WManageAi.listClaude | [opt], [opt.withQuota], [opt.funGetQuota], [opt.switchLog] | 列出全部槽位與目前使用中之帳號(不含任何權杖) |
| WManageAi.getActiveClaude | [opt] | 取得Claude Code使用中帳號之名稱(不含任何權杖): 已有槽位者為其槽位夾名(同listClaude之email; 帳號之email其後改過者亦同), 沒有槽位者為全域設定所記之email |
| WManageAi.switchClaude | email, [opt], [opt.expectFrom], [opt.funGetQuota], [opt.switchLog], [opt.trigger], [opt.claudeExe] | 切換Claude Code使用中之帳號為指定email之槽位(不刷新任何權杖, 過期之access token由Claude Code自行以refresh token刷新) |
| WManageAi.keepClaude | [opt], [opt.claudeExe], [opt.funGetQuota], [opt.switchLog] | 維持本機已存之每個Claude帳號之登入有效: 執行一次即返回, 供排程或迴圈呼叫(建議每10分鐘一次); startRotateClaude已順帶執行, 不必另行呼叫 |
| WManageAi.rotateClaude | [opt], [opt.emails], [opt.threshold], [opt.includeScoped], [opt.funGetQuota], [opt.switchLog], [opt.claudeExe] | 檢查使用中帳號之額度, 達門檻即切換至清單中下一個可用之帳號; 執行一次即返回, 供排程呼叫; 要常駐定時檢查用startRotateClaude |
| WManageAi.startRotateClaude | [opt], [opt.intervalMs], [opt.onResult], [opt.onKeep], [opt.claudeExe], [opt.onTrace], [opt.stopAfterSwitch], [opt.singleton], [opt.stopPollMs], [opt.logPath] | 常駐定時檢查並依額度自動輪換帳號: 啟動後立即檢查一次, 其後於每次檢查結束後隔intervalMs再檢查(不重疊); 每次檢查同rotateClaude |
| WManageAi.openClaudeIdle | [opt], [opt.minUsed], [opt.maxActiveUsed], [opt.maxRuns], [opt.settings], [opt.funGetQuota], [opt.switchLog] | 不切換使用中之帳號, 借另一個沒在使用之帳號供單次之Claude Code行程使用: 挑選帳號, 登記為本行程借用中, 交出該次行程之環境變數與引數. 本函數不執行Claude Code, 由使用端以所交出者執行, 結束後呼叫close |
| WManageAi.restoreClaudeSession | sessionId, [opt] | 把借用另一帳號執行(見openClaudeIdle)之對話紀錄, 自各槽位移回使用中之設定資料夾, 使其可由使用中帳號續接; 供該次途中被終止而未呼叫close者補救 |
| WManageAi.getWatchClaude | [opt] | 取得本機現存且存活之監看者登錄(即以singleton啟動之startRotateClaude, 如claudeRotate.mjs --interval) |
| WManageAi.stopWatchClaude | [opt], [opt.timeoutMs], [opt.pollMs], [opt.onTrace] | 請現存之監看者自行停止, 並等它結束(不以殺行程停止: 殺在切換中途會使憑證與oauthAccount不一致) |
| WManageAi.setClaudeCredit | email, credit, credit.amount, credit.remaining, credit.resetAt, [credit.seenAt], [credit.timeZone], [opt] | 記下一個Claude帳號每月贈送之API額度: 使用者以該帳號登入Console(platform.claude.com)後, 於Billing頁所見之總額、剩餘與重置時刻 |
| WManageAi.addClaudeCreditUsage | email, usage, usage.usd, [usage.at], [usage.empty], [opt] | 記下一個Claude帳號之一筆API花費, 自其贈送額度之推算剩餘扣除 |
| WManageAi.listClaudeCredits | [opt] | 列出已設定之各Claude帳號每月贈送之API額度, 剩餘為推算, 不連網 |
| WManageAi.removeClaudeCredit | email, [opt] | 移除一個Claude帳號之贈送額度設定, 已記下之花費紀錄不動 |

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
- 切換時取用 Claude Code 自身之資料夾鎖(`.oauth_refresh.lock` 等),與其權杖刷新互斥;切換前把使用中帳號之最新憑證寫回其槽位,保住已輪替之 refresh token(槽位為較新之登入者除外);寫入各檔之前當場核對鎖仍為自己持有,已被他方接手即不再寫入(見〈切換失敗與重試〉).
- 與 w-dispatch-ai 之訂閱額度閘門並用時:其額度帳記有帳號識別,換帳號後於最長 30 分鐘(`accountCheckMs`)內自動作廢;要立即生效,切換後呼叫 w-dispatch-ai 之 `forgetQuota(store, 'claude')`.

## 用法

### 命令列
```alias
node claudeLogin.mjs b@x.com                  //開官方登入頁登入第二個帳號並存成槽位(不動使用中之帳號)
node claudeCapture.mjs                        //把目前使用中之帳號存成槽位
node claudeList.mjs                           //列出槽位與使用中帳號, 標示可切換者(不含權杖); 可用帳號不足2個時另印說明(寫明槽位數與其中可用者)
node claudeList.mjs --quota                   //另列各帳號額度(唯讀查詢, 不刷新權杖; 登入已過期者標示過期, 不查)
node claudeSwitch.mjs b@x.com                 //切換使用中帳號; 可用帳號不足2個時印說明並以離開碼4結束, 不切換(例外見〈何時用 / 不適用〉之前提)
node claudeRotate.mjs                         //檢查一次, 達99.5%即換下一個(全部槽位, 供工作排程器呼叫)
node claudeRotate.mjs --emails a@x.com,b@x.com --threshold 95   //只在指定清單內輪換, 自訂門檻
node claudeRotate.mjs --interval 1 --until-switched             //每1分鐘檢查, 切換成功後結束(偵測並自動切換)
node claudeRotate.mjs --interval 5 --log ./watch.log            //常駐, 每5分鐘檢查, 並記錄於檔(逾1 MB輪替為 .1)
node claudeRotate.mjs --status                //查本機監看者(pid、模式、心跳、間隔、門檻、log)
node claudeRotate.mjs --stop                  //請監看者自行停止並等其結束(不殺行程); 正在換新者處理完才停止, 最多約120秒
node claudeKeep.mjs                           //維持各帳號之登入一次, 逐帳號印結果(供工作排程器呼叫, 建議每10分鐘一次)
node claudeKeep.mjs --interval 10             //常駐, 每10分鐘一次(1至1440之整數); 已有自動輪換之監看者者不必另起
node claudeKeep.mjs --status                  //查維持登入之監看者; --stop 為請其自行停止(同上, 最多約120秒)
node claudeAutostart.mjs --xml ./watch.xml    //產製開機常駐監看之工作排程XML(Windows; 只產檔與印註冊指令, 不自行註冊)
node claudeAutostart.mjs --status             //唯讀查詢該工作排程是否已註冊與其狀態
node claudeAutostart.mjs --remove             //只印刪除指令, 不自行刪除
node claudeCredit.mjs                         //列出各帳號每月贈送之API額度之推算剩餘(--set、--add、--remove見〈每月贈送之 API 額度〉)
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

離開碼:`0` 正常(未達門檻、已切換、已有監看者、監看正常結束;`claudeKeep.mjs` 之使用中之登入屬於另一帳號而已存回其槽位或備份、未能確認所屬帳號〔`unconfirmed`〕與略過亦屬此類);`1` 執行失敗、查不到額度、未能確認使用中之登入屬於哪個帳號(`claudeRotate.mjs` 只檢查一次時)、前一次切換未完成(只檢查一次時)、停止請求逾時、有帳號未成、其槽位讀不到或認不出使用中之登入屬於哪個帳號(`claudeKeep.mjs` 執行一次時)、帳號不明或紀錄檔讀不到(`claudeCredit.mjs`);`2` 參數錯誤(不認得之參數,如 `--help`,亦屬此類);`3` 清單內已無可用帳號;`4` 本機可用帳號不足 2 個;`5` 有帳號須重新登入(只有 `claudeKeep.mjs` 執行一次時).

開機常駐監看:`claudeAutostart.mjs --xml` 產出之工作排程(型態 B 常駐,`PT0S` 不限時,`IgnoreNew`,開機觸發加每 10 分鐘心跳,`S4U` 於 session 0 執行故無視窗,UTF-16LE 含 BOM),依其印出之 `schtasks /create` 指令於**系統管理員終端機**註冊(S4U 註冊須管理員);已有監看者時心跳新起者立即離開,不會疊加.切換為整機生效,故整機一個監看者即足;新開之 session 與不續接之 `claude -p` 改用新帳號,已開啟之 session 能否接續見下節.

### 維持各帳號之登入
access token 約 8 小時到期,沒在使用之帳號無人換新,其後查不到額度;使用中之帳號由 Claude Code 自行換新,但最新之憑證只在它自己之設定資料夾,槽位內者漸舊.`keepClaude`(`claudeKeep.mjs`)逐帳號處理一次:

| 帳號 | 情形 | 處置(結果之 `state`) |
| --- | --- | --- |
| 使用中 | 使用中之憑證屬於該帳號而槽位所存者不較新(比較見下),且使用中之兩份檔皆已靜止(判定見下) | 存回槽位(`saved`) |
| 使用中 | 兩份檔尚未靜止(可能正在登入或切換) | 本次不存回(`settling`);沒有槽位、槽位讀不到者亦先回此狀態,靜止後才回報:登入途中收錄,會收到分屬兩個帳號之兩份檔 |
| 使用中 | 認不出使用中之登入屬於哪個帳號(見下〈認不出使用中帳號〉) | 備份使用中之憑證(`unknown`,`reason` 寫明備份與處置);須先以 `claudeLogin` 登入要使用之帳號.全域設定沒有帳號者,該列之 `email` 為空字串 |
| 使用中 | 本機檔案佐證不了使用中之權杖屬於該帳號(判定見下),存回之前以該權杖查其帳號而查不到 | 本次不存回(`unconfirmed`),下次再試;不算失敗 |
| 使用中 | 同上而查得屬於另一帳號,或權杖與另一帳號之槽位所存者相同(不必查);不論全域設定所記帳號之槽位較新或較舊,皆先認定所屬 | 存回實際所屬帳號之槽位(`saved`),槽位已是最新(`current`)或為較新之登入(`slot-newer`)者不寫;該帳號沒有槽位者備份使用中之憑證(`no-slot`).全域設定不動,不算失敗;該列之 `reason` 為 `the live login belongs to another account`,並警告指名兩個帳號與處置,見下〈使用中之登入屬於另一帳號〉.該帳號之槽位讀不到者亦備份,而為 `failed`,並警告以 `claudeLogin` 重新登入該帳號 |
| 使用中 | 使用中之登入已被清空(換新被拒) | `relogin`;其槽位改照沒在使用者處理,`reason` 與 `slot`(`{ state, reason, switchable }`)寫明其現況:可切換過去(`usable`)、可能過期(`stale`,access token 到期後自動試換一次)、讀不到(`unreadable`)、換新未成(`failed`)或亦須重新登入(`relogin`) |
| 使用中 | 槽位已是最新;槽位為其後另以 `claudeLogin` 重新登入者(比較見下) | 不動(`current`;`slot-newer`) |
| 使用中 | 使用中之憑證或槽位所存者沒有登入期限,而槽位所存者之 access token 較晚到期(無從確認是否同一次登入) | 槽位不動(`current`),備份使用中之憑證並警告 |
| 使用中 | 尚無槽位(槽位夾為空或只剩 `meta.json` 者同);槽位內之檔讀不到,或有憑證而沒有可用之帳號資訊 | 備份使用中之憑證,不代為建立或重建槽位(`no-slot`,須自行收錄;`unreadable`,須以 `claudeLogin` 重新登入該帳號).槽位根目錄尚不存在者不備份 |
| 沒在使用 | access token 尚未到期 | 不動(`valid`) |
| 沒在使用 | access token 已到期(剩 60 秒以下)而登入未過期,含標記「可能過期」者 | 以其槽位為 `CLAUDE_CONFIG_DIR` 執行 `claude mcp list`,由 Claude Code 自行換新(`renewed`,標記一併清除) |
| 沒在使用 | 另一設定資料夾正在使用,使用中之兩份檔尚不屬同一帳號,或正由另一行程借用(見〈借用另一帳號執行一次〉) | 不換新(`in-use`):同一份登入只可由一處換新,否則另一處之權杖作廢 |
| 皆有 | 登入已過期,或槽位換新被拒而憑證遭 Claude Code 清空 | `relogin`,不再嘗試,**須由使用者重新登入** |
| 沒在使用 | access token 已到期,而另一槽位存有同一份登入(該槽位之 `.claude.json` 或 `meta.json` 讀不到者亦同) | 不換新(`failed`):換新其一即使另一作廢 |
| 皆有 | 網路不通、逾時、槽位寫不進去等 | `failed`,原有憑證不變,下次再試 |
| 皆有 | 槽位正由另一行程換新或寫入 | 本次略過(`busy`) |
| 沒在使用 | 槽位內之檔讀不到,或有憑證而沒有可用之帳號資訊(`.claude.json` 之 `oauthAccount` 不存在,或其 `emailAddress` 不是 email) | 本次略過(`unreadable`) |

- **使用中之登入之處置**:維持、切換、自動輪換、收錄四種操作依同一次序,由同一組函數判定,只有第四步各異:①認定使用中之登入屬於哪個帳號(見下〈權杖屬於哪個帳號之查詢〉),不因哪一份較新而略過;②與該帳號之槽位比較新舊;③存回該槽位,或於沒有槽位、槽位讀不到時備份;④其後才判定目標可否切換、更正全域設定、拒絕或回報.故收錄,以及切換於取得鎖之後,雖被拒絕,只要已認定所屬,使用中之登入皆已保住,訊息或警告寫明存於何處.切換之目標有下列五種情形者不在此列:沒有槽位、槽位之憑證無效、登入已過期、槽位讀不到、正由另一行程借用(見〈借用另一帳號執行一次〉);取得 Claude Code 之鎖之前即拒絕,不動任何檔,使用中之登入未存回亦未備份.
- **帳號之名稱**(登入、維持、切換、自動輪換、收錄、列表、`getActiveClaude` 共用):帳號識別(`accountUuid`)相同即同一帳號;已有槽位者,名稱一律為槽位夾名,帳號之 email 其後改過者亦同:存回原有之槽位,不另建槽位、不改夾名,尚無槽位者才以全域設定之 email 為名.任一方沒有帳號識別者以 email 比對(槽位所記者或夾名).切換之目標、`expectFrom` 與輪換之 `emails` 可給槽位夾名或現在之 email:先比對夾名,比不到而恰有一個槽位記有該 email,或該 email 即全域設定所記者,對到該帳號之槽位.同一帳號有數個槽位者(舊版於帳號改 email 後另建),輪換只算一個帳號.
- **可作帳號名稱之 email**:名稱即資料夾名,故 email 含控制字元或格式字元(零寬、雙向控制等看不出之字元)、以點結尾,或其第一個點之前為 Windows 保留之裝置名(如 `con.a@example.com`、`nul.b@example.com`;不分大小寫、不分平台)者不可用,登入與指定帳號時拒收.既有槽位夾名如此者內容不動:列表照列而 `unreadable` 為 `folder name`(`claudeList.mjs` 標 `[名稱不合規則]`),不可切換、不換新,其餘帳號不受影響.使用中者為此種帳號時,仍可以 `claudeSwitch` 切換到其他帳號(先備份其登入並警告;要再使用它,於 Claude Code 登入),收錄與自動切換則拒絕並說明.帳號之 email 其後已改為合規則而只有夾名不合者,登入、收錄或切換時另建以現在之 email 為名之槽位,原夾不動.
- **比較新舊**:登入期限相差在 1 分鐘以內者為同一次登入(換新不延長登入),以 access token 之到期時刻較晚者為新.不是同一次登入者,槽位之登入期限晚逾 1 天,或較晚而其 access token 亦較晚到期,為槽位較新.槽位較新者一律不寫;為較新之登入而即將切往別處(切換、自動輪換)者,先備份使用中之憑證並警告存於何處,因其後使用中之檔即被覆寫.任一份沒有登入期限者,亦以 access token 之到期時刻較晚者為新,惟無從確認是否同一次登入:槽位較早者寫入,之前先備份槽位原有者;槽位較晚者不寫,改備份使用中之憑證並警告.分不出孰新者(到期時刻相同而內容不同等),維持登入不動使用中帳號自己之槽位,切換與收錄則寫入並先備份槽位原有者;所屬為另一帳號而其槽位沒有到期時刻者視為槽位較新,不寫而備份使用中之憑證.
- **不送訊息、不耗額度**:`claude mcp list` 只使 Claude Code 啟動並換新權杖;本套件不呼叫權杖端點.成敗只看換新後之憑證內容,不看離開碼.
- **靜止之判定**:憑證檔滿 60 秒未再變動;全域設定亦滿 60 秒未再變動,或其帳號與本套件所記之使用中帳號(`_active.json`)相同而該紀錄已滿 60 秒(同時開多個 Claude Code 者,全域設定可能一直在變).
- **權杖屬於哪個帳號之查詢**(維持、切換、自動輪換、收錄共用):憑證不帶帳號識別時,全域設定之 email 不足以證明憑證屬於該帳號.權杖與任一槽位所存者相同者(不看憑證檔內之其他內容;帳號資訊或 `meta.json` 讀不到之槽位,其憑證檔讀得到即照比),即屬該槽位之帳號,不連網;登入期限與全域設定所記帳號之槽位完全相同(同一次登入之換發)而沒有其他槽位之登入期限相差在一分鐘以內者,亦不查;其餘(在 Claude Code 重新登入過、該帳號尚無槽位或其憑證已無效、兩個帳號先後於一分鐘內登入)於寫入槽位之前以該權杖查一次(連網,唯讀,不換新,最多 10 秒;查詢期間不持槽位鎖,自動輪換仍持有輪換鎖,其間另一次輪換為 `busy`;查得之後憑證又變者再查一次).各操作依查得結果之處置見〈切換失敗與重試〉之「認定之查證」.可用 `opt.funGetQuota` 換成其他來源,其要求見〈程式〉.
- **使用中之登入屬於另一帳號**(全域設定記甲,而權杖屬於乙):維持登入把它存回乙之槽位,取代另一次登入者先備份;乙沒有槽位或槽位讀不到者備份為 `_backup/kept-live-credentials.json.<時間>.bak`(同一次登入只留最新之一份,見下〈備份〉,故長期如此亦不擠掉其他帳號之備份).全域設定不動,故 Claude Code 仍顯示甲而實際使用乙.處置:要使用甲,執行 `node claudeSwitch.mjs <甲>`;甲沒有槽位、槽位讀不到、其登入已不可用,或已標記「可能過期」者(見〈外部切換偵測〉),切換過去必遭拒絕,須先執行 `node claudeLogin.mjs <甲>`:此時警告與指令之輸出皆不建議切換到甲,該列另分別帶 `noSlot: true`、`unreadable`(檔名)、`relogin: true`、`stale: true`;要繼續使用乙,執行 `node claudeSwitch.mjs <乙>`,只更正全域設定;乙沒有槽位或槽位讀不到者先執行 `node claudeLogin.mjs <乙>`,或(沒有槽位者)切換到要使用之帳號.切換一律先保住使用中之登入.
- **已核對為最新**:使用中憑證與槽位相同者,每換一次帳號只記一次(改寫該槽位之 `meta.json`,不改憑證,不印不記日誌);其後於 Claude Code 內改登另一帳號時,該槽位不標記「可能過期」而可直接切換回來(見〈外部切換偵測〉).
- **何時執行**:`claudeRotate.mjs --interval`(`startRotateClaude`)自啟動起每滿 10 分鐘,於該次檢查之後順帶執行一次,不必另行設定;單次之 `claudeRotate.mjs` 不執行.沒有常駐自動輪換者,以排程每 10 分鐘呼叫 `claudeKeep.mjs`,或以 `--interval` 常駐(一台一個;執行中才啟動自動輪換者,其間略過).兩種常駐者皆只印有動作、須處置或內容改變者.
- **須重新登入者**:`claudeKeep.mjs` 以離開碼 `5` 結束並逐帳號寫明處置,`claudeList.mjs` 於該列標 `[須重新登入]`:使用中者於 Claude Code 執行 `/login`,其餘執行 `node claudeLogin.mjs <email>`(會開瀏覽器,須由使用者操作).使用中之登入被清空而其槽位仍可用者,`claudeList.mjs` 於該列標 `[使用中之登入已失效]`,兩個指令皆寫明另可執行 `node claudeSwitch.mjs <email>` 切換過去,不必重新登入;其槽位可能過期者註明到期後自動試換,讀不到者指出檔名.
- **執行時間**:沒有待換新者不到一秒(須查權杖屬於哪個帳號時另加至多 10 秒).每個待換新之帳號實測約 3 至 15 秒:以約 2.5 秒完成之替身執行檔量得,處理器負載約四成時約 3.5 秒,更忙時 6 至 15 秒;**隨機器負載而變**,真實者另加網路往返.上限約 110 秒(等槽位鎖 20 秒、執行時限 60 秒、結束並確認整棵行程樹皆已結束 30 秒);行程清單列得慢或列不出者亦不逾此上限,只是警告未能確認.某帳號逾時者,同次其餘待換新者留待下次.**呼叫端自設時限者,請給[帳號數 × 110 秒]以上**,理由見下一點.
- **不得強制結束**:換新中之行程(`claudeKeep.mjs`、常駐之 `claudeRotate.mjs`、呼叫 `keepClaude` 者)被強制結束時,Windows 上其所起之 Claude Code 隨之結束;恰在新權杖已核發而尚未寫入槽位者,舊權杖已作廢而新權杖遺失,**該帳號須重新登入**(下一次執行即回報 `relogin`).故呼叫端不得以過短之時限結束它;停止常駐者用 `--stop`;`claudeKeep.mjs`(單次與常駐)及常駐之 `claudeRotate.mjs` 收到 `SIGINT`(Ctrl+C)、`SIGTERM` 時,處理完進行中之帳號才結束,其間再收到者不中斷(Windows 之 `taskkill`、工作管理員不發送此訊號).
- **中途被結束後之復原**:換新之前先於槽位根目錄留下 `_renewing-<槽位夾名>.json`(該帳號之帳號資訊與原有檔名,不含權杖),完成後移除.中途被結束者,下一次取得槽位鎖者(維持、切換、收錄、登入)據以恢復該槽位之 `.claude.json`、移除多出之檔,並清除寫到一半之暫存檔(其中可能為憑證之副本).復原之前 `claudeList.mjs` 可能標該槽位 `[讀不到 .claude.json]`,執行一次 `node claudeKeep.mjs` 即可.
- **與切換互斥**:換新後舊權杖立即作廢,故換新、切換、收錄、登入以槽位鎖(`<槽位根>/_slots.lock`)互斥,見〈切換失敗與重試〉之 `SLOTS_BUSY`.等候期間不取 Claude Code 之鎖,不影響使用中之 Claude Code.寫入與刪除槽位內各檔之前,當場核對槽位鎖仍為自己持有;已被接手者(如電腦睡眠過久)其後不寫不刪,該帳號為 `failed`(`lock lost: _slots.lock`),由其後取得槽位鎖者復原.換新之子行程結束不了者,續持槽位鎖至其結束,至多 5 分鐘;此上限只在本行程仍在執行時成立:單次執行之 `claudeKeep.mjs` 結束後,該鎖於約 15 秒後判為殘留而可由他方接手.
- **子行程**:工作目錄為空夾(免載入專案之 MCP 設定),不帶入 `CLAUDE`、`ANTHROPIC` 開頭之環境變數;其輸出不寫入日誌.結束後移除槽位內多出之檔與資料夾(換新之前即有者不動),`.claude.json` 恢復為只含 `oauthAccount`.
- **備份**:換新被拒、換得之內容毀損或屬他帳號者,換新前(或所換得)之原文存於 `<槽位根>/_backup/renew-credentials.json.<時間>.bak`;使用中者存回時蓋掉之另一次登入(含無從確認是否同一次者)存為 `kept-credentials.json.<時間>.bak`;使用中之登入未存回槽位而須另留一份者(所屬帳號沒有槽位、槽位讀不到、認不出所屬,或見上〈比較新舊〉),維持與收錄將使用中之憑證存為 `kept-live-credentials.json.<時間>.bak`,切換者存為 `credentials.json.<時間>.bak`(認不出所屬而拒絕者同前).各檔名留 5 份.憑證之各種備份(含切換與收錄所留者)皆適用:既有備份與新存者為同一次登入(登入期限完全相同)而較舊或相同者,由新者取代,換新多次亦只占一份;既有者較新則兩份皆留.憑證沒有登入期限者無從認定是否同一次登入,每次換新各占一份,逾 5 份即刪去較早者.備份含權杖,請勿外傳.
- **認不出使用中帳號**(有憑證而全域設定沒有帳號,且憑證無從辨認):先備份使用中之憑證,再於 `reason` 或 `warnings` 寫明備份之檔名與處置,切換與收錄拒絕時之訊息亦同.先以 `claudeLogin` 登入該帳號,使其槽位自有一份登入,再於 Claude Code 登入:後者會蓋掉使用中之登入.維持登入以 `accounts` 內 `state` 為 `unknown` 之一列回報(全域設定沒有帳號者,`email` 為空字串且列於最前),其餘帳號照常,執行一次之離開碼為 `1`.查得之帳號尚無槽位,而其 email 恰為另一帳號之槽位夾名者(後者之 email 已改),不得混為同一帳號,亦依此處置.憑證又沒有登入期限可與各槽位相較者,換新任一槽位皆可能使使用中者作廢,故其餘帳號照常列出而一律不換新(原應換新者為 `in-use`).使用中之檔讀不到,或前一次切換未完成時,整次不動作並說明(`error` 或 `switch-incomplete`).
- **已知限制**:憑證自帶帳號識別而與全域設定所記者不同時,維持登入不存回、不備份亦不換新這兩個帳號(`in-use`):同一狀態也出現於登入進行到一半之時.Claude Code 目前所寫之憑證不帶帳號識別,故只會見於以其他方式產生之憑證檔;以 `claudeSwitch` 切換一次即存回並更正.

### 借用另一帳號執行一次
`openClaudeIdle` 不切換使用中之帳號,只讓單次之 `claude -p` 使用另一個沒在使用之帳號;使用中帳號與已開啟之 session 皆不變.常見用途:另一帳號之額度即將重置而尚有剩餘者先用掉;剛換下而快用盡者用盡.本套件只挑選帳號、登記「借用中」並交出該次行程之環境變數與引數,不執行 Claude Code,不複製憑證.範例(與 w-dispatch-ai 之 `dispatchClaude` 並用,借到就用,額度用盡則以使用中之帳號續接)見〈程式〉.

- **挑選**:可切換過去(同 `listClaude` 之 `switchable`)而沒有其他設定資料夾正在使用之帳號中,取已用百分比最高而未用盡者;已用百分比之算法同自動輪換(全帳號視窗中最高者,單一模型之視窗不計).

| 選項 | 預設 | 說明 |
| --- | --- | --- |
| `minUsed` | `0` | 所借帳號至少須已用之百分比;給 `95` 為只用快用盡者 |
| `maxActiveUsed` | `90` | 使用中帳號已用達此百分比者不借:其即將換帳號,所借者可能正是要換過去者 |
| `maxRuns` | 剩餘百分比進位,至少 1 | 同一帳號同時借用之上限(跨行程合計) |
| `settings` | `[]` | 另要併入之設定物件陣列,只取各物件之 `hooks` |

- **沒借到**:resolve 為 `{ ok: false, reason }`,不算錯誤,照原有方式以使用中之帳號執行即可.選項無效、檔案讀不到、等不到槽位鎖者 reject.

| `reason` | 意義 |
| --- | --- |
| `watching` | 本機有自動切換之監看者:執行期間可能切換到所借之帳號 |
| `switch-incomplete` | 前一次切換未完成 |
| `active-unknown` | 沒有使用中之帳號、查不到其額度,或判定期間一再改變 |
| `none` | 沒有其他可借之帳號(未登入、登入已過期、可能過期、讀不到等) |
| `active-high` | 使用中帳號已用達 `maxActiveUsed` |
| `empty` | 其他帳號皆已用盡 |
| `idle-unknown` | 未用盡者皆查不到額度;access token 已到期者亦屬此(不代為換新,定時執行維持登入者不致如此) |
| `not-near` | 查得到者皆未達 `minUsed` |
| `busy` | 符合者之借用數皆已達 `maxRuns` |

- **借用期間之保護**:同一份登入分在兩處使用者,換新其一即使另一作廢而須重新登入,故借用中之帳號不可切換過去(`ACCOUNT_BORROWED`)、不列為自動輪換之候選、維持登入不換新它(`in-use`)、登入該帳號者不存入其槽位;`listClaude` 之該列帶 `borrowed: true`,`claudeList.mjs` 標 `[借用中]`.使用中帳號切換到第三個帳號不受影響.
- **登記**:存於 `<槽位根>/_borrow/`,只有行程代號、時刻與槽位名,沒有權杖.隨 `close` 釋放;借用之行程結束(含被強制結束)者自動失效,不須清理.**故呼叫 `openClaudeIdle` 之行程須活到該次 Claude Code 結束**,不可借了就結束而讓 Claude Code 獨自執行.
- **該次行程所見之設定**:設定資料夾為該帳號之槽位,故沒有使用端之全域設定與記憶.交出之引數帶入家目錄(其 `CLAUDE.md` 與技能)與全域設定檔之 `hooks`;全域設定之其餘各項(權限、環境變數、模型等)不帶入,須自行以引數給予.另已給 `--settings` 者,改由 `settings` 併入,不要給兩個 `--settings`.
- **對話紀錄**:寫在槽位內,`close({ sessionId })` 移回使用中之設定資料夾後才可由使用中之帳號續接(`--resume`,並加 `--allow-account-switch`).借用之行程被強制結束而未移回者,於該次 Claude Code 結束後以 `restoreClaudeSession(sessionId)` 移回.兩者皆回傳 `{ moved, left }`:目標已有同名而內容不同者不覆寫,留在槽位並計入 `left`.
- **遮去帳號名稱**:`env` 與 `args` 之路徑含帳號之 email 與使用者名稱,寫入紀錄檔或顯示之前須遮去.

### 切換後已開啟之 session
整台換帳號(手動或自動輪換)後,已開啟之 session 能否接續取決於環境變數 `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG`(2026-12-18 實測):

- **生效者**(值為 `1`,須在該 session 之行程啟動時即有):已開啟之 session 於新帳號接續(接續即把對話紀錄送至新帳號).
- **未生效者**:命令列互動 session 停在帳號選單(Exit／Change login／Copy／Continue and don't ask again),須有人選擇;`claude -p` 以 `--resume`/`--continue` 續接他帳號開始之 session 須加 `--allow-account-switch`.
- 新開之 session 與不續接之 `claude -p` 不受影響.

`claudeSwitch.mjs` 與 `claudeRotate.mjs` 於實際切換後另印一行提示,並附**本行程所見**之該變數值(`1`、`(未設)` 等;其他 session 之行程所見可能不同).

### 外部切換偵測(槽位可能過期)
以 VS Code 外掛或 `/login` 切換帳號不經本套件,切離之帳號最新之權杖未寫回其槽位;Claude Code 使用中會輪替 refresh token,之後以槽位換回該帳號即可能裝入已失效之權杖.

- 本套件每次切換後記下使用中帳號(`<槽位根>/_active.json`,只含 email、帳號識別、時間與每次更新皆不同之隨機識別);`claudeList`、`claudeSwitch`、`claudeRotate`(每次檢查)與 `claudeCapture` 先比對使用中帳號與紀錄,不符即把**紀錄中之先前帳號槽位**標記「可能過期」,並更新紀錄.前一次切換停在寫入目標憑證之後,而其後以第三個帳號重新登入者,被切離的是該次切換之目標帳號:標記其槽位,切換時剛寫回之先前帳號槽位不標記.先前帳號沒有槽位(含空夾或只剩 `meta.json`)者不必標記.其槽位讀不到、有憑證而沒有可用之帳號資訊,或標記寫不進去者:`claudeSwitch` 照常切換(前兩者一律標記;寫不進去者於 `warnings` 指名該帳號,請以 `claudeLogin` 重新登入,切往該帳號者仍以 `SLOT_STALE` 拒絕),其餘只警告而不更新紀錄,下次再判.
- **查得使用中之登入屬於另一帳號者亦同**(〈維持各帳號之登入〉之查詢):全域設定所記之帳號實已被切離,維持登入、切換、自動輪換、收錄皆照上述標記其槽位(近期由維持登入存回或核對為最新者同樣不標記).此時全域設定仍記該帳號,維持登入不試換其槽位;以 `claudeSwitch` 切換一次(切往實際所屬之帳號者只更正全域設定)之後才照常試換.
- `claudeList` 於該列標 `[可能過期]` 並印處置;`claudeSwitch`(`switchClaude`)拒絕切到該槽位(目前使用中者除外,**不設強制旗標**);`claudeRotate` 略過該候選,並於輸出與切換日誌註明.
- 處置:請使用者重新登入該帳號(`node claudeLogin.mjs <email>`);該帳號再度成為使用中者而由本套件存回其槽位時,標記亦隨之清除.
- 維持登入(見〈維持各帳號之登入〉)於該槽位之 access token 到期後自動試換一次:仍有效者即清除標記,已失效者改標 `[須重新登入]`.切離之前已由維持登入存回或核對為與使用中者相同,且該憑證距到期逾 10 分鐘者,槽位即為最新,不標記(以 Claude Code 不早於到期前 10 分鐘換新為前提);紀錄之後由槽位自己換新者亦不標記.
- 限制:兩次本套件操作之間切走又切回(A→B→A)偵測不到;本套件首次看到之前就發生之切換偵測不到.

### 切換失敗與重試
切換須改兩份檔:使用中憑證(`.credentials.json`)與全域設定(`.claude.json`)之 `oauthAccount`,兩者須屬同一帳號.`switchClaude` 之 Promise 於下列情形拒絕(`claudeSwitch.mjs` 以離開碼 1 結束).失敗之前已有警告者,錯誤另帶 `warnings`(字串陣列),`claudeSwitch.mjs` 於失敗訊息之後以「注意: …」列出;重試時不一定再出現,請當次處置:

| 情形 | 兩份檔之狀態 | 處置 |
|---|---|---|
| 使用中帳號之紀錄(`_active.json`)存在而讀不到(訊息為 `can not read _active.json (code …)`),備份全域設定失敗,寫不進下述之標記,或全域設定之內容不是 JSON 物件(含 `null`) | 皆未動 | 排除原因後再切換 |
| 憑證寫妥後更新下述之標記失敗,或寫入全域設定失敗 | 使用中憑證已還原為切換前之原文(切換前沒有憑證檔者,移除剛寫入之檔),以原錯誤拒絕 | 排除原因後再切換 |
| 上一列之還原亦失敗 | 不一致:使用中憑證為目標帳號,全域設定仍為原帳號;錯誤之 `code` 為 `SWITCH_INCOMPLETE`,`cause` 為原錯誤 | 對同一目標再執行一次切換 |
| 持鎖期間鎖被他方接手(如行程停頓過久),或鎖之時間連續更新失敗已達其殘留判定(單次失敗只於稍後再更新) | 不再寫入該鎖所保護之檔;錯誤之 `code` 為 `LOCK_LOST`.此時已寫入目標憑證者,憑證鎖仍在即還原,否則為 `SWITCH_INCOMPLETE`.槽位寫到一半者見下〈槽位之寫入次序〉 | 再執行一次切換(收錄、登入者重做該次動作;`loginClaude` 之錯誤帶 `staging`,該次登入仍在該暫存資料夾) |
| 回讀核對失敗:兩份檔皆已寫入,而核對時讀不到檔(被他方占用等,已重試) | 皆已是目標帳號,使用中帳號之紀錄亦已更新;錯誤之 `code` 為 `SWITCH_UNVERIFIED`,`cause` 為原錯誤 | 以 `claudeList` 查看使用中帳號,通常不必重做 |
| 回讀核對失敗:讀得到而使用中憑證不是目標帳號 | 核對前已被他方改寫;訊息為 `verify failed: …` | 以 `claudeList` 查看使用中帳號後再決定是否切換 |
| 行程於寫入兩份檔之間被強制結束 | 不一致,同 `SWITCH_INCOMPLETE`;Claude Code 之四個鎖資料夾與槽位鎖亦留在原位 | 等約 1 分鐘(逾鎖之殘留判定)再對同一目標執行一次切換;立即重試者會以 `lock busy` 拒絕 |
| 槽位正由另一行程換新或寫入,等約 30 秒仍等不到(訊息為 `the account slots are being renewed or written by another process, please try again in a few minutes`) | 皆未動,槽位亦未動;錯誤之 `code` 為 `SLOTS_BUSY`(`captureClaude` 亦同;`rotateClaude` 為 `action: 'busy'`;`loginClaude` 等約 120 秒,該次登入留在 `staging` 所指之暫存資料夾) | 稍候再執行;換新一個帳號約 3 至 15 秒(隨機器負載而變),其子行程結束不了時至多約 5 分鐘(換新之行程已結束者,約 15 秒後即可接手) |
| 未完成切換之標記毀損或讀不到 | 皆未動,槽位亦未動;錯誤之 `code` 為 `SWITCH_MARKER_UNREADABLE`,訊息指出檔名.拒絕之前已把使用中憑證與全域設定所記帳號之槽位憑證備份至 `<槽位根>/_backup/`(檔名同下述) | 依序:**①**於 Claude Code 以要使用之帳號重新登入;**②**前次切換之目標帳號(見切換日誌)若不是重新登入者,其槽位可能是舊權杖,**以 `claudeLogin` 重新登入該帳號**,或確認 `_backup/` 內之 `credentials.json.<時間>.bak`(取重新登入之前所備份者)屬該帳號後,蓋回其槽位之 `.credentials.json`;**③**最後才自槽位根目錄刪除該檔並切換.略過①者,使用中憑證會當成全域設定所記帳號之憑證存入其槽位;②移到③之後者,③若正是切往該帳號,裝入使用中者即為舊權杖,下次切離時又蓋回②所處置之槽位 |
| **目標帳號或使用中之登入所屬帳號**之槽位內有檔讀不到、不是合法 JSON、內容不是物件(含 `null`)或沒有可用之帳號資訊(`oauthAccount` 不存在,或其 `emailAddress` 不是 email) | 皆未動;訊息含 `slot <槽位夾名>: can not read …`、`can not parse …`、`invalid …: must be a JSON object` 或 `… has no account profile (oauthAccount)`,只帶檔名 | 以 `claudeLogin` 重新登入訊息所指之帳號,不論其是否使用中;為使用中帳號者,使用中之憑證已先備份,訊息寫明檔名(為目標帳號者於取得鎖之前即拒絕,未備份).其他帳號之槽位讀不到者不影響切換,只於 `warnings` 註明(`slot <槽位夾名> skipped: <檔名> can not be read`) |
| 須查證使用中憑證屬於哪個帳號而查不到(離線、逾時等),且為自動輪換(給了 `expectFrom`) | 皆未動;錯誤之 `code` 為 `OWNER_UNCONFIRMED`(`rotateClaude` 為 `action: 'owner-unconfirmed'`) | 連線恢復後於下次檢查再試;急需者手動切換 |
| 同上而為手動切換,只憑全域設定之 email 認定,又有槽位之憑證檔讀不到(它可能正是所屬者) | 皆未動,使用中之憑證已先備份;訊息為 `can not identify the live account while a slot can not be read (…); a copy of its credentials was kept in …` | 連線恢復後再切換,或先以 `claudeLogin` 重新登入該槽位之帳號 |
| 認不出使用中之憑證屬於哪個帳號(憑證自帶之帳號識別與各槽位、全域設定皆不符,或全域設定沒有帳號而又查不到) | 皆未動,使用中之憑證已先備份;訊息同上而不含槽位名(`claudeCapture`、`claudeKeep` 亦同此訊息) | 先以 `claudeLogin` 登入該帳號,使其槽位自有一份登入,再於 Claude Code 登入或切換 |
| 目標帳號沒有槽位(槽位夾為空或只剩 `meta.json` 者同)、槽位之憑證無效,或登入已過期(訊息為 `target account not found in slots: …`、`target slot has invalid credentials: …`、`target login has expired: …`) | 皆未動,槽位亦未動;取得鎖之前即拒絕,使用中之登入未存回亦未備份(目標槽位讀不到者同,見上) | 訊息指名須登入之帳號:執行 `node claudeLogin.mjs <帳號>` 後再切換.不要改於 Claude Code 執行 `/login`,該動作會蓋掉使用中之登入 |
| 目標槽位標記「可能過期」,或本次應標記而寫不進去 | 皆未動,使用中之登入已存回所屬帳號之槽位(沒有槽位者已備份);錯誤之 `code` 為 `SLOT_STALE`.使用中之登入屬於另一帳號者,`warnings` 指名兩個帳號與存放處 | 以 `claudeLogin` 重新登入目標帳號 |
| 目標帳號正由另一行程借用(見〈借用另一帳號執行一次〉) | 皆未動;取得 Claude Code 之鎖之前即拒絕,使用中之登入未存回亦未備份.錯誤之 `code` 為 `ACCOUNT_BORROWED`(`rotateClaude` 不列它為候選;`loginClaude` 登入該帳號者亦以此拒絕,該次登入留在 `staging` 所指之暫存資料夾) | 借用之行程結束後再切換(登入者再登入一次) |
| 使用中之兩份檔於讀取期間一再變動(訊息為 `the live credentials keep changing, please try again later`) | 皆未動 | 通常為登入或切換正在進行,稍候再執行 |
| 收錄時查得使用中之憑證屬於另一帳號,或其權杖與另一帳號之槽位所存者相同(不必查) | 皆未動,使用中之憑證已存回實際所屬帳號之槽位(沒有槽位或槽位讀不到者已備份),不存入全域設定所記之帳號;後者之槽位標記「可能過期」;錯誤之 `code` 為 `OWNER_MISMATCH`,訊息指名實際所屬之帳號、存放處與處置 | 以 `claudeSwitch` 切換:切往實際所屬之帳號者繼續使用它(只更正全域設定),或切往要使用之帳號.實際所屬之帳號沒有槽位或槽位讀不到者,以 `claudeLogin` 登入它 |

- **未完成切換之標記**:寫入目標憑證之前,先於槽位根目錄留下 `_switching-<憑證檔路徑之雜湊>.json`(`{ from, to, at, record, wrote: false }`,不含權杖;`record` 為當時使用中帳號紀錄之識別,沒有紀錄或其內容毀損者為空字串;紀錄存在而讀不到者不切換),憑證寫妥後改為 `wrote: true`,其後才寫全域設定,兩份檔皆寫妥或已還原後移除;故停在中途時,之後仍知道目標憑證是否已寫入、使用中憑證屬於哪個帳號.使用中憑證已還原而標記移除不了者,改回 `wrote: false`(其後不會再把使用中憑證認成目標帳號),並於切換日誌註明;自動輪換因而暫停,至下一次手動切換為止.
- **槽位之寫入次序**(切換、收錄、維持、登入共用):帳號資訊、憑證、來源.原有之憑證不屬所寫之帳號者(別的帳號、毀損或不知屬誰),先移走再寫.故中斷於任一處者,槽位所存為該帳號之舊憑證、新憑證,或沒有憑證(列為須重新登入),不會成為一個帳號之憑證配另一個帳號之資訊.其後下一次維持登入即存回使用中之登入;仍未存回者(恰中斷於移走之後、寫入帳號資訊之前,或該槽位於中斷之前即讀不到),再收錄或登入一次即重建.
- **使用中憑證屬於哪個帳號**(四種操作共用):依序為憑證之 `accountUuid`、權杖與某槽位所存者相同(見〈維持各帳號之登入〉之「權杖屬於哪個帳號之查詢」)、有標記、其 `wrote` 為 `true` 且全域設定之帳號仍為 `from` 者為其 `to`、全域設定所記之帳號(名稱見〈維持各帳號之登入〉之「帳號之名稱」).全域設定之帳號已不是 `from`(他方已重新登入或補寫),或使用中帳號之紀錄於留下標記之後更新過(該次切換已了結,只是標記刪不掉;比對紀錄之識別,不比時刻,故不受時鐘回調影響)者,標記作廢並移除;沒有紀錄或讀不到者仍視為未完成.其他槽位毀損不影響收錄,`claudeCapture` 亦可用以重建使用中帳號自己毀損之槽位(原有之憑證檔先備份;該檔讀得到而較新者不重建,須以 `claudeLogin` 重新登入);有未完成之切換時,讀不到之槽位於 `warnings` 註明.
- **認定之查證**:憑證不帶 `accountUuid`,且本機檔案佐證不了上述認定者(判定見〈維持各帳號之登入〉之「權杖屬於哪個帳號之查詢」),寫入槽位之前先查一次該權杖屬於誰,依結果處置.所屬帳號之槽位夾為空或只剩 `meta.json` 者,視為沒有槽位:

  | 查得 | 維持登入 | 切換 | 收錄 |
  |---|---|---|---|
  | 即所認定之帳號 | 存回(槽位所存者較新時不覆寫;取代另一次登入者先備份為 `_backup/kept-credentials.json.<時間>.bak`) | 同左,寫回該帳號之槽位;槽位為較新之登入而切往別處者,先備份使用中憑證(`_backup/credentials.json.<時間>.bak`)並警告 | 同左,存入;未覆寫者結果帶 `slotKept: true` 並警告 |
  | 另一帳號,有其槽位 | 存回該帳號自己之槽位(判定與寫入同上),全域設定不動;不算失敗,`warnings` 指名兩個帳號與處置 | 同左;全域設定所記帳號之槽位之憑證不動,照常切換,`warnings` 指名兩個帳號,`from` 為實際所屬者 | 同左,再以 `OWNER_MISMATCH` 拒絕收錄為全域設定所記之帳號 |
  | 另一帳號,沒有其槽位或槽位讀不到 | 使用中憑證備份為 `_backup/kept-live-credentials.json.<時間>.bak`,並警告;沒有槽位者請切換到要使用之帳號,或以 `claudeLogin` 登入該帳號,讀不到者以 `claudeLogin` 重新登入該帳號 | 使用中憑證備份為 `_backup/credentials.json.<時間>.bak`;沒有槽位者照常切換,並警告請以 `claudeLogin` 登入該帳號;讀不到者拒絕,處置同左 | 備份同維持登入,再以 `OWNER_MISMATCH` 拒絕 |
  | 查不到 | 不存回(`unconfirmed`),下次再試 | 手動:照所認定者寫回,之前先把該槽位原有之憑證備份為 `_backup/unconfirmed-credentials.json.<時間>.bak`,並警告.自動輪換:不切換(`owner-unconfirmed`),下次檢查再試 | 存入全域設定所記之帳號(原有之憑證備份見下),並警告 |

  查得為另一帳號者,全域設定所記帳號之槽位依〈外部切換偵測〉標記「可能過期」,故切換之目標即該帳號者以可能過期拒絕(`SLOT_STALE`;拒絕之前使用中之登入已存回或備份),先以 `claudeLogin` 重新登入.切換之目標即查得之帳號者,照「目前已是該帳號」處理,並更正全域設定之帳號資訊.
- **收錄覆寫槽位之前先備份**:所存槽位原有之憑證與使用中者不同時(同一帳號換發權杖後之收錄亦然),先存於 `<槽位根>/_backup/replaced-credentials.json.<時間>.bak`,既有備份為同一份或同一次登入之較舊者由新存者取代,留最近 5 份;檔名與下述警告所指者不同,故反覆收錄不會擠掉後者.備份寫不進去即拒絕,槽位不動;原有之憑證讀不到者(已重試)仍重寫,並於 `warnings` 註明未留備份.登入(`claudeLogin`)存回之槽位原有者不是該帳號之憑證時(夾名為該 email 而屬另一帳號,或已毀損、無從確認)亦同,並於 `warnings` 註明;同一帳號重新登入者,原有者即為所取代之登入,不備份.
- **登入未完成**:登入行程起不來或未完成(如關閉登入頁)者,所建之暫存資料夾(`<槽位根>/_login-<時間>`)隨即刪除;其中已有憑證檔,或登入完成而未能存入槽位者保留,錯誤之 `staging` 為其路徑(內含權杖,處置後請自行刪除).
- **對同一目標再執行一次即修復**:憑證存回目標帳號之槽位(不寫進先前帳號之槽位),先備份再補寫全域設定之 `oauthAccount`,`already` 仍為 `true`,`warnings` 有一筆 `global config oauthAccount was not the active account, rewritten`.直接切換至其他帳號亦可.此時 `claudeSwitch.mjs` 不受「可用帳號至少 2 個」之限制,照常執行所指定之切換(全部例外見〈何時用 / 不適用〉之前提).
- **有未完成之切換而只憑標記或全域設定之 email 認定者**(憑證不帶 `accountUuid` 且權杖已換發;已查得其帳號者照上表,不在此列):離線無從分辨下列三種可能,故寫回槽位之前先把兩份原文存於 `<槽位根>/_backup/`:使用中憑證(`credentials.json.<時間>.bak`)與所認定帳號之槽位原有之憑證(`slot-credentials.json.<時間>.bak`),各留最近 5 份(剛寫入者一定保留,不因時鐘回調而被當成最舊者刪除;內容與既有者相同時亦重寫,故警告所指者為最近一份),`warnings` 另有一筆 `the last switch did not finish and …`,寫明認定為哪一個帳號與其後之處置;處置依警告來自切換或收錄而不同,見表下.備份含權杖,請勿外傳.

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
- 內容:觸發來源(手動、輪換(單次)、輪換(監看)、程式庫呼叫)、from -> to、本機 Claude Code 版本、查詢使用中之憑證屬於哪個帳號之結果(須查證時)、取鎖與各步驟之成敗、警告、失敗時之錯誤類別與代碼(取鎖失敗、鎖被接手者另附鎖檔名)、還原使用中憑證之結果、結束結果(已切換、未切換及原因、失敗);`claudeList`、`claudeRotate`、`claudeCapture` 偵測到外部切換時另記一行「外部切換偵測: …」;常駐監看因前一次切換未完成而暫停、恢復時各記一行.
- 維持登入(含自動輪換所順帶者)之每個動作與失敗各記一行(`維持登入: 換新 b@x.com 成功`、`維持登入: 存回 a@x.com 成功`、`維持登入: b@x.com 須重新登入(登入憑證已不可用), 不再嘗試` 等);沒有動作者不記.使用中之登入屬於另一帳號者,存回時記一行 `維持登入: 存回 b@x.com 成功`(所屬之帳號).須重新登入、讀不到,以及使用中之登入屬於另一帳號而未寫入槽位者,常駐者於第一次見到時各記一行,其後狀態未變者不重複記(相同之失敗亦同);單次執行者只印於畫面,不記日誌(換新當次被拒者除外).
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

### 每月贈送之 API 額度
Claude 之 Max 與 Ultra 訂閱每月另贈一筆 API 額度(Max 100 美元、Ultra 200 美元,每個付款週期重置,未用完即作廢;[官方說明](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers),2026-12-26 查).本套件記下使用者所見之餘額,減去其後記下之花費,推算各帳號現在還剩多少:

```alias
node claudeCredit.mjs --set a@x.com --amount 200 --remaining 120.75 --reset "2027-01-20 09:30"   //記下現在於 Billing 頁所見之總額、剩餘與重置時刻(依本機時區解讀)
node claudeCredit.mjs --add a@x.com --usd 1.23                                                   //其後每花一筆即記一筆(美元)
node claudeCredit.mjs                                                                            //逐帳號列出推算之剩餘
// => a@x.com  剩 119.52 / 200 美元(推算)  重置: 2027-01-20 09:30(UTC+8)  依 2027-01-02 10:00(UTC+8) 所見
node claudeCredit.mjs --remove a@x.com                                                           //移除該帳號之設定
node claudeList.mjs --quota                                                                      //已設定之帳號, 於其額度列之後多印一列
// =>     額度 API 贈送(每月): 剩 119.52 / 200 美元(推算)  重置: 2027-01-20 09:30(UTC+8)
```

- **為何不能自動查**:餘額只顯示於 Console(platform.claude.com)之 Billing 頁(〈促銷額度〉),官方沒有查詢介面.
- **為何是上限**:只扣得到以 `--add`(`addClaudeCreditUsage`)記下之花費,於別處使用而沒有記下、或記為查不到金額(`usd: null`)者無從扣除.再看一次 Billing 頁並重新 `--set` 即校正:以新的時刻為起點,先前之花費不再計.
- **多個帳號、多個組織如何分清楚**:每個訂閱方案只連結一個 Console 組織,每個組織只收一個方案之額度.以**該帳號**登入 Console,於 Billing 頁看促銷額度之重置期日與金額(該帳號有數個組織者逐一切換查看,只有所連結者有這筆額度),再以同一帳號之 email 記下.
- **互動使用之 Claude Code 不適用這筆額度**,它與訂閱之 5 小時、7 天額度無關;故自動輪換、切換與維持登入都不看它,用完亦不影響切換.
- **重置**:重置時刻一到即回到總額,只計該次重置後之花費.其後每月同日同時重置,該月沒有這一天者取月底,下個月仍回到原日.「同日同時」以 Billing 頁所示之當地時刻為準:時區取設定時之本機時區並一併存下(程式可另以 `timeZone` 指定),夏令時間開始或結束後當地時刻不變;該時刻恰因夏令時間開始而不存在者往後推移,因其結束而出現兩次者取較早.
- **官方回覆餘額不足時**:以 `addClaudeCreditUsage(email, { usd: null, empty: true })` 記下,其後剩餘為 0,直到下一次重置或重新設定.
- **帳號**:須為本機已知者(有槽位或使用中),以槽位夾名為名,不分大小寫;帳號之 email 其後改過者,給舊的或現在之 email 皆記於同一筆.槽位移除後設定**仍留著**(照樣列出、可記花費),以 `--remove` 移除;要重新設定則該帳號須先有槽位或為使用中.
- **檔案**:設定存於 `<槽位根>/_credit.json`,花費逐筆附加於 `<槽位根>/_credit.jsonl`(不自動清理),只有帳號名稱、金額、時刻與時區,沒有金鑰、組織編號或權杖;多個行程可同時記.任一檔讀不到或內容不合者以錯誤回報(寫明檔名,花費檔另寫明列號),不當成沒有設定或沒有花費,亦不覆寫(沒有任何設定時不需要花費檔,故不讀它);此時 `claudeList.mjs --quota` 之其餘內容照常,只有該列印 `讀不到`.修正該檔,或刪除後依 Billing 頁重新 `--set`.

### 程式
```js
import wma from 'w-manage-ai'

//列出槽位與使用中帳號(switchable: 本機至少2個帳號, 且該帳號登入有效、未標記可能過期, 才可切換; 標記者另帶stale: true, 須重新登入者另帶relogin: true, 使用中之登入已被清空者其帳號之列另帶signedOut: true與slotState而active為false, 槽位內有檔讀不到或格式不合者另帶unreadable: 檔名)
let ls = await wma.listClaude()
console.log(ls.map((s) => `${s.email}${s.active ? ' *' : ''}${s.switchable ? ' (可切換)' : ''}`))

//另帶額度(唯讀查詢): 每列多quota與quotaState('ok'、'expired'、'error'), 及apiCredit(每月贈送之API額度之推算, 未設定為null, 讀不到為{ error })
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
    onKeep: (k) => { //每10分鐘順帶維持各帳號之登入之結果, 同keepClaude
        console.log(k.accounts.map((a) => `${a.email}:${a.state}`).join(' '))
        // => a@x.com:current b@x.com:renewed
    },
})
//done於停止(手動或自動)並移除登錄後resolve
let d = await h.done
console.log(d.reason) // => 'switched'、'manual'、'requested'或'superseded'
//手動停止(等進行中之檢查結束): await h.stop()

//維持各帳號之登入一次(供排程或迴圈呼叫; startRotateClaude已順帶執行); 一個帳號失敗不影響其他, 只有參數無效時reject
let k = await wma.keepClaude()
for (let a of k.accounts) {
    console.log(a.email, a.state, a.reason)
    // => b@x.com renewed
}
let relogin = k.accounts.filter((a) => a.state === 'relogin') //須由使用者重新登入者

//查詢與請求停止本機之監看者(以寫請求檔通知它自行結束, 不殺行程)
let w = await wma.getWatchClaude() // => { pid, mode, threshold, intervalMs, startedAt, heartbeatAt, log } 或 null
let s = await wma.stopWatchClaude() // => { ok, state: 'none'|'stopped'|'gone'|'timeout', watcher }

//每月贈送之API額度: 記下Billing頁所見者, 其後每次花費記一筆, 列出推算之剩餘(不連網)
await wma.setClaudeCredit('a@x.com', { amount: 200, remaining: 120.75, resetAt: '2027-01-20T09:30:00+08:00' }) //另可給seenAt(預設現在)、timeZone(預設本機時區)
await wma.addClaudeCreditUsage('a@x.com', { usd: 1.23 }) //查不到金額者給usd: null; 官方回餘額不足者給empty: true
let cs = await wma.listClaudeCredits()
// => [{ email: 'a@x.com', amount: 200, remaining: 119.52, usedPercent: 40.24, resetAt: '2027-01-20T01:30:00.000Z', seenAt: '…', unknown: 0, empty: false, estimated: true }]
await wma.removeClaudeCredit('a@x.com') // => { email: 'a@x.com', removed: true }
```

不切換使用中之帳號,借另一個帳號執行一次(見〈借用另一帳號執行一次〉);與 w-dispatch-ai 並用,借到就用,額度用盡則以使用中之帳號續接:

```js
import { randomUUID } from 'crypto'
import wma from 'w-manage-ai'
import wda from 'w-dispatch-ai'

//run, 執行一次派工: opt同dispatchClaude(extraArgs不含--settings, 另要之hooks由idle.settings給; env不含CLAUDE_CONFIG_DIR與ANTHROPIC_開頭者), idle同openClaudeIdle
let run = async (prompt, opt = {}, idle = {}) => {
    let args = opt.extraArgs ?? []
    let b = await wma.openClaudeIdle(idle)
    if (!b.ok) { //沒借到: 以使用中之帳號執行
        return wda.dispatchClaude(prompt, opt)
    }
    let id = randomUUID() //自訂對話識別, 移回紀錄與續接皆用它
    let r = null
    let c = null
    try {
        r = await wda.dispatchClaude(prompt, { ...opt, env: { ...b.env, ...opt.env }, extraArgs: [...args, ...b.args, '--session-id', id] })
    }
    finally {
        c = await b.close({ sessionId: id }) //移回對話紀錄並釋放借用; 須於該次執行結束後
    }
    if (r.ok || r.errorType !== 'quota') {
        return r
    }
    //所借帳號之額度用盡: 以使用中之帳號接續同一對話; 沒有紀錄可移回者(尚未開始即用盡)重新執行
    return c.moved > 0
        ? wda.dispatchClaude('額度用盡而中斷, 已換另一帳號: 接續原任務做完.', { ...opt, extraArgs: [...args, '--resume', id, '--allow-account-switch'] })
        : wda.dispatchClaude(prompt, opt)
}

let r = await run('檢查本專案之測試並列出缺漏', { model: 'sonnet' }, { minUsed: 95 })
console.log(r.ok)
```

測試或改接其他額度來源時,以 `funGetQuota` 注入額度(格式同 w-dispatch-ai 之 `getQuotaClaude`),例如虛擬「使用中帳號已達 100%」以驗證自動切換;以 `onTrace` 觀察每次檢查之事件(`start`、`check`、`result`、`error`、`keep`、`heartbeat`、`wait`、`stop`).

注入之 `funGetQuota` 亦供維持登入、切換、自動輪換與收錄查詢使用中之權杖屬於哪個帳號(何時查見〈維持各帳號之登入〉;`switchClaude`、`captureClaude` 亦接受此參數):此時以 `funGetQuota('', { useProfile: true, timeoutMs, configDir })` 呼叫(`configDir` 只在設定資料夾由 `opt` 或環境變數指定時才給),只看回傳之 `email`.**該值須為該權杖實際所屬之帳號,不得取自本機檔案;查不到即回空字串**:它決定是否改寫槽位,填錯會把一個帳號之權杖存進另一個帳號之槽位.只供額度而不知帳號之來源,須查證時即為查不到,自動輪換因而不切換.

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
- **中止(`signal`)**:`waitEvent({ target, signal })`、`streamEvent({ target, signal, … })` 之 `signal` 須為 `AbortSignal`(未給、`undefined` 與 `null` 即不中止),其他值拒收;任何時候中止(呼叫前即已中止,或取鎖、等候交接、連線、等待期間)皆隨即結束並釋放對象鎖與連線,不標記任何事件為已通知:`waitEvent` 回 `aborted`,`streamEvent` 照正常結束回傳.
- **中樞代收**:寄給具名對象之事件,中樞於轉發之同時寫入該對象之收件匣,故對象從未有接收端連過時,首次訂閱即收到;`_all` 不代收(對象集合無法事先得知).代收之事件屬其後成為擁有者之專案(他專案仍被拒).寫收件匣失敗最多重送 5 次,之後記 `hold-failed` 於 `hub.log` 並放行(不使中樞停滯).`eventHub.mjs --ensure` 回報「已執行」前會等中樞就緒(代收之訂閱已完成,至多 5 秒).
- **事件**:`{ id, target, type, source, time, content, meta }`.`target` 為對象名(英數、底線、連字號,1 至 64 字元;Windows 保留之裝置名如 `CON`、`NUL`、`COM1` 不分大小寫、不分平台皆不可)或 `_all`(廣播,各對象各收一份);`type` 1 至 64 字元、不含空白;`content` 為字串,**上限 16 KiB(UTF-8 位元組,逾者拒絕)**;`meta` 為選用之一般物件(序列化後至多 4096 位元組);`id` 預設為 UUID,可自給(英數、底線、連字號,1 至 128 字元,**須以英數起首**——以底線起首者會與收件匣內之記帳檔如 `_notified.json` 相撞;同 `id` 重送只通知一次);`time` 為發布之實際時間(排程者為到期發布時).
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
    token                    隨機憑證(中樞首次啟動就緒時寫入; 本機同一使用者之程式持有它即可發布與接收)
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
- `token` 檔於中樞就緒(已綁定埠並持有資料庫)後才寫入;啟動失敗之一方不建立亦不改動它.中樞已在執行時 `token` 檔被刪除或損毀者,執行中之中樞不會重寫,各端連線會失敗,`--ensure` 亦啟動失敗:把該檔還原為原內容即恢復;原內容已不可得者,結束原中樞(`hub.pid` 記其行程編號)後重新 `--ensure`.
- Claude session 被強制結束(如 `taskkill`)時,其已起之 hook 行程可能留下,持有該對象之接收端位置至其 `timeout` 結束,期間新 session 之 hook 因「已有等候者」而不叫醒;該行程之 pid 記於事件根目錄 `locks/<對象>.lock`,結束它即可(持有者已不存在之鎖立即可被接手).
- 發布端對「連線被拒」快速失敗;對「連得上卻不回應」則等滿 `timeoutMs` 才失敗.中樞停止時,接收端與 hook 於數秒內回報(每次最多約 3 至 5 秒收尾).
- 不含 `eventChannel`(MCP channel)與 `eventAutostart`(開機自動啟動中樞),中樞之常駐由使用者自行安排.

## Breaking changes

After 1.0.29:
- `startRotateClaude`: stopping runs once. The `stop` event is sent once, with the reason of the first call, and every call of `stop` returns the same promise, also a call made from `onTrace` while it handles the `stop` event.
- Event targets: the project root that owns a target is now compared by its real location also when the folder does not exist yet, or is reached through a link whose target is missing. Two paths that lead to the same place are the same project. Folders that exist are compared as before.
- Event files: a file whose parent folder is itself a file now counts as not there on every system. It used to count as unreadable on systems that report `ENOTDIR`.
- `claudeAutostart.mjs --xml`: special characters in paths are written as numeric references (`&#x26;`) instead of names (`&amp;`). The task is the same; if you compare the file, compare the parsed values.
- `keepClaude` and the functions that restore a slot: the `code` in a message is a known system code or `unknown`.

After 1.0.28:
- New: `openClaudeIdle` lends an account that is not in use to a single run of Claude Code, without switching the account in use, and `restoreClaudeSession` moves the transcript of such a run back. Nothing below about lent accounts applies while nobody uses `openClaudeIdle`.
- While an account is lent, `switchClaude` to it is refused with `code: 'ACCOUNT_BORROWED'`, and so is `loginClaude` for that account (the login stays in `staging`). `rotateClaude` skips it (candidate `state: 'borrowed'`), `keepClaude` does not renew it (`in-use`), its row in `listClaude` has the new key `borrowed: true` with `switchable: false`, and `claudeList.mjs` prints `[借用中]`. An older version does not know about lent accounts: when you update, stop a running watcher first (`node claudeRotate.mjs --stop`) and start it again afterwards.
- The live credentials and the global config are now read as of one moment: when the credentials change while both are being read, they are read again. When they keep changing, `switchClaude`, `captureClaude`, `rotateClaude`, `listClaude` and `getActiveClaude` reject with `the live credentials keep changing, please try again later`, and `keepClaude` reports it as an error. Before this, a login or renewal by Claude Code at that moment could make them save the credentials of one account to the slot of another.
- Relative paths are now fixed when the function is called: `switchLog` and `claudeExe` of every function that takes them, `hubScript` of `ensureEventHub`, and `--log` of `claudeRotate.mjs`. They used to be resolved when they were used, so changing the working directory in between sent them to another folder. Nothing changes for absolute paths, or for a command name without a folder such as `claude`.
- `getEventHookConfig` and `eventHookConfig.mjs`: `eventRoot` (`--event-root`) is written to the hook command as an absolute path, because the hook runs in the folder of whatever project is open. Like `owner`, a relative one is now also refused when the path of the working directory has a character that is not allowed in the hook command.

After 1.0.27:
- Event targets: a name that Windows reserves for a device (`CON`, `PRN`, `AUX`, `NUL`, `COM0` to `COM9`, `LPT0` to `LPT9`, in any case) is now refused with `EVENT_INVALID` (exit code 2 on the command line) on every platform, by everything that takes a target: sending, `waitEvent`, `streamEvent`, `runHook`, acknowledging, closing and `getEventHookConfig`. Such a name used to be accepted. Use another name on both sides; names that only contain such a word (`my-con`) still work.
- Account names: an email with control or format characters (zero width, bidirectional marks), one that ends with a dot, and one whose part before the first dot is a reserved device name (`con.a@example.com`) can no longer be used as an account name. `loginClaude` rejects such an account with `login finished but the email of this account can not be used as an account name` (the error has `staging`), and the functions that take an email reject it as invalid. A slot folder that already has such a name is left as it is: `listClaude` still lists it, now with `unreadable: 'folder name'` and `switchable: false`, `keepClaude` reports it as `unreadable` and does not renew it, and `rotateClaude` skips it (candidate `state: 'unreadable'`). There is no replacement for such an account in this package. If it is the one in use, `switchClaude` to another account still works: its login is copied to `_backup` first and `warnings` says so; `captureClaude` and `rotateClaude` refuse and say why. If the email of the account is valid now and only the folder name is not (the email was changed later), `loginClaude`, `captureClaude` and `switchClaude` save it to a new slot named after the email it has now, and leave the old folder as it is.
- `waitEvent` and `streamEvent`: a `signal` that is given but is not an `AbortSignal` is now rejected with `EVENT_INVALID` (`invalid opt.signal: must be an AbortSignal`); it used to be ignored. Pass a real `AbortSignal`, or leave it out. Aborting now works at any time: before the call, while waiting for the lock or a handover, and while connecting. It used to have no effect until the hub was connected, so the call could end with `hub-down` or keep waiting; now the state is `aborted` (`streamEvent` returns as usual), and the lock and the connection are released at once.
- `streamEvent` does not call `onEvents` any more once it has started to end; events that arrive at that moment stay unread for the next receiver.
- When `lockStaleMs` is short, the lock is now refreshed at least every third of it (`min(lockHeartbeatMs, lockStaleMs / 3)`), so that a running receiver is not taken for a dead one. Nothing changes with the default values.
- `keepClaude`: when the live credentials can not be matched to any account and the global config names none, the result is now `action: 'done'` with a row for every account (after the row with `email: ''` and `state: 'unknown'`), and accounts that would have been renewed are `in-use`. It used to be `action: 'error'` with no rows. Nothing is renewed in either case. If you looked at `action` to notice this, look for a row with `state: 'unknown'` instead; `claudeKeep.mjs` still exits with 1 (or with 5 when another account has to sign in again).
- `loginClaude`: when the slot holds credentials that can not be told to be of the account that signed in, they are copied to `_backup` (`replaced-credentials.json.<time>.bak`) first, and `warnings` says so. They used to be overwritten without a copy. If that copy can not be written, the slot stays as it was and the login is kept in the staging folder.
- `loginClaude`: when the login process can not be started or ends with an error and has not written any credentials, its staging folder is now deleted and the error has no `staging`. Check for `err.staging` before you use it.
- `loginClaude` compares the live account of the given `configDir` and `globalConfigPath` before and after the login. It used to look at the default folders.
- Event hub: the `token` file is written once the hub is ready (it has its port and its database), not before. A hub that can not start no longer creates or replaces it, so it can not lock out the one that is running. If the `token` file of a running hub is lost or damaged, starting again fails until you stop that hub or put the file back.
- Credentials files with a byte order mark at the start are now accepted wherever a slot is written, and are stored unchanged. Text that is not valid JSON is refused with a fixed message instead of the message of the JSON parser.
- `getEventHookConfig` and `eventHookConfig.mjs`: `owner` is checked after it was made absolute. A relative `owner` is now also refused when the path of the working directory has a character that is not allowed in the hook command (a double quote, a backquote, `$`, `%` or a control character); only the relative path itself used to be checked. Run it from another folder, or rename that folder.
- `getEventHookConfig` and `claudeAutostart.mjs --xml` write a very small `remindMin` or `--threshold` (below 0.000001) as a plain decimal. It used to be written like `1e-7`, which the commands that read it refuse. Create the settings or the task again if you used such a value.

After 1.0.24:
- New: `keepClaude` and `claudeKeep.mjs` keep the login of every stored account usable. `startRotateClaude` (`claudeRotate.mjs --interval`) now does the same every 10 minutes, right after a check: it runs `claude mcp list` for accounts that are not in use and whose access token has expired, and writes to the slots. There is no option to turn it off. A single `rotateClaude` does not do this. The result of each run is passed to `opt.onKeep`, and `claudeRotate.mjs` prints what was done or needs attention.
- `keepClaude`, `switchClaude`, `rotateClaude` and `captureClaude` may ask once which account the live token belongs to before they write it to a slot (`getQuotaClaude` with `useProfile`, read only, up to 10 seconds). The slot lock is not held meanwhile; `rotateClaude` keeps its own rotation lock, so another rotation gets `busy`. They ask only when the credentials carry no account id and the local files can not show the owner: the account has no slot, its slot has no usable credentials, the login in it does not end at exactly the same time as the live one, or the login in another slot ends within a minute of the live one. When a slot holds the same token as the live credentials, the owner is known without asking: other content of the file does not matter, and a slot whose `.claude.json` or `meta.json` can not be read is compared as well. Everything else still works offline. `switchClaude` and `captureClaude` accept `opt.funGetQuota` for this. If you pass your own `funGetQuota`, the `email` it returns must be the real owner of the token, or an empty string when unknown.
- The four operations handle the login in use in the same order: find out which account it belongs to, compare it with the slot of that account, save it there (or keep a copy in `_backup`), and only then do their own part. So when `switchClaude` refuses the target after it has taken the locks, or `captureClaude` rejects, a login whose owner is known has already been saved or copied, and the message or `warnings` say where. Four kinds of target are refused before any lock is taken, and nothing is saved or copied then: a target without a slot, with invalid credentials, with an expired login, or with a slot that can not be read.
- `switchClaude`: the messages for a target without a slot, with invalid credentials or with an expired login now name the account and the command, for example `target account not found in slots: run claudeLogin b@x.com to add it first`. They used to end with `please run login first` or `please run login again`. In the same way, `rotateClaude` and `startRotateClaude` now report accounts in `emails` that have no slot as `accounts not found in slots: run claudeLogin for each of them first`; the accounts are listed in `missing` as before.
- Copies of credentials in `_backup`: under every file name, a new copy now replaces the older copies of the same login (the login ends at exactly the same time and the access token expires earlier or at the same time), because their tokens no longer work once it was renewed. A copy that is newer than the one being written stays. The last 5 of each file name are kept as before. Credentials without the end date of the login can not be matched this way, so each renewal of them takes one of the 5.
- When the live token belongs to another account than the one in the global config, `switchClaude`, `keepClaude` and `captureClaude` save it to the slot of its real owner, unless that slot holds something newer; another login that is replaced there is copied to `_backup` first (`kept-credentials.json.<time>.bak`). When that account has no slot (an empty slot folder, or one with only `meta.json`, counts as none) or its slot can not be read, the live credentials are copied to `_backup` instead (`credentials.json.<time>.bak` by `switchClaude`, `kept-live-credentials.json.<time>.bak` by the other two). The credentials in the slot of the account in the global config are left as they are. `switchClaude` names both accounts in `warnings` and returns the real owner as `from`. `keepClaude` leaves the global config as it is; the row of that account has `reason: 'the live login belongs to another account'` and `state` `saved`, `current`, `slot-newer` or `no-slot` for what was done, this does not count as a failure, and `warnings` says which account to switch to. That row also has `noSlot: true` when the account in the global config has no slot, `unreadable` (the file name) when its slot can not be read, and `relogin: true` when the login in its slot can not be used any more. A switch to it would be refused then, or when it is marked `stale`, so the warning only suggests to switch to the real owner, and says that this account has to sign in with `claudeLogin` first. `captureClaude` then rejects with `code: 'OWNER_MISMATCH'`; the message says where the login was saved and what to do next. `switchClaude` and `captureClaude` used to save the token into the slot of the account in the global config.
- In that case the slot of the account in the global config is marked as possibly stale, the same as after a change outside this package, unless `keepClaude` recently found it to be up to date. `switchClaude` to that account is then refused (`SLOT_STALE`) until it has signed in again with `claudeLogin`.
- When the owner has to be asked and nobody answers (offline, time limit), `switchClaude` goes on as before, but first copies the credentials the slot had to `_backup` (`unconfirmed-credentials.json.<time>.bak`, the last 5 are kept) and says so in `warnings`; it refuses when the credentials file of a slot can not be read either. When it is not possible to tell which account the live credentials belong to at all, `switchClaude` and `captureClaude` reject, after a copy of them was kept in `_backup` (`kept-live-credentials.json.<time>.bak`); the message names that file and says what to do. With `expectFrom` it rejects with `code: 'OWNER_UNCONFIRMED'`: `rotateClaude` then returns the new `action: 'owner-unconfirmed'` without switching, and `claudeRotate.mjs` run once exits with 1. `captureClaude` saves as before and adds a warning.
- `rotateClaude` puts what an interrupted renewal left in order before it decides. A slot of the active account that can not be read still makes every check reject, before any quota is queried. `action: 'changed'` is also returned when the chosen account turns out to be the one in use, and only the global config had to be corrected (see `reason`).
- `switchClaude`: a target slot with credentials but no usable account profile (no `oauthAccount`, or its `emailAddress` is not an email address) is refused with `slot <slot folder>: .claude.json has no account profile (oauthAccount)`. Without `oauthAccount` it used to be reported as not found; without an email address the switch used to succeed and write that profile to the global config. Such a slot counts as unreadable everywhere. A slot folder that is empty, or has only `meta.json`, counts as no slot, also for the account in the global config: `keepClaude` does not write into it (`no-slot`), `switchClaude` and `captureClaude` may create the slot there.
- `switchClaude` no longer stops when the slot of the account that was left can not be marked as possibly stale (for example `meta.json` is read-only): it goes on and names that account in `warnings`. A switch to that account itself is still refused with `SLOT_STALE`.
- `captureClaude` does not overwrite a slot that holds something newer than the live credentials (a later login, or the same login renewed since): the result then has `slotKept: true` and a warning, and `claudeCapture.mjs` says that nothing was overwritten. It used to overwrite it after a copy was made.
- `captureClaude` also reads the other slots, to compare when their logins end. A slot that can not be read does not stop it. When it rejects with `OWNER_MISMATCH` after it had something to warn about, the error has `warnings`, and `claudeCapture.mjs` prints them after the reason.
- `claudeRotate.mjs --interval`: after Ctrl+C (`SIGINT`, `SIGTERM`) it prints that it stops once the account being renewed is done, and pressing it again does not interrupt it. The second one used to end the process at once.
- Do not kill a process that is renewing (`claudeKeep.mjs`, `claudeRotate.mjs --interval`, or your own caller of `keepClaude`). On Windows its Claude Code child ends with it, and if the new token was issued but not yet written, that account has to sign in again. Stop watchers with `--stop`, and allow at least 110 seconds per account in your own time limit.
- An account is now recognised by its `accountUuid`, and its name is the name of its slot folder in every result (`listClaude`, `getActiveClaude`, `switchClaude`, `rotateClaude`, `keepClaude`, `captureClaude`, `loginClaude`). When the email address of an account has changed, its login still goes to its old slot folder: no second slot is made, and a slot of another account whose folder has the new address is not touched. An account without a slot is named by the email address in the global config. When either side has no `accountUuid`, email addresses are compared as before. `getActiveClaude` used to return the address in the global config, and `claudeLogin` used to make a new slot for the new address. `switchClaude` (target and `expectFrom`) and `emails` of `rotateClaude` accept the folder name or the current address. `rotateClaude` counts two slots of the same account in the list as one.
- `keepClaude`: when the global config has no account and the owner of the live login can not be identified, `accounts` starts with a row `{ email: '', active: true, state: 'unknown', reason }`. The other accounts are still handled, and `claudeKeep.mjs` run once exits with `1`.
- The files of a slot are written in a new order: `.claude.json`, `.credentials.json`, `meta.json`. Credentials in the slot that do not belong to the account being written are removed first. A write that is cut off halfway no longer leaves a slot that can not be read, unless it could not be read before. When `loginClaude` can not finish writing the slot, the error has `staging`, whatever the reason.
- Everything that writes a slot (`switchClaude`, `captureClaude`, `loginClaude`, renewing) now takes a new lock, `_slots.lock` in the slots root. `switchClaude` and `captureClaude` wait for it for up to about 30 seconds, then reject with `code: 'SLOTS_BUSY'`; nothing has changed then. `rotateClaude` returns `action: 'busy'` with that `reason`. `loginClaude` waits for up to about 120 seconds, then rejects with the same `code` and `staging` (the folder that holds the finished login).
- A process that is killed during a switch leaves `_slots.lock` behind as well: the next switch waits for it for about 15 seconds. A process that is killed while it renews leaves `_renewing-<slot>.json` (no tokens): whoever takes the slot lock next puts the slot in order again.
- `stopWatchClaude` (and `--stop`) now waits up to 120 seconds by default instead of 30, because a watcher finishes the account it is renewing first. The `request` trace event has the new key `timeoutMs`.
- `switchClaude` only needs the slots of the target and of the active account to be readable. An unreadable slot of another account used to stop the switch; it is now listed in `warnings`. Messages about a slot file start with `slot <slot folder>: `.
- `switchClaude` no longer writes the live credentials back into the slot of the active account when that slot holds something newer: a login that ends more than 1 day later than the live one, or that ends later and whose access token expires later too (that account was signed in again with `claudeLogin`), or the same login with a later access token (it was renewed since). The old credentials used to overwrite the new ones. When the slot holds a newer login and the switch goes to another account, the live credentials are copied to `_backup` first (`credentials.json.<time>.bak`), and `warnings` says so. When the slot holds a different login that is not newer, it is copied to `_backup` first (`kept-credentials.json.<time>.bak`). When the live credentials or the ones in the slot do not say when the login ends, the access token that expires later counts as the newer one here, in `keepClaude` and in `captureClaude`; whichever of the two is not in the slot afterwards is copied to `_backup`, because it can not be told whether they are of the same login. When the target is the active account itself, the result then has `slotKept: true` and a warning.
- `rotateClaude` with `emails`: an account whose slot has no complete credentials is now skipped (candidate `state: 'invalid-credentials'`). It used to be reported as a missing slot, which stopped the whole list. An account without a slot is still refused. An account that is not in use and whose slot can not be read is skipped as well (candidate `state: 'unreadable'`); it used to stop every check.
- `listClaude`: a row has the new key `relogin: true` when the login can not be used any more (expired, or the credentials are empty), and `claudeList.mjs` prints `[須重新登入]` with what to do. When Claude Code has cleared the live credentials, the row of that account has `signedOut: true` (and `active: false`) and `slotState` (`usable`, `stale`, `unreadable` or `relogin`): switch to it if it is `switchable`, otherwise sign in again; a slot that is possibly stale is tried once by `keepClaude` after its access token has expired. A slot folder without credentials, or with credentials but no account profile, is now listed (`relogin` or `unreadable`) instead of being left out.
- `startRotateClaude`: new trace event `keep`. When the first check finds fewer than 2 usable accounts and a slot is marked as possibly stale, it renews once and checks again before it reports `single`.
- When the active account is changed outside this package, the slot of the account that was left is no longer marked as possibly stale if `keepClaude` saved the live credentials into it, or found them to be the same as the slot, after that account became active and its access token is still valid for more than 10 minutes, or if `keepClaude` renewed it since then.
- Exit code `5` of `claudeKeep.mjs` means that an account has to sign in again (`EXIT.relogin`); `1` includes an account whose slot can not be read, and a live login whose owner can not be identified (`unknown`).
- New: `setClaudeCredit`, `addClaudeCreditUsage`, `listClaudeCredits`, `removeClaudeCredit` and `claudeCredit.mjs` keep track of the monthly API credit of each subscription account. What is left is an estimate, computed from the balance you saw on the Billing page of the Console and the spending recorded since then. With `withQuota`, each row of `listClaude` has the new key `apiCredit` (`null` when nothing was set, `{ error }` when the files can not be read), and `claudeList.mjs --quota` prints one more line for accounts that have it set. Switching, rotation and renewing do not look at it.
- When you update: stop a running watcher first (`node claudeRotate.mjs --stop`) and start it again afterwards. An older version does not take the new lock, so it could switch to credentials that are just being renewed. The same holds for any script of your own that renews the slots.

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
- A slot with a file that can not be read, is not valid JSON or does not contain an object (`null` included) no longer makes `listClaude` fail: its row has the new key `unreadable` (the file name), `email` is the folder name, `switchable` is `false`, and with `withQuota` the quota error is `'unreadable-slot'`. `switchClaude` and `rotateClaude` still refuse, and the message says to sign in to that account again with `claudeLogin`, whether it is in use or not; it is a fixed message where `null` used to end in a `TypeError`; `loginClaude` likewise for the files of its staging folder.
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
