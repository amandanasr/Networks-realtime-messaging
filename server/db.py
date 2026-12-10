"""Database module: the only place in the project that knows about SQL."""
import hashlib
import hmac
import os
import sqlite3
from contextlib import closing
from pathlib import Path

DATABASE_FILE = Path(__file__).parent / "messages.db"
PBKDF2_ITERATIONS = 200_000

def get_connection():
    conn = sqlite3.connect(DATABASE_FILE, timeout=10, isolation_level=None)
    conn.row_factory = sqlite3.Row
    return conn

#PASSWORD HASHING
def hash_password(password: str) -> str:
    salt = os.urandom(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PBKDF2_ITERATIONS)
    return f"{salt.hex()}${digest.hex()}"

def verify_password(password: str, stored: str) -> bool:
    try:
        salt_hex, hash_hex = stored.split("$")
        digest = hashlib.pbkdf2_hmac("sha256", password.encode(),
                                     bytes.fromhex(salt_hex), PBKDF2_ITERATIONS)
    except ValueError:
        return False
    return hmac.compare_digest(digest.hex(), hash_hex)


#SETUP DATABASE
def init_db():
    with closing(get_connection()) as conn:
        conn.execute("PRAGMA journal_mode=WAL") 
        conn.execute("""
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                password_hash TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)""")
        conn.execute("""
            CREATE TABLE IF NOT EXISTS messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                message_id TEXT NOT NULL UNIQUE,
                sender TEXT NOT NULL COLLATE NOCASE,
                receiver TEXT NOT NULL COLLATE NOCASE,
                timestamp INTEGER NOT NULL,
                sequence_number INTEGER NOT NULL,
                body TEXT NOT NULL,
                UNIQUE (receiver, sequence_number))""")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_msg_pair ON messages(sender, receiver)")
        cols = [r[1] for r in conn.execute("PRAGMA table_info(messages)").fetchall()]
        if "enc" not in cols:
            conn.execute("ALTER TABLE messages ADD COLUMN enc INTEGER NOT NULL DEFAULT 0")
        if "nonce" not in cols:
            conn.execute("ALTER TABLE messages ADD COLUMN nonce TEXT")
        conn.commit()


#USERS 
MAX_USERNAME_LEN = 32
MAX_PASSWORD_LEN = 128

def validate_credentials(username: str, password: str):
    """Return an error string if invalid, or None if OK."""
    if not username or not username.strip():
        return "username is required"
    if username != username.strip() or " " in username:
        return "username cannot contain spaces"
    if len(username) > MAX_USERNAME_LEN:
        return "username too long"
    if not password:
        return "password is required"
    if len(password) > MAX_PASSWORD_LEN:
        return "password too long"
    return None


def register_user(username: str, password: str) -> bool:
    """True if created, False if the username already exists or is invalid."""
    if validate_credentials(username, password) is not None:
        return False
    """True if created, False if the username already exists."""
    try:
        with closing(get_connection()) as conn:
            conn.execute("INSERT INTO users (username, password_hash) VALUES (?, ?)",
                         (username, hash_password(password)))
        return True
    except sqlite3.IntegrityError:
        return False

def authenticate_user(username: str, password: str) -> bool:
    with closing(get_connection()) as conn:
        row = conn.execute("SELECT password_hash FROM users WHERE username = ?",
                           (username,)).fetchone()
    return row is not None and verify_password(password, row["password_hash"])


def user_exists(username: str) -> bool:
    with closing(get_connection()) as conn:
        return conn.execute("SELECT 1 FROM users WHERE username = ?",
                            (username,)).fetchone() is not None

def list_users():
    """All registered usernames (for the chat list)."""
    with closing(get_connection()) as conn:
        return [r["username"] for r in
                conn.execute("SELECT username FROM users ORDER BY username")]


#MESSAGES
def _row_to_msg(r):
    """Convert a DB row to the protocol's field names (docs/protocol.md).
    Encrypted messages also carry enc=True and their nonce, so the receiver
    can decrypt after history or reconnect sync."""
    msg = {"type": "msg", "id": r["message_id"], "from": r["sender"], "to": r["receiver"],
        "ts": r["timestamp"], "seq": r["sequence_number"], "body": r["body"]}
    if r["enc"]:
        msg["enc"] = True
        msg["nonce"] = r["nonce"]
    return msg

def save_message(message_id, sender, receiver, body, timestamp, enc=False, nonce=None):
    """Store a message once. Returns (seq, is_new).
    Duplicate message_id -> returns the original seq and is_new=False.
    For encrypted messages, body is ciphertext and nonce is stored beside it."""
    with closing(get_connection()) as conn:
        conn.execute("BEGIN IMMEDIATE") #locked so 2 writers dont have the same seq
        try:
            row = conn.execute("SELECT sequence_number FROM messages WHERE message_id = ?",
                               (message_id,)).fetchone()
            if row:
                conn.execute("COMMIT")
                return row[0], False
            seq = conn.execute("SELECT COALESCE(MAX(sequence_number), 0) + 1 "
                   "FROM messages WHERE receiver = ?", (receiver,)).fetchone()[0]
            conn.execute("""INSERT INTO messages
                            (message_id, sender, receiver, timestamp, sequence_number, body, enc, nonce)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                         (message_id, sender, receiver, timestamp, seq, body,
                          1 if enc else 0, nonce))
            conn.execute("COMMIT")
            return seq, True
        except Exception:
            conn.execute("ROLLBACK")
            raise

def get_message_history(user1, user2):
    """Full conversation between two users, oldest first."""
    with closing(get_connection()) as conn:
        rows = conn.execute("""SELECT * FROM messages 
                               WHERE (sender = ? AND receiver = ?) 
                                OR (sender = ? AND receiver = ?)
                               ORDER BY id""", (user1, user2, user2, user1)).fetchall()
    return [_row_to_msg(r) for r in rows]

def get_messages_after_seq(username, last_seq):
    """Everything addressed to `username` with seq > last_seq (reconnect sync)."""
    with closing(get_connection()) as conn:
        rows = conn.execute("""SELECT * FROM messages 
                               WHERE receiver = ? AND sequence_number > ?
                               ORDER BY sequence_number""", (username, last_seq)).fetchall()
    return [_row_to_msg(r) for r in rows]