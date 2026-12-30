// Shared access (/features/shared-access): people and agents may use what you pay for or hold the key to, and nobody gets the key. A live scene opens
// each chapter (../scenes/shared-access): Rapunzel, a barbecue, cuckoo clocks, a firework, bumper cars, a garden hose, a farewell party and glitter.
// What the page may say: docs/accounts/team-credentials, team-credential-external-api, teams (own cloud account), session-sharing, extras/database-workbench
// and docs/deployment.md (Who may deploy). Three things are never one: used through Happier (limits hold), given away (they don't), and tools outside
// Happier (not end-to-end encrypted, requests only). "The key" is never said to stay when a saved secret is shared: that is giving the value.
import { btn, group, meter, row, seg, sheet as auiSheet } from '../engines/aui.js';
import { facts, logo } from '../scenes/markup.js';
import * as cars from '../scenes/shared-access/cars.js';
import * as cuckoo from '../scenes/shared-access/cuckoo.js';
import * as firework from '../scenes/shared-access/firework.js';
import * as glitter from '../scenes/shared-access/glitter.js';
import * as grill from '../scenes/shared-access/grill.js';
import * as hose from '../scenes/shared-access/hose.js';
import * as party from '../scenes/shared-access/party.js';
import * as shareSheet from '../scenes/shared-access/sheet.js';
import * as tower from '../scenes/shared-access/tower.js';

/** A scene and what else is true about it. */
const scene = (s, list) => ({ html: `${s.html}${facts(list)}`, mount: s.mount, bleed: true });
const a = (href, text) => `<a href="${href}">${text}</a>`;

/** What people look for: one line for each thing you can let somebody use. [name, logos, what they do, what they never see, where it runs] */
const TABLE = [
  ['Model plans, API keys and gateways', ['vercel', 'openrouter', 'anthropic'], 'Run the models you allow, in the agents they already use, up to the limit you set.', 'The key or the sign-in behind it.', 'The request leaves from the computer that holds the key.'],
  ['Account pools', ['claude', 'codex'], 'Use whichever of your accounts has something left.', 'The sign-ins of the accounts in it.', 'The same computer, or the next free one of a pool of computers.'],
  ['Deployments', ['vercel', 'cloudflare'], 'Put a version online, roll back, read the log. For each environment you say who.', 'Deploy keys and the app’s secrets. They read names, never values.', 'The computer that deploys. Theirs only presses the button.'],
  ['Databases of an app', ['postgres', 'mysql'], 'Look, ask and, if you allow it, change rows.', 'The database login.', 'The query runs where the app’s database access is kept.'],
  ['Your Team’s cloud account', ['hetzner', 'digitalocean', 'e2b'], 'Start a computer, up to their hours in a month.', 'The provider’s key. The operator of your Home could technically use it.', 'At the provider you pay. Every computer is on your list.'],
  ['One of your computers', ['apple', 'linux', 'windows'], 'Start their own sessions there, with their own accounts.', 'Your sign-ins: their agents never start with yours. Do this with people you trust; it isn’t a sandbox.', 'On that computer.'],
  ['Code hosting and channels', ['github', 'slack', 'telegram'], 'Let an Action use a shared account, or write to a Bot you set up.', 'The account’s token.', 'The computer with the connection.'],
  ['Tools outside Happier', ['openai'], 'Use a shared model account from an editor, a script or CI, with a key of their own.', 'Your provider’s key.', 'Through your Home, which can read these requests. They aren’t end-to-end encrypted.'],
];
const table = `<table class="sa-t"><thead><tr><th scope="col">What you share</th><th scope="col">What they can do</th><th scope="col">What they never see</th><th scope="col">Where it runs</th></tr></thead><tbody>${TABLE.map(([name, marks, can, never, where]) => `<tr><th scope="row"><i>${marks.map(logo).join('')}</i><br>${name}</th><td data-h="They can">${can}</td><td data-h="They never see">${never}</td><td data-h="It runs">${where}</td></tr>`).join('')}</tbody></table>`;

