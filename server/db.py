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
                timestamp TEXT NOT NULL,
                sequence_number INTEGER NOT NULL,
                body TEXT NOT NULL,
                UNIQUE (receiver, sequence_number))""")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_msg_pair ON messages(sender, receiver)")


#USERS 
def register_user(username: str, password: str) -> bool:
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



if __name__ == "__main__":
    init_db()
    success = register_user("nour", "hello123")
    if success:
        print("User registered successfully!")
    else:
        print("Username already exists!")
            