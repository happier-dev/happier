import { Profiler, type ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { SurfaceStateSizeProvider } from '@/components/ui/surfaces/surfaceStateSize';
import { reportCollectionLayout } from '@/dev/testkit/harness/collectionLayoutHarness';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  const { createCapturingFlatListMock, createCapturingSectionListMock } = await import('@/dev/testkit/mocks/virtualizedList');
  // The measured split uses a bounded platform list. Render its cells in the test viewport.
  return createReactNativeWebMock({ ...createCapturingFlatListMock().module, ...createCapturingSectionListMock().module });
});
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
const router = await vi.hoisted(async () =>
  (await import('@/dev/testkit/mocks/router')).createExpoRouterMock(),
);
vi.mock('expo-router', () => router.module);
vi.mock('@/utils/web/radixCjs', async () =>
  (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock(),
);
vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal, {
    maxHeight: 640, maxWidth: 280, placement: 'bottom',
  }),
);
const modal = await vi.hoisted(async () =>
  (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    renderCustomModals: true,
  }),
);
vi.mock('@/modal', () => modal.module);
afterEach(standardCleanup);

const { LocalServiceCaptureView } = await import('./LocalServiceCaptureView');
const { TelemetryCaptureFixtureProvider, createTelemetryCaptureFixtureTransport } =
  await import('@/dev/testkit/fixtures/telemetryCaptureFixtures');
const { ModalProvider } = await import('@/modal');
const { AppPresentationPlatformProvider } =
  await import('@/components/ui/presentation/AppPresentationPlatformProvider');

const lifetime = {
  scope: { serverId: 'home', accountId: 'owner' },
  isCurrent: () => true,
  onRetire: () => ({ dispose() {} }),
};
const worktree = {
  machineId: 'laptop',
  projectId: 'billing-api',
  workspaceId: 'checkout-main',
  rootPath: '/srv/billing-api',
};
const source = {
  kind: 'worktree',
  serverId: 'home',
  machineId: 'laptop',
  projectId: 'billing-api',
  workspaceId: 'checkout-main',
};
const coverage = { lostObservations: 0, reason: null };

type Call = Readonly<{
  collectorMachineId: string;
  actionId: string;
  input: unknown;
}>;
function machine(answer: (call: Call) => unknown) {
  const calls: Call[] = [];
  const invoke = vi.fn(
    async (call: Call & { signal?: AbortSignal; scope?: unknown }) => {
      const { signal: _signal, scope: _scope, ...recorded } = call;
      calls.push(recorded);
      return answer(recorded);
    },
  );
  return { invoke, calls };
}

