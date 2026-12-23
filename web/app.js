/* SIGPAR-SMAS — frontend F3 */
const firebaseConfig = {
  apiKey: "AIzaSyA2Yv8ZXiQKJMUDRdRqbzrIWGR68HEMGqA",
  authDomain: "sigpar-smas.firebaseapp.com",
  projectId: "sigpar-smas",
  storageBucket: "sigpar-smas.firebasestorage.app",
  messagingSenderId: "1073163291626",
  appId: "1:1073163291626:web:3a7c9e9c31f62d57b50093"
};

const DEV_LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname);

const API_BASE = location.hostname.startsWith("sigpar-staging.")
  ? "https://sigpar-staging.152.53.195.232.nip.io"
  : (location.hostname.endsWith(".web.app") || location.hostname.endsWith(".firebaseapp.com"))
    ? "https://sigpar.152.53.195.232.nip.io"
    : "http://127.0.0.1:3103";

const state = {
  me: null,
  ctx: null,
  detail: null,
  editId: null,
  lastPdf: null,
  temLanches: false,
  ultimaConsulta: {}
};

const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (m) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;"
}[m]));
const escAttr = (v) => esc(v).replace(/"/g, "&quot;");
const num = (v) => {
  if (v === "" || v === null || v === undefined) return null;
  const n = Number(String(v).replace(",", "."));
  return Number.isFinite(n) ? n : null;
};
const intNum = (v) => {
  const n = num(v);
  return n === null ? null : Math.round(n);
};
const pct = (v, casas = 2) => (v === null || v === undefined || !Number.isFinite(v)) ? "—" : `${v.toFixed(casas)}%`;
const razao = (exec, prev) => (prev !== null && prev > 0 && exec !== null) ? (exec / prev) * 100 : null;
const mesCurto = (v) => String(v || "").slice(0, 7).replace(/^(\d{4})-(\d{2})$/, "$2/$1");

let auth = null;
if (!DEV_LOCAL && typeof firebase !== "undefined") {
  try {
    firebase.initializeApp(firebaseConfig);
    auth = firebase.auth();
  } catch (e) {
    console.warn("Firebase indisponível; seguindo sem autenticação.", e);
  }
}

function setStatus(msg) { $("statusMsg").textContent = msg || ""; }
function setConsultaStatus(msg) { $("consultaStatus").textContent = msg || ""; }
function setFormStatus(msg, erro = false) {
  const el = $("formStatus");
  el.textContent = msg || "";
  el.className = "small " + (erro ? "text-danger" : "text-success");
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (auth?.currentUser) {
    headers.Authorization = "Bearer " + await auth.currentUser.getIdToken(true);
  }
  const resp = await fetch(API_BASE + path, { ...options, headers });
  const text = await resp.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!resp.ok) {
    const err = new Error("HTTP " + resp.status);
    err.status = resp.status;
    err.data = data;
    throw err;
  }
  return data;
}

async function apiJson(path, options = {}) {
  return api(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) }
  });
}

async function baixarPdf(id) {
  try {
    const headers = {};
    if (auth?.currentUser) {
      headers.Authorization = "Bearer " + await auth.currentUser.getIdToken(true);
    }
    const resp = await fetch(`${API_BASE}/lancamentos/${id}/pdf`, { headers });
    if (!resp.ok) throw new Error("HTTP " + resp.status);
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    let nome = `Relatorio_${id}.pdf`;
    const linha = (state.ultimosResultados || []).find((r) => r.id === id);
    if (linha?.legacy_id) nome = `Relatorio_${linha.legacy_id}.pdf`;
    a.download = nome;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  } catch (e) {
    setFormStatus("Falha ao baixar PDF: " + e.message, true);
  }
}

function mostrarPdf(id) {
  state.lastPdf = id;
  $("btnPdf").classList.remove("hidden");
}

