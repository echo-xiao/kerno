declare const __GITHUB_CLIENT_ID__: string;

export const CONFIG = {
  githubClientId: typeof __GITHUB_CLIENT_ID__ === "string" ? __GITHUB_CLIENT_ID__ : "",
  repo: { owner: "echo-xiao", repo: "kerno-data", branch: "main" },
  lookbackDays: 30,
  maxPages: 120,
  intervals: [1, 3, 7, 14, 30, 60],
  alarmPeriodMinutes: 5,
} as const;
