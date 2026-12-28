// A doorman and a red rope. Behind the door is a server, and what agents want to do there comes up one after another. What is allowed walks
// straight in; what needs you waits at the rope until your phone says yes; what this server never allows goes home again.
import { mark } from '../markup.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, lerp, press, set, timeline } from '../scene.js';

const SERVERS = [{ name: 'shop-prod', ask: true, admin: 1 }, { name: 'shop-staging', ask: false, admin: 2 }], ADMIN = ['None', 'Ask each time', 'Preauthorized'];
/** The real rules: `read` is always allowed, `paid` and `always` always ask, `admin` needs administrator access. */
const WANTS = [
  { agent: 'claude', what: 'Read secret-redacted logs', read: true }, { agent: 'codex', what: 'Restart a crashed service' }, { agent: 'claude', what: 'Apply Machine setup (Docker, firewall)', admin: true },
  { agent: 'codex', what: 'Install OS updates', admin: true }, { agent: 'claude', what: 'Reboot the server', admin: true, always: true }, { agent: 'codex', what: 'Create a new cloud server', paid: true },
];
const TONE = { ok: 'Runs automatically', ask: 'Needs your approval', block: 'Blocked: no admin access' };
/** The one rule: what happens when an agent asks for `w` on server `s` with administrator access `a`, and why. */
export function decide(w, s, a) {
  const { name, ask } = SERVERS[s];
  if (w.paid) return ['ask', 'Paid servers always ask. Size, region, preset and the quoted price come first.'];
  if (w.read) return ['ok', 'Reading is always allowed. Tokens and database URLs are taken out before the agent sees a line.'];
  if (w.admin && !a) return ['block', `Without administrator access ${name} can’t do this. You get the exact command to run yourself.`];
  if (w.always) return ['ask', `A reboot is never automatic. Your phone asks before ${name} goes down.`];
  if (ask) return ['ask', w.admin ? 'You read every package and what could restart on your phone, then press Apply.' : `On ${name} every change asks first. Your phone shows what failed, and a Restart button.`];
  if (w.admin && a === 1) return ['ask', `${name} allows it, but administrator access asks each time: you type the password once, for this job.`];
  return ['ok', w.admin ? `It runs on ${name} now, and the full diff stays in its activity.` : `Restarts run directly on ${name}, with a note of who asked and why.`];
}
const EVERY = WANTS.flatMap((w) => SERVERS.flatMap((_, s) => ADMIN.map((_, a) => decide(w, s, a)[1])));
const PHONE = '<svg viewBox="0 0 96 170" aria-hidden="true"><rect width="96" height="170" rx="17" fill="#0e0f13"/><rect x="5" y="5" width="86" height="160" rx="13" fill="#f4efe6"/><rect x="34" y="11" width="28" height="7" rx="3.5" fill="#0e0f13"/></svg>';
const guest = (w) => `<svg viewBox="0 0 80 140" aria-hidden="true"><g class="dn__g"><path d="M32 100v32h8M48 100v32h8" stroke="#22242c" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none"/></g><path d="M20 106V72q0-26 20-26t20 26v34z" fill="${w.agent === 'claude' ? '#d9774f' : '#5d7fc4'}"/><circle cx="40" cy="26" r="24" fill="#fffaf0"/></svg>${mark(w.agent)}`;
const MAN = '<svg class="dn__m" viewBox="0 0 120 210" aria-hidden="true"><path d="M44 170v34h-9M76 170v34h9" stroke="#101116" stroke-width="15" stroke-linecap="round" stroke-linejoin="round" fill="none"/><path d="M16 176v-66q0-42 44-42t44 42v66z" fill="#1d2029"/><path d="M60 72l-15 0 15 34 15-34z" fill="#fffaf0"/><path d="M56 78h8l3 22-7 9-7-9z" fill="#d9412c"/><rect x="33" y="14" width="54" height="52" rx="14" fill="#fffaf0"/><path d="M54 13h12v14H54z" fill="#17181d"/><path d="M47 45q13 13 26 0" stroke="#17181d" stroke-width="5" stroke-linecap="round" fill="none"/><path class="dn__h" d="M96 106q18 14 26 34" stroke="#1d2029" stroke-width="17" stroke-linecap="round" fill="none"/></svg>';
const keys = (names, on, label) => `<div role="group" aria-label="${label}">${names.map((n, i) => `<button type="button" aria-pressed="${i === on}">${n}</button>`).join('')}</div>`, FIRST = decide(WANTS[1], 0, 1);

