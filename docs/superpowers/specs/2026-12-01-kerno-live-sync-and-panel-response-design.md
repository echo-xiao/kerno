# 三处即时同步，与面板为什么不跟手

**日期**：2026-12-01（第二稿：A-2 从「全量重建 + 第四条豁免」改口成 keyed 复用，见 §A-2；
第三稿：对着代码核了一遍引用，三处要补 —— keyed 复用漏了 `pbody` 和 `bar` 两层容器
（§A-2a；`···` 菜单在 `bar` 里，第二稿把它记在题解卡名下，照原样实现修不掉那个症状），
`recapEditor` 改由 `editing` 决定时漏了一道闸（§A-4）；另外多量一件事（§五之二））
**上游**：
- 架构规格 `docs/2026-11-16-leet-jounry-architecture-spec.md` §2、§6.3、§9、§10、§13
- 数据流与契约 `docs/2026-11-17-kerno-data-flow-and-contracts.md` §4.3、§5.1、**D7（面板不发网络请求）**
- 前序：`2026-12-01-kerno-chrome-tail-design.md` §一（它量的是网络形状，这一片量的是别的东西）
- 前序：`2026-12-01-kerno-wysiwyg-recap-design.md` §六（三处同步那一节 —— 它的结论要改口，见下）

**代码**：`kerno-ext`

---

## 一句话

两件事写在一片里，因为它们是同一个要求的两半：**「在哪儿改了，别处立马就是新的」**。
一半是把远端变化送到眼前（同步），一半是送到眼前之后界面不要抖、不要把人正在做的事弄掉
（响应性）。只做前一半，结果是每几秒抖一次 —— 比现在更糟。

---

## 先量再定

### 一、三个 GitHub 接口的实测（2026-12-01，`kerno-data` 真仓库）

| 请求 | 耗时 | 配额 |
|---|---|---|
| `GET /git/ref/heads/main`（`getHead` 现在走的） | ~250–350ms | −1 |
| 同上带 `If-None-Match` → **304** | ~290ms | **0** |
| `GET /contents/<path>?ref=main`（sha + base64 内容一次给齐，样本 497 字节） | ~200–250ms | −1 |
| 同上 304 | ~260ms | **0** |
| `GET /git/trees/<sha>?recursive=1`（2857 条） | ~550–590ms | −1 |

**`x-ratelimit-remaining` 在三次连续 304 之后一个数都没动**（4994 → 4994 → 4994 → 4994），
而中间那次 200 扣了 1。这一条是整片设计的地基：**条件请求在「没变」的时候是免费的**，
所以「每几秒问一次远端变了没」不是一个要省着用的东西。

### 二、现在读一份题解要四个往返

`content.ts:53-99` 的 `refreshRecap` 三步，展开到 `gitClient` 是四次网络：

```
head()            → GET /git/ref/heads/main            ~300ms
tree(head)        → GET /git/commits/{sha}（treeShaOf） ~250ms   gitClient.ts:80-83
                  → GET /git/trees/{sha}?recursive=1    ~570ms   gitClient.ts:94-97
readText(...)     → GET /git/blobs/{sha}                ~250ms   gitClient.ts:125
```

为了知道一个 2KB 文件变没变，先拉一棵 2857 条的树。而「你刚在 GitHub 上改过」
恰好是 HEAD 变了、树缓存必然落空的那一刻（`gitClient.ts:88` 的缓存键是 commit sha）。

### 三、刷新的触发点只有两个，而它们都不在「你正看着它」的时候

- `getState` 里的 `void deps.refreshShownRecap()`（`router.ts:128`）
- 5 分钟的 alarm（`config.ts:13` `alarmPeriodMinutes: 5`）

全仓只有这两处调得到 `refreshShownRecap`。`getState` 只在**打开面板**和**面板发完一条
消息后**发生。你坐在侧栏里看着它、或者刚从另一个窗口的 GitHub 切回来 ——
这两条路一次都不触发。

`wysiwyg-recap-design.md` §六写的是「『开侧栏』『切到另一道题』『每 5 分钟』三条路都会刷，
延迟是秒级不是分钟级」。**那句话要改口**：它漏了最常见的一种 —— 当前标签页根本不在
LeetCode 上（`activeProblem.ts:15` 只认 `leetcode.com/problems/`），而那正是
「在 GitHub 上改完想回来看看」的场景。（刷哪道题这件事 `index.ts:513` 和
`router.ts:120-129` 已经收口到 `shownProblem` 了，坏的不是「刷谁」，是「什么时候刷」。）

### 四、面板只有一种渲染模式

`dom.ts:922` `root.textContent = ""`，然后从 `PanelState` 重画全部。
重画的时机由后台异步推送决定（`notify.ts`）。于是**所有瞬时状态只活在 DOM 里**：
菜单开没开（`dom.ts:838`）、光标在哪、选区、撤销栈、输入法有没有在组合。

已经为这件事打过四个补丁：`openPicker`（`dom.ts:443`）、`ladderDraft`（`dom.ts:457`）、
`ladderScroll`（`dom.ts:471`）、以及 `dom.ts:919` 那道「picker 开着就直接 return」
和 `main.ts:105` 那道「DOM 里有 picker 就不重画」。**四条补丁救的是同一个病。**
菜单和编辑器没赶上。

### 五、还没量的那个数 —— 它决定 B-2 的常量

（**第三稿加一条**：还没量的其实是两件事，第二件在「五之二」。
第一件定 B-2 的常量，第二件定 B-2 到底省不省电。）

上面三张表量的全是**成本**（耗时、配额）。B-2 承诺的「立马」靠的是另一个数：
**远端改完之后，带 `If-None-Match` 的那个请求多久才开始返 200。**
GitHub 的 REST 这一侧是有缓存的，这个传播延迟不是 0，而且它直接加在端到端上。

**这个数没量。** 所以：

