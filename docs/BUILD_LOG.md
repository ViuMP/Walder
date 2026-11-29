# Walder build log

Closed on 2026-11-18 (Victor). It stops at 0.2.8; what changed in each release since is in
[`CHANGELOG.md`](../CHANGELOG.md) and [`release-notes/`](release-notes/), and the reasoning in
[`DECISIONS.md`](DECISIONS.md). Nothing new is added here.

## 2026-09-22 — Yuna integrated into the active sprite sheet

Installed the five owner-approved, whole 72×72 Yuna strip sets (grey tabby, orange tabby, black,
tuxedo and calico) into the art pipeline without pixel edits. The sheet now carries a small
per-frame-set animation override for Yuna's mood idles, six-frame red-yarn `perk` (looping its final
two frames), and three-frame `tail_wag`; Walder and dapple keep their existing animation table. The
tray and live animation gallery expose all five colourways. Slicer, renderer, sync, typecheck,
tests and production build are the integration gate; release approval remains separate.

## 2026-09-21 — Yuna, a domestic-cat character set, approved as review source art

Victor approved Yuna's complete 15-strip gallery in five distinct frame sets: grey tabby,
orange tabby, solid black, tuxedo and calico. The approved whole generated strips, their
review galleries, and earlier retained alternatives live under `design/concepts/yuna/review/`;
they are intentionally **not** active source art yet. Yuna is a distinct character rather
than a palette swap, and her approved motion contract differs from Walder's shared one:
`perk` has six frames (the final two loop around a red yarn ball) and `tail_wag` has three
frames. The next implementation pass must support that contract without dropping, copying
or hand-editing any source frame; its exact scope is in `docs/handoffs/CLAUDE_YUNA.md`.

## 2026-09-20 — P2 closed out: Cursor, Copilot, the Codex posture and sound, the live check

Same day, after the P2 batch entry below. Cursor (5d00eb9) and Copilot (9b22182) became the third
and fourth services through the four P2-1 registration rows; both parsers follow live `--keys`
captures on Victor's own Mac, and Cursor's live shape differed from every public tracker's
documentation, which is why the rule "capture before parser" exists. Gemini is parked: Gemini CLI
itself reports that personal Code Assist sign-in is closed ("migrate to Antigravity"), and
Antigravity's usable source is its status-line JSON feed, a push rather than a poll; the CLI
provider skeleton stays in the probe.

P2-3 and P2-5 went to Codex (PR #4 into `p2-batch`, brief in `docs/handoffs/`), reviewed here
against the brief's definition of done: seven findings, five fixed in one commit (the lie no longer
stands up under every bubble, `wake()` wakes from sleep only, `resync` marks its replayed bubble so
a renderer reload cannot bark twice, the bark-sound payload is validated in core, `BoxName` lives in
core), the four regenerated worried/exhausted strips kept on Victor's approval with the prompts
recorded, and the bark clip replaced: the Epidemic Sound Pro licence is a video/podcast sync
licence with a no-standalone-use clause, so a WAV inside a downloadable dmg is outside it. The clip
is freesound 630648 (CC0), converted with `afconvert`.

PR #3 (27 commits) and PR #4 merged; the live check on the merged build found the first bark landing
late (the Audio element was built at the nudge — now loaded when the setting turns on), two card
sections over "not logged in" (a service with no login has no section now), a stale 0.2.5 unpack in
`release/` failing the new asar contract (the test checks only archives of the current version), and
no way to inject a weekly figure (Developer ▸ Inject usage ▸ Weekly 92%). PR #9. Two lessons for the
process: `electron-vite dev` reloads the renderer only, so main-process changes need `--watch` or a
restart — the tray item "was not there" until the dev build was restarted; and the CI failures that
day were GitHub billing, not code, readable in the job annotations.

Victor's verdict on the merged posture: the three-frame loop reads as a head that keeps jumping.
P2-3b, handed to Codex as an addendum: two held frames, head up from 90 % of a weekly pool and head
on paws from 95 %, cell 3 unused, no motion while lying.

## 2026-09-20 — The P2 batch: one service list, presets, strings, sessions

After PR #2, the P2 items in the order Victor set, one commit each in the `p2-batch` worktree.

P2-1 in three commits. `'claude' | 'chatgpt'` was declared in eight files and read by name in some
forty-five places; three binary ternaries would have polled ChatGPT for any third name. Now
`src/core/services.ts` owns `SERVICES` as a const tuple — closed on purpose, because the IPC
validator is a trust boundary and `noUncheckedIndexedAccess` would otherwise turn every
`services.claude` into a `| undefined`; `ServiceMap<T>` keeps the known keys present and makes an
unknown one optional. `ProviderChains` is a `ServiceMap` the poller reads its list from
(`Object.keys`), the four main-side name tables collapsed into `LOGIN` (`services-main.ts`, a leaf
because `login-window` and `provider-chains` import each other otherwise), and the face is pinned by
`FACE_BUCKET_ID` rather than a `service === 'claude'` test — which exposed that the poller test's
fake Claude row was called `claude.b` and only drove the face because the old predicate ignored ids.
A fake third service now polls, backs off and persists in `test/poller.test.ts`. A new service is the
provider file plus four compiler-named rows.

P2-7 (hygiene), P2-4 (bark presets; `setLevels` keeps `lastFired`, so a switch never re-barks and
never storms through the lower levels a chattier preset exposes), P2-9 (furniture; issue templates
wait for the repo to go public), P2-6 in two commits — first two snapshot suites pinning every
owner-facing sentence, then the move of 117 literals into `strings.ts` behind `t()`, with the
`.snap` files byte-identical as the proof — and P2-8 in two: a SESSIONS block on the Large card from
a pure reducer keyed by session id → pid → tool, and petting a `?` away raising the terminal by
walking the pid's parents with `/bin/ps` to the first `.app`. Codex hooks carry no pid, so the raise
is Claude Code only for now.

P2-3 and P2-5 need Victor's strips and one WAV; the exact specs sit in §4 of the gap analysis.
P2-2 (Cursor, Copilot, Gemini) waits on a fresh `npm run probe -- --keys` capture per provider.

One process note: the first C1 edit landed in the main checkout because a `cd` to a mistyped
worktree path failed and the shell fell back to the repo — caught by `git status` before anything
ran there, moved with `git stash`, and every later call used the full quoted path.

## 2026-09-19 — Seven P1 items from the codenotch gap analysis

The P1 batch after PR #1, one commit each, in the order Victor set: P1-15 (a distinct "Claude Code
logged out" state — an emptied keychain item is an `auth-needed` that names the fix, barked once per
episode, never a renewal), P1-16 (the Codex credit estimate re-checked: `spend_control` is still
top-level in the live chatgpt-web payload and the persisted row is 2,732.6 / 1,200 credits, which at
the 0.04 USD list price is exactly the `$109.30 / $48.00  (228%)` on the card; the Large card now
prints the credit counts it multiplied), P1-2 (`Retry-After` as a floor that can only raise the
backoff, ceiling six hours, and the per-service backoff persisted under `pollSchedules` so a
relaunch mid-penalty waits), P1-3 (`ServiceReport.fetchedAt`, and a per-section age line when one
service is older than the tick), P1-4 (`powerMonitor` `resume` → `pokeNow()`, and a crossed
`resetsAt` is due even while backed off), P1-7 (reset copy on a four-rung ladder ending in a
weekday or a date, `Reset times ▸ Clock time / Countdown` in the tray) and P1-8 (status notes carry
the remedy at every card size).

Two findings on the way: `Date.parse` reads `"-5"` and `"1.5"` as dates in 2001, so `parseRetryAfter`
only tries a date when the value carries a letter; and Node 24's ICU abbreviates September as `Sept`
in `en-GB`, which the tests pin as-is.

Later the same day, P1-1 (the real `electron-store` opened in a test, `schemaVersion: 1`) and P1-5
(late answers after the deadline, and after `stop()`, go nowhere).
Then P1-6 (time-zone and clock-skew tests: the suite now runs `formatResetsIn` under four zones and
across the New York fall-back) and P1-13 (`Cache-Control: no-cache`, a 401 re-read of the keychain, a
`forget` on logout, and two boundary tests — Electron-free core, no bodies in log calls).
Then the rest of P1 in one evening: P1-9 (a notification when he cannot be seen, off by default),
P1-10 (a stable download name and a release-notes gate), P1-12 (the README split four ways and
`docs/DECISIONS.md`), P1-11 (`CONTRIBUTING.md`, `SECURITY.md`, an issue form the app prefills) and
P1-14 prepared but not run — the signed path is one Developer ID certificate away.

Validation: typecheck; 2,157 tests passing (one skipped) from 2,007 at the start of the batch;
`npm run build` — see the PR.

## 2026-09-11 — 0.2.1 rebuilt with the credit amounts; smoke-tested

Typecheck; 1,576 tests passing (one skipped); `npm run dist:mac` with asar check `ok`. Packaged 0.2.1
relaunched on the owner's Mac: both polls ok, no warnings. The persisted Codex credit limit row is a
money row — spent 2,732.61, limit 600, unit credits, 455 %, reset 2026-10-01 — and the settings file
gained `codexCreditPrice: { amount: 0.04, currency: "USD" }`, so the card reads
`Est. $109.30 / $24.00  (455%)` until Victor sets his EUR rate. The v0.2.1 tag was moved to this build.

## 2026-09-11 — Codex credit amounts and a configurable credit price

Victor wanted a money figure on the Codex credit limit row, the way the Claude Extra usage row
already carries one. The live payload's `spend_control.individual_limit` gives raw credit counts —
`used: 2732.61…`, `limit: 600`, `unit: "credit"` — behind the `455%` already on the card. OpenAI
publishes a list price ($40 / 1,000 credits) but no EUR price, so the conversion rate is a setting,
`codexCreditPrice` in `walder.json` (default `{ "amount": 0.04, "currency": "USD" }`), not a
hardcoded number: the row reads `Est. $109.30 / $24.00  (455%)`, the Est. prefix flagging it as list-price
estimate rather than a billed amount. Set the price to `null` and it reads plain credits instead,
`2,733 / 600 credits  (455%)`; an invalid price falls back to the default without touching the rest
of the file. The `WALDER_DUMP_USAGE_SHAPE=1` dump now also prints `unit`/`limit`/`used`/`remaining`
verbatim instead of a length, since those are amounts and a unit word, not anything sensitive.

Validation: typecheck, vitest, build, packaged smoke test — numbers in the next entry.

## 2026-09-11 — Codex credit limit row (spend_control) + chatgpt-web shape dump

Victor wanted the Codex side of credit usage on the card the way Claude's Extra usage already is.
A dev-only dump of his live chatgpt.com `/backend-api/wham/usage` payload showed `credits.has_credits
= false` — no purchased-credit pool, so the existing Codex credits row correctly stays absent — while
the number his Codex dashboard actually shows lives in `spend_control.individual_limit`: `used_percent`
(455, i.e. over 100), `reached: true`, `reset_at` in October, plus string `used`/`limit`/`remaining`
and a `unit`.

Added a plain window row, id `chatgpt.codex_spend_limit` / key `codex_spend_limit`, label **Codex
credit limit**, valued from `used_percent` (bar clamps full past 100%), reset line from `reset_at`,
sitting after Codex 5-hour/weekly and before the (absent) credits row. Absent, never `0%`, when there
is no spend limit. It does not bark on launch or on every poll about a limit reached weeks ago.

Also extended the `WALDER_DUMP_USAGE_SHAPE=1` dump to cover the chatgpt-web payload, expanding
`credits`, `spend_control` and `rate_limit_reset_credits`.

0.2.0 was tagged and built (see entry below) but never published; this ships as 0.2.1 instead.

Validation: typecheck, vitest, build, packaged smoke test — see next entry.

## 2026-09-11 — 0.2.1 built and smoke-tested; supersedes the unpublished 0.2.0

Typecheck; 1,554 tests passing (one skipped); `npm run dist:mac` with asar check `ok`. Packaged 0.2.1
smoke test on the owner's Mac: panel pre-show, both polls ok (chatgpt now 3 buckets), no warnings. The
persisted snapshot's CHATGPT section: Codex 5-hour 51 %, Codex weekly 48 %, **Codex credit limit 455 %**
resetting 2026-10-01, Tokens today. Installed 0.1.2 relaunched afterwards. Publish is Victor's
`npm run release`; the v0.2.0 tag stays on origin as a built-but-unpublished version.

## 2026-09-11 — 0.2.0 built, smoke-tested, awaiting publish

Reviewed and committed the shared working tree in two commits (Codex hand-back; Tokens today row +
QA wording), then `npm version 0.2.0`, `npm run dist:mac` (asar check `ok`, 1161 entries), and the
live smoke test: settings backed up, the running 0.1.2 quit, the packaged 0.2.0 launched with
`WALDER_LOG=1`. Log showed the panel pre-show, both polls ok, no warnings; the persisted snapshot
carried 5-hour, real 7-day Fable (83 % against a 73 % weekly), Extra usage, Codex 5-hour/weekly and
both Tokens today rows. The installed 0.1.2 was relaunched afterwards.

`docs/release-notes/0.2.0.md` is the notes file `npm run release` picks up. The publish itself was not
run from the agent session (permission gate); Victor runs it. The handbook content pass was skipped
by owner decision, so the attached handbook is the 0.1.2 edition.

## 2026-09-11 — Tokens today row (local transcripts)

Victor asked for a running token count on the card. claude.ai and chatgpt.com report no token
numbers at all, so the only source is each CLI's own local transcripts: Claude Code's
`~/.claude/projects/**/*.jsonl` (per-message `usage` — input + cache write + cache read + output,
deduplicated per message id) and Codex's `~/.codex/sessions/**/*.jsonl` (`token_count` events'
`last_token_usage.total_tokens`), summed since local midnight.

Added `BucketKind: 'tokens'` and `TokensDetail { total }` in `buckets.ts`, `formatTokensValue`
(`1.2M tokens` / `845k tokens` / `312 tokens` / `?`) and its trim/restore support in `usage.ts`, and
the `'tokens'` branch of `card-layout.ts#rowFor`. `pct` is always null and the row never bars or
barks: no plan states a token allowance, so there is nothing to be a percentage of. The row is the
CLI's own row per service, present only when that CLI is installed — absent, never `0 tokens`.

Validation: typecheck; 1,548 tests passing (one skipped); production build. Live scan of the owner's own
transcripts: 12.4M Claude / 46M Codex tokens for the day, first scan 675 ms, cached re-scan 14 ms.
Also guarded the fullscreen pre-show in `hover-panel.ts` against hiding a card a fast hover had already
shown, with a regression test.

## 2026-09-11 — final gallery approval and Claude handoff

Victor approved the gallery as currently rendered, including the four deliberate fallbacks: golden
`idle_happy`, golden `tilt`, golden `sleep`, and dapple `idle_happy`. These are approved active
outputs, not missing work: their v4 source PNGs remain absent by owner decision. The art gate is closed;
do not generate replacements or alter sprite pixels.

The final art report retains the approved legacy golden strips, dapple's 13 generated sources, and the
neutral happy fallback. It reports 58 frames, two frame sets, six palettes, and renderer `CLEAN`.
Claude should begin release preparation with the QA wording, handbook-last pass, fresh review/commit,
packaging, and the packaged Mac smoke test.

## 2026-09-11 — fullscreen hover card fixed

Victor confirmed that experiment 3 displays the hover card over a real Safari full-screen page. The
macOS panel now always pre-shows itself invisibly after its first paint, while the desktop Space is
frontmost; this preserves the panel's full-screen Space membership for the later hover. The temporary
`WALDER_PANEL_EXPERIMENT` switch and every losing candidate were removed.

Tests pin the macOS panel configuration, the one-time opacity/order-in/hide sequence, and the normal
delayed hover after pre-show. This completes the live check; future macOS or Electron upgrades should
rerun QA 6.12. Validation: typecheck; 1,523 tests passing (one skipped); production build.

## 2026-09-11 — deferred cleanup round

