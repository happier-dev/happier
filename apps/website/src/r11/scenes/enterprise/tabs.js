// A browser with far too many tabs, from one edge of the screen to the other, and one of them plays music. Look for it. Or bring them in: what
// belongs to the work sits down in one window, and what you use stays connected.
import { STILL, clamp, ease, lerp, timeline } from '../scene.js';
import * as A from '../../engines/aui.js';
import { person } from '../teams/people.js';
import { go, say, tell, walker } from './parts.js';

const NAMES = { github: 'GitHub', gitlab: 'GitLab', linear: 'Linear', jira: 'Jira', slack: 'Slack', msteams: 'Teams', discord: 'Discord', telegram: 'Telegram', email: 'Email', sentry: 'Sentry', posthog: 'PostHog', vercel: 'Vercel', cloudflare: 'Cloudflare', hetzner: 'Hetzner', supabase: 'Supabase', searchconsole: 'Search Console', okta: 'Okta', workos: 'WorkOS', onepassword: '1Password', instagram: 'Instagram', linkedin: 'LinkedIn', docker: 'Docker' };
/** Where each of them sits down. */
const GROUPS = [['Tasks and code', ['github', 'gitlab', 'linear', 'jira']], ['Talking', ['slack', 'discord', 'telegram', 'email']], ['Online', ['vercel', 'cloudflare', 'hetzner', 'supabase']], ['Is it all right?', ['sentry', 'posthog', 'searchconsole']], ['Out into the world', ['instagram', 'linkedin']], ['Who is who', ['okta', 'workos', 'onepassword']]];
const LOOSE = ['Untitled (7)', 'Copy of Copy of plan', 'Is it down?', 'Notes Tuesday', 'final_v3.png', 'Log in again', 'Untitled (8)', 'who has the logo?', 'Meeting, 9:00', 'Meeting, 9:30', 'New tab', 'New tab', 'staging-old-2', 'Budget (read only)', 'Loading…', 'Untitled (9)', 'Lunch, who?', 'Page not found', 'Ticket 4711', 'Colours (old)', 'Password forgotten', 'Copy of final_v3', 'Survey', 'Invoice.pdf', 'Notes Wednesday', 'Weather', 'Are you still there?', 'Untitled (10)', 'Meeting, 10:00', 'Offer, draft 6', 'Status update'], MUSIC = 'How to fold a shirt';
const NOT = ['Not me.', 'Shh, I’m loading.', 'Try next door.', 'I’m only a login page.', 'Me? Never.'];
const TOOLS = GROUPS.flatMap(([, ids]) => ids);
// Two rows of tabs, the tools and the loose ones mixed the same way on every visit.
const TABS = (() => { const all = [], loose = [...LOOSE]; TOOLS.forEach((id, i) => { all.push([id, NAMES[id]]); for (let k = i % 3 ? 1 : 2; k && loose.length; k--) all.push(['', loose.shift()]); }); all.splice(26, 0, ['', MUSIC]); return all; })();
const HALF = Math.ceil(TABS.length / 3), TAB = 128;
const note = '<svg viewBox="0 0 20 24" aria-hidden="true"><path d="M7 19V4l11-3v15" fill="none" stroke="currentColor" stroke-width="2.6"/><ellipse cx="4.500" cy="19" rx="4" ry="3.200" fill="currentColor"/><ellipse cx="15.500" cy="16" rx="4" ry="3.200" fill="currentColor"/></svg>'.replaceAll('00"', '"');
const tab = ([id, name], i) => `<li data-i="${i}"${id ? ` data-id="${id}"` : ''}><button type="button">${id ? `<i aria-hidden="true">${A.mark(id, 16)}</i>` : '<i aria-hidden="true"></i>'}<span>${name}</span></button></li>`;
const SAYS = [`<b>${TABS.length} tabs, and one of them plays music.</b> Which one is it?`, '<b>Found it.</b> “How to fold a shirt.” Nobody knows who opened it.', '<b>One window.</b> What you use stays connected, and what nobody needs is gone.'];

