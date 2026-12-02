import { getKv, setKv, type KernoDb } from "../store/db.js";
import { GitError, type RepoRef } from "../sync/gitClient.js";

export type { RepoRef };

/**
 * 连的是哪个仓库。原先写死在 CONFIG 里，换一个人装就只能连我的仓库 ——
 * 而 GitHub App 按安装隔离权限，他连不上，得到的是一句「找不到仓库」。
 */
export const REPO_KEY = "repo";

export async function getRepo(db: KernoDb): Promise<RepoRef | null> {
  return getKv<RepoRef>(db, REPO_KEY);
}

export async function putRepo(db: KernoDb, repo: RepoRef): Promise<void> {
  await setKv(db, REPO_KEY, repo);
}

/**
 * 给 gitClient / libraryClient 当 provider 用。没选仓库就抛 notFound ——
 * 不猜一个默认仓库：猜错的代价是往别人的仓库里写东西。
 */
export async function requireRepo(db: KernoDb): Promise<RepoRef> {
  const repo = await getRepo(db);
  if (!repo) throw new GitError("notFound", 404, "还没选仓库");
  return repo;
}

/**
 * 2026-12-01 之前的那一份安装（只有我自己那一份）：仓库是写死的，kv 里没有 `repo`。
 * 升级之后要**什么都不用点**就还是已连接（验收 #11），所以启动时补上原来那个。
 *
 * 这是代码里**唯一**还写着这个仓库名的地方，它只服务那一份旧安装。
 *
 * 判据只看 `policy`（spec 写的是 tokens + policy）：policy 只能由 connect 写出来，
 * 而旧代码的 connect 只会连这个仓库 —— 有 policy 就一定是连的它。多看 tokens
 * 反而更危险：token 万一不在（比如以后授权失效清掉了），policy 和 outbox 还绑着
 * 这个仓库，不补的话界面会让人「选一个仓库」，选错了就是把 outbox 推到别处。
 * 新安装不会走到这里：新代码里 policy 一定是在选了 repo 之后才写的。
 */
export async function migrateRepo(db: KernoDb): Promise<boolean> {
  if (await getRepo(db)) return false;
  if (!(await getKv<unknown>(db, "policy"))) return false;
  await putRepo(db, { owner: "echo-xiao", repo: "kerno-data", branch: "main" });
  console.log("[kerno] 旧安装：仓库补成 echo-xiao/kerno-data（原先写死在 CONFIG 里）");
  return true;
}
