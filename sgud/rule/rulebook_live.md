# 規則帳本:使用中之登入之認定、比較與存回

本檔為 `rulebook.md` 之分冊(2026-12-30 起,只搬移),總說明與索引見該檔.內文之「本檔」「上節」「下表」等為拆分前之說法,所引之條號與節依索引找到所在之檔.

以下各條原在 〈Claude 多帳號〉 之下.

### R19 使用中之登入之認定、比較與存回

- **理由**:憑證檔與全域設定由 Claude Code 分別寫入,可能長時間分屬兩個帳號;憑證不帶 `accountUuid` 者,只以全域設定之 email 認定即把甲之權杖存進乙之槽位,乙原有之登入隨之失去.
- **四步**(凡讀取使用中之憑證而可能寫入槽位者:維持登入、`switchClaude` 之步驟 1、自動輪換〔經切換〕、`captureClaude`):①**認定所屬**(`identifyLive`)②**比較新舊**(`compareCred`)③**存回或備份**(`settleLive`;認不出者 `unknownLiveErr`)④該路徑自己之事(判目標可否切、更正設定、拒絕、回報).**路徑只決定④,不得自行重做①～③,亦不得於①之前以期限新舊略過,或於取得鎖之後、③之前因目標而拒絕.** 切換於取得 Claude Code 之鎖之前即拒絕之五種目標(槽位不存在、憑證無效、登入已過期、槽位讀不到,以及正由另一行程借用〔〈R21〉〕)不在此列:不動任何檔,使用中之登入未存回亦未備份(〈R3〉).理由:只在一處修正而其餘照舊者,另一條路徑仍會存錯或遺失;次序亦同——以全域設定所記帳號之槽位較晚到期而略過認定者,使用中之另一帳號之登入永不存回;查得屬另一帳號之後才拒絕而未存者,使用者依指引處置即蓋掉它.
- **可作帳號名稱之 email**(單一擁有者 `src/claudeStore.mjs` 之 `isEmail`;晚於 1.0.27):單一 `@`、不含空白與不能當資料夾名之字元(`isMailShape`,1.0.27 以前只看此),另不含控制字元與格式字元(`\p{Cc}`、`\p{Cf}`)、結尾不為點、不為 Windows 保留之裝置名(含帶副檔名者;判定用 wsemi `isFileName` 之嚴格模式,不分平台).登入、收錄、切換、輪換清單、額度設定之入口皆依此.
  - **既有而不合者不得消失**:槽位夾名合舊形狀而不合新規則者,`loadSlot` 以 `badNameErr`(檔名欄為 `BAD_NAME`)列為讀不到,列表、維持、輪換照列並以 `maskCtl` 標示與附處置,不寫入、不切換、不改名、不刪除;其餘帳號照常.輪換未給 `emails` 者(取全部槽位)該槽位列為候選而略過(`unreadable`),使用者看得到它;明給此種 `emails` 者與其他入口同為參數錯誤.
  - **不合者不作任何帳號之槽位**(`isBadName`):`accountOf`、`slotOfMail`、`findOwner`、`markLeft` 皆略過之.帳號之 email 已合規則者(其後改過)視同尚無槽位,登入、收錄、切換時另建,否則重新登入仍寫回原夾而永遠不可用.權杖只與此種槽位相同者(`findOwner` 之 `held`),所屬已確定而 `slot` 為 `null`,不必問.
  - **使用中者之 email 不合者**(`isRefusedName`;不論有無舊槽位):`settleLive` 只備份、不建立槽位(`no-slot`).切換照常離開並警告(否則訊息所指之重新登入亦存不進去,無路可走),收錄拒絕(`notSavedNote`),維持登入為 `unreadable`(`BAD_NAME`)而不每次備份,自動輪換拒絕並指向 `claudeSwitch`.問得之 email 只看形狀(`askOwner`),不合規則者亦為有效之答案.訊息與日誌照印該 email(`safeEmail` 只看形狀,不可見之字元遮蔽),不得以 `?` 代替,否則看不出是哪個帳號.
  - **未完成換新之紀錄**(`isRenewing`)只看形狀:不合規則者照常復原,當成毀損而刪除即失去其帳號資訊.
  - **每月額度之兩檔所記之帳號名稱**以 `isPastName` 核對,只看形狀:一筆不合新規則者不得使整檔視為讀不到而連累其他帳號.使用中帳號之紀錄(`_active.json`)內不合者視同沒有該筆紀錄;未完成切換之標記其目標不合者視為讀不到(〈R16〉之處置).
  - **盤點**:`git grep --untracked -n -E "isEmail\(|isMailShape\(|isPastName\(|isRefusedName\(|isBadName\(" -- src`;不得另寫 email 之正規式.
