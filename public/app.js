const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let modules = [];
let currentModule = Number(localStorage.getItem('moduleId')) || null;

async function api(url, opt = {}) {
    if (opt.body && !(opt.body instanceof FormData)) {
        opt.headers = { 'Content-Type': 'application/json' };
        opt.body = JSON.stringify(opt.body);
    }
    const r = await fetch(url, opt);
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'Erreur');
    return d;
}

function flash(text, ok = true) {
    const m = $('#msg');
    m.textContent = text;
    m.className = 'msg ' + (ok ? 'ok' : 'err');
    setTimeout(() => (m.textContent = ''), 3500);
}

const formData = f => Object.fromEntries(new FormData(f));
const modData = f => {
    const d = formData(f);
    ['has_cours', 'has_td', 'has_tp'].forEach(k => (d[k] = f[k].checked));
    return d;
};

// ---------- Auth ----------
function authTab(login) {
    $('#loginForm').hidden = !login;
    $('#registerForm').hidden = login;
    $('#tabLogin').classList.toggle('active', login);
    $('#tabRegister').classList.toggle('active', !login);
    $('#authMsg').textContent = '';
}
$('#tabLogin').onclick = () => authTab(true);
$('#tabRegister').onclick = () => authTab(false);

async function authSubmit(e, url) {
    e.preventDefault();
    try {
        await api(url, { method: 'POST', body: formData(e.target) });
        await start();
    } catch (err) {
        $('#authMsg').textContent = err.message;
        $('#authMsg').className = 'msg err';
    }
}
$('#loginForm').onsubmit = e => authSubmit(e, '/api/login');
$('#registerForm').onsubmit = e => authSubmit(e, '/api/register');

$('#logout').onclick = async () => {
    await api('/api/logout', { method: 'POST' });
    location.reload();
};

// ---------- Navigation ----------
$('#nav').onclick = e => {
    const tab = e.target.dataset.tab;
    if (!tab) return;
    document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('active', b === e.target));
    ['modules', 'students', 'seances', 'notes', 'bilan', 'profile'].forEach(t => ($('#tab-' + t).hidden = t !== tab));
    if (tab === 'students') loadStudents();
    if (tab === 'seances') loadSeances();
    if (tab === 'notes') loadNotes();
    if (tab === 'bilan') loadBilan();
};

// ---------- Profil ----------
async function loadProfile() {
    const me = await api('/api/me');
    const f = $('#profileForm');
    ['nom', 'prenom', 'grade', 'email'].forEach(k => (f[k].value = me[k] || ''));
    f.password.value = '';
}
$('#profileForm').onsubmit = async e => {
    e.preventDefault();
    try { await api('/api/me', { method: 'PUT', body: formData(e.target) }); flash('Profil mis à jour'); loadProfile(); }
    catch (err) { flash(err.message, false); }
};

// ---------- Modules ----------
async function loadModules() {
    modules = await api('/api/modules');
    if (!modules.find(m => m.id === currentModule)) currentModule = modules[0]?.id || null;
    localStorage.setItem('moduleId', currentModule || '');
    const sel = $('#moduleSelect');
    sel.innerHTML = modules.length
        ? modules.map(m => `<option value="${m.id}" ${m.id === currentModule ? 'selected' : ''}>${esc(m.code)} - ${esc(m.title)}</option>`).join('')
        : '<option value="">Aucun module</option>';
    $('#modulesTable').innerHTML =
        '<tr><th>Code</th><th>Intitulé</th><th>Niveau</th><th>Année</th><th>Types (coef)</th><th></th></tr>' +
        modules.map(m => {
            const t = [m.has_cours && `Cours (${m.coef_cours})`, m.has_td && `TD (${m.coef_td})`, m.has_tp && `TP (${m.coef_tp})`]
                .filter(Boolean).join(', ');
            return `<tr><td>${esc(m.code)}</td><td>${esc(m.title)}</td><td>${esc(m.level)}</td><td>${esc(m.year)}</td><td>${esc(t)}</td>
        <td><button data-edit="${m.id}">Modifier</button><button class="danger" data-del="${m.id}">Supprimer</button></td></tr>`;
        }).join('');
}

