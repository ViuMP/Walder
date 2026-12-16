"""Build the Walder handbook. Content only — all chrome comes from handbook.py."""
import os
import re
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from handbook import Handbook, figure, note, check  # noqa: E402
import walder_parts as W  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))   # <repo>/docs/handbook -> <repo>
OUT_DIR = HERE

hb = Handbook(
    title="Walder, and what he is telling you",
    subtitle="Every face, wiggle and speech bubble the desk dog has — what each one means, "
             "and the five minutes of setup that has to happen first.",
    eyebrow="Walder 1.0.0 · new-user handbook",
    thesis="Walder has exactly one job: tell you how much of your Claude 5-hour window is gone "
           "without you having to ask. His face follows that single number. His bark names any "
           "window that has just crossed a threshold. Everything else he does is either a "
           "reaction to you, a reaction to Claude Code, or him getting out of your way.",
    chain=["install", "log in", "read his face", "read his barks", "pet him"],
    meta=[("Runs on", "macOS (Apple silicon tested; Intel built, untested) · Windows (tested on one PC)"),
          ("Lives in", "the menu bar, and one corner of your screen"),
          ("Setup", "about five minutes, once"),
          ("His face follows", "the Claude 5-hour window only")],
    footer="Walder handbook · built from the shipped sprite sheet and behaviour code, v1.0.0 · "
           "sprites made by the author with AI image tools and tweaks, used 1:1",
)

# ---------------------------------------------------------------- A. setting up
hb.phase("Before he can tell you anything", "Five minutes, once")

hb.step("Know what you are installing", [
    W.boot(),
    "Walder is a small pixel-art dachshund who sits on top of your desktop and watches how much "
    "of your **Claude**, **ChatGPT**, **Cursor**, **GitHub Copilot** and **Gemini** allowances "
    "you have left. He is not an app you switch to.",
    "There is **no Dock icon**. Three things exist: a **bone icon** in the menu bar with a short "
    "menu, the dog himself, who starts in the bottom-right corner of your main screen, and the "
    "**Walder window**, which the menu's **Overview and settings…** item opens and which holds "
    "every setting.",
    note("He talks to `claude.ai`, `api.anthropic.com`, `chatgpt.com`, `api2.cursor.sh` and "
         "`api.github.com`, and nowhere else. Gemini is read a different way and goes nowhere "
         "beyond this machine at all — see the next step. No analytics, no account, no server. "
         "Logins are read at the moment of a check, held in memory, and never written to disk or "
         "into the log."),
])

hb.step("Get past the security warning (Mac)", [
    "There are two Mac downloads: `Walder-mac-arm64.dmg` for Apple silicon (**About This Mac** "
    "shows an \"Apple M…\" chip) and `Walder-mac-x64.dmg` for an Intel Mac. **The Intel build has "
    "not yet been tried on an Intel Mac**; if you have one, please report whether it starts.",
    "Open the `.dmg`, drag **Walder.app** into **Applications**, then double-click it. "
    "**macOS will refuse to open it** — that is expected, and it is not a sign of a broken build.",
    "Go to **System Settings ▸ Privacy & Security**, scroll to the message about Walder being "
    "blocked, and click **Open Anyway**. Confirm with your password or Touch ID.",
    check("On **macOS 15 and newer, right-click ▸ Open no longer works** — it gives you the same "
          "refusal as a double-click. **Open Anyway** in System Settings is the only route that "
          "works on every version. Walder is unsigned (no Apple developer certificate), so macOS "
          "cannot check who made it. This is a one-time step."),
])

hb.step("If you are on Windows", [
    "Run the `.exe`, click **More info** on the SmartScreen warning, then **Run anyway**. The "
    "installer asks where to put it and offers a desktop shortcut.",
    check("**The Windows build has been tested on one Windows 11 PC**, at 100 % and 125 % "
          "scaling, and with a second monitor at another scale. Gemini through Antigravity is not yet "
          "verified there with a signed-in account. If something looks different from this "
          "handbook, please report what you actually see."),
])

hb.step("Find him on first run", [
    "Nothing appears in the Dock or the taskbar. Look for the **bone icon** in the menu bar "
    "(Mac, top right) or the system tray (Windows, bottom right, perhaps behind the **^** arrow), "
    "and for **the dog** in the "
    "bottom-right of your main screen.",
    "On the very first launch he introduces himself in bubbles: `Hello. Click the bone in your "
    "menu bar.` (`…in your tray.` on Windows), then `Accounts ▸ Claude ▸ Log in` if Claude is "
    "not logged in yet, then, on a machine with Claude Code or Codex, `Install Claude Code "
    "hooks` (or `Install Codex hooks`) with the install dialog beside it. Each waits for a "
    "click; the hooks are optional for Claude Code, so **Cancel** is a fine answer there.",
    "He is drawn on a **72 × 72 grid** and shown at **Medium** by default — 144 screen pixels, "
    "which is the size the artwork was made for.",
    W.group("This is him doing nothing at all",
            "He holds one pose, still, and blinks every three to five seconds. No breathing "
            "cycle and no idle fidget — the owner asked for calm over motion. If this is what "
            "you see, nothing is wrong and nothing is happening.",
            [W.anim_card("idle", "always on",
                         "The base pose. On its own it never moves; the blink (next) is what "
                         "proves he is alive rather than a still picture.")]),
])

hb.step("Log in, or he cannot tell you anything", [
    "From the bone icon: **Accounts ▸ Claude ▸ Log in…**, and then **Accounts ▸ ChatGPT ▸ "
    "Log in…**. A normal login window opens on the real site; log in as you would in a browser. "
    "The window closes itself once the login has taken.",
    check("Until a Claude login exists, Walder shows the **confused** head-tilt with a `?` and "
          "nothing else. That face is honest, not broken — it means _\"I have no number for you\"_. "
          "He will never show a cheerful face on a number he does not have."),
    note("If you already use Claude Code or the Codex CLI on this machine, Walder can read those "
         "logins by itself and may show numbers before you log in to anything."),
])

