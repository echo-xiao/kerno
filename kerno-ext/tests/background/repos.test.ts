import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  LAST_PREFLIGHT_KEY,
  changeRepo,
  chooseRepo,
  listRepoChoices,
  newRepos,
  pickNewRepo,
  refreshRepoListing,
  repoListing,
  repoSuggestion,
  setRepoSuggestion,
} from "../../src/background/repos.js";
import { getKv, openDb, setKv, type KernoDb } from "../../src/store/db.js";

type Reply = { status?: number; body: unknown; link?: string };

/** 按 URL 回。同一个 URL 给数组就依次回（翻页） */
function stub(routes: Record<string, Reply | Reply[] | (() => never)>) {
  const calls: Array<{ url: string; auth: string }> = [];
  const f = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, auth: String((init?.headers as Record<string, string>)?.Authorization) });
    // 最长的键先匹配：/user/installations 是 /user/installations/1/repositories 的前缀
    const key = Object.keys(routes)
      .sort((a, b) => b.length - a.length)
      .find((k) => u.includes(k));
    if (!key) throw new Error(`没有为 ${u} 准备响应`);
    const r = routes[key]!;
    if (typeof r === "function") return r();
    const one = Array.isArray(r) ? (r.shift() as Reply) : r;
    return new Response(JSON.stringify(one.body), {
      status: one.status ?? 200,
      headers: { "content-type": "application/json", ...(one.link ? { link: one.link } : {}) },
    });
  });
  return { f: f as unknown as typeof fetch, calls };
}

const repo = (owner: string, name: string, over: Record<string, unknown> = {}) => ({
  name,
  full_name: `${owner}/${name}`,
  owner: { login: owner },
  default_branch: "main",
  private: true,
  permissions: { push: true },
  ...over,
});

const installs = (...ids: number[]) => ({
  total_count: ids.length,
  installations: ids.map((id) => ({ id, app_slug: "kerno", account: { login: `acct${id}` } })),
});

const deps = (f: typeof fetch) => ({ fetchImpl: f, token: async () => "ghu_t" });

describe("listRepoChoices —— 只列装了 App、你能推的", () => {
  it("两个安装各两个仓库 → 四项，按 owner/repo 排序；private 和默认分支透传", async () => {
    const { f, calls } = stub({
      "/user/installations?": { body: installs(1, 2) },
      "/user/installations/1/repositories": {
        body: { total_count: 2, repositories: [repo("zed", "b"), repo("zed", "a", { private: false })] },
      },
      "/user/installations/2/repositories": {
        body: { total_count: 2, repositories: [repo("amy", "notes", { default_branch: "trunk" }), repo("amy", "x")] },
      },
    });
    expect(await listRepoChoices(deps(f))).toEqual([
      { owner: "amy", repo: "notes", branch: "trunk", private: true },
      { owner: "amy", repo: "x", branch: "main", private: true },
      { owner: "zed", repo: "a", branch: "main", private: false },
      { owner: "zed", repo: "b", branch: "main", private: true },
    ]);
    expect(calls.every((c) => c.auth === "Bearer ghu_t")).toBe(true);
    expect(calls.every((c) => c.url.includes("per_page=100"))).toBe(true);
  });

  it("permissions.push 不是 true 的不收（App 装上了但你只能读 —— 选了也写不进去）", async () => {
    const { f } = stub({
      "/user/installations?": { body: installs(1) },
      "/user/installations/1/repositories": {
        body: {
          repositories: [
            repo("o", "ro", { permissions: { push: false, pull: true } }),
            repo("o", "nope", { permissions: undefined }),
            repo("o", "rw"),
          ],
        },
      },
    });
    expect((await listRepoChoices(deps(f))).map((r) => r.repo)).toEqual(["rw"]);
  });

  it("翻页：有 Link rel=next 就接着取（安装和仓库两层都是）", async () => {
    const { f, calls } = stub({
      "/user/installations?": [
        { body: installs(1), link: '<https://api.github.com/user/installations?per_page=100&page=2>; rel="next"' },
        { body: installs(2) },
      ],
      "/user/installations/1/repositories": [
        {
          body: { repositories: [repo("o", "a")] },
          link: '<https://api.github.com/user/installations/1/repositories?per_page=100&page=2>; rel="next", <https://api.github.com/x?page=2>; rel="last"',
        },
        { body: { repositories: [repo("o", "b")] } },
      ],
      "/user/installations/2/repositories": { body: { repositories: [repo("p", "c")] } },
    });
    expect((await listRepoChoices(deps(f))).map((r) => r.repo)).toEqual(["a", "b", "c"]);
    expect(calls.some((c) => c.url.includes("page=2"))).toBe(true);
  });

  it("0 个安装 → []（不是错 —— 界面据此给两步引导）", async () => {
    const { f } = stub({ "/user/installations?": { body: installs() } });
    expect(await listRepoChoices(deps(f))).toEqual([]);
  });

  it("401 → 抛 auth", async () => {
    const { f } = stub({ "/user/installations?": { status: 401, body: { message: "Bad credentials" } } });
    await expect(listRepoChoices(deps(f))).rejects.toMatchObject({ kind: "auth" });
  });

  it("断网 → 抛 network", async () => {
    const { f } = stub({
      "/user/installations?": () => {
        throw new TypeError("Failed to fetch");
      },
    });
    await expect(listRepoChoices(deps(f))).rejects.toMatchObject({ kind: "network" });
  });
});

