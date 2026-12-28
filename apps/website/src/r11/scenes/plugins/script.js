// What the two walks in trips.js are made of, to read in peace: the question, the six turns with their numbers, and the script with its answer.
import { icon } from '../../engines/aui.js';
import { sign } from './parts.js';
import { ANSWER, CALLS, TOTAL, TRIPS } from './trips.js';

const ASK = 'Checkout errors spiked today. Which open PR likely caused them, is its CI green, and how many machines can take a repro?';
const SCRIPT = ['const issue = await mcp.sentry.search_issues(…)', 'const prs = await mcp.github.list_pull_requests(…)', '…', 'return { suspect, ci, machines }'];
const FOUND = [['Suspect', '#482 Retry checkout on 409'], ['CI', 'failing'], ['Machines free', '3']];
const WHERE = [['claude', 'Claude Code', 'Native'], ['codex', 'Codex', 'Native'], ['antigravity', 'Antigravity', 'happier tools run'], ['opencode', 'OpenCode', 'happier tools run'], ['cursor', 'Cursor', 'happier tools run']];

export const html = `<div class="cq"><p class="cq__q"><span>You ask</span>${ASK}</p>
  <div class="cq__2"><section><h3>Six trips</h3><ol>${TRIPS.map((t) => `<li>${t.of === 'Happier' ? `<i class="pl-m">${icon('server', 18)}</i>` : sign(t.of.toLowerCase(), 18)}<span>${t.what} <small>${t.of} · ${t.note}</small></span><em>+${t.kb} KB</em></li>`).join('')}</ol><p>Then the model reads all ${TOTAL} KB back, and answers.</p></section>
  <section><h3>One script</h3><pre><code>${SCRIPT.join('\n')}</code></pre><dl>${FOUND.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl><p>The script makes the same ${CALLS} calls on your machine: Sentry ×2, GitHub ×16, Happier ×1. Only ${ANSWER} KB comes back.</p></section></div>
  <p class="cq__n">Figures from this example; savings depend on the tools and how much they return.</p></div>`;
export const where = `<div class="cq__w"><p><b>Works with your agents.</b> Native for Claude Code and Codex: switch it on in Settings → Agents. Any agent with a shell runs the same scripts through <code>happier tools run</code>.</p><ul>${WHERE.map(([id, name, how]) => `<li>${sign(id, 20)}<span><b>${name}</b><small>${how}</small></span></li>`).join('')}</ul></div>`;
