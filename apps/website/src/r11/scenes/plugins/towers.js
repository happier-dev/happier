// Happier taken apart: every wooden block is one of its built-in plugins, ten small towers across the screen. Pull one out and the
// tower shakes, and stands. Then put your own on top: it is cut from the same wood.
import { STILL, hash, timeline } from '../scene.js';
import { line, sign, speak } from './parts.js';

/** One entry for each bundled plugin (packages/plugins), as [name, logo]. A tower without a name belongs to the one before it. */
const GROUPS = () => [
  { name: 'Coding agents', towers: [
    [['Claude', 'claude'], ['Codex', 'codex'], ['Cursor', 'cursor'], ['OpenCode', 'opencode'], ['Antigravity', 'antigravity'], ['Copilot', 'copilot'], ['Grok', 'grok'], ['Qwen Code', 'qwen'], ['Kimi', 'kimi'], ['Kiro', 'kiro'], ['Kilo', 'kilo']],
    [['Pi', 'pi'], ['Oh My Pi', 'ohMyPi'], ['Devin', 'devin'], ['Factory Droid', 'droid'], ['CodeBuddy', 'codebuddy'], ['Auggie', 'auggie'], ['Muse', 'muse'], ['Custom ACP', 'custom-acp'], ['FX', 'fx']] ] },
  { name: 'Models and voice', towers: [
    [['OpenAI', 'openai'], ['DeepSeek', 'deepseek'], ['Ollama', 'ollama'], ['OpenRouter', 'openrouter'], ['MiniMax', 'minimax'], ['Z.AI', 'zai'], ['LM Studio', 'lmstudio'], ['CLIProxyAPI', 'cliproxyapi'], ['Vercel AI Gateway', 'vercel'], ['Cloudflare AI Gateway', 'cloudflare'], ['xAI', 'grok'], ['Any endpoint', 'i:link']] ] },
  { name: 'Machines', towers: [
    [['Hetzner', 'hetzner'], ['DigitalOcean', 'digitalocean'], ['Fly', 'fly'], ['SSH', 'ssh'], ['Docker', 'docker'], ['E2B', 'e2b'], ['Daytona', 'daytona'], ['Modal', 'modal'], ['Coder', 'coder'], ['Vercel Sandbox', 'vercel'], ['Railway', 'railway'], ['Lima', 'lima']],
    [['Lume', 'lume'], ['Cua', 'i:monitor'], ['Boat', 'i:globe'], ['Crabbox', 'crabbox'], ['Agent37', 'agent37'], ['Freestyle', 'freestyle'], ['Maritime', 'maritime'], ['Superserve', 'superserve'], ['Upstash Box', 'upstash'], ['Dev containers', 'docker'], ['Server recipes', 'linux'], ['Services', 'i:server']] ] },
  { name: 'Deploys and data', towers: [
    [['Vercel', 'vercel'], ['Cloudflare', 'cloudflare'], ['Railway deploys', 'railway'], ['Supabase', 'supabase'], ['Neon', 'i:table'], ['Route 53', 'route53'], ['Railway databases', 'railway'], ['App templates', 'i:box'], ['Database Workbench', 'postgres'], ['Backups', 's3']] ] },
  { name: 'Code and reviews', towers: [
    [['GitHub', 'github'], ['GitLab', 'gitlab'], ['Bitbucket', 'bitbucket'], ['Azure DevOps', 'azure'], ['Git', 'git'], ['Sapling', 'sapling'], ['CodeRabbit', 'coderabbit'], ['DeepSec', 'deepsec'], ['RoboRev', 'roborev'], ['Clawpatch', 'clawpatch'], ['TypeScript', 'typescript'], ['Markdown', 'markdown'], ['HTML and CSS', 'html']] ] },
  { name: 'Your team', towers: [
    [['Slack', 'slack'], ['Discord', 'discord'], ['Telegram', 'telegram'], ['Email', 'email'], ['Linear', 'linear'], ['Jira', 'jira'], ['Sentry', 'sentry'], ['PostHog', 'posthog'], ['Notifications', 'ntfy'], ['PRs and Issues', 'github'], ['Channels', 'i:chat']] ] },
  { name: 'And the rest', towers: [
    [['1Password', 'onepassword'], ['Infisical', 'i:key'], ['Vault', 'vault'], ['Telemetry', 'opentelemetry'], ['Design', 'i:pencil'], ['Social', 'i:send'], ['Search data', 'i:search'], ['DataForSEO', 'i:chart'], ['KLIPY', 'i:image'], ['ElevenLabs', 'elevenlabs']],
    [['Google voices', 'i:activity'], ['OpenAI voices', 'openai'], ['Bot templates', 'i:copy'], ['Document previews', 'i:eye'], ['Analytics', 'i:chart'], ['Inspector', 'i:sliders'], ['App context', 'i:layers']] ] },
];
const WOOD = ['#dcb27a', '#d2a468', '#e5bf8b', '#caa06a'];
/** Three ends, then one long side, as such towers are built. */
const layers = (list) => { const out = []; for (let i = 0; i < list.length;) { const n = out.length % 2 ? 1 : Math.min(3, list.length - i); out.push(list.slice(i, i + n)); i += n; } return out; };
const OUT = (name) => `<b>${name} is out.</b> Everything else keeps standing.`, BACK = (name) => `<b>${name} is back.</b> Turn any of them on or off for an account, a machine or a project.`, YOURS = '<b>Yours fits too.</b> It stands on the same SDK as all the others.';
/** The block that is out when nothing moves yet. */
const FIRST = 'Jira';

