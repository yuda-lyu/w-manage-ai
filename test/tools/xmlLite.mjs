//測試用之極簡XML解析(unit-claudeAutostart使用): 只支援工作排程XML所需之子集(宣告、元素、雙引號屬性、文字、五個預定義實體、數字參照), 標籤未成對、巢狀錯亂、多個根元素、尾端雜訊即拋錯; 回傳{ name, attrs, children, text }之樹

let ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': '\'' }


function unescapeXml(s) {
    //只認五個預定義實體與數字參照(&#x26;、&#38;), 其餘之&視為錯誤(產製端須已跳脫)
    return s.replace(/&[^;\s]*;?/g, (m) => {
        let num = /^&#(?:x([0-9A-Fa-f]+)|([0-9]+));$/.exec(m)
        if (num) {
            return String.fromCodePoint(num[1] ? parseInt(num[1], 16) : parseInt(num[2], 10))
        }
        if (!(m in ENTITIES)) {
            throw new Error(`xml: unexpected entity ${m}`)
        }
        return ENTITIES[m]
    })
}


function parseXml(text) {
    let i = 0
    let decl = ''
    let m = /^<\?xml[^?]*\?>\r?\n?/.exec(text)
    if (m) {
        decl = m[0].trim()
        i = m[0].length
    }
    let root = null
    let stack = []
    let re = /<(\/?)([A-Za-z_][\w.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>/y
    while (i < text.length) {
        let lt = text.indexOf('<', i)
        let chunk = text.slice(i, lt === -1 ? text.length : lt)
        if (chunk.trim() !== '') {
            if (stack.length === 0) {
                throw new Error('xml: text outside the root element')
            }
            stack.at(-1).text += unescapeXml(chunk)
        }
        if (lt === -1) {
            break
        }
        re.lastIndex = lt
        let t = re.exec(text)
        if (!t) {
            throw new Error(`xml: bad tag at ${lt}: ${JSON.stringify(text.slice(lt, lt + 30))}`)
        }
        i = re.lastIndex
        let [, close, name, attrText, selfClose] = t
        if (close) {
            let top = stack.pop()
            if (!top || top.name !== name) {
                throw new Error(`xml: unbalanced </${name}>`)
            }
            continue
        }
        let attrs = {}
        for (let a of attrText.matchAll(/([\w:.-]+)="([^"]*)"/g)) {
            attrs[a[1]] = unescapeXml(a[2])
        }
        let el = { name, attrs, children: [], text: '' }
        if (stack.length === 0) {
            if (root) {
                throw new Error('xml: more than one root element')
            }
            root = el
        }
        else {
            stack.at(-1).children.push(el)
        }
        if (!selfClose) {
            stack.push(el)
        }
    }
    if (stack.length > 0) {
        throw new Error(`xml: <${stack.at(-1).name}> is not closed`)
    }
    if (!root) {
        throw new Error('xml: no root element')
    }
    root.decl = decl
    return root
}


//child, 取直接子元素(依名稱, 須恰有一個); childs, 取全部同名之直接子元素
let childs = (el, name) => el.children.filter((c) => c.name === name)
function child(el, name) {
    let cs = childs(el, name)
    if (cs.length !== 1) {
        throw new Error(`xml: <${el.name}> has ${cs.length} <${name}>, expected 1`)
    }
    return cs[0]
}


//dig, 依路徑取唯一之後代: dig(root, 'Settings', 'ExecutionTimeLimit')
let dig = (el, ...names) => names.reduce((e, n) => child(e, n), el)


export { parseXml, child, childs, dig }
