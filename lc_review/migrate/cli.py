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


def _prompt_failures(out_root: pathlib.Path) -> dict[str, str]:
    """Why each problem has no `prompt.md`, as recorded by the prompts run.

    The disk alone cannot answer this: a missing `prompt.md` looks identical
    whether its statement was rejected by the validator or whether the problem
    was never attempted. `run_prompts` writes the reasons to this file for
    exactly that purpose, so the report has to read it rather than infer.

    A missing file is not an error — verify is meant to run standalone, and
    someone may be verifying a tree whose statements have not been generated
    yet. It means "no reasons on record", not "no failures".
    """
    path = out_root / "migration-prompt-failures.json"
    if not path.is_file():
        return {}
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        # A corrupt record is itself worth surfacing, but not by crashing the
        # whole report — the fidelity and numbering sections are still valid.
        return {"__unreadable__": str(path.name)}
    return {**payload.get("failures", {}), **payload.get("skipped", {})}


def _outcomes(out_root: pathlib.Path) -> list[report.Outcome]:
    """Rebuild the outcome list from what is on disk, so verify is standalone."""
    sources = meta.load_sources(REPO_ROOT)
    failures = _prompt_failures(out_root)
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
        outcomes.append(
            report.Outcome(
                problem.old_dir, new_dir, built["problemId"], "migrated", prompt_status
            )
        )
    return outcomes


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

    emit.write_repo_skeleton(out_root)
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
    written, skipped = prompts.write_drafts(
        drafts, out_root, dir_for, prompts.ORIGIN_LEETCODE_STATEMENT
    )
    print(f"wrote {written} prompt.md")
    if skipped:
        print(f"skipped {len(skipped)} (meta.json unreadable):")
        for old_dir, reason in sorted(skipped.items()):
            print(f"  - {old_dir}: {reason}")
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
    # the reason its meta.json could not be read, which is the only record of
    # why that problem ended up with no prompt.md. It must be surfaced, not
    # discarded.
    written, skipped = prompts.write_drafts(
        drafts, out_root, dir_for, prompts.ORIGIN_MIGRATED_DRAFT
    )
    print(f"wrote {written} prompt.md")
    if skipped:
        print(f"skipped {len(skipped)} (meta.json unreadable):")
        for old_dir, reason in sorted(skipped.items()):
            print(f"  - {old_dir}: {reason}")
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


def run_verify(out_root: pathlib.Path) -> None:
    problems_root = REPO_ROOT / "Problems"
    problems = inventory.scan(problems_root)
    outcomes = _outcomes(out_root)
    # stray_directories() must actually be called and its result threaded
    # into render() — render()'s `stray` parameter defaults to None, which
    # renders "not executed" rather than a false-clean "no stray dirs".
    stray = report.stray_directories(outcomes, out_root)
    text = report.render(
        outcomes,
        collisions=report.collide(outcomes),
        mismatches=report.fidelity(outcomes, problems_root, out_root),
        counts={
            "source_problems": len(problems),
            "review_md": sum(p.has_review_md for p in problems),
            "solution_files": sum(len(p.solution_files) for p in problems),
        },
        stray=stray,
    )
    path = out_root / "migration-report.md"
    path.write_text(text, encoding="utf-8")
    print(text)
    print(f"\nwrote {path}")
