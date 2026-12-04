import { describe, expect, it } from "vitest";
import { parseMarkdown } from "../../src/content/markdown.js";
import { importNote, importResultText, shareDailyFor, shareRecapFor, viewFor, type PanelState } from "../../src/panel/view.js";
import { emptyDaily, emptyScope } from "./fixtures.js";
import type { QueueItem, QueueState } from "../../src/practice/queueView.js";
import { cardIdFor } from "../../src/domain/paths.js";

const base: PanelState = {
  tab: "today",
  notice: null,
  currentCard: null,
  connection: { kind: "connected", owner: "echo-xiao", repo: "kerno-data" },
  sync: { kind: "synced", at: 1795985489 },
  capture: { kind: "ok" },
  policy: {
    method: "interval",
    intervals: [1, 3, 7, 14, 30, 60],
    dailyCap: 20,
    timezone: "UTC",
    policyVersion: "pol-x",
    roundSize: 0,
  },
  round: null,
  appearance: "system",
  practiceMode: "review",
  newGoal: 0,
  scope: emptyScope(),
  queue: { kind: "libraryEmpty" },
  todayAc: [],
  daily: emptyDaily(),
  recap: null,
  recapEditor: null,
};

const ac = (over: Partial<PanelState["todayAc"][number]> = {}): PanelState["todayAc"][number] => ({
  // 卡片 id 跟着题号 / slug 走（和后台 state.ts 同一条规则），除非显式给了
  cardId: over.cardId ?? cardIdFor(over.problemId ?? 643, over.slug ?? "maximum-average-subarray-i"),
  problemId: 643,
  slug: "maximum-average-subarray-i",
  title: "最大平均子数组 I",
  difficulty: "Easy",
  completed: true,
  dueAt: "2026-12-02",
  ...over,
});

describe("本题 tab 的行来自今天的提交", () => {
  const onProblem = (over: Partial<PanelState> = {}) =>
    viewFor({
      ...base,
      tab: "problem",
      currentCard: { cardId: "lc-0643-maximum-average-subarray-i", platform: "leetcode", title: "最大平均子数组 I", url: "https://leetcode.com/problems/maximum-average-subarray-i/", isNew: false },
      ...over,
    });

  it("已完成用 ✓，带下次日期", () => {
    const v = onProblem({ todayAc: [ac()] });
    expect(v.rows[0]).toMatchObject({ flag: "✓", cls: "done" });
    expect(v.rows[0]!.due).toContain("12-02");
  });

  it("只归档没完成的不编下次日期", () => {
    const v = onProblem({ todayAc: [ac({ completed: false, dueAt: null })] });
    expect(v.rows[0]!.flag).toBe("·");
    expect(v.rows[0]!.due).toBeNull();
  });
});

describe("本题 tab 有题解卡时不再列提交记录（2026-12-02 真机：「为啥这个出现在本题这里了？」）", () => {
  it("那一行是 2A「本题最小版」的占位 —— 题解卡出来之后它只是重复，还显示成 slug + 未知", () => {
    const v = viewFor({
      ...base,
      tab: "problem",
      currentCard: { cardId: "lc-0022-generate-parentheses", platform: "leetcode", title: "22. 括号生成", url: "https://leetcode.com/problems/generate-parentheses/", isNew: false },
      todayAc: [ac({ problemId: 22, slug: "generate-parentheses", title: "generate-parentheses", completed: false })],
      recap: {
        cardId: cardIdFor(22, "generate-parentheses"),
        url: "https://leetcode.com/problems/generate-parentheses/", shareName: "22-generate-parentheses", title: "22. 括号生成", blocks: [], empty: null,
        source: "", images: {}, difficulty: null, dueAt: null, nextupDays: [1, 3, 7], nextupCurrent: 3,
      },
    });
    expect(v.rows).toEqual([]);
  });
});

describe("今天 tab 的空态有优先级", () => {
  it("LC 没登录是另一回事，不能说成「今天还没做题」", () => {
    const v = viewFor({ ...base, capture: { kind: "signedOut" } });
    expect(v.empty).toContain("LeetCode");
  });

  it("没连上仓库时，空态先说这个 —— 它比队列更靠前", () => {
    const v = viewFor({ ...base, connection: { kind: "needsAuth", reason: "never" } });
    expect(v.empty).toContain("数据仓库");
  });
});

describe("同步状态文案", () => {
  it("待同步只说本地已保存", () => {
    const v = viewFor({ ...base, sync: { kind: "pending", count: 2 } });
    const t = v.notes.map((n) => n.text).join("\n");
    expect(t).toContain("本地已保存");
    expect(t).not.toContain("已同步到 GitHub");
  });

  it("失败给原因和动作，且不含状态码", () => {
    const v = viewFor({
      ...base,
      sync: { kind: "failed", reason: "GitHub 授权失效了", action: "reauth" },
    });
    const n = v.notes.find((x) => x.bad)!;
    expect(n.text).toContain("授权失效");
    expect(n.text).not.toMatch(/\d{3}/);
    // 原先是「重新授权」发 startAuth —— 回来的码被面板扔掉（spec §一 第 2 条）
    expect(n.actions).toEqual([{ label: "去重新授权", type: "reauth" }]);
  });

  it("可重试的失败给重试按钮", () => {
    const v = viewFor({
      ...base,
      sync: { kind: "failed", reason: "仓库上有别的改动，正在重新合并", action: "retry" },
    });
    expect(v.notes.find((x) => x.bad)!.actions).toEqual([{ label: "重试", type: "retry" }]);
  });

  it("建卡撞号不给「重试」（重试只会再被拒）：给「到笔记页处理」（showCard 那张卡）", () => {
    const v = viewFor({
      ...base,
      sync: { kind: "failed", reason: "撞号", action: "idTaken", cardId: "n-x" },
    });
    expect(v.notes.find((x) => x.bad)!.actions).toEqual([{ label: "到笔记页处理", type: "showCard", payload: { cardId: "n-x" } }]);
  });

  it("从没同步过不说「已同步」", () => {
    const v = viewFor({ ...base, sync: { kind: "never" } });
    expect(v.notes.map((n) => n.text).join()).not.toContain("已同步");
  });

  it("回溯没补完不在提示条里说 —— 设置 › LeetCode 的「回溯」行已经写着", () => {
    const v = viewFor({ ...base, capture: { kind: "incomplete", reason: "首次只回溯了 3 天" } });
    expect(v.notes.map((n) => n.text).join()).not.toContain("更早的历史未采集");
  });
});

