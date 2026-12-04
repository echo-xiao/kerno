import { LC_KV } from "../platforms/leetcode/keys.js";
import { difficultyOf, valuesOf } from "../practice/attrs.js";
import { DIFFICULTY_ATTR } from "../domain/attrNames.js";
import { attrsOf } from "../practice/queueView.js";
import { platformNamesOf } from "../practice/platformLabel.js";
import { listsByCard } from "./queue.js";
import { LIBRARY_PROGRESS_KEY } from "./library.js";
import { CONFIG } from "../config.js";
import { backfillState } from "../platforms/leetcode/history.js";
import { lcEnabled } from "../platforms/leetcode/switch.js";
import { lcHost } from "./sourceHost.js";
import { backfillLabel, backfillPausedNote } from "./backfillLabel.js";
import { asShown, lastUnlessNewPage, normalizeManual, readShown, shownProblem, tabFor, type ShownCard } from "./activeProblem.js";
import type { CurrentCard } from "./currentCard.js";
import { getDraft, getNewDraft } from "./draft.js";
import { mimeOf } from "../content/imageRefs.js";
import { platformOf } from "../practice/candidates.js";
import { recentNotice } from "./notice.js";
import { imageMap } from "./images.js";
import { parseMarkdown } from "../content/markdown.js";
import { nextupWindow } from "../practice/reschedule.js";
import type { ProblemContent } from "./content.js";
import { syncStatus, type CaptureStatus, type ConnectionStatus } from "./uiState.js";
import { idTakenCards, OVERWROTE_KEY, type Overwrote } from "../sync/outbox.js";
import { todayQueue } from "./queue.js";
import { getTokens } from "./connection.js";
import { getRepo } from "./repo.js";
import { AUTH_LOST_KEY, getPendingAuth, type AuthLost } from "./auth.js";
import { LAST_PREFLIGHT_KEY, repoListing, repoSuggestion, repoWatching, type LastPreflight } from "./repos.js";
import { currentScope, listMembersFor, reviewPlatformsOf, scopeView } from "./scope.js";
import { activeRound, ROUND_KEY } from "./round.js";
import { nextRoundNumbers, roundProgress, startRound, type Round } from "../practice/round.js";
import { canonicalJson } from "../practice/policy.js";
import { activityDay, daysBetween } from "../domain/dates.js";
import { cardDir } from "../domain/paths.js";
import { lcCardIdOf } from "../platforms/leetcode/cardId.js";
import { shownCardId } from "./cardIds.js";
import { adoptNewDraft, adoptPendingAppend, heldCard, idTakenDrafts } from "./cards.js";
import { awaitingRemote } from "./recapFill.js";
import { allLibrary, getKv, libraryCount, validEventsOn, type KernoDb } from "../store/db.js";
import type { PanelState } from "../panel/view.js";
import type { CivilDate } from "../domain/types.js";
import type { LangPref } from "../i18n/index.js";
import { currentLang } from "./lang.js";
import type { Policy, UnixSeconds } from "../domain/types.js";
import type { PracticeMode } from "../practice/planToday.js";
import { dailyList } from "../practice/dailyList.js";
import { setLang, t } from "../i18n/index.js";

/**
 * 面板状态的唯一产地（数据流 §4.3：状态码到此为止）。
 *
 * 它从 index.ts 搬出来的原因是**可测性**：index.ts 是 service worker 入口，
 * 模块级就调 chrome.runtime.onInstalled，import 它直接崩，于是 2B-2 的
 * setDailyCap 那条路由一直没有单元测试。搬出来之后这个函数和调它的那些路由
 * 都能直接测。
 *
 * 两样环境依赖走参数而不是直接取：`chrome.tabs` 在测试环境里不存在，而
 * `Intl` 的本机时区会让同一个断言在不同机器上得到不同结果。
 */
export interface StateEnv {
  now: () => UnixSeconds;
  /** policy 还没有时用哪个时区。生产里是 Intl 解析出来的本机时区 */
  fallbackTimezone: string;
  /** 当前标签页是哪张卡（background/currentCard.ts）。生产里读 chrome.tabs */
  currentCard: () => Promise<CurrentCard | null>;
  /**
   * 读这道题的题解，**纯本地、零网络**（见 content.ts 的 cachedRecap）。
   * 带网络的刷新在 tick 里，不在这条路上。
   */
  loadRecap: (cardId: string) => Promise<ProblemContent>;
}

