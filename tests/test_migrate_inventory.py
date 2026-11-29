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


def test_scan_ignores_pseudocode_and_elements_without_deleting_them(scanned):
    # The product does not read them; the migration does not carry them; and
    # nothing here removes them. Three different statements.
    fields = inventory.SourceProblem.__dataclass_fields__
    assert "pseudocode" not in " ".join(fields)
    assert (FIXTURES / "1046_max-consecutive-ones-iii" / "pseudocode.md").exists()
