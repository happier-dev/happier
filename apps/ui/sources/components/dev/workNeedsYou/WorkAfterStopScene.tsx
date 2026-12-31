import * as React from 'react';
import { View } from 'react-native';

import type { SessionCrewTreeRow } from '@/components/sessions/work/projectSessionCrewTree';
import { SessionCrewStopAll } from '@/components/sessions/work/SessionCrewStopAll';
import { SessionWorkAgentsLine } from '@/components/sessions/work/SessionWorkAgentsLine';
import { describeWorkAgents } from '@/components/sessions/work/workAgentsLine';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { groupWorkByState, projectWork, type WorkReportSessionSource } from '@/components/sessions/work/workProjection';
import { readSessionWorkStatusFacts } from '@/components/work/status/sessionWorkStatusFacts';
import { createSessionFixture, createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';

import { useSeededClientSessions } from './useSeededClientSessions';

const NOW = Date.now();
const LEAD_ID = 'stopped-lead';
const HELPERS = ['checkout', 'email', 'codes'] as const;
const NO_ROWS: readonly SessionCrewTreeRow[] = [];
const noop = () => {};

function readLine(working: number, heldResults: number) {
  const projection = projectWork({
    sessionId: LEAD_ID,
    reportSessions: HELPERS.map((id, index): WorkReportSessionSource => ({
      sessionId: id, managerSessionId: LEAD_ID, title: id, agentId: 'codex', facts: [], atMs: NOW,
      statusFacts: readSessionWorkStatusFacts(createSessionListRenderableSessionFixture({
        id, active: true, activeAt: NOW, latestTurnStatus: index < working ? 'in_progress' : 'completed', latestTurnStatusObservedAt: NOW,
      }), NOW),
      stalled: false, archived: false,
    })),
    agentEntries: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
    describeAgentStatus: () => 'Running', describeProgress: ({ completed, total }) => `${completed} of ${total}`,
  });
  return { line: describeWorkAgents({ projection, leadStatus: null, silentKeys: new Set(), stopped: false, turnStopped: true, heldResults }),
    groups: groupWorkByState(projection) };
}
const MOMENTS = [readLine(3, 0), readLine(1, 0), readLine(1, 2), readLine(0, 2), readLine(0, 1)];

/** The line above the message field after a Stop of the lead (`?scene=stopped`): helpers go on, results wait, both. */
export function WorkAfterStopScene({ serverId }: Readonly<{ serverId: string }>) {
  const sessions = React.useMemo(() => [LEAD_ID, ...HELPERS].map(id => createSessionFixture({ id, serverId, active: true, activeAt: NOW })), [serverId]);
  if (!useSeededClientSessions(serverId, sessions)) return null;
  return <View style={{ gap: 24 }}>{MOMENTS.map(({ line, groups }, index) => line ? <SessionWorkAgentsLine key={index} line={line} onOpen={noop}
    onOpenItem={noop}
    stopAll={line.goesOnAfterStop ? <SessionCrewStopAll place="line" leadsCrew sessionId={LEAD_ID} serverId={serverId} title="Claude" inner={NO_ROWS}
      groups={groups} leadStatus={null} /> : undefined} /> : null)}</View>;
}

const JOB = ['Sale page', 'Email', 'Help article', 'Pictures'] as const;
type JobHelper = Readonly<{ title: string; unnamed?: true; state?: 'asks' | 'back' | 'off' }>;
function readJob(helpers: readonly JobHelper[], done: number, over: Partial<Parameters<typeof describeWorkAgents>[0]> = {}) {
  const projection = projectWork({
    sessionId: LEAD_ID,
    reportSessions: helpers.map(({ title, unnamed, state }, index): WorkReportSessionSource => {
      const id = `job-${index}`;
      const facts = readSessionWorkStatusFacts(createSessionListRenderableSessionFixture({
        id, active: state !== 'off', activeAt: NOW, latestTurnStatus: state === 'back' ? 'completed' : 'in_progress', latestTurnStatusObservedAt: NOW,
        ...(state === 'asks' ? { hasPendingUserActionRequests: true, pendingRequestObservedAt: NOW } : {}),
      }), NOW);
      return { sessionId: id, managerSessionId: LEAD_ID, title, ...(unnamed ? { unnamed } : {}), agentId: 'codex', facts: [], atMs: NOW,
        statusFacts: facts, stalled: state === 'off', archived: false };
    }),
    agentEntries: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
    describeAgentStatus: () => 'Running', describeProgress: ({ completed, total }) => `${completed} of ${total}`,
    pieceSources: helpers.map(({ title }, index) => ({ ref: { kind: 'task' as const, ownerAccountId: 'me', taskId: `job-${index}` }, title,
      classification: { state: index < done ? 'completed' as const : 'started' as const } })),
  });
  return describeWorkAgents({ projection, leadStatus: null, silentKeys: new Set(), stopped: false, ...over });
}
const named = (states: Readonly<Partial<Record<typeof JOB[number], JobHelper['state']>>> = {}): JobHelper[] => JOB.map(title => ({ title, state: states[title] }));
const JOBS = [
  readJob(named(), 0),
  readJob(named({ Email: 'asks' }), 0),
  readJob(named({ 'Help article': 'back' }), 1),
  readJob(named({ 'Help article': 'back', Pictures: 'off' }), 1),
  readJob([...named().slice(0, 3), { title: 'shop', unnamed: true }], 0),
  readJob(['The page for the spring sale with all prices', 'The email to every customer of last year', 'The help article about discounts and returns',
    'Twelve pictures for social media', 'The banner on the start page'].map((title, index) => ({ title, ...(index === 3 ? { state: 'asks' as const } : {}) })), 0),
  readJob(named(), 0, { turnStopped: true }),
];

/** The same line while a job goes on (`?scene=line`): who is on it by name, a question, one back, one off, no name, long names, after a Stop. */
export function WorkNamesScene() {
  return <View style={{ gap: 24 }}>{JOBS.map((line, index) => line ? <SessionWorkAgentsLine key={index} line={line} onOpen={noop} onOpenItem={noop}
    stopAll={line.goesOnAfterStop ? <TextLinkButton label="Stop all 4 agents" onPress={noop} /> : undefined} /> : null)}</View>;
}