hb.step("Optional: the hooks, for Claude Code and Codex", [
    "**Claude Code needs nothing installed.** If you use it on this machine, Walder follows it "
    "through Claude Code's own session files in `~/.claude/sessions`. **Hooks ▸ Install Claude "
    "Code hooks…** in the menu adds the same events as hooks, beside that. It asks first, names "
    "the file, writes four small "
    "entries into `~/.claude/settings.json`, and tells you what it did. Your original file is "
    "copied first, and **Remove Claude Code hooks…** undoes it.",
    "What you get: **ears up and a `Claude done`** bubble when Claude Code finishes a reply, "
    "and a **head tilt with `Claude waiting`** when it is waiting for you. The fourth entry, "
    "`PostToolUse`, never shows anything on its own — it is what lets a false `?` or a stray "
    "`done` retract itself before you ever see it; see \"The two Claude Code reactions\" below.",
    "Codex has no such files, so for Codex **the hooks are the only way**. The same submenu "
    "installs and removes them: four entries in "
    "`~/.codex/hooks.json`. Codex runs them only after you trust them once, by typing `/hooks` "
    "inside Codex; Walder cannot do that step for you.",
    note("The hooks send a tiny message to a listener that only accepts connections from your own "
         "machine, normally on port 47811. If Walder is not running, the entries do nothing and "
         "Claude Code carries on exactly as before."),
    "When a newer Walder writes its hook entries differently, the status line in **Hooks** reads "
    "**installed (port 47811), out of date**, and the item becomes **Update Claude Code hooks…** "
    "(or **Update Codex hooks…**). Old entries keep working, so he says "
    "`Update Claude Code hooks` only once, after the Walder update that "
    "made them stale, not on every launch. Hooks that are missing (on a machine that has the "
    "tool) or set for the wrong port are "
    "said every launch instead, as `Install Claude Code hooks` or "
    "`Reinstall Claude Code hooks`. Installing or updating from the menu "
    "takes that bubble down at once.",
])

hb.step("Switch on Launch at login", [
    "Last item of setup: switch on **Launch at login**, on the **App** page of the Walder "
    "window, so he comes back after a restart. The numbers then refresh by themselves about every "
    "three minutes, forever, with no further involvement from you. **Refresh interval**, on the "
    "**Usage** page, can make that longer; 180 seconds is both the default and the shortest.",
])

# ------------------------------------------------------------- B. reading him
hb.phase("Reading him at a glance", "The face, the barks, the bubbles")

hb.step("Five services, one card", [
    "Walder can read five services, and the hover card grows a section for each one that has "
    "something to report: Claude, ChatGPT, Cursor, GitHub Copilot and Gemini.",
    W.table(["Service", "Rows you can see", "How the login is read"], [
        ["<b>Claude</b>",
         "<span class='chip'>5-hour</span>, <span class='chip'>7-day (all models)</span>, a "
         "weekly row per model claude.ai reports one for (<span class='chip'>Fable</span> "
         "today), and <span class='chip'>Extra usage</span> if you have switched it on.",
         "Your <code>claude.ai</code> browser session, or — with no session — the token Claude "
         "Code already keeps in your keychain."],
        ["<b>ChatGPT</b>",
         "<span class='chip'>Codex 5-hour</span>, <span class='chip'>Codex weekly</span>, "
         "<span class='chip'>Codex credits</span> and <span class='chip'>Codex credit "
         "limit</span>.",
         "Your <code>chatgpt.com</code> browser session, or — with no session — the Codex "
         "CLI's own login."],
        ["<b>Cursor</b>",
         "<span class='chip'>Cursor plan</span>, <span class='chip'>Cursor Auto</span> when it "
         "differs from the plan figure, <span class='chip'>Cursor on-demand</span> when a spend "
         "cap exists.",
         "Cursor's own editor login. There is no browser sign-in for Cursor — a "
         "<code>cursor.com</code> login would create an empty second account."],
        ["<b>GitHub Copilot</b>",
         "<span class='chip'>Copilot premium</span>, <span class='chip'>Copilot chat</span>, "
         "<span class='chip'>Copilot completions</span> — each a percentage of the month's "
         "quota.",
         "The GitHub CLI's own token (<code>gh auth token</code>). Walder never logs in, "
         "refreshes or writes anything itself."],
        ["<b>Gemini</b>",
         "<span class='chip'>Gemini weekly</span>, the allowance the Gemini models share, and "
         "<span class='chip'>Claude &amp; GPT weekly</span>, the separate allowance the "
         "third-party models in Antigravity share — the two buckets a Starter plan has. A plan "
         "with more gets a row each, named for its own window.",
         "The language server your running <b>Antigravity IDE</b> already exposes on "
         "<code>127.0.0.1</code> — the same one its own quota panel asks. Never Google, and "
         "there is <b>no Gemini login window</b>: with Antigravity closed the section just says "
         "\"open Antigravity to read Gemini's limits\"."],
    ]),
    note("**A service you are not logged in to is simply not on the card** — no heading, no "
         "\"not logged in\" line. **Accounts**, in the menu, is where a login is offered; it "
         "lists all five services, though Cursor, Copilot and Gemini show only a status line "
         "there, because their logins belong to the editor, to `gh` and to Antigravity rather "
         "than to Walder."),
])

hb.step("His face follows one number and one number only", [
    "That number is your **Claude 5-hour window** — the allowance that actually runs out in the "
    "middle of an afternoon. Not the weekly one, not ChatGPT, not an average of anything.",
    W.scale_bar(
        [(50, "#2C6E5B", "happy"), (30, "#4E8A6E", "neutral"),
         (15, "#9C7A17", "worried"), (5, "#9C4A17", "exhausted"), (12, "#5B2A2A", "out")],
        [(50, "0%"), (30, "50"), (15, "80"), (5, "95"), (12, "100% +")],
    ),
    "Everything else he can see — the 7-day window, the per-model weekly rows, ChatGPT, Codex — "
    "still gets its own **barks** and still appears on the **hover card**. It just does not move "
    "his face.",
])

hb.step("The six faces", [
    W.faces([
        ("idle_happy", "under 50 %", "Happy", "The calm baseline pose — same drawing as plain "
                                              "idle, deliberately. Get on with your day.", True),
        ("idle_neutral", "50 – 79 %", "Neutral", "Also the calm baseline. Normal working state.",
         True),
        ("idle_worried", "80 – 94 %", "Worried", "Its own pose: ears down, one sweat bead. Start "
                                                 "thinking about what is left.", False),
        ("idle_exhausted", "95 – 99 %", "Exhausted", "Its own pose: tongue out, ears flat. "
                                                     "Almost gone.", False),
        ("out", "100 % or more", "Out", "Flat on the floor, X eyes, a breath puff on frame 2. "
                                       "The window is spent.", False),
        ("confused", "no number", "Confused", "Head cocked, <b>?</b>. Not logged in, login expired, or "
                                              "the site answered with something unreadable.", False),
    ]),
    note("**Happy and neutral share one drawing on purpose.** He holds one calm pose, blinking, "
         "for anything under 80 % — there is no separate grin for a barely-touched window, "
         "because a dog who visibly celebrates at 10 % and again at 79 % would be crying wolf. "
         "**Worried and exhausted are real, distinct poses** — each even blinks with its own "
         "face (a worried blink closes worried eyes, not neutral ones) — so from 80 % onward "
         "his mood is worth a glance, not just the hover card."),
])

