import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { DEFAULT_PUBLIC_PROFILE_POLICY_V1, mergePublicProfilePolicy } from '@happier-dev/protocol/account/publicProfile';
import { DEFAULT_PUBLIC_PROFILE_APPEARANCE_V1, PublicProfileOwnerReadV1Schema, PublicProfileOwnerRecordV1Schema, PublicProfilePublishBodyV1Schema, PublicProfileUpdateBodyV1Schema,
  type PublicProfileOwnerRecordV1 } from '@happier-dev/protocol/account/publicProfilePublication';
import { projectPublicProfileMetadata, projectPublicProfileSnapshot } from '@happier-dev/protocol/account/projectPublicProfile';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { UsageAnalyticsQueryBatchRequestSchema, UsageAnalyticsQueryResponseSchema, type UsageAnalyticsQueryBatchResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { collectUsageAnalyticsBatchDelivery, projectUsageAnalyticsBatchDelivery, repriceUsageAnalyticsResponse } from '@happier-dev/protocol/usage/usageCost';
import { USAGE_SESSION_EVIDENCE_PATH, UsageSessionEvidenceRequestSchema, UsageSessionEvidenceResponseSchema } from '@happier-dev/protocol/usage/usageSessionEvidence';
import { ScmWorkEvidenceReadResponseSchema, type ScmWorkEvidenceReadResponse } from '@happier-dev/protocol/scm';
import { buildWidgetDefinitionArtifactHeaderV1, buildWidgetSurfaceArtifactHeaderV1, buildWidgetSurfaceArtifactIdV1,
  WidgetAreaLayoutV1Schema, WidgetDefinitionV1Schema, type PublicProfileLayoutV1 } from '@happier-dev/protocol/widgets';
import { buildHomeHubArtifactIdV1 } from '@happier-dev/protocol/home/homeHubArtifactV1';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { UsageCrew, UsagePeriodSummaryBody } from '@happier-dev/plugin-ui/presentation';

import { standardCleanup } from '@/dev/testkit';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { createPlainSessionWithDisplayRecordFixture } from '@/dev/testkit/fixtures/sessionDisplayFixtures';
import { formatTokenCount } from '@/utils/format/usageNumbers';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { applyUsageSocketUpdate } from '@/sync/engine/socket/usageUpdates';
import { publishHomeAccountChangeWake } from '@/sync/runtime/orchestration/homeAccountChange';

installSettingsViewCommonModuleMocks({ storage: 'real',
  text: async () => vi.importActual<typeof import('@/text')>('@/text'),
  modal: async () => vi.importActual<typeof import('@/modal')>('@/modal'),
});
// Metro's deferred import and HTTP are runtime boundaries; the mounted Action flow stays real.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
  const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
  const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
  return { ...original, createFrontDoorActionExecute: createFrontDoorActionExecuteForVitest(original) };
});
// Radix's DOM interaction adapter is outside this native renderer; modal custody stays real.
vi.mock('@/utils/web/radixCjs', async () => {
  const { createRadixCjsModuleMock } = await import('@/dev/testkit/mocks/radixCjs');
  return createRadixCjsModuleMock();
});
// SCM RPC is the Machine transport boundary; repository admission and Action readiness stay real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', { spy: true });
const scmTransport = vi.hoisted(() => vi.fn());
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
installDisconnectedServerSocketBoundary();
// The full production executor is a collection dependency. Do not import its entire graph inside
// a test lifecycle hook; the bridge still exposes the real module and disposes with this suite.
const disposeLoader = await installRealActionExecutorModuleLoader();
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;
const machineRpcBoundary = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
const { PublicProfileEditorScreen } = await import('./PublicProfileEditorScreen');
const { PublicProfileWidgetArea } = await import('./PublicProfileWidgetArea');
const { PublicProfileEditor } = await import('./PublicProfileEditor');
const { PublicProfileReview } = await import('./PublicProfileReview');
const { useMountedActionExecution } = await import('@/components/approvals/useMountedActionExecution');
const { ModalProvider } = await import('@/modal/ModalProvider');
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { t } = await import('@/text');
afterAll(() => disposeLoader());
afterEach(async () => {
  standardCleanup();
  await connection?.dispose();
  connection = null;
  await harness.reset();
  vi.restoreAllMocks();
  scmTransport.mockReset();
});