- 「5 秒轮询 → 最坏 5.5 秒」这句话在量到它之前是**估**，不是结论
- B-2 的 5 秒间隔也该由它定 —— 如果传播本身要 3 秒，把轮询压到 2 秒是白耗电
- 量法写在验收 #30a：`git push` 之后立刻起一个秒级的条件请求循环，记下第一次 200 的时刻

这一条排在 B 的所有实现之前（见「顺序与理由」）。

### 五之二、侧栏到底报不报 `document.hidden`

B-2 的两条承诺 ——「切到别的窗口就停表」「关掉侧栏就停表」—— 机制不是同一个：

- **关掉侧栏**：文档被销毁，表跟着没了。这条不靠任何 API，是白得的
- **切到别的窗口 / 侧栏被折叠**：靠 `document.hidden` 和 `visibilitychange`。
  **而 Chrome 的 Side Panel 文档在这两种情形下报不报 hidden，没量过**

侧栏是**每个窗口一份**的（见 B-2 副作用 2），切到另一个窗口时这一份并没有被关掉。
如果它不报 hidden，那么：

- 「面板 `document.hidden` 时停表」是一句空话，三个窗口就是常驻 36 次/分钟
- 验收 #27 的前提不成立 —— 那条用例在 jsdom 里会过，真机上盖不到
- #33（切回来立刻是新的）仍然成立，因为表根本没停过 —— **它测不出这件事**

配额上无所谓（304 免费），要的是别把「不看的时候不耗电」写成结论。
量法写在验收 #30b，和 #30a 一起做，半小时两件事一起有答案。

**量完如果发现不报 hidden**：退路是现成的 ——
`chrome.windows.onFocusChanged` 在后台一侧就能知道哪个窗口在前台，
由后台决定理不理这条 `pollRemote`，而不是让面板自己停表。
但这是**量完才决定要不要做的东西**，不要先写进实现。

---

## 三个根因

这一片不是四个 bug，是三个根因。四个症状（卡 / GitHub 改了不更新 /
点 ··· 点不到编辑 / 编辑之后很难改）都从它们出来。

### 根因一：重画是全量的，而瞬时状态只在 DOM 里

- **编辑之后很难改**：打字停 500ms（`dom.ts:592-602`）→ `saveDraft` →
  `router.ts:207` 返回 `deps.state()` → `main.ts:71` 看到回应里有 `tab` 就整棵重画 →
  contenteditable 被 `renderBlocks(parseMarkdown(view.text))` 重新造一遍（`dom.ts:575`）。
  **每打半秒字，框被换掉一次，光标回开头。**
- **点 ··· 点不到编辑**：菜单开合是 `menu.hidden`，不在状态里。打开侧栏那一下
  `getState` 会 `void tick("panel")` + `void refreshShownRecap()`（`router.ts:125-128`），
  两条结束都 `notifyPanel` → 重画 → 刚点开的菜单被关掉。`tabs.onActivated / onUpdated`
  还各推一声（`index.ts:90-96`），而它们**不管面板该显示的东西变没变**。
- **卡**：不是 CPU（面板状态实测 9.8ms）。是每条消息的回应都是一份全量状态 +
  一次全树重建 + markdown 重新解析，叠上 MV3 worker 休眠后的冷启。

### 根因二：读的粒度太粗，刷的触发点太少

见上面「先量再定」二、三。

### 根因三：编辑器的可见性是推导出来的，不是一个状态

`state.ts:129-131` 写死了一条决定，原话：

> 草稿在 = 编辑器开着。不另存一个「正在编辑吗」的开关 —— 两份真相会打架，
> 而且 worker 被杀之后那个开关就没了，草稿却还在。

**顾虑对了一半，结论错了。**「我点了编辑」这个意图从来没被记下来，它被编码成一个
副作用（去建一份草稿），而这份草稿要连过四道闸才变成屏幕上的框：

| 闸 | 位置 | 过不去会怎样 |
|---|---|---|
| 认得出这道题的 slug | `index.ts:158-163` | `allLibrary` 里没这个 problemId **且**当前标签页不在题目页 → `return`，只有一行 console.log |
| 题解里没有 `raw` 块 | `index.ts:169` | 同上静默 return（今天不会撞：336 份零份落 raw，`roundtrip.test.ts` 钉着） |
| 重算出来的 `tab` 恰好是 `problem` | `view.ts:711-712` | 不是就把 `recapEditor` 整个 null 掉 |
| 这期间没有 flush 清掉草稿 | `index.ts:392-402` | `clearDraft` 只按 problemId，不比对是不是你刚建的那份 |

**四道闸全是静默的**，所以表现统一成「点了没反应」。而第一、三道闸恰好被最自然的
那个流程同时踩中：在 GitHub 上改完 → 切回侧栏 → 点 ··· → 点编辑。此刻当前标签页是
GitHub，`currentProblem()` 返回 null，于是 `tabFor`（`activeProblem.ts:77-83`）走到
`if (lastManual) return lastManual.tab` —— 你只要在非题目页上手动点过一次 tab，
这里就回「今天」或「设置」，编辑框和题解卡一起不出现。

那条注释给的理由（worker 被杀开关就没了）是可以解决的：**把开关也落盘就不会没。**

---

## 做什么

### A. 面板响应性（根因一、三）

#### A-2　keyed 复用：把四条豁免换成一条规矩

**先做这一条，它是 A 的地基。**（第一稿把它排在 A-1、A-4 之后，而且做法是
「全量重建 + 给编辑区再开一条豁免」。**12-01 当场改口**：那是第五条豁免，
而前四条救的是同一个病 —— 下一个要存瞬时状态的东西还会撞第六次。原话留在
「不做什么」表里。）

**一个函数，三十行。** 顶层块各带一个 key，重画时按 key 对位：

