const FIREBASE_CONFIG = {
  apiKey: "AIzaSyABxiZQIdSIUDMH7kQqHOaAwbTNNcUxTDY",
  authDomain: "frade-frequencia.firebaseapp.com",
  projectId: "frade-frequencia",
  storageBucket: "frade-frequencia.firebasestorage.app",
  messagingSenderId: "857636881312",
  appId: "1:857636881312:web:85284c58f79bcae113dac5"
};

import { initializeApp, getApp, deleteApp } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js';
import { getAuth, signInWithEmailAndPassword, onAuthStateChanged, signOut, createUserWithEmailAndPassword, sendPasswordResetEmail } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js';
import { getFirestore, doc, getDoc, getDocs, setDoc, deleteDoc, updateDoc, collection, query, where, serverTimestamp, arrayUnion, arrayRemove, writeBatch } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';

const app = initializeApp(FIREBASE_CONFIG);
const auth = getAuth(app);
const db = getFirestore(app);

const CULTOS = ["EBD", "Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sábado"];
const MESES = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];

const state = {
  user: null, igrejas: [], igrejaAtiva: null,
  grupos: [], pessoas: [],
  data: new Date().toISOString().split('T')[0], culto: CULTOS[0],
  grupoView: 'todos', catView: 'todas', presentes: new Set(),
  editHistData: null, editHistCulto: null, editHistPresentes: new Set(),
  rankingData: [], sortRankingCol: 'rate', sortRankingDir: 'desc',
  calYear: new Date().getFullYear(), calMonth: new Date().getMonth(),
  modalMembroId: null, modalMembroYear: new Date().getFullYear(), modalMembroMonth: new Date().getMonth()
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
    err.textContent = e.code === 'auth/invalid-credential' ? "E-mail ou senha incorretos." : "Erro: " + e.message;
  }
}

window.fazerLogout = function() { signOut(auth); }

onAuthStateChanged(auth, async (user) => {
  if (user) {
    try {
      const userDoc = await getDoc(doc(db, 'usuarios', user.uid));
      
      if (!userDoc.exists()) {
        await signOut(auth);
        alert("Sua conta foi removida ou não tem permissão de acesso.");
        return;
      }

      let userData = userDoc.data();
      
      // MIGRAÇÃO V5: Se for admin antigo sem igrejaId, vira Super Admin global
      if (userData.role === 'admin' && !userData.igrejaId) {
        await updateDoc(doc(db, 'usuarios', user.uid), { role: 'super_admin', igrejaId: 'global' });
        userData.role = 'super_admin';
        userData.igrejaId = 'global';
      }
      
      if (!userData.igrejaId) {
        userData.igrejaId = 'frade';
        await updateDoc(doc(db, 'usuarios', user.uid), { igrejaId: 'frade' });
      }

      state.user = { uid: user.uid, email: user.email, role: userData.role, igrejaId: userData.igrejaId };
      
      document.getElementById('login-screen').style.display = 'none';
      document.getElementById('app-screen').style.display = 'block';
      document.getElementById('user-info').textContent = `${user.email} (${state.user.role === 'super_admin' ? 'Super Admin' : state.user.role === 'admin' ? 'Admin' : 'Capitão'})`;
      
      document.querySelectorAll('.admin-only').forEach(el => {
        if (state.user.role === 'capitao') el.classList.add('hidden');
        else el.classList.remove('hidden');
      });
      document.querySelectorAll('.super-only').forEach(el => {
        if (state.user.role === 'super_admin') el.style.display = 'block';
        else el.style.display = 'none';
      });
      
      if (state.user.role === 'super_admin') {
        document.getElementById('super-admin-bar').style.display = 'block';
        document.getElementById('opt-super-admin').style.display = 'block'; 
        await carregarIgrejas();
        if (!state.igrejaAtiva) state.igrejaAtiva = 'frade';
      } else {
        document.getElementById('super-admin-bar').style.display = 'none';
        state.igrejaAtiva = state.user.igrejaId;
      }

      // RODA A MIGRAÇÃO DE CHAMADAS ANTES DE CARREGAR A TELA
      if (state.user.role === 'super_admin') {
        await migrarChamadasAntigas();
      }

      await loadDadosIniciais();
    } catch (e) {
      console.error(e);
      alert("Erro ao carregar dados."); signOut(auth);
    }
  } else {
    state.user = null;
    document.getElementById('login-screen').style.display = 'flex';
    document.getElementById('app-screen').style.display = 'none';
  }
});

