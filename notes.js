const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, 'reports', 'notes.json');
const MAX = 500;

function load() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; } catch (e) { return {}; }
}

function list(target) {
  return new Map(Object.entries(load()[target] || {}));
}

function set(target, key, text) {
  const all = load();
  const notes = all[target] || {};
  const value = String(text || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, MAX);
  if (value) notes[key] = value; else delete notes[key];
  if (Object.keys(notes).length) all[target] = notes; else delete all[target];
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2));
  fs.renameSync(tmp, FILE);
  return value;
}

module.exports = { list, set, FILE, MAX };
