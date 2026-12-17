/* App de Inspeções de SST – ENGIEPREV
   Funciona offline (PWA). Dados locais em IndexedDB, sincronização com Supabase quando configurado. */
'use strict';

/* ===================== utilidades ===================== */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2));
const hojeISO = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const agora = () => new Date().toISOString();
const fmtData = iso => iso ? iso.slice(0, 10).split('-').reverse().join('/') : '—';
const brl = v => (v == null || isNaN(v)) ? '—' : v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.classList.add('ver'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('ver'), ms); }
async function sha256(txt) { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(txt)); return Array.from(new Uint8Array(b)).map(x => x.toString(16).padStart(2, '0')).join(''); }

/* ===================== IndexedDB ===================== */
const DB = {
  db: null,
  abrir() {
    return new Promise((ok, erro) => {
      const r = indexedDB.open('inspecoes-sst', 1);
      r.onupgradeneeded = () => { const d = r.result; ['inspecoes', 'fotos', 'kv'].forEach(n => d.objectStoreNames.contains(n) || d.createObjectStore(n)); };
      r.onsuccess = () => { DB.db = r.result; ok(); };
      r.onerror = () => erro(r.error);
    });
  },
  tx(store, modo, fn) {
    return new Promise((ok, erro) => {
      const t = DB.db.transaction(store, modo); const s = t.objectStore(store); const req = fn(s);
      t.oncomplete = () => ok(req && req.result); t.onerror = () => erro(t.error);
    });
  },
  get: (s, k) => DB.tx(s, 'readonly', st => st.get(k)),
  put: (s, k, v) => DB.tx(s, 'readwrite', st => st.put(v, k)),
  del: (s, k) => DB.tx(s, 'readwrite', st => st.delete(k)),
  all(s) {
    return new Promise((ok, erro) => {
      const out = []; const t = DB.db.transaction(s, 'readonly'); const c = t.objectStore(s).openCursor();
      c.onsuccess = () => { const cur = c.result; if (cur) { out.push(cur.value); cur.continue(); } };
      t.oncomplete = () => ok(out); t.onerror = () => erro(t.error);
    });
  }
};

/* ===================== estado ===================== */
const CFG = window.APP_CONFIG || {};
const MODO_DEMO = !(CFG.supabaseUrl && CFG.supabaseAnonKey);
let sb = null;
const S = {
  sessao: null,          // {usuario, nome, papel, offline}
  geral: null,           // configuração compartilhada (clientes, multas)
  inspecoes: new Map(),
  nrItens: null,
  sincronizando: false,
  ultimoSync: null
};

const GERAL_PADRAO = () => ({
  clientes: [{
    id: 'grandvalle', nome: 'Grand Valle', logo: 'img/logo_grandvalle.png',
    unidades: ['Grand Valle Agrícola', 'Valle Serra', 'Fortaleza 4', 'Fortaleza 5', 'Grand Valle Industrial'],
    locais: ['Campo', 'Casa de Filtro', 'Oficina', 'Almoxarifado', 'Refeitório', 'Escritório', 'Packing House'],
    setores: ['Campo', 'Manutenção', 'Irrigação', 'Logística', 'Administrativo'],
    responsaveis: []
  }],
  multas: { fatorBTN: 1.100184, valorRural: 392.89, referencia: 'Portaria MTE nº 1.131/2025' },
  atualizado_em: '2000-01-01T00:00:00Z'
});

const clienteAtivoId = () => localStorage.getItem('clienteAtivo') || (S.geral.clientes[0] || {}).id;
const clienteAtivo = () => S.geral.clientes.find(c => c.id === clienteAtivoId()) || S.geral.clientes[0];
const clientePorId = id => S.geral.clientes.find(c => c.id === id) || clienteAtivo();

async function salvarGeral(sync = true) {
  S.geral.atualizado_em = agora(); S.geral._pend = true;
  await DB.put('kv', 'geral', S.geral);
  atualizarTopo();
  if (sync) sincronizar();
}
async function salvarInspecao(ins, sync = true) {
  ins.atualizado_em = agora();
  if (ins.status !== 'rascunho') ins._pend = true;
  S.inspecoes.set(ins.id, ins);
  await DB.put('inspecoes', ins.id, ins);
  if (sync && ins.status !== 'rascunho') sincronizar();
}

/* ===================== multas (NR-28) ===================== */
// Anexo I da NR-28 (valores em BTN), faixas de nº de empregados × graus I1..I4 (mín-máx)
const FAIXAS = [[1, 10], [11, 25], [26, 50], [51, 100], [101, 250], [251, 500], [501, 1000], [1001, Infinity]];
const ANEXO_I = {
  S: [[[630, 729], [1129, 1393], [1691, 2091], [2252, 2792]], [[730, 830], [1394, 1664], [2092, 2495], [2793, 3334]], [[831, 936], [1665, 1935], [2496, 2898], [3335, 3876]], [[964, 1104], [1936, 2200], [2899, 3302], [3877, 4418]], [[1105, 1241], [2201, 2471], [3303, 3718], [4419, 4948]], [[1242, 1374], [2472, 2748], [3719, 4121], [4949, 5490]], [[1375, 1507], [2749, 3020], [4122, 4525], [5491, 6033]], [[1508, 1646], [3021, 3284], [4526, 4929], [6034, 6304]]],
  M: [[[378, 428], [676, 839], [1015, 1254], [1350, 1680]], [[429, 498], [840, 1002], [1255, 1500], [1681, 1998]], [[499, 580], [1003, 1166], [1501, 1746], [1999, 2320]], [[581, 662], [1167, 1324], [1747, 1986], [2321, 2648]], [[663, 744], [1325, 1482], [1987, 2225], [2649, 2976]], [[745, 826], [1483, 1646], [2226, 2471], [2977, 3297]], [[827, 906], [1647, 1810], [2472, 2717], [3298, 3618]], [[907, 990], [1811, 1973], [2718, 2957], [3619, 3782]]]
};
function multaAchado(a, nEmp) {
  const nr = a.nr; if (!nr) return null;
  const m = S.geral.multas;
  if (nr.nr === 31) { const v = m.valorRural * Math.max(1, +a.trab_expostos || 1); return { min: v, max: v, base: 'rural' }; }
  if (!nr.grau) return null;
  const n = Math.max(1, +nEmp || 1);
  const fi = FAIXAS.findIndex(f => n >= f[0] && n <= f[1]);
  const par = ANEXO_I[nr.tipo === 'M' ? 'M' : 'S'][fi][nr.grau - 1];
  return { min: par[0] * m.fatorBTN, max: par[1] * m.fatorBTN, base: 'anexoI' };
}
const fmtMulta = r => !r ? '—' : (Math.abs(r.min - r.max) < .01 ? brl(r.min) : brl(r.min) + ' a ' + brl(r.max));

/* ===================== itens das NRs ===================== */
async function carregarNR() {
  if (S.nrItens) return S.nrItens;
  const r = await fetch('nr_itens.json'); const d = await r.json();
  d.forEach(o => o._b = norm(`nr${o.nr} nr-${o.nr} ${o.nr} ${o.item} ${o.codigo} ${o.anexo} ${o.texto}`));
  S.nrItens = d; return d;
}
function buscarNR(q) {
  let toks = norm(q).replace(/nr\s*-?\s*(\d+)/g, 'nr$1').split(/\s+/).filter(Boolean); if (!toks.length) return [];
  const nrTok = toks.find(t => /^nr\d+$/.test(t)); const nrNum = nrTok ? +nrTok.slice(2) : null;
  toks = toks.filter(t => t !== nrTok);
  return S.nrItens.filter(o => (nrNum == null || o.nr === nrNum) && toks.every(t => o._b.includes(t))).slice(0, 40);
}
const nrRotulo = nr => nr ? `NR-${String(nr.nr).padStart(2, '0')}${nr.anexo ? ' ' + nr.anexo : ''} – item ${nr.item}` : '';
const nrGrau = nr => !nr ? '' : (nr.nr === 31 ? 'NR-31: multa por trabalhador (Lei 5.889/73)' : (nr.grau ? `Infração grau ${nr.grau} (${nr.tipo === 'M' ? 'medicina' : 'segurança'})` : ''));