$('#moduleSelect').onchange = e => {
    currentModule = Number(e.target.value) || null;
    localStorage.setItem('moduleId', currentModule || '');
    loadStudents();
    loadSeances();
    loadNotes();
    loadBilan();
};

function resetModuleForm() {
    $('#moduleForm').reset();
    $('#moduleForm').id.value = '';
    $('#moduleFormTitle').textContent = 'Nouveau module';
    $('#moduleCancel').hidden = true;
}
$('#moduleCancel').onclick = resetModuleForm;

$('#moduleForm').onsubmit = async e => {
    e.preventDefault();
    const d = modData(e.target);
    try {
        if (d.id) await api('/api/modules/' + d.id, { method: 'PUT', body: d });
        else await api('/api/modules', { method: 'POST', body: d });
        resetModuleForm();
        await loadModules();
        flash('Module enregistré');
    } catch (err) { flash(err.message, false); }
};

$('#modulesTable').onclick = async e => {
    const f = $('#moduleForm');
    if (e.target.dataset.edit) {
        const m = modules.find(x => x.id == e.target.dataset.edit);
        ['id', 'code', 'title', 'level', 'year', 'coef_cours', 'coef_td', 'coef_tp'].forEach(k => (f[k].value = m[k] ?? ''));
        ['has_cours', 'has_td', 'has_tp'].forEach(k => (f[k].checked = !!m[k]));
        $('#moduleFormTitle').textContent = 'Modifier le module';
        $('#moduleCancel').hidden = false;
        scrollTo(0, 0);
    }
    if (e.target.dataset.del && confirm('Supprimer ce module et ses étudiants ?')) {
        try { await api('/api/modules/' + e.target.dataset.del, { method: 'DELETE' }); await loadModules(); flash('Module supprimé'); }
        catch (err) { flash(err.message, false); }
    }
};

// ---------- Étudiants ----------
let students = [];
async function loadStudents() {
    if (!currentModule) {
        $('#studentsTable').innerHTML = '<tr><td>Crée d\'abord un module.</td></tr>';
        $('#count').textContent = '';
        return;
    }
    const q = encodeURIComponent($('#search').value);
    const g = encodeURIComponent($('#groupFilter').value);
    const d = await api(`/api/modules/${currentModule}/students?q=${q}&groupe=${g}`);
    students = d.students;
    const cur = $('#groupFilter').value;
    $('#groupFilter').innerHTML = '<option value="">Tous les groupes</option>' +
        d.groupes.map(x => `<option ${x === cur ? 'selected' : ''}>${esc(x)}</option>`).join('');
    $('#count').textContent = students.length + ' étudiant(s)';
    $('#studentsTable').innerHTML =
        '<tr><th>Matricule</th><th>Nom</th><th>Prénom</th><th>Groupe</th><th>Email</th><th></th></tr>' +
        students.map(s => `<tr><td>${esc(s.matricule)}</td><td>${esc(s.nom)}</td><td>${esc(s.prenom)}</td>
      <td>${esc(s.groupe)}</td><td>${esc(s.email)}</td>
      <td><button data-edit="${s.id}">Modifier</button><button class="danger" data-del="${s.id}">Supprimer</button></td></tr>`).join('');
}
$('#search').oninput = loadStudents;
$('#groupFilter').onchange = loadStudents;

function resetStudentForm() {
    $('#studentForm').reset();
    $('#studentForm').id.value = '';
    $('#studentFormTitle').textContent = 'Ajouter un étudiant';
    $('#studentCancel').hidden = true;
}
$('#studentCancel').onclick = resetStudentForm;

$('#studentForm').onsubmit = async e => {
    e.preventDefault();
    if (!currentModule) return flash('Choisis un module', false);
    const d = formData(e.target);
    try {
        if (d.id) await api('/api/students/' + d.id, { method: 'PUT', body: d });
        else await api(`/api/modules/${currentModule}/students`, { method: 'POST', body: d });
        resetStudentForm();
        await loadStudents();
        flash('Étudiant enregistré');
    } catch (err) { flash(err.message, false); }
};

