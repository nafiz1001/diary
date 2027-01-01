"""Run: python3 -m unittest discover tests"""

import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).parent.parent / "export_sqlite_entries.py"


class ExportSqliteEntriesTest(unittest.TestCase):
    def test_export(self):
        with tempfile.TemporaryDirectory() as folder:
            database = Path(folder) / "invented.db"
            connection = sqlite3.connect(database)
            connection.execute(
                "CREATE TABLE diary_entries"
                " (id INTEGER PRIMARY KEY, entry_text TEXT, created_at DATETIME)"
            )
            connection.executemany(
                "INSERT INTO diary_entries VALUES (?, ?, ?)",
                [
                    (1, "Invented é\nline", "2026-03-08 07:00:00.123456"),
                    (2, "Invented second", "2026-11-01 06:00:00"),
                ],
            )
            connection.commit()
            connection.close()
            before = database.read_bytes()

            contents = []
            for name in ["first.json", "second.json"]:
                output = Path(folder) / name
                result = subprocess.run(
                    [sys.executable, SCRIPT, database, output],
                    capture_output=True,
                    text=True,
                    check=True,
                )
                self.assertEqual(result.stdout, "2 entries\n")
                self.assertEqual(output.stat().st_mode & 0o777, 0o600)
                contents.append(json.loads(output.read_text()))

            self.assertEqual(contents[0], contents[1])
            self.assertEqual(database.read_bytes(), before)
            entries = contents[0]["entries"]
            self.assertEqual(entries[0]["text"], "Invented é\nline")
            self.assertEqual(entries[0]["createdAt"], "2026-03-08T07:00:00.123456Z")
            self.assertEqual(entries[1]["changedAt"], "2026-11-01T06:00:00.000000Z")
            self.assertEqual(len({entry["entryId"] for entry in entries}), 2)


if __name__ == "__main__":
    unittest.main()
