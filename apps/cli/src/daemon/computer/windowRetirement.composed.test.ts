import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { DaemonComputerActionExecuteResponseV1Schema } from '@happier-dev/protocol/computer/v1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { RpcHandler } from '@/api/rpc/types';
import { registerDaemonComputerHandler } from '@/rpc/handlers/daemonComputer';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createUnavailableRuntimeActionExecutor } from '@happier-dev/protocol/actions/executor/dispatch';
import type { MachineLiveStreamReceiptV1 } from '@happier-dev/protocol/machines/peer/mediation/stream/receipts';
import { createMachineLiveStreamCaptureRegistry } from '../peer/mediation/stream/captureRegistry';
import { createComputerRoutes } from './routes';
import { captureResult, native, target as cuaTarget } from './driver/nativeComputerBoundary.testkit';

const spawnNative = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async original => ({
  ...await original<typeof import('node:child_process')>(),
  spawn: spawnNative,
}));

await import('../../../../ui/sources/dev/vitestSetup');
const { createActionExecutorBoundaryFixture } = await import('../../../../ui/sources/dev/testkit/fixtures/actionExecutorBoundary');
const { createComputerRuntimeActionExecutor } = await import('../../../../ui/sources/sync/domains/computer/actions/runtimeActionExecutor');
const { getComputerSessionProjection, publishComputerStreamReceipt, subscribeToComputerSourceRetirement } =
  await import('../../../../ui/sources/sync/domains/computer/computerControlClient');
const { registerVoiceVisualFeature } = await import('../../../../ui/sources/voice/visual/registerVoiceVisualFeature');

const machineId = 'machine';
const accountScope = { serverId: 'home', accountId: 'requester' };
const scope = { serverId: accountScope.serverId, machineId,
  source: { kind: 'machine-person', personId: accountScope.accountId } } as const;
const agentTarget = { kind: 'window', displayId: ':73', pid: 42, windowId: 'atspi:1.42:/window/1' } as const;
const window = { id: agentTarget.windowId, pid: agentTarget.pid, title: 'Editor', app_name: 'Editor',
  bounds: { x: 0, y: 0, width: 1, height: 1 } };
const image = { data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  format: 'png', width: 1, height: 1, scale_factor: 1 };
const permission = { state: 'granted' };

