import { defaultPolicyParams, policyVersionOf } from "./policy.js";
import type { Policy, PolicyParams, UnixSeconds } from "../domain/types.js";

export interface PolicyParamsInput {
  method: "interval" | "round";
  intervals: number[];
  /**
   * 每日复习上限**不属于策略**（架构规格 §8.1）：策略管「怎么算下次日期」，
   * 额度管「今天安排几道」，后者的快照存在计划版本里。它在这里只是为了
   * 一次提交里能一起改，不会进 policyVersion 的哈希。
   */
  dailyCap: number;
  timezone: string;
}

/** 当前生效的设置 —— 策略在仓库里，额度在别处，所以分开传。 */
export interface CurrentSettings {
  policy: Policy;
  dailyCap: number;
}

export interface PolicyPreview {
  policyVersion: string;
  changed: string[];
  /**
   * §5.3 (a)：新参数默认只影响此后的完成，已排好的 dueAt 不动。
   * 要动必须是用户明确点「重排当前安排」，那会另记 ScheduleRebased —— 不在本片。
   */
  affectsExisting: false;
}

/** 完整快照，不是 diff（§8.1）。 */
function paramsOf(input: PolicyParamsInput): PolicyParams {
  return { ...defaultPolicyParams(input.timezone), method: input.method, intervals: input.intervals };
}

export async function previewPolicy(
  current: CurrentSettings,
  input: PolicyParamsInput,
): Promise<PolicyPreview> {
  const changed: string[] = [];
  if ((current.policy.method ?? "interval") !== input.method) changed.push("复习方式");
  if (JSON.stringify(current.policy.intervals) !== JSON.stringify(input.intervals)) {
    changed.push("间隔阶梯");
  }
  if (current.policy.timezone !== input.timezone) changed.push("分日时区");

  // 版本号只跟着策略参数走。额度算一项「变更」要显示给用户，
  // 但它不该让规则版本翻一个号 —— 否则历史上每次调额度都会凭空多一份规则快照。
  const policyChanged = changed.length > 0;
  if (current.dailyCap !== input.dailyCap) changed.push("每日复习上限");

  return {
    policyVersion: policyChanged
      ? await policyVersionOf(paramsOf(input))
      : current.policy.policyVersion,
    changed,
    affectsExisting: false,
  };
}

export interface PolicyActivatedEvent {
  eventId: string;
  type: "PolicyActivated";
  fromPolicyVersion: string | null;
  toPolicyVersion: string;
  occurredAt: UnixSeconds;
  writerId: string;
}

export async function applyPolicy(
  current: CurrentSettings | null,
  input: PolicyParamsInput,
  ids: { eventId: string; now: UnixSeconds; writerId: string },
): Promise<{ policy: Policy; event: PolicyActivatedEvent; dailyCap: number }> {
  const params = paramsOf(input);
  const policy: Policy = {
    schemaVersion: 1,
    policyVersion: await policyVersionOf(params),
    createdAt: ids.now,
    ...params,
  };
  return {
    policy,
    // 额度跟着一起回来，由调用方存 —— 不塞进 policy 假装它是规则的一部分。
    dailyCap: input.dailyCap,
    event: {
      eventId: ids.eventId,
      type: "PolicyActivated",
      // 第一次是 null，不是空串 —— 「还没有过规则」和「从一个叫 '' 的规则切过来」是两回事。
      fromPolicyVersion: current?.policy.policyVersion ?? null,
      toPolicyVersion: policy.policyVersion,
      occurredAt: ids.now,
      writerId: ids.writerId,
    },
  };
}
