// Connect your assistant (/features/connect-your-assistant): any app that speaks MCP can see and steer your sessions. A live scene opens each
// chapter (../scenes/connect-your-assistant); the real screens, the commands and what else is true follow it.
// Truth: .project/plans/2026-12-12-mcp-assistant-connect/PLAN.md and apps/docs/content/docs/extending/happier-as-mcp-server.mdx
// (Connect an assistant, Events, Choose what an assistant can do, Encrypted Accounts). The pictures are frames of the approved lab
// mcp-connect-1212. The assistants come from engines/works-with.js. Tools your own agents use belong to Plugins & MCP, the CLI and SDK to
// CLI, API & SDK, and one connection from start to finish to the use case: this page links to them.
import { facts } from '../scenes/markup.js';
import * as bath from '../scenes/connect-your-assistant/bath.js';
import * as door from '../scenes/connect-your-assistant/door.js';
import * as road from '../scenes/connect-your-assistant/road.js';
import * as ski from '../scenes/connect-your-assistant/ski.js';
import * as trex from '../scenes/connect-your-assistant/trex.js';
import * as ufo from '../scenes/connect-your-assistant/ufo.js';

/** A capture of the app. `phone` = [its frame from the lab's phone layout, that frame's size at 3x], shown on phones at reading size. */
const cap = (id, size, crop, alt, phone) => ({
  r11: `cli-sdk/${id}`,
  size,
  crop,
  alt,
  ...(phone && { narrow: { r11: `cli-sdk/connect-phone-${phone[0]}`, size: phone[1], crop: [0, 0, ...phone[1]], mcrop: [0, 0, ...phone[1]], density: 3, alt } }),
});

