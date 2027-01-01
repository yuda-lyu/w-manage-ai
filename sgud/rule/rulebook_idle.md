# 規則帳本:借用沒在使用之帳號

本檔為 `rulebook.md` 之分冊,總說明與索引見該檔.

### R21 借用:不切換而讓單次行程使用另一帳號

- **用途**:使用端起單次之 Claude Code 行程(`claude -p`)時,借一個沒在使用之帳號執行,使用中帳號與已開啟之 session 皆不變.本套件不執行 Claude Code,只挑選、登記、交出環境變數與引數,結束後移回對話紀錄.
- **理由**:同一份登入分在兩處使用者,換新其一即使另一作廢(〈R18〉).借用期間該槽位即該次行程之設定資料夾,由它自己換新並寫回,故其他函數於其間不得切換過去、不得換新、不得寫入該槽位.
- **可否借用之判定**(`look`,不連網;依序):有自動切換之監看者 `watching`;前一次切換未完成 `switch-incomplete`;使用中帳號不明(未登入、已登出、兩份使用中之檔不屬同一帳號)`active-unknown`;沒有可借之槽位 `none`.可借者為可切換過去(`canSwitchTo`)、沒有未完成之換新、且 `whyInUse` 判為沒有他處使用者;已借出者仍列入,另計次數.同一帳號有數個槽位者只取一個(`toAccounts`).
- **依額度挑選**(`pick`;依序):使用中帳號查不到 `active-unknown`,達 `maxActiveUsed` 者 `active-high`,此時不查其餘帳號;其餘皆用盡 `empty`;未用盡者皆查不到 `idle-unknown`;查得到者皆未達 `minUsed` 為 `not-near`;數個符合者取已用最多而未達借用上限者,皆達上限為 `busy`.
  - 已用百分比與〈R6〉同一份程式(`getUsedMax(q, false)`;查詢為 `askActive`、`askSlot`,列表、輪換、借用共用):單一模型之視窗不計;access token 已到期者不查.
  - 上限未給者為剩餘百分比無條件進位,至少 1:剩餘不多者同時用盡之行程愈多,須續接者愈多.
- **登記**(單一擁有者 `src/claudeBorrow.mjs`):`<槽位根>/_borrow/<識別>.json`,內容恰為 `{ pid, startMs, slot }`,不含權杖;同夾 `<識別>.settings.json` 為該次之設定檔,只含 `hooks`.
  - **判定與建立於同一次槽位鎖內**(`borrow`):查額度連網而不持鎖,故取得鎖後重讀重判(`look`);使用中帳號已改變,或所選者皆已不可借者重新挑選,至多 3 次.切換於同一把槽位鎖內讀登記,故借用與切換同時發生者只有一方成功.
  - **存活**(`readBorrows`):持有者之行程已結束者視為已釋放,由讀到者刪檔.行程代號可能已由他行程重用:現有行程之起始時刻晚於所記加 3 秒(`SLACK_MS`,同 `src/execTree.mjs`)者不是持有者.列不出行程、清單沒有該行程或沒有起始時刻者無從分辨,視為仍在借用(保守:誤判為已釋放者兩處同時使用同一份登入).本行程自己之登記以自己之起始時刻比,不列行程.
  - **沒有登記者不列行程**:列行程常逾 1 秒,而列表與維持定時執行;沒有登記時各函數只多一次資料夾列舉.
  - **讀不到或毀損者拋錯**,不當成沒有登記;訊息寫明檔名與處置(確認沒有借用中之行程後刪除該檔),不帶路徑.
