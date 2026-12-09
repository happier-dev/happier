import { armReveals, armCopy, isDark, reduced, onTheme } from './lab-shim.js';
import { createStage } from './stage.js';
import { paintDotIcon, DOT_ICONS } from './doticon.js';
import { planetDots, smileLight, smileSurface, smileCut, prep, drawDots, TINY, ringSvg, clamp, ART } from './badge-art.js';
import { QR } from './support-qr.js';

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const theme = () => (isDark() ? 'dark' : 'light');
export const ICON = {
    arrow: '<svg class="arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
    check: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 7 10 17l-5-5"/></svg>',
    plus: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
    minus: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14"/></svg>',
    github: '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.34-3.37-1.34-.45-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.61.07-.61 1 .07 1.53 1.03 1.53 1.03.9 1.53 2.34 1.09 2.91.83.09-.65.35-1.09.63-1.34-2.22-.25-4.55-1.11-4.55-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.64 0 0 .84-.27 2.75 1.02a9.6 9.6 0 0 1 5 0c1.91-1.29 2.75-1.02 2.75-1.02.55 1.37.2 2.39.1 2.64.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.68-4.57 4.93.36.31.68.92.68 1.85v2.74c0 .27.18.58.69.48A10 10 0 0 0 12 2Z"/></svg>',
};
export const q = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : new URLSearchParams();

export function boot() {
    const repaints = [];
    const paintIcons = () =>
        $$('canvas[data-dot-icon]').forEach((c) => {
            const key = c.dataset.dotIcon;
            if (!key || !DOT_ICONS[key]) return;
            paintDotIcon(c, DOT_ICONS[key], {
                size: +(c.dataset.size || 40),
                theme: theme(),
                pitch: +(c.dataset.pitch || (+(c.dataset.size || 40) < 40 ? 1.8 : 2.4)),
                depth: +(c.dataset.depth || 0.9),
                accent: +(c.dataset.accent || 0.5),
            });
        });
    repaints.push(paintIcons);
    const all = () => repaints.forEach((f) => f(theme()));
    onTheme(() => all());
    const setQuiet = () => {};
    const ready = () => {
        all();
        armReveals();
        armCopy();
    };
    return { field: { set() {}, setQuiet() {} }, sky: { set() {} }, onRepaint: (f) => repaints.push(f), ready, setQuiet };
}

// Lab state bar is omitted on production happier.dev
export function stateBar() {}

export function armCheckout(root = document) {
    $$('[data-checkout]', root).forEach((a) => {
        if (a.dataset.checkoutWired) return;
        a.dataset.checkoutWired = '1';
        a.setAttribute('data-open-waitlist', 'checkout');
    });
}

const PLANET = () => ({
    style: 'glyph',
    cell: isDark() ? 13 : 13.5,
    grid: [8, 16],
    lattice: 1,
    latticePitch: 4,
    fill: isDark() ? { disc: 0.2, halo: 0.92, density: 0.62, edge: 0.93 } : { disc: 0.26, halo: 0.95, density: 0.62, edge: 0.93 },
    body: isDark() ? 0.05 : 0.1,
    limb: 0,
    fleck: 0.045,
    detail: 1.4,
    bandGain: 1,
    spinRate: 0.014,
    drift: 0.6,
    glyphInside: true,
    calm: 1.1,
    jobMs: 40,
    lean: 0.5,
    lens: 1,
});
const lowGeo = (W, H) => {
    const R = Math.max(W * (W < 700 ? 0.95 : 0.62), H * 0.85);
    return { cx: W / 2, cy: H * (W < 700 ? 0.86 : 0.84) + R, R };
};
export function mountPlanetStage(host, { geo = lowGeo, surface = [3.3, 3.2, 0.3], atmosphere = 0.55 } = {}) {
    if (!host) return null;
    const stage = createStage(host, {
        ...PLANET(),
        geo,
        comp: 'horizon',
        light: 'off',
        sun: [0.05, -0.8, 0.5],
        surface,
        haloPack: 0.5,
        reach: 24,
        productInk: true,
        paperBloom: 0.5,
        theme: theme(),
        motion: !reduced(),
        atmosphere,
    });
    onTheme((t) => stage.set({ ...PLANET(), theme: t, relayout: true }));
    return stage;
}

