// Moving in (/features/moving-in): bring everything, continue where you stopped. Live scenes in ../scenes/moving-in: a living room rug that takes off, the app's own
// list of earlier chats, a chess game that goes on at another table, three gardens in the thaw, season tickets on the night train, the app dipped into paint,
// three puppets on one crossbar, and Grandma's boxes.
// What the page may say, and where it is written: which agents' chats can be listed and searched, contributes.agents[].surfaces.externalSession in the bundled
// manifests (NATIVE_HISTORY_AGENT_COUNT); taking over, only agents with an externalSessionTakeover (Claude Code, Codex, OpenCode, Pi, Oh My Pi); importing into
// another agent, nativeImportFrom (Claude Code to Codex, Kilo, Oh My Pi; Codex to Kilo; Cursor's local history to Codex); the choices' words, en.ts takeover*;
// MCP and skills, mcpFoundTranslations.ts and skillsFoundTranslations.ts ("Happier never edits them"); sign-ins, native-import in the agents' manifests; browser
// sign-ins, docs apps/browser; themes and pets, docs apps/themes and extras/pets; packages, docs plugins/packaging/install-trust; export, docs
// sessions/export-and-local-copies. An Account stays in its Home: never write that a Cloud account moves to a server of your own.
import { NAMED_AGENTS } from '../agentRoster';
import { NATIVE_HISTORY_AGENT_COUNT } from '../generated/bundled-plugins';
import { facts } from '../scenes/markup.js';
import * as boxes from '../scenes/moving-in/boxes.js';
import * as chess from '../scenes/moving-in/chess.js';
import * as dip from '../scenes/moving-in/dip.js';
import * as found from '../scenes/moving-in/found.js';
import * as rug from '../scenes/moving-in/rug.js';
import * as strings from '../scenes/moving-in/strings.js';
import * as thaw from '../scenes/moving-in/thaw.js';
import * as tickets from '../scenes/moving-in/tickets.js';

