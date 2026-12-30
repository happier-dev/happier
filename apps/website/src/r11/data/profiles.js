// Public profiles: a page at your username that shows how much you build with agents, and never what. A live scene opens each chapter
// (../scenes/profiles); the page to try, the README and the settings screens are the real ones.
// What the page may say, from apps/docs accounts/public-profiles.mdx and packages/protocol/src/account: the default public items
// (DEFAULT_PUBLIC_PROFILE_POLICY_V1), the starting layouts (publicProfileWidgetPresetsV1.ts), what each chart needs (projectPublicProfile.ts)
// and the snippets (buildPublicProfileEmbed). Money, efficiency and coach widgets are not profile-eligible, so none appear here.
import { row as auiRow, group as auiGroup, toggle as auiToggle, btn as auiBtn } from '../engines/aui.js';
import { facts } from '../scenes/markup.js';
import * as courgettes from '../scenes/profiles/courgettes.js';
import * as badges from '../scenes/profiles/badges.js';
import * as designs from '../scenes/profiles/designs.js';
import * as figure from '../scenes/profiles/figure.js';
import * as layouts from '../scenes/profiles/layouts.js';
import * as peacock from '../scenes/profiles/peacock.js';
import * as shadow from '../scenes/profiles/shadow.js';
import * as slides from '../scenes/profiles/slides.js';

// The app's own settings, with its English strings.
const CONTROL_SHEET = `<div class="aui pp-sheet"><div class="aui-body">
  ${auiGroup({
    title: 'Your page',
    rows: [
      auiRow({
        title: 'Link',
        sub: 'happier.dev/@mira',
        right: auiBtn('Open page'),
      }),
      auiRow({
        title: 'Status',
        sub: 'Published · synced 2 h ago',
        right: auiBtn('Sync now'),
      }),
      auiRow({
        title: 'Handle',
        sub: '@mira · also your username for Friends',
        right: auiBtn('Change'),
      }),
    ],
  })}
  ${auiGroup({
    title: 'Search engines',
    rows: [
      auiRow({
        title: 'Let search engines index your page',
        sub: 'Off: people reach it only through its link',
        right: auiToggle(false),
      }),
    ],
  })}
  ${auiGroup({
    title: 'Pause or remove',
    rows: [
      auiRow({
        title: 'Pause profile',
        sub: 'Keeps your link; visitors see a paused page',
        right: auiBtn('Pause'),
      }),
      auiRow({
        title: 'Unpublish',
        sub: 'Deletes the public record and its badges',
        right: auiBtn('Unpublish…', 'danger'),
      }),
    ],
  })}
</div></div>`;

const MODERATION_SHEET = `<div class="aui pp-sheet"><div class="aui-body">
  ${auiGroup({
    title: 'Public profile',
    desc: 'Their page on this Home’s public address. Restricting takes it down for everyone and shows them your reason.',
    rows: [
      auiRow({ g: 'user', title: 'Mira Okafor', sub: '@mira · Published' }),
      auiRow({
        g: 'lock',
        title: 'Restrict page',
        sub: 'Visitors see an unavailable page',
        right: auiBtn('Restrict', 'danger'),
      }),
      auiRow({
        g: 'tag',
        title: 'Reclaim username',
        sub: 'Frees @mira and unpublishes the page',
        right: auiBtn('Reclaim…'),
      }),
    ],
  })}
  ${auiGroup({
    title: 'Activity',
    rows: [
      auiRow({
        g: 'clock',
        title: 'Public profile restored',
        sub: 'By Sam · “Report reviewed, no issue”',
        meta: 'Yesterday',
      }),
    ],
  })}
</div></div>`;

