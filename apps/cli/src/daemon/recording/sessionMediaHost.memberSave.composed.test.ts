import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { expect, it } from 'vitest';
import {
  createPlainSessionOwnerMetadataEnvelopeV1,
  type BrowserRecordingSessionV1,
} from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import {
  MachineStorageCategoryListResultV1Schema,
  PileApplyResultV1Schema,
  PileReviewV1Schema,
} from '@happier-dev/protocol/storage/storageV1';
import type { RpcHandlerContext, RpcHandlerMap } from '@/api/rpc/types';
import { createActivityLog } from '@/daemon/guard/activityLog';
import { createDaemonStorageRoutes, registerDaemonStorageRpcHandlers } from '@/rpc/handlers/storage';
import { createStoragePolicyFixture } from '@/storage/storagePolicy.testkit';
import { createProcessCustodyFixture } from '@/testkit/processCustodyFixture';
import { createBrowserRecordingDaemonService } from '../browser/recording/service';
import { createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import { runFilesystemEffectInternal } from '@/rpc/handlers/fileSystem/filesystemEffectInternal';
import {
  createFilesystemEffectChannel,
  initializeFilesystemEffectChannel,
} from '@/rpc/handlers/fileSystem/filesystemEffectChannel';
import { createTransferPathAllowanceRegistry } from '@/transfers/targets/createTransferPathAllowanceRegistry';
import { createRequesterSessionAccountContextCustody } from '@/daemon/sessionEncryption/requesterSessionAccountContextCustody';
import type { RequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import type { TrackedSession } from '@/daemon/types';
import {
  createRecordingSessionMediaHost,
  selectRecordingMediaPlacement,
  type RecordingOperationContext,
} from './sessionMediaHost';
import { createBrowserRecordingSessionMediaWriter } from './sessionMediaWriter';

const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02, 0x03]);
const attribution = {
  serverId: 'home',
  accountId: 'member',
  machineId: 'machine',
  installationId: 'installation',
};

