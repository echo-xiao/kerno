"""Subcommand implementations. Thin — the logic lives in the sibling modules.

Dry run is the default everywhere, matching the --apply convention the rest of
lc_review/cli.py already uses.
"""
from __future__ import annotations

import json
import pathlib

from . import emit, frontend_ids, inventory, meta, prompts, report

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent.parent
DEFAULT_OUT = REPO_ROOT.parent / "kerno-data"


def fetch_ids(apply: bool) -> None:
    mapping = frontend_ids.fetch_all()
    print(f"fetched {len(mapping)} slugs")
    if not apply:
        print(f"dry run; would write {frontend_ids.DEFAULT_CACHE}")
        return
    frontend_ids.save(mapping)
    print(f"wrote {frontend_ids.DEFAULT_CACHE}")


def show_inventory() -> None:
    problems = inventory.scan(REPO_ROOT / "Problems")
    print(f"problems           {len(problems)}")
    print(f"with problem.md    {sum(p.has_problem_md for p in problems)}")
    print(f"with review.md     {sum(p.has_review_md for p in problems)}")
    print(f"solution files     {sum(len(p.solution_files) for p in problems)}")
    print(f"no solution at all {sum(1 for p in problems if not p.solution_files)}")


def _prompt_failures(out_root: pathlib.Path) -> tuple[dict[str, str], bool]:
    """Why each problem has no `prompt.md`, as recorded by the prompts run.

    The disk alone cannot answer this: a missing `prompt.md` looks identical
    whether its statement was rejected by the validator or whether the problem
    was never attempted. `run_prompts` writes the reasons to this file for
    exactly that purpose, so the report has to read it rather than infer.

    A missing file is not an error — verify is meant to run standalone, and
    someone may be verifying a tree whose statements have not been generated
    yet. It means "no reasons on record", not "no failures".

    Returns `(failures, corrupt)`. M1: a corrupt record used to degrade into
    a `{"__unreadable__": ...}` entry that no consumer ever read — it never
    surfaced anywhere, and the report's own "无记录" explanation went on to
    claim the file "不在" (absent), which is false when it is actually
    present but unparseable. `corrupt` is how the caller surfaces that
    honestly instead of printing a wrong reason for a true one.
    """
    path = out_root / "migration-prompt-failures.json"
    if not path.is_file():
        return {}, False
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        # A corrupt record is itself worth surfacing, but not by crashing the
        # whole report — the fidelity and numbering sections are still valid.
        return {}, True
    return {**payload.get("failures", {}), **payload.get("skipped", {})}, False


def _outcomes(out_root: pathlib.Path, failures: dict[str, str]) -> list[report.Outcome]:
    """Rebuild the outcome list from what is on disk, so verify is standalone.

    `failures` is computed once by the caller (via `_prompt_failures`) and
    passed in, rather than re-read here, so `run_verify` can also see
    whether the failures file was corrupt without this function needing to
    know or care about that distinction.
    """
    sources = meta.load_sources(REPO_ROOT)
    outcomes = []
    for problem in inventory.scan(REPO_ROOT / "Problems"):
        try:
            built = meta.build(problem, sources)
        except meta.UnresolvedProblem:
            outcomes.append(
                report.Outcome(problem.old_dir, None, None, "unresolved", "absent")
            )
            continue
        new_dir = meta.new_dir_name(built["problemId"], problem.slug)
        target = out_root / "problems" / new_dir
        if (target / "prompt.md").is_file():
            prompt_status = "written"
        elif problem.old_dir in failures:
            # The reason is on record, so say it instead of reporting a
            # problem that is neither written nor failed — which is how 412
            # + 0 came to be printed against a source count of 414.
            prompt_status = f"failed:{failures[problem.old_dir]}"
        else:
            prompt_status = "absent"
        # C1: the actual promptOrigin on disk, read independently of
        # prompt_status above, so report.prompt_origin_mismatches() can
        # catch the two disagreeing (prompt.md present, promptOrigin reset
        # to None by a re-emit) instead of only ever seeing the disk-derived
        # half of the picture. A missing or unparseable meta.json is not
        # itself what C1 or this field is about, so it degrades to None
        # rather than growing a second corruption-reporting path here.
        prompt_origin = None
        try:
            prompt_origin = json.loads(
                (target / "meta.json").read_text(encoding="utf-8")
            ).get("promptOrigin")
        except (OSError, json.JSONDecodeError):
            pass
        outcomes.append(
            report.Outcome(
                problem.old_dir,
                new_dir,
                built["problemId"],
                "migrated",
                prompt_status,
                prompt_origin,
            )
        )
    return outcomes


