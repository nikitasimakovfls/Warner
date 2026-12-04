const fs = require('fs');
const path = require('path');
const { TYPES, parseViewport } = require('./viewports');
const { DIR: HTML_DIR } = require('./html-report');
const { hasRef } = require('./history');

const RUN_RE = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/;
const DATA_ROOT = path.join(__dirname, 'backstop_data');
const TEST_ROOT = path.join(DATA_ROOT, 'bitmaps_test');
const REF_ROOT = path.join(DATA_ROOT, 'bitmaps_reference');

function sizeOf(p) {
  const st = fs.statSync(p);
  if (!st.isDirectory()) return st.size;
  return fs.readdirSync(p).reduce((n, f) => n + sizeOf(path.join(p, f)), 0);
}

function hasImages(runDir) {
  return fs.existsSync(runDir) && fs.readdirSync(runDir).some(f => f.endsWith('.png'));
}

function runStartMs(id) {
  const m = RUN_RE.exec(id);
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
}

function refsReplaced(runDir, refDir, id) {
  let tests;
  try { tests = JSON.parse(fs.readFileSync(path.join(runDir, 'report.json'), 'utf8')).tests || []; } catch (e) { return false; }
  const since = runStartMs(id);
  let replaced = 0;
  for (const t of tests) {
    const file = path.join(refDir, t.pair.fileName);
    if (!hasRef(file)) continue;
    if (fs.statSync(file).mtimeMs < since) return false;
    replaced++;
  }
  return replaced > 0;
}

function pruneDir(dir, keep, refDir) {
  const res = { runs: 0, bytes: 0, replaced: 0 };
  if (!fs.existsSync(dir)) return res;
  const runs = fs.readdirSync(dir).filter(d => RUN_RE.test(d) && fs.existsSync(path.join(dir, d, 'report.json'))).sort().reverse();
  runs.forEach((id, i) => {
    const runDir = path.join(dir, id);
    const targets = fs.readdirSync(runDir).filter(f => f.endsWith('.png') || f === HTML_DIR).map(f => path.join(runDir, f));
    if (!targets.length) return;
    const old = keep > 0 && i >= Math.max(1, keep);
    const replaced = !old && refsReplaced(runDir, refDir, id);
    if (!old && !replaced) return;
    for (const t of targets) {
      res.bytes += sizeOf(t);
      fs.rmSync(t, { recursive: true, force: true });
    }
    res.runs++;
    if (replaced) res.replaced++;
  });
  return res;
}

function add(total, r) {
  total.runs += r.runs;
  total.bytes += r.bytes;
  total.replaced += r.replaced;
  return total;
}

function pruneTarget(target, keep, only) {
  const total = { runs: 0, bytes: 0, replaced: 0 };
  for (const type of TYPES) {
    const tdir = path.join(TEST_ROOT, target, type);
    if (!fs.existsSync(tdir)) continue;
    for (const size of fs.readdirSync(tdir)) {
      const vp = parseViewport(`${type}:${size}`);
      if (!vp || (only && only !== vp.key)) continue;
      add(total, pruneDir(path.join(tdir, size), keep, path.join(REF_ROOT, target, type, size)));
    }
  }
  return total;
}

function pruneAll(keep) {
  const total = { runs: 0, bytes: 0, replaced: 0 };
  if (!fs.existsSync(TEST_ROOT)) return total;
  for (const target of fs.readdirSync(TEST_ROOT)) {
    if (!fs.statSync(path.join(TEST_ROOT, target)).isDirectory()) continue;
    add(total, pruneTarget(target, keep));
  }
  return total;
}

const mb = b => `${(b / 1048576).toFixed(1)} MB`;

const pruneLine = (r, keep) => `prune: ${r.runs} run(s) | ${mb(r.bytes)} | keep: ${keep} | references replaced: ${r.replaced}`;

module.exports = { pruneTarget, pruneAll, hasImages, mb, pruneLine };
