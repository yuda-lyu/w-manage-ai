# 規則帳本:本機事件通知

本檔為 `rulebook.md` 之分冊(2026-12-30 起,只搬移),總說明與索引見該檔.內文之「本檔」「上節」「下表」等為拆分前之說法,所引之條號與節依索引找到所在之檔.

以下各條原在 〈Claude 多帳號〉 之下.

### R13 本機事件通知

本機之事件中樞(hub)、發布(send)、接收(wait/stream)與 Claude Code Stop hook 叫醒.以 w-pubsub(aedes,MQTT 3.1.1)為傳輸;與 Claude 多帳號各規則互不相干,不讀、不寫任何憑證或槽位檔,不動既有 `claude*` 功能.**不做**:`eventChannel`(MCP channel)、`eventAutostart`(開機自動啟動中樞).

**語意**

- **發布(`eventSend`)**:QoS 1,**PUBACK 後才 resolve**,預設 5 秒逾時、不重試;逾時或中樞不可連即失敗(離開碼 1),事件不視為已送出.內容(UTF-8)≤ 16 KiB、`meta` 序列化後 ≤ 4096 位元組、`type` 1～64 字元不含空白與控制字元、`id` 須英數起首、其後英數底線連字號(1～128;不得以底線起首,以免與收件匣內之 `_notified.json`、`_hubdown.json` 相撞)、對象名為英數底線連字號 1～64(不含小數點、斜線;`_all` 只可發布不可接收;Windows 保留之裝置名不分大小寫、不分平台皆不可,判定用 wsemi `isFileName` 之嚴格模式).對象名之規則與其說明文字唯一擁有者為 `eventCommon.mjs` 之 `isTarget`、`targetRule`,發布、接收、確認、釋放、hook 設定與各命令列於入口即拒(`EVENT_INVALID`、離開碼 2),不得各自另寫判定.排程(`--at`、`--after-min`)事件由中樞存入 `timers.json`,到期以 QoS 1 轉發並於成功後才自檔移除,中樞重啟後重載;`time` 為實際轉發時間(非排定時間).
- **接收(`openReceiver`)**:固定 clientId `event-<對象>` 之持久 session,訂閱 `event/<對象>` 與 `event/_all`;**二段確認**——事件先以「暫存名再改名」寫入 `inbox/<對象>/<id>.json`,寫入成功才確認(MQTT ack),寫入失敗不確認而於重連後重送;以 `id` 去重(收件匣已有者為 `dup`、`_done/` 已有者為 `done-already`,皆確認但不重寫;`dup` 仍通知呼叫端——中樞已代收者——是否再印由 `_notified.json` 決定;`done-already`、`closed` 不通知);不合事件形狀之訊息記錄後丟棄並確認(重送亦不會變合法).**接收端須在線(或事後重連)事件才會落入收件匣**,離線期間事件留在中樞.
- **確認(`eventAck`)**:收件匣檔移入 `_done/`,**修改時間更新為確認當下**(保留 7 天自確認時起算;改名不改修改時間,不更新則久未確認者一確認即於下次清除被刪);`_done/` 於接收端啟動時清除逾期者.
- **通知判準(`dueEvents`)**:從未通知者,以及通知後已逾 `remindMs`(`--remind-min`,預設 30 分鐘)仍未確認者(標為提醒);通知時間記於 `inbox/<對象>/_notified.json`.
- **對象鎖**:同一對象同時只容一個接收端(`eventWait`、`eventStream`、hook 共用 `locks/<對象>.lock`,排他建立之鎖檔含 pid 與持有者識別,持有期間每 5 秒更新);持有者行程不存在或鎖檔逾 30 秒未更新者為殘留,可被後到者接手(先改名移開再核對內容,不誤刪他方新建之鎖);已有持有者之第二個接收端回報 `busy`(離開碼 4,hook 為 0).更新間隔之實際值為 `min(lockHeartbeatMs, lockStaleMs ÷ 3)`(至少 1 毫秒):殘留判定調短者,執行中之持有者不得因此被當成殘留.
- **中止(`signal`)**:`waitEvent`、`streamEvent` 於入口即核對(給了而非 `AbortSignal` 者拒絕;`undefined`、`null` 為未給),已中止者不取鎖、不連線;取鎖、等候交接、連線、等候期間中止者隨即結束,釋放鎖與連線,回 `aborted`(串流照正常結束回傳),不得回 `hub-down` 或 `busy`,亦不把其間之事件記為已通知.監聽一律經 `eventClient.mjs` 之 `onAborted`,於 `finally` 移除:訊號可由使用端長期重複使用.
- **串流之結束**:`finally` 起不再排程、不再呼叫 `onEvents`、不再寫通知紀錄(`ended` 旗標);停止期間才送達之事件只入收件匣,由下一個接收端列出.
- **交接(`--handover`)**:新接收端見持有者即原子寫 `locks/<對象>.handover`(`{ holder, by, at }`;持有者換人即改寫,取得後移除自己寫的);持有者之心跳(5 秒)讀到指名自己且請求行程存活之請求即自行結束(不殺行程),`timeoutMs` 10 秒內取不到鎖即回 `busy`.`eventStream` 持有者結束前不輸出也不記通知時間尚未印出之事件,由新接收端取得;`eventWait`/hook 持有者回 `handover`(`eventWait` 離開碼 4、hook 0).
- **對象名綁定專案**:擁有者記於 `<事件根>/owners/<對象>.json`(`{ project, claimedAt }`;釋放後 `{ closedAt }`,其後認領者保留 `closedAt`).專案根 = `--owner` 明給者,否則 hook 模式之 `CLAUDE_PROJECT_DIR`,否則 cwd 往上最近含 `.git` 之夾(無則起點);比對鍵 = `resolve` → 實際位置(wsemi `fsRealPath`:尚未存在者為最近之既存上層之實際位置接上其餘段,連結所指之處不存在者為其所指;取不到者用 `resolve` 之結果)→ 去尾端分隔字元 → win32 不分大小寫.鍵不存檔:紀錄存專案根,比對時兩邊各算一次.取鎖前與取鎖後各查一次,他專案即 `owner`(離開碼 5),不建鎖不碰收件匣;等待交接期間對象改屬他專案者不再要求持有者交接(`canAsk`),回 `owner`;`--owner` 為呼叫端明示之專案根(非存取控制,本綁定防的是不同專案誤用同名);紀錄讀不到、毀損或形狀不符即拋錯(不當成無擁有者),訊息指向 `--close-target`.既有收件匣無紀錄者,第一個訂閱者成為擁有者.
- **釋放(`closeTarget` / `eventAck --close-target`)**:只有擁有者專案(或無紀錄、紀錄毀損)可做;以 handover 取得鎖(持有者自行結束,取不到回 `busy`),**先寫 `{ closedAt }` 再移** 收件匣內發布時間 ≤ `closedAt` 之事件入 `_done/`(其後發布者留給下一個訂閱者),清 `_hubdown.json`;`writeInbox` 丟棄發布時間 ≤ `closedAt` 之事件(`closed`),`dueEvents` 亦不交付(寫入與釋放交錯而落檔者);已排程之事件不取消.`dueEvents` 只交付 `target` 等於本對象或 `_all` 之事件(僅大小寫不同之對象名共用收件匣夾);`writeInbox` 改名就位後再核對 `_done/`(另一寫入者已寫且已確認者不留在收件匣).
- **中樞代收**:中樞內部用戶端另訂 `event/+`,寄給具名對象(不含 `_all`)之事件一律 `writeInbox`(與接收端同一函式、同一去重),故首次訂閱即收到;寫入失敗拋出使其重送,至多 5 次(依對象與 id 分別計)後記 `hold-failed` 放行;`ensureEventHub` 起中樞者等到子行程寫下 `hub.pid`(訂閱已就緒)才返回 `started`;中樞已可連者亦等 `hub.pid` 所記行程存活(至多 `READY_WAIT_MS` 5 秒,逾時照常回 `running`).接收端收到已代收之事件(`dup`)照常通知一次,並於訂閱後延遲再查一次收件匣(涵蓋中樞先落檔之時序).
- **中樞(`eventHub`)**:只綁 `127.0.0.1`,預設埠 8717(`--port` 可改);以隨機 token(64 位元十六進位,`token` 檔)驗證;單例——同埠、同事件根(資料庫被鎖)之第二個中樞啟動失敗(`HUB_START`)而不影響第一個.**`token` 檔於綁埠、持有資料庫且內部訂閱完成後才寫**(`prepareEventToken` 只備妥,`save` 才寫入;暫存檔再改名):至此才確定為該事件根唯一之中樞,啟動失敗之一方不建立亦不改動它;檔內已是同值者不重寫,寫不進去者中樞不啟動.故 `ensureEventHub` 所起行程已結束而尚無憑證者,至多等 `READY_WAIT_MS` 再判定.排程之下一次核對時刻逐筆比較取得,不把全部排程展開成函數引數(筆數多時拋錯,其後全部排程皆不發布).**發布端與接收端皆不自動啟動中樞**,中樞不可連時回報 `eventHub.mjs --ensure` 之提示;只有 `--ensure`(`ensureEventHub`:`detached`、`windowsHide: true`、等到可連才返回)會起中樞行程.
- **Stop hook(`eventWait --hook`)**:非互動 session(環境變數 `CLAUDE_CODE_SESSION_ATTENDED` 不為 `1`,且未加 `--attended`)不等候、立即離開碼 0,且不取鎖、不記通知時間;同一對象已有接收端者離開碼 0;有待通知事件寫摘要至 stderr 並以離開碼 2 叫醒;逾時離開碼 0;**中樞不可連時於 `--remind-min` 內只叫醒一次**(記於 `inbox/<對象>/_hubdown.json`,中樞恢復連線即清除);hook 等候時間為 `timeout` 減 1 分鐘,於被終止前自行結束.摘要中事件內容經 `sanitizeLine` 截斷並去控制字元,完整內容在收件匣檔(**內容為不受信任之輸入**).
- **離開碼**(唯一擁有者 `src/eventCommon.mjs` 之 `EVENT_EXIT`、`HOOK_WAKE`):`0` 成功(有事件、已發布、已確認)、`1` 其他失敗(含中樞不可連)、`2` 參數錯誤、`3` `eventWait` 等候逾時、`4` 對象已有接收端或本接收端已交接(`eventWait`、`eventStream`)、`5` 對象由他專案使用(`eventWait`、`eventStream`、`eventAck --close-target`、hook);**3、4 與 `claudeRotate.mjs` 之 3(無可用帳號)、4(帳號不足)數值相同而語意不同,各以該命令列之說明為準**;`--hook` 以 `2` 叫醒 Claude(此 `2` 與「參數錯誤」同值,hook 之參數錯誤另寫 stderr 說明).
- **錯誤型別**:`EventError.code` 為 `EVENT_INVALID`(參數無效,訊息固定、不回顯傳入之值)、`HUB_UNREACHABLE`、`HUB_TIMEOUT`、`HUB_START`、`EVENT_IO`;對象已有接收端不是錯誤,以結果之 `state: 'busy'` 回傳.
- **參數**:opt 經 wsemi `getOptReader`,`port`、`eventRoot`、`owner`、`hubScript` 給了而無效即拋錯(不改用預設——改用預設會使事件送往另一個服務或寫到別處);分鐘數(`timeoutMin`、`remindMin`、`maxMinutes`、`afterMin`)給了而無效者同樣拒絕(`chkMinutes`,上限 525600;決定何時放棄等待與何時提醒),前三者之 `undefined`、`null` 為未給,預設取 `MINUTES`(命令列與函數共用),`afterMin` 只有 `undefined` 為未給;`at` 須為存在之日期且在 `Date` 可表示之範圍;`meta` 須為一般物件(wsemi `isPlainObj`);其餘依各函式 JSDoc.
- **匯出**:事件函式不在 `WManageAi.mjs` 與預建 `dist/`(經 w-pubsub 依賴 MQTT 與 LevelDB 原生模組,併入 UMD bundle 使其由 165 KB 增至 772 KB 且載入失敗),改由 `src/WManageAiEvent.mjs`(以 `w-manage-ai/src/WManageAiEvent.mjs` 匯入)提供.
- **事件形狀(同一規則,多處套用)**:`buildEvent`(發布端)、`isEventShape`(接收端、中樞載入排程、`writeInbox`)同一規則——`id`、對象名之字元集,`type` 1～64 字元且無空白與控制字元,`source` ≤ 64 字元且無控制字元,`content` ≤ 16 KiB(位元組);`writeInbox` 於組檔名前再驗事件形狀與對象名(縱深防禦);`formatHookSummary` 之 `type`、`source`、`content` 皆經 `sanitizeLine`(收到之事件未必經 `buildEvent`).`meta` 之 `toJSON` 回傳 `undefined` 者為不可序列化(`EVENT_INVALID`).
- **計時上限**:`waitEvent` 之 `timeoutMin`、`streamEvent` 之 `maxMinutes` 經 `toTimerMs` 封頂於 2147483647 毫秒(Node `setTimeout` 逾此值即改為 1 毫秒而立即觸發);命令列分鐘數至多 525600.`streamEvent` 之 `onEvents` 拋錯時,串流以該錯誤 reject(啟動時之輸出與計時器內之輸出皆然),`finally` 釋放接收端與對象鎖(不成為未捕捉之例外).
- **hook 設定與路徑參數之驗證**:`getEventHookConfig` 與命令列同規則——`timeoutSec` 120～86400 之整數(等候時間為其減 1 分鐘、至少 1 分鐘,故下限為 120;60 秒者等候時間會與 hook 之 timeout 相等)、`remindMin` 0～525600、`port` 1～65535、`eventRoot` 非空;命令以雙引號包住路徑,故 node、腳本、事件根、專案根路徑含 `"`、反引號、`$`、`%` 或控制字元者拒絕(`EVENT_INVALID`;命令列為用法錯誤、離開碼 2).**檢查之對象為實際寫入命令之值**:專案根(`owner`)先轉為絕對路徑再檢查(相對路徑所併入之工作目錄亦可能含此類字元);其餘三者照給者寫入,不另轉換,命令列之 `--event-root` 則先轉絕對再傳入.寫入命令列之數字(`--remind-min`,工作排程之 `--threshold`)一律經 `cliCommon.mjs` 之 `toDecimal` 寫成十進位小數:命令列不收科學記號,而小於 1e-6 者 `String()` 得科學記號;其餘皆為整數,不需.命令列之 `--event-root` 空字串拒絕(`path.resolve('')` 為目前之工作目錄).
- **檔案配置**(事件根預設 `~/.w-manage-ai/event`,`--event-root` 可覆寫):`token`、`db/`(中樞持久化)、`hub.log`(逾 1 MB 輪替)、`hub.pid`、`timers.json`(保留檔 `timers.json.<corrupt|invalid>-<時刻>`,見 R15)、`locks/<對象>.lock`、`inbox/<對象>/{<id>.json,_done/,_notified.json,_hubdown.json}`.

