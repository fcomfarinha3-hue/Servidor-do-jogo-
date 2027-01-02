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
  const pc = Array.isArray(p.pc) ? p.pc.slice(0, 6).map(x => num(x, 0, 10)) : [0, 0, 0, 0, 0, 0];
  return { x: num(p.x, 0, 7000), y: num(p.y, 0, 7000), n: str(p.n, 16), id: str(p.id, 8), lv: num(p.lv, 1, 999, 1), k: num(p.k, 0, 4), pv: num(p.pv, 0, 1, 0), pt: str(p.pt, 10).replace(/[^A-Za-z0-9]/g, ""), pc };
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
// Até 4 ADMs: ADM_CODE pode ter até 3 códigos separados por vírgula (ex.: codigoA,codigoB,codigoC).
// Cada código vale para UM ADM por vez. Quem não tem código não vira ADM.
const ADM_CODES = String(process.env.ADM_CODE || "").split(",").map(x => x.trim()).filter(Boolean).slice(0, 4);
const admPorCodigo = new Map(); // índice do código -> socket.id
const igual = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
function aplicarAdm(s, p) {
  s.data.pid = p.id; s.data.pn = p.n;
  p.adm = s.data.adm ? 1 : 0;
  p.ti = (s.data.deus || ehCamp(p.id)) ? 1 : 0;
  if (!s.data.adm && /adm/i.test(p.n || "")) p.n = "Jogador"; // o nome ADM é reservado
  return p;
}
// ===== BANIMENTOS (só o ADM cria/remove). Guardados em bans.json (se o disco permitir) =====
const ARQ_BANS = path.join(__dirname, "bans.json");
let bans = []; // { id, n, ip, ate (ms, 0 = permanente), m }
try { bans = JSON.parse(fs.readFileSync(ARQ_BANS, "utf8")).filter(b => b && typeof b === "object"); } catch (e) { bans = []; }
const salvarBans = () => { try { fs.writeFileSync(ARQ_BANS, JSON.stringify(bans)); } catch (e) {} };
const limparBans = () => { const a = Date.now(); const n = bans.length; bans = bans.filter(b => !b.ate || b.ate > a); if (bans.length !== n) salvarBans(); };
const ipDe = s => String((s.handshake.headers["x-forwarded-for"] || s.handshake.address || "")).split(",")[0].trim();
const minusc = x => String(x || "").trim().toLowerCase();
function banDe(id, nome, ip) {
  limparBans();
  return bans.find(b => (b.id && id && b.id === id) || (b.ip && ip && b.ip === ip) || (b.n && nome && minusc(b.n) === minusc(nome))) || null;
}
function expulsarSeBanido(s, id, nome) {
  const b = banDe(id, nome, ipDe(s));
  if (!b || s.data.adm) return false;
  s.emit("banido", { ate: b.ate || 0, m: b.m || "" });
  setTimeout(() => { try { s.disconnect(true); } catch (e) {} }, 150);
  return true;
}
// ===== TORNEIO 2v2 (o servidor decide quem venceu) + campeões "Deus do PvP" =====
const ARQ_CAMP = path.join(__dirname, "campeoes.json");
let campeoes = [];
try { campeoes = JSON.parse(fs.readFileSync(ARQ_CAMP, "utf8")).filter(Boolean); } catch (e) { campeoes = []; }
const salvarCamp = () => { try { fs.writeFileSync(ARQ_CAMP, JSON.stringify(campeoes)); } catch (e) {} };
const ehCamp = id => !!id && campeoes.some(c => c.id === id);
const TN = { estado: "fechado", fila: [], restantes: [], atual: null, timer: null, num: 0 };
const tEmit = d => io.to("mundo").emit("evento", { t: "torneio", d, peer: "server" });
const tEstado = () => ({ k: "estado", estado: TN.estado, fila: TN.fila.map(f => ({ id: f.id, n: f.n })), camp: campeoes.map(c => ({ id: c.id, n: c.n, pc: c.pc, k: c.k })) });
const vivoSock = f => !!io.sockets.sockets.get(f.sid);
function tResetar() { clearTimeout(TN.timer); TN.estado = "fechado"; TN.fila = []; TN.restantes = []; TN.atual = null; TN.num = 0; }
function tPartida() {
  if (TN.restantes.length <= 1) return tFim(TN.restantes[0] || []);
  const a = TN.restantes.shift(), b = TN.restantes.shift();
  const todos = [...a, ...b];
  TN.atual = { a, b, vivos: new Set(todos.map(x => x.sid)), final: TN.restantes.length === 0 };
  tEmit({ k: "partida", a: a.map(x => x.id), b: b.map(x => x.id), final: TN.atual.final, n: ++TN.num });
  TN.timer = setTimeout(tTempo, 200000);
}
function tLado(l) { return TN.atual[l].some(x => TN.atual.vivos.has(x.sid)); }
function tEncerrar(lado) {
  clearTimeout(TN.timer);
  const venc = TN.atual[lado];
  TN.restantes.push(venc);
  tEmit({ k: "resultado", venceu: venc.map(x => x.id) });
  TN.atual = null;
  setTimeout(tPartida, 9000);
}
function tCheca() { if (!TN.atual) return; const A = tLado("a"), B = tLado("b"); if (A && B) return; tEncerrar(A ? "a" : "b"); }
function tTempo() { if (!TN.atual) return; const n = l => TN.atual[l].filter(x => TN.atual.vivos.has(x.sid)).length, a = n("a"), b = n("b"); tEncerrar(a > b ? "a" : b > a ? "b" : (Math.random() < .5 ? "a" : "b")); }
function tFim(venc) {
  TN.estado = "fim";
  for (const w of venc) {
    if (!ehCamp(w.id)) campeoes.push({ id: w.id, n: w.n, pc: w.pc, k: w.k });
    const so = io.sockets.sockets.get(w.sid); if (so) so.data.deus = true;
  }
  if (campeoes.length > 30) campeoes = campeoes.slice(-30);
  salvarCamp();
  tEmit({ k: "fim", vencedores: venc.map(x => x.id) });
  tEmit({ k: "premio", ids: venc.map(x => x.id) });
  const sala = salas.get("mundo"); if (sala) { for (const w of venc) { const pr = sala.get(w.sid); if (pr) pr.ti = 1; } enviarPeers("mundo"); }
  setTimeout(() => { tResetar(); tEmit(tEstado()); }, 20000);
}
function tIniciar(teste) {
  const f = TN.fila.filter(vivoSock);
  let times = [];
  if (teste) { if (f.length < 2) return "Precisa de 2 jogadores na fila."; times = [[f[0]], [f[1]]]; }
  else {
    if (f.length < 4) return "Precisa de pelo menos 4 jogadores (2 duplas). Use o modo teste (1 contra 1) com 2 jogadores.";
    const e = f.slice().sort(() => Math.random() - .5);
    for (let i = 0; i + 1 < e.length; i += 2) times.push([e[i], e[i + 1]]);
  }
  TN.restantes = times; TN.estado = "luta"; TN.num = 0;
  tEmit(tEstado()); tPartida();
  return "";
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
    if (expulsarSeBanido(s, limparPresenca({ n: info && info.n, id: info && info.id }).id, info && info.n)) return;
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
    const pp = limparPresenca(p);
    if (expulsarSeBanido(s, pp.id, pp.n)) return;
    m.set(s.id, aplicarAdm(s, pp)); enviarPeers(s.data.sala);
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
    if (!ADM_CODES.length) return r({ ok: false, m: "O ADM não está configurado no servidor (falta ADM_CODE no Render)." });
    const idx = (typeof code === "string" && code.length <= 64) ? ADM_CODES.findIndex(c => igual(code, c)) : -1;
    if (idx < 0) {
      s.data.admFalhas = (s.data.admFalhas || 0) + 1;
      if (s.data.admFalhas >= 5) { s.data.admBloq = agora + 60000; s.data.admFalhas = 0; }
      return r({ ok: false, m: "Código inválido." });
    }
    const dono = admPorCodigo.get(idx);
    if (dono && dono !== s.id && io.sockets.sockets.get(dono)) return r({ ok: false, m: "Esse código já está em uso por outro ADM online." });
    admPorCodigo.set(idx, s.id); s.data.adm = true; s.data.admIdx = idx;
    const sala = s.data.sala, m = sala && salas.get(sala);
    if (m && m.get(s.id)) { m.get(s.id).adm = 1; enviarPeers(sala); }
    r({ ok: true });
  });
  const tAck = cb => (typeof cb === "function" ? cb : () => {});
  s.on("t_estado", (d, cb) => tAck(cb)(tEstado()));
  s.on("t_fila", (d, cb) => {
    const r = tAck(cb);
    if (TN.estado !== "inscricoes") return r({ ok: false, m: "As inscrições não estão abertas." });
    TN.fila = TN.fila.filter(f => f.sid !== s.id);
    if (d && d.entrar) {
      const pp = limparPresenca({ n: s.data.pn, id: s.data.pid, pc: d && d.pc, k: d && d.k });
      if (!pp.id) return r({ ok: false, m: "Entre no mundo primeiro." });
      TN.fila.push({ sid: s.id, id: pp.id, n: pp.n, pc: pp.pc, k: pp.k });
    }
    tEmit(tEstado()); r({ ok: true });
  });
  s.on("t_morri", () => { if (TN.atual && TN.atual.vivos.has(s.id)) { TN.atual.vivos.delete(s.id); tCheca(); } });
  s.on("t_abrir", (d, cb) => { const r = tAck(cb); if (!s.data.adm) return r({ ok: false, m: "Só o ADM." }); tResetar(); TN.estado = "inscricoes"; tEmit(tEstado()); r({ ok: true }); });
  s.on("t_cancelar", (d, cb) => { const r = tAck(cb); if (!s.data.adm) return r({ ok: false, m: "Só o ADM." }); tResetar(); tEmit({ k: "cancelado" }); tEmit(tEstado()); r({ ok: true }); });
  s.on("t_iniciar", (d, cb) => { const r = tAck(cb); if (!s.data.adm) return r({ ok: false, m: "Só o ADM." }); if (TN.estado !== "inscricoes") return r({ ok: false, m: "Abra as inscrições primeiro." }); const e = tIniciar(!!(d && d.teste)); r(e ? { ok: false, m: e } : { ok: true }); });
  s.on("t_limpar", (d, cb) => { const r = tAck(cb); if (!s.data.adm) return r({ ok: false, m: "Só o ADM." }); campeoes = []; salvarCamp(); tEmit(tEstado()); r({ ok: true }); });
  const soAdm = cb => { if (!s.data.adm) { if (typeof cb === "function") cb({ ok: false, m: "Só o ADM pode fazer isso." }); return false; } return true; };
  // Teleporte de jogadores (só ADM). Só o servidor manda o comando "admtp"; clientes não conseguem forjar esse evento.
  s.on("adm_tp", (d, cb) => {
    const r = typeof cb === "function" ? cb : () => {};
    if (!soAdm(cb)) return;
    const sala = salas.get("mundo");
    if (!sala) return r({ ok: false, m: "Sem jogadores online." });
    const eu = sala.get(s.id);
    const cl = v2 => Math.max(0, Math.min(7000, Math.round(Number(v2) || 0)));
    const mandar = (sid, pr, x, y) => { const so = io.sockets.sockets.get(sid); if (so && so.id !== s.id) so.emit("evento", { t: "admtp", d: { id: pr.id, x, y }, peer: "server" }); };
    const modo = String((d && d.modo) || "");
    if (modo === "todos") {
      let n = 0;
      for (const [sid, pr] of sala) { if (sid === s.id) continue; mandar(sid, pr, cl(d.x), cl(d.y)); n++; }
      return r({ ok: true, m: n + " jogador(es) teleportado(s)." });
    }
    const idp = String((d && d.id) || "").slice(0, 8);
    let alvo = null;
    for (const [sid, pr] of sala) if (pr.id === idp && sid !== s.id) { alvo = { sid, pr }; break; }
    if (!alvo) return r({ ok: false, m: "Jogador não encontrado (saiu do jogo?)." });
    if (modo === "ir") return r({ ok: true, x: alvo.pr.x, y: alvo.pr.y, m: "Indo até " + alvo.pr.n });
    if (modo === "trazer") {
      if (!eu) return r({ ok: false, m: "Sua posição ainda não chegou ao servidor. Ande um pouco e tente de novo." });
      mandar(alvo.sid, alvo.pr, cl(eu.x), cl(eu.y + 24));
      return r({ ok: true, m: alvo.pr.n + " foi trazido até você." });
    }
    if (modo === "xy") { mandar(alvo.sid, alvo.pr, cl(d.x), cl(d.y)); return r({ ok: true, m: alvo.pr.n + " foi teleportado." }); }
    r({ ok: false, m: "Modo inválido." });
  });
  // Dar níveis a um jogador escolhido (só ADM). O comando "admlv" só sai do servidor.
  s.on("adm_lv", (d, cb) => {
    const r = typeof cb === "function" ? cb : () => {};
    if (!soAdm(cb)) return;
    const sala = salas.get("mundo");
    if (!sala) return r({ ok: false, m: "Sem jogadores online." });
    const qtd = Math.max(1, Math.min(50, Math.round(Number(d && d.q) || 0)));
    const idp = String((d && d.id) || "").slice(0, 8);
    for (const [sid, pr] of sala) {
      if (pr.id !== idp) continue;
      const so = io.sockets.sockets.get(sid);
      if (!so) break;
      so.emit("evento", { t: "admlv", d: { id: pr.id, q: qtd }, peer: "server" });
      return r({ ok: true, m: pr.n + " recebeu +" + qtd + " nível(is)." });
    }
    r({ ok: false, m: "Jogador não encontrado (saiu do jogo?)." });
  });
  s.on("ban", (d, cb) => {
    const r = typeof cb === "function" ? cb : () => {};
    if (!soAdm(cb)) return;
    const nome = String((d && d.nome) || "").trim().slice(0, 16);
    const min = Math.max(0, Math.min(525600 * 5, Math.round(Number(d && d.min) || 0)));
    const motivo = String((d && d.motivo) || "").slice(0, 60);
    if (!nome) return r({ ok: false, m: "Digite o nome do jogador." });
    if (/adm/i.test(nome)) return r({ ok: false, m: "Não dá pra banir o ADM." });
    const ate = min ? Date.now() + min * 60000 : 0;
    let achou = 0;
    for (const [, sala] of salas) for (const [pid, pr] of sala) {
      if (minusc(pr.n) === minusc(nome)) {
        const alvo = io.sockets.sockets.get(pid);
        if (alvo && alvo.id !== s.id) { bans.push({ id: pr.id || "", n: pr.n, ip: ipDe(alvo), ate, m: motivo }); achou++; alvo.emit("banido", { ate, m: motivo }); setTimeout(() => { try { alvo.disconnect(true); } catch (e) {} }, 150); }
      }
    }
    if (!achou) bans.push({ id: "", n: nome, ip: "", ate, m: motivo }); // offline: bloqueia pelo nome
    salvarBans();
    r({ ok: true, m: achou ? "Banido e expulso agora." : "Jogador offline: bloqueado pelo nome." });
  });
  s.on("unban", (d, cb) => {
    const r = typeof cb === "function" ? cb : () => {};
    if (!soAdm(cb)) return;
    const k = Number(d && d.i);
    if (Number.isInteger(k) && k >= 0 && k < bans.length) { bans.splice(k, 1); salvarBans(); r({ ok: true }); } else r({ ok: false, m: "Ban não encontrado." });
  });
  s.on("bans", (d, cb) => {
    const r = typeof cb === "function" ? cb : () => {};
    if (!soAdm(cb)) return;
    limparBans();
    r({ ok: true, lista: bans.map((b, i) => ({ i, n: b.n, ate: b.ate, m: b.m })) });
  });
  s.on("disconnect", () => { TN.fila = TN.fila.filter(f => f.sid !== s.id); if (TN.atual && TN.atual.vivos.has(s.id)) { TN.atual.vivos.delete(s.id); tCheca(); } for (const [k, sid] of admPorCodigo) if (sid === s.id) admPorCodigo.delete(k); sair(s); });
});

servidor.listen(PORT, () => console.log("Reinos Online na porta " + PORT));
