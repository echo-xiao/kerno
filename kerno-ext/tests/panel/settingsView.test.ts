import { describe, expect, it } from "vitest";
import { viewFor, type PanelState } from "../../src/panel/view.js";
import { emptyScope } from "./fixtures.js";

const base: PanelState = {
  tab: "settings",
  currentProblem: null,
  queue: { kind: "ready", date: "2026-11-29", items: [], progress: { completed: 0, due: 0, cap: 20 } },
  connection: { kind: "connected", owner: "echo-xiao", repo: "kerno-data" },
  sync: { kind: "synced", at: 1795985489 },
  capture: { kind: "ok" },
  policy: {
    method: "interval",
    intervals: [1, 3, 7, 14, 30, 60],
    dailyCap: 20,
    timezone: "America/Los_Angeles",
    policyVersion: "pol-x",
  },
  appearance: "system",
  practiceMode: "review",
  newGoal: 0,
  scope: emptyScope(),
  todayAc: [],
};

const rows = (s: PanelState) => viewFor(s).settings!.cards.flatMap((c) => c.rows);
const titles = (s: PanelState) => rows(s).map((r) => r.title);
const row = (s: PanelState, title: string) => rows(s).find((r) => r.title === title)!;

describe("设置页照着设计稿的形状", () => {
  it("四张卡，顺序和稿子一致", () => {
    const cards = viewFor(base).settings!.cards;
    expect(cards).toHaveLength(4);
    expect(cards[0]!.rows[0]!.title).toBe("练习内容");
    expect(cards[1]!.rows[0]!.title).toBe("公司");
    expect(cards[2]!.rows[0]!.title).toBe("语言");
    expect(cards[3]!.rows[0]!.title).toBe("GitHub 仓库");
  });

  it("十六行一行不少", () => {
    expect(titles(base)).toEqual([
      "练习内容",
      "每天新题",
      "主线题单",
      "复习方式",
      "每日复习上限",
      "间隔阶梯",
      "轮次进度",
      "公司",
      "标签",
      "题单",
      "时间",
      "重置筛选",
      "语言",
      "外观",
      "GitHub 仓库",
      "同步状态",
    ]);
  });

  it("不自己发明稿子里没有的行", () => {
    expect(titles(base)).not.toContain("分日时区");
  });
});

describe("做不了的行：画出来、禁用、给原因", () => {
  // 2B-3 之后「时间」和「重置筛选」无条件解禁（它们不依赖任何数据），
  // 「公司」等公司数据、「标签」等题库、其余三行等题单 —— 判据见下面
  // 「2B-3 的解禁判据」那一节。base 的范围是空的，所以这些都还禁着。
  const needsQueue = [
    "练习内容",
    "每天新题",
    "主线题单",
    "轮次进度",
    "公司",
    "标签",
    "题单",
  ];

  it.each(needsQueue)("%s 是禁用的", (title) => {
    expect(row(base, title).disabled).toBe(true);
  });

  it("每条禁用的行都带原因 —— 没有静默失效的控件", () => {
    for (const r of rows(base)) {
      if (r.disabled) expect(r.note, `${r.title} 缺原因`).toBeTruthy();
    }
  });

  it("能用的几行不禁用", () => {
    for (const t of ["复习方式", "每日复习上限", "间隔阶梯", "语言", "外观"]) {
      expect(row(base, t).disabled, t).toBe(false);
    }
  });

  it("复习方式本身能用，但里面的轮次那一档禁用", () => {
    const r = row(base, "复习方式");
    expect(r.kind).toBe("seg");
    if (r.kind !== "seg") return;
    expect(r.options.find((o) => o.value === "round")!.disabled).toBe(true);
    expect(r.options.find((o) => o.value === "interval")!.disabled).toBe(false);
  });
});

describe("能用的那几行拿到真值", () => {
  it("间隔阶梯按当前策略点亮", () => {
    const r = row(base, "间隔阶梯");
    expect(r.kind).toBe("pills");
    if (r.kind !== "pills") return;
    expect(r.values).toEqual([1, 3, 7, 14, 30, 60]);
  });

  it("每日复习上限是当前额度", () => {
    const r = row(base, "每日复习上限");
    expect(r.kind).toBe("num");
    if (r.kind !== "num") return;
    expect(r.value).toBe(20);
    expect(r.unit).toBe("道");
  });

  it("仓库那行显示 owner / repo", () => {
    const r = row(base, "GitHub 仓库");
    expect(r.kind).toBe("text");
    if (r.kind !== "text") return;
    expect(r.value).toBe("echo-xiao / kerno-data");
  });

  it("同步状态跟着 sync 走，失败时是 bad", () => {
    const ok = row(base, "同步状态");
    expect(ok.kind === "text" && ok.dot).toBe("ok");
    const bad = row(
      { ...base, sync: { kind: "failed", reason: "GitHub 授权失效了", action: "reauth" } },
      "同步状态",
    );
    expect(bad.kind === "text" && bad.dot).toBe("bad");
  });
});

