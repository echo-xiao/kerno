import type { CivilDate, Tab, UnixSeconds } from "../domain/types.js";
import { COMPANY_ATTR, DIFFICULTY_ATTR, difficultyLevel } from "../domain/attrNames.js";
import { orderByKeys } from "../practice/attrs.js";
import type { CaptureStatus, ConnectionStatus, SyncStatus } from "../background/uiState.js";
import type { Block } from "../content/markdown.js";
import { countChars } from "./editor.js";
import { CONFIG } from "../config.js";
import type { QueueItem, QueueState } from "../practice/queueView.js";
import { ATTR_SLOTS } from "../practice/queueView.js";
import { platformLabel } from "../practice/platformLabel.js";
import { DEFAULT_REVIEW_PLATFORMS, type ScopeTime } from "../practice/candidates.js";
import type { PracticeMode } from "../practice/planToday.js";
import type { DailyList } from "../practice/dailyList.js";
import { setLang, t, type Lang, type LangPref } from "../i18n/index.js";

// Tab 住在 domain/types.ts：background/activeProblem 也要它，不该从 panel/ import（spec 2026-12-03-kerno-adapters-pipeline §8）
export type { Tab } from "../domain/types.js";

export interface ScopeOptionGroup<T> {
  values: T[];
  /** 每个值选下去会筛出多少题。键是值本身（题单是 listId） */
  counts: Record<string, number>;
  /**
   * 非空 = 这一维为什么没得选（「仓库里还没有公司数据」/「仓库里还没有题单」）。
   *
   * 面板**不自己编这句话**，也不自己判断空数组的含义：「筛了没匹配」和
   * 「这一维根本没数据」在界面上长得一样，区别只能由后台说出来。
   */
  reason: string | null;
}

export interface ScopeListRef {
  listId: string;
  title: string;
  /** 题单里有几道（选择题单页每行右边那个数）。旧状态里没有 */
  size?: number;
}

/** 复习范围的界面视图。后台一次给全（数据流 §5.1）。 */
export interface AttrsView {
  /** 行顺序（scopeRows + 题库里出现的其余属性）；@platform / @lists 是只读属性，难度是 "难度" */
  order: string[];
  hidden: string[];
  /** 公司 / 题型的显示名 */
  names: Record<string, string>;
  /** 属性 → 值 → 有这个值的卡（只读属性也有，编辑页只列不改） */
  values: Record<string, Record<string, string[]>>;
  /** 旧卡 / 新卡里行的顺序（拖出来的，journey.json 的 cardRows） */
  cardRows?: Record<string, string[]>;
  /** 卡 → 标题（编辑页列笔记、「＋ 添加笔记」搜索用；全本地） */
  titles: Record<string, string>;
}

export interface ScopeView {
  /** 按属性筛的已选值（键 = 属性名，如 "难度"；Scope v5 的 attrs） */
  byAttr: Record<string, string[]>;
  /** 已选的分层标签（公司 / 题型 / 用户属性那几行也走这里：公司/…、题型/…） */
  tags: string[];
  /** 已选题单。显示 title，选中值仍以 listId 为准 */
  lists: ScopeListRef[];
  time: ScopeTime;
  /** 「匹配 N 题」= 范围内的全部入库题数 */
  matched: number;
  options: {
    tags: ScopeOptionGroup<string>;
    lists: ScopeOptionGroup<ScopeListRef>;
  };
  /** 按属性名出的候选和计数（"公司"：只用 reason —— 回填进度 / 没数据；"难度"：难度那一行） */
  attrOptions: Record<string, ScopeOptionGroup<string>>;
  mainListId: string | null;
  /**
   * 属性卡「来源」（spec any-content §9）：题库里有哪些来源、勾了哪些进复习。
   * 只有一个来源时那一行不显示。旧状态里没有
   */
  /** names：journey.json 的来源改名（spec 2026-12-03-kerno-generic-ui §5）；没改过就没有 */
  platforms?: { selected: string[]; options: ScopeOptionGroup<string>; names?: Record<string, string> };
  /** 学习计划做到哪了：清单里本地已有卡片的条数。旧状态里没有 */
  mainListProgress?: { done: number };
  /** 属性卡的行 + 编辑属性页的数据（spec 2026-12-03）。旧状态里没有 → 照缺省五行 */
  attrs?: AttrsView;
  /** 题单解析错误，每份一条。界面要显示（§8.2「保留上次有效版本并显示错误」） */
  listErrors: Array<{ listId: string; text: string }>;
}

/** 后台一次给全。面板不拼装业务含义，只渲染（数据流 §5.1）。 */
export interface PanelState {
  tab: Tab;
  /** 一句一次性的话（打不开编辑器 / 远端这份变了）。见 background/notice.ts */
  notice: { text: string; bad: boolean } | null;
  /**
   * 当前标签页是哪张卡（spec 2026-12-03-kerno-generic-ui §3.1；后台 background/currentCard.ts 算好，零网络）。
   * null = 不是网页（chrome://）或 LeetCode 上不是题目页的页面。cardId null = 网页、本机还没有它的卡。
   * 网页的样子在子项目 3 Task 4 画；在那之前面板只认 LeetCode 卡（其余照旧 openProblem 空态）
   */
  currentCard: { cardId: string | null; platform: string; title: string; url: string; isNew: boolean } | null;
  connection: ConnectionStatus;
  sync: SyncStatus;
  capture: CaptureStatus;
  policy: {
    method: "interval" | "round";
    intervals: number[];
    dailyCap: number;
    timezone: string;
    policyVersion: string;
    /** 现在的范围开一轮会有几道 —— 切到轮次前的预览用（纯本地） */
    roundSize: number;
    /** 现在切到轮次会是第几轮（缺 = 旧状态，按 round.number + 1） */
    nextRoundNumber?: number;
  };
  /** 轮次方式下当前 active 那一轮的进度；阶梯方式 / 这一轮做完在等明天是 null */
  round: { number: number; done: number; total: number; missing: number; scopeChanged: boolean } | null;
  appearance: "system" | "light" | "dark";
  /** 界面语言偏好与解析结果（本机 kv，和外观一样）。可选：老夹具缺省 "system" / "zh" */
  language?: LangPref;
  lang?: Lang;
  /** 「今天」每行难度那一格显示哪个属性（··· › 属性，单选）。缺省「难度」。旧状态没有 */
  attrSlot?: string;
  /** 「笔记」卡片左上那个标签显示哪个属性。缺省「来源」 */
  attrSlotNote?: string;
  /**
   * 连上之后那张「有以前的笔记吗？」：show = 还没导过也没点跳过；queued = 本地还在等那题的卡的 LeetCode 题解篇数。
   * 可选是为了老夹具不用改（缺 = 不显示）。
   */
  importOffer?: { show: boolean; queued: number };
  /** 首轮采集「最近 3 天」的进度（pipeline 写）。设置页「回溯」下面那行小字用。null / 缺 = 没有 */
  firstCapture?: { total: number; done: number; finished: boolean } | null;
  /**
   * 连上过至少一次（kv 里有 policy —— 只有 connect 成功才写，之后不删）。
   * 整屏引导只给 false 的新用户；连上过的人授权失效 / 重连失败照旧走主界面的
   * 「去重新授权」「去设置」。缺 = false（老夹具）
   */
  connectedBefore?: boolean;
  /** 连上了、题库第一次还没读完：{ done, total }（total 0 = 还在列文件）。读完是 null */
  libraryLoading?: { done: number; total: number } | null;
  /**
   * LeetCode 这一层（2026-12-02）：笔记之上的「平台更新器」，设置页单独一组、一个开关。
   * 缺 = 开着（老夹具不用改）。account = 采集时认出的 LeetCode 用户名；lastRunAt = 最近一次采集跑完的时刻
   */
  leetcode?: { on: boolean; account: string | null; lastRunAt: number | null };
  /** 回溯（spec 2026-12-02 history-backfill）。缺 = 没开 */
  backfill?: {
    target: "off" | "30" | "90" | "all";
    label: string;
    /** 退避等待中的那句「暂停到 …（原因）」；没在退避 = null / 缺（老夹具缺时回退去认 label 的最后一段） */
    pausedNote?: string | null;
    /** 已在仓库里的题数（本机 library 的条数） */
    inRepo: number;
    /** 账号做过的题数（目录响应的 num_solved）。还没拉到 = null */
    solvedTotal: number | null;
    status: "idle" | "running" | "done" | "paused";
  };
  /** 练习内容（§5.1）。没有主线题单时只能是 review */
  practiceMode: PracticeMode;
  /** 每天新题目标。没有主线题单时是 0 */
  newGoal: number;
  /** 复习范围。后台算好「匹配 N 题」和各维候选，面板不自己数 */
  scope: ScopeView;
  /** 今天的队列。后台算好，面板不推断（数据流 §4.3） */
  queue: QueueState;
  /** 「本题」那一屏的题解。null = 不在题目页 */
  recap: RecapState | null;
  /** 编辑态。null = 没在编辑（有草稿就等于编辑器开着） */
  recapEditor: RecapEditorState | null;
  todayAc: Array<{
    /** 和 currentCard.cardId 比：「本题」只列这张卡今天的提交 */
    cardId: string;
    problemId: number;
    slug: string;
    title: string;
    difficulty: string | null;
    completed: boolean;
    dueAt: CivilDate | null;
  }>;
  /** 今天的提交清单（分享图用）。后台算好，全部来自本地库，零网络 */
  daily: DailyList;
  /**
   * 还没卡的网页（spec 2026-12-03-kerno-generic-ui §3.2「网页、还没卡」）：「这页还没有笔记」+「写一条」。
   * url 是归一化后的这一页（建卡的来源、草稿的键）；title 是网页标题（标题框的缺省）；
   * draft = 写了一半的（按网址存，面板重开不丢）。null / 缺 = 不是这种页面
   */
  newCard?: { url: string; title: string; draft: { title: string; text: string; images: Record<string, string> } | null } | null;
  /** 建卡撞号要人处理的那一张：quarantined = 还在隔离（挡着推送），false = 放弃后留下的那份。null / 缺 = 没有 */
  idTaken?: { cardId: string; title: string; quarantined: boolean } | null;
}

export interface RowView {
  id: string;
  flag: "!" | "·" | "+" | "✓";
  cls: string;
  title: string;
  /**
   * 稿子里是 <em class="difficulty easy">Easy</em>，所以这里是结构不是字串。
   * 没设难度：空格子 `difficulty none`，title「没设难度」（稿子 1986）
   */
  difficulty: { label: string; cls: string; title?: string } | null;
  /** 属性显示位选了难度以外的属性时：那几个值并排（放不下截断，悬停看全）。有它就不画难度 */
  attr?: string | null;
  /** 「3 天」/「下次 12-02」；今天到期的行没有它 */
  due: string | null;
  /** 新标签页打开的地址。null = 没有网页可开（笔记卡），点了走 show */
  href: string | null;
  /** 笔记行：点了在侧栏「笔记」里显示这张卡（showCard，spec 2026-12-03-kerno-generic-ui §2、§3.4） */
  show?: string | null;
  alt: boolean;
  /**
   * 点开这一行时告诉后台「从哪天的队列点进去的」（§7.2 跨午夜的 origin）。
   * 只在「今天」那屏、还没完成的行上有。
   */
  opened?: { cardId: string; date: string } | null;
  /** 能拖（「今天」里还没做完的行）：cardId。已完成的行不能拖、也不能当落点 */
  drag?: string | null;
}

export interface NoteView {
  text: string;
  bad: boolean;
  /**
   * 这条提示上挂的动作。**是个数组** —— 写题解撞上「别人改过了」时要给两个
   * （看远端的 / 用我的覆盖），而一个 `action | null` 装不下第二个。
   * 空数组 = 只是一句话。
   */
  actions: NoteAction[];
}

/**
 * note / 空态上的一个按钮。`payload` 是消息里除 `v`、`type` 之外的字段 ——
 * 「去设置」要带 `tab`，而原先这里只能发一个光秃秃的 type。
 */
export interface NoteAction {
  label: string;
  type: PanelAction;
  payload?: Record<string, unknown>;
}

/**
 * 面板会**主动发**的消息类型。`SettingRow.action` 只能用这里面的名字。
 *
 * 为什么要这个联合：这个字段原来是 `string`，于是写一个后台不存在的 action
 * 编译器一声不吭，面板照发，后台的 switch 没有这一分支 → 什么都不发生。
 * 「点了没反应的按钮」和「不存在的功能」长得一模一样 —— 外观和语言两行就是
 * 这么在设置页上躺了两片的。
 *
 * `router.ts` 那边有一条编译期检查，保证这里的每个名字它都认识。
 */
