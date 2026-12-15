const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('classenote.db');

db.exec(`
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS teachers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nom TEXT NOT NULL,
  prenom TEXT NOT NULL,
  grade TEXT,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS modules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  teacher_id INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  title TEXT NOT NULL,
  level TEXT,
  year TEXT,
  has_cours INTEGER DEFAULT 0,
  has_td INTEGER DEFAULT 0,
  has_tp INTEGER DEFAULT 0,
  coef_cours REAL DEFAULT 0,
  coef_td REAL DEFAULT 0,
  coef_tp REAL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS students (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  module_id INTEGER NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
  matricule TEXT NOT NULL,
  nom TEXT NOT NULL,
  prenom TEXT NOT NULL,
  groupe TEXT,
  email TEXT,
  UNIQUE(module_id, matricule)
);
`);
db.exec(`
CREATE TABLE IF NOT EXISTS seances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  module_id INTEGER NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  type TEXT NOT NULL,
  groupe TEXT DEFAULT '',
  title TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS presences (
  seance_id INTEGER NOT NULL REFERENCES seances(id) ON DELETE CASCADE,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'P',
  PRIMARY KEY (seance_id, student_id)
);
`);
db.exec(`
CREATE TABLE IF NOT EXISTS justificatifs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  seance_id INTEGER NOT NULL REFERENCES seances(id) ON DELETE CASCADE,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  motif TEXT NOT NULL,
  filename TEXT NOT NULL,
  original_name TEXT,
  UNIQUE(seance_id, student_id)
);

CREATE TABLE IF NOT EXISTS notes (
  module_id INTEGER NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  value REAL NOT NULL,
  PRIMARY KEY (module_id, student_id, type)
);
`);
// Photo de la fiche de présence remplie (ajoutée pour la lecture automatique)
try { db.exec('ALTER TABLE seances ADD COLUMN photo TEXT'); } catch (e) { /* colonne déjà présente */ }

module.exports = db;