describe("设置", () => {
  it("没连上时设置页先给连接，不先给规则", () => {
    const v = viewFor({ ...base, tab: "settings", connection: { kind: "needsAuth", reason: "never" } });
    expect(v.settings!.first).toBe("connection");
  });

  it("连上了就先给规则", () => {
    const v = viewFor({ ...base, tab: "settings" });
    expect(v.settings!.first).toBe("rules");
  });

  it("设置页给的是带名字的分组 —— 逐行的细节在 settingsView 那组用例里", () => {
    const v = viewFor({ ...base, tab: "settings" }).settings!;
    expect(v.mode.title).toBe("内容");
    expect(v.attrs).not.toBe(null);
    expect(v.tags).not.toBe(null);
    expect(v.review).not.toBe(null);
    expect(v.prefs).toHaveLength(4);
  });

  it("连接失败时把原因摆出来", () => {
    const v = viewFor({
      ...base,
      tab: "settings",
      connection: { kind: "failed", owner: "o", repo: "r", problem: "repoUnreachable", detail: "GitHub 404: Not Found" },
    });
    expect(v.settings!.connectionNote).toContain("没装到这个仓库");
  });

  it("检查本身没做完（unknown）→ 把原话带上，不冒充成那三种", () => {
    const v = viewFor({
      ...base,
      tab: "settings",
      connection: { kind: "failed", owner: "o", repo: "r", problem: "unknown", detail: "TypeError: Failed to fetch" },
    });
    expect(v.settings!.connectionNote).toContain("Failed to fetch");
  });
});

describe("本题", () => {
  it("不在题目页时给用法，不显示上一道题", () => {
    const v = viewFor({ ...base, tab: "problem" });
    expect(v.empty).toContain("打开一道");
  });

  it("在题目页时只列这道题", () => {
    const v = viewFor({
      ...base,
      tab: "problem",
      currentCard: { cardId: "lc-0643-maximum-average-subarray-i", platform: "leetcode", title: "最大平均子数组 I", url: "https://leetcode.com/problems/maximum-average-subarray-i/", isNew: false },
      todayAc: [ac(), ac({ problemId: 1, slug: "two-sum" })],
    });
    expect(v.rows.map((r) => r.id)).toEqual(["643"]);
  });

  it("在题目页但今天还没交过，说出来而不是留白", () => {
    const v = viewFor({
      ...base,
      tab: "problem",
      currentCard: { cardId: "lc-0001-two-sum", platform: "leetcode", title: "两数之和", url: "https://leetcode.com/problems/two-sum/", isNew: false },
    });
    expect(v.empty).toContain("今天还没有");
  });
});

