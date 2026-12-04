import type { Round } from "../practice/round.js";
export type UnixSeconds = number;
/** 本地公历日，"YYYY-MM-DD"。日历日用字符串，时刻用 unix 秒 —— 不混用。 */
export type CivilDate = string;
/**
 * 卡片身份（spec 2026-12-02 any-content §4）= `cards/<cardId>/` 文件夹名。
 * 插件里所有「以题为键」的地方都用它；`problemId` 只是 LeetCode 卡片的一个字段。
 */
export type CardId = string;

/** 面板的三个 tab。background（activeProblem 选 tab）和 panel 共用 */
export type Tab = "today" | "problem" | "settings";

export interface SubmissionRecord {
  submissionId: string;
  /** questionFrontendId；null 表示还没解析出来，属于待分类 */
  problemId: number | null;
  slug: string;
  lang: string;
  /** 列表接口的 statusDisplay，原样存 */
  status: string;
  accepted: boolean;
  /** 列表接口的 timestamp，唯一权威来源 */
  submittedAt: UnixSeconds;
  capturedAt: UnixSeconds;
}

export type CompletionType = "NewProblemSolved" | "ReviewCompleted";

export interface CompletionEvent {
  eventId: string;
  type: CompletionType;
  occurredAt: UnixSeconds;
  recordedAt: UnixSeconds;
  /** 卡片身份。旧事件（换键之前）没有，读进来时由 problemId + slug 补上（withCardId） */
  cardId: CardId;
  /** LeetCode 完成才有这三个（笔记的完成没有题号、没有提交） */
  problemId?: number;
  slug?: string;
  submissionId?: string;
  /** 来源里的完成凭据，去重用：LeetCode = submissionId，笔记 = 那一版 card.md 的 blob sha */
  externalId?: string;
  source: "queue" | "free";
  attemptId: string | null;
  originPlanId: string | null;
  creditedPlanItems: string[];
  /** 抵扣了哪一轮（轮次方式下）。旧事件没有这个键 = 没抵扣轮次 */
  roundId?: string | null;
  policyVersion: string;
  timezone: string;
  activityDay: CivilDate;
  writerId: string;
}

export interface Schedule {
  method: "interval" | null;
  state: "waitingForFirstReview" | "scheduled";
  stage: number | null;
  dueAt: CivilDate | null;
  lastCompletedAt: UnixSeconds | null;
  timezone: string | null;
  policyVersion: string | null;
  projectionVersion: number;
}

/** 卡片还没排过期时的投影（笔记 / 网页卡片的 meta 可能压根没写 schedule；坏的旧索引行也回退到它） */
export const UNSCHEDULED: Schedule = {
  method: null,
  state: "waitingForFirstReview",
  stage: null,
  dueAt: null,
  lastCompletedAt: null,
  timezone: null,
  policyVersion: null,
  projectionVersion: 1,
};

export interface SolutionEntry {
  file: string;
  lang: string;
  origin: "migrated" | "captured";
  submissionId: string | null;
}

/** LeetCode 卡才有：和 LeetCode 对话要用的身份（spec core-generic §3） */
export interface LcIdentity {
  problemId: number;
  slug: string;
}

/**
 * 插件内存里的一张卡（meta.json v4 解码后；spec 2026-12-03-kerno-core-generic §3）。
 * 文件格式不变，换形只在 metaCodec 里做（§3.1）。
 *
 * 索引签名在：迁移写进去的 migratedFrom 等未知字段必须透传，不能被改写丢掉。
 */
