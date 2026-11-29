"""Generate prompt.md — the statement layer — from the legacy problem.md.

Why generate at all, and why problem.md does not travel: iOS is read-only and
offline, so unlike the side panel it cannot fall back to the real LeetCode
page. If problem.md stays behind and prompt.md is empty, the phone never knows
what a problem asks. And the statement layer wants a short restatement anyway —
the originals are 1647 bytes of raw HTML at the median, slower to read than
LeetCode itself.

So problem.md is the input, used once, and not carried: the new repo then holds
no verbatim LeetCode statement at all, which makes §2 structural rather than a
matter of discipline.

Cost, since §14 step 4 asks for authorization before spending: 414 problems,
~420K input tokens and ~166K output, at claude-opus-5's $5/$25 per MTok, halved
by the Batches API — about $3. estimate_input_tokens() measures the input half
with count_tokens rather than trusting that arithmetic.

No prompt caching: the only shared prefix is the ~300-token instruction, below
claude-opus-5's 512-token minimum, so a cache_control marker would silently not
cache. The bulk of each request is a statement no other request shares.
"""
from __future__ import annotations

import json
import pathlib
import re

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
MAX_CHARS = 400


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


def validate(text: str) -> str:
    """Return the cleaned draft, or raise. A rejected draft means no file.

    §2.6: 生成失败或输出可疑的题，prompt.md 不写，进失败清单. The reading chain
    already has a proper empty state for a missing layer (§6.1's dashed box);
    a paragraph of HTML debris is strictly worse than that.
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
    if len(cleaned) > MAX_CHARS:
        raise BadDraft("too-long")
    return cleaned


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
    drafts: dict[str, str], out_root: pathlib.Path, dir_for: dict[str, str]
) -> tuple[int, dict[str, str]]:
    """Write prompt.md and flip promptOrigin, for the problems that succeeded.

    `dir_for` maps old directory name → new directory name, so this does not
    have to re-derive the numbering.

    `meta.json` is read and parsed *before* anything is written. If it is
    missing or unparseable, that problem is skipped — its directory is left
    untouched, no `prompt.md` is written, and the failure is recorded — rather
    than writing `prompt.md` first and risking a half-applied problem (a draft
    on disk whose `promptOrigin` was never flipped) if the `meta.json` step
    then fails. One bad `meta.json` skips only that problem; it does not abort
    the rest of the sorted loop.

    Returns `(written_count, skipped)`, where `skipped` maps old directory
    name → reason, so the caller can report what did not make it rather than
    losing that information in a bare count.
    """
    written = 0
    skipped: dict[str, str] = {}
    for old_dir, body in sorted(drafts.items()):
        target = out_root / "problems" / dir_for[old_dir]
        meta_path = target / "meta.json"
        try:
            payload = json.loads(meta_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            skipped[old_dir] = f"meta-json-unreadable:{exc}"
            continue
        payload["promptOrigin"] = "migrated-draft"
        (target / "prompt.md").write_text(body.rstrip() + "\n", encoding="utf-8")
        meta_path.write_text(dump_json(payload), encoding="utf-8")
        written += 1
    return written, skipped
