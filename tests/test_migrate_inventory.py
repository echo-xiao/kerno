import pathlib

import pytest

from lc_review.migrate import inventory

FIXTURES = pathlib.Path(__file__).parent / "fixtures" / "migrate" / "problems"


@pytest.fixture
def scanned():
    return inventory.scan(FIXTURES)


def test_scan_finds_only_problem_directories(scanned):
    # _ac_times.json sits in the same directory and is not a problem.
    assert [p.old_dir for p in scanned] == [
        "0104_maximum-depth-of-binary-tree",
        "1046_max-consecutive-ones-iii",
    ]


def test_scan_splits_the_legacy_number_from_the_slug(scanned):
    by_dir = {p.old_dir: p for p in scanned}
    p = by_dir["1046_max-consecutive-ones-iii"]
    assert p.legacy_number == 1046
    assert p.slug == "max-consecutive-ones-iii"


def test_scan_handles_a_zero_padded_legacy_number(scanned):
    by_dir = {p.old_dir: p for p in scanned}
    assert by_dir["0104_maximum-depth-of-binary-tree"].legacy_number == 104


def test_scan_records_which_optional_files_exist(scanned):
    by_dir = {p.old_dir: p for p in scanned}
    assert by_dir["1046_max-consecutive-ones-iii"].has_review_md is True
    # 78 of the 414 have no review.md. That is a normal state, not an error.
    assert by_dir["0104_maximum-depth-of-binary-tree"].has_review_md is False
    assert all(p.has_problem_md for p in scanned)


def test_scan_lists_solution_files_in_a_stable_order(scanned):
    by_dir = {p.old_dir: p for p in scanned}
    assert by_dir["1046_max-consecutive-ones-iii"].solution_files == (
        "solution_1.py",
        "solution_2.py",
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
