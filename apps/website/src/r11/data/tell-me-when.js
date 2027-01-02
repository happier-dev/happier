// Tell me when (/features/tell-me-when): say what you want to hear about, see what it would have told you, choose what happens then. A live scene
// opens each chapter (../scenes/tell-me-when): a dog that gets up for one noise, the app's own window, tortoises with bells, ten doors with "Keep out",
// a car alarm nobody hears any more, a bad hair day, a high five left hanging, a photo in front of the security camera, a café table that wobbles, the
// app's window for what happens then, a breakfast at which you read the reason, and the check's own line.
// Truth: .project/plans/2026-12-27-agents-at-work/11-watch.md with design/checks.md, and its design-lab story 9 (the window, the page of a check).
// What the page may say: a look reads a number and uses no AI; a missing number is neither good nor bad; you are told once until it is normal again; an
// agent or money only where you chose it, and the monthly limit starts no new look but doesn't promise an exact ceiling. Addresses, certificates and
// scheduled jobs belong to Monitoring, "looks unusual" and shared numbers to Shared data, watching a screen during a call to Voice control.
import { facts } from '../scenes/markup.js';
import * as alarm from '../scenes/tell-me-when/alarm.js';
import * as anywhere from '../scenes/tell-me-when/anywhere.js';
import * as breakfast from '../scenes/tell-me-when/breakfast.js';
import * as dog from '../scenes/tell-me-when/dog.js';
import * as hair from '../scenes/tell-me-when/hair.js';
import * as hanging from '../scenes/tell-me-when/hanging.js';
import * as ideas from '../scenes/tell-me-when/ideas.js';
import * as photo from '../scenes/tell-me-when/photo.js';
import * as sentence from '../scenes/tell-me-when/sentence.js';
import * as set from '../scenes/tell-me-when/set.js';
import * as story from '../scenes/tell-me-when/story.js';
import * as table from '../scenes/tell-me-when/table.js';

const more = (...links) => `<p class="ed-more">${links.map(([href, label]) => `<a href="${href}">${label} →</a>`).join('')}</p>`;
/** A scene, what else is true about it, and where to read on. */
const scene = (s, list, ...links) => ({ type: 'custom', html: `${s.html}${facts(list)}${links.length ? more(...links) : ''}`, mount: s.mount, bleed: true });

