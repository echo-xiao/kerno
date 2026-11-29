import json
import pathlib

import pytest

from lc_review.migrate import inventory, meta

FIXTURES = pathlib.Path(__file__).parent / "fixtures" / "migrate"


@pytest.fixture
def sources():
    content = json.loads((FIXTURES / "content.json").read_text(encoding="utf-8"))
    return meta.Sources(
        content_by_old_dir={p["id"]: p for p in content["problems"]},
        first_ac={"1046_max-consecutive-ones-iii": 1764620622},
        last_ac={"1046_max-consecutive-ones-iii": 1779807167},
        slug_to_frontend_id={
            "max-consecutive-ones-iii": 1004,
            "maximum-depth-of-binary-tree": 104,
        },
    )


@pytest.fixture
def problem():
    found = inventory.scan(FIXTURES / "problems")
    return next(p for p in found if p.slug == "max-consecutive-ones-iii")


def test_problem_id_comes_from_the_mapping_not_the_directory(problem, sources):
    built = meta.build(problem, sources)
    assert built["problemId"] == 1004
    assert problem.legacy_question_id == 1046  # the directory still says otherwise


def test_title_has_no_number_prefix(problem, sources):
    # content.json bakes the WRONG number into the title string, so the prefix
    # has to come off and the id has to be re-prefixed at render time.
    assert sources.content_by_old_dir[problem.old_dir]["title"].startswith("1046. ")
    assert meta.build(problem, sources)["title"] == "最大连续1的个数 III"


def test_unknown_companies_is_null_not_an_empty_list(problem, sources):
    # §8: 没有公司数据时是未知，不表示「没有公司考这题」. null and [] are two
    # different facts and the schema has to keep them apart.
    built = meta.build(problem, sources)
    assert built["companies"] is None
    assert built["companies"] != []


def test_technique_is_wrapped_into_a_one_element_list(problem, sources):
    # content.json stores a single hand-curated category per problem, not
    # LeetCode's topicTags. §8 wants techniques[].
    assert meta.build(problem, sources)["techniques"] == ["滑动窗口"]


def test_ac_times_come_from_the_index_files_not_from_content_json(problem, sources):
    # content.json is a derived bundle and a §2 exit item; the two index files
    # are what it was built from.
    sources.first_ac["1046_max-consecutive-ones-iii"] = 111
    sources.last_ac["1046_max-consecutive-ones-iii"] = 222
    built = meta.build(problem, sources)
    assert built["firstAcceptedAt"] == 111
    assert built["lastAcceptedAt"] == 222


def test_schedule_is_a_waiting_pool_entry_with_no_due_date(problem, sources):
    # §7.4: no fabricated last-completed date, and the whole library must not
    # land in the queue marked overdue.
    schedule = meta.build(problem, sources)["schedule"]
    assert schedule["state"] == "waitingForFirstReview"
    assert schedule["dueAt"] is None
    assert schedule["stage"] is None
    assert schedule["lastCompletedAt"] is None
    assert schedule["method"] is None


def test_solutions_record_lang_and_a_null_submission_id(problem, sources):
    # D2 rule 3: lang lives in meta.json, not guessed from the extension. The
    # same principle extends to the id, which does not exist locally at all.
    assert meta.build(problem, sources)["solutions"] == [
        {"file": "solution_1.py", "lang": "python3", "submissionId": None, "origin": "migrated"},
        {"file": "solution_2.py", "lang": "python3", "submissionId": None, "origin": "migrated"},
    ]


def test_an_unmapped_slug_raises_rather_than_falling_back(problem, sources):
    del sources.slug_to_frontend_id["max-consecutive-ones-iii"]
    with pytest.raises(meta.UnresolvedProblem) as caught:
        meta.build(problem, sources)
    assert caught.value.slug == "max-consecutive-ones-iii"
    assert caught.value.old_dir == "1046_max-consecutive-ones-iii"


def test_a_problem_missing_from_content_json_falls_back_without_guessing(sources):
    # content.json is a derived bundle that can be stale or partial. A problem
    # absent from it must still resolve a number (that lookup never touches
    # content.json), but every content.json-derived field has to show its
    # fallback honestly rather than inventing a value.
    problem = inventory.SourceProblem(
        old_dir="9999_maximum-depth-of-binary-tree",  # deliberately not a key in content.json
        slug="maximum-depth-of-binary-tree",
        legacy_question_id=9999,
        path=FIXTURES / "problems" / "9999_maximum-depth-of-binary-tree",
        has_problem_md=True,
        has_review_md=False,
        solution_files=("solution_1.py",),
    )
    built = meta.build(problem, sources)
    assert built["problemId"] == 104
    assert built["title"] == "maximum-depth-of-binary-tree"
    assert built["difficulty"] is None
    assert built["techniques"] == []


def test_a_solution_file_with_an_unmapped_extension_keeps_lang_null_not_dropped(sources):
    # The rule is "record unknown as unknown", not "guess from the suffix" and
    # not "drop the file". All three would be plausible-looking bugs, so pin
    # the one actually chosen.
    problem = inventory.SourceProblem(
        old_dir="1046_max-consecutive-ones-iii",
        slug="max-consecutive-ones-iii",
        legacy_question_id=1046,
        path=FIXTURES / "problems" / "1046_max-consecutive-ones-iii",
        has_problem_md=True,
        has_review_md=False,
        solution_files=("solution_1.py", "solution_2.rs"),
    )
    assert meta.build(problem, sources)["solutions"] == [
        {"file": "solution_1.py", "lang": "python3", "submissionId": None, "origin": "migrated"},
        {"file": "solution_2.rs", "lang": None, "submissionId": None, "origin": "migrated"},
    ]


def test_new_dir_name_pads_to_four_digits_and_does_not_truncate_beyond():
    assert meta.new_dir_name(1004, "max-consecutive-ones-iii") == "1004-max-consecutive-ones-iii"
    assert meta.new_dir_name(1, "two-sum") == "0001-two-sum"
    assert meta.new_dir_name(12345, "huge") == "12345-huge"


def test_strip_number_prefix_only_strips_a_leading_number():
    assert meta.strip_number_prefix("1046. 最大连续1的个数 III") == "最大连续1的个数 III"
    assert meta.strip_number_prefix("无前缀的标题") == "无前缀的标题"
    # A dotted number later in the title is part of the title.
    assert meta.strip_number_prefix("Add 1. Then 2.") == "Add 1. Then 2."
