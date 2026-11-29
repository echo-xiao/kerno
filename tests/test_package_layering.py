"""Dependencies inside lc_review flow downstream only.

The package is four stages of one pipeline: sources reads, build turns what was
read into reviewable material, collect pulls new work in and regenerates what
changed, exports writes the results out. migrate is a sibling that reads
through sources and is not part of the nightly run.

Grouping modules into those directories only means something if the edges
between them point one way. This is checked rather than documented because the
edge that prompted the split -- problem_source.technique_map() reaching up into
build/elements_render for a table reader -- was invisible while every module
sat flat in one directory, and a single `from ..build import x` in a sources/
module puts it straight back.
"""
from __future__ import annotations

import ast
import pathlib

import pytest

PACKAGE = pathlib.Path(__file__).resolve().parent.parent / "lc_review"

# Position in the pipeline. A module may import from its own stage or any
# stage below it, never above. migrate sits at the end next to exports: it
# consumes the same readers and nothing in the nightly pipeline imports it.
STAGE = {
    "sources": 0,
    "build": 1,
    "collect": 2,
    "exports": 3,
    "migrate": 3,
}

# Always importable from anywhere: they are the shared bottom, not a stage.
SHARED = {"paths", "config"}


def _subpackages() -> list[str]:
    return sorted(
        d.name
        for d in PACKAGE.iterdir()
        if d.is_dir() and (d / "__init__.py").exists()
    )


def _sibling_imports(path: pathlib.Path) -> set[str]:
    """Which sibling subpackages this file imports, from its `..` imports.

    `from .. import paths` names no subpackage and contributes nothing;
    `from ..sources.technique_tags import x` and `from ..build import y` both
    contribute the first component after the dots.
    """
    tree = ast.parse(path.read_text(encoding="utf-8"))
    found: set[str] = set()
    for node in ast.walk(tree):
        if not isinstance(node, ast.ImportFrom) or node.level != 2:
            continue
        if node.module:
            found.add(node.module.split(".")[0])
        else:
            # `from .. import a, b` -- the names are modules at package root.
            found.update(alias.name for alias in node.names)
    return found - SHARED


def test_every_subpackage_has_a_declared_stage():
    """A new subpackage must be placed in the pipeline, not skip the check.

    Without this, adding lc_review/whatever/ would simply not be looked at by
    the test below, which would pass while saying nothing about it.
    """
    undeclared = sorted(set(_subpackages()) - set(STAGE))
    assert not undeclared, (
        f"subpackage(s) with no entry in STAGE: {undeclared} -- add them to "
        f"the pipeline order so their imports are checked"
    )


@pytest.mark.parametrize("pkg", sorted(STAGE))
def test_no_module_imports_a_later_stage(pkg: str):
    directory = PACKAGE / pkg
    if not directory.is_dir():
        pytest.skip(f"{pkg}/ does not exist")

    violations: list[str] = []
    for path in sorted(directory.glob("*.py")):
        for target in _sibling_imports(path):
            if target not in STAGE:
                violations.append(
                    f"{path.relative_to(PACKAGE.parent)} imports {target!r}, "
                    f"which is not a pipeline stage"
                )
            elif STAGE[target] > STAGE[pkg]:
                violations.append(
                    f"{path.relative_to(PACKAGE.parent)} imports "
                    f"{target}/ (stage {STAGE[target]}) from {pkg}/ "
                    f"(stage {STAGE[pkg]}) -- that edge points upstream"
                )
    assert not violations, "\n".join(violations)


def test_sources_depends_on_nothing_else():
    """The readers are the bottom of the pipeline and must stay there.

    Covered by the parametrized test above as well, but spelled out because
    this is the specific edge that was broken: load_map lived in build/ while
    being read from sources/, build/ and both exporters.
    """
    for path in sorted((PACKAGE / "sources").glob("*.py")):
        assert not _sibling_imports(path), (
            f"{path.relative_to(PACKAGE.parent)} imports "
            f"{sorted(_sibling_imports(path))} -- sources/ reads, it does not "
            f"depend on later stages"
        )