async function openEditor(published: boolean, usage?: Readonly<{ eventCount: number;
  work?: Promise<ScmWorkEvidenceReadResponse> }>, lifecycle = false,
  publicationBeforeResponse = true, policy = DEFAULT_PUBLIC_PROFILE_POLICY_V1, initialBio?: string, secondUpdateReply?: 'lost' | 'refused', initialPeriod: ReturnType<typeof normalizeUsageQuery>['period'] = { relative: '90days' }) {
  const startMs = Date.parse('2026-10-20T00:00:00Z');
  const endMs = startMs + 86_400_000;
  const query = normalizeUsageQuery({ population: 'public_eligible_personal', period: initialPeriod,
    includeSessionEvidence: false, includeTranscriptEvidence: false, includeWorkEvidence: false,
    includeQuotaHistory: false, includeActivity: true, includeComparison: false });
  let record: PublicProfileOwnerRecordV1 | null = published ? {
    state: 'published', policy, metadata: initialBio ? { bio: initialBio } : {}, projectSelections: [], query,
    snapshot: { v: 1, computedAtMs: startMs, period: { startMs, endMs, timeZoneOffsetMinutes: 0 },
      coverage: { status: 'partial', method: 'runtime' }, fieldCoverage: {}, facts: { activeDays: 1 } },
    layout: { v: 1, items: [] }, appearance: DEFAULT_PUBLIC_PROFILE_APPEARANCE_V1,
    updatedAtMs: startMs, publishedAtMs: startMs, restriction: null,
  } : null;
  const context = { handle: 'ada', identity: { sinceMs: startMs },
    service: { displayName: 'Profile Home', publicBaseUrl: 'https://profile-editor.test' },
    urls: { page: 'https://profile-editor.test/@ada', json: 'https://profile-editor.test/@ada/json',
      badgeBase: 'https://profile-editor.test/@ada/badge', card: 'https://profile-editor.test/@ada/card.svg',
      og: 'https://profile-editor.test/@ada/og.png', report: 'mailto:operator@profile-editor.test' } };
  const serverId = await harness.addHome({ name: 'Profile editor', serverUrl: 'https://profile-editor.test',
    accountId: 'account-a', currentAccount: true });
  harness.answer(serverId, '/v1/account/profile', { body: AccountProfileSchema.parse({ id: 'account-a', username: 'ada' }) });
  for (const path of ['/v2/sessions/active', '/v2/sessions', '/v2/session-organization']) {
    harness.answer(serverId, `GET ${path}`, { select: async () => {
      const response = createEmptyAccountBootstrapHttpResponse(path);
      if (!response) throw new Error(`Missing bootstrap fixture: ${path}`);
      return { status: response.status, body: await response.json() };
    } });
  }
  harness.answer(serverId, '/v1/machines?includeRevoked=true', { body: [] });
  const home = harness.findByServerUrl('https://profile-editor.test');
  if (!home?.token) throw new Error('Expected Profile Home credential');
  connection = await restoreServerAccountForTest({ serverUrl: home.serverUrl, accountId: 'account-a',
    credentials: { token: home.token }, request: harness.request });
  await harness.setActionPolicy(serverId, 'widgets.item.remove', 'ui', 'allowed');
  if (lifecycle) await harness.setActionPolicy(serverId, 'account.public_profile.unpublish', 'ui', 'allowed');
  const { storage } = await import('@/sync/domains/state/storageStore');
  storage.setState({ settingsScope: { serverId, accountId: 'account-a' } });
  harness.answer(serverId, 'GET /v1/account/public-profile', { select: () => ({ body: PublicProfileOwnerReadV1Schema.parse(
    record ? { kind: 'ready', context, record } : { kind: 'absent', context }) }) });
  const eventCount = usage?.eventCount ?? 1;
  const fixtureAtMs = 'startMs' in initialPeriod && initialPeriod.startMs !== undefined
    ? initialPeriod.startMs + 100 : usage ? startMs + 100 : endMs;
  const rowTokens = { input: 8, output: 2, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 10 };
  const tokens = { ...rowTokens, input: eventCount * 8, output: eventCount * 2, total: eventCount * 10 };
  const accounting = repriceUsageAnalyticsResponse(UsageAnalyticsQueryResponseSchema.parse({ v: 1,
    totals: { eventCount, tokens, cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } },
    contributions: Array.from({ length: eventCount }, (_, index) => ({ id: `usage-${index + 1}`, observedAtMs: fixtureAtMs,
      sessionId: usage ? 'profile-work' : null, turnId: usage ? 'profile-turn' : null, agentId: 'codex',
      modelId: null, machineId: null, projectKey: null, workspaceId: null, source: 'runtime',
      sourceContext: { path: 'runtime', execution: 'happier' }, eventCount: 1, tokens: rowTokens,
      cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } })),
    activity: { calendarDays: [{ date: '2026-10-20', eventCount }] },
    coverage: { status: 'partial', reasons: ['incomplete_history'], missingDimensions: [], ranked: [],
      range: { startMs, endMs, complete: false }, sources: [{ source: 'runtime', path: 'runtime', status: 'available',
        eventCount, asOfMs: endMs, historyComplete: false }] } }), bundledUsageModelPriceCatalog);
  harness.answer(serverId, 'POST /v2/usage/query', { body: accounting });
  const deliveries: UsageAnalyticsQueryBatchResponse[] = [];
  const batchRequests: unknown[] = [];
  // The feature peer advertises its real contract. Delivery must follow the
  // actual negotiated request, never a fixture-forced compact projection.
  harness.answer(serverId, 'POST /v2/usage/query-batch', { select: input => {
    batchRequests.push(input);
    const request = UsageAnalyticsQueryBatchRequestSchema.parse(input);
    const delivered = collectUsageAnalyticsBatchDelivery(projectUsageAnalyticsBatchDelivery({ v: 1,
      results: request.queries.map(query => {
        const range = query.dateRange ?? { startMs, endMs };
        const includesFixture = (range.startMs === undefined || fixtureAtMs >= range.startMs)
          && (range.endMs === undefined || fixtureAtMs < range.endMs);
        // A real HTTP peer answers the requested window, including the empty
        // comparison. Its range and compact population must identify one period.
        const value = repriceUsageAnalyticsResponse({ ...accounting,
          ...(includesFixture ? {} : { totals: { eventCount: 0,
            tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } }, contributions: [], activity: { calendarDays: [] } }),
          coverage: { ...accounting.coverage!, range: { ...range, complete: false },
            sources: accounting.coverage!.sources.map(source => ({ ...source, eventCount: includesFixture ? eventCount : 0 })) },
        }, bundledUsageModelPriceCatalog);
        return { query, value };
      }),
    }, request, false));
    deliveries.push(delivered);
    return { body: delivered };
  } });
  if (usage) {
    const session = createPlainSessionWithDisplayRecordFixture({
      id: 'profile-work', createdAt: startMs, updatedAt: endMs, seq: 1, active: false, activeAt: endMs,
      metadataVersion: 1, agentStateVersion: 1,
      metadata: { path: '/profile-work', host: 'profile-host', ...(usage.work ? { machineId: 'profile-machine' } : {}) },
    });
    const turns = { v: 1, sessionId: 'profile-work', updatedAt: endMs,
      turns: [{ turnId: 'profile-turn', agentId: 'codex', status: 'completed', startedAt: startMs + 100, terminalAt: startMs + 600, updatedAt: startMs + 600 }] };
    harness.answer(serverId, 'GET /v2/sessions/profile-work', { body: { session } });
    harness.answer(serverId, 'GET /v1/sessions/profile-work/turns', { body: turns });
    // Usage now admits projected private facts through its own HTTP boundary.
    // Keep the witnessed Session/turn source; exercise the real Resource parser and admission.
    harness.answer(serverId, `POST ${USAGE_SESSION_EVIDENCE_PATH}`, { select: input => {
      const request = UsageSessionEvidenceRequestSchema.parse(input);
      const requests = request.requests.map(demand => ({ query: demand.query, sessionIds: demand.sessionIds ?? [session.id] }));
      return { body: UsageSessionEvidenceResponseSchema.parse({ requests,
        results: [...new Set(requests.flatMap(demand => demand.sessionIds))].map(sessionId => ({ sessionId,
          detail: { status: 200, body: { session } }, turns: { status: 200, body: turns } })) }) };
    } });
  }
  if (usage?.work) {
    const { storage } = await import('@/sync/domains/state/storageStore');
    storage.getState().applySessions([createSessionFixture({ id: 'profile-work', active: false, serverId, createdAt: startMs, updatedAt: endMs, activeAt: endMs,
      metadataLayoutVersion: 1, metadata: { path: '/profile-work', host: 'profile-host' },
      ownerMetadataView: { machineId: 'profile-machine', path: '/profile-work', host: 'profile-host' } })]);
    await publishMachineInventoryForTest({ serverId, accountId: 'account-a' }, [createMachineFixture({ id: 'profile-machine', activeAt: Date.now() })]);
    scmTransport.mockImplementation(async () => usage.work);
    vi.spyOn(machineRpcBoundary, 'machineRpcWithServerScope').mockImplementation(scmTransport);
  }
  const writes: unknown[] = [];
  const write = { select: (input: unknown) => {
    writes.push(input);
    if (lifecycle) {
      const body = PublicProfilePublishBodyV1Schema.parse(input);
      record = PublicProfileOwnerRecordV1Schema.parse({ ...body,
        state: 'published', updatedAtMs: Date.now(), publishedAtMs: Date.now(), restriction: null });
      if (publicationBeforeResponse) publishHomeAccountChangeWake(serverId,
        { t: 'account-change', changeKinds: ['account'], entityIds: ['public-profile'], sessionSystemRecords: [] }, 'socket');
    }
    return { body: { kind: 'updated', record } };
  } };
  harness.answer(serverId, 'POST /v1/account/public-profile/publish', write);
  harness.answer(serverId, 'PUT /v1/account/public-profile/policy', { select: input => {
    const { metadata, ...body } = PublicProfileUpdateBodyV1Schema.parse(input);
    writes.push(input);
    const updateReply = writes.length === 2 ? secondUpdateReply : undefined;
    if (updateReply === 'refused') return { body: { kind: 'unavailable', reason: 'restricted' } };
    if (!record?.policy) throw new Error('Expected published profile');
    record = PublicProfileOwnerRecordV1Schema.parse({ ...record, ...body,
      metadata: projectPublicProfileMetadata(metadata ?? record.metadata ?? {}, record.policy) });
    if (updateReply === 'lost') return { dispatchThenFail: true };
    return { body: { kind: 'updated', record } };
  } });
  harness.answer(serverId, 'DELETE /v1/account/public-profile', { select: () => {
    record = null;
    return { body: { kind: 'updated', record: null } };
  } });
  const features = createRootLayoutFeaturesResponse({ features: { account: { publicProfiles: { enabled: true } } } });
  for (const path of ['/v1/features', '/v1/features/authenticated']) harness.answer(serverId, path, { body: features });
  primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
  const { renderScreen } = await import('@/dev/testkit/render/renderScreen');
  let actionExecution: ReturnType<typeof useMountedActionExecution> | null = null;
  function ActionSession() {
    actionExecution = useMountedActionExecution({ serverId, accountId: 'account-a' });
    return null;
  }
  const contentNode = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 800 }) };
  const screen = await renderScreen(<AuthProvider initialCredentials={{ token: home.token }}>
    <ModalProvider>{lifecycle ? <ActionSession /> : null}<PublicProfileEditorScreen /></ModalProvider>
  </AuthProvider>, usage ? {
    createNodeMock: element => {
      // DOM geometry is the boundary; the real scroll/near-viewport owner
      // decides whether these placed profile blocks are currently visible.
      if (element.type === 'ScrollView') return { getInnerViewNode: () => contentNode };
      if (['totals', 'days', 'crew', 'planet'].some(id => element.props.testID === `public-profile-area.widget.${id}`))
        return { getBoundingClientRect: () => ({ left: 0, top: 100, width: 600, height: 220 }) };
      return null;
    },
  } : {});
  await vi.waitFor(() => eventCount === 0
    ? expect(screen.getTextContent()).toContain(t('publicIdentity.profile.reasons.no_eligible_personal_usage'))
    : expect(screen.findByTestId('public-profile-editor-submit')?.props.disabled).toBe(false));
  return { screen, writes, serverId, deliveries, batchRequests,
    visitorMetadata: () => record?.policy ? projectPublicProfileMetadata(record.metadata ?? {}, record.policy) : null,
    readRecord: () => record,
    editLayoutOnB: async (layout: PublicProfileLayoutV1) => {
      if (!record) throw new Error('Expected published profile');
      record = { ...record, layout };
      await act(async () => { publishHomeAccountChangeWake(serverId,
        { t: 'account-change', changeKinds: ['account'], entityIds: ['public-profile'], sessionSystemRecords: [] }, 'socket'); });
    },
    editBioOnB: async (bio: string) => {
      if (!record) throw new Error('Expected published profile');
      record = { ...record, metadata: { ...record.metadata, bio } };
      await act(async () => { publishHomeAccountChangeWake(serverId,
        { t: 'account-change', changeKinds: ['account'], entityIds: ['public-profile'], sessionSystemRecords: [] }, 'socket'); });
    },
    unpublish: async () => {
      if (!actionExecution) throw new Error('Expected mounted Action Session');
      const outcome = await actionExecution.execute('account.public_profile.unpublish', {});
      expect(outcome).toMatchObject({ ok: true, result: { kind: 'updated', record: null } });
      publishHomeAccountChangeWake(serverId, { t: 'account-change', changeKinds: ['account'],
        entityIds: ['public-profile'], sessionSystemRecords: [] }, 'socket');
    } };
}