hb.step("He lies down for the weekly pool", [
    "The **weekly** pool gets a posture of its own, separate from his face. When either "
    "`7-day (all models)` or `7-day Fable` "
    "reaches 90 %, he lies down with his head up; from 95 % he rests his head on his paws. Two "
    "held poses — nothing animates while he rests.",
    W.group("Two poses, one for each stage",
            "Straight from the sheet, at the same 72 × 72 size as standing.",
            [W.anim_card("lie", "a weekly pool hits 90%",
                         "Head up. The first sign the week is getting tight."),
             W.anim_card("lie_down", "a weekly pool hits 95%",
                         "Head down on his paws. The week is nearly spent.")]),
    note("**His face keeps following the Claude 5-hour window regardless.** Lying down is what "
         "his body does about the week; his face is still only ever talking about the next few "
         "hours — a happy face on a dog lying flat on the floor is not a contradiction, it means "
         "the next few hours are fine even though the week is not. Barks, the `Claude done` "
         "perk and the `?` all play right over the lie pose, and he stays down afterwards "
         "rather than standing up to say them."),
])

hb.step("When he barks, and what the bark says", [
    "A bark is one **short animation plus a speech bubble**. It fires when a usage window crosses "
    "**80, 85, 90, 95 or 100 %** — **once per threshold per window**, so he does not nag. Every "
    "window he can see gets its own barks, not only the 5-hour one.",
    W.group("The bark", "Four frames, 400 ms. Frame 3 is mouth open with motion lines.",
            [W.anim_card("bark", "a threshold crossed",
                         "The bubble names the window and the <b>real</b> reading, not the threshold "
                         "that fired: cross 80 % at 87 % and it says <b>Claude 5h: 87% used</b>.")]),
    W.table(["The bubble reads", "Meaning"], [
        ["<span class='chip'>Claude 5h: 87% used</span>",
         "Your Claude 5-hour window. This is the one that drives his face."],
        ["<span class='chip'>Claude 7-day: 91% used</span>",
         "The weekly pool, across every model."],
        ["<span class='chip'>Fable weekly: 91% used</span>",
         "Fable's own weekly number when Claude reports one; otherwise the same weekly pool "
         "shown under the Fable name, marked <i>(shared pool)</i>. Either way it never barks "
         "twice about the same number as the all-models row."],
        ["<span class='chip'>Codex 5h: 90% used</span>",
         "A ChatGPT / Codex window. Labels come straight from whatever the service reports, so a "
         "new window can appear without a new version of Walder."],
    ]),
    note("A bark stays until you **click him**. Nothing takes it away on a timer: Walder checks "
      "every three minutes, and a bubble that showed itself for twelve seconds of that was a "
      "warning you received only if you happened to be looking at the corner of the screen. If "
      "the same window climbs to the next threshold the bubble simply updates in place — an 80% "
      "bark becomes an 85% one. If a **different** window crosses while one is up, the second "
      "waits its turn, and one click at a time walks you through them."),
    "Two rows bark differently, because they have no threshold to cross: **Codex credits** and "
    "the capless side of **Extra usage** don't fire at 80/85/90/95/100 — instead each barks "
    "exactly once, as **100% used**, the moment the provider says it has run out, and stays "
    "quiet until the provider clears the state:",
    W.table(["The bubble reads", "Fires when"], [
        ["<span class='chip'>Codex credits: 100% used</span>",
         "Your purchased Codex credit balance hits zero."],
        ["<span class='chip'>Claude credits: 100% used</span>",
         "The bark's name for the <b>Extra usage</b> row. "
         "claude.ai stops serving Extra usage — including on an account with <b>no monthly cap</b>, "
         "where no percentage ever crosses anything, so this is the only warning that row can "
         "ever give."],
    ]),
])

hb.step("The rows that are not percentages", [
    "A few more rows can appear on the hover card, below the usage windows. None of them move "
    "his face, and each behaves a little differently from a plain window.",
    W.table(["Row", "What it is"], [
        ["<b>Extra usage</b>", "claude.ai's pay-as-you-go spend once you have opted in: "
                               "<span class='chip'>$9.62 / $50.00 (19%)</span> against a cap, "
                               "or <span class='chip'>$9.62 spent</span> with none. Absent "
                               "entirely if you have never switched it on. Its countdown reads "
                               "<span class='chip'>resets in 19d 3h (est.)</span> — and the "
                               "<b>(est.)</b> is the point: claude.ai's response states a monthly "
                               "cap and a monthly spend and <i>no date at all</i>, so unlike every "
                               "other row on the card this horizon is Walder's arithmetic (the "
                               "first of the next calendar month) rather than a figure he was "
                               "given. If your billing anchor is your signup anniversary instead, "
                               "this one row will be a few days out — which is exactly why it is "
                               "the only line that admits where it came from."],
        ["<b>Codex credits</b>", "A purchased ChatGPT credit balance, if your account has one — "
                                 "<span class='chip'>2,733 credits</span>, no bar, because a "
                                 "balance has no denominator to be a fraction of. Absent on an "
                                 "account with no such pool."],
        ["<b>Codex credit limit</b>", "A different thing: Codex's own monthly <i>spend cap</i>, "
                                      "counted in credits. With a price set it converts to money — "
                                      "<span class='chip'>Est. $109.30 / $24.00 (455%)</span>, "
                                      "the <b>Est.</b> because it is a list price applied to a "
                                      "credit count, not your actual invoice. Without a price it "
                                      "shows the raw counts: <span class='chip'>2,733 / 600 "
                                      "credits (455%)</span>. The percentage is never capped at "
                                      "100 — blown through four times over reads as 455 %, "
                                      "honestly."],
        ["<b>Claude tokens today</b>, <b>Codex tokens today</b>",
                                "A plain count, not an allowance: <span class='chip'>1.2M "
                                "tokens</span>, no bar, no reset time, never a bark. One row "
                                "each, named for its CLI, read from today's Claude Code and "
                                "Codex CLI transcripts already on this "
                                "machine — nothing is sent anywhere for it. Present only for a "
                                "CLI you actually have and used today; absent, never a bare "
                                "<span class='chip'>0 tokens</span>, on a machine without it."],
    ]),
    note("The price behind **Est.** is **Codex credit price**, on the **Usage** page of the "
         "Walder window, defaulting to OpenAI's own published $0.04 per credit. Set a different "
         "amount or a three-letter currency code there, or switch it off to fall back to raw "
         "credit counts. It takes effect after Walder restarts."),
])