export const html = `<div class="dn"><div class="dn__v"><div class="dn__w" aria-hidden="true"><p class="dn__n">${SERVERS[0].name}</p><i></i></div>${MAN}<svg class="dn__r" viewBox="0 0 170 110" aria-hidden="true"><g fill="#f4c534"><path d="M8 20h8v84H8zM154 20h8v84h-8z"/><circle cx="12" cy="14" r="8"/><circle cx="158" cy="14" r="8"/><path d="M0 102h24v7H0zM146 102h24v7h-24z"/></g><path class="dn__o" d="M12 30Q85 100 158 30" stroke="#d9412c" stroke-width="12" stroke-linecap="round" fill="none"/></svg>
    ${WANTS.map((w, i) => `<div class="dn__p"${i === 1 ? ' data-now' : ''}>${guest(w)}<p>${w.what}</p></div>`).join('')}<div class="dn__f"><div>${PHONE}<b>${SERVERS[0].name}</b><button type="button" class="go">Allow</button></div></div><p class="dn__b" data-tone="${FIRST[0]}" aria-live="polite">${TONE[FIRST[0]]}</p></div>
  <p class="dn__a ed-reserve"><span>${FIRST[1]}</span>${reserveHTML([...EVERY].sort((a, b) => b.length - a.length).slice(0, 2))}</p><div class="dn__k">${keys(SERVERS.map((s) => s.name), 0, 'Server')}${keys(ADMIN, 1, 'Administrator access')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.dn'), view = el.querySelector('.dn__v'), people = [...el.querySelectorAll('.dn__p')], rope = el.querySelector('.dn__o'), hand = el.querySelector('.dn__h'), sign = el.querySelector('.dn__n'), phone = el.querySelector('.dn__f'), its = phone.querySelector('b'), allow = phone.querySelector('button'), verdict = el.querySelector('.dn__b'), why = el.querySelector('.dn__a > span'), [servers, admin] = [...el.querySelectorAll('.dn__k [role=group]')].map((g) => [...g.children]);
  let s = 0, access = SERVERS.map((x) => x.admin), at = 1, since = STILL ? 0 : -1.3, yes = 0, now = 0, tone, text, held = false, W = 0, wide = 0; const HERE = 1.3, measure = () => { W = view.clientWidth; wide = people[0].offsetWidth; }; measure(); addEventListener('resize', measure);
  const rule = () => { [tone, text] = decide(WANTS[at], s, access[s]); };
  const next = () => { at = (at + 1) % WANTS.length; since = now; yes = 0; rule(); };
  const show = (k) => {
    const small = W < 820, gate = W / 2 + (small ? -36 : -46), door = W / 2 + (small ? 104 : 190), asks = tone === 'ask', waits = asks ? (yes ? yes - since : Infinity) : HERE + 0.9, open = tone !== 'block' && k > waits, step = open ? ease((k - waits) / 1.5) : 0, told = k > HERE * 0.92;
    people.forEach((n, i) => {
      const line = (i - at + WANTS.length) % WANTS.length, gap = small ? 78 : 146; let x, a = 1;
      if (!line) { const come = ease(clamp(k / HERE)), out = tone === 'block' && k > waits ? ease((k - waits) / 1.7) : 0; x = lerp(gate - gap, gate, come) + (door - gate) * step - out * (W * 0.5); a = 1 - clamp((step - 0.86) / 0.14); n.dataset.go = come < 1 || (step > 0 && step < 1) || out ? '' : 'no'; n.toggleAttribute('data-home', out > 0); } else { x = gate - gap * line - (small ? 6 : 30) + gap * (1 - ease(clamp(k / HERE))) * 0; a = line > (small ? 2 : 4) ? 0 : 1; n.dataset.go = k < HERE * 0.7 ? '' : 'no'; n.toggleAttribute('data-home', false); const was = gate - gap * (line + 1) - (small ? 6 : 30); x = lerp(was, x, ease(clamp(k / HERE))); }
      n.toggleAttribute('data-now', !line); n.toggleAttribute('data-in', !line && step > 0.05); n.style.transform = `translateX(${(x - wide / 2).toFixed(1)}px)`; n.style.opacity = a.toFixed(2);
    });
    const up = open ? Math.min(1, (k - waits) * 4) * (1 - clamp((step - 0.9) * 10)) : 0; rope.setAttribute('d', `M12 30Q${lerp(85, 40, up)} ${lerp(100, 120, up)} ${lerp(158, 26, up)} ${lerp(30, 92, up)}`); hand.setAttribute('transform', `rotate(${(-28 * up).toFixed(1)} 96 106)`);
    verdict.toggleAttribute('data-on', told); verdict.dataset.tone = tone; set(verdict, open && asks ? 'You said yes' : TONE[tone]); set(why, text); phone.toggleAttribute('data-on', asks && told && !open); allow.inert = !(asks && told && !open); view.toggleAttribute('data-open', open);
    return tone === 'ok' ? waits + 1.7 : tone === 'block' ? waits + 2 : yes ? waits + 1.7 : Infinity;
  };
  const scene = timeline({ el, frame(t) { now = t; if (STILL) return void show(HERE + 0.5); const k = t - since, end = show(k); if (tone === 'ask' && !yes && !held && k > HERE + 2.6) yes = t; if (tone === 'ask' && !yes && held && k > 14) { held = false; } if (k > end) next(); } });
  const again = () => { rule(); since = STILL ? 0 : now - HERE * 0.6; yes = 0; set(sign, SERVERS[s].name); set(its, SERVERS[s].name); press(servers, s); press(admin, access[s]); scene.redraw(); };
  rule(); servers.forEach((b, i) => { b.onclick = () => { held = true; s = i; again(); }; }); admin.forEach((b, i) => { b.onclick = () => { held = true; access[s] = i; if (!WANTS[at].admin && !STILL) { at = 1; next(); } else if (!WANTS[at].admin) at = 3; again(); }; });
  allow.onclick = () => { held = true; if (STILL) return void next(), again(); yes = now; }; press(servers, s); press(admin, access[s]);
}
