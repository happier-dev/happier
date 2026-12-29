// The porcelain and the elephant of the sandbox scene, drawn on a canvas.
import { TAU, lerp } from '../../../scenes/scene.js';
import { box, disc, line } from '../../../scenes/software-factory/parts.js';

const WHITE = '#fdfcf7', BLUE = '#2f62b5', SOFT = '#a9c0e4', GOLD = '#f2b53a';
/** A piece of porcelain, 60 wide and standing on y 0. */
export function china(c, kind, rim = BLUE) {
  const band = (y, h, hue) => { c.save(); c.clip(); c.fillStyle = hue; c.fillRect(-40, y, 80, h); c.restore(); }, flower = (x, y, r) => { for (let i = 0; i < 6; i++) disc(c, x + Math.cos((i * TAU) / 6) * r, y + Math.sin((i * TAU) / 6) * r, r * 0.52, rim); disc(c, x, y, r * 0.45, GOLD); };
  c.fillStyle = WHITE; c.strokeStyle = rim; c.lineCap = 'round';
  if (kind === 0) { disc(c, 0, -31, 30, WHITE); c.lineWidth = 3.4; c.beginPath(); c.arc(0, -31, 26, 0, TAU); c.stroke(); c.lineWidth = 1.4; c.strokeStyle = SOFT; c.beginPath(); c.arc(0, -31, 18.5, 0, TAU); c.stroke(); flower(0, -31, 7.5); }
  if (kind === 1) { c.lineWidth = 5; c.strokeStyle = WHITE; c.beginPath(); c.arc(20, -22, 9, -1.3, 1.5); c.stroke(); c.beginPath(); c.moveTo(-22, -36); c.lineTo(20, -36); c.quadraticCurveTo(20, -5, 6, -5); c.lineTo(-8, -5); c.quadraticCurveTo(-22, -5, -22, -36); c.fill(); band(-32, 5, rim); flower(-1, -18, 4.6); box(c, -27, -5, 52, 5, SOFT, 3); }
  if (kind === 2) { c.lineWidth = 5; c.strokeStyle = WHITE; c.beginPath(); c.arc(-24, -25, 11, 1.2, 5); c.stroke(); c.beginPath(); c.moveTo(18, -16); c.quadraticCurveTo(28, -20, 31, -38); c.lineTo(37, -37); c.quadraticCurveTo(34, -8, 16, -6); c.fill(); c.beginPath(); c.ellipse(0, -23, 25, 23, 0, 0, TAU); c.fill(); band(-43, 7, rim); flower(0, -20, 7); disc(c, 0, -49, 4.5, rim); }
  if (kind === 3) { c.beginPath(); c.moveTo(-9, -78); c.lineTo(9, -78); c.quadraticCurveTo(6, -64, 8, -58); c.bezierCurveTo(30, -44, 24, -10, 12, 0); c.lineTo(-12, 0); c.bezierCurveTo(-24, -10, -30, -44, -8, -58); c.quadraticCurveTo(-6, -64, -9, -78); c.fill(); band(-62, 6, rim); flower(0, -32, 8.5); c.save(); c.fillStyle = rim; c.fillRect(-13, -5, 26, 5); c.restore(); }
  if (kind === 4) for (let i = 0; i < 4; i++) { const y = -i * 11; c.fillStyle = WHITE; c.beginPath(); c.moveTo(-26, y - 15); c.lineTo(26, y - 15); c.quadraticCurveTo(22, y, 9, y); c.lineTo(-9, y); c.quadraticCurveTo(-22, y, -26, y - 15); c.fill(); c.fillStyle = i % 2 ? SOFT : rim; c.fillRect(-26, y - 15, 52, 4); }
  if (kind === 5) { c.lineWidth = 5; c.strokeStyle = WHITE; c.beginPath(); c.arc(15, -35, 12, -1.6, 1.7); c.stroke(); c.beginPath(); c.moveTo(-20, -64); c.quadraticCurveTo(-8, -58, 14, -62); c.quadraticCurveTo(8, -46, 17, -30); c.quadraticCurveTo(22, -6, 10, 0); c.lineTo(-13, 0); c.quadraticCurveTo(-25, -6, -17, -32); c.quadraticCurveTo(-12, -46, -20, -64); c.fill(); band(-50, 5, rim); flower(-1, -23, 7); }
}
/** How tall each piece is. */
export const TALL = [62, 38, 54, 78, 50, 66];

