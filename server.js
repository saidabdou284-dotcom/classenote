const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const ExcelJS = require('exceljs');
const { Readable } = require('stream');
const db = require('./db');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

app.use(express.json());
app.use(session({
    secret: process.env.SECRET || 'change-me-en-production',
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, maxAge: 7 * 24 * 3600 * 1000 }
}));
app.use(express.static('public'));

const auth = (req, res, next) =>
    req.session.tid ? next() : res.status(401).json({ error: 'Non connecté' });

const s = v => (v === undefined || v === null ? '' : String(v).trim());
const bool = v => (v ? 1 : 0);
const num = v => Number(v) || 0;

const ownModule = (req, mid) =>
    db.prepare('SELECT * FROM modules WHERE id=? AND teacher_id=?').get(Number(mid), req.session.tid);

const ownStudent = (req, id) =>
    db.prepare(`SELECT st.* FROM students st JOIN modules m ON m.id=st.module_id
              WHERE st.id=? AND m.teacher_id=?`).get(Number(id), req.session.tid);

// ---------- Comptes ----------
app.post('/api/register', (req, res) => {
    const { nom, prenom, grade, email, password } = req.body;
    if (!s(nom) || !s(prenom) || !s(email) || s(password).length < 6)
        return res.status(400).json({ error: 'Champs invalides (mot de passe: 6 caractères min)' });
    if (db.prepare('SELECT id FROM teachers WHERE email=?').get(s(email).toLowerCase()))
        return res.status(400).json({ error: 'Email déjà utilisé' });
    const hash = bcrypt.hashSync(password, 10);
    const r = db.prepare('INSERT INTO teachers(nom,prenom,grade,email,password_hash) VALUES(?,?,?,?,?)')
        .run(s(nom), s(prenom), s(grade), s(email).toLowerCase(), hash);
    req.session.tid = Number(r.lastInsertRowid);
    res.json({ ok: true });
});

app.post('/api/login', (req, res) => {
    const t = db.prepare('SELECT * FROM teachers WHERE email=?').get(s(req.body.email).toLowerCase());
    if (!t || !bcrypt.compareSync(s(req.body.password), t.password_hash))
        return res.status(401).json({ error: 'Email ou mot de passe incorrect' });
    req.session.tid = t.id;
    res.json({ ok: true });
});

app.post('/api/logout', (req, res) => req.session.destroy(() => res.json({ ok: true })));

app.get('/api/me', auth, (req, res) => {
    res.json(db.prepare('SELECT id,nom,prenom,grade,email FROM teachers WHERE id=?').get(req.session.tid));
});

app.put('/api/me', auth, (req, res) => {
    const { nom, prenom, grade, email, password } = req.body;
    if (!s(nom) || !s(prenom) || !s(email)) return res.status(400).json({ error: 'Champs invalides' });
    const other = db.prepare('SELECT id FROM teachers WHERE email=? AND id<>?')
        .get(s(email).toLowerCase(), req.session.tid);
    if (other) return res.status(400).json({ error: 'Email déjà utilisé' });
    db.prepare('UPDATE teachers SET nom=?,prenom=?,grade=?,email=? WHERE id=?')
        .run(s(nom), s(prenom), s(grade), s(email).toLowerCase(), req.session.tid);
    if (s(password)) {
        if (s(password).length < 6) return res.status(400).json({ error: 'Mot de passe trop court' });
        db.prepare('UPDATE teachers SET password_hash=? WHERE id=?')
            .run(bcrypt.hashSync(password, 10), req.session.tid);
    }
    res.json({ ok: true });
});

// ---------- Modules ----------
app.get('/api/modules', auth, (req, res) => {
    res.json(db.prepare('SELECT * FROM modules WHERE teacher_id=? ORDER BY id DESC').all(req.session.tid));
});

const moduleValues = b => [s(b.code), s(b.title), s(b.level), s(b.year),
bool(b.has_cours), bool(b.has_td), bool(b.has_tp),
num(b.coef_cours), num(b.coef_td), num(b.coef_tp)];

