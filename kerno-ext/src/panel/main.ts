import { acceptImportResult, acceptSearchResults, openFeedback, renderPanel, tickCountdowns, type SearchResultsView, type Send } from "./dom.js";
import { attrEditorError } from "./attrEditor.js";
import { attrPopRefused } from "./attrPop.js";
import { viewFor, type PanelState } from "./view.js";
import { t } from "../i18n/index.js";
import { FEEDBACK_REQUEST, OPEN_FEEDBACK, PANEL_PORT, STATE_CHANGED } from "../domain/messages.js";
import { makeAuthPoller, makeRepoLister, startRemotePolling } from "./poll.js";

const root = document.querySelector("#root") as HTMLElement;

/**
 * 和后台断了的时候说出来。
 *
 * 扩展重载之后，**已经开着的侧栏仍然跑着旧代码**，而它到后台的通道已经断了 ——
 * 于是点什么都发不出去。原先这件事是**静默**的（`sendMessage` 的 promise 悄悄
 * 拒绝），表现为「整个面板点不动」，而用户没有任何线索。
 * MV3 的 worker 本来就会休眠重启，这条路径不是开发期才有的。
 */
function disconnected(err: unknown): void {
  root.textContent = "";
  const p = document.createElement("p");
  p.className = "note bad";
  p.textContent = t("main.disconnected");
  const why = document.createElement("p");
  why.className = "empty";
  why.textContent = String(err);
  root.append(p, why);
}

/**
 * 最后一份成功拿到的状态。
 *
 * 后台抛错时**不该把整个面板换成一屏错误** —— 那一屏之后什么都点不动，而真机上
 * 看见的只是「编辑点不开」「外观没反应」「tab 切不动」，根本不知道是同一件事。
 * 留着上一份状态，出错时照常画那一屏，只在底下多一条红的说明。
 */
let lastState: PanelState | null = null;

/**
 * 后台回了 `{ error }`，或者 getState 抛了。
 *
 * 这条路原先是**隐身**的：`index.ts` 的监听器把异常转成 `{ error: String(err) }`
 * 回给面板，而面板看它没有 `tab` 字段就当成「这条消息不回状态」，退回去再拉一次
 * —— 错误字符串直接被扔掉。这个项目在静默失败上栽过三次，这是第四处。
 */
function failed(err: unknown): void {
  console.error("[kerno] 后台出错：", err);
  if (!lastState) {
    disconnected(err);
    return;
  }
  const view = viewFor(lastState);
  renderPanel(
    root,
    { ...view, notes: [...view.notes, { text: t("main.bgError", { err: String(err) }), bad: true, actions: [] }] },
    send,
  );
}

/**
 * 这几条消息的回应**既不是状态，也不该触发一次 getState**。
 *
 * 不列在这里的话，`send` 看回应里没有 `tab` 就退回去拉一次 —— 那比回全量
 * 更糟（又一次全量 + 一次重画）。而轮询会把这件事乘上 12 次/分钟。
 */
const QUIET = new Set(["saveDraft", "saveNewDraft", "pollRemote", "openedFromQueue", "pollAuth", "openUrl"]);

/**
 * 笔记页这几条被后台拒了（标题空、不是网页、撞号那张已经处理过…）：原因要说出来，
 * 不能退回去重拉一次状态就当没事 —— 那就是「点了没反应」。
 */
// saveNewDraft 只在图超上限时被拒（字照存了）：也要说，不然人以为图存进去了
// setSource / setAttrSlot：笔记页属性面板的来源行、图钉（spec 2026-12-03-kerno-generic-ui §3.3）
const SAY_REFUSAL = new Set(["createCard", "setTitle", "resolveIdTaken", "saveNewDraft", "setSource", "setAttrSlot"]);

function refused(reason: string): void {
  if (!lastState) return void paint();
  const view = viewFor(lastState);
  renderPanel(root, { ...view, notes: [...view.notes, { text: reason, bad: true, actions: [] }] }, send);
}

