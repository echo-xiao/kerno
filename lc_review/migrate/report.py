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
) -> list[str]:
    """Every carried file, compared byte-for-byte against its source.

    The carried files are the only irreplaceable thing in this migration — 336
    hand-written review.md and 1137 code files. Everything else can be
    regenerated from content.json and the id map.
    """
    mismatches: list[str] = []
    for outcome in outcomes:
        if outcome.new_dir is None:
            continue
        src = problems_root / outcome.old_dir
        dst = out_root / "problems" / outcome.new_dir
        carried = [p for p in sorted(src.iterdir()) if p.is_file()]
        for source_file in carried:
            if source_file.name != "review.md" and not source_file.name.startswith("solution_"):
                continue  # not carried by design — see emit.py
            target = dst / source_file.name
            if not target.is_file():
                mismatches.append(f"{outcome.old_dir}/{source_file.name} (missing in output)")
            elif target.read_bytes() != source_file.read_bytes():
                mismatches.append(f"{outcome.old_dir}/{source_file.name}")
    return mismatches


# The shape emit.new_dir_name() produces: zero-padded-to-4 id, dash, slug.
# Longer ids are not truncated there, so this matches any digit run, not just
# four -- a directory named 10046-foo must still read as the write_problem
# shape, not fall through to "the user's own" by accident of width.
_NEW_DIR_NAME = re.compile(r"^\d+-.+$")


def stray_directories(
    outcomes: list[Outcome], out_root: pathlib.Path
) -> tuple[list[str], list[str]]:
    """Output directories under problems/ that no outcome claims.

    Returns `(stale_duplicates, foreign_directories)`. Split in two because
    they call for different reactions from the human reading the report:

      - a name matching `<digits>-<slug>` is the shape write_problem() uses.
        One that matches no outcome.new_dir is a probable leftover from an
        earlier run that numbered this problem differently -- a stale
        duplicate, worth a look before anyone deletes it by hand.
      - anything else was not put there by this migration at all. It is the
        user's own, reported neutrally, same as inventory.scan() leaves a
        same-shaped directory in Problems/ alone.

    Never deletes, moves, or even opens either kind. Listing the name is the
    whole job; the decision belongs to the human.
    """
    problems_dir = out_root / "problems"
    if not problems_dir.is_dir():
        return [], []
    known_new_dirs = {o.new_dir for o in outcomes if o.new_dir is not None}
    stale: list[str] = []
    foreign: list[str] = []
    for entry in sorted(problems_dir.iterdir()):
        if not entry.is_dir() or entry.name in known_new_dirs:
            continue
        if _NEW_DIR_NAME.match(entry.name):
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

    lines = [
        "# 迁移校验报告",
        "",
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
            "（既没有 `prompt.md`，失败清单里也没有原因——**不等于没有失败**，"
            "是这一项没有数据。题意尚未生成，或 `migration-prompt-failures.json` 不在）"
            if prompt_absent
            else ""
        ),
        f"总数 {len(prompt_written)} + {len(prompt_failed)} + {len(prompt_absent)}"
        f" = {len(migrated)}"
        f"{'  ✅ 对上' if len(prompt_written) + len(prompt_failed) + len(prompt_absent) == len(migrated) else '  ❌ 对不上'}",
        "",
        "## 2. 内容保真",
        "",
        f"源仓库 {counts['review_md']} 份 `review.md` + {counts['solution_files']} 个 `solution_*`。",
        "",
    ]
    if mismatches:
        lines += [f"**❌ {len(mismatches)} 处逐字节不一致：**", ""]
        lines += [f"- `{m}`" for m in mismatches]
    else:
        lines.append("✅ 全部逐字节一致。")
    lines += ["", "## 3. 题号撞号", ""]
    if collisions:
        lines.append("**❌ 有题号被多道题占用：**")
        lines.append("")
        for fid, dirs in collisions.items():
            lines.append(f"- 前端题号 `{fid}`：{', '.join(f'`{d}`' for d in dirs)}")
    else:
        lines.append("✅ 没有撞号。")

    if unresolved:
        lines += ["", "## 4. 题号未解析（需人工决定）", ""]
        lines += [f"- `{o.old_dir}`" for o in unresolved]
    if prompt_failed:
        lines += ["", "## 5. 题意生成失败", ""]
        lines += [f"- `{o.old_dir}` — {o.prompt_status.removeprefix('failed:')}" for o in prompt_failed]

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