$('#studentsTable').onclick = async e => {
    if (e.target.dataset.edit) {
        const s = students.find(x => x.id == e.target.dataset.edit);
        const f = $('#studentForm');
        ['id', 'matricule', 'nom', 'prenom', 'groupe', 'email'].forEach(k => (f[k].value = s[k] ?? ''));
        $('#studentFormTitle').textContent = 'Modifier un étudiant';
        $('#studentCancel').hidden = false;
        scrollTo(0, 0);
    }
    if (e.target.dataset.del && confirm('Supprimer cet étudiant ?')) {
        try { await api('/api/students/' + e.target.dataset.del, { method: 'DELETE' }); await loadStudents(); flash('Étudiant supprimé'); }
        catch (err) { flash(err.message, false); }
    }
};

$('#importBtn').onclick = async () => {
    const file = $('#importFile').files[0];
    if (!currentModule) return flash('Choisis un module', false);
    if (!file) return flash('Choisis un fichier', false);
    const fd = new FormData();
    fd.append('file', file);
    try {
        const d = await api(`/api/modules/${currentModule}/import`, { method: 'POST', body: fd });
        $('#importFile').value = '';
        await loadStudents();
        flash(d.imported + ' étudiant(s) importé(s)');
    } catch (err) { flash(err.message, false); }
};

// ---------- Séances ----------
let currentSeance = null;

async function loadSeances() {
    $('#appelCard').hidden = true;
    const box = $('#seancesTable');
    const m = modules.find(x => x.id === currentModule);
    if (!m) { box.innerHTML = '<tr><td>Crée d\'abord un module.</td></tr>'; return; }

    const types = [m.has_cours && 'Cours', m.has_td && 'TD', m.has_tp && 'TP'].filter(Boolean);
    $('#seanceType').innerHTML = types.length
        ? types.map(t => `<option>${t}</option>`).join('')
        : '<option value="">Module sans Cours/TD/TP</option>';

    const g = await api(`/api/modules/${m.id}/students`);
    $('#seanceGroupe').innerHTML = '<option value="">Tous les groupes</option>' +
        g.groupes.map(x => `<option>${esc(x)}</option>`).join('');
    if (!$('#seanceDate').value) $('#seanceDate').value = new Date().toISOString().slice(0, 10);

    const rows = await api(`/api/modules/${m.id}/seances`);
    box.innerHTML = '<tr><th>Date</th><th>Type</th><th>Groupe</th><th>Intitulé</th><th></th></tr>' +
        rows.map(r => `<tr><td>${esc(r.date)}</td><td>${esc(r.type)}</td><td>${esc(r.groupe || 'Tous')}</td>
      <td>${esc(r.title)}</td>
      <td><a class="btn" href="/fiche/${r.id}" target="_blank">Fiche</a>
      <button data-appel="${r.id}">Appel</button>
      <button class="danger" data-del="${r.id}">Supprimer</button></td></tr>`).join('');
}

$('#seanceForm').onsubmit = async e => {
    e.preventDefault();
    if (!currentModule) return flash('Choisis un module', false);
    try {
        await api(`/api/modules/${currentModule}/seances`, { method: 'POST', body: formData(e.target) });
        await loadSeances();
        flash('Séance créée');
    } catch (err) { flash(err.message, false); }
};

$('#seancesTable').onclick = async e => {
    if (e.target.dataset.appel) openAppel(e.target.dataset.appel);
    if (e.target.dataset.del && confirm('Supprimer cette séance ?')) {
        try { await api('/api/seances/' + e.target.dataset.del, { method: 'DELETE' }); await loadSeances(); flash('Séance supprimée'); }
        catch (err) { flash(err.message, false); }
    }
};

