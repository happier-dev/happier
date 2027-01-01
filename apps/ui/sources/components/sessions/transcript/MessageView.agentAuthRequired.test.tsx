import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { normalizeRawMessage } from '@happier-dev/session-core/raw';
import type { Message } from '@happier-dev/session-core/messages';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import {
  createTestSessionTranscriptSource,
  renderWithSessionTranscriptSource as renderScreen,
} from '@/dev/testkit/sessionTranscriptSource';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installMessageViewCommonModuleMocks } from './messageViewTestHelpers';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

installMessageViewCommonModuleMocks({
  reactNative: async () => {
    const { createReactNativeWebMock } =
      await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { OS: 'ios' } });
  },
  router: async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { push: vi.fn() } }).module;
  },
  text: async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
  },
});

vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn() }));
vi.mock('@expo/vector-icons', async () => {
  const { createExpoVectorIconsMock } =
    await import('@/dev/testkit/mocks/icons');
  return createExpoVectorIconsMock();
});

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
await import('./MessageView');
const { upsertServerProfileOnly } = await import('@/sync/domains/server/serverRuntime');
const { setServerProfileIdentityForUrl } = await import('@/sync/domains/server/serverProfiles');

const RECOVERY = 'transcript-event-agent-auth-recovery';
const MACHINE_ID = 'machine-1';
const PROVIDER_TEXT = 'codex turn failed: The Provider endpoint requires a credential. Add a Saved Secret to the Provider connection.';

/** The persisted shape the host failure projector commits, read back through the real reducer. */
function projectFailure(source: SessionRuntimeIssueV1['source'], overrides: Partial<SessionRuntimeIssueV1> = {}): Message {
  const normalized = normalizeRawMessage('failure', 'failure', 1_000, {
    role: 'agent',
    content: { type: 'acp', agentId: 'codex', data: { type: 'message', message: PROVIDER_TEXT } },
    meta: { source: 'runtime', runtimeIssueV1: {
      v: 1, scope: 'primary_session', status: 'failed', code: 'provider_endpoint_auth_required', source,
      occurredAt: 1_000, agentId: 'codex', sanitizedPreview: PROVIDER_TEXT,
      ...overrides,
    } },
  }, { seq: 1 });
  return reducer(createReducer(), [normalized!]).messages[0]!;
}

async function renderRow(message: Message, options: Readonly<{ machineKnown: boolean; navigate: ((href: string) => void) | null }>) {
  const { MessageView } = await import('./MessageView');
  const home = await upsertServerProfileOnly({ serverUrl: 'https://home.agent-auth.test', name: 'Home' });
  const identified = await setServerProfileIdentityForUrl(home.serverUrl, 'srv_agent_auth');
  const serverId = identified?.id ?? home.id;
  const source = createTestSessionTranscriptSource({
    sessionId: 's1',
    serverId,
    messages: [message],
    metadata: options.machineKnown ? { machineId: MACHINE_ID } as never : null,
    interaction: { canSendMessages: true, canApprovePermissions: true },
    navigate: options.navigate,
  });
  return renderScreen(<MessageView message={message} metadata={null} sessionId="s1" serverId={serverId} />, source);
}

