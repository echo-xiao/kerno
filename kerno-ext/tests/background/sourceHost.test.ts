import { beforeEach, describe, expect, it, vi } from "vitest";
import { lcHost, makeSourceHost } from "../../src/background/sourceHost.js";
import { LC_KEY, LC_KV } from "../../src/platforms/leetcode/keys.js";
import { getKv, openDb, setKv, type KernoDb } from "../../src/store/db.js";
import type { CardMeta, SubmissionRecord } from "../../src/domain/types.js";

let db: KernoDb;
let n = 0;
const NOW = 1_800_000_000;
beforeEach(async () => {
  db = await openDb(`kerno-host-${n++}`);
});

describe("SourceHost.kv 自动加前缀（spec §4）", () => {
  it("读到的是真 `lc:` 键下的值（v7 迁移后的那个），不是 `lc:lc:`", async () => {
    await setKv(db, "lc:slugMap", { "two-sum": 1 });
    expect(await lcHost(db).kv.get(LC_KEY.slugMap)).toEqual({ "two-sum": 1 });
    expect(LC_KV.slugMap).toBe("lc:slugMap");
  });

  it("写到真 `lc:` 键下；不带前缀的同名核心键不受影响", async () => {
    await setKv(db, "historyBackfill", "旧名，迁移遗留");
    await lcHost(db).kv.put(LC_KEY.historyBackfill, { status: "idle" });
    expect(await getKv(db, "lc:historyBackfill")).toEqual({ status: "idle" });
    expect(await getKv(db, "historyBackfill")).toBe("旧名，迁移遗留");
    expect(await getKv(db, "lc:lc:historyBackfill")).toBeNull();
  });

  it("LC_KV 每个键 = lc: + LC_KEY 同名键", () => {
    for (const k of Object.keys(LC_KEY) as Array<keyof typeof LC_KEY>) expect(LC_KV[k]).toBe(`lc:${LC_KEY[k]}`);
  });

  it("coreKv 原名读、不加前缀", async () => {
    await setKv(db, "dailyPlan", { planId: "p" });
    expect(await lcHost(db).coreKv.get("dailyPlan")).toEqual({ planId: "p" });
  });

  it("别的前缀各管各的", async () => {
    await setKv(db, "x:k", 1);
    expect(await makeSourceHost(db, "x:").kv.get("k")).toBe(1);
    expect(await lcHost(db).kv.get("k")).toBeNull();
  });
});

describe("SourceHost.intake / readMeta", () => {
  it("一条 outbox：opId / writerId / createdAt 由 host 给，记录同一个事务落进 submissions，kvAfter 加前缀", async () => {
    const host = lcHost(db, { now: () => NOW, newId: (p) => `${p}-1`, writerId: "w" });
    const r: SubmissionRecord = {
      submissionId: "9", problemId: 1, slug: "two-sum", lang: "py", status: "Accepted", accepted: true, submittedAt: NOW - 1, capturedAt: NOW,
    };
    await host.intake({
      platform: "leetcode",
      archiveOnly: true,
      completions: [{ cardId: "lc-0001-two-sum", externalId: "9", at: NOW - 1, accepted: true, meta: null, record: r }],
      ops: [{ kind: "coverage", coverage: null as never }],
      kvAfter: { [LC_KEY.coverage]: { c: 1 } },
    });
    expect(await db.getAll("outbox")).toEqual([
      {
        opId: "op-1", writerId: "w",
        ops: [
          { kind: "captured", cardId: "lc-0001-two-sum", record: r, event: null, schedule: null, code: null, metaSeed: null },
          { kind: "coverage", coverage: null },
        ],
        status: "pending", attempts: 0, nextAttemptAt: null, lastError: null, createdAt: NOW, seq: 1,
      },
    ]);
    expect(await host.submissions.knownIds()).toEqual(new Set(["9"]));
    expect(await getKv(db, "lc:coverage")).toEqual({ c: 1 });
  });

  it("writerId 给函数：建 host、读写 kv 都不取，到 intake 才取，且只取一次", async () => {
    const get = vi.fn(async () => "w-lazy");
    const host = lcHost(db, { now: () => NOW, newId: (p) => `${p}-1`, writerId: get });
    await host.kv.put("x", 1);
    await host.kv.get("x");
    expect(get).not.toHaveBeenCalled();
    await host.intake({ platform: "leetcode", archiveOnly: true, completions: [], ops: [{ kind: "companies", updates: [] }] });
    await host.intake({ platform: "leetcode", archiveOnly: true, completions: [], ops: [{ kind: "companies", updates: [] }] });
    expect(get).toHaveBeenCalledOnce();
  });

  it("没给 writerId 的 host 不能排队", async () => {
    await expect(lcHost(db).intake({ platform: "leetcode", completions: [], ops: [] })).rejects.toThrow(/writerId/);
    expect(await db.getAll("outbox")).toEqual([]);
  });

  it("readMeta 转给 opts.readMeta；没给就抛错", async () => {
    const meta = { cardId: "lc-0001-two-sum" } as unknown as CardMeta;
    expect(await lcHost(db, { readMeta: async (id) => (id === "lc-0001-two-sum" ? meta : null) }).readMeta("lc-0001-two-sum")).toBe(meta);
    await expect(lcHost(db).readMeta("lc-0001-two-sum")).rejects.toThrow(/readMeta/);
  });
});
