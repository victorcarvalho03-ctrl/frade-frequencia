// =========================================================
// CONFIGURAÇÃO DO FIREBASE (SUAS CHAVES AQUI)
// =========================================================
const FIREBASE_CONFIG = {
  apiKey: "AIzaSyABxiZQIdSIUDMH7kQqHOaAwbTNNcUxTDY",
  authDomain: "frade-frequencia.firebaseapp.com",
  projectId: "frade-frequencia",
  storageBucket: "frade-frequencia.firebasestorage.app",
  messagingSenderId: "857636881312",
  appId: "1:857636881312:web:85284c58f79bcae113dac5"
};

import { initializeApp, getApp, deleteApp } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js';
import { getAuth, signInWithEmailAndPassword, onAuthStateChanged, signOut, createUserWithEmailAndPassword } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js';
import { getFirestore, doc, getDoc, getDocs, setDoc, deleteDoc, updateDoc, collection, query, where, serverTimestamp, arrayUnion, arrayRemove } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';

const app = initializeApp(FIREBASE_CONFIG);
const auth = getAuth(app);
const db = getFirestore(app);

const CULTOS = ["EBD", "Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sábado"];
const MESES = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];

// Estado Global
const state = {
  user: null,
  grupos: [],
  pessoas: [],
  data: new Date().toISOString().split('T')[0],
  culto: CULTOS[0],
  grupoView: 'todos',
  catView: 'todas',
  presentes: new Set(),
  editHistData: null, editHistCulto: null, editHistPresentes: new Set(),
  rankingData: [], sortRankingCol: 'rate', sortRankingDir: 'desc',
  calYear: new Date().getFullYear(), calMonth: new Date().getMonth()
};

let reportCacheRaw = [];

// =========================================================
// AUTENTICAÇÃO E LOGIN
// =========================================================
window.fazerLogin = async function() {
  const email = document.getElementById('login-email').value;
  const senha = document.getElementById('login-senha').value;
  const err = document.getElementById('login-error');
  err.style.display = 'none';
  
  try {
    await signInWithEmailAndPassword(auth, email, senha);
  } catch (e) {
    err.style.display = 'block';
    if (e.code === 'auth/invalid-credential' || e.code === 'auth/wrong-password' || e.code === 'auth/user-not-found') {
      err.textContent = "Erro: E-mail ou senha incorretos.";
    } else {
      err.textContent = "Erro: " + e.message;
    }
  }
}

window.fazerLogout = function() { signOut(auth); }

onAuthStateChanged(auth, async (user) => {
  if (user) {
    try {
      const userDoc = await getDoc(doc(db, 'usuarios', user.uid));
      let role = 'capitao'; 
      if (userDoc.exists()) {
        role = userDoc.data().role;
      } else {
        await setDoc(doc(db, 'usuarios', user.uid), { email: user.email, role: 'admin' });
        role = 'admin';
      }
      
      state.user = { uid: user.uid, email: user.email, role };
      
      document.getElementById('login-screen').style.display = 'none';
      document.getElementById('app-screen').style.display = 'block';
      document.getElementById('user-info').textContent = `${user.email} (${role === 'admin' ? 'Admin' : 'Capitão'})`;
      
      document.querySelectorAll('.admin-only').forEach(el => {
        if (role !== 'admin') el.classList.add('hidden');
        else el.classList.remove('hidden');
      });

      await loadDadosIniciais();
    } catch (e) {
      console.error(e);
      alert("Erro ao carregar dados. Verifique as regras do Firestore.");
      signOut(auth);
    }
  } else {
    state.user = null;
    document.getElementById('login-screen').style.display = 'flex';
    document.getElementById('app-screen').style.display = 'none';
  }
});

// =========================================================
// GESTÃO DE USUÁRIOS
// =========================================================
window.abrirModalUsuario = () => {
  document.getElementById('user-email').value = '';
  document.getElementById('user-senha').value = '';
  document.getElementById('modal-usuario').classList.add('show');
}

