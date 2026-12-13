// =====================================================================
//  Team Chat client (Member 2)
//  Sections: settings, state, helpers, saving in the browser, protocol
//  adapter, login/logout, user list, conversation, sending, encryption,
//  the two transports (A: WebSocket, B: HTTP + Server-Sent Events),
//  settings panel, fake server (demo only).
//  The message format is the one in docs/protocol.md.
// =====================================================================

// ================== Settings ==================
// FAKE_MODE = true  -> no server needed (demo replies, for testing the screen only)
// FAKE_MODE = false -> connects to the real server
const FAKE_MODE = false;

// Port that the server listens on (uvicorn --port 8000)
const SERVER_PORT = 8000;

// true:  ws://host:8000/ws/<username>   (Lina's server today)
// false: ws://host:8000/ws              (as written in docs/protocol.md, the user is named by the login frame)
const USERNAME_IN_URL = true;

// The server answers every message with {"type":"ack","id":...} once it is stored.
// So a message is re-sent every RETRY_MS, up to MAX_TRIES times, until its ack arrives.
// A message that never gets an ack is marked "failed" (tap it to try again).
const SERVER_SENDS_ACKS = true;
const RETRY_MS = 3000;
const MAX_TRIES = 5;

// Longest message the user can send (also set as maxlength in index.html)
const MAX_LEN = 1000;

// ----- Features that need the server to be ready: keep them false until it is -----
// AUTH_ENABLED: shows a password field and sends {"type":"login"} or {"type":"register"}
//   as the first frame. The server answers with an "ack" (it worked) or an "error"
//   (BAD_CREDENTIALS, USERNAME_TAKEN, ...).
const AUTH_ENABLED = false;
// REST_AUTH: accounts through HTTP, as the server does it today (server/routes/auth.py):
//   POST /api/register and POST /api/login {username, password}  ->  {token}
//   then the token is sent as "Authorization: Bearer <token>" on GET /api/users and
//   GET /api/history?with=<user>. The WebSocket itself is still /ws/<username>.
//   (This is separate from AUTH_ENABLED above, which sends login frames over the socket.)
const REST_AUTH = true;
// HISTORY_ENABLED: asks the server for the whole conversation with each user using
//   {"type":"history","to":"<user>"}. The reply is one "history" frame whose body is the
//   list of messages (or the messages as separate "msg" frames).
const HISTORY_ENABLED = false;

// USERS_ENABLED: asks the server for the list of registered users with GET /api/users
//   (the reply is a JSON list of usernames, or {"users": [...]}). Keep it false until
//   the server has that endpoint. The names are added to the chat list.
const USERS_ENABLED = true;

// true when the login screen asks for a password
const NEEDS_PASSWORD = AUTH_ENABLED || REST_AUTH;

// People you can chat with. Always shown; USERS_ENABLED adds the registered users to them.
const TEAM = ["lina", "amanda", "malak", "nour"];

// Allowed usernames: 2-20 letters, digits, - or _
const USERNAME_RE = /^[a-z0-9_-]{2,20}$/;

// Prefix for everything we save in the browser
const STORAGE_PREFIX = "teamchat:";

// Friendly texts for the error codes of docs/protocol.md ("CODE: detail")
const ERROR_TEXT = {
  BAD_CREDENTIALS: "Wrong username or password.",
  USERNAME_TAKEN: "That username is already taken.",
  AUTH_REQUIRED: "Please log in first.",
  UNKNOWN_RECIPIENT: "That user does not exist.",
  BODY_TOO_LARGE: "The message is too long.",
  MALFORMED_JSON: "The server could not read the message.",
  UNKNOWN_TYPE: "The server does not know this kind of message.",
};

// ================== State ==================
let me = null;             // my username
let activeChat = null;     // the user whose conversation is open
const chats = {};          // chats["lina"] = [message, ...]  (one log per user)
const unread = {};         // unread["lina"] = number of new messages not yet read
const seenIds = new Set(); // ids already shown, used to avoid duplicates
let lastSeq = 0;           // highest server sequence number received WITHOUT gaps (used for sync)
const seqSeen = new Set(); // sequence numbers received beyond lastSeq (while a gap is open)
let lastSyncAt = 0;        // when the last sync request was sent
let transport = null;      // the current connection (see the two transports below)
let ws = null;             // the current WebSocket, only kept for debugging in the console
let transportName = "ws";  // "ws" = Protocol A (WebSocket), "http" = Protocol B (HTTP + SSE)
let retryDelay = 1000;     // wait before reconnecting (doubles up to 10 s)
let reconnectTimer = null; // the pending "try again" timer
let authenticated = false; // true once the server accepted my login (only used when AUTH_ENABLED)
let authMode = "login";    // "login" or "register" (the next connection always uses "login")
let authToken = null;      // login token from POST /api/login (REST_AUTH), memory only
let loginBusy = false;     // true while a register/login request is running
let authSecret = null;     // my password, kept in memory only and NEVER saved in the browser
const historyAsked = new Set(); // chats whose history was already requested on this connection
let cryptoEnabled = false; // the "Encrypt my messages" switch (saved in the browser)
let cryptoPass = "";       // the shared passphrase, kept in memory only
const ackStats = {};       // round-trip times: ackStats["ws"] = {n, total, min, max} in ms
let inbox = Promise.resolve(); // incoming frames are processed one after the other

// ================== Helpers ==================
const $ = (id) => document.getElementById(id);

