#!/usr/bin/env python3
"""Shared memory of a Herdr space: one file the orchestrator and every worker tab of the space
read on start and add to, so a new session doesn't begin from zero.

  memory.py            path of this space's memory file (made if missing)
  memory.py --show     print it
  memory.py --add "…"  append a line: "- 09.12 …"

It lives on the machine the space runs on: ~/.claude/herdr-memory/<space id>.md.
The space is the one this Claude's terminal belongs to (HC_TERMINAL_ID, else found by process)."""
import datetime, json, os, shutil, subprocess, sys

HC = shutil.which("hc") or os.path.expanduser("~/.local/bin/hc")


def get(addr):
    out = subprocess.run([HC, "get", addr, "--json"], capture_output=True, text=True).stdout
    return json.loads(out or "{}")


def own():
    addr = os.environ.get("HC_TERMINAL_ID")
    if addr:
        return get(addr)
    up, p = set(), os.getpid()
    while p > 1:
        up.add(p)
        out = subprocess.run(["ps", "-o", "ppid=", "-p", str(p)], capture_output=True, text=True).stdout.strip()
        p = int(out) if out.isdigit() else 0
    ls = json.loads(subprocess.run([HC, "ls", "--json"], capture_output=True, text=True).stdout or "{}")
    for t in ls.get("terminals", []):
        if t.get("state") != "live" or "/" in t["address"]:
            continue
        g = get(t["address"])
        if (g.get("foreground") or {}).get("pid") in up or g.get("pid") in up:
            return g
    return {}


lab = own().get("labels") or {}
space = lab.get("herdr.space")
if not space:
    sys.exit("memory.py: не бачу простору Herdr для цієї сесії")
name = (lab.get("where") or "").split(" / ")[0] or space
path = os.path.expanduser(f"~/.claude/herdr-memory/{space}.md")
if not os.path.exists(path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write(f"# Пам'ять простору «{name}»\n\n"
                "Рішення, факти й домовленості, потрібні кожній сесії цього простору. "
                "Один рядок на факт, з датою; застаріле видаляй.\n\n")

args = sys.argv[1:]
if args[:1] == ["--show"]:
    print(open(path).read(), end="")
elif args[:1] == ["--add"] and len(args) > 1:
    line = " ".join(args[1:]).strip().replace("\n", " ")
    with open(path, "a") as f:
        f.write(f"- {datetime.date.today():%d.%m} {line}\n")
    print(path)
else:
    print(path)