**站點全集與判準**(盤點指令於 2026-12-23 實跑,2026-12-31 重跑,命中數與下列相符;指令改動後須重跑核對)

| 規則 | 盤點指令 | 命中 | 判準 |
|---|---|---|---|
| 只綁本機 | `git grep --untracked -n -F -e 'mqtt://${HOST}' -e 'host: HOST' -- 'src/event*.mjs' src/cliEvent.mjs` | 5(`eventClient:75`、`eventHub:62`、`eventHub:144`、`eventReceiver:40`、`eventSend:70`) | 全部經 `HOST`(`eventCommon.mjs`,`127.0.0.1`)——已套 5/5 |
| 無對外位址 | `git grep --untracked -c -E "0\.0\.0\.0\|host: '::'" -- 'src/event*.mjs' src/cliEvent.mjs` | 0 檔 | 應為 0 |
| 不自動啟動 | `git grep --untracked -n -E "child_process\|spawn\(\|execFile\|fork\(" -- 'src/event*.mjs' src/cliEvent.mjs` | 2(`eventHub.mjs:3`、`:318`) | 起行程只在 `ensureEventHub`;`git grep --untracked -n "ensureEventHub(" -- src 'event*.mjs'` 之呼叫者只有 `cliEvent.mjs:196`(`--ensure`,另一命中為定義)——已套 |
| QoS 1 | `git grep --untracked -n -E "\.publish\(\|\.subscribe\(" -- 'src/event*.mjs'` | 4(發布 `eventHub:194`、`eventSend:94`;訂閱 `eventHub:218`、`eventReceiver:85`) | 皆 QoS 1——已套 4/4 |
| 二段確認 | `git grep --untracked -n "handleMessage" -- 'src/event*.mjs'` | 2(`eventHub:149`、`eventReceiver:45`) | 皆於處理成功後才返回(確認);失敗拋出使其重送(中樞代收有次數上限)——已套 2/2 |
| 對象鎖與擁有者 | `git grep --untracked -n -E "acquireTargetLock(Handover)?\(" -- src` | 7(定義 `eventInbox:252`、`:409`;`acquireTargetLockHandover` 內部 2;呼叫 `eventWait:53`、`:54`〔`takeLock`,接收端經此〕、`eventWait:446`〔`closeTarget`〕) | 接收端只經 `takeLock`(取鎖前後查擁有者)——已套 |
| 擁有者紀錄 | `git grep --untracked -n -E "readOwner\(\|claimOwner\(\|releaseOwner\(\|closedBefore\(" -- src` | 12(`eventOwner` 定義與內部 6;`eventInbox:29`、`:116`;`eventWait:47`、`:65`、`:440`、`:458`) | 寫入只在 `claimOwner`(取鎖後)、`releaseOwner`(取鎖後);`closedBefore` 之兩處為寫入端(`writeInbox`)與交付端(`dueEvents`)之釋放時刻守門——已套 |
| hook 之互動判定 | `git grep --untracked -n "SESSION_ATTENDED" -- src` | 1 檔(`eventHook.mjs` 之 `ATTENDED_ENV`) | 讀取點唯一;其餘命中為說明註解 |
| 不寫設定檔 | `git grep --untracked -n -E "settings(\.local)?\.json" -- 'src/event*.mjs' src/cliEvent.mjs 'event*.mjs'` | 2(`cliEvent.mjs:561`、`eventHook.mjs:129`) | 皆為說明文字,無寫入——已套 |
| 不碰憑證 | `git grep --untracked -n -i -E "credentials\|\.claude\.json\|claudePaths\|claudeAccounts\|slotsRoot" -- 'src/event*.mjs' src/cliEvent.mjs src/WManageAiEvent.mjs 'event*.mjs'` | 0 | 應為 0 |
| 預建 bundle 不含事件 | `git grep -n -i "event" -- src/WManageAi.mjs`;`git status --short -- dist` | 0;無變更 | 應為 0 與空 |
| 根目錄命令列 | `ls event*.mjs`;`git grep --untracked -n -E "exitCode\|process\.exit" -- 'event*.mjs'` | 6 檔;`process.exitCode = await run…Cli` 6 處,`setTimeout(() => process.exit(), 5000).unref()` 4 處(`eventHub`、`eventSend`、`eventStream`、`eventWait`;`eventAck`、`eventHookConfig` 不連網故無) | 進入點只解析並呼叫 `run…Cli`(`src/cliEvent.mjs`)——已套 |
| 測試不碰真實事件根 | `git grep --untracked -n "homedir" -- test/unit-event*.test.mjs test/tools/eventFixture.mjs`;`git grep --untracked -n -E "['\"]\./tmp\|/tmp/\|tmpdir" -- test/unit-event*.test.mjs test/tools/eventFixture.mjs` | 2(`unit-eventCli` 斷言夾具之事件根不是真實者〔以 `os.userInfo().homedir`〕、`unit-eventInbox` 只讀路徑計算);0 | 夾具於 `test/_tmp/<案名>-*` 建假家目錄,命令列子行程之 `USERPROFILE`、`HOME` 指向它;不用預設埠與 8899(`unit-eventCli`「夾具之事件根在暫存假家目錄…」案斷言) |
| 測試不執行使用者之 `claude` | `npx mocha test/unit-testHome.test.mjs` | `testHome.mjs` 載入後 PATH 不含有 `claude` 執行檔之資料夾;位於真實家目錄之下者只以路徑比對即移除,不列舉其內容 | 未給 `claudeExe` 之切換會以 PATH 上之 `claude` 取版本(R11),故由各測試檔共用之防護移除;`APPDATA`、`LOCALAPPDATA` 亦指向假家目錄 |
| 測試行程內亦不碰真實家目錄(事件類與帳號類) | `npx mocha test/unit-testHome.test.mjs` | 全部 `test/*.test.mjs`(34 個)之第一個 import 皆為 `./tools/testHome.mjs`,且皆不用系統暫存夾 | 行程內呼叫漏給 `eventRoot`、`slotsRoot`、`configDir` 者須落在 `test/_tmp/home-*`;新增測試檔須照做(守門案自動抓出);`testHome.mjs` 只可依賴 Node 內建模組.起因:一案把 `runHook(cfg, env, opt)` 寫成 `runHook(cfg, opt)`,選項落空而用了真實事件根與預設埠 |
| 憑證寫入時機 | `git grep --untracked -n -e "prepareEventToken(" -e "saveToken()" -- src` | 3(定義 `eventCommon:353`;`eventHub:59` 備妥、`:219` 寫入) | 寫入只在內部訂閱成功之後——已套 |
| 中止 | `git grep --untracked -n -e "onAborted(" -e "readSignal(" -- src` | 7(定義 `eventClient:33`、`eventWait:34`;入口核對 `eventWait:156`、`:289`;監聽 `eventReceiver:82`、`eventWait:203`、`:334`) | 監聽 3 處皆於結束時呼叫所回傳之移除函數——已套 3/3;`git grep --untracked -n "addEventListener" -- src` 應只在 `onAborted` 內 |
| 對象名 | `git grep --untracked -n -e "isTarget(" -e "chkTarget(" -- src` | 19(定義 2、`chkTarget` 內部 1;核對 `cliEvent:80`、`:470`、`eventCommon:195`、`:239`、`eventHook:61`、`:133`、`eventHub:119`、`eventInbox:17`、`:82`、`:162`、`:253`、`eventReceiver:28`、`eventWait:150`、`:283`、`:416`、`:434`) | 不得另寫對象名之正規式或保留名清單——已套 16/16 |
| 寫入命令列之數字 | `git grep --untracked -n "toDecimal(" -- src` | 3(定義 `cliCommon:116`;`claudeAutostart:54`、`eventHook:158`) | 可為小數者皆經此——已套 2/2;`--interval`、`--timeout-min`、`--port`、`timeout` 只收整數故不需;`formatHookSummary` 之提醒間隔與監看訊息之門檻只供閱讀,不是命令列 |

