# Open items

The one current list of open work. Every session updates it before it finishes: remove what you
finished, add what you found (see "Before you finish" in [`AGENTS.md`](../AGENTS.md)). Each line
names where the evidence is. History lives elsewhere: the dated overview this list was built from
is [`handoffs/OVERVIEW_2026-11-18.md`](handoffs/OVERVIEW_2026-11-18.md), and the finished 0.2.6
roadmap is [`CODENOTCH_GAP_ANALYSIS.md`](CODENOTCH_GAP_ANALYSIS.md).

Last updated 2026-12-16. Latest release: Walder 1.0.0 (2026-12-16, tagged on the commit that adds this line; the 1.0 review's fixes, PRs #50–#79). 0.4.1 was 2026-11-29. Evidence paths are from the repo root.

## Needs an on-screen check: Mac

Mac QA ran on 2026-11-19 on the Mac mini (report `docs/handoffs/MAC_QA_2026-11-19_REPORT.md`): §8, the
size rows (3.3–3.3c), 3.17, 4.23a, 7.9b, 2.2, 3.16, 6.3/6.12, 9.12, 10.1–10.3, 10.6, 10.7 and 12.1–12.7
passed there, and the pet-focus fault was fixed (`src/main/focus-return.ts`).

Waiting for Victor (later, 2026-11-19), about 10 minutes at the Mac; the session does the rest:

- **The card over a full-screen app** (fix merged to `main` in PR #50, 2026-12-13; not yet in a release): on 0.4.0 the card was not there at all on some hovers over a full-screen app, while the log said it was shown. The fix (ordered in once, then faded) passed QA 6.12b on 2026-11-28 (Victor: every time). On 2026-11-30 the installed 0.4.1, which does not contain the fix, showed it again: the card works at first over full-screen, then stops, while the desktop Space keeps working (the log shows `panel hidden`, no `ordered in`). Left: QA 6.12e on a build that contains PR #50, an hour or more of uptime with Space switches in between. `docs/DECISIONS.md` ▸ the row after the September full-screen fix · `~/Library/Logs/Walder/walder.log` 2026-11-27 19:56–20:01Z

- **Sign-ins**: QA 4.2 passed on Victor's MacBook Pro 2026-11-20 (ChatGPT login window stays open, then reads chatgpt.com). Left: Cursor and Copilot sign-ins; and a Claude renewal reaching `renewed`, which needs the standalone CLI signed in (`claude /login`; on the MacBook it is signed out, and Developer ▸ Renew correctly said there is no login to renew). `src/main/claude-renew.ts`
- **Light wallpaper** for a minute: the light half of row 3.2. `docs/QA-CHECKLIST.md` 3.2
- **Preferred language**: add Danish at the top of Language & Region, then put it back: row 12.8. `docs/QA-CHECKLIST.md` 12.8
- **VoiceOver** on (⌘F5): the session checks what it announces from the caption panel; whether it sounds right is Victor's ear (11.1, 11.3). `docs/QA-CHECKLIST.md` §11
- **Gatekeeper** on the downloaded 0.4.0 dmg from the release page, "Open Anyway" (8.2). `docs/QA-CHECKLIST.md` 8.2
- **Hardware**: a second monitor and a scaled external display (1.8, 2.5–2.7, 6.4). `docs/QA-CHECKLIST.md`
- **Hooks on the Mac mini**: Walder's Claude Code and Codex hooks were installed there at 00:26 on 2026-11-20 from the launch offers, outside any QA step (Walder kept the original `~/.claude/settings.json` as `settings.json.walder-backup-2026-11-19T23-26-05-414Z`). Keep them, or remove them from the menu (Hooks ▸ Remove). `docs/handoffs/MAC_QA_2026-11-19_REPORT.md`

- **The first-launch hooks offer** (2026-12-14): an install from the menu takes back beat 3 still queued behind a bark, and the offer waits for a menu hook dialog, then asks only for an install still missing and not already asked from the menu. `docs/QA-CHECKLIST.md` 7.13c
- **1.0-review fixes, not yet seen on screen** (PRs #52–#56, 2026-12-13): QA 8.9 (a start-up that fails shows the box, and nothing is left running; the box comes to the front on macOS, and a second launch while it is up shows nothing), QA 4.3a (a 429 on a login check reads "Rate limited, retrying later", not "Not logged in"; a proxy is the practical way to get one), QA 9.12a (Shift+A, Ctrl+C and Cmd+Q are refused, the previous shortcut kept), and the Install hooks dialog for Claude Code and Codex (the lines wrap, nothing is cut) in each of the seven languages. Electron 45.7.0 also wants a normal pass: tray, hover card, fullscreen detection (the hover card passed in a dev build on 45.7.0, Mac QA 2026-12-15: 3.17, 4.4, 4.5, 5.9h). `docs/QA-CHECKLIST.md` 8.9, 4.3a, 9.12a

Mac mini, 2026-11-20 (evidence `~/Walder-qa/2026-11-20-mac/`): passed 3.16 (Processor pre-filled Apple Silicon, draft = clipboard, Safari already signed in), §8 0.2.9 → 0.3.0 (every key kept, icon changed), 3.3b lying, and on PR #40 3.3d, 7.2b and 7.15d. Of the 0.2.8 observations: the card over a bubble no longer happens; the first-launch hooks notice staying up after Install, and a bark's text wrapped on two lines for 85–100 ms at Small, still happened and are fixed on PR #40 (QA 7.13b, 5.9i; to be re-seen on screen); the 4.8 stale marker needs the Mac asleep, which stops the session (not run). 9.15c, 9.19 and 6.12e were stopped on 2026-11-20 (Victor: not worth six hours now); 9.15c saw one silent check at +60 s; 6.12e's hover at the hour mark never ran. 7.13b and 5.9i (first frame) passed on PR #40.

Mac QA 2026-12-15 on the Mac mini (a dev build of main 269bf2d, before the fixed frame of PR #69): passed 2.1a, 2.8, 3.4l, 5.9b, 5.9c, 9.12, 10.2b and 10.6b, and again 3.17, 4.4, 4.5, 4.7a (the stale line now at every card size), 5.9h, 6.12a and 6.12d. Partial: 5.9d (the re-arm not exercised), 5.9h2 (typing not run), 7.7 (no terminal that could come forward), 10.5 (the handle drag, passed in the afternoon) and 12.6a (French `?` and `!`, the Walder window). Failed: 10.8 in German at 780 px (fixed in PR #72, below). 8.1a only under Rosetta (under Fixes). The fixed frame's captures are written in QA 5.9i. The same afternoon, on a dev build of main ebd5899: 7.9c (a) and (b) passed, and 10.5's handle drag passed with OS-level mouse events. `docs/QA-CHECKLIST.md`

The macOS fullscreen watch now reads one long-lived `osascript` helper instead of starting a process per poll (0.4.1, 2026-11-29; `docs/DECISIONS.md`). Checked by Claude on 2026-11-29 in a packaged arm64 build on the MacBook Pro (its own settings folder, 12 minutes, notes in `~/Walder-qa/2026-11-29-ws-port-leak/NOTES.md`, the build itself since deleted; it still wrote to the real `~/Library/Logs/Walder` log, which a `HOME` override does not move): one `osascript` child the whole time, no `get-windows/main` child, the helper gone when the app quit, and three full-screen changes in Chrome (entered, left, entered) each logged within about a second of the installed 0.4.0 running beside it. Read from the log, not watched: nobody looked at the dog. That build predates two review fixes (the helper's guard for a missing window list; the failure count across a helper restart). Still for Victor, each ticked off separately:

- **Sleep over a fullscreen video and wake**, in a packaged build with the new helper: QA 6.1, 6.2, 6.9, 6.10, 6.11 and 6.11a (the first reading now comes one poll, 2 s, after launch or after ticking the tray switch). `docs/QA-CHECKLIST.md` §6
- **A `done` bubble leaves** when he returns to the terminal (it reads the same fullscreen/active-window state). `docs/QA-CHECKLIST.md`
- **One helper, no port climb** (new, QA 6.11b): with Walder running for a few minutes, `pgrep -P <Walder pid> osascript` shows exactly one helper and no other short-lived child process appears; the WindowServer's port count (`top -l 1 -pid $(pgrep -x WindowServer) -stats pid,ports`) does not climb by about one a second (the port count could not be read on 2026-11-29: the installed 0.4.0 was leaking beside the test build, so quit every other Walder first). `docs/QA-CHECKLIST.md` 6.11b; `~/Walder-qa/2026-11-29-ws-port-leak/NOTES.md`

Not run yet (the session can, no Victor needed):

- QA 3.16 under Rosetta: the x64 build pre-fills Apple Silicon (Rosetta is on the Mac mini since 2026-12-15).
- 10.4 Automatic following an OS theme switch (a system setting: Victor flips it), 9.15c and 9.19 (hours long), 6.12e, 7.2a Codex half and 7.18 (need Codex hooks installed and trusted). `docs/QA-CHECKLIST.md`
- Chrome toolbar fullscreen: `npm run probe:fullscreen` with Always Show Toolbar on, with and without the bookmarks bar (Chrome is not on the Mac mini). `docs/handoffs/RECHECK_2026-11-18.md` b
- The Antigravity process-name one-liner (Antigravity is not on the Mac mini); write the result down in `docs/DECISIONS.md` once it is run.
- The 4.8 stale marker after a short sleep (needs the Mac asleep; Victor at the Mac). `docs/handoffs/QA_0.2.8_MAC_RECHECK.md`

Found by the Mac QA and fixed (2026-11-20); seen on the Mac mini the same day: coat names in every language (German needed soft hyphens, `8660727`); the Hindi up-to-date notice on one line at Small (12.4; the update-available notice could not be produced; Hindi at Small on one line then passed on the PC, 2026-11-20); the Overview's Refresh row and its status line in every language (10.8); ⌘W closes the Walder window (11.3; never tried on Russian/Greek layouts, nor ⌘Z on AZERTY). German with all five services "not set up" failed QA 10.8 on both machines at 780 px (2026-12-15) and is fixed in PR #72 (the window opens 830 px high): at 830 German and English pass on the Mac, and the other five languages passed at 820. Left: 10.8's narrower window and a long refresh line's "…" and tooltip on the Mac; on the PC the default size at 830, and the narrower window with Copilot shown.

## Needs an on-screen check: Windows

The Windows session of 2026-11-18 ran at 100 % only (report: `docs/handoffs/WINDOWS_SESSION_2026-11_REPORT.md`). Done there and taken off this list: the window seen on screen, rows 10.1–10.7 and most rows the window reset, 7.15a, the hook confirm dialogs, the README screenshots, the dev-build Restart cause (§5 item 3).

Re-checked on the PC 2026-11-19/20 (`docs/handoffs/WINDOWS_FIXES_2026-11-19_REPORT.md`), passed at
100 %: 3.3b awake, 3.3c, 7.2a, 7.9b, 4.23a, 12.1–12.7, 12.6a, 3.5/3.6 on the window, the no-setting
parts of 12.8 and 10.4, audit §5 item 6, the renewal search (no Mac paths), the system language
before `ready`, `dist:win` into a folder with a space and its installer.

Sent to the Windows session on 2026-11-20; it reports back here:

Passed on the PC 2026-11-20 at 100 % (evidence `%USERPROFILE%\Walder-qa\2026-11-20-win\`): 3.5/3.6 (all six coats), 3.8 installed half (a real restart is Victor's), 7.15b, 12.4 Hindi at Small on one line. Audit §5 item 5 (a `done` loses its perk after a renderer reload) still reproduced: fixed on PR #40 (QA 7.15d), to be re-seen on screen. 3.16 needs Victor signed in to GitHub in Edge (the clipboard draft holds no login, token, usage number or user name).

- 7.18 (two Codex sessions) and 7.18b (Codex's automatic approval review), if Codex's hooks are already trusted; trusting them after the new hook command is a `/hooks` step for Victor. `src/main/hook-server.ts`

Not sent (needs Victor or a setting): ChatGPT login 4.2 (sign-in), 10.4 Automatic following an OS
theme switch, Reduce Motion pickup (no row yet, `src/renderer/overlay.ts`), a renewal through
native `claude.exe` (sign-in).

Found by the Windows session 2026-11-19, fixed and passed on the PC's re-check (2026-11-20): pet dead zone (2.1a), the Update confirm (7.2a), the 9.23 toast, Inject (10.2b, no lag: under 90 ms), dev Restart (10.6b), the card after Esc (3.17, 10/10). The card over a keyboard-opened tray menu and the missing card after its Esc were fixed and re-seen on the PC (2026-11-20, 3.17). Teams' menu on a right-click in the overflow was the AutoHotkey click, not Walder: Victor's hand right-click opened Walder's menu in the overflow and on the taskbar (2026-11-20).

Windows QA 2026-12-15 on the PC (a dev build of main 269bf2d): passed 2.1a, 2.8, 3.4l, 5.9b, 5.9c, 5.9d, 7.7, 9.13, 6.1–6.3, 6.5–6.7, 6.9–6.11, and 7.13c (b) and (c). Partial: 12.6a. Failed: 10.8 in German at 780 px (fixed in PR #72; not re-run on the PC). For QA with a seeded test profile on the PC, keep Copilot hidden: `GH_CONFIG_DIR` does not isolate the `gh` token Windows keeps in Credential Manager, so a shown Copilot polls with the real account (it happened twice on 2026-12-15, in the 10.8 run and at the first launch of the 7.9c run; only the status line was logged). `docs/QA-CHECKLIST.md`

Windows QA 2026-12-15, afternoon (Windows 11 laptop, 1920 × 1200 primary, 1920 × 1080 second monitor; dev builds of main 6972037 and ebd5899, the PR #73 fix build, and installers): passed 6.4 at four scale layouts, the second-display part of 5.9i, presses on a mixed-scale second display after PR #73 (they failed on 0.4.1 and on `main` before it), 8.3, 8.7 (a same-version reinstall), 8.8, and 7.9c (a) and (b). `docs/QA-CHECKLIST.md`

1.0.0 release candidate, 2026-12-15/16 (Windows 11 PC and the Mac mini; installers of main 1416817 and, with the uninstall and restart fixes, 9de12d7): passed 7.1, 7.2 and 7.9 (Mac), 8.2 (Mac), 8.4, 8.5 (Windows), 8.7 (a real 0.4.1 → 1.0.0 upgrade on both), 8.8 on the fixed candidate (the first left the Launch at login Run value behind: PR #77), 2.3 after Windows restarts that changed the display id (PR #78), and 9.15c and 9.19 overnight on both machines. Not run on 1.0.0:

- **Mac Launch at login through a real log-in** (8.5): the login item is registered, but the headless Mac mini cannot log out and back in. Also unchecked there: that uninstalling removes the login item (8.8). `docs/QA-CHECKLIST.md` 8.5, 8.8
- **8.6 on 1.0.0** (untick, restart, he stays away): passed on 0.2.x on both platforms, not re-run.
- **The update notice from 0.4.1** (9.15): only possible once 1.0.0 is published; a 0.4.1 install on the PC waits for it. `docs/QA-CHECKLIST.md` 9.15
- **A drag after #79**: the same-size fallback now takes the spot saved last; unit-tested, not yet seen on screen. `src/main/store.ts`

Needs Victor at the PC (the session may not change Windows settings or sign in):

- **Left from Windows QA 2026-12-15**: 6.8 (a slideshow or a game); 12.6a's bone menu and Spanish Copilot and Codex labels; 10.8 in a narrower window with Copilot shown. `docs/QA-CHECKLIST.md`

- 125 %: the display-scale change with Walder running, then a drag (seen 2026-11-19 on a build before the `moveTo` fix, PR #32), and 3.3b at 125 %. `src/main/overlay-window.ts`
- Narrator rows 11.2 and 11.3; Cursor with a signed-in account.
- Never seen: W6 on a second monitor, a real browser's F11 or video fullscreen, the zero-cap row before the first poll, the stale line of 4.7a. `docs/handoffs/WINDOWS_AUDIT_2026-11_REPORT.md`
- PC tidied 2026-11-19 (13 worktrees, the stash and 15 old branches removed; each checked first; the saved patches were then judged shipped, superseded or abandoned, the one live fix landed as PR #34, and the `pc-wip-2026-11` branch was deleted on 2026-11-19. A last zip of it is in the PC's `Walder-qa\2026-11-18-win\pc-wip-2026-11.zip`, safe to delete). Left for Victor: the Node.js firewall block rule made by Cancel on 2026-11-18; 30 stale folders in the PC checkout's `.git\worktrees` that git cannot delete because an ACL (apparently set by Codex's sandbox) denies it, harmless; Antigravity stays for Gemini. `docs/handoffs/WINDOWS_SESSION_2026-11_REPORT.md` §7
- **The first-launch hooks offer** (2026-12-14): an install from the menu takes back beat 3 still queued behind a bark, and the offer waits for a menu hook dialog, then asks only for an install still missing and not already asked from the menu. Windows QA 2026-12-15: (b) and (c) pass, and a click reaches the dog while a hook box is up; left: (a). `docs/QA-CHECKLIST.md` 7.13c
- **1.0-review fixes, not yet seen on screen** (PRs #52–#56, 2026-12-13): QA 8.9 (a start-up that fails shows the box, and nothing is left running; a second launch while it is up shows nothing), QA 4.3a (a 429 on a login check reads "Rate limited, retrying later", not "Not logged in"; a proxy is the practical way to get one), QA 9.12a (Shift+A, Ctrl+C and Ctrl+F4 are refused, the previous shortcut kept), and the Install hooks dialog for Claude Code and Codex (the lines wrap, nothing is cut) in each of the seven languages. Electron 45.7.0 also wants a normal pass: tray, hover card, fullscreen detection (fullscreen detection passed in a dev build on 45.7.0, Windows QA 2026-12-15: 6.1–6.3, 6.5–6.7, 6.9–6.11). `docs/QA-CHECKLIST.md` 8.9, 4.3a, 9.12a
- **Windows installer after the `get-windows` removal** (new, 2026-11-29): the installer is now built from the single top-level `files` list (no `win` ▸ `files`; `get-windows` and its compiler are no longer in the tree). Install it on the PC and confirm it starts, the dog sleeps over a fullscreen video and wakes (the PowerShell helper is unchanged, but the package around it was rebuilt differently), and `resources\fullscreen-win.ps1` is present. `electron-builder.yml` ▸ `# ONE LIST`; `scripts/check-asar.ts`

## Fixes

Found by the 2026-12 1.0 review (the start-up error box, the hide-shortcut refusal, the 429 wording, Electron 45.7.0 and the hook install dialog text are fixed and merged, PRs #52–#56; the settings save, the byte-order mark, the log rotation, the hook temp file, the tray shortcut line and `zh-Hans-HK`/`zh-Hans-MO` in PRs #59–#63; their on-screen checks are under the Mac and Windows headings):

- **Mixed-scale second display, Windows QA 2026-12-15** (found with the press fix of the same day, `refitOnScaleChange`): dragged from a 100 % primary onto a 150 % display on its left, he is drawn about 285 px too low for one step at the seam, then snaps back (2 of 2 runs; not seen with the 150 % screen as primary). His right-click menu on the 150 % display opens pinned to the top with a scroll arrow, hiding Restart and Quit, although there is room. After a Restart on a 150 % screen the window once came up 3 px taller than Medium until the next drag. With unequal display heights, a drag from the home corner across the seam low down lags up to 61 px and then jumps (the no-hanging rule; seen at 100 %/100 %). `src/main/overlay-window.ts` Not yet seen on screen: a launch with him on a non-primary display whose scale differs from the primary's (no refit runs then, since he was created on it), and whether the hover card window, which gets no refit, takes clicks there. The 3 px taller window after landing may be gone now that the refit restates the asked size.
- **Window frame and move CPU**: the frame half is merged (PR #69, 2026-12-15: one fixed frame per size, so no bubble or "zzz" resizes the window). Mac frame captures of 2026-12-15 found no one-frame glitch it adds and the one-frame offset at the drop into the home corner gone; the rest of QA 5.9i is not run on the Mac; on Windows its second-display part passed 2026-12-15. The macOS move filter's cost (about 4 % of a core with a fast pointer beside him, 4.0 % measured on the Mac mini) is accepted for 1.0 (owner, 2026-12-14); a separate bubble window is planned for 1.1.
- **Two one-frame glitches in both `main` and the fixed frame** (Mac frame captures 2026-12-15, QA 5.9i; not regressions, not fixed): a Size pick shows 2–4 blank frames, then one frame of the dog at the new size in the wrong place (cut at the bottom and right at Large, above his spot at Small); mid-drag the bubble's bottom border is drawn broken for one frame. `src/main/overlay-window.ts`
- Smaller: wrong facing and lost spot when saving after a drag fails (`src/main/overlay-window.ts` ▸ `remember(dropped)`).
- **`CLAUDE_CONFIG_DIR` is not read** (docs-only for 1.0, Victor 2026-12-14; `docs/troubleshooting.md` says so): the folder half is a `codexHome`-style helper, about 1 h; blocked on the name of the macOS Keychain item Claude Code uses for a moved config folder, which needs one Mac test with a scoped login. After 1.0.
- **A 5xx answer to a login check still reads "Not logged in"** (the 429 case is fixed; a 429 is marked `rateLimited`, a 5xx is not). `src/core/last-check.ts`; `src/providers/claude-web.ts`, `src/providers/chatgpt-web.ts`
- **The skip-login-check-after-429 rule goes by the service status** (known limit, from the 429 fix): a 429 from the Claude Code token source also skips the claude.ai login check. Owner to confirm the `docs/DECISIONS.md` row (2026-12-13, "A 429 on a web login check…"); the implementer recommends keeping it.
- **Real tests in place of stand-ins (branch `test/real-tests`, 2026-12-15).** Real-process and real-file tests now cover the keychain read, the `gh auth token` read, Cursor's `state.vscdb`, the Claude renewal spawn, the macOS/Linux hook command, Node's `fetch` through `fromFetch`, the local token count's midnight reset and the hook install port. Fixes came with them: a short or punctuated credential after its name (`Bearer`, `Basic`, `token`, `accessToken`, `MY_GH_TOKEN=`, a quoted value with a space) is now masked in the log; an in-app Install writes no hook when this launch bound no port, and such a launch keeps the first-launch hook offer for one that does (QA 7.9c passed on the Mac and the PC, 2026-12-15); and reading Cursor's database with Cursor closed leaves no file beside it. Still open from that work, each needing Victor or a real machine:
  - **Hook file race** (Victor's call): `applyHooks` can overwrite a change Claude Code makes to `settings.json` between Walder's read and its rename (a narrow window; the `io.rename` seam can show it). A fix (re-read and compare before the rename) only narrows the window and changes what happens to the owner's file. The backups that pile up are a written decision (`docs/DECISIONS.md`, Hooks: "Walder never deletes one"). `src/main/claude-hooks.ts` ▸ `applyHooks`
  - **Whole-file transcript reads**: the Tokens today scan reads each of today's transcripts whole on the main thread, with no size cap. A cap is a behaviour choice. `src/main/local-tokens.ts` ▸ `scanRoot`
  - **Other plans' payloads**: Copilot, Cursor and Antigravity each have one captured shape. A Copilot account whose quotas are all unlimited would get no rows and read "unreadable". Needs `npm run probe -- --keys` on other plans, not more code. `src/core/buckets.ts` ▸ `parseCopilotUsage`, `parseCursorUsage`, `parseAntigravityUsage`
  - **Cursor `state.vscdb`, what the read still touches**: with Cursor closed the read now opens the file `immutable=1` and leaves nothing beside it (`test/cursor-state-db.test.ts`). Still: with Cursor running, the read uses the `-shm` Cursor already made, as any SQLite reader does; a `-wal` holding frames with no `-shm` (after a crash) gets a `-shm` created; and the `file:` URL open is unverified on Windows (CI runs `npm test` on Windows only on a tag or a manual dispatch). `src/providers/credentials.ts` ▸ `sqliteValueViaNode`
  - **Two small test-and-code edges, left as they are**: an Install from the tray when the settings store failed to load (so the listener never starts) still writes the default port with no listener of Walder's on it (`src/main/claude-hooks.ts` ▸ `inAppHookPort`; it predates the branch, and only that path reaches it); and `test/hook-command-posix-live.test.ts` assumes `curl` on `PATH` and reads the real `HOME`'s `~/.curlrc`, as the hook itself does (fine on CI's Ubuntu and on macOS).
  - **Only a real machine can say**: how the real `security` prints Claude Code's keychain item (`-w` prints hex for some stored values, which would read as "not JSON"), whether the real CLI renews on an empty `-p` (already under Sign-ins above), whether Electron's `net.fetch` answers `redirect: 'manual'` as Node's `fetch` does, and launch at login (QA 3.8, 8.5).

Merged in PR #36 (2026-11-19; their QA rows are above): the
top-edge round trip, the ink clamp (in part), the SESSIONS cap, the two token rows, the card over
the menu, out-of-date hook commands, the Windows hook dialog parent, Claude renewal paths, two Codex
sessions, one Retry-After rule (P4), the discovery helper (P8), the electron-builder advisories, the
picomatch exclusion, `dist:win`/`dist:mac` output override, the doubled Launch at login line.

- Which macOS versions leak the WindowServer port is not known: only 27.2.1 was measured. Whether Apple fixes it does not change the design: nothing on the fullscreen path may start a process per poll. The new helper is also not checked on an Intel Mac or on macOS before 27 (`osascript` JXA exists there, but the script was only run on 27.2.1 arm64). Behaviour to watch: a reading is up to 1 s old, the first poll after launch is "unknown", and a dead or silent helper is replaced only after 5 minutes (12 an hour at worst), the watch "unknown" until then. `src/main/fullscreen-watch.ts` ▸ `MAC_SAMPLE_MS`, `MAC_HELPER_RESPAWN_MS`
- `dist:mac:signed` and `dist:all` have the same output-override fault `dist:mac` had (arguments land on `ditto`; the post-hook reads `release/`). Fix when a signed build is first attempted. `package.json`
- A Codex automatic approval review fires `PermissionRequest` exactly like a human prompt, so Walder may show "Codex waiting" while the review runs (the 3 s grace hides short ones). Needs two verbose-log runs, review on and off. `src/main/hook-server.ts`; QA 7.18b
- minimatch is forced to 11.0.13 under electron-builder 26.18.1 (`overrides` in `package.json`) until app-builder-lib declares >= 11.0.1. `npm audit` shows 11 dev-only findings (tar ≤ 8.0.1 high, glob ≤ 14.0.5), pulled in by electron-builder and node-gyp; `npm audit fix` would downgrade electron-builder, so it was not run (`--omit=dev`: 0). The tar Dependabot alerts were dismissed 2026-12-15 as not used: the build never extracts a tar archive (Electron comes as a zip, and there are no native modules). Re-check when electron-builder ships a fix. `@types/node` stays on 24 on purpose: it follows the Node in Electron 45 (`.github/dependabot.yml`). `package.json`
- P4 leftovers: chatgpt-codex accepts rows with no number and chatgpt-web does not; a 5xx with Retry-After on a chatgpt-web candidate path is skipped; a manual Refresh can poll inside a 5xx floor. Each is a behaviour choice written in `docs/DECISIONS.md`. `AUDIT.md` P4
- Flush-side size fix (2026-11-20) limits, pinned in `test/overlay-window.test.ts`: a dog under 16 px (1×) from a side but not flush ends the round trip flush, not where he was; at 1.25×/1.5× a dog asleep where he stood flush can end asleep 1–3 px off and still wakes home. Mixed-scale displays at a side were not tested. `src/main/overlay-window.ts` ▸ `flushSide`
- Outdated-hooks bubble (2026-11-20) limits: a bark or the update-available notice can replace it in the one-slot notice queue, and a tool whose hooks stay missing keeps the other's Update bubble from being said; the menu still says it. `src/main/index.ts` ▸ `sayHooksOutdated`
- Move filter (2026-11-20, shipped in 0.4.0 on Victor's call: "Yes, ship it"). Measured: Windows at 100 % circling beside him 2.6–2.7 % of a core against main's 2.32, parked beside 1.56 against 1.47; Mac with a fast pointer (125 Hz) beside him 4.8 % against main's 1.3, every other case at main's level. The residual is the main process receiving each move macOS hands it, which no setting can stop (bare-app spike S0: +2.2 %). Unit check passed at 1x (Mac mini), 100 % (PC) and Retina 2x (MacBook Pro, 2026-11-21). Flick-click: 10/10 Mac, 12/12 Windows when the click comes 17 ms or more after the flick; a click within about 10 ms passed through twice on Windows. Not checked: Windows 125 %. `src/main/overlay-window.ts`; `~/Walder-qa/2026-11-20-mac/mf-21d59f6/`
- Later, only if the Mac residual is noticed: the two-window split (a dog window as on `main`, a fixed bubble window), which needs a full frame-capture round for the bubble and dog staying in step (sleep frames bake the bubble in). `docs/DECISIONS.md` (move filter row)
- Unexplained on 8cee4bb (Windows, 2026-11-20): one flick-click passed through him although `hit:set true` was logged 9 ms before the click. Gone with the gate if the flick-click ×10 passes; if it recurs on `main` or this build, log `before-mouse-event` `mouseDown` to see whether the press reached the window. `src/main/overlay-window.ts` ▸ `setIgnore`
- **Weekly maintenance 2026-12-28** (found, not fixed): `test/settings.test.ts` "a change it could not save…" fails when the suite runs as root (the cloud agent does), because `chmodSync(dir, 0o500)` does not stop root writing; it passes for a normal user. Skip it when `process.getuid?.() === 0`. `npm audit` lists `tar` (via electron-builder ▸ app-builder-lib, `node-gyp`) and `semver`; the only fix is `npm audit fix --force`, which downgrades electron-builder, so it waits for an electron-builder release. Held back as major or out of scope: `@types/node` 24 → 26, Electron 45.7.0 → 45.8.2, `ajv` 8.20.0 → 8.21.0 (a runtime dependency, not bumped).
- Linux hook dialogs are still parentless (Linux is not a target). `src/main/dialog-host.ts`
- The Intel Mac download shipped in 0.4.0 (`Walder-mac-x64.dmg`) marked "not yet tested on Intel hardware"; never run on an Intel Mac (QA 8.1a). On 2026-12-15 the 0.4.1 x64 build passed under Rosetta on the Mac mini: it starts translated, and he sleeps over a fullscreen window and wakes. Watch for Intel testers' reports. `electron-builder.yml`

## Languages

Victor, 2026-11-19: no native reviewers; ship the languages with the next release and act on
testers' comments. Done: CLDR percent spacing (da, de, es, fr), French no-break spaces before
`: ; ? !`, the Spanish Copilot row, a terminology glossary (`docs/i18n-glossary.md`) and a
two-reviewer automated pass over all six tables. System language is read before `ready` on
Electron 45.3.4 (checked on the Mac 2026-11-19: `["en-US","da-DK"]`).

- On-screen QA: 12.1–12.7 and 12.6a passed on both (2026-11-19/20), and 12.4 Hindi at Small on one line passed on the PC on 2026-11-20 (the Windows pass is written in the Windows list above; the row's own text still says the Nirmala UI width was not measured). Left: 12.8 with the preferred language changed (Victor, Mac and PC; also listed under Mac). `docs/QA-CHECKLIST.md` §12
- **Native check of the 1.0-review strings** (new, 2026-12-13): the start-up error box, the rate-limited login line, the hide-shortcut refusal text and the hook install dialog text were written in da, de, es, fr, hi and zh-CN by the implementers, with no native speaker. Testers should read them; Danish "hver prompt" (gender) is the known doubt. `src/core/i18n/`
- The languages shipped in 0.4.0: read testers' translation comments (the Translation feedback form) and fix them in the tables. `src/core/i18n/`

## Docs

- Handbook 1.0.0 pass done (2026-12-16: version, the Windows test claim, refused shortcuts, the log on Windows). Handbook 0.4.0 pass done (2026-11-20). It states two things: a wobbling pet does not move him (QA 2.1a: passed on the PC 2026-11-20 and on the Mac 2026-12-15, so the Click row stands) and the Intel build (untested, said so). `docs/handbook/build_walder.py`
- QA-CHECKLIST and this file still disagree or lack a record on: 2.2 and 3.3a at Windows 125 % (recorded as fails; the drag fix is in, no re-run written down); the 12.4 row text (still says the Windows Hindi width was not measured, its Windows cell records a 2026-11-20 pass); the 3.8 installed half (a real restart is Victor's); and the Windows "never seen" list above against `docs/handoffs/WINDOWS_AUDIT_2026-11_REPORT.md`.

## Art

- The 20-strip gate is satisfied (2026-11-18). Victor may reopen any strip for minor fixes; a reopened strip is approved again before it ships. `CONTRIBUTING.md` binding rule 1

## Decisions waiting on Victor

Settled 2026-12-13: macOS and Windows builds ship **unsigned**, and INSTALL.md carries the Open Anyway and SmartScreen steps (`docs/DECISIONS.md`). Accepted limits: the out-of-date-hooks bubble can lose its one slot, and the three written ChatGPT error behaviours stay as they are. The "0.3.0 installed over 0.2.9" QA row is dropped. The six-hour rows 9.15c and 9.19 run once, on the release candidate.

Settled 2026-11-19: no `sit` pose (waiting keeps the head-tilt); keep the `decor-anchor-sheet` test
fixture; add a linter (Biome, `npm run lint`; typescript-eslint does not support TypeScript 7); the handbook is published on GitHub Pages and kept current
automatically; `docs/release-repo/` keeps its name; the ink clamp stays, with Yuna's top-edge
bubble fixed. Settled 2026-11-20: the gap under the menu bar and the dachshund's Small trade stay as they are; a flush side now comes home after a size round trip, and out-of-date hooks get one bubble per Walder version (QA 3.3d, 7.2b).

- **ChatGPT chat limits** (waits, Victor 2026-11-19): nothing readable exposes remaining chat messages today. OpenAI reportedly merges ChatGPT and Codex into one allowance in December 2026. Codex usage reply checked 2026-12-15: still Codex only, one allowance, no labels; nothing to relabel. `docs/handoffs/CHATGPT_LIMITS_2026-11-18.md`

## Waiting on Victor (setup)

- **Trash:** the old QA runs and installers were moved to the macOS Trash on 2026-11-18; the space comes back when it is emptied.

## Parked

- **Apple signing: not in the budget (2026-11-18).** No certificate means Mac users still need "Open Anyway"; auto-update and Electron fuses wait on the first signed build. `docs/signing.md`; `package.json` (`//signed-path`)
