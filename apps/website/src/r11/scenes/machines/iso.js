// Computers drawn from above and to the side: x runs down to the right, y down to the left, z up. Every point goes through at().
export const AX = 0.87, AY = 0.44;
/** The floor place under a point on the canvas. */
export const placeOf = (u, v) => [(u / AX + v / AY) / 2, (v / AY - u / AX) / 2];

export function pen(c, k, P) {
  const at = (x, y, z = 0) => [(x - y) * AX * k, (x + y) * AY * k - z * k];
  const face = (points, fill) => { c.fillStyle = fill; c.beginPath(); points.forEach((p, i) => { const [x, y] = at(...p); if (i) c.lineTo(x, y); else c.moveTo(x, y); }); c.closePath(); c.fill(); };
  /** A block with its corner at x, y: the lid, the side that faces left and the side that faces right. */
  const block = (x, y, z, w, d, h, [top, left, right] = P.body) => {
    face([[x, y + d, z], [x + w, y + d, z], [x + w, y + d, z + h], [x, y + d, z + h]], left); face([[x + w, y, z], [x + w, y + d, z], [x + w, y + d, z + h], [x + w, y, z + h]], right);
    face([[x, y, z + h], [x + w, y, z + h], [x + w, y + d, z + h], [x, y + d, z + h]], top);
  };
  /** A flat rectangle on the side that faces left. */
  const front = (x, y, z, w, h, fill) => face([[x, y, z], [x + w, y, z], [x + w, y, z + h], [x, y, z + h]], fill);
  const line = (points, stroke, width = 1) => { c.strokeStyle = stroke; c.lineWidth = width; c.beginPath(); points.forEach((p, i) => { const [x, y] = at(...p); if (i) c.lineTo(x, y); else c.moveTo(x, y); }); c.stroke(); };
  /** A screen: dark, or lit with a few lines of work that move on with the time. */
  const screen = (x, y, z, w, h, lit, t, hue) => {
    front(x, y, z, w, h, lit > 0.02 ? P.screen : P.off); if (lit <= 0.02) return; const a = c.globalAlpha; c.globalAlpha = a * lit;
    for (let i = 0; i < 5; i++) { const n = Math.floor(t * 1.4) + i, long = 0.3 + (((n * 37) % 11) / 11) * 0.5; front(x + w * 0.1, y + 0.1, z + h * (0.76 - i * 0.15), w * long, h * 0.06, i === 4 ? hue : P.text); }
    c.globalAlpha = a;
  };
  const DRAW = {
    laptop(t, lit, hue, lid = 1) {
      const a = 0.04 + lid * 1.6, w = 88, d = 58; block(-w / 2, -d / 2, 0, w, d, 5); if (lid > 0.4) face([[-30, 14, 5.2], [30, 14, 5.2], [30, -14, 5.2], [-30, -14, 5.2]], P.keys);
      // The lid turns on the back edge: a flat plate whose far edge goes up as it opens.
      const y0 = -d / 2, up = Math.sin(a) * 58, back = Math.cos(a) * 58, p = (x, v) => [x, y0 + back * v, 5 + up * v + 0.6];
      face([p(-w / 2, 0), p(w / 2, 0), p(w / 2, 1), p(-w / 2, 1)], lid > 0.5 ? P.rim : P.body[0]);
      if (lid > 0.5) { face([p(-w / 2 + 4, 0.06), p(w / 2 - 4, 0.06), p(w / 2 - 4, 0.95), p(-w / 2 + 4, 0.95)], lit > 0.02 ? P.screen : P.off); const was = c.globalAlpha; c.globalAlpha = was * lit * lid; for (let i = 0; i < 5; i++) { const n = Math.floor(t * 1.4) + i, long = 14 + ((n * 37) % 11) * 4; face([p(-w / 2 + 12, 0.8 - i * 0.14), p(-w / 2 + 12 + long, 0.8 - i * 0.14), p(-w / 2 + 12 + long, 0.75 - i * 0.14), p(-w / 2 + 12, 0.75 - i * 0.14)], i === 4 ? hue : P.text); } c.globalAlpha = was; }
    },
    desktop(t, lit, hue) { block(30, -34, 0, 24, 56, 58); front(35, 22.1, 46, 14, 4, P.slot); block(-46, -10, 0, 34, 24, 3); block(-32, -2, 3, 6, 5, 12); block(-68, -2, 15, 84, 5, 52); screen(-65, 3.1, 18, 78, 46, lit, t, hue); },
    /** Two disks and a green light: the small server at home. */
    home(t, lit, hue) { block(-26, -28, 0, 52, 56, 56); [0, 1].forEach((i) => { front(-21, 28.1, 7 + i * 24, 42, 20, P.slot); front(-17, 28.2, 11 + i * 24, 20, 3, P.rim); front(13, 28.2, 11 + i * 24, 4, 4, lit > 0.02 ? hue : P.live); }); },
    rack(t, lit, hue) { const h = 128; block(-28, -30, 0, 56, 60, h); for (let i = 0; i < 8; i++) { front(-23, 30.1, 8 + i * 14.5, 46, 10, P.slot); for (let n = 0; n < 4; n++) if (((Math.floor(t * 3 + i * 1.7) + n * 3 + i) % 5) > (lit > 0.02 ? 0 : 2)) front(-19 + n * 7, 30.2, 11.5 + i * 14.5, 3.6, 3.2, lit > 0.02 && n < 3 ? hue : P.live); } },
    /** A sandbox: a glass box, and what works in it is locked in. */
    box(t, lit, hue) { const s = 58; c.globalAlpha *= 0.9; face([[-s / 2, -s / 2, 0], [s / 2, -s / 2, 0], [s / 2, s / 2, 0], [-s / 2, s / 2, 0]], lit > 0.02 ? `${hue}55` : P.glass); c.globalAlpha /= 0.9;
      line([[-s / 2, -s / 2, 0], [-s / 2, -s / 2, s]], P.edge); line([[-s / 2, s / 2, 0], [-s / 2, -s / 2, 0], [s / 2, -s / 2, 0]], P.edge); },
    boxFront() { const s = 58; block(-s / 2, -s / 2, 0, s, s, s, [P.glass, P.glass, P.glass2]); line([[-s / 2, s / 2, 0], [s / 2, s / 2, 0], [s / 2, -s / 2, 0], [s / 2, -s / 2, s], [-s / 2, -s / 2, s], [-s / 2, s / 2, s], [-s / 2, s / 2, 0]], P.edge); line([[s / 2, s / 2, 0], [s / 2, s / 2, s], [s / 2, -s / 2, s]], P.edge); line([[s / 2, s / 2, s], [-s / 2, s / 2, s]], P.edge); },
    /** A cloud computer has no place on the floor: three slabs in the air over their shadow. */
    cloud(t, lit, hue) { c.globalAlpha *= 0.5; face([[-32, -32, 0], [32, -32, 0], [32, 32, 0], [-32, 32, 0]], P.shadow); c.globalAlpha /= 0.5; for (let i = 0; i < 3; i++) { const z = 34 + i * 25 + Math.sin(t * 1.1 + i * 0.7) * 3; block(-32, -32, z, 64, 64, 13, P.sky); front(-25, 32.1, z + 4.5, 20 + lit * 22, 4, lit > 0.02 ? hue : P.live); } },
    /** An older computer in somebody else's office. */
    old(t, lit, hue) { block(-32, -26, 0, 64, 50, 18); front(8, 24.1, 7, 18, 4, P.slot); block(-28, -24, 18, 56, 44, 50); screen(-22, 20.1, 26, 44, 36, lit, t, hue); },
  };
  return { at, face, block, front, line, DRAW };
}
