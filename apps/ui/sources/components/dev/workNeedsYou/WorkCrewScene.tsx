import * as React from 'react';
import { snapshotSessionRolesAtSpawnV1, type SessionCrewRowV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import { SessionWorkProgress } from '@/components/sessions/work/SessionWorkProgress';
import { SessionWorkSourcesProvider, type SessionWorkSources } from '@/components/sessions/work/sessionWorkSources';
import type { WorkPieceSource } from '@/components/sessions/work/workPieces';
import { projectSessionCrewTree } from '@/components/sessions/work/projectSessionCrewTree';
import { SessionCrewTree } from '@/components/sessions/work/SessionCrewTree';
import { groupWorkByState, projectWork, type WorkProjection, type WorkReportSessionSource } from '@/components/sessions/work/workProjection';
import { readSessionWorkStatusFacts } from '@/components/work/status/sessionWorkStatusFacts';
import { createSessionFixture, createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';

import { useSeededClientSessions } from './useSeededClientSessions';

const NOW = Date.now();
const LEAD_ID = 'crew-lead';
const noop = () => {};

const MEMBERS = [
  { id: 'planner', label: 'Planner', job: 'Split the release into steps and owners', agentId: 'claude', needsYou: false },
  { id: 'builder', label: 'Builder', job: 'Fix blockers and bump package versions', agentId: 'codex', needsYou: false },
  { id: 'writer', label: 'Writer', job: 'Draft the release notes and the changelog', agentId: 'claude', needsYou: true },
] as const;
const ROWS: SessionCrewRowV1[] = MEMBERS.map(({ id, label, job }) => ({ rowId: id, as: 'session', label, job }));
const ROLES = snapshotSessionRolesAtSpawnV1({ roles: {}, crew: { rows: ROWS,
  source: { kind: 'crew', crewId: 'release', crewName: 'Release crew', revision: { headerVersion: 1, bodyVersion: 1 } } } });

/** Each member's saved Tasks: done, under way, not begun; the Builder's second half is held back. */
const PIECES = MEMBERS.flatMap((member, at) => ['completed', 'completed', 'started', 'unstarted', 'unstarted'].slice(at === 2 ? 1 : 0).map((state, index): WorkPieceSource => ({
  ref: { kind: 'task', ownerAccountId: 'me', taskId: `${member.id}-${index}` }, title: `${member.label} ${index + 1}`, href: '/tasks',
  classification: { state: state as WorkPieceSource['classification']['state'] }, workerKeys: [`session:${member.id}`],
  ...(member.id === 'builder' && state === 'unstarted' ? { pause: 'held' as const, pauseReason: 'Until Sam has read it' } : {}),
})));

const project = (pieceSources: readonly WorkPieceSource[]) => projectWork({
  sessionId: LEAD_ID,
  reportSessions: MEMBERS.map((member): WorkReportSessionSource => ({
    sessionId: member.id, managerSessionId: LEAD_ID, title: member.label, agentId: member.agentId, facts: [], atMs: NOW,
    statusFacts: readSessionWorkStatusFacts(createSessionListRenderableSessionFixture({
      id: member.id, active: true, activeAt: NOW,
      ...(member.needsYou
        ? { latestTurnStatus: undefined, updatedAt: NOW, hasPendingPermissionRequests: true, pendingRequestObservedAt: NOW }
        : { latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: NOW }),
    }), NOW),
    stalled: false, archived: false,
  })),
  agentEntries: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
  describeAgentStatus: () => 'Running',
  describeProgress: ({ completed, total }) => `${completed} of ${total}`,
  pieceSources,
});
const PLAIN = project([]);
const WITH_PIECES = project(PIECES);
const GROUPS = groupWorkByState(PLAIN);
const readSources = (projection: WorkProjection) => ({ sessionId: LEAD_ID, projection, agentActivity: { subagents: [] } }) as unknown as SessionWorkSources;
const SOURCES = { plain: readSources(PLAIN), pieces: readSources(WITH_PIECES) };
const TREE = projectSessionCrewTree({ rows: ROWS, groups: GROUPS,
  rowIdByItemKey: new Map(MEMBERS.map(({ id }) => [`session:${id}`, id])) });

/**
 * A Crew at work in the Agents list with its one stop (`?scene=crew`), and with saved Tasks (`&pieces=1`). `guest` may stop only two members, not the lead
 * or the Builder. Its Sessions exist only here, so a confirmed stop reaches no computer and shows what couldn't be stopped.
 */
export function WorkCrewScene({ serverId, guest, pieces }: Readonly<{ serverId: string; guest: boolean; pieces: boolean }>) {
  const sessions = React.useMemo(() => [LEAD_ID, ...MEMBERS.map(({ id }) => id)].map(id => createSessionFixture({
    id, serverId, active: true, activeAt: NOW,
    ...(guest && (id === LEAD_ID || id === 'builder') ? { access: createSessionFixture({ accessLevel: 'edit' }).access } : {}),
  })), [guest, serverId]);
  if (!useSeededClientSessions(serverId, sessions)) return null;
  const sources = SOURCES[pieces ? 'pieces' : 'plain'];
  return <SessionWorkSourcesProvider value={sources}>
    <SessionWorkProgress projection={sources.projection!} crew rowKeys={null} />
    <SessionCrewTree inner={TREE.roots} groups={GROUPS} roles={ROLES} title="Ship 3.0" sessionId={LEAD_ID} serverId={serverId}
    presented={false} reportsRead leadAgentId="claude" leadStatus={GROUPS.working[0]?.status}
    onOpenItem={noop} onPressWaiting={noop} readRun={() => null} renderArchivedAction={() => null} />
  </SessionWorkSourcesProvider>;
}
