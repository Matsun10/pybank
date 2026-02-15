import { app } from "./firebase.js";
// app está inicializado. Se quiser Firestore/Auth depois, a gente adiciona aqui.
/* =========================================================
   BASE
========================================================= */
let usuarios = JSON.parse(localStorage.getItem("pybank")) || {};

const SENHA_ADMIN = "2613"; // 🔐 TROQUE AQUI
const DUE_DAY = 10;

const CASHBACK_BASE = 0.02;
const JUROS_FATURA_ATRASO = 0.03;

const JUROS_EMPRESTIMO_BASE = 0.10;
const RF_RENDIMENTO_MES = 0.05;

const TAXA_MANUTENCAO = 5.00;
const TAXA_MANUTENCAO_SALDO_LIMITE = 50;
const TAXA_MANUTENCAO_PJ = 9.90;

const IMPOSTO_GANHO_RF = 0.05;
const IMPOSTO_LUCRO_ACOES = 0.15;

const SUSPICIOUS_PIX = 500;
const SUSPICIOUS_COMPRA = 800;

const LOGIN_NOITE_INI = 0;
const LOGIN_NOITE_FIM = 6;

function salvar(){ localStorage.setItem("pybank", JSON.stringify(usuarios)); }
function fmt(n){ return (Number(n)||0).toFixed(2); }
function clamp(n,a,b){ return Math.max(a, Math.min(b,n)); }

function now(){ return new Date(); }
function monthKey(){ const d=now(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}`; }
function dayKey(){ const d=now(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`; }

function nowStr(){
  const d=now();
  const dd=String(d.getDate()).padStart(2,"0");
  const mm=String(d.getMonth()+1).padStart(2,"0");
  const yyyy=d.getFullYear();
  const hh=String(d.getHours()).padStart(2,"0");
  const mi=String(d.getMinutes()).padStart(2,"0");
  return `${dd}/${mm}/${yyyy} ${hh}:${mi}`;
}
function logar(user,tipo,texto){
  if(!usuarios[user].historico) usuarios[user].historico=[];
  usuarios[user].historico.unshift(`${nowStr()} • [${tipo}] ${texto}`);
}
function escapeHtml(str){
  return String(str).replace(/[&<>"']/g,(m)=>({
    "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;"
  }[m]));
}

/* ✅ TOAST com tempo (2FA = 8s) */
function toast(msg,type="ok",title="PyBank",tempo=2600){
  const wrap=document.getElementById("toastWrap");
  const t=document.createElement("div");
  t.className=`toast ${type}`;
  t.innerHTML=`<div class="tTitle">${title}</div><div class="tMsg">${msg}</div>`;
  wrap.appendChild(t);

  const fadeAt = Math.max(300, tempo - 400);
  setTimeout(()=>{ t.style.opacity="0"; t.style.transform="translateY(-6px)"; }, fadeAt);
  setTimeout(()=>{ t.remove(); }, tempo);
}

/* =========================================================
   DEVICE / SEGURANÇA
========================================================= */
function getDeviceId(){
  let id=localStorage.getItem("pybank_device_id");
  if(!id){
    id="DEV-"+Math.random().toString(16).slice(2,10).toUpperCase();
    localStorage.setItem("pybank_device_id",id);
  }
  return id;
}
function isNightLogin(){
  const h=now().getHours();
  return (h>=LOGIN_NOITE_INI && h<LOGIN_NOITE_FIM);
}

/* =========================================================
   HASH (senha)
========================================================= */
async function sha256(text){
  const enc=new TextEncoder().encode(text);
  const buf=await crypto.subtle.digest("SHA-256",enc);
  const arr=Array.from(new Uint8Array(buf));
  return arr.map(b=>b.toString(16).padStart(2,"0")).join("");
}
async function checarSenha(user,senhaDigitada){
  const u=usuarios[user];
  if(!u) return false;

  if(u.senha_hash){
    const h=await sha256(senhaDigitada);
    return h===u.senha_hash;
  }
  if(u.senha && u.senha===senhaDigitada){
    u.senha_hash=await sha256(senhaDigitada);
    delete u.senha;
    salvar();
    return true;
  }
  return false;
}

/* =========================================================
   CARTÃO / VIP
========================================================= */
function gerarCartao(nome){
  function num(q){ let n=""; for(let i=0;i<q;i++) n+=Math.floor(Math.random()*10); return n; }
  return{
    numero: num(4)+" "+num(4)+" "+num(4)+" "+num(4),
    validade:"12/29",
    cvv:num(3),
    nome:nome.toUpperCase(),
    bloqueado:false,
    limite:500,
    usado:0,
    fatura:0,
    vencimentoDia: DUE_DAY,
    atrasoMeses:0,
    bomPagadorStreak:0
  };
}
function gerarCartaoTemporario(nome){
  const c=gerarCartao(nome);
  c.validade="TEMP";
  c.temporario=true;
  return c;
}
let cvvVisivel=false;
let cartaoTempAtual=null;

function calcNivel(score){
  if(score>=850) return "Black";
  if(score>=700) return "Ouro";
  if(score>=600) return "Prata";
  return "Bronze";
}
function vipTier(user){
  const u=usuarios[user];
  const s=u.score||500;
  const streak=u.cartao?.bomPagadorStreak||0;
  if(s>=850 && streak>=3) return "VIP-Black";
  if(s>=700 && streak>=2) return "VIP-Ouro";
  if(s>=600 && streak>=1) return "VIP-Prata";
  return "VIP-Bronze";
}
function cashbackRate(user){
  const tier=vipTier(user);
  if(tier==="VIP-Black") return CASHBACK_BASE+0.03;
  if(tier==="VIP-Ouro")  return CASHBACK_BASE+0.02;
  if(tier==="VIP-Prata") return CASHBACK_BASE+0.01;
  return CASHBACK_BASE;
}
function jurosEmprestimo(user){
  const tier=vipTier(user);
  if(tier==="VIP-Black") return JUROS_EMPRESTIMO_BASE-0.04;
  if(tier==="VIP-Ouro")  return JUROS_EMPRESTIMO_BASE-0.03;
  if(tier==="VIP-Prata") return JUROS_EMPRESTIMO_BASE-0.02;
  return JUROS_EMPRESTIMO_BASE;
}

/* =========================================================
   ECONOMIA GLOBAL (Banco Central / inflação / eventos)
========================================================= */
function loadGlobal(){
  let g = JSON.parse(localStorage.getItem("pybank_global")) || null;
  if(!g){
    g = {
      mesKey: monthKey(),
      taxaBase: 0.12,
      inflacao: 0.04,
      eventoAtual: "Normal",
      pycPrice: 1.00,
      marketFee: 0.02,
      _impactBolsa: 0
    };
    localStorage.setItem("pybank_global", JSON.stringify(g));
  }
  return g;
}
function saveGlobal(g){ localStorage.setItem("pybank_global", JSON.stringify(g)); }

function globalRefreshOnMonthTurn(){
  const g = loadGlobal();

  let pct = (Math.random()*0.30) - 0.12;
  g.pycPrice = Math.max(0.10, Number((g.pycPrice*(1+pct)).toFixed(2)));

  g.inflacao = Number((0.02 + Math.random()*0.04).toFixed(3));
  g.taxaBase = Number((0.09 + Math.random()*0.07).toFixed(3));

  if(Math.random() < 0.25){
    const eventos = [
      {nome:"Crise Econômica", taxa:+0.03, infl:+0.02, bolsa:-0.08},
      {nome:"Boom Tecnológico", taxa:-0.02, infl:-0.01, bolsa:+0.12},
      {nome:"Regulamentação Nova", taxa:+0.01, infl:+0.01, bolsa:-0.03},
      {nome:"Maré Verde", taxa:-0.01, infl:-0.005, bolsa:+0.07},
      {nome:"Normal", taxa:0, infl:0, bolsa:0}
    ];
    const e = eventos[Math.floor(Math.random()*eventos.length)];
    g.eventoAtual = e.nome;
    g.taxaBase = Number(clamp(g.taxaBase + e.taxa, 0.05, 0.25).toFixed(3));
    g.inflacao = Number(clamp(g.inflacao + e.infl, 0.01, 0.12).toFixed(3));
    g._impactBolsa = e.bolsa;
  }else{
    g.eventoAtual = "Normal";
    g._impactBolsa = 0;
  }

  g.mesKey = monthKey();
  saveGlobal(g);
  return g;
}

function impostoProgressivo(user, ganhoMes=0){
  const u = usuarios[user];
  let imposto = 0;

  if(u.saldo > 5000) imposto += u.saldo * 0.005;
  else if(u.saldo > 2000) imposto += u.saldo * 0.003;

  if(ganhoMes > 500) imposto += ganhoMes * 0.06;
  else if(ganhoMes > 200) imposto += ganhoMes * 0.03;

  imposto = Number(imposto.toFixed(2));
  return Math.max(0, imposto);
}

/* =========================================================
   BOLSA FAKE
========================================================= */
const bolsa=[
  {ticker:"PYB", nome:"PyBank Tech", preco:25.00},
  {ticker:"GRA", nome:"GreenAqua", preco:12.50},
  {ticker:"BLU", nome:"BlueWave", preco:18.30},
  {ticker:"SOL", nome:"SolarX", preco:9.90},
  {ticker:"NEX", nome:"NextMiner", preco:31.20}
];
function getBolsaState(){
  let s=JSON.parse(localStorage.getItem("pybank_bolsa"))||null;
  if(!s || !s.preco){
    s={updatedMonth:monthKey(), preco:Object.fromEntries(bolsa.map(a=>[a.ticker,a.preco]))};
    localStorage.setItem("pybank_bolsa",JSON.stringify(s));
  }
  return s;
}
function setBolsaState(s){ localStorage.setItem("pybank_bolsa",JSON.stringify(s)); }

/* =========================================================
   CONQUISTAS / PyCoin
========================================================= */
const conquistasDef=[
  {id:"first_deposit", nome:"Primeiro Depósito", desc:"Faça seu primeiro depósito.", reward:20},
  {id:"first_pix", nome:"Primeiro PIX", desc:"Envie um PIX pela primeira vez.", reward:25},
  {id:"saldo_1000", nome:"Milionário (de leve)", desc:"Chegue a R$ 1.000 de saldo.", reward:40},
  {id:"pay_fatura", nome:"Pagador", desc:"Pague a fatura pelo menos 1 vez.", reward:30},
  {id:"invest_rf", nome:"Investidor RF", desc:"Aplique em RF pela primeira vez.", reward:20},
  {id:"invest_rv", nome:"Investidor RV", desc:"Aplique em RV pela primeira vez.", reward:20},
  {id:"finish_loan", nome:"Quitou Empréstimo", desc:"Finalize um empréstimo.", reward:60},
  {id:"pj_create", nome:"Empreendedor", desc:"Crie uma conta PJ.", reward:50},
  {id:"bolsa_trade", nome:"Trader", desc:"Compre ou venda ações.", reward:35}
];
function ensureAchievements(user){
  if(!Array.isArray(usuarios[user].conquistas)) usuarios[user].conquistas=[];
  if(typeof usuarios[user].pycoin!=="number") usuarios[user].pycoin=0;
}
function hasConquista(user,id){ ensureAchievements(user); return usuarios[user].conquistas.includes(id); }
function unlockConquista(user,id){
  ensureAchievements(user);
  if(hasConquista(user,id)) return;
  const def=conquistasDef.find(c=>c.id===id);
  usuarios[user].conquistas.push(id);
  const reward=def?def.reward:10;
  usuarios[user].pycoin+=reward;
  logar(user,"CONQUISTA",`🏆 ${def?.nome||id} (+${reward} PyCoin)`);
  toast(`🏆 Conquista: ${def?.nome||id} (+${reward} PyCoin)`,"ok","Conquistas", 3200);
}

