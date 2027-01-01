"""Run from source or the portable executable. All state lives outside the install folder."""

import sys


def main():
    if sys.argv[1:] == ["--marcus-pdf-worker"]:
        from marcus.pdf_worker import main as pdf_worker

        pdf_worker()
        return

    import argparse
    import json
    import logging
    import os
    import webbrowser
    from logging.handlers import RotatingFileHandler
    from pathlib import Path
    from urllib.request import ProxyHandler, build_opener

    from marcus.net import set_offline
    from marcus.server import Server
    from marcus.service import Service
    from marcus.store import Store

    parser = argparse.ArgumentParser(description="Marcus 投研终端")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument(
        "--data",
        type=Path,
        default=Path(
            os.environ.get("MARCUS_HOME")
            or (
                Path(os.environ.get("LOCALAPPDATA", Path.home() / ".local" / "share"))
                / "MarcusTerminal"
            )
        ),
    )
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument(
        "--offline", action="store_true", help="Use local market caches only until switched online"
    )
    parser.add_argument(
        "--no-reuse", action="store_true", help="Do not open a different running workspace"
    )
    args = parser.parse_args()
    assets = Path(__file__).resolve().parent / "dist"
    if not (assets / "index.html").exists():
        parser.error("Run npm ci and npm run build first, or download the Windows release.")
    url = f"http://127.0.0.1:{args.port}/"
    set_offline(args.offline)
    store = Store(args.data)
    logging.basicConfig(
        level=logging.ERROR,
        handlers=[
            RotatingFileHandler(
                args.data / "marcus.log", maxBytes=1_000_000, backupCount=2, encoding="utf-8"
            )
        ],
    )
    try:
        srv = Server(args.port, Service(store), assets)
    except OSError as exc:
        if args.offline:
            # Never silently open a running, potentially online workspace.
            parser.error(
                f"Cannot start offline on port {args.port}. "
                f"Close the running instance or try --port {args.port + 1}. {exc}"
            )
        try:
            with build_opener(ProxyHandler({})).open(url + "api/health", timeout=2) as response:
                active = json.load(response).get("app") == "marcus-terminal"
        except (ValueError, OSError):
            active = False
        if active and not (
            args.no_browser or args.no_reuse or "--data" in sys.argv or os.environ.get("MARCUS_HOME")
        ):
            webbrowser.open(url)
            return
        parser.error(f"Port {args.port} is in use. Try --port {args.port + 1}. {exc}")
    url = f"http://127.0.0.1:{srv.server_port}/"
    if sys.stdout:
        print(
            f"Marcus Terminal   {url}\nData   {args.data}\n"
            f"Network on startup   {'offline' if args.offline else 'online'}\n"
            "Close this window or press Ctrl+C to stop.",
            flush=True,
        )
    if not args.no_browser:
        webbrowser.open(url)
    try:
        with srv:
            srv.serve_forever(poll_interval=0.3)
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