describe("今天 tab 渲染真实队列", () => {
  const ready = (items: QueueItem[], progress = { completed: 0, due: items.length, cap: 20 }) =>
    ({ kind: "ready", date: "2026-11-29", items, progress }) as QueueState;

  const qi = (over: Partial<QueueItem> = {}): QueueItem => ({
    problemId: 1,
    slug: "two-sum",
    title: "两数之和",
    // 行标题 queueView 拼好给（spec 2026-12-03-kerno-generic-ui §2），夹具照 LeetCode 的样子
    label: `${over.problemId ?? 1}. ${over.title ?? "两数之和"}`,
    platform: "leetcode",
    difficulty: "Easy",
    kind: "review",
    done: false,
    nextDueAt: null,
    overdueDays: 0,
    inPlan: true,
    eventId: null,
    ...over,
    // 卡片 id 跟着题号 / slug 走，除非显式给了
    cardId: over.cardId ?? cardIdFor(over.problemId ?? 1, over.slug ?? "two-sum"),
  });

  const onToday = (queue: QueueState, over: Partial<PanelState> = {}) =>
    viewFor({ ...base, tab: "today", queue, ...over });

  it("四种旗标和类名", () => {
    const rows = onToday(
      ready([
        qi({ problemId: 20, overdueDays: 3 }),
        qi({ problemId: 10, overdueDays: 0 }),
        qi({ problemId: 30, kind: "new", overdueDays: null }),
        qi({ problemId: 40, done: true, nextDueAt: "2026-12-02" }),
      ]),
    ).rows;
    expect(rows.map((r) => r.flag)).toEqual(["!", "·", "+", "✓"]);
    expect(rows.map((r) => r.cls)).toEqual(["late", "", "fresh", "done"]);
  });

  it("新题后面写它来自哪份学习计划（稿子「Med. · 秋招冲刺」）；没有学习计划就不写", () => {
    const items = ready([qi({ problemId: 30, kind: "new", overdueDays: null })]);
    const sc = emptyScope();
    const withPlan = {
      ...sc,
      mainListId: "lists/fall.md",
      options: { ...sc.options, lists: { ...sc.options.lists, values: [{ listId: "lists/fall.md", title: "秋招冲刺", size: 28 }] } },
    } as typeof sc;
    expect(onToday(items, { scope: withPlan }).rows[0]!.due).toBe("秋招冲刺");
    expect(onToday(items).rows[0]!.due).toBeNull();
  });

  it("逾期写天数，已完成写下次日期，今天到期什么都不写", () => {
    const rows = onToday(
      ready([
        qi({ problemId: 20, overdueDays: 3 }),
        qi({ problemId: 10 }),
        qi({ problemId: 40, done: true, nextDueAt: "2026-12-02" }),
      ]),
    ).rows;
    expect(rows.map((r) => r.due)).toEqual(["3 天", null, "下次 12-02"]);
  });

  it("难度按稿子的三档写，未知不编一个出来", () => {
    const rows = onToday(
      ready([
        qi({ problemId: 1, difficulty: "Easy" }),
        qi({ problemId: 2, difficulty: "Medium" }),
        qi({ problemId: 3, difficulty: "Hard" }),
        qi({ problemId: 4, difficulty: null }),
      ]),
    ).rows;
    // 没设难度 = 空格子（设计稿 1986 em.difficulty.none[title=没设难度]），不写「未知」
    expect(rows.map((r) => r.difficulty!.label)).toEqual(["Easy", "Med.", "Hard", ""]);
    expect(rows.map((r) => r.difficulty!.cls)).toEqual(["easy", "medium", "hard", "none"]);
    expect(rows[3]!.difficulty!.title).toBe("没设难度");
  });

  it("网页行打开原网页；笔记行没有网址，点了在笔记页显示这张卡（spec 2026-12-03-kerno-generic-ui §2）", () => {
    const rows = onToday(
      ready([
        qi({ problemId: 1 }),
        qi({ cardId: "web-zhihu", problemId: null, slug: "", platform: "web", title: "如何理解「状态」", label: "如何理解「状态」", url: "https://www.zhihu.com/question/39948290" }),
        qi({ cardId: "note-mono", problemId: null, slug: "", platform: "note", title: "单调栈", label: "单调栈", url: null }),
      ]),
    ).rows;
    expect(rows.map((r) => r.title)).toEqual(["1. 两数之和", "如何理解「状态」", "单调栈"]);
    expect(rows.map((r) => r.href)).toEqual(["https://leetcode.com/problems/two-sum/", "https://www.zhihu.com/question/39948290", null]);
    expect(rows.map((r) => r.show ?? null)).toEqual([null, null, "note-mono"]);
  });

  it("斑马纹跨组连续计数 —— 分组是语义，斑马纹是可读性", () => {
    const rows = onToday(
      ready([qi({ problemId: 1 }), qi({ problemId: 2 }), qi({ problemId: 3, done: true })]),
    ).rows;
    expect(rows.map((r) => r.alt)).toEqual([false, true, false]);
  });

  it("已完成的行上没有撤销入口（2026-12-02 用户：不要撤销）", () => {
    const rows = onToday(
      ready([qi({ problemId: 10 }), qi({ problemId: 40, done: true, nextDueAt: "2026-12-02", eventId: "evt-40" })]),
    ).rows;
    for (const r of rows) expect("undo" in r).toBe(false);
  });

  it("今天的未完成行带上「从哪天的队列点开」—— 跨午夜抵扣要它（§7.2）", () => {
    const rows = onToday(ready([qi({ problemId: 10 }), qi({ problemId: 40, done: true, eventId: "e" })])).rows;
    expect(rows[0]!.opened).toEqual({ cardId: cardIdFor(10, "two-sum"), date: "2026-11-29" });
    expect(rows[1]!.opened ?? null).toBeNull(); // 做完了的不是「点开去做」
  });

  it("「今日计划尚未同步」和「今天没有到期题」是两句话（§7）", () => {
    const notPlanned = onToday({ kind: "notPlanned" });
    const empty = onToday(ready([], { completed: 0, due: 0, cap: 20 }));
    expect(notPlanned.empty).toContain("今日计划尚未同步");
    expect(empty.empty).not.toContain("今日计划尚未同步");
    expect(empty.empty).toBeTruthy();
  });

  it("题库还没读到时说的是「还在读」，不是「今天没事做」", () => {
    expect(onToday({ kind: "libraryEmpty" }).empty).toMatch(/题库|还没读/);
  });

  it("「本题」tab 不受队列影响 —— 它显示的是这道题今天的提交", () => {
    const v = viewFor({
      ...base,
      tab: "problem",
      currentCard: { cardId: "lc-0001-two-sum", platform: "leetcode", title: "两数之和", url: "https://leetcode.com/problems/two-sum/", isNew: false },
      queue: ready([qi({ problemId: 999 })]),
      todayAc: [ac({ problemId: 1, slug: "two-sum", title: "两数之和" })],
    });
    expect(v.rows.map((r) => r.id)).toEqual(["1"]);
  });
});

