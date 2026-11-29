"""slug → questionFrontendId for every problem on LeetCode.

Why a full crawl instead of 414 per-problem lookups: the architecture spec's
§11 findings already require this table on the capture side ("需要一张 slug →
题号的本地映射，不能逐条去查详情"). One table, two consumers.

Why the frontend id and not questionId: they are not the same number. Measured
2026-11-28 — max-consecutive-ones-iii is questionId 1046 and frontend id 1004,
and the existing Problems/ directories are named by the former. questionId
counts every problem LeetCode ever created, including premium and withdrawn
ones; the frontend id is the number the user sees.
"""
from __future__ import annotations

import datetime as _dt
import json
import pathlib
from typing import Any, Protocol

import requests

GRAPHQL_URL = "https://leetcode.com/graphql"

DEFAULT_CACHE = (
    pathlib.Path(__file__).resolve().parent.parent / "data_elements" / "frontend_ids.json"
)

_QUERY = """
query problemsetQuestionList($categorySlug: String, $limit: Int, $skip: Int, $filters: QuestionListFilterInput) {
  problemsetQuestionList: questionList(
    categorySlug: $categorySlug
    limit: $limit
    skip: $skip
    filters: $filters
  ) {
    total: totalNum
    questions: data {
      frontendQuestionId: questionFrontendId
      titleSlug
    }
  }
}
"""


class _Session(Protocol):
    def post(self, url: str, json: dict[str, Any], timeout: float | None) -> Any: ...


def fetch_all(session: _Session | None = None, page_size: int = 100) -> dict[str, int]:
    """Crawl the public problemset list. No login required.

    The cursor advances by the number of items actually returned, never by
    `page_size`. Spike 1 measured the submissions endpoint silently capping
    `limit` at 20 while returning 200 with no error or warning; a cursor that
    trusts the request would have skipped 80% of the data in total silence.
    Nothing says this endpoint behaves differently, and the cost of being
    careful is one `len()`.
    """
    http = session or requests.Session()
    mapping: dict[str, int] = {}
    skip = 0
    while True:
        response = http.post(
            GRAPHQL_URL,
            json={
                "query": _QUERY,
                "variables": {
                    "categorySlug": "",
                    "limit": page_size,
                    "skip": skip,
                    "filters": {},
                },
            },
            timeout=30,
        )
        response.raise_for_status()
        block = response.json()["data"]["problemsetQuestionList"]
        questions = block["questions"] or []
        if not questions:
            return mapping
        for entry in questions:
            raw_id = entry["frontendQuestionId"]
            try:
                number = int(raw_id)
            except (TypeError, ValueError) as error:
                raise ValueError(
                    f"frontendQuestionId {raw_id!r} for {entry['titleSlug']!r} is not a "
                    "plain integer; the directory-name scheme assumes it is"
                ) from error
            mapping[entry["titleSlug"]] = number
        skip += len(questions)


def save(mapping: dict[str, int], path: pathlib.Path = DEFAULT_CACHE) -> None:
    """Write the cache, recording when it was fetched.

    Sorted keys and a trailing newline so a re-fetch produces a reviewable diff
    rather than a reshuffle.
    """
    payload = {
        "fetchedAt": _dt.datetime.now(_dt.UTC).isoformat(timespec="seconds"),
        "slugToFrontendId": dict(sorted(mapping.items())),
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=1, sort_keys=True) + "\n",
        encoding="utf-8",
    )


def load(path: pathlib.Path = DEFAULT_CACHE) -> dict[str, int]:
    raw = json.loads(path.read_text(encoding="utf-8"))
    return {slug: int(num) for slug, num in raw["slugToFrontendId"].items()}
