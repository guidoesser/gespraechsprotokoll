// Gesprächsprotokoll — Frontend-Logik
const $=s=>document.querySelector(s);
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
let curView="dashboard", curGid=null;

async function api(path, opts={}){
  const o={method:opts.method||"GET",headers:opts.headers||{}};
  if(opts.body!==undefined){o.body=opts.body;o.headers=o.headers||{};}
  const r=await fetch(path,o);
  if(!r.ok){let t="Fehler";try{t=(await r.json()).detail||t}catch(e){};throw new Error(t);}
  return r.json();
}
async function jsonApi(path,method,data){const o={method,headers:{"Content-Type":"application/json"}};if(data!==undefined)o.body=JSON.stringify(data);const r=await fetch(path,o);if(!r.ok)throw new Error((await r.json()).detail||"Fehler");return r.json();}

// --- Tabs / Navigation ---
document.querySelectorAll(".tab").forEach(b=>b.addEventListener("click",()=>switchView(b.dataset.view)));
function switchView(v){if(v!=="detail"&&typeof rec!=="undefined"&&rec.mr)cancelRecording();
  curView=v;
  document.querySelectorAll(".view").forEach(x=>x.hidden=x.id!==`view-${v}`);
  document.querySelectorAll(".tab").forEach(b=>b.classList.toggle("active",b.dataset.view===v));
  if(v==="dashboard")loadDashboard();
  if(v==="aufgaben")loadAufgaben();
  if(v==="gespraeche")loadGesprächListe();
}
document.querySelectorAll("[data-close]").forEach(b=>b.addEventListener("click",()=>$("#modal-gespraech").hidden=true));
document.querySelectorAll("[data-back]").forEach(b=>b.addEventListener("click",()=>switchView("gespraeche")));

// --- Dashboard ---
async function loadDashboard(){
  const d=await api("/api/uebersicht");
  $("#counts").innerHTML=`<span>● offen: ${d.zaehler.offen}</span> <span>◐ in Bearb.: ${d.zaehler.bearbeitung}</span> <span>✓ erledigt: ${d.zaehler.erledigt}</span>`;
  $("#dash-aufgaben").innerHTML = d.offene_aufgaben.length?
    d.offene_aufgaben.map(a=>aufgCard(a)).join("") : `<p class="leer">Keine offenen Aufgaben 🎉</p>`;
  $("#dash-gespraeche").innerHTML = d.gespraeche.map(g=>
    `<button class="row-link" onclick="openGespräch(${g.id})">${esc(g.titel)} <small>${esc(g.datum||"")}</small></button>`).join("") || `<p class="leer">Noch keine Gespräche.</p>`;
}

// --- Aufgaben-Übersicht ---
async function loadAufgaben(){
  const st=$("#f-status").value;
  const data=await api("/api/aufgaben"+(st?"?status="+encodeURIComponent(st):""));
  $("#aufgaben-liste").innerHTML = data.length? data.map(aufgCard).join("") : `<p class="leer">Keine Aufgaben.</p>`;
}
$("#f-status").addEventListener("change",loadAufgaben);

function aufgCard(a){
  const st=new Date(a.faellig_am).toLocaleDateString("de-DE",{day:"2-digit",month:"2-digit",year:"2-digit"});
  return `<div class="aufg ${a.status}" data-id="${a.id}">
    <select class="st" onchange="setStatus(${a.id},this.value)">
      ${["offen","bearbeitung","erledigt"].map(s=>`<option ${a.status===s?"selected":""}>${s}</option>`).join("")}
    </select>
    <div class="grow"><strong>${esc(a.beschreibung)}</strong>
      <div class="meta">${a.verantwortlich?`👤 ${esc(a.verantwortlich)} `:""}${a.faellig_am?`📅 ${st} `:""}
        → <span class="link" onclick="openGespräch(${a.gespraech_id})">${esc(a.gespraech_titel)}</span></div>
    </div>
    <button class="btn-min" onclick="delAufgabe(${a.id});">✕</button>
  </div>`;
}
async function setStatus(id,st){await jsonApi(`/api/aufgaben/${id}`,"PATCH",{status:st});reload();}
async function delAufgabe(id){await jsonApi(`/api/aufgaben/${id}`,"DELETE");reload();}

