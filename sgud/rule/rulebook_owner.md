# 規則帳本:使用中憑證之認定、未完成切換與毀損之槽位

本檔為 `rulebook.md` 之分冊(2026-12-30 起,只搬移),總說明與索引見該檔.內文之「本檔」「上節」「下表」等為拆分前之說法,所引之條號與節依索引找到所在之檔.

以下各條原在 〈Claude 多帳號〉 之下.

### R16 使用中憑證之認定與未完成切換之標記

- **理由**:切換須改兩份檔.停在兩者之間(行程被強制結束、還原亦失敗)而憑證不帶 `accountUuid` 者,Claude Code 其後換發之權杖既不屬全域設定所記之帳號,原文亦與任何槽位不同;只看全域設定之 email 會把目標帳號之新權杖寫進先前帳號之槽位,先前帳號最新之 refresh token 即遺失.
- **標記**:`<slotsRoot>/_switching-<雜湊>.json`,內容恰為 `{ from, to, at, record, wrote }`(`from` 為留下當時全域設定之 email,無者為空字串;`to` 為目標之槽位夾名;`record` 為留下當時使用中帳號紀錄之識別〔`stampOf`〕,沒有紀錄或其內容毀損者為空字串;`wrote` 為布林,目標憑證是否確已寫入;`at` 只供人查看,不作判定),不含權杖,原子寫入.雜湊取自憑證檔路徑(`recordKey`,Windows 不分大小寫)之 SHA-256 前 12 碼:槽位根可由多個設定資料夾共用,各記各的.底線開頭,列出槽位時略過.
  - **留下**(`wrote: false`):寫入目標憑證之前;寫不進去即不切換(`can not write the switch marker, nothing was switched`,保留系統錯誤碼).
  - **留下之前讀不到紀錄者拒絕**:其內容(`markerTexts`)於寫回槽位(步驟①,〈R3〉)之後、寫入任何使用中之檔之前取,紀錄存在而讀不到者以 `can not read _active.json (code …)` 拒絕(與沒有未完成之切換而偵測時讀不到者同一訊息),使用中之檔與標記皆未動.理由:記為空字串而該次又停在兩份檔之間者,其後紀錄讀得到即被誤判為已了結,目標帳號換發之權杖會存進先前帳號之槽位.步驟①已把使用中憑證寫回槽位,重試時權杖相同而不再警告,故此次之警告附於該 `Error`(見下〈失敗時不丟警告〉).目標即使用中帳號者不留標記,不因此拒絕.
  - **更新**(`wrote: true`,其餘不變):憑證寫妥之後、寫入全域設定之前;寫不進去即還原使用中憑證並拒絕(〈R3〉).分兩階段之理由:停在寫入憑證之前者兩份檔未動,使用中者仍為先前帳號,不分則其後換發之權杖會被認成目標帳號.
  - **移除**:兩份檔皆寫妥並記下使用中帳號之紀錄後;憑證寫入失敗,或寫入全域設定失敗而已還原者.動工前即有未完成之切換而本次未動使用中之檔或已還原者,改回原有之標記而不移除(該狀態仍在).只動內容仍為自己所寫者.兩份檔皆已寫妥而移除失敗者只警告,下次再移除(`markerLeft`).
  - **已還原而移除不了**:標記停在 `wrote: true` 會使其後換發之權杖被認成目標帳號,故改回 `wrote: false`(留下當時之原文);此標記仍為 `pending`、不會自行移除,日誌如實寫自動輪換暫停至下一次手動切換(`markerPending`),不寫「下次再移除」.改寫亦失敗者維持原狀,日誌相同.
- **狀態**(`readMarker`):`none` 無標記;`pending` 未完成(全域設定之帳號仍為 `from`);`void` 作廢(已不是 `from`:兩份檔已寫妥只差移除,或他方已重新登入、補寫;或該次切換已了結,見下);`bad` 內容毀損(含缺 `record`、`wrote`)或讀不到,不當成沒有.作廢者於 Claude Code 之鎖內先判定外部切換再移除(`detectLive`;判定失敗或使用中帳號不可辨者留待下次).
  - **已了結而標記刪不掉**:使用中帳號之紀錄(〈R14〉)已不是標記之 `record` 所指之那一筆(`isRenewed`)者,全域設定之帳號雖仍為 `from`(其後以先前帳號重新登入)亦為 `void`.未完成期間不更新紀錄,故紀錄換過即表示該次已了結.不比時刻(時鐘回調者會把已了結與未完成顛倒,同一毫秒寫兩次者時刻相同);不看「紀錄已為 `to`」,因重新登入經偵測後紀錄即改為先前帳號.判定時沒有紀錄或讀不到者無從得知,仍為 `pending`.`record` 須於鎖內、偵測外部切換之後取(偵測可能更新紀錄).
