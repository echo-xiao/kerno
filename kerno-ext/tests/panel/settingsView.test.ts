import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  installUrl,
  FORMAT_URL,
  IMPORT_PROMPT,
  LEETCODE_OFF_NOTE,
  NEW_REPO_URL,
  REPO_LOCAL_DEFAULT,
  repoCard,
  roundPreviewText,
  viewFor,
  type PanelState,
  type RepoLocal,
} from "../../src/panel/view.js";
import { emptyDaily, emptyScope } from "./fixtures.js";

const base: PanelState = {
  tab: "settings",
  notice: null,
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
    roundSize: 0,
  },
  round: null,
  appearance: "system",
  practiceMode: "review",
  newGoal: 0,
  scope: emptyScope(),
  todayAc: [],
  daily: emptyDaily(),
  recap: null,
  recapEditor: null,
};

/** 全部行。分组有名字之后就不按下标取了 —— 下标会随版面变。 */
const rows = (s: PanelState) => {
  const v = viewFor(s).settings!;
  return [
    v.mode,
    ...(v.attrs?.rows ?? []),
    ...(v.tags?.rows ?? []),
    ...(v.review?.rows ?? []),
    ...(v.fresh?.rows ?? []),
    ...v.prefs.flatMap((g) => g.rows),
  ];
};
const titles = (s: PanelState) => rows(s).map((r) => r.title);
const row = (s: PanelState, title: string) => rows(s).find((r) => r.title === title)!;

describe("设置页照着设计稿的形状", () => {
  it("分组和稿子一致：内容 → 属性卡 → 标签卡 → 旧卡 → 新卡 → 应用", () => {
    const v = viewFor(base).settings!;
    expect(v.mode.title).toBe("内容");
    // 三档顺序照稿子：新 / 旧 / 新+旧
    expect(v.mode.kind === "seg" && v.mode.options.map((o) => [o.value, o.label])).toEqual([
      ["new", "新"],
      ["review", "旧"],
      ["learn", "新+旧"],
    ]);
    // base 是只复习：新题卡不存在，不是空数组
    expect(v.attrs!.rows[0]!.title).toBe("公司"); // 只有一个来源时「来源」行不出
    expect(v.tags!.rows.map((r) => r.title)).toEqual(["标签"]);
    expect(v.review!.rows[0]!.title).toBe("时间");
    expect(v.fresh).toBe(null);
    expect(v.prefs.map((g) => g.rows[0]!.title)).toEqual(["语言", "GitHub 仓库", "LeetCode", "反馈"]);
  });

  it("行顺序 = 属性（公司 / 题型 / 清单 / 重置）→ 标签 → 旧卡：时间 → 额度 → 节奏", () => {
    expect(titles(base)).toEqual([
      "内容",
      // 属性卡：一维分层标签拆成 公司 / 题型 两行，加清单和重置
      "公司",
      "题型",
      "清单",
      "重置",
      // 标签卡
      "标签",
      // 旧卡：时间
      "时间",
      // 额度
      "每日上限",
      // 节奏
      "复习方式",
      // 「轮次进度」不在这里：它属于轮次复习，和间隔阶梯互斥（稿子第 2116 行）
      "间隔阶梯",
      // 应用
      "语言",
      "外观",
      "GitHub 仓库",
      "同步状态",
      "LeetCode",
      "账号",
      "回溯",
      "反馈",
    ]);
  });

  it("切到新+旧时新卡出现，带卡底那句说明", () => {
    const s = { ...base, practiceMode: "learn" as const };
    const v = viewFor(s).settings!;
    // 「新建题单」挪进选择题单页的最后一行（2026-12-02）
    expect(v.fresh!.rows.map((r) => r.title)).toEqual(["学习计划", "每日新增"]);
    expect(v.fresh!.note).toBe(""); // 稿子：卡底说明不显示，挪进「学习计划」的行名说明
  });

  it("只做新题时属性 / 标签 / 旧卡整张不存在 —— 不是空数组", () => {
    const v = viewFor({ ...base, practiceMode: "new" }).settings!;
    expect(v.attrs).toBe(null);
    expect(v.tags).toBe(null);
    expect(v.review).toBe(null);
    expect(v.fresh).not.toBe(null);
  });

  it("不自己发明稿子里没有的行", () => {
    expect(titles(base)).not.toContain("分日时区");
  });
});