// Unique message id (a version-4 UUID, as written in docs/protocol.md), made by the sender.
// crypto.randomUUID() is blocked on plain http://192.168.x.x pages, but
// crypto.getRandomValues() works everywhere, so we build the UUID ourselves.
function makeId() {
  const b = new Uint8Array(16);
  if (window.crypto && crypto.getRandomValues) {
    crypto.getRandomValues(b);
  } else {
    for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  }
  b[6] = (b[6] & 0x0f) | 0x40; // version 4
  b[8] = (b[8] & 0x3f) | 0x80; // variant
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" +
         h.slice(16, 20) + "-" + h.slice(20);
}

// Turns a timestamp from the server into milliseconds. docs/protocol.md allows a number
// (Unix milliseconds) or an ISO date string, and a database may return a number as text.
function toMillis(ts) {
  if (typeof ts === "number" && isFinite(ts)) return ts;
  if (typeof ts === "string") {
    if (/^\d+$/.test(ts)) return Number(ts);
    const parsed = Date.parse(ts);
    if (!isNaN(parsed)) return parsed;
  }
  return Date.now();
}

// Turns the body of an error frame ("CODE: detail") into a sentence for the person
function friendlyError(body) {
  if (typeof body !== "string" || !body) return "Error";
  const m = /^([A-Z_]+)(?::\s*(.*))?$/.exec(body);
  if (m && m[1] === "MISSING_FIELD") return "The message is incomplete" + (m[2] ? " (" + m[2] + " is missing)." : ".");
  if (m && ERROR_TEXT[m[1]]) return ERROR_TEXT[m[1]];
  return body; // not one of our codes: show it as it is
}

// Time of a message, for example "14:05"
function formatTime(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

// Time shown in the chat list: the clock time today, otherwise the date
function formatListTime(ts) {
  const d = new Date(ts);
  if (d.toDateString() === new Date().toDateString()) return formatTime(ts);
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

// Updates the coloured badge in the top bar
function setStatus(online, text) {
  const el = $("status");
  el.textContent = text;
  el.className = "status " + (online ? "online" : "offline");
}

// All messages written by me, from every chat
function mySentMessages() {
  return Object.values(chats).flat().filter((m) => m.from === me);
}

// The newest message of a chat, or null when the chat is empty
function lastOf(user) {
  const log = chats[user] || [];
  return log.length ? log[log.length - 1] : null;
}

// Redraws whatever the person is looking at (the open chat or the list)
function refreshView() {
  if (activeChat) renderMessages();
  else renderUserList();
}

// ================== Saving in the browser ==================
// localStorage can be blocked or full, so every access is inside try/catch.
// If it fails the app still works, it just forgets everything on reload.
function storeGet(key) {
  try { return localStorage.getItem(STORAGE_PREFIX + key); } catch (err) { return null; }
}
function storeSet(key, value) {
  try { localStorage.setItem(STORAGE_PREFIX + key, value); } catch (err) { /* ignore */ }
}
function storeRemove(key) {
  try { localStorage.removeItem(STORAGE_PREFIX + key); } catch (err) { /* ignore */ }
}

// Saves my chats and unread counters (one saved record per username)
function saveState() {
  if (!me) return;
  storeSet("data:" + me, JSON.stringify({ chats: chats, unread: unread, lastSeq: lastSeq }));
}

// Empties the in-memory state (used before logging in as someone)
function resetState() {
  Object.keys(chats).forEach((k) => delete chats[k]);
  Object.keys(unread).forEach((k) => delete unread[k]);
  seenIds.clear();
  seqSeen.clear();
  lastSeq = 0;
  lastSyncAt = 0;
  authenticated = false;
  historyAsked.clear();
  activeChat = null;
}

// Loads what was saved for the current username
function loadState() {
  const raw = storeGet("data:" + me);
  if (!raw) return;
  try {
    const data = JSON.parse(raw);
    Object.keys(data.chats || {}).forEach((u) => {
      if (u !== me && Array.isArray(data.chats[u])) chats[u] = data.chats[u];
    });
    Object.assign(unread, data.unread || {});
    if (typeof data.lastSeq === "number") lastSeq = data.lastSeq;
  } catch (err) {
    return; // damaged data: start empty
  }
  Object.values(chats).flat().forEach((m) => {
    seenIds.add(m.id);
    m.sealing = false;
    // a message that was still waiting for an answer is sent again (same id, so no duplicate)
    if (m.from === me && m.status === "sending") {
      m.status = "queued";
      m.tries = 0;
    }
  });
}

// ================== Protocol adapter ==================
// ALL message-format code is here. The format is the one in docs/protocol.md:
//   {type, id, from, to, ts, body, seq}  and, for encrypted messages, enc + nonce.
// If the format changes, only the functions below need to be edited.
const PROTOCOL = {
  // Turns our message into the JSON object that is sent to the server.
  // (The server fills in "seq" and uses the username from the connection as the sender.)
  encode(msg) {
    const frame = { type: "msg", id: msg.id, from: msg.from, to: msg.to, ts: msg.ts, body: msg.body };
    if (msg.enc) {            // encrypted: the body is the ciphertext, the plain text never leaves the phone
      frame.body = msg.cipher;
      frame.enc = true;
      frame.nonce = msg.nonce;
    }
    return frame;
  },

  // Asks the server for everything newer than the last sequence number we received
  encodeSync(seq) {
    return { type: "sync", id: makeId(), from: me, to: "server", ts: Date.now(), body: "", seq: seq };
  },

  // First frame after connecting when AUTH_ENABLED: mode is "login" or "register",
  // the password is in "body" (it is hashed on the server, never stored in clear text there)
  encodeAuth(mode, id, password) {
    return { type: mode, id: id, from: me, to: "server", ts: Date.now(), body: password };
  },

  // Asks the server for the whole conversation with one user (HISTORY_ENABLED)
  encodeHistory(user) {
    return { type: "history", id: makeId(), from: me, to: user, ts: Date.now(), body: "" };
  },

  // One message object (live, from a sync, or inside a history list), or null if broken
  decodeMsg(raw) {
    if (!raw || typeof raw !== "object" || raw.body === undefined) return null;
    return { type: "msg", id: raw.id, from: raw.from, to: raw.to, ts: toMillis(raw.ts),
             body: raw.body, seq: raw.seq, enc: raw.enc === true, nonce: raw.nonce };
  },

  // Turns what the server sent into our message (or null if we do not understand it)
  decode(raw) {
    if (!raw || typeof raw !== "object") return null;

    // "stored" confirmation for a message I sent (or "ok" for a login)
    if (raw.type === "ack") return { type: "ack", id: raw.id, seq: raw.seq };

    // the server refused something I sent (raw.id is the id of that message, if any)
    if (raw.type === "error") return { type: "error", id: raw.id, body: raw.body };

    // the stored conversation: the body is a list of messages (or a text that contains the list)
    if (raw.type === "history") {
      let list = raw.body;
      if (typeof list === "string") {
        try { list = JSON.parse(list); } catch (err) { list = []; }
      }
      if (!Array.isArray(list)) list = [];
      return { type: "history", messages: list.map((m) => PROTOCOL.decodeMsg(m)).filter(Boolean) };
    }

    // a message from another user (live, or pushed after a sync)
    if (raw.type === "msg") return PROTOCOL.decodeMsg(raw);

    return null; // unknown message: ignore
  },
};

// ================== Login / logout ==================
$("login-btn").addEventListener("click", () => login("login"));
$("register-btn").addEventListener("click", () => login("register"));
["username-input", "password-input"].forEach((id) => {
  $(id).addEventListener("keydown", (e) => {
    if (e.key === "Enter") login("login");
  });
});

// Checks what was typed on the login screen, then starts the session.
// mode is "login" or "register" (register is only used when AUTH_ENABLED).
async function login(mode) {
  if (loginBusy) return;
  const name = $("username-input").value.trim().toLowerCase();
  if (!USERNAME_RE.test(name)) {
    $("login-error").textContent = "Use 2-20 letters, numbers, - or _.";
    return;
  }
  let password = null;
  if (NEEDS_PASSWORD) {
    password = $("password-input").value;
    if (!password) {
      $("login-error").textContent = "Enter your password.";
      return;
    }
  }

  // Accounts over HTTP: create the account if asked, then log in to get the token
  if (REST_AUTH && !FAKE_MODE) {
    loginBusy = true;
    $("login-error").textContent = "";
    try {
      if (mode === "register") await restAuth("/api/register", name, password);
      const data = await restAuth("/api/login", name, password);
      authToken = data.token;
    } catch (err) {
      $("login-error").textContent = err.message;
      loginBusy = false;
      return;
    }
    loginBusy = false;
    startSession(name, "login", null);
    return;
  }

  startSession(name, mode, password);
}

// POST {username, password} to /api/register or /api/login. Returns the JSON answer or throws
// an Error whose message can be shown to the person.
async function restAuth(path, username, password) {
  let res, data = null;
  try {
    res = await fetch("http://" + serverHost() + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: username, password: password }),
    });
  } catch (err) {
    throw new Error("Cannot reach the server.");
  }
  try { data = await res.json(); } catch (err) { data = null; }
  if (!res.ok) throw new Error(restErrorText(data, res.status));
  return data || {};
}

