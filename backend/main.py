# -*- coding: utf-8 -*-
"""Gesprächsprotokoll — fortlaufendes, strukturiertes Protokoll aus Audiodateien.

FastAPI + SQLite. Punkte mit Ergebnis + Themen-Verknüpfung, Aufgaben mit
Status/Frist/Gesprächszuordnung, Dashboard, Audio-Transkription (faster-whisper)
und optionale LLM-Strukturierung (OpenAI-kompatibel, via env) mit Heuristik-Fallback.
"""
import os, re, sqlite3, json, tempfile, shutil, threading, logging
from datetime import date, datetime
from pathlib import Path

from fastapi import FastAPI, File, UploadFile, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

logger = logging.getLogger("gespraechsprotokoll")

BASE = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.environ.get("DB_PATH", os.path.join(BASE, "gespraeche.db"))

# ---------- LLM (OpenAI-kompatibel, Standard: OpenRouter) ----------
LLM_BASE = os.environ.get("LLM_BASE_URL", "https://openrouter.ai/api/v1")
LLM_KEY = os.environ.get("LLM_API_KEY", "")
LLM_MODEL = os.environ.get("LLM_MODEL", "anthropic/claude-sonnet-5.5")
_lm_lock = threading.Lock()

# ---------- Speech-to-Text (OpenRouter; Fallback: lokales faster-whisper) ----------
STT_BASE = os.environ.get("STT_BASE_URL", "https://openrouter.ai/api/v1")
STT_KEY = os.environ.get("STT_API_KEY", "") or LLM_KEY
STT_MODEL = os.environ.get("STT_MODEL", "openai/gpt-transcribe")
STT_PROMPT = os.environ.get(
    "STT_PROMPT",
    "Deutsches Gesprächsprotokoll. Eigennamen, Orte, Firmen und Fachbegriffe korrekt schreiben; "
    "gesprochene Zahlen und Datumsangaben als Ziffern.",
)
STT_MAX_BYTES = 25 * 1024 * 1024  # multipart-Limit von OpenRouter


def get_db():
    db = sqlite3.connect(DB_PATH)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    return db


def init_db():
    with get_db() as db:
        db.executescript("""
        CREATE TABLE IF NOT EXISTS gespraeche(
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          titel TEXT NOT NULL,
          datum TEXT DEFAULT '',
          notizen TEXT DEFAULT '',
          created_at TEXT DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS punkte(
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          gespraech_id INTEGER NOT NULL REFERENCES gespraeche(id) ON DELETE CASCADE,
          thema TEXT NOT NULL,
          ergebnis TEXT DEFAULT '',
          reihenfolge INTEGER DEFAULT 0,
          verknuepft_mit INTEGER,
          created_at TEXT DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS aufgaben(
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          gespraech_id INTEGER NOT NULL REFERENCES gespraeche(id) ON DELETE CASCADE,
          punkt_id INTEGER REFERENCES punkte(id) ON DELETE SET NULL,
          beschreibung TEXT NOT NULL,
          status TEXT DEFAULT 'offen',
          faellig_am TEXT DEFAULT '',
          verantwortlich TEXT DEFAULT '',
          created_at TEXT DEFAULT (datetime('now'))
        );
        """)


app = FastAPI(title="Gesprächsprotokoll")


@app.middleware("http")
async def no_cache(request, call_next):
    response = await call_next(request)
    if request.url.path in ("/",) or request.url.path.endswith((".html", ".js", ".css")):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
        response.headers["Pragma"] = "no-cache"
    return response


# ---------- Pydantic-Schablonen ----------
class GespraechIn(BaseModel):
    titel: str
    datum: str = ""
    notizen: str = ""


class PunktIn(BaseModel):
    thema: str
    ergebnis: str = ""
    verknuepft_mit: int | None = None
    reihenfolge: int | None = None


class AufgabeIn(BaseModel):
    beschreibung: str
    gespraech_id: int
    punkt_id: int | None = None
    status: str = "offen"
    faellig_am: str = ""
    verantwortlich: str = ""