export type PanelAction =
  | "setTab"
  | "restartRound"
  | "setDailyCap"
  | "setPracticeMode"
  | "setNewGoal"
  | "setMainList"
  | "setScope"
  | "setScopeTime"
  | "clearScope"
  | "setNextDue"
  | "setAppearance"
  | "setLanguage"
  | "setBackfill"
  | "setLeetcode"
  | "previewPolicy"
  | "applyPolicy"
  | "retry"
  | "connect"
  | "startAuth"
  | "pollAuth"
  | "cancelAuth"
  | "reauth"
  | "listRepos"
  | "chooseRepo"
  | "changeRepo"
  | "watchNewRepo"
  | "openUrl"
  | "openEditor"
  | "saveDraft"
  | "saveRecap"
  | "discardDraft"
  | "openedFromQueue"
  | "createCard"
  | "setTitle"
  | "saveNewDraft"
  | "resolveIdTaken"
  /** 今天 tab 上撞号那条的「到笔记页处理」 */
  | "showCard";

/** 打开 picker 是**面板内部**的动作，不发消息，所以它不在 PanelAction 里。
 *  「复习方式」点选项同理：只攒一份草稿出预览，由人点「应用」才发 applyPolicy（§5.3 a）。 */
export type MethodAction = "pickMethod";
/** 设置页最后那行「反馈」：面板本地动作，打开反馈卡（不发给后台） */
export type FeedbackAction = "openFeedback" | "copyListPrompt";
export type PickerAction = `openPicker:${"companies" | "techniques" | "difficulties" | "tags" | "platforms" | "lists" | "mainList" | "attrEditor" | `attr:${string}`}`;

/**
 * 题解卡的视图模型。
 *
 * `···` 三项按项目规矩处置：复制能用（只读、不依赖任何没做的东西），
 * 分享要有正文才能点（没正文就没有卡），编辑遇到不支持的写法禁用，各带各的原因。
 */
/**
 * 「属性」单选的选项 = 属性卡那份列表、同一顺序（spec any-content §6），隐藏的不出。
 * value 是显示位存的名字（只读属性用中文名，公司 / 题型 / 用户属性用键），label 用显示名
 */
export function slotOptions(attrs?: AttrsView): Array<{ value: string; label: string }> {
  if (!attrs) return ATTR_SLOTS.map((a) => ({ value: a, label: builtinLabel(a) ?? a }));
  return attrs.order
    .filter((k) => !attrs.hidden.includes(k))
    .map((k) => ({ value: slotOf(k), label: attrDisplayName(attrs, k) }));
}

/** 只读属性 / 难度的行键 → 显示位存的名字（中文名）；公司 / 题型 / 用户属性的键就是它自己 */
const FIXED_SLOT: Record<string, string> = { "@platform": "来源", [DIFFICULTY_ATTR]: "难度", "@lists": "清单" };
export const slotOf = (key: string): string => FIXED_SLOT[key] ?? key;

/** 属性的显示名：内置的跟界面语言（公司 / 题型改过名的原样），用户建的属性是用户内容。设置 › 编辑属性和笔记页共用 */
export function attrDisplayName(a: Pick<AttrsView, "names">, key: string): string {
  const fixed = FIXED_SLOT[key];
  return fixed ? (builtinLabel(fixed) ?? fixed) : attrNameOf(key, a.names);
}

const DIFF_ORDER = ["Easy", "Medium", "Hard"];
/**
 * 一个属性已有的值（题库里用过的），按笔记数从多到少（稿子）；难度按 Easy → Hard。
 * 设置 › 编辑属性的值列表和笔记页挑值的候选是同一份（spec §3.3「顺序同设置」）
 */
export function attrValuesSorted(a: Pick<AttrsView, "values">, key: string): Array<[string, string[]]> {
  return Object.entries(a.values[key] ?? {}).sort((x, y) =>
    key === DIFFICULTY_ATTR
      ? DIFF_ORDER.indexOf(x[0]) - DIFF_ORDER.indexOf(y[0])
      : y[1].length - x[1].length || x[0].localeCompare(y[0]));
}

/** 内置属性的界面名（只有五个；用户建的属性和用户改过的名字是用户内容，不走这里） */
export function builtinLabel(k: string): string | null {
  switch (k) {
    case "来源": return t("attr.source");
    case "难度": return t("attr.difficulty");
    case "清单": return t("attr.lists");
    case "公司": return t("attr.company");
    case "题型": return t("attr.topic");
    default: return null;
  }
}

/**
 * 属性的显示名。公司 / 题型没改过名（names 里还是键本身）时跟界面语言走；
 * 用户改过名就原样显示。其余属性是用户内容，不翻译。
 */
export function attrNameOf(k: string, names?: Record<string, string>): string {
  const own = names?.[k];
  if (own !== undefined && own !== k) return own;
  if (k === "公司" || k === "题型") return builtinLabel(k)!;
  return own ?? k;
}

/** 来源链接那一行的字：一个「原网页 ↗」超链接，不摆完整网址（2026-12-03 用户：「链接做成超链接吧，不要全部展示」）；完整网址在 title 上 */
export function srcLabel(_url: string): string {
  return t("note.srcLink");
}

/** 这张卡在某个属性（行键）上的值。来源 / 清单是显示位那份；难度 LeetCode 卡老状态里只在 difficulty 上 */
function cardValues(recap: RecapState, key: string): string[] {
  const slot = slotOf(key);
  const got = recap.attrs?.[slot] ?? [];
  if (key === DIFFICULTY_ATTR && got.length === 0 && recap.difficulty && (recap.platform ?? "leetcode") === "leetcode") return [recap.difficulty];
  return got;
}

/**
 * 笔记页的属性面板（spec 2026-12-03-kerno-generic-ui §3.3；稿子 3447–3591）。
 * 行 = 设置 › 编辑属性的顺序（attrs.order），设置里没勾的不出；没值的行由面板收进「＋ 属性」。
 * 题库里还没有这张卡（skip null，没做过的题）不给：属性改动只落在题库里有的卡上（attrDraft.applyAttrEdits）
 */
export function attrPanelFor(recap: RecapState, attrs: AttrsView, noteSlot: string, names?: Record<string, string>): AttrPanelView {
  const platform = recap.platform ?? "leetcode";
  const isLc = platform === "leetcode";
  const rows = attrs.order
    .filter((k) => !attrs.hidden.includes(k))
    .map((key): AttrPanelRow => {
      const base = { key, name: attrDisplayName(attrs, key), slot: slotOf(key), pinned: slotOf(key) === noteSlot };
      const own = cardValues(recap, key);
      if (key === "@platform") {
        // 来源只能换、没有 ×；LeetCode 卡的身份来自题号，不能改（setSource 也拒）
        const options: Array<Omit<AttrPanelRow["options"][number], "checked">> = [
          { value: "leetcode", label: platformLabel("leetcode", { names }), disabled: true },
          ...(recap.sourceUrl ? [{ value: "web", label: platformLabel("web", { url: recap.sourceUrl, names }), hint: t("platform.web") }] : []),
          { value: "note", label: platformLabel("note", { names }) },
        ];
        return {
          ...base, kind: "source", editable: !isLc,
          values: own.map((v) => ({ value: platform, label: v, removable: false })),
          options: options.map((o) => ({ ...o, checked: o.value === platform })),
        };
      }
      if (key === DIFFICULTY_ATTR) {
        // 值标签和候选同一个名字：本地化的「简单 / 中等 / 困难」（spec §3.3）；不认得的值原样
        const diffName = (v: string): string => (DIFF_ORDER.includes(v) ? t(`diff.${v.toLowerCase()}` as "diff.easy") : v);
        return {
          ...base, kind: "single", editable: true,
          // LeetCode 卡的难度只能换不能清（domain/attrNames.difficultyEditOk）
          values: own.map((v) => ({ value: v, label: diffName(v), removable: !isLc })),
          options: DIFF_ORDER.map((v) => ({ value: v, label: diffName(v), checked: own.includes(v) })),
        };
      }
      if (key.startsWith("@")) {
        // 清单：只读（题单文件说了算），不画 × / ＋
        return { ...base, kind: "readonly", editable: false, values: own.map((v) => ({ value: v, label: v, removable: false })), options: [] };
      }
      const catalog = attrValuesSorted(attrs, key).map(([v]) => v);
      for (const v of own) if (!catalog.includes(v)) catalog.push(v);
      return {
        ...base, kind: "multi", editable: true,
        values: own.map((v) => ({ value: v, label: v, removable: true })),
        options: catalog.map((v) => ({ value: v, label: v, checked: own.includes(v) })),
      };
    });
  return { cardId: recap.cardId, rows };
}

export function recapFor(recap: RecapState, noteSlot = "来源", attrs?: AttrsView, names?: Record<string, string>): RecapView {
  // 还在读（没读过、远端有）：编辑和「写一条」一样禁掉 —— 从空白开始写，保存就盖掉远端那份（spec §10）
  const loading = recap.empty === "loading" ? t("recap.loadingNote") : null;
  const blocked = unsupportedNote(recap.blocks) ?? loading;
  const isLc = (recap.platform ?? "leetcode") === "leetcode";
  const emptyText =
    recap.empty === "notWritten" ? t("recap.notWritten")
    : recap.empty === "failed" ? t("recap.readFailed")
    : recap.empty === "loading" ? t("recap.loading")
    : null;
  // 第一个 heading 是文档标题，摘出来；正文只留其余的块
  const [head, ...rest] = recap.blocks ?? [];
  const heading = head?.kind === "heading" ? head : null;
  const body = recap.blocks === null ? null : heading ? rest : recap.blocks;

  return {
    source: recap.source,
    images: recap.images,
    cardId: recap.cardId,
    title: recap.title,
    heading,
    blocks: body,
    emptyText,
    // 必须有预选项：一排没有选中项的按钮就是一个问句，那是我们不做的 Anki 打分条
    // 网页 / 笔记没有下一档的胶囊（稿子 2195–2242；spec §3.2）
    nextup: isLc ? recap.nextupDays.map((days) => ({
      days,
      label: t("recap.days", { n: days }),
      current: days === recap.nextupCurrent,
    })) : [],
    note: isLc ? null : {
      title: recap.title,
      titleLabel: t("note.titleLabel"),
      src: recap.sourceUrl ? { href: recap.sourceUrl, label: srcLabel(recap.sourceUrl) } : null,
    },
    // 2C-2 解禁：点了真的打开编辑器。所见即所得之后多一道闸：
    // 编辑器画的是渲染后的样子，而渲染不出来的东西它也写不回去。
    write: { label: t("recap.write"), disabled: blocked !== null, note: blocked },
    // 顺序照稿子：分享 / 编辑 / 跳过（「复制」2026-12-02 用户去掉）
    menu: [
      // 有正文才有卡可分享；没有时原因就是空态那句话
      {
        label: t("menu.share"),
        action: "shareRecap",
        disabled: recap.blocks === null,
        note: recap.blocks === null ? (emptyText ?? t("recap.notWritten")) : null,
      },
      { label: t("menu.edit"), action: "editRecap", disabled: blocked !== null, note: blocked },
      // 稿子 2026-12-03：菜单只剩 分享 / 编辑 / 跳过 —— 「属性」单选挪到属性行的图钉（spec §3.3）
      // 跳过 = 这张卡不再进复习（meta.review:false），再点一次恢复
      recap.skip === true
        ? { label: t("menu.resume"), action: "toggleSkip", disabled: false, note: null }
        : {
            label: t("menu.skip"),
            action: "toggleSkip",
            disabled: recap.skip == null,
            note: recap.skip == null ? t("menu.skipNoCard") : null,
          },
    ],
    skip: recap.skip ?? null,
    ...chipFor(recap, noteSlot, attrs),
    attrPanel: attrs && recap.skip != null ? attrPanelFor(recap, attrs, noteSlot, names) : null,
  };
}

/**
 * 左上芯片：钉住的那个属性的值并排；这张卡上没值（或设置里藏了）→ 退回来源（稿子 chipText：来源必有）。
 * 难度显示 Easy / Med. / Hard（存的是 Easy / Medium / Hard）
 */
function chipFor(recap: RecapState, noteSlot: string, attrs?: AttrsView): { chip: string; chipTip: string } {
  const key = attrs?.order.find((k) => slotOf(k) === noteSlot) ?? (noteSlot === "难度" ? DIFFICULTY_ATTR : noteSlot);
  const hidden = attrs?.hidden.includes(key) ?? false;
  const own = hidden ? [] : cardValues(recap, key);
  const [slot, vs] = own.length > 0 ? [noteSlot, own] : ["来源", recap.attrs?.["来源"] ?? []];
  const labels = slot === "难度" ? vs.map(difficultyLabel) : vs;
  const name = attrs ? attrDisplayName(attrs, attrs.order.find((k) => slotOf(k) === slot) ?? slot) : (builtinLabel(slot) ?? slot);
  return { chip: labels.join(" · "), chipTip: labels.length > 0 ? `${name}：${labels.join("、")}` : "" };
}