- **認定** `findOwner`(單一擁有者 `src/claudeOwner.mjs`;切換寫回槽位與收錄一律用之,列表與 `readActive`〔`getActiveClaude`、輪換共用〕於有未完成之切換時用之),依序:①憑證之 `accountUuid` ②refresh token 與某槽位所存者相同(不看檔內其他內容:使用中之檔多一個頂層鍵者照認;給予讀不到之槽位時,其憑證檔可讀者照比;數個槽位相同者依序取標記之 `to`、全域設定所記者) ③`pending` 且 `wrote` 為 `true` 者為標記之 `to` ④全域設定所記之帳號(`accountOf`,〈R19〉;`wrote` 為 `false` 者由此).`accountUuid` 皆已知而不同者不採;`bad` 者只採①②.認不出即拒絕,不寫任何檔.
- **收錄之認定與切換、維持相同**(`identifyLive`,〈R19〉):以權杖與全部槽位比對,含讀不到而憑證檔可讀者;他人之槽位毀損不影響收錄,自己之槽位毀損者以收錄重建(其憑證檔可讀而較新者除外).憑證與全域設定之 `accountUuid` 相牴觸而沒有未完成之切換者拒絕(登入進行中).`pending` 者讀不到或格式不合之槽位另於 `warnings` 註明(`slot <槽位名> skipped: <檔名> can not be read`).
- **收錄覆寫之前先備份**(`keepReplaced`):所存槽位原有之 `.credentials.json` 與使用中者不同時,以原文備份為 `replaced-credentials.json.<時間>.bak`(沿用 `backupCred`;**不與猜測警告所指之 `slot-credentials.json` 共用檔名**:正常收錄同一帳號之換發權杖亦備份,共用份數者連續收錄數次即擠掉尚待還原之那一份),不論其內容是否合法;備份寫不進去即拒絕而不重寫槽位;重試後仍讀不到者照常重寫,並於 `warnings` 註明未留備份(毀損之槽位須能以收錄重建).登入(`saveLogin`)所取代者不屬所登入之帳號時同此函數、同一檔名(〈R19〉之〈槽位之寫入次序〉).
- **猜測** `isGuess`(`pending` 而由③或④認定,且未經〈R19〉查得其帳號者):離線無從分辨三種可能——切換完成到一半、寫入憑證之前即中斷、其間重新登入——故寫回槽位之前把使用中憑證與所認定帳號之槽位原有之憑證各備份一份至 `<slotsRoot>/_backup/`(`credentials.json.<時間>.bak`、`slot-credentials.json.<時間>.bak`,各留 5 份,見下〈備份之份數〉),`warnings` 加一則固定訊息,列出三種可能與其後之處置;備份寫不進去即不寫回.處置依來源分兩則:切換所發者(`GUESSED`)標記已隨切換完成而移除,可直接以檔案還原或重新登入(其間曾重新登入者,所認定帳號之備份可能是已失效之舊權杖,不放回而以 `claudeLogin` 重新登入該帳號);收錄所發者(`GUESSED_CAPTURE`)標記仍在,**須先切換一次使其了結**,再重新登入兩個帳號(未切換即重新登入再收錄者,仍依標記認定而再次存錯).
- **備份之份數**(`backupText`、`backupCred`;`_backup` 之 `claude.json`、`credentials.json`、`slot-credentials.json`、`replaced-credentials.json`、`unconfirmed-credentials.json`、`kept-credentials.json`、`kept-live-credentials.json` 各自計數;〈R18〉之兩種亦同):各留 5 份,為剛寫入者與其餘依檔名時間最近之 4 份;剛寫入者不列入排序刪除(時鐘回調後其時間可能早於全部既有者,一併排序即當場被刪,而警告仍稱已保留).憑證類之取代由 `backupCred` 依所給之原文自行判定(`isReplaced`),**不分檔名,呼叫端不得另傳判準**:既有備份與新份相同,或為同一次登入(登入期限完全相同)之較早或相同憑證者,以現在之時間重寫一份並刪去舊者;既有者較新、登入期限差任何一點、任一份沒有登入期限或讀不到者皆留.理由:反覆重試不擠掉其他內容之備份,而警告所指者恆為最近一份(留用舊檔者,使用者依常理取最近一份即取到別的帳號之權杖,且該份若為最舊,下一次備份即被刪);使用中者每隔數小時即換新,換新後舊份之權杖已作廢,逐份保留即以同一登入占滿份數,擠掉別的帳號唯一之一份,而切換與自動輪換遭拒前亦備份,任一檔名皆可能如此反覆.由排程反覆所做之備份另用檔名(`kept-live-credentials.json`),不與切換所留者共用份數.時鐘回調期間仍以檔名時間排序,最近一份不一定是剛寫入者.
- **失敗時不丟警告**:`switchClaude` 取得鎖之後才失敗者,已累積之 `warnings` 附於該 `Error`(沒有警告者不加此鍵),`runSwitchCli` 於失敗訊息之後逐則印出:猜測而把使用中憑證寫進槽位之後才失敗者,重試時改由原文相同認出而不再警告,只記日誌者使用者無從得知.
- **命令列之帳號數限制不適用於未完成者**(`isExempt`):可用帳號不足 2 個而有未完成之切換(`isUnfinished`,含標記讀不到者)時,`runSwitchCli` 照常呼叫 `switchClaude`(另兩種情形亦同,見〈R18〉:有未完成換新之紀錄者,切換時先予復原而目標可能隨即可用;使用中之登入已被清空而指定者〔`targetOf`〕即其可用之槽位),使警告與輪換所寫之「手動切換一次」在命令列做得到;標記讀不到者因此印出其處置而不是帳號不足之說明.未給 email 者仍印用法;沒有未完成之切換者照舊以離開碼 4 結束.
- **自動輪換不猜測**:`pending`、`bad` 者 `rotateClaude`(含監看)回傳 `action: 'switch-incomplete'`,不查額度、不切換;判斷之後才出現者由 `switchClaude` 於鎖內以 `code: 'SWITCH_PENDING'`(給了 `expectFrom` 者)擋下,結果相同.監看只於狀態改變時於切換日誌記一行(`輪換暫停: …`、`輪換恢復: 已無未完成之切換`),檢查失敗(`error`、`busy`)不算改變;命令列監看同一文字不重複印.
- **`bad` 之手動處置**:`switchClaude`、`captureClaude` 拋 `code: 'SWITCH_MARKER_UNREADABLE'`,訊息指出檔名(不含路徑).拒絕之前(`keepBeforeRefuse`)先把使用中憑證與全域設定所記帳號之槽位憑證備份至 `_backup`(檔名同上;任一讀不到者只備份其餘,訊息如實說明;寫不進去者訊息帶錯誤碼並要求先排除,仍以同一 `code` 拒絕):其後之處置會蓋掉兩者之一.處置之次序固定為:①於 Claude Code 以要使用之帳號重新登入;②前次切換之目標帳號若不是重新登入者,其最新權杖只在備份內,槽位為舊,以 `claudeLogin` 重新登入該帳號,或確認備份屬該帳號後蓋回其槽位;③最後才刪除該檔並切換.②不可移到③之後:重試之切換若正是切往該帳號,裝入使用中者即為舊權杖,其後切離時步驟①又以它蓋回剛處置好之槽位,且無警告.
- **標記與鎖推演**(skill role-coder-for-validate Step 6):
  - (a)中止一致性:中止於留下標記之後、寫入憑證之前者,兩份檔未動而標記為 `pending`,憑證原文與先前帳號之槽位相同(步驟①剛寫回),由②認出,其後先前帳號換發者由①④認出;中止於兩份檔之間者由①②③認出;中止於憑證寫妥而標記尚未更新之極短期間者,尚未換發時由②認出,已換發者由④誤認為先前帳號(有備份與警告);中止於寫妥之後、移除之前者為 `void`,下次移除.
  - (b)先查後寫:標記之寫入與移除皆於 Claude Code 之四個鎖內.
  - (c)無法解析即不明:見 `bad`.
  - (e)無標記而已不一致(舊版留下者):照④,與無標記時同.
  - (f)核對持有者:留下標記前後與更新標記前各呼叫一次 `chkHeld`;移除前比對內容仍為自己所寫(失去鎖後他方可能已寫入其標記).
  - (d)(g)(h)(i)(j)不適用:標記不作互斥之用,互斥由〈R2〉之鎖負責.
