import { describe, expect, it, vi } from "vitest";
import { GitError } from "../../src/sync/gitClient.js";
import {
  needsRefresh,
  pollOnce,
  preflight,
  redact,
  refreshTokens,
  RefreshRejected,
  requestDeviceCode,
} from "../../src/auth/deviceFlow.js";

const json = (body: unknown, status = 200) =>
  vi.fn(
    async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
  ) as unknown as typeof fetch;

describe("requestDeviceCode", () => {
  it("不带 client_secret —— 这是「没有服务端」成立的根据", async () => {
    const f = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        new Response(
          JSON.stringify({
            device_code: "dc",
            user_code: "WDJB-MJHT",
            verification_uri: "https://github.com/login/device",
            interval: 5,
            expires_in: 900,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    const dc = await requestDeviceCode("Iv23li", 1000, f as unknown as typeof fetch);
    expect(dc).toEqual({
      deviceCode: "dc",
      userCode: "WDJB-MJHT",
      verificationUri: "https://github.com/login/device",
      interval: 5,
      expiresAt: 1900,
    });
    const body = String(f.mock.calls[0]![1]!.body);
    expect(body).not.toContain("client_secret");
  });
});

describe("pollOnce", () => {
  it("authorization_pending 是等待，不是失败", async () => {
    expect(await pollOnce("c", "dc", 1000, json({ error: "authorization_pending" }))).toEqual({
      kind: "pending",
    });
  });

  it("slow_down 带回新的间隔", async () => {
    expect(await pollOnce("c", "dc", 1000, json({ error: "slow_down", interval: 10 }))).toEqual({
      kind: "slowDown",
      interval: 10,
    });
  });

  it("拿到 token 时把两个有效期都算成绝对时间", async () => {
    const r = await pollOnce(
      "c",
      "dc",
      1000,
      json({
        access_token: "gho_x",
        expires_in: 28800,
        refresh_token: "ghr_y",
        refresh_token_expires_in: 15_638_400,
      }),
    );
    expect(r).toEqual({
      kind: "ok",
      tokens: {
        accessToken: "gho_x",
        expiresAt: 1000 + 28800,
        refreshToken: "ghr_y",
        refreshExpiresAt: 1000 + 15_638_400,
      },
    });
  });

  it("access_denied / expired_token 是错误", async () => {
    expect(await pollOnce("c", "dc", 1000, json({ error: "access_denied" }))).toEqual({
      kind: "error",
      code: "access_denied",
    });
  });
});

describe("refreshTokens", () => {
  it("用 refresh_token 换一组新的", async () => {
    const t = await refreshTokens(
      "c",
      "ghr_y",
      2000,
      json({
        access_token: "gho_z",
        expires_in: 28800,
        refresh_token: "ghr_z",
        refresh_token_expires_in: 15_638_400,
      }),
    );
    expect(t.accessToken).toBe("gho_z");
    expect(t.refreshToken).toBe("ghr_z");
    expect(t.expiresAt).toBe(2000 + 28800);
  });

  it("GitHub 明确拒了（带 error 码）→ RefreshRejected，带上那个码", async () => {
    const err = await refreshTokens("c", "bad", 2000, json({ error: "bad_refresh_token" }, 400)).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(RefreshRejected);
    expect((err as RefreshRejected).code).toBe("bad_refresh_token");
  });

  it("断网不是「被拒」—— 抛的不是 RefreshRejected（token 不能因为断网被清掉）", async () => {
    const f = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    const err = await refreshTokens("c", "r", 2000, f).catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(RefreshRejected);
  });

  it("刷新失败要抛错，不能静悄悄继续用过期的", async () => {
    await expect(
      refreshTokens("c", "bad", 2000, json({ error: "bad_refresh_token" }, 400)),
    ).rejects.toThrow();
  });
});

describe("needsRefresh", () => {
  const t = { accessToken: "a", expiresAt: 10_000, refreshToken: "r", refreshExpiresAt: 99_999 };

  it("提前两分钟就换 —— 不要等到请求打回来才发现过期", () => {
    expect(needsRefresh(t, 9_000)).toBe(false);
    expect(needsRefresh(t, 9_890)).toBe(true);
    expect(needsRefresh(t, 10_001)).toBe(true);
  });
});

describe("redact", () => {
  it("三种凭证字段都打码 —— spike 2 漏了 refresh，结果它被原样贴出去了", () => {
    const raw = JSON.stringify({
      access_token: "gho_secret",
      refresh_token: "ghr_secret",
      device_code: "dc_secret",
      user_code: "WDJB-MJHT",
    });
    const out = redact(raw);
    expect(out).not.toContain("gho_secret");
    expect(out).not.toContain("ghr_secret");
    expect(out).not.toContain("dc_secret");
    expect(out).toContain("WDJB-MJHT"); // 用户要照着念的那串不是秘密
  });
});

describe("preflight", () => {
  const gitWith = (
    head: () => Promise<string>,
    createFirstFile: (p: string, c: string, m: string) => Promise<string> = async () => "x",
    tree: Array<{ path: string; sha: string }> = [],
  ) => ({
    getHead: head,
    createFirstFile,
    treeEntries: vi.fn(async (_sha: string) => tree),
    readPaths: async () => ({}),
    readOne: async () => null,
    readBinary: async () => null,
    headIfChanged: async () => "unchanged" as const,
    createCommit: async () => "x",
    updateRef: async () => {},
    findCommitByOpId: async () => null,
  });

  it("一切正常时给出 HEAD", async () => {
    const r = await preflight(
      gitWith(async () => "base1"),
      async () => false,
    );
    expect(r).toEqual({ ok: true, headSha: "base1", signedCommitsKnown: true });
  });

  it("空仓库：404 里带 empty 字样", async () => {
    const r = await preflight(
      gitWith(async () => {
        throw new GitError("notFound", 404, "GitHub 404: Git Repository is empty.");
      }),
      async () => false,
    );
    expect(r).toMatchObject({ ok: false, problem: "emptyRepo" });
  });

  const emptyErr = () => new GitError("notFound", 404, "GitHub 404: Git Repository is empty.");

  it("空仓库：写一次 README 作为第一个 commit，然后按非空仓库继续", async () => {
    let created = false;
    const createFirstFile = vi.fn(async (_p: string, _c: string, _m: string) => {
      created = true;
      return "c0";
    });
    const getHead = vi.fn(async () => {
      if (!created) throw emptyErr();
      return "c0";
    });
    const r = await preflight(gitWith(getHead, createFirstFile), async () => false);
    expect(createFirstFile).toHaveBeenCalledTimes(1);
    expect(createFirstFile.mock.calls[0]![0]).toBe("README.md");
    expect(r).toEqual({ ok: true, headSha: "c0", signedCommitsKnown: true });
  });

  it("空仓库：GitHub 常回 409（kind other）也认", async () => {
    let created = false;
    const createFirstFile = vi.fn(async (_p: string, _c: string, _m: string) => {
      created = true;
      return "c0";
    });
    const r = await preflight(
      gitWith(async () => {
        if (!created) throw new GitError("other", 409, "GitHub 409: Git Repository is empty.");
        return "c0";
      }, createFirstFile),
      async () => false,
    );
    expect(createFirstFile).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ ok: true, headSha: "c0" });
  });

  it("空仓库：建完后的检查出错照常往上抛，不被吞成 emptyRepo", async () => {
    let created = false;
    await expect(
      preflight(
        gitWith(
          async () => {
            if (!created) throw emptyErr();
            return "c0";
          },
          async () => {
            created = true;
            return "c0";
          },
        ),
        async () => {
          throw new GitError("network", 0, "boom");
        },
      ),
    ).rejects.toMatchObject({ kind: "network" });
  });

  it("空仓库：写 README 失败 → 仍是 emptyRepo，只试了一次", async () => {
    const createFirstFile = vi.fn(async (_p: string, _c: string, _m: string) => {
      throw new GitError("forbidden", 403, "nope");
    });
    const r = await preflight(
      gitWith(async () => {
        throw emptyErr();
      }, createFirstFile),
      async () => false,
    );
    expect(createFirstFile).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ ok: false, problem: "emptyRepo", detail: "写 README 失败：nope" });
  });

  it("旧格式仓库（problems/ 有题、cards/ 没有）→ legacyLayout，用的是 HEAD 那棵树", async () => {
    const git = gitWith(async () => "base1", undefined, [{ path: "problems/0001-two-sum/meta.json", sha: "m" }]);
    const r = await preflight(git, async () => false);
    expect(r).toMatchObject({ ok: false, problem: "legacyLayout" });
    expect(git.treeEntries).toHaveBeenCalledWith("base1");
  });

  it("搬过家的仓库照常通过", async () => {
    const git = gitWith(async () => "base1", undefined, [
      { path: "problems/0001-two-sum/meta.json", sha: "m" },
      { path: "cards/lc-0001-two-sum/meta.json", sha: "m" },
    ]);
    expect(await preflight(git, async () => false)).toMatchObject({ ok: true });
  });

  it("非空仓库从不写文件", async () => {
    const createFirstFile = vi.fn(async (_p: string, _c: string, _m: string) => "x");
    await preflight(gitWith(async () => "base1", createFirstFile), async () => false);
    expect(createFirstFile).not.toHaveBeenCalled();
  });

  it("没装 App 或仓库不存在：同样是 404，但要分开说", async () => {
    const r = await preflight(
      gitWith(async () => {
        throw new GitError("notFound", 404, "GitHub 404: Not Found");
      }),
      async () => false,
    );
    expect(r).toMatchObject({ ok: false, problem: "repoUnreachable" });
  });

  it("开了强制签名就直接拦住 —— 扩展写出的 commit 未签名", async () => {
    const r = await preflight(
      gitWith(async () => "base1"),
      async () => true,
    );
    expect(r).toMatchObject({ ok: false, problem: "signedCommitsRequired" });
  });

  it("查不到分支保护时不假装查过了", async () => {
    const r = await preflight(
      gitWith(async () => "base1"),
      async () => null,
    );
    expect(r).toEqual({ ok: true, headSha: "base1", signedCommitsKnown: false });
  });
});
