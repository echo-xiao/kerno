import { afterEach, describe, expect, it } from "vitest";
import {
  importNote,
  importPrompt,
  importResultText,
  lcAccountLabel,
  leetcodeOffNote,
  listPrompt,
  minutesLeft,
  repoCard,
  REPO_LOCAL_DEFAULT,
  roundPreviewText,
  viewFor,
  type PanelState,
} from "../../src/panel/view.js";
import { setLang } from "../../src/i18n/index.js";
import type { ConnectionStatus } from "../../src/background/uiState.js";
import { fullFixture } from "./fixtures.js";

// 用户内容：夹具里的题单名 / 标签 / 题型值（不翻译）。整串相等才放行（#标签、「题单 · 进度」是界面拼出来的整串，单列）。「中文」是语言名，按惯例两种界面都写本族语
const USER_CONTENT = new Set(["秋招冲刺", "易错", "动态规划", "二叉树", "中文", "#易错", "秋招冲刺 · 10/50"]);
// 身份不是界面文字：rowKey / removes / scope 是存的值（属性键、题型中文值），pickAttr 的 value 是显示位存的名字；
// 属性面板行的 key / slot 同理（行键、setAttrSlot 的值）
const IDENTITY_KEYS = new Set(["rowKey", "removes", "scope", "repoChoice", "payload", "key", "slot"]);
const cjk = (v: unknown, path = ""): string[] => {
  if (typeof v === "string") return /[一-鿿]/.test(v) && !USER_CONTENT.has(v) ? [`${path}: ${v}`] : [];
  if (Array.isArray(v)) return v.flatMap((x, i) => cjk(x, `${path}[${i}]`));
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    const slot = o.action === "pickAttr";
    return Object.entries(o).flatMap(([k, x]) => (IDENTITY_KEYS.has(k) || (slot && k === "value") ? [] : cjk(x, `${path}.${k}`)));
  }
  return [];
};
const en = (s: Partial<PanelState>): PanelState => ({ ...fullFixture, ...s, lang: "en", language: "en" });
const NOW = 1_000_000;

afterEach(() => setLang("zh"));

