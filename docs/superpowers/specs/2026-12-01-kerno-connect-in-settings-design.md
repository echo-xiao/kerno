# 连接流程搬进设置页 —— 授权、选仓库、前置检查，一处走完

**日期**：2026-12-01
**上游**：
- 架构规格 `docs/2026-11-16-leet-jounry-architecture-spec.md` §11（授权与采集约束）、§13（「首次授权中 / 授权失效」都要有独立状态）
- 总 spec `docs/superpowers/specs/2026-11-16-chrome-extension-github-as-source-design.md`「风险与未决」：**还没画的屏 —— 首次 Device Flow 授权流程**
- 2026-11-29 的决定：连接流程挪出 Side Panel 主界面，做进设置页；主界面只留日常状态和失败时那个重试入口

---

## 一、现在坏在哪 —— 不是「位置不对」，是「根本走不通」

11-29 记下来的是「device code 贴在面板主区域，位置不对」。今晚对着代码核了一遍，**情况比那更糟**：

1. **面板里没有任何一处显示 `userCode`。** `grep userCode src/panel` 是 0。第一片那段内联界面后来被拆掉了，没有替代。
2. **唯一的入口是坏的。** 同步失败且原因是授权（`reasonFor` → `action: "reauth"`）时，note 上有个「重新授权」按钮，它发 `startAuth`。后台回的是 `DeviceCode`（没有 `tab` 字段），`main.ts` 的 `send` 看见不是状态就退回去 `paint()` —— **`userCode` 就这么被扔了**。用户看见的是「点了没反应」。这个项目在静默失败上栽过的第六处。
3. **仓库写死。** `CONFIG.repo = { owner: "echo-xiao", repo: "kerno-data" }`，五处引用（`state.ts`、`connection.ts` ×2、`index.ts` ×2）。换一个人装，只能连我的仓库 —— 而 GitHub App 按安装隔离权限，他连不上，于是得到「找不到仓库」。
4. **`connect` 没有入口。** `needsConnect`（有 token 没 policy）这一态在界面上只表现为「还没连上」的文字，没有按钮。

**我自己感觉不到**，是因为我的 token 是 spike 阶段从 SW 控制台手动拿的，181 天 refresh 一直续着。**181 天后的我，和任何第二个用户，都过不了第一屏。**

## 二、范围

**做：**
- 设置页顶部一张「连接」卡，按四步状态机走：授权 → 选仓库 → 前置检查 → 已连接
- 授权中的那一屏：`userCode` 大字可复制、打开授权页、倒计时、取消
- 选仓库：列出 App 装到了的仓库；一个都没有时引导去建、去装
- 仓库从 `CONFIG.repo` 搬进 kv `repo`，旧安装自动降级
- 主界面的「重新授权」改成：切到设置页并开始授权
- 每一种失败都说人话 + 给一个动作

**不做：**
- **换仓库**（已连接之后改连另一个仓库）。那是数据迁移的问题，不是界面问题 —— 本地 outbox、题库缓存、`captureEpochStartedAt` 都绑着旧仓库。首版只支持「第一次选」和「授权失效后重新授权（仓库不变）」。设置页显示仓库名，不给改的按钮
- **自动建仓库**。§11 实测过并放弃（建仓要账号级 `Administration: write`）
- **断开连接 / 登出**。没有需求，而且「登出之后 outbox 里那几条怎么办」是另一个问题
- 多 Chrome profile 的写端接管（§11 的 `activeWriterId`）—— 不变

## 三、状态机

连接状态由后台算（数据流 §4.3：业务不在面板），面板只渲染。`ConnectionStatus` 扩成：

```ts
export type ConnectionStatus =
  | { kind: "needsAuth"; reason: "never" | "expired" | "revoked" }
  | { kind: "authorizing"; userCode: string; verificationUri: string; expiresAt: UnixSeconds;
      /** 上一次轮询的结果是错误时说一句（码过期、你点了拒绝） */
      error: "expired" | "denied" | null }
  | { kind: "needsRepo"; repos: RepoChoice[] | null; /** null = 还在列 / 列失败 */
      listError: string | null }
  | { kind: "needsConnect"; owner: string; repo: string }     // 选了仓库，前置检查还没过
  | { kind: "failed"; owner: string; repo: string; problem: PreflightProblem; detail: string }
  | { kind: "connected"; owner: string; repo: string };
```

**判定顺序（`state.ts`）**：

1. 有 `pendingAuth` 且没过期 → `authorizing`（**它排最前**：重新授权时 token 还在，但人正在走授权流程，界面得显示那张码）
2. 没 token → `needsAuth`（`reason` 由 kv `authLost` 决定，见 §六）
3. 没 `repo` → `needsRepo`
4. 有 `lastPreflight` 且失败 → `failed`
5. 没 `policy` → `needsConnect`
6. 否则 `connected`

### 3.1 为什么 `pendingAuth` 要落盘