describe("题解卡（稿子 02 屏）", () => {
  const withRecap = (over: Partial<NonNullable<PanelState["recap"]>> = {}): PanelState => ({
    ...base,
    tab: "problem",
    currentCard: { cardId: "lc-0033-p33", platform: "leetcode", title: "33. 搜索旋转排序数组", url: "https://leetcode.com/problems/p33/", isNew: false },
    recap: { images: {},
      cardId: cardIdFor(33, "p33"),
      url: "https://leetcode.com/problems/p33/",
      shareName: "33-p33",
      title: "33. 搜索旋转排序数组",
      difficulty: "Medium",
      blocks: parseMarkdown("# 33 · 复盘\n\n==**分析一，**==三层"),
      source: "# 33 · 复盘\n\n==**分析一，**==三层",
      empty: null,
      dueAt: "2026-12-05",
      nextupDays: [3, 7, 14],
      nextupCurrent: 7,
      ...over,
    },
  });

  it("轮次方式下照样有三颗药丸（2026-12-02 用户定）", () => {
    const s = withRecap();
    expect(viewFor({ ...s, policy: { ...s.policy, method: "round" } }).recap!.nextup.map((p) => p.label)).toEqual(["3天", "7天", "14天"]);
  });

  it("有题解时给出块和三颗药丸", () => {
    const v = viewFor(withRecap()).recap!;
    expect(v.blocks).not.toBeNull();
    expect(v.nextup.map((p) => p.days)).toEqual([3, 7, 14]);
    expect(v.nextup.map((p) => p.label)).toEqual(["3天", "7天", "14天"]);
  });

  it("**恰好一颗**按下 —— 没有预选项就成了 Anki 打分条", () => {
    const v = viewFor(withRecap()).recap!;
    expect(v.nextup.filter((p) => p.current)).toHaveLength(1);
    expect(v.nextup.find((p) => p.current)!.days).toBe(7);
  });

  it("没写过：「这页还没有笔记」+ **可用**的「写一条」（稿子 B 屏）", () => {
    const v = viewFor(withRecap({ blocks: null, source: null, empty: "notWritten" })).recap!;
    expect(v.emptyText).toBe("这页还没有笔记");
    expect(v.write.label).toBe("写一条");
    expect(v.write.disabled).toBe(false);
    expect(v.write.note).toBeNull();
  });

  describe("处理不了的写法：拒绝打开编辑器，并说出是哪一行", () => {
    // 判据用现成的 `raw` 兜底块 —— 凡是 parseMarkdown 认不出来的都落在那里，
    // 不另立一套检测。今天 336 份真题解零份落到 raw（有用例钉着），
    // 这条是给「以后有人在 GitHub 网页上手写了一个表格」准备的。
    const withTable = () =>
      viewFor(withRecap({ source: "# 标题\n\n| a | b |\n| - | - |" , blocks: parseMarkdown("# 标题\n\n| a | b |\n| - | - |") })).recap!;

    it("「编辑」和「写题解」都禁用", () => {
      const v = withTable();
      expect(v.menu.find((m) => m.label === "编辑")!.disabled).toBe(true);
      expect(v.write.disabled).toBe(true);
    });

    it("说得出去哪儿改、是哪一段 —— 宁可不让改，也不把人写的东西悄悄规范化掉", () => {
      const note = withTable().menu.find((m) => m.label === "编辑")!.note!;
      expect(note).toContain("GitHub");
      expect(note).toContain("| a | b |");
    });

    it("「跳过」照常能用 —— 它不碰正文", () => {
      const v = viewFor(withRecap({ skip: false, source: "# 标题\n\n| a | b |\n| - | - |", blocks: parseMarkdown("# 标题\n\n| a | b |\n| - | - |") })).recap!;
      expect(v.menu.find((m) => m.action === "toggleSkip")!.disabled).toBe(false);
    });

    it("正常题解不受影响", () => {
      const v = viewFor(withRecap()).recap!;
      expect(v.menu.find((m) => m.label === "编辑")!.disabled).toBe(false);
      expect(v.write.disabled).toBe(false);
    });
  });

  it("读不回来和没写过是两句话", () => {
    const failed = viewFor(withRecap({ blocks: null, source: null, empty: "failed" })).recap!;
    expect(failed.emptyText).not.toBe(
      viewFor(withRecap({ blocks: null, source: null, empty: "notWritten" })).recap!.emptyText,
    );
  });

  it("··· 菜单：有题解、题库里有卡时都能点，只剩 分享 / 编辑 / 跳过（稿子 2026-12-03：属性单选挪到图钉）", () => {
    const v = viewFor(withRecap({ skip: false })).recap!;
    expect(v.menu.map((m) => m.action)).toEqual(["shareRecap", "editRecap", "toggleSkip"]);
    expect(v.menu.some((m) => m.checked !== undefined)).toBe(false);
    for (const a of ["shareRecap", "toggleSkip", "editRecap"] as const) {
      expect(v.menu.find((m) => m.action === a)!.disabled, a).toBe(false);
    }
  });

  it("「笔记」左上属性显示位：缺省来源；选了公司就并排公司；这张卡没有就退回来源（稿子 chipText：来源必有）", () => {
    const attrs = { 来源: ["LeetCode"], 公司: ["Google", "Meta"] };
    expect(viewFor(withRecap({ attrs })).recap!.chip).toBe("LeetCode");
    expect(viewFor({ ...withRecap({ attrs }), attrSlotNote: "公司" }).recap!).toMatchObject({ chip: "Google · Meta", chipTip: "公司：Google、Meta" });
    expect(viewFor({ ...withRecap({ attrs }), attrSlotNote: "题型" }).recap!.chip).toBe("LeetCode");
  });

  it("没题解 / 读失败：分享禁用，原因就是空态那句话", () => {
    for (const empty of ["notWritten", "failed"] as const) {
      const v = viewFor(withRecap({ blocks: null, source: null, empty })).recap!;
      const share = v.menu.find((m) => m.action === "shareRecap")!;
      expect(share.disabled, empty).toBe(true);
      expect(share.note, empty).toBe(v.emptyText);
    }
  });

  it("viewFor 只在「本题」上给题解分享卡", () => {
    expect(viewFor(withRecap()).shareRecap?.fileName).toBe("kerno-33-p33.png");
    expect(viewFor({ ...withRecap(), tab: "today" }).shareRecap).toBeNull();
    expect(viewFor(withRecap({ blocks: null, source: null, empty: "notWritten" })).shareRecap).toBeNull();
  });

  it("题库里还没有这张卡（skip 为 null / 旧状态没有）→「跳过」禁用并写理由", () => {
    for (const skip of [null, undefined]) {
      const v = viewFor(withRecap({ skip })).recap!;
      const item = v.menu.find((m) => m.action === "toggleSkip")!;
      expect(item.label).toBe("跳过");
      expect(item.disabled, String(skip)).toBe(true);
      expect(item.note, String(skip)).toBeTruthy();
    }
  });

  it("跳过之后菜单那项变「恢复复习」，能点；recap.skip 跟着带出去", () => {
    const off = viewFor(withRecap({ skip: false })).recap!;
    expect(off.menu.find((m) => m.action === "toggleSkip")!.label).toBe("跳过");
    expect(off.skip).toBe(false);
    const on = viewFor(withRecap({ skip: true })).recap!;
    const item = on.menu.find((m) => m.action === "toggleSkip")!;
    expect(item.label).toBe("恢复复习");
    expect(item.disabled).toBe(false);
    expect(on.skip).toBe(true);
  });

  it("不在题目页 → recap 为 null", () => {
    expect(viewFor({ ...base, tab: "problem", currentCard: null, recap: null }).recap).toBeNull();
  });

  it("别的 tab 上不给题解卡 —— 它只属于「本题」", () => {
    expect(viewFor({ ...withRecap(), tab: "today" }).recap).toBeNull();
  });
});