describe("做不了的行：画出来、禁用、给原因", () => {
  // 2B-3 之后「时间」和「重置筛选」无条件解禁（它们不依赖任何数据），
  // 「公司」等公司数据、「标签」等题库、其余三行等题单 —— 判据见下面
  // 「2B-3 的解禁判据」那一节。base 的范围是空的，所以这些都还禁着。
  const needsQueue = ["内容", "公司", "题型", "清单", "标签"];

  it.each(needsQueue)("%s 是禁用的", (title) => {
    expect(row(base, title).disabled).toBe(true);
  });

  it("每条禁用的行都带原因 —— 没有静默失效的控件", () => {
    for (const r of rows(base)) {
      if (r.disabled) expect(r.note, `${r.title} 缺原因`).toBeTruthy();
    }
  });

  it("能用的几行不禁用", () => {
    // 「语言」「外观」原来也在这个列表里 —— 那是 2A 画它们时的样子。真浏览器
    // 上点下去什么都不发生：它们从来没有接过线。它们的断言搬到了
    // 「画出来的控件必须真的接着线」那一组。
    for (const t of ["复习方式", "每日上限"]) {
      expect(row(base, t).disabled, t).toBe(false);
    }
  });

  it("复习方式两档都能点（轮次 2026-12-02 点亮），没有说明", () => {
    const r = row(base, "复习方式");
    expect(r.kind).toBe("seg");
    if (r.kind !== "seg") return;
    expect(r.options.every((o) => !o.disabled)).toBe(true);
    expect(r.note).toBeNull();
  });

  it("没连仓库 → 复习方式整行禁用，说明原因（切方式要推一条 PolicyActivated）", () => {
    const r = row({ ...base, connection: { kind: "needsAuth" } } as PanelState, "复习方式");
    expect(r.disabled).toBe(true);
    expect(r.note).toBeTruthy();
  });
});

