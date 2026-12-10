# herdr-propeller

A sidebar for running many Claude Code sessions in [Herdr](https://herdr.dev), the terminal
workspace app. Built as Herdr mods and config, not a fork, so Herdr's updates keep coming.

<img src="docs/sidebar.png" width="290" alt="The sidebar: profiles, groups by attention, the octopus card with limit rings">

- **Groups by attention.** Spaces sorted into «Чекає на тебе» (needs you), «Нове» (unread),
  «В роботі» (working), «Готово» (done) and «Сплять» (asleep), newest first. Right-click a group
  pill to pick the working indicator: Herdr's circle, dots, pulse, braille, moon, bars.
- **Two profiles, like Dia's.** «Робоче» (work) and «Особисте» (personal): a space is personal
  when its folder is under one of your personal folders, or when you move it there (right-click
  a space, or drag it onto the profile). Swipe sideways with two fingers to flip between them.
- **Sleep.** A space without activity for a day goes to «Сплять»: its idle Claudes quit to free
  memory, and open again with `claude --resume` when you come back. Drag a space in or out by hand.
- **Claude comes back after a reboot.** Each tab that had a Claude conversation resumes it.
- **Icons for spaces.** ✨ asks Claude to pick one per space: the app's own icon from its code,
  else a brand logo (Simple Icons), else a Lucide icon.
- **The octopus card.** Claude's 5-hour and weekly limits as rings, with time to reset.
  Right-click it to free RAM (quit idle Claudes outside the open space).
- **Context menu.** Herdr's own, plus: move to the other profile, sleep or wake, another Claude
  in this space, a Claude on its own branch (`claude -w`).
- **Claude Code skill `herdr-tabs`.** Ask Claude to open a tab or space for a task, and it
  starts another Claude there with a brief, then watches it (`hc wait`) and brings back the result.
- **Glass layout** in light and dark, following the system. Its colours are yours to pick:
  right-click the octopus card → «Кольори…» for a hue wheel and ready palettes (teal, sky,
  indigo, violet, rose, sand, moss, graphite), plus saturation and lightness sliders, and the accent (automatic, or one of seven); both
  appearances change together, and the text keeps its contrast.
- **New spaces start with Claude.** Cmd+N and the sidebar's + open a space in the shown
  profile's folder with Claude running; Cmd+T stays a plain terminal tab.
- **Spaces and tabs name themselves.** A space or tab nobody named takes its Claude's title
  for the conversation and follows the topic; rename it yourself and the name stays yours.
  Right-click a space for «Оновити іконку й назву», a tab for «Оновити назву».
- **Перрі, a space's orchestrator.** Right-click a space for «Покликати Перрі»: a new tab whose
  Claude reads the space's tabs, sums them up and opens worker tabs for separate tasks
  (`skills/herdr-tabs/perry.md`). An orchestrator tab (labelled `propeller.role=orchestrator`,
  or one that worker tabs name as `propeller.parent`) shows Perry in the sidebar and the tab bar.
- **A server Claude can ask for the Mac.** The server can't reach the Mac, so a Claude there that
  needs something only the Mac has runs `mac-ask "Title" < brief.md` (`bin/mac-ask`, copy it to
  `~/.local/bin` on the server). The request shows in «Чекає на тебе»; a click opens a Mac tab with
  Claude and the brief (right-click declines), and its answer goes back to the asking terminal.
  Nothing runs on the Mac without that click.
- **A server Claude can open worker tabs.** Tab commands live in the Mac app, so a Claude on the
  server runs `herdr-tab [--model sonnet] "Tab name" < brief.md` (`bin/herdr-tab`, also in
  `~/.local/bin` there). Within ~30 s the Mac opens that tab in the asker's own server space, with
  Claude and the brief, labels it as the asker's worker and sends back its terminal address. It
  runs on the server, so no click is needed.
- **«План», the space's plan beside the panes.** Перрі keeps the plan of his space in Propeller Tasks
  (a board with «Чекає на тебе», «В роботі», «На рев'ю», «Готово») and labels his terminal
  `propeller.plan=<project id>`; the «План» pill in the tab bar opens it in the side panel. A task
  opens in place with its comments and a field: the comment goes into the task and to Перрі, so the
  talk about one task stays in its card. Needs `~/.config/herdr-app/data/plan-auth-header`
  (`Authorization: Bearer <token>`, 600) with a Propeller Tasks token (read, write).
- **«Батарея»: what drains the battery.** A pill in the tab bar (and, on battery, the watts in the
  status bar) opens a block in the side panel: how many watts the Mac draws now, % and time left;
  who takes it, in ≈ W and % CPU, in folding groups: Claude by Herdr space (click: its tabs),
  simulators by device name and uptime, the browser, apps, and macOS's own services with what each does; and what can go
  (a simulator with no window for over an hour, Claudes alive in a sleeping space, a space idle for a
  day), each closed with a confirmed click. Spaces you're working in are never offered. It measures
  only while open, once in 2 min, with one `ps` and one `ioreg`. The side panel is a column of
  separate blocks: «План» and «Батарея» open on their own or both at once.
- **«На Мак»: tasks from Propeller Tasks.** A task someone sends «На Мак» on the web (work only the
  Mac can do: Xcode, a simulator) opens here by itself, in a new Claude tab of the space named by
  its project's `herdr_workspace` (else in «На Мак», and the task gets a note why). Herdr polls with
  `agent-next {target:'mac'}`, keeps the lease alive while the tab lives, and releases the task when
  the tab closes without a result. Off until `~/.config/herdr-app/data/mac-tasks-auth-header`
  (`Authorization: Bearer <token>`, 600) holds a person's token with scope `mac`; the interval and
  the fallback space are `"macTasks": {"intervalSec": 45, "defaultWorkspace": "На Мак"}` in
  `~/.config/herdr-propeller.json`. Contract: `docs/herdr-mac.md` in propeller-tasks.

The interface is in Ukrainian.

## Install

1. `brew install --cask herdr-app`, then open Herdr once from Spotlight.
2. `git clone https://github.com/Propeller-Crew/herdr-propeller.git ~/code/herdr-propeller && ~/code/herdr-propeller/install.sh`
3. Your folders: copy `config.example.json` to `~/.config/herdr-propeller.json` and edit it.
   `workFolder` and the first of `personalFolders` are where + makes a new space; `ownProducts`
   (optional) tells the icon picker about your own apps and where their code is.
4. Limits on the card: the Claude Code status line has to save them. In your statusLine script
   (it gets the status JSON on stdin) add:
   `limits=$(echo "$input" | jq -c '.rate_limits // empty'); [ -n "$limits" ] && printf '%s' "$limits" > "$HOME/.claude/rate-limits.json"`

Updates: the octopus card checks GitHub every few hours and shows a badge when there is a new
version; right-click it → «Оновити herdr-propeller». By hand: `git -C ~/code/herdr-propeller pull && ~/code/herdr-propeller/install.sh`.

Don't start Herdr (or `hc`) from inside a Claude Code session: the core inherits
`CLAUDE_CODE_CHILD_SESSION` and Claude in it stops saving conversations. Start it from Spotlight.

## What's here

- `mods/propeller/`: resume, sleep, icons, the octopus card. State in `~/.config/herdr-app/data/propeller-state.json`.
- `mods/propeller-agents/`: the sidebar.
- `patches/`: our changes to other mods, applied on every sync: Herdr's context menu
  (`propeller-menu`), space-folders and Islands' tab bar.
- `sync-mods.sh`: builds the patched mods from `~/code/herdr-ext` and links everything into the app.
  `install.sh` clones those upstreams at the commits our patches fit, then runs it.
- `layout-propeller.json`: the layout; `make-glass.py` derives the glass one from it.
- `themes/`, `keys.json` (alt-up/down through the list), `art/` (icons), `octopus/` (the card's frames).
- `import-cmux.py`: moves workspaces and Claude conversations over from cmux.
- `config.toml`, `limits.py`: for the terminal version of herdr (TUI), unused by the app.

## Credits

- [Herdr](https://herdr.dev).
- [Islands](https://github.com/CodeyPacker/herdr-mods) by CodeyPacker (MIT), the card layout and tab bar.
- [herdr-space-folders](https://github.com/jankeesvw/herdr-space-folders) by jankeesvw (MIT).
- [herdr-sim](https://github.com/wobsoriano/herdr-sim) by wobsoriano (MIT).
- Icons: [Lucide](https://lucide.dev) (ISC, `art/LICENSE`), [Simple Icons](https://simpleicons.org) fetched on demand.
- The pixel octopus comes from our cmux sidebar.

MIT, see `LICENSE`.