it("notice 落成面板上的一条 note", () => {
  const v = viewFor({ ...base, notice: { text: "打不开编辑器：认不出这道题", bad: true } });
  expect(v.notes).toEqual(
    expect.arrayContaining([{ text: "打不开编辑器：认不出这道题", bad: true, actions: [] }]),
  );
});

describe("设置页的连接卡（spec §五 那张表）", () => {
  const NOW = 1_800_000_000;
  const card = (connection: PanelState["connection"]) =>
    viewFor({ ...base, tab: "settings", connection }, NOW).settings!.connection;
  const sends = (c: ReturnType<typeof card>) =>
    c!.actions.flatMap((a) => (a.kind === "send" ? [a.type] : []));
  const labels = (c: ReturnType<typeof card>) => c!.actions.map((a) => a.label);
  const authorizing = (over: Record<string, unknown> = {}) =>
    ({
      kind: "authorizing",
      userCode: "WDJB-MJHT",
      verificationUri: "https://github.com/login/device",
      expiresAt: NOW + 12 * 60,
      interval: 5,
      error: null,
      ...over,
    }) as PanelState["connection"];

  it("connected → 没有卡（仓库 / 同步状态那两行照旧）", () => {
    expect(card({ kind: "connected", owner: "o", repo: "r" })).toBeNull();
  });

  it("needsAuth never → 「连上你的 GitHub 数据仓库…」+ 连接 GitHub", () => {
    const c = card({ kind: "needsAuth", reason: "never" });
    expect(c!.lines.join("")).toContain("连上你的 GitHub 数据仓库");
    expect(c!.actions).toEqual([{ kind: "send", label: "连接 GitHub", type: "startAuth", primary: true }]);
  });

  it("needsAuth expired / revoked → 说清是哪种 + 「仓库不变」+ 重新授权", () => {
    const e = card({ kind: "needsAuth", reason: "expired" });
    expect(e!.lines.join("")).toContain("过期");
    expect(e!.lines.join("")).toContain("仓库不变");
    expect(e!.bad).toBe(true);
    expect(labels(e)).toEqual(["重新授权"]);
    expect(sends(e)).toEqual(["startAuth"]);
    expect(card({ kind: "needsAuth", reason: "revoked" })!.lines.join("")).toContain("撤销");
  });

  it("authorizing → 码、剩余分钟；复制（写剪贴板 + 开输码页）+ 取消。公开仓库那句只在注释里", () => {
    const c = card(authorizing());
    expect(c!.code).toEqual({ text: "WDJB-MJHT", expiresAt: NOW + 720, left: "还剩 12 分钟", label: "等待确认…" });
    expect(c!.title).toBe("在 GitHub 输入这串码");
    expect(c!.footnote).toBeNull();
    expect(c!.actions).toEqual([
      { kind: "copyOpen", label: "复制", code: "WDJB-MJHT", url: "https://github.com/login/device", primary: true },
      { kind: "send", label: "取消", type: "cancelAuth", primary: false },
    ]);
  });

  it("authorizing + expired → 「这串码过期了」+ 换一串码，不再显示那串死码", () => {
    const c = card(authorizing({ error: "expired" }));
    expect(c!.lines.join("")).toContain("这串码过期了");
    expect(c!.code).toBeNull();
    expect(labels(c)[0]).toBe("换一串码");
    expect(sends(c)[0]).toBe("startAuth");
  });

  it("authorizing + denied → 「你在 GitHub 上点了拒绝」+ 重新开始", () => {
    const c = card(authorizing({ error: "denied" }));
    expect(c!.lines.join("")).toContain("点了拒绝");
    expect(labels(c)[0]).toBe("重新开始");
  });

  it("needsRepo → 不管列表列没列完，卡都是「去 GitHub 建好仓库」（列表那几屏见 settingsView.test 的 repoCard）", () => {
    for (const c of [
      card({ kind: "needsRepo", repos: null, listError: null }),
      card({ kind: "needsRepo", repos: [], listError: null }),
      card({ kind: "needsRepo", repos: null, listError: "断网" }),
      card({ kind: "needsRepo", repos: [{ owner: "o", repo: "r", branch: "main", private: true }], listError: null }),
    ]) {
      expect(c!.title).toBe("去 GitHub 建好仓库");
      expect(sends(c)).not.toContain("chooseRepo");
    }
  });

  it("needsConnect → 「正在检查 owner/repo…」", () => {
    const c = card({ kind: "needsConnect", owner: "o", repo: "r" });
    expect(c!.lines.join("")).toContain("正在检查 o/r");
  });

  it("failed → 「连不上仓库」+ 一句原因 + 重试 / 换一个仓库", () => {
    const c = card({ kind: "failed", owner: "o", repo: "r", problem: "emptyRepo", detail: "写 README 失败：GitHub 403: nope" });
    expect(c!.title).toBe("连不上仓库");
    // 正文是固定的一句；GitHub 的原话只进 note
    expect(c!.lines).toEqual(["仓库是空的，建 README 没成功"]);
    expect(c!.bad).toBe(true);
    expect(sends(c)).toEqual(["connect", "changeRepo"]);
    expect(labels(c)).toEqual(["重试", "换一个仓库"]);
  });

  it("emptyRepo 的 note：只放 GitHub 原话（截到 80 字左右），不重复正文那句", () => {
    const detail = "写 README 失败：" + "x".repeat(300);
    const v = viewFor({ ...base, tab: "settings", connection: { kind: "failed", owner: "o", repo: "r", problem: "emptyRepo", detail } });
    const note = v.settings!.connectionNote!;
    expect(note.length).toBeLessThanOrEqual(81);
    expect(note.startsWith("写 README 失败：")).toBe(true);
    expect(note).not.toContain("仓库是空的");
  });

  it("legacyLayout → 一句「仓库还是旧格式，先搬家」+ 换一个仓库", () => {
    const c = card({ kind: "failed", owner: "o", repo: "r", problem: "legacyLayout", detail: "仓库还是旧格式（problems/），先运行搬家脚本" });
    expect(c!.lines).toEqual(["仓库还是旧格式，先搬家"]);
    expect(labels(c)).toContain("换一个仓库");
  });

});