window.salvarUsuario = async function() {
  const email = document.getElementById('user-email').value;
  const senha = document.getElementById('user-senha').value;
  const role = document.getElementById('user-role').value;
  if(!email || senha.length < 6) { alert("Preencha o e-mail e uma senha de no mínimo 6 dígitos."); return; }
  
  try {
    const secondaryApp = initializeApp(FIREBASE_CONFIG, "Secondary");
    const secondaryAuth = getAuth(secondaryApp);
    const userCredential = await createUserWithEmailAndPassword(secondaryAuth, email, senha);
    await setDoc(doc(db, 'usuarios', userCredential.user.uid), { email, role });
    await signOut(secondaryAuth);
    await deleteApp(secondaryApp);
    alert("Usuário criado com sucesso!");
    window.closeModal('modal-usuario');
    loadUsuarios();
  } catch (e) { alert("Erro ao criar usuário: " + e.message); }
}

async function loadUsuarios() {
  const snap = await getDocs(collection(db, 'usuarios'));
  document.getElementById('tbody-usuarios').innerHTML = snap.docs.map(d => {
    const u = d.data();
    return `<tr><td>${u.email}</td><td>${u.role}</td><td style="text-align:right;">-</td></tr>`;
  }).join('');
}

// =========================================================
// GESTÃO DE GRUPOS (COM MIGRAÇÃO DE NOMES)
// =========================================================
window.abrirModalGrupo = () => {
  document.getElementById('grupo-nome').value = '';
  document.getElementById('modal-grupo').classList.add('show');
}

window.salvarGrupo = async function() {
  const nome = document.getElementById('grupo-nome').value.trim();
  if(!nome) return;
  await setDoc(doc(db, 'grupos', nome), { nome });
  window.closeModal('modal-grupo');
  await loadGrupos();
}

async function loadGrupos() {
  let snap = await getDocs(collection(db, 'grupos'));
  
  // Se o banco estiver vazio, cria o padrão "01" e "02"
  if (snap.empty) {
    await setDoc(doc(db, 'grupos', '01'), { nome: '01' });
    await setDoc(doc(db, 'grupos', '02'), { nome: '02' });
    snap = await getDocs(collection(db, 'grupos'));
  }

  let list = snap.docs.map(d => d.data().nome).sort();
  let needsReload = false;

  // MIGRAÇÃO: Se encontrar "Grupo 01" ou "Grupo 02", renomeia para "01" e "02" para arrumar a bagunça
  for (let g of list) {
    if (g.startsWith('Grupo ')) {
      const cleanName = g.replace('Grupo ', '').trim();
      await setDoc(doc(db, 'grupos', cleanName), { nome: cleanName });
      await deleteDoc(doc(db, 'grupos', g));
      
      const peopleSnap = await getDocs(query(collection(db, 'pessoas'), where('grupo', '==', g)));
      for (const pDoc of peopleSnap.docs) {
        await updateDoc(doc(db, 'pessoas', pDoc.id), { grupo: cleanName });
      }
      needsReload = true;
    }
  }

  if (needsReload) {
    snap = await getDocs(collection(db, 'grupos'));
    list = snap.docs.map(d => d.data().nome).sort();
  }

  state.grupos = list;
  
  const optGrupos = state.grupos.map(g => `<option value="${g}">Grupo ${g}</option>`).join('');
  document.getElementById('select-grupo').innerHTML = `<option value="todos">Todos os Grupos</option>${optGrupos}`;
  document.getElementById('report-grupo').innerHTML = `<option value="todos">Todos os Grupos</option>${optGrupos}`;
  document.getElementById('pessoa-grupo').innerHTML = optGrupos;
  
  renderGruposList();
}

function renderGruposList() {
  const counts = {};
  state.pessoas.forEach(p => { counts[p.grupo] = (counts[p.grupo] || 0) + 1; });
  
  const tbody = document.getElementById('tbody-grupos');
  if(tbody) {
    tbody.innerHTML = state.grupos.map(g => 
      `<tr><td>Grupo ${g}</td><td>${counts[g] || 0} membros</td><td style="text-align:right;">-</td></tr>`
    ).join('');
  }
}

