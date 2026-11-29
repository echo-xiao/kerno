"""Produce prompt.md — the statement layer — from the legacy problem.md.

**Default path (2026-11-28 decision): local extraction, no API call, no cost.**
`build_local_draft()` takes the problem statement straight from
`lc_review/problem_source.py`'s `statement_of(folder, limit=None)` — already
trusted, production code that feeds `app/content.json` today. It strips HTML,
cuts at the `## 题目描述` marker, trims at the constraints boundary, and caps on
a line boundary. The result is validated through the same `validate()` used by
the Batch path, unchanged: a statement that fails validation gets no
`prompt.md` and goes in the skipped mapping, exactly like a rejected AI draft.
This is why `promptOrigin` is written here as `"leetcode-statement"` rather
than the AI-provenance value below — the text is LeetCode's own, de-HTML'd,
not a restatement. See the architecture spec §14 for the consequence this
knowingly accepts (the new repo now holds LeetCode's statement text) and what
protects the no-redistribution constraint instead (the repo is private; share
cards attribute the source).

**Batch path (kept, not default): paid AI restatement.** `build_request()` /
`submit()` / `collect()` below talk to the Anthropic Batches API to generate a
short *restatement* of each `problem.md`, for when the owner wants that for an
individual problem later. It is fully implemented, reviewed and covered by its
own tests; deleting it to avoid unused code would be the worse trade than
leaving it reachable but off by default. `lc_review/migrate/cli.py` only takes
this path when asked explicitly (`--batch` or `--batch-id`).

Cost of the batch path, since §14 step 4 asks for authorization before
spending: 414 problems, ~420K input tokens and ~166K output, at
claude-opus-5's $5/$25 per MTok, halved by the Batches API — about $3.
estimate_input_tokens() measures the input half with count_tokens rather than
trusting that arithmetic. The local path makes no network call at all, so none
of this applies to it.

No prompt caching on the batch path: the only shared prefix is the ~300-token
instruction, below claude-opus-5's 512-token minimum, so a cache_control marker
would silently not cache. The bulk of each request is a statement no other
request shares.
"""
from __future__ import annotations

import json
import pathlib
import re

from ..sources import problem_source
from . import inventory
from .emit import dump_json

MODEL = "claude-opus-5"
MAX_TOKENS = 2000

SYSTEM = """你在把 LeetCode 的原始题面改写成一段「自己复述的题意」，供作者本人在手机上快速回忆这道题在问什么。

要求：
- 2–4 句中文，连成一段，不分段、不加标题、不用任何 Markdown 语法。
- 说清输入、输出，以及约束里真正影响解法的那部分；省略示例、图片、无关的边界数值。
- 用自己的话说，不逐字抄原文。
- 不要输出任何 HTML 标签，也不要输出任何内部或系统 XML 标签。
- 只输出这段话本身：不要前言、不要解释、不要引号。"""

# The letter must follow `<`/`</` with no whitespace, so ordinary prose like
# "i < j" or "nums[i] < target" (a `<` immediately before a Latin variable
# name, but with a space in between) is never mistaken for a tag. HTML
# comments and the handful of entities LeetCode's source HTML actually uses
# are caught alongside real tags, since a model restating that source can
# carry either kind of debris through verbatim.
_HTML = re.compile(r"</?[A-Za-z]|<!--|&(?:lt|gt|amp|quot|#\d+);")

# ATX heading (`#`..`######`) anywhere in the text, not just at the start —
# re.MULTILINE makes `^` match after any newline too.
_MARKDOWN_ATX_HEADING = re.compile(r"^[ \t]*#{1,6}[ \t]", re.MULTILINE)
# Setext heading: a line that is *only* `=`/`-` characters, immediately
# following a non-empty text line. Checked line-by-line (not a single regex)
# so a bare divider line with no preceding text — or with only a blank line
# before it — is never mistaken for a heading underline.
_SETEXT_UNDERLINE = re.compile(r"^[ \t]*(?:=+|-+)[ \t]*$")


def _has_markdown_heading(text: str) -> bool:
    if _MARKDOWN_ATX_HEADING.search(text):
        return True
    lines = text.split("\n")
    for i in range(1, len(lines)):
        if _SETEXT_UNDERLINE.match(lines[i]) and lines[i - 1].strip():
            return True
    return False


# 20: the instruction asks for 2-4 Chinese sentences, so a real draft runs
# roughly 40-200 characters. A floor of 20 is far below that and never fires
# on a genuine restatement; it only catches a response that is not a
# statement at all (a single word or fragment, e.g. "太短").
MIN_CHARS = 20

