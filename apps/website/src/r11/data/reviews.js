// Reviews: agents that didn't write the code check it, check each other, and you decide. Live scenes (../scenes/reviews) open the
// chapters: one familiar thing each, and what else is true about it stands under it as short facts.
//
// What the page may say: only fresh reviewers are read-only; reproduction steps come only from Clawpatch; a Double-check suggests and
// you decide; Round 2 marks findings and you decide what is fixed; outside authors wait for approval; author-kind rules are GitHub's;
// the commands shown exist (session review start, reviews list, review get, review verdict submit). Styles: /features/reviews.
// Also: "Always leave this kind" is a sentence in the project's Review instructions, which a coding agent that reviews with your sign-in reads before it
// starts, so never promise that nobody can raise it again; a Team's or a Project's rule names people whose verdict every new Review needs; a tester reports
// what it tried, and only what it did in a browser can be saved as a test; rounds stop at your number, at nothing left, or when a fix changed nothing.
import { REVIEW_FINDINGS as FINDINGS, REVIEW_FINDINGS_PHONE as FINDINGS_PHONE, FINDING_PHONE } from '../shared/reviewCaptures.js';
import { head as auiHead, row as auiRow, group as auiGroup, btn as auiBtn, notice as auiNotice } from '../engines/aui.js';
import { facts } from '../scenes/markup.js';
import * as cards from '../scenes/reviews/cards.js';
import * as dart from '../scenes/reviews/dart.js';
import * as fossils from '../scenes/reviews/fossils.js';
import * as garden from '../scenes/reviews/garden.js';
import * as hunt from '../scenes/reviews/hunt.js';
import * as jar from '../scenes/reviews/jar.js';
import * as lamps from '../scenes/reviews/lamps.js';
import * as launch from '../scenes/reviews/launch.js';
import { TOUR, TOUR_DELTA, TOUR_FILES } from '../scenes/reviews/pull-request.js';
import * as letter from '../scenes/reviews/letter.js';
import * as museum from '../scenes/reviews/museum.js';
import * as notes from '../scenes/reviews/notes.js';
import * as opinion from '../scenes/reviews/opinion.js';
import * as proofread from '../scenes/reviews/proofread.js';
import * as quiet from '../scenes/reviews/quiet.js';
import * as rally from '../scenes/reviews/rally.js';
import * as read from '../scenes/reviews/read.js';
import * as cake from '../scenes/reviews/cake.js';
import * as table from '../scenes/reviews/table.js';
import * as walk from '../scenes/reviews/walk.js';

const ROUND2 = { lab: 'reviews/round2-marks', size: [2880, 3406] };

// Every crop ends in a gap of the app, with some of its own background around what it shows.
// The opened blocker, inside its card: the title, the line, how it was verified and the conversation.
const BLOCKER = [820, 1678, 1876, 1128];
// Round 2: the counts, and the three steps with everybody in them.
const ROUND_TWO = [784, 268, 1944, 756];
// Publish to #2481: the whole dialog, down to its button.
const PUBLISH = [853, 122, 1174, 1354];
// Step 1 of the start sheet: who reviews, from Claude to CodeRabbit.
const REVIEWERS = [848, 972, 1180, 1106];
// The whole list of findings after the fixes were sent: fixed, being fixed, waiting.
const AFTER_FIX = [784, 1640, 1944, 964];
// The top of that Review: when the fixes were sent, and what is fixed, being fixed and pending.
const SENT = [784, 108, 1944, 540];
// detail-findings: the header, the three counts and the CodeRabbit line with its Retry, through the tabs.
const COVERAGE = [784, 108, 1944, 582];
// detail-running: who is done, who still reads, and the four findings waiting for their double-check.
const RUNNING = [784, 268, 1944, 1030];

/** A real screenshot in a chapter of its own: whole, as wide as the app shows it, with a tighter part for phones. */
const picture = ({ lab, size: [SW, SH], crop, mcrop, alt }) => {
  const box = ([x, y, w, h], ar, m = '') => `--${ar}:${(w / h).toFixed(4)};--${m}cw:${(w / SW).toFixed(5)};--${m}ch:${(h / SH).toFixed(5)};--${m}cx:${(x / SW).toFixed(5)};--${m}cy:${(y / SH).toFixed(5)}`;
  const img = (t) => `<img class="t-${t}" src="/r11/assets/lab/${lab}-${t}.webp" alt="" decoding="async" loading="lazy" width="${SW}" height="${SH}">`;
  return `<div class="ed-fit rv-pic" data-mcrop-fit style="--ar:${(crop[2] / crop[3]).toFixed(4)};--nat-w:${crop[2] / 2};--mar:${(mcrop[2] / mcrop[3]).toFixed(4)};--mnat:${mcrop[2] / 2}"><div class="cap win ed-shot" data-cap="lab" data-armed data-mcrop role="img" aria-label="${alt}" style="${box(crop, 'ar')};${box(mcrop, 'mar', 'm')}">${img('dark')}${img('light')}</div></div>`;
};

/* ── Incoming pull requests (#incoming-pr): one newly opened PR from a fork, its captured head, and setup held
   until you approve. The Workflow trigger admission holds the captured head, and the Review starter picks the Quick or
   Standard composition with .happier/review-rules.json filters. An app recreation on the shared .aui
   primitives until a capture of an incoming card exists. Static. */