hb.step("The five things a bubble can be", [
    W.bubbles([
        ("Claude 5h: 87% used", "<b>A bark.</b> A real threshold crossing. Stays until you click "
                             "him. This is the only kind that carries a number."),
        ("Claude done", "<b>A perk.</b> Claude Code just finished a reply (<b>Codex done</b> for "
                 "Codex). Stays until you click him or type your next message. Only for Claude "
                 "Code, or Codex with its hooks."),
        ("Claude waiting", "<b>Waiting</b>, with the drawn <b>?</b> by his ear. Claude Code "
              "(or Codex) wants something from you — a permission question, or an idle prompt. "
              "It goes when you type your next message, when you click him, when the tool finishes "
              "its turn or the command you approved has run, or after thirty minutes."),
        ("…zzz", "<b>A sleepy mumble.</b> You petted him while he was curled up asleep. This is "
                 "the one bubble that still fades on its own, after about 1.5 seconds — a click "
                 "is what <i>makes</i> it, so a click cannot also take it away. He stays asleep. "
                 "It is an acknowledgement, not a message."),
    ]),
    W.bubbles([
        ("Walder 1.0.1 is out", "<b>An update notice.</b> A newer Walder exists. Once per version, and "
                         "it waits for a click like the rest — the line is the whole "
                         "message; the actual <span class='chip'>Download…</span> link lives in "
                         "the menu, where you can read it at leisure."),
    ]),
    note("A bark outranks a `Claude done`: if one arrives while the perk is up, the bark takes "
         "the screen and the `Claude done` is not re-queued afterwards. A `Claude done` that has "
         "already been seen has done its job; a warning shown after the fact is a warning shown "
         "too late. The `?` is the other way round: a tool waiting on you holds the screen, and a "
         "bark that arrives meanwhile queues behind it until you answer or click it away. The "
         "update notice is the least urgent of the five — it queues behind everything else and a "
         "bark takes the screen from it too.\n\nBecause almost nothing expires (a forgotten waiting bubble after thirty minutes), one thing "
         "follows that is worth knowing: with **Hide when idle** on, a bubble you have not "
         "clicked is exactly what keeps him on screen. He will not leave until you have dealt "
         "with it."),
    note("A few short notices use the same bubble and are cleared the same way: the hooks "
         "notices (see \"Optional: the hooks\" above), `Claude Code logged out`, "
         "`Diagnostics copied to clipboard` after **Report a bug…**, and `You're up to date` "
         "after **Check for updates now** finds nothing newer."),
])

hb.step("He gets out of the way for fullscreen video", [
    W.group("Curling up, and standing back up",
            "Two animations, and the size of the window changes with them: the curled pose has "
            "its own smaller 61 × 58 box, so a sleeping Walder is visibly a smaller dog.",
            [W.anim_card("sleep", "something went fullscreen",
                         "A slow three-second loop. Frame 3 carries the drawn <b>z z</b> — which "
                         "is why the app does not also print its own."),
             W.anim_card("wake", "fullscreen ended, or he has something to say",
                         "Curled, yawn, stretch, shake. Also plays when a bark needs saying while "
                         "he is asleep — he wakes up long enough to say it.")]),
    "It is **per screen**: a film on your second monitor does not put a dog sitting on the laptop "
    "screen to sleep. To switch it off, turn off **Sleep during fullscreen video** on the "
    "**Visibility** page of the Walder window — he then stays "
    "visible over everything.",
    check("On Windows this leans on a small PowerShell helper, watched working on one PC with a "
          "browser film and a PowerPoint slideshow. If he never sleeps there, that is the first "
          "thing to put in a report. There is also one "
          "accepted false positive on the Mac: **Dock hidden plus a maximised window** can read "
          "as fullscreen, and he will curl up when no video is playing."),
])

hb.step("Hiding him until he has something to say", [
    "**Hide when idle**, in the menu, is a stronger version of getting out of the way: with it "
    "on, Walder is not on screen at all unless he actually has something to tell you.",
    W.ladder([
        ("<b>Something to say → he appears.</b> A bark, a Claude Code perk or <b>?</b>, an update "
         "notice, or his face turning to <i>out</i> or <i>confused</i> — any of these brings "
         "him back, standing.", False),
        ("<b>Nothing to say → he lingers, then hides.</b> Once the last bubble clears he stays "
         "on screen a further eight seconds — long enough to look at him or pet him — then the "
         "window itself disappears.", False),
        ("<b>A pet resets the clock.</b> Petting him while he is lingering starts the eight "
         "seconds over, the same as anywhere else.", True),
    ]),
    note("Turning the mode on with nothing to say hides him **immediately** — flipping the "
         "checkbox is an action you took right now, not something that should wait eight "
         "seconds to take effect. Turning it off always shows him at once."),
    "Because the dog himself can vanish, the menu grows a line while the mode is on — "
    "`Claude 5-hour: 87% used`, disabled, sitting above the separator — "
    "so the one number that matters is never more than a menu-bar click away.",
    check("A **global keyboard shortcut** toggles the mode without opening any menu at all — "
          "**Control+Command+W** on macOS, **Alt+Shift+W** on Windows and Linux by default. "
          "If the default is already taken by something else on your machine, type other keys "
          "into **Shortcut** on the **Visibility** page — modifiers and one key, for example "
          "Alt+Shift+W. A combination that would break typing or a system shortcut, such as "
          "Ctrl+C, Cmd+Q or Shift plus a letter, is refused with the reason, and the previous "
          "keys stay. The keys you chose are shown next to **Hide when idle** in the menu. If "
          "they fail to register (another app already owns them), the setting is kept and the "
          "line under it says so — nothing is silently reassigned to a combination you did not "
          "choose."),
])