describe("列表放内存缓存，不落盘", () => {
  let db: KernoDb;
  beforeEach(async () => {
    db = await openDb(`kerno-repos-${Math.random()}`);
  });

  it("还没列 → repos null、没有错", () => {
    expect(repoListing(db)).toEqual({ repos: null, listError: null });
  });

  it("列成功 → 缓存里是那份；失败 → 说人话", async () => {
    await refreshRepoListing(db, async () => [{ owner: "o", repo: "r", branch: "main", private: true }]);
    expect(repoListing(db).repos).toHaveLength(1);
    await refreshRepoListing(db, async () => {
      const { GitError } = await import("../../src/sync/gitClient.js");
      throw new GitError("network", 0, "Failed to fetch");
    });
    expect(repoListing(db)).toEqual({ repos: null, listError: "连不上 GitHub —— 断网了？" });
  });

  it("授权失效 → 说授权失效了", async () => {
    await refreshRepoListing(db, async () => {
      const { GitError } = await import("../../src/sync/gitClient.js");
      throw new GitError("auth", 401, "x");
    });
    expect(repoListing(db).listError).toMatch(/授权失效/);
  });
});

describe("chooseRepo / changeRepo", () => {
  let db: KernoDb;
  beforeEach(async () => {
    db = await openDb(`kerno-choose-${Math.random()}`);
  });
  const pick = { owner: "o", repo: "r", branch: "main" };

  it("写 repo、清 lastPreflight、跑 connect", async () => {
    await setKv(db, LAST_PREFLIGHT_KEY, { ok: false, problem: "emptyRepo", detail: "x" });
    const connect = vi.fn(async () => {
      // connect 跑的时候 repo 已经在了（gitFor 从 kv 读它）
      expect(await getKv(db, "repo")).toEqual(pick);
      expect(await getKv(db, LAST_PREFLIGHT_KEY)).toBeNull();
      return { ok: true };
    });
    expect(await chooseRepo(db, pick, connect)).toEqual({ ok: true });
    expect(connect).toHaveBeenCalledOnce();
  });

  it("已经连着（有 policy）→ 拒绝，**不改 repo**（换仓库不做）", async () => {
    await setKv(db, "policy", { policyVersion: "p" });
    await setKv(db, "repo", { owner: "echo-xiao", repo: "kerno-data", branch: "main" });
    const connect = vi.fn(async () => ({ ok: true }));
    const r = await chooseRepo(db, pick, connect);
    expect(r.ok).toBe(false);
    expect(await getKv(db, "repo")).toEqual({ owner: "echo-xiao", repo: "kerno-data", branch: "main" });
    expect(connect).not.toHaveBeenCalled();
  });

  it("形状不对的选择（空名、带斜杠）→ 拒绝", async () => {
    const connect = vi.fn(async () => ({ ok: true }));
    for (const bad of [
      { owner: "", repo: "r", branch: "main" },
      { owner: "o", repo: "a/b", branch: "main" },
      { owner: "o", repo: "r", branch: "" },
    ]) {
      expect((await chooseRepo(db, bad, connect)).ok).toBe(false);
    }
    expect(await getKv(db, "repo")).toBeNull();
  });

  it("列表在缓存里时，只认列表里的那几个", async () => {
    await refreshRepoListing(db, async () => [{ owner: "o", repo: "listed", branch: "main", private: true }]);
    const connect = vi.fn(async () => ({ ok: true }));
    expect((await chooseRepo(db, pick, connect)).ok).toBe(false);
    expect(await getKv(db, "repo")).toBeNull();
  });

  it("changeRepo：清 repo 和 lastPreflight", async () => {
    await setKv(db, "repo", pick);
    await setKv(db, LAST_PREFLIGHT_KEY, { ok: false, problem: "emptyRepo", detail: "x" });
    expect(await changeRepo(db)).toEqual({ ok: true });
    expect(await getKv(db, "repo")).toBeNull();
    expect(await getKv(db, LAST_PREFLIGHT_KEY)).toBeNull();
  });

  it("选了 / 换了仓库都清掉等新仓库时压着的那个（可能是公开的），不再替人压着", async () => {
    const pub = { owner: "o", repo: "public-one", branch: "main" };
    setRepoSuggestion(db, pub);
    await chooseRepo(db, pick, async () => ({ ok: true }));
    expect(repoSuggestion(db)).toBeNull();

    setRepoSuggestion(db, pub);
    await changeRepo(db);
    expect(repoSuggestion(db)).toBeNull();
  });

  it("changeRepo 在有 policy 时拒绝 —— 仓库一个字不动", async () => {
    await setKv(db, "repo", pick);
    await setKv(db, "policy", { policyVersion: "p" });
    expect((await changeRepo(db)).ok).toBe(false);
    expect(await getKv(db, "repo")).toEqual(pick);
  });
});

