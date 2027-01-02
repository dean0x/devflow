"""Prints where Python puts its temporary files. Starts an MCP server with the argument `serve`."""
import json
import os
import sys
import tempfile


def measure():
    lines = ["ENV TMPDIR=[%s] TEMP=[%s] MSYSTEM=[%s] cwd=[%s]" % (os.environ.get("TMPDIR", ""), os.environ.get("TEMP"), os.environ.get("MSYSTEM", ""), os.getcwd())]

    def add(name, make):
        try:
            path = make()
            lines.append("ROW | %s | %s | %s | %s | " % (name, tempfile.gettempdir(), "yes" if os.path.exists(path) else "NO", os.path.realpath(path)))
        except OSError as error:
            lines.append("ROW | %s | - | NO | - | %s" % (name, error))

    def named():
        with tempfile.NamedTemporaryFile(delete=False) as handle:
            handle.write(b"x")
            return handle.name

    add("tempfile.NamedTemporaryFile", named)
    add("tempfile.mkdtemp", tempfile.mkdtemp)
    return "\n".join(lines)


def serve(log):
    text = measure()
    with open(log, "w", encoding="utf-8") as handle:
        handle.write(text + "\n")
    for line in sys.stdin:
        message = json.loads(line)
        if "id" not in message:
            continue
        method = message.get("method")
        if method == "initialize":
            result = {"protocolVersion": message["params"]["protocolVersion"], "capabilities": {"tools": {}}, "serverInfo": {"name": "py", "version": "1.0.0"}}
        elif method == "tools/list":
            result = {"tools": [{"name": "probe", "description": "Temporary files", "inputSchema": {"type": "object", "properties": {}}}]}
        elif method == "tools/call":
            result = {"content": [{"type": "text", "text": measure()}]}
        else:
            result = {}
        sys.stdout.write(json.dumps({"jsonrpc": "2.0", "id": message["id"], "result": result}) + "\n")
        sys.stdout.flush()


if len(sys.argv) > 2 and sys.argv[1] == "serve":
    serve(sys.argv[2])
elif len(sys.argv) > 2 and sys.argv[1] == "save":
    with open(sys.argv[2], "a", encoding="utf-8") as out:
        out.write(measure() + "\n")
else:
    print(measure())
