#!/usr/bin/env python3

import argparse
import asyncio
import logging
import os
import sys

from auth import TokenStore

# Suppress unauthenticated HF Hub warning — model is pre-cached in Docker; locally rate limits are fine
os.environ.setdefault("HF_HUB_VERBOSITY", "error")

log = logging.getLogger("stemia")


def token_command(argv: list[str]) -> int:
    """
    `stemia.py token add <name>`, `token list`, `token revoke <name>`.
    This does not load the separation libraries, so it answers at once
    """
    parser = argparse.ArgumentParser(prog="stemia.py token", description="Manage the access tokens of the server")
    commands = parser.add_subparsers(dest="command", required=True)

    commands.add_parser("add", help="Make a token, it is shown once").add_argument("name")
    commands.add_parser("list", help="List the names of the tokens")
    commands.add_parser("revoke", help="Revoke a token, it applies to the next connection").add_argument("name")

    args = parser.parse_args(argv)
    store = TokenStore()

    match args.command:
        case "add":
            try:
                token = store.add(args.name)
            except ValueError as e:
                print(e, file=sys.stderr)
                return 1

            print(token)
            print(f"Keep it, it is not shown again. Stored in {store.path}", file=sys.stderr)
            return 0

        case "list":
            tokens = store.list()

            for t in tokens:
                print(f"{t['name']}\t{t['createdAt']}")

            if not tokens:
                print("No token, the server refuses every client unless STEMIA_ALLOW_ANONYMOUS is set", file=sys.stderr)

            return 0

        case "revoke":
            if not store.revoke(args.name):
                print(f"No token named '{args.name}'", file=sys.stderr)
                return 1

            print(f"Revoked '{args.name}'", file=sys.stderr)
            return 0

    return 2


async def main():
    from rich.logging import RichHandler
    from websockets.asyncio.server import serve

    import core
    from core.server import DEVICE, limit_threads

    logging.basicConfig(level=logging.INFO, handlers=[RichHandler(rich_tracebacks=True, show_path=False)])
    logging.getLogger("httpx2").setLevel(logging.WARNING)

    log.info("separating on the %s, torch uses %d CPU thread(s)", DEVICE, limit_threads())

    host = os.environ.get("STEMIA_HOST", "0.0.0.0")
    port = int(os.environ.get("STEMIA_PORT", "3002"))

    server = core.StemServer()

    tokens = server.tokens.list()

    if not tokens and not server.allow_anonymous:
        log.error(
            "there is no token in %s, so the server does not start. "
            "Make one with `stemia.py token add <name>`, or set STEMIA_ALLOW_ANONYMOUS=1 on a trusted, private network",
            server.tokens.path
        )

        raise SystemExit(1)

    asyncio.create_task(core.stem_worker(server))
    asyncio.create_task(core.measure_worker(server))

    async with serve(server.handle, host, port, process_request=server.authenticate, max_size=None):
        log.info("running on %s:%d", host, port)

        if tokens:
            log.info("access is limited to %d token(s) from %s", len(tokens), server.tokens.path)

            if server.allow_anonymous:
                log.warning("STEMIA_ALLOW_ANONYMOUS is ignored, there are tokens")
        else:
            log.warning("anonymous access is allowed and there is no token, anyone who reaches this port may use the server")

        return await asyncio.Future()


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "token":
        sys.exit(token_command(sys.argv[2:]))

    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