describe("pickNewRepo —— 新建后自动认出那一个", () => {
  const r = (repo: string, owner = "me") => ({ owner, repo, branch: "main", private: true });
  it("新出现恰好一个仓库 → 选它", () => {
    expect(pickNewRepo([r("a")], [r("a"), r("kerno-data")])?.repo).toBe("kerno-data");
  });
  it("没新增或新增不止一个 → 不自动选（选错就是往别人仓库写东西）", () => {
    expect(pickNewRepo([r("a")], [r("a")])).toBeNull();
    expect(pickNewRepo([], [r("x"), r("y")])).toBeNull();
  });
  it("按 owner+repo 比：同名不同 owner 是新的；分支 / 可见性变了不算新", () => {
    expect(pickNewRepo([r("kerno-data")], [r("kerno-data"), r("kerno-data", "org")])).toEqual(r("kerno-data", "org"));
    expect(pickNewRepo([r("kerno-data")], [{ ...r("kerno-data"), branch: "trunk", private: false }])).toBeNull();
  });
  it("只认私有的 kerno-data：新冒出来的公开仓库、别的名字都不自动选（可能是装 App 时勾上的老仓库）", () => {
    expect(pickNewRepo([], [{ ...r("kerno-data"), private: false }])).toBeNull();
    expect(pickNewRepo([], [r("my-notes")])).toBeNull();
    expect(pickNewRepo([], [r("Kerno-Data")])?.repo).toBe("Kerno-Data");
  });
  it("newRepos 列出全部新增（给「新增不止一个就停」用）", () => {
    expect(newRepos([r("a")], [r("a"), r("b"), r("c")]).map((x) => x.repo)).toEqual(["b", "c"]);
  });
});

describe("refreshRepoListing 并发复用一次列表", () => {
  it("两个同时的刷新 → 底下只列一次；列完再刷是新的一次", async () => {
    const db = await openDb(`kerno-repos-inflight-${Math.random()}`);
    let release!: () => void;
    const list = vi.fn(
      () => new Promise<Array<{ owner: string; repo: string; branch: string; private: boolean }>>((res) => {
        release = () => res([]);
      }),
    );
    const a = refreshRepoListing(db, list);
    const b = refreshRepoListing(db, list);
    expect(list).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([a, b]);
    expect(repoListing(db).repos).toEqual([]);
    const c = refreshRepoListing(db, list);
    release();
    await c;
    expect(list).toHaveBeenCalledTimes(2);
  });
});
