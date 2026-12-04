import { getKv, setKv, type KernoDb } from "../store/db.js";
import { setBackfillTarget } from "../platforms/leetcode/history.js";
import { setLcEnabled } from "../platforms/leetcode/switch.js";
import { lcHost } from "./sourceHost.js";
import { ANY_SCOPE, DEFAULT_REVIEW_PLATFORMS, type Scope, type ScopeTarget } from "../practice/candidates.js";
import { clearAttrScope, currentScope, REVIEW_PLATFORMS_KEY, reviewPlatformsOf, samePlatforms, sameScope } from "./scope.js";
import { serial } from "./attrDraft.js";
import { ATTR_SLOTS } from "../practice/queueView.js";
import type { AttrChange, AttrResult } from "./attrDraft.js";
import { changeRepo, chooseRepo } from "./repos.js";
import type { PolicyParamsInput } from "../practice/policyChange.js";
import type { DailyPlan, PracticeMode } from "../practice/planToday.js";
import { OPENED_FROM_KEY, type OpenedFrom } from "./intake.js";
import type { PanelAction, Tab } from "../panel/view.js";
import { setLang, t } from "../i18n/index.js";
import { currentLang } from "./lang.js";
import { base64Total, NEW_DRAFT_IMAGES_MAX } from "./draft.js";

/**
 * 面板和 content script 发过来的消息。
 *
 * 这一层从 `index.ts` 搬出来，是为了能测：那个文件是 service worker 入口，
 * 模块级就调 `chrome.runtime.onInstalled`，import 它直接崩 —— 于是
 * 「改了上限要重建当天计划」「清空筛选之后候选集回到全库」这类路由行为
 * 一条单测都没有（2B-2 和 2B-3 #18 欠的是同一笔账）。
 */
/** cardId 就是文件夹名：非空、不含路径分隔、不以点开头（面板来的东西不全信） */
const isStr = (x: unknown): x is string => typeof x === "string" && x.length <= 200;
const isStrs = (x: unknown): x is string[] => Array.isArray(x) && x.length <= 2000 && x.every(isStr);

/** 面板发来的属性改动：逐字段校验形状，不对就整条丢掉 */
function attrChangeOf(c: unknown): AttrChange | null {
  if (!c || typeof c !== "object") return null;
  const o = c as Record<string, unknown>;
  switch (o.op) {
    case "edit":
      return isCardId(o.cardId) && isStr(o.group) && isStrs(o.add) && isStrs(o.remove)
        ? { op: "edit", cardId: o.cardId, group: o.group, add: o.add, remove: o.remove } : null;
    case "removeValue":
      return isStr(o.group) && isStr(o.value) ? { op: "removeValue", group: o.group, value: o.value } : null;
    case "rename":
      return isStr(o.from) && isStr(o.to) ? { op: "rename", from: o.from, to: o.to } : null;
    case "new":
      return isStr(o.name) ? { op: "new", name: o.name } : null;
    case "platformName":
      // 平台键同 setReviewPlatforms；显示名一行、不超过 40 字
      return typeof o.platform === "string" && /^[a-z0-9-]{1,32}$/.test(o.platform) && typeof o.name === "string" && o.name.length <= 40 && !/[\n\r]/.test(o.name)
        ? { op: "platformName", platform: o.platform, name: o.name } : null;
    case "layout": {
      if (o.scopeRows !== undefined && !isStrs(o.scopeRows)) return null;
      if (o.scopeHidden !== undefined && !isStrs(o.scopeHidden)) return null;
      const rows = o.cardRows;
      if (rows !== undefined && (!rows || typeof rows !== "object" || !Object.values(rows).every(isStrs))) return null;
      return {
        op: "layout",
        ...(o.scopeRows ? { scopeRows: o.scopeRows as string[] } : {}),
        ...(o.scopeHidden ? { scopeHidden: o.scopeHidden as string[] } : {}),
        ...(rows ? { cardRows: rows as Record<string, string[]> } : {}),
      };
    }
    default:
      return null;
  }
}

/** setScope 改哪一组：属性名非空、≤ 50 字、不以 @ 开头（只读占位）、不含 /；不认识的整条丢掉 */
function scopeTargetOf(x: unknown): ScopeTarget | null {
  if (!x || typeof x !== "object") return null;
  const o = x as Record<string, unknown>;
  if (o.kind === "tags" || o.kind === "lists") return { kind: o.kind };
  if (o.kind === "attr" && typeof o.attr === "string" && o.attr.trim().length > 0 && o.attr.length <= 50 && !o.attr.startsWith("@") && !o.attr.includes("/")) {
    return { kind: "attr", attr: o.attr };
  }
  return null;
}

function isCardId(x: unknown): x is string {
  return typeof x === "string" && x.length > 0 && x.length <= 200 && !/[/\\]/.test(x) && !x.startsWith(".");
}