export interface CardMeta {
  schemaVersion: number;
  cardId: CardId;
  /** "leetcode" | "web" | "note" | 旧的 "custom" … = 来源平台键（any-content §5） */
  kind: string;
  title: string;
  /** 网页 / 别的平台卡的出处；LeetCode 卡可以没有（链接由 lc.slug 算） */
  source?: { url: string; platform: string };
  /**
   * 属性：键 = 属性名（attrNames.ts 的内建名或用户建的），值 = 这张卡在它下面的值。
   * 键不存在 = 没填过（LeetCode 只在这时补）；[] = 填过、清空了。
   */
  attrs: Record<string, string[]>;
  /** 正文里的 #标签（不含由属性算出来的 题型/… 公司/…） */
  tags: string[];
  schedule: Schedule;
  /** 建立时间（spec §13）。旧 meta 没有：读的时候取首次 AC */
  createdAt: UnixSeconds | null;
  /** 最后修改：AC 或保存 card.md，取较晚的。旧 meta 取最后 AC */
  updatedAt: UnixSeconds | null;
  /** 第一次 / 最近一次「完成」（LeetCode = AC；笔记 = 保存） */
  firstCompletedAt: UnixSeconds | null;
  lastCompletedAt: UnixSeconds | null;
  /** 上次计过的那一版 card.md 的 blob sha（spec any-content §3 笔记的完成信号） */
  cardSha?: string;
  review?: boolean;
  lc?: LcIdentity;
  [extra: string]: unknown;
}

export interface Coverage {
  schemaVersion: 1;
  account: string;
  newestSubmittedAt: UnixSeconds | null;
  oldestCoveredAt: UnixSeconds | null;
  lastCaptureAt: UnixSeconds;
  incomplete: boolean;
  incompleteReason: "firstCaptureLookbackLimit" | "pageLimitReached" | null;
}

export interface Journey {
  schemaVersion: number;
  /** 新连接写 "cards"；旧仓库里的 "leetcode" 照读、原样留着（core-generic §8） */
  domain?: string;
  contentRoot: string;
  createdAt: string;
  activeWriterId: string | null;
  captureEpochStartedAt: UnixSeconds | null;
  currentPolicyVersion: string | null;
  [extra: string]: unknown;
}

export interface PolicyParams {
  /** 轮次复习也走阶梯推进阶段（轮次 spec）；method 只决定「今天排哪些」 */
  method: "interval" | "round";
  intervals: number[];
  lastStageRepeats: boolean;
  overdueResetsStage: boolean;
  sameDayDedupe: "oneAdvancePerLocalDay";
  timezone: string;
}

export interface Policy extends PolicyParams {
  schemaVersion: 1;
  policyVersion: string;
  createdAt: UnixSeconds;
}

export interface CapturedOp {
  kind: "captured";
  /**
   * 收件时按 LeetCode 适配器那一条规则算好的卡（spec 2026-12-03 §5）。commitPlan 按它找 meta。
   * 题号没解析出来的没有；这一版之前排进 outbox 的也没有 —— 那些照旧按题号 + slug 算（opCardId）。
   */
  cardId?: CardId;
  record: SubmissionRecord;
  event: CompletionEvent | null;
  schedule: Schedule | null;
  code: { lang: string; content: string } | null;
  /** 仓库里还没有这道题时，新建 meta.json 用的种子 */
  metaSeed: CardMeta | null;
}

/**
 * 明确重排（§8.1）。单题改期的 `reason` 是 `"manual"`，受影响题目只有一道。
 *
 * 不记这条，投影就重建不出来 —— 重放时它会按规则算出另一个日期，
 * 而用户手动挪过的那一次完全看不见。
 */
export interface ScheduleRebased {
  eventId: string;
  type: "ScheduleRebased";
  reason: "manual";
  /** 旧事件没有（换键之前），读的时候不依赖它 */
  cardId?: CardId;
  /** LeetCode 卡片才有 */
  problemId?: number;
  fromDueAt: CivilDate | null;
  toDueAt: CivilDate;
  /** 阶段不变，但要记下当时是第几阶段 —— 重放要用 */
  stage: number | null;
  occurredAt: UnixSeconds;
  activityDay: CivilDate;
  policyVersion: string;
  timezone: string;
  writerId: string;
}

/**
 * 撤销一次误记的完成（§6.3、§8）。**追加**的事实，原事件一个字不动 ——
 * 重放时按 `voidsEventId` 把那条完成从有效历史里剔掉，再重算投影。
 */