const INCOMING_PR = `<div class="aui rv-in" role="img" aria-label="An incoming pull request, #2512 Add Redis session store from a fork: captured head 4e1c9a2, a Quick review ready to run, and setup waiting for your approval.">
  ${auiHead({ mark: 'm:github', title: 'Add Redis session store', sub: '#2512 · from a fork', more: false })}
  <div class="aui-body">
    ${auiGroup({ rows: [
      auiRow({ g: 'branch', title: 'Captured head', meta: '<code>4e1c9a2</code>' }),
      auiRow({ g: 'search', title: 'Review', meta: 'Quick' }),
    ] })}
    ${auiNotice({ title: 'Setup waits for you', text: 'This pull request comes from a fork. No workspace is prepared until you approve.', acts: `${auiBtn('Approve setup', 'primary')}${auiBtn('Not now')}` })}
    <p class="rv-in__note">Findings stay private in Reviews until you publish.</p>
  </div>
</div>`;

export default {
  docs: 'https://docs.happier.dev/code/reviews',

  // The look around live scenes, and its styles.
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Checked by agents.<br>Decided by you.',
    lede: 'Several agents review the same code before you push, then check each other’s findings. You choose what gets fixed, and your agent fixes it.',
    scene: read.html,
    mount: read.mount,
  },

  sections: [
    {
      type: 'ecosystem',
      id: 'reviews-wall',
      title: 'Agents, specialists and people.',
      lede: 'Review with the coding agents you already use, with tools that look for one kind of problem, and with your team. Publish to the Git host your code lives on.',
      groups: [
        {
          label: 'Agents and people',
          items: [
            { mark: 'claude', label: 'Claude Code' },
            { mark: 'codex', label: 'Codex' },
            { mark: 'antigravity', label: 'Antigravity' },
            { mark: 'opencode', label: 'OpenCode' },
            { icon: 'bot', label: 'Bots' },
            { icon: 'team', label: 'Teammates' },
          ],
        },
        {
          label: 'Specialist review engines',
          items: [
            { mark: 'coderabbit', label: 'CodeRabbit', note: 'every change' },
            { mark: 'deepsec', label: 'DeepSec', note: 'security' },
            { mark: 'roborev', label: 'RoboRev', note: 'panels' },
            { mark: 'clawpatch', label: 'Clawpatch', note: 'codebase scans' },
          ],
        },
        {
          label: 'Git hosts',
          items: [
            { mark: 'github', label: 'GitHub' },
            { mark: 'gitlab', label: 'GitLab' },
            { mark: 'bitbucket', label: 'Bitbucket' },
            { mark: 'azure', label: 'Azure DevOps' },
          ],
        },
      ],
    },

    {
      type: 'custom',
      id: 'loop',
      title: 'From a change nobody read<br>to a fix you trust.',
      lede: 'One review, from start to finish. Everything stays private on your machine until you send a fix or publish it to a pull request.',
      html: proofread.html,
      mount: proofread.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'build-a-review',
      title: 'Choose who reads it.',
      lede: 'Asking a teammate works the same way as adding an agent: press them, and they sit down.',
      html: table.html + facts([
        ['Any change', 'Your pending changes, only what you staged, a branch compared with main, a pull request at its pinned head, or the whole repository.'],
        ['One Review, one round', 'Agents and engines bring findings. People get the request in their Inbox, read the change in Happier, and bring line comments and a verdict.'],
        ['A second step', 'Add a Double-check: another agent reads what the first ones found, and can’t edit code.'],
        ['Ask them again', 'Save the review as a workflow: the same roster, steps and options are one press away, or start on a trigger.'],
      ]) + table.commandHTML,
      mount: table.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'one-by-one',
      title: 'Forty findings.<br>One at a&nbsp;time.',
      lede: 'The blockers come first, each on its own. The small remarks come last, with one answer for all. Your agent gets one message with what you chose.',
      html: walk.html + facts([
        ['On your phone, too', 'Swipe right to have it fixed and left to leave it. On a computer, F, I, D and A answer for you.'],
        ['Stop whenever you like', 'Every answer is kept as you give it. What you haven’t decided waits for the next time.'],
        ['Changed your mind?', 'Take back the last choice, or open one again before you send the message.'],
        ['From a pull request, too', 'Open its Review tab and go through what was found there in the same way.'],
      ]),
      mount: walk.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'decide-fix',
      title: 'Ask why.<br>Then choose what gets fixed.',
      lede: 'The one who found it answers. Your agent only gets the fixes you picked.',
      html: cards.html + facts([
        ['Every finding has its own conversation', 'Question the agent that found it, or reply to a teammate. They answer in the same thread. A reviewer that isn’t sure what you want asks you, too, instead of guessing.'],
                ['Fixed where you want', 'In this session, another one, a new draft, or as a fix prompt you copy into any tool. What isn’t fixed yet opens again, with the reason.'],
        ['Always leave this kind', 'Tired of the same sort of remark? One press writes it into the project’s review rules, in a sentence you can edit. <a href="#say-no-once">The next reviewer reads it</a>.'],
        ['Later is an answer, too', 'Fix it, Leave it, Later or Ask. Or make it a task in PRs &amp; Issues, with a link back to the Review.'],
      ]),
      mount: cards.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'say-no-once',
      title: 'Say no once.<br>The next reviewer&nbsp;knows.',
      lede: 'Some things look wrong and are meant to be that way. Leave the finding alone, keep the reason in one sentence, and reviewers read it before they start.',
      html: garden.html + facts([
        ['One sentence, yours', 'Happier suggests it from the finding, and you change the words before it is saved.'],
        ['Who reads it', 'Your own agents, or those of everybody who has the project. You see which before you save.'],
        ['Where it lives', 'In the project’s review instructions. Read them, change them or turn them off there.'],
        ['In this review, too', 'What you left alone stays left alone in the next round, even if a reviewer finds it again.'],
      ]),
      mount: garden.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'proof',
      label: 'See what’s wrong, and why',
      items: [
        {
          id: 'finding',
          wide: true,
          title: 'See what’s wrong, and why.',
          text: 'What happens to the person using it, the line that causes it, who found it, how it was checked, and a fix you can take or leave. All on one screen.',
          points: [
            '<b>Found twice, shown once.</b> When two reviewers find the same bug, it becomes one finding: “Claude found it · Codex agrees”.',
            '<b>Agents ask, too.</b> A reviewer that isn’t sure asks you a question while it reads, and goes on with your answer.',
            '<b>Not everything is your fault.</b> A problem that was there before your change says so, when the evidence shows it.',
          ],
          pic: { ...FINDINGS, crop: BLOCKER, mcrop: FINDING_PHONE, alt: 'A verified blocker in Happier Reviews: the settings modal remounts on every tab switch, found by Claude with Codex agreeing, with its suggested fix and how it was verified.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'checked-twice',
      title: 'Is it really a problem?<br>Others check&nbsp;that.',
      lede: 'Reviewers find things. Add a Double-check, and other agents look at each finding again and say whether to fix it or ignore it.',
      html: fossils.html + facts([
        ['Each checks everything', 'Several look at the same finding. Where they don’t agree it says “Checkers differ”, and you read both reasons.'],
        ['Or share the findings', 'Every finding goes to one of them, which is less work for a long list.'],
        ['All say ignore?', 'Show only those, select them all, and ignore them together.'],
        ['It is advice', 'They can name a duplicate, a smaller fix, or say that it’s fixed already. The decision stays yours.'],
      ]),
      mount: fossils.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'try-it',
      title: 'Don’t only read it.<br>Try&nbsp;it.',
      lede: 'Add a tester to the Review. It opens your app, uses what was changed, and reports what works and what doesn’t, with a recording.',
      html: dart.html + facts([
        ['On every size', 'Phone, tablet, laptop or desktop, signed in with a test account you saved.'],
        ['Before and after', 'See a tried change beside the app before it.'],
        ['Kept as tests', 'Save everything it tried in the browser as tests. They replay without AI, except for steps you give to an agent.'],
        ['After every turn', 'Switch it on for a session, and whenever a turn changes the interface, it is tried in the browser.'],
      ])
        + '<p class="ed-more"><a href="/features/app-testing">How app testing works →</a></p>',
      mount: dart.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'line-comments',
      title: 'Comment on a line, from your phone.',
      lede: 'Tap any line of a diff to leave a note, like you would on a pull request. When you’re done, your coding agent gets all of them at once.',
      html: `${notes.html}<article id="fixes" class="rv-facts">${facts([
        ['Wherever you are', 'It works the same on iOS, Android and desktop.'],
        ['Notes stay with their line', 'Even when the code around it moves.'],
        ['Long change?', 'Mark files as Viewed and carry on later.'],
        ['GitHub threads, one by one', 'Open threads from a pull request stand beside the findings. Have it fixed, leave it, or reply.'],
      ])}</article>`,
      mount: notes.mount,
    },

    {
      type: 'custom',
      id: 'reading-order',
      title: 'Nobody bakes a cake<br>in alphabetical order.',
      lede: 'But a pull request lists its files that way. Happier puts them in the order that makes sense: the cause, the fix, then the tests.',
      html: cake.html,
      mount: cake.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'walkthrough-tour',
      title: 'A guided tour of the change.',
      lede: 'An agent walks you through a pull request, stop by stop, and says what the code does right beside it.',
      html: museum.html + facts([
        ['Mark it as you go', 'Mark stops as reviewed on your desk or phone, and carry on later.'],
        ['Every file is still there', 'Files lists all of them from A to Z, each with the stop it belongs to. The lockfile waits under Other changes.'],
        ['One quality score', 'Every reviewer gives the change a score. You see one, from all of them.'],
        ['You know who wrote it', 'Every text an agent wrote says so: “Generated · Claude Code”. Press J and K to go from stop to stop.'],
      ]),
      mount: museum.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'after-the-fix',
      title: 'Nothing marks itself fixed.',
      lede: 'After the fixes, everybody reads the code again. A warning only goes out when somebody has checked that it’s fixed. If a reviewer just doesn’t mention it again, it says so.',
      html: lamps.html,
      mount: lamps.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'rounds',
      title: 'Every round, in one place.',
      lede: 'Each finding is matched with the round before: fixed, still there, new, or just not reported again.',
      html: picture({ ...ROUND2, crop: ROUND_TWO, mcrop: [784, 268, 1180, 412], alt: 'Round 2: 2 findings are fixed and checked, 1 is new, and three steps: engines and Bots, the agents’ double-check, and required people.' }) + facts([
        ['The same readers', 'Agents continue their sessions, or start fresh when one has ended, and the row says so. Engines start fresh, and teammates are asked again.'],
        ['A verdict for every round', 'Yours and your teammates’: Approve, Request changes or Comment. Verdicts come from people, never from an agent.'],
        ['Activity keeps every step', 'Who read, what they found, what you chose and which commit fixed it, from the first round to the last.'],
        ['One didn’t finish?', 'Retry only that one, for example after a rate limit. The others keep their results.'],
      ]),
    },

    {
      type: 'custom',
      id: 'until-its-good',
      title: 'Fix, check, repeat.<br>And know when to&nbsp;stop.',
      lede: 'Let your agent fix what is confirmed and have it reviewed again, round after round. If something is still open after the last one, it asks you.',
      html: jar.html + facts([
        ['Your number', 'Three rounds, unless you choose another number or no limit.'],
        ['It stops early', 'When nothing is left, or when a fix changed nothing.'],
        ['Hand it over', 'Choose who goes on. They get the open findings, what was tried and a line from you, in the same folder.'],
        ['Nothing is lost', 'You see what went away in which round, and what is still open.'],
      ]),
      mount: jar.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'who-must-look',
      title: 'Some changes wait<br>for one&nbsp;person.',
      lede: 'Name people who have to look, for a Team or a single project. However happy the agents are, the Review waits for their verdict.',
      html: launch.html + facts([
        ['A rule, not a reminder', 'Every new Review asks for them by itself, and says that a rule wants it.'],
        ['In every round', 'After the fixes they are asked again. An old yes doesn’t count for new code.'],
        ['Or only this time', 'Add somebody to one Review, as required or as optional.'],
        ['You see who it waits for', 'The list and the Review name the person whose answer is missing. Only people give a verdict.'],
      ]),
      mount: launch.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'second-opinion',
      title: 'Not sure? Ask another agent.',
      lede: 'Get a second opinion on one question, about a change or a plan, without starting a full review. The agent you ask reads your files, answers, and shows what the answer is based on.',
      html: opinion.html + facts([
        ['It only reads', 'The Second opinion role can open files and run read-only commands. It never edits.'],
        ['It says what it doesn’t know', 'Whatever it could not check is listed apart from what it did.'],
        ['Ask from Work', 'It is one of the roles you can give an agent. <a href="/features/agents#orchestrate">Roles and Work in Agents</a>'],
      ]),
      mount: opinion.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'text',
      title: 'You’ve read it eleven times.<br>Her name is Hanna.',
      lede: 'A letter, an offer, a report: whoever wrote it can’t see it any more. Let agents or a colleague read it, and every remark hangs at its own sentence.',
      html: letter.html + facts([
        ['Any document', 'A report, a contract, the page an agent wrote for you. No pull request and no task needed. <a href="/features/office-files">Word, Excel and PowerPoint</a>. <a href="/use-cases/read-the-contract">Forty pages before five o’clock</a>'],
        ['The version they read', 'A remark belongs to exactly that version. A newer one says that nobody has reviewed it yet.'],
        ['Another pair of eyes', 'When it can, a different agent than the one who wrote it does the reading, and you see its name.'],
        ['The correction goes back', 'Send it to the session that wrote the text, or choose who takes it. If a sentence is gone, its remark stays in a list.'],
      ]),
      mount: letter.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'quiet',
      title: 'A clean review<br>never interrupts you.',
      lede: 'Let Happier review every change as your agents finish it. You hear about the one that needs you.',
      html: quiet.html,
      mount: quiet.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'cards',
      title: 'It runs by itself.',
      lede: 'Review after every turn, bring in specialists for the risky changes, and keep everything in one list.',
      html: rally.html,
      mount: rally.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'Pull requests, reviewed on arrival',
      items: [
        {
          id: 'incoming-pr',
          flip: false,
          title: 'Pull requests, reviewed on arrival.',
          text: 'Connect a GitHub repository to the built-in Pull Request Review starter. When a matching pull request opens, your Quick or Standard reviewers check the exact commit it arrived with, and the findings wait in your private Reviews list.',
          points: [
            '<b>Your rules decide which ones.</b> Filter by base branch, draft state, kind of author and ignored paths in <code>.happier/review-rules.json</code>. Skipped one you care about? Press <b>Review anyway</b>.',
            '<b>Strangers wait at the door.</b> A pull request from a fork waits for your yes before a workspace is set up, and so does one whose origin the host doesn’t name. A new commit needs its own yes. A branch in your own repository starts right away.',
            '<b>Your account, your verdict.</b> What you publish comes from your own connected GitHub account.',
          ],
          link: { href: '/features/always-on', label: 'Review them while your laptop sleeps →' },
          pic: { html: INCOMING_PR, ar: 1.05, w: 460 },
        },
      ],
    },

    {
      type: 'custom',
      id: 'whole-codebase',
      title: 'Your change is three files.<br>What about the rest?',
      lede: 'A Hunt goes through your whole codebase, slice by slice, and looks for bugs, security problems and missing tests. Run one whenever you like, or every Sunday night.',
      html: hunt.html,
      mount: hunt.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'hunts',
      label: 'Scan your whole codebase',
      html: `<article id="codebase-scans" class="rv-hunts"><h3>Too big for one prompt? No problem.</h3><p>Codebase scans with Clawpatch and DeepSec work through repositories that no agent could read in one go. You follow along, and stop or retry whenever you like.</p>${facts([
        ['Bugs and missing tests', 'Clawpatch shows how to reproduce what it finds, and where a test is missing.'],
        ['What could go', 'Choose Simplify, and a Hunt looks for code you have twice or don’t need any more.'],
        ['Security', 'DeepSec audits the repository or one folder. Count the files flagged by a free scan, set a file limit or batch count, and see how many files the audit covered. Turn on changed files only to reuse unchanged results from the last audit. DeepSec can recognize the same finding in a later round when its anchored code stays the same. A whole repository can take long and use a lot, and the start sheet says so. If OpenAI blocks a Codex batch, the Review shows the reason. An account enrolled in Daybreak can name its program.'],
        ['Known problems stay known', 'Findings carry forward from earlier sweeps. With a unique finding key from the same reviewer, your decision follows the finding even if the tool rewords it.'],
      ])}</article>`,
    },

    {
      type: 'spotlights',
      id: 'private',
      label: 'Publish to a pull request',
      items: [
        {
          id: 'publish',
          flip: true,
          title: 'Nobody sees it until you publish.',
          text: 'AI reviews stay private inside Happier, so no bot fills your team’s pull requests with comments. When something is worth sharing, you choose the exact findings and see every comment before it is posted.',
          points: [
            '<b>As yourself.</b> Edit the summary, then pick Comment, Approve or Request changes.',
            '<b>On your Git host.</b> Publish to GitHub, GitLab, Bitbucket or Azure DevOps.',
            '<b>Only when you press Publish.</b> Until then, nothing is posted.',
          ],
          pic: { lab: 'reviews/pr-publish', size: [2880, 1880], crop: PUBLISH, alt: 'Publish to #2481 preview modal: choose Comment, Approve, or Request changes, edit the summary, and pick which findings to publish.' },
        },
      ],
    },

    {
      type: 'gets',
      id: 'capabilities',
      title: 'Everything in Reviews.',
      lede: 'Pick one to jump to how it works.',
      items: [
        { icon: 'agent', href: '#build-a-review', title: 'Several reviewers on one diff', text: 'Agents, sessions, Bots, teammates and engines read the same change.' },
        { icon: 'check', href: '#checked-twice', title: 'A Double-check of every finding', text: 'Let each checker see every finding or share the findings among checkers. See their recommendations, filter for unanimous suggestions to ignore, and follow links to duplicates.' },
        { icon: 'list', href: '#one-by-one', title: 'One finding at a time', text: 'Blockers first, small remarks together, and one message at the end.' },
        { icon: 'book', href: '#say-no-once', title: 'Always leave this kind', text: 'Your reason becomes a sentence that the next reviewer reads.' },
        { icon: 'phone', href: '#try-it', title: 'Testers who use your app', text: 'They try the change, record it, and what they tried can be kept as tests.' },
        { icon: 'team', href: '#who-must-look', title: 'People who must look', text: 'A Team or a project names them once, and every new Review waits for them.' },
        { icon: 'clock', href: '#until-its-good', title: 'Rounds until it’s good', text: 'Fix, review again, and stop at your number. Then go on, hand it over or take it.' },
        { icon: 'chat', href: '#decide-fix', title: 'Ask the reviewer', text: 'Every finding has its own conversation, with agents and with people.' },
        { icon: 'file', href: '#text', title: 'Texts, too', text: 'A letter, an offer or a report, read by agents and people, each remark at its sentence.' },
        { icon: 'rocket', href: '#decide-fix', title: 'Send the fixes you picked', text: 'To this session, another one, a new draft, or as a prompt you copy.' },
        { icon: 'phone', href: '#fixes', title: 'Line comments from your phone', text: 'Leave notes on exact lines and send them to your agent together.' },
        { icon: 'file', href: '#walkthrough-tour', title: 'Guided walkthroughs', text: 'Read a pull request as ordered stops, with one line beside every hunk. Load or retry pages of saved findings without closing the comparison.' },
        { icon: 'clock', href: '#rounds', title: 'Rounds', text: 'Review again after the fixes and see what is gone, still there or new.' },
        { icon: 'search', href: '#second-opinion', title: 'A second opinion', text: 'One question, one answer, with its evidence and what it could not check.' },
        { icon: 'review', href: '#publish', title: 'Publish to a pull request', text: 'Preview every comment, choose which ones to post, and give your verdict.' },
        { icon: 'branch', href: '#incoming-pr', title: 'Reviews for incoming pull requests', text: 'Rules in your repository decide which ones are reviewed.' },
        { icon: 'workflow', href: '#cards', title: 'A review after every turn', text: 'A fresh read-only reviewer starts when your coding agent stops.' },
        { icon: 'bell', href: '#cards', title: 'Only what needs you', text: 'Clean reviews stay quiet. Blockers and questions wait at the top of the list.' },
        { icon: 'folder', href: '#codebase-scans', title: 'Hunts through the whole codebase', text: 'Look for bugs, security problems and missing tests, once or on a schedule.' },
        { icon: 'terminal', href: '#trust', title: 'Reviews from the command line', text: 'Start one, list what needs you and read the result in your shell.' },
      ],
    },

    {
      type: 'extras',
      id: 'more',
      title: 'And everything around it.',
      items: [
        { icon: 'agent', href: '/features/agents', title: 'Any coding agent can review', text: 'Claude Code, Codex, Antigravity, OpenCode and every other agent you have installed.' },
        { icon: 'image', href: '/features/built-as-designed', title: 'The design and what was built', text: 'Open the pair of pictures from a review, and let a second agent look whether they match.' },
        { icon: 'issue', href: '/features/issues', title: 'PRs and issues in one inbox', text: 'From GitHub, GitLab, Bitbucket and Azure DevOps, ready to give to an agent.' },
        { icon: 'workflow', href: '/features/workflows', title: 'A review in any workflow', text: 'Add a review as a step, or save a review you like as a workflow and run it again.' },
        { icon: 'bot', href: '/features/bots', title: 'Your Bot can review too', text: 'A PR Reviewer Bot joins the others like any agent.' },
        { icon: 'machines', href: '/features/servers', title: 'Specialists on your own server', text: 'Install CodeRabbit, DeepSec, RoboRev and Clawpatch on a VPS from your phone. No Node needed.' },
        { icon: 'markdown', href: '/features/files', title: 'Every change in one sentence', text: 'Explain adds a gist beside every hunk in Files, with Read in Walkthrough.' },
        { icon: 'chat', href: '/features/discussions', title: 'Talk it through together', text: 'Discuss a change with your team and your agents in one room. An agent answers when you address it.' },
        { icon: 'team', href: '/features/teams', title: 'Share it with your team', text: 'Give View, Edit or Admin access, or set a Team policy that shares Reviews by default.' },
        { icon: 'check', href: '/features/app-testing', title: 'Let an agent try it out', text: 'Add a tester to the Review. Its app checks and recording open beside the findings for the same commit.' },
        { icon: 'folder', title: 'Your own order', text: 'Sort reviews into smart or manual spaces that only you see.' },
        { icon: 'clock', title: 'On your lines, or beside them', text: 'Every finding says whether it is on lines you changed. A change can break a line it never touched, so nothing is blamed that isn’t known.' },
        { icon: 'search', title: 'Start from anywhere', text: 'From the composer, the session menu, the command palette, by typing <code>/review</code>, or by voice.' },
        { icon: 'branch', title: 'Open a pull request safely', text: 'Check out a PR or MR in its own worktree. Your branch stays as it is.' },
        { icon: 'check', href: '/features/issues#merge-readiness', title: 'Get it ready to merge', text: 'See what blocks a merge, reproduce a failed CI check on your Machine, and let an agent investigate and fix it in a Run or a session you watch.' },
        { icon: 'cube', href: 'https://docs.happier.dev/code/reviews', title: 'Bring your own tool', text: 'Build a review engine or a publisher for another forge with the Plugin SDK.' },
      ],
    },

    {
      type: 'ledger',
      id: 'trust',
      title: 'Read-only by design.',
      lede: 'Ready for your CLI and CI. A fresh reviewer can read your code, but it can’t change it.',
      rows: [
        {
          title: 'Read-only isolation',
          claim: 'Every fresh reviewer gets its own context and no write access to your tree.',
          body: 'Fresh model reviewers require read-only workspace access so they cannot edit your files. An existing session keeps its current workspace permissions when added as a reviewer, and DeepSec and RoboRev panels need a write-capable background role you choose explicitly.',
          specs: [
            ['Reviewers', 'Agents, sessions, Bots, people'],
            ['Engines', 'CodeRabbit, DeepSec, RoboRev, Clawpatch'],
            ['Scope', 'A turn, session, branch, commit, PR or repo'],
            ['Accounts', 'Runner, model and account per engine; a missing account fails visibly'],
            ['Options', 'A new Review reuses the options you last accepted in that Project on this device. Choose Use defaults to clear them.'],
            ['Runner', 'Some reviewer options depend on the Agent running the review'],
            ['Round options', 'Edit reviewer options in a Workflow or its next round'],
          ],
          pic: { lab: 'reviews/detail-running', size: [2880, 1880], crop: RUNNING, alt: 'A review in progress: independent reviewers running read-only, with the verifier waiting on their findings.' },
          cap: 'Fresh agent reviewers run read-only; existing sessions keep their current permissions and engines follow their own scope rules.',
        },
        {
          title: 'Who can read what',
          claim: 'Agents, Bots, engines and people, each with what it can do.',
          body: 'Each reviewer shows its model and whether it is set up on that Machine. One that can’t read what you picked says why: CodeRabbit reviews changes, not the whole repository, and Clawpatch starts from a repository Hunt. Bots, people, extra steps and options are set in the app or with <code>--input-json</code>.',
          specs: [
            ['What to review', 'Pending changes, Staged, A branch, a PR, or the whole repo'],
            ['Sessions', 'A fresh one comes without the story behind the change. This session keeps its context'],
            ['People', 'Required or optional. They bring line comments and a verdict'],
            ['Not set up?', 'An agent that isn’t ready on that Machine is named, so you can set it up or choose another one'],
            ['Focus', 'One line about what to look at first, such as state lifecycle and regressions'],
            ['Transcript', 'Include the session’s conversation as well as the code. Off unless you turn it on'],
            ['Walk me through it', 'One narrator writes a walkthrough from all the findings'],
            ['Then', 'Report only, or Fix in this session'],
            ['Paid DeepSec runs', 'Billed to your own account, not to Happier'],
          ],
          pic: { lab: 'reviews/start-sheet', size: [2880, 3640], crop: REVIEWERS, alt: 'Start a review: Claude and Codex as new read-only sessions, an existing session, a Bot, a teammate and CodeRabbit, then a Step 2 Double-check.' },
          cap: 'Step 1 of Start a review: everybody who can read this change.',
        },
        {
          title: 'Every decision is yours',
          claim: 'Agents suggest. You decide each finding, and nothing is sent that you didn’t choose.',
          body: 'Findings are sorted into Blockers, Should fix and Nits, and you can show only the ones that are pending, being fixed or fixed. The session you send them to checks each fix against its finding and marks it Fixed with the commit. Nothing starts another round by itself unless you choose that.',
          specs: [
            ['One finding', 'Fix it, Leave it, Later, Ask, Create task'],
            ['Send to', 'Fix in this session, Fix in another session, Open a new session draft, Copy fix prompt'],
            ['Where the fixes run', 'A single Session uses the Project checkout. Split a Review of committed changes into one Session per folder, or ask another agent to check the fixing commit'],
            ['A reviewer’s question', 'A few answers to choose from, such as whether a draft should survive closing the app. Your answer continues the review'],
            ['A new draft', 'Nothing runs until you send it'],
            ['Explain the findings', 'All of them in a few sentences, labelled “not a verdict”'],
            ['Submit review', 'Approve, Request changes or Comment, with a summary if you like'],
            ['Tabs', 'Findings, Changes, Walkthrough, Runs, Activity'],
            ['Copy link', 'Anyone it is shared with opens the same Review'],
          ],
          pic: { lab: 'reviews/fixes-out', size: [2880, 3006], crop: AFTER_FIX, alt: 'The findings after the fixes were sent: one is marked Fixed with its commit, one is being fixed in the session, and the rest wait for a decision.' },
          cap: 'After the fixes were sent: fixed, being fixed, and waiting for you.',
        },
        {
          title: 'Rounds and what they remember',
          claim: 'Round 2 reads the updated code and knows what round 1 said.',
          body: 'Agents that still have their session continue it, so they remember the change. Engines start fresh. Each finding is matched with the round before, and a mark alone never closes it: fixed means that you or another agent has checked it.',
          specs: [
            ['Marks', 'Fixed once somebody has checked it, Not reported again, Still there, New in round 2'],
            ['In the list', 'Changed as soon as the code has moved on, Verified only while the complete result still fits it'],
            ['People', 'Required people are asked again. A teammate’s line comment sits in the same round as the agents’ findings, and stays anchored when lines shift'],
            ['Touched or not', 'A finding on lines these changes didn’t touch says so. An earlier Review that found it is one press away'],
            ['Retry', 'One reviewer alone. The others keep their results'],
            ['Activity', 'Every round, finding, line comment, fix and verdict with its time, newest at the bottom'],
          ],
          pic: { lab: 'reviews/fixes-out', size: [2880, 3006], crop: SENT, alt: 'The top of a Review after the fixes were sent to the session at 14:18: which findings are fixed, being fixed and still pending.' },
          cap: 'Between two rounds: the fixes are on their way.',
        },
        {
          title: 'The tour, stop by stop',
          claim: 'Two ways to read the same files: as a walkthrough, or from A to Z.',
          body: 'The walkthrough only changes the reading order, never the change. In Files you pick any file and read its diff right there; it names the stop it belongs to, and one press takes you to it.',
          specs: [
            ['Move', 'Previous and Next, or J and K'],
            ['Other changes', 'Lockfiles and other noise, collapsed and labelled, never mixed into a stop'],
            ['Generated text', 'Labelled with the agent that wrote it'],
            ['Quality score', 'The lowest of all reviewers’ scores or their median, as you prefer'],
          ],
          code: {
            title: 'PR #2481 · Retry payment intents on 409 · 9 files, +214 −37',
            html: [...TOUR.map((x) => `<span class="c-sun">${x.k}</span> ${x.t}\n${x.files.map((f) => `  <span class="c-dim">${f}</span>  ${TOUR_DELTA[f]}`).join('\n')}`), `<span class="c-sun">+</span> Other changes\n${TOUR_FILES.filter((x) => !x.k).map((x) => `  <span class="c-dim">${x.f}</span>  ${TOUR_DELTA[x.f]}`).join('\n')}`].join('\n\n'),
          },
          cap: 'The pull request from the tour above, in reading order.',
        },
        {
          title: 'Honest coverage',
          claim: 'A reviewer that times out or hits a rate limit never turns a review green.',
          body: 'Zero findings counts as clean only when every reviewer finished. Any gap is named with its reason, with a retry for just that reviewer.',
          specs: [
            ['Surfaced', 'Couldn’t start, stopped early, result unreadable'],
            ['Recovery', 'Retry one reviewer, keep the rest'],
            ['Scope', 'The captured comparison, never the live checkout'],
            ['Size', 'Count files before starting when the reviewer offers a count'],
          ],
          pic: { ...FINDINGS, crop: COVERAGE, narrow: { ...FINDINGS_PHONE, crop: [16, 180, 748, 470], alt: 'The review on a phone: 2 blockers found, 3 pending, 2 chosen to fix, 4 of 6 verified, and CodeRabbit didn’t finish with Retry CodeRabbit.' }, alt: 'A review summary noting that CodeRabbit hit its rate limit, with a Retry CodeRabbit action.' },
          cap: 'CodeRabbit hit a rate limit; the review says so and lets you retry it.',
        },
        {
          title: 'CLI and Actions',
          claim: 'Start reviews and read their records from your shell.',
          body: 'The app, the <code>happier</code> CLI, agents over MCP and voice all use the same review Actions. Verdicts stay person-only.',
          specs: [
            ['Session', '<code>happier session review start</code>'],
            ['Records', '<code>reviews list</code> · <code>review get</code> · <code>review verdict submit</code>'],
            ['Agents', 'The same Actions over MCP'],
            ['Triggers', 'Each turn, each commit, PR rules, Hunt schedules'],
            ['Fix, then review again', 'Three rounds, unless you change it'],
          ],
          code: {
            title: 'Terminal · Happier CLI',
            copy: 'happier session review start fix-settings-modal --engines claude,codex,coderabbit --base-branch main --instructions "Check state lifecycle and regressions." --json',
            html: `<span class="c-dim"># Claude, Codex and CodeRabbit on a session's changes</span>
<span class="c-sun">$</span> happier session review start fix-settings-modal \\
    --engines claude,codex,coderabbit \\
    --base-branch main \\
    --instructions "Check state lifecycle and regressions." \\
    --json

<span class="c-dim"># What needs your decision?</span>
<span class="c-sun">$</span> happier reviews list --needs-decision --json
<span class="c-sun">$</span> happier review get &lt;review-id&gt; --json`,
          },
          cap: 'Start a multi-reviewer review, then read what needs your decision.',
        },
        {
          title: 'Record and sharing',
          claim: 'Rounds, fix commits and verdicts stay on one encrypted record.',
          body: 'See why any change merged. Share a Review without sharing the Machine or the session behind it.',
          specs: [
            ['History', 'Every round, commit link and decision'],
            ['Access', 'View, Edit or Admin'],
            ['Team policy', 'Private, shared by default, or always shared'],
            ['Encryption', 'End-to-end, including people who join later'],
            ['Retention', 'Kept independent of run expiry'],
          ],
          pic: { ...ROUND2, crop: ROUND_TWO, alt: 'Round 2 on the same review, with engine, agent and people steps together.' },
          cap: 'Round 2 on the same record, with engines, the Double-check and required people.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about Reviews',
      items: [
        ['How is Happier Reviews different from a PR bot like CodeRabbit or Copilot?', 'PR bots usually comment after you push. Happier puts Claude Code, Codex, CodeRabbit, DeepSec and teammates on the same diff before you push, can have every finding looked at again in a read-only Double-check, and keeps everything private until you choose to publish.'],
        ['Can a reviewer agent edit my code or push to my branch?', 'No. Fresh reviewers run read-only, and the Double-check step can’t edit code. Only the session you send fixes to makes edits, and each fix links to its commit. DeepSec and RoboRev panels are the exception: they run only with a write-capable background role you choose. Verdicts (<code>Approve</code>, <code>Request changes</code>, <code>Comment</code>) come only from people.'],
        ['Can a review automatically fix accepted findings or run another round?', 'Yes. Choose what happens after a review: Report findings, Fix accepted findings, or Fix confirmed issues and review again. It stops after three rounds unless you change that, and at once when a fix changed nothing. Then go on, pass it on, take over or accept it as it is: what is still open stays together with everything that was tried. You see every decision and outcome, can reopen the Review anytime, and can save your preferred default.'],
        ['What happens when reviewers find the same bug, or disagree?', 'Duplicates merge into one finding that shows who found it and who agrees, such as “Claude found it · Codex agrees”. In a RoboRev panel each member’s pass or fail stays visible, and a reviewer that fails or hits a rate limit is reported as a coverage gap, never as clean.'],
        ['Can I leave line comments and decide on fixes from my phone?', 'Yes. The iOS and Android apps show the full diff, Viewed marks and line comments that stay anchored when lines shift. Decide on findings, send fixes and read Round 2 right from your phone.'],
        ['Can reviewers see the conversation, not just the code?', 'Yes, if you turn on Include the session’s transcript (it is off by default). Reviewers then read what the agent said as well as what it changed, which catches claims like “all tests pass” that the code doesn’t back up.'],
        ['What is a Hunt?', 'A Hunt is a saved Repository review workflow that runs on demand or on a schedule, with Test, Stop, Retry and history. Clawpatch reviews new, changed and failed slices by default. Choose Simplify to look for duplicate or unnecessary code. Scope it to a folder or changes since a Git ref, optionally including uncommitted changes, or ask it to review all slices again. You can also leave out repository-relative folders, including wildcard matches, or cap how many eligible slices run. Capped Hunts start with slices that have waited longest, and the Review shows how many are left. Count slices before starting to see the size of the selected Hunt without paying for a review. When a clawpatch finding is reworded, the same slice, category and quoted evidence can keep its earlier discussion. DeepSec audits the repository or a selected folder. A whole repository can take long and use a lot, and the start sheet says so.'],
        ['Does Reviews work with GitLab, Bitbucket and Azure DevOps?', 'Yes. You can publish a review to GitHub, GitLab, Bitbucket and Azure DevOps. A committed <code>.happier/review-rules.json</code> decides which pull requests get an automated review; author-kind rules work on GitHub only. Pull requests from a fork wait for your approval before any workspace is set up.'],
        ['Where do my reviews live, and who gets notified?', 'Every review, manual or automatic, is on the Reviews page, with Needs your decision at the top and a glance on Home. Happier adds an Inbox item only when a Review needs you; clean Reviews never notify. You can sort reviews into your own spaces.'],
        ['Can my team share and approve a Review?', 'Yes. Share a Review with View, Edit or Admin access, or set a Team policy so Reviews are shared by default. Required people are asked again on every new round, verdicts come only from people, and records stay end-to-end encrypted. Sharing a Review never shares your Machine.'],
        ['Does Reviews cost extra, or lock me into a hosted cloud?', 'No. Reviews, Hunts and PR rules are part of Happier 0.3, free, on Happier Cloud or your own Home. Reviewers run on your Machines with your existing subscriptions, and paid engines bill your own account.'],
      ],
    },
  ],

  close: {
    title: 'Find the bug before<br>anybody else does.',
    text: 'Join the 0.3 alpha by email, or on Discord in #0-3-alpha.',
    gaTitle: 'Find the bug before anybody else does.',
    gaText: 'An open-source app, running on the agents and machines you already use.',
  },
};
