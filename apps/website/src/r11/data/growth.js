// Growth: search checks after a deploy, what people look for, and posts that wait for your yes. A live scene opens each chapter
// (../scenes/growth) and quiet facts follow it.
// What the page may say: .project/plans/2026-12-02-growth-pack/PLAN.md, packages/plugins/{seo,seo-dataforseo,social} (their English strings
// are the app's words) and apps/docs plugins/bundled.mdx. Limits of the networks are providerRegistry.ts. Every demo shows one made-up site,
// northwind.coffee, which /use-cases/marketing draws too.
import { facts } from '../scenes/markup.js';
import { bellLink } from '../scenes/tell-me-when/count.js';
import * as bench from '../scenes/growth/bench.js';
import * as boards from '../scenes/growth/boards.js';
import * as boxes from '../scenes/growth/boxes.js';
import * as differences from '../scenes/growth/differences.js';
import * as fix from '../scenes/growth/fix.js';
import * as hedge from '../scenes/growth/hedge.js';
import * as island from '../scenes/growth/island.js';
import * as overview from '../scenes/growth/overview.js';
import * as square from '../scenes/growth/square.js';
import * as wall from '../scenes/growth/wall.js';

export default {
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Get found.<br>Get&nbsp;heard.',
    lede: 'Happier checks your site after every deploy, shows you what people search for, and has the fix and the next post ready. Nothing goes live or goes out before you say&nbsp;yes.',
    scene: island.html,
    mount: island.mount,
  },
  sections: [
    {
      type: 'custom',
      id: 'deploy-crawls',
      title: 'Something changed.<br>Can you spot&nbsp;it?',
      lede: 'After every deploy, Happier crawls your site and compares it with the release before. What a release broke by accident is ringed before a customer finds&nbsp;it.',
      html: differences.html + facts([
        ['What it checks', 'Status codes, accidental <code>noindex</code> tags, broken canonicals, missing titles or H1s, Open Graph cards, JSON-LD and <code>robots.txt</code> rules, including AI search bots.'],
        ['It comes to your Inbox', 'Critical regressions land there: inspect them, hand them to an agent, or pair them with our <a href="/tools">free SEO &amp; GEO tools</a>.'],
        ['Where it runs', 'On your own Machine or Happier Cloud, after a successful supported deploy or whenever you ask. It follows <code>robots.txt</code>.'],
        ['Tell search what changed', 'With an IndexNow key, the changed URLs are submitted after the deploy and the receipts are kept. Happier Cloud checks the key file first.'],
      ]),
      mount: differences.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'fix-with-agent',
      title: 'Press once.<br>Read one&nbsp;line.',
      lede: 'Hand the finding to your coding agent instead of writing a ticket. It comes back with a draft pull request, and nothing merges or deploys without your&nbsp;approval.',
      html: fix.html + facts([
        ['It starts knowing', 'The agent gets the before-and-after crawl diff, the commit SHA from the deployment receipt, and your repository.'],
        ['No ticket, no copied URLs', 'Any critical SEO regression goes straight into a Session, one by one or all of them together.'],
        ['Your review, as always', 'It waits as a draft for you to read. Nothing merges or deploys until you approve it.'],
        ['Even the missing picture', 'No image when somebody shares your page? The agent draws one <a href="/features/design">with your brand kit</a>. After the deploy you approved, the live page is checked for it.'],
      ]),
      mount: fix.mount,
    },
    {
      type: 'custom',
      id: 'what-people-look-for',
      title: 'Your best pages<br>are almost&nbsp;there.',
      lede: 'People already search for what you have. Happier shows which of your pages only just miss them, and an agent gives each a&nbsp;hand.',
      html: wall.html + facts([
        ['The words your audience uses', 'Keep them in keyword lists. Search Console and Bing terms come free, and your DataForSEO credentials add volume, difficulty and ideas.'],
        ['One page for one search', 'The keyword map gives every search its page, and shows you when two of your own pages compete for the same one. <a href="/use-cases/first-hundred-customers">How the first hundred people find you</a>'],
        ['Your agents know them too', 'A Session that works on a matching page starts with your saved keyword priorities and the page they aim at.'],
        ['What others are found for', 'Approve a paid competitor comparison on the Keywords tab, and add its suggestions to your list without paying twice.'],
      ]),
      mount: wall.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'overview',
      title: 'One quiet page<br>for the whole&nbsp;site.',
      lede: 'Open it any morning: how search went, how the pages are, and what every deploy&nbsp;did.',
      html: overview.html,
    },
    {
      type: 'custom',
      id: 'ai-answers',
      title: 'Somebody asks an&nbsp;AI.<br>Does it send them to&nbsp;you?',
      lede: 'Write down the questions your customers ask. Happier measures in how many AI answers your site appears, so you know which page to write&nbsp;next.',
      html: square.html + facts([
        ['Ask Google or ChatGPT', 'You choose the questions, one on each line, and also see whether Google’s AI Overviews name you. The measurement uses your DataForSEO credentials and asks you before it runs.'],
        ['Don’t shut them out', 'Every crawl checks whether your <code>robots.txt</code> blocks an AI search bot, and tells search, reading for somebody and model training apart.'],
        ['See who has been here', 'AI assistants and search engines that visited in 28 days, day by day. They never count as people.'],
        ['See who they sent', 'Visits from search, AI answers and social stand side by side, and each number keeps its source.'],
      ]),
      mount: square.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'speed-cwv',
      title: 'Waiting<br>grows on&nbsp;you.',
      lede: 'Page speed and Core Web Vitals stand beside every deploy, so you see which release made people wait, on which&nbsp;page.',
      html: bench.html + facts([
        ['Three stopwatches, kept apart', 'Chrome UX Report (CrUX) history from the field, first-party browser RUM from your own visitors through Happier Telemetry, and lab runs. Each is clearly labelled.'],
        ['Try it yourself', 'A lab run is the median of three local Lighthouse runs on your Machine, or PageSpeed Insights. Then hand the route and the release to a coding Session.'],
        ['Your collector or ours', 'Run Lighthouse and first-party RUM on your own Machine, or use hosted Analytics allowances on Happier Cloud.'],
        ['Reopen it any time', 'A site on Happier Cloud keeps its Speed history and measures afresh while its first Machine is offline. <a href="/features/insights">See Product Analytics</a>.'],
      ]),
      mount: bench.mount,
    },
    {
      type: 'custom',
      id: 'search-console',
      title: 'Which release<br>cut it&nbsp;back?',
      lede: 'Your Search Console history with every deploy marked in it. Press one and see what it did to search, page by&nbsp;page.',
      html: hedge.html + facts([
        ['Connect it once', 'Google sign-in, or a service account JSON key for a team or CI. Final daily totals, top queries and pages stay in local SQLite. On Happier Cloud they keep syncing while your Machines are offline, once you opt in.'],
        ['Told when it matters', 'You hear about it when clicks drop from one finalized Search Console reporting window to the next. ' + bellLink('Any other number: choose when you hear') + '.'],
        ['Look closer', 'See what a release did in Bing as well as in Google, beside how fast it was for visitors. Filter Overview and deploy Search impact by country. Inspect rendered pages, structured-data issues and Open Graph previews.'],
        ['Learn from every release', 'Turn on SEO deploy-impact learning, and a Workflow saves editable takeaways after releases. <a href="/features/ab-testing">Two headlines? Let visitors decide</a>'],
      ]),
      mount: hedge.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'social-approval',
      title: 'One piece of news.<br>Eight ways to say&nbsp;it.',
      lede: 'An agent reads your release and the rules of every network, and writes a post for each. You see all of them, change a word, and by default nothing goes out before you&nbsp;approve.',
      html: boards.html + facts([
        ['Exactly what goes out', 'You approve the account, the text, the images and their alt text. The agent looks up character limits, media rules and thread support before it writes.'],
        ['Made in Design', 'Make the image in Happier Design and press Send to Social. A new post opens with the image and its alt text.'],
        ['Never twice', 'If a network times out and nobody can say whether a post went out, Happier tells you and never posts it again by itself.'],
        ['Pictures for three networks', 'Instagram, Threads and Facebook images publish when the post is scheduled from Home, which gives each a short-lived public link.'],
      ]),
      mount: boards.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'social-queue',
      title: 'Planned once.<br>Out on the&nbsp;hour.',
      lede: 'Give every post its day, on all your accounts, and approve them together. At the hour each one jumps out by itself, from your machine or from Home while your computers&nbsp;sleep.',
      html: boxes.html + facts([
        ['A campaign is a tag', 'Give posts one tag, and everything under it shows what it brought to your site. Agents that write for it use your keyword lists.'],
        ['Answers come back to you', '“Can I switch roasts between deliveries, or only when I skip one?” An agent drafts the reply, and it waits for the same approval.'],
        ['A missed post stays missed', 'When its machine sleeps, a post is shown as missed and never goes out late by surprise. A Cloud schedule runs on Home instead.'],
        ['Ideas for next week', 'Turn on weekly proposals, and an agent leaves a few marked ideas for you to edit, schedule or delete.'],
      ]),
      mount: boxes.mount,
      bleed: true,
    },
    {
      type: 'gets',
      id: 'capabilities',
      title: 'Everything Growth can&nbsp;do.',
      lede: 'From the first crawl to the answer under a&nbsp;post.',
      items: [
        { icon: 'rocket', href: '#deploy-crawls', title: 'Post-deploy SEO crawls', text: 'Link a site to a deployment Environment, and every successful supported deploy is crawled and compared.' },
        { icon: 'globe', href: '#faq', title: 'Any site you have', text: 'Add any site URL and crawl it by hand or on a schedule, wherever you deploy it.' },
        { icon: 'agent', href: '#fix-with-agent', title: 'Findings become draft pull requests', text: 'Fix one or all critical regressions with an agent that has the crawl diff, the commit and the repository.' },
        { icon: 'link', href: '#deploy-crawls', title: 'IndexNow receipts', text: 'Submit changed URLs after a deploy and keep what each provider answered.' },
        { icon: 'search', href: '#what-people-look-for', title: 'Search opportunities', text: 'Searches close to page one, pages people see but rarely click, and live pages no search has found.' },
        { icon: 'bookmark', href: '#what-people-look-for', title: 'Keyword lists and maps', text: 'One library of the words your audience uses, one page for each cluster, and a warning when your own pages compete (cannibalization).' },
        { icon: 'store', href: '#what-people-look-for', title: 'Competitors and backlinks', text: 'With your DataForSEO credentials: a competitor comparison, and broken backlinks with suggested 301 destinations.' },
        { icon: 'chat', href: '#ai-answers', title: 'AI mentions', text: 'Measure in how many AI answers to your questions your site appears, and see which assistants visited.' },
        { icon: 'chart', href: '#search-console', title: 'Search impact of every deploy', text: 'Impressions 7 days before and after a release, page by page, and for the country you choose.' },
        { icon: 'bell', href: '#search-console', title: 'Told when clicks drop', text: 'A notice compares finalized Search Console windows, so one slow Sunday doesn’t wake you.' },
        { icon: 'gauge', href: '#speed-cwv', title: 'Core Web Vitals by release', text: 'Field, real visitors and lab side by side, with the slower release marked.' },
        { icon: 'target', href: '#ai-answers', title: 'Where visits come from', text: 'Organic search, AI answers, social posts and campaigns in one attribution view, each number with its source.' },
        { icon: 'megaphone', href: '#social-approval', title: 'Posts in every network’s own form', text: 'Write it once with your agent. Threads, articles and pictures follow each network’s limits, and the ring counts while you edit.' },
        { icon: 'devices', href: '#social-approval', title: 'Drafts on all your devices', text: 'A post you haven’t sent waits as a draft wherever you open Happier.' },
        { icon: 'clock', href: '#social-queue', title: 'One time for the group', text: 'Review each account’s copy together and approve one scheduled time for all of them. Reschedule or cancel while it waits.' },
        { icon: 'review', href: '#social-queue', title: 'Change a post in place', text: 'Open Side Chat on a scheduled post and revise it there, or use an evergreen post again. An updated post waits for your confirmation.' },
        { icon: 'inbox', href: '#social-queue', title: 'Replies under the same approvals', text: 'Replies from the networks that share them gather in one place. An agent drafts, you approve.' },
        { icon: 'file', href: '#social-queue', title: 'Weekly takeaways', text: 'What worked last week, as a page you can edit before the next posts are drafted, with visits from tagged links when Site Analytics is configured. On Always-On Cloud the report can run while your Machines are offline.' },
      ],
    },
    {
      type: 'ledger',
      id: 'under-the-hood',
      title: 'Where it runs, and what it&nbsp;may&nbsp;touch.',
      rows: [
        {
          title: 'On your machine, or on Happier Cloud',
          claim: 'Every site has one place for its history, and can move.',
          body: 'A site on a Machine keeps crawls and Search Console data in local SQLite. A site on Happier Cloud keeps crawling and syncing while your Machines are offline, once you opt in.',
          specs: [
            ['On a Machine', 'Local history with import and export; a deploy while it is offline is crawled when it is back'],
            ['On Happier Cloud', 'Home’s encrypted Growth store, with the remaining allowance and partial results shown'],
            ['A Home you run yourself', 'Daily Search Console sync uses a sign-in you allow Home to read, or a private Broker'],
          ],
          pic: overview.PLACES,
          cap: 'Moving a site takes its history along.',
        },
        {
          title: 'What the crawl looks at',
          claim: 'What people never see, and search always does.',
          body: 'Status codes, accidental <code>noindex</code> tags, broken canonicals, missing titles or H1s, Open Graph cards, JSON-LD and <code>robots.txt</code> rules. It follows <code>robots.txt</code> itself.',
          specs: [
            ['Critical', 'Goes to your Inbox, with Inspect and Fix with agent'],
            ['Warnings', 'A changed title or a lost description, for when you have a minute'],
            ['Pages', 'Rendered page and structured data, as Search Console sees them'],
          ],
          pic: overview.CHECKS,
          cap: 'One crawl of northwind.coffee.',
        },
        {
          title: 'Accounts you connect',
          claim: 'Agents never see a key.',
          body: 'Connect Bluesky with an app password, or X and LinkedIn with your own developer app. The sign-ins stay in Connected Accounts, and an agent asks you before it posts, unless you allow it.',
          specs: [
            ['Networks', 'Bluesky, X, LinkedIn, Instagram, Facebook Pages, Threads, Mastodon and Dev.to'],
            ['Search', 'Google Search Console and Bing Webmaster; DataForSEO if you want volume and backlinks'],
          ],
          pic: overview.ACCOUNTS,
          cap: 'What each network asks for.',
        },
        {
          title: 'Posts while every machine is off',
          claim: 'Home sends them, if you let it.',
          body: 'For a site on Happier Cloud you can opt in to publishing from Home. You allow it to read the approved post and its media, and to use one publishing credential you consent to.',
          specs: [
            ['From a Machine', 'It has to be awake at the hour, or the post is shown as missed'],
            ['From Home', 'Runs the approved schedule while every machine is offline'],
            ['Take it back', 'Cancel the scheduled post, and delete its Home credential in Saved Secrets if it has one'],
          ],
          code: { title: 'Growth from the command line', copy: 'happier actions search social', html: `<span class="c-dim"># Find the Actions: list, draft, schedule, cancel, reply</span>
<span class="c-sun">$</span> happier actions search social

<span class="c-dim"># Crawls, Search Console and keyword lists</span>
<span class="c-sun">$</span> happier actions search seo

<span class="c-dim"># Agents use the same Actions, and posting asks you first unless you allow it.</span>` },
          cap: 'The same Actions in the app, the CLI and your agents. Posts through a private Broker need your press in the app.',
        },
      ],
    },
    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about Happier Growth',
      items: [
        [
          'Where is my SEO crawl and Search Console history stored?',
          'Machine-placed sites keep history in local SQLite on the chosen machine with import and export. Cloud-placed sites keep hosted crawl and consented Search Console history in Home’s encrypted Growth store, preserving history through moves so deploy-triggered crawls and Search Console sync keep running while your machines are offline, with remaining allowance and partial results shown clearly. On a Home you run yourself, daily Search Console sync uses a sign-in you allow Home to read, or a private Broker.',
        ],
        [
          'Which social platforms are supported and what credentials do they need?',
          'Growth supports Bluesky, X, LinkedIn, Instagram professional accounts, Facebook Pages, Threads, Mastodon, and Dev.to. Credential setup, media rules, and Machine vs Cloud scheduling vary by platform and your account tier.',
        ],
        [
          'Can an agent publish a social post without asking me?',
          'Outward posts, replies, and schedules default to Ask, showing the exact account, text, media, and time before anything goes out. You can configure scoped Allow rules where you want them; scheduled posts run once at their approved time using that saved consent.',
        ],
        [
          'What happens if my computer is offline when a scheduled post is due?',
          'A post scheduled on that machine is marked Missed and never publishes late by surprise. You can post it immediately or reschedule it. For a Cloud-placed site, you can explicitly opt in to Cloud publishing so Home runs the approved schedule while your machines are offline.',
        ],
        [
          'Can I use Growth for a site that is not deployed through Happier?',
          'Yes. You can add any site URL, run manual or scheduled crawls, audit pages, and sync Search Console history even if you deploy elsewhere. Optional DataForSEO credentials enable keyword volume and backlink checks. From the Site’s Keywords tab, approve a paid competitor comparison and add suggested terms to an attached list without another paid request. You can also approve a broken-backlink check and review suggested 301 destinations before changing your site, or measure in how many AI answers to your questions your site appears.',
        ],
      ],
    },
  ],
  close: {
    title: 'Ship it, check it, then tell people about it.',
    text: 'Join the Happier 0.3 Alpha to crawl your site after every deploy, see search history beside your releases, and publish only the posts you approve.',
  },
};