device code 有效 15 分钟。这 15 分钟里人要切到 GitHub 标签页、登录、输码、点授权 —— **侧栏很可能被关掉又打开**，MV3 的 worker 也很可能被杀。放内存里，回来就是一张新码，而 GitHub 那边已经授权的是旧码。

kv `pendingAuth = { deviceCode, userCode, verificationUri, interval, expiresAt }`。`deviceCode` **不进 `PanelState`**（它是凭证；`userCode` 不是，用户要照着念 —— 和 `redact()` 的口径一致）。

### 3.2 谁来轮询

和 `pollRemote` 同一个心智：**面板计时，后台发请求**（D7）。面板在 `connection.kind === "authorizing"` 时每 `interval` 秒发一条 `pollAuth`（不再带 `deviceCode`，后台自己从 kv 取）。

- 关掉侧栏 → 表停了 → 不轮询。重开 → 状态仍是 `authorizing` → 表重新起 → 立刻问一次。**授权在关着侧栏的时候完成也没关系**，重开第一次轮询就拿到 token
- `slow_down` → 后台把 `pendingAuth.interval` 加大，面板下一轮按新的 interval 起表
- 轮询回 `ok` → 存 token、清 `pendingAuth`、清 `authLost`、推一声

为什么不在后台自己 `setTimeout` 循环：MV3 worker 空闲 30 秒就可能被杀，循环会悄无声息地断掉（又一处静默失败）。`alarms` 最短 30 秒，太慢。

### 3.3 选仓库怎么列

GitHub App 的 user token 可以调：

- `GET /user/installations` → 这个 App 装在了哪些账号/组织上
- `GET /user/installations/{id}/repositories` → 每个安装选了哪些仓库

**只列这两个接口给的**，不列 `/user/repos`。理由：§11 实测过，App 对账号下全部**公开**仓库自动有只读权限 —— `/user/repos` 会把它们全列出来，而选了一个公开仓库的结果是第一次推送 403。装了 App 的那几个才写得进去。

列表项 `RepoChoice = { owner, repo, branch: default_branch, private }`。**只收 `permissions.push === true` 的** —— 第二个接口每个仓库都带这个人对它的权限，App 装上了而这个人只有读权限（比如别人组织里的仓库）的那种选了也写不进去。

（2026-12-01 对着 REST 文档核过：两个接口都是给 user access token 的，第一个「Lists installations of your GitHub App that the authenticated user has explicit permission to access」，返回带 `app_slug` / `account.login`；第二个返回 `full_name` / `default_branch` / `private` / `permissions.push`。真机还没调过，见 §八。）

- **一个都没有** → 引导两步：「① 在 GitHub 上建一个**私有**仓库（随便起名，勾上 Add a README —— 空仓库没有 HEAD，前置检查会挡）」「② 把 Kerno 的 App 装到这个仓库上，只选这一个」。两个链接 + 一个「装好了，刷新」按钮
- **恰好一个** → 仍然列出来让人点，**不自动选**。选错仓库的代价是往别人的仓库里写东西，一次点击不值得省
- 公开仓库照列，但行尾标「公开」—— 题解会被所有人看见，这件事得在选之前知道

App 的安装链接：`https://github.com/apps/<slug>/installations/new`。slug 和 client id 一样从 `.env.local` 来（`KERNO_GITHUB_APP_SLUG`）；没配时退回 `https://github.com/settings/installations`，并在构建时警告，和 client id 为空的处理一样。

列表结果**不落盘**，只在 `needsRepo` 期间放内存缓存（worker 被杀就重列一次，几百毫秒）。

### 3.4 选完之后

`chooseRepo` → 写 kv `repo` → 立刻跑 `connect()`（前置检查 + 写 journey/policy）。

- 前置检查失败 → kv `lastPreflight = { ok: false, problem, detail }` → `failed`，卡上说人话 + 「重试」+「换一个仓库」（**这时候换是安全的**：还没写过任何东西，policy 为空）
- 成功 → 清 `lastPreflight` → `connected` → 推 outbox、起第一次 tick

「换一个仓库」只在 `failed` / `needsConnect` 出现，`connected` 之后没有（见「不做」）。

## 四、仓库从 CONFIG 搬进 kv

`CONFIG.repo` 删掉。kv `repo: { owner, repo, branch } | null`。

**旧状态降级**（项目规矩：改了状态机的人负责降级，不能指望人去清）：启动时若有 `tokens` 且有 `policy` 但没有 `repo` → 写入 `{ owner: "echo-xiao", repo: "kerno-data", branch: "main" }`。这是唯一一处还写着这个名字的地方，注释写清它只服务 2026-12-01 之前的那一份安装。

五处引用改成从 kv 读。`gitFor(db, now)` 现在是同步的，它要的 repo 变成异步来源 —— 让 `makeGitClient` 收一个 `repo: () => Promise<RepoRef>`，和 `token` 已经是 provider 同一个形状，调用方不用改成 `await gitFor(...)`。

## 五、界面

设置页的 `first: "connection" | "rules"` 已经在了（没连上时连接排前面），这一片把「连接」那张卡真正画出来。

