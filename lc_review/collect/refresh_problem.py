"""Re-download one problem's accepted code and regenerate what depends on it.

`sync_new` only ever looks at problems missing from the library, so solving an
existing problem again — a better version, a different technique — left the
repository holding the old code, the old pseudocode, and elements answered
against both. The app then reviewed a version its owner had already moved on
from.

This refreshes one problem end to end: code, pseudocode, elements, and the
accepted-at dates. It is deliberately per-problem rather than a sweep; a sweep
would re-run Claude over four hundred problems to catch the handful that
changed.
"""

from __future__ import annotations

import sys
from pathlib import Path

from .. import paths
from ..sources import problem_source
from . import ac_times

REPO = paths.REPO
PROBLEMS = paths.PROBLEMS

_LANG_EXT = {
    "python": "py", "python3": "py", "java": "java",
    "cpp": "cpp", "javascript": "js",
}


def folder_for(slug: str, problems: Path | None = None) -> Path | None:
    """`3sum` -> `Problems/15_3sum`, as a Path.

    The matching rule is ac_times.folder_for_slug's, and deliberately not
    re-implemented here: this function and refresh_changed each had their own
    copy of the loop, and only one of the two carried the comment explaining
    why the match has to be on the whole part after the number. A copy without
    that reasoning is the one someone shortens to a substring test.

    ``problems`` is explicit because the caller's library root, not this
    module's, is the one that matters. Reading this module's PROBLEMS
    unconditionally broke refresh_changed's tests the moment they shared the
    lookup: they patch their own module's PROBLEMS, and a global read here
    silently ignored it.
    """
    root = PROBLEMS if problems is None else problems
    name = ac_times.folder_for_slug(
        slug, [p.name for p in root.iterdir() if p.is_dir()]
    )
    return root / name if name else None


def local_solution_count(folder: Path) -> int:
    return len(list(folder.glob("solution_*")))


def run(slug: str, dry_run: bool = True) -> bool:
    """Returns True when something was refreshed."""
    folder = folder_for(slug)
    if folder is None:
        print(f"{slug} is not in the repository; run sync-new first")
        return False

    from ..sources import leetcode_api as fetcher

    submissions = fetcher.get_all_ac_submissions(slug)
    if not submissions:
        print(f"{slug}: LeetCode returned no accepted submissions")
        return False

    local = local_solution_count(folder)
    print(f"{folder.name}: {len(submissions)} versions on LeetCode, {local} local"
          f"{' (dry run, not writing)' if dry_run else ''}")
    if dry_run:
        return len(submissions) != local

    codes: dict[str, str] = {}
    fetched: list[tuple[str, str]] = []
    for submission in submissions:
        code = fetcher.get_submission_code(submission["id"])
        if not code:
            continue
        ext = _LANG_EXT.get(submission["lang"], "txt")
        fetched.append((ext, code))
        codes[f"{submission['id']}_{submission['lang']}"] = code
    if not codes:
        print(f"{slug}: no code retrieved at all, keeping everything as is")
        return False

    # Old files are removed only once new ones are in hand, so a failed fetch
    # cannot leave the problem with no solutions at all.
    for old in folder.glob("solution_*"):
        old.unlink()
    for index, (ext, code) in enumerate(fetched, 1):
        (folder / f"solution_{index}.{ext}").write_text(code, encoding="utf-8")

    title = problem_source.title_of(folder)
    analysis = fetcher.ai_analyze_all_versions(title, codes)
    (folder / "pseudocode.md").write_text(
        f"# {title} · 解题思路与伪代码\n\n{analysis}\n", encoding="utf-8"
    )

    solved_at = ac_times.latest_ac_timestamp(submissions)
    first_at = ac_times.earliest_ac_timestamp(submissions)
    if solved_at is not None:
        ac_times.record(folder.name, solved_at)
    if first_at is not None:
        ac_times.record_first(folder.name, first_at)

    _rebuild_elements(folder.name)
    print(f"{folder.name}: refreshed {len(fetched)} code versions, pseudocode and elements")
    return True


def _rebuild_elements(folder_name: str) -> None:
    """Re-answer this problem's framework slots against the new pseudocode."""
    from ..build import elements_build, elements_render

    argv = sys.argv
    sys.argv = ["build", f"--only={folder_name}"]
    try:
        elements_build.main()
    finally:
        sys.argv = argv
    elements_render.main()
