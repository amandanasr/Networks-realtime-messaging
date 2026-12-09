// =====================================================================
//  Team Chat client (Member 2)
//  Sections: settings, state, helpers, saving in the browser, protocol
//  adapter, login/logout, user list, conversation, sending, WebSocket,
//  fake server (demo only).
// =====================================================================

// ================== Settings ==================
// FAKE_MODE = true  -> no server needed (demo replies, for testing the screen only)
// FAKE_MODE = false -> connects to Lina's real WebSocket server
const FAKE_MODE = false;

// Port that Lina's server listens on (uvicorn --port 8000)
const SERVER_PORT = 8000;

// Lina's first version does not send "ack" messages yet.
// Change this to true when her server replies with {"type":"ack","id":...}.
// Then unacknowledged messages are re-sent every RETRY_MS, up to MAX_TRIES times,
// and a message that never gets an ack is marked "failed" (tap it to try again).
const SERVER_SENDS_ACKS = false;
const RETRY_MS = 3000;
const MAX_TRIES = 5;

// Longest message the user can send (also set as maxlength in index.html)
const MAX_LEN = 1000;

// People you can chat with (the server has no user list yet)
const TEAM = ["lina", "amanda", "malak", "nour"];

// Allowed usernames: 2-20 letters, digits, - or _
const USERNAME_RE = /^[a-z0-9_-]{2,20}$/;

// Prefix for everything we save in the browser
const STORAGE_PREFIX = "teamchat:";

// ================== State ==================
let me = null;             // my username
let activeChat = null;     // the user whose conversation is open
const chats = {};          // chats["lina"] = [message, ...]  (one log per user)
const unread = {};         // unread["lina"] = number of new messages not yet read
const seenIds = new Set(); // ids already shown, used to avoid duplicates
let ws = null;             // the current WebSocket connection
let retryDelay = 1000;     // wait before reconnecting (doubles up to 10 s)
let reconnectTimer = null; // the pending "try again" timer

// ================== Helpers ==================
const $ = (id) => document.getElementById(id);

// Unique message id made by the sender.
// (crypto.randomUUID() is blocked on plain http://192.168.x.x pages, so we build our own.)
function makeId() {
  return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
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
  storeSet("data:" + me, JSON.stringify({ chats: chats, unread: unread }));
}

// Empties the in-memory state (used before logging in as someone)
function resetState() {
  Object.keys(chats).forEach((k) => delete chats[k]);
  Object.keys(unread).forEach((k) => delete unread[k]);
  seenIds.clear();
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
  } catch (err) {
    return; // damaged data: start empty
  }
  Object.values(chats).flat().forEach((m) => {
    seenIds.add(m.id);
    // a message that was still waiting for an answer is sent again (same id, so no duplicate)
    if (m.from === me && m.status === "sending") {
      m.status = "queued";
      m.tries = 0;
    }
  });
}

// ================== Protocol adapter ==================
// ALL message-format code is here. If the server's format changes,
// only encode() and decode() need to be edited.
//
// Our internal message:  {type, id, from, to, ts, body, status}
// Lina's server today:   in  -> {recipient, message}
//                        out -> {sender, recipient, message: {text}}
const PROTOCOL = {
  // Turns our message into the JSON object that is sent to the server
  encode(msg) {
    return {
      // fields Lina's server reads today
      recipient: msg.to,
      message: msg.body,
      // fields of the agreed format (her server ignores them for now)
      type: "msg",
      id: msg.id,
      from: msg.from,
      to: msg.to,
      ts: msg.ts,
      body: msg.body,
    };
  },

  // Turns what the server sent into our message (or null if we do not understand it)
  decode(raw) {
    if (!raw || typeof raw !== "object") return null;

    // acknowledgement from the server (agreed format)
    if (raw.type === "ack") return { type: "ack", id: raw.id };

    // message in the agreed format
    if (raw.type === "msg" && raw.body !== undefined) {
      return { type: "msg", id: raw.id, from: raw.from, to: raw.to,
               ts: raw.ts || Date.now(), body: raw.body, seq: raw.seq };
    }

    // message in Lina's current format
    if (raw.sender && raw.message && typeof raw.message.text === "string") {
      return { type: "msg", id: raw.id || makeId(), from: raw.sender, to: raw.recipient,
               ts: Date.now(), body: raw.message.text };
    }

    return null; // unknown message: ignore
  },
};

// ================== Login / logout ==================
$("login-btn").addEventListener("click", login);
$("username-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") login();
});

// Checks the username typed on the login screen, then starts the session
function login() {
  const name = $("username-input").value.trim().toLowerCase();
  if (!USERNAME_RE.test(name)) {
    $("login-error").textContent = "Use 2-20 letters, numbers, - or _.";
    return;
  }
  startSession(name);
}

// Opens the chat screen for a username (also used to restore the last session after a reload)
function startSession(name) {
  resetState();
  me = name;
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
  const old = ws;
  ws = null;               // a closing old socket is ignored from now on
  if (old) old.close();

  storeRemove("user");
  me = null;
  activeChat = null;

  $("chat-screen").classList.add("hidden");
  $("login-screen").classList.remove("hidden");
  $("username-input").value = "";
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
    meta.textContent = formatTime(msg.ts) + (mine ? "  " + msg.status : "") + (failed ? " - tap to retry" : "");

    bubble.append(text, meta);
    if (failed) bubble.addEventListener("click", () => retryMessage(msg));
    box.appendChild(bubble);
  });

  box.scrollTop = box.scrollHeight; // jump to the newest message
}