// =========================================================
// PESSOAS
// =========================================================
async function loadPessoas() {
  const snap = await getDocs(collection(db, 'pessoas'));
  if (snap.empty) {
    state.pessoas = [];
  } else {
    state.pessoas = snap.docs.map(d => ({...d.data(), id: parseInt(d.id)})).sort((a,b)=>a.nome.localeCompare(b.nome));
  }
  renderPessoasList();
}

function renderPessoasList() {
  const tbody = document.getElementById('tbody-pessoas');
  if(!tbody) return;
  tbody.innerHTML = state.pessoas.map(p => `
    <tr><td>${p.nome}</td><td>Grupo ${p.grupo}</td><td>${p.situacao}</td>
    <td style="text-align:right;"><button class="btn btn-outline btn-sm" onclick="window.abrirModalPessoa(${p.id})">Editar</button></td></tr>
  `).join('');
}

window.abrirModalPessoa = function(id = null) {
  document.getElementById('modal-pessoa-title').textContent = id ? 'Editar' : 'Nova Pessoa';
  if (id) {
    const p = state.pessoas.find(x => x.id === id);
    document.getElementById('pessoa-id').value = p.id;
    document.getElementById('pessoa-nome').value = p.nome;
    document.getElementById('pessoa-grupo').value = p.grupo;
    document.getElementById('pessoa-categoria').value = p.categoria;
    document.getElementById('pessoa-situacao').value = p.situacao;
    document.getElementById('pessoa-sexo').value = p.sexo;
  } else {
    document.getElementById('pessoa-id').value = '';
    document.getElementById('pessoa-nome').value = '';
  }
  document.getElementById('modal-pessoa').classList.add('show');
}

window.salvarPessoa = async function() {
  const idStr = document.getElementById('pessoa-id').value;
  const nome = document.getElementById('pessoa-nome').value.trim().toUpperCase();
  if (!nome) { alert('Digite o nome.'); return; }
  const p = {
    id: idStr ? parseInt(idStr) : Date.now(),
    nome: nome, grupo: document.getElementById('pessoa-grupo').value,
    categoria: document.getElementById('pessoa-categoria').value,
    situacao: document.getElementById('pessoa-situacao').value,
    sexo: document.getElementById('pessoa-sexo').value
  };
  await setDoc(doc(db, 'pessoas', String(p.id)), p, { merge: true });
  await loadPessoas(); 
  renderGruposList(); 
  window.closeModal('modal-pessoa');
}

// =========================================================
// CHAMADA E HISTÓRICO
// =========================================================
window.closeModal = (id) => document.getElementById(id).classList.remove('show');
const showToast = (msg) => { const t = document.getElementById('toast'); t.textContent = msg; t.classList.add('show'); setTimeout(() => t.classList.remove('show'), 2500); }

function getClasse(p) {
  if (p.categoria === 'Adulto') return p.sexo === 'F' ? 'S' : 'V';
  if (p.categoria === 'Jovem') return 'J';
  return 'CIA';
}

function agruparChamadas(chamadasRaw) {
  const agrupado = {};
  chamadasRaw.forEach(ch => {
    const key = `${ch.data}_${ch.culto}`;
    if (!agrupado[key]) agrupado[key] = { data: ch.data, culto: ch.culto, presentes: new Set(), classes: {V: 0, S: 0, J: 0, CIA: 0} };
    ch.presentes.forEach(id => {
      agrupado[key].presentes.add(id);
      const p = state.pessoas.find(x => x.id === id);
      if (p) agrupado[key].classes[getClasse(p)]++;
    });
  });
  return Object.values(agrupado).sort((a,b)=>b.data.localeCompare(a.data) || b.culto.localeCompare(a.culto));
}

