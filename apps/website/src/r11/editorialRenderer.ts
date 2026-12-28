/**
 * Pure SSR HTML renderer for all 26 R11 bespoke feature pages.
 *
 * Adapted directly from `.happier/design-lab/website-lab/r11/editorial.js` so
 * every feature page renders 100% of its headlines, spotlights, tabs, ledgers,
 * FAQs, and custom interactive HTML at build time with zero DOM dependencies.
 */
import { FEATURES, groupOf } from './engines/features-index.js';
import { screenOf, deviceHTML, deviceAr, cropStyle, SCREEN_PX } from './engines/phone.js';
import { featureHrefFor } from './navigation';
import { stepRailHTML, stepTabIds } from './engines/step-rail.js';
import { reserveHTML } from './engines/reserve.js';
import { boardStyle } from './engines/diagram/crop.js';
import { ZERO_TWO } from './engines/alpha-shim.js';

const REAL = '/r11/real/';
const LAB = '/r11/assets/lab/';
const R11 = '/r11/media/';
const WIN = [318, 222, 2244, 1400];

const PLUS =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const ARROW =
    '<svg class="arrow" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
const PLAY_SVG =
    '<svg class="i-pause" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1.2"/><rect x="14" y="5" width="4" height="14" rx="1.2"/></svg><svg class="i-play" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.6v12.8a.9.9 0 0 0 1.37.77l10.2-6.4a.9.9 0 0 0 0-1.54L9.37 4.83A.9.9 0 0 0 8 5.6z"/></svg><svg class="i-again" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4.6h4.6"/></svg>';
const AGAIN =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4.6h4.6"/></svg>';

const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const icon = (name: string, size: number) => `<canvas data-dot-icon="${esc(name)}" data-size="${size}" aria-hidden="true"></canvas>`;
/** A row title with its link arrow glued to the last word (`.ed-nw`), so the arrow never wraps onto an empty line of its own. */
const withArrow = (title: string, arrow: string) => {
    const m = /^([\s\S]*\s)?([^\s<>]+)$/.exec(title);
    return m ? `${m[1] || ''}<span class="ed-nw">${m[2]}${arrow}</span>` : `${title}${arrow}`;
};
const mark = (id: string, size: number, label?: string) =>
    `<canvas data-mark="${esc(id)}" data-size="${size}" ${label ? `role="img" aria-label="${esc(label)}"` : 'aria-hidden="true"'}></canvas>`;
const art = '<canvas class="art" aria-hidden="true"></canvas>';
const plateAttrs = (palette: string, disc: string) => `data-palette="${esc(palette)}" data-disc="${esc(disc)}"`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRec = Record<string, any>;

export function shot(p: AnyRec, { alt = p.alt || '', eager = false } = {}) {
    const lab = !!(p.lab || p.r11);
    // A real capture is 2880 x 1800 unless it gives its own `size` (a phone sheet or a 1x export).
    const [SW, SH] = p.size || [2880, 1800];
    const [x, y, w, h] = p.crop === 'win' || (!p.crop && !lab) ? WIN : p.crop || [0, 0, SW, SH];
    const src = (t: string) => (p.r11 ? `${R11}${p.r11}-${t}.webp` : p.lab ? `${LAB}${p.lab}-${t}.webp` : `${REAL}${p.real}-${t}.webp`);
    // `eager` for the first screen (a page hero); every other capture loads as it nears the viewport.
    const img = (t: string) => `<img class="t-${t}" src="${src(t)}" alt="" decoding="async" loading="${eager ? 'eager' : 'lazy'}" width="${SW}" height="${SH}">`;
    // `mcrop: [x, y, w, h]` is an optional tighter crop used on phones (editorial.css `[data-mcrop]`), so a figure that needs context on desktop still shows the element itself at readable size on a 390px screen.
    const m = Array.isArray(p.mcrop) ? p.mcrop : null;
    const mStyle = m ? `;--mar:${(m[2] / m[3]).toFixed(4)};--mcw:${(m[2] / SW).toFixed(5)};--mch:${(m[3] / SH).toFixed(5)};--mcx:${(m[0] / SW).toFixed(5)};--mcy:${(m[1] / SH).toFixed(5)}` : '';
    const style = `--ar:${(w / h).toFixed(4)};--cw:${(w / SW).toFixed(5)};--ch:${(h / SH).toFixed(5)};--cx:${(x / SW).toFixed(5)};--cy:${(y / SH).toFixed(5)}${mStyle}`;
    return {
        ar: w / h,
        // Captures are 2x unless they say otherwise (`density: 1` for a 1x export), so a crop never renders past its pixels.
        natW: Math.round(w / (p.density || 2)),
        html: `<div class="cap win ed-shot" data-cap="${lab ? 'lab' : esc(p.real)}" data-armed${m ? ' data-mcrop' : ''} role="img" aria-label="${esc(alt)}" style="${style}">${img('dark')}${img('light')}</div>`,
    };
}

function phone(p: AnyRec, { eager = false } = {}) {
    const sc = screenOf(p.phone);
    const img = (t: string) => `<img class="t-${t}" src="${REAL}${sc.file}-${t}.webp" alt="" decoding="async" loading="${eager ? 'eager' : 'lazy'}">`;
    return `<div class="cap cap--phone ed-phone" data-cap="${esc(p.phone)}" data-armed role="img" aria-label="${esc(p.alt || '')}" style="--ar:${deviceAr(sc).toFixed(4)}">${deviceHTML(
        sc,
        `<div class="scr cap--in" style="${cropStyle(sc.crop, sc.ar)}">${img('dark')}${img('light')}</div>`,
    )}</div>`;
}

export function fitted(p: AnyRec | null | undefined): string {
    if (!p) return '';
    // `narrow`: a different capture for phones (a real 390px screen), the figure-level twin of the hero's `narrow`.
    if (p.narrow) return `<div class="only-wide">${fitted({ ...p, narrow: undefined })}</div><div class="only-narrow">${fitted(p.narrow)}</div>`;
    if (p.code) return codeHTML(p.code);
    // `pair`: two crops of one capture, one under the other (a phone `narrow` when one rectangle can't hold both at reading size).
    if (Array.isArray(p.pair)) return `<div class="ed-fit ed-fit--pair"><div class="ed-pair">${p.pair.map((x: AnyRec) => shot(x).html).join('')}</div></div>`;
    // An app recreation (built on the shared .aui primitive) where no capture shows the feature.
    if (typeof p.html === 'string') return `<div class="ed-fit ed-fit--html" style="--ar:${p.ar || 1.3};--nat-w:${p.w || 560}">${p.html}</div>`;
    if (p.phone) return `<div class="ed-fit ed-fit--phone">${phone(p)}</div>`;
    const s = shot(p);
    const mWrap = Array.isArray(p.mcrop) ? ` data-mcrop-fit style="--ar:${s.ar.toFixed(4)};--nat-w:${s.natW};--mar:${(p.mcrop[2] / p.mcrop[3]).toFixed(4)};--mnat:${Math.round(p.mcrop[2] / (p.density || 2))}"` : ` style="--ar:${s.ar.toFixed(4)};--nat-w:${s.natW}"`;
    return `<div class="ed-fit"${mWrap}>${s.html}</div>`;
}

