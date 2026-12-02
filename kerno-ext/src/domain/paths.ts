const EXT_BY_LANG: Record<string, string> = {
  python3: ".py",
  python: ".py",
  cpp: ".cpp",
  java: ".java",
  golang: ".go",
  javascript: ".js",
  typescript: ".ts",
  rust: ".rs",
  c: ".c",
  csharp: ".cs",
  kotlin: ".kt",
  swift: ".swift",
  ruby: ".rb",
};

export function extForLang(lang: string): string {
  return EXT_BY_LANG[lang] ?? ".txt";
}

export function problemDir(problemId: number, slug: string): string {
  return `problems/${String(problemId).padStart(4, "0")}-${slug}`;
}

export function metaPath(problemId: number, slug: string): string {
  return `${problemDir(problemId, slug)}/meta.json`;
}

/** 题解正文。UI 上叫「题解」，文件名仍是 review.md —— §2：不增造 solution.md。 */
export function recapPath(problemId: number, slug: string): string {
  return `${problemDir(problemId, slug)}/review.md`;
}

/** 解法文件名，相对题目目录 —— meta.json 的 `solutions[].file` 存的就是这个。 */
export function solutionName(submissionId: string, lang: string): string {
  return `solution_${submissionId}${extForLang(lang)}`;
}

export function submissionsPath(month: string): string {
  return `activity/submissions/${month}.jsonl`;
}

export function reviewsPath(month: string): string {
  return `reviews/${month}.jsonl`;
}

export function coveragePath(): string {
  return "activity/coverage.json";
}

export function policyPath(policyVersion: string): string {
  return `policies/${policyVersion}.json`;
}

export function dailyPlanPath(date: string): string {
  return `plans/daily/${date}.json`;
}

/** 不可变版本快照。新 revision 是新文件，旧的一字不动（§7）。 */
export function planVersionPath(planId: string, revision: number): string {
  return `plans/versions/${planId}/${revision}.json`;
}

export function journeyPath(): string {
  return "journey.json";
}

/** 轮次快照（架构规格 §8）。开轮后 order / scope 不改，所以没有版本文件 —— 重建 = 新 roundId */
export function roundPath(roundId: string): string {
  return `plans/rounds/${roundId}.json`;
}