export function html(count) {
  const groups = GROUPS(), names = groups.flatMap((g) => g.towers.flat()); let n = 0;
  // The page says how many there are; a new plugin without a name here is a plain block until it gets one.
  for (let i = names.length; i < count; i++) groups.at(-1).towers.at(-1).push(['One more plugin', 'i:box']);
  const block = ([name, id], alone) => { const at = n++; return `<button type="button" aria-pressed="${name !== FIRST}" aria-label="${name}" tabindex="${at ? -1 : 0}" style="--b:${WOOD[Math.floor(hash(at, 3) * 4)]};--ox:${alone ? '24%' : at % 2 ? '10px' : '-10px'}">${sign(id, 18)}${alone ? `<span>${name}</span>` : ''}</button>`; };
  const tower = (list, y) => `<div class="tw__t">${layers(list).map((l) => `<div style="--n:${l.length}">${l.map((b) => block(b, l.length === 1)).join('')}</div>`).join('')}${y ? '<i class="tw__y">Yours</i>' : ''}</div>`;
  return `<div class="tw"><div class="tw__r">${groups.map((g, i) => `<div class="tw__g"><div class="tw__2">${g.towers.map((t) => tower(t, i === 3)).join('')}</div><p>${g.name}</p></div>`).join('')}</div>
  <div class="tw__f"><button type="button" class="pl-b">Put yours on top</button>${line([OUT('Cloudflare AI Gateway'), OUT(FIRST), BACK('Cloudflare AI Gateway'), YOURS], 1)}</div></div>`;
}

export function mount(host) {
  const el = host.querySelector('.tw'), blocks = [...el.querySelectorAll('.tw__t button')], says = el.querySelector('.pl-s span'), yours = el.querySelector('.tw__y'), add = el.querySelector('.pl-b');
  // On a phone the towers run on past the screen: throw them along.
  const row = el.querySelector('.tw__r');
  let held = false, step = 0, turn = 0;
  const shake = (node) => { const t = node.closest('.tw__t'); delete t.dataset.shake; void t.offsetWidth; t.dataset.shake = ''; };
  const pull = (b) => { const out = b.getAttribute('aria-pressed') === 'true'; b.setAttribute('aria-pressed', String(!out)); shake(b); speak(says, (out ? OUT : BACK)(b.getAttribute('aria-label')), held); };
  const put = () => { const on = 'on' in yours.dataset; if (on) delete yours.dataset.on; void yours.offsetWidth; yours.dataset.on = ''; speak(says, YOURS, held); setTimeout(() => shake(yours), STILL ? 0 : 640); const far = yours.closest('.tw__g'); if (row.scrollWidth > row.clientWidth) row.scrollTo({ left: far.offsetLeft + far.offsetWidth / 2 - row.clientWidth / 2, behavior: STILL ? 'auto' : 'smooth' }); };
  add.onclick = () => { held = true; put(); };
  // One stop for the Tab key; the arrows walk over the blocks.
  blocks.forEach((b, i) => { b.onclick = () => { held = true; pull(b); }; b.onkeydown = (e) => { const d = { ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, ArrowUp: 1 }[e.key]; if (!d) return; e.preventDefault(); const next = blocks[(i + d + blocks.length) % blocks.length]; b.tabIndex = -1; next.tabIndex = 0; next.focus({ preventScroll: true }); }; });
  timeline({ el, frame(t) {
    if (STILL || held) return;
    const n = Math.floor((t + 2.2) / 2.6); if (n === step) return; step = n;
    const out = blocks.find((b) => b.getAttribute('aria-pressed') === 'false');
    if (out) pull(out); else if (++turn % 4 === 0 && row.scrollWidth <= row.clientWidth) put(); else { const seen = blocks.filter((b) => { const r = b.getBoundingClientRect(); return r.left > 0 && r.right < innerWidth; }); pull(seen[Math.floor(hash(turn, 12) * seen.length)]); }
  } });
}
