//「本機是否已登入多個帳號」之單一擁有者: 輪換須至少2個帳號; rotateClaude(回傳single)、命令列與技能皆依此判定, 不另寫一份
let MIN_ACCOUNTS = 2


//isSingle, 帳號數是否不足以輪換
function isSingle(n) {
    return !(Number.isInteger(n) && n >= MIN_ACCOUNTS)
}


//singleReason, 帳號數不足之說明(固定詞彙, 不含email)
function singleReason(n) {
    return `only ${n} account${n === 1 ? '' : 's'} in the list, at least ${MIN_ACCOUNTS} required`
}


export { MIN_ACCOUNTS, isSingle, singleReason }
