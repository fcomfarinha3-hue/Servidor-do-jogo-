// Servidor do Reinos Online (Socket.IO). Salas separadas, presença, chat e troca de itens.
const http = require("http");
const { Server } = require("socket.io");

const PORT = process.env.PORT || 3000;
const MAX_POR_SALA = 300;
const salas = new Map(); // nome -> Map(socketId -> presença)

const servidor = http.createServer((req, res) => {
  // rota de saúde: serve para o Render e para ping de "acordar" o servidor
  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Reinos Online: servidor ativo\n");
});
const io = new Server(servidor, { cors: { origin: "*" }, maxHttpBufferSize: 1e5 });

const str = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f-\u009f<>]/g, "").slice(0, n);
const num = (v, a, b, d = 0) => { v = Number(v); return Number.isFinite(v) ? Math.max(a, Math.min(b, v)) : d; };
const nomeSala = v => String(v || "").toLowerCase().replace(/[^a-z0-9_.-]/g, "").slice(0, 48) || "servidor-1";

function limparPresenca(p) {
  p = p && typeof p === "object" ? p : {};
  const pc = Array.isArray(p.pc) ? p.pc.slice(0, 6).map(x => num(x, 0, 8)) : [0, 0, 0, 0, 0, 0];
  return { x: num(p.x, 0, 3200), y: num(p.y, 0, 3200), n: str(p.n, 16), id: str(p.id, 8), lv: num(p.lv, 1, 999, 1), k: num(p.k, 0, 3), pc };
}
function limparItem(d) {
  if (!d || typeof d !== "object") return null;
  if (d.tp === "mat") return { tp: "mat", k: str(d.k, 20), q: 1 };
  if (d.tp === "gear") return { tp: "gear", p: str(d.p, 12), tr: num(d.tr, 1, 8, 1), r: num(d.r, 0, 4) };
  return null;
}
function limparEvento(t, d) {
  d = d && typeof d === "object" ? d : {};
  if (t === "chat") return { n: str(d.n, 16), t: str(d.t, 60), i: str(d.i, 8) };
  if (t === "troca") {
    const k = ["oferta", "aceita", "recusa"].includes(d.k) ? d.k : null;
    if (!k) return null;
    return { k, to: str(d.to, 40), id: str(d.id, 12), de: str(d.de, 16), item: limparItem(d.item) };
  }
  return null;
}

const agenda = new Map(); // sala -> timer (junta várias presenças em um envio)
function enviarPeers(sala) {
  if (agenda.has(sala)) return;
  agenda.set(sala, setTimeout(() => {
    agenda.delete(sala);
    const m = salas.get(sala);
    if (!m) return;
    const lista = Array.from(m, ([peer, presence]) => ({ peer, presence }));
    io.to(sala).emit("peers", lista);
  }, 100));
}
function sair(s) {
  const sala = s.data.sala;
  if (!sala) return;
  const m = salas.get(sala);
  if (m) { m.delete(s.id); if (!m.size) salas.delete(sala); else enviarPeers(sala); }
  s.leave(sala); s.data.sala = null;
}

io.on("connection", s => {
  let janela = Date.now(), cont = 0;
  const limite = () => { const a = Date.now(); if (a - janela > 1000) { janela = a; cont = 0; } return ++cont > 40; };

  s.on("entrar", info => {
    if (limite()) return;
    const sala = "mundo"; // mundo único: todo mundo na mesma sala
    if (s.data.sala) sair(s);
    if (!salas.has(sala)) salas.set(sala, new Map());
    const m = salas.get(sala);
    if (m.size >= MAX_POR_SALA) { s.emit("cheia", { sala }); return; }
    s.data.sala = sala; s.join(sala);
    m.set(s.id, limparPresenca({ n: info && info.n, id: info && info.id }));
    enviarPeers(sala);
  });
  s.on("presence", p => {
    if (limite() || !s.data.sala) return;
    const m = salas.get(s.data.sala); if (!m) return;
    m.set(s.id, limparPresenca(p)); enviarPeers(s.data.sala);
  });
  s.on("evento", msg => {
    if (limite() || !s.data.sala || !msg) return;
    const d = limparEvento(msg.t, msg.d);
    if (!d) return;
    s.to(s.data.sala).emit("evento", { t: msg.t, d, peer: s.id });
  });
  s.on("disconnect", () => sair(s));
});

servidor.listen(PORT, () => console.log("Reinos Online na porta " + PORT));
