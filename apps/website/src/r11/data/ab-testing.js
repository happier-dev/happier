// A/B testing (/features/ab-testing): ask for two ways to do a page, show each to some of the real visitors, read the answer without fooling
// yourself, keep the better one, and get the original back on the end date with every app closed. A live scene opens each chapter
// (../scenes/ab-testing), each one familiar thing: cats and the cardboard box, a hotel and its brochure, balloons at a fair, popcorn, a lucky
// coin, a jumper that shrank, a coach at midnight, arm wrestling. Two moments are drawn as the app has them.
// Truth: .project/plans/2026-12-27-agents-at-work/14-try-it-with-visitors.md, 08-goals-and-experiments.md (rounds) and design/14.md. The
// numbers (1,200, 4,200 and 42,000 visitors; 16 against 4 in 100) are the plan's; the ranges on the page are worked out in scenes/coin.js.
// Changing the live page and switches belong to /features/feature-flags. The example is the checkout of Rye & Co.; all its numbers are made up.
import * as app from '../scenes/ab-testing/app.js';
import * as balloons from '../scenes/ab-testing/balloons.js';
import * as brochure from '../scenes/ab-testing/brochure.js';
import * as cats from '../scenes/ab-testing/cats.js';
import * as coach from '../scenes/ab-testing/coach.js';
import * as coin from '../scenes/ab-testing/coin.js';
import * as jumper from '../scenes/ab-testing/jumper.js';
import * as popcorn from '../scenes/ab-testing/popcorn.js';
import * as wrestling from '../scenes/ab-testing/wrestling.js';
import { facts } from '../scenes/markup.js';

/** A scene and what else is true about it. */
const scene = (s, list) => ({ html: s.html + facts(list), mount: s.mount, bleed: true });

const dim = (s) => `<span class="c-dim">${s}</span>`, key = (s) => `<span class="c-sun">${s}</span>`;
const code = (title, copy, html = copy) => ({ title, copy, html });
const IN_APP = code('Checkout.tsx', "const version = variant('checkout-delivery');\n\nif (version === 'b') return <OrderByTwo />;\nreturn <DeliveryAtTheEnd />;", `${dim('// Which version does this visitor get?')}\nconst version = ${key("variant")}('checkout-delivery');\n\nif (version === 'b') return &lt;OrderByTwo /&gt;;\n\n${dim('// No answer, a late answer, or no test: the original')}\nreturn &lt;DeliveryAtTheEnd /&gt;;`);
const NEED = code('Visitors for each version', '5 instead of 3 in 100: about 1,200\n4 instead of 3 in 100: about 4,200\n3.3 instead of 3 in 100: about 42,000', `${dim('To see this difference')}      ${dim('it takes about')}\n\n5 instead of 3 in 100     ${key('1,200')}\n4 instead of 3 in 100     ${key('4,200')}\n3.3 instead of 3 in 100  ${key('42,000')}\n\n${dim('for each version, one against the original,')}\n${dim('with a chance of 80 in 100 to see it')}`);
const SPLIT = code('One visitor', 'test, version, random id', `${key('Test')}        How we explain delivery\n${key('Version')}     B\n${key('Id')}          a random one, for this test\n${key('Kept until')}  the end date\n\n${dim('No name, no email, no account')}`);
const EVIDENCE = code('How we explain delivery', 'B is better', `${key('Visitors')}        3,700 for each version\n${key('Ordered')}         111 and 185\n${key('Difference')}      2 in 100, between 1.1 and 2.9\n${key('Arrived')}         as planned, half and half\n${key('Shown')}           alike for both\n\nB is better.`);
const RIGHTS = code('In the history', 'Priya started the test', `${dim('31 December')}  Priya started the test\n${dim('8 January')}    Claude Code asked for a larger share\n${dim('8 January')}    Maya said no\n${dim('14 January')}   Nobody new takes part\n${dim('21 January')}   Result: B is better\n${dim('22 January')}   Priya kept B`);