// The server answers errors as {"detail": "..."} (or a list of problems for a missing field)
function restErrorText(data, status) {
  const d = data && data.detail;
  if (typeof d === "string") {
    if (/already exists/i.test(d)) return "That username is already taken.";
    if (/wrong username or password/i.test(d)) return "Wrong username or password.";
    if (/invalid or missing token/i.test(d)) return "Please log in again.";
    return d.charAt(0).toUpperCase() + d.slice(1) + ".";
  }
  if (Array.isArray(d)) return "Enter a username and a password.";
  return "Server error (" + status + ").";
}

// Header with the login token for the calls that need it
function authHeaders() {
  return authToken ? { Authorization: "Bearer " + authToken } : {};
}

// The server forgot my token (it was restarted) or refused it: back to the login screen
function sessionExpired() {
  if (!me) return;
  failLogin("Your session ended. Please log in again.");
}

// The server refused my login: go back to the login screen and show why
function failLogin(text) {
  const name = me;
  logout();
  $("username-input").value = name || "";
  $("login-error").textContent = text;
}

// Opens the chat screen for a username (also used to restore the last session after a reload)
function startSession(name, mode, password) {
  resetState();
  me = name;
  authMode = mode === "register" ? "register" : "login";
  authSecret = password || null;
  transportName = storeGet("transport") === "http" ? "http" : "ws";
  cryptoEnabled = storeGet("crypto") === "1";
  loadState();

  // Make sure every other person has a chat log, even an empty one
  TEAM.filter((u) => u !== me).forEach((u) => {
    if (!chats[u]) chats[u] = [];
  });

  storeSet("user", me);
  $("login-error").textContent = "";
  $("login-screen").classList.add("hidden");
  $("chat-screen").classList.remove("hidden");
  showListView();

  retryDelay = 1000;
  if (FAKE_MODE) {
    setStatus(true, "demo mode");
  } else {
    connectToServer();
  }
  renderUserList();
}