export async function dailyCapOf(d: KernoDb): Promise<number> {
  return (await getKv<number>(d, "dailyCap")) ?? 20;
}

export async function panelState(d: KernoDb, env: StateEnv): Promise<PanelState> {
  setLang(await currentLang(d));
  const policy = await getKv<Policy>(d, "policy");
  const tokens = await getTokens(d);
  const tz = policy?.timezone ?? env.fallbackTimezone;
  const today = activityDay(env.now(), tz);

  const outbox = await d.getAll("outbox");
  const lastSyncedAt = await getKv<UnixSeconds>(d, "lastSyncedAt");

  const connection = await connectionOf(d, tokens !== null, policy !== null, env.now());

  const coverage = await getKv<{ incomplete: boolean; account?: string }>(d, LC_KV.coverage);
  const lastLogin = await getKv<string>(d, LC_KV.loginState);
  const capture: CaptureStatus =
    lastLogin === "signedOut"
      ? { kind: "signedOut" }
      : lastLogin === "failure"
        ? { kind: "failure" }
        : coverage?.incomplete
          ? { kind: "incomplete", reason: t("bg.firstLookback", { days: CONFIG.lookbackDays }) }
          : { kind: "ok" };

  const card = await env.currentCard();
  // 这一页「写一条」写了一半，卡却已经有了（另一台建的同步进来了）：那份草稿接进卡的草稿、打开编辑，
  // 不然 newCard 再也不给它、它就躺在 kv 里没人看得见（fix round 1，cards.adoptNewDraft）
  if (card && card.platform === "web" && card.cardId !== null) await adoptNewDraft(d, env.now(), card.url, card.cardId);
  // 当前卡里进「笔记」那一屏的：有 cardId 的（LeetCode 题、已有卡的网页，见 activeProblem.asShown）
  const problem = asShown(card);
  // 最后看过的那道题。切到别的标签页时「本题」继续显示它 —— 你可能正要去查点东西。
  // 旧形状（{problemId, slug, title}）照读（readShown）
  const last = readShown(await getKv<unknown>(d, "lastProblem"));
  // 「显示哪道题」只有一处答案（activeProblem.shownProblem）—— 心跳里刷题解
  // 问的是同一个函数。两处各算各的那一版出过真机 bug：人在 GitHub 上改了
  // card.md，面板显示着第 33 题，而刷新那边因为当前标签页不是题目页就整段跳过。
  // 还没卡的网页不退回上一张（lastUnlessNewPage）：那一屏是「这页还没有笔记」
  // 编辑着的卡 / 钉住的卡压在当前标签页前面（cards.heldCard）：编辑器开着就不因换页收起
  let editing = await getKv<{ cardId: string }>(d, "editing");
  const shownRaw = shownProblem(problem, lastUnlessNewPage(card, last), await heldCard(d, card?.url ?? null, last));
  const shownId = shownRaw ? await shownCardId(d, shownRaw) : null;
  const shown = shownRaw && shownId !== null ? { ...shownRaw, cardId: shownId } : null;
  // 要接进这张卡、它却还没读过而另存的那段（cards.adoptPendingAppend）：缓存补上了就并进草稿、打开编辑
  if (shown && (await adoptPendingAppend(d, env.now(), shown.cardId))) editing = await getKv<{ cardId: string }>(d, "editing");
  const manual = normalizeManual(await getKv<unknown>(d, "manualTab"));

  // 今天采到的 AC：本地归档 + 本地完成事件 + 渲染用的调度投影。
  const schedules =
    (await getKv<Record<string, { stage: number; dueAt: string | null }>>(d, "schedules")) ?? {};
  const events = await validEventsOn(d, today);
  const completedIds = new Set(events.map((e) => e.problemId));
  const allRecords = await d.getAll("submissions");
  const records = allRecords.filter(
    (r) => r.accepted && r.problemId !== null && activityDay(r.submittedAt, tz) === today,
  );
  // 题库读一次：dueAt 的 cardId、分享清单的标题、轮次进度、开轮预览都用这一份
  const library = await allLibrary(d);
  // 本地「下次」缓存以 cardId 为键（收件 background/intake.ts 写的是事件的 cardId）—— 同一条规则算（spec 2026-12-03 §5）
  const cardOf = lcCardIdOf(library);
  const seen = new Set<number>();
  const todayAc = records
    .filter((r) => (seen.has(r.problemId as number) ? false : seen.add(r.problemId as number)))
    .map((r) => ({
      cardId: cardOf(r.problemId as number, r.slug),
      problemId: r.problemId as number,
      slug: r.slug,
      title: r.slug,
      difficulty: null,
      completed: completedIds.has(r.problemId as number),
      dueAt: schedules[cardOf(r.problemId as number, r.slug)]?.dueAt ?? null,
    }));

  // 分享图「今天完成」（spec 2026-12-03-kerno-onboarding-import-daily §2）：今天的完成事件（任意来源）∪
  // 今天 AC 了、没进完成事件的题；一张卡一行。标题、难度、来源取本地题库。零请求
  const languagePref = (await getKv<LangPref>(d, "language")) ?? "system";
  const lang = await currentLang(d);
  const daily = dailyList({
    records: allRecords,
    events,
    cards: new Map(
      library.map((e) => [
        e.cardId,
        {
          title: e.title,
          // 难度是属性之一：LeetCode 卡题库回填的、网页 / 笔记卡自己填的都在 attrs.难度
          difficulty: e.attrs[DIFFICULTY_ATTR]?.[0] ?? null,
          platform: platformOf(e),
          url: e.source?.url ?? null,
          problemId: e.lc?.problemId ?? null,
        },
      ]),
    ),
    cardIdOf: cardOf,
    date: today,
    tz,
    account: coverage?.account || null,
  });

  const cap = await dailyCapOf(d);

  // 轮次：进度、范围改过没有、现在开一轮会有几道。全是本地题库 + kv，不读网络。
  const method = policy?.method ?? "interval";
  const inLibrary = new Set(library.map((e) => e.cardId));
  const scopeNow = await currentScope(d);
  const current = method === "round" ? await activeRound(d) : null;
  const round = current
    ? {
        ...roundProgress(current, inLibrary),
        scopeChanged: canonicalJson(current.scope) !== canonicalJson(scopeNow),
      }
    : null;
  const roundSize = startRound({
    library, scope: scopeNow, listMembers: await listMembersFor(d, scopeNow), reviewPlatforms: await reviewPlatformsOf(d),
    number: 0, today, timezone: tz, policyVersion: "", createdAt: 0,
  }).order.length;

  return {
    tab: tabFor({ cardId: problem?.cardId ?? null, hasLast: last !== null }, manual, editing),
    // 面板拿 spec §3.1 的形状；LeetCode 的 lc 块留在后台
    currentCard: card && { cardId: card.cardId, platform: card.platform, title: card.title, url: card.url, isNew: card.isNew },
    connection,
    // 刚覆盖过远端那一版就说一句（两分钟内算「刚」）。它压过「已同步」——
    // 两件事都真，但人更需要知道的是那件。
    sync: syncStatus(outbox, lastSyncedAt, await getKv<Overwrote>(d, OVERWROTE_KEY), env.now()),
    capture,
    policy: {
      method,
      // 复制一份：CONFIG.intervals 是 readonly 元组，而面板状态要的是普通数组。
      // 以前 state() 的返回类型是 unknown，这个差别被 unknown 吃掉了。
      intervals: [...(policy?.intervals ?? CONFIG.intervals)],
      dailyCap: cap,
      timezone: tz,
      policyVersion: policy?.policyVersion ?? "",
      roundSize,
      // 切到轮次的预览「第 N 轮」：和真开出来的那一轮同一个算法
      nextRoundNumber: nextRoundNumbers((await getKv<Round>(d, ROUND_KEY)) ?? null).number,
    },
    round,
    backfill: await backfillView(d, env.now(), tz),
    leetcode: {
      on: await lcEnabled(lcHost(d)),
      account: coverage?.account ?? null,
      lastRunAt: (await getKv<UnixSeconds>(d, LC_KV.lastRunAt)) ?? null,
    },
    // policy 只由 connect 成功写出、之后不删：有它就是连上过（整屏引导只给新用户）
    connectedBefore: policy !== null,
    // 连上了、但这台电脑上题库一次都还没读完：面板整屏「正在导入你的笔记 x / y」（2026-12-02 用户）
    libraryLoading:
      policy !== null && (await getKv<string>(d, "syncedHead")) == null
        ? ((await getKv<{ done: number; total: number }>(d, LIBRARY_PROGRESS_KEY)) ?? { done: 0, total: 0 })
        : null,
    importOffer: {
      show: (await getKv<string>(d, "importOffer")) !== "done",
      queued: ((await getKv<unknown[]>(d, "importPending")) ?? []).length,
    },
    firstCapture: (await getKv<{ total: number; done: number; finished: boolean } | null>(d, LC_KV.firstCapture)) ?? null,
    // 默认白天，不跟随系统（2026-12-02 用户定）。选过「跟随系统」的照旧
    appearance: (await getKv<"system" | "light" | "dark">(d, "appearance")) ?? "light",
    language: languagePref,
    lang,
    attrSlot: (await getKv<string>(d, "attrSlot")) ?? "难度",
    attrSlotNote: (await getKv<string>(d, "attrSlotNote")) ?? "来源",
    practiceMode: (await getKv<PracticeMode>(d, "practiceMode")) ?? "review",
    newGoal: (await getKv<number>(d, "newGoal")) ?? 0,
    scope: await scopeView(d, today, tz),
    queue: await todayQueue({ db: d, today, cap, method }),
    todayAc,
    daily,
    recap: await recapState(d, env, shown, policy?.intervals ?? [...CONFIG.intervals], today),
    // 「我点了编辑」是一个**显式状态**，不再由「草稿存不存在」反推。
    //
    // 原来那条注释（「两份真相会打架，而且 worker 被杀之后那个开关就没了」）
    // 顾虑对了一半，结论错了：**把开关也落盘就不会没**。而反推的代价是
    // 「点了编辑」这个意图从来没被记下来，它被编码成一个副作用，
    // 于是四道静默的闸都能让它变成「点了没反应」。
    //
    // **shown 那道闸要留着**：editing 是 A 而面板显示的是 B 时不许开 ——
    // 否则屏幕上会出现 B 的标题配 A 的编辑框。
    // 反过来，有草稿而 editing 为空是正常的（你上次写了一半关掉了），
    // 所以这里**以草稿为准**：editorState 读不到草稿就返回 null。
    recapEditor:
      shown && editing?.cardId === shown.cardId
        ? await editorState(d, shown.cardId)
        : null,
    notice: await recentNotice(d, env.now()),
    // 还没卡的网页、笔记页又没有别的卡可显示（没钉）→「这页还没有笔记」+「写一条」（spec §3.2）
    newCard: card && card.platform === "web" && card.cardId === null && !shown
      ? { url: card.url, title: card.title, draft: await newDraftState(d, card.url) }
      : null,
    idTaken: await idTakenState(d, library),
  };
}

