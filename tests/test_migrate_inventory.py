import pathlib

import pytest

from lc_review.migrate import inventory

FIXTURES = pathlib.Path(__file__).parent / "fixtures" / "migrate" / "problems"


@pytest.fixture
def scanned():
    return inventory.scan(FIXTURES)


def test_scan_finds_only_problem_directories(scanned):
    # _ac_times.json sits in the same directory and is not a problem.
    # my-notes/ is a user's own directory and is not a problem either --
    # see test_scan_skips_a_directory_that_does_not_match_the_pattern.
    assert [p.old_dir for p in scanned] == [
        "0104_maximum-depth-of-binary-tree",
        "0200_ordering-check",
        "1046_max-consecutive-ones-iii",
    ]


def test_scan_splits_the_legacy_question_id_from_the_slug(scanned):
    by_dir = {p.old_dir: p for p in scanned}
    p = by_dir["1046_max-consecutive-ones-iii"]
    assert p.legacy_question_id == 1046
    assert p.slug == "max-consecutive-ones-iii"


def test_scan_handles_a_zero_padded_legacy_question_id(scanned):
    by_dir = {p.old_dir: p for p in scanned}
    assert by_dir["0104_maximum-depth-of-binary-tree"].legacy_question_id == 104


def test_scan_records_which_optional_files_exist(scanned):
    by_dir = {p.old_dir: p for p in scanned}
    assert by_dir["1046_max-consecutive-ones-iii"].has_review_md is True
    # 78 of the 414 have no review.md. That is a normal state, not an error.
    assert by_dir["0104_maximum-depth-of-binary-tree"].has_review_md is False
    assert all(p.has_problem_md for p in scanned)


def test_scan_lists_solution_files_in_numeric_order(scanned):
    # The 0200_ordering-check fixture has solution_1.py .. solution_12.py --
    # a count where lexicographic order ("solution_1.py", "solution_10.py",
    # "solution_11.py", "solution_12.py", "solution_2.py", ...) and numeric
    # order disagree. Asserting the full tuple fails against the old string
    # sort and only passes once solution_files is ordered by the integer in
    # the filename.
    by_dir = {p.old_dir: p for p in scanned}
    assert by_dir["0200_ordering-check"].solution_files == (
        "solution_1.py",
        "solution_2.py",
        "solution_3.py",
        "solution_4.py",
        "solution_5.py",
        "solution_6.py",
        "solution_7.py",
        "solution_8.py",
        "solution_9.py",
        "solution_10.py",
        "solution_11.py",
        "solution_12.py",
    )


def test_solution_files_excludes_the_four_non_carried_files(scanned):
    # The fixture directory holds seven files: problem.md, review.md,
    # pseudocode.md, elements.md, README_CN.md, solution_1.py, solution_2.py.
    # solution_files must report exactly the two solution_* files. Asserting
    # the exact tuple (not just its length, not just "pseudocode.md is
    # absent") means a future widening of solution_files -- e.g. to a glob
    # over every file, or to include *.md -- fails this test instead of
    # slipping through.
    by_dir = {p.old_dir: p for p in scanned}
    assert by_dir["1046_max-consecutive-ones-iii"].solution_files == (
        "solution_1.py",
        "solution_2.py",
    )


def test_scan_skips_a_directory_that_does_not_match_the_pattern(scanned):
    # my-notes/ is a user's own directory dropped into Problems/, not a
    # migrated problem (it fails ^(\d+)_(.+)$). The rule is 「保留、不读、
    # 不删、不显示」 -- preserved, not read, not deleted, not displayed:
    # scan() must skip it rather than crash or mistake it for a problem, and
    # must leave it untouched on disk.
    assert "my-notes" not in [p.old_dir for p in scanned]
    assert (FIXTURES / "my-notes" / "notes.txt").is_file()


def _tree_snapshot(root):
    """Map of relative path -> (size, mtime_ns) for every file under root."""
    return {
        str(p.relative_to(root)): (p.stat().st_size, p.stat().st_mtime_ns)
        for p in root.rglob("*")
        if p.is_file()
    }


def test_scan_does_not_modify_the_scanned_tree():
    # scan() is documented as read-only. It must not delete, move, or touch
    # (rewrite in place) a single file in the tree it scans -- including the
    # four non-carried files, which stay on disk precisely because nothing
    # ever removes them. Comparing size and mtime alongside the path set
    # means an in-place rewrite that preserves the same path is caught too,
    # not only a deletion.
    before = _tree_snapshot(FIXTURES)
    inventory.scan(FIXTURES)
    after = _tree_snapshot(FIXTURES)
    assert after == before
