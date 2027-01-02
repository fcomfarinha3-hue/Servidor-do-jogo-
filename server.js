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
  return { x: num(p.x, 0, 7000), y: num(p.y, 0, 7000), n: str(p.n, 16), id: str(p.id, 8), lv: num(p.lv, 1, 999, 1), k: num(p.k, 0, 4), pv: num(p.pv, 0, 1, 0), em: num(p.em, 0, 12, 0), pt: str(p.pt, 10).replace(/[^A-Za-z0-9]/g, ""), pc };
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
  { const gg = guildaDe(p.id); p.gt = gg ? gg.tag : ""; p.ge = gg ? gg.emb : -1; }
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
// ===== GUILDAS (criação, convites, baú compartilhado, casa no Bairro das Guildas) =====
const ARQ_G = path.join(__dirname, "guildas.json");
let guildas = [];
try { guildas = JSON.parse(fs.readFileSync(ARQ_G, "utf8")).filter(Boolean); } catch (e) { guildas = []; }
const salvarG = () => { try { fs.writeFileSync(ARQ_G, JSON.stringify(guildas)); } catch (e) {} };
const guildaDe = pid => (pid ? guildas.find(g => g.membros.some(m => m.id === pid)) : null);
const gPub = g => ({ id: g.id, n: g.n, tag: g.tag, emb: g.emb, lider: g.lider, slot: g.slot, ouro: g.ouro, mats: g.mats, membros: g.membros.map(m => ({ id: m.id, n: m.n })) });
const gLista = () => guildas.map(g => ({ id: g.id, n: g.n, tag: g.tag, emb: g.emb, slot: g.slot }));
const convitesG = new Map();
const G_MAX = 6, G_MEMBROS = 20;
const gEmit = d => io.to("mundo").emit("evento", { t: "guilda", d, peer: "server" });
function gAtualizaPres(pid) {
  const sala = salas.get("mundo"); if (!sala) return;
  const gg = guildaDe(pid);
  for (const [, pr] of sala) if (pr.id === pid) { pr.gt = gg ? gg.tag : ""; pr.ge = gg ? gg.emb : -1; }
  enviarPeers("mundo");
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
  // ----- Guildas -----
  const gAck = cb => (typeof cb === "function" ? cb : () => {});
  s.on("g_lista", (d, cb) => gAck(cb)({ ok: true, lista: gLista() }));
  s.on("g_info", (d, cb) => { const g = guildaDe(s.data.pid); gAck(cb)({ ok: true, g: g ? gPub(g) : null }); });
  s.on("g_criar", (d, cb) => {
    const r = gAck(cb), pid = s.data.pid, pn = s.data.pn;
    if (!pid) return r({ ok: false, m: "Entre no mundo primeiro." });
    if (guildaDe(pid)) return r({ ok: false, m: "Você já está em uma guilda." });
    const n = String((d && d.n) || "").trim().replace(/\s+/g, " "), tag = String((d && d.tag) || "").trim().toUpperCase();
    const emb = Math.max(0, Math.min(7, Math.round(Number(d && d.emb) || 0)));
    if (!/^[\p{L}\p{N} ]{3,16}$/u.test(n)) return r({ ok: false, m: "Nome: de 3 a 16 letras ou números." });
    if (!/^[A-Z0-9]{2,4}$/.test(tag)) return r({ ok: false, m: "Sigla: de 2 a 4 letras ou números." });
    if (guildas.some(g => g.n.toLowerCase() === n.toLowerCase() || g.tag === tag)) return r({ ok: false, m: "Já existe uma guilda com esse nome ou sigla." });
    if (guildas.length >= G_MAX) return r({ ok: false, m: "O Bairro das Guildas está cheio (6 guildas)." });
    let slot = 0; while (guildas.some(g => g.slot === slot)) slot++;
    const g = { id: "g" + Date.now().toString(36) + Math.floor(Math.random() * 1000).toString(36), n, tag, emb, lider: pid, slot, ouro: 0, mats: {}, membros: [{ id: pid, n: pn }] };
    guildas.push(g); salvarG(); gAtualizaPres(pid); gEmit({ k: "lista", lista: gLista() });
    r({ ok: true, g: gPub(g) });
  });
  s.on("g_convidar", (d, cb) => {
    const r = gAck(cb), g = guildaDe(s.data.pid);
    if (!g || g.lider !== s.data.pid) return r({ ok: false, m: "Só o líder convida." });
    if (g.membros.length >= G_MEMBROS) return r({ ok: false, m: "A guilda está cheia." });
    const alvoId = String((d && d.id) || "").slice(0, 8), sala = salas.get("mundo");
    if (!sala) return r({ ok: false, m: "Sem jogadores online." });
    for (const [sid, pr] of sala) {
      if (pr.id !== alvoId) continue;
      if (guildaDe(pr.id)) return r({ ok: false, m: pr.n + " já está em uma guilda." });
      const so = io.sockets.sockets.get(sid); if (!so) break;
      convitesG.set(pr.id, { gid: g.id, ate: Date.now() + 90000 });
      so.emit("evento", { t: "guilda", d: { k: "convite", para: pr.id, gid: g.id, gn: g.n, tag: g.tag, emb: g.emb, de: s.data.pn }, peer: "server" });
      return r({ ok: true, m: "Convite enviado para " + pr.n + "." });
    }
    r({ ok: false, m: "Jogador não encontrado." });
  });
  s.on("g_aceitar", (d, cb) => {
    const r = gAck(cb), pid = s.data.pid, cv = convitesG.get(pid);
    if (!pid || !cv || cv.ate < Date.now()) return r({ ok: false, m: "O convite expirou." });
    const g = guildas.find(x => x.id === cv.gid);
    if (!g) return r({ ok: false, m: "A guilda não existe mais." });
    if (guildaDe(pid)) return r({ ok: false, m: "Você já está em uma guilda." });
    if (g.membros.length >= G_MEMBROS) return r({ ok: false, m: "A guilda está cheia." });
    g.membros.push({ id: pid, n: s.data.pn }); convitesG.delete(pid); salvarG(); gAtualizaPres(pid); gEmit({ k: "membros", gid: g.id });
    r({ ok: true, g: gPub(g) });
  });
  const gSair = pid => {
    const g = guildaDe(pid); if (!g) return;
    g.membros = g.membros.filter(m => m.id !== pid);
    if (!g.membros.length) guildas = guildas.filter(x => x !== g);
    else if (g.lider === pid) g.lider = g.membros[0].id;
    salvarG(); gAtualizaPres(pid); gEmit({ k: "lista", lista: gLista() }); gEmit({ k: "membros", gid: g.id });
  };
  s.on("g_sair", (d, cb) => { const r = gAck(cb); if (!guildaDe(s.data.pid)) return r({ ok: false, m: "Você não tem guilda." }); gSair(s.data.pid); r({ ok: true }); });
  s.on("g_expulsar", (d, cb) => {
    const r = gAck(cb), g = guildaDe(s.data.pid), alvo = String((d && d.id) || "").slice(0, 8);
    if (!g || g.lider !== s.data.pid) return r({ ok: false, m: "Só o líder expulsa." });
    if (alvo === s.data.pid || !g.membros.some(m => m.id === alvo)) return r({ ok: false, m: "Membro inválido." });
    gSair(alvo); gEmit({ k: "expulso", para: alvo }); r({ ok: true });
  });
  const matOk = m => { const o = {}; if (!m || typeof m !== "object") return o; let c = 0; for (const k of Object.keys(m)) { if (c++ >= 14) break; if (!/^[a-z0-9_]{1,14}$/.test(k)) continue; const q = Math.max(0, Math.min(99999, Math.round(Number(m[k]) || 0))); if (q) o[k] = q; } return o; };
  s.on("g_bau_dep", (d, cb) => {
    const r = gAck(cb), g = guildaDe(s.data.pid); if (!g) return r({ ok: false, m: "Você não tem guilda." });
    const ouro = Math.max(0, Math.min(9999999, Math.round(Number(d && d.ouro) || 0))), mats = matOk(d && d.mats);
    g.ouro = Math.min(99999999, g.ouro + ouro);
    for (const k of Object.keys(mats)) g.mats[k] = Math.min(999999, (g.mats[k] || 0) + mats[k]);
    salvarG(); r({ ok: true, g: gPub(g) });
  });
  s.on("g_bau_ret", (d, cb) => {
    const r = gAck(cb), g = guildaDe(s.data.pid);
    if (!g || g.lider !== s.data.pid) return r({ ok: false, m: "Só o líder retira do baú." });
    cons
