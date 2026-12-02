"""Every relative import in lc_review resolves, including the lazy ones inside functions.

The lazy imports only run when their command does, so a wrong one (sync_new
imported ``.leetcode_api`` from collect/ for three days) passes every other test.
"""

import ast
import importlib
from pathlib import Path

PKG = Path(__file__).resolve().parent.parent / "lc_review"


def _relative_imports():
    for path in PKG.rglob("*.py"):
        parts = path.relative_to(PKG.parent).with_suffix("").parts
        module = ".".join(parts)
        package = module.removesuffix(".__init__") if path.name == "__init__.py" else module.rsplit(".", 1)[0]
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(node, ast.ImportFrom) and node.level:
                base = importlib.util.resolve_name("." * node.level + (node.module or ""), package)
                for alias in node.names:
                    yield path, base, alias.name


def test_every_relative_import_resolves():
    broken = []
    for path, base, name in _relative_imports():
        try:
            importlib.import_module(f"{base}.{name}")
            continue
        except ModuleNotFoundError:
            pass
        try:
            getattr(importlib.import_module(base), name)
        except (ModuleNotFoundError, AttributeError) as e:
            broken.append(f"{path.relative_to(PKG.parent)}: {base}.{name} ({e})")
    assert not broken, "\n".join(broken)
