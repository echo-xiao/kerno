import { beforeEach, describe, expect, it } from "vitest";
import { currentCardOf, shouldRecheck } from "../../src/background/currentCard.js";
import { openDb, putLibrary, setKv, type KernoDb, type LibraryEntry } from "../../src/store/db.js";

/**
 * 当前标签页是哪张卡（spec 2026-12-03-kerno-generic-ui §3.1）：按注册表顺序问 detectTab / cardIdFor，只读本机。
 */
let db: KernoDb;
let n = 0;
beforeEach(async () => {
  db = await openDb(`kerno-current-${n++}`);
});

const base = (cardId: string, title: string): LibraryEntry => ({
  cardId,
  kind: "leetcode",
  path: `cards/${cardId}/meta.json`,
  blobSha: "a",
  title,
  attrs: {},
  tags: [],
  createdAt: null,
  updatedAt: null,
  lastCompletedAt: null,
  schedule: {
    method: null,
    state: "waitingForFirstReview",
    stage: null,
    dueAt: null,
    lastCompletedAt: null,
    timezone: null,
    policyVersion: null,
    projectionVersion: 1,
  },
});
const lcEntry = (problemId: number, slug: string, title: string): LibraryEntry => ({
  ...base(`lc-${String(problemId).padStart(4, "0")}-${slug}`, title),
  lc: { problemId, slug },
  source: { url: `https://leetcode.com/problems/${slug}/`, platform: "leetcode" },
});
const webEntry = (cardId: string, url: string, title: string): LibraryEntry => ({
  ...base(cardId, title),
  kind: "web",
  source: { url, platform: "web" },
});

describe("LeetCode 题页 → 那张 LC 卡（和原来 currentProblem 一样）", () => {
  it("题库里有：真实文件夹名、题库标题、不是新卡", async () => {
    await putLibrary(db, [lcEntry(33, "search-in-rotated-sorted-array", "33. 搜索旋转排序数组")]);
    const got = await currentCardOf(db, {
      url: "https://leetcode.com/problems/search-in-rotated-sorted-array/description/?envType=x",
      title: "Search in Rotated Sorted Array - LeetCode",
    });
    expect(got).toEqual({
      cardId: "lc-0033-search-in-rotated-sorted-array",
      platform: "leetcode",
      title: "33. 搜索旋转排序数组",
      url: "https://leetcode.com/problems/search-in-rotated-sorted-array/",
      isNew: false,
      lc: { problemId: 33, slug: "search-in-rotated-sorted-array" },
    });
  });

  it("题库里没有、slugMap 有：按题号 + slug 算，标题从页面标题切", async () => {
    await setKv(db, "lc:slugMap", { "brand-new": 9999 });
    const got = await currentCardOf(db, { url: "https://leetcode.com/problems/brand-new/", title: "Brand New - LeetCode" });
    expect(got).toMatchObject({ cardId: "lc-9999-brand-new", platform: "leetcode", title: "Brand New", isNew: true });
    expect(got?.lc).toEqual({ problemId: 9999, slug: "brand-new" });
  });

  it("本机哪儿都没有：题号 0（原来就这样），不发请求去问", async () => {
    const got = await currentCardOf(db, { url: "https://leetcode.com/problems/never-seen/" });
    expect(got).toMatchObject({ cardId: "lc-0000-never-seen", title: "never-seen", isNew: true });
  });

  it("LeetCode 上不是题目页（提交、题单、首页）→ 无卡，不落给 web", async () => {
    for (const url of [
      "https://leetcode.com/submissions/",
      "https://leetcode.com/problemset/",
      "https://leetcode.com/",
      "https://www.leetcode.com/u/someone/",
    ]) {
      expect(await currentCardOf(db, { url, title: "LeetCode" })).toBeNull();
    }
  });
});

