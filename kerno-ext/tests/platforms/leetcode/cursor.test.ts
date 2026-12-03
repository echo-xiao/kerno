import { describe, expect, it } from "vitest";
import { advance, buildCoverage, startCapture, type RawSubmission } from "../../../src/platforms/leetcode/cursor.js";

function sub(id: string, ts: number): RawSubmission {
  return { id, titleSlug: `p-${id}`, lang: "python3", statusDisplay: "Accepted", timestamp: String(ts) };
}

/** 一页 20 条，时间严格递减 —— 实测的真实形状 */
function page(startId: number, startTs: number, n = 20): RawSubmission[] {
  return Array.from({ length: n }, (_, i) => sub(String(startId - i), startTs - i * 600));
}

const fresh = () => startCapture({ knownIds: new Set(), lookbackFrom: null, maxPages: 120 });

describe("offset 推进", () => {
  it("按实际返回条数推进，不按请求的 limit", () => {
    // 请求 limit=100 时服务端静默只给 20 条
    const s = advance(fresh(), page(1000, 1_800_000_000, 20));
    expect(s.offset).toBe(20);
    expect(s.collected).toHaveLength(20);
    expect(s.done).toBe(false);
  });

  it("连翻三页，offset 是三页实际条数之和", () => {
    let s = fresh();
    s = advance(s, page(1000, 1_800_000_000));
    s = advance(s, page(980, 1_800_000_000 - 20 * 600));
    s = advance(s, page(960, 1_800_000_000 - 40 * 600));
    expect(s.offset).toBe(60);
    expect(s.collected).toHaveLength(60);
  });
});

describe("终止依据", () => {
  it("撞上本地已知 ID 就停，且不收那一条", () => {
    const s0 = startCapture({ knownIds: new Set(["995"]), lookbackFrom: null, maxPages: 120 });
    const s = advance(s0, page(1000, 1_800_000_000));
    expect(s.done).toBe(true);
    expect(s.stopReason).toBe("knownId");
    expect(s.collected.map((r) => r.id)).toEqual(["1000", "999", "998", "997", "996"]);
  });

  it("越过首次回溯边界就停", () => {
    const boundary = 1_800_000_000 - 3 * 600;
    const s0 = startCapture({ knownIds: new Set(), lookbackFrom: boundary, maxPages: 120 });
    const s = advance(s0, page(1000, 1_800_000_000));
    expect(s.done).toBe(true);
    expect(s.stopReason).toBe("lookbackBoundary");
    expect(s.collected.map((r) => r.id)).toEqual(["1000", "999", "998", "997"]);
  });

  it("翻页上限触顶就停", () => {
    let s = startCapture({ knownIds: new Set(), lookbackFrom: null, maxPages: 2 });
    s = advance(s, page(1000, 1_800_000_000));
    expect(s.done).toBe(false);
    s = advance(s, page(980, 1_800_000_000 - 20 * 600));
    expect(s.done).toBe(true);
    expect(s.stopReason).toBe("pageLimit");
  });

  it("空页就停 —— 虽然实测从没出现过", () => {
    const s = advance(fresh(), []);
    expect(s.done).toBe(true);
    expect(s.stopReason).toBe("emptyPage");
  });

  it("hasNext 永远为真，所以状态里根本没有这个字段", () => {
    const s = fresh();
    expect("hasNext" in s).toBe(false);
  });

  it("已经停了就不再接受新页", () => {
    const stopped = advance(fresh(), []);
    const again = advance(stopped, page(1000, 1_800_000_000));
    expect(again).toBe(stopped);
  });
});

describe("翻页中有新提交插进头部", () => {
  it("重复看到的条目只收一次（去重靠 submissionId）", () => {
    let s = fresh();
    s = advance(s, page(1000, 1_800_000_000));
    // 第二页因为头部插入了 2 条新提交，整体下移，于是重复出现 982/981
    s = advance(s, [
      sub("982", 1_800_000_000 - 18 * 600),
      sub("981", 1_800_000_000 - 19 * 600),
      ...page(980, 1_800_000_000 - 20 * 600, 18),
    ]);
    const ids = s.collected.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(s.offset).toBe(40);
  });
});

describe("buildCoverage", () => {
  const state = advance(
    startCapture({ knownIds: new Set(), lookbackFrom: 1, maxPages: 120 }),
    page(1000, 1_800_000_000),
  );

  it("第一次采集记下窗口两端", () => {
    const c = buildCoverage(null, state, "echo", 1_800_001_000);
    expect(c.newestSubmittedAt).toBe(1_800_000_000);
    expect(c.oldestCoveredAt).toBe(1_800_000_000 - 19 * 600);
    expect(c.lastCaptureAt).toBe(1_800_001_000);
    expect(c.incomplete).toBe(false);
  });

  it("回溯边界触顶标不完整并记原因，不补成零", () => {
    const limited = advance(
      startCapture({ knownIds: new Set(), lookbackFrom: 1_800_000_000 - 600, maxPages: 120 }),
      page(1000, 1_800_000_000),
    );
    const c = buildCoverage(null, limited, "echo", 1_800_001_000);
    expect(c.incomplete).toBe(true);
    expect(c.incompleteReason).toBe("firstCaptureLookbackLimit");
  });

  it("一旦不完整就一直不完整 —— 后面干净的一轮不会把它洗白", () => {
    const prev = buildCoverage(
      null,
      advance(
        startCapture({ knownIds: new Set(), lookbackFrom: 1_800_000_000 - 600, maxPages: 120 }),
        page(1000, 1_800_000_000),
      ),
      "echo",
      1_800_001_000,
    );
    const next = buildCoverage(prev, state, "echo", 1_800_002_000);
    expect(next.incomplete).toBe(true);
    expect(next.incompleteReason).toBe("firstCaptureLookbackLimit");
    expect(next.oldestCoveredAt).toBe(prev.oldestCoveredAt);
  });

  it("空轮次不动窗口，只更新采集时间", () => {
    const empty = advance(fresh(), []);
    const prev = buildCoverage(null, state, "echo", 1_800_001_000);
    const next = buildCoverage(prev, empty, "echo", 1_800_009_000);
    expect(next.newestSubmittedAt).toBe(prev.newestSubmittedAt);
    expect(next.lastCaptureAt).toBe(1_800_009_000);
  });
});
