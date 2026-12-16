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

## 何時用 / 不適用
- 適用:同一台電腦有多個 Claude 訂閱帳號,要預先登入各帳號並存成槽位,之後一行指令切換 Claude Code(含 VS Code 外掛)使用中之帳號.
- 適用:要在使用中帳號之額度(5 小時、7 天視窗)用盡時,自動換到清單中下一個仍有額度之帳號(單次檢查供排程呼叫,或常駐定時檢查);預設門檻 99.5%,不給 `emails` 即取全部槽位.
- 適用:要查目前使用中之帳號與各槽位之登入期限、各帳號可否切換(`switchable`)與額度,而不印出任何權杖.
- 適用:要開機後常駐監看(Windows 工作排程器,本套件只產 XML 與唯讀查詢,不自行註冊).
- 前提:切換與輪換至少要登入 2 個帳號;不足 2 個時各函數與指令皆不動作並說明(輪換回傳 `action: 'single'`,指令離開碼 4).
- 不適用:要讓已開啟之 Claude Code session 不中斷地改用另一帳號(自 Claude Code 2.1.346 起不能,見〈切換後已開啟之 session〉).
- 不適用:派發 AI 任務、多家遞補、查詢額度本身,請用 w-dispatch-ai(本套件之額度查詢即經其 `getQuotaClaude`).
- 不適用:API 金鑰計費之帳號(本套件只處理訂閱登入之 OAuth 憑證);也不刷新權杖、不送推論請求,過期之 access token 由 Claude Code 自行刷新.

## API 一覽
<!-- wpt:api:start files=WManageAi.mjs -->

| 名稱 | 參數 | 說明 |
| --- | --- | --- |
| WManageAi.getClaudePaths | [opt], [opt.configDir], [opt.globalConfigPath], [opt.slotsRoot] | 取得Claude Code相關路徑與本套件之帳號槽位根目錄 |
| WManageAi.resolveClaudeExe | [opt], [opt.claudeExe] | 解析claude執行檔: opt.claudeExe > VS Code外掛內建之最新版claude.exe > PATH上之claude |
| WManageAi.loginClaude | [opt], [opt.email], [opt.claudeExe], [opt.slotsRoot] | 以Anthropic官方登入流程(claude auth login)登入一個Claude帳號並存成槽位, 不動目前使用中之帳號 |
| WManageAi.captureClaude | [opt] | 把目前使用中(Claude Code正在用)之帳號存成槽位 |
| WManageAi.listClaude | [opt], [opt.withQuota], [opt.funGetQuota] | 列出全部槽位與目前使用中之帳號(不含任何權杖) |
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
- 切換時取用 Claude Code 自身之資料夾鎖(`.oauth_refresh.lock` 等),與其權杖刷新互斥;切換前把使用中帳號之最新憑證寫回其槽位,保住已輪替之 refresh token.
- 與 w-dispatch-ai 之訂閱額度閘門並用時:其額度帳記有帳號識別,換帳號後於最長 30 分鐘(`accountCheckMs`)內自動作廢;要立即生效,切換後呼叫 w-dispatch-ai 之 `forgetQuota(store, 'claude')`.

## 用法