/* =========================================================
   ENSURE USER + EXTRAS
========================================================= */
function ensureExtras(user){
  const u=usuarios[user];

  if(!u.perfil) u.perfil={avatar:"😎", bio:"", titulo:"Cliente PyBank"};
  if(!u.cfg) u.cfg={som:true};

  if(!u.sec) u.sec={devices:[], logins:[], lastLogin:null, flags:[]};
  if(!Array.isArray(u.sec.devices)) u.sec.devices=[];
  if(!Array.isArray(u.sec.logins)) u.sec.logins=[];
  if(!Array.isArray(u.sec.flags)) u.sec.flags=[];

  if(!u.invest) u.invest={rf:0, rv:0};
  if(typeof u.cofrinho!=="number") u.cofrinho=0;

  if(!u.carteira) u.carteira={pos:{}, custos:{}};

  if(typeof u.isPJ!=="boolean") u.isPJ=false;
  if(!u.pj) u.pj={cnpj:null, saldo:0, receitaMes:120, custosMes:80, funcionarios:1};

  // skins do cartão (não muda layout, só fundo)
  if(!u.cosmetics) u.cosmetics={ cardSkin:"classic" };

  ensureAchievements(user);
  ensureGame(user);       // modo jogo
  ensureMissions(user);   // missões
  salvar();
}

function ensureUser(u){
  const base=usuarios[u];
  if(!base) return;

  if(typeof base.saldo!=="number") base.saldo=20;
  if(!base.mesSim) base.mesSim=1;

  if(typeof base.score!=="number") base.score=500;
  base.nivel=calcNivel(base.score);

  if(!base.cartao) base.cartao=gerarCartao(u);

  if(!base.emprestimo) base.emprestimo={ativo:false,total:0,restante:0,parcela:0,parcelasRestantes:0,juros:JUROS_EMPRESTIMO_BASE};

  if(!Array.isArray(base.historico)) base.historico=[`${nowStr()} • [SISTEMA] Conta pronta`];
  if(!Array.isArray(base.relatorios)) base.relatorios=[];

  ensureExtras(u);
  salvar();
}

/* =========================================================
   GAME MODE (XP/LEVEL/EMPREGOS/EVENTOS/RANKING/AUTO MÊS)
========================================================= */
const GAME = {
  monthIntervalMs: 3 * 60 * 1000, // 3 minutos
  xpTable: {
    dep: 5,
    pix: 10,
    payFatura: 15,
    buyCard: 10,
    invest: 20,
    loanPay: 20,
    market: 12,
    crypto: 12,
    bolsa: 12,
    month: 25,
    mission: 20
  },
  jobs: [
    { id:"student", nome:"Estudante", salario:80 },
    { id:"clt", nome:"CLT", salario:220 },
    { id:"freela", nome:"Freelancer", salario:180, bonusChance:0.25, bonusMin:20, bonusMax:120 },
    { id:"dev", nome:"Dev Jr", salario:300, bonusChance:0.20, bonusMin:30, bonusMax:150 },
    { id:"boss", nome:"Empresário", salario:260, bonusChance:0.35, bonusMin:40, bonusMax:220 }
  ],
  events: [
    { id:"promo", nome:"Promo surpresa", desc:"Cupom do PyBank: +R$ 25", run:(u)=>giveMoney(u,25,"EVENTO","Promo surpresa +R$25") },
    { id:"fine", nome:"Taxa inesperada", desc:"Taxa do governo: -R$ 10", run:(u)=>takeMoney(u,10,"EVENTO","Taxa inesperada -R$10") },
    { id:"gift", nome:"Cashback extra", desc:"Cashback extra +R$ 15", run:(u)=>giveMoney(u,15,"EVENTO","Cashback extra +R$15") },
    { id:"scam", nome:"Golpe bloqueado", desc:"Anti-fraude evitou golpe: +Score", run:(u)=>addScore(u,12,"SEG","Golpe bloqueado (score +12)") },
    { id:"side", nome:"Trampo extra", desc:"Você fez um bico: +R$ 35", run:(u)=>giveMoney(u,35,"EVENTO","Bico +R$35") },
    { id:"nothing", nome:"Mês normal", desc:"Nada de especial.", run:(u)=>logar(u,"EVENTO","Mês normal (sem evento)") },
  ],
};

function ensureGame(user){
  if(!usuarios[user]) return;
  const u=usuarios[user];
  if(!u.game) u.game={};
  if(typeof u.game.xp!=="number") u.game.xp=0;
  if(typeof u.game.level!=="number") u.game.level=1;
  if(!Array.isArray(u.game.badges)) u.game.badges=[];
  if(typeof u.game.seasonPoints!=="number") u.game.seasonPoints=0;
  if(!u.game.job) u.game.job=GAME.jobs[0].id;
  if(typeof u.game.lastAutoMonth!=="number") u.game.lastAutoMonth=0;
}
function xpNeed(level){ return 80 + level*40; }

function addXP(user, amount){
  ensureUser(user); ensureGame(user);
  const g=usuarios[user].game;
  g.xp += amount;
  g.seasonPoints += amount;

  let ups=0;
  while(g.xp >= xpNeed(g.level)){
    g.xp -= xpNeed(g.level);
    g.level += 1;
    ups++;

    usuarios[user].pycoin += 10;
    usuarios[user].cartao.limite += 25;
    logar(user,"GAME",`LEVEL UP! Nível ${g.level} (+10 PyCoin, +R$25 limite)`);
    toast(`Level up! Nível ${g.level} 🎮`, "ok", "Game", 2600);
  }
  if(ups>0) salvar();
}

function addScore(user, amount, tipo="SISTEMA", texto=""){
  ensureUser(user);
  usuarios[user].score = clamp((usuarios[user].score||500) + amount, 300, 999);
  usuarios[user].nivel = calcNivel(usuarios[user].score);
  if(texto) logar(user,tipo,texto);
}
function giveMoney(user, v, tipo="SISTEMA", texto=""){
  ensureUser(user);
  usuarios[user].saldo += v;
  if(texto) logar(user,tipo,texto);
  salvar();
}
function takeMoney(user, v, tipo="SISTEMA", texto=""){
  ensureUser(user);
  usuarios[user].saldo = Math.max(0, usuarios[user].saldo - v);
  if(texto) logar(user,tipo,texto);
  salvar();
}
function getJob(user){
  ensureUser(user); ensureGame(user);
  const id=usuarios[user].game.job;
  return GAME.jobs.find(j=>j.id===id) || GAME.jobs[0];
}

function telaJob(){
  const user=getLogado(); if(!user) return telaLogin();
  ensureUser(user); ensureGame(user);

  const current=getJob(user);
  document.getElementById("app").innerHTML=`
    <div class="card">
      <h2>Emprego (Game)</h2>
      <div class="note">
        <div><b>Atual:</b> ${current.nome}</div>
        <div class="small">Salário por mês: <b>R$ ${fmt(current.salario)}</b></div>
      </div>

      <select id="jobSel" style="margin-top:10px;">
        ${GAME.jobs.map(j=>`<option value="${j.id}" ${j.id===current.id?"selected":""}>${j.nome} — R$ ${fmt(j.salario)}/mês</option>`).join("")}
      </select>
      <button onclick="trocarJob()">Escolher emprego</button>

      <button onclick="dashboard()">Voltar</button>
    </div>
  `;
}
function trocarJob(){
  const user=getLogado(); if(!user) return;
  ensureUser(user); ensureGame(user);
  const id=document.getElementById("jobSel")?.value;
  if(!id) return;
  usuarios[user].game.job=id;
  logar(user,"GAME",`Emprego escolhido: ${getJob(user).nome}`);
  salvar();
  toast("Emprego atualizado ✅","ok","Game");
  telaJob();
}
function telaRanking(){
  const user=getLogado(); if(!user) return telaLogin();

  const arr = Object.keys(usuarios).map(u=>{
    ensureUser(u); ensureGame(u);
    return { user:u, level:usuarios[u].game.level, season:usuarios[u].game.seasonPoints, saldo:usuarios[u].saldo, score:usuarios[u].score };
  }).sort((a,b)=>b.season-a.season).slice(0,10);

  document.getElementById("app").innerHTML=`
    <div class="card">
      <h2>Ranking (Temporada)</h2>
      <div class="note">
        ${arr.map((p,i)=>`
          <div class="extrato-item">
            <b>#${i+1} ${escapeHtml(p.user)}</b>
            <span class="small"> • Lv ${p.level} • SP ${p.season} • Saldo R$ ${fmt(p.saldo)} • Score ${p.score}</span>
          </div>
        `).join("") || "<div class='small'>Sem dados.</div>"}
      </div>
      <button onclick="dashboard()">Voltar</button>
    </div>
  `;
}

/* Auto mês (3 min) */
let autoMonthTimer=null;
function startAutoMonth(){
  stopAutoMonth();
  autoMonthTimer=setInterval(()=>{
    const u=getLogado();
    if(!u || !usuarios[u]) return;

    ensureUser(u); ensureGame(u);
    const nowT=Date.now();
    if(nowT - (usuarios[u].game.lastAutoMonth||0) < (GAME.monthIntervalMs - 5000)) return;
    usuarios[u].game.lastAutoMonth=nowT;

    toast("⏳ Mês automático…","warn","Game",1800);
    virarMesGame();
  }, GAME.monthIntervalMs);

  toast("Auto mês ligado ✅ (3 min)","ok","Game",2600);
}
function stopAutoMonth(){
  if(autoMonthTimer){ clearInterval(autoMonthTimer); autoMonthTimer=null; }
}

/* =========================================================
   MISSÕES DIÁRIAS
========================================================= */
function ensureMissions(user){
  if(!usuarios[user]) return;
  const u=usuarios[user];
  if(!u.missions) u.missions={ day:null, list:[], progress:{} };
  if(u.missions.day !== dayKey()){
    u.missions.day = dayKey();
    u.missions.progress = {};
    u.missions.list = generateDailyMissions();
    logar(user,"GAME","Missões diárias geradas");
  }
}
function generateDailyMissions(){
  const pool = [
    {id:"m_dep",  nome:"Faça 1 depósito",      goal:1,  reward:30, type:"dep"},
    {id:"m_pix",  nome:"Envie 1 PIX",          goal:1,  reward:40, type:"pix"},
    {id:"m_buy",  nome:"Faça 1 compra no cartão",goal:1,reward:40, type:"buyCard"},
    {id:"m_inv",  nome:"Invista 1 vez (RF/RV)",goal:1, reward:45, type:"invest"},
    {id:"m_crp",  nome:"Faça 1 trade de cripto",goal:1,reward:35, type:"crypto"},
    {id:"m_mkt",  nome:"Faça 1 ação no market",goal:1, reward:35, type:"market"},
    {id:"m_bol",  nome:"Faça 1 trade na bolsa",goal:1, reward:35, type:"bolsa"},
    {id:"m_pay",  nome:"Pague fatura/parcelas 1 vez",goal:1,reward:50,type:"payAny"},
  ];
  // pega 3 aleatórias
  const picked=[];
  const copy=[...pool];
  while(picked.length<3 && copy.length){
    const i=Math.floor(Math.random()*copy.length);
    picked.push(copy.splice(i,1)[0]);
  }
  return picked;
}

function missionHit(user, type){
  ensureUser(user); ensureMissions(user);
  const ms=usuarios[user].missions;

  ms.list.forEach(m=>{
    if(m.type===type || (m.type==="payAny" && (type==="payFatura" || type==="loanPay"))){
      ms.progress[m.id] = (ms.progress[m.id]||0) + 1;
      if(ms.progress[m.id] === m.goal){
        usuarios[user].pycoin += m.reward;
        addXP(user, GAME.xpTable.mission);
        logar(user,"GAME",`Missão completa: ${m.nome} (+${m.reward} PyCoin, +${GAME.xpTable.mission} XP)`);
        toast(`✅ Missão: ${m.nome} (+${m.reward} PyCoin)`, "ok", "Missões", 3200);
      }
    }
  });
  salvar();
}

function telaMissions(){
  const user=getLogado(); if(!user) return telaLogin();
  ensureUser(user); ensureMissions(user);

  const ms=usuarios[user].missions;
  const html = ms.list.map(m=>{
    const p=ms.progress[m.id]||0;
    const done = p>=m.goal;
    return `
      <div class="note" style="margin:10px 0;">
        <div><b>${done?"✅":"🎯"} ${escapeHtml(m.nome)}</b></div>
        <div class="small">Progresso: ${p}/${m.goal} • Recompensa: <b>+${m.reward} PyCoin</b></div>
      </div>
    `;
  }).join("");

  document.getElementById("app").innerHTML=`
    <div class="card">
      <h2>Missões Diárias</h2>
      <div class="note">
        <div class="small">Hoje: <b>${escapeHtml(ms.day)}</b></div>
        <div class="small">Complete para ganhar PyCoin + XP.</div>
      </div>
      <hr>
      ${html}
      <button onclick="dashboard()">Voltar</button>
    </div>
  `;
}