// A Separate-users Machine (linuxUsersV1): the owner `owner` hosts the guest `member`'s own Session.
// Real owners: Session read, requester custody, filesystem-effect admission and identity selection,
// the member's filesystem-effect process (byte staging, media persistence, delete) and the writer.
// Only the native process pipes are in-process; kernel UID separation of that process is the
// native launcher's contract (agentIsolation.real.integration.test.ts).
async function withMemberSessionFixture(
  run: (
    fixture: Readonly<{
      root: string;
      artifactPath: string;
      sessionId: string;
      channels: string[][];
      attachmentIds: string[];
      host: ReturnType<typeof createRecordingSessionMediaHost>;
      context(actorAccountId: string): RecordingOperationContext;
    }>,
  ) => Promise<void>,
  storage: 'home' | 'machine_only' = 'home',
  failFirstMemberDelete = false,
) {
  const root = await mkdtemp(join(tmpdir(), 'recording-member-workspace-'));
  const daemonTemp = await mkdtemp(join(tmpdir(), 'recording-daemon-capture-'));
  const sessionId = `member-recording-session-${randomUUID()}`;
  const metadata = createTestMetadata({ path: root, machineId: 'machine' });
  const session = {
    ...createSessionNotificationContextFixture(sessionId),
    encryptionMode: 'plain',
    metadataLayoutVersion: 1,
    ...(storage === 'machine_only' ? { currentStorageState: storage } : {}),
    metadata: JSON.stringify({ v: 1 }),
    ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1({
      v: 1,
      workspace: metadata,
    }),
  };
  const attachmentIds: string[] = [];
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.url?.startsWith('/v2/sessions/')) {
      if (
        request.headers.authorization !== 'Bearer member-token' ||
        !request.url.startsWith(`/v2/sessions/${sessionId}`)
      ) {
        response.statusCode = 404;
        response.end(JSON.stringify({ error: 'Session not found' }));
        return;
      }
      if (request.method === 'POST' && request.url === `/v2/sessions/${sessionId}/messages`) {
        const localId = request.headers['idempotency-key'];
        if (typeof localId !== 'string') {
          response.statusCode = 400;
          response.end(JSON.stringify({ error: 'Missing attachment id' }));
          return;
        }
        request.resume();
        request.once('end', () => {
          attachmentIds.push(localId);
          response.end(JSON.stringify({ didWrite: true, message: { id: 'media-message', localId, seq: 1, createdAt: 1 } }));
        });
        return;
      }
      response.end(JSON.stringify({ session }));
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
  const serverBaseUrl = `http://127.0.0.1:${address.port}`;
  const sessionAccounts = createRequesterSessionAccountContextCustody({
    trackedSessions: new Map([
      [
        'member',
        {
          happySessionId: sessionId,
          requesterWorkAttributionV1: attribution,
        } as unknown as TrackedSession,
      ],
    ]),
    serverId: 'home',
    machineId: 'machine',
    externalActionAccountId: 'owner',
    isRetired: () => false,
    // test-policy-boundary: the retained Session-birth store opens sealed on-disk custody.
    resolveRequesterSessionRuntimeContext: async (id) =>
      id !== sessionId
        ? null
        : ({
            bootstrap: {
              attribution,
              serverHttpBaseUrl: serverBaseUrl,
              accountEncryptionMode: 'plain',
              credentials: { token: 'member-token', encryption: null },
              getBoundSessionId: () => sessionId,
              isCurrent: async () => true,
            },
          } as unknown as RequesterSessionRuntimeContext),
    releaseRequesterSessionRuntimeContext: async () => {},
  });
  const admission = createFilesystemEffectAdmission({
    resolveHomeServerIdentityId: async () => 'home',
    resolveHostIdentity: async () => ({
      machineId: 'machine',
      installationId: 'installation',
      custodianAccountId: 'owner',
    }),
    readAgentIsolation: () =>
      ({ enabled: true, memberProvisioning: 'linuxUsersV1' }) as never,
  });
  const channels: string[][] = [];
  let memberDeleteFailurePending = failFirstMemberDelete;
  const host = createRecordingSessionMediaHost({
    credentials: { token: 'owner-token', encryption: null },
    serverHttpBaseUrl: serverBaseUrl,
    machineId: 'machine',
    currentMachineHost: metadata.host,
    currentMachineHomeDir: metadata.homeDir,
    mutationCustody: { stageTranscriptMessage: async () => { throw new Error('Requester attachment used installed Account custody'); } },
    sessionAccounts,
    title: 'Browser recording',
    resolveMediaPlacement: (context, workingDirectory) =>
      selectRecordingMediaPlacement({
        admission,
        context,
        workingDirectory,
        openNative: async (identity, configuration) => {
          expect(identity).toMatchObject({
            kind: 'isolated',
            separationRequired: true,
            requester: { accountId: 'member' },
          });
          const requests: string[] = [];
          channels.push(requests);
          const input = new PassThrough();
          const output = new PassThrough();
          const running = runFilesystemEffectInternal(input, output);
          const channel = createFilesystemEffectChannel({
            input,
            output,
            privateUploadAdmission: { homeId: 'home', accountId: identity.requester.accountId, grantId: 'recording-save' },
            dispose: async () => {
              await running;
            },
          });
          await initializeFilesystemEffectChannel(channel, configuration);
          return {
            ...channel,
            request: async (request: unknown) => {
              const effect = request as { kind?: unknown; actionId?: unknown };
              requests.push(String(effect.kind));
              // Simulate the native member filesystem refusing the first removal.
              if (memberDeleteFailurePending && effect.kind === 'action' && effect.actionId === 'daemon.filesystem.delete') {
                memberDeleteFailurePending = false;
                return { success: false };
              }
              return await channel.request(request);
            },
          };
        },
      }),
  });
  const artifactPath = join(daemonTemp, 'capture.webm');
  await writeFile(artifactPath, webm, { mode: 0o600 });
  try {
    await runWithServerHttpBaseUrl(serverBaseUrl, () =>
      run({
        root,
        artifactPath,
        sessionId,
        channels,
        attachmentIds,
        host,
        context: (actorAccountId) =>
          ({
            authority: 'present_user',
            verifyMachineAdmissionCurrent: async () => {},
            machineAdmission: {
              actorAccountId,
              custodianAccountId: 'owner',
              role: actorAccountId === 'owner' ? 'manage' : 'use',
              machineId: 'machine',
              installationId: 'installation',
              encryptionMode: 'plain',
            },
          }) as unknown as RpcActionExecutorContext,
      }),
    );
  } finally {
    await new Promise<void>((done, reject) =>
      server.close((error) => (error ? reject(error) : done())),
    );
    await rm(root, { recursive: true, force: true });
    await rm(daemonTemp, { recursive: true, force: true });
  }
}

