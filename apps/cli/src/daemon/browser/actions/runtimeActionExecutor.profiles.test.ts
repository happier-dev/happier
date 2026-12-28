import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { expect, it } from 'vitest';
import { createActionExecutor, MachineLiveStreamStartRequestV1Schema, type ActionExecutorDeps, type MachineLiveStreamReceiptV1 } from '@happier-dev/protocol';
import { createBrowserDaemonRuntimeActionExecutor } from './runtimeActionExecutor';
import { createBrowserDaemonControlRoutes } from '../control/routes';
import { createBrowserDaemonControlBroker } from '../control/broker';
import { createExtensionBridgeControlAdapter } from '../extensionBridge/extensionBridgeBrokerAdapter';
import { createExtensionCdpControlTransport } from '../extensionBridge/extensionCdpControlTransport';
import { readMachineResourcesPolicyV1SnapshotFromMetadata } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import { createBrowserDaemonViewDiscovery } from '../control/viewDiscovery';
import { createBrowserProfileStore } from '../profiles/store';
import { createBrowserStoragePartitionOwner } from '../storage/partitions';
import { createBrowserSidecarCdpControlAdapter } from '../sidecar/controlAdapter';
import type {
  BrowserSidecarCdpEventCapableTransport,
  BrowserSidecarCdpEventSubscriber,
} from '../sidecar/controlAdapter';
import { createProductBrowserSidecarControlAdapterFactory } from '../sidecar/productSource';
import { createBrowserSidecarLaunchOwnerControlAdapterFactory } from '../sidecar/launchOwner';
import { createSidecarCdpDiagnosticsRuntime } from '../sidecar/diagnostics/runtime';
import { createBrowserDiagnosticsDaemonStore } from '../diagnostics/store';
import { createBrowserDiagnosticsRoutes } from '../diagnostics/routes';
import { createBrowserCdpScreencastProducer } from '../capture/cdpScreencast';
import { registerBrowserLiveCapture } from '../capture/registration';
import { createMachineLiveStreamCaptureRegistry } from '../../peer/mediation/stream/captureRegistry';
import { browserViewKey } from '@happier-dev/protocol/browser/view/key';
import { createBrowserAutomationDaemonService } from '../automation/service';
import { createBrowserAutomationCdpAdapter } from '../automation/adapters/cdp';
import { createControlAdapterAutomationTransport } from '../automation/adapters/controlBridge';
import { createDaemonMachineLiveStreamCaptureAdapter, type MachineLiveStreamCaptureSession } from '../../peer/mediation/stream/captureAdapter';
import { BrowserEventBatchV1Schema, type BrowserEventBatchV1 } from '@happier-dev/protocol/browser/events/v1';

const fixtureSource = new URL('../../../../../../packages/tests/src/testkit/actionExecutorBoundary.ts', import.meta.url).href;
const { createActionExecutorBoundaryFixture }: {
  createActionExecutorBoundaryFixture(overrides: Partial<ActionExecutorDeps>): ActionExecutorDeps;
} = await import(fixtureSource);

function createProfileRuntime(
  profiles: ReturnType<typeof createBrowserProfileStore>,
  transport: BrowserSidecarCdpEventCapableTransport,
  readMachineResourcesPolicy?: Parameters<typeof createProductBrowserSidecarControlAdapterFactory>[0]['readMachineResourcesPolicy'],
) {
  return createProductBrowserSidecarControlAdapterFactory({ platform: 'linux', profileStore: profiles, readMachineResourcesPolicy,
    resolveManagedCandidate: async () => ({ source: 'managedBrowserPackage', executablePath: '/managed/chrome',
      discoveryKind: 'managedRuntime', available: true, provenance: { origin: 'managed_package',
        pinnedVersion: '127.0.6533.88', channel: 'stable', integrityDigest: `sha256:${'a'.repeat(64)}`, license: 'BSD-3-Clause' } }),
    createLaunchOwnerFactory: input => createBrowserSidecarLaunchOwnerControlAdapterFactory({ ...input,
      // Chromium processes and CDP are the only substituted boundaries.
      spawnProcess: () => {
        const child = new EventEmitter();
        const stderr = new PassThrough();
        return Object.assign(child, { pid: 84, stderr, stdio: [null, null, stderr, new PassThrough(), new PassThrough()],
          kill: () => { child.emit('exit', 0, 'SIGTERM'); return true; } });
      },
      connectTransport: async () => {
        const subscriptions = new Set<() => void>();
        return { transport: { ...transport,
          // This engine only ends by signal.
          dispatchBrowserCommand: async command => {
            if (command.method === 'Browser.close') throw new Error('fixture_refused');
            return await transport.dispatchBrowserCommand!(command);
          }, ...(transport.subscribeCdpEvents ? { subscribeCdpEvents: (listener: BrowserSidecarCdpEventSubscriber) => {
          const unsubscribe = transport.subscribeCdpEvents!(listener);
          subscriptions.add(unsubscribe);
          return () => { subscriptions.delete(unsubscribe); unsubscribe(); };
        } } : {}) }, dispose: () => { for (const unsubscribe of subscriptions) unsubscribe(); subscriptions.clear(); } };
      },
    }),
  })({ machineId: 'machine' });
}

