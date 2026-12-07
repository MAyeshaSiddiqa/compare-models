from __future__ import annotations

import os
import sqlite3
import subprocess
from pathlib import Path


class RecordConflict(Exception):
    status = 409

    def __init__(self):
        super().__init__("Submission ID already used")


def _postgres(sql: str, variables: dict | None = None) -> str:
    env = {**os.environ, "PGCONNECT_TIMEOUT": "4", **(variables or {})}

    def run():
        return subprocess.run(
            ["psql", "-XqAt", "-v", "ON_ERROR_STOP=1"],
            input=sql,
            capture_output=True,
            text=True,
            env=env,
            timeout=10,
        )

    proc = run()
    if proc.returncode != 0:
        raise OSError("Record store unavailable")
    return (proc.stdout or "").strip()


class RecordStore:
    async def save(self, record_id: str, kind: str, payload: str) -> None:
        raise NotImplementedError

    def close(self) -> None:
        pass


class SqliteRecordStore(RecordStore):
    def __init__(self, dir_path: str):
        Path(dir_path).mkdir(parents=True, exist_ok=True)
        self._path = Path(dir_path) / "records.sqlite"
        self._db = sqlite3.connect(self._path)
        self._db.execute(
            "CREATE TABLE IF NOT EXISTS comparison_records "
            "(id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload TEXT NOT NULL)"
        )
        self._insert = (
            "INSERT INTO comparison_records VALUES(?,?,?) "
            "ON CONFLICT(id) DO UPDATE SET id=excluded.id "
            "WHERE comparison_records.kind=excluded.kind "
            "AND comparison_records.payload=excluded.payload "
            "RETURNING 1"
        )

    async def save(self, record_id: str, kind: str, payload: str) -> None:
        cur = self._db.execute(self._insert, (record_id, kind, payload))
        row = cur.fetchone()
        self._db.commit()
        if not row:
            raise RecordConflict()

    def close(self) -> None:
        self._db.close()


class PostgresRecordStore(RecordStore):
    def __init__(self):
        _postgres(
            "CREATE TABLE IF NOT EXISTS comparison_records "
            "(id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload TEXT NOT NULL);"
        )

    async def save(self, record_id: str, kind: str, payload: str) -> None:
        sql = r"""\getenv id RECORD_ID
\getenv kind RECORD_KIND
\getenv payload RECORD_PAYLOAD
INSERT INTO comparison_records VALUES (:'id', :'kind', :'payload')
ON CONFLICT (id) DO UPDATE SET id=EXCLUDED.id
WHERE comparison_records.kind=EXCLUDED.kind AND comparison_records.payload=EXCLUDED.payload
RETURNING 1;
"""
        result = _postgres(
            sql, {"RECORD_ID": record_id, "RECORD_KIND": kind, "RECORD_PAYLOAD": payload}
        )
        if result != "1":
            raise RecordConflict()


async def open_records(dir_path: str = "./data", managed: bool = False) -> RecordStore:
    if managed:
        return PostgresRecordStore()
    return SqliteRecordStore(dir_path)