export function qrSvg(n) {
    const m = QR[n];
    if (!m) return '';
    const S = m.size;
    let cells = '';
    const inFinder = (x, y) => (x < 7 && y < 7) || (x >= S - 7 && y < 7) || (x < 7 && y >= S - 7);
    for (let y = 0; y < S; y++)
        for (let x = 0; x < S; x++)
            if (m.rows[y][x] === '1' && !inFinder(x, y)) cells += `<circle cx="${x + 0.5}" cy="${y + 0.5}" r=".46"/>`;
    const finder = (x, y) =>
        `<path fill-rule="evenodd" d="M${x + 1.6} ${y}h3.8a1.6 1.6 0 0 1 1.6 1.6v3.8a1.6 1.6 0 0 1-1.6 1.6h-3.8a1.6 1.6 0 0 1-1.6-1.6v-3.8a1.6 1.6 0 0 1 1.6-1.6Zm.2 1h3.4a.8.8 0 0 1 .8.8v3.4a.8.8 0 0 1-.8.8h-3.4a.8.8 0 0 1-.8-.8v-3.4a.8.8 0 0 1 .8-.8Z"/><rect x="${x + 2}" y="${y + 2}" width="3" height="3" rx=".7"/>`;
    return `<svg viewBox="0 0 ${S} ${S}" fill="#1c1a17" role="img" aria-label="QR code for happier.dev/s/${n}">${cells}${finder(0, 0)}${finder(S - 7, 0)}${finder(0, S - 7)}</svg>`;
}

export function passHtml({ edition = 'supporter', number = null, name = 'You', since = 'Today', w = 320 } = {}) {
    const paper = edition === 'supporter';
    const logo = paper ? '/r11/assets/logotype-dark.png' : '/r11/assets/logotype-light.png';
    const label = number
        ? `Happier ${paper ? 'Supporter' : 'Plus'} pass, number ${number}, ${name}, since ${since}`
        : `Happier ${paper ? 'Supporter' : 'Plus'} pass, not joined yet`;
    return `<article class="pass pass--${edition}" style="--w:${w}px" role="img" aria-label="${label}" data-pass="${edition}">
    <canvas class="pass__art" aria-hidden="true"></canvas>
    <div class="pass__top"><img src="${logo}" alt="" width="80" height="20"><span>${paper ? 'Supporter' : 'Plus'}</span></div>
    <div class="pass__no"><small>Supporter number</small>${number ?? '<span style="opacity:.42">····</span>'}</div>
    <div class="pass__fields"><div><small>Name</small><b>${name}</b></div><div><small>Since</small><b>${since}</b></div></div>
    <div class="pass__foot">${
        number
            ? `<small>happier.dev/s/${number}</small>${QR[number] ? `<div class="pass__qr">${qrSvg(number)}</div>` : `<div class="pass__qr pass__qr--blank">${TINY.smile(22, { label: '' })}</div>`}`
            : `<small>Your number comes here</small><div class="pass__qr pass__qr--blank">${TINY.smile(22, { label: '' })}</div>`
    }</div>
  </article>`;
}

export function paintPasses(root = document) {
    $$('.pass', root).forEach((el) => {
        const cv = $('.pass__art', el);
        const W = el.clientWidth;
        const H = el.clientHeight;
        if (!W || !cv) return;
        const c = prep(cv, W, H, { css: false });
        const plus = el.dataset.pass === 'plus';
        const scheme = plus ? 'night' : 'paper';
        const r = W * 0.62;
        const cx = W * 0.5;
        const cy = W * 0.4;
        const pitch = Math.max(2, W / 86);
        const lit = plus ? 0.3 : 0.15;
        const dots = planetDots({ r, pitch, light: smileLight(lit), surface: smileSurface(lit), cut: smileCut(lit), scheme, detail: 0.3, night: plus ? 0.26 : 0.16, halo: 0.34, reach: 11 });
        c.save();
        drawDots(c, dots, cx, cy);
        c.restore();
    });
}