describe("英文界面", () => {
  for (const tab of ["today", "problem", "settings"] as const) {
    it(`${tab}：视图模型里没有界面汉字`, () => {
      expect(cjk(viewFor(en({ tab }), NOW))).toEqual([]);
    });
  }

  it("连接 / 同步 / 采集的各种状态也没有汉字", () => {
    const conns: ConnectionStatus[] = [
      { kind: "needsAuth", reason: "never" },
      { kind: "needsAuth", reason: "expired" },
      { kind: "needsAuth", reason: "revoked" },
      { kind: "authorizing", userCode: "AB-12", verificationUri: "https://x", expiresAt: NOW + 600, interval: 5, error: null },
      { kind: "authorizing", userCode: "AB-12", verificationUri: "https://x", expiresAt: NOW + 600, interval: 5, error: "expired" },
      { kind: "authorizing", userCode: "AB-12", verificationUri: "https://x", expiresAt: NOW + 600, interval: 5, error: "denied" },
      { kind: "authorizing", userCode: "AB-12", verificationUri: "https://x", expiresAt: NOW + 600, interval: 5, error: "failed" },
      { kind: "needsRepo", repos: null, listError: null },
      { kind: "needsRepo", repos: null, listError: "boom" },
      { kind: "needsRepo", repos: [], listError: null },
      { kind: "needsRepo", repos: [{ owner: "a", repo: "kerno-data", branch: "main", private: false }], listError: null },
      { kind: "needsConnect", owner: "a", repo: "b" },
      ...(["repoUnreachable", "signedCommitsRequired", "emptyRepo", "legacyLayout", "unknown"] as const).map(
        (problem): ConnectionStatus => ({ kind: "failed", owner: "a", repo: "b", problem, detail: "detail" }),
      ),
    ];
    const syncs: PanelState["sync"][] = [
      { kind: "never" }, { kind: "synced", at: NOW }, { kind: "overwroteRemote", cardId: "lc-0001-two-sum" },
      { kind: "failed", reason: "offline", action: "reauth" }, { kind: "failed", reason: "offline", action: "retry" },
    ];
    const bad: string[] = [];
    for (const connection of conns) {
      for (const tab of ["today", "settings"] as const) {
        bad.push(...cjk(viewFor(en({ tab, connection, connectedBefore: connection.kind === "needsRepo" ? false : true }), NOW), `${connection.kind}/${tab}`));
      }
    }
    for (const sync of syncs) bad.push(...cjk(viewFor(en({ tab: "settings", sync }), NOW), sync.kind));
    for (const capture of [{ kind: "signedOut" }, { kind: "failure" }] as const) {
      bad.push(...cjk(viewFor(en({ tab: "today", capture, queue: { kind: "libraryEmpty" } }), NOW), capture.kind));
    }
    for (const queue of [{ kind: "libraryEmpty" }, { kind: "notPlanned" }] as const) {
      bad.push(...cjk(viewFor(en({ tab: "today", queue }), NOW), queue.kind));
    }
    bad.push(...cjk(viewFor(en({ tab: "settings", practiceMode: "review", policy: { ...fullFixture.policy, method: "interval" }, leetcode: { on: false, account: null, lastRunAt: null } }), NOW)));
    bad.push(...cjk(viewFor(en({ tab: "settings", libraryLoading: { done: 1, total: 3 }, connectedBefore: false }), NOW), "loading"));
    expect(bad).toEqual([]);
  });

  it("repoCard / 说明 / prompt / 导入结果也没有汉字", () => {
    setLang("en");
    expect(cjk(repoCard({ kind: "needsRepo", repos: [], listError: null }, REPO_LOCAL_DEFAULT))).toEqual([]);
    expect(cjk([importNote(), importPrompt(), listPrompt(), leetcodeOffNote()])).toEqual([]);
    expect(cjk([importResultText(3, 2, 4, 2), importResultText(0, 0), minutesLeft(5, 10), minutesLeft(10, 5), minutesLeft(100, 10), roundPreviewText(0, 20), roundPreviewText(61, 20)])).toEqual([]);
    expect(cjk([lcAccountLabel("echo", NOW - 30, NOW), lcAccountLabel(null, NOW - 4000, NOW), lcAccountLabel(null, null, NOW)])).toEqual([]);
  });

  it("设置页：内置属性名随语言，改过名的原样；题型 chip 显示存的值（用户内容）", () => {
    const view = viewFor(en({ tab: "settings", scope: { ...fullFixture.scope, tags: ["题型/动态规划"] } }), NOW).settings!;
    const topic = view.attrs!.rows.find((r) => r.rowKey === "题型")!;
    expect(topic.title).toBe("Topic");
    expect(topic.kind === "tags" && topic.tags).toEqual(["动态规划"]);
    expect(topic.kind === "tags" && topic.removes).toEqual([{ v: 1, type: "setScope", target: { kind: "tags" }, values: [] }]);
    expect(view.attrs!.rows.find((r) => r.rowKey === "公司")!.title).toBe("Company");

    const renamed = { ...fullFixture.scope, attrs: { ...fullFixture.scope.attrs!, names: { 公司: "雇主", 题型: "题型" } } };
    expect(viewFor(en({ tab: "settings", scope: renamed }), NOW).settings!.attrs!.rows.find((r) => r.rowKey === "公司")!.title).toBe("雇主");
  });

  it("时间和日期用英文写法", () => {
    const today = viewFor(en({ tab: "today" }), NOW);
    expect(today.rows.map((r) => r.due)).toEqual(["3d", "Next 12-09", "秋招冲刺"]);
    setLang("en");
    expect(lcAccountLabel("echo", NOW - 300, NOW)).toBe("echo · synced 5 min ago");
    expect(minutesLeft(NOW + 120, NOW)).toBe("2 min left");
  });
});