class AufgabePatch(BaseModel):
    beschreibung: str | None = None
    status: str | None = None
    faellig_am: str | None = None
    verantwortlich: str | None = None
    punkt_id: int | None = None


class StrukturInput(BaseModel):
    text: str


# ---------- Aufgabenstatus ----------
STATI = ("offen", "bearbeitung", "erledigt")


def _aufgabe_zeile(r):
    titel = r["gespraech_titel"] if ("gespraech_titel" in r.keys()) else ""
    return {"id": r["id"], "beschreibung": r["beschreibung"], "status": r["status"],
            "faellig_am": r["faellig_am"], "verantwortlich": r["verantwortlich"],
            "gespraech_id": r["gespraech_id"], "punkt_id": r["punkt_id"],
            "gespraech_titel": titel}


def _punkt_zeile(r):
    return {"id": r["id"], "gespraech_id": r["gespraech_id"], "thema": r["thema"],
            "ergebnis": r["ergebnis"], "reihenfolge": r["reihenfolge"],
            "verknuepft_mit": r["verknuepft_mit"]}


# ---------- API: Gespräche ----------
@app.get("/api/gespraeche")
def list_gespraeche():
    with get_db() as db:
        rows = db.execute("""
          SELECT g.*,
            (SELECT COUNT(*) FROM aufgaben a WHERE a.gespraech_id=g.id) AS anzahl_aufgaben,
            (SELECT COUNT(*) FROM aufgaben a WHERE a.gespraech_id=g.id AND a.status!='erledigt') AS offene_aufgaben,
            (SELECT COUNT(*) FROM punkte p WHERE p.gespraech_id=g.id) AS anzahl_punkte
          FROM gespraeche g ORDER BY COALESCE(g.datum,g.created_at) DESC, g.id DESC
        """).fetchall()
        return [dict(r) for r in rows]


@app.post("/api/gespraeche")
def create_gespraech(p: GespraechIn):
    if not p.titel.strip():
        raise HTTPException(400, "Titel fehlt")
    with get_db() as db:
        cur = db.execute("INSERT INTO gespraeche(titel,datum,notizen) VALUES(?,?,?)",
                         (p.titel.strip(), p.datum, p.notizen))
        return {"id": cur.lastrowid}


@app.get("/api/gespraeche/{gid}")
def get_gespraech(gid: int):
    with get_db() as db:
        g = db.execute("SELECT * FROM gespraeche WHERE id=?", (gid,)).fetchone()
        if not g:
            raise HTTPException(404, "Gespräch nicht gefunden")
        punkte = [dict(r) for r in db.execute(
            "SELECT * FROM punkte WHERE gespraech_id=? ORDER BY reihenfolge, id", (gid,))]
        aufgaben = [_aufgabe_zeile(r) for r in db.execute(
            "SELECT a.*, g.titel AS gespraech_titel FROM aufgaben a JOIN gespraeche g ON g.id=a.gespraech_id "
            "WHERE a.gespraech_id=? ORDER BY a.id", (gid,))]
        # verknüpfungsheil: thema + gespraech der verknüpften punkte
        alle = db.execute("SELECT id, thema, gespraech_id FROM punkte").fetchall()
        meta = {r["id"]: (r["thema"], r["gespraech_id"]) for r in alle}
        for p in punkte:
            thema, gid2 = meta.get(p["verknuepft_mit"], ("", ""))
            p["verknuepft_mit_thema"] = thema
            p["verknuepft_mit_gespraech_id"] = gid2
        return {"gespraech": dict(g), "punkte": punkte, "aufgaben": aufgaben}


@app.patch("/api/gespraeche/{gid}")
def update_gespraech(gid: int, p: GespraechIn):
    with get_db() as db:
        db.execute("UPDATE gespraeche SET titel=?, datum=?, notizen=? WHERE id=?",
                   (p.titel.strip(), p.datum, p.notizen, gid))
    return {"ok": True}