$("logout-btn").addEventListener("click", logout);

// Leaves the chat screen. The chats stay saved for this username
// and come back the next time the same name logs in.
function logout() {
  clearTimeout(reconnectTimer);
  const old = transport;
  transport = null;        // a closing old connection is ignored from now on
  ws = null;
  if (old) old.close();
  closeSettings();

  storeRemove("user");
  me = null;
  activeChat = null;
  authSecret = null;
  authToken = null;
  cryptoPass = "";
  authenticated = false;

  $("chat-screen").classList.add("hidden");
  $("login-screen").classList.remove("hidden");
  $("username-input").value = "";
  $("password-input").value = "";
  $("username-input").focus();
}

// ================== User list ==================
// Draws the list of chats: newest conversation first, unread counter on the right
function renderUserList() {
  const list = $("user-list");
  list.innerHTML = "";

  const users = Object.keys(chats).sort((a, b) => {
    const la = lastOf(a), lb = lastOf(b);
    if (la && lb) return lb.ts - la.ts;   // newest first
    if (la) return -1;                    // chats with messages before empty ones
    if (lb) return 1;
    return a.localeCompare(b);
  });

  users.forEach((user) => {
    const last = lastOf(user);
    const count = unread[user] || 0;

    const item = document.createElement("div");
    item.className = "user-item" + (count > 0 ? " unread" : "");

    // first line: name and time
    const top = document.createElement("div");
    top.className = "user-row";
    const name = document.createElement("span");
    name.className = "user-name";
    name.textContent = user;
    const time = document.createElement("span");
    time.className = "user-time";
    time.textContent = last ? formatListTime(last.ts) : "";
    top.append(name, time);

    // second line: preview and unread counter
    const bottom = document.createElement("div");
    bottom.className = "user-row";
    const preview = document.createElement("span");
    preview.className = "user-preview";
    preview.textContent = last ? (last.from === me ? "You: " : "") + last.body : "No messages yet";
    bottom.appendChild(preview);
    if (count > 0) {
      const badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = count > 99 ? "99+" : String(count);
      bottom.appendChild(badge);
    }

    item.append(top, bottom);
    item.addEventListener("click", () => openChat(user));
    list.appendChild(item);
  });
}

// ================== Open / close a conversation ==================
// Shows the list of chats (and hides the open conversation)
function showListView() {
  activeChat = null;
  $("chat-view").classList.add("hidden");
  $("user-list").classList.remove("hidden");
  $("back-btn").classList.add("hidden");
  $("logout-btn").classList.remove("hidden");
  $("settings-btn").classList.remove("hidden");
  $("header-title").textContent = "Chats";
}

// Opens the conversation with one user and marks it as read
function openChat(user) {
  activeChat = user;
  unread[user] = 0;
  saveState();

  $("user-list").classList.add("hidden");
  $("chat-view").classList.remove("hidden");
  $("back-btn").classList.remove("hidden");
  $("logout-btn").classList.add("hidden");
  $("settings-btn").classList.add("hidden");
  $("header-title").textContent = user;

  renderMessages();
  $("message-input").focus();
}

$("back-btn").addEventListener("click", () => {
  showListView();
  renderUserList();
});

// ================== Messages ==================
// Draws all messages of the open conversation
function renderMessages() {
  const box = $("messages");
  box.innerHTML = "";

  const log = chats[activeChat] || [];
  if (log.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "No messages yet. Say hello.";
    box.appendChild(empty);
    return;
  }

  log.forEach((msg) => {
    const mine = msg.from === me;
    const failed = mine && msg.status === "failed";

    const bubble = document.createElement("div");
    bubble.className = "bubble " + (mine ? "mine" : "theirs") + (failed ? " failed" : "");

    const text = document.createElement("div");
    text.textContent = msg.body; // textContent (not innerHTML) so typed HTML is never run

    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = formatTime(msg.ts) + (msg.enc ? "  locked" : "") + (mine ? "  " + msg.status : "") +
      (failed ? (msg.error ? ": " + msg.error : "") + " - tap to retry" : "");

    bubble.append(text, meta);
    if (failed) bubble.addEventListener("click", () => retryMessage(msg));
    box.appendChild(bubble);
  });

  box.scrollTop = box.scrollHeight; // jump to the newest message
}

// Remembers the highest server sequence number received without gaps.
// If a number is missing (a message was lost on the way) we ask the server to send it again.
function noteSeq(seq) {
  if (typeof seq !== "number" || seq <= lastSeq) return;
  seqSeen.add(seq);
  while (seqSeen.has(lastSeq + 1)) {
    lastSeq++;
    seqSeen.delete(lastSeq);
  }
  if (seqSeen.size > 0) requestSync(); // a gap is still open
}

// Adds the round-trip time of one message (send until the server's ack) to the statistics
function recordAckTime(msg) {
  if (msg.tries !== 1 || typeof msg.sentPerf !== "number") return; // re-sent messages would distort it
  const key = transportName + (msg.enc ? "+enc" : "");
  const ms = performance.now() - msg.sentPerf;
  const s = ackStats[key] || (ackStats[key] = { n: 0, total: 0, min: Infinity, max: 0 });
  s.n++;
  s.total += ms;
  s.min = Math.min(s.min, ms);
  s.max = Math.max(s.max, ms);
}