it.each([false, true])('retains the logical view through a real profile restart and closes only on failure (%s)', async failReplacement => {
  const root = await mkdtemp(join(tmpdir(), 'happier-profile-replacement-'));
  const profiles = createBrowserProfileStore({ storageRootDirectory: root,
    partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: root }) });
  await profiles.registerPersistentProfile({ profileId: 'work', displayName: 'Work', storageMode: 'user', owner: { kind: 'user', id: 'work' } });
  let opens = 0;
  let releaseOpen!: () => void;
  let enteredOpen!: () => void;
  const pendingOpen = new Promise<void>(resolve => { releaseOpen = resolve; });
  const opening = new Promise<void>(resolve => { enteredOpen = resolve; });
  const cdpListeners = new Set<BrowserSidecarCdpEventSubscriber>();
  const commands: Array<{ targetId: string; method: string }> = [];
  const runtime = await createProfileRuntime(profiles, {
    openPage: async () => {
      if (++opens === 3) { enteredOpen(); await pendingOpen; if (failReplacement) throw new Error('CDP open failed'); }
      return { targetId: `page-${opens}`, sessionId: `cdp-${opens}` };
    }, dispatchPageCommand: async command => {
      commands.push(command);
      return command.method === 'Runtime.evaluate' ? { result: { value: { editable: true, inputMode: 'text', multiline: false, secret: false } } } : {};
    },
    dispatchBrowserCommand: async () => ({ success: true }),
    subscribeCdpEvents: listener => { cdpListeners.add(listener); return () => { cdpListeners.delete(listener); }; },
  });
  if (!runtime.ok || !runtime.contextCapture) throw new Error('Managed Browser fixture unavailable');
  const capture = runtime.contextCapture;
  if (!capture.getNavigationState || !capture.subscribeCdpEvents || !capture.subscribeViewLifecycle) {
    throw new Error('Managed Browser diagnostics fixture unavailable');
  }
  const diagnosticsStore = createBrowserDiagnosticsDaemonStore({ machineId: 'machine' });
  const diagnostics = createSidecarCdpDiagnosticsRuntime({
    ownerAccountId: 'account', store: diagnosticsStore, isEnabled: () => true,
    contextCapture: { ...capture, getNavigationState: capture.getNavigationState, subscribeCdpEvents: capture.subscribeCdpEvents,
      subscribeViewLifecycle: capture.subscribeViewLifecycle },
  });
  const diagnosticsRoutes = createBrowserDiagnosticsRoutes({ store: diagnosticsStore });
  const view = { browserSessionId: 'session', viewId: 'view' };
  const producer = createBrowserCdpScreencastProducer({ contextCapture: runtime.contextCapture });
  const registry = createMachineLiveStreamCaptureRegistry();
  const automation = createBrowserAutomationDaemonService({ adapter: createBrowserAutomationCdpAdapter({
    transport: createControlAdapterAutomationTransport({ adapter: runtime.adapter, contextCapture: runtime.contextCapture }),
  }) });
  // Production installs the broker listener before capture registration.
  const broker = createBrowserDaemonControlBroker();
  broker.registerAdapter(runtime.adapter);
  const registration = registerBrowserLiveCapture({ registry, contextCapture: runtime.contextCapture, producer, automation: () => automation });
  const watchAbort = new AbortController();
  let inputSession: MachineLiveStreamCaptureSession | undefined;
  try {
    const control = createBrowserDaemonControlRoutes({ broker, profiles });
    const target = { kind: 'externalUrl', targetId: 'page', url: 'https://example.test' } as const;
    for (const viewId of ['view', 'other']) expect(await control.dispatchCommand({ kind: 'openView', commandId: `initial-${viewId}`,
      browserSessionId: 'session', viewId, platform: 'web', focus: true, target })).toMatchObject({ status: 'dispatched' });
    const source = registry.resolve({ sourceId: browserViewKey(view) });
    if (!source.ok) throw new Error('Live Browser source missing');
    const frames: string[][] = [[], []];
    const errors: unknown[] = [];
    for (const received of frames) expect(await producer.start({ view, purpose: 'humanViewer',
      onFrame: frame => received.push(frame.dataBase64), onError: error => errors.push(error) })).not.toBeNull();
    const emitFrame = (data: string, sessionId: string) => { for (const listener of [...cdpListeners]) listener({ method: 'Page.screencastFrame',
      sessionId, params: { sessionId: 1, data, metadata: { deviceWidth: 1280, deviceHeight: 800 } } }); };
    emitFrame('before', 'cdp-1');
    expect(frames).toEqual([['before'], ['before']]);
    const receipts: MachineLiveStreamReceiptV1[] = [];
    const metadata: BrowserEventBatchV1[] = [];
    const streamId = 'profile-viewer';
    const sourceId = browserViewKey(view);
    const startRequest = MachineLiveStreamStartRequestV1Schema.parse({ v: 1, streamId, sourceId,
      streamFamily: 'browser.streamed', sourceMachineId: 'machine', targetMachineId: 'viewer', routeKind: 'loopback_direct' });
    const startInputStream = () => createDaemonMachineLiveStreamCaptureAdapter(registry).start({ streamId,
      callerAuthority: 'present_user', startRequest, streamFamily: 'browser.streamed', sourceMachineId: 'machine',
      targetMachineId: 'viewer', caps: {}, startedAtMs: Date.now(), expiresAtMs: Date.now() + 60_000, nowMs: Date.now,
      applyControl: () => ({ ok: true }), emitReceipt: receipt => receipts.push(receipt), offerFrame: frame => {
        if (frame.payloadKind === 'metadata') metadata.push(BrowserEventBatchV1Schema.parse(JSON.parse(Buffer.from(frame.payloadBase64, 'base64').toString('utf8'))));
        return { ok: true };
      } });
    const inputStream = await startInputStream();
    if (!inputStream.ok) throw new Error(inputStream.reasonCode);
    inputSession = inputStream.session;
    const observed: import('@happier-dev/protocol').BrowserEventV1[] = [];
    runtime.contextCapture.subscribeBrowserEvents?.(event => observed.push(event));
    const daemon = createBrowserDaemonRuntimeActionExecutor({ control, featureGate: { isEnabled: () => true, refresh: async () => {} } });
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({ runtimeActionExecute: daemon }));
    const discovery = createBrowserDaemonViewDiscovery({ broker, captureRegistry: registry });
    const replacementBindings: string[] = [];
    const unsubscribeLifecycle = capture.subscribeViewLifecycle(event => {
      if (event.type === 'bound' && event.viewId === view.viewId) replacementBindings.push(event.viewId);
    });
    // Park before replacement: native unbind wakes this Watch before the held reopen settles.
    const inFlightWatch = discovery.watchViews({ browserSessionId: 'session', knownViewIds: ['view', 'other'], signal: watchAbort.signal });
    const selected = executor.execute('browser.profile.select', { machineId: 'machine', kind: 'openView', commandId: 'select',
      browserSessionId: 'session', viewId: 'view', platform: 'web', target, profileId: 'work' },
    { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home', runtimeAccountId: 'account',
      defaultSessionId: 'session', externalActionTarget: { kind: 'machine', machineId: 'machine' } });
    await opening;
    // A profile change preserves the logical tab but retires its admitted media occurrence.
    expect.soft(source.source.retirementSignal?.aborted).toBe(true);
    expect.soft(errors).toHaveLength(2);
    expect.soft(observed.filter(event => event.kind === 'viewClosed').map(event => event.viewId)).toEqual(['other']);
    expect.soft(control.listViews('session').map(view => view.viewId)).toEqual(['view']);
    const inFlightViews = await inFlightWatch;
    expect.soft(inFlightViews.filter(current => current.viewId === 'view')).toHaveLength(1);
    expect.soft(inFlightViews.flatMap(current => current.events)
      .filter(event => event.kind === 'viewClosed' && event.viewId === 'view')).toEqual([]);
    let replacementSnapshot: Awaited<ReturnType<typeof discovery.watchViews>> | undefined;
    const watched = discovery.watchViews({ browserSessionId: 'session', knownViewIds: ['view'], signal: watchAbort.signal })
      .then(views => { replacementSnapshot = views; }).catch(error => { if (!watchAbort.signal.aborted) throw error; });
    releaseOpen();
    const result = await selected;
    unsubscribeLifecycle();
    expect.soft(replacementBindings).toEqual(failReplacement ? [] : ['view']);
    if (failReplacement) {
      expect(result).toMatchObject({ ok: false, errorCode: 'adapter_unavailable' });
      expect(control.listViews('session')).toEqual([]);
      expect(observed.filter(event => event.kind === 'viewClosed').map(event => event.viewId)).toEqual(['other', 'view']);
      expect(source.source.retirementSignal?.aborted).toBe(true);
      expect(errors).toHaveLength(2);
    } else {
      expect(result).toMatchObject({ ok: true, result: { status: 'dispatched', events: expect.arrayContaining([
        expect.objectContaining({ kind: 'sessionCreated', profileId: 'work' }),
        expect.objectContaining({ kind: 'viewOpened', viewId: 'view' }),
      ]) } });
      expect(control.listViews('session')).toMatchObject([{ viewId: 'view', events: expect.arrayContaining([
        expect.objectContaining({ kind: 'sessionCreated', profileId: 'work' }),
      ]) }]);
      expect(observed.filter(event => event.kind === 'viewClosed').map(event => event.viewId)).toEqual(['other']);
      const replacementSource = registry.resolve({ sourceId });
      if (!replacementSource.ok) throw new Error('Replacement Browser source missing');
      expect(replacementSource.source.sourceOccurrenceId).not.toBe(source.source.sourceOccurrenceId);
      expect(replacementSource.source.retirementSignal?.aborted).toBe(false);
      await expect.poll(() => replacementSnapshot).toMatchObject([{ viewId: 'view',
        sourceOccurrenceId: replacementSource.source.sourceOccurrenceId }]);
      await watched;
      emitFrame('not-admitted', 'cdp-3');
      expect(frames).toEqual([['before'], ['before']]);
      for (const received of frames) expect(await producer.start({ view, purpose: 'humanViewer',
        onFrame: frame => received.push(frame.dataBase64), onError: error => errors.push(error) })).not.toBeNull();
      await inputSession.stop();
      const replacementInput = await startInputStream();
      if (!replacementInput.ok) throw new Error(replacementInput.reasonCode);
      inputSession = replacementInput.session;
      emitFrame('after', 'cdp-3');
      expect(frames).toEqual([['before', 'after'], ['before', 'after']]);
      expect(errors).toHaveLength(2);
      for (const event of [{ kind: 'viewport', target: 'page', sequence: 1, width: 390, height: 844, deviceScaleFactor: 2 },
        { kind: 'editableProbe', target: 'page', sequence: 2, x: 0.5, y: 0.5 }] as const) {
        expect(inputSession.applySidebandControl?.({ v: 1, kind: 'browser_input', sourceId, streamId,
          eventId: `replacement:${event.kind}`, controlEpoch: automation.getStatus(view).controlEpoch, event })).toEqual({ ok: true });
      }
      await expect.poll(() => commands.some(command => command.targetId === 'page-3' && command.method === 'Emulation.setDeviceMetricsOverride')).toBe(true);
      await expect.poll(() => metadata.some(batch => batch.editableTarget?.editable === true)).toBe(true);
      expect(receipts.filter(receipt => receipt.reasonCode === 'human_input_failed')).toEqual([]);
      const readDiagnostics = { ...view, navigationGeneration: capture.getNavigationState?.(view)?.navigationGeneration ?? 0 };
      for (const listener of [...cdpListeners]) listener({ method: 'Runtime.consoleAPICalled', sessionId: 'cdp-3',
        params: { type: 'log', args: [{ type: 'string', value: 'replacement page' }] } });
      expect.soft((await diagnosticsRoutes.readViewSnapshot(readDiagnostics)).snapshot.events.filter(event => event.kind === 'console.entry'))
        .toHaveLength(1);
      const closingSnapshot = discovery.watchViews({ browserSessionId: 'session', knownViewIds: ['view'], signal: watchAbort.signal });
      expect(await control.dispatchCommand({ kind: 'closeView', commandId: 'close-selected', ...view })).toMatchObject({ status: 'dispatched' });
      expect(await closingSnapshot).toEqual(expect.arrayContaining([expect.objectContaining({ viewId: 'view',
        events: expect.arrayContaining([expect.objectContaining({ kind: 'viewClosed', viewId: 'view' })]),
      })]));
      expect(replacementSource.source.retirementSignal?.aborted).toBe(true);
      expect(errors).toHaveLength(4);
      expect(cdpListeners.size).toBe(0);
      expect((await diagnosticsRoutes.readViewSnapshot(readDiagnostics)).snapshot.events).toEqual([]);
    }
  } finally { watchAbort.abort(); releaseOpen(); await inputSession?.stop(); diagnostics.dispose(); registration.dispose(); await producer.dispose(); automation.dispose(); await runtime.dispose?.(); await rm(root, { recursive: true, force: true }); }
});