export const html = `<div class="en en-ta" data-s="0"><div class="en-stage" style="--h:430"><div class="en-world"><i class="en-ta__b" aria-hidden="true"></i><div class="en-ta__w" role="img" aria-label="One window, with everything you use connected"><p><b>Happier</b><span>Rye &amp; Co.</span></p>${GROUPS.map(([name, ids]) => `<div><b>${name}</b><ul>${ids.map((id) => `<li data-seat="${id}">${NAMES[id]}</li>`).join('')}</ul></div>`).join('')}</div>
  <ol>${TABS.map(tab).join('')}</ol>${[0, 1, 2].map((i) => `<i class="en-ta__n" style="--i:${i}" aria-hidden="true">${note}</i>`).join('')}<p class="en-bub en-ta__q"></p><div class="en-ta__p" aria-hidden="true"><i>${person('maya', { full: true })}</i><i>${walker('codex')}</i><i>${person('ben', { full: true, arm: 'up' })}<b class="en-bub">Is it yours?</b></i><i>${walker('claude')}</i><i>${person('ana', { full: true })}</i></div></div></div>
  ${go('Bring them in', ['Bring them in', 'Open them all again'])}${say(SAYS[0], SAYS)}</div>`;

export function mount(host) {
  const el = host.querySelector('.en-ta'), world = el.querySelector('.en-world'), items = [...el.querySelectorAll('ol > li')], notes = [...el.querySelectorAll('.en-ta__n')], button = el.querySelector('.en-go'), label = button.querySelector('.ed-reserve > span'), told = el.querySelector('.en-say span'), bubble = el.querySelector('.en-ta__q'), box = el.querySelector('.en-ta__w');
  const music = TABS.findIndex(([, n]) => n === MUSIC); let one = false, since = -9, now = 0, asked = -9, found = false, seats = {}, held = false;
  const home = (i) => [((i % HALF) - HALF / 2) * (TAB + 4), 22 + Math.floor(i / HALF) * 40];
  const measure = () => { for (const li of box.querySelectorAll('[data-seat]')) seats[li.dataset.seat] = [box.offsetLeft + li.offsetLeft, box.offsetTop + li.offsetTop]; };
  const be = (v) => { one = v; since = now; el.dataset.s = v ? '1' : '0'; label.textContent = v ? 'Open them all again' : 'Bring them in'; tell(told, SAYS[v ? 2 : found ? 1 : 0]); if (v) measure(); };
  const scene = timeline({ el, frame(t) {
    now = t; const u = t - since; if (!STILL && !held && t > 1 && u > (one ? 6 : 5.2)) be(!one); if (!Object.keys(seats).length) measure();
    items.forEach((li, i) => {
      const [x, y] = home(i), id = li.dataset.id, k = STILL ? 1 : ease((u - (i % HALF) * 0.014) / 0.62), v = one ? k : 1 - k, crowd = STILL || one ? 0 : Math.sin(t * 5 + i * 1.7) * 0.8;
      if (id) { const [sx, sy] = seats[id]; li.style.transform = `translate(${lerp(x, sx, v).toFixed(1)}px, ${(lerp(y, sy, v) - Math.sin(v * Math.PI) * 24 + crowd).toFixed(1)}px)`; li.style.setProperty('--v', v.toFixed(3)); }
      else { li.style.transform = `translate(${x.toFixed(1)}px, ${(y + 560 * v * v + crowd).toFixed(1)}px) rotate(${(v * (i % 2 ? 50 : -40)).toFixed(0)}deg)`; li.style.opacity = clamp(1.6 - v * 1.7); }
      li.toggleAttribute('data-gone', one && !id);
    });
    // The music comes from somewhere here. It isn't exact.
    const [mx, my] = home(music); notes.forEach((n, i) => { const v = (t * 0.6 + i / 3) % 1; n.style.opacity = one || STILL ? 0 : Math.sin(v * Math.PI); n.style.transform = `translate(${(mx + 60 + (found ? 0 : Math.sin(t * 0.8) * 250) + Math.sin(v * 7 + i) * 16).toFixed(0)}px, ${(my + 44 + v * 110).toFixed(0)}px)`; });
    bubble.toggleAttribute('data-on', t - asked < 1.9);
  } });
  items.forEach((li, i) => { li.querySelector('button').onclick = () => { held = true; if (one) return; asked = now; found = i === music; const [x, y] = home(i); bubble.textContent = found ? 'All right. It was me.' : NOT[i % NOT.length]; bubble.style.left = `${x + TAB / 2}px`; bubble.style.top = `${y + 50}px`; tell(told, SAYS[+found]); items.forEach((n, k) => n.toggleAttribute('data-hot', k === i)); if (STILL) bubble.setAttribute('data-on', ''); }; });
  button.onclick = () => { held = true; be(!one); scene.redraw(); }; addEventListener('resize', () => { measure(); scene.redraw(); });
}
