import { describe, expect, it } from "vitest";
import { planCommit, requiredPaths } from "../../src/sync/commitPlan.js";
import type { OutboxOp } from "../../src/domain/types.js";

const SCHED = { method: null, state: "waitingForFirstReview", stage: null, dueAt: null, lastCompletedAt: null, timezone: null, policyVersion: null, projectionVersion: 1 };
const meta = (groups: Record<string, string[]>) => JSON.stringify({ schemaVersion: 4, cardId: "n-1", kind: "note", title: "t", tags: [], groups, schedule: SCHED });
const P = "cards/n-1/meta.json";
const run = (ops: OutboxOp[], existing: Record<string, string | null>) =>
  planCommit({ ops, existing, writerId: "w", opId: "o", timezone: "UTC", today: "2026-12-03" });
const written = (r: ReturnType<typeof run>, path = P) => {
  const f = r.files.find((x) => x.path === path);
  return f ? JSON.parse(f.content) : undefined;
};
const edit = (group: string, add: string[], remove: string[] = []): OutboxOp => ({ kind: "attrEdit", edits: [{ cardId: "n-1", group, add, remove }] });

describe("attrEdit：在远端那份上加减", () => {
  it("加值：远端已有的另一个值留着（不是拿本地覆盖）", () => {
    expect(written(run([edit("课程", ["书"])], { [P]: meta({ 课程: ["面经"] }) })).groups.课程).toEqual(["面经", "书"]);
  });
  it("用户属性减到空 → 键去掉；公司减到空 → 留 []（LeetCode 不再填）", () => {
    expect(written(run([edit("课程", [], ["面经"])], { [P]: meta({ 课程: ["面经"] }) })).groups).not.toHaveProperty("课程");
    expect(written(run([edit("公司", [], ["Meta"])], { [P]: meta({ 公司: ["Meta"] }) })).groups.公司).toEqual([]);
  });
  it("题型照样能加", () => {
    expect(written(run([edit("题型", ["回溯"])], { [P]: meta({}) })).groups.题型).toEqual(["回溯"]);
  });
  it("远端没有 meta → 不造；已经有这个值 → 文件不进 commit", () => {
    expect(run([edit("课程", ["书"])], { [P]: null }).files).toEqual([]);
    expect(run([edit("课程", ["书"])], { [P]: meta({ 课程: ["书"] }) }).files).toEqual([]);
  });
  it("@ 只读属性不写", () => {
    expect(run([edit("@difficulty", ["Hard"])], { [P]: meta({}) }).files).toEqual([]);
  });
  it("难度：LeetCode 卡写 leetcode.difficulty，不进 groups；笔记写 groups.难度；单值", () => {
    const lc = JSON.stringify({ schemaVersion: 4, cardId: "n-1", kind: "leetcode", title: "Two Sum", tags: [], groups: { 题型: ["Array"] }, leetcode: { problemId: 1, slug: "two-sum", difficulty: "Easy", firstAcceptedAt: null, lastAcceptedAt: null }, schedule: SCHED });
    const out = written(run([edit("难度", ["Hard"], ["Easy"])], { [P]: lc }));
    expect(out.leetcode.difficulty).toBe("Hard");
    expect(out.groups).toEqual({ 题型: ["Array"] });
    // 远端已被另一台改成 Medium：加一个值就是换掉，不留两个
    const remoteMedium = lc.replace('"Easy"', '"Medium"');
    expect(written(run([edit("难度", ["Hard"], ["Easy"])], { [P]: remoteMedium })).leetcode.difficulty).toBe("Hard");
    // 只减不加（排着的旧 op）：LeetCode 卡不写 null，整张不进 commit
    expect(run([edit("难度", [], ["Easy"])], { [P]: lc }).files).toEqual([]);
    expect(written(run([edit("难度", [], ["Hard"])], { [P]: meta({ 难度: ["Hard"], 课程: ["书"] }) })).groups).toEqual({ 课程: ["书"] });
    const note = written(run([edit("难度", ["Medium"], ["Hard"])], { [P]: meta({ 难度: ["Hard"], 课程: ["书"] }) }));
    expect(note.groups).toEqual({ 难度: ["Medium"], 课程: ["书"] });
    expect(note).not.toHaveProperty("leetcode");
    expect(written(run([edit("难度", ["Hard"])], { [P]: meta({ 难度: ["Easy"] }) })).groups.难度).toEqual(["Hard"]);
  });
  it("难度：不是 Easy / Medium / Hard 的值不写", () => {
    expect(run([edit("难度", ["Super hard"])], { [P]: meta({}) }).files).toEqual([]);
  });
  it("requiredPaths 带上每张卡的 meta", () => {
    expect(requiredPaths([{ kind: "attrEdit", edits: [{ cardId: "a", group: "课程", add: ["x"], remove: [] }, { cardId: "b", group: "课程", add: ["x"], remove: [] }] }], "UTC")).toEqual(["cards/a/meta.json", "cards/b/meta.json"]);
  });
});