/**
 * 授权中按 interval 问一次（spec §3.2）。每跳一下顺带把卡上「还剩 N 分钟」原地改掉 ——
 * 不整屏重画，人可能正选着那串码。真有结果（成功 / 出错 / 放慢）后台会推一声。
 */
const authPoller = makeAuthPoller(
  {
    setInterval: (fn, ms) => setInterval(fn, ms) as unknown as number,
    clearInterval: (id) => clearInterval(id),
  },
  () => {
    send({ v: 1, type: "pollAuth" });
    tickCountdowns(root, Math.floor(Date.now() / 1000));
  },
);
const repoLister = makeRepoLister(() => send({ v: 1, type: "listRepos" }));

/** 拿到一份新状态：画出来，再让两张表对一下「现在该不该跑」 */
function show(state: PanelState): void {
  lastState = state;
  const view = viewFor(state);
  document.documentElement.lang = state.lang === "en" ? "en" : "zh-CN";
  renderPanel(root, view, send);
  authPoller.sync(state.connection);
  repoLister.sync(state.connection);
}

/**
 * 等新仓库期间连着后台的那条长连接（PANEL_PORT）。侧栏一关它就断，后台据此停轮询。
 * 只在开始等的时候连：别的时候面板和后台之间只有一来一回的消息，不多挂一条连接。
 * 断了（worker 被杀 / 扩展重载）就扔掉，下次开始等再连。
 */
let panelPort: chrome.runtime.Port | null = null;
function ensurePanelPort(): void {
  if (panelPort) return;
  try {
    panelPort = chrome.runtime.connect({ name: PANEL_PORT });
    panelPort.onDisconnect.addListener(() => {
      panelPort = null;
    });
  } catch (err) {
    console.log("[kerno] 连不上后台的长连接:", String(err));
    panelPort = null;
  }
}

const send: Send = (msg) => {
  if (msg.type === "watchNewRepo" && msg.on === true) ensurePanelPort();
  // 面板不发网络请求，只发消息（数据流 D7）。状态由后台说了算。
  //
  // **响应就是新状态，直接用它重画** —— 原先这里扔掉响应又发一次 getState，
  // 于是点一下算两遍全量状态（每遍要读 414 条题库、数一遍各维候选值的计数…）。
  // 真机上的表现是「切 tab 有点卡」。
  // 少数几条消息回的不是状态（previewPolicy、被拒时的 { ok: false, reason }…），
  // 那时候退回去拉一次。
  const reply: Promise<unknown> = chrome.runtime.sendMessage(msg);
  void reply
    .then((res: unknown) => {
      if (res && typeof res === "object" && "error" in res) {
        failed((res as { error: unknown }).error);
        return;
      }
      if (res && typeof res === "object" && "tab" in res) {
        show(res as PanelState);
        return;
      }
      // createCard 回 { state, cardId, created }（router）：状态在 state 里
      const inner = res && typeof res === "object" ? (res as { state?: unknown }).state : undefined;
      if (inner && typeof inner === "object" && "tab" in inner) {
        show(inner as PanelState);
        return;
      }
      // 属性改动在笔记页的属性面板里被拒（值里有 /、难度不能清…）：那里没有编辑属性页的页底，同上说出来
      const onNotePage = msg.type === "attrChange" && lastState?.tab === "problem";
      if ((SAY_REFUSAL.has(String(msg.type)) || onNotePage) && res && typeof res === "object" && (res as { ok?: unknown }).ok === false) {
        if (onNotePage) attrPopRefused(msg.change);
        refused(String((res as { reason?: unknown }).reason ?? t("main.noChange")));
        return;
      }
      // 搜索框的结果不是状态：交给面板本地那一份，只重画搜索那一块
      if (res && typeof res === "object" && (res as { kind?: unknown }).kind === "searchResults") {
        acceptSearchResults(res as SearchResultsView);
        return;
      }
      if (res && typeof res === "object" && (res as { kind?: unknown }).kind === "importResult") {
        acceptImportResult(res as { imported: number; skipped: number; queued?: number; notes?: number });
        return;
      }
      // 编辑属性被拒（重名、值里有 / …）：原因显示在编辑页底
      if (msg.type === "attrChange" && res && typeof res === "object" && (res as { ok?: unknown }).ok === false) {
        attrEditorError(String((res as { reason?: unknown }).reason ?? t("main.noChange")));
      }
      if (QUIET.has(String(msg.type))) return;
      return paint();
    })
    .catch(disconnected);
  // 回应交给要看它的调用方（建卡：被拒时编辑器把等着的草稿照落）。没送到也算被拒
  return reply.catch(() => ({ ok: false }));
};

