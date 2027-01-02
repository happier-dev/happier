// Live changes & feature flags (/features/feature-flags): change the page people are looking at, show something new to a few first, and
// take it back at once. A live scene opens each chapter (../scenes/feature-flags). Comparing two versions and deciding is the story of A/B testing.
// Truth: .project/plans/2026-12-27-agents-at-work/15-feature-flags.md and units 2 and 5 of 14-try-it-with-visitors.md.
// Not claimed on purpose: flags that depend on other flags, a rule language, whole pages as a value, changing PostHog and others in every case.
import * as ask from '../scenes/feature-flags/ask.js';
import * as cats from '../scenes/feature-flags/cats.js';
import * as chalk from '../scenes/feature-flags/chalk.js';
import * as dolls from '../scenes/feature-flags/dolls.js';
import * as geese from '../scenes/feature-flags/geese.js';
import * as pond from '../scenes/feature-flags/pond.js';
import * as showers from '../scenes/feature-flags/showers.js';
import * as switches from '../scenes/feature-flags/switches.js';
import { facts } from '../scenes/markup.js';

const more = (...links) => `<p class="ed-more">${links.map(([href, label]) => `<a href="${href}">${label} <span aria-hidden="true">→</span></a>`).join('')}</p>`;

/** What each kind of change needs, and when people get it. */
const NEEDS = [
  ['Words, pictures, order, colours, links, new parts, your own CSS and scripts', 'Your website, with Happier’s script on it', 'At the next page view'],
  ['A headline, a delivery limit, any short text or number', 'One release that gives the number its place', 'At the next page view'],
  ['A new checkout, or anything else in your app’s code', 'One release that brings both versions, switched off', 'At the next page view'],
  ['Something in your phone or desktop app', 'One update that contains it', 'At the next start of the app'],
  ['Server work, new data, sign-in, who may do what', 'An ordinary release. The agent says so before it begins', 'When you deploy'],
];
const needs = `<table class="nd"><thead><tr><th scope="col">What you want to change</th><th scope="col">What it needs</th><th scope="col">When people get it</th></tr></thead><tbody>${NEEDS.map(([what, once, when]) => `<tr><th scope="row">${what}</th><td data-l="Needs">${once}</td><td data-l="Live">${when}</td></tr>`).join('')}</tbody></table>`;

const FLAG_CODE = {
  title: 'In your app’s code',
  html: `<span class="c-dim">// Both versions are in the release.
// No answer, or no connection? The old one.</span>
<span class="c-sun">if</span> (variant(<span class="c-sun">'new-checkout'</span>) === <span class="c-sun">'new'</span>) {
  <span class="c-sun">return</span> &lt;NewCheckout /&gt;;
}
<span class="c-sun">return</span> &lt;Checkout /&gt;;`,
};
const ORDER_CODE = {
  title: 'Who gets the new checkout · Production',
  html: `<span class="c-dim"># The first line that fits counts</span>
<span class="c-sun">1</span>  Chosen people      you, Maya        <span class="c-sun">new</span>
<span class="c-sun">2</span>  Groups and plans   Pro customers    <span class="c-sun">new</span>
<span class="c-sun">3</span>  A share            10 in 100        <span class="c-sun">new</span>
<span class="c-sun">4</span>  Everybody else                      old

<span class="c-dim"># Test has rules of its own</span>`,
};
const STEPS_CODE = {
  title: 'New checkout · the way there, and back',
  html: `<span class="c-sun">Steps</span>       you → 10 → 50 → everybody
<span class="c-sun">Next step</span>   I go on myself
            <span class="c-dim">or by itself, after a day of good numbers</span>
<span class="c-sun">Checks</span>      payments that fail, speed, orders
<span class="c-sun">Goes back</span>   1 in 100 payments fails
<span class="c-sun">Back to</span>     the old checkout, same people as before`,
};
const HISTORY_CODE = {
  title: 'New checkout · history',
  html: `<span class="c-dim">Fri 18:42</span>  Everybody → 10 in 100   <span class="c-dim">Jonas</span>
<span class="c-dim">Fri 18:40</span>  50 in 100 → everybody   <span class="c-dim">Jonas</span>
<span class="c-dim">Thu 09:15</span>  10 → 50 in 100          <span class="c-dim">Maya</span>
<span class="c-dim">Tue 14:03</span>  Went back to off        <span class="c-dim">the check on payments</span>
<span class="c-dim">Tue 11:20</span>  You → 10 in 100         <span class="c-dim">Claude, approved by Maya</span>`,
};

