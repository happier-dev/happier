import { EditorialFeaturePage } from '../r11/components/EditorialFeaturePage';
import studies from '../r11/data/studies.js';
import { MANY, SECOND } from '../r11/scenes/studies/chapters.js';
import { ONE, YOU } from '../r11/scenes/studies/chapters-you.js';
import { choices } from '../r11/scenes/studies/choices.js';
import { LIBRARY } from '../r11/scenes/studies/library.js';
import { sprite } from '../r11/scenes/studies/mini.js';
import { tips } from '../r11/scenes/studies/parts.js';
import { hall } from '../r11/scenes/studies/room.js';
import { share } from '../r11/scenes/studies/share.js';
import { GROUPS, overview, shelf } from '../r11/scenes/studies/shelf.js';
import { take } from '../r11/scenes/studies/takes.js';
import { untested } from '../r11/scenes/orchestration/evidence.js';

type Section = { id: string; title: string; html?: string };
const sections = studies.sections as Section[];
/** What people ask, what worked and what didn't: the cards at the top, and the link from a study to the question it belongs to. */
const ANSWERS: Record<string, [string, string, string]> = {
    split: ['When is a team better than one agent?', 'If the work falls into parts', 'If each step waits for the last'],
    'how-many': ['How many agents make sense?', 'Hundreds, with a job for each', 'Four in the same code'],
    'hand-out': ['Who hands out the work?', 'Somebody, before it starts', 'They sort it out themselves'],
    talk: ['Should they talk to each other?', 'When they search for the same thing', 'When each has a part of its own'],
    cost: ['What does a team cost?', 'Strong lead, cheaper helpers', 'Three times the price for a little more'],
    review: ['Should another agent look it over?', 'With fresh eyes, and a check after it', 'Letting it change good work unchecked'],
    nod: ['Do agents only agree with each other?', 'Ask each one alone', 'The lead speaks first'],
    attempts: ['Let several try, and take the best?', 'If a real test picks the winner', 'If a model picks by looking'],
    faster: ['Do I get faster?', 'Measure it on your own work', 'Go by the feeling'],
    ask: ['Should it ask or guess?', 'One question at the start', 'The same question at the end'],
    yes: ['Does asking for permission keep me safe?', 'Few questions, and a plan to read', 'A question before every command'],
    'at-once': ['How many can I look after?', 'A few, and a list of who needs you', 'Ten at the same time'],
    'take-over': ['What does the next one need to know?', 'The whole record, or a good note', 'Only what’s in the code'],
    rules: ['How does it stick to the rules?', 'Steps that can’t be skipped', 'Telling it once'],
    skills: ['Do skills help?', 'A few, written by people', 'Two hundred, or its own'],
    'agents-md': ['Does AGENTS.md help?', 'What nobody could guess', 'A description of everything'],
    'at-the-start': ['All at once, or bit by bit?', 'Everything in the first message', 'Left … now right …'],
    tricked: ['What if somebody tricks it?', 'Only the access it needs', 'Telling it to be careful'],
    'how-long': ['How long a job can it do alone?', 'Small steps, each one checked', 'Trusting one number'],
};
const chapters: Record<string, Record<string, string>> = { many: MANY, second: SECOND, you: YOU, one: ONE };
/** For a study's id: the section that plays its experiment, and what that one asks. The first chapter that names it. */
const questions: Record<string, [string, string]> = {};
for (const [id, html] of Object.values(chapters).flatMap((chapter) => Object.entries(chapter)))
    for (const [, study] of html.matchAll(/class="sy-ref"><a href="#s-([a-z0-9-]+)"/g)) questions[study] ??= [id, ANSWERS[id][0]];
/** Every chapter, with what anybody can do with it and with Happier's way in pictures right before the same in words. */
const withTips = Object.fromEntries(Object.values(chapters).flatMap((chapter) => Object.entries(chapter)).map(([id, html]) => [id, html.replace('<dl class="sy-us">', () => `${tips(id)}<h3 class="sy-but">Happier, your choice</h3>${choices(id)}<dl class="sy-us">`)]));
const parts: Record<string, string> = {
    ...withTips, untested,
    'how-large': sprite + hall(LIBRARY, questions),
    questions: overview(GROUPS.map(([id, name]: [string, string]) => [name, Object.keys(chapters[id]).map((key) => [key, ...ANSWERS[key]])])) + share(LIBRARY.length),
    all: shelf(LIBRARY, questions, take),
};
/** The texts and the library are filled in here, on the server, so that they stay out of the page's scripts. */
const fill = (html: string) =>
  html
    .replaceAll('{count}', String(LIBRARY.length))
    .replace(/\{([a-z-]+)\}$/, (_, id: string) => parts[id]);
const page = {
  ...studies,
  hero: { ...studies.hero, lede: fill(studies.hero.lede) },
  sections: sections.map((section) => ({
    ...section,
    title: fill(section.title),
    html: section.html && fill(section.html),
  })),
};

/** /studies: what has been found out about working with agents, study by study (r11/data/studies.js). It exists in English only (routes.tsx). */
export function StudiesPage() {
  return <EditorialFeaturePage slug="studies" data={page} />;
}
