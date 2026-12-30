import { DOWNLOAD_TOTAL, LICENSE_URL } from '../../../data/downloads';
import { NAMED_AGENTS } from '../../agentRoster';
import { ALPHA_MODE, alphaCtaHTML } from '../../engines/alpha-shim.js';
import { scenesHTML } from '../../home/html.js';

// The calls to action in the hero and the closing dusk: rendered here while the alpha is not out, so they hold their space
// from the first paint (home.js paints the same markup again; after launch it fills the slots with the visitor's downloads).
const CTA = (place: string) => (ALPHA_MODE ? alphaCtaHTML(place) : '');

/** The line above the headline. While the alpha is not out there is no release to announce, so it says what holds from the first day;
 *  after launch it is the latest release again (home.js fills in the version and the day). */
const ARROW = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
const EYEBROW = ALPHA_MODE
  ? `<a class="eyebrow" href="/security#post-quantum"><i class="pip"></i><span>End-to-end encrypted, and post-quantum ready</span>${ARROW}</a>`
  : `<a class="eyebrow" href="/changelog" id="fresh"><i class="pip"></i><span><span id="freshVersion">Changelog</span><time id="freshDate" hidden></time></span>${ARROW}</a>`;

export const STYLE = `
  /* Round 5, on the round 4 shell. Round 4: Atmosphere refined, with the best of Instrument. One quiet material behind the page (warm neutral, a
     slow sky, the dot field), one framed hero where the planet becomes the wallpaper and the real app rises in front
     of it, regular-weight type, rails and rules for structure, and one dot language for every picture.
     Blur is spent in two places only: the nav pill and the hero window (when its capture has real transparency).
     Every in-flow sheet is a strong fill with the flat edge, so scrolling never pays for a backdrop. */
  canvas { display: block; }

  /* ── Hero: logos around the planet, no patches ──────────────────────────────────────────────────────────────────────── */
  .hmark__in::before { display: none; }
  .hmark__in { opacity: .72; }
  .hmark canvas.hmark__hot { position: absolute; left: 0; top: 0; opacity: 0; transition: opacity .7s var(--ease-out); }
  .hmark[data-on] canvas.hmark__hot { opacity: 1; }
  .hmark[data-on] .hmark__in { opacity: 1; transform: scale(1.18); }
  .marks[data-logos="over"] .hmark__in { opacity: .82; }
  .perch { position: absolute; right: clamp(20px, 5%, 64px); bottom: 100%; display: flex; align-items: flex-end; gap: 6px; pointer-events: none; overflow: hidden; }
  .perch .fig canvas { margin-bottom: -1px; }

  /* ── The figures: everyone stands on the same floor ─────────────────────────────────────────────────────────────────── */
  .fig { display: inline-flex; flex: none; align-items: flex-end; transition: transform .8s var(--ease-out); transition-delay: calc(var(--i, 0) * 45ms); }

  @media (prefers-reduced-motion: reduce) {
    .fig, .hmark__hot { transition: none !important; }
    .perch { display: none; }
  }

  /* The closing planet needs less room on a short page */
  .dusk { min-height: 56svh; padding-block: 88px 104px; }
  @media (max-width: 720px) {
    .dusk { min-height: 0; }
  }
  /* One even rhythm: chapter openers no longer sit in a screen of air, and captures fill more of their plates.
     The band is set on #main, over the one on :root below. */
  #main { --band: clamp(56px, 4.8vw, 80px); }
  /* Round 12, light is a white page (owner): the hero frame is neutral glass with no warm wash, and the floating brand
     marks are the text ink, not a grey. The planet keeps its colour; it is the one picture, not a tint. */
  :root[data-theme="light"] #main { --frame-fill: #fff; --frame-pool: rgba(255, 255, 255, 0.92); }
  @media (prefers-color-scheme: light) { :root:not([data-theme="dark"]) #main { --frame-fill: #fff; --frame-pool: rgba(255, 255, 255, 0.92); } }
  :root[data-theme="light"] #main .frame::before { background: none; }
  :root[data-theme="light"] #main .hmark__in { opacity: .95; }
  @media (prefers-color-scheme: light) { :root:not([data-theme="dark"]) #main .frame::before { background: none; } :root:not([data-theme="dark"]) #main .hmark__in { opacity: .95; } }
  @media (max-width: 680px) { #main { --band: 48px; } }

  :root {
    --band: clamp(96px, 10vw, 152px);
    --gut: clamp(20px, 2.6vw, 36px);
    --frame-inset: 12px;
    --frame-top: 72px;
    --rule: var(--line); --rule-2: var(--line-2);
    --t-fg: var(--fg); --t-dim: var(--fg-3); --t-ok: var(--live); --t-warn: var(--attention); --t-me: var(--sun-ink);
    --frame-fill: rgba(14, 13, 12, 0.46);
    --frame-pool: rgba(12, 11, 10, 0.86);
    --win-veil: rgba(10, 9, 8, 0.42);
  }
  :root[data-theme="light"] { --frame-fill: rgba(251, 250, 248, 0.5); --frame-pool: rgba(248, 246, 242, 0.9); --win-tone: 1.04; --win-veil: rgba(253, 251, 248, 0.66); }
  @media (prefers-color-scheme: light) { :root:not([data-theme="dark"]) { --frame-fill: rgba(251, 250, 248, 0.5); --frame-pool: rgba(248, 246, 242, 0.9); --win-tone: 1.04; --win-veil: rgba(253, 251, 248, 0.66); } }
  html { scroll-padding-top: 88px; }

  /* ── Type ───────────────────────────────────────────────────────────────────────────────────────────────── */
  h1, .h2, h3 { font-family: var(--display); margin: 0; text-wrap: balance; }
  h1 { font-size: var(--fs-display); font-weight: 400; line-height: 1.02; letter-spacing: var(--track-display); }
  .h2 { font-size: var(--fs-h2); font-weight: 400; line-height: 1.08; letter-spacing: var(--track-h2); }
  h3 { font-size: var(--fs-h3); font-weight: 500; line-height: 1.3; letter-spacing: -0.014em; }
  .soft { color: var(--fg-3); }
  .lede { margin: 18px 0 0; max-width: 58ch; color: var(--fg-2); font-size: var(--fs-lede); line-height: 1.55; text-wrap: pretty; }
  .ul { color: var(--fg); text-decoration: underline; text-decoration-color: var(--line-2); text-underline-offset: 3px; transition: text-decoration-color .2s; }
  .ul:hover { text-decoration-color: var(--fg-3); }
  code { font-size: 0.88em; }

  /* ── Page structure: rails on the column, a rule above every section (from Instrument, quieter) ──────────── */
  main { position: relative; }
  .s { position: relative; z-index: 1; }
  .s > .page { position: relative; width: min(100% - 24px, var(--page)); margin-inline: auto; padding: var(--band) var(--gut); border-top: 1px solid var(--rule); }
  .flush { margin-inline: 0; }
  .ruled { overflow: clip; background: var(--sheet); border: 1px solid var(--sheet-edge); border-radius: var(--sheet-r); }
  .rails { top: var(--rails-top, 200svh); }
  .ruled__in { display: grid; width: calc(100% + 1px); margin-bottom: -1px; }
  .ruled__in > * { min-width: 0; border-right: 1px solid var(--rule); border-bottom: 1px solid var(--rule); }

  /* ── Hero: a framed panel. At rest a sunrise under the headline; scrolling, the planet rises into the wallpaper and
        the real app window rises in front of it. ─────────────────────────────────────────────────────────────── */
  .pull { position: relative; height: 200svh; }
  .pull__pin { position: sticky; top: 0; height: 100svh; min-height: 600px; }
  .frame { position: absolute; top: var(--frame-top); left: max(var(--frame-inset), env(safe-area-inset-left, 0px)); right: max(var(--frame-inset), env(safe-area-inset-right, 0px)); bottom: var(--frame-inset);
    border-radius: var(--r-4); overflow: hidden; isolation: isolate; background: var(--frame-fill);
    border: 1px solid var(--edge); border-top-color: var(--edge-top); border-bottom-color: var(--edge-bottom); box-shadow: var(--shadow-float); }
  .frame::before { content: ""; position: absolute; inset: 0; z-index: 0; pointer-events: none; background: radial-gradient(70% 60% at 50% 100%, color-mix(in srgb, var(--sun) 9%, transparent), transparent 70%); }
  .world { position: absolute; inset: 0; z-index: 1; }
  .stage { position: absolute; inset: 0; }
  .stage__layer { position: absolute; inset: 0; }
  .stage__bloom { filter: blur(16px) saturate(1.4); mix-blend-mode: screen; opacity: .8; }
  :root[data-theme="light"] .stage__bloom { filter: blur(22px) saturate(1.15); mix-blend-mode: multiply; opacity: .32; }
  @media (prefers-color-scheme: light) { :root:not([data-theme="dark"]) .stage__bloom { filter: blur(22px) saturate(1.15); mix-blend-mode: multiply; opacity: .32; } }
  .stage canvas { transition: opacity .5s var(--ease-out); }

  .hero__copy { position: absolute; inset: 0 0 auto; z-index: 3; display: flex; flex-direction: column; align-items: center; text-align: center; padding: clamp(28px, 6.4svh, 76px) var(--gut) 0; will-change: transform, opacity; }
  /* A soft pool of the frame's own paint under the words, so the planet's halo never crosses running text */
  .hero__copy::before { content: ""; position: absolute; left: 50%; top: 52%; width: min(980px, 110%); height: 74%; transform: translate(-50%, -50%); z-index: -1; pointer-events: none;
    background: radial-gradient(50% 50% at 50% 50%, var(--frame-pool) 0%, color-mix(in srgb, var(--frame-pool) 70%, transparent) 45%, transparent 100%); }
  .eyebrow { display: inline-flex; align-items: center; gap: 8px; font-size: 13.5px; color: var(--fg-2); transition: color .2s; }
  .eyebrow:hover { color: var(--fg); }
  .eyebrow .pip { width: 6px; height: 6px; border-radius: 9px; background: var(--sun); }
  .eyebrow time { color: var(--fg); font-variant-numeric: tabular-nums; }
  .eyebrow svg { color: var(--fg-3); transition: transform .3s var(--ease-out); }
  .eyebrow:hover svg { transform: translateX(2px); }
  .hero h1 { margin-top: 22px; max-width: 14ch; }
  /* The name's line never lays out again: its height is fixed and both parts are placed by transform alone, so a swap cannot move anything else on the page, vertically or sideways. */
  .hl { display: block; position: relative; height: 1lh; white-space: nowrap; }
  .hl__part { position: absolute; left: 50%; top: 0; will-change: transform; transition: transform 1s cubic-bezier(.5, 0, .12, 1); }
  .hl[data-still] .hl__part { transition: none; }
  .hl__part > span { display: inline-block; }
  .hero__sub { margin: 20px auto 0; max-width: 60ch; font-size: var(--fs-lede); line-height: 1.55; color: var(--fg-2); text-wrap: balance; }
  .hero__sub a { color: var(--fg); text-decoration: underline; text-decoration-color: color-mix(in srgb, currentColor 40%, transparent); text-underline-offset: 3px; }
  .hero__cta { display: flex; flex-direction: column; align-items: center; gap: 16px; margin-top: 32px; max-width: 100%; }

  /* The window: the app's own capture over the wallpaper. When the capture carries real transparency, the glass layer
     behind it blurs the wallpaper the way macOS vibrancy does; an opaque capture needs no blur and pays for none. */
  .appstage { position: absolute; inset: 0; z-index: 2; pointer-events: none; visibility: hidden; }
  .appwin { position: absolute; left: 50%; top: 0; width: 100px; margin: 0; border-radius: 12px; opacity: 0; will-change: transform, opacity; box-shadow: var(--shadow-window); }
  .appwin__glass { position: absolute; inset: 0; border-radius: inherit; background: var(--glass-fill); }
  /* On the window itself, never on a child: the window animates opacity and will-change, which makes it a backdrop root, so a child's filter would see an empty backdrop and blur nothing. */
  .appwin[data-alpha] { -webkit-backdrop-filter: blur(var(--win-blur, 30px)) saturate(1.6); backdrop-filter: blur(var(--win-blur, 30px)) saturate(1.6); }
  /* A veil of the page's own paint between the wallpaper and the capture: the planet is vivid at rest, and through the panes it has to be quiet enough for the app's small coloured text. The capture itself is untouched. */
  .appwin[data-material] .appwin__glass { background: var(--win-veil); }
  /* The app's text colours expect a quiet backing. Behind glass panes the page dims a bright wallpaper in dark and lifts it in light, so secondary text holds over the planet's limb. */
  .appwin[data-material] { -webkit-backdrop-filter: blur(var(--win-blur, 30px)) saturate(1.3) brightness(var(--win-tone, .8)); backdrop-filter: blur(var(--win-blur, 30px)) saturate(1.3) brightness(var(--win-tone, .8)); }
  .appwin::after { content: ""; position: absolute; inset: 0; border-radius: inherit; pointer-events: none; box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.1) inset; }
  :root[data-theme="light"] .appwin::after { box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.06) inset; }
  @media (prefers-color-scheme: light) { :root:not([data-theme="dark"]) .appwin::after { box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.06) inset; } }
  .appwin[data-cut] { border-bottom-left-radius: 0; border-bottom-right-radius: 0; }
  .appwin img:not([src]), .appphone img:not([src]) { visibility: hidden; }
  /* The phone in front of the window's corner: phone.js's device around the whole screen, drawing its own frame and shadow. home.js places both. */
  .appphone { position: absolute; left: 0; top: 0; width: 100px; margin: 0; opacity: 0; will-change: transform, opacity; }
  .appstage[data-arrive] > .appwin, .appstage[data-arrive] > .appphone { transition: transform .8s var(--ease-out), opacity .5s var(--ease-out); }
  .appstage[data-arrive] > .appphone { transition-delay: .08s; } /* the first view's pair arrives once, the phone a beat after the window */
  @media (max-width: 680px) { #appwin .perch { right: auto; left: 7%; } } /* the window runs off the frame's right edge on a phone, so the Bots sit on the end that shows */
  .shot { position: relative; overflow: hidden; aspect-ratio: var(--ar, 1.6); border-radius: inherit; }
  .shot img { position: absolute; max-width: none; height: auto; width: calc(100% / var(--cw, 1)); left: calc(-100% * var(--cx, 0) / var(--cw, 1)); top: calc(-100% * var(--cy, 0) / var(--ch, 1)); }

  /* ── Proof: facts on a rule, straight under the hero ───────────────────────────────────────────────────────── */
  .proof .page { padding-block: 40px 0; border-top: 0; }
  .proof .ruled__in { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .tile-n { display: flex; flex-direction: column; gap: 4px; padding: 22px var(--gut) 24px; transition: background-color .2s; }
  .tile-n:hover { background: var(--fill); }
  .tile-n b { font-weight: 400; font-size: clamp(30px, 2.8vw, 40px); letter-spacing: -0.035em; line-height: 1.1; font-variant-numeric: tabular-nums; }
  .tile-n span { font-size: 13.5px; color: var(--fg-2); }

  /* ── The FAQ opens and closes smoothly (its look is home-scenes.css) ────────────────────────────────────────────── */
  @media (prefers-reduced-motion: no-preference) {
    @supports selector(::details-content) {
      :root { interpolate-size: allow-keywords; }
      .qa::details-content { height: 0; overflow: clip; opacity: 0; transition: height .4s var(--ease-out), opacity .3s, content-visibility .4s allow-discrete; }
      .qa[open]::details-content { height: auto; opacity: 1; }
    }
  }

  /* ── Dusk: the planet low on the horizon, the page rests on it ─────────────────────────────────────────── */
  .dusk { position: relative; min-height: 92svh; display: grid; align-items: center; padding-block: 120px 160px; text-align: center; overflow: hidden; }
  .dusk .stage { inset: 0; pointer-events: none; }
  .dusk__inner { position: relative; z-index: 1; display: flex; flex-direction: column; align-items: center; }
  .dusk__inner::before { content: ""; position: absolute; left: 50%; top: 50%; width: min(980px, 120%); height: 150%; transform: translate(-50%, -50%); z-index: -1; pointer-events: none;
    background: radial-gradient(50% 50% at 50% 50%, var(--frame-pool) 0%, color-mix(in srgb, var(--frame-pool) 70%, transparent) 45%, transparent 100%); }
  .dusk .lede { margin-inline: auto; }

  /* ── Tablet and phone: recomposed ──────────────────────────────────────────────────────────────────────── */
  @media (max-width: 1000px) {
    .proof .ruled__in { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  }
  @media (max-width: 680px) {
    :root { --band: 88px; --frame-inset: 8px; --frame-top: 68px; }
    .frame { border-radius: 20px; }
    .pull { height: 160svh; } /* the phone scene is shorter than the desktop one: the phone fills the frame as the words leave (home.js paintHero) */
    .hero__copy { padding-top: clamp(24px, 5svh, 48px); }
    .hero h1 { margin-top: 18px; }
    .hero__sub { font-size: 16px; }
    .proof .page { padding-top: 24px; }
    .proof .ruled__in { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .tile-n:last-child { grid-column: 1 / -1; }
    .dusk { padding-block: 96px 120px; }
  }
  /* Headline: "Run <agent>" keeps its fixed-height line; "Everywhere you go." carries the live site's vertical gradient. */
  #hero h1 { font-size: var(--fs-hero); margin-top: 14px; }
  .agent { display: inline-block; vertical-align: top; text-align: left; /* the hero centres its text; mid-scramble the name is narrower or wider than its box, and centring it opened a second gap after "Run" */ white-space: nowrap; overflow-x: clip; overflow-clip-margin: 0.14em; padding-bottom: 0.12em; margin-bottom: -0.12em;
    transition: width .7s cubic-bezier(.5, 0, .12, 1); }
  /* The varying words' colour: one rule for the rotating name or phrase, the era line and the intro's line */
  .agent, .hl-grad { background: linear-gradient(100deg, var(--fg) 0%, var(--fg) 34%, var(--sun-ink) 72%, var(--ember) 100%); -webkit-background-clip: text; background-clip: text; color: transparent; -webkit-text-fill-color: transparent; }
  .hl-grad { padding-bottom: 0.12em; margin-bottom: -0.12em; }
  /* The lead word(s) before it ("Run", "Review", "Ship to"): a clipped box that eases to its new width, like the name's */
  .lead { display: inline-block; vertical-align: top; text-align: left; white-space: pre; overflow-x: clip; overflow-clip-margin: 0.14em; transition: width .7s cubic-bezier(.5, 0, .12, 1); }
  .hl[data-still] .agent, .hl[data-still] .lead { transition: none; }
  /* Before home.js places the parts by transform, they sit in ordinary centred flow with a real space between them (headline.js
     has already written this visit's first phrase), so the hand-over to placed parts moves nothing. */
  .hl:not([data-placed]) .hl__part { position: static; }
  /* ?head=era: a static first line that may wrap at its phrase break on a phone; the headline's own size is fitted once */
  .hl[data-mode="era"] { height: auto; white-space: normal; }
  .hl[data-mode="era"] .hl__part { display: none; }
  .hl__era > span { white-space: nowrap; }
  #hero h1[data-head="era"] { max-width: none; }
  .hl__part { transition: transform .7s cubic-bezier(.5, 0, .12, 1); }
  .hl2 { display: block; white-space: nowrap; padding-bottom: 0.12em; margin-bottom: -0.12em;
    background-image: linear-gradient(to bottom, var(--fg) 0.2em, var(--hl-soft) calc(0.2em + 1lh)); -webkit-background-clip: text; background-clip: text; color: transparent; -webkit-text-fill-color: transparent; }
  :root { --hl-soft: rgba(243, 241, 236, 0.5); }
  :root[data-theme="light"] { --hl-soft: rgba(25, 23, 20, 0.5); }
  @media (prefers-color-scheme: light) { :root:not([data-theme="dark"]) { --hl-soft: rgba(25, 23, 20, 0.5); } }

  /* Provider marks: dots on small canvases, placed by engines/marks.js in the world's own pixels */
  .marks { position: absolute; inset: 0; z-index: 2; pointer-events: none; }
  .hmark { position: absolute; left: 0; top: 0; will-change: transform; }
  .hmark[hidden] { display: none; }
  .hmark__in { position: relative; opacity: .82; transition: opacity .7s var(--ease-out), transform .9s var(--ease-out); }
  .hmark canvas { display: block; position: relative; }
  /* A breath of the frame's own paint under each mark, so its dots hold over the glyphs. A shade, never a tile. */
  .hmark__in::before { content: ""; position: absolute; inset: -34%; border-radius: 50%; background: radial-gradient(closest-side, var(--mark-shade) 0%, color-mix(in srgb, var(--mark-shade) 50%, transparent) 55%, transparent 100%); }
  .hmark[data-on] .hmark__in { opacity: 1; transform: scale(1.22); }
  :root { --mark-shade: rgba(10, 9, 8, 0.72); }
  :root[data-theme="light"] { --mark-shade: rgba(252, 250, 247, 0.82); }
  @media (prefers-color-scheme: light) { :root:not([data-theme="dark"]) { --mark-shade: rgba(252, 250, 247, 0.82); } }

  /* Downloads: one lead, quieter glass beside it, the command as a quiet line */
  .hero__cta { gap: 0; margin-top: 28px; width: 100%; }
  .dla { display: flex; flex-direction: column; align-items: center; gap: 14px; max-width: 100%; }
  .dla__row { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 8px; }
  .dlb { position: relative; display: inline-flex; align-items: stretch; height: 46px; border-radius: var(--r-2); color: var(--fg); font-size: 14.5px; font-weight: 500; letter-spacing: -0.008em;
    background: color-mix(in srgb, var(--fg) 7%, transparent); box-shadow: 0 0 0 1px var(--line-2) inset, 0 1px 0 rgba(255, 255, 255, 0.04) inset;
    -webkit-backdrop-filter: blur(20px) saturate(1.4); backdrop-filter: blur(20px) saturate(1.4); transition: background-color .2s; }
  .dlb:hover { background: color-mix(in srgb, var(--fg) 12%, transparent); }
  .dlb > a, .dlb > button.dlb__go { display: inline-flex; align-items: center; gap: 9px; padding: 0 15px 0 11px; border-radius: inherit; white-space: nowrap; color: inherit; font: inherit; letter-spacing: inherit; }
  .dlb canvas { flex: none; }
  .dlb__more { display: grid; place-items: center; width: 34px; border-left: 1px solid var(--line-2); border-radius: 0 var(--r-2) var(--r-2) 0; color: inherit; opacity: .72; transition: opacity .2s, background-color .2s; }
  .dlb__more:hover, .dlb__more[aria-expanded="true"] { opacity: 1; background: color-mix(in srgb, var(--fg) 8%, transparent); }
  .dlb__more svg { transition: transform .25s var(--ease-out); }
  .dlb__more[aria-expanded="true"] svg { transform: rotate(180deg); }
  .dlb--lead { color: var(--on-btn); background: color-mix(in srgb, var(--btn) 94%, transparent); box-shadow: 0 10px 30px -12px rgba(0, 0, 0, 0.45); }
  .dlb--lead:hover { background: color-mix(in srgb, var(--btn) 84%, transparent); }
  .dlb--lead .dlb__more { border-left-color: color-mix(in srgb, var(--on-btn) 16%, transparent); }
  .dlb--lead .dlb__more:hover, .dlb--lead .dlb__more[aria-expanded="true"] { background: color-mix(in srgb, var(--on-btn) 8%, transparent); }
  .dla__web { display: inline-flex; align-items: center; gap: 6px; height: 46px; padding: 0 8px; font-size: 14.5px; font-weight: 500; color: var(--fg-2); transition: color .2s; white-space: nowrap; }
  .dla__web:hover { color: var(--fg); }
  .dla__web svg { transition: transform .35s var(--ease-out); }
  .dla__web:hover svg { transform: translateX(2px); }
  .dla__foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 2px 16px; font-size: 13px; color: var(--fg-3); }
  .dla__count { font-variant-numeric: tabular-nums; }
  .dlb > .dlb__go:only-child { padding: 0 20px; } /* a label without a mark or a menu (Join 0.3 Alpha) */
  .dlmenu { position: fixed; z-index: 60; width: 292px; padding: 6px; border-radius: var(--r-2); --glass-fill: light-dark(rgba(255, 255, 255, 0.5), rgba(44, 42, 46, 0.46)); --glass-filter: blur(32px) saturate(1.6); transform-origin: var(--ox, 50%) var(--oy, 0%); animation: dlmenu-in .18s var(--ease-out); }
  .dlmenu[hidden] { display: none; }
  @keyframes dlmenu-in { from { opacity: 0; transform: scale(.97) translateY(-3px); } }
  .dlmenu p { margin: 0; padding: 8px 10px 6px; font-size: 12.5px; line-height: 1.45; color: var(--fg-2); }
  .dlmenu a { display: flex; align-items: center; gap: 10px; min-height: 40px; padding: 5px 10px; border-radius: var(--r-1); font-size: 13.5px; color: var(--fg); transition: background-color .15s; }
  .dlmenu a:hover, .dlmenu a:focus-visible { background: var(--fill-2); }
  .dlmenu a b { font-weight: 500; }
  .dlmenu a small { margin-left: auto; font-size: 12.5px; color: var(--fg-2); white-space: nowrap; }
  .dlmenu a i { flex: none; font-style: normal; font-size: 11.5px; font-weight: 500; color: var(--sun-ink); }
  .dlmenu hr { height: 1px; margin: 5px 4px; border: 0; background: var(--line); }
  .dlmenu a.dlmenu__foot { min-height: 34px; font-size: 12.5px; color: var(--fg-2); }

  :root { --fs-card: clamp(21px, 1.85vw, 27px); }

  @media (max-width: 680px) {
    .hero__copy { padding-inline: 14px; }
    /* The headline leads: a pair too wide for one line stacks (lead over the varying words, home.js reads --hl-stack), so the widest line is "Everywhere you go." (about 8.6 em) and the size term fits it to the column before paint: the fit never resizes after load. */
    #hero h1 { font-size: min(46px, calc((100vw - 48px) / 8.7)); letter-spacing: -0.04em; margin-top: 12px; max-width: none; }
    .hl:not([data-mode="era"]) { height: 2lh; --hl-stack: 1; } /* two rows when a phrase of this visit stacks (home.js sets data-rows) */
    .hl:not([data-mode="era"])[data-rows="1"] { height: 1lh; }
    .hl:not([data-mode="era"]) .hl__part { display: block; }
    .hl2 { transition: translate .7s cubic-bezier(.5, 0, .12, 1); } /* line two moves with a centred one-line pair (home.js placeName) */
    .hl[data-still] ~ .hl2 { transition: none; }
    .hero__sub { margin-top: 14px; font-size: clamp(15.5px, 3.9vw, 17px); line-height: 1.5; } /* five lines at 390 */
    .hero__cta { margin-top: 22px; }
    .dla { width: 100%; gap: 6px; }
    .dla__row { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); width: 100%; max-width: 360px; gap: 8px 8px; }
    .dlb { width: 100%; height: 44px; }
    .dlb > a, .dlb > button.dlb__go { flex: 1; min-width: 0; justify-content: center; padding: 0 10px; }
    /* The one primary action is a normal button sized to its label, centred on its own row; the rest stay quiet beneath it. */
    .dlb--lead { grid-column: 1 / -1; justify-self: center; width: auto; max-width: 100%; }
    .dlb--lead > a, .dlb--lead > button.dlb__go { flex: none; padding: 0 18px 0 14px; }
    .dla__web { justify-self: center; height: 36px; }
    .dla__row > .dla__web:last-child:nth-child(3) { justify-self: center; }
    .dla__foot { flex-direction: column; gap: 2px; }
    .dlmenu { width: min(292px, calc(100vw - 32px)); }
  }

  /* ── Reduced motion: nothing pinned. The framed hero is a page; the window sits in the frame below the words. ── */
  @media (prefers-reduced-motion: reduce) {
    .pull { height: auto; }
    .pull__pin { position: relative; height: auto; min-height: 0; padding: var(--frame-top) var(--frame-inset) 0; }
    .frame { position: relative; inset: auto; min-height: calc(100svh - var(--frame-top) - var(--frame-inset)); }
    .hero__copy { position: relative; height: auto; padding-block: 120px 56px; }
    .appstage { position: relative; visibility: visible; height: var(--rm-h, 420px); margin-top: clamp(200px, 30svh, 300px); }
    .appwin, .appphone { opacity: 1; }
    @media (max-width: 680px) { .appstage { --fw: calc(100vw - 16px); --dw: min(var(--fw) * var(--pair-dev), var(--pair-dev-max)); --dy: calc(var(--fw) * var(--pair-win) * var(--pair-drop) / 1.6029); height: var(--rm-h, calc(var(--dy) + var(--dw) / 0.4751 + 40px)); } .appwin { width: calc(var(--fw) * var(--pair-win)); left: calc(var(--fw) * var(--pair-left)); margin-left: 0; } .appphone { width: var(--dw); left: calc(var(--fw) * var(--pair-edge) - var(--dw)); top: var(--dy); } } /* the pair's own sizes before home.js measures them (layoutHero, phone width), so nothing moves when they mount */
    @media (min-width: 681px) { .appstage { --fw: calc(100vw - 26px); --rw: calc(min(var(--fw) - 2 * clamp(40px, var(--fw) * 0.07, 110px), 1220px) / 1.0736); height: var(--rm-h, calc(var(--rw) / 1.6029 + 40px)); } .appwin { width: var(--rw); left: calc((var(--fw) - var(--rw) * 1.0736) / 2); margin-left: 0; } .appphone { width: calc(var(--rw) * 0.23); left: calc((var(--fw) + var(--rw) * 1.0736) / 2 - var(--rw) * 0.23); top: calc(var(--rw) * 0.0961); } } /* the same for the wide pair (layoutHero: the window and its phone overhang, 0.32 of the phone, centred together) */
    *, *::before, *::after { transition-duration: .01ms !important; }
  }

.hero h1 { font-size: clamp(40px, 4.6vw, 60px) !important; }
`;