export const labTag = (_p: AnyRec | null | undefined) => '';

function codeHTML(c: AnyRec) {
    return `<div class="ed-code"><div class="ed-code__bar"><span>${esc(c.title)}</span>${
        c.copy ? `<button type="button" data-copy="${esc(c.copy)}" aria-label="Copy ${esc(c.title)}"><span class="label">Copy</span></button>` : ''
    }</div><pre><code>${c.html}</code></pre></div>`;
}

function rewriteHref(href: string): string {
    if (!href) return href;
    if (href === '/features/usage') return '/features/usage-limits';
    return href;
}

function heroHTML(slug: string, F: AnyRec, D: AnyRec, localeHref?: (p: string) => string) {
    const H = D.hero;
    const g = groupOf(slug);
    const dlAttr = localeHref ? ' hreflang="en"' : '';
    const acts = `<button type="button" class="btn btn--solid" data-open-waitlist="hero-${esc(slug)}">Join 0.3 Alpha</button>
        <a class="ed-quiet" href="${ZERO_TWO.href}" target="_blank" rel="noopener"><span>${ZERO_TWO.ask}</span> ${ZERO_TWO.go}${ARROW}</a>`;
    const crumbHref = `/features${g ? `#${g.id}` : ''}`;
    const crumb = `<p class="ed-crumb">${icon(F.icon, 24)}<a href="${crumbHref}"${dlAttr}>${g ? g.label : 'Features'}</a><span aria-hidden="true">/</span><b>${F.label}</b></p>`;
    const words =
        H.layout === 'center'
            ? `<div class="ed-hero__words ed-hero__words--center" data-quiet>${crumb}<h1>${H.title}</h1><p class="ed-hero__lede">${H.lede}</p><div class="ed-acts">${acts}</div></div>`
            : `<div class="ed-hero__words" data-quiet>${crumb}<div class="ed-hero__split"><h1>${H.title}</h1><div><p class="ed-hero__lede">${H.lede}</p><div class="ed-acts">${acts}</div></div></div></div>`;
    return `<header class="ed-hero ed-hero--${esc(H.layout)}" data-sky="${esc(F.sky)}"><div class="wrap">
    ${words}
    ${typeof H.scene === 'string' ? `<div class="ed-hero__scene" data-hero-stage>${H.scene}</div>` : heroFigureHTML(H, F)}
  </div></header>`;
}

/** The hero's figure: a capture (`desk`, with an optional `phone` or `narrow`) or a page-owned stage, on its plate, with
 *  its caption. Exported for pages that compose their own hero (/enterprise). */
export function heroFigureHTML(H: AnyRec, F: AnyRec) {
    // A hero either shows a screenshot (`desk`) or a page-owned interactive stage (`stage` HTML, armed by
    // `mount` in editorialHydrate, the same contract as a custom section). A stage that carries its own caption
    // (a demo with a per-mode note) leaves `cap` out.
    let media: string;
    let plateCls = '';
    let plateStyle = '';
    if (typeof H.stage === 'string') {
        media = `<div class="ed-hero__stage" data-hero-stage>${H.stage}</div>`;
    } else {
        // The hero is the first screen: its pictures load eagerly.
        const desk = shot(H.desk, { eager: true });
        const narrow = H.narrow ? shot(H.narrow, { eager: true }) : null;
        // On phones the hero's plate is a band of the first screen (editorial.css "Phone hero") and a capture fits it whole,
        // so the window needs the shape it has there: its phone crop (`mcrop`) when it has one.
        const hmar = Array.isArray(H.desk.mcrop) ? `;--hmar:${(H.desk.mcrop[2] / H.desk.mcrop[3]).toFixed(4)}` : '';
        // On phones the desktop app stays in the picture (phone.css `.dpair`): a hero with a phone, or with a phone capture
        // as its `narrow` (a phone screen: portrait, at most 1179 px wide), shows the window running off the frame's edge with
        // the phone in front of it. Any other `narrow` is a tighter desktop crop and takes the window's place.
        const narrowPhone = !!narrow && !!H.narrow.size && H.narrow.size[1] > H.narrow.size[0] && H.narrow.size[0] <= 1179;
        const swap = !!narrow && !narrowPhone;
        const pair = !!H.phone || narrowPhone;
        media =
            `<div class="ed-hero__desk${swap ? ' only-wide' : ''}${pair ? ' dpair__win' : ''}" style="--har:${desk.ar.toFixed(4)};--hnw:${desk.natW}px${hmar}">${desk.html}</div>` +
            (swap ? `<div class="ed-hero__desk only-narrow" style="--har:${narrow.ar.toFixed(4)}">${narrow.html}</div>` : '') +
            (narrowPhone ? `<div class="ed-hero__phone ed-hero__phone--screen dpair__dev only-narrow">${narrow.html}</div>` : '') +
            (H.phone ? `<div class="ed-hero__phone dpair__dev">${phone(H.phone, { eager: true })}</div>` : '');
        plateCls = `${H.phone ? ' ed-hero__plate--duo' : ''}${pair ? ' dpair' : ''}`;
        if (pair) plateStyle = ` style="--har:${desk.ar.toFixed(4)}"`;
    }
    return `<figure class="ed-hero__fig">
      <div class="ed-plate ed-hero__plate${plateCls}"${plateStyle} ${plateAttrs(F.palette, H.disc || '0.5,0.12,1.1')}>${art}${media}</div>
      ${H.cap ? `<figcaption class="ed-cap"><span>${esc(H.cap)}</span>${labTag(H.desk)}</figcaption>` : ''}
    </figure>`;
}

const eyebrowHTML = (t?: string) => (t ? `<p class="ed-eyebrow">${esc(t)}</p>` : '');
const headHTML = (s: AnyRec, id: string) =>
    `<div class="ed-head" data-quiet>${eyebrowHTML(s.eyebrow)}<h2 id="${esc(id)}-h">${s.title}</h2>${s.lede ? `<p class="ed-lede">${s.lede}</p>` : ''}</div>`;
const secOpen = (s: AnyRec, F: AnyRec, cls = '') =>
    `<section class="ed-sec ${cls}" id="${esc(s.id)}" data-sky="${esc(s.sky || F.sky)}" aria-labelledby="${esc(s.id)}-h"><div class="wrap">${headHTML(s, s.id)}`;

