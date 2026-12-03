import { zh } from "./zh.js";
import { en } from "./en.js";

export type Lang = "zh" | "en";
export type LangPref = "system" | Lang;
export type MsgKey = keyof typeof zh;

let current: Lang = "zh";
export const setLang = (lang: Lang): void => { current = lang; };
export const getLang = (): Lang => current;

export function resolveLang(pref: LangPref, uiLanguage: string): Lang {
  if (pref !== "system") return pref;
  return uiLanguage.toLowerCase().startsWith("zh") ? "zh" : "en";
}

export function t(key: MsgKey, vars?: Record<string, string | number>): string {
  const s: string = (current === "en" ? en : zh)[key];
  return vars ? s.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? "")) : s;
}
