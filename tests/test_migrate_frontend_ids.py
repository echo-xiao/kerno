import json

import pytest

from lc_review.migrate import frontend_ids


class FakeResponse:
    def __init__(self, payload):
        self._payload = payload

    def raise_for_status(self):
        return None

    def json(self):
        return self._payload


class FakeSession:
    """Returns pages of the shape LeetCode's problemsetQuestionList gives back.

    Deliberately returns FEWER items than asked for on the last page, and
    advertises a `total` larger than one page, so the cursor logic has to be
    driven by what came back rather than by what was requested. Spike 1 found
    the submissions endpoint silently caps `limit` at 20 and returns 200 with no
    error; a cursor that trusts the requested limit skips the difference in
    silence. Same trap shape, so the same rule applies here.
    """

    def __init__(self, pages):
        self._pages = pages
        self.calls = []

    def post(self, url, json=None, timeout=None):
        self.calls.append(json["variables"])
        page = self._pages.pop(0)
        return FakeResponse(
            {
                "data": {
                    "problemsetQuestionList": {
                        "total": 5,
                        "questions": page,
                    }
                }
            }
        )


def q(front_id, slug):
    return {"frontendQuestionId": front_id, "titleSlug": slug}


def test_fetch_all_pages_until_empty():
    session = FakeSession(
        [
            [q("1", "two-sum"), q("2", "add-two-numbers")],
            [q("965", "univalued-binary-tree")],
            [],
        ]
    )
    mapping = frontend_ids.fetch_all(session=session, page_size=2)
    assert mapping == {
        "two-sum": 1,
        "add-two-numbers": 2,
        "univalued-binary-tree": 965,
    }


def test_fetch_all_advances_cursor_by_items_returned_not_by_page_size():
    # Page 2 returns 1 item for a page_size of 2. The next skip must be 3, not 4.
    session = FakeSession(
        [
            [q("1", "two-sum"), q("2", "add-two-numbers")],
            [q("965", "univalued-binary-tree")],
            [],
        ]
    )
    frontend_ids.fetch_all(session=session, page_size=2)
    skips = [v["skip"] for v in session.calls]
    assert skips == [0, 2, 3]


def test_fetch_all_rejects_a_non_numeric_frontend_id():
    session = FakeSession([[{"frontendQuestionId": "LCP 01", "titleSlug": "weird"}], []])
    with pytest.raises(ValueError, match="LCP 01"):
        frontend_ids.fetch_all(session=session, page_size=1)


def test_save_then_load_round_trips(tmp_path):
    path = tmp_path / "frontend_ids.json"
    frontend_ids.save({"two-sum": 1}, path)
    assert frontend_ids.load(path) == {"two-sum": 1}
    # The file records when it was fetched, so a stale cache is visible.
    raw = json.loads(path.read_text(encoding="utf-8"))
    assert "fetchedAt" in raw
    assert raw["slugToFrontendId"] == {"two-sum": 1}


def test_load_is_loud_when_the_cache_is_missing(tmp_path):
    with pytest.raises(FileNotFoundError):
        frontend_ids.load(tmp_path / "nope.json")