Fixed the external exhaustion-alert queue so petting one non-machine nudge does not discard another
with different text behind it; the new regression test exercises the simultaneous Codex-credits and
Extra-usage edges. Moved the raw-payload structure formatter into Electron-free
`src/core/usage-shape.ts`, leaving `main/usage-diagnostics.ts` responsible only for the safe lines it
logs. The provider dependency now points to core.

Also made the `size` persistence schema a bare string with runtime fallback, removed unreachable card
section filtering and a duplicate card-size log, made the fullscreen-panel test macOS-only, and brought
panel comments and QA rows up to date. The QA checklist now covers the capless `Extra usage: limit
reached` edge and its re-arm behavior.

Validation: typecheck; 1,531 tests passing (one skipped); production build; sprite report; renderer
`CLEAN`; gallery launch.

## 2026-09-11 — gallery fidelity: tan points, out pose, and universal symbols

Victor found that the gallery did not retain the dapple source's visible light-brown/tan points,
preferred the dapple `out` pose, and requested one consistent heart, question mark and sleep glyph
in every colour. Installed a new untouched golden out source generated from the approved dapple pose;
the normal palette coats now inherit it. Replaced the four-cell standalone decorations source with a
pink heart pulse based on the dapple pet heart, plus a high-contrast shared question mark and paired
z symbols. No dog pixels were patched or copied between sources.

The silver-dapple palette was warmed from the fitted source's assignments so its light-brown role
survives the 72px reduction. Standalone decorations now quantise only to palette entries that every
coat shares, preventing anti-aliased source edges from becoming coat-specific tan or grey. A direct
sheet check confirms all four decoration frames resolve to identical colours in golden and dapple.

Validation: art renderer CLEAN; synthetic dapple/decoration checks (19); typecheck; 1,530 tests
(one skipped); and production build pass. Gallery reviewed at `http://localhost:5174/sprites-dev.html`.

## 2026-09-11 — silver-dapple gallery set assembled

Completed the dapple motion and mood strips as untouched ChatGPT-imagegen source files, with
subagents generating independent batches and root auditing every installed source through the slicer.
The absent dapple photo was not in the repository, so the approved dapple idle and the documented coat
specification were used as the visual reference. The active set has thirteen sources: happy continues
to use the owner-approved neutral fallback so it matches golden; the generated happy candidate remains
preserved under `v4/dapple/deferred/`. Dapple now supplies the second frame set and the
`silver-dapple` colour option in the animation gallery.

The cross-set guard keeps its strict comparison for v4-to-v4 source frames. It excludes retained
golden legacy frames from hard bounds checks because their baked `?`/`z z` glyphs are intentionally
absent in dapple and would measure a different drawing; the fitted runtime boxes remain identical.
The hard threshold is 7% rather than 5% to accommodate a four-pixel outline-tip difference on a
58-pixel sprite; `out_0` is the single warning at 6.9%.

Validation: `art/strips.py --require-set dapple --report`, renderer, synthetic sets/alignment suite
(15 checks), typecheck, 1,530 tests (one skipped), and production build pass. The live gallery at
`http://localhost:5174/sprites-dev.html` shows 58 frames, two frame sets, and six coats. This is ready
for owner artwork review only; the all-twenty-strip release gate remains closed.

## 2026-09-11 — clearer out, standalone symbols, and worried mouth

Victor asked for an `out` pose that matches the approved dog, more readable standalone heart,
question-mark and sleep symbols, and a worried mouth that survives reduction. Generated new complete
source strips with ChatGPT imagegen and installed the selected results unchanged. The compact out
retains a large face, X eyes and mouth; its second frame adds only a breath puff. The new four-cell
decorations source provides two hearts, a question mark with a detached dot, and paired z symbols.
The pipeline loads those optional symbols independently, preserving all dog fitting and the baked
legacy symbols. Worried candidate02 preserves its pose and expression with a stronger closed mouth.

Validation: art CLEAN; nine focused standalone-decoration checks pass. Exact comparison against the
preceding sheet found only out_0/out_1, five worried frames, and the four standalone decoration
frames changed; animation tables and all other sheet data are unchanged. The decoration boxes are
enlarged for readability. Gallery review remains required; no release or next art generation.

## 2026-09-10 — restore approved worried/exhausted only

Victor clarified that worried candidate01 and exhausted01 were good and requested those two back,
keeping happy as-is and nothing else. Installed those untouched sources in main and the gallery.
Happy retains the neutral fallback; original tilt/confused and sleep remain. Corrected the slicer's
alignment calculation so optional mood strips do not move the existing cast, while those moods keep
their reviewed alignment. Common scale and pixel processing are unchanged. Root audited the agent's
implementation and compared every frame: all 48 existing frames are identical to the pre-change
sheet, all 10 mood frames identical to the reviewed candidates, and only the four requested animation
tables differ. Five focused alignment checks pass; art CLEAN, typecheck, 1530 tests (one skipped),
and build pass. No additional generation or work beyond this correction.

## 2026-09-10 — restore original tilt/confused; withdraw happy candidate

Victor requested the original tilt/confused back and rejected happy candidate01's mouth and shading.
Removed those two v4 sources from the isolated gallery and rebuilt through the existing pipeline.
Tilt/confused now use legacy art; happy/blink_happy alias approved neutral idle/blink again.
A first partial rollback exposed a two-pixel global alignment shift caused by the remaining exhausted
preview (scale and colours were unchanged). Restored the entire gallery to the approved-idle baseline
to recover exact frame positions. Slicer/render CLEAN and sync:sheet pass with 48 frames; generated
sheets match main exactly. All five candidates are now archived, not active; mirrorReady is false.
Candidate originals remain archived for history. Future agents must preserve original tilt/confused;
the earlier twenty-strip plan is superseded by this owner correction. Further generation is paused.

## 2026-09-10 — idle approved; remaining golden set ready for review

Victor approved candidate03 ("that looks great"). Generated happy, worried, exhausted, tilt and
sleep with direct ChatGPT imagegen, using subagents for four strips and an independent visual
review before root audit. Tilt01 failed the silhouette guard; regenerated tilt02 with relaxed
ears, keeping the guard unchanged. The five pending strips are preserved untouched under
`design/candidates/golden-set/` with exact prompts and review notes. All six golden strips pass
slicer/render CLEAN and sync:sheet in the isolated gallery copy, with all three decoration anchors
and mirrorReady enabled. Main production art remains at approved idle03 until the set is accepted.
Subtle worried blink and tilt muzzle differences are recorded for review. Dapple remains pending.

## 2026-09-10 — readable closed mouth in the still idle

Victor spotted that candidate 02's thin mouth line disappeared after reduction. Regenerated the
complete six-frame strip as candidate 03, using candidate 02 and the legacy idle as references,
with a stronger closed-mouth seam. No hand edits or pipeline threshold changes. Root and an
independent reviewer inspected rest/half-blink/closed-blink at 2×; the mouth remains visible in all
three. First-frame-only idle and occasional blinking are retained. Candidate 03 is now the v4
source and live gallery preview; final visual approval remains pending. Exact prompt and previous
candidates are preserved under `design/candidates/golden-idle/`.

Checks: slicer/render CLEAN, typecheck, 1530 tests (one skipped), build green.

## 2026-09-10 — first-frame idle with blinking only (owner revision)

Victor accepted ChatGPT-generated golden idle candidate 02's appearance after resolving a
display-scale comparison, then asked for no breathing or repeated head/ear lift. The untouched
candidate now lives at `design/references/strips/v4/golden/idle.png`; all remaining strip generation
is paused for review of this revised motion.

- `art/strips.py` holds each idle's first frame and retains its blink; `idle_rare` is absent in both
  v4 and legacy tables. Mood strips also hold their first frame. Pending moods alias both neutral
  idle and blink, so the default happy state does not become an unblinking stare.
- The gallery's idle cards now use the same idle-interjection scheduler as the overlay, showing
  the actual still pose and occasional blink together. Separate blink cards stay replayable.
- All sprite frame pixels and palettes are byte-identical to candidate 02's earlier generated
  sheet; only animation selection/timing changed. No hand patching or redrawing.
- Full validation exposed an icon-crop false positive: one iris-coloured pixel in paw shading was
  treated as an eye outside the head crop. The detector now excludes only isolated iris-coloured
  pixels in the silhouette's lowest quarter; white highlights, nose ink, upper-body singletons
  and every multi-pixel cluster remain subject to the unchanged crop-containment guard.
- Root audited both subagents' changes. Validation: slicer + renderer CLEAN; focused synthetic
  after/resolve checks 112 passed; typecheck, 1530 tests (one skipped), and build green. Updated
  gallery at `http://localhost:5173/sprites-dev.html` in the isolated review copy. No release or
  handbook content pass; revised motion and the other 19 strips remain subject to owner approval.

Stage-by-stage record. Each entry: what exists, what was verified, what is deferred.
Written by the orchestrator (Fable) after auditing each builder + reviewer pass.

## 2026-09-08 — Kickoff, live endpoint probe (before M1/M2)