@app.delete("/api/gespraeche/{gid}")
def delete_gespraech(gid: int):
    with get_db() as db:
        db.execute("DELETE FROM gespraeche WHERE id=?", (gid,))
    return {"ok": True}


# ---------- API: Punkte ----------
@app.post("/api/gespraeche/{gid}/punkte")
def add_punkt(gid: int, p: PunktIn):
    if not p.thema.strip():
        raise HTTPException(400, "Thema fehlt")
    with get_db() as db:
        rng = p.reihenfolge if p.reihenfolge is not None else (
            db.execute("SELECT COALESCE(MAX(reihenfolge),-1)+1 FROM punkte WHERE gespraech_id=?", (gid,)).fetchone()[0])
        cur = db.execute("INSERT INTO punkte(gespraech_id,thema,ergebnis,reihenfolge,verknuepft_mit) VALUES(?,?,?,?,?)",
                         (gid, p.thema.strip(), p.ergebnis, rng, p.verknuepft_mit))
        return {"id": cur.lastrowid}


@app.patch("/api/punkte/{pid}")
def update_punkt(pid: int, p: PunktIn):
    with get_db() as db:
        db.execute("UPDATE punkte SET thema=?, ergebnis=?, verknuepft_mit=? WHERE id=?",
                   (p.thema.strip(), p.ergebnis, p.verknuepft_mit, pid))
    return {"ok": True}


@app.delete("/api/punkte/{pid}")
def delete_punkt(pid: int):
    with get_db() as db:
        db.execute("DELETE FROM punkte WHERE id=?", (pid,))
    return {"ok": True}


# ---------- API: Ähnliche Punkte (Verknüpfungsvorschlag) ----------
def _tokens(s: str):
    s = re.sub(r"[^a-zäöüß0-9 ]", " ", s.lower())
    return set(w for w in s.split() if len(w) > 2)


@app.get("/api/punkte/{pid}/aehnliche")
def aehnliche_punkte(pid: int, limit: int = 5):
    with get_db() as db:
        p = db.execute("SELECT * FROM punkte WHERE id=?", (pid,)).fetchone()
        if not p:
            return []
        tokens = _tokens(p["thema"])
        alle = db.execute("SELECT * FROM punkte WHERE id!=? ORDER BY id DESC LIMIT 300", (pid,)).fetchall()
        gesamt = {}
        for r in alle:
            hit = len(tokens & _tokens(r["thema"]))
            if hit:
                gesamt[r["id"]] = hit
        ids = [i for i, _ in sorted(gesamt.items(), key=lambda kv: -kv[1])[:limit]]
        out = []
        for i in ids:
            r = db.execute("SELECT p.*, g.titel AS gespraech_titel FROM punkte p JOIN gespraeche g "
                           "ON g.id=p.gespraech_id WHERE p.id=?", (i,)).fetchone()
            out.append({"id": r["id"], "thema": r["thema"], "gespraech_titel": r["gespraech_titel"],
                        "gespraech_id": r["gespraech_id"]})
        return out


# ---------- API: Aufgaben ----------
@app.get("/api/aufgaben")
def list_aufgaben(status: str = "", gespraech_id: int = 0):
    with get_db() as db:
        q = "SELECT a.*, g.titel AS gespraech_titel FROM aufgaben a JOIN gespraeche g ON g.id=a.gespraech_id WHERE 1=1"
        args = []
        if status:
            q += " AND a.status=?"
            args.append(status)
        if gespraech_id:
            q += " AND a.gespraech_id=?"
            args.append(gespraech_id)
        q += " ORDER BY CASE a.status WHEN 'offen' THEN 0 WHEN 'bearbeitung' THEN 1 ELSE 2 END, COALESCE(a.faellig_am,'9999'), a.id"
        return [_aufgabe_zeile(r) for r in db.execute(q, args)]


