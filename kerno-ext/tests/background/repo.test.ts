import { describe, expect, it } from "vitest";
import { getRepo, migrateRepo, putRepo, requireRepo } from "../../src/background/repo.js";
import { getKv, openDb, setKv } from "../../src/store/db.js";

const fresh = () => openDb(`kerno-repo-${Math.random()}`);
const tokens = { accessToken: "a", expiresAt: 9e9, refreshToken: "r", refreshExpiresAt: 9e9 };

describe("repo 存在 kv 里", () => {
  it("没存过 → null；存了读得回", async () => {
    const db = await fresh();
    expect(await getRepo(db)).toBeNull();
    await putRepo(db, { owner: "a", repo: "b", branch: "dev" });
    expect(await getRepo(db)).toEqual({ owner: "a", repo: "b", branch: "dev" });
  });

  it("requireRepo 没选仓库时抛 notFound —— 不猜一个默认仓库", async () => {
    await expect(requireRepo(await fresh())).rejects.toMatchObject({ kind: "notFound" });
  });
});

describe("migrateRepo —— 旧安装自动补上原来那个", () => {
  it("有 tokens + policy、没 repo → 补 echo-xiao/kerno-data/main", async () => {
    const db = await fresh();
    await setKv(db, "tokens", tokens);
    await setKv(db, "policy", { policyVersion: "p1" });
    expect(await migrateRepo(db)).toBe(true);
    expect(await getRepo(db)).toEqual({ owner: "echo-xiao", repo: "kerno-data", branch: "main" });
  });

  it("有 policy 但 token 不在 → 照样补（policy 和 outbox 绑着那个仓库）", async () => {
    const db = await fresh();
    await setKv(db, "policy", { policyVersion: "p1" });
    await migrateRepo(db);
    expect((await getRepo(db))?.repo).toBe("kerno-data");
  });

  it("没 policy → 不补（新安装：让人自己选）", async () => {
    const db = await fresh();
    await setKv(db, "tokens", tokens);
    expect(await migrateRepo(db)).toBe(false);
    expect(await getRepo(db)).toBeNull();
  });

  it("已有 repo → 不动", async () => {
    const db = await fresh();
    await setKv(db, "policy", { policyVersion: "p1" });
    await putRepo(db, { owner: "a", repo: "b", branch: "dev" });
    expect(await migrateRepo(db)).toBe(false);
    expect(await getKv(db, "repo")).toEqual({ owner: "a", repo: "b", branch: "dev" });
  });
});