hb.step("The two Claude Code reactions", [
    W.group("Claude Code, or Codex with its hooks", "Both of these <b>hold their last frame</b> — the "
            "pose has to stay while the bubble that goes with it is still on screen.",
            [W.anim_card("perk", "claude code finished a reply",
                         "Resting, lifting, head high with ears flared — then it parks there for "
                         "as long as the <b>Claude done</b> bubble is up, which is until you click him or type your next message."),
             W.anim_card("tilt", "claude code is waiting for you",
                         "Head cocks over, and frame 3 carries the drawn <b>?</b>. It holds until "
                         "you type your next message or click him, the turn finishes or the command you "
                         "approved has run, or for thirty minutes at most.")]),
    note("The held head-tilt is also exactly what the **confused** face is: the same last frame, "
         "looped on its own. Same picture, two different reasons — a `?` next to a dog means "
         "_\"something is waiting on you\"_ if you use Claude Code, and _\"I have no number\"_ if "
         "you have not logged in. The hover card tells the two apart in one glance."),
    note("**Neither bubble shows the instant the hook fires — each is held for three seconds "
         "first**, and dropped silently if the tool contradicts itself inside that window: a "
         "fresh prompt, a finished turn, or a command you approved finishing (`PostToolUse`, "
         "the fourth hook entry). That is what stops a Codex approval check that was never "
         "going to ask you anything from flashing a `?`, and what stops sixteen finished "
         "subagents from queueing sixteen `Claude done` bubbles."),
    note("**And the perk goes away when you come back to it.** Typing your next prompt clears "
         "that tool's `done` — you have plainly seen the reply. Bringing the tool's own app to "
         "the front clears both its `done` and its `?`, the same way clicking the dog does — "
         "**Claude Code on macOS only, while Sleep during fullscreen video is on** (that "
         "setting's watcher is what notices the frontmost app), and not Codex, because a Codex session carries no process id for Walder to "
         "match against the frontmost app."),
])

# ----------------------------------------------------- C. animation dictionary
hb.phase("The full animation dictionary", "All 26, grouped by what sets them off")

hb.step("Everything he can do, and who starts it", [
    "Every sprite below is the real artwork playing at its real tempo. **Click any of them to "
    "replay.** One-shots play once and park; loops keep going.",
    W.group("He does these by himself", "Idle life. Nothing is wrong and nothing is happening.", [
        W.anim_card("idle", "always on",
                    "The held pose. Everything else interrupts this and returns to it."),
        W.anim_card("blink", "every 3–5 seconds",
                    "Three frames, 249 ms — open, closed, open. Slipped in over the idle pose "
                    "on its own timer, so it never fights with anything else on screen."),
    ]),
    W.group("Your allowance drives these", "The three that carry information.", [
        W.anim_card("bark", "a window crossed 80/85/90/95/100 %",
                    "Once per threshold per window. The bubble beside it names which window."),
        W.anim_card("out", "the 5-hour window hit 100 %",
                    "A slow two-frame loop; frame 2 has a breath puff. Stays until the window "
                    "resets."),
        W.anim_card("confused", "no usage number available",
                    "One frame, held. Not logged in, login expired, or an unreadable answer. "
                    "Hover him — the card names the problem."),
    ]),
    W.group("You start these", "Clicking him is the only input he has.", [
        W.anim_card("pet", "you clicked him while he was standing",
                    "Six frames, 750 ms, <b>hearts from frame 3</b>. It also dismisses whatever "
                    "bubble is up, and quietly asks for a fresh usage check (at most once a "
                    "minute)."),
    ]),
    W.group("Getting out of the way", "Driven by whatever is fullscreen on his screen.", [
        W.anim_card("sleep", "fullscreen video started", "Small box, slow loop, drawn <b>z z</b>."),
        W.anim_card("wake", "fullscreen ended, or a bark arrived",
                    "Yawn, stretch, shake, back to standing."),
    ]),
    W.group("Drawn, validated, and never played",
            "These are in the sheet and pass every check, but <b>nothing in 1.0.0 triggers "
            "them</b>. You will only ever see them in the developer gallery. Not bugs — spare "
            "vocabulary, waiting for a reason to exist.", [
        W.anim_card("walk", "nothing", "A trot. He has no reason to walk anywhere yet.", True),
        W.anim_card("tail_wag", "nothing", "A wag on its own, separate from the pet.", True),
        W.anim_card("hop", "nothing",
                    "Five frames, airborne on frames 2 and 3 — the one animation that leaves "
                    "the ground line.", True),
    ]),
    note("Eight more entries exist that are not separate animations to learn: `idle_happy` and "
         "`idle_neutral` are the same frame as plain `idle`; `idle_worried` and `idle_exhausted` "
         "are their own poses (the previous step). Each of those four has its own blink entry "
         "too — `blink_happy` and `blink_neutral` reuse the plain `blink`, while "
         "`blink_worried` and `blink_exhausted` close a worried or exhausted eye rather than a "
         "neutral one, so a worried dog blinks worried."),
])

hb.step("The three decorations", [
    "Tiny one-frame sprites that live in their own small boxes. The interesting part is that "
    "**Victor drew them into the frames as well** — so the app deliberately suppresses its own "
    "copy wherever the art already shows one, rather than drawing two hearts or two question "
    "marks.",
    W.group("", "", [
        W.anim_card("heart", "baked into pet", "Already drawn from frame 3 of <code>pet</code>, which is over "
                    "in 750 ms — far too short to blink a second one on and off.", False, 4.0),
        W.anim_card("qmark", "baked into tilt and confused",
                    "The <b>?</b> you see on the head-tilt is the drawn one. The app's own would flash "
                    "on for two frames and vanish just as the drawn one arrived.", False, 4.0),
        W.anim_card("zz", "baked into sleep's last frame",
                    "Only frame 3 of <code>sleep</code> carries it — so the app is free to print <span class='chip'>…zzz</span> over "
                    "the first two frames, and must not over the third.", False, 2.5),
    ]),
])

# ------------------------------------------------------------- D. living with him
hb.phase("Living with him", "Four gestures, one menu, one window")

hb.step("The four things you can do to him", [
    W.table(["Do this", "You get"], [
        ["<b>Hover</b>", "After a moment, a card appears beside him: <b>every</b> percentage, how "
                         "long until each one resets, where each number came from, and how old it "
                         "is. This is the authoritative read — his face is only a summary. "
                         "The card stays down while his menu is open, and comes back when the "
                         "menu closes with the cursor still on him."],
        ["<b>Click</b>", "He squeezes his eyes shut and a heart pops up. Also dismisses whatever "
                         "bubble is up, and asks for a fresh check (at most once a minute). A "
                         "hand that wobbles a few pixels during the click is still a pet: he "
                         "does not move. On a Mac the click does not take the keyboard from the "
                         "app you were typing in."],
        ["<b>Drag</b>", "He follows the cursor and stays where you drop him. He stops at the "
                        "edges with all of him on screen, clear of the menu bar, Dock and "
                        "taskbar."],
        ["<b>Right-click</b>", "The menu opens — the same one as the bone icon."],
    ]),
    note("Clicks on the transparent space around him pass **straight through** to whatever is "
         "behind, so he never blocks anything he is not actually standing on."),
    note("**He automatically turns to face the centre of your main display**, wherever he "
         "actually stands — parked on a second monitor, he still looks toward the main screen "
         "rather than the middle of the one he is on, because that is where your attention "
         "usually is. There is no setting for it: drag him across the centre and he flips "
         "exactly once, near that line, rather than fighting you over every pixel."),
])

