import json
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
        # Finding 2: HTML the old pattern missed entirely — comments and
        # entities, both of which show up in LeetCode's raw source HTML and
        # so can leak through a restatement verbatim.
        ("给定数组，<br/> 最多翻转 k 个 0。", "html"),
        ("<p>给定一个数组和整数 k。</p>", "html"),
        ("给定数组和整数 k</div>", "html"),
        ("给定 <code>nums</code> 和 k。", "html"),
        ("给定数组，<!-- 注意 --> 返回下标。", "html"),
        ("求满足 a &lt; b 的下标对数量。", "html"),
        ("按位与 a &amp; b 的最大值。", "html"),
        # Finding 3: a heading anywhere in the text, not just at position 0 —
        # the old pattern had no re.MULTILINE and so only caught a heading
        # that opened the string.
        ("给定一个数组和整数 k，求最长连续 1 的长度。\n## 补充\n注意 k 可能为 0。", "markdown"),
        # Finding 3: Setext-style heading (text line + `===`/`---` underline).
        ("这是一个标题\n===\n正文内容说明了约束条件和解法要求。", "markdown"),
        ("这是一个标题\n---\n正文内容说明了约束条件和解法要求。", "markdown"),
    ],
)
def test_validate_rejects_output_that_should_not_become_a_file(bad, reason):
    # §2.6: a failed or suspicious draft means NO prompt.md, not a bad one.
    # The reading chain already renders an empty layer properly; a paragraph of
    # HTML debris is worse than the dashed empty box.
    with pytest.raises(prompts.BadDraft) as caught:
        prompts.validate(bad)
    assert caught.value.reason == reason


@pytest.mark.parametrize(
    "good",
    [
        # Finding 1: a `<` immediately before a Latin variable name, with a
        # space in between, is ordinary comparison prose — not a tag — and
        # must survive validate() unchanged.
        "求所有满足 i < j 且 nums[i] > nums[j] 的逆序对数量。",
        "统计有多少对下标满足 a < b 且两数之和为目标值。",
        "找到第一个 nums[i] < target 的下标。",
        "数组长度满足 1 <= n <= 1000，元素为正整数。",
        "当 k < 长度 时窗口才可能收缩，否则整段都合法。",
        "给一个 0/1 数组和整数 k，最多把 k 个 0 当成 1，求最长连续 1。",
    ],
)
def test_validate_accepts_latin_comparisons_that_are_not_html(good):
    assert prompts.validate(good) == good


def test_validate_accepts_a_dash_line_that_is_ordinary_punctuation_not_a_heading():
    # Finding 3's fix must not false-positive on a divider line that is not
    # preceded by a non-empty text line — it is not a Setext underline then,
    # just punctuation.
    leading_dashes = "---\n给定一个数组和整数 k，求最长连续 1 的长度，输出满足条件的最大区间。"
    assert prompts.validate(leading_dashes) == leading_dashes
    blank_before_dashes = (
        "给定一个数组和整数 k，求最长连续 1 的长度。\n\n---\n这是补充的说明文字内容。"
    )
    assert prompts.validate(blank_before_dashes) == blank_before_dashes


def test_validate_min_chars_boundary():
    # Pin the floor deliberately, derived from the constant so the test keeps
    # testing the boundary if MIN_CHARS is ever retuned.
    too_short = "字" * (prompts.MIN_CHARS - 1)
    exactly_long_enough = "字" * prompts.MIN_CHARS
    with pytest.raises(prompts.BadDraft) as caught:
        prompts.validate(too_short)
    assert caught.value.reason == "too-short"
    assert prompts.validate(exactly_long_enough) == exactly_long_enough


GOOD_DRAFT = "给一个 0/1 数组和整数 k，最多把 k 个 0 当成 1，求最长连续 1 的长度。"


def _fake_succeeded(custom_id, text):
    """A `MessageBatchResult` whose `.result` is a succeeded message."""
    message = type(
        "M", (), {"content": [type("B", (), {"type": "text", "text": text})()]}
    )()
    result = type("R", (), {"type": "succeeded", "message": message})()
    return type("Res", (), {"custom_id": custom_id, "result": result})()


