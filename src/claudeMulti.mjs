//「本機是否已登入多個帳號」之單一擁有者: 輪換須至少2個帳號; rotateClaude(回傳single)、命令列與技能皆依此判定, 不另寫一份
let MIN_ACCOUNTS = 2


//countUsable, 可供輪換與切換之帳號數(帳號不足之判定一律依此計數): 使用中者(其憑證完整), 及憑證完整、登入未過期且未標記可能過期之槽位; rows為[{ active, switchable }]或listClaude之各列
//暫由另一行程借用(borrowed)而其餘條件皆合者亦計: 帳號已登入, 不得報為帳號不足而要使用者再登入一個
let isLent = (r) => r.borrowed === true && !r.stale && !r.relogin && !r.unreadable
function countUsable(rows) {
    return rows.filter((r) => r.active || r.switchable || isLent(r)).length
}


//isSingle, 帳號數是否不足以輪換
function isSingle(n) {
    return !(Number.isInteger(n) && n >= MIN_ACCOUNTS)
}


//singleReason, 帳號數不足之說明(固定詞彙, 不含email); n為可用帳號數, total為清單之帳號數, 兩者不同時一併寫明
function singleReason(n, total = n) {
    let s = total === n ? `${n} account${n === 1 ? '' : 's'}` : `${n} usable of ${total} accounts`
    return `only ${s} in the list, at least ${MIN_ACCOUNTS} required`
}


export { MIN_ACCOUNTS, countUsable, isSingle, singleReason }