// =========================================================
// MIGRAÇÃO DE CHAMADAS ANTIGAS (DATA_CULTO_GRUPO -> IGREJA_DATA_CULTO_GRUPO)
// =========================================================
async function migrarChamadasAntigas() {
  try {
    const q = query(collection(db, 'chamadas'), where('data', '>=', '2000-01-01'), where('data', '<=', '2100-12-31'));
    const snap = await getDocs(q);
    let count = 0;
    
    for (const d of snap.docs) {
      // Se o ID do documento NÃO tem o underline da igreja (ex: "frade_2026...")
      if (d.id.split('_').length === 3) {
        const data = d.data();
        const novoId = `frade_${d.id}`; // Força pro Frade
        
        // Salva na gaveta nova
        await setDoc(doc(db, 'chamadas', novoId), { ...data, igrejaId: 'frade' });
        
        // Apaga a gaveta velha
        await deleteDoc(doc(db, 'chamadas', d.id));
        count++;
      }
    }
    if (count > 0) console.log(`Migradas ${count} chamadas antigas para o padrão V5.`);
  } catch (e) {
    console.error("Erro na migração de chamadas:", e);
  }
}

// =========================================================
// GESTÃO DE IGREJAS (SUPER ADMIN)
// =========================================================
async function carregarIgrejas() {
  let snap = await getDocs(collection(db, 'igrejas'));
  if (snap.empty) {
    await setDoc(doc(db, 'igrejas', 'frade'), { nome: 'Frade' });
    snap = await getDocs(collection(db, 'igrejas'));
  }
  
  state.igrejas = snap.docs.map(d => ({ id: d.id, nome: d.data().nome })).sort((a,b)=>a.nome.localeCompare(b.nome));
  
  const sel = document.getElementById('select-igreja-ativa');
  sel.innerHTML = state.igrejas.map(i => `<option value="${i.id}">${i.nome}</option>`).join('');
  
  if (!state.igrejaAtiva || state.igrejaAtiva === 'global') {
    state.igrejaAtiva = state.igrejas.find(i => i.id === 'frade') ? 'frade' : state.igrejas[0].id;
  }
  sel.value = state.igrejaAtiva;

  const tbody = document.getElementById('tbody-igrejas');
  if (tbody) {
    tbody.innerHTML = state.igrejas.map(i => `
      <tr>
        <td>${i.nome}</td>
        <td>${i.id}</td>
        <td style="text-align:right;">-</td>
      </tr>`).join('');
  }
}

window.mudarIgrejaAtiva = async function() {
  state.igrejaAtiva = document.getElementById('select-igreja-ativa').value;
  await loadDadosIniciais();
}

window.abrirModalIgreja = () => {
  document.getElementById('igreja-nome').value = '';
  document.getElementById('modal-igreja').classList.add('show');
}

window.salvarIgreja = async function() {
  const nome = document.getElementById('igreja-nome').value.trim();
  if(!nome) return;
  const id = nome.toLowerCase().replace(/[^a-z0-9]/g, ''); 
  await setDoc(doc(db, 'igrejas', id), { nome });
  window.closeModal('modal-igreja');
  await carregarIgrejas();
}

// =========================================================
// GESTÃO DE USUÁRIOS (CRIAR E EDITAR)
// =========================================================
window.abrirModalUsuario = () => {
  document.getElementById('modal-user-title').textContent = 'Novo Usuário';
  document.getElementById('user-id').value = '';
  document.getElementById('user-email').value = '';
  document.getElementById('user-email').disabled = false;
  document.getElementById('user-senha').value = '';
  document.getElementById('div-user-senha').style.display = 'block';
  document.getElementById('modal-usuario').classList.add('show');
  
  const selIgreja = document.getElementById('user-igreja');
  selIgreja.innerHTML = state.igrejas.map(i => `<option value="${i.id}">${i.nome}</option>`).join('');
  if(state.igrejaAtiva && state.igrejaAtiva !== 'global') selIgreja.value = state.igrejaAtiva;
  
  document.getElementById('user-role').value = 'admin';
  document.getElementById('user-role').dispatchEvent(new Event('change'));
}

window.editarUsuario = (uid, email, role, igrejaId) => {
  document.getElementById('modal-user-title').textContent = 'Editar Usuário';
  document.getElementById('user-id').value = uid;
  document.getElementById('user-email').value = email;
  document.getElementById('user-email').disabled = true; // Impede trocar o e-mail de login
  document.getElementById('user-senha').value = '';
  document.getElementById('div-user-senha').style.display = 'none'; // Esconde a senha na edição
  document.getElementById('modal-usuario').classList.add('show');
  
  const selIgreja = document.getElementById('user-igreja');
  selIgreja.innerHTML = state.igrejas.map(i => `<option value="${i.id}">${i.nome}</option>`).join('');
  selIgreja.value = igrejaId || '';
  
  document.getElementById('user-role').value = role;
  document.getElementById('user-role').dispatchEvent(new Event('change'));
}