@app.post("/api/aufgaben")
def add_aufgabe(p: AufgabeIn):
    if not p.beschreibung.strip():
        raise HTTPException(400, "Beschreibung fehlt")
    if p.status not in STATI:
        raise HTTPException(400, "Ungültiger Status")
    with get_db() as db:
        cur = db.execute("INSERT INTO aufgaben(beschreibung,gespraech_id,punkt_id,status,faellig_am,verantwortlich) "
                         "VALUES(?,?,?,?,?,?)",
                         (p.beschreibung.strip(), p.gespraech_id, p.punkt_id, p.status, p.faellig_am, p.verantwortlich))
        return {"id": cur.lastrowid}


@app.patch("/api/aufgaben/{aid}")
def update_aufgabe(aid: int, p: AufgabePatch):
    fields, args = [], []
    if p.beschreibung is not None:
        fields.append("beschreibung=?"); args.append(p.beschreibung.strip())
    if p.status is not None:
        if p.status not in STATI:
            raise HTTPException(400, "Ungültiger Status")
        fields.append("status=?"); args.append(p.status)
    if p.faellig_am is not None:
        fields.append("faellig_am=?"); args.append(p.faellig_am)
    if p.verantwortlich is not None:
        fields.append("verantwortlich=?"); args.append(p.verantwortlich)
    if p.punkt_id is not None:
        fields.append("punkt_id=?"); args.append(p.punkt_id)
    if not fields:
        return {"ok": True}
    args.append(aid)
    with get_db() as db:
        db.execute(f"UPDATE aufgaben SET {', '.join(fields)} WHERE id=?", args)
    return {"ok": True}


@app.delete("/api/aufgaben/{aid}")
def delete_aufgabe(aid: int):
    with get_db() as db:
        db.execute("DELETE FROM aufgaben WHERE id=?", (aid,))
    return {"ok": True}


# ---------- Dashboard / Übersicht ----------
@app.get("/api/uebersicht")
def uebersicht():
    with get_db() as db:
        offen = [_aufgabe_zeile(r) for r in db.execute(
            "SELECT a.*, g.titel AS gespraech_titel FROM aufgaben a JOIN gespraeche g ON g.id=a.gespraech_id "
            "WHERE a.status IN ('offen','bearbeitung') "
            "ORDER BY CASE a.status WHEN 'offen' THEN 0 ELSE 1 END, COALESCE(a.faellig_am,'9999'), a.id")]
        zaehler = {k: db.execute("SELECT COUNT(*) FROM aufgaben WHERE status=?", (k,)).fetchone()[0] for k in STATI}
        gespraeche = [dict(r) for r in db.execute(
            "SELECT id,titel,datum FROM gespraeche ORDER BY COALESCE(datum,created_at) DESC, id DESC LIMIT 20")]
        return {"offene_aufgaben": offen, "zaehler": zaehler, "gespraeche": gespraeche}


# ---------- Transkription (OpenRouter STT, Fallback faster-whisper) ----------
_whisper = None
_whisper_model = os.environ.get("WHISPER_MODEL", "small")


def _load_whisper():
    global _whisper
    if _whisper is None:
        from faster_whisper import WhisperModel
        _whisper = WhisperModel(_whisper_model, device="cpu", compute_type="int8")
    return _whisper


def _stt_openrouter(inhalt: bytes, filename: str, mimetype: str):
    """OpenRouter /audio/transcriptions (OpenAI-kompatibel). None bei Fehler."""
    if not STT_KEY or not STT_MODEL or len(inhalt) > STT_MAX_BYTES:
        return None
    try:
        import requests
        r = requests.post(
            STT_BASE.rstrip("/") + "/audio/transcriptions",
            headers={"Authorization": f"Bearer {STT_KEY}"},
            files={"file": (filename, inhalt, mimetype or "application/octet-stream")},
            data={"model": STT_MODEL, "language": os.environ.get("WHISPER_LANG", "de"),
                  "response_format": "json", "prompt": STT_PROMPT},
            timeout=(10, 240),
        )
        if r.status_code >= 400:
            logger.warning("OpenRouter STT %s: %s", r.status_code, r.text[:300])
            return None
        return str(r.json().get("text") or "").strip()
    except Exception as e:
        logger.warning("OpenRouter STT fehlgeschlagen: %s", e)
        return None


