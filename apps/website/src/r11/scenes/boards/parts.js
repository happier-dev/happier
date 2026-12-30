// The widgets of this page, drawn the way the app draws them: a glyph, a name, whose it is, and a small live body. The pegboard hangs
// them on its wall, and other scenes borrow single ones.
const G = {
  session: '<path d="M4 5.5h16v10.5H9.5L5 20v-4H4z"/>', plan: '<path d="M9 6h11M9 12h11M9 18h11M4 6l1.2 1.2L7 5M4 12l1.2 1.2L7 11M4 18l1.2 1.2L7 17"/>', diff: '<path d="M6 3v12M18 9v12M3 9h6M15 15h6M3 19h6"/>', folder: '<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4l2 2.5h9A1.5 1.5 0 0 1 21 9v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18z"/>',
  chart: '<path d="M4 4v16h16M8 15l3.5-4 3 2.5L20 8"/>', gauge: '<path d="M4 17a9 9 0 1 1 16 0M12 14l4-5"/>', bulb: '<path d="M9 18h6M10 21h4M8.5 14.5A6 6 0 1 1 15.5 14.5c-.6.6-1 1.3-1 2h-5c0-.7-.4-1.4-1-2z"/>', machine: '<rect x="3" y="4.5" width="18" height="12" rx="2"/><path d="M9 20h6M12 16.5V20"/>', pulse: '<path d="M3 12h4l2.5-6 5 12 2.5-6H21"/>', broom: '<path d="M14 4 9.5 12M6 12l8 4.5-2 4.5H4z"/>', star: '<path d="M6 4h12v16l-6-4.5L6 20z"/>',
};
export const glyph = (id, size = 16) => `<svg class="wg__g" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${G[id]}</svg>`;
export const tick = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

const num = (n, more = '') => `<b data-n="${n}">${n}</b>${more}`, meter = (pct, tone = '') => `<u class="wg__m${tone ? ` wg__m--${tone}` : ''}"><i style="--p:${pct / 100}"></i></u>`;
const rows = (list) => `<ul class="wg__r">${list.map(([dot, name, end]) => `<li>${dot ? `<i class="wg__d wg__d--${dot}"></i>` : ''}<span>${name}</span><em>${end}</em></li>`).join('')}</ul>`;
const meters = (list) => `<ul class="wg__ms">${list.map(([name, pct, end, tone]) => `<li><span>${name}</span>${meter(pct, tone)}<em>${end}</em></li>`).join('')}</ul>`;
/** A line over its area, as wide as its card. */
export const line = (vals, cls = '') => { const lo = Math.min(...vals), hi = Math.max(...vals), pts = vals.map((v, i) => `${((i / (vals.length - 1)) * 300).toFixed(1)},${(56 - ((v - lo) / (hi - lo)) * 48).toFixed(1)}`).join(' '); return `<svg class="wg__l ${cls}" viewBox="0 0 300 64" preserveAspectRatio="none" aria-hidden="true"><polygon points="0,64 ${pts} 300,64"/><polyline points="${pts}"/></svg>`; };
const add = (n) => `<span class="wg__a">+${n}</span>`, del = (n) => `<span class="wg__x">−${n}</span>`;

export const P95 = [468, 455, 461, 440, 436, 429, 431, 420, 418, 414, 416, 412], DAILY = [44, 61, 38, 72, 55, 80, 66, 92, 58, 70, 84, 63, 77, 88];
export const PLAN = [['Read the cart, invoice and receipt totals', 'done'], ['Add one rounding helper on the server', 'done'], ['Move every total onto it', 'at'], ['Run the full test suite', ''], ['Open the pull request', '']];
export const planHTML = (list = PLAN) => `<ol class="wg__p">${list.map(([t, s]) => `<li${s ? ` data-s="${s}"` : ''}><i>${s === 'done' ? tick : ''}</i>${t}</li>`).join('')}</ol>`;