- **帳號之名稱**(單一擁有者 `src/claudeSlots.mjs`;登入、維持、切換、輪換、收錄、列表、`getActiveClaude`、外部切換偵測皆由它取得,不得自行以 email 比對夾名):
  - **同一帳號**:兩者皆有 `accountUuid` 者比對之,任一沒有者比對 email(`isSameId`、`isProfileOf`、`isTwin`).
  - **名稱**(`accountOf`,唯一之推得處):已有槽位者為**槽位夾名**,帳號之 email 其後改過者亦同,不另建槽位、不改夾名;沒有槽位者才為全域設定之 email.夾名為該 email 而屬 `accountUuid` 不同之帳號者不是其槽位.一個帳號有數個槽位者(舊版於改 email 後另建)依序取識別、權杖、登入期限、所記 email、夾名相同者.
  - **使用者所給之 email**(`targetOf`:切換之目標、`expectFrom`、輪換清單):夾名相同者、唯一一個記有該 email 之槽位、全域設定所記即該 email 者之槽位,依序取之.
  - **服務端所答之 email**(`slotOfMail`):只看槽位所記者(`mailOf`),夾名相同而所記已是另一 email 者不算.查得之帳號尚無槽位,而其 email 恰為全域設定所記帳號之槽位夾名者,不得混為同一帳號,視同認不出(`none`).
  - **查詢額度**以現在之 email(`mailOf`、全域設定所記者)為參數:查詢函數以該資料夾之帳號檔核對.
  - 理由:收錄認得而維持、切換、列表、輪換當成另一帳號者,訊息即要人切換到不存在之槽位;只看夾名者,則把登入存進先前用過同一 email 之另一帳號之槽位.
- **①之比對**:先以權杖(refresh token)與**全部**槽位比對(〈R16〉之 `findOwner`),含帳號資訊或 `meta.json` 讀不到而憑證檔可讀之槽位(`credOf`),不看憑證檔內其他鍵(使用中之檔多一個頂層鍵者照認),比對得出者不連網;比對不到而本機檔案佐證不了者才問.
- **何時須問**(`isUnsure`;其餘不連網,離線可用):憑證不帶 `accountUuid`(或帶者與全域設定、槽位所記皆不同),且權杖不在任何槽位,並為下列之一——登入期限與該槽位**不完全相同**、尚無該槽位、該槽位沒有憑證或憑證無效;或另有任一槽位之登入期限相差在 60 秒以內(`isSameLogin`).只差數秒者不得視為同一次登入之換發:另一帳號於一分鐘內登入,而該帳號之槽位仍存先前之登入者,離線看來並無二致,不問即存錯且不留備份.換新會使登入期限移動數秒之版本,每次換新後多問一次(唯讀),離線者為 `unconfirmed`.壞掉之槽位其憑證檔仍可讀者照比.
- **怎麼問**(`withAnswer`、`askOwner`):以 `opt.funGetQuota('', { useProfile: true, timeoutMs, configDir })` 問該權杖屬於誰(唯讀,不換新,時限 10 秒 `ASK_MS`),**問時不持有槽位鎖與 Claude Code 之鎖**(自動輪換仍持有輪換鎖 `_rotate.lock`,其間另一次輪換為 `busy`).先於鎖外試判,須問者問得答案後才取鎖;鎖內重讀重判,憑證已非所問之那一份者不寫入即放開鎖,再問一次(至多 2 次 `MAX_ASKS`),仍變者視為問不到.鎖內必拒絕、不切換或不動作者(標記讀不到〔四條路徑皆同〕、給了 `expectFrom` 而切換未完成或帳號不符)不問.
- **答案之來源**:只看回傳之 `email`,須為權杖實際所屬者,不得取自本機檔案(注入者之責任,寫入 README);原因類別只收小寫字母與連字號,其餘記 `unknown`,不輸出回應之內容.
- **答案之處置**(站點全集;文字共用 `ownerNote`):

