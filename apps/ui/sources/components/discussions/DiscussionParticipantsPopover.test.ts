import { beforeAll, describe, expect, it, vi } from 'vitest';
import { t } from '@/text';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { createMachineFixture, createSessionFixture, renderScreen } from '@/dev/testkit';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { storage } from '@/sync/domains/state/storageStore';
import { setScreenSharingPrivacyActive } from '@/desktop/capture/useNativeRecordingActive';
import { SelectionList, type SelectionListProps } from '@/components/ui/selectionList';
import { discussionTestAgentIdentity, discussionTestCrewId, serveDiscussionCrewHome } from '@/dev/testkit/harness/discussionCrewHomeFixture';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { SessionAgentCatalogIdentityIcon } from '@/components/sessions/presentation/SessionAgentCatalogIdentityIcon';
import { DiscussionParticipantsListResponseV1Schema } from '@happier-dev/protocol/discussions/participants';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';

import {
  DiscussionAgentsPanel,
  DiscussionParticipantsPanel,
  DiscussionParticipantsPopover,
  DiscussionRosterFaces,
  resolveDiscussionOwnerTransferAvatar,
  formatDiscussionRosterLine,
  summarizeDiscussionRoster,
} from './DiscussionParticipantsPopover';

beforeAll(loadSyncSingletonForTests);

describe('resolveDiscussionOwnerTransferAvatar', () => {
  it('does not retain the Account-specific face for a former transfer candidate', () => {
    expect(resolveDiscussionOwnerTransferAvatar({
      v: 1,
      serverId: 'server-1',
      accountId: 'former-account',
      accessibility: 'former',
      profile: {
        name: 'Retained Name',
        username: 'retained',
        firstName: 'Retained',
        lastName: 'Name',
        avatarUrl: 'https://example.test/retained.png',
      },
    }, 'former-account', { serverId: 'server-1', accountId: 'viewer' })).toEqual({
      id: 'former-member',
      imageUrl: null,
    });
  });
});

it('says the Team reads a Discussion only when the Team itself was invited', () => {
  const teamReads = (principal: PrincipalRefV1) => summarizeDiscussionRoster(DiscussionParticipantsListResponseV1Schema.parse({
    discussionId: 'thread', ownerAccountId: 'owner', access: 'owner', participants: [],
    grants: [{ principal, accessLevel: 'view', createdByAccountId: 'owner', createdAt: 1, display: { name: null } }],
  }), 'owner').inherited;
  expect(teamReads({ kind: 'team', teamId: 'team' })).toBe(true);
  expect(teamReads({ kind: 'group', teamId: 'team', groupId: 'group' })).toBe(false);
});

it('says "Just you" only to the person who is alone in the Discussion', () => {
  const roster = DiscussionParticipantsListResponseV1Schema.parse({
    discussionId: 'thread', ownerAccountId: 'owner', access: 'view', participants: [],
    grants: [{ principal: { kind: 'team', teamId: 'team' }, accessLevel: 'view', createdByAccountId: 'owner', createdAt: 1, display: { name: null } }],
  });
  expect(formatDiscussionRosterLine(summarizeDiscussionRoster(roster, 'owner'))).toBe(t('session.collaboration.discussion.participants.people', { count: 1 }));
  expect(formatDiscussionRosterLine(summarizeDiscussionRoster(roster, 'reader'))).toBe(t('session.collaboration.pane.followersPeople', { count: 1 }));
});