async function loadChamada() {
  const groups = state.grupoView === 'todos' ? state.grupos : [state.grupoView];
  const all = new Set();
  for (const g of groups) {
    const ref = doc(db, 'chamadas', `${state.data}_${state.culto}_${g}`);
    const snap = await getDoc(ref);
    if (snap.exists()) snap.data().presentes.forEach(id => all.add(id));
  }
  state.presentes = all;
  renderPeople();
}

function renderPeople() {
  const container = document.getElementById('lista-pessoas');
  if(!container) return;
  const search = (document.getElementById('input-search')?.value || '').toLowerCase().trim();
  let people = state.pessoas.filter(p => {
    if (state.grupoView !== 'todos' && p.grupo !== state.grupoView) return false;
    if (state.catView !== 'todas' && !p.categoria.includes(state.catView)) return false;
    if (search && !p.nome.toLowerCase().includes(search)) return false;
    return true;
  });

  container.innerHTML = people.map(p => {
    const present = state.presentes.has(p.id);
    let badge = p.situacao === 'Visitante Frequente' ? 'Visitante' : (p.categoria.startsWith('Criança') ? 'Criança' : 'Membro');
    let badgeClass = p.situacao === 'Visitante Frequente' ? 'visitante' : (p.categoria.startsWith('Criança') ? 'crianca' : '');
    return `<div class="person ${present ? 'present' : ''}" data-id="${p.id}" onclick="window.togglePerson(${p.id})">
      <div class="check">${present ? '✓' : ''}</div>
      <div class="info"><div class="name">${p.nome}</div><div class="meta">Grupo ${p.grupo} · ${p.categoria}</div></div>
      <span class="badge ${badgeClass}">${badge}</span>
    </div>`;
  }).join('');
  
  const presentCount = people.filter(p => state.presentes.has(p.id)).length;
  document.getElementById('stat-count').textContent = `${presentCount} / ${people.length} presentes`;
}

window.togglePerson = async function(id) {
  if (state.user.role !== 'admin') { showToast("Apenas admin pode alterar."); return; }
  const person = state.pessoas.find(p => p.id === id);
  if(!person) return;
  const wasPresent = state.presentes.has(id);
  if (wasPresent) state.presentes.delete(id); else state.presentes.add(id);
  
  const card = document.querySelector(`.person[data-id="${id}"]`);
  if (card) { card.classList.toggle('present', !wasPresent); card.querySelector('.check').textContent = !wasPresent ? '✓' : ''; }
  
  const ref = doc(db, 'chamadas', `${state.data}_${state.culto}_${person.grupo}`);
  const meta = { data: state.data, culto: state.culto, grupo: person.grupo, updatedAt: serverTimestamp() };
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) await setDoc(ref, { ...meta, presentes: wasPresent ? [] : [id] });
    else await updateDoc(ref, wasPresent ? { presentes: arrayRemove(id) } : { presentes: arrayUnion(id) });
  } catch(e) { showToast("Erro ao salvar."); }
  renderPeople();
}

async function loadHistorico() {
  const q = query(collection(db, 'chamadas'), where('data', '>=', '2000-01-01'), where('data', '<=', '2100-12-31'));
  const snap = await getDocs(q);
  const raw = snap.docs.map(d => d.data());
  const agrupado = agruparChamadas(raw);
  
  document.getElementById('lista-historico').innerHTML = agrupado.map(c => `
    <div class="history-item" onclick="window.abrirModalHistorico('${c.data}', '${c.culto}')">
      <div class="history-header">
        <h4>${formatDate(c.data)} - ${c.culto}</h4>
        <span style="font-weight:bold; color:var(--red);">${c.presentes.size} pres.</span>
      </div>
      <div class="classes-badge">V: ${c.classes.V} | S: ${c.classes.S} | J: ${c.classes.J} | CIA: ${c.classes.CIA}</div>
    </div>
  `).join('');
}