def _fake_errored(custom_id, category):
    """A `MessageBatchResult` matching the SDK's REAL two-level error nesting:

    `MessageBatchErroredResult.error` is an `ErrorResponse` (whose own `.type`
    is always the literal string "error"), and `ErrorResponse.error` is the
    `ErrorObject` union whose `.type` carries the actual category
    (invalid_request_error, rate_limit_error, billing_error, ...).
    """
    error_object = type("ErrorObject", (), {"type": category})()
    error_response = type("ErrorResponse", (), {"type": "error", "error": error_object})()
    result = type("R", (), {"type": "errored", "error": error_response})()
    return type("Res", (), {"custom_id": custom_id, "result": result})()


def _fake_client(results):
    batches = type("B", (), {"results": lambda self, batch_id: iter(results)})()
    return type("C", (), {"messages": type("M", (), {"batches": batches})()})()


def test_collect_separates_drafts_from_failures():
    client = _fake_client(
        [
            _fake_succeeded("a_slug", GOOD_DRAFT),
            _fake_succeeded("b_slug", "<p>html debris</p>"),
            _fake_errored("c_slug", "invalid_request_error"),
        ]
    )

    drafts, failures = prompts.collect(client, "batch_123")
    assert drafts == {"a_slug": GOOD_DRAFT}
    assert set(failures) == {"b_slug", "c_slug"}
    assert failures["b_slug"] == "html"
    # Finding 4: the real category must come through, not the outer
    # `ErrorResponse.type` constant ("error") that the old two-level-blind
    # code collapsed every error into.
    assert failures["c_slug"] == "errored:invalid_request_error"


@pytest.mark.parametrize(
    "category",
    ["rate_limit_error", "billing_error", "invalid_request_error", "overloaded_error"],
)
def test_collect_distinguishes_error_categories(category):
    # On a 414-request batch, telling rate_limit_error (retry) from
    # billing_error (stop, out of credit) apart is the point of Finding 4.
    client = _fake_client([_fake_errored("x_slug", category)])
    _, failures = prompts.collect(client, "batch_123")
    assert failures["x_slug"] == f"errored:{category}"


def test_collect_degrades_honestly_when_error_shape_is_unexpected():
    # The nested `.error.error` is missing entirely — some shape neither the
    # expected success nor the expected two-level error. The fix must degrade
    # to something honest (the outer `kind`) rather than raising and losing
    # every other result in the batch.
    bad_error_response = type("ErrorResponse", (), {"type": "error"})()  # no .error
    result = type("R", (), {"type": "errored", "error": bad_error_response})()
    res = type("Res", (), {"custom_id": "z_slug", "result": result})()

    client = _fake_client([res])
    _, failures = prompts.collect(client, "batch_123")
    assert failures["z_slug"] == "errored:errored"


def test_collect_records_no_result_for_an_expected_id_that_never_comes_back():
    # Finding 6: "b_slug" was submitted (so it belongs in expected_ids) but
    # never appears in the results iterator at all. Without reconciliation
    # this id simply vanishes from both dicts, which downstream reads
    # identically to a draft that was correctly rejected.
    client = _fake_client([_fake_succeeded("a_slug", GOOD_DRAFT)])

    drafts, failures = prompts.collect(
        client, "batch_123", expected_ids={"a_slug", "b_slug"}
    )
    assert drafts == {"a_slug": GOOD_DRAFT}
    assert failures == {"b_slug": "no-result"}


def test_collect_flags_a_result_whose_id_was_never_submitted():
    # Finding 6: a result shows up under an id that was never in
    # expected_ids — the key space has drifted, and that must be recorded
    # rather than silently accepted into drafts.
    client = _fake_client([_fake_succeeded("drifted_slug", GOOD_DRAFT)])

    drafts, failures = prompts.collect(client, "batch_123", expected_ids={"a_slug"})
    assert drafts == {}
    assert failures == {"drifted_slug": "unexpected-id", "a_slug": "no-result"}