```ts
interface Block {
  key: string;                            // 这一块是谁
  build: () => HTMLElement;               // 没有、或者 key 变了 → 造
  update?: (node: HTMLElement) => void;   // key 没变且声明了它 → 只跑这个
}

function reconcile(parent: HTMLElement, blocks: Block[]): void {
  const have = new Map<string, HTMLElement>();
  for (const n of [...parent.children]) {
    const k = (n as HTMLElement).dataset.key;
    if (k) have.set(k, n as HTMLElement);
  }
  blocks.forEach((b, i) => {
    const old = have.get(b.key);
    const node = old && b.update ? (b.update(old), have.delete(b.key), old) : b.build();
    node.dataset.key = b.key;
    if (parent.children[i] !== node) parent.insertBefore(node, parent.children[i] ?? null);
  });
  for (const stale of have.values()) stale.remove();
  // 没有 data-key 的陌生节点也要清 —— **第一版漏了这一条**（实现时 TDD 抓到的）。
  // 它进不了 have，所以上面那一行永远清不到它。不是假想的情形：
  // `main.ts` 的 `disconnected()` 会 `root.textContent = ""` 然后塞两个裸 <p>,
  // 下一次 paint 成功时那两行会留在恢复出来的面板上面。
  for (const n of [...parent.children]) {
    if ((n as HTMLElement).dataset.key === undefined) n.remove();
  }
}
```

**关键在于复用不是普遍开启的**：`update` 没写的块**照旧整个重建**，和今天一模一样。
只有「这一块声明了自己有瞬时状态」时才保节点。于是风险面还是那三块，
但**规矩只有一条，写在一个地方**，不是散在四个 `if` 里。

##### A-2a　reconcile 要跑两层，因为 `pbody` 每次都是新的

**这一条是实现前必须落进稿子的**：`dom.ts:938` 每次重画都 `const body = el("div", "pbody")`
—— 一个全新容器。只删掉 `dom.ts:922` 那句 `root.textContent = ""` 是不够的：
老 `body` 会被整块换掉，里面的编辑区节点一样没了，**光标照样回开头**。
（第二稿那张 key 表把 `bar` 和 `recap:` / `list` / `notes` 并排列在一起，
而前者是 `root` 的孩子、后者是 `body` 的孩子 —— 混层了。）

所以：

- `root` 上 `reconcile(root, [bar, body])`
- `body` **自己就是一个声明了 `update` 的块**，key 恒为 `"body"`，
  它的 `update` 就是对自己的孩子再跑一次 `reconcile`
- 同一个函数跑两遍，不需要第二套机制 —— 这正是「规矩只有一条」要的那个性质

**`···` 菜单不在题解卡里，它在 `bar` 里。** 第二稿那张表把「菜单开没开」记在
`recap:<problemId>` 名下、而 `bar` 标成「重建」—— **照那样实现，「点 ··· 点不到编辑」
一点都修不掉。** `dom.ts:51` 是
`pbar.append(view.recap ? recapMenu(view.recap, send) : el("span", "pslot"))`，
菜单的开合是那一棵里的 `menu.hidden`（`dom.ts:838`）。所以 `bar` 也得有 `update`，
而且它的 `update` 同样是「对孩子再跑一次 `reconcile`」—— 第三处用同一个函数。

| 挂在哪 | key | `update` 做什么 | 保的是什么 |
|---|---|---|---|
| `root` | `bar` | **对孩子再跑一次 `reconcile`** | 右槽那棵（菜单）的节点 |
| `root` | `body` | **对孩子再跑一次 `reconcile`** | 下面这几块的节点 |
| `bar` | `logo` / `nav` | — （重建） | — （`aria-current` 跟着重建就对了） |
| `bar` | `menu:<problemId>` | **把处理器整套重挂一遍**（不是抄 disabled / title 那两个字段） | **`···` 菜单开没开**（`menu.hidden`） |
| `bar` | `slot` | — （重建） | — （不在题目页时的占位） |
| `body` | `settings` | — （重建） | 里面的梯子靠 `ui`，见 A-2b |
| `body` | `picker:<dim>` | **什么都不做** | 勾选草稿只在 DOM 里（§7：点完成才提交） |
| `body` | `recap:<problemId>` | — （重建） | — （菜单搬到 `bar` 之后它一样瞬时状态都没有：药丸是 `aria-pressed`、正文是渲染出来的，重建就对了） |
| `body` | `editor:<problemId>` | **只有 footer**：字数、状态文案、工具条 | 光标、选区、撤销栈、输入法组合 |
| `body` | `list` / `notes` | — （重建） | — |

`menu:<problemId>` 和 `slot` 是**两个不同的 key**，这是故意的：从题目页切走时
key 从 `menu:33` 变成 `slot`，老那棵连同它开着的菜单一起被清掉 —— 正是想要的。

**菜单那一块的 `update` 要整套重挂处理器，不许逐项抄字段。**（第三稿写的是
「菜单项的 disabled / title」两行，**实现时复审抓到那是错的、而且是这一片
自己造出来的回归**：`recapMenu` 的两个监听器是**按 build 时的状态有条件挂上**的，
而且捕获了 build 时的数据 —— `copyRecap` 捕获 `recap.source` 的内容。
于是节点一复用就有两个静默后果：改两个字保存之后「复制」复制的是**改之前**那一版；
而没写题解时「复制」建出来是禁用的、**压根没挂监听器**，写完保存后 `update` 把它
`disabled = false` → 按钮能点了，点下去什么都不发生 —— 正是 `dom.ts:890-893`
那条注释说「这一片在修的那个毛病（画了但没接线）」。）

**为什么不是加宽 key。** 考虑过 `menu:<id>:<source 空吗>:<blocked>`，否了：
复制捕获的是 `source` 的**内容**不是它空不空，改两个字保存之后这个 key 一样不变。
要让 key 反映内容就得把题解正文（或它的 hash）塞进 `data-key`，而 key 是会落到
DOM 属性上的，不能塞几 KB 进去。

