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
  createCommit(input: { baseSha: string; files: RepoFile[]; message: string }): Promise<string>;
  updateRef(commitSha: string): Promise<void>;
  findCommitByOpId(opId: string): Promise<string | null>;
}

export interface GitConfig {
  owner: string;
  repo: string;
  branch: string;
  token: () => Promise<string>;
  fetchImpl?: typeof fetch;
}

export function makeGitClient(cfg: GitConfig): GitClient {
  const fetchImpl = cfg.fetchImpl ?? fetch;
  const base = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}`;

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

  async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
    let res: Response;
    try {
      res = await fetchImpl(`${base}${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${await cfg.token()}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "content-type": "application/json",
          ...(init.headers as Record<string, string> | undefined),
        },
      });
    } catch (err) {
      throw new GitError("network", 0, err instanceof Error ? err.message : String(err));
    }
    if (res.ok) return (await res.json()) as T;

    const text = await res.text();
    throw new GitError(kindOf(res, text), res.status, `GitHub ${res.status}: ${text.slice(0, 200)}`);
  }

  async function treeShaOf(commitSha: string): Promise<string> {
    const commit = await api<{ tree: { sha: string } }>(`/git/commits/${commitSha}`);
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

  return {
    async getHead(): Promise<string> {
      const ref = await api<{ object: { sha: string } }>(`/git/ref/heads/${cfg.branch}`);
      return ref.object.sha;
    },

    async treeEntries(commitSha) {
      return [...(await blobShaByPath(commitSha))].map(([path, sha]) => ({ path, sha }));
    },

    async readPaths(commitSha, paths) {
      const bySha = await blobShaByPath(commitSha);
      const out: Record<string, string | null> = {};
      for (const path of paths) {
        const sha = bySha.get(path);
        if (!sha) {
          out[path] = null;
          continue;
        }
        const blob = await api<{ content: string; encoding: string }>(`/git/blobs/${sha}`);
        out[path] = blob.encoding === "base64" ? decodeBase64(blob.content) : blob.content;
      }
      return out;
    },

    async createCommit({ baseSha, files, message }) {
      const blobs: { path: string; sha: string }[] = [];
      for (const f of files) {
        const blob = await api<{ sha: string }>("/git/blobs", {
          method: "POST",
          // 图是 base64 —— 按 utf-8 推上去的二进制内容是坏的
          body: JSON.stringify({ content: f.content, encoding: f.encoding ?? "utf-8" }),
        });
        blobs.push({ path: f.path, sha: blob.sha });
      }
      const tree = await api<{ sha: string }>("/git/trees", {
        method: "POST",
        body: JSON.stringify({
          // 无关文件靠 base_tree 原样留着；我们只列自己改的路径。
          base_tree: await treeShaOf(baseSha),
          tree: blobs.map((b) => ({ path: b.path, mode: "100644", type: "blob", sha: b.sha })),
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
      await api<unknown>(`/git/refs/heads/${cfg.branch}`, {
        method: "PATCH",
        body: JSON.stringify({ sha: commitSha, force: false }),
      });
    },

    async findCommitByOpId(opId) {
      const commits = await api<{ sha: string; commit: { message: string } }[]>(
        `/commits?sha=${cfg.branch}&per_page=30`,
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