describe("底部汇总", () => {
  // 2B-2 时这里钉的是「永远不报匹配 N 题」—— 因为范围还没做，印一个
  // 「匹配 414 题」等于把「没有筛选」说成「筛出了全部」。这一片范围做出来了，
  // 那个数有了真来源，所以反过来钉：它必须出现。
  it("报「匹配 N 题」，数来自后台算好的范围", () => {
    const s = viewFor({ ...base, scope: emptyScope({ matched: 414 }) }).settings!;
    expect(s.summary).toMatch(/^匹配 414 题 · /);
  });
});

describe("队列能用之后的设置页", () => {
  // 范围给一个非零的匹配数：matched 为 0 时汇总条只说空态（范围太窄），
  // 那是另一条分支，下面「汇总条」那一节单独测。
  const withQueue = (progress: { completed: number; due: number; cap: number }) =>
    viewFor({
      ...base,
      scope: emptyScope({ matched: 414 }),
      queue: { kind: "ready", date: "2026-11-29", items: [], progress },
    }).settings!;

  it("汇总条是真数字", () => {
    expect(withQueue({ completed: 2, due: 17, cap: 20 }).summary).toBe(
      "匹配 414 题 · 今天到期 17 题 · 已完成 2 / 上限 20",
    );
  });

  it("完成超过上限照实说（§7.1 不截断）", () => {
    expect(withQueue({ completed: 25, due: 0, cap: 20 }).summary).toContain("已完成 25 / 上限 20");
  });

  it("还没有今天的计划时汇总条不报队列的数 —— 没算出来的数不印", () => {
    const s = viewFor({
      ...base,
      scope: emptyScope({ matched: 414 }),
      queue: { kind: "notPlanned" },
    }).settings!;
    expect(s.summary).toContain("今日计划尚未同步");
  });

  it("练习内容与每天新题仍然禁用 —— 没有主线题单，解禁了也排不出新题（§5.1）", () => {
    const [mode, newGoal] = withQueue({ completed: 0, due: 0, cap: 20 }).cards[0]!.rows;
    expect(mode!.disabled).toBe(true);
    expect(newGoal!.disabled).toBe(true);
  });

  it("但禁用的理由要换成缺题单 —— 队列已经做出来了，旧理由从今天起是错的", () => {
    for (const row of withQueue({ completed: 0, due: 0, cap: 20 }).cards[0]!.rows.slice(0, 3)) {
      if (!row.disabled) continue;
      expect(row.note).toContain("题单");
      expect(row.note).not.toContain("队列");
    }
  });
});

// —— 2B-3：解禁判据按**数据**走，不是写死的常量 ——

const withScope = (over: Partial<PanelState["scope"]>): PanelState => ({
  ...base,
  scope: { ...emptyScope(), ...over },
});

const hasLists = {
  options: {
    ...emptyScope().options,
    lists: {
      values: [{ listId: "lists/fall.md", title: "秋招冲刺" }],
      counts: { "lists/fall.md": 30 },
      reason: null,
    },
  },
};

