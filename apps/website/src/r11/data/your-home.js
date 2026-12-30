// Your Home page (/features/your-home): the first screen of Happier, card by card. Live scenes: ../scenes/your-home (airport arrivals, the app itself, a
// hotel's breakfast card, a balloon artist, a room with a view, a marching band, the ice).
// What the page may say: apps/docs/content/docs/organize/customize-home.mdx and the App's own words in homeIndexTranslations and
// widgetAddTranslations. "Home" is the App's word for this page; it is also the word for the server Happier runs on, and #faq says so once.
import { btn, group, row, seg, sheet } from '../engines/aui.js';
import { facts } from '../scenes/markup.js';
import * as arrange from '../scenes/your-home/arrange.js';
import * as arrivals from '../scenes/your-home/arrivals.js';
import * as balloon from '../scenes/your-home/balloon.js';
import * as band from '../scenes/your-home/band.js';
import * as ice from '../scenes/your-home/ice.js';
import * as tray from '../scenes/your-home/tray.js';
import * as view from '../scenes/your-home/view.js';

/** A scene and what else is true about it. */
const scene = (s, list) => ({ html: `${s.html}${facts(list)}`, mount: s.mount, bleed: true });
const a = (href, text) => `<a href="${href}">${text}</a>`;
/** A sheet of the app beside a technical detail. */
const panel = (title, sub, rows, acts = '') => ({ html: sheet(title, sub, `${group({ rows })}${acts ? `<div class="aui-acts">${acts}</div>` : ''}`), ar: 1.3, w: 560 });
const SIZES = [['Small', 'Half, or a third when three stand together', 'Low'], ['Medium', 'Half', 'Regular'], ['Tall', 'Half', 'High'], ['Wide', 'Full', 'Low'], ['Full', 'Full', 'Regular'], ['Large', 'Full', 'High']];

