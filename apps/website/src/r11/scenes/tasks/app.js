// The app's own screens of this page, drawn with its real parts at its own size: the plan card in a conversation, the page of a big job, one task on
// a phone, and three small moments for the details. The job is the same one as in the scenes (job.js), on the morning before Build begins. Every number
// is counted from it.
import { btn, composer, group, head, icon, mark, notice, row, say, seg, you } from '../../engines/aui.js';
import { JOB, PHASES, QUESTION, WHO } from './job.js';
import { PEOPLE, person } from '../teams/people.js';

/** Understand is done but for two tasks, and nobody has started Build. */
const LAST = ['a12', 'a14'], over = (t) => t.phase === 0 && !LAST.includes(t.id);
const now = (t) => (over(t) ? 'done' : LAST.includes(t.id) ? 'work' : !t.needs.every((i) => over(JOB[i])) ? 'wait' : t.who === 'y' ? 'you' : 'can');
const n = { done: 0, work: 0, you: 0, can: 0, wait: 0 }; JOB.forEach((t) => { n[now(t)] += 1; });
const face = (id) => `<i class="jb-f" style="--c:${PEOPLE[id].cloth}">${person(id)}</i>`;
const by = (who) => (WHO[who][0] ? mark(WHO[who][0], 17) : face(who === 'm' ? 'priya' : 'maya'));

/** What an agent shows when you want to see the plan first. */
const STEP = (i, m, title, sub) => `<li><i>${i}</i>${mark(m, 17)}<span><b>${title}</b><small>${sub}</small></span></li>`;
export const PLAN_CARD = `<div class="aui jb-plan" role="img" aria-label="A conversation in Happier: you ask to see the plan for a spring sale first. The plan has five steps, each with the agent that does it, how you will know it worked, and Save tasks and Start work.">
  ${head({ mark: 'm:claude', title: 'Spring sale', sub: 'Rye & Co.', pill: { tone: 'needs', text: 'Needs you' } })}
  <div class="jb-plan__in">${you('20% off for a week in March. Show me the plan first.')}
    <div class="jb-card"><p class="jb-card__h"><b>Plan</b><small>Claude leads, 3 agents help</small></p><ol>${STEP(1, 'claude', 'Write down the offer once', 'This chat')}${STEP(2, 'claude', 'Make the sale page', 'Claude')}${STEP(3, 'codex', 'Make twelve pictures', 'Codex')}${STEP(4, 'claude', 'Write the email', 'Claude, after the pictures')}${STEP(5, 'claude', 'Check that everything says the same', 'This chat, after the others')}</ol>
      <p class="jb-card__k">${icon('check', 15)}<span>The price in the basket is the price in the email.</span></p><p class="jb-card__f">${btn('Edit', 'text')}${btn('Save tasks')}${btn('Start work', 'primary')}</p></div></div>
  ${composer({ value: 'The email should show two of the pictures.', chips: [{ g: 'm:claude', label: 'Claude' }, { g: 'shield', label: 'Ask me' }] })}</div>`;