export interface VoidedEvent {
  eventId: string;
  type: "CompletionVoided";
  voidsEventId: string;
  /** 旧事件没有（换键之前），读的时候不依赖它 */
  cardId?: CardId;
  /** LeetCode 卡片才有 */
  problemId?: number;
  occurredAt: UnixSeconds;
  /** 撤销发生在哪个当地日。用来分月落盘，不用来分额度 —— 额度看的是原事件的 activityDay */
  activityDay: CivilDate;
  writerId: string;
}

/** 规则变更事件。放在 types 里是因为 commitPlan 和后台都要认它。 */
export interface PolicyActivated {
  eventId: string;
  type: "PolicyActivated";
  fromPolicyVersion: string | null;
  toPolicyVersion: string;
  occurredAt: UnixSeconds;
  writerId: string;
}

/**
 * 每日计划。结构定义在 practice/planToday.ts，这里只声明 outbox 要搬运的形状 ——
 * types.ts 不依赖 practice/，否则 domain 会反过来认识业务。
 */
export interface PlanPayload {
  /** outbox 只认这三个字段（路径靠它们算），其余原样搬运、原样序列化。 */
  plan: { planId: string; revision: number; date: CivilDate } & Record<string, unknown>;
  /**
   * 不可变的版本快照。只在「这份计划刚被排出来/被重排」时有东西 ——
   * 抵扣一个计划项不改设置、不改题目顺序，所以它是 null：那一轮只覆盖日计划文件。
   */
  version: ({ planId: string; revision: number } & Record<string, unknown>) | null;
}

/**
 * 一道题的公司标签。`companies: []` 是「问过了，LeetCode 说这题没有标签」——
 * 和「没问过」（meta 里的 null）不是一回事，所以它要被写下去。
 */
export interface CompanyUpdate {
  cardId: CardId;
  /** 旧队列条目里还有（没有 cardId 时用它们补，core-generic §6） */
  problemId?: number;
  slug?: string;
  companies: string[];
  /**
   * LeetCode 的 topicTags（2026-12-03 起 题型 = 这个）。有这个键就**整个替换** 题型；
   * 没有这个键（旧队列条目）就不碰。
   */
  techniques?: string[];
  /** LeetCode 给的难度。非 null 就以它为准（缺了补上、不一样以 LeetCode 为准） */
  difficulty?: string | null;
  /** LeetCode 的英文题名。非空就写进 meta.title（题名一律用 leetcode.com 的英文名） */
  title?: string | null;
}