**已知限制**

1. **代收之範圍**:中樞代收寄給具名對象之事件,故首次訂閱前者不遺失;`event/_all` 不代收(對象集合無法事先得知,只送達當時已建立持久 session 者);代收須中樞為本版(舊版中樞執行中須結束後重起);中樞第一次啟動時於內部訂閱建立前之極短時間內發布者仍可能遺失(`ensureEventHub` 等到 `hub.pid` 寫出才返回).
2. **一個對象一個接收端**;第二個回報 `busy`.hook 行程於 Claude session 被強制結束(如 `taskkill`)時可成孤兒,持有該對象鎖至其 `timeout` 結束——期間新 session 之 hook 因 `busy` 而離開碼 0、不叫醒;以對象鎖檔內之 pid 結束該行程即可(持有者行程已不存在之鎖立即視為殘留、可接手).
3. 排程事件之 `time` 為實際轉發時間,非排定時間.
4. 互動判定依 `CLAUDE_CODE_SESSION_ATTENDED`(Claude Code 2.1.351 實測:互動 `1`、`claude -p` 為 `0`);`CLAUDE_CODE_ENTRYPOINT` 會由 VS Code 外掛繼承而不可靠;VS Code 外掛內互動 session 之值未實測,可加 `--attended` 強制.
5. 中樞 token 為同一使用者可讀之檔(建立時給 `0o600`,於 Windows 不具存取控制效果),用途是擋同機上不知 token 之其他程式誤連或亂發,不防同一使用者之惡意行程.
6. `eventStream` 未以真實 `Monitor` 實測(以子行程讀其 stdout 驗行為);asyncRewake 於事件在回合進行中抵達時之行為未測;連續叫醒實測 11 次(Claude Code 2.1.351,`--model haiku`)未見上限.
7. 對象名與 `id` 區分大小寫(主題、clientId),但於不分大小寫之檔案系統(Windows 之 NTFS 實測 `Main` 與 `main` 為同一資料夾)上,僅大小寫不同者共用收件匣資料夾與對象鎖;請固定同一寫法.對象名不得為 Windows 保留之裝置名(晚於 1.0.27):作資料夾名時能否使用依 Windows 版本而異,且同一對象名可能跨機使用.`id` 不受此限:只作檔名且帶副檔名(`<id>.json`),本機(Windows 11)實測 `con`、`NUL`、`aux`、`prn`、`com1`、`lpt9` 之寫入、列出、確認皆正常;未給者為 UUID.
8. 中樞已在執行而 `token` 檔被刪除或損毀(讀不到者見 R15)時,執行中之中樞不重寫該檔,各端連不上,`ensureEventHub` 亦啟動失敗(埠被占用)而該檔維持原狀(晚於 1.0.27;以前新行程會先寫入另一個 token,原內容還原後亦不相符);還原原內容即恢復,原內容已不可得者須結束原中樞(`hub.pid`)後重新 `--ensure`.
9. 舊版之持有中接收端不理會 `--handover` 請求:新接收端等 10 秒後回忙碌,待舊接收端自行結束.
10. 對象名綁定以專案根路徑比對:同一套件搬移或更名資料夾後,視為另一專案(以 `eventAck --close-target --owner <舊路徑>` 或刪除該 `owners/<對象>.json` 處置).
11. 命名規則(`<專案名>`、`<專案名>_<任務>`)為慣例,程式不驗前綴是否本專案名;誤用同名由專案根綁定擋下.
12. 中樞代收寫入失敗之重送晚於接收端啟動時之首次核對者,該事件至週期核對(60 秒)才通知,不遺失.
13. `eventStream` 輸出函數拋錯(如 stdout 管線已斷)時,該批事件已記為已通知,至提醒間隔(30 分鐘)才再列出(本版未改,與 1.0.12 相同).
14. **已知取捨**:每次核對皆重讀收件匣之全部檔案,不設快取:事件確認後即移走,平時筆數很少;快取則使中樞代收、接收端、確認三方(不同行程)所見不一致.每次新增排程即把 `timers.json` 整份原子寫出:要求為中樞隨時結束皆不遺失,排程極多者新增一筆之耗時隨筆數增加.