export type Msg =
  /** refresh = 面板刚打开（要顺手刷一轮）。收到「变了」之后的那次拉取不带它 */
  | { v: 1; type: "getState"; refresh?: boolean }
  | { v: 1; type: "setTab"; tab: Tab }
  /** 轮次进度下那条「按现在的范围开新一轮」 */
  | { v: 1; type: "restartRound" }
  /** 「今天」搜索框。回 searchResults，不回状态（打字不该重算全量状态） */
  | { v: 1; type: "searchProblems"; q: string }
  /**
   * 搜索结果加到今天：带 cardId（spec 2026-12-03-kerno-generic-ui §4）。
   * 旧形状 `{ problemId, slug }`（老面板）照收，后台按 LeetCode 那一条规则换算成 cardId
   */
  | { v: 1; type: "addToToday"; cardId: string }
  | { v: 1; type: "addToToday"; problemId: number; slug?: string }
  /** 拖拽之后没做完那些的新顺序 */
  | { v: 1; type: "reorderToday"; cardIds: string[] }
  /** 从今天移出一道没做的题 */
  | { v: 1; type: "removeFromToday"; cardId: string }
  | { v: 1; type: "setDailyCap"; value: number }
  | { v: 1; type: "setPracticeMode"; value: PracticeMode }
  | { v: 1; type: "setNewGoal"; value: number }
  | { v: 1; type: "setMainList"; value: string }
  /** 属性卡「来源 选择 ›」：勾上的进复习（本机设置，同练习内容） */
  | { v: 1; type: "setReviewPlatforms"; values: string[] }
  /** 「今天」··· › 属性：每行难度那一格显示哪个属性 */
  | { v: 1; type: "setAttrSlot"; value: string; where?: "today" | "note" }
  /**
   * 编辑属性（spec 2026-12-03）：先改本地、攒草稿，停手 3 秒一个 commit。
   * `commitAttrDraft` = 离开编辑页，立刻交草稿
   */
  | { v: 1; type: "attrChange"; change: AttrChange }
  | { v: 1; type: "commitAttrDraft" }
  /** 笔记页 ···「跳过」/「恢复复习」 */
  | { v: 1; type: "setSkip"; cardId: string; skip: boolean }
  /** 整组替换一组筛选：某个属性的已选值 / 标签 / 清单 */
  | { v: 1; type: "setScope"; target: ScopeTarget; values: string[] }
  | { v: 1; type: "setScopeTime"; value: string }
  /** attrs：属性卡的 ↻ —— 只清属性卡那几维（来源 / 公司 / 题型 / 难度 / 清单，含用户建的属性），标签、时间、模式不动 */
  | { v: 1; type: "clearScope"; attrs?: boolean }
  | { v: 1; type: "setNextDue"; cardId: string; days: number }
  | { v: 1; type: "setAppearance"; value: "system" | "light" | "dark" }
  | { v: 1; type: "setLanguage"; value: "system" | "zh" | "en" }
  /** 设置「回溯」。off = 只最近 3 天（停，进度留着）。纯本地，补的活在心跳里慢慢做 */
  | { v: 1; type: "setBackfill"; value: "off" | "30" | "90" | "all" }
  /** 设置页 LeetCode 开关。关 = 不发任何 LeetCode 请求（platforms/leetcode/switch.ts） */
  | { v: 1; type: "setLeetcode"; value: boolean }
  | { v: 1; type: "openEditor"; cardId: string }
  | { v: 1; type: "saveDraft"; cardId: string; text: string;
      images: Array<{ path: string; base64: string }> }
  /** text：面板防抖还没落盘的那几个字（⌘Enter / ✓ 在 500ms 之内按下）—— 带上它，存的就是框里现在的全文 */
  | { v: 1; type: "saveRecap"; cardId: string; text?: string }
  /** 设置页「导入题解」：面板读好的文件，后台按题库匹配、一次入队 */
  | { v: 1; type: "importRecaps"; files: Array<{ fileName: string; text: string }> }
  | { v: 1; type: "dismissImportOffer" }
  | { v: 1; type: "discardDraft"; cardId: string }
  | { v: 1; type: "previewPolicy"; params: PolicyParamsInput }
  | { v: 1; type: "applyPolicy"; params: PolicyParamsInput }
  | { v: 1; type: "retry" }
  | { v: 1; type: "connect" }
  | { v: 1; type: "startAuth" }
  // 不带 deviceCode：它是凭证，不出后台（后台自己从 kv 的 pendingAuth 取）
  | { v: 1; type: "pollAuth" }
  | { v: 1; type: "cancelAuth" }
  | { v: 1; type: "listRepos" }
  /**
   * 连接卡上那几个链接（输码页、建仓库、装 App）。后台开标签页 —— 不是网络请求。
   * background = 开在后面、不抢前台（「新建」之后 2 秒补开的安装页：人正在建仓库那一页上填表）
   */
  | { v: 1; type: "openUrl"; url: string; background?: boolean }
  /**
   * 「新建私有仓库」之后等那个仓库出现（repoWatch.ts）。on:true 开始，on:false 停。
   * 「之前的列表」由后台在开始那一刻自己列 —— 不从面板带：面板手里那份可能是旧的。
   */
  | { v: 1; type: "watchNewRepo"; on: boolean }
  | { v: 1; type: "chooseRepo"; owner: string; repo: string; branch: string }
  | { v: 1; type: "changeRepo" }
  /** 主界面那条「去重新授权」：切到设置 + 开始授权，一条消息做两件事 */
  | { v: 1; type: "reauth" }
  | { v: 1; type: "lcSubmissionObserved"; reason: string }
  | { v: 1; type: "pollRemote" }
  | { v: 1; type: "openedFromQueue"; cardId: string; date: string }
  /**
   * 笔记页「写一条」= 建卡（spec 2026-12-03-kerno-generic-ui §3.4）。有 url → 网页卡，没有 → 笔记卡。
   * images 的 path 是 `assets/<哈希>.<扩展名>`（建卡前面板不知道 cardId，后台补成 cards/<cardId>/…）
   */
  | {
      v: 1; type: "createCard"; url?: string; title: string; text: string; images: Array<{ path: string; base64: string }>;
      /** 「重新建一张」：撞号放弃掉的那张的 cardId（cards.idTakenDrafts 的键） */
      fromIdTaken?: string;
    }
  /** 只改 meta.title，cardId 不变 */
  | { v: 1; type: "setTitle"; cardId: string; title: string }
  /** 属性面板「来源」行：网页 ↔ 笔记。LeetCode 卡拒绝 */
  | { v: 1; type: "setSource"; cardId: string; kind: "web" | "note" }
  /** 今天列表的笔记行：侧栏切到「笔记」显示这张卡（不开新标签） */
  | { v: 1; type: "showCard"; cardId: string }
  /**
   * 建卡撞号的出口（sync.failed 的 action idTaken）。discard = 放弃本机这张：扣着的条目摘掉它、
   * 本机题库 / 钉卡 / 缓存清掉、写的东西留进 idTakenDrafts（面板据此给「重新建一张」）
   */
  | { v: 1; type: "resolveIdTaken"; cardId: string; action: "discard" | "drop" | "recreate" }
  /**
   * 网页「写一条」还没存成卡时的草稿（draft.saveNewDraft）：按这一页的网址存，面板重开不丢字。
   * 和 saveDraft 一样不进 outbox、不回状态。images 是 `assets/<哈希>.<扩展名>`（createCard 的形状）
   */
  | { v: 1; type: "saveNewDraft"; url: string; title: string; text: string; images: Array<{ path: string; base64: string }> };

