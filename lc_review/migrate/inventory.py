"""Read-only scan of the legacy Problems/ tree.

What this module does NOT do: read the network, write anything, or decide what
a problem's new number is. It reports what is on disk; meta.py decides what it
means.

Four of the seven files per problem are not carried forward — pseudocode.md and
elements.md are AI-generated (measured: 414/414 and 414/414), README_CN.md is a
generated difficulty/tag header whose contents move into meta.json, and
problem.md feeds prompt.md and stops. None of them are deleted; they just stay
where they are. So they are not fields here.
"""
from __future__ import annotations

import dataclasses
import pathlib
import re
import sys

_DIR_NAME = re.compile(r"^(\d+)_(.+)$")


_SOLUTION_INDEX = re.compile(r"^solution_(\d+)\..+$")


def _solution_sort_key(name: str) -> tuple[int, str]:
    """Numeric index first, filename as tiebreaker, so the order is total.

    The only shape seen in the real tree is `solution_<digits>.<ext>` (1137 of
    1137, all `.py`). A `solution_*` file whose name has no parseable integer
    is not dropped — dropping it would silently lose a file the migration is
    about to copy — it is just sorted after every numbered file, in plain
    alphabetical order (sort key: (sys.maxsize, name)). That placement is a
    deliberate, deterministic choice, not a guess at the "real" position of a
    file that never told us where it belongs.
    """
    match = _SOLUTION_INDEX.match(name)
    if match is None:
        return (sys.maxsize, name)
    return (int(match.group(1)), name)


@dataclasses.dataclass(frozen=True)
class SourceProblem:
    old_dir: str
    slug: str
    # This is LeetCode's internal questionId, the number the old pipeline
    # named the directory after -- NOT the problem number the user sees.
    # 1046_max-consecutive-ones-iii is really problem 1004. Never read this as
    # a problem number; the slug -> frontend id lookup for that is
    # lc_review/migrate/frontend_ids.py.
    legacy_question_id: int
    path: pathlib.Path
    has_problem_md: bool
    has_review_md: bool
    solution_files: tuple[str, ...]


def scan(problems_root: pathlib.Path) -> list[SourceProblem]:
    """Every `<number>_<slug>/` directory, sorted by directory name.

    `legacy_question_id` is the questionId the old pipeline named the
    directory after. It is recorded for traceability and for the old→new
    number table in the verification report — never as a problem number.
    """
    found: list[SourceProblem] = []
    for entry in sorted(problems_root.iterdir()):
        if not entry.is_dir():
            continue
        match = _DIR_NAME.match(entry.name)
        if match is None:
            # A user's own directory living alongside the migrated problems
            # (保留、不读、不删、不显示 -- preserved, not read, not deleted,
            # not displayed). Skip it; leave it on disk untouched.
            continue
        found.append(
            SourceProblem(
                old_dir=entry.name,
                slug=match.group(2),
                legacy_question_id=int(match.group(1)),
                path=entry,
                has_problem_md=(entry / "problem.md").is_file(),
                has_review_md=(entry / "review.md").is_file(),
                solution_files=tuple(
                    sorted(
                        (p.name for p in entry.glob("solution_*") if p.is_file()),
                        key=_solution_sort_key,
                    )
                ),
            )
        )
    return found
