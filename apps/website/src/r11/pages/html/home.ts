import { LICENSE_URL } from '../../../data/downloads';
import { NAMED_AGENTS } from '../../agentRoster';
import { ALPHA_MODE, alphaCtaHTML } from '../../engines/alpha-shim.js';
import { scenesHTML } from '../../home/html.js';

// The calls to action in the hero and the closing dusk: rendered here while the alpha is not out, so they hold their space
// from the first paint (home.js paints the same markup again; after launch it fills the slots with the visitor's downloads).
const CTA = (place: string) => (ALPHA_MODE ? alphaCtaHTML(place) : '');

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
  .dla__cli { display: inline-flex; align-items: center; gap: 4px; min-width: 0; max-width: 100%; font: 400 12.5px/1.4 var(--mono); color: var(--fg-2); }
  .dla__cli b { font-weight: 400; color: var(--fg-4); margin-right: 3px; }
  .dla__cli em { font: 400 13px/1.4 var(--sans); font-style: normal; color: var(--fg-3); margin-right: 6px; white-space: nowrap; }
  .dla__cli span { min-width: 0; overflow-wrap: anywhere; }
  .dla__cli button { flex: none; position: relative; display: inline-flex; align-items: center; gap: 5px; height: 26px; padding: 0 7px; border-radius: 6px; font: 500 12px/1 var(--sans); color: var(--fg-3); transition: color .2s, background-color .2s; }
  .dla__cli button::after { content: ""; position: absolute; inset: -9px -6px; }
  .dla__cli button:hover { color: var(--fg); background: var(--fill-2); }
  .dla__cli button[data-done] { color: var(--live); }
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
    .dla__cli { display: flex; flex-wrap: wrap; justify-content: center; font-size: clamp(10px, 2.82vw, 11.5px); }
    #install .dla__cli { display: none; } /* the install command is for the computer that runs the agents: the hero on a phone keeps it in #get-started */
    .dla__cli em { flex: 1 1 100%; text-align: center; margin: 0 0 1px; font-size: 12.5px; }
    .dla__cli span { white-space: nowrap; }
    .dla__cli b { display: none; }
    .dla__cli button .label { display: none; }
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
export const HTML = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs><symbol id="m-claude" viewBox="-0.045 0 148.18 148.18"><g fill="currentColor"><g transform="translate(-75.96 -223.53)"><path d="m 105.01,322.07 29.14,-16.35 0.49,-1.42 -0.49,-0.79 h -1.42 l -4.87,-0.3 -16.65,-0.45 -14.44,-0.6 -13.99,-0.75 -3.52,-0.75 -3.3,-4.35 0.34,-2.17 2.96,-1.99 4.24,0.37 9.37,0.64 14.06,0.97 10.2,0.6 15.11,1.57 h 2.4 l 0.34,-0.97 -0.82,-0.6 -0.64,-0.6 -14.55,-9.86 -15.75,-10.42 -8.25,-6 -4.46,-3.04 -2.25,-2.85 -0.97,-6.22 4.05,-4.46 5.44,0.37 1.39,0.37 5.51,4.24 11.77,9.11 15.37,11.32 2.25,1.87 0.9,-0.64 0.11,-0.45 -1.01,-1.69 -8.36,-15.11 -8.92,-15.37 -3.97,-6.37 -1.05,-3.82 c -0.37,-1.57 -0.64,-2.89 -0.64,-4.5 l 4.61,-6.26 2.55,-0.82 6.15,0.82 2.59,2.25 3.82,8.74 6.19,13.76 9.6,18.71 2.81,5.55 1.5,5.14 0.56,1.57 h 0.97 v -0.9 l 0.79,-10.54 1.46,-12.94 1.42,-16.65 0.49,-4.69 2.32,-5.62 4.61,-3.04 3.6,1.72 2.96,4.24 -0.41,2.74 -1.76,11.44 -3.45,17.92 -2.25,12 h 1.31 l 1.5,-1.5 6.07,-8.06 10.2,-12.75 4.5,-5.06 5.25,-5.59 3.37,-2.66 h 6.37 l 4.69,6.97 -2.1,7.2 -6.56,8.32 -5.44,7.05 -7.8,10.5 -4.87,8.4 0.45,0.67 1.16,-0.11 17.62,-3.75 9.52,-1.72 11.36,-1.95 5.14,2.4 0.56,2.44 -2.02,4.99 -12.15,3 -14.25,2.85 -21.22,5.02 -0.26,0.19 0.3,0.37 9.56,0.9 4.09,0.22 h 10.01 l 18.64,1.39 4.87,3.22 2.92,3.94 -0.49,3 -7.5,3.82 -10.12,-2.4 -23.62,-5.62 -8.1,-2.02 h -1.12 v 0.67 l 6.75,6.6 12.37,11.17 15.49,14.4 0.79,3.56 -1.99,2.81 -2.1,-0.3 -13.61,-10.24 -5.25,-4.61 -11.89,-10.01 h -0.79 v 1.05 l 2.74,4.01 14.47,21.75 0.75,6.67 -1.05,2.17 -3.75,1.31 -4.12,-0.75 -8.47,-11.89 -8.74,-13.39 -7.05,-12 -0.86,0.49 -4.16,44.81 -1.95,2.29 -4.5,1.72 -3.75,-2.85 -1.99,-4.61 1.99,-9.11 2.4,-11.89 1.95,-9.45 1.76,-11.74 1.05,-3.9 -0.07,-0.26 -0.86,0.11 -8.85,12.15 -13.46,18.19 -10.65,11.4 -2.55,1.01 -4.42,-2.29 0.41,-4.09 2.47,-3.64 14.74,-18.75 8.89,-11.62 5.74,-6.71 -0.04,-0.97 h -0.34 l -39.15,25.42 -6.97,0.9 -3,-2.81 0.37,-4.61 1.42,-1.5 11.77,-8.1 -0.04,0.04 z" /></g></g></symbol><symbol id="m-codex" viewBox="146.694 225.849 267.198 267.198"><g fill="currentColor"><path d="M249.176 323.434V298.276C249.176 296.158 249.971 294.569 251.825 293.509L302.406 264.381C309.29 260.409 317.5 258.555 325.973 258.555C357.75 258.555 377.877 283.185 377.877 309.399C377.877 311.253 377.877 313.371 377.611 315.49L325.178 284.771C322.001 282.919 318.822 282.919 315.645 284.771L249.176 323.434ZM367.283 421.415V361.301C367.283 357.592 365.694 354.945 362.516 353.092L296.048 314.43L317.763 301.982C319.617 300.925 321.206 300.925 323.058 301.982L373.639 331.112C388.205 339.586 398.003 357.592 398.003 375.069C398.003 395.195 386.087 413.733 367.283 421.412V421.415ZM233.553 368.452L211.838 355.742C209.986 354.684 209.19 353.095 209.19 350.975V292.718C209.19 264.383 230.905 242.932 260.301 242.932C271.423 242.932 281.748 246.641 290.49 253.26L238.321 283.449C235.146 285.303 233.555 287.951 233.555 291.659V368.455L233.553 368.452ZM280.292 395.462L249.176 377.985V340.913L280.292 323.436L311.407 340.913V377.985L280.292 395.462ZM300.286 475.968C289.163 475.968 278.837 472.259 270.097 465.64L322.264 435.449C325.441 433.597 327.03 430.949 327.03 427.239V350.445L349.011 363.155C350.865 364.213 351.66 365.802 351.66 367.922V426.179C351.66 454.514 329.679 475.965 300.286 475.965V475.968ZM237.525 416.915L186.944 387.785C172.378 379.31 162.582 361.305 162.582 343.827C162.582 323.436 174.763 305.164 193.563 297.485V357.861C193.563 361.571 195.154 364.217 198.33 366.071L264.535 404.467L242.82 416.915C240.967 417.972 239.377 417.972 237.525 416.915ZM234.614 460.343C204.689 460.343 182.71 437.833 182.71 410.028C182.71 407.91 182.976 405.792 183.238 403.672L235.405 433.863C238.582 435.715 241.763 435.715 244.938 433.863L311.407 395.466V420.622C311.407 422.742 310.612 424.331 308.758 425.389L258.179 454.519C251.293 458.491 243.083 460.343 234.611 460.343H234.614ZM300.286 491.854C332.329 491.854 359.073 469.082 365.167 438.892C394.825 431.211 413.892 403.406 413.892 375.073C413.892 356.535 405.948 338.529 391.648 325.552C392.972 319.991 393.766 314.43 393.766 308.87C393.766 271.003 363.048 242.666 327.562 242.666C320.413 242.666 313.528 243.723 306.644 246.109C294.725 234.457 278.307 227.042 260.301 227.042C228.258 227.042 201.513 249.815 195.42 280.004C165.761 287.685 146.694 315.49 146.694 343.824C146.694 362.362 154.638 380.368 168.938 393.344C167.613 398.906 166.819 404.467 166.819 410.027C166.819 447.894 197.538 476.231 233.024 476.231C240.172 476.231 247.058 475.173 253.943 472.788C265.859 484.441 282.278 491.854 300.286 491.854Z" /></g></symbol><symbol id="m-opencode" viewBox="0 0 240 300"><g fill="currentColor"><path fill="currentColor" fill-rule="evenodd" clip-rule="evenodd" d="M0 0H240V300H0V0ZM60 60H180V240H60V60Z" /><path fill="currentColor" opacity="0.55" d="M60 120H180V240H60V120Z" /></g></symbol><symbol id="m-cursor" viewBox="0 0 332 378"><g fill="currentColor"><path d="M325.348 87.5751L173.844 0.105221C168.979 -2.70498 162.976 -2.70498 158.111 0.105221L6.6146 87.5751C2.52487 89.9367 0 94.3034 0 99.0337V275.417C0 280.147 2.52487 284.514 6.6146 286.876L158.118 374.345C162.983 377.155 168.986 377.155 173.851 374.345L325.355 286.876C329.445 284.514 331.97 280.147 331.97 275.417V99.0337C331.97 94.3034 329.445 89.9367 325.355 87.5751H325.348ZM315.831 106.103L169.577 359.422C168.588 361.129 165.978 360.432 165.978 358.455V192.584C165.978 189.27 164.207 186.204 161.333 184.54L17.689 101.608C15.982 100.619 16.679 98.0089 18.656 98.0089H311.166C315.319 98.0089 317.915 102.511 315.838 106.11L315.831 106.103Z" fill="currentColor" /></g></symbol><symbol id="m-antigravity" viewBox="0 -0.5 16 16"><path fill="currentColor" d="M14.0777 13.984C14.945 14.6345 16.2458 14.2008 15.0533 13.0084C11.476 9.53949 12.2349 0 7.79033 0C3.34579 0 4.10461 9.53949 0.527295 13.0084C-0.773543 14.3092 0.635692 14.6345 1.50293 13.984C4.86344 11.7076 4.64663 7.69664 7.79033 7.69664C10.934 7.69664 10.7172 11.7076 14.0777 13.984Z"/></symbol><symbol id="m-copilot" viewBox="0 0 16 16"><g fill="currentColor"><path d="M7.998 15.035c-4.562 0-7.873-2.914-7.998-3.749V9.338c.085-.628.677-1.686 1.588-2.065.013-.07.024-.143.036-.218.029-.183.06-.384.126-.612-.201-.508-.254-1.084-.254-1.656 0-.87.128-1.769.693-2.484.579-.733 1.494-1.124 2.724-1.261 1.206-.134 2.262.034 2.944.765.05.053.096.108.139.165.044-.057.094-.112.143-.165.682-.731 1.738-.899 2.944-.765 1.23.137 2.145.528 2.724 1.261.566.715.693 1.614.693 2.484 0 .572-.053 1.148-.254 1.656.066.228.098.429.126.612.012.076.024.148.037.218.924.385 1.522 1.471 1.591 2.095v1.872c0 .766-3.351 3.795-8.002 3.795Zm0-1.485c2.28 0 4.584-1.11 5.002-1.433V7.862l-.023-.116c-.49.21-1.075.291-1.727.291-1.146 0-2.059-.327-2.71-.991A3.222 3.222 0 0 1 8 6.303a3.24 3.24 0 0 1-.544.743c-.65.664-1.563.991-2.71.991-.652 0-1.236-.081-1.727-.291l-.023.116v4.255c.419.323 2.722 1.433 5.002 1.433ZM6.762 2.83c-.193-.206-.637-.413-1.682-.297-1.019.113-1.479.404-1.713.7-.247.312-.369.789-.369 1.554 0 .793.129 1.171.308 1.371.162.181.519.379 1.442.379.853 0 1.339-.235 1.638-.54.315-.322.527-.827.617-1.553.117-.935-.037-1.395-.241-1.614Zm4.155-.297c-1.044-.116-1.488.091-1.681.297-.204.219-.359.679-.242 1.614.091.726.303 1.231.618 1.553.299.305.784.54 1.638.54.922 0 1.28-.198 1.442-.379.179-.2.308-.578.308-1.371 0-.765-.123-1.242-.37-1.554-.233-.296-.693-.587-1.713-.7Z" /><path d="M6.25 9.037a.75.75 0 0 1 .75.75v1.501a.75.75 0 0 1-1.5 0V9.787a.75.75 0 0 1 .75-.75Zm4.25.75v1.501a.75.75 0 0 1-1.5 0V9.787a.75.75 0 0 1 1.5 0Z" /></g></symbol><symbol id="m-qwen" viewBox="28 17.52 147 147"><g fill="currentColor"><path fill-rule="evenodd" clip-rule="evenodd" d="M119.12 163.03H98.88L87.54 144.71H49.64L61.26 126.39H80.7L38.42 55.29H61.26L83.3 19.03L93.56 37.35L83.3 55.29H161.58L151.32 72.54L170.76 106.28H151.32L141.16 88.34L101.18 163.03H119.12Z" /><path d="M127.86 79.83H76.14L101.18 122.11L127.86 79.83Z" /></g></symbol><symbol id="m-kimi" viewBox="0 0 25 25"><g fill="currentColor"><path d="M21.7202 0.939941C22.9502 0.939941 23.9502 1.93994 23.9502 3.16994C23.9502 4.39994 22.9502 5.39994 21.7202 5.39994H19.7502C19.6002 5.39994 19.4902 5.27994 19.4902 5.13994V3.16994C19.4902 1.93994 20.4902 0.939941 21.7202 0.939941Z" /><path d="M9.39 13.9501L17.82 5.59012C17.98 5.43012 17.89 5.12012 17.68 5.12012H13.14C13.14 5.12012 13.04 5.14012 13 5.18012L3.92 14.1901C3.78 14.3301 3.57 14.2101 3.57 13.9801V5.39012C3.57 5.24012 3.47 5.12012 3.35 5.12012H0.219999C0.0999993 5.12012 0 5.24012 0 5.39012V23.9201C0 24.0701 0.0999993 24.1901 0.219999 24.1901H3.35C3.47 24.1901 3.57 24.0701 3.57 23.9201V20.1401C3.57 20.0601 3.6 19.9801 3.65 19.9301L6.47 17.1401C6.54 17.0701 6.63 17.0601 6.71 17.1101L14.24 22.6501C15.47 23.4801 16.85 23.9901 18.25 24.1401C18.37 24.1501 18.48 24.0301 18.48 23.8701V20.3101C18.48 20.1701 18.4 20.0601 18.29 20.0501C17.47 19.9201 16.66 19.6001 15.94 19.1101L9.42 14.3901C9.28 14.3001 9.27 14.0701 9.39 13.9501Z" /></g></symbol><symbol id="m-auggie" viewBox="0 0 512 512"><g fill="currentColor"><path d="M78.844 464.762c-8.453 0-15.573-1.451-21.359-4.339-5.77-2.888-10.144-7.289-13.076-13.095-2.932-5.807-4.436-12.912-4.436-21.255v-86.028c0-10.605-2.125-18.321-6.329-23.135-4.234-4.798-11.742-7.334-22.507-7.579-3.35 0-6.034-1.253-8.066-3.804C1.008 303.005 0 300.087 0 296.832c0-3.53 1.008-6.448 3.071-8.725 2.048-2.277 4.762-3.53 8.066-3.774 10.765-.26 18.273-2.781 22.507-7.579 4.235-4.798 6.329-12.392 6.329-22.752v-86.028c0-12.637 3.35-22.249 10.005-28.804 6.654-6.555 16.287-9.856 28.866-9.856H181.5c3.862 0 7.042 1.146 9.617 3.408 2.559 2.277 3.862 5.195 3.862 8.694 0 3.301-1.086 6.128-3.257 8.542-2.172 2.414-5.057 3.622-8.671 3.622H87.732c-5.413 0-9.508 1.39-12.316 4.171-2.823 2.781-4.234 7.075-4.234 12.912v86.425c0 7.579-1.551 14.455-4.623 20.644-3.07 6.204-7.181 11.063-12.316 14.623-5.134 3.53-11.137 5.302-18.07 5.302v-1.528c6.933 0 12.936 1.773 18.07 5.303 5.135 3.529 9.245 8.404 12.316 14.623 3.072 6.188 4.623 13.064 4.623 20.643v86.808c0 5.837 1.411 10.115 4.234 12.911 2.823 2.812 6.934 4.172 12.316 4.172h95.318c3.583 0 6.468 1.207 8.671 3.606 2.202 2.414 3.257 5.257 3.257 8.542s-1.272 6.097-3.862 8.511c-2.575 2.414-5.771 3.606-9.617 3.606H78.844v-.092Z" /><path d="M330.501 464.768c-3.862 0-7.042-1.207-9.617-3.606-2.575-2.414-3.863-5.256-3.863-8.511 0-3.255 1.086-6.128 3.258-8.542 2.171-2.414 5.057-3.606 8.671-3.606h95.317c5.414 0 9.509-1.36 12.316-4.171 2.823-2.781 4.235-7.075 4.235-12.912v-86.808c0-7.579 1.551-14.455 4.622-20.643 3.071-6.204 7.182-11.063 12.316-14.623 5.134-3.53 11.137-5.303 18.071-5.303v1.528c-6.934 0-12.937-1.772-18.071-5.302-5.134-3.53-9.245-8.404-12.316-14.623-3.071-6.189-4.622-13.065-4.622-20.644v-86.425c0-5.807-1.412-10.1-4.235-12.912-2.823-2.781-6.933-4.171-12.316-4.171H328.95c-3.583 0-6.469-1.208-8.671-3.622-2.172-2.384-3.258-5.241-3.258-8.542 0-3.529 1.272-6.417 3.863-8.694 2.559-2.277 5.755-3.407 9.617-3.407h102.654c12.58 0 22.181 3.3 28.867 9.855 6.685 6.556 10.005 16.167 10.005 28.804v86.028c0 10.36 2.125 17.969 6.328 22.752 4.235 4.798 11.742 7.334 22.507 7.579 3.351.244 6.034 1.497 8.066 3.774 2.063 2.277 3.071 5.195 3.071 8.725 0 3.301-1.008 6.189-3.071 8.695-2.032 2.521-4.762 3.804-8.066 3.804-10.765.245-18.257 2.781-22.507 7.579-4.234 4.798-6.328 12.5-6.328 23.135v86.028c0 8.358-1.474 15.418-4.437 21.255-2.962 5.837-7.305 10.176-13.076 13.095-5.785 2.888-12.905 4.339-21.359 4.339H330.501v.092Z" /><path d="M356.885 329.738c18.691 0 33.846-14.929 33.846-33.342 0-18.412-15.155-33.341-33.846-33.341-18.691 0-33.846 14.929-33.846 33.341 0 18.413 15.155 33.342 33.846 33.342ZM167.305 329.738c18.691 0 33.846-14.929 33.846-33.342 0-18.412-15.155-33.341-33.846-33.341-18.691 0-33.846 14.929-33.846 33.341 0 18.413 15.155 33.342 33.846 33.342Z" /></g></symbol><symbol id="m-kilo" viewBox="0 0 32 32"><g fill="currentColor"><path d="M23,26v-2h3v-5l-2-2h-4v2h-3v5l2,2h4ZM20,20h3v3h-3v-3Z" /><rect x="12" y="17" width="3" height="3" /><polygon points="26 12 23 12 23 9 20 6 17 6 17 9 20 9 20 12 17 12 17 15 26 15 26 12" /><path d="M0,0v32h32V0H0ZM29,29H3V3h26v26Z" /><polygon points="15 26 15 23 9 23 9 17 6 17 6 23.1875 8.8125 26 15 26" /><rect x="12" y="6" width="3" height="3" /><polygon points="9 12 12 12 12 15 15 15 15 12 12 9 9 9 9 6 6 6 6 15 9 15 9 12" /></g></symbol><symbol id="m-kiro" viewBox="146.994 128.946 930.714 930.714"><g fill="currentColor"><path fill-rule="evenodd" d="M398.554 818.914C316.315 1001.03 491.477 1046.74 620.672 940.156C658.687 1059.66 801.052 970.473 852.234 877.795C964.787 673.567 919.318 465.357 907.64 422.374C827.637 129.443 427.623 128.946 358.8 423.865C342.651 475.544 342.402 534.18 333.458 595.051C328.986 625.86 325.507 645.488 313.83 677.785C306.873 696.424 297.68 712.819 282.773 740.645C259.915 783.881 269.604 867.113 387.87 823.883L399.051 818.914H398.554Z M636.123 549.353C603.328 549.353 598.359 510.097 598.359 486.742C598.359 465.623 602.086 448.977 609.293 438.293C615.504 428.852 624.697 424.131 636.123 424.131C647.555 424.131 657.492 428.852 664.447 438.541C672.398 449.474 676.623 466.12 676.623 486.742C676.623 525.998 661.471 549.353 636.375 549.353H636.123Z M771.24 549.353C738.445 549.353 733.477 510.097 733.477 486.742C733.477 465.623 737.203 448.977 744.41 438.293C750.621 428.852 759.814 424.131 771.24 424.131C782.672 424.131 792.609 428.852 799.564 438.541C807.516 449.474 811.74 466.12 811.74 486.742C811.74 525.998 796.588 549.353 771.492 549.353H771.24Z" /></g></symbol><symbol id="m-pi" viewBox="165.29 165.29 469.43 469.43"><g fill="currentColor"><path fill-rule="evenodd" d="M165.29 165.29H517.36V400H400V517.36H282.65V634.72H165.29ZM282.65 282.65V400H400V282.65Z" /><path d="M517.36 400H634.72V634.72H517.36Z" /></g></symbol><symbol id="m-grok" viewBox="0 0 1024 1024"><g fill="currentColor"><path d="M395.479 633.828L735.91 381.105C752.599 368.715 776.454 373.548 784.406 392.792C826.26 494.285 807.561 616.253 724.288 699.996C641.016 783.739 525.151 802.104 419.247 760.277L303.556 814.143C469.49 928.202 670.987 899.995 796.901 773.282C896.776 672.843 927.708 535.937 898.785 412.476L899.047 412.739C857.105 231.37 909.358 158.874 1016.4 10.6326C1018.93 7.11771 1021.47 3.60279 1024 0L883.144 141.651V141.212L395.392 633.916" /><path d="M325.226 695.251C206.128 580.84 226.662 403.776 328.285 301.668C403.431 226.097 526.549 195.254 634.026 240.596L749.454 186.994C728.657 171.88 702.007 155.623 671.424 144.2C533.19 86.9942 367.693 115.465 255.323 228.382C147.234 337.081 113.244 504.215 171.613 646.833C215.216 753.423 143.739 828.818 71.7385 904.916C46.2237 931.893 20.6216 958.87 0 987.429L325.139 695.339" /></g></symbol></defs></svg>

  <div class="rails" aria-hidden="true"><i></i></div>
  <!-- 1 · Hero: a framed sunrise; scrolling, the planet becomes the wallpaper and the real app rises in front of it -->
  <section class="pull" id="hero" data-sky="dawn" aria-labelledby="hero-h">
    <div class="pull__pin" id="pin">
      <div class="frame rim" id="frame">
        <div class="world" id="world"><div class="stage" id="stage"></div></div>
        <div class="hero__copy" id="heroCopy" data-quiet>
          <a class="eyebrow" href="/changelog" id="fresh"><i class="pip"></i><span><span id="freshVersion">Changelog</span><time id="freshDate" hidden></time></span><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></a>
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

  <!-- Proof. Read 2026-11-05 from stats.happier.dev/downloads.json (totalDownloads 33122, asOf 2026-11-03). Not a live feed in this lab: that host answers CORS for happier.dev only. -->
  <section class="s proof" aria-label="Happier in numbers">
    <div class="page"><div class="flush"><div class="ruled"><div class="ruled__in">
      <a class="tile-n" href="/agents"><b>${NAMED_AGENTS.length}</b><span>coding agents, one inbox</span></a>
      <a class="tile-n" href="https://github.com/happier-dev/happier/releases" target="_blank" rel="noopener"><b>40,456</b><span>downloads</span></a>
      <a class="tile-n" href="${LICENSE_URL}" target="_blank" rel="noopener"><b>MIT</b><span>client apps</span></a>
      <a class="tile-n" href="/security"><b>E2EE</b><span>on encrypted Accounts</span></a>
    </div></div></div></div>
  </section>
  ${scenesHTML()}
  <!-- Closing: the same planet, low on the horizon, and the downloads once more -->
  <section class="dusk" id="dusk" data-sky="ember" aria-labelledby="dusk-h">
    <div class="stage" id="duskStage"></div>
    <div class="wrap dusk__inner" data-quiet>
      <h2 class="h2" id="dusk-h" data-reveal>Ready when you are. <span class="soft">Bring your agents.</span></h2>
      <p class="lede" data-reveal style="--i:1">Run it on the computer that runs your code. Keep your own subscriptions and keys. Self-host the server or use ours. Open-source app, end-to-end encrypted.</p>
      <div class="hero__cta" data-reveal style="--i:2" data-dl="dusk">${CTA('dusk')}</div>
    </div>
  </section>`;
