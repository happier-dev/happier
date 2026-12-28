// A server's ports as doors in a wall as wide as the screen, almost all of them open. Every fix closes some, and the whole wall takes
// the colour of the grade, from F to A.
import { STILL, hash, set, timeline } from '../scene.js';

/** The real checks and how much each one weighs in the grade; `doors` are the ports a fix closes. */
const CHECKS = [
  { id: 'ssh', weight: 4, bad: 'Root can sign in over SSH, with a password', good: 'Root can’t sign in over SSH. Keys only', doors: [22] },
  { id: 'private', weight: 4, bad: 'A database is open to anyone', good: 'No private service is open to anyone', doors: [5432, 3306, 6379, 27017] },
  { id: 'firewall', weight: 2, bad: 'No firewall', good: 'Firewall in place. Only 22, 80 and 443 open', doors: [] },
  { id: 'agents', weight: 2, bad: 'Agents share the administrator’s rights', good: 'Agents run isolated', doors: [] },
  { id: 'updates', weight: 2, bad: 'Security updates are waiting', good: 'Up to date', doors: [] },
  { id: 'restart', weight: 1, bad: 'Needs a restart to finish updating', good: 'No restart waiting', doors: [] },
];
const GRADES = ['A', 'B', 'C', 'D', 'F'], KEPT = [22, 80, 443], ROW = 8, FIRST = 2.6, EVERY = 1.25;
const LEFT = [21, 22, 23, 25, 53, 80, 110, 111, 139, 443, 445, 631, 1433, 2049, 2375, 3000, 3001, 3306, 3389, 4000, 4200, 5000, 5173, 5432], RIGHT = [5601, 5672, 5900, 5984, 6379, 6443, 7000, 7700, 8000, 8080, 8081, 8086, 8123, 8443, 8888, 9000, 9090, 9092, 9200, 9418, 11211, 15672, 25565, 27017];
const gradeOf = (fixed) => GRADES[Math.min(4, CHECKS.reduce((sum, c) => sum + (fixed.has(c.id) ? 0 : c.weight), 0))];
const countOf = (fixed) => { const n = CHECKS.length - fixed.size; return n ? `${n} ${n === 1 ? 'thing' : 'things'} to fix` : 'Nothing left to fix'; };
const wall = (ports, side) => `<ul class="dr__w dr__w--${side}">${ports.map((port, i) => `<li data-port="${port}"${KEPT.includes(port) ? ` data-kept${port === 22 ? ' data-locked' : ''}` : ' data-shut'} style="--i:${side === 'l' ? ROW - 1 - (i % ROW) : i % ROW};--a:${(-52 - hash(port, 2) * 26).toFixed(0)}deg"><i></i><span>${port}</span></li>`).join('')}</ul>`;

export const html = `<div class="dr" data-g="A"><div class="dr__f" aria-hidden="true">${wall(LEFT, 'l')}<span></span>${wall(RIGHT, 'r')}</div>
  <div class="dr__g"><p class="dr__a"><span class="dr__v">Security grade </span><b>A</b></p><p class="dr__n" aria-live="polite">Nothing left to fix</p><button type="button">Secure it</button></div>
  <ul class="dr__l" aria-label="Security checks">${CHECKS.map((c) => `<li><button type="button" data-ok aria-pressed="true"><i></i><span>${c.good}</span></button></li>`).join('')}</ul></div>`;

export function mount(host) {
  const el = host.querySelector('.dr'), letter = el.querySelector('.dr__a b'), count = el.querySelector('.dr__n'), all = el.querySelector('.dr__g button'), rows = [...el.querySelectorAll('.dr__l button')], doors = [...el.querySelectorAll('[data-port]')], fixed = new Set(STILL ? CHECKS.map((c) => c.id) : []); let held = false, busy = 0, closed = 0, done = 0;
  const show = () => {
    const grade = gradeOf(fixed); set(letter, grade); host.dataset.g = el.dataset.g = grade; set(count, countOf(fixed)); set(all, fixed.size === CHECKS.length ? 'Start over' : busy ? 'Securing…' : 'Secure it');
    CHECKS.forEach((c, i) => { const ok = fixed.has(c.id); rows[i].toggleAttribute('data-ok', ok); rows[i].setAttribute('aria-pressed', String(ok)); set(rows[i].lastElementChild, ok ? c.good : c.bad); });
    doors.forEach((d) => { const port = +d.dataset.port, own = CHECKS.find((c) => c.doors.includes(port)); if (d.hasAttribute('data-kept')) { if (port === 22) d.toggleAttribute('data-locked', fixed.has('ssh')); } else d.toggleAttribute('data-shut', fixed.has(own ? own.id : 'firewall')); });
  };
  show();
  const scene = timeline({ el, still: 0, frame(t) {
    if (STILL) return; if (!held && !busy && fixed.size === 0 && t > FIRST) busy = t;
    if (busy) { const due = Math.min(CHECKS.length, 1 + Math.floor((t - busy) / EVERY)), next = CHECKS.find((c) => !fixed.has(c.id)); if (due > closed && next) { closed += 1; fixed.add(next.id); if (fixed.size === CHECKS.length) { busy = 0; done = t; } show(); } }
    else if (!held && done && t > done + 9) { fixed.clear(); done = 0; closed = 0; scene.t = 0; show(); }
  } });
  all.onclick = () => { if (busy) return; held = true; closed = 0; if (fixed.size === CHECKS.length) fixed.clear(); else if (STILL) CHECKS.forEach((c) => fixed.add(c.id)); else busy = scene.t; show(); };
  rows.forEach((row, i) => { row.onclick = () => { held = true; busy = 0; if (!fixed.delete(CHECKS[i].id)) fixed.add(CHECKS[i].id); show(); }; });
}