async function settle() {
  for (let tick = 0; tick < 5; tick += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function view(
  invoke: ReturnType<typeof machine>['invoke'],
  which: 'endpoints' | 'traces' | 'logs' = 'endpoints',
  transport?: ReturnType<typeof createTelemetryCaptureFixtureTransport>,
  active = true,
  restartSelectedService?: { name: string; run: () => Promise<unknown> },
  openApp?: { name: string; address: string; open: () => Promise<unknown> },
  occurrenceFault?: ComponentProps<typeof LocalServiceCaptureView>['occurrenceFault'],
) {
  return (
    <AppPresentationPlatformProvider>
      <ModalProvider>
        <TelemetryCaptureFixtureProvider invoke={invoke} transport={transport}>
          <LocalServiceCaptureView
            lifetime={lifetime}
            worktree={worktree}
            view={which}
            active={active}
            machineName="MacBook Pro"
            onShowServers={() => {}}
            {...(restartSelectedService ? { restartSelectedService } : {})}
            {...(openApp ? { openApp } : {})}
            {...(occurrenceFault ? { occurrenceFault } : {})}
            testID="capture"
          />
        </TelemetryCaptureFixtureProvider>
      </ModalProvider>
    </AppPresentationPlatformProvider>
  );
}

describe('LocalServiceCaptureView', () => {
  it.each(['status', 'list'] as const)('keeps a %s refusal in the unavailable disclosure', async operation => {
    const { ActionExecuteFailureSchema, createActionExecuteFailureError } = await import('@happier-dev/protocol/actions/actionExecutionResult');
    const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'action_forbidden', error: 'action_forbidden',
      requestId: 'capture-read-refusal', effectAttempted: false,
      failureCause: { phase: 'capture.read', errorClass: 'HttpStatusError', errorCode: 'capture_denied', httpStatus: 403 } });
    const { invoke } = machine(call => {
      const readStatus = call.actionId.endsWith('/capture/status');
      if (readStatus && operation === 'list') return { ok: true, source, coverage, enabled: true };
      if (!readStatus && operation === 'status') return { ok: true, source, items: [] };
      throw createActionExecuteFailureError(failure);
    });
    const screen = await renderScreen(view(invoke));
    try {
      await settle();
      await screen.pressByTestIdAsync('capture-unavailable-details-toggle');
      const text = screen.getTextContent();
      expect(text).toContain(failure.errorCode);
      expect(text).toContain(failure.requestId);
      expect(text).toContain(failure.failureCause!.phase);
      expect(text).toContain(failure.failureCause!.errorCode);
      expect(text).toContain('Effect attempted: false');
    } finally { screen.unmount(); }
  });
  it.each(['returned', 'thrown'] as const)('keeps a %s Action refusal in the capture alert technical details', async delivery => {
    const { ActionExecuteFailureSchema, createActionExecuteFailureError } = await import('@happier-dev/protocol/actions/actionExecutionResult');
    const { Modal } = await import('@/modal');
    const { t } = await import('@/text');
    const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'action_forbidden', error: 'action_forbidden',
      requestId: 'capture-refusal', effectAttempted: false,
      failureCause: { phase: 'capture.configure', errorClass: 'HttpStatusError', errorCode: 'capture_denied', httpStatus: 403 } });
    const { invoke } = machine(call => {
      if (call.actionId.endsWith('/capture/configure')) {
        if (delivery === 'thrown') throw createActionExecuteFailureError(failure);
        return failure;
      }
      return call.actionId.endsWith('/capture/status')
        ? { ok: true, source, coverage, enabled: false }
        : { ok: true, source, items: [] };
    });
    const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => undefined);
    const screen = await renderScreen(view(invoke));
    try {
      await settle();
      await screen.pressByTestIdAsync('capture-turn-on');
      await settle();
      const details = alert.mock.calls[0]?.[2]?.find(button => button.text === t('approvals.technicalDetails'));
      expect(details).toBeDefined();
      details?.onPress?.();
      const text = alert.mock.calls[1]?.[1];
      expect(text).toContain(failure.errorCode);
      expect(text).toContain(failure.requestId);
      expect(text).toContain(failure.failureCause!.phase);
      expect(text).toContain(failure.failureCause!.errorCode);
      expect(text).toContain('Effect attempted: false');
    } finally {
      screen.unmount();
      alert.mockRestore();
    }
  });
  it('tells somebody who can only use the Machine that turning capture on needs Manage', async () => {
    const { ActionExecuteFailureSchema } = await import('@happier-dev/protocol/actions/actionExecutionResult');
    const { Modal } = await import('@/modal');
    const { t } = await import('@/text');
    const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied',
      failureCause: { phase: 'execution_authorization', errorClass: 'HttpStatusError', errorCode: 'machine_manage_required', httpStatus: 403 } });
    const { invoke } = machine(call => call.actionId.endsWith('/capture/configure') ? failure
      : call.actionId.endsWith('/capture/status') ? { ok: true, source, coverage, enabled: false }
        : { ok: true, source, items: [] });
    const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => undefined);
    const screen = await renderScreen(view(invoke));
    try {
      await settle();
      await screen.pressByTestIdAsync('capture-turn-on');
      await settle();
      expect(alert.mock.calls[0]?.[1]).toBe(t('toolView.actionOutcome.cause.machineManageRequired'));
    } finally {
      screen.unmount();
      alert.mockRestore();
    }
  });
  it('tells a guest whose Account settings are not on this computer why capture cannot be turned on', async () => {
    const { ActionExecuteFailureSchema } = await import('@happier-dev/protocol/actions/actionExecutionResult');
    const { Modal } = await import('@/modal');
    const { t } = await import('@/text');
    const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'requester_account_material_unavailable',
      error: 'requester_account_material_unavailable' });
    const { invoke } = machine(call => call.actionId.endsWith('/capture/configure') ? failure
      : call.actionId.endsWith('/capture/status') ? { ok: true, source, coverage, enabled: false }
        : { ok: true, source, items: [] });
    const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => undefined);
    const screen = await renderScreen(view(invoke));
    try {
      await settle();
      await screen.pressByTestIdAsync('capture-turn-on');
      await settle();
      expect(alert.mock.calls[0]?.[1]).toBe(t('errors.requesterAccountMaterialUnavailable', { machine: 'MacBook Pro' }));
    } finally {
      screen.unmount();
      alert.mockRestore();
    }
  });
  it('opens an endpoint’s matching requests and their existing Trace detail', async () => {
    const endpoint = { serviceName: 'api', method: 'GET', route: '/invoices/:id', requestCount: 1, errorCount: 0,
      errorRate: 0, totalDurationMs: 40, databaseTimeMs: 0 };
    const request = { id: 'matching', worktree: 'checkout-main', kind: 'span', source: 'otlp', at: Date.now(),
      traceId: 'matching-trace', spanId: 'matching', spanKind: 2, serviceName: 'api', endpointMethod: 'GET', endpointRoute: endpoint.route };
    const { invoke, calls } = machine(call => {
      if (call.actionId.endsWith('/capture/status')) return { ok: true, source, coverage, enabled: true };
      if (call.actionId.endsWith('/capture/endpoints/list')) return { ok: true, source, items: [endpoint] };
      if (call.actionId.endsWith('/capture/trace/get')) return { ok: true, source, traceId: request.traceId,
        summaries: [request], repeatedQueries: [], slowChildSpans: [], logCorrelations: [] };
      return { ok: true, source, items: [request] };
    });
    const screen = await renderScreen(view(invoke));
    try {
      await settle();
      await screen.pressByTestIdAsync('telemetry.capture.endpoint.GET /invoices/:id');
      await settle();
      expect(screen.findByTestId('telemetry.capture.trace.matching')).not.toBeNull();
      expect(calls.find(call => call.actionId.endsWith('/capture/traces/list'))?.input).toMatchObject({
        source, endpoint: { serviceName: 'api', method: 'GET', route: '/invoices/:id' },
      });
      await reportCollectionLayout(screen, 'telemetry.capture.traces', { width: 358, height: 800 });
      await settle();
      await screen.pressByTestIdAsync('telemetry.capture.trace.matching');
      await settle();
      expect(screen.findByTestId('project-deployments.telemetry.request')).not.toBeNull();
      expect(calls.find(call => call.actionId.endsWith('/capture/trace/get'))?.input).toMatchObject({ source, traceId: request.traceId });
      const backToTraces = screen.findAll(node => node.props.accessibilityLabel === 'Traces' && typeof node.props.onPress === 'function').at(-1);
      expect(backToTraces).toBeDefined();
      await act(async () => { backToTraces!.props.onPress(); });
      await settle();
      await screen.pressByTestIdAsync('telemetry.capture.endpoint.back');
      await settle();
      expect(screen.findByTestId('telemetry.capture.endpoint.GET /invoices/:id')).not.toBeNull();
    } finally { await screen.unmount(); }
  });

  it('filters Logs through the capture Action and keeps those filters on older pages', async () => {
    const logs = [
      { id: 'api-error', worktree: 'checkout-main', kind: 'log', source: 'otlp', at: 300, serviceName: 'api', severityNumber: 17, bodyPrefix: 'api failed', bodyPrefixTruncated: false },
      { id: 'api-info', worktree: 'checkout-main', kind: 'log', source: 'otlp', at: 200, serviceName: 'api', severityNumber: 9, bodyPrefix: 'api ready', bodyPrefixTruncated: false },
      { id: 'web-error', worktree: 'checkout-main', kind: 'log', source: 'otlp', at: 100, serviceName: 'web', severityNumber: 17, bodyPrefix: 'web failed', bodyPrefixTruncated: false },
    ];
    const { invoke, calls } = machine(call => {
      if (call.actionId.endsWith('/capture/status')) return { ok: true, source, coverage, enabled: true };
      const input = call.input as { serviceName?: string; severityNumber?: number; page?: { before?: unknown } };
      const items = input.page?.before ? [{ ...logs[0], id: 'older-error', at: 50, bodyPrefix: 'older failure' }]
        : logs.filter(log => (!input.serviceName || log.serviceName === input.serviceName)
          && (input.severityNumber === undefined || log.severityNumber === input.severityNumber));
      return { ok: true, source, items, ...(input.page?.before ? {} : { nextCursor: { at: 100, id: 'web-error' } }) };
    });
    const screen = await renderScreen(view(invoke, 'logs'));
    try {
      await settle();
      await screen.pressByTestIdAsync('telemetry.capture.logs.service');
      await screen.pressByTestIdAsync('telemetry.capture.logs.service:api');
      await settle();
      await screen.pressByTestIdAsync('telemetry.capture.logs.severity');
      await screen.pressByTestIdAsync('telemetry.capture.logs.severity:17');
      await settle();
      expect(screen.getTextContent()).toContain('api failed');
      expect(screen.getTextContent()).not.toContain('api ready');
      expect(screen.getTextContent()).not.toContain('web failed');
      await screen.pressByTestIdAsync('telemetry.capture.logs.older');
      await settle();
      expect(screen.getTextContent()).toContain('older failure');
      expect(calls.filter(call => call.actionId.endsWith('/capture/logs/list')).at(-1)?.input).toMatchObject({
        source, serviceName: 'api', severityNumber: 17, page: { before: { at: 100, id: 'web-error' } },
      });
    } finally { await screen.unmount(); }
  });

  it('can clear a zero-result filter on retained Logs when capture is off', async () => {
    const logs = [
      { id: 'api', worktree: 'checkout-main', kind: 'log', source: 'otlp', at: 300, serviceName: 'api', severityNumber: 9, bodyPrefix: 'api ready', bodyPrefixTruncated: false },
      { id: 'web', worktree: 'checkout-main', kind: 'log', source: 'otlp', at: 200, serviceName: 'web', severityNumber: 17, bodyPrefix: 'web failed', bodyPrefixTruncated: false },
    ];
    const { invoke } = machine(call => {
      if (call.actionId.endsWith('/capture/status')) return { ok: true, source, coverage, enabled: false };
      const input = call.input as { serviceName?: string; severityNumber?: number };
      return { ok: true, source, items: logs.filter(log => (!input.serviceName || log.serviceName === input.serviceName)
        && (input.severityNumber === undefined || log.severityNumber === input.severityNumber)) };
    });
    const screen = await renderScreen(view(invoke, 'logs'));
    try {
      await settle();
      expect(screen.getTextContent()).toContain('api ready');
      expect(screen.getTextContent()).toContain('web failed');
      // Both options come from real rows. The collector can return an empty page if the
      // selected service's oldest row expires from retention between opening and choosing.
      await screen.pressByTestIdAsync('telemetry.capture.logs.service');
      logs.shift();
      await screen.pressByTestIdAsync('telemetry.capture.logs.service:api');
      await settle();
      expect(screen.getTextContent()).not.toContain('web failed');
      await screen.pressByTestIdAsync('telemetry.capture.logs.service');
      await screen.pressByTestIdAsync('telemetry.capture.logs.service:__all__');
      await settle();
      expect(screen.getTextContent()).toContain('web failed');
    } finally { await screen.unmount(); }
  });

  it('opens the Trace a captured log line belongs to through the finite Trace read and returns to the same Logs', async () => {
    const request = { id: 'request-span', worktree: 'checkout-main', kind: 'span', source: 'otlp', at: 300, traceId: 'a1b2c3d4e5f60718',
      spanId: 'root', spanKind: 2, serviceName: 'api', endpointMethod: 'GET', endpointRoute: '/invoices/:id', httpStatusCode: 500 };
    const logs = [
      { id: 'traced', worktree: 'checkout-main', kind: 'log', source: 'otlp', at: 300, serviceName: 'api', severityNumber: 17,
        traceId: request.traceId, spanId: 'root', bodyPrefix: 'charge failed', bodyPrefixTruncated: false },
      { id: 'untraced', worktree: 'checkout-main', kind: 'log', source: 'otlp', at: 200, serviceName: 'api', severityNumber: 9,
        bodyPrefix: 'worker ready', bodyPrefixTruncated: false },
    ];
    const { invoke, calls } = machine(call => {
      if (call.actionId.endsWith('/capture/status')) return { ok: true, source, coverage, enabled: true };
      if (call.actionId.endsWith('/capture/trace/get')) return { ok: true, source, traceId: request.traceId,
        summaries: [request], repeatedQueries: [], slowChildSpans: [], logCorrelations: [] };
      return { ok: true, source, items: logs };
    });
    const screen = await renderScreen(view(invoke, 'logs'));
    try {
      await settle();
      expect(screen.findByTestId('telemetry.capture.log.untraced.trace')).toBeNull();
      expect(calls.some(call => call.actionId.endsWith('/capture/trace/get'))).toBe(false);
      await screen.pressByTestIdAsync('telemetry.capture.log.traced.trace');
      await settle();
      expect(calls.filter(call => call.actionId.endsWith('/capture/trace/get')).map(call => call.input))
        .toEqual([expect.objectContaining({ source, traceId: request.traceId })]);
      expect(screen.findByTestId('project-deployments.telemetry.request')).not.toBeNull();
      // The log carries no route: the request it belongs to names the detail.
      expect(screen.getTextContent()).toContain('GET /invoices/:id');
      expect(screen.findByTestId('telemetry.capture.logs.card')).toBeNull();
      await screen.pressByTestIdAsync('project-deployments.telemetry.request.back');
      await settle();
      expect(screen.findByTestId('project-deployments.telemetry.request')).toBeNull();
      expect(screen.getTextContent()).toContain('charge failed');
      expect(screen.getTextContent()).toContain('worker ready');
    } finally { await screen.unmount(); }
  });

  it('shows loss and recovery pushed after the status read, without another status request', async () => {
    const finite = machine(call => call.actionId.endsWith('/capture/status')
      ? { ok: true, source, coverage, enabled: true }
      : { ok: true, source, items: [] });
    const refreshResult = createDeferred<{ ok: boolean; source: typeof source; items: [] }>();
    let delayRefresh = false;
    const capture = machine(() => delayRefresh ? refreshResult.promise : { ok: true, source, items: [] });
    let current: { lostObservations: number; reason: string | null } = coverage;
    const transport = createTelemetryCaptureFixtureTransport(call =>
      call.actionId.endsWith('/capture/status') ? finite.invoke(call) : capture.invoke(call), () => current);
    const commits = vi.fn();
    const screen = await renderScreen(<Profiler id="Dev servers capture" onRender={commits}>
      {view(finite.invoke, 'logs', transport)}
    </Profiler>);
    const statusReads = () => finite.calls.filter(call => call.actionId.endsWith('/capture/status')).length;
    try {
      await settle();
      expect(statusReads()).toBe(1);
      expect(finite.calls).toHaveLength(1);
      expect(capture.calls).toHaveLength(1);
      expect(transport.watchers).toBe(1);
      expect(screen.findByTestId('capture-gaps')).toBeNull();
      commits.mockClear();
      vi.useFakeTimers();
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      vi.useRealTimers();
      expect(finite.calls).toHaveLength(1);
      expect(capture.calls).toHaveLength(1);
      expect(commits).not.toHaveBeenCalled();
      current = { lostObservations: 1, reason: 'store_busy' };
      delayRefresh = true;
      await act(async () => transport.invalidate());
      expect(capture.calls).toHaveLength(2);
      expect(screen.findByTestId('capture-gaps')).toBeNull();
      expect(commits).not.toHaveBeenCalled();
      delayRefresh = false;
      await act(async () => refreshResult.resolve({ ok: true, source, items: [] }));
      await settle();
      expect(screen.findByTestId('capture-gaps')).not.toBeNull();
      current = coverage;
      await act(async () => transport.invalidate());
      await settle();
      expect(screen.findByTestId('capture-gaps')).toBeNull();
      expect(statusReads()).toBe(1);
      expect(capture.calls).toHaveLength(3);
    } finally {
      vi.useRealTimers();
      await screen.unmount();
    }
  });

  it('starts the list while status is pending and reads the new preference on reveal', async () => {
    const status = createDeferred<{ ok: boolean; source: typeof source; coverage: typeof coverage; enabled: boolean }>();
    let enabled = false;
    const finite = machine(call => call.actionId.endsWith('/capture/status')
      ? enabled ? { ok: true, source, coverage, enabled } : status.promise
      : { ok: true, source, items: [] });
    const screen = await renderScreen(view(finite.invoke, 'endpoints'));
    try {
      await settle();
      expect(finite.calls.map(call => call.actionId)).toEqual(expect.arrayContaining([
        expect.stringMatching(/\/capture\/status$/u), expect.stringMatching(/\/capture\/endpoints\/list$/u),
      ]));
      await act(async () => status.resolve({ ok: true, source, coverage, enabled: false }));
      await settle();
      expect(screen.findByTestId('capture-off')).not.toBeNull();
      await screen.update(view(finite.invoke, 'endpoints', undefined, false));
      await settle();
      enabled = true;
      await screen.update(view(finite.invoke, 'endpoints'));
      await settle();
      expect(screen.findByTestId('capture-off')).toBeNull();
      expect(finite.calls.filter(call => call.actionId.endsWith('/capture/status'))).toHaveLength(2);
    } finally {
      status.resolve({ ok: true, source, coverage, enabled: true });
      await screen.unmount();
    }
  });

  it('does not use finite first-page reads while following collector capture', async () => {
    const finite = machine(call => call.actionId.endsWith('/capture/status')
      ? { ok: true, source, coverage, enabled: true }
      : { ok: true, source, items: [] });
    let route = '/invoices/:id';
    const capture = machine(() => ({ ok: true, source, items: [{
      serviceName: 'web', method: 'GET', route, requestCount: 1, errorCount: 0,
      errorRate: 0, totalDurationMs: 50, databaseTimeMs: 20,
    }] }));
    const transport = createTelemetryCaptureFixtureTransport(call =>
      call.actionId.endsWith('/capture/status') ? finite.invoke(call) : capture.invoke(call));
    const screen = await renderScreen(view(finite.invoke, 'endpoints', transport));
    try {
      await settle();
      expect(screen.findByTestId('telemetry.capture.endpoint.GET /invoices/:id')).not.toBeNull();
      expect(capture.calls).toEqual([expect.objectContaining({ collectorMachineId: 'laptop', input: expect.objectContaining({ source }) })]);
      expect(transport.watchers).toBe(1);
      route = '/payments';
      await act(async () => transport.invalidate());
      await settle();
      expect(screen.findByTestId('telemetry.capture.endpoint.GET /payments')).not.toBeNull();
      expect(capture.calls).toHaveLength(2);

      await settle();
      expect(capture.calls).toHaveLength(2);
      await screen.update(view(finite.invoke, 'endpoints', transport, false));
      expect(transport.watchers).toBe(0);
      await act(async () => transport.invalidate());
      await settle();
      expect(capture.calls).toHaveLength(2);
      expect(finite.calls.filter(call => call.actionId.endsWith('/capture/endpoints/list'))).toHaveLength(0);
    } finally { await screen.unmount(); }
  });

  it('keeps the settled empty Logs view while pushed reads overlap, then shows the new log', async () => {
    const finite = machine(() => ({ ok: true, source, coverage, enabled: true }));
    const refresh = createDeferred<unknown>();
    const log = {
      id: 'log-arrived', worktree: 'checkout-main', kind: 'log', source: 'otlp',
      at: Date.now(), serviceName: 'dev', bodyPrefix: 'checkout completed', bodyPrefixTruncated: false,
    };
    let reads = 0;
    const capture = machine(() => {
      reads += 1;
      if (reads === 1) return { ok: true, source, items: [] };
      if (reads === 2) return refresh.promise;
      return { ok: true, source, items: [log] };
    });
    const transport = createTelemetryCaptureFixtureTransport(call =>
      call.actionId.endsWith('/capture/status') ? finite.invoke(call) : capture.invoke(call));
    const screen = await renderScreen(view(finite.invoke, 'logs', transport));
    try {
      await settle();
      expect(screen.findByTestId('capture-waiting')).toBeNull();
      expect(screen.findByTestId('telemetry.capture.logs.empty')).not.toBeNull();
      expect(capture.calls).toHaveLength(1);

      await act(async () => transport.invalidate());
      await act(async () => transport.invalidate());
      expect(capture.calls).toHaveLength(2);
      expect(screen.findByTestId('capture-waiting')).toBeNull();
      expect(screen.findByTestId('telemetry.capture.logs.empty')).not.toBeNull();

      await act(async () => refresh.resolve({ ok: true, source, items: [log] }));
      await settle();
      expect(screen.findByTestId('telemetry.capture.logs.card')).not.toBeNull();
      expect(screen.findByTestId('capture-waiting')).toBeNull();
      expect(finite.calls).toHaveLength(1);
      expect(capture.calls).toHaveLength(3);
    } finally { await screen.unmount(); }
  });

  it('turns recording on without clearing retained endpoints', async () => {
    let enabled = false;
    const { invoke, calls } = machine(call => {
      if (call.actionId.endsWith('/capture/configure')) {
        enabled = true;
        return { ok: true, enabled };
      }
      if (call.actionId.endsWith('/capture/status')) return { ok: true, source, coverage, enabled };
      return { ok: true, source, items: [{ serviceName: 'web', method: 'GET', route: '/invoices/:id',
        requestCount: 52, errorCount: 0, errorRate: 0, totalDurationMs: 52, databaseTimeMs: 12 }] };
    });
    const screen = await renderScreen(view(invoke));
    try {
      await settle();
      expect(screen.findByTestId('telemetry.capture.endpoint.GET /invoices/:id')).not.toBeNull();
      expect(screen.findByTestId('capture-off')).toBeNull();
      expect(screen.getTextContent()).toContain('Recording is off. What was recorded is still here.');
      await screen.pressByTestIdAsync('capture-menu');
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
      expect(screen.findByTestId('capture-menu.clear')).not.toBeNull();
      expect(screen.findByTestId('capture-menu.turn-off')).toBeNull();
      await screen.pressByTestIdAsync('capture-menu');
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
      expect(screen.findByTestId('capture-turn-on')).not.toBeNull();
      expect(screen.getTextContent()).toContain('Turn on capture');
      await screen.pressByTestIdAsync('capture-turn-on');
      await settle();
      expect(calls.filter(call => call.actionId.endsWith('/capture/configure')).map(call => call.input)).toEqual([
        { project: { serverId: 'home', machineId: 'laptop', projectId: 'billing-api' }, enabled: true },
      ]);
      expect(calls.some(call => call.actionId.endsWith('/capture/clear'))).toBe(false);
      expect(screen.findByTestId('telemetry.capture.endpoint.GET /invoices/:id')).not.toBeNull();
      expect(screen.findByTestId('capture-turn-on')).toBeNull();
    } finally { await screen.unmount(); }
  });

  it('reads this checkout on its own Machine and shows its endpoints', async () => {
    const { invoke, calls } = machine((call) =>
      call.actionId.endsWith('/capture/status')
        ? { ok: true, source, coverage, enabled: true }
        : {
            ok: true,
            source,
            items: [
              {
                serviceName: 'web',
                method: 'GET',
                route: '/invoices/:id',
                requestCount: 52,
                errorCount: 0,
                errorRate: 0,
                totalDurationMs: 52 * 231,
                databaseTimeMs: 52 * 74,
              },
            ],
          },
    );
    const screen = await renderScreen(view(invoke));
    await settle();
    try {
      expect(
        calls.map((call) => [call.collectorMachineId, call.actionId]),
      ).toEqual([
        ['laptop', 'happier.telemetry/actions/capture/status'],
        ['laptop', 'happier.telemetry/actions/capture/endpoints/list'],
      ]);
      expect(calls[1]!.input).toEqual(expect.objectContaining({ source }));
      await reportCollectionLayout(screen, 'telemetry.capture.endpoints');
      expect(
        screen.findByTestId('telemetry.capture.endpoint.GET /invoices/:id'),
      ).not.toBeNull();
    } finally {
      screen.unmount();
    }
  });

  it('says what capture would show while it is off, and its one action turns the Project switch on', async () => {
    let enabled = false;
    const { invoke, calls } = machine((call) => {
      if (call.actionId.endsWith('/capture/configure')) {
        enabled = true;
        return { ok: true, enabled: true };
      }
      if (call.actionId.endsWith('/capture/clear')) return { ok: true };
      if (call.actionId.endsWith('/capture/status'))
        return { ok: true, source, coverage, enabled };
      return { ok: true, source, items: [] };
    });
    const run = vi.fn(async () => ({ status: 'succeeded' }));
    const screen = await renderScreen(view(invoke, 'logs', undefined, true, { name: 'billing-api', run }));
    await settle();
    try {
      expect(screen.findByTestId('capture-off')).not.toBeNull();
      await screen.pressByTestIdAsync('capture-menu');
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
      expect(screen.findByTestId('capture-menu.clear')).not.toBeNull();
      expect(screen.findByTestId('capture-menu.turn-off')).toBeNull();
      await screen.pressByTestIdAsync('capture-menu.clear');
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 400)); });
      await settle();
      expect(calls.find(call => call.actionId.endsWith('/capture/clear'))?.input).toEqual({ source });
      const turnOnLabel = screen.getTextContent();
      expect(
        calls.some((call) => call.actionId.endsWith('/capture/logs/list')),
      ).toBe(true);
      await screen.pressByTestIdAsync('capture-turn-on');
      await settle();
      expect(
        calls.find((call) => call.actionId.endsWith('/capture/configure'))
          ?.input,
      ).toEqual({
        project: {
          serverId: 'home',
          machineId: 'laptop',
          projectId: 'billing-api',
        },
        enabled: true,
      });
      expect(screen.findByTestId('capture-off')).toBeNull();
      expect(screen.findByTestId('telemetry.capture.logs.empty')).not.toBeNull();
      // `settle` crosses the Configure Action and its owned restart before this assertion.
      expect(run).toHaveBeenCalledOnce();
      expect(turnOnLabel).toContain('Turn on and restart');
      // The button named the restart, so its press answers the restart's question too.
      expect(run).toHaveBeenCalledWith({ pressed: true });
    } finally {
      screen.unmount();
    }
  });

  it.each([['week', 2], ['month', 10]] as const)(
    'reaches retained requests in the %s window while capture is off', async (window, ageInDays) => {
    const now = Date.now();
    const { invoke } = machine((call) => {
      if (call.actionId.endsWith('/capture/status')) return { ok: true, source, coverage, enabled: false };
      const since = (call.input as { since?: number }).since ?? 0;
      const at = now - ageInDays * 86_400_000;
      return { ok: true, source, items: at < since ? [] : [{ id: 't1', worktree: 'checkout-main', kind: 'span', source: 'otlp', at,
        traceId: 'trace-t1', spanId: 't1', durationMs: 40, serviceName: 'web', endpointMethod: 'GET', endpointRoute: '/invoices/:id', httpStatusCode: 200 }] };
    });
    const screen = await renderScreen(view(invoke, 'traces'));
    try {
      await settle();
      expect(screen.findByTestId('capture-off')).not.toBeNull();
      await screen.pressByTestIdAsync(`capture-window:${window}`);
      await settle();
      expect(screen.findByTestId('capture-off')).toBeNull();
      expect(screen.findByTestId('telemetry.capture.trace.t1')).not.toBeNull();
    } finally { await screen.unmount(); }
  });

  it('keeps restart guidance after turning capture on without a selected Dev server', async () => {
    let enabled = false;
    const { invoke, calls } = machine(call => {
      if (call.actionId.endsWith('/capture/configure')) {
        enabled = true;
        return { ok: true, enabled };
      }
      if (call.actionId.endsWith('/capture/status')) return { ok: true, source, coverage, enabled };
      return { ok: true, source, items: [] };
    });
    const screen = await renderScreen(view(invoke, 'endpoints'));
    try {
      await settle();
      expect(screen.getTextContent()).toContain('Turn on capture');
      await screen.pressByTestIdAsync('capture-turn-on');
      await settle();
      expect(calls.some(call => call.actionId.endsWith('/capture/configure'))).toBe(true);
      expect(screen.findByTestId('capture-restart')).toBeNull();
      expect(screen.getTextContent()).toContain('If a service is still running from before Capture was turned on');
    } finally { screen.unmount(); }
  });

  it('is the one place that turns capture off and clears it: its menu turns the Project switch off and clears this checkout (Retry stays on the gaps line)', async () => {
    let enabled = true;
    const { invoke, calls } = machine((call) => {
      if (call.actionId.endsWith('/capture/configure')) {
        enabled = (call.input as { enabled: boolean }).enabled;
        return { ok: true, enabled };
      }
      if (call.actionId.endsWith('/capture/clear')) return { ok: true, source };
      if (call.actionId.endsWith('/capture/status'))
        return { ok: true, source, coverage: { lostObservations: 3, reason: 'store_busy' }, enabled };
      return { ok: true, source, items: [] };
    });
    const screen = await renderScreen(view(invoke, 'logs'));
    await settle();
    try {
      await screen.pressByTestIdAsync('capture-menu');
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
      // The gaps line carries Retry; the menu does not repeat it.
      expect(screen.findByTestId('capture-menu.retry')).toBeNull();
      await screen.pressByTestIdAsync('capture-menu');
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });

      await screen.pressByTestIdAsync('capture-menu');
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
      await screen.pressByTestIdAsync('capture-menu.clear');
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 400)); });
      await settle();
      expect(calls.find((call) => call.actionId.endsWith('/capture/clear'))?.input).toEqual({ source });

      await screen.pressByTestIdAsync('capture-menu');
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
      await screen.pressByTestIdAsync('capture-menu.turn-off');
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 400)); });
      await settle();
      const project = { serverId: 'home', machineId: 'laptop', projectId: 'billing-api' };
      expect(calls.filter((call) => call.actionId.endsWith('/capture/configure')).map((call) => call.input)).toEqual([
        { project, enabled: false },
      ]);
      expect(screen.findByTestId('capture-off')).not.toBeNull();
      expect(screen.findByTestId('capture-menu')).not.toBeNull();
    } finally {
      screen.unmount();
    }
  });

  it('keeps Turn on and restart waiting for approval, without restarting an unreviewed service', async () => {
    const { invoke } = machine((call) => {
      if (call.actionId.endsWith('/capture/configure'))
        return {
          kind: 'approval_request_created',
          artifactId: 'approval-capture-1',
          actionId: 'happier.telemetry/actions/capture/configure',
        };
      if (call.actionId.endsWith('/capture/status'))
        return { ok: true, source, coverage, enabled: false };
      return { ok: true, source, items: [] };
    });
    modal.spies.alert.mockClear();
    const run = vi.fn(async () => ({ status: 'succeeded' }));
    const screen = await renderScreen(view(invoke, 'logs', undefined, true, { name: 'billing-api', run }));
    await settle();
    try {
      expect(screen.getTextContent()).toContain('Turn on and restart');
      await screen.pressByTestIdAsync('capture-turn-on');
      await settle();
      expect(modal.spies.alert).not.toHaveBeenCalled();
      expect(screen.findByTestId('capture-approval')).not.toBeNull();
      // Nothing changed yet: the Project switch is still off until the approval runs.
      expect(screen.findByTestId('capture-off')).not.toBeNull();
      expect(run).not.toHaveBeenCalled();
    } finally {
      screen.unmount();
    }
  });

  // DBW review R4 #2: a wide Traces list always has a selection, the first request shown beside it until one is picked.
  it('shows the newest request beside the Traces list without a press, and the list keeps following capture', async () => {
    const at = Date.now();
    const request = (id: string, route: string, offset: number) => ({
      id, worktree: 'checkout-main', kind: 'span', source: 'otlp', at: at - offset, traceId: `trace-${id}`, spanId: id,
      durationMs: 40, serviceName: 'web', endpointMethod: 'GET', endpointRoute: route, httpStatusCode: 200,
    });
    const { invoke, calls } = machine((call) => {
      if (call.actionId.endsWith('/capture/status')) return { ok: true, source, coverage, enabled: true };
      if (call.actionId.endsWith('/capture/trace/get'))
        return { ok: true, source, traceId: 'trace-t1', summaries: [], repeatedQueries: [], slowChildSpans: [], logCorrelations: [] };
      return { ok: true, source, items: [request('t1', '/invoices/:id', 0), request('t2', '/login', 1000)] };
    });
    const screen = await renderScreen(view(invoke, 'traces'));
    try {
      await settle();
      await reportCollectionLayout(screen, 'telemetry.capture.traces', { width: 1000, height: 800 });
      await settle();
      expect(screen.findByTestId('telemetry.capture.trace.t1')).not.toBeNull();
      expect(screen.findByTestId('project-deployments.telemetry.request')).not.toBeNull();
      expect(calls.find((call) => call.actionId.endsWith('/capture/trace/get'))?.input)
        .toEqual(expect.objectContaining({ traceId: 'trace-t1' }));
      // The detail is the Collection's: no second way back of its own.
      expect(screen.findByTestId('project-deployments.telemetry.request.back')).toBeNull();
    } finally { await screen.unmount(); }
  });

  // Live R5 finding: the request shown beside the list stays while newer requests arrive above it.
  it('keeps the request it showed beside Traces when a newer request arrives', async () => {
    const at = Date.now();
    const request = (id: string, route: string, offset: number) => ({
      id, worktree: 'checkout-main', kind: 'span', source: 'otlp', at: at - offset, traceId: `trace-${id}`, spanId: id,
      durationMs: 40, serviceName: 'web', endpointMethod: 'GET', endpointRoute: route, httpStatusCode: 200,
    });
    const finite = machine((call) => {
      if (call.actionId.endsWith('/capture/status')) return { ok: true, source, coverage, enabled: true };
      if (call.actionId.endsWith('/capture/trace/get'))
        return { ok: true, source, traceId: (call.input as { traceId: string }).traceId, summaries: [], repeatedQueries: [], slowChildSpans: [], logCorrelations: [] };
      return { ok: true, source, items: [] };
    });
    let items = [request('t1', '/invoices/:id', 1000)];
    const capture = machine(() => ({ ok: true, source, items }));
    const transport = createTelemetryCaptureFixtureTransport(call =>
      call.actionId.endsWith('/capture/status') ? finite.invoke(call) : capture.invoke(call));
    const screen = await renderScreen(view(finite.invoke, 'traces', transport));
    try {
      await settle();
      await reportCollectionLayout(screen, 'telemetry.capture.traces', { width: 1000, height: 800 });
      await settle();
      items = [request('t0', '/login', 0), ...items];
      await act(async () => transport.invalidate());
      await settle();
      expect(screen.findByTestId('telemetry.capture.trace.t0')).not.toBeNull();
      expect(finite.calls.filter((call) => call.actionId.endsWith('/capture/trace/get')).map((call) => (call.input as { traceId: string }).traceId))
        .toEqual(['trace-t1']);
    } finally { await screen.unmount(); }
  });

  // DBW review R5 M2: the time window stands over the list, never over one request pushed on a phone.
  it('keeps the time window over the Traces list and drops it over a request pushed on a phone', async () => {
    const at = Date.now();
    const item = { id: 't1', worktree: 'checkout-main', kind: 'span', source: 'otlp', at, traceId: 'trace-t1', spanId: 't1',
      durationMs: 40, serviceName: 'web', endpointMethod: 'GET', endpointRoute: '/invoices/:id', httpStatusCode: 200 };
    const { invoke } = machine((call) => {
      if (call.actionId.endsWith('/capture/status')) return { ok: true, source, coverage, enabled: true };
      if (call.actionId.endsWith('/capture/trace/get'))
        return { ok: true, source, traceId: 'trace-t1', summaries: [], repeatedQueries: [], slowChildSpans: [], logCorrelations: [] };
      return { ok: true, source, items: [item] };
    });
    const screen = await renderScreen(view(invoke, 'traces'));
    try {
      await settle();
      await reportCollectionLayout(screen, 'telemetry.capture.traces', { width: 358, height: 800 });
      await settle();
      expect(screen.findByTestId('capture-window:hour')).not.toBeNull();
      await screen.pressByTestIdAsync('telemetry.capture.trace.t1');
      await settle();
      expect(screen.findByTestId('project-deployments.telemetry.request')).not.toBeNull();
      expect(screen.findByTestId('capture-window:hour')).toBeNull();
    } finally { await screen.unmount(); }
  });

  // DBW R6 (specimen finding): a needed restart says what to do, not only why.
  it('says to restart the dev servers when capture changed while they ran', async () => {
    const { invoke } = machine((call) => call.actionId.endsWith('/capture/status')
      ? { ok: true, source, coverage, enabled: true, restartRequired: true }
      : { ok: true, source, items: [] });
    const screen = await renderScreen(view(invoke, 'endpoints'));
    try {
      await settle();
      expect(screen.findByTestId('capture-restart')).not.toBeNull();
      expect(screen.getTextContent()).toMatch(/Restart the dev servers to capture their requests\..*Capture changed while they were running/);
    } finally { await screen.unmount(); }
  });

  it('does not ask for a restart to capture while recording is off', async () => {
    const { invoke } = machine((call) => call.actionId.endsWith('/capture/status')
      ? { ok: true, source, coverage, enabled: false, restartRequired: true }
      : { ok: true, source, items: [] });
    const screen = await renderScreen(view(invoke, 'endpoints'));
    try {
      await settle();
      expect(screen.findByTestId('capture-restart')).toBeNull();
      expect(screen.getTextContent()).not.toContain('Restart the dev servers to capture');
    } finally { await screen.unmount(); }
  });

  it('offers Restart from the selected service capture', async () => {
    const { invoke } = machine(call => call.actionId.endsWith('/capture/status')
      ? { ok: true, source, coverage, enabled: true, restartRequired: true }
      : { ok: true, source, items: [] });
    const run = vi.fn(async () => ({ status: 'succeeded' }));
    const screen = await renderScreen(view(invoke, 'logs', undefined, true, { name: 'billing-api', run }));
    try {
      await settle();
      expect(screen.findByTestId('capture-restart-action')?.props.accessibilityLabel).toBe('Restart');
      await screen.pressByTestIdAsync('capture-restart-action');
      expect(run).toHaveBeenCalledOnce();
    } finally { await screen.unmount(); }
  });

  it('withdraws the Restart prompt when status fails to refresh after a service restart', async () => {
    let restarted = false;
    const { invoke } = machine(call => {
      if (!call.actionId.endsWith('/capture/status')) return { ok: true, source, items: [] };
      if (restarted) throw new Error('Status transport unavailable');
      return { ok: true, source, coverage, enabled: true, restartRequired: true };
    });
    const run = async () => {
      restarted = true;
      return { status: 'succeeded' };
    };
    const screen = await renderScreen(view(invoke, 'logs', undefined, true, { name: 'billing-api', run }));
    try {
      await settle();
      await screen.pressByTestIdAsync('capture-restart-action');
      await settle();
      expect(screen.findByTestId('capture-unavailable')).not.toBeNull();
      expect(screen.findByTestId('capture-restart-action')).toBeNull();
    } finally { await screen.unmount(); }
  });

  it('keeps captured logs and offers Retry when Capture Status cannot refresh after restart', async () => {
    let restarted = false;
    let statusUnavailable = true;
    const log = { id: 'one-log', worktree: 'checkout-main', kind: 'log', source: 'otlp', at: 300,
      severityNumber: 9, serviceName: 'billing-api', bodyPrefix: 'billing ready', bodyPrefixTruncated: false };
    const { invoke } = machine(call => {
      if (!call.actionId.endsWith('/capture/status')) return { ok: true, source, items: [log] };
      if (restarted && statusUnavailable) throw new Error('Status transport unavailable');
      return { ok: true, source, coverage, enabled: true, ...(restarted ? {} : { restartRequired: true }) };
    });
    const run = async () => {
      restarted = true;
      return { status: 'succeeded' };
    };
    const screen = await renderScreen(view(invoke, 'logs', undefined, true, { name: 'billing-api', run }));
    try {
      await settle();
      expect(screen.getTextContent()).toContain('billing ready');
      await screen.pressByTestIdAsync('capture-restart-action');
      await settle();
      expect(screen.getTextContent()).toContain('billing ready');
      expect(screen.findByTestId('capture-stale')).not.toBeNull();
      expect(screen.findByTestId('capture-failure-details')).not.toBeNull();
      expect(screen.findByTestId('capture-restart-action')).toBeNull();
      expect(screen.findByTestId('capture-unavailable')).toBeNull();
      statusUnavailable = false;
      await screen.pressByTestIdAsync('capture-stale-action');
      await settle();
      expect(screen.getTextContent()).toContain('billing ready');
      expect(screen.findByTestId('capture-stale')).toBeNull();
      expect(screen.findByTestId('capture-restart-action')).toBeNull();
    } finally { await screen.unmount(); }
  });

  it('shows that Endpoints is waiting for its first request when capture is empty', async () => {
    const { invoke } = machine(call => call.actionId.endsWith('/capture/status')
      ? { ok: true, source, coverage, enabled: true }
      : { ok: true, source, items: [] });
    const screen = await renderScreen(view(invoke, 'endpoints'));
    try {
      await settle();
      expect(screen.getTextContent(), 'New Endpoints capture shows the waiting state').toContain('Waiting for the first request');
      expect(screen.getTextContent(), 'New Endpoints capture tells people how to make a request').toContain('Open the app and its requests appear here');
      expect(screen.getTextContent()).not.toContain('Requests without a route template appear in Traces.');
    } finally { await screen.unmount(); }
  });

  it('directs people to Traces when no endpoint has a route template, and still offers to open the app', async () => {
    const request = { id: 'plain-http', worktree: 'checkout-main', kind: 'span', source: 'otlp', at: Date.now(),
      traceId: 'plain-http-trace', spanId: 'root', spanKind: 2, serviceName: 'web', httpStatusCode: 500 };
    const { invoke } = machine(call => call.actionId.endsWith('/capture/status')
      ? { ok: true, source, coverage, enabled: true }
      : call.actionId.endsWith('/capture/traces/list')
        ? { ok: true, source, items: [request] }
        : { ok: true, source, items: [], hasCapturedRequests: true });
    const open = vi.fn(async () => undefined);
    const screen = await renderScreen(view(invoke, 'endpoints', undefined, true, undefined,
      { name: 'web', address: 'localhost:3000', open }));
    try {
      await settle();
      expect(screen.findByTestId('capture-empty-endpoints')).not.toBeNull();
      expect(screen.getTextContent()).toContain('Traces');
      expect(screen.findByTestId('capture-open-app')?.props.accessibilityLabel).toBe('Open localhost:3000');
      expect(screen.getTextContent()).not.toMatch(/Capture on/);
      await screen.pressByTestIdAsync('capture-open-app');
      expect(open).toHaveBeenCalledOnce();
      await screen.update(view(invoke, 'traces'));
      await settle();
      expect(screen.findByTestId('telemetry.capture.trace.plain-http')).not.toBeNull();
    } finally { await screen.unmount(); }
  });

  // D12 (REV5-P5P6-1209): the selected occurrence's own supervisor fault replaces the ordinary empty capture.
  describe('the selected occurrence\'s fault', () => {
    const emptyCapture = () => machine(call => call.actionId.endsWith('/capture/status')
      ? { ok: true, source, coverage, enabled: true }
      : { ok: true, source, items: [] });
    const fault = (state: 'failed' | 'unhealthy') => ({ state, serviceName: 'billing-api', diagnosticCode: 'process_exit',
      recovery: { kind: 'reviewOutput' as const, label: 'Review output', lines: ['Error: Cannot find module ./config/billing.json'] } });

    it.each([
      ['failed', 'billing-api isn’t running'],
      ['unhealthy', 'billing-api isn’t responding'],
    ] as const)('says a %s occurrence is not capturing, with the reason it reported, instead of waiting', async (state, title) => {
      const { invoke } = emptyCapture();
      const screen = await renderScreen(view(invoke, 'logs', undefined, true, undefined, undefined, fault(state)));
      try {
        await settle();
        expect(screen.findByTestId('capture-fault')).not.toBeNull();
        expect(screen.getTextContent()).toContain(title);
        expect(screen.findByTestId('capture-waiting')).toBeNull();
        expect(screen.findByTestId('capture-window:hour')).toBeNull();
        await screen.pressByTestIdAsync('capture-fault-details-toggle');
        expect(screen.getTextContent()).toContain('process_exit');
        // What the server printed is output: the existing "Review output" disclosure, closed until asked for, never body prose.
        expect(screen.getTextContent()).not.toContain('Error: Cannot find module ./config/billing.json');
        await screen.pressByTestIdAsync('capture-fault-output-toggle');
        expect(screen.getTextContent()).toContain('Error: Cannot find module ./config/billing.json');
      } finally { await screen.unmount(); }
    });

    it('shows the output the failed server reported and offers to start it again, through the existing restart', async () => {
      const { invoke } = emptyCapture();
      const run = vi.fn(async () => ({ status: 'succeeded' }));
      const screen = await renderScreen(view(invoke, 'logs', undefined, true, { name: 'billing-api', run }, undefined, fault('failed')));
      try {
        await settle();
        // The reported line is the card's own "Review output" disclosure, one press away, not under Technical details.
        expect(screen.getTextContent()).toContain('Review output');
        await screen.pressByTestIdAsync('capture-fault-output-toggle');
        expect(screen.getTextContent()).toContain('Error: Cannot find module ./config/billing.json');
        await screen.pressByTestIdAsync('capture-fault-restart');
        expect(run).toHaveBeenCalledOnce();
      } finally { await screen.unmount(); }
    });

    it('keeps one failed server\'s failure mark in a phone column instead of drawing the whole-surface failure scene', async () => {
      const { invoke } = emptyCapture();
      const screen = await renderScreen(
        <SurfaceStateSizeProvider size="phone">
          {view(invoke, 'logs', undefined, true, undefined, undefined, fault('failed'))}
        </SurfaceStateSizeProvider>,
      );
      try {
        await settle();
        expect(screen.findByTestId('capture-fault')).not.toBeNull();
        expect(screen.findAllHostsByTestId('scene-planet')).toHaveLength(0);
      } finally { await screen.unmount(); }
    });

    it('also replaces the wait for a first request on Endpoints', async () => {
      const { invoke } = emptyCapture();
      const screen = await renderScreen(view(invoke, 'endpoints', undefined, true, undefined, undefined, fault('failed')));
      try {
        await settle();
        expect(screen.findByTestId('capture-fault')).not.toBeNull();
        expect(screen.findByTestId('capture-waiting')).toBeNull();
      } finally { await screen.unmount(); }
    });

    it('leaves a sibling that reports no fault ordinary', async () => {
      const { invoke } = emptyCapture();
      const screen = await renderScreen(view(invoke, 'traces'));
      try {
        await settle();
        expect(screen.findByTestId('capture-fault')).toBeNull();
        expect(screen.findByTestId('capture-waiting')).not.toBeNull();
      } finally { await screen.unmount(); }
    });

    it('keeps the lines a faulted occurrence did capture', async () => {
      const { invoke } = machine(call => call.actionId.endsWith('/capture/status')
        ? { ok: true, source, coverage, enabled: true }
        : { ok: true, source, items: [{ id: 'l1', worktree: 'checkout-main', kind: 'log', source: 'otlp', at: 300, serviceName: 'billing-api', severityNumber: 17, bodyPrefix: 'billing failed', bodyPrefixTruncated: false }] });
      const screen = await renderScreen(view(invoke, 'logs', undefined, true, undefined, undefined, fault('failed')));
      try {
        await settle();
        expect(screen.findByTestId('capture-fault')).toBeNull();
      } finally { await screen.unmount(); }
    });
  });

  // A running service whose capture listeners died with the old daemon: the row says so, and so does Logs, instead of
  // "Capture on" or an empty-capture card that says it is waiting for requests.
  describe('a service whose capture listeners were lost with the old daemon', () => {
    const lost = { state: 'listenersLost' as const, serviceName: 'billing-api', diagnosticCode: 'launch_listeners_lost', recovery: null };
    const body = 'Happier restarted since this service was started with capture. Captured calls may fail until you restart it.';
    const line = { id: 'l1', worktree: 'checkout-main', kind: 'log', source: 'otlp', at: 300, serviceName: 'billing-api', severityNumber: 17, bodyPrefix: 'billing failed', bodyPrefixTruncated: false };

    it('says captured calls may fail, with Restart, instead of waiting for a first request', async () => {
      const { invoke } = machine(call => call.actionId.endsWith('/capture/status')
        ? { ok: true, source, coverage, enabled: true } : { ok: true, source, items: [] });
      const run = vi.fn(async () => ({ status: 'succeeded' }));
      const screen = await renderScreen(view(invoke, 'endpoints', undefined, true, { name: 'billing-api', run }, undefined, lost));
      try {
        await settle();
        const text = screen.getTextContent();
        expect(text).toContain('Restart billing-api');
        expect(text).toContain(body);
        expect(screen.findByTestId('capture-empty-endpoints')).toBeNull();
        expect(screen.findByTestId('capture-waiting')).toBeNull();
        expect(text).not.toContain('Capture on');
        await screen.pressByTestIdAsync('capture-listeners-lost-action');
        expect(run).toHaveBeenCalledOnce();
      } finally { await screen.unmount(); }
    });

    it('does not say Capture on over the lines it did capture', async () => {
      const { invoke } = machine(call => call.actionId.endsWith('/capture/status')
        ? { ok: true, source, coverage, enabled: true } : { ok: true, source, items: [line] });
      const screen = await renderScreen(view(invoke, 'logs', undefined, true, { name: 'billing-api', run: vi.fn() }, undefined, lost));
      try {
        await settle();
        const text = screen.getTextContent();
        expect(text).toContain(body);
        expect(text).toContain('billing failed');
        expect(text).not.toContain('Capture on');
      } finally { await screen.unmount(); }
    });
  });

  // DBW review R6 N1: the time window stands over a list; a capture that did not answer has none to apply it to.
  it('offers no time window over a capture that did not answer', async () => {
    const { invoke } = machine((call) => {
      if (call.actionId.endsWith('/capture/status')) return { ok: true, source, coverage, enabled: true };
      throw Object.assign(new Error('unavailable'), { code: 'telemetry_unavailable' });
    });
    const screen = await renderScreen(view(invoke, 'endpoints'));
    try {
      await settle();
      expect(screen.findByTestId('capture-unavailable')).not.toBeNull();
      expect(screen.findByTestId('capture-window:hour')).toBeNull();
    } finally { await screen.unmount(); }
  });

  // DBW review R6 N2: a stale view says its state once, on its line, not "Capture on" beside "isn't answering".
  it('says a stale capture once: the line, and no "Capture on" beside it', async () => {
    let fail = false;
    const finite = machine((call) => call.actionId.endsWith('/capture/status')
      ? { ok: true, source, coverage, enabled: true } : { ok: true, source, items: [] });
    const capture = machine(() => {
      if (fail) throw Object.assign(new Error('unavailable'), { code: 'telemetry_unavailable' });
      return { ok: true, source, items: [{
        serviceName: 'web', method: 'GET', route: '/invoices/:id', requestCount: 3, errorCount: 0,
        errorRate: 0, totalDurationMs: 600, databaseTimeMs: 400,
      }] };
    });
    const transport = createTelemetryCaptureFixtureTransport(call =>
      call.actionId.endsWith('/capture/status') ? finite.invoke(call) : capture.invoke(call));
    const screen = await renderScreen(view(finite.invoke, 'endpoints', transport));
    try {
      await settle();
      expect(screen.findByTestId('telemetry.capture.endpoint.GET /invoices/:id')).not.toBeNull();
      fail = true;
      await act(async () => transport.invalidate());
      await settle();
      expect(screen.findByTestId('capture-stale')).not.toBeNull();
      expect(screen.findByTestId('telemetry.capture.endpoint.GET /invoices/:id')).not.toBeNull();
      expect(screen.getTextContent()).not.toMatch(/Capture on/);
      expect(screen.getTextContent().match(/last read/g)?.length ?? 0).toBeLessThanOrEqual(1);
    } finally { await screen.unmount(); }
  });

  // DBW review R4 #7: gaps are said once, in the person's terms, with Retry beside them.
  it('says capture has gaps once, without the store code, and retries from that line', async () => {
    const { invoke, calls } = machine((call) => {
      if (call.actionId.endsWith('/capture/configure')) return { ok: true, enabled: true };
      if (call.actionId.endsWith('/capture/status'))
        return { ok: true, source, coverage: { lostObservations: 5791, reason: 'store_busy' }, enabled: true };
      return { ok: true, source, items: [] };
    });
    const transport = createTelemetryCaptureFixtureTransport(invoke, () => ({ lostObservations: 11, reason: 'store_busy' }));
    const screen = await renderScreen(view(invoke, 'logs', transport));
    try {
      await settle();
      const line = screen.findByTestId('capture-gaps');
      expect(line).not.toBeNull();
      expect(screen.getTextContent()).not.toMatch(/store.busy|\b11\b|5791/);
      expect(screen.findByTestId('capture-status')?.props.children ?? null).toBeNull();
      const requestCount = calls.length;
      await screen.pressByTestIdAsync('capture-gaps-action');
      await settle();
      const retried = calls.slice(requestCount);
      expect(retried.some(call => call.actionId.endsWith('/capture/status'))).toBe(true);
      expect(retried.some(call => call.actionId.endsWith('/capture/configure'))).toBe(false);
    } finally { await screen.unmount(); }
  });

  // DBW review R4 #7: an unanswered read is said in the body alone, in capture's own words.
  it('does not say "Capture on" above a capture that did not answer', async () => {
    const { invoke } = machine((call) => {
      if (call.actionId.endsWith('/capture/status')) return { ok: true, source, coverage, enabled: true };
      throw Object.assign(new Error('unavailable'), { code: 'telemetry_unavailable' });
    });
    const screen = await renderScreen(view(invoke, 'endpoints'));
    try {
      await settle();
      expect(screen.findByTestId('capture-unavailable')).not.toBeNull();
      expect(screen.findByTestId('capture-status')?.props.children ?? null).toBeNull();
      expect(screen.getTextContent()).not.toMatch(/Telemetry/);
    } finally { await screen.unmount(); }
  });

  // DBW review R4 #6: a phone row says the figures the table's columns hold, the failure in its tone.
  it('recomposes an Endpoints row on a phone to its route and its figures', async () => {
    const { invoke } = machine((call) => call.actionId.endsWith('/capture/status')
      ? { ok: true, source, coverage, enabled: true }
      : { ok: true, source, items: [{
          serviceName: 'web', method: 'GET', route: '/api/invoices', requestCount: 38, errorCount: 9,
          errorRate: 9 / 38, totalDurationMs: 38 * 22, databaseTimeMs: 38 * 5,
        }, {
          serviceName: 'web', method: 'GET', route: '/invoices/:id', requestCount: 1, errorCount: 0,
          errorRate: 0, totalDurationMs: 198, databaseTimeMs: 150,
        }] });
    const screen = await renderScreen(view(invoke, 'endpoints'));
    try {
      await settle();
      await reportCollectionLayout(screen, 'telemetry.capture.endpoints', { width: 358, height: 800 });
      await settle();
      const text = screen.getTextContent();
      // DBW review R6 N3: the failed count leads the line on its own (the only part in the failure tone); the figures stay quiet.
      expect(text).toMatch(/9 failed\s*·\s*web\s*·\s*38 requests · 22\s?ms · 23% in database/);
      // DBW review R5 M6: one request is "1 request".
      expect(text).toMatch(/(^|[^0-9])1 request · /);
      expect(text).not.toMatch(/(^|[^0-9])1 requests/);
    } finally { await screen.unmount(); }
  });
});
