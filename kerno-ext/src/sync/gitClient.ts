import type { RepoFile } from "../domain/types.js";

export type GitErrorKind =
  | "auth"
  | "forbidden"
  | "rateLimited"
  | "notFound"
  | "notFastForward"
  | "network"
  | "other";

export class GitError extends Error {
  constructor(
    public readonly kind: GitErrorKind,
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "GitError";
  }
}

export interface GitClient {
  getHead(): Promise<string>;
  /** 整棵树的 path + blob sha。和 readPaths 共用同一次请求（按 commit 缓存）。 */
  treeEntries(commitSha: string): Promise<Array<{ path: string; sha: string }>>;
  readPaths(commitSha: string, paths: string[]): Promise<Record<string, string | null>>;
  /**
   * 一个请求拿齐 sha 和内容（contents 接口，实测 ~220ms）。
   * 代替 getHead + commits + trees + blobs 那四个往返（~1.3s）。
   *
   * `ref` **传 commit sha，不传分支名** —— 传 main 读到的快照可能已经是下一个
   * commit 了，于是 recapSha 记的是 Y 的 blob 而我们以为自己停在 X。
   * 参数顺序和 readPaths(commitSha, paths) 对齐，让「忘了传快照」
   * 变成编译错误而不是一个安静的 main。
   *
   * null = 文件不存在（404）。
   */
  readOne(ref: string, path: string): Promise<{ sha: string; text: string } | null>;
  /**
   * 读一个二进制文件（题解里的图），**原样返回 base64**。readOne 会把内容按
   * UTF-8 解成文字，图经过那一步就坏了。null = 文件不存在（404）。
   */
  readBinary(ref: string, path: string): Promise<string | null>;
  /**
   * 远端的 HEAD 变了没有。`"unchanged"` 是**正常返回值**（见 conditional）。
   * etag 存回 kv，下一次带着去问。
   */
  headIfChanged(etag: string | null): Promise<{ sha: string; etag: string | null } | "unchanged">;
  createCommit(input: { baseSha: string; files: RepoFile[]; message: string }): Promise<string>;
  updateRef(commitSha: string): Promise<void>;
  findCommitByOpId(opId: string): Promise<string | null>;
  /**
   * 空仓库没有任何 commit，Git Data API 读不了。contents 接口的 PUT 能在空仓库上
   * 建出第一个 commit。只在 preflight 判定空仓库时调一次。返回新 commit 的 sha。
   */
  createFirstFile(path: string, content: string, message: string): Promise<string>;
}

/** 连的是哪个仓库、写哪个分支。 */
export interface RepoRef {
  owner: string;
  repo: string;
  branch: string;
}

export interface GitConfig {
  /**
   * 仓库是**异步来源**（kv 里的 `repo`），和 token 同一个形状：每个请求前取一次。
   * 这样 `gitFor(db, now)` 仍然是同步的，调用方不用都改成 `await gitFor(...)`。
   */
  repo: () => Promise<RepoRef>;
  token: () => Promise<string>;
  /**
   * API 回了 401。token 是我们按时换的，401 只剩两种可能：授权被撤销了，
   * 或者本机时钟慢了让我们以为它还没过期。后者换一次就好，前者要落盘
   * 「授权失效」让设置页说出来 —— 由调用方判（connection.ts）。
   * 它出不出错都不影响原来那个 401 照样抛出去。
   */
  onUnauthorized?: () => Promise<void>;
  fetchImpl?: typeof fetch;
  /**
   * 批量读文本（GraphQL，一批 100 份一个请求；library/client.ts）。给了它，readPaths
   * 读两份以上就走这条，不再一份一个 `/git/blobs` —— 编辑属性一次改几百张卡的 meta，
   * 逐个读就是几百个 core 请求。它给 null 的（二进制 / 太大）再按 blob 单读。
   */
  readBatch?: (commitSha: string, paths: string[]) => Promise<Record<string, string | null>>;
}

