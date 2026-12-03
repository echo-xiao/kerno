import { describe, expect, it } from "vitest";
import { allTags, decodeMeta, decodeMetaAt, encodeMeta } from "../../src/domain/metaCodec.js";

const schedule = {
  method: null, state: "waitingForFirstReview", stage: null, dueAt: null,
  lastCompletedAt: null, timezone: null, policyVersion: null, projectionVersion: 1,
};
const v2 = {
  schemaVersion: 2, domain: "leetcode", cardId: "lc-0022-generate-parentheses", kind: "leetcode",
  problemId: 22, slug: "generate-parentheses", title: "括号生成", difficulty: "Medium",
  techniques: ["回溯"], companies: ["Meta"], firstAcceptedAt: 100, lastAcceptedAt: 300, schedule,
  solutions: [], promptOrigin: "user", custom: "keep",
};

/** 和 commitPlan.jsonFile 一样排键（只比内容，不比缩进） */
function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.keys(v as Record<string, unknown>).sort().map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]));
  }
  return v;
}
const roundTrip = (raw: string): string => JSON.stringify(sortKeys(encodeMeta(decodeMeta(raw)!)));
const sorted = (raw: string): string => JSON.stringify(sortKeys(JSON.parse(raw)));

// 取自 kerno-data/cards/lc-0001-two-sum/meta.json 的形状（公司列表截短），外加一个插件不认识的键
const lcRaw = `{
 "cardId": "lc-0001-two-sum",
 "createdAt": 1753734385,
 "groups": { "公司": ["Google", "Amazon", "Meta"], "题型": ["Array", "Hash Table"] },
 "kind": "leetcode",
 "leetcode": { "difficulty": "Easy", "firstAcceptedAt": 1753734385, "lastAcceptedAt": 1791402149, "problemId": 1, "slug": "two-sum" },
 "schedule": { "dueAt": "2026-12-05", "lastCompletedAt": 1791402149, "method": "ebbinghaus", "policyVersion": "v1", "projectionVersion": 1, "stage": 1, "state": "scheduled", "timezone": "Asia/Shanghai" },
 "schemaVersion": 4,
 "tags": ["哈希"],
 "title": "Two Sum",
 "updatedAt": 1791402149,
 "x-unknown": { "keep": true }
}`;

// 网页卡（spec any-content §5、core-generic §3.1）：难度在 groups，完成时间在顶层
const webRaw = `{
 "cardId": "w-2026-12-01-raft",
 "createdAt": 1790000000,
 "groups": { "课程": ["MIT 6.824"], "难度": ["Medium"] },
 "kind": "web",
 "lastCompletedAt": 1790500000,
 "schedule": { "dueAt": null, "lastCompletedAt": null, "method": null, "projectionVersion": 1, "stage": null, "state": "waitingForFirstReview" },
 "schemaVersion": 4,
 "source": { "platform": "web", "url": "https://raft.github.io/" },
 "tags": ["分布式"],
 "title": "Raft",
 "updatedAt": 1790500000
}`;

const v3 = {
  schemaVersion: 3, cardId: "lc-0046-permutations", kind: "leetcode", title: "Permutations",
  createdAt: 1753000000, updatedAt: 1760000000,
  tags: ["组合", "题型/回溯", "题型/Array", "公司/Google"],
  leetcode: { problemId: 46, slug: "permutations", difficulty: "Medium", techniques: ["Array"], companies: ["Google"], companiesFetched: true, firstAcceptedAt: 1753000000, lastAcceptedAt: 1760000000 },
  schedule: { dueAt: "2026-12-10", lastCompletedAt: 1760000000, method: "ebbinghaus", projectionVersion: 1, stage: 2, state: "scheduled", policyVersion: "p1", timezone: "Asia/Shanghai" },
};
// 改实现之前用旧的 encodeMeta(decodeMeta(v3)) 跑出来写死的
const v3Expected = {
  cardId: "lc-0046-permutations", createdAt: 1753000000,
  groups: { 公司: ["Google"], 题型: ["Array", "回溯"] },
  kind: "leetcode",
  leetcode: { difficulty: "Medium", firstAcceptedAt: 1753000000, lastAcceptedAt: 1760000000, problemId: 46, slug: "permutations" },
  schedule: { dueAt: "2026-12-10", lastCompletedAt: 1760000000, method: "ebbinghaus", policyVersion: "p1", projectionVersion: 1, stage: 2, state: "scheduled", timezone: "Asia/Shanghai" },
  schemaVersion: 4, tags: ["组合"], title: "Permutations", updatedAt: 1760000000,
};

