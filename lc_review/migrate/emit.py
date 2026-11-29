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

C1: `write_problem` and `write_repo_skeleton` both write into a tree a later
migration step may have already touched (prompts.py sets `promptOrigin`;
nothing yet sets a second-run `createdAt`, but something will). Each
preserves exactly the fields it cannot itself recompute from source truth —
see `_PRESERVE_FROM_EXISTING_META` and `write_repo_skeleton`'s docstring —
rather than overwriting `meta.json` / `journey.json` wholesale on a re-run.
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


def write_repo_skeleton(out_root: pathlib.Path, source_commit: str | None = None) -> None:
    """Root layout per architecture spec §8. Everything but journey.json empty.

    There are no events, no plans and no capture coverage yet — the repo has
    never been connected to an account. `captureEpochStartedAt` is null rather
    than now(): §6.1 draws the before/after line at that timestamp, and setting
    it here would claim a capture epoch that has not started.

    `createdAt` is preserved across runs, not restamped. A second emit into an
    output tree that already has a `journey.json` is a re-sync, not a new
    repo — restamping `createdAt` to now() would make the live file always
    show the time of the *last* emit instead of the first, same defect family
    as C1. Only a missing or unparseable `journey.json` gets a fresh
    `createdAt`; everything else in the written dict is this function's own
    and is always recomputed.

    `source_commit` (M9) is the opposite case on purpose: it is NOT preserved.
    It records which commit of this repo the emit was run against, so a
    reader of the pushed data repo can tell how stale it is since the last
    daily sync. That has to move forward on every run, unlike `createdAt`.
    """
    for name in _ROOT_DIRS:
        (out_root / name).mkdir(parents=True, exist_ok=True)
    journey_path = out_root / "journey.json"
    created_at = _dt.datetime.now(_dt.UTC).isoformat(timespec="seconds")
    if journey_path.is_file():
        try:
            existing = json.loads(journey_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            existing = {}
        if existing.get("createdAt"):
            created_at = existing["createdAt"]
    journey_path.write_text(
        dump_json(
            {
                "schemaVersion": meta.SCHEMA_VERSION,
                "domain": "leetcode",
                "contentRoot": "problems",
                "createdAt": created_at,
                "captureEpochStartedAt": None,
                "activeWriterId": None,
                "currentPolicyVersion": None,
                "migratedFrom": "Problems/",
                "migratedFromCommit": source_commit,
            }
        ),
        encoding="utf-8",
    )


# C1: fields meta.build() OWNS and recomputes from source truth on every run
# — schemaVersion, domain, problemId, slug, title, difficulty, techniques,
# companies, firstAcceptedAt, lastAcceptedAt, solutions, schedule,
# migratedFrom — are never read back from an existing meta.json; meta_dict's
# value for them always wins. Fields meta.build() CANNOT know, because they
# are set by a later migration step and must survive a re-emit, go here
# instead. `promptOrigin` is the one that exists today: meta.build() always
# writes it `None` (no prompt.md exists yet from emit's point of view), but
# prompts.py may have already flipped it on a previous run. Without this,
# a second `migrate-emit --apply` silently wipes every `promptOrigin`
# `prompts.py` had set, while `prompt.md` itself survives untouched — the
# exact split-brain C1 is about. The next field that needs to survive a
# re-emit belongs in this tuple, not inside meta.build().
_PRESERVE_FROM_EXISTING_META = ("promptOrigin",)


def write_problem(
    problem: inventory.SourceProblem,
    meta_dict: dict,
    out_root: pathlib.Path,
) -> pathlib.Path:
    target = out_root / "problems" / meta.new_dir_name(meta_dict["problemId"], problem.slug)
    target.mkdir(parents=True, exist_ok=True)

    meta_path = target / "meta.json"
    to_write = dict(meta_dict)
    if meta_path.is_file():
        try:
            existing = json.loads(meta_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            existing = {}
        for field in _PRESERVE_FROM_EXISTING_META:
            if field in existing:
                to_write[field] = existing[field]
    meta_path.write_text(dump_json(to_write), encoding="utf-8")

    if problem.has_review_md:
        shutil.copyfile(problem.path / "review.md", target / "review.md")

    for name in problem.solution_files:
        shutil.copyfile(problem.path / name, target / name)

    return target
