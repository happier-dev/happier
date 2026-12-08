// Voice, as a living diagram (R10-ROLLOUT-2). Research: lanes/features-a-people-agents.md § Voice. Truth notes: a Voice
// conversation talks to a target session or to a separate Voice agent that works across sessions; it can answer with the state
// of current work, pass an instruction on, and read out what needs you (Brief me); eligible permission requests can be decided
// by voice when permission delegation is on, and every spoken request also has its card. Catalogue page: a small board with no
// modes (the person decides requests; the Voice agent never approves on its own), no story, no chooser. Lab screens (voice
// presence I and TX, moments N1 and B1) are in assets/lab/voice, logged in assets/lab/MANIFEST.md. voice.hero has no recorded
// visual acceptance, so no real capture is used.
export default {
  kind: 'catalogue',
  title: 'Ask out loud. Every session you have is&nbsp;listening.',
  lede: 'Talk to the work you already have running: ask where things stand, pass on the next instruction, and hear what needs you, with your hands on the keyboard or nowhere near it.',
  docs: 'https://docs.happier.dev/voice',

  /* Act 1 · understand it */
  model: {
    title: 'How a Voice conversation works',
    note: 'Four steps, about twenty-five seconds. Pick one to see it.',
    disc: '0.3,0.97,1.3',
    narrow: { w: 360, h: 460 },
    actors: {
      you: { fig: 'person:you@happier', size: 70, sizeN: 42, at: [140, 300], atN: [180, 36], label: 'You', sub: 'at the desk or out', subN: 'speaking' },
      voice: { fig: 'icon:voice', size: 80, sizeN: 48, at: [440, 300], atN: [180, 214], label: 'Voice', sub: 'OpenAI Realtime', subN: 'your Voice agent' },
      relay: { fig: 'mark:codex', size: 54, sizeN: 34, at: [820, 105], atN: [56, 372], label: 'Relay retry', labelN: 'Relay retry', sub: 'Codex · devbox', subN: 'Codex' },
      review: { fig: 'mark:claude', size: 54, sizeN: 34, at: [840, 300], atN: [180, 372], label: 'Review #2481', labelN: '#2481', sub: 'Claude Code · Studio', subN: 'Claude' },
      modal: { fig: 'mark:claude', size: 54, sizeN: 34, at: [820, 495], atN: [304, 372], label: 'Settings modal', labelN: 'Modal fix', sub: 'Claude Code · MacBook Pro', subN: 'Claude' },
    },
    links: {
      lyv: { a: 'you', b: 'voice' },
      lvr: { a: 'voice', b: 'relay', bend: -0.06, bendN: 0.08 },
      lvw: { a: 'voice', b: 'review' },
      lvm: { a: 'voice', b: 'modal', bend: 0.06, bendN: -0.08 },
    },
    steps: [
      { id: 'ask', label: 'Ask', icon: 'voice', title: 'You ask out loud',
        say: '“Where are we on the relay retry?” Start a conversation from the composer, the Island or a shortcut, and just talk. You can interrupt any time.',
        focus: ['you', 'voice'],
        flows: [{ link: 'lyv', dir: 1, kind: 'talk', at: 0.2, dur: 1.5, label: 'the relay retry?' }],
        states: [{ at: 0.2, actor: 'voice', set: { chipN: '', chip: 'Listening' } }, { at: 1.9, actor: 'voice', set: { chipN: '', chip: 'Thinking' } }],
        shot: { lab: 'voice/island', size: [2880, 1880], crop: '2160,270,610,560', alt: 'Voice, speaking: you asked where things are on the relay retry; Codex finished the backoff and two of five relay tests pass. Mute, Interrupt, End.' },
        cap: 'The conversation beside your work, with Mute and End always there.' },
      { id: 'knows', label: 'Knows', icon: 'sessions', title: 'It knows every running session',
        say: 'Voice looks at the sessions you have going and answers from what they are doing right now: Codex finished the backoff, and two of five relay tests pass.',
        focus: ['voice', 'relay', 'review', 'modal', 'you'],
        flows: [
          { link: 'lvr', dir: 1, kind: 'probe', at: 0.2 }, { link: 'lvw', dir: 1, kind: 'probe', at: 0.4 }, { link: 'lvm', dir: 1, kind: 'probe', at: 0.6 },
          { link: 'lvr', dir: -1, kind: 'evidence', at: 1.2, dur: 1.2, label: '2 of 5 pass' },
          { link: 'lyv', dir: -1, kind: 'talk', at: 2.8, dur: 1.4, label: 'spoken answer' },
        ],
        states: [
          { at: 0.9, actor: 'relay', set: { chipN: '', chip: 'Working' } },
          { at: 0.9, actor: 'review', set: { chipN: '', chip: 'Waiting' } },
          { at: 0.9, actor: 'modal', set: { chipN: '', chip: 'Working' } },
          { at: 2.8, actor: 'voice', set: { chipN: '', chip: 'Speaking' } },
        ],
        shot: { lab: 'voice/transcript', size: [2880, 1880], crop: '1080,220,1290,640', alt: 'The Voice transcript: “Where are we on the relay retry?”, the spoken answer, Asked Codex in Relay retry with backoff, “Run the end-to-end suite on the review too.”' },
        cap: 'What you said and what it answered, kept as a transcript.' },
      { id: 'pass', label: 'Pass it on', icon: 'chat', title: 'It passes on your instruction',
        say: '“Run the relay tests again and tell me what fails.” Voice hands the instruction to the session doing that work, and tells you it did.',
        focus: ['you', 'voice', 'relay'],
        flows: [
          { link: 'lyv', dir: 1, kind: 'talk', at: 0.2, dur: 1.3, label: 'run them again' },
          { link: 'lvr', dir: 1, kind: 'job', at: 1.6, dur: 1.3, label: 'asked Codex' },
          { link: 'lvr', dir: -1, kind: 'ok', at: 3.2 },
        ],
        states: [
          { at: 0.2, actor: 'voice', set: { chipN: '', chip: 'Listening' } },
          { at: 1.6, actor: 'voice', set: { chipN: '', chip: 'Working' } },
          { at: 2.9, actor: 'relay', set: { chipN: '', chip: 'Running tests' } },
        ],
        shot: { lab: 'voice/transcript', size: [2880, 1880], crop: '1080,440,1290,320', alt: 'Asked Codex in Relay retry with backoff: “Run the relay tests again and tell me what fails.” Working.' },
        cap: 'The hand-off is in the transcript, with the session it went to.' },
      { id: 'needs', label: 'Needs you', icon: 'bell', title: 'It reads out what needs you',
        say: 'Review #2481 wants to run yarn test:e2e. Voice reads the request out; say yes or no if you let Voice decide requests, or tap its card.',
        focus: ['review', 'voice', 'you'],
        flows: [
          { link: 'lvw', dir: -1, kind: 'alert', at: 0.2, dur: 1.2, label: 'wants to run yarn test:e2e' },
          { link: 'lyv', dir: -1, kind: 'talk', at: 1.6, dur: 1.3, label: 'should I allow it?', side: -1, shift: -0.3 },
          { link: 'lyv', dir: 1, kind: 'ok', at: 3.2, label: '“yes”', shift: 0.32 },
          { link: 'lvw', dir: 1, kind: 'ok', at: 4.0 },
        ],
        states: [
          { at: 0.6, actor: 'review', set: { chipN: '', chip: 'Needs you', tone: 'need' } },
          { at: 1.6, actor: 'voice', set: { chipN: '', chip: 'Needs you', tone: 'need' } },
          { at: 3.6, actor: 'voice', set: { chipN: '', chip: 'Speaking', tone: '' } },
          { at: 4.3, actor: 'review', set: { chipN: '', chip: 'Running', tone: '' } },
        ],
        shot: { lab: 'voice/needs-you', size: [2882, 1880], crop: '2160,260,620,500', alt: 'Voice, needs you: Review #2481 on Studio wants to run yarn test:e2e. Should I allow it? Say yes or no, or tap. Yes, No, Stop.' },
        cap: 'Read aloud, with its card: say yes or no, or tap.' },
    ],
  },
  recap: 'In one breath: you talk, and Voice hears every session you have running. <span>It answers from what they are doing, passes on your next instruction, and reads out what needs you so you can answer without a screen.</span>',

  /* The practical parts */
  caps: {
    title: 'Everything Voice does',
    lede: 'Point at one to see where it lives in the diagram.',
    groups: [
      { title: 'Talking', items: [
        { t: 'Dictation', d: 'Speak into the composer and check the text before it goes.', icon: 'markdown', lights: ['you'] },
        { t: 'Voice conversations', d: 'Two-way speech with separate Mute and End, and hold to talk if you prefer.', icon: 'voice', lights: ['you', 'voice'] },
        { t: 'A session or its own agent', d: 'Talk to one session directly, or to a Voice agent that works across them.', icon: 'sessions', lights: ['voice', 'relay', 'review', 'modal'] },
        { t: 'Follows you', d: 'Move a conversation to another device and pick up the microphone there.', icon: 'phone', lights: ['you', 'voice'] },
      ] },
      { title: 'Staying in the loop', proof: { pic: { lab: 'voice/brief-me', size: [2882, 1880], crop: '1040,420,1470,960', alt: 'Brief me on Home: Needs you, Review #2481 wants to run yarn test:e2e with Yes, No, Stop, read aloud; one failed nightly release; two sessions ready.' } }, items: [
        { t: 'Brief me', d: 'Hear what needs you, what failed and what is ready, in the order it matters.', icon: 'bell', lights: ['voice', 'you'] },
        { t: 'Decide by voice', d: 'Approve or decline eligible requests out loud when you have turned on permission delegation.', icon: 'check', lights: ['you', 'voice', 'review'] },
        { t: 'Or tap the card', d: 'Every spoken request also has its card, so nothing depends on being heard right.', icon: 'pointer', lights: ['you', 'review'] },
        { t: 'Always in view', d: 'The Top bar, Island or Orb shows listening, speaking, working and needs you.', icon: 'pulse', lights: ['voice'] },
      ] },
      { title: 'Your setup', items: [
        { t: 'Speech where you want it', d: 'Local voice on your device or your own server, a hosted service, or a realtime one.', icon: 'server', lights: ['voice'] },
        { t: 'Try it first', d: 'A guided setup for the microphone and service ends in a real conversation.', icon: 'rocket', lights: ['you', 'voice'] },
        { t: 'Transcripts', d: 'Read targeted speech in the session, or standalone calls in Voice History.', icon: 'file', lights: ['voice', 'relay'] },
        { t: 'Privacy settings', d: 'Choose what is kept, per mode, in Privacy and data.', icon: 'lock', lights: ['you'] },
      ] },
    ],
  },
  works: {
    title: 'Speech from the service you pick',
    lede: 'On your device, on your own server, or a hosted realtime service.',
    center: 'voice',
    items: [{ icon: 'devices', label: 'Local voice' }, { icon: 'server', label: 'Your own server' }, { icon: 'voice', label: 'ElevenLabs Voice' }, { icon: 'cloud', label: 'OpenAI Realtime' }, { mark: 'grok', label: 'Grok Voice' }],
  },
  cta: {
    title: 'Say the next change out&nbsp;loud.',
    text: 'Install Happier, set up Voice from Home and press Try it. Your first conversation is with the sessions you already have open.',
    gather: ['you', 'voice', 'relay', 'review', 'modal'],
  },
};
