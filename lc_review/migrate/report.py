"""The verification report. A deliverable, not a log.

§2.8 asks it to answer four things, and the shape here is one section per
question:

  1. where each of the 414 problems went, with the totals adding up
  2. whether the carried files are byte-for-byte identical
  3. whether two problems claim the same frontend id
  4. the full old→new number table, for spot-checking by hand

The fourth exists because this migration's whole point is that the old numbers
were wrong. A reviewer has to be able to check a few by hand.

A fifth question is not in §2.8 but came out of an earlier review: does the
output tree contain a directory no source problem produced? write_problem()
(emit.py) creates the directory for the problem it is given and never removes
any other, so if a problem's number changes between two runs into the same
output tree -- exactly what a late correction to the frontend-id lookup would
cause -- the old NNNN-slug/ directory stays behind, complete with its own
meta.json, review.md and code files. Nothing else notices it: the writer
never looks at other directories, and this report otherwise only walks the
*source* tree asking "where did each problem go", which has nothing to say
about an extra directory in the output. So stray_directories() walks the
output side instead, and the rule for anything it finds there is the data-flow
spec's rule for anything unrecognised: 保留、不读、不删、不显示 -- preserved,
not read, not deleted, not displayed. This report never deletes anything; it
only names what it found so a human can decide.
"""
from __future__ import annotations

import collections
import dataclasses
import pathlib
import re


@dataclasses.dataclass(frozen=True)
class Outcome:
    old_dir: str
    new_dir: str | None
    frontend_id: int | None
    status: str  # "migrated" | "unresolved"
    prompt_status: str  # "written" | "failed:<reason>" | "absent"
    # C1: the actual `promptOrigin` value read from the output tree's
    # meta.json, independent of `prompt_status` above. `prompt_status`
    # answers "does prompt.md exist" by looking at disk; `prompt_origin`
    # answers a different question -- "what does meta.json itself claim" --
    # and the whole point of `prompt_origin_mismatches()` below is that these
    # two can disagree (a re-emit wipes the second but not the first).
    # Defaults to None so every existing caller that builds an Outcome
    # without this field keeps working; `None` here reads as "not read /
    # not applicable" for unresolved problems and must not be confused with
    # a genuine `promptOrigin: null` on a migrated one -- callers that care
    # about the distinction pass `prompt_status` too, which is what the
    # mismatch check actually keys off of.
    prompt_origin: str | None = None


def collide(outcomes: list[Outcome]) -> dict[int, list[str]]:
    """Frontend ids claimed by more than one problem.

    §8.2 requires duplicate numbers to be surfaced rather than quietly merged.
    """
    seen: dict[int, list[str]] = collections.defaultdict(list)
    for outcome in outcomes:
        if outcome.frontend_id is not None:
            seen[outcome.frontend_id].append(outcome.old_dir)
    return {fid: dirs for fid, dirs in sorted(seen.items()) if len(dirs) > 1}


def fidelity(
    outcomes: list[Outcome],
    problems_root: pathlib.Path,
    out_root: pathlib.Path,
) -> tuple[list[str], int]:
    """Every carried file, compared byte-for-byte against its source.

    The carried files are the only irreplaceable thing in this migration — 336
    hand-written review.md and 1137 code files. Everything else can be
    regenerated from content.json and the id map.

    Returns `(mismatches, compared)`. I3: outcomes with `new_dir is None`
    (unresolved problems) are skipped above -- their files were never copied,
    so there is nothing to compare -- which means the loop below silently
    compares fewer files than the source totals whenever any problem is
    unresolved. `compared` is the caller's only way to know that happened;
    without it, render() can print a source total next to a checkmark that
    describes a comparison smaller than the number sitting right next to it.
    """
    mismatches: list[str] = []
    compared = 0
    for outcome in outcomes:
        if outcome.new_dir is None:
            continue
        src = problems_root / outcome.old_dir
        dst = out_root / "problems" / outcome.new_dir
        carried = [p for p in sorted(src.iterdir()) if p.is_file()]
        for source_file in carried:
            if source_file.name != "review.md" and not source_file.name.startswith("solution_"):
                continue  # not carried by design — see emit.py
            compared += 1
            target = dst / source_file.name
            if not target.is_file():
                mismatches.append(f"{outcome.old_dir}/{source_file.name} (missing in output)")
            elif target.read_bytes() != source_file.read_bytes():
                mismatches.append(f"{outcome.old_dir}/{source_file.name}")
    return mismatches, compared


