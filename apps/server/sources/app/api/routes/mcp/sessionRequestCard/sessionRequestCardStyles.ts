/**
 * The card has no fill of its own. It takes the host's colors where the host gives them, and its own width
 * decides the layout, because it lives in a frame of unknown width.
 */
export const SESSION_REQUEST_CARD_STYLES = `
:root {
  --sans: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif);
  --mono: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  --text: var(--color-text-primary, #1E1E1E); --quiet: var(--color-text-secondary, #5C5C5C);
  --line: rgba(0,0,0,.1); --edge: rgba(0,0,0,.14); --soft: rgba(0,0,0,.04); --hover: rgba(0,0,0,.035);
  --main: #000; --on-main: #fff;
}
:root[data-theme="dark"] {
  --text: var(--color-text-primary, #ECECEC); --quiet: var(--color-text-secondary, #A6A6A6);
  --line: rgba(255,255,255,.12); --edge: rgba(255,255,255,.18); --soft: rgba(255,255,255,.07); --hover: rgba(255,255,255,.05);
  --main: #ECECEC; --on-main: #151515;
}
* { box-sizing: border-box; }
html, body { margin: 0; background: transparent; overflow-x: hidden; }
#announcement { position: absolute; top: 0; width: 1px; height: 1px; margin: 0; overflow: hidden; clip-path: inset(50%); }

.card { container-type: inline-size; color: var(--text); font: 400 14px/20px var(--sans); overflow-wrap: anywhere; }
.card h2, .card p, .card ul, .card ol { margin: 0; padding: 0; }
.card ul, .card ol { list-style: none; }
.card button { font: inherit; color: inherit; background: none; border: 0; padding: 0; margin: 0; text-align: left; cursor: pointer; -webkit-tap-highlight-color: transparent; }
.card button:focus-visible, .command:focus-visible, .plan:focus-visible { outline: 2px solid var(--text); outline-offset: 2px; }
.card button[aria-disabled="true"] { cursor: default; }

/* The planet waits low over the horizon. An answer makes it day. */
.sky { height: 92px; position: relative; overflow: hidden; }
.sky::after { content: ""; position: absolute; inset: auto 0 0 0; height: 1px; background: linear-gradient(90deg, transparent, var(--edge) 18%, var(--edge) 82%, transparent); }
.planet { display: block; position: absolute; width: 220px; height: 220px; left: calc(50% - 110px); top: 24px; transition: transform .9s cubic-bezier(.2,.8,.2,1); }
[data-sky="sending"] .planet { transform: translateY(-8px); }
[data-sky="day"] .planet { transform: translateY(-20px); }
[data-sky="dark"] .planet { transform: translateY(14px); }

.content { padding: 16px 24px 24px; text-align: center; display: flex; flex-direction: column; align-items: center; }
.state { display: flex; flex-wrap: wrap; justify-content: center; column-gap: 8px; font-size: 13px; line-height: 18px; color: var(--quiet); }
.state b { color: var(--text); font-weight: 600; }
.state span { text-wrap: pretty; }
.ask { font-size: 22px; line-height: 28px; font-weight: 600; letter-spacing: -.3px; margin-top: 6px !important; max-width: 560px; text-wrap: balance; white-space: pre-line; }
.ask.much { font-size: 16px; line-height: 23px; letter-spacing: -.16px; }
.ask.past { color: var(--quiet); font-weight: 500; }
.say { color: var(--quiet); max-width: 560px; margin-top: 14px !important; text-wrap: balance; }
.foot { color: var(--quiet); font-size: 13px; line-height: 18px; text-wrap: balance; margin-top: 12px !important; }
.foot.gone { visibility: hidden; }

.choices { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; width: 100%; margin-top: 18px !important; text-align: left; }
.choices.one { grid-template-columns: minmax(0, 420px); justify-content: center; }
.choice { display: flex; align-items: center; gap: 12px; min-height: 62px; border-radius: 14px; transition: box-shadow .12s, background-color .12s, opacity .2s; }
.card button.choice { padding: 11px 14px; box-shadow: inset 0 0 0 1px var(--edge); }
.card button.choice:not([aria-disabled="true"]):hover { background: var(--hover); }
.card button.choice[aria-checked="true"] { box-shadow: inset 0 0 0 1.5px var(--text); }
.card button.choice[aria-disabled="true"][aria-checked="false"] { opacity: .42; }
.choices.still .choice { padding: 11px 14px; background: var(--soft); }
.past + .choices.still b { color: var(--quiet); font-weight: 500; }
.words { display: flex; flex-direction: column; min-width: 0; gap: 1px; }
.words b { font-weight: 600; font-size: 15px; line-height: 20px; letter-spacing: -.1px; }
.words span { color: var(--quiet); font-size: 14px; line-height: 19px; }
.ring { width: 18px; height: 18px; border-radius: 50%; box-shadow: inset 0 0 0 1.75px var(--quiet); flex: none; transition: box-shadow .12s; }
[aria-checked="true"] > .ring { box-shadow: inset 0 0 0 5.5px var(--text); }
.tick { width: 22px; height: 22px; border-radius: 50%; background: var(--main); color: var(--on-main); display: grid; place-items: center; flex: none; margin-top: 2px; }

.list { counter-reset: item; text-align: left; margin-top: 8px !important; width: fit-content; min-width: 60%; }
.list li { counter-increment: item; display: grid; grid-template-columns: 24px 1fr; padding: 11px 0; font-size: 16px; line-height: 22px; font-weight: 500; }
.list li + li { border-top: 1px solid var(--line); }
.list li::before { content: counter(item); color: var(--quiet); font-weight: 400; }
.command { display: block; font: 400 13px/20px var(--mono); background: var(--soft); border-radius: 10px; padding: 10px 14px; margin-top: 12px; min-width: 50%; max-width: 100%; max-height: 220px; overflow-y: auto; white-space: pre-wrap; }
.command.long { text-align: left; }
.plan { width: fit-content; min-width: 60%; max-width: min(600px, 100%); max-height: 288px; overflow-y: auto; margin-top: 14px; padding: 14px 18px; border-radius: 14px; background: var(--soft); font-size: 15px; line-height: 22px; text-align: left; white-space: pre-wrap; }

.bar { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 16px; }
.say + .bar { margin-top: 14px; }
.card .button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; position: relative; min-height: 36px; padding: 0 14px; border-radius: 10px; font-weight: 600; box-shadow: inset 0 0 0 1px var(--edge); transition: background-color .12s, opacity .12s; white-space: nowrap; }
.card .button:hover { background: var(--hover); }
.card .button:active { transform: scale(.98); }
.card .button.main { background: var(--main); color: var(--on-main); box-shadow: none; }
.card .button.main:hover { opacity: .88; }
.card .button.main[aria-disabled="true"]:not(.busy) { background: var(--soft); color: var(--quiet); opacity: 1; }
.busy > span { opacity: 0; }
.icon { fill: none; stroke: currentColor; stroke-width: 1.9; stroke-linecap: round; stroke-linejoin: round; flex: none; display: block; }
.spinner { position: absolute; width: 16px; height: 16px; border-radius: 50%; border: 2px solid currentColor; border-right-color: transparent; opacity: .9; animation: turn .8s linear infinite; }
@keyframes turn { to { rotate: 1turn; } }

@container (max-width: 480px) {
  .content { padding: 14px 16px 16px; }
  .sky { height: 76px; }
  .planet { width: 180px; height: 180px; left: calc(50% - 90px); top: 20px; }
  [data-sky="day"] .planet { transform: translateY(-12px); }
  .state { flex-direction: column; }
  .ask:not(.much) { font-size: 20px; line-height: 26px; }
  .choices { grid-template-columns: 1fr; }
  .bar, .list, .command, .plan { width: 100%; }
  .card .button { min-height: 44px; flex: 1 1 auto; padding: 0 12px; }
}
@media (prefers-reduced-motion: reduce) {
  .card * { transition-duration: .01s !important; }
  .spinner { animation-duration: 2.4s; }
}
`;