def _current_commit() -> str | None:
    """`git rev-parse HEAD` for REPO_ROOT, or None if that cannot be answered.

    M9: nothing else ties the output tree to the state of this repo it was
    emitted from, so after the next daily sync nobody can tell how stale the
    pushed data repo is relative to Problems/. None (not an exception) on
    any failure — a shallow clone, a missing git binary, CI without .git —
    because "could not determine" is a fact worth recording as null, not a
    reason to abort an emit.
    """
    import subprocess

    try:
        result = subprocess.run(
            ["git", "-C", str(REPO_ROOT), "rev-parse", "HEAD"],
            capture_output=True,
            text=True,
            check=True,
        )
    except (OSError, subprocess.CalledProcessError):
        return None
    sha = result.stdout.strip()
    return sha or None


def run_emit(apply: bool, out_root: pathlib.Path) -> None:
    sources = meta.load_sources(REPO_ROOT)
    problems = inventory.scan(REPO_ROOT / "Problems")
    unresolved: list[str] = []
    planned = []
    for problem in problems:
        try:
            planned.append((problem, meta.build(problem, sources)))
        except meta.UnresolvedProblem as error:
            unresolved.append(error.old_dir)

    print(f"would write {len(planned)} problems to {out_root}")
    if unresolved:
        print(f"unresolved (excluded from output): {len(unresolved)}")
        for old_dir in unresolved:
            print(f"  - {old_dir}")
    if not apply:
        print("dry run; nothing written")
        return

    emit.write_repo_skeleton(out_root, source_commit=_current_commit())
    for problem, built in planned:
        emit.write_problem(problem, built, out_root)
    print(f"wrote {len(planned)} problems")


def _new_dir_mapping() -> dict[str, str]:
    """old directory name -> new directory name, for every resolvable problem.

    Shared by both prompt paths (and _outcomes) so the renumbering logic
    lives in exactly one place.
    """
    sources = meta.load_sources(REPO_ROOT)
    dir_for = {}
    for problem in inventory.scan(REPO_ROOT / "Problems"):
        try:
            built = meta.build(problem, sources)
        except meta.UnresolvedProblem:
            continue
        dir_for[problem.old_dir] = meta.new_dir_name(built["problemId"], problem.slug)
    return dir_for


def run_prompts(
    apply: bool, out_root: pathlib.Path, batch_id: str | None, use_batch: bool
) -> None:
    """Dispatch to the local (default) or Batch API path.

    2026-11-28 decision: the local path — straight from `problem.md` via
    `problem_source.statement_of()`, no API call, no cost — is the default.
    The Batch path only runs when asked explicitly, via `--batch` (to submit
    a new batch) or `--batch-id` (to collect one already submitted) — never
    by omission, since it is the one path that can bill.
    """
    if batch_id is not None or use_batch:
        _run_prompts_batch(apply, out_root, batch_id)
    else:
        _run_prompts_local(apply, out_root)


def _run_prompts_local(apply: bool, out_root: pathlib.Path) -> None:
    """No API call, no network. `statement_of()` straight from problem.md."""
    import collections

    problems = [p for p in inventory.scan(REPO_ROOT / "Problems") if p.has_problem_md]
    drafts, failures = prompts.collect_local(problems)

    print(f"problems       {len(problems)}")
    print(f"would write    {len(drafts)} prompt.md")
    print(f"would skip     {len(failures)}")
    if failures:
        by_reason = collections.Counter(failures.values())
        print("skip reasons:")
        for reason, count in sorted(by_reason.items(), key=lambda kv: (-kv[1], kv[0])):
            print(f"  - {reason}: {count}")
    if not apply:
        print("dry run; nothing written")
        return

    dir_for = _new_dir_mapping()
    written = 0
    skipped: dict[str, str] = {}
    # I2: write_drafts() now turns every failure mode it anticipates
    # (unresolved old_dir, unreadable meta.json) into a `skipped` entry
    # instead of raising, so this try/finally is a backstop for one it does
    # not -- a crash here must not also take migration-prompt-failures.json
    # down with it. Losing the record of what happened on top of the crash
    # itself is two failures, not one.
    try:
        written, skipped = prompts.write_drafts(
            drafts, out_root, dir_for, prompts.ORIGIN_LEETCODE_STATEMENT
        )
    finally:
        (out_root / "migration-prompt-failures.json").write_text(
            emit.dump_json(
                {
                    "batchId": None,
                    "origin": prompts.ORIGIN_LEETCODE_STATEMENT,
                    "failures": dict(sorted(failures.items())),
                    "skipped": dict(sorted(skipped.items())),
                }
            ),
            encoding="utf-8",
        )
    print(f"wrote {written} prompt.md")
    if skipped:
        print(f"skipped {len(skipped)} (no prompt.md written; see reasons):")
        for old_dir, reason in sorted(skipped.items()):
            print(f"  - {old_dir}: {reason}")