// The opening, the proof, the scenes (home/html.js) and the closing dusk.
export const HTML = `<div class="rails" aria-hidden="true"><i></i></div>
  <!-- 1 · Hero: a framed sunrise; scrolling, the planet becomes the wallpaper and the real app rises in front of it -->
  <section class="pull" id="hero" data-sky="dawn" aria-labelledby="hero-h">
    <div class="pull__pin" id="pin">
      <div class="frame rim" id="frame">
        <div class="world" id="world"><div class="stage" id="stage"></div></div>
        <div class="hero__copy" id="heroCopy" data-quiet>
          ${EYEBROW}
          <h1 id="hero-h"><span class="sr">Orchestrate teams of agents. Everywhere you go.</span><span aria-hidden="true"><span class="hl" id="hl"><span class="hl__part" id="hlRun"><span class="lead" id="lead">Orchestrate</span></span> <span class="hl__part" id="hlName"><span class="agent" id="agent">teams of agents.</span></span></span><span class="hl2">Everywhere you go.</span></span></h1>
          <script>window.HappierHeadline && HappierHeadline.apply();</script>
          <p class="hero__sub">Run one coding agent or <a href="/features/agent-swarms">a whole swarm</a>, from any device, on computers you control.</p>
          <div class="hero__cta" id="install" data-dl="hero">${CTA('hero')}</div>
        </div>
        <div class="appstage" id="appstage">
          <figure class="appwin" id="appwin"><div class="perch" aria-hidden="true"><span class="fig" data-bot="pip" data-size="44" data-size-phone="28" data-look></span><span class="fig" data-bot="scout" data-mood="working" data-size="44" data-size-phone="28" data-look></span><span class="fig" data-bot="cleo" data-size="44" data-size-phone="28" data-look></span></div><div class="appwin__glass"></div><div class="shot" id="appShot"><img id="appImg" alt="The Happier app: a session list beside an open conversation" width="2244" height="1400" decoding="async" loading="eager"></div></figure>
          <figure class="appphone" id="appphone"></figure>
        </div>
      </div>
    </div>
  </section>

  <!-- Proof. The download count starts from data/downloads.ts; pages/home.js replaces it with the live one. -->
  <section class="s proof" aria-label="Happier in numbers">
    <div class="page"><div class="flush"><div class="ruled"><div class="ruled__in">
      <a class="tile-n" href="/agents"><b>${NAMED_AGENTS.length}</b><span>coding agents, one inbox</span></a>
      <a class="tile-n" href="https://github.com/happier-dev/happier/releases" target="_blank" rel="noopener"><b>${DOWNLOAD_TOTAL.toLocaleString('en')}</b><span>downloads</span></a>
      <a class="tile-n" href="${LICENSE_URL}" target="_blank" rel="noopener"><b>MIT</b><span>client apps</span></a>
      <a class="tile-n" href="/security"><b>E2EE</b><span>on encrypted Accounts</span></a>
    </div></div></div></div>
  </section>
  ${scenesHTML()}
  <!-- Closing: the same planet, low on the horizon, and the downloads once more -->
  <section class="dusk" id="dusk" data-sky="ember" aria-labelledby="dusk-h">${ALPHA_MODE ? '<span class="sc__at" id="get-started"></span><span class="sc__at" id="apps"></span>' : ''}
    <div class="stage" id="duskStage"></div>
    <div class="wrap dusk__inner" data-quiet>
      <h2 class="h2" id="dusk-h" data-reveal>Ready when you are. <span class="soft">Bring your agents.</span></h2>
      <p class="lede" data-reveal style="--i:1">Run it on the computer that runs your code. Keep your own subscriptions and keys. Self-host the server or use ours. Open-source app, end-to-end encrypted.</p>
      <div class="hero__cta" data-reveal style="--i:2" data-dl="dusk">${CTA('dusk')}</div>
    </div>
  </section>`;