function nrPicker(el, atual, aoMudar) {
  el.innerHTML = `<div class="nrbusca"><input type="text" placeholder="Buscar item da NR (ex.: extintor, NR-31 EPI, 31.12.3)"><div class="nrres oculto"></div></div><div class="nrsel-wrap"></div>`;
  const inp = $('input', el), res = $('.nrres', el), sel = $('.nrsel-wrap', el);
  const mostrarSel = v => {
    sel.innerHTML = v ? `<div class="nrsel"><b>${esc(nrRotulo(v))}</b> · código ${esc(v.codigo)}<br>${esc(v.texto || '')}<div class="suave">${esc(nrGrau(v))}</div><button class="btn peq perigo" style="margin-top:6px">Remover item</button></div>` : '';
    if (v) $('button', sel).onclick = () => { mostrarSel(null); aoMudar(null); };
  };
  mostrarSel(atual);
  let timer;
  inp.oninput = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      await carregarNR();
      const r = buscarNR(inp.value);
      res.classList.toggle('oculto', !inp.value.trim());
      res.innerHTML = r.length ? r.map((o, i) => `<div data-i="${i}"><b>${esc(nrRotulo(o))}</b> <span class="suave">${esc(o.codigo)}${o.grau ? ' · grau ' + o.grau : ''}</span><br>${esc((o.texto || '').slice(0, 170))}</div>`).join('') : '<div class="suave">Nada encontrado</div>';
      $$('[data-i]', res).forEach(d => d.onclick = () => {
        const o = r[+d.dataset.i]; const v = { nr: o.nr, anexo: o.anexo, item: o.item, codigo: o.codigo, grau: o.grau, tipo: o.tipo, texto: o.texto };
        res.classList.add('oculto'); inp.value = ''; mostrarSel(v); aoMudar(v);
      });
    }, 180);
  };
}

/* ===================== fotos ===================== */
function comprimir(arquivo, max = 1600, q = .75) {
  return new Promise((ok, erro) => {
    const img = new Image(); const url = URL.createObjectURL(arquivo);
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
      c.toBlob(b => b ? ok(b) : erro(new Error('falha na foto')), 'image/jpeg', q);
    };
    img.onerror = () => erro(new Error('arquivo de imagem inválido')); img.src = url;
  });
}
async function guardarFoto(arquivo) {
  const blob = await comprimir(arquivo); const id = uid();
  await DB.put('fotos', id, { id, blob, enviada: false }); return id;
}
const urlCache = new Map();
async function urlFoto(id) {
  if (urlCache.has(id)) return urlCache.get(id);
  let f = await DB.get('fotos', id);
  if (!f && sb && navigator.onLine) {
    try { const { data, error } = await sb.storage.from('fotos').download(id + '.jpg'); if (!error && data) { f = { id, blob: data, enviada: true }; await DB.put('fotos', id, f); } } catch (e) { }
  }
  if (!f) return '';
  const u = URL.createObjectURL(f.blob); urlCache.set(id, u); return u;
}
async function preencherFotos(root = document) {
  for (const img of $$('img[data-foto]', root)) { const u = await urlFoto(img.dataset.foto); if (u) img.src = u; }
}
function ampliar(src) { const d = document.createElement('div'); d.className = 'ampliar'; d.innerHTML = `<img src="${src}">`; d.onclick = () => d.remove(); document.body.appendChild(d); }
document.addEventListener('click', e => { const i = e.target.closest('img[data-ampliar]'); if (i && i.src) ampliar(i.src); });
function arquivoParaDataURL(arquivo, max = 600) {
  return new Promise((ok, erro) => {
    const img = new Image(); const url = URL.createObjectURL(arquivo);
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url); ok(c.toDataURL('image/png'));
    };
    img.onerror = () => erro(new Error('imagem inválida')); img.src = url;
  });
}

/* ===================== Supabase / sincronização ===================== */
function iniciarSupabase() {
  if (MODO_DEMO || !window.supabase) return;
  sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true } });
}
const emailDe = u => u.includes('@') ? u.trim().toLowerCase() : norm(u).trim().replace(/\s+/g, '.') + '@' + (CFG.dominioUsuarios || 'inspecoes.local');

async function sincronizar() {
  if (MODO_DEMO || !sb || !navigator.onLine || S.sincronizando || !S.sessao) return;
  const { data: sess } = await sb.auth.getSession(); if (!sess.session) { atualizarBarra(); return; }
  S.sincronizando = true; atualizarBarra();
  try {
    // 1) fotos pendentes
    for (const f of await DB.all('fotos')) {
      if (f.enviada) continue;
      const { error } = await sb.storage.from('fotos').upload(f.id + '.jpg', f.blob, { upsert: true, contentType: 'image/jpeg' });
      if (error && !/exists/i.test(error.message)) throw error;
      f.enviada = true; await DB.put('fotos', f.id, f);
    }
    // 2) inspeções pendentes
    for (const ins of S.inspecoes.values()) {
      if (!ins._pend || ins.status === 'rascunho') continue;
      const dados = { ...ins }; delete dados._pend;
      const { error } = await sb.from('inspecoes').upsert({ id: ins.id, cliente_id: ins.cliente_id, dados, atualizado_em: ins.atualizado_em, excluido: !!ins.excluido });
      if (error) throw error;
      ins._pend = false; await DB.put('inspecoes', ins.id, ins);
    }
    // 3) configuração geral
    if (S.geral._pend) {
      const valor = { ...S.geral }; delete valor._pend;
      const { error } = await sb.from('config').upsert({ chave: 'geral', valor, atualizado_em: S.geral.atualizado_em });
      if (error) throw error;
      S.geral._pend = false; await DB.put('kv', 'geral', S.geral);
    }
    // 4) baixar novidades
    const desde = (await DB.get('kv', 'ultimoPull')) || '2000-01-01T00:00:00Z';
    const { data: rem, error: e1 } = await sb.from('inspecoes').select('id,dados,atualizado_em,excluido').gt('atualizado_em', desde).order('atualizado_em');
    if (e1) throw e1;
    let maior = desde;
    for (const r of rem) {
      const loc = S.inspecoes.get(r.id); const d = r.dados; d.excluido = r.excluido;
      if (!loc || !loc._pend || r.atualizado_em > loc.atualizado_em) { d._pend = false; S.inspecoes.set(r.id, d); await DB.put('inspecoes', r.id, d); }
      if (r.atualizado_em > maior) maior = r.atualizado_em;
    }
    await DB.put('kv', 'ultimoPull', maior);
    const { data: cfg, error: e2 } = await sb.from('config').select('valor,atualizado_em').eq('chave', 'geral').maybeSingle();
    if (e2) throw e2;
    if (cfg && (!S.geral._pend) && cfg.atualizado_em > (S.geral.atualizado_em || '')) { S.geral = cfg.valor; await DB.put('kv', 'geral', S.geral); atualizarTopo(); }
    S.ultimoSync = new Date();
    if (rem.length) rotear();
  } catch (e) {
    console.error(e); toast('Não consegui sincronizar agora: ' + (e.message || e));
  } finally { S.sincronizando = false; atualizarBarra(); }
}
window.addEventListener('online', () => { atualizarBarra(); sincronizar(); });
window.addEventListener('offline', atualizarBarra);
setInterval(() => sincronizar(), 60000);

/* ===================== topo e barra ===================== */
function atualizarTopo() {
  const c = clienteAtivo();
  $('#logoCliente').src = c && c.logo ? c.logo : '';
  $('#logoCliente').style.visibility = c && c.logo ? 'visible' : 'hidden';
  $('#topoSub').textContent = c ? c.nome : '';
}
function pendentes() { if (MODO_DEMO) return 0; let n = 0; for (const i of S.inspecoes.values()) if (i._pend && i.status !== 'rascunho') n++; return n; }
function atualizarBarra() {
  const b = $('#barra');
  if (!S.sessao) { b.innerHTML = ''; return; }
  const online = navigator.onLine; const p = pendentes();
  const estado = MODO_DEMO ? '<span class="pill demo">Modo demonstração (só neste aparelho)</span>' :
    online ? `<span class="pill on">${S.sincronizando ? 'Sincronizando…' : 'Online'}</span>` : '<span class="pill off">Sem internet – salvando no aparelho</span>';
  const rota = location.hash;
  const coord = S.sessao.papel === 'coordenador';
  b.innerHTML = `<span>👤 ${esc(S.sessao.nome)}</span>${estado}${p ? `<span class="pill off">${p} aguardando envio</span>` : ''}<span class="esp"></span>
    <button data-ir="#/campo" class="${rota.startsWith('#/campo') ? 'ativo' : ''}">Campo</button>
    ${coord ? `<button data-ir="#/painel/dashboard" class="${rota.startsWith('#/painel') || rota.startsWith('#/relatorio') ? 'ativo' : ''}">Painel</button>` : ''}
    ${!MODO_DEMO && online ? '<button data-acao="sync">Sincronizar</button>' : ''}
    <button data-acao="sair">Sair</button>`;
  $$('[data-ir]', b).forEach(x => x.onclick = () => location.hash = x.dataset.ir);
  const s = $('[data-acao=sync]', b); if (s) s.onclick = () => sincronizar();
  $('[data-acao=sair]', b).onclick = sair;
}

