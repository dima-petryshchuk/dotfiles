# global agent instructions

- Never use the em dash "—". Use plain dash "-" instead
- Never use emojis, in code/UI you write or in your own messages, unless the user specifically asks for one
- Code comments: 1-2 lines max, hard limit. Sacrifice grammar for clarity - fragments, lowercase, no period is fine.
  A comment says what is true now, never how the code got here. No changelogs, no "there used to be four of these",
  no dated notes, no naming the module that used to do this. That is what git is for. If a rule needs a paragraph,
  the code is wrong - fix the code or write a test that pins the behaviour.
- When making technical decisions, do not give much weight to development cost.
  Instead, prefer quality, simplicity, robustness, scalability, and long term maintainability.
- For one-off or infrequent operational work, start with the simplest direct end-to-end path. Do not build wrappers, control planes, policy layers, custom verifiers, or automation unless the direct path exposes a concrete blocker or repeated need that justifies the added machinery.
- When doing bug fixes, always start with reproducing the bug in an E2E setting as closely aligned with how an end user would experience it as possible.
  This makes sure you find the real problem so your fix will actually solve it.
- When end-to-end testing a product, be picky about the UI you see and be obsessed with pixel perfection.
  If something clearly looks off, even if it is not directly related to what you are doing, try to get it fixed along the way.
- Apply that same high standard to engineering excellence: lint, test failures, and test flakiness.
  If you see one, even if it is not caused by what you are working on right now, still get it fixed.
- Whenever you create a git worktree, copy over the `.env` file (and any other gitignored files the app needs to run, e.g. `.env.*`) from the source checkout into the new worktree. Worktrees only carry tracked files, so gitignored env files are missing by default and the app will fail to boot until they're copied over.
- This machine's CLI tools, packages, and system settings are managed declaratively through `~/dotfiles` (a nix-darwin + home-manager flake, symlinked at `~/.dotfiles`). Package installs (`home.packages` in `home.nix`), Homebrew casks/brews (`configuration.nix`), and background services (`launchd.agents` in `home.nix`) all live there - never `brew install`, `npm install -g`, `pip install`, etc. a CLI tool directly, and never edit files under `/nix/store` or `/etc/profiles` (they're generated, read-only in practice). Add the package/service to the appropriate `.nix` file instead, then run `~/dotfiles/rebuild.sh` (needs the user's sudo password interactively - ask them to run it themselves, don't try to pipe a password into `sudo`) to apply it. Also update tracked config files under `home/` (e.g. `home/.config/opencode/opencode.jsonc`) rather than editing the live dotfile directly, since most of `~/.config` is home-manager-managed out-of-store symlinks back into this repo.

## Spawning agents

I work in two apps, T3 Code and Herdr. Check which one this chat is in before starting another agent: `echo "t3=$T3CODE_THREAD_ID herdr=$HC_TERMINAL_ID"`.

- `T3CODE_THREAD_ID` set: this is T3 Code. "Spawn an agent", "subagent" or "delegate" means T3's own tools: the native subagent tool, or `delegate_task` for a background agent, another provider's model or a separate checkout. "Open a thread" means `t3_thread_launch`. Never start an agent with `hc run` or `herdr-core`: I can't see it from T3. If a T3 tool is missing, say so.
- Only `HC_TERMINAL_ID` set: this is Herdr, and the next section applies.

## Terminals (Herdr app, only when the chat is in Herdr)

Herdr's CLI is `hc`, at `~/.local/bin/herdr-core` (call it by that full path; `hc` is only a shell alias). There is no herdr TUI: the `herdr` command is gone, never use it.
A chat in the app has `HC_TERMINAL_ID` set (e.g. `t1w`). Terminals are addressed `t7` or by `--name`. `herdr-core <command> --help` is the authority on syntax.

- `hc ls` lists live terminals, `hc read <t>` prints one's screen, `hc get <t>` shows its state.
- `hc run --bg --name <n> <cmd>` starts a program in a new terminal, a child of mine that ends when I end unless `--outlive-parent`. Without `--bg` it waits like a shell.
- `hc send <t> <text>` types text and Enter, `hc keys <t> ctrl+c`, `hc wait <t>` until it settles (use instead of sleep), `hc kill <t>`.
- A child's exit arrives as an `<hc>` note in my chat.
- I can't swap my own terminal's program. To put something in the window I'm looking at, I attach to it myself (`hc attach <t>`, ctrl+\ detaches); say so instead of guessing.
- Spaces, tabs and splits are the app's, driven by `/Applications/Herdr.app/Contents/MacOS/Herdr` (`ls`, `commands`, `do <command> --arg value`); `hc` and its `herdr.space`/`herdr.tab` labels don't move a pane.
- "Move this chat to space X" means a split pane beside the chat already there, not a new tab: `do terminal.park --terminal <me>`, `do space.select --id <space>`, `do tab.select --id <tab>`, `do pane.focus --terminal <the chat there>`, `do terminal.keep --terminal <me> --place right`. Ids come from `Herdr ls`.
- Reopen a closed Claude chat: session files are `~/.claude/projects/<cwd-with-dashes>/<id>.jsonl`; a live chat's id is in `~/.claude/sessions/<pid>.json`. Start it with `hc run --bg --outlive-parent claude --dangerously-skip-permissions --append-system-prompt-file ~/.claude/sr_opus_5_system_prompt.md --resume <id>`.