it.each(['before response', 'after response'])('confirm Publish reads once when its publication push arrives %s', async delivery => {
  const { screen, writes, serverId } = await openEditor(false, undefined, true, delivery === 'before response');
  const reads = () => harness.requests.filter(request => request.path === '/v1/account/public-profile' && request.method === 'GET').length;
  const editor = () => screen.findAll(node => node.type === PublicProfileEditor)[0];
  try {
    await screen.pressByTestIdAsync('public-profile-editor-submit');
    await vi.waitFor(() => expect(screen.findByTestId('public-profile-review-confirm')).not.toBeNull());
    const before = reads();
    await screen.pressByTestIdAsync('public-profile-review-confirm');
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    await vi.waitFor(() => expect(editor().props.submitting).toBe(false));
    // The confirmed record settles the owner immediately, even before its push is delivered.
    expect(editor().props.status).toBe('published');
    if (delivery === 'after response') await act(async () => {
      publishHomeAccountChangeWake(serverId, { t: 'account-change', changeKinds: ['account'],
        entityIds: ['public-profile'], sessionSystemRecords: [] }, 'socket');
    });
    await vi.waitFor(() => expect(editor().props.status).toBe('published'));
    expect(screen.findByTestId('public-profile-editor-copy-link')).not.toBeNull();
    expect(reads() - before).toBe(1);
  } finally { await screen.unmount(); }
});

it.each([null, 'ada'])('asks for a username when Home has none and the cached username is %s', async cachedUsername => {
  const { screen, serverId } = await openEditor(false);
  await screen.unmount();
  const { storage } = await import('@/sync/domains/state/storageStore');
  await act(async () => { storage.setState(state => ({ profile: { ...state.profile, username: cachedUsername } })); });
  harness.answer(serverId, 'GET /v1/account/public-profile', { body: PublicProfileOwnerReadV1Schema.parse({ kind: 'absent',
    context: { handle: null, identity: { sinceMs: 1 }, service: { displayName: 'Profile Home', publicBaseUrl: 'https://profile-editor.test' }, urls: null } }) });
  const { renderScreen } = await import('@/dev/testkit/render/renderScreen');
  const token = harness.findByServerUrl('https://profile-editor.test')?.token;
  const editor = await renderScreen(<AuthProvider initialCredentials={{ token: token! }}>
    <ModalProvider><PublicProfileEditorScreen /></ModalProvider>
  </AuthProvider>);
  try {
    await vi.waitFor(() => expect(editor.findByTestId('public-profile-editor-choose-username')).not.toBeNull());
    expect(editor.findByTestId('public-profile-editor-loading')).toBeNull();
  } finally { await editor.unmount(); }
});

