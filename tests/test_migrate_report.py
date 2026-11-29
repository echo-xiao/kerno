import dataclasses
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

    mismatches, compared = report.fidelity(
        [out("1046_a", "1004-a", 1004)], tmp_path / "Problems", tmp_path / "out"
    )
    assert mismatches == ["1046_a/review.md"]
    assert compared == 2


def test_fidelity_flags_a_file_that_never_arrived(tmp_path):
    src = tmp_path / "Problems" / "1046_a"
    dst = tmp_path / "out" / "problems" / "1004-a"
    src.mkdir(parents=True)
    dst.mkdir(parents=True)
    (src / "solution_1.py").write_text("code", encoding="utf-8")

    mismatches, compared = report.fidelity(
        [out("1046_a", "1004-a", 1004)], tmp_path / "Problems", tmp_path / "out"
    )
    assert mismatches == ["1046_a/solution_1.py (missing in output)"]
    assert compared == 1


def test_render_makes_the_totals_add_up():
    outcomes = [
        out("1046_a", "1004-a", 1004),
        out("0104_c", "0104-c", 104, prompt_status="failed:html"),
        out("x_d", None, None, status="unresolved", prompt_status="absent"),
    ]
    migrated = [o for o in outcomes if o.status == "migrated"]
    unresolved = [o for o in outcomes if o.status == "unresolved"]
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
    # This set is internally consistent (len(migrated)+len(unresolved) ==
    # len(outcomes) == source_problems), so the checkmark must read ✅.
    assert len(migrated) + len(unresolved) == len(outcomes) == 3
    assert "✅ 对上" in text
    assert "❌ 对不上" not in text


def test_render_fails_the_checkmark_when_an_outcome_belongs_to_neither_bucket():
    # §Finding 1: an Outcome whose status is neither "migrated" nor
    # "unresolved" must not be able to disappear from the totals while the
    # checkmark still reads ✅. The checkmark must compare what it displays
    # (migrated + unresolved) against both len(outcomes) and source_problems.
    outcomes = [
        out("a", "1-a", 1, status="migrated"),
        out("b", None, None, status="unresolved", prompt_status="absent"),
        out("c", None, None, status="weird-status", prompt_status="absent"),
    ]
    migrated = [o for o in outcomes if o.status == "migrated"]
    unresolved = [o for o in outcomes if o.status == "unresolved"]
    unaccounted = [o for o in outcomes if o.status not in ("migrated", "unresolved")]
    assert len(migrated) + len(unresolved) != len(outcomes)  # the gap Finding 1 is about
    assert unaccounted  # "c" is the problem that would otherwise vanish

    text = report.render(
        outcomes,
        collisions={},
        mismatches=[],
        counts={"source_problems": 3, "review_md": 0, "solution_files": 0},
    )
    # Scoped to the line this test is about. The report now carries a second,
    # independent checkmark for the statement-layer tally, and the two measure
    # different invariants — whether every source problem landed somewhere, and
    # whether every migrated problem's statement layer is accounted for. A
    # reader has to be able to tell which check failed, so a blanket "no ✅
    # anywhere" assertion would be asserting the wrong thing now. This still
    # fails if section 1's own checkmark goes green.
    totals_line = next(
        line for line in text.splitlines() if line.startswith(f"总数 {len(migrated)} +")
    )
    assert "❌ 对不上" in totals_line
    assert "✅ 对上" not in totals_line
    # The vanished problem must be named, not just imply a wrong number.
    for o in unaccounted:
        assert o.old_dir in text
        assert o.status in text


def test_render_distinguishes_no_failures_from_no_failure_data():
    """「检查没发现失败」and「这一项没有数据」must not render identically.

    A problem with no `prompt.md` and no recorded reason is not a problem that
    succeeded, and it is not one known to have failed. Folding it into either
    bucket produced a real report that printed 已写入 412 / 失败 0 against a
    source count of 414 — two problems silently in neither column.
    """
    written = out("a", "1-a", 1, status="migrated", prompt_status="written")
    failed = out("b", "2-b", 2, status="migrated", prompt_status="failed:html")
    no_record = out("c", "3-c", 3, status="migrated", prompt_status="absent")

    text = report.render(
        [written, failed, no_record],
        collisions={},
        mismatches=[],
        stray=([], []),
        counts={"source_problems": 3, "review_md": 0, "solution_files": 0},
    )

    assert "已写入 1" in text
    assert "题意生成失败 1" in text
    assert "无记录 1" in text
    # The three buckets must account for every migrated problem.
    assert "总数 1 + 1 + 1 = 3  ✅ 对上" in text
    # And "no record" must carry its own explanation rather than reading as a pass.
    assert "不等于没有失败" in text


def test_prompt_origin_mismatches_catches_prompt_md_with_no_recorded_origin():
    # C1: exactly the defect a second migrate-emit --apply produces --
    # prompt.md survives on disk (prompt_status == "written") but
    # promptOrigin was reset to None by the overwritten meta.json.
    mismatched = out("a", "1-a", 1, prompt_status="written")
    mismatched = dataclasses.replace(mismatched, prompt_origin=None)
    clean = dataclasses.replace(
        out("b", "2-b", 2, prompt_status="written"), prompt_origin="leetcode-statement"
    )
    result = report.prompt_origin_mismatches([mismatched, clean])
    assert len(result) == 1
    assert "a" in result[0]


