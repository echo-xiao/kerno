// 在 chrome://extensions → Kerno → Service Worker 控制台里粘贴运行。
// 只读，不写仓库。每一个凭证字段都打码。
const redact = (s) =>
  String(s)
    .replace(/"(access_token|refresh_token|device_code)"\s*:\s*"[^"]*"/g, '"$1":"<redacted>"')
    .replace(/\b(gho_|ghu_|ghr_|ghs_)[A-Za-z0-9_]+/g, "$1<redacted>");

async function lc(query, variables = {}) {
  const res = await fetch("https://leetcode.com/graphql", {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  return { status: res.status, body: await res.json() };
}

const status = await lc(`query { userStatus { isSignedIn username userId } }`);
console.log("登录态:", status.status, status.body?.data?.userStatus);

const page = await lc(
  `query submissionList($offset: Int!, $limit: Int!) {
     submissionList(offset: $offset, limit: $limit) {
       submissions { id titleSlug lang statusDisplay timestamp }
     }
   }`,
  { offset: 0, limit: 100 },
);
const items = page.body?.data?.submissionList?.submissions ?? [];
console.log(`请求 limit=100，实返 ${items.length} 条（应当是 20）`);
console.log("最新一条:", items[0]);

if (items[0]) {
  const detail = await lc(
    `query submissionDetails($id: Int!) {
       submissionDetails(submissionId: $id) {
         lang { name }
         question { questionId questionFrontendId titleSlug }
       }
     }`,
    { id: Number(items[0].id) },
  );
  const q = detail.body?.data?.submissionDetails?.question;
  console.log(
    "题号 internal vs frontend:",
    q?.questionId,
    q?.questionFrontendId,
    "（不相等时必须用后者）",
  );
}

console.log("打码自检:", redact('{"access_token":"gho_xxx","refresh_token":"ghr_yyy"}'));
