// What /use-cases/terminal-first proves a step with where no capture exists: Claude Code's own prompt after happier claude, a question on the lock
// screen, a script, and a key for one workflow. Claude Code's lines are its own (home/scenes/terminal.js has the recording).
import { btn, group, notice, row, toggle } from '../engines/aui.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const fig = (label, body) => `<div class="aui aui--sheet" role="img" aria-label="${esc(label)}"><div class="aui-body" aria-hidden="true">${body}</div></div>`;
/** A terminal is dark in both themes, as most are. */
const term = (label, title, lines) => `<div role="img" aria-label="${esc(label)}" style="background:#161514;color:#e9e4da;font:500 13px/1.66 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;height:100%;box-sizing:border-box;border-radius:14px;overflow:hidden"><div aria-hidden="true"><div style="display:flex;align-items:center;gap:7px;padding:11px 16px;color:#a59f94;font-size:12.5px;border-bottom:1px solid #2b2926">${['#ff5f57', '#febc2e', '#28c840'].map((c) => `<i style="width:11px;height:11px;border-radius:50%;background:${c}"></i>`).join('')}<span style="margin:0 auto;padding-right:54px">${title}</span></div><pre style="margin:0;padding:15px 18px 17px;font:inherit;white-space:pre-wrap">${lines.join('\n')}</pre></div></div>`;
const dim = (s) => `<span style="color:#a59f94">${s}</span>`, warm = (s) => `<span style="color:#e58a63">${s}</span>`, green = (s) => `<span style="color:#7fc48f">${s}</span>`;

const START = term('In a terminal: happier claude. Under it Claude Code’s own screen: a question about cake photos, one file changed, nine tests passed.', '~/shop', [
  `${dim('~/shop $')} <b>happier claude</b>`, '',
  `${warm('✻')} <b>Claude Code</b>  ${dim('~/shop')}`, '',
  `${dim('❯')} the cake photos load too slowly`,
  `${green('⏺')} <b>Update</b>(src/CakePhotos.tsx)`, dim('  ⎿  Added 4 lines, removed 1 line'),
  `${green('⏺')} <b>Bash</b>(pnpm test photos)`, dim('  ⎿  9 passed'),
]);
const ASK = fig('On the lock screen: Claude wants to run pnpm test photos. Slow cake photos, on studio-mac. Deny or Allow once.', notice({ title: 'Claude wants to run pnpm test photos', text: 'Slow cake photos · studio-mac', acts: `${btn('Deny')}${btn('Allow once', 'primary')}` }));
const ATTACH = term('happier attach in a terminal: a list of the sessions that are still running on this computer. Slow cake photos, Claude Code, is chosen.', '~/shop', [
  `${dim('~/shop $')} <b>happier attach</b>`, dim('Sessions on this computer'),
  `${warm('❯')} <b>Slow cake photos</b>   ${dim('Claude Code')}`, `  Faster search      ${dim('Codex')}`, `  Gift cards         ${dim('OpenCode')}`, '',
  `${green('✓')} Attached. Nothing restarted.`,
]);
const SCRIPT = term('A script, nightly.sh: start a session, wait for it, keep its history as a file.', 'nightly.sh', [
  dim('# Start it, and keep its id'),
  'ID=$(happier spawn "Fix the tests" \\', '  --json | jq -er \'.data.session.id\')', '',
  dim('# Wait, then keep the answer'),
  'happier wait "$ID" --timeout 600', 'happier history "$ID" &gt; night.txt',
]);
const KEY = fig('An API key called Nightly from CI: it can start one workflow, Nightly check, on one computer, build-01. It can’t answer approvals. Revoke token: its next request is refused.', group({ title: 'Nightly from CI', rows: [
  row({ g: 'workflow', title: 'Start one workflow', sub: 'Nightly check' }), row({ g: 'server', title: 'On one computer', sub: 'build-01' }),
  row({ g: 'lock', title: 'Answer approvals', sub: 'They wait for you', right: toggle(false) }), row({ title: 'Revoke token', sub: 'Its next request is refused', right: btn('Revoke') }),
] }));

export default { 'term/start': START, 'term/ask': ASK, 'term/attach': ATTACH, 'term/script': SCRIPT, 'term/key': KEY };