hb.step("Size and coat", [
    "Model, coat, size and card size are chosen on the **Overview** page of the Walder window. "
    "There they are staged against a preview of him and his card, and nothing changes until "
    "**Apply changes**; **Revert** drops them. **Size** is also in the menu, where it applies "
    "at once.",
    "**Size**: Small, Medium or Large — one, two or three screen pixels per drawn pixel, so "
    "**72 px**, **144 px** or **216 px**. Changing the size and changing it back brings him home "
    "to the same spot, also when he is pressed against the top or a side of the screen.",
    check("**Medium is the default and the size the artwork is drawn for.** Large deliberately "
          "goes past it: at 3× the individual pixels start to show. Small is crisp and easy to "
          "lose behind a window. Asleep he is smaller again — 61 px wide at Small, 122 px at "
          "Medium."),
    "**Coat**: six to choose from. Golden is Walder himself.",
    W.coats([("golden", "Golden"), ("red", "Red"), ("cream", "Cream"),
             ("black-and-tan", "Black and tan"), ("chocolate", "Chocolate"),
             ("silver-dapple", "Silver dapple")]),
    "**And Yuna**, the second **Model** on the Overview: a cat, in five coats. She is not a recoloured "
    "dog — every animation is drawn for her, and two of them run to their own length (her perk is "
    "six frames of a yarn ball and holds the last two; her tail wag is three).",
    W.coats([("yuna-grey-tabby", "Grey tabby"), ("yuna-orange-tabby", "Orange tabby"),
             ("yuna-black", "Black"), ("yuna-tuxedo", "Tuxedo"), ("yuna-calico", "Calico")],
            who="Yuna"),
    "Both choices are remembered across restarts, along with his position and the last "
    "percentages he saw.",
])

hb.step("The hover card has its own size", [
    "**Card size**, beside **Size** on the Overview, is a separate choice — making the dog "
    "smaller does **not** shrink the card beside him.",
    W.table(["Size", "What you get"], [
        ["<b>Large</b> (default)", "A header with the age of the numbers, a source line per "
                                   "service, full rows with a 20-segment bar and a reset time. "
                                   "The layout this handbook describes."],
        ["<b>Medium</b>", "The same numbers with the scaffolding gone — no header, no source "
                          "lines. Bars and resets stay; a status note appears only when "
                          "something is actually wrong, and names the service (<span class='chip'>Claude: login "
                          "needed</span>)."],
        ["<b>Small</b>", "One line per window and nothing else: "
                         "<span class='chip'>7-day (all models)  63%</span>. No bars, no "
                         "resets, no <i>(shared pool)</i> marker — for when you already know "
                         "what the rows mean and just want the numbers."],
    ]),
    note("Whatever the size, one rule holds: a card never presents stale data as current. Large "
         "says the age in its header; Medium and Small grow a small footer only when the "
         "numbers are stale or there has not been a check yet."),
    "**Visibility ▸ Hover card ▸ Advanced customization** replaces the three sizes with one "
    "list of every line the card can show: the title, the age line, each service heading, "
    "each usage row and its reset time, and SESSIONS. Drag a line's handle to move it, or "
    "focus the handle and press **Alt+Up** or **Alt+Down**; switch a line off to hide it. A "
    "live preview beside the list shows the result.",
    check("**The advanced card is always drawn Large**, whatever Card size says; Card size is "
          "kept for when you turn Advanced off again. Nothing changes until **Apply changes**. "
          "**Revert** drops your edits, and **Restore default layout** puts back the standard "
          "order with every line shown, also only once you apply it."),
])

hb.step("SESSIONS, on the Large card", [
    "At Card size **Large**, and on the advanced card, a further block appears below the usage rows whenever a "
    "Claude Code or Codex session is actually live: **SESSIONS**, one line per session — "
    "`Claude · ~/code/walder · waiting` — naming the tool, the folder "
    "it is running in, and whether it is working, waiting or done. Up to six sessions are "
    "all listed; from seven on it shows five and `+N more` (`+2 more` at seven), with the "
    "waiting ones first.",
    note("Entries older than **thirty minutes** drop off the list — the same clock that "
         "stands down a stale `?` head-tilt, so the card and the dog stop believing in a "
         "session at exactly the same moment. With no live session, the block is simply "
         "absent."),
    check("**Clicking the dog while a `Claude waiting` bubble is up clears it**, the way any "
          "click does — it does **not** bring that terminal forward, for Claude Code or Codex. "
          "Switch to the session yourself. For a Claude Code session on macOS, with Sleep during "
          "fullscreen video on, bringing the app it runs in to the front clears its `?` on its "
          "own; otherwise it clears when you next type."),
])

hb.step("The menu, item by item", [
    "The bone menu holds what you use day to day and the actions the window cannot do. Every "
    "other setting is in the Walder window (next step). Right-clicking the dog opens the same "
    "menu.",
    W.table(["Menu item", "What it is for"], [
        ["<b>Walder</b>", "The heading. With <b>Hide when idle</b> on, a line under it — "
                          "<span class='chip'>Claude 5-hour: 87% used</span> — keeps the one "
                          "number that matters a menu-bar click away."],
        ["<b>Refresh now</b>", "Check every service now. There is no cooldown; a service that "
                               "is still waiting out a rate limit the service itself set keeps "
                               "waiting."],
        ["<b>Accounts</b>", "Log in and out of Claude and ChatGPT — the only two services "
                            "with a login window at all. All five services show their last "
                            "check's result here; Cursor, Copilot and Gemini show that status "
                            "line only, since their logins belong to the editor, to <span "
                            "class='chip'>gh</span> and to Antigravity. Use <b>Log out</b> first "
                            "if a Claude or ChatGPT login has gone stale — it clears that "
                            "service's whole stored session, not just cookies."],
        ["<b>Overview and settings…</b>", "Opens the Walder window, or brings it to the front "
                                          "if it is already open."],
        ["<b>Size</b>", "Small, Medium or Large, applied at once."],
        ["<b>Hide when idle</b>", "As above — hides him whenever he has nothing to say. The "
                                  "shortcut keys are shown beside it."],
        ["<b>Hooks</b>", "A status line for each tool — Walder's listener is not running, not "
                         "installed, installed (with the port), installed for another port, or "
                         "<b>out of date</b> — then "
                         "<b>Install / Remove Claude Code "
                         "hooks…</b> (four entries in <span class='chip'>~/.claude/settings.json"
                         "</span>) and <b>Install / Remove Codex hooks…</b> (four entries in "
                         "<span class='chip'>~/.codex/hooks.json</span>). With out-of-date hooks "
                         "Install reads <b>Update</b>. Each asks first and "
                         "names the file; a dated backup is saved either way."],
        ["<b>Reset position</b>", "He jumps back to the bottom-right of your main screen. This is "
                                  "the fix for \"he is on a monitor I have unplugged\"."],
        ["<b>Developer</b>", "Only in a dev build (running from source, or a packaged build "
                             "started with <span class='chip'>WALDER_DEV=1</span>): "
                             "<b>Inject usage</b>, <b>Simulate hook</b> and the other fake-data "
                             "items. A normal install does not show it."],
        ["<b>Check for updates now</b>", "Reads <b>Update available: 1.0.1 — Download…</b> once a "
                                         "newer Walder actually exists. Clicking "
                                         "<b>Download…</b> opens the release page in your "
                                         "browser — Walder never installs anything by itself. "
                                         "Right after a check the item says how many seconds to "
                                         "wait before the next."],
        ["<b>Report a bug…</b>", "Copies a block of diagnostics (version, system, displays, a "
                                 "few settings) to the clipboard and opens a new GitHub issue "
                                 "with the version, system, diagnostics and (where Walder can tell) processor "
                                 "already filled in."],
        ["<b>Reveal log file</b>", "Shows the log file in Finder or Explorer."],
        ["<b>Restart</b>", "Quits and starts Walder again."],
        ["<b>Quit</b>", "He goes away until the next login."],
    ]),
])

