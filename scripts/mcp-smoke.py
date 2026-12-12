"""Smoke test for `tinynotes mcp` against a throwaway library.

    python3 scripts/mcp-smoke.py target/debug/tinynotes
"""
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

exe = sys.argv[1] if len(sys.argv) > 1 else "target/debug/tinynotes"
lib = Path(tempfile.mkdtemp(prefix="tinynotes-mcp-"))
data = Path(tempfile.mkdtemp(prefix="tinynotes-data-"))
(lib / "Projects").mkdir()
(lib / "Projects" / "Launch day notes.md").write_text("---\nstatus: final\ntopics: [Launches]\n---\nThe [[Redirect map]] is final.\n")
(lib / ".obsidian").mkdir()

env = dict(os.environ, TINYNOTES_LIBRARY=str(lib), TINYNOTES_DATA_DIR=str(data), TINYNOTES_NO_LAUNCH="1")
proc = subprocess.Popen([exe, "mcp"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=env)
n = 0


def rpc(method, params=None):
    global n
    n += 1
    proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": n, "method": method, "params": params or {}}) + "\n")
    proc.stdin.flush()
    return json.loads(proc.stdout.readline())


def tool(name, **args):
    r = rpc("tools/call", {"name": name, "arguments": args})["result"]
    text = r["content"][0]["text"]
    if r["isError"]:
        return ("error", text)
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return text


init = rpc("initialize", {"protocolVersion": "2025-06-18", "clientInfo": {"name": "smoke-agent"}})
assert init["result"]["serverInfo"]["name"] == "tinynotes", init
names = [t["name"] for t in rpc("tools/list")["result"]["tools"]]
assert names == ["list_topics", "list_notes", "search_notes", "read_note", "create_note", "update_note", "star_note"], names

created = tool("create_note", title="Redirect map", body="Old blog paths move under /journal. #launch", topics=["Projects/Website refresh", "Launches"])
path = created["path"]
assert path == "Redirect map.md", created
text = (lib / path).read_text()
assert "topics: [Projects/Website refresh, Launches]" in text and "agent: smoke-agent" in text, text

dup = tool("create_note", title="redirect map")
assert dup[0] == "error" and "already exists" in dup[1], dup

hits = tool("search_notes", query="journal")
assert [h["title"] for h in hits] == ["Redirect map"], hits

topics = {t["name"]: t["count"] for t in tool("list_topics")}
assert topics == {"Launches": 2, "Projects": 1, "Projects/Website refresh": 1}, topics

tool("update_note", path=path, append="- `/features` goes to `/tour`", add_topics=["Ideas"], remove_topics=["launches"])
text = (lib / path).read_text()
assert text.endswith("Old blog paths move under /journal. #launch\n\n- `/features` goes to `/tour`\n"), text
assert "topics: [Projects/Website refresh, Ideas]" in text, text

note = tool("read_note", title="Redirect map")
assert note["backlinks"] == [{"path": "Projects/Launch day notes.md", "title": "Launch day notes"}], note
assert note["properties"]["agent"] == "smoke-agent"

tool("star_note", path="Projects/Launch day notes.md", starred=True)
launch = (lib / "Projects" / "Launch day notes.md").read_text()
# Starring is the agent's change too, so the note shows under From Agents.
assert launch == "---\nstatus: final\ntopics: [Launches]\nstarred: true\nagent: smoke-agent\n---\nThe [[Redirect map]] is final.\n", launch
assert [x["title"] for x in tool("list_notes", starred=True)] == ["Launch day notes"]
assert [x["title"] for x in tool("list_notes", topic="Projects")] == ["Redirect map"]

bad = tool("read_note", path="../etc/passwd.md")
assert bad[0] == "error", bad
both = tool("update_note", path=path, body="x", append="y")
assert both[0] == "error", both
assert (lib / path).read_text() == text

proc.stdin.close()
proc.wait(timeout=5)
print("mcp smoke: ok", lib)
