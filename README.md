# 航天活动日程表预告（外网版）

Muse 空间「航天活动日程表预告」的 Vercel 外网版，部署到 spaceflight.cc.cd。

## 文件

- `index.html` — 前端单文件（内联 CSS/JS）
- `api/schedule.js` — serverless 函数，抓取并合并数据
- `api/seeds.json` — 种子数据（官媒通报、航行通告、中文译文、兜底快照）
- `vercel.json` / `package.json` — 部署配置

## 数据怎么更新

- **自动抓取**：`api/schedule.js` 抓 NASASpaceFlight 清单后端（api.nextspaceflight.com）的发射清单与详情，
  并抓 Go4Liftoff（转载 Launch Library 2）补充发射窗口、徽章、航迹链接、更新、飞行计划、助推器。
  响应带 CDN 缓存，缓存到期点对齐北京时间每 2 小时偶数整点（20:00、22:00、0:00…），
  即数据每 2 小时刷新一次；源站抓取失败时返回种子快照兜底。
- **人工同步种子**：航行通告参数（NASASpaceFlight 论坛拦服务器抓取）和已发射的官媒结果通报/实拍
  靠 agent 查证后写入 `api/seeds.json`，随代码提交部署生效。中文译文也存在种子里，
  新发射无译文时先显示英文，同步后变中文。
- **功能更新**：改代码提交 GitHub，Vercel 自动构建部署，域名不变。

## 规则

- 无航行通告不画航迹图；无核实实拍不放图；无官方任务页不显示链接；发布时间不推算。
- 发射实拍：过往已发射不回溯补图；以后每发新发射飞完后，从其官方通报原文找配图直链
  （核实为本发实拍、验证可热链）写入种子 `result.photoUrl`，逐步累加。
- 页脚来源只写 Launch Library 2 与 NASASpaceFlight 论坛。
- 种子里只放公开数据，无任何密钥。
