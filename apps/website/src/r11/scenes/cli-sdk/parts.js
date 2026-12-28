// What the CLI & SDK scenes share: code in its colours, a terminal that looks like one, and the robots that do the work.
import { bitmap } from '../scene.js';
import { box, disc, line } from '../software-factory/parts.js';

export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

/* Tiny, safe highlighter: text is escaped first, then only comments, strings, flags and leading commands are wrapped. */
const commentAt = (line, lang) => {
  if (lang === 'shell' || lang === 'text') { const m = line.match(/(^|\s)#/); return m ? m.index + m[1].length : -1; }
  const i = line.indexOf('//');
  return i >= 0 && !/['"][^'"]*$/.test(line.slice(0, i)) ? i : -1;
};
const hlLine = (line, lang) => {
  const at = commentAt(line, lang), body = at >= 0 ? line.slice(0, at) : line, tail = at >= 0 ? line.slice(at) : '';
  let html = '';
  if (lang === 'text') {
    const m = body.match(/^(\S+)(\s+)(.*)$/);
    html = m ? `<span class="cs-k">${esc(m[1])}</span>${m[2]}<span class="cs-d">${esc(m[3])}</span>` : esc(body);
  } else {
    html = body.split(/('[^']*'|"[^"]*")/g).map((p, i) => {
      if (i % 2 === 1) return `<span class="cs-s">${esc(p)}</span>`;
      let t = esc(p);
      if (lang === 'shell') t = t.replace(/(^|\s)(--?[a-z][\w-]*)/g, '$1<span class="cs-f">$2</span>').replace(/^(\s*)(happier|curl|jq|set|codex)\b/, '$1<span class="cs-k">$2</span>').replace(/(\|\s*)(jq)\b/g, '$1<span class="cs-k">$2</span>').replace(/(\$\(\s*)(happier)\b/g, '$1<span class="cs-k">$2</span>');
      if (lang === 'ts') t = t.replace(/\b(import|from|const|await|for|of|if|break|try|finally)\b/g, '<span class="cs-k">$1</span>');
      return t;
    }).join('');
  }
  return html + (tail ? `<span class="cs-c">${esc(tail)}</span>` : '');
};
export const highlight = (code, lang) => code.split('\n').map((l) => hlLine(l, lang)).join('\n');

/** A window's title bar: a terminal's or an editor's. */
export const bar = (title, end = '') => `<span class="cx-bar"><i></i><i></i><i></i><span>${title}</span>${end}</span>`;
/** A shell prompt. */
export const prompt = (dir) => `<b class="cx-dir">${dir}</b> <em class="cx-ps">$</em> `;

/* The robots: an agent's logo, or the mark of whatever runs your script, on a dark screen. */
export const COAT = { claude: '#e5794e', codex: '#e2ded4', opencode: '#c9b99b', antigravity: '#5b82f2', cursor: '#9fb3a6', github: '#8f7fd6', gitlab: '#ee8a4a', docker: '#5aa7dd' };
const FACE = { claude: '#f09a72', codex: '#f6f3ec', opencode: '#eee3cd', antigravity: '#8fabff', cursor: '#dfeae2', github: '#e8e2ff', gitlab: '#ffb27d', docker: '#9cd4ff' };
export const DARK = '#262a40';
export const faces = async (ids, px) => Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await bitmap(id, Math.round(px), FACE[id])])));
/** A robot with its feet at y, `s` high. `arms` are the points its two hands reach for; `eyes` shows eyes instead of its logo for a moment. */
export function robot(c, id, x, y, s, art, { arms = null, turn = 0, step = 0, helmet = 0, eyes = '' } = {}) {
  const u = s / 105, coat = COAT[id];
  c.save(); c.translate(x, y); if (turn) { c.translate(0, -52 * u); c.rotate(turn); c.translate(0, 52 * u); } c.scale(u, u);
  const swing = Math.sin(step) * 7; for (const d of [-1, 1]) box(c, d * 11 - 6 + d * swing * 0.3, -15 - Math.max(0, d * swing) * 0.7, 12, 15, DARK, 4);
  box(c, -25, -47, 50, 37, coat, [15, 15, 9, 9]); c.fillStyle = 'rgba(20,16,40,.13)'; c.fillRect(-25, -22, 50, 5);
  box(c, -7, -53, 14, 9, DARK); if (!helmet) { line(c, [[0, -97], [0, -103]], DARK, 3); disc(c, 0, -105, 4, coat); }
  box(c, -31, -98, 62, 47, coat, 15); box(c, -25.5, -92.5, 51, 36, '#1a1c2e', 10);
  if (eyes) { c.strokeStyle = c.fillStyle = FACE[id]; c.lineWidth = 4; c.lineCap = 'round'; for (const d of [-1, 1]) { c.beginPath(); if (eyes === 'glad') { c.arc(d * 11, -71, 5, Math.PI, 0); c.stroke(); } else if (eyes === 'shut') { c.moveTo(d * 16, -79); c.lineTo(d * 7, -74); c.lineTo(d * 16, -69); c.stroke(); } else { c.arc(d * 11, -74, 5, 0, 7); c.fill(); } } }
  else if (art?.[id]) c.drawImage(art[id], -13, -87.5, 26, 26);
  if (helmet) { c.fillStyle = '#d9402f'; c.beginPath(); c.arc(0, -84, 36, Math.PI, 0); c.closePath(); c.fill(); box(c, -36, -88, 72, 8, '#b2301f', 4); c.fillStyle = '#fff3dc'; c.beginPath(); c.moveTo(-8, -119); c.quadraticCurveTo(0, -121, 8, -119); c.lineTo(8, -88); c.lineTo(-8, -88); c.fill(); }
  c.restore();
  if (arms) for (const [i, [ax, ay]] of arms.entries()) { const sx = x + (i ? 23 : -23) * u, sy = y - 36 * u; c.strokeStyle = coat; c.lineWidth = 9 * u; c.lineCap = 'round'; c.beginPath(); c.moveTo(sx, sy); c.quadraticCurveTo((sx + ax) / 2 + (i ? 9 : -9) * u, Math.max(sy, ay) + 7 * u, ax, ay); c.stroke(); disc(c, ax, ay, 6.5 * u, DARK); }
}
export { box, disc, line };
export { oval, poly, words } from '../software-factory/parts.js';
/** The one line under a scene; it is written only when it changed. */
export const tell = (node, inner) => { if (node.said !== inner) { node.said = inner; node.innerHTML = inner; } };