it('offers no Publish while it says there is no usage to share', async () => {
  const { screen } = await openEditor(false, { eventCount: 0 });
  try {
    expect(screen.findByTestId('public-profile-editor-submit')?.props.disabled).toBe(true);
  } finally { await screen.unmount(); }
});

it('publishes the same chosen Look through review and Action after another Session unpublishes', async () => {
  const { screen, writes, unpublish } = await openEditor(false, undefined, true);
  const editor = () => screen.findAll(node => node.type === PublicProfileEditor)[0];
  const review = () => screen.findAll(node => node.type === PublicProfileReview)[0];
  try {
    await screen.pressByTestIdAsync('public-profile-editor-submit');
    await vi.waitFor(() => expect(screen.findByTestId('public-profile-review-confirm')).not.toBeNull());
    const chosen = review().props.disclosure.appearance;
    expect(chosen.atmosphere).toMatchObject({ source: 'planet', planet: { intensity: 'quiet' } });
    await screen.pressByTestIdAsync('public-profile-review-confirm');
    await vi.waitFor(() => expect(editor().props.status).toBe('published'));
    await act(async () => { await unpublish(); });
    await vi.waitFor(() => expect(editor().props.status).toBe('draft'));
    await screen.pressByTestIdAsync('public-profile-editor-submit');
    await vi.waitFor(() => expect(screen.findByTestId('public-profile-review-confirm')).not.toBeNull());
    expect(review().props.disclosure.appearance).toEqual(chosen);
    await screen.pressByTestIdAsync('public-profile-review-confirm');
    await vi.waitFor(() => expect(editor().props.status).toBe('published'));
    expect(writes).toHaveLength(2);
    expect(writes[1]).toMatchObject({ appearance: chosen });
  } finally { await screen.unmount(); }
});

it('retires the publication result and moment on an acknowledged Unpublish push before another review', async () => {
  const { screen, unpublish } = await openEditor(false, undefined, true);
  const editor = () => screen.findAll(node => node.type === PublicProfileEditor)[0];
  try {
    await screen.pressByTestIdAsync('public-profile-editor-submit');
    await vi.waitFor(() => expect(screen.findByTestId('public-profile-review-confirm')).not.toBeNull());
    await screen.pressByTestIdAsync('public-profile-review-confirm');
    await vi.waitFor(() => expect(editor().props.status).toBe('published'));
    expect(screen.findByTestId('public-profile-editor-copy-link')).not.toBeNull();
    await act(async () => { await unpublish(); });
    await vi.waitFor(() => expect(editor().props.status).toBe('draft'));
    expect(editor().props.notice).toBeNull();
    expect(editor().props.noticeMoment).toBeNull();
    expect(screen.findByTestId('public-profile-editor-copy-link')).toBeNull();
    expect(screen.findByTestId('public-profile-editor-badge')).toBeNull();
  } finally { await screen.unmount(); }
});

it('keeps open owner pages quiet for Usage and settings changes, then reads once each for a publication change', async () => {
  const { screen, serverId } = await openEditor(true);
  const reads = () => harness.requests.filter(request => request.path === '/v1/account/public-profile' && request.method === 'GET').length;
  // Owner edition/context and the independent Action preview admission each read once.
  expect(reads()).toBe(2);
  const home = harness.findByServerUrl('https://profile-editor.test')!;
  const { PublicProfileSettingsScreen } = await import('./PublicProfileSettingsScreen');
  const { renderScreen } = await import('@/dev/testkit/render/renderScreen');
  const settings = await renderScreen(<AuthProvider initialCredentials={{ token: home.token! }}>
    <ModalProvider><PublicProfileSettingsScreen /></ModalProvider>
  </AuthProvider>);
  try {
    await vi.waitFor(() => expect(settings.findByTestId('settings-public-profile-status')).not.toBeNull());
    const before = reads();
    expect(before).toBe(3);
    await act(async () => {
      for (let index = 0; index < 12; index++) {
        applyUsageSocketUpdate({ type: 'usage', id: null, key: 'native', tokens: { total: index + 1 },
          cost: { total: 0 }, timestamp: index + 1 }, serverId, 'account-a');
        applyUsageSocketUpdate({ type: 'usage-sources-invalidated', machineId: 'machine', installationId: 'installation' }, serverId, 'account-a');
        publishHomeAccountChangeWake(serverId, { t: 'account-settings-changed', settingsVersion: index + 1 }, 'socket');
        publishHomeAccountChangeWake(serverId, { t: 'account-change', changeKinds: ['session', 'artifact'],
          entityIds: ['native-session', 'approval-artifact'], sessionSystemRecords: [] }, 'socket');
      }
    });
    expect(reads() - before).toBe(0);
    harness.answer(serverId, 'GET /v1/account/public-profile', { body: PublicProfileOwnerReadV1Schema.parse({
      kind: 'absent', context: { handle: 'ada', identity: {}, service: null, urls: null },
    }) });
    await act(async () => {
      publishHomeAccountChangeWake(serverId, { t: 'account-change', changeKinds: ['account'],
        entityIds: ['public-profile'], sessionSystemRecords: [] }, 'socket');
    });
    await vi.waitFor(() => expect(settings.findByTestId('settings-public-profile-invitation')).not.toBeNull());
    expect(reads() - before).toBe(2);
  } finally { await settings.unmount(); await screen.unmount(); }
});

it('settles the shared preview once the one Work read says the folder has no repository', async () => {
  const work = createDeferred<ScmWorkEvidenceReadResponse>();
  const noRepository = ScmWorkEvidenceReadResponseSchema.parse({ sessions: [{ sessionId: 'profile-work', status: 'unsupported', evidence: [], branchEvidence: [] }] });
  const { screen, deliveries } = await openEditor(false, { eventCount: 1, work: work.promise });
  const view = () => screen.findAll(node => node.type === PublicProfileEditor)[0]?.props.ownerView;
  try {
    await waitForHomeGovernance(() => expect(scmTransport).toHaveBeenCalledTimes(1));
    expect(view()).toBeNull();
    work.resolve(noRepository);
    await vi.waitFor(() => expect(view()?.snapshot.facts).toMatchObject({ tokens: 10, activeDays: 1 }));
    expect(view()?.snapshot.fieldCoverage.mergedPrs.status).toBe('unavailable');
    // Branch and pull-request evidence share this read; nothing asks the Machine again.
    expect(scmTransport.mock.calls.map(([request]) => request.method)).toEqual([RPC_METHODS.SCM_WORK_EVIDENCE_READ]);
    expect(deliveries).toHaveLength(1);
  } finally {
    work.resolve(noRepository);
    await screen.unmount();
  }
});