type Refusal = { ok: false; reason: string };

/**
 * 路由要用的环境。走网络、碰 chrome.* 的那几样都在这里注入 ——
 * router 自己只读写 kv 和算范围。
 */
export interface RouterDeps {
  db: KernoDb;
  state: () => Promise<unknown>;
  /** 改完设置的共同后半段：重建当天计划 → 新 revision → 推上去（§7.1）。 */
  applyAndRebuild: () => Promise<void>;
  /** 采集 + 推送。getState 不等它，retry 等（见各自的注释）。 */
  tick: (reason: string) => Promise<void>;
  /**
   * 只刷**面板上那道题的题解**，不干别的。
   *
   * 为什么和 tick 分开：tick 里也刷题解，但它排在采集（LeetCode GraphQL）、
   * 题库刷新（一次 tree 约 975ms）、公司回填后面才轮到 —— 「在 GitHub 上改完
   * 切回来」要等好几秒。慢在**排队**不在网络：单读一个文件就是 getHead + 一次 tree。
   */
  refreshShownRecap: () => Promise<void>;
  connect: () => Promise<unknown>;
  /** 开始授权（已有还能用的码就复用）。码落在 kv 里，状态里看得见 */
  startAuth: () => Promise<void>;
  /** 问 GitHub 一次「授权了没有」。面板计时，这里发请求（D7） */
  pollAuth: () => Promise<{ kind: string }>;
  cancelAuth: () => Promise<void>;
  /** 列能选的仓库，结果放内存缓存（状态从那里读） */
  listRepos: () => Promise<void>;
  /** 开一个新标签页。只放行 github.com 的（见 isGithubUrl） */
  openUrl: (url: string, opts?: { background: boolean }) => Promise<void>;
  /** 开 / 停等新仓库。同步：开始只是起一个循环，不等它 */
  watchNewRepo: (on: boolean) => void;
  previewPolicy: (params: PolicyParamsInput) => Promise<unknown>;
  /** 当前标签页上「本题」那一屏的卡（手动选 tab 时连它一起记，见 activeProblem.tabFor）；不在卡上 → null */
  currentCardId: () => Promise<string | null>;
  /** 打开编辑器：把当前正文和它的基准存成草稿。**cardId 从面板来** ——
      面板明明知道自己在哪张卡上，让后台从当前标签页反查就要碰那道
      「allLibrary 里没有它就 return」的静默闸。 */
  openEditor: (cardId: string) => Promise<void>;
  /** 存草稿（面板已经防过抖了，这里来一条存一条） */
  saveDraft: (
    cardId: string,
    text: string,
    images: Array<{ path: string; base64: string }>,
  ) => Promise<void>;
  /** 保存：草稿 → outbox → 推 */
  saveRecap: (cardId: string, text?: string) => Promise<void>;
  importRecaps: (
    files: Array<{ fileName: string; text: string }>,
  ) => Promise<{ kind: "importResult"; imported: number; notes: number; queued: number; skipped: number }>;
  /** 引导里「有以前的笔记吗？」点了跳过 */
  dismissImportOffer: () => Promise<void>;
  /** 放弃草稿 */
  discardDraft: (cardId: string) => Promise<void>;
  /** 单题改期：写 schedule + 记一条 ScheduleRebased */
  setNextDue: (cardId: string, days: number) => Promise<void>;
  setSkip: (cardId: string, skip: boolean) => Promise<void>;
  /** 属性改动：本地 + 草稿 + 重设 3 秒计时；筛选变了顺带重排今天 */
  attrChange: (change: AttrChange) => Promise<AttrResult>;
  commitAttrDraft: () => Promise<void>;
  applyPolicy: (params: PolicyParamsInput) => Promise<unknown>;
  /** 当前轮停掉，按现在的范围开下一轮（今天开始），再重建今天 */
  restartRound: () => Promise<void>;
  /** 搜本机所有卡 + 各来源本机的清单。**零请求**（不拉清单） */
  searchProblems: (q: string) => Promise<unknown>;
  addToToday: (ref: { cardId: string } | { problemId: number; slug?: string }) => Promise<{ ok: true } | { ok: false; reason: string }>;
  reorderToday: (cardIds: string[]) => Promise<void>;
  removeFromToday: (cardId: string) => Promise<void>;
  /** 远端变了没有。面板计时，这里发请求（D7）。304 → { changed: false } */
  pollRemote: () => Promise<{ changed: boolean }>;
  /** 建卡（background/cards.ts）：本地题库 + 一条 outbox，推送不等。同一网址已有卡 → 不建，钉住那张 */
  createCard: (input: { url?: string; title: string; text: string; images: Array<{ path: string; base64: string }>; fromIdTaken?: string }) =>
    Promise<{ ok: true; cardId: string; created: boolean } | Refusal>;
  setTitle: (cardId: string, title: string) => Promise<{ ok: true } | Refusal>;
  setSource: (cardId: string, kind: "web" | "note") => Promise<{ ok: true } | Refusal>;
  /** 钉住这张卡（纯本地），下一次状态的「笔记」页显示它 */
  showCard: (cardId: string) => Promise<{ ok: true } | Refusal>;
  resolveIdTaken: (cardId: string, action: "discard" | "drop" | "recreate") => Promise<{ ok: true } | Refusal>;
  /** false = 图累计超上限（draft.NEW_DRAFT_IMAGES_MAX）：字照存了，新图没收 */
  saveNewDraft: (input: { url: string; title: string; text: string; images: Array<{ path: string; base64: string }> }) => Promise<boolean>;
}

