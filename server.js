// Metrix Voice - proximity voice chat prototype for Metrix SMP
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");

const PORT = process.env.PORT || 3000;
const ROOM_PASSWORD = process.env.ROOM_PASSWORD;
const MC_KEY = process.env.MC_KEY;
const FULL = 5;   // blocks: full volume up to here
const MAX = 30;   // blocks: silent from here
if (!ROOM_PASSWORD || !MC_KEY) { console.error("Set ROOM_PASSWORD and MC_KEY"); process.exit(1); }

const page = fs.readFileSync(path.join(__dirname, "index.html"));
const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(page);
});

const users = new Map();     // id -> { ws, name, pos }
const pending = new Map();   // requestId -> { userId, kind }
let mc = null;               // the Minecraft connection (the host)

const send = (ws, msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));
const status = () => users.forEach(u => send(u.ws, { type: "status", minecraft: !!mc }));

function volume(a, b) {
  if (mc && b.muted) return 0; // muted from the tablet inside Minecraft
  if (!mc) return 1; // test mode: Minecraft not connected, everyone hears everyone
  if (!a.pos || !b.pos || a.pos.dim !== b.pos.dim) return 0;
  const d = Math.hypot(a.pos.x - b.pos.x, a.pos.y - b.pos.y, a.pos.z - b.pos.z);
  return Math.max(0, Math.min(1, (MAX - d) / (MAX - FULL)));
}

function command(line, userId, kind) {
  const requestId = crypto.randomUUID();
  pending.set(requestId, { userId, kind });
  send(mc, {
    header: { version: 1, requestId, messagePurpose: "commandRequest", messageType: "commandRequest" },
    body: { version: 1, origin: { type: "player" }, commandLine: line },
  });
}

function onMinecraft(raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch { return; }
  const request = pending.get(msg.header?.requestId);
  if (!request) return;
  pending.delete(msg.header.requestId);
  const user = users.get(request.userId);
  if (!user) return;
  if (request.kind === "muted") {
    // the player only matches when they have the mute tag
    user.muted = msg.body?.statusCode === 0 && String(msg.body?.details || msg.body?.statusMessage || "").includes("uniqueId");
    return;
  }
  user.pos = null;
  const text = String(msg.body?.details || msg.body?.statusMessage || "");
  const start = text.indexOf("[");
  if (start < 0) return;
  try {
    const t = JSON.parse(text.slice(start, text.lastIndexOf("]") + 1))[0];
    user.pos = { ...t.position, dim: t.dimension };
  } catch (e) { console.log("Unreadable querytarget answer:", text.slice(0, 200)); }
}

// ask Minecraft where everybody is, then tell each browser how loud the others are
setInterval(() => {
  if (mc) {
    pending.clear();
    users.forEach((u, id) => {
      command(`querytarget @a[name="${u.name}"]`, id, "position");
      command(`querytarget @a[name="${u.name}",tag=mx_muted]`, id, "muted");
    });
  }
  users.forEach((me, myId) => {
    const volumes = {};
    users.forEach((other, id) => { if (id !== myId) volumes[id] = volume(me, other); });
    send(me.ws, { type: "volumes", volumes, found: !mc || !!me.pos });
  });
}, 500);

const voiceWss = new WebSocketServer({ noServer: true, maxPayload: 100000 });
const mcWss = new WebSocketServer({ noServer: true });

voiceWss.on("connection", ws => {
  const id = crypto.randomUUID();
  ws.on("message", raw => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (m.type === "join" && !users.has(id)) {
      const name = String(m.name || "").trim();
      if (m.password !== ROOM_PASSWORD) return send(ws, { type: "error", text: "Wrong password" });
      if (!/^[^"\\\n]{1,32}$/.test(name)) return send(ws, { type: "error", text: "Invalid name" });
      const peers = [...users].map(([pid, u]) => ({ id: pid, name: u.name }));
      users.set(id, { ws, name, pos: null, muted: false });
      send(ws, { type: "joined", peers });
      status();
    } else if (m.type === "signal" && users.has(id) && users.has(m.to)) {
      send(users.get(m.to).ws, { type: "signal", from: id, name: users.get(id).name, data: m.data });
    }
  });
  ws.on("close", () => {
    if (users.delete(id)) users.forEach(u => send(u.ws, { type: "left", id }));
  });
});

mcWss.on("connection", ws => {
  console.log("Minecraft connected");
  mc = ws; status();
  ws.on("message", onMinecraft);
  ws.on("close", () => { if (mc === ws) { mc = null; status(); } console.log("Minecraft disconnected"); });
});

server.on("upgrade", (req, socket, head) => {
  const url = req.url.split("?")[0];
  const target = url === "/voice" ? voiceWss : url === `/mc/${MC_KEY}` ? mcWss : null;
  if (!target) return socket.destroy();
  target.handleUpgrade(req, socket, head, ws => target.emit("connection", ws));
});

// keeps idle connections open behind the hosting proxy
setInterval(() => voiceWss.clients.forEach(ws => ws.ping()), 25000);

server.listen(PORT, () => console.log("Metrix Voice on port " + PORT));