it('prepares the real editor and Publish review from compact facts for 32975 events on one witnessed turn', async () => {
  const eventCount = 32_975;
  const { screen, writes, deliveries, batchRequests } = await openEditor(false, { eventCount });
  try {
    const view = () => screen.findAll(node => node.type === PublicProfileEditor)[0]?.props.ownerView;
    await vi.waitFor(() => expect(view()?.snapshot.facts).toMatchObject({ tokens: eventCount * 10, activeDays: 1,
      agentTimeMs: 500, peakParallel: 1, agentMix: [{ agentId: 'codex', share: 1 }] }));
    // Native layout is an OS boundary. The real widget/frame owners need its
    // event before measured bodies mount, as on the actual editor screen.
    await act(async () => {
      for (const node of screen.findAll(node => typeof node.type === 'string' && typeof node.props.onLayout === 'function'))
        node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 800, height: 400 } } });
    });
    await vi.waitFor(() => expect(screen.findAll(node => node.type === UsagePeriodSummaryBody)[0]?.props.hero)
      .toMatchObject({ id: 'tokens', value: formatTokenCount(eventCount * 10) }));
    await vi.waitFor(() => expect(screen.findAll(node => node.type === UsageCrew)[0]?.props.model).toMatchObject([{ agentId: 'codex', share: 1 }]));
    console.info('usage-profile-1031 cold compact editor delivery', { events: eventCount, distinctTurns: 1,
      responseBytes: deliveries.map(delivered => new TextEncoder().encode(JSON.stringify(delivered)).byteLength) });
    expect(batchRequests.length).toBeGreaterThan(0);
    for (const request of batchRequests) expect(request).toMatchObject({ includeContributions: false, contributionQueries: [] });
    await screen.pressByTestIdAsync('public-profile-editor-submit');
    await vi.waitFor(async () => {
      // Publish continues after its press handler returns; flush the native
      // renderer before observing the review mounted by that continuation.
      await act(async () => {});
      expect(screen.findByTestId('public-profile-review-confirm')).not.toBeNull();
    }, { timeout: 300_000 }); // The reported regression is no review within the observed five-minute window.
    expect(writes).toEqual([]);
    expect(deliveries).toHaveLength(1);
    expect(batchRequests).toHaveLength(1);
    for (const request of batchRequests) expect(request).toMatchObject({ includeContributions: false, contributionQueries: [] });
    let populatedPeriods = 0;
    for (const delivered of deliveries) {
      expect(delivered.results).toHaveLength(1);
      for (const result of delivered.results) if ('value' in result) {
        expect(result.value).not.toHaveProperty('contributions');
        const population = result.value.summary?.publicProfileAccounting;
        expect(population).toBeDefined();
        if (population?.total.contributionCount) {
          populatedPeriods++;
          expect(population).toMatchObject({ total: { contributionCount: eventCount },
            membership: { turns: [{ sessionId: 'profile-work', turnId: 'profile-turn', executions: ['happier'] }] } });
        } else expect(population?.membership.turns).toEqual([]);
      }
      expect(delivered.contributionPages?.flatMap(page => page.rows) ?? []).toEqual([]);
    }
    expect(populatedPeriods).toBeGreaterThan(0);
    console.info('usage-profile-1031 compact editor delivery', { events: eventCount, distinctTurns: 1,
      responseBytes: deliveries.map(delivered => new TextEncoder().encode(JSON.stringify(delivered)).byteLength),
      privateSessionReads: harness.requests.filter(request => request.path === '/v2/sessions/read-batch').length });
  } finally { await screen.unmount(); }
});

it('first Publish retains its exact prepared copy after the selected page source changes during review', async () => {
  let nowMs = Date.now();
  vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
  const { screen, writes, serverId } = await openEditor(false);
  try {
    const profileCosts = () => ({
      ownerReads: harness.requests.filter(request => request.path === '/v1/account/public-profile' && request.method === 'GET').length,
      usageReads: harness.requests.filter(request => request.path.split('?')[0] === '/v2/usage/query-batch' && request.method === 'POST').length,
    });
    await waitForHomeGovernance(() => expect(profileCosts().usageReads).toBe(1));
    console.info('profile-preparation-cost', { phase: 'editor-ready', ...profileCosts() });
    await vi.waitFor(() => expect(screen.findAll(node => node.type === PublicProfileEditor)[0]?.props.ownerView?.snapshot).toBeDefined());
    // A later Home change advances shared Usage; Review keeps the preview this editor admitted.
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    nowMs += 310_000;
    await act(async () => { publishHomeAccountChange(serverId); });
    await screen.pressByTestIdAsync('public-profile-editor-submit');
    await vi.waitFor(() => expect(screen.findByTestId('public-profile-review-confirm')).not.toBeNull());
    // Publish consumes the already-admitted accounting result used by preview.
    expect(profileCosts().usageReads).toBe(1);
    console.info('profile-preparation-cost', { phase: 'publish-review', ...profileCosts() });
    expect(writes).toEqual([]);
    expect(screen.getTextContent()).toContain(t('publicIdentity.review.daily'));
    // Another editor can change the private placement while this captured public copy is reviewed.
    const area = screen.findAll(node => node.type === PublicProfileWidgetArea)[0]?.props.widgetArea;
    if (!area) throw new Error('Expected mounted widget area');
    await act(async () => {
      expect(await area.binding.port.execute({ actionId: 'widgets.item.remove', instanceId: 'totals' })).toMatchObject({ ok: true });
      await area.area.reload();
    });
    await vi.waitFor(() => {
      const current = screen.findAll(node => node.type === PublicProfileWidgetArea)[0]?.props.widgetArea;
      expect(current?.candidate?.layout.items.some((item: { id: string }) => item.id === 'totals')).toBe(false);
    });
    await screen.pressByTestIdAsync('public-profile-review-confirm');
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ layout: { items: expect.arrayContaining([expect.objectContaining({ id: 'totals' })]) } });
  } finally { await screen.unmount(); }
});

it('leaves the join date out of Preview when it is not shared, and keeps it for the owner in Edit', async () => {
  const { screen } = await openEditor(true, undefined, false, true, { ...DEFAULT_PUBLIC_PROFILE_POLICY_V1,
    fields: { ...DEFAULT_PUBLIC_PROFILE_POLICY_V1.fields, since: false } });
  try {
    const line = () => screen.findAll(node => node.type === PublicProfileEditor)[0]?.props.pageLabels.identityLine;
    expect(line()).toContain('2026');
    await screen.pressByTestIdAsync('public-profile-editor-mode:preview');
    expect(line()).toBe('Profile Home');
  } finally { await screen.unmount(); }
});