window.abrirModalHistorico = async (data, culto) => {
  state.editHistData = data; state.editHistCulto = culto;
  document.getElementById('modal-hist-title').textContent = `${formatDate(data)} - ${culto}`;
  const all = new Set();
  for (const g of state.grupos) {
    const snap = await getDoc(doc(db, 'chamadas', `${data}_${culto}_${g}`));
    if (snap.exists()) snap.data().presentes.forEach(id => all.add(id));
  }
  state.editHistPresentes = all;
  window.renderHistModalPeople();
  document.getElementById('hist-view').hidden = false; document.getElementById('hist-edit').hidden = true;
  document.getElementById('btn-editar-hist').style.display = 'block';
  document.getElementById('btn-excluir-hist').style.display = 'block';
  document.getElementById('btn-salvar-hist').style.display = 'none';
  document.getElementById('modal-historico').classList.add('show');
}

window.renderHistModalPeople = () => {
  const container = document.getElementById('hist-edit').hidden ? document.getElementById('hist-view') : document.getElementById('hist-edit');
  const filtro = document.getElementById('hist-filtro').value;
  const isEditing = !document.getElementById('hist-edit').hidden;
  
  let people = state.pessoas;
  // CORREÇÃO DO FILTRO AQUI: Compara os valores corretos "01", "02", etc.
  if (filtro !== 'todos') {
    people = people.filter(p => p.grupo === filtro || getClasse(p) === filtro);
  }

  container.innerHTML = people.map(p => {
    const present = state.editHistPresentes.has(p.id);
    return `<div class="person ${present ? 'present' : 'absent-view'}" ${isEditing ? `onclick="window.toggleHistEdit(${p.id})"` : ''}>
      <div class="check">${present ? '✓' : '✗'}</div>
      <div class="info"><div class="name">${p.nome}</div><div class="meta">Grupo ${p.grupo} · ${p.categoria}</div></div>
    </div>`;
  }).join('');
}

window.ativarEdicaoHist = () => {
  document.getElementById('hist-view').hidden = true; document.getElementById('hist-edit').hidden = false;
  document.getElementById('btn-editar-hist').style.display = 'none'; document.getElementById('btn-excluir-hist').style.display = 'none';
  document.getElementById('btn-salvar-hist').style.display = 'block';
  document.getElementById('hist-edit-fields').style.display = 'block';
  document.getElementById('edit-hist-data').value = state.editHistData;
  document.getElementById('edit-hist-culto').innerHTML = CULTOS.map(c => `<option value="${c}" ${c === state.editHistCulto ? 'selected' : ''}>${c}</option>`).join('');
  window.renderHistModalPeople();
}

window.toggleHistEdit = (id) => {
  if (state.editHistPresentes.has(id)) state.editHistPresentes.delete(id); else state.editHistPresentes.add(id);
  window.renderHistModalPeople();
}

window.salvarEdicaoHist = async () => {
  const novaData = document.getElementById('edit-hist-data').value;
  const novoCulto = document.getElementById('edit-hist-culto').value;
  for (const g of state.grupos) {
    const presentesG = Array.from(state.editHistPresentes).filter(id => state.pessoas.find(x=>x.id===id)?.grupo === g);
    await setDoc(doc(db, 'chamadas', `${novaData}_${novoCulto}_${g}`), { data: novaData, culto: novoCulto, grupo: g, presentes: presentesG, updatedAt: serverTimestamp() });
    if (novaData !== state.editHistData || novoCulto !== state.editHistCulto) {
      await deleteDoc(doc(db, 'chamadas', `${state.editHistData}_${state.editHistCulto}_${g}`));
    }
  }
  window.closeModal('modal-historico'); showToast("Salvo!"); loadHistorico();
}

window.excluirChamadaHist = async () => {
  if(!confirm("Excluir esta chamada?")) return;
  for (const g of state.grupos) await deleteDoc(doc(db, 'chamadas', `${state.editHistData}_${state.editHistCulto}_${g}`));
  window.closeModal('modal-historico'); loadHistorico();
}

