import { CONFIG } from "../config.js";
import { beginAuth, cancelAuth, pollAuthOnce, type AuthDeps } from "./auth.js";
import { applyPolicy, previewPolicy } from "../practice/policyChange.js";
import { asShown, lastUnlessNewPage, newPageKey, normalizeManual, readShown, shownKey, shownProblem, tabFor } from "./activeProblem.js";
import { currentCardOf, shouldRecheck, type CurrentCard } from "./currentCard.js";
import { activityDay } from "../domain/dates.js";
import { cardIdFor, cardMetaPath, cardRecapPath } from "../domain/paths.js";
import { cardIdResolver, shownCardId } from "./cardIds.js";
import { recordNoteEdits } from "./noteEdits.js";
import { backfillPushedMetaShas, createCard, heldCard, importNoteCards, resolveIdTaken, setSource, setTitle, showCard, type CardDeps, type TabContext } from "./cards.js";
import { projectNoteSchedules, projectOncePerDay, syncPlanDays } from "./planDays.js";
import {
  allLibrary,
  commitCapture,
  getKv,
  lcEntries,
  libraryCount,
  openDb,
  putLibrary,
  setKv,
  type KernoDb,
} from "../store/db.js";
import { flush, legacyBlocked, resumeIfHeadMoved } from "../sync/outbox.js";
import { connect, getTokens, getWriterId, gitFor } from "./connection.js";
import { ensureTodayPlan, LIBRARY_PROGRESS_KEY, syncLibrary, seedOrphanCards, syncLists } from "./library.js";
import { activeRound, ensureRound, restartRound, stopRound, type RoundDeps } from "./round.js";
import { searchFor } from "./search.js";
import { hostFor, lcHost } from "./sourceHost.js";
import { addProblemToToday, addToToday, removeFromToday, reorderToday, type TodayDeps } from "./today.js";
import { buildImport, drainPending, mergePending, type CatalogSlugs, type PendingRecap } from "../content/importRecaps.js";
import { LC_KV } from "../platforms/leetcode/keys.js";
import { cachedRecap, recapKey, refreshRecap } from "./content.js";
import { awaitingRemote, fillRecapOnce } from "./recapFill.js";
import type { LibraryEntry } from "../domain/libraryEntry.js";
import { parseMarkdown } from "../content/markdown.js";
import { clearDraft, getDraft, keepRefusedText, putDraft, saveNewDraft } from "./draft.js";
import { normalizeUrl } from "../domain/cardIdOf.js";
import { putNotice, remoteChangedWhileEditing, remoteChangedText } from "./notice.js";
import { reschedule } from "../practice/reschedule.js";
import { dailyCapOf, panelState } from "./state.js";
import {
  applySettingChange,
  currentScope,
  dropUnusedScopeTags,
  listMembersFor,
  reviewPlatformsOf,
  mainListIdOf,
  mainListItems,
} from "./scope.js";
import { rebuildToday, type RebuildDeps } from "./queue.js";
import { makeLibraryClient } from "../library/client.js";
import { connectJourneyKeys, syncJourney } from "./journey.js";
import { applyAttrChange, attrDraftDue, ATTR_IDLE_SECONDS, commitAttrDraft, serial } from "./attrDraft.js";
import { recoverFromUnauthorized, tokenProvider } from "./connection.js";
import { getRepo, migrateRepo, requireRepo } from "./repo.js";
import {
  chooseRepo,
  clearRepoListing,
  listRepoChoices,
  refreshRepoListing,
  repoListing,
  setRepoSuggestion,
  setRepoWatching,
} from "./repos.js";
import { makeRepoWatcher, type RepoWatcher } from "./repoWatch.js";
import { PANEL_PORT } from "../domain/messages.js";
import { openPanelOnIconClick } from "./panelBehavior.js";
import { installFeedbackMenu, onFeedbackMenuClick } from "./feedbackMenu.js";
import { notifyPanel } from "./notify.js";
import { makeTickGate } from "./tickGate.js";
import { gateSources, jobSources, runSources } from "./runSources.js";
import { ADAPTERS } from "../platforms/registry.js";
import { cacheImages } from "./images.js";
import { tabsToReload } from "./githubTabs.js";
import { lcEnabled } from "../platforms/leetcode/switch.js";
import { ensureCatalog } from "../platforms/leetcode/catalog.js";
import { handleMessage, isTrusted, type Msg, type RouterDeps } from "./router.js";
import type { Journey, Policy, PolicyActivated, UnixSeconds } from "../domain/types.js";
import { decodeMeta } from "../domain/metaCodec.js";
import type { PracticeMode } from "../practice/planToday.js";
import { setLang, t } from "../i18n/index.js";
import { currentLang } from "./lang.js";
import { dropCnLeftovers } from "./cnLeftovers.js";

const now = (): UnixSeconds => Math.floor(Date.now() / 1000);
let dbPromise: Promise<KernoDb> | null = null;
/**
 * 打开库的同时跑一遍旧状态降级（`migrateRepo`）。
 *
 * 放在这里而不是只挂 onInstalled：**任何**读仓库的路径都要先经过 db()，
 * 于是不管 worker 是被安装、启动、alarm 还是面板消息唤醒的，降级都排在最前。
 * 只挂 onInstalled 的话，升级之后第一次唤醒若不是 onInstalled，那一瞬间
 * 面板会说「选一个仓库」。
 */
const db = (): Promise<KernoDb> =>
  (dbPromise ??= openDb().then(async (d) => {
    await migrateRepo(d);
    await dropCnLeftovers(d).catch((err) => console.log("[kerno] 清理旧 cn 数据失败:", String(err)));
    return d;
  }));

const ALARM = "kerno-heartbeat";

const authDeps: AuthDeps = { clientId: CONFIG.githubClientId, now };


// 模块顶层而不是只在 onInstalled 里：worker 每次唤醒都设一遍，幂等且便宜，
// 不依赖「这次启动恰好是安装」。
void openPanelOnIconClick(chrome.sidePanel);

// 工具栏图标右键菜单的「反馈…」（用户 2026-12-02：反馈放 Chrome 自己的界面上，不放标题栏）
chrome.contextMenus.onClicked.addListener((info, tab) =>
  onFeedbackMenuClick(info, tab, {
    sidePanel: chrome.sidePanel,
    session: chrome.storage.session,
    sendMessage: (m) => chrome.runtime.sendMessage(m),
    now: () => Date.now(),
  }),
);

// 顶层而不是只挂 onInstalled（同上面 openPanelOnIconClick 的道理）：每次唤醒先清再建，
// 不依赖「这次启动恰好是安装 / 更新」。建失败要看得见，不然右键菜单里静悄悄地没有。
installFeedbackMenu({
  // 菜单标题跟浏览器 UI 语言走（_locales），不跟面板里选的语言走：它是 Chrome 自己的界面
  title: chrome.i18n.getMessage("feedbackMenu"),
  contextMenus: { removeAll: () => chrome.contextMenus.removeAll(), create: (p) => chrome.contextMenus.create(p) },
}).catch((err) => console.log("[kerno] 右键菜单「反馈…」没建上:", String(err)));

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(ALARM, { periodInMinutes: CONFIG.alarmPeriodMinutes });
  // 重载扩展会重建 alarm，等于把那 5 分钟重新计时。只建不推的话，
  // 一个在开发期反复重载的扩展永远等不到第一次心跳。
  void db().then(flushNow);
});

// MV3 的 worker 会休眠，启动是唯一可靠的检查点：有积压就先推。
chrome.runtime.onStartup.addListener(() => {
  void tick("startup");
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) void tick("alarm");
});

self.addEventListener("online", () => {
  void tick("online");
});

/**
 * 上一次推给面板的「该显示什么」。
 *
 * worker 被杀之后这个变量就没了，于是重启后的第一次切页会多推一声。
 * 那是一次，不值得为它落盘。
 */
let lastPushed: string | null = null;

/**
 * 切标签页 / 地址变了 → 该显示哪道题、哪个 tab 可能变了（打开题目页要自动切
 * 「本题」）。但**只有真变了才推**：照 refreshShownRecap 那个做法。
 *
 * 这一段算的东西和 state.ts:106 是同一笔账（shownProblem + tabFor），
 * 两处都走 activeProblem 里那两个纯函数，不各自推断。
 */