function esconderPdf() {
  state.lastPdf = null;
  $("btnPdf").classList.add("hidden");
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------
async function entrar() {
  if (DEV_LOCAL) {
    await carregarMe();
    return;
  }
  if (!auth) {
    $("loginMsg").textContent = "Não foi possível inicializar a autenticação. Recarregue a página.";
    return;
  }
  const provider = new firebase.auth.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  try {
    await auth.signInWithPopup(provider);
  } catch (e) {
    console.warn("popup falhou, usando redirect", e);
    await auth.signInWithRedirect(provider);
  }
}

async function carregarMe() {
  const me = await apiJson("/me");
  if (DEV_LOCAL) {
    // No dev sem login, garante o contexto de acesso de administrador.
    me.perfil = "admin";
    me.unidade_padrao_id = me.unidade_padrao_id || 1;
    if (!Array.isArray(me.unidades_permitidas) || !me.unidades_permitidas.length) {
      me.unidades_permitidas = [{ unidade_id: 1, nome: "NÍVEL CENTRAL" }];
    }
  }
  state.me = me;
  $("userEmail").textContent = me.email;
  $("btnLogout").classList.toggle("hidden", DEV_LOCAL || !auth);
  $("loginCard").classList.add("hidden");
  $("appArea").classList.remove("hidden");
  preencherUnidades(me.unidades_permitidas || []);
  loadRecent();
}

function preencherUnidades(unidades) {
  const lista = [...unidades].sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
  const selects = [$("selUnidade"), $("consultaUnidade"), $("consolUnidade")];
  for (const sel of selects) {
    sel.innerHTML = "";
    if (sel.id === "consolUnidade") {
      const todas = document.createElement("option");
      todas.value = "";
      todas.textContent = "Todas as unidades permitidas";
      sel.appendChild(todas);
    }
    for (const u of lista) {
      const opt = document.createElement("option");
      opt.value = u.unidade_id;
      opt.textContent = u.nome;
      sel.appendChild(opt);
    }
  }
  const pref = state.me?.unidade_padrao_id;
  if (pref && lista.some((u) => u.unidade_id === pref)) {
    $("selUnidade").value = String(pref);
    $("consultaUnidade").value = String(pref);
  }
  if (!$("inpMes").value) {
    const now = new Date();
    const atual = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    $("inpMes").value = atual;
    $("consultaMes").value = atual;
    $("consolMes").value = atual;
  }
  carregarContexto();
}

// ---------------------------------------------------------------------------
// Contexto e render
// ---------------------------------------------------------------------------
async function carregarContexto() {
  const unidadeId = Number($("selUnidade").value);
  const mes = $("inpMes").value;
  if (!unidadeId || !mes) {
    setStatus("Selecione a unidade e o mês de referência.");
    return;
  }
  try {
    setStatus("Carregando unidade...");
    state.ctx = await apiJson(`/unidades/${unidadeId}/contexto`);
    renderForm();
    setStatus("");
  } catch (e) {
    setStatus("Erro ao carregar: " + (e.data?.detail || e.message));
  }
}

function renderForm() {
  const ctx = state.ctx;
  if (!ctx) return;
  $("form").classList.remove("hidden");
  renderInfo();
  renderLanches();
  renderPostos();
  renderInsumos();
  renderVeiculos();
  renderNotasVeiculos();
  renderKit();
  renderCentral();
  preencherCabecalho(state.detail);
}

function renderInfo() {
  const u = state.ctx.unidade;
  const item = state.ctx.item || {};
  $("inpTipoUnidade").value = u.tipo || "-";
  const campos = [
    ["Item", item.codigo],
    ["Instituição parceira", item.instituicao],
    ["CNPJ", item.cnpj],
    ["Nº do Termo", item.instrumento],
    ["Vigência", (item.vigencia_inicio || item.vigencia_fim)
      ? `${mesCurto(item.vigencia_inicio) || "-"} a ${mesCurto(item.vigencia_fim) || "-"}`
      : null],
    ["Processo Administrativo", item.processo_instrutivo],
    ["Objeto", item.objeto]
  ];
  $("infoInstrumento").innerHTML = campos.map(([rotulo, valor]) => `
    <dt class="col-sm-3 col-lg-2 fw-bold">${esc(rotulo)}</dt>
    <dd class="col-sm-9 col-lg-10">${valor ? esc(valor) : '<span class="muted">Não informado</span>'}</dd>
  `).join("");
}

function renderLanches() {
  const u = state.ctx.unidade;
  const detalhe = state.detail?.lanches || [];
  const tem = (u.lanches_previstos || 0) > 0 || detalhe.length > 0;
  state.temLanches = tem;
  $("secLanches").classList.toggle("hidden", !tem);
  $("lanchesNa").classList.toggle("hidden", tem);
  if (tem) {
    const l = detalhe[0] || {};
    const hasDetail = detalhe.length > 0;
    const prev = intNum(l.previsto ?? u.lanches_previstos ?? "");
    const exec = hasDetail ? intNum(l.executado) : prev;
    $("inpLanchesPrev").value = prev ?? "";
    $("inpLanchesExec").value = exec ?? "";
    // em edição, não sobrescrever valores salvos automaticamente
    $("inpLanchesExec").dataset.touched = hasDetail ? "1" : "";
  } else {
    $("inpLanchesExec").dataset.touched = "";
  }
  wireLanchesDefaults();
  atualizarAtingLanches();
}

function atualizarAtingLanches() {
  const valor = razao(num($("inpLanchesExec").value), num($("inpLanchesPrev").value));
  $("inpAtingLanches").value = pct(valor);
}

function wireLanchesDefaults() {
  const prev = $("inpLanchesPrev");
  const exec = $("inpLanchesExec");
  if (!prev || !exec || prev.dataset.wired) return;
  prev.dataset.wired = "1";
  prev.addEventListener("input", () => {
    if (exec.dataset.touched !== "1") exec.value = prev.value;
    atualizarAtingLanches();
    syncKitDefaultsFromMeta();
  });
  exec.addEventListener("input", () => {
    exec.dataset.touched = "1";
    atualizarAtingLanches();
    syncKitDefaultsFromMeta();
  });
}

function renderPostos() {
  const tbody = $("tbodyPostos");
  const postos = state.ctx.postos || [];
  if (!postos.length) {
    tbody.innerHTML = '<tr><td colspan="4" class="text-muted">Sem postos cadastrados.</td></tr>';
    atualizarPessoal();
    return;
  }
  const detalhe = new Map((state.detail?.postos || []).map((p) => [p.posto_id, p]));
  const admin = state.me?.perfil === "admin";
  tbody.innerHTML = postos.map((p) => {
    const hasDetail = detalhe.has(p.id);
    const d = detalhe.get(p.id) || {};
    const ocupado = (hasDetail ? !!d.ocupado : true) ? "checked" : "";
    const desempenho = d.desempenho || "Satisfatório";
    const licenca = d.licenca_medica || "Não";
    const licencaCell = admin
      ? `<select class="form-select form-select-sm sel-licenca">
        <option value="-">-</option><option value="Sim"${licenca === "Sim" ? " selected" : ""}>Sim</option>
        <option value="Não"${licenca === "Não" ? " selected" : ""}>Não</option></select>`
      : `<span class="text-muted">Restrito</span>`;
    return `<tr data-posto-id="${p.id}">
      <td>${esc(p.nome)}</td>
      <td class="text-center"><input type="checkbox" class="form-check-input chk-ocupado" ${ocupado}></td>
      <td>${licencaCell}</td>
      <td><select class="form-select form-select-sm sel-desempenho">
        <option value="-">-</option>
        <option value="Satisfatório"${desempenho === "Satisfatório" ? " selected" : ""}>Satisfatório</option>
        <option value="Parcialmente satisfatório"${desempenho === "Parcialmente satisfatório" ? " selected" : ""}>Parcialmente satisfatório</option>
        <option value="Insatisfatório"${desempenho === "Insatisfatório" ? " selected" : ""}>Insatisfatório</option>
      </select></td></tr>`;
  }).join("");
  tbody.querySelectorAll("tr[data-posto-id]").forEach((tr) => {
    const chk = tr.querySelector(".chk-ocupado");
    chk.addEventListener("change", () => { syncPosto(tr); atualizarPessoal(); });
    tr.querySelector(".sel-desempenho").addEventListener("change", atualizarPessoal);
    syncPosto(tr);
  });
  atualizarPessoal();
}

function syncPosto(tr) {
  const chk = tr.querySelector(".chk-ocupado");
  const lic = tr.querySelector(".sel-licenca");
  const des = tr.querySelector(".sel-desempenho");
  if (!chk || !des) return;
  if (lic) lic.disabled = !chk.checked;
  des.disabled = !chk.checked;
  if (!chk.checked) {
    if (lic) lic.value = "-";
    des.value = "-";
  } else {
    if (lic && lic.value === "-") lic.value = "Não";
    if (des.value === "-") des.value = "Satisfatório";
  }
}

function atualizarPessoal() {
  const linhas = [...document.querySelectorAll("#tbodyPostos tr[data-posto-id]")];
  const total = linhas.length;
  const ocupados = linhas.filter((tr) => tr.querySelector(".chk-ocupado")?.checked).length;
  const satisfatorios = linhas.filter((tr) =>
    tr.querySelector(".chk-ocupado")?.checked &&
    tr.querySelector(".sel-desempenho")?.value === "Satisfatório"
  ).length;
  const pctOcup = razao(ocupados, total);
  const pctDesem = razao(satisfatorios, ocupados);
  $("totalPessoal").textContent = `Totalizador — postos: ${total} | ocupados: ${ocupados} (${pct(pctOcup)}) | desempenho satisfatório: ${satisfatorios} de ${ocupados} (${pct(pctDesem)})`;
}

function renderInsumos() {
  const tbody = $("tbodyInsumos");
  const insumos = state.ctx.insumos || [];
  if (!insumos.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="text-muted">Sem insumos cadastrados para este tipo de unidade.</td></tr>';
    atualizarInsumos();
    return;
  }
  const detalhe = new Map((state.detail?.insumos || []).map((i) => [i.insumo_id, i]));
  tbody.innerHTML = insumos.map((i) => {
    const hasDetail = detalhe.has(i.id);
    const d = detalhe.get(i.id) || {};
    const prev = intNum(d.previsto ?? i.previsao ?? "");
    const exec = hasDetail ? intNum(d.executado) : prev;
    return `<tr data-insumo-id="${i.id}">
      <td>${esc(i.subitem || "-")}</td>
      <td>${esc(i.descricao)}</td>
      <td><input type="number" step="1" min="0" inputmode="numeric" class="form-control form-control-sm inp-prev" value="${prev ?? ""}"></td>
      <td><input type="number" step="1" min="0" inputmode="numeric" class="form-control form-control-sm inp-exec" value="${exec ?? ""}"></td>
      <td class="cell-ating text-end">—</td>
    </tr>`;
  }).join("");
  tbody.querySelectorAll("tr[data-insumo-id]").forEach((tr) => {
    const prevInp = tr.querySelector(".inp-prev");
    const execInp = tr.querySelector(".inp-exec");
    prevInp.addEventListener("input", () => {
      // mantém executado igual ao previsto por padrão quando o usuário ajusta o previsto
      if (execInp.dataset.touched !== "1") execInp.value = prevInp.value;
      atualizarInsumos();
    });
    execInp.addEventListener("input", () => {
      execInp.dataset.touched = "1";
      atualizarInsumos();
    });
  });
  atualizarInsumos();
}

function atualizarInsumos() {
  let somaPonderada = 0;
  let somaPesos = 0;
  document.querySelectorAll("#tbodyInsumos tr[data-insumo-id]").forEach((tr) => {
    const prev = num(tr.querySelector(".inp-prev").value);
    const exec = num(tr.querySelector(".inp-exec").value);
    const ating = razao(exec, prev);
    tr.querySelector(".cell-ating").textContent = pct(ating);
    if (ating !== null && prev > 0) {
      somaPonderada += ating * prev;
      somaPesos += prev;
    }
  });
  const media = somaPesos > 0 ? somaPonderada / somaPesos : null;
  $("mediaInsumos").textContent = `Média ponderada global: ${pct(media)}`;
}

function renderVeiculos() {
  const tbody = $("tbodyVeiculos");
  const veiculos = state.ctx.veiculos || [];
  if (!veiculos.length) {
    tbody.innerHTML = '<tr><td colspan="4" class="text-muted">Sem veículos cadastrados para esta unidade.</td></tr>';
    return;
  }
  const detalhe = new Map((state.detail?.veiculos || []).map((v) => [v.veiculo_id, v]));
  tbody.innerHTML = veiculos.map((v) => {
    const hasDetail = detalhe.has(v.id);
    const d = detalhe.get(v.id) || {};
    const prev = intNum(d.previsto);
    const exec = hasDetail ? intNum(d.executado) : prev;
    return `<tr data-veiculo-id="${v.id}">
      <td>${esc(v.nome)}</td>
      <td><input type="number" step="1" min="0" inputmode="numeric" class="form-control form-control-sm inp-veic-prev" value="${prev ?? ""}"></td>
      <td><input type="number" step="1" min="0" inputmode="numeric" class="form-control form-control-sm inp-veic-exec" value="${exec ?? ""}"></td>
      <td class="cell-veic-ating text-end">—</td>
    </tr>`;
  }).join("");
  tbody.querySelectorAll("tr[data-veiculo-id]").forEach((tr) => {
    const prevInp = tr.querySelector(".inp-veic-prev");
    const execInp = tr.querySelector(".inp-veic-exec");
    const recalc = () => {
      const prev = num(prevInp.value);
      const exec = num(execInp.value);
      tr.querySelector(".cell-veic-ating").textContent = pct(razao(exec, prev));
    };
    prevInp.addEventListener("input", () => {
      if (execInp.dataset.touched !== "1") execInp.value = prevInp.value;
      recalc();
    });
    execInp.addEventListener("input", () => { execInp.dataset.touched = "1"; recalc(); });
    recalc();
  });
}

function renderNotasVeiculos() {
  const tbody = $("tbodyNotasVeiculos");
  const avaliacoes = state.ctx.avaliacoes_servico || [];
  if (!avaliacoes.length) {
    tbody.innerHTML = '<tr><td colspan="4" class="text-muted">Sem histórico de avaliações para esta unidade.</td></tr>';
    return;
  }
  tbody.innerHTML = avaliacoes.map((a) => `<tr>
    <td>${esc(a.criterio || "-")}</td>
    <td>${esc(mesCurto(a.referencia_mes))}</td>
    <td class="text-end">${esc(a.media ?? "-")}</td>
    <td class="text-end">${pct(num(a.satisfacao))}</td>
  </tr>`).join("");
}

function renderKit() {
  const mostrar = state.temLanches && ((state.ctx.kit || []).length > 0 || (state.detail?.kit || []).length > 0);
  $("secKit").classList.toggle("hidden", !mostrar);
  if (!mostrar) return;
  const detalhePorItem = new Map((state.detail?.kit || []).map((k) => [k.item, k]));
  const catalogo = state.ctx.kit || [];
  const itens = catalogo.map((k) => k.descricao);
  for (const k of state.detail?.kit || []) if (!itens.includes(k.item)) itens.push(k.item);
  const metaExec = intNum($("inpLanchesExec").value) ?? intNum(state.ctx.unidade.lanches_previstos) ?? 0;
  $("tbodyKit").innerHTML = itens.map((item) => {
    const hasDetail = detalhePorItem.has(item);
    const d = detalhePorItem.get(item) || {};
    const qtd = hasDetail ? intNum(d.quantitativo) : metaExec;
    const conf = hasDetail ? intNum(d.conformidade) : qtd;
    const pctVal = (qtd !== null && qtd > 0 && conf !== null) ? (conf / qtd) * 100 : (hasDetail ? num(d.percentual) : (qtd === 0 ? null : 100));
    const touched = hasDetail ? ' data-touched="1"' : "";
    return `<tr data-item="${escAttr(item)}">
      <td>${esc(item)}</td>
      <td><input type="number" step="1" min="0" inputmode="numeric" class="form-control form-control-sm inp-kit-qtd" value="${qtd ?? ""}"${touched}></td>
      <td><input type="number" step="1" min="0" inputmode="numeric" class="form-control form-control-sm inp-kit-conf" value="${conf ?? ""}"${touched}></td>
      <td><input type="text" class="form-control form-control-sm inp-kit-pct" value="${pct(pctVal)}" readonly tabindex="-1"></td>
      <td><input type="text" class="form-control form-control-sm inp-kit-obs" value="${escAttr(d.obs || "")}"></td>
    </tr>`;
  }).join("");
  $("tbodyKit").querySelectorAll("tr[data-item]").forEach((tr) => {
    const qtdInp = tr.querySelector(".inp-kit-qtd");
    const confInp = tr.querySelector(".inp-kit-conf");
    const pctInp = tr.querySelector(".inp-kit-pct");
    const recalc = () => {
      const q = intNum(qtdInp.value);
      const c = intNum(confInp.value);
      pctInp.value = pct((q !== null && q > 0 && c !== null) ? (c / q) * 100 : null);
    };
    qtdInp.addEventListener("input", () => {
      qtdInp.dataset.touched = "1";
      if (confInp.dataset.touched !== "1") confInp.value = qtdInp.value;
      recalc();
    });
    confInp.addEventListener("input", () => { confInp.dataset.touched = "1"; recalc(); });
    recalc();
  });
}

function syncKitDefaultsFromMeta() {
  const metaExec = intNum($("inpLanchesExec").value);
  if (metaExec === null) return;
  document.querySelectorAll("#tbodyKit tr[data-item]").forEach((tr) => {
    const qtdInp = tr.querySelector(".inp-kit-qtd");
    const confInp = tr.querySelector(".inp-kit-conf");
    if (!qtdInp || !confInp) return;
    if (qtdInp.dataset.touched !== "1") {
      qtdInp.value = metaExec;
      if (confInp.dataset.touched !== "1") confInp.value = metaExec;
      const q = intNum(qtdInp.value);
      const c = intNum(confInp.value);
      tr.querySelector(".inp-kit-pct").value = pct((q !== null && q > 0 && c !== null) ? (c / q) * 100 : null);
    }
  });
}

const AVALIACOES = [
  { coord: "Gestão de Pessoas", itens: [
    ["1. CSIMAS — Capacidade de Contratação", "nota1"],
    ["2. CSIMAS — Adimplência", "nota2"],
    ["8. CSIMAS — Ergon", "nota8"]
  ]},
  { coord: "Operações / Logística", itens: [
    ["3. COP — Insumos", "nota3"],
    ["4. COP — Veículos", "nota4"],
    ["9. COP — Motoristas", "nota9"]
  ]},
  { coord: "Infraestrutura / Aluguel", itens: [
    ["5. CIN — Aluguéis", "nota5"]
  ]},
  { coord: "Prestação de Contas", itens: [
    ["6. CCPAR — Prestação", "nota6"],
    ["7. CCPAR — Diligência", "nota7"],
    ["10. CCPAR — SIAFIC", "nota10"],
    ["11. CCPAR — Osinfo", "nota11"]
  ]}
];

function renderCentral() {
  const central = Boolean(state.ctx.pode_central);
  $("secLocacao").classList.toggle("hidden", !central);
  $("secNutri").classList.toggle("hidden", !central);
  if (!central) {
    $("avaliacaoBox").innerHTML = "";
    $("tbodyLocacao").innerHTML = "";
    $("inpObsNutri").value = "";
    return;
  }

  const locDetalhe = new Map((state.detail?.locacao || []).map((l) => [l.unidade_locacao, l]));
  const unidades = state.ctx.unidades_aluguel || [];
  const nomes = unidades.map((u) => u.nome);
  for (const l of state.detail?.locacao || []) if (!nomes.includes(l.unidade_locacao)) nomes.push(l.unidade_locacao);
  $("tbodyLocacao").innerHTML = nomes.length
    ? nomes.map((nome) => {
        const d = locDetalhe.get(nome) || {};
        const reg = d.controle_regularizacao || "Não";
        return `<tr data-loc-unidade="${escAttr(nome)}">
          <td>${esc(nome)}</td>
          <td><input type="date" class="form-control form-control-sm inp-loc-data" value="${d.data_autorizo || ""}"></td>
          <td><input type="number" step="1" class="form-control form-control-sm inp-loc-dias" value="${d.dias_corridos ?? ""}"></td>
          <td><select class="form-select form-select-sm sel-loc-reg">
            <option value="Não"${reg === "Não" ? " selected" : ""}>Não</option>
            <option value="Sim"${reg === "Sim" ? " selected" : ""}>Sim</option></select></td>
          <td><input type="text" class="form-control form-control-sm inp-loc-nota" value="${escAttr(d.nota || "")}"></td>
        </tr>`;
      }).join("")
    : '<tr><td colspan="5" class="text-muted">Sem unidades de locação cadastradas.</td></tr>';

  const av = state.detail?.avaliacao_central || {};
  $("avaliacaoBox").innerHTML = AVALIACOES.map(({ coord, itens }) => `
    <div class="col-md-6 col-xl-3">
      <fieldset class="coord-box h-100">
        <legend class="coord-title">${esc(coord)}</legend>
        ${itens.map(([label, key]) => `
          <div class="mb-2">
            <label class="form-label small" for="av-${key}">${esc(label)}</label>
            <input type="number" min="0" max="10" step="0.01" id="av-${key}" class="form-control form-control-sm inp-aval" data-key="${key}" value="${av[key] ?? ""}">
          </div>`).join("")}
      </fieldset>
    </div>`).join("");
  $("inpObsNutri").value = av.obs_nutricionista || state.detail?.lancamento?.obs_nutricionista || "";
}

function setSelectValue(sel, value) {
  const v = value || "";
  const opts = [...sel.options];
  if (v && !opts.some((o) => o.value === v)) {
    const opt = document.createElement("option");
    opt.value = v;
    opt.textContent = v;
    sel.appendChild(opt);
  }
  sel.value = v;
}

function preencherCabecalho(detalhe) {
  const l = detalhe?.lancamento;
  if (!l) {
    $("selParecer").value = "";
    $("txtObs").value = "";
    $("txtDesc").value = "";
    $("txtAnalise").value = "";
    $("selClassificacao").value = "";
    $("inpObsNutri").value = "";
    return;
  }
  setSelectValue($("selParecer"), l.parecer_opcao);
  $("txtObs").value = l.observacoes || "";
  $("txtDesc").value = l.descricao_atividades || "";
  $("txtAnalise").value = l.analise_atividades || "";
  setSelectValue($("selClassificacao"), l.classificacao);
  $("inpObsNutri").value = detalhe?.avaliacao_central?.obs_nutricionista || l.obs_nutricionista || "";
}

// ---------------------------------------------------------------------------
// Coleta e save
// ---------------------------------------------------------------------------
function coletarPayload() {
  const unidadeId = Number($("selUnidade").value);
  const mes = $("inpMes").value;
  const admin = state.me?.perfil === "admin";
  const detalhePostos = [...document.querySelectorAll("#tbodyPostos tr[data-posto-id]")].map((tr) => {
    const chk = tr.querySelector(".chk-ocupado");
    const ocupado = chk.checked;
    const lic = tr.querySelector(".sel-licenca");
    return {
      posto_id: Number(tr.dataset.postoId),
      ocupado,
      desempenho: ocupado ? tr.querySelector(".sel-desempenho").value : null,
      licenca_medica: admin && ocupado && lic ? lic.value : null
    };
  });
  const detalheInsumos = [...document.querySelectorAll("#tbodyInsumos tr[data-insumo-id]")].map((tr) => ({
    insumo_id: Number(tr.dataset.insumoId),
    previsto: intNum(tr.querySelector(".inp-prev").value),
    executado: intNum(tr.querySelector(".inp-exec").value)
  }));
  const detalheVeiculos = [...document.querySelectorAll("#tbodyVeiculos tr[data-veiculo-id]")].map((tr) => ({
    veiculo_id: Number(tr.dataset.veiculoId),
    previsto: intNum(tr.querySelector(".inp-veic-prev").value),
    executado: intNum(tr.querySelector(".inp-veic-exec").value)
  }));
  const composicaoKit = state.temLanches
    ? [...document.querySelectorAll("#tbodyKit tr[data-item]")].map((tr) => {
        const qtd = intNum(tr.querySelector(".inp-kit-qtd").value);
        const conf = intNum(tr.querySelector(".inp-kit-conf").value);
        const pctCalc = (qtd !== null && qtd > 0 && conf !== null) ? (conf / qtd) * 100 : null;
        return {
          item: tr.dataset.item,
          quantitativo: qtd,
          conformidade: conf === null ? null : String(conf),
          percentual: pctCalc,
          obs: tr.querySelector(".inp-kit-obs").value || null
        };
      })
    : [];
  let locacao = [];
  let avaliacao = null;
  if (state.ctx?.pode_central) {
    locacao = [...document.querySelectorAll("#tbodyLocacao tr[data-loc-unidade]")].map((tr) => ({
      unidade_locacao: tr.dataset.locUnidade,
      dias_corridos: num(tr.querySelector(".inp-loc-dias").value),
      controle_regularizacao: tr.querySelector(".sel-loc-reg").value,
      nota: tr.querySelector(".inp-loc-nota").value || null,
      data_autorizo: tr.querySelector(".inp-loc-data").value || null
    })).filter((l) => l.dias_corridos || l.nota || l.data_autorizo || l.controle_regularizacao === "Sim");
    const notas = {};
    document.querySelectorAll(".inp-aval").forEach((inp) => {
      const v = num(inp.value);
      if (v !== null) notas[inp.dataset.key] = v;
    });
    const obs = $("inpObsNutri").value || null;
    if (Object.keys(notas).length || obs) {
      avaliacao = { perfil_meta: state.me?.meta ?? null, ...notas, obs_nutricionista: obs };
    }
  }
  return {
    unidade_id: unidadeId,
    referencia_mes: mes ? mes + "-01" : "",
    tem_lanches: state.temLanches,
    lanches_previsto: state.temLanches ? (intNum($("inpLanchesPrev").value) ?? 0) : 0,
    lanches_executado: state.temLanches ? intNum($("inpLanchesExec").value) : null,
    parecer_opcao: $("selParecer").value,
    observacoes: $("txtObs").value,
    descricao_atividades: $("txtDesc").value,
    analise_atividades: $("txtAnalise").value,
    classificacao: $("selClassificacao").value,
    detalhe_postos: detalhePostos,
    detalhe_insumos: detalheInsumos,
    detalhe_veiculos: detalheVeiculos,
    composicao_kit: composicaoKit,
    locacao,
    avaliacao_central: avaliacao,
    confirmar_duplicado: false
  };
}

async function salvar() {
  const payload = coletarPayload();
  if (!payload.unidade_id || !payload.referencia_mes) {
    setFormStatus("Selecione unidade e mês de referência.", true);
    return;
  }
  if (!payload.parecer_opcao) {
    setFormStatus("Selecione o parecer conclusivo.", true);
    return;
  }
  const editando = Boolean(state.editId);
  const url = editando ? `/lancamentos/${state.editId}` : "/lancamentos";
  const method = editando ? "PUT" : "POST";
  setFormStatus("Gravando...");
  try {
    const res = await apiJson(url, { method, body: JSON.stringify(payload) });
    state.editId = res.id;
    state.detail = await apiJson(`/lancamentos/${res.id}`);
    mostrarPdf(res.id);
    await baixarPdf(res.id);
    setFormStatus(`Relatório gravado e emitido com sucesso (ID ${res.legacy_id}).`);
    loadRecent();
  } catch (e) {
    if (e.status === 409) {
      const info = e.data?.detail || {};
      const ids = (info.existentes || []).map((x) => x.legacy_id || x.id).join(", ");
      const ok = confirm((info.mensagem || "Já existe lançamento para esta unidade/mês.") +
        (ids ? `\nExistentes: ${ids}` : "") + "\n\nDeseja registrar mesmo assim?");
      if (ok) {
        payload.confirmar_duplicado = true;
        try {
          const res = await apiJson(url, { method, body: JSON.stringify(payload) });
          state.editId = res.id;
          state.detail = await apiJson(`/lancamentos/${res.id}`);
          mostrarPdf(res.id);
          await baixarPdf(res.id);
          setFormStatus(`Relatório gravado com aviso de duplicidade (ID ${res.legacy_id}).`);
          loadRecent();
          return;
        } catch (e2) {
          setFormStatus("Erro: " + (e2.data?.detail || e2.message), true);
          return;
        }
      }
      setFormStatus("Gravação cancelada.", true);
      return;
    }
    setFormStatus("Erro: " + (e.data?.detail || e.message), true);
  }
}

// ---------------------------------------------------------------------------
// Consulta de lançamentos anteriores
// ---------------------------------------------------------------------------
function renderResultados(rows) {
  state.ultimosResultados = rows;
  const tbody = $("tbodyResultados");
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="text-muted">Nenhum lançamento encontrado.</td></tr>';
    return;
  }
  tbody.innerHTML = rows.map((r) => `
    <tr>
      <td class="small">${esc(r.legacy_id || r.id)}${r.duplicado ? ' <span class="badge bg-warning text-dark">dup</span>' : ""}</td>
      <td class="small">${esc(r.unidade_nome)}</td>
      <td class="small">${esc((r.referencia_mes || "").slice(0, 7))}</td>
      <td class="small">${esc(r.autor_email)}</td>
      <td class="small"><span class="badge bg-success">Ativo</span></td>
      <td class="small">${esc(r.criado_em)}</td>
      <td class="text-end text-nowrap">
        <button class="btn btn-sm btn-outline-primary btn-editar" data-id="${r.id}">Abrir</button>
        <button class="btn btn-sm btn-outline-danger btn-pdf-recente" data-id="${r.id}">PDF</button>
        ${state.me?.perfil === "admin" ? `<button class="btn btn-sm btn-outline-secondary btn-excluir" data-id="${r.id}">Excluir</button>` : ""}
      </td>
    </tr>`).join("");
  tbody.querySelectorAll(".btn-editar").forEach((b) => b.onclick = () => abrirEdicao(Number(b.dataset.id)));
  tbody.querySelectorAll(".btn-pdf-recente").forEach((b) => b.onclick = () => baixarPdf(Number(b.dataset.id)));
  tbody.querySelectorAll(".btn-excluir").forEach((b) => b.onclick = () => excluir(Number(b.dataset.id)));
}