describe("主界面只留入口（spec §五）", () => {
  it("没连上 + 空态 → 带一个「去设置」（setTab settings）", () => {
    const v = viewFor({ ...base, connection: { kind: "needsAuth", reason: "never" } });
    expect(v.emptyAction).toEqual({ label: "去设置", type: "setTab", payload: { tab: "settings" } });
  });

  it("连上了 → 空态没有这个按钮", () => {
    expect(viewFor(base).emptyAction ?? null).toBeNull();
  });

  it("主界面那几块不出现连接 UI：授权中那串码只在引导整屏（onboarding）里", () => {
    const v = viewFor({
      ...base,
      connection: {
        kind: "authorizing", userCode: "WDJB-MJHT", verificationUri: "https://github.com/login/device",
        expiresAt: 9e9, interval: 5, error: null,
      },
    });
    // 码只在引导整屏那张卡里（面板这时只画它），主界面那几块不带
    expect(JSON.stringify({ ...v, onboarding: null })).not.toContain("WDJB-MJHT");
    expect(v.onboarding?.connection?.code?.text).toBe("WDJB-MJHT");
    expect(v.emptyAction?.type).toBe("setTab");
  });

  it("授权失效（expired / revoked）→ 今天那屏一条 note + 去重新授权，**即使 outbox 是空的**", () => {
    for (const reason of ["expired", "revoked"] as const) {
      const v = viewFor({ ...base, sync: { kind: "synced", at: 1 }, connection: { kind: "needsAuth", reason } });
      const n = v.notes.find((x) => x.text.includes("GitHub 授权失效了"))!;
      expect(n.bad).toBe(true);
      expect(n.actions).toEqual([{ label: "去重新授权", type: "reauth" }]);
    }
  });

  it("从没授权过（never）→ 没有这条 note（那是空态的事）", () => {
    const v = viewFor({ ...base, connection: { kind: "needsAuth", reason: "never" } });
    expect(v.notes.some((x) => x.text.includes("授权失效"))).toBe(false);
  });

  it("授权失效 + 同步也因此失败 → 只说一遍（不两条都挂「去重新授权」）", () => {
    const v = viewFor({
      ...base,
      sync: { kind: "failed", reason: "GitHub 授权失效了", action: "reauth" },
      connection: { kind: "needsAuth", reason: "revoked" },
    });
    expect(v.notes.filter((x) => x.actions.some((a) => a.type === "reauth"))).toHaveLength(1);
  });

  it("设置页上不挂这条 note —— 卡上已经说了", () => {
    const v = viewFor({ ...base, tab: "settings", connection: { kind: "needsAuth", reason: "revoked" } });
    expect(v.notes.some((x) => x.text.includes("授权失效了（"))).toBe(false);
  });
});

describe("「今天」的 ··· 菜单（spec 2026-12-02 share-daily）", () => {
  const row = { cardId: "lc-0042-trapping-rain-water", problemId: 42, title: "Trapping Rain Water", difficulty: "Hard", platform: "leetcode", url: null, at: 1 };

  it("第一项是「分享」（后面是属性单选）；今天有提交时能点", () => {
    const v = viewFor({ ...base, daily: emptyDaily({ rows: [row], done: 1 }) });
    expect(v.todayMenu![0]).toEqual({ label: "分享", action: "shareDaily", disabled: false, note: null });
    expect(v.shareDaily?.rows).toHaveLength(1);
  });

  it("今天什么都没完成：禁用并说明原因，没有卡", () => {
    const v = viewFor({ ...base, daily: emptyDaily() });
    expect(v.todayMenu![0]).toEqual({ label: "分享", action: "shareDaily", disabled: true, note: "今天还没有完成" });
    expect(v.shareDaily).toBeNull();
  });

  it("别的 tab 上没有这个菜单，也没有卡", () => {
    for (const tab of ["problem", "settings"] as const) {
      const v = viewFor({ ...base, tab, daily: emptyDaily({ rows: [row], done: 1 }) });
      expect(v.todayMenu, tab).toBeNull();
      expect(v.shareDaily, tab).toBeNull();
    }
  });
});