function cardHTML(c: AnyRec, F: AnyRec) {
    let stage = '';
    const contain = !c.moods && ((c.fit === 'contain' && c.pic) || (!c.pic && c.code));
    if (c.moods) {
        stage = `<div class="ed-moods" data-moods="${esc(c.bot)}"><div class="ed-moods__face"><canvas aria-hidden="true"></canvas></div>
      <div class="ed-moods__opts" role="group" aria-label="Show ${esc(c.botName || 'the Bot')}’s mood">${c.moods
            .map(([m, l]: [string, string]) => `<button type="button" data-m="${esc(m)}" aria-pressed="${m === c.mood}">${esc(l)}</button>`)
            .join('')}</div></div>`;
    } else if (contain) {
        const inner = c.pic ? (c.pic.phone ? phone(c.pic) : shot(c.pic).html) : codeHTML(c.code);
        stage = `<div class="ed-cd__contain${c.pic?.phone ? ' ed-cd__contain--phone' : ''}">${inner}</div>`;
    } else if (c.pic?.phone) {
        stage = `<div class="ed-cd__phone">${phone(c.pic)}</div>`;
    } else if (c.pic) {
        const s = shot(c.pic);
        stage = `<div class="ed-bleed" style="--w:${c.w || 880};--ar:${s.ar.toFixed(4)}">${s.html}</div>`;
    }
    return `<article class="ed-cd${(c.span || 4) === 12 ? ' ed-cd--wide' : ''}" style="--span:${c.span || 4}" id="${esc(c.id)}">
    <div class="ed-cd__text" data-quiet>${eyebrowHTML(c.eyebrow)}<h3>${c.title}</h3><p>${c.text}</p></div>
    <div class="ed-cd__stage${c.pic?.phone ? ' ed-cd__stage--phone' : ''}${c.moods ? ' ed-cd__stage--moods' : ''}${contain ? ' ed-cd__stage--contain' : ''}"${
        c.moods ? '' : ` ${plateAttrs(c.palette || F.palette, c.disc || '0.5,0.2,0.95')}`
    }>${c.moods ? '' : art}${stage}</div>
  </article>`;
}

const cardsHTML = (s: AnyRec, F: AnyRec) => `${secOpen(s, F)}<div class="ed-cards">${s.items.map((c: AnyRec) => cardHTML(c, F)).join('')}</div></div></section>`;

function benefitsHTML(s: AnyRec, F: AnyRec) {
    const head = s.title ? headHTML(s, s.id) : '';
    const items = s.items
        .map((b: AnyRec) => {
            const inner = `${b.icon ? `<div class="ed-bn__head">${icon(b.icon, 22)}<h3>${b.title}</h3></div>` : `<h3>${b.title}</h3>`}<p>${b.text}</p>`;
            const href = b.href ? rewriteHref(b.href) : '';
            return href
                ? `<li class="ed-bn__item ed-bn__item--link"><a class="ed-bn__link" href="${esc(href)}">${inner}<span class="ed-bn__jump" aria-hidden="true">${href.startsWith('#') ? '↓' : '→'}</span></a></li>`
                : `<li class="ed-bn__item">${inner}</li>`;
        })
        .join('');
    return `<section class="ed-sec ed-sec--benefits" id="${esc(s.id || 'benefits')}" data-sky="${esc(s.sky || F.sky)}"${
        s.title ? ` aria-labelledby="${esc(s.id)}-h"` : ' aria-label="Main benefits"'
    }><div class="wrap">${head}<ul class="ed-bn" style="--n:${s.items.length}" data-quiet>${items}</ul></div></section>`;
}

/** A brand wall: every name as its dotted mark, never a prose list of more names. `groups` ([{ label, items }]) splits
    it into quiet captioned rows; `label` is an optional one-line caption above it, and `aria` names the section when
    there is no visible label. There is deliberately no note or footnote slot. */
function ecosystemHTML(s: AnyRec, F: AnyRec) {
    if (s.style === 'wall' || s.size === 'large' || s.groups) {
        const figs = (list: AnyRec[]) =>
            list
                .map(
                    (it: AnyRec) =>
                        `<li class="ed-eco__fig">${it.mark ? mark(it.mark, 48) : it.icon ? icon(it.icon, 44) : ''}<span>${esc(it.label)}</span>${
                            it.note ? `<small>${esc(it.note)}</small>` : ''
                        }</li>`,
                )
                .join('');
        const body = s.groups
            ? s.groups
                  .map(
                      (g: AnyRec) =>
                          `<div class="ed-eco__group">${g.label ? `<p class="ed-eco__cap">${esc(g.label)}</p>` : ''}<ul class="ed-eco__wall">${figs(g.items)}</ul></div>`,
                  )
                  .join('')
            : `<ul class="ed-eco__wall">${figs(s.items)}</ul>`;
        return `<section class="ed-sec ed-sec--eco ed-sec--wall" id="${esc(s.id || 'ecosystem')}" data-sky="${esc(s.sky || F.sky)}" ${
            s.title ? `aria-labelledby="${esc(s.id || 'ecosystem')}-h"` : `aria-label="${esc(s.aria || s.label || 'Works with')}"`
        }><div class="wrap">${s.title ? headHTML(s, s.id || 'ecosystem') : ''}<div class="ed-eco ed-eco--wall${s.groups ? ' ed-eco--groups' : ''}" data-quiet>${
            s.label ? `<p class="ed-eco__label">${esc(s.label)}</p>` : ''
        }${body}</div></div></section>`;
    }
    const items = s.items
        .map(
            (it: AnyRec) =>
                `<li class="ed-eco__item">${it.mark ? mark(it.mark, 20) : it.icon ? icon(it.icon, 16) : ''}<span>${esc(it.label)}</span>${
                    it.note ? `<small>${esc(it.note)}</small>` : ''
                }</li>`,
        )
        .join('');
    return `<section class="ed-sec ed-sec--eco" id="${esc(s.id || 'ecosystem')}" data-sky="${esc(s.sky || F.sky)}" aria-label="${esc(
        s.label || 'Works with',
    )}"><div class="wrap"><div class="ed-eco" data-quiet>${s.label ? `<p class="ed-eco__label">${esc(s.label)}</p>` : ''}<ul class="ed-eco__list">${items}</ul></div></div></section>`;
}