async function openAppel(id) {
    try {
        const d = await api(`/api/seances/${id}/appel`);
        currentSeance = id;
        $('#appelTitle').textContent =
            `Appel - ${d.seance.type} du ${d.seance.date} (${d.seance.groupe || 'Tous les groupes'})`;
        $('#appelTable').innerHTML =
            '<tr><th>Présent</th><th>Matricule</th><th>Nom</th><th>Prénom</th><th>Groupe</th></tr>' +
            d.students.map(s => `<tr><td><input type="checkbox" data-sid="${s.id}" ${s.status === 'P' ? 'checked' : ''}></td>
        <td>${esc(s.matricule)}</td><td>${esc(s.nom)}</td><td>${esc(s.prenom)}</td><td>${esc(s.groupe)}</td></tr>`).join('');
        updateAppelCount();
        $('#photoFile').value = '';
        $('#photoStatus').textContent = '';
        showPhotoLink(d.seance);
        $('#appelCard').hidden = false;
        $('#appelCard').scrollIntoView();
        loadAbsents();
    } catch (err) { flash(err.message, false); }
}

function updateAppelCount() {
    const all = document.querySelectorAll('#appelTable input[data-sid]');
    const p = [...all].filter(c => c.checked).length;
    $('#appelCount').textContent = `${p} présent(s), ${all.length - p} absent(s)`;
}
$('#appelTable').onchange = updateAppelCount;

// ---------- Photo de la fiche : lecture automatique (OCR) ----------
// Met en minuscules, enlève les accents et la ponctuation pour comparer les textes
const norm = t => ' ' + String(t || '').toLowerCase().normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ') + ' ';

function loadTesseract() {
    if (window.Tesseract) return Promise.resolve();
    return new Promise((ok, ko) => {
        const sc = document.createElement('script');
        sc.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
        sc.onload = ok;
        sc.onerror = () => ko(new Error('Lecture impossible : connexion internet nécessaire'));
        document.head.appendChild(sc);
    });
}

function showPhotoLink(se) {
    $('#photoLink').hidden = !se.photo;
    $('#photoLink').href = `/api/seances/${se.id}/photo`;
}

// Agrandit l'image, la met en niveaux de gris et renforce le contraste (aide à lire l'écriture manuscrite)
async function prepImage(file) {
    const bmp = await createImageBitmap(file);
    const k = Math.min(2.5, 2200 / bmp.width);
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k);
    c.height = Math.round(bmp.height * k);
    const x = c.getContext('2d');
    x.drawImage(bmp, 0, 0, c.width, c.height);
    const im = x.getImageData(0, 0, c.width, c.height), p = im.data;
    let lo = 255, hi = 0;
    for (let i = 0; i < p.length; i += 4) {
        const g = p[i] * .3 + p[i + 1] * .59 + p[i + 2] * .11;
        p[i] = g; if (g < lo) lo = g; if (g > hi) hi = g;
    }
    const r = Math.max(1, hi - lo);
    for (let i = 0; i < p.length; i += 4) {
        const g = Math.max(0, Math.min(255, (p[i] - lo) * 255 / r));
        p[i] = p[i + 1] = p[i + 2] = g;
    }
    x.putImageData(im, 0, 0);
    return c;
}

