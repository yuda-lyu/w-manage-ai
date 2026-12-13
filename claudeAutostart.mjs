//開機自動監看(只在Windows有效): 產製常駐監看之工作排程XML、印註冊指令、唯讀查詢是否已註冊; 本命令不自行註冊、不自行刪除
//用法: node claudeAutostart.mjs --xml <檔> [--threshold 99.5] [--interval 1]   產XML(UTF-16LE含BOM)並印註冊指令(須在「以系統管理員身分執行」之終端機執行)
//      node claudeAutostart.mjs --status                                       以schtasks /query唯讀查詢並印已註冊或未註冊與上次結果
//      node claudeAutostart.mjs --remove                                       印刪除指令(不自行刪除)
//工作內容: 開機觸發加每10分鐘之心跳觸發, 執行claudeRotate.mjs --interval(常駐, 已有監看者時新起者立即離開), LogonType為S4U(session 0, 無視窗)
//離開碼: 0=完成; 1=平台不支援或執行失敗(如取不到使用者SID); 2=參數錯誤
import { runAutostartCli } from './src/cliAutostart.mjs'


process.exitCode = await runAutostartCli(process.argv.slice(2))