function getsHTML(s: AnyRec, F: AnyRec) {
    const id = s.id || 'gets';
    const rows = s.items
        .map((b: AnyRec) => {
            const href = b.href ? rewriteHref(b.href) : '';
            const inner = `${icon(b.icon || 'check', 36)}<b>${href ? withArrow(b.title, `<i class="ed-gets__jump" aria-hidden="true">${href.startsWith('#') ? '↓' : '→'}</i>`) : b.title}</b><span>${b.text}</span>`;
            return `<li>${href ? `<a class="ed-gets__row" href="${esc(href)}">${inner}</a>` : `<div class="ed-gets__row">${inner}</div>`}</li>`;
        })
        .join('');
    return `${secOpen({ ...s, id }, F, 'ed-sec--gets')}<ol class="ed-gets__list" data-quiet>${rows}</ol></div></section>`;
}

function customHTML(s: AnyRec, F: AnyRec) {
    // `bleed`: the scene leaves the page's column and runs from edge to edge under its heading (shared/scenes.css).
    const open = s.title
        ? secOpen(s, F, `ed-sec--custom${s.bleed ? ' ed-sec--bleed' : ''}`)
        : `<section class="ed-sec ed-sec--custom" id="${esc(s.id)}" data-sky="${esc(s.sky || F.sky)}" aria-label="${esc(s.label || s.eyebrow || 'Demo')}"><div class="wrap">${
              s.eyebrow ? `<div class="ed-head" data-quiet>${eyebrowHTML(s.eyebrow)}</div>` : ''
          }`;
    return s.bleed ? `${open}</div><div class="ed-edge">${s.html}</div></section>` : `${open}${s.html || ''}</div></section>`;
}

/** Spotlights: one idea each, words then picture, the picture side alternating on wide screens. Exported for pages that
 *  compose their own sections (/enterprise, every use case). `wide: true` on an item puts its picture across the page, words
 *  above it and points in columns below.
 *  `ordered: true` draws the same spotlights as a how-to: a titled section (`title`, `eyebrow`, `lede`) over one ordered
 *  list, each item a numbered step (its heading leads with "Step N") and its link a quiet "feature →" line. On phones the
 *  heading and words sit directly above the picture, as every spotlight does. */
export function spotlightsHTML(s: AnyRec, F: AnyRec) {
    const id = s.id || 'spotlights';
    const ordered = s.ordered === true;
    const tag = ordered ? 'li' : 'article';
    const items = s.items
        .map((it: AnyRec, i: number) => {
            const flip = it.flip === true || (it.flip !== false && i % 2 === 1);
            const pic = it.pic || (it.code ? { code: it.code } : null);
            const pts = it.points?.length ? `<ul class="ed-spot__pts">${it.points.map((t: string) => `<li>${t}</li>`).join('')}</ul>` : '';
            const marks = it.marks?.length ? `<ul class="ed-spot__marks">${it.marks.map((m: AnyRec) => `<li>${mark(m.mark, 22)}<span>${esc(m.label)}</span></li>`).join('')}</ul>` : '';
            const fact = it.fact ? `<p class="ed-spot__fact">${it.fact}</p>` : '';
            const more = it.link
                ? `<a class="ed-quiet${ordered ? ' ed-howto__link' : ''}" href="${esc(rewriteHref(it.link.href))}">${esc(it.link.label)}${ordered ? ` ${ARROW}` : ''}</a>`
                : '';
            const n = ordered ? `<span class="ed-howto__n">Step ${i + 1}</span>` : '';
            return `<${tag} class="ed-spot${ordered ? ' ed-howto__step' : ''}${it.wide ? ' ed-spot--wide' : flip ? ' ed-spot--flip' : ''}"${it.id ? ` id="${esc(it.id)}"` : ''}>
      <div class="ed-spot__text" data-quiet>${eyebrowHTML(it.eyebrow)}<h3>${n}${it.title}</h3><p>${it.text}</p>${it.wide ? '' : pts}${marks}${fact}${more}</div>
      <figure class="ed-spot__fig">
        <div class="ed-plate ed-spot__stage" ${plateAttrs(it.palette || F.palette, it.disc || '0.5,0.2,1')}>${art}<div class="ed-spot__pic">${fitted(pic)}</div></div>
        ${it.cap ? `<figcaption class="ed-cap"><span>${esc(it.cap)}</span>${labTag(it.pic)}</figcaption>` : ''}
      </figure>${it.wide ? pts : ''}
    </${tag}>`;
        })
        .join('');
    if (ordered) {
        return `${secOpen({ ...s, id }, F, 'ed-sec--spots ed-sec--howto')}<ol class="ed-spots ed-howto">${items}</ol></div></section>`;
    }
    return `<section class="ed-sec ed-sec--spots" id="${esc(id)}" data-sky="${esc(s.sky || F.sky)}" aria-label="${esc(
        s.label || s.title || 'Highlights',
    )}"><div class="wrap"><div class="ed-spots">${items}</div></div></section>`;
}

/** The tab rail and its panels, without the section around them. Exported for pages that compose their own sections
 *  (/enterprise); the client arms `[data-tabs]` with editorialHydrate `armTabs`. */
export function tabsBlockHTML(s: AnyRec, F: AnyRec) {
    const tid = (it: AnyRec, i: number) => `${s.id}-t-${it.id || i}`;
    const pid = (it: AnyRec, i: number) => `${s.id}-p-${it.id || i}`;
    const rail = s.items
        .map(
            (it: AnyRec, i: number) =>
                `<li role="presentation"><button type="button" class="ed-tabs__tab" role="tab" id="${esc(tid(it, i))}" aria-controls="${esc(pid(it, i))}" aria-selected="${i === 0}" tabindex="${
                    i === 0 ? 0 : -1
                }" data-ti="${i}">${it.icon ? icon(it.icon, 18) : ''}<span>${esc(it.label)}</span></button></li>`,
        )
        .join('');
    const panels = s.items
        .map((it: AnyRec, i: number) => {
            const pts = it.points?.length ? `<ul class="ed-spot__pts">${it.points.map((t: string) => `<li>${t}</li>`).join('')}</ul>` : '';
            const marks = it.marks?.length ? `<ul class="ed-spot__marks">${it.marks.map((m: AnyRec) => `<li>${mark(m.mark, 22)}<span>${esc(m.label)}</span></li>`).join('')}</ul>` : '';
            return `<div class="ed-tabs__panel" role="tabpanel" id="${esc(pid(it, i))}" aria-labelledby="${esc(tid(it, i))}"${i === 0 ? ' data-on' : ''} data-tp="${i}">
      <div class="ed-tabs__info" data-quiet><h3>${it.title}</h3><p>${it.text}</p>${pts}${marks}</div>
      <figure class="ed-tabs__visual">
        <div class="ed-plate ed-tabs__plate" ${plateAttrs(it.palette || F.palette, it.disc || '0.5,0.2,1')}>${art}<div class="ed-tabs__pic">${fitted(it.pic)}</div></div>
        ${it.cap ? `<figcaption class="ed-cap"><span>${esc(it.cap)}</span>${labTag(it.pic)}</figcaption>` : ''}
      </figure>
    </div>`;
        })
        .join('');
    return `<div class="ed-tabs" data-tabs>
    <ol class="ed-tabs__rail" role="tablist" aria-label="${esc(s.railLabel || s.eyebrow || 'Views')}">${rail}</ol>
    <div class="ed-tabs__stage">${panels}</div>
  </div>`;
}