export type OutboxOp =
  | CapturedOp
  | { kind: "coverage"; coverage: Coverage }
  | { kind: "companies"; updates: readonly CompanyUpdate[] }
  /** 只放了 card.md 的 cards/<id>/ 文件夹：插件补的 meta（spec §13、core-generic §8；LeetCode 卡才有题号 / slug）。远端已有 meta 就不写 */
  | {
      kind: "seedCards";
      /**
       * fromCreate：笔记页建卡（cards.createCard）排的种子。远端已有这个 cardId 的 meta、又不是自己这条推上去的
       * → 另一台电脑同一分钟用了同一个标题（cardId 撞了）：整条不写，不盖人家的 card.md / meta（commitPlan.idCollisions）
       */
      cards: ReadonlyArray<{ cardId: CardId; problemId?: number; slug?: string; meta: CardMeta; fromCreate?: true }>;
    }
  | {
      kind: "reschedule";
      cardId: CardId;
      /** LeetCode 卡片才有（旧队列里只有这两个，没有 cardId） */
      problemId?: number;
      slug?: string;
      schedule: Schedule;
      event: ScheduleRebased;
    }
  | {
      /** 撤销一次完成：重算后的投影 + CompletionVoided，同一笔（和 reschedule 同一个形状） */
      kind: "void";
      cardId: CardId;
      /** LeetCode 卡片才有（旧队列里只有这两个，没有 cardId） */
      problemId?: number;
      slug?: string;
      schedule: Schedule;
      event: VoidedEvent;
    }
  | {
      kind: "recap";
      cardId: CardId;
      /** LeetCode 卡片才有（旧队列里只有这两个，没有 cardId） */
      problemId?: number;
      slug?: string;
      /** 要写进 card.md 的源文本 */
      text: string;
      /**
       * 打开编辑器那一刻那份文件的原文；null = 当时没有这个文件。
       * planCommit 拿它和远端的**内容**比 —— 对不上就一个字都不写（§10.2）。
       */
      baseText: string | null;
      images: Array<{ path: string; base64: string }>;
      /** 点保存的时间：写进 meta 的 updatedAt（spec §13）。旧队列里的没有 */
      savedAt?: UnixSeconds;
    }
  | {
      /**
       * 设置页「导入题解」：一次导入一条 outbox、一个 commit，几百篇也一样。
       * 已有 card.md 的题**不覆盖** —— 是否已有在 planCommit 里按基础提交的树判定。
       */
      kind: "recapImport";
      items: Array<{ cardId: CardId; problemId?: number; slug?: string; text: string }>;
    }
  | {
      /**
       * 笔记 / 网页卡片的 card.md 在别处被改了（同步时 tree 里的 sha ≠ meta.cardSha）。
       * 写回 cardSha / updatedAt，算完成时再带上新的 schedule 和完成事件（spec any-content §3、§6）。
       * 远端 meta 的 cardSha 已经是这一版 → 另一台电脑先记过了，整条丢掉，不重复计。
       */
      kind: "noteEdited";
      cardId: CardId;
      cardSha: string;
      updatedAt: UnixSeconds;
      schedule: Schedule | null;
      event: CompletionEvent | null;
    }
  /**
   * 笔记页改卡片本身的信息（spec 2026-12-03-kerno-generic-ui §3.4 setTitle / setSource）：在**远端那份**
   * meta 上改，不拿本地整份覆盖。title = 只改 meta.title（cardId 不变）；platform = 网页 ↔ 笔记，
   * kind 和 source.platform 一起换、source.url 留着。LeetCode 卡的来源不改（它的身份来自题号）。
   */
  | { kind: "cardInfo"; cardId: CardId; title?: string; platform?: "web" | "note" }
  /** 「跳过」↔「恢复复习」：meta.review = false / 去掉这个键（spec any-content §6） */
  | { kind: "review"; cardId: CardId; review: boolean }
  /**
   * 编辑属性（spec 2026-12-03 §3）：在**远端那份** meta 上加减值，不拿本地整份覆盖 ——
   * 另一台同时加的别的值不会被盖掉。一批编辑一个 op、一个 commit。
   */
  | { kind: "attrEdit"; edits: readonly AttrEdit[] }
  /** 用户建的属性改名：这些卡的 groups[from] 并进 groups[to]。公司 / 题型不走这里（只改显示名） */
  | { kind: "attrRename"; from: string; to: string; cardIds: readonly CardId[] }
  /** 只把这几个键合并进远端 journey.json（scopeRows 等），别的键不动；远端没有 journey.json 就不写 */
  | { kind: "journeyKeys"; set: Record<string, unknown> }
  | { kind: "connect"; journey: Journey; policy: Policy; event: PolicyActivated | null }
  | ({ kind: "plan" } & PlanPayload)
  /** 轮次快照（§8 plans/rounds）。和完成日志、计划同一个 commit */
  | { kind: "round"; round: Round };

export interface AttrEdit {
  cardId: CardId;
  /** 属性键：公司 / 题型 / 用户建的（不能是 @ 开头的只读属性） */
  group: string;
  add: string[];
  remove: string[];
}

export interface RepoFile {
  path: string;
  content: string;
  /**
   * 内容是什么编码。图是二进制，不标 base64 推上去就坏了
   * （GitHub 的 blob 接口按这个字段解内容）。缺省当 utf-8。
   */
  encoding?: "utf-8" | "base64";
}
