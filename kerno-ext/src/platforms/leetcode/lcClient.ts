import type { RawSubmission } from "./cursor.js";

export const LC_ENDPOINT = "https://leetcode.com/graphql";
/** 服务端把 limit 静默卡在 20，要更多也只会给 20。 */
export const LC_PAGE_SIZE = 20;

export type LoginState =
  | { kind: "signedIn"; username: string }
  | { kind: "signedOut" }
  | { kind: "failure"; detail: string };

export interface SubmissionDetail {
  problemId: number;
  slug: string;
  code: string;
  lang: string;
}

export interface LcClient {
  userStatus(): Promise<LoginState>;
  submissionList(offset: number): Promise<RawSubmission[]>;
  submissionDetail(submissionId: string): Promise<SubmissionDetail>;
  /**
   * 这道题的公司标签 + 题型标签（topicTags，英文名）+ 难度 —— **一个请求**。
   * 空数组 = 问过了、这题没有标签；抛错 = 没问到
   * （调用方把 `companies` 留成 null，两者在 meta 里不是一回事）。
   */
  questionTags(slug: string): Promise<QuestionTags>;
}

export interface QuestionTags {
  companies: string[];
  /** LeetCode 的 topicTags，英文名（"Array"、"Hash Table"…）—— 2026-12-03 起就是 题型 */
  topics: string[];
  /** "Easy" | "Medium" | "Hard"；LeetCode 没给就是 null */
  difficulty: string | null;
  /** LeetCode 的英文题名（2026-12-03 用户定：题名一律用 leetcode.com 的英文名）；没给就是 null */
  title?: string | null;
}

const Q_USER_STATUS = `query { userStatus { isSignedIn username userId } }`;

const Q_LIST = `query submissionList($offset: Int!, $limit: Int!) {
  submissionList(offset: $offset, limit: $limit) {
    submissions { id titleSlug lang statusDisplay timestamp }
  }
}`;

// questionFrontendId 必须显式要：默认的 questionId 是内部编号，对新题和前端编号不等。
const Q_DETAIL = `query submissionDetails($id: Int!) {
  submissionDetails(submissionId: $id) {
    code
    lang { name }
    question { questionFrontendId titleSlug }
  }
}`;

// 探针实测（acceptance.md 2B-3 #27）：这个字段在 schema 里，非会员也回数据
// —— two-sum 69 家。只要 name：身份就是名字，slug 和 timesEncountered 这一片不用。
// topicTags / difficulty 搭同一个请求（2026-12-03 用户定：题型直接用 LeetCode 的标签），
// 不多花一个请求。
const Q_TAGS = `query q($s: String!) {
  question(titleSlug: $s) { title companyTags { name } topicTags { name } difficulty }
}`;

export function makeLcClient(fetchImpl: typeof fetch = fetch): LcClient {
  async function call<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const res = await fetchImpl(LC_ENDPOINT, {
      method: "POST",
      credentials: "include", // 浏览器天然登录态；不碰密码，不写 cookie
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query, variables }),
    });
    if (!res.ok) throw new Error(`LC HTTP ${res.status}`);
    const body = (await res.json()) as { data?: T; errors?: unknown[] };
    if (body.errors && body.errors.length > 0) {
      throw new Error(`LC GraphQL error: ${JSON.stringify(body.errors)}`);
    }
    if (!body.data) throw new Error("LC 返回里没有 data");
    return body.data;
  }

  return {
    async userStatus(): Promise<LoginState> {
      try {
        const data = await call<{ userStatus: { isSignedIn: boolean; username: string } }>(
          Q_USER_STATUS,
          {},
        );
        // 唯一可靠的判据。csrftoken cookie 未登录时也存在，不能拿它当信号。
        return data.userStatus.isSignedIn
          ? { kind: "signedIn", username: data.userStatus.username }
          : { kind: "signedOut" };
      } catch (err) {
        return { kind: "failure", detail: err instanceof Error ? err.message : String(err) };
      }
    },

    async submissionList(offset: number): Promise<RawSubmission[]> {
      const data = await call<{ submissionList: { submissions: RawSubmission[] } }>(Q_LIST, {
        offset,
        limit: LC_PAGE_SIZE,
      });
      return data.submissionList.submissions.map((s) => ({
        id: String(s.id),
        titleSlug: s.titleSlug,
        lang: s.lang,
        statusDisplay: s.statusDisplay,
        timestamp: String(s.timestamp),
      }));
    },

    async submissionDetail(submissionId: string): Promise<SubmissionDetail> {
      const data = await call<{
        submissionDetails: {
          code: string;
          lang: { name: string };
          question: { questionFrontendId: string; titleSlug: string };
        };
      }>(Q_DETAIL, { id: Number(submissionId) });
      const d = data.submissionDetails;
      // 详情里的 timestamp 和列表差 1 秒，一律不取。
      return {
        problemId: Number(d.question.questionFrontendId),
        slug: d.question.titleSlug,
        code: d.code,
        lang: d.lang.name,
      };
    },

    async questionTags(slug: string): Promise<QuestionTags> {
      const data = await call<{
        question: {
          companyTags: { name: string }[] | null;
          topicTags: { name: string }[] | null;
          difficulty: string | null;
          title?: string | null;
        } | null;
      }>(Q_TAGS, { s: slug });
      // question 为 null 是「这个 slug 查不到」，不是「这题没有公司标签」。
      // 返回空数组会把前者写成后者，而后者会被当成已经问过、不再重试。
      if (!data.question) throw new Error(`LC 查不到这道题：${slug}`);
      const q = data.question;
      const d = q.difficulty;
      return {
        companies: (q.companyTags ?? []).map((c) => c.name),
        topics: (q.topicTags ?? []).map((t) => t.name),
        difficulty: d === "Easy" || d === "Medium" || d === "Hard" ? d : null,
        title: typeof q.title === "string" && q.title.trim() ? q.title.trim() : null,
      };
    },
  };
}
