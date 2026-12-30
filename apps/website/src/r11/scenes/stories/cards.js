// A story as a card on /use-cases: one moment of its world as one small SVG file, drawn from the same story.js and the same CSS as the page.
// The file stands still; asked for as `….svg#go` it plays the moment (`:target` works inside an <img>), so a list of forty stays light.
// scripts/generate-story-cards.mjs writes public/r11/stories/<slug>.svg whenever Vite starts on this site; the files are not in Git.

/** The shape of every card: width by height. */
export const CARD = 8 / 5;

/** Where a card doesn't show the opening: `at` the step, `box` the part of the world [x, y, w, h], `set` what somebody chose there, `say` one
 *  line of the story's own bubbles, word for word. A story without a line here shows its opening. */
export const MOMENTS = {
  'one-person-company': { at: 7, box: [330, 180, 1500, 960], say: 'It’s looking at me.' },
  'night-watch': { at: 2, box: [730, 510, 576, 360], say: 'Um.' },
  'from-sketch-to-live': { at: 4, box: [860, 360, 700, 437], say: 'Up a bit. Stop.' },
  'the-number-fell': { say: 'Coo.' },
  'answer-customers': { say: 'Backwards?!' },
  'change-it-everywhere': { say: 'Not again.' },
  'inherited-project': { say: 'And the cook?' },
  'one-trusted-number': { say: 'Thousands!' },
  'test-every-release': { say: 'Boo.' },
  'across-time-zones': { say: 'Then I take the tail.' },
  'old-computers': { say: 'We’ve got time.' },
  'client-review': { say: 'Is he happy? He could look happier.' },
  'company-onboarding': { say: 'Was that our floor?' },
  'connect-your-assistant': { say: 'I’d go and look. No legs.' },
  'design-to-code': { say: 'Five legs. Really five.' },
  'engineering-teams': { at: 2, box: [560, 250, 740, 470], say: 'Those two, no.' },
  'fix-a-spreadsheet': { say: 'Nobody move.' },
  'it-support': { say: 'Dad, what did you touch?' },
  'let-visitors-decide': { say: 'Silence!' },
  marketing: { say: 'Nope.' },
  'multi-client-delivery': { say: 'Riper, he said.' },
  'on-the-go': { say: 'Grandpa, don’t stop!' },
  'onboard-an-engineering-team': { say: 'Ding ding.' },
  'open-source-maintainer': { at: 1, box: [560, 200, 820, 480], say: 'Five for me? I can do five.' },
  orchestration: { say: 'Where do the chairs go?' },
  'plan-to-accepted-work': { say: 'Twenty-four, by seven.' },
  'project-context': { say: 'HONK!' },
  'release-to-a-few-first': { say: 'I like my steps.' },
  'remote-dev': { at: 5, box: [130, 130, 860, 590], say: 'That was my toast.' },
  'repeat-a-report': { say: 'They’ve got no trousers!' },
  'self-hosted': { at: 1, box: [330, 400, 700, 330], say: 'Good morning. We’re open.' },
  'servers-and-incidents': { say: 'Who did that?' },
  'shop-without-code': { say: 'Isn’t it December?' },
  'software-factory': { say: 'Where does it hurt?' },
  'ten-minutes': { say: 'Shh. One at a time.' },
  'terminal-first': { say: 'Nobody opens the curtain.' },
  'voice-colleague': { say: 'I’ll listen for you.' },
  'voice-guides-you': { say: 'What does it want?' },
  'without-typing': { say: 'And… up.' },
  'your-stack-your-choice': { say: 'We have a chair.' },
  'prototype-to-product': { say: 'How much for Saturday?' },
  'first-hundred-customers': { say: 'And… he leaps!' },
  'launch-day': { say: 'Maybe ten come.' },
  'after-work': { say: 'I’ve got an hour.' },
  'phone-app': { say: 'It fits!' },
  'the-club': { say: 'Which arch, Walter?' },
  'meeting-to-done': { say: 'Up the stairs!' },
  'read-the-contract': { say: 'One kiss. Just sign here.' },
  'make-it-faster': { box: [700, 160, 780, 488], say: 'Where’s the wolf?' },
  'cut-the-cloud-bill': { say: 'Nineteen?!' },
  'two-weeks-off': { say: 'FWEEEEET!' },
  'agents-for-everyone': { box: [860, 210, 800, 500], say: 'Can I have the key?' },
};

/** The part of the world a card shows, widened to the card's shape round its middle. */
export function cardBox(story, moment = {}) {
  const [x, y, w, h] = moment.box ?? story.open.phone ?? story.open.focus, W = Math.max(w, h * CARD), H = W / CARD;
  return [x + w / 2 - W / 2, y + h / 2 - H / 2, W, H].map((v) => Math.round(v));
}
/** What somebody says on the card and where, in percent of the picture; undefined when the story doesn't say it any more. */
export function cardSay(story, moment = {}) {
  const at = moment.say && [...story.over.matchAll(/<p class="st-say[^"]*" data-xy="([-\d.]+) ([-\d.]+)"[^>]*>([\s\S]*?)<\/p>/g)].find(([, , , html]) => html.replace(/<[^>]+>/g, '') === moment.say); if (!at) return undefined;
  const [x, y, w, h] = cardBox(story, moment); return { text: moment.say, x: ((at[1] - x) / w) * 100, y: ((at[2] - y) / h) * 100 };
}
export const cardURL = (slug) => `/r11/stories/${slug}.svg`;

/** The page's CSS as the picture needs it: without the page's name in front, the dark theme's dimming, and what is only for other screens. */
const plain = (css, slug) => {
  const blocks = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, '');
  return blocks.replace(/([^{}]+)(\{[^{}]*\})/g, (rule, sel, body) => {
    if (/^\s*(@|from|to|[\d.]+%)/.test(sel)) return rule;
    const keep = sel.split(/,(?![^(]*\))/).filter((s) => !s.includes(':root') && !/\.(st-say|st-pick|ask|q)\b/.test(s)).map((s) => s.replaceAll(`.ed--uc-${slug} `, '').trim());
    return keep.length ? `${keep.join(',')}${body}` : '';
  }).replace(/\s*\n\s*/g, '').replace(/\s*([{};,:>])\s*(?=[^()]*(?:\(|\{|\}|$))/g, (m, c) => (c === ':' || c === '>' ? m : c));
};

/** `sprite` is the site's logo sprite: the logos a world uses go into its file, because a picture can't fetch anything. */
export function cardSVG({ slug, story, css, sprite }) {
  const moment = MOMENTS[slug] ?? {}, at = moment.at ?? 0, used = new Set(), box = cardBox(story, moment);
  const world = story.world.replace(/href="[^"]*tree\.svg#([^"]+)"/g, (_, id) => { used.add(id); return `href="#${id}"`; });
  const logos = [...used].map((id) => sprite.match(new RegExp(`<symbol id="${id}"[\\s\\S]*?</symbol>`))?.[0] ?? '').join('');
  const chosen = Object.entries(moment.set ?? {}).map(([k, v]) => ` data-${k}="${v}"`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" id="go" viewBox="${box.join(' ')}" width="640" height="400" preserveAspectRatio="xMidYMid slice"><style>svg{--sans:Inter,system-ui,sans-serif}:root:not(:target) *{animation:none!important;transition:none!important}@media(prefers-reduced-motion:reduce){*{animation:none!important}}${plain(css, slug)}</style><defs>${logos}</defs><g class="st__stage" data-at="${at}" data-been="${Array.from({ length: at + 1 }, (_, n) => n).join(' ')}"${chosen}><g class="st__world">${world}</g></g></svg>`;
}
