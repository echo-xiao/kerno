import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import { connectJourneyKeys, syncJourney } from "../../src/background/journey.js";
import { getKv, openDb, setKv } from "../../src/store/db.js";
import type { Journey } from "../../src/domain/types.js";

const deps = async (sha: string, raw: string | null) => {
  const db = await openDb(`j-${Math.random()}`);
  const readMetas = vi.fn(async () => ({ "journey.json": raw }));
  return { db, readMetas, head: async () => "c1", tree: async () => [{ path: "journey.json", sha }] };
};

describe("syncJourney", () => {
  it("sha 没变不读", async () => {
    const d = await deps("s1", "{}");
    await setKv(d.db, "journeySha", "s1");
    expect(await syncJourney(d)).toEqual({ read: false });
    expect(d.readMetas).not.toHaveBeenCalled();
  });
  it("变了读一次：远端键进本机，本机独有的键还在", async () => {
    const d = await deps("s2", JSON.stringify({ scopeRows: ["课程"], currentPolicyVersion: "p2" }));
    await setKv(d.db, "journey", { currentPolicyVersion: "p1", localOnly: 1 });
    expect(await syncJourney(d)).toEqual({ read: true });
    expect(d.readMetas).toHaveBeenCalledTimes(1);
    expect(await getKv(d.db, "journey")).toEqual({ currentPolicyVersion: "p2", localOnly: 1, scopeRows: ["课程"] });
    expect(await getKv(d.db, "journeySha")).toBe("s2");
  });
  it("读不懂 / 读不回来：本机不动、不记 sha", async () => {
    const d = await deps("s3", "{坏");
    await setKv(d.db, "journey", { a: 1 });
    await syncJourney(d);
    expect(await getKv(d.db, "journey")).toEqual({ a: 1 });
    expect(await getKv(d.db, "journeySha")).toBeNull();
  });
});

describe("connectJourneyKeys", () => {
  it("改设置的 op 里不带 scopeRows 等属性排列", () => {
    const j = { schemaVersion: 1, domain: "leetcode", contentRoot: "cards", createdAt: "x", activeWriterId: "w", captureEpochStartedAt: 1, currentPolicyVersion: "p", scopeRows: ["公司"] } as Journey;
    expect(connectJourneyKeys(j)).not.toHaveProperty("scopeRows");
    expect(connectJourneyKeys(j).currentPolicyVersion).toBe("p");
  });
});
