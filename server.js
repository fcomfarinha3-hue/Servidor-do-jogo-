// Servidor do Reinos Online (Socket.IO). Salas separadas, presença, chat e troca de itens.
const http = require("http");
const { Server } = require("socket.io");

const PORT = process.env.PORT || 3000;
const MAX_POR_SALA = 300;
const salas = new Map(); // nome -> Map(socketId -> presença)

const fs = require("fs");
const path = require("path");
// O servidor também entrega o jogo (index.html) no endereço principal: assim todo mundo abre o MESMO link,
// sem depender de arquivo baixado (que muitos celulares impedem de conectar).
function acharJogo() {
  for (const d of [__dirname, path.join(__dirname, "..")]) {
    const f = path.join(d, "index.html");
    if (fs.existsSync(f)) return f;
  }
  return null;
}
const servidor = http.createServer((req, res) => {
  const u = String(req.url || "/").split("?")[0];
  if (u === "/" || u === "/index.html" || u === "/jogo") {
    const f = acharJogo();
    if (f) {
      fs.readFile(f, (e, data) => {
        if (e) { res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" }); res.end("Erro ao abrir o jogo\n"); return; }
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
        res.end(data);
      });
      return;
    }
  }
  // rota de saúde (e resposta quando não há index.html): serve para o Render e para "acordar" o servidor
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
  return { x: num(p.x, 0, 3200), y: num(p.y, 0, 3200), n: str(p.n, 16), id: str(p.id, 8), lv: num(p.lv, 1, 999, 1), k: num(p.k, 0, 4), pv: num(p.pv, 0, 1, 0), pc };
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
  if (t === "colosso") return { hp: num(d.hp, 0, 100000, 0) };
  if (t === "acao") {
    const o = { k: str(d.k, 10), to: str(d.to, 8), de: str(d.de, 8), n: str(d.n, 16) };
    if (d.d !== undefined) o.d = num(d.d, 0, 100, 0);
    if (d.g !== undefined && typeof d.g === "object" && d.g) o.g = { p: str(d.g.p, 10), t: num(d.g.t, 0, 8, 1), r: num(d.g.r, 0, 6, 0) };
    else if (d.g !== undefined) o.g = num(d.g, 0, 300, 0);
    if (d.m !== undefined) o.m = str(d.m, 12);
    if (d.q !== undefined) o.q = num(d.q, 0, 10, 0);
    if (d.vazio) o.vazio = 1;
    return o;
  }
  if (t === "troca") {
    const k = ["oferta", "aceita", "recusa"].includes(d.k) ? d.k : null;
    if (!k) return null;
    return { k, to: str(d.to, 40), id: str(d.id, 12), de: str(d.de, 16), item: limparItem(d.item) };
  }
  return null;
}

// ===== ADM: um único administrador, confirmado por código secreto (variável de ambiente ADM_CODE no Render) =====
const crypto = require("crypto");
const ADM_CODE = String(process.env.ADM_CODE || "");
let admSock = null;
const igual = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
function aplicarAdm(s, p) {
  p.adm = s.data.adm ? 1 : 0;
  if (!s.data.adm && /adm/i.test(p.n || "")) p.n = "Jogador"; // o nome ADM é reservado
  return p;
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
    m.set(s.id, aplicarAdm(s, limparPresenca({ n: info && info.n, id: info && info.id })));
    enviarPeers(sala);
  });
  s.on("presence", p => {
    if (limite() || !s.data.sala) return;
    const m = salas.get(s.data.sala); if (!m) return;
    m.set(s.id, aplicarAdm(s, limparPresenca(p))); enviarPeers(s.data.sala);
  });
  s.on("evento", msg => {
    if (limite() || !s.data.sala || !msg) return;
    const d = limparEvento(msg.t, msg.d);
    if (!d) return;
    if (msg.t === "chat" && !s.data.adm && /adm/i.test(d.n || "")) d.n = "Jogador";
    s.to(s.data.sala).emit("evento", { t: msg.t, d, peer: s.id });
  });
  s.on("admin", (code, cb) => {
    const r = typeof cb === "function" ? cb : () => {};
    const agora = Date.now();
    if ((s.data.admBloq || 0) > agora) return r({ ok: false, m: "Muitas tentativas. Espere um pouco." });
    if (!ADM_CODE) return r({ ok: false, m: "O ADM não está configurado no servidor (falta ADM_CODE no Render)." });
    if (typeof code !== "string" || code.length > 64 || !igual(code, ADM_CODE)) {
      s.data.admFalhas = (s.data.admFalhas || 0) + 1;
      if (s.data.admFalhas >= 5) { s.data.admBloq = agora + 60000; s.data.admFalhas = 0; }
      return r({ ok: false, m: "Código inválido." });
    }
    if (admSock && admSock !== s.id && io.sockets.sockets.get(admSock)) return r({ ok: false, m: "Já existe um ADM online. Só pode haver um." });
    admSock = s.id; s.data.adm = true;
    const sala = s.data.sala, m = sala && salas.get(sala);
    if (m && m.get(s.id)) { m.get(s.id).adm = 1; enviarPeers(sala); }
    r({ ok: true });
  });
  s.on("disconnect", () => { if (admSock === s.id) admSock = null; sair(s); });
});

servidor.listen(PORT, () => console.log("Reinos Online na porta " + PORT));