const tabsHTML = (s: AnyRec, F: AnyRec) => `${secOpen(s, F, 'ed-sec--tabs')}${tabsBlockHTML(s, F)}</div></section>`;

function contrastHTML(s: AnyRec, F: AnyRec) {
    const col = (c: AnyRec | null | undefined, side: string) =>
        c ? `<div class="ed-cmp__col ed-cmp__col--${side}${c.accent ? ' is-accent' : ''}"><p class="ed-cmp__label">${esc(c.label)}</p><ul>${c.items.map((t: string) => `<li>${t}</li>`).join('')}</ul></div>` : '';
    // `columns`: three choices side by side instead of a left and a right.
    if (s.columns) return `${secOpen(s, F, 'ed-sec--contrast')}<div class="ed-cmp ed-cmp--3" data-quiet>${s.columns.map((c: AnyRec) => col(c, 'right')).join('')}</div></div></section>`;
    return `${secOpen(s, F, 'ed-sec--contrast')}<div class="ed-cmp" data-quiet>${col(s.left, 'left')}${col(s.right, 'right')}</div></div></section>`;
}

/** The feature list: an icon, a title and a sentence per item, each linking on when it has an `href`. Used by every
 *  feature page's extras section and by /enterprise, so the icon size and grid stay one owner. */
/** The feature list the /features hub and /use-cases share. An item with a `pic` (a fitted() picture) shows it as a thumbnail
 *  instead of its icon, and the whole list becomes a gapped grid of thumbnail cards (`ed-ex--pics`) that never leaves an
 *  empty cell (editorial.css). */
export function extrasListHTML(list: ReadonlyArray<AnyRec>, { cols = 3 }: { cols?: 2 | 3 } = {}) {
    const size = 38;
    const pics = list.some((x: AnyRec) => x.pic);
    const items = list
        .map((x: AnyRec) => {
            const href = rewriteHref(x.href || x.link || '');
            const artEl = x.pic
                ? `<div class="ed-frame ed-ex__pic" aria-hidden="true"><div class="ed-layer" data-on>${fitted(x.pic)}</div></div>`
                : x.mark
                  ? mark(x.mark, size)
                  : icon(x.icon || 'check', size);
            if (!href) return `<li class="ed-ex__item">${artEl}<h3>${x.title}</h3><p>${x.text}</p></li>`;
            // An in-page jump points down, as the benefits and gets lists do; a link to another page points on.
            const go = `<span class="ed-ex__go" aria-hidden="true">${href.startsWith('#') ? '↓' : '→'}</span>`;
            return `<li class="ed-ex__item ed-ex__item--link"><a class="ed-ex__link" href="${esc(href)}">${artEl}<h3>${withArrow(x.title, go)}</h3><p>${x.text}</p></a></li>`;
        })
        .join('');
    return `<ul class="ed-ex${pics ? ' ed-ex--pics' : cols === 2 ? ' ed-ex--2' : ''}" data-quiet>${items}</ul>`;
}

function extrasHTML(s: AnyRec, F: AnyRec) {
    return `${secOpen(s, F, 'ed-sec--extras')}${extrasListHTML(s.items)}</div></section>`;
}

/** The bars caption for each moment (armBars says them; barsHTML reserves the longest, so the panel never resizes).
 *  `switchAt` (% used) on a section makes the move proactive, as account pools do: the session leaves an account while it
 *  still has `left`% before its limit. Without it the move happens at the limit. */
export const BARS_SAY = {
    start: (S: AnyRec) => S.status || `Your session is on ${S.items[Math.max(0, S.items.findIndex((a: AnyRec) => a.state === 'active'))]?.name}.`,
    moved: (from: string, to: string, left = 0) =>
        left > 0 ? `${from} is down to ${left}% left. The session moved to ${to} before the limit and kept going.` : `${from} reached its limit. The session moved to ${to} and kept going.`,
    full: (from: string) => `${from} reached its limit. Every account is full, so the session waits for the first reset.`,
};
const barsSays = (S: AnyRec) => {
    const names: string[] = S.items.map((a: AnyRec) => a.name);
    const left = S.switchAt ? 100 - S.switchAt : 0;
    return [BARS_SAY.start(S), ...names.flatMap((a) => [BARS_SAY.full(a), ...names.filter((b) => b !== a).map((b) => BARS_SAY.moved(a, b, left))])];
};

function barsHTML(s: AnyRec, F: AnyRec) {
    // The rows are drawn in armBars' first state (its reset()), so the panel has its final height before the script runs.
    const active = Math.max(0, s.items.findIndex((a: AnyRec) => a.state === 'active'));
    const rows = s.items
        .map((a: AnyRec, i: number) => {
            const v = Math.min(100, +a.pct || 0);
            const flags = `${i === active ? ' data-active' : ''}${v >= 80 ? ' data-low' : ''}${v >= 100 ? ' data-limit' : ''}`;
            return `<li class="ed-bar"${flags}><div class="ed-bar__top"><b>${esc(a.name)}</b>${a.plan ? `<small>${esc(a.plan)}</small>` : ''}<span class="ed-bar__here"><i></i>Your session</span>${
                    a.reset ? `<time>resets in ${esc(a.reset)}</time>` : ''
                }</div><span class="ed-bar__dots"><i style="--v:${v}%"></i></span><span class="ed-bar__v tnum">${v >= 100 ? 'Limit reached' : `${Math.round(v)}% used`}</span></li>`;
        })
        .join('');
    const pic = s.pic
        ? `<figure class="ed-bars__fig"><div class="ed-frame" ${plateAttrs(s.palette || F.palette, '0.5,0.2,1')}>${art}<div class="ed-layer" data-on>${fitted(s.pic)}</div></div>${
              s.cap ? `<figcaption class="ed-cap"><span>${esc(s.cap)}</span>${labTag(s.pic)}</figcaption>` : ''
          }</figure>`
        : '';
    return `${secOpen(s, F, 'ed-sec--bars')}<div class="ed-bars${s.pic ? ' ed-bars--pic' : ''}">
    <div class="ed-bars__panel" data-bars data-quiet>
      <p class="ed-bars__status ed-reserve"><span aria-live="polite" data-bars-status>${esc(BARS_SAY.start(s))}</span>${reserveHTML(barsSays(s).map(esc))}</p>
      <ul class="ed-bars__list">${rows}</ul>
      <div class="ed-bars__foot">${s.note ? `<p class="ed-bars__note">${esc(s.note)}</p>` : '<span></span>'}<button type="button" class="ed-bars__replay" data-bars-replay>${AGAIN}<span>Replay</span></button></div>
    </div>${pic}</div></div></section>`;
}