// --- Gesprächsliste ---
async function loadGesprächListe(){
  const gs=await api("/api/gespraeche");
  $("#gespraech-liste").innerHTML = gs.map(g=>`
    <div class="card row zwischen">
      <button class="row-link" onclick="openGespräch(${g.id})"><strong>${esc(g.titel)}</strong>
        <small>${esc(g.datum||"")} · ${g.anzahl_punkte} Punkte · ${g.offene_aufgaben} offen / ${g.anzahl_aufgaben} Aufgaben</small></button>
      <span><button class="btn-min" onclick="editGespräch(${g.id},'${esc(g.titel)}','${esc(g.datum||"")}','${esc(g.notizen||"")}')">✎</button>
        <button class="btn-min" onclick="delGespräch(${g.id})">✕</button></span>
    </div>`).join("") + `<p><button id="btn-neu-g" onclick="editGespräch(0)">+ Neues Gespräch</button></p>`;
}

// --- Gespräch anlegen/bearbeiten ---
function editGespräch(id,titel="",datum="",notizen=""){
  window._egid=id; $("#ml-titel").textContent = id?"Gespräch bearbeiten":"Neues Gespräch";
  $("#g-titel").value=titel; $("#g-datum").value=datum; $("#g-notizen").value=notizen; $("#modal-gespraech").hidden=false;
}
$("#btn-gespr-save").addEventListener("click",async()=>{
  const body={titel:$("#g-titel").value,datum:$("#g-datum").value,notizen:$("#g-notizen").value};
  if(!body.titel)return alert("Titel fehlt");
  if(window._egid) await jsonApi(`/api/gespraeche/${window._egid}`,"PATCH",body);
  else await jsonApi("/api/gespraeche","POST",body);
  $("#modal-gespraech").hidden=true; loadGesprächListe();
});
async function delGespräch(id){if(confirm("Gespräch samt Punkten & Aufgaben löschen?")){await jsonApi(`/api/gespraeche/${id}`,"DELETE");loadGesprächListe();}}

// --- Gesprächsansicht ---
async function openGespräch(gid){
  if(typeof rec!=="undefined"&&rec.mr)cancelRecording();
  if(typeof rec!=="undefined"&&curGid!==gid){
    rec.blob=null; rec.file=null; rec.chunks=[];
    const au=$("#rec-play"); if(au){au.pause();au.hidden=true;au.removeAttribute("src");}
    if($("#trans-text"))$("#trans-text").value="";
    if($("#trans-status"))$("#trans-status").textContent="";
    if($("#audio"))$("#audio").value="";
  }
  curGid=gid; switchView("detail");
  const d=await api(`/api/gespraeche/${gid}`);
  const g=d.gespraech;
  $("#gespraech-kopf").innerHTML=`<h2>${esc(g.titel)}</h2><small>${esc(g.datum||" ")}</small>`;
  document.querySelectorAll(".view").forEach(x=>x.hidden=true); $("#view-detail").hidden=false;
  document.querySelectorAll(".tab").forEach(b=>b.classList.remove("active"));
  $("#punkte-liste").innerHTML = d.punkte.length? d.punkte.map(punktCard).join("") : `<p class="leer">Noch keine Punkte. Ergänze unten einen oder übertrage ein Transkript.</p>`;
  $("#gespraech-aufgaben").innerHTML = d.aufgaben.length? d.aufgaben.map(aufgCard).join("") : `<p class="leer">Keine Aufgaben in diesem Gespräch.</p>`;
}

function punktCard(p){
  let v="";
  if(p.verknuepft_mit) v=`<div class="verkn">🔗 Wieder besprochen — bezüglich: <span class="link" onclick="openGespräch(${p.gespraech_id})">${esc(p.verknuepft_mit_thema)}</span></div>`;
  return `<div class="punkt"><div class="pl"><strong>${esc(p.thema)}</strong><div class="ergeb">${esc(p.ergebnis)}</div>${v}</div>
    <div class="pa"><button class="btn-min" onclick="linkHint(${p.id})">🔗</button><button class="btn-min" onclick="delPunkt(${p.id})">✕</button></div></div>`;
}
async function delPunkt(id){await jsonApi(`/api/punkte/${id}`,"DELETE");openGespräch(curGid);}

