// Protokoll — Frontend-Logik
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const icon = (name, cls = "") => `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

let curView = "dashboard", curGid = null, detail = null, taskFilter = "", convCache = [], editingGid = 0, linkPid = null;

// ---------- API ----------
async function api(path, opts = {}) {
  const r = await fetch(path, opts);
  if (!r.ok) {
    let msg = "Fehler " + r.status;
    try { const j = await r.json(); if (j.detail) msg = j.detail; } catch (e) {}
    throw new Error(msg);
  }
  return r.json();
}
async function jsonApi(path, method, data) {
  const opts = { method, headers: {} };
  if (data !== undefined) { opts.headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(data); }
  return api(path, opts);
}

// ---------- Toast ----------
let toastTimer = null;
function toast(msg, kind = "") {
  const t = $("#toast");
  t.textContent = msg;
  t.className = "toast show" + (kind ? " " + kind : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), kind === "error" ? 5000 : 2600);
}

// ---------- Helpers ----------
function todayIso() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
function fmtDate(iso) {
  if (!iso) return "";
  const p = String(iso).slice(0, 10).split("-");
  if (p.length !== 3) return iso;
  const d = new Date(+p[0], +p[1] - 1, +p[2]);
  if (isNaN(d)) return iso;
  return d.toLocaleDateString("de-DE", { day: "2-digit", month: "short", year: "numeric" });
}
function empty(iconName, title, text) {
  return `<div class="empty">${icon(iconName)}<strong>${esc(title)}</strong><span>${esc(text)}</span></div>`;
}

// ---------- Navigation ----------
function showOnlyView(v) {
  $$(".view").forEach(x => { x.hidden = x.id !== "view-" + v; });
  curView = v;
}
function markTabs(v) {
  $$(".tab").forEach(b => b.classList.toggle("active", b.dataset.view === v));
}
function switchView(v) {
  if (v !== "detail" && rec.mr) cancelRecording();
  showOnlyView(v);
  markTabs(v);
  if (v === "dashboard") loadDashboard();
  else if (v === "aufgaben") loadAufgaben();
  else if (v === "gespraeche") loadGespraeche();
}
$$("[data-view]").forEach(b => b.addEventListener("click", () => switchView(b.dataset.view)));
$("#btn-back").addEventListener("click", () => switchView("gespraeche"));

// ---------- Dashboard ----------
async function loadDashboard() {
  try {
    const d = await api("/api/uebersicht");
    const z = d.zaehler || { offen: 0, bearbeitung: 0, erledigt: 0 };
    const offenGesamt = (z.offen || 0) + (z.bearbeitung || 0);
    const badge = $("#tab-badge");
    badge.hidden = !offenGesamt;
    badge.textContent = offenGesamt;
    const statsDef = [["offen", "Offen"], ["bearbeitung", "In Arbeit"], ["erledigt", "Erledigt"]];
    $("#stats").innerHTML = statsDef.map(([k, label]) => `
      <button class="stat st-${k}" type="button" onclick="openFilter('${k}')">
        <span class="num">${z[k] || 0}</span>
        <span class="lbl"><span class="dot"></span>${label}</span>
      </button>`).join("");

    const tasks = d.offene_aufgaben || [];
    $("#dash-aufgaben-count").textContent = tasks.length ? `${tasks.length} offen` : "";
    $("#dash-aufgaben").innerHTML = tasks.length
      ? tasks.slice(0, 6).map(a => taskCard(a)).join("") +
        (tasks.length > 6 ? `<button class="btn btn-ghost" type="button" onclick="openFilter('')">Alle ${tasks.length} Aufgaben ansehen</button>` : "")
      : empty("check", "Alles erledigt", "Keine offenen Aufgaben – guten Feierabend.");

    const gs = d.gespraeche || [];
    $("#dash-gespraeche").innerHTML = gs.length
      ? gs.slice(0, 6).map(g => `
        <button class="conv-btn" type="button" onclick="openGespraech(${g.id})">
          <span class="conv-title">${esc(g.titel)}</span>
          <span class="conv-meta">${g.datum ? esc(fmtDate(g.datum)) : "Ohne Datum"}</span>
        </button>`).join("")
      : empty("chat", "Noch keine Gespräche", "Lege das erste Gespräch an und nimm es direkt auf.");
  } catch (e) {
    toast(e.message, "error");
  }
}
function openFilter(status) {
  taskFilter = status || "";
  switchView("aufgaben");
}

// ---------- Aufgaben ----------
const STATUS = { offen: "Offen", bearbeitung: "In Arbeit", erledigt: "Erledigt" };
const NEXT_STATUS = { offen: "bearbeitung", bearbeitung: "erledigt", erledigt: "offen" };

function renderStatusFilter() {
  const opts = [["", "Alle"], ["offen", "Offen"], ["bearbeitung", "In Arbeit"], ["erledigt", "Erledigt"]];
  $("#status-filter").innerHTML = opts.map(([v, label]) =>
    `<button class="chip-btn ${taskFilter === v ? "active" : ""}" type="button" onclick="setTaskFilter('${v}')">${label}</button>`).join("");
}
function setTaskFilter(v) {
  taskFilter = v;
  loadAufgaben();
}
async function loadAufgaben() {
  try {
    renderStatusFilter();
    const data = await api("/api/aufgaben" + (taskFilter ? "?status=" + encodeURIComponent(taskFilter) : ""));
    $("#aufgaben-liste").innerHTML = data.length
      ? data.map(a => taskCard(a)).join("")
      : empty("check", "Keine Aufgaben", taskFilter ? "In diesem Status gibt es nichts." : "Noch keine Aufgaben angelegt.");
  } catch (e) {
    toast(e.message, "error");
  }
}
function taskCard(a, opts = {}) {
  const overdue = a.faellig_am && a.status !== "erledigt" && a.faellig_am < todayIso();
  const parts = [];
  if (a.verantwortlich) parts.push(`<span class="m">${icon("user")} ${esc(a.verantwortlich)}</span>`);
  if (a.faellig_am) parts.push(`<span class="m ${overdue ? "overdue" : ""}">${icon("calendar")} ${overdue ? "überfällig · " : ""}${esc(fmtDate(a.faellig_am))}</span>`);
  if (!opts.hideConv && a.gespraech_titel)
    parts.push(`<span class="m"><span class="link" onclick="openGespraech(${a.gespraech_id})">${esc(a.gespraech_titel)}</span></span>`);
  return `<div class="task-card st-${a.status}" data-id="${a.id}">
    <button class="status-btn ${a.status}" type="button" title="Status wechseln" onclick="cycleStatus(${a.id},'${a.status}')">
      <span class="sdot"></span>${STATUS[a.status] || a.status}
    </button>
    <div class="task-body">
      <div class="task-title">${esc(a.beschreibung)}</div>
      ${parts.length ? `<div class="task-meta">${parts.join("")}</div>` : ""}
    </div>
    <button class="icon-btn danger" type="button" title="Aufgabe löschen" onclick="delAufgabe(${a.id})">${icon("trash")}</button>
  </div>`;
}
async function cycleStatus(id, cur) {
  try {
    await jsonApi(`/api/aufgaben/${id}`, "PATCH", { status: NEXT_STATUS[cur] || "offen" });
    await reload();
  } catch (e) { toast(e.message, "error"); }
}
async function delAufgabe(id) {
  if (!confirm("Aufgabe löschen?")) return;
  try {
    await jsonApi(`/api/aufgaben/${id}`, "DELETE");
    await reload();
  } catch (e) { toast(e.message, "error"); }
}

// ---------- Gespräche ----------
async function loadGespraeche() {
  try {
    convCache = await api("/api/gespraeche");
    renderGespraeche();
  } catch (e) { toast(e.message, "error"); }
}
function renderGespraeche() {
  const q = ($("#g-search").value || "").trim().toLowerCase();
  const list = convCache.filter(g =>
    !q || `${g.titel || ""} ${g.datum || ""} ${g.notizen || ""}`.toLowerCase().includes(q));
  const el = $("#gespraech-liste");
  if (!convCache.length) {
    el.innerHTML = empty("chat", "Noch keine Gespräche", "Lege das erste Gespräch an und nimm es direkt auf.");
  } else if (!list.length) {
    el.innerHTML = empty("search", "Kein Treffer", "Versuche einen anderen Suchbegriff.");
  } else {
    el.innerHTML = list.map(convRow).join("");
  }
}
function convRow(g) {
  const chips = [`<span class="chip">${g.anzahl_punkte} ${g.anzahl_punkte === 1 ? "Punkt" : "Punkte"}</span>`];
  if (g.offene_aufgaben > 0) chips.push(`<span class="chip chip-accent">${g.offene_aufgaben} offen</span>`);
  chips.push(`<span class="chip">${g.anzahl_aufgaben} ${g.anzahl_aufgaben === 1 ? "Aufgabe" : "Aufgaben"}</span>`);
  return `<div class="conv-row">
    <button class="conv-btn" type="button" onclick="openGespraech(${g.id})">
      <span class="conv-title">${esc(g.titel)}</span>
      <span class="conv-meta">${g.datum ? `<span>${esc(fmtDate(g.datum))}</span>` : ""}${chips.join("")}</span>
    </button>
    <div class="conv-actions">
      <button class="icon-btn" type="button" title="Bearbeiten" onclick="editGespraech(${g.id})">${icon("edit")}</button>
      <button class="icon-btn danger" type="button" title="Löschen" onclick="delGespraech(${g.id})">${icon("trash")}</button>
    </div>
  </div>`;
}
$("#g-search").addEventListener("input", renderGespraeche);

// ---------- Gespräch anlegen/bearbeiten ----------
function openModal(sel) { $(sel).hidden = false; }
function closeModal(sel) { $(sel).hidden = true; }
function closeAllModals() { $$(".modal").forEach(m => { m.hidden = true; }); }
$$("[data-close]").forEach(b => b.addEventListener("click", () => { b.closest(".modal").hidden = true; }));
$$(".modal").forEach(m => m.addEventListener("mousedown", e => { if (e.target === m) m.hidden = true; }));
document.addEventListener("keydown", e => { if (e.key === "Escape") closeAllModals(); });

function editGespraech(id) {
  editingGid = id || 0;
  const cached = id ? convCache.find(x => x.id === id) : null;
  const g = cached || (id && detail && detail.gespraech.id === id ? detail.gespraech : null);
  $("#ml-titel").textContent = id ? "Gespräch bearbeiten" : "Neues Gespräch";
  $("#g-titel").value = g ? g.titel : "";
  $("#g-datum").value = g ? (g.datum || "") : todayIso();
  $("#g-notizen").value = g ? (g.notizen || "") : "";
  openModal("#modal-gespraech");
  setTimeout(() => $("#g-titel").focus(), 30);
}
async function saveGespraech() {
  const body = { titel: $("#g-titel").value.trim(), datum: $("#g-datum").value, notizen: $("#g-notizen").value };
  if (!body.titel) { toast("Bitte einen Titel eingeben.", "error"); $("#g-titel").focus(); return; }
  try {
    if (editingGid) {
      await jsonApi(`/api/gespraeche/${editingGid}`, "PATCH", body);
      closeModal("#modal-gespraech");
      toast("Gespräch gespeichert");
      await loadGespraeche();
      if (curView === "detail" && curGid === editingGid) await loadDetail(curGid);
    } else {
      const r = await jsonApi("/api/gespraeche", "POST", body);
      closeModal("#modal-gespraech");
      toast("Gespräch angelegt");
      await loadGespraeche();
      if (r.id) openGespraech(r.id);
    }
  } catch (e) { toast(e.message, "error"); }
}
$("#btn-gespr-save").addEventListener("click", saveGespraech);
$("#modal-gespraech").addEventListener("keydown", e => {
  if (e.key === "Enter" && !e.shiftKey && e.target.tagName !== "TEXTAREA") { e.preventDefault(); saveGespraech(); }
});
async function delGespraech(id) {
  if (!confirm("Gespräch samt Punkten & Aufgaben löschen?")) return;
  try {
    await jsonApi(`/api/gespraeche/${id}`, "DELETE");
    toast("Gespräch gelöscht");
    if (curView === "detail" && curGid === id) {
      curGid = null; detail = null; resetAudioUI();
      switchView("gespraeche");
    } else {
      await loadGespraeche();
    }
  } catch (e) { toast(e.message, "error"); }
}

// ---------- Gesprächsansicht ----------
async function openGespraech(gid) {
  if (rec.mr) cancelRecording();
  if (curGid !== gid) resetAudioUI();
  curGid = gid;
  showOnlyView("detail");
  markTabs(null);
  await loadDetail(gid);
  window.scrollTo({ top: 0 });
}
async function loadDetail(gid) {
  try {
    detail = await api(`/api/gespraeche/${gid}`);
  } catch (e) { toast(e.message, "error"); return; }
  const g = detail.gespraech;
  const c = convCache.find(x => x.id === gid);
  if (c) { c.titel = g.titel; c.datum = g.datum; c.notizen = g.notizen; }
  else convCache.push({ id: g.id, titel: g.titel, datum: g.datum, notizen: g.notizen });
  const nP = detail.punkte.length, nA = detail.aufgaben.length;
  $("#gespraech-kopf").innerHTML = `
    <div>
      <h2>${esc(g.titel)}</h2>
      <div class="detail-meta">
        ${g.datum ? `<span class="m">${icon("calendar")} ${esc(fmtDate(g.datum))}</span>` : ""}
        <span class="m">${nP} ${nP === 1 ? "Punkt" : "Punkte"}</span>
        <span class="m">${nA} ${nA === 1 ? "Aufgabe" : "Aufgaben"}</span>
      </div>
      ${g.notizen ? `<p class="detail-note">${esc(g.notizen)}</p>` : ""}
    </div>
    <div class="detail-actions">
      <button class="icon-btn" type="button" title="Bearbeiten" onclick="editGespraech(${g.id})">${icon("edit")}</button>
      <button class="icon-btn danger" type="button" title="Löschen" onclick="delGespraech(${g.id})">${icon("trash")}</button>
    </div>`;
  $("#punkte-count").textContent = `${nP}`;
  $("#aufgaben-count").textContent = `${nA}`;
  $("#punkte-liste").innerHTML = nP
    ? detail.punkte.map((p, i) => punktCard(p, i)).join("")
    : empty("note", "Noch keine Punkte", "Ergänze unten einen Punkt oder übertrage ein Transkript.");
  $("#gespraech-aufgaben").innerHTML = nA
    ? detail.aufgaben.map(a => taskCard(a, { hideConv: true })).join("")
    : empty("check", "Keine Aufgaben", "Lege unten eine Aufgabe an oder übertrage ein Transkript.");
}
function punktCard(p, i) {
  const linkTarget = p.verknuepft_mit_gespraech_id
    ? `<span class="link" onclick="openGespraech(${p.verknuepft_mit_gespraech_id})">${esc(p.verknuepft_mit_thema)}</span>`
    : `<span>${esc(p.verknuepft_mit_thema || "")}</span>`;
  const link = p.verknuepft_mit
    ? `<div class="point-link">${icon("link")} Wieder besprochen – bezüglich: ${linkTarget}</div>` : "";
  return `<div class="point-card">
    <span class="point-num">${i + 1}</span>
    <div class="point-body">
      <div class="point-thema">${esc(p.thema)}</div>
      ${p.ergebnis ? `<div class="point-ergebnis">${esc(p.ergebnis)}</div>` : ""}
      ${link}
    </div>
    <div class="point-actions">
      <button class="icon-btn" type="button" title="Mit früherem Thema verknüpfen" onclick="suggestLink(${p.id})">${icon("link")}</button>
      <button class="icon-btn danger" type="button" title="Punkt löschen" onclick="delPunkt(${p.id})">${icon("trash")}</button>
    </div>
  </div>`;
}
async function delPunkt(id) {
  try {
    await jsonApi(`/api/punkte/${id}`, "DELETE");
    await loadDetail(curGid);
  } catch (e) { toast(e.message, "error"); }
}

// ---------- Punkt hinzufügen ----------
$("#form-punkt").addEventListener("submit", async e => {
  e.preventDefault();
  const thema = $("#pt-thema").value.trim();
  if (!thema) { toast("Bitte ein Thema eingeben.", "error"); $("#pt-thema").focus(); return; }
  try {
    const n = await jsonApi(`/api/gespraeche/${curGid}/punkte`, "POST", {
      thema, ergebnis: $("#pt-ergebnis").value.trim()
    });
    $("#pt-thema").value = ""; $("#pt-ergebnis").value = "";
    await loadDetail(curGid);
    toast("Punkt hinzugefügt");
    if (n.id) {
      const sim = await api(`/api/punkte/${n.id}/aehnliche`);
      if (sim.length) openLinkModal(n.id, sim);
    }
  } catch (err) { toast(err.message, "error"); }
});

// ---------- Verknüpfung ----------
async function suggestLink(pid) {
  try {
    const sim = await api(`/api/punkte/${pid}/aehnliche`);
    if (!sim.length) { toast("Kein früheres Thema gefunden."); return; }
    openLinkModal(pid, sim);
  } catch (e) { toast(e.message, "error"); }
}
function openLinkModal(pid, liste) {
  linkPid = pid;
  $("#link-list").innerHTML = liste.map(a => `
    <button class="link-option" type="button" onclick="bindLink(${a.id})">
      <strong>${esc(a.thema)}</strong>
      <small>${esc(a.gespraech_titel)}</small>
    </button>`).join("");
  openModal("#modal-link");
}
async function bindLink(zielId) {
  if (!linkPid || !detail) return;
  const p = detail.punkte.find(x => x.id === linkPid);
  if (!p) { closeModal("#modal-link"); return; }
  try {
    await jsonApi(`/api/punkte/${p.id}`, "PATCH", {
      thema: p.thema, ergebnis: p.ergebnis || "", verknuepft_mit: zielId
    });
    closeModal("#modal-link");
    linkPid = null;
    await loadDetail(curGid);
    toast("Thema verknüpft");
  } catch (e) { toast(e.message, "error"); }
}

// ---------- Aufgaben im Gespräch ----------
$("#form-aufgabe").addEventListener("submit", async e => {
  e.preventDefault();
  const beschr = $("#at-beschr").value.trim();
  if (!beschr) { toast("Bitte eine Beschreibung eingeben.", "error"); $("#at-beschr").focus(); return; }
  try {
    await jsonApi("/api/aufgaben", "POST", {
      beschreibung: beschr, gespraech_id: curGid, status: "offen",
      faellig_am: $("#at-frist").value, verantwortlich: $("#at-verant").value.trim()
    });
    $("#at-beschr").value = ""; $("#at-verant").value = ""; $("#at-frist").value = "";
    await loadDetail(curGid);
    toast("Aufgabe angelegt");
  } catch (err) { toast(err.message, "error"); }
});

// ---------- Sprachaufnahme (MediaRecorder) ----------
const rec = { mr: null, stream: null, chunks: [], blob: null, file: null, t0: 0, timer: null, mime: "", ext: "webm", starting: false };

function pickRecMime() {
  if (!window.MediaRecorder) return "";
  const cands = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/aac", "audio/ogg;codecs=opus"];
  return cands.find(t => MediaRecorder.isTypeSupported(t)) || "";
}
function recClock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
function setRecStatus(msg, kind = "") {
  const el = $("#rec-status");
  el.textContent = msg;
  el.className = "rec-status" + (kind ? " " + kind : "");
}
function setTransStatus(msg, kind = "") {
  const el = $("#trans-status");
  el.textContent = msg;
  el.className = "status-text" + (kind ? " " + kind : "");
}
function recUi(active) {
  const b = $("#btn-rec");
  b.classList.toggle("recording", active);
  b.setAttribute("aria-label", active ? "Aufnahme stoppen" : "Aufnahme starten");
  const st = $("#rec-status");
  st.classList.toggle("live", active);
  if (active) st.textContent = "Aufnahme läuft …";
}
async function startRecording() {
  if (rec.starting || rec.mr) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    setRecStatus("Sprachaufnahme nicht verfügbar (HTTPS und aktueller Browser nötig).", "error");
    return;
  }
  const mime = pickRecMime();
  if (!mime) { setRecStatus("Sprachaufnahme wird von diesem Browser nicht unterstützt.", "error"); return; }
  rec.starting = true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const mr = new MediaRecorder(stream, { mimeType: mime });
    rec.mr = mr; rec.stream = stream; rec.chunks = [];
    rec.mime = mr.mimeType || mime;
    rec.ext = rec.mime.includes("mp4") ? "m4a" : rec.mime.includes("ogg") ? "ogg" : "webm";
    mr.ondataavailable = e => { if (e.data && e.data.size) rec.chunks.push(e.data); };
    mr.onstop = () => {
      clearInterval(rec.timer);
      if (rec.stream) { rec.stream.getTracks().forEach(t => t.stop()); rec.stream = null; }
      rec.mr = null; rec.starting = false;
      recUi(false);
      if (!rec.chunks.length) { setRecStatus("Aufnahme war leer.", "error"); return; }
      rec.blob = new Blob(rec.chunks, { type: rec.mime });
      rec.file = `aufnahme-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.${rec.ext}`;
      rec.duration = Date.now() - rec.t0;
      const au = $("#rec-play");
      au.src = URL.createObjectURL(rec.blob); au.hidden = false;
      $("#rec-discard").hidden = false;
      setRecStatus(`Aufnahme bereit (${recClock(rec.duration)}) – wird transkribiert …`);
      transcribe(rec.blob, rec.file);
    };
    mr.start(1000);
    rec.t0 = Date.now();
    $("#rec-time").textContent = "0:00";
    rec.timer = setInterval(() => {
      if (rec.mr) $("#rec-time").textContent = recClock(Date.now() - rec.t0);
    }, 250);
    rec.starting = false;
    recUi(true);
  } catch (e) {
    rec.starting = false;
    recUi(false);
    let msg = "Mikrofonzugriff fehlgeschlagen: " + e.message;
    if (e.name === "NotAllowedError") msg = "Mikrofonzugriff verweigert – bitte in den Browser-Einstellungen für diese Seite erlauben.";
    else if (e.name === "NotFoundError") msg = "Kein Mikrofon gefunden.";
    else if (e.name === "SecurityError" || (location.protocol !== "https:" && location.hostname !== "localhost")) msg = "Sprachaufnahme benötigt eine HTTPS-Verbindung.";
    setRecStatus(msg, "error");
  }
}
function stopRecording() {
  if (rec.mr && rec.mr.state !== "inactive") { try { rec.mr.stop(); } catch (e) {} }
}
function cancelRecording() {
  clearInterval(rec.timer);
  if (rec.mr) { rec.mr.onstop = null; try { rec.mr.stop(); } catch (e) {} }
  if (rec.stream) { rec.stream.getTracks().forEach(t => t.stop()); rec.stream = null; }
  rec.mr = null; rec.chunks = []; rec.starting = false;
  recUi(false);
  setRecStatus("Tippen zum Aufnehmen", "");
}
function discardAudio() {
  if (rec.mr) cancelRecording();
  rec.blob = null; rec.file = null; rec.starting = false;
  const au = $("#rec-play");
  if (au) { au.pause(); au.hidden = true; au.removeAttribute("src"); }
  const fi = $("#audio");
  if (fi) fi.value = "";
  const d = $("#rec-discard");
  if (d) d.hidden = true;
  const tt = $("#trans-text");
  if (tt) tt.value = "";
  setTransStatus("", "");
  setRecStatus("Tippen zum Aufnehmen", "");
  const rt = $("#rec-time");
  if (rt) rt.textContent = "0:00";
}
function resetAudioUI() { discardAudio(); }
$("#btn-rec").addEventListener("click", () => { if (rec.mr) stopRecording(); else startRecording(); });
$("#rec-discard").addEventListener("click", discardAudio);

// ---------- Transkription & Strukturierung ----------
async function transcribe(blob, filename) {
  setTransStatus("Transkribiere … (kann einen Moment dauern)", "");
  const fd = new FormData();
  fd.append("aufnahme", blob, filename || "aufnahme.webm");
  try {
    const r = await fetch("/api/transkribieren", { method: "POST", body: fd });
    let j = {};
    try { j = await r.json(); } catch (e) {}
    if (!r.ok) throw new Error(j.detail || ("HTTP " + r.status));
    $("#trans-text").value = j.text || "";
    if (rec.blob && rec.duration) setRecStatus(`Aufnahme bereit (${recClock(rec.duration)})`);
    if (j.text) {
      const who = j.model || j.engine || "STT";
      setTransStatus(`Transkript fertig (${who}) – prüfen und ins Protokoll übertragen.`, "ok");
      toast("Transkript erstellt");
    } else {
      setTransStatus("Keine Sprache erkannt.", "");
    }
  } catch (e) {
    setTransStatus("Fehler: " + e.message, "error");
  }
}
$("#audio").addEventListener("change", e => {
  const f = e.target.files && e.target.files[0];
  if (!f) return;
  rec.blob = null; rec.file = null;
  const au = $("#rec-play");
  au.src = URL.createObjectURL(f); au.hidden = false;
  $("#rec-discard").hidden = false;
  setRecStatus(`Audiodatei: ${f.name}`);
  transcribe(f, f.name);
});
$("#btn-struktur").addEventListener("click", async () => {
  const t = $("#trans-text").value.trim();
  if (!t) { toast("Zuerst ein Transkript erstellen oder Text einfügen.", "error"); return; }
  const btn = $("#btn-struktur");
  const old = btn.innerHTML;
  btn.disabled = true; btn.textContent = "Strukturiere …";
  setTransStatus("Strukturiere Transkript …", "");
  try {
    const j = await jsonApi(`/api/gespraeche/${curGid}/strukturieren`, "POST", { text: t });
    const nP = (j.punkte || []).length, nA = (j.aufgaben || []).length;
    const msg = `${nP} ${nP === 1 ? "Punkt" : "Punkte"}, ${nA} ${nA === 1 ? "Aufgabe" : "Aufgaben"}`;
    setTransStatus(`Ins Protokoll übernommen: ${msg}.`, "ok");
    toast(`Übernommen: ${msg}`);
    await loadDetail(curGid);
  } catch (e) {
    setTransStatus("Fehler: " + e.message, "error");
    toast(e.message, "error");
  } finally {
    btn.disabled = false; btn.innerHTML = old;
  }
});

// ---------- Reload ----------
async function reload() {
  if (curView === "dashboard") await loadDashboard();
  else if (curView === "aufgaben") await loadAufgaben();
  else if (curView === "gespraeche") await loadGespraeche();
  else if (curView === "detail" && curGid) await loadDetail(curGid);
}

switchView("dashboard");