/** The squares of the job as a still picture, by phase, as its page draws them. */
const square = (t, x, y, z) => { const s = now(t), r = z * 0.24; return `<g class="jb-q" data-s="${s}"><rect x="${x + 0.75}" y="${y + 0.75}" width="${z - 1.5}" height="${z - 1.5}" rx="${r}"/>${s === 'work' || s === 'you' ? `<path d="M${x + 1.5} ${y + z * 0.55}h${z - 3}v${z * 0.45 - r - 1.5}a${r} ${r} 0 0 1-${r} ${r}h-${z - 3 - 2 * r}a${r} ${r} 0 0 1-${r}-${r}z"/>` : ''}</g>`; };
const of = (p) => JOB.filter((t) => t.phase === p).sort((a, b) => a.deep - b.deep || b.after.size - a.after.size);
const sum = (p) => { const all = of(p), d = all.filter((t) => now(t) === 'done').length; return d ? `${d} of ${all.length}` : `${all.length}`; };
function wide() {
  const P = 30, HIGH = 5, Z = 25.5; let x = 0; const out = PHASES.map((name, p) => { const all = of(p), cols = Math.ceil(all.length / HIGH), at = x; x += cols * P + 44; return `${all.map((t, i) => square(t, at + Math.floor(i / HIGH) * P, 150 - ((i % HIGH) + 1) * P, Z)).join('')}<path class="jb-line" d="M${at} 155h${cols * P - 4}"/><text x="${at}" y="179">${name}</text><text class="is-2" x="${at}" y="198">${sum(p)}</text>`; }).join('');
  return `<svg class="jb-sky only-wide" viewBox="0 0 ${x - 48} 204" style="width:${x - 48}px" aria-hidden="true">${out}</svg>`;
}
const narrow = () => `<svg class="jb-sky only-narrow" viewBox="0 0 306 262" aria-hidden="true">${PHASES.map((name, p) => `<text x="0" y="${p * 53 + 14}">${name}</text><text class="is-2" x="0" y="${p * 53 + 31}">${sum(p)}</text>${of(p).map((t, i) => square(t, 98 + Math.floor(i / 3) * 16, p * 53 + (i % 3) * 16, 13)).join('')}`).join('')}</svg>`;
const free = JOB.filter((t) => now(t) === 'can').sort((a, b) => b.after.size - a.after.size);
const can = (t) => `<li><i class="jb-o"></i><span><b>${t.name}</b><small>${PHASES[t.phase]}${t.after.size ? `, ${t.after.size} wait for it` : ''}</small></span>${by(t.who)}</li>`;
const answer = (name, sub) => `<li><span><b>${name}</b><small>${sub}</small></span>${icon('chevR', 15)}</li>`;
/** The page of the job: the picture, the question that holds up the most, and what can start. */
export const JOB_PAGE = `<div class="aui jb-page" role="img" aria-label="The page of a job in Happier, New checkout: ${n.done} of 100 tasks are done. The tasks stand as squares in five phases. Below them the question which payment company, which ${QUESTION.after.size} tasks wait for, and the list of what can start, the task others wait for the most first.">
  <p class="jb-crumb"><span>Tasks</span><i>/</i><b>New checkout</b></p>
  <div class="jb-top"><p><b>${n.done} of 100 done</b><span>${n.work} under way, ${n.can} can start, ${n.you} waits for you</span></p>${seg(['Board', 'List', 'Flow'], -1)}</div>
  ${wide()}${narrow()}
  <div class="jb-two"><div class="jb-ask"><p class="jb-ask__h">${face('maya')}<span>Yours</span><small>${QUESTION.after.size} wait for it</small></p><b class="jb-ask__q">Which payment company?</b><ul>${answer('Kontor Pay', 'Claude suggests it. The money comes the next day.')}${answer('Paylane', 'No fixed price. The money comes after three days.')}${answer('Our own bank', 'The cheapest. Nobody can pay later.')}</ul></div>
    <div class="jb-can"><p><b>Can start</b><small>${free.length}</small></p><ul>${free.slice(0, 4).map(can).join('')}</ul></div></div></div>`;