export default {
  docs: 'https://docs.happier.dev/accounts/public-profiles',

  look: 'scenes',
  styles: ['scenes', 'stage'],

  hero: {
    layout: 'center',
    title: 'Show off.<br>Keep the rest&nbsp;private.',
    lede: 'A public page that shows how much you build with agents: your days, your agents, your streaks. You pick every chart and every figure. Prompts, code, file paths and private repositories are never part of&nbsp;it.',
    scene: peacock.html,
    mount: peacock.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'try',
      title: 'Pick a layout.<br>Choose what stays&nbsp;private.',
      lede: 'Four starting layouts of one made-up profile. A chart only appears when every item it needs is public, and turning an item off takes it off the page, the JSON, the badges and the&nbsp;card.',
      html: layouts.html,
      mount: layouts.mount,
    },
    {
      type: 'custom',
      id: 'charts',
      title: 'Ninety days.<br>Sixteen ways to show&nbsp;them.',
      lede: 'Your public page has the charts of your private Usage page, drawn by the same components. Each one reads only the items you made&nbsp;public.',
      html: slides.html,
      mount: slides.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'cards',
      title: 'Your streak,<br>in your&nbsp;README.',
      lede: 'Badges for tokens, agent time, merged PRs, streak and peak parallel, and a card with your name and three figures. They read the page you published, so a hidden figure stops rendering instead of showing an old&nbsp;number.',
      html: badges.html,
      mount: badges.mount,
    },
    {
      type: 'custom',
      id: 'what-is-public',
      title: 'They see you’re busy.<br>Not with&nbsp;what.',
      lede: 'A profile shows activity, not content. It is prepared from your usage counters and shown to you before you publish&nbsp;it.',
      html: shadow.html + facts([
        ['Left out before anybody asks', 'Money, prompts, file paths, private repository names and known Team usage never reach the page.'],
        ['What starts on', 'Your name, totals, streaks, activity levels and agent mix. Bio, links, hours of the week and projects start off.'],
        ['Levels, not amounts', 'The calendar shows how busy a day was, and not how much you did.'],
        ['A gap is a gap', 'Missing data shows as unavailable, never as a measured zero.'],
      ]),
      mount: shadow.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'shared',
      title: 'Help yourself.<br>There’s&nbsp;more.',
      lede: 'What you publish to the Store can stand on your page, too: workflows, Bots, crews, themes, prompts, designs. Your busy days show that you build. This shows what others can have from&nbsp;it.',
      html: courgettes.html + facts([
        ['It keeps itself up to date', 'Add the block once. What you publish later appears there with its picture, how many use it and how many like it.'],
        ['From your page to a copy', 'A card opens the listing in the Store. There people read it, take a copy of their own, like it, and follow you.'],
        ['Only what you published', 'Drafts, private things and what you share with your team never stand here. You choose the block, and you can take it off again.'],
        ['Yours is one of many', 'See what other people bring, and who they are. <a href="/community">Meet the community</a>'],
      ]),
      mount: courgettes.mount,
    },
    {
      type: 'custom',
      id: 'published-designs',
      label: 'Showcase the designs you publish to the Store',
      html: `<div class="ed-spot ed-spot--flip"><div class="ed-spot__text" data-quiet><h3 id="published-designs-h">Your best designs, on the same&nbsp;page.</h3><p>Showcase the designs you publish to the Store: pin designs and design systems to your <code>@handle</code> page.</p><ul class="ed-spot__pts"><li>Visitors open a card’s Store listing, check the licence, and import an editable copy into their own Happier workspace.</li><li>Every item is opt-in: private Works, drafts and team projects never appear on your profile.</li></ul><a class="ed-quiet" href="/features/design#community-sharing">See how Design sharing works <span class="arrow" aria-hidden="true">→</span></a></div><figure class="ed-spot__fig"><div class="ed-plate ed-spot__stage">${designs.html}</div></figure></div>`,
      mount: designs.mount,
    },
    {
      type: 'custom',
      id: 'privacy',
      title: 'You hold the pump.<br>And the&nbsp;plug.',
      lede: 'Your page is off until you publish it. Before that you see it as everybody will: the facts, the exact picture and the public&nbsp;address.',
      html: figure.html + facts([
        ['One switch, everywhere', 'Turn an item off and it is gone from the page, the JSON, the badges and the card.'],
        ['Drafts stay yours', 'Changes to layout and look are private until you Apply them, and Undo can put the previous edition back.'],
        ['The daily refresh is modest', 'It updates the figures you already allowed, removes links confirmed no longer public, and keeps previously published links when the host can’t answer. Resume checks selected projects before making a paused page public.'],
        ['What you can’t take back', 'Copies somebody saved or pasted elsewhere can’t be recalled. So review before you publish.'],
      ]),
      mount: figure.mount,
      bleed: true,
    },
    {
      type: 'spotlights',
      id: 'how',
      label: 'Your settings, and moderation on your Home',
      items: [
        {
          id: 'your-settings',
          title: 'Every switch in one&nbsp;place.',
          text: 'Your link, its status, the username you share with Friends, and whether search engines may find the page.',
          points: ['One period for every number, badge and card: the last 90 days', 'Search engines are asked to skip it until you say otherwise', 'Pause keeps your link; Unpublish deletes the public record and its badges'],
          pic: { html: CONTROL_SHEET, ar: 0.98, w: 520, alt: 'Public profile settings: link, status, handle, search engine indexing off, and Pause or Unpublish.' },
        },
        {
          id: 'moderation',
          flip: true,
          title: 'Moderation that stays on your&nbsp;Home.',
          text: 'On a self-hosted Home, admins can restrict or restore an Account’s profile with a reason, from that person’s page in Home administration. The change is recorded in Activity, and ordinary Account changes cannot undo it. Reclaiming a username is a separate, deliberate step.',
          points: [
            'Report on a public page opens your Home’s operator contact',
            'Restricting a profile leaves the Account and username intact',
            'Operators can switch public profiles off for the whole Home',
          ],
          pic: { html: MODERATION_SHEET, ar: 1.15, w: 520, alt: 'Home administration: Restrict page and Reclaim username for one account, with the change recorded in Activity.' },
        },
      ],
    },
    {
      type: 'gets',
      id: 'gets',
      title: 'Four ways to&nbsp;share.',
      lede: 'The shape of your work, not the work&nbsp;itself.',
      items: [
        {
          icon: 'homes',
          href: '#try',
          title: 'A public page at your username',
          text: 'Pick a starting layout, then the charts you like. Off until you review the page and choose Publish.',
        },
        {
          icon: 'image',
          href: '#cards',
          title: 'A card and badges',
          text: 'Drop a badge in a README or the card in a post. They read the page you published, never your private Usage.',
        },
        {
          icon: 'bookmark',
          href: '/features/boards',
          title: 'Snapshots for your team',
          text: 'Want your team to see it rather than the internet? Post a fixed snapshot to a shared board instead.',
        },
        {
          icon: 'lock',
          href: '#privacy',
          title: 'Private by default',
          text: 'Hide any item everywhere at once, pause the page, or unpublish it. Nothing goes public on its own.',
        },
      ],
    },
    {
      type: 'extras',
      id: 'details',
      title: 'Small things that keep it&nbsp;honest.',
      items: [
        {
          icon: 'palette',
          title: 'Your layout, your look',
          text: 'Arrange blocks and pick a background. Changes stay private until you Apply them.',
        },
        {
          icon: 'image',
          title: 'Pictures you check first',
          text: 'Picking and previewing an image happens on your device. Publish shows the exact image that will be public.',
        },
        {
          icon: 'team',
          title: 'One username with Friends',
          text: 'Profiles and Friends share your username. Rename it and the page moves with you.',
        },
        {
          icon: 'lock',
          title: 'Your encryption is untouched',
          text: 'The public page is a separate copy. Publishing never changes your Account encryption or uploads keys.',
        },
        {
          icon: 'gauge',
          title: 'Lower bounds are labelled',
          text: 'A total built only from measured parts is marked as a lower bound, not rounded into a claim.',
        },
        {
          icon: 'search',
          title: 'Not indexed by default',
          text: 'Pages ask search engines to skip them. Anyone with the link can still read them.',
        },
        {
          icon: 'heart',
          title: 'Supporter ring',
          text: 'Supporters can show a ring and label on their profile. It is its own item, so it can stay off.',
        },
        {
          icon: 'markdown',
          title: 'Paste-ready snippets',
          text: 'Copy a badge or card as a URL, Markdown, HTML or a picture tag that follows light and dark.',
        },
        {
          icon: 'bookmark',
          href: '/features/boards',
          title: 'Team snapshots on Boards',
          text: 'A snapshot keeps its as-of time and never reads again. Good for a weekly review.',
        },
      ],
    },
    {
      type: 'faq',
      id: 'faq',
      title: 'What people ask before they&nbsp;publish',
      items: [
        [
          'Does choosing a username make my profile public?',
          'No. A username on its own publishes nothing. Your page goes live only after you review the prepared edition and choose Publish.',
        ],
        [
          'Can visitors see my code, prompts or repositories?',
          'Prompts, replies, code, file paths and money are never part of a profile. Projects start off; when you add some, Happier checks each repository and leaves out the ones it knows are private, telling you how many it skipped.',
        ],
        [
          'Does work for my company show up?',
          'Usage through a Happier Team or a confirmed company subscription is left out. Other usage, including API-key usage and imported history with unknown ownership, counts the same way it does on your private Usage page.',
        ],
        [
          'Could someone work out my exact numbers?',
          'The charts show activity levels, not amounts, but they do reveal which days and hours you were active. A weekly agent mix next to public token totals can let someone estimate amounts, so switch off whichever you would rather keep vague.',
        ],
        [
          'What happens when I unpublish?',
          'The public edition is erased, and the page, JSON, badges and card stop serving it. Your username and private drafts stay. Copies someone already saved, pasted into a README or unfurled in a chat cannot be pulled back.',
        ],
        [
          'Does it work on a self-hosted Home?',
          'Yes, once the operator sets a public address and a report contact. Operators can also switch public profiles off for the whole Home and moderate individual profiles from Home administration.',
        ],
      ],
    },
  ],

  close: {
    title: 'Share your streak. Keep your source.',
    text: 'A public page, a card and badges built from your real usage, with a switch for every item and nothing published until you say so.',
    gaTitle: 'Share your streak. Keep your source.',
    gaText:
      'A public page, a card and badges built from your real usage, with a switch for every item and nothing published until you say so.',
  },
};