export default {
  docs: 'https://docs.happier.dev',

  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Tell me when it drops.<br>Otherwise, let me sleep.',
    lede: 'Say what you want to hear about, in one sentence. Happier looks for you, stays quiet while all is well, and tells you when it&nbsp;isn’t.',
    scene: dog.html,
    mount: dog.mount,
  },

  sections: [
    {
      id: 'sentence',
      title: 'One sentence.<br>That’s the whole setup.',
      lede: 'Press a word to change it, or pull the limit on the chart. An alert on a number, without a form to fill&nbsp;in.',
      ...scene(sentence, [
        ['From where you see it', 'Press the bell on a chart, a number or a list. On your phone it’s in the same menu. Or just say it: “Tell me when sign-ups drop.”'],
        ['Below, above, or not itself', 'Fewer than, more than, a change of so many percent, or unusual for that day of the week.'],
        ['Counted your way', 'By the hour, day, week or month, or the last 7 or 28 days together. Or as a share: fewer than 3 of 100 visitors.'],
        ['Only what is over', 'A week that is still running is never compared. It looks when the week is complete, or at the times you choose.'],
      ], ['/features/insights', 'Count sign-ups and visits with Insights'], ['/features/data-views#hear-about-it', 'When a shared number looks unusual']),
    },
    {
      id: 'anywhere',
      title: 'There’s a bell<br>on everything.',
      lede: 'Things go wrong slowly, so you don’t see it. Hang a bell on a chart, a list, a sentence or a page of a shop, and you hear&nbsp;it. Press any of&nbsp;them.',
      ...scene(anywhere, [
        ['Where you’re looking', 'The bell sits in the corner of every widget. On your phone it is in its menu, or hold your finger on it.'],
        ['What has no bell', 'A clock, a note, a picture. There is nothing behind them that could be looked at again.'],
        ['It stays on', 'A thing with a check keeps its bell, small and quiet. Press it to see the check, or to ask a second question about the same thing.'],
        ['Browsing starts nothing', 'Pick from a list of everything you have, each with its last number. No script runs and nothing is paid until you choose one.'],
      ], ['/features/boards', 'Put your numbers on a board'], ['#sources', 'Everything that can have a bell']),
    },
    {
      id: 'ideas',
      title: 'Keep out.<br>Unless it’s this.',
      lede: 'Ten things people want to be disturbed for. Press a door, change what stands on it, and say what should happen&nbsp;then.',
      ...scene(ideas, [
        ['Three bad days, one knock', 'Say how many in a row it takes. One bad day comes and goes, and nobody is at your door.'],
        ['A number behind each one', 'Your database, your visitors, an inbox, a script, a page. Under every wish stands where its number comes from.'],
        ['Say it as it is', 'You don’t need to fill anything in. Tell your agent the sentence on the door, and the same window opens with it.'],
      ], ['/use-cases', 'What other people do with Happier']),
    },
    {
      id: 'look-back',
      title: 'Would it have told you<br>three times, or forty?',
      lede: 'See it before you switch it on. Happier goes back over the last weeks and marks every time you would have heard. Too often? Move the&nbsp;limit.',
      ...scene(alarm, [
        ['On your own past', 'The marks stand on your own chart, at the real days. Each choice says how often it would have told you.'],
        ['Trying sends nothing', 'Looking back sends no message and starts no agent. Where a source charges for reading, you see that first.'],
        ['No past to look at?', 'Then the window says so, and the check starts from today.'],
      ]),
    },
    {
      id: 'in-a-row',
      title: 'One bad day is nothing.<br>Two in a row is something.',
      lede: 'Everybody has a Wednesday like that. Say how many bad days, weeks or months it takes before you want to&nbsp;hear.',
      ...scene(hair, [
        ['Once, not every day', 'After you were told, more bad days stay quiet. It can tell you again only after it was really normal in between.'],
        ['Unless it gets much worse', 'Set a second limit further down, and you get one more message when it is crossed.'],
        ['A day without a number', 'It is left out: it doesn’t count, doesn’t start the count again, and is never good news.'],
        ['Too few to say', 'One of three visitors isn’t a trend. Say how many it takes, and a quiet night tells you nothing.'],
      ], ['/features/monitoring#alerts', 'The same for a website that is down']),
    },
    {
      id: 'lists',
      title: 'Not only numbers.<br>Somebody is still waiting.',
      lede: 'Tell me when a customer’s message has no answer for a day. A list can be looked at just like a&nbsp;number.',
      ...scene(hanging, [
        ['Something new', 'A new order over 500, a new review with one star, a new name on the waiting list.'],
        ['Something gone', 'You hear it only when the source says it’s gone. A list in another order, or half a list, is no reason to wake you.'],
        ['Nothing happened', 'No answer for a day, no order since noon. It is noticed when the time is up, even if nothing else comes in.'],
        ['Slow again', 'A slow database query has the same bell as a number. Fixed in spring, slow again in autumn: you hear it. <a href="/features/databases#index">Find the slow ones</a>'],
      ], ['/features/channels', 'Bring your chats and mail to Happier'], ['/features/issues', 'Sort issues and pull requests']),
    },
    {
      id: 'no-news',
      title: 'No news<br>isn’t good news.',
      lede: 'When the numbers stop coming, the chart still looks calm. Happier says how old the last one is, and tells you once that nothing has arrived&nbsp;since.',
      ...scene(photo, [
        ['The last number stays, with its time', 'You see what was read and when, never an old number that looks fresh.'],
        ['It doesn’t guess', 'A missing number isn’t called fine and isn’t called a drop. No agent starts on a guess.'],
        ['When they come back', 'Days that arrive late are read again and marked as late. One message covers the gap.'],
      ], ['/features/monitoring', 'Is the site itself up? That’s Monitoring']),
    },
    {
      id: 'then',
      title: 'Being told is good.<br>Being helped is better.',
      lede: 'Choose what happens when it drops: a message, an agent that finds out why, one that tries something better, or a thing you already&nbsp;have.',
      ...scene(table, [
        ['Looking costs no AI', 'Reading a number and sending you a message needs no agent. One starts only where you chose it.'],
        ['A limit for the month', 'When it’s used up, no new agent starts. One that is already running finishes, and you’re still told.'],
        ['One drop, one agent', 'It starts once for a drop, not again every bad day after it.'],
        ['The agent you choose', 'Claude Code, Codex or another one, on the computer, in the folder and with the permissions you pick. Or a Bot. <a href="/use-cases/night-watch">Follow one night</a>.'],
      ], ['/features/goals', 'Let an agent try until it’s better'], ['/features/workflows', 'What a Workflow can do']),
    },
    {
      id: 'who-goes',
      title: 'You decide<br>who gets up.',
      lede: 'The four stand in one window, each with what it needs. Beside it you see what will arrive, before you switch it&nbsp;on.',
      ...scene(set, [
        ['The message is written', 'It says what fell, when, and what your limit was. Read it, change it, or leave it.'],
        ['On the right computer', 'Your Home does the looking. The work goes to the computer and folder you pick, in a session of its own or in one you already have.'],
        ['May it touch anything?', 'Read only, unless you say more. Showing a version to visitors is a step you allow yourself.'],
        ['If that computer is off', 'You are told anyway, with the reason and a button to start it later.'],
      ], ['/features/ab-testing', 'Try versions with real visitors'], ['/features/bots', 'Give it to a Bot']),
    },
    {
      id: 'breakfast',
      title: 'The reason was there<br>before the coffee.',
      lede: 'Orders fell three days in a row. At seven your phone knew, twelve minutes later an agent knew why, and at breakfast you read&nbsp;it.',
      ...scene(breakfast, [
        ['Where, why, and what didn’t change', 'The answer says where people were lost, what speaks for the reason, and what stayed the same. You can judge it yourself.'],
        ['More than one way out', 'Several ways to put it right can stand in one answer. You pick one, and only then is it prepared.'],
        ['One message, not two', 'The number came first. The reason joined it in the same place, so you find both together.'],
      ], ['/features/sessions', 'Go on from there in the session'], ['/features/deployments', 'Put the change online']),
    },
    {
      id: 'the-line',
      title: 'What fell. What was tried.<br>What stayed.',
      lede: 'Every check has a page with its line. What happened stands on it, at the week it happened. Press a&nbsp;mark.',
      ...scene(story, [
        ['In your Inbox, too', 'The message is the chart itself: the line, your limit and the number now. The agent’s answer joins the same message.'],
        ['All in one place', 'Monitoring lists every check, for numbers, lists and addresses. What needs you stands first.'],
        ['Your own notes', 'Write “holiday” or “newsletter went out” at a day. It explains the line and changes no number. <a href="/use-cases/the-number-fell">A number that fell, from Monday to Sunday</a>.'],
        ['When all is well', 'It says “All quiet”, and since when. There is nothing else to look at.'],
      ], ['/features/monitoring', 'More on Monitoring'], ['/features/deployments', 'Every release, marked by itself']),
    },
    {
      type: 'extras',
      id: 'sources',
      title: 'If it can be read again,<br>it can tell you.',
      lede: 'A picture of a chart can’t. Everything with a source behind it can.',
      items: [
        { icon: 'chart', href: '/features/insights', title: 'Your site and app', text: 'Visits, sign-ups, the steps of a funnel, how fast a page is, and every event your app sends.' },
        { icon: 'database', href: '/features/databases', title: 'Your own data', text: 'A saved query on your database: open invoices, stock, the number of trials that end this week.' },
        { icon: 'board', href: '/features/boards', title: 'A chart on a board', text: 'Every widget with a source has the same bell, also one an agent made for you.' },
        { icon: 'plug', href: '/features/plugins', title: 'Plugins', text: 'The charts and lists a plugin brings can be checked too, and it can bring ready-made checks.' },
        { icon: 'terminal', href: '/features/terminal', title: 'A script', text: 'Whatever your script prints as a number, on the computer you choose. It can start an agent or a Workflow, like a chart can. Browsing the list never runs it.' },
        { icon: 'globe', href: '/features/browser', title: 'Something on a page', text: 'A price, a stock level or a waiting time that is only on a website.' },
        { icon: 'chat', href: '/features/sessions', title: 'A sentence in an answer', text: 'An agent wrote “41 of 100 baskets were bought”? Press the number and ask to be told when it falls.' },
        { icon: 'spark', href: '/features/agents', title: 'Or describe it', text: 'Don’t know where the number is? Say what you mean, and an agent looks for it or makes one. You see that an agent is asked.' },
        { icon: 'voice', href: '/features/voice-control#tell-me-when', title: 'What’s on your screen', text: 'During a call, ask Happier Voice to say when an area of your screen changes.' },
      ],
    },
    {
      type: 'extras',
      id: 'more',
      title: 'Small things<br>that matter later.',
      items: [
        { icon: 'clock', title: 'Pause until Monday', text: 'Pause it until a date you choose, and it goes on by itself. If two drops happened meanwhile, one message names both.' },
        { icon: 'check', title: 'Check now', text: 'Look at once, whenever you like. Looking twice at the same day counts it once.' },
        { icon: 'rocket', title: 'What else happened that day', text: 'On the day a number fell, you also see the release or the change of that day. It says that both happened, not that one caused the other.' },
        { icon: 'pulse', title: 'Good again', text: 'If you want, you also hear when it’s back to normal.' },
        { icon: 'workflow', href: '/features/workflows#why-it-ran', title: 'Open it as a Workflow', text: 'A check is the start of a Workflow. Add steps, and it stays the same check. Its history says why it ran, or didn’t.' },
        { icon: 'team', title: 'Tell somebody else, too', text: 'They get the number and the chart they may see, not what your agent wrote to you.' },
        { icon: 'phone', title: 'On a locked phone', text: 'One sentence, with the chart as its picture where the channel can show one. Your own setting decides how much is visible.' },
        { icon: 'repeat', title: 'Stopped, not lost', text: 'Stop a check and keep what it saw. Start it again whenever you want.' },
        { icon: 'bell', href: '/features/notifications', title: 'And everything else that rings', text: 'The answer to your question, an agent that needs you, a job that’s finished. Choose what may interrupt you, and when.' },
        { icon: 'search', title: 'No doubles', text: 'Ask for the same thing again, and Happier opens the check you have instead of making a second one.' },
      ],
    },
    {
      type: 'ledger',
      id: 'inside',
      title: 'How it counts,<br>for people who ask.',
      rows: [
        {
          title: 'One rule for the look back and for real',
          claim: 'What you saw before switching it on is what you get.',
          body: 'The look back and the running check go through the finished periods with the same rule, in their order. If two weeks finished since the last look, both are read, not only the latest.',
          specs: [
            ['Reads', 'Complete periods only, in order'],
            ['A period without a number', 'Skipped, and named in the window'],
            ['Tells', 'Once per drop; again after a normal reading'],
            ['Second limit', 'One more message in the same drop'],
          ],
          code: {
            title: 'fewer than 50 of 100, two days in a row',
            html: `<span class="c-dim">Mon</span>  44   <span class="c-sun">below</span>        1 in a row
<span class="c-dim">Tue</span>   –   <span class="c-dim">no number     left out</span>
<span class="c-dim">Wed</span>  39   <span class="c-sun">below</span>        2 in a row   <span class="c-sun">→ told</span>
<span class="c-dim">Thu</span>  42   <span class="c-sun">below</span>        <span class="c-dim">quiet, you know</span>
<span class="c-dim">Fri</span>  59   normal       ready again`,
          },
          cap: 'Five days, as the check reads them.',
        },
        {
          title: 'A share says how many people stand behind it',
          claim: 'One of ten isn’t a hundred of a thousand.',
          body: 'For a share, Happier keeps the count behind each period. Seven days are one share, made of everybody in those days, not the average of seven daily ones. You set how many people it takes; Happier suggests a number from an ordinary week.',
          specs: [
            ['Last 7 days', 'All who did it, out of all who could'],
            ['Too few people', 'Neither a drop nor a recovery'],
            ['Unknown count', 'The period is left out'],
          ],
          code: {
            title: 'sign-ups of 100 visitors, last 7 days',
            html: `<span class="c-dim">visitors</span>   1,840
<span class="c-dim">signed up</span>     46
<span class="c-dim">share</span>        2.5 of 100   <span class="c-sun">below 3</span>

<span class="c-dim">Only with at least 500 visitors.</span>`,
          },
          cap: 'A share and the people behind it.',
        },
        {
          title: 'Where it looks, and where it works',
          claim: 'Your laptop can be closed when the source is reachable without it.',
          body: 'Looking and working can happen in different places, and the window names both. If the computer that should look into it is off, you are told anyway, with the reason and a button to start it when the computer is back.',
          specs: [
            ['Looks', 'Your Home, or the computer that has the source'],
            ['Works', 'The computer you chose for the agent'],
            ['A message that didn’t go out', 'Sent again, without looking or starting anything twice'],
            ['Reading that costs', 'Asks first, with the source’s own estimate'],
          ],
          code: {
            title: 'said in the window before you start',
            html: `Your Home looks when the week is complete.
Studio Mac looks into it.

<span class="c-dim">When Studio Mac is off, you are still told.</span>`,
          },
          cap: 'Both places, before you switch it on.',
        },
      ],
    },
    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about<br>“Tell me when”',
      items: [
        ['What is “Tell me when” in Happier?', 'A way to be told about a number or a list without looking at a dashboard. You say it in one sentence, such as “tell me when fewer than 25 people sign up in a week, two weeks in a row”. Happier calls it a check: it looks regularly, compares, and does something when the answer isn’t what you wanted.'],
        ['How is this different from Monitoring?', '<a href="/features/monitoring">Monitoring</a> asks whether something works: a website, a certificate, a scheduled job. “Tell me when” asks whether a number or a list is as you want it. They are one kind of thing in Happier, so both stand in the same list, with the same words for “twice in a row”.'],
        ['How do I keep an alert from going off all the time?', 'Look at the past weeks before you switch it on and move the limit until the count feels right. Then ask for two or three in a row. After it told you, it stays quiet until the number was really normal again, so one bad week is one message.'],
        ['Does it use AI to look at my numbers?', 'No. Reading a number, comparing it and sending a message need no agent. An agent works only when you choose “look into it” or “try to improve it”, when a Workflow of yours uses one, or when you ask one to find the number for you.'],
        ['What does the agent know when it looks into a drop?', 'The number, your limit, the period and, for a chart, the chart itself. Its message is already written, and you can change it before you switch it on. It answers with where the loss is, what speaks for the cause and what stayed the same. So you can judge the reason yourself.'],
        ['Can it change my site by itself?', 'Only as far as you allowed. You choose whether it suggests, gets versions ready, or shows them to some of your visitors, and what must stay as it is. It has no permission to publish just because a number fell.'],
        ['Does it work with my laptop closed?', 'Yes, when the source can be read without it: numbers from <a href="/features/insights">Insights</a>, for example, or a database your Home can reach with a read-only login you approved. A script on your laptop waits for your laptop, and you see that it is waiting. <a href="/features/always-on">What runs while you’re away</a>.'],
        ['What if a day is missing?', 'It’s left out of the count and shown as missing. It is never good news and never a drop. If the numbers stay away, you hear that once.'],
        ['Where do I get the message?', 'On your phone, in your Inbox, by mail or in a <a href="/features/channels">connected chat</a>, and you can add somebody else. The message carries the number, your limit and the chart, and leads back to the day it happened.'],
        ['A number was corrected later. What happens?', 'The chart shows the corrected number, marked as read later. The message you got keeps the number it was sent with. A late number opens no old warning and starts nothing.'],
        ['Can my team see my checks?', 'A check on something you share can be read by the people who may see it, and it says whose it is. They can make their own from it with their own limit. What an agent found out for you stays with you.'],
        ['Is there an end to it?', 'You can pause it until a date, or stop it. Stopping ends only the check: a Workflow, an experiment or an agent that is already at work goes on until you stop that.'],
      ],
    },
  ],

  close: {
    title: 'Look less.<br>Know more.',
    text: 'Join the 0.3 Alpha and hand over the first number you look at every morning.',
  },
};
