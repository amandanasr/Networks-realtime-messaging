// ================== Settings ==================
// While the real server is not ready, FAKE_MODE pretends to be the server:
// it "acknowledges" your messages and sends an automatic reply.
// Set it to false when Lina's WebSocket server is running.
const FAKE_MODE = true;

// People you can chat with (later this list will come from the server)
const TEAM = ["lina", "amanda", "malak", "nour"];

// ================== State ==================
let me = null;            // my username
let activeChat = null;    // the user whose conversation is open
const chats = {};         // chats["lina"] = [message, message, ...]  (one log per user)
const seenIds = new Set();// ids already shown, used to avoid duplicates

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

// ================== Login ==================
$("login-btn").addEventListener("click", login);
$("username-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") login();
});

function login() {
  const name = $("username-input").value.trim().toLowerCase();
  if (!name) {
    $("login-error").textContent = "Enter a username to continue.";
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
    setStatus(false, "connecting");
    connectToServer(); // written later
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

// A message arrived (from the server, or from the fake server)
function handleIncoming(msg) {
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

  // Same fields as the message format in the project handoff document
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
    sendToServer(msg); // written later
  }
}

// ================== Fake server (demo only) ==================
function fakeServer(msg) {
  // 1) the server "acknowledges" the message
  setTimeout(() => {
    msg.status = "delivered";
    if (activeChat === msg.to) renderMessages();
  }, 400);

  // 2) the other person "replies"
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

// ================== Real server (to do) ==================
// Next steps, once Lina gives the server address:
//  - connectToServer(): open a WebSocket with  new WebSocket("ws://" + location.host + "/ws")
//  - sendToServer(msg): send JSON.stringify(msg) and keep it in a pending list until an "ack" arrives
//  - on reconnect: send {type: "sync", since: lastSeq} to fetch missed messages
function connectToServer() {
  console.log("TODO: connect with WebSocket");
}

function sendToServer(msg) {
  console.log("TODO: send via WebSocket", msg);
}
