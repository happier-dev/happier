// App map (/features/app-map): what your app can do, as pictures of its own screens, with the way in, how you know that it works, and the tests that look after
// each feature. Live scenes (../scenes/app-map): a treasure map with a rather small dragon, signs at the zoo, the app's own view "Your app", holiday photos with
// one person missing, a mobile that swings, a snowman in April and a hedge maze with an ice cream van in it.
// Truth: .project/plans/2026-12-20-application-qa/PROPOSAL-APP-MAP.md (F8 to F11) and the approved design (.happier/design-lab/qa-1216, qmap). Its words are kept
// apart: "No test linked yet", "Its test was moved or renamed", "Its test can't be read" and "Not reached" are four different things. The map never says that a
// feature works, it has no percentage, and it never changes without a person's yes. It lives in the repository, beside the tests.
import { facts } from '../scenes/markup.js';
import * as hang from '../scenes/app-map/hang.js';
import * as island from '../scenes/app-map/island.js';
import * as maze from '../scenes/app-map/maze.js';
import * as photos from '../scenes/app-map/photos.js';
import * as snowman from '../scenes/app-map/snowman.js';
import * as view from '../scenes/app-map/view.js';
import * as zoo from '../scenes/app-map/zoo.js';

const more = (...links) => `<p class="ed-more">${links.map(([href, label]) => `<a href="${href}">${label} →</a>`).join('')}</p>`;
/** A scene, what else is true about it, and where to read on. */
const scene = (s, list, ...links) => ({ type: 'custom', html: `${s.html}${facts(list)}${links.length ? more(...links) : ''}`, mount: s.mount, bleed: true });
/** A table that becomes one card a row on a phone. The first cell of a row is its heading. */
const table = (name, heads, rows) => `<div class="tb"><table><caption>${name}</caption><thead><tr>${heads.map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.map(([h, ...cells]) => `<tr><th scope="row">${h}</th>${cells.map((c, i) => `<td data-h="${heads[i + 1]}">${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

const SAYS = table('What the map says about a feature', ['It says', 'That means', 'And you can'], [
  ['No test linked yet', 'Its page names no test. Perhaps there is one, and nobody has linked it.', 'Make one, or name the one there is.'],
  ['Test failed yesterday', 'One of its tests didn’t pass. That counts, however many others did.', 'Open the result at the step where it stopped.'],
  ['Test passed yesterday', 'The test passed. It doesn’t say that everything about the feature works.', 'Leave it. On the map, such a feature is quiet.'],
  ['Its test was moved or renamed', 'The page names a test that isn’t in the project any more.', 'Choose the right one, and see the line that changes.'],
  ['Its test can’t be read', 'Some files couldn’t be read, and it’s one of them. Happier doesn’t guess what is in it.', 'See how many files it is about.'],
  ['Not reached', 'An agent couldn’t get in, or never got that far. The reason stands beside it.', 'Sign in with a role that may, and let it try again.'],
]);

export default {
  docs: 'https://docs.happier.dev',

  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'See what your app can&nbsp;do.<br>And what nobody&nbsp;tests.',
    lede: 'A map of your whole app: every feature with a picture, the way in, and the tests that look after it. An agent draws the first one, and you put it&nbsp;right.',
    scene: island.html,
    mount: island.mount,
  },

  sections: [
    {
      id: 'first-map',
      title: 'An agent finds everything.<br>You say what it’s&nbsp;called.',
      lede: 'It goes through your app while you watch, or while you do something else. Then you get a proposal with pictures, and you correct it until it’s really your&nbsp;app.',
      ...scene(zoo, [
        ['Two questions before it starts', 'Where your app runs and who it signs in as. In a browser, a simulator or on a desktop, as with every try.'],
        ['You read what goes in', 'Each page with its picture, exactly as it will lie in your repository. Then choose: commit, or a pull request.'],
        ['Not now?', 'Nothing is lost. What it found waits for you in Overview, with everything you’ve corrected so far.'],
        ['Where it couldn’t get in', 'That part is named, with the reason. It isn’t left out quietly, and nothing you had is taken away.'],
      ], ['#limits', 'Who can see the pictures']),
    },
    {
      id: 'your-app',
      title: 'Your app, in pictures.<br>What needs you comes&nbsp;first.',
      lede: 'Open a feature, and you see how to get there, how you know that it works, and which tests look after it. Go on, press&nbsp;something.',
      ...scene(view, [
        ['Real screens', 'Every picture is cut from your own app, in groups a person would name: getting started, every day, when the month ends.'],
        ['Quiet when there’s nothing to say', 'A line stands under a picture only if somebody should look. The rest stays silent.'],
        ['The same results as your tests', 'The map reads them from the list right beside it, so the two never tell you different things.'],
        ['On your phone, too', 'Two pictures side by side, and the way in as written steps you can follow with your thumb.'],
      ], ['#says', 'What each line means']),
    },
    {
      id: 'gap',
      title: 'A list of tests never says<br>what nobody&nbsp;tests.',
      lede: 'It’s like holiday photos. One person is in none of them, the one who takes them, and nobody notices. Put the family beside the photos, and you see it at&nbsp;once.',
      ...scene(photos, [
        ['Make a test', 'From the recording of the feature, or an agent tries it once first. Its steps run without AI before you save them.'],
        ['It shows up right away', 'Save the test, and the feature names it in the same change. From then on you see how it went.'],
        ['Several features, one test', 'A test may look after more than one, and a feature may have more than one test.'],
      ], ['/features/app-testing#saved-tests', 'How a test is made'], ['/features/app-testing#nobody-there', 'When it runs']),
    },
    {
      id: 'change',
      title: 'Change one thing.<br>Try what hangs on&nbsp;it.',
      lede: 'A pull request touches the filters. Who else could notice? An agent reads the change and your map, suggests three features and says why. Afterwards you see how far it got with&nbsp;each.',
      ...scene(hang, [
        ['You have the last word', 'Leave one out or add another before you start. There may be more than three.'],
        ['When nobody is there', 'It chooses by itself and writes the list down before its first step, so it can’t forget one later without you seeing it.'],
        ['Nothing slips away', 'What it never got to stays in the answer as not reached, also when it got to none at all.'],
        ['No false all-clear', 'If one check couldn’t be done, the result begins with that, and doesn’t say there’s nothing to fix.'],
      ], ['/features/app-testing', 'Let an agent try a change'], ['/features/reviews', 'Together with a code review']),
    },
    {
      id: 'stays-true',
      title: 'Your app changes.<br>The map gets a&nbsp;correction.',
      lede: 'A menu gets another name, and the way in isn’t right any more. The next agent that walks it notices, and suggests what to change. You look, and say&nbsp;yes.',
      ...scene(snowman, [
        ['Only what you’ve confirmed', 'You see the line that is different and where it goes: onto this pull request, or on one of its own.'],
        ['One suggestion a result', 'Not ten. It comes with the result of a try, and never in between.'],
        ['Nobody searches your app at night', 'Corrections come from agents that were there anyway. Nothing scans in the background.'],
        ['You can write in it yourself', 'Press Edit and change the words where they stand. You see the difference before it’s saved.'],
      ]),
    },
    {
      id: 'agents',
      title: 'Nobody looks for<br>the way in&nbsp;twice.',
      lede: 'The next agent begins where the last one left off: it knows where to press, and what there is to see when it&nbsp;works.',
      ...scene(maze, [
        ['A tester starts at the door', 'It follows the written way instead of trying every menu, and tries what you wrote under Also try.'],
        ['A repair can be shown', 'The agent that repaired something knows where in the app you’d see it, and what should be there.'],
        ['Half a minute to read', 'One short page for each feature, in words a person would use. No component names, no routes.'],
        ['For people, too', 'Somebody joins your team? They can walk through the whole app before the first coffee is cold.'],
      ], ['/features/agent-swarms', 'Let several look after it']),
    },
    { type: 'custom', id: 'says', title: 'What the map says,<br>and what it&nbsp;means.', lede: 'Six different things, and each has its own words. The map never says that a feature works, because a test can’t promise&nbsp;that.', html: SAYS },
    {
      type: 'extras',
      id: 'limits',
      title: 'Who sees what,<br>and where it&nbsp;ends.',
      items: [
        { icon: 'person', title: 'Whoever may read the repository', text: 'The map lies in it, beside your tests. Before you keep a picture, you read the repository’s name and whether it’s private or public.' },
        { icon: 'image', title: 'You choose the pictures', text: 'Each one is shown exactly as it will be kept. Take another moment of the recording, or leave it out. Without a picture, words do the job.' },
        { icon: 'key', title: 'Roles it can’t sign in as', text: 'If only an owner sees a page and the agent isn’t one, that page says Not reached. Sign in as the owner, and it goes on from there.', href: '/features/secrets' },
        { icon: 'globe', title: 'Somebody else’s app', text: 'It asks you the same as every try does: where the app runs, as whom, and before anything that matters. The map asks for nothing extra.', href: '/features/app-testing' },
        { icon: 'gauge', title: 'No percentage', text: 'Eighty per cent of what? The map tells you which feature has no test. That is something you can do something about.' },
        { icon: 'clock', title: 'A picture is from its day', text: 'It says from when it is. A test that passes keeps no film, so the picture changes when somebody corrects the page.' },
        { icon: 'search', title: 'What somebody found', text: 'The map isn’t everything your app can do. It’s what an agent and you have found so far, and it says who changed it last.' },
        { icon: 'moon', title: 'It rests when you don’t look', text: 'Its pages are read when you open it, and the pictures as they come into view. No work goes on for the map in the background.' },
        { icon: 'folder', title: 'It needs a repository', text: 'That is its one home, so there’s only ever one map. If its files can’t be read, it says so and never looks like an empty one.', href: '/features/git' },
      ],
    },
    {
      type: 'ledger',
      id: 'inside',
      title: 'What lies in<br>your&nbsp;repository.',
      rows: [
        {
          title: 'One page for each feature',
          claim: 'Plain text you can read, edit and review.',
          body: 'A name, how you know that it works, the way in, what else to try, and the tests that look after it. It goes through review like the rest of your code, and it keeps its file name when you change its title.',
          specs: [['One feature', 'One short page'], ['Its picture', 'At most one small file beside it'], ['Its tests', 'Named on the page, one direction only']],
          code: { title: 'invite-somebody.md', html: '<span class="c-sun"># Invite somebody</span>\nYou know it works when Mika stands\nin the list as “Invited just now”.\n<span class="c-dim">![Picture from 28 December](…)</span>\n\n<span class="c-sun">## The way in</span>\n1. Open Settings in the side column\n2. Choose Household\n3. Press Invite somebody\n4. Type an address and send it\n\n<span class="c-sun">## Also try</span>\nThe same address twice.\n\n<span class="c-sun">## Tests</span>\nNone linked yet' },
          cap: 'What the page of the example app looks like.',
        },
        {
          title: 'No results in it',
          claim: 'They stay where they belong.',
          body: 'How a test went isn’t copied into the map. It’s read together with your tests when you open it, so an old map can’t claim an old result. And there’s no second list anywhere that could get out of step.',
          specs: [['In the repository', 'Pages, small pictures, links to tests'], ['With your tests', 'Results, runs and recordings'], ['When you close it', 'Nothing goes on working']],
          code: { title: 'what you open', html: '<span class="c-dim">Pages</span>      from the project’s files\n<span class="c-dim">Results</span>    from your tests\n<span class="c-dim">Pictures</span>   as they come into view\n\n<span class="c-sun">Invite somebody</span>\nNo test linked yet' },
          cap: 'Text first, then the pictures.',
        },
      ],
    },
    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about<br>the app&nbsp;map',
      items: [
        ['Do I have to write the map myself?', 'No. An agent goes through your app and suggests it, with pictures and names. You correct what isn’t right and keep it. You can write or change a page by hand at any time.'],
        ['Does it tell me that a feature works?', 'No, and that’s on purpose. It says that a test passed, and when. Whether everything about a feature works, one test can’t know. See <a href="#says">what each line means</a>.'],
        ['Do I need tests before I have a map?', 'No. You can begin the other way round: first the map, then a test for what matters most. As long as there are none, the map says that once and leaves the pictures alone.'],
        ['What about parts only an admin sees?', 'If the agent’s sign-in may not go there, the feature is listed as not reached, with the reason. Give it a sign-in that may, and it tries again.'],
        ['Can something private end up in a picture?', 'Only if you let it. You see each picture as it will lie in the repository, and who can read it there, before anything is written. You can take another one or leave it out. Use a test account, as you would for any test.'],
        ['Which apps can it draw?', 'Those an agent can try: websites and web apps, iOS apps in the simulator, Android apps in the emulator, and apps on a computer it can control. <a href="/features/app-testing#where">Where a try can run</a>.'],
        ['Does the map change by itself?', 'Never. An agent can suggest a correction together with a result, and you decide. If your app changes and nobody walks that way, the page stays as it was, and its picture says from which day it is.'],
        ['Can I keep it only in Happier?', 'No. It belongs to the project, like its tests, so it lives in the project’s repository. That way there is one map, and everybody who works on the project has the same.'],
        ['Is it the same as test coverage?', 'No. Coverage counts lines of code that ran. The map is about what somebody can do in your app, and says for each of those things whether a test looks after it.'],
      ],
    },
  ],

  close: {
    title: 'Here be a very<br>small&nbsp;dragon.',
    text: 'Join the 0.3 Alpha and let an agent draw the map of your app.',
  },
};