- **已知限制**:①猜測可能不對(恰於未完成期間重新登入,或中止於憑證寫妥而標記尚未更新之極短期間),由備份與警告救回;②他方切換進行中之毫秒級期間,列表與輪換於鎖外可能讀到 `pending`,輪換該次不動作,下次即恢復;③`captureClaude` 寫槽位不持 Claude Code 之鎖,讀取期間之變動由〈R22〉處理(晚於 1.0.28);④標記遺失(遭他方刪除)而憑證不帶 `accountUuid` 者無從得知切換未完成,照全域設定認定,收錄亦同(登入期限與該槽位不符者另經〈R19〉查證,查得他帳號即不致存錯);⑤目標帳號之權杖使用過後,使用者於未完成期間以先前帳號重新登入,全域設定之帳號仍為 `from`,標記不作廢:憑證帶 `accountUuid` 者認得出是先前帳號,但目標帳號之槽位不標記過期;⑥已還原而標記既移除不了亦改寫不了(檔持續被他方占用)者停在 `wrote: true`,其後換發之權杖會被認成目標帳號,由備份與警告救回;⑦`_backup` 各名只留 5 份且不分帳號:標記未了結期間每次換發即收錄者,每次皆為猜測(各有警告與備份),逾 5 次即擠掉較早者;時鐘回調期間連續備份者,只保證最後一次寫入者留下;沒有登入期限之憑證無從認定是否同一次登入,每次換新各占一份.
- **盤點**:`git grep --untracked -n -E "findOwner\(|writeMarker\(|removeMarker\(|keepGuessed\(|keepBeforeRefuse\(" -- src`(`findOwner` 之呼叫 3:`identifyLive`〔四條路徑共用,〈R19〉〕、`listClaude`、`readActive`;`writeMarker` 2:留下與更新;`removeMarker` 6:`detectLive`、`finishActive`、`switchClaude` 4;`keepGuessed` 1:`settleLive`;`keepBeforeRefuse` 2:`captureLive`、`switchClaude`);`git grep --untracked -n -E "keepReplaced\(|isRenewed\(|stampOf\(" -- src`(`keepReplaced` 2:`settleLive`〔〈R19〉〕、`saveLogin`;`isRenewed` 2:`detectSwitch`、`readMarker`;`stampOf` 4:`isRenewed`、`markerTexts`、`judgeLeft`、`markLeft`);`git grep --untracked -n -E "backupText\(|backupCred\(|readRecord\(|isExempt\(" -- src`(`backupText` 之呼叫 2:`backupCred`、`prepareConfig`;`backupCred` 8:`keepGuessed` 2、`keepReplaced` 1、`keepBeforeRefuse` 2、`settleLive` 1 與 `unknownLiveErr` 1〔〈R19〉〕、`claudeKeep.mjs` 1〔〈R18〉〕;`readRecord` 3:`readMarker`〔讀不到者視同沒有〕、`markerTexts`〔讀不到者拒絕〕、`markLeft`〔〈R14〉〕;`isExempt` 1:`runSwitchCli`);`git grep --untracked -n "_switching-" -- src`(檔名只在 `claudeOwner.mjs`).測試 `test/unit-claudeOwner.test.mjs`(60 案)、`test/unit-slotFiles.test.mjs`、`test/unit-cliClaude.test.mjs`.

