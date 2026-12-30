// Home's scenes as HTML, in the order they are read. Everything a scene says is here at build time, for search engines, for a
// page without JavaScript and for reduced motion; mount.js adds what moves when a scene comes near.
import { ALPHA_MODE } from '../engines/alpha-shim.js';
import { homeTreeHTML } from '../engines/home-tree-html.js';
import { FEATURE_GROUPS } from '../navigation';
import { faqHTML } from './faq';
import { html as app } from './scenes/app.js';
import { html as boards } from './scenes/boards.js';
import { html as bots } from './scenes/bots.js';
import { html as design } from './scenes/design.js';
import { html as factory } from './scenes/factory.js';
import { html as laptop } from './scenes/laptop.js';
import { html as needs } from './scenes/needs.js';
import { html as own } from './scenes/own.js';
import { html as phone } from './scenes/phone.js';
import { html as plans } from './scenes/plans.js';
import { html as privacy } from './scenes/privacy.js';
import { html as reviews } from './scenes/reviews.js';
import { html as ship } from './scenes/ship.js';
import { html as slack } from './scenes/slack.js';
import { html as start } from './scenes/start.js';
import { html as swarm } from './scenes/swarm.js';
import { html as switchAgent } from './scenes/switch.js';
import { html as team } from './scenes/team.js';
import { html as voice } from './scenes/voice.js';
import { html as workflow } from './scenes/workflow.js';
import { html as goal } from './scenes/goal.js';
import { html as steer } from './scenes/steer.js';
import { html as terminal } from './scenes/terminal.js';
import { html as notch } from './scenes/notch.js';
import { html as assistant } from './scenes/assistant.js';
import { html as point } from './scenes/point.js';
import { html as documents } from './scenes/documents.js';
import { html as database } from './scenes/database.js';
import { html as testing } from './scenes/testing.js';
import { html as sandbox } from './scenes/sandbox.js';
import { html as approvals } from './scenes/approvals.js';
import { html as undo } from './scenes/undo.js';
import { html as tellMeWhen } from './scenes/tell-me-when.js';
import { html as visitors } from './scenes/visitors.js';
import { html as repeat } from './scenes/repeat.js';
import { html as memory } from './scenes/memory.js';
import { html as people } from './scenes/people.js';
import { html as oldComputers } from './scenes/old-computers.js';