// Something arrived from the server (or from the fake server)
function handleIncoming(msg) {
  // a stored conversation: handle every message in it
  if (msg.type === "history") {
    msg.messages.forEach(handleIncoming);
    return;
  }

  // the answer to my login/register frame (the first ack or error after connecting)
  if (AUTH_ENABLED && !authenticated && (msg.type === "ack" || msg.type === "error")) {
    if (msg.type === "ack") {
      if (authMode === "register") {
        // account created: log in explicitly so it works whether or not the server logs in on register
        authMode = "login";
        sendAuth();
      } else {
        becomeReady();
      }
    } else {
      failLogin(friendlyError(msg.body));
    }
    return;
  }

  // the server confirms it stored a message I sent
  if (msg.type === "ack") {
    const mine = mySentMessages().find((m) => m.id === msg.id);
    if (mine && mine.status !== "sent") {
      recordAckTime(mine);
      mine.status = "sent";
      saveState();
      refreshView();
    }
    return;
  }

  // the server refused a message I sent
  if (msg.type === "error") {
    const mine = msg.id && mySentMessages().find((m) => m.id === msg.id);
    if (mine) {
      mine.status = "failed";
      mine.error = friendlyError(msg.body);
      saveState();
      refreshView();
    } else {
      console.warn("Server error:", msg.body);
    }
    return;
  }

  // ignore broken messages
  if (typeof msg.from !== "string" || typeof msg.body !== "string") return;

  // A frame can also be a message I sent myself (history from another device).
  // Then the chat is the one with the recipient.
  const fromMe = msg.from === me;
  const other = fromMe ? msg.to : msg.from;
  if (typeof other !== "string" || other === me) return;

  // "seq" numbers belong to the recipient, so only messages sent TO me count for sync
  if (!fromMe && msg.to === me) noteSeq(msg.seq);

  if (seenIds.has(msg.id)) {       // duplicate: ignore
    saveState();
    return;
  }
  seenIds.add(msg.id);
  if (fromMe) {
    msg.status = "sent";           // the server has it, so it is stored
    msg.tries = 0;
  }

  if (!chats[other]) chats[other] = [];
  const log = chats[other];
  const newest = log[log.length - 1];
  log.push(msg);
  if (newest && msg.ts < newest.ts) log.sort((a, b) => a.ts - b.ts); // history can arrive late

  // a message from someone else, for a chat that is not open, counts as unread
  if (!fromMe && activeChat !== other) unread[other] = (unread[other] || 0) + 1;

  saveState();
  renderUserList();
  if (activeChat === other) renderMessages();
}

// ================== Encryption (needs chatcrypto.js, see index.html) ==================
// The cipher itself lives in a separate file that defines window.ChatCrypto with:
//   encrypt(plainText, passphrase) -> {body: "<base64 ciphertext>", nonce: "<base64>"}   (may return a Promise)
//   decrypt(body, nonce, passphrase) -> plainText                                         (may return a Promise, throws if the passphrase is wrong)
// Without that file the encryption switch is hidden and everything works unencrypted.
function cryptoAvailable() {
  return !!(window.ChatCrypto && typeof window.ChatCrypto.encrypt === "function");
}

// Turns the ciphertext of an incoming message back into text (or shows why it is locked)
async function decryptIfNeeded(msg) {
  if (!msg.enc) return;
  if (msg.cipher === undefined) msg.cipher = msg.body;
  if (!cryptoAvailable() || !cryptoPass) {
    msg.body = "[encrypted message - enter the passphrase in Settings]";
    msg.locked = true;
    return;
  }
  try {
    msg.body = await window.ChatCrypto.decrypt(msg.cipher, msg.nonce, cryptoPass);
    msg.locked = false;
  } catch (err) {
    msg.body = "[cannot decrypt - wrong passphrase?]";
    msg.locked = true;
  }
}

// After the passphrase is entered or changed: try again on messages that were shown as locked
async function redecryptAll() {
  if (!me) return;
  const locked = Object.values(chats).flat().filter((m) => m.locked && m.cipher !== undefined);
  if (locked.length === 0) return;
  for (const m of locked) await decryptIfNeeded(m);
  saveState();
  refreshView();
}

// Handles one frame from the server: decode, decrypt, then show it
async function processIncoming(raw) {
  const msg = PROTOCOL.decode(raw);
  if (!msg) return;
  if (msg.type === "history") {
    for (const m of msg.messages) await decryptIfNeeded(m);
  } else if (msg.type === "msg") {
    await decryptIfNeeded(msg);
  }
  handleIncoming(msg);
}

// Frames are handled one after the other, in the order they arrived
function enqueueIncoming(raw) {
  inbox = inbox.then(() => processIncoming(raw)).catch((err) => console.warn("Bad frame:", err));
}

// ================== Sending ==================
$("send-btn").addEventListener("click", sendMessage);
// ================== Sending ==================
$("send-btn").addEventListener("click", sendMessage);
// Laptop: Enter sends, Shift+Enter = new line.
// Phone (touch screen): the return key makes a new line; the Send button sends.
const isTouch = window.matchMedia("(pointer: coarse)").matches;
$("message-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !isTouch) { e.preventDefault(); sendMessage(); }
});