### R22 使用中之兩份檔須為同一時刻者

- **規則**:凡讀取使用中之憑證與全域設定者一律經 `readLive`(單一擁有者 `src/claudeOwner.mjs`):讀憑證、讀全域設定,再讀一次憑證;兩次所讀不同者以後者重讀,至多重讀 5 次(`LIVE_RETRIES`),仍不同者以固定訊息拋錯(`the live credentials keep changing, please try again later`).憑證檔於其間消失者視為不同.
- **理由**:兩份檔分次讀取.`captureClaude` 等不持 Claude Code 之鎖,讀完憑證而尚未讀全域設定時 Claude Code 完成另一帳號之登入者,得到甲之憑證配乙之帳號資訊,把甲之權杖存入乙之槽位(以替身重現而證實).
- **不取 Claude Code 之鎖**:列表與維持定時執行,取鎖會使使用中之 Claude Code 等候;且 Claude Code 之登入亦分兩次寫這兩份檔,取鎖仍可能讀到只寫了一份者.後者(讀取期間憑證未變,而全域設定尚未更新)由〈R19〉之查證與〈R18〉之〈靜止〉處理,不在本條範圍.
- **盤點**:`git grep --untracked -n -E "readLive\(|readJsonFile\((p\.)?credPath" -- src`(`readLive` 之呼叫 16,凡讀取使用中之憑證者皆經它;直接讀憑證檔者只有 `readBoth` 2 處,與 `claudeKeep.mjs` 之 `readOthers` 1 處〔他設定資料夾之憑證,不讀其全域設定〕).
- **測試**:`test/unit-claudeLiveRead.test.mjs`(9 案:`readLive` 4、`captureClaude` 4、`keepClaude` 1;於第 N 次讀檔之當下改寫使用中之檔,N 逐一走過).