| 状态 | 卡上是什么 | 动作 |
|---|---|---|
| `needsAuth` never | 「连上你的 GitHub 数据仓库，做过的题和题解存在那里。」 | 连接 GitHub |
| `needsAuth` expired/revoked | 「GitHub 授权失效了（过期 / 被撤销），重新授权一次，仓库不变。」 | 重新授权 |
| `authorizing` | 大字 `userCode`（等宽、可复制）、「在 GitHub 上输入这串码」、剩余分钟数；**公开仓库那句**：「授权后 App 能读你所有公开仓库（GitHub 的规则，不是我们要的），写只限你选的那一个」 | 复制并打开 GitHub / 取消 |
| `authorizing` + error expired | 「这串码过期了」 | 换一串码 |
| `authorizing` + error denied | 「你在 GitHub 上点了拒绝」 | 重新开始 |
| `needsRepo` 列表 | 每行 `owner / repo`，公开的标「公开」 | 点一行 = 选它 |
| `needsRepo` 空 | 两步引导 | 去建仓库 / 去装 App / 装好了，刷新 |
| `needsRepo` 列失败 | 原因（断网 / 授权失效） | 重试 |
| `needsConnect` | 「正在检查 owner/repo…」 | — |
| `failed` | `connectionNote` 已有的三种说法 | 重试 / 换一个仓库 |
| `connected` | 仓库名、同步状态（现有的两行） | — |

**「复制并打开 GitHub」是一个按钮**：面板把 `userCode` 写进剪贴板，再用 `chrome.tabs.create` 打开 `verificationUri`。GitHub 的输码页支持粘贴。打开新标签页不是网络请求，不违反 D7。

**主界面（今天 / 本题）不再出现任何连接 UI。** 没连上时：

- 空态文案已有（「还没连上数据仓库 —— 去『设置』连一下」），加一个按钮「去设置」（`setTab: settings`）
- 同步失败且 `action: "reauth"` 的那条 note：按钮从「重新授权」（发 `startAuth`，坏的）改成「去重新授权」= `setTab: settings` + `startAuth`。**一条消息 `reauth` 在后台做两件事**，不让面板发两条去赌顺序

## 六、授权失效是怎么被知道的

现在 token 刷新失败会抛，outbox 记 `401…` 进 `lastError`，`reasonFor` 翻成「GitHub 授权失效了」。但 token 本身还在 kv 里，所以 `connection` 仍是 `connected` —— 设置页上看不出来。

改：`tokenProvider` 刷新失败（`bad_refresh_token` / refresh 过期）或 API 回 401 时，**清掉 `tokens`，写 `authLost = "expired" | "revoked"`**。于是 `connection` 变成 `needsAuth`，设置页的卡自己就对了。

- 判 expired 还是 revoked：`refreshExpiresAt < now` → expired；否则 revoked（refresh 没过期却被拒，只能是撤销了）
- **不清 `repo`、`policy`、outbox。** 重新授权之后接着推，仓库不变
- 重新授权拿到的 token **能不能访问原来那个仓库**，由下一次 tick 的推送自然验证；访问不了就是 404 → `reasonFor` 已有的「找不到仓库」

## 七、验收

接 acceptance.md 现有编号往后：

1. 新 Chrome profile 装扩展：设置页第一张卡是「连接 GitHub」，今天那屏是空态 + 「去设置」
2. 点连接 → 出码 → 「复制并打开 GitHub」→ 新标签页是输码页，粘贴就是那串码
3. **授权前关掉侧栏、去 GitHub 点完授权、再打开侧栏** → 不是新码，直接进入选仓库
4. 选仓库那屏只列装了 App 的仓库，不列别的公开仓库
5. 没装 App 时：两步引导；装完点「刷新」出现
6. 选一个空仓库 → 「仓库是空的」+ 换一个仓库 能用
7. 选对 → 已连接，outbox 推出去，远端出现 `journey.json`
8. 在 GitHub 上撤销授权（Settings → Applications → Authorized GitHub Apps → Revoke）→ 下一次同步后设置页变「GitHub 授权失效了（被撤销）」，今天那屏 note 是「去重新授权」
9. 重新授权 → 仓库还是原来那个，outbox 里积着的那几条推出去
10. 码等 15 分钟不输 → 「这串码过期了」+ 换一串码
11. 我自己这份旧安装升级后：直接 `connected`，仓库是 `echo-xiao / kerno-data`，什么都不用点（降级那条）

## 八、风险

- **`/user/installations` 对 GitHub App user token 的行为**是按文档写的，没实测。文档说它列「the user access token can access」的安装 —— 对 App 的 user token 就是本 App 的安装。实现时第一件事先在 SW 控制台调一次确认，不对就在这里改口
- `chrome.tabs.create` 不需要额外权限（不读 tab 内容）。剪贴板写入在面板文档里用 `navigator.clipboard.writeText`，需要用户手势 —— 点按钮本身就是