### 命令列
```alias
node claudeLogin.mjs b@x.com                  //開官方登入頁登入第二個帳號並存成槽位(不動使用中之帳號)
node claudeCapture.mjs                        //把目前使用中之帳號存成槽位
node claudeList.mjs                           //列出槽位與使用中帳號, 標示可切換者(不含權杖); 槽位不足2個時另印說明
node claudeList.mjs --quota                   //另列各帳號額度(唯讀查詢, 不刷新權杖; 登入已過期者標示過期, 不查)
node claudeSwitch.mjs b@x.com                 //切換使用中帳號; 槽位不足2個時印說明並以離開碼4結束, 不切換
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

離開碼:`0` 正常(未達門檻、已切換、已有監看者、監看正常結束);`1` 執行失敗、查不到額度、停止請求逾時;`2` 參數錯誤(不認得之參數,如 `--help`,亦屬此類);`3` 清單內已無可用帳號;`4` 本機帳號不足 2 個.

開機常駐監看:`claudeAutostart.mjs --xml` 產出之工作排程(型態 B 常駐,`PT0S` 不限時,`IgnoreNew`,開機觸發加每 10 分鐘心跳,`S4U` 於 session 0 執行故無視窗,UTF-16LE 含 BOM),依其印出之 `schtasks /create` 指令於**系統管理員終端機**註冊(S4U 註冊須管理員);已有監看者時心跳新起者立即離開,不會疊加.切換為整機生效,故整機一個監看者即足;新開之 session 與不續接之 `claude -p` 改用新帳號,以原帳號開始而仍開啟之 session 則不能接續(見下節).

### 切換後已開啟之 session
自 Claude Code 2.1.346 起,session 綁定其開始時之帳號,整台換帳號(手動或自動輪換)後:

- 以原帳號開始而仍開啟之互動 session 每次送出皆被拒(畫面顯示「Nothing was sent: this session can't continue on your current sign-in…」);重新登入目前帳號亦同,只有登回該 session 開始時之帳號才放行.
- 要續用其對話,在該 session 執行 `/fork`(另開一份副本續用),或開新 session.
- 自 2.1.347 起 VS Code 與背景 session 於「對話要在與開始時不同之帳號或組織上繼續」前會先詢問(本套件未實測).
- `claude -p` 以 `--resume`/`--continue` 續接他帳號開始之 session 會停(自 2.1.341 起),加 `--allow-account-switch`(或環境變數 `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1`)可續.
- 新開之 session 與不續接之 `claude -p` 不受影響.

`claudeSwitch.mjs` 與 `claudeRotate.mjs` 於實際切換後會另印一行提示.

### 切換日誌
凡經 `switchClaude` 之切換(`claudeSwitch.mjs`、`claudeRotate.mjs` 之單次與監看、程式庫呼叫)皆追加步驟日誌,供事後查「換了沒、哪一步失敗」:

- 位置:預設 `<槽位根>/_switch.log`(即 `~/.w-manage-ai/claude/_switch.log`,與 `_watch.log` 同夾);逾 1 MB 改名為 `_switch.log.1`(只留一份舊檔).
- 程式庫以 `opt.switchLog` 改路徑,給 `false` 關閉(命令列無此旗標,一律用預設).
- 內容:觸發來源(手動、輪換(單次)、輪換(監看)、程式庫呼叫)、from -> to、本機 Claude Code 版本、取鎖與各步驟之成敗、警告、失敗時之錯誤類別與代碼(取鎖失敗者另附鎖檔名與代碼)、結束結果(已切換、未切換及原因、失敗).
- 不含任何權杖或憑證內容;帳號以 email 記.
- 版本:`claude` 執行檔位於 VS Code 外掛資料夾者取自資料夾名(不起行程;該執行檔不存在者記「未知」),否則執行 `claude --version`(在取 Claude Code 之資料夾鎖之前,切換最多因此多等 5 秒;輪換時於其單一實例鎖內取得),取不到記「未知」.
- 寫不進時照常切換,回傳之 `warnings` 多一筆 `switch log not written (code …)`.
- 參數不合法(email 格式錯等)而於動作前拒收者不記.

```alias
2026-01-01 10:00:00 [pid 1234] 切換開始: 來源=手動, a@x.com -> b@x.com, Claude Code版本=2.1.347
2026-01-01 10:00:00 [pid 1234] 取得Claude Code之鎖: 成功
2026-01-01 10:00:00 [pid 1234] 步驟1 寫回使用中帳號至槽位: 成功(a@x.com)
2026-01-01 10:00:00 [pid 1234] 步驟2 寫入目標憑證: 成功
2026-01-01 10:00:00 [pid 1234] 步驟3 備份並替換全域設定之oauthAccount: 成功
2026-01-01 10:00:00 [pid 1234] 步驟4 回讀核對: 成功
2026-01-01 10:00:00 [pid 1234] 切換結束: 已切換 a@x.com -> b@x.com
2026-01-01 10:00:00 [pid 1234] 提示: 以原帳號開始而仍開啟之Claude Code session不能接續(…)
```

### 程式
```js
import wma from 'w-manage-ai'

//列出槽位與使用中帳號(switchable: 本機至少2個帳號, 且該帳號登入有效, 才可切換)
let ls = await wma.listClaude()
console.log(ls.map((s) => `${s.email}${s.active ? ' *' : ''}${s.switchable ? ' (可切換)' : ''}`))

//另帶額度(唯讀查詢): 每列多quota與quotaState('ok'、'expired'、'error')
let lq = await wma.listClaude({ withQuota: true })

//檢查一次: 不給emails即取全部槽位, 門檻預設99.5; 有效帳號不足2個時回傳action 'single'(不動作)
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

## Breaking changes

1.0.4 起:
- 切換門檻預設由 100 改為 99.5(要維持舊行為請明給 `threshold: 100`).
- `emails` 改為選用,不給即取全部槽位(給了但無效者仍拒收).
- 有效帳號不足 2 個時回傳新之 `action: 'single'`(附 `reason`),不再嘗試切換.
- `startRotateClaude` 回傳由 `{ stop }` 增為 `{ stop, done }`,`stop` 事件新增 `reason`.
- `claudeRotate.mjs --interval` 須為整數分鐘,不認得之參數即拒收(離開碼 2).
- 新增相依套件 `w-data-csv`(解析 `schtasks` 之 CSV 輸出).

## Documentation
To view documentation or get support, visit [docs](https://yuda-lyu.github.io/w-manage-ai/global.html).