function seatHTML(s: AnyRec, F: AnyRec) {
    const people = s.people
        .map(
            (p: AnyRec) =>
                `<li class="ed-seat${p.kind === 'empty' ? ' ed-seat--empty' : ''}${p.kind === 'person' && p.id === 'you@happier' ? ' ed-seat--you' : ''}"><span class="ed-seat__stand"><canvas data-seat="${esc(
                    p.kind,
                )}" data-ref="${esc(p.id || '')}" aria-hidden="true"></canvas></span><b>${esc(p.label)}</b>${p.sub ? `<i>${esc(p.sub)}</i>` : ''}</li>`,
        )
        .join('');
    const label =
        s.label ||
        `Everyone you let in. ${s.people
            .filter((p: AnyRec) => p.kind === 'empty')
            .map((p: AnyRec) => `The empty seat is ${p.label}, ${p.sub || 'with no access'}.`)
            .join(' ')}`;
    const vows = s.vows?.length ? `<div class="ed-vows" data-quiet>${s.vows.map((v: AnyRec) => `<div><h3>${v.title}</h3><p>${v.text}</p></div>`).join('')}</div>` : '';
    return `${secOpen(s, F, 'ed-sec--seat')}<ul class="ed-lineup" style="--n:${s.people.length}" aria-label="${esc(label)}">${people}</ul>${vows}</div></section>`;
}

function loopHTML(s: AnyRec, F: AnyRec) {
    const st = s.stops;
    // A stop's figure: a capture (`pic`), or shared demo markup (`html`, e.g. shared/externalThreads.js); a stop with neither
    // shows its icon large when other stops have figures.
    const anyPic = st.some((x: AnyRec) => x.pic || x.html);
    const railId = `${s.id || 'loop'}-loop`;
    const rail = stepRailHTML({ id: railId, label: s.railLabel || 'Stops', stops: st.map((x: AnyRec) => ({ id: x.id, label: x.label, icon: x.icon || 'check', gate: !!x.gateDefault })) });
    const markRow = (x: AnyRec) => (x.marks?.length ? x.marks.map((m: unknown) => (typeof m === 'string' ? { mark: m, label: m } : m)) : []);
    const slot = (x: AnyRec) =>
        `<div class="ed-loop__slot">${icon(x.icon || 'check', 112)}${
            markRow(x).length ? `<div class="ed-loop__slotmarks">${markRow(x).map((m: AnyRec) => mark(m.mark, 48)).join('')}</div>` : ''
        }</div>`;
    const panels = st
        .map(
            (x: AnyRec, i: number) =>
                `<div class="ed-loop__say"${i ? '' : ' data-on'} data-ls="${i}" role="tabpanel" id="${stepTabIds(railId, x, i).panel}" aria-labelledby="${stepTabIds(railId, x, i).tab}"><h3>${x.title}</h3><p>${x.text}</p>${
                    markRow(x).length ? `<ul class="ed-loop__marks">${markRow(x).map((m: AnyRec) => `<li>${mark(m.mark, 24, m.label)}</li>`).join('')}</ul>` : ''
                }</div>`,
        )
        .join('');
    const pics = anyPic
        ? `<figure class="ed-loop__fig"><div class="ed-frame" ${plateAttrs(s.palette || F.palette, '0.5,0.2,1.05')}>${art}${st
              .map((x: AnyRec, i: number) => `<div class="ed-layer"${i ? '' : ' data-on'} data-lp="${i}">${x.pic ? fitted(x.pic) : x.html ? `<div class="ed-loop__html">${x.html}</div>` : slot(x)}</div>`)
              .join('')}</div></figure>`
        : '';
    return `${secOpen(s, F, 'ed-sec--loop')}<div class="ed-loop${anyPic ? ' ed-loop--pic' : ''}" data-loop style="--n:${st.length}">
    ${rail}
    <div class="ed-loop__now" data-quiet><p class="ed-loop__status" aria-live="polite" data-loop-status></p><button type="button" class="btn btn--solid ed-loop__approve" data-loop-approve hidden>Approve</button></div>
    <div class="ed-loop__stage"><div class="ed-loop__panel" data-quiet><div class="ed-loop__says">${panels}</div>
      <label class="ed-sw"><input type="checkbox" data-loop-gate><span class="ed-sw__track" aria-hidden="true"></span><span>${esc(s.gateLabel || 'Stop here and wait for me')}</span></label></div>${pics}</div>
  </div></div></section>`;
}