// Takes the text from the message box and sends it to the open chat
function sendMessage() {

// Takes the text from the message box and sends it to the open chat
function sendMessage() {
  const input = $("message-input");
  const body = input.value.trim().slice(0, MAX_LEN); // empty messages are ignored
  if (!body || !activeChat) return;

  // The encryption switch is on but there is no passphrase: do not send in plain text by accident
  const wantsCrypto = !FAKE_MODE && cryptoAvailable() && cryptoEnabled;
  if (wantsCrypto && !cryptoPass) {
    openSettings("Enter the shared passphrase to send encrypted messages.");
    return;
  }

  const msg = {
    type: "msg",
    id: makeId(),
    from: me,
    to: activeChat,
    ts: Date.now(),
    body: body,
    status: wantsCrypto ? "queued" : "sending",
    tries: 0,
  };

  seenIds.add(msg.id);
  chats[activeChat].push(msg);
  input.value = "";
  saveState();
  renderMessages();

  if (FAKE_MODE) {
    fakeServer(msg);
  } else if (wantsCrypto) {
    sealThenSend(msg);
  } else {
    sendToServer(msg);
  }
}

// Encrypts the text first (the plain text stays only on this device), then sends the ciphertext
async function sealThenSend(msg) {
  msg.sealing = true;
  try {
    const sealed = await window.ChatCrypto.encrypt(msg.body, cryptoPass);
    msg.enc = true;
    msg.cipher = sealed.body;
    msg.nonce = sealed.nonce;
  } catch (err) {
    msg.sealing = false;
    msg.status = "failed";
    msg.error = "Encryption failed";
    saveState();
    refreshView();
    return;
  }
  msg.sealing = false;
  sendToServer(msg);
}

// Tap on a failed message: try to send it again
function retryMessage(msg) {
  msg.tries = 0;
  msg.status = "queued";
  sendToServer(msg);
}

// ================== Connection (both protocols) ==================
// true when the connection to the server is open
function isOpen() {
  return !!(transport && transport.isOpen());
}

// true when we can send messages: connected and, if logins are used, logged in
function isReady() {
  return isOpen() && (!AUTH_ENABLED || authenticated);
}

// Sends one frame (an object) through the current protocol. Returns false if it could not be sent.
function sendFrame(frame) {
  return !!(isOpen() && transport.send(frame));
}

// Sends the login/register frame and then waits for the server's answer
function sendAuth() {
  setStatus(false, "logging in");
  sendFrame(PROTOCOL.encodeAuth(authMode, makeId(), authSecret));
}

// Called when the connection is usable (right after connecting, or after the login worked)
function becomeReady() {
  authenticated = true;
  setStatus(true, "connected");
  // messages still waiting for an ack when the connection dropped are sent again
  // (the server ignores a repeated id, so this cannot create duplicates)
  mySentMessages()
    .filter((m) => m.status === "sending")
    .forEach((m) => { m.status = "queued"; m.tries = 0; });
  sendSync();    // ask for everything that arrived while we were offline
  flushOutbox(); // send everything that was written while offline
  Object.keys(chats).forEach(requestHistory);
  loadUsers();
}

// Gets the registered users from the server and adds them to the chat list (USERS_ENABLED)
async function loadUsers() {
  if (!USERS_ENABLED) return;
  try {
    const res = await fetch("http://" + serverHost() + "/api/users", { headers: authHeaders() });
    if (res.status === 401 && REST_AUTH) { sessionExpired(); return; }
    let data = await res.json();
    if (data && !Array.isArray(data) && Array.isArray(data.users)) data = data.users;
    if (!Array.isArray(data) || !me) return;
    data.forEach((u) => {
      const name = typeof u === "string" ? u : u && u.username;
      if (typeof name === "string" && name !== me && USERNAME_RE.test(name) && !chats[name]) chats[name] = [];
    });
    Object.keys(chats).forEach(requestHistory);  // the new chats need their history too
    if (!activeChat) renderUserList();
  } catch (err) {
    /* the list is optional: the team list is still there */
  }
}

// GET /api/history?with=<user> (needs the token): the whole conversation, oldest first,
// including what I sent myself. It is handled like a "history" frame from the server.
async function fetchRestHistory(user) {
  try {
    const res = await fetch("http://" + serverHost() + "/api/history?with=" + encodeURIComponent(user),
                            { headers: authHeaders() });
    if (res.status === 401) { sessionExpired(); return; }
    const data = await res.json();
    if (Array.isArray(data) && me) enqueueIncoming({ type: "history", from: "server", to: me, body: data });
  } catch (err) {
    historyAsked.delete(user);  // try again on the next connection
  }
}

// Asks the server for the stored conversation with one user (once per connection)
function requestHistory(user) {
  if (REST_AUTH && !FAKE_MODE) {
    if (!isReady() || historyAsked.has(user)) return;
    historyAsked.add(user);
    fetchRestHistory(user);
    return;
  }
  if (!HISTORY_ENABLED || !isReady() || historyAsked.has(user)) return;
  historyAsked.add(user);
  if (!sendFrame(PROTOCOL.encodeHistory(user))) historyAsked.delete(user);
}

// Opens the connection with the chosen protocol and keeps trying again whenever it is lost
function connectToServer() {
  if (!me) return; // logged out in the meantime
  setStatus(false, "connecting");

  const t = transportName === "http" ? makeHttpTransport() : makeWsTransport();
  transport = t;

  const started = t.start({
    // the connection is open: log in first (if used), then everything else
    onOpen() {
      if (t !== transport) return; // an old connection (after logout or a protocol switch): ignore
      retryDelay = 1000;
      authenticated = false;
      historyAsked.clear();
      if (AUTH_ENABLED) sendAuth();
      else becomeReady();
    },
    // a frame arrived
    onFrame(raw) {
      if (t !== transport) return;
      enqueueIncoming(raw);
    },
    // connection lost or could not be made: try again, waiting longer each time
    onClose() {
      if (t !== transport) return;
      t.close();
      setStatus(false, "reconnecting");
      reconnectTimer = setTimeout(connectToServer, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 10000);
    },
  });
  if (started === false) transport = null; // bad address: nothing to retry
}

// Switches between Protocol A (WebSocket) and Protocol B (HTTP + SSE) while the app is running
function switchTransport(name) {
  if (name !== "ws" && name !== "http") return;
  transportName = name;
  storeSet("transport", name);
  if (!me || FAKE_MODE) return;
  clearTimeout(reconnectTimer);
  const old = transport;
  transport = null;
  if (old) old.close();
  retryDelay = 1000;
  connectToServer();
}

// Address of the server: this page's host + port 8000, or the one in  ?server=192.168.1.23:8000
function serverHost() {
  const custom = new URLSearchParams(location.search).get("server");
  return custom || (location.hostname || "localhost") + ":" + SERVER_PORT;
}

// ----- Protocol A: one WebSocket, frames are JSON text -----
function makeWsTransport() {
  let socket = null;
  let closed = false;
  return {
    start(h) {
      const url = "ws://" + serverHost() + "/ws" + (USERNAME_IN_URL ? "/" + encodeURIComponent(me) : "");
      try {
        socket = new WebSocket(url);
      } catch (err) {
        setStatus(false, "bad server address");
        return false;
      }
      ws = socket;
      socket.onopen = () => { if (!closed) h.onOpen(); };
      socket.onmessage = (event) => {
        if (closed) return;
        let raw;
        try {
          raw = JSON.parse(event.data);
        } catch (err) {
          return; // not JSON: ignore
        }
        h.onFrame(raw);
      };
      socket.onclose = () => { if (!closed) h.onClose(); };
      return true;
    },
    isOpen() {
      return !closed && socket && socket.readyState === WebSocket.OPEN;
    },
    send(frame) {
      try {
        socket.send(JSON.stringify(frame));
        return true;
      } catch (err) {
        return false;
      }
    },
    close() {
      closed = true;
      if (socket) {
        try { socket.close(); } catch (err) { /* already closed */ }
      }
    },
  };
}

// ----- Protocol B: HTTP requests to send, a Server-Sent Events stream to receive -----
//   POST /api/register, /api/login, /api/send   (body: the JSON frame, answer: ack or error)
//   GET  /api/stream?user=..&last_seq=..        (SSE: stored messages newer than last_seq, then live ones)
//   GET  /api/history?user=..&with=..           (the stored conversation)
// The server must allow requests from the page's address (CORS) when the page is not served by it.
function makeHttpTransport() {
  const base = "http://" + serverHost();
  let closed = false;
  let handlers = null;
  let stream = null;
  let opened = false;  // onOpen is reported once, when the stream first opens
  let fresh = true;    // the stream just opened with lastSeq, so the first sync is already covered

  // a request failed because the network or the server is gone
  function lost() {
    if (closed) return;
    closed = true;
    handlers.onClose();
  }

  // POST one frame; the answer (ack or error) is handled like a frame from a WebSocket
  async function post(path, frame) {
    try {
      const res = await fetch(base + path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(frame),
      });
      let data = null;
      try { data = await res.json(); } catch (err) { data = null; }
      if (closed) return;
      // the server's error reply may not name the message (no id): it is the answer to this POST
      if (data && data.type === "error" && !data.id && frame.id) data.id = frame.id;
      if (data && typeof data === "object") handlers.onFrame(data);
      else if (!res.ok) handlers.onFrame({ type: "error", id: frame.id, body: "HTTP " + res.status });
    } catch (err) {
      lost();
    }
  }

  // GET the stored conversation with one user
  async function getHistory(user) {
    try {
      const res = await fetch(base + "/api/history?user=" + encodeURIComponent(me) + "&with=" + encodeURIComponent(user));
      const data = await res.json();
      if (!closed) handlers.onFrame({ type: "history", from: "server", to: me, body: data.body !== undefined ? data.body : data });
    } catch (err) {
      /* history is optional: the chat still works without it */
    }
  }

  // (Re)opens the SSE stream; the server first sends every message newer than lastSeq
  function openStream(seq) {
    if (stream) stream.close();
    stream = new EventSource(base + "/api/stream?user=" + encodeURIComponent(me) + "&last_seq=" + (seq || 0));
    stream.onopen = () => {
      if (closed || opened) return;
      opened = true;
      handlers.onOpen();
    };
    stream.onmessage = (event) => {
      if (closed) return;
      try { handlers.onFrame(JSON.parse(event.data)); } catch (err) { /* not JSON: ignore */ }
    };
    stream.onerror = () => lost();
  }

  return {
    start(h) {
      handlers = h;
      try {
        openStream(lastSeq);  // "connected" is reported when the stream opens (onopen above)
      } catch (err) {
        setStatus(false, "bad server address");
        return false;
      }
      return true;
    },
    isOpen() {
      return !closed;
    },
    send(frame) {
      if (closed) return false;
      if (frame.type === "register" || frame.type === "login") post("/api/" + frame.type, frame);
      else if (frame.type === "msg") post("/api/send", frame);
      else if (frame.type === "sync") {
        // sync = open the stream from this number (the first one is skipped: start() did it)
        if (fresh) fresh = false;
        else openStream(frame.seq);
      }
      else if (frame.type === "history") getHistory(frame.to);
      else return false;
      return true;
    },
    close() {
      closed = true;
      if (stream) {
        stream.close();
        stream = null;
      }
    },
  };
}