| 認定 | 維持登入 | `switchClaude` 步驟 1 | `captureClaude` |
|---|---|---|---|
| 屬全域設定所記之帳號 | 存回 | 寫回該帳號之槽位(尚無槽位者建立) | 存入(尚無槽位者建立,讀不到者重建) |
| 屬另一帳號,有其槽位 | 依下表存回實際所屬之槽位,全域設定不動;`state` 為 `saved`、`current` 或 `slot-newer`,`reason` 為 `NOT_OWNER`,不算失敗;警告指名兩個帳號與處置;該槽位讀不到者備份使用中憑證而為 `failed` | 依下表寫回實際所屬之槽位;全域設定所記帳號之槽位之憑證不動;警告指名兩個帳號與存放處,`from` 為實際所屬者;其後目標可切者繼續,不可切者拒絕;該槽位讀不到者備份後拒絕 | 依下表存回實際所屬之槽位後 `code: 'OWNER_MISMATCH'`,不寫全域設定所記帳號之槽位;訊息寫明存放處並指向 `claudeSwitch`(`refuseText`) |
| 屬另一帳號,沒有其槽位(含夾為空或只剩 `meta.json`) | 備份使用中憑證(`kept-live-credentials.json`),為 `no-slot`,警告請以 `claudeSwitch` 切換到要使用之帳號,或以 `claudeLogin` 收錄該帳號 | 備份使用中憑證(`credentials.json`),繼續切換,警告請以 `claudeLogin` 登入該帳號 | 同維持登入備份後 `OWNER_MISMATCH`,訊息另指向 `claudeLogin` |
| 問不到(`unknown`) | `unconfirmed`,下次再試(使用中者仍在) | 給了 `expectFrom`(自動輪換)者 `code: 'OWNER_UNCONFIRMED'`,不切換;否則照所認定者寫回,之前先備份該槽位原有之憑證(`unconfirmed-credentials.json`;槽位較新而不寫回者改備份使用中憑證)並警告,備份寫不進去即不切換;只憑 email 認定而又有槽位之憑證檔讀不到者,視同認不出 | 照全域設定所記存入(`replaced-credentials.json` 之備份照舊)並警告 |
| 認不出(`none`:本機檔案無從認定而又問不到,或憑證自帶之識別與各處皆不合) | 三路徑相同(`unknownLiveErr`):先備份使用中憑證(`kept-live-credentials.json`),訊息寫明備份之檔名,並請先以 `claudeLogin` 為該帳號另存一份,之後才於 Claude Code 重新登入;維持登入另列一列(`state: 'unknown'`,全域設定沒有帳號者 `email` 為空字串,〈R18〉)而其餘帳號照常,離開碼 `1`(憑證又沒有識別與登入期限可與各槽位相較者,其餘帳號照列而一律不換新,〈R18〉) | 拒絕 | 拒絕 |

- **②③之處置**(`compareCred` 之結果,站點全集;不分路徑):

