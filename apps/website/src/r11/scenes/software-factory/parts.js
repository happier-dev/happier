// What the halls of the factory are drawn with: the robots with an agent's logo for a face, you, and the piece every station works on,
// from an issue to a pull request. All of it on a canvas, in one paint for both themes.
import { TAU, bitmap } from '../scene.js';
import { person } from '../teams/people.js';

export const PAINT = { claude: '#e5794e', codex: '#e2ded4', antigravity: '#5b82f2', opencode: '#c9b99b', cursor: '#9fb3a6', grok: '#a9a4bd' };
export const NAMES = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', opencode: 'OpenCode', cursor: 'Cursor', grok: 'Grok' };
const FACE = { claude: '#f09a72', codex: '#f6f3ec', antigravity: '#8fabff', opencode: '#eee3cd', cursor: '#dfeae2', grok: '#e4e0f2' }, INK = '#1d2140';
export const C = { ink: INK, paper: '#fffaf0', coral: '#e9795a', deep: '#c65d43', cream: '#ffe9cd', navy: '#27305e', night: '#1b2146', teal: '#2fa394', sun: '#f4b942', red: '#e0523f', green: '#2f9e64', blue: '#2f66c4', metal: '#7b84a8' };

/** A person from the Teams page as a picture; `asleep` closes the eyes. */
const picture = (svg, px) => { const im = new Image(); im.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.replace('<svg', `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px * 1.1}"`))}`; return im.decode().then(() => im, () => im); };
const SHUT = '<g><path d="M47.5 53q4 3.5 8 0M64.5 53q4 3.5 8 0" fill="none" stroke="#221d1b" stroke-width="2.2" stroke-linecap="round"/></g><path d="M54 66';
export const you = async (px, who = 'maya') => { const svg = person(who); return { awake: await picture(svg, px), asleep: await picture(svg.replace(/<g class="pp__e">.*?<\/g><path d="M54 66/, SHUT), px) }; };
/** Logos as faces (light, on a dark screen) and in ink (`-ink`, on paper). */
export async function logos(px, inked = ['github', 'linear', 'sentry', 'posthog', 'jira']) {
  const jobs = [...Object.keys(FACE).map((id) => [id, id, FACE[id]]), ...inked.map((id) => [id, id, INK])];
  return Object.fromEntries(await Promise.all(jobs.map(async ([key, id, fill]) => [key, await bitmap(id, Math.round(px), fill)])));
}

export const box = (c, x, y, w, h, fill, r = 0) => { c.fillStyle = fill; c.beginPath(); c.roundRect(x, y, w, h, r); c.fill(); };
export const disc = (c, x, y, r, fill) => { c.fillStyle = fill; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill(); };
export const oval = (c, x, y, a, b, fill) => { c.fillStyle = fill; c.beginPath(); c.ellipse(x, y, a, b, 0, 0, TAU); c.fill(); };
export const poly = (c, pts, fill) => { c.fillStyle = fill; c.beginPath(); pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); c.closePath(); c.fill(); };
export const line = (c, pts, colour, wide) => { c.strokeStyle = colour; c.lineWidth = wide; c.lineCap = c.lineJoin = 'round'; c.beginPath(); pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); c.stroke(); };
export const words = (c, text, x, y, size, fill, { align = 'center', weight = 600, font = 'Inter, sans-serif' } = {}) => { c.font = `${weight} ${size}px ${font}`; c.textAlign = align; c.textBaseline = 'middle'; c.fillStyle = fill; c.fillText(text, x, y); };
export const tick = (c, x, y, r, fill = C.green) => { disc(c, x, y, r, fill); line(c, [[x - r * 0.42, y + r * 0.04], [x - r * 0.1, y + r * 0.36], [x + r * 0.46, y - r * 0.3]], '#fff', r * 0.24); };
export const cross = (c, x, y, r, fill = C.red) => { disc(c, x, y, r, fill); for (const s of [-1, 1]) line(c, [[x - r * 0.36, y - s * r * 0.36], [x + r * 0.36, y + s * r * 0.36]], '#fff', r * 0.24); };

/** A robot seen from the front, its feet (or the edge it stands behind) at y. `s` is its height; `arms` are two points its hands reach for,
 *  `lean` tips it, `rest` lets its screen go dim. */
export function robot(c, id, x, y, s, faces, { arms = null, lean = 0, rest = 0, legs = false } = {}) {
  const u = s / 100, coat = PAINT[id]; c.save(); c.translate(x, y); c.rotate(lean); c.scale(u, u);
  if (legs) { box(c, -17, -14, 12, 14, '#2c2f45', 4); box(c, 5, -14, 12, 14, '#2c2f45', 4); }
  const foot = legs ? -10 : 0; box(c, -25, -46, 50, 46 + foot, coat, [15, 15, legs ? 9 : 0, legs ? 9 : 0]); c.fillStyle = 'rgba(20,16,40,.13)'; c.fillRect(-25, -12 + foot, 50, 5);
  box(c, -7, -52, 14, 9, '#2c2f45'); line(c, [[0, -96], [0, -103]], '#2c2f45', 3); disc(c, 0, -105, 4, coat); box(c, -31, -97, 62, 47, coat, 15); box(c, -25.5, -91.5, 51, 36, '#1a1c2e', 10);
  if (faces?.[id]) { c.globalAlpha *= 1 - rest * 0.65; c.drawImage(faces[id], -13, -86.5, 26, 26); c.globalAlpha /= 1 - rest * 0.65; }
  c.restore();
  if (arms) for (const [i, [ax, ay]] of arms.entries()) { const sx = x + (i ? 23 : -23) * u, sy = y - 34 * u, mx = (sx + ax) / 2 + (i ? 9 : -9) * u, my = Math.max(sy, ay) + 7 * u; c.strokeStyle = coat; c.lineWidth = 9 * u; c.lineCap = 'round'; c.beginPath(); c.moveTo(sx, sy); c.quadraticCurveTo(mx, my, ax, ay); c.stroke(); disc(c, ax, ay, 6.5 * u, '#2c2f45'); }
}

const CODE = [['#f0a07c', 0, 13], ['#8fd3ff', 0, 9], ['#e9e6f5', 11, 15], ['#9fe0b8', 5, 18], ['#f4b942', 5, 10], ['#e9e6f5', 17, 9], ['#f0a07c', 0, 11]];
/** The piece on the belt, standing on y and about 60 wide. 0 an issue, 1 a plan, 2 code, 3 tested, 4 reviewed, 5 with its preview, 6 a pull
 *  request. `from` is where the issue came from; `bad` is a piece whose test failed. */
export function piece(c, stage, x, y, s, faces, { from = 'github', bad = false, squash = 1 } = {}) {
  const u = s / 60; c.save(); c.translate(x, y); c.scale(u * (2 - squash), u * squash);
  // A thin edge, so paper is seen on a white page, too.
  const edge = (w, h, r) => { c.strokeStyle = 'rgba(50,36,20,.24)'; c.lineWidth = 1.2; c.beginPath(); c.roundRect(-w / 2, -h, w, h, r); c.stroke(); };
  if (stage === 0) { box(c, -27, -44, 54, 44, C.paper, 5); edge(54, 44, 5); if (faces?.[from]) c.drawImage(faces[from], -21, -38, 15, 15); line(c, [[0, -31], [19, -31]], '#c3b9a6', 3); line(c, [[-20, -16], [19, -16]], '#d9d0be', 3); line(c, [[-20, -8], [6, -8]], '#d9d0be', 3); disc(c, 23, -42, 6.5, C.red); }
  if (stage === 1) { box(c, -28, -46, 56, 46, C.blue, 4); c.strokeStyle = 'rgba(255,255,255,.2)'; c.lineWidth = 1; c.beginPath(); for (let i = 1; i < 6; i++) { c.moveTo(-28 + i * 9.3, -46); c.lineTo(-28 + i * 9.3, 0); } for (let i = 1; i < 5; i++) { c.moveTo(-28, -46 + i * 9.2); c.lineTo(28, -46 + i * 9.2); } c.stroke(); for (let i = 0; i < 3; i++) { c.strokeStyle = '#fff'; c.lineWidth = 2; c.strokeRect(-20, -39 + i * 12.5, 7, 7); line(c, [[-7, -35.5 + i * 12.5], [19 - i * 6, -35.5 + i * 12.5]], '#fff', 2.6); } }
  if (stage >= 2 && stage <= 4) { box(c, -29, -48, 58, 48, '#20243f', 6); box(c, -29, -48, 58, 9, '#3c4370', [6, 6, 0, 0]); for (let i = 0; i < 3; i++) disc(c, -23 + i * 6, -43.5, 1.7, ['#f0a07c', C.sun, '#9fe0b8'][i]); CODE.slice(0, 6).forEach(([hue, a, w], i) => { const row = [0, 1, 1, 2, 3, 3][i]; line(c, [[-22 + a, -33 + row * 8.5], [-22 + a + w, -33 + row * 8.5]], hue, 3.2); }); }
  if (stage === 3 || stage === 4) (bad ? cross : tick)(c, 24, -46, 10);
  if (stage === 4) { disc(c, -23, -5, 11, C.sun); for (const d of [-5, 5]) poly(c, [[-23 + d - 4, 3], [-23 + d + 4, 3], [-23 + d + 5, 15], [-23 + d, 11], [-23 + d - 5, 15]], '#d8952a'); disc(c, -23, -5, 7, '#ffe3a1'); }
  if (stage === 5) { box(c, -34, -54, 68, 54, C.paper, 6); edge(68, 54, 6); box(c, -34, -54, 68, 10, '#d9e2f3', [6, 6, 0, 0]); box(c, -27, -51, 40, 4.5, '#fff', 2); for (let i = 0; i < 7; i++) box(c, -28 + i * 8, -40, 8, 11, i % 2 ? '#fff1dc' : C.coral, [0, 0, 4, 4]); box(c, -28, -28, 56, 22, '#ffe3b8'); box(c, -22, -24, 22, 18, '#8a5230', 2); oval(c, -11, -13, 8, 4, C.sun); box(c, 7, -24, 14, 18, C.teal, 2); disc(c, 28, -49, 3, '#37c978'); }
  if (stage === 6) { box(c, -31, -50, 62, 50, C.paper, 6); edge(62, 50, 6); box(c, -31, -50, 7, 50, C.green, [6, 0, 0, 6]); c.strokeStyle = C.green; c.lineWidth = 2.6; for (const [px, py] of [[-14, -38], [-14, -14], [2, -14]]) { c.beginPath(); c.arc(px, py, 3.6, 0, TAU); c.stroke(); } line(c, [[-14, -34], [-14, -18]], C.green, 2.6); c.beginPath(); c.moveTo(2, -18); c.lineTo(2, -30); c.quadraticCurveTo(2, -38, -6, -38); c.stroke(); line(c, [[12, -36], [23, -36]], '#c3b9a6', 3); line(c, [[12, -27], [20, -27]], '#d9d0be', 3); tick(c, 20, -11, 7); }
  c.restore();
}