export function armTilt(root = document) {
    if (reduced() || !window.matchMedia?.('(hover: hover) and (pointer: fine)').matches) return;
    const targets = $$('.tilt', root);
    if (!targets.length) return;
    const states = [];
    const invalidate = () => {
        for (const s of states) s.rectDirty = true;
    };
    window.addEventListener('scroll', invalidate, { passive: true });
    window.addEventListener('resize', invalidate, { passive: true });
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) return;
        for (const s of states) {
            if (s.raf) {
                cancelAnimationFrame(s.raf);
                s.raf = 0;
            }
        }
    });
    targets.forEach((t) => {
        const s = { rect: null, rectDirty: true, raf: 0, x: 0, y: 0 };
        states.push(s);
        const apply = () => {
            s.raf = 0;
            if (document.hidden) return;
            if (!s.rect || s.rectDirty) {
                s.rect = t.getBoundingClientRect();
                s.rectDirty = false;
            }
            const b = s.rect;
            if (!b.width || !b.height) return;
            const x = (s.x - b.left) / b.width;
            const y = (s.y - b.top) / b.height;
            t.classList.add('is-live');
            t.style.setProperty('--ry', `${(x - 0.5) * 10}deg`);
            t.style.setProperty('--rx', `${(0.5 - y) * 8}deg`);
            t.style.setProperty('--mx', `${x * 100}%`);
            t.style.setProperty('--my', `${y * 100}%`);
            t.style.setProperty('--sheen', '1');
        };
        t.addEventListener(
            'pointermove',
            (e) => {
                s.x = e.clientX;
                s.y = e.clientY;
                if (!s.raf) s.raf = requestAnimationFrame(apply);
            },
            { passive: true },
        );
        t.addEventListener('pointerleave', () => {
            if (s.raf) {
                cancelAnimationFrame(s.raf);
                s.raf = 0;
            }
            s.rectDirty = true;
            t.classList.remove('is-live');
            t.style.setProperty('--ry', '0deg');
            t.style.setProperty('--rx', '0deg');
            t.style.setProperty('--sheen', '0');
        });
    });
}

export const avatar = (size, initials = 'YN', ring = true, bg = '#3f3d4a') =>
    `<span class="av" style="width:${size}px;height:${size}px;--av-bg:${bg};font-size:${Math.round(size * 0.38)}px">${initials}${ring ? ringSvg(size) : ''}</span>`;

const shade = (hex) => {
    const n = parseInt(hex.slice(1), 16);
    const k = 0.82;
    return `rgb(${(((n >> 16) & 255) * k) | 0},${(((n >> 8) & 255) * k * 0.86) | 0},${((n & 255) * k * 0.8) | 0})`;
};

export function paintOrbits(canvas) {
    if (!canvas?.parentElement) return;
    const size = canvas.parentElement.clientWidth;
    if (!size) return;
    const c = prep(canvas, size, size, { css: false });
    const dark = isDark();
    const cx = size / 2;
    const rings = [
        [0.21, ART.pale, 1],
        [0.335, ART.amber, 0.9],
        [0.455, ART.rose, 0.72],
    ];
    for (const [k, col, al] of rings) {
        const R = k * size;
        const pitch = Math.max(3.6, size / 92);
        const n = Math.round((Math.PI * 2 * R) / pitch);
        c.fillStyle = dark ? col : shade(col);
        for (let i = 0; i < n; i++) {
            const a = (i / n) * Math.PI * 2 + 1.1;
            const lit = 0.3 + 0.7 * clamp(0.5 + 0.5 * Math.sin(a));
            c.globalAlpha = al * lit;
            c.beginPath();
            c.arc(cx + Math.cos(a) * R, cx + Math.sin(a) * R, pitch * 0.28, 0, 7);
            c.fill();
        }
    }
    c.globalAlpha = 1;
    const body = (k, angle, r, col) => {
        const R = k * size;
        c.fillStyle = dark ? col : shade(col);
        c.beginPath();
        c.arc(cx + Math.cos(angle) * R, cx + Math.sin(angle) * R, r, 0, 7);
        c.fill();
    };
    body(0.335, -0.5, size * 0.016, ART.gold);
    body(0.335, 2.3, size * 0.012, ART.amber);
    body(0.335, 3.7, size * 0.014, ART.gold);
    body(0.455, -2.1, size * 0.018, ART.ember);
    body(0.455, 0.7, size * 0.012, ART.rose);
}

export const ORBIT_ITEMS = `
  <li style="--c:${ART.gold}"><i></i><b>Only you</b><p>Your plan, your pass and your number, on your plan page in the app. Plus shows as a chip there and nowhere else.</p></li>
  <li style="--c:${ART.amber}"><i></i><b>People you work with</b><p>The ring and the badge on teammates, shared sessions, bylines, discussions and your profile. On when you buy for yourself, with a switch to turn it off.</p></li>
  <li style="--c:${ART.rose}"><i></i><b>Anyone you choose</b><p>The wall and the README, if you add your name. A public profile you publish shows it too, with its own row to turn it off.</p></li>
  <li class="never"><i></i><b>Never</b><p>Public share links. A gift from someone else never turns it on. It carries no number, so it can’t tie you to a wall entry you left off.</p></li>`;