export function makeGitClient(cfg: GitConfig): GitClient {
  const fetchImpl = cfg.fetchImpl ?? fetch;
  const base = async (): Promise<string> => {
    const r = await cfg.repo();
    return `https://api.github.com/repos/${r.owner}/${r.repo}`;
  };
  const branch = async (): Promise<string> => (await cfg.repo()).branch;

  function kindOf(res: Response, text: string): GitErrorKind {
    const rateLimited =
      res.status === 429 ||
      (res.status === 403 &&
        (res.headers.get("x-ratelimit-remaining") === "0" || /rate limit/i.test(text)));
    if (rateLimited) return "rateLimited";
    if (res.status === 401) return "auth";
    if (res.status === 403) return "forbidden";
    if (res.status === 404) return "notFound";
    if (res.status === 422 && /not a fast forward/i.test(text)) return "notFastForward";
    return "other";
  }

  /** 抛之前先告诉调用方 401 了；它自己的错只记一行，不盖掉原来那个 */
  async function failWith(res: Response, text: string): Promise<never> {
    if (res.status === 401 && cfg.onUnauthorized) {
      await cfg.onUnauthorized().catch((err: unknown) => {
        console.log("[kerno] 401 之后的善后失败:", String(err));
      });
    }
    throw new GitError(kindOf(res, text), res.status, `GitHub ${res.status}: ${text.slice(0, 200)}`);
  }

  async function headers(extra?: Record<string, string>): Promise<Record<string, string>> {
    return {
      Authorization: `Bearer ${await cfg.token()}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "content-type": "application/json",
      ...extra,
    };
  }

  async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
    // 先取仓库：没选仓库时它抛 notFound，一个请求都不发
    const url = `${await base()}${path}`;
    let res: Response;
    try {
      res = await fetchImpl(url, {
        ...init,
        headers: await headers(init.headers as Record<string, string> | undefined),
      });
    } catch (err) {
      throw new GitError("network", 0, err instanceof Error ? err.message : String(err));
    }
    if (res.ok) return (await res.json()) as T;

    return failWith(res, await res.text());
  }

  /**
   * 条件请求的出口。**304 是正常返回值，不是异常。**
   *
   * `api()` 走不了这条路：它是 `if (res.ok)`，而 **304 的 res.ok 是 false** ——
   * 那条路会把「没变」当成异常抛出去。而「没变」是这条路上最常见的那个结果
   * （轮询绝大多数时候什么都没变），把最热的路径做成 throw 是不对的。
   */
  async function conditional<T>(
    path: string,
    etag: string | null,
  ): Promise<{ status: 200; body: T; etag: string | null } | { status: 304 }> {
    const url = `${await base()}${path}`;
    let res: Response;
    try {
      res = await fetchImpl(url, {
        headers: await headers(etag ? { "If-None-Match": etag } : undefined),
      });
    } catch (err) {
      throw new GitError("network", 0, err instanceof Error ? err.message : String(err));
    }
    // 没变。**零配额**（实测：三次连续 304，x-ratelimit-remaining 一个数没动）
    if (res.status === 304) return { status: 304 };
    if (res.ok) {
      return { status: 200, body: (await res.json()) as T, etag: res.headers.get("etag") };
    }
    return failWith(res, await res.text());
  }

  // commit → 它的树：commit 不可变，记住就不会过期。读树和建 commit 都要它，
  // 不记的话每次推送同一个 commit 要问两遍
  const treeShaCache = new Map<string, string>();
  async function treeShaOf(commitSha: string): Promise<string> {
    const cached = treeShaCache.get(commitSha);
    if (cached) return cached;
    const commit = await api<{ tree: { sha: string } }>(`/git/commits/${commitSha}`);
    treeShaCache.set(commitSha, commit.tree.sha);
    return commit.tree.sha;
  }

  // 一轮采集会逐题读 meta.json，而每次 readPaths 都要先拿整棵树。
  // 仓库里是 414 道题、1700 多个文件，不缓存就是每题重拉一遍。
  // 键是 commit sha，所以缓存只在「同一个快照」内复用，不会读到旧内容。
  const treeCache = new Map<string, Map<string, string>>();

  async function blobShaByPath(commitSha: string): Promise<Map<string, string>> {
    const cached = treeCache.get(commitSha);
    if (cached) return cached;

    const tree = await api<{
      truncated: boolean;
      tree: { path: string; type: string; sha: string }[];
    }>(`/git/trees/${await treeShaOf(commitSha)}?recursive=1`);
    // 截断的树不是有效的完整索引，不能据此断言「这个文件不存在」。
    if (tree.truncated) throw new GitError("other", 200, "tree truncated: 需要逐子树遍历");

    const map = new Map(tree.tree.filter((e) => e.type === "blob").map((e) => [e.path, e.sha]));
    treeCache.set(commitSha, map);
    return map;
  }

  /** 批量读失败也要是 GitError —— outbox 按 kind 决定重试 / 停手（限流必须停） */
  async function readBatchAsGit(commitSha: string, paths: string[]): Promise<Record<string, string | null>> {
    try {
      return await cfg.readBatch!(commitSha, paths);
    } catch (err) {
      if (err instanceof GitError) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      const status = Number(/HTTP (\d+)/.exec(msg)?.[1] ?? 0);
      const kind: GitErrorKind =
        status === 429 || /rate limit/i.test(msg) ? "rateLimited"
          : status === 401 ? "auth"
            : status === 403 ? "forbidden"
              : status === 0 && !/GraphQL/.test(msg) ? "network"
                : "other";
      throw new GitError(kind, status, msg);
    }
  }

  // 提成具名函数：readOne 遇到 >1MB 的文件要退回这条路。
  async function readPathsImpl(
    commitSha: string,
    paths: string[],
  ): Promise<Record<string, string | null>> {
    const bySha = await blobShaByPath(commitSha);
    const out: Record<string, string | null> = {};
    const present = paths.filter((p) => bySha.has(p));
    for (const p of paths) if (!bySha.has(p)) out[p] = null;
    // 树里有的才去读：树说没有就是没有，不为它花请求
    const batched = cfg.readBatch && present.length >= 2 ? await readBatchAsGit(commitSha, present) : {};
    for (const path of present) {
      const got = batched[path];
      if (typeof got === "string") {
        out[path] = got;
        continue;
      }
      const sha = bySha.get(path)!;
      const blob = await api<{ content: string; encoding: string }>(`/git/blobs/${sha}`);
      out[path] = blob.encoding === "base64" ? decodeBase64(blob.content) : blob.content;
    }
    return out;
  }

  return {
    async getHead(): Promise<string> {
      const ref = await api<{ object: { sha: string } }>(`/git/ref/heads/${await branch()}`);
      return ref.object.sha;
    },

    async headIfChanged(etag) {
      const res = await conditional<{ object: { sha: string } }>(
        `/git/ref/heads/${await branch()}`,
        etag,
      );
      if (res.status === 304) return "unchanged";
      return { sha: res.body.object.sha, etag: res.etag };
    },

    async treeEntries(commitSha) {
      return [...(await blobShaByPath(commitSha))].map(([path, sha]) => ({ path, sha }));
    },

    readPaths: readPathsImpl,

    async readOne(ref, path) {
      let meta: { sha: string; size: number; encoding?: string; content?: string };
      try {
        meta = await api(`/contents/${path}?ref=${ref}`);
      } catch (err) {
        // 404 = 这道题还没写题解，是常态不是故障。别的错照样抛。
        if (err instanceof GitError && err.kind === "notFound") return null;
        throw err;
      }
      if (meta.encoding === "base64" && meta.content) {
        return { sha: meta.sha, text: decodeBase64(meta.content) };
      }
      // contents 接口对 >1MB 的文件**不返回内容**（只给元数据）。退回老路 ——
      // 一份超大题解不能变成「读不出来」。元数据里的 sha 是对的，直接用。
      const text = (await readPathsImpl(ref, [path]))[path];
      return text === null || text === undefined ? null : { sha: meta.sha, text };
    },

    async readBinary(ref, path) {
      let meta: { sha: string; encoding?: string; content?: string };
      try {
        meta = await api(`/contents/${path}?ref=${ref}`);
      } catch (err) {
        if (err instanceof GitError && err.kind === "notFound") return null;
        throw err;
      }
      if (meta.encoding === "base64" && meta.content) return meta.content.replace(/\n/g, "");
      // >1MB：contents 不给内容，按 sha 读 blob（blob 接口总是 base64）
      const blob = await api<{ content: string }>(`/git/blobs/${meta.sha}`);
      return blob.content.replace(/\n/g, "");
    },

    async createCommit({ baseSha, files, message }) {
      // 文本直接内联进 tree（GitHub 会自己建 blob）：一个 commit 的请求数和文件数无关。
      // 逐文件 POST /git/blobs 在导入几百篇题解时会撞内容创建的二级限流，重试还要再来一遍。
      // 只有图（base64）才单独建 blob —— tree 的 content 字段只收文本。
      const entries: Array<Record<string, string>> = [];
      // 单独建的 blob 按内容去重：同一个 commit 里一样的内容（几十个空文件、同一张图）只 POST 一次 ——
      // 逐个建会撞内容创建的二级限流（2026-12-03 导入只有标题的笔记）
      const made = new Map<string, string>();
      for (const f of files) {
        const encoding = f.encoding ?? "utf-8";
        // 空内容不内联：content: "" 可能被 GitHub 422，而 422 会让 outbox 永远重试
        if (encoding === "utf-8" && f.content !== "") {
          entries.push({ path: f.path, mode: "100644", type: "blob", content: f.content });
          continue;
        }
        const key = `${encoding}\0${f.content}`;
        let sha = made.get(key);
        if (sha === undefined) {
          sha = (
            await api<{ sha: string }>("/git/blobs", {
              method: "POST",
              body: JSON.stringify({ content: f.content, encoding }),
            })
          ).sha;
          made.set(key, sha);
        }
        entries.push({ path: f.path, mode: "100644", type: "blob", sha });
      }
      const tree = await api<{ sha: string }>("/git/trees", {
        method: "POST",
        body: JSON.stringify({
          // 无关文件靠 base_tree 原样留着；我们只列自己改的路径。
          base_tree: await treeShaOf(baseSha),
          tree: entries,
        }),
      });
      const commit = await api<{ sha: string }>("/git/commits", {
        method: "POST",
        body: JSON.stringify({ message, tree: tree.sha, parents: [baseSha] }),
      });
      return commit.sha;
    },

    async updateRef(commitSha) {
      // force 永远 false：这是唯一可靠的并发闸。
      await api<unknown>(`/git/refs/heads/${await branch()}`, {
        method: "PATCH",
        body: JSON.stringify({ sha: commitSha, force: false }),
      });
    },

    async createFirstFile(path, content, message) {
      const res = await api<{ commit: { sha: string } }>(`/contents/${path}`, {
        method: "PUT",
        body: JSON.stringify({ message, content: encodeBase64(content), branch: await branch() }),
      });
      return res.commit.sha;
    },

    async findCommitByOpId(opId) {
      const commits = await api<{ sha: string; commit: { message: string } }[]>(
        `/commits?sha=${await branch()}&per_page=30`,
      );
      return commits.find((c) => c.commit.message.includes(`Kerno-Op-Id: ${opId}`))?.sha ?? null;
    },
  };
}

function decodeBase64(b64: string): string {
  const bin = atob(b64.replace(/\n/g, ""));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function encodeBase64(text: string): string {
  let bin = "";
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin);
}