/** 笔记页属性面板（spec §3.3）。行 = 所有在设置里勾着的属性（没值的面板收进「＋ 属性」） */
export interface AttrPanelView {
  cardId: string;
  rows: AttrPanelRow[];
}

export interface AttrPanelRow {
  /** 行键（attrs.order 里的：@platform / 难度 / @lists / 公司 / 题型 / 用户属性） */
  key: string;
  name: string;
  /** 图钉发的 setAttrSlot 值 */
  slot: string;
  pinned: boolean;
  /** source：来源三选一（setSource）；single：难度单选；multi：多选、能新建值；readonly：只列（清单） */
  kind: "source" | "single" | "multi" | "readonly";
  /** 能不能点开挑值（LeetCode 卡的来源、清单不能） */
  editable: boolean;
  values: Array<{ value: string; label: string; removable: boolean }>;
  /** 挑值的候选（题库里用过的值）；checked = 这张卡有 */
  options: Array<{ value: string; label: string; hint?: string; checked: boolean; disabled?: boolean }>;
}

/** 「本题」那一屏要的东西。后台算好，面板只渲染（数据流 §4.3）。 */
export interface RecapState {
  /** 改期、编辑器消息、DOM 的 reconcile 键都按它（以卡片为键） */
  cardId: string;
  title: string;
  /** 分享卡上的链接（LeetCode 是题目页） */
  url: string;
  /** 分享图文件名 `kerno-<shareName>.png`（LeetCode 是 `<题号>-<slug>`，和原来一样） */
  shareName: string;
  /** 题库里的难度原文；题库没有这道题就是 null。分享卡页脚用 */
  difficulty: string | null;
  /** 已解析的节点树。面板不解析 markdown —— 业务不在面板 */
  blocks: Block[] | null;
  /** blocks 为 null 时说明为什么。loading：没读过、远端有（还在读，编辑禁掉，spec §10） */
  empty: "notWritten" | "failed" | "loading" | null;
  /**
   * 题解原文。「复制」复制的是它 —— markdown 源码，不是渲染后的文字
   * （你复制出去多半是要贴进别的 markdown 环境）。
   * 面板手里只有节点树，拼不回原文，所以这个字段必须带下来。
   */
  /**
   * 题解里引用的图：相对路径（`assets/<hash>.png`）→ data URL。只含本地缓存里有的。
   * 面板显示用它，写回 markdown 仍用相对路径（见 markdownDom 的 data-src）。
   */
  images: Record<string, string>;
  source: string | null;
  /** 这道题当前的下次日期；null = 还没排过（待开始池） */
  dueAt: CivilDate | null;
  /** 三颗药丸的天数（当前档 ± 1，永远三颗） */
  nextupDays: number[];
  /** 其中哪一颗按下 —— 必须有预选项，没有预选项就成了 Anki 打分条 */
  nextupCurrent: number;
  /** 属性显示位要的值（来源 / 公司 / 题型 / 清单…）。旧状态没有 */
  attrs?: Record<string, string[]>;
  /** meta.review === false（···「跳过」）。null = 题库里还没有这张卡；旧状态没有这个字段 */
  skip?: boolean | null;
  /** 这张卡的来源（leetcode / web / note）。旧状态没有 = LeetCode */
  platform?: string;
  /** 保存过的链接（meta.source.url）。笔记卡可能没有 */
  sourceUrl?: string | null;
}

/** 编辑态。它的存在本身就是「编辑器开着」—— 草稿在，编辑器就在。 */
export interface RecapEditorState {
  cardId: string;
  /**
   * 这道题在仓库里的目录（`cards/lc-0033-search-in-rotated-sorted-array`）。
   * 粘图时要拼出 `<dir>/assets/<hash>.png` —— **路径由后台算**，面板不自己拼
   * （题号补零那套规则在 domain/paths.ts，复制一份迟早会对不上）。
   */
  dir: string;
  /**
   * 题解里引用的图：相对路径（`assets/<hash>.png`）→ data URL。只含本地缓存里有的。
   * 面板显示用它，写回 markdown 仍用相对路径（见 markdownDom 的 data-src）。
   */
  images: Record<string, string>;
  /** 草稿的源文本 */
  text: string;
  /**
   * 草稿状态。**三态**，照稿子：
   * `fresh` 刚打开还没动过 → 「草稿自动保存」（它说的是规矩，不是结果）
   * `saving` 打字中 → 「保存中」
   * `saved` 停下来存完 → 「草稿已保存」
   */
  state: "fresh" | "saving" | "saved";
}

export interface RecapEditorView {
  cardId: string;
  /** 见 RecapEditorState.dir */
  dir: string;
  /**
   * 题解里引用的图：相对路径（`assets/<hash>.png`）→ data URL。只含本地缓存里有的。
   * 面板显示用它，写回 markdown 仍用相对路径（见 markdownDom 的 data-src）。
   */
  images: Record<string, string>;
  text: string;
  /** 非空白字符数。面板不自己数（§4.3） */
  count: number;
  /** 稿子那两句：`保存中` / `草稿已保存` */
  stateText: string;
  tools: Array<{ md: ToolMark; label: string; title: string }>;
}

/** 还没卡的网页那一屏（稿子 2218–2242）。面板只照着画；「写一条」点没点过是面板本地的事（有草稿就直接是编辑区） */
export interface NewCardView {
  url: string;
  /** 左上那个芯片：域名（稿子 sspai.com） */
  chip: string;
  src: { href: string; label: string };
  emptyText: string;
  write: string;
  /** 标题框：草稿里的，没有就是网页标题 */
  title: string;
  titleLabel: string;
  placeholder: string;
  /** 有草稿 = 写过，直接画编辑区 */
  started: boolean;
  /** 编辑区（同一个编辑器；cardId / dir 为空 —— 建卡之前没有） */
  editor: RecapEditorView;
}

/** 工具条上那六个。`md` 是这个按钮的身份，dom.ts 按它选 execCommand */
export type ToolMark = "bold" | "ul" | "ol" | "hl" | "code" | "link";

/** `···` 菜单里的三项。复制是本地动作，另外两项等后续片。 */
export type RecapAction = "toggleSkip" | "shareRecap" | "editRecap";

/** 标题栏 `···` 菜单里能出现的动作。题解那三项，加「今天」的分享。 */
export type MenuAction = RecapAction | "shareDaily" | "pickAttr";

export interface MenuItemView {
  label: string;
  action: MenuAction;
  /** 单选项（pickAttr）：送什么、是不是当前这一个 */
  value?: string;
  checked?: boolean;
  disabled: boolean;
  /** 禁用的原因（悬停可见）。能点的项是 null */
  note: string | null;
}

/** 每日清单卡要显示的全部文字。面板只照着画，不再算（§4.3） */
export interface ShareDailyView {
  /** LeetCode 用户名；没有就不写 */
  name: string | null;
  dateLabel: string;
  /** 「今天完成」的卡，一张一行（spec 2026-12-03-kerno-onboarding-import-daily §2）：都是完成了的，旗标都是 ✓ */
  rows: Array<{
    id: string;
    title: string;
    /** 有难度画难度格；没有（或认不出）是 null，改写 source */
    difficulty: { label: string; cls: string } | null;
    /** 没难度时行下面那个来源标签（platformLabel：域名 / 笔记）；有难度时 null */
    source: string | null;
    /** LeetCode 卡：旗标读「已通过」，别的卡读「已完成」 */
    lc: boolean;
  }>;
  doneText: string;
  /** 只数有难度的；全没有就是 null（不写） */
  splitText: string | null;
  fileName: string;
}

/** 单题题解卡（spec 2026-12-02 share-recap）：就是「本题」那张卡，外加一条页脚 */
export interface ShareRecapView {
  heading: Block | null;
  blocks: Block[];
  images: Record<string, string>;
  /** LeetCode 用户名；没有就不写 */
  name: string | null;
  /** 卡左上的芯片 = 来源标签（platformLabel：LeetCode / 网页域名 / 笔记，改过名用改名；spec 2026-12-03-kerno-generic-ui §6） */
  chip: string;
  /** 没值（题库里没这道题、网页 / 笔记卡没填）就是 null —— 页脚不写，不写「未知」 */
  difficulty: { label: string; cls: string } | null;
  /** 点卡打开哪儿。LeetCode 题目页；网页卡 source.url；笔记卡 null = 卡不是链接 */
  url: string | null;
  fileName: string;
}

export interface RecapView {
  cardId: string;
  /**
   * 网页 / 自己的笔记（spec §3.2）：标题框（改了只改 meta.title）+ 保存过的链接。
   * LeetCode 卡没有（题名照原文、不改；它的 DOM 和原来一样）。src null = 没有链接（没网址的笔记）
   */
  note?: { title: string; titleLabel: string; src: { href: string; label: string } | null } | null;
  /** 卡片左上那个标签（属性显示位）。钉住的属性没值就退回来源；空串 = 连来源都没有（老夹具），不画。旧夹具没有 = 「LeetCode」 */
  chip?: string;
  /** 芯片悬停看全：「公司：Google、Meta」 */
  chipTip?: string;
  /** 芯片展开的属性面板（spec §3.3）。null / 缺 = 芯片不是按钮（题库里还没这张卡、老状态没有属性数据） */
  attrPanel?: AttrPanelView | null;
  /** meta.review === false（···「跳过」按下）。null = 题库里还没有这张卡。旧夹具没有 */
  skip?: boolean | null;
  /** 原文，给「复制」用 */
  /**
   * 题解里引用的图：相对路径（`assets/<hash>.png`）→ data URL。只含本地缓存里有的。
   * 面板显示用它，写回 markdown 仍用相对路径（见 markdownDom 的 data-src）。
   */
  images: Record<string, string>;
  source: string | null;
  title: string;
  /**
   * 题解里的第一个 `# 标题`，**摘出来放在正文外面**。
   *
   * 它是文档标题（每份 card.md 都以 `# 33. …` 开头），不是章节标题。
   * 留在正文里的话，收起那三行会被它吃掉大半 —— 真机截图上就是「标题 + 一行半，
   * 第三行还被从中间裁开」。稿子的 .recap-body 里只有段落。
   */
  heading: Block | null;
  blocks: Block[] | null;
  /** blocks 为 null 时显示这句 */
  emptyText: string | null;
  /** 三颗药丸。current 恰好一颗为 true */
  nextup: Array<{ days: number; label: string; current: boolean }>;
  /** 「写题解」按钮：这一片只读，所以它禁用着 */
  write: { label: string; disabled: boolean; note: string | null };
  menu: MenuItemView[];
}

/**
 * 这条笔记里有编辑器处理不了的写法吗？有就返回那句话，没有返回 null。
 *
 * 判据用现成的 `raw` 兜底块 —— 凡是 `parseMarkdown` 认不出来的都落在那里
 * （表格、块级裸 HTML），不另立一套检测。
 *
 * **为什么是拒绝而不是放行**：编辑器画的是渲染后的样子，而渲染不出来的东西
 * 它也写不回去 —— 放行的话，第一次保存就会把那段悄悄规范化掉（= 丢了）。
 * 宁可不让改，也不把人写的东西悄悄改掉。
 *
 * 今天 336 份真题解**零份**落到 raw（`roundtrip.test.ts` 钉着），
 * 所以这条是给「以后在 GitHub 网页上手写了一个表格」准备的。
 */
function unsupportedNote(blocks: Block[] | null): string | null {
  const raw = blocks?.find((b) => b.kind === "raw");
  if (!raw || raw.kind !== "raw") return null;
  // 指出是哪一段：只说「有不支持的写法」等于让人自己去 414 个目录里找
  const first = raw.text.split("\n")[0] ?? "";
  return t("recap.unsupported", { first: first.slice(0, 20) });
}

export function shareDailyFor(d: DailyList, names?: Record<string, string>): ShareDailyView {
  const [y, m, day] = d.date.split("-");
  const counted = d.byDifficulty.easy + d.byDifficulty.medium + d.byDifficulty.hard;
  return {
    name: d.account,
    dateLabel: t("share.dateLabel", { y: y ?? "", m: m ?? "", d: day ?? "" }),
    rows: d.rows.map((r) => {
      const difficulty = difficultyCell(r.difficulty) ?? null;
      return {
        id: r.cardId,
        title: r.problemId !== null ? `${r.problemId}. ${r.title}` : r.title,
        difficulty,
        source: difficulty ? null : platformLabel(r.platform, { url: r.url, names }),
        lc: r.platform === "leetcode",
      };
    }),
    doneText: t("share.doneText", { n: d.done }),
    splitText: counted > 0 ? `Easy ${d.byDifficulty.easy} · Medium ${d.byDifficulty.medium} · Hard ${d.byDifficulty.hard}` : null,
    fileName: `kerno-${d.date}.png`,
  };
}

