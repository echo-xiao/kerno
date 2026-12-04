# kerno-ext

Kerno 的写端：Chrome 扩展（侧栏）。把 LeetCode 题、网页和自己的笔记都做成卡片，按时间复习，
写进你自己的私有数据仓库（`kerno-data`）。LeetCode 是其中一个来源：它的 AC 记成一次复习完成。

最初的设计见仓库根下 `docs/superpowers/specs/2026-11-29-kerno-extension-capture-to-commit-design.md`；
通用化以后的总体设计见同目录 `2026-12-03-kerno-generic-product-design.md`。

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

## 导入题解和笔记（Notion / Obsidian 导出的 Markdown）

设置页「导入题解 · 选文件 ›」可以一次选多个 `.md`。认得出是哪道 LeetCode 题的写进那道题的 `cards/lc-<题号>-<slug>/card.md`，**其余的每个文件建成一张自己的笔记卡**（空文件、超限的除外）。

- **LeetCode 题的文件名必须是 `题号.md`**（如 `22.md`）。只有这三种算 LeetCode 题（宁可少认，不写错卡）：
  1. 文件名（去掉目录）就是题号：`22.md`、`notes/22.md`，且这题在题库里；
  2. 第一行（跳过 YAML front matter）是「题号. 英文题名」（`.` `．` `、` `:` `：`，可带 `#`），且题名就是这题的英文题名（不分大小写、不计标点，或直接写 slug）：`# 22. Generate Parentheses`；
  3. 文件名是「题号. 英文题名.md」或 Notion 导出的「题号 英文题名 <id>.md」，题名同上：`22 Generate Parentheses 1a2b3c.md`。
- 其余都建成笔记：`# 1. Introduction`、`1、背景`、`2024 回顾.md`、中文题名的 `22. 括号生成`（文件名不是 `22.md` 时）。题名只是前缀也不算（`206 Reverse Linked List II` 不会写进 206）。
- 笔记卡：标题是第一行非空行（跳过 front matter，去掉开头的 `#`），正文是去掉标题那一行之后的原文；只有一行标题的，card.md 就是那一行。本机已有同标题的笔记卡跳过（同一份导出导两次）。
- 仓库里已经有 `card.md` 的题不会被覆盖。
- 一次最多 500 个文件、每个不超过 200 KB，非 `.md` 忽略。正文原样写入（UTF-8）。
- 写进题卡的那些一个 commit；新建的笔记每 50 张一个 commit。
- 新用户题库还空时，`22.md` 和第一行「22. 题名」的先在本机等；回溯把那题补进来后按同样的规则再认一遍：对得上写进题卡，对不上建成笔记。

### 格式不对的笔记：交给你自己的 AI 转一遍

Kerno 不调用 AI，也不要 key。设置页「转换用的 prompt · 复制 ›」复制下面这段，连同笔记一起交给 ChatGPT / Claude 等，
转出来的 `.md` 直接用「导入题解」导入。

- **Notion**：页面或数据库右上 `···` →「导出」→ 格式选「Markdown & CSV」，解压后把 `.md` 交给 AI（页面标题是「题号. 英文题名」的可以直接导入，不用转）。
- **Obsidian / 普通 Markdown 文件夹**：直接把文件交给 AI。
- **备忘录 / 其他**：复制文字粘到 prompt 末尾。

```text
把下面的笔记整理成 Kerno 能导入的 Markdown 文件。规则：
1. 一条笔记一个文件；一次给多条就分别输出多个文件。
2. LeetCode 题：文件名必须是「题号.md」（例如 22.md）—— Kerno 靠文件名认题，别的文件名都会建成普通笔记；第一行写「题号. 英文题名」，例如「22. Generate Parentheses」。
3. 其他笔记（文章、读书、课程……）：第一行写标题，例如「# 间隔重复怎么做」；文件名用标题。
4. 正文用我的原话，不要改写、不要总结、不要补充；只去掉和这条笔记无关的内容。
5. 重点句子用 <mark>**…**</mark> 标出（原文里加粗、高亮、标颜色的地方）。
6. 代码放进代码块并标语言，例如 ```python，代码一个字都不要改。
7. 最后一行写标签，形如 #回溯 #动态规划 #面试/字节；标签是多条笔记共用的分类，不要为每条造一个专属标签。
8. 不要加 YAML 头、不要加「题目描述」小节、不要编造日期。
笔记：
<在这里粘贴，或者上传 Notion 导出的文件>
```
