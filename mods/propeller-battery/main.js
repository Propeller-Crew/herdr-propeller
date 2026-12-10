// «Батарея»: що садить батарею, у правій панелі поруч із «Планом» (кожен блок відкривається окремо,
// можна обидва). Зверху: скільки ноут бере зараз (ioreg AppleSmartBattery), % і час до нуля. Далі —
// хто їсть, людською мовою: Claude за просторами Herdr, симулятори, браузер одним рядком, решта
// програм. Унизу: що можна закрити, з дією одним кліком після підтвердження.
//
// Дешево, бо картка, що міряє батарею, не має її садити (10.12: ноут брав 18 Вт замість 5–8):
// - рахує лише поки блок видно, раз на 2 хв (і одразу, коли його відкрили);
// - за раз: один `ps` і один `ioreg`, без sudo і без `top` (той сам рахує секунду);
// - навантаження — дельта CPU-часу кожного процесу між двома замірами, а не миттєвий знімок;
// - pid → термінал Herdr бере з shared("propeller.procs"), який мод propeller і так збирає
//   своїм `hc get` кожні 15 с, тож жодного зайвого виклику hc.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, panes, theme, exec, home, shared, setShared, layout, run, checking } from "herdr";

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

// The app a process belongs to: the outermost "X.app" in its path, else its own name.
const appOf = (comm) => comm.match(/\/([^/]+)\.app\//)?.[1] ?? comm.split("/").pop();
const BROWSERS = { Dia: "Shift+Esc — Task Manager вкладок", "Google Chrome": "Shift+Esc — диспетчер завдань", Arc: "Shift+Esc — Task Manager", Safari: "Window → Activity" };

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
    if (checking()) return;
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
        this.bat = await battery();
        await this.group(ps);
        this.cost = Date.now() - t0 + this.psMs;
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
    const paneOf = new Map(panes().filter((p) => p.terminal).map((p) => [p.terminal, p.tab]));
    const spaceOfTab = new Map(spaces().flatMap((s) => s.tabs.map((t) => [t.id, s])));
    const folders = shared("space-folders")?.[""]?.of ?? {};
    const seen = shared("propeller.seen") ?? {};

    // Each process to its nearest ancestor that tells what it is: a Herdr terminal, a booted
    // simulator, a Claude without a tab, an app.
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
      else if (/qemu-system/.test(x.comm)) o = { kind: "android", key: pid };
      else o = owner(x.ppid, depth + 1);
      memo.set(pid, o);
      return o;
    };

    const groups = new Map();
    const add = (key, base, x) => {
      const g = groups.get(key) ?? { key, cpu: 0, rss: 0, n: 0, pids: [], ...base };
      g.cpu += load(x); g.rss += x.rss; g.n += 1; g.pids.push(x.pid);
      groups.set(key, g);
      return g;
    };
    const lonely = [];
    for (const x of ps.values()) {
      if (x.pid <= 1) continue;
      const o = owner(x.pid);
      const name = x.comm.split("/").pop();
      if (o?.kind === "term") {
        const tab = o.key && paneOf.get(o.key), space = tab && spaceOfTab.get(tab);
        const g = space ? add(`space:${space.id}`, { kind: "space", space, title: space.name, sessions: new Set(), idle: new Set() }, x)
          : add(o.key ? "bg" : "unknown", { kind: "space", title: o.key ? "Фонові термінали Herdr" : "Вкладки Herdr (ще розпізнаю)", sessions: new Set(), idle: new Set() }, x);
        if (name === "claude" && !o.key) g.sessions.add(x.pid);
        else if (name === "claude") {
          g.sessions.add(o.key);
          const sh = Object.values(shells).find((s) => s.t === o.key);
          if (sh && sh.st !== "working" && sh.st !== "blocked" && Date.now() - (sh.ms ?? 0) > HOUR * 1000) g.idle.add(o.key);
        }
      } else if (o?.kind === "sim") add(`sim:${o.key}`, { kind: "sim", root: ps.get(o.key) }, x);
      else if (o?.kind === "android") add(`android:${o.key}`, { kind: "android", root: ps.get(o.key) }, x);
      else if (name === "claude" || ps.get(x.ppid)?.comm.split("/").pop() === "claude") {
        // A Claude (or its MCP helper) outside every Herdr tab: `claude -p` from a script, or one whose tab is gone.
        const g = add("lonely", { kind: "lonely", title: "Claude без вкладки" }, x);
        if (name === "claude") lonely.push({ ...x, load: load(x) });
        g.claudes = lonely.length;
      } else {
        const app = appOf(x.comm);
        add(`app:${app}`, { kind: BROWSERS[app] ? "browser" : "app", title: app, tip: BROWSERS[app] }, x);
      }
    }

    // Simulators: their device's name (device.plist, once per device) and whether Simulator.app is open.
    const simWindow = [...groups.values()].some((g) => g.kind === "app" && g.title === "Simulator");
    for (const g of groups.values()) {
      if (g.kind === "sim") {
        const udid = await this.udid(g.root.pid);
        g.udid = udid;
        g.title = (udid && await this.simName(udid)) ?? "Симулятор iOS";
        g.up = g.root.age;
        g.headless = !simWindow;
      } else if (g.kind === "android") {
        const r = await exec("/bin/ps", ["-o", "args=", "-p", String(g.root.pid)], { timeout: 4000 }).catch(() => null);
        const args = r?.stdout ?? "";
        g.title = args.match(/-avd\s+(\S+)/)?.[1]?.replaceAll("_", " ") ?? "Емулятор Android";
        g.up = g.root.age;
        g.headless = /-no-window/.test(args);
      }
    }

    const list = [...groups.values()];
    const claude = list.filter((g) => g.kind === "space" && g.sessions?.size);
    const sims = list.filter((g) => g.kind === "sim" || g.kind === "android");
    const browser = list.filter((g) => g.kind === "browser").sort((a, b) => b.cpu - a.cpu);
    const apps = list.filter((g) => (g.kind === "app" || (g.kind === "space" && !g.sessions?.size)) && g.title !== "Simulator")
      .sort((a, b) => b.cpu - a.cpu).slice(0, 5);
    const lone = list.find((g) => g.kind === "lonely");
    this.total = list.reduce((a, g) => a + g.cpu, 0);
    this.groups = { claude: claude.sort((a, b) => b.cpu - a.cpu), sims, browser, apps, lone };

    // What can go, never a session you're in now: not the space on screen, nothing working or
    // waiting on you, nothing touched in the last hour.
    const busy = (s) => s.active || s.status === "working" || s.status === "blocked" || Date.now() - (seen[s.id] ?? 0) < HOUR * 1000;
    const hints = [];
    for (const g of sims) if (g.headless && g.up > HOUR)
      hints.push({ id: `sim:${g.udid ?? g.root.pid}`, text: `${g.title}: увімкнений ${ago(g.up)}, вікна немає`, act: "Вимкнути", run: () => this.stopSim(g) });
    for (const g of claude) {
      const s = g.space;
      if (!s || busy(s)) continue;
      const local = s.machine ? null : s.id;
      if (folders[local] === SLEEP_FOLDER)
        hints.push({ id: `asleep:${s.id}`, text: `«${s.name}» у «Сплять», а Claude ще живі: ${g.sessions.size}`, act: "Закрити їх", run: () => this.doze(s) });
      else if (g.idle.size === g.sessions.size && Date.now() - (seen[s.id] ?? 0) > DAY * 1000)
        hints.push({ id: `idle:${s.id}`, text: `«${s.name}»: ${g.sessions.size} Claude без дій понад добу`, act: "Приспати", run: () => this.doze(s) });
    }
    const stale = lonely.filter((x) => x.age > DAY && x.load < 1);
    if (stale.length)
      hints.push({ id: "lonely", text: `Claude без вкладки, без дій понад добу: ${stale.length} (${GB(stale.reduce((a, x) => a + x.rss, 0))})`, act: "Завершити", run: () => this.kill(stale.map((x) => x.pid)) });
    this.hints = hints;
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
    return "приспано";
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
  row(t, id, icon, title, sub, g, max) {
    const share = max > 0 ? Math.min(1, g.cpu / max) : 0;
    const hot = g.cpu >= 50 ? t.blocked : g.cpu >= 15 ? t.working : t.accent;
    return h_flex().id(id).gap(9).px(8).py(5).rounded(7).items_center().hover((x) => x.bg(t.hover))
      .child(svg(`${ART}/${icon}.svg`).size(14).flex_none().text_color(t.muted))
      .child(v_flex().min_w(0).flex_1().gap(1)
        .child(div().truncate().text_size(12.5).text_color(t.foreground).child(title))
        .when(Boolean(sub), (el) => el.child(div().truncate().text_size(11).text_color(t.dim).child(sub))))
      .child(v_flex().w(62).flex_none().items_end().gap(3)
        .child(div().text_size(11.5).font_semibold().text_color(g.cpu >= 15 ? hot : t.muted).child(`${Math.round(g.cpu)}%`))
        .child(div().w(54).h(3).rounded(2).bg(t.border)
          .child(div().h_full().rounded(2).bg(hot).w(Math.max(2, Math.round(54 * share))))));
  }

  section(t, title, extra) {
    return h_flex().pt(10).pb(2).px(4).justify_between().items_center().text_size(11).font_semibold().text_color(t.muted)
      .child(title).child(extra ? div().font_normal().text_color(t.dim).child(extra) : div());
  }

  head(t) {
    const b = this.bat;
    if (!b) return div().px(4).text_size(12.5).text_color(t.dim).child(this.busy ? "Міряю…" : "Батареї не видно.");
    const onBattery = !b.ext;
    const w = onBattery ? -(b.watts ?? 0) : b.system;
    const color = !onBattery ? t.foreground : w >= 15 ? t.blocked : w >= 9 ? t.working : t.done;
    const big = w != null ? W(w) : "—";
    const sub = onBattery
      ? `з батареї · ${b.pct}%${b.minutes ? ` · до нуля ${hm(b.minutes)}` : ""}`
      : `на зарядці · ${b.pct}%${b.full ? " · повна" : b.charging && b.minutes ? ` · до повної ${hm(b.minutes)}` : b.charging ? "" : " · тримає заряд"}`;
    return v_flex().px(4).gap(2)
      .child(h_flex().items_end().gap(8)
        .child(div().text_size(26).font_semibold().text_color(color).child(big))
        .child(div().pb(5).text_size(11.5).text_color(t.muted).child(onBattery ? "бере зараз" : "бере система")))
      .child(div().text_size(11.5).text_color(t.dim).child(sub))
      .when(onBattery && w >= 9, (el) => el.child(div().pt(2).text_size(11.5).text_color(t.muted).child("Норма для цього ноута: 5–8 Вт.")));
  }

  render() {
    const t = theme();
    const box = v_flex().id("propeller-battery").size_full().bg(t.chrome).rounded(13).overflow_hidden();
    const header = h_flex().h(36).px(12).flex_none().items_center().justify_between().border_b(1).border_color(t.border)
      .child(h_flex().gap(7).items_center()
        .child(svg(`${ART}/${this.bat?.ext ? "battery-charging" : "battery-medium"}.svg`).size(14).text_color(t.muted))
        .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child("Що садить батарею")))
      .child(div().text_size(10.5).text_color(t.dim).child(this.busy ? "міряю…" : this.at ? `о ${new Date(this.at).toTimeString().slice(0, 5)} · раз на 2 хв` : ""));
    const body = v_flex().id("battery-body").flex_1().min_h(0).overflow_y_scrollbar().px(8).py(10).gap(1).child(this.head(t));
    const g = this.groups;
    if (!g) return box.child(header).child(body);

    const max = Math.max(1, ...[...g.claude, ...g.sims, ...g.browser, ...g.apps, g.lone].filter(Boolean).map((x) => x.cpu));
    const rows = [];
    const total = (list) => `${Math.round(list.reduce((a, x) => a + x.cpu, 0))}% CPU`;
    if (g.claude.length) {
      const n = g.claude.reduce((a, x) => a + x.sessions.size, 0);
      rows.push(this.section(t, `Claude · ${n} сесій`, `${total(g.claude)} · ${GB(g.claude.reduce((a, x) => a + x.rss, 0))}`));
      for (const x of g.claude.slice(0, 8)) {
        const idle = x.idle.size ? ` · без дій ${x.idle.size}` : "";
        rows.push(this.row(t, `c-${x.key}`, "bot", x.title, `${x.sessions.size} ${x.sessions.size === 1 ? "сесія" : "сесій"}${idle} · ${GB(x.rss)}`, x, max)
          .cursor_pointer().on_click(() => { if (x.space) run("space.select", { id: x.space.id }); }));
      }
      if (g.claude.length > 8) rows.push(div().px(8).text_size(11).text_color(t.dim).child(`і ще ${g.claude.length - 8} просторів`));
    }
    if (g.lone) rows.push(this.row(t, "lonely", "bot", "Claude без вкладки", `${g.lone.claudes ?? 0} процесів · ${GB(g.lone.rss)}`, g.lone, max));
    if (g.sims.length) {
      rows.push(this.section(t, "Симулятори"));
      for (const x of g.sims) rows.push(this.row(t, `s-${x.key}`, "smartphone", x.title,
        `увімкнений ${ago(x.up)}${x.headless ? " · без вікна" : ""}${x.n > 1 ? ` · ${x.n} процесів` : ""}`, x, max));
    }
    if (g.browser.length) {
      rows.push(this.section(t, "Браузер"));
      for (const x of g.browser) rows.push(this.row(t, `b-${x.key}`, "globe", x.title, `${x.tip} · ${GB(x.rss)}`, x, max));
    }
    if (g.apps.length) {
      rows.push(this.section(t, "Решта"));
      for (const x of g.apps) rows.push(this.row(t, `a-${x.key}`, "app-window", x.title, `${x.n > 1 ? `${x.n} процесів · ` : ""}${GB(x.rss)}`, x, max));
    }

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
      .when(hints.length > 0, (el) => el.child(this.section(t, "Можна закрити")).child(v_flex().gap(4).children(hints)))
      .children(rows)
      .child(div().pt(10).px(4).text_size(10.5).text_color(t.dim)
        .child(`% — частка одного ядра за останні 2 хв. Сесії, з якими ти зараз працюєш, не пропоную.${this.cost ? ` Сам замір: ${this.cost} мс раз на 2 хв, лише поки картка відкрита.` : ""}`)));
  }
}