it.each(['session', 'shared model'])('makes the private participant Agent mark neutral in an open Discussion roster (%s)', async (kind) => {
  const previous = storage.getState();
  const session = createSessionFixture({ id: 'private-agent', serverId: 'roster-home', metadata: { name: 'Private reviewer', path: '/secret', flavor: 'codex', host: 'tester.local' } });
  storage.setState({ sessions: { [session.id]: session } });
  const roster = DiscussionParticipantsListResponseV1Schema.parse({ discussionId: 'thread', ownerAccountId: 'viewer', access: 'owner', grants: [],
    participants: [kind === 'session'
      ? { participant: { kind: 'session', sessionId: session.id }, answerPolicy: 'when_addressed', createdAt: 1 }
      : { participant: { kind: 'model', participantSlotId: 'slot' }, sessionId: session.id, answerPolicy: 'when_addressed', createdAt: 1,
        display: { agentIdentity: { pluginId: 'happier.agent.codex', localId: 'codex' }, modelId: 'secret-model' } }] });
  const screen = await renderScreen(React.createElement(DiscussionRosterFaces, { roster, serverId: 'roster-home', accountActors: new Map(), viewerAccountId: 'viewer', accessibilityLabel: 'People' }));
  const accountLifetime = { scope: { serverId: 'roster-home', accountId: 'viewer' }, isCurrent: () => true, onRetire: () => ({ dispose: () => undefined }) };
  const agents = await renderScreen(React.createElement(InjectedAuthProvider, { credentials: null,
    children: React.createElement(DiscussionAgentsPanel, { accountLifetime, serverId: 'roster-home', roster, management: null, canManage: false }) }));
  try {
    expect(screen.findAllByType(SessionAgentCatalogIdentityIcon)).toHaveLength(1);
    await act(async () => {
      storage.getState().applySettingsLocal({ sessionListHiddenTagIdsWhileRecording: { 'roster-home': ['private'] } });
      storage.getState().setSessionTagAssignmentsOptimistic('roster-home', session.id, ['private']);
      setScreenSharingPrivacyActive(true);
    });
    expect(screen.findAllByType(SessionAgentCatalogIdentityIcon)).toHaveLength(0);
    expect(agents.findAllByType(SessionAgentCatalogIdentityIcon)).toHaveLength(0);
    expect(agents.getTextContent()).not.toMatch(/secret-model|codex|Private reviewer/i);
    expect(storage.getState().sessions[session.id]).toBe(session);
    await act(async () => setScreenSharingPrivacyActive(false));
    expect(screen.findAllByType(SessionAgentCatalogIdentityIcon)).toHaveLength(1);
  } finally { await screen.unmount(); await agents.unmount(); setScreenSharingPrivacyActive(false); storage.setState(previous); }
});

it('keeps the People panel idle on agent title and Machine updates while the header and Agents stay current', async () => {
  const previous = storage.getState();
  const scope = { serverId: 'roster-cost-home', accountId: 'viewer' };
  const accountLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose: () => undefined }) };
  const sessionId = 'reviewer-session';
  const machine = createMachineFixture({ id: 'roster-machine' });
  const publishMachine = (displayName: string, version: number) => storage.getState().applyMachines([
    { ...machine, seq: version, metadataVersion: version, metadata: { ...machine.metadata!, displayName } },
  ], false, { sourceServerId: scope.serverId, sourceAccountId: scope.accountId });
  const publishTitle = (name: string) => {
    const session = createSessionFixture({ id: sessionId, serverId: scope.serverId,
      metadata: { name, path: '/review', flavor: 'codex', host: 'tester.local' } });
    storage.setState(state => ({ sessions: { ...state.sessions, [sessionId]: session } }));
  };
  const roster = DiscussionParticipantsListResponseV1Schema.parse({
    discussionId: 'roster-cost-thread', ownerAccountId: 'owner', access: 'view',
    grants: [{ principal: { kind: 'account', accountId: 'colleague' }, accessLevel: 'view',
      createdByAccountId: 'owner', createdAt: 1, display: { name: 'Discussion colleague' } }],
    participants: [
      { participant: { kind: 'session', sessionId }, answerPolicy: 'when_addressed', createdAt: 1 },
      { participant: { kind: 'model', participantSlotId: 'reserved-reviewer' }, sessionId: null,
        launch: { executionTarget: { serverId: scope.serverId, machineId: machine.id },
          directory: { kind: 'path', path: '/review' },
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
          configuration: { mode: { value: null, updatedAtMs: 1 }, model: { value: null, updatedAtMs: 1 },
            permissionIntent: { value: 'read-only', updatedAtMs: 1 }, options: {} } },
        answerPolicy: 'when_addressed', createdAt: 1 },
    ],
  });
  const props = { scope, accountLifetime, discussionId: roster.discussionId, discussionTitle: 'Roster review',
    serverId: scope.serverId, viewerAccountId: scope.accountId, roster, accountActors: new Map(),
    presentAccountIds: new Set<string>(), resolveAccountLabel: () => null };
  let peopleCommits = 0;
  const people = React.createElement(React.Profiler, { id: 'People', onRender: () => { peopleCommits += 1; } },
    React.createElement(DiscussionParticipantsPanel, props));
  const header = React.createElement(DiscussionParticipantsPopover, props);
  const agents = React.createElement(DiscussionAgentsPanel, { accountLifetime, serverId: scope.serverId, roster,
    management: null, canManage: false });
  const view = (panel: React.ReactElement) => React.createElement(InjectedAuthProvider, {
    credentials: null, children: React.createElement(React.Fragment, null, header, panel),
  });
  storage.setState({ profileScope: scope });
  publishTitle('Initial reviewer');
  publishMachine('Original workbench', 1);
  const screen = await renderScreen(view(people));
  const expectTextIn = (testID: string, text: string) => {
    const matches = screen.findByTestId(testID)?.findAll(node => node.children.some(child =>
      typeof child === 'string' && child.includes(text)));
    expect(matches?.length ?? 0, `${testID} displays ${text}`).toBeGreaterThan(0);
  };
  try {
    expectTextIn('discussion-participants-tab', 'Discussion colleague');
    expect(screen.findByTestId('discussion-agent-participant-0')).toBeNull();
    await screen.pressByTestIdAsync('discussion-participants-toggle');
    expectTextIn('discussion-participants-panel', 'Initial reviewer');
    expectTextIn('discussion-participants-panel', 'Original workbench');

    const baseline = peopleCommits;
    await act(async () => { publishTitle('Renamed reviewer'); });
    const titleCommits = peopleCommits - baseline;
    expectTextIn('discussion-participants-panel', 'Renamed reviewer');
    await act(async () => { publishMachine('Renamed workbench', 2); });
    const machineCommits = peopleCommits - baseline - titleCommits;
    expectTextIn('discussion-participants-panel', 'Renamed workbench');
    expectTextIn('discussion-participants-tab', 'Discussion colleague');

    await screen.update(view(agents));
    expectTextIn('discussion-agents-tab', 'Renamed reviewer');
    expectTextIn('discussion-agents-tab', 'Renamed workbench');
    await act(async () => { publishTitle('Current reviewer'); });
    expectTextIn('discussion-agents-tab', 'Current reviewer');
    expectTextIn('discussion-participants-panel', 'Current reviewer');
    expect({ titleCommits, machineCommits }).toEqual({ titleCommits: 0, machineCommits: 0 });
  } finally {
    await screen.unmount();
    storage.setState(previous);
  }
});

