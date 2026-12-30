// Every session you ever started, as slips of paper all over the desk. Press a way to sort them and they fly to their places; type a
// word and the ones you mean come to the middle.
import { MARKS } from '../../engines/marks-r11.js';
import { STILL, TAU, bitmap, clamp, hash, isDark, press, run, set } from '../scene.js';

const PROJECTS = [['shop', 'orange', 'studio'], ['website', 'blue', 'studio'], ['api', 'green', 'build-box'], ['docs', 'indigo', 'build-box'], ['phone-app', 'red', 'MacBook Pro'], ['infra', 'purple', 'vps-1']];
const HUES = { dark: { orange: '#f0954a', blue: '#5b9cff', green: '#4fc37a', indigo: '#8b8cf5', red: '#ef6b6b', purple: '#c07ef0' }, light: { orange: '#d4711f', blue: '#2f6fe0', green: '#1f9a52', indigo: '#5a55d6', red: '#d4423f', purple: '#9447c9' } };
/** Titles by project, the way people really name things. */
const TITLES = [
  ['Checkout retry', 'Saturday cakes', 'Holiday hours', 'Refund rounding', 'Order email', 'Cake photos', 'Stripe upgrade', 'Sunday pick-up', 'Lost baskets', 'Gift cards', 'Allergy labels', 'Cake sizes', 'Discount codes', 'Slow page', 'PDF receipt', 'Address lookup', 'Wedding cakes', 'Opening offer'],
  ['Dark mode', 'New front page', 'Broken menu', 'Faster images', 'Cookie banner', 'Contact form', 'Press page', 'Late fonts', 'Footer links', 'Opening times', 'Cake of May', 'Shop map', 'Alt texts', 'Print styles', 'Newsletter', 'Search box'],
  ['API contract', 'Rate limits', 'Webhooks', 'Link login', 'Old endpoints', 'Pagination', 'Error texts', 'Orders export', 'Token refresh', 'Search index', 'Timeouts', 'Audit log', 'Typed client', 'Health check', 'Cake stock', 'Slow query'],
  ['Docs refresh', 'Release notes', 'Install guide', 'Screenshots', 'Glossary', 'Docs search', 'In German', 'Dead links', 'API examples', 'Changelog', 'Style guide', 'First day', 'Print labels', 'How we bake'],
  ['Push messages', 'Offline basket', 'Face ID', 'Tablet layout', 'App icon', 'Android crash', 'Swipe rows', 'Cake builder', 'Large text', 'Deep links', 'Haptics', 'Store listing', 'Startup time', 'Camera scan'],
  ['Backups', 'Move to VPS', 'Certificates', 'Postgres 17', 'Flaky tests', 'Log rotation', 'Full disk', 'Previews', 'Loud alerts', 'Docker images', 'DNS records', 'Staging copy'],
];
const AGENTS = ['claude', 'codex', 'opencode', 'antigravity', 'claude', 'codex', 'cursor'];
const ALL = TITLES.flatMap((list, p) => list.map((title, i) => ({ title, p, agent: AGENTS[Math.floor(hash(i, p + 2) * AGENTS.length)], state: hash(p, i) > 0.955 ? 0 : hash(p, i) > 0.86 ? 1 : 2 }))).sort((a, b) => hash(a.title.length, a.p) - hash(b.title.length, b.p));
Object.assign(ALL.find((s) => s.title === 'Docs refresh'), { state: 0 }); Object.assign(ALL.find((s) => s.title === 'Checkout retry'), { state: 1 });
const MACHINES = [...new Set(PROJECTS.map((p) => p[2]))], STATES = ['Needs you', 'Working', 'Quiet'];
const WAYS = [
  ['The pile', null], ['By project', (s) => s.p, PROJECTS.map((p) => p[0])], ['Needs you first', (s) => s.state, STATES], ['By machine', (s) => MACHINES.indexOf(PROJECTS[s.p][2]), MACHINES],
];
const FIND = 'cake', matches = (word) => ALL.filter((s) => s.title.toLowerCase().includes(word.trim().toLowerCase()));

export const html = `<div class="cw"><div class="cw__v"><canvas aria-hidden="true"></canvas><div class="cw__h" aria-hidden="true">${PROJECTS.map(() => '<p><b></b><span></span></p>').join('')}</div></div>
  <div class="cw__k card"><div role="group" aria-label="Sort the sessions">${WAYS.map(([name], i) => `<button type="button" aria-pressed="${i === 1}">${name}</button>`).join('')}</div><label><span class="cw__i" aria-hidden="true"></span><input type="search" placeholder="Find a session" aria-label="Find a session" autocomplete="off"></label></div>
  <p class="cw__s" aria-live="polite">${ALL.length} sessions, sorted by project</p></div>`;

