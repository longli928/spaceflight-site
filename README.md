# 航天活动日程表预告（外网版）

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](https://github.com/the-shop/mitnc/blob/main/LICENSE)

Muse 空间「航天活动日程表预告」的 Vercel 外网版，部署到 spaceflight.cc.cd。

## 文件

- `index.html` — 前端单文件（内联 CSS/JS）
- `data.json` — 定时生成的静态发射数据，前端只读它
- `scripts/generate.mjs` + `scripts/schedule-core.mjs` — 定时抓取合并、生成 data.json
- `.github/workflows/refresh.yml` — 每 2 小时整点定时生成并提交 data.json
- `api/seeds.json` — 种子数据（官媒通报、航行通告、中文译文、兜底快照）
- `vercel.json` / `package.json` — 部署配置

## 数据怎么更新

- **自动更新（打开不触发）**：GitHub Actions 每 2 小时整点（北京时间偶数整点
  20:00、22:00、0:00…）运行 `scripts/generate.mjs`，抓 NASASpaceFlight 清单后端
  （api.nextspaceflight.com）的发射清单与详情，并抓 Go4Liftoff（转载 Launch Library 2）
  补充发射窗口、徽章、航迹链接、更新、飞行计划、助推器，合并种子后写出静态
  `data.json` 并提交回仓库，Vercel 随提交自动部署。访客打开页面只读静态
  `data.json`，永远不触发抓取；页面「数据更新时间」= 上次定时生成时间，
  「数据下一次更新」= 下个偶数整点。生成失败时保留旧 `data.json` 不覆盖。
- **人工同步种子**：航行通告参数（NASASpaceFlight 论坛拦服务器抓取）和已发射的官媒结果通报/实拍
  靠 agent 查证后写入 `api/seeds.json`，随代码提交部署生效。中文译文也存在种子里，
  新发射无译文时先显示英文，同步后变中文。
- **功能更新**：改代码提交 GitHub，Vercel 自动构建部署，域名不变。

## 规则

- 无航行通告不画航迹图；无核实实拍不放图；无官方任务页不显示链接；发布时间不推算。
- 发射实拍：过往已发射不回溯补图；以后每发新发射飞完后，从其官方通报原文找配图直链
  （核实为本发实拍、验证可热链）写入种子 `result.photoUrl`，逐步累加。
- 中国发射的通报和图片从新华网和人民日报中文版获取：飞完后去两站找中文通报原文，
  通报要点、载荷用途以原文为准，配图从原文提取直链挂入（仔细查正文图与图注，
  很多通报有图）；两站确实无通报才用其它官方来源并注明。
- 页脚来源只写 Launch Library 2 与 NASASpaceFlight 论坛。
- 种子里只放公开数据，无任何密钥。

## 许可证

本仓库自有代码以 [MITNC-1.0](LICENSE)（MIT + NO CLAUDE License）发布。发射数据、官媒通报与图片、内嵌 DSEG 字体（SIL OFL 1.1）等第三方内容遵循各自许可与来源标注。第三方依赖、素材与数据遵循各自许可，不在本许可证覆盖范围内。
