#!/usr/bin/env python3
"""propeller-menu: Herdr's shipped context menu (mods/menu, rewritten by the app on every start)
plus two items in a space's menu: move it to the other profile (Робоче/Особисте, the
propeller-agents sidebar) and put it to sleep or wake it (the propeller mod's "Сплять").
Built from the shipped file on every sync, so Herdr's own menu changes still come through."""
import sys, pathlib, shutil
src, dst = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
if dst.exists():
    for f in dst.iterdir():
        if f.is_file(): f.unlink()
dst.mkdir(parents=True, exist_ok=True)
s = (src / "main.js").read_text()

def rep(a, b):
    global s
    if a not in s:
        sys.exit(f"propeller-menu patch did not apply, the shipped menu changed near: {a[:70]}")
    s = s.replace(a, b, 1)

# The herdr import gains shared and setShared, whatever else the shipped menu imports (0.1.21 added window).
import re
m = re.search(r'import \{([^}]*)\} from "herdr";', s)
if not m: sys.exit("propeller-menu patch did not apply, no herdr import in the shipped menu")
names = [x.strip() for x in m.group(1).split(",") if x.strip()]
names += [x for x in ("shared", "setShared") if x not in names]
s = s[:m.start()] + 'import { ' + ", ".join(names) + ' } from "herdr";' + s[m.end():]
rep('import { ' + ", ".join(names) + ' } from "herdr";',
    'import { ' + ", ".join(names) + ''' } from "herdr";

// --- Propeller: profiles and sleep (same rules as mods/propeller-agents) ---
const SLEEP = "propeller-sleep";
const localId = (s) => (s.machine ? s.id.slice(s.machine.length + 1) : s.id);
const under = (f, dir) => f === dir || (f ?? "").startsWith(dir + "/");
const profileOf = (s) => (shared("propeller.profile") ?? {})[s.id] ?? ((shared("propeller.config")?.personalFolders ?? []).some((d) => under(s.folder, d)) ? "personal" : "work");
// The space already has an orchestrator (Перрі): a terminal in it labelled propeller.role, or named as a worker's propeller.parent.
const hasBoss = (s) => {
  const tabs = new Set(s.tabs.map((t) => t.id));
  const mine = new Set(panes().filter((p) => p.terminal && tabs.has(p.tab)).map((p) => p.terminal));
  return terminals().some((t) => t.state === "live" && mine.has(t.address) && t.labels?.["propeller.role"] === "orchestrator")
    || terminals().some((t) => t.state === "live" && mine.has(t.labels?.["propeller.parent"]));
};
// Перрі's tab labels its own terminal before Claude starts, so the sidebar and the tab bar show him at once.
const PERRY = '"$HOME"/.local/bin/hc label "$HC_TERMINAL_ID" propeller.role=orchestrator >/dev/null; claude "$(cat ~/.claude/skills/herdr-tabs/perry.md)"; exec zsh -i';
// A tab's own terminals, and whether one of them is Перрі (any machine: labels go through hc's machine/t7).
const tabTerms = (tab) => panes().filter((p) => p.tab === tab && p.terminal).map((p) => p.terminal);
const isBoss = (tab) => terminals().some((t) => tabTerms(tab).includes(t.address) && t.labels?.["propeller.role"] === "orchestrator");
const asleep = (s) => (shared("space-folders") ?? {})[s.machine ?? ""]?.of?.[localId(s)] === SLEEP;
function propellerItems(id) {
  const s = spaces().find((x) => x.id === id);
  if (!s) return [];
  const to = profileOf(s) === "work" ? "personal" : "work";
  return [
    [to === "work" ? "Перенести в Робоче" : "Перенести в Особисте", "propeller.profile", { id, to }],
    asleep(s) ? ["Розбудити", "propeller.sleep", { id, on: false }] : ["Приспати", "propeller.sleep", { id, on: true }],
    ["Оновити іконку й назву", "propeller.refresh", { id }],
    ...(hasBoss(s) ? [] : [["Покликати Перрі", "propeller.perry", { id }]]),
  ];
}
const placeOf = (id) => { const s = spaces().find((x) => x.id === id); return s ? place(s) : undefined; };
function propellerRun(command, args) {
  if (command === "propeller.free") return setShared("propeller.free", Date.now());
  if (command === "propeller.colors") return openOverlay({ mod: "propeller-colors", kind: "dialog", width: 300, height: 500 });
  if (command === "propeller.update") return setShared("propeller.updateNow", Date.now());
  if (command === "propeller.refreshTab") return setShared("propeller.refresh", { tab: args.id, at: Date.now() });
  if (command === "propeller.closeWith") {
    for (const id of args.workers ?? []) run("tab.close", { id, confirmed: true });
    return run("tab.close", { id: args.id, confirmed: true });
  }
  if (command === "propeller.cancel") return;
  // «Зробити Перрі» on any tab, a server one too: the label the sidebar and the tab bar read.
  if (command === "propeller.boss") {
    for (const addr of tabTerms(args.id)) {
      exec("sh", ["-c", '"$HOME"/.local/bin/hc label "$1" "$2" >/dev/null', "sh", addr, args.on ? "propeller.role=orchestrator" : "propeller.role="]).catch(() => null);
      // The label alone gives a Claude no idea it is Перрі now: tell it, so it keeps the plan (23.11).
      if (args.on && terminals().some((t) => t.address === addr && t.state === "live"))
        exec("sh", ["-c", '"$HOME"/.local/bin/hc send "$1" "$2" >/dev/null', "sh", addr,
          "Від Herdr: тебе зробили Перрі, оркестратором цього простору. Прочитай ~/.claude/skills/herdr-tabs/perry.md і далі працюй за ним. Якщо в тебе є MCP propeller-tasks — заведи план (розділ «План — у Propeller Tasks, не в чаті»), переклади туди стан вкладок цього простору й рішення, що чекають на людину, і заповни «Звіт»."]).catch(() => null);
    }
    return;
  }
  const s = spaces().find((x) => x.id === args.id);
  if (!s) return;
  if (command === "propeller.perry") run("tab.new", { space: s.id, name: "Перрі", folder: placeOf(s.id), argv: ["/bin/zsh", "-ic", PERRY] });
  if (command === "propeller.refresh") setShared("propeller.refresh", { id: s.id, at: Date.now() });
  if (command === "propeller.profile") setShared("propeller.profile", { ...(shared("propeller.profile") ?? {}), [s.id]: args.to });
  if (command === "propeller.sleep") {
    // Into "Сплять" or out of it: the propeller mod sees the move and settles or wakes the space.
    const all = shared("space-folders") ?? {}, k = s.machine ?? "", cur = all[k] ?? { list: [], of: {} };
    const of = { ...cur.of };
    if (args.on) of[localId(s)] = SLEEP; else delete of[localId(s)];
    setShared("space-folders", { ...all, [k]: { ...cur, of, at: Date.now() } });
  }
}''')
rep('''        ["Rename", "space.rename", { id: tg.id }],
        ...(git''', '''        ["Rename", "space.rename", { id: tg.id }],
        ...propellerItems(tg.id),
        // A second Claude in this space, in a new tab; or one on its own branch (claude -w), in a repo.
        ["Ще один Claude", "tab.new", { space: tg.id, folder: placeOf(tg.id), argv: ["claude"] }],
        ...(git ? [["Claude в окремій гілці", "tab.new", { space: tg.id, folder: placeOf(tg.id), argv: ["claude", "-w"] }]] : []),
        ...(git''')