describe("metaCodec（spec §13）", () => {
  it("v2 读成 CardMeta：createdAt / updatedAt 取首次 / 最后 AC，正文标签空", () => {
    const m = decodeMeta(JSON.stringify(v2))!;
    expect(m.lc?.problemId).toBe(22);
    expect(m.createdAt).toBe(100);
    expect(m.updatedAt).toBe(300);
    expect(m.tags).toEqual([]);
  });

  it("写成 v4：leetcode 块 + groups（题型 / 公司）+ 只有正文标签的 tags，退役键不见了，未知键留着", () => {
    const m = decodeMeta(JSON.stringify(v2))!;
    m.tags = ["组合"];
    const out = encodeMeta(m);
    expect(out.schemaVersion).toBe(4);
    expect(out.tags).toEqual(["组合"]);
    expect(out.groups).toEqual({ 题型: ["回溯"], 公司: ["Meta"] });
    expect(out.leetcode).toEqual({ problemId: 22, slug: "generate-parentheses", difficulty: "Medium", firstAcceptedAt: 100, lastAcceptedAt: 300 });
    for (const k of ["problemId", "techniques", "companies", "solutions", "promptOrigin", "domain", "attrs", "lc", "firstCompletedAt", "lastCompletedAt"]) {
      expect(out).not.toHaveProperty(k);
    }
    expect(out.custom).toBe("keep");
  });

  it("v4 往返：正文标签和属性分得开", () => {
    const m = decodeMeta(JSON.stringify(v2))!;
    m.tags = ["组合", "面试/字节"];
    const back = decodeMeta(JSON.stringify(encodeMeta(m)))!;
    expect(back.tags).toEqual(["组合", "面试/字节"]);
    expect(back.attrs["题型"]).toEqual(["回溯"]);
    expect(back.attrs["公司"]).toEqual(["Meta"]);
    expect(back.createdAt).toBe(100);
    expect(back.updatedAt).toBe(300);
    expect(back.lc?.problemId).toBe(22);
  });

  it("公司没问过 → groups 里没有「公司」键，读回来也没有；清空过（[]）留着 []，不会被再填", () => {
    const out = encodeMeta(decodeMeta(JSON.stringify({ ...v2, companies: null }))!);
    expect(out.groups).toEqual({ 题型: ["回溯"] });
    expect(decodeMeta(JSON.stringify(out))!.attrs["公司"]).toBeUndefined();
    const cleared = encodeMeta(decodeMeta(JSON.stringify({ ...v2, companies: [] }))!);
    expect(decodeMeta(JSON.stringify(cleared))!.attrs["公司"]).toEqual([]);
  });

  it("用户建的属性原样往返", () => {
    const m = decodeMeta(JSON.stringify({ schemaVersion: 4, cardId: "n-1", kind: "note", title: "t", tags: ["堆"], groups: { 课程: ["CS61B"], 公司: ["字节"] }, schedule }))!;
    expect(m.attrs).toEqual({ 课程: ["CS61B"], 公司: ["字节"] });
    expect(encodeMeta(m).groups).toEqual({ 课程: ["CS61B"], 公司: ["字节"] });
  });

  it("v3 里生成的 题型/… 公司/… 读成属性，不当正文标签", () => {
    const v3b = { schemaVersion: 3, cardId: "lc-0022-generate-parentheses", title: "t", tags: ["组合", "题型/回溯", "公司/Google"], schedule,
      leetcode: { problemId: 22, slug: "generate-parentheses", techniques: ["回溯"], companies: null, companiesFetched: false } };
    const m = decodeMeta(JSON.stringify(v3b))!;
    expect(m.tags).toEqual(["组合"]);
    expect(m.attrs["公司"]).toEqual(["Google"]);
  });

  it("allTags 去重", () => {
    expect(allTags({ tags: ["题型/回溯"], attrs: { 题型: ["回溯"] } })).toEqual(["题型/回溯"]);
  });

  it("正文写短的 #回溯 / #meta：归到自己的 题型 / 公司 组，不重复", () => {
    expect(allTags({ tags: ["回溯", "meta", "组合"], attrs: { 题型: ["回溯"], 公司: ["Meta"] } })).toEqual([
      "题型/回溯", "公司/Meta", "组合",
    ]);
  });

  it("坏 JSON → null", () => {
    expect(decodeMeta("{")).toBeNull();
  });
});