window.salvarUsuario = async function() {
  const uid = document.getElementById('user-id').value;
  const email = document.getElementById('user-email').value;
  const senha = document.getElementById('user-senha').value;
  const role = document.getElementById('user-role').value;
  const igrejaId = document.getElementById('user-igreja').value;
  
  if (!uid && (!email || senha.length < 6)) { 
    alert("Preencha o e-mail e uma senha de no mínimo 6 dígitos."); 
    return; 
  }
  
  try {
    if (uid) {
      // EDIÇÃO
      await updateDoc(doc(db, 'usuarios', uid), { role, igrejaId });
      alert("Usuário atualizado!"); 
    } else {
      // CRIAÇÃO
      const secondaryApp = initializeApp(FIREBASE_CONFIG, "Secondary");
      const secondaryAuth = getAuth(secondaryApp);
      const userCredential = await createUserWithEmailAndPassword(secondaryAuth, email, senha);
      await setDoc(doc(db, 'usuarios', userCredential.user.uid), { email, role, igrejaId });
      await signOut(secondaryAuth);
      await deleteApp(secondaryApp);
      alert("Usuário criado!"); 
    }
    window.closeModal('modal-usuario'); 
    loadUsuarios();
  } catch (e) { alert("Erro: " + e.message); }
}

async function loadUsuarios() {
  const snap = await getDocs(collection(db, 'usuarios'));
  document.getElementById('tbody-usuarios').innerHTML = snap.docs.map(d => {
    const u = d.data();
    const uid = d.id;
    const nomeIgreja = state.igrejas.find(i => i.id === u.igrejaId)?.nome || u.igrejaId || '-';
    return `<tr>
      <td>${u.email}</td>
      <td>${u.role}</td>
      <td>${nomeIgreja}</td>
      <td style="text-align:right;">
        <button class="btn btn-outline btn-sm" onclick="window.editarUsuario('${uid}', '${u.email}', '${u.role}', '${u.igrejaId}')">Editar</button>
        <button class="btn btn-outline btn-sm" onclick="window.redefinirSenha('${u.email}')">Senha</button>
        <button class="btn btn-danger btn-sm" onclick="window.excluirUsuario('${uid}')">Excluir</button>
      </td>
    </tr>`;
  }).join('');
}

window.redefinirSenha = async function(email) {
  if (!confirm(`Enviar e-mail de redefinição de senha para ${email}?`)) return;
  try {
    await sendPasswordResetEmail(auth, email);
    alert(`E-mail de redefinição enviado.`);
  } catch (e) { alert("Erro: " + e.message); }
}

window.excluirUsuario = async function(uid) {
  if (uid === state.user.uid) { alert("Você não pode excluir seu próprio acesso!"); return; }
  if (!confirm("Tem certeza que deseja remover o acesso deste usuário?")) return;
  
  try {
    await deleteDoc(doc(db, 'usuarios', uid));
    loadUsuarios();
    alert("Acesso revogado.");
  } catch (e) { alert("Erro: " + e.message); }
}

// =========================================================
// GRUPOS E PESSOAS
// =========================================================
window.abrirModalGrupo = () => {
  document.getElementById('grupo-nome').value = '';
  document.getElementById('modal-grupo').classList.add('show');
}

window.salvarGrupo = async function() {
  let nome = document.getElementById('grupo-nome').value.trim();
  if(!nome) return;
  if(nome.startsWith('Grupo ')) nome = nome.replace('Grupo ', '');
  
  const docId = `${state.igrejaAtiva}_${nome}`;
  await setDoc(doc(db, 'grupos', docId), { nome, igrejaId: state.igrejaAtiva });
  window.closeModal('modal-grupo');
  await loadGrupos();
}

async function loadGrupos() {
  if(!state.igrejaAtiva) return;
  
  const q = query(collection(db, 'grupos'), where('igrejaId', '==', state.igrejaAtiva));
  let snap = await getDocs(q);
  
  if (snap.empty && state.igrejaAtiva === 'frade') {
    const snapAll = await getDocs(collection(db, 'grupos'));
    for (const d of snapAll.docs) {
       if (!d.data().igrejaId) await updateDoc(doc(db, 'grupos', d.id), { igrejaId: 'frade' });
    }
    snap = await getDocs(q);
  }

  if (snap.empty && state.igrejaAtiva === 'frade') {
    await setDoc(doc(db, 'grupos', 'frade_01'), { nome: '01', igrejaId: 'frade' });
    await setDoc(doc(db, 'grupos', 'frade_02'), { nome: '02', igrejaId: 'frade' });
    snap = await getDocs(q);
  }

  let list = snap.docs.map(d => d.data().nome).sort();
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
      `<tr>
        <td>Grupo ${g}</td>
        <td>${counts[g] || 0} membros</td>
        <td style="text-align:right;">
          <button class="btn btn-outline btn-sm" onclick="window.abrirModalListaGrupo('${g}')">Ver Membros</button>
        </td>
      </tr>`
    ).join('');
  }
}

