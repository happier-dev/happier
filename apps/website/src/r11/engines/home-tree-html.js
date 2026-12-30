// The home tree's markup (#index on Home): what you bring on the left, Happier in the middle, what it does on the right.
// Pure, so every feature, link and logo is in the prerendered page; home-tree.js adds the lines, the mark and the light.
// Features come from ../featureTree.ts. The rows on the left are the site's own rosters, one logo once per row.
import { AGENT_ROSTER } from '../agentRoster';
import { FEATURE_TREE, TREE_HUES } from '../featureTree';
import { OWN_COMPUTERS, PROVIDERS as MACHINES } from './machine-providers.js';
import { INTEGRATION_GROUPS } from './integrations';
import { MARKS } from './marks-r11.js';
import { PROVIDERS as MODELS, SUBSCRIPTIONS } from './model-providers.js';
import { MORE_MARKS_URL, TREE_MARKS_URL, treeMark } from './tree-mark.js';
import { CHANNELS, CODE_HOSTS, DATABASES, DEPLOY_TARGETS, ERROR_SOURCES, MONITORING, TRACKERS } from './works-with.js';

const only = (list, ...ids) => list.filter((x) => ids.includes(x.id));
const row = (...lists) => lists.flat().filter((x, i, all) => x.mark && all.findIndex((y) => y.mark === x.mark) === i);

/** A glance at eight groups of /integrations, which each row opens under its own name; `feeds` are the verbs it lights up. */
export const WORKS_WITH = [
  { id: 'agents', feeds: ['lead'], items: row(AGENT_ROSTER) },
  { id: 'models', feeds: ['own'], items: row(MODELS, only(SUBSCRIPTIONS, 'gemini-account', 'xai', 'kimi-code')) },
  { id: 'computers', feeds: ['run'], items: row(OWN_COMPUTERS, MACHINES.filter((p) => p.where === 'server')) },
  { id: 'sandboxes', feeds: ['run'], items: row(MACHINES.filter((p) => p.where !== 'server')) },
  { id: 'chat', feeds: ['reach', 'share'], items: row(only(CHANNELS, 'slack', 'discord', 'telegram', 'email')) },
  { id: 'code', feeds: ['check'], items: row(CODE_HOSTS, TRACKERS, only(ERROR_SOURCES, 'sentry')) },
  { id: 'deploys', feeds: ['ship'], items: row(only(DEPLOY_TARGETS, 'vercel', 'cloudflare', 'railway', 'docker')) },
  { id: 'data', feeds: ['ship', 'watch'], items: row(DATABASES, only(ERROR_SOURCES, 'posthog'), only(MONITORING, 'opentelemetry')) },
].map((w) => ({ ...w, name: INTEGRATION_GROUPS.find((g) => g.id === w.id).name, href: `/integrations#${w.id}` }));

/** The sprite tree-mark.js points into, written by scripts/generate-tree-marks.mjs. */
const treeIds = [...new Set(WORKS_WITH.flatMap((w) => w.items.map((x) => x.mark)))].filter((id) => !MARKS[id].src).sort();
export const treeMarksSVG = () => sheet(treeIds);
/** The logos of /integrations that Home doesn't show, as a second sheet, so Home stays as light as it is. */
const moreIds = [...new Set(INTEGRATION_GROUPS.flatMap((g) => g.items.map((x) => x.mark)))].filter((id) => id && !MARKS[id].src && !treeIds.includes(id)).sort();
export const moreMarksSVG = () => sheet(moreIds);
/** Where the logo of an integration is, or undefined when it has none that can be drawn from a sheet. */
export const markURL = (id) => (treeIds.includes(id) ? `${TREE_MARKS_URL}#${id}` : moreIds.includes(id) ? `${MORE_MARKS_URL}#${id}` : undefined);
function sheet(ids) {
  return `<svg xmlns="http://www.w3.org/2000/svg">\n${ids.map((id) => `<symbol id="${id}" viewBox="${MARKS[id].viewBox}">${MARKS[id].markup}</symbol>`).join('\n')}\n</svg>\n`;
}

const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const mark = ({ mark: id, name }) => {
  const m = MARKS[id];
  return `<span class="tr-mk" title="${esc(name)}">${m.src ? `<i style="--m:url(${m.src})"></i>` : treeMark(id)}</span>`;
};
// The line of a feature, and the names in a row, are read with the link and shown beside the heading while it is lit.
const line = (text) => `<span class="tr-line">${esc(text)}</span>`;

const worksWithHTML = (w) => `<li><a class="tr-row" href="${w.href}" data-row="${w.id}" data-feeds="${w.feeds.join(' ')}"><span class="tr-row__n">${esc(w.name)}</span>${line(w.items.map((x) => x.name).join(', '))}<span class="tr-row__m">${w.items.map(mark).join('')}</span></a></li>`;
const verbHTML = (v) => `<section class="tr-verb" data-verb="${v.id}" data-say="${esc(v.say)}" style="--h:${TREE_HUES[v.hue][0]};--hl:${TREE_HUES[v.hue][1]}" aria-labelledby="tree-${v.id}">
    <h3 id="tree-${v.id}"><span>${esc(v.verb)}</span></h3>
    <ul>${v.items.map((f) => `<li><a class="tr-nd${f.lead ? ' tr-nd--lead' : ''}" href="${f.href}"><canvas data-tree-icon="${f.icon}" width="23" height="23" aria-hidden="true"></canvas><span class="tr-nd__n">${esc(f.name)}</span>${line(f.line)}</a></li>`).join('')}</ul>
  </section>`;

export const homeTreeHTML = () => `<nav class="tr" data-tree aria-labelledby="index-h">
  <canvas class="tr__bg" aria-hidden="true"></canvas>
  <div class="tr__say" data-quiet>
    <h2 class="h2" id="index-h">What Happier does, <span class="soft">at a glance.</span></h2>
    <div class="tr__rd"><p class="tr__k" data-tree-name>One app for all of it</p><p class="tr__l" data-tree-line>Bring the agents, computers and tools you already use.</p></div>
    <div class="tr__with"><h3>Works with</h3><ul>${WORKS_WITH.map(worksWithHTML).join('')}</ul></div>
  </div>
  <div class="tr__verbs" data-quiet>${FEATURE_TREE.map(verbHTML).join('')}</div>
</nav>`;
