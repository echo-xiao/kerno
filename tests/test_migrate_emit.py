import json
import pathlib

import pytest

from lc_review.migrate import emit, inventory, meta
from lc_review.migrate.emit import dump_json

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


def test_a_second_emit_preserves_promptorigin_that_prompts_py_already_set(
    tmp_path, problems, sources
):
    # C1: the destructive sequence is emit -> prompts -> emit, not emit ->
    # emit. A second emit must not restore promptOrigin to the fresh-build
    # None that meta.build() always produces.
    p = next(x for x in problems if x.slug == "max-consecutive-ones-iii")
    built = meta.build(p, sources)
    out = emit.write_problem(p, built, tmp_path)
    assert json.loads((out / "meta.json").read_text())["promptOrigin"] is None

    # Simulate prompts.py: a prompt.md is written and promptOrigin flips.
    (out / "prompt.md").write_text("已复述的题意", encoding="utf-8")
    meta_payload = json.loads((out / "meta.json").read_text())
    meta_payload["promptOrigin"] = "leetcode-statement"
    (out / "meta.json").write_text(dump_json(meta_payload), encoding="utf-8")

    # A second emit, same as a re-sync, must not wipe that back to None.
    emit.write_problem(p, meta.build(p, sources), tmp_path)
    after = json.loads((out / "meta.json").read_text())
    assert after["promptOrigin"] == "leetcode-statement"
    # prompt.md is untouched -- it always survived; the bug was promptOrigin
    # silently going out of sync with it.
    assert (out / "prompt.md").is_file()


def test_write_problem_still_writes_fresh_meta_fields_on_a_second_emit(
    tmp_path, problems, sources
):
    # The preservation in C1's fix must be narrow: only promptOrigin survives.
    # Everything build()-owned must still reflect the latest build() output,
    # not freeze at whatever the first emit wrote.
    p = next(x for x in problems if x.slug == "max-consecutive-ones-iii")
    out = emit.write_problem(p, meta.build(p, sources), tmp_path)
    second_build = dict(meta.build(p, sources))
    second_build["title"] = "a different title, as if content.json changed"
    emit.write_problem(p, second_build, tmp_path)
    assert json.loads((out / "meta.json").read_text())["title"] == (
        "a different title, as if content.json changed"
    )


def test_write_problem_treats_a_corrupt_existing_meta_json_as_absent(tmp_path, problems, sources):
    p = next(x for x in problems if x.slug == "max-consecutive-ones-iii")
    built = meta.build(p, sources)
    target = tmp_path / "problems" / meta.new_dir_name(built["problemId"], p.slug)
    target.mkdir(parents=True)
    (target / "meta.json").write_text("{not valid json", encoding="utf-8")
    emit.write_problem(p, built, tmp_path)
    assert json.loads((target / "meta.json").read_text())["promptOrigin"] is None


def test_write_repo_skeleton_preserves_createdat_across_runs(tmp_path):
    # C1 item 2 / minor #6: a re-emit must not restamp createdAt to now(),
    # which would make the live journey.json show the LAST emit's time
    # rather than the first.
    emit.write_repo_skeleton(tmp_path)
    first = json.loads((tmp_path / "journey.json").read_text())["createdAt"]

    emit.write_repo_skeleton(tmp_path)
    second = json.loads((tmp_path / "journey.json").read_text())["createdAt"]
    assert second == first


def test_write_repo_skeleton_records_the_source_commit_and_it_is_not_preserved(tmp_path):
    # M9: migratedFromCommit should move forward on every emit, unlike
    # createdAt, so a reader of the data repo can tell how stale it is.
    emit.write_repo_skeleton(tmp_path, source_commit="aaa111")
    first = json.loads((tmp_path / "journey.json").read_text())
    assert first["migratedFromCommit"] == "aaa111"

    emit.write_repo_skeleton(tmp_path, source_commit="bbb222")
    second = json.loads((tmp_path / "journey.json").read_text())
    assert second["migratedFromCommit"] == "bbb222"
    assert second["createdAt"] == first["createdAt"]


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