**測試**(皆以真實中樞行程於自動選取之空閒埠、事件根在 `test/_tmp/` 之暫存夾;事件類 10 檔共 277 案,2026-12-31 以 `mocha --dry-run` 逐檔計〔同時計得帳號類 864、家目錄守門 8、夾具取埠 3,全部 1152〕)

- `test/unit-eventOwner.test.mjs`(38;其中 3 案為變異補案〔擁有者紀錄格式不合者不視為無主、釋放時刻之邊界等〕;外審補案含:釋放與寫入交錯、釋放期間發布、僅大小寫不同之對象名、代收與確認交錯、`--ensure` 就緒等候兩案、等待交接期間改屬他專案兩案、深層路徑之擁有者訊息、代收寫入失敗之重送與分別計數):專案根判定與比對鍵(`--owner`、`CLAUDE_PROJECT_DIR`、hook 之 `cwd`、git 根與 `package.json`;Windows 大小寫與分隔符)、擁有者認領與他專案拒絕(5)、同專案接手、`--close-target` 之擁有者限制與未確認事件之移轉、交接(`eventWait`、`eventStream`、hook;含無持有者與舊持有者自行結束)、中樞代收首次訂閱前之事件、代收不繞過綁定、參數錯誤訊息.

- `test/unit-eventInbox.test.mjs`(40;含交接請求之指向與存活核對、交接等候預算 0、釋放時刻邊界):常數與路徑、對象名與事件檢測、收件匣寫入去重與清單、通知判準、確認與保留、對象鎖(含另一行程持有、殘留、心跳、被換掉),及邊界、訊息與錯誤分支(常數值、`getEventPaths` 訊息、`buildEvent` 界線與 `meta` 不可序列化之訊息、`isEventShape` 之 `type`/`source`/`content` 界線、`writeInbox` 寫入前再驗事件形狀與對象名、`writeFileAtomic` 暫存名與清理、`cleanDone` 保留界線、殘留鎖接手之競態與移開名、心跳持有者被換掉).
- `test/unit-eventHook.test.mjs`(13):`isAttended`、`formatHookSummary`(含 `type`、`source` 之控制字元與截斷)、`getEventHookConfig`(`timeoutSec` 120～86400 之界線與與等候時間之不變式、`remindMin` 上限、`port`、`eventRoot`、命令用路徑之字元限制〔`owner` 轉為絕對後才檢查〕、極小之 `remindMin` 寫為十進位小數、對象名之驗證與選項次序、預設值)之純函式案.
- `test/unit-eventHub.test.mjs`(33):投遞與去重、離線補收、二段確認、代收時對象相符而形狀不符之訊息與 `_all` 廣播不寫入收件匣亦不重送、中樞不可連與恢復(含 `holder`、`events`、提示字樣;逾時後不重試,只連一次)、逾時、等候結束時連線與鎖已釋放、排程與重啟重載(含計時器等待時間之界線、排程存檔失敗之不確認與重送)、單例、token、只綁本機、`ensureEventHub`、對象鎖、提醒判準、`eventStream`(含 `onEvents` 拋錯之 reject 與釋放、分鐘數逾計時器上限之封頂)、`ackEvent`、接收端斷線重連之預設間隔.
- `test/unit-eventCli.test.mjs`(37;含交接與釋放之輸出、`runHook` 之 `busy`／`handover` 回傳、擁有者紀錄寫不下):各命令列之參數錯誤表(含 `--event-root` 空字串與對象名為 Windows 保留名對全部命令之拒絕)、內容邊界、發布/等候/確認/串流之子行程流程與離開碼、`eventHookConfig`(含以 shell 執行其命令、`--timeout-sec` 界線與訊息、設定片段驗證失敗為用法錯誤、`nodePath`/`scriptPath` 覆寫)、`eventWait --hook` 各狀態(非互動、互動、提醒、同對象、中樞不可連)、`eventHub --ensure`.
- `test/unit-eventArgs.test.mjs`(16):分鐘數、時刻、`meta`、`hook` 設定之數字與路徑、去控制字元與截斷.
- `test/unit-eventIo.test.mjs`(57):讀檔三狀態之各站點、對象鎖之心跳與接手、等候與串流遇一時讀不到、連線期間即失敗者不成為未處理之拒絕(扣住訂閱之確認使先後確定)、原子寫入與殘留暫存檔、帳號類 `writeTextAtomic` 失敗時之 `code` 與訊息全文.
- `test/unit-eventAbort.test.mjs`(13):中止訊號之型別、已中止、連線期間、等候交接期間、等候與靜候期間中止之結果與釋放,監聽之移除,結束之後才到達之事件不輸出亦不記為已通知,對象鎖更新間隔之實際值與存活持有者不被接手.
- `test/unit-eventToken.test.mjs`(8):中樞憑證之備妥與寫入分兩步、寫入時機(執行中而憑證檔遺失或毀損時再起者不改寫、埠被占用者不建立、數個中樞同時首次啟動)、`ensureEventHub` 等候他方寫下憑證.
- `test/unit-eventTimers.test.mjs`(24):排程檔之八種狀態、保留檔、筆數極多(20 萬筆)、狀態提示、`ensureEventHub` 之等待與回報(已寫下 `hub.pid` 而不可連者不回報 `started`;所起行程結束後他方中樞才可連者回報 `running`).
- 真實 Claude Code 叫醒之證據(互動 ConPTY、`claude -p` 略過、連續 11 次)為手動實測,驅動腳本含本機路徑而不入庫;結果見 `sgud/state/state.md`〈事件通知〉.

