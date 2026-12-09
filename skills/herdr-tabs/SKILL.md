---
name: herdr-tabs
description: Inside the Herdr app (`herdr-app status` answers), open a worker tab with its own Claude, in this same space by default, for a separate task instead of doing it in this conversation. Use when the user asks to open a tab or space for something ("відкрий таб для…", "open a tab where we'll work on…"), or asks for something that clearly drifts from this tab's topic and would make a session of its own (another project, a separate feature or bug, a long job); then watch it and come back with its result. Not for small, quick things or for continuing the current topic.
---

# A separate task → a new Herdr tab or space

Only inside Herdr: `herdr-app status` prints JSON (with `"space"`, the space in front). If it
fails, Herdr isn't running here: work as usual. Never start Herdr or the `hc` server yourself
(`open`, `hc server start`, `hc machine add`): a core started from a Claude session inherits its
environment, and Claude in Herdr stops saving conversations.

## Where: a worker tab in this space

A space is a project: this tab is its orchestrator, the other tabs are its workers. So by
default the new task is **a new tab in the space this Claude runs in**, even when the space has
another name, and even for a big job:

    S=$(python3 ~/.claude/skills/herdr-tabs/here.py | python3 -c 'import json,sys; print(json.load(sys.stdin)["space"])')
    herdr-app do tab.new "{\"space\": \"$S\", \"name\": \"...\", \"folder\": \"...\", \"argv\": [...]}"

(`here.py` finds this Claude's own terminal; not `herdr-app status`, which is whatever space
is in front.) Always pass the space, also with flags (`--space "$S" --name … --task …`):
without it Herdr opens the tab in the space the user is looking at. `tab-guard.py` (a hook
from `install.sh`) stops such a call. If the user names another space («у воркспейсі АпМап»), find it in
`herdr-app ls` by name and open the tab there. Only when they ask for a new space (a new
project of its own: «новий воркспейс», «окремий простір») use
`herdr-app do space.new '{"name": "...", "folder": "...", "argv": [...]}'`.

A new space on another machine (`"machine": "propeller"`) that carries on the work of this space:
`python3 ~/.claude/skills/herdr-tabs/nest.py <its id>` right after, so the sidebar shows its tabs
under this space with a server chip instead of a project of its own (`--off <id>` undoes it).

Both print JSON with `terminal` (e.g. `t42`); keep it. To the user, call a tab by its name in Herdr, never by its terminal address (`t42`): they don't see addresses. Name the tab after the task, short. The
folder is the project's (the vault's MAP.md → «Код», or `~/code/<name>`).

## How

1. **Write a brief** to a file in your scratchpad, with a quoted heredoc (`<<'EOF'`; unquoted,
   backticks run). It stands on its own, the new Claude sees nothing of this conversation: the
   context (project, paths, what's decided), the user's request in their own words, what counts as
   done, for code "a branch and a PR, don't merge it yourself", "answer the user briefly, in
   <their language>". And always this paragraph, word for word:
   «Пам'ять простору: на старті прочитай `python3 ~/.claude/skills/herdr-tabs/memory.py --show`.
   Рішення Артема, факти й домовленості, що знадобляться іншим сесіям цього проєкту, допиши
   туди одним рядком: `python3 ~/.claude/skills/herdr-tabs/memory.py --add "…"`. Не звіт і не
   перелік зробленого, лише те, без чого наступна сесія помилиться.»
2. **Start it.** argv runs without a shell and Herdr's PATH may be bare, so go through the user's
   shell, and keep a shell after Claude exits:
   `["/bin/zsh", "-ic", "claude \"$(cat <brief>)\"; exec zsh -i"]`
   In a git repo use `claude -w <name>` (its own worktree, so two sessions don't edit the same files).
   Plain `claude`, never by an absolute path.
3. **Mark it as your worker**, so Cmd+W on your tab offers to close it too:
   `hc label <terminal> propeller.parent=$(python3 ~/.claude/skills/herdr-tabs/here.py | python3 -c 'import json,sys; print(json.load(sys.stdin)["terminal"])')`
4. **Tell the user in one line** which tab you opened, in which space and what it does.
   It opens in the background; don't switch them to it unless they asked to go there.

## The space's memory

Each space has one memory file all its sessions share (`memory.py`: `--show`, `--add "…"`,
`~/.claude/herdr-memory/<space id>.md` on the machine the space runs on). Read it before starting
work in a space; add a line when the user decides something or a fact turns up that the next
session would otherwise get wrong. Keep it short: replace stale lines rather than piling up.

## Watch it

`hc wait <terminal>` blocks until that Claude stops working; `hc read <terminal>` prints its
screen. Run the wait in the background and, when it returns, read the screen and come back with
the result and a next step (merge the PR, look at a diff). Never type into a tab that is still
working (`hc send` only once it waits for input, and only what the user asked for).

## Keep live setups out of it

A session started to test something works on copies only (its worktree, a temporary `HOME`), not
on symlinks in `~/.config`, the main clone's branch or live config files.
