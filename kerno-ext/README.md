# kerno-ext

Kerno 的写端：Chrome 扩展。把 LeetCode 的 AC 采集下来，记成一次复习完成，
用一个 commit 写进你自己的私有数据仓库（`kerno-data`）。

设计见 `leetcode-journey/docs/superpowers/specs/2026-11-29-kerno-extension-capture-to-commit-design.md`，
实现计划见同目录 `plans/2026-11-29-kerno-ext-capture-to-commit.md`。

## 构建与加载

```bash
npm install
echo "KERNO_GITHUB_CLIENT_ID=Iv23li..." > .env.local   # 见下
echo "KERNO_GITHUB_APP_SLUG=kerno-xxx" >> .env.local  # 见下
npm run build
```

然后 chrome://extensions → 打开开发者模式 → 加载已解压的扩展程序 → 选 `dist/`。

```bash
npm test        # 全部单测，不需要浏览器
npm run typecheck
```

## Client ID 从哪来

需要你自己注册一个 GitHub App（扩展没有权限替你注册，也没有权限替你建仓 ——
建仓要账号级 `Administration: write`，那是「能管理你所有仓库」，不值得）：

1. https://github.com/settings/apps/new
2. **Repository permissions** 只给 **Contents: Read and write**
3. 勾上 **Enable Device Flow**，保持 **Expire user authorization tokens** 勾上
   （8 小时 token + 181 天 refresh；关掉之后再想开回来是一次迁移）
4. Webhook 的 **Active** 去掉勾
5. 建完在页面顶部抄 **Client ID**（`Iv23li...`），写进 `.env.local`
6. **Install App** → **Only select repositories** → 只选数据仓库那一个
7. 抄 App 的 **slug**（设置页 URL `github.com/settings/apps/<slug>` 的最后一段，
   也是公开页 `github.com/apps/<slug>`），写进 `.env.local` 的 `KERNO_GITHUB_APP_SLUG`。
   设置页「选一个仓库」那张卡上的「去装 App」拼的就是 `github.com/apps/<slug>/installations/new`；
   没配时退回 `github.com/settings/installations`（从那儿装不了新的），构建时会警告

仓库**不再写死**：第一次连接时在设置页里选（只列装了这个 App、你能推的仓库）。
2026-12-01 之前装的那一份会在启动时自动补成原来那个仓库（`background/repo.ts` 的
`migrateRepo`），不用重新选。

Client ID 不是秘密，它会明文编进 `dist/background.js` —— Device Flow 不需要
client secret，扩展里没有任何需要藏的东西。真正不能外泄的是运行期的 token，
它只存在 IndexedDB 里，日志和错误信息经过 `redact()`。

三个会卡住人的点（spike 2 实测）：**注册、安装、授权是三件事**；**装了但没选对仓库**
的表现是「连上了却什么都读不到」；私有仓库没装 App 时 GitHub 返回 **404** 而不是 403。

## 今天能做什么

- 授权 GitHub（Device Flow + 自动刷新），连接前检查空仓库 / 没装 App / 强制签名
- 采集 LeetCode 的终态提交（登录态三态可分；offset 按实返条数推进；
  `activity/coverage.json` 当唯一终止依据；首次回溯 30 天并明示不完整）
- 把 AC 判成 `NewProblemSolved` / `ReviewCompleted` / 仅活动 / 接入前回填（只走自动间隔）
- 归档、完成事件、投影、outbox 在**一个本地事务**里落盘
- 一个 commit 写进仓库：`base_tree` 保留无关文件，ref 更新 `force: false`

## 还不能做什么

轮次复习、每日额度、`plans/`、练习模式、今日队列、三层阅读、题解编辑与冲突解决、
分享卡、题单、统计。新题的 `prompt.md` 也还没有来源（`promptOrigin` 写 `null`，
阅读链渲染空态）。

## 数据写到仓库哪些路径

```
journey.json                              连接时写三个字段
policies/<policyVersion>.json             不可变的规则快照（内容寻址）
activity/submissions/<YYYY-MM>.jsonl      按 submissionId 去重的终态提交
activity/coverage.json                    采集窗口、游标、是否不完整
reviews/<YYYY-MM>.jsonl                   完成事件（只追加）
cards/lc-<四位题号>-<slug>/meta.json        schedule + solutions[] + AC 时间
cards/lc-<四位题号>-<slug>/card.md          题解（原 problems/*/review.md）
cards/lc-<四位题号>-<slug>/solution_<submissionId>.<ext>
```

`meta.json` 只做加法：`migratedFrom`、`promptOrigin`、`techniques`、`companies`、
`title`、`difficulty` 原样保留，未知字段透传。用户自己放进去的文件**保留、不读、不删、不显示**。

## 验收记录

`docs/acceptance.md`。里面有一节「未测的」，别把它删掉 —— 真实并发、离线叠加、
跨日归属这几条本片没测，不声称测过。

## 导入题解（Notion 导出的 Markdown）

设置页「导入题解 · 选文件 ›」可以一次选多个 `.md`，每个文件对应一道题，写成该题的 `cards/lc-<题号>-<slug>/card.md`。

- 一题一个 `.md`。文件名或第一行标题以题号开头即可：`347.md`、`347 前K个高频元素.md`、`# 347. 前 K 个高频元素`。Notion 数据库「导出 → Markdown」出来的页面文件名就是标题，标题带题号就能直接用。
- 只导入已经在题库里的题；对不上题号的文件跳过，不会新建卡片。
- 仓库里已经有 `card.md` 的题不会被覆盖。
- 一次最多 500 个文件、每个不超过 200 KB，非 `.md` 忽略。正文原样写入（UTF-8）。
- 不管选多少文件，只推一个 commit。
