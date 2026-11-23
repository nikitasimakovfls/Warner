const USER_AGENTS = {
  Mobile: version => `Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version} Mobile Safari/537.36`,
  Tablet: version => `Mozilla/5.0 (Linux; Android 14; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version} Safari/537.36`
};

const { PNG } = require('pngjs');

const frame = page => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
const sleep = ms => new Promise(r => setTimeout(r, ms));

function samePixels(a, b) {
  if (a.equals(b)) return true;
  const x = PNG.sync.read(a);
  const y = PNG.sync.read(b);
  if (x.width !== y.width || x.height !== y.height) return false;
  const d1 = x.data, d2 = y.data;
  for (let i = 0; i < d1.length; i += 4) {
    if (Math.abs(d1[i] - d2[i]) > 32 || Math.abs(d1[i + 1] - d2[i + 1]) > 32 || Math.abs(d1[i + 2] - d2[i + 2]) > 32) return false;
  }
  return true;
}

async function verifiedFullPage(page, shot) {
  const shots = [];
  for (let i = 0; i < 3; i++) {
    if (i) { await frame(page); await sleep(200); }
    const buf = await shot();
    const match = shots.findIndex(prev => samePixels(prev, buf));
    shots.push(buf);
    if (match >= 0) {
      console.log(`stitch | fullpage verify | shots=${shots.length} | match=${match + 1}+${shots.length}`);
      return buf;
    }
  }
  console.log(`stitch | fullpage verify | shots=${shots.length} | match=none`);
  return shots[shots.length - 1];
}

function traceClip(page, selectors) {
  const original = page.screenshot.bind(page);
  const targets = (selectors || []).filter(s => s && s !== 'document' && s !== 'viewport');
  const probe = () => page.evaluate(list => {
    const el = list.map(s => document.querySelector(s)).find(Boolean);
    const r = el ? el.getBoundingClientRect() : null;
    return {
      doc: document.documentElement.scrollHeight,
      scrollY: Math.round(window.scrollY),
      vh: window.innerHeight,
      el: r ? `${Math.round(r.top + window.scrollY)}+${Math.round(r.height)}` : '-'
    };
  }, targets).catch(() => null);
  page.screenshot = async (opts = {}) => {
    if (!opts.clip || !targets.length) return original(opts);
    const before = await probe();
    const result = await original(opts);
    const after = await probe();
    const c = opts.clip;
    const f = s => s ? `doc=${s.doc} scrollY=${s.scrollY} vh=${s.vh} el=${s.el}` : '-';
    console.log(`clip | ${targets[0]} | y=${Math.round(c.y)} h=${Math.round(c.height)} | before ${f(before)} | after ${f(after)}`);
    return result;
  };
}

