"""
Access tokens of the stemia service.

A token is made by `stemia.py token add <name>` and shown once, only its hash is kept in a JSON file:

  { "tokens": [ { "name": "home", "hash": "sha256:...", "createdAt": "2026-12-15T10:00:00+00:00" } ] }

The server reads the file whenever a client connects, so a token which is added or revoked
applies to the next connection, with no restart.
A client which is connected already is not dropped by a revoke.

While the file holds no token, the server refuses everyone, unless anonymous access is allowed
explicitly (`STEMIA_ALLOW_ANONYMOUS`), which is meant for a trusted, private network.
An empty or missing file never opens the server by itself.
This module imports nothing heavy, so that the token commands do not wait for torch to load.
"""

import hashlib
import hmac
import json
import os
import re
import secrets
import tempfile
from datetime import datetime, timezone

PREFIX = "stm_"

NAME = re.compile(r"[A-Za-z0-9._-]{1,64}")


def default_path() -> str:
    return os.environ.get("STEMIA_TOKENS_FILE", "/data/tokens.json")


def hash_of(token: str) -> str:
    return "sha256:" + hashlib.sha256(token.encode("utf-8")).hexdigest()


def bearer_of(header: str | None) -> str | None:
    """The token of an `Authorization: Bearer <token>` header"""
    if header and header[:7].lower() == "bearer ":
        return header[7:].strip() or None

    return None


class TokenStore:
    def __init__(self, path: str | None = None):
        self.path = path or default_path()

    def _read(self) -> list[dict]:
        try:
            with open(self.path, encoding="utf-8") as f:
                return list(json.load(f)["tokens"])
        except FileNotFoundError:
            return []

    def _write(self, tokens: list[dict]) -> None:
        directory = os.path.dirname(os.path.abspath(self.path))
        os.makedirs(directory, exist_ok=True)

        # Replaced as a whole, a server which reads in the middle never sees half a file
        fd, temp = tempfile.mkstemp(dir=directory, prefix=".tokens-")

        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump({"tokens": tokens}, f, indent=2)

            try:
                os.chmod(temp, 0o600)
            except OSError:
                pass

            os.replace(temp, self.path)
        except BaseException:
            os.unlink(temp)
            raise

    def add(self, name: str) -> str:
        """Make a token, the only time it is known in the clear"""
        if not NAME.fullmatch(name):
            raise ValueError("A name is 1 to 64 letters, digits, dot, dash or underscore")

        tokens = self._read()

        if any(t["name"] == name for t in tokens):
            raise ValueError(f"A token named '{name}' exists already")

        token = PREFIX + secrets.token_urlsafe(32)

        tokens.append({
            "name": name,
            "hash": hash_of(token),
            "createdAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        })

        self._write(tokens)
        return token

    def revoke(self, name: str) -> bool:
        tokens = self._read()
        remaining = [t for t in tokens if t["name"] != name]

        if len(remaining) == len(tokens):
            return False

        self._write(remaining)
        return True

    def list(self) -> list[dict]:
        return [{"name": t["name"], "createdAt": t.get("createdAt", "")} for t in self._read()]

    def check(self, token: str | None) -> tuple[bool, str | None]:
        """
        (has_tokens, name): `has_tokens` is False while there is no token at all, then it is up to the
        caller whether anonymous access is allowed. Otherwise `name` is the owner of the token,
        or None when the token is missing or unknown.
        """
        tokens = self._read()

        if not tokens:
            return False, None

        if not token:
            return True, None

        digest = hash_of(token)
        found = None

        # Every entry is compared, so the time does not tell where a match was
        for t in tokens:
            if hmac.compare_digest(t["hash"], digest):
                found = t["name"]

        return True, found
