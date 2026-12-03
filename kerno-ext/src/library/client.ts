/**
 * 批量读题库的 meta.json —— 唯一碰网络的地方。
 *
 * 为什么是 GraphQL 而不是逐个读 blob：实测（2026-11-29，真账号，414 道题）
 *   逐个 blob   188ms 一个 → 全量 78s、414 个 core 请求
 *   GraphQL     747ms / 20 个 → 全量约 15s、21 个请求，而且走独立的 5000 配额
 * §9 允许「可在验证后使用 GraphQL 批量 Blob 查询降低冷启动请求数」—— 已验证，
 * 20/20 全部返回。同一句话也写明「不为此恢复 content.json」：所以批量读的结果
 * 进本地索引，不进仓库。
 */

import type { RepoRef } from "../sync/gitClient.js";

export const GRAPHQL = "https://api.github.com/graphql";
/**
 * 一批 100 个（2026-12-02 从 20 调上来：首次连上读 472 份要串行 24 个请求、十几秒；
 * 100 个是 5 个请求）。一份 meta 几 KB，一批几百 KB；请求更少也更不容易撞限流。
 */
export const BATCH = 100;

export interface LibraryClient {
  /** path → 文件内容；文件不存在给 null（和「空文件」不是一回事）。 */
  readMetas(commitSha: string, paths: string[]): Promise<Record<string, string | null>>;
}

export interface LibraryClientConfig {
  /** 和 gitClient 同一个形状：仓库从 kv 来，每批请求前取一次 */
  repo: () => Promise<RepoRef>;
  token: () => Promise<string>;
  fetchImpl?: typeof fetch;
  batchSize?: number;
}

export function makeLibraryClient(cfg: LibraryClientConfig): LibraryClient {
  const fetchImpl = cfg.fetchImpl ?? fetch;
  const size = cfg.batchSize ?? BATCH;

  async function batch(commitSha: string, paths: string[]): Promise<Record<string, string | null>> {
    // 每个文件一个别名 f0..f19；expression 钉在同一个 commit 上 ——
    // 一轮读必须来自同一个快照，否则计划会建立在两个不同版本的仓库上（§9）。
    const fields = paths
      .map((p, i) => `f${i}: object(expression: ${JSON.stringify(`${commitSha}:${p}`)}) { ... on Blob { text isTruncated } }`)
      .join("\n");

    const { owner, repo: name } = await cfg.repo();
    const res = await fetchImpl(GRAPHQL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${await cfg.token()}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        query: `query { repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) {\n${fields}\n} }`,
      }),
    });
    // 带上正文：二级限流是 403 + "secondary rate limit"，调用方要靠这句认出限流
    if (!res.ok) throw new Error(`GraphQL HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);

    const body = (await res.json()) as {
      data?: { repository?: Record<string, { text?: string; isTruncated?: boolean } | null> };
      errors?: unknown[];
    };
    // 报错就整批失败。半份结果看起来和全份一样，而「少了 200 道题」在界面上
    // 会表现成「这些题不存在」。
    if (body.errors && body.errors.length > 0) {
      throw new Error(`GraphQL error: ${JSON.stringify(body.errors).slice(0, 200)}`);
    }
    const repo = body.data?.repository;
    if (!repo) throw new Error("GraphQL 返回里没有 repository");

    const out: Record<string, string | null> = {};
    paths.forEach((p, i) => {
      const node = repo[`f${i}`];
      // 大文件 GraphQL 只给前一截（isTruncated）。半截内容拿去合并再写回会把文件写坏，
      // 当作没读到：提交路径会退回按 blob 单读（gitClient.readPaths）
      out[p] = node?.isTruncated ? null : (node?.text ?? null);
    });
    return out;
  }

  return {
    async readMetas(commitSha, paths) {
      const out: Record<string, string | null> = {};
      for (let i = 0; i < paths.length; i += size) {
        Object.assign(out, await batch(commitSha, paths.slice(i, i + size)));
      }
      return out;
    },
  };
}
