// 控制台版：包进 IIFE（有些环境不吃顶层 await），错误显式打印，不静默失败。
(async () => {
  try {
    const OWNER = "echo-xiao";
    const REPO = "kerno-data";
    const BRANCH = "main";
    
    const token = await new Promise((resolve, reject) => {
      const req = indexedDB.open("kerno");
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const get = req.result.transaction("kv").objectStore("kv").get("tokens");
        get.onsuccess = () => resolve(get.result?.value?.accessToken ?? null);
        get.onerror = () => reject(get.error);
      };
    });
    if (!token) throw new Error("本地没有 token —— 先在面板里连接一次");
    
    const api = async (path) => {
      const res = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}${path}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
        },
      });
      if (!res.ok) throw new Error(`${path} -> ${res.status}`);
      return res.json();
    };
    
    const ms = (t) => `${Math.round(performance.now() - t)}ms`;
    
    // ---- 1. 拿到整棵树 ----
    let t = performance.now();
    const ref = await api(`/git/ref/heads/${BRANCH}`);
    const commit = await api(`/git/commits/${ref.object.sha}`);
    const tree = await api(`/git/trees/${commit.tree.sha}?recursive=1`);
    console.log(`[1] ref + commit + tree(recursive): ${ms(t)} · truncated=${tree.truncated} · 条目=${tree.tree.length}`);
    
    const metas = tree.tree.filter((e) => e.type === "blob" && /^problems\/[^/]+\/meta\.json$/.test(e.path));
    console.log(`    meta.json 共 ${metas.length} 个`);
    
    // ---- 2. 串行读 20 个 ----
    const sample = metas.slice(0, 20);
    t = performance.now();
    for (const e of sample) await api(`/git/blobs/${e.sha}`);
    const serial20 = performance.now() - t;
    console.log(`[2] 串行 20 个 blob: ${Math.round(serial20)}ms · 推全量 ${metas.length} 个 ≈ ${Math.round((serial20 / 20) * metas.length / 1000)}s`);
    
    // ---- 3. 并发 4 读 20 个（§9 建议的「可恢复的受限并发」）----
    const pool = async (items, n, fn) => {
      const queue = [...items];
      await Promise.all(Array.from({ length: n }, async () => {
        while (queue.length) await fn(queue.shift());
      }));
    };
    t = performance.now();
    await pool(sample, 4, (e) => api(`/git/blobs/${e.sha}`));
    const conc20 = performance.now() - t;
    console.log(`[3] 并发 4 读 20 个: ${Math.round(conc20)}ms · 推全量 ≈ ${Math.round((conc20 / 20) * metas.length / 1000)}s`);
    
    // ---- 4. GraphQL 批量：一次问 20 个文件的内容 ----
    const fields = sample
      .map((e, i) => `f${i}: object(expression: "${ref.object.sha}:${e.path}") { ... on Blob { text } }`)
      .join("\n");
    t = performance.now();
    const gq = await fetch("https://api.github.com/graphql", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ query: `query { repository(owner: "${OWNER}", name: "${REPO}") { ${fields} } }` }),
    });
    const gqBody = await gq.json();
    const gq20 = performance.now() - t;
    const got = Object.values(gqBody?.data?.repository ?? {}).filter(Boolean).length;
    console.log(`[4] GraphQL 一次问 20 个: ${Math.round(gq20)}ms · 拿到 ${got}/20 · 推全量 ≈ ${Math.round((gq20 / 20) * metas.length / 1000)}s（分 ${Math.ceil(metas.length / 20)} 次）`);
    if (gqBody.errors) console.log("    GraphQL errors:", JSON.stringify(gqBody.errors).slice(0, 300));
    
    // ---- 5. 限流余量 ----
    const rl = await fetch("https://api.github.com/rate_limit", { headers: { Authorization: `Bearer ${token}` } });
    const limits = await rl.json();
    console.log("[5] 限流:", JSON.stringify({ core: limits.resources?.core, graphql: limits.resources?.graphql }));
    
    console.log("[done] 量完了");
  } catch (e) {
    console.error("[kerno-measure] 失败:", e && e.message ? e.message : e, e);
  }
})();
