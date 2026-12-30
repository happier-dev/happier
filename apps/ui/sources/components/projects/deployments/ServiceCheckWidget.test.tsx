import { afterEach, expect, it, vi } from 'vitest';
import * as React from 'react';

import { WidgetPresentationProvider } from '@happier-dev/plugin-ui';
import { getWidgetSizeFootprintV1 } from '@happier-dev/protocol/widgets';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import {
  createProviderSettingsAccountHarness,
  createProviderSettingsHarness,
  installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import {
  createKeyFlowFixture,
  createServiceCheckRowFixture,
} from '@/dev/testkit/fixtures/serviceCheckRowFixtures';
import {
  WidgetFrameBodyCaptionContext,
  WidgetFrameBodyIdentityContext,
  WidgetFrameBodyMetaContext,
  type WidgetFrameBodyIdentity,
} from '@/components/widgets/frame/widgetFrameBodyCaption';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

// The real sync owner under the canonical Account/RPC boundary; the rows are the managed inventory's own shape.
const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();
const { AllChecksWidgetView, ServiceCheckWidgetBody, ServiceCheckWidgetView } =
  await import('./ServiceCheckWidget');
const { formatServiceCheckLatency, SERVICE_CHECK_ROW_BARS, serviceCheckListFacts } =
  await import('./serviceCheckPresentation');
const { buildServiceCheckHref } = await import('./deploymentNavigation');
const { WidgetFrameBodyRowsContext } = await import('@/components/widgets/frame/widgetFrameBody');
const { storage } = await import('@/sync/domains/state/storage');
const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');

afterEach(async () => {
  standardCleanup();
  await account.reset();
  rpc.reset();
});

const NOW = Date.UTC(2026, 10, 18, 18, 0, 0);
const checkout = createKeyFlowFixture('Checkout', {
  limitMs: 800,
  routes: ['GET /api/cart', 'POST /checkout'],
});
const assist = createKeyFlowFixture('Assist', {
  limitMs: 4000,
  routes: ['POST /api/assist/summarize'],
});

/** What the body lends its frame (title, source line, state), as the shared widget frame receives it. */
function framed(children: React.ReactNode) {
  const lent: {
    identity: WidgetFrameBodyIdentity | null;
    caption: string | null;
    meta: React.ReactNode;
  } = { identity: null, caption: null, meta: null };
  const element = (
    <WidgetFrameBodyIdentityContext.Provider
      value={(identity) => {
        lent.identity = identity;
      }}
    >
      <WidgetFrameBodyCaptionContext.Provider
        value={(caption) => {
          lent.caption = caption;
        }}
      >
        <WidgetFrameBodyMetaContext.Provider
          value={(meta) => {
            lent.meta = meta;
          }}
        >
          {children}
        </WidgetFrameBodyMetaContext.Provider>
      </WidgetFrameBodyCaptionContext.Provider>
    </WidgetFrameBodyIdentityContext.Provider>
  );
  return { element, lent };
}

it('draws a failing Key flow as its measured value against its limit, with its recent runs, and names it in the frame', async () => {
  const row = createServiceCheckRowFixture({
    key: 'checkout',
    keyFlow: checkout,
    state: 'failing',
    failingValue: 1420,
    nowMs: NOW,
  });
  const { element, lent } = framed(
    <ServiceCheckWidgetView
      row={row}
      environmentName="Production"
      testID="w"
    />,
  );
  const screen = await renderScreen(element);
  // A figure keeps its number and unit together (a no-break space), as the shared metric draws it.
  const text = screen.getTextContent().replace(/\u00a0/g, ' ');
  expect(text).toContain(formatServiceCheckLatency(1420));
  expect(text).toContain(formatServiceCheckLatency(800));
  expect(text).toContain('p95');
  expect(screen.findByTestId('w.readings')).not.toBeNull();
  expect(lent.identity?.title).toBe('Checkout');
  expect(lent.caption).toBe('Key flow · Production');
  const meta = await renderScreen(<>{lent.meta}</>);
  expect(meta.getTextContent()).toBe('Failing');
});

it('leads one Check with the card summary: its value, what it measures and the toned limit line, then a pending summary while read', async () => {
  const { WidgetSummary } = await import('@/components/widgets/frame/WidgetSummary');
  const { ServiceCheckWidgetLoading } = await import('./ServiceCheckWidget');
  const row = createServiceCheckRowFixture({ key: 'checkout', keyFlow: checkout, state: 'failing', failingValue: 1420, nowMs: NOW });
  const screen = await renderScreen(framed(<ServiceCheckWidgetView row={row} environmentName="Production" testID="w" />).element);
  const summary = screen.findAllByType(WidgetSummary)[0]?.props;
  expect(summary).toMatchObject({ figure: formatServiceCheckLatency(1420), hairline: false, tone: 'warning' });
  expect(summary?.unit).toEqual(expect.any(String));
  expect(summary?.sentence).toContain('p95');
  const loading = await renderScreen(<ServiceCheckWidgetLoading testID="l" />);
  expect(loading.findAllByType(WidgetSummary)[0]?.props).toMatchObject({ pending: true, hairline: false });
  expect(loading.findByTestId('l.readings')).not.toBeNull();
});

it('shows a pinned check’s runs as history while paused or offline', async () => {
  const { act } = await import('@/dev/testkit');
  const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
  const { WidgetSummary } = await import('@/components/widgets/frame/WidgetSummary');
  const { ServiceCheckBars } = await import('./ServiceCheckBars');
  const { ReadingDots } = await import('@happier-dev/plugin-ui/presentation');
  const { formatShortRelativeTime } = await import('@/utils/time/formatShortRelativeTime');
  const now = Date.now();
  const observer = createMachineFixture({ id: 'collector', active: true, activeAt: now, presenceProtocolVersion: 1, storageMode: 'plain' });
  const scope = await account.restore({ machines: [observer] });
  const row = { ...createServiceCheckRowFixture({ key: 'checkout', keyFlow: checkout, state: 'failing',
    failingValue: 1420, nowMs: now - 3 * 60 * 60 * 1000 }), scope };
  let setEnabled: React.Dispatch<React.SetStateAction<boolean>> = () => {};
  function PinnedCheck() {
    const [enabled, updateEnabled] = React.useState(true);
    setEnabled = updateEnabled;
    return <ServiceCheckWidgetView row={enabled ? row : { ...row, native: { ...row.native, enabled } }}
      environmentName="Production" testID="w" />;
  }
  const { element, lent } = framed(<PinnedCheck />);
  const screen = await renderScreen(element);
  const meta = await renderScreen(<>{lent.meta}</>);
  const runHistory = () => screen.findAllByType(ServiceCheckBars)[0]?.props;
  const summary = () => screen.findAllByType(WidgetSummary)[0]?.props;
  const updatePresence = async (active: boolean, activeAt: number) => {
    await act(async () => storage.getState().applyMachineActivityUpdates([{ id: observer.id, active, activeAt }],
      { sourceServerId: scope.serverId, sourceAccountId: scope.accountId }));
    await meta.update(<>{lent.meta}</>);
  };
  try {
    expect(meta.getTextContent()).toBe('Failing');
    expect(summary()?.tone).toBe('warning');
    const cells = runHistory()?.cells;
    const dots = () => screen.findAllByType(ReadingDots)[0]?.props;
    const until = dots()?.until;
    if (typeof until !== 'number') throw new Error('Expected the plot to end at its latest observation');
    const historicalLabel = formatShortRelativeTime(until);
    expect(dots()?.endLabel).toBe('Now');
    await updatePresence(false, now + 1);
    expect(meta.getTextContent()).toContain('Not checked since');
    expect(summary()).toMatchObject({ figure: formatServiceCheckLatency(1420) });
    expect(summary()?.tone).toBeUndefined();
    expect(runHistory()).toMatchObject({ cells, stale: true });
    expect(dots()).toMatchObject({ until, endLabel: historicalLabel });
    await act(async () => setEnabled(false));
    await meta.update(<>{lent.meta}</>);
    expect(meta.getTextContent()).toBe('Paused');
    expect(dots()).toMatchObject({ until, endLabel: historicalLabel });
    await act(async () => setEnabled(true));
    await updatePresence(true, now + 2);
    expect(meta.getTextContent()).toBe('Failing');
    expect(summary()?.tone).toBe('warning');
    expect(runHistory()?.stale).toBe(false);
  } finally {
    await meta.unmount();
    await screen.unmount();
  }
});

it('draws one Check’s last runs as dots by their value, the ones past its limit flagged, under the limit as a labelled rule', async () => {
  const { ReadingDots } = await import('@happier-dev/plugin-ui/presentation');
  const row = createServiceCheckRowFixture({ key: 'checkout', keyFlow: checkout, state: 'failing', failingValue: 1420, nowMs: NOW });
  const screen = await renderScreen(framed(<ServiceCheckWidgetView row={row} environmentName="Production" testID="w" />).element);
  const dots = screen.findAllByType(ReadingDots)[0]?.props;
  expect(dots?.readings).toHaveLength(SERVICE_CHECK_ROW_BARS);
  // The fixture's last three runs measured 1380–1420 ms against an 800 ms limit.
  expect(dots?.readings.filter((reading: { flagged?: boolean }) => reading.flagged)
    .map((reading: { value: number }) => reading.value)).toEqual([1380, 1400, 1420]);
  expect(dots?.limit).toMatchObject({ value: 800, label: expect.stringContaining('Your limit') });
  expect(screen.findByTestId('w.bars')).not.toBeNull();
});

it('keeps a Down outcome with its observed time when the run has no value to plot', async () => {
  const { Heatmap, ReadingDots } = await import('@happier-dev/plugin-ui/presentation');
  const { formatServiceCheckMoment } = await import('./formatServiceCheckMoment');
  const row = createServiceCheckRowFixture({ key: 'http', target: 'billing.acme.dev/health', state: 'down', nowMs: NOW });
  const screen = await renderScreen(framed(<ServiceCheckWidgetView row={row} environmentName={null} testID="w" />).element);
  const dots = screen.findAllByType(ReadingDots)[0]?.props;
  expect(dots?.readings).toHaveLength(SERVICE_CHECK_ROW_BARS - 4);
  expect(dots?.until).toBe(NOW);
  const outcomes = screen.findAllByType(Heatmap)[0]?.props.cells;
  expect(outcomes).toHaveLength(SERVICE_CHECK_ROW_BARS);
  expect(outcomes?.at(-1)).toMatchObject({ label: formatServiceCheckMoment(NOW), valueLabel: 'Down', value: 1 });
});

it('says a Key flow with no traffic is unknown, with no value, quietly', async () => {
  const row = createServiceCheckRowFixture({
    key: 'assist',
    keyFlow: assist,
    state: 'unknown',
    nowMs: NOW,
  });
  const { element, lent } = framed(
    <ServiceCheckWidgetView
      row={row}
      environmentName="Production"
      testID="w"
    />,
  );
  const screen = await renderScreen(element);
  // A figure keeps its number and unit together (a no-break space), as the shared metric draws it.
  const text = screen.getTextContent().replace(/\u00a0/g, ' ');
  expect(text).toContain('—');
  expect(text).toContain('no requests in');
  expect(text).not.toContain('limit');
  // Its latest runs saw no traffic and carry no value (a probe's own response time is not the flow's p95): the dots
  // stop at the last measured run, short of the axis's end at the latest run.
  const { ReadingDots } = await import('@happier-dev/plugin-ui/presentation');
  const dots = screen.findAllByType(ReadingDots)[0]?.props;
  expect(dots?.until).toBe(NOW);
  expect(Math.max(...dots!.readings.map((reading: { at: number }) => reading.at))).toBeLessThan(NOW);
  expect(lent.identity?.title).toBe('Assist');
  const meta = await renderScreen(<>{lent.meta}</>);
  expect(meta.getTextContent()).not.toBe('');
});

it('shows the saved Key flow even when another check on its trigger is failing', async () => {
  const saved = createServiceCheckRowFixture({ key: 'receipt', keyFlow: assist, state: 'unknown', nowMs: NOW });
  const sibling = createServiceCheckRowFixture({ key: 'orders', keyFlow: checkout, state: 'failing', nowMs: NOW });
  if (saved.definitionFacts.kind !== 'available' || sibling.definitionFacts.kind !== 'available' ||
    saved.lastResults.kind !== 'available' || sibling.lastResults.kind !== 'available') throw new Error('Expected retained check fixtures');
  const row = {
    ...saved,
    definitionFacts: { ...saved.definitionFacts, checks: [...saved.definitionFacts.checks, ...sibling.definitionFacts.checks] },
    lastResults: { ...saved.lastResults, checks: [...sibling.lastResults.checks, ...saved.lastResults.checks] },
  };
  const { element, lent } = framed(<ServiceCheckWidgetView row={row} environmentName="Production" testID="w" />);
  const screen = await renderScreen(element);
  expect(lent.identity?.title).toBe('Assist');
  expect(screen.getTextContent()).toContain('no requests in');
  const meta = await renderScreen(<>{lent.meta}</>);
  expect(meta.getTextContent()).toMatch(/unknown/i);
});

it('draws any other saved check by its latest response and 30-day uptime, saying nothing while it passes', async () => {
  const row = createServiceCheckRowFixture({
    key: 'site',
    target: 'billing.acme.dev/health',
    state: 'passing',
    nowMs: NOW,
  });
  const { element, lent } = framed(
    <ServiceCheckWidgetView row={row} environmentName={null} testID="w" />,
  );
  const screen = await renderScreen(element);
  // A figure keeps its number and unit together (a no-break space), as the shared metric draws it.
  const text = screen.getTextContent().replace(/\u00a0/g, ' ');
  const latest =
    row.lastResults.kind === 'available'
      ? row.lastResults.checks[0]!.result.latencyMs!
      : 0;
  expect(text).toContain(formatServiceCheckLatency(latest));
  expect(text).toContain('99.98%');
  expect(lent.identity?.title).toBe('HTTP');
  expect(lent.caption).toBe('HTTP');
  expect(lent.meta).toBeNull();
});

it('reads nothing while hidden and keeps a malformed selection out of the all-Checks read', async () => {
  await account.restore({ serverIdentityId: 'srv_check_widget', machines: [] });
  const scope = storage.getState().settingsScope!;
  const automationReads = () =>
    account.home.requests.filter((request) =>
      request.path.startsWith('/v3/automations'),
    ).length;
  const before = automationReads();
  const hidden = await renderScreen(
    <PluginSurfaceFocusEligibilityProvider active={false}>
      <ServiceCheckWidgetBody
        input={{
          check: {
            serverId: scope.serverId,
            automationId: 'automation-checkout',
            triggerId: 'trigger-1',
          },
        }}
        serverId={scope.serverId}
        testID="w"
      />
    </PluginSurfaceFocusEligibilityProvider>,
  );
  expect(automationReads()).toBe(before);
  await hidden.unmount();
  const malformed = await renderScreen(
    <ServiceCheckWidgetBody input={{ check: null }} serverId={scope.serverId} testID="w" />,
  );
  expect(malformed.findByTestId('w.choose')).not.toBeNull();
  expect(automationReads()).toBe(before);
  await malformed.unmount();
});

it.each(['available', 'retry'] as const)('settles the unbound Checks widget across Automation pages (%s)', async (mode) => {
  const cursors: (string | undefined)[] = [];
  let finalPageAvailable = mode === 'available';
  await account.restore({ serverIdentityId: 'srv_check_widget_all', machines: [], httpAnswers: {
    'POST /v3/automations/query': {
      select: input => {
        const query = input as { cursor?: string; details?: boolean; managedTargetUnindexed?: boolean; legacySessionLifecycleSelections?: boolean; retainedPreviewEnrollments?: boolean };
        if (query.details !== true || query.retainedPreviewEnrollments || query.managedTargetUnindexed || query.legacySessionLifecycleSelections) return { body: { automations: [], nextCursor: null } };
        cursors.push(query.cursor);
        if (query.cursor === 'second-page' && !finalPageAvailable) return { status: 503, body: { error: 'database_connection_unavailable' } };
        return { body: { automations: [], nextCursor: query.cursor ? null : 'second-page' } };
      },
    },
  } });
  const scope = storage.getState().settingsScope!;
  const screen = await renderScreen(
    <ServiceCheckWidgetBody input={{}} serverId={scope.serverId} testID="w" />,
  );
  try {
    if (mode === 'retry') {
      await vi.waitFor(() => {
        expect(cursors).toEqual([undefined, 'second-page']);
        expect(screen.findByTestId('w.coverage-action')).not.toBeNull();
        expect(screen.findByTestId('w.empty')).toBeNull();
      });
      // With no Check read yet the footer still says what happened, beside its retry.
      const footer = screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'w.coverage');
      expect(footer?.props.title).toEqual(expect.any(String));
      finalPageAvailable = true;
      await screen.pressByTestIdAsync('w.coverage-action');
    }
    await vi.waitFor(() => expect(screen.findByTestId('w.empty')).not.toBeNull());
    expect(cursors).toEqual(mode === 'retry' ? [undefined, 'second-page', undefined, 'second-page'] : [undefined, 'second-page']);
  } finally { await screen.unmount(); }
});

