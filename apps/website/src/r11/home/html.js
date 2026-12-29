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

const PAGES = FEATURE_GROUPS.flatMap((g) => g.items), ARROW = '<span aria-hidden="true">→</span>';
const feature = (slug) => { const page = PAGES.find((p) => p.slug === slug); return `<a href="${page.href}">More on ${page.label} ${ARROW}</a>`; };
const link = (href, text) => `<a href="${href}">${text} ${ARROW}</a>`;

/** Each scene's name (its module), the page behind its one quiet link, and its id. The ids are the ones the sections before
 *  these scenes had, wherever a scene took a section's place, so a link somebody saved still lands on the same subject; `was` holds the ids of parts that went into it. */
const SCENES = [
  { name: 'swarm', id: 'together', html: swarm, more: feature('agent-swarms') },
  { name: 'needs', id: 'room', html: needs, more: feature('decisions') },
  { name: 'workflow', id: 'workflow', html: workflow, more: feature('workflows') },
  { name: 'map', id: 'index', was: ['toolbox'] },
  { name: 'laptop', id: 'setup', was: ['run-anywhere'], html: laptop, more: feature('machines') },
  { name: 'phone', id: 'everywhere', html: phone, more: feature('mobile') },
  { name: 'switch', id: 'switch', html: switchAgent, more: feature('agents') },
  { name: 'voice', id: 'voice', html: voice, more: feature('voice-control') },
  { name: 'factory', id: 'production', html: factory, more: link('/features/software-factory', 'More on the software factory') },
  { name: 'design', id: 'design', html: design, more: feature('design') },
  { name: 'reviews', id: 'reviews', html: reviews, more: feature('reviews') },
  { name: 'ship', id: 'ship', html: ship, more: feature('deployments') },
  { name: 'bots', id: 'bots', html: bots, more: feature('bots') },
  { name: 'team', id: 'team', html: team, more: feature('teams') },
  { name: 'slack', id: 'slack', html: slack, more: feature('channels') },
  { name: 'boards', id: 'boards', html: boards, more: feature('boards') },
  { name: 'plans', id: 'plans', html: plans, more: feature('usage') },
  { name: 'app', id: 'modular', html: app, more: feature('extensibility') },
  { name: 'privacy', id: 'yours', was: ['seat', 'how'], html: privacy, more: link('/security', 'Read what our server can see') },
  { name: 'own', id: 'own', html: own, more: feature('self-hosting') },
  // Nobody can install 0.3 before the alpha is out: until then the closing dusk, with Join 0.3 Alpha, answers these addresses.
  ...(ALPHA_MODE ? [] : [{ name: 'start', id: 'get-started', html: start }]),
];

const anchors = (ids = []) => ids.map((id) => `<span class="sc__at" id="${id}"></span>`).join('');
const sectionHTML = ({ name, id, was, html, more }) => (name === 'map'
  ? `<section class="map" id="${id}" aria-labelledby="${id}-h">${anchors(was)}<div class="page">${homeTreeHTML()}<p class="sc__more map__more">${link('/features', 'Browse all features')}</p></div></section>`
  : `<section class="sc sc--${name}" id="${id}" data-scene="${name}" aria-labelledby="${id}-h">${anchors(was)}${html({ id, more })}</section>`);

export const scenesHTML = () => `<div class="scenes">${SCENES.map(sectionHTML).join('\n')}\n${faqHTML()}</div>`;