// Sends one message now, or keeps it "queued" when there is no connection
function sendToServer(msg) {
  if (msg.sealing) return; // still being encrypted: it is sent when that is done
  if (isReady()) {
    msg.lastTry = Date.now();
    msg.sentPerf = performance.now();
    if (sendFrame(PROTOCOL.encode(msg))) {
      msg.tries = (msg.tries || 0) + 1;
      // with acks the message stays "sending" until the server confirms it ("sent")
      msg.status = SERVER_SENDS_ACKS ? "sending" : "sent";
    } else {
      msg.status = "queued";
    }
  } else {
    msg.status = "queued"; // will be sent when the connection is back
  }
  saveState();
  refreshView();
}

// Sends a sync request: "give me everything newer than lastSeq"
function sendSync() {
  if (!isReady()) return;
  lastSyncAt = Date.now();
  sendFrame(PROTOCOL.encodeSync(lastSeq));
}

// Same, but at most once every 2 seconds (used when a gap in the numbers is found)
function requestSync() {
  if (Date.now() - lastSyncAt > 2000) sendSync();
}

// After (re)connecting: send every message that was waiting
function flushOutbox() {
  mySentMessages()
    .filter((m) => m.status === "queued" && !m.sealing)
    .forEach(sendToServer);
}

// Re-send messages that were not acknowledged (only when the server sends acks).
// After MAX_TRIES tries the message becomes "failed".
setInterval(() => {
  if (FAKE_MODE || !SERVER_SENDS_ACKS || !isReady()) return;
  mySentMessages()
    .filter((m) => m.status === "sending" && Date.now() - (m.lastTry || 0) > RETRY_MS)
    .forEach((m) => {
      if ((m.tries || 0) >= MAX_TRIES) {
        m.status = "failed";
        saveState();
        refreshView();
      } else {
        sendToServer(m);
      }
    });
}, 1000);