/** One task on a phone: what it waits for, what waits for it, and to whom it can go. */
const PHONE_TASK = JOB.find((t) => t.id === 'e2');
const give = (g, name, sub, on) => `<li${on ? ' data-on' : ''}>${g}<span><b>${name}</b><small>${sub}</small></span></li>`;
export const PHONE = `<div class="jb-phone"><div class="aui" role="img" aria-label="A task on a phone: ${PHONE_TASK.name}. It waits for Connect the payment company. A sheet asks who should do it: Claude or Codex, who start as soon as it can start, Priya, who is asked, or a conversation that is already open.">
  <p class="jb-phone__b"><b>9:41</b><i></i></p><p class="jb-crumb">${icon('chevR', 15)}<span>New checkout, Build</span></p><b class="jb-phone__t">${PHONE_TASK.name}</b>
  ${group({ title: 'Waits for', rows: [row({ g: 'm:claude', title: 'Connect the payment company', sub: 'Waits for your answer' })] })}
  ${group({ title: 'Then can start', rows: [row({ g: 'm:codex', title: 'Never take money twice' }), row({ g: 'm:claude', title: 'Give the money back' })] })}
  <div class="jb-sheet"><b>Who does it?</b><ul>${give(mark('claude', 19), 'Claude', 'Starts as soon as it can', true)}${give(mark('codex', 19), 'Codex', 'Starts as soon as it can')}${give(face('priya'), 'Priya', 'Gets a message, nothing starts')}${give(icon('chat', 19), 'Spring sale', 'A conversation you have open')}</ul></div></div></div>`;

/** The same moment on the other side: what somebody sees who has been asked, with the blind that stays down unless they choose otherwise. */
export const ASKED = `<div class="jb-phone jb-asked"><div class="aui" role="img" aria-label="Priya’s phone: Maya asks her to take the task Order email. She can add a line, choose On your own or Everybody can follow, let her Claude do it on her own computer, and press Not now or Take it.">
  <p class="jb-phone__b"><b>9:41</b><i></i></p><p class="jb-crumb">${icon('chevR', 15)}<span>Tasks</span></p><b class="jb-phone__t">Order email</b>
  <p class="jb-from">${face('maya')}<span><b>Maya</b> asks you</span></p>
  <div class="jb-lap"><span><b>${face('priya')}A line for Maya</b><small>If you like</small></span></div>
  <p class="jb-way"><b>${icon('lock', 14)}On your own</b><span>${icon('eye', 14)}Everybody can follow</span></p><p class="jb-sees">Maya sees that you’re on it, and then your result. Nothing else.</p>
  <p class="jb-does">${mark('claude', 19)}<span><b>Your Claude does it</b><small>On your computer, you pay</small></span>${icon('chevR', 15)}</p>
  <p class="jb-yes">${btn('Not now')}${btn('Take it', 'primary')}</p></div></div>`;

/** Three small moments for the details. */
export const REVIEW = `<div class="aui">${head({ mark: 'check', title: 'Order email', sub: 'New checkout, Build', more: false, pill: { tone: 'ok', text: 'Ready for review' } })}<div class="aui-body">${say('The email is ready in two languages. I sent both to myself, and the links work.')}${group({ title: 'Then can start', rows: [row({ g: 'm:claude', title: '“It’s on its way” email', meta: 'Waits for your yes' })] })}<span class="aui-acts">${btn('Ask for changes')}${btn('Accept', 'primary')}</span></div></div>`;
export const UNSURE = `<div class="aui">${head({ mark: 'm:claude', title: 'New checkout', sub: 'Plan, 100 tasks', more: false })}<div class="aui-body">${notice({ title: 'Save not confirmed', text: 'The connection was lost before the reply came. Look before you save again.', acts: btn('Check save', 'primary') })}${notice({ tone: 'quiet', title: 'All 100 tasks saved', text: 'It had worked. They are there once.', acts: btn('Open saved tasks') })}</div></div>`;
export const SHARED = `<div class="aui">${head({ mark: 'm:linear', title: 'Old order numbers stay', sub: 'SHOP-44, shared with Ben', more: false })}<div class="aui-body">${notice({ tone: 'quiet', title: 'You can’t open this in Linear', text: 'You see its title and what came back, because Maya shared them with you.' })}${group({ title: 'What came back', rows: [row({ g: 'image', title: 'Three old orders, opened', meta: 'Accepted' }), row({ g: 'branch', title: 'Keep the old order numbers', meta: 'Merged' })] })}</div></div>`;
