import pathlib

import pytest

from lc_review.migrate import inventory, prompts

FIXTURES = pathlib.Path(__file__).parent / "fixtures" / "migrate"


@pytest.fixture
def problem():
    found = inventory.scan(FIXTURES / "problems")
    return next(p for p in found if p.slug == "max-consecutive-ones-iii")


def test_request_is_keyed_by_the_old_directory_name(problem):
    req = prompts.build_request(problem)
    # Batch results come back in ANY order, so the key has to be stable and
    # has to survive the renumbering — the old directory name does both.
    assert req["custom_id"] == "1046_max-consecutive-ones-iii"


def test_request_sends_the_problem_statement_as_the_user_turn(problem):
    req = prompts.build_request(problem)
    body = req["params"]["messages"][0]["content"]
    assert "翻转最多" in body
    assert req["params"]["model"] == "claude-opus-5"
    assert req["params"]["messages"][0]["role"] == "user"


def test_request_uses_low_effort_with_thinking_left_on(problem):
    # Restating a problem statement needs no reasoning, so effort is low. But
    # thinking stays on: on claude-opus-5 it is on by default, and turning it
    # off is the setting that leaks <thinking> tags into the visible response.
    params = prompts.build_request(problem)["params"]
    assert params["output_config"]["effort"] == "low"
    assert params["thinking"]["type"] == "adaptive"
    # max_tokens caps thinking AND text together, so it needs real headroom
    # even though the wanted output is three sentences.
    assert params["max_tokens"] >= 2000


def test_validate_accepts_a_plain_short_paragraph():
    text = "给一个 0/1 数组和整数 k，最多可以把 k 个 0 当成 1，问这样能得到的最长连续 1 有多长。"
    assert prompts.validate(text) == text


def test_validate_strips_surrounding_whitespace_and_quotes():
    text = "这是这道题的题意复述，说清楚了输入、输出，以及约束里真正影响解法的那一部分内容。"
    assert prompts.validate(f'  "{text}"  ') == text


@pytest.mark.parametrize(
    "bad, reason",
    [
        ("", "empty"),
        ("   \n  ", "empty"),
        ("<p>给定一个数组</p>", "html"),
        ("给定一个数组 <code>nums</code>，求最大值。", "html"),
        ("# 题意\n\n给定一个数组。", "markdown"),
        ("<thinking>let me restate</thinking> 给定一个数组。", "html"),
        ("太短", "too-short"),
        ("长" * 401, "too-long"),
    ],
)
def test_validate_rejects_output_that_should_not_become_a_file(bad, reason):
    # §2.6: a failed or suspicious draft means NO prompt.md, not a bad one.
    # The reading chain already renders an empty layer properly; a paragraph of
    # HTML debris is worse than the dashed empty box.
    with pytest.raises(prompts.BadDraft) as caught:
        prompts.validate(bad)
    assert caught.value.reason == reason


def test_validate_min_chars_boundary():
    # Pin the floor deliberately, derived from the constant so the test keeps
    # testing the boundary if MIN_CHARS is ever retuned.
    too_short = "字" * (prompts.MIN_CHARS - 1)
    exactly_long_enough = "字" * prompts.MIN_CHARS
    with pytest.raises(prompts.BadDraft) as caught:
        prompts.validate(too_short)
    assert caught.value.reason == "too-short"
    assert prompts.validate(exactly_long_enough) == exactly_long_enough


def test_collect_separates_drafts_from_failures():
    class FakeResult:
        def __init__(self, custom_id, text=None, error=None):
            self.custom_id = custom_id
            if error is None:
                self.result = type(
                    "R",
                    (),
                    {
                        "type": "succeeded",
                        "message": type(
                            "M",
                            (),
                            {"content": [type("B", (), {"type": "text", "text": text})()]},
                        )(),
                    },
                )()
            else:
                self.result = type(
                    "R", (), {"type": "errored", "error": type("E", (), {"type": error})()}
                )()

    good = "给一个 0/1 数组和整数 k，最多把 k 个 0 当成 1，求最长连续 1 的长度。"

    class FakeBatches:
        def results(self, batch_id):
            return iter(
                [
                    FakeResult("a_slug", text=good),
                    FakeResult("b_slug", text="<p>html debris</p>"),
                    FakeResult("c_slug", error="invalid_request"),
                ]
            )

    class FakeClient:
        messages = type("M", (), {"batches": FakeBatches()})()

    drafts, failures = prompts.collect(FakeClient(), "batch_123")
    assert drafts == {"a_slug": good}
    assert set(failures) == {"b_slug", "c_slug"}
    assert failures["b_slug"] == "html"
    assert "invalid_request" in failures["c_slug"]
