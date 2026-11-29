"""Build one meta.json dict per problem. Pure — no IO except load_sources().

Field sources, one per line, because every one of them has a wrong-looking
alternative sitting right next to it:

  problemId        the slug→frontend-id map. NOT the directory number and NOT
                   content.json's `number` — both of those are questionId.
  title            content.json's title with its (wrong) number prefix removed.
  difficulty       content.json
  techniques[]     content.json's `technique`, a single hand-curated category
                   per problem (not LeetCode topicTags), wrapped in a list.
  companies        null. There is no company data locally, and null (unknown)
                   is a different fact from [] (known to be none).
  firstAcceptedAt  Problems/_first_ac.json — not content.json's firstSolvedAt,
                   which is derived from it. content.json is itself a §2 exit
                   item; a derived bundle is not the source of a fact.
  lastAcceptedAt   Problems/_ac_times.json, same reasoning.
  schedule         the waiting pool, with no due date and no invented history.
  solutions[]      file name as-is, lang from the extension, submissionId null.

`promptOrigin` (2026-11-28 decision — a declared contract, not a dead field):
written `None` here at build() time, because no `prompt.md` has been produced
yet for a problem that only just got a `meta.json`. `prompts.py` is what sets
it for real, to one of exactly four values, once a `prompt.md` exists or is
rewritten:

  null                   no prompt.md — the reading chain renders its empty
                          state (§6.1's dashed "not written yet" box)
  "leetcode-statement"   LeetCode's statement, de-HTML'd — what
                          prompts.build_local_draft()/write_drafts() produce,
                          the default migration path (architecture spec §14)
  "migrated-draft"       an AI-generated restatement, from the Batch path that
                          this migration keeps reachable but does not use by
                          default. Listed because it is a real fourth origin,
                          not a synonym for the one above: a generated
                          paraphrase is neither LeetCode's words nor the
                          user's, so a consumer must be able to tell it apart.
  "user"                 written or rewritten by the user — never produced
                          by this migration; set once a human edits prompt.md

Consumers: the reading chain (Chrome panel, iOS) renders identically
regardless of origin — the reader is the user, who gains nothing from an
attribution on their own screen. The single-problem share card's statement
layer stays locked/mandatory regardless of origin, but shows a source
attribution line only when `promptOrigin == "leetcode-statement"`; once the
user rewrites the statement, `promptOrigin` flips to `"user"` and the
attribution disappears on its own (architecture spec §12).
"""
from __future__ import annotations

import dataclasses
import json
import pathlib
import re

from . import inventory

SCHEMA_VERSION = 1

# Reverse of the data-flow spec's §6.2 ext table, for the extensions that
# actually occur in this migration. Measured: all 1137 solution files are .py.
# An unknown extension does not get guessed — see _lang_for().
_EXT_TO_LANG = {".py": "python3"}

_NUMBER_PREFIX = re.compile(r"^\d+\.\s+")


class UnresolvedProblem(Exception):
    """The slug is not in the frontend-id table, so the problem has no number.

    Raised rather than handled, because the only available fallback — the
    directory's questionId — is the wrong number. §2.3: 查不到就隔离，不猜.
    """

    def __init__(self, slug: str, old_dir: str) -> None:
        super().__init__(f"no frontend id for slug {slug!r} (from {old_dir})")
        self.slug = slug
        self.old_dir = old_dir


@dataclasses.dataclass(frozen=True)
class Sources:
    content_by_old_dir: dict[str, dict]
    first_ac: dict[str, int]
    last_ac: dict[str, int]
    slug_to_frontend_id: dict[str, int]


def load_sources(repo_root: pathlib.Path, ids_path: pathlib.Path | None = None) -> Sources:
    from . import frontend_ids

    content = json.loads((repo_root / "app" / "content.json").read_text(encoding="utf-8"))
    problems = repo_root / "Problems"
    return Sources(
        content_by_old_dir={p["id"]: p for p in content["problems"]},
        first_ac=json.loads((problems / "_first_ac.json").read_text(encoding="utf-8")),
        last_ac=json.loads((problems / "_ac_times.json").read_text(encoding="utf-8")),
        slug_to_frontend_id=frontend_ids.load(ids_path or frontend_ids.DEFAULT_CACHE),
    )


def strip_number_prefix(title: str) -> str:
    """Drop a leading `<number>. ` and nothing else.

    Anchored on purpose: "Add 1. Then 2." is a title, not a prefixed one.
    """
    return _NUMBER_PREFIX.sub("", title, count=1)


def new_dir_name(frontend_id: int, slug: str) -> str:
    """`<zero-padded-to-4 id>-<slug>`. Longer numbers are not truncated (§8)."""
    return f"{frontend_id:04d}-{slug}"


def _lang_for(filename: str) -> str | None:
    """None means unknown, which the reader must treat as unknown.

    D2 rule 2 says an unmapped lang is stored and not guessed. Here the mapping
    runs the other way (extension → lang) and the same rule holds: return None
    rather than inventing a language from a suffix we have no entry for.
    """
    return _EXT_TO_LANG.get(pathlib.Path(filename).suffix)


def build(problem: inventory.SourceProblem, sources: Sources) -> dict:
    frontend_id = sources.slug_to_frontend_id.get(problem.slug)
    if frontend_id is None:
        raise UnresolvedProblem(problem.slug, problem.old_dir)

    content = sources.content_by_old_dir.get(problem.old_dir, {})
    raw_title = content.get("title") or problem.slug

    return {
        "schemaVersion": SCHEMA_VERSION,
        "domain": "leetcode",
        "problemId": frontend_id,
        "slug": problem.slug,
        "title": strip_number_prefix(raw_title),
        "difficulty": content.get("difficulty"),
        "techniques": [content["technique"]] if content.get("technique") else [],
        "companies": None,
        "firstAcceptedAt": sources.first_ac.get(problem.old_dir),
        "lastAcceptedAt": sources.last_ac.get(problem.old_dir),
        "promptOrigin": None,
        "solutions": [
            {
                "file": name,
                "lang": _lang_for(name),
                "submissionId": None,
                "origin": "migrated",
            }
            for name in problem.solution_files
        ],
        "schedule": {
            "method": None,
            "state": "waitingForFirstReview",
            "dueAt": None,
            "stage": None,
            "lastCompletedAt": None,
            "projectionVersion": SCHEMA_VERSION,
        },
        "migratedFrom": f"Problems/{problem.old_dir}",
    }
