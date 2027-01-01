import { EditorialFeaturePage } from '../r11/components/EditorialFeaturePage';
import studies from '../r11/data/studies.js';
import { MANY, SECOND } from '../r11/scenes/studies/chapters.js';
import { ONE, YOU } from '../r11/scenes/studies/chapters-you.js';
import { LIBRARY } from '../r11/scenes/studies/library.js';
import { hall } from '../r11/scenes/studies/room.js';
import { GROUPS, overview, shelf } from '../r11/scenes/studies/shelf.js';
import { untested } from '../r11/scenes/orchestration/evidence.js';

type Section = { id: string; title: string; html?: string };
const sections = studies.sections as Section[];
/** The overview asks as people do; a chapter's title answers. */
const QUESTIONS: Record<string, string> = {
    split: 'When is a team better than one agent?', 'how-many': 'How many agents make sense?', 'hand-out': 'Who hands out the work?', talk: 'Should they talk to each other?', cost: 'What does a team cost?',
    review: 'Should another agent look it over?', nod: 'Do agents only agree with each other?', attempts: 'Let several try, and take the best?',
    faster: 'Do I get faster?', ask: 'Should it ask or guess?', yes: 'Does asking for permission keep me safe?', 'at-once': 'How many can I look after?',
    'take-over': 'What does the next one need to know?', rules: 'How does it stick to the rules?', skills: 'Do skills help?', 'agents-md': 'Does AGENTS.md help?', 'at-the-start': 'All at once, or bit by bit?', tricked: 'What if somebody tricks it?', 'how-long': 'How long a job can it do alone?',
};
const chapters: Record<string, Record<string, string>> = {
  many: MANY,
  second: SECOND,
  you: YOU,
  one: ONE,
};
const parts: Record<string, string> = {
  ...MANY,
  ...SECOND,
  ...YOU,
  ...ONE,
  untested,
  'how-large': hall(LIBRARY),
  questions: overview(
    GROUPS.map(([id, name]: [string, string]) => [
      name,
      Object.keys(chapters[id]).map((key) => [key, QUESTIONS[key]]),
    ]),
  ),
  all: shelf(LIBRARY),
};
/** The texts and the library are filled in here, on the server, so that they stay out of the page's scripts. */
const fill = (html: string) =>
  html
    .replaceAll('{count}', String(LIBRARY.length))
    .replace(/^\{([a-z-]+)\}$/, (_, id: string) => parts[id]);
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
