import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import {
  createPlainSessionOwnerMetadataEnvelopeV1,
  ExternalActionExecutionAuthorizationV1Schema,
} from '@happier-dev/protocol';
import { COMPUTER_RECORDING_ACTION_IDS_V1 as recordingIds } from '@happier-dev/protocol/actions/actionIds';
import { createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { retainVerifiedExternalActionRequester } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { deriveAgentIsolationMemberIdentity } from '@/daemon/agentIsolation/provisioning';
import { createComputerCaptureSource } from './source';
import { createComputerRecording } from './recording';
import { createComputerRoutes, type ComputerActionContext } from './routes';
import {
  native,
  target,
  captureResult,
} from './driver/nativeComputerBoundary.testkit';
import { createMachineLiveStreamCaptureRegistry } from '../peer/mediation/stream/captureRegistry';
import { createFfmpegBrowserRecordingStreamFrameEncoderFactory } from '../recording/ffmpegStreamEncoder';
import { mp4HeaderFixture, writeH264EncoderProbeFixture } from '@/daemon/recording/h264Encoder.testkit';
import { createRecordingSessionMediaHost } from '../recording/sessionMediaHost';

vi.mock('node:child_process', async importOriginal => {
  const { stubH264EncoderProbe } = await import('@/daemon/recording/h264Encoder.testkit');
  return stubH264EncoderProbe(await importOriginal<typeof import('node:child_process')>());
});

afterEach(() => vi.restoreAllMocks());

const DAEMON_TOKEN = 'owner-daemon';

/**
 * An Agent's Action reaches the recorder with the Session issuer's projected custody
 * (sessionActionOrigin), not original Account ingress. The recording must persist into
 * that requester's own Session with the requester's bearer, never the daemon's.
 */
async function recordAsAgent(
  input: Readonly<{ account: 'owner' | 'guest'; sessionReadable?: boolean; capture?: true; machineOnly?: true }>,
) {
  const root = await mkdtemp(join(tmpdir(), 'computer-agent-custody-'));
  const sessionId = `${input.account}-agent-session`;
  const requesterToken = `${input.account}-session-token`;
  const metadata = createTestMetadata({ path: root, machineId: 'machine' });
  const session = {
    ...createSessionNotificationContextFixture(sessionId),
    encryptionMode: 'plain',
    metadataLayoutVersion: 1,
    ...(input.machineOnly ? { currentStorageState: 'machine_only' } : {}),
    metadata: JSON.stringify({ v: 1 }),
    ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1({
      v: 1,
      workspace: metadata,
    }),
  };
  const bearers: string[] = [];
  const messages: { bearer: string; body: Record<string, unknown> }[] = [];
  // Home HTTP is the genuine boundary: only the requester's bearer can read or write its Session.
  const server = createServer(async (request, response) => {
    const bearer = request.headers.authorization ?? '';
    bearers.push(bearer);
    response.setHeader('Content-Type', 'application/json');
    if (request.url?.startsWith('/v2/sessions/')) {
      if (
        input.sessionReadable === false ||
        bearer !== `Bearer ${requesterToken}` ||
        !request.url.startsWith(`/v2/sessions/${sessionId}`)
      ) {
        response.statusCode = 404;
        response.end(JSON.stringify({ error: 'Session not found' }));
        return;
      }
      if (request.method === 'POST') {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const body = JSON.parse(Buffer.concat(chunks).toString()) as Record<
          string,
          unknown
        >;
        messages.push({ bearer, body });
        response.end(
          JSON.stringify({
            didWrite: true,
            message: {
              id: 'message',
              seq: 1,
              localId: body.localId,
              content: body.content,
              createdAt: 1,
              updatedAt: 1,
            },
          }),
        );
      } else response.end(JSON.stringify({ session }));
    } else if (request.url?.includes('encryption/currentness')) {
      response.end(
        JSON.stringify({
          mode: 'plain',
          version: 1,
          updatedAt: 0,
          signingKeyFingerprint: null,
          contentKeyFingerprint: null,
        }),
      );
    } else response.end(JSON.stringify({ mode: 'plain', updatedAt: 0 }));
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Fixture did not bind');
  const serverHttpBaseUrl = `http://127.0.0.1:${address.port}`;

  native.call.mockImplementation(async ({ name }) =>
    name === 'get_window_state'
      ? captureResult()
      : name === 'list_windows'
        ? {
            structuredContent: {
              windows: [
                {
                  pid: target.pid,
                  window_id: target.windowId,
                  title: 'Editor',
                },
              ],
            },
          }
        : { structuredContent: { x11: true, xsend_event: true } },
  );
  const registry = createMachineLiveStreamCaptureRegistry();
  const requester = { serverId: 'stable-home', accountId: input.account, machineId: 'machine', installationId: 'installation' };
  // The already-selected native source belongs to the guest desktop. Start and later Actions resolve their own caller.
  const desktopKey = input.capture ? deriveAgentIsolationMemberIdentity({ requester, homeServerIdentityId: 'stable-home' }).digest : undefined;
  const source = createComputerCaptureSource({
    sessionId,
    target,
    desktopKey,
    executablePath: '/managed/cua-driver',
  });
  registry.register({
    sourceId: source.sourceId,
    streamFamily: 'screen',
    computer: source,
    adapter: source.adapter,
    capabilities: {
      v: 1,
      sourceId: source.sourceId,
      sourceKind: 'screen',
      supportedCodecs: ['image.frame.v1'],
      inputMode: 'shared',
      sidebands: [],
      health: { status: 'available' },
    },
  });
  let encodedFrames = 0;
  // The ffmpeg process is the replaced boundary; capture, lifecycle and persistence stay real.
  const binary = await writeH264EncoderProbeFixture(root);
  const encoderFactory = createFfmpegBrowserRecordingStreamFrameEncoderFactory({
    workingDirectory: root,
    resolveFfmpegBinaryPath: async () => binary,
    spawnFfmpeg: (_binary, args) => {
      const child = new EventEmitter();
      const stdin = new Writable({
        write(_chunk, _encoding, callback) {
          encodedFrames++;
          callback();
        },
        final(callback) {
          void writeFile(
            args.at(-1)!,
            mp4HeaderFixture,
          ).then(() => {
            callback();
            child.emit('close', 0, null);
          }, callback);
        },
      });
      queueMicrotask(() => child.emit('spawn'));
      return Object.assign(child, {
        stdin,
        kill: () => {
          child.emit('close', null, 'SIGKILL');
          return true;
        },
      });
    },
  });
  const recordingOptions = {
    workingDirectory: root,
    encoderFactory,
    ...createRecordingSessionMediaHost({
      credentials: { token: DAEMON_TOKEN, encryption: null },
      serverHttpBaseUrl,
      machineId: 'machine',
      currentMachineHost: metadata.host,
      currentMachineHomeDir: metadata.homeDir,
      mutationCustody: {
        stageTranscriptMessage: async () => {
          throw new Error(
            'daemon Account custody must not stage requester media',
          );
        },
      },
      title: 'Computer recording',
    }),
  };
  const recording = createComputerRecording({ machineId: 'machine', registry, options: recordingOptions });
  const routes = createComputerRoutes({ machineId: 'machine', registry, recording: recordingOptions,
    executablePath: '/managed/cua-driver', requesterHost: {
      custodianAccountId: 'owner', installationId: 'installation',
      readHomeServerIdentityId: async () => 'stable-home',
      async prepareNativeOperation() { throw new Error('Already selected the native source'); },
    },
  });

  // The Session issuer's real projection of an Agent-origin Action on this Machine.
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
    v: 1,
    token: `${input.account}-agent-action`,
    binding: {
      accountId: input.account,
      custodianAccountId: 'owner',
      authentication: { kind: 'account', tokenEpoch: 0 },
      serverIdentityId: 'stable-home',
      machineId: 'machine',
      installationId: 'installation',
      accountEncryptionMode: 'plain',
      actionId: 'computer.recording.start',
      requestId: 'request',
      requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'machine' },
      sessionActionSource: {
        machineId: 'machine',
        installationId: 'installation',
      },
      sessionActionOrigin: {
        v: 1,
        caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
        sourceTurnId: 'turn',
        callerPermissionMode: null,
        requestId: 'request',
      },
    },
  });
  const projected = await projectRequesterAccountActionAuthorization({
    authorization,
    serverIdentityId: 'stable-home',
    bootstrap: {
      credentials: { token: requesterToken, encryption: null },
      serverHttpBaseUrl,
      isCurrent: async () => true,
      attribution: {
        serverId: 'home-profile',
        accountId: input.account,
        machineId: 'machine',
        installationId: 'installation',
      },
      getBoundSessionId: () => sessionId,
    },
  });
  if (!projected)
    throw new Error('Session issuer custody projection refused the fixture');
  const bearerCountAtAdmission = bearers.length;
  try {
    const selection = { machineId: 'machine', sourceId: source.sourceId };
    const agent: ComputerActionContext = {
      authority: 'account_automation', surface: 'agent', bypassApprovals: true, defaultSessionId: sessionId,
      externalActionExecutionAuthorization: retainVerifiedExternalActionRequester({ authorization: projected, isCurrent: async () => true }),
    };
    const started = input.capture
      ? await routes.dispatch(recordingIds.start, { ...selection, destination: { kind: 'capture' } }, agent)
      : await recording.start({ ...selection, mediaTarget: { sessionId, messageLocalId: 'agent-recording' }, retentionClass: 'preSend' },
        source, { externalActionExecutionAuthorization: projected, defaultSessionId: sessionId });
    if (!started || typeof started !== 'object' || !('recording' in started))
      return { started, stopped: null, bearers, bearerCountAtAdmission, messages, files: [] as string[], frames: encodedFrames, requesterToken };
    await new Promise<void>((ready) => setTimeout(ready, 50));
    const { recording: { recordingId } } = started as { recording: { recordingId: string } };
    const clip = { ...selection, recordingId };
    const stopped = input.capture ? await routes.dispatch(recordingIds.stop, clip, agent)
      : await recording.dispatch(recordingIds.stop, clip, source.sourceIdentity);
    if (input.capture) {
      // Both calls know the same Session and source. Only the admitted Account can read its recording.
      expect(await routes.dispatch(recordingIds.status, clip, { authority: 'present_user', surface: 'ui', defaultSessionId: sessionId })).toBeNull();
      expect(await routes.dispatch(recordingIds.status, clip, agent)).toMatchObject({ recordingId, status: 'finalized' });
      expect(routes.recordingStorage.getStorageRecording(recordingId)).toMatchObject({ requesterAccountId: input.account });
    }
    const files = (await readdir(root, { recursive: true })).map(String);
    return {
      started,
      stopped,
      bearers,
      bearerCountAtAdmission,
      messages,
      files,
      savedVideo: input.machineOnly ? await Promise.all(files.filter(file => file.endsWith('.mp4'))
        .map(file => readFile(join(root, file)))) : [],
      frames: encodedFrames,
      requesterToken,
    };
  } finally {
    await routes.dispose();
    await recording.service.dispose();
    await new Promise<void>((done, reject) =>
      server.close((error) => (error ? reject(error) : done())),
    );
    await rm(root, { recursive: true, force: true });
  }
}

