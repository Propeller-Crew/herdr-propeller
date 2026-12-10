// «Батарея»: що садить батарею, у правій панелі поруч із «Планом» (кожен блок відкривається окремо,
// можна обидва). Зверху: скільки ноут бере зараз (ioreg AppleSmartBattery), % і час до нуля. Далі —
// хто їсть, людською мовою і в ≈ Вт: Claude за просторами Herdr (клік — їхні вкладки), симулятори,
// браузер, програми, служби macOS з поясненням. Групи згортаються. Зверху — що можна закрити, з дією
// після підтвердження.
//
// Дешево, бо картка, що міряє батарею, не має її садити (10.12: ноут брав 18 Вт замість 5–8):
// - рахує лише поки блок видно, раз на 2 хв (і одразу, коли його відкрили);
// - за раз: один `ps` і один `ioreg`, без sudo і без `top` (той сам рахує секунду);
// - навантаження — дельта CPU-часу кожного процесу між двома замірами, а не миттєвий знімок;
// - pid → термінал Herdr бере з shared("propeller.procs"), який мод propeller і так збирає
//   своїм `hc get` кожні 15 с, тож жодного зайвого виклику hc.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, panes, theme, exec, home, shared, setShared, layout, run, checking } from "herdr";
import * as fs from "fs/promises";

const ART = "mods/propeller-art";
const POLL = 120000;
const HOUR = 3600, DAY = 86400;
const SLEEP_FOLDER = "propeller-sleep";

const find = (n, id) => (n?.id === id ? n : (n?.children ?? []).reduce((r, c) => r ?? find(c, id), null));
const shown = () => { const root = layout(), p = find(root, "panel"), b = find(root, "battery"); return Boolean(p && !p.hidden && b && !b.hidden); };

// ps: "02-07:19:30", "23:55:00", "11:32" (elapsed); "66:21.45", "1:02:03.45" (CPU time).
const secs = (x) => {
  const [d, rest] = x.includes("-") ? x.split("-") : ["0", x];
  return Number(d) * DAY + rest.split(":").reduce((a, p) => a * 60 + Number(p), 0);
};
const ago = (s) => (s >= 2 * DAY ? `${Math.floor(s / DAY)} доби` : s >= DAY ? "добу" : s >= HOUR ? `${Math.floor(s / HOUR)} год` : `${Math.max(1, Math.round(s / 60))} хв`);
const hm = (min) => `${Math.floor(min / 60)}:${String(Math.round(min % 60)).padStart(2, "0")}`;
const GB = (kb) => { const g = kb / 1048576; return g >= 1 ? `${g.toFixed(1).replace(".", ",")} ГБ` : `${Math.round(kb / 1024)} МБ`; };
const W = (w) => `${Math.abs(w) >= 10 ? Math.round(Math.abs(w)) : Math.abs(w).toFixed(1).replace(".", ",")} Вт`;

// ioreg prints a negative current as its unsigned 64-bit twin (18446744073709550000-ish).
function signed(v) {
  if (v == null) return null;
  const b = BigInt(v);
  return Number(b >= 1n << 63n ? b - (1n << 64n) : b);
}

async function battery() {
  const r = await exec("/usr/sbin/ioreg", ["-rn", "AppleSmartBattery"], { timeout: 5000 }).catch(() => null);
  const out = r?.stdout ?? "";
  if (!out) return null;
  const top = (k) => out.match(new RegExp(`"${k}" = (\\d+|Yes|No)\\b`))?.[1];
  const tel = (k) => out.match(new RegExp(`"PowerTelemetryData" = \\{[^}]*"${k}"=(\\d+)`))?.[1];
  const mV = Number(top("Voltage")), mA = signed(top("InstantAmperage") ?? top("Amperage"));
  const ext = top("ExternalConnected") === "Yes";
  const left = Number(top("TimeRemaining"));
  return {
    pct: Number(top("CurrentCapacity")),
    ext, charging: top("IsCharging") === "Yes", full: top("FullyCharged") === "Yes",
    // Into (+) or out of (−) the battery, W.
    watts: mV && mA != null ? (mV * mA) / 1e6 : null,
    // What the whole Mac draws, from the adapter or the battery (mW).
    system: tel("SystemLoad") ? Number(tel("SystemLoad")) / 1000 : null,
    minutes: left > 0 && left < 65535 ? left : null,
  };
}

// Memory as Activity Monitor counts "used": apps (anonymous − purgeable) + wired + compressed; and swap.
async function memory() {
  const r = await exec("/bin/sh", ["-c", "vm_stat; /usr/sbin/sysctl -n hw.memsize vm.swapusage"], { timeout: 5000 }).catch(() => null);
  const out = r?.stdout ?? "";
  const page = Number(out.match(/page size of (\d+)/)?.[1] ?? 16384);
  const n = (k) => Number(out.match(new RegExp(`${k}:\\s+(\\d+)`))?.[1] ?? 0);
  const total = Number(out.match(/^(\d{9,})$/m)?.[1] ?? 0);
  if (!total) return null;
  const used = (n("Anonymous pages") - n("Pages purgeable") + n("Pages wired down") + n("Pages occupied by compressor")) * page;
  const swapM = Number(out.match(/used = ([\d.]+)M/)?.[1] ?? 0);
  return { total, used: Math.min(used, total), swap: swapM * 1048576 };
}

async function processes() {
  const t0 = Date.now();
  const r = await exec("/bin/ps", ["-Axo", "pid=,ppid=,etime=,time=,rss=,comm="], { timeout: 8000 }).catch(() => null);
  processes.ms = Date.now() - t0;
  const list = new Map();
  for (const line of (r?.stdout ?? "").split("\n")) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\d+)\s+(.+)$/);
    if (m) list.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), age: secs(m[3]), cpu: secs(m[4]), rss: Number(m[5]), comm: m[6] });
  }
  return list;
}

