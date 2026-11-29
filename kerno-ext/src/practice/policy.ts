import type { CivilDate, Policy, PolicyParams, UnixSeconds } from "../domain/types.js";
import { addDaysLocal } from "../domain/dates.js";

export function defaultPolicyParams(timezone: string): PolicyParams {
  return {
    method: "interval",
    intervals: [1, 3, 7, 14, 30, 60],
    lastStageRepeats: true,
    overdueResetsStage: false,
    sameDayDedupe: "oneAdvancePerLocalDay",
    timezone,
  };
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`);
  return `{${entries.join(",")}}`;
}

export async function policyVersionOf(params: PolicyParams): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(params));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `pol-${hex.slice(0, 12)}`;
}

export async function buildPolicy(timezone: string, createdAt: UnixSeconds): Promise<Policy> {
  const params = defaultPolicyParams(timezone);
  return { schemaVersion: 1, policyVersion: await policyVersionOf(params), createdAt, ...params };
}

export function nextStage(stage: number, intervals: number[]): number {
  return Math.min(stage + 1, intervals.length - 1);
}

export function dueAfter(day: CivilDate, stage: number, intervals: number[]): CivilDate {
  const idx = Math.min(Math.max(stage, 0), intervals.length - 1);
  return addDaysLocal(day, intervals[idx] as number);
}
