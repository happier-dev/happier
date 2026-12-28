import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// The static storage graph reaches the Socket.IO transport; register its external boundary before any import.
vi.mock('socket.io-client', async (importOriginal) =>
  (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
  ).createSocketIoClientBoundary(importOriginal),
);
import {
  act,
  createRootLayoutFeaturesResponse,
  flushHookEffects,
  renderHook,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';
import { useConnectedServiceQuotaSnapshots } from '@/hooks/server/connectedServices/useConnectedServiceQuotaSnapshots';
import {
  createLegacyQuotaAuthWrapper,
  createLegacyQuotaTestHarness,
  makeQuotaSnapshot,
  plainQuotaResponse,
  resetConnectedServiceQuotaSnapshotsTestState,
} from '@/hooks/server/connectedServices/useConnectedServiceQuotaSnapshots.testkit';
import { createHomeGovernanceHarness } from '@/dev/testkit/harness/homeGovernanceHarness';
import { SessionInstrumentStrip } from '@/components/sessions/agentInput/instrumentStrip/SessionInstrumentStrip';
import { useSessionProviderUsage } from '@/components/sessions/usage/useSessionProviderUsage';
import { quotaTestProviderUsageResponse, quotaTestProviderUsageSnapshot, quotaTestResponse, quotaTestSnapshot } from '@/hooks/server/connectedServices/qualifiedConnectedAccountQuotaTestHarness';
import { writeProviderAccountUsageRecordIdToMetadata } from '@happier-dev/protocol/sessions/metadata/providerAccountUsageRefsV1';
import { buildProviderAccountUsageRecordId } from '@happier-dev/protocol/connect/account-usage-primitives';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { storage } from '@/sync/domains/state/storageStore';
import { QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { pushRuntimeFetchOverlay } from '@/utils/system/runtimeFetch';
import { SessionViewerSourceAccountScopeProvider } from '@/components/sessions/viewer/SessionViewerSourceAccountScope';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import type { Session } from '@/sync/domains/state/storageTypes';

import { Item } from '@/components/ui/lists/Item';
import { UsageGlance } from './UsageGlance';

/** A Codex Session whose launch bound the connected `openai-codex/work` profile. */
function connectedCodexSession(bound: boolean | 'native' = true, profileId = 'work'): Session {
  const session = {
    id: 'usage-glance-session',
    seq: 1,
    encryptionMode: 'plain',
    presence: 'online',
    active: true,
    metadata: {
      machineId: 'machine-1',
      host: 'host',
      flavor: 'codex',
      version: '0.0.0',
      path: '/tmp',
      homeDir: '/tmp',
      ...(bound
        ? {
            connectedServices: {
              v: 1,
              bindingsByServiceId: {
                'openai-codex': bound === 'native' ? { source: 'native' } : {
                  source: 'connected',
                  selection: 'profile',
                  profileId,
                },
              },
            },
          }
        : {}),
    },
    agentState: {},
  };
  // Test fixture: only the Session fields the usage owners read are populated.
  return session as unknown as Session;
}

describe('UsageGlance', () => {
  let boundary: Awaited<ReturnType<typeof createLegacyQuotaTestHarness>>;
  const Wrapper = createLegacyQuotaAuthWrapper(() => boundary);
  const fetchedAt = Date.now() - 5 * 60_000;

  beforeEach(async () => {
    await resetConnectedServiceQuotaSnapshotsTestState();
    boundary = await createLegacyQuotaTestHarness();
    boundary.plainRead.mockImplementation(async () =>
      plainQuotaResponse(
        makeQuotaSnapshot({
          serviceId: 'openai-codex',
          profileId: 'work',
          meterId: 'weekly',
          fetchedAt,
          staleAfterMs: 60 * 60_000,
        }),
      ),
    );
  });
  afterEach(async () => {
    standardCleanup();
    await boundary.dispose();
    vi.restoreAllMocks();
  });

  async function renderGlance(session: Session, presentation?: 'frame' | 'body') {
    const serverId = getActiveServerSnapshot().serverId;
    const screen = await renderScreen(
      <Wrapper>
        <UsageGlance
          session={session}
          sessionId={session.id}
          serverId={serverId}
          presentation={presentation}
          frameStyle="plain"
          measurementOnly={false}
          testID="usage"
        />
      </Wrapper>,
    );
    await flushHookEffects({ cycles: 12, turns: 12 });
    return screen;
  }

  it('says there is no usage yet inside a Board card, and stays away as a companion section', async () => {
    const card = await renderGlance(connectedCodexSession(false), 'body');
    expect(card.getTextContent()).toContain('session.workState.goal.noUsageYet');
    await card.unmount();

    const section = await renderGlance(connectedCodexSession(false));
    expect(section.getTextContent()).toBe('');
    await section.unmount();
  });

  it('says the quota is unavailable when the first read fails, never as if no service were connected', async () => {
    // A refused read settles at once; a 5xx is retried by the transport before it settles as failed.
    boundary.plainRead.mockImplementation(
      async () => new Response('{}', { status: 400 }),
    );
    const screen = await renderGlance(connectedCodexSession());

    const quota = screen.findByTestId('usage.quota');
    expect(quota).not.toBeNull();
    expect(screen.getTextContent()).not.toContain('%');
    expect(screen.findByTestId('usage.asOf')).toBeNull();
    // It says the read failed (the composer ring's words too) in the row's caption and offers the owner's next
    // read, never a bare trailing "Unavailable" that reads as "no quota here" (acceptance follow-up #18).
    expect(screen.findByTestId('usage.quota.reason')).not.toBeNull();
    expect(screen.findAllByType(Item).find(row => row.props.testID === 'usage.quota')?.props.detail).toBeUndefined();
    const reads = boundary.plainRead.mock.calls.length + boundary.refreshRead.mock.calls.length;
    await screen.pressByTestIdAsync('usage.quota.retry');
    await flushHookEffects({ cycles: 12, turns: 12 });
    expect(boundary.plainRead.mock.calls.length + boundary.refreshRead.mock.calls.length).toBeGreaterThan(reads);
    await screen.unmount();
  });

  it.each(['legacy', 'qualified', 'native'] as const)('shows the Session Home quota in the Companion and composer (%s)', async (transport) => {
    const homes = createHomeGovernanceHarness();
    const serverUrl = 'https://session-quota-home.test';
    const serverIdentityId = 'srv_session_quota_home';
    const accountId = 'session-quota-account';
    const focusedServerId = getActiveServerSnapshot().serverId;
    const serverId = await homes.addHome({ name: 'Session Home', serverUrl, serverIdentityId, accountId, active: false });
    expect(serverId).not.toBe(focusedServerId);
    const qualified = transport === 'qualified';
    const native = transport === 'native';
    const profileId = qualified ? 'session-work' : 'work';
    const ref = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: profileId };
    const recordKey = { providerId: 'openai-codex', accountSubjectId: 'provider-work', subjectKind: 'account', quotaScope: 'account' } as const;
    const recordId = buildProviderAccountUsageRecordId(recordKey);
    const quotaPath = native ? '/v4/connect/qualified/provider-account-usage/record'
      : qualified ? '/v4/connect/qualified/quotas' : '/v3/connect/openai-codex/profiles/work/quotas';
    const snapshot = makeQuotaSnapshot({ serviceId: 'openai-codex', profileId, meterId: 'weekly', fetchedAt });
    const meters = snapshot.meters.map(meter => ({ ...meter, used: 75 }));
    const qualifiedBody = quotaTestResponse({ ...quotaTestSnapshot, ref, fetchedAt, staleAfterMs: 60 * 60_000, meters });
    const nativeSnapshot = quotaTestProviderUsageSnapshot();
    const quotaBody = native ? quotaTestProviderUsageResponse({
      ...nativeSnapshot, recordKey, recordId, providerId: recordKey.providerId,
      meters: nativeSnapshot.meters.map(meter => ({ ...meter, used: 75, remainingPct: 25 })),
    }) : qualified ? {
      ...qualifiedBody, sourceResolution: { ...qualifiedBody.sourceResolution, recordId },
    } : await plainQuotaResponse({ ...snapshot, meters }).json();
    if (qualified) {
      storage.getState().applyProfileForScope({ serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId }, {
        ...profileDefaults, id: accountId, connectedAccountsV4: [
          QualifiedConnectedAccountProfileV4Schema.parse({
            ref, status: 'connected', authenticationModeId: 'oauth', revisionSemantics: 'revisioned',
            credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationReady: true,
            configurationRevision: null, scopes: [],
          }),
        ],
      });
    }
    homes.answer(serverId, quotaPath, transport !== 'legacy' ? { status: 200, body: quotaBody } : { status: 400, body: {} });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready',
      features: createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId },
        connectedServices: { credentialDelete: { revisionGuard: true },
          ...(transport !== 'legacy' ? { qualifiedAccounts: { protocolVersion: 4 } } : {}) },
      } }),
    } });
    const restoreFetch = pushRuntimeFetchOverlay(next => (url, init) =>
      new URL(String(url)).origin === serverUrl ? homes.request(url, init) : next(url, init));
    const connectedSession = connectedCodexSession(native ? 'native' : true, profileId);
    const session = native ? {
      ...connectedSession,
      metadata: {
        ...connectedSession.metadata!,
        ...writeProviderAccountUsageRecordIdToMetadata(null, { recordId, updatedAtMs: Date.now() }),
      },
    } : connectedSession;
    function OpenSession() {
      const { binding } = useServerCredentialAccountScopeBinding(serverId);
      const usage = useSessionProviderUsage({ session, serverId, accountLifetime: binding ?? null, agentId: 'codex', activeModelId: null });
      return binding ? <SessionViewerSourceAccountScopeProvider accountLifetime={binding}>
        <SessionInstrumentStrip serverId={serverId} sessionId={session.id}
          quota={usage.gauge ? { viewModel: usage.gauge } : null} />
        <UsageGlance session={session} sessionId={session.id} serverId={serverId}
          frameStyle="plain" measurementOnly={false} testID="usage" />
      </SessionViewerSourceAccountScopeProvider> : null;
    }
    try {
      const screen = await renderScreen(<Wrapper><OpenSession /></Wrapper>);
      await flushHookEffects({ cycles: 12, turns: 12 });
      if (transport === 'legacy') {
        expect(screen.findByTestId('usage.quota.retry')).not.toBeNull();
        homes.answer(serverId, quotaPath, { status: 200, body: quotaBody });
        await screen.pressByTestIdAsync('usage.quota.retry');
        await flushHookEffects({ cycles: 12, turns: 12 });
        expect(homes.requestsFor(quotaPath).map(({ serverId, method, token }) => ({ serverId, method, token }))).toEqual([
          { serverId, method: 'GET', token: homes.findByServerUrl(serverUrl)?.token },
          { serverId, method: 'GET', token: homes.findByServerUrl(serverUrl)?.token },
        ]);
      }
      if (transport !== 'legacy') expect(homes.requests.filter(({ path }) => path.startsWith(`${quotaPath}?`))
        .map(({ method, token }) => ({ method, token }))).toEqual([
        { method: 'GET', token: homes.findByServerUrl(serverUrl)?.token },
      ]);
      expect(screen.findAllByType(Item).find(row => row.props.testID === 'usage.quota')?.props.detail).toContain('25%');
      expect(screen.findByTestId('session-instrument-quota-ring-value')?.props.children).toContain('25%');
      expect(boundary.plainRead).not.toHaveBeenCalled();
      expect(boundary.usageRead).not.toHaveBeenCalled();
      expect(getActiveServerSnapshot().serverId).toBe(focusedServerId);
      await screen.unmount();
    } finally {
      restoreFetch();
      await homes.reset();
    }
  });

  it('draws no quota row for a Session with no connected service', async () => {
    const screen = await renderGlance(connectedCodexSession(false));
    expect(screen.findByTestId('usage.quota')).toBeNull();
    await screen.unmount();
  });

  it('shows an expired successful reading as old with its last value, time and reset', async () => {
    const snapshot = makeQuotaSnapshot({
      serviceId: 'openai-codex', profileId: 'work', meterId: 'weekly', fetchedAt, staleAfterMs: 120_000,
    });
    boundary.plainRead.mockImplementation(async () => plainQuotaResponse({
      ...snapshot, meters: snapshot.meters.map(meter => ({ ...meter, resetsAt: Date.now() + 60 * 60_000 })),
    }));
    const screen = await renderGlance(connectedCodexSession());
    const row = screen.findAllByType(Item).find(item => item.props.testID === 'usage.quota');
    expect.soft(row?.props.detail).toMatch(/60%.*reset/i);
    expect.soft(row?.props.subtitle).toMatch(/usage\.board\.plans\.paceStale.*settingsOverview\.asOf/);
    expect(screen.findByTestId('usage.quota.retry')).toBeNull();
    await screen.unmount();
  });

  it('keeps the last good value with its as-of after a failed refresh', async () => {
    const session = connectedCodexSession();
    const screen = await renderGlance(session);
    expect(screen.getTextContent()).toContain('60%');
    expect(screen.findByTestId('usage.asOf')).toBeNull();

    boundary.refreshRead.mockImplementation(
      async () => new Response('{}', { status: 400 }),
    );
    const refresher = await renderHook(
      () =>
        useConnectedServiceQuotaSnapshots([
          { serviceId: 'openai-codex', profileId: 'work' },
        ]),
      { wrapper: Wrapper },
    );
    await flushHookEffects({ cycles: 8, turns: 8 });
    await act(async () => {
      await refresher.getCurrent().refresh();
    });
    await flushHookEffects({ cycles: 12, turns: 12 });

    expect(screen.getTextContent()).toContain('60%');
    // The refresh failure sits in the row's own caption beside its as-of, with Retry; no separate tile.
    expect(screen.findByTestId('usage.quota.reason')).not.toBeNull();
    // The caption wraps rather than truncating its as-of away (acceptance 1122 #35).
    expect(screen.findAllByType(Item).find(row => row.props.testID === 'usage.quota')?.props.subtitleLines).toBe(0);
    expect(screen.findByTestId('usage.quota.retry')).not.toBeNull();
    expect(screen.findByTestId('usage.stale')).toBeNull();
    await refresher.unmount();
    await screen.unmount();
  });
});