/* =========================================================
   LOJA PyCoin (upgrades e skins do cartão)
========================================================= */
const SHOP = [
  {id:"limit50",  nome:"+R$ 50 Limite",  cost:80,  run:(u)=>{ usuarios[u].cartao.limite+=50; logar(u,"LOJA","+R$50 limite"); }},
  {id:"score20",  nome:"+20 Score",      cost:90,  run:(u)=>{ addScore(u,20,"LOJA","+20 score"); }},
  {id:"pycBoost", nome:"+0.20 PYC (grátis)", cost:70, run:(u)=>{ ensureCripto(u); usuarios[u].cripto.pyc += 0.20; logar(u,"LOJA","+0.20 PYC"); }},
  {id:"skinClassic", nome:"Skin Cartão: Classic", cost:0, run:(u)=>{ usuarios[u].cosmetics.cardSkin="classic"; logar(u,"LOJA","Skin Classic"); }},
  {id:"skinNeon",    nome:"Skin Cartão: Neon",    cost:120, run:(u)=>{ usuarios[u].cosmetics.cardSkin="neon"; logar(u,"LOJA","Skin Neon"); }},
  {id:"skinGalaxy",  nome:"Skin Cartão: Galaxy",  cost:150, run:(u)=>{ usuarios[u].cosmetics.cardSkin="galaxy"; logar(u,"LOJA","Skin Galaxy"); }},
];

function telaShop(){
  const u=getLogado(); if(!u) return telaLogin();
  ensureUser(u);

  const items = SHOP.map(it=>{
    const can = usuarios[u].pycoin >= it.cost;
    return `
      <div class="note" style="margin:10px 0;">
        <div><b>${escapeHtml(it.nome)}</b></div>
        <div class="small">Custo: <b>${it.cost} PyCoin</b></div>
        <button onclick="buyShop('${it.id}')" ${can?"":"disabled"} style="${can?"":"opacity:.5;cursor:not-allowed;"}">Comprar</button>
      </div>
    `;
  }).join("");

  document.getElementById("app").innerHTML=`
    <div class="card">
      <h2>Loja PyCoin</h2>
      <div class="note">
        <div><b>Seu PyCoin:</b> ${usuarios[u].pycoin} 🪙</div>
        <div class="small">Compre upgrades sem mudar o layout do banco.</div>
      </div>
      <hr>
      ${items}
      <button onclick="dashboard()">Voltar</button>
    </div>
  `;
}
function buyShop(id){
  const u=getLogado(); if(!u) return;
  ensureUser(u);
  const it = SHOP.find(x=>x.id===id);
  if(!it) return toast("Item não existe.","err","Loja");
  if(usuarios[u].pycoin < it.cost) return toast("PyCoin insuficiente.","err","Loja");
  usuarios[u].pycoin -= it.cost;
  it.run(u);
  salvar();
  toast("Compra feita ✅","ok","Loja");
  telaShop();
}

/* =========================================================
   LOGIN EVENTS
========================================================= */
function registrarLoginEvento(user){
  ensureUser(user);

  const u=usuarios[user];
  const dev=getDeviceId();
  const isNewDevice=!u.sec.devices.includes(dev);
  if(isNewDevice) u.sec.devices.push(dev);

  const evt={at:nowStr(), device:dev, night:isNightLogin()};
  u.sec.logins.unshift(evt);
  u.sec.lastLogin=evt.at;

  if(isNewDevice){
    u.sec.flags.unshift(`${nowStr()} • Novo dispositivo: ${dev}`);
    toast(`Novo dispositivo: ${dev}`,"warn","Segurança");
    logar(user,"SEG",`Novo dispositivo: ${dev}`);
  }
  if(evt.night){
    u.sec.flags.unshift(`${nowStr()} • Login em horário incomum`);
    toast("Login em horário incomum (madrugada).","warn","Segurança");
    logar(user,"SEG","Login em horário incomum");
  }
  salvar();
}

/* =========================================================
   SESSION
========================================================= */
function getLogado(){ return sessionStorage.getItem("logado"); }

/* =========================================================
   2FA com REENVIAR + (FIX para não resetar input)
========================================================= */
let twofaTimer=null;

function start2FA(user){
  const code = String(Math.floor(100000 + Math.random()*900000));
  const expMs = Date.now() + (2 * 60 * 1000);

  sessionStorage.setItem("2fa_user", user);
  sessionStorage.setItem("2fa_code", code);
  sessionStorage.setItem("2fa_exp", String(expMs));
  sessionStorage.setItem("2fa_tries", "0");
  sessionStorage.setItem("2fa_last_resend", "0");

  toast(`Seu código (simulado): ${code}`, "warn", "2FA", 8000);
  render2FAScreen();
}

function render2FAScreen(){
  const user = sessionStorage.getItem("2fa_user");
  if(!user) return telaLogin();

  document.getElementById("app").innerHTML = `
    <div class="card">
      <h2>Verificação 2FA</h2>
      <div class="small left">
        Digite o código (aparece no toast).<br>
        Expira em: <b id="t2fa">--</b>
      </div>

      <input id="code2fa" placeholder="Código de 6 dígitos" maxlength="6" />
      <button onclick="confirm2FA()">Confirmar</button>

      <button onclick="reenviar2FA()">Reenviar código</button>
      <p><a onclick="telaLogin()">Voltar</a></p>
    </div>
  `;

  setTimeout(()=> document.getElementById("code2fa")?.focus(), 50);

  if(twofaTimer) clearInterval(twofaTimer);
  twofaTimer = setInterval(update2FATimer, 250);
  update2FATimer();
}
function update2FATimer(){
  const el=document.getElementById("t2fa");
  if(!el) return;
  const exp=parseInt(sessionStorage.getItem("2fa_exp")||"0",10);
  const leftSec=Math.max(0, Math.floor((exp - Date.now())/1000));
  el.textContent = leftSec + "s";
  if(leftSec<=0){
    clearInterval(twofaTimer); twofaTimer=null;
  }
}

function reenviar2FA(){
  const user = sessionStorage.getItem("2fa_user");
  if(!user) return telaLogin();

  const last = parseInt(sessionStorage.getItem("2fa_last_resend") || "0", 10);
  const nowT = Date.now();
  const waitMs = 10000;

  if(nowT - last < waitMs){
    const falta = Math.ceil((waitMs - (nowT-last))/1000);
    return toast(`Espere ${falta}s para reenviar.`, "warn", "2FA", 2600);
  }

  sessionStorage.setItem("2fa_last_resend", String(nowT));

  const code = String(Math.floor(100000 + Math.random()*900000));
  const expMs = Date.now() + (2 * 60 * 1000);

  sessionStorage.setItem("2fa_code", code);
  sessionStorage.setItem("2fa_exp", String(expMs));

  toast(`Novo código (simulado): ${code}`, "warn", "2FA", 8000);
  logar(user, "SEG", "2FA reenviado (simulado)");
  salvar();

  update2FATimer();
}

function confirm2FA(){
  if(twofaTimer){ clearInterval(twofaTimer); twofaTimer=null; }

  const user = sessionStorage.getItem("2fa_user");
  const code = sessionStorage.getItem("2fa_code");
  const exp = parseInt(sessionStorage.getItem("2fa_exp") || "0", 10);
  const tries = parseInt(sessionStorage.getItem("2fa_tries") || "0", 10);

  if(!user || !code) return telaLogin();
  if(Date.now() > exp){
    toast("Código expirado. Reenvie o 2FA.", "err", "2FA", 2600);
    return;
  }

  const typed = (document.getElementById("code2fa")?.value || "").trim();

  if(typed === code){
    sessionStorage.removeItem("2fa_code");
    sessionStorage.removeItem("2fa_user");
    sessionStorage.removeItem("2fa_exp");
    sessionStorage.removeItem("2fa_tries");
    sessionStorage.removeItem("2fa_last_resend");

    sessionStorage.setItem("logado", user);
    registrarLoginEvento(user);
    ensureMissions(user);

    toast("2FA confirmado ✅", "ok", "PyBank", 2600);
    dashboard();
    return;
  }

  const newTries = tries + 1;
  sessionStorage.setItem("2fa_tries", String(newTries));

  if(newTries >= 3){
    toast("Muitas tentativas. Faça login de novo.", "err", "2FA", 2600);
    sessionStorage.clear();
    telaLogin();
    return;
  }

  toast("Código inválido.", "err", "2FA", 2600);
}

/* =========================================================
   TELAS LOGIN/REGISTRO
========================================================= */
function telaLogin(){
  if(twofaTimer){ clearInterval(twofaTimer); twofaTimer=null; }
  stopAutoMonth();

  document.getElementById("app").innerHTML=`
  <div class="card">
    <h2>Login</h2>
    <input id="user" placeholder="Usuário"><br>
    <input id="pass" type="password" placeholder="Senha"><br>
    <button onclick="login()">Entrar</button>
    <p><a onclick="telaRegistro()">Criar Conta</a></p>
    <div class="small">Admin secreto: clique 7x na logo.</div>
  </div>`;
}
function telaRegistro(){
  document.getElementById("app").innerHTML=`
  <div class="card">
    <h2>Registrar</h2>
    <input id="user" placeholder="Usuário"><br>
    <input id="pass" type="password" placeholder="Senha"><br>
    <button onclick="registrar()">Criar Conta</button>
    <p><a onclick="telaLogin()">Voltar</a></p>
    <div class="small">Ao criar, você já ganha R$ 20,00.</div>
  </div>`;
}

async function registrar(){
  let u=(document.getElementById("user")?.value||"").trim();
  let p=(document.getElementById("pass")?.value||"").trim();
  if(!u||!p){ toast("Preencha usuário e senha.","err"); return; }
  if(usuarios[u]){ toast("Esse usuário já existe.","err"); return; }

  usuarios[u]={ senha_hash: await sha256(p), saldo:20, historico:[`${nowStr()} • [SISTEMA] Conta criada com R$20,00`] };
  ensureUser(u);
  salvar();
  toast("Conta criada! Faça login.","ok");
  telaLogin();
}

async function login(){
  let u=(document.getElementById("user")?.value||"").trim();
  let p=(document.getElementById("pass")?.value||"").trim();
  if(!usuarios[u]){ toast("Usuário não encontrado.","err"); return; }

  const ok=await checarSenha(u,p);
  if(!ok){ toast("Senha incorreta.","err"); return; }

  ensureUser(u);
  toast("Senha OK. Fazendo 2FA…","ok");
  start2FA(u);
}

