// Team Sessions, the app's own list: shared work, who is responsible, and the Discussion beside one of them.
import * as A from '../../engines/aui.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
/* ── Team visibility (#team-sessions): the Team Sessions route lists shared work the viewer may open, with who is
   responsible and each person's level (apps/ui app/(app)/teams/[teamId]/sessions.tsx). Opening the first row shows its
   Session Discussion's decision. Both views share one grid cell, so opening one never resizes the card. ─────────── */
const TTS_ROWS = [
  { g: 'm:claude', title: 'Fix checkout retries', sub: 'Responsible: Jules Chen · Can steer', meta: 'Running', open: true },
  { g: 'm:codex', title: 'Audit Stripe webhooks', sub: 'Responsible: Priya Nair · Can view', meta: 'Running' },
  { g: 'm:claude', title: 'Release 2.4 notes', sub: 'Responsible: Maya Park · Can view', meta: 'Idle' },
];
export function teamSessionsHTML() {
  const rows = TTS_ROWS.map((r) => (r.open
    ? `<li class="aui-row tts__row"><button type="button" class="tts__hit" data-tts-open aria-expanded="false" aria-controls="tts-disc" aria-label="Open the Discussion beside ${esc(r.title)}"></button><span class="aui-row__g">${A.mark(r.g.slice(2), 18)}</span><span class="aui-row__t"><b>${esc(r.title)}</b><small>${esc(r.sub)}</small></span><span class="aui-row__meta">${esc(r.meta)}</span><span class="tts__disc">${A.icon('chat', 14)}Discussion</span><span class="aui-row__chev">${A.icon('chevR', 14)}</span></li>`
    : A.row({ g: r.g, title: esc(r.title), sub: esc(r.sub), meta: esc(r.meta) }))).join('');
  const list = A.sheet('Team sessions', 'Northstar Studio · shared work you can open', A.group({ title: 'Active now', rows: [rows] }));
  const disc = A.sheet('Fix checkout retries', 'Session Discussion · Jules, Priya and Claude Code', `
    ${A.group({ title: 'Decided here', rows: [
      A.row({ g: 'check', title: 'Keep retry backoff at 30s', sub: 'Agreed by Jules Chen and Priya Nair' }),
      A.row({ g: 'm:claude', title: 'Claude Code', sub: 'The backoff test passes at 30s on staging.', meta: '10:42' }),
    ] })}
    <div class="aui-acts"><button type="button" class="aui-btn aui-btn--text" data-tts-back>Back to Team sessions</button></div>`);
  return `<div class="tts" data-tts>
    <div class="ed-plate tts__stage" data-palette="sand" data-disc="0.42,0.22,1.05"><canvas class="art" aria-hidden="true"></canvas>
      <div class="tts__cell"><div class="tts__view" data-tts-list>${list}</div><div class="tts__view" id="tts-disc" data-tts-disc inert>${disc}</div></div>
    </div>
    <p class="tts__more"><span>Shared work only: private sessions never appear here.</span><a class="ed-quiet" href="/features/discussions">See Discussions <span class="arrow" aria-hidden="true">→</span></a></p>
  </div>`;
}
export function mountTeamSessions(sec) {
  const root = sec.querySelector('[data-tts]');
  if (!root) return;
  const open = root.querySelector('[data-tts-open]');
  const back = root.querySelector('[data-tts-back]');
  const list = root.querySelector('[data-tts-list]');
  const disc = root.querySelector('[data-tts-disc]');
  const show = (on) => {
    root.toggleAttribute('data-open', on);
    open.setAttribute('aria-expanded', String(on));
    disc.inert = !on;
    list.inert = on;
    (on ? back : open).focus({ preventScroll: true });
  };
  open.addEventListener('click', () => show(true));
  back.addEventListener('click', () => show(false));
}