async function listar(params = {}, mensagem = "", consolidado = false) {
  try {
    const query = new URLSearchParams({ limit: "200", ...params });
    const rows = await apiJson(`/lancamentos?${query.toString()}`);
    state.ultimaConsulta = { ...params };
    $("btnBaixarTodos").classList.toggle("hidden", !consolidado);
    setConsultaStatus(mensagem ? `${mensagem}: ${rows.length} registro(s).` : `${rows.length} registro(s).`);
    renderResultados(rows);
  } catch (e) {
    setConsultaStatus("");
    $("tbodyResultados").innerHTML = `<tr><td colspan="7" class="text-danger">${esc(e.data?.detail || e.message)}</td></tr>`;
  }
}

async function consultar(tipo) {
  if (tipo === "id") {
    const q = $("consultaId").value.trim();
    if (!q) { setStatus("Informe o identificador do lançamento."); return; }
    await listar({ id_lancamento: q }, `Identificador "${q}"`);
  } else if (tipo === "unidade") {
    const u = $("consultaUnidade").value;
    if (!u) { setStatus("Selecione a unidade."); return; }
    await listar({ unidade_id: u }, "Lançamentos da unidade");
  } else if (tipo === "mes") {
    const mes = $("consultaMes").value;
    if (!mes) { setStatus("Informe o mês de referência."); return; }
    await listar({ mes }, "Lançamentos do período");
  } else {
    await listar({}, "Últimos lançamentos");
  }
}