| 所屬帳號之槽位 | 處置 |
|---|---|
| `same` 同一份(權杖與 access token 之到期時刻皆相同,不看其他鍵) | 切換與收錄照寫(清除標記),維持不寫 |
| `newer-login` 較新之登入(登入期限晚逾 1 天,或較晚而 access token 亦較晚到期) | 不寫,`slot-newer`;切往別處(`leaving`:切換與輪換而目標不是所屬帳號)者先備份使用中憑證並警告存於何處:該登入可能仍有效,而使用中之檔即將被覆寫 |
| `newer` 同一次登入而其後又換新(access token 較晚到期) | 不寫,`current`:使用中者之權杖已作廢,寫入即以之覆寫 |
| `no-expiry` 槽位沒有到期時刻 | 屬另一帳號者視為較新而不寫,另備份使用中憑證(無從比較,兩份皆留);屬全域設定所記之帳號者照寫並先備份槽位原有者 |
| `maybe-newer` 任一份沒有登入期限,而槽位之 access token 較晚到期 | 不寫,`current`,另備份使用中憑證並警告:無從確認是否同一次登入,使用中者可能仍有效 |
| `older` 同一次登入之較早憑證 | 寫入,不備份(其權杖已作廢) |
| `maybe-older` 任一份沒有登入期限,而槽位之 access token 較早到期 | 先備份槽位原有者(`kept-credentials.json`)再寫入,維持亦同.不得視為分不出而不寫:使用中者換新後之憑證即永不存回 |
| `other-login` 另一次登入而不較新、`tie` 分不出孰新(到期時刻相同,或使用中者沒有到期時刻) | 先備份槽位原有者(`kept-credentials.json`)再寫入;維持對自己帳號之 `tie` 不寫 |
| `none` 沒有可用之憑證 | 寫入 |
| 讀不到 | 不寫,備份使用中憑證(收錄自己之帳號者重建,唯其憑證檔可讀而較新者仍不寫) |
| 沒有槽位 | 備份使用中憑證;切換與收錄對全域設定所記之帳號建立槽位 |

- **槽位之寫入次序**(`writeSlot`,存回、收錄、登入共用):`.claude.json` → `.credentials.json` → `meta.json`,每步之前核對鎖;原有之憑證不屬所寫帳號者(`isOwnCred`:別的帳號、毀損、不知屬誰)先移走,移不走者拒絕而槽位原狀.其備份為呼叫端之責:收錄與切換於此前已備份(收錄為 `replaced-credentials.json`,切換依認定之情形為 `kept-credentials.json`、`unconfirmed-credentials.json` 或 `slot-credentials.json`);登入者(`saveLogin`)於原有者不屬所登入之帳號(別的帳號、毀損、不知屬誰)時備份為 `replaced-credentials.json` 並警告,備份寫不進去即拒絕而槽位原狀,同一帳號重新登入者與原有者已被清空(沒有權杖)者不備份.**憑證原文之解析**一律經 `toJson`(`claudeStore.mjs`,與 `claudeSlotsLock.mjs` 之復原共用):去除單一檔首 BOM,與讀檔端 `readJsonFile` 相同,原文照存;不是合法 JSON 者以固定訊息拒絕,`JSON.parse` 之訊息帶原文片段,不得外拋或列印.理由:先寫憑證者,中斷後為讀不到之槽位,維持不再存回;不先移走者,中斷後為甲之憑證配乙之帳號資訊而仍可切換.
- **寫到一半之結果**(行程被強制結束或失去鎖;站點全集,由 `test/unit-slotWrite.test.mjs` 逐格守住):

| 槽位原狀 | 中斷於此步之後 | 槽位 | 現況(`slotStateOf`;列表於該帳號非使用中時所標) | 其後改登他帳號而切換至該帳號 | 該帳號使用中而下一次維持 |
|---|---|---|---|---|---|
| 沒有槽位 | 寫 `.claude.json` | 有帳號資訊而沒有憑證 | 須重新登入 | 拒絕(憑證無效) | 存回(`saved`) |
| 該帳號之槽位(含 email 改過者) | 寫 `.claude.json` | 舊憑證 | 可切換 | 可 | 存回(`saved`) |
| 別的帳號之槽位(夾名同而 `accountUuid` 不同) | 移走憑證 | 別的帳號之帳號資訊而沒有憑證 | 須重新登入 | 拒絕(憑證無效) | `failed`(該 email 之槽位屬另一帳號),須再收錄或登入一次 |
| 同上 | 寫 `.claude.json` | 所寫帳號之帳號資訊而沒有憑證 | 須重新登入 | 拒絕(憑證無效) | 存回(`saved`) |
| 憑證毀損;憑證自帶別的帳號之識別;帳號資訊沒有識別而 email 屬別的帳號 | 移走憑證、寫 `.claude.json` | 有帳號資訊而沒有憑證 | 須重新登入 | 拒絕(憑證無效) | 存回(`saved`) |
| 帳號資訊毀損 | 移走憑證 | 帳號資訊仍毀損 | 讀不到(`.claude.json`) | 拒絕 | `unreadable`,同中斷之前 |
| 同上 | 寫 `.claude.json` | 有帳號資訊而沒有憑證 | 須重新登入 | 拒絕(憑證無效) | 存回(`saved`) |
| `meta.json` 毀損 | 寫 `.claude.json`、寫 `.credentials.json` | `meta.json` 仍毀損 | 讀不到(`meta.json`) | 拒絕 | `unreadable`,同中斷之前 |
| 各種(`meta.json` 毀損者除外) | 寫 `.credentials.json` | 所寫之憑證,`meta.json` 為舊者或沒有 | 可切換 | 可 | 相同(`current`) |
| 各種 | 寫 `meta.json` | 寫妥 | 可切換 | 可 | 相同(`current`) |

  任一格之後,該帳號使用中而再收錄一次者皆重建該槽位;收錄所取代之別的帳號之憑證皆在 `_backup` 內.