// --- Punkt hinzufügen + Verknüpfung ---
$("#btn-punkt").addEventListener("click",async()=>{
  const thema=$("#pt-thema").value, verkn=$("#pt-verkn").value;
  const body={thema,ergebnis:$("#pt-ergebnis").value};
  if(verkn) body.verknuepft_mit=parseInt(verkn);
  if(!thema)return alert("Thema fehlt");
  const n=await jsonApi(`/api/gespraeche/${curGid}/punkte`,"POST",body);
  $("#pt-thema").value=""; $("#pt-ergebnis").value=""; $("#pt-link-hint").innerHTML=""; $("#pt-verkn").hidden=true;
  openGespräch(curGid); if(n.id) setTimeout(()=>linkHint(n.id),50);
});
async function linkHint(pid){
  const ähn=await api(`/api/punkte/${pid}/aehnliche`);
  const sel=$("#pt-verkn");
  if(!ähn.length){$("#pt-link-hint").textContent="Kein früheres Thema gefunden.";return;}
  sel.innerHTML=ähn.map(a=>`<option value="${a.id}">${esc(a.thema)} (${esc(a.gespraech_titel)})</option>`).join("");
  sel.hidden=false;
  $("#pt-link-hint").innerHTML=`<div>Dieses Thema wurde evtl. schon besprochen — verknüpfen? <select id="pt-verkn-l">${ähn.map(a=>`<option value="${a.id}">${esc(a.thema)}</option>`).join("")}</select> <button onclick="bindVerkn(${pid})">Verknüpfen</button></div>`;
}
async function bindVerkn(pid){
  const v=$("#pt-verkn-l").value;
  const pkt=(await api(`/api/gespraeche/${curGid}`)).punkte.find(x=>x.id===pid)||{thema:"",ergebnis:""};
  await jsonApi(`/api/punkte/${pid}`,"PATCH",{thema:pkt.thema,ergebnis:pkt.ergebnis,verknuepft_mit:parseInt(v)});
  $("#pt-link-hint").innerHTML=""; openGespräch(curGid);
}

// --- Aufgaben im Gespräch ---
$("#btn-aufgabe").addEventListener("click",async()=>{
  const beschr=$("#at-beschr").value, verant=$("#at-verant").value, frist=$("#at-frist").value;
  if(!beschr)return alert("Beschreibung fehlt");
  await jsonApi("/api/aufgaben","POST",{beschreibung:beschr,gespraech_id:curGid,status:"offen",faellig_am:frist,verantwortlich:verant});
  $("#at-beschr").value="";$("#at-verant").value="";$("#at-frist").value=""; openGespräch(curGid);
});

