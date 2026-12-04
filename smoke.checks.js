const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function searchMonth(offset = 2) {
  const now = new Date();
  const from = new Date(now.getFullYear(), now.getMonth() + offset, 1);
  const to = new Date(from.getFullYear(), from.getMonth() + 1, 0);
  return { from: iso(from), to: iso(to), label: `${MONTHS[from.getMonth()]} ${from.getFullYear()}` };
}

function hotelBreaksPath(slug, code) {
  const m = searchMonth();
  return `/hotels/${slug}?guests%5B0%5D=2&hotels=${code}&flexible=true&from=${m.from}&to=${m.to}&months=${encodeURIComponent(m.label).replace(/%20/g, '+')}#searchPageArea`;
}

async function searchFromHome(ctx, hotel) {
  const { page, click, navigate, waitFor, sleep, fail } = ctx;
  const state = () => page.evaluate(() => ({
    bar: !!window.__sm.one('#searchBarBlock button.searchButton', '^Where'),
    rows: !!window.__sm.one('button.defaultPanelButton'),
    apply: window.__sm.all('button.applyButton').some(b => !b.disabled)
  }));
  const applyIfAny = async () => {
    const done = await page.evaluate(() => {
      const b = window.__sm.all('button.applyButton').find(x => !x.disabled);
      if (!b) return false;
      b.click();
      return true;
    });
    if (done) await sleep(700);
    return done;
  };
  const open = async name => {
    const s = await state();
    if (!s.bar && !s.rows) {
      await click('search bar', '#searchBarBlock button.searchButton');
      await waitFor('search panel', () => !!(window.__sm.one('button.defaultPanelButton') || window.__sm.one('#searchBarBlock button.searchButton', '^Where')));
    }
    const ok = await page.evaluate(n => {
      const b = window.__sm.one('button.defaultPanelButton', '^' + n) || window.__sm.one('#searchBarBlock button.searchButton', '^' + n);
      if (!b) return false;
      b.click();
      return true;
    }, name);
    if (!ok) fail(`not found | ${name}`);
  };
  if (hotel) {
    const id = `itemCheckbox-${hotel}`;
    await open('Where');
    await waitFor(`hotel ${hotel} in list`, i => window.__sm.vis(window.__sm.labelFor(document.getElementById(i))), id);
    await page.evaluate(i => window.__sm.labelFor(document.getElementById(i)).click(), id);
    await waitFor(`hotel ${hotel} ticked`, i => document.getElementById(i).checked, id);
    await sleep(300);
    await applyIfAny();
  }
  const monthsShown = await page.evaluate(() => window.__sm.all('button.dateRangeSelectorItem').length > 2);
  if (!monthsShown) await open('When');
  await waitFor('month list', () => window.__sm.all('button.dateRangeSelectorItem').length > 2);
  await page.evaluate(() => window.__sm.all('button.dateRangeSelectorItem')[2].click());
  await sleep(300);
  for (let i = 0; i < 4; i++) {
    if (!(await applyIfAny())) break;
  }
  const cta = await page.evaluate(() => {
    const a = window.__sm.one('a.searchCtaMobile') || window.__sm.one('#searchBarBlock a.searchCta');
    if (!a) return null;
    a.setAttribute('data-sm', 'search-cta');
    return a.textContent.trim();
  });
  if (!cta) fail('search button not found');
  await navigate(cta, '[data-sm="search-cta"]');
}

function monthLabel(fromIso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromIso || '')) return null;
  const [y, m] = fromIso.split('-').map(Number);
  return `${MONTHS[m - 1]} ${y}`;
}

async function breakCards(ctx) {
  await ctx.waitFor('break cards', () => window.__sm.continueLinks().length > 0);
  return ctx.page.evaluate(() => window.__sm.continueLinks().map(a => a.closest('li')).filter(Boolean).map(li => li.innerText));
}

async function filterState(page) {
  return page.evaluate(() => Array.from(document.querySelectorAll('.collapsibleFilterList')).map((l, i) => {
    const first = l.querySelector('input');
    const label = first ? window.__sm.labelFor(first) : null;
    return {
      index: i + 1,
      first: label ? label.textContent.trim().replace(/\s+/g, ' ').slice(0, 30) : '-',
      inputs: l.querySelectorAll('input').length,
      maxHeight: l.style.maxHeight || '-',
      height: l.clientHeight,
      scrollHeight: l.scrollHeight
    };
  }));
}