export function shareRecapFor(recap: RecapState, account: string | null, names?: Record<string, string>): ShareRecapView | null {
  if (recap.blocks === null) return null;
  const [head, ...rest] = recap.blocks;
  const heading = head?.kind === "heading" ? head : null;
  // spec 2026-12-03-kerno-generic-ui §6：稿子只画了 LeetCode 版，这里只修通用上会错的 ——
  // 芯片按来源、网页链接用 source.url、笔记不带链接、难度没值不画。LeetCode 卡和原来一样
  const platform = recap.platform ?? "leetcode";
  const isLc = platform === "leetcode";
  // LeetCode 的难度在 recap.difficulty（题库原文）；网页 / 笔记卡自己填的在 attrs.难度。认不出的值不画（不写「未知」）
  const diff = isLc ? recap.difficulty : (recap.attrs?.[DIFFICULTY_ATTR]?.[0] ?? null);
  return {
    heading,
    blocks: heading ? rest : recap.blocks,
    images: recap.images,
    name: account,
    chip: platformLabel(platform, { url: recap.sourceUrl, names }),
    difficulty: difficultyCell(diff) ?? null,
    url: isLc ? recap.url : platform === "web" ? (recap.sourceUrl ?? (recap.url || null)) : null,
    // LeetCode 照旧 `<题号>-<slug>`；别的卡 shareName 就是 cardId（background/state.ts）
    fileName: `kerno-${recap.shareName}.png`,
  };
}

/** 「今天」的 `···`：只有一项。和「本题」那一项同名 —— 在哪个 tab 就分享哪个 */
function todayMenuFor(d: DailyList, slot = "难度", slots = slotOptions()): MenuItemView[] {
  const none = d.rows.length === 0;
  return [
    { label: t("menu.share"), action: "shareDaily", disabled: none, note: none ? t("today.noneDone") : null },
    // 属性（单选）：每行难度那一格显示哪个属性。只能选、不能改值（改值在 设置 › 属性）
    ...slots.map((a) => ({
      label: a.label, action: "pickAttr" as const, value: a.value, checked: a.value === slot, disabled: false, note: null,
    })),
  ];
}

/**
 * 「转换用的 prompt」：用户把 Notion 等处导出的题解交给**自己的** AI 转成导入格式（spec §9.3）。
 * Kerno 不调用 AI。格式照现在 kerno-data 里的 card.md（README 里有同一段，改一处要改两处）。
 */
export const listPrompt = (): string => t("prompt.list");

export const importPrompt = (): string => t("prompt.import");

/** 导入题解那一行的说明（规则同 README） */
export const importNote = (): string => t("import.note");

/**
 * 导入之后那一行短结果。已有 card.md 的题要等推送时对着远端树才知道，
 * 这里报不出来：说「题卡 N 篇（已有笔记的不覆盖）」，不夸大成「写进 / 导入 N 篇」。
 * 写进题卡的和新建的笔记分开说（spec 2026-12-03-kerno-onboarding-import-daily §4.3）
 */
export function importResultText(imported: number, skipped: number, queued = 0, notes = 0): string {
  const parts: string[] = [];
  const made = [
    ...(imported > 0 ? [t("import.queued", { n: imported })] : []),
    ...(notes > 0 ? [t("import.notes", { n: notes })] : []),
  ];
  if (made.length > 0) parts.push(made.join(" · "));
  // 新用户刚连上时题库是空的：LeetCode 题解先在本地等，那题的卡有了再写
  if (queued > 0) parts.push(t("import.waiting", { n: queued }));
  if (made.length === 0 && queued === 0) parts.push(t("import.zero"));
  if (skipped > 0) parts.push(t("import.skipped", { n: skipped }));
  return parts.join(t("import.sep"));
}

/**
 * 设置页的一行。每行一种控件；做不了的行必须带 note 说明原因。
 * tip = 行名说明（spec any-content §9）：悬停 / 聚焦行名才出，一行灰字。看名字就懂的行不加。
 */
export type SettingRow = SettingRowKind & {
  tip?: string;
  /** 卡内拖动排序用的身份（属性卡 = 属性键；旧卡 / 新卡 = 固定名）。没有 = 不能拖 */
  rowKey?: string;
};

type SettingRowKind =
  | { kind: "seg"; title: string; disabled: boolean; note: string | null;
      options: Array<{ value: string; label: string; disabled: boolean }>; current: string;
      /** 禁用的行可以没有 action —— 它不发消息。见「语言 / 外观」两行 */
      action?: PanelAction | MethodAction;
      /** 只有「复习方式」那一行有：应用时要送的完整参数（§8.1 完整快照）+ 预览要的数 */
      apply?: { intervals: number[]; dailyCap: number; timezone: string; roundSize: number; nextNumber: number } }
  | { kind: "num"; title: string; disabled: boolean; note: string | null;
      value: number; unit: string; action: PanelAction }
  | { kind: "select"; title: string; disabled: boolean; note: string | null;
      /** 当前值。**必须**是 options 里某一项的 value —— 否则 <select> 渲染成空白 */
      value: string;
      /** 「显示什么」和「送什么」分开：题单显示标题、送 listId（§8.2 按路径识别） */
      options: Array<{ value: string; label: string }>; action: PanelAction }
  | { kind: "pills"; title: string; disabled: boolean; note: string | null;
      /**
       * 当前规则是哪几档。**刻度盘不在这里** —— 它是 `practice/ladder.ts` 的
       * `LADDER_STEPS`，由渲染那一侧直接读。视图模型再搬运一遍只会多一个
       * 能和它对不上的来源（2A 就是把刻度盘和梯子混成一个数组，于是每一档都按下了）。
       */
      current: number[];
      /**
       * 应用时要和 intervals 一起送的那两项。
       *
       * 为什么行上带着它们：`PolicyParams` 是**完整快照不是 diff**（§8.1），
       * 所以改梯子这一下也得把额度和时区原样送回去。额度有自己那一行，
       * 这里只是**原样搬运**，不在这儿顺手改它。
       */
      apply: { dailyCap: number; timezone: string } }
  /** 整行可点开选择页（稿子 .sf-row：没有「选择 ›」字样，行尾一个 ›） */
  | { kind: "tags"; title: string; disabled: boolean; note: string | null; tags: string[];
      action: PickerAction;
      /** 每个已选值的 × 发什么（和 tags 一一对应；稿子：点 × 直接去掉这一个）。没有 = 不带 × */
      removes?: Array<Record<string, unknown>>;
      /** 一个都没选时那一格写什么（稿子：筛选行写「不限」） */
      empty?: string }
  | { kind: "link"; title: string; disabled: boolean; note: string | null; label: string; action: PanelAction | FeedbackAction | PickerAction;
      /** 标题下面一行小字（「新建题单」：复制 prompt，让 AI 排成表格） */
      sub?: string }
  /** 「导入题解 · 选文件 ›」：藏着一个 <input type=file>，选完由面板读文件发 importRecaps */
  | {
      kind: "file"; title: string; disabled: boolean; note: string | null; label: string;
      /** 旁边那个「复制 prompt」：格式不对的笔记先交给用户自己的 AI 转（导入那一刻就看得到） */
      prompt?: { label: string };
    }
  | { kind: "text"; title: string; disabled: boolean; note: string | null;
      value: string; dot: "ok" | "bad" | null }
  /**
   * 属性卡右下角的两个小图标（稿子 .sf-tools，spec 2026-12-03-kerno-generic-ui §5）：✎ 进编辑属性、
   * ↻ 只清属性卡那几维。悬停 / 聚焦属性卡才滑出。edit = null：旧状态没有编辑属性页
   */
  | { kind: "tools"; title: string; disabled: boolean; note: null; edit: PickerAction | null; clearDisabled: boolean }
  /** 拨杆（LeetCode 开关）。点一下送 { type: action, value: !on } */
  | { kind: "switch"; title: string; disabled: boolean; note: string | null; on: boolean; action: PanelAction };

/**
 * 设置页。版面按「一份计划怎么生出来」排：一条队列一张卡，卡内从上到下是
 * 范围 → 额度 → 节奏。
 *
 * 分组带名字而不是一个 `cards: Array<...>`：面板不该靠下标认卡，
 * 而「这一档有没有这张卡」是真的要能表达的 —— 用 null，不用空数组。
 */
export interface SettingsView {
  first: "connection" | "rules";
  /** 练习内容那一行。它决定下面哪张卡出现 */
  mode: SettingRow;
  /**
   * 属性卡 + 标签卡（spec any-content §8）：两张卡一起筛（不同卡之间取且），编辑分开。
   * 只做新题时为 null（新题按学习计划的顺序取，不受它们约束）。旧夹具没有
   */
  attrs?: { rows: SettingRow[] } | null;
  tags?: { rows: SettingRow[] } | null;
  /** 旧（复习）卡。只做新题时为 null —— 不是空数组，是「这一档没有这组设置」 */
  review: { rows: SettingRow[] } | null;
  /** 哪几张卡的行能拖（连着仓库才能拖：顺序写 journey.json）。旧夹具没有 = 都不能拖 */
  draggable?: boolean;
  /** 新题卡。只复习时为 null。note 是卡底那句说明 */
  fresh: { rows: SettingRow[]; note: string } | null;
  /** 应用偏好与仓库。它们不在那两条管道上 */
  prefs: Array<{ rows: SettingRow[] }>;
  /** picker 要用它：候选项、计数、已选。原样带过来，面板不加工 */
  scope: ScopeView;
  /** 编辑属性页能不能改（连着仓库）。旧夹具没有 = 能改 */
  canEditAttrs?: boolean;
  connectionNote: string | null;
  /** 设置页顶部那张「连接」卡。已连接时是 null（仓库 / 同步状态那两行照旧） */
  connection: ConnectionCardView | null;
  /**
   * 选仓库那几屏的原始状态。不是 needsRepo 时是 null。
   *
   * 「题存在哪 → 新建 / 用已有的」走到哪一屏是**面板本地**的事（dom.ts 的 ui.repoMode），
   * 视图模型不知道 —— 面板拿它和本地模式调 `repoCard` 自己换卡。`connection` 里放的是
   * 默认（ask）那一张。可选是为了老夹具不用改。
   */
  repoChoice?: Extract<ConnectionStatus, { kind: "needsRepo" }> | null;
  appearance: PanelState["appearance"];
}

/**
 * 连接卡上的一个动作。
 *
 * 三种不是一种：`copyOpen` 要在面板里先写剪贴板（必须在点击的那一下里做 ——
 * 剪贴板要用户手势），再让后台开标签页；`open` 只开标签页。都不是网络请求（D7）。
 */
export type ConnectionAction =
  | { kind: "send"; label: string; type: PanelAction; primary: boolean }
  /** 「用这个」：发 chooseRepo。repo 为 null = 还没点哪一个，画成禁用 */
  | { kind: "choose"; label: string; repo: { owner: string; repo: string; branch: string } | null; primary: boolean }
  | { kind: "copyOpen"; label: string; code: string; url: string; primary: boolean }
  | { kind: "open"; label: string; url: string; primary: boolean };

/** spec §五 那张表，一行一种形状。面板照着画，不再判状态 */
export interface ConnectionCardView {
  /** 选仓库那几屏是哪一屏。别的状态没有 */
  mode?: "setup";
  title: string;
  /** 正文，一段一行 */
  lines: string[];
  /** 失败 / 失效：字是橙的 */
  bad: boolean;
  /**
   * 授权中那串码。left 是渲染那一刻的剩余时间；面板计时器会按 expiresAt 原地改它。
   * label 是码下面那句的前半（「等待确认…」），left 跟在它后面
   */
  code: { text: string; expiresAt: number; left: string; label?: string } | null;
  /**
   * 选仓库：一行一个。pressed = 本地点中了（再点「用这个」才发 chooseRepo）。
   * 没有 pressed 字段的老形状：点一行就直接选它
   */
  repos: Array<{ owner: string; repo: string; branch: string; label: string; tag: string | null; pressed?: boolean }> | null;
  /** 等新仓库时那条来回走的进度条（稿子 .meter.wait） */
  wait?: boolean;
  /**
   * 步骤下面那个「进入」（2026-12-02 用户：第 4 步「进入插件」改成一个按钮）。
   * 点了：列表里压着的那个 → 叫 kerno-data 的 → 只有一个的，选它连上；都没有就重新列、打开第 1 步。
   */
  enter?: boolean;
  /** 点了「进入」之后，按钮那个位置画的进度：一句话 + 进度条（progress null = 还不知道总数，不画条） */
  entering?: { text: string; progress: number | null };
  /** 码 / 列表下面那句小字（授权中的「公开仓库」那句）。说在码后面：先看见码 */
  footnote: string | null;
  /**
   * 选仓库那一屏的四步。link：url = 打开网页；copy = 复制这段字。
   * more = 点这一步在下面滑出来的：repos（已有仓库列表 + 本卡的 lines / repos / actions 画在这里）、
   * prompt（全文，只看；复制在右边）
   */
  steps: Array<{
    text: string;
    sub?: string;
    more?: { kind: "repos" } | { kind: "prompt"; text: string };
    link: { label: string; url: string } | { label: string; copy: string } | null;
  }> | null;
  actions: ConnectionAction[];
}