export default {
  docs: 'https://docs.happier.dev',

  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Don’t argue about it.<br>Try both.',
    lede: 'A/B testing with your agents: ask for two versions of a page, show each to some of your visitors, and keep the one that works.',
    scene: cats.html,
    mount: cats.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'versions',
      title: 'Ask for two ways.<br>Get them side by side.',
      lede: 'Say what you’d like to try, on your phone or your computer. Your agents make the versions, and you see them beside the original.',
      html: app.askHTML + facts([
        ['One agent or several', 'Let Claude Code make one and Codex the other, so you don’t get the same idea twice.'],
        ['Change them first', 'Mix two, point at a part or say what bothers you. Bigger redesigns start in <a href="/features/design#variants">Design</a>.'],
        ['Just a sentence?', 'Then skip the drawing. Compare both wordings on the real page and start.'],
        ['Start anywhere', 'Let an agent make the versions, change the page yourself, or use what you have: a design, a change or a flag. From a message, a design, a page in <a href="/features/insights">Insights</a>, or the alert that told you sign-ups are falling.'],
      ]),
      mount: app.mountAsk,
    },
    {
      type: 'custom',
      id: 'built',
      title: 'Built as drawn?<br>You see before they do.',
      lede: 'The agent opens the finished version on a computer and a phone, lays it beside the design you picked and repairs what somebody would notice. What is left, it&nbsp;names.',
      ...scene(brochure, [
        ['Every version, both sizes', 'A real visit to the built page, with its picture next to the design. What is left is yours to answer: repair it, it’s fine so, or change the design. <a href="/features/built-as-designed">Built as designed</a>'],
        ['The goal is tried once', 'If the order never arrives, the test would count nothing. That comes out before the start.'],
        ['Without an answer, the original', 'It also checks what visitors see when the answer about their version is missing: the page as it was.'],
        ['Online, but hidden', 'A version in your code goes out with an ordinary <a href="/features/reviews">reviewed change</a>. Until you start, everybody sees the original.'],
      ]),
    },
    {
      type: 'custom',
      id: 'who',
      title: 'You choose how many.<br>They keep what they got.',
      lede: 'Show the new version to ten in a hundred, or to half. Whoever comes back sees the same version again.',
      ...scene(balloons, [
        ['Everybody, or some', 'All visitors, people on phones, those who came from a campaign, or a group your app knows. Start at once or on a day you pick.'],
        ['Change the share', 'It counts for new visitors. The comparison starts afresh from there, and the page tells you what that does to the dates.'],
        ['The device remembers', 'Happier keeps a random id and the version on the visitor’s device while the test runs. <b>You may need a notice or their consent for that</b>, and Happier tells you so before you start.'],
        ['No, thank you', 'Visitors who refuse tracking see the original and aren’t part of the test.'],
      ]),
    },
    {
      type: 'custom',
      id: 'dates',
      title: 'Don’t count them<br>before they pop.',
      lede: 'Some people order at once, others sleep on it. So a test has two dates, and the last visitor gets as much time as the first.',
      ...scene(popcorn, [
        ['Until the first date', 'New visitors join the test. After it, new ones see the original, and those inside keep their version.'],
        ['On the second date', 'The result. For example: new visitors until 14 January, result on 21 January.'],
        ['Whole weeks', 'People shop differently on a Sunday. A test lasts whole weeks unless you set other dates.'],
        ['How long, before you start', 'It follows from your visitors and the difference you hope for. More than eight weeks? Happier says so, and suggests something bolder.'],
      ]),
    },
    {
      type: 'custom',
      id: 'read',
      title: 'Three heads in a row<br>isn’t a magic coin.',
      lede: 'Three more orders on a Tuesday can be luck. Everybody has fallen for that. Toss the coin, and see how long it stays special.',
      ...scene(coin, [
        ['A number and its range', 'Every version shows its number so far, how many people it stands on, and how far off it can still be.'],
        ['Look as often as you like', 'It names no winner before the end. In our simulation, stopping at the first lead picked a wrong winner in about 16 of 100 tests where nothing was different. One look at the end: about 4.'],
        ['How many it takes', 'To see 5 orders in 100 instead of 3, about 1,200 visitors for each version. For 4 instead of 3, about 4,200. For 3.3 instead of 3, about 42,000.'],
        ['Few visitors?', 'Try a bolder change or a goal more people reach. Or show the versions one after the other, and Happier calls it that.'],
      ]),
    },
    {
      type: 'custom',
      id: 'result',
      title: 'It says who won.<br>Or that it can’t know.',
      lede: 'One plain sentence at the end, with the people behind it. The same 5 and 3 in 100 can be a winner or nothing at all.',
      html: app.resultHTML + facts([
        ['One calculation for everybody', 'You, your team and your agents read the same result. No agent does its own arithmetic. <a href="/use-cases/let-visitors-decide">Follow a team that can’t agree</a>.'],
        ['One goal decides', 'Follow as many others as you like. They are marked as something to look at, because among twenty numbers one soon looks good by luck.'],
        ['A broken version can’t hide', 'Visitors who were given B and couldn’t see it still count for B. If that happens often, there is no winner, and it says why.'],
        ['Did they arrive as planned?', 'If you set half and half and got something clearly different, something is wrong. It says so instead of naming a winner.'],
      ]),
      mount: app.mountResult,
    },
    {
      type: 'custom',
      id: 'limits',
      title: 'It isn’t better<br>if something else broke.',
      lede: 'Say what mustn’t get worse, and by how much. A version that sells more and fails more doesn’t win.',
      ...scene(jumper, [
        ['In its own units', '“At most one more error in 100 visitors.” Errors, speed, refunds, or any other event you count.'],
        ['Three answers', 'It stayed within the limit, it got worse, or it can’t be ruled out. Only the first one lets a version win by itself.'],
        ['Said in advance', 'If you expect too few people to be sure about a limit, you hear that before you start, with one they can show.'],
      ]),
    },
    {
      type: 'custom',
      id: 'end',
      title: 'At the end date,<br>the original is back.',
      lede: 'Even if your laptop is shut and nobody remembers the test. You can also stop it at any moment.',
      ...scene(coach, [
        ['Stop', 'From their next page on, visitors see the original. A page that is already open keeps what it shows.'],
        ['You choose, or the results do', 'To begin with, you decide at the end. Or let a clear winner that stayed within every limit be kept by itself. Any doubt, and the original stays.'],
        ['Nothing sneaks back', 'A result that arrives after you pressed Stop changes nothing.'],
        ['If the counting fails', 'Visitors keep seeing their version. The test says which numbers are missing and names no winner.'],
      ]),
    },
    {
      type: 'custom',
      id: 'rounds',
      title: 'Keep the better one.<br>Then challenge it.',
      lede: 'Everybody you tested it for gets the winner. The next round starts from it, with new ideas and new visitors.',
      ...scene(wrestling, [
        ['Tidy up the code', 'Everybody seeing B and the old version leaving your code are two things. An agent prepares the second as one change, and you review it.'],
        ['The next round asks first', 'Or let it start by itself, up to an end date for the whole experiment. Between two rounds, new visitors see the original. Whoever already has a version keeps it until you answer, at the latest until the end date.'],
        ['What you have learned', 'Finished tests stay in the list, with what was tried, what was kept and what it brought. Also the ones that brought nothing.'],
        ['Without visitors, too', 'Speed or cost can be measured overnight, try after try. That is <a href="/features/goals">Goals and experiments</a>.'],
      ]),
    },

    {
      type: 'extras',
      id: 'more',
      title: 'Everything else a test can do.',
      items: [
        { icon: 'layers', title: 'More than two', text: 'Test B, C and D against the original at once. The calculation allows for it, and Happier tells you how many more visitors that takes.' },
        { icon: 'target', title: 'Any goal you count', text: 'An order, a page reached, how often, an amount for each visitor, speed or errors, within a time you set.' },
        { icon: 'pointer', href: '/features/feature-flags', title: 'Point at a button to count it', text: 'Press it on the live page and say what counts. From then on it is an event you can use in a test.' },
        { icon: 'person', title: 'Signed in or not', text: 'Somebody who sees B on Monday, signs in and orders on Tuesday counts once, for B.' },
        { icon: 'sliders', href: '/features/insights', title: 'By device, source and country', text: 'Look at a version by phone, browser, page or campaign, and by country if your app sends it. These are hints for the next test, not winners.' },
        { icon: 'browser', title: 'Several tests on one page', text: 'You get a warning first, because they can influence each other. Every visitor keeps a version in each.' },
        { icon: 'plan', title: 'All tests in one list', text: 'What waits for you comes first, then what runs, is planned and is finished. Search by page, app or person.' },
        { icon: 'bell', href: '/features/tell-me-when', title: 'Tell me when it slips back', text: 'After you kept a version, hear about it if the number falls again.' },
        { icon: 'plug', title: 'The tests you already run', text: 'A test from a connected service stands in the same list, with its source, and opens there.' },
      ],
    },
    {
      type: 'ledger',
      id: 'details',
      title: 'How it works underneath.',
      rows: [
        { title: 'Where a version lives', claim: 'On the page, or in your app', body: 'On a website that carries Happier’s script, words, pictures, layout, CSS and scripts can change without a release. Everything only the app itself can do goes into its code once. After that, starting, changing the share and stopping need no release.',
          specs: [['On the page', 'Applied by the script that also counts visits, under your site’s own rules for scripts. See <a href="/features/feature-flags">Live changes and feature flags</a>'], ['In the app', 'Server work, new data, sign-in, or a version that has to be in the very first picture'], ['Phones, desktop, command line', 'All versions are in the released app. Older builds show the original'], ['Your server', 'Order of search results or an email, with a visitor id from your app']],
          code: IN_APP, cap: 'One question in your code. The agent writes it.' },
        { title: 'Who gets which version', claim: 'Drawn once, kept until the end', body: 'A random id and the test decide the version the first time somebody comes. Both stay on their device until the end date and are removed on the next visit after it.',
          specs: [['Two draws', 'Who takes part and who gets B are drawn apart, so 10 in 100 visitors still split evenly'], ['Pause', 'Nobody new joins. Those inside keep their version, and the end date still counts'], ['Left out', 'Previews, and robots that are recognised. Your own team, if your app says who that is'], ['Cleared storage', 'Somebody who clears their browser counts as new']],
          code: SPLIT, cap: 'What a visitor’s device keeps while the test runs.' },
        { title: 'How the result is worked out', claim: 'One method, fixed before the start', body: 'Two versions that ran at the same time are compared by the difference between their rates and its range (Newcombe’s method with Wilson intervals), with a one-sided level of 5% and an allowance for several versions.',
          specs: [['Who counts', 'Everybody who was given a version, from that moment, whether or not it could be shown'], ['Amounts and frequency', 'One value for each visitor, including the zeros'], ['Several winners', 'The one with the best value for each visitor is kept. Equal? The earlier in your list'], ['One after the other', 'Versions shown in turn get dates and numbers, and no verdict']],
          code: EVIDENCE, cap: 'The numbers behind one sentence.' },
        { title: 'How many visitors', claim: 'Small differences need crowds', body: 'The start window shows how many visitors the page has in a week, the smallest difference worth finding, and how long that takes. You can start anyway.',
          specs: [['Too long', 'Fewer versions, a goal more people reach, or one test after the other'], ['Longest first try', 'Above eight weeks it says so beside Start'], ['Restarting', 'Earlier attempts stay visible, because the more often you start again, the less one good result means']],
          code: NEED, cap: 'For a page where 3 in 100 order.' },
        { title: 'Who may start and stop', claim: 'The people who may deploy there', body: 'Publishing a version is a change of that environment, with its usual rights, approvals and history. The same goes for an agent: it can do what the person it works for may do.',
          specs: [['Test and Production', 'Somebody who may change Test can be refused in Production, and can ask a person who may'], ['An approval', 'Counts for the versions, share and audience it showed. If one changed since, nothing is published'], ['Public', 'Whatever a visitor’s browser gets, a visitor can read. Drafts, goals and results stay private']],
          code: RIGHTS, cap: 'Who did what, on which day.' },
      ],
    },
    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about A/B testing',
      items: [
        ['What is an A/B test?', 'You show two versions of the same page at the same time, each to a random part of your visitors, and count how many in each group do what you hoped for. Because both ran in the same week, the weather, the holiday and your newsletter hit both alike.'],
        ['Do I need a cookie banner for it?', 'Perhaps. Ordinary counting in <a href="/features/insights#live">Insights</a> works without cookies, but a test keeps a random id and the version on the visitor’s device, and in many countries that can need a notice or consent. Happier reminds you before you start. What applies to your site is something you have to check.'],
        ['How many visitors do I need?', 'It depends on the difference you want to find. If 3 in 100 visitors order on the page as it is, seeing 5 takes about 1,200 visitors for each version, and seeing 4 takes about 4,200. Happier shows the number and how long that takes on your page before you start.'],
        ['I have a small site. Is it any use to me?', 'For big changes, yes: they show with far fewer visitors than a new button colour. You can also pick a goal more people reach, such as opening the checkout instead of paying. If it still isn’t enough, the test says “too few visitors to say”, and that is an honest answer.'],
        ['Why does it say “too close to call” when B is ahead?', 'Because luck alone could have put B ahead. If you tossed two fair coins a hundred times each, one of them would nearly always be ahead, too. The original stays, and you can try something bolder.'],
        ['Can I stop when B is clearly ahead?', 'You can stop at any time, and visitors see the original again. It just doesn’t count as a win, because early leads often vanish. Stopping because something breaks is always right.'],
        ['Does an agent decide what my visitors see?', 'You do. You start the test and choose at the end. If you prefer, let the result decide: then a clear winner that stayed within your limits is kept. That is worked out from the numbers and never from an agent’s opinion.'],
        ['What happens if my computer is off when the test ends?', 'Visitors get the original again on the end date. Your Home takes care of it, so no app and no computer of yours has to be awake.'],
        ['Will visitors see the page flicker?', 'A version changed on the page can show the original for a moment. If the answer comes too late, that visit simply stays with the original. If the version has to be there in the very first picture, put it into the app’s code.'],
        ['Can I test my phone app?', 'Yes. All versions have to be in a released build first. From then on you start, change and stop the test without another release, and older builds go on showing the original.'],
        ['How is this different from a feature flag?', 'A flag decides who sees something. A test also asks whether it was better. Both use the same switch in Happier, so you can start a test on a flag you already have. More about flags: <a href="/features/feature-flags">Live changes and feature flags</a>.'],
        ['Do I need Insights for it?', 'Yes, to start a test, because something has to count the visitors and your goal. If you haven’t connected it, the first step does that.'],
      ],
    },
  ],

  close: {
    title: 'You think it’s B.<br>Go and find out.',
    text: 'Join the 0.3 Alpha and let your visitors settle the next argument.',
  },
};
