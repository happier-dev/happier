// What people let it climb: ten things that can be measured. Press one, and the sentence to send is in the composer, with the number it is about,
// where that number is read and what must stay as it is. No picture: this is the app's own composer.
import { composer, icon } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, press, set, timeline, typed } from '../scene.js';

const CASES = [
  { key: 'A slow page', say: 'Get the order page under 2 seconds. Payments have to keep working.', from: '3.4', to: 'under 2', unit: 'seconds', read: 'It opens the page five times, like a customer on a phone', stay: 'Payments still work' },
  { key: 'Test time', say: 'Get our tests under 5 minutes, without leaving one out.', from: '14', to: 'under 5', unit: 'minutes', read: 'The report of the test run', stay: 'All 1,284 tests still run' },
  { key: 'A test that fails now and then', say: 'Make the checkout test pass 50 times in a row.', from: '41', to: '50', unit: 'of 50 runs', read: 'It runs the test 50 times', stay: 'The test still checks the same things' },
  { key: 'App start', say: 'The app should be ready in under a second.', from: '2.6', to: 'under 1', unit: 'seconds', read: 'A small script that starts the app and stops the time', stay: 'Every screen still opens' },
  { key: 'Download size', say: 'Get the download under 40 MB and keep all the languages.', from: '92', to: 'under 40', unit: 'MB', read: 'The size of the finished build', stay: 'All 12 languages are in it' },
  { key: 'The cloud bill', say: 'Get what a day on our servers costs under €20. Nothing may get slower.', from: '€31', to: 'under €20', unit: 'a day', read: 'A script that adds up what runs and what it costs', stay: 'Pages are as fast as before' },
  { key: 'A slow query', say: 'The order list should load in under 100 milliseconds.', from: '1,900', to: 'under 100', unit: 'ms', read: 'The query itself, on a copy of the database', stay: 'The same rows come back' },
  { key: 'A prompt', say: 'Improve the support prompt until 95 of our 100 test questions are answered right.', from: '81', to: '95', unit: 'of 100 right', read: 'Your hundred questions, with the answers you expect', stay: 'It never promises a refund' },
  { key: 'Accessibility', say: 'Repair what the accessibility check finds until nothing is left.', from: '23', to: '0', unit: 'problems', read: 'The report of the checker', stay: 'The pages look the same' },
  { key: 'A text more people understand', say: 'Try other words for the delivery page until fewer people have to ask us.', from: '18', to: 'under 10', unit: 'of 100 ask', read: 'Your visitors, in an <a href="/features/ab-testing">A/B test</a>', stay: 'The delivery times are right' },
];
const number = (x) => `<b>${x.from}</b>${icon('chevR', 26)}<b>${x.to}</b><span>${x.unit}</span>`, facts = (x) => `<div><dt>Where the number is read</dt><dd>${x.read}</dd></div><div><dt>What must stay</dt><dd>${x.stay}</dd></div>`;
export const html = `<div class="gx gx-cases"><div class="gx-pick" role="group" aria-label="What it should improve">${CASES.map((x, i) => `<button type="button" aria-pressed="${!i}">${x.key}</button>`).join('')}</div><p class="gx-cases__n ed-reserve"><span>${number(CASES[0])}</span>${reserveHTML([number(CASES[6]), number(CASES[5]), number(CASES[7])])}</p>
  <div class="aui gx-cases__c">${composer({ value: `<span class="ed-reserve"><span class="gx-cases__t">${CASES[0].say}</span>${reserveHTML(CASES.map((x) => x.say))}</span>`, chips: [{ g: 'm:claude', label: 'Claude' }, { g: 'folder', label: 'shop' }] })}</div><dl class="gx-cases__f">${facts(CASES[0])}</dl></div>`;

export function mount(host) {
  const el = host.querySelector('.gx-cases'), buttons = [...el.querySelectorAll('.gx-pick button')], num = el.querySelector('.gx-cases__n > span'), text = el.querySelector('.gx-cases__t'), list = el.querySelector('.gx-cases__f');
  let n = 0, from = -1.6, held = false, clock = null;
  const open = (i) => { n = i; from = clock ? clock.t : -1.6; press(buttons, i); num.innerHTML = number(CASES[i]); list.innerHTML = facts(CASES[i]); if (STILL) set(text, CASES[i].say); };
  clock = timeline({ el, still: 9, frame(t) { if (STILL) return; const u = t - from; typed(text, CASES[n].say, (clock && u < 3.2 && from < 0 ? u - 1.6 : u) / 0.7 + 0.1); if (!held && u > 3) open((n + 1) % CASES.length); } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; open(i); }; });
}
