"""Orchestration-seam tests for lc_review/migrate/cli.py (I8).

The seven library modules each have their own test file; this one is the
only place the orchestrator itself is exercised -- `dir_for`'s domain, status
derived from disk, and the emit-then-prompts ordering, which is where C1, I2
and M1 all actually live. A fake "repo" tree under tmp_path stands in for the
real one, with `REPO_ROOT` and `frontend_ids.DEFAULT_CACHE` monkeypatched to
point at it, so these tests never touch the real Problems/ or kerno-data.
"""
from __future__ import annotations

import json
import pathlib

import pytest

from lc_review.migrate import cli as migrate_cli
from lc_review.migrate import frontend_ids, report


def _write_problem(problems_root: pathlib.Path, old_dir: str, statement: str) -> None:
    folder = problems_root / old_dir
    folder.mkdir(parents=True)
    (folder / "problem.md").write_text(
        f"# 标题\n\n## 题目描述\n\n{statement}\n", encoding="utf-8"
    )
    (folder / "solution_1.py").write_text("print('ok')\n", encoding="utf-8")


@pytest.fixture
def fake_repo(tmp_path, monkeypatch):
    """A minimal repo tree: one resolvable problem, one with an unresolvable slug.

    `1004_alpha` resolves (its slug is in the frontend-id fixture);
    `9999_unresolved-slug` has a `problem.md` (so prompts.py's local path
    will happily build a draft for it) but its slug is deliberately absent
    from the frontend-id fixture, so emit excludes it and `_new_dir_mapping`
    has no entry for it -- exactly the gap I2 is about.
    """
    repo_root = tmp_path / "repo"
    problems_root = repo_root / "Problems"
    problems_root.mkdir(parents=True)
    (problems_root / "_first_ac.json").write_text("{}", encoding="utf-8")
    (problems_root / "_ac_times.json").write_text("{}", encoding="utf-8")

    _write_problem(
        problems_root,
        "1004_alpha",
        "给定一个数组和一个整数，求满足某种条件的最长连续子数组的长度，这段话足够长以通过校验的最短字数要求。",
    )
    _write_problem(
        problems_root,
        "9999_unresolved-slug",
        "这是另一道题的题意，同样足够长，但它的 slug 在前端题号表里查不到，属于题号未解析的那一类。",
    )

    app_dir = repo_root / "app"
    app_dir.mkdir()
    (app_dir / "content.json").write_text(
        json.dumps(
            {
                "problems": [
                    {
                        "id": "1004_alpha",
                        "title": "Alpha Problem",
                        "difficulty": "Easy",
                        "technique": "two-pointers",
                    },
                    {
                        "id": "9999_unresolved-slug",
                        "title": "Mystery Problem",
                        "difficulty": "Medium",
                        "technique": "dp",
                    },
                ]
            }
        ),
        encoding="utf-8",
    )

    ids_path = tmp_path / "frontend_ids_fixture.json"
    frontend_ids.save({"alpha": 1004}, ids_path)  # "unresolved-slug" deliberately absent

    monkeypatch.setattr(migrate_cli, "REPO_ROOT", repo_root)
    monkeypatch.setattr(frontend_ids, "DEFAULT_CACHE", ids_path)
    return repo_root


# --- M1: _prompt_failures on a missing, valid, and corrupt file -----------


def test_prompt_failures_missing_file_means_no_record_not_no_failures(tmp_path):
    failures, corrupt = migrate_cli._prompt_failures(tmp_path)
    assert failures == {}
    assert corrupt is False


def test_prompt_failures_reads_a_valid_file(tmp_path):
    (tmp_path / "migration-prompt-failures.json").write_text(
        json.dumps({"failures": {"a": "html"}, "skipped": {"b": "unresolved"}}),
        encoding="utf-8",
    )
    failures, corrupt = migrate_cli._prompt_failures(tmp_path)
    assert failures == {"a": "html", "b": "unresolved"}
    assert corrupt is False


