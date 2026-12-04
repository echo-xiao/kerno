// src/platforms/types.ts
import type { CardId } from "../domain/types.js";
import type { SourceHost } from "./host.js";

export type { SourceHost } from "./host.js";

/**
 * 平台适配器（spec 2026-12-03-kerno-adapters-pipeline-design §3；总体 spec §5.1）。
 *
 * 接口一次定全；这一轮实现到 platform / displayName / match / cardIdFor / detectTab，
 * 其余可选字段（urgentReasons、jobs、search、permissions）后面的任务再填。
 */
export interface SourceRef {
  /** = meta.source.platform："leetcode" | "deepml" | "note" | "web"（spec §5 表） */
  platform: string;
  /** 平台里的编号。LeetCode 是 slug（链接里只有 slug，题号要查本地题库）；web 是归一化网址 */
  externalId: string;
  url: string;
}

/**
 * 适配器看得到的一张本机卡片。`store/db.ts` 的 `LibraryEntry` 结构上就满足它 ——
 * platforms/ 不 import store/（boundary.test），所以这里只列用得到的几个字段。
 */
export interface LocalCard {
  cardId: CardId;
  title?: string;
  source?: { url: string; platform: string };
  lc?: { problemId: number; slug: string };
}

/** 全是本机数据：题库 + kv 读（spec §3）。cardIdFor / search 只能看这些，不发请求 */
export interface LocalCtx {
  library: readonly LocalCard[];
  /**
   * 本适配器自己的 kv。键**不带**前缀，自动加 `kvPrefix`（和 SourceHost.kv 一样：原来这里要全名、
   * host.kv 要短名，写错只会静默读空 —— 子项目 2 总审查）。生产里由 background/localCtx.ts 建
   */
  kv: (key: string) => unknown;
  /**
   * 本机的题单（核心 kv `lists`，仓库 lists/*.md 读出来的行）。只有搜索给：来源自己的清单不在本机时，
   * 退回题单里找（搬家前 catalog.ts 的兜底，搜索框不能变成死的）。只取搜索要的那几个字段
   */
  lists?: ReadonlyArray<{ items: ReadonlyArray<{ problemId?: number; slug?: string; label?: string; difficulty?: string }> }>;
}

/** 当前标签页对应的卡（适配器给的那部分；platform / isNew 由 background 补） */
export interface TabCard {
  /** null = 本机还没有这张卡 */
  cardId: CardId | null;
  title: string;
  /** 这页的规范链接（网页是归一化网址；LeetCode 是题目页） */
  url: string;
  /** LeetCode 卡才有 */
  lc?: { problemId: number; slug: string };
}

export interface JobOutcome {
  requests: number;
  loginState?: string;
}

export interface JobFacts {
  reason: string;
  capture: boolean;
  legacy: boolean;
  enabled: boolean;
  loginState: string | null;
  /** 同一轮里本来源前面 job 的结果（「标签这轮问过就不翻历史」） */
  earlier: Record<string, JobOutcome>;
}

export interface AdapterJob {
  /** "capture" | "tags" | "catalog" | "history" */
  name: string;
  /** 只在定时心跳跑 */
  alarmOnly: boolean;
  /** 一轮最多几个请求；null = job 自己有上限 */
  maxRequests: number | null;
  /** 纯函数：这一轮能不能跑 */
  allowed(f: JobFacts): boolean;
  run(host: SourceHost, f: JobFacts): Promise<JobOutcome>;
}

/** 来源自己的清单里搜到的一条（spec 2026-12-03-kerno-generic-ui §4）。LeetCode：题目清单里的一道题 */
export interface SearchHit {
  ref: SourceRef;
  /** 行上显示的样子（LeetCode：`{题号}. {题名}`） */
  title: string;
  /** 本机对应的卡（有没有都给按规则算出的 id —— LeetCode 走 lcCardIdOf 那一条）；算不出 → null */
  cardId: CardId | null;
  difficulty: string | null;
  paidOnly: boolean;
}

/** 只声明，子项目 3 用 */
export interface ContentScriptSpec {
  matches: string[];
  js: string[];
}

export interface PlatformAdapter {
  /** "leetcode" | "web" | "note" */
  platform: string;
  /** 默认显示名（改名在子项目 3） */
  displayName: string;
  /** 本来源在本机 kv 里的前缀（含冒号，LeetCode 是 `lc:`）：SourceHost.kv / LocalCtx.kv 自动加它 */
  kvPrefix: string;
  /** 来源开关（设置页）。不给 = 一直开着。只读本机 kv，不发请求 */
  enabled?(host: SourceHost): Promise<boolean>;
  /** 认得这个链接就给出 SourceRef，否则 null。纯函数，不发请求 */
  match(url: string): SourceRef | null;
  /** 这个来源条目在本机对应哪张卡。纯函数，只查本机；没有 → null */
  cardIdFor(ref: SourceRef, ctx: LocalCtx): CardId | null;
  /**
   * 这个网址归不归我（不管认不认得是哪一条）。归我而 match 不认 = 「无卡」，**不落给后面的适配器** ——
   * LeetCode 的列表页、提交页不该被 web 兜成「写一条」（spec 2026-12-03-kerno-generic-ui §3.1）
   */
  owns?(url: string): boolean;
  detectTab?(tab: { url: string; title: string }): SourceRef | null;
  /**
   * 当前标签页 → 卡（标题、规范链接、cardId）。不给就用通用的：cardIdFor + 题库标题 / 页面标题 + 归一化网址
   * （background/currentCard.ts）。纯函数，只查本机
   */
  tabCard?(ref: SourceRef, tab: { url: string; title: string }, ctx: LocalCtx): TabCard;
  /**
   * 认当前标签页（detectTab / tabCard / cardIdFor）要读的 kv 短名。给了就只读这几个键，不给读整个前缀。
   * 每次切标签页、每次跳转都走这里：LeetCode 前缀下有几千条的 lc:catalog，不该为一个 slugMap 反序列化它
   * （store/db.ts 的 catalogDifficulty 为同一件事做了缓存）
   */
  tabKeys?: readonly string[];
  /** 这些触发绕过本来源的最小间隔 */
  urgentReasons?: readonly string[];
  jobs?: readonly AdapterJob[];
  /**
   * 「今天」搜索框里，本机卡之后接着搜这个来源自己的清单（spec 2026-12-03-kerno-generic-ui §4）。
   * **只读 ctx，不发请求**：每敲一下（停 150ms）就来一次，联网会被限流封号（记忆 never-risk-rate-limits）。
   * `stored: false` = 本机还没有这份清单（面板说一句「只搜了你的卡和题单」），hits 是退回题单里找到的
   */
  search?(q: string, ctx: LocalCtx): Promise<{ hits: SearchHit[]; stored: boolean }>;
  /** search 要读的 kv 短名（同 tabKeys）：只读这几个，不为一次搜索读整个前缀 */
  searchKeys?: readonly string[];
  permissions?: { hosts: string[]; contentScripts?: ContentScriptSpec[] };
}
