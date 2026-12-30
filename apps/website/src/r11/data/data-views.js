// Shared data (/features/data-views): one checked number that a team, its boards, its reports and its agents all read. A live scene opens
// each chapter (../scenes/data-views): a jar of money everybody has another guess about, a hen house, a herd of elephants, a snail in
// its bed. Truth: .project/plans/2026-12-06-agent-native-bi/PLAN.md F1–F5 and 2026-12-02-native-analytics/PLAN.md F2–F5. Verified belongs
// to one exact version: an edit is a draft and nobody else sees it. The pictures are frames of the approved lab
// data-views-1206, and every scene uses their numbers. Writing SQL belongs to Databases (its three parrots tell the short version of this
// page), collecting events to Insights, arranging widgets to Boards and schedules to Workflows: this page links to them.
import * as hens from '../scenes/data-views/hens.js';
import * as herd from '../scenes/data-views/herd.js';
import * as jar from '../scenes/data-views/jar.js';
import * as snail from '../scenes/data-views/snail.js';
import { facts } from '../scenes/markup.js';
import { bellLink } from '../scenes/tell-me-when/count.js';

const FULL = [2880, 1800];
const pic = (id, crop, alt, mcrop) => ({ r11: `data-views/${id}`, size: FULL, crop, mcrop, alt });