it('refuses an explicitly embedded browser open on the managed daemon before provisioning', async () => {
  let provisioned = false;
  const daemon = createBrowserDaemonRuntimeActionExecutor({
    featureGate: { isEnabled: () => true, refresh: async () => {} },
    provisionAutomationRuntime: async () => { provisioned = true; return 'ready'; },
  });
  expect(await daemon({ actionId: 'browser.view.open', input: {
    kind: 'openView', commandId: 'embedded', browserSessionId: 'session', viewId: 'view', platform: 'web',
    target: { kind: 'externalUrl', targetId: 'page', url: 'https://example.test' }, engineOverride: 'embedded',
  }, context: {} })).toMatchObject({ status: 'failed', error: { code: 'unsupported_command' } });
  expect(provisioned).toBe(false);
});

it('creates and deletes saved profiles through admitted Actions and retains them across store reloads', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-profile-action-'));
  try {
    const createStore = () => createBrowserProfileStore({ storageRootDirectory: root,
      partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: root }) });
    const profiles = createStore();
    const daemon = createBrowserDaemonRuntimeActionExecutor({
      control: createBrowserDaemonControlRoutes({ broker: createBrowserDaemonControlBroker(), profiles }),
      featureGate: { isEnabled: () => true, refresh: async () => {} },
    });
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({ runtimeActionExecute: daemon }));
    const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      serverId: 'home', runtimeAccountId: 'account',
      externalActionTarget: { kind: 'machine', machineId: 'machine' } } as const;
    const request = { machineId: 'machine', profileId: 'work', displayName: 'Work' };
    for (const profileId of ['../escape', 'CON']) {
      expect(await executor.execute('browser.profile.create', { ...request, profileId }, context))
        .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    }
    expect(await executor.execute('browser.profile.create', request, { ...context,
      surface: 'agent', authority: 'account_automation' })).toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
    expect(await profiles.listPersistentProfiles()).toEqual([]);
    expect(await executor.execute('browser.profile.create', request, context)).toMatchObject({ ok: true,
      result: { status: 'created', profile: { profileId: 'work', displayName: 'Work', storageMode: 'user' } } });
    expect(await createStore().listPersistentProfiles()).toMatchObject([{ profileId: 'work', displayName: 'Work' }]);
    expect(await executor.execute('browser.profile.create', { ...request, displayName: 'Overwrite' }, context))
      .toMatchObject({ ok: true, result: { status: 'unavailable', code: 'profile_exists' } });
    expect(await executor.execute('browser.profile.list', { machineId: 'machine' }, context)).toMatchObject({ ok: true,
      result: { status: 'ready', profiles: [{ profileId: 'work', displayName: 'Work' }] } });
    expect(await executor.execute('browser.profile.delete', { machineId: 'machine', profileId: 'work' }, context))
      .toMatchObject({ ok: true, result: { status: 'deleted', profileId: 'work' } });
    expect(await createStore().listPersistentProfiles()).toEqual([]);
    expect(await executor.execute('browser.profile.delete', { machineId: 'machine', profileId: 'work' }, context))
      .toMatchObject({ ok: true, result: { status: 'unavailable', code: 'profile_not_found' } });
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('refuses profile replacement without a process owner and keeps the original CDP view', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-profile-reopen-'));
  const adapter = createBrowserSidecarCdpControlAdapter({ browserSessionId: 'session', sidecarId: 'sidecar',
    // CDP is the process boundary; profile Actions, broker and view publication remain real.
    transport: { openPage: async () => ({ targetId: 'page' }), dispatchPageCommand: async () => ({}),
      dispatchBrowserCommand: async () => ({ success: true }) } });
  try {
    const profiles = createBrowserProfileStore({ storageRootDirectory: root,
      partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: root }) });
    await profiles.registerPersistentProfile({ profileId: 'work', storageMode: 'user', owner: { kind: 'user', id: 'work' } });
    const broker = createBrowserDaemonControlBroker();
    broker.registerAdapter(adapter);
    const control = createBrowserDaemonControlRoutes({ broker, profiles });
    const target = { kind: 'externalUrl', targetId: 'page', url: 'https://example.test' } as const;
    await control.dispatchCommand({ kind: 'openView', commandId: 'initial', browserSessionId: 'session',
      viewId: 'view', platform: 'web', focus: true, target });
    const daemon = createBrowserDaemonRuntimeActionExecutor({ control,
      featureGate: { isEnabled: () => true, refresh: async () => {} } });
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({ runtimeActionExecute: daemon }));
    const result = await executor.execute('browser.profile.select', { machineId: 'machine', kind: 'openView',
      commandId: 'select', browserSessionId: 'session', viewId: 'view', platform: 'web', target, profileId: 'work' },
    { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home',
      runtimeAccountId: 'account', defaultSessionId: 'session', externalActionTarget: { kind: 'machine', machineId: 'machine' } });
    expect(result).toMatchObject({ ok: false, errorCode: 'unsupported_command' });
    expect(control.listViews('session')).toMatchObject([{ viewId: 'view', target }]);
  } finally { adapter.dispose(); await rm(root, { recursive: true, force: true }); }
});

