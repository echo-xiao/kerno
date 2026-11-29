import json
import pathlib

import pytest

from lc_review.migrate import emit, inventory, meta

FIXTURES = pathlib.Path(__file__).parent / "fixtures" / "migrate"


@pytest.fixture
def sources():
    content = json.loads((FIXTURES / "content.json").read_text(encoding="utf-8"))
    return meta.Sources(
        content_by_old_dir={p["id"]: p for p in content["problems"]},
        first_ac={},
        last_ac={},
        slug_to_frontend_id={
            "max-consecutive-ones-iii": 1004,
            "maximum-depth-of-binary-tree": 104,
            # Present in the shared problems/ fixture (added for
            # test_migrate_inventory's numeric-sort-order case) but not
            # exercised by any assertion here -- it only needs to resolve so
            # the full-tree tests below (which iterate every scanned
            # problem) don't raise UnresolvedProblem.
            "ordering-check": 200,
        },
    )


@pytest.fixture
def problems():
    return inventory.scan(FIXTURES / "problems")


def test_skeleton_declares_the_content_root_and_leaves_the_rest_empty(tmp_path):
    emit.write_repo_skeleton(tmp_path)
    journey = json.loads((tmp_path / "journey.json").read_text(encoding="utf-8"))
    assert journey["contentRoot"] == "problems"
    assert journey["schemaVersion"] == meta.SCHEMA_VERSION
    # Not connected to an account yet, so there is no capture epoch to claim.
    assert journey["captureEpochStartedAt"] is None
    for name in ("policies", "lists", "plans", "reviews", "activity", "problems"):
        assert (tmp_path / name).is_dir()


def test_problem_lands_in_a_directory_named_by_the_frontend_id(tmp_path, problems, sources):
    p = next(x for x in problems if x.slug == "max-consecutive-ones-iii")
    out = emit.write_problem(p, meta.build(p, sources), tmp_path)
    assert out == tmp_path / "problems" / "1004-max-consecutive-ones-iii"
    assert out.is_dir()


def test_only_meta_review_and_code_are_written(tmp_path, problems, sources):
    p = next(x for x in problems if x.slug == "max-consecutive-ones-iii")
    out = emit.write_problem(p, meta.build(p, sources), tmp_path)
    assert sorted(f.name for f in out.iterdir()) == [
        "meta.json",
        "review.md",
        "solution_1.py",
        "solution_2.py",
    ]
    # prompt.md is written later, by prompts.py, and only when generation
    # succeeded. The four files that are not carried never appear.
    for absent in ("prompt.md", "pseudocode.md", "elements.md", "README_CN.md", "problem.md"):
        assert not (out / absent).exists()


def test_review_md_is_copied_byte_for_byte(tmp_path, problems, sources):
    p = next(x for x in problems if x.slug == "max-consecutive-ones-iii")
    out = emit.write_problem(p, meta.build(p, sources), tmp_path)
    assert (out / "review.md").read_bytes() == (p.path / "review.md").read_bytes()


def test_a_problem_with_no_review_md_gets_no_review_file(tmp_path, problems, sources):
    # §6.1: an empty layer is the normal default state, rendered as the dashed
    # empty box. An empty file would be a different thing from no file.
    p = next(x for x in problems if x.slug == "maximum-depth-of-binary-tree")
    out = emit.write_problem(p, meta.build(p, sources), tmp_path)
    assert not (out / "review.md").exists()
    assert (out / "meta.json").is_file()


def test_code_files_keep_their_original_names_and_bytes(tmp_path, problems, sources):
    p = next(x for x in problems if x.slug == "max-consecutive-ones-iii")
    out = emit.write_problem(p, meta.build(p, sources), tmp_path)
    for name in p.solution_files:
        assert (out / name).read_bytes() == (p.path / name).read_bytes()


def test_rerunning_produces_identical_bytes(tmp_path, problems, sources):
    for _ in range(2):
        emit.write_repo_skeleton(tmp_path)
        for p in problems:
            emit.write_problem(p, meta.build(p, sources), tmp_path)
    first = {
        f.relative_to(tmp_path): f.read_bytes()
        for f in sorted(tmp_path.rglob("*"))
        if f.is_file()
    }

    second_root = tmp_path.parent / "again"
    emit.write_repo_skeleton(second_root)
    for p in problems:
        emit.write_problem(p, meta.build(p, sources), second_root)
    second = {
        f.relative_to(second_root): f.read_bytes()
        for f in sorted(second_root.rglob("*"))
        if f.is_file()
    }

    # journey.json records a createdAt, which would differ. Everything else
    # must be byte-identical, including key order inside every meta.json.
    first.pop(pathlib.Path("journey.json"))
    second.pop(pathlib.Path("journey.json"))
    assert first == second


def test_the_source_tree_is_never_touched(tmp_path, problems, sources):
    before = {
        f: f.stat().st_mtime_ns
        for f in sorted((FIXTURES / "problems").rglob("*"))
        if f.is_file()
    }
    emit.write_repo_skeleton(tmp_path)
    for p in problems:
        emit.write_problem(p, meta.build(p, sources), tmp_path)
    after = {
        f: f.stat().st_mtime_ns
        for f in sorted((FIXTURES / "problems").rglob("*"))
        if f.is_file()
    }
    assert before == after