/* =========================================================
   DASHBOARD
========================================================= */
function dashboard(){
  let u=getLogado();
  if(!u || !usuarios[u]) return telaLogin();

  ensureUser(u); ensureMissions(u);
  const dados=usuarios[u];
  const g=loadGlobal();
  const tier=vipTier(u);
  const cb=cashbackRate(u);
  const jurosE=jurosEmprestimo(u);

  const creditoDisponivel=Math.max(0, dados.cartao.limite - dados.cartao.usado);
  const lastLogin=dados.sec?.lastLogin || "—";

  const lvl=dados.game.level;
  const xp=dados.game.xp;
  const xpNext=xpNeed(lvl);

  document.getElementById("app").innerHTML=`
  <div class="card">
    <h2>Bem-vindo, ${u}</h2>

    <div class="left">
      <span class="pill">Mês ${dados.mesSim}</span>
      <span class="pill pill-green">Nível ${dados.nivel}</span>
      <span class="pill">Score ${dados.score}</span>
      <span class="pill">PyCoin ${dados.pycoin}</span>
    </div>

    <div class="left">
      <span class="badge">${tier}</span>
      <span class="badge badge2">Cashback ${(cb*100).toFixed(0)}%</span>
      <span class="badge badge3">Emprést. ${(jurosE*100).toFixed(0)}%</span>
    </div>

    <div class="note" style="margin-top:10px;">
      <div><b>Game</b></div>
      <div class="small">Level: <b>${lvl}</b> • XP: <b>${xp}/${xpNext}</b> • Emprego: <b>${escapeHtml(getJob(u).nome)}</b></div>
      <div class="small">Auto mês: <b>${autoMonthTimer ? "Ligado (3 min)" : "Desligado"}</b></div>
    </div>

    <h3>Saldo: R$ ${fmt(dados.saldo)}</h3>

    <div class="note">
      <div><b>Economia</b></div>
      <div class="small">Evento: <b>${escapeHtml(g.eventoAtual)}</b></div>
      <div class="small">Taxa base: <b>${(g.taxaBase*100).toFixed(1)}%</b> • Inflação: <b>${(g.inflacao*100).toFixed(1)}%</b></div>
      <div class="small">PYC: <b>R$ ${fmt(g.pycPrice)}</b></div>
    </div>

    <div class="note" style="margin-top:10px;">
      <div><b>Segurança</b></div>
      <div class="small">Último login: <b>${escapeHtml(lastLogin)}</b> • Dispositivo: <b>${escapeHtml(getDeviceId())}</b></div>
    </div>

    <div class="note" style="margin-top:10px;">
      <div><b>Cartão</b> ${dados.cartao.bloqueado ? "<span class='pill pill-red'>BLOQUEADO</span>" : "<span class='pill pill-green'>ATIVO</span>"}</div>
      <div class="small">Limite: R$ ${fmt(dados.cartao.limite)} • Usado: R$ ${fmt(dados.cartao.usado)} • Disponível: R$ ${fmt(creditoDisponivel)}</div>
      <div class="small">Fatura: <b>R$ ${fmt(dados.cartao.fatura)}</b> • Vence dia <b>${dados.cartao.vencimentoDia}</b></div>
      <div class="small">Cofrinho: <b>R$ ${fmt(dados.cofrinho)}</b> • RF: <b>R$ ${fmt(dados.invest.rf)}</b> • RV: <b>R$ ${fmt(dados.invest.rv)}</b></div>
      <div class="small">Empréstimo: ${dados.emprestimo.ativo ? `<b>Restante R$ ${fmt(dados.emprestimo.restante)}</b> • Parcelas ${dados.emprestimo.parcelasRestantes}` : "<b>nenhum</b>"}</div>
      <div class="small">PJ: ${dados.isPJ ? `<b>Ativo</b> • Saldo PJ R$ ${fmt(dados.pj.saldo)} • Funcionários ${dados.pj.funcionarios}` : "<b>Não</b>"}</div>
    </div>

    <hr>

   

    <input id="destinoPix" placeholder="Destino PIX (usuário)">
    <input id="valorPix" placeholder="Valor PIX">
    <button onclick="pix()">Enviar PIX</button>

    <div class="grid2" style="margin-top:10px;">
      <button onclick="extrato()">Extrato</button>
      <button onclick="telaCartao()">Cartão</button>
      <button onclick="telaCofrinho()">Cofrinho</button>
      <button onclick="telaInvestimentos()">Invest</button>
      <button onclick="telaEmprestimo()">Emprést.</button>
      <button onclick="telaPJ()">Conta PJ</button>
      <button onclick="telaBolsa()">Bolsa</button>
      <button onclick="telaCripto()">Cripto</button>
      <button onclick="telaMarket()">Market</button>
      <button onclick="telaIA()">PyAssist</button>
      <button onclick="telaConquistas()">Conquistas</button>
      <button onclick="telaMissions()">Missões</button>
      <button onclick="telaShop()">Loja</button>
      <button onclick="telaJob()">Emprego</button>
      <button onclick="telaRanking()">Ranking</button>
      <button onclick="virarMesGame()">Virar mês</button>
      <button onclick="startAutoMonth()">Auto mês</button>
      <button onclick="stopAutoMonth()">Parar auto</button>
    </div>

    <p style="margin-top:12px;"><a onclick="logout()">Sair</a></p>
  </div>`;

  if(dados.saldo>=1000) unlockConquista(u,"saldo_1000");
}

/* =========================================================
   DEPÓSITO / PIX
========================================================= */
function depositar(){
  let u=getLogado(); if(!u) return telaLogin();
  ensureUser(u);

  let valor=parseFloat((document.getElementById("valorDep")?.value||"").replace(",","."));
  if(!(valor>0)) return toast("Valor inválido!","err");

  usuarios[u].saldo += valor;
  usuarios[u].score=clamp((usuarios[u].score||500)+2,300,999);
  usuarios[u].nivel=calcNivel(usuarios[u].score);

  logar(u,"DEP",`Depósito +R$ ${fmt(valor)}`);
  salvar();
  toast("Depósito feito ✅","ok");
  unlockConquista(u,"first_deposit");

  addXP(u, GAME.xpTable.dep);
  missionHit(u, "dep");

  dashboard();
}

function pix(){
  let u=getLogado(); if(!u) return telaLogin();
  ensureUser(u);

  const destino=(document.getElementById("destinoPix")?.value||"").trim();
  const valor=parseFloat((document.getElementById("valorPix")?.value||"").replace(",","."));

  if(!destino) return toast("Digite o destino.","err");
  if(!usuarios[destino]) return toast("Destino não existe.","err");
  ensureUser(destino);

  if(!(valor>0)) return toast("Valor inválido.","err");
  if(valor>usuarios[u].saldo) return toast("Saldo insuficiente.","err");

  usuarios[u].saldo -= valor;
  usuarios[destino].saldo += valor;

  usuarios[u].score=clamp((usuarios[u].score||500)+1,300,999);
  usuarios[u].nivel=calcNivel(usuarios[u].score);

  logar(u,"PIX",`PIX -R$ ${fmt(valor)} para ${destino}`);
  logar(destino,"PIX",`PIX +R$ ${fmt(valor)} de ${u}`);

  if(valor>=SUSPICIOUS_PIX){
    usuarios[u].sec.flags.unshift(`${nowStr()} • PIX alto: R$ ${fmt(valor)} para ${destino}`);
    toast("PIX alto detectado.","warn","Segurança");
    logar(u,"SEG",`PIX alto detectado: R$ ${fmt(valor)}`);
  }

  salvar();
  toast("PIX enviado ✅","ok");
  unlockConquista(u,"first_pix");

  addXP(u, GAME.xpTable.pix);
  missionHit(u, "pix");

  dashboard();
}

/* =========================================================
   EXTRATO + EXPORT
========================================================= */
function extrato(){
  const u=getLogado(); if(!u) return telaLogin();
  ensureUser(u);

  document.getElementById("app").innerHTML=`
  <div class="card">
    <h2>Extrato</h2>
    <div id="extratoBox" style="margin-top:10px;"></div>

    <div class="grid2" style="margin-top:10px;">
      <button onclick="exportarExtrato()">Exportar (.txt)</button>
      <button onclick="dashboard()">Voltar</button>
    </div>
  </div>`;
  renderExtrato();
}
function renderExtrato(){
  const u=getLogado(); if(!u) return;
  const box=document.getElementById("extratoBox");
  const hist=(usuarios[u].historico||[]).slice(0,120);

  let html=`<div class="small left">Mostrando ${hist.length} itens.</div><hr>`;
  hist.forEach(item=> html+=`<div class="extrato-item">${escapeHtml(item)}</div>`);
  box.innerHTML=html;
}
function exportarExtrato(){
  const u=getLogado(); if(!u) return;
  const linhas=[];
  linhas.push("PyBank - Extrato");
  linhas.push(`Usuário: ${u}`);
  linhas.push(`Gerado em: ${new Date().toLocaleString()}`);
  linhas.push("===================================");
  (usuarios[u].historico||[]).slice().reverse().forEach(x=>linhas.push(x));

  const blob=new Blob([linhas.join("\n")],{type:"text/plain;charset=utf-8"});
  const url=URL.createObjectURL(blob);
  const a=document.createElement("a");
  a.href=url;
  a.download=`extrato_${u}.txt`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
  toast("Extrato exportado ✅","ok");
}

/* =========================================================
   CARTÃO (com skins)
========================================================= */
function cardBackgroundBySkin(skin){
  if(skin==="neon") return "linear-gradient(135deg,#0ea5e9,#22c55e,#a855f7)";
  if(skin==="galaxy") return "radial-gradient(circle at 20% 20%,#7c3aed,transparent 40%), radial-gradient(circle at 80% 30%,#0ea5e9,transparent 45%), linear-gradient(135deg,#111827,#1f2937)";
  return "linear-gradient(135deg,#1e3a8a,#2563eb,#10b981)";
}

function telaCartao(){
  const u=getLogado(); if(!u) return telaLogin();
  ensureUser(u);

  const c=usuarios[u].cartao;
  const disp=Math.max(0,c.limite-c.usado);
  const cb=cashbackRate(u);
  const skin = usuarios[u].cosmetics?.cardSkin || "classic";
  const bg = cardBackgroundBySkin(skin);

  document.getElementById("app").innerHTML=`
  <div class="card">
    <h2>Cartão</h2>

    <div class="cartao" style="background:${bg}">
      <h3>PyBank</h3>
      <div class="numero">${c.numero}</div>
      <p>${c.nome}</p>
      <p>Validade: ${c.validade} &nbsp;&nbsp; CVV: <b id="cvvText">***</b></p>
      <div class="small">Skin: <b>${escapeHtml(skin)}</b></div>
      <div class="small">${c.bloqueado ? "Status: BLOQUEADO" : "Status: ATIVO"}</div>
    </div>

    <div class="left">
      <span class="pill">Limite R$ ${fmt(c.limite)}</span>
      <span class="pill">Usado R$ ${fmt(c.usado)}</span>
      <span class="pill pill-green">Disponível R$ ${fmt(disp)}</span>
      <span class="pill">Fatura R$ ${fmt(c.fatura)}</span>
      <span class="pill">Vence dia ${c.vencimentoDia}</span>
    </div>

    <div class="note" style="margin-top:10px;">
      <div class="small">Cashback atual: <b>${(cb*100).toFixed(0)}%</b></div>
      <div class="small">Pagamento parcial ✅ • Temporário ✅ • Skins na loja ✅</div>
    </div>

    <hr>

    <div class="grid2">
      <button onclick="toggleCVV()">Mostrar/ocultar CVV</button>
      <button onclick="bloquearCartao()">${c.bloqueado ? "Desbloquear" : "Bloquear"} cartão</button>
      <button onclick="telaCompraCartao()">Fazer compra</button>
      <button onclick="pagarFaturaTotal()">Pagar fatura (total)</button>
      <button onclick="telaPagarFaturaParcial()">Pagar parcial</button>
      <button onclick="gerarCartaoTemp()">Cartão temporário</button>
      <button onclick="verCartaoTemp()">Ver temporário</button>
    </div>

    <button onclick="dashboard()">Voltar</button>
  </div>`;
}

function toggleCVV(){
  const u=getLogado(); if(!u) return;
  const c=usuarios[u].cartao;
  cvvVisivel=!cvvVisivel;
  const el=document.getElementById("cvvText");
  if(el) el.textContent=cvvVisivel ? c.cvv : "***";
}
function bloquearCartao(){
  const u=getLogado(); if(!u) return telaLogin();
  ensureUser(u);
  usuarios[u].cartao.bloqueado=!usuarios[u].cartao.bloqueado;
  logar(u,"CARTAO",usuarios[u].cartao.bloqueado?"Cartão BLOQUEADO":"Cartão DESBLOQUEADO");
  salvar();
  toast(usuarios[u].cartao.bloqueado?"Cartão bloqueado.":"Cartão desbloqueado.","ok");
  telaCartao();
}

function telaCompraCartao(){
  const u=getLogado(); if(!u) return telaLogin();
  ensureUser(u);
  document.getElementById("app").innerHTML=`
  <div class="card">
    <h2>Compra no Cartão</h2>
    <input id="compraDesc" placeholder="Descrição (ex: Mercado)">
    <input id="compraValor" placeholder="Valor da compra">
    <button onclick="comprarCartao()">Aprovar compra</button>
    <div class="small left">Compra entra na fatura e usa limite.</div>
    <button onclick="telaCartao()">Voltar</button>
  </div>`;
}

