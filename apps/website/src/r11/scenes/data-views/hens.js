// A hen house. The eggs are the numbers of your board, and every egg has a hen that laid it. Press an egg and the right hen jumps up and
// says who she is.
import { STILL, timeline } from '../scene.js';

/** The number, what it is, and where it comes from: the widgets of the Business board in the picture below the scene. */
const EGGS = [
  { n: '3.6%', what: 'Checkout conversion', hen: 3, warn: true },
  { n: '$48,210', what: 'MRR', hen: 1 },
  { n: '3', what: 'Failed payments', hen: 4 },
  { n: '1,284', what: 'Signups', hen: 0 },
  { n: '$2,880', what: 'Largest team', hen: 2 },
];
const HENS = [
  { name: 'The signups of acme-web', more: 'A view in Insights', c: ['#fbf3e6', '#e9dcc6', '#d9c7a8'] },
  { name: 'MRR by month', more: 'A query on billing_dev, verified by Nora Vance', c: ['#b5552c', '#96411f', '#6e2c13'] },
  { name: 'Active paid teams', more: 'A query on billing_dev, verified', c: ['#4b4a52', '#37363d', '#6a6973'] },
  { name: 'The checkout funnel', more: 'A view in Insights', c: ['#e0a045', '#c4832b', '#9d621a'] },
  { name: 'Failed payments, last 7 days', more: 'A query on billing_dev', c: ['#d9cfc4', '#b9ac9e', '#8f8172'] },
];
const hen = ([body, wing, tail], flip) => `<svg viewBox="0 0 150 140" aria-hidden="true"${flip ? ' style="transform:scaleX(-1)"' : ''}><path d="M62 118v16M62 134l-8 4M62 134l8 4M84 118v16M84 134l-8 4M84 134l8 4" fill="none" stroke="#e08b2c" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/><path d="M112 78c10-6 26-22 24-46-10 2-16 8-18 14-2-8-8-14-14-16 0 18-2 32-10 42z" fill="${tail}"/><path d="M30 44c2-14 12-22 24-20 12 1 18 10 19 24 1 12 14 18 34 18 10 0 14 8 12 20-3 22-22 36-48 36-28 0-44-18-43-42 0-14 0-24 2-36z" fill="${body}"/><g class="hn__w"><path d="M62 78c14-8 34-6 46 4-4 18-20 26-34 22-10-3-15-13-12-26z" fill="${wing}"/></g><g class="hn__h"><path d="M36 26c-4-8 2-14 8-10 0-8 9-10 11-2 6-5 12 1 8 9-7 6-19 8-27 3z" fill="#dc3b30"/><path d="M29 44l-15 5 15 6z" fill="#f0a63a"/><path d="M29 56c-6 4-6 14 0 15 6-1 7-10 4-15z" fill="#dc3b30"/><circle cx="42" cy="42" r="4" fill="#1d1512"/><circle cx="41" cy="40.6" r="1.3" fill="#fff"/></g></svg>`;
const nest = '<svg class="hn__n" viewBox="0 0 170 46" preserveAspectRatio="none" aria-hidden="true"><path d="M4 20c20-14 142-14 162 0l-10 24H14z" fill="#c48a2c"/><path d="M8 24l34-10M30 34l40-14M60 40l44-22M96 40l44-20M20 18l50 18M70 14l48 24M116 14l42 14" stroke="#99661a" stroke-width="3.4" stroke-linecap="round"/><path d="M14 30l46 8M84 26l54 12" stroke="#f1c768" stroke-width="3" stroke-linecap="round"/></svg>';
const ANY = [['#e0a045', '#c4832b', '#9d621a'], ['#fbf3e6', '#e9dcc6', '#d9c7a8'], ['#b5552c', '#96411f', '#6e2c13'], ['#4b4a52', '#37363d', '#6a6973']];
const extra = (i) => `<li class="hn__x" aria-hidden="true">${hen(ANY[i], i % 2)}${nest}</li>`;
const FIRST = 1;

export const html = `<div class="hn"><ul class="hn__r">${extra(0)}${extra(1)}${HENS.map((h, i) => `<li${EGGS[FIRST].hen === i ? ' data-on' : ''}><p><b>${h.name}</b><span>${h.more}</span></p>${hen(h.c, i > 2)}${nest}</li>`).join('')}${extra(2)}${extra(3)}</ul>
  <div class="hn__e" role="group" aria-label="Which number do you want to know about?">${EGGS.map((e, i) => `<button type="button" aria-pressed="${i === FIRST}"${e.warn ? ' data-warn' : ''}><b>${e.n}</b><span>${e.what}</span></button>`).join('')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.hn'), hens = [...el.querySelectorAll('li:not(.hn__x)')], eggs = [...el.querySelectorAll('button')]; let pick = FIRST, due = 0.4, now = 0;
  const go = (i) => { pick = i; eggs.forEach((e, k) => e.setAttribute('aria-pressed', String(k === i))); hens.forEach((h, k) => h.toggleAttribute('data-on', k === EGGS[i].hen)); };
  eggs.forEach((e, i) => { e.onclick = () => { due = now + 12; go(i); }; });
  timeline({ el, frame(t) { now = t; if (STILL || t < due) return; due = t + 3; go((pick + 1) % EGGS.length); } });
}
