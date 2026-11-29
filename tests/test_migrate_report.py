import pathlib

from lc_review.migrate import report


def out(old, new, fid, status="migrated", prompt_status="written"):
    return report.Outcome(
        old_dir=old, new_dir=new, frontend_id=fid, status=status, prompt_status=prompt_status
    )


def test_collide_reports_two_problems_claiming_one_number():
    # §8.2 wants duplicate numbers surfaced, not silently merged.
    outcomes = [
        out("1046_a", "1004-a", 1004),
        out("9999_b", "1004-b", 1004),
        out("0104_c", "0104-c", 104),
    ]
    assert report.collide(outcomes) == {1004: ["1046_a", "9999_b"]}


def test_collide_ignores_unresolved_problems():
    outcomes = [out("x_a", None, None, status="unresolved", prompt_status="absent")]
    assert report.collide(outcomes) == {}


def test_fidelity_flags_a_byte_difference(tmp_path):
    src = tmp_path / "Problems" / "1046_a"
    dst = tmp_path / "out" / "problems" / "1004-a"
    src.mkdir(parents=True)
    dst.mkdir(parents=True)
    (src / "review.md").write_text("original", encoding="utf-8")
    (dst / "review.md").write_text("tampered", encoding="utf-8")
    (src / "solution_1.py").write_text("same", encoding="utf-8")
    (dst / "solution_1.py").write_text("same", encoding="utf-8")

    mismatches = report.fidelity(
        [out("1046_a", "1004-a", 1004)], tmp_path / "Problems", tmp_path / "out"
    )
    assert mismatches == ["1046_a/review.md"]


def test_fidelity_flags_a_file_that_never_arrived(tmp_path):
    src = tmp_path / "Problems" / "1046_a"
    dst = tmp_path / "out" / "problems" / "1004-a"
    src.mkdir(parents=True)
    dst.mkdir(parents=True)
    (src / "solution_1.py").write_text("code", encoding="utf-8")

    mismatches = report.fidelity(
        [out("1046_a", "1004-a", 1004)], tmp_path / "Problems", tmp_path / "out"
    )
    assert mismatches == ["1046_a/solution_1.py (missing in output)"]


def test_render_makes_the_totals_add_up():
    outcomes = [
        out("1046_a", "1004-a", 1004),
        out("0104_c", "0104-c", 104, prompt_status="failed:html"),
        out("x_d", None, None, status="unresolved", prompt_status="absent"),
    ]
    text = report.render(
        outcomes,
        collisions={},
        mismatches=[],
        counts={"source_problems": 3, "review_md": 2, "solution_files": 5},
    )
    assert "3 道题" in text
    assert "迁移成功 2" in text
    assert "题号未解析 1" in text
    assert "题意生成失败 1" in text
    # The old→new table is in the report in full, for spot-checking by hand.
    assert "1046_a" in text and "1004-a" in text
    # And the one fact that is easiest to get wrong and worst to get wrong.
    assert "x_d" in text


def test_render_shouts_when_a_collision_exists():
    text = report.render(
        [out("1046_a", "1004-a", 1004), out("9999_b", "1004-b", 1004)],
        collisions={1004: ["1046_a", "9999_b"]},
        mismatches=[],
        counts={"source_problems": 2, "review_md": 0, "solution_files": 0},
    )
    assert "撞号" in text
    assert "1004" in text


# --- Not in the brief: stale-output-directory detection (carried over from an
# earlier review). write_problem() never removes a directory, so a problem
# whose number changes between two runs leaves its old NNNN-slug/ directory
# behind, invisible to everything else because the report otherwise only
# walks the *source* tree. §8's rule for anything unrecognised applies:
# 保留、不读、不删、不显示 -- reported, never deleted.


def test_stray_directories_separates_stale_duplicates_from_user_dirs(tmp_path):
    out_root = tmp_path / "out"
    problems = out_root / "problems"
    problems.mkdir(parents=True)
    (problems / "1004-max-consecutive-ones-iii").mkdir()  # claimed, current
    (problems / "1046-max-consecutive-ones-iii").mkdir()  # NNNN-slug, unclaimed: stale
    (problems / "my-notes").mkdir()  # not NNNN-slug: the user's own

    outcomes = [out("1046_max-consecutive-ones-iii", "1004-max-consecutive-ones-iii", 1004)]
    stale, foreign = report.stray_directories(outcomes, out_root)

    assert stale == ["1046-max-consecutive-ones-iii"]
    assert foreign == ["my-notes"]
    # Reported, never touched.
    assert (problems / "1046-max-consecutive-ones-iii").is_dir()
    assert (problems / "my-notes").is_dir()


def test_stray_directories_empty_when_output_matches_sources(tmp_path):
    out_root = tmp_path / "out"
    problems = out_root / "problems"
    problems.mkdir(parents=True)
    (problems / "1004-a").mkdir()

    outcomes = [out("1046_a", "1004-a", 1004)]
    assert report.stray_directories(outcomes, out_root) == ([], [])


def test_stray_directories_handles_missing_problems_dir(tmp_path):
    assert report.stray_directories([], tmp_path / "out") == ([], [])


def test_render_names_stale_duplicates_and_user_directories_separately():
    text = report.render(
        [out("1046_a", "1004-a", 1004)],
        collisions={},
        mismatches=[],
        counts={"source_problems": 1, "review_md": 0, "solution_files": 0},
        stray=(["1046-a"], ["my-notes"]),
    )
    assert "1046-a" in text
    assert "my-notes" in text