function comprarCartao(){
  const u=getLogado(); if(!u) return telaLogin();
  ensureUser(u);

  const c=usuarios[u].cartao;
  if(c.bloqueado) return toast("Cartão bloqueado!","err");

  const desc=(document.getElementById("compraDesc")?.value||"Compra").trim() || "Compra";
  let valor=parseFloat((document.getElementById("compraValor")?.value||"").replace(",","."));
  if(!(valor>0)) return toast("Valor inválido!","err");

  const disp=c.limite-c.usado;
  if(valor>disp) return toast("Limite insuficiente!","err");

  c.usado += valor;
  c.fatura += valor;

  const cbRate=cashbackRate(u);
  const cashback=valor*cbRate;
  usuarios[u].saldo += cashback;

  usuarios[u].score=clamp((usuarios[u].score||500)+3,300,999);
  usuarios[u].nivel=calcNivel(usuarios[u].score);

  logar(u,"CARTAO",`Compra (${desc}) R$ ${fmt(valor)} • Cashback +R$ ${fmt(cashback)}`);

  if(valor>=SUSPICIOUS_COMPRA){
    usuarios[u].sec.flags.unshift(`${nowStr()} • Compra alta: R$ ${fmt(valor)} (${desc})`);
    toast("Compra alta detectada.","warn","Segurança");
    logar(u,"SEG",`Compra alta detectada: R$ ${fmt(valor)}`);
  }

  salvar();
  toast("Compra aprovada ✅","ok");

  addXP(u, GAME.xpTable.buyCard);
  missionHit(u, "buyCard");

  telaCartao();
}

function pagarFaturaTotal(){
  const u=getLogado(); if(!u) return telaLogin();
  ensureUser(u);

  const c=usuarios[u].cartao;
  const f=c.fatura;

  if(f<=0) return toast("Fatura zerada ✅","ok");
  if(usuarios[u].saldo < f) return toast("Saldo insuficiente.","err");

  usuarios[u].saldo -= f;
  c.fatura = 0;
  c.usado = 0;

  const day = now().getDate();
  if(day <= c.vencimentoDia){ c.bomPagadorStreak=(c.bomPagadorStreak||0)+1; c.atrasoMeses=0; }
  else { c.bomPagadorStreak=0; c.atrasoMeses=(c.atrasoMeses||0)+1; }

  if(c.bomPagadorStreak>=3){
    c.limite += 150;
    c.bomPagadorStreak = 0;
    logar(u,"CARTAO","Aumento automático de limite +R$ 150 (bom pagador)");
    toast("Limite aumentou +R$150 ✅","ok","Cartão");
  }

  usuarios[u].score=clamp((usuarios[u].score||500)+18,300,999);
  usuarios[u].nivel=calcNivel(usuarios[u].score);

  logar(u,"FATURA",`Fatura paga (total) -R$ ${fmt(f)}`);
  salvar();
  toast("Fatura paga ✅","ok");
  unlockConquista(u,"pay_fatura");

  addXP(u, GAME.xpTable.payFatura);
  missionHit(u, "payFatura");

  telaCartao();
}

function telaPagarFaturaParcial(){
  const u=getLogado(); if(!u) return telaLogin();
  ensureUser(u);
  const f=usuarios[u].cartao.fatura;

  document.getElementById("app").innerHTML=`
  <div class="card">
    <h2>Pagar Fatura Parcial</h2>
    <div class="note">
      <div><b>Fatura atual:</b> R$ ${fmt(f)}</div>
      <div class="small">Você pode pagar uma parte.</div>
    </div>
    <input id="valorParcial" placeholder="Valor para pagar">
    <button onclick="pagarFaturaParcial()">Pagar parcial</button>
    <button onclick="telaCartao()">Voltar</button>
  </div>`;
}

function pagarFaturaParcial(){
  const u=getLogado(); if(!u) return telaLogin();
  ensureUser(u);

  const c=usuarios[u].cartao;
  const f=c.fatura;
  if(f<=0) return toast("Fatura zerada ✅","ok");

  const v=parseFloat((document.getElementById("valorParcial")?.value||"").replace(",","."));
  if(!(v>0)) return toast("Valor inválido.","err");
  if(v>f) return toast("Não pode pagar mais que a fatura.","err");
  if(usuarios[u].saldo<v) return toast("Saldo insuficiente.","err");

  usuarios[u].saldo -= v;
  c.fatura = clamp(f - v, 0, 1e12);

  const ratio = (f>0) ? (c.fatura / f) : 0;
  c.usado = c.usado * ratio;

  usuarios[u].score=clamp((usuarios[u].score||500)+5,300,999);
  usuarios[u].nivel=calcNivel(usuarios[u].score);

  logar(u,"FATURA",`Pagamento parcial -R$ ${fmt(v)} • Restante R$ ${fmt(c.fatura)}`);
  salvar();
  toast("Pagamento parcial feito ✅","ok");

  addXP(u, 8);
  missionHit(u, "payFatura");

  telaCartao();
}

function gerarCartaoTemp(){ const u=getLogado(); if(!u) return; cartaoTempAtual = gerarCartaoTemporario(u); toast("Cartão temporário gerado ✅","ok","Cartão temporário"); }
function verCartaoTemp(){
  const u=getLogado(); if(!u) return;
  ensureUser(u);
  if(!cartaoTempAtual) return toast("Gere primeiro o temporário.","err","Cartão temporário");

  const c=cartaoTempAtual;
  const skin = usuarios[u].cosmetics?.cardSkin || "classic";
  const bg = cardBackgroundBySkin(skin);

  document.getElementById("app").innerHTML=`
  <div class="card">
    <h2>Cartão Temporário</h2>
    <div class="cartao" style="background:${bg}">
      <h3>PyBank</h3>
      <div class="numero">${c.numero}</div>
      <p>${c.nome}</p>
      <p>Validade: ${c.validade} &nbsp;&nbsp; CVV: <b>${c.cvv}</b></p>
      <div class="small">Gere outro quando quiser.</div>
    </div>
    <div class="grid2">
      <button onclick="gerarCartaoTemp()">Gerar outro</button>
      <button onclick="telaCartao()">Voltar</button>
    </div>
  </div>`;
}

/* =========================================================
   COFRINHO
========================================================= */
function telaCofrinho(){
  const u=getLogado(); if(!u) return telaLogin();
  ensureUser(u);

  document.getElementById("app").innerHTML=`
  <div class="card">
    <h2>Cofrinho</h2>
    <h3>Guardado: R$ ${fmt(usuarios[u].cofrinho)}</h3>

    <input id="valorCofAdd" placeholder="Valor para guardar">
    <button onclick="cofrinhoGuardar()">Guardar</button>

    <input id="valorCofRet" placeholder="Valor para retirar">
    <button onclick="cofrinhoRetirar()">Retirar</button>

    <button onclick="dashboard()">Voltar</button>
  </div>`;
}
function cofrinhoGuardar(){
  const u=getLogado(); if(!u) return;
  ensureUser(u);

  const v=parseFloat((document.getElementById("valorCofAdd")?.value||"").replace(",","."));
  if(!(v>0)) return toast("Valor inválido!","err");
  if(v>usuarios[u].saldo) return toast("Saldo insuficiente!","err");

  usuarios[u].saldo -= v;
  usuarios[u].cofrinho += v;

  logar(u,"COF",`Cofrinho +R$ ${fmt(v)}`);
  salvar();
  toast("Guardado no cofrinho ✅","ok");
  telaCofrinho();
}
function cofrinhoRetirar(){
  const u=getLogado(); if(!u) return;
  ensureUser(u);

  const v=parseFloat((document.getElementById("valorCofRet")?.value||"").replace(",","."));
  if(!(v>0)) return toast("Valor inválido!","err");
  if(v>usuarios[u].cofrinho) return toast("Você não tem isso no cofrinho.","err");

  usuarios[u].cofrinho -= v;
  usuarios[u].saldo += v;

  logar(u,"COF",`Cofrinho -R$ ${fmt(v)}`);
  salvar();
  toast("Retirado do cofrinho ✅","ok");
  telaCofrinho();
}

/* =========================================================
   INVESTIMENTOS
========================================================= */
function telaInvestimentos(){
  const u=getLogado(); if(!u) return telaLogin();
  ensureUser(u);

  const inv=usuarios[u].invest;
  document.getElementById("app").innerHTML=`
  <div class="card">
    <h2>Investimentos</h2>

    <div class="note">
      <div><b>Renda Fixa (RF)</b> • +${(RF_RENDIMENTO_MES*100).toFixed(0)}%/mês (simulado)</div>
      <div class="small">Aplicado: R$ ${fmt(inv.rf)}</div>
      <input id="invRFValor" placeholder="Valor (R$)">
      <div class="grid2">
        <button onclick="aplicarRF()">Aplicar</button>
        <button onclick="resgatarRF()">Resgatar</button>
      </div>
    </div>

    <div class="note" style="margin-top:10px;">
      <div><b>Renda Variável (RV)</b> • pode subir ou cair no mês</div>
      <div class="small">Aplicado: R$ ${fmt(inv.rv)}</div>
      <input id="invRVValor" placeholder="Valor (R$)">
      <div class="grid2">
        <button onclick="aplicarRV()">Aplicar</button>
        <button onclick="resgatarRV()">Resgatar</button>
      </div>
    </div>

    <div class="small left" style="margin-top:10px;">Rendimento acontece em <b>Virar mês</b>.</div>
    <button onclick="dashboard()">Voltar</button>
  </div>`;
}
function aplicarRF(){
  const u=getLogado(); if(!u) return;
  ensureUser(u);

  const v=parseFloat((document.getElementById("invRFValor")?.value||"").replace(",","."));
  if(!(v>0)) return toast("Valor inválido!","err");
  if(v>usuarios[u].saldo) return toast("Saldo insuficiente!","err");

  usuarios[u].saldo -= v;
  usuarios[u].invest.rf += v;

  logar(u,"INV",`Aplicação RF +R$ ${fmt(v)}`);
  salvar();
  toast("Aplicado em RF ✅","ok");
  unlockConquista(u,"invest_rf");

  addXP(u, GAME.xpTable.invest);
  missionHit(u, "invest");

  telaInvestimentos();
}
function resgatarRF(){
  const u=getLogado(); if(!u) return;
  ensureUser(u);

  const v=parseFloat((document.getElementById("invRFValor")?.value||"").replace(",","."));
  if(!(v>0)) return toast("Valor inválido!","err");
  if(v>usuarios[u].invest.rf) return toast("Você não tem isso em RF.","err");

  usuarios[u].invest.rf -= v;
  usuarios[u].saldo += v;

  logar(u,"INV",`Resgate RF -R$ ${fmt(v)}`);
  salvar();
  toast("Resgatado de RF ✅","ok");
  telaInvestimentos();
}
function aplicarRV(){
  const u=getLogado(); if(!u) return;
  ensureUser(u);

  const v=parseFloat((document.getElementById("invRVValor")?.value||"").replace(",","."));
  if(!(v>0)) return toast("Valor inválido!","err");
  if(v>usuarios[u].saldo) return toast("Saldo insuficiente!","err");

  usuarios[u].saldo -= v;
  usuarios[u].invest.rv += v;

  logar(u,"INV",`Aplicação RV +R$ ${fmt(v)}`);
  salvar();
  toast("Aplicado em RV ✅","ok");
  unlockConquista(u,"invest_rv");

  addXP(u, GAME.xpTable.invest);
  missionHit(u, "invest");

  telaInvestimentos();
}
function resgatarRV(){
  const u=getLogado(); if(!u) return;
  ensureUser(u);

  const v=parseFloat((document.getElementById("invRVValor")?.value||"").replace(",","."));
  if(!(v>0)) return toast("Valor inválido!","err");
  if(v>usuarios[u].invest.rv) return toast("Você não tem isso em RV.","err");

  usuarios[u].invest.rv -= v;
  usuarios[u].saldo += v;

  logar(u,"INV",`Resgate RV -R$ ${fmt(v)}`);
  salvar();
  toast("Resgatado de RV ✅","ok");
  telaInvestimentos();
}