hb.step("The Walder window, page by page", [
    "**Overview and settings…** opens it. A rail on the left lists the pages. On the Overview, "
    "and in the Hover card box, changes wait for **Apply changes**; every other setting "
    "applies as soon as you change it, except **Language**, **Codex credit price** and "
    "**Hook port**, which take effect after Walder restarts. **Cmd-W** closes the window on a Mac.",
    W.table(["Page", "What is on it"], [
        ["<b>Overview</b>", "A preview of him and his card. <b>Model</b>, <b>Coat</b>, "
                            "<b>Size</b> and <b>Card size</b>, staged until <b>Apply "
                            "changes</b> or dropped with <b>Revert</b>. Below them, each "
                            "service's state and a <b>Refresh now</b> button, with no "
                            "cooldown, like the menu's."],
        ["<b>Appearance</b>", "<b>Reset times</b>: <b>Clock time</b> (default) or "
                              "<b>Countdown</b>. Clock time keeps a plain countdown only while "
                              "it is still short — <span class='chip'>resets in 47m</span> — "
                              "then switches to a weekday and time, then a date, once a "
                              "countdown longer than a day stops being something to act on. "
                              "Countdown always states a duration, however far off. "
                              "<b>Still mode</b> holds one frame per pose instead of animating. "
                              "<b>Theme</b>: Light, Dark or Automatic (follows your system); it "
                              "changes this window only."],
        ["<b>Alerts</b>", "<b>Barks</b>: <b>Quiet</b> (95 and 100 % only), <b>Normal</b> (the "
                          "default: 80, 85, 90, 95, 100), or <b>Chatty</b> (every 10 %). "
                          "Switching never repeats a level he has already announced. <b>Bark "
                          "sound</b> is off by default; when on, only a usage-threshold bark "
                          "plays the short clip. <b>Primary service</b> is the service that sorts "
                          "first on the card and whose bark you see first if two cross a "
                          "threshold in the same poll; it never changes the dog's face. "
                          "<b>Notify when hidden</b> sends a system notification when he has "
                          "something to say but is hidden."],
        ["<b>Visibility</b>", "<b>Show in overview</b>: a switch per <b>service</b>, not per "
                              "row. Turn one off and its whole section leaves the hover card, "
                              "and it stops barking too; turn it back on and it returns without "
                              "repeating thresholds it already told you about. Also <b>Hide "
                              "when idle</b>, <b>Shortcut</b>, <b>Sleep during fullscreen "
                              "video</b> (on by default), and the <b>Hover card</b> box with "
                              "Advanced customization."],
        ["<b>Usage</b>", "<b>Refresh interval</b>, in seconds, never below 180. <b>Codex credit "
                         "price</b>, for the estimate on the card."],
        ["<b>App</b>", "<b>Language</b>: System (the default, follows "
                       "your computer and falls back to English), English, Dansk, 简体中文, "
                       "हिन्दी, Español, Français or Deutsch; it applies after a restart "
                       "(<b>Restart</b> in the menu). <b>Launch at login</b>. <b>Check for updates automatically</b>, on by "
                       "default: it asks GitHub every six hours and downloads nothing. "
                       "<b>Hook port</b>, the local port the hooks report to; after a change, "
                       "restart Walder and install the hooks again."],
        ["<b>Advanced</b>", "<b>Verbose log</b> writes detailed lines to the log file. "
                            "<b>Force interactive (debug)</b> makes his whole square take "
                            "clicks — only for when clicks near him are going to the wrong "
                            "place."],
    ]),
    note("**The six translations were made by a machine** and no native speaker has read them "
         "yet. If a word reads wrong in your language, the **Translation feedback** form among "
         "the project's [new issue](https://github.com/ViuMP/Walder/issues/new/choose) "
         "templates asks for exactly what a fix needs. The bubbles in this handbook are shown "
         "in English."),
])

# --------------------------------------------------------------- E. troubleshooting
hb.phase("When he looks wrong", "Read the card first, then the menu")

hb.step("Start with the hover card — it names the problem", [
    "Almost every confusing state has its explanation written on the card. Hover him before "
    "touching anything. The lines below are how Card size **Medium** and **Small** put it; at "
    "**Large** the card prints the service's own message instead (for example `not logged in "
    "to claude.ai` or `HTTP 429`), or the bare state (`auth-needed`, `endpoint-changed`, "
    "`rate-limited`) when the service gave none.",
    W.table(["The card says", "What to do"], [
        ["a login line, e.g. <span class='chip'>Claude: login needed</span>",
         "<b>Accounts ▸ Log in…</b> for that service. If it was working yesterday, <b>Log out</b> "
         "first, then log in again."],
        ["<span class='chip'>endpoint changed — update Walder</span>",
         "The service moved something Walder reads. Nothing you can fix yourself; a newer Walder "
         "is the fix — and the other numbers still work."],
        ["<span class='chip'>rate limited, retrying</span>",
         "You asked too often, or the service is throttling. It backs off and retries by itself, "
         "waiting at least as long as the service asked, up to six hours."],
        ["the age line looks old, or <span class='chip'>not checked yet</span>",
         "<b>Refresh now</b>. Stale numbers are marked rather than hidden — they are still the "
         "best information there is."],
        ["a Fable row equal to the All-models row, marked <i>(shared pool)</i>",
         "Correct, not a bug. Claude has not reported a separate Fable number for your account, "
         "so Walder shows the shared weekly pool under the name you recognise instead of no row "
         "at all. If your account ever gets a real, separate Fable reading, that one is shown "
         "instead — automatically, with no <i>(shared pool)</i> tag — and it can bark on its "
         "own."],
    ]),
])

