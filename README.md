# 月见猫の灵感

一个托管在 GitHub Pages 上的个人灵感静态网站，视觉风格为「软木公告栏上张贴旧报纸剪报」。

## 特色
- 软木底纹 + 木质外框公告栏，支持**日光软木 / 深夜台灯**双模式切换
- 泛黄旧报纸质感卡片、图钉/胶带/回形针装饰、红色印章标记
- 按关键词实时检索、按标签筛选、**随机翻阅一张**旧灵感
- 点击任意剪报即可展开阅读弹窗，支持上一张 / 下一张 / `Esc` 收起
- 每条灵感都是独立的 Markdown 文件，Git 天然留存版本历史

## 在线管理剪报（Sveltia CMS）

访问 `https://tsukimicat.com/admin/`（或点击首页右上角 **`✎ 管理剪报`**），即可在可视化后台里**新建、编辑、删除剪报以及上传照片到 `public/images/`**，保存后自动提交到 GitHub 并触发重新部署。

- **直接用 Token 登录（默认可用，无需额外服务）**：在登录页选择 **Sign In with Token**，填入对 `tsukimi-neko-notes` 仓库有 `Contents: Read and write` 权限的 GitHub Token。
- **想要 GitHub OAuth 一键登录按钮**：可免费部署一个 [sveltia-cms-auth](https://github.com/sveltia/sveltia-cms-auth) Cloudflare Worker，然后取消 `public/admin/config.yml` 中 `base_url` 的注释并填入 Worker 地址。

## 日常如何新增一条灵感？

在 `src/content/notes/` 目录下新建一个 `.md` 文件（例如 `2026-12-27-rain.md`），内容格式如下：

```markdown
---
title: 可选标题
date: 2026-12-27
tags: [灵感, 夜晚]
pinned: false
paper: aged                  # 可选：newsprint | aged | cream | manila | kraft
pinStyle: tape               # 可选：red-tack | brass-tack | teal-tack | tape | clip
stamp: 置顶剪报               # 可选：卡片右上角的印章文字
image: /images/demo.jpg      # 可选：放进 public/images/ 或填完整图片 URL（自动套上白色锯齿边冲印照片样式）
imageCaption: 晚风与窗灯      # 可选：照片下方的小字短注
---

在这里写下你想留住的文字，支持 **加粗**、> 引用 和列表。
```

提交并推送到 GitHub 的 `main` 分支后，GitHub Actions 会自动构建并发布到 GitHub Pages。

## 本地运行与构建

```bash
npm install
npm run dev     # 本地预览
npm run build   # 构建静态文件到 dist/
```

## 部署到 GitHub Pages

1. 在 GitHub 上新建仓库并推送本目录代码到 `main` 分支。
2. 如果仓库地址是 `https://<你的用户名>.github.io/<仓库名>/`，请打开 `astro.config.mjs`，取消 `site` 和 `base` 的注释并填入你的信息。
3. 在 GitHub 仓库的 **Settings → Pages → Build and deployment → Source** 中选择 **GitHub Actions**。
4. 之后每次推送到 `main`，网站会自动更新。