/* =========================================================
   EMPRÉSTIMO
========================================================= */
function telaEmprestimo(){
  const u=getLogado(); if(!u) return telaLogin();
  ensureUser(u);

  const e=usuarios[u].emprestimo;
  const juros=jurosEmprestimo(u);

  document.getElementById("app").innerHTML=`
  <div class="card">
    <h2>Empréstimo</h2>

    ${e.ativo ? `
      <div class="note">
        <div><b>Empréstimo ativo</b></div>
        <div class="small">Restante: R$ ${fmt(e.restante)} • Parcela: R$ ${fmt(e.parcela)} • Parcelas: ${e.parcelasRestantes}</div>
        <button onclick="pagarParcela()">Pagar parcela</button>
      </div>
    ` : `
      <div class="note">
        <div><b>Solicitar</b></div>
        <div class="small">Juros VIP: <b>${(juros*100).toFixed(0)}%</b> no total</div>
        <input id="empValor" placeholder="Valor (R$)">
        <input id="empParcelas" placeholder="Parcelas (1 a 24)">
        <button onclick="solicitarEmprestimo()">Solicitar</button>
      </div>
    `}

    <button onclick="dashboard()">Voltar</button>
  </div>`;
}
function solicitarEmprestimo(){
  const u=getLogado(); if(!u) return;
  ensureUser(u);

  const e=usuarios[u].emprestimo;
  if(e.ativo) return toast("Já existe empréstimo ativo.","err");

  const valor=parseFloat((document.getElementById("empValor")?.value||"").replace(",","."));
  const parcelas=parseInt(document.getElementById("empParcelas")?.value||"0",10);
  const juros=jurosEmprestimo(u);

  if(!(valor>0)) return toast("Valor inválido.","err");
  if(!(parcelas>0 && parcelas<=24)) return toast("Parcelas inválidas.","err");

  const total = valor * (1+juros);
  const parcela = total / parcelas;

  usuarios[u].saldo += valor;
  usuarios[u].emprestimo = { ativo:true, total, restante:total, parcela, parcelasRestantes:parcelas, juros };

  usuarios[u].score=clamp((usuarios[u].score||500)-10,300,999);
  usuarios[u].nivel=calcNivel(usuarios[u].score);

  logar(u,"EMP",`Empréstimo +R$ ${fmt(valor)} • Total R$ ${fmt(total)} em ${parcelas}x`);
  salvar();
  toast("Empréstimo aprovado ✅","ok");
  telaEmprestimo();
}
function pagarParcela(){
  const u=getLogado(); if(!u) return;
  ensureUser(u);

  const e=usuarios[u].emprestimo;
  if(!e.ativo) return toast("Sem empréstimo ativo.","err");

  const parcela=e.parcela;
  if(usuarios[u].saldo < parcela) return toast("Saldo insuficiente.","err");

  usuarios[u].saldo -= parcela;
  e.restante = Math.max(0, e.restante - parcela);
  e.parcelasRestantes = Math.max(0, e.parcelasRestantes - 1);

  usuarios[u].score=clamp((usuarios[u].score||500)+20,300,999);
  usuarios[u].nivel=calcNivel(usuarios[u].score);

  logar(u,"EMP",`Parcela paga -R$ ${fmt(parcela)} • Restante R$ ${fmt(e.restante)}`);

  addXP(u, GAME.xpTable.loanPay);
  missionHit(u, "loanPay");

  if(e.parcelasRestantes===0 || e.restante<=0.009){
    usuarios[u].emprestimo = { ativo:false, total:0, restante:0, parcela:0, parcelasRestantes:0, juros:JUROS_EMPRESTIMO_BASE };
    usuarios[u].cartao.limite += 100;
    logar(u,"EMP","Empréstimo FINALIZADO ✅ (limite +R$ 100)");
    toast("Empréstimo finalizado ✅","ok");
    unlockConquista(u,"finish_loan");
  }else{
    toast("Parcela paga ✅","ok");
  }

  salvar();
  telaEmprestimo();
}

/* =========================================================
   PJ
========================================================= */
function genCNPJ(){
  function n(q){ let s=""; for(let i=0;i<q;i++) s+=Math.floor(Math.random()*10); return s; }
  return `${n(2)}.${n(3)}.${n(3)}/${n(4)}-${n(2)}`;
}
function telaPJ(){
  const u=getLogado(); if(!u) return telaLogin();
  ensureUser(u);

  const user=usuarios[u];
  document.getElementById("app").innerHTML=`
  <div class="card">
    <h2>Conta PJ</h2>

    ${user.isPJ ? `
      <div class="note">
        <div><b>PJ Ativo</b></div>
        <div class="small">CNPJ: <b>${escapeHtml(user.pj.cnpj||"—")}</b></div>
        <div class="small">Saldo PJ: <b>R$ ${fmt(user.pj.saldo)}</b></div>
        <div class="small">Receita/mês: <b>R$ ${fmt(user.pj.receitaMes)}</b> • Custos/mês: <b>R$ ${fmt(user.pj.custosMes)}</b></div>
        <div class="small">Funcionários: <b>${user.pj.funcionarios}</b> (cada +R$20 nos custos)</div>
        <div class="small">Taxa PJ mensal: <b>R$ ${fmt(TAXA_MANUTENCAO_PJ)}</b></div>
      </div>

      <hr>

      <input id="pjValorIn" placeholder="Valor PF → PJ">
      <button onclick="pfParaPj()">Transferir PF → PJ</button>

      <input id="pjValorOut" placeholder="Valor PJ → PF">
      <button onclick="pjParaPf()">Transferir PJ → PF</button>

      <div class="grid2" style="margin-top:10px;">
        <button onclick="addFunc()">+ Funcionário</button>
        <button onclick="remFunc()">- Funcionário</button>
      </div>

      <button onclick="desativarPJ()">Desativar PJ</button>
    ` : `
      <div class="note">
        <div><b>Criar Conta PJ</b></div>
        <div class="small">Saldo PJ separado + empresa com receita/custos mensais.</div>
      </div>
      <button onclick="ativarPJ()">Ativar PJ</button>
    `}

    <button onclick="dashboard()">Voltar</button>
  </div>`;
}
function ativarPJ(){
  const u=getLogado(); if(!u) return;
  ensureUser(u);
  const user=usuarios[u];
  if(user.isPJ) return toast("PJ já está ativo.","err");

  user.isPJ=true;
  user.pj.cnpj=genCNPJ();
  user.pj.saldo=0;
  user.pj.receitaMes=120;
  user.pj.custosMes=80;
  user.pj.funcionarios=1;

  logar(u,"PJ",`Conta PJ ativada • CNPJ ${user.pj.cnpj}`);
  salvar();
  toast("Conta PJ criada ✅","ok");
  unlockConquista(u,"pj_create");
  telaPJ();
}
function desativarPJ(){
  const u=getLogado(); if(!u) return;
  ensureUser(u);
  const user=usuarios[u];
  if(!user.isPJ) return;

  if(user.pj.saldo>0){
    user.saldo += user.pj.saldo;
    logar(u,"PJ",`Saldo PJ para PF: R$ ${fmt(user.pj.saldo)}`);
    user.pj.saldo=0;
  }
  user.isPJ=false;
  logar(u,"PJ","Conta PJ desativada");
  salvar();
  toast("PJ desativado ✅","ok");
  telaPJ();
}
function pfParaPj(){
  const u=getLogado(); if(!u) return;
  ensureUser(u);
  const user=usuarios[u];
  if(!user.isPJ) return toast("Ative o PJ primeiro.","err");

  const v=parseFloat((document.getElementById("pjValorIn")?.value||"").replace(",","."));
  if(!(v>0)) return toast("Valor inválido.","err");
  if(v>user.saldo) return toast("Saldo PF insuficiente.","err");

  user.saldo -= v; user.pj.saldo += v;
  logar(u,"PJ",`PF → PJ R$ ${fmt(v)}`);
  salvar(); toast("Transferência PF→PJ ✅","ok");
  telaPJ();
}
function pjParaPf(){
  const u=getLogado(); if(!u) return;
  ensureUser(u);
  const user=usuarios[u];
  if(!user.isPJ) return toast("Ative o PJ primeiro.","err");

  const v=parseFloat((document.getElementById("pjValorOut")?.value||"").replace(",","."));
  if(!(v>0)) return toast("Valor inválido.","err");
  if(v>user.pj.saldo) return toast("Saldo PJ insuficiente.","err");

  user.pj.saldo -= v; user.saldo += v;
  logar(u,"PJ",`PJ → PF R$ ${fmt(v)}`);
  salvar(); toast("Transferência PJ→PF ✅","ok");
  telaPJ();
}
function addFunc(){
  const u=getLogado(); if(!u) return;
  ensureUser(u);
  if(!usuarios[u].isPJ) return toast("Ative o PJ primeiro.","err");
  usuarios[u].pj.funcionarios += 1;
  usuarios[u].pj.custosMes += 20;
  logar(u,"PJ","Contratou +1 funcionário (custos +R$20/mês)");
  salvar(); toast("Funcionário adicionado ✅","ok");
  telaPJ();
}
function remFunc(){
  const u=getLogado(); if(!u) return;
  ensureUser(u);
  if(!usuarios[u].isPJ) return toast("Ative o PJ primeiro.","err");
  if(usuarios[u].pj.funcionarios<=0) return;
  usuarios[u].pj.funcionarios -= 1;
  usuarios[u].pj.custosMes = Math.max(0, usuarios[u].pj.custosMes - 20);
  logar(u,"PJ","Removeu 1 funcionário (custos -R$20/mês)");
  salvar(); toast("Funcionário removido ✅","ok");
  telaPJ();
}

/* =========================================================
   BOLSA
========================================================= */
function telaBolsa(){
  const u=getLogado(); if(!u) return telaLogin();
  ensureUser(u);

  const st=getBolsaState();
  let lista="";
  bolsa.forEach(a=>{
    const p=st.preco[a.ticker];
    const qtd=usuarios[u].carteira.pos[a.ticker]||0;
    lista += `
      <div class="note" style="margin:10px 0;">
        <div><b>${a.ticker}</b> — ${escapeHtml(a.nome)}</div>
        <div class="small">Preço: <b>R$ ${fmt(p)}</b> • Você tem: <b>${qtd}</b></div>
      </div>`;
  });

  document.getElementById("app").innerHTML=`
  <div class="card">
    <h2>Bolsa (Fake)</h2>
    <div class="note">
      <div class="small">Imposto em lucro na venda: ${(IMPOSTO_LUCRO_ACOES*100).toFixed(0)}%</div>
      <div class="small">Preços mudam em <b>Virar mês</b>.</div>
    </div>

    <hr>${lista}<hr>

    <select id="bolsaTicker">${bolsa.map(a=>`<option value="${a.ticker}">${a.ticker}</option>`).join("")}</select>
    <input id="bolsaQtd" placeholder="Quantidade">

    <div class="grid2">
      <button onclick="comprarAcao()">Comprar</button>
      <button onclick="venderAcao()">Vender</button>
    </div>

    <button onclick="dashboard()">Voltar</button>
  </div>`;
}
function comprarAcao(){
  const u=getLogado(); if(!u) return;
  ensureUser(u);

  const st=getBolsaState();
  const t=document.getElementById("bolsaTicker")?.value;
  const qtd=parseInt(document.getElementById("bolsaQtd")?.value||"0",10);
  if(!t || !(qtd>0)) return toast("Ticker/quantidade inválidos.","err");

  const preco=st.preco[t];
  const custo=preco*qtd;
  if(usuarios[u].saldo<custo) return toast("Saldo insuficiente.","err");

  usuarios[u].saldo -= custo;
  usuarios[u].carteira.pos[t]=(usuarios[u].carteira.pos[t]||0)+qtd;
  usuarios[u].carteira.custos[t]=(usuarios[u].carteira.custos[t]||0)+custo;

  logar(u,"BOLSA",`Compra ${t} x${qtd} (R$ ${fmt(custo)})`);
  salvar();
  toast("Compra feita ✅","ok");

  addXP(u, GAME.xpTable.bolsa);
  missionHit(u, "bolsa");
  unlockConquista(u,"bolsa_trade");

  telaBolsa();
}
function venderAcao(){
  const u=getLogado(); if(!u) return;
  ensureUser(u);

  const st=getBolsaState();
  const t=document.getElementById("bolsaTicker")?.value;
  const qtd=parseInt(document.getElementById("bolsaQtd")?.value||"0",10);
  if(!t || !(qtd>0)) return toast("Ticker/quantidade inválidos.","err");

  const pos=usuarios[u].carteira.pos[t]||0;
  if(qtd>pos) return toast("Você não tem essa quantidade.","err");

  const preco=st.preco[t];
  const vendaBruta=preco*qtd;

  const custoTotal=usuarios[u].carteira.custos[t]||0;
  const qtdTotal=pos;
  const custoMedio=(qtdTotal>0)?(custoTotal/qtdTotal):0;
  const custoVenda=custoMedio*qtd;

  let lucro=vendaBruta-custoVenda;
  let imposto=0;
  if(lucro>0){ imposto=lucro*IMPOSTO_LUCRO_ACOES; }

  usuarios[u].carteira.pos[t]=pos-qtd;
  usuarios[u].carteira.custos[t]=Math.max(0,custoTotal-custoVenda);
  usuarios[u].saldo += (vendaBruta-imposto);

  logar(u,"BOLSA",`Venda ${t} x${qtd} (R$ ${fmt(vendaBruta)}) • Imposto R$ ${fmt(imposto)}`);
  salvar();
  toast("Venda feita ✅","ok");

  addXP(u, GAME.xpTable.bolsa);
  missionHit(u, "bolsa");
  unlockConquista(u,"bolsa_trade");

  telaBolsa();
}