def test_prompt_failures_a_corrupt_file_is_surfaced_not_a_dead_sentinel(tmp_path):
    # M1: the old behaviour stuffed a {"__unreadable__": ...} entry into the
    # returned dict that no consumer ever read. The fix reports corruption as
    # its own signal instead.
    (tmp_path / "migration-prompt-failures.json").write_text("{not valid json", encoding="utf-8")
    failures, corrupt = migrate_cli._prompt_failures(tmp_path)
    assert failures == {}
    assert corrupt is True
    assert "__unreadable__" not in failures


# --- C1: emit -> prompts -> emit through the real CLI orchestration -------


def test_emit_prompts_emit_preserves_promptorigin_through_the_cli(fake_repo, tmp_path):
    out_root = tmp_path / "out"

    migrate_cli.run_emit(True, out_root)
    alpha_meta = out_root / "problems" / "1004-alpha" / "meta.json"
    assert json.loads(alpha_meta.read_text())["promptOrigin"] is None

    migrate_cli.run_prompts(True, out_root, None, False)
    assert (out_root / "problems" / "1004-alpha" / "prompt.md").is_file()
    assert json.loads(alpha_meta.read_text())["promptOrigin"] == "leetcode-statement"

    # The second emit is the destructive one C1 is about.
    migrate_cli.run_emit(True, out_root)
    after = json.loads(alpha_meta.read_text())
    assert after["promptOrigin"] == "leetcode-statement"
    assert (out_root / "problems" / "1004-alpha" / "prompt.md").is_file()


def test_emit_preserves_journey_createdat_across_two_cli_runs(fake_repo, tmp_path):
    out_root = tmp_path / "out"
    migrate_cli.run_emit(True, out_root)
    first = json.loads((out_root / "journey.json").read_text())["createdAt"]
    migrate_cli.run_emit(True, out_root)
    second = json.loads((out_root / "journey.json").read_text())["createdAt"]
    assert second == first


# --- I2: an unresolvable problem flowing through migrate-prompts ----------


def test_migrate_prompts_does_not_crash_on_an_unresolved_problem(fake_repo, tmp_path):
    out_root = tmp_path / "out"
    migrate_cli.run_emit(True, out_root)  # excludes 9999_unresolved-slug, as designed

    # Must not raise. Before the I2 fix, write_drafts() indexed
    # dir_for[old_dir] directly and KeyError'd on the unresolved problem.
    migrate_cli.run_prompts(True, out_root, None, False)

    assert (out_root / "problems" / "1004-alpha" / "prompt.md").is_file()
    failures_path = out_root / "migration-prompt-failures.json"
    assert failures_path.is_file()
    payload = json.loads(failures_path.read_text())
    assert payload["skipped"]["9999_unresolved-slug"] == "unresolved"


# --- _superseded: the seam where disk-first precedence drops a record.


def _written(old_dir: str) -> report.Outcome:
    return report.Outcome(old_dir, f"1-{old_dir}", 1, "migrated", "written")


def _absent(old_dir: str) -> report.Outcome:
    return report.Outcome(old_dir, f"1-{old_dir}", 1, "migrated", "absent")


def test_superseded_names_a_failure_whose_prompt_md_now_exists():
    # The real case: 133's statement was refused (html), then hand-written.
    # The record stays in migration-prompt-failures.json; the outcome reads
    # "written". Without this the report printed 「没有记录到题意生成失败」.
    assert migrate_cli._superseded(
        [_written("133_clone-graph")], {"133_clone-graph": "html"}
    ) == [("133_clone-graph", "html")]


def test_superseded_excludes_failures_that_are_still_failures():
    # No prompt.md -> the record is live, section 5 lists it as a failure
    # already. Reporting it twice, once as live and once as superseded,
    # would be worse than the bug being fixed.
    assert migrate_cli._superseded([_absent("271_x")], {"271_x": "html"}) == []


def test_superseded_empty_when_nothing_ever_failed():
    assert migrate_cli._superseded([_written("a")], {}) == []


def test_superseded_is_sorted_so_the_report_is_stable_across_runs():
    outcomes = [_written("z_a"), _written("m_b"), _written("a_c")]
    failures = {"z_a": "html", "m_b": "short", "a_c": "html"}
    assert migrate_cli._superseded(outcomes, failures) == [
        ("a_c", "html"),
        ("m_b", "short"),
        ("z_a", "html"),
    ]
