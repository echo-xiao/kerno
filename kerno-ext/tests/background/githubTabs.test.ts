import { describe, expect, it } from "vitest";
import { tabsToReload } from "../../src/background/githubTabs.js";

const repo = { owner: "echo-xiao", repo: "kerno-data", branch: "main" };
const P = "problems/0022-generate-parentheses/review.md";
const tab = (id: number, url: string) => ({ id, url });

describe("推完之后刷新哪几个 GitHub 标签页", () => {
  it("正在看这个文件的 blob 页 → 刷新", () => {
    expect(
      tabsToReload([tab(1, `https://github.com/echo-xiao/kerno-data/blob/main/${P}`)], repo, [P]),
    ).toEqual([1]);
  });

  it("带锚点 / ?plain=1 的也算", () => {
    expect(
      tabsToReload(
        [
          tab(1, `https://github.com/echo-xiao/kerno-data/blob/main/${P}#L3`),
          tab(2, `https://github.com/echo-xiao/kerno-data/blob/main/${P}?plain=1`),
        ],
        repo,
        [P],
      ),
    ).toEqual([1, 2]);
  });

  it("**编辑页绝不刷新** —— 刷新会冲掉人在 GitHub 上没提交的改动", () => {
    expect(
      tabsToReload([tab(1, `https://github.com/echo-xiao/kerno-data/edit/main/${P}`)], repo, [P]),
    ).toEqual([]);
  });

  it("别的文件、别的仓库、别的分支、钉在某个 commit 上的 → 不动", () => {
    expect(
      tabsToReload(
        [
          tab(1, "https://github.com/echo-xiao/kerno-data/blob/main/problems/0001-two-sum/review.md"),
          tab(2, `https://github.com/someone/kerno-data/blob/main/${P}`),
          tab(3, `https://github.com/echo-xiao/kerno-data/blob/dev/${P}`),
          tab(4, `https://github.com/echo-xiao/kerno-data/blob/17cb07f/${P}`),
          tab(5, "https://leetcode.com/problems/generate-parentheses/"),
        ],
        repo,
        [P],
      ),
    ).toEqual([]);
  });

  it("URL 里路径被百分号编码了也认得出", () => {
    const enc = "problems/0022-generate-parentheses/review%2Emd";
    expect(
      tabsToReload([tab(1, `https://github.com/echo-xiao/kerno-data/blob/main/${enc}`)], repo, [P]),
    ).toEqual([1]);
  });

  it("没有 id / 没有 url 的标签页跳过，不抛", () => {
    expect(tabsToReload([{ id: undefined, url: undefined }], repo, [P])).toEqual([]);
  });
});