# Two upper bounds, because the two paths have different failure modes and a
# single number cannot serve both. Do not "unify" these.
#
# MAX_CHARS guards the Batch path, where the model is asked for 2-4 sentences
# and a long answer means generation ran away. 400 is far above a correct
# answer, so it only fires on a genuine failure.
#
# MAX_CHARS_LOCAL guards the local path, where there is nothing to run away:
# the length is whatever LeetCode wrote, already stripped of its constraints
# tail by statement_of's TRIM_RE. Measured across all 414 problems the longest
# is 1689 characters and the median 379 — so 400 would reject 184 of them (44%)
# for being the length they legitimately are, and a cap set for a generated
# restatement would be rejecting real statements. Length is not a problem the
# data layer has to solve here: the reading chain clamps a long statement to
# two lines with a Show More control (§6.3 — 收的单位是段落，不是卡片), so this
# bound exists only to catch true absurdity, e.g. a page of markup that
# statement_of failed to strip.
#
# Where 4000 comes from, since a round number invites the question: the
# longest real statement is 1689 and the longest raw problem.md on disk is
# 7897 bytes. So 4000 sits above every real statement with room to spare and
# below a whole unstripped file — it catches the failure it is for (extraction
# broke and we got markup) without ever firing on the data it guards.
MAX_CHARS = 400
MAX_CHARS_LOCAL = 4000

# This module's own call sites write exactly two of the four declared
# `promptOrigin` values: `_run_prompts_local` passes ORIGIN_LEETCODE_STATEMENT,
# `_run_prompts_batch` passes ORIGIN_MIGRATED_DRAFT. The other two values in
# the full contract — `None` ("no prompt.md yet", never written here since
# write_drafts() only runs for drafts that exist) and `"user"` (set once a
# human edits prompt.md, never by this migration) — belong to this module's
# domain only by omission. See `lc_review/migrate/meta.py` and architecture
# spec §8 for the full, declared four-value contract this is a subset of.
ORIGIN_LEETCODE_STATEMENT = "leetcode-statement"
ORIGIN_MIGRATED_DRAFT = "migrated-draft"


class BadDraft(Exception):
    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def build_request(problem: inventory.SourceProblem) -> dict:
    """One Batch request. `custom_id` is the OLD directory name.

    Batch results come back in any order, so they have to be keyed rather than
    positional — and the old directory name is the one identifier that is
    stable across the renumbering happening in the same migration.
    """
    statement = (problem.path / "problem.md").read_text(encoding="utf-8")
    return {
        "custom_id": problem.old_dir,
        "params": {
            "model": MODEL,
            "max_tokens": MAX_TOKENS,
            "system": SYSTEM,
            # Restating a statement needs no reasoning, so effort is low. But
            # thinking stays adaptive: it is on by default on this model, and
            # disabling it is the setting that leaks <thinking> tags into the
            # visible response. max_tokens caps thinking and text together,
            # which is why it is 2000 for a three-sentence answer.
            "thinking": {"type": "adaptive"},
            "output_config": {"effort": "low"},
            "messages": [{"role": "user", "content": statement}],
        },
    }


def validate(text: str, *, max_chars: int = MAX_CHARS) -> str:
    """Return the cleaned draft, or raise. A rejected draft means no file.

    §2.6: 生成失败或输出可疑的题，prompt.md 不写，进失败清单. The reading chain
    already has a proper empty state for a missing layer (§6.1's dashed box);
    a paragraph of HTML debris is strictly worse than that.

    `max_chars` defaults to the Batch path's ceiling so that path and its tests
    are unaffected; the local path passes `MAX_CHARS_LOCAL`. See the comment on
    those two constants for why one number cannot serve both. Every other
    rejection reason — empty, html, markdown, too-short — is shared: those
    catch genuine garbage regardless of where the text came from.

    A review asked whether a defaulted keyword is the right shape here, since a
    caller that forgets it silently gets the Batch ceiling. It is, and for one
    reason worth recording: **the default is the stricter of the two.** A
    forgetful caller therefore rejects too much, and everything it rejects is
    named in the skip mapping the caller reports — visible, countable, and
    recoverable by passing the right ceiling. The failure direction that would
    justify a required parameter is the opposite one: silently accepting text
    that should have been rejected and writing it to disk. That cannot happen
    by omission here.
    """
    cleaned = text.strip().strip('"').strip("“”").strip()
    if not cleaned:
        raise BadDraft("empty")
    if _HTML.search(cleaned):
        raise BadDraft("html")
    if _has_markdown_heading(cleaned):
        raise BadDraft("markdown")
    if len(cleaned) < MIN_CHARS:
        raise BadDraft("too-short")
    if len(cleaned) > max_chars:
        raise BadDraft("too-long")
    return cleaned