/* =========================================================
   CRIPTO
========================================================= */
function ensureCripto(user){ if(!usuarios[user].cripto) usuarios[user].cripto = { pyc: 0 }; }
function telaCripto(){
  const user=getLogado(); if(!user) return telaLogin();
  ensureUser(user); ensureCripto(user);
  const g=loadGlobal();

  document.getElementById("app").innerHTML=`
    <div class="card">
      <h2>Cripto PYC</h2>
      <div class="note">
        <div><b>Preço atual:</b> R$ ${fmt(g.pycPrice)} / PYC</div>
        <div class="small">Evento global: <b>${escapeHtml(g.eventoAtual)}</b></div>
      </div>

      <div class="note" style="margin-top:10px;">
        <div><b>Você tem:</b> ${usuarios[user].cripto.pyc.toFixed(4)} PYC</div>
      </div>

      <input id="pycValor" placeholder="Valor em R$">
      <div class="grid2">
        <button onclick="comprarPYC()">Comprar</button>
        <button onclick="venderPYC()">Vender</button>
      </div>

      <button onclick="dashboard()">Voltar</button>
    </div>`;
}
function comprarPYC(){
  const user=getLogado(); if(!user) return;
  ensureUser(user); ensureCripto(user);
  const g=loadGlobal();

  const v=parseFloat((document.getElementById("pycValor")?.value||"").replace(",","."));
  if(!(v>0)) return toast("Valor inválido.","err","Cripto");
  if(usuarios[user].saldo < v) return toast("Saldo insuficiente.","err","Cripto");

  const qtd = v / g.pycPrice;
  usuarios[user].saldo -= v;
  usuarios[user].cripto.pyc += qtd;

  logar(user,"INV",`Cripto: compra PYC +${qtd.toFixed(4)} (R$ ${fmt(v)})`);
  salvar();
  toast("Compra feita ✅","ok","Cripto");

  addXP(user, GAME.xpTable.crypto);
  missionHit(user, "crypto");

  telaCripto();
}
function venderPYC(){
  const user=getLogado(); if(!user) return;
  ensureUser(user); ensureCripto(user);
  const g=loadGlobal();

  const v=parseFloat((document.getElementById("pycValor")?.value||"").replace(",","."));
  if(!(v>0)) return toast("Valor inválido.","err","Cripto");

  const qtd = v / g.pycPrice;
  if(usuarios[user].cripto.pyc < qtd) return toast("Você não tem PYC suficiente.","err","Cripto");

  usuarios[user].cripto.pyc -= qtd;
  usuarios[user].saldo += v;

  logar(user,"INV",`Cripto: venda PYC -${qtd.toFixed(4)} (R$ ${fmt(v)})`);
  salvar();
  toast("Venda feita ✅","ok","Cripto");

  addXP(user, GAME.xpTable.crypto);
  missionHit(user, "crypto");

  telaCripto();
}

/* =========================================================
   MARKETPLACE
========================================================= */
function loadMarket(){ return JSON.parse(localStorage.getItem("pybank_market")) || { listings: [] }; }
function saveMarket(m){ localStorage.setItem("pybank_market", JSON.stringify(m)); }

function telaMarket(){
  const user=getLogado(); if(!user) return telaLogin();
  ensureUser(user);
  const g=loadGlobal();
  const m=loadMarket();

  const lista = m.listings.slice(0,30).map((it,idx)=>`
    <div class="note" style="margin:10px 0;">
      <div><b>${escapeHtml(it.titulo)}</b></div>
      <div class="small">Vendedor: <b>${escapeHtml(it.vendedor)}</b> • Preço: <b>R$ ${fmt(it.preco)}</b></div>
      <button onclick="comprarItem(${idx})">Comprar</button>
    </div>
  `).join("");

  document.getElementById("app").innerHTML=`
    <div class="card">
      <h2>Marketplace</h2>
      <div class="note">
        <div class="small">Taxa do PyBank: <b>${(g.marketFee*100).toFixed(0)}%</b></div>
      </div>

      <hr>

      <input id="mkTitulo" placeholder="O que você quer vender?">
      <input id="mkPreco" placeholder="Preço (R$)">
      <button onclick="criarListing()">Criar anúncio</button>

      <hr>
      ${lista || "<div class='small'>Nenhum anúncio ainda.</div>"}

      <button onclick="dashboard()">Voltar</button>
    </div>`;
}
function criarListing(){
  const user=getLogado(); if(!user) return;
  ensureUser(user);
  const m=loadMarket();

  const titulo=(document.getElementById("mkTitulo")?.value||"").trim();
  const preco=parseFloat((document.getElementById("mkPreco")?.value||"").replace(",","."));

  if(!titulo) return toast("Título vazio.","err","Market");
  if(!(preco>0)) return toast("Preço inválido.","err","Market");

  m.listings.unshift({ titulo, preco, vendedor:user });
  saveMarket(m);

  logar(user,"SISTEMA",`Marketplace: anúncio criado "${titulo}" R$ ${fmt(preco)}`);
  salvar();
  toast("Anúncio criado ✅","ok","Market");

  addXP(user, GAME.xpTable.market);
  missionHit(user, "market");

  telaMarket();
}
function comprarItem(idx){
  const user=getLogado(); if(!user) return;
  ensureUser(user);

  const g=loadGlobal();
  const m=loadMarket();
  const it=m.listings[idx];
  if(!it) return toast("Item não existe.","err","Market");
  if(it.vendedor === user) return toast("Você não pode comprar seu próprio item.","err","Market");
  if(!usuarios[it.vendedor]) return toast("Vendedor não existe mais.","err","Market");

  const taxa = it.preco * g.marketFee;
  const total = it.preco;

  if(usuarios[user].saldo < total) return toast("Saldo insuficiente.","err","Market");
  ensureUser(it.vendedor);

  usuarios[user].saldo -= total;
  usuarios[it.vendedor].saldo += (total - taxa);

  logar(user,"SISTEMA",`Marketplace: comprou "${it.titulo}" -R$ ${fmt(total)}`);
  logar(it.vendedor,"SISTEMA",`Marketplace: vendeu "${it.titulo}" +R$ ${fmt(total - taxa)} (taxa R$ ${fmt(taxa)})`);

  m.listings.splice(idx,1);
  saveMarket(m);
  salvar();
  toast("Compra concluída ✅","ok","Market");

  addXP(user, GAME.xpTable.market);
  missionHit(user, "market");

  telaMarket();
}

/* =========================================================
   IA FINANCEIRA (PyAssist)
========================================================= */
function telaIA(){
  const user=getLogado(); if(!user) return telaLogin();
  ensureUser(user);
  const g=loadGlobal();
  const u=usuarios[user];

  const dicas=[];
  if(u.saldo < 50) dicas.push("Seu saldo está baixo. Use o Cofrinho e evite compras altas.");
  if(u.cartao?.fatura > 0) dicas.push("Você tem fatura aberta. Pagar melhora score e VIP.");
  if(u.invest?.rf < 30) dicas.push("RF ajuda a crescer devagar. Aplique um valor pequeno.");
  if(u.invest?.rv > u.invest?.rf) dicas.push("Você está mais exposto em RV. Equilibrar com RF reduz risco.");
  if(u.emprestimo?.ativo) dicas.push("Empréstimo ativo: pagar parcelas melhora VIP e pode aumentar limite.");
  if(u.isPJ) dicas.push("PJ: funcionários aumentam custos. Ajuste conforme saldo PJ.");
  if(g.eventoAtual !== "Normal") dicas.push(`Evento global: ${g.eventoAtual}. Isso pode afetar bolsa/cripto.`);
  if(dicas.length===0) dicas.push("Tudo equilibrado. Foque em missões diárias e subir de nível.");

  document.getElementById("app").innerHTML=`
    <div class="card">
      <h2>PyAssist (IA)</h2>
      <div class="note">
        ${dicas.map(d=>`<div class="extrato-item">🤖 ${escapeHtml(d)}</div>`).join("")}
      </div>
      <button onclick="dashboard()">Voltar</button>
    </div>`;
}

/* =========================================================
   CONQUISTAS (tela)
========================================================= */
function telaConquistas(){
  const u=getLogado(); if(!u) return telaLogin();
  ensureUser(u);

  let html="";
  conquistasDef.forEach(c=>{
    const ok=hasConquista(u,c.id);
    html += `
      <div class="note" style="margin:10px 0;">
        <div><b>${ok?"✅":"🔒"} ${escapeHtml(c.nome)}</b></div>
        <div class="small">${escapeHtml(c.desc)}</div>
        <div class="small">Recompensa: <b>+${c.reward} PyCoin</b></div>
      </div>`;
  });

  document.getElementById("app").innerHTML=`
  <div class="card">
    <h2>Conquistas</h2>
    <div class="note">
      <div><b>PyCoin:</b> ${usuarios[u].pycoin} 🪙</div>
      <div class="small">Desbloqueadas: ${usuarios[u].conquistas.length}/${conquistasDef.length}</div>
    </div>
    <hr>
    ${html}
    <button onclick="dashboard()">Voltar</button>
  </div>`;
}