/** 「写一条」那份按网址存的草稿：图直接从草稿里拼 data URL（还没有卡片目录，本地图缓存按目录存不了） */
async function newDraftState(d: KernoDb, url: string): Promise<NonNullable<PanelState["newCard"]>["draft"]> {
  const draft = await getNewDraft(d, url);
  if (!draft) return null;
  const images: Record<string, string> = {};
  for (const img of draft.pendingImages) {
    const mime = mimeOf(img.path);
    if (mime) images[img.path] = `data:${mime};base64,${img.base64}`;
  }
  return { title: draft.title, text: draft.text, images };
}

/**
 * 建卡撞号要人处理的那一张（笔记页的「丢弃 / 重新建一张」）：先看隔离中的（还挡着推送），
 * 再看放弃后留下没处理的那份。一次只给一张 —— 撞号本来就罕见，两张同时出现时处理完一张再出下一张
 */
async function idTakenState(d: KernoDb, library: ReadonlyArray<{ cardId: string; title: string }>): Promise<PanelState["idTaken"]> {
  const [quarantined] = [...(await idTakenCards(d))].sort();
  if (quarantined !== undefined) {
    return { cardId: quarantined, title: library.find((e) => e.cardId === quarantined)?.title ?? quarantined, quarantined: true };
  }
  const kept = Object.entries(await idTakenDrafts(d)).sort((a, b) => a[1].at - b[1].at)[0];
  return kept ? { cardId: kept[0], title: kept[1].title, quarantined: false } : null;
}

