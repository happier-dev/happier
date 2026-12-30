// The Store (/features/store): take what somebody else made, make it yours, give something back. The catalogue itself is /store. A live scene opens each
// chapter (../scenes/store): a restaurant terrace, a pad to try pens on, toys without batteries, a worn rabbit, a handbag, a street that sings, a pie,
// pick and mix, and a shop in an office.
// What the page may say: apps/docs/content/docs/extending/registries.mdx, agents/crews.mdx, apps/themes.mdx, the App's own words in
// apps/ui/sources/text/translations/store*Translations.ts, and .project/plans/2026-12-01-happier-design/PLAN-B-STORE-COMMUNITY-INDEX.md.
import { btn, group, row, sheet } from '../engines/aui.js';
import { facts } from '../scenes/markup.js';
import * as bag from '../scenes/store/bag.js';
import * as dish from '../scenes/store/dish.js';
import * as mix from '../scenes/store/mix.js';
import * as pens from '../scenes/store/pens.js';
import * as rabbit from '../scenes/store/rabbit.js';
import * as scent from '../scenes/store/scent.js';
import * as shop from '../scenes/store/shop.js';
import * as sing from '../scenes/store/sing.js';
import * as toys from '../scenes/store/toys.js';
import { storeKindHref } from '../storeKinds.ts';

/** A scene and what else is true about it. */
const scene = (s, list) => ({ html: `${s.html}${facts(list)}`, mount: s.mount, bleed: true });
const a = (href, text) => `<a href="${href}">${text}</a>`;
/** A sheet of the app beside a technical detail. */
const panel = (title, sub, rows, acts = '') => ({ html: sheet(title, sub, `${group({ rows })}${acts ? `<div class="aui-acts">${acts}</div>` : ''}`), ar: 1.3, w: 560 });

