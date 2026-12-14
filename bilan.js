const ExcelJS = require('exceljs');

// Routes du bilan et de l'export Excel.
// Utilisation dans server.js : require('./bilan')(app, { db, auth, ownModule });
module.exports = function (app, { db, auth, ownModule }) {
    const s = v => (v === undefined || v === null ? '' : String(v).trim());
    const num = (v, def) => (s(v) === '' || !Number.isFinite(Number(v)) ? def : Number(v));

    // Moyenne pondérée : TD x coef TD + TP x coef TP + Examen x coef Cours
    function average(m, notes) {
        const w = { TD: m.has_td ? m.coef_td : 0, TP: m.has_tp ? m.coef_tp : 0, Examen: m.coef_cours };
        let sum = 0, tot = 0;
        for (const t of Object.keys(w)) {
            if (!(w[t] > 0)) continue;
            const v = notes[t];
            if (v === undefined || v === null) return null;
            sum += v * w[t];
            tot += w[t];
        }
        return tot ? sum / tot : null;
    }

    function buildBilan(req, m) {
        const groupe = s(req.query.groupe);
        const seuil = num(req.query.seuil, 10);
        const maxAbs = num(req.query.max, 3);

        const teacher = db.prepare('SELECT nom,prenom,grade FROM teachers WHERE id=?').get(req.session.tid);
        const students = db.prepare(`SELECT * FROM students WHERE module_id=? AND (?='' OR groupe=?)
                                 ORDER BY groupe, nom, prenom`).all(m.id, groupe, groupe);
        const seances = db.prepare('SELECT * FROM seances WHERE module_id=? ORDER BY date, id').all(m.id);

        const notes = {};
        db.prepare('SELECT student_id,type,value FROM notes WHERE module_id=?').all(m.id)
            .forEach(n => { (notes[n.student_id] ||= {})[n.type] = n.value; });

        const abs = {};
        db.prepare(`SELECT p.student_id, COUNT(*) AS total,
                SUM(CASE WHEN j.id IS NOT NULL THEN 1 ELSE 0 END) AS just
                FROM presences p JOIN seances se ON se.id=p.seance_id
                LEFT JOIN justificatifs j ON j.seance_id=p.seance_id AND j.student_id=p.student_id
                WHERE se.module_id=? AND p.status='A' GROUP BY p.student_id`).all(m.id)
            .forEach(a => { abs[a.student_id] = { total: a.total, just: a.just }; });

        const cols = [m.has_td && 'TD', m.has_tp && 'TP', 'Examen'].filter(Boolean);

        const rows = students.map(st => {
            const n = notes[st.id] || {};
            const a = abs[st.id] || { total: 0, just: 0 };
            const avg = average(m, n);
            const absNJ = a.total - a.just;
            let decision;
            if (absNJ > maxAbs) decision = 'Exclu';
            else if (avg === null) decision = 'Incomplet';
            else decision = avg >= seuil ? 'Admis' : 'Ajourné';
            return {
                ...st,
                notes: n,
                seances: seances.filter(se => !se.groupe || se.groupe === st.groupe).length,
                abs_just: a.just,
                abs_nj: absNJ,
                moyenne: avg === null ? null : Math.round(avg * 100) / 100,
                decision
            };
        });
        return { teacher, groupe, seuil, maxAbs, cols, rows, seances };
    }

    app.get('/api/modules/:mid/bilan', auth, (req, res) => {
        const m = ownModule(req, req.params.mid);
        if (!m) return res.status(404).json({ error: 'Module introuvable' });
        const b = buildBilan(req, m);
        res.json({ cols: b.cols, rows: b.rows, seuil: b.seuil, max: b.maxAbs, nb_seances: b.seances.length });
    });

    // ---------- Export Excel ----------
    app.get('/api/modules/:mid/export.xlsx', auth, async (req, res) => {
        const m = ownModule(req, req.params.mid);
        if (!m) return res.status(404).json({ error: 'Module introuvable' });
        try {
            const b = buildBilan(req, m);
            const teacherName = `${s(b.teacher.grade)} ${s(b.teacher.nom)} ${s(b.teacher.prenom)}`.trim();
            const wb = new ExcelJS.Workbook();
            wb.creator = teacherName;

            // En-tête commun : titre, module, enseignant (nom de l'enseignant sur chaque feuille)
            const titleBlock = (ws, title) => {
                ws.addRow([title]).font = { bold: true, size: 14 };
                ws.addRow(['Module', `${m.code} - ${m.title}`]);
                ws.addRow(['Enseignant', teacherName]);
                ws.addRow(['Niveau / Année', `${s(m.level)} / ${s(m.year)}`]);
                ws.addRow(['Groupe', b.groupe || 'Tous']);
                ws.addRow([]);
            };
            const styleHeader = row => {
                row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
                row.eachCell(c => {
                    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3A68' } };
                    c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
                });
            };
            const widths = (ws, list) => list.forEach((w, i) => { ws.getColumn(i + 1).width = w; });

            // Feuille 1 : bilan
            const ws1 = wb.addWorksheet('Bilan');
            titleBlock(ws1, 'BILAN DU MODULE');
            const hdr1 = ['Matricule', 'Nom', 'Prénom', 'Groupe', 'Séances', 'Abs. justifiées',
                'Abs. non justifiées', ...b.cols, 'Moyenne', 'Décision'];
            styleHeader(ws1.addRow(hdr1));
            b.rows.forEach(r => ws1.addRow([
                r.matricule, r.nom, r.prenom, r.groupe, r.seances, r.abs_just, r.abs_nj,
                ...b.cols.map(c => r.notes[c] ?? ''), r.moyenne ?? '', r.decision
            ]));
            widths(ws1, [16, 20, 20, 10, 10, 14, 16, ...b.cols.map(() => 10), 10, 12]);
            ws1.addRow([]);
            ws1.addRow([`Décision : Exclu si absences non justifiées > ${b.maxAbs} ; Admis si moyenne >= ${b.seuil}.`]);

            // Feuille 2 : fiche de présence récapitulative
            const pres = db.prepare(`SELECT p.seance_id, p.student_id, p.status FROM presences p
        JOIN seances se ON se.id=p.seance_id WHERE se.module_id=?`).all(m.id);
            const justs = db.prepare(`SELECT j.seance_id, j.student_id, j.motif, j.original_name FROM justificatifs j
        JOIN seances se ON se.id=j.seance_id WHERE se.module_id=?`).all(m.id);
            const status = {}, justMap = {}, called = new Set();
            pres.forEach(p => { status[`${p.seance_id}:${p.student_id}`] = p.status; called.add(p.seance_id); });
            justs.forEach(j => { justMap[`${j.seance_id}:${j.student_id}`] = j; });

            const ws2 = wb.addWorksheet('Fiche de présence');
            titleBlock(ws2, 'FICHE DE PRÉSENCE RÉCAPITULATIVE');
            const hdr2 = ['Matricule', 'Nom', 'Prénom', 'Groupe',
                ...b.seances.map(se => `${se.date} ${se.type}${se.groupe ? ' ' + se.groupe : ''}`),
                'Total absences'];
            styleHeader(ws2.addRow(hdr2));
            b.rows.forEach(r => {
                let total = 0;
                const cells = b.seances.map(se => {
                    if ((se.groupe && se.groupe !== r.groupe) || !called.has(se.id)) return '';
                    const k = `${se.id}:${r.id}`;
                    if (status[k] === 'A') { total++; return justMap[k] ? 'J' : 'A'; }
                    return 'P';
                });
                ws2.addRow([r.matricule, r.nom, r.prenom, r.groupe, ...cells, total]);
            });
            widths(ws2, [16, 20, 20, 10, ...b.seances.map(() => 14), 14]);
            ws2.addRow([]);
            ws2.addRow(['P = présent, A = absent non justifié, J = absent justifié, vide = non concerné ou appel non fait']);

            // Feuille 3 : liste des absences avec justificatifs
            const ws3 = wb.addWorksheet('Absences');
            titleBlock(ws3, 'LISTE DES ABSENCES');
            styleHeader(ws3.addRow(['Date', 'Type', 'Matricule', 'Nom', 'Prénom', 'Groupe', 'Justifiée', 'Motif', 'Fichier']));
            const byStudent = {};
            b.rows.forEach(r => { byStudent[r.id] = r; });
            b.seances.forEach(se => {
                b.rows.forEach(r => {
                    const k = `${se.id}:${r.id}`;
                    if (status[k] !== 'A') return;
                    const j = justMap[k];
                    ws3.addRow([se.date, se.type, r.matricule, r.nom, r.prenom, r.groupe,
                    j ? 'Oui' : 'Non', j ? j.motif : '', j ? j.original_name : '']);
                });
            });
            widths(ws3, [12, 10, 16, 20, 20, 10, 10, 30, 28]);

            const safe = s(m.code).replace(/[^A-Za-z0-9_-]/g, '_') || 'module';
            res.set({
                'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                'Content-Disposition': `attachment; filename="ClassNote_${safe}.xlsx"`
            });
            await wb.xlsx.write(res);
            res.end();
        } catch (e) {
            console.error(e);
            if (!res.headersSent) res.status(500).json({ error: 'Erreur lors de la création du fichier Excel' });
        }
    });
};