def test_prompt_origin_mismatches_ignores_unresolved_problems():
    unresolved = out("x", None, None, status="unresolved", prompt_status="absent")
    assert report.prompt_origin_mismatches([unresolved]) == []


def test_prompt_origin_mismatches_clean_when_consistent():
    written = dataclasses.replace(
        out("a", "1-a", 1, prompt_status="written"), prompt_origin="leetcode-statement"
    )
    absent = dataclasses.replace(out("b", "2-b", 2, prompt_status="absent"), prompt_origin=None)
    assert report.prompt_origin_mismatches([written, absent]) == []


def test_render_flags_a_promptorigin_mismatch_prominently():
    mismatched = dataclasses.replace(
        out("a", "1-a", 1, prompt_status="written"), prompt_origin=None
    )
    text = report.render(
        [mismatched],
        collisions={},
        mismatches=[],
        counts={"source_problems": 1, "review_md": 0, "solution_files": 0},
        prompt_origin_mismatches=["a — prompt.md存在，但 meta.json 的 promptOrigin = None"],
    )
    assert "❌" in text
    assert "promptOrigin" in text
    assert "a — prompt.md存在" in text


def test_render_promptorigin_check_not_run_renders_as_not_run_not_clean():
    text = report.render(
        [out("a", "1-a", 1, prompt_status="written")],
        collisions={},
        mismatches=[],
        counts={"source_problems": 1, "review_md": 0, "solution_files": 0},
        # prompt_origin_mismatches omitted entirely
    )
    assert "未执行 promptOrigin" in text
    assert "✅ `promptOrigin` 与 `prompt.md`" not in text


def test_render_promptorigin_check_clean_when_supplied_and_empty():
    text = report.render(
        [out("a", "1-a", 1, prompt_status="written")],
        collisions={},
        mismatches=[],
        counts={"source_problems": 1, "review_md": 0, "solution_files": 0},
        prompt_origin_mismatches=[],
    )
    assert "✅ `promptOrigin` 与 `prompt.md`" in text


def test_render_section_2_reports_compared_count_not_just_source_total():
    # I3: on a tree with an unresolved problem, the source totals and the
    # compared count differ, and the checkmark must say so rather than
    # printing the source total next to an unqualified ✅.
    text = report.render(
        [out("a", "1-a", 1, prompt_status="written")],
        collisions={},
        mismatches=[],
        counts={"source_problems": 2, "review_md": 1, "solution_files": 1},
        compared_files=1,
    )
    assert "✅" in text
    assert "1 个文件" in text
    assert "少了 1 个" in text
    assert "题号未解析" in text


def test_render_section_2_clean_when_compared_matches_source_total():
    text = report.render(
        [out("a", "1-a", 1, prompt_status="written")],
        collisions={},
        mismatches=[],
        counts={"source_problems": 1, "review_md": 1, "solution_files": 0},
        compared_files=1,
    )
    assert "✅ 全部逐字节一致（1 个文件，全部比对）。" in text


def test_render_section_2_not_run_when_compared_files_omitted():
    text = report.render(
        [out("a", "1-a", 1, prompt_status="written")],
        collisions={},
        mismatches=[],
        counts={"source_problems": 1, "review_md": 1, "solution_files": 0},
        # compared_files omitted
    )
    assert "未计算实际比对的文件数" in text
    assert "✅ 全部逐字节一致" not in text


def test_render_sections_4_and_5_always_present_and_numbered_consecutively():
    # M2: no jump from 3 straight to 5 -- §4 and §5 render a clean message
    # instead of disappearing when there is nothing to put in them.
    text = report.render(
        [out("a", "1-a", 1)],
        collisions={},
        mismatches=[],
        counts={"source_problems": 1, "review_md": 0, "solution_files": 0},
    )
    assert "## 4. 题号未解析" in text
    assert "## 5. 题意生成失败" in text
    assert "✅ 全部题号都解析成功" in text
    # 措辞从「没有记录到题意生成失败」改成「没有处于失败状态的题」——前者在
    # 失败记录已被后来写入的 prompt.md 覆盖时是假的。这条测的是「第 5 节存在
    # 且印清爽消息」，不是那句话的字面，所以跟着改。
    assert "✅ 没有处于失败状态的题" in text


def test_stray_directories_a_user_dir_shaped_like_a_migrated_one_is_foreign_not_stale(
    tmp_path,
):
    # M3: "2026-todo" matches <digits>-<slug> exactly, but "todo" is not a
    # slug this migration ever produced -- it must read as foreign (the
    # user's own), not as a stale leftover demanding manual confirmation.
    out_root = tmp_path / "out"
    problems = out_root / "problems"
    problems.mkdir(parents=True)
    (problems / "1004-max-consecutive-ones-iii").mkdir()
    (problems / "2026-todo").mkdir()

    outcomes = [out("1046_max-consecutive-ones-iii", "1004-max-consecutive-ones-iii", 1004)]
    stale, foreign = report.stray_directories(outcomes, out_root)

    assert stale == []
    assert foreign == ["2026-todo"]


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