async function markHotelFilter(page) {
  return page.evaluate(() => {
    const lists = Array.from(document.querySelectorAll('.collapsibleFilterList'));
    const list = lists.find(l => Array.from(l.querySelectorAll('input')).some(i => /Alvaston Hall/i.test((window.__sm.labelFor(i) || {}).textContent || '')));
    if (!list) return null;
    list.setAttribute('data-sm', 'hotels');
    let box = list.parentElement;
    while (box && !box.querySelector('.showMoreFiltersBtn')) box = box.parentElement;
    const more = box && box.querySelectorAll('.collapsibleFilterList').length === 1 ? box.querySelector('.showMoreFiltersBtn') : null;
    if (more) more.setAttribute('data-sm', 'hotels-more');
    const input = Array.from(list.querySelectorAll('input')).find(i => /Alvaston Hall/i.test((window.__sm.labelFor(i) || {}).textContent || ''));
    input.setAttribute('data-sm', 'hotel-input');
    return { more: more ? more.textContent.trim() : null };
  });
}

async function showMore(ctx) {
  const { page, waitFor } = ctx;
  const before = await page.evaluate(() => {
    const b = document.querySelector('[data-sm="hotels-more"]');
    return b ? b.textContent.trim() : null;
  });
  if (!before) return 'show more=n/a';
  await page.evaluate(() => document.querySelector('[data-sm="hotels-more"]').click());
  await waitFor('show more expands list', () => {
    const l = document.querySelector('[data-sm="hotels"]');
    const b = document.querySelector('[data-sm="hotels-more"]');
    return l.clientHeight > 0 && l.clientHeight >= l.scrollHeight - 2 && /show less/i.test(b.textContent);
  });
  return `${before.toLowerCase()}=expanded`;
}

