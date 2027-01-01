import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActionExecutor, getActionSpec, type ActionId } from '@happier-dev/protocol';
import { COMPUTER_RECORDING_ACTION_IDS_V1 as recordingIds } from '@happier-dev/protocol/actions/actionIds';
import { ComputerRecordingCapturePreparedV1Schema } from '@happier-dev/protocol/computer/recording';
import { PreparedTransferRpcRequestV1Schema } from '@happier-dev/protocol/machines/transfer/preparedTransferRpcV1';
import { buildActionExecutorContextForRpc } from '@/rpc/handlers/_actionDispatchAdapter';
import { createComputerRoutes } from './routes';
import { createComputerCaptureSource } from './source';
import { createComputerRecording } from './recording';
import { native, target, captureResult } from './driver/nativeComputerBoundary.testkit';
import { createMachineLiveStreamCaptureRegistry } from '../peer/mediation/stream/captureRegistry';
import { createDaemonRuntimeActionExecutor } from '../runtimeActionExecutor';
import { createFfmpegBrowserRecordingStreamFrameEncoderFactory } from '../recording/ffmpegStreamEncoder';
import { combineRecordingStorageOwners, RecordingSaveError } from '../recording/service';
import { createDirectTransferServerLifecycle } from '@/machines/transfer/directTransferServerLifecycle';

import { mp4HeaderFixture, writeH264EncoderProbeFixture } from '@/daemon/recording/h264Encoder.testkit';

vi.mock('node:child_process', async importOriginal => {
  const { stubH264EncoderProbe } = await import('@/daemon/recording/h264Encoder.testkit');
  return stubH264EncoderProbe(await importOriginal<typeof import('node:child_process')>());
});

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, rm: vi.fn(actual.rm) };
});

afterEach(() => { vi.restoreAllMocks(); });

async function setup(encoder: 'available' | 'unavailable' | 'failed' | 'stop-failed' = 'available',
  beforeEncoderFinish: () => Promise<void> = async () => {}, singleFrame = false, failSave = false,
  holdEncoder?: (path: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'happier-computer-recording-'));
  const transfers = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
  const binary = encoder === 'unavailable' ? null : await writeH264EncoderProbeFixture(directory);
  const registry = createMachineLiveStreamCaptureRegistry();
  const source = createComputerCaptureSource({ sessionId: 'session', target, executablePath: '/managed/cua-driver' });
  let liveCaptures = 0;
  let captureStops = 0;
  let encoderKills = 0;
  registry.register({ sourceId: source.sourceId, streamFamily: 'screen', computer: source,
    adapter: singleFrame ? { start: async input => {
      input.offerFrame({ v: 1, streamId: input.streamId, sequence: 1, timestampMs: input.nowMs(),
        payloadKind: 'image_keyframe', payloadEncoding: 'binary_base64', payloadBase64: 'AQID', payloadSizeBytes: 3 });
      liveCaptures++;
      return { ok: true, session: { stop() { liveCaptures--; captureStops++; } } };
    } } : source.adapter,
    capabilities: { v: 1, sourceId: source.sourceId, sourceKind: 'screen', supportedCodecs: ['image.frame.v1'],
      inputMode: 'shared', sidebands: [], health: { status: 'available' } } });
  native.call.mockImplementation(async ({ name }) => name === 'get_window_state' ? captureResult()
    : name === 'list_windows' ? { structuredContent: { windows: [{ pid: target.pid, window_id: target.windowId, title: 'Editor' }] } }
    : { structuredContent: { x11: true, xsend_event: true } });
  const commits: Record<string, unknown>[] = [];
  let encodedFrames = 0;
  let encoderProcess: EventEmitter | undefined;
  // Only the encoder process is replaced; real stream capture, lifecycle, file persistence and Action dispatch run.
  const encoderFactory = createFfmpegBrowserRecordingStreamFrameEncoderFactory({ workingDirectory: directory,
    resolveFfmpegBinaryPath: async () => binary,
    spawnFfmpeg: (_binary, args) => {
      expect(args).toContain('image2pipe');
      const child = new EventEmitter();
      encoderProcess = child;
      const stdin = new Writable({ write(_chunk, _encoding, callback) { encodedFrames++; callback(); },
        final(callback) { void beforeEncoderFinish().then(() => writeFile(args.at(-1)!, mp4HeaderFixture))
          .then(() => { callback(); child.emit('close', encoder === 'stop-failed' ? 1 : 0, null); }, callback); } });
      const spawn = () => {
        if (encoder === 'failed') { child.emit('error', new Error('synthetic launch failure')); child.emit('close', -2, null); }
        else child.emit('spawn');
      };
      if (holdEncoder) void holdEncoder(args.at(-1)!).then(spawn);
      else queueMicrotask(spawn);
      return Object.assign(child, { stdin, kill: () => { encoderKills++; child.emit('close', null, 'SIGKILL'); return true; } });
    } });
  const routes = createComputerRoutes({ machineId: 'machine', registry, executablePath: '/managed/cua-driver', defaultDisplayId: target.displayId,
    recording: { workingDirectory: directory, encoderFactory,
      readTransferLifecycle: () => transfers,
      commitAttachment: async ({ meta }) => {
        if (failSave) throw new RecordingSaveError('workspace_write_failed');
        commits.push(JSON.parse(JSON.stringify(meta)));
      } } });
  const runtimeActionExecute = createDaemonRuntimeActionExecutor({ env: { NODE_ENV: 'test' },
    resolveRouteOwners: () => ({ computer: routes }), resolveServerFeaturesSnapshot: () => undefined });
  const executor = createActionExecutor({ runtimeActionExecute });
  const context = { authority: 'present_user' as const, surface: 'ui' as const, defaultSessionId: 'session',
    defaultSessionMachineId: 'machine', serverId: 'home', actionRequestId: 'computer-recording-invocation' };
  const invoke = (id: string, input: Record<string, unknown>, agent = false) => executor.execute(id as ActionId,
    { machineId: 'machine', sourceId: source.sourceId, ...input }, agent
      ? { ...context, authority: 'account_automation', surface: 'agent', bypassApprovals: true } : context);
  return { routes, source, registry, encoderFactory, commits, directory, invoke, executor, runtimeActionExecute, transfers, frames: () => encodedFrames,
    captureCounts: () => ({ liveCaptures, captureStops, encoderKills }),
    exitEncoder: () => encoderProcess?.emit('close', 1, null),
    async close() { await transfers.stop(); await routes.dispose(); await rm(directory, { recursive: true, force: true }); } };
}