window.abrirModalListaGrupo = function(grupo) {
  document.getElementById('modal-lista-grupo-title').textContent = `Membros do Grupo ${grupo}`;
  const membros = state.pessoas.filter(p => p.grupo === grupo);
  
  document.getElementById('lista-membros-grupo').innerHTML = membros.map(p => 
    `<div class="person" onclick="window.abrirModalDetalheMembro(${p.id})">
      <div class="info">
        <div class="name">${p.nome}</div>
        <div class="meta">${p.categoria} · ${p.situacao}</div>
      </div>
      <span style="color:var(--muted); font-size:20px;">›</span>
    </div>`
  ).join('');
  
  document.getElementById('modal-lista-grupo').classList.add('show');
}

async function loadPessoas() {
  if(!state.igrejaAtiva) return;

  const q = query(collection(db, 'pessoas'), where('igrejaId', '==', state.igrejaAtiva));
  let snap = await getDocs(q);
  
  if (snap.empty && state.igrejaAtiva === 'frade') {
    const snapAll = await getDocs(collection(db, 'pessoas'));
    let hasMigrated = false;
    for (const d of snapAll.docs) {
       if (!d.data().igrejaId) {
         await updateDoc(doc(db, 'pessoas', d.id), { igrejaId: 'frade' });
         hasMigrated = true;
       }
    }
    if(hasMigrated) snap = await getDocs(q);
  }

  state.pessoas = snap.empty ? [] : snap.docs.map(d => ({...d.data(), id: parseInt(d.id)})).sort((a,b)=>a.nome.localeCompare(b.nome));
  renderPessoasList();
}

function renderPessoasList() {
  const tbody = document.getElementById('tbody-pessoas');
  if(!tbody) return;
  tbody.innerHTML = state.pessoas.map(p => `
    <tr>
      <td>${p.nome}</td>
      <td>Grupo ${p.grupo}</td>
      <td>${p.situacao}</td>
      <td style="text-align:right;">
        <button class="btn btn-outline btn-sm" onclick="window.abrirModalPessoa(${p.id})">Editar</button>
        <button class="btn btn-danger btn-sm" onclick="window.excluirPessoa(${p.id})">Excluir</button>
      </td>
    </tr>
  `).join('');
}

window.excluirPessoa = async function(id) {
  const p = state.pessoas.find(x => x.id === id);
  if(!p) return;
  if(!confirm(`Tem certeza que deseja excluir "${p.nome}"?`)) return;
  
  try {
    await deleteDoc(doc(db, 'pessoas', String(id)));
    await loadPessoas();
    renderGruposList();
    alert("Pessoa excluída.");
  } catch (e) { alert("Erro ao excluir: " + e.message); }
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
    document.getElementById('pessoa-data-entrada').value = p.dataEntrada || '';
  } else {
    document.getElementById('pessoa-id').value = '';
    document.getElementById('pessoa-nome').value = '';
    document.getElementById('pessoa-data-entrada').value = new Date().toISOString().split('T')[0];
  }
  document.getElementById('modal-pessoa').classList.add('show');
}

window.salvarPessoa = async function() {
  const idStr = document.getElementById('pessoa-id').value;
  const nome = document.getElementById('pessoa-nome').value.trim().toUpperCase();
  if (!nome) { alert('Digite o nome.'); return; }
  const p = {
    id: idStr ? parseInt(idStr) : Date.now(),
    nome: nome, 
    grupo: document.getElementById('pessoa-grupo').value,
    categoria: document.getElementById('pessoa-categoria').value,
    situacao: document.getElementById('pessoa-situacao').value,
    sexo: document.getElementById('pessoa-sexo').value,
    dataEntrada: document.getElementById('pessoa-data-entrada').value || '2026-10-25',
    igrejaId: state.igrejaAtiva 
  };
  await setDoc(doc(db, 'pessoas', String(p.id)), p, { merge: true });
  await loadPessoas(); 
  renderGruposList(); 
  window.closeModal('modal-pessoa');
}

// =========================================================
// IMPORTAR EXCEL E MODELO
// =========================================================
window.baixarModeloExcel = function() {
  const ws_data = [
    ["Nome", "Grupo", "Categoria", "Situacao", "Sexo"],
    ["JOÃO DA SILVA", "01", "Adulto", "Membro", "M"],
    ["MARIA SOUZA", "01", "Jovem", "Visitante Frequente", "F"],
    ["PEDRO SANTOS", "02", "Criança (Pequeno) 3-7", "Membro não batizado", "M"]
  ];
  const ws = XLSX.utils.aoa_to_sheet(ws_data);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Modelo");
  XLSX.writeFile(wb, "modelo_membros.xlsx");
}

