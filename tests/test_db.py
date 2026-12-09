import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent.parent / "server"))

import pytest
import db


@pytest.fixture(autouse=True)
def temp_db(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DATABASE_FILE", tmp_path / "test.db")
    db.init_db()


def test_register_and_login():
    assert db.register_user("nour", "hello123") is True
    assert db.authenticate_user("nour", "hello123") is True


def test_duplicate_username_rejected():
    db.register_user("nour", "a")
    assert db.register_user("nour", "b") is False


def test_username_case_insensitive():
    db.register_user("Nour", "a")
    assert db.register_user("nour", "b") is False
    assert db.authenticate_user("NOUR", "a") is True


def test_wrong_password_rejected():
    db.register_user("nour", "hello123")
    assert db.authenticate_user("nour", "wrong") is False


def test_unknown_user_rejected():
    assert db.authenticate_user("ghost", "x") is False


def test_password_not_stored_plaintext():
    db.register_user("nour", "hello123")
    with db.get_connection() as c:
        stored = c.execute("SELECT password_hash FROM users").fetchone()[0]
    assert "hello123" not in stored


def test_same_password_different_hashes():
    assert db.hash_password("same") != db.hash_password("same")