def build_local_draft(problem: inventory.SourceProblem) -> str:
    """The statement layer, straight from `problem.md` — no API call.

    `statement_of(folder, limit=None)` is trusted, already-shipping code (it
    feeds `app/content.json`): HTML stripped, cut at `## 题目描述`, trimmed at
    the constraints boundary, capped on a line boundary. Passing it through
    the unchanged `validate()` below means a statement that would make a bad
    `prompt.md` — too short, too long, still carrying HTML or a heading —
    gets none at all, the same rule the Batch path lives under. Raises
    `BadDraft` on rejection; the caller (`collect_local`) is the one that
    turns that into a skip reason instead of an exception.
    """
    text = problem_source.statement_of(problem.path, limit=None)
    return validate(text, max_chars=MAX_CHARS_LOCAL)


def collect_local(
    problems: list[inventory.SourceProblem],
) -> tuple[dict[str, str], dict[str, str]]:
    """Local equivalent of `collect()`: no batch, no network, no custom_id.

    Same `(old_dir → draft, old_dir → failure reason)` shape as the Batch
    path's `collect()`, so `write_drafts()` and the CLI's reporting treat the
    two paths identically downstream.
    """
    drafts: dict[str, str] = {}
    failures: dict[str, str] = {}
    for problem in problems:
        try:
            drafts[problem.old_dir] = build_local_draft(problem)
        except BadDraft as bad:
            failures[problem.old_dir] = bad.reason
    return drafts, failures


def estimate_input_tokens(client, problems: list[inventory.SourceProblem]) -> int:
    """Measure, don't guess. count_tokens, never a byte-ratio or tiktoken."""
    total = 0
    for problem in problems:
        request = build_request(problem)["params"]
        total += client.messages.count_tokens(
            model=MODEL,
            system=request["system"],
            messages=request["messages"],
        ).input_tokens
    return total


def submit(client, problems: list[inventory.SourceProblem]) -> str:
    from anthropic.types.message_create_params import MessageCreateParamsNonStreaming
    from anthropic.types.messages.batch_create_params import Request

    batch = client.messages.batches.create(
        requests=[
            Request(
                custom_id=request["custom_id"],
                params=MessageCreateParamsNonStreaming(**request["params"]),
            )
            for request in (build_request(p) for p in problems)
        ]
    )
    return batch.id


def _error_category(result_result, kind: str) -> str:
    """The real error category, not the outer `ErrorResponse.type` constant.

    The SDK nests two levels deep: `MessageBatchErroredResult.error` is an
    `ErrorResponse`, whose own `.type` is always the literal string "error" —
    it is `ErrorResponse.error.type` (invalid_request_error, rate_limit_error,
    billing_error, ...) that actually says what went wrong. Reading the outer
    level collapses all nine categories into one useless string.

    Defensive by design: an unexpected shape (missing attribute, `None`)
    degrades to `kind` rather than raising, so a results loop over hundreds of
    entries never dies on one odd error payload.
    """
    error_response = getattr(result_result, "error", None)
    error_object = getattr(error_response, "error", None)
    category = getattr(error_object, "type", None)
    return category if category is not None else kind


def collect(
    client, batch_id: str, expected_ids: set[str] | None = None
) -> tuple[dict[str, str], dict[str, str]]:
    """`(old_dir → draft, old_dir → failure reason)`.

    Keyed by `custom_id` throughout — results arrive in any order, so position
    means nothing.

    `expected_ids`, when supplied, is the full set of `custom_id`s submitted
    in the batch. Without it, a `custom_id` that was submitted but never shows
    up in the results iterator simply vanishes — no entry in `drafts` or
    `failures` — and downstream that reads identically to a draft that was
    correctly rejected. With it, a missing id is recorded as a `"no-result"`
    failure, and a result bearing an id that was never submitted (the key
    space has drifted) is recorded too, rather than silently accepted.
    """
    drafts: dict[str, str] = {}
    failures: dict[str, str] = {}
    seen: set[str] = set()
    for result in client.messages.batches.results(batch_id):
        seen.add(result.custom_id)
        if expected_ids is not None and result.custom_id not in expected_ids:
            failures[result.custom_id] = "unexpected-id"
            continue
        kind = result.result.type
        if kind != "succeeded":
            detail = _error_category(result.result, kind)
            failures[result.custom_id] = f"{kind}:{detail}"
            continue
        text = "".join(
            block.text for block in result.result.message.content if block.type == "text"
        )
        try:
            drafts[result.custom_id] = validate(text)
        except BadDraft as bad:
            failures[result.custom_id] = bad.reason
    if expected_ids is not None:
        for missing_id in sorted(expected_ids - seen):
            failures[missing_id] = "no-result"
    return drafts, failures


