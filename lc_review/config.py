"""One place that knows where the secrets come from and what they are called.

Three modules each had their own answer before this existed:

- notion_api parsed .env with a hand-rolled reader.
- elements_build parsed it again with a *second* hand-rolled reader that
  looked only for CLAUDE_TOKEN and re-exported it into the environment as
  ANTHROPIC_API_KEY, because it constructs `anthropic.Anthropic()` with no
  arguments and lets the SDK pick the key up.
- leetcode_api called `dotenv.load_dotenv()` and then `os.getenv`.

So the same Claude key had two names depending on which module you entered
through, and whether .env had been read at all depended on import order.

`.env` is gitignored; nothing read here belongs in version control.
"""
from __future__ import annotations

import os

from .paths import ENV

# .env is read on first use and cached: the file does not change inside a run,
# and the daily pipeline calls through here once per problem.
_cache: dict[str, str] | None = None


def load_env(*, refresh: bool = False) -> dict[str, str]:
    """Parse the repo .env into a dict. Missing file is not an error."""
    global _cache
    if _cache is not None and not refresh:
        return _cache

    env: dict[str, str] = {}
    if ENV.exists():
        for line in ENV.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith(("#", ";")) or "=" not in line:
                continue
            key, value = line.split("=", 1)
            env[key.strip()] = value.strip().strip('"').strip("'")

    _cache = env
    return env


def get(name: str, default: str | None = None) -> str | None:
    """A real environment variable wins over .env, so a one-off override works."""
    return os.environ.get(name) or load_env().get(name) or default


def require(name: str, hint: str) -> str:
    value = get(name)
    if not value:
        raise RuntimeError(f"{name} not set. {hint}")
    return value


def notion_token() -> str:
    return require(
        "NOTION_TOKEN",
        "Create an internal integration, share the databases with it, and put "
        "the secret in .env.",
    )


def claude_key() -> str | None:
    """The Claude key, under either of the two names it has gone by.

    CLAUDE_TOKEN is what .env actually holds. ANTHROPIC_API_KEY is what the
    SDK reads when constructed with no arguments, and is accepted here too so
    that an exported key keeps working without editing .env.
    """
    return get("CLAUDE_TOKEN") or get("ANTHROPIC_API_KEY")


def export_claude_key() -> str | None:
    """Put the key where a no-argument `anthropic.Anthropic()` will find it.

    Returns the key, or None if there is none to export -- callers decide
    whether a missing key is fatal, because for some of them it is not.
    """
    key = claude_key()
    if key:
        os.environ["ANTHROPIC_API_KEY"] = key
    return key


def leetcode_cookies() -> tuple[str | None, str | None]:
    """(LEETCODE_SESSION, csrftoken) for the authenticated GraphQL calls.

    Returned rather than raised on absence: leetcode_api sets these on a
    module-level requests.Session at import time, and importing it must not
    fail on a machine that only ever runs the offline exporters.
    """
    return get("LEETCODE_SESSION"), get("LEETCODE_CSRFTOKEN")