**为什么整套重挂没有「得记着写一遍」那个腐烂风险**：它不列字段，它重跑
挂处理器的那段代码本身。以后往菜单里加任何东西，加在那段代码里就自动被覆盖。
这也是风险 1 那条「列不清的就不要声明 `update`」的正解 —— **列不清就别列，
整套重来**。`menuListeners` 那个 `AbortController` 由此从「防监听堆积」
变成这条路的正式机制，更不能删了。

picker 开着时 `body` 的孩子是 `[picker:<dim>]` 一个，别的都不在 —— 和今天
`dom.ts:926-935` 那条「picker 盖住整个 pbody」提前 return 的路等价，
只是换成了「这一轮的 blocks 就只有它」。

**key 里带 problemId 不是装饰，它是安全条件。** 换一道题 → key 变 → 老老实实重建，
不会把上一道题的编辑框留在屏幕上。由此还得到一条**审计得了的规矩**：

> **声明了 `update` 的块，它的事件处理器只许闭包捕获 key，或 key 推导得出的值。**

（原话是「只许捕获 key 里的东西」，**核代码时改口**：那样说的话今天就已经不满足了 ——
`dom.ts:692` 那个粘贴处理器捕获的是 `view.dir`，而 `dir` 是 `problemDir(problemId, slug)`
算出来的。它跟着 key 走，所以实际无害；但规矩写死成「key 里的东西」，
审计第一次跑就会红在一处本来对的代码上，于是下一个人会去改审计而不是改代码。）

这么写，今天的编辑区满足：`dirty`、`save`、keydown 捕获 `view.problemId`，
粘贴捕获 `view.dir`（key 推导得出），正文走 `domToMarkdown(ta)` 从 DOM 现读
（`dom.ts:578`）。而下一个人往里塞一个捕获 `view.text` 的处理器时，审计会红。

**顺带删掉四样东西**，这是「换机制」和「加豁免」的区别所在：

- `dom.ts:922` `root.textContent = ""` —— 删。并加一条 grep 审计钉住它不许回来
  （这个项目有先例：`markdownDom.ts` 盯 innerHTML、`settingsView.test.ts` 盯接线）
- `dom.ts:919` 「picker 开着就 return」—— 删，picker 变成一个 `update` 为空的块
- `main.ts:101-107` 里 `if (document.querySelector("#scope-picker")) return` —— 删，同上
- `recapMenu` 里那个 `menuListeners.abort()`（`dom.ts:828-833`）—— **不但不删，
  它升级成了这条路的正式机制**：菜单那一块的 `update` 要靠它 abort 掉旧的一套、
  按新的 `recap` 整套重挂（见上）。它原来防的是「一天挂几百个监听」，
  现在还兼着「处理器不许留在上一版状态上」

**为什么不引 diff / 虚拟 DOM 库**：要的不是「任意树的最小编辑距离」，是
「这一块我自己管」。上面那个函数没有 vdom、没有 props 比对、没有生命周期，
而库要的是一整套心智。这个面板到今天一个 UI 依赖都没有，这一条不值得破例。

#### A-2b　剩下的瞬时状态收进一个 `ui` 对象

keyed 复用保的是**节点**。还有两样东西是「节点被重建了也得活」的，它们归 `ui`：

- `ladderScroll`：梯子那一行在 `settings` 里，`settings` 照旧整块重建
  （它内部的行太碎，不值得再开一层 reconcile）。现有的「重画前当场读、
  进文档后放回」（`dom.ts:911-912`、`dom.ts:977-978`）原样留着
- `ladderDraft`：拧了还没应用的那条规则，和节点无关

面板本地、模块级：`const ui = { ladderDraft, ladderScroll }`。收成一处之后
渲染的规矩写得出来：

> **重画只负责从 `PanelState + ui` 还原。
> 任何既不在 `ui`、又不在某个声明了 `update` 的块里的瞬时状态，都是 bug。**

`openPicker` 留着（它是「开着哪一维」这个本地导航状态，不是瞬时 DOM 状态），
`pickerNode` 删掉 —— 它存在的唯一理由是那条 `isConnected` 豁免。

#### A-1　`saveDraft` 不再回全量状态

做了 A-2 之后这条**不再是正确性问题**（光标已经由节点复用保住了），它是开销问题 ——
每打半秒字算一遍全量状态，而全量状态要读 414 条题库、数一遍各维候选值。照做：

- `router.ts:207` 的 `saveDraft` 分支返回 `{ ok: true }`，不要 `deps.state()`
- `main.ts:76` 的 `return paint()` 要跟着改：现在回应里没有 `tab` 就退回去拉一次
  —— 那更糟（又一次全量 + 重画）。给这类消息一个「不回状态、也不要去拉」的出口
- 「草稿已保存 / N 字」本来就是面板本地改的（`dom.ts:595-599`），不依赖后台回话

#### A-3　不推无意义的状态

`index.ts:90-96` 的 `tabs.onActivated / onUpdated` 现在一律 `notifyPanel`。
照 `refreshShownRecap`（`index.ts:120-129`）那个做法：比一下「该显示哪道题 +
哪个 tab」变了没有，没变就不推。

#### A-4　`editing` 成为显式状态

- kv 里存 `editing: { problemId } | null`，和草稿同生命周期（worker 被杀也活）
- `recapEditor` 由它决定，不再由「草稿存不存在」反推（`state.ts:131`）。
  **但那道 `shown` 的闸要留着**：今天是
  `shown ? await editorState(d, shown.problemId) : null`（`state.ts:132`），
  闸在**面板显示哪道题**上。改成只看 `editing` 的话 ——
  编辑 A → 打开 B 的题目页 → 面板显示 B，而编辑器是 A 的那一份。
  所以条件是 `editing && editing.problemId === shown?.problemId`，
  不是 `editing`。这和 A-2 那条「key 里带 problemId 是安全条件」是同一句话，
  只是一个在渲染侧、一个在状态侧，两边都要有
- `tabFor` 认 `editing`：**它只压过「自动切换」和「不在题目页时的 lastManual」，
  不压过手动点的那一下** —— 见下面那条
