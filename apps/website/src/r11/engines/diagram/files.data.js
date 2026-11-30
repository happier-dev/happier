// Files and the editor, as a living diagram (R10-ROLLOUT-2). Research: lanes/features-d-hands-on.md § 7 Files and the editor.
// Truth notes: browse and search the workspace filtered to what changed; edit on desktop or phone with drafts and a choice when
// the agent edits the same file; keep or discard changes; review changed files in one scroll; stage files or hunks, commit, switch
// branches and open a pull request where configured. Catalogue page: a small board, no story, no chooser. Lab screens (files
// FB1, ED1, ED2, ED1p; app-surfaces git A at 2x) are in assets/lab/files, logged in assets/lab/MANIFEST.md.
export default {
  kind: 'catalogue',
  title: 'Fix the line yourself. Commit without leaving the&nbsp;chat.',
  lede: 'Open the files your agent changed, fix them yourself on your phone or at the desk, and review, stage and commit the result without leaving the session.',
  docs: 'https://docs.happier.dev/code/files-and-editor',

  /* Act 1 · understand it */
  model: {
    title: 'From the agent’s change to your commit',
    note: 'Five steps, about twenty-five seconds. Pick one to see it.',
    disc: '0.3,0.97,1.3',
    narrow: { w: 360, h: 440 },
    actors: {
      agent: { fig: 'mark:claude', size: 64, sizeN: 40, at: [160, 130], atN: [56, 84], label: 'Claude Code', sub: 'edited 4 files', subN: '4 files' },
      you: { fig: 'person:you@happier', size: 66, sizeN: 40, at: [160, 460], atN: [56, 344], label: 'You', sub: 'phone or desk', subN: 'phone or desk' },
      file: { fig: 'icon:file', size: 76, sizeN: 46, at: [480, 300], atN: [184, 214], label: 'SettingsModal.tsx', labelN: 'SettingsModal', sub: '+4 −2 by Claude', subN: '+4 −2' },
      git: { fig: 'icon:branch', size: 56, sizeN: 34, at: [800, 440], atN: [306, 336], label: 'Git', sub: 'v0.3 · 3 staged', subN: '3 staged', from: 4 },
      pr: { fig: 'mark:github', size: 52, sizeN: 32, at: [840, 140], atN: [306, 84], label: 'Pull request', labelN: 'PR', sub: 'opened from the session', subN: 'opened', from: 4 },
    },
    links: {
      laf: { a: 'agent', b: 'file', bend: 0.05 },
      lyf: { a: 'you', b: 'file', bend: -0.05 },
      lay: { a: 'agent', b: 'you', bend: 0.12, bendN: 0.16 },
      lfg: { a: 'file', b: 'git', bend: 0.05 },
      lgp: { a: 'git', b: 'pr', bend: 0.08 },
    },
    steps: [
      { id: 'open', label: 'Open', icon: 'file', title: 'Straight from the chat to the file',
        say: 'Claude edited four files and names them in its reply. Tap one, or filter the workspace to what changed, and the real file opens beside the conversation.',
        focus: ['agent', 'file', 'you'],
        flows: [
          { link: 'laf', dir: 1, kind: 'fix', at: 0.2, dur: 1.3, label: '+4 −2' },
          { link: 'lay', dir: 1, kind: 'talk', at: 1.4, label: 'Edited SettingsModal.tsx', side: -1 },
          { link: 'lyf', dir: 1, kind: 'probe', at: 2.6, label: 'tap' },
        ],
        states: [{ at: 1.2, actor: 'file', set: { chipN: '', chip: 'Changed' } }],
        shot: { lab: 'files/files-tree', size: [2880, 1880], crop: '2100,90,690,900', alt: 'Files: happier on MacBook Pro, 4 changed, the tree open at settings/modal with SettingsModal.tsx selected and the new files marked A.' },
        cap: 'Files, filtered to what changed, beside the chat.' },
      { id: 'edit', label: 'Edit', icon: 'markdown', title: 'Fix it yourself',
        say: 'The view turns into an editor where you are. Change the line, keep a draft as you type, and save, at the desk or on your phone.',
        focus: ['you', 'file'],
        flows: [
          { link: 'lyf', dir: 1, kind: 'fix', at: 0.2, dur: 1.4, label: 'your edit' },
          { link: 'lyf', dir: -1, kind: 'ok', at: 2.2, label: 'saved' },
        ],
        states: [
          { at: 0.3, actor: 'file', set: { chipN: '', chip: 'Editing' } },
          { at: 2.4, actor: 'file', set: { chipN: '', chip: 'Saved' } },
        ],
        shot: { lab: 'files/editor', size: [2880, 1880], crop: '1580,90,1200,1000', alt: 'SettingsModal.tsx in the editor: Editing, Done, modified +4 −2 by Claude 2m, the caret on line 23.' },
        cap: 'View becomes Edit without moving a line.' },
      { id: 'both', label: 'Both edit', icon: 'agent', title: 'When Claude edits the same file',
        say: 'Claude keeps working while you type. If it changes the file you have open, your edits are kept and you choose: compare, use yours, or use Claude’s.',
        focus: ['agent', 'file', 'you'],
        flows: [
          { link: 'laf', dir: 1, kind: 'fix', at: 0.2, dur: 1.2, label: 'another change' },
          { link: 'lyf', dir: -1, kind: 'talk', at: 1.6, label: 'Use mine?', side: -1, shift: -0.3 },
          { link: 'lyf', dir: 1, kind: 'ok', at: 3.0, label: 'yours', shift: -0.05 },
        ],
        states: [
          { at: 1.2, actor: 'file', set: { chip: 'Claude changed this file', chipN: 'Changed again' } },
          { at: 3.4, actor: 'file', set: { chip: 'Yours kept', chipN: 'Yours' } },
        ],
        shot: { lab: 'files/conflict', size: [2880, 1880], crop: '1580,90,1200,700', alt: 'Claude changed this file. Your edits are kept: Compare, Use mine, Use Claude’s, over the unsaved file.' },
        cap: 'Nothing is lost: your edits wait while you decide.' },
      { id: 'review', label: 'Review', icon: 'review', title: 'Review every change in one scroll',
        say: 'Read all the changed files together, keep or discard each of Claude’s changes, and leave a note on the exact line you want done differently.',
        focus: ['file', 'you', 'agent'],
        flows: [
          { link: 'lyf', dir: -1, kind: 'evidence', at: 0.2, dur: 1.3, label: 'every change' },
          { link: 'lay', dir: -1, kind: 'talk', at: 1.8, dur: 1.3, label: 'two line notes', side: -1 },
          { link: 'laf', dir: 1, kind: 'fix', at: 3.3 },
        ],
        states: [
          { at: 0.2, actor: 'file', set: { chipN: '', chip: 'In review' } },
          { at: 3.0, actor: 'agent', set: { chipN: '', chip: 'On it' } },
        ],
        shot: { phone: 'review.detail-phone', alt: 'Review on a phone: SessionMobileHeader.tsx, +5 −1, with two line notes drafted for the agent.' },
        cap: 'Review on a phone: the change, and your notes on its lines.' },
      { id: 'ship', label: 'Commit', icon: 'branch', title: 'Stage, commit, open the pull request',
        say: 'Stage the files that are ready and leave the rest, commit with a message, and open the pull request from the session’s repository.',
        focus: ['file', 'git', 'pr', 'you'],
        flows: [
          { link: 'lfg', dir: 1, kind: 'job', at: 0.2, dur: 1.3, label: 'stage 3 files' },
          { link: 'lgp', dir: 1, kind: 'copy', at: 1.8, dur: 1.3, label: 'pull request' },
          { link: 'lgp', dir: -1, kind: 'ok', at: 3.3 },
        ],
        states: [
          { at: 0, actor: 'agent', set: { chipN: '', chip: '' } },
          { at: 0.2, actor: 'file', set: { chipN: '', chip: 'Staged' } },
          { at: 1.4, actor: 'git', set: { chipN: '', chip: 'Committed' } },
          { at: 3.3, actor: 'pr', set: { chipN: '', chip: 'Open', tone: 'ok' } },
        ],
        shot: { lab: 'files/git', size: [2880, 2520], crop: '2100,90,690,760', alt: 'Git on v0.3: changed in this session, SettingsModal.tsx, its test and useSettingsRouteKey.ts staged, settings.tsx left out, Push 2.' },
        cap: 'Stage what is ready; leave the rest for later.' },
    ],
  },
  recap: 'In one breath: the conversation leads to the real file. <span>Fix it yourself, keep your edits when the agent changes it too, then review, commit and open the pull request in the same session.</span>',

  /* The practical parts */
  caps: {
    title: 'Everything in Files',
    lede: 'Point at one to see where it lives in the diagram.',
    groups: [
      { title: 'Find and read', items: [
        { t: 'Browse and search', d: 'The whole workspace, filtered to what changed when you want.', icon: 'folder', lights: ['file'] },
        { t: 'Every format', d: 'Code, Markdown, images, PDF, video and audio, each in its own view.', icon: 'image', lights: ['file'] },
        { t: 'Upload and download', d: 'Move files between your device and the machine.', icon: 'devices', lights: ['you', 'file'] },
        { t: 'Code navigation', d: 'An outline, diagnostics and go to definition where the workspace supports them.', icon: 'search', lights: ['file'] },
      ] },
      { title: 'Edit', proof: { pic: { lab: 'files/conflict', size: [2880, 1880], crop: '1580,90,1200,400', alt: 'Claude changed this file. Your edits are kept: Compare, Use mine, Use Claude’s.' } }, items: [
        { t: 'Edit anywhere', d: 'Desktop or phone, with drafts that wait for you.', icon: 'markdown', lights: ['you', 'file'] },
        { t: 'When the agent edits too', d: 'Your edits are kept, and you choose what stays.', icon: 'agent', lights: ['agent', 'file', 'you'] },
        { t: 'Keep or discard', d: 'Per change, with undo, and live tracking of the agent’s edits.', icon: 'check', lights: ['agent', 'file'] },
        { t: 'Ask about a line', d: 'Select lines and ask the agent about exactly those.', icon: 'chat', lights: ['you', 'agent'] },
      ] },
      { title: 'Review and ship', items: [
        { t: 'Review in one scroll', d: 'Every changed file together, any one open for editing.', icon: 'review', lights: ['file', 'you'] },
        { t: 'Stage files or hunks', d: 'Commit exactly what is ready and leave the rest.', icon: 'branch', lights: ['file', 'git'] },
        { t: 'Branches', d: 'Switch branches from the session’s repository.', icon: 'branch', lights: ['git'] },
        { t: 'Open a pull request', d: 'Publish and open the pull request where it is configured.', icon: 'rocket', lights: ['git', 'pr'] },
      ] },
    ],
  },
  works: {
    title: 'Opens every kind of file',
    lede: 'Each format in its own view, and the repository it belongs to.',
    center: 'file',
    items: [{ icon: 'markdown', label: 'Markdown' }, { icon: 'image', label: 'Images and SVG' }, { icon: 'file', label: 'PDF' }, { icon: 'clock', label: 'Video and audio' }, { icon: 'branch', label: 'Git' }, { mark: 'github', label: 'GitHub' }],
  },
  cta: {
    title: 'Fix the last line&nbsp;yourself.',
    text: 'Install Happier, open the next file your agent changes and make the edit, on your phone or at the desk. Commit when it is right.',
    gather: ['agent', 'file', 'you', 'git', 'pr'],
  },
};