async function notifyIfShownChanged(d: KernoDb): Promise<void> {
  const card = await currentCard(d);
  const problem = asShown(card);
  const last = readShown(await getKv<unknown>(d, "lastProblem"));
  const editing = await getKv<{ cardId: string }>(d, "editing");
  const tab = tabFor(
    { cardId: problem?.cardId ?? null, hasLast: last !== null },
    normalizeManual(await getKv<unknown>(d, "manualTab")),
    editing,
  );
  const shown = shownProblem(problem, lastUnlessNewPage(card, last), await heldCard(d, card?.url ?? null, last));
  // 没卡的网页之间切换也要推：「写一条」那一屏的地址 / 标题跟着这一页（newPageKey）
  const key = shownKey(shown ? await shownCardId(d, shown) : newPageKey(card), tab);
  if (key === lastPushed) return;
  lastPushed = key;
  await notifyPanel(chrome.runtime);
}

chrome.tabs.onActivated.addListener(() => {
  void db().then(notifyIfShownChanged);
});
chrome.tabs.onUpdated.addListener((_id, info, tab) => {
  // 只认当前标签页的地址变化（shouldRecheck）：有了 tabs 权限，后台标签页每次跳转也会带 url 来
  if (shouldRecheck(info, tab)) void db().then(notifyIfShownChanged);
});

/**
 * 等新仓库的那个循环（repoWatch.ts）。全扩展只有一个 —— 同一时刻只该有一轮在列仓库。
 * 在 worker 内存里：worker 被杀，循环和「之前的列表」一起没了，watching 回到 false，
 * 面板退到「选一个仓库」。
 */
let repoWatcher: RepoWatcher | null = null;
function watcherFor(d: KernoDb): RepoWatcher {
  return (repoWatcher ??= makeRepoWatcher({
    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    list: async () => {
      await routerDeps(d).listRepos();
      return repoListing(d).repos;
    },
    choose: async (r) => {
      // 已经选了一个（人在这期间自己点了「开始迁移」，或别的窗口选的）→ 不动它
      if (await getRepo(d)) {
        console.log(`[kerno] 等新仓库：已经选了仓库，不再自动选 ${r.owner}/${r.repo}`);
        return;
      }
      const res = await chooseRepo(d, r, () => routerDeps(d).connect());
      if (!res.ok) console.log("[kerno] 等新仓库：认出来了但没选上：", res.reason);
    },
    stopped: (why, suggested) => {
      setRepoWatching(d, false);
      // 认出来但不够格自动选的那一个：列表里替人压着（「开始迁移」仍要人点）
      if (why === "ambiguous") {
        setRepoSuggestion(d, suggested ? { owner: suggested.owner, repo: suggested.repo, branch: suggested.branch } : null);
      }
      void notifyPanel(chrome.runtime);
    },
  }));
}

/**
 * 面板只在开始等新仓库时连这条（PANEL_PORT）。断了 = 侧栏关了（或重载了），
 * 还开着的连接一条都不剩就停：没人在看，列下去是白花 GitHub 配额。
 */
let panelPorts = 0;
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PANEL_PORT || port.sender?.id !== chrome.runtime.id) return;
  panelPorts++;
  port.onDisconnect.addListener(() => {
    panelPorts = Math.max(0, panelPorts - 1);
    if (panelPorts === 0 && repoWatcher?.watching()) repoWatcher.stop("panelClosed");
  });
});

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (!isTrusted(msg, sender, chrome.runtime.id)) return false;
  void db()
    .then((d) => handleMessage(msg as Msg, routerDeps(d)))
    .then(respond)
    .catch((err: unknown) => respond({ error: String(err) }));
  return true; // 异步回应
});

/** 路由要的那一套环境。走网络、碰 chrome.* 的都在这里，router.ts 里一样都没有。 */
/**
 * 编辑属性的 3 秒计时（spec 2026-12-03 §4）：每次改动重置；到点把草稿交成一个 outbox 条目再推。
 * worker 被杀计时就没了 —— 草稿在 kv 里，心跳（tickBody 开头）兜底。
 */
let attrTimer: ReturnType<typeof setTimeout> | null = null;
async function flushAttrDraft(d: KernoDb): Promise<void> {
  if (attrTimer) clearTimeout(attrTimer);
  attrTimer = null;
  // 和改草稿排同一队：交的时候不会有一条改动插进来又被清掉
  const queued = await serial(async () => commitAttrDraft(d, await getWriterId(d), now()));
  if (queued) void flushNow(d).then(() => notifyPanel(chrome.runtime));
}

