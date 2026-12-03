import { getKv, type KernoDb } from "../store/db.js";
import { resolveLang, type Lang, type LangPref } from "../i18n/index.js";

/** 界面语言：本机偏好（kv language，缺省跟随系统）→ 解析成 zh / en。只读一次 kv */
export async function currentLang(db: KernoDb): Promise<Lang> {
  const pref = (await getKv<LangPref>(db, "language")) ?? "system";
  return resolveLang(pref, globalThis.chrome?.i18n?.getUILanguage?.() ?? "zh");
}
