//列出已存之Claude帳號槽位與目前使用中之帳號(不顯示任何權杖), 並標出可切換者
//用法: node claudeList.mjs [--quota]
//  --quota  另唯讀查詢各帳號之額度, 每列印各視窗之精確百分比與重置時刻(UTC+8); access token將過期者不查; 已以claudeCredit.mjs設定每月贈送之API額度者, 其後多印一列推算之剩餘
//列出前先偵測未經本套件之切換(擴充功能或/login): 被切離之帳號槽位標記[可能過期], 該列之下另印處置(claudeLogin.mjs重新登入)
//登入憑證已不可用(登入已過期, 或換新被拒)之帳號標記[須重新登入], 該列之下另印處置; 使用中之登入已被清空者, 其帳號之列標記[使用中之登入已失效], 處置依其槽位之現況: 仍可用者含切換過去, 可能過期者註明到期後自動試換, 讀不到者指出檔名
//槽位內之檔讀不到者標記[讀不到 檔名]; 前次換新中途被結束而尚未復原者, 處置為執行一次claudeKeep.mjs
//本機不足2個帳號時另印說明; 離開碼: 0=已列出; 1=列出失敗; 2=參數錯誤
import { runListCli } from './src/cliList.mjs'


process.exitCode = await runListCli(process.argv.slice(2))