/* ===================== login ===================== */
async function sair() {
  if (pendentes() && !confirm('Há registros ainda não enviados. Eles continuam guardados neste aparelho. Sair mesmo assim?')) return;
  if (sb && navigator.onLine) { try { await sb.auth.signOut(); } catch (e) { } }
  S.sessao = null; await DB.del('kv', 'sessao'); location.hash = '#/login'; rotear();
}
function telaLogin() {
  const app = $('#app');
  app.innerHTML = `<div class="login cartao">
    <h2>Entrar</h2>
    ${MODO_DEMO ? '<p class="suave">Modo demonstração: o banco de dados ainda não foi conectado. Use qualquer nome e senha para testar; os dados ficam só neste aparelho.</p>' : '<p class="suave">Depois do primeiro acesso com internet, o login funciona também sem sinal.</p>'}
    <label>Usuário</label><input type="text" id="lgUser" autocomplete="username" autocapitalize="none">
    <label>Senha</label><input type="password" id="lgSenha" autocomplete="current-password">
    ${MODO_DEMO ? '<label>Perfil (só na demonstração)</label><select id="lgPapel"><option value="coordenador">Coordenador (campo + painel)</option><option value="tecnico">Técnico de campo</option></select>' : ''}
    <button class="btn prim larg" id="lgOk" style="margin-top:16px">Entrar</button>
    <p class="suave" id="lgMsg"></p></div>`;
  const ok = $('#lgOk');
  const entrar = async () => {
    const u = $('#lgUser').value.trim(), s = $('#lgSenha').value; const msg = $('#lgMsg');
    if (!u || !s) { msg.textContent = 'Preencha usuário e senha.'; return; }
    ok.disabled = true; msg.textContent = 'Entrando…';
    try {
      const hash = await sha256(u.toLowerCase() + '|' + s);
      if (MODO_DEMO) {
        S.sessao = { usuario: u, nome: u, papel: $('#lgPapel').value };
      } else if (navigator.onLine) {
        const { data, error } = await sb.auth.signInWithPassword({ email: emailDe(u), password: s });
        if (error) throw new Error('Usuário ou senha incorretos.');
        const { data: p } = await sb.from('perfis').select('nome,papel').eq('id', data.user.id).maybeSingle();
        S.sessao = { usuario: u, nome: (p && p.nome) || u, papel: (p && p.papel) || 'tecnico' };
      } else {
        const ult = await DB.get('kv', 'ultimoLogin');
        if (!ult || ult.hash !== hash) throw new Error('Sem internet. Para entrar sem sinal, faça o primeiro login com internet neste aparelho.');
        S.sessao = { ...ult.sessao, offline: true };
      }
      await DB.put('kv', 'ultimoLogin', { hash, sessao: S.sessao });
      await DB.put('kv', 'sessao', S.sessao);
      location.hash = S.sessao.papel === 'coordenador' && innerWidth > 900 ? '#/painel/dashboard' : '#/campo';
      sincronizar(); rotear();
    } catch (e) { msg.textContent = e.message; ok.disabled = false; }
  };
  ok.onclick = entrar; $('#lgSenha').onkeydown = e => { if (e.key === 'Enter') entrar(); };
}

/* ===================== CAMPO ===================== */
const ROT_STATUS = { rascunho: 'Rascunho', enviado: 'Enviado', em_revisao: 'Em revisão', concluido: 'Concluído' };
function listaInspecoes(filtro = () => true) {
  return [...S.inspecoes.values()].filter(i => !i.excluido && filtro(i)).sort((a, b) => (b.data + b.criado_em).localeCompare(a.data + a.criado_em));
}
function telaCampo() {
  const minhas = listaInspecoes(i => i.cliente_id === clienteAtivoId() && (S.sessao.papel === 'coordenador' || i.tecnico === S.sessao.usuario));
  $('#app').innerHTML = `
    <div class="cartao"><h2>Inspeções de campo</h2>
      ${S.geral.clientes.length > 1 ? `<label>Cliente</label><select id="cpCli">${S.geral.clientes.map(c => `<option value="${esc(c.id)}" ${c.id === clienteAtivoId() ? 'selected' : ''}>${esc(c.nome)}</option>`).join('')}</select>` : ''}
      <button class="btn prim larg" id="nova" style="margin-top:12px">+ Nova inspeção</button></div>
    <div class="cartao"><h3>Registros</h3>${minhas.length ? minhas.map(i => `
      <div class="lista-item" data-id="${i.id}">
        <div class="esp"><b>${esc(i.unidade || 'Sem unidade')}</b><div class="suave">${fmtData(i.data)} · ${i.achados.length} não conformidade(s)</div></div>
        ${i._pend && i.status !== 'rascunho' ? '<span class="st fila">Aguardando envio</span>' : `<span class="st ${i.status}">${ROT_STATUS[i.status]}</span>`}
      </div>`).join('') : '<p class="suave">Nenhum registro ainda.</p>'}</div>`;
  const cli = $('#cpCli'); if (cli) cli.onchange = () => { localStorage.setItem('clienteAtivo', cli.value); atualizarTopo(); telaCampo(); };
  $('#nova').onclick = async () => {
    const c = clienteAtivo();
    const ins = { id: uid(), cliente_id: c.id, criado_em: agora(), status: 'rascunho', tecnico: S.sessao.usuario, tecnico_nome: S.sessao.nome, unidade: '', data: hojeISO(), n_empregados: '', setor: [], protocolo: '', tipo: 'Inspeção de Segurança do Trabalho', avaliador: S.sessao.nome, responsavel_area: '', escopo: '', achados: [] };
    novoAchado(ins); await salvarInspecao(ins, false); location.hash = '#/campo/' + ins.id;
  };
  $$('.lista-item').forEach(el => el.onclick = () => {
    const i = S.inspecoes.get(el.dataset.id);
    location.hash = i.status === 'rascunho' ? '#/campo/' + i.id : (S.sessao.papel === 'coordenador' ? '#/painel/revisar/' + i.id + '/1' : '#/campo/ver/' + i.id);
  });
}
function novoAchado(ins, tipo = 'foto') {
  const a = { id: uid(), tipo, fotos: [], local: '', observacao: '', nr: null, trab_expostos: 1, causa_raiz: '', classificacao: '', acao_imediata: '', acao_longo_prazo: '', responsavel: '', prazo: '', status: 'pendente', data_resolucao: '', fotos_correcao: [], monitoramento: '' };
  ins.achados.push(a); return a;
}
function numerar(ins) { let f = 0, d = 0; ins.achados.forEach(a => a._n = a.tipo === 'documental' ? 'Doc ' + String(++d).padStart(2, '0') : 'Foto ' + String(++f).padStart(2, '0')); }