### R15 事件類讀檔分三種狀態

- **規則**:事件類讀本機 JSON 一律經 `readJsonState(fp, isShape)`(單一擁有者 `src/eventCommon.mjs`),分辨「不存在」(`missing`:檔案或其上層不存在,或上層是檔案)、「毀損」(`corrupt`:讀得到而不是合法 JSON,或最外層形狀不合格)、「讀不到」(`unreadable`:占用、權限、路徑本身無效等,帶系統錯誤碼);狀態取自 wsemi `fsReadJson` 之 `state`,其 `invalid`(路徑無效)併入 `unreadable`;呼叫端逐站定處置,**不得把毀損或讀不到當成不存在,讀不到者不得以空內容覆寫**.須等占用解除者用 `readJsonRetry`(非阻塞,合計 2.5 秒,間隔 0.2 秒).中樞憑證檔(純文字)以 `readTokenState` 作同樣分辨.
- **排程檔**(單一擁有者 `src/eventTimers.mjs`;排程只存於此檔):

| 情形 | 處置 | `hub.log` 之固定詞彙 |
|---|---|---|
| 不存在 | 空排程 | — |
| 毀損 | 改名保留為 `timers.json.corrupt-<時刻>`(同夾、不覆寫既有保留檔),以空排程啟動;改名失敗即不啟動(`HUB_START`) | `timers-corrupt-kept: <檔名>` |
| 讀不到 | `readJsonRetry` 後仍讀不到即不啟動(`HUB_START`) | — |
| 個別條目不合格 | 只略過該筆;下一次存檔前先複製保留為 `timers.json.invalid-<時刻>`,複製失敗則該次存檔失敗 | `timers-invalid: <筆數>`、`timers-invalid-kept: <檔名>` |

  保留檔存在期間,`ensureEventHub()` 之結果帶 `keptTimers`,`eventHub --ensure` 於 stderr 提示;無者無此鍵、不提示.