- **借用期間其他函數之處置**:

  | 函數 | 處置 | 判定處 |
  |---|---|---|
  | `switchClaude` | 目標借用中者拒絕(`ACCOUNT_BORROWED`),含目標即使用中帳號、同一帳號之另一個槽位借用中;任何檔皆未動 | 槽位鎖內,**取得 Claude Code 之鎖以前**:讀登記可能須列行程,不得使使用中之 Claude Code 等候 |
  | `switchClaude`、`captureClaude`、`keepClaude` 存回使用中之登入 | 所屬槽位借用中者不寫,改備份使用中之憑證並警告;權杖相同者視為已存回 | `settleLive`(〈R19〉),`borrows` 為必要參數 |
  | `rotateClaude`、`startRotateClaude` | 候選之 `state` 為 `borrowed`,不查額度;判斷之後才借出者由 `switchClaude` 拒絕,**記於該次之快照**後重新挑選,每次至少少一個候選(登記可能又已釋放而再度借出,只重讀登記者會一再選中同一個) | `core` |
  | `keepClaude` | 不換新,`in-use`,原因為 `IN_USE.borrowed` | `whyInUse`,鎖外判定與鎖內重判皆經此 |
  | `loginClaude` | 不寫入該槽位,拒絕(`ACCOUNT_BORROWED`),該次登入留在暫存資料夾(`staging`) | `saveLogin`,槽位鎖內,備份與寫入之前 |
  | `listClaude` | 該列帶 `borrowed: true` 且不可切換;其餘各列沒有此鍵 | `listClaude` |

  - 使用中帳號於借用期間切換到第三個帳號者不受影響,亦不影響借用.
  - 借用中而其餘條件皆合者計入可用帳號數(`countUsable`):不得因借出而報為帳號不足,要使用者再登入一個.
- **交出之內容**:`env` 只列與本行程不同者——繼承之 `CLAUDE`、`ANTHROPIC` 開頭者(不分大小寫)一律為 `undefined`(須移除,否則子行程沿用使用端之登入;`CLAUDE_CODE_GIT_BASH_PATH` 只是工具位置,照樣繼承),另給設定資料夾等三項;`args` 為 `--settings <設定檔>` 與 `--add-dir <家目錄>`.設定檔之 `hooks` 依序為全域設定檔者與使用端所給者;全域設定檔毀損或其 `hooks` 不合格式者拒絕,不悄悄略過(其中可能有防護用之 hook).
- **釋放**(`close`):先移回對話紀錄,後釋放登記(移回期間仍視為借用中);移檔失敗、`sessionId` 無效者仍釋放;登記刪不掉者拒絕並可再呼叫;同時呼叫數次者逐次執行,已釋放後再呼叫無作用.
- **移回對話紀錄**(`moveSession`,`close` 與 `restoreClaudeSession` 共用):只依已驗證為 uuid 之識別組成路徑;逐檔複製並核對兩檔內容相同後才刪來源,複製期間來源又有寫入者即不同而保留;目標已有不同內容者不覆寫,來源亦留;兩者為同一實體檔者不刪;連結(含 `projects` 夾本身與專案夾)不跟進亦不刪;移不了者計入 `left`,不拋錯.
- **鎖之推演**(skill role-coder-for-validate Step 6):中止於寫入登記與設定檔之間者,兩檔皆由其後讀到者刪去(先寫登記);中止於執行期間者,登記因行程結束而失效,紀錄留在槽位內,由 `restoreClaudeSession` 移回;設定檔刪不掉者由下一次借用清除(`sweepBorrows`,持有槽位鎖,只留存活登記之檔).
- **已知限制**:①借用之後才以 Claude Code 登入同一帳號者擋不住(不經本套件),此時使用中之登入只備份、不寫回;②持有者之行程結束而其所起之 Claude Code 仍在執行者(以脫離之子行程執行時),登記已失效,故使用端須活到該次結束;③access token 已到期者不代為換新,以定時之維持登入避免.
- **盤點**:`git grep --untracked -n -E "readBorrows\(|addBorrow\(|removeBorrow\(|sweepBorrows\(" -- src`(`readBorrows` 之呼叫 6:`saveLogin`、`captureLive`、`listClaude`、`switchClaude`、`readState`〔維持與借用共用〕、`core`;`addBorrow`、`sweepBorrows` 各 1:`borrow`;`removeBorrow` 3:`readBorrows`、`addBorrow`、`opened`);`git grep --untracked -n -E "borrowOf\(|borrowsOf\(|borrowedErr\(" -- src`(`borrowOf` 之呼叫 6:`saveLogin`、`settleLive`、`listClaude`、`switchClaude`、`whyInUse`、`core`;`borrowsOf` 2:`borrowOf`、`borrow`;`borrowedErr` 2:`saveLogin`、`switchClaude`);`git grep --untracked -n -E "askActive\(|askSlot\(" -- src`(各 3 處:`listClaude`、`core`、`pick`).寫入槽位之新入口須一併讀登記.
- **測試**:`test/unit-claudeIdle.test.mjs`(借用、原因、釋放、移回;多行程以事件閘門同步:兩行程同借、借用對切換、持有者被強制結束)、`test/unit-claudeBorrow.test.mjs`(登記之存活、各函數之保護).