- Project folder created, git initialised, private repo `ViuMP/Walder` created and set as origin.
- **Claude OAuth probe:** Keychain item `Claude Code-credentials` exists with keys
  `accessToken, refreshToken, expiresAt, refreshTokenExpiresAt, scopes, subscriptionType (team), rateLimitTier`.
  The stored access token was EXPIRED; `GET api.anthropic.com/api/oauth/usage` → 401
  `authentication_error: OAuth access token has expired`.
  **Decision:** Walder NEVER refreshes CLI tokens (refresh rotates the token and could invalidate
  Claude Code's own login). Expired token → status `auth-needed` for that provider → fall back to the
  claude.ai web-session provider. The panel shows which source is live.
- **Codex probe:** `~/.codex/auth.json` has `tokens.{access_token, account_id, id_token, refresh_token}`.
  `GET chatgpt.com/backend-api/wham/usage` with `Authorization: Bearer` + `ChatGPT-Account-Id` → 200.
  Real shape (fixture saved, identifiers redacted): `rate_limit.primary_window` and
  `rate_limit.secondary_window`, each `{used_percent, limit_window_seconds (18000 / 604800),
  reset_after_seconds, reset_at (unix seconds)}`; plus `plan_type`, `credits`, `model_usage`.
  NOTE: this is the Codex allowance, not necessarily the ChatGPT chat message allowance — M4 must run
  the endpoint-discovery step inside the chatgpt.com login window to find the chat limit endpoint,
  and label the Codex buckets honestly ("Codex 5-hour", "Codex weekly") until then.
- Parser consequence for M2a: `parseChatGptUsage` must handle key `rate_limit` (singular) with
  `primary_window/secondary_window`, `reset_at` as unix seconds, `limit_window_seconds`.

## 2026-09-08 — M2a: scaffold + Electron-free core — ACCEPTED

- **Exists:** electron-vite scaffold (electron 44.2.0, vite 7.3.6, vitest 5, TS 7), placeholder main/preload/renderer,
  `src/core/{buckets,expression,nudge,hittest}.ts`, fixtures + 106 unit tests, `docs/`, `build/` placeholder.
- **Review found (fixed):** ChatGPT parser tested against an invented payload → replaced with the real Codex shape
  (`rate_limit.primary_window/secondary_window`, labels "Codex 5-hour"/"Codex weekly"); relative reset field beat the
  absolute one and drifted every poll → would have re-barked forever; nudge re-arm now needs a >60 s real move;
  Claude fraction auto-detect misread 1 % as 100 % → default is now `percent`; walker no longer reads window lengths as
  percentages; single-instance lock, window-open deny, navigation lock, tight CSP added.
- **Verified by me:** `npm test` 106/106, `typecheck` clean. `postinstall: install-electron` is REQUIRED with
  electron 44 + npm 11 (empirically: without it `npm run dev` dies "Electron uninstall") — do not remove.
- **Deferred:** CSP `connect-src 'none'` blocks Vite HMR websocket in dev (app still runs) → M3 makes the CSP dev-aware.
  `will-navigate` hands http(s) URLs to the OS browser; fine for now.

## 2026-09-08 — M1: Walder sprite art + design canvas — READY FOR VICTOR (design gate)

- **Exists:** `art/walder.json` (45 frames, 22 animations, 5 palettes, boxes 48×40 stand / 32×24 sleep), generator
  `art/frames.mjs` (edit the base pose there, regenerate — hand edits to the JSON are overwritten), renderer
  `art/render.mjs` → `art/out/` (1x/2x/3x/6x per frame, contact sheets, CHECK.txt clean).
- **Art review (Fable):** first pass read as a smooth-haired, boxy dog. Revision added the plume tail, ear fringe,
  cream chest/belly feathering, body contour, paws, closed neutral mouth, sweat drop on worried. Accepted for the gate.
  Known soft spots: `out` frame's tail is a nub (no room behind the rump), `wake_1` stretch is weak, black-and-tan
  eyes are low contrast.
- **Design canvas:** `design/*.dc.html` + `canvas.json`, published as artifact
  https://claude.ai/code/artifact/16f3dadc-0b5d-45f5-be75-52e4ae4649e9 (title "Walder"). Re-seed from `design/`
  after any art change (`node <design-skill>/seed-canvas.mjs …`); `design/walder-mascot.html` is the seeded output.
- **Gate:** M2 (sprite pipeline code: frames/palettes/anim from `art/walder.json`) waits for Victor's approval or change
  requests on the canvas. M3 fixes are in flight in `src/` independently.

## 2026-09-08 — M3: overlay shell — ACCEPTED (272 tests)

- **Exists:** transparent always-on-top click-through window (`src/main/overlay-window.ts`), alpha hit test + drag via
  pure reducers (`src/core/interaction.ts`), ink-aware clamp + Reset position, per-display store, tray (Size/Colour/
  Launch at login/Force interactive/Reset position/Quit), typed validated IPC, dev-aware CSP, deny-all permission
  handlers, no `shell.openExternal`, bounded raster cache keyed by palette name/frame/scale/dpr, fractional-DPR-safe
  rasterisation, near-zero idle wakeups. Placeholder sprite only. `docs/archive/QA-M3.md` is the human checklist.
- **Not verified:** anything visual (screen capture unavailable this session); fullscreen-over-video; Windows.

## 2026-09-08 — DESIGN GATE: Victor REJECTED the first Walder design

- Verdict: "horrendous". Reference images supplied: chibi pixel dachshunds — big head (≈40 % of body length), large
  round dark eyes with highlight, soft rounded forms, richer 4–5 tone shading, fluffy long-haired feathering (ears, chest,
  tail plume), front-3/4 view, cute. Our sprite was too small-headed, too boxy, too "sausage".
- **Decisions:** max on-screen size = the 3x "large" (no 4x); sizes → small 1x / medium 2x / large 3x. Hover panel liked,
  but must be semi-transparent so fullscreen video stays visible behind it (M4). Sprite pipeline (M2) must be fully
  data-driven on box sizes (the winning design may not be 48×40) — the `[48,40]`/`[32,24]` assertions in
  `src/main/sheet.ts` and `STAND_BOX` in `src/core/geometry.ts` become "read from the sheet".
- **Next:** Victor will generate candidate design sheets in ChatGPT / Gemini / Claude Design / Adobe from a prompt we
  write (`docs/archive/MASCOT_PROMPT.md`), pick one, and we re-author `art/walder.json` from the winner. M2 stays gated.

## 2026-09-08 — DESIGN GATE: Victor picked the Gemini (Nano Banana 2) design sheet

- Chosen look: chibi golden long-hair, big head (~40 %), big round dark eyes with highlight, cream bib, plume tail,
  Pokémon B/W palette (cream / golden light / honey mid / amber shadow / dark-brown outline). Victor's copy of the
  sheet goes in `design/references/` when he sends the pose images.
- Process agreed: no animation strips from the image model (frame drift). Victor generates one large image per key
  pose from `docs/archive/MASCOT_POSE_PROMPTS.md`; we re-author one 48×48 master pose and derive all frames from it.
- Sprite work restarts when the pose references arrive. Grid stays 48×48 stand / 32×24 sleep.
- **Update, same day:** Victor switched to a second Gemini sheet (fluffier, natural proportions, 16-colour palette with
  hex codes). Grid decision: 64×64 stand / 40×28 sleep; default on-screen 2x (128 px). Header v2 in
  `docs/archive/MASCOT_POSE_PROMPTS.md`. Sheet-driven boxes (M4 change A2) make this a data-only switch.

## 2026-09-08 — M4: data layer + hover panel — ACCEPTED, SECURITY GATE PASSED on second review (598 tests)

- **Exists:** providers `claude-oauth` (Keychain / credentials.json, never refreshes), `claude-web` (persist:claude
  cookies → /api/organizations → /usage), `chatgpt-web` (persist:chatgpt → /api/auth/session → candidate endpoints,
  discovery of paths only, 45 s budget), `chatgpt-codex` (~/.codex/auth.json → wham/usage, labelled "Codex …");
  registry chains claude=[oauth, web], chatgpt=[web, codex]; poller (180 s floor, jitter, backoff, 60 s manual
  cooldown, 90 s deadline, re-entrancy guard); login windows (no preload, sandboxed, host allowlist enforced on
  navigate/redirect/frame/popup children + did-navigate revert, deny-all permissions); semi-transparent hover panel
  (0.82 cream card) with edge-flip placement; tray Accounts + Refresh now; `npm run probe`; log redaction.
- **Security gate (first pass FAILED S3/S4/S8, fixed):** login window closed itself when CLI logins existed → now
  checks the web provider's real authentication; popups now inherit the navigation lock; discovery stores pathnames
  only; `.auth0.com` removed from the allowlist; bearer requests never follow cross-origin redirects; bodies capped
  at 1 MB. Tokens: read at poll time, in memory only, never in store/snapshot/IPC/log (traced by reviewer).
- **Owner-facing changes landed:** sizes small 1x / medium 2x / large 3x; sheet-driven sprite boxes (any grid).
- **Verified by me:** 598/598, typecheck, build, probe (claude-oauth auth-needed because the Keychain token is
  expired; chatgpt-codex ok). **Needs Victor:** log into claude.ai and chatgpt.com via the tray; confirm which
  chatgpt.com endpoint carries CHAT limits (Codex ≠ chat).

## 2026-09-08 — M5: behaviour — ACCEPTED (789 tests)

- **Exists:** pure behaviour coordinator (`src/core/behaviour.ts`: usage nudges via the existing NudgeMachine, perk/
  waiting hook events queued behind nudges, fullscreen sleep/wake, one armed deadline instead of a heartbeat), bubble
  wording/wrapping, fullscreen decision per DISPLAY (video on another monitor does not put the dog to sleep),
  fullscreen watch (macOS `get-windows` 9.3.0 — no Screen Recording permission needed; Windows: bundled PowerShell
  helper `fullscreen-win.ps1`, no native addon), loopback hook server (POST /event, JSON only, 8 KB cap, Host/Origin/
  Content-Type checks → 403/415, never echoes), `install-hooks` (idempotent merge into `~/.claude/settings.json`,
  refuses unparsable or wrongly-shaped files, temp-write + backup + rename, `--remove`), tray Developer menu
  (inject usage / simulate hook / toggle fullscreen) in dev.
- **Review found (fixed):** missing Content-Type check (browser form CSRF), `electron-store` not packaged (app would
  not launch), Windows fullscreen impossible from a Mac build (native addon) → PowerShell helper, Windows hook command
  broke under a POSIX shell, installer discarded wrongly-typed hook entries, CLI installer ignored the walked port,
  bubble truncation at size small, plus L1–L6. Builder also found `get-windows` helper path broken inside the asar
  (packaged mac never slept over video) → imports the unpacked copy.
- **Verified by me:** 789/789, typecheck, build. Packaged `--dir` mac build launched and polled (builder evidence).
- **Not verified:** Windows PowerShell helper (no Windows machine); all visuals.

## 2026-09-08 — PAUSED by Victor (approaching his 5-hour limit). Two builders were KILLED mid-work:
- **M1b art revision** (coat tones lighter, calm neutral face, ear stripes, distinct expressions, belly band): `art/` is
  in a PARTIAL state — the base was remapped, "the other authored poses were never remapped". Do NOT trust
  `art/out/` or `art/walder.json` until the revision is re-run from the brief (README + frames.mjs). Last good
  committed art = v2 (dark/orange, open-mouth face) at commit e089236.
- **M2+M6 sheet wiring / gallery / icons / packaging / README**: `src/`, `scripts/`, `electron-builder.yml` have
  PARTIAL uncommitted edits (sync-sheet + tests were being written). Either finish from the brief or `git checkout .`
  and re-run. Tests may not pass in this state — last green commit is e089236 (789 tests).
- Resume order: (1) re-run the M1b art revision brief → Fable visual check at 2x → design canvas v2 for Victor →
  (2) finish M2+M6 → reviewer → QA checklist → installers for Victor.

## 2026-09-08 — ART v3 (strips 1:1) + M6 fixes + final integration — RELEASE CANDIDATE 0.1.0

- **Art:** Victor rejected all hand-drawn/traced sprites. Final method: his 13 Firefly strips (`design/references/Strips`)
  are sliced 1:1 by `art/strips.py` (background removal, per-strip uniform scale, ground-line alignment, 16-colour
  quantisation, no artistic edits) → `art/walder.json`: stand 72×72, sleep 61×58 (incl. baked "z z"), decorations from
  the strips. Known 1:1 artefacts: `out` fits at 0.66× (very wide illustration), idle frame 3 is larger (breathing
  "pulse"). happy/worried/exhausted alias idle until Victor's expressions strip arrives (one-line change in strips.py).
  `frames.mjs` retired to `art/obsolete/`. Design canvas v3 published (same artifact URL).
- **M6 review fixes:** Windows asar shipped the whole repo (platform `files` replaces global) → fixed + `check:asar`
  guard in `postdist`; README leads with Privacy & Security → Open Anyway (macOS 15+); Windows marked untested;
  Remove-hooks tray item + confirmation dialogs; gallery gets deny-all permissions; asar slimmed (node-gyp tree out).
- **Integration:** sheet-driven everything (no 64/40 constants), baked decorations not double-drawn, auto head crop
  for icons, sizes Small 72 / Medium 144 (default) / Large 216 px (Large exceeds the recommendation, documented).
- **Installers:** `release/Walder-0.1.0-mac-arm64.dmg` (127 MB), `release/Walder-0.1.0-win-x64.exe` (107 MB), both
  pass `check:asar`; packaged mac app launched and logged `fullscreen watch armed` + both polls. 927 tests.
- **Next:** Victor installs on Mac, logs into claude.ai/chatgpt.com via tray Accounts, installs hooks, runs
  `docs/QA-CHECKLIST.md`; Windows try-out; expressions strip; possibly regenerate `out` and idle strips.

## 2026-09-08 — 0.1.1: first live QA by Victor → login + fullscreen fixes

- **Login windows failed (Victor):** (1) ChatGPT login succeeded but was never registered — main-process `session.fetch`
  sends NO cookies unless `credentials:'include'` → fixed in `http.ts`/`provider-chains.ts`. (2) Claude "Continue with
  SSO" hung — Anthropic's enterprise SSO goes through `api.workos.com` → `login.microsoftonline.com`, not on the old
  allowlist; iframes (Cloudflare, IdP widgets) were blocked too. **Policy change:** the login window (sandboxed, no
  preload) may navigate to ANY https host except loopback; non-https denied; popups re-locked; host trail logged.
  Chrome-equivalent UA on both partitions. Detection fallbacks `/api/account`, `/backend-api/me`. Accounts submenu shows
  last-check result (no identity).
- **Fullscreen never detected (Victor, Chrome+YouTube):** live probe recordings showed `get-windows.activeWindow()`
  returns Chrome's hidden toolbar strip (1728×115) in fullscreen; the content window (1728×1084 @ y=33) sits 33 px
  (menu bar) short of the top; and 3 consecutive `undefined` during the Space transition tripped the permanent
  `broken` flag. Fixes: decide over ALL windows of the frontmost app (`openWindows`), relaxed rule (full width, reaches
  display bottom, top gap ≤ 44 px), failures are "unknown" with 10 s hold + backoff, never permanent; state transitions
  logged at INFO. Known accepted false positive: Dock hidden + maximised window reads as fullscreen.
- 1012 tests. Installers `release/Walder-0.1.1-*` rebuilt, check:asar ok; published to GitHub release v0.1.1.

## 2026-09-09 — 0.1.1 live on Victor's Mac: logins OK, numbers match the dashboard; 0.1.2 follow-ups

- Victor confirmed: both logins register, 5-hour and 7-day match claude.ai's dashboard, dog renders from his strips.
- claude.ai response carries `nimbus_quill` (0 %, no reset) — not a usage window → dropped (unknown key + no reset + no
  usage). Dashboard shows a "Fable" weekly row equal to All models (shared pool) → Walder synthesises a derived
  "7-day Fable (shared pool)" row from `seven_day` when no `/fable/i` key exists; derived rows never bark.
- Victor request: petting triggers a manual refresh (60 s cooldown enforced by the poller).
- 1033 tests; `release/Walder-0.1.2-mac-arm64.dmg` published as v0.1.2 (mac only; Windows still untested).

## 2026-09-09 — user handbook (`docs/HANDBOOK.html`), and the expression-art gap it exposed

- **New:** `docs/HANDBOOK.html` — a single self-contained page for someone who has never run Walder:
  install (incl. the macOS 15 **Open Anyway** route), logins, the hooks, the face/percentage bands, the bark
  thresholds and wording, the four bubble kinds, sleep/wake, the full 22-animation dictionary with every sprite
  playing at its real tempo from `art/out/golden/*@3x.png`, the menu item by item, troubleshooting, and an
  arbitration appendix. Regenerate with `python3 docs/handbook/build_walder.py` (content in `build_walder.py`,
  widgets in `walder_parts.py`, chrome in `handbook.py` from the handbook-builder skill). Also published as a
  private Claude artifact.
- **Gap the handbook had to document as-is — fix next session.** `[6]` of `art/out/CHECK.txt` says it plainly:
  `neutral=idle_0  happy=idle_0  worried=idle_0  exhausted=idle_0`. All four per-mood idle loops point at the
  same four frames, so **anything under 95 % looks identical on screen** — no grin, no ears-down, no sweat bead.
  `expression.ts` and the sheet contract are ready for the poses; the thirteen strips contain no worried or
  panting dog, so `strips.py` has nothing to fit. Consequences:
  1. the handbook tells the reader to trust the hover card, not his face, below 95 % — that instruction should
     be removed once the art lands;
  2. `docs/QA-CHECKLIST.md` **5.3 is currently unpassable as written** ("worried (ears down, sweat bead)"); it
     should either be relaxed to "no visible change below 95 %" or left failing on purpose until the poses exist;
  3. `ear_flop`, `walk`, `tail_wag` and `hop` are drawn, validated and triggered by nothing in the app — spare
     vocabulary, documented as such rather than as bugs.
- **Next (art):** draw three new strips — a happy/grinning idle, a worried idle (ears down, and a sweat drop if
  the coat allows one), an exhausted/panting idle — then map them in `strips.py` so `idle_happy` /
  `idle_worried` / `idle_exhausted` stop aliasing `idle_0…3`. Nothing in the code changes; `pickAnimation`
  already prefers `idle_<expression>` when the sheet has it.

## 2026-09-09 — stage E: mirroring, the app-drawn decoration layer, and the tray bone

- **Why he can turn now (owner request 5).** Every strip is drawn facing left, so "look at the screen
  instead of off the edge" can only be a horizontal mirror. New pure `src/core/facing.ts` owns the
  decision — `facingFor(dogCentreX, displayBounds, previous)` with a **4 % dead band** around the
  display centre, so a dog dragged across the middle turns exactly **once** and a window nudged by a
  re-clamp or a bubble widening never turns at all. Main decides (only main knows which display the
  window is on): `syncFacing()` in `overlay-window.ts` runs at all five move chokepoints — creation,
  `reclamp` (which also covers `display-metrics-changed`, where the screen resizes around a stationary
  dog), `resize`, `resetPosition`, `dragMove` — and pushes `walder:facing:set` only on a change.
  `currentMode()` carries `facing`, so the first paint is already right; preload gains `onFacing`; the
  renderer validates with `isFacing` and keeps its current facing on junk.
- **The flip is at the blit, and the queries are mirrored, not the art.** `FrameRender.mirrored`
  does `translate(w,0); scale(-1,1)` inside `renderFrame` — an exact integer reflection at any DPR, and
  deliberately **not** part of the raster cache key, so one bitmap serves both directions. There is still
  exactly one alpha mask per frame, in art orientation: `onInk` reflects the cursor's column into art
  coordinates (`mirrorLogicalX`, after the `OFF_SPRITE` check so a near-miss keeps its grab slack on the
  correct side), and `drawHitOutline` / `spriteRectScreen` reflect the silhouette bounds so the debug
  outline and the hover card follow the flipped body. Never mirrored: bubble text, the bubble tail,
  `spriteOrigin`, `boxMetrics`, every clamp.
- **Decoration layer, with the one rule that differs from the plan (orchestrator's call).** The app draws
  a decoration **only where the sheet declares an anchor** — there is no default above-box anchor. Today's
  art still has the `?` and `z z` painted into `tilt_2`/`sleep_2`, and a default would draw a second one
  beside them, in the speech-bubble reserve, where it collides with a bark bubble's tail. Sheet schema
  therefore gains top-level `decorAnchors: {animation: {decor: {x, y}}}` — sprite px, art orientation,
  validated to name a real animation, to name a decoration that is *both* a box and a drawable animation
  of that box, to be whole pixels, and to fit **inside** the animation's box. `SpriteSheet.decorAnchors`
  is always present (`{}` on every sheet drawn so far). `contract.ts` keeps the three baked tables exactly
  as they were and adds `APP_DECOR_BY_FRAME` (`tilt_2 -> qmark`, `sleep_2 -> zz`), `BUBBLE_AS_DECOR`
  (`waiting -> qmark`, i.e. the `?` bubble is *replaced* by the sprite), `visibleDecors`,
  `decorAnchorFor` and `bubbleIsDrawnAsDecor`. **Net effect on screen today: nothing changes.** When
  stage A's glyph-less strips and `strips.py` anchors land, the same code starts drawing the glyphs
  itself, un-mirrored. The migration story is written into the doc comments in `contract.ts`.
- **Mirroring is DORMANT until stage A, and the sheet is what says so.** `mirrorReady(sheet)` in
  `contract.ts` is true only when, for every entry in `APP_DECOR_BY_FRAME`, at least one animation plays
  that frame *and* every animation that plays it anchors every one of its decorations. The overlay draws
  with `isMirrored(facing) && mirrorReady(sheet)` (memoised once per sheet load, in `setSheet`) and uses
  that one value for the blit, the decoration anchors, `onInk`, `spriteRectScreen` and the debug outline,
  so the picture and the hit test can never disagree about which way he is facing. Today's `?` in `tilt_2`
  and `z z` in `sleep_2` mirror *with* him and come out backwards — a worse bug than facing off the edge —
  so on both shipped sheets this is `false` and nothing on screen turns. When the glyph-less strips and
  their anchors land it becomes `true` on the new sheet and the mirror switches on by itself: no code
  change, no flag to remember. A half-migrated sheet (`tilt` anchored, `sleep` forgotten) stays
  un-mirrored rather than showing one correct glyph and one reversed one.
- `drawDecorations()` sits between the dog blit and the bubble: first frame of the decoration's own
  animation, `mirrored: false` (a reversed `?` is not a question mark — only its *anchor* flips, via
  `mirrorAnchorX`), positioned in whole `pixelScale` units from the dog's device origin so it is locked
  to his pixel grid, riding the pet bob, and **not** part of the hit mask.
- **Gallery** (`npm run sprites`): a "mirror (faces right)" checkbox that flips every card the way the app
  does, plus the anchored decorations drawn on the frames the app would draw them on. A card's canvas is
  now the union of its box and any anchored decoration rect (identical to the box while anchors stay
  in-box — computed as a union so a decoration hanging off the box can never be silently clipped).
- **Tray bone (owner request 6).** The 16x16 grid moved to `scripts/tray-bone.ts` and is now the plan's
  bone: rows 4–11, columns 1–14, a 2-px shaft, two lobes per end with a notch between them, and one
  column of inset so the Windows outline is not clipped. All four PNGs regenerated; read at 1x, 2x and
  at 16x — it reads as a bone, not a dumbbell. `test/tray-bone.test.ts` pins the shape properties
  (square, symmetric both ways, shaft ink per column at most half a lobe's, notch present, no border ink)
  rather than the pixels, so a redraw is free and a redraw that stops looking like a bone is not.
- **Tests 1033 → 1088** (all green; typecheck and `npm run build` green). New `test/facing.test.ts` and
  `test/tray-bone.test.ts`; `sprites.test.ts` gains the `decorAnchors` validator cases; `sync-sheet.test.ts`
  gains an app-drawn-decoration block. The baked-glyph tests there are **deliberately not inverted** — the
  art has not changed — so the new path is exercised through a temporary fixture,
  `test/fixtures/decor-anchor-sheet.ts`, which is to be deleted once `art/walder.json` carries anchors.
- **A human must still verify (packaged app, Victor):** drag him across the middle of the screen — he
  turns once, no flapping; click-through still lands on his flipped ink; the hover card anchors to the
  flipped body (it will now usually appear on his right when mirrored — expected, eyeball it); a mid-drag
  flip leaves the cursor briefly off ink (drag suppresses verdicts, so the drag must not drop); the tray
  bone at 1x and 2x on a real menu bar. The `?`/`z z` anchor checks in the plan's stage-E list cannot be
  run yet — the sheet declares no anchors, so there is nothing on screen to look at until stage A.

## 2026-09-09 — stages F–H: hide-when-idle presence, the global shortcut, and the update check

Three of the owner's seven 2026-09-09 requests, built in one worktree (`stage-GH`) while stage E did the
renderer. Plan: `~/.claude/plans/structured-chasing-sparrow.md` §F–H, implemented in its own H9 order.
**1033 → 1188 tests** (1175 on the first pass, 1188 after the review fix round at the end of this entry),
typecheck and `npm run build` green.

- **G1 — presence lives inside `Behaviour`, not in an observer.** New `SceneEvent {type:'visible', shown}`,
  `LINGER_MS = 8_000`, `setHideWhenIdle(on, now)`, `hidden` / `hideWhenIdleEnabled`. Three states documented
  in the class header (VISIBLE-BUSY → LINGERING → HIDDEN), `attention()` at the `wake()` and `pushExpression`
  chokepoints, `settlePresence()` as the last step of `settle()`, and `nextDeadlineAt()` now the min of the
  bubble ttl and the linger — so the single timer in `main/behaviour.ts` still covers everything.
  Deliberate details: turning the mode ON with nothing to say hides **immediately** (the linger is
  pre-expired, because a keypress must act now); `attention` emits its own `play:wake` when `wake()` had
  nothing to do, since a hidden dog is normally a hidden *standing* dog; and `mode`/`play` always precede
  `visible:true`, so the resize happens off screen.
  One decision beyond the plan: the **first** face of a run counts as a change, so launching with an expired
  login shows the confused dog once. Suppressing it would have left the mode's worst case — an invisible
  broken Walder — exactly as unreported as before.
- **G2/G3 — the window and the renderer.** `Overlay.setVisible`/`isShown` behind a `wantShown` + `ready` pair:
  a `visible:false` that arrives before `ready-to-show` suppresses the initial show outright rather than
  hiding a window that already flashed. `showInactive` only, never `show`/`focus`. `main/behaviour.ts` gains
  `hideWhenIdle()`/`onHidden()` and applies the stored preference **as a setter call** (the constructor option
  alone would leave him up for one linger at every launch). `visible` is acted on *and* forwarded — the
  renderer stops its own animation timer, which nothing else would, because `backgroundThrottling: false`
  keeps a hidden window ticking at full cadence — and drops the hover state, because a hidden window sends no
  `mouseleave`. `index.ts`: one `setHideWhenIdle(on)` for the checkbox and the shortcut, and both
  `second-instance` and `ensureOverlay` now consult `behaviour.isHidden()` instead of re-showing a
  deliberately hidden dog.
- **F/G6 — the shortcut.** `core/shortcuts.ts` holds eight vetted presets, each with a `darwin` and an
  `other` accelerator so `Command` never reaches Windows and `Control+Alt` (= AltGr on the Danish layout)
  never does either. Defaults per the owner's decision: **⌃⌘W** on macOS, **Alt+Shift+W** on Windows,
  knowing Alt+Shift is the input-language switch there — README notes it in one line and points at
  `Shift+F9` / `Ctrl+Shift+F12`.
  **Smoke test on this Mac** (throwaway Electron script, `globalShortcut.register` on each candidate): all
  eight presets returned `true`; `Super+W` registered but **`Control+Super+W` was REFUSED on macOS too**, and
  `isRegistered()` then lied and said `true` — so `Super` is excluded on both platforms, not just Windows,
  and `looksLikeAccelerator` rejects it outright.
  `main/shortcut.ts`: try/catch around `register` (a malformed accelerator throws rather than returning
  false), `false` → `'in-use'` with **the setting kept** and one `warn`, release-before-re-register (otherwise
  re-applying the same combination reports itself as in use), `dispose()` on `will-quit`, and a failure that
  never blocks startup.
  Beyond the plan: on Windows the default preset and the explicit `Alt+Shift+W` one are the same keys, so
  `shortcutPresetsFor(platform)` de-duplicates — two radio items with one accelerator would both show a dot.
- **G5 — settings.** `hideWhenIdle:false`, `hideShortcut` (platform default), `checkForUpdates:true`,
  `updateNotifiedVersion:null`. **Neither string is constrained in the JSON schema**, and a test asserts the
  absence of `pattern`/`minLength`/`enum`: `clearInvalidConfig: true` wipes the *whole* settings file on any
  schema failure, so a pattern on the shortcut would cost the owner his position memory, size and coat. The
  validation is `readHideShortcut()`, exactly as `readSize()` does it.
- **G4/H4/H5 — the menu.** `Hide when idle` (checkbox, `accelerator` for display, `registerAccelerator:false`)
  and `Shortcut ▸` (radios, a disabled `Custom: …` row for a hand-edited value, a disabled status line only
  when registration failed). `Claude 5-hour: 63% used` under the header **while the mode is on only** — with
  the dog hidden there is no face and nothing to hover, so that line is the mode's entire compensation;
  `Claude 5-hour: ?` when there is no number, never `0% used`. Update block above `Quit`: the four-state
  `updateMenuLine` item plus `Check for updates automatically`. Final order per plan H5.
- **H1/H2 — the update check.** `core/semver.ts` (strict and total: the version comes out of a remote API
  response) and `core/update-check.ts` — 6 h interval, 60 s first-check delay so it is not in the launch
  burst, 1 h retry floor, 10 s timeout. **The one security rule: `html_url` from the API is pinned to
  `https://github.com/ViuMP/walder-releases/` and anything else falls back to the releases-page constant**,
  because `shell.openExternal` hands a URL to whatever the OS registered for its scheme. `index.ts` checks the
  same prefix again at the point of use and holds the only `shell.open*` call in the app.
  `main/update-check.ts` is Electron-free like `poller.ts`: one timer off `nextCheckAt`, the injected
  `fromFetch(net.fetch, 'omit')` adapter (timeout, 1 MB cap, `redirect: 'manual'`), and every failure a `vlog`
  + `failed` state — **never a `warn`**, since offline wifi and GitHub's rate limit are not things the owner
  can fix, and the log file he is asked to send must not be full of them. A test asserts `console.warn` is
  never called across a 403, an HTML page and a timeout.
  Wiring detail worth keeping: `updateNotifiedVersion` is written **before** `behaviour.onUpdateAvailable`,
  so a crash between the two costs at most one un-shown notice rather than repeating the bubble for the whole
  life of that version.
- **H3 — the fifth bubble kind.** `BubbleKind` gains `'update'` and `updateText(v)` = `"0.1.3 is out"`; queued
  behind everything (a hook's bubble splices in *front* of it), one at a time with the latest version winning,
  12 s, perk animation, outranked by a bark and not re-queued afterwards. `contract.ts`'s `BUBBLE_DECOR` is a
  `Partial<Record<…>>` so it needed no change, and there is no exhaustive `switch` over `BubbleKind` anywhere.
  **`docs/HANDBOOK.html` still says "four bubble kinds" and needs regenerating** (`python3
  docs/handbook/build_walder.py`) — not done here, it is the art stages' script.
- **H6 — `npm run release`** (`scripts/publish-release.ts`): `execFileSync` with argv arrays only, imports
  `UPDATE_REPO` from core so app and script cannot drift, refuses to publish without installers for *this*
  version (`release/` accumulates, and an old `.dmg` on a new release is a download that installs the wrong
  build), never uploads `latest-mac.yml` / `builder-debug.yml`, never `--generate-notes`, stops on an existing
  release unless `--clobber`, and detects an empty release repository with the two commands that fix it.
  `-- --dry-run` prints the `gh` command. **Not run against GitHub** — the repo does not exist yet
  (owner action: `gh repo create ViuMP/walder-releases --public` plus one commit).
- **H7 — docs.** README: the fourth intro bullet, a new "Hiding him until he has something to say" section
  (six triggers, the 8 s linger, pet resets it, no hover card while hidden, the menu percentage line, both
  platform defaults, the Alt+Shift caveat and the collision-free alternatives, what "already used by another
  app" means), `api.github.com` added to Privacy with the opt-out, a rewritten Updating section, two new
  Troubleshooting rows, `npm run release` in the developer table, and three new `src/core/` entries.
  `docs/QA-CHECKLIST.md` §9 (20 rows, 22 after the fix round) plus three new "could not verify" entries.

### Review fix round (same day, eight items)

A review of the above found three real bugs and five smaller things. Where a fix contradicts a bullet
above, the bullet describes the first pass and this describes the code.

- **The expression path did not reconcile the box** (`core/behaviour.ts`). `pushExpression` called
  `attention()` directly, and `attention` never touches `currentBox` — so with the mode on, a film playing
  and the dog curled up and hidden, a face turning *confused* emitted `play:wake` + `visible:true` while the
  box was still `sleep`: a stand-box animation inside the tiny sleeping window, on top of the video, which
  `wake()`'s own comment forbids. Now routed through a new `askForAttention()` → `wake()` (box, stretch,
  show) when he is hidden, and to plain `attention()` otherwise — a *visible* dog must not stand up and sit
  back down mid-film.
  That exposed the second half: `settle()` put him straight back to sleep in the same batch. So **presence is
  now decided before the box, not after it** (`settlePresence` moved ahead of the box block) and `wantsSleep`
  gained `lingerUntil === null`. The rule that falls out is uniform and simpler than what it replaced: **a
  dog on screen in this mode is a dog standing**; he curls up *as he leaves*, in the batch that hides him
  (`visible:false` first, then `mode:sleep`, so the resize is behind a hidden window). This changed one
  existing behaviour on purpose — a bark that ends mid-film used to curl him up immediately and linger
  asleep; QA 9.20 was rewritten and 9.21 added.
- **The launch `visible:false` never reached the renderer** (`main/ipc.ts`, `overlay-window.ts`,
  `renderer/overlay.ts`). It is emitted synchronously inside `createBehaviour`, before the page loads, and
  `ipc-bridge` replays only the sheet — so a Walder launched with the mode on animated an invisible dog at
  full cadence for the whole session (`backgroundThrottling: false`), and a renderer rebuilt by
  `ensureOverlay` did the same. Presence is now *state* on `ModePayload` (`hidden: boolean`, from
  `Overlay.isShown()`, i.e. `Behaviour.hidden` at one remove), carried by both `settings:get` and every
  `mode:set`, and `applyMode` feeds it through the same `applyScene({type:'visible'})` path as the event —
  which is idempotent, so the repetition is free.
- **`visible:true` landed before the bubble** (`core/behaviour.ts`). The window grows for a bubble and
  resizes for a box, both in main, so showing it first meant one frame of a narrow, bubble-less dog.
  `attention` now records `pendingShow` and `settle` flushes it as the **last** event of every batch;
  `settlePresence` drops a `visible:false` that would cancel an unflushed show, which is what keeps the
  "never two identical `visible` in a row" invariant true by construction.
- **`--dry-run` reached the network** (`scripts/publish-release.ts`). `gh auth status`, the empty-repo
  `gh api` probe and `gh release view` all ran *before* the flag was consulted — so the flag you type when
  you are not sure could die on "you are not signed in" without ever printing the command it was asked
  about. The steps are now planned up front by a pure exported `ghPlan()` (a dry run's plan is one local
  call, `gh --version`), `main` runs only what the plan names, and every local check comes first.
- **The disabled update check overwrote an `available` state** (`main/update-check.ts`). The skip assigned
  `state` directly, past `publish()`, so a six-hour wakeup after finding 0.1.3 reverted the menu to "Check
  for updates now" with the update still un-installed. `state` is now left alone and the timer re-armed with
  an explicit due time — necessary, because `nextCheckAt({kind:'never'})` is already in the past by then and
  would have spun the timer at 1 ms for the rest of the run.
- **`checkNow()`**: a click that lands while a check is in flight returns `false` **without stamping the
  cooldown** (charging a minute's wait for a click that did nothing, with nothing in the menu to explain
  it). And it now runs the request **regardless of the on/off setting** — the owner asked in so many words,
  and the setting is about traffic Walder starts on its own. README's two "no request, ever" sentences and
  QA 9.19 were amended to say so.
- Nits: `tray.ts` names the `wait + 100` menu-rebuild slack (`COOLDOWN_REBUILD_SLACK_MS`); the `html_url`
  pin gained the four hostile cases it was missing (`javascript:`, scheme-relative `//github.com/…`, an
  uppercase `HTTPS://GITHUB.COM/…`, and the `walder-releases.evil` lookalike the prefix's trailing slash
  exists for).

**What a human still has to verify** — all of it is in QA §9, and three items are things no build session
could reach: (1) **the accelerator glyphs actually rendering in a tray menu** — `⌃⌘W` on macOS and
`Alt+Shift+W` on Windows are set as `accelerator` with `registerAccelerator:false`, which is unit-asserted,
but nobody has ever seen a Walder menu; if a platform does not draw it, the fallback is the label text;
(2) **the shortcut firing while another app has focus**, and the "already used by another app" path, which
needs a person at a keyboard; (3) **the real GitHub call and `npm run release`** — the checker has only run
against `test/fixtures/github-release-latest.json` and a stubbed `HttpFetch`. And, as ever, **everything on
Windows**: the `other` half of every preset, the Alt+Shift language-switch clash, and whether `Alt+Shift+W`
is usable at all there.

**Follow-up 2026-09-10 — the empty releases repo read as a permanent failure.** The first real call to
GitHub found the one case the fixture could not: `ViuMP/walder-releases` exists and is public but has
published nothing, and `GET /releases/latest` answers **404** for that. The shared `classifyHttp` maps 404
to `endpoint-changed`, so the check recorded `{kind:'failed', detail:'HTTP 404'}` and the tray read "Last
check failed (hh:mm)" forever — a lie about a healthy app with nothing newer to install. Fixed in the pure
layer: `core/update-check.ts` gains `NO_RELEASES_STATUS` and `isNoReleasesResponse`, and `main` consults it
*before* `classifyHttp`, publishing `up-to-date` and logging `no releases published yet`. The special case
is deliberately narrow — 404 only, not redirected, not truncated, and the body must be GitHub's JSON object
(a captive portal's 404 sign-in page stays a failure) — and it lives **only** on this endpoint: a 404 from a
usage provider still means the API moved. GitHub returns the same 404 for "no releases" and "no such repo";
the ambiguity is accepted because the repository is a compile-time constant shared with
`scripts/publish-release.ts`. New QA row 9.15a covers the pre-first-release state.

## 2026-09-09 — stages A–C: the art pipeline for the v4 strips, the mood blinks, and the dapple coat

Owner requests 2, 3 and 4 (missing expressions, dapple coat, a less distracting idle) are all one change
to `art/strips.py` plus a scheduler change and a sheet-schema change. **The v4 strips do not exist yet** —
Victor is generating them one at a time — so every piece below had to work *before* and *after* they land,
and be testable in both states.

- **The transitional rule, and the diff that proves it.** With an empty `v4/` tree the pipeline reproduces
  the 0.1.2 sheet: the legacy 4-frame idle plus the legacy blink strip, today's timings, the legacy
  `tilt`/`sleep` with their baked glyphs and **no `decorAnchors`**, and the three mood idles aliasing
  `idle`. `diff` against the pre-change `art/walder.json` is **one hunk — the removed `ear_flop` block**
  (15 lines) and nothing else. `ear_flop` was an alias of `idle_rare` referenced by nothing but a stale
  gallery comment and one handbook card; both are gone, and `docs/handbook/build_walder.py` would have
  crashed with a `KeyError` had the card stayed (it reads the sheet directly), so `HANDBOOK.html` is
  regenerated — a 2-line diff.
- **A1 — three tables instead of one.** `SOURCES` (1 strip = 1 animation, hard-coded count) is replaced by
  `STRIP_FRAMES` (how many dogs are in a strip), `SET_DIRS`/`LEGACY_SOURCES` (which file, per coat set) and
  `ANIMATIONS_*` (which frames in which order at what tempo) — **the only source of timing**, replacing
  `TIMING`. Build-time asserts, before a pixel is read: every `"strip:index"` reference is in range, every
  resolved strip is used by at least one animation, no animation is both `loop` and `hold`. Frame *order* in
  the JSON is deliberately 0.1.2's, so a reordering cannot hide a real change in a whole-file diff.
- **A2 — one strip, three animations.** The six-frame idle strip yields `idle` = `[0,1,2,1]` @ 375 ms (a
  1.5-second lap, three times slower than 0.1.2 — the lap time *was* the distraction; there-and-back because
  a saw-tooth reads as a twitch), `blink` = `[3,4,3]` @ 83 ms (symmetric so it splices back without a pop,
  both frames drawn at rest so the chest does not jump) and `idle_rare` = `[0,5,5,0]` @ 125 ms. All three
  from ONE image, so they can never disagree about what the dog looks like — which is the bug the old
  separate blink strip had.
- **A3 — decoration provenance is now explicit, and checked.** The standalone `?` and `z z` are pinned to
  the LEGACY `tilt`/`sleep` illustrations for good (loaded decoration-only: frames not emitted, excluded
  from the common scale), because the regenerated strips deliberately do not draw them and there is nowhere
  else to get them. `--report` lists every non-dog component per frame, and a **v4** strip outside
  `EXPECTED_DECOR = {pet, idle_worried, bark, out, wake}` that carries one **fails the build**. That is the
  point: `tilt` and `sleep` are being redrawn precisely to remove a glyph, so they are where Firefly is
  most likely to put it back, and a baked `?` is mirrored backwards on half the screen with nothing in any
  log. Legacy strips are reported but never failed — they are the approved 0.1.2 art, glyphs and all.
- **A4 — `SLEEP_DECOR_HEADROOM_ROWS = 18`,** added only when the sleep strip is glyph-less. The fullscreen
  sleep window is sized from the sleep box and has no reserve of its own, so removing the drawn `z z` would
  shrink the box to ~61x40 and leave the app's own `z z` nowhere to go. Eighteen rows is exactly what the
  owner's glyph occupied, so the box stays 61x58 and the picture is identical either way. Padding a strip
  that still *has* the glyph would grow the box to 76 rows and float the dog, hence the condition.
- **A5 — anchors by arithmetic, not by hand.** New `--measure-decor` reports where the owner's own baked
  glyphs actually sat (the `?` at rows 10–21 / cols 24–31 of `tilt_2`; the `z z` at rows 14–29 / cols 43–64
  before the sleep crop) and converts that into two numbers per glyph in **dog-size units** — the offset
  from the reference frame's centre-of-mass column and topmost ink row to the glyph's top-left, in multiples
  of `k`. Those seeds are `DECOR_ANCHORS`; `decorAnchors` in the sheet is derived from them, so the file's
  "no per-frame hand-tuning" principle holds and the anchors survive a box change or a new coat set. They
  are emitted **only for glyph-less strips**, which is the whole migration in one condition: no anchor means
  `mirrorReady` stays false and stage E's mirror stays off while the glyphs are still in the art.
- **B1/B2 — the moods blink, in their own faces.** Each five-frame mood strip yields `idle_<mood>` @ 375 ms
  and `blink_<mood>` @ 83 ms. `src/core/anim-schedule.ts` is now **name-derived**: `blinkFor(base, has)`
  maps `idle` → `blink` and `idle_<mood>` → `blink_<mood>`, `rareFor` stays on the neutral idles (moods
  blink but never ear-flick — a worried dog flourishing is a mixed message), `idleExtras(base, has)`
  returns the pair of names and `canInterject(base, has)` is "either is non-null". `INTERJECTABLE_LOOPS` is
  deleted: `sleep`/`out`/`confused` are excluded by not being idle loops, rather than by a list somebody has
  to remember to update. This is what fixes the handbook's finding — three of the four healthy moods were
  unblinking stares, because the one blink was drawn from the neutral pose and playing it over a worried
  face would have read as him cheering up and back.
- **A bug found while doing it: `onIdleLoop` now ARMS an unarmed blink.** `initIdle` runs once, when the
  sheet arrives, and whether a blink exists depends on which mood is running. A dog who happened to be
  worried at that moment got `blinkDueAt: null` and kept it — so he never blinked again in *any* mood for
  the rest of the session. The timer is now a property of the loop that is actually running.
- **C1/C5/C6 — the dapple coat is a frame SET, not a palette.** A palette remap cannot express irregular
  black blotches, so the sheet grew `frameSets` (a complete alternative drawing of every frame),
  `paletteFrameSets` (`silver-dapple` → `dapple`) and a `silver-dapple` palette, placed LAST so it is last
  in the Colour menu and emitted only when its set was actually built. Both default to `{}` so every
  earlier sheet validates unchanged. `parseFrameSets` runs each set through `parseFrames` and then insists
  the sets are *interchangeable* — exactly the base set's frame names (the message names the first
  missing/extra one), in the same boxes, at the same dimensions — because the coat switcher swaps sets
  mid-animation and keeps the frame index. `framesFor(sheet, palette)` in `contract.ts` is the one call
  every renderer makes instead of reading `sheet.frames`; unknown coat → the base set.
- **C2 — one scale across every coat.** A single global `k`/`anchor_x` over all present sets, so the dog is
  the same on-screen size in both coats; the sleep box is the union across sets plus the headroom; and every
  frame's tight bounding box is compared with the base set's, **warn above 3 %, fail above 5 %** (a check
  that now runs on every build, not only under `--report` — it used to live inside the report function).
  The dapple set is skipped-with-reasons unless `--require-set dapple`, so golden work is never blocked.
- **C4 — the background detector is per set, and the golden set does NOT move.** A border-colour-keyed
  flood fill (median of the outer 8-px ring, OKLab tolerance 0.06 / 0.10 for the fringe) was added for the
  dapple strips, whose silver base coat the old "achromatic mid-grey" rule would eat as background — which
  is why their prompts ask for flat green `#3FA34D`. **Verified and it is not byte-identical on the legacy
  strips:** all 48 frames change, ~20,100 cells in total, and the `qmark`/`zz`/`sleep` boxes each grow a
  row. So per the plan's fallback, `legacy` stays the golden set's default (`BG_DETECTOR_BY_SET`) and the
  new rule is opt-in per set; `--legacy-bg` forces the old rule everywhere.
- **C3 — the `silver-dapple` ramp is SEEDS.** Read off Victor's reference photograph, marked as such in the
  code, and to be resampled (cluster medians over the first dapple `idle` strip) before the coat is called
  finished. It is also deliberately **not** monotonic in luminance: a dapple dog is cool silver, warm tan
  points and near-black blotches at once, and one luminance order would turn every tan brow grey.
- **The path casing is fixed.** `STRIPS = ROOT / "design" / "references" / "strips"` — lower case, as git
  tracks it. The old `"Strips"` worked only on this case-insensitive Mac; on a case-sensitive checkout every
  strip vanished and the build failed with "matched 0 files".
- **`art/render.mjs`** gains checks **[9]** frame-set parity, **[10]** palette → set (including an
  unreachable-set failure), **[11]** anchors in range; and renders every per-frame PNG, contact sheet and
  expressions strip **from the set its palette names** — so `expressions_silver-dapple@2x.png` really is the
  dapple dog. Verified `CLEAN` on both the legacy-only sheet and a synthetic two-set one.
- **`npm run sprites`** paints through `framesFor`, counts frame sets in its summary line, and gains a
  **"decoration anchors"** checkbox that crosses every declared anchor and flips it with the mirror — the
  anchors are the one part of the sheet nobody can check by looking at the result. `npm run sync:sheet` now
  prints the frame sets and the anchors, because a second coat is invisible in the frame count.
- **Testing the "after" path with no art: `art/tools/synth_strip.py`.** It lifts the dog out of a legacy
  illustration, stamps him N times onto a flat canvas (grey for golden, green for dapple), writes that into
  a throwaway `v4/` tree under `art/out/synthetic/`, points `strips.py` at it and asserts the result —
  **138 checks, CLEAN**: A2's tables and tempi, B1's per-mood pairs with no `idle_rare_<mood>`, the absence
  of `ear_flop` and of any separate-blink-strip frame, the 18-row sleep reserve measured off the emitted
  frames, every anchor in-box, a restatement of the app's own `mirrorReady` rule (so "the mirror switches
  itself on" is asserted rather than hoped for), frame-set name/box/dimension parity, the glyph sprites
  shared verbatim, and the border detector finding the green ground where the grey rule finds nothing at
  all. Worst cross-set bounding-box difference between the two fabricated sets, each on its own ground
  through its own detector: **0.0 %**. The fabricated PNGs never touch
  `design/references/strips/v4/` — that is the owner's drop box, and a fake dog in it would be
  indistinguishable from a real one.
- **Review round, 2026-09-10 — nine fixes, one real bug on screen today.** In order of what they cost:
  - **Walder stopped blinking in his default state.** `pickAnimation` answers `idle_neutral` for the
    middle usage band, `blinkFor` derived `blink_neutral` from it, and no sheet has ever carried one (the
    legacy table omits it deliberately — it would be the same two frames under a second name). So the one
    loop he is in most of the day was the one loop with no blink. Both `NEUTRAL_IDLES` now fall back to
    plain `blink`, mirroring how `rareFor` already treats them; asserted against the **real shipped
    `src/sprites/walder.json`** rather than a hand-written predicate, because a hand-written predicate is
    what let this through.
  - **A mood strip dropped on its own was taken for the neutral idle.** `"idle" in "idle_happy.png"`, so
    `find_in`'s fuzzy fallback silently swapped the base loop for the happy one at the wrong frame count;
    two mood strips made it "matched 2 files" and stopped the build. Substring matching may no longer
    cross a strip name: a name that is the beginning of another one requires the exact `<strip>.png`, and
    a file named exactly after some other strip is never a candidate.
  - **A `?` *touching* the dog passed every gate.** `EXPECTED_DECOR` only sees a detached component; a
    glyph welded to an ear is the same blob as the dog, so it was baked into `tilt_2`, the anchors were
    emitted anyway, `mirrorReady` flipped true and the app drew a **second** `?`. `check_glued_glyphs`
    now compares each v4 `tilt`/`sleep` frame against its own neighbours — top ink row more than 8 % of a
    dog-height above the lowest-topped frame, or bounding box more than 6 % over the strip's median — and
    fails naming the frame. It is a heuristic and says so, in the failure text and in `v4/README.md`: the
    tilt and sleep cards in `npm run sprites` are still the last word.
  - **`--require-set dapple` could not be satisfied.** While the golden idle is legacy, `resolve_set`
    also loads the separate legacy `blink` strip, and the readiness comparison then demanded a
    `dapple/blink.png` that cannot exist. A complete non-base set behind a legacy base idle is now its own
    state — "dapple is waiting for golden/idle.png" — and deliberately not a `--require-set` failure,
    because nothing in the dapple folder is wrong.
  - **A plain run now prints one summary block** (which strips fell back to legacy, which anchors were
    emitted, `mirrorReady: yes/no` **and why**), so dropping a strip has a report that is not eighty lines
    of `--report`; and `--require-set` is validated *first*, so a typo fails immediately with the valid
    names instead of quietly requiring nothing.
  - **Four holes in the harness itself.** Two assertions compared a constant with itself (the sheet's
    `expressions` echoing `S.EXPRESSIONS`; the golden detector's name) and now check the emitted sheet and
    the configured detector's behaviour, including that `expressions` covers exactly the six names
    `src/core/expression.ts` knows. The golden-only run asserts the *negatives* (no `frameSets`, no
    `paletteFrameSets`, no `silver-dapple` palette). The app's decoration table is **parsed out of
    `src/sprites/contract.ts`** instead of retyped, and `blink_1` is covered as well as `blink_0`. And A4
    is now pinned against the **real** legacy art: the glyph-less sleep dog plus the 18-row reserve
    measures exactly **61x58**, the box 0.1.2 shipped, so a v4 sleep pose that would resize the fullscreen
    sleep window is caught rather than discovered on screen.
- **Tests 1088 → 1136** (all green; `npm run typecheck`, `npx vitest run`, `npm run build`,
  `python3 art/strips.py --report`, `node art/render.mjs` → `RESULT: CLEAN` all green on the legacy-only
  tree). New `test/fixtures/frame-set-sheet.ts`; `anim-schedule.test.ts` rewritten around the derived names
  and the self-arming blink; `sprites.test.ts` gains the `frameSets`/`paletteFrameSets`/`framesFor` cases;
  `expression.test.ts` gains the `pickAnimation` cascade tests the plan flagged as missing;
  `sync-sheet.test.ts` gains a frame-set block over the real sheet. The baked-glyph and
  `decorAnchors: {}` tests there are **still not inverted**, and correctly so: the art has not changed yet.
- **What is DORMANT until the art lands.** `ANIMATIONS_IDLE_V4`, every `blink_<mood>`, all three
  `decorAnchors`, the whole `frameSets`/`paletteFrameSets`/`silver-dapple` path, the border-keyed detector,
  the cross-set size check, and — through `mirrorReady` — stage E's mirror and app-drawn glyphs. All of it
  is exercised by `synth_strip.py`; none of it is exercised by the shipped sheet. Nothing on screen changes
  today.
- **What a human must verify in `npm run sprites` once the strips land (Victor):** the idle lap looks
  *still* (this is the "less distracting" test, and 375 ms is a judgement call — say if it is now too slow);
  the blink splices in without a chest pop; worried and exhausted blink in their own faces rather than
  flashing neutral; `?` and `z z` sit where he drew them (turn on **decoration anchors** and check the
  crosses, then turn on **mirror** and check they flip to the other side of the head); the coat switcher
  shows the dapple dog at the same size as the golden one, and switching coats mid-animation does not make
  him jump; and the **golden gallery needs re-approving once** when the dapple set first lands, because one
  common scale across both sets can lower `k` slightly and re-quantise the golden frames. Also worth a look:
  `art/out/expressions_silver-dapple@3x.png` beside `expressions_golden@3x.png`.
- **Deferred, not done here.** `docs/QA-CHECKLIST.md` 5.3 still describes the old aliased moods, and the
  handbook's note that "all four mood idles are the same frames as `idle`" becomes false the moment the mood
  strips land — both are on the plan's own docs list, not stage A–C. The dapple ramp still needs resampling
  from real art.

## 2026-09-10 — Stage IV: the hover card in three sizes (W2 builder, 1363 tests)

- **Exists:** new pure `src/core/card-layout.ts` — `CardSize`/`CARD_SIZES`/`DEFAULT_CARD_SIZE='large'`,
  `isCardSize`, `CARD_WIDTH {large:300, medium:250, small:200}`/`cardWidthFor`, the `CardModel`
  (`header | sections[{sourceLine, statusLine, rows[]}] | footer`) and `cardRowsFor(snapshot, size, now)`.
  `SERVICE_LABELS` and `accountStatusLine` MOVED here from `tray.ts` (re-exported there, so the menu's
  import and `tray.test.ts` are unchanged): at Medium and Small the card has no source line, so its status
  note must name the service, and two copies of that wording would let the menu and the card disagree.
- **Content rules:** Large = today. Medium = no header, no source lines; bars and resets kept; a status note
  only when the source is not `ok`, in the menu's `Claude: login needed` form. Small = one line per window
  (`label  63%`), no bars/resets/`(shared pool)`/header/source.
- **Judgement call, flagged for the audit:** the plan specifies the muted age footer for Medium; I applied it
  to **Small as well**. Small has no header either, so without it a stale card would present unknown-age
  numbers as current — the rule the plan invokes when it asks for the footer at all. It appears only when the
  snapshot is stale or absent.
- **Renderer** `panel.ts` is now a painter with no data decisions in it (`paint(cardRowsFor(...))`,
  `#card[data-size]`), which matters because it is the one file vitest cannot reach (node env, no jsdom).
  `panel.html` gains per-size `--pad`/`--gap` blocks, `.section + .section` (and `.head + .section`) for the
  dashed rule that used to hang off the source line, and `.foot`.
- **Plumbing:** `CH.cardSizeSet` (its own channel — `usage:update` also feeds the bark machine),
  `SettingsPayload.cardSize` for the first paint, store key `cardSize` (schema: plain string, **no enum** —
  `clearInvalidConfig` would wipe the whole file; `readCardSize` validates), tray radio submenu **"Card size"**
  directly under "Size" (`applyCardSize`: store + dep + refresh, and deliberately NOT `onGeometryChanged`,
  which hides the card the owner is comparing sizes with).
- **`PANEL_WIDTH` removed** (callers use `cardWidthFor`); **`PANEL_MIN_HEIGHT` 40 → 24**: a one-row Small card
  measures ≈41 px and `parsePanelSizePayload` *drops* out-of-range payloads, so the old floor would have left
  the window at 220 px with a small card floating in it and nothing logged.
- **Two adjacent hover-panel fixes:** `hoverLeave()` now hides unconditionally (macOS `isVisible()` is false
  for an occluded window and true for one on another Space — it cannot answer "can the owner see this"), and
  `hoverEnter` no longer re-arms the 250 ms timer on a rect change. The renderer sends `hover:enter` on every
  frame that moves the ink, and `blink` (83 ms) / `tail_wag` (100 ms) both starved that timer indefinitely —
  the card never appeared at all while the dog was blinking.
- **Verified:** `npm run typecheck`, `npx vitest run` (1316 → 1363, +47), `npm run build` all green.
  New `test/card-layout.test.ts` (6 fixtures × 3 sizes) plus store / tray / ipc-payload / hover-panel updates.
- **Not done here:** the renderer has no DOM test and cannot have one — the three layouts must be *looked at*
  (QA §3.4a–3.4e). Small's dropped `(shared pool)` marker is a real information loss, documented in the README.

## 2026-09-10 — Stage V.1: permanent instrumentation for the full-screen card (1363 tests)

- **Exists:** `vlog('hover:enter', rect)` / `vlog('hover:leave')` in `ipc-bridge.ts`; in `hover-panel.ts`,
  `panel shown {isVisible, bounds, display, cursor, fullscreen}` after **every** `showInactive()`,
  `panel hidden` in `hoverLeave`, and `panel re-placed (already visible)` in the early-return branch.
  `createHoverPanel({isFullscreen})` is wired to `behaviour.isFullscreen()` in `index.ts`.
- **Why these four lines, and why they stay:** the failure ("the card does not appear over a macOS
  full-screen page") cannot be reproduced off the owner's Mac, and the three candidate causes are told apart
  *only* by which lines appear. No `hover:enter` at all ⇒ the renderer never saw the mouse on that Space.
  `panel shown` with `isVisible: true` and sane bounds, or a stream of `panel re-placed (already visible)`,
  while the owner sees nothing ⇒ the window was ordered in on the wrong Space (Electron's `isVisible()` is
  true for such a window, which is why app-side state cannot detect this).
- **Verified:** typecheck / 1363 tests / build green. The log *text* is not asserted — this suite installs no
  log sink, and `vlog` is silent unless Developer ▸ Verbose log is ticked.

## 2026-09-10 — Stage V.2: the full-screen experiment switch (1374 tests)

- **Exists:** pure `panelExperimentFromEnv(env) → 0..6` in `hover-panel.ts` (anything unparseable → 0, so a
  typo cannot silently arm a different experiment), read **once** in `index.ts` and passed to
  `createHoverPanel`. All six candidates are guarded by `isMac`: 1 re-asserts
  `setVisibleOnAllWorkspaces(true, {visibleOnFullScreen, skipTransformProcessType})` + the level before each
  show; 2 omits `type:'panel'` (keeping `roundedCorners:false`); 3 pre-shows once at `ready-to-show` with
  `setOpacity(0) → showInactive → hide → setOpacity(1)`; 4 `moveTop()` after the show; 5 asks for
  `screen-saver` + 1; 6 = 2 and 3 together.
- **The test fake was rebuilt to record rather than swallow.** `setVisibleOnAllWorkspaces` now keeps its
  arguments and its position in the call order — it did not before, which is why the
  `{visibleOnFullScreen: true}` flag the whole feature rests on had never been asserted. It also records
  `setAlwaysOnTop`, `moveTop`, `setOpacity`, `once('ready-to-show')`, `webContents.send`, `getBounds`, and can
  be told to *lie* about `isVisible()` (the macOS reading that made the unconditional `hide()` necessary).
- **Verified:** typecheck / 1374 tests (+11) / build green. Every experiment is asserted for what it does
  *and* for the order it does it in; experiment 3 leaves `isShowing() === false`; the workspace flag is
  asserted at creation for all seven values.
- **Owner's part (QA §6.12):** run `WALDER_LOG=1 WALDER_PANEL_EXPERIMENT=<0-6> npm run dev`, hover the dog
  over full-screen Safari, and report which number shows the card plus the log lines around it.
- **Stage V.3 is NOT in this branch**, by instruction: it hard-wires the winner, deletes
  `panelExperimentFromEnv` and the env var, and pins the surviving calls — it waits for the owner's answer.

## 2026-09-10 — Stage I: the Claude window whitelist, and the key-dump diagnostic (W1, worktree `w1-whitelist`)

Owner requests 4 (hide unlisted usage trackers, "no Amber ladder") from the PART II interview. Built in
isolation from `main`, alongside a parallel hover-card builder touching different files.

- **The bug, exactly.** On 2026-09-10 the owner's account started reporting a fourth Claude key —
  `amber_ladder`, `{ utilization: 0, resets_at: <month-end> }` — beside `five_hour`, `seven_day` and the
  already-known `nimbus_quill`. `looksLikeWindow` (`src/core/buckets.ts`) was a *keep-by-default* rule: an
  unknown key survives if it has a reset time or nonzero usage, written that way so a genuinely new Claude
  window would appear without a Walder release. It did exactly what it was built to do, and the result was
  a permanently empty "Amber ladder 0%, resets in …" row sitting next to the 5-hour window the owner actually
  watches. A keep-by-default rule cannot tell a new *allowance* from a new *codename* — only a name can.
- **The fix inverts the policy.** `CLAUDE_WINDOW_MAP` (`five_hour`, `seven_day`, `seven_day_opus`,
  `seven_day_sonnet`, `seven_day_fable`, each with a label and a display priority) plus `KNOWN_PATTERNS` —
  `^seven_day_[a-z0-9]+(?:_[a-z0-9]+)*$` for a per-model weekly window Walder has never named, and `/fable/i`
  because `withDerivedFableRow`'s own contract says any spelling of a Fable key must win over the derived
  mirror — are now the **only** way onto the card. `isAllowedClaudeWindow(key)` decides; `claudeSpecFor(key)`
  supplies the label/priority for an allowed-but-unmapped hit, same humanising + substring-priority heuristic
  as before. `IGNORED_KEYS` (`nimbus_quill`) still short-circuits before the whitelist is even consulted —
  dropped silently, no log line, because it is already understood. Everything else that fails the whitelist
  is reported once through the new `ClaudeParseOptions.onIgnored` (shape only — a key name, whether it had a
  usage number, and a bare `YYYY-MM-DD` reset date, never the payload) and then dropped, same as before.
  `Bucket` gains an optional, currently-unused `kind?: 'window' | 'money' | 'credits'` — Stage III's type,
  introduced now so that stage does not have to revisit every place `Bucket` is threaded through.
- **The key-dump diagnostic (Stage II.1, pulled forward — it is value-free logging and belongs with the
  whitelist).** `src/main/usage-diagnostics.ts` (pure, Electron-free): `ignoredWindowLine` and `keySetLine`
  format the two log lines; `once` gates each to print a single time per run rather than once per
  three-minute poll. `provider-chains.ts` wires both into all three usage providers through module-level
  `once` closures mirroring `uaApplied`'s "once per partition, not once per poll" shape — `emitIgnoredWindow`
  dedupes on the key **alone** (the same unknown key from two Claude providers is one fact, not two);
  `emitKeySet` dedupes on `(provider, sorted key set)`, so a provider whose payload shape actually changes
  logs again. `ClaudeOauthDeps`/`ClaudeWebDeps` gained `onIgnoredWindow` and `onUsageKeys` (called with the
  sorted top-level keys of every payload that *did* parse); `ChatGptWebDeps` gained `onUsageKeys`, called
  only for the winning candidate — a dead candidate's keys are not evidence of anything. `npm run probe --
  keys` prints each provider's key names instead of bucket values (statuses/messages still print) — the same
  diagnostic without needing Developer ▸ Verbose log ticked in a build.
- **The ChatGPT side gets no whitelist** — the real chat-usage endpoint is still unidentified, so
  `walkForBuckets`'s whole job is discovery and a key allow-list would just be guessing at names nobody has
  confirmed. It does get a ceiling: `MAX_WALKED_BUCKETS = 4`, applied after sorting buckets-with-a-real-
  percentage ahead of ties, so an unfamiliar payload with a dozen usage-shaped fields cannot turn into a
  dozen unexplained "ChatGPT …" rows.
- **Tests 1314 → 1335** (`npm run typecheck`, `npx vitest run`, `npm run build` all green). Inverted
  `test/buckets.test.ts`'s two "keeps an unknown key…" cases into "drops an unknown key…"; added cases for a
  pattern-matched new model key, a codename that only *contains* "seven_day" failing the anchored pattern, the
  `onIgnored` shape contract, and the real 2026-09-10 shape (new fixture `test/fixtures/claude-web-usage-
  amber.json` — fake numbers, the real four-key set) reducing to exactly `five_hour`/`seven_day`/derived
  `seven_day_fable`, feeding `pctForFace` unchanged. New `test/usage-diagnostics.test.ts` (the three line
  shapes, `keySetLine` carries none of a real fixture's own values, both survive `redact` unchanged, `once`
  semantics). `test/providers.test.ts` gained `onIgnoredWindow`/`onUsageKeys` cases for both Claude providers
  and a `MAX_WALKED_BUCKETS` cap case for `chatgpt-web`. Every previously-passing assertion still passes.
- **What a human must verify (Victor):** with Verbose log on, `logs/` should show one `usage keys [claude-
  web]: …` (or `[claude-oauth]: …`) line per run, and — only if the account is still reporting a key Walder
  does not recognise — one `usage: ignoring unknown claude window "…"` line, neither carrying a percentage.
  And the card itself: Amber ladder (or any other unfamiliar row) should now simply not be there.

### 2026-09-10 — fix round (same worktree)

Five issues found reviewing the stage above, all fixed in place — no design change, no new file except tests.

- **`once` was consuming the key while verbose logging was off (the real QA 4.16 bug).** `once()` added a key
  to `seen` unconditionally and let `vlog`'s own no-op-when-quiet silently swallow the line — so ticking
  **Developer ▸ Verbose log** and pressing **Refresh now** never logged anything for a key already polled once
  while quiet, which in practice is every key, every time. `once(keyOf, emit, shouldEmit?)` now checks
  `shouldEmit()` *before* touching `seen`; `provider-chains.ts` wires both closures to `verbose` (the exported
  accessor already in `log.ts`, not a new flag).
- **The Fable pattern was a bare `/fable/i`**, which would have let a codename that merely *contains* the
  letters (`notfable_ladder`) ride onto the card the same way `amber_ladder` did before the whitelist existed.
  Anchored to `/(^|_)fable(_|$)/i`, matching the `seven_day_…` pattern's own anchoring logic: `fable_weekly`,
  `seven_day_fable`, `weekly_fable`, and (deliberately) `amber_fable` all pass; `notfable_ladder` and `fablex`
  are rejected.
- **A window key ≥20 characters is masked whole by `log.ts`'s `BASE64ISH_RE`**, quotes or comma or not — no
  separator placed *outside* a run of letters/digits/`_`/`+`/`=`/`-` can break characters *inside* it.
  `keySetLine` now joins with `', '` rather than `','` (stops two *short* keys from bleeding into one run when
  concatenated; does not and cannot rescue a single long key). Documented as a known, accepted limit in both
  functions' doc comments rather than papered over.
- **`IgnoredWindow.hasUtilization` is always `true`** from `parseClaudeUsage` — an entry with no readable
  utilization is dropped as malformed before the whitelist check that calls `onIgnored` is ever reached.
  Field kept (it is part of the shape `ignoredWindowLine` reports and future callers may need it), documented
  as reserved wording rather than something this parser currently emits `false` for; the buckets test for it
  is now explicitly framed that way instead of implying production can hit the false branch.
- **README overstated what shows up automatically.** The "new windows" sentence now says plainly that only a
  new `seven_day_<model>` weekly window or a Fable-named key is picked up without a release; anything else
  (a new 5-hour tier, say) is dropped from the card and only visible in the verbose log until a release maps
  it by name.
- **Tests 1335 → 1349** (`npm run typecheck`, `npx vitest run`, `npm run build` all green). New `once`
  `shouldEmit` cases (not consumed while off, emits once on the first call after it flips true, defaults to
  always-on with no third argument); a dedicated `isAllowedClaudeWindow` describe block for the five anchored-
  Fable cases; a `keySetLine`/`ignoredWindowLine` pair pinning the 20+ character limitation with the real
  `seven_day_claude_sonnet_4` (25 chars) key, plus a short-keys-concatenate regression case; a reframed
  `hasUtilization` test in `test/buckets.test.ts`. `test/login-window.test.ts`'s `../src/main/log` mock gained
  a `verbose: () => false` stub — `provider-chains.ts` (imported transitively) now reads it at module load.

## 2026-09-10 — W3 / Stages II, III, III-b: the real Fable number, Extra usage, Codex credits — BUILT

Branch `w3-data` off `w1-whitelist` (Stage I's whitelist, `CLAUDE_WINDOW_MAP` and `onUsageKeys` are
prerequisites). **Tests 1335 → 1404** (`npm run typecheck`, `npx vitest run`, `npm run build` green).

- **Stage II — `limits[]` and the real Fable row.** `parseClaudeLimits(json, opts)` reads the per-model
  weekly carve-outs out of the SAME `/api/organizations/{org}/usage` payload; `parseClaudeUsage` merges them
  itself (one document, one scale decision — a caller that had to remember both would eventually forget,
  which is exactly how the Fable row went a month unexplained). A top-level window wins over a `limits[]`
  entry naming the same key. `claudeLimitKey` normalises a model identifier to its *family*
  (`"Fable 5"`, `"claude-fable-5"` → `seven_day_fable`; `"claude-3-5-sonnet-20241022"` → `seven_day_sonnet`)
  so a point release does not create a new empty row and a new bark history. **It refuses a multi-word
  family that is not in `CLAUDE_WINDOW_MAP`** — `KNOWN_PATTERNS` allows `seven_day_<anything>`, so prefixing
  would have let `amber_ladder` back on to the card as "Seven day amber ladder"; every shipped model family
  is one word and both observed codenames are two. Exported `withDerivedFableRow` + `isFableRow` (label OR
  `/fable/i` key) so a real Fable row from anywhere suppresses the derived mirror; the mirror survives only
  as a fallback, flagged `derived`. `parseClaudeUsage(json, { derive: false })` for a caller that merges
  first. New `ClaudeParseOptions.now` — a `limits[]` entry may state a relative reset, and a test that
  asserts a timestamp must not be a test of when it ran.
- **Stage II — supplements.** `ClaudeSupplement {id, url(orgId), parse, skip?}` + `CLAUDE_SUPPLEMENTS` in
  `claude-web.ts`; deps `supplements?` / `onSupplement?`. Runs inside the same poll tick (no second timer —
  the 3-minute cadence stays), `skip` avoids the GET when the usage payload already carried the answer, a
  failure of any kind can only produce a `SupplementStatus` beside perfectly good windows, and a **429
  pauses every supplement 15 min** via a `supplementsPausedUntil` timestamp compared against the poll's own
  clock (nothing to cancel on quit, and a slept machine wakes with the pause already over). Statuses live in
  `ProviderResult.supplements`, which **never reaches `ServiceReport`**: `poller.ts` copies named fields, and
  there is now a test asserting that and that nothing of it reaches `lastSnapshot` on disk.
- **Stage II — chain order is now `[claude-web, claude-oauth]`.** `resolveService` takes the first `ok` and
  never calls the rest, and only the claude.ai route carries `limits[]`, `extra_usage` and the supplement
  endpoint. Cost: the card says "via claude.ai login". No change for an owner with no claude.ai session.
- **Stage III — money rows.** `Bucket.kind: 'window'|'money'|'credits'` with `Bucket.money {spent, limit,
  currency}`; `pct = spent/limit×100`, so `barFill`, `formatPct`, `formatResetsIn` and the 80/85/90/95/100
  barks all work untouched. `parseExtraUsage` (null = OFF ⇒ **no row**, never `0%`) reads either source —
  a nested `extra_usage`-ish container, or the flat `overage_spend_limit` body — by field-name regex, with
  **minor-unit conversion by field name only** (`spend_cents`), never by magnitude: 12 300 kr. against a
  50 000 kr. cap is a plausible Team plan. `extraUsageBucket` (id `claude.extra_usage`, priority 6, resets at
  month end, UTC). `pctForFace` now requires `isWindowKind` — belt and braces today, and the guard for the
  row nobody would think to check.
- **Stage III-b — Codex credits.** `Bucket.credits {balance, unlimited, exhausted, approxCloudMessages?}`;
  `parseCodexCredits` reads the `credits` block the wham payload already carried and `parseChatGptUsage`
  appends it (dropping the walker's duplicate twin in the unknown-shape branch). `has_credits: false` ⇒ no
  row; `unlimited` ⇒ value `unlimited`; `balance: null` (what the owner's own account returns) ⇒ value `?`,
  never `0`. `pct: null`, **bar-less on purpose** — `spend_control.individual_limit` is a monthly spend cap,
  not the pool, so any bar would draw a made-up ratio. `barkableBuckets` excludes `kind:'credits'` and
  includes `'money'`. The one-shot `Codex credits: none left` bark is a `false→true` edge detector in
  `Behaviour` (kind `nudge`, ttl 12 s), queued at the FRONT of `pending` so a live threshold bark is read
  first and this one follows; a row missing from one poll never re-arms it.
  - **Bug found and fixed while doing it:** `onPet`/`onTick` identified a machine bark by `kind === 'nudge'`
    alone, so the credits bubble — same kind, not in the machine — could be neither clicked away nor expired.
    `ActiveBubble.machine?: boolean` now marks provenance, set only in `applyNudgeEvents`.
- **Persistence** (`PersistedBucket`/`trimBucket`/`readBucket`): `kind`, `money`, `credits` all three places,
  each rebuilt field by field rather than spread. A plain window's persisted shape is byte-identical to
  before. A mangled block degrades the row to an ordinary window (it keeps its percentage) and never crashes;
  only literal booleans are honoured, so a hand-edited file cannot silence the credits bark.

### PLACEHOLDER FIXTURES — the reviewer must check these against Victor's key dump

> **DISCHARGED 2026-09-10** by the values dump — see "W3 fix round 2" at the end of this log. Every
> assumption in this section was checked against the real payload and **two of the three were wrong**
> (`limits[]` keys on `scope.model.display_name`, not a `model` string; `extra_usage.used_credits` is in
> **minor** units with `decimal_places`, and `monthly_limit` is legitimately `null`). The fixtures below no
> longer exist in this shape and the banners are gone from them. Kept as the record of what was assumed and
> what it cost.

Every fixture below is a **researched guess at field names, not a captured payload**, and each is headed by a
comment saying so. All three parsers match by field-name regex, so the likely outcome of the real shape
arriving is that only the fixture changes.

| Fixture | Assumption baked in |
| --- | --- |
| `test/fixtures/claude-web-usage-limits.json` | the array is top-level and its name contains "limit"; each entry has a `model` (or `name`/`key`/`id`) string and a `utilization` (or `utilisation`/`used_percent`/`usage_percent`) number, plus an ISO `resets_at` |
| `test/fixtures/claude-web-extra-usage.json` | `GET /api/organizations/{orgId}/overage_spend_limit` → flat `{ spend, limit, currency, enabled, reset }`, amounts in **major** units |
| `test/fixtures/claude-web-extra-usage-off.json` | the same endpoint reports "off" as `enabled: false` rather than by omitting the block |

Also assumed, and worth an explicit check: that a `limits[]` entry's window is always the **7-day** one (the
key is prefixed `seven_day_`, and a `window` field, if present, is ignored); and that `extra_usage` inside the
usage payload, when present, carries the amounts (if it carries only a flag, the supplement covers it).
`codex-wham-usage{-unlimited,-no-credits}.json` are **not** placeholders — they are the real verified shape
with the `credits` block varied.

### Hand-off to W2 (the card painter)

`panel.ts` was deliberately **not touched** — W2 is turning it into a painter of a `CardModel`. The two value
formatters are exported from `src/core/usage.ts` and tested there with fixed locales:

- `formatMoneyValue(money, pct, locale)` → `123 / 500 kr.  (25%)` (`Intl.NumberFormat`, currency style;
  symbol on the cap only; NBSP between number and symbol — comparisons must tolerate it).
- `formatCreditsValue(credits, locale)` → `1,240 left` / `unlimited` / `?`.

`card-layout.ts`'s value branch is the orchestrator's merge-time job: `kind === 'money'` → `formatMoneyValue`
with a bar; `kind === 'credits'` → `formatCreditsValue` with **no** bar and no reset line; anything else
unchanged. `Bucket.kind` is absent for an ordinary window, so an untouched branch keeps today's behaviour.

### 2026-09-10 — W3 fix round (same worktree, branch `w3-data`)

`git merge main` first (main = `25425d9`: Stage I's fix round and W2's card model). Three conflicts, all
append-vs-append except the README paragraph, which was genuinely overlapping prose and was rewritten rather
than concatenated. Baseline after the merge: **1476 tests green**. Six items then fixed in place.
**Tests 1476 → 1510** (`npm run typecheck`, `npx vitest run`, `npm run build` all green).

- **H1 — the `seven_day_…` pattern was open, and Victor's live payload proved it wrong.** His top-level keys
  are `amber_ladder, cinder_cove, copper_kite, extra_usage, five_hour, iguana_necktie, juniper_tide, limits,`
  three opaque 20+ character keys, `nimbus_quill, seven_day, seven_day_breakdown, seven_day_cowork,`
  `seven_day_omelette, seven_day_opus, seven_day_sonnet, spend, tangelo`. So `^seven_day_<word>$` would have
  kept **three** rows that are not allowances — `cowork`, `omelette` and `breakdown`, the last one a container
  of other things entirely. That is the `amber_ladder` mistake one level down: shape cannot tell an allowance
  from a codename, only a name can. **The final rule:** a key is allowed iff it is in `CLAUDE_WINDOW_MAP`, or
  matches `^seven_day_(?:opus|sonnet|haiku|fable)$` built from `CLAUDE_WINDOW_FAMILIES`, or matches the
  anchored `/(^|_)fable(_|$)/i` main added. A dropped `seven_day_<unknown>` still goes through `onIgnored`, so
  a genuinely new family is one verbose-log line away rather than silently gone. `claudeLimitKey` now consults
  the same list instead of its "a real family is one word, a codename is two" heuristic — which read as a rule
  and was a coincidence: `tangelo` and `cowork` are one word each and neither is a model.
- **M2 — `MONEY_CONTAINER_RE` accepted `spend`, `credits` and `billing` as near-synonyms for "overage".**
  Victor's payload carries a top-level `spend` **object**, which is the org's ordinary spend, so the card would
  have shown an "Extra usage" row — with a bar and barks — for an account that never opted in. Narrowed to
  `^(extra_usage|extra_spend|overage|overage_spend_limit)$`. Test: `extra_usage: null` beside
  `spend: { monthly_limit: 200, … }` yields no money row.
- **M3 — the bark-machine invariant was stated on the wrong field.** `machine.active !== null ⟺
  activeBubble?.kind === 'nudge'` was equivalent until the credits notice shipped: that bubble wears
  `kind: 'nudge'` deliberately and never enters the machine. Restated in both `behaviour.ts` and
  `behaviour.test.ts` as `machine.active !== null ⟺ activeBubble?.machine === true`, and the invariant
  sequence now walks a credits bark (seed not-exhausted, fire the edge, expire it) plus a second case where a
  threshold bark and a credits bark hold the screen in turn. Verified the new steps *fail* under the old
  wording before keeping them.
- **Item 4 — dev-only values dump.** `usageShapeLines(json)` in `src/main/usage-diagnostics.ts`: one line per
  top-level key with its JSON type, then — for `limits`, `seven_day_breakdown`, `extra_usage`, `spend`,
  `seven_day_omelette`, `seven_day_cowork`, `seven_day_opus`, `seven_day_sonnet`, `five_hour`, `seven_day`
  **only** — nested field names with their numeric and boolean values, arrays enumerated by index. **No string
  value, ever**, at any depth: strings render as `<string:N chars>`, ISO timestamps included, because every
  identifier in this payload is a string and a rule with an exception in it leaks the first time somebody
  misjudges a field name. Keys are split on `_` into words so `log.ts`'s 20-character `BASE64ISH_RE` cannot
  mask them; the three unbroken 20+ character keys are masked whole and are deliberately not on the detail
  list. Wired as `ClaudeWebDeps.onUsageShape?: (lines: string[]) => void`, called beside `onUsageKeys` with
  the **raw** payload (the point is what the parser did not read). Main-side, `provider-chains.ts` reads
  `process.env.WALDER_DUMP_USAGE_SHAPE === '1'` **once** at module load, `&& !app.isPackaged`, and still gates
  per call on `once()` and `verbose()` — three gates, because it is a development tool and not a feature. Off,
  the callback is `undefined` and the payload is never walked. New fixture
  `test/fixtures/claude-web-usage-live-keys.json` — Victor's real key set, invented values, every string
  tagged `STRINGVALUE-` so a leak is unmissable.

  ```
  WALDER_LOG=1 WALDER_DUMP_USAGE_SHAPE=1 npm run dev
  ```

- **Item 5 — the card hand-off, which was W2's to-do and is now done.** `cardRowsFor` reads
  `bucket.kind ?? 'window'`; `'money'` prints `formatMoneyValue(bucket.money, bucket.pct, locale)` and
  **keeps** its bar (a spend against a cap really is a percentage); `'credits'` prints
  `formatCreditsValue(bucket.credits, locale)` with `bar: null` **and** `resetsText: null` (no pool size to
  draw, no clock to reset on). A `kind` whose detail object is missing — a persisted snapshot from an older
  build — falls back to the window shape rather than throwing inside the untestable renderer. `cardRowsFor`
  stays locale-free: `locale` is a fourth parameter defaulting to `'en-GB'`, and `panel.ts`'s single changed
  line passes `navigator.language`. Tests cover both kinds × all three sizes, and pin that `1,240 left` vs
  `1.240 left` actually follows the argument.
- **Docs.** QA 4.15 now names the five allowed Claude rows and the six live keys that must never appear;
  4.17/4.18 are marked live rather than pending the hand-off; new **4.22** covers the dump command and what
  must not be in its output. README's Claude paragraph was rewritten in the merge to say that only a named
  family is picked up automatically — the earlier "any new `seven_day_<model>`" wording is now false.

### 2026-09-10 — W3 fix round 2: the shape stopped being a guess (branch `w3-data`)

The dump built as item 4 of the previous round was run on Victor's own account the same day, and it answered
every open question in this area — and contradicted the researched shape in three places, each of which was
visible on the card. **Tests 1510 → 1524** (`npm run typecheck`, `npx vitest run`, `npm run build` green).
The real `/api/organizations/{org}/usage`, values withheld only for strings:

```
five_hour / seven_day : { utilization, resets_at, limit_dollars: null, used_dollars: null, … }
seven_day_opus · seven_day_sonnet · seven_day_cowork · seven_day_omelette · seven_day_breakdown
seven_day_oauth_apps · tangelo · iguana_necktie · cinder_cove · copper_kite · juniper_tide  : ALL null
nimbus_quill · amber_ladder : object          member_dashboard_available : boolean
extra_usage : { is_enabled: true, monthly_limit: null, used_credits: 962, utilization: null,
                currency, decimal_places: 2, spend_limit_reached: false, daily: null, weekly: null }
limits : [ { kind, group, percent, severity, resets_at, scope, is_active } × 3 ]
          two with scope: null (percent duplicates five_hour / seven_day exactly)
          one with scope: { model: { id: null, display_name: "Fable" }, surface: null }
spend : { used: { amount_minor: 962, currency, exponent: 2 }, limit: null, percent: 0, enabled: true, … }
```

- **Item 1 — `limits[]` is keyed on `scope.model.display_name`, and that changes the allow-list story.**
  The old reader matched every field by name regex, stripped version digits off a model *identifier*, and
  then refused any family not in `CLAUDE_WINDOW_FAMILIES`. All three are wrong here: the payload sends a
  **display name** (`"Fable"` — what the dashboard prints), there are no version digits to strip, and the
  family gate could only ever hide a row Victor can see on claude.ai. So a scoped entry is now a row
  **regardless of `CLAUDE_WINDOW_FAMILIES`** — documented as the deliberate exception at
  `isAllowedClaudeWindow` and again in `claudeLimitKey`, which now only slugs (`"Fable"` →
  `seven_day_fable`, label `7-day Fable`, priority 1). The two unscoped entries are skipped **silently**:
  they are known windows arriving twice, not unknown ones, and a log line per poll about them is noise.
  `kind`, `group`, `severity` and `is_active` are deliberately not read — the first three had their string
  values withheld (lengths only), and `is_active`'s meaning is not established.
- **Item 2 — the money row was wrong in three ways at once.** `used_credits` is **minor units** at the scale
  `decimal_places` states, so 962 is **9.62**; the old name-regex reader (`_cents`, `_minor`) would have
  printed "962 USD", a hundredfold overstatement, silently. `monthly_limit` is **null on an account with
  extra usage switched ON**, so the old "both a spend and a cap, or nothing" rule would have hidden the row
  from the very account it was written for — hence `MoneyDetail.limit: number | null`, `pct: null` with no
  cap, no bar (item 6), and `formatMoneyValue` reading `$9.62 spent`. `resetsAt` is now `null`: the
  month-end guess is deleted, because claude.ai states no billing anchor and "resets in 21d" would be
  Walder's invention printed as the provider's fact. `spend_limit_reached` is carried and barked once on the
  false→true edge, through the same non-machine path as the credits row — one detector for both kinds now
  (`exhaustionText` / `queueExhaustionBarks`), since the edge rule and the front-queueing are the whole
  mechanism and a second copy would drift. `formatMoneyValue` also stopped printing whole units for round
  numbers: that produced `9.62 / 50`, two precisions in one row, so both halves now take the currency's own
  fraction digits (two for USD, **none** for JPY) from `Intl`'s resolved options.
  - **This half-reverses M2.** `spend.used.amount_minor` is the **same 962** as
    `extra_usage.used_credits` — one fact in two shapes, not the org's separate bill — so `spend` is now a
    documented fallback. M2's actual protection survives as a rule about *ordering*: `extra_usage` is
    consulted first and its answer is final, including `is_enabled: false`, so an account that opted out is
    never second-guessed against `spend`.
- **Item 3 — no supplement ships any more.** The figure the `/overage_spend_limit` supplement fetched was in
  the primary payload all along, so that was one extra request per poll — against an endpoint family known
  to 429 (claude-code #31021) — for a number Walder already had. URL constant and supplement deleted,
  `CLAUDE_SUPPLEMENTS = []`, a claude.ai poll is two requests again. The **machinery stays**: it is the only
  place the four rules that make an extra request safe are written down, and `providers.test.ts` now drives
  it through an injected fake so the 429 pause, the skip and the "cannot break the windows" guarantee are
  still proven every run.
- **Item 4 — top-level `null` is silent, and that is now load-bearing.** Twelve keys come back `null` on
  Victor's account and one is a boolean. A `null` is Anthropic saying "this allowance does not apply here" —
  nothing to report — and routing them through `onIgnored` would put a dozen lines in the verbose log every
  poll and bury the one key that needs a human. `isPlainObject` in `findTopLevelWindows` already did this;
  the behaviour is now pinned by a test and explained where it happens.
- **Item 5 — `claude-web-usage-live-keys.json` is the real value shape**, and the live-shape test asserts the
  finished card rather than the parser. `usageShapeLines` also stopped saying a `null` detail key twice
  (`seven day opus: null` followed by `seven day opus = null`) — a curiosity before, five wasted lines
  against the real payload.
- **Item 7 — docs.** README's card paragraph now splits the two halves of the response: per-model rows are
  named by the dashboard and appear the day Anthropic adds one, while a new *top-level* key still needs a
  release. Extra usage is described as the amount spent, with the bar and barks conditional on the owner
  setting a limit on claude.ai. QA 4.15 no longer says "five rows"; 4.17 is rewritten to the capless
  behaviour with the ×100 sanity check on it; 4.20 drops its ⚠ and names the dump line to check; 4.21 now
  asserts the **absence** of a supplement line and two requests per poll.

## 2026-09-11 — the macOS signature: ad-hoc signing, and the iCloud file provider that was really blocking it (1619 tests)

**The bug, restated from the outside.** Every Walder release through 0.2.2 was uninstallable by a stranger
without a terminal. `mac.identity: null` made electron-builder *skip* signing, and skipping is not the same
as being unsigned: what shipped was the Electron binary's own linker signature — `Identifier=Electron`,
`Sealed Resources=none`, `Info.plist=not bound`. That bundle asserts sealed resources it does not have, so
`codesign --verify` rejects it, and a quarantined copy (any download; a locally built app never gets
`com.apple.quarantine`) is reported by macOS as **"Walder is damaged and can't be opened"** — a dialog with
no Open Anyway button.

**The fix is two lines of config**, `identity: "-"` and `hardenedRuntime: false`. Ad-hoc signing buys no
trust and no certificate: Gatekeeper still refuses the app. What changes is *which* refusal, because the
bundle is now coherent.

**But the config change alone does not build** — `codesign` dies on the first Electron helper with
`resource fork, Finder information, or similar detritus not allowed` — and the reason took three attempts
to find, because it is not in this repository at all.

- **Attempt 1 — a `ditto --norsrc --noextattr --noqtn` round-trip in an `afterPack` hook.** This was the
  drafted fix carried in the previous hand-off note, on the strength of a by-hand test that did work. As a
  hook it fails: the build laundered the bundle and `codesign` refused it two seconds later anyway.
- **Attempt 2 — strip the attribute by name instead.** `xattr -cr` genuinely does not work (it exits 0 and
  leaves the attributes in place: it hits `com.apple.provenance`, which cannot be deleted, and gives up on
  that file), but `xattr -rd com.apple.FinderInfo` exits 0, prints nothing and clears all nine bundles. As
  a hook it *also* failed, identically.
- **What was actually happening.** This working tree is `~/Desktop/Tree/06 Claude/Walder`, and `~/Desktop`
  is synced by iCloud's Desktop & Documents file provider (`xattr ~/Desktop` → `com.apple.file-provider-
  domain-id`). The provider stamps `com.apple.FinderInfo` on every `.app` directory inside it, and it
  re-stamps them **within one second** of their removal — measured, second by second, on the packed output:
  9 bundles → strip → 0 → one second later, 9 again. No hook can win that race, and the by-hand test that
  "proved" the ditto worked had only proved that *strip and sign inside the same subsecond* works.

**So the fix is to package where nothing stamps anything.** `dist:mac` now passes
`--config.directories.output="${TMPDIR:-/tmp}/walder-dist"` and `ditto`s the artifacts back into `release/`
afterwards, where `check:asar` and `npm run release` expect them. `$TMPDIR` is `/var/folders/…`, outside
every file provider. With that, **no hook is needed at all** — the drafted `afterPack` file was written
twice and deleted twice, and the build signs clean with nothing in the way. `com.apple.provenance`, which
the previous note flagged as a possible culprit, is confirmed a red herring: the same helper binary signs
without complaint, provenance and all, outside the synced folder.

**Verified end to end**, on the dmg rather than on the build tree, via the quarantine test the hand-off
note specified:

| | published 0.2.2 | this build |
|---|---|---|
| `codesign -dv` | `Identifier=Electron`, `Sealed Resources=none` | `Identifier=com.victorprehn.walder`, `Sealed Resources version=2 rules=13 files=23` |
| `codesign --verify --deep --strict` | `code has no resources but signature indicates they must be present` | `valid on disk`, `satisfies its Designated Requirement` |
| `spctl -a -t exec` on a quarantined copy | same resources error, exit 1 → **"damaged"**, no way in | plain `rejected`, exit 3 → the ordinary unidentified-developer refusal |

**One trap the new script leaves**, and it is deliberate: the loose `release/mac-arm64/Walder.app` copied
back into the repository re-acquires `com.apple.FinderInfo` within the second and will **not** pass
`codesign --verify`. It is a build intermediate that only `check:asar` reads. Verify the **dmg**.

`test/electron-builder-config.test.ts` pins both halves — the ad-hoc identity and the out-of-tree output
directory — because either alone is useless and the connection between them is not local to either file.

## 2026-09-22 — Yuna shipped in 0.2.8: a second character, not a palette

Codex's branch was cut from 0.2.6 and integrates the five Yuna sets Victor approved on 2026-09-21.
It merged onto 0.2.7 with exactly one overlapping file — the tray snapshot, which merged cleanly —
because the two lines of work touched disjoint parts of the tree: 0.2.7 was providers, hooks and
the card; Yuna is `strips.py`, the sheet and the renderer.

**What made her a character rather than a coat** is that two of her animations have different frame
counts from the dog's: the approved perk is six frames of a yarn ball holding its last two, and the
tail wag is three, against the dog's three and four. The sheet's one global animation table could
not express that, and the two ways out — discarding approved frames or repeating them — were both
edits to art the owner had signed off. So the sheet gained `frameSetAnimations`, a per-frame-set
override that carries *only* the animations whose counts differ. Walder and dapple are untouched by
it, and a sheet that has no such map behaves exactly as it did before, which is what keeps the
0.2.7 sheet valid.

The five palettes reach the Colour menu with no code: `paletteChoices` has read the sheet's own
palette keys since M3, and `paletteLabel` sentence-cases them, so `yuna-grey-tabby` becomes
"Yuna grey tabby" on its own. The list in the tray is the art's decision, as designed.

**A drift the release caught.** The handbook drew its coat row from a list in `build_walder.py` and
its coat *pictures* from a second list in `walder_parts.py`, and the second one never learned about
the silver dapple: 0.2.6 and 0.2.7 both shipped a handbook with a broken dapple swatch. The
pictures now come from `SHEET["palettes"]`, so a coat the artwork adds cannot arrive without one —
which is also how Yuna's five swatches appeared for free.

`art/walder.json` regenerates byte-identical from `strips.py`, `CHECK.txt` says `RESULT: CLEAN`,
and the suite is 2411 green with the merge in.

## 2026-11-29 — the macOS fullscreen watch stops starting a process per poll (the WindowServer port leak)

On 2026-11-29 at 13:32 Victor's MacBook Pro (macOS 27.2.1, build 26B131, Walder 0.4.0) logged him out and
closed every app. The Mac did not reboot. The kernel had killed the WindowServer: "caught allocating too
many mach ports. Num of ports allocated 305834". The same forced logout had happened on 2026-11-22 at 21:54;
the kernel line for that one is no longer in the log.

**How it was traced.** WindowServer's own log for the last 10 minutes showed 602 connections opened and
closed, two every 2.11 s, from a process named `main`. Caught live, it was
`app.asar.unpacked/node_modules/get-windows/main`, parent Walder: the fullscreen watch ran it twice per
2 s poll (one process per poll since 0.1.0, two since 0.1.1), about 57 a minute. A dose test: 300 extra runs
of the helper added 320 ports, and none were released in the 6 minutes watched. A control, 100 runs of
`osascript` calling `CGMainDisplayID`, added 113. So the leak is in macOS, which keeps one Mach port for
every process that connects to the WindowServer and exits, and any design that starts a process per poll
triggers it. 305,834 ports at about 57 a minute is about 90 waking hours. Only 27.2.1 was measured.

**What changed.** One long-lived helper, `src/main/fullscreen-mac.jxa`, is run once by
`/usr/bin/osascript -l JavaScript` and streams one JSON line per sample (`active` and `open`, the fields and
filters `get-windows` 10 used). The same line reader the Windows PowerShell helper uses
(`createHelperProbe`) reads it. It ships as a macOS `extraResource`; it needs no permission and never reads
a window title.

**Measured on the prototype, same machine.** Its output matched `get-windows` at the same instant (the
active window and the open list, in order). 5,000 samples in one process added no WindowServer ports beyond
the background rate. Memory was flat over 30,000 samples, and over 12,000 samples with 37 windows listed. A
sample costs about 4 ms. It followed an app switch (Chrome, Finder, Chrome) within one sample.

**Behaviour that changes.**

- A reading is up to 1 s old. The helper samples every `MAC_SAMPLE_MS` = 1 s, half the 2 s poll, so two polls
  do not read the same line while it writes on time and the 2-poll debounce stays honest.
- The first poll after launch, or after ticking the tray switch, has no line yet and is "unknown", so the
  first reading comes one poll (2 s) later than before.
- A helper that dies or goes silent is replaced only after `MAC_HELPER_RESPAWN_MS` = 5 minutes (12 an hour at
  worst), because every started process costs a port. Until then the watch is "unknown" and the dog does not
  sleep over a film.

**Checked in a packaged build.** An arm64 `--dir` build on its own settings folder (but the real log file), 12 minutes beside the
installed 0.4.0: one `osascript` child throughout, no `get-windows/main` child, the helper gone when the app
quit, and three full-screen changes in Chrome (entered, left, entered) each logged within about a second of
0.4.0's own line. An independent review then found two faults, both fixed after that build: a missing window
list would have crashed the helper (`CFRelease(NULL)`), and a helper that never works would have repeated the
thirty-failures warning every five minutes. The suite is 3823 green.

**Not done or not checked.** Not watched on screen (the above is from the log): sleep over a fullscreen video
and wake (QA 6.1, 6.2, 6.9–6.11a), a `done` bubble leaving when he returns to the terminal, and the port count
of row 6.11b, which cannot be read while another Walder leaks beside it. The installed 0.4.0 keeps leaking until a release
with this fix is installed; none has been cut. Removing `get-windows` and moving
`npm run probe:fullscreen` to the helper were both done in the next entry. Not checked on an Intel Mac or on macOS before 27. Evidence: `~/Walder-qa/2026-11-29-ws-port-leak/`.

## 2026-11-29 — get-windows removed: one file list, nothing unpacked, no native module

Since the entry above nothing loaded `get-windows`: the mac fullscreen watch reads its own script,
`src/main/fullscreen-mac.jxa`, and the Windows one reads `fullscreen-win.ps1`. The package was only still
shipped, and it was the only native module in the app, so it went (in the same 0.4.1 as the
entry above). `package.json` and the lockfile lose it and everything it pulled in; the production
tree is now electron-store, ajv and env-paths, and `npm audit --omit=dev` reports 0.

What left `electron-builder.yml`, and why each piece was there. `asarUnpack` existed because `get-windows`
ships a binary that cannot be run from inside the archive. The `files` list repeated under `win` existed
because a platform's `files` replaces the top-level list rather than extending it, and the Windows copy
differed in one line, the exclusion of `get-windows`; with nothing to exclude there is ONE list, and the
comment above it now says why a platform `files` must never come back (the 2026-09 installer that carried
the whole repository). The three exclusions of its compiler (`@mapbox/**`, `node-gyp`, `node-addon-api`)
and the nested-`node_modules` exclusion went because nothing in the production tree pulls them in.
`test/electron-builder-config.test.ts` now asserts one `files:` list, no `asarUnpack`, and that each
platform ships its helper as an extraResource.

`check:asar` lost its "get-windows present on mac, absent on win" rules. In their place is one rule: the
fullscreen helper script must sit beside `app.asar` (`fullscreen-mac.jxa` on mac, `fullscreen-win.ps1` on
win). The "no native build tooling in the archive" rule stays, as a guard against the tooling coming back.
`npm run probe:fullscreen` now starts `fullscreen-mac.jxa` once and reads its lines, so it no longer leaks
WindowServer ports while it runs. `package.json` `"//win-npmRebuild"` and `"//check-asar"` were reworded;
`dist:win` keeps `--config.npmRebuild=false`, because a Mac can never rebuild a native module for Windows.

**Built and checked.** `npm run dist:mac` and `npm run dist:win`, both into `~/Walder-qa/2026-11-29-remove-get-windows/dist` (logs kept beside it, the builds since deleted), both exit 0 with `check:asar` passing: 431 entries in each of the
three archives (mac arm64, mac x64, win x64), no `app.asar.unpacked`, `fullscreen-mac.jxa` beside both mac
archives and `fullscreen-win.ps1` beside the Windows one. Against the installed 0.4.0 archive the new mac one
only loses packages: `get-windows` and 27 that came with its compiler (`tar`, `undici`, `node-fetch`,
`picomatch`, `tinyglobby`, `fdir`, `debug`, …); nothing is added. The lockfile diff is removals plus
`"dev": true` on 16 packages that only the build tools still need; `npm ls --omit=dev` is electron-store, ajv
and env-paths, and `npm audit --omit=dev` is 0. The arm64 app, launched with its own settings folder, started
exactly one `osascript` helper and no other child process in 10 s, and the helper was gone when it quit. This
is also the first packaged run with the two review fixes of the previous entry.

An independent review found one fault, fixed before the commit: the released 0.4.0 mac unpacks still in
`release/` are this version, contain `get-windows` and have no helper beside them, so the new rule failed
them, and with them `npm test` and a good `dist:win`. `check:asar` and the suite now skip an archive that
still ships `get-windows` ("packed before get-windows was removed"), as they skip one of another version.
The suite is 3826 green.

**Not checked.** The Windows installer is built from the single top-level list now and has not been
installed or run on a Windows PC since.