// =========================================================
// RELATÓRIOS E CALENDÁRIO
// =========================================================
window.sortRanking = (col, dir = null) => {
  if (state.sortRankingCol === col) state.sortRankingDir = dir || (state.sortRankingDir === 'desc' ? 'asc' : 'desc');
  else { state.sortRankingCol = col; state.sortRankingDir = dir || 'desc'; }
  document.getElementById('sort-nome').textContent = state.sortRankingCol === 'nome' ? (state.sortRankingDir === 'asc' ? '▲' : '▼') : '';
  document.getElementById('sort-rate').textContent = state.sortRankingCol === 'rate' ? (state.sortRankingDir === 'asc' ? '▲' : '▼') : '';
  state.rankingData.sort((a, b) => {
    let vA, vB;
    if (col === 'nome') { vA = a.pessoa.nome; vB = b.pessoa.nome; }
    else if (col === 'grupo') { vA = a.pessoa.grupo; vB = b.pessoa.grupo; }
    else { vA = a.rate; vB = b.rate; }
    if (vA < vB) return state.sortRankingDir === 'asc' ? -1 : 1;
    if (vA > vB) return state.sortRankingDir === 'asc' ? 1 : -1;
    return 0;
  });
  renderRankingTable();
}

function renderRankingTable() {
  document.getElementById('tbody-ranking').innerHTML = state.rankingData.map(s => `
    <tr><td>${s.pessoa.nome}</td><td>Grupo ${s.pessoa.grupo}</td>
    <td style="font-weight:700; color:${s.rate < 50 ? '#c8102e' : '#1f7a3f'};">${s.rate.toFixed(0)}%</td></tr>
  `).join('');
}