def prompt_origin_mismatches(outcomes: list[Outcome]) -> list[str]:
    """C1's second line of defence: catches the defect even if disk alone would not.

    `prompt_status == "written"` is derived purely from whether prompt.md
    exists on disk -- the exact signal that a destructive re-emit does NOT
    disturb (emit.py never touches prompt.md), so the old "已写入 N" tally
    kept reading clean after a re-emit wiped every promptOrigin. This checks
    the other signal instead: `promptOrigin` as actually recorded in the
    output tree's meta.json. The two must agree -- a statement exists if and
    only if its origin is recorded -- and when they do not, that disagreement
    is exactly what a second `migrate-emit --apply` produces.
    """
    mismatches: list[str] = []
    for outcome in outcomes:
        if outcome.status != "migrated":
            continue
        has_prompt_file = outcome.prompt_status == "written"
        has_origin = outcome.prompt_origin is not None
        if has_prompt_file != has_origin:
            mismatches.append(
                f"{outcome.old_dir} — prompt.md"
                f"{'存在' if has_prompt_file else '不存在'}，"
                f"但 meta.json 的 promptOrigin = {outcome.prompt_origin!r}"
            )
    return mismatches


# The shape emit.new_dir_name() produces: zero-padded-to-at-least-4 id, dash,
# slug. Longer ids are not truncated there, so the digit run has a floor (4),
# not a fixed width -- a directory named 10046-foo must still read as the
# write_problem shape.
#
# M3: a floor on digit count is NOT enough by itself. "2026-todo" (a user's
# own folder, e.g. a todo list for the year) has a 4-digit run followed by
# "-" and a slug-looking remainder -- it satisfies this shape exactly, and a
# shape-only test would call it a stale migration leftover needing manual
# confirmation, the opposite of the neutral "not ours" treatment a foreign
# directory is supposed to get. So stray_directories() below does not decide
# stale-vs-foreign from the regex alone: the remainder after the first "-"
# must ALSO match a slug this migration actually produced for some other
# number (known_slugs), which "2026-todo"'s "todo" essentially never will.
_NEW_DIR_NAME = re.compile(r"^(\d{4,})-(.+)$")


def stray_directories(
    outcomes: list[Outcome], out_root: pathlib.Path
) -> tuple[list[str], list[str]]:
    """Output directories under problems/ that no outcome claims.

    Returns `(stale_duplicates, foreign_directories)`. Split in two because
    they call for different reactions from the human reading the report:

      - a name matching `<digits>-<slug>` AND whose slug is one this
        migration actually produced for some other number (`known_slugs`) is
        a probable leftover from an earlier run that numbered this problem
        differently -- a stale duplicate, worth a look before anyone deletes
        it by hand.
      - anything else was not put there by this migration at all. It is the
        user's own, reported neutrally, same as inventory.scan() leaves a
        same-shaped directory in Problems/ alone. M3: shape alone is not
        enough here -- "2026-todo" matches `<digits>-<slug>` too, and without
        the known-slug check it would be misreported as a stale leftover
        needing manual confirmation instead of the neutral "not ours".

    Never deletes, moves, or even opens either kind. Listing the name is the
    whole job; the decision belongs to the human.
    """
    problems_dir = out_root / "problems"
    if not problems_dir.is_dir():
        return [], []
    known_new_dirs = {o.new_dir for o in outcomes if o.new_dir is not None}
    known_slugs: set[str] = set()
    for o in outcomes:
        if o.new_dir is None:
            continue
        match = _NEW_DIR_NAME.match(o.new_dir)
        if match:
            known_slugs.add(match.group(2))
    stale: list[str] = []
    foreign: list[str] = []
    for entry in sorted(problems_dir.iterdir()):
        if not entry.is_dir() or entry.name in known_new_dirs:
            continue
        match = _NEW_DIR_NAME.match(entry.name)
        if match and match.group(2) in known_slugs:
            stale.append(entry.name)
        else:
            foreign.append(entry.name)
    return stale, foreign