it.each(['owner', 'guest'] as const)(
  'retains a %s Agent recording in that requester’s own Session under its admitted custody',
  async (account) => {
    const result = await recordAsAgent({ account });
    expect(result.stopped).toMatchObject({
      status: 'finalized',
      recording: {
        status: 'finalized',
        mediaRef: { refKind: 'sessionMedia', mediaKind: 'video' },
      },
    });
    expect(result.frames).toBeGreaterThan(0);
    expect(result.files.some((file) => file.endsWith('.mp4'))).toBe(true);
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0]?.body.localId).toBe('agent-recording');
    // Every Home read and the transcript write used the requester's custody, never the daemon Account.
    expect(result.bearers.length).toBeGreaterThan(0);
    expect(
      result.bearers.every(
        (bearer) => bearer === `Bearer ${result.requesterToken}`,
      ),
    ).toBe(true);
  },
);

it('keeps a Machine-only Session recording and reports that its clip could not be attached', async () => {
  const result = await recordAsAgent({ account: 'guest', machineOnly: true });
  expect(result.started).toMatchObject({ status: 'started' });
  expect(result.stopped).toMatchObject({
    status: 'failed',
    reason: 'media_persistence_failed',
    saveFailure: 'transcript_attach_failed',
  });
  expect(result.savedVideo).toEqual([mp4HeaderFixture]);
  expect(result.messages).toEqual([]);
});

