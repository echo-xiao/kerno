// src/platforms/note/index.ts
import type { PlatformAdapter } from "../types.js";

/** 纯笔记（spec 2026-12-03 §3）：不对应任何链接，也不能从来源找回卡片。没有 job */
export const note: PlatformAdapter = {
  platform: "note",
  displayName: "Note",
  kvPrefix: "note:",
  match: () => null,
  cardIdFor: () => null,
};