/**
 * 连接状态的判定顺序（spec §三）：
 *
 * 1. 在授权 → authorizing（**排最前**：重新授权时 token 可能还在，但人正在输码，
 *    界面得显示那串码）
 * 2. 没 token → needsAuth（原因由 authLost 定）
 * 3. 没 repo → needsRepo
 * 4. 前置检查失败过 → failed
 * 5. 没 policy → needsConnect
 * 6. 否则 connected
 *
 * 第 1 条的「在授权」：码还活着，**或者**码死了（过期 / 被拒）而 token 不在 ——
 * 后者要显示「这串码过期了」+ 换一串码。码死了而 token 还在，那是一次放弃了的
 * 重新授权，不该挡着「已连接」（今天那屏的队列会被空态盖掉）。
 */
async function connectionOf(
  d: KernoDb,
  hasTokens: boolean,
  hasPolicy: boolean,
  now: UnixSeconds,
): Promise<ConnectionStatus> {
  const pending = await getPendingAuth(d);
  if (pending) {
    const error = pending.error ?? (pending.expiresAt <= now ? "expired" : null);
    if (error === null || !hasTokens) {
      return {
        kind: "authorizing",
        userCode: pending.userCode,
        verificationUri: pending.verificationUri,
        expiresAt: pending.expiresAt,
        interval: pending.interval,
        error,
      };
    }
  }
  if (!hasTokens) {
    return { kind: "needsAuth", reason: (await getKv<AuthLost>(d, AUTH_LOST_KEY)) ?? "never" };
  }
  const repo = await getRepo(d);
  // watching 只在真在等时出现：不等的时候状态和原来一模一样
  if (!repo) {
    const suggested = repoSuggestion(d);
    return {
      kind: "needsRepo",
      ...repoListing(d),
      ...(repoWatching(d) ? { watching: true } : {}),
      ...(suggested ? { suggested: { owner: suggested.owner, repo: suggested.repo } } : {}),
    };
  }
  const last = await getKv<LastPreflight>(d, LAST_PREFLIGHT_KEY);
  if (last && !last.ok) {
    return { kind: "failed", owner: repo.owner, repo: repo.repo, problem: last.problem, detail: last.detail };
  }
  if (!hasPolicy) return { kind: "needsConnect", owner: repo.owner, repo: repo.repo };
  return { kind: "connected", owner: repo.owner, repo: repo.repo };
}