def render(
    outcomes: list[Outcome],
    collisions: dict[int, list[str]],
    mismatches: list[str],
    counts: dict[str, int],
    stray: tuple[list[str], list[str]] | None = None,
    compared_files: int | None = None,
    prompt_origin_mismatches: list[str] | None = None,
    failures_corrupt: bool = False,
    superseded: list[tuple[str, str]] | None = None,
) -> str:
    migrated = [o for o in outcomes if o.status == "migrated"]
    unresolved = [o for o in outcomes if o.status == "unresolved"]
    # Anything whose status is neither "migrated" nor "unresolved" belongs to
    # no section of this report -- it would otherwise vanish silently while
    # the totals checkmark below kept comparing against len(outcomes), which
    # still counted it. Name it loudly instead of just failing a number.
    unaccounted = [o for o in outcomes if o.status not in ("migrated", "unresolved")]
    prompt_failed = [o for o in migrated if o.prompt_status.startswith("failed:")]
    prompt_written = [o for o in migrated if o.prompt_status == "written"]
    # Everything else: no prompt.md and no recorded reason. Counted and named
    # rather than folded into either bucket, because "we found no failures" and
    # "we have no failure data" are different claims and a report that renders
    # them identically is the one failure mode this module exists to prevent.
    prompt_absent = [
        o
        for o in migrated
        if o.prompt_status != "written" and not o.prompt_status.startswith("failed:")
    ]
    # `stray` distinguishes "the check was never run" (None) from "the check
    # ran and found nothing" ((), ()) -- a caller that forgets to call
    # stray_directories() must not render the same ✅ as one that did.
    stale_dirs, foreign_dirs = (None, None) if stray is None else stray

    lines = ["# 迁移校验报告", ""]
    if failures_corrupt:
        # M1: put where a reader sees it before anything else -- this is the
        # fact that changes how to read "无记录" below (it means "the record
        # exists and could not be read", not "there is no record file").
        lines += [
            "⚠️ **`migration-prompt-failures.json` 存在但解析失败**"
            "（不是没有记录，是记录本身读不出来——下面「无记录」的说明按这个前提读）。",
            "",
        ]
    lines += [
        "## 1. 总数对账",
        "",
        f"源仓库 **{counts['source_problems']} 道题**：",
        "",
        f"- 迁移成功 {len(migrated)}",
        f"- 题号未解析 {len(unresolved)}（**不在输出里**）",
        "",
    ]
    accounted = len(migrated) + len(unresolved)
    # ✅ requires migrated+unresolved to agree with BOTH len(outcomes) and
    # source_problems -- not just the latter. Comparing only the latter is
    # exactly the bug: an Outcome with any other status disappears from both
    # lists above, and len(outcomes) == source_problems could still hold.
    totals_ok = accounted == len(outcomes) == counts["source_problems"]
    lines += [
        f"总数 {len(migrated)} + {len(unresolved)} = {accounted}"
        f"{'  ✅ 对上' if totals_ok else '  ❌ 对不上'}",
        "",
    ]
    if unaccounted:
        lines += [
            f"**❌ {len(unaccounted)} 条记录既不是「迁移成功」也不是「题号未解析」，"
            "从上面两类统计里都消失了：**",
            "",
        ]
        lines += [f"- `{o.old_dir}` — status=`{o.status}`" for o in unaccounted]
        lines.append("")
    lines += [
        "题意层：",
        "",
        f"- 已写入 {len(prompt_written)}",
        f"- 题意生成失败 {len(prompt_failed)}（留空态，不写坏文件）",
        f"- 无记录 {len(prompt_absent)}"
        + (
            (
                "（既没有 `prompt.md`，失败清单里也没有原因——**不等于没有失败**，"
                "是这一项没有数据。题意尚未生成，或 `migration-prompt-failures.json` "
                + ("存在但解析失败（见上方 ⚠️）" if failures_corrupt else "不在")
                + "）"
            )
            if prompt_absent
            else ""
        ),
        f"总数 {len(prompt_written)} + {len(prompt_failed)} + {len(prompt_absent)}"
        f" = {len(migrated)}"
        f"{'  ✅ 对上' if len(prompt_written) + len(prompt_failed) + len(prompt_absent) == len(migrated) else '  ❌ 对不上'}",
        "",
    ]
    # C1: a second signal, independent of the disk-only "已写入" tally above.
    # `prompt_origin_mismatches` distinguishes "the check was never run"
    # (None) from "it ran and found nothing" ([]) -- same reasoning as
    # `stray` below. A caller that forgets to compute it must not get the
    # same ✅ as one that did, because the whole point of this check is to
    # catch what the disk-only tally above structurally cannot.
    if prompt_origin_mismatches is None:
        lines.append("⚠️ 未执行 promptOrigin 与 prompt.md 一致性检查。")
    elif prompt_origin_mismatches:
        lines.append(
            f"**❌ {len(prompt_origin_mismatches)} 处 `promptOrigin` 与 `prompt.md` "
            "是否存在不一致**（典型成因：对已跑过 migrate-prompts 的输出目录重跑了一次 "
            "`migrate-emit --apply`）："
        )
        lines.append("")
        lines += [f"- {m}" for m in prompt_origin_mismatches]
    else:
        lines.append("✅ `promptOrigin` 与 `prompt.md` 是否存在，逐题一致。")
    lines += [
        "",
        "## 2. 内容保真",
        "",
        f"源仓库 {counts['review_md']} 份 `review.md` + {counts['solution_files']} 个 `solution_*`。",
        "",
    ]
    total_carried = counts["review_md"] + counts["solution_files"]
    if mismatches:
        lines += [f"**❌ {len(mismatches)} 处逐字节不一致：**", ""]
        lines += [f"- `{m}`" for m in mismatches]
    elif compared_files is None:
        # I3: do not print a bare ✅ that describes a comparison that was
        # never run -- same "None means not executed" rule as `stray` below.
        lines.append("⚠️ 未计算实际比对的文件数，无法确认是否逐字节一致。")
    elif compared_files == total_carried:
        lines.append(f"✅ 全部逐字节一致（{compared_files} 个文件，全部比对）。")
    else:
        # I3: the real defect this guards against -- an unresolved problem's
        # review.md/solution_* are never copied, so fidelity() never compares
        # them, and a checkmark naming only the source total would read
        # clean about files it never looked at.
        lines.append(
            f"✅ 已比对的 {compared_files} 个文件逐字节一致——"
            f"但源仓库总数是 {total_carried}，少了 {total_carried - compared_files} 个："
            "题号未解析的问题，其文件没有进入输出，因此没有被比对。"
        )
    lines += ["", "## 3. 题号撞号", ""]
    if collisions:
        lines.append("**❌ 有题号被多道题占用：**")
        lines.append("")
        for fid, dirs in collisions.items():
            lines.append(f"- 前端题号 `{fid}`：{', '.join(f'`{d}`' for d in dirs)}")
    else:
        lines.append("✅ 没有撞号。")

    # M2: sections 4 and 5 are always present and numbered consecutively,
    # even when empty -- a report whose section numbers jump 3, 5, 6 because
    # an empty §4 was omitted invites the question "where did 4 go", and the
    # answer ("it's empty") belongs on the page, not inferred from its
    # absence.
    lines += ["", "## 4. 题号未解析（需人工决定）", ""]
    if unresolved:
        lines += [f"- `{o.old_dir}`" for o in unresolved]
    else:
        lines.append("✅ 全部题号都解析成功，没有需要人工决定的。")
    lines += ["", "## 5. 题意生成失败", ""]
    if prompt_failed:
        lines += [f"- `{o.old_dir}` — {o.prompt_status.removeprefix('failed:')}" for o in prompt_failed]
    else:
        # Says 「没有处于失败状态的题」, not 「没有记录到题意生成失败」. The
        # latter was false whenever a recorded failure had since been
        # superseded: `prompt_status` is disk-first, so writing a prompt.md by
        # hand flips the problem to "written" and empties this section while
        # migration-prompt-failures.json still holds its record. The old
        # wording then claimed nothing was on record about a record this
        # report had just read. What is true without qualification is the
        # current state: no problem is in a failed state right now.
        lines.append(
            "✅ 没有处于失败状态的题（若题意尚未生成，见第 1 节「无记录」，"
            "那是没有数据，不是这里的「没有失败」）。"
        )
    # Superseded records are additional detail, not a precondition for the
    # section: `None` means the caller did not supply them, and section 5's
    # primary claim above is true either way. So unlike `stray`, None does
    # not render as "not executed" -- there is no false-clean to prevent,
    # because removing the over-claim already fixed the only untrue sentence.
    if superseded:
        lines += [
            "",
            f"ℹ️ 失败记录里有 {len(superseded)} 条已被后来写入的 `prompt.md` 覆盖。"
            "它们不在上面的失败列表里（磁盘优先：文件存在就算「写了」），"
            "但记录仍在 `migration-prompt-failures.json` 中，列在这里以免"
            "本节读起来像「从来没失败过」：",
        ]
        lines += [f"- `{old_dir}` — 原因 {reason}" for old_dir, reason in superseded]

    lines += ["", "## 6. 输出目录里无人认领的目录", ""]
    if stale_dirs is None:
        lines.append("⚠️ 未执行无人认领目录检查。")
    elif stale_dirs or foreign_dirs:
        if stale_dirs:
            lines.append(
                f"**⚠️ {len(stale_dirs)} 个疑似上一次迁移留下的旧目录**"
                "（题号后来变了，旧目录没人删，原样保留，需人工确认）："
            )
            lines.append("")
            lines += [f"- `{d}`" for d in stale_dirs]
            lines.append("")
        if foreign_dirs:
            lines.append(f"{len(foreign_dirs)} 个不是迁移产生的目录，当作用户自己的内容原样保留：")
            lines.append("")
            lines += [f"- `{d}`" for d in foreign_dirs]
    else:
        lines.append("✅ 没有无人认领的目录。")

    lines += [
        "",
        "## 7. 新旧题号全量对照",
        "",
        "整个迁移的前提就是旧题号是错的，所以这张表全量列出，供抽查。",
        "",
        "| 旧目录 | 新目录 | 前端题号 |",
        "|---|---|---|",
    ]
    for outcome in sorted(outcomes, key=lambda o: o.old_dir):
        lines.append(
            f"| `{outcome.old_dir}` | "
            f"{f'`{outcome.new_dir}`' if outcome.new_dir else '—'} | "
            f"{outcome.frontend_id if outcome.frontend_id is not None else '—'} |"
        )
    return "\n".join(lines) + "\n"
