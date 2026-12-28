// Three workers. Two stand still because they need a decision; the third says what it assumes and carries on. Answer both and send
// it once, and everybody moves.
import { mark } from '../markup.js';
import { STILL, clamp, set, timeline } from '../scene.js';

const WORKERS = [
  { agent: 'codex', name: 'migration-v3', kind: 'Blocking decision', ask: 'Backfill the 2.1M legacy rows now, or migrate new rows only?', pick: ['Backfill now', 'New rows only'], on: [0], next: ['Backfilling, part 1 of 6', 'Migrating new rows'] },
  { agent: 'antigravity', name: 'languages', kind: 'Blocking decision', ask: 'Which languages come first? Choose as many as you like.', many: true, pick: ['German', 'French', 'Spanish'], on: [0, 1], next: ['Writing the first texts'] },
  { agent: 'claude', name: 'docs-sync', kind: 'Stated assumption', ask: 'Using “Workspaces” as the product name. Reply to change it.', reply: 'Workspaces' },
];
const DOES = ['Reading the setup page', 'Renaming 14 headings', 'Checking every link', 'Updating the screenshots'];
const SEND = 'Send 2 answers', SENT = 'Sent to both. Everybody works.';

export const html = `<div class="ak"><ul>${WORKERS.map((w, i) => `<li class="card" data-s="${w.pick ? 'wait' : 'work'}"><p class="ak__w">${mark(w.agent)}<b>${w.name}</b><em>${w.pick ? 'Waiting' : 'Working'}</em></p><p class="ak__q">${w.ask}</p>
    ${w.pick ? `<div class="ak__a" role="group" aria-label="${w.many ? 'Choose any' : 'Choose one'}">${w.pick.map((p, k) => `<button type="button" aria-pressed="${w.on.includes(k)}">${p}</button>`).join('')}</div>` : `<form class="ak__a"><input type="text" value="${w.reply}" aria-label="Another product name" autocomplete="off"><button type="submit">Reply</button></form>`}
    <p class="ak__d"><i></i><span>${w.pick ? w.kind : DOES[i % DOES.length]}</span></p></li>`).join('')}</ul><p class="ak__s"><button type="button" class="go">${SEND}</button><span aria-live="polite">Two workers wait for you</span></p></div>`;

export function mount(host) {
  const el = host.querySelector('.ak'), items = [...el.querySelectorAll('li')], says = items.map((n) => n.querySelector('.ak__d span')), send = el.querySelector('.go'), state = el.querySelector('.ak__s span'), form = el.querySelector('form'), input = form.querySelector('input'), assumes = items[2].querySelector('.ak__q'); let sent = 0, held = false;
  const chosen = (i) => [...items[i].querySelectorAll('[aria-pressed]')].flatMap((b, k) => (b.getAttribute('aria-pressed') === 'true' ? [k] : []));
  const show = (t) => {
    WORKERS.forEach((w, i) => { const works = !w.pick || sent; items[i].dataset.s = works ? 'work' : 'wait'; set(items[i].querySelector('em'), works ? 'Working' : 'Waiting'); set(says[i], !w.pick ? DOES[Math.floor(t / 2.6) % DOES.length] : works ? w.next[Math.min(w.next.length - 1, chosen(i)[0] ?? 0)] : w.kind); if (w.pick) items[i].querySelector('.ak__a').inert = Boolean(sent); });
    const ready = chosen(1).length > 0; send.disabled = Boolean(sent) || !ready; set(send, sent ? 'Sent' : ready ? SEND : 'Send 1 answer'); send.disabled = Boolean(sent); set(state, sent ? SENT : 'Two workers wait for you');
  };
  const scene = timeline({ el, frame(t) { if (!STILL && !sent && !held && t > 7) sent = t; else if (sent && !STILL && t - sent > 9) { sent = 0; held = false; scene.t = 0; } items.forEach((n, i) => n.style.setProperty('--k', n.dataset.s === 'work' ? clamp(((t * (0.11 + i * 0.02)) % 1)).toFixed(3) : 0)); show(t); } });
  WORKERS.forEach((w, i) => { if (w.pick) items[i].querySelectorAll('.ak__a button').forEach((b, k, all) => { b.onclick = () => { held = true; if (w.many) b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true')); else all.forEach((o, n) => o.setAttribute('aria-pressed', String(n === k))); show(scene.t); }; }); });
  send.onclick = () => { held = true; sent = Math.max(scene.t, 0.01); show(scene.t); };
  input.onfocus = () => { held = true; }; form.onsubmit = (e) => { e.preventDefault(); held = true; set(assumes, `Using “${input.value.trim() || 'Workspaces'}” as the product name. You said so.`); };
}