describe("别的 http(s) 网页 → web", () => {
  it("题库里有归一化相同的 source.url → 那张卡（追踪参数、大小写域名、结尾斜杠不影响）", async () => {
    await putLibrary(db, [webEntry("w-zhihu-1", "https://zhihu.com/question/1", "知乎一问")]);
    const got = await currentCardOf(db, { url: "https://ZhiHu.com/question/1/?utm_source=x", title: "页面标题 - 知乎" });
    expect(got).toEqual({
      cardId: "w-zhihu-1",
      platform: "web",
      title: "知乎一问",
      url: "https://zhihu.com/question/1",
      isNew: false,
    });
  });

  it("没有 → cardId null、页面标题、归一化网址、isNew", async () => {
    const got = await currentCardOf(db, { url: "https://zhihu.com/question/1?utm_source=x", title: "页面标题 - 知乎" });
    expect(got).toEqual({
      cardId: null,
      platform: "web",
      title: "页面标题 - 知乎",
      url: "https://zhihu.com/question/1",
      isNew: true,
    });
  });

  it("没有标题 → 用网址", async () => {
    const got = await currentCardOf(db, { url: "https://example.com/a" });
    expect(got?.title).toBe("https://example.com/a");
  });
});

describe("不是网页 → 无卡（面板照旧 openProblem 空态）", () => {
  it("chrome:// / 扩展页 / 没有 URL", async () => {
    expect(await currentCardOf(db, { url: "chrome://extensions/" })).toBeNull();
    expect(await currentCardOf(db, { url: "chrome-extension://abc/sidepanel.html" })).toBeNull();
    expect(await currentCardOf(db, { url: undefined })).toBeNull();
    expect(await currentCardOf(db, undefined)).toBeNull();
  });
});

describe("LeetCode 题页只读 slugMap（每次切页都走这条，不反序列化 lc:catalog）", () => {
  it("不读 lc:catalog / lc:topicsDone，也不按 lc: 范围 getAll", async () => {
    await setKv(db, "lc:catalog", { fetchedAt: 1, items: [{ id: 1, slug: "two-sum", difficulty: "Easy" }] });
    await setKv(db, "lc:topicsDone", ["x"]);
    await setKv(db, "lc:slugMap", { "brand-new": 9999 });
    // idb 的方法要 this 是原库，vi.spyOn 会把它弄丢 —— 包一层记下 kv 的读
    const reads: Array<[string, unknown]> = [];
    const spy = new Proxy(db, {
      get(target, prop) {
        const v = Reflect.get(target, prop, target);
        if ((prop === "get" || prop === "getAll") && typeof v === "function") {
          return (store: string, q?: unknown) => {
            if (store === "kv") reads.push([prop, q]);
            return v.call(target, store, q);
          };
        }
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    const got = await currentCardOf(spy, { url: "https://leetcode.com/problems/brand-new/", title: "Brand New - LeetCode" });
    expect(got?.cardId).toBe("lc-9999-brand-new");
    expect(reads).toEqual([["get", "lc:slugMap"]]);
  });
});

describe("shouldRecheck：tabs.onUpdated 只认当前标签页的地址变化", () => {
  it("后台标签页换地址 → 不重算", () => {
    expect(shouldRecheck({ url: "https://example.com/a" }, { active: false })).toBe(false);
  });
  it("当前标签页换地址 → 重算", () => {
    expect(shouldRecheck({ url: "https://example.com/a" }, { active: true })).toBe(true);
  });
  it("当前标签页只改标题 / loading → 不重算（和之前一样）", () => {
    expect(shouldRecheck({ title: "x" } as { url?: string }, { active: true })).toBe(false);
    expect(shouldRecheck({ status: "complete" } as { url?: string }, { active: true })).toBe(false);
  });
});

describe("manifest", () => {
  it("有 tabs 权限：读别的网页的 URL / 标题要它（只有 host 权限时只读得到 leetcode / github）", async () => {
    const { readFileSync } = await import("node:fs");
    const m = JSON.parse(readFileSync(new URL("../../public/manifest.json", import.meta.url), "utf8"));
    expect(m.permissions).toContain("tabs");
  });
});