export default {
  docs: 'https://docs.happier.dev/extending/registries',

  look: 'scenes',
  styles: ['scenes', 'stage'],

  hero: {
    layout: 'center',
    title: 'What is that?<br>I’ll have one,&nbsp;too.',
    lede: 'In the Happier Store you take what works for somebody else: a workflow, a crew, a Bot, a design, a theme. Make it yours, and put something of your own on the&nbsp;table.',
    scene: dish.html,
    mount: dish.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'try',
      title: 'Try it before you&nbsp;take&nbsp;it.',
      lede: 'Nobody buys a pen without a scribble. Here you see what a thing does before it is yours, in the app and on the&nbsp;web.',
      ...scene(pens, [
        ['The real thing, not a promise', 'Read every step of a workflow, look at a design’s pictures full screen, try a theme on the whole app.'],
        ['On the web, too', `${a('/store', 'The Store on this site')} shows the same listings. One button opens the exact one in your app.`],
        ['Who made it, and since when', 'Name, version, licence and what changed stand on the page.'],
        ['Suggested for your project', 'The Store knows what your project uses and says why it shows you something.'],
      ]),
    },

    {
      type: 'custom',
      id: 'yours',
      title: 'Batteries not included.<br>On&nbsp;purpose.',
      lede: 'You get the toy. Its maker’s keys and accounts stay with the maker, and nothing moves until you put in your&nbsp;own.',
      ...scene(toys, [
        ['Your own copy', 'Change what you like. The one in the Store stays as it is, and so does everybody else’s.'],
        ['Nothing starts by itself', 'If something runs on a schedule, it arrives switched off. You turn it on when you’ve read it.'],
        ['Something missing?', 'If a workflow needs an agent only its author had, it opens as a draft. Fill in yours, then save.'],
        ['The whole set', 'A workflow brings its prompts, a crew brings its Roles and presets. They are copied together.'],
      ]),
    },

    {
      type: 'custom',
      id: 'better',
      title: 'The original got better.<br>Yours is still&nbsp;yours.',
      lede: 'Somebody improves what you once copied, and you have changed yours since. See both beside each other, then say what should&nbsp;happen.',
      ...scene(rabbit, [
        ['Never changed yours?', 'Then one press brings it up to date.'],
        ['Changed it?', 'Compare first: replace your changes, or keep yours and add the newer one as a separate copy.'],
        ['Everything in one list', '<b>Store, Updates</b> asks every source for newer versions, whenever you want to know.'],
        ['Gone from the Store?', 'Your copy stays with you and goes on working.'],
      ]),
    },

    {
      type: 'custom',
      id: 'give',
      title: 'Give it away.<br>Not your&nbsp;keys.',
      lede: 'What you publish is a clean copy. Whatever is private falls out first, and you see exactly what others will see before it&nbsp;goes.',
      ...scene(bag, [
        ['No plugin, no code', 'Open what you made, press <b>Share</b>, then <b>Publish to Store</b>.'],
        ['You say what people may do', 'Use it with credit to you (CC BY 4.0), use it for anything (CC0), MIT, or your own terms.'],
        ['With pictures', 'Add them, put them in order, choose a cover. A design brings its own.'],
        ['Yours to take back', 'Change the text any time, publish a better version, or withdraw it. Who has a copy keeps it.'],
      ]),
    },

    {
      type: 'custom',
      id: 'with-whom',
      title: 'Sing it for one.<br>Or for the whole&nbsp;street.',
      lede: 'Only you, one person, your team, or everybody in Happier. It’s one choice, and you can make another one&nbsp;tomorrow.',
      ...scene(sing, [
        ['You see before it goes', 'The public copy is shown word for word, with what was taken out and the name it carries.'],
        ['People and Teams', `Give them your own item, to view or to change, and see who has access. ${a('/features/teams', 'Teams and sharing')}`],
        ['Your page shows what you share', `Your ${a('/features/profiles', 'public profile')} puts it in one place, under your name.`],
        ['Private stays private', 'Publishing makes a copy. Your own stays where it is, encrypted if your Account is.'],
      ]),
    },

    {
      type: 'custom',
      id: 'people',
      title: 'When Ana bakes,<br>you’ll&nbsp;know.',
      lede: 'Found something good? Follow the person who made it. What they put in the Store next stands in your&nbsp;list.',
      ...scene(scent, [
        ['Like it', 'A like says thank you, and it stands on the listing for everybody.'],
        ['The tick', '<b>Verified</b> means that whoever runs that Store has checked this listing. A newer version is checked again.'],
        ['How many use it', 'A listing shows its uses, likes and followers. Sort by what is used most, if you like.'],
        ['Something wrong with it?', 'Report it, and somebody looks. If it has to go, its maker hears why and can answer.'],
      ]),
    },

    {
      type: 'custom',
      id: 'everything',
      title: 'A little of everything,&nbsp;please.',
      lede: 'One Store for all of it. Press what you&nbsp;fancy.',
      html: `${mix.html}${facts([
        ['A crew to begin with', `Bug squad, Research and two more come with Happier. ${a('/features/agent-swarms#crew-shape', 'Crews')}`],
        ['Start from what you want done', 'Browse by job, or by kind when you know the name of it.'],
        ['Not only ours', 'Skills from GitHub, themes from Open VSX, MCP servers, browser extensions: one search for all your sources.'],
        ['Your own kind', `A plugin can add a new kind of thing to the Store. ${a('/features/extensibility#publish', 'Publish what you build')}`],
      ])}`,
      mount: mix.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'company',
      title: 'Your own Store, between the printer and the&nbsp;plant.',
      lede: 'What your company has learned belongs where everybody finds it. Open a Store on your own Home, or put a file on your own web&nbsp;server.',
      ...scene(shop, [
        ['Under your name', `It stands beside Happier’s in everybody’s app. Whoever can reach your ${a('/features/self-hosting', 'server')} can look at it.`],
        ['Only for some?', 'What isn’t for the whole house is shared with a person or a Team instead.'],
        ['A private repository', 'Skills in a private GitHub repository work as a source, with a sign-in that is sent only there.'],
        ['You decide what stays', 'Verify listings, look at reports, restrict one or bring it back. Every decision is recorded.'],
      ]),
    },

    {
      type: 'gets',
      id: 'capabilities',
      title: 'Everything the Store does.',
      lede: 'On your phone, in the browser and in the desktop app.',
      items: [
        { icon: 'review', href: '#try', title: 'Look inside first', text: 'Steps, pictures, files and the exact text of what you would get.' },
        { icon: 'layers', href: '#yours', title: 'A copy that is yours', text: 'Saved privately in your Account, free to change.' },
        { icon: 'repeat', href: '#better', title: 'Compare before you update', text: 'Your version and the newer one side by side, for workflows, designs, prompts, Roles and more.' },
        { icon: 'megaphone', href: '#give', title: 'Publish without code', text: 'From the Share button of the thing you made, with a preview of the finished page.' },
        { icon: 'image', href: '#give', title: 'Pictures and a cover', text: 'Change them any time, without publishing another version.' },
        { icon: 'heart', href: '#people', title: 'Like and follow', text: 'Say thank you, and see what the people you follow publish.' },
        { icon: 'bookmark', href: '#give', title: 'My listings', text: 'What you publish, where it is listed, and what people do with it.' },
        { icon: 'homes', href: '#company', title: 'A Store of your own', text: 'Switched on by whoever runs your Home, in the app beside Happier’s.' },
        { icon: 'file', href: '#company', title: 'Or just a file', text: 'Save one item as a catalogue file and host it anywhere.' },
        { icon: 'search', href: '#everything', title: 'Several sources, one search', text: 'Add catalogues and repositories. If one can’t be reached, the others still answer.' },
      ],
    },

    {
      type: 'extras',
      id: 'more',
      title: 'Good places to&nbsp;begin.',
      items: [
        { icon: 'workflow', href: '/features/workflows', title: 'Workflows', text: 'A job that works, saved as steps. The best thing to give away.' },
        { icon: 'team', href: '/features/agent-swarms#crew-shape', title: 'Crews', text: 'A lead and the agents it works with. A copy runs with your own agents.' },
        { icon: 'bot', href: '/features/bots', title: 'Bots', text: 'Start one from a template. Its memory and its sign-ins are yours.' },
        { icon: 'palette', href: '/features/design#community-sharing', title: 'Designs', text: 'Copy a finished one into Studio and change it there.' },
        { icon: 'markdown', href: storeKindHref('skill'), title: 'Skills', text: 'Instructions your agents load when a task calls for them.' },
        { icon: 'heart', href: '/features/little-things', title: 'Themes and pets', text: 'Not useful at all, and the first thing many people take.' },
        { icon: 'apps', href: '/features/boards', title: 'Boards and widgets', text: 'Then hang them on your Home page.' },
        { icon: 'server', href: storeKindHref('app'), title: 'Apps for your server', text: 'Every service it will start is shown before it does.' },
        { icon: 'cube', href: '/features/plugins', title: 'Plugins', text: 'The one kind that is code. You see who published it and what it can access.' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-the-hood',
      title: 'What happens when<br>you press&nbsp;Publish.',
      lede: 'For everybody who wants to know before the first&nbsp;time.',
      rows: [
        {
          title: 'A public copy, made on your device',
          claim: 'Your own item stays private',
          body: 'Publishing freezes what you made, takes out what is private and shows you the result. That copy is public and not encrypted. The original isn’t touched and stays in your Account.',
          specs: [
            ['Taken out', 'Secrets, computer names, project paths, pinned accounts, comments and discussions'],
            ['Shown first', 'The exact copy, the name it carries, the licence and the destination'],
            ['Without a public name', 'Publish stays off until you give one'],
            ['Storage', 'What you publish counts toward your own'],
          ],
          pic: panel('Publish to the Store', 'A public copy anyone can find, use and remix. “Friday numbers” stays private.', [row({ g: 'user', title: 'Public byline', meta: 'Ana, Rye & Co.' }), row({ g: 'tag', title: 'Licence', sub: 'Anyone can use and adapt it, with credit to you', meta: 'CC BY 4.0' }), row({ g: 'key', title: 'Removed first', sub: '2 keys, 1 computer name', meta: 'Never leaves your Home' }), row({ g: 'eye', title: 'What gets published', sub: 'The exact copy people will open' })], `${btn('Cancel')}${btn('Publish', 'primary')}`),
          cap: 'You see the copy before anybody else does.',
        },
        {
          title: 'Versions that don’t move under your feet',
          claim: 'A published version never changes',
          body: 'Changing the content publishes another version. Changing the title, the text, the pictures or the licence doesn’t. Your copy remembers which version it came from, and asks the original only when you open it or press Check now.',
          specs: [
            ['Not edited', 'Update replaces the copy in one press'],
            ['Edited', 'Compare, then replace, or add the newer one separately'],
            ['An agent wants to update', 'You review it before anything changes'],
            ['Source not reachable', 'Said in one line; your copy opens as always'],
          ],
          pic: panel('Friday numbers', 'You changed it, and its source changed too', [row({ g: 'user', title: 'Yours', sub: 'Your shop, your recipients', meta: 'from version 3' }), row({ g: 'sparkle', title: 'The original', sub: 'One more step: compare with last year', meta: 'Version 4' })], `${btn('Keep mine as a separate copy')}${btn('Replace my changes', 'primary')}`),
          cap: 'Both choices, before anything is replaced.',
        },
        {
          title: 'Who looks after a Store',
          claim: 'Published first, checked when needed',
          body: 'A listing is there as soon as you publish it. Anybody can report one. Whoever runs that Store decides, gives a reason, and the publisher can answer. Copies people already have are never deleted from their Accounts.',
          specs: [
            ['Verified', 'Granted to one listing and one version by the people who run that Store'],
            ['Restricted', 'Out of the Store, with a reason, until it is settled'],
            ['Copyright', 'A notice and a counter-notice have their own way'],
            ['Recorded', 'Every decision, in the Home’s Activity'],
          ],
          pic: panel('Report “Friday numbers”?', 'The creator isn’t told who reported it', [row({ g: 'shield', title: 'Harmful or unsafe', sub: 'Steps that steal secrets, or anything unsafe to use' }), row({ g: 'user', title: 'Impersonation', sub: 'Pretends to be another person, Team or project' }), row({ g: 'copy', title: 'Copyright', sub: 'It copies your work without permission' })], `${btn('Cancel')}${btn('Send report', 'primary')}`),
          cap: 'One report, one person who looks at it.',
        },
        {
          title: 'From the command line, and by agents',
          claim: 'The same steps, the same questions',
          body: 'The Store is made of ordinary Actions, so the CLI and your agents use what the app uses. An agent can look around freely. Before it publishes, updates or installs something, it asks you, unless you’ve decided otherwise.',
          specs: [
            ['Sources', '<code>happier registries</code>'],
            ['Skills', '<code>happier skills</code>'],
            ['Your listings', '<code>store.listing.mine</code>, as JSON'],
            ['What an agent may do', a('/features/actions', 'Your approval settings')],
          ],
          pic: panel('Sources', 'Where your Store looks', [row({ g: 'globe', title: 'Happier Community', sub: 'Built in', meta: 'On' }), row({ g: 'server', title: 'Rye & Co.', sub: 'Your Home’s own Store', meta: 'On' }), row({ g: 'branch', title: 'rye/skills', sub: 'A private repository, with your sign-in', meta: 'On' })]),
          cap: 'Your list of sources belongs to your Account.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about the Store',
      items: [
        ['Do I need to write code to publish something?', 'No. Workflows, crews, Bots, designs, themes, prompts, Roles, presets, boards and widgets are published from their Share button. Only plugins are code; they have <a href="/features/extensibility#publish">their own way</a>.'],
        ['Can somebody see my keys or my files when I publish?', 'No. Secrets, the names of your computers, your folders, comments and discussions are taken out before the copy is made. You then read the exact copy that will be public, and you can stop there.'],
        ['What if I’m the only one who should have it?', 'Then do nothing. What you make is private until you share it. You can share it with one person or with a Team without ever putting it in the Store.'],
        ['Is it safe to use what a stranger published?', 'Read it first, and the page makes that easy: every step of a workflow and every file of a skill is there. Your copy runs with your own accounts on your own computer, so nothing starts before you say so. Plugins are code and are trusted with more; Happier shows who published one and what it can access before it is installed.'],
        ['Does a workflow I copied start running?', 'No. Its Automations stay off until you turn them on.'],
        ['The person who made it deleted it. What now?', 'You keep your copy, and it goes on working. You just get no newer versions.'],
        ['Will an update overwrite what I changed?', 'Never without asking. If you changed your copy, you see both versions and choose: replace yours, or keep it and add the newer one beside it.'],
        ['Can I sell what I make?', 'The Store has no checkout. It is a place to give and to take, under the licence you choose.'],
        ['Can my company have its own Store?', 'Yes. Whoever runs your Home switches it on, and it appears in everybody’s app under your Home’s name. Listings there are plain copies on that server, so everybody who can reach it can read them. For something only one Team should see, share it with the Team.'],
        ['I run Happier on my own server. Do I still get the Store?', 'Yes. The Happier Community and the public sources are there, and you can turn any of them off. To publish to the Community, connect your Happier Cloud account.'],
        ['What is the difference between this page and the Store?', '<a href="/store">The Store</a> is where you look and choose. This page tells how taking, changing, updating and giving back works.'],
        ['Where do likes and followers show?', 'On the listing. To like something or to follow its maker, sign in in the app; the button on the web takes you to the right place.'],
      ],
    },
  ],

  close: {
    title: 'It works for you? Somebody is looking for&nbsp;it.',
    text: 'Join the 0.3 Alpha, take one, and leave one.',
  },
};
