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

_DIR_NAME = re.compile(r"^(\d+)_(.+)$")


@dataclasses.dataclass(frozen=True)
class SourceProblem:
    old_dir: str
    slug: str
    legacy_number: int
    path: pathlib.Path
    has_problem_md: bool
    has_review_md: bool
    solution_files: tuple[str, ...]


def scan(problems_root: pathlib.Path) -> list[SourceProblem]:
    """Every `<number>_<slug>/` directory, sorted by directory name.

    `legacy_number` is the questionId the old pipeline named the directory
    after. It is recorded for traceability and for the old→new number table in
    the verification report — never as a problem number.
    """
    found: list[SourceProblem] = []
    for entry in sorted(problems_root.iterdir()):
        if not entry.is_dir():
            continue
        match = _DIR_NAME.match(entry.name)
        if match is None:
            continue
        found.append(
            SourceProblem(
                old_dir=entry.name,
                slug=match.group(2),
                legacy_number=int(match.group(1)),
                path=entry,
                has_problem_md=(entry / "problem.md").is_file(),
                has_review_md=(entry / "review.md").is_file(),
                solution_files=tuple(
                    sorted(p.name for p in entry.glob("solution_*") if p.is_file())
                ),
            )
        )
    return found
