// src/platforms/leetcode/switch.ts
import type { SourceHost } from "../host.js";
import { LC_KEY } from "./keys.js";

/**
 * LeetCode 开关（2026-12-02 用户定）：LeetCode 是笔记之上的「平台更新器」。
 * 关着时插件**一个 LeetCode 请求都不发** —— 不采集、不补公司标签、不回溯、搜索只用本机已存的题目清单。
 * 已有的 LeetCode 卡照常显示、照常复习。没写过 = 开着（老用户升级上来不变）。
 * 键 `lc:enabled`（LC_KEY.enabled，host.kv 加前缀）；最近一次采集跑完的时刻在 `lc:lastRunAt`。
 */
export async function lcEnabled(host: SourceHost): Promise<boolean> {
  return (await host.kv.get<boolean>(LC_KEY.enabled)) !== false;
}

export async function setLcEnabled(host: SourceHost, on: boolean): Promise<void> {
  await host.kv.put(LC_KEY.enabled, on);
}