export default {
  docs: 'https://docs.happier.dev/organize/customize-home',

  look: 'scenes',
  styles: ['scenes', 'stage'],

  hero: {
    layout: 'center',
    title: 'The first thing you see.<br>Make it&nbsp;good.',
    lede: 'Home is the page Happier opens with. You decide who is waiting for you there: your limits, your pull requests, your sites, or how many croissants are&nbsp;left.',
    scene: arrivals.html,
    mount: arrivals.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'arrange',
      title: 'Put it where your&nbsp;eye&nbsp;goes.',
      lede: 'Press Customize and drag a card. The others make room by themselves. This is the page as it looks in the app, so go&nbsp;ahead.',
      ...scene(arrange, [
        ['Without dragging, too', 'Press the handle and pick a place from a list, or move a card up and down from its menu.'],
        ['Cards that belong together', 'Put them in a group: they share one card and one filter.'],
        ['The same card twice', 'One for each project, or one for this week and one for the month. Each keeps its own choices.'],
        ['Nothing to save', 'Every change is kept as you make it, and every device shows it.'],
      ]),
    },

    {
      type: 'custom',
      id: 'cards',
      title: 'Tick what you want.<br>It’s there every&nbsp;morning.',
      lede: 'Pick from the list, and you see each card with your own numbers before you take&nbsp;it.',
      ...scene(tray, [
        ['Your plans', `Limits, resets, daily use, and whether it will last. ${a('/features/usage-limits', 'Usage and cost')}`],
        ['Your sites and computers', `Checks, deployments, machines and what runs on them. ${a('/features/monitoring', 'Monitoring')}`],
        ['One session', 'The one you care about this week, with its plan or its changes.'],
        ['Your own numbers', `Orders, sign-ups, croissants: anything ${a('/features/data-views', 'your data')} knows. Don’t want to look? ${a('/features/tell-me-when', 'Be told instead')}.`],
      ]),
    },

    {
      type: 'custom',
      id: 'ask',
      title: '“One with croissants,&nbsp;please.”',
      lede: 'No card for what you want to know? Say it, and an agent makes&nbsp;one.',
      ...scene(balloon, [
        ['In your own words', '“Put something on my Home that shows …” is already written. You finish the sentence and send it when you’re ready.'],
        ['Made by somebody else', `People share their cards in ${a('/features/store', 'the Store')}. Take one, and change it.`],
        ['Not only for Home', `The same card works on a project, on ${a('/features/boards', 'a board')} and beside a session.`],
        ['From your tools', `Plugins bring cards of their own. ${a('/features/plugins', 'Plugins')}`],
      ]),
    },

    {
      type: 'custom',
      id: 'look',
      title: 'A room with a&nbsp;view.',
      lede: 'Put a sky behind your cards: mountains, a calm sea, balloons at dawn. No brick&nbsp;walls.',
      ...scene(view, [
        ['One press', '<b>Look</b> stands at the top of the page while you customize it.'],
        ['Or your own picture', 'The view from your real window counts, too. It stays on the device you add it on.'],
        ['It gets dark there, too', 'In a dark theme the same picture turns to dusk or night.'],
        ['More of this', `Pets, sounds and working words live among the ${a('/features/little-things', 'little things')}.`],
      ]),
    },

    {
      type: 'custom',
      id: 'phone',
      title: 'Wide road, narrow lane.<br>Same&nbsp;order.',
      lede: 'You arrange your Home once. On the phone the cards walk one behind the other, and the first is still the&nbsp;first.',
      ...scene(band, [
        ['Arrange it anywhere', 'On the phone it is the sliders icon at the top. What you change there changes on the computer, too.'],
        ['Sizes on a phone', 'Every card is as wide as the screen. The size you chose decides how high it is.'],
        ['Before you open the app', `Your phone’s own Home Screen has ${a('/features/mobile', 'widgets of Happier')}, too.`],
        ['Only you see it', 'It is your page. Nobody in your team sees it, and nobody can rearrange it.'],
      ]),
    },

    {
      type: 'custom',
      id: 'reset',
      title: 'Went too far?<br>Smooth&nbsp;again.',
      lede: 'Try things. If you don’t like your page any more, one press makes it what it was on the first&nbsp;day.',
      ...scene(ice, [
        ['Only one thing too many?', 'Hide it with a switch. It keeps its place and its choices until you want it back.'],
        ['Two things always stay', '<b>Start a session</b> and <b>Needs your attention</b> can move, but not disappear.'],
        ['Asked first', 'Reset tells you what goes before it does anything. It can’t be undone.'],
        ['The first steps', 'Setup steps you once sent away wait at the end of <b>Sections</b>.'],
      ]),
    },

    {
      type: 'gets',
      id: 'capabilities',
      title: 'Everything on your&nbsp;Home.',
      lede: 'Built in, from plugins, from the Store, or made for you.',
      items: [
        { icon: 'chat', title: 'A place to begin', text: 'Good morning, and the box where you say what you want to work on.' },
        { icon: 'inbox', href: '/features/decisions', title: 'What needs you', text: 'Questions and approvals stand right below it, and only when there are any.' },
        { icon: 'clock', title: 'Today', text: 'What your agents did, hour by hour, and what is still planned for later.' },
        { icon: 'gauge', href: '/features/usage-limits', title: 'Limits and resets', text: 'Every account with what is left, the one at risk on top.' },
        { icon: 'branch', href: '/features/issues', title: 'PRs and issues', text: 'What waits for your review, or everything by repository.' },
        { icon: 'pulse', href: '/features/monitoring', title: 'Checks', text: 'Your sites and their last thirty results.' },
        { icon: 'machines', href: '/features/machines', title: 'Machines and services', text: 'Who is online, how full the disk is, what runs on which port.' },
        { icon: 'workflow', href: '/features/workflows', title: 'Workflows', text: 'What ran by itself, and how it went.' },
        { icon: 'chart', href: '/features/data-views', title: 'Your numbers', text: 'A saved query as a figure, a line or a list.' },
        { icon: 'sessions', href: '/features/sessions', title: 'A session', text: 'Its plan, its changes, its context, or what runs in it.' },
      ],
    },

    {
      type: 'custom',
      id: 'sizes',
      title: 'Six sizes, and every card says which it&nbsp;likes.',
      lede: 'A card offers only the sizes that suit it, so none stands there half&nbsp;empty.',
      html: `<div class="yh-t"><table><thead><tr><th scope="col">Size</th><th scope="col">On a computer</th><th scope="col">Height</th></tr></thead><tbody>${SIZES.map(([n, w, h]) => `<tr><th scope="row"><i data-s="${n}" aria-hidden="true"></i>${n}</th><td>${w}</td><td>${h}</td></tr>`).join('')}</tbody></table><p>With nothing beside it, a card can fill the row. It remembers the size you chose and goes back to it when another one joins.</p></div>`,
    },

    {
      type: 'ledger',
      id: 'under-the-hood',
      title: 'How your page<br>looks after&nbsp;itself.',
      lede: 'The details, for whoever likes them.',
      rows: [
        {
          title: 'One page for all your devices',
          claim: 'Kept with your Account, not with a browser',
          body: 'The arrangement belongs to your Account. A change on the computer is on the phone when you look there. If a change can’t be saved, Happier says so and offers Retry, and nothing is lost in between.',
          specs: [
            ['Saved', 'With every single change'],
            ['Seen by', 'Only you'],
            ['Not saved?', 'A line with Retry, or Cancel to drop the change'],
            ['A card without access', 'Says why, and stays where it is'],
          ],
          pic: panel('Sections', 'Everything on Home, in its order', [row({ g: 'chat', title: 'Start a session', sub: 'Always shown', meta: '', right: '' }), row({ g: 'bell', title: 'Needs your attention', sub: 'Shown whenever something needs you' }), row({ g: 'activity', title: 'Limits', sub: 'Medium', right: seg(['On', 'Off'], 0) }), row({ g: 'chart', title: 'Daily use', sub: 'Wide', right: seg(['On', 'Off'], 1) })], `${btn('Reset')}${btn('Done', 'primary')}`),
          cap: 'Every section, with a switch and a handle.',
        },
        {
          title: 'Cards that show what is true',
          claim: 'Your own data, before and after you add it',
          body: 'The list shows a card with your own numbers before it is on the page. If it needs to know something first, for example which session, it asks. If a card can’t reach its source, it says that instead of showing an old number as if it were fresh.',
          specs: [
            ['Built in', 'Usage, machines, services, deployments, projects, sessions'],
            ['From plugins', 'PRs and issues, app vitals, messages and more'],
            ['Your own', 'A note, a page in HTML, a saved query'],
            ['Edit later', 'One copy changes, the others stay'],
          ],
          pic: panel('Add to Home', 'Only you see your Home, on every device', [row({ g: 'activity', title: 'Limits', sub: 'Live, with your data', meta: '1 on Home' }), row({ g: 'globe', title: 'Local services', sub: 'Local services running on your machines' }), row({ g: 'sparkle', title: 'Ask the agent for a widget', sub: 'Nothing is sent until you do' })], btn('Add to Home', 'primary')),
          cap: 'See it first, then add it.',
        },
        {
          title: 'Agents can help, and only help',
          claim: 'A widget is made in a session, like everything else',
          body: 'When you ask for a card, a session opens with your sentence in it. The agent reads what it is allowed to read and makes the card. Not quite right? Say what is missing, in the same session.',
          specs: [
            ['Starts', 'When you press Send'],
            ['Made of', 'Markdown, HTML or a query'],
            ['Keep it', 'As a card of your own, to use again'],
            ['Share it', a('/features/store#with-whom', 'With one person, your team or everybody')],
          ],
          pic: panel('Croissants', 'Made by your agent', [row({ g: 'chart', title: 'Reads', sub: 'A saved query on the shop’s database' }), row({ g: 'clock', title: 'Usually gone by', meta: '10:20' }), row({ g: 'map', title: 'Size', right: seg(['Small', 'Medium', 'Wide'], 0) })], btn('Add to Home', 'primary')),
          cap: 'A card like any other, only yours.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about your Home&nbsp;page',
      items: [
        ['Isn’t a Home the server Happier runs on?', `Both are called Home. The page is where you arrive in the app, and the server is where your Account lives. This page is about the first one. ${a('/features/self-hosting', 'Self-hosting and Homes')} is about the other.`],
        ['What is there before I change anything?', 'A greeting, the box to start a session, what needs you, and a set of cards: today, your limits, pull requests, workflows, services, your daily use, and resets if you have more than one plan.'],
        ['Can my team see my Home?', `No. It is yours alone. For a page everybody looks at, make ${a('/features/boards', 'a board')}. For one project, arrange ${a('/features/projects', 'its own page')}.`],
        ['Can I have it different on phone and computer?', 'The order and the cards are the same everywhere, so you never have to look for something. A phone shows them one below the other.'],
        ['Does it work with a keyboard or a screen reader?', 'Yes. Every card can be moved without dragging: pick a place from the list at its handle, or Move up and Move down in its menu.'],
        ['Will many cards make it slow?', 'Cards fetch their numbers when they come into view, not all at once.'],
        ['Can an agent change my Home?', `If you ask it to. It makes a card and puts it there with the same steps you use, and ${a('/features/actions', 'your approval settings')} decide whether it asks you first.`],
        ['I hid something. Is it gone?', 'No. Open Sections and switch it on again. It comes back to its place with everything you had chosen.'],
        ['Can I undo a reset?', 'No, so Happier asks before. If you only want one thing gone, hide it instead.'],
      ],
    },
  ],

  close: {
    title: 'Good morning. What would you like to&nbsp;see?',
    text: 'Join the 0.3 Alpha and put your first card on the page.',
  },
};