function stitch(page) {
  const original = page.screenshot.bind(page);
  page.screenshot = async (opts = {}) => {
    if (!opts.fullPage || opts.clip) return original(opts);
    const { path: file, fullPage, captureBeyondViewport, encoding, ...rest } = opts;
    const width = page.viewport().width;
    const info = await page.evaluate(() => {
      const visible = el => { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0; };
      const all = Array.from(document.body.querySelectorAll('*'));
      const inFixed = el => { for (let e = el; e && e !== document.body; e = e.parentElement) if (getComputedStyle(e).position === 'fixed') return true; return false; };
      window.__stitchInFixed = inFixed;
      const fixed = all.filter(el => getComputedStyle(el).position === 'fixed' && visible(el));
      const sticky = all.filter(el => getComputedStyle(el).position === 'sticky' && visible(el)).length;
      fixed.forEach((el, i) => el.setAttribute('data-stitch-fixed', i));
      const anchors = all.filter(el => el.offsetHeight > 0 && !el.closest('[data-stitch-fixed]'));
      const pick = [];
      const n = Math.min(60, anchors.length);
      for (let i = 0; i < n; i++) pick.push(anchors[Math.floor(i * anchors.length / n)]);
      const kept = pick.filter(el => !inFixed(el));
      kept.forEach((el, i) => el.setAttribute('data-stitch-anchor', i));
      return {
        height: document.documentElement.scrollHeight,
        step: window.innerHeight,
        innerWidth: window.innerWidth,
        scale: window.visualViewport ? window.visualViewport.scale : 1,
        fixed: fixed.length,
        sticky,
        anchors: kept.map(el => Math.round(el.getBoundingClientRect().top + window.scrollY))
      };
    });
    const layout = () => page.evaluate(() => ({
      height: document.documentElement.scrollHeight,
      anchors: Array.from(document.querySelectorAll('[data-stitch-anchor]')).sort((a, b) => a.getAttribute('data-stitch-anchor') - b.getAttribute('data-stitch-anchor')).map(el => window.__stitchInFixed(el) ? null : Math.round(el.getBoundingClientRect().top + window.scrollY))
    }));
    const hideFixed = () => page.evaluate(() => {
      let added = 0;
      document.body.querySelectorAll('*').forEach(el => {
        if (!el.hasAttribute('data-stitch-fixed')) {
          const cs = getComputedStyle(el);
          if (cs.position !== 'fixed' || cs.display === 'none' || cs.visibility === 'hidden') return;
          el.setAttribute('data-stitch-fixed', 'late');
          added++;
        }
        el.style.setProperty('visibility', 'hidden', 'important');
      });
      return added;
    });
    const cleanup = () => page.evaluate(() => {
      window.scrollTo(0, 0);
      document.querySelectorAll('[data-stitch-fixed]').forEach(el => { el.style.removeProperty('visibility'); el.removeAttribute('data-stitch-fixed'); });
      document.querySelectorAll('[data-stitch-anchor]').forEach(el => el.removeAttribute('data-stitch-anchor'));
      delete window.__stitchInFixed;
    });
    const fallback = async reason => {
      await cleanup();
      await frame(page);
      console.log(`stitch | fallback fullpage | ${reason}`);
      const buffer = await verifiedFullPage(page, () => original({ ...rest, fullPage: true, ...(captureBeyondViewport === undefined ? {} : { captureBeyondViewport }), type: 'png' }));
      if (file) require('fs').writeFileSync(file, buffer);
      return encoding === 'base64' ? buffer.toString('base64') : buffer;
    };
    if (Math.abs(info.innerWidth - width) > 1 || info.scale !== 1) return fallback(`innerWidth=${info.innerWidth} | scale=${info.scale}`);
    if (info.sticky) return fallback(`sticky=${info.sticky}`);
    const { height, step } = info;
    const out = new PNG({ width, height });
    let slices = 0;
    let floating = 0;
    let lateFixed = 0;
    if (info.anchors.length < 10) return fallback(`anchors=${info.anchors.length}`);
    for (let y = 0; y < height; y += step) {
      const top = Math.max(0, Math.min(y, height - step));
      const actual = await page.evaluate(t => { window.scrollTo(0, t); return Math.round(window.scrollY); }, top);
      await frame(page);
      await new Promise(r => setTimeout(r, 50));
      const now = await layout();
      const shift = now.anchors.findIndex((v, i) => v !== null && Math.abs(v - info.anchors[i]) > 1);
      const lost = now.anchors.filter(v => v === null).length;
      floating = Math.max(floating, lost);
      if (info.anchors.length - lost < Math.ceil(info.anchors.length / 2)) return fallback(`anchors lost at scrollY=${actual} | ${lost}/${info.anchors.length}`);
      if (now.height !== height || shift >= 0) {
        return fallback(`layout shift at scrollY=${actual} | height ${height}->${now.height} | anchor ${shift >= 0 ? `${info.anchors[shift]}->${now.anchors[shift]}` : '-'}`);
      }
      if (slices > 0) {
        lateFixed += await hideFixed();
        await frame(page);
      }
      const png = PNG.sync.read(await original({ ...rest, type: 'png' }));
      const from = y - actual;
      const rows = Math.min(png.height - from, height - y);
      if (from < 0 || rows <= 0) return fallback(`bad slice y=${y} scrollY=${actual}`);
      const w = Math.min(width, png.width) * 4;
      for (let r = 0; r < rows; r++) {
        png.data.copy(out.data, (y + r) * width * 4, (from + r) * png.width * 4, (from + r) * png.width * 4 + w);
      }
      slices++;
    }
    await cleanup();
    const buffer = PNG.sync.write(out);
    if (file) require('fs').writeFileSync(file, buffer);
    console.log(`stitch | slices=${slices} | ${width}x${height} | fixed=${info.fixed} | lateFixed=${lateFixed} | floatingAnchors=${floating}/${info.anchors.length}`);
    return encoding === 'base64' ? buffer.toString('base64') : buffer;
  };
}

module.exports = async (page, scenario, vp, isReference, browserArg, config) => {
  page.__t0 = Date.now();
  traceClip(page, scenario && scenario.selectors);
  if (config && config.captureMode === 'stitched') stitch(page);
  const browser = page.browser();
  const ua = USER_AGENTS[vp.label];
  if (ua) {
    const version = ((await browser.version()).match(/\/(\d+)\./) || [, '127'])[1];
    await page.setUserAgent(ua(`${version}.0.0.0`));
    const touch = { isMobile: true, hasTouch: true, deviceScaleFactor: 1 };
    const setViewport = page.setViewport.bind(page);
    await setViewport({ width: vp.width, height: vp.height, ...touch });
    page.setViewport = next => setViewport({ ...next, ...touch });
  } else {
    await page.setUserAgent((await browser.userAgent()).replace('HeadlessChrome', 'Chrome'));
  }
};
