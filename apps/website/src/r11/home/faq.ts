import { NAMED_AGENTS } from '../agentRoster';

/** Home's questions. An answer is a list of paragraphs, in HTML. The languages other than English read src/data/faq.ts. */
export const HOME_FAQ: ReadonlyArray<{ id: string; q: string; a: ReadonlyArray<string> }> = [
    { id: 'free', q: 'Is Happier free?', a: [
        'Yes. All Happier software is free: the CLI, mobile apps, desktop app, web app and server are free to run on your own infrastructure. You can self-host with your own limits or use Happier Cloud for free. Paid Happier Cloud plans cover only services Happier runs for you, such as longer history, more storage, Always-On and hosted voice.',
        'Happier runs the CLI you already have on your own computer, using the subscription or API key you already pay for. Your AI provider still bills you directly.',
        'Sponsors and paid plans pay for Happier, not your data. <a class="ul" href="/open">How Happier stays free</a> · <a class="ul" href="/plans">Plans &amp; Supporters</a>',
    ] },
    { id: 'openSource', q: 'Is it open source?', a: [
        'Yes for the apps, the CLI and the daemon: MIT licensed. The server source is public too and free to self-host. Its licence (FSL) only stops others selling Happier as a competing service, and each version becomes MIT after two years. github.com/happier-dev/happier.',
    ] },
    { id: 'tokens', q: 'Does Happier use extra tokens?', a: [
        'No. Your agent talks straight to its own provider: Claude Code, Codex, Antigravity and the rest run on your computer, with their own auth and their own harness, exactly as they do in your terminal. Happier is the client around that, so a prompt costs what it cost before.',
        'In Settings → Sessions → Prompt personalization, you can turn off “Session title updates” and “Ask the agent to suggest reply options”. Happier still explains how file attachments and <code>@path</code> references arrive. With Happier tools enabled, it also gives status and decision guidance by default.',
        'One feature does spend tokens of its own: memory summarises your sessions on a credential you have already connected, on idle, up to twelve times an hour. It is off until you turn it on.',
    ] },
    { id: 'tos', q: 'Could using Happier get my provider account banned?', a: [
        'When Happier runs a session it launches the provider’s own CLI on your own computer, signed in the way you signed it in. From Anthropic’s or OpenAI’s side that is the same CLI, on the same computer, on your own account, the ordinary supported use of the tool. What changes is who typed the launch command: <code>claude</code>, <code>codex</code> or <code>opencode</code>, started by Happier instead of by you.',
        'We’re not lawyers, we give no guarantee, and provider terms change. Read them. If your organisation has an agreement with a provider, check it before you connect a work account.',
    ] },
    { id: 'code', q: 'Is my code sent anywhere?', a: [
        'Your code stays on your computer. The agent reads and writes files locally; what syncs is the conversation and the session state needed to show you the same session on another device.',
        'That sync is end-to-end encrypted by default: content is encrypted on your device and the server stores ciphertext it cannot read. Message ids, timestamps, device ids and session ids are metadata and are not encrypted. A Personal Home works differently: it stores your conversations unencrypted on your own computer, so search works there. On any other server, plaintext is opt-in and labelled.',
        'Run <code>happier home create</code> to create a Personal Home on your computer (or <code>--ssh user@host</code> on a trusted remote computer), so the Home data stays on infrastructure you control.',
    ] },
    { id: 'others', q: 'Can anyone else see my sessions?', a: [
        'Not unless you hand them the link. In the default end-to-end encrypted mode the relay holds ciphertext it has no key for; what it can see is the routing metadata (account ids, timestamps, message sizes) and nothing of what you or the agent said.',
        'Sharing is a deliberate act with three shapes: share a session with a friend as view-only, share it as can-edit so they can type into the same transcript, or publish a read-only public link. Nothing is shared because a session exists, and shared sessions show up in their own group in the list rather than blending into yours.',
    ] },
    { id: 'team', q: 'Can my team use Happier together?', a: [
        'Yes. A Team brings your sessions, machines and shared credentials together, with roles that say who can view, act or approve. Share a live session or a whole machine with a colleague, keep one set of API keys with the Team instead of in chat threads, and see how each key is being used.',
        'Discussions put people, sessions and Bots in one thread, and you choose when each agent answers. Any account can start one, no Team needed. Connect Slack, email, Discord or Telegram and a thread there can flow into a Discussion, with replies going back to where they came from.',
        'One thing to keep in mind: sharing a machine lets the people you add run work on that computer. It is access for colleagues you trust, not a sandbox.',
    ] },
    { id: 'shutdown', q: 'What if the project stops?', a: [
        'The source is public and the server is self-hostable, so the failure mode is “you run it yourself”, not “you lose your work”. Your sessions live on your own computer either way: Happier is a client over them.',
    ] },
    { id: 'server', q: 'Do I need a server?', a: [
        'You need a Home, but you do not need to operate one yourself. The Home hosts your Account and synchronises conversation and session state; every coding agent still runs beside your repository on the computer you selected. First setup offers to find linked Homes through your selected sign-in service, connect directly to an existing Home, or create a Personal Home on this computer.',
        'Local creation uses the same flow as <code>happier home create</code>. Switching Homes selects another Home and its Account; it does not migrate your Account or data. Generic self-hosting remains an advanced option that needs a network address every client can actually reach.',
    ] },
    { id: 'homeAway', q: 'What if my Home is down?', a: [
        'You keep working. Type <code>happier claude</code> in your own terminal as always: the agent opens, Happier tells you that your Home is away, and the session appears on your other devices when it is back. Sessions that run on this computer already are still there, and <code>happier attach</code> opens them. <a class="ul" href="/features/terminal#home-away">See how it works</a>',
        'This works on your own computer, once it has reached your Home before, with the agent’s own sign-in there. A sign-in you connected to Happier, a Project with a saved setup and starts from your phone need the Home, so they wait until it answers.',
    ] },
    { id: 'agents', q: 'Which agents does Happier support?', a: [
        `${NAMED_AGENTS.length} coding agents ship as built-ins, including Claude Code, Codex, OpenCode, Cursor, Antigravity, Copilot, Qwen, Kimi, Auggie, Kilo, Kiro, Pi and Grok. Dozens more, such as goose, Amp and Cline, come from the public ACP Registry with one press, and the Custom ACP backend takes any other CLI that speaks the Agent Client Protocol, and once you have defined it, it appears in the agent picker next to the built-ins.`,
        'Happier does not bundle the agent CLIs. It detects what is installed on the computer you selected and shows you the rest: each agent’s settings page reports detection status and can run a best-effort installer on that computer if you want it to. Not every agent supports every Happier feature, either; session handoff, for one, depends on the agent runtime, including Claude Code, OpenCode and Codex.',
    ] },
    { id: 'plan', q: 'Does it work with my Claude or Codex subscription?', a: [
        'Yes. Happier uses the login your CLI already has, so a Claude Pro or Max subscription, a ChatGPT subscription through the Codex CLI, or an Antigravity login keeps working exactly as it does now. There’s no extra charge for connecting it, no key re-entry and no proxy in the middle.',
        'API keys work too, and so do alternative endpoints: DeepSeek, Z.AI, MiniMax, Azure OpenAI, Vertex AI, or your own gateway, chosen per session with a backend profile. Anthropic’s own Remote Control documentation rules that path out on its side: “API keys are not supported”, and as of Claude Code v2.1.196 Remote Control is “disabled when <code>ANTHROPIC_BASE_URL</code> points at a host other than <code>api.anthropic.com</code>, such as an LLM gateway or proxy”.',
    ] },
    { id: 'claudeCodeFromPhone', q: 'Can I actually run Claude Code from my phone?', a: [
        'Yes, and the distinction that matters is where it runs: Claude Code runs on your computer, and your phone is the window. Connect the computer once with the desktop app, leave it running, and you can start a session from the app: the runtime on your computer receives the request and launches <code>claude</code> locally, in your repo, with your MCP servers and your config.',
        'A session you already started in your terminal is reachable too. Direct sessions let you browse and follow the Claude Code, Codex and OpenCode sessions that already exist on that computer without importing them first, and you can take one over from the phone when you want to steer it.',
    ] },
    { id: 'multiDevice', q: 'Can I have the same session open on more than one device?', a: [
        'Yes. A Happier session is not owned by whichever client opened it: it lives on the computer running the agent, and the transcript syncs to every device signed into the same account. Laptop, phone and a browser tab can all be on the same session, and a message sent from one appears on the others.',
        'The other direction works too: <code>happier attach &lt;session-id&gt;</code> drops you back into a session you started from the app, on the computer that owns it. For Claude Code, Codex and OpenCode that hand-off puts you in the agent’s own TUI; for the rest, the terminal shows Happier’s view of the session rather than the vendor’s.',
    ] },
    { id: 'multipleAgents', q: 'Can I run several agents at once?', a: [
        'Yes, and it is the normal way to use it. Run as many sessions as your computer and your quota will carry, across different agents at the same time. Sessions waiting on a decision rise into a “Needs attention” group at the top of the list and everything still running gathers under “Working”, which is what makes a dozen at once readable rather than chaotic.',
        'Inside a single session you can also launch subagents and choose the backend for each one: a built-in agent or a Custom ACP backend. Selecting several different backends starts one run per backend, so a review can go to Codex while a plan run goes to Claude.',
    ] },
    { id: 'models', q: 'Can I change the model without starting over?', a: [
        'Usually. A running session has a model picker in its input settings, listing the agent’s own models plus the models from every Provider connection you have enabled and that the agent can actually use. There is also a “Use CLI settings” option, which tells Happier to set no override at all and let the CLI decide from its own config.',
        'Whether the change lands mid-session is up to the agent runtime: some apply it to the next prompt, others need a restart or a fork. Happier tells you which, and keeps you on the connection you picked.',
    ] },
    { id: 'permissions', q: 'Do I have to approve every permission prompt?', a: [
        'Only as much as you want to. There are four permission modes: Default, which leaves the provider’s normal ask-when-needed behaviour alone; Read-only, where the agent can inspect but write-like actions are denied; Auto, which allows reads and still asks before writes; and YOLO, which skips approvals as far as the provider allows. Set it per session, change it while one is running, or set a default per agent under Settings → Agents so new Claude sessions start read-only and new Codex sessions do not.',
        'Two things worth knowing. Not every provider supports every mode: where one does not, Happier falls back to the closest supported behaviour and shows you the Effective policy it landed on. And Plan is a session mode, not a permission mode: being in Plan does not mean auto-approve, and you can still get prompts.',
        'When a session does need you, it moves into the “Needs attention” group and pushes a notification you can answer from the alert, so approving is a tap rather than a trip back to the laptop.',
    ] },
    { id: 'usage', q: 'Can I see how much of my quota I have used?', a: [
        'Yes, for the providers that publish it, including Codex, Claude subscription and Antigravity accounts connected through Connected services. Each profile shows a quota meter and reset time, the meters appear again in the new-session auth picker, and the composer carries a usage badge while you work, so you can see a limit coming instead of discovering it mid-turn.',
        'The meter is there for every provider that publishes one, and only for those.',
    ] },
    { id: 'limits', q: 'What happens when I hit a usage limit?', a: [
        'With one account per service, the limit is your provider’s limit, and the quota meters show it coming and when it resets.',
        'Connect more than one, a personal Codex subscription and a work one, say, and you can group them into a pool. When the active account runs low, Happier can move a running Claude Code or Codex session to another eligible account in the pool before the limit hits, using the rule you choose: spend the quota that expires soonest, go in order, pick the least limited, or decide by hand. Nothing switches until you build a pool on purpose.',
        'Your Happier session and its transcript stay where they are while the account changes underneath. How smooth the change is depends on the agent: Codex can take the new account inside the running session where its version supports it, and OpenCode may need a restart.',
    ] },
    { id: 'sleep', q: 'What happens if my laptop sleeps or the Wi-Fi drops?', a: [
        'Hand the session over first and it keeps going: move it to your server, another computer that stays on or a cloud machine, and the agent carries on there with the same conversation (Claude Code, OpenCode and supported Codex sessions). Then your laptop can sleep, and you can hand the session back later the same way.',
        'If you do not, the honest answer is that the session stops making progress, because the agent is a process on your computer and Happier does not pretend otherwise. When the computer running a session goes offline, the app marks that machine (the Happier word for a computer you have connected) as unreachable and disables input on its sessions until it is back.',
        'What Happier does do is make the recovery cheap. The transcript stays intact while the session sits idle, and when the computer comes back you pick the session up where you were, from whichever device is in your hand.',
        'If you want work to survive the lid closing without a hand-over, run it somewhere that stays awake (a desktop, a VPS, a box that stays plugged in) and install the background service so that computer is ready to start sessions without a terminal open.',
    ] },
    { id: 'otherMachines', q: 'Can my agents run on a VPS or a cloud machine?', a: [
        'Yes. Connect any computer you control, a desktop, a VPS or a dev box, and pick which one runs each session from the machine picker, which marks the ones that are online. Every session on every machine shows up in the same list on your phone and your laptop, and a session on one machine can message a session on another and wait for its answer.',
        'You can also create a cloud machine from the app through a provider plugin such as Hetzner or DigitalOcean: pick a provider and a size, and it runs on your own cloud account. The provider bills you for the machine as usual; Happier adds nothing on top.',
    ] },
    { id: 'closingApp', q: 'What happens when I close the app?', a: [
        'Nothing stops. The agent runs on your computer under the background service, not inside the phone app, so quitting the app is closing a window onto the session rather than ending it. Reopen it later, or open it somewhere else, and you get the same transcript from where it got to.',
        'You do not have to keep checking, either. Happier pushes a notification when a turn finishes, when a permission is needed, and when an action wants a human answer, and the notification routes straight back into the session that raised it.',
    ] },
    { id: 'sshTmux', q: 'Why not just SSH in and use tmux?', a: [
        'If tmux is working for you, keep it; Happier does not take it away. Start a session from the app and <code>happier attach</code> reattaches you to the live tmux session in your own terminal, with the provider’s native TUI, and you can go back to the app afterwards on the same session.',
        'The difference is what happens when you are not at a keyboard. SSH gives you a terminal on a phone screen; Happier gives you a push notification when a permission is waiting, a tap to approve it, a readable diff of what the agent changed, file and Git surfaces, and one list covering every session on every computer you have connected. On a laptop the two are close. On a phone at a bus stop they are not.',
    ] },
    { id: 'platforms', q: 'Does it work on Windows and Linux?', a: [
        'Yes. The desktop app runs on macOS, Windows and Linux and connects that computer for you, so your agents can work on it. There are native iOS and Android apps and a web app at cloud.happier.dev, and a command-line version for servers without a screen.',
        'Windows gets its own session-hosting model: a session started from the app can run hidden, in Windows Terminal, or in a console host, and <code>happier attach</code> brings that host back to the foreground. Some agent CLIs are better supported on Unix than on Windows: that is the CLI vendor’s coverage, not Happier’s, and the app tells you which ones are available on the computer you selected.',
    ] },
    { id: 'mobileApp', q: 'Do I need the mobile app?', a: [
        'No. cloud.happier.dev is the full app in a browser tab, and there is a desktop build for macOS, Windows and Linux if you would rather it was a window than a tab. Plenty of people run Happier entirely on the same computer their sessions run on, for the diff review and the session list rather than for the mobility.',
        'If you do want it on a phone: iOS is on the App Store. Android is on <a class="ul" href="https://play.google.com/store/apps/details?id=dev.happier.app">Google Play</a>, and the APK is also a direct download from the GitHub releases.',
    ] },
    { id: 'ipad', q: 'Does it work on an iPad?', a: [
        'Yes. The iOS app is built with tablet support, so it installs from the same App Store listing and runs as a native iPad app rather than a stretched phone one. The web app in Safari works too if you would rather not install anything.',
        'The tablet layout is the useful part: the embedded terminal defaults to a docked bottom panel on tablet-sized screens, the way it does on the web, instead of the single-focus presentation phones get. An iPad and a keyboard is a genuinely reasonable place to review a diff and steer a session.',
    ] },
    { id: 'workComputer', q: 'Can I use it on a work computer?', a: [
        'Technically, easily: it is public source you can read before you run it, and session content is end-to-end encrypted by default with Happier Cloud or your own relay. Or keep it inside your own network: <code>happier home create</code> creates a Personal Home, which stores it unencrypted on your own computer. That covers much of what a security review asks.',
        'Organisationally, ask first. Your employer may have rules about what runs on the endpoint, and your provider agreement may have rules about connecting a work account to third-party tooling. Neither of those is a question a marketing page can answer for you: check them before you connect a work account, not after.',
    ] },
];

const SHOWN = 8;
const questionHTML = ({ id, q, a }: (typeof HOME_FAQ)[number]) => `<details class="qa" data-faq-question id="faq-${id}"><summary>${q}</summary><div>${a.map((p) => `<p>${p}</p>`).join('')}</div></details>`;

/** The first eight are in view and the rest one press away. Plain <details>, so it needs no JavaScript and find-in-page opens it. */
export const faqHTML = () => `<section class="sc sc--faq" id="faq" aria-labelledby="faq-h"><h2 id="faq-h">The questions you were going to ask.</h2>
  <div>${HOME_FAQ.slice(0, SHOWN).map(questionHTML).join('')}<details class="qa__more"><summary>Show all ${HOME_FAQ.length} questions</summary>${HOME_FAQ.slice(SHOWN).map(questionHTML).join('')}</details></div></section>`;