// --- Sprachaufnahme (MediaRecorder) ---
const rec={mr:null,stream:null,chunks:[],blob:null,file:null,t0:0,timer:null,mime:"",ext:"webm"};
function pickRecMime(){
  if(!window.MediaRecorder)return "";
  const cands=["audio/webm;codecs=opus","audio/webm","audio/mp4","audio/aac","audio/ogg;codecs=opus"];
  return cands.find(t=>MediaRecorder.isTypeSupported(t))||"";
}
function recClock(ms){const s=Math.max(0,Math.floor(ms/1000));return `${Math.floor(s/60)}:${String(s%60).padStart(2,"0")}`;}
function recUi(active){
  const b=$("#btn-rec");
  b.classList.toggle("recording",active);
  b.textContent=active?"■ Aufnahme stoppen":"● Aufnahme starten";
  const st=$("#rec-status");
  st.classList.toggle("live",active);
  if(active)st.textContent="● Aufnahme läuft … 0:00";
}
async function startRecording(){
  if(rec.starting)return;
  if(!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia)
    {$("#rec-status").textContent="Sprachaufnahme nicht verfügbar (HTTPS und aktueller Browser nötig).";return;}
  const mime=pickRecMime();
  if(!mime){$("#rec-status").textContent="Sprachaufnahme wird von diesem Browser nicht unterstützt.";return;}
  rec.starting=true;
  try{
    const stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true}});
    const mr=new MediaRecorder(stream,{mimeType:mime});
    rec.mr=mr; rec.stream=stream; rec.chunks=[];
    rec.mime=mr.mimeType||mime;
    rec.ext=rec.mime.includes("mp4")?"m4a":rec.mime.includes("ogg")?"ogg":"webm";
    mr.ondataavailable=e=>{if(e.data&&e.data.size)rec.chunks.push(e.data);};
    mr.onstop=()=>{
      clearInterval(rec.timer);
      if(rec.stream){rec.stream.getTracks().forEach(t=>t.stop());rec.stream=null;}
      rec.mr=null; recUi(false);
      if(!rec.chunks.length){$("#rec-status").textContent="Aufnahme war leer.";return;}
      rec.blob=new Blob(rec.chunks,{type:rec.mime});
      rec.file=`aufnahme-${new Date().toISOString().slice(0,19).replace(/[:T]/g,"-")}.${rec.ext}`;
      const au=$("#rec-play"); au.src=URL.createObjectURL(rec.blob); au.hidden=false;
      $("#rec-status").textContent=`Aufnahme bereit (${recClock(Date.now()-rec.t0)})`;
      transcribe(rec.blob,rec.file);
    };
    mr.start(1000);
    rec.t0=Date.now();
    rec.timer=setInterval(()=>{if(rec.mr)$("#rec-status").textContent=`● Aufnahme läuft … ${recClock(Date.now()-rec.t0)}`;},500);
    rec.starting=false;
    recUi(true);
  }catch(e){
    rec.starting=false;
    let msg="Mikrofonzugriff fehlgeschlagen: "+e.message;
    if(e.name==="NotAllowedError")msg="Mikrofonzugriff verweigert — bitte in den Browser-Einstellungen für diese Seite erlauben.";
    else if(e.name==="NotFoundError")msg="Kein Mikrofon gefunden.";
    else if(e.name==="SecurityError"||location.protocol!=="https:"&&location.hostname!=="localhost")msg="Sprachaufnahme benötigt eine HTTPS-Verbindung.";
    $("#rec-status").classList.remove("live");
    $("#rec-status").textContent=msg;
  }
}
function stopRecording(){if(rec.mr&&rec.mr.state!=="inactive"){try{rec.mr.stop();}catch(e){}}}
function cancelRecording(){
  clearInterval(rec.timer);
  if(rec.mr){rec.mr.onstop=null;try{rec.mr.stop();}catch(e){}}
  if(rec.stream){rec.stream.getTracks().forEach(t=>t.stop());rec.stream=null;}
  rec.mr=null; rec.chunks=[]; recUi(false);
  $("#rec-status").textContent="";
}
$("#btn-rec").addEventListener("click",()=>{if(rec.mr)stopRecording();else startRecording();});

// --- Transkription & Strukturierung ---
async function transcribe(blob,filename){
  $("#trans-status").textContent="Transkribiere … (kann dauern)";
  const fd=new FormData(); fd.append("aufnahme",blob,filename||"aufnahme.webm");
  try{
    const r=await fetch("/api/transkribieren",{method:"POST",body:fd});
    let j={}; try{j=await r.json();}catch(e){}
    if(!r.ok)throw new Error(j.detail||("HTTP "+r.status));
    $("#trans-text").value=j.text||"";
    $("#trans-status").textContent=j.text?"Fertig — Transkript kann unten in das Protokoll übertragen werden.":"Keine Sprache erkannt.";
  }catch(e){$("#trans-status").textContent="Fehler: "+e.message;}
}
$("#btn-trans").addEventListener("click",async()=>{
  const f=$("#audio").files[0];
  if(f){transcribe(f,f.name);return;}
  if(rec.blob){transcribe(rec.blob,rec.file);return;}
  alert("Bitte aufnehmen oder Audiodatei wählen");
});
$("#btn-struktur").addEventListener("click",async()=>{
  const t=$("#trans-text").value; if(!t.trim())return alert("Zuerst Text einfügen/transkribieren");
  $("#trans-status").textContent="Strukturiere …";
  const j=await jsonApi(`/api/gespraeche/${curGid}/strukturieren`,"POST",{text:t});
  $("#trans-status").textContent=`Übertragen: ${j.punkte.length} Punkte, ${j.aufgaben.length} Aufgaben.`;
  openGespräch(curGid);
});

// --- reload helpers ---
function reload(){
  if(curView==="dashboard")loadDashboard();
  else if(curView==="aufgaben")loadAufgaben();
  else if(curView==="gespraeche")loadGesprächListe();
  else if(curView==="detail"&&curGid)openGespräch(curGid);
}
switchView("dashboard");
