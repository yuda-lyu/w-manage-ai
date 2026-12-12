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
- 適用:要在使用中帳號之額度(5 小時、7 天視窗)用盡時,自動換到清單中下一個仍有額度之帳號(單次檢查供排程呼叫,或常駐定時檢查).
- 適用:要查目前使用中之帳號與各槽位之登入期限,而不印出任何權杖.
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
| WManageAi.listClaude | [opt] | 列出全部槽位與目前使用中之帳號(不含任何權杖) |
| WManageAi.getActiveClaude | [opt] | 取得Claude Code使用中帳號之email(不含任何權杖) |
| WManageAi.switchClaude | email, [opt], [opt.expectFrom] | 切換Claude Code使用中之帳號為指定email之槽位(不刷新任何權杖, 過期之access token由Claude Code自行以refresh token刷新) |
| WManageAi.rotateClaude | opt, opt.emails, [opt.threshold], [opt.includeScoped], [opt.funGetQuota] | 檢查使用中帳號之額度, 達門檻即切換至清單中下一個可用之帳號; 執行一次即返回, 供排程呼叫; 要常駐定時檢查用startRotateClaude |
| WManageAi.startRotateClaude | opt, [opt.intervalMs], [opt.onResult], [opt.onTrace] | 常駐定時檢查並依額度自動輪換帳號: 啟動後立即檢查一次, 其後於每次檢查結束後隔intervalMs再檢查(不重疊); 每次檢查同rotateClaude |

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
node claudeList.mjs                           //列出槽位與使用中帳號(不含權杖)
node claudeSwitch.mjs b@x.com                 //切換使用中帳號
node claudeRotate.mjs --emails a@x.com,b@x.com                 //檢查一次, 達100%即換下一個(供工作排程器呼叫)
node claudeRotate.mjs --emails a@x.com,b@x.com --interval 5    //常駐, 每5分鐘檢查一次
```

### 程式
```js
import wma from 'w-manage-ai'

//列出槽位與使用中帳號
let ls = await wma.listClaude()
console.log(ls.map((s) => `${s.email}${s.active ? ' *' : ''}`))

//常駐定時檢查: 使用中帳號任一全帳號視窗達threshold即換清單中下一個可用帳號
let h = wma.startRotateClaude({
    emails: ['a@x.com', 'b@x.com'],
    threshold: 100,
    intervalMs: 5 * 60000,
    onResult: (r) => {
        console.log(r.action, r.from, r.to, r.usedPercent)
        // => keep a@x.com  54
    },
})
//停止(等進行中之檢查結束)
await h.stop()
```

測試或改接其他額度來源時,以 `funGetQuota` 注入額度(格式同 w-dispatch-ai 之 `getQuotaClaude`),例如虛擬「使用中帳號已達 100%」以驗證自動切換;以 `onTrace` 觀察每次檢查之事件(`start`、`check`、`result`、`error`、`wait`、`stop`).

## Documentation
To view documentation or get support, visit [docs](https://yuda-lyu.github.io/w-manage-ai/global.html).
