// App testing (/features/app-testing): an agent uses your app the way a person does while you watch or take over; what it did
// becomes a test that runs again without AI, on a pull request, in CI or on a schedule. Every picture is a frame of the one
// approved design (.happier/design-lab/qa-1216), with its example app Ledger and the change "Add saved filters".
const S = [2880, 1880];
const pic = (id, h, crop, mcrop, alt) => ({ r11: `app-testing/${id}`, size: [2880, h], crop, mcrop, alt });

export default {
  docs: 'https://docs.happier.dev',

  hero: {
    layout: 'center',
    title: 'Let an agent use your app. Keep what it did as a test.',
    lede: 'It opens your app in a browser, a phone simulator or on a computer and tries the change like a person would. You watch, take over when you want, and save the useful parts as tests that run again without AI.',
    desk: pic('parallel', S[1], [650, 84, 2210, 1780], [1600, 84, 1260, 920], 'An agent trying a change on three targets at once: a desktop browser, an iPhone simulator and a Mac app, next to the session and its list of what to check.'),
    cap: 'One change, tried in a browser, on an iPhone simulator and in the Mac app at the same time.',
    disc: '0.5,0.12,1.1',
  },

  sections: [
    {
      type: 'walk',
      id: 'how-it-works',
      eyebrow: 'From trying it once to testing it every time',
      title: 'Try it, save it, run it on every pull request',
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
          text: 'The report says in one sentence what is wrong, then shows what was expected, what happened and every step with its time. Send the finding to your agent to fix, ignore it, or decide later.',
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
      type: 'spotlights',
      id: 'spotlights',
      label: 'Compare, start clean, repair',
      items: [
        {
          id: 'before-after',
          flip: false,
          eyebrow: 'Before and after',
          title: 'See the change, not just a green check',
          text: 'Run the same steps on your main branch and on the pull request, then compare the two recordings side by side, swipe between them or lay one over the other.',
          points: [
            '<span><b>Every step lines up</b>. Pick a step and both sides show the same moment.</span>',
            '<span><b>It says what it couldn’t see</b>. A faked map, a menu nobody opened: the report lists what the run did not cover.</span>',
          ],
          pic: pic('before', 2074, [800, 440, 1910, 1290], [810, 480, 1190, 900], 'Before on main and After on the pull request, side by side at the same step, with what the run couldn’t see.'),
        },
        {
          id: 'starting-state',
          flip: true,
          eyebrow: 'Starting data',
          title: 'Every run starts from the same place',
          text: 'Choose the data, who is signed in and what happens to outside services, once for the project or for one test. Your tests stop depending on what the last person left behind.',
          points: [
            '<span><b>A fresh database each time</b>. Reset it with your script, or give each run its own branch and delete it after.</span>',
            '<span><b>Test data written for you</b>. An agent writes the seed script; you review it and commit it or open a pull request.</span>',
            '<span><b>No real side effects</b>. Payments in test mode, email caught in a local inbox, other services answered from a saved run.</span>',
            '<span><b>Not set up</b>. If a test’s setup fails, independent tests keep running. If shared setup fails, the report shows which tests couldn’t start.</span>',
          ],
          pic: pic('services', 2652, [780, 130, 1320, 1070], [790, 140, 1300, 1050], 'Outside services for a run: Stripe in test mode, email caught locally, Google Maps answered from saved responses, Sentry blocked, exchange rates live.'),
        },
        {
          id: 'repair',
          flip: false,
          eyebrow: 'When a test breaks',
          title: 'One renamed button is one repair, not five red tests',
          text: 'Happier tells a broken app from a test that lost its way. If five tests stopped at the same step, you see the cause once, with a suggested fix for all five.',
          points: [
            '<span><b>The check never changes behind your back</b>. A repair changes how a step is done. You accept it, and only a new run can turn the test green.</span>',
            '<span><b>“Not set up” is not “failed”</b>. If the app didn’t start or the sign-in expired, the run says that instead of blaming your change.</span>',
          ],
          pic: pic('repair', 2162, [800, 460, 1910, 1360], [815, 1300, 1190, 500], '5 tests stopped because a button has a new name: Save filter became Save view. Click “Save view” instead, with Accept and run 5 tests again.'),
        },
      ],
    },

    {
      type: 'tabs',
      id: 'where',
      eyebrow: 'Where it runs',
      title: 'Any browser size, a phone, a real desktop',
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
      type: 'spotlights',
      id: 'at-a-glance',
      label: 'All tests and automation',
      items: [
        {
          id: 'overview',
          flip: true,
          eyebrow: 'All your projects',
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
          eyebrow: 'On every pull request',
          title: 'Review the code and try the app in one automation',
          text: 'When a pull request opens, agents review the diff and a tester tries the change. Decide what it may post, and whether it asks you first.',
          points: [
            '<span><b>Only when it matters</b>. Run the tests that cover what changed.</span>',
            '<span><b>Start one from a comment</b>. A teammate can ask for a run on the pull request itself.</span>',
            '<span><b>Use it in CI</b>. Start a suite from your pipeline and let its result set the commit status.</span>',
          ],
          pic: pic('automation', S[1], [960, 110, 1590, 1300], [985, 720, 1260, 680], 'A workflow that reviews and tries pull requests: the app, the tester, what to post to the pull request, which pictures, and a commit status.'),
        },
      ],
    },

    {
      type: 'extras',
      id: 'more',
      eyebrow: 'Connected to the rest',
      title: 'Start it from wherever you are',
      items: [
        { icon: 'review', href: '/features/reviews', title: 'From a review', text: 'Add a tester next to your code reviewers. What it finds sits in the same list of findings.' },
        { icon: 'chat', href: '/features/sessions', title: 'From a session', text: 'Type /qa, use the session menu, or have a tester check every finished turn.' },
        { icon: 'browser', href: '/features/browser', title: 'From the open page', text: 'Using the app yourself? Start a check or a recording from the browser pane you have open.' },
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
        ['Does a saved test use AI every time it runs?', 'No. Saved steps replay without a model, so a suite is quick and costs nothing in tokens. If one step needs judgement, such as “does this layout look right?”, you can leave that step to an agent.'],
        ['Where are my tests stored?', 'You choose: in your repository, as files in <code>.happier/workflows</code> that go through review like the rest of your code, or only in Happier. Saving writes the file; you decide when to commit it.'],
        ['Can I keep my Playwright tests?', 'Yes. Add your Playwright command to a suite and it runs with the rest. Its own report opens from the result.'],
        ['Which apps can it test?', 'Web apps at any browser size, iOS apps in the simulator on a Mac, and apps on a computer an agent can control. Saved tests replay in browsers and the iPhone simulator.'],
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
