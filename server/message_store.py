import sqlite3
import threading


class MessageStore:
    def __init__(self, path: str = "messages.db"):
        self.conn = sqlite3.connect(path, check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.lock = threading.Lock()
        self.conn.execute(
            """CREATE TABLE IF NOT EXISTS messages (
                id        TEXT PRIMARY KEY,
                from_user TEXT NOT NULL,
                to_user   TEXT NOT NULL,
                ts        INTEGER NOT NULL,
                seq       INTEGER NOT NULL,
                body      TEXT NOT NULL
            )"""
        )
        self.conn.commit()

    def save(self, msg: dict) -> tuple[int, bool]:
        
        with self.lock:
            row = self.conn.execute(
                "SELECT seq FROM messages WHERE id=?", (msg["id"],)
            ).fetchone()
            if row:
                return row["seq"], False

            seq = self.conn.execute(
                "SELECT COALESCE(MAX(seq), 0) + 1 FROM messages WHERE to_user=?",
                (msg["to"],),
            ).fetchone()[0]
            self.conn.execute(
                "INSERT INTO messages(id, from_user, to_user, ts, seq, body) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (msg["id"], msg["from"], msg["to"], msg["ts"], seq, msg["body"]),
            )
            self.conn.commit()  # committed BEFORE the ack is sent
            return seq, True

    def messages_since(self, user: str, seq: int) -> list[dict]:
        with self.lock:
            rows = self.conn.execute(
                "SELECT * FROM messages WHERE to_user=? AND seq>? ORDER BY seq",
                (user, seq),
            ).fetchall()
        return [
            {"type": "msg", "id": r["id"], "from": r["from_user"],
             "to": r["to_user"], "ts": r["ts"], "body": r["body"], "seq": r["seq"]}
            for r in rows
        ]