import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { DEFAULT_PUBLIC_PROFILE_APPEARANCE_V1, PublicProfileOwnerReadV1Schema } from '@happier-dev/protocol/account/publicProfilePublication';
import { DEFAULT_PUBLIC_PROFILE_POLICY_V1 } from '@happier-dev/protocol/account/publicProfile';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest, settleInitialHomeReadsForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { publishHomeAccountChangeWake } from '@/sync/runtime/orchestration/homeAccountChange';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';

installSettingsViewCommonModuleMocks({ storage: 'real',
  text: async () => vi.importActual<typeof import('@/text')>('@/text'),
  modal: async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module,
});
// Adapt Metro's deferred import boundary; mounted execution and feature decisions stay real.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
  const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
  const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
  return { ...original, createFrontDoorActionExecute: createFrontDoorActionExecuteForVitest(original) };
});
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
installDisconnectedServerSocketBoundary();
// Collection owns the full executor graph; lifecycle hooks only manage test consumers.
const disposeLoader = await installRealActionExecutorModuleLoader();
const { PublicProfileSettingsScreen } = await import('./PublicProfileSettingsScreen');
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;
afterAll(() => disposeLoader());
afterEach(async () => {
  standardCleanup();
  await connection?.dispose();
  connection = null;
  await harness.reset();
});

const context = { handle: 'leeroy', identity: {}, service: null, urls: null };
const restriction = { removedAtMs: 1_700_000_000_000, reason: 'Impersonation report' };
const unpublishedRecord = {
  state: 'draft', policy: null, metadata: null, projectSelections: [], query: null, snapshot: null,
  layout: null, appearance: null, updatedAtMs: 1_700_000_000_000, publishedAtMs: null, restriction,
};

const publishedRecord = {
  ...unpublishedRecord, state: 'published', restriction: null, policy: DEFAULT_PUBLIC_PROFILE_POLICY_V1, metadata: {},
  query: normalizeUsageQuery({ population: 'public_eligible_personal', period: { startMs: 1000, endMs: 2000 } }),
  snapshot: { v: 1, computedAtMs: 2000, period: { startMs: 1000, endMs: 2000, timeZoneOffsetMinutes: 0 },
    coverage: { status: 'unknown', method: 'unknown' }, fieldCoverage: {}, facts: {} },
  layout: { v: 1, items: [] }, appearance: DEFAULT_PUBLIC_PROFILE_APPEARANCE_V1, publishedAtMs: 1_700_000_000_000,
};

async function renderOwnerPage(restricted: boolean, options: {
  enabled?: boolean;
  record?: unknown;
  loseUnpublishReply?: boolean;
  usernameReleased?: boolean;
  onRender?: React.ProfilerOnRenderCallback;
} = {}) {
  const serverUrl = 'https://profile-restriction.test';
  const serverId = await harness.addHome({ name: 'Profile restriction', serverUrl,
    accountId: 'account-a', currentAccount: true });
  harness.answer(serverId, '/v1/account/profile', { body: AccountProfileSchema.parse({ id: 'account-a', username: 'leeroy' }) });
  for (const path of ['/v2/sessions/active', '/v2/sessions', '/v2/session-organization']) {
    harness.answer(serverId, `GET ${path}`, { select: async () => {
      const response = createEmptyAccountBootstrapHttpResponse(path);
      if (!response) throw new Error(`Missing Account bootstrap fixture: ${path}`);
      return { status: response.status, body: await response.json() };
    } });
  }
  harness.answer(serverId, '/v1/machines?includeRevoked=true', { body: [] });
  // Connecting reads what the Home offers, so it answers before the connection opens.
  const features = createRootLayoutFeaturesResponse({ features: { account: { publicProfiles: { enabled: options.enabled ?? true } } } });
  harness.answer(serverId, '/v1/features', { body: features });
  harness.answer(serverId, '/v1/features/authenticated', { body: features });
  const home = harness.findByServerUrl(serverUrl);
  if (!home?.token) throw new Error('Expected the Profile Home credential');
  connection = await restoreServerAccountForTest({ serverUrl, accountId: 'account-a',
    credentials: { token: home.token }, request: harness.request });
  await settleInitialHomeReadsForTest();
  const ownerRead = PublicProfileOwnerReadV1Schema.parse({ kind: 'ready', context,
    record: options.record ?? { ...unpublishedRecord, restriction: restricted ? restriction : null } });
  let withdrawn = false;
  harness.answer(serverId, 'GET /v1/account/public-profile', {
    select: () => ({ body: options.usernameReleased
      ? PublicProfileOwnerReadV1Schema.parse({ kind: 'absent', context: { ...context, handle: null } })
      : withdrawn ? { kind: 'absent', context } : ownerRead }),
  });
  harness.answer(serverId, 'DELETE /v1/account/public-profile', { select: () => {
    withdrawn = true;
    return options.loseUnpublishReply ? { dispatchThenFail: true } : { body: { kind: 'updated', record: null } };
  } });
  primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
  if (options.usernameReleased) {
    const { storage } = await import('@/sync/domains/state/storageStore');
    storage.setState(state => ({ profile: { ...state.profile, username: 'leeroy' } }));
  }
  const view = <PublicProfileSettingsScreen />;
  const screen = await renderScreen(options.onRender
    ? <React.Profiler id="public-profile" onRender={options.onRender}>{view}</React.Profiler>
    : view);
  await vi.waitFor(() => expect(screen.findByTestId('settings-public-profile-loading')).toBeNull());
  return screen;
}