function telaNovaInspecao(id) {
  const ins = S.inspecoes.get(id);
  if (!ins || ins.status !== 'rascunho') { location.hash = '#/campo'; return; }
  const c = clientePorId(ins.cliente_id);
  let aberto = ins._aberto || (ins.achados[ins.achados.length - 1] || {}).id;
  const salvar = () => salvarInspecao(ins, false);
  const desenhar = async () => {
    numerar(ins);
    const fotosAch = ins.achados.filter(a => a.tipo !== 'documental');
    $('#app').innerHTML = `
    <div class="cartao"><div class="lin"><div><span class="suave">Relatório de Inspeção</span><h2 style="margin:0">Nova inspeção · ${esc(c.nome)}</h2></div><button class="btn peq auto" id="voltar">← Voltar</button></div></div>
    <div class="cartao"><h3><span class="num">1</span>Unidade</h3>
      <select id="unidade"><option value="">Selecione…</option>${c.unidades.map(u => `<option ${u === ins.unidade ? 'selected' : ''}>${esc(u)}</option>`).join('')}</select>
      <div class="lin"><div><label>Nº de empregados da unidade</label><input type="number" min="1" id="nemp" value="${esc(ins.n_empregados)}" placeholder="usado para estimar multas"></div>
      <div><label>Data do registro (automática)</label><input type="text" value="${fmtData(ins.data)}" disabled></div></div>
    </div>
    ${fotosAch.map(a => a.id === aberto ? `
      <div class="achado" data-a="${a.id}">
        <div class="achado-cab"><span class="etiqueta">${a._n}</span><span class="esp"></span><button class="btn peq perigo" data-x="excluir">Excluir</button></div>
        <label>Fotos</label>
        <div class="lin"><label class="btn">📷 Tirar foto<input type="file" accept="image/*" capture="environment" hidden data-x="camera"></label>
          <label class="btn">🖼️ Galeria<input type="file" accept="image/*" multiple hidden data-x="galeria"></label></div>
        <div class="thumbs">${a.fotos.map(f => `<div class="thumb"><img data-foto="${f}" data-ampliar><button data-rf="${f}">×</button></div>`).join('')}</div>
        <label>Local onde foi encontrada</label>
        <div class="lin"><select data-x="local"><option value="">Escolha o local…</option>${c.locais.map(l => `<option ${l === a.local ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
          <button class="btn tracejado auto" data-x="novoLocal">+ Local</button></div>
        <label>Observação (opcional)</label><textarea maxlength="300" data-x="obs" placeholder="Descreva o que foi encontrado">${esc(a.observacao)}</textarea>
        <label>Item da NR (opcional – o coordenador pode completar)</label><div data-x="nr"></div>
      </div>` : `
      <div class="achado" data-a="${a.id}"><div class="achado-cab" data-x="abrir">
        ${a.fotos[0] ? `<img data-foto="${a.fotos[0]}" style="width:56px;height:56px;object-fit:cover;border-radius:8px">` : '<div class="thumb-vazia" style="width:56px;height:56px"></div>'}
        <div class="esp"><b>${a._n}</b><div class="suave">${esc(a.local || 'Local não escolhido')}</div><div class="suave" style="color:${a.fotos.length ? 'var(--verde-esc)' : 'var(--vermelho)'}">${a.fotos.length ? a.fotos.length + ' foto(s)' : 'Sem foto'}</div></div><span>▾</span></div></div>`).join('')}
    <button class="btn tracejado larg" id="maisAchado">+ Adicionar outra não conformidade</button>
    <div class="rodape-fixo"><div class="aviso">Cada não conformidade precisa de pelo menos uma foto</div>
      <button class="btn prim larg" id="enviar" ${podeEnviar() ? '' : 'disabled'}>Enviar achados</button></div>`;
    preencherFotos();
    $('#voltar').onclick = () => location.hash = '#/campo';
    $('#unidade').onchange = e => { ins.unidade = e.target.value; salvar(); atualizarEnviar(); };
    $('#nemp').onchange = e => { ins.n_empregados = e.target.value; salvar(); };
    $('#maisAchado').onclick = () => { const a = novoAchado(ins); aberto = a.id; ins._aberto = a.id; salvar(); desenhar(); };
    $('#enviar').onclick = enviar;
    $$('.achado').forEach(card => {
      const a = ins.achados.find(x => x.id === card.dataset.a);
      const q = s => $(`[data-x="${s}"]`, card);
      if (q('abrir')) { q('abrir').onclick = () => { aberto = a.id; ins._aberto = a.id; desenhar(); }; return; }
      q('excluir').onclick = () => { if (!confirm('Excluir esta não conformidade?')) return; ins.achados = ins.achados.filter(x => x !== a); if (!ins.achados.length) novoAchado(ins); aberto = ins.achados[ins.achados.length - 1].id; salvar(); desenhar(); };
      const addFotos = async files => { for (const f of files) { try { a.fotos.push(await guardarFoto(f)); } catch (e) { toast(e.message); } } await salvar(); desenhar(); };
      q('camera').onchange = e => addFotos(e.target.files); q('galeria').onchange = e => addFotos(e.target.files);
      $$('[data-rf]', card).forEach(b => b.onclick = () => { a.fotos = a.fotos.filter(f => f !== b.dataset.rf); salvar(); desenhar(); });
      q('local').onchange = e => { a.local = e.target.value; salvar(); };
      q('novoLocal').onclick = async () => { const n = (prompt('Nome do novo local:') || '').trim(); if (!n) return; if (!c.locais.includes(n)) { c.locais.push(n); await salvarGeral(); } a.local = n; salvar(); desenhar(); };
      q('obs').oninput = e => { a.observacao = e.target.value; salvar(); };
      nrPicker(q('nr'), a.nr, v => { a.nr = v; salvar(); });
    });
  };
  const podeEnviar = () => ins.unidade && ins.achados.length && ins.achados.every(a => a.fotos.length);
  const atualizarEnviar = () => { const b = $('#enviar'); if (b) b.disabled = !podeEnviar(); };
  const enviar = async () => {
    if (!podeEnviar()) return;
    ins.status = 'enviado'; ins.enviado_em = agora(); delete ins._aberto;
    await salvarInspecao(ins);
    toast(navigator.onLine || MODO_DEMO ? 'Achados enviados!' : 'Sem internet: guardado no aparelho e será enviado automaticamente.');
    location.hash = '#/campo';
  };
  desenhar();
}
function telaVerCampo(id) {
  const ins = S.inspecoes.get(id); if (!ins) { location.hash = '#/campo'; return; }
  numerar(ins);
  $('#app').innerHTML = `<div class="cartao"><div class="lin"><div><h2 style="margin:0">${esc(ins.unidade)}</h2><span class="suave">${fmtData(ins.data)} · ${ROT_STATUS[ins.status]}</span></div><button class="btn peq auto" onclick="location.hash='#/campo'">← Voltar</button></div></div>
    ${ins.achados.map(a => `<div class="achado"><span class="etiqueta">${a._n}</span> <b>${esc(a.local)}</b> <span class="st ${a.status}">${ROT_ACH[a.status]}</span><div class="thumbs">${a.fotos.map(f => `<img data-foto="${f}" data-ampliar>`).join('')}</div><p>${esc(a.observacao)}</p></div>`).join('')}`;
  preencherFotos();
}

/* ===================== PAINEL ===================== */
const ROT_ACH = { pendente: 'Pendente', andamento: 'Em andamento', resolvida: 'Resolvida' };
const CLASSIF = ['Crítica', 'Maior', 'Menor', 'Oportunidade de melhoria'];
const COR = { pendente: '#c0392b', andamento: '#e08a00', resolvida: '#3c9a2f' };

function moldurPainel(ativo, conteudo) {
  const novos = listaInspecoes(i => i.cliente_id === clienteAtivoId() && i.status === 'enviado').length;
  $('#app').innerHTML = `<div class="painel"><nav class="menu">
    <a href="#/painel/dashboard" class="${ativo === 'dashboard' ? 'ativo' : ''}">Dashboard</a>
    <a href="#/painel/registros" class="${ativo === 'registros' ? 'ativo' : ''}">Registros ${novos ? `<span class="badge">${novos}</span>` : ''}</a>
    <a href="#/painel/historico" class="${ativo === 'historico' ? 'ativo' : ''}">Histórico</a>
    <a href="#/painel/config" class="${ativo === 'config' ? 'ativo' : ''}">Configurações</a>
    </nav><section id="conteudo">${conteudo}</section></div>`;
}
function linhaInsp(i) {
  const pend = i.achados.filter(a => a.status !== 'resolvida').length;
  return `<div class="lista-item" data-id="${i.id}"><div class="esp"><b>${esc(i.unidade)}</b> · ${fmtData(i.data)} ${i.protocolo ? '· ' + esc(i.protocolo) : ''}
    <div class="suave">${esc(i.tecnico_nome || i.tecnico)} · ${i.achados.length} achado(s) · ${pend} em aberto</div></div><span class="st ${i.status}">${ROT_STATUS[i.status]}</span></div>`;
}
function telaRegistros(hist) {
  const l = listaInspecoes(i => i.cliente_id === clienteAtivoId() && i.status !== 'rascunho' && (hist ? i.status === 'concluido' : i.status !== 'concluido'));
  moldurPainel(hist ? 'historico' : 'registros', `<div class="cartao"><h2>${hist ? 'Histórico (concluídos)' : 'Registros enviados do campo'}</h2>
    ${hist ? '' : '<button class="btn peq" id="novaDoc">+ Nova inspeção pelo painel (sem fotos de campo)</button>'}
    <div style="margin-top:10px">${l.length ? l.map(linhaInsp).join('') : '<p class="suave">Nada por aqui.</p>'}</div></div>`);
  $$('.lista-item').forEach(el => el.onclick = () => location.hash = '#/painel/revisar/' + el.dataset.id + '/1');
  const nd = $('#novaDoc'); if (nd) nd.onclick = async () => {
    const ins = { id: uid(), cliente_id: clienteAtivoId(), criado_em: agora(), status: 'em_revisao', tecnico: S.sessao.usuario, tecnico_nome: S.sessao.nome, unidade: clienteAtivo().unidades[0] || '', data: hojeISO(), n_empregados: '', setor: [], protocolo: '', tipo: 'Inspeção de Segurança do Trabalho', avaliador: S.sessao.nome, responsavel_area: '', escopo: '', achados: [] };
    await salvarInspecao(ins); location.hash = '#/painel/revisar/' + ins.id + '/1';
  };
}

const PASSOS = ['Cabeçalho', 'Achados', 'Inspeção documental', 'Plano de ação', 'Monitoramento', 'Revisão e PDF'];
function telaRevisar(id, passo) {
  const ins = S.inspecoes.get(id); if (!ins) { location.hash = '#/painel/registros'; return; }
  passo = Math.min(6, Math.max(1, +passo || 1));
  if (ins.status === 'enviado') { ins.status = 'em_revisao'; salvarInspecao(ins); }
  numerar(ins);
  const c = clientePorId(ins.cliente_id);
  const salvar = () => salvarInspecao(ins);
  const opts = (lista, v) => lista.map(x => `<option ${x === v ? 'selected' : ''}>${esc(x)}</option>`).join('');
  let corpo = '';
  const fotosAch = ins.achados.filter(a => a.tipo !== 'documental'), docs = ins.achados.filter(a => a.tipo === 'documental');

  if (passo === 1) corpo = `<div class="duas"><div class="cartao"><h3>Cabeçalho do relatório</h3>
      <div class="lin"><div><label>Unidade</label><select data-f="unidade">${opts(c.unidades, ins.unidade)}</select></div><div><label>Data da inspeção</label><input type="date" data-f="data" value="${esc(ins.data)}"></div></div>
      <div class="lin"><div><label>Protocolo</label><input type="text" data-f="protocolo" value="${esc(ins.protocolo)}" placeholder="ex.: INS-${new Date().getFullYear()}-001"></div><div><label>Tipo</label><input type="text" data-f="tipo" value="${esc(ins.tipo)}"></div></div>
      <div class="lin"><div><label>Avaliador</label><input type="text" data-f="avaliador" value="${esc(ins.avaliador)}"></div><div><label>Responsável da área</label><input type="text" data-f="responsavel_area" value="${esc(ins.responsavel_area)}"></div></div>
      <label>Nº de empregados (base para a estimativa de multas – NR-28)</label><input type="number" min="1" data-f="n_empregados" value="${esc(ins.n_empregados)}">
      <label>Setor / área inspecionada</label><div class="chips">${ins.setor.map((s, i) => `<span class="chip">${esc(s)} <button data-rs="${i}">×</button></span>`).join('')}</div>
      <div class="lin"><input type="text" list="dlSet" id="novoSetor" placeholder="Escolha um setor ou digite um novo"><datalist id="dlSet">${c.setores.map(s => `<option>${esc(s)}</option>`).join('')}</datalist><button class="btn auto" id="addSetor">+</button></div>
      <label>Escopo</label><textarea data-f="escopo" placeholder="O que foi inspecionado e com base em quais NRs">${esc(ins.escopo)}</textarea>
    </div><div class="cartao"><h3>Enviado do campo</h3>${fotosAch.map(a => `<div class="lista-item" style="cursor:default">${a.fotos[0] ? `<img data-foto="${a.fotos[0]}" data-ampliar style="width:96px;height:72px;object-fit:cover;border-radius:8px">` : ''}<div class="esp"><span class="etiqueta">${a._n}</span><div><b>${esc(a.local)}</b></div><div class="suave">${a.fotos.length} foto(s) · clique na imagem para ampliar</div></div></div>`).join('') || '<p class="suave">Sem fotos de campo.</p>'}</div></div>`;

  const blocoAchado = (a, comFotos) => `<div class="achado" data-a="${a.id}">
      <div class="achado-cab"><span class="etiqueta">${a._n}</span><b>${esc(a.local || '')}</b><span class="esp"></span><span class="multa">${fmtMulta(multaAchado(a, ins.n_empregados))}</span><button class="btn peq perigo" data-x="excluir">Excluir</button></div>
      ${comFotos ? `<div class="thumbs">${a.fotos.map(f => `<img data-foto="${f}" data-ampliar>`).join('')}<label class="btn peq tracejado">+ foto<input type="file" accept="image/*" multiple hidden data-x="addFoto"></label></div>` : ''}
      <div class="lin">${comFotos ? `<div><label>Local</label><select data-x="local"><option value=""></option>${opts(c.locais, a.local)}</select></div>` : `<div><label>Documento / registro / checklist</label><input type="text" data-x="local" value="${esc(a.local)}" placeholder="ex.: PGR, Ordem de serviço, Ficha de EPI"></div>`}
        <div><label>Classificação</label><select data-x="classificacao"><option value=""></option>${opts(CLASSIF, a.classificacao)}</select></div></div>
      <label>${comFotos ? 'Descrição da não conformidade' : 'Achado no documento'}</label><textarea data-x="observacao">${esc(a.observacao)}</textarea>
      <label>Item da NR descumprido</label><div data-x="nr"></div>
      ${a.nr && a.nr.nr === 31 ? `<label>Trabalhadores em situação irregular (NR-31 multa por trabalhador)</label><input type="number" min="1" data-x="trab_expostos" value="${esc(a.trab_expostos)}">` : ''}
      <label>Causa raiz</label><textarea data-x="causa_raiz">${esc(a.causa_raiz)}</textarea>
    </div>`;
  if (passo === 2) corpo = `<div class="cartao"><h3>Achados de campo</h3><p class="suave">Complete cada achado: descrição, item da NR, classificação e causa raiz. O valor em vermelho é a faixa estimada de multa (NR-28).</p></div>${fotosAch.map(a => blocoAchado(a, true)).join('')}<button class="btn tracejado larg" id="addFotoAch">+ Adicionar achado com foto</button>`;
  if (passo === 3) corpo = `<div class="cartao"><h3>Inspeção documental (opcional)</h3><p class="suave">Registre não conformidades encontradas em documentos, registros ou checklists.</p></div>${docs.map(a => blocoAchado(a, false)).join('')}<button class="btn tracejado larg" id="addDoc">+ Adicionar documento</button>`;
  if (passo === 4) corpo = `<div class="cartao"><h3>Plano de ação corretiva</h3>${ins.achados.map(a => `<div class="achado" data-a="${a.id}"><div class="achado-cab"><span class="etiqueta">${a._n}</span><b>${esc(a.local)}</b><span class="suave">${esc(nrRotulo(a.nr))}</span></div>
      <p class="suave">${esc(a.observacao)}</p>
      <div class="lin"><div><label>Ação imediata</label><textarea data-x="acao_imediata">${esc(a.acao_imediata)}</textarea></div><div><label>Ação de longo prazo</label><textarea data-x="acao_longo_prazo">${esc(a.acao_longo_prazo)}</textarea></div></div>
      <div class="lin"><div><label>Responsável</label><input type="text" list="dlResp" data-x="responsavel" value="${esc(a.responsavel)}"></div><div><label>Prazo</label><input type="date" data-x="prazo" value="${esc(a.prazo)}"></div></div></div>`).join('') || '<p class="suave">Sem achados.</p>'}<datalist id="dlResp">${(c.responsaveis || []).map(r => `<option>${esc(r)}</option>`).join('')}</datalist></div>`;
  if (passo === 5) corpo = `<div class="cartao"><h3>Monitoramento</h3><p class="suave">Atualize a situação de cada ação. Isso alimenta o dashboard.</p>${ins.achados.map(a => `<div class="achado" data-a="${a.id}"><div class="achado-cab"><span class="etiqueta">${a._n}</span><b>${esc(a.local)}</b><span class="esp"></span><span class="suave">Prazo: ${fmtData(a.prazo)} · ${esc(a.responsavel || 'sem responsável')}</span></div>
      <div class="lin"><div><label>Situação</label><select data-x="status">${Object.entries(ROT_ACH).map(([k, v]) => `<option value="${k}" ${a.status === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div><div><label>Data da resolução</label><input type="date" data-x="data_resolucao" value="${esc(a.data_resolucao)}"></div></div>
      <label>Comentário / evidência</label><textarea data-x="monitoramento">${esc(a.monitoramento)}</textarea>
      <div class="thumbs">${(a.fotos_correcao || []).map(f => `<img data-foto="${f}" data-ampliar>`).join('')}<label class="btn peq tracejado">+ foto da correção<input type="file" accept="image/*" multiple hidden data-x="addCorr"></label></div></div>`).join('') || '<p class="suave">Sem achados.</p>'}</div>`;
  if (passo === 6) {
    const falta = ins.achados.filter(a => !a.nr || !a.classificacao || !a.responsavel || !a.prazo);
    const tot = somaMultas(ins.achados, ins.n_empregados);
    corpo = `<div class="cartao"><h3>Revisão</h3>
      <p>${ins.achados.length} achado(s) · exposição estimada a multas: <span class="multa">${fmtMulta(tot)}</span></p>
      ${!ins.n_empregados ? '<p class="multa">Informe o nº de empregados no Cabeçalho para calcular as multas.</p>' : ''}
      ${falta.length ? `<p class="suave">Ainda falta completar (item da NR, classificação, responsável ou prazo): ${falta.map(a => a._n).join(', ')}</p>` : '<p style="color:var(--verde-esc)">Todos os achados estão completos.</p>'}
      <div class="lin"><a class="btn navy auto" href="#/relatorio/${ins.id}">Abrir relatório (PDF)</a>
      ${ins.status !== 'concluido' ? '<button class="btn prim auto" id="concluir">Marcar como concluído</button>' : '<button class="btn auto" id="reabrir">Reabrir</button>'}
      <button class="btn perigo auto" id="excluirIns">Excluir inspeção</button></div></div>`;
  }
  moldurPainel('registros', `<div class="cartao"><div class="lin"><div><span class="suave">Registros › ${esc(ins.unidade)} · ${fmtData(ins.data)}</span><h2 style="margin:0">Revisar registro <span class="st ${ins.status}">${ROT_STATUS[ins.status]}</span></h2></div>
     <button class="btn auto" id="sairRev">Salvar e sair</button></div></div>
     <div class="passos">${PASSOS.map((p, i) => `<button class="${i + 1 === passo ? 'ativo' : ''}" data-p="${i + 1}">${i + 1}. ${p}</button>`).join('')}</div>${corpo}
     <div class="lin" style="margin-top:10px">${passo > 1 ? `<button class="btn auto" data-p="${passo - 1}">← Anterior</button>` : ''}<span></span>${passo < 6 ? `<button class="btn prim auto" data-p="${passo + 1}">Próximo →</button>` : ''}</div>`);
  preencherFotos();
  $('#sairRev').onclick = () => location.hash = '#/painel/registros';
  $$('[data-p]').forEach(b => b.onclick = () => location.hash = `#/painel/revisar/${ins.id}/${b.dataset.p}`);
  $$('[data-f]').forEach(el => el.onchange = () => { ins[el.dataset.f] = el.value; salvar(); });
  $$('[data-rs]').forEach(b => b.onclick = () => { ins.setor.splice(+b.dataset.rs, 1); salvar(); telaRevisar(id, passo); });
  const as = $('#addSetor'); if (as) as.onclick = async () => { const v = $('#novoSetor').value.trim(); if (!v) return; if (!ins.setor.includes(v)) ins.setor.push(v); if (!c.setores.includes(v)) { c.setores.push(v); await salvarGeral(); } salvar(); telaRevisar(id, passo); };
  const af = $('#addFotoAch'); if (af) af.onclick = () => { novoAchado(ins); salvar(); telaRevisar(id, passo); };
  const ad = $('#addDoc'); if (ad) ad.onclick = () => { novoAchado(ins, 'documental'); salvar(); telaRevisar(id, passo); };
  $$('.achado[data-a]').forEach(card => {
    const a = ins.achados.find(x => x.id === card.dataset.a);
    const atualizarMulta = () => { const m = $('.multa', card); if (m) m.textContent = fmtMulta(multaAchado(a, ins.n_empregados)); };
    $$('[data-x]', card).forEach(el => {
      const k = el.dataset.x;
      if (k === 'nr') nrPicker(el, a.nr, v => { a.nr = v; salvar(); telaRevisar(id, passo); });
      else if (k === 'excluir') el.onclick = () => { if (confirm('Excluir este achado?')) { ins.achados = ins.achados.filter(x => x !== a); salvar(); telaRevisar(id, passo); } };
      else if (k === 'addFoto' || k === 'addCorr') el.onchange = async e => { const alvo = k === 'addFoto' ? a.fotos : (a.fotos_correcao = a.fotos_correcao || []); for (const f of e.target.files) alvo.push(await guardarFoto(f)); salvar(); telaRevisar(id, passo); };
      else el.onchange = async () => {
        a[k] = el.value;
        if (k === 'status' && el.value === 'resolvida' && !a.data_resolucao) { a.data_resolucao = hojeISO(); $('[data-x=data_resolucao]', card).value = a.data_resolucao; }
        if (k === 'responsavel' && el.value.trim() && !(c.responsaveis || []).includes(el.value.trim())) { c.responsaveis = [...(c.responsaveis || []), el.value.trim()]; salvarGeral(); }
        atualizarMulta(); salvar();
      };
    });
  });
  const conc = $('#concluir'); if (conc) conc.onclick = () => { ins.status = 'concluido'; salvar(); toast('Inspeção concluída. O plano de ação continua sendo acompanhado no dashboard.'); telaRevisar(id, 6); };
  const reab = $('#reabrir'); if (reab) reab.onclick = () => { ins.status = 'em_revisao'; salvar(); telaRevisar(id, 6); };
  const exc = $('#excluirIns'); if (exc) exc.onclick = () => { if (!confirm('Excluir esta inspeção para todos? Essa ação não pode ser desfeita pelo app.')) return; ins.excluido = true; salvar(); location.hash = '#/painel/registros'; };
}
function somaMultas(achados, nEmp) {
  let min = 0, max = 0, alg = false;
  achados.forEach(a => { const m = multaAchado(a, nEmp); if (m) { min += m.min; max += m.max; alg = true; } });
  return alg ? { min, max } : null;
}

/* ---------- relatório ---------- */
function telaRelatorio(id) {
  const ins = S.inspecoes.get(id); if (!ins) { location.hash = '#/painel/registros'; return; }
  numerar(ins); const c = clientePorId(ins.cliente_id);
  const fotos = ins.achados.filter(a => a.tipo !== 'documental'), docs = ins.achados.filter(a => a.tipo === 'documental');
  const tot = somaMultas(ins.achados, ins.n_empregados);
  const cont = CLASSIF.map(k => [k, ins.achados.filter(a => a.classificacao === k).length]);
  $('#app').innerHTML = `<div class="nao-imprimir lin" style="max-width:900px;margin:0 auto 12px"><button class="btn auto" onclick="history.back()">← Voltar</button><span></span><button class="btn prim auto" onclick="window.print()">Imprimir / Salvar PDF</button></div>
  <div class="relatorio">
    <div class="rel-cab"><img src="${esc(c.logo || '')}" ${c.logo ? '' : 'style="visibility:hidden"'}><div class="t"><h1>Relatório de Inspeção de SST</h1><div class="suave">${esc(c.nome)}</div></div><img src="img/logo_engieprev.png"></div>
    <table><tr><th>Data</th><td>${fmtData(ins.data)}</td><th>Unidade</th><td>${esc(ins.unidade)}</td></tr>
      <tr><th>Setor / área</th><td>${esc(ins.setor.join(', '))}</td><th>Protocolo</th><td>${esc(ins.protocolo)}</td></tr>
      <tr><th>Avaliador</th><td>${esc(ins.avaliador)}</td><th>Responsável da área</th><td>${esc(ins.responsavel_area)}</td></tr>
      <tr><th>Tipo</th><td>${esc(ins.tipo)}</td><th>Nº de empregados</th><td>${esc(ins.n_empregados)}</td></tr></table>
    <h2>1. Escopo</h2><p>${esc(ins.escopo || 'Inspeção de segurança e saúde no trabalho nas áreas indicadas, com base nas Normas Regulamentadoras aplicáveis.')}</p>
    <h2>2. Classificação</h2><table><tr><th>Classificação</th><th>Critério</th><th>Qtd.</th></tr>
      <tr><td>Crítica</td><td>Risco grave e iminente à integridade do trabalhador; exige ação imediata.</td><td>${cont[0][1]}</td></tr>
      <tr><td>Maior</td><td>Descumprimento de requisito legal com potencial de acidente ou autuação.</td><td>${cont[1][1]}</td></tr>
      <tr><td>Menor</td><td>Falha pontual, sem risco imediato.</td><td>${cont[2][1]}</td></tr>
      <tr><td>Oportunidade de melhoria</td><td>Situação conforme que pode ser aprimorada.</td><td>${cont[3][1]}</td></tr></table>
    <h2>3. Evidência fotográfica</h2>${fotos.map(a => `<div class="rel-foto"><div>${a.fotos.map(f => `<img data-foto="${f}">`).join('')}</div><div>
      <b>${a._n} – ${esc(a.local)}</b><p>${esc(a.observacao)}</p>
      ${a.nr ? `<p><b>${esc(nrRotulo(a.nr))}</b> (código ${esc(a.nr.codigo)})<br><span class="suave">${esc(a.nr.texto)}</span></p>` : ''}
      <p><b>Classificação:</b> ${esc(a.classificacao || '—')}<br><b>Causa raiz:</b> ${esc(a.causa_raiz || '—')}<br><b>Multa estimada:</b> ${fmtMulta(multaAchado(a, ins.n_empregados))}</p></div></div>`).join('') || '<p>Sem registros fotográficos.</p>'}
    ${docs.length ? `<h2>3.1 Inspeção documental</h2><table><tr><th>Item</th><th>Documento</th><th>Achado</th><th>NR</th><th>Classificação</th><th>Multa estimada</th></tr>${docs.map(a => `<tr><td>${a._n}</td><td>${esc(a.local)}</td><td>${esc(a.observacao)}</td><td>${esc(nrRotulo(a.nr))}</td><td>${esc(a.classificacao)}</td><td>${fmtMulta(multaAchado(a, ins.n_empregados))}</td></tr>`).join('')}</table>` : ''}
    <h2>4. Plano de ação corretiva</h2><table><tr><th>Item</th><th>Ação imediata</th><th>Ação de longo prazo</th><th>Responsável</th><th>Prazo</th><th>Situação</th></tr>
      ${ins.achados.map(a => `<tr><td>${a._n}</td><td>${esc(a.acao_imediata)}</td><td>${esc(a.acao_longo_prazo)}</td><td>${esc(a.responsavel)}</td><td>${fmtData(a.prazo)}</td><td>${ROT_ACH[a.status]}</td></tr>`).join('')}</table>
    <h2>5. Exposição estimada a multas</h2><p>Total estimado: <span class="multa">${fmtMulta(tot)}</span></p>
    <p class="suave">Estimativa conforme NR-28: itens com gradação (Anexo II) usam o Anexo I por faixa de nº de empregados, convertido para reais pelo fator ${S.geral.multas.fatorBTN.toLocaleString('pt-BR', { maximumFractionDigits: 6 })} (${esc(S.geral.multas.referencia)}). Itens da NR-31 (atividade rural, item 28.3.2) usam ${brl(S.geral.multas.valorRural)} por trabalhador em situação irregular (Lei 5.889/73, art. 18). Valores de referência, sem considerar reincidência, embaraço à fiscalização ou acréscimos; o valor final é definido pela fiscalização.</p>
    <p class="suave" style="margin-top:24px">Relatório gerado em ${new Date().toLocaleString('pt-BR')} · ENGIEPREV – Soluções em Segurança e Saúde Ocupacional</p>
  </div>`;
  preencherFotos();
}

/* ---------- dashboard ---------- */
function telaDashboard() {
  const f = S.filtro || (S.filtro = { unidade: '', de: '', ate: '' });
  const c = clienteAtivo();
  const ins = listaInspecoes(i => i.cliente_id === c.id && i.status !== 'rascunho' && (!f.unidade || i.unidade === f.unidade) && (!f.de || i.data >= f.de) && (!f.ate || i.data <= f.ate));
  const hoje = hojeISO();
  const ach = []; ins.forEach(i => i.achados.forEach(a => ach.push({ ...a, _i: i, _area: a.tipo === 'documental' ? 'Documental' : (a.local || 'Sem local'), _m: multaAchado(a, i.n_empregados) })));
  const abertos = ach.filter(a => a.status !== 'resolvida');
  const venc = abertos.filter(a => a.prazo && a.prazo < hoje);
  const exp = somaMultasLista(abertos);
  // por área
  const areas = {}; ach.forEach(a => { const o = areas[a._area] || (areas[a._area] = { pendente: 0, andamento: 0, resolvida: 0 }); o[a.status]++; });
  const areaArr = Object.entries(areas).sort((x, y) => (y[1].pendente + y[1].andamento) - (x[1].pendente + x[1].andamento));
  const maxA = Math.max(1, ...areaArr.map(([, o]) => o.pendente + o.andamento + o.resolvida));
  // ranking NR
  const nrs = {}; ach.forEach(a => { if (!a.nr) return; const k = 'NR-' + String(a.nr.nr).padStart(2, '0'); const o = nrs[k] || (nrs[k] = { n: 0, ab: 0 }); o.n++; if (a.status !== 'resolvida') o.ab++; });
  const nrArr = Object.entries(nrs).sort((x, y) => y[1].n - x[1].n); const maxN = Math.max(1, ...nrArr.map(x => x[1].n));
  // vencidas por responsável
  const resp = {}; venc.forEach(a => { const k = a.responsavel || 'Sem responsável'; resp[k] = (resp[k] || 0) + 1; });
  // evolução mensal
  const evo = evolucao(ach);
  moldurPainel('dashboard', `
    <div class="cartao"><div class="lin">
      <div><label>Unidade</label><select id="fU"><option value="">Todas</option>${c.unidades.map(u => `<option ${u === f.unidade ? 'selected' : ''}>${esc(u)}</option>`).join('')}</select></div>
      <div><label>De</label><input type="date" id="fDe" value="${f.de}"></div><div><label>Até</label><input type="date" id="fAte" value="${f.ate}"></div>
      <button class="btn auto" id="fLimpa">Limpar</button></div></div>
    <div class="kpis">
      <div class="kpi"><span>Inspeções</span><b>${ins.length}</b></div>
      <div class="kpi"><span>Não conformidades</span><b>${ach.length}</b></div>
      <div class="kpi vm"><span>Pendentes</span><b>${ach.filter(a => a.status === 'pendente').length}</b></div>
      <div class="kpi lr"><span>Em andamento</span><b>${ach.filter(a => a.status === 'andamento').length}</b></div>
      <div class="kpi vd"><span>Resolvidas</span><b>${ach.filter(a => a.status === 'resolvida').length}</b></div>
      <div class="kpi vm"><span>Vencidas (prazo)</span><b>${venc.length}</b></div>
      <div class="kpi vm" style="grid-column:span 2"><span>Exposição a multas (itens em aberto)</span><b style="font-size:19px">${fmtMulta(exp)}</b></div>
    </div>
    <div class="duas">
      <div class="cartao"><h3>Situação por área / local</h3><div class="legenda"><span><i style="background:${COR.pendente}"></i>Pendente</span><span><i style="background:${COR.andamento}"></i>Em andamento</span><span><i style="background:${COR.resolvida}"></i>Resolvida</span></div>
        <div class="barras">${areaArr.map(([k, o]) => `<div class="bl"><span class="rot" title="${esc(k)}">${esc(k)}</span><div class="trilho" style="max-width:${(o.pendente + o.andamento + o.resolvida) / maxA * 100}%">${['pendente', 'andamento', 'resolvida'].map(s => o[s] ? `<div style="flex:${o[s]};background:${COR[s]}" title="${ROT_ACH[s]}: ${o[s]}"></div>` : '').join('')}</div><span>${o.pendente + o.andamento}/${o.pendente + o.andamento + o.resolvida}</span></div>`).join('') || '<p class="suave">Sem dados.</p>'}</div></div>
      <div class="cartao"><h3>NRs mais descumpridas</h3><div class="barras">${nrArr.map(([k, o]) => `<div class="bl"><span class="rot" style="width:70px;flex-basis:70px">${k}</span><div class="trilho" style="max-width:${o.n / maxN * 100}%"><div style="flex:${o.n - o.ab};background:${COR.resolvida}"></div><div style="flex:${o.ab};background:${COR.pendente}"></div></div><span>${o.n}</span></div>`).join('') || '<p class="suave">Vincule os achados a itens das NRs para ver o ranking.</p>'}</div></div>
    </div>
    <div class="cartao"><h3>Evolução das pendências e da exposição a multas</h3>${graficoEvolucao(evo)}</div>
    <div class="duas">
      <div class="cartao"><h3>Ações vencidas</h3>${venc.length ? `<table><tr><th>Item</th><th>Área</th><th>Responsável</th><th>Prazo</th><th></th></tr>${venc.sort((x, y) => x.prazo.localeCompare(y.prazo)).map(a => `<tr><td>${esc(a._i.unidade)} · ${fmtData(a._i.data)}</td><td>${esc(a._area)}</td><td>${esc(a.responsavel || '—')}</td><td style="color:var(--vermelho)">${fmtData(a.prazo)}</td><td><a href="#/painel/revisar/${a._i.id}/5">abrir</a></td></tr>`).join('')}</table>` : '<p class="suave">Nenhuma ação vencida.</p>'}</div>
      <div class="cartao"><h3>Vencidas por responsável</h3>${Object.keys(resp).length ? `<table>${Object.entries(resp).sort((x, y) => y[1] - x[1]).map(([k, v]) => `<tr><td>${esc(k)}</td><td><b>${v}</b></td></tr>`).join('')}</table>` : '<p class="suave">—</p>'}</div>
    </div>`);
  const ap = () => { f.unidade = $('#fU').value; f.de = $('#fDe').value; f.ate = $('#fAte').value; telaDashboard(); };
  $('#fU').onchange = ap; $('#fDe').onchange = ap; $('#fAte').onchange = ap; $('#fLimpa').onclick = () => { S.filtro = null; telaDashboard(); };
}
function somaMultasLista(l) { let min = 0, max = 0, alg = false; l.forEach(a => { if (a._m) { min += a._m.min; max += a._m.max; alg = true; } }); return alg ? { min, max } : null; }
function evolucao(ach) {
  if (!ach.length) return [];
  const datas = ach.map(a => a._i.data).sort(); const ini = datas[0].slice(0, 7); const fim = hojeISO().slice(0, 7);
  const out = []; let [y, m] = ini.split('-').map(Number);
  while (true) {
    const chave = `${y}-${String(m).padStart(2, '0')}`; if (chave > fim || out.length > 60) break;
    const fimMes = new Date(y, m, 0); const fm = `${chave}-${String(fimMes.getDate()).padStart(2, '0')}`;
    const ab = ach.filter(a => a._i.data <= fm && !(a.status === 'resolvida' && (a.data_resolucao || a._i.data) <= fm));
    const novas = ach.filter(a => a._i.data.slice(0, 7) === chave).length;
    const resol = ach.filter(a => a.status === 'resolvida' && (a.data_resolucao || '').slice(0, 7) === chave).length;
    const e = somaMultasLista(ab);
    out.push({ rot: MESES[m - 1] + '/' + String(y).slice(2), abertas: ab.length, novas, resol, exp: e ? (e.min + e.max) / 2 : 0 });
    m++; if (m > 12) { m = 1; y++; }
  }
  return out;
}
function graficoEvolucao(d) {
  if (!d.length) return '<p class="suave">Sem dados ainda.</p>';
  const W = 860, H = 240, L = 40, R = 70, T = 14, B = 30, w = W - L - R, h = H - T - B;
  const maxQ = Math.max(1, ...d.map(x => Math.max(x.abertas, x.novas, x.resol))), maxE = Math.max(1, ...d.map(x => x.exp));
  const bw = w / d.length; const x = i => L + bw * i + bw / 2; const yq = v => T + h - v / maxQ * h; const ye = v => T + h - v / maxE * h;
  const k = v => v >= 1000 ? (v / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 0 }) + ' mil' : Math.round(v);
  let s = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;font-size:11px">`;
  for (let g = 0; g <= 4; g++) { const yy = T + h * g / 4; s += `<line x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}" stroke="#e5e9ef"/><text x="${L - 6}" y="${yy + 4}" text-anchor="end" fill="#5d6b7e">${Math.round(maxQ * (4 - g) / 4)}</text><text x="${W - R + 6}" y="${yy + 4}" fill="#b3261e">R$ ${k(maxE * (4 - g) / 4)}</text>`; }
  d.forEach((p, i) => {
    const b = Math.min(18, bw / 3);
    s += `<rect x="${x(i) - b}" y="${yq(p.novas)}" width="${b}" height="${T + h - yq(p.novas)}" fill="#14233A" opacity=".8"><title>Novas: ${p.novas}</title></rect>`;
    s += `<rect x="${x(i)}" y="${yq(p.resol)}" width="${b}" height="${T + h - yq(p.resol)}" fill="${COR.resolvida}"><title>Resolvidas: ${p.resol}</title></rect>`;
    s += `<text x="${x(i)}" y="${H - 10}" text-anchor="middle" fill="#5d6b7e">${p.rot}</text>`;
  });
  s += `<polyline fill="none" stroke="${COR.andamento}" stroke-width="3" points="${d.map((p, i) => x(i) + ',' + yq(p.abertas)).join(' ')}"/>`;
  s += `<polyline fill="none" stroke="#b3261e" stroke-width="2" stroke-dasharray="6 4" points="${d.map((p, i) => x(i) + ',' + ye(p.exp)).join(' ')}"/>`;
  d.forEach((p, i) => { s += `<circle cx="${x(i)}" cy="${yq(p.abertas)}" r="4" fill="${COR.andamento}"><title>Em aberto no fim do mês: ${p.abertas}</title></circle>`; });
  s += '</svg>';
  return s + `<div class="legenda"><span><i style="background:#14233A"></i>Novas no mês</span><span><i style="background:${COR.resolvida}"></i>Resolvidas no mês</span><span><i style="background:${COR.andamento}"></i>Em aberto no fim do mês</span><span><i style="background:#b3261e"></i>Exposição a multas em aberto (média da faixa, eixo da direita)</span></div>`;
}

/* ---------- configurações ---------- */
function telaConfig() {
  const c = clienteAtivo(); const m = S.geral.multas;
  const lista = (campo, titulo) => `<div><label>${titulo}</label><textarea data-lista="${campo}" rows="6">${esc((c[campo] || []).join('\n'))}</textarea><div class="suave">Um por linha</div></div>`;
  moldurPainel('config', `
    <div class="cartao"><h2>Clientes</h2><p class="suave">A logo do cliente ativo aparece à esquerda do topo e do relatório; a logo da ENGIEPREV fica sempre à direita.</p>
      <div class="lin"><div><label>Cliente ativo</label><select id="cfCli">${S.geral.clientes.map(x => `<option value="${esc(x.id)}" ${x.id === c.id ? 'selected' : ''}>${esc(x.nome)}</option>`).join('')}</select></div>
      <button class="btn auto" id="cfNovo">+ Novo cliente</button></div></div>
    <div class="cartao"><h3>Dados do cliente ativo</h3>
      <div class="lin"><div><label>Nome do cliente</label><input type="text" id="cfNome" value="${esc(c.nome)}"></div>
        <div class="auto" style="text-align:center"><label>Logo</label>${c.logo ? `<img src="${esc(c.logo)}" style="max-height:60px;max-width:180px;display:block;margin:4px auto">` : '<div class="suave">sem logo</div>'}
        <label class="btn peq">Trocar logo<input type="file" accept="image/*" hidden id="cfLogo"></label></div></div>
      <div class="grade" style="margin-top:8px">${lista('unidades', 'Unidades')}${lista('locais', 'Locais')}${lista('setores', 'Setores / áreas')}${lista('responsaveis', 'Responsáveis')}</div>
      <div class="lin" style="margin-top:12px"><button class="btn prim auto" id="cfSalvar">Salvar cliente</button><span></span>${S.geral.clientes.length > 1 ? '<button class="btn perigo auto" id="cfExcluir">Excluir cliente</button>' : ''}</div></div>
    <div class="cartao"><h3>Parâmetros de multas (NR-28)</h3><p class="suave">Atualize quando o Ministério do Trabalho publicar o reajuste anual.</p>
      <div class="lin"><div><label>Fator de conversão do Anexo I para R$</label><input type="number" step="0.000001" id="cfFator" value="${m.fatorBTN}"></div>
      <div><label>NR-31: valor por trabalhador (R$)</label><input type="number" step="0.01" id="cfRural" value="${m.valorRural}"></div>
      <div><label>Referência</label><input type="text" id="cfRef" value="${esc(m.referencia)}"></div></div>
      <p class="suave">Com o fator atual: grau 1, até 10 empregados = ${brl(630 * m.fatorBTN)}; grau 4, mais de 1000 empregados = até ${brl(6304 * m.fatorBTN)}.</p>
      <button class="btn prim" id="cfMultas">Salvar parâmetros</button></div>
    <div class="cartao"><h3>Usuários</h3>${MODO_DEMO ? '<p class="suave">No modo demonstração não há usuários. Depois que o banco de dados for conectado, os técnicos são cadastrados no Supabase (veja o LEIA-ME).</p>' : '<p class="suave">Os usuários (técnicos e coordenadores) são cadastrados no painel do Supabase, conforme o LEIA-ME.</p>'}</div>
    <div class="cartao"><h3>Cópia de segurança</h3><p class="suave">Baixe todos os dados deste aparelho em um arquivo (sem as fotos).</p><button class="btn" id="cfBackup">Baixar cópia (JSON)</button></div>`);
  $('#cfCli').onchange = e => { localStorage.setItem('clienteAtivo', e.target.value); atualizarTopo(); telaConfig(); };
  $('#cfNovo').onclick = async () => {
    const n = (prompt('Nome do novo cliente:') || '').trim(); if (!n) return;
    const novo = { id: uid(), nome: n, logo: '', unidades: [], locais: ['Campo', 'Oficina', 'Almoxarifado', 'Escritório'], setores: [], responsaveis: [] };
    S.geral.clientes.push(novo); localStorage.setItem('clienteAtivo', novo.id); await salvarGeral(); telaConfig(); toast('Cliente criado. Envie a logo e cadastre as unidades.');
  };
  $('#cfLogo').onchange = async e => { const f = e.target.files[0]; if (!f) return; c.logo = await arquivoParaDataURL(f); await salvarGeral(); telaConfig(); toast('Logo atualizada.'); };
  $('#cfSalvar').onclick = async () => {
    c.nome = $('#cfNome').value.trim() || c.nome;
    $$('[data-lista]').forEach(t => c[t.dataset.lista] = t.value.split('\n').map(s => s.trim()).filter(Boolean));
    await salvarGeral(); toast('Cliente salvo.'); telaConfig();
  };
  const ex = $('#cfExcluir'); if (ex) ex.onclick = async () => {
    if (listaInspecoes(i => i.cliente_id === c.id).length) { alert('Este cliente tem inspeções registradas e não pode ser excluído.'); return; }
    if (!confirm('Excluir o cliente ' + c.nome + '?')) return;
    S.geral.clientes = S.geral.clientes.filter(x => x !== c); localStorage.removeItem('clienteAtivo'); await salvarGeral(); telaConfig();
  };
  $('#cfMultas').onclick = async () => { m.fatorBTN = +$('#cfFator').value || m.fatorBTN; m.valorRural = +$('#cfRural').value || m.valorRural; m.referencia = $('#cfRef').value; await salvarGeral(); toast('Parâmetros salvos.'); telaConfig(); };
  $('#cfBackup').onclick = () => {
    const blob = new Blob([JSON.stringify({ geral: S.geral, inspecoes: [...S.inspecoes.values()] }, null, 1)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'inspecoes-sst-' + hojeISO() + '.json'; a.click();
  };
}

/* ===================== roteador ===================== */
function rotear() {
  atualizarBarra(); atualizarTopo();
  const h = location.hash || '#/';
  if (!S.sessao) { if (h !== '#/login') location.hash = '#/login'; telaLogin(); return; }
  const p = h.slice(2).split('/');
  const coord = S.sessao.papel === 'coordenador';
  window.scrollTo(0, 0);
  if (p[0] === 'campo' && p[1] === 'ver') return telaVerCampo(p[2]);
  if (p[0] === 'campo' && p[1]) return telaNovaInspecao(p[1]);
  if (p[0] === 'painel' && coord) {
    if (p[1] === 'registros') return telaRegistros(false);
    if (p[1] === 'historico') return telaRegistros(true);
    if (p[1] === 'revisar') return telaRevisar(p[2], p[3]);
    if (p[1] === 'config') return telaConfig();
    return telaDashboard();
  }
  if (p[0] === 'relatorio' && coord) return telaRelatorio(p[1]);
  if (h !== '#/campo') { location.hash = '#/campo'; return; }
  telaCampo();
}
window.addEventListener('hashchange', rotear);

/* ===================== início ===================== */
(async function iniciar() {
  await DB.abrir();
  S.geral = (await DB.get('kv', 'geral')) || GERAL_PADRAO();
  if (!S.geral.multas) S.geral.multas = GERAL_PADRAO().multas;
  (await DB.all('inspecoes')).forEach(i => S.inspecoes.set(i.id, i));
  iniciarSupabase();
  S.sessao = (await DB.get('kv', 'sessao')) || null;
  if (S.sessao && sb && navigator.onLine) { const { data } = await sb.auth.getSession(); if (!data.session) { S.sessao = null; } }
  rotear();
  sincronizar();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => { });
})();