export default {
  look: 'scenes',
  styles: ['scenes'],
  docs: 'https://docs.happier.dev/extending/happier-as-mcp-server',

  hero: {
    layout: 'center',
    title: 'Give your assistant<br>a pair of&nbsp;hands.',
    lede: 'ChatGPT, Claude, Grok Bot, Cursor or anything else that speaks MCP can see your sessions, start work and pass on your answers. You choose how&nbsp;much.',
    scene: trex.html,
    mount: trex.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'ask',
      title: 'Ask your agents.<br>Stay where you&nbsp;are.',
      lede: 'You’re already chatting with an assistant all day. Say it or type it there, and it knows what your coding agents are doing, on every&nbsp;computer.',
      html: bath.html + facts([
        ['Ask what needs you', 'It looks through your sessions and tells you which are working, which are done and which one is stuck on a question. Answer right there, and the session carries on. Or open the link and pick it up in Happier.'],
        ['Hand a job to the right agent', 'Say what you want done, which agent should do it and on which computer. Any coding agent you use with Happier. The session shows up in Happier like any other, and it keeps running after you close the chat.'],
        ['Get the result, then keep going', 'Ask how last night’s run went, what changed in a branch or why a check failed. It reads the answer, not just the status, and the next step is one more sentence. Workflows and Bots work the same way.'],
        ['Let your editor’s agent ask around', 'It can put a question to a session on another computer, wait for the reply and use it. No copy and paste between windows, and the other session keeps its own work.'],
      ]),
      mount: bath.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'any',
      title: 'If it speaks MCP,<br>it can&nbsp;land.',
      lede: 'The assistant you already use, the agent in your terminal, or one you built yourself. They all come to the same address, and you see who gets out before you open the&nbsp;door.',
      html: ufo.html + facts([
        ['Steps written for six', 'Happier shows you how for ChatGPT, Claude, Grok Bot, Cursor, Codex CLI and Claude Code.'],
        ['An address for all the others', 'Paste it into any app that can add an MCP server, and sign in.'],
        ['Each one gets its own access', 'Read only here, a little more there. What one may do says nothing about the next.'],
      ]),
      mount: ufo.mount,
      bleed: true,
    },

    {
      type: 'walk',
      id: 'connect',
      title: 'An address, a sign-in,<br>a&nbsp;choice.',
      lede: 'You connect in three steps. This is Claude; every other app that adds an MCP server follows the same&nbsp;three.',
      beats: [
        {
          station: 'Address',
          icon: 'homes',
          title: 'Give your assistant the address',
          text: 'Open API tokens in Happier and choose Connect an assistant. Copy the address, or follow the steps written for Claude, ChatGPT, Grok Bot, Cursor, Codex CLI or Claude Code.',
          pic: cap('connect-c-claude', [2880, 1800], [1400, 110, 1430, 1044], 'Connect an assistant in Happier: the address to copy, and Claude’s steps: open Claude, add and connect, then try it.', ['address', [972, 990]]),
        },
        {
          station: 'Sign in',
          icon: 'lock',
          title: 'Sign in and check who’s asking',
          text: 'Your browser opens Happier. You see your account, your Home and the app that wants in. There’s no key to copy or store.',
          pic: cap('connect-a-read', [2880, 2080], [880, 168, 1120, 570], 'Connect Claude? Mira Kovač, Happier Cloud and Claude side by side, with where the app returns to. Approve only if you just started this in Claude.', ['sign-in', [996, 912]]),
        },
        {
          station: 'Access',
          icon: 'check',
          title: 'Choose what it may do',
          text: 'Read only is selected when the sheet opens. Pick more if you want more, then connect. You can change it any time.',
          pic: cap('connect-a-read', [2880, 2080], [880, 744, 1120, 590], 'The access choices: Read only, selected, Full access and Limited, and Approve permission requests, off.', ['access', [990, 804]]),
          link: { href: '/use-cases/connect-your-assistant', label: 'Follow one connection from start to finish' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'access',
      title: 'You say which runs<br>are&nbsp;open.',
      lede: 'Look only, a few things, or all of it. You choose for each assistant when it connects, and change it whenever you&nbsp;like.',
      html: ski.html + facts([
        ['Read only', 'Looks up sessions, runs and results. Changes nothing, and never gets your files, clipboard, downloads or screen. You answer permission requests.'],
        ['Limited', 'Only the actions you pick, on the sessions and computers you pick, with the models you pick. You answer permission requests, unless you allow it to.'],
        ['Full access', 'Starts, steers and stops work as you can, across all your sessions, within your account’s own rules. It can answer permission requests, unless you turn that off.'],
        ['Your rules stay on top', 'Whatever you pick, an action you set to ask first still asks you, and one you turned off stays off.'],
      ]),
      mount: ski.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'own',
      label: 'Your own agents and scripts too',
      items: [
        {
          id: 'own-agents',
          flip: true,
          title: 'It doesn’t have to be a chat&nbsp;app.',
          text: 'Your own agents and scripts too: another coding agent, a bot you wrote or a nightly automation connects to the same address and gets the same choice of access.',
          points: [
            '<span><b>In a terminal</b>, two commands add Happier to Codex CLI or Claude Code.</span>',
            '<span><b>In a script</b>, use a token with its own access and end date.</span>',
            '<span><b>On the same computer</b>, <code>happier mcp serve</code> needs no address at all.</span>',
          ],
          link: { href: '/features/cli-sdk', label: 'See the CLI, API and SDK →' },
          pic: {
            code: {
              title: 'Terminal',
              copy: 'codex mcp add happier --url https://home.example.com/mcp\ncodex mcp login happier',
              html: `<span class="c-dim"># Codex CLI</span>
codex mcp add happier \\
  --url https://home.example.com/mcp
codex mcp login happier

<span class="c-dim"># Claude Code</span>
claude mcp add --transport http happier \\
  https://home.example.com/mcp
claude mcp login happier

<span class="c-dim"># Your own script, with a token</span>
Authorization: Bearer <span class="c-sun">$HAPPIER_TOKEN</span>`,
            },
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'keep-control',
      title: 'No more<br>“are we there&nbsp;yet?”',
      lede: 'Your assistant can hear from Happier instead of checking every few minutes. Each message says what happened and links to the right&nbsp;place.',
      html: road.html + facts([
        ['A session needs you', 'With its question, or the approval it wants. <a href="/features/decisions">Answer them all in the Decisions inbox</a>.'],
        ['A session finished', 'Or failed, or was stopped, with the agent’s last message.'],
        ['A workflow run finished', 'With its result.'],
        ['You still decide', 'Answer “Keep it, and merge #318”: the session goes on, and merging asks you first. It waits in Happier until you allow it.'],
      ]),
      mount: road.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'two-directions',
      title: 'Assistants come in.<br>Your agents go&nbsp;out.',
      lede: 'MCP works both ways here: into Happier, and out from&nbsp;it.',
      html: door.html + facts([
        ['Assistants come in', 'They ask about your sessions, start work and send answers. That is what this page is about.'],
        ['Your agents reach out', 'They use the tools you add once and share with every session. <a href="/features/plugins">Add tools for your agents</a>.'],
      ]),
      mount: door.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'manage',
      label: 'See and remove access',
      items: [
        {
          id: 'connections',
          flip: false,
          title: 'Every connection has an off&nbsp;switch.',
          text: 'Each one has its own page. See what an assistant can do, when it was last used and who signed it in. Change its access without connecting again, or remove it.',
          points: [
            '<span><b>Removed means removed</b>. Its very next request is refused.</span>',
            '<span><b>Unused connections end</b> by themselves after 30 days.</span>',
            '<span><b>Encrypted content stays locked</b> until you turn it on for that one assistant.</span>',
          ],
          link: { href: '/security', label: 'How your content is protected →' },
          pic: cap('connect-m-encrypted', [2880, 2198], [1380, 120, 1430, 950], 'Claude’s page in Happier: read-only actions on every session, you answer permission requests, and Allow encrypted content.', ['manage', [972, 942]]),
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about connecting an assistant',
      items: [
        ['Which assistants work?', 'Any app or agent that can add an MCP server by its address. Happier has written steps for ChatGPT, Claude, Grok Bot, Cursor, Codex CLI and Claude Code. For everything else, paste the address and sign in, or use a token. <a href="/integrations#assistants">See everything Happier works with</a>.'],
        ['Does my Home need a public address?', 'Only for assistants that run in the cloud. ChatGPT, Claude and Grok Bot call your Home from their own servers, so they need a public HTTPS address. Happier Cloud has one. Codex CLI, Claude Code and other apps on your computer only need to reach your Home from there.'],
        ['What can it read on an encrypted account?', 'Nothing encrypted until you turn on Allow encrypted content for it. Then one of your own computers has to be online to open the content, and requests and answers pass through your Home in readable form on their way to the assistant. Happier doesn’t store or log them there. Files and command output are covered by the access you choose, not by this switch.'],
        ['Can it approve things for me?', 'With Full access it can answer permission requests in your sessions, unless you turn that off when you connect. With Read only and Limited they wait for you until you allow it. What the assistant itself asks to do still follows <a href="/features/actions">your approval settings</a>.'],
        ['Do I have to teach it how Happier works?', 'No. Your Home gives it a short Skill that explains how to find the right session, send a message, wait for the result and tell you when something needs you. Apps that don’t use Skills work with the tools directly.'],
        ['Will every assistant message me when something happens?', 'Happier offers the messages to all of them. Whether one shows them depends on the app, since it has to support MCP events. Notifications from Happier itself always work.'],
        ['How do I remove an assistant?', 'Open API tokens in Happier, choose the connection and revoke it. It’s refused from its next request. Connecting again starts fresh.'],
        ['Do I need a paid plan?', 'No. It works on the free plan and on a Home you host yourself. Your assistant may need its own plan to add an MCP server. <a href="/plans">Compare plans</a>.'],
      ],
    },
  ],

  close: {
    title: 'Give your assistant the keys you choose',
    text: 'Join the 0.3 Alpha, connect the assistant you already use and ask it what’s blocked.',
  },
};