function diagramHTML(s: AnyRec, F: AnyRec) {
    const M = s.model;
    // A step's proof. On phones (diagram.css) it shows its `mcrop`: the part of the screen the step is about, at reading size.
    // `narrow` is a different capture for phones, as fitted() takes it; a phone capture's `mcrop` shows that part of its
    // screen flat, because the whole device is too small to read at that width. `only` places a picture on one width.
    // Each picture shown on phones records its shape (narrowAr), so the proof frame below is sized in the server HTML.
    const narrowAr: number[] = [];
    const dgPic = (p: AnyRec | null | undefined, only = ''): string => {
        if (!p) return '';
        const on = only ? ` ${only}` : '';
        if (p.narrow) return dgPic({ ...p, narrow: undefined }, 'only-wide') + dgPic(p.narrow, 'only-narrow');
        if (p.phone && Array.isArray(p.mcrop)) {
            const flat = dgPic({ real: screenOf(p.phone).file, size: SCREEN_PX, crop: [0, 0, ...SCREEN_PX], mcrop: p.mcrop, alt: p.alt }, 'only-narrow');
            return only === 'only-narrow' ? flat : dgPic({ ...p, mcrop: undefined }, 'only-wide') + flat;
        }
        if (p.phone) {
            if (only !== 'only-wide') narrowAr.push(0); // a phone frame fills the proof frame
            return `<div class="dg-pic dg-pic--phone${on}">${phone(p)}</div>`;
        }
        const crop = p.crop === 'win' ? 'win' : Array.isArray(p.crop) ? p.crop : p.crop?.split(',').map(Number);
        const mcrop = Array.isArray(p.mcrop) ? p.mcrop : undefined;
        const sh = shot(p.lab || p.r11 ? { lab: p.lab, r11: p.r11, size: p.size, crop, mcrop, alt: p.alt } : { real: p.real || p.cap, size: p.size, density: p.density, crop, mcrop, alt: p.alt });
        if (only !== 'only-wide') narrowAr.push(mcrop ? mcrop[2] / mcrop[3] : sh.ar); // editorial.css: a phone shows the mcrop
        return `<div class="dg-pic dg-pic--desk${on}" style="--ar:${sh.ar.toFixed(4)}">${sh.html}</div>`;
    };
    M.steps.forEach((st: AnyRec) => {
        st.capHTML = esc(st.cap || '');
        for (const m of M.modes || []) if (st[m.id]) st[m.id].capHTML = esc(st[m.id].cap || st.cap || '');
    });
    // The panel's title, words and caption keep the height of the longest step in any mode (engines/reserve.js), so playing
    // the walkthrough never resizes the panel or the page.
    const dgAll = (k: string): string[] => M.steps.flatMap((st: AnyRec) => [st[k], ...(M.modes || []).map((m: AnyRec) => st[m.id]?.[k])]).filter(Boolean);
    const dgId = `${s.id || 'diagram'}-dg`;
    const rail = stepRailHTML({ id: dgId, label: 'Steps', panel: `${dgId}-panel`, stops: M.steps.map((st: AnyRec) => ({ id: st.id, label: st.label, icon: st.icon })) });
    const shots = M.steps
        .flatMap((st: AnyRec, i: number) => [
            `<div class="dg__shot${i === 0 ? ' is-on' : ''}" data-shot="${i}" data-variant="auto">${dgPic(st.shot)}</div>`,
            ...(M.modes || [])
                .filter((m: AnyRec) => st[m.id]?.shot)
                .map((m: AnyRec) => `<div class="dg__shot" data-shot="${i}" data-variant="${esc(m.id)}">${dgPic(st[m.id].shot)}</div>`),
        ])
        .join('');
    // Phones (diagram.css): the proof frame takes the tallest of the walkthrough's pictures, at most a 1.25 frame, so every
    // step's picture starts right under the board and nothing below moves between steps or when the page's script arrives.
    const sha = narrowAr.length ? Math.min(...narrowAr.map((r) => Math.max(1.25, r))) : 1.25;
    const modes = M.modes
        ? `<div class="dg__modes"><span class="dg__ml" id="dg-ml">${M.modeLabel}</span><div class="seg" role="radiogroup" aria-labelledby="dg-ml">${M.modes
              .map((m: AnyRec, i: number) => `<button type="button" role="radio" data-dg-mode="${esc(m.id)}" aria-checked="${i === 0}">${m.label}</button>`)
              .join('')}</div></div>`
        : '';
    return `${secOpen(s, F, 'ed-sec--diagram')}
    <figure class="ed-plate ed-dg">
      <div class="dg dg--stage">
        <div class="dg__head"><div class="dg__ctls">${modes}<button type="button" class="dg__play" data-dg-play data-state="paused" aria-label="Play the walkthrough">${PLAY_SVG}<span>Play</span></button></div></div>
        ${rail}
        <div class="dg__body">
          <div class="dg__map" aria-hidden="true" style="${boardStyle(M)}"></div>
          <aside class="dg__panel" aria-live="off" id="${dgId}-panel" role="tabpanel">
            <p class="dg__count" data-dg-count>1 of ${M.steps.length}</p>
            <h3 class="ed-reserve"><span data-dg-title>${M.steps[0].title}</span>${reserveHTML(dgAll('title'))}</h3>
            <p class="dg__say ed-reserve"><span data-dg-say>${M.steps[0].say}</span>${reserveHTML(dgAll('say'))}</p>
            <div class="dg__shots" style="--sha:${sha.toFixed(4)}">${shots}</div>
            <p class="dg__cap ed-reserve"><span data-dg-cap>${M.steps[0].capHTML}</span>${reserveHTML(dgAll('capHTML'))}</p>
          </aside>
        </div>
      </div>
    </figure></div></section>`;
}

/** A walkthrough: the step rail, then the current stop's words and its screen, so the reader keeps the words in view while
 *  stepping (client: step-rail.js armWalk). A beat is { station, icon, title, text, pic, time?, link?: { href, label } }.
 *  Feature `walk` sections and every use case's #journey (pages/R11UseCasePage.tsx) render through it.
 *  The screen is as large as its pictures need (walkShape): stops drawn from cards and crops sit beside the words, in the
 *  loop's anatomy; a walk that shows whole app windows puts the words above one full-width screen, so the windows stay
 *  readable. Either way the screen takes its tallest picture's shape, so a card never floats in an empty frame. */
export function walkHTML(s: AnyRec, F: AnyRec) {
    const n = s.beats.length;
    const id = `${s.id}-walk`;
    const shape = walkShape(s.beats);
    return `${secOpen(s, F, 'ed-sec--walk')}
    <div class="ed-walk${shape.wide ? ' ed-walk--wide' : ''}" data-walk style="--n:${n}">
      ${stepRailHTML({ id, label: 'Steps of the walkthrough', stops: s.beats.map((b: AnyRec) => ({ label: b.station, icon: b.icon })) })}
      <div class="ed-walk__stage">
        <div class="ed-walk__caps" data-quiet>${s.beats
            .map(
                (b: AnyRec, i: number) =>
                    `<div class="ed-walk__cap" role="tabpanel" id="${stepTabIds(id, b, i).panel}" aria-labelledby="${stepTabIds(id, b, i).tab}"${i === 0 ? ' data-on' : ''} data-wc="${i}">
          <p class="ed-walk__n">${b.time ? `<time class="tnum">${esc(b.time)}</time>` : ''}${labTag(b.pic)}</p>
          <h3>${b.title}</h3><p class="ed-walk__p">${b.text}</p>${
              b.link ? `<a class="ed-quiet ed-walk__link" href="${esc(b.link.href)}">${esc(b.link.label)} ${ARROW}</a>` : ''
          }</div>`,
            )
            .join('')}
          <div class="ed-walk__nav"><button type="button" data-wstep="-1" aria-label="Previous step"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5M11 18l-6-6 6-6"/></svg></button><button type="button" data-wstep="1" aria-label="Next step">${ARROW}</button></div>
        </div>
        <div class="ed-plate ed-walk__screen" style="--walk-ar:${shape.ar.toFixed(4)}" ${plateAttrs(F.palette, '0.5,0.2,1.05')}>${art}
          ${s.beats.map((b: AnyRec, i: number) => `<div class="ed-layer"${i === 0 ? ' data-on' : ''} data-wl="${i}">${fitted(b.pic)}</div>`).join('')}
        </div>
      </div>
    </div></div></section>`;
}

/** The walk's layout and its screen's shape on wide screens. A capture shows at most 1.1x its natural width (editorial.css),
 *  so a walk with a picture wider than the side column (WALK_SIDE_W, minus the layer padding WALK_PAD) takes the full-width
 *  screen (WALK_WIDE_W). The screen is then tall enough for its tallest picture at the width that picture really shows at,
 *  within a band per layout (a portrait picture shrinks a little rather than make the frame tower over the words).
 *  Phones use their own near-square screen (editorial.css). */