def _stt_whisper(inhalt: bytes, filename: str):
    model = _load_whisper()
    tmp = tempfile.mktemp(suffix=os.path.splitext(filename)[1] or ".mp3")
    try:
        with open(tmp, "wb") as f:
            f.write(inhalt)
        segments, _ = model.transcribe(tmp, language=os.environ.get("WHISPER_LANG", "de"), vad_filter=True)
        return " ".join(s.text for s in segments).strip()
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


@app.post("/api/transkribieren")
def transkribieren(aufnahme: UploadFile = File(...)):
    inhalt = aufnahme.file.read()
    filename = aufnahme.filename or "aufnahme.webm"
    text = _stt_openrouter(inhalt, filename, aufnahme.content_type or "")
    if text is not None:
        return {"text": text, "engine": "openrouter", "model": STT_MODEL}
    try:
        text = _stt_whisper(inhalt, filename)
    except Exception as e:
        raise HTTPException(503, f"Transkription nicht verfügbar: {e}")
    return {"text": text, "engine": "whisper", "model": _whisper_model}


# ---------- Strukturierung (LLM, Fallback Heuristik) ----------
def _llm_struktur(text, gid):
    if not LLM_KEY:
        return None
    import urllib.request
    today = date.today().isoformat()
    with get_db() as db:
        g = db.execute("SELECT titel, datum FROM gespraeche WHERE id=?", (gid,)).fetchone()
        themen = [r["thema"] for r in db.execute(
            "SELECT thema FROM punkte WHERE gespraech_id=? ORDER BY id LIMIT 30", (gid,))]
    titel = g["titel"] if g else ""
    datum = (g["datum"] if g and g["datum"] else today)
    sys_prompt = (
        "Du bist ein erfahrener Protokollant für deutschsprachige Gespräche. "
        "Erstelle aus dem Transkript ein knappes, sachliches Protokoll.\n"
        f"Gespräch: „{titel}“ vom {datum}. Heutiges Datum: {today}.\n"
        "Regeln:\n"
        "1) Gesprächspunkte: fasse zusammenhängende Abschnitte zu einem Punkt zusammen. "
        "'thema' ist ein kurzer prägnanter Titel (max. 80 Zeichen), 'ergebnis' fasst Beschluss/Ergebnis "
        "in 1–3 vollständigen Sätzen zusammen.\n"
        "2) Erfinde nichts und ergänze keine Fakten. Unklares vorsichtig formulieren.\n"
        "3) Aufgaben nur übernehmen, wenn sie im Transkript vereinbart wurden. "
        "'beschreibung' beginnt mit einem Verb; 'verantwortlich' = genannte Person(en) oder ''; "
        "'faellig_am' = Datum als JJJJ-MM-TT (relative Angaben wie 'nächste Woche' vom heutigen Datum ableiten) oder ''; "
        "'punkt' = 0-basierter Index des zugehörigen Gesprächspunkts oder null.\n"
        "4) Antworte ausschließlich mit gültigem JSON, ohne Markdown, in genau dieser Struktur: "
        '{"punkte":[{"thema":"…","ergebnis":"…"}],'
        '"aufgaben":[{"beschreibung":"…","verantwortlich":"","faellig_am":"","punkt":null}]}'
    )
    if themen:
        sys_prompt += "\nBereits vorhandene Themen in diesem Gespräch (nicht doppeln): " + "; ".join(themen[:20])
    body = json.dumps({
        "model": LLM_MODEL,
        "messages": [{"role": "system", "content": sys_prompt}, {"role": "user", "content": text[:60000]}],
        "temperature": 0.2,
    }).encode()
    headers = {"Content-Type": "application/json", "Authorization": f"Bearer {LLM_KEY}"}
    if "openrouter.ai" in LLM_BASE:
        headers.update({"HTTP-Referer": "https://protokoll.guido-esser.de", "X-Title": "Gesprächsprotokoll"})
    req = urllib.request.Request(LLM_BASE.rstrip("/") + "/chat/completions", data=body, headers=headers)
    with urllib.request.urlopen(req, timeout=90) as r:
        data = json.loads(r.read().decode())
    content = data["choices"][0]["message"]["content"]
    m = re.search(r"\{.*\}", content, re.S)
    return json.loads(m.group(0)) if m else {"punkte": [], "aufgaben": []}