describe('PublicProfileSettingsScreen', () => {
  it('ignores unrelated profile mutations and shows the renamed Home handle', async () => {
    const { storage } = await import('@/sync/domains/state/storageStore');
    let renders = 0;
    const screen = await renderOwnerPage(false, { record: publishedRecord, onRender: () => { renders += 1; } });
    if (!connection) throw new Error('Expected the Profile Home connection');
    const { serverId } = connection;
    expect(screen.getTextContent()).toContain(context.handle);

    // Flush the mounted profile's initial commit before measuring unrelated store writes.
    await act(async () => {});
    const rendersBefore = renders;
    for (let index = 0; index < 20; index += 1) {
      await act(async () => {
        storage.setState(state => ({
          profile: { ...state.profile, firstName: `User-${index}`, lastName: `Last-${index}` },
        }));
      });
    }
    expect(renders - rendersBefore).toBe(0);

    const handle = 'renamed-owner';
    harness.answer(serverId, 'GET /v1/account/public-profile', { body: PublicProfileOwnerReadV1Schema.parse({
      kind: 'ready', context: { ...context, handle }, record: publishedRecord,
    }) });
    await act(async () => {
      publishHomeAccountChangeWake(serverId, { t: 'account-change', changeKinds: ['account'],
        entityIds: ['self'], sessionSystemRecords: [] }, 'socket');
    });
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(handle));
    expect(screen.getTextContent()).not.toContain(context.handle);
    expect(renders - rendersBefore).toBeGreaterThanOrEqual(1);
  });

  it('offers to choose a username after Home releases the cached username', async () => {
    const screen = await renderOwnerPage(false, { usernameReleased: true });

    expect(screen.findByTestId('settings-public-profile-choose-username')).toBeTruthy();
    expect(screen.findByTestId('settings-public-profile-preview')).toBeNull();
  });

  it('tells the owner why their page was removed even after they unpublished it', async () => {
    const screen = await renderOwnerPage(true);

    expect(screen.getTextContent()).toContain(t('publicIdentity.profile.restrictedTitle'));
    expect(screen.findByTestId('settings-public-profile-restricted')).toBeTruthy();
    expect(screen.getTextContent()).toContain('Impersonation report');
    expect(screen.getTextContent()).toContain(t('publicIdentity.profile.restrictedTitle'));
  });

  it('shows no removal notice for an unrestricted draft', async () => {
    const screen = await renderOwnerPage(false);

    expect(screen.findByTestId('settings-public-profile-restricted')).toBeNull();
  });

  it('reports a lost Unpublish reply and reads the committed withdrawal without sending it again', async () => {
    const screen = await renderOwnerPage(false, { record: publishedRecord, loseUnpublishReply: true });
    await vi.waitFor(() => expect(screen.findByTestId('settings-public-profile-unpublish')?.props.disabled).toBe(false));
    await act(async () => { screen.pressByTestId('settings-public-profile-unpublish'); });
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('publicIdentity.profile.actionUncertain')));
    await vi.waitFor(() => expect(screen.findByTestId('settings-public-profile-unpublish')).toBeNull());
    expect(harness.requestsFor('/v1/account/public-profile').filter(request => request.method === 'DELETE')).toHaveLength(1);
  });

  it('withholds Resume and Edit for a paused profile while the Home has public profiles off', async () => {
    const screen = await renderOwnerPage(false, { enabled: false, record: { ...publishedRecord, state: 'paused' } });

    await vi.waitFor(() => expect(screen.findByTestId('settings-public-profile-unpublish')?.props.disabled).toBe(false));
    expect.soft(screen.findByTestId('settings-public-profile-resume')).toBeNull();
    expect(screen.findByTestId('settings-public-profile-edit')).toBeNull();
  });

  it('lets the owner remove a page that is still published after the Home turned public profiles off', async () => {
    const screen = await renderOwnerPage(false, { enabled: false, record: publishedRecord });

    await vi.waitFor(() => expect(screen.findByTestId('settings-public-profile-unpublish')?.props.disabled).toBe(false));
    expect.soft(screen.findByTestId('settings-public-profile-sync')).toBeNull();
    expect.soft(screen.findByTestId('settings-public-profile-edit')).toBeNull();
    expect(screen.findByTestId('settings-public-profile-indexing-switch')?.props.disabled).toBe(true);
    expect(screen.findByTestId('settings-public-profile-pause')?.props.disabled).toBe(false);
    await act(async () => { screen.pressByTestId('settings-public-profile-unpublish'); });

    await vi.waitFor(() => expect(harness.requestsFor('/v1/account/public-profile').filter(request => request.method === 'DELETE')).toHaveLength(1));
    // Nothing is left to withdraw, and publishing again is not offered.
    await vi.waitFor(() => expect(screen.findByTestId('settings-public-profile-unavailable')).toBeTruthy());
    expect(screen.findByTestId('settings-public-profile-preview')).toBeNull();
  });
});