def test_collect_without_expected_ids_preserves_the_current_call_shape():
    # expected_ids defaults to None, so existing callers see no behaviour
    # change: no reconciliation is attempted.
    client = _fake_client([_fake_succeeded("a_slug", GOOD_DRAFT)])
    drafts, failures = prompts.collect(client, "batch_123")
    assert drafts == {"a_slug": GOOD_DRAFT}
    assert failures == {}


def test_write_drafts_writes_prompt_and_flips_prompt_origin_via_dump_json(tmp_path):
    from lc_review.migrate.emit import dump_json

    out_root = tmp_path / "out"
    target = out_root / "problems" / "a_dir"
    target.mkdir(parents=True)
    target.joinpath("meta.json").write_text(
        json.dumps({"problemId": 1, "promptOrigin": "none"}), encoding="utf-8"
    )

    written, skipped = prompts.write_drafts(
        {"old_a": GOOD_DRAFT}, out_root, {"old_a": "a_dir"}, prompts.ORIGIN_MIGRATED_DRAFT
    )

    assert written == 1
    assert skipped == {}
    assert target.joinpath("prompt.md").read_text(encoding="utf-8") == GOOD_DRAFT + "\n"
    meta_raw = target.joinpath("meta.json").read_text(encoding="utf-8")
    assert meta_raw == dump_json({"problemId": 1, "promptOrigin": "migrated-draft"})


def test_write_drafts_writes_the_leetcode_statement_origin_when_asked(tmp_path):
    # The local (default) path writes a different promptOrigin than the Batch
    # path — write_drafts() must write exactly what its caller passes, not a
    # value it assumes.
    from lc_review.migrate.emit import dump_json

    out_root = tmp_path / "out"
    target = out_root / "problems" / "a_dir"
    target.mkdir(parents=True)
    target.joinpath("meta.json").write_text(
        json.dumps({"problemId": 1, "promptOrigin": None}), encoding="utf-8"
    )

    written, skipped = prompts.write_drafts(
        {"old_a": GOOD_DRAFT},
        out_root,
        {"old_a": "a_dir"},
        prompts.ORIGIN_LEETCODE_STATEMENT,
    )

    assert written == 1
    assert skipped == {}
    meta_raw = target.joinpath("meta.json").read_text(encoding="utf-8")
    assert meta_raw == dump_json({"problemId": 1, "promptOrigin": "leetcode-statement"})


def test_write_drafts_skips_a_problem_whose_meta_json_is_missing_without_aborting_the_rest(
    tmp_path,
):
    # Finding 5: "a_dir" sorts before "b_dir", and has NO meta.json at all.
    # The old code wrote prompt.md for "a_dir" BEFORE reading meta.json, so
    # the missing-file exception both (a) left a stray, never-flipped
    # prompt.md behind for "a_dir" and (b) propagated out of write_drafts,
    # meaning "b_dir" — later in sorted order — never got anything, silently.
    out_root = tmp_path / "out"
    (out_root / "problems" / "a_dir").mkdir(parents=True)
    b_target = out_root / "problems" / "b_dir"
    b_target.mkdir(parents=True)
    b_target.joinpath("meta.json").write_text(
        json.dumps({"problemId": 2, "promptOrigin": "none"}), encoding="utf-8"
    )

    drafts = {"old_a": GOOD_DRAFT, "old_b": GOOD_DRAFT}
    dir_for = {"old_a": "a_dir", "old_b": "b_dir"}

    written, skipped = prompts.write_drafts(
        drafts, out_root, dir_for, prompts.ORIGIN_MIGRATED_DRAFT
    )

    assert written == 1
    assert set(skipped) == {"old_a"}
    assert not (out_root / "problems" / "a_dir" / "prompt.md").exists()
    assert b_target.joinpath("prompt.md").exists()
    b_meta = json.loads(b_target.joinpath("meta.json").read_text(encoding="utf-8"))
    assert b_meta["promptOrigin"] == "migrated-draft"