function writerFor(
  fixture: Parameters<Parameters<typeof withMemberSessionFixture>[0]>[0],
  attach: boolean | 'transcript',
) {
  return createBrowserRecordingSessionMediaWriter({
    workingDirectory: tmpdir(),
    pathAllowanceRegistry: createTransferPathAllowanceRegistry(),
    resolveSessionMediaTarget: () => ({
      sessionId: fixture.sessionId,
      messageLocalId: 'recording-message',
    }),
    admitSave: (target, context) => fixture.host.admitSave(target, context),
    resolveWorkingDirectory: (target, context) =>
      fixture.host.resolveWorkingDirectory(target, context),
    ...(attach === 'transcript' ? { commitAttachment: fixture.host.commitAttachment }
      : attach ? { commitAttachment: async () => {} } : {}),
  });
}

const recording = {
  recordingId: 'recording',
  startedAtMs: 1,
  stoppedAtMs: 2,
} as unknown as BrowserRecordingSessionV1;
const artifact = (path: string) => ({
  durationMs: 1,
  byteSize: webm.length,
  frameCount: 1,
  fps: 1,
  mimeType: 'video/webm',
  source: {
    kind: 'local-file' as const,
    path,
    mimeType: 'video/webm',
    fileNameHint: 'recording.webm',
  },
});

async function findVideo(root: string) {
  const files = await readdir(root, { recursive: true });
  const video = files.map(String).find((file) => file.endsWith('.webm'));
  return video ? join(root, video) : undefined;
}

it('saves a Separate-users guest recording into its own Session as the guest, and discards it as the guest', async () => {
  await withMemberSessionFixture(async (fixture) => {
    const writer = writerFor(fixture, true);
    const admitted = await writer.admitRecording!({
      recording,
      context: fixture.context('member'),
    });
    expect(admitted.ok, admitted.ok ? undefined : admitted.reason.code).toBe(
      true,
    );
    if (!admitted.ok) return;
    const mediaRef = await writer.persistRecording({
      recording,
      artifact: artifact(fixture.artifactPath),
      captureStopped: true,
      context: admitted.context,
    });
    expect(mediaRef).toMatchObject({
      refKind: 'sessionMedia',
      mediaKind: 'video',
      sizeBytes: webm.length,
    });
    // One requester-owned operation staged the daemon's captured bytes and persisted them there.
    expect(fixture.channels).toEqual([
      [
        'upload.prepareStage',
        'upload.open',
        'upload.chunk',
        'upload.finalize',
        'session.media.persist',
      ],
    ]);
    const video = await findVideo(fixture.root);
    expect(
      video?.startsWith(
        join(
          fixture.root,
          '.happier',
          'uploads',
          'artifacts',
          fixture.sessionId,
        ),
      ),
    ).toBe(true);
    expect(await readFile(video!)).toEqual(webm);
    expect((await stat(video!)).mode & 0o777).toBe(0o600);
    await admitted.release();

    // An unattached draft is removed by the guest's own filesystem owner.
    const unattached = writerFor(fixture, false);
    const draft = await unattached.admitRecording!({
      recording,
      context: fixture.context('member'),
    });
    if (!draft.ok) throw new Error(draft.reason.code);
    const draftRef = await unattached.persistRecording({
      recording,
      artifact: artifact(fixture.artifactPath),
      captureStopped: true,
      context: draft.context,
    });
    await unattached.discardRecording({
      recording: {
        ...recording,
        mediaRef: draftRef,
      } as BrowserRecordingSessionV1,
      reason: 'user_discarded',
    });
    expect(fixture.channels.at(-1)).toEqual(['action']);
    expect(await findVideo(fixture.root)).toBeUndefined();
    await draft.release();
  });
});

