# leetcode-journey

My LeetCode practice log. Day-to-day work now lives in the **Kerno Chrome extension**
(`kerno-ext/`): it captures accepted submissions, fills in company tags, schedules
reviews, and keeps each problem's recap as `card.md` in a separate data repository
(`kerno-data`). See `kerno-ext/README.md`.

## What changed on 2026-12-02: the Python pipeline is retired

The old daily Python pipeline (`lc_review/`, `scripts/sync_daily.sh`, a launchd job at
3:00 AM) is gone. What each of its jobs became is listed in
`docs/superpowers/specs/2026-12-02-python-retirement-inventory.md`. In short:

- New ACs, accepted-at dates, company tags, recaps: the extension.
- Notion sync (review rows, retrospective column, `review.md` from Notion): dropped.
  Old Notion notes can be imported once through the extension's import card.
- Downloaded code, problem statements, AI pseudocode, element answers, Anki decks:
  no longer produced.
- `Problems/` and `app/content.json` stay in the repo, **frozen** at their last version.
  Nothing writes to them any more.

### Remove the launchd job (once, by hand)

If the old scheduled job was installed on this Mac, unload it and delete the link.
Until you do, it still fires at 3:00 AM, finds no script, and logs a failure to
`logs/launchd.err` — harmless, but noise.

```bash
launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/com.echoxiao.leetcode-journey.sync.plist
rm ~/Library/LaunchAgents/com.echoxiao.leetcode-journey.sync.plist
```

`.env` (LeetCode cookie, Claude and Notion keys) and `logs/` were only used by the
pipeline; delete them locally whenever you like.

## Frozen data

```
Problems/104_maximum-depth-of-binary-tree/
  README_CN.md    Index: difficulty, tags, links to the files below
  problem.md      Problem statement
  pseudocode.md   One-line essence / overall approach / full pseudocode / complexity
  elements.md     This problem's "elements" — the blanks you must fill in before writing code
  review.md       My own retrospective; highlighted parts are where I got stuck at the time
  solution_*.py   Every accepted version of my code
Problems/_ac_times.json, _first_ac.json   last / first accepted time per folder
app/content.json                          the iOS app's payload, built from Problems/
```

`app/content.json` is fetched by the iOS app from GitHub Raw, so it must stay committed
at this path — don't move it or add `app/` to `.gitignore`.

## The phone app

`app/ios/LCReview.xcodeproj`, SwiftUI, iOS 17+, zero third-party dependencies.

Open it in Xcode, select your iPhone, hit Run, and it's installed. On launch it pulls
`app/content.json` from GitHub Raw. That file is now frozen (see above), so the app
shows the 414 problems it had on 2026-12-02 and nothing newer. Moving it onto the data
repository is a separate decision.

Review state lives on the phone only — no cloud, no account. Deleting the app loses
the schedule but not the problem content — reinstall and it re-downloads.

The heatmap and streak on the home screen show LeetCode's submission history; every
time the app returns to the foreground it fetches directly from `leetcode.com/graphql`,
bypassing this repository. Cell intensity is the number of submissions that day,
matching the chart on your leetcode.com profile. Days are split by UTC, so the
rightmost cell may differ from your local "today" by one day — this mirrors LeetCode
exactly and is not a bug; the API only returns per-day aggregates, so it can't be
corrected accurately.

If the fetch fails it draws the last successful result and labels it "data as of
<date>" at the top; if it has never succeeded it draws an empty grid with a "LeetCode
data unavailable" message. The two messages differ on purpose: if both cases were drawn
as empty cells, "no data" would read as "didn't practice".

This is the app's only external dependency outside GitHub. If LeetCode changes the API,
the heatmap silently freezes on the cached result with no error.

The review count still comes from the app's own grading log — that's the part LeetCode
knows nothing about.

Run the tests:

```bash
cd app/ios
xcodebuild test -scheme LCReview -destination 'platform=iOS Simulator,name=iPhone 12 mini'
```

## Tests

```bash
cd kerno-ext && npm test                                 # the extension
python3 -m pytest tests/                                 # doc/mock wording invariants
```

## Layout

```
kerno-ext/            the Chrome extension (TypeScript); see kerno-ext/README.md
app/ios/              the iOS reader (SwiftUI), reads the frozen app/content.json
app/content.json      frozen
Problems/             frozen, one folder per problem
tests/                doc/mock wording checks (pytest)
docs/                 architecture spec, design system, specs
```