/* =========================================================
   VIRAR MÊS BASE (economia + impostos + bolsa + PJ + invest)
========================================================= */
function virarMesBase(){
  const u=getLogado(); if(!u) return telaLogin();
  ensureUser(u);
  const user=usuarios[u];

  user.mesSim += 1;

  const g = globalRefreshOnMonthTurn();
  logar(u,"SISTEMA",`Economia: taxa ${(g.taxaBase*100).toFixed(1)}% • inflação ${(g.inflacao*100).toFixed(1)}% • evento ${g.eventoAtual}`);

  if(user.invest.rf>0){
    const ganhoBruto = user.invest.rf * RF_RENDIMENTO_MES;
    const imposto = ganhoBruto * IMPOSTO_GANHO_RF;
    const ganhoLiquido = ganhoBruto - imposto;
    user.invest.rf += ganhoLiquido;
    logar(u,"INV",`Rendimento RF +R$ ${fmt(ganhoLiquido)} (imposto R$ ${fmt(imposto)})`);
  }
  if(user.invest.rv>0){
    const pct=(Math.random()*0.15)-0.05;
    const delta=user.invest.rv*pct;
    user.invest.rv=Math.max(0, user.invest.rv+delta);
    const tag=delta>=0?"+":"-";
    logar(u,"INV",`Variação RV ${tag}R$ ${fmt(Math.abs(delta))}`);
  }

  if(user.cartao.fatura>0){
    const juros=user.cartao.fatura * JUROS_FATURA_ATRASO;
    user.cartao.fatura += juros;
    user.cartao.atrasoMeses=(user.cartao.atrasoMeses||0)+1;
    user.cartao.bomPagadorStreak=0;

    user.score=clamp((user.score||500)-12,300,999);
    user.nivel=calcNivel(user.score);

    logar(u,"FATURA",`Juros por fatura aberta +R$ ${fmt(juros)} (atraso ${user.cartao.atrasoMeses})`);
    toast("Fatura aberta: juros aplicados.","warn","Fatura",2600);
  }else{
    user.score=clamp((user.score||500)+5,300,999);
    user.nivel=calcNivel(user.score);
    logar(u,"SISTEMA","Mês virou ✅ (sem fatura aberta) • bônus score");
  }

  if(user.saldo < TAXA_MANUTENCAO_SALDO_LIMITE){
    const cobrar=Math.min(user.saldo, TAXA_MANUTENCAO);
    user.saldo -= cobrar;
    logar(u,"SISTEMA",`Taxa mensal -R$ ${fmt(cobrar)} (saldo baixo)`);
  }

  if(user.isPJ){
    const infl = g.inflacao || 0.04;
    user.pj.custosMes = Number((user.pj.custosMes * (1+infl)).toFixed(2));

    const lucro = user.pj.receitaMes - user.pj.custosMes;
    user.pj.saldo += lucro;

    logar(u,"PJ",`Empresa PJ: receita R$ ${fmt(user.pj.receitaMes)} • custos R$ ${fmt(user.pj.custosMes)} • lucro ${lucro>=0?"+":"-"}R$ ${fmt(Math.abs(lucro))}`);

    const cobrar=Math.min(user.pj.saldo, TAXA_MANUTENCAO_PJ);
    user.pj.saldo -= cobrar;
    logar(u,"PJ",`Taxa PJ mensal -R$ ${fmt(cobrar)}`);
  }

  const imp = impostoProgressivo(u, 0);
  if(imp > 0){
    user.saldo = Math.max(0, user.saldo - imp);
    logar(u,"SISTEMA",`Imposto progressivo -R$ ${fmt(imp)}`);
  }

  const st=getBolsaState();
  const impact = (g._impactBolsa || 0);
  bolsa.forEach(a=>{
    const base=st.preco[a.ticker];
    const pct=(Math.random()*0.30)-0.10 + impact;
    const novo=Math.max(0.50, base + base*pct);
    st.preco[a.ticker]=Number(novo.toFixed(2));
  });
  st.updatedMonth=monthKey();
  setBolsaState(st);
  logar(u,"BOLSA","Preços atualizados (Virar mês)");

  user.relatorios.unshift({
    ref: monthKey()+` (Sim ${user.mesSim})`,
    saldo:user.saldo, cofrinho:user.cofrinho,
    rf:user.invest.rf, rv:user.invest.rv,
    fatura:user.cartao.fatura,
    score:user.score, pycoin:user.pycoin,
    pyc: user.cripto?.pyc || 0,
    pjSaldo: user.pj?.saldo || 0
  });

  salvar();
}

/* =========================================================
   VIRAR MÊS GAME (salário + evento + XP + badge)
========================================================= */
function virarMesGame(){
  const u=getLogado(); if(!u) return telaLogin();
  ensureUser(u); ensureGame(u);

  virarMesBase();

  const job=getJob(u);

  // salário
  giveMoney(u, job.salario, "GAME", `Salário (${job.nome}) +R$ ${fmt(job.salario)}`);
  addXP(u, GAME.xpTable.month);

  // bônus
  if(job.bonusChance && Math.random() < job.bonusChance){
    const bonus=Math.floor(job.bonusMin + Math.random()*(job.bonusMax-job.bonusMin));
    giveMoney(u, bonus, "GAME", `Bônus do emprego +R$ ${fmt(bonus)}`);
    addXP(u, 10);
    toast(`🎁 Bônus do emprego +R$ ${fmt(bonus)}`, "ok", "Game", 2500);
  }

  // evento aleatório
  const ev = GAME.events[Math.floor(Math.random()*GAME.events.length)];
  ev.run(u);
  toast(`🌍 Evento: ${ev.nome}`, "warn", "Game", 2600);

  // badge temporada
  if(usuarios[u].game.seasonPoints >= 500 && !usuarios[u].game.badges.includes("SEASON_500")){
    usuarios[u].game.badges.push("SEASON_500");
    usuarios[u].pycoin += 100;
    usuarios[u].cartao.limite += 200;
    logar(u,"GAME","Badge temporada: SEASON_500 (+100 PyCoin, +R$200 limite)");
    toast("🏆 Badge SEASON_500!", "ok", "Temporada", 3200);
  }

  salvar();
  dashboard();
}

/* =========================================================
   BACKUP/RESET
========================================================= */
function exportarJSON(){
  const data={
    usuarios,
    bolsa: JSON.parse(localStorage.getItem("pybank_bolsa"))||null,
    global: loadGlobal(),
    market: loadMarket(),
    device:getDeviceId()
  };
  const txt=JSON.stringify(data);
  navigator.clipboard?.writeText(txt).then(()=>{
    toast("JSON copiado ✅","ok","Backup");
  }).catch(()=>{
    const blob=new Blob([txt],{type:"application/json;charset=utf-8"});
    const url=URL.createObjectURL(blob);
    const a=document.createElement("a");
    a.href=url; a.download="pybank_backup.json";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
    toast("Backup baixado ✅","ok","Backup");
  });
}
function resetGeral(){
  if(!confirm("Apagar TODOS os dados do PyBank deste navegador?")) return;
  localStorage.removeItem("pybank");
  localStorage.removeItem("pybank_bolsa");
  localStorage.removeItem("pybank_global");
  localStorage.removeItem("pybank_market");
  sessionStorage.clear();
  usuarios={};
  toast("Dados apagados.","ok","Admin");
  telaLogin();
}

/* =========================================================
   ADMIN SECRETO (7 cliques na logo)
========================================================= */
let clicksLogo=0;
let timerLogo=null;
function setupAdminSecreto(){
  const logo=document.getElementById("logo");
  if(!logo) return;
  logo.addEventListener("click", ()=>{
    clicksLogo++;
    if(timerLogo) clearTimeout(timerLogo);
    timerLogo=setTimeout(()=>{ clicksLogo=0; },1200);
    if(clicksLogo>=7){
      clicksLogo=0;
      abrirAdmin();
    }
  });
}

function abrirAdmin(){
  const senha=prompt("Senha do Admin:");
  if(senha!==SENHA_ADMIN) return toast("Senha incorreta.","err","Admin");

  const g = loadGlobal();
  const total=Object.keys(usuarios).length;

  const flags = Object.entries(usuarios)
    .flatMap(([u,v]) => (v.sec?.flags||[]).slice(0,5).map(f=>({u, f})))
    .slice(0,20)
    .map(x=>`<div class="extrato-item"><b>${escapeHtml(x.u)}</b>: ${escapeHtml(x.f)}</div>`)
    .join("") || "<div class='small'>Sem flags.</div>";

  document.getElementById("app").innerHTML=`
  <div class="card">
    <h2>Painel Admin</h2>

    <div class="note">
      <div><b>Usuários:</b> ${total}</div>
      <div class="small">Evento global: <b>${escapeHtml(g.eventoAtual)}</b></div>
      <div class="small">Taxa base: <b>${(g.taxaBase*100).toFixed(1)}%</b> • Inflação: <b>${(g.inflacao*100).toFixed(1)}%</b></div>
      <div class="small">PYC: <b>R$ ${fmt(g.pycPrice)}</b> • Market fee: <b>${(g.marketFee*100).toFixed(0)}%</b></div>
    </div>

    <hr>

    <div class="note">
      <div><b>Controles Globais</b></div>
      <input id="admTaxa" placeholder="Taxa base (ex 0.12)" value="${g.taxaBase}">
      <input id="admInfl" placeholder="Inflação (ex 0.04)" value="${g.inflacao}">
      <input id="admPyc"  placeholder="PYC preço (ex 1.25)" value="${g.pycPrice}">
      <input id="admFee"  placeholder="Taxa market (ex 0.02)" value="${g.marketFee}">
      <button onclick="adminSalvarEconomia()">Salvar economia</button>
      <button onclick="adminForcarEvento()">Forçar evento agora</button>
    </div>

    <div class="note" style="margin-top:10px;">
      <div><b>Gerenciar usuário</b></div>
      <input id="admUser" placeholder="Usuário alvo">
      <input id="admMoney" placeholder="R$ para dar/tirar (ex: 100 ou -50)">
      <input id="admPy" placeholder="PyCoin para dar/tirar (ex: 50 ou -20)">
      <button onclick="adminAplicar()">Aplicar</button>
      <button onclick="adminResetUser()">Resetar usuário</button>
    </div>

    <div class="note" style="margin-top:10px;">
      <div><b>Flags de Segurança (top 20)</b></div>
      ${flags}
    </div>

    <div class="grid2" style="margin-top:10px;">
      <button onclick="exportarJSON()">Exportar backup</button>
      <button onclick="resetGeral()">Reset geral</button>
      <button onclick="dashboard()">Voltar</button>
    </div>
  </div>`;
}

function adminSalvarEconomia(){
  const g = loadGlobal();
  const taxa = parseFloat((document.getElementById("admTaxa")?.value||"").replace(",","."));
  const infl = parseFloat((document.getElementById("admInfl")?.value||"").replace(",","."));
  const pyc  = parseFloat((document.getElementById("admPyc")?.value||"").replace(",","."));
  const fee  = parseFloat((document.getElementById("admFee")?.value||"").replace(",","."));

  if(!(taxa>0 && infl>=0 && pyc>0 && fee>=0)) return toast("Valores inválidos.","err","Admin");

  g.taxaBase = clamp(taxa, 0.03, 0.30);
  g.inflacao = clamp(infl, 0.00, 0.20);
  g.pycPrice = clamp(pyc, 0.10, 9999);
  g.marketFee = clamp(fee, 0.00, 0.20);
  saveGlobal(g);

  toast("Economia salva ✅","ok","Admin");
  abrirAdmin();
}
function adminForcarEvento(){
  globalRefreshOnMonthTurn();
  toast("Evento gerado ✅","ok","Admin");
  abrirAdmin();
}
function adminAplicar(){
  const u = (document.getElementById("admUser")?.value||"").trim();
  if(!usuarios[u]) return toast("Usuário não existe.","err","Admin");
  ensureUser(u);

  const money = parseFloat((document.getElementById("admMoney")?.value||"0").replace(",","."));
  const py = parseFloat((document.getElementById("admPy")?.value||"0").replace(",","."));

  if(!isNaN(money) && money !== 0){
    usuarios[u].saldo += money;
    logar(u,"SISTEMA",`Admin ajuste saldo: ${money>0?"+":"-"}R$ ${fmt(Math.abs(money))}`);
  }
  if(!isNaN(py) && py !== 0){
    usuarios[u].pycoin = (usuarios[u].pycoin||0) + py;
    logar(u,"SISTEMA",`Admin ajuste PyCoin: ${py>0?"+":"-"}${Math.abs(py)} 🪙`);
  }

  salvar();
  toast("Aplicado ✅","ok","Admin");
  abrirAdmin();
}
function adminResetUser(){
  const u = (document.getElementById("admUser")?.value||"").trim();
  if(!usuarios[u]) return toast("Usuário não existe.","err","Admin");
  if(!confirm("Resetar totalmente esse usuário?")) return;

  delete usuarios[u];
  salvar();
  toast("Usuário resetado ✅","ok","Admin");
  abrirAdmin();
}

/* =========================================================
   LOGOUT
========================================================= */
function logout(){
  sessionStorage.clear();
  stopAutoMonth();
  if(twofaTimer){ clearInterval(twofaTimer); twofaTimer=null; }
  toast("Saiu da conta.","ok");
  telaLogin();
}

/* =========================================================
   START
========================================================= */
(function start(){
  setupAdminSecreto();
  loadGlobal();
  getBolsaState();
  loadMarket();

  const u=getLogado();
  if(u && usuarios[u]){
    ensureUser(u);
    ensureMissions(u);
    dashboard();
  }else{
    telaLogin();
  }
})();
</script>