const routerDeps = (d: KernoDb): RouterDeps => ({
  db: d,
  attrChange: async (change) => {
    const r = await serial(() => applyAttrChange(d, change, now()));
    if (r.ok) {
      if (attrTimer) clearTimeout(attrTimer);
      attrTimer = setTimeout(() => void flushAttrDraft(d), ATTR_IDLE_SECONDS * 1000);
      // 筛选变了（隐藏了选着的属性、删掉了选着的值）：今天的队列跟着重排
      if (r.scopeChanged) await applyAndRebuild(d);
    }
    return r;
  },
  commitAttrDraft: () => flushAttrDraft(d),
  state: async () => {
    const s = await stateOf(d);
    // 笔记页画着「正在读」（本机没读过、远端有 card.md）：后台读一次把缓存补上（带闸，recapFill）。
    // 不等它：读到了推一声，面板再来拉
    if (s.recap?.empty === "loading") kickRecapFill(d, s.recap.cardId);
    return s;
  },
  applyAndRebuild: () => applyAndRebuild(d),
  restartRound: async () => {
    await restartRound(await roundDepsFor(d));
    await applyAndRebuild(d);
  },
  // 只读本机（题库 + 已存的清单），开关开着关着都一样：搜索从不拉清单（spec 2026-12-03-kerno-generic-ui §4）
  searchProblems: async (q) => {
    // 搜索不等网络（spec 2026-12-03-kerno-generic-ui §4）。但清单缺了 / 过了 7 天得有人刷：
    // 和子项目 3 之前搜索调的是**同一个** ensureCatalog、同一个 host（lcHost，不走心跳的预算 / tick 闸 ——
    // 之前也不走），只是不等它。7 天复用 / 失败停 24 小时 / 单飞都在 ensureCatalog 里，清单新鲜时
    // 它只读一次 kv 就回来，所以每敲一下踢一次，请求数和之前逐条一样：最多 7 天一个。LeetCode 关着不踢
    // （之前是 offline，只读已存的）。拉到了下一次搜就用上。
    if (q.trim() !== "" && (await lcEnabled(lcHost(d)))) {
      void ensureCatalog(lcHost(d, { now })).catch((err) => console.log("[kerno] 题目清单没拉到:", String(err)));
    }
    return searchFor(d, q);
  },
  addToToday: async (ref) => {
    const deps = await todayDepsFor(d);
    const r = "cardId" in ref ? await addToToday(deps, ref.cardId) : await addProblemToToday(deps, ref.problemId, ref.slug);
    if (r.ok) flushSoon(d);
    return r;
  },
  reorderToday: async (cardIds) => {
    await reorderToday(await todayDepsFor(d), cardIds);
    flushSoon(d);
  },
  removeFromToday: async (cardId) => {
    await removeFromToday(await todayDepsFor(d), cardId);
    flushSoon(d);
  },
  currentCardId: async () => asShown(await currentCard(d))?.cardId ?? null,
  tick,
  /**
   * 只刷面板上那道题的题解，内容真变了才推一声。
   *
   * 「真变了才推」不是省事：推一声会让面板重算一遍全量状态（读 414 条题库、
   * 数各维候选值…），每次切标签页都白算一遍，而切标签页是最频繁的动作。
   */
  refreshShownRecap: async () => {
    const cardId = await shownCard(d);
    if (!cardId) return;
    const before = (await cachedRecap(d, cardId)).recap;
    const after = await refreshRecap(contentDeps(d, cardId));
    // 题解变了，或者刚读到了图 —— 两样都要重画才看得见
    if (after.recap !== before || (after.imagesFetched ?? 0) > 0) {
      console.log(`[kerno] 题解变了，推一声 -> ${cardId}`);
      await notifyPanel(chrome.runtime);
    }
  },
  /**
   * 远端变了没有。面板每 POLL_MS 发一条，这里发那个条件请求（D7）。
   *
   * 绝大多数时候是 304：零配额、零写盘、零推送。
   */
  pollRemote: async () => {
    if (!(await getTokens(d))) return { changed: false }; // 没授权就别问
    const git = gitFor(d, now);
    let res: Awaited<ReturnType<typeof git.headIfChanged>>;
    try {
      res = await git.headIfChanged((await getKv<string>(d, "refEtag")) ?? null);
    } catch (err) {
      // 断网、限流 —— 轮询失败不值得惊动界面，下一个周期再来
      console.log("[kerno] 轮询失败:", String(err));
      return { changed: false };
    }
    // 没变：零配额、零写盘、零推送。这是绝大多数时候走的那条路。
    if (res === "unchanged") return { changed: false };

    if (res.etag) await setKv(d, "refEtag", res.etag);
    const seen = await getKv<string>(d, "lastSeenHead");
    if (res.sha === seen) return { changed: false };
    await setKv(d, "lastSeenHead", res.sha);

    // HEAD 真变了。两样东西要刷，而**这一刻才付那 570ms 的整棵树** ——
    // 真变是低频事件（你自己提交的那几次）。不刷树的话「在 GitHub 上改了
    // 评级」要等 5 分钟 alarm，六方向表那句话就是假的。
    let libraryChanged = false;
    try {
      libraryChanged = (await syncLibraryAt(d, res.sha)).changed;
    } catch (err) {
      console.log("[kerno] 题库索引刷新失败:", String(err));
    }

    const cardId = await shownCard(d);
    let recapChanged = false;
    if (cardId) {
      const before = await cachedRecap(d, cardId);
      // ref 用刚轮到的那个 sha，不用 main（见 readOne 的注释）
      const after = await refreshRecap(contentDeps(d, cardId), res.sha);
      recapChanged = after.recap !== before.recap || (after.imagesFetched ?? 0) > 0;

      // 你正在编辑这道题，而远端那份已经不是开编辑器时那一版了 —— 说一句。
      // 编辑区和 baseText 都不动（见 remoteChangedWhileEditing）。
      const draft = await getDraft(d, cardId);
      if (
        draft &&
        remoteChangedWhileEditing({
          editing: (await getKv<{ cardId: string }>(d, "editing")) ?? null,
          cardId,
          baseSha: draft.baseSha,
          freshSha: after.recapSha,
        })
      ) {
        await putNotice(d, remoteChangedText(), false, now());
        await notifyPanel(chrome.runtime);
        return { changed: true };
      }
    }
    // **内容真变了才推一声** —— 推一声会让面板重算一遍全量状态。
    // 「内容」两样都算：这道题的题解，和题库索引（在 GitHub 上改了评级 / meta，
    // 列表要跟着变 —— 只看题解的话那条就要等下一次别的事触发重画）。
    // HEAD 变了但两样都没变（比如别的题的题解）→ 不推。
    if (recapChanged || libraryChanged) {
      console.log(`[kerno] 远端内容变了 -> ${res.sha.slice(0, 7)}，推一声`);
      await notifyPanel(chrome.runtime);
    }
    return { changed: true };
  },
  connect: async () => {
    const r = await connect(d, now, async () => asShown(await currentCard(d))?.cardId ?? null);
    // 只推 outbox，不在这里跑采集。采集是分钟级的活（首次要翻几十页、逐条查详情），
    // 让它挡在 connect 的回应前面，界面就会一直停在「正在连接仓库…」，
    // 看起来像连接失败，其实只是在等一件不相干的事。
    if (r.ok) {
      clearRepoListing(d); // 连上了，选仓库那一屏的列表用不着了
      // 推 outbox 也**不等**（2026-12-02 真机：「进入好卡」—— 断开期间攒了一堆，
      // 全推完才回话）。和别处一样 void：推完它自己会推一声面板
      void flushNow(d);
      // 第一次采集**不等**（spec §3.4「起第一次 tick」）：它跑完自己会推一声
      void tick("connect");
    }
    return r;
  },
  startAuth: async () => {
    await beginAuth(d, authDeps);
  },
  pollAuth: async () => {
    const r = await pollAuthOnce(d, authDeps);
    // 只有「有事发生」才推一声：pending 是绝大多数时候的结果，推了就是白算一遍全量状态
    if (r.kind === "ok" || r.kind === "error" || r.kind === "slowDown") {
      await notifyPanel(chrome.runtime);
    }
    // 重新授权：积着的那几条（已经由 resumeAuthBlocked 退回待推）现在就推，不等心跳
    if (r.kind === "ok") void flushNow(d);
    return r;
  },
  cancelAuth: () => cancelAuth(d),
  openUrl: async (url, opts) => {
    // chrome.tabs.create 不需要 tabs 权限（不读标签页内容）
    await chrome.tabs.create({ url, active: !opts?.background });
  },
  watchNewRepo: (on) => {
    const w = watcherFor(d);
    if (on) {
      setRepoSuggestion(d, null);
      w.start();
      setRepoWatching(d, w.watching());
    } else {
      w.stop("off");
    }
  },
  listRepos: () =>
    refreshRepoListing(d, () =>
      listRepoChoices({
        token: tokenProvider(d, now),
        onUnauthorized: () => recoverFromUnauthorized(d, now),
      }),
    ),
  /**
   * 打开编辑器 = 建一份草稿。
   *
   * **基准（baseText）在这一刻定下来**：它是「我是在哪一版正文之上开始改的」。
   * 保存时拿它和远端比 —— 对不上就说明中间有人改过（见 planCommit）。
   */
  openEditor: async (cardId: string) => {
    // cardId 从面板来，不从当前标签页反查 —— 那条路上有一道静默的闸
    // （allLibrary 里没这道题**且**当前标签页不在题目页就 return），而
    // 「在 GitHub 上改完切回来」恰好同时踩中它。
    const content = await cachedRecap(d, cardId);
    // 还没读过、远端有 card.md（面板画「正在读」、编辑禁掉）：从空白起草稿，保存就盖掉远端那份（spec §10）。
    // 不开，说一声；顺手踢一下那次带闸的读
    if (awaitingRemote(content, (await d.get("library", cardId)) as LibraryEntry | undefined)) {
      await putNotice(d, t("recap.loadingNote"), false, now());
      kickRecapFill(d, cardId);
      await notifyPanel(chrome.runtime);
      return;
    }
    // 面板那边已经把「编辑」禁掉了，这里**再挡一道** —— 消息可能从别处发出来，
    // 而放行的后果是第一次保存就把那段处理不了的写法悄悄规范化掉。
    if (content.recap !== null && parseMarkdown(content.recap).some((b) => b.kind === "raw")) {
      // 这个项目在静默失败上栽过四次，这是第五处。出声。
      await putNotice(d, t("bg.noteUnsupported"), true, now());
      await notifyPanel(chrome.runtime);
      return;
    }
    // 已经有草稿就别覆盖它 —— 那是你上次写到一半的东西。
    // 但 editing 要照样置上：「我点了编辑」这件事发生了。
    if (!(await getDraft(d, cardId))) {
      await putDraft(d, {
        cardId,
        text: content.recap ?? "",
        baseText: content.recap,
        // 开编辑器时那一版的 blob sha。B-3 判「远端这份变了没」用它
        baseSha: content.recapSha,
        pendingImages: [],
        updatedAt: now(),
      });
    }
    await setKv(d, "editing", { cardId });
  },

  saveDraft: async (cardId, text, images) => {
    const draft = await getDraft(d, cardId);
    if (!draft) {
      console.log(`[kerno] 存草稿失败：${cardId} 还没有草稿（编辑器没开？）`);
      return;
    }
    await putDraft(d, {
      ...draft,
      text,
      // 图是累加的：这一轮粘的每一张都要跟着正文一起推（§8）
      pendingImages: [...draft.pendingImages, ...images].filter(
        (img, i, all) => all.findIndex((x) => x.path === img.path) === i,
      ),
      updatedAt: now(),
    });
    // 粘进来的图直接进本地图缓存：粘完就看得见，不等推送（也不再去 GitHub 读它）
    await cacheImages(d, images);
  },

  saveRecap: async (cardId: string, latest?: string) => {
    const stored = await getDraft(d, cardId);
    if (!stored) {
      console.log(`[kerno] 保存失败：${cardId} 没有草稿`);
      return;
    }
    // 面板防抖还没落的那几个字跟着保存一起来（saveDraft 和 saveRecap 是两条并发消息，
    // 先发的那条不一定先写完）：草稿先换成它，推的就是框里现在的全文
    const draft = latest !== undefined && latest !== stored.text ? { ...stored, text: latest, updatedAt: now() } : stored;
    if (draft !== stored) await putDraft(d, draft);
    await commitCapture(d, {
      records: [],
      events: [],
      advances: [],
      entry: {
        opId: `op-${crypto.randomUUID()}`,
        writerId: await getWriterId(d),
        ops: [
          {
            kind: "recap",
            // 只带 cardId：路径按它算（core-generic §6），题号 / slug 只在旧队列条目里还有
            cardId,
            text: draft.text,
            baseText: draft.baseText,
            images: draft.pendingImages,
            savedAt: now(),
          },
        ],
        status: "pending",
        attempts: 0,
        nextAttemptAt: null,
        lastError: null,
        createdAt: now(),
      },
    });
    // **不等推送**（2026-12-02 真机：点保存要等 3 秒才关）。推一次是好几个
    // GitHub 往返；本地这一步（outbox 落盘）一完成，这份题解就丢不了了，
    // 编辑器没有理由陪着网络等。
    //
    // 1. 缓存当场换成新写的这份 —— 编辑器一关，阅读态显示的就是它。
    //    推上去之前远端刷新不会把它冲掉（content.ts 的 hasUnpushedRecap）
    // 2. editing 清掉 —— 编辑器关上
    // 3. 草稿**先不清**：推成功之前它是唯一一份。清在 flush 成功之后（doFlush）
    // 4. 推送在后台跑，推完推一声，同步状态那一行跟着变
    const cached = await cachedRecap(d, cardId);
    await setKv(d, recapKey(cardId), {
      ...cached,
      recap: draft.text,
      recapSha: null,
      readAt: now(),
    });
    await setKv(d, "editing", null);
    void flushNow(d).then(() => notifyPanel(chrome.runtime));
  },

  // 匹配放在后台：面板没有题库，而题库就在这里的 IndexedDB。
  // 写进题卡的那几篇 = 一条 outbox = 一个 commit；已有 card.md 的题在 planCommit 里按远端树判。
  // 看不出题号的建笔记卡：每 50 张一条 outbox（cards.importNoteCards，spec 2026-12-03-kerno-onboarding-import-daily §4.2）。
  // 这里不发任何请求；最后推一次（flush 串行，一条推完再推下一条）
  importRecaps: async (files) => {
    const library = await allLibrary(d);
    const known = new Map(lcEntries(library).map((e) => [e.lc.problemId, e.lc.slug]));
    // 本机已有同标题的笔记卡 → 跳过（同一份导出导两次，§4.1.3）
    const noteTitles = new Set(library.filter((e) => e.kind === "note").map((e) => e.title));
    // 本机已存的题目清单（只读，不拉）：认得出「# 3. Results」不是第 3 题，不让它在队列里干等
    const { items, pending, notes: noteFiles, skipped } = buildImport(files, known, noteTitles, await catalogSlugs(d));
    if (items.length > 0) await queueRecapImport(d, items, false);
    const notes = noteFiles.length > 0 ? await importNoteCards(await cardDepsFor(d), noteFiles) : 0;
    // LeetCode 题解、题库里还没有那题的卡：本地排队，那张卡有了时 drainImportQueue 再写（不另发请求）
    const merged = mergePending((await getKv<PendingRecap[]>(d, PENDING_KEY)) ?? [], pending);
    await setKv(d, PENDING_KEY, merged.pending);
    if (items.length > 0 || notes > 0) void flushNow(d).then(() => notifyPanel(chrome.runtime));
    return {
      kind: "importResult" as const,
      imported: items.length,
      notes,
      queued: pending.length - merged.dropped,
      skipped: skipped + merged.dropped + (noteFiles.length - notes),
    };
  },

  dismissImportOffer: async () => {
    await setKv(d, IMPORT_OFFER_KEY, "done");
  },

  discardDraft: async (cardId: string) => {
    await clearDraft(d, cardId);
  },

  // 笔记页建卡 / 改卡（cards.ts）：本地 + 一条 outbox，推送不等（同 saveRecap / setSkip），零 LeetCode 请求
  createCard: async (input) => {
    const r = await createCard(await cardDepsFor(d), input, await tabContext(d));
    if (r.ok && r.created) void flushNow(d).then(() => notifyPanel(chrome.runtime));
    return r;
  },
  saveNewDraft: async (input) => {
    // 键和 currentCard 给面板的网址同一种归一化（面板送回来的就是那个，这里再归一次不信它）
    return saveNewDraft(d, { ...input, url: normalizeUrl(input.url) }, now());
  },
  setTitle: async (cardId, title) => {
    const r = await setTitle(await cardDepsFor(d), cardId, title);
    // 停手 5 秒再推（flushSoon）：连着改几次并进同一条 cardInfo（db.amendPendingCardInfo），一个 commit
    if (r.ok) flushSoon(d);
    return r;
  },
  setSource: async (cardId, kind) => {
    const r = await setSource(await cardDepsFor(d), cardId, kind);
    // 不在这里重排今天（setSkip 会）：重排可能再出一条计划 outbox = 第二个 commit（spec §3.4 一次 commit）。
    // 换了来源进不进复习，下一次排计划时按新来源算。停手 5 秒再推：网页 ↔ 笔记来回点并成一条（同 setTitle）
    if (r.ok) flushSoon(d);
    return r;
  },
  showCard: async (cardId) => showCard(d, cardId, await tabContext(d)),
  // 放弃撞号那张：被拒那条剩下的（别的卡的部分）和扣着的条目放出来，推一次（同 setSkip，零 LeetCode 请求）
  resolveIdTaken: async (cardId, action) => {
    // 「重新建一张」建的是新卡，钉在当前标签页上（同 createCard）
    const r = await resolveIdTaken(await cardDepsFor(d), cardId, action, await tabContext(d));
    if (r.ok) void flushNow(d).then(() => notifyPanel(chrome.runtime));
    return r;
  },

  setSkip: async (cardId: string, skip: boolean) => {
    const entry = (await allLibrary(d)).find((e) => e.cardId === cardId);
    if (!entry) {
      console.log(`[kerno] 跳过没做成：题库索引里找不到 ${cardId}`);
      return;
    }
    const { skip: _s, ...rest } = entry;
    await putLibrary(d, [skip ? { ...rest, skip: true } : rest]);
    await commitCapture(d, {
      records: [],
      events: [],
      advances: [],
      entry: {
        opId: `op-${crypto.randomUUID()}`,
        writerId: await getWriterId(d),
        ops: [{ kind: "review", cardId, review: !skip }],
        status: "pending",
        attempts: 0,
        nextAttemptAt: null,
        lastError: null,
        createdAt: now(),
      },
    });
    void flushNow(d).then(() => notifyPanel(chrome.runtime));
  },

  setNextDue: async (cardId: string, days: number) => {
    // 每条失败路径都要出声。这两个 return 原先是静默的 —— 真机上「点药丸没反应」
    // 查了半天，而仓库里一条 ScheduleRebased 都没有，日志里也什么都没有。
    // 这个项目在「静默失败」上栽过不止一次（syncLibrary 被 import 而从未调用、
    // creditCompletion 压根没进 pipeline），每次都只能靠 grep 产物包发现。
    const policy = await getKv<Policy>(d, "policy");
    if (!policy) {
      console.log("[kerno] 改期没做成：还没连上仓库，没有规则就没有「档」这回事");
      return;
    }
    const entry = (await allLibrary(d)).find((e) => e.cardId === cardId);
    if (!entry) {
      console.log(`[kerno] 改期没做成：题库索引里找不到 ${cardId} 这张卡片`);
      return;
    }
    const writerId = await getWriterId(d);
    const { schedule, event } = reschedule({
      schedule: entry.schedule,
      days,
      now: now(),
      timezone: policy.timezone,
      policyVersion: policy.policyVersion,
      writerId,
      eventId: `evt-${crypto.randomUUID()}`,
    });
    await commitCapture(d, {
      records: [],
      events: [],
      advances: [],
      entry: {
        opId: `op-${crypto.randomUUID()}`,
        writerId,
        ops: [
          {
            kind: "reschedule",
            cardId,
            ...(entry.lc ? { problemId: entry.lc.problemId, slug: entry.lc.slug } : {}),
            schedule,
            event: { ...event, cardId, ...(entry.lc ? { problemId: entry.lc.problemId } : {}) },
          },
        ],
        status: "pending",
        attempts: 0,
        nextAttemptAt: null,
        lastError: null,
        createdAt: now(),
      },
    });
    // 本地索引当场写回，否则面板上那颗药丸要等 commit 落地、HEAD 变化、索引重读
    // 才会跟着动 —— 中间这段时间它显示的是旧档。
    await putLibrary(d, [{ ...entry, schedule }]);
    console.log(`[kerno] 改期 -> ${cardId} ${entry.schedule.dueAt ?? "未排"} → ${schedule.dueAt}（${days} 天）`);
    // 改期会让这道题进出「今天」那屏的队列，所以走和改设置同一条路
    await applyAndRebuild(d);
  },
  previewPolicy: async (params) => {
    const policy = await getKv<Policy>(d, "policy");
    if (!policy) return { ok: false, reason: t("bg.noPolicy") };
    return previewPolicy({ policy, dailyCap: await dailyCapOf(d) }, params);
  },
  applyPolicy: async (params) => {
    const current = await getKv<Policy>(d, "policy");
    const writerId = await getWriterId(d);
    const { policy, event, dailyCap } = await applyPolicy(
      current ? { policy: current, dailyCap: await dailyCapOf(d) } : null,
      params,
      { eventId: `evt-${crypto.randomUUID()}`, now: now(), writerId },
    );
    await applySettings(d, policy, event, dailyCap, writerId);
    // 方式变了：切入开一轮（今天开始），切出停掉当前轮；今天的复习项来源跟着变
    if (policy.method === "round") await ensureRound(await roundDepsFor(d));
    else await stopRound({ ...(await roundDepsFor(d)) });
    await applyAndRebuild(d);
    return { ok: true, policyVersion: policy.policyVersion };
  },
});