/** id, name, whose it is, glyph, width in holes, what it does, its body. */
export const PARTS = [
  ['limits', 'Limits', 'Usage', 'gauge', 8, 'How close each account is to its plan limit, and when it resets.', meters([['Claude Max · work', 72, 'resets in 2h', 'warn'], ['Claude Max · personal', 18, '18%', 'ok'], ['Codex Pro', 41, 'resets Fri', '']])],
  ['summary', 'Session summary', 'Cart totals', 'session', 6, 'Approvals waiting, subagents, changed files and context for the session you choose.', `<p class="wg__s"><i class="wg__d wg__d--ok"></i>Step 3 of 5 in the plan</p><dl class="wg__f"><div><dd>${num(1)}</dd><dt>approval</dt></div><div><dd>${num(6)}</dd><dt>changed</dt></div><div><dd>${num(38, '%')}</dd><dt>context</dt></div></dl>`],
  ['daily', 'Usage over time', '14 days', 'chart', 8, 'Tokens and cost per day across your agents.', `<p class="wg__n">$${num('4.12')} <small>today · 418k tokens</small></p><div class="wg__b" aria-hidden="true">${DAILY.map((v, i) => `<i style="--p:${v / 100};--i:${i}"></i>`).join('')}</div>`],
  ['psessions', 'Sessions', 'Rye & Co.', 'folder', 8, 'Sessions running in this Project right now.', rows([['ok', 'Refactor billing webhooks', 'Working'], ['warn', 'Retry payment intents', 'Needs you'], ['idle', 'Invoice PDFs VAT line', 'Finished']])],
  ['mine-p95', 'Checkout p95', 'Your widget', 'star', 6, 'Saved by you, as a chart.', `<p class="wg__n">${num(412)} <small>ms · −12%</small></p>${line(P95)}`],
  ['plan', 'Agent plan', '3 of 5', 'plan', 8, 'The agent’s to-do list for the session you choose.', planHTML(PLAN.slice(0, 4))],
  ['fleet', 'Machines', 'All machines', 'machine', 6, 'Every machine, online or not, and what runs on it.', rows([['ok', 'mac-studio', '3 sessions'], ['ok', 'build-vps', '2 sessions'], ['idle', 'studio-mini', 'Offline']])],
  ['readiness', 'Readiness', 'Rye & Co.', 'folder', 6, 'What a Project still needs before agents can work in it.', `<ul class="wg__c"><li>${tick}Repository connected</li><li>${tick}Install script works</li><li>${tick}Tests run on a machine</li><li data-todo><i></i>Add a deploy target</li></ul>`],
  ['vitals', 'Vitals', 'mac-studio', 'pulse', 6, 'CPU, memory and disk for the machine you choose.', meters([['CPU', 64, '64%', ''], ['Memory', 52, '33 of 64 GB', ''], ['Disk', 81, '81%', 'warn']])],
  ['changes', 'Changes', 'Cart totals', 'diff', 6, 'Review file changes in the session you choose.', rows([['', '<code>cart/totals.ts</code>', `${add(96)} ${del(31)}`], ['', '<code>cart/round.ts</code>', add(41)], ['', '<code>invoices/render.ts</code>', `${add(18)} ${del(11)}`]])],
  ['coach', 'Coach', 'This week', 'bulb', 8, 'One suggestion to get more from your plan this week.', '<p class="wg__t">Most of your long sessions start after 18:00, when your work account is near its limit. Starting them on the personal account first would save a reset wait.</p>'],
  ['lchanges', 'Local changes', 'Rye & Co.', 'diff', 6, 'Uncommitted work in each checkout.', rows([['', 'main', 'Clean'], ['', 'fix/rounding', `${add(212)} ${del(48)}`], ['', 'feat/retries', '3 files']])],
  ['mine-review', 'Release review', 'Your widget', 'star', 8, 'Saved from a session, as HTML.', `<dl class="wg__f"><div><dd>${num(142)}</dd><dt>tests pass</dt></div><div><dd>${num(6)}</dd><dt>files changed</dt></div><div><dd>${num('88.4', '%')}</dd><dt>coverage</dt></div></dl>`],
  ['left', 'Left behind', 'Machines', 'broom', 8, 'Worktrees and processes nobody is using any more.', rows([['', 'fix/old-tax', 'Worktree · 9 days'], ['', 'vite dev :5173', 'Process · 2 days'], ['', 'feat/webhooks-v1', 'Worktree · 3 weeks']])],
].map(([id, name, of, icon, w, says, body]) => ({ id, name, of, icon, w, says, body }));

export const more = '<svg class="wg__o" width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>';
/** The inside of a widget card. `end` stands where the app has its three dots. */
export const widget = (p, end = more) => `<header>${glyph(p.icon)}<b>${p.name}</b><span>${p.of}</span>${end}</header><div class="wg__in">${p.body}</div>`;
/** Its numbers count up when it wakes; bars and lines follow in CSS. */
export function wake(card, still) {
  card.setAttribute('data-live', ''); if (still) return;
  const nums = [...card.querySelectorAll('[data-n]')], from = performance.now();
  const step = (now) => { const k = Math.min(1, (now - from) / 700), e = 1 - (1 - k) ** 3; nums.forEach((n) => { const v = n.dataset.n, d = (v.split('.')[1] || '').length; n.textContent = (v * e).toFixed(d); }); if (k < 1 && card.isConnected) requestAnimationFrame(step); };
  if (nums.length) requestAnimationFrame(step);
}