- `openEditor` 不再从 problemId 反查 slug —— 面板明明知道自己在哪道题上，
  让它把 slug 一起发过来（`Msg` 的 `openEditor` 加一个 `slug` 字段）
- `index.ts:158-172` 那两条静默 return 要出声：面板上一条 note。
  这个项目在静默失败上栽过四次（`main.ts:40` 自己数过），这是第五、六处
- `clearDraft`（`index.ts:400`）只清「内容和刚推上去那份一致」的草稿

**`editing` 不能是无条件最高优先级 —— 那会造出一个新的「点了没反应」。**
`setTab` 只写 `manualTab`（`router.ts:139`）然后重算 `tabFor`；如果 `editing`
非空就一律返回 `"problem"`，那编辑器开着的时候点「今天」「设置」会被压掉，
而 `editing` 只在 openEditor / discardDraft / 推成功三处清 —— **tab 卡死在本题**。
这正是这一片在修的那类病。

做法：**`setTab` 到一个非 `problem` 的 tab 时，把 `editing` 置 null（草稿一个字不动）。**
语义是「你切走了，就不算在编辑了；草稿还在，回来点编辑还是那一份」——
和风险 3 那条「有草稿但没在编辑是正常的」是同一句话。这样 `tabFor` 里
`editing` 可以安心排在最前面，因为它和 `manualTab` 在时间上不会同时非空地矛盾，
**不需要给两份状态比时间戳**。

### B. 三处即时同步（根因二 + 新要求）

#### 六个方向，逐个说清

| 方向 | 现状 | 改成 |
|---|---|---|
| Chrome → GitHub | 保存 → outbox → `flushNow`，秒级（已验 `kerno-data` 的 `9814826`） | **不动** |
| GitHub → Chrome | 只在 `getState` / 5 分钟心跳；一次四个往返 | 可见时 5 秒条件轮询 + 单请求读 |
| Chrome A → Chrome B | 同上 | 同上（同一条路，白得的） |
| GitHub → iOS | app 还不存在 | 只定契约，不实现（见下） |
| Chrome → iOS | 同上 | 同上 |
| iOS → 任何地方 | §2：iOS 是纯读的 | **不存在这个方向** |

**「GitHub → Chrome 秒级」覆盖到哪为止，要说清**：秒级的是**面板上那道题的题解**。
HEAD 变了之后还要刷的另外两样 ——

- **题库索引**（`meta.json`、评级、新加的题）：HEAD 真变时顺手刷一次整棵树。
  570ms，但**只在真变的时候付**，而真变是低频事件（你自己提交的那几次）。
  不这么做的话「在 GitHub 上改了评级」要等 5 分钟 alarm，而六方向表那句话就是假的
- **outbox / 队列**：不受远端影响，不在这条路上

#### B-1　`readOne`：一个请求拿齐 sha 和内容

- `GitClient` 加 `readOne(ref, path): Promise<{ sha, text } | null>`，走
  `GET /repos/{owner}/{repo}/contents/{path}?ref={ref}`。null = 文件不存在（404）
- **`ref` 传刚轮到的那个 commit sha，不传分支名。** 传 `main` 的话，读到的快照
  可能已经是下一个 commit 了 —— 于是 `recapSha` 记的是 Y 的 blob，而我们以为自己
  停在 X，下一轮比对凭空差一次。contents 接口的 `ref` 收 commit sha，这是零成本的
- `refreshRecap`（`content.ts:53`）改走它：拿回来的 sha 和缓存里的 `recapSha` 一样
  就什么都不做
- 四个往返 → 一个，~1.3s → ~220ms
- **`api()` 不能直接用**：`gitClient.ts:74` 是 `if (res.ok)`，而 **304 的 `res.ok` 是 false**，
  现在这条路会把「没变」当成异常抛出去。条件请求要单开一个出口，返回
  `{ status: 304 }` 而不是抛
- **已知边界**：contents 接口对 >1MB 的文件不返回内容（只给元数据）。
  要在代码里写明并退回老路（整棵树 + blob），不能让一份超大题解变成「读不出来」
- `treeEntries` 那条路留着 —— 题库索引要的就是整棵树，那条路上它是对的

#### B-2　条件轮询：免费的心跳

**机制**：存住 `/git/ref/heads/{branch}` 的 ETag，每次带 `If-None-Match` 去问。
304 就什么都不做（零配额、零写盘、零推送）；200 且 sha 变了才往下走。

**轮询器放在哪 —— 这是这一片唯一需要想清楚的位置问题**：

| 放哪 | 行不行 |
|---|---|
| service worker 的 alarm | **不行**。Chrome 把 `periodInMinutes` 夹到 ≥ 0.5（30 秒），而且 worker 本来就休眠 |
| offscreen document 常驻 | 不必要。面板关着的时候没人在看 Chrome 这一处 |
| **面板文档里的 `setInterval`** | **就是它**。侧栏关掉时这个文档整个被销毁，表自己就停了 —— 不用写停表的代码 |

**但面板不能发网络请求（D7）。** 所以面板只负责**计时**：每 5 秒发一条
`pollRemote` 消息，后台去发那个条件请求。D7 保住，而「什么时候该问」这件事
归那个真的有人在看的文档管。

- 面板 `document.hidden` 时停表（切到别的窗口、侧栏被折叠）——
  **这一条是否真的生效取决于 §五之二那次实测**，先按它写，量完再决定要不要换成
  后台一侧的 `windows.onFocusChanged`
- 面板 `visibilitychange` 回到可见时**立刻问一次**，不等下一个 5 秒
- 后台收到 `pollRemote`：304 → 回 `{ changed: false }`，**不回状态**（否则踩 A-1 的坑）；
  200 且 sha 变了 → `readOne` 当前这道题（ref 用这个 sha）+ 刷一次整棵树给题库索引 →
  内容真变了才 `notifyPanel`
- 5 分钟的 alarm 留着当兜底，不改。面板关着时没人看 Chrome 这一处，而
  Chrome → GitHub 那个方向在保存时就推了