describe('MessageView native Agent sign-in requirement row', () => {
  afterEach(() => standardCleanup());

  it('shows the sign-in guidance, never the Provider secret copy, and opens the Agent on its machine', async () => {
    const navigate = vi.fn();
    const screen = await renderRow(projectFailure('auth_error'), { machineKnown: true, navigate });
    const text = screen.getTextContent();
    expect(text).toContain('session.agentAuthRequired.title');
    expect(text).not.toContain('Saved Secret');
    await act(async () => { screen.pressByTestId(RECOVERY); });
    expect(navigate).toHaveBeenCalledExactlyOnceWith(
      `/(app)/settings/agents/codex?machineId=${MACHINE_ID}&serverIdentityId=srv_agent_auth`,
    );
  });

  it('keeps a Provider endpoint credential row on its own text with no sign-in action', async () => {
    const screen = await renderRow(projectFailure('agent_session_error'), { machineKnown: true, navigate: vi.fn() });
    expect(screen.getTextContent()).toContain('session.providerEndpointFailure.authRequired');
    expect(screen.getTextContent()).not.toContain('session.agentAuthRequired');
    expect(screen.findByTestId(RECOVERY)).toBeNull();
  });

  it.each(['provider_account_identity_unavailable', 'workspace_incompatible', 'credential_family_mismatch', 'live_hot_auth_failed'] as const)(
    'opens existing Agent sign-in recovery for startup refusal %s', async reason => {
      const navigate = vi.fn();
      const screen = await renderRow(projectFailure('auth_error', {
        code: 'codex_refresh_free_auth_unsupported',
        failureCause: { phase: 'authentication', failureReason: 'authentication_required', reason },
      }), { machineKnown: true, navigate });
      expect(screen.getTextContent()).toContain('session.agentAuthRequired.title');
      expect(screen.getTextContent()).not.toContain('Saved Secret');
      await act(async () => { screen.pressByTestId(RECOVERY); });
      expect(navigate).toHaveBeenCalledExactlyOnceWith(
        `/(app)/settings/agents/codex?machineId=${MACHINE_ID}&serverIdentityId=srv_agent_auth`,
      );
    },
  );

  it.each([
    ['refresh_bridge_unavailable', 'codex_refresh_bridge_unavailable'],
    ['experimental_api_unavailable', 'codex_experimental_api_unavailable'],
  ] as const)('shows the dependency recovery for %s without Agent sign-in', async (reason, key) => {
    const screen = await renderRow(projectFailure('dependency_failure', {
      code: 'codex_refresh_free_auth_unsupported',
      failureCause: { phase: 'authentication', failureReason: 'unclassified_provider_error', reason },
    }), { machineKnown: true, navigate: vi.fn() });
    expect(screen.getTextContent()).toContain(`session.startFailure.cause.${key}`);
    expect(screen.findByTestId(RECOVERY)).toBeNull();
  });

  it('signs in the connected account a failed turn ran on, once, and stops asking when it is signed in', async () => {
    const { MessageView } = await import('./MessageView');
    const { Modal } = await import('@/modal');
    const { createSessionAccessFixture, createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    const { QualifiedConnectedAccountProfileV4Schema } = await import('@happier-dev/protocol/connect/qualified-connected-account-projections');
    const { projectSessionRuntimeIssueForRecipientV1 } = await import('@happier-dev/protocol/sessions/control/runtimeIssueMetadataV1');
    const { storage } = await import('@/sync/domains/state/storage');
    const RECONNECT = 'transcript-event-reconnect-account';
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const issue: SessionRuntimeIssueV1 = {
      v: 1, scope: 'primary_session', status: 'failed', code: 'provider_endpoint_auth_required', source: 'auth_error',
      occurredAt: 1_000, agentId: 'codex', sanitizedPreview: PROVIDER_TEXT,
      usageLimit: { v: 1, resetAtMs: null, retryAfterMs: null, quotaScope: 'account', recoverability: 'manual',
        connectedService: { serviceId: 'happier.agent.codex/openai-codex', groupId: 'pool', profileId: 'work' } },
    };
    // The computer withholds the account from the transcript row; only the Session's Turn names it.
    const message = projectFailure('auth_error', projectSessionRuntimeIssueForRecipientV1(issue, false)!);
    const accountId = 'signed-out-owner';
    const home = await restoreServerAccountForTest({ serverUrl: 'https://signed-out-account.test', serverIdentityId: 'srv_signed_out', accountId });
    const show = vi.spyOn(Modal, 'show').mockReturnValue('connect-sheet');
    try {
      storage.getState().activateProfileScope({ serverId: home.serverId, accountId });
      const setStatus = (status: 'needs_reauth' | 'connected') => storage.getState().applyProfile({ ...storage.getState().profile, id: accountId,
        connectedAccountsV4: [QualifiedConnectedAccountProfileV4Schema.parse({
          ref: { service, accountId: 'work' }, status, authenticationModeId: 'oauth', displayName: 'Work login',
          revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationReady: true, configurationRevision: null,
        })] });
      setStatus('needs_reauth');
      const session = createSessionFixture({ id: 'signed-out', serverId: home.serverId, access: createSessionAccessFixture() });
      storage.getState().applySessions([session]);
      const failed = { turnId: 'refused', status: 'failed' as const, startedAt: 500, updatedAt: 1_000, lastRuntimeIssue: issue };
      const source = { ...createTestSessionTranscriptSource({ sessionId: session.id, serverId: home.serverId, messages: [message],
        metadata: { machineId: MACHINE_ID } as never, navigate: vi.fn() }), useSessionTurns: () => [failed] };
      const row = <MessageView message={message} metadata={null} sessionId={session.id} serverId={home.serverId} />;
      const screen = await renderScreen(row, source);
      expect(screen.findByTestId(RECOVERY)).toBeNull();
      expect(screen.getTextContent()).toContain('Work login');
      await screen.pressByTestIdAsync(RECONNECT);
      expect(show).toHaveBeenCalledWith(expect.objectContaining({ props: expect.objectContaining({
        request: expect.objectContaining({ intent: 'reconnect', account: { service, accountId: 'work' } }),
      }) }));
      await act(async () => setStatus('connected'));
      expect(screen.findByTestId(RECONNECT)).toBeNull();
      expect(screen.findByTestId(RECOVERY)).toBeNull();
      await screen.unmount();

      setStatus('needs_reauth');
      // Older failures leave the one sign-in to the latest; before the Turn is known nothing wrong is offered.
      for (const turns of [[failed, { turnId: 'later', status: 'completed' as const, startedAt: 2_000, updatedAt: 3_000 }], null]) {
        const other = await renderScreen(row, { ...source, useSessionTurns: () => turns });
        expect(other.findByTestId(RECONNECT)).toBeNull();
        expect(other.findByTestId(RECOVERY)).toBeNull();
        await other.unmount();
      }
    } finally {
      show.mockRestore();
      await home.dispose();
    }
  });

  it('offers no action where the transcript cannot navigate or does not know the machine', async () => {
    expect((await renderRow(projectFailure('auth_error'), { machineKnown: true, navigate: null })).findByTestId(RECOVERY)).toBeNull();
    expect((await renderRow(projectFailure('auth_error'), { machineKnown: false, navigate: vi.fn() })).findByTestId(RECOVERY)).toBeNull();
  });
});