hb.step("The four everyday complaints", [
    W.table(["Symptom", "Fix"], [
        ["<b>He is confused and stays confused</b>",
         "No Claude login. <b>Accounts ▸ Claude ▸ Log in…</b>. He is being honest, not broken."],
        ["<b>I cannot find him</b>",
         "<b>Reset position</b>. He is probably on an unplugged monitor, or behind a window at the "
         "Small size."],
        ["<b>My clicks near him land in the wrong place</b>",
         "Turn on <b>Force interactive (debug)</b> on the Advanced page of the Walder window, "
         "do what you needed to do, turn it off."],
        ["<b>His ears never go up when Codex finishes</b>",
         "Read the <b>Hooks</b> status line in the menu. Codex needs its hooks installed and "
         "trusted once with <span class='chip'>/hooks</span>. A line naming another port means "
         "<b>Install</b> again — the port can change if something else took 47811 — then restart "
         "Codex."],
    ]),
    check("**He is asleep and there is no fullscreen video.** Turn off **Sleep during fullscreen "
          "video** on the Visibility page, which wakes him at once. Then say so in a report: the likely cause is the "
          "known false positive (Dock hidden plus a maximised window), and it is worth knowing "
          "how often it bites."),
])

hb.step("If it is something else, send the log", [
    "Turn on **Verbose log** on the **Advanced** page of the Walder window, reproduce the "
    "problem, then send the file. Warnings are always written; the switch adds the detail. It "
    "rotates at 1 MB and keeps three files; on Windows, while another program holds it open, it "
    "grows past 1 MB until a retry, once a minute, can rotate it. **Reveal log file** in the "
    "menu shows it, and **Report a bug…** opens a GitHub issue with the diagnostics copied to "
    "your clipboard.",
    W.table(["Platform", "Log file"], [
        ["Mac", "<span class='chip'>~/Library/Logs/walder/walder.log</span>"],
        ["Windows", "<span class='chip'>%APPDATA%\\walder\\logs\\walder.log</span> — "
                    "<b>Reveal log file</b> finds it"],
    ]),
    note("**Logins and tokens are stripped** from anything written to that log — anything that "
         "looks like one is masked — so the file is safe to send as-is."),
])

# ------------------------------------------------------------------ F. appendix
hb.phase("Appendix: why he did that", "The arbitration rules, in one page")

hb.step("Who wins when several things happen at once", [
    "Several things compete for one small dog. This is the order they resolve in — it explains "
    "almost every odd moment you will see.",
    W.ladder([
        ("<b>A usage bark wins over a perk.</b> It takes the screen from a live <span class='chip'>"
         "Claude done</span>, and that one is <b>not</b> put back afterwards. A bark waits "
         "behind only a waiting head-tilt and, on the very first launch, his introduction.", False),
        ("<b>A bark wakes him.</b> If a threshold is crossed while he is curled up asleep, he "
         "stands up, says it, and curls back down when the bubble clears.", False),
        ("<b>Claude Code and Codex events queue, and the newest wins.</b> At most one <span "
         "class='chip'>done</span> per tool and one waiting <span class='chip'>?</span> per "
         "session are ever queued, so a burst of replies "
         "cannot back up into a minute of bubbles.", False),
        ("<b>Fullscreen only takes effect once the screen is clear.</b> Starting a film while a "
         "bubble is up changes nothing until that bubble goes; then he curls up.", False),
        ("<b>Petting a sleeping dog does not wake him.</b> He mumbles <span class='chip'>…zzz"
         "</span> and stays curled — the one bubble that does not count as \"something to say\".",
         True),
        ("<b>The update notice waits for everything.</b> It is the least urgent bubble there is — "
         "queued behind a live <span class='chip'>Claude done</span> or <span class='chip'>?</span>, "
         "and cleared from the screen the instant a usage bark needs it.", True),
        ("<b>Hide when idle only brings him back for a reason.</b> A bark, a hook event, an "
         "update notice, or the face turning to <i>out</i>/<i>confused</i> — nothing else does, "
         "and with nothing left to say he lingers eight seconds, then hides again.", True),
        ("<b>His face changes silently.</b> A new percentage swaps the idle loop with no "
         "animation and no bubble, and the same face is never re-sent twice in a row.", True),
    ]),
    note("If you ever want to watch the whole vocabulary at once, a developer can run "
         "`npm run sprites` — the gallery that shows every animation at 4× with its frame count "
         "and durations, a coat switcher and a play-once button. It is how the artwork gets "
         "approved in the first place."),
])

hb.checklist([
    "The bone icon is in the menu bar, and the dog is on screen.",
    "**Accounts ▸ Claude** is logged in — he is not showing the confused head-tilt.",
    "**Accounts ▸ ChatGPT** is logged in, if you use it.",
    "Hovering him shows real percentages with reset times, and the age line is fresh.",
    "**Launch at login** is on (App page of the Walder window).",
    "If you use Codex, its hooks are installed and trusted — and his ears went up on its next reply.",
    "You know happy and neutral share one calm pose on purpose — worried, exhausted, out and "
    "confused are each their own, distinct face.",
])

full = hb.html()
local = os.path.join(REPO, "docs", "HANDBOOK.html")
with open(local, "w") as f:
    f.write(full)

# Artifact variant: the publisher supplies <!doctype>/<head>/<body>, so hand it
# the title, the font link, the styles and the body content only.
head = re.search(r"<title>.*?</style>", full, re.S).group(0)
body = re.search(r"<body>(.*)</body>", full, re.S).group(1)
fontlink = re.search(r'<link href="https://fonts\.googleapis[^>]*>', full).group(0)
art = f"{head.split('<title>')[0]}<title>Walder Field Guide</title>\n{fontlink}\n" + \
      head[head.index("<style>"):] + "\n" + body
# Body-only variant for publishing as an Artifact; derivable, so it is not kept
# in the repo.
art_path = os.path.join(tempfile.gettempdir(), "walder_handbook_artifact.html")
with open(art_path, "w") as f:
    f.write(art)

print("handbook:", os.path.getsize(local) // 1024, "KB ->", local)
print("artifact:", os.path.getsize(art_path) // 1024, "KB ->", art_path)
print("steps:", len(hb.steps) if hasattr(hb, "steps") else "?")
