//本機事件中樞(只綁127.0.0.1之MQTT broker, 內含排程事件之計時服務); 事件通知之發布端與接收端皆經由它
//代收: 發至單一對象之事件由中樞寫入該對象之收件匣(<事件根>/inbox/<對象>/), 接收端尚未訂閱過者首次訂閱時收到(_all廣播不代收); 交付仍依對象擁有者之專案
//用法: node eventHub.mjs [--ensure [--timeout-sec N]] [--port N] [--event-root 資料夾]
//  (無參數)       前景執行中樞, 收到停止訊號(SIGINT、SIGTERM)後正常結束; 埠已被占用(中樞已在執行或他程式占用)即失敗
//  --ensure       確保中樞在執行: 已可連則不動作並結束; 否則以隱藏視窗之獨立行程啟動並等到可連且啟動完成(寫下hub.pid)為止(--timeout-sec預設20, 逾時為失敗)
//  --port         中樞埠, 預設8717(發布端與接收端須用同一個埠)
//  --event-root   事件根目錄, 預設~/.w-manage-ai/event(內含db/、token、hub.log、hub.pid、timers.json、inbox/、locks/、owners/); 進階用法, 一般不需指定
//離開碼: 0=成功(中樞已在執行、已啟動、前景正常結束); 1=失敗(埠被占用、啟動後仍不可連等); 2=參數錯誤
import { runHubCli } from './src/cliEvent.mjs'


process.exitCode = await runHubCli(process.argv.slice(2), { handleSignals: true })
setTimeout(() => process.exit(), 5000).unref()