**两个要写进文档的副作用**：

1. **worker 会被这条表一直续命。** 每 5 秒收一条消息就重置它的空闲计时，
   于是侧栏开着的时候 worker 基本不休眠。这顺带修掉了根因一里「卡 = 冷启」那半，
   是白得的；代价是 worker 重启那条路在真机上几乎走不到了 ——
   **它只能靠测试盖**（见验收 #11）
2. **一个窗口一个面板文档，各自计时。** 开三个窗口就是 3×12 次/分钟。
   配额上无所谓（304 免费），但要知道这件事，不要哪天看着请求数吃惊

**端到端**：轮询间隔 5s + 条件请求 ~300ms + `readOne` ~220ms ≈ **5.5 秒**，典型 ~2.8 秒
—— **外加 §五那个还没量的传播延迟**。这句话在量到它之前是估。
配额：12 次/分钟、720 次/小时，**没变的时候一次都不扣**（实测）。
GitHub 的 secondary rate limit 关心的是请求速率，12/分钟离它很远。

**5 秒是我拍的数**，理由是「人在两个窗口之间切一次大约就是这个量级」。
量完 §五再定终值：传播本身要 3 秒的话，压到 2 秒只是耗电。这是一个常量。

#### B-3　编辑中远端变了，说一句

轮询会把一件以前几乎撞不上的事变成常事：**你正在编辑，而那份 `review.md`
在 GitHub 上被改了。**

- 编辑区**不动** —— A-2 的节点复用保证了这件事，这是对的：没有什么比把人正在打的字
  换掉更糟
- `baseText` 也**不动** —— 它的定义就是「我是基于哪一版开始改的」，改了它这个检查就废了
- 但**要出声**：面板上一条 note，「远端这份已经变了 —— 你改的是打开编辑器时那一版，
  保存会覆盖它」。按 `commitPlan.ts:86` 12-01 那次改口（照样写、报出来），
  这条 note 是那个决定的前半句：**事前让人知道，而不是事后告诉他覆盖了**
- 判法：`readOne` 回来的 sha ≠ 开编辑器时那份的 `recapSha`，且 `editing` 非空

不做这一条的后果不是数据丢（git 历史里还在），是「每次在两边都改过之后保存，
都会莫名看到『已用你这一版覆盖』」。

#### B-4　tick 里那段题解刷新提前或删掉

`index.ts:512-517` 现在排在采集（LeetCode GraphQL）、题库整棵树、公司回填 40 道
后面才轮到。快路已经有了，这一段留着只是让「多久看得见」由最慢那条决定。

#### B-5　iOS 的契约（只写文档，不实现）

app 还不存在。但要现在定下来，否则它会长出自己一套：

- 前台时同一套条件轮询（ETag 存本地），下拉刷新强制一次 200
- 打开 app 立刻问一次 —— 和面板 `visibilitychange` 同一条规矩
- **不做后台推送。** 要让一个退到后台的 app「立马」知道仓库变了，需要
  GitHub Actions → APNs，也就是需要一个服务器 —— 而整套架构的立论是
  「仓库是唯一真相、没有后端」。这是一个有意识的取舍，不是没想到
- 所以 iOS 这一处的「立马」= **打开就是新的**，不是「在口袋里就是新的」

---

## 不做什么

| 不做 | 为什么 |
|---|---|
| webhook / 推送 | GitHub 没有能打到一台本机浏览器的 webhook。这是机制上的墙，不是没去做 |
| 打字自动提交 | 「立马同步」不等于「每个字一个 commit」。保存仍然是显式的（⌘Enter / ✓），否则污染的是你自己的提交历史 |
| 引 diff / 虚拟 DOM 库 | 要的不是「任意树的最小编辑距离」，是「这一块我自己管」—— 三十行的 keyed 对位就是它，而库要一整套 vdom 心智。（原话是「要保的瞬时状态只有三样」。**12-01 改口**：那个理由不成立 —— 已经有四条豁免了，第五条正要加；见 A-2） |
| 动面板状态那 9.8ms | 量出来它不是瓶颈，改它是在优化一个不存在的东西 |
| 自动合并题解冲突 | `commitPlan.ts:86` 12-01 已改口：照样写、报出来。被覆盖的那一版在 git 历史里还在。B-3 只负责事前说一句 |
| 把 alarm 从 5 分钟改短 | 面板关着时没人看。短 alarm 只是耗电 |
| 给 `settings` 内部再开一层 reconcile | 它那些行太碎，而要保的只有 `scrollLeft` 和一条草稿，两样都在 `ui` 里（A-2b） |
| 给 `editing` 和 `manualTab` 比时间戳 | `setTab` 切走时清 `editing` 就不会同时非空地矛盾（A-4）。两份状态比时间是 `state.ts:129` 那条注释真正怕的东西 |

---

## 数据契约

```ts
// router.ts 的 Msg
| { v: 1; type: "pollRemote" }                       // 面板计时，后台发请求
| { v: 1; type: "openEditor"; problemId: number; slug: string }   // slug 从面板来

// 新的返回形状：这两条**不回全量状态**
//   pollRemote → { changed: boolean }
//   saveDraft  → { ok: true }

// kv 新增
editing: { problemId: number } | null    // 「我点了编辑」这个意图，落盘
refEtag: string | null                   // /git/ref/heads/{branch} 的 ETag

// GitClient 新增
readOne(ref: string, path: string): Promise<{ sha: string; text: string } | null>
// etag 是 `string | null` 而不是 `string`：真机上 GitHub 这个接口一定给，
// 但类型上不该假设 —— 给不出来时的正确行为是「下次不带 If-None-Match」
// （退化成一次正常请求，扣 1 配额），不是崩
headIfChanged(etag: string | null): Promise<{ sha: string; etag: string | null } | "unchanged">

// 面板渲染（dom.ts，不出面板）
interface Block { key: string; build: () => HTMLElement; update?: (n: HTMLElement) => void }
```