// ================== Settings panel ==================
// Opens the panel (an optional note is shown at the top, for example why it opened)
function openSettings(note) {
  renderSettings();
  $("settings-note").textContent = note || "";
  $("settings").classList.remove("hidden");
}

function closeSettings() {
  $("settings").classList.add("hidden");
  redecryptAll();
}

// Fills the panel with the current choices and the measured times
function renderSettings() {
  document.querySelectorAll('input[name="transport"]').forEach((r) => { r.checked = r.value === transportName; });
  $("crypto-box").classList.toggle("hidden", !cryptoAvailable());
  $("crypto-on").checked = cryptoEnabled;
  $("crypto-pass").value = cryptoPass;

  const keys = Object.keys(ackStats);
  if (keys.length === 0) {
    $("stats-text").textContent = "No measurements yet. Send some messages.";
    return;
  }
  const names = { "ws": "WebSocket", "http": "HTTP + SSE", "ws+enc": "WebSocket, encrypted", "http+enc": "HTTP + SSE, encrypted" };
  $("stats-text").textContent = keys.map((k) => {
    const s = ackStats[k];
    return (names[k] || k) + ": average " + (s.total / s.n).toFixed(0) + " ms, min " + s.min.toFixed(0) +
           " ms, max " + s.max.toFixed(0) + " ms (" + s.n + " messages)";
  }).join("\n");
}

// The same numbers for the report: type  chatStats()  in the browser console
window.chatStats = () => JSON.parse(JSON.stringify(ackStats));

$("settings-btn").addEventListener("click", () => openSettings(""));
$("settings-close").addEventListener("click", closeSettings);
$("stats-reset").addEventListener("click", () => {
  Object.keys(ackStats).forEach((k) => delete ackStats[k]);
  renderSettings();
});
document.querySelectorAll('input[name="transport"]').forEach((r) => {
  r.addEventListener("change", () => { if (r.checked) switchTransport(r.value); });
});
$("crypto-on").addEventListener("change", () => {
  cryptoEnabled = $("crypto-on").checked;
  storeSet("crypto", cryptoEnabled ? "1" : "0");
});
$("crypto-pass").addEventListener("input", () => {
  cryptoPass = $("crypto-pass").value;  // only kept in memory
});
$("crypto-pass").addEventListener("change", redecryptAll);

// ================== Fake server (demo only) ==================
// Pretends to be the server: acknowledges the message, then sends an automatic reply
function fakeServer(msg) {
  setTimeout(() => {
    msg.status = "sent";
    saveState();
    if (activeChat === msg.to) renderMessages();
  }, 400);

  setTimeout(() => {
    handleIncoming({
      type: "msg",
      id: makeId(),
      from: msg.to,
      to: me,
      ts: Date.now(),
      body: "Auto-reply from " + msg.to + ": got '" + msg.body + "'",
    });
  }, 1200);
}

// ================== Start ==================
// With logins the password is never saved, so after a reload the person types it again
if (NEEDS_PASSWORD) {
  $("password-input").classList.remove("hidden");
  $("register-btn").classList.remove("hidden");
  $("login-btn").textContent = "Log in";
  $("login-hint").textContent = "Enter your username and password.";
}

// Without logins: if someone was logged in before the page was reloaded, continue where they left off
const savedUser = storeGet("user");
if (savedUser && USERNAME_RE.test(savedUser)) {
  if (NEEDS_PASSWORD) $("username-input").value = savedUser;
  else startSession(savedUser);
}