/** The elephant walks to the right. (x, y) is the ground under it, `s` its height at the shoulder; `trunk` is where its tip points, seen from its head. */
export function elephant(c, x, y, s, a, { trunk, ears = 0, sad = 0, face, skin, step = 1 }) {
  const u = s / 100, [hue, dark, light] = skin, bob = Math.sin(a * 2) * 1.6 * step; c.save(); c.translate(x, y); c.scale(u, u); c.lineCap = c.lineJoin = 'round';
  const leg = (lx, ph, fill) => { const q = Math.sin(a + ph) * 12 * step, up = Math.max(0, Math.cos(a + ph)) * 7 * step; line(c, [[lx, -44 + bob], [lx + q * 0.4, -26 - up * 0.4], [lx + q, -12 - up]], fill, 25); for (let j = 0; j < 3; j++) disc(c, lx + q - 6 + j * 7, -2.6 - up, 2.7, light); };
  leg(-46, 0.4, dark); leg(30, 3.4, dark); line(c, [[-74, -74 + bob], [-88, -62], [-84 + Math.sin(a) * 7, -42]], dark, 4); line(c, [[-84 + Math.sin(a) * 7, -42], [-84 + Math.sin(a) * 9, -35]], dark, 8);
  leg(-60, 3.5, hue); leg(14, 0.5, hue); c.fillStyle = hue; c.beginPath(); c.moveTo(48, -64 + bob); c.bezierCurveTo(50, -116 + bob, -8, -118 + bob, -34, -110 + bob); c.bezierCurveTo(-72, -100 + bob, -82, -76 + bob, -74, -44 + bob); c.bezierCurveTo(-54, -22 + bob, 36, -24 + bob, 48, -64 + bob); c.fill();
  // Its cloth, with the maker's mark on it: this is an agent at work.
  c.save(); c.clip(); c.translate(-20, -76 + bob); box(c, -27, -50, 54, 76, '#d4623a', 6); box(c, -27, 18, 54, 8, GOLD); c.restore(); if (face) c.drawImage(face, -36, -92 + bob, 32, 32); for (let i = 0; i < 6; i++) line(c, [[-44 + i * 9.6, -49 + bob], [-44 + i * 9.6, -43 + bob]], GOLD, 3);
  const nod = Math.sin(a + 0.6) * 3 * step + sad * 7, hx = 66, hy = -88 + bob + nod; line(c, [[hx - 2, hy - 26], [hx - 2, hy - 38]], '#2c2f45', 3); disc(c, hx - 2, hy - 41, 5, '#d4623a');
  c.fillStyle = hue; c.beginPath(); c.ellipse(hx, hy, 31, 29, 0, 0, TAU); c.fill(); const [tx, ty] = trunk; c.strokeStyle = hue; c.lineWidth = 17; c.beginPath(); c.moveTo(hx + 19, hy + 8); c.bezierCurveTo(hx + 36, hy + 34, lerp(hx + 26, hx + tx, 0.55), lerp(hy + 60, hy + ty, 0.6), hx + tx, hy + ty); c.stroke(); c.lineWidth = 1.6; c.strokeStyle = dark; for (let i = 0; i < 3; i++) { c.beginPath(); c.arc(hx + 23 + i * 3, hy + 14 + i * 8, 7, 0.3, 1.9); c.stroke(); }
  line(c, [[hx + 13, hy + 19], [hx + 20, hy + 34], [hx + 34, hy + 33]], '#fbf4e6', 6);
  c.fillStyle = dark; const f = ears * 9 + Math.sin(a) * 4 * step; c.beginPath(); c.moveTo(hx - 8, hy - 25 + sad * 6); c.bezierCurveTo(hx - 46 - f, hy - 40 + sad * 26, hx - 54 - f, hy + 18 + sad * 12, hx - 24, hy + 37 + sad * 10); c.bezierCurveTo(hx - 4, hy + 26, hx - 2, hy - 6, hx - 8, hy - 25 + sad * 6); c.fill();
  disc(c, hx + 12, hy - 4, 3.8, '#1c1712'); disc(c, hx + 13.3, hy - 5.4, 1.3, '#fff'); if (sad) line(c, [[hx + 5, hy - 13 + (1 - sad) * 3], [hx + 16, hy - 16 - sad * 2]], dark, 2.6); c.restore(); return [x + (hx + tx) * u, y + (hy + ty) * u];
}