describe("CardMeta 往返（core-generic §3.1：仓库格式不变）", () => {
  it("LeetCode v4 卡：解码再编码，排键后逐字节一致（含未知键）", () => {
    expect(roundTrip(lcRaw)).toBe(sorted(lcRaw));
  });

  it("网页卡 v4：难度留在 groups、完成时间留在顶层，逐字节一致", () => {
    expect(roundTrip(webRaw)).toBe(sorted(webRaw));
  });

  it("v3 LeetCode 卡：分层 tags 挪进 attrs，编码结果和改造前的 v4 输出一样", () => {
    const m = decodeMeta(JSON.stringify(v3))!;
    expect(m.attrs["题型"]).toContain("回溯");
    expect(m.tags).toEqual(["组合"]);
    expect(JSON.stringify(sortKeys(encodeMeta(m)))).toBe(JSON.stringify(sortKeys(v3Expected)));
  });

  it("LeetCode 卡的难度 / 身份 / AC 时间映射到 attrs / lc / firstCompletedAt", () => {
    const m = decodeMeta(lcRaw)!;
    expect(m.attrs["难度"]).toEqual(["Easy"]);
    expect(m.lc).toEqual({ problemId: 1, slug: "two-sum" });
    expect(m.firstCompletedAt).toBe(1753734385);
    expect(m.lastCompletedAt).toBe(1791402149);
    expect(m.kind).toBe("leetcode");
    expect(m.cardId).toBe("lc-0001-two-sum");
  });

  it("网页卡：难度在 attrs，没有 lc，顶层完成时间读进来", () => {
    const m = decodeMeta(webRaw)!;
    expect(m.attrs["难度"]).toEqual(["Medium"]);
    expect(m.lc).toBeUndefined();
    expect(m.firstCompletedAt).toBeNull();
    expect(m.lastCompletedAt).toBe(1790500000);
    expect(m.source).toEqual({ platform: "web", url: "https://raft.github.io/" });
  });

  it("没有 cardId 的旧 LeetCode meta 由题号算；笔记没有 cardId 时 decodeMeta 给 null，decodeMetaAt 用路径的", () => {
    const { cardId: _c, ...noId } = v2;
    expect(decodeMeta(JSON.stringify(noId))!.cardId).toBe("lc-0022-generate-parentheses");
    const note = JSON.stringify({ schemaVersion: 4, kind: "note", title: "t", tags: [], groups: {}, schedule });
    expect(decodeMeta(note)).toBeNull();
    expect(decodeMetaAt(note, "n-abc")!.cardId).toBe("n-abc");
  });
});

describe("真仓库 meta 往返（tests/fixtures/meta，原样拷自 kerno-data）", async () => {
  const { readdirSync, readFileSync } = await import("node:fs");
  const { jsonFile } = await import("../../src/sync/commitPlan.js");
  const dir = new URL("../fixtures/meta/", import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
  it("有夹具", () => expect(files.length).toBeGreaterThanOrEqual(3));
  for (const f of files) {
    it(`${f}：decodeMetaAt → encodeMeta → jsonFile 逐字节一致`, () => {
      const raw = readFileSync(new URL(f, dir), "utf8");
      expect(jsonFile(encodeMeta(decodeMetaAt(raw, f.replace(/\.json$/, ""))!))).toBe(raw);
    });
  }
});