export default {
  docs: 'https://docs.happier.dev',

  // The look around live scenes, and its styles.
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Fix the headline.<br>No release.',
    lede: 'Press a part of your live page and change it, by hand or by asking. Put anything new behind a switch: first you, then ten in a hundred, then everybody. And take it back at once.',
    scene: geese.html,
    mount: geese.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'change',
      title: 'Change the live page.<br>Take back any part of it.',
      lede: 'Open your live website in Happier’s browser, press a part and change it: words, pictures, colours, your own CSS and scripts. Visitors see it when you press Publish.',
      html: `${dolls.html}${facts([
        ['By hand, or by asking', 'Type the new words yourself, use the same controls as in Design, write CSS, or tell the agent what should be different. It all lands in one list of changes.'],
        ['Look before anybody else does', 'You see the real page with the real change on it, on a computer and on a phone, while your visitors still get the page they know.'],
        ['One off, the rest stays', 'Undo a single change and the others stay on. Publish, and your visitors have it at their next page view.'],
        ['It says when it can’t', 'If a part can’t be found, or could be one of several, Happier tells you instead of guessing. When a later release removes the part, your visitors get the page without the change.'],
      ])}${more(['/features/browser', 'More on Browser'], ['/features/design', 'More on Design'])}`,
      mount: dolls.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'steps',
      title: 'You go first.<br>Then ten in a hundred.',
      lede: 'A feature flag is a switch in your app. The new thing is already there, and you say who gets it, without another release. Press a step.',
      html: `${pond.html}${facts([
        ['Who’s on it, stays on it', 'When a share grows, the people who had the new version keep it. Nobody goes back and forth between two checkouts.'],
        ['People, groups, a share', 'Pick yourself, one customer by name, a plan or a group your app knows, a share of your visitors, or everybody.'],
        ['Test and Production apart', 'Each has its own switch and its own rules. Copy one to the other, and you see the difference first.'],
        ['You say when', 'Each step waits for your press. Or let it go on by itself, once the checks you chose have had good, complete numbers for this very step.'],
      ])}${more(['/features/ab-testing', 'Compare two versions with an A/B test'], ['/use-cases/release-to-a-few-first', 'First you, then a few, then everybody'])}`,
      mount: pond.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'ask',
      title: 'Ask for the switch.<br>Your agent puts it in.',
      lede: 'One sentence in any session. Claude Code, Codex or another agent builds both ways into the app, tries them, and leaves it off until you say who’s first.',
      html: `${ask.html}${more(['/features/deployments', 'More on Deployments'], ['/features/agents', 'More on Agents'])}`,
      mount: ask.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'back',
      title: 'It goes wrong for a few.<br>It goes back by itself.',
      lede: 'Say beforehand what is too much: failed payments, slow pages, missing orders. When the new version crosses that limit, everybody who had it gets the old one again.',
      html: `${showers.html}${facts([
        ['The new one, on its own', 'Ten in a hundred with a broken checkout hardly move the total. So Happier looks at the people who have the new version, not at the whole site.'],
        ['Your computer can be off', 'Your Home reads the check and switches back, with every app closed. A check that runs on one of your computers needs that computer. If it can’t be reached, nothing goes further and you’re told.'],
        ['Numbers on your computer', 'A repeating Workflow on the computer that collects them can check the current step, take it back, or go on when the numbers are good.'],
        ['No numbers, no next step', 'Missing data never counts as good news. The step waits and names the check it waits for.'],
        ['It tells you what it knows', 'You see whether the old version is really back. If that can’t be confirmed, the page says “not confirmed yet” and you get a message. <a href="/use-cases/night-watch">It broke at 02:10, and nobody got up</a>.'],
      ])}${more(['/features/monitoring', 'More on Monitoring'], ['/features/tell-me-when', 'More on checks'])}`,
      mount: showers.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'values',
      title: 'Change the number.<br>Leave the code alone.',
      lede: 'Free delivery from €40, a headline, an opening offer. Give a text or a number its place in the app once, and change it as often as you like. Press another amount.',
      html: `${chalk.html}${facts([
        ['A short text or a number', 'For whole pages and programs there is the editor on the page, or your code.'],
        ['Different for some, if you like', 'The same rules as for any flag: the new limit for you, for ten in a hundred, or for one group first.'],
        ['There’s always an answer', 'Your app keeps a number of its own for when it can’t ask. Nobody ever sees an empty space.'],
      ])}`,
      mount: chalk.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'count',
      title: 'Point at it.<br>From now on, it counts.',
      lede: 'Want to know how often a button is pressed, a form is sent or a part is seen? Point at it on the live page and publish. No release for that either.',
      html: `${cats.html}${facts([
        ['Pressed, sent, seen, reached', 'You try it yourself first and see how it would have counted. What came before isn’t in it, and the page says so.'],
        ['Pressed isn’t paid', 'What only your server knows, such as a paid order, comes from your app’s code. The agent makes that change and says why.'],
        ['Never what people type', 'Only that it happened. Who refuses to be measured isn’t counted.'],
      ])}${more(['/features/insights', 'More on Insights'])}`,
      mount: cats.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'needs',
      title: 'What it needs once.',
      lede: 'Most changes are live at the next page view. Some need one release first, so that there is something to switch. Here is which.',
      html: needs,
    },

    {
      type: 'custom',
      id: 'tidy',
      title: 'What was that switch for?<br>Ask, then take it out.',
      lede: 'Old flags pile up in every app. Happier lists the ones that can leave the code, and an agent finds out what the others were for. Try the wall first.',
      html: `${switches.html}${facts([
        ['Age alone changes nothing', 'A flag nobody has touched for months keeps working. It’s listed, and that’s all.'],
        ['One look, one change', 'Several old flags leave the code in one pull request. You see the lines of each and tick what may go.'],
        ['Some stay on purpose', 'The holiday look, the second bank. Say “keep it”, and nobody asks about it again.'],
        ['It says what it’s for', 'The agent that adds a flag writes one sentence about it, and you can change it. A flag for a page shows a picture of that page.'],
      ])}${more(['/features/reviews', 'More on Reviews'])}`,
      mount: switches.mount,
      bleed: true,
    },

    {
      type: 'gets',
      id: 'capabilities',
      title: 'Everything you can switch.',
      lede: 'Live changes and feature flags, for people and for agents. Pick one to jump to how it works.',
      items: [
        { icon: 'pointer', title: 'Change the live page', text: 'Words, pictures, links, order and colours. Hide a part, show it again or add a new one.', href: '#change' },
        { icon: 'code', title: 'Your own CSS and scripts', text: 'They run on your page, under your site’s own security rules, and are checked before they go live.', href: '#change' },
        { icon: 'devices', title: 'Preview on computer and phone', text: 'The real page with the real change, for you alone. Previews are never counted as visits.', href: '#change' },
        { icon: 'sliders', title: 'Feature flags', text: 'Nobody, you, chosen people, groups, a share or everybody. Test and Production each have their own.', href: '#steps' },
        { icon: 'layers', title: 'Rollout in steps', text: 'Any steps you like. You press for the next one, or it goes on after good numbers.', href: '#steps' },
        { icon: 'repeat', title: 'Back by itself', text: 'Errors, speed or orders cross your limit, and the version before returns for the people who had it.', href: '#back' },
        { icon: 'chart', title: 'Texts and numbers', text: 'A headline, a price limit, a phone number. Written once in the app, changed whenever you like.', href: '#values' },
        { icon: 'target', title: 'Count by pointing', text: 'Presses, forms, parts seen and pages reached, from the moment you publish.', href: '#count' },
        { icon: 'search', title: 'Why does she see this?', text: 'Ask for one customer, and see which rule decided what she gets.', href: '#under-the-hood' },
        { icon: 'issue', title: 'Remove old flags', text: 'One pull request takes several old switches out of the code. Your visitors notice nothing.', href: '#tidy' },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      title: 'Connected to the rest of Happier.',
      items: [
        { icon: 'flask', title: 'Turn it into a test', text: 'Not sure which version is better? Use the same change in an A/B test, without making it again.', href: '/features/ab-testing' },
        { icon: 'rocket', title: 'Ship it hidden', text: 'Deploy the new thing switched off, and turn it on when you’re awake.', href: '/features/deployments' },
        { icon: 'pulse', title: 'The checks that guard it', text: 'Use your existing checks on errors, speed and orders to hold a step or go back.', href: '/features/monitoring' },
        { icon: 'browser', title: 'Happier’s own browser', text: 'Your live page beside the conversation. Press a part of it and say what should change.', href: '/features/browser' },
        { icon: 'palette', title: 'Design', text: 'Draw a new version first, then hand it to an agent that builds it behind a switch.', href: '/features/design' },
        { icon: 'shield', title: 'Approvals', text: 'Production asks first, for people and agents alike. Approve from your phone.', href: '/features/actions' },
        { icon: 'plug', title: 'Flags you already have', text: 'See flags from PostHog, LaunchDarkly, GrowthBook or Unleash in the same list, and change them here where the connection allows it. That service stays the only one that decides.', href: '/features/plugins' },
        { icon: 'workflow', title: 'Part of a Workflow', text: 'Turn something on for the holidays and off again on the day you chose.', href: '/features/workflows' },
        { icon: 'person', title: 'Who may switch', text: 'The people who may deploy to an Environment may publish and turn off there. Nobody else, and no agent of theirs.', href: '/features/teams' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-the-hood',
      title: 'How the switch<br>works inside.',
      rows: [
        {
          title: 'One question in your code',
          claim: 'Both versions ship, the old one is the default',
          body: 'Your app asks which version to show, and the answer comes from your Home. An agent writes this for you. If there is no answer, people get the version they know.',
          specs: [
            ['Websites', 'Happier’s script on the page, or our package in your code'],
            ['Apps', 'React Native, Expo, desktop, command line and server apps, once the package is in'],
            ['Without analytics', 'Works with Analytics off, refused or never set up'],
            ['Offline', 'The last valid answer for this person, or the original'],
          ],
          code: FLAG_CODE,
          cap: 'What the agent adds to your app, once.',
        },
        {
          title: 'Who gets it, in this order',
          claim: 'The first rule that fits decides',
          body: 'Chosen people come first, then groups and plans your app knows, then a share, then everybody. Ask why somebody got a version, and you see the rule that matched.',
          specs: [
            ['Lists', 'Names and groups stay on the server, never in the visitor’s browser'],
            ['Signed out', 'A private choice is gone when that person signs out'],
            ['A share', 'Needs something to recognise a visitor by. Where nothing may be stored, Happier says that a share can’t last'],
            ['Not a lock', 'A flag hides or shows. Your server still decides who may do what'],
          ],
          code: ORDER_CODE,
          cap: 'An example. Test and Production each have their own.',
        },
        {
          title: 'Steps, checks and the way back',
          claim: 'Agreed before the first visitor sees it',
          body: 'You set the steps, the checks and what to go back to before you start. A limit crossed during a step brings back exactly the version and the share from before.',
          specs: [
            ['By default', 'You press for every step'],
            ['By itself', 'After the time you chose, with complete, good numbers for this step'],
            ['Late numbers', 'A good result that arrives late never turns a stopped flag on again'],
            ['Who does it', 'Your Home, with your computers off, or the computer that runs the check'],
          ],
          code: STEPS_CODE,
          cap: 'An example. Any steps, any of your checks.',
        },
        {
          title: 'Rights and history',
          claim: 'Every change has a name and a time',
          body: 'Who may deploy to an Environment may publish, change and turn off there. An approval counts for what it showed: if somebody changed it in between, you’re asked again.',
          specs: [
            ['Production', 'Asks before it changes, people and agents alike'],
            ['Turn off', 'Never waits for a running test or a check'],
            ['Last asked for', 'The day your app last fetched this version, also without Analytics'],
            ['Shared pages', 'Personal choices are kept out of shared caches'],
          ],
          code: HISTORY_CODE,
          cap: 'An example. The history stays, also after the flag is gone from the code.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about live changes and feature flags',
      items: [
        ['What is a feature flag?', 'A switch in your app that decides who sees something. The new version is already there, hidden, and you turn it on for yourself, for ten in a hundred visitors or for everybody, without releasing the app again. Turning it off is just as quick.'],
        ['Can I really change my website without a release?', 'Yes, if Happier’s script is on it. You add the script once. After that, words, pictures, links, order, styles and your own scripts can go live straight from the editor. A change that needs your server, new data or a page of its own is built in the code, and the agent says so before it begins.'],
        ['What does it need once?', 'On a website, Happier’s script. In an app’s code, one release that contains both versions, or the place where a number is read. A phone app needs one update for that, and people with an older version keep seeing what is in it.'],
        ['When do people see a change?', 'At their next page view, or the next time they start the app. A page that is already open stays as it is, so nothing jumps while somebody is reading or paying.'],
        ['How fast can I take something back?', 'One press. From the next page view, people get the original. If a script of yours has already sent something somewhere, that can’t be called back, and the editor says so before you publish one.'],
        ['What happens when errors rise at night?', 'If you set a limit, the version before comes back by itself, for the people who had the new one. Your Home can do that with every computer of yours switched off, as long as it can read the check. If it can’t confirm the way back, it says so and sends you a message.'],
        ['Does it work without Analytics?', 'The switches and the live changes do, also when a visitor refuses to be measured. Checks and counts need numbers, so those need Analytics or another source.'],
        ['What about cookies and consent?', 'To keep somebody in the same share, their choice has to be remembered on their device. Depending on where you are, that may need a notice or consent. Choosing people by their account, or everybody, doesn’t need it.'],
        ['Is a feature flag a way to lock something?', 'No. It hides or shows. If somebody must not do or read something, your server has to refuse it, with or without a flag. Published changes can be read by any visitor, so never put a secret in one.'],
        ['What is the difference to an A/B test?', 'A flag answers “who gets it?”. A test answers “which one is better?”. It’s the same switch: start a test on a flag, keep the better version, and the flag goes on from there. <a href="/features/ab-testing">See A/B testing</a>.'],
        ['I already use LaunchDarkly, PostHog, GrowthBook or Unleash.', 'Keep it. Its flags stand in the same list with their source, and open there. Where the connection allows it, you change them from Happier. That service alone goes on deciding who sees what, so nothing is decided twice.'],
        ['Can an agent switch something on in Production by itself?', 'Only if you allow it. Production asks by default, and an agent never has more rights than the person it works for.'],
      ],
    },
  ],

  close: {
    title: 'Open the door a crack.<br>Keep your hand on it.',
    text: 'Change the live page, show it to a few, and take it back when you like. Join the 0.3 Alpha.',
  },
};
