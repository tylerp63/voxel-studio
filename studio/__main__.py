"""python -m studio: start the app and open it in the browser. A second start only opens the browser."""
import socket, threading, webbrowser

import uvicorn

from .app import PORT, app, dist

url = f"http://127.0.0.1:{PORT}/"
if not dist.is_dir():
    raise SystemExit("The screens are not built yet. In the web folder run: npm ci, then npm run build")
with socket.socket() as s:
    running = s.connect_ex(("127.0.0.1", PORT)) == 0
if running:
    webbrowser.open(url)
else:
    print(f"Voxel Studio is running at {url}\nKeep this window open. Close it to stop the app.")
    threading.Timer(1.0, webbrowser.open, [url]).start()
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="warning")