### R17 槽位內之檔毀損

- **判定**:`readSlot`(`src/claudeStore.mjs`)讀槽位之 `.credentials.json`、`.claude.json`、`meta.json`,任一讀不到、不是合法 JSON 或內容不是物件(`null`、陣列、字串)者,以固定訊息拋錯(`can not read …`、`can not parse …`、`invalid …: must be a JSON object`,只帶槽位夾名與檔名,格式為 `slot <槽位夾名>: …`)並帶 `file`;不外洩原始之 `TypeError`,不回顯內容.
- **只有要用到之槽位才擋**:一個槽位之檔毀損不得使無關之動作停擺,故讀全部槽位者一律用 `scanSlots`(`src/claudeSlots.mjs`,不中斷),其餘讀不到者只警告(`skippedNotes`,`slot <槽位夾名> skipped: <檔名> can not be read`).
- **帳號資訊是否可用只有一個判定**(`hasProfile`):`oauthAccount` 為物件且其 `emailAddress` 為 email.槽位、全域設定、登入所得、換新之紀錄皆用之.理由:`oauthAccount` 為 `{}` 或 `emailAddress` 缺、非字串、空字串者若當成完整槽位,切換到它會成功而把全域設定之帳號清空.
- **內容不完整之槽位不得無聲略過**(`readPartial`,經 `loadSlot`):夾名為 email 而沒有憑證檔者列為須重新登入;有憑證檔而 `.claude.json` 不見或沒有可用之帳號資訊者視同讀不到(檔名 `.claude.json`),不得當成沒有該槽位(否則列表看不到、維持登入不處理、切換回「找不到帳號」),亦不得當成完整槽位;四條路徑、列表、登入、輪換候選皆同,切換於取得鎖之前即拒絕.
- **槽位夾為空或只剩 `meta.json` 者視為沒有槽位**(`isBlank`),不論是否全域設定所記之帳號:認定與存回使用中之登入、標記可能過期、切換之目標皆同.維持登入不寫入該夾(備份使用中之憑證,`no-slot`);切換與收錄依〈R19〉可為全域設定所記之帳號建立.列表、維持登入之其餘帳號與輪換候選仍列為須重新登入(不得無聲略過).
- **逐一處置**(站點全集):