describe("「今天完成」分享卡的文字（spec 2026-12-03 onboarding-import §2）", () => {
  const lcRow = { cardId: "lc-2909-x", problemId: 2909, title: "Minimum Sum of Mountain Triplets II", difficulty: "Medium", platform: "leetcode", url: null, at: 3 };
  const webRow = { cardId: "n-web", problemId: null, title: "如何理解动态规划中的「状态」？", difficulty: null, platform: "web", url: "https://www.zhihu.com/q/1", at: 2 };
  const noteRow = { cardId: "n-note", problemId: null, title: "间隔重复", difficulty: null, platform: "note", url: null, at: 1 };

  it("卡头「今天完成」、混合来源的行（有难度画难度，没有写来源标签）、卡尾「今天完成 N 条」、文件名", () => {
    const v = shareDailyFor(
      emptyDaily({ date: "2026-12-02", account: "echo-lc", rows: [lcRow, webRow, noteRow], done: 3, byDifficulty: { easy: 0, medium: 1, hard: 0 } }),
    );
    expect(v).toEqual({
      name: "echo-lc",
      dateLabel: "2026.12.02 · 今天完成",
      rows: [
        { id: "lc-2909-x", title: "2909. Minimum Sum of Mountain Triplets II", difficulty: { label: "Med.", cls: "medium" }, source: null, lc: true },
        { id: "n-web", title: "如何理解动态规划中的「状态」？", difficulty: null, source: "zhihu.com", lc: false },
        { id: "n-note", title: "间隔重复", difficulty: null, source: "笔记", lc: false },
      ],
      doneText: "今天完成 3 条",
      splitText: "Easy 0 · Medium 1 · Hard 0",
      fileName: "kerno-2026-12-02.png",
    });
  });

  it("难度的大小写和页脚统计同一个判断：dailyList 数进去的「easy」「HARD」，行里也画出来", () => {
    const v = shareDailyFor(
      emptyDaily({ rows: [{ ...noteRow, difficulty: "easy" }, { ...webRow, difficulty: " HARD " }], done: 2, byDifficulty: { easy: 1, medium: 0, hard: 1 } }),
    );
    expect(v.rows.map((r) => r.difficulty)).toEqual([{ label: "Easy", cls: "easy" }, { label: "Hard", cls: "hard" }]);
    expect(v.rows.map((r) => r.source)).toEqual([null, null]);
  });

  it("没有账号就不写名字；全没有难度 → 右边不写；认不出的难度值写来源标签；改过名的来源用改名", () => {
    const v = shareDailyFor(emptyDaily({ rows: [{ ...noteRow, difficulty: "超难" }], done: 1 }), { note: "随手记" });
    expect(v.name).toBeNull();
    expect(v.splitText).toBeNull();
    expect(v.rows[0]).toMatchObject({ difficulty: null, source: "随手记" });
  });
});

describe("单题题解卡的文字（spec 2026-12-02 share-recap）", () => {
  const recap = () => ({
    cardId: cardIdFor(22, "generate-parentheses"),
    url: "https://leetcode.com/problems/generate-parentheses/",
    shareName: "22-generate-parentheses",
    title: "22. 括号生成",
    blocks: parseMarkdown("# 22. 括号生成 · 复盘\n\n难点在于条件"),
    images: {},
    source: "x",
    empty: null,
    difficulty: "Medium" as string | null,
    dueAt: null,
    nextupDays: [1, 3, 7],
    nextupCurrent: 3,
  });

  it("标题摘出来，正文、用户名、难度、URL、文件名", () => {
    const v = shareRecapFor(recap(), "echo-lc")!;
    expect(v.heading?.kind).toBe("heading");
    expect(v.blocks).toHaveLength(1);
    expect(v.name).toBe("echo-lc");
    expect(v.difficulty).toEqual({ label: "Med.", cls: "medium" });
    expect(v.url).toBe("https://leetcode.com/problems/generate-parentheses/");
    expect(v.fileName).toBe("kerno-22-generate-parentheses.png");
  });

  it("没有用户名、题库里没难度：两样都是 null，不写「未知」", () => {
    const v = shareRecapFor({ ...recap(), difficulty: null }, null)!;
    expect(v.name).toBeNull();
    expect(v.difficulty).toBeNull();
  });

  it("没题解就没有卡", () => {
    expect(shareRecapFor({ ...recap(), blocks: null, empty: "notWritten" }, "echo-lc")).toBeNull();
  });

  // spec 2026-12-03-kerno-generic-ui §6：芯片 = 来源标签；网页链接用 source.url、笔记不带；难度没值不画；文件名 kerno-<cardId>.png
  it("LeetCode 卡：芯片「LeetCode」、链接题目页（和原来一样）", () => {
    const v = shareRecapFor(recap(), "echo-lc")!;
    expect(v.chip).toBe("LeetCode");
    expect(shareRecapFor({ ...recap(), platform: "leetcode" }, null)!.url).toBe("https://leetcode.com/problems/generate-parentheses/");
  });

  const web = () => ({
    ...recap(),
    cardId: "w-20261203-1000-dp", shareName: "w-20261203-1000-dp", title: "如何理解动态规划",
    url: "https://www.zhihu.com/question/1?utm=x", sourceUrl: "https://www.zhihu.com/question/1",
    platform: "web", difficulty: null, attrs: {},
  });

  it("网页卡：芯片是域名、链接是 source.url、文件名 kerno-<cardId>.png、没难度不画", () => {
    const v = shareRecapFor(web(), "echo-lc")!;
    expect(v.chip).toBe("zhihu.com");
    expect(v.url).toBe("https://www.zhihu.com/question/1");
    expect(v.fileName).toBe("kerno-w-20261203-1000-dp.png");
    expect(v.difficulty).toBeNull();
  });

  it("网页 / 笔记卡自己填的难度照画；认不出的值不画，不写「未知」", () => {
    expect(shareRecapFor({ ...web(), attrs: { 难度: ["Hard"] } }, null)!.difficulty).toEqual({ label: "Hard", cls: "hard" });
    expect(shareRecapFor({ ...web(), attrs: { 难度: ["很难"] } }, null)!.difficulty).toBeNull();
  });

  it("笔记卡：芯片「笔记」（改过名用改名），没有链接", () => {
    const note = { ...web(), cardId: "n-1", shareName: "n-1", url: "", sourceUrl: null, platform: "note" };
    const v = shareRecapFor(note, null)!;
    expect(v.chip).toBe("笔记");
    expect(v.url).toBeNull();
    expect(v.fileName).toBe("kerno-n-1.png");
    expect(shareRecapFor(note, null, { note: "随手记" })!.chip).toBe("随手记");
  });
});