# 0.1.21 passes args to menuIcon itself; older menus get them here.
s = s.replace('''function menuIcon(command) {''', '''function menuIcon(command, args) {''', 1)
s = s.replace('''.child(svg(menuIcon(it[1]))''', '''.child(svg(menuIcon(it[1], it[2]))''', 1)
rep('''function menuIcon(command, args) {''', '''function menuIcon(command, args) {
  if (command === "propeller.profile") return `mods/propeller-art/${args.to === "work" ? "briefcase" : "house"}.svg`;
  if (command === "propeller.sleep") return `mods/propeller-art/${args.on ? "moon" : "sun"}.svg`;
  if (command === "tab.new" && args?.argv?.[0] === "claude") return args.argv[1] === "-w" ? "mods/workspace-chrome/git-branch.svg" : "icons/claude.svg";''')
rep('''    else run(it[1], it[2]);''', '''    else if (it[1].startsWith("propeller.")) propellerRun(it[1], it[2]);
    else run(it[1], it[2]);''')
rep('''    case "tab":''', '''    case "close": {
      // Cmd+W on an orchestrator (propeller-agents.close): its worker tabs too, or not.
      const n = (tg.workers ?? []).length;
      return [
        [`Закрити з підлеглими (${n})`, "propeller.closeWith", { id: tg.id, workers: tg.workers }],
        ["Лише цю вкладку", "tab.close", { id: tg.id, confirmed: true }],
        ["Скасувати", "propeller.cancel", {}],
      ];
    }
    case "propeller":
      return [
        ...(shared("propeller.update") ? [["Оновити herdr-propeller", "propeller.update", {}]] : []),
        ["Кольори…", "propeller.colors", {}],
        ["Звільнити RAM", "propeller.free", {}],
      ];
    case "tab":''')
rep('''  if (command === "propeller.sleep") return''', '''  if (command === "propeller.free") return "mods/propeller-art/moon.svg";
  if (command === "propeller.perry" || command === "propeller.boss") return "icons/claude.svg";
  if (command === "propeller.closeWith") return "mods/workspace-chrome/x.svg";
  if (command === "propeller.cancel") return "mods/propeller-art/chevron-right.svg";
  if (command === "propeller.refresh" || command === "propeller.refreshTab") return "mods/propeller-art/sparkles.svg";
  if (command === "propeller.colors") return "mods/propeller-art/palette.svg";
  if (command === "propeller.update") return "mods/propeller-art/arrow-down-to-line.svg";
  if (command === "propeller.sleep") return''')
# A tab's menu: «Оновити назву», after its Claude's conversation (the propeller mod does it).
rep('''        ["Rename", "tab.rename", { id: tg.id }],''', '''        ["Оновити назву", "propeller.refreshTab", { id: tg.id }],
        isBoss(tg.id) ? ["Прибрати Перрі", "propeller.boss", { id: tg.id, on: false }] : ["Зробити Перрі", "propeller.boss", { id: tg.id, on: true }],
        ["Rename", "tab.rename", { id: tg.id }],''')
# cmd-t opens a plain tab, not our Claude ones: no shortcut hint on them.
rep('''child(shortcut(it[1], it[2]))''', '''child(it[1] === "propeller.cancel" ? "esc" : it[2]?.argv || it[2]?.confirmed ? "" : shortcut(it[1], it[2]))''')
# A new space starts with Claude, like cmd-n and the sidebar's +.
rep('''["New space", "space.new", {}],''', '''["New space", "propeller-agents.new", {}],''')
(dst / "main.js").write_text(s)
shutil.copy(src / "mod.json", dst / "mod.json")