it.each(['machine_only', 'home'] as const)('reports whether the saved file could attach in a %s Session', async (storage) => {
  await withMemberSessionFixture(async (fixture) => {
    const writer = writerFor(fixture, 'transcript');
    const admitted = await writer.admitRecording!({ recording, context: fixture.context('member') });
    if (!admitted.ok) throw new Error(admitted.reason.code);
    try {
      const result = await writer.persistRecording({
        recording, artifact: artifact(fixture.artifactPath), captureStopped: true, context: admitted.context,
      }).catch((error: unknown) => error);

      expect(await readFile((await findVideo(fixture.root))!)).toEqual(webm);
      if (storage === 'machine_only') {
        expect(fixture.attachmentIds).toEqual([]);
        expect(result).toMatchObject({ saveFailure: 'transcript_attach_failed' });
      } else {
        expect(fixture.attachmentIds).toEqual(['recording-message']);
        expect(result).toMatchObject({ refKind: 'sessionMedia', mediaKind: 'video' });
      }
    } finally {
      await admitted.release();
    }
  }, storage);
});

it('lets Machine Manage retry discarding a failed member draft through its own filesystem channel', async () => {
  await import('@/storage/storageService');
  const disposeNative = await createProcessCustodyFixture();
  try {
    await withMemberSessionFixture(async (fixture) => {
      const recorder = createBrowserRecordingDaemonService({
        captureAdapters: [{
          captureKind: 'streamFrameCapture',
          start: async () => ({ status: 'started' }),
          stop: async () => artifact(fixture.artifactPath),
          discard: async () => {},
        }],
        mediaWriter: writerFor(fixture, 'transcript'),
      });
      const { serverId, machineId, installationId } = attribution;
      const target = { serverId, machineId, installationId, custodianAccountId: 'owner' };
      const storageDir = join(fixture.root, 'storage');
      const activityLog = await createActivityLog({
        activeServerDir: storageDir,
        resourceSummary: { reportAutomaticAction() {} },
      });
      const routes = createDaemonStorageRoutes({
        target: () => target,
        readOwnSessionIds: () => new Set(),
        deps: async () => ({
          resourcesPolicy: await createStoragePolicyFixture(),
          ...target,
          homeDir: storageDir,
          activityLog,
          catalog: {
            happyHomeDir: storageDir,
            activeServerDir: storageDir,
            tempRoot: join(fixture.root, 'tmp'),
            readProjects: () => ({ status: 'ready', projects: [] }),
            readInUsePaths: () => ({ reliable: true, paths: [] }),
            readRecordings: async () => recorder.listStorageRecordings(),
            recordingRuntime: recorder,
          },
          readVolumes: () => [{
            id: 'fixture', label: 'Fixture', mount: fixture.root, totalBytes: 100_000, availableBytes: 50_000,
          }],
        }),
      });
      const handlers: RpcHandlerMap = new Map();
      registerDaemonStorageRpcHandlers({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, routes);
      const manager: RpcHandlerContext = {
        signal: new AbortController().signal,
        callerAuthority: 'present_user',
        machineAdmission: { ...target, actorAccountId: 'owner', role: 'manage', encryptionMode: 'plain' },
      };
      const list = async () => MachineStorageCategoryListResultV1Schema.parse(
        await handlers.get(RPC_METHODS.DAEMON_STORAGE_CATEGORY_LIST)!({ machineId, categoryId: 'recordings' }, manager),
      ).items;
      const discard = async (itemId: string, path: string) => {
        const review = PileReviewV1Schema.parse(await handlers.get(RPC_METHODS.DAEMON_STORAGE_ITEMS_CHECK)!({
          machineId, refs: [{ itemId, path }],
        }, manager));
        expect(review.items).toHaveLength(1);
        return PileApplyResultV1Schema.parse(await handlers.get(RPC_METHODS.DAEMON_STORAGE_DELETE_NOW)!({
          machineId, items: review.items.map(({ ref, expect }) => ({ ref, expect })),
        }, manager)).outcomes;
      };
      try {
        expect(await recorder.startRecording({
          recordingId: 'failed-recording', browserRecordingEnabled: true,
          browserSessionId: 'browser', viewId: 'view', profileId: 'profile', targetKind: 'streamedBrowser',
          adapterKind: 'streamedBrowserSurface', renderEngineKind: 'streamedSurface', captureKind: 'streamFrameCapture',
          captureSource: { kind: 'machineLiveStream', streamFamily: 'browser.streamed', sourceId: 'stream', targetMachineId: machineId },
          fidelity: 'streamFrame', navigationGeneration: 1, mimeType: 'video/webm', retentionClass: 'preSend',
          recordingCapabilities: {
            enabled: true, attachmentsEnabled: true, available: true, supportedCaptureKinds: ['streamFrameCapture'],
            supportedMimeTypes: ['video/webm'], supportedAdapterKinds: ['streamedBrowserSurface'], maxFps: 12,
            audioSupported: false, cursorOverlaySupported: false, actionTimelineChaptersSupported: false,
            supportedRetentionClasses: ['preSend'], disabledReasons: [], policyDeniedReasons: [],
          },
        }, fixture.context('member'))).toMatchObject({ status: 'started' });
        const stopped = await recorder.stopRecording({ recordingId: 'failed-recording' });
        expect(stopped).toMatchObject({ status: 'failed', saveFailure: 'transcript_attach_failed' });
        expect(stopped).not.toHaveProperty('recording.mediaRef');
        const path = await findVideo(fixture.root);
        if (!path) throw new Error('Expected the failed attachment workspace draft');
        const storageService = await routes.getService(target);
        await storageService.refresh();
        const [item] = await list();
        expect(item).toMatchObject({ path, collectable: true });

        const failed = await discard(item.itemId, path);
        expect(fixture.channels.at(-1)).toEqual(['action']);
        expect(failed).toMatchObject([{ itemId: item.itemId, status: 'failed', reason: { code: 'operation_failed' } }]);
        await expect(readFile(path)).resolves.toEqual(webm);
        await storageService.refresh();
        expect(await list()).toMatchObject([{ itemId: item.itemId, path, collectable: true }]);

        expect(await discard(item.itemId, path)).toMatchObject([{ itemId: item.itemId, status: 'deleted' }]);
        expect(fixture.channels.slice(-2)).toEqual([['action'], ['action']]);
        await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
        await storageService.refresh();
        expect(await list()).toEqual([]);
      } finally {
        routes.dispose();
        await recorder.dispose();
      }
    }, 'machine_only', true);
  } finally {
    await disposeNative();
  }
});

it('refuses another Account’s save before any capture or member operation', async () => {
  await withMemberSessionFixture(async (fixture) => {
    const admitted = await writerFor(fixture, true).admitRecording!({
      recording,
      context: fixture.context('other-member'),
    });
    expect(admitted).toEqual({
      ok: false,
      reason: {
        code: 'recording_session_not_owned',
        message: expect.any(String),
      },
    });
    expect(fixture.channels).toEqual([]);
  });
});