const more = (...links) => `<p class="ed-more">${links.map(([href, label]) => `<a href="${href}">${label} →</a>`).join('')}</p>`;
const scene = (s, list, ...links) => ({ type: 'custom', html: `${s.html}${facts(list)}${links.length ? more(...links) : ''}`, mount: s.mount, bleed: true });
/** A table that becomes one card a row on a phone. */
const table = (name, heads, rows) => `<div class="mi-t"><table><caption>${name}</caption><thead><tr>${heads.map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.map(([h, ...cells]) => `<tr><th scope="row">${h}</th>${cells.map((c, i) => `<td data-h="${heads[i + 1]}">${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

const COMES = table('What comes along, how, and what stays where it is', ['What', 'From where', 'How it gets here', 'What stays'], [
  ['Chats', `The history that ${NATIVE_HISTORY_AGENT_COUNT} coding agents keep on your computers`, 'Open one, take it over or import it', 'The agent’s own copy, as it was'],
  ['A chat for another agent', 'Claude Code to Codex, Kilo or Oh My Pi; Codex to Kilo; Cursor’s own history to Codex', 'Import it into that agent, on the same computer', 'The first conversation, in its first agent'],
  ['MCP servers', 'The settings of your agents, and project folders you have scanned', 'Add, and fill in any value it needs', 'The agent’s own settings'],
  ['Skills', 'The folders your agents read', 'Add one, or all of them', 'The files on that computer'],
  ['Subscriptions', 'The sign-in of each agent on your computer', 'Nothing to do. Or import it, to use it on more computers', 'Your plan, with its maker'],
  ['Plugins', 'Packages for Claude, Codex and Cursor, from a Git repository', 'Install, after you have read what comes along and what doesn’t', 'Hooks and parts that need their own app'],
  ['Browser sign-ins', 'Chrome, Chromium, Edge, Brave and Firefox', 'Only for the sites you name', 'Every other site'],
  ['Colours', 'VS Code theme files', 'Import, try on, keep', 'Your editor'],
  ['Pets', 'Codex, when you ask Happier to look', 'Use it from there, or import it', 'The original'],
  ['Projects', 'Folders and repositories on your computers', 'Choose the folder. No upload', 'Your files, exactly where they are'],
]);

export default {
  docs: 'https://docs.happier.dev/sessions/browse-and-import-sessions',
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Bring everything.<br>Continue where you stopped.',
    lede: 'Your chats, your tools, your plans and your colours come along. What your agents have already is found on your computers, and nothing is taken away from&nbsp;them.',
    scene: rug.html,
    mount: rug.mount,
  },

  sections: [
    {
      id: 'chats',
      title: 'Your old chats<br>are here already.',
      lede: `Happier lists what ${NATIVE_HISTORY_AGENT_COUNT} coding agents have saved on your computers, by title and folder. Find the one from last week and go&nbsp;on.`,
      ...scene(found, [
        ['Looking changes nothing', 'Opening the list never starts an agent, changes its settings or copies a chat. It is read-only until you choose something.'],
        ['Search the words, too', 'By title, or in what was said. A match opens the conversation at that message.'],
        ['On every computer', 'The laptop, the big one in the office, the server. Pick a computer and see what its agents have kept.'],
        ['As they start, from now on', 'If you like, a session you start in a terminal shows up in Happier by itself. You see the small change this makes to the agent’s settings first.'],
      ], ['/features/search', 'Search everything at once'], ['/features/agents#bring-sessions', 'The list in the app']),
    },
    {
      id: 'carry-on',
      title: 'Half a conversation?<br>Carry on here.',
      lede: 'A half-finished conversation is like a half-played game. Look on, sit down at the same board, or have it copied to yours with every piece in its&nbsp;place.',
      ...scene(chess, [
        ['Take over', 'For Claude Code, Codex, OpenCode, Pi and Oh My Pi. Happier drives, and the agent keeps its own history on that computer.'],
        ['Import and take over', 'For the same five. Happier has the full copy, so you can read it with the computer off, share it, and go on from any device.'],
        ['Import only', 'Copy it to read or share it. No agent starts, and the original goes on where it is.'],
        ['Or a new session from it', 'The others go on in a new session that begins with that conversation. The old one stays as it was.'],
      ], ['#what-comes-along', 'Which agent can do what'], ['/features/sessions', 'What a session in Happier can do']),
    },
    {
      id: 'tools',
      title: 'Tools you forgot<br>you had.',
      lede: 'Your agents keep MCP servers and skills in folders nobody ever opens. Happier shows them all, and one press gives them to every agent and every&nbsp;computer.',
      ...scene(thaw, [
        ['Found on your machines', 'Grouped by computer and by agent, with what is in Happier already. A folder with a project’s own servers can be scanned, too.'],
        ['Happier never edits them', 'Adding makes a copy in your library. The original stays, and the agent goes on reading it.'],
        ['Yours or the one from the library?', 'If two skills have the same name, you see both side by side and which one counts on that computer.'],
        ['Packages, as well', 'Install a package made for Claude, Codex or Cursor from its Git repository. Its skills, commands and servers come in, and what can’t come is listed.'],
      ], ['/features/plugins', 'Skills, MCP servers and plugins'], ['/features/actions', 'What a tool may do']),
    },
    {
      id: 'sign-ins',
      title: 'Your plans<br>are still valid.',
      lede: 'Claude, ChatGPT, Cursor, Google, Copilot: whatever you pay for already is what your agents go on with. Happier sells you no&nbsp;tokens.',
      ...scene(tickets, [
        ['Signed in is signed in', 'An agent that works in your terminal works in Happier, with the same sign-in. There is nothing to enter again.'],
        ['On more computers', 'Import the sign-in of Claude, Codex, Cursor, Antigravity, Grok, Kimi, Kiro, Devin or Muse once, and use it where you want it. Or sign in from your phone.'],
        ['Keys and gateways, too', 'An API key, OpenRouter, a gateway of your company or a model on your own computer: each is one more way to travel.'],
        ['Websites, as well', 'The browser your agents use can start with your sign-ins, only for the sites you name. <a href="/features/browser#power-tabs">How that works</a>.'],
      ], ['/features/providers', 'Every way to a model'], ['/features/usage-limits', 'What is left on each plan']),
    },
    {
      id: 'look',
      title: 'It looks like home<br>in five seconds.',
      lede: 'Import the theme file of your editor, or take one of the eighteen that are built in. Text, controls, diffs and code follow, and so does the&nbsp;terminal.',
      ...scene(dip, [
        ['Try it on first', 'You see the whole app in it before you keep it, and one press takes it back.'],
        ['Files with a parent', 'A theme that builds on another one brings its parent along. If one is missing, it says so and changes nothing.'],
        ['Make it yours', 'Copy any theme, change a colour, give it to a colleague as a file.'],
        ['Your pet, too', 'A pet you made in Codex is found when you ask for it. More wait in the <a href="/store">Store</a>.'],
      ], ['/features/desktop', 'Themes, glass and the rest'], ['/features/little-things', 'The little things']),
    },
    {
      id: 'every-device',
      title: 'Do it once.<br>All your devices follow.',
      lede: 'You move in on one computer. The next one, and your phone, know you already: they sign in to the same Account, and what belongs to you is&nbsp;there.',
      ...scene(strings, [
        ['Your phone', 'Show it a code on your computer’s screen. It scans it, and it is in. No password to type with your thumbs.'],
        ['The next computer', 'Add it with a link, or over SSH from the first one. Your skills, servers and settings are waiting for it.'],
        ['The next person', 'Invite a colleague to your Team, and share the computers, sessions and accounts you choose. <a href="/features/teams">How a Team starts</a>.'],
        ['What stays put', 'Your code. It lies in the folder it always lay in, and no computer gets it unless you send work there.'],
      ], ['/features/mobile', 'Happier on your phone'], ['/features/machines', 'Add a computer']),
    },
    {
      id: 'leave',
      title: 'You never leave<br>empty-handed.',
      lede: 'Moving in is easy because moving out is. Save every conversation as Markdown or JSON whenever you like, and your agents still have their own&nbsp;files.',
      ...scene(boxes, [
        ['All of it, or a part', 'Everything in one ZIP with a file for each session, one session, or only the messages you choose. With the subagents’ chats or without.'],
        ['Files anybody can read', 'They are plain and unencrypted, so keep them somewhere private.'],
        ['Nothing was locked in', 'Work an agent did in your folders is in your folders, and its own history is where it always wrote it.'],
        ['And if we stop?', 'The apps are open source, and you can run the server yourself. <a href="/open#if-we-stop">What we promise</a>.'],
      ], ['/open', 'Why it is open']),
    },
    { type: 'custom', id: 'what-comes-along', title: 'What comes along,<br>and what stays.', lede: 'Everything on the left is copied or simply used where it is. Nothing is deleted, moved or changed behind your&nbsp;back.', html: COMES },
    {
      type: 'extras',
      id: 'more',
      title: 'Small things<br>for the first evening.',
      items: [
        { icon: 'search', title: 'By the words you remember', text: 'Type “import” in Search and the list of earlier sessions opens.' },
        { icon: 'clock', title: 'Kept up to date', text: 'Keep a linked chat in sync in the background, and get a ping when it finishes.' },
        { icon: 'chat', title: 'Helpers in their place', text: 'Chats of subagents and reviewers are shown under the session they belong to, or left out.' },
        { icon: 'plan', title: 'Interrupted? Resume', text: 'If a computer goes to sleep in the middle of an import, it waits for you and goes on where it was.' },
        { icon: 'folder', href: '/features/projects', title: 'One project, many copies', text: 'The same repository on two computers becomes one Project with both folders in it.' },
        { icon: 'cube', title: 'A server from a snippet', text: 'Paste the MCP settings from a readme. Happier reads them and asks only for the keys.' },
        { icon: 'person', href: '/features/teams', title: 'A colleague’s first day', text: 'The same for somebody new in your Team, with what the Team shares.' },
        { icon: 'terminal', href: '/features/terminal', title: 'Or stay in your terminal', text: 'You needn’t change how you work. The app shows the same session.' },
        { icon: 'lock', href: '/security', title: 'Who can read it', text: 'What you import is stored as your Account stores everything: end-to-end encrypted on an encrypted Account.' },
      ],
    },
    {
      type: 'faq',
      id: 'faq',
      title: 'Questions before<br>you move in',
      items: [
        ['Does it change my Claude Code or Codex?', 'No. Listing and reading your old chats changes nothing: no settings, no files, no agent is started. If you want sessions from your terminal to appear in Happier by themselves, a small entry is added to the agent’s settings. You see it first and can switch it off again.'],
        ['Can I go back?', 'Yes, at any moment. You can go on in your terminal as before, because the agents, their sign-ins and their own history are still there. What you did in Happier you can save as Markdown or JSON.'],
        ['Which agents’ chats can Happier read?', `The local history of ${NATIVE_HISTORY_AGENT_COUNT} agents: ${NAMED_AGENTS.map((a) => a.name).join(', ')}. Sessions that ran in a vendor’s cloud aren’t on your computer, so they aren’t in this list.`],
        ['Can I take over a session that is still running?', 'You can read along while it works. To take it over, stop it where it runs first, so that two programs never write into the same conversation. Happier checks that before it goes on.'],
        ['Can I give a Claude Code chat to Codex?', 'Yes. Import it into Codex, Kilo or Oh My Pi, and it opens there as a new session on the same computer. A Codex chat can go to Kilo, and one from Cursor’s own history to Codex. Inside Happier you can also change the agent in the middle of a session. <a href="/features/agents">More on agents</a>.'],
        ['Are my chats uploaded when I look at them?', 'No. The list and the text are read from your computer when you open them. If you link a chat, details such as its title and folder are saved to your Account. Only when you import one is a copy of the conversation stored there.'],
        ['Does it need my API keys?', 'No. Agents go on with the sign-ins they have. If you prefer keys, save them once and choose which sessions use them.'],
        ['Do I have to move my code?', 'No. Agents work in the folders on your computers, as they do in your terminal. You only tell Happier which folder.'],
        ['I use two computers. Do I do this twice?', 'No. Sign in on the second one, and your library, themes and settings are there. Its own old chats are in the list as soon as it is connected.'],
        ['Can I start with Happier Cloud and move to my own server later?', 'You can start a Home of your own whenever you like, but an Account belongs to one Home and isn’t carried over. If you know that you want your own server, begin there. A Personal Home can move from one computer to another with everything in it. <a href="/features/self-hosting">How that works</a>.'],
        ['Is there anything that can’t come along?', 'Hooks and parts of a package that only work inside the app they were made for, passkeys that live in Safari, and sign-ins that Windows binds to Chrome or Edge. Happier tells you what it left out.'],
      ],
    },
  ],

  close: {
    title: 'The kettle is on.<br>Come in.',
    text: 'Join the 0.3 Alpha and find last week’s chat on the first evening.',
  },
};