app.post('/api/modules', auth, (req, res) => {
    if (!s(req.body.code) || !s(req.body.title))
        return res.status(400).json({ error: 'Code et intitulé obligatoires' });
    const r = db.prepare(`INSERT INTO modules(teacher_id,code,title,level,year,has_cours,has_td,has_tp,coef_cours,coef_td,coef_tp)
                        VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(req.session.tid, ...moduleValues(req.body));
    res.json({ id: Number(r.lastInsertRowid) });
});

app.put('/api/modules/:id', auth, (req, res) => {
    if (!ownModule(req, req.params.id)) return res.status(404).json({ error: 'Module introuvable' });
    db.prepare(`UPDATE modules SET code=?,title=?,level=?,year=?,has_cours=?,has_td=?,has_tp=?,
              coef_cours=?,coef_td=?,coef_tp=? WHERE id=?`).run(...moduleValues(req.body), Number(req.params.id));
    res.json({ ok: true });
});

app.delete('/api/modules/:id', auth, (req, res) => {
    if (!ownModule(req, req.params.id)) return res.status(404).json({ error: 'Module introuvable' });
    db.prepare('DELETE FROM modules WHERE id=?').run(Number(req.params.id));
    res.json({ ok: true });
});

// ---------- Étudiants ----------
app.get('/api/modules/:mid/students', auth, (req, res) => {
    if (!ownModule(req, req.params.mid)) return res.status(404).json({ error: 'Module introuvable' });
    const q = `%${s(req.query.q)}%`;
    const g = s(req.query.groupe);
    const rows = db.prepare(`SELECT * FROM students WHERE module_id=?
      AND (matricule LIKE ? OR nom LIKE ? OR prenom LIKE ?)
      AND (?='' OR groupe=?) ORDER BY groupe, nom, prenom`)
        .all(Number(req.params.mid), q, q, q, g, g);
    const groupes = db.prepare(`SELECT DISTINCT groupe FROM students WHERE module_id=? AND groupe<>'' ORDER BY groupe`)
        .all(Number(req.params.mid)).map(x => x.groupe);
    res.json({ students: rows, groupes });
});

app.post('/api/modules/:mid/students', auth, (req, res) => {
    if (!ownModule(req, req.params.mid)) return res.status(404).json({ error: 'Module introuvable' });
    const b = req.body;
    if (!s(b.matricule) || !s(b.nom) || !s(b.prenom))
        return res.status(400).json({ error: 'Matricule, nom et prénom obligatoires' });
    try {
        db.prepare('INSERT INTO students(module_id,matricule,nom,prenom,groupe,email) VALUES(?,?,?,?,?,?)')
            .run(Number(req.params.mid), s(b.matricule), s(b.nom), s(b.prenom), s(b.groupe), s(b.email));
        res.json({ ok: true });
    } catch (e) {
        res.status(400).json({ error: 'Ce matricule existe déjà dans ce module' });
    }
});

app.put('/api/students/:id', auth, (req, res) => {
    if (!ownStudent(req, req.params.id)) return res.status(404).json({ error: 'Étudiant introuvable' });
    const b = req.body;
    if (!s(b.matricule) || !s(b.nom) || !s(b.prenom))
        return res.status(400).json({ error: 'Matricule, nom et prénom obligatoires' });
    try {
        db.prepare('UPDATE students SET matricule=?,nom=?,prenom=?,groupe=?,email=? WHERE id=?')
            .run(s(b.matricule), s(b.nom), s(b.prenom), s(b.groupe), s(b.email), Number(req.params.id));
        res.json({ ok: true });
    } catch (e) {
        res.status(400).json({ error: 'Ce matricule existe déjà dans ce module' });
    }
});

app.delete('/api/students/:id', auth, (req, res) => {
    if (!ownStudent(req, req.params.id)) return res.status(404).json({ error: 'Étudiant introuvable' });
    db.prepare('DELETE FROM students WHERE id=?').run(Number(req.params.id));
    res.json({ ok: true });
});

// Import Excel / CSV : colonnes matricule, nom, prenom, groupe, email
app.post('/api/modules/:mid/import', auth, upload.single('file'), async (req, res) => {
    if (!ownModule(req, req.params.mid)) return res.status(404).json({ error: 'Module introuvable' });
    if (!req.file) return res.status(400).json({ error: 'Aucun fichier' });
    try {
        const wb = new ExcelJS.Workbook();
        const isCsv = /\.csv$/i.test(req.file.originalname);
        if (isCsv) await wb.csv.read(Readable.from(req.file.buffer));
        else await wb.xlsx.load(req.file.buffer);
        const ws = wb.worksheets[0];
        if (!ws) return res.status(400).json({ error: 'Fichier vide' });

        const norm = v => s(v && v.text !== undefined ? v.text : v).toLowerCase()
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        const headers = {};
        ws.getRow(1).eachCell((c, i) => { headers[norm(c.value)] = i; });
        if (!headers.matricule || !headers.nom || !headers.prenom)
            return res.status(400).json({ error: 'Colonnes requises: matricule, nom, prenom (+ groupe, email)' });

        const get = (row, k) => {
            const v = headers[k] ? row.getCell(headers[k]).value : '';
            return s(v && v.text !== undefined ? v.text : v);
        };
        const ins = db.prepare(`INSERT INTO students(module_id,matricule,nom,prenom,groupe,email) VALUES(?,?,?,?,?,?)
      ON CONFLICT(module_id,matricule) DO UPDATE SET nom=excluded.nom,prenom=excluded.prenom,
      groupe=excluded.groupe,email=excluded.email`);
        let count = 0;
        ws.eachRow((row, n) => {
            if (n === 1) return;
            const m = get(row, 'matricule'), nom = get(row, 'nom'), prenom = get(row, 'prenom');
            if (!m || !nom || !prenom) return;
            ins.run(Number(req.params.mid), m, nom, prenom, get(row, 'groupe'), get(row, 'email'));
            count++;
        });
        res.json({ imported: count });
    } catch (e) {
        console.error(e);
        res.status(400).json({ error: 'Fichier illisible' });
    }
});
// ---------- Séances ----------
const escH = v => String(v ?? '').replace(/[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const ownSeance = (req, id) =>
    db.prepare(`SELECT se.* FROM seances se JOIN modules m ON m.id=se.module_id
              WHERE se.id=? AND m.teacher_id=?`).get(Number(id), req.session.tid);

const seanceStudents = se => se.groupe
    ? db.prepare('SELECT * FROM students WHERE module_id=? AND groupe=? ORDER BY nom, prenom').all(se.module_id, se.groupe)
    : db.prepare('SELECT * FROM students WHERE module_id=? ORDER BY groupe, nom, prenom').all(se.module_id);

app.get('/api/modules/:mid/seances', auth, (req, res) => {
    if (!ownModule(req, req.params.mid)) return res.status(404).json({ error: 'Module introuvable' });
    res.json(db.prepare('SELECT * FROM seances WHERE module_id=? ORDER BY date DESC, id DESC')
        .all(Number(req.params.mid)));
});

app.post('/api/modules/:mid/seances', auth, (req, res) => {
    const m = ownModule(req, req.params.mid);
    if (!m) return res.status(404).json({ error: 'Module introuvable' });
    const { date, type, groupe, title } = req.body;
    const flag = { Cours: 'has_cours', TD: 'has_td', TP: 'has_tp' }[type];
    if (!s(date) || !flag) return res.status(400).json({ error: 'Date et type obligatoires' });
    if (!m[flag]) return res.status(400).json({ error: `Ce module ne comporte pas de ${type}` });
    const r = db.prepare('INSERT INTO seances(module_id,date,type,groupe,title) VALUES(?,?,?,?,?)')
        .run(m.id, s(date), type, s(groupe), s(title));
    res.json({ id: Number(r.lastInsertRowid) });
});

app.delete('/api/seances/:id', auth, (req, res) => {
    if (!ownSeance(req, req.params.id)) return res.status(404).json({ error: 'Séance introuvable' });
    db.prepare('DELETE FROM seances WHERE id=?').run(Number(req.params.id));
    res.json({ ok: true });
});

// Appel : liste des étudiants + statut (P = présent, A = absent)
app.get('/api/seances/:id/appel', auth, (req, res) => {
    const se = ownSeance(req, req.params.id);
    if (!se) return res.status(404).json({ error: 'Séance introuvable' });
    const saved = {};
    db.prepare('SELECT student_id,status FROM presences WHERE seance_id=?').all(se.id)
        .forEach(p => { saved[p.student_id] = p.status; });
    const students = seanceStudents(se).map(st => ({ ...st, status: saved[st.id] || 'P' }));
    res.json({ seance: se, students });
});

app.put('/api/seances/:id/appel', auth, (req, res) => {
    const se = ownSeance(req, req.params.id);
    if (!se) return res.status(404).json({ error: 'Séance introuvable' });
    const ids = new Set(seanceStudents(se).map(x => x.id));
    const ins = db.prepare(`INSERT INTO presences(seance_id,student_id,status) VALUES(?,?,?)
    ON CONFLICT(seance_id,student_id) DO UPDATE SET status=excluded.status`);
    db.exec('BEGIN');
    try {
        for (const p of req.body.presences || []) {
            if (ids.has(Number(p.student_id)))
                ins.run(se.id, Number(p.student_id), p.status === 'A' ? 'A' : 'P');
        }
        db.exec('COMMIT');
        res.json({ ok: true });
    } catch (e) {
        db.exec('ROLLBACK');
        res.status(500).json({ error: 'Erreur d\'enregistrement' });
    }
});

// Fiche de présence vierge (page imprimable)
app.get('/fiche/:id', auth, (req, res) => {
    const se = ownSeance(req, req.params.id);
    if (!se) return res.status(404).send('Séance introuvable');
    const m = db.prepare('SELECT * FROM modules WHERE id=?').get(se.module_id);
    const t = db.prepare('SELECT nom,prenom,grade FROM teachers WHERE id=?').get(req.session.tid);
    const rows = seanceStudents(se).map((st, i) => `<tr>
    <td>${i + 1}</td><td>${escH(st.matricule)}</td><td>${escH(st.nom)}</td>
    <td>${escH(st.prenom)}</td><td class="sig"></td></tr>`).join('');
    res.send(`<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8">
<title>Fiche de présence</title>
<style>
  body { font-family: Arial, sans-serif; margin: 20px; color: #000; }
  h1 { text-align: center; font-size: 20px; margin: 0 0 14px; }
  .info { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 20px; margin-bottom: 14px; font-size: 14px; }
  table { width: 100%; border-collapse: collapse; font-size: 14px; }
  th, td { border: 1px solid #000; padding: 6px 8px; text-align: left; }
  td.sig { width: 28%; height: 30px; }
  th:first-child, td:first-child { width: 36px; text-align: center; }
  button { padding: 8px 14px; margin-bottom: 12px; font-size: 14px; }
  @media print { button { display: none; } }
</style></head><body>
<button onclick="window.print()">Imprimer</button>
<h1>FICHE DE PRÉSENCE</h1>
<div class="info">
  <div><b>Module :</b> ${escH(m.code)} - ${escH(m.title)}</div>
  <div><b>Enseignant :</b> ${escH(t.grade)} ${escH(t.nom)} ${escH(t.prenom)}</div>
  <div><b>Date :</b> ${escH(se.date)}</div>
  <div><b>Type :</b> ${escH(se.type)}</div>
  <div><b>Groupe :</b> ${escH(se.groupe || 'Tous')}</div>
  <div><b>Intitulé :</b> ${escH(se.title)}</div>
</div>
<table>
  <tr><th>N°</th><th>Matricule</th><th>Nom</th><th>Prénom</th><th>Signature</th></tr>
  ${rows}
</table></body></html>`);
});// ---------- Justificatifs ----------
const UPLOAD_DIR = path.join(__dirname, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const ALLOWED_EXT = ['.jpg', '.jpeg', '.png', '.pdf'];
const uploadJ = multer({
    storage: multer.diskStorage({
        destination: UPLOAD_DIR,
        filename: (req, file, cb) =>
            cb(null, crypto.randomBytes(16).toString('hex') + path.extname(file.originalname).toLowerCase())
    }),
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (req, file, cb) =>
        ALLOWED_EXT.includes(path.extname(file.originalname).toLowerCase())
            ? cb(null, true)
            : cb(new Error('Fichier non autorisé (JPG, PNG ou PDF seulement)'))
});
const rmFile = name => name && fs.unlink(path.join(UPLOAD_DIR, name), () => { });

app.get('/api/seances/:id/absents', auth, (req, res) => {
    const se = ownSeance(req, req.params.id);
    if (!se) return res.status(404).json({ error: 'Séance introuvable' });
    res.json(db.prepare(`SELECT st.id AS student_id, st.matricule, st.nom, st.prenom, j.id AS jid, j.motif
    FROM presences p JOIN students st ON st.id=p.student_id
    LEFT JOIN justificatifs j ON j.seance_id=p.seance_id AND j.student_id=p.student_id
    WHERE p.seance_id=? AND p.status='A' ORDER BY st.nom, st.prenom`).all(se.id));
});

app.post('/api/seances/:id/justificatifs', auth, uploadJ.single('file'), (req, res) => {
    const fail = (code, msg) => { rmFile(req.file?.filename); return res.status(code).json({ error: msg }); };
    const se = ownSeance(req, req.params.id);
    if (!se) return fail(404, 'Séance introuvable');
    const sid = Number(req.body.student_id);
    const motif = s(req.body.motif);
    if (!req.file || !motif) return fail(400, 'Fichier et motif obligatoires');
    const absent = db.prepare("SELECT 1 FROM presences WHERE seance_id=? AND student_id=? AND status='A'").get(se.id, sid);
    if (!absent) return fail(400, 'Cet étudiant n\'est pas marqué absent');
    const old = db.prepare('SELECT filename FROM justificatifs WHERE seance_id=? AND student_id=?').get(se.id, sid);
    db.prepare(`INSERT INTO justificatifs(seance_id,student_id,motif,filename,original_name) VALUES(?,?,?,?,?)
    ON CONFLICT(seance_id,student_id) DO UPDATE SET motif=excluded.motif,
    filename=excluded.filename, original_name=excluded.original_name`)
        .run(se.id, sid, motif, req.file.filename, req.file.originalname);
    if (old) rmFile(old.filename);
    res.json({ ok: true });
});

// ---------- Photo de la fiche remplie ----------
app.post('/api/seances/:id/photo', auth, uploadJ.single('file'), (req, res) => {
    const fail = (code, msg) => { rmFile(req.file?.filename); return res.status(code).json({ error: msg }); };
    const se = ownSeance(req, req.params.id);
    if (!se) return fail(404, 'Séance introuvable');
    if (!req.file || !/\.(jpe?g|png)$/i.test(req.file.filename)) return fail(400, 'Photo JPG ou PNG obligatoire');
    db.prepare('UPDATE seances SET photo=? WHERE id=?').run(req.file.filename, se.id);
    rmFile(se.photo);
    res.json({ ok: true });
});

app.get('/api/seances/:id/photo', auth, (req, res) => {
    const se = ownSeance(req, req.params.id);
    if (!se || !se.photo) return res.status(404).json({ error: 'Aucune photo' });
    res.set('X-Content-Type-Options', 'nosniff');
    res.sendFile(path.join(UPLOAD_DIR, se.photo));
});

const ownJustif = (req, id) =>
    db.prepare(`SELECT j.* FROM justificatifs j JOIN seances se ON se.id=j.seance_id
              JOIN modules m ON m.id=se.module_id WHERE j.id=? AND m.teacher_id=?`)
        .get(Number(id), req.session.tid);

app.get('/api/justificatifs/:id/file', auth, (req, res) => {
    const j = ownJustif(req, req.params.id);
    if (!j) return res.status(404).json({ error: 'Introuvable' });
    res.set('X-Content-Type-Options', 'nosniff');
    res.sendFile(path.join(UPLOAD_DIR, j.filename));
});

app.delete('/api/justificatifs/:id', auth, (req, res) => {
    const j = ownJustif(req, req.params.id);
    if (!j) return res.status(404).json({ error: 'Introuvable' });
    db.prepare('DELETE FROM justificatifs WHERE id=?').run(j.id);
    rmFile(j.filename);
    res.json({ ok: true });
});

// ---------- Notes ----------
// Types de notes autorisés : TD / TP (si le module les comporte) + Examen
const noteTypes = m => [m.has_td && 'TD', m.has_tp && 'TP', 'Examen'].filter(Boolean);

app.get('/api/modules/:mid/notes', auth, (req, res) => {
    const m = ownModule(req, req.params.mid);
    if (!m) return res.status(404).json({ error: 'Module introuvable' });
    const g = s(req.query.groupe);
    const students = db.prepare(`SELECT * FROM students WHERE module_id=? AND (?='' OR groupe=?)
                               ORDER BY groupe, nom, prenom`).all(m.id, g, g);
    const notes = {};
    db.prepare('SELECT student_id,type,value FROM notes WHERE module_id=?').all(m.id)
        .forEach(n => { (notes[n.student_id] ||= {})[n.type] = n.value; });
    res.json({ module: m, students: students.map(st => ({ ...st, notes: notes[st.id] || {} })) });
});

app.put('/api/modules/:mid/notes', auth, (req, res) => {
    const m = ownModule(req, req.params.mid);
    if (!m) return res.status(404).json({ error: 'Module introuvable' });
    const types = noteTypes(m);
    const ids = new Set(db.prepare('SELECT id FROM students WHERE module_id=?').all(m.id).map(x => x.id));
    const items = req.body.notes || [];
    const empty = v => v === null || v === undefined || v === '';

    for (const n of items) {
        if (!ids.has(Number(n.student_id)) || !types.includes(n.type))
            return res.status(400).json({ error: 'Données invalides' });
        if (!empty(n.value)) {
            const v = Number(n.value);
            if (!Number.isFinite(v) || v < 0 || v > 20)
                return res.status(400).json({ error: 'Note hors de l\'intervalle 0-20' });
        }
    }

    const up = db.prepare(`INSERT INTO notes(module_id,student_id,type,value) VALUES(?,?,?,?)
    ON CONFLICT(module_id,student_id,type) DO UPDATE SET value=excluded.value`);
    const del = db.prepare('DELETE FROM notes WHERE module_id=? AND student_id=? AND type=?');
    db.exec('BEGIN');
    try {
        for (const n of items) {
            if (empty(n.value)) del.run(m.id, Number(n.student_id), n.type);
            else up.run(m.id, Number(n.student_id), n.type, Number(n.value));
        }
        db.exec('COMMIT');
        res.json({ ok: true });
    } catch (e) {
        db.exec('ROLLBACK');
        res.status(500).json({ error: 'Erreur d\'enregistrement' });
    }
});
require('./bilan')(app, { db, auth, ownModule });
// Gestion des erreurs (ex: mauvais type de fichier, fichier trop gros)
app.use((err, req, res, next) => {
    res.status(400).json({ error: err.message || 'Erreur' });
});
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`ClassNote: http://localhost:${PORT}`));
