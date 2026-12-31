// Goals, experiments and hill climbs (/features/goals): say what has to be true, also as a number, and agents climb until it is. One story:
// what each word means (a sloth, a beach, a long jump), the goal (a ball in a tree, swings, the app, the dishes, the milk, the app's proposal), the
// climb (a hill in fog, ten cases, a wardrobe, a suitcase, the limits), the night and the morning (a lake, the path, a dog, a door frame, candy
// floss) and where all of it is found again. Scenes are in ../scenes/goals; phone, ask, cases, limits, path and shelf are the app's own parts.
// Facts: .project/plans/2026-12-27-agents-at-work/08 (goals, experiments), 06 (checks belong to the exact version), 14 (visitors), 11 (Watch) and
// design/08.md. Software factory shows a goal for a whole crew and three attempts side by side; visitors are told on /features/ab-testing.
import { limits, path, phone } from '../scenes/goals/app.js';
import * as ask from '../scenes/goals/ask.js';
import * as cases from '../scenes/goals/cases.js';
import * as climb from '../scenes/goals/climb.js';
import * as dishes from '../scenes/goals/dishes.js';
import * as dog from '../scenes/goals/dog.js';
import * as door from '../scenes/goals/door.js';
import * as floss from '../scenes/goals/floss.js';
import * as house from '../scenes/goals/house.js';
import * as jump from '../scenes/goals/jump.js';
import * as lake from '../scenes/goals/lake.js';
import * as milk from '../scenes/goals/milk.js';
import * as shade from '../scenes/goals/shade.js';
import * as shelf from '../scenes/goals/shelf.js';
import * as sloth from '../scenes/goals/sloth.js';
import * as suitcase from '../scenes/goals/suitcase.js';
import * as swings from '../scenes/goals/swings.js';
import * as tree from '../scenes/goals/tree.js';
import { facts } from '../scenes/markup.js';

/** A scene and what else is true about it; `after` is one quiet line under the facts. */
const scene = (s, list, after = '') => ({ type: 'custom', html: `${s.html}${list.length ? facts(list) : ''}${after && `<p class="gx-after">${after}</p>`}`, mount: s.mount, bleed: true });

