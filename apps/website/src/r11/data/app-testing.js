// App testing (/features/app-testing): an agent uses your app the way a person does while you watch or take over; what it did
// becomes a test that runs again without AI, on a pull request, in CI or on a schedule. Every picture is a frame of the one
// approved design (.happier/design-lab/qa-1216), with its example app Ledger and the change "Add saved filters".
// #app-map leads to /features/app-map (PROPOSAL-APP-MAP.md) with a mosquito of its own.
// #simulators: the devices.simulator.* Actions and the App's own device tools (simulatorDeviceToolsTranslations.ts); a push is iPhone only.
// #scenarios, #carry-on and #nobody-there tell where a test comes from and what happens to it afterwards: Say what should work, From a QA run and Record it
// yourself (qhome-menu), Record from here (qtest-record), Save all as tests (qsave-all), and the four starts of a suite (plan units U3 and U6).
// Six more live scenes (../scenes/app-testing) open its chapters: the royal food taster, a crime scene with DO NOT MERGE tape, the chair testing
// machine, a drawing slate you shake clean, one door with a new sign, and a photo studio with painted backdrops. What they say comes from the same example.
import { facts } from '../scenes/markup.js';
import * as chairs from '../scenes/app-testing/chairs.js';
import * as crime from '../scenes/app-testing/crime.js';
import * as door from '../scenes/app-testing/door.js';
import * as hum from '../scenes/app-testing/hum.js';
import * as record from '../scenes/app-testing/record.js';
import * as rounds from '../scenes/app-testing/rounds.js';
import * as slate from '../scenes/app-testing/slate.js';
import * as studio from '../scenes/app-testing/studio.js';
import * as taster from '../scenes/app-testing/taster.js';
import * as zebra from '../scenes/app-testing/zebra.js';

const S = [2880, 1880];
const scene = (one, list) => ({ html: `${one.html}${facts(list)}`, mount: one.mount, bleed: true });
const pic = (id, h, crop, mcrop, alt) => ({ r11: `app-testing/${id}`, size: [2880, h], crop, mcrop, alt });