const WALK_SIDE_W = 760;
const WALK_WIDE_W = 1200;
const WALK_PAD = 36;
const WALK_WIDE_NAT = 900;
function walkShape(beats: AnyRec[]): { wide: boolean; ar: number } {
    const pics = beats.flatMap((b: AnyRec) => {
        const p = b.pic;
        if (!p || p.code || p.pair || p.phone) return [];
        const w = p.narrow ? { ...p, narrow: undefined } : p;
        if (typeof w.html === 'string') return [{ ar: w.ar || 1.3, natW: w.w || 560, cap: false }];
        const sh = shot(w);
        return [{ ar: sh.ar, natW: sh.natW, cap: true }];
    });
    const wide = pics.some((p) => p.cap && p.natW >= WALK_WIDE_NAT);
    const W = wide ? WALK_WIDE_W : WALK_SIDE_W;
    const [lo, hi] = wide ? [1.7, 2.4] : [1.2, 1.9];
    if (!pics.length) return { wide, ar: wide ? 1.74 : 1.6 };
    const tallest = Math.max(...pics.map((p) => Math.min(W - WALK_PAD * 2, p.natW * 1.1) / p.ar));
    return { wide, ar: Math.min(hi, Math.max(lo, W / (tallest + WALK_PAD * 2))) };
}

function ledgerHTML(s: AnyRec, F: AnyRec) {
    const rows = s.rows
        .map(
            (r: AnyRec, i: number) => `<li class="ed-lg__row"${i === 0 ? ' data-on' : ''} data-li="${i}">
      <h3 class="ed-lg__h"><button type="button" id="${esc(s.id)}-r${i}" aria-expanded="${i === 0}" aria-controls="${esc(s.id)}-b${i}"><span class="ed-lg__t">${esc(r.title)}</span><span class="ed-lg__c">${esc(
                r.claim,
            )}</span><span class="ed-lg__x" aria-hidden="true">${PLUS}</span></button></h3>
      <div class="ed-lg__body"${i === 0 ? '' : ' inert'} id="${esc(s.id)}-b${i}" role="region" aria-labelledby="${esc(s.id)}-r${i}"><div class="ed-lg__in">
        <p class="ed-lg__p">${r.body}</p>
        ${r.specs ? `<dl class="ed-specs">${r.specs.map(([k, v]: [string, string]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join('')}</dl>` : ''}
        <figure class="ed-lg__fig"><div class="ed-frame" ${plateAttrs(F.palette, '0.5,0.2,1')}>${art}<div class="ed-layer" data-on>${fitted(r.pic || { code: r.code })}</div></div><figcaption class="ed-cap"><span>${esc(
                r.cap,
            )}</span>${labTag(r.pic)}</figcaption></figure>
      </div></div>
    </li>`,
        )
        .join('');
    const proof = `<div class="ed-lg__proof"><div class="ed-frame" ${plateAttrs(F.palette, '0.62,0.18,1.05')}>${art}${s.rows
        .map((r: AnyRec, i: number) => `<div class="ed-layer"${i === 0 ? ' data-on' : ''} data-lp="${i}">${fitted(r.pic || { code: r.code })}</div>`)
        .join('')}</div>
      <p class="ed-cap"><span data-lp-cap>${esc(s.rows[0].cap)}</span><span data-lp-tag>${labTag(s.rows[0].pic)}</span></p></div>`;
    return `${secOpen(s, F, 'ed-sec--ledger')}<div class="ed-lg" data-ledger><ol class="ed-lg__rows">${rows}</ol>${proof}</div></div></section>`;
}

function faqHTML(s: AnyRec, F: AnyRec) {
    return `<section class="ed-sec ed-sec--faq" id="${esc(s.id || 'faq')}" data-sky="${esc(F.sky)}" aria-labelledby="faq-h"><div class="wrap ed-faq">
    <div class="ed-faq__head" data-quiet>${eyebrowHTML(s.eyebrow)}<h2 id="faq-h">${s.title}</h2>${s.lede ? `<p class="ed-lede">${s.lede}</p>` : ''}</div>
    <div class="ed-faq__list">${s.items
        .map(([q, a]: [string, string]) => `<details class="ed-qa"><summary><span>${q}</span>${PLUS}</summary><div class="ed-qa__a">${a.split('\n').map((p) => `<p>${p}</p>`).join('')}</div></details>`)
        .join('')}</div>
  </div></section>`;
}

function closeHTML(slug: string, F: AnyRec, D: AnyRec) {
    const c = D.close;
    const guide = c.guide ? ` <span aria-hidden="true">·</span> <a href="${esc(c.guide)}">Read the guide</a>` : '';
    return `<section class="ed-close" id="waitlist" data-sky="ember" aria-label="Get Happier 0.3"><div class="stage" data-stage></div>
    <div class="wrap ed-close__in" data-quiet>${icon(F.icon, 44)}<h2>${c.title}</h2><p>${c.text}</p>
      <div class="ed-close__form" data-inline-waitlist="${esc(slug)}">
        <button type="button" class="btn btn--solid" data-open-waitlist="close-${esc(slug)}">Join 0.3 Alpha</button>
      </div>
      <p class="ed-close__alt">${ZERO_TWO.ask} <a href="${ZERO_TWO.href}" target="_blank" rel="noopener">${ZERO_TWO.go}</a>${guide}</p>
    </div></section>`;
}

export function renderEditorialHtml(slug: string, D: AnyRec): string {
    const F = (FEATURES as AnyRec)[slug] || { icon: 'apps', label: slug, sky: 'daybreak', palette: 'daybreak' };
    const renderers: Record<string, (s: AnyRec, f: AnyRec) => string> = {
        benefits: benefitsHTML,
        ecosystem: ecosystemHTML,
        spotlights: spotlightsHTML,
        contrast: contrastHTML,
        cards: cardsHTML,
        diagram: diagramHTML,
        walk: walkHTML,
        ledger: ledgerHTML,
        faq: faqHTML,
        extras: extrasHTML,
        bars: barsHTML,
        seat: seatHTML,
        loop: loopHTML,
        gets: getsHTML,
        custom: customHTML,
        tabs: tabsHTML,
    };
    const body = D.sections.map((s: AnyRec) => renderers[s.type]?.(s, F) || '').join('');
    // `look: 'scenes'` is the quiet look around live scenes (public/r11/styles/shared/scenes.css); a page takes it on when its words fit it.
    return `<div class="ed ed--${esc(slug)}${D.look ? ` ed--${esc(D.look)}` : ''}" data-r11-feature="${esc(slug)}">${heroHTML(slug, F, D)}${body}${closeHTML(slug, F, D)}</div>`;
}

export { featureHrefFor };