/** 建卡 / 改卡要的环境：写入者、cardId 里的时刻按规则的时区（还没连上用本机的） */
async function cardDepsFor(d: KernoDb): Promise<CardDeps> {
  const policy = await getKv<Policy>(d, "policy");
  return {
    db: d,
    now,
    writerId: await getWriterId(d),
    newId: (prefix: string) => `${prefix}-${crypto.randomUUID()}`,
    timezone: policy?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}

/** 钉卡的上下文：当前标签页的地址 + 它上面「本题」那张卡（手动 tab 记的是它，同 setTab） */
async function tabContext(d: KernoDb): Promise<TabContext> {
  const card = await currentCard(d);
  return { url: card?.url ?? null, cardId: asShown(card)?.cardId ?? null };
}

/** 面板状态在 state.ts 里算；这里只把三样环境依赖交给它。 */
const stateOf = (d: KernoDb) =>
  panelState(d, {
    now,
    fallbackTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    currentCard: () => currentCard(d),
    // **纯本地**：面板每一次重画都会走这里，挂网络就是「切 tab 不丝滑」
    loadRecap: (cardId) => cachedRecap(d, cardId),
  });

/**
 * 没读过的卡读一次（spec §10，recapFill.fillRecapOnce）：单飞、每张卡 10 分钟最多试一次、没读到就整条停 10 分钟、
 * 断网 / 没授权不发；读的就是 refreshShownRecap 那条（refreshRecap + 同一个 GitHub 客户端），ref 钉在 syncedHead。
 * 一次读 = 恰好 1 个请求（不读图）；旧 ref 上 404 不缓存，这张卡等它自己的 10 分钟窗口再试。
 * 读到了（缓存满了）才推一声：面板重画成正文，另存着要接进去的那段也在那一下并进草稿（state.ts）。
 */
function kickRecapFill(d: KernoDb, cardId: string): void {
  void fillRecapOnce(
    {
      db: d,
      now,
      online: () => globalThis.navigator?.onLine !== false,
      // 不带 readBinary：这条路一次只发 1 个请求（card.md）。图留给面板上那张卡原来的刷新
      // （tick 开头、打开面板的 refreshShownRecap、HEAD 变了的 pollRemote —— 都按带 readBinary 的 contentDeps 读缺的图）。
      // cacheMissing false：旧 syncedHead 上 404 不记成「还没写」（同步途中，见 content.ts）
      read: (id, ref) => {
        const { readBinary: _images, ...deps } = contentDeps(d, id);
        return refreshRecap({ ...deps, cacheMissing: false }, ref);
      },
    },
    cardId,
  )
    .then((filled) => (filled ? notifyPanel(chrome.runtime) : undefined))
    .catch((err: unknown) => console.log("[kerno] 读没缓存的卡失败:", String(err)));
}

/**
 * 读题解要的那一套：钉一个 HEAD，contents 接口一个请求拿齐 sha 和内容。
 * 整棵树那条路（treeEntries）留给题库索引 —— 它要的就是整棵树。
 */
const contentDeps = (d: KernoDb, cardId: string) => {
  const git = gitFor(d, now);
  return {
    db: d,
    cardId,
    head: () => git.getHead(),
    readOne: (ref: string, path: string) => git.readOne(ref, path),
    readBinary: (ref: string, path: string) => git.readBinary(ref, path),
    now,
  };
};

/**
 * 改完设置的共同后半段：重建当天计划 → 新 revision → 推上去（§7、§7.1）。
 *
 * 七条设置路由共用它。复制到第七遍的那天就会有一条忘了重建，表现为
 * 「改了设置要等明天才生效」。
 */
const applyAndRebuild = async (d: KernoDb): Promise<void> => {
  // 轮次方式下改了范围：单子先按新范围重排（ensureRound 里），再重建今天
  await ensureRound(await roundDepsFor(d));
  const deps = await planDepsFor(d);
  await applySettingChange({
    rebuild: () => rebuildToday(deps),
    flush: () => flushSoon(d),
  });
};




/**
 * 同一时刻只允许一次推送在飞。面板打开、扩展重载、心跳、采集结束会同时想推，
 * 而它们推的是同一个分支 —— 并发只会让后到的那个撞上 422 not a fast forward。
 * §10.2 的「单个账号/仓库串行写」指的就是这个。
 */
let flushing: Promise<void> | null = null;

/**
 * 改设置、拖排序这类「连着点好几下」的操作：停手 5 秒再推一次（2026-12-03 真机：验收时一分钟里
 * 连点十几下，推了 10 个「今天的计划第 N 版」commit）。outbox 里同一份计划的新版会取代旧版
 * （db.ts soloPlanIdOf），所以停手后只推最后那一份。service worker 被回收、计时器没跑到也不丢：
 * 条目在 outbox 里，下次心跳照推。
 */
const SETTLE_MS = 5000;
let settleTimer: ReturnType<typeof setTimeout> | null = null;
function flushSoon(d: KernoDb): void {
  if (settleTimer) clearTimeout(settleTimer);
  settleTimer = setTimeout(() => {
    settleTimer = null;
    void flushNow(d).then(() => notifyPanel(chrome.runtime));
  }, SETTLE_MS);
}

function flushNow(d: KernoDb): Promise<void> {
  flushing ??= doFlush(d).finally(() => {
    flushing = null;
  });
  return flushing;
}


/** 只把 outbox 推出去，不采集。连接之后要立刻让仓库里看得见变化，就走这条。 */
async function doFlush(d: KernoDb): Promise<void> {
  const policy = await getKv<Policy>(d, "policy");
  if (!policy) return;
  const tally = await flush({
    db: d,
    git: gitFor(d, now),
    now,
    timezone: policy.timezone,
    today: activityDay(now(), policy.timezone),
  });
  console.log("[kerno] flush ->", { ...tally, refused: tally.refused.map((r) => r.cardId) });
  // 建卡撞号被拒的正文留进草稿（推不上去的那条是唯一一份）
  if (tally.refused.length > 0) await keepRefusedText(d, tally.refused, now());
  // 新卡的 meta 刚推上去：本地题库回填它的 blob sha，下次同步不用为它们再读一遍 meta
  if (tally.pushedMetas.length > 0) await backfillPushedMetaShas(d, tally.pushedMetas);
  // 队列清空过一次才算「同步过」。没推成任何东西时不动这个时刻 ——
  // 否则面板会在一次失败之后显示「已同步 · 刚刚」。
  if (tally.synced > 0) await setKv(d, "lastSyncedAt", now());

  // 刚推上去的那几份题解：**缓存当场写回 + 草稿清掉**。
  //
  // 「当场写回」不写的话，草稿一清面板就回头读缓存，而缓存里还是改之前那份 ——
  // 真机上见过：「存成功了，但 Chrome 上显示的还是旧内容」。刚推上去的是什么
  // 我们明明知道。`recapSha` 留 null：下一次刷新照样重读一遍兜底。
  //
  // 为什么是「这一次推的」而不是「扫一遍 outbox 找 synced」：synced 条目
  // **从来不清**，扫历史会把一道题存过一次之后的**每一个新草稿**都当成
  // 「已经推上去了」删掉 —— 真机上的表现是「点编辑，框框马上跑了」，
  // 而且会拿那条老 op 的文本把缓存退回旧版。
  for (const r of tally.pushedRecaps) {
    await setKv(d, recapKey(r.cardId), {
      cardId: r.cardId,
      recap: r.text,
      recapSha: null,
      readAt: now(),
    });
    // 只清「内容和刚推上去那份一致」的草稿。推完之后新建（或接着写）的草稿
    // 一个字不动（47eb013 修的是扫历史那一半，这是另一半）。
    const draft = await getDraft(d, r.cardId);
    if (draft && draft.text === r.text) {
      await clearDraft(d, r.cardId);
      await setKv(d, "editing", null);
      console.log(`[kerno] 题解已同步，草稿清掉 -> ${r.cardId}`);
    }
  }
  // 开着的 GitHub 页面不会自己刷新 —— 推上去了那一页还是旧的。
  // 只刷正好在看这几个文件的 blob 页，编辑页绝不碰（见 githubTabs.ts）。
  if (tally.pushedRecaps.length > 0) {
    try {
      const repo = await getRepo(d);
      if (repo) {
        const tabs = await chrome.tabs.query({ url: "https://github.com/*" });
        const ids = tabsToReload(
          tabs,
          repo,
          tally.pushedRecaps.map((r) => cardRecapPath(r.cardId)),
        );
        for (const id of ids) await chrome.tabs.reload(id);
        if (ids.length > 0) console.log(`[kerno] 推完刷新了 ${ids.length} 个 GitHub 标签页`);
      }
    } catch (err) {
      console.log("[kerno] 刷新 GitHub 标签页失败:", String(err));
    }
  }
  for (const e of await d.getAll("outbox")) {
    if (e.lastError) console.log("[kerno] outbox", e.opId, e.status, e.lastError);
  }
}

/** 面板显示着的那张卡 —— 和 state.ts 同一笔账（shownProblem + cardIds.shownCardId）。纯本地 */
async function shownCard(d: KernoDb): Promise<string | null> {
  const card = await currentCard(d);
  const last = readShown(await getKv<unknown>(d, "lastProblem"));
  const cur = shownProblem(asShown(card), lastUnlessNewPage(card, last), await heldCard(d, card?.url ?? null, last));
  return cur ? shownCardId(d, cur) : null;
}

/** 导入：题库里有的这几篇入 outbox（一个 commit），推送走原来的 flush */
async function queueRecapImport(
  d: KernoDb,
  items: Array<{ problemId: number; slug: string; text: string }>,
  /** 导入时同一次还要排笔记卡：由调用方排完一起推（false） */
  flush = true,
  /** 跟这条 outbox 同一个事务落盘的 kv（drain：等待队列摘掉写进去的那几篇） */
  kv?: Record<string, unknown>,
): Promise<void> {
  const cardIdOf = await cardIdResolver(d);
  const withIds = items.map((i) => ({ ...i, cardId: cardIdOf(i.problemId, i.slug) ?? cardIdFor(i.problemId, i.slug) }));
  await commitCapture(d, {
    records: [],
    events: [],
    advances: [],
    entry: {
      opId: `op-${crypto.randomUUID()}`,
      writerId: await getWriterId(d),
      ops: [{ kind: "recapImport", items: withIds }],
      status: "pending",
      attempts: 0,
      nextAttemptAt: null,
      lastError: null,
      createdAt: now(),
    },
    kv,
  });
  if (flush) void flushNow(d).then(() => notifyPanel(chrome.runtime));
}

/** 等题库补到再写的导入（新用户刚连上时题库是空的） */
const PENDING_KEY = "importPending";
/** 引导里「有以前的笔记吗？」：done = 导过或点了跳过 */
const IMPORT_OFFER_KEY = "importOffer";

/** 本机已存的 LeetCode 题目清单：题号 → slug。只读本机（不拉、零请求）；没有或是空的 → null */
async function catalogSlugs(d: KernoDb): Promise<CatalogSlugs> {
  const c = await getKv<{ items?: Array<{ id: number; slug: string }> }>(d, LC_KV.catalog);
  const items = Array.isArray(c?.items) ? c.items : [];
  return items.length > 0 ? new Map(items.map((i) => [i.id, i.slug])) : null;
}

/**
 * 题库刚更新：等待队列按规则再认一遍（题库 + 本机题目清单，零请求）。
 * 队列的更新和写进去的那条 outbox 在**同一个事务**里（fix round 3）：中途断了，下次 drain 不会再建一遍。
 */
async function drainImportQueue(d: KernoDb): Promise<void> {
  const pending = (await getKv<PendingRecap[]>(d, PENDING_KEY)) ?? [];
  if (pending.length === 0) return;
  const library = await allLibrary(d);
  const known = new Map(lcEntries(library).map((e) => [e.lc.problemId, e.lc.slug]));
  // 题号到了也要题名对得上才写进题卡；认定不是那题的建成笔记（不写错卡，也不丢字）
  const { items, notes, rest } = drainPending(pending, known, await catalogSlugs(d));
  if (items.length === 0 && notes.length === 0) return;
  // 同 importRecaps 的 noteTitles 去重，但要正文也一字不差才算「已经建过」（本机阅读缓存里那份）：
  // 只同标题的是另一篇，丢了就是丢字
  const fresh: typeof notes = [];
  for (const n of notes) {
    const same = library.filter((e) => e.kind === "note" && e.title === n.title);
    let dup = false;
    for (const e of same) if ((await cachedRecap(d, e.cardId)).recap === n.text) dup = true;
    if (!dup) fresh.push(n);
  }
  console.log(`[kerno] 导入队列 -> 写 ${items.length} 篇、建笔记 ${fresh.length} 张（已有 ${notes.length - fresh.length}），还等 ${rest.length} 篇`);
  // 队列此刻该剩下的：还等的 + 还没建成的笔记
  const keep = (made: ReadonlySet<number>): Record<string, unknown> => ({
    [PENDING_KEY]: [...rest, ...fresh.filter((_, i) => !made.has(i)).map((n) => n.from)],
  });
  if (items.length > 0) await queueRecapImport(d, items, false, keep(new Set()));
  const made = fresh.length > 0 ? await importNoteCards(await cardDepsFor(d), fresh, { kvAfter: keep }) : 0;
  // 没有哪条 outbox 带着它落盘（只摘掉了已有的笔记）：没有要推的，单写一次不会重复建
  if (items.length === 0 && made === 0) await setKv(d, PENDING_KEY, keep(new Set())[PENDING_KEY]);
  void flushNow(d).then(() => notifyPanel(chrome.runtime));
}

/**
 * 把题库索引和题单刷到 `head` 这个提交。心跳和轮询共用。
 *
 * 用调用方已经拿到的那个 HEAD，不再问一次 —— 否则两次调用之间仓库又变了，
 * 索引和题单会落在两个不同的提交上。
 */
async function syncLibraryAt(d: KernoDb, head: string): Promise<{ changed: boolean }> {
  const git = gitFor(d, now);
  const lib = makeLibraryClient({
    repo: () => requireRepo(d),
    token: tokenProvider(d, now),
  });
  const libraryDeps = {
    db: d,
    head: async () => head,
    tree: (sha: string) => git.treeEntries(sha),
    readMetas: (sha: string, paths: string[]) => lib.readMetas(sha, paths),
  };
  // 第一次读（这台电脑上还没读完过一次）才报进度：面板据此画「正在导入你的笔记 x / y」
  const firstTime = (await getKv<string>(d, "syncedHead")) === null;
  const r = await syncLibrary({
    ...libraryDeps,
    onProgress: firstTime
      ? async (done, total) => {
          await setKv(d, LIBRARY_PROGRESS_KEY, { done, total });
          await notifyPanel(chrome.runtime);
        }
      : undefined,
  });
  // 题单和题库一起刷：范围筛选和主线题单都等它，而它只有几个文件，
  // SHA 没变时是 0 个请求。
  const l = await syncLists(libraryDeps);
  // 另一台改了属性排列（scopeRows 等）：journey.json 的 sha 变了才读，没变零请求
  await syncJourney(libraryDeps).catch((err: unknown) => console.log("[kerno] 拉 journey.json 失败:", String(err)));
  // 只放了 card.md 的 cards/<id>/ 文件夹：补 meta（spec §13、core-generic §8；一次最多 10 份、一个请求）
  const seeded = await seedOrphanCards({
    ...libraryDeps,
    now,
    writerId: await getWriterId(d),
    newId: (prefix: string) => `${prefix}-${crypto.randomUUID()}`,
  });
  // 笔记 / 网页卡片：先按已推的日计划推算自动升级（§6），再看 card.md 改没改（§3）。
  // 树是上面那一棵（按 commit 缓存），不另发请求；日计划按 sha 增量读，平时一天一份
  const tree = await git.treeEntries(head);
  const policyNow = await getKv<Policy>(d, "policy");
  if (policyNow) {
    const today = activityDay(now(), policyNow.timezone);
    const days = await syncPlanDays({ db: d, head, tree, readMetas: libraryDeps.readMetas, today });
    await projectNoteSchedules(d, { today, tree, days });
  }
  const notes = await recordNoteEdits({
    db: d,
    tree,
    now,
    writerId: await getWriterId(d),
    newId: (prefix: string) => `${prefix}-${crypto.randomUUID()}`,
  });
  // 两样都读完了才记下这个 HEAD：中途失败就下次重来，
  // 记早了会把一次半成品当成「这个提交已经读过了」。
  await setKv(d, "syncedHead", head);
  if (firstTime) {
    await setKv(d, LIBRARY_PROGRESS_KEY, null);
    await notifyPanel(chrome.runtime); // 导入完了：面板从「正在导入」换到设置页
  }
  console.log("[kerno] library ->", r, "lists ->", l, "head ->", head.slice(0, 7));
  if (r.read > 0) await drainImportQueue(d);
  // 真读了东西 = 有 meta 或题单的 blob SHA 变了；面板要据此决定重不重画
  return { changed: r.read > 0 || l.read > 0 || seeded.seeded > 0 || notes.edits > 0 };
}

/** 来源的最小间隔（秒）。心跳是 5 分钟，面板打开、切回来都想顺手采一次 —— 一分钟一次足够新 */
const MIN_CAPTURE_GAP = 60;
// 心跳里的来源（注册表里有 job 的，现在只有 LeetCode）：间隔闸和下面的 runSources 用同一份
const SOURCES = jobSources(ADAPTERS);
const tickGate = makeTickGate(now, gateSources(SOURCES, MIN_CAPTURE_GAP));

/** 所有触发源都走这里：同一时刻只跑一轮，每个来源的活受它的最小间隔限制（见 tickGate）。 */
function tick(reason: string): Promise<void> {
  return tickGate.run(reason, (capture) => tickBody(reason, capture));
}

async function tickBody(reason: string, capture: ReadonlySet<string>): Promise<void> {
  const d = await db();
  setLang(await currentLang(d));
  if (!(await getTokens(d))) return; // 没授权就什么都不做
  const policy = await getKv<Policy>(d, "policy");
  if (!policy) return; // 没连接过
  const epoch = await getKv<UnixSeconds>(d, "captureEpochStartedAt");
  // 跨了午夜：笔记的自动升级按新的一天再推一次（纯本地，一天一次）
  await projectOncePerDay(d, now());
  // 编辑属性的草稿停了 3 秒还没交（worker 被杀、计时没了）：现在交，这次心跳一起推
  if (await attrDraftDue(d, now())) await serial(async () => commitAttrDraft(d, await getWriterId(d), now()));

  // 面板上那道题的题解：**排在 tick 的最前面。**
  //
  // 原先它排在采集、题库整棵树、公司回填 40 道后面，于是「多久看得见」由最慢
  // 那条决定。秒级的那条路现在是 pollRemote（面板开着时），而这一段是
  // 面板关着时的兜底 —— 兜底也没有理由排在队尾。
  //
  // 放在授权 / 连接那两道闸之后：没授权时这一请求必败，白跑一趟。
  // **问的是和渲染同一个函数**（shownProblem）—— 只看当前标签页的话，人一开
  // GitHub 就再也不刷，而那恰恰是「在 GitHub 上改完想切回来看看」的场景。
  try {
    const cardId = await shownCard(d);
    if (cardId) await refreshRecap(contentDeps(d, cardId));
  } catch (err) {
    console.log("[kerno] 题解刷新失败:", String(err));
  }

  const git = gitFor(d, now);
  // 仓库还是旧格式（flush 认出来、记了旗子）：推不上去，就别为它打 LeetCode。
  // 面板那句「仓库还是旧格式，先搬家」来自被挡住的那条 outbox（reasonFor）。
  const legacy = await legacyBlocked(d);
  if (legacy) console.log("[kerno] 仓库还是旧格式：这一轮不采集、不回填");
  // 设置页的来源开关关着（LeetCode：采集、公司回填、回溯一个都不跑 —— 不发任何 LeetCode 请求）。
  // 读在这里、在索引同步之前，和拆分前读 lcEnabled 的位置一样
  const enabled = new Map<string, boolean>();
  for (const a of SOURCES) {
    const on = (await a.enabled?.(hostFor(d, a))) ?? true;
    enabled.set(a.platform, on);
    if (!on) console.log(`[kerno] ${a.displayName} 关着：这一轮不打 ${a.displayName}`);
  }
  // 题库索引与题单**先于采集**（2026-12-02 真机：连上之后设置页一片灰、笔记页空着——
  // 首轮采集要翻好几分钟，索引排在它后面）。这一段只读不写，放前面不影响采集。
  //
  // 题库索引与题单：一次 tree（实测 975ms）拿全部 blob SHA，只重读变了的那几个。
  // 全量逐个读 blob 是 78 秒 / 414 个请求 —— 那不能挂在任何用户动作上。
  //
  // 守门的是 **HEAD 有没有变**，而不是「这次是什么理由触发的」。
  // 原先按理由挡（只在 alarm / connect / startup 刷），后果是：往仓库里加一份
  // 题单之后重载扩展、打开面板，什么都不会发生 —— reason 是 "panel"，
  // 而重载扩展不触发 onStartup，于是要等到五分钟后的那次心跳。
  // 按 HEAD 挡便宜得多：没变就只花一个 getHead 请求。
  const haveLibrary = (await libraryCount(d)) > 0;
  const syncedHead = await getKv<string>(d, "syncedHead");
  let head: string | null = null;
  try {
    head = await git.getHead();
  } catch (err) {
    console.log("[kerno] 读 HEAD 失败:", String(err));
  }
  // 旧格式旗子：HEAD 变了（多半是搬完家推上来了）就放开，下面的 flush 按新树再判。
  // 用的是上面这一个 getHead，不多发请求。
  if (head !== null) await resumeIfHeadMoved(d, head);
  if (head !== null && (!haveLibrary || head !== syncedHead)) {
    try {
      await syncLibraryAt(d, head);
    } catch (err) {
      // 索引刷不动不该挡住同步 —— 队列里可能正压着一条完成事件。
      console.log("[kerno] library 同步失败:", String(err));
    }
  }
  // 筛选跟着卡走：勾着的值没卡在用了就去掉（零请求）
  try {
    if (await dropUnusedScopeTags(d)) await applyAndRebuild(d);
  } catch (err) {
    console.log("[kerno] 筛选清理失败:", String(err));
  }

  // 来源的活（spec 2026-12-03-kerno-adapters-pipeline §6）：LeetCode 的采集 → 标签回填 → 难度清单 → 回溯，
  // 条件照抄原来这里的第 9–12 步（platforms/leetcode/jobs.ts）。放在索引同步之后：刚读进来的那批要先算数。
  // 某个来源抛错只停它自己，下面的核心和 flush 照常；错留到最后再抛（见函数末尾）。
  const sourceErrors = await runSources(
    SOURCES.map((adapter) => ({
        adapter,
        enabled: enabled.get(adapter.platform) ?? true,
        capture: capture.has(adapter.platform),
        local: hostFor(d, adapter),
        host: async () =>
          hostFor(d, adapter, {
            now,
            newId: (p) => `${p}-${crypto.randomUUID()}`,
            // 到 intake 时才取：只跑难度清单的一轮不该让 writerId 第一次落盘（拆分前清单的 host 不带它）
            writerId: () => getWriterId(d),
            sleep: (ms) => new Promise((ok) => setTimeout(ok, ms)),
            // 读哪份 meta：采集按 LeetCode 那一条规则（spec 2026-12-03 §5）算好 cardId 传进来 ——
            // slug 改过名的题读题库里的老文件夹。这里不再自己算，免得两处算出不同的文件夹
            readMeta: async (cardId) => {
              const head = await git.getHead();
              const path = cardMetaPath(cardId);
              const got = await git.readPaths(head, [path]);
              const raw = got[path];
              return decodeMeta(raw);
            },
            classify: {
              policy,
              captureEpochStartedAt: epoch,
              // 轮次方式下当前 active 的轮：本轮没做的题一 AC 就算
              round: policy.method === "round" ? await activeRound(d) : null,
            },
          }),
    })),
    { reason, legacy },
  );

  // 轮次方式：上一轮昨天或更早做完了就开下一轮 —— 得在排今天的计划之前。纯本地。
  await ensureRound(await roundDepsFor(d));
  // 保证今天有一份计划。纯本地：planToday 不读网络。
  await ensureTodayPlan(await planDepsFor(d));

  await flushNow(d);

  // 面板只在打开时和发完消息后拉状态，而 getState 不等 tick —— 所以 tick 里
  // 发生的一切（采集、题库刷新、公司回填）都要等下一次打开才看得见。
  // 推一声「变了」，让它自己来拉。
  await notifyPanel(chrome.runtime);

  // 来源的错留到这里才抛：核心、flush、推面板都做完了，router 照旧回 {error}（「重试」点下去要看得见失败，
  // panel/main.ts 的 main.bgError）。拆分前采集一抛整轮就抛，各触发源对 tick 拒绝的处理照旧（spec §6）
  if (sourceErrors.length > 0) throw sourceErrors[0];
}

async function applySettings(
  d: KernoDb,
  policy: Policy,
  event: PolicyActivated,
  dailyCap: number,
  writerId: string,
): Promise<void> {
  const existing = await getKv<Journey>(d, "journey");
  const journey: Journey = {
    // 别的键原样留着（scopeRows 等）：这里只更新连接 / 规则那几项
    ...(existing ?? {}),
    schemaVersion: existing?.schemaVersion ?? 1,
    domain: typeof existing?.domain === "string" ? existing.domain : "cards",
    contentRoot: existing?.contentRoot ?? "cards",
    createdAt: existing?.createdAt ?? new Date(now() * 1000).toISOString(),
    activeWriterId: writerId,
    captureEpochStartedAt: (await getKv<UnixSeconds>(d, "captureEpochStartedAt")) ?? now(),
    currentPolicyVersion: policy.policyVersion,
  };
  // 同一事务：策略 + 事件 + outbox（§5.3 a）。
  await commitCapture(d, {
    records: [],
    events: [],
    advances: [],
    entry: {
      opId: `op-${crypto.randomUUID()}`,
      writerId,
      // 只带连接 / 规则那几个键：带整份会拿本机旧的 scopeRows 盖掉另一台刚写的
      ops: [{ kind: "connect", journey: connectJourneyKeys(journey), policy, event }],
      status: "pending",
      attempts: 0,
      nextAttemptAt: null,
      lastError: null,
      createdAt: now(),
    },
  });
  await setKv(d, "policy", policy);
  await setKv(d, "dailyCap", dailyCap);
  await setKv(d, "journey", journey);
}

/**
 * 当前标签页是哪张卡（spec 2026-12-03-kerno-generic-ui §3.1，background/currentCard.ts）。拿不到 URL 就当作没有，不猜。
 * 读别的网页的 URL / 标题靠 manifest 的 `tabs` 权限。纯本地。
 */
async function currentCard(d: KernoDb): Promise<CurrentCard | null> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const card = await currentCardOf(d, tab);
  // 记下来：切到别的标签页之后，「本题」还要继续显示这一道（见 activeProblem.tabFor）。
  // 只记进「笔记」那一屏的卡（有 cardId 的，asShown）；形状是 ShownCard，旧行由 readShown 照读
  const shown = asShown(card);
  // 编辑着别的卡时不改写（spec §10「正在编辑的卡切标签页不收起」）：编辑器关上之后退回的「上一张」
  // 还是编辑前的那张，不是编辑期间路过的哪一页；编辑的就是这张卡时照写
  if (shown) {
    const editing = await getKv<{ cardId: string }>(d, "editing");
    if (!editing || editing.cardId === shown.cardId) await setKv(d, "lastProblem", shown);
  }
  return card;
}