it('restores a pinned Check when its incomplete read succeeds on retry', async () => {
  const { AutomationDefinitionDetailSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
  const { HOME_MONITOR_EVENT_REFS_V1 } = await import('@happier-dev/protocol/deployments/healthCheckV1');
  const triggerId = '33333333-3333-4333-8333-333333333341';
  const saved = AutomationDefinitionDetailSchema.parse({
    id: 'pinned-check', name: 'Checkout', description: null, enabled: true, existingSessionId: null,
    templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1, scheduleOccurrences: [],
    scopeSessionId: null, workflowDefinitionId: null, targetType: null, assignments: [],
    observationOnly: { kind: 'observationOnly', templateVersion: 1 },
    triggers: [{ id: triggerId, kind: 'pluginEvent', revision: 1, enabled: true, createdAt: 1, updatedAt: 1,
      sourceSelectorId: '00000000-0000-4000-8000-000000000001', sourceStatus: null, sourceCatalogStatus: null,
      eventRef: HOME_MONITOR_EVENT_REFS_V1.monitor, sourceContractVersion: 1,
      observation: { kind: 'checkpointedPull', watcher: null },
      triggerDefinitionEnvelope: JSON.stringify({ v: 1, consecutiveFailures: 0, definition: {
        kind: 'http', target: { endpoint: 'https://checkout.test/health', expectStatus: 200 },
        intervalSeconds: 60, timeoutMs: 30_000, consecutiveFailuresBeforeAlerting: 1,
      } }),
    }],
  });
  let readable = false;
  await account.restore({ serverIdentityId: 'srv_check_widget_retry', machines: [], httpAnswers: {
    'GET /v3/automations/pinned-check': { select: () => readable
      ? { body: saved } : { status: 503, body: { error: 'database_connection_unavailable' } } },
  } });
  const scope = storage.getState().settingsScope!;
  const { element, lent } = framed(
    <ServiceCheckWidgetBody input={{ check: { serverId: scope.serverId, automationId: 'pinned-check', triggerId } }}
      serverId={scope.serverId} testID="w" />,
  );
  const screen = await renderScreen(element);
  try {
    await vi.waitFor(() => expect(screen.findByTestId('w.coverage-action')).not.toBeNull());
    expect(screen.findByTestId('w.missing')).toBeNull();
    readable = true;
    await screen.pressByTestIdAsync('w.coverage-action');
    await vi.waitFor(() => expect(lent.identity?.mark).toBe('pulse'));
    expect(screen.findByTestId('w.missing')).toBeNull();
    expect(screen.findByTestId('w.coverage-action')).toBeNull();
  } finally { await screen.unmount(); }
});

it('opens only the saved Check by its address and leaves the Inbox closed', async () => {
  await account.restore({ serverIdentityId: 'srv_check_widget_scoped', machines: [], httpAnswers: {
    'GET /v3/automations/removed-check': { status: 404, body: { error: 'automation_not_found' } },
    'POST /v3/automations/query': { body: { automations: [] } },
  } });
  const scope = storage.getState().settingsScope!;
  const screen = await renderScreen(
    <ServiceCheckWidgetBody input={{ check: { serverId: scope.serverId, automationId: 'removed-check', triggerId: 'trigger-1' } }}
      serverId={scope.serverId} testID="w" />,
  );
  try {
    await vi.waitFor(() => expect(screen.findByTestId('w.missing')).not.toBeNull());
    expect(account.home.requests.filter(request => request.path.startsWith('/v3/automations'))
      .map(request => request.path)).toEqual(['/v3/automations/removed-check']);
    expect(account.home.requests.filter(request => request.path === '/v1/artifacts')).toHaveLength(0);
  } finally { await screen.unmount(); }
});

/** Three saved Checks, the failing one last as the inventory lists them. */
function allChecks(size: 'small' | 'medium', width: number) {
  const rows = [
    createServiceCheckRowFixture({ key: 'site', customName: 'Site', target: 'acme.dev', state: 'passing', nowMs: NOW }),
    createServiceCheckRowFixture({ key: 'api', customName: 'API', target: 'api.acme.dev/health', state: 'passing', nowMs: NOW }),
    createServiceCheckRowFixture({ key: 'billing', customName: 'Billing', target: 'billing.acme.dev/health', state: 'down', nowMs: NOW }),
  ];
  return { rows, element: (
    <WidgetPresentationProvider value={{ size, footprint: getWidgetSizeFootprintV1('home', size)!, geometry: { width, height: 240 } }}>
      <WidgetFrameBodyRowsContext.Provider value={getWidgetSizeFootprintV1('home', size)!.rowSpan * 2}>
        <AllChecksWidgetView rows={rows} coverage="available" continuation={undefined} scope={null} offline={new Set()} testID="w" />
      </WidgetFrameBodyRowsContext.Provider>
    </WidgetPresentationProvider>
  ) };
}

it('names a Small card’s Checks in one strip under the summary, the failing one first, and opens the one pressed', async () => {
  const { router } = await import('expo-router');
  const { rows, element } = allChecks('small', 1000);
  const screen = await renderScreen(element);
  try {
    const strip = screen.findAll(node => typeof node.type === 'string' && /^w\.strip\.[a-z]+$/.test(String(node.props.testID)))
      .map(node => String(node.props.testID).split('.').at(-1));
    expect(strip).toEqual(['billing', 'site', 'api']);
    // The state is never in the dot alone.
    expect(screen.findByTestId('w.strip.billing')?.props.accessibilityLabel).toMatch(/^Billing, ./);
    expect(screen.findByTestId('w.strip.site')?.props.accessibilityLabel).toBe('Site');
    await screen.pressByTestIdAsync('w.strip.billing');
    expect(router.push).toHaveBeenLastCalledWith(buildServiceCheckHref({ ...rows[2]!, serverId: rows[2]!.scope.serverId }));
  } finally { await screen.unmount(); }
  const narrow = await renderScreen(allChecks('small', 120).element);
  try { expect(narrow.findByTestId('w.more')).not.toBeNull(); } finally { await narrow.unmount(); }
});

it('says a failing Check’s cause once: in the summary, not again on its row', async () => {
  const { rows, element } = allChecks('medium', 480);
  const cause = serviceCheckListFacts(rows[2]!).causeText!;
  const screen = await renderScreen(element);
  try {
    const text = screen.getTextContent();
    expect(text).toContain('Billing');
    expect(text.split(cause)).toHaveLength(2);
  } finally { await screen.unmount(); }
});

it('does not read the pinned automation row until its widget is presented', async () => {
  await account.restore({ serverIdentityId: 'srv_check_widget_covered', machines: [], httpAnswers: {
    'GET /v3/automations/covered-check': { status: 404, body: { error: 'automation_not_found' } },
  } });
  const scope = storage.getState().settingsScope!;
  const original = storage.getState().automations;
  let selectedReads = 0;
  storage.setState({ automations: new Proxy(original, {
    get(target, key, receiver) {
      if (key === 'covered-check') selectedReads += 1;
      return Reflect.get(target, key, receiver);
    },
  }) });
  const scene = (active: boolean) => <PluginSurfaceFocusEligibilityProvider active={active}>
    <ServiceCheckWidgetBody input={{ check: { serverId: scope.serverId, automationId: 'covered-check', triggerId: 'trigger-1' } }}
      serverId={scope.serverId} testID="covered" />
  </PluginSurfaceFocusEligibilityProvider>;
  const screen = await renderScreen(scene(false));
  try {
    expect(selectedReads).toBe(0);
    await screen.update(scene(true));
    await vi.waitFor(() => expect(screen.findByTestId('covered.missing')).not.toBeNull());
    expect(selectedReads).toBeGreaterThan(0);
    expect(account.home.requests.filter(request => request.path === '/v3/automations/covered-check')).toHaveLength(1);
  } finally { await screen.unmount(); storage.setState({ automations: original }); }
});