// An app's own process: ".../X.app/Contents/MacOS/X" with no app nested in it (its helpers are
// ".../X.app/.../Helper.app/..."). The browser and the other apps count only while that one runs:
// closed Safari left SafariLinkExtension & co., and the card kept showing «Safari» (Artem, 10.12).
const mainApp = (comm) => { const m = comm.match(/\/([^/]+)\.app\/Contents\/MacOS\/[^/]+$/); return m && comm.split(".app/").length === 2 ? m[1] : null; };
const appOf = (comm) => comm.match(/\/([^/]+)\.app\//)?.[1] ?? null;
// macOS itself: its daemons and its own background apps (Dock, ControlCenter), not its user apps
// (/System/Applications, Safari in /System/Cryptexes/App).
const isSystem = (comm) => !comm.startsWith("/") || /^\/(System\/Library|System\/Cryptexes\/App\/usr|Library\/PrivateFrameworks|Library\/Apple|usr|sbin|bin)\//.test(comm);
const BROWSERS = { Dia: "Shift+Esc — Task Manager: яка вкладка їсть", "Google Chrome": "Shift+Esc — диспетчер вкладок", Arc: "Shift+Esc — Task Manager вкладок", Safari: "Window → Activity: яка вкладка їсть" };
// macOS's own services, in words: what each does, so it's clear there's nothing to close.
const SYS = {
  WindowServer: "малює все на екрані: більше вікон, анімацій і зовнішніх моніторів — більше роботи",
  kernel_task: "ядро macOS; коли ноут гарячий, навмисно бере CPU, щоб охолонути",
  mds_stores: "Spotlight індексує файли (після великих змін на диску)", mds: "Spotlight: керує індексом", mdworker_shared: "Spotlight читає нові файли", mdworker: "Spotlight читає нові файли",
  duetexpertd: "Siri-підказки: вчиться, які програми й контакти ти береш", syspolicyd: "Gatekeeper: перевіряє підписи програм і скриптів (багато під час збірок)",
  trustd: "перевіряє сертифікати сайтів і підписи", contactsd: "Контакти: синхронізація з iCloud", AddressBookSourceSync: "Контакти: синхронізація з iCloud",
  cloudd: "iCloud синхронізує дані", bird: "iCloud Drive синхронізує файли", fileproviderd: "iCloud Drive / Dropbox: стежить за файлами",
  photolibraryd: "Фото: обробляє медіатеку (після імпорту чи синхронізації з iCloud), затихне сам",
  managedcorespotlightd: "Spotlight індексує дані програм (пошта, нотатки)", corespotlightd: "Spotlight індексує дані програм",
  ecosystemd: "звʼязок з iPhone і iPad (Handoff, Continuity)", photoanalysisd: "Фото: розпізнає обличчя й предмети", mediaanalysisd: "Фото: аналізує медіатеку", coreaudiod: "звук", bluetoothd: "Bluetooth",
  backupd: "Time Machine робить копію", softwareupdated: "перевіряє оновлення macOS", logd: "системний журнал", distnoted: "сповіщення між програмами",
  cfprefsd: "налаштування програм", launchd: "запускає служби", ControlCenter: "Пункт керування в меню-барі", Spotlight: "пошук Spotlight",
  nsurlsessiond: "фонові завантаження програм", corespeechd: "Siri слухає «Hey Siri»", assistantd: "Siri", sharingd: "AirDrop і Handoff",
  powerd: "живлення й сон", runningboardd: "керує фоновими процесами", symptomsd: "стежить за мережею", locationd: "геолокація",
  CommCenter: "дзвінки й SMS з iPhone", remindd: "Нагадування", calaccessd: "Календар", suggestd: "підказки в пошуку й пошті",
  "com.apple.WebKit.WebContent": "вміст веб-сторінок (Пошта, віджети, превʼю)", SafariLinkExtension: "превʼю посилань у Повідомленнях і Нотатках",
  "com.apple.DriverKit-AppleBCMWLAN": "драйвер Wi‑Fi", lsd: "реєстр програм", opendirectoryd: "облікові записи", tccd: "дозволи програм", secd: "Keychain", sysmond: "моніторинг системи",
};
// Programs with a name that says little: what they are.
// The third field: the app whose icon it borrows.
const NAMES = [[/^herdr-core$/, "Herdr: ядро терміналів", "/Applications/Herdr.app"], [/tailscale/i, "Tailscale (VPN)", "/Applications/Tailscale.app"],
  [/^node$/, "Node.js"], [/^python3?(\.\d+)?$/i, "Python"]];
const nice = (n) => NAMES.find(([re]) => re.test(n))?.[1] ?? n;
const borrowed = (n) => NAMES.find(([re]) => re.test(n))?.[2];
const IDLE_W = 3;
const MODES = { energy: "Енергія", memory: "Пам'ять", cpu: "Процесор" }; // what the Mac takes doing nothing (screen, system): not shared out among processes

// An app's own icon, drawn by macOS into a 64 px PNG once and kept in ~/.config/herdr-app/app-icons
// (Herdr shows images only from its own folder). ~0.2 s of CPU per app, the first time only.
const ICON_JS = `ObjC.import("AppKit");
function run(argv) {
  const img = $.NSWorkspace.sharedWorkspace.iconForFile(argv[0]);
  const rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null, 64, 64, 8, 4, true, false, $.NSDeviceRGBColorSpace, 0, 0);
  $.NSGraphicsContext.saveGraphicsState;
  $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep));
  img.drawInRectFromRectOperationFraction($.NSMakeRect(0, 0, 64, 64), $.NSZeroRect, $.NSCompositingOperationSourceOver, 1);
  $.NSGraphicsContext.restoreGraphicsState;
  return rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $()).writeToFileAtomically(argv[1], true);
}`;
const iconFile = (app) => `app-icons/${app.replace(/[^\p{L}\p{N}._-]/gu, "_")}.png`;
// The .app a process runs from: its path up to the first ".app".
const bundleOf = (comm) => { const i = comm.indexOf(".app/"); return i > 0 ? comm.slice(0, i + 4) : null; };

let KEEP = globalThis.__propellerBatteryKeep ??= []; // survives a reload, so init can cancel the old timers
const every = (cx, ms, fn) => { const h = cx.timer.every(ms, fn); KEEP.push(h); return h; };

export default class Battery extends View {
  init(_props, cx) {
    for (const h of KEEP) { try { h?.cancel?.(); } catch {} }
    KEEP = globalThis.__propellerBatteryKeep = [];
    this.bat = null;
    this.groups = null;
    this.hints = [];
    this.prev = null;     // { at, cpu: Map pid -> cpu seconds }
    this.at = 0;
    this.busy = false;
    this.sure = null;     // hint id waiting for the second click
    this.done = {};       // hint id -> text after its action
    this.names = {};      // simulator UDID -> name
    this.appIcons = {};   // app name -> "app-icons/<name>.png", or false when there's none
    this.open = new Set(); // spaces unfolded to their tabs
    // What the list is sorted by and shows big, as Activity Monitor's tabs (Artem, 10.12); kept.
    try { this.mode = localStorage.getItem("mode") ?? "energy"; } catch { this.mode = "energy"; }
    if (!MODES[this.mode]) this.mode = "energy";
    // Sections folded by hand, kept across restarts; «Система macOS» starts folded.
    try { this.folds = JSON.parse(localStorage.getItem("folds") ?? "{}") ?? {}; } catch { this.folds = {}; }
    if (checking()) return;
    cx.spawn(async () => { const r = await exec("/usr/sbin/sysctl", ["-n", "hw.ncpu"], { timeout: 3000 }).catch(() => null); this.cores = parseInt(r?.stdout ?? "", 10) || null; });
    // The only timer: a look at the layout every 2 s (no process, no file), and a measure when the
    // block has just been opened or 2 minutes went by while it's open.
    every(cx, 2000, (cx) => {
      const vis = shown();
      if (vis && (!this.was || Date.now() - this.at >= POLL)) this.measure(cx);
      this.was = vis;
    });
    if (shown()) { this.was = true; this.measure(cx); }
  }

  measure(cx) {
    if (this.busy) return;
    this.busy = true;
    this.at = Date.now();
    cx.spawn(async (cx) => {
      try {
        let ps = await processes();
        this.psMs = processes.ms;
        // The first look has nothing to compare with: a second one 4 s later.
        if (!this.prev || Date.now() - this.prev.at > 3 * POLL) {
          this.prev = { at: Date.now(), cpu: new Map([...ps].map(([p, x]) => [p, x.cpu])) };
          await cx.sleep(4000);
          ps = await processes();
          this.psMs = processes.ms;
        }
        const t0 = Date.now();
        const was = this.bat?.ext;
        this.bat = await battery();
        // The charger just went in or out: the numbers settle within seconds, so look again in 15 s.
        if (was !== undefined && was !== this.bat?.ext) this.at = Date.now() - POLL + 15000;
        this.mem = await memory();
        await this.group(ps);
        this.cost = Date.now() - t0 + this.psMs;
        // Icons after the numbers are on screen, never holding them up.
        if (this.iconsTodo?.length) cx.spawn(async (cx) => { await this.fetchIcons(this.iconsTodo); cx.notify(); });
        this.prev = { at: Date.now(), cpu: new Map([...ps].map(([p, x]) => [p, x.cpu])) };
      } catch (e) { console.log("battery:", e?.message ?? e); }
      this.busy = false;
      cx.notify();
    });
  }

  async group(ps) {
    const dt = Math.max(1, (Date.now() - this.prev.at) / 1000);
    // Share of one core over the interval; a process born since then: all its CPU time.
    const load = (x) => { const was = this.prev.cpu.get(x.pid); return Math.max(0, (was == null ? x.cpu : x.cpu - was) / dt * 100); };

    // Herdr's terminals: shell pid -> {t: address, fg, ms: status time, st: status} (mod propeller).
    const shells = shared("propeller.procs") ?? {};
    const byAddr = new Map(Object.values(shells).map((s) => [s.t, s]));
    const paneOf = new Map(panes().filter((p) => p.terminal).map((p) => [p.terminal, p.tab]));
    const spaceOfTab = new Map(spaces().flatMap((s) => s.tabs.map((t) => [t.id, s])));
    const folders = shared("space-folders")?.[""]?.of ?? {};
    const seen = shared("propeller.seen") ?? {};
    const running = new Set([...ps.values()].map((x) => mainApp(x.comm)).filter(Boolean));

    // Each process to its nearest ancestor that tells what it is: a Herdr terminal, a booted
    // simulator, an Android emulator.
    const memo = new Map();
    const owner = (pid, depth = 0) => {
      if (memo.has(pid)) return memo.get(pid);
      const x = ps.get(pid);
      let o = null;
      if (!x || pid <= 1 || depth > 40) o = null;
      // A terminal's shell is a child of herdr-core. Known to the propeller mod: its address; not yet
      // (right after a start): still a Herdr terminal, so never offered as «без вкладки».
      else if (shells[pid] || /herdr-core$/.test(ps.get(x.ppid)?.comm ?? "")) o = { kind: "term", key: shells[pid]?.t ?? null };
      else if (/launchd_sim$/.test(x.comm)) o = { kind: "sim", key: pid };
      // CoreSimulator's own services (SimMetalHost draws, SimRenderServer…): the simulators' cost too.
      else if (/\/CoreSimulator\.framework\/|\/Sim[A-Z]\w+$/.test(x.comm)) o = { kind: "simsvc", key: 0 };
      else if (/qemu-system/.test(x.comm)) o = { kind: "android", key: pid };
      else o = owner(x.ppid, depth + 1);
      memo.set(pid, o);
      return o;
    };

    const groups = new Map();
    const add = (key, base, x) => {
      const g = groups.get(key) ?? { key, cpu: 0, rss: 0, n: 0, ...base };
      g.cpu += load(x); g.rss += x.rss; g.n += 1;
      groups.set(key, g);
      return g;
    };
    const lonely = [];
    for (const x of ps.values()) {
      if (x.pid <= 1) continue;
      const o = owner(x.pid);
      const name = x.comm.split("/").pop();
      if (o?.kind === "term") {
        const tabId = o.key && paneOf.get(o.key), space = tabId && spaceOfTab.get(tabId);
        const g = space ? add(`space:${space.id}`, { kind: "space", space, title: space.name, sessions: new Set(), idle: new Set(), tabs: new Map(),
            asleep: !space.machine && folders[space.id] === SLEEP_FOLDER }, x)
          : add(o.key ? "bg" : "unknown", { kind: "space", title: o.key ? "Фонові термінали Herdr" : "Вкладки Herdr (ще розпізнаю)", sessions: new Set(), idle: new Set(), tabs: new Map() }, x);
        // Per tab too: which one of the space eats most.
        if (space) {
          const tab = space.tabs.find((c) => c.id === tabId);
          const tg = g.tabs.get(tabId) ?? { id: tabId, name: tab?.name ?? "вкладка", cpu: 0, rss: 0, claude: false, st: byAddr.get(o.key)?.st ?? null };
          tg.cpu += load(x); tg.rss += x.rss;
          if (name === "claude") tg.claude = true;
          g.tabs.set(tabId, tg);
        }
        if (name === "claude" && !o.key) g.sessions.add(x.pid);
        else if (name === "claude") {
          g.sessions.add(o.key);
          const sh = byAddr.get(o.key);
          if (sh && sh.st !== "working" && sh.st !== "blocked" && Date.now() - (sh.ms ?? 0) > HOUR * 1000) g.idle.add(o.key);
        }
      } else if (o?.kind === "simsvc") add("simsvc", { kind: "sim", title: "Служби симуляторів", svc: true }, x);
      else if (o?.kind === "sim") add(`sim:${o.key}`, { kind: "sim", root: ps.get(o.key) }, x);
      else if (o?.kind === "android") add(`android:${o.key}`, { kind: "android", root: ps.get(o.key) }, x);
      else if (name === "claude" || ps.get(x.ppid)?.comm.split("/").pop() === "claude") {
        // A Claude (or its MCP helper) outside every Herdr tab: `claude -p` from a script, or one whose tab is gone.
        const g = add("lonely", { kind: "lonely", title: "Claude без вкладки" }, x);
        if (name === "claude") lonely.push({ ...x, load: load(x) });
        g.claudes = lonely.length;
      } else {
        const app = appOf(x.comm), sys = isSystem(x.comm);
        if (app && running.has(app) && !sys)
          add(`app:${app}`, { kind: BROWSERS[app] ? "browser" : "app", title: app, tip: BROWSERS[app], app, bundle: mainApp(x.comm) === app ? bundleOf(x.comm) : undefined }, x);
        else if (!app && !sys)
          add(`app:${name}`, { kind: "app", title: nice(name), ...(borrowed(name) ? { app: nice(name), bundle: borrowed(name) } : {}) }, x); // a program outside any .app: node, python, a CLI
        else if (app && !sys)
          // An app's helper while the app itself is closed: a background service of it.
          add(`bgapp:${app}`, { kind: "system", title: `${app} (фон)`, about: `фонова служба; сама програма ${app} закрита`, app, bundle: bundleOf(x.comm) }, x);
        else {
          const key = app && !SYS[name] ? app : name;
          add(`sys:${key}`, { kind: "system", title: key, about: SYS[key] ?? SYS[name] ?? (/Safari/.test(x.comm) ? "служба Safari, працює й при закритому Safari" : "служба macOS") }, x);
        }
      }
    }
    for (const x of ps.values()) { const a = mainApp(x.comm); const g = a && groups.get(`app:${a}`); if (g && !g.bundle) g.bundle = bundleOf(x.comm); }
    // The list's own apps first, background services after.
    this.iconsTodo = [...groups.values()].filter((g) => g.app && g.bundle && !(g.app in this.appIcons))
      .sort((a, b) => (a.kind === "system") - (b.kind === "system") || b.cpu - a.cpu);
    // When each open app started: Safari opening by itself shows here with its time (Artem, 10.12).
    for (const x of ps.values()) { const a = mainApp(x.comm); const g = a && groups.get(`app:${a}`); if (g && x.age && !(g.age > x.age)) g.age = x.age; }

    // Simulators: their device's name (device.plist, once per device) and whether Simulator.app is open.
    for (const g of groups.values()) {
      if (g.kind === "sim" && !g.svc) {
        const udid = await this.udid(g.root.pid);
        g.udid = udid;
        g.title = (udid && await this.simName(udid)) ?? "Симулятор iOS";
        g.up = g.root.age;
        g.headless = !running.has("Simulator");
      } else if (g.kind === "android") {
        const r = await exec("/bin/ps", ["-o", "args=", "-p", String(g.root.pid)], { timeout: 4000 }).catch(() => null);
        const args = r?.stdout ?? "";
        g.title = args.match(/-avd\s+(\S+)/)?.[1]?.replaceAll("_", " ") ?? "Емулятор Android";
        g.up = g.root.age;
        g.headless = /-no-window/.test(args);
      }
    }

    const list = [...groups.values()];
    const byCpu = (a, b) => b.cpu - a.cpu;
    const claude = list.filter((g) => g.kind === "space" && g.sessions?.size).sort(byCpu);
    const sims = list.filter((g) => g.kind === "sim" || g.kind === "android").sort(byCpu);
    const browser = list.filter((g) => g.kind === "browser").sort(byCpu);
    const apps = list.filter((g) => (g.kind === "app" || (g.kind === "space" && !g.sessions?.size)) && g.title !== "Simulator").sort(byCpu);
    const system = list.filter((g) => g.kind === "system").sort(byCpu);
    const lone = list.find((g) => g.kind === "lonely");
    this.total = list.reduce((a, g) => a + g.cpu, 0);
    this.groups = { claude, sims, browser, apps, system, lone };

    // What can go, never a session you're in now: not the space on screen, nothing working or
    // waiting on you, nothing touched in the last hour. A space you put in «Сплять» yourself is
    // fair game at once: its Claudes outliving the sleep is the bug (10.12: «Etsy нобів»).
    const busy = (s) => s.active || s.status === "working" || s.status === "blocked";
    const hints = [];
    for (const g of sims) if (g.headless && g.up > HOUR)
      hints.push({ id: `sim:${g.udid ?? g.root.pid}`, text: `${g.title}: увімкнений ${ago(g.up)}, вікна немає`, act: "Вимкнути", run: () => this.stopSim(g) });
    for (const g of claude) {
      const s = g.space;
      if (!s || busy(s)) continue;
      if (g.asleep)
        hints.push({ id: `asleep:${s.id}`, text: `«${s.name}» спить, а ${g.sessions.size === 1 ? "його Claude живий" : `Claude живі: ${g.sessions.size}`}`, act: "Закрити", run: () => this.doze(s) });
      else if (g.idle.size === g.sessions.size && Date.now() - (seen[s.id] ?? 0) > DAY * 1000)
        hints.push({ id: `idle:${s.id}`, text: `«${s.name}»: ${g.sessions.size} Claude без дій понад добу`, act: "Приспати", run: () => this.doze(s) });
    }
    const stale = lonely.filter((x) => x.age > DAY && x.load < 1);
    if (stale.length)
      hints.push({ id: "lonely", text: `Claude без вкладки, без дій понад добу: ${stale.length} (${GB(stale.reduce((a, x) => a + x.rss, 0))})`, act: "Завершити", run: () => this.kill(stale.map((x) => x.pid)) });
    this.hints = hints;
  }

  // Icons for apps not seen before: a file already made, else drawn now (at most 12 at a time, in the background).
  async fetchIcons(list) {
    let made = 0;
    for (const g of list) {
      if (g.app in this.appIcons) continue;
      const rel = iconFile(g.app), path = `${home()}/.config/herdr-app/${rel}`;
      if (await fs.exists(path).catch(() => false)) { this.appIcons[g.app] = rel; continue; }
      if (made >= 12) continue;
      made += 1;
      await fs.mkdir(`${home()}/.config/herdr-app/app-icons`, { recursive: true }).catch(() => null);
      this.appIcons[g.app] = false; // asked once per run, even if it fails
      // macOS draws any app's icon (Assets.car too); stdin closed, as Herdr's exec leaves it open.
      await exec("/bin/sh", ["-c", 'exec /usr/bin/osascript -l JavaScript -e "$1" "$2" "$3" </dev/null', "sh", ICON_JS, g.bundle, path], { timeout: 8000 }).catch(() => null);
      // Else the bundle's own .icns.
      if (!(await fs.exists(path).catch(() => false)))
        await exec("/bin/sh", ["-c", 'f=$(/usr/bin/plutil -extract CFBundleIconFile raw "$1/Contents/Info.plist" 2>/dev/null) && f="$1/Contents/Resources/${f%.icns}.icns" && [ -f "$f" ] && /usr/bin/sips -s format png -Z 64 "$f" --out "$2" >/dev/null </dev/null', "sh", g.bundle, path], { timeout: 8000 }).catch(() => null);
      if (await fs.exists(path).catch(() => false)) this.appIcons[g.app] = rel;
    }
  }

  // launchd_sim runs from .../CoreSimulator/Devices/<UDID>/...: its path is in the full command line.
  async udid(pid) {
    const r = await exec("/bin/ps", ["-o", "args=", "-p", String(pid)], { timeout: 4000 }).catch(() => null);
    return r?.stdout.match(/Devices\/([0-9A-F-]{36})\//i)?.[1] ?? null;
  }

  async simName(udid) {
    if (!(udid in this.names)) {
      const r = await exec("/usr/bin/plutil", ["-extract", "name", "raw", `${home()}/Library/Developer/CoreSimulator/Devices/${udid}/device.plist`], { timeout: 4000 }).catch(() => null);
      this.names[udid] = r?.code === 0 ? r.stdout.trim() : null;
    }
    return this.names[udid];
  }

  async stopSim(g) {
    if (g.kind === "sim" && g.udid) {
      const r = await exec("/usr/bin/xcrun", ["simctl", "shutdown", g.udid], { timeout: 60000 }).catch((e) => ({ code: 1, stderr: String(e) }));
      return r.code === 0 ? "вимкнено" : `не вимкнувся: ${(r.stderr ?? "").trim().split("\n").pop()}`;
    }
    const r = await exec("/bin/kill", [String(g.root.pid)], { timeout: 5000 }).catch(() => null);
    return r?.code === 0 ? "вимкнено" : "не вимкнувся";
  }

  // The propeller mod puts the space to sleep as if dragged into «Сплять» (its Claudes quit and come
  // back with --resume when it's opened); for one already there, it closes the Claudes still alive.
  doze(s) {
    setShared("propeller.doze", { id: s.id, at: Date.now() });
    return "готово; з ненадісланим текстом у полі Claude лишиться";
  }

  async kill(pids) {
    const r = await exec("/bin/kill", pids.map(String), { timeout: 5000 }).catch(() => null);
    return r?.code === 0 ? `завершено: ${pids.length}` : "не всі завершились";
  }

  act(h, cx) {
    if (this.sure !== h.id) { this.sure = h.id; cx.notify(); return; }
    this.sure = null;
    this.done[h.id] = "…";
    cx.notify();
    cx.spawn(async (cx) => {
      this.done[h.id] = await h.run();
      cx.notify();
      await cx.sleep(5000);
      this.at = 0; // a fresh measure, so the list shows what's left
      cx.notify();
    });
  }

  // --- the view ------------------------------------------------------------------------
  // What the Mac draws now, and the part of it above idle that a group's CPU share stands for.
  // Right after the charger is pulled the battery reports no current for a moment: the card showed
  // "0,0 Вт" (10.12). Then the system's own load, which on battery is the same number.
  draw() {
    const b = this.bat;
    if (!b) return null;
    const w = !b.ext ? -(b.watts ?? 0) : b.system;
    return !b.ext && !(w > 0.5) ? b.system : w;
  }
  watts(cpu) { const d = this.draw(); return d == null || !this.total ? 0 : Math.max(0, d - IDLE_W) * cpu / this.total; }
  wText(cpu) { const w = this.watts(cpu); return w < 0.1 ? "<0,1 Вт" : `≈ ${w.toFixed(1).replace(".", ",")} Вт`; }

  // The measure of the chosen mode: ≈ W, memory (kB) or % of a core; its text; the other one, small;
  // and how hot it is (0 calm, 1 notable, 2 a lot).
  val(g) { return this.mode === "memory" ? g.rss : this.mode === "cpu" ? g.cpu : this.watts(g.cpu); }
  // Of the whole processor, not of one core as ps and Activity Monitor count: Dia's "65%" read as
  // two thirds of the CPU, while it was 6.5% of this Mac's 10 cores (Artem, 10.12).
  pct(g) { const p = g.cpu / (this.cores || 1); return `${p < 10 && p >= 0.05 ? p.toFixed(1).replace(".", ",") : Math.round(p)}%`; }
  big(g) { return this.mode === "memory" ? GB(g.rss) : this.mode === "cpu" ? this.pct(g) : this.wText(g.cpu); }
  small(g) { return this.mode === "cpu" ? this.wText(g.cpu) : this.pct(g); }
  heat(g, many = 1) {
    const v = this.val(g), k = many > 1 ? 2 : 1;
    const [a, b] = (this.mode === "memory" ? [512 * 1024, 2 * 1048576] : this.mode === "cpu" ? [15, 50] : [1, 3]).map((x) => x * k);
    return v >= b ? 2 : v >= a ? 1 : 0;
  }
  sorted(list) { return [...list].sort((a, b) => this.val(b) - this.val(a)); }

  // A space's own icon from the sidebar (shared "space.icons": an image or a tinted glyph), else ours.
  icon(t, name, space, app) {
    if (app && this.appIcons[app]) return image(this.appIcons[app]).size(16).flex_none();
    const ic = space && (shared("space.icons") ?? {})[space.id];
    if (ic?.image) return image(ic.image).size(16).flex_none().rounded(4);
    if (ic?.glyph) return svg(ic.glyph).size(15).flex_none().text_color(ic.color ?? t.muted);
    return svg(`${ART}/${name}.svg`).size(14).flex_none().text_color(t.muted);
  }

  row(t, id, icon, title, sub, g, max, opts = {}) {
    const share = max > 0 ? Math.min(1, this.val(g) / max) : 0, heat = this.heat(g);
    const hot = heat === 2 ? t.blocked : heat === 1 ? t.working : t.accent;
    return h_flex().id(id).gap(9).pl(opts.indent ? 30 : 8).pr(8).py(5).rounded(7).items_center().hover((x) => x.bg(t.raised))
      .when(opts.chevron != null, (el) => el.child(svg(`${ART}/chevron-${opts.chevron ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim)))
      .child(this.icon(t, icon, opts.space, g.app))
      .child(v_flex().min_w(0).flex_1().gap(1)
        .child(div().truncate().text_size(opts.indent ? 12 : 12.5).text_color(t.foreground).child(title))
        .when(Boolean(sub), (el) => el.child(div().when(!opts.wrap, (d) => d.truncate()).text_size(11).text_color(opts.warn ? t.working : t.dim).child(sub))))
      .child(v_flex().w(104).flex_none().items_end().gap(3)
        .child(div().text_size(12).font_semibold().text_color(heat ? hot : t.muted).child(this.big(g)))
        .child(div().text_size(10.5).text_color(t.dim).child(this.small(g)))
        .child(div().w(64).h(3).rounded(2).bg(t.border)
          .child(div().h_full().rounded(2).bg(hot).w(Math.max(2, Math.round(64 * share))))));
  }

  // A section that folds: its name, and what it all takes, big enough to compare at a glance.
  fold(t, key, title, list, rows, shut = false) {
    const icon = { claude: "icons/claude.svg", sims: `${ART}/smartphone.svg`, browser: `${ART}/globe.svg`, apps: `${ART}/app-window.svg`, system: `${ART}/cpu.svg` }[key];
    if (!list.length) return [];
    const cpu = list.reduce((a, x) => a + x.cpu, 0), sum = { cpu, rss: list.reduce((a, x) => a + x.rss, 0) };
    const folded = this.folds[key] ?? (typeof shut === "function" ? shut(cpu) : shut);
    // The group's total is the biggest figure in it (Artem, 10.12: a row's amber number outshouted its
    // group's grey one): larger, bold, in the group's own heat, on a tinted band.
    const heat = this.heat(sum, list.length), hot = heat === 2 ? t.blocked : heat === 1 ? t.working : t.foreground;
    const headRow = h_flex().id(`sec-${key}`).mt(12).mb(4).px(8).py(6).gap(6).rounded(8).items_center().cursor_pointer()
      .bg(t.hover).hover((x) => x.opacity(0.85))
      .on_click((_e, cx) => {
        this.folds = { ...this.folds, [key]: !folded };
        try { localStorage.setItem("folds", JSON.stringify(this.folds)); } catch {}
        cx.notify();
      })
      .child(svg(`${ART}/chevron-${folded ? "right" : "down"}.svg`).size(12).text_color(t.muted))
      .when(Boolean(icon), (el) => el.child(svg(icon).size(15).flex_none().text_color(key === "claude" ? "#D97757" : t.foreground)))
      .child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().text_color(t.foreground).child(title))
      .child(v_flex().flex_none().items_end()
        .child(div().text_size(15).font_bold().text_color(hot).child(this.big(sum)))
        .child(div().text_size(10.5).text_color(t.dim).child(this.small(sum))));
    return [headRow, ...(folded ? [] : rows())];
  }

  head(t) {
    const b = this.bat;
    if (!b) return div().px(4).text_size(12.5).text_color(t.dim).child(this.busy ? "Міряю…" : "Батареї не видно.");
    const onBattery = !b.ext;
    const w = this.draw();
    const batLine = onBattery
      ? `з батареї · ${b.pct}%${b.minutes ? ` · до нуля ${hm(b.minutes)}` : ""}`
      : `на зарядці · ${b.pct}%${b.full ? " · повна" : b.charging && b.minutes ? ` · до повної ${hm(b.minutes)}` : b.charging ? "" : " · тримає заряд"}`;
    const top = (big, color, label, sub, note) => v_flex().px(4).gap(2)
      .child(h_flex().items_end().gap(8)
        .child(div().text_size(26).font_semibold().text_color(color).child(big))
        .child(div().pb(5).text_size(11.5).text_color(t.muted).child(label)))
      .child(div().text_size(11.5).text_color(t.dim).child(sub))
      .when(Boolean(note), (el) => el.child(div().pt(2).text_size(11.5).text_color(t.muted).child(note)));
    if (this.mode === "cpu" && this.groups) {
      const p = this.total / (this.cores || 1);
      return top(`${p < 10 ? p.toFixed(1).replace(".", ",") : Math.round(p)}%`, p >= 50 ? t.blocked : p >= 20 ? t.working : t.foreground,
        "процесора зайнято", `${this.cores ?? "?"} ядер · ${W(w ?? 0)} · ${batLine}`);
    }
    if (this.mode === "memory" && this.mem) {
      const m = this.mem, gb = (x) => (x / 1073741824).toFixed(1).replace(".", ","), part = m.used / m.total;
      return top(`${gb(m.used)} ГБ`, part >= 0.9 || m.swap > 2147483648 ? t.blocked : part >= 0.75 ? t.working : t.foreground,
        `зайнято з ${Math.round(m.total / 1073741824)} ГБ`, `${m.swap >= 104857600 ? `у свопі ${gb(m.swap)} ГБ · ` : ""}${W(w ?? 0)} · ${batLine}`,
        m.swap > 2147483648 ? "Памʼяті бракує: Mac пише її на диск, і це гріє й садить батарею. Найбільші — у списку нижче." : null);
    }
    const color = !onBattery ? t.foreground : w >= 15 ? t.blocked : w >= 9 ? t.working : t.done;
    const sub = onBattery
      ? `з батареї · ${b.pct}%${b.minutes ? ` · до нуля ${hm(b.minutes)}` : ""}`
      : `на зарядці · ${b.pct}%${b.full ? " · повна" : b.charging && b.minutes ? ` · до повної ${hm(b.minutes)}` : b.charging ? "" : " · тримає заряд"}`;
    return v_flex().px(4).gap(2)
      .child(h_flex().items_end().gap(8)
        .child(div().text_size(26).font_semibold().text_color(color).child(w != null ? W(w) : "—"))
        .child(div().pb(5).text_size(11.5).text_color(t.muted).child(onBattery ? "бере ноут зараз" : "бере ноут зараз (з зарядки)")))
      .child(div().text_size(11.5).text_color(t.dim).child(sub))
      .when(onBattery && w >= 9, (el) => el.child(div().pt(2).text_size(11.5).text_color(t.muted).child("Норма для цього ноута: 5–8 Вт.")));
  }

  render() {
    const t = theme();
    const box = v_flex().id("propeller-battery").size_full().bg(t.chrome).rounded(13).overflow_hidden();
    const header = h_flex().h(36).px(12).flex_none().items_center().justify_between().border_b(1).border_color(t.border)
      .child(h_flex().gap(7).items_center()
        .child(svg(`${ART}/activity.svg`).size(14).text_color(t.muted))
        .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child("Навантаження")))
      .child(div().text_size(10.5).text_color(t.dim).child(this.busy ? "міряю…" : this.at ? `о ${new Date(this.at).toTimeString().slice(0, 5)} · раз на 2 хв` : ""));
    const pill = (id) => div().id(`mode-${id}`).flex_1().h(26).flex().items_center().justify_center().rounded(7).text_size(12)
      .bg(this.mode === id ? t.background : "#00000000").text_color(this.mode === id ? t.foreground : t.muted)
      .when(this.mode === id, (el) => el.font_medium().border(1).border_color(t.border))
      .when(this.mode !== id, (el) => el.hover((x) => x.text_color(t.foreground)).cursor_pointer())
      .on_click((_e, cx) => { this.mode = id; try { localStorage.setItem("mode", id); } catch {} cx.notify(); })
      .child(MODES[id]);
    const modes = h_flex().mt(10).mx(4).p(2).gap(2).rounded(9).bg(t.hover).children(Object.keys(MODES).map(pill));
    const body = v_flex().id("battery-body").flex_1().min_h(0).overflow_y_scrollbar().px(8).py(10).gap(1).child(this.head(t)).child(modes);
    const g = this.groups;
    if (!g) return box.child(header).child(body);

    const max = Math.max(this.mode === "memory" ? 102400 : this.mode === "cpu" ? 5 : 0.5,
      ...[...g.claude, ...g.sims, ...g.browser, ...g.apps, ...g.system, g.lone].filter(Boolean).map((x) => this.val(x)));
    const claude = this.sorted(g.claude), sims = this.sorted(g.sims), browser = this.sorted(g.browser), apps = this.sorted(g.apps), system = this.sorted(g.system);
    const n = g.claude.reduce((a, x) => a + x.sessions.size, 0);
    const spaceRows = () => {
      const out = [];
      for (const x of claude) {
        const tabs = this.sorted([...(x.tabs?.values() ?? [])]);
        const open = this.open.has(x.key);
        const top = tabs.length > 1 && this.val(tabs[0]) > 0 ? ` · найбільше «${tabs[0].name}»` : "";
        const sub = x.asleep ? `спить, а ${x.sessions.size === 1 ? "Claude живий" : `${x.sessions.size} Claude живі`}`
          : `${x.sessions.size} ${x.sessions.size === 1 ? "сесія" : "сесій"}${x.idle.size ? ` · без дій ${x.idle.size}` : ""}${top}`;
        out.push(this.row(t, `c-${x.key}`, "bot", x.title, sub, x, max, { chevron: tabs.length ? open : null, warn: x.asleep, space: x.space })
          .cursor_pointer().on_click((_e, cx) => { open ? this.open.delete(x.key) : this.open.add(x.key); cx.notify(); }));
        if (open) {
          for (const tb of tabs) out.push(this.row(t, `tab-${tb.id}`, "dot", tb.name,
            [tb.claude ? "Claude" : "термінал", tb.st === "working" ? "працює" : tb.st === "blocked" ? "чекає на тебе" : null, GB(tb.rss)].filter(Boolean).join(" · "),
            tb, max, { indent: true }).cursor_pointer().on_click(() => { if (x.space) run("space.select", { id: x.space.id }); run("tab.select", { id: tb.id }); }));
        }
      }
      if (g.lone) out.push(this.row(t, "lonely", "bot", "Claude без вкладки", `${g.lone.claudes ?? 0} процесів · ${GB(g.lone.rss)}`, g.lone, max));
      return out;
    };
    const clock = (age) => new Date(Date.now() - age * 1000).toTimeString().slice(0, 5);
    // Groups too, not only the rows in them, go by the chosen tab's measure, biggest first (Artem, 10.12).
    const total = (list) => this.val({ cpu: list.reduce((a, x) => a + x.cpu, 0), rss: list.reduce((a, x) => a + x.rss, 0) });
    const rows = [
      { list: [...g.claude, ...(g.lone ? [g.lone] : [])], make: () => this.fold(t, "claude", `Claude у Herdr · ${n} ${n === 1 ? "сесія" : "сесій"}`, [...g.claude, ...(g.lone ? [g.lone] : [])], spaceRows) },
      { list: sims, make: () => this.fold(t, "sims", "Симулятори", sims, () => sims.map((x) => this.row(t, `s-${x.key}`, "smartphone", x.title,
        x.svc ? "малюють екрани й звук симуляторів; затихнуть, коли їх вимкнути" : `увімкнений ${ago(x.up)}${x.headless ? " · без вікна" : ""}`, x, max))) },
      { list: browser, make: () => this.fold(t, "browser", "Браузер", browser, () => browser.map((x) => this.row(t, `b-${x.key}`, "globe", x.title,
        `${x.tip}${x.age ? ` · відкритий з ${clock(x.age)}` : ""}`, x, max))) },
      { list: apps, make: () => this.fold(t, "apps", "Програми", apps, () => apps.slice(0, 8).map((x) => this.row(t, `a-${x.key}`, "app-window", x.title,
        [x.age ? (x.age > DAY ? `відкрита ${ago(x.age)} тому` : `відкрита з ${clock(x.age)}`) : null, x.n > 1 ? `${x.n} процесів` : null, GB(x.rss)].filter(Boolean).join(" · "), x, max))) },
      { list: system, make: () => this.fold(t, "system", "Система macOS", system, () => [
        div().px(8).pb(2).text_size(11).text_color(t.dim).child("Служби самої macOS. Закривати не треба: вони затихають самі, коли доробили (індекс, синхронізація)."),
        ...system.slice(0, 8).map((x) => this.row(t, `y-${x.key}`, "cpu", x.title, x.about, x, max, { wrap: true }))], (cpu) => this.watts(cpu) < 1) },
    ].filter((x) => x.list.length).sort((a, b) => total(b.list) - total(a.list)).flatMap((x) => x.make());

    const hints = this.hints.map((h) => {
      const sure = this.sure === h.id, done = this.done[h.id];
      return h_flex().id(`h-${h.id}`).gap(8).px(8).py(6).rounded(7).items_center().bg(t.raised)
        .child(div().flex_1().min_w(0).text_size(12).text_color(t.foreground).child(h.text))
        .child(done ? div().flex_none().text_size(11.5).text_color(t.done).child(done)
          : div().id(`do-${h.id}`).flex_none().px(10).h(24).flex().items_center().rounded(6).text_size(12)
            .bg(sure ? t.solid : t.hover).text_color(sure ? t.solid_foreground : t.foreground)
            .hover((s) => s.opacity(0.85)).cursor_pointer()
            .on_click((_e, cx) => this.act(h, cx))
            .child(sure ? "Точно?" : h.act));
    });

    return box.child(header).child(body
      .when(hints.length > 0, (el) => el.child(div().pt(10).pb(2).px(6).text_size(12.5).font_semibold().text_color(t.foreground).child("Можна закрити"))
        .child(v_flex().gap(4).children(hints)))
      .children(rows)
      .child(div().pt(10).px(4).text_size(10.5).text_color(t.dim)
        .child(`${{
          energy: `≈ Вт — скільки з того, що ноут бере понад ~${IDLE_W} Вт простою (екран, система), припадає на рядок за його часткою процесора за останні 2 хв; екран і відеокарту окремо не видно. % — частка всього процесора (${this.cores || "?"} ядер).`,
          memory: `Пам'ять — скільки оперативки тримають процеси рядка зараз (RSS). Спільну памʼять кількох процесів може бути пораховано двічі, тож суми трохи завищені. Батарею памʼять майже не садить, а от коли її бракує, Mac пише на диск і гріється. % — частка всього процесора (${this.cores || "?"} ядер).`,
          cpu: `% — частка всього процесора (${this.cores || "?"} ядер) за останні 2 хв: 100% = усі ядра зайняті повністю. Монітор активності рахує інакше, від одного ядра, тож там ті самі цифри в ${this.cores || "N"} разів більші.`,
        }[this.mode]} Сесії, з якими ти зараз працюєш, не пропоную.${this.cost ? ` Сам замір: ${this.cost} мс раз на 2 хв, лише поки картка відкрита.` : ""}`)));
  }
}