it.each([false, true])('rebases B’s bio while preserving deliberate edits on A (%s)', async editOnA => {
  const policy = { ...DEFAULT_PUBLIC_PROFILE_POLICY_V1, fields: { ...DEFAULT_PUBLIC_PROFILE_POLICY_V1.fields, bio: true } };
  const { screen, writes, visitorMetadata, editBioOnB } = await openEditor(true, undefined, false, true, policy, 'Original bio');
  try {
    await screen.pressByTestIdAsync('public-profile-editor-details');
    const bio = () => screen.findByTestId('public-profile-details-bio');
    expect(bio()?.props.value).toBe('Original bio');
    if (editOnA) await act(async () => bio()?.props.onChangeText('A’s edited bio'));
    await editBioOnB('B’s published bio');
    if (!editOnA) await vi.waitFor(() => expect(bio()?.props.value).toBe('B’s published bio'));
    else expect(bio()?.props.value).toBe('A’s edited bio');
    await screen.pressByTestIdAsync('public-profile-details-period:year');
    await vi.waitFor(() => expect(screen.findByTestId('public-profile-editor-submit')?.props.disabled).toBe(false));
    await screen.pressByTestIdAsync('public-profile-editor-submit');
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toHaveProperty('query.period.relative', 'year');
    if (!editOnA) expect(writes[0]).not.toHaveProperty('metadata');
    expect(visitorMetadata()?.bio).toBe(editOnA ? 'A’s edited bio' : 'B’s published bio');
  } finally { await screen.unmount(); }
});

it('keeps a hidden bio in Details after first Publish and Apply', async () => {
  const { screen, writes, visitorMetadata } = await openEditor(false, undefined, true);
  try {
    await screen.pressByTestIdAsync('public-profile-editor-details');
    const bio = () => screen.findByTestId('public-profile-details-bio');
    await act(async () => bio()?.props.onChangeText('A’s private bio'));
    await screen.pressByTestIdAsync('public-profile-editor-submit');
    await vi.waitFor(() => expect(screen.findByTestId('public-profile-review-confirm')).not.toBeNull());
    await screen.pressByTestIdAsync('public-profile-review-confirm');
    await vi.waitFor(() => expect(screen.findByTestId('public-profile-editor-copy-link')).not.toBeNull());
    expect(writes).toHaveLength(1);
    expect(visitorMetadata()).not.toHaveProperty('bio');
    expect(bio()?.props.value).toBe('A’s private bio');
    await screen.pressByTestIdAsync('public-profile-details-period:year');
    await vi.waitFor(() => expect(screen.findByTestId('public-profile-editor-submit')?.props.disabled).toBe(false));
    await screen.pressByTestIdAsync('public-profile-editor-submit');
    await vi.waitFor(() => expect(writes).toHaveLength(2));
    await vi.waitFor(() => expect(screen.findByTestId('public-profile-editor-undo')).not.toBeNull());
    expect(visitorMetadata()).not.toHaveProperty('bio');
    expect(bio()?.props.value).toBe('A’s private bio');
  } finally { await screen.unmount(); }
});

it('clears the outstanding Look change when Home committed the Apply before losing the reply', async () => {
  const { screen, writes, readRecord } = await openEditor(true, undefined, false, true, DEFAULT_PUBLIC_PROFILE_POLICY_V1, undefined, 'lost');
  try {
    await screen.pressByTestIdAsync('public-profile-editor-submit');
    await vi.waitFor(() => expect(screen.findByTestId('public-profile-editor-undo')).not.toBeNull());
    expect(writes).toHaveLength(1);
    expect(readRecord()?.appearance?.atmosphere.source).toBe('planet');
    await screen.pressByTestIdAsync('public-profile-editor-look');
    await screen.pressByTestIdAsync('look-source:none');
    await vi.waitFor(() => expect(screen.findByTestId('public-profile-editor-submit')?.props.disabled).toBe(false));
    const requestsBeforeApply = harness.requests.length;
    await screen.pressByTestIdAsync('public-profile-editor-submit');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('publicIdentity.profile.actionUncertain')));
    expect(writes).toHaveLength(2);
    expect(readRecord()?.appearance?.atmosphere.source).toBe('none');
    await vi.waitFor(() => expect(screen.findByTestId('public-profile-editor-submit')?.props.disabled).toBe(true));
    const profileRequests = harness.requests.slice(requestsBeforeApply).filter(request =>
      request.path === '/v1/account/public-profile' || request.path === '/v1/account/public-profile/policy');
    expect(profileRequests.map(request => request.method)).toEqual(['GET', 'PUT', 'GET']);
  } finally { await screen.unmount(); }
});

it.each(['lost', 'refused'] as const)('settles an Apply with a %s reply without offering the previous Apply’s Undo', async updateReply => {
  const { screen, writes } = await openEditor(true, undefined, false, true, DEFAULT_PUBLIC_PROFILE_POLICY_V1, undefined, updateReply);
  try {
    await screen.pressByTestIdAsync('public-profile-editor-submit');
    await vi.waitFor(() => expect(screen.findByTestId('public-profile-editor-undo')).not.toBeNull());
    expect(writes).toHaveLength(1);
    await screen.pressByTestIdAsync('public-profile-editor-details');
    await screen.pressByTestIdAsync('public-profile-details-period:year');
    await vi.waitFor(() => expect(screen.findByTestId('public-profile-editor-submit')?.props.disabled).toBe(false));
    await screen.pressByTestIdAsync('public-profile-editor-submit');
    const text = updateReply === 'lost' ? t('publicIdentity.profile.actionUncertain') : t('publicIdentity.profile.reasons.restricted');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(text));
    // Only the committed change clears the editor’s outstanding Apply.
    await vi.waitFor(() => expect(screen.findByTestId('public-profile-editor-submit')?.props.disabled)
      .toBe(updateReply === 'lost'));
    expect(writes).toHaveLength(2);
    expect(screen.findByTestId('public-profile-editor-undo')).toBeNull();
  } finally { await screen.unmount(); }
});

it('restores applied placement without submitting a private Bio edit or opening another review', async () => {
  const policy = mergePublicProfilePolicy(DEFAULT_PUBLIC_PROFILE_POLICY_V1, { fields: { bio: true } });
  const { screen, writes, visitorMetadata } = await openEditor(true, undefined, false, true, policy, 'Original bio');
  try {
    await screen.pressByTestIdAsync('public-profile-editor-submit');
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    expect(screen.findByTestId('public-profile-review')).toBeNull();
    // A transport admission precedes the acknowledged result that offers Undo.
    await vi.waitFor(() => expect(screen.findByTestId('public-profile-editor-undo')).not.toBeNull());
    await screen.pressByTestIdAsync('public-profile-editor-details');
    const bio = () => screen.findByTestId('public-profile-details-bio');
    await act(async () => bio()?.props.onChangeText('Unapplied bio edit'));
    expect(bio()?.props.value).toBe('Unapplied bio edit');

    await screen.pressByTestIdAsync('public-profile-editor-undo');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('publicIdentity.editor.undone')));
    expect(screen.findByTestId('public-profile-review')).toBeNull();
    expect(writes[1]).toMatchObject({ layout: { v: 1, items: [] } });
    expect(visitorMetadata()?.bio).toBe('Original bio');
    expect(bio()?.props.value).toBe('Unapplied bio edit');
  } finally { await screen.unmount(); }
});