it('refuses at START, before any capture, a recording whose Session its requester cannot save into', async () => {
  const result = await recordAsAgent({
    account: 'guest',
    sessionReadable: false,
  });
  expect(result.frames).toBe(0);
  expect(result.started).toEqual({
    status: 'unavailable',
    reason: { code: 'recording_session_unavailable', message: expect.any(String) },
  });
  expect(result.messages).toEqual([]);
  expect(
    result.bearers.every(
      (bearer) => bearer === `Bearer ${result.requesterToken}`,
    ),
  ).toBe(true);
});

it.skipIf(process.platform !== 'linux')('retains a guest Agent’s explicit capture without acquiring Session media custody', async () => {
  const result = await recordAsAgent({ account: 'guest', sessionReadable: false, capture: true });
  expect(result.started).toMatchObject({ status: 'started' });
  expect(result.stopped).toMatchObject({
    status: 'finalized',
    recording: { status: 'finalized', destination: { kind: 'capture' }, mimeType: 'video/mp4' },
  });
  expect(result.stopped).not.toHaveProperty('recording.mediaRef');
  expect(result.bearers.slice(result.bearerCountAtAdmission)).toEqual([]);
  expect(result.messages).toEqual([]);
  expect(result.frames).toBeGreaterThan(0);
  expect(result.files.filter(file => file.endsWith('.mp4'))).toHaveLength(1);
});
