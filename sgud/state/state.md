# 狀態

本檔記當前已開發功能之最新狀態(現況),藍圖見 `sgud/rule/rulebook.md`.

## Claude 多帳號(1.0.1 首次發布)

| 功能 | 進入點 | 狀態 | 規則 |
|---|---|---|---|
| 以官方流程登入帳號並存槽位 | `claudeLogin.mjs [email]`、`loginClaude(opt)` | 完成,真實登入實測通過(2026-12-12);無 mocha 測試(需互動登入) | R1、R4、R5、R8 |
| 收錄目前使用中之帳號 | `claudeCapture.mjs`、`captureClaude(opt)` | 完成,真實收錄實測通過;`test/unit-switchClaude.test.mjs` | R3、R4 |
| 列出槽位 | `claudeList.mjs`、`listClaude(opt)` | 完成,真實兩帳號實測通過;`test/unit-switchClaude.test.mjs` | R4 |
| 依 email 切換使用中帳號 | `claudeSwitch.mjs <email>`、`switchClaude(email, opt)` | 完成,`test/unit-switchClaude.test.mjs` 15 案(假憑證,含鎖占用、殘留鎖、等鎖、expectFrom);VS Code 對話中途換帳號實測通過(2026-12-12,見下) | R1～R4、R8 |
| 依額度輪換一次 | `claudeRotate.mjs --emails …`、`rotateClaude(opt)` | 完成,`test/unit-claudeRotate.test.mjs` 20 案(假憑證、注入額度);真實帳號「未達門檻」實測通過 | R6、R8 |
| 常駐定時輪換 | `claudeRotate.mjs --emails … --interval N`、`startRotateClaude(opt)` | 完成,`test/unit-startRotateClaude.test.mjs` 12 案(以 onTrace 事件同步);真實帳號驗收(2026-12-13):注入主帳號虛擬 100%,計時器首次檢查即切至第二帳號(其真實額度 13%),隨即切回主帳號 | R6、R7、R8 |

- 槽位位置:`%USERPROFILE%\.w-manage-ai\claude\<email>\`(`.credentials.json` 原文、`.claude.json` 只含 `oauthAccount`、`meta.json`);全域設定備份於 `_backup\`(留最近 5 份);輪換帳本 `_rotate.json`、輪換鎖 `_rotate.lock`.
- 已知缺口:①Claude Code 2.1.346 之 `.storage-write.lock` 位置與參數未實測(現取 `<configDir>/.storage-write.lock`);②`startRotateClaude` 之系統錯誤摘要分支(`errResult` 之 `syscall`)無測試;③開機自動執行(工作排程器)未設、未實測.
- VS Code 對話中途換帳號之實測(2026-12-12,外掛 2.1.346,於對話閒置時切換):行程與 session 不變,對話紀錄接續同一檔;切換後第一個請求起,對話紀錄內每筆請求之帳號指紋即改為目標帳號;系統提示與工具不變而快取重建一次(約 24 萬 token);`oauthAccount` 未被改回.本次目標恰為該 session 之建立帳號(`session-owner`),故「This session belongs to another account」詢問框之反應不在本次涵蓋.