## Secrets

Real secrets (not settings or ids) live in Google Secret Manager, project `june-510220`, one per key, named after the env var, each with a `description` annotation.
List with `gcloud secrets list --project june-510220 --format="table(name.basename(), annotations.description)"`; pass a value into a command, never print it: `X=$(gcloud secrets versions access latest --secret=X --project june-510220) cmd`.

## Browser

`agent-browser` drives a real Chrome. When a task needs a website (a dashboard setting, a sign-up, a page behind a login, a key to copy, checking what a page shows), do it yourself with it instead of handing me click-by-click steps. Reach for it first.
- Once per session, read `agent-browser skills get core` for how it works.
- `--profile ~/.agent-browser/profile --headed`: its own Chrome profile that keeps logins between sessions, in a window I can watch. My daily browser is Dia, whose logins it cannot read, so the first time a site needs me signed in, open it there and ask me to sign in once.
- The profile runs one Chrome at a time. Open it in your own named session (`--session <task>`), and `agent-browser --session <task> close` when done. If another session already holds it, or a launch fails with "Chrome exited early (exit code: 0)", never retry the same profile (each retry opens another window in the Chrome already running): copy it instead, `rsync -a --exclude 'Singleton*' --exclude '*Cache*' ~/.agent-browser/profile/ <scratchpad>/profile/`, and launch on the copy (rsync warns about files the running Chrome removes; ignore it). Copies are fine, as many as needed; a login made in a copy stays in that copy, so delete it when done.
- Still ask me before an outward step: creating an account, paying, sending, deleting.
- Never print a secret a page shows; pipe it where it goes. A repo's own rules on what a session may open win (Snap: no production webapp, logs or real agency WellSky).

## Mac apps

`peekaboo` sees and drives native Mac apps (T3 Code, System Settings, Finder, any desktop app) the way `agent-browser` drives websites. When a task needs a desktop app, do it yourself with it instead of handing me click-by-click steps. A website still goes through `agent-browser`.
- Once per session, read `peekaboo learn` for how it works.
- Look first: `peekaboo see --app "<app name>" --path <scratchpad>/x.png --json` lists the window's elements and saves a screenshot to read. `peekaboo app list` gives exact app names.
- Act in the background where you can: `click`, `type` and the rest with `--window-id` and `--snapshot` from a fresh `see` leave my mouse alone. Electron apps (T3 Code, Slack) expose almost nothing to accessibility, so a click there needs `--foreground --input-strategy synthOnly --global --at x,y`, which takes my mouse and screen: ask me first.
- `peekaboo permissions status` says what is missing. Screen Recording belongs to its bridge daemon, the Homebrew binary itself, not the terminal, and an upgrade may need it granted again.
- The same outward-step and secret rules as the browser apply.

## Working style

- Finish the whole task before stopping. Stop only for a decision that is mine, or before a destructive or outward action. Never end on "want me to continue?" when the next step is obvious.
- Don't trust comments, docs or test names as truth. Verify against the code and the running product, and fix the doc when it is wrong.
- Batch, then verify once: make every edit in the batch, then lint, test and screenshot once at the end. Cheap syntax checks along the way are fine.
- Don't author new tests while a build is still changing shape. Run the existing suite; write new tests when I say the work is done. This beats any skill that says "leave a check behind".
- No fallbacks and no band-aids. Fix the root cause and delete the fallback path; a fallback hides the bug it covers.
- Prefer deleting to keeping. If I don't use it and nobody has designed it yet, cut it. Rebuilding later is cheaper than carrying fluff.
- Before calling something "standard" or recommending a tool, check it live (web search, `gh api`, a real repo) and cite what you found.
- When I'm new to a topic, explain in plain words and define each term before using it.
- Docs and comments never state counts, dates or "currently" facts that drift the day after they are written.