window.importarExcel = function(event) {
  const file = event.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = async function(e) {
    try {
      const data = new Uint8Array(e.target.result);
      const workbook = XLSX.read(data, { type: 'array' });
      const worksheet = workbook.Sheets[workbook.SheetNames[0]];
      const json = XLSX.utils.sheet_to_json(worksheet);
      
      if (json.length === 0) { alert("A planilha está vazia."); return; }
      if (!confirm(`Deseja importar ${json.length} membros para a igreja ativa?`)) return;

      const batch = writeBatch(db);
      let baseId = Date.now();

      json.forEach((row, index) => {
        const nome = (row['Nome'] || row['nome'] || '').toString().trim().toUpperCase();
        if (!nome) return;

        let grupo = (row['Grupo'] || row['grupo'] || '01').toString().trim();
        if(grupo.includes("Grupo ")) grupo = grupo.replace("Grupo ", "");
        
        const p = {
          id: baseId + index,
          nome: nome,
          grupo: grupo.padStart(2, '0'),
          categoria: (row['Categoria'] || row['categoria'] || 'Adulto').toString().trim(),
          situacao: (row['Situacao'] || row['situacao'] || 'Membro').toString().trim(),
          sexo: (row['Sexo'] || row['sexo'] || 'M').toString().trim().toUpperCase(),
          dataEntrada: new Date().toISOString().split('T')[0],
          igrejaId: state.igrejaAtiva
        };

        batch.set(doc(db, 'pessoas', String(p.id)), p, { merge: true });
      });

      await batch.commit();
      alert("Importação concluída!");
      document.getElementById('input-excel').value = '';
      await loadPessoas();
      renderGruposList();

    } catch (error) {
      console.error(error);
      alert("Erro ao ler o arquivo.");
    }
  };
  reader.readAsArrayBuffer(file);
}

// =========================================================
// DETALHES DO MEMBRO
// =========================================================
window.abrirModalDetalheMembro = async function(id) {
  state.modalMembroId = id;
  state.modalMembroYear = new Date().getFullYear();
  state.modalMembroMonth = new Date().getMonth();
  document.getElementById('modal-detalhe-membro').classList.add('show');
  await atualizarVisualizacaoMembro();
}

async function atualizarVisualizacaoMembro() {
  const person = state.pessoas.find(p => p.id === state.modalMembroId);
  if(!person) return;

  document.getElementById('modal-detalhe-membro-title').textContent = person.nome;
  document.getElementById('detalhe-membro-info').innerHTML = `Grupo ${person.grupo} | ${person.categoria}`;

  const q = query(collection(db, 'chamadas'), where('grupo', '==', person.grupo), where('igrejaId', '==', state.igrejaAtiva));
  const snap = await getDocs(q);
  let chamadas = snap.docs.map(d => d.data());
  
  const inicio = person.dataEntrada || '2026-10-25';
  chamadas = chamadas.filter(c => c.data >= inicio);

  const agrupadasGlobal = agruparChamadas(chamadas);
  
  const year = state.modalMembroYear;
  const month = state.modalMembroMonth;
  const monthStr = String(month + 1).padStart(2, '0');
  const prefix = `${year}-${monthStr}`;
  const chamadasMes = chamadas.filter(c => c.data.startsWith(prefix));
  const agrupadasMes = agruparChamadas(chamadasMes);

  const totalSessoes = agrupadasGlobal.length;
  let totalPresente = 0;
  agrupadasGlobal.forEach(c => { if(c.presentes.has(person.id)) totalPresente++; });
  const taxaTotal = totalSessoes === 0 ? 0 : ((totalPresente / totalSessoes) * 100).toFixed(0);

  const mesSessoes = agrupadasMes.length;
  let mesPresente = 0;
  agrupadasMes.forEach(c => { if(c.presentes.has(person.id)) mesPresente++; });
  const taxaMes = mesSessoes === 0 ? 0 : ((mesPresente / mesSessoes) * 100).toFixed(0);

  document.getElementById('detalhe-membro-stats').innerHTML = `
    <div style="background:#f9f9f9; padding:10px; border-radius:8px;">
      <div style="font-size:11px; color:var(--muted); text-transform:uppercase;">Total Geral</div>
      <div style="font-size:16px; font-weight:bold;">${totalPresente} / ${totalSessoes} <span style="font-size:12px; color:${taxaTotal < 50 ? 'var(--red)' : 'var(--present)'}">(${taxaTotal}%)</span></div>
    </div>
    <div style="background:#f9f9f9; padding:10px; border-radius:8px;">
      <div style="font-size:11px; color:var(--muted); text-transform:uppercase;">Mês Atual</div>
      <div style="font-size:16px; font-weight:bold;">${mesPresente} / ${mesSessoes} <span style="font-size:12px; color:${taxaMes < 50 ? 'var(--red)' : 'var(--present)'}">(${taxaMes}%)</span></div>
    </div>
  `;

  renderCalendarioMembro(agrupadasGlobal, person.id);
}