- **備份之檔名依由誰所做而分**:由排程反覆執行之維持(與收錄、認不出者)為 `kept-live-credentials.json`,切換與自動輪換為 `credentials.json`;不論檔名,同一次登入只留最新一份(〈R16〉之〈備份之份數〉).
- **槽位較新而改備份使用中者之警告**(`asideNote`):使用中之登入屬全域設定所記之帳號者,四條路徑皆以此說明存於何處與原因;屬另一帳號者由 `ownerNote` 之同一則警告帶出(`how`),查不到者由 `unsureNote` 帶出(所存者之說法共用 `HELD`),三者只印其一.
- **維持之警告不建議切換到必遭拒絕之帳號**(`ofOther`、`notOwnerText`):全域設定所記帳號之槽位不存在、讀不到、其登入已不可用或標記可能過期者,切換過去必被拒絕,故同一句內只寫可行之作法(切換到使用中之登入所屬帳號;該帳號亦沒有槽位者為先以 `claudeLogin` 收錄它,或切換到此二者以外之帳號),另註明原因與須先以 `claudeLogin` 登入全域設定所記之帳號才可切換過去;該列分別帶 `noSlot: true`、`unreadable`(檔名)、`relogin: true`、`stale: true` 供命令列之文字分辨.

- **全域設定所記帳號之槽位**:判為另一帳號者,三欄皆於使用中之登入存回或備份之後依〈R14〉之 `markLeft` 標記可能過期.切換之目標即該帳號者因而以 `SLOT_STALE` 拒絕(使用中之登入此前已存回,錯誤帶其警告),故維持登入之警告於該槽位已標記時寫明須先以 `claudeLogin` 重新登入它.
- **已存回者不再動作**:維持登入見所屬槽位已存同一份憑證,且全域設定所記帳號之槽位已處置者,不取鎖、不問、不寫檔、不記日誌,只重複警告處置(`current`).
- **目標即查得之帳號**:照「目前已是該帳號」處理,並補寫全域設定之 `oauthAccount`(〈R3〉之補寫).
- **未完成之切換**(〈R16〉):認定改由標記得出者同樣查證;查得者不再是猜測,不另備份兩份、不發三種可能之警告.收錄查得即標記之目標帳號者存入該槽位,不算 `OWNER_MISMATCH`.
- **已知限制**:①問不到而使用者下的切換與收錄仍照全域設定認定,可能存錯,由備份與警告救回;②首次收錄尚無槽位之帳號者(憑證不帶識別)須連網問一次,離線者存入並警告;③使用中者之權杖不在任何可讀之槽位(尚無槽位、槽位之憑證檔讀不到、槽位所存者較新)期間,維持登入每次執行皆再問一次,離線者為 `unconfirmed` 或維持原狀態;④只憑標記認定(〈R16〉)而另有槽位讀不到者,維持以標記為準,不因可能即屬該槽位而拒絕;⑤使用中帳號已達門檻而問不到期間(`owner-unconfirmed`),常駐之自動輪換每次檢查皆於切換日誌記一次未切換之紀錄(開始、查證之結果、取鎖、未切換之原因),直到連線恢復,不去重:日誌逾 1 MB 輪替並只留一份舊檔,較早之紀錄可能因此提早被擠掉;⑥憑證自帶帳號識別而與全域設定所記者不同者:維持不動作、收錄拒絕,皆不備份.現行 Claude Code 之憑證不帶此識別,且同一狀態亦代表登入進行中(兩份檔只寫了一份),故不視為屬另一帳號;⑦槽位根目錄尚不存在者,維持不為備份而建立之;⑧沒有登入期限之憑證,其備份無從判定是否同一次登入,連續換新仍各占一份,逾 5 份即擠掉同檔名之較早備份(可能為別的帳號唯一之一份);此種憑證每次存回亦因此另備份槽位原有者;⑨取得 Claude Code 之鎖之前即因目標而拒絕之五種(見〈四步〉),使用中之登入未存回亦未備份;⑩服務端之 email 已改,而全域設定與槽位所記皆仍為舊者(Claude Code 尚未更新),且須查證者:所答之 email 比不到,暫時報為另一帳號(使用中之登入已備份,不寫入任何槽位),待全域設定更新後即認得;⑪憑證與全域設定、槽位任一方沒有 `accountUuid` 而 email 又改過者,仍當成另一帳號(離線無從分辨);⑫(已解除,晚於 1.0.27:登入覆寫別的帳號之槽位者亦先備份,見〈槽位之寫入次序〉);⑬收錄與登入之備份共用 `replaced-credentials.json` 之份數(只留最近 5 份).
- **盤點**:`git grep --untracked -n -E "withAnswer\(|identifyLive\(|settleLive\(|compareCred\(|isUnsure\(|askOwner\(" -- src`(`withAnswer` 之呼叫 3:`captureClaude`、`switchClaude`、`keepActive`;`identifyLive` 5:收錄與切換各於鎖外試判與鎖內各 1、`judgeLive`〔鎖外預判與鎖內重判共用〕;`settleLive` 3:`captureLive`、`switchClaude`、`keepLogin`;`compareCred` 3:`settleLive`、`isReplaced`〔備份之取代,〈R16〉〕、`judgeLive`〔只供鎖外判定是否須取鎖〕;`isUnsure` 1:`identifyLive`;`askOwner` 1:`withAnswer`);`git grep --untracked -n -E "isReplaced\(|unknownLiveErr\(" -- src`(`isReplaced` 之呼叫 1:`backupCred`;`unknownLiveErr` 4:`captureLive`、`switchClaude`、`claudeKeep.mjs` 2);`git grep --untracked -n -E "accountOf\(|targetOf\(|slotOfMail\(|isTwin\(" -- src`(`accountOf` 之呼叫 17:`claudeIdle.mjs` 之 `look` 1〔〈R21〉〕、`claudeAccounts.mjs` 6〔`saveLogin`、`keepBeforeRefuse`、`listClaude`、`readActive`、`switchClaude` 2〕、`claudeActive.mjs` 2〔`detectSwitch`〕、`claudeKeep.mjs` 2〔`readOthers`、`seeActive`〕、`identifyLive`、`findOwner`、`rotateWith`、`targetOf`、`cliSwitch.mjs`、`claudeCredit.mjs` 之 `accountName` 各 1;`targetOf` 5:`switchClaude` 2、`rotateWith`、`isExempt`、`accountName`;`slotOfMail` 1:`identifyLive`;`isTwin` 4:`judgeLive`、`toAccounts` 2、`borrowsOf`〔〈R21〉〕;`test/unit-claudeSlots.test.mjs` 之守門案核對 `accountOf` 只定義一處,並逐檔核對取用帳號資訊之 email 之處數,新增一處者須先確認應否改由 `accountOf` 取得);`git grep --untracked -n "useProfile" -- src`(程式只在 `claudeLiveOwner.mjs`,其餘為說明).測試 `test/unit-claudeLivePaths.test.mjs`(四條路徑 × 所屬帳號之槽位 17 種狀態 × 全域設定所記帳號之槽位期限早晚之矩陣:使用中之登入於動作之後仍至少有一份有效副本、較新者未被覆寫、有對應之警告;另有連續動作、不完整之槽位、標記毀損時之查詢次數各案)、`test/unit-claudeSlots.test.mjs`(19 案)、`test/unit-slotWrite.test.mjs`(12 案)、`test/unit-claudeLiveOwner.test.mjs`(39 案)、`test/unit-claudeKeep.test.mjs` 之存回各案.
