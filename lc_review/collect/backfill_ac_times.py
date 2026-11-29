"""Fill in the accepted-at date for problems downloaded before it was recorded.

A one-off. `sync_new` records the date for every problem from now on, taking
it out of a response it already fetches; this exists only because the 402
problems downloaded before that code existed have no date at all.

It is slow on purpose: LeetCode's list endpoint returns only ids and slugs, so
the timestamp has to be asked for one problem at a time, and the calls are
paced. Roughly five minutes for the whole library. Progress is written to disk
as it goes, so an interrupted run keeps what it got and the next run skips it.
"""

from __future__ import annotations

import re
import time

from .. import paths
from . import ac_times

REPO = paths.REPO
PROBLEMS = paths.PROBLEMS

_SLUG_RE = re.compile(r"^\d+_(.+)$")


def slug_of(folder_name: str) -> str | None:
    """`15_3sum` -> `3sum`. None for anything that is not a problem folder."""
    match = _SLUG_RE.match(folder_name)
    return match.group(1) if match else None


def pending_folders(index: dict[str, int]) -> list[str]:
    """Problem folders with no date yet, oldest problem number first.

    Sorted so an interrupted run resumes somewhere predictable rather than
    wherever the filesystem happened to list.
    """
    names = [
        d.name
        for d in PROBLEMS.iterdir()
        if d.is_dir() and slug_of(d.name) and d.name not in index
    ]
    return sorted(names, key=lambda name: int(name.split("_", 1)[0]))


def run(dry_run: bool = True, limit: int | None = None, pause: float = 0.7) -> int:
    """Ask LeetCode for each missing date. Returns how many were recorded."""
    index = ac_times.load()
    first = ac_times.load(ac_times.FIRST_PATH)
    # A problem needs another request if either date is missing. The first-pass
    # index arrived later than the last-pass one, so on the first run after
    # that change every problem is pending again -- one more five-minute
    # sweep, and then neither index needs one.
    index = {name: stamp for name, stamp in index.items() if name in first}
    pending = pending_folders(index)
    if limit:
        pending = pending[:limit]

    print(f"{len(index)} already dated | {len(pending)} to backfill"
          f"{' (dry run, no requests, no writes)' if dry_run else ''}")
    if dry_run or not pending:
        return 0

    from ..sources import leetcode_api as fetcher

    recorded = 0
    for position, folder_name in enumerate(pending, 1):
        slug = slug_of(folder_name)
        try:
            submissions = fetcher.get_all_ac_submissions(slug)
            solved_at = ac_times.latest_ac_timestamp(submissions)
            first_at = ac_times.earliest_ac_timestamp(submissions)
            if solved_at is None or first_at is None:
                print(f"  skipping {folder_name}: no accepted submissions retrieved")
                continue
            # Written every iteration rather than once at the end: five
            # minutes is long enough that an interruption is a real
            # possibility, and losing the whole run to it would be avoidable.
            ac_times.record(folder_name, solved_at)
            ac_times.record_first(folder_name, first_at)
            recorded += 1
            if position % 25 == 0 or position == len(pending):
                print(f"  backfilled {position} / {len(pending)}")
        except Exception as error:
            print(f"  ✗ {folder_name}: {error}")
        time.sleep(pause)

    print(f"backfilled {recorded}; latest-accepted index has {len(ac_times.load())}, "
          f"first-accepted index has {len(ac_times.load(ac_times.FIRST_PATH))}")
    return recorded