describe("attrRename", () => {
  it("并进新名、去重；旧键去掉", () => {
    const g = written(run([{ kind: "attrRename", from: "课程", to: "出处", cardIds: ["n-1"] }], { [P]: meta({ 课程: ["书", "课"], 出处: ["书"] }) })).groups;
    expect(g).toEqual({ 出处: ["书", "课"] });
  });
  it("公司 / 题型不改键", () => {
    expect(run([{ kind: "attrRename", from: "公司", to: "雇主", cardIds: ["n-1"] }], { [P]: meta({ 公司: ["Meta"] }) }).files).toEqual([]);
  });
});

describe("journeyKeys", () => {
  const J = "journey.json";
  it("只改给的键，远端其他键原样", () => {
    const j = written(run([{ kind: "journeyKeys", set: { scopeRows: ["公司"] } }], { [J]: JSON.stringify({ currentPolicyVersion: "p1", scopeRows: ["题型"] }) }), J);
    expect(j).toEqual({ currentPolicyVersion: "p1", scopeRows: ["公司"] });
  });
  it("远端没有 journey.json → 不写", () => {
    expect(run([{ kind: "journeyKeys", set: { scopeRows: [] } }], { [J]: null }).files).toEqual([]);
  });
  it("提交说明说清楚改了什么", () => {
    expect(run([edit("课程", ["书"])], { [P]: meta({}) }).message).toContain("改属性 1 张卡");
  });
});

describe("cardInfo：笔记页改标题 / 来源（spec 2026-12-03-kerno-generic-ui §3.4）", () => {
  const web = JSON.stringify({ schemaVersion: 4, cardId: "n-1", kind: "web", title: "t", source: { url: "https://a.com/x", platform: "web" }, tags: [], groups: { 课程: ["书"] }, schedule: SCHED });
  const lc = JSON.stringify({ schemaVersion: 4, cardId: "n-1", kind: "leetcode", title: "Two Sum", tags: [], groups: {}, schedule: SCHED, leetcode: { problemId: 1, slug: "two-sum", difficulty: "Easy", firstAcceptedAt: 1, lastAcceptedAt: 1 } });
  it("要读的就是那张卡的 meta", () => {
    expect(requiredPaths([{ kind: "cardInfo", cardId: "n-1", title: "x" }], "UTC")).toEqual([P]);
  });
  it("title 只改 title：别的键（远端另一台刚加的属性）原样", () => {
    const m = written(run([{ kind: "cardInfo", cardId: "n-1", title: "新" }], { [P]: web }));
    expect(m).toMatchObject({ title: "新", kind: "web", groups: { 课程: ["书"] }, source: { url: "https://a.com/x" } });
  });
  it("web → note：kind 和 source.platform 一起换，url 留着；note → web 换回来", () => {
    const toNote = written(run([{ kind: "cardInfo", cardId: "n-1", platform: "note" }], { [P]: web }));
    expect(toNote).toMatchObject({ kind: "note", source: { url: "https://a.com/x", platform: "note" } });
    const back = written(run([{ kind: "cardInfo", cardId: "n-1", platform: "web" }], { [P]: JSON.stringify(toNote) }));
    expect(back).toMatchObject({ kind: "web", source: { url: "https://a.com/x", platform: "web" } });
    expect(run([{ kind: "cardInfo", cardId: "n-1", platform: "note" }], { [P]: web }).message).toContain("改来源");
  });
  it("LeetCode 卡的来源不改；没有网址的笔记改不成网页；远端没有 meta 不造", () => {
    expect(run([{ kind: "cardInfo", cardId: "n-1", platform: "note" }], { [P]: lc }).files).toEqual([]);
    expect(run([{ kind: "cardInfo", cardId: "n-1", platform: "web" }], { [P]: meta({}) }).files).toEqual([]);
    expect(run([{ kind: "cardInfo", cardId: "n-1", title: "x" }], { [P]: null }).files).toEqual([]);
  });
});