async function editorState(d: KernoDb, cardId: string): Promise<PanelState["recapEditor"]> {
  const draft = await getDraft(d, cardId);
  if (!draft) return null;
  return {
    cardId,
    dir: cardDir(cardId),
    // 编辑区里的图也要显示得出来 —— 粘进来的已经在缓存里（saveDraft 那一步）
    images: await imageMap(d, cardDir(cardId), draft.text),
    text: draft.text,
    // 还没动过 = 刚打开。那句「草稿自动保存」说的是规矩，不是「已经存过了」
    state: draft.text === (draft.baseText ?? "") ? "fresh" : "saved",
  };
}

/**
 * 「本题」那一屏。不在题目页就是 null —— 面板那边据此画用法空态。
 *
 * 解析在这里做，面板拿到的是节点树（数据流 §4.3：业务不在面板）。
 */
async function recapState(
  d: KernoDb,
  env: StateEnv,
  problem: (ShownCard & { cardId: string }) | null,
  intervals: readonly number[],
  today: CivilDate,
): Promise<PanelState["recap"]> {
  if (!problem) return null;
  const content = await env.loadRecap(problem.cardId);
  // 按 cardId 找（spec 2026-12-03-kerno-generic-ui §3.1）。LeetCode 卡的 cardId 由 lcCardIdOf 算：题库里有同题号的卡
  // 就是它的文件夹名 —— 和原来按题号找到的是同一条
  const entry = (await allLibrary(d)).find((e) => e.cardId === problem.cardId) ?? null;
  // 当前档：**先看实际到期日**，它落在梯子上就用它；否则回落到阶段对应的那一档。
  //
  // 为什么不能只看阶段：改期**不动阶段**（那是定下来的 —— 日期是日期、阶段是阶段），
  // 所以点完「14天」之后按阶段算出来的仍然是原来那一档，按下的药丸纹丝不动 ——
  // 真机上的表现就是「点了没反应」，哪怕日期真的改了。
  //
  // 为什么不是无条件用到期日：没改过期的题，dueAt 是从**上次完成日**算的，
  // 到今天的天数通常不在梯子上（比如 3 天前完成、档位 7 天 → 还剩 4 天），
  // 那时按阶段显示才对。
  const stage = entry?.schedule.stage ?? 0;
  const byStage = intervals[Math.min(stage, intervals.length - 1)] ?? intervals[0] ?? 1;
  const dueAt = entry?.schedule.dueAt ?? null;
  const left = dueAt ? daysBetween(today, dueAt) : null;
  const currentDays = left !== null && intervals.includes(left) ? left : byStage;
  return {
    // 题库里有就是真实文件夹名；没有（还没做过的题）按题号 + slug 算 —— 改期只对题库里的生效
    cardId: entry?.cardId ?? problem.cardId,
    title: problem.title,
    // 分享卡：链接和文件名（LeetCode 照旧 `kerno-<题号>-<slug>.png`）
    url: problem.url,
    shareName: problem.lc ? `${problem.lc.problemId}-${problem.lc.slug}` : problem.cardId,
    // 分享卡页脚用。entry 上面已经读出来了 —— 零新读
    difficulty: entry ? difficultyOf(entry) : null,
    blocks: content.recap === null ? null : parseMarkdown(content.recap),
    images:
      content.recap === null
        ? {}
        : await imageMap(d, cardDir(entry?.cardId ?? problem.cardId), content.recap),
    source: content.recap,
    // 没读过、远端有 card.md（recapFill.awaitingRemote）：「正在读」，编辑禁掉 —— 不说「还没写」，
    // 也不让人从空白开始写（保存会拿空基准盖掉远端那份）。读一次的闸在 index.ts（state 之后踢 recapFill）
    empty: content.recap !== null ? null : awaitingRemote(content, entry) ? "loading" : "notWritten",
    dueAt,
    nextupDays: nextupWindow(intervals, currentDays),
    nextupCurrent: currentDays,
    // ···「跳过」↔「恢复复习」。不在题库里的题（还没做过）没有可跳的卡片
    skip: entry === null ? null : entry.skip === true,
    // 笔记页按种类画（spec §3.2）：LeetCode 照旧；网页 / 笔记有标题框、来源链接、没有下一档的胶囊
    platform: entry ? platformOf(entry) : problem.platform,
    sourceUrl: entry?.source?.url ?? null,
    // 卡片左上那个显示位要的值 + 属性面板每行的值（spec 2026-12-03-kerno-generic-ui §3.3）。
    // 难度也放进来：difficulty 只给 LeetCode 卡（分享页脚），网页 / 笔记卡自己的难度在 attrs 里
    attrs: withDifficulty(
      attrsOf(entry, entry ? (await listsByCard(d)).get(entry.cardId) : undefined, true, platformNamesOf(await getKv(d, "journey"))),
      entry ? valuesOf(entry, DIFFICULTY_ATTR) : [],
    ),
  };
}

const withDifficulty = (attrs: Record<string, string[]>, diff: string[]): Record<string, string[]> =>
  diff.length > 0 ? { ...attrs, [DIFFICULTY_ATTR]: diff } : attrs;

/** 设置页「回溯」那一行的数据：目标、已迁题数、总数、状态（进度写在它下面那行小字里）。纯本地 */
async function backfillView(d: KernoDb, now: UnixSeconds, tz: string): Promise<NonNullable<PanelState["backfill"]>> {
  const s = await backfillState(lcHost(d));
  return {
    target: s.target ?? "off",
    label: backfillLabel(s, now, tz),
    pausedNote: backfillPausedNote(s, now, tz),
    // 分子是「已在仓库里的题数」（本机 library 的条数），不是 s.archived：
    // archived 数的是提交，而总数 num_solved 数的是题
    inRepo: await libraryCount(d),
    solvedTotal: await getKv<number | null>(d, LC_KV.solvedCount),
    status: s.status,
  };
}