// Something arrived from the server (or from the fake server)
function handleIncoming(msg) {
  // an acknowledgement for a message I sent
  if (msg.type === "ack") {
    const mine = mySentMessages().find((m) => m.id === msg.id);
    if (mine) {
      mine.status = "delivered";
      saveState();
      refreshView();
    }
    return;
  }

  // ignore broken messages and duplicates
  if (typeof msg.from !== "string" || typeof msg.body !== "string") return;
  if (seenIds.has(msg.id)) return;
  seenIds.add(msg.id);

  const other = msg.from;
  if (!chats[other]) chats[other] = [];
  chats[other].push(msg);

  // a message for a chat that is not open counts as unread
  if (activeChat !== other) unread[other] = (unread[other] || 0) + 1;

  saveState();
  renderUserList();
  if (activeChat === other) renderMessages();
}

// ================== Sending ==================
$("send-btn").addEventListener("click", sendMessage);
$("message-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") sendMessage();
});

// Takes the text from the message box and sends it to the open chat
function sendMessage() {
  const input = $("message-input");
  const body = input.value.trim().slice(0, MAX_LEN); // empty messages are ignored
  if (!body || !activeChat) return;

  const msg = {
    type: "msg",
    id: makeId(),
    from: me,
    to: activeChat,
    ts: Date.now(),
    body: body,
    status: "sending",
    tries: 0,
  };

  seenIds.add(msg.id);
  chats[activeChat].push(msg);
  input.value = "";
  saveState();
  renderMessages();

  if (FAKE_MODE) {
    fakeServer(msg);
  } else {
    sendToServer(msg);
  }
}

// Tap on a failed message: try to send it again
function retryMessage(msg) {
  msg.tries = 0;
  msg.status = "queued";
  sendToServer(msg);
}

// ================== Real server (WebSocket) ==================
// true when the connection to the server is open
function isOpen() {
  return ws && ws.readyState === WebSocket.OPEN;
}

// Address of the server. By default: this page's host + port 8000.
// To use another server open the page like:  index.html?server=192.168.1.23:8000
function serverUrl() {
  const custom = new URLSearchParams(location.search).get("server");
  const host = custom || (location.hostname || "localhost") + ":" + SERVER_PORT;
  return "ws://" + host + "/ws/" + encodeURIComponent(me);
}

// Opens the WebSocket and keeps trying again whenever it is lost
function connectToServer() {
  if (!me) return; // logged out in the meantime
  setStatus(false, "connecting");

  let socket;
  try {
    socket = new WebSocket(serverUrl());
  } catch (err) {
    setStatus(false, "bad server address");
    return;
  }
  ws = socket;

  socket.onopen = () => {
    if (socket !== ws) return;
    retryDelay = 1000;
    setStatus(true, "connected");
    flushOutbox(); // send everything that was written while offline
    // later, once the server supports it: send {type:"sync", since: lastSeq} here
  };

  socket.onmessage = (event) => {
    if (socket !== ws) return;
    let raw;
    try {
      raw = JSON.parse(event.data);
    } catch (err) {
      return; // not JSON: ignore
    }
    const msg = PROTOCOL.decode(raw);
    if (msg) handleIncoming(msg);
  };

  // Connection lost or could not be made: try again, waiting longer each time
  socket.onclose = () => {
    if (socket !== ws) return; // an old socket (after logout): ignore
    setStatus(false, "reconnecting");
    reconnectTimer = setTimeout(connectToServer, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 10000);
  };
}

// Sends one message now, or keeps it "queued" when there is no connection
function sendToServer(msg) {
  if (isOpen()) {
    try {
      ws.send(JSON.stringify(PROTOCOL.encode(msg)));
      msg.lastTry = Date.now();
      msg.tries = (msg.tries || 0) + 1;
      // without acks we can only say "sent"; with acks we wait for "delivered"
      msg.status = SERVER_SENDS_ACKS ? "sending" : "sent";
    } catch (err) {
      msg.status = "queued";
    }
  } else {
    msg.status = "queued"; // will be sent when the connection is back
  }
  saveState();
  refreshView();
}

// After (re)connecting: send every message that was waiting
function flushOutbox() {
  mySentMessages()
    .filter((m) => m.status === "queued")
    .forEach(sendToServer);
}

// Re-send messages that were not acknowledged (only when the server sends acks).
// After MAX_TRIES tries the message becomes "failed".
setInterval(() => {
  if (FAKE_MODE || !SERVER_SENDS_ACKS || !isOpen()) return;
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

// ================== Fake server (demo only) ==================
// Pretends to be the server: acknowledges the message, then sends an automatic reply
function fakeServer(msg) {
  setTimeout(() => {
    msg.status = "delivered";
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
// If someone was logged in before the page was reloaded, continue where they left off
const savedUser = storeGet("user");
if (savedUser && USERNAME_RE.test(savedUser)) startSession(savedUser);
