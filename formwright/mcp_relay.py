"""One browser server for a whole run of several model sessions.

The browser server names elements by refs that only mean something to the connection that made them: Playwright
keeps each element's ref on the element itself, with the number its connection gave the element's frame and a count
that starts again with each connection. A server started per session connects to the browser anew, so the refs the
page still carries from the earlier connection point at the wrong frame or at another element. This relay starts the
server once and holds its one connection; each session talks to the relay over HTTP, and every tool call and reply
passes through unchanged. The server's notice that its tool list changed is passed to the session on its next tool
reply, so tools a server adds mid-run (Workday's, once a Workday page is open) reach the model.

`python -m formwright.mcp_relay SPEC READY` — SPEC: a JSON file {command, args, env, cwd, log}; READY: the file the
relay writes its URL to once it serves. `relay(entry, cwd, log)` runs it for the length of a with-block.
"""
import contextlib
import json
import signal
import os
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path


async def _serve(spec, ready):
    import anyio
    import uvicorn
    from mcp import ClientSession, types
    from mcp.client.stdio import StdioServerParameters, stdio_client
    from mcp.server.lowlevel import NotificationOptions, Server

    params = StdioServerParameters(command=spec["command"], args=spec["args"], cwd=spec.get("cwd"),
                                   env={**os.environ, **(spec.get("env") or {})})
    with open(spec["log"], "a", encoding="utf-8") as errlog:
        async with stdio_client(params, errlog=errlog) as (read, write):
            changed = []

            async def on_child(message):
                if isinstance(message, types.ToolListChangedNotification):
                    changed.append(True)

            async with ClientSession(read, write, message_handler=on_child) as child:
                await child.initialize()

                async def list_tools(ctx, params):
                    return await child.list_tools()

                async def call_tool(ctx, params):
                    result = await child.call_tool(params.name, params.arguments)
                    if changed:
                        changed.clear()
                        await ctx.session.send_notification(types.ToolListChangedNotification(),
                                                            related_request_id=ctx.request_id)
                    return result

                lowlevel = Server("pw", on_list_tools=list_tools, on_call_tool=call_tool)
                own = lowlevel.create_initialization_options
                lowlevel.create_initialization_options = lambda *a, **k: own(NotificationOptions(tools_changed=True))
                app = lowlevel.streamable_http_app()
                sock = socket.socket()
                sock.bind(("127.0.0.1", 0))
                server = uvicorn.Server(uvicorn.Config(app, log_level="warning", lifespan="on"))
                async with anyio.create_task_group() as tg:
                    tg.start_soon(server.serve, [sock])
                    while not server.started:
                        await anyio.sleep(0.05)
                    tmp = Path(ready).with_suffix(".tmp")
                    tmp.write_text(f"http://127.0.0.1:{sock.getsockname()[1]}/mcp")
                    tmp.replace(ready)
                    # stopped: leave the with-blocks, which end the server process (it runs in its own group)
                    try:
                        with anyio.open_signal_receiver(signal.SIGTERM, signal.SIGINT) as signals:
                            async for _ in signals:
                                server.should_exit = True
                                break
                    except NotImplementedError:
                        # Windows has no signal receiver; stopping there ends the process from outside
                        await anyio.sleep_forever()


@contextlib.contextmanager
def relay(entry, cwd, log):
    """Start the server described by a stdio MCP config entry {command, args, env} behind the relay; yields the
    config entry sessions use instead ({type: http, url})."""
    d = Path(tempfile.mkdtemp(prefix="fw-relay-"))
    spec, ready = d / "spec.json", d / "url"
    spec.write_text(json.dumps({"command": entry["command"], "args": entry["args"], "env": entry.get("env") or {},
                                "cwd": str(cwd), "log": str(log)}))
    spec.chmod(0o600)                       # the env may name secret files
    p = subprocess.Popen([sys.executable, "-m", "formwright.mcp_relay", str(spec), str(ready)],
                         cwd=str(Path(__file__).resolve().parent.parent), start_new_session=True,
                         stdout=subprocess.DEVNULL, stderr=open(log, "a", encoding="utf-8"))
    try:
        for _ in range(600):
            if ready.exists():
                break
            if p.poll() is not None:
                raise RuntimeError(f"the browser server relay stopped while starting; see {log}")
            time.sleep(0.1)
        else:
            raise RuntimeError(f"the browser server relay did not start in 60 s; see {log}")
        yield {"type": "http", "url": ready.read_text()}
    finally:
        # an already-ended process: ProcessLookupError on POSIX, access denied on Windows
        if p.poll() is None:
            with contextlib.suppress(OSError):
                os.kill(p.pid, signal.SIGTERM)
        try:
            p.wait(10)
        except subprocess.TimeoutExpired:
            with contextlib.suppress(OSError):
                os.killpg(p.pid, signal.SIGKILL) if hasattr(os, "killpg") else p.kill()
            p.wait()
        spec.unlink(missing_ok=True)


if __name__ == "__main__":
    import anyio
    anyio.run(_serve, json.loads(Path(sys.argv[1]).read_text()), sys.argv[2])