function renderCalendarioMembro(agrupadas, personId) {
  const year = state.modalMembroYear;
  const month = state.modalMembroMonth;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const firstDay = new Date(year, month, 1).getDay();
  const monthStr = String(month + 1).padStart(2, '0');
  const prefix = `${year}-${monthStr}`;
  
  let html = `
    <div class="calendar-nav">
      <button class="btn btn-outline btn-sm" onclick="window.mudarMesMembro(-1)">&lt;</button>
      <strong>${MESES[month]} / ${year}</strong>
      <button class="btn btn-outline btn-sm" onclick="window.mudarMesMembro(1)">&gt;</button>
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
      const hasEBD = dayCalls.some(c => c.culto === 'EBD');
      const hasDom = dayCalls.some(c => c.culto === 'Domingo');
      const presentEBD = hasEBD && dayCalls.find(c => c.culto === 'EBD').presentes.has(personId);
      const presentDom = hasDom && dayCalls.find(c => c.culto === 'Domingo').presentes.has(personId);

      if (hasEBD && hasDom) {
        if (presentEBD && presentDom) html += `<div class="calendar-day split-both">${d}</div>`;
        else if (presentEBD && !presentDom) html += `<div class="calendar-day split-ebd">${d}</div>`;
        else if (!presentEBD && presentDom) html += `<div class="calendar-day split-dom">${d}</div>`;
        else html += `<div class="calendar-day absent">${d}</div>`;
      } else {
        const wasPresent = dayCalls.some(c => c.presentes.has(personId));
        if (wasPresent) html += `<div class="calendar-day present">${d}</div>`;
        else html += `<div class="calendar-day absent">${d}</div>`;
      }
    }
  }
  html += `</div>`;
  document.getElementById('detalhe-membro-calendario').innerHTML = html;
}

window.mudarMesMembro = async (delta) => {
  state.modalMembroMonth += delta;
  if (state.modalMembroMonth > 11) { state.modalMembroMonth = 0; state.modalMembroYear++; }
  if (state.modalMembroMonth < 0) { state.modalMembroMonth = 11; state.modalMembroYear--; }
  await atualizarVisualizacaoMembro();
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
  if(!state.igrejaAtiva) return;

  const groups = state.grupoView === 'todos' ? state.grupos : [state.grupoView];
  const all = new Set();
  for (const g of groups) {
    const docId = `${state.igrejaAtiva}_${state.data}_${state.culto}_${g}`;
    const ref = doc(db, 'chamadas', docId);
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
  if (state.user.role === 'capitao') { showToast("Apenas admin pode alterar."); return; }
  const person = state.pessoas.find(p => p.id === id);
  if(!person) return;
  const wasPresent = state.presentes.has(id);
  if (wasPresent) state.presentes.delete(id); else state.presentes.add(id);
  
  const card = document.querySelector(`.person[data-id="${id}"]`);
  if (card) { card.classList.toggle('present', !wasPresent); card.querySelector('.check').textContent = !wasPresent ? '✓' : ''; }
  
  const docId = `${state.igrejaAtiva}_${state.data}_${state.culto}_${person.grupo}`;
  const ref = doc(db, 'chamadas', docId);
  const meta = { data: state.data, culto: state.culto, grupo: person.grupo, igrejaId: state.igrejaAtiva, updatedAt: serverTimestamp() };
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) await setDoc(ref, { ...meta, presentes: wasPresent ? [] : [id] });
    else await updateDoc(ref, wasPresent ? { presentes: arrayRemove(id) } : { presentes: arrayUnion(id) });
  } catch(e) { showToast("Erro ao salvar."); }
  renderPeople();
}

async function loadHistorico() {
  if(!state.igrejaAtiva) return;

  const q = query(collection(db, 'chamadas'), where('igrejaId', '==', state.igrejaAtiva), where('data', '>=', '2000-01-01'), where('data', '<=', '2100-12-31'));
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
  
  const selFiltro = document.getElementById('hist-filtro');
  let opcoes = `<option value="todos">Mostrar Todos</option>`;
  state.grupos.forEach(g => opcoes += `<option value="${g}">Apenas Grupo ${g}</option>`);
  opcoes += `<option value="V">Apenas Varões (V)</option><option value="S">Apenas Servas (S)</option><option value="J">Apenas Jovens (J)</option><option value="CIA">Apenas CIA</option>`;
  selFiltro.innerHTML = opcoes;

  const all = new Set();
  for (const g of state.grupos) {
    const docId = `${state.igrejaAtiva}_${data}_${culto}_${g}`;
    const snap = await getDoc(doc(db, 'chamadas', docId));
    if (snap.exists()) snap.data().presentes.forEach(id => all.add(id));
  }
  state.editHistPresentes = all;
  window.renderHistModalPeople();
  document.getElementById('hist-view').hidden = false; document.getElementById('hist-edit').hidden = true;
  document.getElementById('btn-editar-hist').style.display = state.user.role === 'capitao' ? 'none' : 'block';
  document.getElementById('btn-excluir-hist').style.display = state.user.role === 'capitao' ? 'none' : 'block';
  document.getElementById('btn-salvar-hist').style.display = 'none';
  document.getElementById('modal-historico').classList.add('show');
}

window.renderHistModalPeople = () => {
  const container = document.getElementById('hist-edit').hidden ? document.getElementById('hist-view') : document.getElementById('hist-edit');
  const filtro = document.getElementById('hist-filtro').value;
  const isEditing = !document.getElementById('hist-edit').hidden;
  
  let people = state.pessoas;
  if (filtro !== 'todos') {
    if (state.grupos.includes(filtro)) people = people.filter(p => p.grupo === filtro);
    else people = people.filter(p => getClasse(p) === filtro);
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
    const novoDocId = `${state.igrejaAtiva}_${novaData}_${novoCulto}_${g}`;
    const antigoDocId = `${state.igrejaAtiva}_${state.editHistData}_${state.editHistCulto}_${g}`;
    
    await setDoc(doc(db, 'chamadas', novoDocId), { data: novaData, culto: novoCulto, grupo: g, igrejaId: state.igrejaAtiva, presentes: presentesG, updatedAt: serverTimestamp() });
    
    if (novaData !== state.editHistData || novoCulto !== state.editHistCulto) {
      await deleteDoc(doc(db, 'chamadas', antigoDocId));
    }
  }
  window.closeModal('modal-historico'); showToast("Salvo!"); loadHistorico();
}

window.excluirChamadaHist = async () => {
  if(!confirm("Excluir esta chamada?")) return;
  for (const g of state.grupos) {
    const docId = `${state.igrejaAtiva}_${state.editHistData}_${state.editHistCulto}_${g}`;
    await deleteDoc(doc(db, 'chamadas', docId));
  }
  window.closeModal('modal-historico'); loadHistorico();
}

// =========================================================
// RELATÓRIOS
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
  if(!state.igrejaAtiva) return;

  const year = document.getElementById('report-year').value;
  const q = query(collection(db, 'chamadas'), where('igrejaId', '==', state.igrejaAtiva), where('data', '>=', `${year}-01-01`), where('data', '<=', `${year}-12-31`));
  const snap = await getDocs(q);
  const raw = snap.docs.map(d => d.data());
  reportCacheRaw = raw;
  
  const grupoFilter = document.getElementById('report-grupo').value;
  let filtered = raw;
  if (grupoFilter !== 'todos') filtered = filtered.filter(c => c.grupo === grupoFilter);
  
  const selectedMonths = [...document.querySelectorAll('.month-chip.selected')].map(el => parseInt(el.dataset.month));
  if (selectedMonths.length > 0) {
    filtered = filtered.filter(c => selectedMonths.includes(parseInt(c.data.slice(5, 7))));
  }
  
  const agrupados = agruparChamadas(filtered);
  
  const sessoes = {}, presentes = {};
  CULTOS.forEach(c => { sessoes[c] = 0; presentes[c] = 0; });
  agrupados.forEach(ch => { sessoes[ch.culto]++; presentes[ch.culto] += ch.presentes.size; });
  const medias = CULTOS.map(c => sessoes[c] === 0 ? 0 : parseFloat((presentes[c] / sessoes[c]).toFixed(1)));
  
  if(window.chartCulto) window.chartCulto.destroy();
  window.chartCulto = new Chart(document.getElementById('chart-culto'), {
    type: 'bar', data: { labels: CULTOS, datasets: [{ label: 'Média', data: medias, backgroundColor: '#c8102e' }] },
    options: { responsive: true, maintainAspectRatio: false }
  });

  const domingos = agrupados.filter(c => c.culto === 'Domingo').sort((a,b) => a.data.localeCompare(b.data));
  let totalDomingo = 0, totalFaltaram = 0, rowsHtml = '';

  domingos.forEach(dom => {
    const ebd = agrupados.find(c => c.data === dom.data && c.culto === 'EBD');
    if (ebd) {
      let faltaram = 0;
      dom.presentes.forEach(id => { if (!ebd.presentes.has(id)) faltaram++; });
      const perc = dom.presentes.size === 0 ? 0 : ((faltaram / dom.presentes.size) * 100).toFixed(1);
      totalDomingo += dom.presentes.size; totalFaltaram += faltaram;
      rowsHtml += `<tr><td>${formatDate(dom.data)}</td><td>${ebd.presentes.size}</td><td>${dom.presentes.size}</td><td style="color:var(--red); font-weight:bold;">${faltaram} (${perc}%)</td></tr>`;
    }
  });

  const mediaPerc = totalDomingo === 0 ? 0 : ((totalFaltaram / totalDomingo) * 100).toFixed(1);
  document.getElementById('relatorio-ebd-domingo').innerHTML = `
    <div style="background:#f9f9f9; padding:12px; border-radius:8px; margin-bottom:12px; text-align:center;">
      <div style="font-size:24px; font-weight:bold; color:var(--red);">${mediaPerc}%</div>
      <div style="font-size:12px; color:var(--muted);">Média geral de faltantes na EBD</div>
    </div>
    <div class="table-wrap">
      <table>
        <thead><tr><th>Data</th><th>EBD</th><th>Domingo</th><th>Faltaram EBD</th></tr></thead>
        <tbody>${rowsHtml.length ? rowsHtml : '<tr><td colspan="4" style="text-align:center;">Sem dados no período.</td></tr>'}</tbody>
      </table>
    </div>`;

  const sessoesPorGrupo = {};
  state.grupos.forEach(g => sessoesPorGrupo[g] = 0);
  filtered.forEach(ch => { if(sessoesPorGrupo[ch.grupo] !== undefined) sessoesPorGrupo[ch.grupo]++; });
  
  const stats = {};
  state.pessoas.forEach(p => stats[p.id] = { pessoa: p, attended: 0, total: 0 });
  filtered.forEach(ch => ch.presentes.forEach(id => { if(stats[id]) stats[id].attended++; }));
  
  Object.values(stats).forEach(s => {
    const p = s.pessoa;
    const inicio = p.dataEntrada || '2026-10-25';
    s.total = filtered.filter(c => c.grupo === p.grupo && c.data >= inicio).length;
  });
  
  state.rankingData = Object.values(stats).map(s => ({ ...s, rate: s.total > 0 ? (s.attended / s.total * 100) : 0 }));
  window.sortRanking(state.sortRankingCol, state.sortRankingDir);
  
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
  
  let chamadas = raw.filter(c => c.data.startsWith(prefix) && c.grupo === person.grupo);
  chamadas = chamadas.filter(c => c.data >= (person.dataEntrada || '2026-10-25'));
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
      const hasEBD = dayCalls.some(c => c.culto === 'EBD');
      const hasDom = dayCalls.some(c => c.culto === 'Domingo');
      const presentEBD = hasEBD && dayCalls.find(c => c.culto === 'EBD').presentes.has(personId);
      const presentDom = hasDom && dayCalls.find(c => c.culto === 'Domingo').presentes.has(personId);

      if (hasEBD && hasDom) {
        if (presentEBD && presentDom) html += `<div class="calendar-day split-both">${d}</div>`;
        else if (presentEBD && !presentDom) html += `<div class="calendar-day split-ebd">${d}</div>`;
        else if (!presentEBD && presentDom) html += `<div class="calendar-day split-dom">${d}</div>`;
        else html += `<div class="calendar-day absent">${d}</div>`;
      } else {
        const wasPresent = dayCalls.some(c => c.presentes.has(personId));
        if (wasPresent) html += `<div class="calendar-day present">${d}</div>`;
        else html += `<div class="calendar-day absent">${d}</div>`;
      }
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
// INICIALIZAÇÃO
// =========================================================
async function loadDadosIniciais() {
  document.getElementById('header-titulo').textContent = state.user.role === 'super_admin' ? `Igreja ${state.igrejas.find(i=>i.id===state.igrejaAtiva)?.nome || ''}` : 'Igreja FRADE';
  
  await loadGrupos(); 
  await loadPessoas(); 
  renderGruposList(); 
  
  if (!document.getElementById('report-year').innerHTML) {
    document.getElementById('report-year').innerHTML = [2025, 2026, 2027, 2028].map(y => `<option value="${y}" ${y===new Date().getFullYear()?'selected':''}>${y}</option>`).join('');
    const monthsGrid = document.getElementById('months-grid');
    monthsGrid.innerHTML = MESES.map((m, i) => `<button class="month-chip" data-month="${i+1}">${m}</button>`).join('');
    monthsGrid.querySelectorAll('.month-chip').forEach(chip => {
      chip.addEventListener('click', () => { chip.classList.toggle('selected'); loadReports(); });
    });
    document.getElementById('input-data').value = state.data;
    document.getElementById('select-culto').innerHTML = CULTOS.map(c => `<option value="${c}">${c}</option>`).join('');
  }
  
  loadChamada();
  if(state.user.role !== 'capitao') loadUsuarios();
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

const btnRanking = document.getElementById('btn-toggle-ranking');
if (btnRanking) {
  btnRanking.addEventListener('click', (e) => {
    const c = document.getElementById('ranking-content');
    if (!c) return;
    const isHidden = c.style.display === 'none';
    c.style.display = isHidden ? 'block' : 'none';
    e.target.textContent = isHidden ? 'Ocultar' : 'Mostrar Ranking';
  });
}

const btnEbd = document.getElementById('btn-toggle-ebd');
if (btnEbd) {
  btnEbd.addEventListener('click', (e) => {
    const parentContainer = e.target.closest('.chart-container');
    if (parentContainer) {
      let contentDiv = parentContainer.querySelector('#ebd-domingo-content');
      if (!contentDiv) {
          const divs = parentContainer.querySelectorAll('div');
          contentDiv = divs[divs.length - 1]; 
      }
      if (contentDiv) {
        const isHidden = contentDiv.style.display === 'none';
        contentDiv.style.display = isHidden ? 'block' : 'none';
        e.target.textContent = isHidden ? 'Ocultar' : 'Mostrar';
      }
    }
  });
}