export default {
  look: 'scenes',
  styles: ['scenes'],
  hero: {
    layout: 'center',
    title: 'One number<br>everyone can trust.',
    lede: 'Someone checks it once. Then your boards, your reports and your agents all read that same version, and anyone can see where it comes from.',
    scene: jar.html,
    mount: jar.mount,
  },

  sections: [
    {
      type: 'tabs',
      id: 'start',
      title: 'You have an answer.<br>Make it everyone’s.',
      lede: 'Turn it into a number your team can use: SQL on your own database, or a chart of how people use your product.',
      railLabel: 'Where the number starts',
      items: [
        {
          id: 'query',
          label: 'From a query',
          icon: 'database',
          title: 'A query you already run',
          text: 'Write it yourself or have an agent draft it, then look at the result as a table or a chart. A month that isn’t over yet is dashed, so nobody reads it as a drop.',
          points: ['PostgreSQL, MySQL and SQLite, and ClickHouse, BigQuery or DuckDB through a plugin.', 'Values like a start date stay adjustable.'],
          pic: pic('query', [1264, 286, 1596, 1196], 'MRR by month: the SQL, Verified by Nora Vance on 2 December, and its chart with December dashed at $48,210 after 6 of 31 days.', [1264, 290, 1596, 1190]),
        },
        {
          id: 'product',
          label: 'From a product chart',
          icon: 'chart',
          title: 'No SQL needed',
          text: 'Save a trend, a breakdown or a funnel from Insights as it is, with its dates and its release comparison.',
          points: ['Compares the same days, never a full week with half of one.', 'The release that changed it stays marked.'],
          pic: pic('ask', [650, 90, 1440, 1140], 'Insights for acme-web in production: checkout conversion at 3.6% after v1.4.2, and the checkout funnel with Save view.', [650, 560, 1440, 684]),
        },
        {
          id: 'verify',
          label: 'Check it once',
          icon: 'check',
          title: 'Verified means a person checked this version',
          text: 'Give it a name, say what it answers and mark it Verified. Change the query later and the change is a draft, while the checked version stays what others read.',
          points: ['Everyone sees who checked it and when.', 'Retire an old one, and it says so wherever it’s used.'],
          pic: pic('save', [880, 78, 1120, 1290], 'Save this query: the name, what it answers, who can use it, Verified switched on, and whether it runs on your MacBook Pro or on Happier Cloud.'),
        },
      ],
    },

    {
      type: 'custom',
      id: 'use-it',
      title: 'Ask any number<br>where it comes from.',
      lede: 'On a board, every widget names its source. “Where does this come from?” is one press away.',
      html: hens.html,
      mount: hens.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'on-a-board',
      label: 'On a board',
      items: [
        {
          id: 'board',
          wide: true,
          title: 'Put it where the team<br>already looks.',
          text: 'The same numbers on a real board, beside your sessions and tasks.',
          points: [
            '<span><b>One filter for the board</b>. Change the dates once, and every widget that uses dates follows.</span>',
            '<span><b>Fair comparisons</b>. Six days of December stand next to six days of November.</span>',
            '<span><b>The number, not the keys</b>. People see the result their access allows, never your database password.</span>',
          ],
          link: { href: '/features/boards#widgets', label: 'More on boards and widgets →' },
          pic: {
            ...pic('board', [640, 90, 2232, 1180], 'The Business board: MRR at $48,210, signups at 1,284, checkout conversion at 3.6% in amber, MRR by month and the largest teams, each with its source.'),
            narrow: { r11: 'data-views/board-phone', size: [780, 3440], crop: [40, 596, 700, 1010], alt: 'The Business board on a phone: MRR at $48,210, signups at 1,284 and checkout conversion at 3.6%, below 4% since Tuesday.' },
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'same-days',
      title: 'This week looks small.<br>It’s only days old.',
      lede: 'So Happier compares the same days, never a full week with half of one.',
      html: herd.html + facts([
        ['Dashed until it’s over', 'A month that is still running is drawn as a dashed line, so nobody reads it as a drop.'],
        ['MRR, 6 of 31 days', '$48,210 in December so far, up 6.1% on the same 6 days in November.'],
        ['The release that changed it', 'It stays marked on the chart, with its own before and after.'],
      ]),
      mount: herd.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'ask-it',
      label: 'In a conversation',
      items: [
        {
          id: 'ask',
          flip: false,
          title: '“Why did conversion drop?” Ask it right there',
          text: 'Ask beside the chart, and the agent already knows which view, which dates and which release you’re looking at. It reads the checked numbers first and shows what it used.',
          points: [
            '<span><b>It reads with your access</b>. What you can’t open, it can’t either.</span>',
            '<span><b>The answer leads somewhere</b>. Open a session to fix it, or set an alert for next time.</span>',
          ],
          link: { href: '/features/insights#investigate', label: 'Let an agent look into a drop →' },
          pic: pic('ask', [2122, 84, 758, 1110], 'Claude answers why conversion dropped: a required postcode field in v1.4.2 that Safari’s autofill leaves empty. It lists the view, the verified query and the release diff it used, with Open a fix session.', [2122, 84, 758, 1110]),
        },
      ],
    },

    {
      type: 'custom',
      id: 'hear-about-it',
      title: 'Hear about it<br>when it leaves its bed.',
      lede: 'An alert for the day a number isn’t where it usually is. Try it on last month before you turn it on.',
      html: snail.html + facts([
        ['A limit, a change, or “looks unusual”', 'Under 4%, more than last week at the same time, or outside its usual range for the last 4 weeks.'],
        ['Right the first time', 'Before you save it, you see when it would have told you in the last 30 days.'],
        ['You hear when it’s over, too', 'One message when it recovers.'],
      ]) + `<p class="ed-more">${bellLink('Any number or list, not only shared ones →')}<a href="/use-cases/one-trusted-number">Three people, one number: follow the story →</a></p>`,
      mount: snail.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'alerts-and-reports',
      label: 'Alerts and reports',
      items: [
        {
          id: 'alert',
          flip: true,
          title: 'Say when, who hears it, and what happens then',
          text: 'Pick a limit, a change, or “looks unusual”. Before you save it, you see when it would have told you in the last 30 days, so it’s right the first time.',
          points: [
            '<span><b>Then an agent can look into it</b>. It starts with the alert and the view attached.</span>',
            '<span><b>You hear when it’s over, too</b>. One message when it recovers.</span>',
          ],
          link: { href: '/features/workflows#sentence', label: 'What else can start a Workflow →' },
          pic: pic('alert', [880, 256, 1120, 1276], 'When should we tell you? Looks unusual, on Normal: would have told you once in the last 30 days, on Tuesday. Tell #growth, check every hour, then ask an agent to look into it.', [880, 300, 1120, 740]),
        },
        {
          id: 'report',
          flip: false,
          title: 'Monday’s numbers, in the message itself',
          text: 'Send a board to email or Slack on a schedule. Each number arrives with its chart, its change and its source, as it stood when it was sent.',
          points: [
            '<span><b>Names stay home</b>. A widget that would send customer names is off until you tick it.</span>',
            '<span><b>Your laptop can be closed</b>. Let Happier Cloud run it, or keep it on your own computer.</span>',
          ],
          link: { href: '/features/always-on', label: 'What runs while you’re away →' },
          pic: pic('report', [878, 80, 1124, 1210], 'Send Business every Monday at 09:00 to team@kestrel.dev and #growth: MRR, Signups, Checkout conversion and MRR by month are ticked, Largest teams, which would send team names, is not.'),
        },
      ],
    },

    {
      type: 'contrast',
      id: 'who',
      title: 'Who sees it. Who checks it.<br>Where it runs.',
      lede: 'Sharing a number never hands out the database behind it.',
      columns: [
        { label: 'Who can read it', items: ['Just you, a group or your Team', 'Only what their own access allows', 'Agents read as the person who asked'] },
        { label: 'Who can check it', items: ['The person who owns the query', 'Someone who can only read it can’t', 'Their name stays on that version'] },
        { label: 'Where it runs', items: ['On your computer: the login never leaves it', 'On Happier Cloud: works while you’re away', 'Cloud asks before it uses a read-only login'] },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about shared data',
      items: [
        ['What happens when someone edits a verified query?', 'The edit becomes a draft with its own version number. Boards, reports and agents keep reading the checked version, and the old one stays in the history.'],
        ['Who can mark a number as Verified?', 'The owner of the query, if they may also change data in that database. Teammates who can only read the number can use it, and they see who checked it. The mark gives nobody extra access.'],
        ['Do I need SQL?', 'No. Any trend, breakdown or funnel in <a href="/features/insights">Insights</a> can become a shared number. For your own tables, ask an agent to write the query and read it before you save.'],
        ['Can a report run while my computer is off?', 'Yes, when you let Happier Cloud run it. It needs a PostgreSQL or MySQL database it can reach from the internet with a read-only login you approve, or numbers from Insights. On a Home you run yourself, it also needs a private Broker. Everything else waits for your computer.'],
        ['What does it cost to run a query on BigQuery?', 'Happier asks BigQuery for an estimate before the query runs, and shows what it used afterwards. For alerts and reports, choose whether paid queries run freely, run up to an amount you set, or wait for you.'],
        ['Is this a separate dashboard tool?', 'No. The number lives in <a href="/features/databases">Databases</a> or Insights, the dashboard is a <a href="/features/boards">board</a>, and alerts and reports are <a href="/features/workflows">Workflows</a> you can open and change.'],
      ],
    },
  ],

  close: {
    title: 'Agree on<br>the number once.',
    text: 'Join the 0.3 Alpha and share the first one with your team.',
  },
};
