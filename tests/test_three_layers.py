"""Assert the reading chain is three layers, in every file that is allowed to say so.

Moved here from scripts/check_three_layers.py, which had no caller at all — not
`sync_daily.sh`, not pytest — so a regression could only be caught by someone
remembering to run it by hand. The invariant needs to hold in both directions:
`pseudocode` is easy to reintroduce by copy-paste, and three of the `四层`
mentions in these files are about something else entirely (the type scale, and
the iOS layering), so a global replace breaks those silently.

Two checks from the script are deliberately not carried across:

- The sha256 pin on the design-system doc. That was scoped to the one branch
  where "not one number moves" was the claim. As a standing test it would fail
  on the next legitimate edit to that doc while asserting nothing the
  type-scale survivor below doesn't already assert.
- The `== 414` count of pseudocode.md. See
  `test_every_problem_keeps_its_pseudocode_md` — a frozen count fails the day
  problem 415 lands, which is the opposite of what it was protecting.
"""
from __future__ import annotations

from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent

ZH_MOCK = ROOT / "docs/design/leet-jounry-ui.html"
EN_MOCK = ROOT / "docs/design/leet-jounry-ui.en.html"
ARCH = ROOT / "docs/2026-11-16-leet-jounry-architecture-spec.md"
FLOW = ROOT / "docs/2026-11-17-kerno-data-flow-and-contracts.md"
DESIGN_SYSTEM = ROOT / "docs/2026-11-17-kerno-design-system.md"
PROBLEMS = ROOT / "Problems"

NEEDLES = ("伪代码", "pseudocode")

# The English mock is a downstream build of the Chinese one and is synced at
# decision boundaries, not per change — so it is still on four layers on
# purpose. Skipped rather than dropped from the parametrization, so the gap
# stays visible under `pytest -rs` instead of vanishing from the file; delete
# this entry when the English mock is brought across and the assertion starts
# applying.
DEFERRED = {EN_MOCK: "English mock still on four layers — synced separately"}

# Occurrences of 伪代码 that are allowed to stay, because they describe the PAST
# rather than the current reading chain. Renaming a historical note to satisfy a
# substring check does not rename a layer — it falsifies the record of what was
# removed. Each entry is the exact permitted substring plus why it is permitted.
ALLOWED: dict[Path, list[tuple[str, str]]] = {
    ZH_MOCK: [
        (
            "原先是「第 1 层伪代码 / 第 2 层题解」两级",
            "history of a removed two-level reveal; that layer really was 伪代码",
        ),
    ],
}

# The three false positives that a global replace would kill. Each one was never
# about the reading chain.
SURVIVORS = [
    (DESIGN_SYSTEM, "四层：**有多少 → 是什么 →", "type-scale hierarchy"),
    (ZH_MOCK, "四层：有多少 → 是什么 → 内容 → 附注", "type-scale hierarchy"),
    (
        FLOW,
        "拆成四层",
        "iOS layering (SyncClient/ContentStore/ReadModel/NotificationScheduler)",
    ),
    (
        FLOW,
        "iOS 拆成 SyncClient / ContentStore / ReadModel / NotificationScheduler 四层",
        "D8",
    ),
]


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


@pytest.mark.parametrize(
    "path", [ZH_MOCK, EN_MOCK, ARCH, FLOW], ids=lambda p: p.name
)
def test_no_pseudocode_as_a_reading_layer(path: Path):
    if path in DEFERRED:
        pytest.skip(DEFERRED[path])

    text = path.read_text(encoding="utf-8")
    for needle in NEEDLES:
        total = _ci_count(text, needle)
        # Subtract the occurrences that sit inside an allowlisted substring:
        # each entry contributes (needles per entry x times the entry appears).
        accounted = sum(
            _ci_count(allowed, needle) * text.count(allowed)
            for allowed, _why in ALLOWED.get(path, [])
        )
        remaining = total - accounted
        assert remaining == 0, (
            f"{path.relative_to(ROOT)}: still mentions {needle!r} "
            f"{remaining}x outside the allowlist"
        )


@pytest.mark.parametrize(
    "path,allowed,why",
    [(p, a, w) for p, entries in ALLOWED.items() for a, w in entries],
    ids=[f"{p.name}-{i}" for p, entries in ALLOWED.items() for i, _ in enumerate(entries)],
)
def test_allowlist_entries_are_still_present(path: Path, allowed: str, why: str):
    """A stale exemption is itself a defect: it silently widens the check.

    If the permitted substring has been reworded, the exemption no longer
    matches it but still subtracts nothing — and the reworded text is then
    counted as a real finding, or worse, a differently-worded reintroduction
    slips in under cover of an entry nobody re-read.
    """
    text = path.read_text(encoding="utf-8")
    assert allowed in text, (
        f"{path.relative_to(ROOT)}: allowlist entry no longer present: "
        f"{allowed!r} ({why})"
    )


@pytest.mark.parametrize(
    "path,needle,why",
    SURVIVORS,
    ids=[f"{p.name}-{w}" for p, _n, w in SURVIVORS],
)
def test_the_false_positives_survive(path: Path, needle: str, why: str):
    assert needle in path.read_text(encoding="utf-8"), (
        f"{path.relative_to(ROOT)}: lost the {why} mention — this one was "
        f"never about the reading chain: {needle!r}"
    )


def test_the_data_flow_citation_does_not_dangle():
    """The data-flow doc cites the mock by anchor string, not line number.

    That was the point of using anchors: 搜得到就是对的,搜不到就是真的被删了.
    So both ends have to still be there, or the citation is a dead link that
    reads like a live one.
    """
    flow_text = FLOW.read_text(encoding="utf-8")
    mock_text = ZH_MOCK.read_text(encoding="utf-8")
    for anchor in ("三层全展开",):
        assert anchor in flow_text, (
            f"{FLOW.relative_to(ROOT)}: no longer cites the anchor {anchor!r}"
        )
        assert anchor in mock_text, (
            f"{ZH_MOCK.relative_to(ROOT)}: anchor {anchor!r} not found — "
            f"the citation in {FLOW.name} dangles"
        )


def test_every_problem_keeps_its_pseudocode_md():
    """Problems/ is read-only to the migration: nothing may be deleted from it.

    Compared as a set against the problem folders rather than against a frozen
    count — the script this replaced pinned `== 414`, which would have started
    failing the day problem 415 landed, i.e. on a perfectly good week. The real
    invariant is that no existing problem loses its pseudocode.md, and that one
    holds no matter how far the library grows.
    """
    folders = sorted(p for p in PROBLEMS.iterdir() if p.is_dir())
    assert folders, f"{PROBLEMS.relative_to(ROOT)}: no problem folders found"

    missing = [p.name for p in folders if not (p / "pseudocode.md").exists()]
    assert not missing, (
        f"pseudocode.md missing from {len(missing)} of {len(folders)} "
        f"problem(s): {missing[:5]}"
    )