- **其餘站點**:

| 站點 | 不存在 | 毀損 | 讀不到 |
|---|---|---|---|
| 對象鎖之心跳(`eventInbox`) | 立即判定失去 | 與讀不到同:連續達 `staleMs` 之一半才判定失去 | 同左 |
| 對象鎖之釋放、交接請求之清除 | 不動作 | 不刪(無法確認為自己所寫) | 不刪 |
| 殘留鎖之接手 | 重試取鎖 | 以檔案識別(`ino`、修改時間)核對為同一份才移開 | 同左 |
| 收件匣清單 | 空 | 該筆略過,檔案保留 | 夾讀不到 ⇒ `EVENT_IO`;單筆讀不到 ⇒ 該筆略過,檔案保留 |
| 已通知紀錄 | 空 | 空(至多重複通知一次) | `EVENT_IO`,不覆寫 |
| 擁有者紀錄 | 無擁有者 | `EVENT_IO`(只有 `--close-target` 可處置) | `EVENT_IO` |
| hook 之中樞不可連紀錄 | 視為未曾叫醒 | 視為未曾叫醒並改寫 | `EVENT_IO`,不叫醒、不覆寫 |
| 中樞憑證 | 中樞啟動成功(綁埠、持有資料庫、內部訂閱完成)後建立 | 同左,啟動成功後改寫;啟動失敗者不動(見 R13 已知限制 8) | 中樞不啟動;各端回 `HUB_UNREACHABLE` 並附原因 |

- **盤點**:`git grep --untracked -n -E "readJsonState\(|readJsonRetry\(" -- src`(命中 14:定義 2、`readJsonRetry` 內 1、呼叫 11〔`eventHook` 1、`eventInbox` 8、`eventOwner` 1、`eventTimers` 1〕);`git grep --untracked -n "JSON.parse" -- 'src/event*.mjs'` 應為 1(`eventCommon.mjs` 之 `meta` 序列化核對),不得有讀檔者.
