"""MessageStore: thin adapter between router.py and the database module (db.py).
All SQL lives in db.py, so there is only one messages table."""
from pathlib import Path

from server import db


class MessageStore:
    def __init__(self, path=None):
        if path:
            db.DATABASE_FILE = Path(path)
        db.init_db()

    def save(self, msg: dict) -> tuple[int, bool]:
        """Store a message once. Returns (seq, is_new)."""
        return db.save_message(msg["id"], msg["from"], msg["to"],
                               msg["body"], msg["ts"],
                               enc=msg.get("enc", False),
                               nonce=msg.get("nonce"))

    def messages_since(self, user: str, seq: int) -> list[dict]:
        """Everything addressed to `user` newer than `seq` (reconnect sync)."""
        return db.get_messages_after_seq(user, seq)