it('Undo restores the absolute range replaced by Apply', async () => {
  const today = new Date().setUTCHours(0, 0, 0, 0);
  const day = 86_400_000;
  const period = { startMs: today - 7 * day, endMs: today - 2 * day };
  const { screen, writes, readRecord, serverId } = await openEditor(true, undefined, false, true, DEFAULT_PUBLIC_PROFILE_POLICY_V1, undefined, undefined, period);
  const ownerReads = () => harness.requests.filter(request => request.path === '/v1/account/public-profile' && request.method === 'GET').length;
  try {
    await screen.pressByTestIdAsync('public-profile-editor-details');
    await screen.pressByTestIdAsync('public-profile-details-period:30days');
    await vi.waitFor(() => expect(screen.findByTestId('public-profile-editor-submit')?.props.disabled).toBe(false));
    await screen.pressByTestIdAsync('public-profile-editor-submit');
    await vi.waitFor(() => expect(screen.findByTestId('public-profile-editor-undo')).not.toBeNull());
    expect(writes[0]).toHaveProperty('query.period.relative', '30days');
    await screen.pressByTestIdAsync('public-profile-editor-undo');
    await vi.waitFor(() => expect(readRecord()?.query?.period).toEqual(period));
    const readsBeforeWake = ownerReads();
    await act(async () => { publishHomeAccountChangeWake(serverId,
      { t: 'account-change', changeKinds: ['account'], entityIds: ['public-profile'], sessionSystemRecords: [] }, 'socket'); });
    await vi.waitFor(() => expect(ownerReads()).toBeGreaterThan(readsBeforeWake));
    const restored = readRecord();
    if (!restored?.snapshot || !restored.policy) throw new Error('Expected the restored public snapshot');
    expect(projectPublicProfileSnapshot(restored.snapshot, restored.policy).period).toMatchObject(period);
  } finally { await screen.unmount(); }
});

it('withdraws Undo when another device changes the layout it would restore', async () => {
  const policy = { ...DEFAULT_PUBLIC_PROFILE_POLICY_V1, fields: { ...DEFAULT_PUBLIC_PROFILE_POLICY_V1.fields, bio: true } };
  const { screen, readRecord, editBioOnB, editLayoutOnB } = await openEditor(true, undefined, false, true, policy, 'Original bio');
  try {
    await screen.pressByTestIdAsync('public-profile-editor-details');
    await vi.waitFor(() => expect(screen.findByTestId('public-profile-editor-submit')?.props.disabled).toBe(false));
    await screen.pressByTestIdAsync('public-profile-editor-submit');
    await vi.waitFor(() => expect(screen.findByTestId('public-profile-editor-undo')).not.toBeNull());
    await editBioOnB('A bio from another device');
    await vi.waitFor(() => expect(screen.findByTestId('public-profile-details-bio')?.props.value).toBe('A bio from another device'));
    expect(screen.findByTestId('public-profile-editor-undo')).not.toBeNull();
    const layout = readRecord()?.layout;
    if (!layout || layout.items.length === 0) throw new Error('Expected applied profile blocks');
    await editLayoutOnB({ ...layout, items: layout.items.slice(1) });
    await vi.waitFor(() => expect(screen.findByTestId('public-profile-editor-undo')).toBeNull());
  } finally { await screen.unmount(); }
});

it('retires an open Publish review when its captured Account changes, without dispatching it', async () => {
  const { screen, writes, serverId } = await openEditor(false);
  try {
    await screen.pressByTestIdAsync('public-profile-editor-submit');
    await vi.waitFor(() => expect(screen.findByTestId('public-profile-review-confirm')).not.toBeNull());
    await act(async () => { await harness.switchAccount(serverId, 'account-b'); });
    await vi.waitFor(() => expect(screen.findByTestId('public-profile-review-confirm')).toBeNull());
    expect(writes).toEqual([]);
  } finally { await screen.unmount(); }
});

it('keeps a readable widget in Preview when Home placements fail and explains a missing definition', async () => {
  const { screen, serverId } = await openEditor(true);
  const area = () => screen.findAll(node => node.type === PublicProfileWidgetArea)[0]?.props.widgetArea;
  const submit = () => screen.findByTestId('public-profile-editor-submit');
  try {
    const { surface } = area().area.state;
    const store = harness.artifacts(serverId);
    const seed = (id: string, rawHeader: Readonly<Record<string, unknown>>, body: unknown) =>
      store.replaceStoredRow(createPlainArtifactHttpFixture({
        id, isDecrypted: true, title: typeof rawHeader.title === 'string' ? rawHeader.title : 'Widget artifact', rawHeader, body: JSON.stringify(body),
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
      }, 'account-a'));
    const definition = WidgetDefinitionV1Schema.parse({
      v: 1, id: 'c9631a66-49b3-4f90-b042-d448cf6ff2bd', name: 'Days',
      sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' }, inputs: { fields: [] },
      inputSchema: { type: 'object', additionalProperties: false }, provenance: { source: { kind: 'authored' } },
      body: { kind: 'declarative', document: { version: 1, root: { kind: 'text', text: 'Private widget body' } } },
      publicPresentation: { kind: 'declarative', document: { version: 1,
        root: { kind: 'metric', label: 'Active days', data: { kind: 'value', value: { kind: 'public_profile' } },
          value: { path: ['snapshot', 'facts', 'activeDays'], type: 'number' } } } },
    });
    seed(definition.id, buildWidgetDefinitionArtifactHeaderV1(definition), definition);
    const homeId = buildHomeHubArtifactIdV1('account-a');
    let refusedReads = 0;
    harness.answer(serverId, `GET /v1/artifacts/${homeId}`, {
      select: () => { refusedReads++; return { status: 503, body: { error: 'unavailable' } }; },
    });
    const setWidget = async (artifactId: string) => {
      const layout = WidgetAreaLayoutV1Schema.parse({ v: 1, surface,
        items: [{ kind: 'widget', instance: { v: 1, id: 'saved-days', definition: { kind: 'artifact', artifactId }, bindings: {} } }] });
      const id = buildWidgetSurfaceArtifactIdV1(surface);
      seed(id, buildWidgetSurfaceArtifactHeaderV1(layout), layout);
      const stored = store.read(id);
      if (!stored) throw new Error('Expected seeded widget area');
      harness.answer(serverId, `GET /v1/artifacts/${id}`, { body: stored });
      await act(async () => { await area().area.reload(); });
    };
    await setWidget(definition.id);
    await vi.waitFor(() => {
      expect(area().candidate?.layout.items).toMatchObject([{ id: 'saved-days', presentation: definition.publicPresentation }]);
      expect(submit()?.props.disabled).toBe(false);
    });
    expect(refusedReads).toBeGreaterThan(0);

    await setWidget('60cb5354-e4ca-4636-8ca1-f354da6cbcef');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('publicIdentity.profile.reasons.preparation_unavailable')));
    expect(submit()?.props.disabled).toBe(true);
  } finally { await screen.unmount(); }
});