def _heading_above(text: str, needle: str) -> str:
    """Nearest preceding non-bullet, non-blank line above the line containing
    `needle`. Used to check WHICH category heading introduces a name, not
    merely that the name appears somewhere in the report."""
    lines = text.splitlines()
    idx = next(i for i, line in enumerate(lines) if needle in line)
    for j in range(idx - 1, -1, -1):
        line = lines[j]
        if line.strip() and not line.strip().startswith("- `"):
            return line
    raise AssertionError(f"no heading found above {needle!r}")


def test_render_names_stale_duplicates_and_user_directories_separately():
    # A render() that collapsed stale duplicates and foreign directories into
    # one undifferentiated list would still satisfy "1046-a" in text and
    # "my-notes" in text -- that is not what this test's name promises. It
    # must prove the two names are introduced by two DIFFERENT category
    # headings, and that the stale one is specifically flagged as such.
    text = report.render(
        [out("1046_a", "1004-a", 1004)],
        collisions={},
        mismatches=[],
        counts={"source_problems": 1, "review_md": 0, "solution_files": 0},
        stray=(["1046-a"], ["my-notes"]),
    )
    assert "1046-a" in text
    assert "my-notes" in text
    stale_heading = _heading_above(text, "1046-a")
    foreign_heading = _heading_above(text, "my-notes")
    assert stale_heading != foreign_heading
    assert "旧目录" in stale_heading
    assert "旧目录" not in foreign_heading


def test_render_section_6_not_run_when_stray_omitted():
    # §Finding 2: a caller that forgets to call stray_directories() and pass
    # its result must NOT get the same ✅ as a caller who ran the check and
    # found nothing. "Not supplied" must render as "not run", not as "clean".
    text = report.render(
        [out("1046_a", "1004-a", 1004)],
        collisions={},
        mismatches=[],
        counts={"source_problems": 1, "review_md": 0, "solution_files": 0},
        # stray omitted entirely
    )
    assert "未执行" in text
    assert "✅ 没有无人认领的目录" not in text


def test_render_section_6_clean_when_stray_supplied_and_empty():
    # The check genuinely ran and found nothing -- this is the one case that
    # should still read ✅.
    text = report.render(
        [out("1046_a", "1004-a", 1004)],
        collisions={},
        mismatches=[],
        counts={"source_problems": 1, "review_md": 0, "solution_files": 0},
        stray=([], []),
    )
    assert "✅ 没有无人认领的目录" in text
    assert "未执行无人认领目录检查" not in text


# --- A recorded failure that a later write superseded. Hand-writing the two
# statements the HTML check had refused made section 5 print 「没有记录到题意
# 生成失败」while migration-prompt-failures.json still held both records.
# prompt_status is disk-first (prompt.md exists -> "written"), so no outcome
# carried a `failed:` status and the section had nothing to render. The claim
# 「当前没有处于失败状态的题」is true; 「没有记录到」is false -- the record was
# read and then discarded. This report's whole value is that green means
# checked, so it must not go green about a record it read.


def test_render_does_not_claim_no_record_when_a_failure_was_superseded():
    # prompt.md now exists for a problem the prompts run recorded as failed.
    text = report.render(
        [out("133_clone-graph", "0133-clone-graph", 133, prompt_status="written")],
        collisions={},
        mismatches=[],
        counts={"source_problems": 1, "review_md": 0, "solution_files": 0},
        stray=([], []),
        superseded=[("133_clone-graph", "html")],
    )
    section = text.split("## 5. 题意生成失败")[1].split("## 6.")[0]
    # The false claim must be gone...
    assert "没有记录到" not in section
    # ...and the superseded record named, with its reason and its own marker.
    assert "133_clone-graph" in section
    assert "html" in section
    assert "覆盖" in section


def test_render_section_5_stays_clean_when_nothing_was_superseded():
    # The ordinary case must still read as a pass -- the fix must not turn
    # every clean report into a warning.
    text = report.render(
        [out("a", "1-a", 1, prompt_status="written")],
        collisions={},
        mismatches=[],
        counts={"source_problems": 1, "review_md": 0, "solution_files": 0},
        stray=([], []),
        superseded=[],
    )
    section = text.split("## 5. 题意生成失败")[1].split("## 6.")[0]
    assert "✅" in section
    assert "覆盖" not in section


def test_render_section_5_still_lists_live_failures():
    # Regression: a problem genuinely in a failed state is still the main
    # thing this section reports.
    text = report.render(
        [out("b", "2-b", 2, prompt_status="failed:html")],
        collisions={},
        mismatches=[],
        counts={"source_problems": 1, "review_md": 0, "solution_files": 0},
        stray=([], []),
    )
    section = text.split("## 5. 题意生成失败")[1].split("## 6.")[0]
    assert "`b`" in section and "html" in section
    assert "✅" not in section
