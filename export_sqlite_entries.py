"""Writes the entries of the old diary database to a JSON file that the app imports.

Usage: python3 export_sqlite_entries.py sqlite.db diary_entries.json

The database is opened read-only. Only the number of entries is printed.
"""

import json
import os
import sqlite3
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path

# A fixed namespace, so a second export gives the same ids.
NAMESPACE = uuid.uuid5(uuid.NAMESPACE_URL, "https://github.com/nafiz1001/diary")


def to_timestamp(created_at: str) -> str:
    moment = datetime.fromisoformat(created_at)
    # The old app stored UTC without an offset.
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    moment = moment.astimezone(timezone.utc).replace(tzinfo=None)
    return moment.isoformat(timespec="microseconds") + "Z"


def read_entries(database: Path) -> list[dict[str, str]]:
    connection = sqlite3.connect(f"{database.resolve().as_uri()}?mode=ro", uri=True)
    try:
        rows = connection.execute(
            "SELECT id, entry_text, created_at FROM diary_entries ORDER BY id"
        ).fetchall()
    finally:
        connection.close()

    entries = []
    for old_id, text, created_at in rows:
        if not isinstance(text, str):
            raise SystemExit(f"Entry {old_id} has no text.")
        timestamp = to_timestamp(created_at)
        source = f"{old_id} {created_at}"
        entries.append(
            {
                "entryId": str(uuid.uuid5(NAMESPACE, f"entry {source}")),
                "revisionId": str(uuid.uuid5(NAMESPACE, f"revision {source}")),
                "createdAt": timestamp,
                "changedAt": timestamp,
                "text": text,
            }
        )
    return entries


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    entries = read_entries(Path(sys.argv[1]))
    # The file holds the entries as readable text: only the user can read it, and no
    # existing file is replaced.
    descriptor = os.open(sys.argv[2], os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with open(descriptor, "w", encoding="utf-8") as file:
        json.dump({"version": 1, "entries": entries}, file, ensure_ascii=False)
    print(f"{len(entries)} entries")


if __name__ == "__main__":
    main()