/** A sheet of the app beside a technical detail. */
const panel = (title, sub, rows, acts = '') => ({ html: auiSheet(title, sub, `${group({ rows })}${acts ? `<div class="aui-acts">${acts}</div>` : ''}`), ar: 1.3, w: 560 });

export default {
  docs: 'https://docs.happier.dev/accounts/team-credentials',

  look: 'scenes',
  styles: ['scenes', 'shared-access'],

  hero: {
    layout: 'center',
    title: 'Let them in.<br>Keep the&nbsp;key.',
    lede: 'Let your team use your AI Gateway key, your deploy account, your databases and your cloud, within the limits you set. Nobody gets the key&nbsp;itself.',
    scene: tower.html,
    mount: tower.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'models',
      title: 'Everybody eats.<br>One person holds the&nbsp;tongs.',
      lede: 'Share your Vercel AI Gateway key, an OpenRouter key or a plan with the whole team. You choose the models and how much each of them may&nbsp;have.',
      ...scene(grill, [
        ['Which models, for whom', 'Allow some models and leave out the expensive ones. Cap the reasoning effort. Give it to everybody, a group or one person.'],
        ['In the agents they use', 'They pick the model in the same picker as always. It says who shared it, and nobody has to paste anything.'],
        ['Who had what', 'Usage shows requests, tokens and cost by person, model, session and day, and saves as CSV.'],
        ['Friends, too', `Without a Team, share an account with an accepted friend. They see your name on it. ${a('/features/providers#one-for-all', 'One gateway for a whole team')}`],
      ]),
    },

    {
      type: 'custom',
      id: 'share-sheet',
      title: 'Two choices.<br>The app says which is&nbsp;which.',
      lede: 'Let them use it, or give them the value. Every share asks, and explains it in one line before you&nbsp;press.',
      html: `${shareSheet.html}${facts([
        ['Using is the default', 'A shared account or gateway is used through the computer that holds it. Giving the key away is never switched on by itself, also not by a Team admin.'],
        ['One of your computers, or several', 'If only one is on, Happier picks it. Choose a pool of computers, and one can rest while another answers.'],
        ['If it is off', 'They see that the computer can’t be reached. Nothing is lost, nothing has to be set up again, and nobody is moved to another account in secret.'],
        ['Agents may help', 'An agent can suggest a share or a limit. You see the account, the Team and what they get, and you decide.'],
      ])}`,
      mount: shareSheet.mount,
    },

    {
      type: 'custom',
      id: 'deployments',
      title: 'They press the button.<br>You keep the&nbsp;matches.',
      lede: 'Whoever you choose can put a new version online. The computer that holds the key does it, and theirs never sees&nbsp;it.',
      ...scene(firework, [
        ['For each environment', 'Project managers, everyone in the project, or chosen people. Everybody for staging, two for production.'],
        ['A computer, or a shared account', 'On your own server, that computer holds the secrets. On Vercel or Cloudflare, share the account with your Team first: a personal one only deploys for its owner.'],
        ['Agents ask first', 'An agent that wants to deploy waits for a yes from somebody who may.'],
        ['The history knows', `Who deployed what, when, and how it went. ${a('/features/deployments#who-may-deploy', 'Who may deploy')}`],
      ]),
    },

    {
      type: 'custom',
      id: 'databases',
      title: 'Ask it anything.<br>Except the&nbsp;password.',
      lede: 'The question goes to the computer that holds the login. The answer comes back, for you and for your&nbsp;agents.',
      ...scene(cuckoo, [
        ['Look, or change', 'For the database of an app you choose who may edit rows. Everybody else in the project can look.'],
        ['Agents have a level of their own', 'None, read, or write after asking. An agent never gets further than the person it works for.'],
        ['A login that can only read', `Share a database connection, and the database makes a second login for the Team. Yours stays with you. ${a('/features/databases#read-only-login', 'How that works')}`],
        ['And for keys in general', `Agents know the name of a secret. If a value slips into the chat, it is blanked out. ${a('/features/secrets', 'Credentials and secrets')}`],
      ]),
    },

    {
      type: 'custom',
      id: 'computers',
      title: 'Everybody drives.<br>Nobody gets the&nbsp;fairground.',
      lede: 'Your team starts cloud computers on the account you already pay. They never see its login, and you see every computer that&nbsp;runs.',
      ...scene(cars, [
        ['Hours for each member', 'The same for everybody, more for some, none for others. Set the most the Team spends in a day and in a month, too.'],
        ['At a limit', 'No new computer starts, and a running one stops when its hour is over. Its files stay.'],
        ['Several providers in order', 'Hetzner first, E2B when it can’t. Pause one, or let it run out while the others go on.'],
        ['Or lend one of your own', `They work there with their own accounts, never with yours. ${a('/features/machines#share', 'Sharing a computer')}`],
      ]),
    },

    {
      type: 'custom',
      id: 'limits',
      title: 'As far as the hose&nbsp;goes.',
      lede: 'Say how much somebody may use in a day, a week or a month. At the limit it ends, and your coffee stays&nbsp;dry.',
      ...scene(hose, [
        ['Requests, tokens or cost', 'Choose what counts. A cost limit needs a known price for every model you allow; if one is missing, Happier says so.'],
        ['For whom', 'The whole share together, each member, a group that shares one limit, or one person.'],
        ['The last one may finish', 'A request that is already running is not cut off, so a day can end slightly above its limit.'],
        ['Change it any time', 'Raise it while they work. Their next request already goes by the new number.'],
      ]),
    },

    {
      type: 'custom',
      id: 'leaving',
      title: 'Sam’s last day.<br>Come to the&nbsp;party.',
      lede: 'Usually somebody spends that evening changing passwords. Sam used everything, and never had a key to give&nbsp;back.',
      ...scene(party, [
        ['One press, everything', 'Take Sam out of the Team, and his next request is refused: models, deployments, databases, another cloud computer.'],
        ['Work in the middle', 'What is already running may finish. An open terminal on a shared computer closes.'],
        ['Keys for his tools', 'Keys you made for Sam’s editor or scripts end with him.'],
        ['What you gave him yourself', 'A secret whose value you shared, or something he got as a friend, is a share of its own. End that one, and change the key at its provider.'],
      ]),
    },

    {
      type: 'custom',
      id: 'give',
      title: 'You can give it away.<br>It’s like&nbsp;glitter.',
      lede: 'Sometimes somebody really needs the key itself. That is a choice of its own, and you make it with your eyes&nbsp;open.',
      ...scene(glitter, [
        ['Named before you say yes', 'The question names everybody who will receive it. If a Team manager picks the people, it says that, too.'],
        ['Sealed on the way', 'On encrypted accounts each person gets a copy sealed for their devices. Your Home stores it and can’t open it.'],
        ['Your limits don’t reach it', 'A key somebody holds works without Happier, so Happier can’t count it or stop it.'],
        ['Or share the place it lives', `A link to 1Password gives away no value: everybody opens it with their own 1Password. ${a('/features/secrets#onepassword', 'Keys in 1Password')}`],
      ]),
    },

    {
      type: 'custom',
      id: 'what-they-see',
      title: 'What they can do.<br>What they never&nbsp;see.',
      lede: 'For everything you can let somebody use.',
      html: table,
    },

    {
      type: 'gets',
      id: 'capabilities',
      title: 'Everything for sharing without giving&nbsp;away.',
      lede: 'In the app on every device, and from the command line.',
      items: [
        { icon: 'key', href: '#models', title: 'One key for the whole team', text: 'AI Gateway, OpenRouter, Anthropic, OpenAI, your own gateway: used by everybody, held by one computer.' },
        { icon: 'sliders', href: '#models', title: 'Allowed models and effort', text: 'Leave out the expensive ones, or allow them for two people.' },
        { icon: 'gauge', href: '#limits', title: 'Limits that hold', text: 'Requests, tokens or cost, by day, week or month, checked on every request through Happier.' },
        { icon: 'chart', href: '#models', title: 'Who used what', text: 'By person, model, session and day, with an export for your own books.' },
        { icon: 'rocket', href: '#deployments', title: 'Deploy without the deploy key', text: 'Choose who may deploy for each environment. One computer does it.' },
        { icon: 'database', href: '#databases', title: 'Ask without the login', text: 'Rows and answers for the people in the project, the login for nobody.' },
        { icon: 'machines', href: '#computers', title: 'Computers on the Team’s account', text: 'Members start them, hours and spending end where you say.' },
        { icon: 'person', href: '#leaving', title: 'Out in one press', text: 'Whoever leaves the Team loses all of it at their next request.' },
        { icon: 'terminal', href: '#under-the-hood', title: 'A key for one tool', text: 'An editor or a CI job gets its own key to a shared model account. End it without touching anything else.' },
        { icon: 'bell', href: '#limits', title: 'You hear about it', text: 'When the Team’s cloud spending reaches its limit, its owners and admins get a notice in the Inbox.' },
      ],
    },

    {
      type: 'extras',
      id: 'where-people-use-it',
      title: 'Afternoons it&nbsp;saves.',
      items: [
        { icon: 'person', href: '/use-cases/onboard-an-engineering-team', title: 'The new colleague', text: 'Joins the Team in the morning, and by coffee has the models, the projects and a computer. No list of keys to ask for.' },
        { icon: 'heart', title: 'The friend who wants to try', text: 'Lend a friend your gateway for the weekend, with a small limit. They see your name on it, and you see what is left.' },
        { icon: 'rocket', href: '/features/deployments', title: 'The designer who fixes a typo', text: 'Puts the preview online alone and asks somebody for production.' },
        { icon: 'chart', href: '/features/data-views', title: 'The number for the meeting', text: 'Asks the shop’s database instead of asking you, and can’t break it.' },
        { icon: 'clock', href: '/features/workflows', title: 'The job at three in the morning', text: 'A workflow can use a shared account if you allow that for this share. It checks again before each run.' },
        { icon: 'terminal', href: '/features/teams#external-api', title: 'The editor that only knows a key field', text: 'Give it a key of its own that works for one shared account and ends when you say.' },
        { icon: 'megaphone', href: '/features/growth', title: 'The person who posts', text: 'Schedules a post with the company’s account. The post waits for a yes, and nobody passes the password around.' },
        { icon: 'server', href: '/features/servers', title: 'The small server in the corner', text: 'Holds the keys and stays on, so your laptop can go home with you.' },
        { icon: 'heart', href: '/use-cases/agents-for-everyone', title: 'The whole company', text: 'Sixty people, most of them not developers, one key and a limit for each group. Follow their first day.' },
        { icon: 'team', href: '/enterprise', title: 'The company with a directory', text: 'Members and groups can come from your directory, so the list of who may do what follows the one you already keep.' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-the-hood',
      title: 'Where the key is,<br>step by&nbsp;step.',
      lede: 'For the person who has to say yes to this.',
      rows: [
        {
          title: 'Used through Happier',
          claim: 'The key stays where it is, and the request comes to it',
          body: 'A member’s agent asks for a model. The Home checks that this person may use this share. The computer the share runs through takes the request, puts the key in and sends it to the provider. What goes back is the answer.',
          specs: [
            ['Checked on each request', 'Current membership, allowed models and formats, reasoning effort, limits'],
            ['Between the two computers', 'End-to-end encrypted for sessions of encrypted accounts'],
            ['Written down', 'Who, which model, how much. Never prompts, answers or keys'],
            ['Works for', 'Connected accounts, account pools, API keys, gateways and your own model endpoints'],
          ],
          pic: panel('AI Gateway', 'Shared with Bakery team', [row({ g: 'monitor', title: 'Runs through', sub: 'Maya’s Mac mini', meta: 'Online' }), row({ g: 'sliders', title: 'Allowed models', meta: '6 of 41' }), row({ g: 'user', title: 'Jules', right: meter(0.4, '12 of 30') }), row({ g: 'user', title: 'Sam', right: meter(1, '30 of 30', { tone: 'needs' }) })]),
          cap: 'One share: the computer it runs through, what it allows and who has used how much.',
        },
        {
          title: 'Who may deploy',
          claim: 'A person for the button, a computer for the key',
          body: 'Each environment of a project has its own list. People on it can deploy, roll back and answer the requests of agents. The work is done by the computer that belongs to the environment. It opens the secrets while it starts a release; nobody else can.',
          specs: [
            ['You choose', 'Project managers, everyone in the project, or chosen people and groups'],
            ['They also need', 'To be allowed to use the computer that deploys. On a platform such as Vercel, the account has to be one the Team may use'],
            ['They can’t', 'Change what is deployed there or how, unless they manage the environment'],
            ['Secrets', 'Sealed for that computer. Everybody else reads names'],
          ],
          pic: panel('Production', 'Who may deploy', [row({ title: 'Deployers', right: seg(['Managers', 'Everyone', 'Chosen'], 2) }), row({ g: 'user', title: 'Maya', meta: 'Can manage' }), row({ g: 'user', title: 'Priya', meta: 'Can deploy' }), row({ g: 'monitor', title: 'Runs on', sub: 'bakery-server', meta: '4 secrets sealed' })]),
          cap: 'Two people for production, one computer that does it.',
        },
        {
          title: 'The Team’s own cloud account',
          claim: 'Your provider, your bill, their computers',
          body: 'An owner or admin of the Team connects a provider with its key, once. Members then find the Team in the list when they start a session, and the entry says that the Team pays. You decide on sizes, hours and spending.',
          specs: [
            ['Limits', 'Hours a month for each member, spending a day and a month, computers at once'],
            ['At the limit', 'No new computer starts, a running one stops when its hour ends'],
            ['You see', 'Every computer with its member, size, hours and estimated cost'],
            ['To be clear', 'Members never see the key. The operator of your Home could technically use it'],
          ],
          pic: panel('Cloud computers', 'Bakery team', [row({ g: 'm:hetzner', title: 'Hetzner Cloud', sub: 'First choice', meta: 'Active' }), row({ g: 'm:e2b', title: 'E2B', sub: 'When the first can’t', meta: 'Active' }), row({ g: 'user', title: 'Each member', meta: '40 hours a month' }), row({ g: 'server', title: 'Jules, 4 CPUs', sub: 'Running for 2 hours', right: btn('Stop') })]),
          cap: 'Providers in order, hours for each member, and Stop beside every computer.',
        },
        {
          title: 'For tools outside Happier',
          claim: 'Their own key, and a plain word about what your Home reads',
          body: 'An editor, a script or a CI job can use a shared model account, too. It gets a Happier key of its own, assigned to one member. Your provider’s key stays on the computer that holds it. These requests go through your Home in a form its operator can read. Keep private work in Happier sessions.',
          specs: [
            ['Speaks', 'OpenAI Responses and Chat Completions, Anthropic Messages'],
            ['Limits', 'Requests only. Token and cost limits aren’t offered here'],
            ['Ends', 'After 30 days, 90 days, a year or when you say. The key is shown once'],
            ['When somebody leaves', 'The keys assigned to them are revoked'],
          ],
          pic: panel('External API access', 'AI Gateway, Bakery team', [row({ g: 'key', title: 'Jules’s editor', sub: 'Expires 12 March', meta: 'Used 5 min ago' }), row({ g: 'key', title: 'Nightly CI', sub: 'Assigned to Priya', meta: 'Used 03:00' })], `${btn('Revoke every key', 'danger')}${btn('Create key', 'primary')}`),
          cap: 'One key for each tool, each with somebody’s name on it.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about shared&nbsp;access',
      items: [
        ['How do I share an API key with my team without showing it?', 'Connect it once in Happier, choose Share, pick the Team and “Let them use it”. The key stays on your computer. Your teammates choose its models in their own sessions, and their requests run through your computer, which puts the key in.'],
        ['Can my whole team use one Vercel AI Gateway key?', `Yes. Connect Vercel or paste the gateway’s key, share it with the Team, and choose the models and a limit for each member. Nobody sees the key. OpenRouter, Cloudflare AI Gateway, your own gateway and plain provider keys work the same way. ${a('/features/providers', 'All model sources')}`],
        ['Can I share my Claude or ChatGPT subscription?', 'Happier can let others use a plan through the computer that holds its sign-in. Whether you may do that is up to the provider’s terms, and the share sheet asks you to confirm that they allow it. Some sign-ins, such as Cursor, Devin and Kiro, only work as each person’s own.'],
        ['Does my computer have to be on?', `The one that holds the key, yes. If it is off, your team sees that it can’t be reached, and everything works again when it is back. Use a small server or a pool of computers for a share that has to work at night. ${a('/features/always-on', 'Always-On')}`],
        ['Can somebody deploy without having the deploy key?', 'Yes. Say who may deploy for each environment. They press Deploy on their phone or computer, and the computer you chose for that environment does it with its own keys. They can read the log and roll back. For an app on Vercel, Cloudflare or Railway, link the environment with an account you shared with the Team, because a personal account only deploys for the person who linked it.'],
        ['Can a contractor get into only one thing?', 'Yes. Share one account or one project with one person, and nothing else becomes visible. When the job is done, take them off, and their next request is refused.'],
        ['What happens when somebody leaves the team?', 'Remove them from the Team. Whatever they used through Happier ends with their next request. You only have to change a key at its provider if you gave them its value.'],
        ['Can an agent read my keys?', 'An agent works with names and references. A Happier Action that needs a key puts it in where it is needed. If a value slips out in text or tool output, it is blanked out. A key you place on a computer for a program there can be read by that program, so give agents accounts to use instead of values.'],
        ['What does the server see?', 'On encrypted accounts, sharing inside Happier is sealed between the computers, and the Home sees who used what and how much, not the prompts. Requests from tools outside Happier are different: they pass through your Home in readable form. The app says so where you create such a key.'],
        ['Is a limit exact?', 'It is checked before every request, and a request that is already running may finish. So a day can end slightly above the number. Limits count what goes through Happier. They can’t count a key somebody holds.'],
        ['Can I set limits in money?', 'For models through Happier, if every allowed model has a known price. For the Team’s cloud computers you set spending for a day and a month. For tools outside Happier, limits count requests.'],
        ['Do I need a Team for this?', 'No. You can share an account with a friend on your Home, or a computer with somebody you trust. A Team adds groups, limits for members, projects that belong to everybody and one press when somebody leaves.'],
        ['What is the difference to a password manager?', `A password manager gives people the password. Here they get the result: an answer, a deployment, a computer that runs. Both go together: keep the key in 1Password, and let Happier read it on the computer that uses it. ${a('/features/secrets#onepassword', 'How that works')}`],
        ['Can I use this on my own server?', `Yes. Your own Home has the same sharing, and nothing about it needs our cloud. ${a('/features/self-hosting', 'Self-hosting')}`],
      ],
    },
  ],

  close: {
    title: 'Lend it. Don’t give it&nbsp;away.',
    text: 'Join the 0.3 Alpha and let your team in without copying a single key.',
  },
};