/** content script 只允许来自 leetcode.com；面板只允许来自本扩展。 */
export function isTrusted(
  msg: unknown,
  sender: { id?: string; url?: string },
  extensionId: string,
): boolean {
  if (typeof msg !== "object" || msg === null || (msg as { v?: number }).v !== 1) return false;
  if ((msg as Msg).type === "lcSubmissionObserved") {
    return (sender.url ?? "").startsWith("https://leetcode.com/");
  }
  return sender.id === extensionId;
}

/** https 且主机正好是 github.com（不认 github.com.evil.example 这种） */
export function isGithubUrl(url: unknown): boolean {
  if (typeof url !== "string") return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.hostname === "github.com";
  } catch {
    return false;
  }
}

export async function handleMessage(msg: Msg, deps: RouterDeps): Promise<unknown> {
  const d = deps.db;
  setLang(await currentLang(d));
  /**
   * 改范围的三条路由共用：整组替换，最后重建。
   *
   * **和存着的一样就什么都不做**：重建会排一版新计划进 outbox，停手 5 秒后就是一个 commit。
   * 勾了又取消、整组原样再发一遍都不该推（spec 2026-12-03-kerno-generic-ui §5 fix round 1）。
   */
  const putScope = async (next: Scope): Promise<unknown> => {
    if (sameScope(next, await currentScope(d))) return deps.state();
    await setKv(d, "scope", { ...next, v: 5 });
    await deps.applyAndRebuild();
    return deps.state();
  };

  switch (msg.type) {
    case "getState":
      // §1.3：面板打开时请求一次刷新（采集 + 推送 + 题解快路），不等它完成。
      //
      // **只在 refresh 时刷。** 收到「状态变了」之后面板也会来拉 getState，
      // 而 tick 的最后一行就是推一声「变了」—— 那次拉取再起一轮 tick 的话，
      // 就是 paint → getState → tick → notifyPanel → paint 的自激环：侧栏开着
      // 就一轮接一轮地打 LeetCode。2026-12-02 真机上的 429 就是它。
      if (msg.refresh) {
        void deps.tick("panel");
        void deps.refreshShownRecap();
      }
      return deps.state();
    case "connect":
      // 重试前置检查。结果 connect 自己落在 lastPreflight 里，状态从那里读 ——
      // 回 connect 的返回值的话，面板看它不是状态又要退回去拉一次。
      await deps.connect();
      return deps.state();
    case "listRepos":
      await deps.listRepos();
      return deps.state();
    case "openUrl":
      // 消息可能从别处来（isTrusted 只认扩展 id，不认是哪一页发的）。只开 github.com：
      // 这条路的全部用途就是输码页、建仓库、装 App 那三个链接。
      if (!isGithubUrl(msg.url)) {
        const reason = t("bg.urlRefused", { url: String(msg.url).slice(0, 80) });
        console.log("[kerno] openUrl 被拒：", reason);
        return { ok: false, reason };
      }
      if (msg.background === true) await deps.openUrl(msg.url, { background: true });
      else await deps.openUrl(msg.url);
      // **不回状态**：开个标签页，面板没什么可重画的
      return { ok: true };
    case "chooseRepo": {
      const r = await chooseRepo(
        d,
        { owner: msg.owner, repo: msg.repo, branch: msg.branch },
        deps.connect,
      );
      // 被拒要回 { ok:false, reason }：回状态的话「点了没变」
      // 和「选成了」长得一样。chooseRepo 自己已经 console 了。
      if (!r.ok) return r;
      return deps.state();
    }
    case "watchNewRepo":
      // **回状态**：开始之后 needsRepo 带 watching，面板据此画「去 GitHub 建好仓库」那一屏。
      // on 不是 true 一律当停 —— 宁可少一轮请求
      deps.watchNewRepo(msg.on === true);
      return deps.state();
    case "changeRepo": {
      const r = await changeRepo(d);
      if (!r.ok) return r;
      return deps.state();
    }
    case "startAuth":
      // **回状态**。原先回的是 DeviceCode（没有 tab 字段），面板看它不是状态就
      // 退回去重画 —— userCode 就这么被扔了，用户看见的是「点了没反应」（spec §一）。
      await deps.startAuth();
      return deps.state();
    case "pollAuth":
      // **不回状态**（同 pollRemote）：它每几秒来一次。真变了后台会推一声。
      return deps.pollAuth();
    case "cancelAuth":
      await deps.cancelAuth();
      return deps.state();
    case "reauth":
      // 先切 tab 再开始授权：授权请求失败（断网）时，人至少已经站在设置页那张卡前面，
      // 而不是留在原地看一条红字。切 tab 的写法和 setTab 那条一样。
      await setKv(d, "manualTab", { tab: "settings", cardId: await deps.currentCardId() });
      await setKv(d, "editing", null);
      await deps.startAuth();
      return deps.state();
    case "setTab":
      // 手动选择要记住，**连同它是在哪张卡上做的**：在这道题上点了「设置」就留在
      // 设置，但换一道题是新上下文，该自动切回「本题」（见 activeProblem.tabFor）。
      await setKv(d, "manualTab", { tab: msg.tab, cardId: await deps.currentCardId() });
      // **切走就不算在编辑了**（草稿一个字不动）。
      // 不清的话 tabFor 会一直回 "problem" —— 编辑器开着的时候点「今天」
      // 「设置」被压掉，tab 卡死在本题。
      if (msg.tab !== "problem") await setKv(d, "editing", null);
      return deps.state();
    case "setAppearance":
      // 纯本地偏好，不进仓库、不重排队列（2A spec 的原话）。
      // 它不是业务状态，所以不走 applyAndRebuild —— 那条路要读 414 条题库。
      await setKv(d, "appearance", msg.value);
      return deps.state();
    case "setLanguage":
      // 本机偏好，不进仓库（plan 2026-12-03 bilingual：和外观同一条路）
      if (msg.value !== "system" && msg.value !== "zh" && msg.value !== "en") return { ok: false, reason: t("bg.badLang") };
      await setKv(d, "language", msg.value);
      setLang(msg.value === "system" ? await currentLang(d) : msg.value);
      return deps.state();
    case "setBackfill": {
      const v = msg.value;
      if (v !== "off" && v !== "30" && v !== "90" && v !== "all") return { ok: false, reason: t("bg.badBackfill") };
      await setBackfillTarget(lcHost(d), v === "off" ? null : v, Math.floor(Date.now() / 1000));
      return deps.state();
    }
    case "setLeetcode":
      if (typeof msg.value !== "boolean") return { ok: false, reason: t("bg.badSwitch") };
      await setLcEnabled(lcHost(d), msg.value);
      return deps.state();
    case "restartRound":
      await deps.restartRound();
      return deps.state();
    case "searchProblems":
      // **不回状态**：每停一下打字就来一次
      return deps.searchProblems(String(msg.q ?? "").slice(0, 100));
    case "addToToday": {
      let r: { ok: true } | { ok: false; reason: string };
      if ("cardId" in msg) {
        if (!isCardId(msg.cardId)) return { ok: false, reason: t("bg.badCard") };
        r = await deps.addToToday({ cardId: msg.cardId });
      } else {
        if (!Number.isInteger(msg.problemId) || msg.problemId <= 0) return { ok: false, reason: t("bg.badProblem") };
        r = await deps.addToToday({ problemId: msg.problemId, slug: typeof msg.slug === "string" ? msg.slug : undefined });
      }
      if (!r.ok) return r;
      return deps.state();
    }
    case "removeFromToday":
      if (!isCardId(msg.cardId)) return { ok: false, reason: t("bg.badCard") };
      await deps.removeFromToday(msg.cardId);
      return deps.state();
    case "reorderToday":
      if (!Array.isArray(msg.cardIds) || !msg.cardIds.every(isCardId)) {
        return { ok: false, reason: t("bg.badOrder") };
      }
      await deps.reorderToday(msg.cardIds);
      return deps.state();
    case "setDailyCap": {
      await setKv(d, "dailyCap", msg.value);
      await deps.applyAndRebuild();
      return deps.state();
    }
    case "setPracticeMode": {
      await setKv(d, "practiceMode", msg.value);
      await deps.applyAndRebuild();
      return deps.state();
    }
    case "setNewGoal": {
      await setKv(d, "newGoal", msg.value);
      await deps.applyAndRebuild();
      return deps.state();
    }
    case "setReviewPlatforms": {
      if (!Array.isArray(msg.values) || !msg.values.every((v) => typeof v === "string" && /^[a-z0-9-]{1,32}$/.test(v))) {
        return { ok: false, reason: t("bg.badSource") };
      }
      const values = msg.values;
      // 和范围同一队、同一道闸：没变（勾了又取消）就不写、不重建、不推
      return serial(async () => {
        if (samePlatforms(values, (await reviewPlatformsOf(d)) ?? DEFAULT_REVIEW_PLATFORMS)) return deps.state();
        await setKv(d, REVIEW_PLATFORMS_KEY, [...new Set(values)]);
        await deps.applyAndRebuild();
        return deps.state();
      });
    }
    case "setAttrSlot": {
      // 五个内置的 + 用户建的属性（名字规则同 nameError：不含 /、不以 @ 开头）
      if (!(ATTR_SLOTS as readonly string[]).includes(msg.value) && !(typeof msg.value === "string" && /^[^/@][^/]{0,39}$/.test(msg.value))) {
        return { ok: false, reason: t("bg.noAttr") };
      }
      // 只是怎么显示：不重排、不发请求
      await setKv(d, msg.where === "note" ? "attrSlotNote" : "attrSlot", msg.value);
      return deps.state();
    }
    case "attrChange": {
      const change = attrChangeOf(msg.change);
      if (!change) return { ok: false, reason: t("bg.badChange") };
      const r = await deps.attrChange(change);
      if (!r.ok) return r;
      return deps.state();
    }
    case "commitAttrDraft": {
      await deps.commitAttrDraft();
      return deps.state();
    }
    case "setSkip": {
      if (!isCardId(msg.cardId) || typeof msg.skip !== "boolean") return { ok: false, reason: t("bg.badCard") };
      await deps.setSkip(msg.cardId, msg.skip);
      await deps.applyAndRebuild();
      return deps.state();
    }
    case "setMainList": {
      // 空串 = 界面上的「不选」。存 null 而不是空串，见 mainListIdOf 的注释。
      await setKv(d, "mainListId", msg.value === "" ? null : msg.value);
      await deps.applyAndRebuild();
      return deps.state();
    }
    // 改范围是「读 → 改 → 写」：两条连着到的消息交错的话后写的盖掉先写的。
    // 和 attrChange 排同一队（serial），也就和属性草稿的读写排在一起。
    case "setScope": {
      const target = scopeTargetOf(msg.target);
      const values = msg.values;
      if (!target || !isStrs(values)) return { ok: false, reason: t("bg.badScope") };
      return serial(async () => {
        const scope = await currentScope(d);
        // 整组替换：选择页关的时候一次提交（面板攒着，见 dom.ts stagePicker）
        if (target.kind === "tags") return putScope({ ...scope, tags: values });
        if (target.kind === "lists") return putScope({ ...scope, lists: values });
        // 空 = 不限 = 不留这个键（和 scopeV5 一致）
        const { [target.attr]: _old, ...rest } = scope.attrs;
        return putScope({ ...scope, attrs: values.length > 0 ? { ...rest, [target.attr]: values } : rest });
      });
    }
    case "setScopeTime": {
      const value = msg.value;
      return serial(async () => {
        const scope = await currentScope(d);
        const time =
          value === "all"
            ? ({ kind: "all" } as const)
            : ({ kind: "recentDays", days: Number(value) } as const);
        return putScope({ ...scope, time });
      });
    }
    case "clearScope": {
      if (msg.attrs === true) {
        // 本来就全是「不限」：不重建，免得白排一版计划（spec 2026-12-03-kerno-generic-ui §5）
        return serial(async () => {
          if (await clearAttrScope(d)) await deps.applyAndRebuild();
          return deps.state();
        });
      }
      return serial(() => putScope(ANY_SCOPE));
    }
    case "setNextDue": {
      // 轮次方式下也能改（2026-12-02 用户定）：阶梯日期在轮次里本来就照常推进
      // （轮次 spec D：切回阶梯不用重算），这里改的就是那个日期。
      if (!isCardId(msg.cardId)) return { ok: false, reason: t("bg.badCard") };
      await deps.setNextDue(msg.cardId, msg.days);
      return deps.state();
    }
    case "openEditor":
      // cardId 要拼进 kv 键和 cards/<cardId>/card.md：不合法的不放进来
      if (!isCardId(msg.cardId)) return { ok: false, reason: t("bg.badCard") };
      await deps.openEditor(msg.cardId);
      return deps.state();
    case "saveDraft":
      // 草稿**不进 outbox** —— 它不是要推给 GitHub 的东西，是「你还在写」。
      if (!isCardId(msg.cardId)) return { ok: false, reason: t("bg.badCard") };
      await deps.saveDraft(msg.cardId, msg.text, msg.images);
      // **不回全量状态。** 每打半秒字算一遍状态，而算一遍要读 414 条题库、
      // 数一遍各维候选值。「草稿已保存 / N 字」本来就是面板本地改的
      // （dom.ts 的 dirty），不依赖后台回话。
      return { ok: true };
    case "saveRecap":
      // 文本和基准都在草稿里，后台自己取 —— 面板不必把它们再发一遍
      if (!isCardId(msg.cardId)) return { ok: false, reason: t("bg.badCard") };
      await deps.saveRecap(msg.cardId, typeof msg.text === "string" ? msg.text : undefined);
      return deps.state();
    case "importRecaps":
      return deps.importRecaps(Array.isArray(msg.files) ? msg.files : []);
    case "dismissImportOffer":
      await deps.dismissImportOffer();
      return deps.state();
    case "discardDraft":
      if (!isCardId(msg.cardId)) return { ok: false, reason: t("bg.badCard") };
      await setKv(d, "editing", null);
      await deps.discardDraft(msg.cardId);
      return deps.state();
    case "pollRemote":
      // **不回状态。** 这条每 5 秒来一次，回全量状态就是每分钟 12 次
      // 「读 414 条题库 + 数各维候选」。真变了后台会 notifyPanel。
      return deps.pollRemote();
    case "openedFromQueue": {
      // 跨午夜抵扣的 origin（§7.2）：记下「从哪天的计划点进去的」。pipeline 采到
      // 这道题的 AC 时读它、用完就清。**不回状态**：点一下是去新标签页做题，
      // 面板不用为此重算一遍全量。
      const plan = await getKv<DailyPlan>(d, "dailyPlan");
      if (!plan || plan.date !== msg.date) {
        const reason = t("bg.queueMismatch", { date: msg.date, plan: plan?.date ?? t("bg.planNone") });
        console.log("[kerno] openedFromQueue:", reason);
        return { ok: false, reason };
      }
      if (!plan.items.some((i) => i.cardId === msg.cardId && i.status === "pending")) {
        const reason = t("bg.nothingToCredit", { cardId: msg.cardId, date: plan.date });
        console.log("[kerno] openedFromQueue:", reason);
        return { ok: false, reason };
      }
      const record: OpenedFrom = { planId: plan.planId, date: plan.date, cardId: msg.cardId };
      await setKv(d, OPENED_FROM_KEY, record);
      return { ok: true };
    }
    case "createCard": {
      const images = msg.images;
      if (
        (msg.url !== undefined && (typeof msg.url !== "string" || msg.url.length > 2000)) ||
        !isStr(msg.title) || typeof msg.text !== "string" ||
        !Array.isArray(images) || images.length > 100 ||
        !images.every((i) => i && typeof i === "object" && isStr(i.path) && typeof i.base64 === "string") ||
        (msg.fromIdTaken !== undefined && !isCardId(msg.fromIdTaken))
      ) {
        return { ok: false, reason: t("bg.badCard") };
      }
      const r = await deps.createCard({
        ...(msg.url !== undefined ? { url: msg.url } : {}),
        title: msg.title,
        text: msg.text,
        images: images.map((i) => ({ path: i.path, base64: i.base64 })),
        ...(msg.fromIdTaken !== undefined ? { fromIdTaken: msg.fromIdTaken } : {}),
      });
      if (!r.ok) return r;
      // 面板要分清「建了」和「打开了已有那张」（spec §3.4）：状态原样放 state 里，旁边带上这两个
      return { state: await deps.state(), cardId: r.cardId, created: r.created };
    }
    case "resolveIdTaken": {
      if (!isCardId(msg.cardId) || !["discard", "drop", "recreate"].includes(msg.action)) return { ok: false, reason: t("bg.badCard") };
      const r = await deps.resolveIdTaken(msg.cardId, msg.action);
      if (!r.ok) return r;
      return deps.state();
    }
    case "saveNewDraft": {
      const images = msg.images;
      if (
        typeof msg.url !== "string" || msg.url.length === 0 || msg.url.length > 2000 ||
        typeof msg.title !== "string" || msg.title.length > 2000 || typeof msg.text !== "string" ||
        !Array.isArray(images) || images.length > 100 ||
        !images.every((i) => i && typeof i === "object" && isStr(i.path) && /^assets\/[0-9a-f]{1,64}\.[a-z0-9]{1,5}$/.test(i.path) && typeof i.base64 === "string")
      ) {
        return { ok: false, reason: t("bg.badCard") };
      }
      // 图太大：拒绝并说出来，但**字照存**（不带这一下的图）—— 写的字不许因为一张图悄悄没了
      const tooBig = base64Total(images) > NEW_DRAFT_IMAGES_MAX;
      const fits = await deps.saveNewDraft({
        url: msg.url,
        title: msg.title,
        text: msg.text,
        images: tooBig ? [] : images.map((i) => ({ path: i.path, base64: i.base64 })),
      });
      if (tooBig || !fits) return { ok: false, reason: t("bg.imagesTooBig") };
      // 不回状态：同 saveDraft（每打半秒字算一遍全量不值）
      return { ok: true };
    }
    case "setTitle": {
      if (!isCardId(msg.cardId) || !isStr(msg.title)) return { ok: false, reason: t("bg.badCard") };
      const r = await deps.setTitle(msg.cardId, msg.title);
      if (!r.ok) return r;
      return deps.state();
    }
    case "setSource": {
      if (!isCardId(msg.cardId)) return { ok: false, reason: t("bg.badCard") };
      if (msg.kind !== "web" && msg.kind !== "note") return { ok: false, reason: t("bg.badSource") };
      const r = await deps.setSource(msg.cardId, msg.kind);
      if (!r.ok) return r;
      return deps.state();
    }
    case "showCard": {
      if (!isCardId(msg.cardId)) return { ok: false, reason: t("bg.badCard") };
      const r = await deps.showCard(msg.cardId);
      if (!r.ok) return r;
      return deps.state();
    }
    case "previewPolicy":
      return deps.previewPolicy(msg.params);
    case "applyPolicy":
      return deps.applyPolicy(msg.params);
    case "retry":
    case "lcSubmissionObserved":
      // 这两条**要等**：点「重试」之后面板显示的必须是重试之后的状态，
      // 不然按钮点下去像没反应（getState 那条不等，是因为它要先画第一帧）。
      await deps.tick(msg.type);
      return deps.state();
  }
}

/**
 * `PanelAction` 必须是 `Msg["type"]` 的子集 —— 面板写一个后台不存在的 action，
 * 在这里就编译不过。
 *
 * 它和 `settingsView.test.ts` 的接线审计是两件事：类型管的是「这个名字存不存在」，
 * 那条测试管的是「这个名字真的被 switch 处理了」—— 一个 case 被误删，类型不会红。
 */
type PanelActionsAreKnown = PanelAction extends Msg["type"] ? true : never;
const panelActionsAreKnown: PanelActionsAreKnown = true;
void panelActionsAreKnown;