describe('Computer recording through the real Action entry', () => {
  it.each(['takeover', 'handback', 'cancel', 'stop', 'view close', 'hold', 'surface close', 'committed'] as const)(
    'settles a held encoder start on %s without losing its stop handle', async interruption => {
      const entered = Promise.withResolvers<string>();
      const release = Promise.withResolvers<void>();
      const fixture = await setup('available', undefined, true, false, async path => {
        await writeFile(path, mp4HeaderFixture);
        entered.resolve(path);
        await release.promise;
      });
      const { source, registry, encoderFactory, directory } = fixture;
      const owner = createComputerRecording({ machineId: 'machine', registry, options: {
        encoderFactory, workingDirectory: directory, commitAttachment: async () => {},
      } });
      const { service } = owner;
      const control = source.inputControl;
      const starting = owner.start({ machineId: 'machine', sourceId: source.sourceId, retentionClass: 'preSend',
        mediaTarget: { sessionId: 'session', messageLocalId: 'interrupted-start' } }, source);
      try {
        const path = await entered.promise;
        const recordingId = service.getActiveRecordingForView(source)!.recordingId;
        if (interruption === 'committed') {
          const unsubscribe = service.subscribeStorageChanges(() => {
            if (service.getRecordingStatus(recordingId)?.status === 'recording') void control.takeOver();
          });
          release.resolve();
          const answer = await starting;
          unsubscribe();
          expect(answer).toMatchObject({ status: 'started', recording: { recordingId } });
          expect(fixture.captureCounts()).toEqual({ liveCaptures: 1, captureStops: 0, encoderKills: 0 });
          expect(await service.stopRecording({ recordingId })).toMatchObject({ status: 'finalized', recording: { recordingId } });
          expect(fixture.captureCounts()).toEqual({ liveCaptures: 0, captureStops: 1, encoderKills: 0 });
        } else {
          let retirement: Promise<unknown> | undefined;
          if (interruption === 'takeover' || interruption === 'handback') {
            await control.takeOver();
            if (interruption === 'handback') expect(control.handBack()).toBe(true);
          } else if (interruption === 'cancel') {
            retirement = service.cancelRecording({ recordingId, reason: 'user_canceled' });
          } else if (interruption === 'stop') {
            retirement = service.stopRecording({ recordingId });
          } else if (interruption === 'view close') {
            retirement = owner.closeSource(source.sourceId);
          } else if (interruption === 'hold') {
            retirement = control.beginConfidentialityHold();
          } else {
            retirement = control.close();
          }
          let settled = false;
          void retirement?.then(() => { settled = true; });
          await new Promise<void>(resolve => setImmediate(resolve));
          const retiredBeforeCaptureSettled = settled;
          release.resolve();
          const answer = await starting;
          await retirement;
          const fileRemains = await stat(path).then(() => true, error => {
            if (error.code !== 'ENOENT') throw error;
            return false;
          });
          expect({ ...fixture.captureCounts(), fileRemains, retiredBeforeCaptureSettled }).toEqual({
            liveCaptures: 0, captureStops: 1, encoderKills: 1, fileRemains: false,
            retiredBeforeCaptureSettled: false,
          });
          expect(answer).toMatchObject({ status: 'unavailable', reason: {
            code: interruption === 'cancel' || interruption === 'stop' || interruption === 'view close'
              ? 'browser_recording_not_active' : 'browser_recording_policy_denied',
          } });
          expect(service.getActiveRecordingForView(source)).toBeNull();
        }
      } finally {
        release.resolve();
        await starting.catch(() => undefined);
        await service.dispose();
        await fixture.close();
      }
    },
  );

  it('updates an already-open Computer viewer when the Agent starts and stops recording', async () => {
    const fixture = await setup();
    const statuses: Record<string, unknown>[] = [];
    try {
      const stream = await fixture.source.adapter.start({ streamId: 'viewer', streamFamily: 'screen',
        sourceMachineId: 'machine', targetMachineId: 'machine', caps: {},
        startRequest: { v: 1, streamId: 'viewer', streamFamily: 'screen', sourceId: fixture.source.sourceId,
          codecId: 'image.frame.v1', routeKind: 'loopback_direct', sourceMachineId: 'machine', targetMachineId: 'machine' },
        startedAtMs: 0, expiresAtMs: 60_000, nowMs: () => 0,
        offerFrame(frame) {
          if (frame.payloadKind === 'metadata') statuses.push(JSON.parse(Buffer.from(frame.payloadBase64, 'base64').toString()));
          return { ok: true };
        }, applyControl: () => ({ ok: true }), emitReceipt() {} });
      if (!stream.ok) throw new Error(stream.reasonCode);
      try {
        expect(statuses.at(-1)?.recording).toBeUndefined();
        const started = await fixture.invoke(recordingIds.start, { mediaTarget: { sessionId: 'session', messageLocalId: 'agent-recording' } }, true);
        expect(started).toMatchObject({ ok: true, result: { status: 'started' } });
        const recording = statuses.at(-1)?.recording;
        expect(recording).toMatchObject({ recordingId: expect.any(String), status: 'recording' });
        const recordingId = (recording as { recordingId: string }).recordingId;
        expect(await fixture.invoke(recordingIds.stop, { recordingId }, true)).toMatchObject({ ok: true, result: { status: 'finalized' } });
        expect(statuses.at(-1)?.recording).toMatchObject({ recordingId, status: 'finalized' });
      } finally { await stream.session.stop(); }
    } finally { await fixture.close(); }
  });

  it('delivers one save failure before the Computer viewer loses a closed window', async () => {
    const finishing = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const fixture = await setup('available', () => { finishing.resolve(); return finish.promise; }, false, true);
    const events: Array<{ recordingFailure?: unknown; terminal?: boolean }> = [];
    let windowClosed = false;
    try {
      await fixture.routes.closeSession('session');
      await expect(fixture.routes.dispatch('computer.target.select', { machineId: 'machine', target },
        { authority: 'present_user', surface: 'ui', defaultSessionId: 'session' })).resolves.toMatchObject({ selectedTarget: target });
      const source = fixture.registry.list().find(entry => entry.computer?.sourceId !== fixture.source.sourceId)?.computer;
      if (!source) throw new Error('Expected the selected source');
      const readNative = native.call.getMockImplementation();
      native.call.mockImplementation(async (...args) => windowClosed && args[0].name === 'get_window_state'
        ? { isError: true, structuredContent: { code: 'target_not_found' } } : await readNative?.(...args));
      const stream = await source.adapter.start({ streamId: 'viewer', streamFamily: 'screen',
        sourceMachineId: 'machine', targetMachineId: 'machine', caps: {},
        startRequest: { v: 1, streamId: 'viewer', streamFamily: 'screen', sourceId: source.sourceId,
          codecId: 'image.frame.v1', routeKind: 'loopback_direct', sourceMachineId: 'machine', targetMachineId: 'machine' },
        startedAtMs: 0, expiresAtMs: 60_000, nowMs: () => 0,
        offerFrame(frame) {
          if (frame.payloadKind === 'metadata') events.push(JSON.parse(Buffer.from(frame.payloadBase64, 'base64').toString()));
          return { ok: true };
        }, applyControl: () => ({ ok: true }), emitReceipt(receipt) { if (receipt.terminal) events.push({ terminal: true }); } });
      if (!stream.ok) throw new Error(stream.reasonCode);
      try {
        const started = await fixture.invoke(recordingIds.start, { sourceId: source.sourceId,
          mediaTarget: { sessionId: 'session', messageLocalId: 'window-closed' } });
        expect(started).toMatchObject({ ok: true, result: { status: 'started' } });
        windowClosed = true;
        await finishing.promise;
        try {
          expect.soft(stream.session.applySidebandControl?.({
            v: 1, streamId: 'viewer', sourceId: source.sourceId, eventId: 'late-key', kind: 'keyboard_key', key: 'a',
          })).toEqual({ ok: false, reasonCode: 'capture_stopped' });
        } finally { finish.resolve(); }
        await vi.waitFor(() => {
          expect(events.at(-1)).toEqual({ terminal: true });
          expect(fixture.registry.list()).toEqual([]);
        });
        expect(events.flatMap(event => event.recordingFailure ? [event.recordingFailure] : [])).toEqual([
          { recordingId: expect.any(String), status: 'failed', reason: 'media_persistence_failed', saveFailure: 'transcript_attach_failed' },
        ]);
      } finally { await stream.session.stop(); }
    } finally { finish.resolve(); await fixture.close(); }
  });

  it('ends a recording when its encoder exits without another frame and allows a new start', async () => {
    const fixture = await setup('available', undefined, true);
    try {
      const mediaTarget = { sessionId: 'session', messageLocalId: 'encoder-exited' };
      const start = () => fixture.invoke(recordingIds.start, { mediaTarget });
      const started = await start();
      expect(started).toMatchObject({ ok: true, result: { status: 'started' } });
      fixture.exitEncoder();
      await vi.waitFor(async () => {
        expect(await fixture.invoke(recordingIds.list, {})).toMatchObject({
          ok: true, result: [{ status: 'failed', outcomeReason: 'capture_failed' }],
        });
      });
      expect(await fixture.invoke(recordingIds.list, {})).toMatchObject({
        ok: true, result: [{ status: 'failed', outcomeReason: 'capture_failed' }],
      });
      expect(fixture.commits).toEqual([]);
      expect(await start()).toMatchObject({ ok: true, result: { status: 'started' } });
    } finally { await fixture.close(); }
  });

  it('prepares private standalone capture bytes for the same requester through the existing transfer', async () => {
    const fixture = await setup();
    const person = (actorAccountId: string) => buildActionExecutorContextForRpc({
      callerAuthority: 'present_user', localActionContext: { surface: 'ui' },
      machineAdmission: { actorAccountId, custodianAccountId: 'owner', role: 'manage', machineId: 'machine',
        installationId: 'installation', encryptionMode: 'plain' },
    });
    const requester = person('requester');
    try {
      await fixture.routes.closeSession('session');
      const selected = await fixture.routes.dispatch('computer.target.select', { machineId: 'machine', target }, requester);
      if (!selected || typeof selected !== 'object' || !('sourceId' in selected)) throw new Error('Selection failed');
      const selection = { machineId: 'machine', sourceId: selected.sourceId };
      const started = await fixture.routes.dispatch(recordingIds.start, { ...selection, destination: { kind: 'capture' } }, requester);
      if (!started || typeof started !== 'object' || !('recording' in started)) throw new Error('Start failed');
      const { recording: { recordingId } } = started as { recording: { recordingId: string } };
      const clip = { ...selection, recordingId };
      const request = { ...clip, destination: { kind: 'draft' } };
      expect(await fixture.routes.dispatch(recordingIds.attachToComposer, request, requester)).toMatchObject({
        ok: false, error: 'runtime_action_disabled:browser:browser_recording_not_finalized',
      });
      await fixture.routes.dispatch('computer.target.close', selection, requester);
      const machine = { machineId: 'machine' };
      const kept = { ...machine, recordingId };
      const keptRequest = { ...kept, destination: { kind: 'draft' } };
      expect(await fixture.executor.execute(recordingIds.list, machine, requester)).toMatchObject({
        ok: true, result: [{ recordingId, status: 'finalized' }],
      });
      expect(await fixture.executor.execute(recordingIds.list, machine, person('owner')))
        .toMatchObject({ ok: true, result: [] });
      for (const [actionId, request] of [[recordingIds.attachToComposer, keptRequest], [recordingIds.discard, kept]] as const) {
        expect(await fixture.routes.dispatch(actionId, request, person('owner')))
          .toMatchObject({ ok: false, errorCode: 'computer_recording_missing' });
      }
      const published = await fixture.executor.execute(recordingIds.attachToComposer, keptRequest, requester);
      expect(published).toMatchObject({ ok: true, result: { ok: true, status: 'capturePrepared', mimeType: 'video/mp4',
        prepared: { name: 'Computer recording.mp4', sizeBytes: mp4HeaderFixture.byteLength } } });
      if (!published.ok) throw new Error(published.error);
      const observed = getActionSpec(recordingIds.attachToComposer).projectObservationOutput?.(published.result) ?? published.result;
      expect(Object.keys(Object(observed))).not.toContain('prepared');
      expect(observed).toEqual({ ok: true, status: 'capturePrepared', mimeType: 'video/mp4' });
      const { prepared } = ComputerRecordingCapturePreparedV1Schema.parse(published.result);
      expect(fixture.transfers.clearPublishedTransfer(prepared.transferId, undefined, 'owner')).toBe(false);
      const destinationPath = join(fixture.directory, 'receiver.mp4');
      const receive = (accountId: string) => {
        const admission = { homeId: 'home', grantId: prepared.transferId, accountId };
        // The authenticated carrier is the boundary here. Its RPC ingress, manifest and chunk readers stay real.
        const fetchFn: typeof fetch = async (input, init) => {
          const request = new Request(input, init);
          const response = await fixture.transfers.requestPreparedTransfer(PreparedTransferRpcRequestV1Schema.parse({
            t: 'prepared_machine_transfer_v1', path: new URL(request.url).pathname, httpMethod: request.method,
            authorizationToken: request.headers.get('authorization')?.replace(/^Bearer /, ''),
            recipientPublicKeyBase64: request.headers.get('x-happier-transfer-recipient-public-key') ?? undefined,
            ...(request.body ? { body: await request.json() } : {}),
          }), admission);
          return new Response(response.body, { status: response.status,
            ...(response.contentType ? { headers: { 'content-type': response.contentType } } : {}) });
        };
        return fixture.transfers.requestPayloadFile({
          transferId: prepared.transferId, endpointCandidates: prepared.endpointCandidates, destinationPath,
          expectedSizeBytes: prepared.sizeBytes, expectedManifestHash: prepared.manifestHash,
          envelope: { format: 'finite_manifest_v1', admission }, fetchFn,
        });
      };
      await expect(receive('owner')).rejects.toThrow();
      await receive('requester');
      await expect(readFile(destinationPath)).resolves.toEqual(mp4HeaderFixture);
      expect(fixture.transfers.clearPublishedTransfer(prepared.transferId, undefined, 'requester')).toBe(true);
      await expect(receive('requester')).rejects.toThrow();
      expect(JSON.stringify(published)).not.toContain(fixture.directory);
      expect(fixture.commits).toEqual([]);
      expect(await fixture.routes.dispatch(recordingIds.discard, kept, requester)).toMatchObject({ status: 'discarded' });
      expect(await fixture.executor.execute(recordingIds.list, machine, requester)).toMatchObject({ ok: true, result: [] });
      expect(await fixture.routes.dispatch(recordingIds.attachToComposer, keptRequest, requester)).toMatchObject({
        ok: false, errorCode: 'computer_recording_missing',
      });
    } finally { await fixture.close(); }
  });

  it('finalizes a timed Computer capture through the ordinary Stop lifecycle', async () => {
    const finishing = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const fixture = await setup('available', () => {
      finishing.resolve();
      return finish.promise;
    });
    const requester = buildActionExecutorContextForRpc({
      callerAuthority: 'present_user', localActionContext: { surface: 'ui' },
      machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'owner', role: 'manage',
        machineId: 'machine', installationId: 'installation', encryptionMode: 'plain' },
    });
    try {
      await fixture.routes.closeSession('session');
      const selected = await fixture.routes.dispatch('computer.target.select', { machineId: 'machine', target }, requester);
      if (!selected || typeof selected !== 'object' || !('sourceId' in selected)) throw new Error('Selection failed');
      const selection = { machineId: 'machine', sourceId: selected.sourceId };
      const started = await fixture.executor.execute(recordingIds.start, {
        ...selection, destination: { kind: 'capture' }, durationMs: 100,
      }, {
        ...requester, authority: 'account_automation', surface: 'voice',
        voiceActionTransport: 'mounted_client', bypassApprovals: true,
        externalActionTarget: { kind: 'machine', machineId: 'machine' },
      });
      expect(started, JSON.stringify(started)).toMatchObject({ ok: true, result: { status: 'started' } });
      if (!started.ok) throw new Error(started.error);
      const { recording: { recordingId } } = started.result as { recording: { recordingId: string } };
      await finishing.promise;
      const manualStop = fixture.routes.dispatch(recordingIds.stop, { ...selection, recordingId }, requester);
      finish.resolve();
      await expect(manualStop).resolves.toMatchObject({ status: 'finalized' });
      expect(await fixture.routes.dispatch(recordingIds.status, { ...selection, recordingId }, requester))
        .toMatchObject({ status: 'finalized', outcomeReason: 'user_stopped' });
      const retained = fixture.routes.recordingStorage.getStorageRecording(recordingId);
      if (!retained) throw new Error('Finalized clip has no retained storage');
      await expect(readFile(retained.path)).resolves.toEqual(mp4HeaderFixture);
      expect(fixture.commits).toEqual([]);
    } finally { finish.resolve(); await fixture.close(); }
  });

  describe('a recording Voice started for a person', () => {
    const person = (actorAccountId: string) => buildActionExecutorContextForRpc({
      callerAuthority: 'present_user', localActionContext: { surface: 'ui' },
      machineAdmission: { actorAccountId, custodianAccountId: 'owner', role: 'manage', machineId: 'machine',
        installationId: 'installation', encryptionMode: 'plain' },
    });
    const byVoice = (actorAccountId: string) => ({ ...person(actorAccountId), authority: 'account_automation', surface: 'voice',
      voiceActionTransport: 'mounted_client', externalActionTarget: { kind: 'machine', machineId: 'machine' } } as const);
    async function startByVoice(fixture: Awaited<ReturnType<typeof setup>>) {
      await fixture.routes.closeSession('session');
      const selected = await fixture.routes.dispatch('computer.target.select', { machineId: 'machine', target }, person('requester'));
      if (!selected || typeof selected !== 'object' || !('sourceId' in selected)) throw new Error('Selection failed');
      const selection = { machineId: 'machine', sourceId: selected.sourceId };
      const started = await fixture.executor.execute(recordingIds.start, { ...selection, destination: { kind: 'capture' } },
        { ...byVoice('requester'), bypassApprovals: true });
      if (!started.ok) throw new Error(started.error);
      const { recording: { recordingId } } = started.result as { recording: { recordingId: string } };
      return { selection, clip: { ...selection, recordingId } };
    }

    it('stops for that person without asking, and for nobody else', async () => {
      const fixture = await setup();
      try {
        const { clip } = await startByVoice(fixture);
        expect(await fixture.executor.execute(recordingIds.stop, clip, byVoice('another-manager')))
          .toMatchObject({ ok: false, errorCode: 'computer_recording_missing' });
        expect(await fixture.executor.execute(recordingIds.stop, clip, byVoice('requester')))
          .toMatchObject({ ok: true, result: { status: 'finalized', recording: { recordingId: clip.recordingId } } });
      } finally { await fixture.close(); }
    });

    // Stop sharing in the viewer ends Voice's share, which stops the recording, and closes the target right after.
    it.each(['stop', 'close'] as const)('ends once when Stop sharing sends both and %s arrives first', async first => {
      const finishing = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      const keyDown = Promise.withResolvers<void>();
      const keyUp = Promise.withResolvers<void>();
      const fixture = await setup('available', () => { finishing.resolve(); return finish.promise; });
      const readNative = native.call.getMockImplementation()!;
      let held = false;
      const keys: unknown[] = [];
      native.call.mockImplementation(async request => {
        if (request.name !== 'press_key') return readNative(request);
        keys.push(request.arguments.key);
        if (request.arguments.key === 'a') {
          held = true;
          keyDown.resolve();
          await keyUp.promise;
          held = false;
        }
        return { structuredContent: { effect: 'unverifiable' } };
      });
      try {
        const { selection, clip } = await startByVoice(fixture);
        const actor = person('requester');
        const capture = await fixture.executor.execute('computer.capture', selection, actor);
        expect(capture).toMatchObject({ ok: true, result: { status: 'captured' } });
        if (!capture.ok) throw new Error(capture.error);
        const { captureId } = capture.result as { captureId: string };
        const press = (key: string) => fixture.executor.execute('computer.input',
          { ...selection, captureId, operation: { kind: 'press', key } }, actor);
        const early = press('a');
        await keyDown.promise;
        expect(held).toBe(true);
        const stop = () => fixture.executor.execute(recordingIds.stop, clip, actor);
        const stopped = first === 'stop' ? stop() : undefined;
        if (stopped) await finishing.promise;
        const closed = fixture.executor.execute('computer.target.close', selection, actor);
        await new Promise<void>(resolve => setImmediate(resolve));
        const late = press('b');
        expect.soft(await late).toMatchObject({ ok: false, errorCode: 'closed' });
        keyUp.resolve();
        expect.soft(await early).toMatchObject({ ok: true, result: { status: 'interrupted', completion: 'known',
          inputResult: { status: 'dispatched' } } });
        expect(held).toBe(false);
        await finishing.promise;
        expect.soft(await press('c')).toMatchObject({ ok: false, errorCode: 'closed' });
        expect.soft(keys).toEqual(['a']);
        const stopAnswer = stopped ?? stop();
        finish.resolve();
        expect(await closed).toMatchObject({ ok: true, result: { status: 'dispatched' } });
        expect(await stopAnswer).toMatchObject({ ok: true, result: { status: 'finalized' } });
        const recording = await fixture.routes.dispatch(recordingIds.status, clip, actor);
        expect(recording).toMatchObject({ status: 'finalized',
          outcomeReason: first === 'stop' ? 'user_stopped' : 'session_closed' });
        expect(fixture.routes.recordingStorage.getStorageRecording(clip.recordingId))
          .toMatchObject({ requesterAccountId: 'requester' });
      } finally { keyUp.resolve(); finish.resolve(); await fixture.close(); }
    });

    it.each(['takeover', 'retry', 'close'] as const)('settles an admitted discard across %s', async mode => {
      const fixture = await setup();
      const removing = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const denied = Object.assign(new Error('fixture output removal denied'), { code: 'EACCES' });
      const remove = vi.mocked(rm).getMockImplementation()!;
      try {
        const { selection, clip } = await startByVoice(fixture);
        const actor = person('requester');
        vi.mocked(rm).mockImplementationOnce(async (...args) => {
          removing.resolve();
          await release.promise;
          if (mode !== 'takeover') throw denied;
          await remove(...args);
        });
        const discarded = fixture.executor.execute(recordingIds.discard, clip, { ...actor, bypassApprovals: true });
        await Promise.race([removing.promise, discarded.then(answer => {
          throw new Error(`Discard settled before reaching output removal: ${JSON.stringify(answer)}`);
        })]);
        if (mode === 'takeover') {
          await expect(fixture.executor.execute('computer.control.interrupt', selection, actor))
            .resolves.toMatchObject({ ok: true, result: { status: 'interrupted', completion: 'known' } });
        }
        const closed = mode === 'close' ? fixture.executor.execute('computer.target.close', selection, actor) : undefined;
        if (closed) await new Promise<void>(resolve => setImmediate(resolve));
        release.resolve();
        if (mode === 'takeover') {
          expect(await discarded).toMatchObject({ ok: true, result: { status: 'discarded' } });
        } else {
          expect(await discarded).toMatchObject({ ok: false });
          if (closed) {
            expect.soft(await closed).toMatchObject({ ok: true, result: { status: 'dispatched' } });
            expect(fixture.registry.list()).toEqual([]);
          } else {
            expect(await fixture.executor.execute(recordingIds.start, { ...selection, destination: { kind: 'capture' } },
              { ...byVoice('requester'), bypassApprovals: true }))
              .toMatchObject({ ok: true, result: { status: 'started' } });
          }
        }
      } finally {
        release.resolve();
        await fixture.close().catch(error => { if (error !== denied) throw error; });
      }
    });
  });

  it('lets the admitted Machine requester retain and discard a standalone clip without Session media', async () => {
    const fixture = await setup();
    const machineContext = (actorAccountId: string) => buildActionExecutorContextForRpc({
      callerAuthority: 'present_user',
      localActionContext: { surface: 'ui' },
      machineAdmission: {
        actorAccountId, custodianAccountId: 'owner', role: 'manage', machineId: 'machine',
        installationId: 'installation', encryptionMode: 'plain',
      },
    });
    const requester = machineContext('requester');
    const custodian = machineContext('owner');
    try {
      await fixture.routes.closeSession('session');
      const selected = await fixture.routes.dispatch('computer.target.select', { machineId: 'machine', target }, requester);
      expect(selected).toMatchObject({ selectedTarget: target, sourceId: expect.any(String) });
      if (!selected || typeof selected !== 'object' || !('sourceId' in selected)) throw new Error('Selection failed');
      const selection = { machineId: 'machine', sourceId: selected.sourceId };
      expect(await fixture.routes.dispatch(recordingIds.start, {
        ...selection, mediaTarget: { sessionId: 'session', messageLocalId: 'must-not-write' },
      }, requester)).toMatchObject({ ok: false, errorCode: 'computer_session_required' });

      const started = await fixture.routes.dispatch(recordingIds.start, { ...selection, destination: { kind: 'capture' } }, requester);
      expect(started).toMatchObject({ status: 'started', recording: { sourceId: selected.sourceId } });
      const { recording: { recordingId } } = started as { recording: { recordingId: string } };
      const clip = { ...selection, recordingId };
      const stopped = await fixture.routes.dispatch(recordingIds.stop, { ...clip, expiresAtMs: Date.now() }, requester);
      expect(stopped).toMatchObject({ status: 'finalized', recording: { recordingId, mimeType: 'video/mp4' } });
      expect(stopped).not.toHaveProperty('recording.mediaRef');
      expect(await fixture.routes.dispatch(recordingIds.status, clip, custodian)).toBeNull();
      expect(await fixture.routes.dispatch(recordingIds.list, selection, custodian)).toEqual([]);
      expect(await fixture.routes.dispatch(recordingIds.cleanupExpired, selection, custodian)).toEqual({
        discardedRecordingIds: [], failedRecordingIds: [],
      });
      expect(await fixture.routes.dispatch(recordingIds.discard, clip, custodian)).toMatchObject({
        ok: false, errorCode: 'computer_recording_missing',
      });
      expect(await fixture.routes.dispatch(recordingIds.list, selection, requester)).toMatchObject([
        { recordingId, status: 'finalized', destination: { kind: 'capture' } },
      ]);
      const retained = fixture.routes.recordingStorage.getStorageRecording(recordingId);
      if (!retained) throw new Error('Finalized clip has no retained storage');
      await expect(readFile(retained.path)).resolves.toEqual(mp4HeaderFixture);
      expect(fixture.frames()).toBeGreaterThan(0);
      expect(fixture.commits).toEqual([]);
      expect(await fixture.routes.dispatch(recordingIds.discard, clip, requester)).toMatchObject({ status: 'discarded' });
      expect(await fixture.routes.dispatch(recordingIds.status, clip, requester)).toMatchObject({ recordingId, status: 'discarded' });
      expect(fixture.routes.recordingStorage.getStorageRecording(recordingId)).toBeNull();
      await expect(stat(retained.path)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { await fixture.close(); }
  });

  it('carries a failed Stop through Computer Action output validation with its invocation identity', async () => {
    const fixture = await setup('stop-failed');
    try {
      const started = await fixture.invoke('computer.recording.start', { mediaTarget: { sessionId: 'session', messageLocalId: 'failed-stop' } });
      if (!started.ok) throw new Error('Start failed');
      const { recording } = started.result as { recording: { recordingId: string } };
      const stopped = await fixture.invoke('computer.recording.stop', { recordingId: recording.recordingId });
      expect(stopped).toMatchObject({ ok: true, result: { status: 'failed', reason: 'capture_failed',
        requestId: 'computer-recording-invocation', failureCause: { phase: 'recording.capture_stop', nativeErrorCode: 'exit_1' } } });
    } finally { await fixture.close(); }
  });

  it('reports MP4 on Agent Start and persists the produced MP4 type on Stop', async () => {
    const fixture = await setup();
    try {
      const started = await fixture.invoke('computer.recording.start', {
        mediaTarget: { sessionId: 'session', messageLocalId: 'h264' },
      });
      expect(started).toMatchObject({ ok: true, result: { status: 'started', recording: { mimeType: 'video/mp4' } } });
      if (!started.ok) throw new Error('Start failed');
      const result = started.result as { recording: { recordingId: string } };
      expect(await fixture.invoke('computer.recording.stop', { recordingId: result.recording.recordingId }))
        .toMatchObject({ ok: true, result: { status: 'finalized', recording: {
          mimeType: 'video/mp4', mediaRef: { mimeType: 'video/mp4', mediaKind: 'video' },
        } } });
    } finally { await fixture.close(); }
  });

  it.each(['unavailable', 'failed'] as const)('preserves the encoder %s cause through Computer start', async encoder => {
    const fixture = await setup(encoder);
    try {
      expect(await fixture.invoke('computer.recording.start', {
        mediaTarget: { sessionId: 'session', messageLocalId: 'encoder-refusal' },
      })).toMatchObject({ ok: true, result: { status: 'unavailable', reason: {
        code: `encoder_${encoder}`,
      } } });
      expect(fixture.commits).toEqual([]);
    } finally { await fixture.close(); }
  });

  it.each(['attached', 'missing'] as const)('discards retained storage when an earlier owner has the same recording ID with %s storage', async firstStorage => {
    const fixture = await setup();
    const owners = [0, 1].map(index => createComputerRecording({ machineId: 'machine', registry: fixture.registry,
      options: { workingDirectory: join(fixture.directory, String(index)), encoderFactory: fixture.encoderFactory,
        ...(index === 0 && firstStorage === 'attached' ? { commitAttachment: async () => {} } : {}) } }));
    const recordingId = 'shared-explicit-recording-id';
    try {
      for (const [index, owner] of owners.entries()) {
        const started = await owner.service.startRecording({ recordingId, machineId: 'machine', sourceId: fixture.source.sourceId,
          sourceIdentity: fixture.source.sourceIdentity, target: fixture.source.target,
          mediaTarget: { sessionId: 'session', messageLocalId: `storage-${index}` },
          captureKind: 'streamFrameCapture', captureSource: { kind: 'machineLiveStream', streamFamily: 'screen', sourceId: fixture.source.sourceId },
          recordingCapabilities: { maxFps: 12 }, mimeType: 'video/mp4', retentionClass: 'preSend' });
        expect(started).toMatchObject({ status: 'started', recording: { recordingId } });
        if (index === 0 && firstStorage === 'missing') {
          expect(await owner.service.cancelRecording({ recordingId, reason: 'user_canceled' })).toMatchObject({ status: 'canceled' });
        } else {
          expect(await owner.service.stopRecording({ recordingId })).toMatchObject({ status: 'finalized' });
          if (index === 0) expect(await owner.dispatch('computer.recording.attachToComposer', {
            machineId: 'machine', sourceId: fixture.source.sourceId, recordingId, sessionId: 'session',
          }, fixture.source.sourceIdentity)).toMatchObject({ ok: true });
        }
      }
      const firstStatus = owners[0]!.service.getRecordingStatus(recordingId);
      expect(firstStatus).not.toBeNull();
      expect(owners[0]!.service.listStorageRecordings()).toEqual([]);
      expect(owners[0]!.service.getStorageRecording(recordingId)).toBeNull();
      const retained = owners[1]!.service.listStorageRecordings()[0]!;
      expect(owners[1]!.service.getStorageRecording(recordingId)).toEqual(retained);
      const inventories = owners.map(({ service }) => vi.spyOn(service, 'listStorageRecordings'));
      const storage = combineRecordingStorageOwners(() => owners.map(({ service }) => service));
      expect(storage.getStorageRecording(recordingId)).toEqual(retained);
      await storage.discardStorageRecording({ recordingId });
      for (const inventory of inventories) expect(inventory).not.toHaveBeenCalled();
      expect(owners[0]!.service.getRecordingStatus(recordingId)).toEqual(firstStatus);
      expect(owners[1]!.service.getRecordingStatus(recordingId)).toMatchObject({ status: 'discarded' });
      expect(storage.getStorageRecording(recordingId)).toBeNull();
      expect(storage.getStorageRecording('missing')).toBeNull();
      await expect(stat(retained.path)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      for (const owner of owners) await owner.closeSource(fixture.source.sourceId);
      await fixture.close();
    }
  });

  it('discards through the exact storage owner without enumerating either owner inventory', async () => {
    const fixture = await setup();
    const owners = [0, 1].map(() => createComputerRecording({ machineId: 'machine', registry: fixture.registry,
      options: { workingDirectory: fixture.directory, encoderFactory: fixture.encoderFactory } }));
    try {
      const recordings = [];
      for (const [index, owner] of owners.entries()) {
        const started = await owner.start({ machineId: 'machine', sourceId: fixture.source.sourceId,
          mediaTarget: { sessionId: 'session', messageLocalId: `storage-${index}` }, retentionClass: 'preSend' }, fixture.source);
        if (!('recording' in started)) throw new Error('Start refused');
        expect(await owner.service.stopRecording({ recordingId: started.recording.recordingId }))
          .toMatchObject({ status: 'finalized' });
        recordings.push(started.recording);
      }
      const retainedPath = owners[0]!.service.listStorageRecordings()[0]!.path;
      const discardedPath = owners[1]!.service.listStorageRecordings()[0]!.path;
      let inventoryReads = 0;
      const storage = combineRecordingStorageOwners(() => owners.map(({ service }) => ({ ...service,
        listStorageRecordings: () => { inventoryReads++; return service.listStorageRecordings(); } })));
      await storage.discardStorageRecording({ recordingId: recordings[1]!.recordingId });
      expect(inventoryReads).toBe(0);
      expect(owners[0]!.service.getRecordingStatus(recordings[0]!.recordingId)).toMatchObject({ status: 'finalized' });
      expect(owners[1]!.service.getRecordingStatus(recordings[1]!.recordingId)).toMatchObject({ status: 'discarded' });
      await expect(stat(retainedPath)).resolves.toMatchObject({ size: expect.any(Number) });
      await expect(stat(discardedPath)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(storage.discardStorageRecording({ recordingId: 'missing' })).rejects.toMatchObject({ code: 'browser_recording_missing' });
      expect(inventoryReads).toBe(0);
    } finally {
      for (const owner of owners) await owner.closeSource(fixture.source.sourceId);
      await fixture.close();
    }
  });

  it.each([1, 30])('resolves only the exact source and records at its declared %s FPS', async fps => {
    const fixture = await setup();
    const registered = fixture.registry.resolve({ sourceId: fixture.source.sourceId });
    if (!registered.ok || !registered.source.capabilities) throw new Error('source capabilities missing');
    fixture.registry.register({ sourceId: fixture.source.sourceId, streamFamily: 'screen',
      computer: fixture.source, adapter: fixture.source.adapter,
      capabilities: { ...registered.source.capabilities, maxFramesPerSecond: fps } });
    let inventoryReads = 0;
    const recording = createComputerRecording({ machineId: 'machine',
      registry: { ...fixture.registry, list: () => { inventoryReads++; return fixture.registry.list(); } },
      options: { workingDirectory: fixture.directory, encoderFactory: fixture.encoderFactory } });
    try {
      const started = await recording.start({ machineId: 'machine', sourceId: fixture.source.sourceId,
        mediaTarget: { sessionId: 'session', messageLocalId: 'exact-clip' }, retentionClass: 'preSend' }, fixture.source);
      expect(inventoryReads).toBe(0);
      expect(started).toMatchObject({ status: 'started', recording: { fps } });
      if (!('recording' in started)) throw new Error('Start refused');
      const listing = vi.spyOn(recording.service, 'listRecordingsForView');
      const request = { machineId: 'machine', sourceId: fixture.source.sourceId, recordingId: started.recording.recordingId };
      expect(await recording.dispatch('computer.recording.status', request, fixture.source.sourceIdentity))
        .toMatchObject({ recordingId: started.recording.recordingId });
      expect(listing).not.toHaveBeenCalled();
      expect(await recording.dispatch('computer.recording.listForTarget', request, fixture.source.sourceIdentity))
        .toMatchObject([{ recordingId: started.recording.recordingId }]);
      expect(listing).toHaveBeenCalledTimes(1);
      expect(await recording.service.stopRecording({ recordingId: started.recording.recordingId }))
        .toMatchObject({ status: 'finalized', recording: { status: 'finalized' } });
      expect(fixture.frames()).toBeGreaterThan(0);
    } finally { await recording.closeSource(fixture.source.sourceId); await fixture.close(); }
  });

  it.each([false, true])('starts, finalizes, lists and attaches the selected screen using the shared recorder (agent=%s)', async agent => {
    const fixture = await setup();
    try {
      const started = await fixture.invoke('computer.recording.start', { mediaTarget: { sessionId: 'session', messageLocalId: 'recording' } }, agent);
      expect(started).toMatchObject({ ok: true, result: { status: 'started', recording: { target, sourceId: fixture.source.sourceId, status: 'recording' } } });
      if (!started.ok) throw new Error('Start refused');
      const recordingId = (started.result as { recording: { recordingId: string } }).recording.recordingId;
      const stopped = await fixture.invoke('computer.recording.stop', { recordingId }, agent);
      expect(stopped).toMatchObject({ ok: true, result: { status: 'finalized', recording: { status: 'finalized', frameCount: expect.any(Number), mediaRef: { mediaKind: 'video' } } } });
      expect(fixture.frames()).toBeGreaterThan(0);
      expect(await fixture.invoke('computer.recording.listForTarget', {})).toMatchObject({ ok: true, result: [{ recordingId, target }] });
      expect(await fixture.invoke('computer.recording.status', { recordingId })).toMatchObject({ ok: true, result: { recordingId, status: 'finalized' } });
      expect(await fixture.invoke('computer.recording.attachToComposer', { recordingId, sessionId: 'session' })).toMatchObject({ ok: true, result: { ok: true, attachmentId: expect.any(String) } });
      expect(fixture.commits).toHaveLength(1);
      const files = await import('node:fs/promises').then(fs => fs.readdir(fixture.directory, { recursive: true }));
      expect(files.some(file => String(file).endsWith('.mp4'))).toBe(true);
    } finally { await fixture.close(); }
  });

  it('keeps the clip when the shared window closes before an agent Stop', async () => {
    const fixture = await setup();
    try {
      const started = await fixture.invoke('computer.recording.start', { mediaTarget: { sessionId: 'session', messageLocalId: 'closed' } }, true);
      expect(started).toMatchObject({ ok: true, result: { status: 'started' } });
      if (!started.ok) throw new Error('Start refused');
      const recordingId = (started.result as { recording: { recordingId: string } }).recording.recordingId;
      await fixture.routes.closeSession('session');
      expect(await fixture.invoke('computer.recording.status', { recordingId }, true))
        .toMatchObject({ ok: true, result: { status: 'finalized', outcomeReason: 'session_closed' } });
      expect(await fixture.invoke('computer.recording.stop', { recordingId }, true))
        .toMatchObject({ ok: true, result: { status: 'finalized', recording: { recordingId } } });
    } finally { await fixture.close(); }
  });

  it('refuses unconsented agent capture and another Session’s source before starting the stream', async () => {
    const fixture = await setup();
    try {
      const input = { machineId: 'machine', sourceId: fixture.source.sourceId, mediaTarget: { sessionId: 'session', messageLocalId: 'clip' } };
      const context = { authority: 'account_automation' as const, surface: 'agent' as const, defaultSessionId: 'session', defaultSessionMachineId: 'machine' };
      expect(await fixture.executor.execute('computer.recording.start', input, context))
        .toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
      expect(await fixture.runtimeActionExecute({ actionId: 'computer.recording.start', input, context })).toMatchObject({ ok: false, errorCode: 'computer_consent_required' });
      expect(await fixture.runtimeActionExecute({ actionId: 'computer.recording.start', input,
        context: { ...context, authority: 'present_user', surface: 'ui', defaultSessionId: 'other' } }))
        .toMatchObject({ ok: false, errorCode: 'computer_target_not_open' });
      expect(fixture.frames()).toBe(0);
      expect(native.tools.filter(call => call.name === 'get_window_state')).toHaveLength(0);
    } finally { await fixture.close(); }
  });

  it.each(['person', 'approved-agent'] as const)('refuses a recording without a selected window for %s with its real cause', async caller => {
    const fixture = await setup();
    try {
      await fixture.routes.closeSession('session');
      expect(await fixture.runtimeActionExecute({ actionId: 'computer.recording.start', input: {
        machineId: 'machine', mediaTarget: { sessionId: 'session', messageLocalId: 'unselected-recording' },
      }, context: {
        authority: caller === 'person' ? 'present_user' : 'account_automation',
        surface: caller === 'person' ? 'ui' : 'agent',
        defaultSessionId: 'session', defaultSessionMachineId: 'machine',
        ...(caller === 'approved-agent' ? { bypassApprovals: true } : {}),
      } })).toMatchObject({ ok: false, errorCode: 'computer_target_not_open' });
      expect(fixture.frames()).toBe(0);
    } finally { await fixture.close(); }
  });

  it('creates no idle timers or polls and returns to zero work after cancellation', async () => {
    const fixture = await setup();
    try {
      vi.useFakeTimers();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(vi.getTimerCount()).toBe(0);
      expect(native.tools).toHaveLength(0);
      expect(fixture.frames()).toBe(0);
      vi.useRealTimers();
      const started = await fixture.invoke('computer.recording.start', { mediaTarget: { sessionId: 'session', messageLocalId: 'cancel' } });
      expect(started).toMatchObject({ ok: true, result: { status: 'started' } });
      if (!started.ok) throw new Error('Start refused');
      const recordingId = (started.result as { recording: { recordingId: string } }).recording.recordingId;
      expect(await fixture.invoke('computer.recording.cancel', { recordingId })).toMatchObject({ ok: true, result: { status: 'canceled' } });
      const captureCount = native.tools.length;
      vi.useFakeTimers();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(vi.getTimerCount()).toBe(0);
      expect(native.tools).toHaveLength(captureCount);
    } finally { vi.useRealTimers(); await fixture.close(); }
  });

  it('keeps retained recordings private to the admitted desktop within a shared Session', async () => {
    const fixture = await setup();
    const recording = createComputerRecording({ machineId: 'machine', registry: fixture.registry,
      options: { workingDirectory: fixture.directory, encoderFactory: fixture.encoderFactory } });
    try {
      const started = await recording.start({ machineId: 'machine', sourceId: fixture.source.sourceId,
        mediaTarget: { sessionId: 'session', messageLocalId: 'private-clip' }, retentionClass: 'preSend' },
      { ...fixture.source, desktopKey: 'private-desktop' });
      expect(started).toMatchObject({ status: 'started' });
      if (!('recording' in started)) throw new Error('Start refused');
      const request = { machineId: 'machine', sourceId: fixture.source.sourceId, recordingId: started.recording.recordingId };
      expect(await recording.dispatch('computer.recording.status', request, fixture.source.sourceIdentity, 'other-desktop')).toBeNull();
      expect(await recording.dispatch('computer.recording.listForTarget', request, fixture.source.sourceIdentity, 'other-desktop')).toEqual([]);
      expect(await recording.dispatch('computer.recording.attachToComposer', request, fixture.source.sourceIdentity, 'other-desktop'))
        .toMatchObject({ ok: false, errorCode: 'computer_recording_missing' });
      expect(await recording.dispatch('computer.recording.status', request, fixture.source.sourceIdentity, 'private-desktop'))
        .toMatchObject({ recordingId: request.recordingId });
    } finally { await recording.closeSource(fixture.source.sourceId); await fixture.close(); }
  });
});
