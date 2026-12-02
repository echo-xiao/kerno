import { remainingFor, roomFor, usedOn } from "./quota.js";
import {
  itemIdFor,
  reviewSource,
  versionRefFor,
  type DailyPlan,
  type PlanInput,
  type PlanItem,
  type PlanVersion,
} from "./planToday.js";

/**
 * 当天改了设置：只重建未完成的部分（§7）。
 *
 * 三条规矩，每条都来自 §7.1：
 * - 完成项一个不动，**包括新上限比已完成数还低的时候** —— 调低上限是「停止新增推荐」，
 *   不是「撤销已经做过的」。
 * - 收缩时移出队尾的未开始项，移出的既不算完成也不算失败。
 * - 保留下来的未完成项**占名额**：还能补的 = 剩余额度 − 已保留项数。
 */
export function rebuild(
  current: DailyPlan,
  input: PlanInput,
): { plan: DailyPlan; version: PlanVersion; dropped: string[] } {
  // 两条队列各算各的。按 kind 分开**是必须的**，不是整洁问题：
  // 混在一起的话，几道新题项会被当成复习项挤掉复习的名额，而 §7.1 明说
  // 「新题不与复习共用额度」。
  // 「加入今天」加的：人的显式选择压过规则 —— 一个不动、不进下面的额度计算，排在最前。
  const pinned = current.items.filter((i) => i.added === true && i.status === "pending");
  const ruled = current.items.filter((i) => !(i.added === true && i.status === "pending"));
  const done = ruled.filter((i) => i.kind === "review" && i.status === "done");
  const pending = ruled.filter((i) => i.kind === "review" && i.status === "pending");
  const doneNew = ruled.filter((i) => i.kind === "new" && i.status === "done");
  const pendingNew = ruled.filter((i) => i.kind === "new" && i.status === "pending");

  const used = usedOn(input.events, input.today);
  const remaining = remainingFor(input.limits, used);

  // 人移出的也算「在」：重建补位时不把它补回来
  const present = new Set([...current.items.map((i) => i.problemId), ...(current.removed ?? [])]);
  const doneToday = new Set(
    input.events.filter((e) => e.activityDay === input.today).map((e) => e.problemId),
  );

  // —— 复习 ——
  // 已完成的那些不占「还能排几道」—— 它们已经在 used 里算过一次了。
  // 只做新题模式下一道都不留：这一档就是「今天不安排复习」（§5.1）。
  // 轮次方式：不在本轮待做里的复习项（比如刚从阶梯切过来时队列里那几道）移出 ——
  // 否则它们占着额度，「今天」就不是这一轮的题。移出的不算完成也不算失败（同收缩）。
  const inRound = input.round ? new Set(reviewSource(input).map((e) => e.problemId)) : null;
  const eligible = inRound ? pending.filter((i) => inRound.has(i.problemId)) : pending;
  const keepPending = input.mode === "new" ? [] : eligible.slice(0, Math.max(0, remaining.review));
  const kept = new Set(keepPending.map((i) => i.itemId));
  const droppedReview = pending.filter((i) => !kept.has(i.itemId)).map((i) => i.itemId);

  const topUp: PlanItem[] = [];
  const room = input.mode === "new" ? 0 : roomFor(remaining.review, keepPending.length);
  for (const entry of reviewSource(input)) {
    if (topUp.length >= room) break;
    if (present.has(entry.problemId) || doneToday.has(entry.problemId)) continue;
    topUp.push({
      itemId: itemIdFor(current.planId, "review", entry.problemId),
      problemId: entry.problemId,
      kind: "review",
      status: "pending",
      creditedBy: null,
    });
  }

  // —— 新题 ——
  // 和复习同一套规矩（已完成不动、未完成按额度保留、保留项占名额、收缩从队尾
  // 移出），唯一的不同是候选从哪来：复习来自题库 + 范围，新题来自主线题单的顺序。
  //
  // 这一段是 2B-1 时欠下的：那时 mode 恒为 review、mainList 恒为空，所以
  // rebuild 只写了复习。2B-3 把真的 mode 和题单喂了进来，但没回头补这里 ——
  // 于是「改设置」永远排不出新题，而改设置走的就只有 rebuild。
  const keepNew = input.mode === "review" ? [] : pendingNew.slice(0, Math.max(0, remaining.new));
  const droppedNew = pendingNew.slice(keepNew.length).map((i) => i.itemId);

  const freshTopUp: PlanItem[] = [];
  if (input.mode !== "review") {
    const known = new Set(input.library.map((e) => e.problemId));
    const roomNew = roomFor(remaining.new, keepNew.length);
    for (const problemId of input.mainList) {
      if (freshTopUp.length >= roomNew) break;
      // 在题库里 = 做过了，那就不是新题（§5.1：从主线题单取**尚未做过**的）
      if (known.has(problemId) || present.has(problemId) || doneToday.has(problemId)) continue;
      freshTopUp.push({
        itemId: itemIdFor(current.planId, "new", problemId),
        problemId,
        kind: "new",
        status: "pending",
        creditedBy: null,
      });
    }
  }

  const dropped = [...droppedReview, ...droppedNew];
  // 顺序和 planToday 一致：复习在前、新题在后。
  const items = [...pinned, ...done, ...keepPending, ...topUp, ...doneNew, ...keepNew, ...freshTopUp];
  const revision = current.revision + 1;

  const plan: DailyPlan = {
    ...current,
    revision,
    versionRef: versionRefFor(current.planId, revision),
    items,
  };

  const version: PlanVersion = {
    schemaVersion: 1,
    planId: current.planId,
    revision,
    createdAt: input.createdAt,
    date: current.date,
    timezone: input.timezone,
    settings: {
      mode: input.mode,
      reviewLimit: input.limits.reviewLimit,
      newGoal: input.limits.newGoal,
      scope: input.scope,
      mainListId: input.mainListId,
    },
    policyVersion: input.policyVersion,
    itemOrder: items.map((i) => i.itemId),
    roundRef: input.round?.roundId ?? null,
  };

  return { plan, version, dropped };
}
