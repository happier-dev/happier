import * as React from 'react';
import { View } from 'react-native';

import type { SessionCrewTreeRow } from '@/components/sessions/work/projectSessionCrewTree';
import { SessionCrewStopAll } from '@/components/sessions/work/SessionCrewStopAll';
import { SessionWorkAgentsLine } from '@/components/sessions/work/SessionWorkAgentsLine';
import { describeWorkAgents } from '@/components/sessions/work/workAgentsLine';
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
    stopAll={line.goesOnAfterStop ? <SessionCrewStopAll place="line" leadsCrew sessionId={LEAD_ID} serverId={serverId} title="Claude" inner={NO_ROWS}
      groups={groups} leadStatus={null} /> : undefined} /> : null)}</View>;
}
