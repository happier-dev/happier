// The Project itself, with nobody at work in it: its code, what changed, and a terminal in the folder, all on the server. The parts are the
// app's own (engines/aui.js) and the example is the one in the screenshots. Press a tab, or watch them take turns.
import { btn, icon } from '../../engines/aui.js';
import { STILL, clamp, press, timeline } from '../scene.js';

const ROWS = [['folder', 'cmd', 'feat(api): add /v2/orders endpoint', '2 h'], ['folder', 'internal', 'fix(auth): refresh tokens before they expire', '18 min'], ['folder', 'migrations', 'feat(db): orders.v2 columns', '2 h'], ['book', 'go.mod', 'chore: bump pgx to v5.7', '4 days'], ['book', 'Makefile', 'chore: add make seed', 'last week']];
const SHELL = ['$ make test', 'ok   api/internal/auth   0.84s', 'ok   api/cmd/api         1.12s', '$'];
const TABS = ['Code', 'Changes', 'Search', 'Terminal'];
const PANES = [
  `<ul class="rpf__r">${ROWS.map(([g, name, msg, when]) => `<li>${icon(g, 17)}<b>${name}</b><span>${msg}</span><small>${when}</small></li>`).join('')}</ul>`,
  '<div class="rpf__d"><p><b>internal/auth/refresh.go</b><small>+9 −4</small></p><ol><li><small>41</small><code>func (c *Client) Token(ctx context.Context) string {</code></li><li class="is-del"><small>42</small><code>  if c.clock.Now().Before(c.expiry) {</code></li><li class="is-add"><small>42</small><code>  if c.clock.Now().Add(refreshSkew).Before(c.expiry) {</code></li><li><small>43</small><code>    return c.token</code></li><li><small>44</small><code>  }</code></li></ol></div>',
  `<div class="rpf__d rpf__q"><p>${icon('search', 16)}<b>refreshSkew</b><small>3 matches in 2 files</small></p><ol><li><small>42</small><code>  if c.clock.Now().Add(<mark>refreshSkew</mark>).Before(c.expiry) {</code></li><li><small>48</small><code>const <mark>refreshSkew</mark> = 5 * time.Second</code></li><li><small>17</small><code>  clk.Advance(29*time.Second + <mark>refreshSkew</mark>)</code></li></ol></div>`,
  `<div class="rpf__s"><p>Terminal · api-dev:~/api</p><pre>${SHELL.map((l) => `<span>${l}</span>`).join('')}</pre></div>`,
];
export const html = `<div class="rpf"><figure class="aui" aria-label="The api Project on api-dev, reached through studio-mac, with no session running">
    <div class="rpf__h"><p><b>api</b><small>api-dev · via studio-mac</small><small class="rpf__b">${icon('branch', 14)}main</small></p><div role="group" aria-label="What you look at">${TABS.map((t, i) => `<button type="button" aria-pressed="${!i}">${t}</button>`).join('')}</div>${btn('New session', 'primary')}</div>
    <div class="rpf__p">${PANES.map((p, i) => `<div${i ? '' : ' data-on'}>${p}</div>`).join('')}</div>
    <p class="rpf__f"><i></i>No session running. Files, Git, search and the Terminal work anyway.</p></figure></div>`;

const STAY = 3;
export function mount(host) {
  const el = host.querySelector('.rpf'), tabs = [...el.querySelectorAll('.rpf__h button')], panes = [...el.querySelectorAll('.rpf__p > div')], lines = [...el.querySelectorAll('.rpf__s span')];
  let at = 0, held = false, since = 0;
  const show = (i, now) => { at = i; since = now; press(tabs, i); panes.forEach((p, n) => { p.toggleAttribute('data-on', n === i); p.inert = n !== i; }); };
  const scene = timeline({ el, frame(t) { if (!STILL && !held && t - since > STAY + (at === 3 ? 1.2 : 0)) show((at + 1) % 4, t); const u = STILL ? 9 : t - since; lines.forEach((l, i) => { l.style.opacity = clamp((u - [0.2, 1, 1.4, 1.9][i]) / 0.12); }); } });
  tabs.forEach((b, i) => { b.onclick = () => { held = true; show(i, scene.t); scene.redraw(); }; }); show(0, -2.4); // the first change of tab comes soon after you arrive
}