/**
 * 排计划 / 重建计划要的那一套：时区、额度、模式、范围、题单。
 *
 * 时区和规则版本跟着已启用的规则走，不另起一套默认值。范围和题单在这里取 ——
 * library.ts 和 queue.ts 负责排，不负责决定范围。
 */
/** 加入今天 / 拖拽排序要的那一套：版本快照里的设置和排计划取的是同一份。 */
async function todayDepsFor(d: KernoDb): Promise<TodayDeps> {
  const p = await planDepsFor(d);
  return {
    db: d,
    today: p.today,
    now,
    writerId: p.writerId,
    newId: p.newId,
    ctx: {
      createdAt: now(),
      timezone: p.timezone,
      policyVersion: p.policyVersion,
      roundRef: p.round?.roundId ?? null,
      settings: {
        mode: p.mode,
        reviewLimit: p.limits.reviewLimit,
        newGoal: p.limits.newGoal,
        scope: p.scope,
        mainListId: p.mainListId,
      },
    },
  };
}

/** 开 / 停 / 重开轮次要的那一套。时区、范围、规则版本和排计划取的是同一份。 */
async function roundDepsFor(d: KernoDb): Promise<RoundDeps> {
  const p = await planDepsFor(d);
  const policy = await getKv<Policy>(d, "policy");
  return {
    db: d,
    method: policy?.method ?? "interval",
    today: p.today,
    timezone: p.timezone,
    policyVersion: p.policyVersion,
    scope: p.scope,
    listMembers: p.listMembers,
    reviewPlatforms: p.reviewPlatforms,
    now,
    writerId: p.writerId,
    newId: p.newId,
  };
}

async function planDepsFor(d: KernoDb): Promise<RebuildDeps> {
  const policy = await getKv<Policy>(d, "policy");
  const tz = policy?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const scope = await currentScope(d);
  return {
    db: d,
    today: activityDay(now(), tz),
    timezone: tz,
    policyVersion: policy?.policyVersion ?? "",
    limits: {
      reviewLimit: await dailyCapOf(d),
      newGoal: (await getKv<number>(d, "newGoal")) ?? 0,
    },
    mode: (await getKv<PracticeMode>(d, "practiceMode")) ?? "review",
    scope,
    listMembers: await listMembersFor(d, scope),
    reviewPlatforms: await reviewPlatformsOf(d),
    mainList: await mainListItems(d),
    mainListId: await mainListIdOf(d),
    // 轮次方式下当天的复习项从这一轮取；阶梯方式不读它
    round: policy?.method === "round" ? await activeRound(d) : null,
    now,
    writerId: await getWriterId(d),
    newId: (prefix) => `${prefix}-${crypto.randomUUID()}`,
  };
}