export default {
  docs: 'https://docs.happier.dev',

  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Don’t ask for better.<br>Ask for twice as fast.',
    lede: 'Set a goal, in words or as a number, and your agents hill climb to it. They try, measure, keep what helps and take back what doesn’t, until you’re satisfied and nothing you care about is broken.',
    scene: sloth.html,
    mount: sloth.mount,
  },

  sections: [
    {
      ...scene(shade, [], 'The answer can come from a measurement, from somebody who looks, or from your visitors. That last kind is an <a href="/features/ab-testing">A/B test</a>.'),
      id: 'which',
      title: 'A goal, an experiment,<br>a hill climb.',
      lede: 'Three things you can ask for. You don’t need the words, only the sentence.',
    },

    {
      ...scene(jump, []),
      id: 'already',
      title: '“My agent already<br>has goals.”',
      lede: 'Good. Keep them. Happier uses your agent’s own goal and adds what a goal alone doesn’t have: the tape measure, the other tries and the white line.',
    },

    {
      ...scene(tree, []),
      id: 'until-true',
      title: 'Keep going<br>until it’s true.',
      lede: 'Say what done looks like, in one sentence. Agents try, check and try again until it is, or until the limit you set.',
    },

    {
      ...scene(swings, [
        ['One sentence is enough', '“Keep going until all checkout tests pass.” Write it like any other message, type /goal, or open the goal in the composer. You need no plan and no task list.'],
        ['It checks before it stops', 'After each turn the agent looks at the goal. If something is still open, it goes on by itself.'],
        ['It doesn’t go on forever', 'Four rounds, unless you change it, and a budget if you set one. After three that bring nothing, it stops and says why.'],
      ]),
      id: 'one-sentence',
      title: 'Say it once.<br>Not forty times.',
      lede: 'Without a goal, an agent stops after every step and waits for your next “go on”. With one, it knows what to do next.',
    },

    {
      ...scene(phone, [
        ['Now, or tomorrow', 'Setting a goal in the composer only saves it. In a message, add “don’t start yet”. Close the app, come back, and press “Start now” when you like.'],
        ['Change it while it works', 'Edit the sentence or a condition at any time. You see which checks still count, and which have to be done again.'],
        ['You always see why it stopped', 'It reached the goal, you stopped it, it hit a limit, or it needs you. Each one has its next step.'],
        ['With the agent you use', 'Agents that can follow a goal themselves do it their own way. For the others, Happier keeps them going.'],
      ]),
      id: 'on-your-phone',
      title: 'One message.<br>That’s the whole setup.',
      lede: 'Send it from your phone and put the phone away. The goal stays in the conversation, and every condition says how it stands.',
    },

    {
      ...scene(dishes, [
        ['Fast and broken isn’t done', 'Say “under 2 seconds” and “payments still work”. A quick page with a broken checkout leaves the goal open.'],
        ['“Not known yet” is an answer', 'What nobody has checked is never shown as passed. It says what is missing, and who can find out.'],
        ['Skipping doesn’t count', 'Hide, skip or cancel the one test that fails, and the goal still says 33 of 34.'],
        ['It belongs to this version', 'A check that passed on yesterday’s code says nothing about today’s. After a change, it is made again.'],
      ], 'A condition can be a test, a number, a sentence somebody judges, or your own yes. Want a person or another agent to look at the code itself? <a href="/features/reviews">See Reviews</a>.'),
      id: 'done',
      title: '“Done!” gets checked<br>before you hear it.',
      lede: 'Everybody knows the pan that is “soaking”. A goal can have several conditions, and all of them have to be true.',
    },

    {
      ...scene(milk, [
        ['Several numbers at once', 'Loads in under 2 seconds, costs less than €20 a day, no test left out. All of them have to be true together.'],
        ['You always see now and then', 'Each line has its unit, its target and where it stands: under 2 seconds, now 3.4.'],
        ['Read, never guessed', 'From a script, a test report, a plugin or your own analytics. What an agent only says is not a number.'],
        ['Good enough, and the aim', '“Under 2 seconds” says when it may stop. “Ten times as fast” is what it thinks about.'],
      ]),
      id: 'number',
      title: '“Faster” is a wish.<br>A number is a goal.',
      lede: 'A wish leaves room for surprises. Say how much, and everybody knows when it’s done, you too.',
    },

    {
      ...scene(ask, [
        ['No number? It finds one', 'It says what could be counted, which data it needs, and reads it once before anything is tried.'],
        ['Nothing is measured so far?', 'Then a small measurement is the first step: a script or an event, one reading, and the question whether to go on.'],
        ['Or somebody looks', 'Whether a text is kind can’t be counted. Then you or another agent can be the check.'],
      ], 'You can also start from a goal, from a number that got worse, from a page or a design, or with New on the page Experiments.'),
      id: 'ask',
      title: 'You don’t have to know<br>how to measure it.',
      lede: 'Say what bothers you. The agent proposes what to count, shows today’s number, and you change it or say yes.',
    },

    {
      ...scene(climb, [
        ['Hill climbing, in one sentence', 'Take a step, measure, stay if it’s higher, go back if it isn’t, and do that again.'],
        ['The best one is safe', 'However odd the next idea is, the flag stays where it was highest until something is higher.'],
        ['Every try leaves a lesson', 'The next one knows what was tried and why it didn’t work.'],
        ['A small top isn’t the end', 'After three tries without gain it begins somewhere else. How far away? <a href="#how-bold">Careful, or bold</a>, you say.'],
      ]),
      id: 'climb',
      title: 'Let it climb.<br>One step after another.',
      lede: 'This is a hill climb. Nobody knows where the top is, but everybody can tell whether the last step went up.',
    },

    {
      ...scene(cases, [], 'Anything a script, a report, a plugin, your analytics or a person can judge will do. <a href="/use-cases/overnight-research">Follow one night, twelve tries</a>.'),
      id: 'cases',
      title: 'What people<br>let it climb.',
      lede: 'If it can be counted, it can get better while you do something else. Pick one, and this is what you send.',
    },

    {
      ...scene(house, [
        ['Careful', 'One small change after another, always from the best version. For something that is nearly good.'],
        ['Big steps', 'A list of really different ideas first, the most promising side by side. Stuck three times in a row, it begins somewhere else. This is where you start, unless you choose another.'],
        ['Start from scratch', 'It leaves what is there aside and builds its own. For when small repairs will never get there.'],
      ]),
      id: 'how-bold',
      title: 'Careful, or bold?<br>You say.',
      lede: 'Some things need a small push. Some need another way in. Tell it how far it may move from what you have.',
    },

    {
      ...scene(suitcase, [
        ['Say what must stay', 'Payments work, no test is left out, the pictures stay sharp. One line for each.'],
        ['Looked at on every try', 'Faster and broken is never kept by itself, however fast it is. You see what it broke.'],
        ['It holds for the whole climb', 'Step nine has to keep what step two kept. The best version passed all of it.'],
        ['Your live site waits', 'Tries are made in their own copy. Nothing goes online until you say so.'],
      ]),
      id: 'guards',
      title: 'Much better.<br>And nothing broken.',
      lede: 'Getting lighter is easy if you leave the teddy at home. So you also say what has to stay, and every single try is checked for it.',
    },

    {
      ...scene(limits, [
        ['Good enough, and the aim', 'Good enough says when it may stop. The aim is what it should think about, ten times faster if you like. Missing the aim is not a failure. <a href="/use-cases/make-it-faster">Follow a climb from 4.2 to 1.6 seconds</a>.'],
        ['Your permissions stay', 'A long night changes nothing about what an agent may do. Publishing and spending ask you, as always.'],
        ['Stop means stop', 'Nothing new starts. A try that is already running ends properly, and everything measured so far stays.'],
      ]),
      id: 'how-far',
      title: 'It stops<br>where you say.',
      lede: 'Tries, money and time. The one that comes first ends the night, and you see beforehand which one that will be.',
    },

    {
      ...scene(lake, [
        ['Every try is counted the same way', 'The same page, the same data, the same computer, several times. Then a difference means something.'],
        ['The best one so far stays', 'The next try starts from it. A bad try costs a try, never your progress.'],
        ['It remembers what didn’t work', 'Each round gets a list of what was tried and what it taught, so nobody tries the bigger stone twice.'],
        ['You can say something in between', '“Leave the photos alone.” Write it in the session, and the next try knows. <a href="/use-cases/overnight-research">Follow one night, twelve tries</a>.'],
      ]),
      id: 'experiments',
      title: 'Go to sleep.<br>It keeps trying.',
      lede: 'Ask for “as fast as you get it until morning”. The agent tries, measures, keeps what helps and leaves what doesn’t.',
    },

    {
      ...scene(path, [
        ['Before and after', 'Open both versions and see for yourself. Then keep the new one, or go back to any other.'],
        ['Try this differently', 'A good idea, badly done? Send that one try back. Or say “not this again”, and it stays away from it.'],
        ['Nothing helped?', 'Then it says where the time really goes, and asks whether it may touch that part, too.'],
      ], 'The same path is there while it still runs. <a href="#all-in-one-place">Every experiment of a project is on one page</a>.'),
      id: 'path',
      title: 'In the morning,<br>see what helped.',
      lede: 'Each step says what was changed and what it brought. What didn’t work is there as well, with the reason.',
    },

    {
      ...scene(dog, [
        ['It shows you the good ones', 'The fastest, the sharpest and those in between, each the best in its own way.'],
        ['The last word is yours', 'Keep a version that isn’t the best if you like it more. One line says which condition it doesn’t meet.'],
        ['No number? You look', 'Which logo is nicer can’t be measured. Then a person picks the better one, and that counts.'],
      ]),
      id: 'two-wishes',
      title: 'You can’t have both?<br>Then you choose.',
      lede: 'Faster, but the photos get worse. Cheaper, but slower. When two wishes pull at the same blanket, an agent shouldn’t decide for you.',
    },

    {
      ...scene(door, [
        ['Whoever builds it doesn’t measure it', 'The check is kept where the builder can’t change it. If the way of measuring changes, you see it, and counting starts again.'],
        ['Same work, or no result', 'Tests that run faster because some were left out don’t count as faster.'],
        ['Two different numbers?', 'Then you see both. Take another version, or ask for one more measurement.'],
        ['“I can’t tell” is allowed', 'If one version differs as much by itself, the agent says so and suggests a steadier way, such as measuring at night.'],
      ], 'Is it your visitors who should decide? <a href="/features/ab-testing">Show two versions to real people</a>, and let them.'),
      id: 'measured-again',
      title: '“It’s better”<br>gets measured twice.',
      lede: 'Before you hear that something has improved, somebody else measures the chosen version again, from the beginning.',
    },

    {
      ...scene(floss, [
        ['Raise the bar', 'Under 2 seconds is reached? Say “now under 1”, and it goes on from the best version, not from the beginning.'],
        ['“Don’t try this again”', 'One press, and it stays away from that idea. Or say how to try it differently.'],
        ['Keep any of them', 'The one you like best doesn’t have to be the fastest. Go back to an earlier one whenever you want.'],
        ['And it stays that good', 'Let the same number be watched afterwards. When it gets worse, you hear about it, and the next climb can begin. <a href="/use-cases/the-number-fell">See one number fall and come back</a>.'],
      ], 'It also works the other way round: a number falls, you hear about it, agents make it better than it was, and the same check goes on watching. <a href="/features/tell-me-when">Tell me when</a>.'),
      id: 'satisfied',
      title: 'It’s finished<br>when you’re satisfied.',
      lede: 'Good enough is where it stops and asks. Look at it, want more, rule something out, and send it on.',
    },

    {
      ...scene(shelf, [
        ['What runs, waits and ended', 'One page for a project. A question for you stands apart, so you don’t have to look for it.'],
        ['Also what brought nothing', 'With the reason. The next person doesn’t have to find out again.'],
        ['Compare what you have', 'Three versions exist already? Have them measured side by side. No goal needed.'],
        ['With and without visitors', 'A/B tests are in the same list, marked as such.'],
      ]),
      id: 'all-in-one-place',
      title: '“Didn’t we try that<br>in March?”',
      lede: 'All your experiments are on one page, with what each one brought. You did, by the way. It didn’t help.',
    },

    {
      type: 'extras',
      id: 'more',
      title: 'Goals work<br>with everything else.',
      lede: 'Use one in a single session, or put a whole crew behind it.',
      items: [
        { icon: 'factory', href: '/features/software-factory#goal', title: 'One goal for a crew', text: 'A lead splits the work, and every agent fills a part of the same goal.' },
        { icon: 'subagents', href: '/features/agent-swarms', title: 'Many agents at once', text: 'See who works on what, step in, and get one result back.' },
        { icon: 'layers', href: '/features/software-factory#attempts', title: 'Three ways side by side', text: 'Each idea gets its own copy of the code. The fastest that holds is the one to keep.' },
        { icon: 'bell', href: '/features/tell-me-when', title: 'Tell me when it slips', text: 'Keep the number under watch, and hear about it when it gets worse again.' },
        { icon: 'chart', href: '/features/ab-testing', title: 'Ask your visitors', text: 'An experiment where real people decide which version stays.' },
        { icon: 'review', href: '/features/reviews', title: 'Have it reviewed', text: 'The version you keep comes back as an ordinary change, ready to be read.' },
        { icon: 'repeat', href: '/features/workflows', title: 'Run it every week', text: 'Save an experiment and start it again, by hand or on a schedule.' },
        { icon: 'plan', href: '/features/tasks', title: 'A plan with a goal', text: 'A big job has its conditions on the plan itself, beside its tasks.' },
        { icon: 'capture', href: '/features/app-testing', title: 'A tester as the check', text: 'Let an agent click through the app, and make that a condition.' },
      ],
    },

    {
      type: 'ledger',
      id: 'details',
      title: 'What counts,<br>in detail',
      rows: [
        {
          title: 'What a condition can be',
          claim: 'Anything somebody can check.',
          body: 'One condition is enough. With several, all of them have to be true for the same version.',
          specs: [
            ['Yes or no', 'Tests, a build, a review, a page that opens'],
            ['A number', 'With its unit, its target and where it comes from'],
            ['A guard', 'Something that must not get worse, such as payments'],
            ['A judgement', 'Another agent gives a second opinion, or a person says yes'],
          ],
          code: { title: 'A goal with three conditions', copy: '/goal The order page opens in under 2 seconds. Payments still work. No test is skipped.', html: '<span class="c-sun">/goal</span> The order page opens in under 2 seconds.\n      Payments still work.\n      No test is skipped.' },
          cap: 'The same words work as an ordinary message.',
        },
        {
          title: 'Where numbers come from',
          claim: 'From what was really measured, never from what an agent says.',
          body: 'Try the source once before you use it. You see the value, its unit, its period and where it was read.',
          specs: [
            ['Your project', 'A command or a script, such as a benchmark or a test report'],
            ['Your tools', 'Any plugin that can read a number, and your own analytics'],
            ['The right computer', 'The report of the computer that did the work, not an old file on yours'],
            ['Nothing yet?', 'Setting up a small measurement is then the first step'],
          ],
          code: { title: 'A reading', copy: 'pnpm bench:order-page', html: '<span class="c-sun">$</span> pnpm bench:order-page\n\nOrder page, on a phone       <span class="c-dim">build-02</span>\n5 runs   3.3  3.4  3.5  3.4  3.6\nMiddle   <b>3.4 s</b>\n<span class="c-dim">Target   under 2 s</span>' },
          cap: 'Your own command. The middle of five runs counts.',
        },
        {
          title: 'When something gets in the way',
          claim: 'What was measured is never lost.',
          body: 'A long run meets a closed laptop, a restart or a failed build. It says what happened and goes on from the best version.',
          specs: [
            ['A computer goes offline', 'Wait for it, or measure on another one. Then the starting point is measured there, too'],
            ['A restart', 'The best version is measured once more before older numbers count again'],
            ['A build fails', 'That try has a reason and no number'],
            ['You change the target', 'It counts from the next try. Older ones keep the rule they were judged by'],
          ],
          code: { title: 'What you see', copy: 'devbox is offline. 6 tries measured, best 2.0 s.', html: '<b>devbox is offline</b>\n6 tries measured, best <b>2.0 s</b>\n\n<span class="c-dim">Wait for devbox</span>\n<span class="c-dim">Measure on build-02 instead</span>' },
          cap: 'Your choice, and the earlier numbers stay in view.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about goals, experiments and hill climbs',
      items: [
        ['Do I need a plan first?', 'No. A goal is one sentence in an ordinary session. Plans, tasks and crews are there when a job is big enough to need them. <a href="/features/tasks">More on plans and tasks</a>.'],
        ['What if I don’t know how to measure it?', 'Say it in plain words. The agent proposes a check, shows which data and permission it needs, and you change it or say yes. If there is no number, a second opinion or your own eyes are a valid check.'],
        ['Can an agent cheat to reach the goal?', 'It’s the first thing we thought of. Leaving out a failing test leaves the goal open, whoever builds a version doesn’t measure it, and the check is kept where the builder can’t edit it. For what really matters, still have the change reviewed.'],
        ['How do I keep it from spending all night?', 'Set how many tries, how much money and until when. Happier shows which one ends it first. Where a price per try isn’t known, there is no money limit to set, so use tries and time.'],
        ['What happens when it can’t reach the goal?', 'It says so. You see what is still open, the best version so far and what was tried. Let it go on, change a condition, or keep a version anyway. Nothing is chosen or published by itself when no version meets every condition.'],
        ['The agent says it’s finished. Why is the goal open?', 'Because a condition isn’t known or isn’t true. The screen tells you which one and what comes next. Sometimes it only waits for a test that is still running, or for you.'],
        ['My agent already has goals. Why use them in Happier?', 'Keep using them. Where an agent has its own goal, Happier uses that one. Around it you get conditions with real numbers, many ways tried and measured, things that must stay on every try, a second measurement by somebody else, and all of it on your phone. <a href="#already">See the difference</a>.'],
        ['What is hill climbing?', 'Improving something in small steps when nobody knows the best answer. Change one thing, measure, keep it if the number got better, take it back if it didn’t, and go on from the best version. The weak point is a small top with nothing higher around it. That’s why Happier can begin somewhere else and still keep the best one. <a href="#climb">Watch a climb</a>.'],
        ['What’s the difference between a goal and an experiment?', 'A goal says when something is finished. An experiment tries several ways, measures each one and keeps the best. A hill climb is experiments in a row, each from the best so far. You can have a goal without an experiment, and compare three versions without a goal.'],
        ['Does it change my live site?', 'No. Tries are made in their own copy. Applying, merging or publishing the version you keep is a separate step, with the permission it always needs.'],
        ['Is this the same as A/B testing?', 'An A/B test is an experiment where your visitors give the answer. It needs enough people and a few days. Here, tests and measurements answer, so it can go through many tries in one night. <a href="/features/ab-testing">See A/B testing</a>.'],
        ['Does my computer have to stay on?', 'The one that does the work does. That can be a server or a cloud computer instead of your laptop, and you follow it on your phone. <a href="/features/always-on">More on work that goes on without you</a>.'],
        ['Which agents can follow a goal?', 'Claude Code, Codex and the other agents you run in Happier. Some have goals of their own, and Happier uses them. For the rest, Happier checks after each turn and sends them on. <a href="/agents">See all agents</a>.'],
        ['Can I use it for something other than code?', 'Yes. “Twelve product texts, none longer than 80 words, and Priya says yes to each” is a goal. So is a report in which every number has its source.'],
        ['Can I use a goal in a session I share with my team?', 'Yes. In a session others write in, going on by itself only has the rights that hold for everybody there. So it asks more often, and the goal says so where you set it.'],
        ['Who can see my goals and results?', 'The people who can open the session or the project. They are part of it and just as protected: with end-to-end encryption on, our server can’t read them. <a href="/security">How your data is protected</a>.'],
      ],
    },
  ],

  close: {
    title: 'What should be twice as good tomorrow?',
    text: 'Join the 0.3 Alpha, say the number, and let them climb.',
    gaTitle: 'What should be twice as good tomorrow?',
    gaText: 'Goals, experiments and hill climbs for the coding agents you already use, on your own computers.',
  },
};