describe("导入题解的文案", () => {
  it("说明只有一行：LeetCode 题文件名必须是「题号.md」，其余都建成笔记（spec §4.1 fix round 2）", () => {
    expect(importNote()).not.toContain("\n");
    expect(importNote()).toBe("一条笔记一个 .md。LeetCode 题文件名必须是「题号.md」（如 22.md），其余都建成笔记、第一行是标题；格式不对先复制 prompt 给你的 AI 转");
  });
  it("结果分开说：题卡 a 篇（已有笔记的不覆盖）· 新建笔记 b 张；跳过 / 等回溯照旧", () => {
    expect(importResultText(3, 0)).toBe("题卡 3 篇（已有笔记的不覆盖）");
    expect(importResultText(0, 0, 0, 5)).toBe("新建笔记 5 张");
    expect(importResultText(3, 2, 0, 5)).toBe("题卡 3 篇（已有笔记的不覆盖） · 新建笔记 5 张，跳过 2 篇");
    expect(importResultText(0, 2)).toBe("导入 0 篇，跳过 2 篇");
    // 新用户题库还空：看得出题号的在本地等
    expect(importResultText(0, 0, 4)).toBe("4 篇 LeetCode 题解等你有了那题的卡再写");
    expect(importResultText(2, 1, 4, 1)).toBe("题卡 2 篇（已有笔记的不覆盖） · 新建笔记 1 张，4 篇 LeetCode 题解等你有了那题的卡再写，跳过 1 篇");
  });
});

describe("onboarding：连上之后没有「有以前的笔记吗？」那一屏了（2026-12-02）", () => {
  it("连上了 → 不是引导", () => {
    const connected = { ...base, connectedBefore: true, connection: { kind: "connected" as const, owner: "o", repo: "r" } };
    expect(viewFor({ ...connected, importOffer: { show: true, queued: 2 } }).onboarding).toBeNull();
  });
});

describe("onboarding：从没连上 → 独立整屏", () => {
  it("没连上：不管哪个 tab 都有 onboarding，里面是连接卡", () => {
    for (const tab of ["today", "problem", "settings"] as const) {
      const v = viewFor({ ...base, tab, connection: { kind: "needsAuth", reason: "never" } }, 1000);
      expect(v.onboarding?.connection?.title).toBe("连接 GitHub");
    }
  });

  it("needsRepo 带 repoChoice（面板本地换屏要用）", () => {
    const c = { kind: "needsRepo" as const, repos: [], listError: null };
    expect(viewFor({ ...base, connection: c }, 1000).onboarding?.repoChoice).toEqual(c);
  });

  it("已连接 + 首次采集中 → 也没有 onboarding（进度在设置页「回溯」下面）", () => {
    expect(viewFor({ ...base, firstCapture: { total: 5, done: 3, finished: false } }, 1000).onboarding ?? null).toBeNull();
  });

  it("已连接、没有首次采集（或 0 道）→ 没有 onboarding，原来的界面", () => {
    expect(viewFor(base, 1000).onboarding ?? null).toBeNull();
    expect(viewFor({ ...base, firstCapture: { total: 0, done: 0, finished: true } }, 1000).onboarding ?? null).toBeNull();
  });
});

describe("整屏引导只给从没连上的新用户（connectedBefore）", () => {
  const back = { ...base, connectedBefore: true };
  it("连上过、授权失效 / 授权中 / 重连失败 → 没有 onboarding，照旧主界面 + 去重新授权", () => {
    const expired = viewFor({ ...back, connection: { kind: "needsAuth", reason: "expired" } }, 1000);
    expect(expired.onboarding ?? null).toBeNull();
    expect(expired.notes.some((n) => n.actions.some((a) => a.type === "reauth"))).toBe(true);
    const authorizing = viewFor({
      ...back,
      connection: { kind: "authorizing", userCode: "C", verificationUri: "https://github.com/login/device", expiresAt: 9e9, interval: 5, error: null },
    }, 1000);
    expect(authorizing.onboarding ?? null).toBeNull();
    const failed = viewFor({ ...back, connection: { kind: "failed", owner: "o", repo: "r", problem: "unknown", detail: "x" } }, 1000);
    expect(failed.onboarding ?? null).toBeNull();
    // 设置页上那张连接卡还在（老路径）
    expect(viewFor({ ...back, tab: "settings", connection: { kind: "needsAuth", reason: "revoked" } }, 1000).settings!.connection?.title)
      .toBe("GitHub 授权失效了");
  });
  it("从没连上过：第一次连失败也是整屏", () => {
    const v = viewFor({ ...base, connectedBefore: false, connection: { kind: "failed", owner: "o", repo: "r", problem: "emptyRepo", detail: "" } }, 1000);
    expect(v.onboarding?.connection?.title).toBe("连不上仓库");
  });
});

