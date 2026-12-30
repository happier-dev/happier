// Every bar is a check of the live app. Version 43 breaks one thing: go back in one press, or ship the fix.
import { mark } from '../markup.js';
import { STILL, ease, hash, set, timeline } from '../scene.js';

const BARS = 84, FIRST_BAD = 5, SETTLED = 8, SOON = 1.9; // you arrive just before it breaks
const NEEDS = ['An empty note stops the order.', 'Version 43 expects a note with every order. I made it optional, and the preview works.'];
const DONE = { fix: ['Fixed, and there’s a test for it.', 'Orders work again. I’ll keep watching.', 'Version 44'], back: ['You’re back on version 42.', 'Orders work again. The fix waits for you in a pull request.', 'Version 42'] };
/** The check a bar shows, `t` seconds in: two checks a second, the newest on the right. */
const checkOf = (t, bar) => Math.floor(t * 2) - (BARS - 1 - bar);

export const html = `<div class="wt"><div class="wt__h" data-s="bad"><p><i></i><b>Orders fail on rye.example.com</b></p><span class="tnum">Version 43</span></div>
  <div class="wt__b" aria-hidden="true">${Array.from({ length: BARS }, (_, i) => `<i style="--h:${(0.42 + hash(i, 3) * 0.3).toFixed(3)}"${checkOf(SETTLED, i) >= FIRST_BAD ? ' data-bad' : ''}></i>`).join('')}</div><div class="wt__f"><span>An hour ago</span><span>Now</span></div>
  <div class="wt__c card"><p class="wt__w">${mark('codex')}<b>Codex</b><em data-s="you">Needs you</em></p><h3>${NEEDS[0]}</h3><p class="wt__d">${NEEDS[1]}</p><div><button type="button" class="go">Ship the fix</button><button type="button">Go back to version 42</button></div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.wt'), bars = [...el.querySelectorAll('.wt__b i')], state = el.querySelector('.wt__h'), title = state.querySelector('b'), version = state.querySelector('span'), card = el.querySelector('.wt__c'), badge = card.querySelector('em'), says = card.querySelector('h3'), detail = card.querySelector('.wt__d'), actions = card.lastElementChild, [fix, back] = actions.querySelectorAll('button'); let answered = 0, how = 'fix';
  const scene = timeline({ el, still: SETTLED, frame(t) {
    if (!STILL) { if (!answered && t > 11.5) { answered = t; how = 'fix'; } else if (answered && t > answered + 7) { answered = 0; scene.t = t = SOON; } }
    const firstGood = answered ? Math.floor((answered + 1) * 2) : Infinity, isBad = (check) => check >= FIRST_BAD && check < firstGood, bad = isBad(Math.floor(t * 2)), solved = answered > 0 && !bad, ready = t > 5.2;
    bars.forEach((bar, i) => { const now = isBad(checkOf(t, i)); if (bar.hasAttribute('data-bad') !== now) bar.toggleAttribute('data-bad', now); });
    state.dataset.s = bad ? 'bad' : 'ok'; set(title, bad ? 'Orders fail on rye.example.com' : 'rye.example.com is healthy'); set(version, solved ? DONE[how][2] : 'Version 43');
    const shown = ease((t - 3.6) / 0.5); card.style.opacity = shown; card.style.transform = `translateY(${((1 - shown) * 14).toFixed(1)}px)`; card.inert = shown < 0.5;
    badge.dataset.s = solved ? 'ok' : ready ? 'you' : ''; set(badge, solved ? 'Solved' : ready ? 'Needs you' : 'Looking into it');
    set(says, solved ? DONE[how][0] : ready ? NEEDS[0] : 'Orders fail since version 43.'); set(detail, solved ? DONE[how][1] : ready ? NEEDS[1] : 'Comparing the new version, the logs and the failed orders…');
    actions.style.opacity = ready && !answered ? 1 : 0; actions.inert = !(ready && !answered);
  } });
  if (!STILL) scene.t = SOON;
  const answer = (choice) => { how = choice; answered = Math.max(scene.t, 5.3); if (STILL) scene.t = answered + 4; scene.redraw(); };
  fix.onclick = () => answer('fix'); back.onclick = () => answer('back');
}