| 站點 | 讀法 | 毀損時 |
|---|---|---|
| `listClaude` | `scanSlots`(不中斷) | 該列 `unreadable: <檔名>`、`email` 為槽位名、不可切換、額度為 `error` 之 `unreadable-slot`;`claudeList.mjs` 標 `[讀不到 <檔名>]` 並附處置,其餘列照常 |
| `captureClaude`(認定所屬) | `scanSlots` | 他人之槽位:其憑證檔可讀者照比,其餘不影響、不警告(有未完成之切換者另警告,〈R16〉);自己之槽位以收錄重建,唯其憑證檔可讀而較新者先備份使用中之憑證再拒絕,處置為 `claudeLogin`;認不出屬於誰者先備份再拒絕(〈R19〉) |
| `keepClaude`、`rotateClaude`(每次檢查) | `scanSlots`、`scanSlot` | 該帳號為 `unreadable` 而略過,其餘照常;輪換列入候選並略過(`state: 'unreadable'`),唯使用中帳號之槽位讀不到者拒絕(〈R6〉) |
| `switchClaude` 之目標 | `scanSlot` | 以固定訊息拒絕(沒有可用之帳號資訊者亦同;夾內容全空者同沒有槽位),不動使用中之檔 |
| `switchClaude` 之使用中帳號(步驟 1 寫回) | `scanSlots` 經 `identifyLive` | 所屬之槽位讀不到者(含權杖與其憑證檔相同而認出者)先備份使用中之憑證再拒絕,處置為 `claudeLogin <該帳號>`(`unreadableErr`);認不出所屬,或只憑全域設定之 email 認定而須查證者查不到,又有槽位之憑證檔讀不到者,同樣先備份再拒絕並列出槽位名(該槽位可能正是所屬者;`unknownLiveErr`);與此無關之槽位只警告 |
| `keepClaude` 存回使用中之登入(`keepLogin`) | `scanSlots` | 備份使用中之憑證;屬全域設定所記之帳號者該列為 `unreadable`,屬另一帳號者為 `failed` 並警告,處置皆為以 `claudeLogin` 重新登入該帳號(〈R19〉) |
| `getActiveClaude`、輪換之使用中帳號(`readActive`) | `scanSlots` | 名稱照由帳號資訊推得(所屬槽位讀不到者亦為其夾名);有未完成之切換時,認定略過讀不到者 |
| `captureClaude`(覆寫前備份) | 所存槽位之 `.credentials.json` 原文(`fsReadText`,不解析) | 內容毀損者照樣備份;讀不到者警告而仍重寫(〈R16〉) |
| `detectSwitch`、`markLeft`(外部切換偵測) | `scanSlots` | 須標記之槽位讀不到者為偵測失敗(其餘不影響),`listClaude`、`captureClaude`、輪換、維持登入記切換日誌而不中斷;`switchClaude` 一律標記而不中止(〈R14〉之 `force`) |
| `startRotateClaude` 首次檢查 | `scanSlots` | 視為沒有標記 |
| `setClaudeCredit`、`addClaudeCreditUsage`、`removeClaudeCredit`(`accountName`) | `scanSlots` | 照認其夾名,不拒絕亦不警告(不用其內容) |
| `loginClaude`(暫存資料夾) | `readJsonFile` | 沒有該檔或內容不可用者以固定訊息拒絕,讀不到或不是合法 JSON 者以 `readJsonFile` 之訊息(只含檔名)拒絕,皆帶 `staging` |
| 槽位夾名合 email 之形狀而不合現行規則(〈R19〉之〈可作帳號名稱之 email〉) | `loadSlot` 之 `badNameErr` | 視同讀不到(`file` 為 `BAD_NAME`):列表、維持、輪換照列並附處置,不寫入、不切換 |

- **修復**:一律以 `claudeLogin` 重新登入該帳號(不分是否使用中;各訊息不得互相指向另一個同樣會拒絕之指令).該帳號使用中而其權杖認得出者,收錄亦可重建;換新中途被結束而留下者,執行一次維持登入即復原(〈R18〉之〈未完成換新之紀錄〉),列表對這類槽位印此處置;兩者皆不解析既有內容即重寫三檔,收錄另先備份原有之憑證.
- **憑證檔為合法之物件而沒有完整權杖者不是毀損**:為登入已不可用(換新被拒而遭 Claude Code 清空),`listClaude` 之列帶 `relogin: true`(登入期限已過者亦同),`claudeList.mjs` 標 `[須重新登入]` 並附處置(同時標記可能過期者只印此一行).
- **盤點**:`git grep --untracked -n -E "scanSlots\(|scanSlot\(|loadSlot\(|readSlot\(|readPartial\(|skippedNotes\(" -- src`(`readSlot`、`readPartial` 只由 `loadSlot` 呼叫;`loadSlot` 只由 `scanSlot` 呼叫,其餘皆經 `scanSlots`、`scanSlot`);`git grep --untracked -n -E "hasProfile\(|isBlank\(" -- src`(`hasProfile` 之使用 13:`claudeStore.mjs` 5〔`readSlot`、`readPartial`、`isBlank`、`isOwnCred`、`writeSlot`〕、`claudeSlots.mjs` 3〔`scanSlot`、`mailOf`、`isProfileOf`〕、`findOwner`、`loginClaude`、`identityOf`、`isRenewing`、換新後是否屬他帳號之判定各 1;`isBlank` 10:`claudeSlots.mjs` 4〔`accountOf`、`slotOfMail`、`targetOf` 2〕、`readTarget` 2、`detectSwitch`、`markLeft`、`seeActive`、`identifyLive`);`git grep --untracked -n "unreadableErr(" -- src`(使用中帳號之槽位讀不到時之訊息,一處產生,使用者為 `captureLive`、`switchClaude`、`claudeRotate.mjs` 各 1;輪換於查額度之前即拒絕,不備份,常駐者由其順帶之維持登入備份).測試 `test/unit-slotFiles.test.mjs`(21 案)、`test/unit-loginClaude.test.mjs`.