def test_write_drafts_skips_an_unresolved_old_dir_without_aborting_the_rest(tmp_path):
    # I2: "old_a" has a draft but no entry in dir_for at all (its slug never
    # resolved to a frontend id). Before the fix this raised a bare KeyError
    # on dir_for[old_dir], aborting the whole sorted loop and losing "old_b"
    # — which sorts after it — silently.
    out_root = tmp_path / "out"
    b_target = out_root / "problems" / "b_dir"
    b_target.mkdir(parents=True)
    b_target.joinpath("meta.json").write_text(
        json.dumps({"problemId": 2, "promptOrigin": "none"}), encoding="utf-8"
    )

    drafts = {"old_a": GOOD_DRAFT, "old_b": GOOD_DRAFT}
    dir_for = {"old_b": "b_dir"}  # "old_a" deliberately absent -- unresolved

    written, skipped = prompts.write_drafts(
        drafts, out_root, dir_for, prompts.ORIGIN_LEETCODE_STATEMENT
    )

    assert written == 1
    assert skipped == {"old_a": "unresolved"}
    assert not (out_root / "problems" / "old_a").exists()
    assert b_target.joinpath("prompt.md").exists()
    b_meta = json.loads(b_target.joinpath("meta.json").read_text(encoding="utf-8"))
    assert b_meta["promptOrigin"] == "leetcode-statement"


def test_write_drafts_skips_a_problem_whose_meta_json_is_unparseable(tmp_path):
    out_root = tmp_path / "out"
    target = out_root / "problems" / "a_dir"
    target.mkdir(parents=True)
    target.joinpath("meta.json").write_text("{not valid json", encoding="utf-8")

    written, skipped = prompts.write_drafts(
        {"old_a": GOOD_DRAFT}, out_root, {"old_a": "a_dir"}, prompts.ORIGIN_MIGRATED_DRAFT
    )

    assert written == 0
    assert "old_a" in skipped
    assert not target.joinpath("prompt.md").exists()


def _local_problem(tmp_path, name, problem_md_body):
    folder = tmp_path / name
    folder.mkdir()
    (folder / "problem.md").write_text(problem_md_body, encoding="utf-8")
    return inventory.SourceProblem(
        old_dir=name,
        slug=name,
        legacy_question_id=1,
        path=folder,
        has_problem_md=True,
        has_review_md=False,
        solution_files=(),
    )


def test_build_local_draft_extracts_via_statement_of_and_strips_html(tmp_path):
    # 2026-11-28 decision: the default path takes the statement straight from
    # problem.md via problem_source.statement_of(), no API call.
    problem = _local_problem(
        tmp_path,
        "a_dir",
        "# 1004. 最大连续1的个数 III · 题目\n\n## 题目描述\n\n"
        "<p>给定一个二进制数组 <code>nums</code> 和一个整数 <code>k</code>。</p>\n"
        "<p>如果可以翻转最多 <code>k</code> 个 <code>0</code>，"
        "则返回数组中连续 <code>1</code> 的最大个数。</p>\n",
    )
    draft = prompts.build_local_draft(problem)
    assert "给定一个二进制数组" in draft
    assert "<" not in draft


def test_build_local_draft_raises_bad_draft_on_an_absurdly_long_statement(tmp_path):
    # The local path still has an upper bound — it just is not the Batch
    # path's. Derived from the constant so retuning it keeps this a boundary
    # test rather than a stale literal.
    too_long = "字" * (prompts.MAX_CHARS_LOCAL + 1)
    problem = _local_problem(tmp_path, "a_dir", f"## 题目描述\n\n<p>{too_long}</p>\n")
    with pytest.raises(prompts.BadDraft) as caught:
        prompts.build_local_draft(problem)
    assert caught.value.reason == "too-long"


