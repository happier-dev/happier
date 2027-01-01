import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { useUnistyles } from 'react-native-unistyles';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { newSessionBackgroundLaunches } from '@/components/sessions/new/modules/newSessionBackgroundLaunches';
import { resolveSessionStartFailureNotice } from '@/components/sessions/startFailure/sessionStartFailureNotice';
import { storage } from '@/sync/domains/state/storage';
import { applyTeamCredentialResourceCatalog, resetTeamsSnapshotsForTests } from '@/sync/store/teams/teamsSnapshots';
import { teamCredentialCatalogEntryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { t } from '@/text';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
const { Modal } = await import('@/modal');

import { useNewSessionBackgroundLaunchStatus } from './useNewSessionBackgroundLaunchStatus';

const initialState = storage.getState();
const issue = {
  v: 1 as const,
  scope: 'primary_session' as const,
  status: 'failed' as const,
  code: 'agent_isolation_unavailable',
  source: 'dependency_failure' as const,
  occurredAt: 1,
};
const actions = { openSession: () => {}, openDraft: () => {} };

describe('useNewSessionBackgroundLaunchStatus', () => {
  afterEach(() => {
    standardCleanup();
    newSessionBackgroundLaunches.resetForTests();
    actionOperationStore.reset();
    storage.setState(initialState, true);
    resetTeamsSnapshotsForTests();
  });

  it('offers to open a launch waiting for approval on its own Home', async () => {
    const serverId = 'home-b';
    const sessionId = 's1';
    const href = buildScopedSessionRouteHref({ serverId, sessionId });
    storage.setState({ profileScope: { serverId: 'home-a', accountId: 'account-a' } });
    newSessionBackgroundLaunches.begin();
    newSessionBackgroundLaunches.presented(href);
    const openSession = vi.fn();
    const hook = await renderHook(() => useNewSessionBackgroundLaunchStatus({ ...actions, openSession }));
    expect(hook.getCurrent()?.text).toBe(t('sessionDrafts.startingInBackground'));

    act(() => {
      actionOperationStore.mergeSnapshots({ serverId, snapshots: [{
        version: 1, operationId: 'background-start', revision: 1, actionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
        state: 'running', scope: { accountId: 'account-b', machineId: 'computer-b' },
        title: 'Create session', createdAt: 1, startedAt: 2, cancellation: 'supported',
        domainRef: { kind: 'projectCommand', purpose: 'setup', serverId, machineId: 'computer-b',
          workspaceRefId: 'checkout', cwd: '/repo', destinationSessionId: sessionId },
        setupReview: { kind: 'pendingApproval', code: 'project_setup_consent_required',
          reviewedEffectDigest: 'reviewed', reviewedEffect: {} },
      }] });
    });
    expect(hook.getCurrent()?.text).toBe(t('approvals.waitingForYou'));
    act(() => { hook.getCurrent()?.action?.onPress(); });
    expect(openSession).toHaveBeenCalledWith(href);
  });

  it('recovers the retained draft when a presented Session later fails to start', async () => {
    storage.setState({
      sessions: {
        ...storage.getState().sessions,
        s1: createSessionFixture({
          id: 's1',
          active: false,
          lastRuntimeIssue: issue,
        }),
      },
    });
    newSessionBackgroundLaunches.begin();
    newSessionBackgroundLaunches.presented('/session/s1');
    const failureMessage = resolveSessionStartFailureNotice({ issue, sessionActive: false })!.message;
    newSessionBackgroundLaunches.failed(
      failureMessage,
      'draft-1',
      '/session/s1',
    );

    const openDraft = vi.fn();
    const openSession = vi.fn();
    const hook = await renderHook(() =>
      useNewSessionBackgroundLaunchStatus({ openDraft, openSession }),
    );
    const status = hook.getCurrent();
    expect(status?.text).toBe(
      resolveSessionStartFailureNotice({ issue, sessionActive: false })
        ?.message,
    );
    expect(status?.action?.testID).toBe('new-session-started-open-draft');
    act(() => { status?.action?.onPress(); });
    expect(openDraft).toHaveBeenCalledWith('draft-1');
    expect(openSession).not.toHaveBeenCalled();
  });

  it.each([
    ['the person who shares the model', 'resource-1', 'Ada\u2019s computer couldn\u2019t open this shared model right now. Try again, or ask Ada.'],
    ['nobody by name while that is unknown', 'resource-2',
      'The computer of the person who shares this model couldn\u2019t open it right now. Try again, or ask them.'],
  ])('names %s when their computer could not open it', async (_case, resourceId, text) => {
    const scope = { serverId: 'home-1', accountId: 'member-1' };
    applyTeamCredentialResourceCatalog({ scope, address: { serverId: scope.serverId, teamId: 'team-1' }, observedAt: 1,
      resources: [{ ...teamCredentialCatalogEntryFixture({ id: 'resource-1', displayName: 'Shared model' }), sourceOwnerDisplayName: 'Ada' }] });
    storage.setState({
      settingsScope: scope,
      sessions: { ...storage.getState().sessions, s1: createSessionFixture({ id: 's1', active: false,
        lastRuntimeIssue: { ...issue, code: 'provider_endpoint_unavailable', source: 'agent_session_error' },
        acceptedTeamCredentialBinding: { v: 1, slot: { kind: 'provider_model' }, resourceId, teamId: 'team-1',
          expectedResourceRevision: 1, deliveryMode: 'brokered' } }) },
    });
    newSessionBackgroundLaunches.started('/session/s1');
    const hook = await renderHook(() => useNewSessionBackgroundLaunchStatus(actions));
    expect(hook.getCurrent()).toMatchObject({ text: t('session.startFailure.title'), reason: text });
  });

  it('recovers the launch-owned draft when its first-message projection settles failed', async () => {
    const openDraft = vi.fn();
    const openSession = vi.fn();
    storage.getState().upsertPendingMessage('s1', {
      id: 'first-turn', localId: 'first-turn', createdAt: 1, updatedAt: 1,
      source: 'local_outbound', text: 'Keep this prompt', rawRecord: {},
      pendingLaunch: { state: 'failed', message: 'All accounts are used up.', draftId: 'original-draft' },
    });
    newSessionBackgroundLaunches.presented('/session/s1');
    const hook = await renderHook(() => useNewSessionBackgroundLaunchStatus({ openDraft, openSession }));
    expect(hook.getCurrent()).toMatchObject({ text: t('session.startFailure.title'), reason: 'All accounts are used up.' });
    expect(hook.getCurrent()?.action?.testID).toBe('new-session-started-open-draft');
    act(() => { hook.getCurrent()?.action?.onPress(); });
    expect(openDraft).toHaveBeenCalledWith('original-draft');
    expect(openSession).not.toHaveBeenCalled();
  });

  it.each([
    { pendingLaunch: { state: 'failed', message: 'Not allowed.', draftId: null } as const, text: 'newSession.initialInputRejectedTitle' as const },
    { pendingLaunch: { state: 'unresolved' } as const, text: 'newSession.initialInputNotConfirmedTitle' as const },
  ])('says the Session started without its first message ($pendingLaunch.state) and opens it', async ({ pendingLaunch, text }) => {
    const openSession = vi.fn();
    storage.getState().upsertPendingMessage('s1', {
      id: 'first-turn', localId: 'first-turn', createdAt: 1, updatedAt: 1,
      source: 'local_outbound', sendState: 'failed', text: 'Keep this prompt', rawRecord: {}, pendingLaunch,
    });
    newSessionBackgroundLaunches.started('/session/s1');
    const hook = await renderHook(() => useNewSessionBackgroundLaunchStatus({ ...actions, openSession }));
    expect(hook.getCurrent()?.text).toBe(t(text));
    // Red says it failed; an unconfirmed message only needs a look.
    const { state } = (await renderHook(() => useUnistyles())).getCurrent().theme.colors;
    expect(hook.getCurrent()?.dotColor).toBe(pendingLaunch.state === 'failed' ? state.danger.foreground : state.attention.foreground);
    act(() => { hook.getCurrent()?.action?.onPress(); });
    expect(openSession).toHaveBeenCalledWith('/session/s1');
  });

  it('still reports a launch that failed before any Session existed, with the way back to its draft', async () => {
    newSessionBackgroundLaunches.begin();
    newSessionBackgroundLaunches.failed(
      'No machine selected.',
      'draft-1',
      null,
    );
    const hook = await renderHook(() =>
      useNewSessionBackgroundLaunchStatus(actions),
    );
    expect(hook.getCurrent()).toMatchObject({
      text: 'No machine selected.',
      action: { testID: 'new-session-started-open-draft' },
    });
  });

  it('leads with what failed, keeps the Agent\'s output under it and opens all of it', async () => {
    const title = t('session.startFailure.title');
    const message = `Agent startup failed. x Error\n  ${'No transport. '.repeat(40)}`;
    newSessionBackgroundLaunches.failed(message, 'draft-1', null, undefined, title);
    const hook = await renderHook(() => useNewSessionBackgroundLaunchStatus(actions));
    const status = hook.getCurrent();
    expect(status).toMatchObject({ text: title, action: { testID: 'new-session-started-open-draft' } });
    expect(status?.reason).toContain('x Error No transport.');
    act(() => { status?.secondaryAction?.onPress(); });
    expect(Modal.alert).toHaveBeenCalledWith(title, message);
  });

  it('keeps the presented Session reachable when a failed launch has no retained draft', async () => {
    const openSession = vi.fn();
    newSessionBackgroundLaunches.failed('Could not start.', null, '/session/s1');
    const hook = await renderHook(() => useNewSessionBackgroundLaunchStatus({ ...actions, openSession }));
    expect(hook.getCurrent()?.action?.testID).toBe('new-session-docked-open');
    hook.getCurrent()?.action?.onPress();
    expect(openSession).toHaveBeenCalledWith('/session/s1');
  });
});