it('selects a saved profile through the process replacement owner and preserves refusal and failure outcomes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-profile-select-'));
  let dispose: (() => void | Promise<void>) | undefined;
  try {
    const profiles = createBrowserProfileStore({ storageRootDirectory: root,
      partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: root }) });
    await profiles.registerPersistentProfile({ profileId: 'work', storageMode: 'user', owner: { kind: 'user', id: 'work' } });
    const target = { kind: 'externalUrl', targetId: 'page', url: 'https://example.test' } as const;
    let openUnavailable = false;
    const openedUrls: string[] = [];
    const cdpListeners = new Set<BrowserSidecarCdpEventSubscriber>();
    const runtime = await createProfileRuntime(profiles, {
      openPage: async ({ url }) => {
        if (openUnavailable) throw new Error('CDP open unavailable');
        openedUrls.push(url);
        return { targetId: 'page', sessionId: 'cdp' };
      },
      dispatchPageCommand: async () => ({}), dispatchBrowserCommand: async () => ({ success: true }),
      subscribeCdpEvents: listener => { cdpListeners.add(listener); return () => { cdpListeners.delete(listener); }; },
    });
    if (!runtime.ok) throw new Error('Managed Browser fixture unavailable');
    dispose = runtime.dispose;
    const broker = createBrowserDaemonControlBroker();
    broker.registerAdapter(runtime.adapter);
    const control = createBrowserDaemonControlRoutes({ broker, profiles });
    const views = () => control.listViews('session');
    await control.dispatchCommand({ kind: 'openView', commandId: 'initial', browserSessionId: 'session', viewId: 'old', platform: 'web', focus: true, target });
    let sidecarEnabled = true;
    const daemon = createBrowserDaemonRuntimeActionExecutor({ control,
      featureGate: { isEnabled: feature => feature !== 'browser.sidecar' || sidecarEnabled, refresh: async () => {} } });
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({ runtimeActionExecute: daemon }));
    const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home',
      runtimeAccountId: 'account', defaultSessionId: 'session', externalActionTarget: { kind: 'machine', machineId: 'machine' } } as const;
    const request = { machineId: 'machine', kind: 'openView', commandId: 'select', browserSessionId: 'session',
      viewId: 'old', platform: 'web', target, profileId: 'missing' } as const;
    expect(await executor.execute('browser.profile.select', request, context)).toMatchObject({ ok: true,
      result: { status: 'unavailable', code: 'profile_not_found' } });
    expect(views().map(view => view.viewId)).toEqual(['old']);
    expect(await executor.execute('browser.profile.select', { ...request, profileId: 'work', viewId: 'absent' }, context))
      .toMatchObject({ ok: false, errorCode: 'view_not_found' });
    expect(views().map(view => view.viewId)).toEqual(['old']);
    expect(await executor.execute('browser.profile.select', { ...request, profileId: 'work', engineOverride: 'embedded' }, context))
      .toMatchObject({ ok: false, errorCode: 'unsupported_command' });
    expect(views().map(view => view.viewId)).toEqual(['old']);
    sidecarEnabled = false;
    expect(await executor.execute('browser.profile.select', { ...request, profileId: 'work' }, context))
      .toMatchObject({ ok: false, errorCode: 'runtime_action_disabled' });
    expect(views().map(view => view.viewId)).toEqual(['old']);
    sidecarEnabled = true;
    const followedUrl = 'https://example.test/followed';
    for (const listener of [...cdpListeners]) listener({ method: 'Page.frameNavigated', sessionId: 'cdp',
      params: { frame: { id: 'main', loaderId: 'followed', url: followedUrl } } });
    expect(runtime.contextCapture?.getNavigationState?.(request)?.currentUrl).toBe(followedUrl);
    expect(await executor.execute('browser.profile.select', { ...request, profileId: 'work',
      target: { kind: 'streamedBrowser', targetId: views()[0]!.sourceId, streamId: views()[0]!.sourceId,
        daemonView: { browserSessionId: 'session', viewId: 'old' } } }, context))
      .toMatchObject({ ok: true, result: { status: 'dispatched' } });
    expect(runtime.contextCapture?.resolveProfile?.({ browserSessionId: 'session', viewId: 'old' })).toMatchObject({ profileId: 'work' });
    expect(openedUrls).toEqual([target.url, followedUrl]);
    expect(views()[0]?.target).toEqual({ ...target, url: followedUrl });
    expect(views().map(view => view.viewId)).toEqual(['old']);
    openUnavailable = true;
    expect(await executor.execute('browser.profile.select', { ...request, profileId: 'work' },
      { ...context, actionRequestId: 'profile-sandbox-request' })).toMatchObject({ ok: false,
      errorCode: 'adapter_unavailable', requestId: 'profile-sandbox-request',
      failureCause: { phase: 'browser.profile.select', errorCode: 'adapter_unavailable' } });
    expect(views().filter(view => !view.events.some(event => event.kind === 'viewClosed'))).toEqual([]);
  } finally { await dispose?.(); await rm(root, { recursive: true, force: true }); }
});