export interface PanelView {
  tab: Tab;
  /**
   * 明暗。放在**顶层**而不是只在 `settings` 里：主题要施在 `<html>` 上，
   * 三个 tab 都得施，而 `settings` 只在设置页才有。
   */
  appearance: PanelState["appearance"];
  rows: RowView[];
  empty: string | null;
  /**
   * 空态底下的那个按钮。现在只有一种：没连上时的「去设置」。
   * 可选 —— 老夹具和大多数空态都没有它。
   */
  emptyAction?: NoteAction | null;
  notes: NoteView[];
  settings: SettingsView | null;
  /** 「本题」那一屏的题解卡。其它 tab 上是 null */
  recap: RecapView | null;
  /** 编辑态。阅读态和编辑态共用同一张卡，只换中间那一块（稿子注释） */
  recapEditor: RecapEditorView | null;
  /** 还没卡的网页：「这页还没有笔记」+「写一条」→ 标题框 + 编辑区 + 保存（稿子 #web-empty / #web-new）。可选：老夹具没有 */
  newCard?: NewCardView | null;
  /** 「今天」标题栏右边的 `···`。其它 tab 上是 null；可选是为了老夹具不用改 */
  todayMenu?: MenuItemView[] | null;
  /** 每日清单卡。今天没有提交、或不在「今天」tab 时是 null */
  shareDaily?: ShareDailyView | null;
  /** 单题题解卡。不在「本题」、或这道题没题解时是 null */
  shareRecap?: ShareRecapView | null;
  /** 「今天」顶上的搜索框（今天的计划排出来了才有：加题要加进计划里） */
  search?: boolean;
  /**
   * 引导整屏：从没连上过的新用户还没连上（连接卡那几态）。非 null 时面板只画
   * K 顶栏 + 这一张卡，tab / 设置行 / 队列都不出（设计稿 first-migration 每屏一张卡）。
   * 可选是为了老夹具不用改。
   */
  onboarding?: Pick<SettingsView, "connection" | "repoChoice"> | null;
}

const PROBLEM_URL = (slug: string): string => `https://leetcode.com/problems/${slug}/`;

/** 剩余时间，按分钟说。不到一分钟就说「马上」—— 说「还剩 0 分钟」像是已经没了 */
export function minutesLeft(expiresAt: number, now: number): string {
  const s = expiresAt - now;
  if (s <= 0) return t("auth.expired");
  if (s < 60) return t("auth.expiring");
  return t("auth.minLeft", { n: Math.ceil(s / 60) });
}

/**
 * App 的安装页。slug 从 .env.local 来（构建时注入）；没配就退回「你装过的 App」那一页 ——
 * 从那里找不到 Kerno 的安装入口，但至少不是一个 404。构建时会警告。
 */
export function installUrl(): string {
  return CONFIG.githubAppSlug
    ? `https://github.com/apps/${CONFIG.githubAppSlug}/installations/new`
    : "https://github.com/settings/installations";
}

/**
 * 「新建私有仓库」打开的那一页：名字预填 kerno-data、预选私有。
 *
 * 插件不替人建仓库 —— 那要账号级的 Administration 权限，不要。人在 GitHub 上点 Create，
 * 再把 Kerno 装上去；面板这边等着（后台 repoWatch 每 5 秒列一次），认出来自动选中。
 * README 不用人勾：空仓库连接时插件自己写一个（Task 6）。
 */
/** 数据格式一页（仓库目录 / card.md / 题单 / 两个 prompt），公开在 kerno-feedback 仓库（2026-12-02） */
export const FORMAT_URL = "https://github.com/echo-xiao/kerno-feedback/blob/main/FORMAT.md";

export const NEW_REPO_URL = "https://github.com/new?name=kerno-data&visibility=private";

/**
 * 选仓库那一屏的本地状态（dom.ts 的 ui.repo）。picked = "owner/repo"；
 * watching = 点过第 1 步「打开 ›」，后台在等新仓库出现（离开这屏时要叫它停）
 */
export interface RepoLocal {
  picked: string | null;
  watching: boolean;
}
export const REPO_LOCAL_DEFAULT: RepoLocal = { picked: null, watching: false };

const repoKey = (r: { owner: string; repo: string }): string => `${r.owner}/${r.repo}`;

/**
 * 选仓库：一屏四步（2026-12-02 用户定，替代「笔记存在哪？→ 新建 / 用已有的 → 选一个仓库」三屏，
 * 以及连上之后的「有以前的笔记吗？」）。
 *
 * ① 建仓库：右边「打开 ›」开建仓页并开始等；点这一步，已有仓库的列表滑出来，选一个点「用这个」。
 * ② 装上插件。③ 导入历史笔记（可选）：点开是 prompt，右边「打开 ›」。下面一个「进入」按钮。
 * 解释都在注释里，不上界面。
 */
// 「装上插件」删了（2026-12-02 用户）：第 1 步「打开 ›」2 秒后会自己补开安装页；
// 已有仓库没列出来的，列表下面有「没看到？去安装」
// 右边「打开 ›」开数据格式那一页（FORMAT.md）；点这一步滑出 prompt 全文
const setupSteps = (): NonNullable<ConnectionCardView["steps"]> => [
  { text: t("repo.stepCreate"), link: { label: t("repo.open"), url: NEW_REPO_URL }, more: { kind: "repos" } },
  { text: t("repo.stepImport"), link: { label: t("repo.open"), url: FORMAT_URL }, more: { kind: "prompt", text: importPrompt() } },
];

/**
 * 点了「进入」之后：还是选仓库那一屏，「进入」按钮的位置换成进度（2026-12-02 用户：直接在这里显示）。
 * 先「正在连接…」，连上后「正在导入你的笔记… x / y」+ 进度条，导完才进设置页。
 */
function enteringCard(text: string, progress: number | null): ConnectionCardView {
  return {
    title: t("repo.title"), mode: "setup",
    lines: [], bad: false, code: null, footnote: null, repos: null, steps: setupSteps(), actions: [],
    entering: { text, progress },
  };
}

export function repoCard(
  c: Extract<ConnectionStatus, { kind: "needsRepo" }>,
  local: RepoLocal,
): ConnectionCardView {
  const base: ConnectionCardView = {
    title: "", lines: [], bad: false, code: null, footnote: null, repos: null, steps: null, actions: [],
  };
  // 已有仓库的列表、出错 / 正在列 那句、「用这个」等按钮 —— 都画在第 1 步滑出来的那块里
  const pick = pickCard(c, local, { ...base, mode: "setup", title: t("repo.title") });
  return {
    ...pick,
    enter: true,
    // 每步只留短标题，小字都删了（2026-12-02 用户）
    steps: setupSteps(),
    // 只有点过「打开 ›」、后台真在等时才有那条来回走的进度条
    wait: local.watching && c.watching === true,
  };
}

/** 「选一个仓库」的列表 + 按钮。「笔记存在哪？」选了「用已有的」时也用它：列表就在选项下面展开 */
function pickCard(
  c: Extract<ConnectionStatus, { kind: "needsRepo" }>,
  local: RepoLocal,
  pick: ConnectionCardView,
): ConnectionCardView {
  if (c.listError !== null) {
    return { ...pick, lines: [c.listError], bad: true, actions: [{ kind: "send", label: t("common.retry"), type: "listRepos", primary: true }] };
  }
  if (c.repos === null) return { ...pick, lines: [t("repo.listing")] };
  const refresh: ConnectionAction = { kind: "send", label: t("repo.refresh"), type: "listRepos", primary: false };
  if (c.repos.length === 0) {
    // 只列装了 Kerno、你能写的仓库（spec §3.3）。一个都没有 = App 还没装到哪儿
    return {
      ...pick,
      lines: [t("repo.none")],
      actions: [{ kind: "open", label: t("repo.install"), url: installUrl(), primary: true }, refresh],
    };
  }
  // **不替人预选**，恰好一个也不：选错的代价是往别人的仓库里写东西。点中一行，再点「用这个」。
  // 例外是后台等新仓库时认出来、但不够格自动选的那一个（suggested：公开的 / 不叫 kerno-data）——
  // 压着它省人找一眼，「用这个」仍要人点，公开的那个「公开」标也照样在。人自己点过的优先。
  const want = local.picked ?? (c.suggested ? repoKey(c.suggested) : null);
  const chosen = c.repos.find((r) => repoKey(r) === want) ?? null;
  // 稿子只写仓库名；两行同名（不同 owner）时才写 owner / repo，不然分不清
  const dupName = (name: string): boolean => c.repos!.filter((r) => r.repo === name).length > 1;
  return {
    ...pick,
    repos: c.repos.map((r) => ({
      owner: r.owner,
      repo: r.repo,
      branch: r.branch,
      label: dupName(r.repo) ? `${r.owner} / ${r.repo}` : r.repo,
      // 公开仓库照列，但要在选之前就知道：题解会被所有人看见
      tag: r.private ? null : t("repo.public"),
      pressed: chosen !== null && repoKey(r) === repoKey(chosen),
    })),
    actions: [
      // 没看到 = Kerno 没装到那个仓库上：去安装页勾上，回来点「刷新」
      { kind: "open", label: t("repo.notSeen"), url: installUrl(), primary: false },
      refresh,
    ],
  };
}

/** spec §五 那张表。connected → null */
function connectionCard(c: ConnectionStatus, now: number): ConnectionCardView | null {
  const shell = (over: Partial<ConnectionCardView>): ConnectionCardView => ({
    title: t("conn.title"), lines: [], bad: false, code: null, footnote: null, repos: null, steps: null,
    actions: [],
    ...over,
  });
  const send = (label: string, type: PanelAction, primary = true): ConnectionAction =>
    ({ kind: "send", label, type, primary });
  const cancel = send(t("conn.cancel"), "cancelAuth", false);

  switch (c.kind) {
    case "connected":
      return null;
    case "needsAuth":
      if (c.reason === "never") {
        return shell({
          lines: [t("conn.never")],
          actions: [send(t("conn.connect"), "startAuth")],
        });
      }
      return shell({
        title: t("conn.lostTitle"),
        lines: [t("conn.lost", { why: t(c.reason === "expired" ? "conn.why.expired" : "conn.why.revoked") })],
        bad: true,
        actions: [send(t("conn.reauthorize"), "startAuth")],
      });
    case "authorizing":
      // 码死了就别再摆出来：照着一串死码去输，GitHub 只会说「码不对」
      if (c.error === "expired") {
        return shell({ lines: [t("conn.codeExpired")], bad: true, actions: [send(t("conn.newCode"), "startAuth"), cancel] });
      }
      if (c.error === "denied") {
        return shell({ lines: [t("conn.denied")], bad: true, actions: [send(t("conn.restart"), "startAuth"), cancel] });
      }
      if (c.error === "failed") {
        return shell({
          lines: [t("conn.authFailed")],
          bad: true,
          actions: [send(t("conn.newCode"), "startAuth"), cancel],
        });
      }
      // 码只认这一串（旧授权页输旧码没反应）。「授权后 App 能读你所有公开仓库（GitHub 的规则，
      // 不是我们要的），写只限你选的那一个」—— 这句原先挂在码下面，按「每屏一句话」挪进注释。
      // 「复制」= 写剪贴板 + 开输码页（同一下点击里，见 dom.ts 的 copyOpen）
      return shell({
        title: t("conn.enterCode"),
        code: { text: c.userCode, expiresAt: c.expiresAt, left: minutesLeft(c.expiresAt, now), label: t("conn.waiting") },
        actions: [
          { kind: "copyOpen", label: t("conn.copy"), code: c.userCode, url: c.verificationUri, primary: true },
          cancel,
        ],
      });
    case "needsRepo":
      // 默认那一屏（ask）。走到哪一屏由面板本地决定，面板用 settings.repoChoice 自己换
      return repoCard(c, REPO_LOCAL_DEFAULT);
    case "needsConnect":
      // 「换一个仓库」在这里也有（spec §3.4）；「重新检查」是兜底 —— worker 在检查
      // 中途被杀的话，没有它这一态就永远停在「正在检查」
      return shell({
        title: t("conn.connecting"),
        lines: [t("conn.checking", { repo: `${c.owner}/${c.repo}` })],
        actions: [send(t("conn.recheck"), "connect", false), send(t("conn.changeRepo"), "changeRepo", false)],
      });
    case "failed": {
      // 授权成功 ≠ 连上：这里不重走 Device Flow。「换一个仓库」一直在（spec §3.4）
      const retry = send(t("common.retry"), "connect", c.problem !== "repoUnreachable");
      const change = send(t("conn.changeRepo"), "changeRepo", false);
      return shell({
        title: t("conn.failedTitle"),
        lines: [failedShort(c)],
        bad: true,
        actions:
          c.problem === "repoUnreachable"
            ? [{ kind: "open", label: t("repo.install"), url: installUrl(), primary: true }, retry, change]
            : [retry, change],
      });
    }
  }
}