async function loadReports() {
  const year = document.getElementById('report-year').value;
  const q = query(collection(db, 'chamadas'), where('data', '>=', `${year}-01-01`), where('data', '<=', `${year}-12-31`));
  const snap = await getDocs(q);
  const raw = snap.docs.map(d => d.data());
  reportCacheRaw = raw;
  
  // Filtro de Grupo
  const grupoFilter = document.getElementById('report-grupo').value;
  let filtered = raw;
  if (grupoFilter !== 'todos') filtered = filtered.filter(c => c.grupo === grupoFilter);
  
  // Filtro de Meses (CORRIGIDO)
  const selectedMonths = [...document.querySelectorAll('.month-chip.selected')].map(el => parseInt(el.dataset.month));
  if (selectedMonths.length > 0) {
    filtered = filtered.filter(c => selectedMonths.includes(parseInt(c.data.slice(5, 7))));
  }
  
  const agrupados = agruparChamadas(filtered);
  
  // 1. Gráfico Média Culto
  const sessoes = {}, presentes = {};
  CULTOS.forEach(c => { sessoes[c] = 0; presentes[c] = 0; });
  agrupados.forEach(ch => { sessoes[ch.culto]++; presentes[ch.culto] += ch.presentes.size; });
  const medias = CULTOS.map(c => sessoes[c] === 0 ? 0 : parseFloat((presentes[c] / sessoes[c]).toFixed(1)));
  
  if(window.chartCulto) window.chartCulto.destroy();
  window.chartCulto = new Chart(document.getElementById('chart-culto'), {
    type: 'bar', data: { labels: CULTOS, datasets: [{ label: 'Média', data: medias, backgroundColor: '#c8102e' }] },
    options: { responsive: true, maintainAspectRatio: false }
  });

  // 2. Relatório EBD vs Domingo (TABELA NOVA)
  const domingos = agrupados.filter(c => c.culto === 'Domingo').sort((a,b) => a.data.localeCompare(b.data));
  let totalDomingo = 0;
  let totalFaltaram = 0;
  let rowsHtml = '';

  domingos.forEach(dom => {
    const ebd = agrupados.find(c => c.data === dom.data && c.culto === 'EBD');
    if (ebd) {
      let faltaram = 0;
      dom.presentes.forEach(id => { if (!ebd.presentes.has(id)) faltaram++; });
      const perc = dom.presentes.size === 0 ? 0 : ((faltaram / dom.presentes.size) * 100).toFixed(1);
      
      totalDomingo += dom.presentes.size;
      totalFaltaram += faltaram;

      rowsHtml += `<tr>
        <td>${formatDate(dom.data)}</td>
        <td>${ebd.presentes.size}</td>
        <td>${dom.presentes.size}</td>
        <td style="color:var(--red); font-weight:bold;">${faltaram} (${perc}%)</td>
      </tr>`;
    }
  });

  const mediaPerc = totalDomingo === 0 ? 0 : ((totalFaltaram / totalDomingo) * 100).toFixed(1);

  document.getElementById('relatorio-ebd-domingo').innerHTML = `
    <div style="background:#f9f9f9; padding:12px; border-radius:8px; margin-bottom:12px; text-align:center;">
      <div style="font-size:24px; font-weight:bold; color:var(--red);">${mediaPerc}%</div>
      <div style="font-size:12px; color:var(--muted);">Média de pessoas que vão ao Domingo mas faltam na EBD</div>
    </div>
    <div class="table-wrap">
      <table>
        <thead><tr><th>Data</th><th>EBD</th><th>Domingo</th><th>Faltaram EBD</th></tr></thead>
        <tbody>${rowsHtml.length ? rowsHtml : '<tr><td colspan="4" style="text-align:center;">Sem dados de EBD e Domingo no período.</td></tr>'}</tbody>
      </table>
    </div>
  `;

  // 3. Ranking
  const sessoesPorGrupo = {};
  state.grupos.forEach(g => sessoesPorGrupo[g] = 0);
  filtered.forEach(ch => { if(sessoesPorGrupo[ch.grupo] !== undefined) sessoesPorGrupo[ch.grupo]++; });
  
  const stats = {};
  state.pessoas.forEach(p => stats[p.id] = { pessoa: p, attended: 0, total: sessoesPorGrupo[p.grupo] || 0 });
  filtered.forEach(ch => ch.presentes.forEach(id => { if(stats[id]) stats[id].attended++; }));
  
  state.rankingData = Object.values(stats).map(s => ({ ...s, rate: s.total > 0 ? (s.attended / s.total * 100) : 0 }));
  window.sortRanking(state.sortRankingCol, state.sortRankingDir);
  
  // 4. Preenche Select Individual e Calendário
  const sel = document.getElementById('select-pessoa-individual');
  const current = sel.value;
  sel.innerHTML = state.pessoas.map(p => `<option value="${p.id}">${p.nome} (Grupo ${p.grupo})</option>`).join('');
  if(current) sel.value = current;
  
  renderCalendarIndividual(raw);
}

window.mudarMesCalendario = (delta) => {
  state.calMonth += delta;
  if (state.calMonth > 11) { state.calMonth = 0; state.calYear++; }
  if (state.calMonth < 0) { state.calMonth = 11; state.calYear--; }
  renderCalendarIndividual(reportCacheRaw);
}