`headIfChanged` 的 `"unchanged"` 是一个**正常返回值，不是异常** —— 它是这条路上
最常见的那个结果（轮询绝大多数时候什么都没变）。把它做成 throw 会让最热的那条
路径走异常，而且和 `gitClient.ts:74` 那个 `res.ok` 判断的毛病是同一个。

`readOne` 的第一个参数是 `ref` 而不是把 path 放前面：这个顺序和 `readPaths(commitSha, paths)`
对齐，而且让「忘了传快照」变成编译错误而不是一个安静的 `main`。

---

## 顺序与理由

1. **A-2 + A-2a + A-2b（keyed 复用）** —— **地基，排第一。** 它一条就修掉「光标回开头」
   和「菜单被关掉」，而且把四条豁免收成一条规矩。先做它，后面每一条都变简单：
   A-1 从「正确性」降级成「省开销」，B-2 的推送不再是个会抖的东西
2. **A-4（`editing` + slug 从面板来 + 静默 return 出声）** —— 修「从 GitHub 切回来
   点编辑」那整个流程。连同 `setTab` 清 `editing` 那条一起做，不要分开
3. **A-1、A-3（不回全量、不推废状态）** —— 省开销。**仍然必须排在 B 之前**：
   轮询会把每一次无意义的全量状态乘上 12 次/分钟
4. **§五 + §五之二那次实测（传播延迟 + 侧栏报不报 hidden）** —— 两件事，半小时，
   一起量。前者定 B-2 的常量，也决定端到端那句话怎么写；后者决定「不看的时候不耗电」
   是结论还是空话。排在 B-2 之前，不是之后
5. **B-1（`readOne`）** —— 把那一下从 1.3s 压到 220ms
6. **B-2（条件轮询）** —— 要的那个「立马」。连同「HEAD 变了刷一次树」一起
7. **B-3（编辑中远端变了说一句）** —— 它只在 B-2 之后才有机会发生
8. **B-4（tick 里那段）** —— 顺手
9. **B-5（iOS 契约）** —— 只改文档

---

## 怎么验

### 自动（Vitest）

**A-2（keyed 复用）**
1. 连着跑两次 `renderPanel`，同一个 `PanelState` → **顶层节点一个都没被换**
   （按 `dataset.key` 收集，比对节点同一性）
1a. **`.pbody` 那个容器本身也没被换**（同一个节点）—— 这是 A-2a 那条。
    不单独钉它的话，`pbody` 每轮重建会让下面所有 `update` 白写，
    而症状和今天一模一样（光标回开头），查起来会以为是 reconcile 没生效
2. 打字 → 推进 500ms → 发了 `saveDraft`，**且 `.recap-input` 还是同一个节点**
   （节点同一性 + `document.activeElement` 没变）
3. `saveDraft` 的回应回来之后，编辑区节点仍然是同一个
4. 菜单点开 → 跑一次 `renderPanel` → **还开着**
4a. **`source` 变了（同一道题）→ 点「复制」复制的是新那一版**，不是旧的
4b. **建出来是禁用的那一项，`update` 之后能点了 → 点下去真的发消息**
    （不是「画了但没接线」）。4a / 4b 是「整套重挂」那条的回归测试 ——
    逐项抄字段的写法会在这两条上红
5. 编辑态下 footer 能更新（字数、同步文案），而编辑区节点不变
6. **换一道题** → `editor:<id>` 的 key 变 → 编辑区节点**被换掉**（复用不许跨题）
7. picker 开着 → 跑 `renderPanel` → 勾选照旧（现有行为不许退），
   且**不再依赖** `dom.ts:919` 那条 return（那行已经删了）
8. 梯子的 `scrollLeft`、拧了没应用的草稿在重画后照旧还原（`ui` 那条路）
9. 一条 grep 审计：`dom.ts` 里不许再出现 `root.textContent = ""` 这种全树清空
10. 一条审计：声明了 `update` 的块，其事件处理器只许捕获 key 或 key 推导得出的值
    （先钉住编辑区那几个：`dirty` / `save` / keydown 只用 `problemId`，
    粘贴只用 `problemId` 和 `dir`。**`dir` 要在白名单里**，它是
    `problemDir(problemId, slug)` 算出来的 —— 见 A-2 那条改口）

**A-4**
11. `editing` 非空时 `tabFor` 返回 `"problem"`，哪怕自动切换算出来不是
11a. **`editing` 是 A 而面板显示的是 B → `recapEditor` 是 null**（出 B 的阅读态卡，
     不是 A 的编辑器）。这是 A-4 那道 `shown` 闸的回归测试 ——
     只看 `editing` 的那个写法会在这条上红
12. **`setTab("settings")` 之后 `editing` 是 null，而 tab 真的是 settings**
    —— 这条就是那个「新造的点了没反应」的回归测试
13. 同上之后草稿**一个字没动**；再 `openEditor` 还是那一份
14. `openEditor` 带 slug → 题库索引里没这道题也能开
15. `openEditor` 真开不了（slug 也没有）→ 面板上出一条 note，**不是静默 return**
16. worker 重启（kv 还在）→ `editing` 和草稿都还在，编辑器照旧开着
    （B-2 会让这条路在真机上几乎走不到，所以这个用例是它唯一的保障）
17. flush 推掉一条 recap → 只清「内容和推上去那份一致」的草稿；
    推完之后新建的草稿**一个字不动**（47eb013 那半的另一半）

**B-1**
18. `readOne` 文件不存在（404）→ null，不抛
19. `readOne` 的 sha 和 `treeEntries` 给同一个文件的 sha **一致**（两条路要对得上）
20. `readOne` 收到的 `ref` 是**刚轮到的那个 commit sha**，不是 `"main"`（用假 client 看参数）
21. 内容为空（>1MB，接口不给 content）→ 退回老路，不是「读不出来」
22. `refreshRecap` 只发**一个**请求（用假 client 数调用次数）
23. sha 没变 → **不落盘、`readAt` 不动、不推送，而且只发了一个请求**。
    （原话是「一个字节都不读」。**改口**：`readOne` 之后那句不成立了 ——
    contents 接口一次给齐 sha 和内容，省掉的是**请求数**（四个 → 一个）
    不是字节数。真正「一个字节都不读」的那一层在 B-2：304 的时候
    `refreshRecap` 根本不会被调到。）

