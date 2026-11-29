#!/usr/bin/env python3
"""Assert the reading chain is three layers, in every file that is allowed to say so.

Run from the repo root. Exit 0 = clean, 1 = findings printed.

This is a regression check, not a one-off: `pseudocode` is easy to reintroduce by
copy-paste, and three of the `四层` mentions in these files are about something
else entirely (the type scale, and the iOS layering) — a global replace would
break them silently.
"""
from __future__ import annotations

import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent

ZH_MOCK = ROOT / "docs/design/leet-jounry-ui.html"
EN_MOCK = ROOT / "docs/design/leet-jounry-ui.en.html"
ARCH = ROOT / "docs/2026-11-16-leet-jounry-architecture-spec.md"
FLOW = ROOT / "docs/2026-11-17-kerno-data-flow-and-contracts.md"
DESIGN_SYSTEM = ROOT / "docs/2026-11-17-kerno-design-system.md"
PROBLEMS = ROOT / "Problems"

# The design system is the one file in this set that must not change at all.
# Its single `四层` is about the type scale (有多少 → 是什么 → 内容 → 附注).
DESIGN_SYSTEM_SHA = "db6e0d17d1742178e5b42e9d0c47f69cda9443d9368108b3215d21a8ffc74349"

# The English mock is a downstream build of the Chinese one and is synced at
# decision boundaries, not per change — so it is still on four layers on
# purpose. Reported on every run so the gap stays visible; delete this entry
# when the English mock is brought across and the assertion starts applying.
DEFERRED = {EN_MOCK: "English mock still on four layers — synced separately"}

# Occurrences of 伪代码 that are allowed to stay, because they describe the PAST
# rather than the current reading chain. Renaming a historical note to satisfy a
# substring check does not rename a layer — it falsifies the record of what was
# removed. Each entry is the exact permitted substring plus why it is permitted.
ALLOWED = {
    ZH_MOCK: [
        (
            "原先是「第 1 层伪代码 / 第 2 层题解」两级",
            "history of a removed two-level reveal; that layer really was 伪代码",
        ),
    ],
}


def _ci_count(haystack: str, needle: str) -> int:
    """Case-insensitive substring count.

    I7: the English mock carries 7 `Pseudocode` (capital P) alongside 4
    `伪代码` (Chinese has no case, so this only changes anything for the
    English needle). A case-sensitive `text.count("pseudocode")` misses all
    7 of them outright. Today that is masked -- EN_MOCK is in DEFERRED, and
    the Chinese needle alone is enough to flag it there -- but the DEFERRED
    comment's own instruction is to delete that entry once the English mock
    is brought across, and at that exact moment this check would start
    comparing the normal, case-sensitive way and pass clean on a file still
    carrying 7 `Pseudocode` chips. Matching case-insensitively here closes
    that gap now, rather than leaving it for whoever deletes the entry to
    rediscover.
    """
    return haystack.lower().count(needle.lower())


def _ci_contains(haystack: str, needle: str) -> bool:
    return needle.lower() in haystack.lower()


def findings() -> tuple[list[str], list[str], list[str]]:
    out: list[str] = []
    deferred: list[str] = []
    allowed: list[str] = []

    # 0. The design system must be byte-identical. This is a structural change,
    #    not a visual one — not one number moves.
    import hashlib

    actual = hashlib.sha256(DESIGN_SYSTEM.read_bytes()).hexdigest()
    if DESIGN_SYSTEM_SHA and actual != DESIGN_SYSTEM_SHA:
        out.append(
            f"{DESIGN_SYSTEM.relative_to(ROOT)}: changed (sha {actual[:12]}…, "
            f"expected {DESIGN_SYSTEM_SHA[:12]}…) — this file must not change"
        )

    # 1. No pseudocode as a reading layer or a share layer, anywhere — except
    #    paths in DEFERRED, which are known and reported separately so the
    #    gap stays visible instead of silently dropping out of the check, and
    #    occurrences accounted for by ALLOWED, which describe the past rather
    #    than the current reading chain and are also reported separately.
    for path in (ZH_MOCK, EN_MOCK, ARCH, FLOW):
        text = path.read_text(encoding="utf-8")

        if path in DEFERRED:
            for needle in ("伪代码", "pseudocode"):
                if _ci_contains(text, needle):
                    deferred.append(f"{path.relative_to(ROOT)}: {DEFERRED[path]}")
                    break
            continue

        # Resolve each allowed entry for this path: it must still be present
        # in the file, or the exemption has gone stale and is itself a defect.
        allowed_occurrences: list[tuple[str, int]] = []
        for allowed_str, why in ALLOWED.get(path, []):
            occ = text.count(allowed_str)
            if occ == 0:
                out.append(
                    f"{path.relative_to(ROOT)}: allowlist entry no longer "
                    f"present: {allowed_str!r} ({why})"
                )
            else:
                allowed.append(f"{path.relative_to(ROOT)}: {allowed_str!r} — {why}")
            allowed_occurrences.append((allowed_str, occ))

        for needle in ("伪代码", "pseudocode"):
            n = _ci_count(text, needle)
            if n == 0:
                continue
            accounted = sum(
                _ci_count(allowed_str, needle) * occ
                for allowed_str, occ in allowed_occurrences
            )
            remaining = n - accounted
            if remaining > 0:
                out.append(
                    f"{path.relative_to(ROOT)}: still mentions {needle!r} ({remaining}x)"
                )

    # 2. The three false positives must survive. A global replace kills these.
    survivors = [
        (DESIGN_SYSTEM, "四层：**有多少 → 是什么 →", "type-scale hierarchy"),
        (ZH_MOCK, "四层：有多少 → 是什么 → 内容 → 附注", "type-scale hierarchy"),
        (FLOW, "拆成四层", "iOS layering (SyncClient/ContentStore/ReadModel/NotificationScheduler)"),
        (FLOW, "iOS 拆成 SyncClient / ContentStore / ReadModel / NotificationScheduler 四层", "D8"),
    ]
    for path, needle, why in survivors:
        if needle not in path.read_text(encoding="utf-8"):
            out.append(
                f"{path.relative_to(ROOT)}: lost the {why} mention — "
                f"this one was never about the reading chain: {needle!r}"
            )

    # 3. The data-flow doc cites the mock by anchor string. That doc replaced line
    #    numbers with anchors precisely so a stale reference would be findable:
    #    "搜得到就是对的，搜不到就是真的被删了". So the anchor has to still be there.
    flow_text = FLOW.read_text(encoding="utf-8")
    mock_text = ZH_MOCK.read_text(encoding="utf-8")
    for anchor in ("三层全展开",):
        if anchor not in flow_text:
            out.append(f"{FLOW.relative_to(ROOT)}: no longer cites the anchor {anchor!r}")
        if anchor not in mock_text:
            out.append(f"{ZH_MOCK.relative_to(ROOT)}: anchor {anchor!r} not found — the citation dangles")

    # 4. Source repo untouched: every pseudocode.md still on disk.
    n = len(list(PROBLEMS.glob("*/pseudocode.md")))
    if n != 414:
        out.append(f"Problems/: expected 414 pseudocode.md, found {n} — the source repo is read-only")

    return out, deferred, allowed


def main() -> int:
    problems, deferred, allowed = findings()
    if not problems:
        print("three-layer check: clean")
    else:
        print(f"three-layer check: {len(problems)} finding(s)")
        for p in problems:
            print(f"  - {p}")
    if deferred:
        print("deferred:")
        for d in deferred:
            print(f"  - {d}")
    if allowed:
        print("allowed exceptions:")
        for a in allowed:
            print(f"  - {a}")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
