"""Write the output tree. The only module here that writes to the output.

Per problem, four files at most:

    problems/1004-max-consecutive-ones-iii/
      meta.json        always
      prompt.md        later, by prompts.py, only when generation succeeded
      review.md        only for the 336 that have one
      solution_1.py …  copied byte-for-byte under their original names

Not written: pseudocode.md (414, all AI-generated), elements.md (414, a §2 exit
item), README_CN.md (a generated header whose contents are now in meta.json),
problem.md (the source for prompt.md, which prompts.py writes separately).

Note what that does *not* claim. An earlier plan generated prompt.md with an
AI call, so the new repo held no verbatim LeetCode statement and §2's "do not
copy or distribute problem statements" was structural. The 2026-11-28 decision
took the statement directly instead, so the new repo *does* hold LeetCode's
text, de-HTML'd. What protects the constraint now is that the data repo is
private and that share cards attribute the source — not structure. meta.json's
promptOrigin records which statements are LeetCode's and which the user wrote.

Copies are byte-for-byte with shutil.copyfile, so the verification report can
diff the two trees and mean it. Nothing in this module opens a source file for
writing.
"""
from __future__ import annotations

import datetime as _dt
import json
import pathlib
import shutil

from . import inventory, meta

_ROOT_DIRS = ("problems", "policies", "lists", "plans", "reviews", "activity")


def dump_json(payload: dict) -> str:
    """The single JSON spelling for this migration.

    Sorted keys and a fixed indent so a re-run produces identical bytes and a
    re-generation produces a reviewable diff. Idempotence is a requirement, not
    a nicety: the operator will run this more than once.
    """
    return json.dumps(payload, ensure_ascii=False, indent=1, sort_keys=True) + "\n"


def write_repo_skeleton(out_root: pathlib.Path) -> None:
    """Root layout per architecture spec §8. Everything but journey.json empty.

    There are no events, no plans and no capture coverage yet — the repo has
    never been connected to an account. `captureEpochStartedAt` is null rather
    than now(): §6.1 draws the before/after line at that timestamp, and setting
    it here would claim a capture epoch that has not started.
    """
    for name in _ROOT_DIRS:
        (out_root / name).mkdir(parents=True, exist_ok=True)
    (out_root / "journey.json").write_text(
        dump_json(
            {
                "schemaVersion": meta.SCHEMA_VERSION,
                "domain": "leetcode",
                "contentRoot": "problems",
                "createdAt": _dt.datetime.now(_dt.UTC).isoformat(timespec="seconds"),
                "captureEpochStartedAt": None,
                "activeWriterId": None,
                "currentPolicyVersion": None,
                "migratedFrom": "Problems/",
            }
        ),
        encoding="utf-8",
    )


def write_problem(
    problem: inventory.SourceProblem,
    meta_dict: dict,
    out_root: pathlib.Path,
) -> pathlib.Path:
    target = out_root / "problems" / meta.new_dir_name(meta_dict["problemId"], problem.slug)
    target.mkdir(parents=True, exist_ok=True)

    (target / "meta.json").write_text(dump_json(meta_dict), encoding="utf-8")

    if problem.has_review_md:
        shutil.copyfile(problem.path / "review.md", target / "review.md")

    for name in problem.solution_files:
        shutil.copyfile(problem.path / name, target / name)

    return target
