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


#tests for messages
def test_save_message_returns_seq_and_is_new():
    seq, is_new = db.save_message("id1", "nour", "ali", "hello", "2026-12-09T10:00:00")
    assert (seq, is_new) == (1, True)


def test_duplicate_message_id_not_stored_twice():
    db.save_message("id1", "nour", "ali", "hello", "t1")
    seq, is_new = db.save_message("id1", "nour", "ali", "hello", "t1")
    assert (seq, is_new) == (1, False)
    assert len(db.get_messages_after_seq("ali", 0)) == 1


def test_seq_increments_per_receiver():
    assert db.save_message("a", "nour", "ali", "x", "t")[0] == 1
    assert db.save_message("b", "nour", "ali", "y", "t")[0] == 2
    assert db.save_message("c", "nour", "sara", "z", "t")[0] == 1  # separate counter


def test_get_messages_after_seq():
    for i in range(1, 4):
        db.save_message(f"id{i}", "nour", "ali", f"m{i}", "t")
    missed = db.get_messages_after_seq("ali", 1)
    assert [m["seq"] for m in missed] == [2, 3]


def test_history_both_directions_in_order():
    db.save_message("1", "nour", "ali", "hello", "t")
    db.save_message("2", "ali", "nour", "hi", "t")
    db.save_message("3", "nour", "sara", "other chat", "t")
    history = db.get_message_history("nour", "ali")
    assert [m["body"] for m in history] == ["hello", "hi"]


def test_special_characters_survive():
    body = 'مرحبا "quotes" {braces} | \\ literal \\n \\t\nline2'
    db.save_message("sp", "nour", "ali", body, "t")
    assert db.get_messages_after_seq("ali", 0)[0]["body"] == body

def test_empty_username_rejected():
    assert db.register_user("", "pw") is False


def test_empty_password_rejected():
    assert db.register_user("nour", "") is False


def test_username_with_spaces_rejected():
    assert db.register_user("no ur", "pw") is False


def test_overlong_username_rejected():
    assert db.register_user("a" * 33, "pw") is False

def test_data_survives_restart():
    db.register_user("nour", "hello123")
    db.save_message("m1", "nour", "ali", "hello", "t")
    db.init_db()  # simulates a server restart: reopens the same file
    assert db.authenticate_user("nour", "hello123") is True
    assert db.get_messages_after_seq("ali", 0)[0]["body"] == "hello"