def _run_prompts_batch(apply: bool, out_root: pathlib.Path, batch_id: str | None) -> None:
    import anthropic

    client = anthropic.Anthropic()
    problems = [p for p in inventory.scan(REPO_ROOT / "Problems") if p.has_problem_md]

    if batch_id is None:
        tokens = prompts.estimate_input_tokens(client, problems)
        batched_input_usd = tokens / 1e6 * 5 * 0.5
        print(f"problems       {len(problems)}")
        print(f"input tokens   {tokens}")
        print(f"batched input  ~${batched_input_usd:.2f} (output is extra; see the plan)")
        if not apply:
            print("dry run; no batch submitted")
            return
        batch_id = prompts.submit(client, problems)
        print(f"submitted batch {batch_id}")
        print(f"poll, then re-run with --batch-id {batch_id}")
        return

    batch = client.messages.batches.retrieve(batch_id)
    if batch.processing_status != "ended":
        print(f"batch {batch_id} is {batch.processing_status}; try again later")
        return

    # expected_ids: the custom_ids this migration actually submitted (the
    # same has_problem_md filter used to build the batch). Passing this makes
    # collect() treat a custom_id that never comes back as a "no-result"
    # failure instead of silently vanishing from both drafts and failures.
    expected_ids = {p.old_dir for p in problems}
    drafts, failures = prompts.collect(client, batch_id, expected_ids)
    print(f"drafts {len(drafts)}  failures {len(failures)}")
    for old_dir, reason in sorted(failures.items()):
        print(f"  - {old_dir}: {reason}")
    if not apply:
        print("dry run; nothing written")
        return

    dir_for = _new_dir_mapping()

    # write_drafts returns (written_count, skipped) — skipped maps old_dir to
    # the reason that problem got no prompt.md (unresolved old_dir, or its
    # meta.json could not be read), which is the only record of why. It must
    # be surfaced, not discarded. I2: the try/finally is a backstop so an
    # unexpected exception here still leaves migration-prompt-failures.json
    # on disk, same reasoning as the local path above.
    written = 0
    skipped: dict[str, str] = {}
    try:
        written, skipped = prompts.write_drafts(
            drafts, out_root, dir_for, prompts.ORIGIN_MIGRATED_DRAFT
        )
    finally:
        (out_root / "migration-prompt-failures.json").write_text(
            emit.dump_json(
                {
                    "batchId": batch_id,
                    "origin": prompts.ORIGIN_MIGRATED_DRAFT,
                    "failures": dict(sorted(failures.items())),
                    "skipped": dict(sorted(skipped.items())),
                }
            ),
            encoding="utf-8",
        )
    print(f"wrote {written} prompt.md")
    if skipped:
        print(f"skipped {len(skipped)} (no prompt.md written; see reasons):")
        for old_dir, reason in sorted(skipped.items()):
            print(f"  - {old_dir}: {reason}")


def _superseded(
    outcomes: list[report.Outcome], failures: dict[str, str]
) -> list[tuple[str, str]]:
    """Recorded failures that a later `prompt.md` has since overridden.

    `_outcomes` is disk-first: a `prompt.md` on disk makes the problem
    "written" regardless of what the prompts run recorded. That is the right
    precedence -- the file is the current truth -- but it drops the record on
    the floor, and section 5 then had nothing to render and printed
    「没有记录到题意生成失败」 about a record it had just read. Hand-writing
    the two statements the HTML check refused (133, 271) is exactly how that
    happens in practice. Returned so the report can name them instead.
    """
    written = {o.old_dir for o in outcomes if o.prompt_status == "written"}
    return [(old_dir, reason) for old_dir, reason in sorted(failures.items()) if old_dir in written]


def run_verify(out_root: pathlib.Path) -> None:
    problems_root = REPO_ROOT / "Problems"
    problems = inventory.scan(problems_root)
    failures, failures_corrupt = _prompt_failures(out_root)
    outcomes = _outcomes(out_root, failures)
    # stray_directories() must actually be called and its result threaded
    # into render() — render()'s `stray` parameter defaults to None, which
    # renders "not executed" rather than a false-clean "no stray dirs".
    stray = report.stray_directories(outcomes, out_root)
    mismatches, compared_files = report.fidelity(outcomes, problems_root, out_root)
    # M1: _outcomes() above already ran with `failures = {}` for this call
    # when the file is corrupt, so every problem missing a reason reads as
    # "无记录" in the report -- honest (there is no reason on record) but
    # incomplete without saying why there is no reason on record.
    # `failures_corrupt` threaded into render() is how the report says it,
    # instead of the old `{"__unreadable__": ...}` sentinel nothing read.
    text = report.render(
        outcomes,
        collisions=report.collide(outcomes),
        mismatches=mismatches,
        counts={
            "source_problems": len(problems),
            "review_md": sum(p.has_review_md for p in problems),
            "solution_files": sum(len(p.solution_files) for p in problems),
        },
        stray=stray,
        compared_files=compared_files,
        prompt_origin_mismatches=report.prompt_origin_mismatches(outcomes),
        failures_corrupt=failures_corrupt,
        superseded=_superseded(outcomes, failures),
    )
    path = out_root / "migration-report.md"
    path.write_text(text, encoding="utf-8")
    print(text)
    print(f"\nwrote {path}")