describe("能用的那几行拿到真值", () => {
  it("间隔阶梯按下的是当前规则那几档；刻度盘不由视图模型搬运", () => {
    const r = row(base, "间隔阶梯");
    expect(r.kind).toBe("pills");
    if (r.kind !== "pills") return;
    expect(r.current).toEqual([1, 3, 7, 14, 30, 60]);
  });

  it("间隔阶梯能动了 —— 规则那一片做完，note 该消失", () => {
    const r = row(base, "间隔阶梯");
    expect(r.disabled).toBe(false);
    expect(r.note).toBeNull();
  });

  it("没连上仓库时它还是禁的 —— 改规则要产生一条推得上去的事件", () => {
    const r = row({ ...base, connection: { kind: "needsConnect", owner: "o", repo: "r" } }, "间隔阶梯");
    expect(r.disabled).toBe(true);
    expect(r.note).toContain("数据仓库");
  });

  it("每日上限是当前额度", () => {
    const r = row(base, "每日上限");
    expect(r.kind).toBe("num");
    if (r.kind !== "num") return;
    expect(r.value).toBe(20);
    expect(r.unit).toBe("条");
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

describe("队列能用之后的设置页", () => {
  const withQueue = (progress: { completed: number; due: number; cap: number }) =>
    viewFor({
      ...base,
      scope: emptyScope({ matched: 414 }),
      queue: { kind: "ready", date: "2026-11-29", items: [], progress },
    }).settings!;

  it("练习内容仍然禁用 —— 没有主线题单，解禁了也排不出新题（§5.1）", () => {
    expect(withQueue({ completed: 0, due: 0, cap: 20 }).mode.disabled).toBe(true);
  });

  it("但禁用的理由要换成缺题单 —— 队列已经做出来了，旧理由从今天起是错的", () => {
    const mode = withQueue({ completed: 0, due: 0, cap: 20 }).mode;
    expect(mode.note).toContain("题单");
    expect(mode.note).not.toContain("队列");
  });

  it("设置页不再报「今天排几道」—— 那个数在今天那屏（搜源码）", () => {
    const src = readFileSync("src/panel/view.ts", "utf8");
    expect(src).not.toContain("summary");
  });
});

// —— 2B-3：解禁判据按**数据**走，不是写死的常量 ——

const withScope = (over: Partial<PanelState["scope"]>): PanelState => ({
  ...base,
  scope: { ...emptyScope(), ...over },
});

/** 两张卡各有一行叫「题单」（复习卡是筛选、新题卡是来源），所以按卡取。 */
const freshRow = (s: PanelState, title: string) =>
  viewFor({ ...s, practiceMode: "learn" }).settings!.fresh!.rows.find((r) => r.title === title)!;
const attrRow = (s: PanelState, title: string) =>
  viewFor(s).settings!.attrs!.rows.find((r) => r.title === title)!;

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
  it("没有题单时，内容和新卡那两行都带缺题单的理由（学习计划仍能点进去）", () => {
    const s = withScope({});
    const mode = viewFor(s).settings!.mode;
    expect(mode.disabled).toBe(true);
    expect(mode.note).toContain("lists/");
    for (const t of ["学习计划", "每日新增"]) expect(freshRow(s, t).note).toContain("lists/");
    // 「学习计划」没有题单也能点进去：选择页底下就是「新建题单」
    expect(freshRow(s, "学习计划").disabled).toBe(false);
    expect(freshRow(s, "每日新增").disabled).toBe(true);
  });

  it("有题单时解禁，学习计划那行进选择题单页", () => {
    const s = withScope(hasLists);
    expect(viewFor(s).settings!.mode.disabled).toBe(false);
    for (const t of ["学习计划", "每日新增"]) {
      expect(freshRow(s, t).disabled).toBe(false);
    }
    const r = freshRow(s, "学习计划");
    expect(r.kind === "tags" && r.action).toBe("openPicker:mainList");
  });

  it("题型有数据就解禁；没有 公司/… 时公司禁用并写理由", () => {
    const s = withScope({
      options: {
        ...emptyScope().options,
        techniques: { values: ["题型", "题型/二叉树"], counts: { 题型: 62, "题型/二叉树": 62 }, reason: null },
      },
    });
    expect(row(s, "题型").disabled).toBe(false);
    expect(row(s, "公司").disabled).toBe(true);
    expect(row(s, "公司").note).toContain("公司数据");
  });

  it("题型只看 题型/…：只有正文标签时题型禁用、标签解禁", () => {
    const s = withScope({
      options: {
        ...emptyScope().options,
        techniques: { values: ["组合"], counts: { 组合: 3 }, reason: null },
      },
    });
    expect(row(s, "题型").disabled).toBe(true);
    expect(row(s, "标签").disabled).toBe(false);
    expect(row(s, "标签").note).toBeNull();
  });

  it("没有正文标签时标签行禁用并写理由", () => {
    const s = withScope({
      options: {
        ...emptyScope().options,
        techniques: { values: ["公司/Meta", "题型/回溯"], counts: { "公司/Meta": 1, "题型/回溯": 1 }, reason: null },
      },
    });
    const r = row(s, "标签");
    expect(r.disabled).toBe(true);
    expect(r.note).toBe("正文里还没有 #标签");
    expect(r.kind === "tags" && r.action).toBe("openPicker:tags");
  });

  it("已选的分层标签分到三行（公司 / 题型 / 标签），去掉组名显示", () => {
    const s = withScope({ techniques: ["公司/Meta", "题型/回溯", "组合"] });
    const c = row(s, "公司");
    const t = row(s, "题型");
    const g = row(s, "标签");
    expect(c.kind === "tags" && c.tags).toEqual(["Meta"]);
    expect(t.kind === "tags" && t.tags).toEqual(["回溯"]);
    expect(g.kind === "tags" && g.tags).toEqual(["#组合"]);
  });

  it("公司还在回填：进度说在「公司」那一行下面", () => {
    const s = withScope({
      options: {
        ...emptyScope().options,
        techniques: { values: ["题型"], counts: { 题型: 1 }, reason: null },
        companies: { values: [], counts: {}, reason: "正在补公司标签，还剩 3 题" },
      },
    });
    expect(row(s, "公司").note).toBe("正在补公司标签，还剩 3 题");
  });

  it("时间和重置无条件解禁，时间三档照稿子", () => {
    const s = withScope({});
    const r = row(s, "时间");
    expect(r.disabled).toBe(false);
    expect(r.kind === "select" && r.options.map((o) => o.label)).toEqual([
      "不限",
      "最近 30 天",
      "最近 7 天",
    ]);
    expect(row(s, "重置").disabled).toBe(false);
    expect(row(s, "重置")).toMatchObject({ kind: "link", label: "清空", action: "clearScope" });
  });

  it("来源常显示（2026-12-03 用户：照稿子），排在属性卡第一行，显示已勾的来源名", () => {
    const one = withScope({ platforms: { selected: ["leetcode"], options: { values: ["leetcode"], counts: { leetcode: 3 }, reason: null } } });
    expect(titles(one)).toContain("来源");
    const many = withScope({
      platforms: { selected: ["leetcode", "note"], options: { values: ["leetcode", "note", "web"], counts: {}, reason: null } },
    });
    const v = viewFor(many).settings!;
    expect(v.attrs!.rows.map((r) => r.title)).toEqual(["来源", "公司", "题型", "清单", "重置"]);
    const r = v.attrs!.rows[0]!;
    expect(r.kind === "tags" && r.tags).toEqual(["LeetCode", "笔记"]);
    expect(r.kind === "tags" && r.action).toBe("openPicker:platforms");
    expect(r.tip).toBeTruthy();
  });

  it("时间选中值跟着范围走", () => {
    const s = withScope({ time: { kind: "recentDays", days: 7 } });
    const r = row(s, "时间");
    // value 是送出去的那个值，不是显示的那句话
    expect(r.kind === "select" && r.value).toBe("7");
  });

  it("「等范围筛选那一片」这句话从今天起不该再出现", () => {
    const notes = rows(withScope({})).map((r) => r.note ?? "").join("|");
    expect(notes).not.toContain("范围筛选那一片");
  });

  it("已选项全部渲染成 tag，不折叠", () => {
    const many = Array.from({ length: 12 }, (_, i) => `标签${i}`);
    const r = row(withScope({ techniques: many }), "标签");
    // 标签带 #（稿子）
    expect(r.kind === "tags" && r.tags).toEqual(many.map((t) => `#${t}`));
  });

  it("已选清单显示标题而不是文件路径", () => {
    const s = withScope({ ...hasLists, lists: [{ listId: "lists/fall.md", title: "秋招冲刺" }] });
    const r = attrRow(s, "清单");
    expect(r.kind === "tags" && r.tags).toEqual(["秋招冲刺"]);
  });

  it("题单解析错误出现在设置页上（§8.2）", () => {
    const s = withScope({ listErrors: [{ listId: "lists/a.md", text: "秋招冲刺：第 4 行读不懂" }] });
    expect(viewFor(s).notes.map((n) => n.text).join("|")).toContain("第 4 行读不懂");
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

  it("学习计划行：没选 = 空，选了 = 显示标题（选择 › 进选择题单页）", () => {
    const none = freshRow(withScope({ ...withLists, mainListId: null }), "学习计划");
    expect(none.kind === "tags" && none.tags).toEqual([]);
    const picked = freshRow(withScope({ ...withLists, mainListId: "lists/a.md" }), "学习计划");
    expect(picked.kind === "tags" && picked.tags).toEqual(["A"]);
  });

  it("学习计划有进度时标题后面带 · 做过/总数；没算出来只显示名字", () => {
    const sized = {
      options: {
        ...emptyScope().options,
        lists: { values: [{ listId: "lists/a.md", title: "A", size: 250 }], counts: { "lists/a.md": 250 }, reason: null },
      },
    };
    const withProgress = freshRow(
      withScope({ ...sized, mainListId: "lists/a.md", mainListProgress: { done: 63 } }),
      "学习计划",
    );
    expect(withProgress.kind === "tags" && withProgress.tags).toEqual(["A · 63/250"]);
    const noProgress = freshRow(withScope({ ...sized, mainListId: "lists/a.md" }), "学习计划");
    expect(noProgress.kind === "tags" && noProgress.tags).toEqual(["A"]);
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

describe("画出来的控件必须真的接着线", () => {
  const routerSrc = readFileSync(new URL("../../src/background/router.ts", import.meta.url), "utf8");

  /** 三种模式下的全部设置行 —— 哪张卡出现由 practiceMode 决定。 */
  const everyRow = () =>
    (["review", "new", "learn"] as const).flatMap((practiceMode) =>
      rows({ ...base, practiceMode }),
    );

  it("禁用的行要么没有 action，要么 action 是真接了线的 —— 不拿假 action 占位", () => {
    const panelLocal = new Set(["pickMethod", "openFeedback", "copyListPrompt"]);
    for (const r of everyRow()) {
      const a = "action" in r && r.action ? r.action : null;
      if (!r.disabled || a === null || a.startsWith("openPicker:") || panelLocal.has(a)) continue;
      expect(routerSrc, `${r.title} 禁用且 action ${a} 在 router 里没有分支`).toContain(`case "${a}"`);
    }
  });

  it("每个可用行的 action 在 router 的 switch 里有分支", () => {
    const missing = everyRow()
      .filter((r) => !r.disabled)
      .flatMap((r) => ("action" in r && r.action ? [r.action] : []))
      .filter((a) => !a.startsWith("openPicker:"))
      // 面板本地动作：攒草稿出预览，应用时发的是 applyPolicy
      // 面板本地动作（不发给后台）：复习方式草稿、反馈卡、新建题单的复制
      .filter((a) => a !== "pickMethod" && a !== "openFeedback" && a !== "copyListPrompt")
      .filter((a) => !routerSrc.includes(`case "${a}":`));
    expect([...new Set(missing)]).toEqual([]);
  });

  it("语言接线了：三档都能点，发 setLanguage", () => {
    const r = row(base, "语言");
    expect(r.disabled).toBe(false);
    expect(r.note).toBeNull();
    expect(r.kind === "seg" && r.options.every((o) => !o.disabled)).toBe(true);
    expect(r.kind === "seg" && r.current).toBe("system");
    expect("action" in r && r.action).toBe("setLanguage");
  });

  it("外观接线了：三档都能点，note 该消失", () => {
    const r = row(base, "外观");
    expect(r.disabled).toBe(false);
    expect(r.note).toBeNull();
    expect(r.kind === "seg" && r.options.every((o) => !o.disabled)).toBe(true);
    expect(r.kind === "seg" && r.current).toBe("system");
  });

  it("禁用也要画出来 —— 不是删掉（2A 定的规矩）", () => {
    expect(titles(base)).toContain("语言");
    expect(titles(base)).toContain("外观");
  });

});

describe("两行互斥：间隔阶梯属于阶梯复习，轮次进度属于轮次复习", () => {
  // 稿子第 2116 行：`$('#interval-settings').hidden=rounds; $('#round-settings').hidden=!rounds`
  const round = { ...base, policy: { ...base.policy, method: "round" as const } };

  it("阶梯复习：出间隔阶梯，不出轮次进度", () => {
    expect(titles(base)).toContain("间隔阶梯");
    expect(titles(base)).not.toContain("本轮进度");
  });

  it("轮次复习：反过来，长相照稿子是一行字", () => {
    expect(titles(round)).toContain("本轮进度");
    expect(titles(round)).not.toContain("间隔阶梯");
    expect(row(round, "本轮进度").kind).toBe("text");
  });

  it("不管哪一种，两行都不会同时出现", () => {
    for (const s of [base, round]) {
      const both = titles(s).filter((t) => t === "间隔阶梯" || t === "本轮进度");
      expect(both).toHaveLength(1);
    }
  });
});

describe("轮次复习（轮次 spec 界面）", () => {
  const progress = { number: 1, done: 18, total: 61, missing: 0, scopeChanged: false };
  const inRound = (o: Partial<typeof progress> | null = {}): PanelState => ({
    ...base,
    policy: { ...base.policy, method: "round" },
    round: o === null ? null : { ...progress, ...o },
  });

  it("进度行只有「做了 / 总数」：不写第几轮，也没有「开新一轮」（改范围立刻生效）", () => {
    expect(row(inRound(), "本轮进度")).toMatchObject({ kind: "text", value: "18 / 61", note: null });
    expect(titles(inRound())).not.toContain("开新一轮");
  });

  it("说明只剩读不到的", () => {
    expect(row(inRound({ missing: 2 }), "本轮进度").note).toBe("2 道读不到");
    expect(row(inRound({ scopeChanged: true }), "本轮进度").note).toBeNull();
  });

  it("这一轮做完了在等明天 → 进度行说清楚", () => {
    expect(row(inRound(null), "本轮进度")).toMatchObject({ value: "这一轮做完了，明天从头再来" });
  });

  it("复习方式行带着应用要送的完整参数 + 预览要的数", () => {
    const r = row({ ...base, policy: { ...base.policy, roundSize: 61 } }, "复习方式");
    expect(r.kind === "seg" && r.apply).toEqual({
      intervals: base.policy.intervals, dailyCap: 20, timezone: "America/Los_Angeles", roundSize: 61, nextNumber: 1,
    });
  });

  it("预览文案：天数向上取整；空范围单独说", () => {
    expect(roundPreviewText(61, 20)).toBe("一轮 61 道，每天 20 道，约 4 天过完");
    expect(roundPreviewText(0, 20, 1)).toBe("范围里还没有做过的题，这一轮会是空的");
  });
});

describe("回溯那一行（2026-12-02 新稿：不另起迁移历史行、没有暂停）", () => {
  const bf = (over: Partial<NonNullable<PanelState["backfill"]>> = {}): PanelState =>
    ({ ...base, backfill: { target: "all", label: "", inRepo: 312, solvedTotal: 414, status: "running", ...over } });
  it("是 3天 / 30天 / 90天 / 全部 的分段，发 setBackfill；3天 = off", () => {
    const r = row(bf(), "回溯");
    expect(r).toMatchObject({ kind: "seg", action: "setBackfill", current: "all" });
    expect((r as { options: Array<{ value: string; label: string }> }).options.map((o) => [o.value, o.label])).toEqual([
      ["off", "3天"], ["30", "30天"], ["90", "90天"], ["all", "全部"],
    ]);
  });
  it("进行中：小字「已迁移 x / 总数 道 · 正在补」", () => {
    expect(row(bf(), "回溯").note).toBe("已迁移 312 / 414 道 · 正在补");
  });
  it("总数还不知道：「已迁移 x 道 · 正在补」", () => {
    expect(row(bf({ solvedTotal: null }), "回溯").note).toBe("已迁移 312 道 · 正在补");
  });
  it("补完：「已迁移 x 道 · 已补完」", () => {
    expect(row(bf({ status: "done" }), "回溯").note).toBe("已迁移 312 道 · 已补完");
  });
  it("选了 3天（停）：「… · 已停」", () => {
    expect(row(bf({ target: "off", status: "idle" }), "回溯")).toMatchObject({
      current: "off", note: "已迁移 312 / 414 道 · 已停",
    });
  });
  it("退避等待：保留那句「暂停到 …（原因）」", () => {
    const r = row(bf({ status: "paused", label: "已补到 2025-03-14 · 暂停到 13:05（LeetCode 说太频繁了）" }), "回溯");
    expect(r.note).toBe("已迁移 312 / 414 道 · 暂停到 13:05（LeetCode 说太频繁了）");
  });
  it("没有「迁移历史」行", () => {
    expect(row(bf(), "迁移历史")).toBeUndefined();
  });
});

describe("进入之后：笔记导完再进去（2026-12-02）", () => {
  it("连上了但题库第一次还没读完 → 整屏「正在导入你的笔记…」带 x / y 和进度", () => {
    const v = viewFor({ ...base, connectedBefore: true, libraryLoading: { done: 100, total: 472 } });
    const c = v.onboarding!.connection!;
    expect(c.steps!.map((s) => s.text)).toEqual(["建仓库", "导入历史笔记"]); // 还是那一屏
    expect(c.enter).toBeFalsy();
    expect(c.entering!.text).toBe("正在导入你的笔记… 100 / 472");
    expect(c.entering!.progress).toBeCloseTo(100 / 472);
  });
  it("读完了（null）→ 不拦", () => {
    expect(viewFor({ ...base, connectedBefore: true, libraryLoading: null }).onboarding ?? null).toBeNull();
  });
});

describe("引导：选仓库一屏四步（2026-12-02）", () => {
  type NeedsRepo = Extract<PanelState["connection"], { kind: "needsRepo" }>;
  const two: NeedsRepo = {
    kind: "needsRepo",
    repos: [
      { owner: "me", repo: "kerno-data", branch: "main", private: true },
      { owner: "me", repo: "pub", branch: "trunk", private: false },
    ],
    listError: null,
  };
  const local = (over: Partial<RepoLocal> = {}): RepoLocal => ({ ...REPO_LOCAL_DEFAULT, ...over });
  const labels = (c: ReturnType<typeof repoCard>) => c.actions.map((a) => a.label);

  it("新建仓库的链接：名字 kerno-data、私有", () => {
    expect(NEW_REPO_URL).toBe("https://github.com/new?name=kerno-data&visibility=private");
  });

  it("一屏四步（2026-12-02）：建仓库（打开 › + 点开选已有的）/ 装上插件 / 导入历史笔记（复制 + 点开 prompt）+ 下面一个「进入」按钮", () => {
    const c = repoCard(two, local());
    expect(c.mode).toBe("setup");
    expect(c.title).toBe("去 GitHub 建好仓库");
    expect(c.steps!.map((s) => s.text)).toEqual(["建仓库", "导入历史笔记"]);
    expect(c.enter).toBe(true);
    expect(c.steps![0]!.more).toEqual({ kind: "repos" });
    expect(c.steps![1]!.more).toEqual({ kind: "prompt", text: IMPORT_PROMPT });
    expect(c.steps![1]!.link).toEqual({ label: "打开 ›", url: FORMAT_URL });
    expect(c.steps!.every((s) => s.sub === undefined)).toBe(true);
    expect(c.steps!.map((s) => (s.link && "url" in s.link ? s.link.url : null))).toEqual([NEW_REPO_URL, FORMAT_URL]);
    // 已有仓库列表 + 「用这个」画在第 1 步滑出来的那块里
    expect(c.repos!.map((r) => r.label)).toEqual(["kerno-data", "pub"]);
    expect(labels(c)).toEqual(["没看到？去安装", "刷新"]);
  });

  it("进度条只在点过「打开 ›」且后台真在等时出现", () => {
    expect(repoCard(two, local()).wait).toBe(false);
    expect(repoCard({ ...two, watching: true }, local()).wait).toBe(false);
    expect(repoCard({ ...two, watching: true }, local({ watching: true })).wait).toBe(true);
  });

  it("viewFor 在 needsRepo 时给这一屏，并把原始状态交给面板", () => {
    const v = viewFor({ ...base, connection: two }).settings!;
    expect(v.connection!.title).toBe("去 GitHub 建好仓库");
    expect(v.repoChoice).toEqual(two);
  });

  it("后台认出来但不够格自动选的那一个（suggested）→ 列表里压着它给人看；人自己点过的优先", () => {
    const c = repoCard({ ...two, suggested: { owner: "me", repo: "pub" } }, local());
    expect(c.repos!.map((r) => r.pressed)).toEqual([false, true]);
    expect(c.repos![1]!.tag).toBe("公开"); // 公开的警告照样在
    const mine = repoCard({ ...two, suggested: { owner: "me", repo: "pub" } }, local({ picked: "me/kerno-data" }));
    expect(mine.repos!.map((r) => r.pressed)).toEqual([true, false]);
  });

  it("两行同名（不同 owner）→ 写成 owner / repo，否则只写名字", () => {
    const c = repoCard(
      { ...two, repos: [...two.repos!, { owner: "org", repo: "kerno-data", branch: "main", private: true }] },
      local(),
    );
    expect(c.repos!.map((r) => r.label)).toEqual(["me / kerno-data", "pub", "org / kerno-data"]);
  });

  it("pick 还在列 / 列失败 / 一个都没有", () => {
    expect(repoCard({ ...two, repos: null }, local()).lines).toEqual(["正在列装了 Kerno 的仓库…"]);
    const bad = repoCard({ ...two, repos: null, listError: "连不上 GitHub —— 断网了？" }, local());
    expect(bad.bad).toBe(true);
    expect(bad.actions).toEqual([{ kind: "send", label: "重试", type: "listRepos", primary: true }]);
    const none = repoCard({ ...two, repos: [] }, local());
    expect(none.lines).toEqual(["还没有装了 Kerno 的仓库"]);
    expect(none.actions[0]).toMatchObject({ kind: "open", label: "去安装", primary: true });
  });
});

describe("等待确认 / 连不上：一句话 + 一个主按钮（Task 7）", () => {
  const NOW = 1_800_000_000;
  const card = (connection: PanelState["connection"]) =>
    viewFor({ ...base, connection }, NOW).settings!.connection!;

  it("authorizing → 「在 GitHub 输入这串码」+ 码 + 等待确认… + 主按钮「复制」", () => {
    const c = card({
      kind: "authorizing", userCode: "B93B-7856", verificationUri: "https://github.com/login/device",
      expiresAt: NOW + 12 * 60, interval: 5, error: null,
    });
    expect(c.title).toBe("在 GitHub 输入这串码");
    expect(c.lines).toEqual([]);
    expect(c.footnote).toBeNull();
    expect(c.code).toEqual({ text: "B93B-7856", expiresAt: NOW + 720, left: "还剩 12 分钟", label: "等待确认…" });
    expect(c.actions.filter((a) => a.primary).map((a) => a.label)).toEqual(["复制"]);
  });

  const failed = (problem: string, detail = "") =>
    card({ kind: "failed", owner: "me", repo: "kerno-data", problem, detail } as PanelState["connection"]);

  it("App 没装到这个仓库 → 「Kerno 还没装到这个仓库」+ 主按钮「去安装」+ 重试", () => {
    const c = failed("repoUnreachable");
    expect(c.title).toBe("连不上仓库");
    expect(c.lines).toEqual(["Kerno 还没装到这个仓库"]);
    expect(c.actions[0]).toMatchObject({ kind: "open", label: "去安装", primary: true });
    expect(c.actions.map((a) => a.label)).toContain("重试");
  });

  it("强制签名 → 「分支要求签名提交」+ 主按钮「重试」", () => {
    const c = failed("signedCommitsRequired");
    expect(c.lines).toEqual(["分支要求签名提交"]);
    expect(c.actions[0]).toMatchObject({ kind: "send", label: "重试", type: "connect", primary: true });
  });

  it("检查没做完 → 「检查没做完」+ 重试", () => {
    const c = failed("unknown", "GitHub 502");
    expect(c.lines).toEqual(["检查没做完"]);
    expect(c.actions[0]).toMatchObject({ label: "重试", primary: true });
  });

  it("空仓库 → 正文固定一句（GitHub 原话只进 note，不在卡上重复）", () => {
    const c = failed("emptyRepo", "建 README 被拒（403）");
    expect(c.lines).toEqual(["仓库是空的，建 README 没成功"]);
    expect(c.actions[0]).toMatchObject({ label: "重试", primary: true });
  });

  it("每种都还有「换一个仓库」这条退路，且只有一个主按钮", () => {
    for (const p of ["repoUnreachable", "signedCommitsRequired", "unknown", "emptyRepo", "legacyLayout"]) {
      const c = failed(p, "x");
      expect(c.actions.filter((a) => a.primary)).toHaveLength(1);
      expect(c.actions.map((a) => a.label)).toContain("换一个仓库");
    }
  });
});

describe("首次采集的进度写在「回溯」下面（没有「最近 3 天」大数字屏）", () => {
  const at = (fc: PanelState["firstCapture"]): PanelState =>
    ({ ...base, firstCapture: fc, backfill: { target: "all", label: "", inRepo: 312, solvedTotal: 414, status: "running" } });
  it("最近 3 天还在采：「正在迁移最近 3 天 · done / total 道」", () => {
    expect(row(at({ total: 5, done: 3, finished: false }), "回溯").note).toBe("正在迁移最近 3 天 · 3 / 5 道");
  });
  it("采完了 → 回到「已迁移 x / 总数 道 · 正在补」", () => {
    expect(row(at({ total: 5, done: 5, finished: true }), "回溯").note).toBe("已迁移 312 / 414 道 · 正在补");
  });
  it("设置页里没有 firstCapture 那张卡了", () => {
    expect("firstCapture" in viewFor(at({ total: 5, done: 3, finished: false })).settings!).toBe(false);
  });
});

describe("LeetCode 一组（2026-12-02）", () => {
  const lcGroup = (st: PanelState, now: number) =>
    viewFor(st, now).settings!.prefs.find((g) => g.rows[0]!.title === "LeetCode")!.rows;
  it("开着：开关 + 账号「echo · 3 分钟前同步」+ 回溯", () => {
    const now = 10_000;
    const rows = lcGroup({ ...base, leetcode: { on: true, account: "echo", lastRunAt: now - 180 } }, now);
    expect(rows.map((r) => r.title)).toEqual(["LeetCode", "账号", "回溯"]);
    expect(rows[0]).toMatchObject({ kind: "switch", on: true, action: "setLeetcode", note: null });
    expect(rows[1]).toMatchObject({ value: "echo · 3 分钟前同步" });
  });
  it("关着：只剩开关和一句说明", () => {
    const rows = lcGroup({ ...base, leetcode: { on: false, account: "echo", lastRunAt: null } }, 0);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "switch", on: false, note: LEETCODE_OFF_NOTE });
  });
});