def test_the_two_paths_do_not_share_one_ceiling(tmp_path):
    """A statement longer than the Batch ceiling is fine on the local path.

    This is the test that has to fail if someone ever "unifies" MAX_CHARS and
    MAX_CHARS_LOCAL back into one number. Measured across the real library,
    184 of the 414 statements sit between the two bounds — so collapsing them
    would silently strip the statement layer from 44% of the library, with
    nothing else going red to say so.
    """
    assert prompts.MAX_CHARS_LOCAL > prompts.MAX_CHARS

    between = "字" * (prompts.MAX_CHARS + 1)
    problem = _local_problem(tmp_path, "a_dir", f"## 题目描述\n\n<p>{between}</p>\n")
    assert prompts.build_local_draft(problem) == between

    # The same text on the Batch path's default ceiling is still a failure,
    # because there a long answer means generation ran away.
    with pytest.raises(prompts.BadDraft) as caught:
        prompts.validate(between)
    assert caught.value.reason == "too-long"


def test_build_local_draft_raises_bad_draft_when_there_is_no_statement_marker(tmp_path):
    # statement_of() returns "" when "## 题目描述" is absent — validate() must
    # still reject that as "empty" rather than writing a blank prompt.md.
    problem = _local_problem(tmp_path, "a_dir", "no marker here at all\n")
    with pytest.raises(prompts.BadDraft) as caught:
        prompts.build_local_draft(problem)
    assert caught.value.reason == "empty"


def test_collect_local_separates_drafts_from_failures(tmp_path):
    ok = _local_problem(
        tmp_path,
        "ok_dir",
        "## 题目描述\n\n<p>给定一个数组和一个整数，求满足条件的最长连续子数组长度。</p>\n",
    )
    bad = _local_problem(tmp_path, "bad_dir", "## 题目描述\n\n<p>太短</p>\n")

    drafts, failures = prompts.collect_local([ok, bad])

    assert set(drafts) == {"ok_dir"}
    assert failures == {"bad_dir": "too-short"}


def test_the_promptorigin_value_set_is_declared_the_same_in_every_place():
    """The four places that declare `promptOrigin`'s values must agree.

    This check exists because the same defect recurred five times on this
    branch: a claim in prose outliving the code it described. Four of those
    were caught by a reviewer reading carefully and one by a deliberate sweep
    — none by a check, which is why adding one is worth more than fixing the
    fifth instance was.

    The value set is stated in four independent places: this module's
    `write_drafts` docstring, `meta.py`'s module docstring, the architecture
    spec's §8 field table, and the data-flow spec's `getContent` union. Each
    is read by someone different — an implementer, a consumer writing against
    the contract, a reviewer — so one of them being stale is not cosmetic: it
    is the contract saying two things at once.
    """
    import inspect
    import pathlib

    from lc_review.migrate import meta

    root = pathlib.Path(__file__).resolve().parent.parent
    declared = {prompts.ORIGIN_LEETCODE_STATEMENT, prompts.ORIGIN_MIGRATED_DRAFT, "user"}

    sources = {
        "prompts.write_drafts docstring": prompts.write_drafts.__doc__ or "",
        "meta module docstring": meta.__doc__ or "",
        "architecture spec §8": (
            root / "docs/2026-11-16-leet-jounry-architecture-spec.md"
        ).read_text(encoding="utf-8"),
        "data-flow spec getContent": (
            root / "docs/2026-11-17-kerno-data-flow-and-contracts.md"
        ).read_text(encoding="utf-8"),
        # I4: the stale claim this test was written to catch ("The three
        # `promptOrigin` values this module can write", prompts.py:120) is a
        # `#` comment, not a docstring -- `prompts.write_drafts.__doc__`
        # above cannot see it at all. Scanning the module's full source text
        # closes that gap so the next stale count in a comment anywhere in
        # this file is caught the same way.
        "prompts.py source": inspect.getsource(prompts),
    }

    for where, text in sources.items():
        missing = sorted(v for v in declared if v not in text)
        assert not missing, f"{where} does not mention {missing}"

    # And none of them may claim a count that contradicts the set. "three"
    # was the exact wording that went stale in three of the four places, and
    # "The three `promptOrigin`" (no "values" suffix) was the fifth, caught
    # only by a deliberate sweep rather than this test -- both forms are
    # guarded now.
    for where, text in sources.items():
        for wrong in ("exactly three values", "三个取值", "The three `promptOrigin`"):
            assert wrong not in text, f"{where} still says {wrong!r}"