/**
 * 拉一次状态重画。`refresh` 只在面板**刚打开**时为 true —— 那一下后台会顺手
 * 刷一轮（采集、题解）。别的拉取（收到「变了」、消息回的不是状态）只取状态：
 * 后台每轮刷完都会推一声「变了」，那时再要求刷一轮就是自激环（见 router）。
 */
async function paint(refresh = false): Promise<void> {
  try {
    const res: unknown = await chrome.runtime.sendMessage({ v: 1, type: "getState", refresh });
    if (res && typeof res === "object" && "error" in res) {
      failed((res as { error: unknown }).error);
      return;
    }
    show(res as PanelState);
  } catch (err) {
    // 这里才是真的「通道断了」：连回应都没拿到（扩展重载、worker 还没起来）
    disconnected(err);
  }
}

void paint(true);

/**
 * 远端变了没有，每 POLL_MS 问一次 —— 面板只计时，请求由后台发（D7）。
 *
 * **5 秒是估的，不是量的**（spec 写明了「5 秒是我拍的数」）。真值由
 * acceptance #30a（GitHub 传播延迟）定：传播本身要 3 秒的话，把周期压到
 * 2 秒只是耗电。停表靠 document.hidden，侧栏到底报不报它也待 #30b 实测 ——
 * 不报的话停表那一半要搬到后台，到时候按实测结论改，不要两条都实现。
 */
const POLL_MS = 5000;

startRemotePolling(
  {
    hidden: () => document.hidden,
    on: (type, fn) => document.addEventListener(type, fn),
    setInterval: (fn, ms) => setInterval(fn, ms) as unknown as number,
    clearInterval: (id) => clearInterval(id),
  },
  () => send({ v: 1, type: "pollRemote" }),
  POLL_MS,
);

// 侧栏看不见了（窗口最小化、切到别的窗口…）→ 停掉等新仓库：没人在看，不白列。
// 回来时状态里没有 watching 了，面板退到「选一个仓库」，新仓库在列表里点一下就行。
document.addEventListener("visibilitychange", () => {
  const c = lastState?.connection;
  if (document.hidden && c?.kind === "needsRepo" && c.watching) send({ v: 1, type: "watchNewRepo", on: false });
});

// 后台干完一轮活会推一声「状态变了」（notify.ts），面板自己来拉。
// 这取代了原先那句「4 秒后再取一次」的将就 —— 定时器猜的是「网络活大概多久」，
// 猜短了白取一次，猜长了还是看不见；而回填要跑十几轮，定时器根本盖不住。
chrome.runtime.onMessage.addListener((msg: unknown) => {
  const type = (msg as { type?: string } | null)?.type;
  // 工具栏图标右键「反馈…」，侧栏已经开着时走这条
  if (type === OPEN_FEEDBACK) {
    void chrome.storage.session.remove(FEEDBACK_REQUEST);
    openFeedback();
    return;
  }
  if (type !== STATE_CHANGED) return;
  void paint();
});

// 侧栏是被「反馈…」那一下打开的：监听挂上之前消息已经发过了，读后台留的记号。
// 只认一分钟内的 —— 更早的是上次没用掉的，不该每次打开侧栏都弹反馈。
void chrome.storage.session.get(FEEDBACK_REQUEST).then((got) => {
  const at = got[FEEDBACK_REQUEST];
  if (typeof at !== "number") return;
  void chrome.storage.session.remove(FEEDBACK_REQUEST);
  if (Date.now() - at < 60_000) openFeedback();
});
