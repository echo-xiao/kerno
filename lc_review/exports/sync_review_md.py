"""Write each problem's retrospective into its folder as review.md.

The retrospectives live in two Notion pages as running logs. This puts a copy
next to the code they are about, so a problem folder holds the whole picture:
statement, approach, framework slots, and what actually went wrong.

Highlights are kept. Notion's ``<span color="orange">`` does not render on
GitHub, so the marked text becomes bold — the emphasis survives in a form the
target actually displays.
"""

from __future__ import annotations

import re
from pathlib import Path

from .fupan import Retrospective, parse_easy_page, parse_medium_page
from .notion_pages import fetch_easy, fetch_medium
from .. import paths

REPO = paths.REPO
PROBLEMS = paths.PROBLEMS

SPAN_OPEN_RE = re.compile(r'<span color=\\?"[a-z_]+\\?">')
SPAN_CLOSE_RE = re.compile(r"</span>")
ESCAPE_RE = re.compile(r"\\([|\[\]<>*_`])")
# "a == b" written as prose about code. Requires an operand on both sides so a
# highlight marker (which has none) is never caught.
COMPARISON_RE = re.compile(r"[\w\]\)][\w\[\]\.\(\)]*\s*==\s*[\w\[\(\-][\w\[\]\.\(\)\-]*")


def to_markdown(body: str) -> str:
    """Notion export markup -> GitHub markdown, keeping the highlights visible.

    ``==text==`` renders as a shaded block on GitHub, which is the closest
    thing Markdown has to Notion's orange — inline colour styles are stripped
    for safety and would leave the marking invisible. Bold is emitted as well
    so the emphasis still shows in editors that do not support ``==``.
    """
    # An "==" the author typed is a comparison operator (nums[mid] == x), not
    # a highlight. Wrap those first, before "==" gains a second meaning, or
    # they pair up with the real markers and shade whole paragraphs by
    # accident.
    text = COMPARISON_RE.sub(lambda m: f"`{m.group(0).strip()}`", body)
    text = SPAN_OPEN_RE.sub("==**", text)
    text = SPAN_CLOSE_RE.sub("**==", text)
    text = ESCAPE_RE.sub(r"\1", text)
    text = re.sub(r"==\*\*\s*\*\*==", "", text)      # empty mark from adjacent spans
    text = re.sub(r"\n{3,}", "\n\n", text)
    text = text.strip()
    # A span opened in the source and never closed leaves odd markers, which
    # render literally and swallow the rest of the paragraph. Count only the
    # highlight markers themselves — a backticked "==" is a comparison the
    # author wrote and must not drag the balance off.
    while text.count("==**") > text.count("**=="):
        text = text.replace("==**", "**", 1)
    while text.count("**==") > text.count("==**"):
        text = text.replace("**==", "**", 1)
    if text.count("**") % 2:
        text = text[::-1].replace("**", "", 1)[::-1]
    return text


def folder_index() -> dict[int, Path]:
    """Problem id -> folder.

    The retrospectives number problems the way leetcode.cn does; the folders
    are named after leetcode.com ids, and for many problems the two differ
    (LC 509 fibonacci-number is folder 1013_fibonacci-number). The review tracker
    carries both — its number column is the .cn id, its code column links the
    repo folder — so it is the bridge.
    Folder-prefix matching is kept as a fallback for anything the table has
    not catalogued.
    """
    index: dict[int, Path] = {}
    if not PROBLEMS.exists():
        return index

    for path in PROBLEMS.iterdir():
        if path.is_dir():
            head = path.name.split("_", 1)[0]
            if head.isdigit():
                index.setdefault(int(head), path)

    try:
        from ..sources.notion_api import REVIEW_DB, query_all, read_number, read_url
    except Exception:
        return index
    try:
        rows = query_all(REVIEW_DB)
    except Exception as error:                       # offline or unshared: keep the fallback
        print(f"  (could not read the Notion mapping, matching by folder prefix only: {error})")
        return index

    for row in rows:
        number = read_number(row, "题号")
        code_url = read_url(row, "代码")
        if number is None or not code_url:
            continue
        folder = PROBLEMS / code_url.rstrip("/").rsplit("/", 1)[-1]
        if folder.is_dir():
            index[int(number)] = folder          # .cn id wins over prefix guess
    return index


def title_of(folder: Path) -> str:
    problem = folder / "problem.md"
    if problem.exists():
        first = problem.read_text(encoding="utf-8").splitlines()[0]
        return first.lstrip("# ").replace(" · 题目", "").strip()
    return folder.name


def render(title: str, entries: list[Retrospective]) -> str:
    """One review.md. Multiple passes over a problem are kept in order.

    No Day/topic heading: it says nothing about the problem itself, and the
    file is read while looking at this one problem's code. Several passes are
    separated by a rule instead.
    """
    bodies = [to_markdown(entry.body) for entry in entries]
    bodies = [b for b in bodies if b]
    if not bodies:
        return ""
    return f"# {title} · 复盘\n\n" + "\n\n---\n\n".join(bodies) + "\n"


def sync(dry_run: bool = True) -> tuple[int, int]:
    """Write review.md for every problem that has a retrospective.

    Returns (written, orphaned) — orphaned means a retrospective whose problem
    has no folder here, which is reported rather than dropped.
    """
    by_id: dict[int, list[Retrospective]] = {}
    for entry in parse_easy_page(fetch_easy()) + parse_medium_page(fetch_medium()):
        by_id.setdefault(entry.problem_id, []).append(entry)

    folders = folder_index()
    written = 0
    orphans: list[int] = []
    empty: list[int] = []
    for problem_id, entries in sorted(by_id.items()):
        folder = folders.get(problem_id)
        if folder is None:
            orphans.append(problem_id)
            continue
        content = render(title_of(folder), entries)
        if not content:
            empty.append(problem_id)     # heading with no body in the source
            continue
        if not dry_run:
            (folder / "review.md").write_text(content, encoding="utf-8")
        written += 1

    print(f"wrote {written} review.md files{' (dry run)' if dry_run else ''}; "
          f"{len(orphans)} retrospectives have no matching folder in the repo; "
          f"{len(empty)} entries are title-only with no body, skipped instead of creating empty files")
    if orphans:
        print("  problem ids without a folder:", ", ".join(str(i) for i in orphans[:20]),
              "..." if len(orphans) > 20 else "")
    return written, len(orphans)