type Scenario = {
  order: string;
  first: string;
  nativeCode?: string;
  holdReceipt?: boolean;
  closed: boolean;
  provider?: 'agent-desktop' | 'cua';
  windowOmitted?: boolean;
  shareStays?: boolean;
};
it.each<Scenario>([
  { order: 'stream first', first: 'stream', nativeCode: 'WINDOW_NOT_FOUND', closed: true },
  { order: 'status succeeds before stream', first: 'status-then-stream', nativeCode: 'APP_NOT_FOUND', closed: true },
  { order: 'capture failure emits the stream receipt first', first: 'capture', nativeCode: 'APP_NOT_FOUND', closed: true },
  { order: 'capture reply arrives first', first: 'capture', nativeCode: 'WINDOW_NOT_FOUND', holdReceipt: true, closed: true },
  { order: 'typed status failure emits the stream receipt first', first: 'status', nativeCode: 'WINDOW_NOT_FOUND', closed: true },
  { order: 'typed status reply arrives first', first: 'status', nativeCode: 'APP_NOT_FOUND', holdReceipt: true, closed: true },
  { order: 'typed selection reply arrives first', first: 'selection', nativeCode: 'WINDOW_NOT_FOUND', holdReceipt: true, closed: true },
  { order: 'Agent Desktop stream first sees an omitted window whose screenshot fails otherwise', first: 'stream-omission', nativeCode: 'CAPTURE_UNAVAILABLE', windowOmitted: true, shareStays: true, closed: false },
  { order: 'capture reports a different target', first: 'mismatch', nativeCode: 'TARGET_MISMATCH', holdReceipt: true, closed: false },
  { order: 'Agent Desktop refresh first sees an omitted window whose screenshot fails otherwise', first: 'omission', nativeCode: 'CAPTURE_UNAVAILABLE', windowOmitted: true, closed: false },
  { order: 'the person stops sharing', first: 'person-stop', closed: false },
  { order: 'the person chooses a different window', first: 'replacement', closed: false },
  { order: 'Voice stops sharing', first: 'voice-stop', closed: false },
  { order: 'the requester loses Machine access', first: 'access-loss', closed: false },
  { order: 'Agent Desktop stream confirms an omitted window closed', first: 'stream', nativeCode: 'WINDOW_NOT_FOUND', windowOmitted: true, closed: true },
  { order: 'Agent Desktop selection refresh confirms an omitted window closed', first: 'omission', nativeCode: 'WINDOW_NOT_FOUND', windowOmitted: true, holdReceipt: true, closed: true },
  { order: 'Agent Desktop capture confirms an omitted window closed', first: 'capture', nativeCode: 'WINDOW_NOT_FOUND', windowOmitted: true, holdReceipt: true, closed: true },
  { order: 'Agent Desktop selection refresh preserves an omitted window that still captures', first: 'omission', windowOmitted: true, shareStays: true, closed: false },
  { order: 'Agent Desktop stream preserves an omitted window that still captures', first: 'stream-omission', windowOmitted: true, shareStays: true, closed: false },
  { order: 'Cua stream receives the typed refusal for an omitted window', provider: 'cua', first: 'stream', nativeCode: 'window_id_not_found', windowOmitted: true, closed: true },
  { order: 'Cua selection refresh receives the typed refusal for an omitted window', provider: 'cua', first: 'omission', nativeCode: 'window_id_not_found', windowOmitted: true, holdReceipt: true, closed: true },
  { order: 'Cua capture receives the typed refusal for an omitted window', provider: 'cua', first: 'capture', nativeCode: 'window_id_not_found', windowOmitted: true, holdReceipt: true, closed: true },
  { order: 'Cua selection refresh preserves an omitted window that still captures', provider: 'cua', first: 'omission', windowOmitted: true, shareStays: true, closed: false },
  { order: 'Cua selection refresh keeps a text-only refusal neutral', provider: 'cua', first: 'omission', nativeCode: 'text-only', windowOmitted: true, closed: false },
])('handles the admitted Voice share when $order', async ({
  first, nativeCode, holdReceipt, closed, provider = 'agent-desktop', windowOmitted, shareStays,
}) => {
  const target = provider === 'cua' ? cuaTarget : agentTarget;
  const replacement = { ...agentTarget, windowId: 'atspi:1.42:/window/2' };
  let failingCommand: string | undefined;
  let omitted = false;
  const directlyReadTargets: Array<string | number> = [];
  spawnNative.mockImplementation((_path: string, [command, flag, windowId]: string[]) => {
    if (omitted && command === 'screenshot' && flag === '--window-id') directlyReadTargets.push(windowId);
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough() });
    queueMicrotask(() => {
      const data = command === 'list-windows' ? [...(omitted ? [] : [window]), { ...window, id: replacement.windowId }]
        : command === 'list-displays' ? []
        : command === 'permissions' ? { accessibility: permission, screen_recording: permission }
        : command === 'snapshot' ? { complete: true, window, tree: { role: 'window', children: [] } }
        : image;
      const response = command === failingCommand
        ? { ok: false, error: { code: nativeCode, disposition: { delivery: 'not_delivered', retry: 'safe' } } }
        : { ok: true, data };
      child.stdout.end(JSON.stringify({ version: '2.5', ...response }));
      child.emit('close', 0);
    });
    return child;
  });

  native.call.mockImplementation(async ({ name, arguments: args }) => {
    switch (name) {
      case 'list_windows': return { structuredContent: { windows: omitted ? [] : [{
        pid: cuaTarget.pid, window_id: cuaTarget.windowId, title: 'Editor',
      }] } };
      case 'get_screen_size': return { structuredContent: { width: 800, height: 600, scale_factor: 1 } };
      case 'check_permissions': return { structuredContent: { x11: true, xsend_event: true } };
      case 'get_window_state':
        if (omitted) {
          expect(args.pid).toBe(cuaTarget.pid);
          directlyReadTargets.push(Number(args.window_id));
        }
        if (failingCommand !== 'screenshot') return captureResult();
        if (nativeCode === 'text-only') return { isError: true, content: [{ type: 'text', text: 'Window target is stale' }] };
        return { isError: true, structuredContent: { code: nativeCode, pid: cuaTarget.pid, window_id: cuaTarget.windowId } };
      default: throw new Error(`Unexpected Cua command: ${name}`);
    }
  });

  const registry = createMachineLiveStreamCaptureRegistry();
  const routes = createComputerRoutes({
    machineId, defaultDisplayId: target.displayId, registry, executablePath: `/managed/${provider}`,
    resolveProviderSettings: () => ({ defaultProvider: provider, enabledProviders: [provider] }),
    requesterHost: { custodianAccountId: 'owner', installationId: 'installation',
      readHomeServerIdentityId: async () => accountScope.serverId,
      prepareNativeOperation: async () => { throw new Error('Manage admission uses the owner display'); } },
  });
  const machineAdmission = { actorAccountId: accountScope.accountId, custodianAccountId: 'owner', machineId,
    installationId: 'installation', role: 'manage', encryptionMode: 'plain' } as const;
  const handlers = new Map<string, RpcHandler>();
  registerDaemonComputerHandler({ registerHandler(method, handler) { handlers.set(method, handler as RpcHandler); } },
    { resolveComputer: () => routes });
  const executeOnMachine = handlers.get(RPC_METHODS.DAEMON_COMPUTER_ACTION_EXECUTE);
  if (!executeOnMachine) throw new Error('Expected the Computer RPC');
  const executor = createActionExecutor(createActionExecutorBoundaryFixture({
    runtimeActionExecute: createComputerRuntimeActionExecutor({
      fallback: createUnavailableRuntimeActionExecutor(),
      executeOnMachine: async ({ actionId, input, signal }) => DaemonComputerActionExecuteResponseV1Schema.parse(
        await executeOnMachine({ actionId, input }, { callerAuthority: 'present_user', machineAdmission,
          verifyMachineAdmissionCurrent: async () => true, signal: signal ?? new AbortController().signal }),
      ).result,
    }),
  }));
  const projection = getComputerSessionProjection(scope, executor.execute);
  const { client } = projection;
  const attempt = new AbortController();
  const feature = await registerVoiceVisualFeature({
    attemptId: 'window-retirement', signal: attempt.signal, readAccountScope: () => accountScope,
  });
  const unsubscribe = projection.subscribe(() => {});
  try {
    if (!feature.available) throw new Error('Expected the bundled Voice visual feature');
    const selected = await client.selectTarget(target);
    if (!selected.ok || !selected.value.sourceId) throw new Error(JSON.stringify(selected));
    const { sourceId } = selected.value;
    await projection.refresh();
    expect(projection.getSnapshot().status?.sourceId).toBe(sourceId);
    await feature.reviewComputerShare({ source: { machineId, provider, target }, access: 'see', processingDestination: 'Voice' }, {
      sourceId, signal: attempt.signal,
      accountLifetime: { scope: accountScope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
      onShared: share => subscribeToComputerSourceRetirement(scope, sourceId, share.signal, reason => feature.retireComputerShare(share, reason)),
    }).share();
    expect(feature.readComputerShare()?.sourceId).toBe(sourceId);
    expect(feature.readComputerWindowClosed()).toBe(false);

    const receipt = Promise.withResolvers<MachineLiveStreamReceiptV1>();
    const owned = registry.list().find(entry => entry.sourceId === sourceId);
    if (!owned?.computer) throw new Error('Expected the daemon-owned source');
    const streamId = 'window-viewer';
    const viewer = await owned.adapter.start({
      streamId, streamFamily: 'screen', sourceMachineId: machineId, targetMachineId: machineId, caps: {},
      startRequest: { v: 1, streamId, streamFamily: 'screen', sourceId, codecId: 'image.frame.v1',
        routeKind: 'loopback_direct', sourceMachineId: machineId, targetMachineId: machineId },
      startedAtMs: 0, expiresAtMs: 60_000, nowMs: () => 0,
      offerFrame: () => ({ ok: true }), applyControl: () => ({ ok: true }),
      emitReceipt(value) {
        if (value.terminal !== true) return;
        receipt.resolve(value);
        if (!holdReceipt) publishComputerStreamReceipt(scope, sourceId, value);
      },
    });
    if (!viewer.ok) throw new Error(viewer.reasonCode);
    try {
      if (first === 'status-then-stream') {
        await projection.refresh();
        expect(feature.readComputerShare()?.sourceId).toBe(sourceId);
      }
      omitted = windowOmitted === true;
      switch (first) {
        case 'stream':
        case 'status-then-stream':
          failingCommand = 'screenshot';
          viewer.session.applySidebandControl?.({ v: 1, streamId, sourceId, eventId: 'next', kind: 'request_keyframe' });
          await receipt.promise;
          break;
        case 'capture':
          failingCommand = 'screenshot';
          expect.soft(await client.observe({ target, sourceId })).toMatchObject({ ok: false, code: 'target_not_found' });
          break;
        case 'status':
        case 'selection':
          failingCommand = first === 'status' ? 'permissions' : 'list-windows';
          await projection.refresh();
          expect(projection.getSnapshot().failure).toBe('target_not_found');
          break;
        case 'stream-omission':
          if (nativeCode) failingCommand = 'screenshot';
          viewer.session.applySidebandControl?.({ v: 1, streamId, sourceId, eventId: 'next', kind: 'request_keyframe' });
          expect.soft((await receipt.promise).reasonCode).toBe('capture_unavailable');
          expect.soft(feature.readComputerShare()?.sourceId).toBe(sourceId);
          break;
        case 'mismatch':
          failingCommand = 'screenshot';
          expect(await client.observe({ target, sourceId })).toMatchObject({ ok: false, code: 'target_mismatch' });
          break;
        case 'omission':
          if (nativeCode) failingCommand = 'screenshot';
          await projection.refresh();
          if (closed) expect.soft(projection.getSnapshot().failure).toBe('target_not_found');
          else expect.soft(projection.getSnapshot().selection?.sourceId).toBe(shareStays ? sourceId : undefined);
          break;
        case 'person-stop':
          expect(await client.stopSharing({ target, sourceId, provider })).toMatchObject({ ok: true, value: { status: 'dispatched' } });
          break;
        case 'replacement':
          expect(await client.selectTarget(replacement)).toMatchObject({ ok: true, value: { selectedTarget: replacement } });
          break;
        case 'voice-stop':
          feature.stopSharing();
          expect((await client.getTarget())).toMatchObject({ ok: true, value: { sourceId } });
          failingCommand = 'screenshot';
          viewer.session.applySidebandControl?.({ v: 1, streamId, sourceId, eventId: 'late-close', kind: 'request_keyframe' });
          await receipt.promise;
          break;
        case 'access-loss':
          expect(await routes.releaseRequesterSelections({ requesterAccountId: accountScope.accountId })).toEqual({ kind: 'settled' });
          break;
      }
      // Check the first delivered signal before releasing any delayed terminal receipt.
      if (shareStays) expect.soft(feature.readComputerShare()?.sourceId).toBe(sourceId);
      else expect.soft(feature.readComputerShare()).toBeNull();
      expect.soft(feature.readComputerWindowClosed()).toBe(closed);
      if (windowOmitted) expect.soft(directlyReadTargets).toEqual([target.windowId]);
      if (closed && first === 'stream') expect((await receipt.promise).reasonCode).toBe('target_not_found');
      if (first === 'capture' || first === 'status' || first === 'selection' || first === 'mismatch' || (first === 'omission' && closed)) {
        expect(owned.computer.isClosed()).toBe(true);
        expect(registry.list().some(entry => entry.sourceId === sourceId)).toBe(false);
        const terminal = await receipt.promise;
        expect(terminal.reasonCode).toBe(first === 'mismatch' ? 'target_mismatch' : 'target_not_found');
        if (holdReceipt) {
          publishComputerStreamReceipt(scope, sourceId, terminal);
          expect(feature.readComputerWindowClosed()).toBe(closed);
        }
      }
    } finally { await viewer.session.stop(); }
  } finally {
    unsubscribe();
    attempt.abort();
    await routes.dispose();
  }
});
