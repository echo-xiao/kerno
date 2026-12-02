import { beforeEach, describe, expect, it } from "vitest";
import { clearDraft, draftKey, getDraft, putDraft } from "../../src/background/draft.js";
import { getKv, openDb, type KernoDb } from "../../src/store/db.js";

let db: KernoDb;
let n = 0;
beforeEach(async () => {
  db = await openDb(`kerno-draft-${n++}`);
});

const draft = (over: Record<string, unknown> = {}) => ({
  problemId: 33,
  slug: "p33",
  text: "写到一半",
  baseText: "# 33\n\n原来的",
  baseSha: null,
  pendingImages: [],
  updatedAt: 1000,
  ...over,
});

describe("草稿是耐久的（§6.3：离开不静默丢失未保存内容）", () => {
  it("存了能读回来", async () => {
    await putDraft(db, draft());
    expect(await getDraft(db, 33)).toEqual(draft());
  });

  it("没有草稿时给 null —— 和「草稿是空字符串」不是一回事", async () => {
    expect(await getDraft(db, 33)).toBeNull();
  });

  it("按题号各存各的", async () => {
    await putDraft(db, draft());
    await putDraft(db, draft({ problemId: 1, slug: "two-sum", text: "另一道" }));
    expect((await getDraft(db, 33))!.text).toBe("写到一半");
    expect((await getDraft(db, 1))!.text).toBe("另一道");
  });

  it("清掉之后读不到", async () => {
    await putDraft(db, draft());
    await clearDraft(db, 33);
    expect(await getDraft(db, 33)).toBeNull();
  });

  it("baseText 为 null 是「当时仓库里还没有这个文件」，要存得住", async () => {
    await putDraft(db, draft({ baseText: null }));
    const got = await getDraft(db, 33);
    expect(got).not.toBeNull();
    expect(got!.baseText).toBeNull();
  });

  it("图进草稿 —— 它们要跟着正文一起推，正文丢了就会引用一张不存在的图", async () => {
    const images = [{ path: "problems/0033-p33/assets/abc.png", base64: "AAA" }];
    await putDraft(db, draft({ pendingImages: images }));
    expect((await getDraft(db, 33))!.pendingImages).toEqual(images);
  });

  it("存在 kv 里，键带题号 —— 换一道题不会互相覆盖", async () => {
    await putDraft(db, draft());
    expect(await getKv(db, draftKey(33))).not.toBeNull();
    expect(await getKv(db, draftKey(1))).toBeNull();
  });
});