export default {
  docs: 'https://docs.happier.dev',

  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'An agent tries it first.<br>Then your users do.',
    lede: 'It uses your app in a browser, a phone simulator or on a computer, like a person would. What it did stays as a test.',
    scene: taster.html,
    mount: taster.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'scenarios',
      title: 'Say once what<br>should always work.',
      lede: 'Say it in a sentence, let your agent write the list, or click through it yourself. The steps are kept, and they are your test.',
      ...scene(record, [
        ['Every step gets a check', 'Such as “still 6 transactions”. Happier suggests checks from what is on the page, and you add the ones you want.'],
        ['Save one, or all of them', 'Save all as tests keeps the whole list at once and adds it to a suite, such as the one for every pull request.'],
        ['Your password stays out of it', 'A password you type becomes a reference to a saved secret. The test never holds the password itself.'],
        ['If two things look the same, you point', '“Dinners out” stands in the sidebar and on top of the page? You say which one is meant before the test is saved.'],
      ]),
    },

    {
      type: 'custom',
      id: 'what-broke',
      title: 'Something broke at 2:18.<br>Here is what happened.',
      lede: 'The report says in one sentence what is wrong, then takes you to the exact moment: what was expected, what happened, and every step with its time.',
      ...scene(crime, [
        ['The recording opens there', 'No scrolling through two minutes of video. It starts at the moment it went wrong.'],
        ['You decide what it is', 'Send the finding to your agent to fix, leave it, or decide later.'],
        ['It also says what it couldn’t see', 'A faked map, a menu nobody opened: the report lists what the run did not cover.'],
      ]),
    },

    {
      type: 'walk',
      id: 'how-it-works',
      title: 'Try it, save it, run it<br>on every pull request',
      lede: 'Your agent just built saved filters for a finance app. The unit tests pass. Does it work?',
      beats: [
        {
          station: 'Try it',
          icon: 'browser',
          title: 'Watch it work through your list',
          text: 'Say what should be true, or let the agent write the list. It clicks, types and checks in your running app, signed in as a test user. Add a check while it runs, or press Take control and hand back when you are done.',
          pic: pic('live', S[1], [650, 84, 2210, 1300], [1600, 60, 1000, 780], 'The agent renaming a saved filter in the app, beside the session with four checks, one being typed, and a recording running.'),
        },
        {
          station: 'See what broke',
          icon: 'pulse',
          title: 'A recording that opens at the moment it went wrong',
          text: 'The report says in one sentence what is wrong, then shows what was expected, what happened and every step with its time. Send the finding to your agent to fix, leave it, or decide later.',
          pic: pic('report', 2086, [800, 590, 1910, 1270], [812, 680, 1190, 1160], 'Importing the same CSV twice adds every row twice: the recording at 2:18, expected 42 rows, got 84, and the steps that led there.'),
        },
        {
          station: 'Save it',
          icon: 'check',
          title: 'Keep the steps as a test',
          text: 'Each action becomes a step with a check, and the test runs once without AI before you save it. Keep it as a file in your repository, or only in Happier. A step that needs judgement can stay with an agent.',
          pic: pic('save', 1994, [720, 80, 1442, 1690], [740, 420, 1400, 1060], 'Save as test: five steps, each with its picture and check, all passed without AI in 6 seconds, saved as a file in this repository.'),
        },
        {
          station: 'Run the suite',
          icon: 'clock',
          title: 'Group tests and choose when they run',
          text: 'A suite runs on demand, on every pull request, from your CI or on a schedule, across browser sizes and an iPhone simulator. Your Playwright tests can run in the same suite.',
          pic: pic('suite', 2652, [970, 126, 1570, 1410], [980, 620, 1200, 960], 'The Nightly suite: its last three runs, 14 tests and a Playwright suite, every day at 02:00.'),
        },
        {
          station: 'On the PR',
          icon: 'branch',
          title: 'The result, where your team reviews',
          text: 'The pull request gets the verdict for the exact commit that was tested, with the pictures you choose and a link to the recording. You see the comment before it is posted, or let it post by itself.',
          pic: pic('pr-comment', 1800, [270, 160, 1770, 1020], [285, 400, 1240, 760], 'A comment on pull request 318: 1 failed, 11 passed, with a picture of the failed check, what was expected, and Watch in Happier.'),
        },
      ],
    },

    {
      type: 'custom',
      id: 'saved-tests',
      title: 'An agent does it once.<br>The machine repeats it.',
      lede: 'Every action becomes a step with a check. The test runs once without AI before you save it, and from then on whenever you like.',
      ...scene(chairs, [
        ['Quick, and no tokens', 'Saved steps replay without a model. All 5 steps here pass in 6 seconds.'],
        ['Yours to keep', 'As a file in your repository, reviewed like the rest of your code, or only in Happier.'],
        ['Some things need an eye', 'A step such as “does this layout look right?” can stay with an agent.'],
        ['Bring your Playwright tests', 'They run in the same suite, and their own report opens from the result. <a href="/use-cases/test-every-release">Test every release</a>'],
      ]),
    },

    {
      type: 'custom',
      id: 'carry-on',
      title: 'Half a test is<br>like half a zebra.',
      lede: 'Your app has grown, and the test ends too early? Record from here: the steps you have run by themselves, and you carry on where they end.',
      ...scene(zebra, [
        ['From any step', 'Choose the step in the test. Everything before it runs first, so your app is in the right place when you take over.'],
        ['You, or your agent', 'Use the app and each click is a step, or say what comes next and let an agent try it.'],
        ['Change one step', 'Edit what it does, add a check or take it out. The test is a file, so you see the change before you commit it.'],
      ]),
    },

    {
      type: 'custom',
      id: 'nobody-there',
      title: 'Two in the morning.<br>Every test runs, and nobody is up.',
      lede: 'A saved test needs no agent and no tokens. The same rounds, with the same checks, whenever you say.',
      ...scene(rounds, [
        ['Four ways to start it', 'Every night at the time you choose, on every pull request, from your CI, or when you press Run.'],
        ['Only what the change touches', 'On a pull request it can run just the tests that cover the changed files.'],
        ['It stops where it is wrong', 'A test doesn’t guess its way around. It stops at that step and shows what it expected and what it found.'],
        ['An agent, only where you want one', 'A step such as “does this look right?” can stay with an agent. All the others run without one.'],
      ]),
    },

    {
      type: 'custom',
      id: 'app-map',
      title: 'What does nobody test?<br>Look at the&nbsp;map.',
      lede: 'A list of tests tells you about everything somebody thought of. The app map shows what your app can do, feature by feature, and which of them nobody looks&nbsp;after.',
      ...scene(hum, [
        ['An agent draws it', 'It goes through your app and suggests a picture, a name and the way in for each feature. You put it right.'],
        ['“No test linked yet”', 'It stands under the picture, first in its group. Press Make a test, and it’s gone.'],
        ['It knows what to try', 'When something changes, an agent picks the features that could notice, and says why. <a href="/features/app-map">See the app map</a>'],
      ]),
    },

    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'Compare before and after',
      items: [
        {
          id: 'before-after',
          wide: true,
          title: 'See the change, not just a green check.',
          text: 'Run the same steps on your main branch and on the pull request, then compare the two recordings side by side, swipe between them or lay one over the other.',
          points: [
            '<span><b>Every step lines up</b>. Pick a step and both sides show the same moment.</span>',
            '<span><b>Before and after</b>. Main is on the left, your pull request on the right.</span>',
          ],
          pic: pic('before', 2074, [800, 440, 1910, 1290], [810, 480, 1190, 900], 'Before on main and After on the pull request, side by side at the same step, with what the run couldn’t see.'),
        },
      ],
    },

    {
      type: 'custom',
      id: 'starting-state',
      title: 'Shake it,<br>and it starts clean.',
      lede: 'Choose the data, who is signed in and what happens to outside services, once for the project or for one test. No run depends on what the last person left behind.',
      ...scene(slate, [
        ['A fresh database each time', 'Reset it with your script, or give each run its own branch and delete it after.'],
        ['Test data written for you', 'An agent writes the seed script; you review it and commit it or open a pull request.'],
        ['No real side effects', 'Payments in test mode, other services answered from a saved run. Email is caught in a test inbox, and the test reads the six-digit code from it.'],
        ['Not set up is not failed', 'If a test’s setup fails, independent tests keep running. If shared setup fails, the report shows which tests couldn’t start.'],
      ]),
    },

    {
      type: 'spotlights',
      id: 'outside-services',
      label: 'Outside services',
      items: [
        {
          id: 'services',
          flip: false,
          title: 'Nobody gets a real email',
          text: 'Decide for every service your app talks to: a test account, a saved answer, the real thing, or nothing at all.',
          pic: pic('services', 2652, [806, 154, 1268, 1022], [806, 154, 1268, 1022], 'Outside services for a run: Stripe in test mode, email caught locally, Google Maps answered from saved responses, Sentry blocked, exchange rates live.'),
        },
      ],
    },

    {
      type: 'custom',
      id: 'repair',
      title: 'One new sign.<br>Not five red tests.',
      lede: 'Happier tells a broken app from a test that lost its way. If five tests stopped at the same step, you see the cause once, with a suggested fix for all five.',
      ...scene(door, [
        ['The check never changes behind your back', 'A repair changes how a step is done. You accept it, and only a new run can turn the test green.'],
        ['“Not set up” is not “failed”', 'If the app didn’t start or the sign-in expired, the run says that instead of blaming your change.'],
        ['A test never fixes itself', 'It stops where it can’t find the button, and says so.'],
      ]),
    },

    {
      type: 'spotlights',
      id: 'repair-in-the-app',
      label: 'A repair in the app',
      items: [
        {
          id: 'one-repair',
          flip: true,
          title: 'Then, and now',
          text: 'You see the button as it was when the test was saved, the button as it is, and what Happier would do instead. Accept it, edit it, or say it’s a bug.',
          pic: pic('repair', 2162, [800, 460, 1910, 1360], [815, 1300, 1190, 500], '5 tests stopped because a button has a new name: Save filter became Save view. Click “Save view” instead, with Accept and run 5 tests again.'),
        },
      ],
    },

    {
      type: 'tabs',
      id: 'where',
      title: 'Any browser size, a phone,<br>a real desktop',
      lede: 'Pick one target or several, on your own computer, a teammate’s shared machine or a sandbox.',
      railLabel: 'Test targets',
      items: [
        {
          id: 'sizes',
          label: 'Several at once',
          icon: 'devices',
          title: 'Four screens in one run',
          text: 'Desktop, tablet, phone and iPhone run side by side, and the result is one grid: which test passed on which screen.',
          pic: pic('run-live', 1972, [800, 460, 1910, 1300], [800, 460, 1910, 1300], 'Running 2 of 3 on four targets: desktop, tablet, phone and iPhone, with a grid of results per target.'),
        },
        {
          id: 'iphone',
          label: 'iPhone simulator',
          icon: 'phone',
          title: 'Taps, not clicks',
          text: 'The agent uses your app in the iPhone simulator on a Mac. A flow can start on the web and finish on the phone.',
          pic: pic('simulator', S[1], [1590, 84, 1270, 1770], [1590, 170, 1270, 1000], 'The agent renaming a saved filter in the iPhone simulator, with Take control under the phone.'),
        },
        {
          id: 'computer',
          label: 'Desktop apps',
          icon: 'pointer',
          title: 'A window on a real computer',
          text: 'For a native app, the agent uses the mouse and keyboard of the computer you choose. Move the mouse and it pauses; hand back when you are done.',
          pic: pic('computer', S[1], [1590, 600, 1270, 850], undefined, 'The agent trying the Ledger app on a MacBook Pro, with a red frame around the screen it controls.'),
        },
      ],
    },

    {
      type: 'custom',
      id: 'simulators',
      title: 'Tokyo, at night,<br>without leaving the room.',
      lede: 'Start an iPhone simulator or an Android emulator on your computer and use it from wherever you are. Send it to another city, make it dark, make the text huge.',
      ...scene(studio, [
        ['In your hand, or on your desk', 'See its screen on your phone, your laptop or in a browser. Tap, type, pinch, and turn it on its side.'],
        ['What a phone runs into', 'Location, dark mode, text size, and what the app may use: camera, photos, microphone, contacts. Open a deep link, or send a push to the iPhone.'],
        ['Your agent has the same hands', 'It reads the screen like a screen reader does, taps, types and takes pictures. Only one of you drives at a time.'],
        ['What it needs', 'A Mac for iPhone simulators. Android emulators run on macOS, Windows and Linux. <a href="/use-cases/phone-app">An app for both, from the first try to the testers</a>'],
      ]),
    },

    {
      type: 'spotlights',
      id: 'at-a-glance',
      label: 'All tests and automation',
      items: [
        {
          id: 'overview',
          flip: true,
          title: 'What needs you, before the list of tests',
          text: 'One page holds every test across your projects, with its last result on each screen. What needs a person comes first, and each problem counts once.',
          points: [
            '<span><b>Find the one you mean</b>. Search, filter by result, or group by project.</span>',
            '<span><b>Open any past run</b>. Its recording, the commit, where it ran and what it started from are all kept together.</span>',
          ],
          pic: pic('overview', 3800, [700, 140, 2120, 1400], [700, 140, 1200, 940], 'App testing overview: two things need you, a repair to review and a failed check to open, above 23 tests with their last result per target.'),
        },
        {
          id: 'automation',
          flip: false,
          title: 'Review the code and try the app in one automation',
          text: 'When a pull request opens, agents review the diff and a tester tries the change. Decide what it may post, and whether it asks you first.',
          points: [
            '<span><b>Only when it matters</b>. Run the tests that cover what changed.</span>',
            '<span><b>One comment, kept up to date</b>. A later run changes the same comment, and only for the newest commit.</span>',
            '<span><b>Use it in CI</b>. Start a suite from your pipeline and let its result set the commit status.</span>',
          ],
          pic: pic('automation', S[1], [960, 110, 1590, 1300], [985, 720, 1260, 680], 'A workflow that reviews and tries pull requests: the app, the tester, what to post to the pull request, which pictures, and a commit status.'),
        },
      ],
    },

    {
      type: 'extras',
      id: 'more',
      title: 'Start it from wherever you are',
      items: [
        { icon: 'review', href: '/features/reviews', title: 'From a review', text: 'Add a tester next to your code reviewers. What it finds sits in the same list of findings.' },
        { icon: 'chat', href: '/features/sessions', title: 'From a session', text: 'Type /qa, use the session menu, or have a tester check every finished turn.' },
        { icon: 'browser', href: '/features/browser', title: 'From the open page', text: 'Using the app yourself? Start a check or a recording from the browser pane you have open.' },
        { icon: 'image', href: '/features/built-as-designed', title: 'Does it look right, too?', text: 'When an agent builds from a design, it holds the running app up against it before it calls you.' },
        { icon: 'workflow', href: '/features/workflows', title: 'Tests are Workflows', text: 'Put a suite before a deploy, after a merge or in the middle of a longer job.' },
        { icon: 'rocket', href: '/features/deployments', title: 'On a preview', text: 'Point a run at the preview of a pull request instead of your own computer.' },
        { icon: 'bell', href: '/features/decisions', title: 'Failures come to you', text: 'A stopped suite lands in your inbox with its cause and the repair to accept.' },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about App testing',
      items: [
        ['Does a saved test use AI every time it runs?', 'No. Saved steps replay without a model, so a suite is quick and uses no tokens. If one step needs judgement, such as “does this layout look right?”, you can leave that step to an agent.'],
        ['Where are my tests stored?', 'You choose: in your repository, as files in <code>.happier/workflows</code> that go through review like the rest of your code, or only in Happier. Saving writes the file; you decide when to commit it.'],
        ['Can I keep my Playwright tests?', 'Yes. Add your Playwright command to a suite and it runs with the rest. Its own report opens from the result.'],
        ['Which apps can it test?', 'Web apps at any browser size, iOS apps in the simulator on a Mac, Android apps in the emulator, and apps on a computer an agent can control. Saved tests replay in browsers and the iPhone simulator.'],
        ['Do I need a real phone to test my app?', 'Not for most of it. A simulator or emulator on your computer has the location, the dark mode, the text size and the permissions you give it, and you reach it from any of your devices. Android emulators type plain letters, numbers and common symbols, so check accents and emoji on a real one.'],
        ['Will it touch my production data?', 'A run starts from the data you chose: your own reset script, a fresh local database or a separate branch. Copying production data is a separate choice with a privacy warning.'],
        ['Can a test fix itself while it runs?', 'No. A run that can’t find a button stops and says so. Happier then suggests a repair, you accept it, and the test has to pass again on its own.'],
      ],
    },
  ],

  close: {
    title: 'Try the change before your users do',
    text: 'Join the 0.3 Alpha and give your next pull request a tester.',
  },
};
