"""The two technique tables, and the order they are merged in.

The merge order is the whole point of the module: a hand label must win over
an inferred one. Reading only inferred_tags.tsv, or letting it overwrite,
silently relabels problems that were tagged deliberately.
"""
from __future__ import annotations

import pytest

from lc_review.sources import technique_tags


@pytest.fixture
def tables(tmp_path, monkeypatch):
    """Point the reader at a temp data_elements/ and hand back the directory."""
    monkeypatch.setattr(technique_tags.paths, "DATA_ELEMENTS", tmp_path)
    return tmp_path


def test_hand_label_wins_over_inferred(tables):
    (tables / "yaosu_map.tsv").write_text("1_two-sum\t哈希表\n", encoding="utf-8")
    (tables / "inferred_tags.tsv").write_text("1_two-sum\t暴力枚举\n", encoding="utf-8")

    assert technique_tags.load_map() == {"1_two-sum": "哈希表"}


def test_inferred_fills_in_what_was_never_labelled(tables):
    (tables / "yaosu_map.tsv").write_text("1_two-sum\t哈希表\n", encoding="utf-8")
    (tables / "inferred_tags.tsv").write_text("46_permutations\t回溯\n", encoding="utf-8")

    assert technique_tags.load_map() == {
        "1_two-sum": "哈希表",
        "46_permutations": "回溯",
    }


def test_a_missing_table_is_not_an_error(tables):
    """Only inferred_tags.tsv exists; the hand-labelled one has never been written."""
    (tables / "inferred_tags.tsv").write_text("46_permutations\t回溯\n", encoding="utf-8")

    assert technique_tags.load_map() == {"46_permutations": "回溯"}


def test_both_tables_missing_gives_an_empty_map(tables):
    assert technique_tags.load_map() == {}


def test_blank_lines_are_skipped(tables):
    """A trailing newline is the normal case, so this is not a hypothetical."""
    (tables / "yaosu_map.tsv").write_text(
        "1_two-sum\t哈希表\n\n46_permutations\t回溯\n\n", encoding="utf-8"
    )

    assert technique_tags.load_map() == {
        "1_two-sum": "哈希表",
        "46_permutations": "回溯",
    }


def test_the_real_tables_cover_every_problem():
    """Guards the merge at the size it actually runs at.

    A regression that dropped yaosu_map.tsv would still pass every test above
    -- they all build their own tables -- while quietly losing the hand labels
    for most of the library. Asserted as a floor rather than an exact count so
    the number does not have to be edited every time a problem is solved.
    """
    merged = technique_tags.load_map()
    assert len(merged) >= 414
    assert all(v for v in merged.values()), "a folder mapped to an empty technique"