def write_drafts(
    drafts: dict[str, str],
    out_root: pathlib.Path,
    dir_for: dict[str, str],
    origin: str,
) -> tuple[int, dict[str, str]]:
    """Write prompt.md and set promptOrigin, for the problems that succeeded.

    `origin` is the exact `promptOrigin` value to write — required, not
    defaulted, because the caller (local or Batch path) is the only one who
    knows which it produced. The declared contract (architecture spec §8,
    `lc_review/migrate/meta.py`) has four values: `None` (no `prompt.md`),
    `"leetcode-statement"` (this migration's default — LeetCode's statement,
    de-HTML'd), `"migrated-draft"` (a model's restatement, from the Batch path
    this module keeps reachable), and `"user"` (written by the user, never
    produced by this module). All four, not three: this docstring said three
    while the Batch path below passed a fourth, in the same paragraph that
    said the caller must pass its own value — the fifth instance on this
    branch of a claim outliving its code, and the first one found by a
    deliberate sweep rather than by a reviewer noticing. If you change the
    value set, this docstring, `meta.py`'s, architecture spec §8's table, and
    the data-flow spec's `getContent` union all state it — all four move
    together or they start disagreeing again.

    `dir_for` maps old directory name → new directory name, so this does not
    have to re-derive the numbering.

    `meta.json` is read and parsed *before* anything is written. If it is
    missing or unparseable, that problem is skipped — its directory is left
    untouched, no `prompt.md` is written, and the failure is recorded — rather
    than writing `prompt.md` first and risking a half-applied problem (a draft
    on disk whose `promptOrigin` was never flipped) if the `meta.json` step
    then fails. One bad `meta.json` skips only that problem; it does not abort
    the rest of the sorted loop.

    I2: the same tolerance applies to `old_dir` not being in `dir_for` at
    all — a problem whose slug never resolved to a frontend id. `dir_for`
    and the drafts fed in here come from two different filters (see
    cli.py), so this can and does happen on a real run. That problem is
    skipped with reason `"unresolved"`, not a `KeyError` that would abort
    the loop and, with it, the only record of which problems made it.

    Returns `(written_count, skipped)`, where `skipped` maps old directory
    name → reason, so the caller can report what did not make it rather than
    losing that information in a bare count.
    """
    written = 0
    skipped: dict[str, str] = {}
    for old_dir, body in sorted(drafts.items()):
        # I2: `dir_for` and the `problems` fed into this module's collectors
        # are built from two different domains -- `dir_for` only has an
        # entry for a problem whose slug resolved to a frontend id (see
        # cli.py's `_new_dir_mapping`), while `collect_local`/`collect` run
        # over every problem that has a `problem.md`, resolved or not.
        # `run_emit` already tolerates this gap by design ("unresolved
        # (excluded from output)"); indexing `dir_for[old_dir]` here instead
        # of checking first made this module disagree with that one -- one
        # unresolved old_dir would KeyError mid-loop, abort before
        # migration-prompt-failures.json is written, and lose every draft
        # not yet written in the same call. Recording it as a skip, the same
        # mechanism already used for an unreadable meta.json just below,
        # keeps the loop total and keeps the two modules' tolerance for this
        # condition consistent.
        new_dir = dir_for.get(old_dir)
        if new_dir is None:
            skipped[old_dir] = "unresolved"
            continue
        target = out_root / "problems" / new_dir
        meta_path = target / "meta.json"
        try:
            payload = json.loads(meta_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            skipped[old_dir] = f"meta-json-unreadable:{exc}"
            continue
        payload["promptOrigin"] = origin
        (target / "prompt.md").write_text(body.rstrip() + "\n", encoding="utf-8")
        meta_path.write_text(dump_json(payload), encoding="utf-8")
        written += 1
    return written, skipped