it('moves the view only after the new browser opens it and leaves the sibling page recoverable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-engine-switch-'));
  const createStore = () => createBrowserProfileStore({ storageRootDirectory: root,
    partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: root }) });
  const profiles = createStore();
  let nextPage = 0;
  const nativeTransport = {
    openPage: async () => {
      const id = String(++nextPage);
      return { targetId: id, sessionId: id };
    },
    dispatchPageCommand: async () => ({}), dispatchBrowserCommand: async () => ({ success: true }),
  };
  const runtime = await createProfileRuntime(profiles, nativeTransport, () => readMachineResourcesPolicyV1SnapshotFromMetadata({
    metadata: { resourcesPolicyV1: { v: 1, processes: { browserMaxConcurrent: 1 } } },
    metadataVersion: 1, hasContentKey: true,
  }));
  if (!runtime.ok) throw new Error(runtime.errorCode);
  const scope = { requester: { actorAccountId: 'owner', custodianAccountId: 'owner' } };
  const broker = createBrowserDaemonControlBroker();
  const bridge = createExtensionCdpControlTransport({ custodianAccountId: 'owner' });
  const chrome = createExtensionBridgeControlAdapter({ bridge, custodianAccountId: 'owner', ownsView: broker.ownsView });
  broker.registerAdapter(chrome);
  broker.registerAdapter(runtime.adapter);
  let nextTab = 0;
  let refuseChrome = false;
  bridge.attachBridgeWriter(frame => {
    if (frame.kind === 'open_tab') {
      if (refuseChrome) bridge.handleIncomingBridgeMessage({ kind: 'bridge_reply', requestId: frame.requestId, ok: false,
        errorCode: 'adapter_unavailable', message: 'Test tab unavailable' });
      else bridge.handleIncomingBridgeMessage({ kind: 'bridge_reply', requestId: frame.requestId, ok: true,
        result: { targetId: `tab-${++nextTab}`, sessionId: `cdp-${nextTab}`, mine: true } });
    } else if (frame.kind === 'cdp_command' || frame.kind === 'close_tab') {
      bridge.handleIncomingBridgeMessage({ kind: 'bridge_reply', requestId: frame.requestId, ok: true,
        result: frame.kind === 'close_tab' ? { closed: true } : {} });
    }
  });
  const view = { browserSessionId: 'session', viewId: 'moving' };
  const sibling = { ...view, viewId: 'sibling' };
  const blocker = { browserSessionId: 'other', viewId: 'blocker' };
  const target = { kind: 'externalUrl', targetId: 'page', url: 'https://example.test/' } as const;
  const open = (identity: typeof view, commandId: string, engineOverride: 'managed' | 'userBrowser') =>
    broker.dispatchCommand({ ...identity, kind: 'openView', commandId, platform: 'web', focus: true, target, engineOverride }, scope);
  const close = (identity: typeof view, commandId: string) =>
    broker.dispatchCommand({ ...identity, kind: 'closeView', commandId }, scope);
  const focus = (identity: typeof view, commandId: string) =>
    broker.dispatchCommand({ ...identity, kind: 'focusView', commandId }, scope);
  const views = () => broker.listViews(view.browserSessionId, scope);
  try {
    bridge.handleIncomingBridgeMessage({ kind: 'hello', browser: 'chromium', capabilities: { cdpAutomation: true }, attachedTabs: [] });
    expect(await open(blocker, 'fill-capacity', 'managed')).toMatchObject({ status: 'dispatched' });
    expect(await open(view, 'open-chrome', 'userBrowser')).toMatchObject({ status: 'dispatched' });
    expect(await open(view, 'refuse-managed', 'managed')).toMatchObject({
      status: 'failed', error: { code: 'browser_limit_reached' },
    });
    expect.soft(await focus(view, 'focus-chrome')).toMatchObject({ status: 'dispatched', adapterKind: 'userBrowserExtension' });
    expect(await close(blocker, 'free-capacity')).toMatchObject({ status: 'dispatched' });
    expect(await open(sibling, 'open-sibling', 'managed')).toMatchObject({ status: 'dispatched' });
    expect(await open(view, 'move-to-managed', 'managed')).toMatchObject({ status: 'dispatched' });
    expect(await focus(view, 'focus-managed')).toMatchObject({ status: 'dispatched', adapterKind: 'chromiumSidecar' });
    expect(views()).toEqual(expect.arrayContaining([
      expect.objectContaining({ viewId: 'ext-view-tab-1', adapterKind: 'userBrowserExtension' }),
      expect.objectContaining({ ...sibling, adapterKind: 'chromiumSidecar' }),
    ]));
    refuseChrome = true;
    expect(await open(view, 'refuse-chrome', 'userBrowser')).toMatchObject({ status: 'failed' });
    expect(await focus(view, 'focus-after-refusal')).toMatchObject({ status: 'dispatched', adapterKind: 'chromiumSidecar' });
    refuseChrome = false;
    expect(await open(view, 'move-to-chrome', 'userBrowser')).toMatchObject({ status: 'dispatched' });
    expect(await focus(view, 'focus-destination')).toMatchObject({ status: 'dispatched', adapterKind: 'userBrowserExtension' });
    expect(await close(view, 'close-destination')).toMatchObject({ status: 'dispatched', adapterKind: 'userBrowserExtension' });
    expect.soft(views()).not.toContainEqual(expect.objectContaining(view));
    expect.soft(await broker.dispatchCommand({ ...view, kind: 'focusView', commandId: 'focus-closed' }, scope))
      .toMatchObject({ status: 'failed', error: { code: 'view_not_found' } });
    expect(views()).toContainEqual(expect.objectContaining(sibling));
    await runtime.dispose?.();
    const restarted = await createProfileRuntime(createStore(), nativeTransport);
    if (!restarted.ok) throw new Error(restarted.errorCode);
    try {
      expect(restarted.adapter.listTerminalViews?.(view.browserSessionId)).toMatchObject([
        { ...sibling, closedAfterRestart: sibling },
      ]);
    } finally { await restarted.dispose?.(); }
  } finally { chrome.dispose(); bridge.dispose(); await runtime.dispose?.(); await rm(root, { force: true, recursive: true }); }
});