const PAGES = FEATURE_GROUPS.flatMap((g) => g.items), ARROW = '<span aria-hidden="true">→</span>';
const feature = (slug, at = '') => { const page = PAGES.find((p) => p.slug === slug); return `<a href="${page.href}${at && `#${at}`}">More on ${page.label} ${ARROW}</a>`; };
const link = (href, text) => `<a href="${href}">${text} ${ARROW}</a>`;

/** Each scene's name (its module), the page behind its one quiet link, and its id. The ids are the ones the sections before
 *  these scenes had, wherever a scene took a section's place, so a link somebody saved still lands on the same subject; `was` holds the ids of parts that went into it.
 *  The order: two scenes with a strong ground of their own never touch, and neither do two in which something breaks. */
const SCENES = [
  { name: 'swarm', id: 'together', html: swarm, more: feature('agent-swarms') },
  { name: 'needs', id: 'room', html: needs, more: feature('decisions') },
  { name: 'workflow', id: 'workflow', html: workflow, more: feature('workflows') },
  { name: 'goal', id: 'goal', html: goal, more: feature('goals') },
  { name: 'steer', id: 'steer', html: steer, more: feature('sessions') },
  { name: 'map', id: 'index', was: ['toolbox'] },
  { name: 'laptop', id: 'setup', was: ['run-anywhere'], html: laptop, more: feature('machines') },
  { name: 'notch', id: 'notch', html: notch, more: feature('desktop') },
  { name: 'phone', id: 'everywhere', html: phone, more: feature('mobile') },
  { name: 'terminal', id: 'terminal', html: terminal, more: feature('terminal') },
  { name: 'switch', id: 'switch', html: switchAgent, more: feature('agents') },
  { name: 'voice', id: 'voice', html: voice, more: feature('voice-control') },
  { name: 'assistant', id: 'assistant', html: assistant, more: feature('connect-your-assistant') },
  { name: 'factory', id: 'production', html: factory, more: link('/features/software-factory', 'More on the software factory') },
  { name: 'point', id: 'point', html: point, more: feature('browser') },
  { name: 'design', id: 'design', html: design, more: feature('design') },
  { name: 'documents', id: 'documents', html: documents, more: feature('office-files') },
  { name: 'testing', id: 'testing', html: testing, more: feature('app-testing') },
  { name: 'database', id: 'database', html: database, more: feature('databases') },
  { name: 'reviews', id: 'reviews', html: reviews, more: feature('reviews') },
  { name: 'sandbox', id: 'sandbox', html: sandbox, more: feature('machines', 'isolation') },
  { name: 'ship', id: 'ship', html: ship, more: feature('deployments') },
  { name: 'undo', id: 'undo', html: undo, more: feature('agents', 'undo-more') },
  { name: 'approvals', id: 'approvals', html: approvals, more: feature('actions', 'approvals') },
  { name: 'tell-me-when', id: 'tell-me-when', html: tellMeWhen, more: feature('tell-me-when') },
  { name: 'visitors', id: 'visitors', html: visitors, more: feature('ab-testing') },
  { name: 'bots', id: 'bots', html: bots, more: feature('bots') },
  { name: 'repeat', id: 'repeat', html: repeat, more: feature('workflows') },
  { name: 'memory', id: 'memory', html: memory, more: feature('search') },
  { name: 'team', id: 'team', html: team, more: `${feature('teams')} ${link('/enterprise', 'For companies')}` },
  { name: 'people', id: 'people', html: people, more: link('/use-cases', 'See what people do with it') },
  { name: 'boards', id: 'boards', html: boards, more: feature('boards') },
  { name: 'slack', id: 'slack', html: slack, more: feature('channels') },
  { name: 'plans', id: 'plans', html: plans, more: feature('usage') },
  { name: 'old-computers', id: 'old-computers', html: oldComputers, more: feature('machines') },
  { name: 'app', id: 'modular', html: app, more: feature('extensibility') },
  { name: 'privacy', id: 'yours', was: ['seat', 'how'], html: privacy, more: link('/security', 'Read what our server can see') },
  { name: 'own', id: 'own', html: own, more: feature('self-hosting') },
  // Nobody can install 0.3 before the alpha is out: until then the closing dusk, with Join 0.3 Alpha, answers these addresses.
  ...(ALPHA_MODE ? [] : [{ name: 'start', id: 'get-started', html: start }]),
];

/** A scene's larger drawings come with its module when it is near (mount.js): the page keeps each one's place, all words and every
 *  button, and a phone doesn't load forty drawings before the first screen. */
export function light(html) {
  let out = '', from = 0, depth = 0, open; // `open`: the outermost <svg> we are in
  for (const tag of html.matchAll(/<svg\b[^>]*>|<\/svg>/g)) {
    if (tag[0] !== '</svg>') { if (!depth++) open = tag; continue; }
    const start = open.index + open[0].length;
    if (--depth || !open[0].includes('aria-hidden="true"') || tag.index - start < 300) continue;
    out += html.slice(from, start); from = tag.index;
  }
  return out + html.slice(from);
}

const anchors = (ids = []) => ids.map((id) => `<span class="sc__at" id="${id}"></span>`).join('');
const sectionHTML = ({ name, id, was, html, more }) => (name === 'map'
  ? `<section class="map" id="${id}" aria-labelledby="${id}-h">${anchors(was)}<div class="page">${homeTreeHTML()}<p class="sc__more map__more">${link('/features', 'Browse all features')} ${link('/use-cases', 'See what people do with it')}</p></div></section>`
  : `<section class="sc sc--${name}" id="${id}" data-scene="${name}" aria-labelledby="${id}-h">${anchors(was)}${light(html({ id, more }))}</section>`);

/** The first screens' look comes with the page's head (R11HomePage). What stands further down brings its styles along, right before it:
 *  a stylesheet in the body holds back only what follows it, so a phone shows the opening without waiting for forty scenes. */
const styles = (file) => `<link rel="stylesheet" href="/r11/styles/home/${file}.css">`;
const LATER = 'goal';

export const scenesHTML = () => `<div class="scenes">${SCENES.map((s) => `${s.name === LATER ? styles('later') : ''}${s.css ? styles(s.name) : ''}${sectionHTML(s)}`).join('\n')}\n${faqHTML()}</div>`;