function renderCalendarIndividual(raw) {
  const sel = document.getElementById('select-pessoa-individual');
  if(!sel) return;
  const personId = parseInt(sel.value);
  if(!personId) return;
  const person = state.pessoas.find(p => p.id === personId);
  if(!person) return;
  
  const year = state.calYear;
  const month = state.calMonth;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const firstDay = new Date(year, month, 1).getDay();
  
  const monthStr = String(month + 1).padStart(2, '0');
  const prefix = `${year}-${monthStr}`;
  
  // CORREÇÃO AQUI: Busca no raw global e confere o grupo da pessoa
  const chamadas = raw.filter(c => c.data.startsWith(prefix) && c.grupo === person.grupo);
  const agrupadas = agruparChamadas(chamadas);
  
  let html = `
    <div class="calendar-nav">
      <button class="btn btn-outline btn-sm" onclick="window.mudarMesCalendario(-1)">&lt; Anterior</button>
      <strong>${MESES[month]} / ${year}</strong>
      <button class="btn btn-outline btn-sm" onclick="window.mudarMesCalendario(1)">Próximo &gt;</button>
    </div>
    <div class="calendar-grid">
      <div class="calendar-header">D</div><div class="calendar-header">S</div><div class="calendar-header">T</div>
      <div class="calendar-header">Q</div><div class="calendar-header">Q</div><div class="calendar-header">S</div><div class="calendar-header">S</div>
  `;
  
  for (let i = 0; i < firstDay; i++) html += `<div class="calendar-day empty"></div>`;
  
  for (let d = 1; d <= daysInMonth; d++) {
    const dateStr = `${prefix}-${String(d).padStart(2, '0')}`;
    const dayCalls = agrupadas.filter(c => c.data === dateStr);
    
    if (dayCalls.length === 0) {
      html += `<div class="calendar-day no-service">${d}</div>`;
    } else {
      const wasPresent = dayCalls.some(c => c.presentes.has(personId));
      if (wasPresent) html += `<div class="calendar-day present">${d}</div>`;
      else html += `<div class="calendar-day absent">${d}</div>`;
    }
  }
  
  html += `</div>`;
  document.getElementById('relatorio-individual').innerHTML = html;
}

function formatDate(iso) {
  if(!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

// =========================================================
// INICIALIZAÇÃO GERAL E LISTENERS
// =========================================================
async function loadDadosIniciais() {
  await loadGrupos(); // 1. Carrega e organiza os grupos
  await loadPessoas(); // 2. Carrega as pessoas
  
  document.getElementById('report-year').innerHTML = [2025, 2026, 2027, 2028].map(y => `<option value="${y}" ${y===new Date().getFullYear()?'selected':''}>${y}</option>`).join('');
  
  // Adiciona o evento de clique nos meses
  const monthsGrid = document.getElementById('months-grid');
  monthsGrid.innerHTML = MESES.map((m, i) => `<button class="month-chip" data-month="${i+1}">${m}</button>`).join('');
  monthsGrid.querySelectorAll('.month-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      chip.classList.toggle('selected');
      loadReports(); // Recarrega os relatórios com o filtro
    });
  });
  
  document.getElementById('input-data').value = state.data;
  document.getElementById('select-culto').innerHTML = CULTOS.map(c => `<option value="${c}">${c}</option>`).join('');
  
  loadChamada();
  if(state.user.role === 'admin') loadUsuarios();
}

document.getElementById('input-data').addEventListener('change', (e) => { state.data = e.target.value; loadChamada(); });
document.getElementById('select-culto').addEventListener('change', (e) => { state.culto = e.target.value; loadChamada(); });
document.getElementById('select-grupo').addEventListener('change', (e) => { state.grupoView = e.target.value; loadChamada(); });
document.getElementById('select-categoria').addEventListener('change', (e) => { state.catView = e.target.value; renderPeople(); });
document.getElementById('input-search').addEventListener('input', renderPeople);
document.getElementById('select-pessoa-individual').addEventListener('change', () => renderCalendarIndividual(reportCacheRaw));
document.getElementById('report-year').addEventListener('change', loadReports);
document.getElementById('report-grupo').addEventListener('change', loadReports);

document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach(x => x.classList.remove('active'));
  t.classList.add('active');
  document.querySelectorAll('main > section').forEach(s => s.hidden = true);
  document.getElementById(`tab-${t.dataset.tab}`).hidden = false;
  document.body.className = `tab-${t.dataset.tab}`;
  
  if (t.dataset.tab === 'historico') loadHistorico();
  if (t.dataset.tab === 'relatorios') loadReports();
}));

document.getElementById('btn-toggle-ranking').addEventListener('click', (e) => {
  const c = document.getElementById('ranking-content');
  c.hidden = !c.hidden;
  e.target.textContent = c.hidden ? 'Mostrar Ranking' : 'Ocultar';
});