it('offers only the retained page whose saved profile still exists after restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-retained-profile-'));
  const createStore = () => createBrowserProfileStore({
    storageRootDirectory: root, partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: root }),
  });
  let opens = 0;
  let runtime: Awaited<ReturnType<typeof createProfileRuntime>> | undefined;
  const transport: BrowserSidecarCdpEventCapableTransport = {
    openPage: async () => ({ targetId: `page-${++opens}`, sessionId: 'cdp' }),
    dispatchPageCommand: async () => ({}), dispatchBrowserCommand: async () => ({}),
  };
  const page = (profileId: string) => ({
    kind: 'openView', commandId: `open-${profileId}`, browserSessionId: `session-${profileId}`, viewId: 'view', profileId,
    platform: 'web', focus: true, target: { kind: 'externalUrl', targetId: profileId, url: `https://example.test/${profileId}` },
  } as const);
  try {
    const originalStore = createStore();
    runtime = await createProfileRuntime(originalStore, transport);
    if (!runtime.ok) throw new Error(runtime.errorCode);
    for (const id of ['work', 'personal']) {
      await originalStore.registerPersistentProfile({ profileId: id, displayName: id, storageMode: 'user', owner: { kind: 'user', id } });
      expect(await runtime.adapter.dispatchCommand(page(id))).toMatchObject({ status: 'dispatched' });
    }
    await runtime.dispose?.();
    const offlineStore = createStore();
    expect(await offlineStore.loadPersistentProfile('work')).not.toBeNull();
    await offlineStore.purgeForExplicitRequest({ profileIds: ['work'] });
    const restartedStore = createStore();
    runtime = await createProfileRuntime(restartedStore, transport);
    if (!runtime.ok) throw new Error(runtime.errorCode);
    const broker = createBrowserDaemonControlBroker();
    broker.registerAdapter(runtime.adapter);
    const routes = createBrowserDaemonControlRoutes({ broker, profiles: restartedStore });
    expect.soft(routes.listViews('session-work')).toEqual([]);
    expect.soft(await restartedStore.readRetainedSessionPages()).toMatchObject([{ browserSessionId: 'session-personal' }]);
    const survivor = routes.listViews('session-personal');
    expect(survivor).toMatchObject([{ viewId: 'view', closedAfterRestart: page('personal') }]);
    const reopen = survivor[0]?.closedAfterRestart;
    if (!reopen) throw new Error('Retained page missing');
    expect(await routes.dispatchCommand(reopen)).toMatchObject({ status: 'dispatched' });
  } finally {
    if (runtime?.ok) await runtime.dispose?.();
    await rm(root, { recursive: true, force: true });
  }
});