def _heuristic_struktur(text, gid):
    punkte, aufgaben = [], []
    blocks = [b.strip() for b in re.split(r"\n\s*\n", text) if b.strip()]
    if not blocks:
        blocks = [text.strip()]
    for b in blocks[:40]:
        lines = [l for l in b.splitlines() if l.strip()]
        thema = lines[0][:120] if lines else b[:120]
        ergebnis = " ".join(lines[1:])[:600]
        punkte.append({"thema": thema, "ergebnis": ergebnis})
        for l in lines:
            low = l.lower()
            if re.search(r"(aufgabe|to ?do|nicht vergessen|ich übernehme|ich schau|melde mich|kläre|wartet)", low):
                beschr = re.sub(r"^(aufgabe[:\s-]*|todo[:\s-]*|to ?do[:\s-]*|nicht vergessen[:\s-]*)", "", l.strip(), flags=re.I)
                aufgaben.append({"beschreibung": beschr[:300], "verantwortlich": "", "faellig_am": ""})
    return {"punkte": punkte, "aufgaben": aufgaben}


@app.post("/api/gespraeche/{gid}/strukturieren")
def strukturieren(gid: int, p: StrukturInput):
    if not p.text.strip():
        raise HTTPException(400, "Text fehlt")
    try:
        erg = _llm_struktur(p.text, gid)
    except Exception as e:
        logger.warning("LLM-Strukturierung fehlgeschlagen: %s", e)
        erg = None
    if not erg:
        erg = _heuristic_struktur(p.text, gid)
    # persistieren
    out = {"punkte": [], "aufgaben": [], "engine": "llm" if LLM_KEY else "heuristik"}
    punkt_ids = []
    with get_db() as db:
        for pt in erg.get("punkte", []):
            if isinstance(pt, dict) and pt.get("thema"):
                cur = db.execute("INSERT INTO punkte(gespraech_id,thema,ergebnis) VALUES(?,?,?)",
                                 (gid, str(pt["thema"])[:300], str(pt.get("ergebnis", ""))[:1000]))
                punkt_ids.append(cur.lastrowid)
                out["punkte"].append({"id": cur.lastrowid, "thema": pt["thema"]})
        for at in erg.get("aufgaben", []):
            if isinstance(at, dict) and at.get("beschreibung"):
                pid = None
                idx = at.get("punkt")
                if isinstance(idx, int) and 0 <= idx < len(punkt_ids):
                    pid = punkt_ids[idx]
                cur = db.execute("INSERT INTO aufgaben(beschreibung,gespraech_id,punkt_id,status,faellig_am,verantwortlich) "
                                 "VALUES(?,?,?,?,?,?)",
                                 (str(at["beschreibung"])[:500], gid, pid, "offen",
                                  str(at.get("faellig_am") or "")[:10], str(at.get("verantwortlich") or "")[:120]))
                out["aufgaben"].append({"id": cur.lastrowid, "beschreibung": at["beschreibung"]})
    return out


@app.get("/api/health")
def health():
    return {"status": "ok"}


# ---------- Frontend ----------
FRONT = os.path.join(os.path.dirname(BASE), "frontend")
init_db()
app.mount("/", StaticFiles(directory=FRONT, html=True), name="frontend")