// Distance de Levenshtein = nombre d'erreurs entre deux textes
function lev(a, b) {
    const m = [...Array(b.length + 1).keys()];
    for (let i = 1; i <= a.length; i++) {
        let prev = m[0]; m[0] = i;
        for (let j = 1; j <= b.length; j++) {
            const t = m[j];
            m[j] = Math.min(m[j] + 1, m[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
            prev = t;
        }
    }
    return m[b.length];
}
// Distance entre une suite de chiffres lue et un matricule (même si la suite lue est plus longue)
function distRun(d, mat) {
    if (d.length < mat.length - 2) return 99;
    if (d.length <= mat.length) return lev(d, mat);
    let best = 99;
    for (let i = 0; i + mat.length <= d.length; i++) best = Math.min(best, lev(d.slice(i, i + mat.length), mat));
    return best;
}

$('#photoRead').onclick = async () => {
    const f = $('#photoFile').files[0];
    if (!f) return flash("Choisis d'abord la photo de la fiche", false);
    const st = $('#photoStatus');
    try {
        st.textContent = 'Lecture en cours… (environ 1 minute)';
        await loadTesseract();
        const img = await prepImage(f);
        const worker = await Tesseract.createWorker('fra');
        // Passe 1 : texte normal (pour les noms) ; passe 2 : chiffres seulement (pour les matricules)
        const t1 = (await worker.recognize(img)).data.text;
        await worker.setParameters({ tessedit_char_whitelist: '0123456789 ', tessedit_pageseg_mode: '6' });
        const t2 = (await worker.recognize(img)).data.text;
        await worker.terminate();

        const text = norm(t1);
        const runs = [...(t1 + '\n' + t2).matchAll(/\d[\d ]{5,}\d/g)].map(m => m[0].replace(/ /g, ''));
        const rows = [...document.querySelectorAll('#appelTable tr')].map(tr => {
            const cb = tr.querySelector('input[data-sid]');
            if (!cb) return null;
            const [mat, nom, prenom] = [1, 2, 3].map(i => tr.children[i].textContent.trim());
            return { cb, mat, nom, prenom, ok: false };
        }).filter(Boolean);

        // 1) chaque suite de chiffres lue est rattachée au matricule le plus proche (2 erreurs max)
        for (const d of runs) {
            let best = null, bd = 99, tie = false;
            for (const r of rows) {
                const x = distRun(d, r.mat);
                if (x < bd) { bd = x; best = r; tie = false; } else if (x === bd) tie = true;
            }
            if (best && bd <= 2 && !tie) best.ok = true;
        }
        // 2) ou bien le nom et le premier mot du prénom sont lus
        for (const r of rows) {
            const first = norm(r.prenom).trim().split(' ')[0];
            if (norm(r.nom).trim() && text.includes(norm(r.nom)) && first && text.includes(' ' + first + ' ')) r.ok = true;
        }
        rows.forEach(r => { r.cb.checked = r.ok; });
        updateAppelCount();
        const found = rows.filter(r => r.ok).length;
        st.textContent = `${found} présent(s) détecté(s) sur ${rows.length}. Vérifie et corrige si besoin, puis clique sur « Enregistrer l'appel ».`;
    } catch (err) {
        st.textContent = '';
        flash(err.message, false);
    }
};

$('#appelSave').onclick = async () => {
    const presences = [...document.querySelectorAll('#appelTable input[data-sid]')]
        .map(c => ({ student_id: Number(c.dataset.sid), status: c.checked ? 'P' : 'A' }));
    try {
        await api(`/api/seances/${currentSeance}/appel`, { method: 'PUT', body: { presences } });
        const ph = $('#photoFile').files[0];
        if (ph) {
            const fd = new FormData();
            fd.append('file', ph);
            await api(`/api/seances/${currentSeance}/photo`, { method: 'POST', body: fd });
            $('#photoFile').value = '';
            showPhotoLink({ id: currentSeance, photo: true });
        }
        flash('Appel enregistré');
        loadAbsents();
    } catch (err) { flash(err.message, false); }
};

// ---------- Justificatifs ----------
async function loadAbsents() {
    try {
        const rows = await api(`/api/seances/${currentSeance}/absents`);
        $('#absTable').innerHTML = rows.length
            ? '<tr><th>Étudiant</th><th>État</th><th>Motif</th><th>Fichier</th><th></th></tr>' +
            rows.map(r => r.jid
                ? `<tr><td>${esc(r.nom)} ${esc(r.prenom)} (${esc(r.matricule)})</td><td>Justifiée</td>
             <td>${esc(r.motif)}</td>
             <td><a class="btn" href="/api/justificatifs/${r.jid}/file" target="_blank">Voir</a></td>
             <td><button class="danger" data-jdel="${r.jid}">Retirer</button></td></tr>`
                : `<tr data-sid="${r.student_id}"><td>${esc(r.nom)} ${esc(r.prenom)} (${esc(r.matricule)})</td>
             <td>Non justifiée</td>
             <td><input class="motif" placeholder="Motif"></td>
             <td><input type="file" class="jfile" accept="image/*,.pdf"></td>
             <td><button data-jadd="1">Joindre</button></td></tr>`).join('')
            : '<tr><td>Aucun absent enregistré pour cette séance.</td></tr>';
    } catch (err) { flash(err.message, false); }
}

$('#absTable').onclick = async e => {
    if (e.target.dataset.jadd) {
        const row = e.target.closest('tr');
        const motif = row.querySelector('.motif').value.trim();
        const file = row.querySelector('.jfile').files[0];
        if (!motif || !file) return flash('Motif et fichier obligatoires', false);
        const fd = new FormData();
        fd.append('student_id', row.dataset.sid);
        fd.append('motif', motif);
        fd.append('file', file);
        try {
            await api(`/api/seances/${currentSeance}/justificatifs`, { method: 'POST', body: fd });
            flash('Justificatif ajouté');
            loadAbsents();
        } catch (err) { flash(err.message, false); }
    }
    if (e.target.dataset.jdel && confirm('Retirer ce justificatif ?')) {
        try {
            await api('/api/justificatifs/' + e.target.dataset.jdel, { method: 'DELETE' });
            loadAbsents();
        } catch (err) { flash(err.message, false); }
    }
};

// ---------- Notes ----------
// Examen utilise le coefficient "Cours" du module
const noteWeights = m => ({ TD: m.has_td ? m.coef_td : 0, TP: m.has_tp ? m.coef_tp : 0, Examen: m.coef_cours });

function computeAvg(m, notes) {
    const w = noteWeights(m);
    let sum = 0, tot = 0;
    for (const t of Object.keys(w)) {
        if (!(w[t] > 0)) continue;
        const v = notes[t];
        if (v === undefined || v === null || v === '') return null;
        sum += Number(v) * w[t];
        tot += w[t];
    }
    return tot ? sum / tot : null;
}

let notesCols = [];
let notesMod = null;

async function loadNotes() {
    const m = modules.find(x => x.id === currentModule);
    if (!m) { $('#notesTable').innerHTML = '<tr><td>Crée d\'abord un module.</td></tr>'; return; }
    try {
        const g = await api(`/api/modules/${m.id}/students`);
        const cur = $('#notesGroup').value;
        $('#notesGroup').innerHTML = '<option value="">Tous les groupes</option>' +
            g.groupes.map(x => `<option ${x === cur ? 'selected' : ''}>${esc(x)}</option>`).join('');
        const d = await api(`/api/modules/${m.id}/notes?groupe=${encodeURIComponent($('#notesGroup').value)}`);
        notesMod = d.module;
        notesCols = [d.module.has_td && 'TD', d.module.has_tp && 'TP', 'Examen'].filter(Boolean);
        $('#notesInfo').textContent =
            `Moyenne = (TD x ${d.module.coef_td} + TP x ${d.module.coef_tp} + Examen x ${d.module.coef_cours}) / somme des coefficients (Examen = coef Cours). Notes de 0 à 20.`;
        $('#notesTable').innerHTML =
            '<tr><th>Matricule</th><th>Étudiant</th><th>Groupe</th>' + notesCols.map(c => `<th>${c}</th>`).join('') + '<th>Moyenne</th></tr>' +
            d.students.map(s => {
                const avg = computeAvg(d.module, s.notes);
                return `<tr data-sid="${s.id}"><td>${esc(s.matricule)}</td><td>${esc(s.nom)} ${esc(s.prenom)}</td><td>${esc(s.groupe)}</td>` +
                    notesCols.map(c => `<td><input type="number" min="0" max="20" step="0.25" data-type="${c}" value="${s.notes[c] ?? ''}"></td>`).join('') +
                    `<td class="moy"><b>${avg === null ? '-' : avg.toFixed(2)}</b></td></tr>`;
            }).join('');
    } catch (err) { flash(err.message, false); }
}

$('#notesGroup').onchange = loadNotes;

$('#notesTable').oninput = e => {
    if (e.target.tagName !== 'INPUT') return;
    const v = e.target.value;
    e.target.classList.toggle('bad', v !== '' && (Number(v) < 0 || Number(v) > 20));
    const row = e.target.closest('tr');
    const notes = {};
    row.querySelectorAll('input').forEach(i => { notes[i.dataset.type] = i.value; });
    const avg = computeAvg(notesMod, notes);
    row.querySelector('.moy').innerHTML = `<b>${avg === null || avg < 0 || avg > 20 ? '-' : avg.toFixed(2)}</b>`;
};

$('#notesSave').onclick = async () => {
    if (!currentModule) return flash('Choisis un module', false);
    const inputs = [...document.querySelectorAll('#notesTable input[data-type]')];
    if (inputs.some(i => i.value !== '' && (Number(i.value) < 0 || Number(i.value) > 20)))
        return flash('Note hors de l\'intervalle 0-20 : refusée', false);
    const notes = inputs.map(i => ({
        student_id: Number(i.closest('tr').dataset.sid), type: i.dataset.type, value: i.value
    }));
    try {
        await api(`/api/modules/${currentModule}/notes`, { method: 'PUT', body: { notes } });
        flash('Notes enregistrées');
        loadNotes();
    } catch (err) { flash(err.message, false); }
};

// ---------- Bilan ----------
const decClass = { 'Admis': 'dec-ok', 'Ajourné': 'dec-ko', 'Exclu': 'dec-ko', 'Incomplet': 'dec-warn' };

const bilanQuery = () =>
    `groupe=${encodeURIComponent($('#bilanGroup').value)}` +
    `&seuil=${encodeURIComponent($('#bilanSeuil').value)}` +
    `&max=${encodeURIComponent($('#bilanMax').value)}`;

async function loadBilan() {
    const m = modules.find(x => x.id === currentModule);
    if (!m) { $('#bilanTable').innerHTML = '<tr><td>Crée d\'abord un module.</td></tr>'; return; }
    try {
        const g = await api(`/api/modules/${m.id}/students`);
        const cur = $('#bilanGroup').value;
        $('#bilanGroup').innerHTML = '<option value="">Tous les groupes</option>' +
            g.groupes.map(x => `<option ${x === cur ? 'selected' : ''}>${esc(x)}</option>`).join('');
        const d = await api(`/api/modules/${m.id}/bilan?${bilanQuery()}`);
        $('#bilanInfo').textContent =
            `${d.rows.length} étudiant(s), ${d.nb_seances} séance(s). Exclu si absences non justifiées > ${d.max} ; Admis si moyenne >= ${d.seuil}.`;
        $('#bilanTable').innerHTML =
            '<tr><th>Matricule</th><th>Étudiant</th><th>Groupe</th><th>Abs. justifiées</th><th>Abs. non justifiées</th>' +
            d.cols.map(c => `<th>${c}</th>`).join('') + '<th>Moyenne</th><th>Décision</th></tr>' +
            d.rows.map(r => `<tr><td>${esc(r.matricule)}</td><td>${esc(r.nom)} ${esc(r.prenom)}</td><td>${esc(r.groupe)}</td>
        <td>${r.abs_just}</td><td>${r.abs_nj}</td>` +
                d.cols.map(c => `<td>${r.notes[c] ?? '-'}</td>`).join('') +
                `<td><b>${r.moyenne === null ? '-' : r.moyenne.toFixed(2)}</b></td>
        <td class="${decClass[r.decision] || ''}">${esc(r.decision)}</td></tr>`).join('');
    } catch (err) { flash(err.message, false); }
}

$('#bilanGroup').onchange = loadBilan;
$('#bilanSeuil').onchange = loadBilan;
$('#bilanMax').onchange = loadBilan;

$('#bilanExport').onclick = () => {
    if (!currentModule) return flash('Choisis un module', false);
    window.location.href = `/api/modules/${currentModule}/export.xlsx?${bilanQuery()}`;
};

// ---------- Démarrage ----------
async function start() {
    try {
        await api('/api/me');
    } catch {
        $('#auth').hidden = false;
        $('#app').hidden = true;
        return;
    }
    $('#auth').hidden = true;
    $('#app').hidden = false;
    await loadProfile();
    await loadModules();
}
start();
