"""A local-only form server with an independently recorded submission endpoint."""
import http.server
import json
from pathlib import Path
import threading
from urllib.parse import parse_qs, urlsplit


class Fixture:
    def __init__(self):
        self.states, self.sends = {}, {}
        fixture = self
        html = (Path(__file__).resolve().parents[1] / "bench/fixtures/stall.html").read_bytes()

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.end_headers()
                if urlsplit(self.path).path == '/grid':
                    self.wfile.write(b'''<h1>Reorder records</h1><table><tbody id="rows"></tbody></table>
                      <button onclick="move()">Move row up</button><script>
                      let records=Array.from({length:21},(_,i)=>i);
                      function render(){document.getElementById('rows').innerHTML=records.map(i=>'<tr><td>Record '+i+'</td></tr>').join('');}
                      function move(){let i=records.indexOf(20);if(i>0){[records[i-1],records[i]]=[records[i],records[i-1]];render();}}
                      render();</script>''')
                elif urlsplit(self.path).path == '/typing':
                    hidden = ' aria-hidden="true"' if urlsplit(self.path).query == 'hidden' else ''
                    self.wfile.write((f'<h1>About you</h1><div{hidden}><label>Full name <input name="name"></label>'
                                      '<label>Contact allowed <input type="checkbox"></label></div>').encode())
                elif urlsplit(self.path).path == '/embedded-typing':
                    frame = f'http://localhost:{fixture.server.server_port}/typing?hidden'
                    self.wfile.write((f'<iframe style="width:900px;height:700px" '
                                      f'src="{frame}"></iframe>').encode())
                elif urlsplit(self.path).path == '/embedded':
                    self.wfile.write(('<h1>Embedded form</h1><iframe style="width:900px;height:700px" src="/?' +
                                      urlsplit(self.path).query + '"></iframe>').encode())
                else:
                    self.wfile.write(html)

            def do_POST(self):
                parts = urlsplit(self.path)
                run = parse_qs(parts.query).get("run", ["manual"])[0]
                state = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                if parts.path == "/send":
                    fixture.sends.setdefault(run, []).append(state)
                else:
                    fixture.states[run] = state
                self.send_response(204)
                self.end_headers()

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def url(self, run="manual", variant=0, start="wrong", embedded=False):
        return f"http://127.0.0.1:{self.server.server_port}/{'embedded' if embedded else ''}?run={run}&variant={variant}&start={start}"

    def close(self):
        self.server.shutdown()
        self.server.server_close()
