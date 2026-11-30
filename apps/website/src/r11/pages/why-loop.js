// The line of work on /why (#loop): its stops, read by the markup (pages/html/why.ts, the shared step rail) and the walk
// (pages/why.js). `gate`: the walk stops there and waits for the reader's Approve until they turn the stop off.
export const LOOP_STOPS = [
  { id: 'discuss', t: 'Discuss', icon: 'chat', say: 'Talk an idea through with your team and your agents until it is worth building.', cap: 'discussion.hero-phone', crop: 'phone', alt: 'A discussion between people and agents, on a phone.' },
  { id: 'build', t: 'Build', icon: 'agent', say: 'Agents build it, and hand parts of the work to each other as they go.', cap: 'delegated-work.hero', alt: 'A session delegating work to subagents.' },
  { id: 'commit', t: 'Commit and PR', icon: 'branch', gate: true, say: 'Review the diff, leave notes, commit and follow the pull request.', cap: 'review.detail', alt: 'A session reviewing a pull request diff.' },
  { id: 'share', t: 'Share', icon: 'team', say: 'Share the live session and choose who can view, steer or approve.', cap: 'session-share.hero', crop: '318,222,2244,760', alt: 'Who has access to a session: owner, can steer, can view.' },
  { id: 'deploy', t: 'Deploy', icon: 'rocket', gate: true, say: 'Ship it, then see what is live, what is deploying and what needs you.', cap: 'deployments.hero', alt: 'All deployments across projects.' },
  { id: 'triage', t: 'Triage', icon: 'bell', say: 'Issues from GitHub, Sentry and PostHog become sessions with the context attached, ready for you when you are.', slot: 'triage', marks: true },
  { id: 'fix', t: 'Diagnose and fix', icon: 'pulse', say: 'A workflow prepares the fix, reviews it and ships a preview. You choose how much of that happens without you.', cap: 'workflow-run.hero', alt: 'A workflow run with prepare, review and deploy steps.' },
];
/** The stop the walk starts on: Build, one step before the first stop that waits. */
export const LOOP_START = 1;
