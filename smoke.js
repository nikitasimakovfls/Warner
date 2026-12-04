const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');
const ENVIRONMENTS = require('./environments');
const { parseViewport } = require('./viewports');
const CHECKS = require('./smoke.checks');

const ROOT = __dirname;
const REPORT_ROOT = path.join(ROOT, 'reports', 'smoke');
const HISTORY = path.join(REPORT_ROOT, 'history.jsonl');
const CHECK_TIMEOUT = 180000;
const WAIT_TIMEOUT = 20000;
const IBE_HOSTS = { prep: 'book-stg.warnerhotels.co.uk', prod: 'book.warnerhotels.co.uk' };

const USER_AGENTS = {
  mobile: version => `Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version} Mobile Safari/537.36`,
  tablet: version => `Mozilla/5.0 (Linux; Android 14; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version} Safari/537.36`
};

const HELPERS = `
window.__sm = {
  vis(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none';
  },
  all(sel, re) {
    const rx = re ? new RegExp(re, 'i') : null;
    return Array.from(document.querySelectorAll(sel)).filter(e => this.vis(e) && (!rx || rx.test(e.textContent.trim())));
  },
  one(sel, re) {
    return this.all(sel, re)[0] || null;
  },
  labelFor(input) {
    if (!input) return null;
    return input.closest('label') || (input.id ? document.querySelector('label[for="' + CSS.escape(input.id) + '"]') : null);
  },
  continueLinks(root) {
    return Array.from((root || document).querySelectorAll('a[href*="/ibe/"]')).filter(a => /continue to rooms/i.test(a.textContent));
  },
  showing() {
    const el = Array.from(document.querySelectorAll('body *')).find(e => e.childElementCount === 0 && /^Showing \\d+ of \\d+/i.test(e.textContent.trim()));
    if (!el) return null;
    const m = el.textContent.trim().match(/^Showing (\\d+) of (\\d+)/i);
    return { shown: Number(m[1]), total: Number(m[2]), text: el.textContent.trim() };
  }
};
document.addEventListener('DOMContentLoaded', () => {
  const s = document.createElement('style');
  s.textContent = '#onetrust-consent-sdk, #onetrust-banner-sdk, .onetrust-pc-dark-filter, #usercentrics-root { display: none !important; }';
  document.head.appendChild(s);
});
`;

class CheckFail extends Error {}

const pad = n => String(n).padStart(2, '0');
const stamp = d => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const secs = ms => `${(ms / 1000).toFixed(1)}s`;

function parseArgs(argv) {
  const [target, ...rest] = argv;
  let spec = null;
  let filter = null;
  for (const a of rest) {
    if (!spec && parseViewport(a)) spec = a;
    else if (!filter) filter = a;
  }
  return { target, spec: spec || 'desktop', filter };
}

function layoutFor(width) {
  return width < 1024 ? 'compact' : 'desktop';
}

async function setupPage(page, vp, browser) {
  const ua = USER_AGENTS[vp.type];
  if (ua) {
    const version = ((await browser.version()).match(/\/(\d+)\./) || [, '127'])[1];
    await page.setUserAgent(ua(`${version}.0.0.0`));
    await page.setViewport({ width: vp.width, height: vp.height, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  } else {
    await page.setUserAgent((await browser.userAgent()).replace('HeadlessChrome', 'Chrome'));
    await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1 });
  }
  await page.evaluateOnNewDocument(HELPERS);
}

function makeContext(page, base, target, vp, errors) {
  const fail = msg => { throw new CheckFail(msg); };
  const goto = async p => {
    const resp = await page.goto(new URL(p, base).href, { waitUntil: 'load', timeout: 60000 });
    return resp ? resp.status() : 0;
  };
  const waitFor = async (label, fn, ...args) => {
    try {
      const h = await page.waitForFunction(fn, { timeout: WAIT_TIMEOUT, polling: 250 }, ...args);
      return h.jsonValue();
    } catch (e) {
      if (e instanceof CheckFail) throw e;
      throw new CheckFail(`timeout | ${label}`);
    }
  };
  const click = async (label, sel, re) => {
    const ok = await page.evaluate((s, r) => {
      const el = window.__sm.one(s, r);
      if (!el) return false;
      el.click();
      return true;
    }, sel, re || null);
    if (!ok) fail(`not found | ${label}`);
  };
  const navigate = async (label, sel, re) => {
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'load', timeout: 60000 }).catch(() => { throw new CheckFail(`navigation timeout | ${label}`); }),
      click(label, sel, re)
    ]);
  };
  const fetchStatuses = urls => page.evaluate(async list => Promise.all(list.map(u =>
    fetch(u, { redirect: 'follow', credentials: 'same-origin', cache: 'no-store' }).then(r => r.status).catch(() => 0)
  )), urls);
  return {
    page, base, target, vp, layout: layoutFor(vp.width), ibeHost: IBE_HOSTS[target] || null, errors,
    fail, goto, waitFor, click, navigate, fetchStatuses, sleep
  };
}