export function mount(host) {
  const el = host.querySelector('.cw'), heads = [...el.querySelectorAll('.cw__h p')], keys = [...el.querySelectorAll('.cw__k button')], input = el.querySelector('input'), says = el.querySelector('.cw__s');
  let W, H, cw, ch, small, per, list = ALL, slips = new Map(), way = STILL ? 1 : 0, word = '', held = false, art = new Map(), step = -1;
  const place = new Map();
  /** One slip, drawn once; the frame only puts it somewhere. */
  const paint = (s, dpr, logo) => {
    const n = document.createElement('canvas'), c = n.getContext('2d'); n.width = (cw + 8) * dpr; n.height = (ch + 10) * dpr; c.setTransform(dpr, 0, 0, dpr, 0, 0); c.translate(4, 3);
    const dark = isDark(); c.shadowColor = dark ? 'rgba(0,0,0,.5)' : 'rgba(40,30,20,.2)'; c.shadowBlur = 5 * dpr; c.shadowOffsetY = 2 * dpr; c.fillStyle = dark ? '#211f1d' : '#ffffff'; c.beginPath(); c.roundRect(0, 0, cw, ch, 8); c.fill(); c.shadowColor = 'transparent';
    c.strokeStyle = dark ? 'rgba(255,255,255,.09)' : 'rgba(0,0,0,.08)'; c.lineWidth = 1; c.stroke(); c.fillStyle = HUES[dark ? 'dark' : 'light'][PROJECTS[s.p][1]]; c.beginPath(); c.roundRect(5, 7, 2.5, ch - 14, 2); c.fill();
    c.drawImage(logo, small ? 11 : 14, ch / 2 - (small ? 5.5 : 7), small ? 11 : 14, small ? 11 : 14); c.font = `${small ? 11.5 : 13}px ${getComputedStyle(document.body).fontFamily}`; c.textBaseline = 'middle'; c.fillStyle = dark ? '#ebe7e1' : '#24211d';
    const room = cw - (small ? 30 : 40) - (s.state < 2 ? 10 : 0); let title = s.title; if (c.measureText(title).width > room) { while (c.measureText(`${title}…`).width > room) title = title.slice(0, -1); title = `${title.trimEnd()}…`; } c.fillText(title, small ? 26 : 34, ch / 2 + 0.5);
    if (s.state < 2) { c.fillStyle = s.state ? (dark ? '#5ad38c' : '#17733f') : (dark ? '#ffbe5c' : '#c56a00'); c.beginPath(); c.arc(cw - 12, ch / 2, 3.4, 0, TAU); c.fill(); }
    return n;
  };
  const arrange = () => {
    const top = 52, gap = small ? 5 : 7, rowH = ch + gap, rows = Math.floor((H - top - 6) / rowH), found = word.trim() ? new Set(matches(word)) : null;
    heads.forEach((h) => h.removeAttribute('data-on'));
    if (found) {
      const hits = list.filter((s) => found.has(s)), cols = Math.max(1, Math.min(small ? 2 : 4, Math.ceil(Math.sqrt(hits.length / 2)))), left = (W - cols * (cw + gap)) / 2, first = (H - Math.ceil(hits.length / cols) * rowH) / 2;
      list.forEach((s) => { const p = place.get(s), i = hits.indexOf(s); if (i >= 0) Object.assign(p, { x: left + (i % cols) * (cw + gap), y: first + Math.floor(i / cols) * rowH, r: 0, a: 1 }); else Object.assign(p, { x: p.mx, y: p.my, r: p.mr, a: 0.1 }); });
    } else if (!way) list.forEach((s) => { const p = place.get(s); Object.assign(p, { x: p.mx, y: p.my, r: p.mr, a: 1 }); });
    else {
      const [, of, names] = WAYS[way], groups = names.map((name, i) => ({ name, all: list.filter((s) => of(s) === i) })).filter((g) => g.all.length), columns = groups.map((g) => Math.ceil(g.all.length / rows)), used = columns.reduce((a, b) => a + b, 0), apart = Math.min(46, (W - 88 - used * (cw + gap)) / Math.max(1, groups.length - 1)); let x = (W - used * (cw + gap) - apart * (groups.length - 1)) / 2, y = 4;
      groups.forEach((g, n) => {
        // Beside each other; on a narrow screen under each other, a few slips in a row.
        const left = small ? (W - per * (cw + gap) + gap) / 2 : x; heads[n].style.transform = `translate(${left.toFixed(1)}px, ${small ? y : 8}px)`; heads[n].toggleAttribute('data-on', true); set(heads[n].firstElementChild, g.name); set(heads[n].lastElementChild, String(g.all.length));
        g.all.forEach((s, i) => Object.assign(place.get(s), small ? { x: left + (i % per) * (cw + gap), y: y + 26 + Math.floor(i / per) * rowH, r: 0, a: 1 } : { x: x + Math.floor(i / rows) * (cw + gap), y: top + (i % rows) * rowH, r: 0, a: 1 })); x += columns[n] * (cw + gap) + apart; y += 34 + Math.ceil(g.all.length / per) * rowH;
      });
    }
    press(keys, found ? -1 : way); const hits = found ? list.filter((s) => found.has(s)).length : 0; set(says, found ? `${hits} of ${list.length} sessions` : way ? `${list.length} sessions, ${['', 'sorted by project', 'what needs you comes first', 'sorted by machine'][way]}` : `${list.length} sessions, all over the place`);
  };
  const show = (w, text = '') => { way = w; word = text; arrange(); };
  const scene = {
    el, canvas: el.querySelector('canvas'), threshold: 0.2, still: 0,
    async layout(w, h, _phone, dpr) {
      W = w; H = h; small = w < 1000; per = w < 600 ? 3 : 6; ch = small ? 27 : 32; const rows = Math.floor((H - 58) / (ch + 7)), most = () => Math.max(...WAYS.slice(1).map(([, of, names]) => names.reduce((n, _, i) => n + Math.ceil(list.filter((s) => of(s) === i).length / rows), 0)));
      // As many slips as there is room for, each wide enough to read its name.
      if (small) { list = PROJECTS.flatMap((_, p) => ALL.filter((s) => s.p === p ).slice(0, 2 * per)); cw = Math.floor((W - 32) / per - 5); } else for (let share = 1; share > 0.3; share -= 0.04) { list = ALL.filter((s, i) => hash(i, 21) < share || s.title === 'Checkout retry' || s.title === 'Docs refresh'); cw = Math.floor(Math.min(176, (W - 96 - 6 * 16) / most() - 7)); if (cw >= 132) break; }
      const ids = [...new Set(list.map((s) => s.agent))].filter((id) => MARKS[id]), fills = isDark() ? { claude: '#e58a63', antigravity: '#7c9cff' } : { claude: '#b4512a', antigravity: '#2f5bd8' }; art = new Map(await Promise.all(ids.map(async (id) => [id, await bitmap(id, 28, fills[id] ?? (isDark() ? '#ebe7e1' : '#24211d'))])));
      slips = new Map(list.map((s) => [s, paint(s, dpr, art.get(s.agent))]));
      list.forEach((s, i) => { const u = hash(i, 11), v = hash(i, 12), p = { mx: -cw * 0.4 + u * (W - cw * 0.2), my: 8 + v * (H - ch - 16), mr: (hash(i, 13) - 0.5) * 0.7 }; const old = place.get(s); place.set(s, { px: p.mx, py: p.my, pr: p.mr, pa: 1, ...(old ? { px: old.px, py: old.py, pr: old.pr, pa: old.pa } : {}), ...p, late: hash(i, 14) }); });
      arrange(); if (STILL) list.forEach((s) => { const p = place.get(s); Object.assign(p, { px: p.x, py: p.y, pr: p.r, pa: p.a }); });
    },
    frame(c, t, dt) {
      if (!STILL && !held) {
        const now = (t + 1.6) % 27, n = now < 2 ? 0 : now < 9 ? 1 : now < 15 ? 2 : now < 20 ? 3 : 4;
        if (n < 4 && n !== step) { step = n; input.value = ''; show(n); } else if (n === 4) { const text = FIND.slice(0, Math.floor((now - 20) / 0.3) + 1); step = 4; if (text !== input.value) { input.value = text; show(way, text); } }
      }
      const k = STILL ? 1 : clamp(dt * 7);
      for (const s of list) {
        const p = place.get(s), q = STILL ? 1 : k * (0.5 + p.late); p.px += (p.x - p.px) * q; p.py += (p.y - p.py) * q; p.pr += (p.r - p.pr) * q; p.pa += (p.a - p.pa) * q;
        c.globalAlpha = p.pa; if (Math.abs(p.pr) > 0.004) { c.save(); c.translate(p.px + cw / 2, p.py + ch / 2); c.rotate(p.pr); c.drawImage(slips.get(s), -cw / 2 - 4, -ch / 2 - 3, cw + 8, ch + 10); c.restore(); } else c.drawImage(slips.get(s), Math.abs(p.x - p.px) < 0.3 ? Math.round(p.x) - 4 : p.px - 4, Math.abs(p.y - p.py) < 0.3 ? Math.round(p.y) - 3 : p.py - 3, cw + 8, ch + 10);
      }
      c.globalAlpha = 1;
    },
  };
  keys.forEach((key, i) => { key.onclick = () => { held = true; input.value = ''; show(i); if (STILL) scene.redraw(); }; });
  input.onfocus = () => { held = true; }; input.oninput = () => { held = true; show(way || 1, input.value); if (STILL) scene.redraw(); };
  return run(scene);
}
