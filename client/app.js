// ================== Settings ==================
// FAKE_MODE = true  -> no server needed (demo replies, for testing the screen only)
// FAKE_MODE = false -> connects to Lina's real WebSocket server
const FAKE_MODE = false;

// Port that Lina's server listens on (uvicorn --port 8000)
const SERVER_PORT = 8000;

// Lina's first version does not send "ack" messages yet.
// Change this to true when her server replies with {"type":"ack","id":...}.
// Then unacknowledged messages are re-sent every RETRY_MS until the ack arrives.
const SERVER_SENDS_ACKS = false;
const RETRY_MS = 3000;

// People you can chat with (the server has no user list yet)
const TEAM = ["lina", "amanda", "malak", "nour"];

// ================== State ==================
let me = null;             // my username
let activeChat = null;     // the user whose conversation is open
const chats = {};          // chats["lina"] = [message, ...]  (one log per user)
const seenIds = new Set(); // ids already shown, used to avoid duplicates
let ws = null;             // the WebSocket connection
let retryDelay = 1000;     // wait before reconnecting (doubles up to 10 s)

// ================== Helpers ==================
const $ = (id) => document.getElementById(id);

// Unique message id made by the sender.
// (crypto.randomUUID() is blocked on plain http://192.168.x.x pages, so we build our own.)
function makeId() {
  return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}

function formatTime(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function setStatus(online, text) {
  const el = $("status");
  el.textContent = text;
  el.className = "status " + (online ? "online" : "offline");
}

function mySentMessages() {
  return Object.values(chats).flat().filter((m) => m.from === me);
}

function refreshView() {
  if (activeChat) renderMessages();
  else renderUserList();
}

// ================== Protocol adapter ==================
// ALL message-format code is here. If the server's format changes,
// only encode() and decode() need to be edited.
//
// Our internal message:  {type, id, from, to, ts, body, status}
// Lina's server today:   in  -> {recipient, message}
//                        out -> {sender, recipient, message: {text}}
const PROTOCOL = {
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

  decode(raw) {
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

// ================== Login ==================
$("login-btn").addEventListener("click", login);
$("username-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") login();
});

function login() {
  const name = $("username-input").value.trim().toLowerCase();
  if (!/^[a-z0-9_-]{2,20}$/.test(name)) {
    $("login-error").textContent = "Use 2-20 letters, numbers, - or _.";
    return;
  }
  me = name;

  // Create an empty chat log for every other person
  TEAM.filter((u) => u !== me).forEach((u) => (chats[u] = []));

  $("login-screen").classList.add("hidden");
  $("chat-screen").classList.remove("hidden");

  if (FAKE_MODE) {
    setStatus(true, "demo mode");
  } else {
    connectToServer();
  }
  renderUserList();
}

// ================== User list ==================
function renderUserList() {
  const list = $("user-list");
  list.innerHTML = "";

  Object.keys(chats).forEach((user) => {
    const log = chats[user];
    const last = log.length ? log[log.length - 1].body : "No messages yet";

    const item = document.createElement("div");
    item.className = "user-item";

    const name = document.createElement("span");
    name.className = "user-name";
    name.textContent = user;

    const preview = document.createElement("span");
    preview.className = "user-preview";
    preview.textContent = last;

    item.append(name, preview);
    item.addEventListener("click", () => openChat(user));
    list.appendChild(item);
  });
}

// ================== Open / close a conversation ==================
function openChat(user) {
  activeChat = user;
  $("user-list").classList.add("hidden");
  $("chat-view").classList.remove("hidden");
  $("back-btn").classList.remove("hidden");
  $("header-title").textContent = user;
  renderMessages();
  $("message-input").focus();
}

$("back-btn").addEventListener("click", () => {
  activeChat = null;
  $("chat-view").classList.add("hidden");
  $("user-list").classList.remove("hidden");
  $("back-btn").classList.add("hidden");
  $("header-title").textContent = "Chats";
  renderUserList();
});

// ================== Messages ==================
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

    const bubble = document.createElement("div");
    bubble.className = "bubble " + (mine ? "mine" : "theirs");

    const text = document.createElement("div");
    text.textContent = msg.body; // textContent (not innerHTML) so typed HTML is never run

    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = formatTime(msg.ts) + (mine ? "  " + msg.status : "");

    bubble.append(text, meta);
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
      refreshView();
    }
    return;
  }

  if (seenIds.has(msg.id)) return; // duplicate: ignore
  seenIds.add(msg.id);

  const other = msg.from;
  if (!chats[other]) chats[other] = [];
  chats[other].push(msg);

  renderUserList();
  if (activeChat === other) renderMessages();
}

// ================== Sending ==================
$("send-btn").addEventListener("click", sendMessage);
$("message-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") sendMessage();
});

function sendMessage() {
  const input = $("message-input");
  const body = input.value.trim();
  if (!body || !activeChat) return;

  const msg = {
    type: "msg",
    id: makeId(),
    from: me,
    to: activeChat,
    ts: Date.now(),
    body: body,
    status: "sending",
  };

  seenIds.add(msg.id);
  chats[activeChat].push(msg);
  input.value = "";
  renderMessages();

  if (FAKE_MODE) {
    fakeServer(msg);
  } else {
    sendToServer(msg);
  }
}

// ================== Real server (WebSocket) ==================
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

function connectToServer() {
  setStatus(false, "connecting");
  ws = new WebSocket(serverUrl());

  ws.onopen = () => {
    retryDelay = 1000;
    setStatus(true, "connected");
    flushOutbox(); // send everything that was written while offline
    // later, once the server supports it: send {type:"sync", since: lastSeq} here
  };

  ws.onmessage = (event) => {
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
  ws.onclose = () => {
    setStatus(false, "reconnecting");
    setTimeout(connectToServer, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 10000);
  };
}

function sendToServer(msg) {
  if (isOpen()) {
    msg.lastTry = Date.now();
    ws.send(JSON.stringify(PROTOCOL.encode(msg)));
    // without acks we can only say "sent"; with acks we wait for "delivered"
    msg.status = SERVER_SENDS_ACKS ? "sending" : "sent";
  } else {
    msg.status = "queued"; // will be sent when the connection is back
  }
  refreshView();
}

function flushOutbox() {
  mySentMessages()
    .filter((m) => m.status === "queued")
    .forEach(sendToServer);
}

// Re-send messages that were not acknowledged (only when the server sends acks)
setInterval(() => {
  if (FAKE_MODE || !SERVER_SENDS_ACKS || !isOpen()) return;
  mySentMessages()
    .filter((m) => m.status === "sending" && Date.now() - m.lastTry > RETRY_MS)
    .forEach(sendToServer);
}, 1000);

// ================== Fake server (demo only) ==================
function fakeServer(msg) {
  setTimeout(() => {
    msg.status = "delivered";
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