**B-2 / B-3**
24. `headIfChanged` 拿到 304 → 返回 `"unchanged"`，**不抛**、不写盘、不推送
25. 304 时 `pollRemote` 回 `{ changed: false }`，`notifyPanel` 零次
26. 200 且 sha 变了 → 读当前这道题 + 刷题库索引；内容真变了才推一声，内容没变不推
27. 面板 `document.hidden` → 不再发 `pollRemote`；回到可见 → **立刻**发一次，不等 5 秒
28. ETag 存住：第二次轮询带上了它
29. `editing` 非空而远端 sha 变了 → 出那条 note，**而编辑区节点和 `baseText` 都没动**

### 真浏览器 + 真仓库（手工，结果写进 `kerno-ext/docs/acceptance.md`）

**编号的事**：下面这些号是**本片内部的序号**。`acceptance.md` 里已经用到 #45，
往那个文件里记的时候**接着 #46 编**，不要照抄下面的号 —— 那个文件里 #30 是
「草稿在三种死法下都活着」、#38–#45 是所见即所得那一片，照抄就撞上了。
（这个文件已经有过一次重号：「写题解」和「应用之前仓库一个字没变」都挂在 #33。）

30a. **§五那个数**：`git push` 之后立刻起一个 1 秒一次的条件请求循环，
     **记下第一次返 200 的时刻**。这是 B-2 常量的依据，先量它
30b. **§五之二那件事**：侧栏开着 → 切到另一个 Chrome 窗口 →
     在侧栏的 console 里看 `document.hidden` 和 `visibilitychange` 有没有来；
     折叠侧栏再看一次。**报不报，决定 B-2 的停表写法**（面板自己停，
     还是退到后台的 `windows.onFocusChanged`）
31. **GitHub → Chrome**：在 GitHub 网页上改一句 → 不动侧栏 → **记下实际等了多久**
    （期望 < 6 秒 + 上面那个数）
32. 同上，但当前标签页是 GitHub 而不是 LeetCode（这是今天坏掉的那个流程）
33. 同上，但人在另一个 Chrome 窗口 → 切回来 → **立刻**是新的（`visibilitychange` 那条）
34. 在 GitHub 上改**评级 / meta**（不是题解）→ 列表里跟着变（「HEAD 变了刷一次树」那条）
35. **Chrome → GitHub**：面板里改一句保存 → 看 commit，记时间
36. **Chrome A → Chrome B**：两台机器（或两个 profile）各开一个侧栏，一边改一边看
37. 连打 30 秒字，**光标一次都没跳**，⌘Z 撤得回去，中文输入法组合中途没被打断
38. 在 GitHub 上改完 → 切回侧栏 → 点 ··· → **一次点中「编辑」**，框出来了
39. 编辑器开着 → 点「设置」→ **切得过去**（#12 的真机版）
40. 关掉侧栏 → 确认请求停了（DevTools 的 Network，或者看配额不再动）
41. 开着侧栏放 10 分钟 → `x-ratelimit-remaining` 掉了多少（期望：只掉真变过的次数）
42. 开两个窗口各一个侧栏 → 确认是两份表在跑（和上面那条对得上：请求数翻倍、配额仍不动）
43. `npm run compare` 两套外观都退出码 0

---

## 风险与未决

1. **keyed 复用的风险从「有一块 DOM 不由状态产出」变成了「`update` 写漏一样东西」。**
   这是一次换病，不是消病 —— 但新那个病**查得出来**：漏了的那样东西是
   「状态变了而屏幕没变」，而且范围被 key 框死在声明过 `update` 的那三块里。
   旧那个病（瞬时状态只在 DOM 里）是在**全局**随机发作的。
   处置：每块的 `update` 里逐项列清它负责哪几样，列不清的就不要声明 `update`。
2. **传播延迟还没量**（§五）。它可能让「5 秒」这个常量毫无意义 ——
   如果 GitHub 这一侧本来就要 3–5 秒，那端到端是 8–10 秒，而验收 #31 的期望值要改写。
   先量，再定，别先承诺。
3. **`editing` 和草稿是两份状态**，`state.ts:129` 那条注释的顾虑在这里是真的。
   处置：只有 `openEditor` / `discardDraft` / `setTab` 切走 / 推成功四处能改 `editing`，
   并且 `editing` 非空而草稿不存在时**以草稿为准**（当作没在编辑），
   反过来不成立（有草稿但没在编辑是正常的：你上次写了一半关掉了）。
4. **worker 不再休眠**（B-2 副作用 1）。好处是冷启没了；坏处是
   「worker 被杀之后还对不对」这条路从此只有测试在管（#16）。
   如果以后真机上出现「只有重启浏览器才复现」的毛病，先怀疑这件事。
5. **「立马」做不到字面意思，而验收要说清这件事**，否则「3 秒后才变」会被当成 bug。
   能承诺的是：你眼睛在看的那一处，秒级；不看的那一处，打开就是新的。
6. **iOS 后台推送这条路被关掉了**，代价是「手机在口袋里不会自己更新」。
   如果以后这件事变得重要，它的解法是一个服务器（Actions → APNs），
   那会动整套架构的立论 —— 到那时要重新论证，不要悄悄加一个后端。
7. **`wysiwyg-recap-design.md` §六要改口**（「三条路都会刷，延迟是秒级」漏了
   当前标签页不在 LeetCode 上这一种），`chrome-tail-design.md` §一的「不加轮询」
   也要改口（量完发现轮询是免费的）。两处都按项目规矩在原文里记改口，不要删掉原话。