module.exports = [
  {
    id: 'SM-01',
    title: 'Home page loads and renders',
    async run({ page, goto, fail, errors, base }) {
      const status = await goto('/');
      if (status !== 200) fail(`status ${status}`);
      await page.evaluate(async () => {
        for (let y = 0; y < document.body.scrollHeight; y += window.innerHeight) {
          window.scrollTo(0, y);
          await new Promise(r => setTimeout(r, 150));
        }
        window.scrollTo(0, 0);
      });
      await page.waitForNetworkIdle({ idleTime: 500, timeout: 15000 }).catch(() => {});
      const r = await page.evaluate(() => ({
        header: window.__sm.vis(document.querySelector('header.pageHeader')),
        footer: !!document.querySelector('footer.pageFooter'),
        search: !!document.querySelector('#searchBarBlock'),
        headings: document.querySelectorAll('main h1, main h2').length,
        broken: Array.from(document.images)
          .filter(i => i.complete && i.naturalWidth === 0 && (i.currentSrc || i.getAttribute('src')) && !/^data:/.test(i.currentSrc || i.src))
          .map(i => (i.currentSrc || i.src).split('?')[0].split('/').pop())
      }));
      const host = new URL(base).host;
      const own = errors.filter(e => String(e && e.stack || e).includes(host));
      const missing = ['header', 'footer', 'search'].filter(k => !r[k]);
      if (!r.headings) missing.push('headings');
      const issues = [];
      if (missing.length) issues.push(`missing ${missing.join(',')}`);
      if (r.broken.length) issues.push(`broken images ${r.broken.length}: ${r.broken.slice(0, 5).join(',')}`);
      if (own.length) issues.push(`page errors ${own.length}: ${String(own[0].message).slice(0, 120)}`);
      if (issues.length) fail(issues.join(' | '));
      return `status=200 | headings=${r.headings} | broken images=0 | page errors=0 | third-party errors=${errors.length - own.length}`;
    }
  },
  {
    id: 'SM-02',
    title: 'Header menu (desktop layout)',
    layouts: ['desktop'],
    async run({ page, goto, fail, fetchStatuses, sleep, base }) {
      const status = await goto('/');
      if (status !== 200) fail(`status ${status}`);
      const items = await page.$$('header.pageHeader .globalNavItem--hasChildren');
      if (!items.length) fail('menus=0');
      const menus = [];
      for (const it of items) {
        const link = await it.$(':scope > a');
        await (link || it).hover();
        await sleep(400);
        menus.push(await it.evaluate(li => {
          const dd = li.querySelector(':scope > div');
          const links = dd ? Array.from(dd.querySelectorAll('a[href]')).filter(a => window.__sm.vis(a)) : [];
          const own = links.find(a => a.host === location.host);
          return { label: (li.querySelector(':scope > a') || li).textContent.trim(), open: window.__sm.vis(dd), links: links.length, href: own ? own.href : null };
        }));
      }
      await page.mouse.move(1, 1);
      const closed = menus.filter(m => !m.open || !m.links).map(m => m.label);
      if (closed.length) fail(`dropdown not shown | ${closed.join(', ')}`);
      const head = await page.evaluate(() => ({
        book: !!window.__sm.one('header a[href="/book"]'),
        contact: !!window.__sm.one('header a[href="/help/contact-us"]')
      }));
      if (!head.book || !head.contact) fail(`header links | book=${head.book} | contact=${head.contact}`);
      const urls = [...new Set(menus.map(m => m.href).filter(Boolean))];
      const extra = [new URL('/book', base).href, new URL('/help/contact-us', base).href];
      const statuses = await fetchStatuses([...urls, ...extra]);
      const bad = [...urls, ...extra].map((u, i) => [u, statuses[i]]).filter(([, s]) => s !== 200);
      if (bad.length) fail(`links not 200 | ${bad.map(([u, s]) => `${new URL(u).pathname}=${s}`).join(', ')}`);
      const bookSearch = await page.evaluate(async u => (await (await fetch(u)).text()).includes('searchBarBlock'), extra[0]);
      if (!bookSearch) fail('/book has no search bar');
      return `menus=${menus.length} | dropdown links=${urls.length}/${urls.length} 200 | /book=200 search bar | /help/contact-us=200`;
    }
  },
  {
    id: 'SM-03',
    title: 'Burger menu (mobile & tablet layout)',
    layouts: ['compact'],
    async run({ page, goto, fail, click, waitFor }) {
      const status = await goto('/');
      if (status !== 200) fail(`status ${status}`);
      await click('MENU button', 'header .pageHeaderButton.nav button');
      await waitFor('burger open', () => !!document.querySelector('#burgerNav.is-open'));
      const state = await page.evaluate(() => ({
        top: window.__sm.all('#burgerNav .burgerNavTopLevelButton').map(b => b.textContent.trim().toUpperCase()),
        links: window.__sm.all('#burgerNav a').map(a => a.textContent.trim().toUpperCase())
      }));
      const topMissing = ['HOTELS', 'ENTERTAINMENT', 'DINING', 'SPA & WELLNESS', 'ACTIVITIES', 'DEALS', 'ABOUT US'].filter(t => !state.top.includes(t));
      const linkMissing = ['FIND A BREAK', 'CONTACT US', 'PAY BALANCE', 'SIGN IN'].filter(t => !state.links.includes(t));
      if (topMissing.length || linkMissing.length) fail(`missing | ${[...topMissing, ...linkMissing].join(', ')}`);
      const pick = await page.evaluate(() => {
        const b = window.__sm.one('#burgerNav .burgerNavTopLevelButton', '^HOTELS$');
        b.setAttribute('data-sm', 'burger-hotels');
        return { desktop: b.dataset.desktopTarget || null, mobile: b.dataset.mobileTarget || null };
      });
      const target = pick.desktop || pick.mobile;
      if (!target) fail('HOTELS has no sub-level');
      if (pick.desktop) await page.hover('[data-sm="burger-hotels"]');
      else await page.evaluate(() => document.querySelector('[data-sm="burger-hotels"]').click());
      const hotels = await waitFor('HOTELS sub-level', id => {
        const el = document.getElementById(id);
        if (!el || !window.__sm.vis(el)) return false;
        const r = el.getBoundingClientRect();
        if (r.right <= 0 || r.left >= window.innerWidth) return false;
        const n = Array.from(el.querySelectorAll('a')).filter(a => /\/hotels\//.test(a.getAttribute('href') || '')).length;
        return n > 0 ? n : false;
      }, target);
      await click('CLOSE', '#burgerNav .burgerNavClose');
      await waitFor('burger closed', () => !document.querySelector('#burgerNav.is-open'));
      return `top level=${state.top.length} | links=find a break,contact us,pay balance,sign in | HOTELS sub-level (${pick.desktop ? 'hover' : 'tap'}) links=${hotels} | close=ok`;
    }
  },
  {
    id: 'SM-04',
    title: 'Search bar: one hotel + month',
    async run(ctx) {
      const { page, goto, fail, waitFor } = ctx;
      const status = await goto('/');
      if (status !== 200) fail(`status ${status}`);
      await searchFromHome(ctx, 'AV');
      const u = new URL(page.url());
      if (u.pathname !== '/hotels/alvaston-hall-hotel') fail(`path ${u.pathname}`);
      if (u.searchParams.get('hotels') !== 'AV') fail(`hotels=${u.searchParams.get('hotels')}`);
      const month = monthLabel(u.searchParams.get('from'));
      if (!month) fail(`from param ${u.searchParams.get('from')}`);
      const s = await waitFor('results', () => { const x = window.__sm.showing(); return x && x.shown > 0 ? x : false; });
      await waitFor(`month chip ${month}`, m => Array.from(document.querySelectorAll('.searchFiltersTag')).some(e => e.textContent.trim() === m), month);
      const cards = await breakCards(ctx);
      const other = cards.filter(t => !/Alvaston Hall/i.test(t)).length;
      const [mName, mYear] = month.split(' ');
      const outside = cards.filter(t => {
        const m = t.match(/Arrival Date\s+[A-Za-z]+,?\s+\d{1,2}(?:st|nd|rd|th)?\s+([A-Za-z]+)\s+(\d{4})/i);
        return !m || !mName.toLowerCase().startsWith(m[1].toLowerCase().slice(0, 3)) || m[2] !== mYear;
      }).length;
      if (other) fail(`cards from other hotels ${other}/${cards.length}`);
      if (outside) fail(`cards outside ${month} ${outside}/${cards.length}`);
      return `path=${u.pathname} | month=${month} | ${s.text} | cards checked=${cards.length}`;
    }
  },
  {
    id: 'SM-05',
    title: 'Search bar: any hotel',
    async run(ctx) {
      const { page, goto, fail, waitFor } = ctx;
      const status = await goto('/');
      if (status !== 200) fail(`status ${status}`);
      await searchFromHome(ctx, null);
      const u = new URL(page.url());
      if (u.pathname !== '/search') fail(`path ${u.pathname}`);
      const month = monthLabel(u.searchParams.get('from'));
      if (!month) fail(`from param ${u.searchParams.get('from')}`);
      const s = await waitFor('results', () => { const x = window.__sm.showing(); return x && x.shown > 0 ? x : false; });
      await waitFor(`month chip ${month}`, m => Array.from(document.querySelectorAll('.searchFiltersTag')).some(e => e.textContent.trim() === m), month);
      const r = await page.evaluate(() => ({
        view: Array.from(document.querySelectorAll('a,button')).map(b => b.textContent.trim().match(/^View (\d+) Breaks?$/i)).filter(Boolean).map(m => Number(m[1]))
      }));
      if (!r.view.length) fail('no hotels with View N Breaks');
      if (r.view.some(n => n < 1)) fail(`hotel with 0 breaks | ${r.view.join(',')}`);
      return `path=/search | month=${month} | ${s.text} | hotels=${r.view.length}`;
    }
  },
  {
    id: 'SM-06',
    title: 'Filters & sorting: sidebar (desktop layout)',
    layouts: ['desktop'],
    async run(ctx) {
      const { page, goto, fail, waitFor, click } = ctx;
      const status = await goto('/search');
      if (status !== 200) fail(`status ${status}`);
      await waitFor('filter lists', () => document.querySelectorAll('.collapsibleFilterList input').length > 0);
      await waitFor('results', () => { const x = window.__sm.showing(); return x && x.shown > 0; });
      const lists = await filterState(page);
      const hidden = lists.filter(l => l.inputs > 0 && l.height === 0);
      if (hidden.length) fail(`filter lists hidden ${hidden.length}/${lists.length} | ${hidden.map(l => `#${l.index} ${l.first} max-height=${l.maxHeight}`).join(', ')}`);
      if (!(await markHotelFilter(page))) fail('hotel filter not found');
      const more = await showMore(ctx);
      const s0 = await page.evaluate(() => window.__sm.showing());
      await page.evaluate(() => window.__sm.labelFor(document.querySelector('[data-sm="hotel-input"]')).click());
      const s1 = await waitFor('results update after hotel filter', t => {
        const x = window.__sm.showing();
        return document.querySelector('[data-sm="hotel-input"]').checked && x && x.text !== t ? x : false;
      }, s0.text);
      const sort = await page.evaluate(() => {
        const btn = window.__sm.one('button', '^Sort by:');
        return btn ? btn.textContent.trim() : null;
      });
      if (!sort) fail('Sort by not found');
      const pick = ['Price (low to high)', 'Price (high to low)', 'Title ascending', 'Title descending'].find(o => !sort.includes(o));
      await click('Sort by', 'button', '^Sort by:');
      await waitFor(`sort option ${pick}`, o => !!window.__sm.all('button,[role=option],li').find(e => e.textContent.trim() === o), pick);
      await page.evaluate(o => window.__sm.all('button,[role=option],li').find(e => e.textContent.trim() === o).click(), pick);
      await waitFor(`sort set to ${pick}`, o => { const b = window.__sm.one('button', '^Sort by:'); return !!b && b.textContent.includes(o); }, pick);
      await click('Clear all', 'button,a', '^Clear all$');
      await waitFor('filters cleared', () => document.querySelectorAll('.collapsibleFilterList input:checked').length === 0);
      return `lists=${lists.length} visible | ${more} | hotel filter: ${s0.text} -> ${s1.text} | sort=${pick} | clear all=ok`;
    }
  },
  {
    id: 'SM-07',
    title: 'Filters & sorting: panel (mobile & tablet layout)',
    layouts: ['compact'],
    async run(ctx) {
      const { page, goto, fail, waitFor, click } = ctx;
      const status = await goto('/search');
      if (status !== 200) fail(`status ${status}`);
      await waitFor('results', () => { const x = window.__sm.showing(); return x && x.shown > 0; });
      await click('Filters & sorting', 'button', 'filters\\s*&\\s*sorting');
      await waitFor('filters panel', () => window.__sm.vis(document.querySelector('.filtersSection')));
      await waitFor('filter lists', () => document.querySelectorAll('.filtersSection .collapsibleFilterList input').length > 0);
      const lists = await filterState(page);
      const hidden = lists.filter(l => l.inputs > 0 && l.height === 0);
      if (hidden.length) fail(`filter lists hidden ${hidden.length}/${lists.length} | ${hidden.map(l => `#${l.index} ${l.first} max-height=${l.maxHeight}`).join(', ')}`);
      const radios = await page.evaluate(() => document.querySelectorAll('.filtersSection input[type=radio]').length);
      if (radios < 2) fail(`sort options=${radios}`);
      if (!(await markHotelFilter(page))) fail('hotel filter not found');
      const more = await showMore(ctx);
      const s0 = await page.evaluate(() => window.__sm.showing());
      const visible = await page.evaluate(() => {
        const label = window.__sm.labelFor(document.querySelector('[data-sm="hotel-input"]'));
        const l = document.querySelector('[data-sm="hotels"]').getBoundingClientRect();
        const r = label.getBoundingClientRect();
        return r.height > 0 && r.top >= l.top - 1 && r.bottom <= l.bottom + 1;
      });
      if (!visible) fail('hotel option not visible');
      await page.evaluate(() => window.__sm.labelFor(document.querySelector('[data-sm="hotel-input"]')).click());
      await waitFor('Apply enabled', () => window.__sm.all('.filtersSection button.applyButton, button.applyButton').some(b => !b.disabled));
      await page.evaluate(() => window.__sm.all('.filtersSection button.applyButton, button.applyButton').find(b => !b.disabled).click());
      const s1 = await waitFor('results update after Apply', t => {
        const x = window.__sm.showing();
        return !window.__sm.vis(document.querySelector('.filtersSection')) && x && x.text !== t ? x : false;
      }, s0.text);
      return `lists=${lists.length} visible | sort options=${radios} | ${more} | hotel filter + Apply: ${s0.text} -> ${s1.text}`;
    }
  },
  {
    id: 'SM-08',
    title: 'Break card',
    async run(ctx) {
      const { page, goto, fail, waitFor } = ctx;
      const status = await goto(hotelBreaksPath('alvaston-hall-hotel', 'AV'));
      if (status !== 200) fail(`status ${status}`);
      await breakCards(ctx);
      const found = await page.evaluate(() => {
        const card = window.__sm.continueLinks().map(a => a.closest('li')).find(li => li && li.querySelectorAll('[role=radio]').length > 1);
        if (!card) return false;
        card.setAttribute('data-sm', 'card');
        return true;
      });
      if (!found) fail('no card with 2+ lengths of stay');
      const snap = () => page.evaluate(() => {
        const card = document.querySelector('[data-sm="card"]');
        const m = card.innerText.match(/(\d+) nights? from\s*£\s*([\d,]+)/i);
        const a = window.__sm.continueLinks(card)[0];
        return {
          price: m ? `${m[1]}n £${m[2]}` : null,
          departure: a ? new URL(a.href).searchParams.get('departure') : null,
          checked: Array.from(card.querySelectorAll('[role=radio]')).findIndex(r => r.getAttribute('aria-checked') === 'true'),
          track: Array.from(card.querySelectorAll('[style*="transform"]')).map(e => e.style.transform).join('|')
        };
      });
      const a = await snap();
      if (!a.price || !a.departure) fail(`card data | price=${a.price} | departure=${a.departure}`);
      const pick = await page.evaluate(() => {
        const radios = Array.from(document.querySelectorAll('[data-sm="card"] [role=radio]'));
        const i = radios.findIndex(r => r.getAttribute('aria-checked') !== 'true');
        radios[i].click();
        return i;
      });
      await waitFor('length of stay selected', i => document.querySelectorAll('[data-sm="card"] [role=radio]')[i].getAttribute('aria-checked') === 'true', pick);
      const b = await snap();
      if (b.price === a.price) fail(`price not updated | ${a.price}`);
      if (b.departure === a.departure) fail(`departure not updated | ${a.departure}`);
      const ent = await page.evaluate(() => {
        const btn = Array.from(document.querySelectorAll('[data-sm="card"] button')).find(x => /show entertainment/i.test(x.textContent));
        if (!btn) return false;
        btn.setAttribute('data-sm', 'ent');
        btn.click();
        return true;
      });
      if (!ent) fail('Show entertainment not found');
      await waitFor('entertainment expanded', () => {
        const btn = document.querySelector('[data-sm="ent"]');
        return btn.getAttribute('aria-expanded') === 'true' || /hide entertainment/i.test(btn.textContent);
      });
      const next = await page.evaluate(() => {
        const btn = document.querySelector('[data-sm="card"] button[aria-label="Next image"]');
        if (!btn) return false;
        btn.click();
        return true;
      });
      if (!next) fail('Next image not found');
      await waitFor('carousel moved', t => Array.from(document.querySelectorAll('[data-sm="card"] [style*="transform"]')).map(e => e.style.transform).join('|') !== t, a.track);
      return `length ${a.price} -> ${b.price} | departure ${a.departure} -> ${b.departure} | entertainment=expanded | carousel=moved`;
    }
  },
  {
    id: 'SM-09',
    title: 'Continue to rooms opens the booking engine',
    async run(ctx) {
      const { page, goto, fail, waitFor, ibeHost } = ctx;
      const status = await goto(hotelBreaksPath('alvaston-hall-hotel', 'AV'));
      if (status !== 200) fail(`status ${status}`);
      await breakCards(ctx);
      const card = await page.evaluate(() => {
        const a = window.__sm.continueLinks()[0];
        const li = a.closest('li');
        const t = li.innerText;
        const price = t.match(/(\d+) nights? from\s*£\s*([\d,]+)/i);
        const arrival = t.match(/Arrival Date\s+[A-Za-z]+,?\s+(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+)\s+(\d{4})/i);
        return { href: a.href, price: price ? Number(price[2].replace(/,/g, '')) : null, arrival: arrival ? `${arrival[1]} ${arrival[2]} ${arrival[3]}` : null };
      });
      if (!card.price || !card.arrival) fail(`card data | price=${card.price} | arrival=${card.arrival}`);
      const [d, mon, y] = card.arrival.split(' ');
      const mi = MONTHS.findIndex(x => x.toLowerCase().startsWith(mon.toLowerCase().slice(0, 3)));
      const arrivalIso = `${y}-${String(mi + 1).padStart(2, '0')}-${d.padStart(2, '0')}`;
      const u = new URL(card.href);
      const issues = [];
      if (ibeHost && u.host !== ibeHost) issues.push(`host ${u.host} expected ${ibeHost}`);
      if (u.searchParams.get('arrival') !== arrivalIso) issues.push(`arrival ${u.searchParams.get('arrival')} expected ${arrivalIso}`);
      if (u.searchParams.get('adults') !== '2') issues.push(`adults ${u.searchParams.get('adults')}`);
      if (!u.searchParams.get('departure')) issues.push('departure missing');
      if (issues.length) fail(issues.join(' | '));
      await goto(card.href);
      const ibe = await waitFor('rooms with prices', () => {
        if (!/choose room type/i.test(document.title)) return false;
        const prices = Array.from(document.body.innerText.matchAll(/from\s*£\s*([\d,.]+)\s*per person/gi)).map(m => Number(m[1].replace(/,/g, '')));
        return prices.length ? { title: document.title, prices } : false;
      });
      const min = Math.min(...ibe.prices);
      if (min !== card.price) fail(`price mismatch | card £${card.price} | booking engine min £${min}`);
      return `${u.host}${u.pathname} | arrival=${arrivalIso} | departure=${u.searchParams.get('departure')} | ${ibe.title} | rooms=${ibe.prices.length} | card £${card.price} = min £${min}`;
    }
  },
  {
    id: 'SM-10',
    title: 'Hotel page content',
    async run(ctx) {
      const { page, goto, fail, waitFor, fetchStatuses } = ctx;
      const out = [];
      for (const slug of ['thoresby-hall-hotel', 'alvaston-hall-hotel', 'corton']) {
        const status = await goto(`/hotels/${slug}`);
        if (status !== 200) fail(`${slug} status ${status}`);
        const info = await page.evaluate(() => {
          const here = location.origin + location.pathname.replace(/\/$/, '');
          const sub = Array.from(document.querySelectorAll('.hotelNavList a, .burgerNavTopLevelList a'))
            .map(a => a.href.split('#')[0].replace(/\/$/, ''))
            .filter(h => h.startsWith(here));
          return {
            h1: (document.querySelector('h1') || { textContent: '' }).textContent.trim(),
            sub: Array.from(new Set(sub)),
            breaksArea: !!document.getElementById('searchPageArea'),
            faq: document.querySelectorAll('details > summary.accordionSummary').length
          };
        });
        if (!info.h1) fail(`${slug} h1 missing`);
        if (!info.breaksArea) fail(`${slug} breaks area missing`);
        if (info.sub.length < 2) fail(`${slug} hotel nav links=${info.sub.length}`);
        const statuses = await fetchStatuses(info.sub);
        const bad = info.sub.map((h, i) => [h, statuses[i]]).filter(([, st]) => st !== 200).map(([h, st]) => `${new URL(h).pathname}=${st}`);
        if (bad.length) fail(`${slug} hotel nav not 200 | ${bad.join(', ')}`);
        const s = await waitFor(`${slug} breaks list`, () => { const x = window.__sm.showing(); return x && x.shown > 0 ? x : false; });
        if (!info.faq) fail(`${slug} FAQ missing`);
        await page.evaluate(() => document.querySelector('details > summary.accordionSummary').click());
        await waitFor(`${slug} FAQ opens`, () => document.querySelector('details > summary.accordionSummary').parentElement.open);
        out.push(`${slug}: h1=${info.h1} | nav ${info.sub.length}/${info.sub.length} 200 | ${s.text} | faq=open`);
      }
      return out.join(' || ');
    }
  }
];
