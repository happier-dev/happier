import { projectCurrentAgentSessionView } from '@happier-dev/agents';
import { SessionMetadataTuplePatchV1Schema, SessionMetadataTuplePatchSuccessV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { SessionTurnsProjectionV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import axios from 'axios';
import { AccountSelfProfileV1Schema } from '@happier-dev/protocol/account/profile';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { openSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { buildSessionWorkspaceLocationV1 } from '@happier-dev/protocol/sessions/metadata/sessionWorkspaceLocationV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SessionForkRpcResultSchema } from '@happier-dev/protocol/sessions/fork';
import { SessionProviderBindingMetadataV1Schema } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { SPAWN_SESSION_ERROR_CODES } from '@/session/shared/spawnSessionContract';

import * as persistence from '@/persistence';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import { buildSessionMetadataEnvelopeCreateFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { sealSessionStoredContent } from '@/session/transport/encryption/sessionStoredContentCodec';
import { createReplayMessagesPage } from '@/session/replay/replayMessagesFixture.testkit';
import { createAccountEncryptionCurrentnessFixture, createCurrentSessionProjectionRecordFixture, createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { registerSessionLifecycleRpcHandlers } from '@/rpc/handlers/sessionLifecycle';
import type { RpcHandler } from '@/api/rpc/types';
import { createRpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerMachineSessionRpcHandlers } from '@/api/machine/rpcHandlers.sessions';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createMachineSessionLifecycleActionExecutor } from '@/session/actions/sessionLifecycleActions';
let runtimeHome = '';
beforeAll(async () => {
  runtimeHome = await createTempDir('happier-fork-workspace-');
  const registry = await resolveExecutablePluginRuntimeRegistry({ happyHomeDir: runtimeHome,
    resolveDevelopmentSourceAuthority: ({ pluginId, rootPath }) => ({ kind: 'development',
      registeredRootId: `fork-workspace:${pluginId}`, canonicalRoot: rootPath, observedRevision: 1 }),
  });
  const result = await pluginReloadController.adoptPreparedRuntimeRegistry({ registry,
    changedPluginIds: ['happier.agent.claude'], durableRevision: 1, runningSessionDisposition: 'retainRunningSessions' });
  expect(result.ok).toBe(true);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
afterAll(async () => {
  await pluginReloadController.shutdown();
  if (runtimeHome) await removeTempDir(runtimeHome);
});

describe('fork workspace path through the lifecycle RPC', () => {
  it.each([
    ['plain', 'bound', '', 'fork', undefined], ['e2ee', 'bound', '', 'fork', undefined],
    ['plain', 'admitted', '', 'fork', undefined], ['plain', 'replacement', '', 'fork', undefined],
    ['plain', 'unknown', '', 'fork', undefined], ['plain', 'unknown', '/agent/project', 'fork', undefined],
    ['plain', 'bound', '', 'fork', 'profile:caller'], ['plain', 'bound', '', 'fork', null],
    ['plain', 'bound', '', 'firstPrompt', undefined, 'claude'],
    ['e2ee', 'bound', '', 'firstPrompt', undefined, 'muse'],
    ['plain', 'bound', '', 'firstPrompt', undefined, 'claude', 3],
    ['e2ee', 'bound', '', 'firstPrompt', undefined, 'muse', 3],
    ['plain', 'bound', '', 'laterPrompt', undefined, 'muse', 3],
    ['e2ee', 'bound', '', 'laterPrompt', undefined, 'muse', 3],
    ['plain', 'bound', '', 'nativeLaterPrompt', undefined, 'muse', 3],
    ['e2ee', 'bound', '', 'nativeLaterPrompt', undefined, 'muse', 3],
    ['plain', 'bound', '', 'continue', undefined], ['e2ee', 'bound', '', 'continue', undefined],
    ['plain', 'bound', '', 'continue', 'profile:caller'], ['plain', 'bound', '', 'continue', null],
    ['plain', 'bound', '', 'fork', undefined, 'claude', 3, 'stored_content_unavailable'],
    ['e2ee', 'bound', '', 'fork', undefined, 'claude', 3, 'different_row'],
    ['plain', 'bound', '', 'fork', undefined, 'claude', 3, 'first_user_read_unavailable'],
    ['plain', 'bound', '', 'fork', undefined, 'claude', 3, 'not_authenticated'],
    ['e2ee', 'bound', '', 'fork', undefined, 'claude', 3, 'authorization_refused'],
    ['plain', 'bound', '/agent/project', 'fork', undefined, 'claude', 1, 'provider_binding_changed'],
  ] as const)('preserves child metadata for a %s Account (%s receiver, root %s, %s, profile %s)', async (mode, receiver, candidatePath, family, approvalProfileId, agentId = 'claude', firstUserSeq = 1, cutoffFailure) => {
    const secret = new Uint8Array(32).fill(9);
    const credentials: persistence.StoredCredentials = { token: 'fixture-token',
      encryption: mode === 'plain' ? null : { type: 'legacy', secret } };
    const parentSessionId = 'c1234567890123456789012345';
    const machineId = 'machine-1';
    const nativeFork = family === 'nativeLaterPrompt';
    const childSessionId = 'c1234567890123456789012346';
    const nativeCheckpoint = { lastTurnId: 'native-finished-turn' };
    const descriptor = { v: 1 as const, agentId, agent: { providerSessionId: 'provider-parent' } };
    const selectNativeTarget = {
      sessionId: parentSessionId, providerSessionId: 'provider-parent', cwd: '/host/project',
      target: { turnId: 'done-turn', providerCheckpoint: nativeCheckpoint },
    };
    const modeFields = mode === 'plain' ? { storedContentMode: 'plain' as const }
      : { storedContentMode: 'e2ee' as const, encryptionKey: secret, encryptionVariant: 'legacy' as const };
    const providerBinding = cutoffFailure === 'provider_binding_changed' ? SessionProviderBindingMetadataV1Schema.parse({
      v: 1, connectionId: 'pc_work', contributionKey: 'plugin.gateway/gateway', connectionRevision: 2,
      protocol: 'openai-responses', materialization: 'engineConfig', adapterBindingKey: 'gateway',
      compatibilityFingerprint: 'compatibility-v1', bindingSecurityFingerprint: 'security-v1',
      displaySnapshot: { providerName: 'Gateway', connectionName: 'Work', connectionRole: 'named', connectionDisplayNameMode: 'custom' },
    }) : undefined;
    const parentMetadata = { path: candidatePath, host: 'fixture-host', machineId, flavor: agentId, approvalProfileId: 'profile:source',
      ...(providerBinding ? { providerBindingV1: providerBinding } : {}),
      sessionWorkspaceLocationV1: buildSessionWorkspaceLocationV1({ machineId,
        agentPath: '/agent/project', machinePath: '/host/project' }) };
    const fields = buildSessionMetadataEnvelopeCreateFields({ writePolicy: admitAccountWritePolicy({ mode: mode, accountScopedWriteV2At: null }), credentials, accountEncryptionMode: mode,
      metadata: nativeFork ? projectCurrentAgentSessionView(parentMetadata, {
        agentId, runtimeDescriptor: descriptor, nativeResumeIdentity: { v: 1, vendorResumeId: 'provider-parent' },
      }) : parentMetadata, agentState: null, ...modeFields,
    });
    const parent = createCurrentSessionProjectionRecordFixture({
      ...createSessionNotificationContextFixture(parentSessionId), seq: firstUserSeq === 1 ? 1 : 7, encryptionMode: mode,
      metadataLayoutVersion: fields.metadataLayoutVersion, metadata: fields.sharedMetadata.ciphertext,
      ownerMetadata: fields.ownerMetadata, agentState: fields.agentState,
    });
    let child: typeof parent | undefined;
    const firstPrompt = '  Continue the workspace task\n';
    const crypto = mode === 'plain' ? { mode: 'plain' as const, ctx: null }
      : { mode: 'e2ee' as const, ctx: { encryptionKey: secret, encryptionVariant: 'legacy' as const } };
    const first = { id: 'first-message', seq: firstUserSeq, createdAt: firstUserSeq, messageRole: 'user',
      content: sealSessionStoredContent({ ...crypto,
        payload: { role: 'user', content: { type: 'text', text: 'Continue the workspace task' },
          ...(family === 'firstPrompt' ? { meta: { displayText: firstPrompt } } : {}) } }),
    };
    const laterDisplayText = '  Revise the workspace task\n';
    const later = { id: 'later-message', seq: 7, createdAt: 7, messageRole: 'user',
      content: sealSessionStoredContent({ ...crypto, payload: { role: 'user', content: { type: 'text', text: 'Later prompt' },
        meta: { displayText: laterDisplayText } } }) };
    const startup = { id: 'startup-message', seq: 1, createdAt: 1, messageRole: mode === 'e2ee' ? null : 'agent',
      content: sealSessionStoredContent({ ...crypto, payload: { role: 'agent', content: { type: 'text', text: 'Startup output' } } }) };
    const messages = createReplayMessagesPage({ hasMore: false, messages: [first] });
    let createdOwnerMetadata: unknown;
    const unexpectedRequests: string[] = [];
    // Authentication/persistence and HTTP are system boundaries. RPC dispatch,
    // owner-envelope opening, Agent resolution, replay and creation stay real.
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
    vi.stubGlobal('fetch', vi.fn(async value => {
      const url = String(value);
      if (url.endsWith('/v1/features')) return Response.json({ features: {}, capabilities: {
        encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: mode },
      } });
      if (url.endsWith('/v1/account/profile?projection=self')) {
        return Response.json(AccountSelfProfileV1Schema.parse({ id: 'fixture-account' }));
      }
      unexpectedRequests.push(url);
      return Response.json({}, { status: 404 });
    }));
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      const { pathname: path, searchParams } = new URL(String(url));
      if (path === `/v2/sessions/${parentSessionId}`) return { status: 200, data: { session: parent } };
      if (nativeFork && path === `/v2/sessions/${childSessionId}` && child) return { status: 200, data: { session: child } };
      if (nativeFork && path === `/v1/sessions/${parentSessionId}/turns`) {
        return { status: 200, data: SessionTurnsProjectionV1Schema.parse({
          v: 1, sessionId: parentSessionId, updatedAt: 6, turns: [{
            turnId: 'done-turn', agentTurnId: nativeCheckpoint.lastTurnId, agentId, status: 'completed',
            startedAt: 3, updatedAt: 6, terminalAt: 6,
            transcriptAnchors: { startUserMessageSeq: 3, startSeqInclusive: 3, endSeqInclusive: 6, providerCheckpoint: nativeCheckpoint },
            rollback: { state: 'eligible', updatedAt: 6 },
          }],
        }) };
      }
      if (nativeFork && path === `/v1/sessions/${childSessionId}/messages`) {
        return { status: 200, data: createReplayMessagesPage({ hasMore: false, messages: [] }) };
      }
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode }) };
      if (path === `/v1/sessions/${parentSessionId}/messages`) {
        if (firstUserSeq === 1) return { status: 200, data: messages };
        if (searchParams.has('afterSeq') && searchParams.get('role') === 'user' && searchParams.get('scope') === 'main') {
          const candidates = [startup, first, later].filter(row =>
            row.seq > Number(searchParams.get('afterSeq')) && (row.messageRole === 'user' || row.messageRole === null));
          const rows = candidates.slice(0, Number(searchParams.get('limit')));
          return { status: 200, data: createReplayMessagesPage({
            hasMore: candidates.length > rows.length, messages: rows, direction: 'forward',
          }) };
        }
        if (nativeFork && searchParams.has('afterSeq')) {
          const rows = [startup, first, later].filter(row => row.seq > Number(searchParams.get('afterSeq')));
          return { status: 200, data: createReplayMessagesPage({ hasMore: false, messages: rows, direction: 'forward' }) };
        }
        const beforeSeq = config?.params?.beforeSeq ?? Number(searchParams.get('beforeSeq'));
        const selected = [startup, first, later].findLast(row => row.seq < beforeSeq);
        return { status: 200, data: createReplayMessagesPage({ hasMore: !!selected && selected.seq > 1, messages: selected ? [selected] : [] }) };
      }
      if (path === '/v2/account/settings') return { status: 200,
        data: AccountSettingsV2GetResponseSchema.parse({ content: null, version: 0 }) };
      unexpectedRequests.push(path);
      return { status: 404, data: {} };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/sessions') {
        createdOwnerMetadata = body && typeof body === 'object' ? Reflect.get(body, 'ownerMetadata') : undefined;
        // Stop at the real Home creation boundary; this regression does not
        // simulate a daemon runner or claim native Agent startup succeeded.
        return { status: 503, data: {} };
      }
      unexpectedRequests.push(path);
      return { status: 404, data: {} };
    });
    if (nativeFork) vi.spyOn(axios, 'patch').mockImplementation(async (url, body) => {
      const path = new URL(String(url)).pathname;
      if (path !== `/v2/sessions/${childSessionId}` || !child) {
        unexpectedRequests.push(path);
        return { status: 404, data: {} };
      }
      const patch = SessionMetadataTuplePatchV1Schema.parse(body);
      if (patch.mode !== 'owner') throw new Error('Expected the canonical child owner metadata patch');
      expect(patch.sharedMetadata.expectedVersion).toBe(child.metadataVersion);
      expect(patch.agentState.expectedVersion).toBe(child.agentStateVersion);
      child = { ...child, metadata: patch.sharedMetadata.ciphertext, ownerMetadata: patch.ownerMetadata,
        metadataVersion: child.metadataVersion + 1, agentState: patch.agentState.ciphertext };
      return { status: 200, data: SessionMetadataTuplePatchSuccessV1Schema.parse({
        success: true, metadataLayoutVersion: 1, sharedMetadata: { version: child.metadataVersion },
        agentState: { version: child.agentStateVersion },
      }) };
    });
    const rpcHandlers = new Map<string, RpcHandler>();
    const machineHandlers = {
      spawnSession: async (request: SpawnSessionOptions) => {
        if (!nativeFork) throw new Error('Home refused creation before OS launch');
        expect(request.nativeForkSource).toEqual(selectNativeTarget);
        if (child) return { type: 'success' as const, sessionId: childSessionId };
        const childFields = buildSessionMetadataEnvelopeCreateFields({
          writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
          credentials, accountEncryptionMode: mode,
          metadata: { path: '/host/project', host: 'fixture-host', machineId, flavor: agentId },
          agentState: null, ...modeFields,
        });
        child = createCurrentSessionProjectionRecordFixture({
          ...createSessionNotificationContextFixture(childSessionId), seq: 0, encryptionMode: mode,
          metadataLayoutVersion: childFields.metadataLayoutVersion, metadata: childFields.sharedMetadata.ciphertext,
          ownerMetadata: childFields.ownerMetadata, agentState: childFields.agentState,
        });
        return { type: 'success' as const, sessionId: childSessionId };
      },
      stopSession: async () => { throw new Error('Replay must not stop its parent'); },
      requestShutdown: () => undefined,
    };
    const manager = createRpcHandlerManager({ scopePrefix: machineId, scopeKind: 'machine', localMachineId: machineId,
      encryptionKey: secret, encryptionVariant: 'legacy', encryptionMode: 'plain' });
    if (receiver === 'bound') registerMachineSessionRpcHandlers({ rpcHandlerManager: manager,
      handlers: machineHandlers, deps: { currentMachineId: machineId,
        ...(nativeFork ? { awaitAgentSessionOpen: async () => ({
          status: 'opened' as const, request: {
            kind: 'fork' as const, sessionId: childSessionId, cwd: '/host/project', source: selectNativeTarget,
          },
        }) } : {}),
      } });
    registerSessionLifecycleRpcHandlers({
      rpcHandlerManager: { registerHandler: (method, handler) => { rpcHandlers.set(method, handler); } },
      actionExecutor: createMachineSessionLifecycleActionExecutor({
        handlers: machineHandlers,
        ...(receiver === 'bound' || receiver === 'replacement' ? { deps: { currentMachineId: machineId } } : {}),
      }), actionIds: ['session.fork', 'session.continue_with_replay'],
    });
    const method = family === 'continue' ? RPC_METHODS.SESSION_CONTINUE_WITH_REPLAY : RPC_METHODS.SESSION_FORK;
    const profileSelection = approvalProfileId === undefined ? {} : { approvalProfileId };
    if (family === 'firstPrompt' && (mode === 'e2ee' || firstUserSeq > 1)) {
      await expect(manager.invokeLocal(method, {
        v: 1, parentSessionId, forkPoint: { type: 'seq', upToSeqInclusive: firstUserSeq === 1 ? 2 : 7 }, strategy: 'first_prompt',
      })).resolves.toMatchObject({ ok: false,
        errorCode: firstUserSeq === 1 ? 'target_unavailable' : SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
        effectAttempted: false,
      });
      expect(createdOwnerMetadata).toBeUndefined();
    }
    const selectedFork = { v: 1, parentSessionId, forkPoint: { type: 'seq', upToSeqInclusive: 7 }, strategy: 'replay' };
    if (cutoffFailure === 'provider_binding_changed') {
      const result = manager.invokeLocal(method, selectedFork).then(value => SessionForkRpcResultSchema.parse(value));
      await expect(result).resolves.toMatchObject({ ok: false, errorCode: 'provider_binding_changed', effectAttempted: false,
        errorDetail: { kind: 'provider_error', providerError: { code: 'provider_binding_changed', connectionId: 'pc_work' } },
      });
      expect(createdOwnerMetadata).toBeUndefined();
      expect(unexpectedRequests).toEqual([]);
      return;
    }
    if (cutoffFailure) {
      const readRoute = vi.mocked(axios.get).getMockImplementation();
      if (!readRoute) throw new Error('Missing Home read route');
      let failedLookup = false;
      vi.mocked(axios.get).mockImplementation(async (url, config) => {
        const { pathname, searchParams } = new URL(String(url));
        const refusedRead = cutoffFailure === 'first_user_read_unavailable'
          ? searchParams.get('role') === 'user' && searchParams.has('afterSeq')
          : config?.params?.beforeSeq === 8;
        if (!failedLookup && refusedRead && pathname === `/v1/sessions/${parentSessionId}/messages`) {
          failedLookup = true;
          if (cutoffFailure === 'first_user_read_unavailable') return { status: 503, data: {} };
          if (cutoffFailure === 'not_authenticated') return { status: 401, data: {} };
          if (cutoffFailure === 'authorization_refused') return { status: 403, data: { error: 'session_access_denied' } };
          return cutoffFailure === 'stored_content_unavailable'
            ? { status: 503, data: { error: 'session_transcript_stored_content_unavailable' } }
            : { status: 200, data: createReplayMessagesPage({ hasMore: false, messages: [first] }) };
        }
        return await readRoute(url, config);
      });
      const request = manager.invokeLocal(method, selectedFork);
      if (cutoffFailure === 'not_authenticated' || cutoffFailure === 'authorization_refused') {
        await expect(request).rejects.toMatchObject(cutoffFailure === 'not_authenticated'
          ? { code: 'not_authenticated', response: { status: 401 } }
          : { code: 'session_access_denied', response: { status: 403 } });
        expect(failedLookup).toBe(true);
        expect(createdOwnerMetadata).toBeUndefined();
        expect(unexpectedRequests).toEqual([]);
        return;
      }
      const failure = SessionForkRpcResultSchema.parse(await request);
      expect(failedLookup).toBe(true);
      expect(createdOwnerMetadata).toBeUndefined();
      expect(failure).toMatchObject({ ok: false, effectAttempted: false, failureCause: {
        phase: 'session.fork_cutoff',
        ...(cutoffFailure === 'stored_content_unavailable'
          ? { errorCode: 'session_transcript_stored_content_unavailable', httpStatus: 503 }
          : cutoffFailure === 'different_row'
            ? { errorCode: 'target_unavailable', httpStatus: null }
            : { errorCode: null, httpStatus: 503 }),
      } });
    }
    const input = family === 'firstPrompt'
      ? { v: 1, parentSessionId, forkPoint: { type: 'seq', upToSeqInclusive: firstUserSeq }, strategy: mode === 'e2ee' ? 'first_prompt' : 'auto' }
      : nativeFork ? { ...selectedFork, strategy: 'native', requestId: 'muse-draft-fork' }
      : family === 'laterPrompt' ? selectedFork
      : family === 'fork'
      ? cutoffFailure ? selectedFork : { v: 1, parentSessionId, forkPoint: { type: 'latest' }, strategy: 'replay', ...profileSelection }
      : { directory: '/host/project', backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
        replay: { previousSessionId: parentSessionId }, ...profileSelection };
    const result = receiver === 'bound'
      ? await manager.invokeLocal(method, input)
      : await rpcHandlers.get(method)?.(input,
      receiver === 'admitted' || receiver === 'replacement' ? {
        signal: new AbortController().signal,
        machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner',
          machineId: receiver === 'replacement' ? 'machine-new' : machineId,
          installationId: 'fixture-installation', role: 'use', encryptionMode: mode },
      } : undefined);
    if (!candidatePath && (receiver === 'replacement' || receiver === 'unknown')) {
      expect(result).toMatchObject({ ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST });
      expect(createdOwnerMetadata).toBeUndefined();
      expect(unexpectedRequests).toEqual([]);
      return;
    }
    if (nativeFork) {
      expect(result).toMatchObject({ ok: true, childSessionId });
      const reopened = await fetchSessionByIdCompat({ reason: 'manual-recovery', token: credentials.token, sessionId: childSessionId });
      if (!reopened) throw new Error('Expected to reopen the committed fork child');
      expect(reopened).toMatchObject({ seq: 0, pendingCount: 0 });
      expect(tryDecryptSessionOwnerMetadataView({ credentials, rawSession: reopened, accountEncryptionMode: mode })).toMatchObject({
        forkV1: { parentSessionId, parentCutoffSeqInclusive: 6, strategy: 'provider_native', requestId: 'muse-draft-fork' },
        forkInitialPromptV1: { v: 1, text: laterDisplayText, sourceMessageId: 'later-message' },
      });
      await updateSessionMetadataWithRetry({
        token: credentials.token, credentials, sessionId: childSessionId, rawSession: reopened,
        updater: metadata => {
          const next = { ...metadata };
          delete next.forkInitialPromptV1;
          return next;
        },
      });
      expect(await manager.invokeLocal(method, input)).toMatchObject({ ok: true, childSessionId });
      const rejoined = await fetchSessionByIdCompat({ reason: 'manual-recovery', token: credentials.token, sessionId: childSessionId });
      if (!rejoined) throw new Error('Expected to reopen the rejoined fork child');
      const rejoinedMetadata = tryDecryptSessionOwnerMetadataView({ credentials, rawSession: rejoined, accountEncryptionMode: mode });
      expect(rejoinedMetadata).toMatchObject({ forkV1: { parentSessionId, parentCutoffSeqInclusive: 6 } });
      expect(rejoinedMetadata?.forkInitialPromptV1).toBeUndefined();
      expect(createdOwnerMetadata).toBeUndefined();
      expect(unexpectedRequests).toEqual([]);
      return;
    }
    expect(result).toMatchObject({ ...(family === 'continue' ? { type: 'error' } : { ok: false }), errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
      errorMessage: 'Unexpected status from /v1/sessions: 503' });
    const opened = openSessionOwnerMetadataEnvelopeV1({ accountMode: mode,
      envelope: createdOwnerMetadata, ...(mode === 'e2ee' ? { material: { type: 'legacy', secret } as const } : {}) });
    expect(opened).toMatchObject({ ok: true, ownerMetadata: { workspace: { path: receiver === 'unknown' ? candidatePath : '/host/project' },
      runtime: { approvalProfileId: approvalProfileId === undefined ? 'profile:source' : approvalProfileId },
      history: family === 'firstPrompt' ? {
        forkV1: { parentSessionId, parentCutoffSeqInclusive: 0 },
        forkInitialPromptV1: { v: 1, text: firstPrompt, sourceMessageId: 'first-message' },
      } : { replaySeedV1: { sourceSessionId: parentSessionId, seedText: expect.stringContaining('Continue the workspace task') } },
    } });
    if (family === 'firstPrompt' && opened.ok) expect(opened.ownerMetadata.history).not.toHaveProperty('replaySeedV1');
    if (family === 'laterPrompt' && opened.ok) {
      expect(opened.ownerMetadata.history).toMatchObject({
        forkV1: { parentSessionId, parentCutoffSeqInclusive: 6 },
        forkInitialPromptV1: { v: 1, text: laterDisplayText, sourceMessageId: 'later-message' },
      });
      expect(opened.ownerMetadata.history?.replaySeedV1?.seedText).not.toContain('Later prompt');
      expect(opened.ownerMetadata.history?.replaySeedV1?.seedText).not.toContain('Revise the workspace task');
    }
    if (cutoffFailure && opened.ok) {
      expect(opened.ownerMetadata.history?.forkV1).toMatchObject({ parentCutoffSeqInclusive: 6 });
      expect(opened.ownerMetadata.history?.replaySeedV1?.seedText).not.toContain('Later prompt');
    }
    expect(unexpectedRequests).toEqual([]);
  });
});
