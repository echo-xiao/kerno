import { LC_KV } from "../platforms/leetcode/keys.js";
import { getKv, setKv, type KernoDb } from "../store/db.js";

/**
 * LeetCode 开关（2026-12-02 用户定）：LeetCode 是笔记之上的「平台更新器」。
 * 关着时插件**一个 LeetCode 请求都不发** —— 不采集、不补公司标签、不回溯、搜索只用本机已存的题目清单。
 * 已有的 LeetCode 卡照常显示、照常复习。没写过 = 开着（老用户升级上来不变）。
 */
export const LEETCODE_ON_KEY = LC_KV.enabled;
/** 最近一次采集跑完的时刻（设置页「账号」那行的「3 分钟前同步」） */
export const LC_LAST_RUN_KEY = LC_KV.lastRunAt;

export async function lcEnabled(d: KernoDb): Promise<boolean> {
  return (await getKv<boolean>(d, LEETCODE_ON_KEY)) !== false;
}

export async function setLcEnabled(d: KernoDb, on: boolean): Promise<void> {
  await setKv(d, LEETCODE_ON_KEY, on);
}