/**
 * 连不上的一句话版本（卡上只放一句）。长解释在这里：
 * - repoUnreachable：找不到仓库 —— App 没装到这个仓库，或者仓库名不对（GitHub 对两种都回 404）。
 *   最常见是没装，所以主按钮是「去安装」。
 * - signedCommitsRequired：分支开了强制签名，扩展写出的 commit 未签名，推不上去。
 *   要在 GitHub 的分支保护里关掉，或者换一个仓库。
 * - emptyRepo：仓库是空的，自动建 README 没成功。正文固定一句；GitHub 原话只进 note（截短）。
 * - legacyLayout：仓库还是 problems/ 旧格式（没跑搬家脚本）。连上会在旁边另起一套 cards/。
 * - unknown：检查本身没做完（断网、GitHub 5xx）。原话在 detail 里，console 里有。
 */
function failedShort(c: Extract<ConnectionStatus, { kind: "failed" }>): string {
  switch (c.problem) {
    case "repoUnreachable":
      return t("fail.unreachable");
    case "signedCommitsRequired":
      return t("fail.signed");
    case "emptyRepo":
      return t("fail.empty");
    case "legacyLayout":
      return t("fail.legacy");
    case "unknown":
      return t("fail.unknown");
  }
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

const README_PREFIX = "写 README 失败：";
/** deviceFlow 给的 detail 带中文前缀：按当前语言重拼（中文原样） */
function readmeDetail(detail: string): string {
  return detail.startsWith(README_PREFIX) ? t("note.readmeFailed", { why: detail.slice(README_PREFIX.length) }) : detail;
}

/** 连接失败的三种形状，逐条说清楚 —— GitHub 自己分不出前两种。 */
function connectionNote(c: ConnectionStatus): string | null {
  if (c.kind !== "failed") return null;
  switch (c.problem) {
    case "repoUnreachable":
      return t("note.unreachable");
    case "emptyRepo":
      // 正文已经说了「仓库是空的」—— 这里只放 GitHub 的原话，截短
      return clip(readmeDetail(c.detail), 80);
    case "legacyLayout":
      return t("note.legacy");
    case "signedCommitsRequired":
      return t("note.signed");
    case "unknown":
      // 检查本身没做完（断网、GitHub 5xx）。把原话带上 —— 编一个原因是在骗人
      return t("note.unknown", { detail: c.detail });
  }
}

/** 稿子里的三档写法：Easy / Med. / Hard。未知就写未知，不编一个 Medium。 */
const DIFFICULTY_BY_LEVEL: Record<"easy" | "medium" | "hard", { label: string; cls: string }> = {
  easy: { label: "Easy", cls: "easy" },
  medium: { label: "Med.", cls: "medium" },
  hard: { label: "Hard", cls: "hard" },
};
/** 难度值 → 那一档的短写和样式；认不出 → undefined。档位怎么认见 domain/attrNames.difficultyLevel（和「今天完成」页脚统计同一个判断） */
function difficultyCell(v: string | null): { label: string; cls: string } | undefined {
  const k = difficultyLevel(v);
  return k === null ? undefined : DIFFICULTY_BY_LEVEL[k];
}

/** 难度存储值 → 短写（Easy / Med. / Hard）；不认得的原样。全面板就这一张表（编辑属性页、笔记页属性面板、芯片） */
export function difficultyLabel(v: string): string {
  return difficultyCell(v)?.label ?? v;
}

export function difficultyOf(d: string | null): { label: string; cls: string } {
  return difficultyCell(d) ?? { label: t("difficulty.unknown"), cls: "unknown" };
}

export { ATTR_SLOTS } from "../practice/queueView.js";

/** 今天列表的难度格子：没设难度就空着（稿子 1986），不写「未知」—— 难度只是属性之一，网页 / 笔记卡多半没有 */
function rowDifficulty(d: string | null): NonNullable<RowView["difficulty"]> {
  return difficultyCell(d) ?? { label: "", cls: "none", title: t("difficulty.none") };
}

/**
 * 行点开去哪。LeetCode 卡：题目页（老卡没有 source.url，按 slug 拼）；别的卡有地址就开地址（网页）；
 * 没地址（笔记）不开网页，在笔记页显示 —— 原先这里拼出 `https://leetcode.com/problems//`（spec §2）
 */
function rowTarget(i: QueueItem): Pick<RowView, "href" | "show"> {
  if (i.platform === "leetcode") return { href: i.url ?? PROBLEM_URL(i.slug) };
  return i.url ? { href: i.url } : { href: null, show: i.cardId };
}

/**
 * planName：新题来自哪份学习计划（稿子「Med. · 秋招冲刺」）。新题都从主线题单取（planToday §5.1），
 * 所以就是 mainListId 那份的标题。没有就不写。
 */
function queueRows(items: readonly QueueItem[], date: string, slot = "难度", planName: string | null = null): RowView[] {
  return items.map((i, idx) => {
    const flag: RowView["flag"] = i.done
      ? "✓"
      : i.kind === "new"
        ? "+"
        : i.overdueDays !== null && i.overdueDays > 0
          ? "!"
          : "·";
    const cls = i.done ? "done" : i.kind === "new" ? "fresh" : flag === "!" ? "late" : "";
    return {
      id: i.cardId,
      flag,
      cls,
      // 标题由卡给（queueView 拼好：LeetCode「22. 题名」），视图层不拼（spec 2026-12-03-kerno-generic-ui §2）
      title: i.label,
      ...(slot === "难度"
        ? { difficulty: rowDifficulty(i.difficulty) }
        : { difficulty: null, attr: i.attrs?.[slot]?.join(" · ") || null }),
      // 到期当天不写日期 —— 「今天」已经由旗标说了，再写一遍是噪音。
      due:
        i.done && i.nextDueAt
          ? t("today.next", { d: i.nextDueAt.slice(5) })
          : flag === "!"
            ? t("today.overdueDays", { n: i.overdueDays ?? 0 })
            : i.kind === "new" && !i.done
              ? planName
              : null,
      ...rowTarget(i),
      // 斑马纹按最终顺序连续打，跨组不重新计数。
      alt: idx % 2 === 1,
      opened: i.done ? null : { cardId: i.cardId, date },
      drag: i.done ? null : i.cardId,
    };
  });
}

function rowsFor(state: PanelState): RowView[] {
  // 「今天」是队列；「本题」是这道题今天的提交记录。两件事，两个来源。
  if (state.tab === "today") {
    return state.queue.kind === "ready" ? queueRows(state.queue.items, state.queue.date, state.attrSlot, mainListTitle(state.scope)) : [];
  }

  // 有题解卡时不列：这一行是 2A「本题最小版」的占位（三 tab spec 第 6 条），
  // 题解卡出来之后它只是重复上面那张卡，还显示成 slug + 「未知」（2026-12-02 真机）。
  if (state.recap) return [];
  // 还没卡的网页：那一屏是「这页还没有笔记」+「写一条」，不列提交
  if (state.newCard) return [];

  // 当前卡是 LeetCode 题：只列它今天的提交。别的页（网页的样子在 Task 4）照旧列全部
  const cur = state.currentCard?.platform === "leetcode" ? state.currentCard : null;
  const source = cur ? state.todayAc.filter((a) => a.cardId === cur.cardId) : state.todayAc;
  // 顺序固定：未完成在前，已完成沉底（设计稿 01 屏）。
  const ordered = [...source].sort((a, b) => Number(a.completed) - Number(b.completed));

  return ordered.map((a, i) => ({
    id: String(a.problemId),
    flag: a.completed ? ("✓" as const) : ("·" as const),
    cls: a.completed ? "done" : "",
    title: `${a.problemId}. ${a.title}`,
    difficulty: difficultyOf(a.difficulty),
    // 没有日期就不写日期 —— 只归档没产生完成的题，没有「下次」可言。
    due: a.completed && a.dueAt ? t("today.next", { d: a.dueAt.slice(5) }) : null,
    href: PROBLEM_URL(a.slug),
    alt: i % 2 === 1,
  }));
}

/** 空态有优先级：最靠前的是「你还没接上」，最靠后的才是「今天还没动」。 */
function emptyFor(state: PanelState, rowCount: number): string | null {
  if (rowCount > 0) return null;

  if (state.connection.kind !== "connected") {
    return t("empty.noRepo");
  }
  if (state.capture.kind === "signedOut") {
    return t("empty.signedOut");
  }
  if (state.capture.kind === "failure") {
    return t("empty.readFailed");
  }
  if (state.tab === "problem") {
    // 网页 / 笔记的样子在子项目 3 Task 4 画：在那之前只有 LeetCode 题页算「在题上」，别的照旧 openProblem
    return state.currentCard?.platform === "leetcode"
      ? t("empty.noneForProblem")
      : t("empty.openProblem");
  }
  switch (state.queue.kind) {
    case "libraryEmpty":
      // 「我还没读到题库」≠「今天没事做」。两种都显示空列表，但说的不是一件事。
      return t("empty.libraryLoading");
    case "notPlanned":
      // §7：不拿旧计划改个日期冒充今天。
      return t("empty.notPlanned");
    case "ready":
      return t("empty.nothingDue");
  }
}

function notesFor(state: PanelState): NoteView[] {
  const notes: NoteView[] = [];

  // 授权丢了：主界面说一句 + 给入口，**即使 outbox 是空的** —— 否则没东西要推的那几个
  // 小时里，人不知道下一次做的题已经推不上去了。设置页上不说：那里的卡已经说了。
  const c = state.connection;
  const authLost = c.kind === "needsAuth" && c.reason !== "never" && state.tab !== "settings";
  if (authLost) {
    notes.push({
      // 比设置页那句短：这里一行要和按钮挤在 330px 里
      text: t("conn.lostShort", { why: t(c.reason === "expired" ? "conn.why.expired" : "conn.why.revoked") }),
      bad: true,
      actions: [{ label: t("note.reauth"), type: "reauth" }],
    });
  }

  switch (state.sync.kind) {
    case "pending":
      // 本地落盘和进 GitHub 是两件事，合成一个「已保存」是在骗人（§1.2 链路 B）。
      notes.push({ text: t("note.pending", { n: state.sync.count }), bad: false, actions: [] });
      break;
    case "synced":
      notes.push({ text: t("note.synced"), bad: false, actions: [] });
      break;
    case "overwroteRemote":
      // 一句话，**没有按钮**（2026-12-01 定：不让人在两版之间选）。
      // 必须说清两件事：覆盖发生了、旧的那版还找得回来 ——
      // 只说前者会让人以为东西没了。
      notes.push({
        text: t("note.overwrote"),
        bad: false,
        actions: [],
      });
      break;
    case "failed":
      // 同一件事不挂两个「去重新授权」：授权丢了那条已经说了
      if (authLost && state.sync.action === "reauth") break;
      // 笔记页上撞号由下面那条带按钮的说（idTakenNote），这里不重复
      if (state.sync.action === "idTaken" && state.tab === "problem" && state.idTaken) break;
      notes.push({
        text: t("note.syncFailed", { reason: state.sync.reason }),
        bad: true,
        // 建卡撞号不给「重试」：远端那张一直在，重试只会再被拒。出口（丢弃 / 重新建一张）在笔记页上，
        // 这里给一个去那儿的（showCard：侧栏切到笔记页显示那张卡）
        actions: state.sync.action === "idTaken"
          ? idTakenGo(state.idTaken?.cardId ?? state.sync.cardId)
          : [
          // 「去重新授权」= 切到设置 + 开始授权，**一条消息**（后台的 reauth 做两件事）。
          // 原先是「重新授权」发 startAuth：回来的码被面板扔掉，点了没反应（spec §一）。
          state.sync.action === "reauth"
            ? { label: t("note.reauth"), type: "reauth" as const }
            : { label: t("common.retry"), type: "retry" as const },
        ],
      });
      break;
    case "never":
      break;
  }

  // 建卡撞号的出口（Task 2 的 resolveIdTaken）：只在笔记页给按钮 —— 这是那张卡的事
  if (state.tab === "problem" && state.idTaken) notes.push(idTakenNote(state.idTaken));

  // 「更早的历史未采集（首次只回溯了 N 天）」不再出提示（2026-12-03 用户：删掉）——
  // 回溯范围和补到哪了，设置 › LeetCode 的「回溯」行已经写着，这条和它重复、而且不跟着设置变。

  // 题单读坏了要说出来（§8.2：保留上次有效版本**并显示错误**）。不标 bad ——
  // 题单还能用，只是有几行没读懂，这不是一个需要立刻处理的故障。
  for (const e of state.scope.listErrors) {
    notes.push({ text: e.text, bad: false, actions: [] });
  }

  // 一次性的那句话。放在最后 —— 同步状态是常驻信息，这句是刚发生的事。
  if (state.notice) {
    notes.push({ text: state.notice.text, bad: state.notice.bad, actions: [] });
  }
  return notes;
}

/** 今天 / 设置 tab 上撞号那条：「到笔记页处理」（不知道是哪张卡就不给） */
function idTakenGo(cardId: string | undefined): NoteAction[] {
  return cardId === undefined ? [] : [{ label: t("idTaken.goNote"), type: "showCard", payload: { cardId } }];
}

/**
 * 撞号那张卡：隔离中（推不上去）或放弃后留下的那份，两个出口。
 * 「丢弃」= 本机这张连同写的一起扔；「重新建一张」= 换个 cardId 再建（同名带后缀，远端那张不碰）。都是一条消息
 */
function idTakenNote(x: NonNullable<PanelState["idTaken"]>): NoteView {
  return {
    text: t(x.quarantined ? "idTaken.quarantined" : "idTaken.kept", { title: x.title }),
    bad: true,
    actions: [
      { label: t("idTaken.drop"), type: "resolveIdTaken", payload: { cardId: x.cardId, action: "drop" } },
      { label: t("idTaken.recreate"), type: "resolveIdTaken", payload: { cardId: x.cardId, action: "recreate" } },
    ],
  };
}

/**
 * 切到轮次前的那一句（轮次 spec 流程 1）。天数向上取整：61 道每天 20 道是 4 天，不是 3.05。
 * 空范围单独说 —— 「第 1 轮 0 道，约 0 天过完」读起来像出了错。
 */
export function roundPreviewText(size: number, cap: number, _number?: number): string {
  if (size === 0) return t("round.empty");
  return t("round.preview", { size, cap, days: Math.ceil(size / Math.max(cap, 1)) });
}

const timeOptions = (): Array<{ value: string; label: string }> => [
  { value: "all", label: t("set.any") },
  { value: "30", label: t("set.last30") },
  { value: "7", label: t("set.last7") },
];


function mainListTitle(sc: ScopeView | undefined): string | null {
  const id = sc?.mainListId;
  if (!id) return null;
  return sc.options.lists.values.find((l) => l.listId === id)?.title ?? null;
}

/** 「NeetCode 250 · 63/250」：学习计划带进度（做过 = 本地有卡片）。进度没算出来时只显示名字 */
function planLabel(sc: ScopeView, listId: string): string {
  const ref = sc.options.lists.values.find((l) => l.listId === listId);
  const title = ref?.title ?? listId;
  const done = sc.mainListProgress;
  return done && ref?.size ? `${title} · ${done.done}/${ref.size}` : title;
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((x) => b.includes(x));

function settingsFor(state: PanelState, now: number): SettingsView {
  const connected = state.connection.kind === "connected";
  const sc = state.scope;

  // 解禁判据是**数据**，不是写死的常量：有题单才解开新题那张卡，
  // 索引里有公司数据才解开公司那一行。
  const listsReason = sc.options.lists.reason;
  const hasLists = listsReason === null;

  // 「内容」三档：新 / 旧 / 新+旧（spec any-content §8；值仍是 new / review / learn）
  const mode: SettingRow = {
    kind: "seg", title: t("set.content"), disabled: !hasLists, note: listsReason,
    current: state.practiceMode, action: "setPracticeMode",
    options: [
      // 「只复习」本身不需要清单，但没有清单时整行都不可动 ——
      // 一行里两档能点一档不能点，比整行灰着更难理解。
      { value: "new", label: t("set.optNew"), disabled: !hasLists },
      { value: "review", label: t("set.optOld"), disabled: !hasLists },
      { value: "learn", label: t("set.optBoth"), disabled: !hasLists },
    ],
  };

  const platforms = sc.platforms;
  // 属性卡（新旧共用的筛选，spec any-content §7–§8）：行按 scopeRows（spec 2026-12-03），
  // 隐藏的不出。末尾 重置、属性 编辑 ›
  const attrs = sc.attrs;
  const nameOf = (k: string): string => attrNameOf(k, attrs?.names);
  const hasGroup = (g: string): boolean => sc.options.tags.values.some((t) => t.startsWith(`${g}/`));
  const picked = (g: string): string[] => sc.tags.filter((t) => t.startsWith(`${g}/`)).map((t) => t.slice(g.length + 1));
  // × = 筛选里去掉这一个值，别的原样（setScope 是整组替换）
  const dropTag = (raw: string) => ({ v: 1, type: "setScope", target: { kind: "tags" }, values: sc.tags.filter((t) => t !== raw) });
  const pickedRemoves = (g: string) => sc.tags.filter((t) => t.startsWith(`${g}/`)).map(dropTag);
  const companyReason = sc.attrOptions[COMPANY_ATTR]?.reason ?? null;
  const difficultyOptions = sc.attrOptions[DIFFICULTY_ATTR];
  const pickedDifficulties = sc.byAttr[DIFFICULTY_ATTR] ?? [];
  const UNLIMITED = t("set.any");
  const rowFor = (key: string): SettingRow | null => {
    switch (key) {
      case "@platform":
        // 常显示（2026-12-03 用户：自建的内容总会有，照稿子）。旧状态里没有 platforms 才不出
        return platforms
          ? { kind: "tags", title: t("attr.source"), disabled: false, note: null, tip: t("attr.sourceTip"),
              tags: platforms.selected.filter((p) => platforms.options.values.includes(p)).map((p) => platformLabel(p, { names: platforms.names })),
              removes: platforms.selected.filter((p) => platforms.options.values.includes(p))
                .map((p) => ({ v: 1, type: "setReviewPlatforms", values: platforms.selected.filter((x) => x !== p) })),
              empty: UNLIMITED,
              action: "openPicker:platforms" }
          : null;
      case "公司":
        return { kind: "tags", title: nameOf("公司"), disabled: !hasGroup("公司"),
          note: companyReason?.startsWith("正在补") ? companyReason
            : hasGroup("公司") ? null : companyReason,
          tags: picked("公司"), removes: pickedRemoves("公司"), empty: UNLIMITED, action: "openPicker:companies" };
      case "题型":
        return { kind: "tags", title: nameOf("题型"), disabled: !hasGroup("题型"), note: sc.options.tags.reason,
          tags: picked("题型"), removes: pickedRemoves("题型"), empty: UNLIMITED, action: "openPicker:techniques" };
      // 难度：按属性 "难度" 筛（存原值，界面按 Easy / Med. / Hard 显示）
      case DIFFICULTY_ATTR:
        return difficultyOptions
          ? { kind: "tags", title: t("attr.difficulty"), disabled: difficultyOptions.reason !== null, note: difficultyOptions.reason,
              tags: pickedDifficulties.map((d) => difficultyOf(d).label),
              removes: pickedDifficulties.map((d) => ({ v: 1, type: "setScope", target: { kind: "attr", attr: DIFFICULTY_ATTR }, values: pickedDifficulties.filter((x) => x !== d) })),
              empty: UNLIMITED, action: "openPicker:difficulties" }
          : null;
      case "@lists":
        return { kind: "tags", title: t("attr.lists"), disabled: !hasLists, note: listsReason,
          tags: sc.lists.map((l) => l.title),
          removes: sc.lists.map((l) => ({ v: 1, type: "setScope", target: { kind: "lists" }, values: sc.lists.filter((x) => x.listId !== l.listId).map((x) => x.listId) })),
          empty: UNLIMITED, action: "openPicker:lists" };
      default:
        // 用户建的属性：和公司 / 题型同一套（筛选按「属性/值」）。还没有值的新属性也出，灰着
        return { kind: "tags", title: key, disabled: !hasGroup(key), note: hasGroup(key) ? null : t("set.noAttrNotes"),
          tags: picked(key), removes: pickedRemoves(key), empty: UNLIMITED, action: `openPicker:attr:${key}` };
    }
  };
  const order = attrs?.order ?? ["@platform", "公司", "题型", DIFFICULTY_ATTR, "@lists"];
  // 属性（公司 / 题型 / 用户建的）的值不算标签（spec any-content §7）
  const attrKeys = new Set(["公司", "题型", ...order.filter((k) => !k.startsWith("@"))]);
  const isAttr = (t: string): boolean => attrKeys.has(t.split("/")[0]!);
  const attrRows: SettingRow[] = [
    ...order
      .filter((k) => !(attrs?.hidden ?? []).includes(k))
      .flatMap((k) => {
        const r = rowFor(k);
        return r ? [{ ...r, rowKey: k }] : [];
      }),
    // ✎ / ↻ 替换原来的「重置 清空」「属性 编辑 ›」两行（稿子 2092）。↻ 只管这张卡：
    // 什么都没选（来源是缺省）时不能点
    { kind: "tools", title: t("set.attrs"), disabled: false, note: null,
      edit: attrs ? "openPicker:attrEditor" : null,
      clearDisabled: !(sc.tags.some(isAttr) || Object.keys(sc.byAttr).length > 0 || sc.lists.length > 0 ||
        (platforms !== undefined && !sameSet(platforms.selected, DEFAULT_REVIEW_PLATFORMS))) },
  ];
  // 标签卡：只有正文里的 #标签
  const tagRows: SettingRow[] = [
    { kind: "tags", title: t("set.tags"), disabled: !sc.options.tags.values.some((t) => !isAttr(t)),
      note: sc.options.tags.values.some((t) => !isAttr(t)) ? null : t("set.noTags"),
      // 稿子：标签带 #（正文里就是这么写的），和属性的值区分开
      tags: sc.tags.filter((t) => !isAttr(t)).map((t) => `#${t}`),
      removes: sc.tags.filter((t) => !isAttr(t)).map(dropTag),
      empty: UNLIMITED, action: "openPicker:tags" },
  ];

  // 复习卡 = 这条队列的整条管道：范围（从题库里挑哪些）→ 额度（今天几道）
  // → 节奏（做完之后怎么排）。
  //
  // 范围在**卡里面**而不是另起一张卡：它是管道的第一段。独立成卡会被读成
  // 「管全局」，而新题只按题单顺序取，根本不受范围约束。
  // 旧（复习）卡：时间（只对复习有意义）→ 额度 → 节奏。清单挪进了属性卡（稿子）
  const reviewRows: SettingRow[] = [
    { kind: "select", title: t("set.time"), rowKey: "time", disabled: false, note: null, tip: t("set.timeTip"),
      value: sc.time.kind === "all" ? "all" : String(sc.time.days),
      options: timeOptions(), action: "setScopeTime" },
    { kind: "num", title: t("set.cap"), rowKey: "cap", disabled: false, note: null,
      value: state.policy.dailyCap, unit: t("set.unit"), action: "setDailyCap" },
    // 切方式要产生一条推得上去的 PolicyActivated —— 没连仓库就和间隔阶梯一样整行禁用
    { kind: "seg", title: t("set.method"), rowKey: "method", disabled: !connected, note: connected ? null : t("set.notConnected"),
      tip: t("set.methodTip"),
      current: state.policy.method, action: "pickMethod",
      apply: { intervals: state.policy.intervals, dailyCap: state.policy.dailyCap,
               timezone: state.policy.timezone, roundSize: state.policy.roundSize,
               nextNumber: state.policy.nextRoundNumber ?? (state.round?.number ?? 0) + 1 },
      options: [
        { value: "interval", label: t("set.ladder"), disabled: false },
        { value: "round", label: t("set.rounds"), disabled: false },
      ] },
    // 间隔阶梯属于阶梯复习，轮次进度属于轮次复习 —— 两行**互斥**，
    // 稿子第 2116 行：`$('#interval-settings').hidden=rounds`。
    ...(state.policy.method === "round"
      ? ([
          // 只有进度，不写第几轮；改范围立刻生效，所以也没有「开新一轮」（用户 2026-12-02）
          { kind: "text", title: t("set.roundProgress"), rowKey: "ladder", disabled: false,
            note: state.round && state.round.missing > 0 ? t("set.unreadable", { n: state.round.missing }) : null,
            value: state.round
              ? `${state.round.done} / ${state.round.total}`
              : t("set.roundDone"),
            dot: null },
        ] as SettingRow[])
      : [{ kind: "pills", title: t("set.interval"), rowKey: "ladder", disabled: !connected, tip: t("set.intervalTip"),
           note: connected ? null : t("set.notConnected"),
           current: state.policy.intervals,
           apply: { dailyCap: state.policy.dailyCap, timezone: state.policy.timezone },
         } as SettingRow]),
  ];

  // 新题卡：它的「范围」只有一份题单（题单本身就是一次选择），
  // 「节奏」没有旋钮（顺序由题单定）。短是结论，不是省略。
  const freshRows: SettingRow[] = [
    // 2026-12-02 用户：下拉框改成「选择 ›」+ 选择题单页（可搜、单选、「不选」、最后一行「新建题单」）。
    // 没有题单也能点进去：那页底下就是「新建题单」
    { kind: "tags", title: t("set.plan"), rowKey: "plan", disabled: false, note: listsReason, tip: t("set.planTip"),
      tags: sc.mainListId ? [planLabel(sc, sc.mainListId)] : [],
      action: "openPicker:mainList" },
    { kind: "num", title: t("set.dailyNew"), rowKey: "newCap", disabled: !hasLists, note: listsReason,
      value: state.newGoal, unit: t("set.unit"), action: "setNewGoal" },
  ];

  const prefs: SettingRow[] = [
    { kind: "seg", title: t("settings.language"), disabled: false, note: null, current: state.language ?? "system",
      action: "setLanguage",
      options: [
        { value: "system", label: t("settings.followSystem"), disabled: false },
        { value: "zh", label: "中文", disabled: false }, // 语言名用本族语，两种界面下都一样
        { value: "en", label: "EN", disabled: false },
      ] },
    { kind: "seg", title: t("set.appearance"), disabled: false, note: null, current: state.appearance,
      action: "setAppearance",
      options: [
        { value: "system", label: t("settings.followSystem"), disabled: false },
        { value: "light", label: t("set.light"), disabled: false },
        { value: "dark", label: t("set.dark"), disabled: false },
      ] },
  ];

  const repo: SettingRow[] = [
    { kind: "text", title: t("set.repo"), disabled: false, note: null,
      value: connected && state.connection.kind === "connected"
        ? `${state.connection.owner} / ${state.connection.repo}`
        : t("set.notConnectedShort"),
      dot: null },
    { kind: "text", title: t("set.sync"), disabled: false, note: null,
      value: syncLabel(state.sync), dot: state.sync.kind === "failed" ? "bad" : "ok" },
  ];

  // LeetCode 单独一组（2026-12-02 用户定）：开关 + 账号 + 回溯。关掉只剩一句说明
  const lc = state.leetcode ?? { on: true, account: null, lastRunAt: null };
  const leetcode: SettingRow[] = [
    { kind: "switch", title: "LeetCode", disabled: false, on: lc.on, action: "setLeetcode",
      tip: t("lc.tip"),
      note: lc.on ? null : leetcodeOffNote() },
  ];
  if (lc.on) {
    const signedOut = state.capture.kind === "signedOut";
    leetcode.push(
      { kind: "text", title: t("lc.account"), disabled: false, note: null,
        value: signedOut ? t("lc.signedOut") : lcAccountLabel(lc.account, lc.lastRunAt, now),
        dot: signedOut || state.capture.kind === "failure" ? "bad" : null },
      // 回溯：首次只采最近 3 天，这里往回补（3天 = 不补）。进度写在下面那行小字里，
      // 不另起「迁移历史」行、没有暂停（2026-12-02 新稿：选「3天」就是停）
      { kind: "seg", title: t("lc.backfill"), disabled: !connected, tip: t("lc.backfillTip"),
        note: connected ? backfillNote(state.backfill, state.firstCapture ?? null) : null,
        current: state.backfill?.target ?? "off", action: "setBackfill",
        options: [
          { value: "off", label: t("lc.d3"), disabled: !connected },
          { value: "30", label: t("lc.d30"), disabled: !connected },
          { value: "90", label: t("lc.d90"), disabled: !connected },
          { value: "all", label: t("lc.all"), disabled: !connected },
        ] },
    );
  }

  // 用不上的那张卡**不存在**，不是压暗：压暗的意思是「能改但今天不生效」，
  // 而这里的意思是「这一档根本没有这组设置」。
  return {
    first: connected ? "rules" : "connection",
    mode,
    attrs: state.practiceMode === "new" ? null : { rows: attrRows },
    tags: state.practiceMode === "new" ? null : { rows: tagRows },
    review: state.practiceMode === "new" ? null : { rows: orderByKeys(reviewRows, sc.attrs?.cardRows?.review) },
    draggable: connected && sc.attrs !== undefined,
    fresh:
      state.practiceMode === "review"
        ? null
        : { rows: orderByKeys(freshRows, sc.attrs?.cardRows?.fresh), note: "" /* 稿子：卡底说明用户要求不显示（行名说明里有） */ },
    // 反馈放设置最底下（用户 2026-12-02 定）：低频，不在标题栏占位。没连仓库也能用
    prefs: [{ rows: prefs }, { rows: repo }, { rows: leetcode }, { rows: [
      // 「导入题解」+「复制 prompt」不是设置项（2026-12-02 用户定）：连上之后最上面那张卡（importOffer）
      { kind: "link", title: t("set.feedback"), disabled: false, note: null, label: t("set.writeFeedback"), action: "openFeedback" },
    ] }],
    scope: sc,
    // 编辑属性要写仓库：没连上时只能看
    canEditAttrs: connected,
    connectionNote: connectionNote(state.connection),
    connection: connectionCard(state.connection, now),
    repoChoice: state.connection.kind === "needsRepo" ? state.connection : null,
    appearance: state.appearance,
  };
}

/**
 * 引导整屏（设计稿 first-migration ①）：从没连上过的新用户还没连上。连上后直接到设置页（②），
 * 首次采集的进度写在「回溯」下面，不再有「最近 3 天」大数字屏。
 * 这时面板只画 K 顶栏 + 这一张卡，不管当前 tab —— 别的设置都要等它。
 */
function onboardingFor(state: PanelState, now: number): PanelView["onboarding"] {
  // 「进入」之后先把笔记导完再进去（2026-12-02 用户）：整屏一张卡，带进度
  const loading = state.libraryLoading;
  if (loading) {
    const text = loading.total > 0 ? t("onb.importingN", { done: loading.done, total: loading.total }) : t("onb.importing");
    return { connection: enteringCard(text, loading.total > 0 ? loading.done / loading.total : null), repoChoice: null };
  }
  // 新用户点了「进入」、后台在检查仓库：也留在这一屏
  if (!state.connectedBefore && state.connection.kind === "needsConnect") {
    return { connection: enteringCard(t("onb.connecting"), null), repoChoice: null };
  }
  // 连上过的人：授权失效 / 重连失败不是「引导」，留在主界面（今天的队列还在本机）
  const connection = state.connectedBefore ? null : connectionCard(state.connection, now);
  if (connection) return { connection, repoChoice: state.connection.kind === "needsRepo" ? state.connection : null };
  // 「有以前的笔记吗？」那一屏没了（2026-12-02 用户）：导入在选仓库那屏第 3 步
  return null;
}

/**
 * 「回溯」下面那行小字（稿子 .backfill-progress）：「已迁移 x / 总数 道 · 正在补」。
 * x = 已在仓库里的题数（library 条数），总数 = 目录里的 num_solved（还没拉到就只写 x 道）。
 * 补完写「已补完」；选了 3天写「已停」；退避等待时带上后台那句「暂停到 …（原因）」——
 * 它是 backfillLabel 的最后一段。
 */
function backfillNote(bf: PanelState["backfill"], first: PanelState["firstCapture"] | null): string {
  // 首次采集（最近 3 天）还在跑：先说它（连上就到设置页，看的就是这一行）
  if (first && !first.finished && first.total > 0) return t("bf.first", { done: first.done, total: first.total });
  const x = bf?.inRepo ?? 0;
  const total = bf?.solvedTotal ?? null;
  if (bf?.status === "done") return t("bf.done", { x });
  const head = total !== null ? t("bf.headN", { x, total }) : t("bf.head", { x });
  if ((bf?.target ?? "off") === "off") return t("bf.stopped", { head });
  if (bf?.status === "paused") {
    const last = bf.label.split(" · ").pop() ?? "";
    const note = bf.pausedNote !== undefined ? bf.pausedNote : last.startsWith("暂停到") ? last : null;
    if (note) return `${head} · ${note}`;
  }
  return t("bf.running", { head });
}

export const leetcodeOffNote = (): string => t("lc.offNote");

/** 「echo · 3 分钟前同步」。没采到过就只写名字；名字也没有写「还没同步过」 */
export function lcAccountLabel(account: string | null, lastRunAt: number | null, now: number): string {
  const when = lastRunAt === null ? null : agoLabel(now - lastRunAt);
  if (account && when) return t("lc.accountSynced", { account, when });
  if (account) return account;
  return when ? t("lc.synced", { when }) : t("lc.never");
}

function agoLabel(sec: number): string {
  if (sec < 60) return t("ago.now");
  if (sec < 3600) return t("ago.min", { n: Math.floor(sec / 60) });
  if (sec < 86400) return t("ago.hour", { n: Math.floor(sec / 3600) });
  return t("ago.day", { n: Math.floor(sec / 86400) });
}

function syncLabel(sync: PanelState["sync"]): string {
  switch (sync.kind) {
    case "synced": return t("sync.synced");
    case "pending": return t("sync.pending", { n: sync.count });
    case "failed": return sync.reason;
    case "overwroteRemote": return t("sync.overwrote");
    case "never": return t("sync.never");
  }
}

/**
 * `now` 只用来算授权码还剩几分钟。默认取钟 —— 测试传一个固定值。
 */
export function viewFor(state: PanelState, now: number = Math.floor(Date.now() / 1000)): PanelView {
  setLang(state.lang ?? "zh");
  const rows = state.tab === "settings" ? [] : rowsFor(state);
  return {
    tab: state.tab,
    appearance: state.appearance,
    rows,
    // 题解卡在时不出空态：「这里会跟着切过去」和一张真的题解卡同时出现是自相矛盾。
    // 真扩展里 LeetCode 的 currentCard 和 recap 总是一起有/一起没有，但视图模型不该允许
    // 这个组合存在（真机截图上它就同时出现了）。
    empty:
      state.tab === "settings" || (state.tab === "problem" && (state.recap || state.newCard))
        ? null
        : emptyFor(state, rows.length),
    emptyAction:
      state.tab !== "settings" &&
      !(state.tab === "problem" && (state.recap || state.newCard)) &&
      rows.length === 0 &&
      state.connection.kind !== "connected"
        ? { label: t("empty.goSettings"), type: "setTab", payload: { tab: "settings" } }
        : null,
    notes: notesFor(state),
    settings: state.tab === "settings" ? settingsFor(state, now) : null,
    recap:
      state.tab === "problem" && state.recap
        ? recapFor(state.recap, state.attrSlotNote, state.scope.attrs, state.scope.platforms?.names)
        : null,
    recapEditor:
      state.tab === "problem" && state.recapEditor ? recapEditorFor(state.recapEditor) : null,
    newCard: state.tab === "problem" && !state.recap && state.newCard ? newCardFor(state.newCard) : null,
    todayMenu: state.tab === "today" ? todayMenuFor(state.daily, state.attrSlot, slotOptions(state.scope.attrs)) : null,
    shareDaily: state.tab === "today" && state.daily.rows.length > 0 ? shareDailyFor(state.daily, state.scope.platforms?.names) : null,
    shareRecap: state.tab === "problem" && state.recap ? shareRecapFor(state.recap, state.daily.account, state.scope.platforms?.names) : null,
    search: state.tab === "today" && state.queue.kind === "ready",
    onboarding: onboardingFor(state, now),
  };
}

const tools = (): Array<{ md: ToolMark; label: string; title: string }> => [
  { md: "bold", label: "B", title: t("ed.bold") },
  { md: "ul", label: "☰", title: t("ed.ul") },
  { md: "ol", label: "1.", title: t("ed.ol") },
  { md: "hl", label: "A", title: t("ed.hl") },
  { md: "code", label: "</>", title: t("ed.code") },
  // 稿子 2043：图标按钮（dom.ts 画 svg），label 空
  { md: "link", label: "", title: t("ed.link") },
];

export function newCardFor(c: NonNullable<PanelState["newCard"]>): NewCardView {
  const draft = c.draft;
  const label = srcLabel(c.url);
  return {
    url: c.url,
    chip: platformLabel("web", { url: c.url }),
    src: { href: c.url, label },
    emptyText: t("recap.notWritten"),
    write: t("recap.write"),
    title: draft?.title || c.title,
    titleLabel: t("note.titleLabel"),
    placeholder: t("note.placeholder"),
    started: draft !== null,
    editor: {
      cardId: "",
      dir: "",
      images: draft?.images ?? {},
      text: draft?.text ?? "",
      count: countChars(draft?.text ?? ""),
      stateText: draft ? t("ed.saved") : t("ed.fresh"),
      tools: tools(),
    },
  };
}

export function recapEditorFor(editor: RecapEditorState): RecapEditorView {
  return {
    cardId: editor.cardId,
    dir: editor.dir,
    images: editor.images,
    text: editor.text,
    count: countChars(editor.text),
    // 稿子的三段文案，逐字
    stateText:
      editor.state === "fresh"
        ? t("ed.fresh")
        : editor.state === "saving"
          ? t("ed.saving")
          : t("ed.saved"),
    tools: tools(),
  };
}

export type { UnixSeconds };