describe("2B-3 的解禁判据", () => {
  it("没有题单时，练习内容 / 每天新题 / 主线题单仍然禁用，理由是缺题单", () => {
    const s = withScope({});
    for (const t of ["练习内容", "每天新题", "主线题单"]) {
      expect(row(s, t).disabled).toBe(true);
      expect(row(s, t).note).toContain("lists/");
    }
  });

  it("有题单时三行解禁，主线题单的 options 是题单标题", () => {
    const s = withScope(hasLists);
    for (const t of ["练习内容", "每天新题", "主线题单"]) {
      expect(row(s, t).disabled).toBe(false);
    }
    const r = row(s, "主线题单");
    // options 现在是 {value,label}：显示标题、送 listId（§8.2 按路径识别）
    expect(r.kind === "select" && r.options.map((o) => o.label)).toEqual([
      "不选（今天不排新题）",
      "秋招冲刺",
    ]);
  });

  it("标签有数据就解禁；公司没数据则禁用并写实测理由", () => {
    const s = withScope({
      options: {
        ...emptyScope().options,
        techniques: { values: ["二叉树"], counts: { 二叉树: 62 }, reason: null },
      },
    });
    expect(row(s, "标签").disabled).toBe(false);
    expect(row(s, "公司").disabled).toBe(true);
    expect(row(s, "公司").note).toContain("会员");
  });

  it("时间和重置筛选无条件解禁，时间三档照稿子", () => {
    const s = withScope({});
    const r = row(s, "时间");
    expect(r.disabled).toBe(false);
    expect(r.kind === "select" && r.options.map((o) => o.label)).toEqual([
      "不限",
      "最近 30 天",
      "最近 7 天",
    ]);
    expect(row(s, "重置筛选").disabled).toBe(false);
  });

  it("时间选中值跟着范围走", () => {
    const s = withScope({ time: { kind: "recentDays", days: 7 } });
    const r = row(s, "时间");
    // value 是送出去的那个值，不是显示的那句话
    expect(r.kind === "select" && r.value).toBe("7");
  });

  it("复习方式的轮次档和轮次进度照旧禁用 —— 轮次整片没做", () => {
    const s = withScope({});
    expect(row(s, "轮次进度").disabled).toBe(true);
    const r = row(s, "复习方式");
    expect(r.kind === "seg" && r.options.find((o) => o.value === "round")!.disabled).toBe(true);
  });

  it("「等范围筛选那一片」这句话从今天起不该再出现", () => {
    const notes = rows(withScope({})).map((r) => r.note ?? "").join("|");
    expect(notes).not.toContain("范围筛选那一片");
  });

  it("已选项全部渲染成 tag，不折叠", () => {
    const many = Array.from({ length: 12 }, (_, i) => `标签${i}`);
    const r = row(withScope({ techniques: many }), "标签");
    expect(r.kind === "tags" && r.tags).toEqual(many);
  });

  it("已选题单显示标题而不是文件路径", () => {
    const s = withScope({ ...hasLists, lists: [{ listId: "lists/fall.md", title: "秋招冲刺" }] });
    const r = row(s, "题单");
    expect(r.kind === "tags" && r.tags).toEqual(["秋招冲刺"]);
  });

  it("题单解析错误出现在设置页上（§8.2）", () => {
    const s = withScope({ listErrors: [{ listId: "lists/a.md", text: "秋招冲刺：第 4 行读不懂" }] });
    expect(viewFor(s).notes.map((n) => n.text).join("|")).toContain("第 4 行读不懂");
  });
});

describe("汇总条", () => {
  it("前面加上「匹配 N 题」", () => {
    const s = { ...withScope({ matched: 62 }), queue: base.queue };
    expect(viewFor(s).settings!.summary).toBe("匹配 62 题 · 今天到期 0 题 · 已完成 0 / 上限 20");
  });

  it("匹配 0 题时出稿子那句空态 —— 「今天到期 0」解释不了原因", () => {
    const s = withScope({ matched: 0 });
    expect(viewFor(s).settings!.summary).toContain("试试减少条件，或清空后查看全部。");
  });
});

describe("下拉行的值必须在选项里", () => {
  const withLists = {
    options: {
      ...emptyScope().options,
      lists: {
        values: [{ listId: "lists/a.md", title: "A" }],
        counts: { "lists/a.md": 1 },
        reason: null,
      },
    },
  };

  it("没选主线题单时 value 是空串，且选项里有「不选」", () => {
    const r = row(withScope({ ...withLists, mainListId: null }), "主线题单");
    expect(r.kind === "select" && r.value).toBe("");
    expect(r.kind === "select" && r.options.some((o) => o.value === "")).toBe(true);
  });

  it("选了主线题单时 value 是 listId，显示的是标题", () => {
    const r = row(withScope({ ...withLists, mainListId: "lists/a.md" }), "主线题单");
    expect(r.kind === "select" && r.value).toBe("lists/a.md");
    expect(r.kind === "select" && r.options.find((o) => o.value === "lists/a.md")?.label).toBe("A");
  });

  it("时间行送的是天数，显示的是人话", () => {
    const r = row(withScope({ time: { kind: "recentDays", days: 7 } }), "时间");
    expect(r.kind === "select" && r.value).toBe("7");
    expect(r.kind === "select" && r.options.map((o) => o.label)).toEqual([
      "不限",
      "最近 30 天",
      "最近 7 天",
    ]);
  });
});
