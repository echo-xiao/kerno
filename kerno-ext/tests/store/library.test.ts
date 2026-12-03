import { beforeEach, describe, expect, it } from "vitest";
import {
  allLibrary,
  libraryCount,
  librarySHAs,
  openDb,
  putLibrary,
  type KernoDb,
  type LibraryEntry,
} from "../../src/store/db.js";
import { cardIdFor } from "../../src/domain/paths.js";

const entry = (problemId: number, sha = "a"): LibraryEntry => ({
  cardId: cardIdFor(problemId, "x"),
  problemId,
  path: `cards/lc-${String(problemId).padStart(4, "0")}-x/meta.json`,
  blobSha: sha,
  slug: "x",
  title: "题",
  difficulty: "Easy",
  techniques: null,
  companies: null,
  lastAcceptedAt: 100,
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

let db: KernoDb;
let n = 0;
beforeEach(async () => {
  db = await openDb(`kerno-lib-${n++}`);
});

describe("library 表", () => {
  it("批量写进去能全量读回来", async () => {
    await putLibrary(db, [entry(1), entry(2)]);
    expect((await allLibrary(db)).map((e) => e.problemId).sort()).toEqual([1, 2]);
  });

  it("同一道题重复写是覆盖，不是追加", async () => {
    await putLibrary(db, [entry(1, "a")]);
    await putLibrary(db, [entry(1, "b")]);
    expect(await libraryCount(db)).toBe(1);
    expect((await allLibrary(db))[0]!.blobSha).toBe("b");
  });

  it("SHA 表给的是 path → sha，增量比对用它", async () => {
    await putLibrary(db, [entry(1, "a")]);
    expect(await librarySHAs(db)).toEqual(new Map([["cards/lc-0001-x/meta.json", "a"]]));
  });

  it("空库就是空的 —— 不是 0 道题，是还没灌过", async () => {
    expect(await libraryCount(db)).toBe(0);
  });

  it("一批里的所有题一起落盘 —— 半份索引比没有索引更糟", async () => {
    const poison = [entry(1), { ...entry(2), schedule: { boom: () => 1 } as never }];
    await expect(putLibrary(db, poison)).rejects.toThrow();
    expect(await libraryCount(db)).toBe(0);
  });
});
