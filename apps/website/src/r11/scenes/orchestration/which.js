// The app: four requests, and what the agent does with each when nobody tells it how. (HAPPIER_WORKING_WITH_HELPERS_V1 in systemPromptBaseV1.ts: small work itself;
// big work split in two or three lines; helpers only for parts that don't depend on each other; a Workflow for many similar items.)
import { composer, head, icon, mark, say, you } from '../../engines/aui.js';
import { STILL, press, timeline } from '../scene.js';
import { keys, line, on, tell } from '../agent-communication/parts.js';

export const ASKS = [
  { key: 'Something small', title: 'A typo', ask: 'The button says “Sumbit”. Can you fix that?', reply: 'Done. It says “Submit”.', team: [['claude', 'Claude', 'This agent, on its own', 'Finished']], say: '<b>It does it itself.</b> A helper would only have to be told what the agent has just read.' },
  { key: 'Three different things', title: 'Friday’s sale', ask: 'We’re having a sale on Friday. I need the page, an email and photos.', reply: 'These three don’t wait for each other. I’ll make the page myself, one helper writes the email, another one takes care of the photos. You’ll get all of it from me.', team: [['claude', 'Page', 'This agent', 'Working'], ['codex', 'Email', 'Helper · Codex', 'Working'], ['antigravity', 'Photos', 'Helper · Antigravity', 'Working']], say: '<b>One for each part, side by side.</b> Two or three lines say who does what, and it starts.' },
  { key: 'The same thing 214 times', title: 'The open issues', ask: 'Please go through our 214 open issues.', reply: 'They’re all alike, so each one goes through the same four steps: read it, try it out, repair it, have it checked. I’ve set that up as a Workflow.', team: [['workflow', 'Open issues', 'Workflow · 4 steps · 214 issues', 'Working']], say: '<b>A Workflow.</b> The same steps for each of them, in the same order, and you see where every one is.' },
  { key: 'One step after the other', title: 'The new checkout', ask: 'Move the shop to the new checkout, please.', reply: 'Every step here needs the one before it, so I’ll do them in order. When I’m done, somebody who hasn’t written any of it looks at it.', team: [['claude', 'Move the checkout', 'This agent, step by step', 'Working'], ['codex', 'Look at it with fresh eyes', 'Helper · Codex · reads only', 'Waiting for the move']], say: '<b>One does it, another one checks it.</b> More agents couldn’t start any earlier.' },
];
const team = (list) => `<div class="wh-team"><p>${icon('workflow', 15)}<b>At work</b><span>${list.length}</span></p><ul>${list.map(([m, name, sub, st]) => `<li>${m === 'workflow' ? icon('workflow', 17) : mark(m, 17)}<span><b>${name}</b><small>${sub}</small></span><em data-w="${st === 'Working'}">${st}</em></li>`).join('')}</ul></div>`;
const turn = (a) => `${you(a.ask)}<div class="wh-r">${say(a.reply)}</div>${team(a.team)}`;

export const html = `<div class="wh">${keys('What you ask for', ASKS.map((a) => a.key), 1)}
  <div class="aui wh__a">${head({ mark: 'm:claude', title: ASKS[1].title, sub: 'shop · studio-mac' })}<div class="wh__f"><div class="wh__in">${turn(ASKS[1])}</div></div>${composer({ chips: [{ g: 'm:claude', label: 'Claude' }, { g: 'shield', label: 'Ask first' }] })}</div>${line(ASKS.map((a) => a.say), 1)}</div>`;

export function mount(host) {
  const el = host.querySelector('.wh'), ks = [...el.querySelectorAll('.ac-k button')], text = el.querySelector('.ac-l > span'), feed = el.querySelector('.wh__in'), title = el.querySelector('.aui-head__t b'); let at = 1, since = 9, held = false;
  const put = (i, by) => { at = i; since = 0; if (by) { held = true; feed.setAttribute('aria-live', 'polite'); } press(ks, i); title.textContent = ASKS[i].title; feed.innerHTML = turn(ASKS[i]); if (!STILL) on(feed, 'data-new', true); tell(text, ASKS[i].say, held); };
  ks.forEach((k, i) => { k.onclick = () => put(i, true); });
  timeline({ el, frame(t, dt) { since += dt; if (since > 1.6) on(feed, 'data-new', false); if (!held && !STILL && since > (since > 8 ? 11.2 : 4.6)) put((at + 1) % 4); } });
}