async function emitirConsolidado() {
  const params = {};
  const u = $("consolUnidade").value;
  const mes = $("consolMes").value;
  if (u) params.unidade_id = u;
  if (mes) params.mes = mes;
  await listar(params, "Relatório consolidado", true);
}

async function baixarTodos() {
  const ids = (state.ultimosResultados || []).map((r) => r.id);
  if (!ids.length) return;
  setConsultaStatus(`Emitindo ${ids.length} relatório(s)...`);
  for (const id of ids) {
    await baixarPdf(id);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  setConsultaStatus(`${ids.length} relatório(s) emitido(s).`);
}

async function excluir(id) {
  if (!confirm("Excluir este lançamento? Ele será marcado como excluído (soft delete).")) return;
  try {
    await apiJson(`/lancamentos/${id}`, { method: "DELETE" });
    if (state.editId === id) novo();
    await listar(state.ultimaConsulta, "Resultados atualizados");
    setStatus("Lançamento excluído.");
  } catch (e) {
    setStatus("Erro ao excluir: " + (e.data?.detail || e.message));
  }
}

// ---------------------------------------------------------------------------
// Edição / limpeza
// ---------------------------------------------------------------------------
async function abrirEdicao(id) {
  try {
    setStatus("Carregando lançamento...");
    const d = await apiJson(`/lancamentos/${id}`);
    state.detail = d;
    state.editId = d.lancamento.id;
    $("selUnidade").value = String(d.lancamento.unidade_id);
    $("inpMes").value = (d.lancamento.referencia_mes || "").slice(0, 7);
    await carregarContexto();
    preencherCabecalho(d);
    mostrarPdf(d.lancamento.id);
    setStatus(`Editando ${d.lancamento.legacy_id} — ${d.lancamento.unidade_nome}`);
    $("form").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (e) {
    setStatus("Erro: " + (e.data?.detail || e.message));
  }
}

function novo() {
  state.detail = null;
  state.editId = null;
  esconderPdf();
  $("selParecer").value = "";
  $("txtObs").value = "";
  $("txtDesc").value = "";
  $("txtAnalise").value = "";
  $("selClassificacao").value = "";
  $("inpObsNutri").value = "";
  setFormStatus("");
  carregarContexto();
}

function loadRecent() { return consultar("recentes"); }

// ---------------------------------------------------------------------------
// Eventos e boot
// ---------------------------------------------------------------------------
$("btnLogin").onclick = entrar;
$("btnLogout").onclick = () => auth?.signOut();
$("btnLimpar").onclick = novo;
$("btnBuscarId").onclick = () => consultar("id");
$("btnBuscarUnidade").onclick = () => consultar("unidade");
$("btnBuscarMes").onclick = () => consultar("mes");
$("btnConsolidar").onclick = emitirConsolidado;
$("btnRecentes").onclick = () => consultar("recentes");
$("btnSalvar").onclick = salvar;
$("btnPdf").onclick = () => state.lastPdf && baixarPdf(state.lastPdf);
$("btnBaixarTodos").onclick = baixarTodos;
$("selUnidade").onchange = () => { state.detail = null; state.editId = null; esconderPdf(); carregarContexto(); };
$("inpMes").onchange = () => { state.detail = null; state.editId = null; esconderPdf(); carregarContexto(); };
$("inpLanchesPrev").addEventListener("input", atualizarAtingLanches);
$("inpLanchesExec").addEventListener("input", atualizarAtingLanches);
$("consultaId").addEventListener("keydown", (e) => { if (e.key === "Enter") consultar("id"); });

(async function boot() {
  if (DEV_LOCAL) {
    $("loginCard").classList.add("hidden");
    $("appArea").classList.remove("hidden");
    $("userEmail").textContent = "";
    $("btnLogout").classList.add("hidden");
    try {
      await carregarMe();
    } catch (e) {
      setStatus("Erro ao carregar dados locais: " + (e.data?.detail || e.message));
    }
    return;
  }

  if (!auth) {
    $("loginCard").classList.remove("hidden");
    $("appArea").classList.add("hidden");
    $("userEmail").textContent = "";
    $("btnLogout").classList.add("hidden");
    $("loginMsg").textContent = "Não foi possível inicializar a autenticação. Recarregue a página.";
    return;
  }

  auth.getRedirectResult().catch((e) => console.warn("redirect", e));
  auth.onAuthStateChanged(async (user) => {
    if (!user) {
      $("loginCard").classList.remove("hidden");
      $("appArea").classList.add("hidden");
      $("userEmail").textContent = "";
      $("btnLogout").classList.add("hidden");
      return;
    }
    try {
      $("loginMsg").textContent = "";
      await carregarMe();
    } catch (e) {
      $("loginCard").classList.remove("hidden");
      $("appArea").classList.add("hidden");
      $("loginMsg").textContent = "Autenticado como " + (user.email || user.uid) +
        ", mas a API recusou: " + (e.data?.detail || e.message);
    }
  });
})();