it.each([
  { viewer: 'inviter', shared: false, sections: [[`crew:${discussionTestCrewId}`, ['model:build-slot', 'model:assist-slot']], ['started', ['model:other-slot']]] },
  { viewer: 'peer', shared: true, sections: [['started', ['model:build-slot', 'model:assist-slot', 'model:other-slot']]] },
])('places Crew members in the correct roster section for the $viewer', async ({ viewer, shared, sections }) => {
  const { accountLifetime } = await serveDiscussionCrewHome(viewer);
  const scope = accountLifetime.scope;
  const roster = DiscussionParticipantsListResponseV1Schema.parse({
    discussionId: 'crew-discussion', ownerAccountId: 'inviter', access: shared ? 'view' : 'owner', grants: [],
    participants: [
      ...[{ rowId: 'build', name: 'Builder' }, { rowId: 'assist', name: 'Assistant' }].map(({ rowId, name }) => {
        const display = { name, agentIdentity: discussionTestAgentIdentity };
        return {
          participant: { kind: 'model', participantSlotId: `${rowId}-slot` }, sessionId: null,
          answerPolicy: 'when_addressed', createdAt: 1,
          ...(shared ? { display } : { launch: { kind: 'crew_member', crewId: discussionTestCrewId, crewRowId: rowId, display } }),
        };
      }),
      { participant: { kind: 'model', participantSlotId: 'other-slot' }, sessionId: null,
        answerPolicy: 'when_addressed', createdAt: 2, display: { name: 'Other agent', agentIdentity: discussionTestAgentIdentity } },
    ],
  });
  const screen = await renderScreen(React.createElement(InjectedAuthProvider, { credentials: null,
    children: React.createElement(DiscussionParticipantsPopover, {
      scope, accountLifetime, discussionId: roster.discussionId, discussionTitle: 'Crew review',
      serverId: scope.serverId, viewerAccountId: scope.accountId, roster, accountActors: new Map(),
      presentAccountIds: new Set<string>(), resolveAccountLabel: () => null,
    }),
  }));
  try {
    await screen.pressByTestIdAsync('discussion-participants-toggle');
    await vi.waitFor(() => {
      const modelSections = screen.findAllByType(SelectionList).flatMap(node => {
        const { rootStep } = node.props as SelectionListProps;
        return rootStep.sections.flatMap(section => {
          if (section.kind !== 'static') return [];
          const modelIds = section.options.filter(option => option.id.startsWith('model:')).map(option => option.id);
          return modelIds.length > 0 ? [[section.id, modelIds]] : [];
        });
      });
      expect(modelSections).toEqual(sections);
    });
  } finally { await screen.unmount(); }
});