it('retains hydrated blocks with one degraded area notice after a read 503, then recovers on Retry', async () => {
  const { screen, serverId } = await openEditor(true);
  const area = () => screen.findAll(node => node.type === PublicProfileWidgetArea)[0]?.props.widgetArea;
  try {
    await vi.waitFor(() => expect(area()?.status).toBe('ready'));
    const admitted = area().area.state;
    const candidate = area().candidate;
    const path = `GET /v1/artifacts/${buildWidgetSurfaceArtifactIdV1(admitted.surface)}`;
    let refusedReads = 0;
    harness.answer(serverId, path, { select: () => { refusedReads++; return { status: 503, body: { error: 'unavailable' } }; } });
    await act(async () => { await area().area.reload(); });
    expect(refusedReads).toBeGreaterThan(0);
    expect(area().area.state).toMatchObject({ status: 'ready', readFailure: {
      reasonCode: 'widget_area_unavailable',
    } });
    expect(area().area.state.items).toBe(admitted.items);
    expect(area().candidate).toBe(candidate);
    expect(screen.findByTestId('public-profile-area.readFailed')).not.toBeNull();
    expect(screen.findByTestId('public-profile-area.unavailable')).toBeNull();
    expect(screen.findAll(node => node.type === PublicProfileEditor)[0]?.props.notice).toBeNull();
    harness.answer(serverId, path, { status: 404, body: { error: 'Artifact not found' } });
    await screen.pressByTestIdAsync('public-profile-area.retry');
    await vi.waitFor(() => expect(area()?.status).toBe('ready'));
    expect(area().area.state).not.toHaveProperty('readFailure');
    expect(area().area.state.items).toBe(admitted.items);
  } finally { await screen.unmount(); }
});

it.each(['remove', 'add', 'apply', 'reset', 'refused'] as const)('settles an immediate profile submission during widget save (%s)', async scenario => {
  const { screen, writes, serverId, readRecord } = await openEditor(scenario === 'apply', undefined, true);
  const area = () => screen.findAll(node => node.type === PublicProfileWidgetArea)[0]!.props.widgetArea;
  const editor = () => screen.findAll(node => node.type === PublicProfileEditor)[0]!;
  const card = 'public-profile-area.widget.daily';
  const review = () => screen.findAll(node => node.type === PublicProfileReview)[0];
  const store = harness.artifacts(serverId);
  const entered = createDeferred<void>();
  const release = createDeferred<void>();
  const holdSave = () => { entered.resolve(); return release.promise; };
  const add = () => area().area.write({ actionId: 'widgets.item.add', size: 'medium',
    instance: { v: 1, id: 'daily', definition: { kind: 'builtin', id: 'usage_daily' }, bindings: {} } });
  try {
    await harness.setActionPolicy(serverId, 'widgets.item.add', 'ui', 'allowed');
    if (scenario !== 'add') {
      await act(async () => { expect(await add()).toEqual({ kind: 'applied' }); });
      await vi.waitFor(() => expect(screen.findByTestId(card)).not.toBeNull());
      await vi.waitFor(() => expect(area().candidate?.layout.items.some((item: { id: string }) => item.id === 'daily')).toBe(true));
      if (scenario === 'refused') {
        const path = '/v1/artifacts/' + buildWidgetSurfaceArtifactIdV1(area().candidate!.selection.surface);
        harness.answer(serverId, 'POST ' + path, { select: async () => {
          await holdSave();
          return { status: 403, body: { error: 'artifact_access_forbidden' } };
        } });
      } else {
        store.beforeNextUpdate(holdSave);
      }
      if (scenario === 'reset') {
        await harness.setActionPolicy(serverId, 'widgets.area.layout.reset', 'ui', 'allowed');
        await screen.pressByTestIdAsync('public-profile-area.preset.reset');
        await entered.promise;
      } else {
        const { ItemRowActions } = await import('@/components/ui/lists/ItemRowActions');
        const menu = screen.findByTestId(`${card}.menu`)!.findByType(ItemRowActions).props;
        const actions = menu.openActions?.() ?? menu.actions;
        // The editor frames an unframed block as the published page does: open, with a card on offer.
        expect(actions.find((action: { id: string }) => action.id === 'frameStyle')?.title).toBe(t('widgetFrame.showFrame'));
        const remove = actions.find((action: { id: string }) => action.id === 'remove');
        await act(async () => { remove!.onPress!(); await entered.promise; });
      }
    } else {
      store.afterNextCreate(holdSave);
      await act(async () => { void add(); await entered.promise; });
    }

    expect(screen.findByTestId('public-profile-editor-submit')?.props.disabled).toBe(false);
    await screen.pressByTestIdAsync('public-profile-editor-submit');
    expect(writes).toEqual([]);
    expect(screen.findByTestId('public-profile-review-confirm')).toBeNull();
    await act(async () => { release.resolve(); });

    if (scenario === 'refused') {
      await vi.waitFor(() => expect(editor().props.noticeTone).toBe('warning'));
      expect(screen.findByTestId(card)).not.toBeNull();
      expect(screen.findByTestId('public-profile-review-confirm')).toBeNull();
      expect(readRecord()).toBeNull();
      expect(writes).toEqual([]);
      return;
    }

    const includeDaily = scenario === 'add';
    await vi.waitFor(() => expect(Boolean(screen.findByTestId(card))).toBe(includeDaily));
    if (scenario !== 'apply') {
      await vi.waitFor(() => expect(screen.findByTestId('public-profile-review-confirm')).not.toBeNull());
      expect(review()?.props.disclosure.layout.items.some((item: { id: string }) => item.id === 'daily')).toBe(includeDaily);
      await screen.pressByTestIdAsync('public-profile-review-confirm');
    }
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ layout: area().candidate!.layout });
    expect(readRecord()?.layout?.items.some(item => item.id === 'daily')).toBe(includeDaily);
    await vi.waitFor(() => expect(editor().props.noticeTone).toBe('success'));
  } finally {
    release.resolve();
    await screen.unmount();
  }
});