async function runCheck(browser, check, base, target, vp, dir) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e));
  const started = Date.now();
  let status = 'PASS';
  let detail = '';
  let screenshot = null;
  let timer;
  try {
    await setupPage(page, vp, browser);
    const ctx = makeContext(page, base, target, vp, errors);
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`check timeout ${secs(CHECK_TIMEOUT)}`)), CHECK_TIMEOUT); });
    detail = (await Promise.race([check.run(ctx), timeout])) || '';
  } catch (e) {
    status = e instanceof CheckFail ? 'FAIL' : 'ERROR';
    detail = String(e && e.message || e).split('\n')[0];
    try {
      const file = path.join(dir, `${check.id}.png`);
      await page.screenshot({ path: file });
      screenshot = path.relative(ROOT, file);
    } catch (_) {}
  } finally {
    clearTimeout(timer);
  }
  let url = null;
  try { url = page.url(); } catch (_) {}
  await context.close().catch(() => {});
  return { id: check.id, title: check.title, status, ms: Date.now() - started, detail, url, screenshot };
}

async function main() {
  const { target, spec, filter } = parseArgs(process.argv.slice(2));
  if (!ENVIRONMENTS[target]) {
    console.error(`usage: npm run smoke <${Object.keys(ENVIRONMENTS).join('|')}> [desktop|tablet|mobile|type:WxH] [filter]`);
    process.exit(2);
  }
  const vp = parseViewport(spec);
  if (!vp) {
    console.error(`bad viewport: ${spec}`);
    process.exit(2);
  }
  const base = ENVIRONMENTS[target].replace(/\/+$/, '') + '/';
  const layout = layoutFor(vp.width);
  const rx = filter ? new RegExp(filter, 'i') : null;
  const selected = CHECKS.filter(c => !rx || rx.test(c.id) || rx.test(c.title));
  if (!selected.length) {
    console.error(`no checks match: ${filter}`);
    process.exit(2);
  }
  const startedAt = new Date();
  const runId = stamp(startedAt);
  const dir = path.join(REPORT_ROOT, target, vp.type, `${vp.width}x${vp.height}`, runId);
  fs.mkdirSync(dir, { recursive: true });

  console.log(`smoke | target=${target} | base=${base} | viewport=${vp.key} | layout=${layout} | checks=${selected.length}`);

  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--force-device-scale-factor=1']
  });
  const results = [];
  try {
    for (const check of selected) {
      if (check.layouts && !check.layouts.includes(layout)) {
        const r = { id: check.id, title: check.title, status: 'SKIP', ms: 0, detail: `layout=${check.layouts.join(',')}`, url: null, screenshot: null };
        results.push(r);
        console.log(`${r.id} | SKIP | - | ${check.title} | ${r.detail}`);
        continue;
      }
      const r = await runCheck(browser, check, base, target, vp, dir);
      results.push(r);
      console.log(`${r.id} | ${r.status} | ${secs(r.ms)} | ${check.title} | ${r.detail}${r.screenshot ? ` | screenshot=${r.screenshot}` : ''}`);
    }
  } finally {
    await browser.close().catch(() => {});
  }

  const finishedAt = new Date();
  const counts = ['PASS', 'FAIL', 'ERROR', 'SKIP'].reduce((o, s) => ({ ...o, [s.toLowerCase()]: results.filter(r => r.status === s).length }), {});
  const report = {
    runId, target, base, viewport: { type: vp.type, width: vp.width, height: vp.height, key: vp.key }, layout,
    filter: filter || null, startedAt: startedAt.toISOString(), finishedAt: finishedAt.toISOString(), counts, results
  };
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2));
  const lines = [
    `target: ${target} | viewport: ${vp.key} | layout: ${layout} | run: ${runId}`,
    `passed: ${counts.pass} | failed: ${counts.fail} | error: ${counts.error} | skipped: ${counts.skip}`,
    '',
    'ID | Status | Time | Check | Detail',
    ...results.map(r => `${r.id} | ${r.status} | ${r.status === 'SKIP' ? '-' : secs(r.ms)} | ${r.title} | ${r.detail}`)
  ];
  fs.writeFileSync(path.join(dir, 'summary.txt'), lines.join('\n') + '\n');
  fs.mkdirSync(REPORT_ROOT, { recursive: true });
  fs.appendFileSync(HISTORY, JSON.stringify({
    command: 'smoke', target, viewport: vp.key, filter: filter || null, runId,
    startedAt: report.startedAt, finishedAt: report.finishedAt, counts, report: path.relative(ROOT, dir)
  }) + '\n');

  console.log(`smoke | passed=${counts.pass} | failed=${counts.fail} | error=${counts.error} | skipped=${counts.skip} | duration=${secs(finishedAt - startedAt)} | report=${path.relative(ROOT, dir)}`);
  if (counts.fail || counts.error) process.exitCode = 1;
}

main().catch(e => {
  console.error(`smoke | error | ${String(e && e.stack || e).split('\n')[0]}`);
  process.exit(1);
});
