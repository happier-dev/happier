import { projectCurrentAgentSessionView } from '@happier-dev/agents';
import { AgentRuntimeDaemonServiceSessionOpenAttestationV1Schema } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { AUGGIE_ACP_RUNTIME_DEFINITION } from '../../../../../../packages/plugins/auggie/src/agent/acp/definition';
import { requestAcpProcessFork } from '@/agent/acp/runtime/publicSession/processFork';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { awaitTrackedRunnerAgentSessionOpen } from '@/daemon/agentRuntime/runnerAgentSessionOpenAttestation';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { buildSessionWorkspaceLocationV1 } from '@happier-dev/protocol/sessions/metadata/sessionWorkspaceLocationV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { SPAWN_SESSION_ERROR_CODES } from '@/session/shared/spawnSessionContract';

import { buildProviderPromptWithReplaySeed } from '@/agent/runtime/replaySeed/replaySeedV1';
import * as persistence from '@/persistence';
import { ApiClient } from '@/api/api';
import { prepareRequesterCredentials } from '@/api/accountSignInForOtherComputer';
import { ensureMachineRegistered } from '@/api/machine/ensureMachineRegistered';
import { initialMachineMetadata } from '@/daemon/machine/metadata';
import { accountSettingsParse } from '@happier-dev/protocol';
import { encodeBase64, encrypt } from '@/api/encryption';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { persistTerminalEnrollmentCredential } from '@/auth/persistTerminalEnrollmentCredential';
import { configuration, reloadConfiguration } from '@/configuration';
import { buildSessionMetadataEnvelopeCreateFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { openSessionStoredContent, sealSessionStoredContent } from '@/session/transport/encryption/sessionStoredContentCodec';
import { openSessionEncryptionContextFromCredentials, tryDecryptSessionOwnerMetadata } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { createCurrentSessionProjectionRecordFixture, createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { CLI_HOME_SELECTION_ENV_KEYS, REPLACED_HOME_RECORD_REVISION, createTwiceReplacedRecoveryAccount, startReplacedRecoveryHome } from '@/testkit/auth/rotatedRecoveryAccount';
import { createDeferred } from '@/testkit/async/deferred';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { registerSessionLifecycleRpcHandlers } from '@/rpc/handlers/sessionLifecycle';
import { createRpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerMachineSessionRpcHandlers } from '@/api/machine/rpcHandlers.sessions';
import { createTempDir, removeTempDir, withTempDir } from '@/testkit/fs/tempDir';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createMachineSessionLifecycleActionExecutor } from '@/session/actions/sessionLifecycleActions';
import { getSessionHostBridge } from '@/agent/runtime/bridges/session/SessionHostBridge';
import { createForkSessionLifecycleActionHandler } from './createForkSessionLifecycleActionHandler';
import type { SessionLifecycleActionHandler } from './sessionLifecycleTypes';

const env = createEnvKeyScope(['HAPPIER_HOME_DIR', ...CLI_HOME_SELECTION_ENV_KEYS]);
let runtimeHome = '';
beforeAll(async () => {
  runtimeHome = await createTempDir('happier-fork-retained-');
  const registry = await resolveExecutablePluginRuntimeRegistry({ happyHomeDir: runtimeHome,
    resolveDevelopmentSourceAuthority: ({ pluginId, rootPath }) => ({ kind: 'development',
      registeredRootId: `fork-retained:${pluginId}`, canonicalRoot: rootPath, observedRevision: 1 }),
  });
  const result = await pluginReloadController.adoptPreparedRuntimeRegistry({ registry,
    changedPluginIds: ['happier.agent.claude', 'happier.agent.auggie'], durableRevision: 1, runningSessionDisposition: 'retainRunningSessions' });
  expect(result.ok).toBe(true);
});
afterEach(() => { vi.restoreAllMocks(); env.restore(); reloadConfiguration(); });
afterAll(async () => {
  await pluginReloadController.shutdown();
  if (runtimeHome) await removeTempDir(runtimeHome);
});

const homeId = 'srv_12345678901234567890123456789015';
const accountId = 'rotated-fork-owner';
const machineId = 'machine-1';
const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId, sid: 'paired',
  provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.sig`;
/** A transcript row: its role and either its text or its whole stored message content. */
type Turn = readonly ['user' | 'agent', string | Readonly<Record<string, unknown>>];

const visualItem = { v: 1, destination: 'transcript', title: 'Retained graph', frame: 'card', height: { mode: 'auto', fallback: 'regular' },
  source: { kind: 'declarative', document: { version: 1, root: { kind: 'markdown', text: 'Retained visual content' } } } } as const;
/** An Agent's acknowledged transcript visual: the Board upsert call and the Home's result, as the native transcript stores them. */
function visualTurns(serverId: string, sessionId: string, itemId: string): readonly Turn[] {
  const input = { sessionId, itemId, expectedItemRevision: null, destination: 'transcript', item: visualItem };
  const output = { v: 1, serverId, sessionId, itemDestination: 'transcript', destination: null,
    result: { operation: 'upsert_item', itemId, itemRevision: REPLACED_HOME_RECORD_REVISION, outcome: 'created' } };
  return [
    ['agent', { type: 'acp', agentId: 'codex', data: { type: 'tool-call', callId: itemId, name: 'session_board_item_upsert', id: `${itemId}-call`, input } }],
    ['agent', { type: 'acp', agentId: 'codex', data: { type: 'tool-result', callId: itemId, id: `${itemId}-result`, output } }],
  ];
}

/**
 * A Machine paired again after two recovery-key replacements forks Sessions through the real lifecycle RPC. Every row,
 * key and transcript entry is produced by the real writers and served by the Home over HTTP. By default the Home stops
 * the fork at child creation (503), so the recorded creation body is the child the fork would have written; with
 * `creation: 'commit'` it commits that child and the daemon attaches it.
 */
async function pairedMachine(
  dir: string,
  forkPeer?: { sourceId: string; ambiguous: boolean },
  configure?: Parameters<typeof startReplacedRecoveryHome>[0]['configure'],
) {
  const account = await createTwiceReplacedRecoveryAccount({ homeId, accountId });
  const home = await startReplacedRecoveryHome({ homeId, accountId, account, configure });
  onTestFinished(async () => { await home.close(); });
  env.patch({ HAPPIER_HOME_DIR: dir, ...Object.fromEntries(CLI_HOME_SELECTION_ENV_KEYS.map(key => [key, undefined])),
    HAPPIER_SERVER_URL: home.origin });
  reloadConfiguration();
  await persistTerminalEnrollmentCredential({ token, runtimeOrigin: home.origin,
    opened: { type: 'rotatedContent', contentRoot: account.contentRoot, recoveryLocator: account.locator, authenticated: true } });
  const credentials = (await persistence.readStoredCredentialsForServerId(configuration.activeServerId))!;
  expect(credentials.encryption?.type).toBe('rotatedContent');
  // The daemon's own registration: after a replacement a child is created only for a Machine the Home knows.
  await ensureMachineRegistered({ api: await ApiClient.create(credentials), machineId, metadata: initialMachineMetadata });
  const signedIn = vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);

  const original = { token, encryption: { type: 'legacy' as const, secret: account.original } };
  const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: account.currentness.accountScopedWriteV2At });
  const metadata = (title: string) => ({ path: '', host: 'fixture-host', machineId, flavor: 'claude',
    summary: { text: title, updatedAt: 5 },
    sessionWorkspaceLocationV1: buildSessionWorkspaceLocationV1({ machineId, agentPath: '/agent/project', machinePath: '/host/project' }) });
  /** Stores a Session the way `writer` created it; `layout0` is the pre-envelope shape, `sharedMetadata` overrides the stored text. */
  const store = async (input: Readonly<{ id: string; writer: typeof original | typeof credentials; title: string; turns: readonly Turn[];
    layout0?: boolean; sharedMetadata?: string; ownerMetadataFrom?: string; nativeSourceId?: string }>) => {
    const key = await createResourceDataKey({ credentials: input.writer, mode: 'e2ee', suite: 'self', purpose: 'session' });
    if (key.mode !== 'e2ee') throw new Error('Expected an encrypted Session producer');
    const ctx = { encryptionKey: key.dataKey, encryptionVariant: 'dataKey' as const };
    const fields = buildSessionMetadataEnvelopeCreateFields({ credentials: input.writer, accountEncryptionMode: 'e2ee',
      storedContentMode: 'e2ee', ...ctx, writePolicy, metadata: input.nativeSourceId
        ? projectCurrentAgentSessionView(metadata(input.title), {
          agentId: 'auggie',
          runtimeDescriptor: { v: 1, agentId: 'auggie', agent: { providerSessionId: input.nativeSourceId } },
          nativeResumeIdentity: { v: 1, vendorResumeId: input.nativeSourceId },
        }) : metadata(input.title), agentState: null });
    const ownerMetadata = input.ownerMetadataFrom ? home.state.sessions.get(input.ownerMetadataFrom)!.ownerMetadata : fields.ownerMetadata;
    home.state.sessions.set(input.id, createCurrentSessionProjectionRecordFixture({
      ...createSessionNotificationContextFixture(input.id), seq: input.turns.length, encryptionMode: 'e2ee',
      dataEncryptionKey: key.dataEncryptionKey, agentState: null,
      ...(input.layout0
        ? { metadata: encodeBase64(encrypt(key.dataKey, 'dataKey', metadata(input.title))) }
        : { metadataLayoutVersion: fields.metadataLayoutVersion, metadata: input.sharedMetadata ?? fields.sharedMetadata.ciphertext,
          ownerMetadata }),
    }));
    home.state.messages.set(input.id, input.turns.map(([role, content], index) => ({ seq: index + 1, createdAt: 10 + index,
      messageRole: role, content: sealSessionStoredContent({ mode: 'e2ee', ctx,
        payload: { role, content: typeof content === 'string' ? { type: 'text', text: content } : content } }) })));
    return ctx;
  };

  const nativeChildId = 'refused-native-child';
  let forkSource: NonNullable<SpawnSessionOptions['nativeForkSource']> | undefined;
  const machineHandlers = {
    // The daemon attaches the committed child the creator names.
    spawnSession: vi.fn(async (options: SpawnSessionOptions) => {
      if (options.nativeForkSource && forkPeer) {
        forkSource = options.nativeForkSource;
        return { type: 'success' as const, sessionId: nativeChildId };
      }
      if (!options.existingSessionId) throw new Error('A replay fork launches only a committed child');
      return { type: 'success' as const, sessionId: options.existingSessionId };
    }),
    stopSession: async (sessionId: string) => {
      if (forkPeer && sessionId === nativeChildId) return true;
      throw new Error('A fork never stops its parent');
    },
    requestShutdown: () => undefined,
  };
  const manager = createRpcHandlerManager({ scopePrefix: machineId, scopeKind: 'machine', localMachineId: machineId,
    encryptionKey: new Uint8Array(32).fill(9), encryptionVariant: 'legacy', encryptionMode: 'plain' });
  registerMachineSessionRpcHandlers({ rpcHandlerManager: manager, handlers: machineHandlers, deps: {
    currentMachineId: machineId,
    ...(forkPeer ? { awaitAgentSessionOpen: async (input: Pick<Parameters<typeof awaitTrackedRunnerAgentSessionOpen>[0], 'sessionId' | 'signal' | 'timeoutMs'>) => {
      if (!forkSource || input.sessionId !== nativeChildId) throw new Error('Expected the daemon to observe the native child');
      expect(forkSource.providerSessionId).toBe(forkPeer.sourceId);
      const source = forkSource;
      const signal = new AbortController().signal;
      const script = writeAcpTestAgentScript({ dir, fileName: 'fork-refusal.mjs', source: forkPeer.ambiguous
        ? "console.error('Fork outcome unknown'); process.exitCode = 1;"
        : `console.error("No session found matching '" + process.argv[3] + "'"); process.exitCode = 1;` });
      const exec = createStablePluginExecService({ signal, isOccurrenceCurrent: () => true,
        resolveExecutable: async () => ({ command: process.execPath, args: [script] }), resolvePath: async () => dir });
      const failure: unknown = await requestAcpProcessFork({
        command: AUGGIE_ACP_RUNTIME_DEFINITION.history.forkCommand, sourceProviderSessionId: forkSource.providerSessionId,
        exec, launch: { executable: { kind: 'systemTool', id: 'auggie' }, cwd: dir }, options: { signal },
      }).catch((error: unknown) => error);
      if (!(failure instanceof Error)) throw new Error('Expected the peer to refuse the fork');
      // Observe the actual peer failure across the daemon runner-attestation boundary.
      return await awaitTrackedRunnerAgentSessionOpen({ ...input, getTrackedSessions: () => [{
        startedBy: 'daemon', trackingKey: legacyPidSessionTrackingKey(4321), pid: 4321, happySessionId: nativeChildId,
        agentRuntimeDaemonServiceAuthorityFilePath: '/private/current-authority.json',
        agentRuntimeDaemonServiceSessionOpenAttestation: AgentRuntimeDaemonServiceSessionOpenAttestationV1Schema.parse({
          request: { kind: 'fork', sessionId: nativeChildId, cwd: source.cwd, source },
          providerSessionId: null, failure: { phase: 'agent_runtime_open',
            code: isPluginError(failure) ? failure.code : 'agent_session_error',
            ...(isPluginError(failure) && failure.data.effectAttempted === false ? { effectAttempted: false } : {}) },
        }),
      }], subscribeChanges: () => () => undefined });
    } } : {}),
  } });
  registerSessionLifecycleRpcHandlers({
    rpcHandlerManager: { registerHandler: () => undefined },
    actionExecutor: createMachineSessionLifecycleActionExecutor({ handlers: machineHandlers, deps: { currentMachineId: machineId } }),
    actionIds: ['session.fork'],
  });

  /**
   * One fork through the lifecycle RPC: the result it resolves with, or the typed failure fields it rejects with (an
   * Action failure rejects carrying its own `ok`/`errorCode`), its history reads and the child it asked the Home to create.
   */
  const requesterHandler = createForkSessionLifecycleActionHandler({ sessionHostBridge: getSessionHostBridge(),
    handlers: machineHandlers, deps: {
      currentMachineId: machineId,
      awaitAgentSessionOpen: async ({ sessionId }) => ({
        status: 'opened', request: { kind: 'create', sessionId, cwd: '/host/project' },
      }),
    } });
  const fork = async (parentSessionId: string, upToSeqInclusive: number, requester?: Parameters<SessionLifecycleActionHandler>[1]) => {
    const historyReads = home.state.historyReads;
    const created = home.state.createdSessions.length;
    const request = { v: 1, parentSessionId, forkPoint: { type: 'seq', upToSeqInclusive }, strategy: 'replay' };
    // A requester's fork enters at the lifecycle owner, with the context the Machine's ingress admitted.
    const outcome = await (requester ? requesterHandler(request, requester) : manager.invokeLocal(RPC_METHODS.SESSION_FORK, request))
      .catch((error: unknown) => ({ rejected: { ...(error as object) } }));
    const child = home.state.createdSessions.slice(created)[0];
    // The child is written with current custody: current material alone opens its owner metadata.
    const childOwnerMetadata = child ? tryDecryptSessionOwnerMetadata({ credentials, accountEncryptionMode: 'e2ee',
      rawSession: { metadataLayoutVersion: 1, ownerMetadata: child.ownerMetadata } }) : null;
    return { outcome, historyReads: home.state.historyReads - historyReads, child: child ? { opened: childOwnerMetadata } : null };
  };
  return { home, credentials, original, signedIn, store, fork, manager,
    forkAction: requesterHandler, launch: machineHandlers.spawnSession };
}

const refusedAtCreation = { ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
  errorMessage: 'Unexpected status from /v1/sessions: 503' };

describe('forking a Session written before two recovery-key replacements, through the lifecycle RPC', () => {
  it('creates and launches no Replay child when cancelled during the seed read, then allows a retry', async () => {
    await withTempDir('replay-fork-cancel-', async dir => {
      const readingSeed = createDeferred();
      const releaseSeed = createDeferred();
      const f = await pairedMachine(dir, undefined, app => {
        app.addHook('onRequest', async request => {
          if (request.method === 'GET' && request.url.split('?')[0] === '/v1/sessions/retained/messages') {
            readingSeed.resolve();
            await releaseSeed.promise;
          }
        });
      });
      await f.store({ id: 'retained', writer: f.original, title: 'Source',
        turns: [['user', 'Retained question'], ['agent', 'Retained answer']] });
      f.home.state.creation = 'commit';

      const request = { v: 1, parentSessionId: 'retained', forkPoint: { type: 'latest' },
        strategy: 'replay', requestId: 'retry-replay-fork' };
      const controller = new AbortController();
      const firstAttempt = f.forkAction(request, { signal: controller.signal });
      // If the request exits before reading the seed, expose its outcome instead of waiting for the HTTP hook.
      try {
        expect(await Promise.race([readingSeed.promise, firstAttempt])).toBeUndefined();
        controller.abort(new Error('RPC request cancelled by caller'));
      } finally {
        releaseSeed.resolve();
      }
      const cancelled = await firstAttempt;
      expect(f.home.state.createdSessions).toHaveLength(0);
      expect([...f.home.state.sessions.keys()]).toEqual(['retained']);
      expect(f.launch).toHaveBeenCalledTimes(0);
      expect(cancelled).toMatchObject({ ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.CANCELLED });

      await expect(f.forkAction(request, {})).resolves.toMatchObject({ ok: true, childSessionId: expect.any(String) });
      expect(f.home.state.createdSessions).toHaveLength(1);
      expect(f.launch).toHaveBeenCalledTimes(1);
      expect(f.home.state.unexpected).toEqual([]);
    });
  });

  it('reuses a committed latest Replay child and only copies visuals from its original cutoff', async () => {
    await withTempDir('replay-fork-committed-', async dir => {
      const f = await pairedMachine(dir);
      const parentCtx = await f.store({ id: 'retained', writer: f.original, title: 'Source',
        turns: [['user', 'Retained question'], ...visualTurns(configuration.activeServerId, 'retained', 'original-visual')] });
      const visualRecord = (itemId: string) => ({
        id: `${itemId}-record`, address: { owner: 'host', namespace: 'surface', kind: 'item.v1', localId: itemId },
        content: sealSessionStoredContent({ mode: 'e2ee', ctx: parentCtx, payload: visualItem }), revision: REPLACED_HOME_RECORD_REVISION,
        createdAt: '2026-10-10T00:00:00.000Z', updatedAt: '2026-10-10T00:00:00.000Z',
      });
      const records = new Map([['original-visual', visualRecord('original-visual')]]);
      f.home.state.sessionRecords.set('retained', records);
      f.home.state.features = { sessions: { enabled: true, board: { enabled: true } } };
      f.home.state.creation = 'commit';

      const request = { v: 1, parentSessionId: 'retained', forkPoint: { type: 'latest' },
        strategy: 'replay', requestId: 'retry-committed-replay-fork' };
      const controller = new AbortController();
      f.launch.mockImplementationOnce(async ({ existingSessionId }) => {
        if (!existingSessionId) throw new Error('Expected the committed Replay child to launch');
        expect(f.home.state.sessions.has(existingSessionId)).toBe(true);
        controller.abort(new DOMException('Fork cancelled', 'AbortError'));
        throw controller.signal.reason;
      });
      await expect(f.forkAction(request, { signal: controller.signal }))
        .resolves.toMatchObject({ ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.CANCELLED });
      const childId = f.launch.mock.calls[0]?.[0].existingSessionId;
      if (!childId) throw new Error('Expected the launch to identify the committed Replay child');
      const readChild = () => {
        const row = f.home.state.sessions.get(childId);
        if (!row) throw new Error('Expected the child to remain committed');
        return tryDecryptSessionOwnerMetadata({ credentials: f.credentials, accountEncryptionMode: 'e2ee', rawSession: row });
      };
      expect(readChild()?.history?.forkV1).toMatchObject({ parentSessionId: 'retained', parentCutoffSeqInclusive: 3 });
      expect(readChild()?.history?.forkV1?.visualCopies).toBeUndefined();
      expect(f.home.state.importedTranscript.get(childId)).toBeUndefined();

      const parent = f.home.state.sessions.get('retained');
      const parentMessages = f.home.state.messages.get('retained');
      if (!parent || !parentMessages) throw new Error('Expected the Home to retain the parent');
      const laterRows = visualTurns(configuration.activeServerId, 'retained', 'later-visual').map(([role, content], index) => ({
        seq: parent.seq + index + 1, createdAt: 13 + index, messageRole: role,
        content: sealSessionStoredContent({ mode: 'e2ee', ctx: parentCtx, payload: { role, content } }),
      }));
      f.home.state.messages.set('retained', [...parentMessages, ...laterRows]);
      f.home.state.sessions.set('retained', { ...parent, seq: parent.seq + laterRows.length });
      records.set('later-visual', visualRecord('later-visual'));

      await expect(f.forkAction(request, {})).resolves.toEqual({ ok: true, childSessionId: childId });
      expect([...f.home.state.sessions.keys()]).toEqual(['retained', childId]);
      expect(readChild()?.history?.forkV1).toMatchObject({
        parentSessionId: 'retained', parentCutoffSeqInclusive: 3,
        visualCopies: [expect.objectContaining({ status: 'copied', originItemId: 'original-visual' })],
      });
      expect(f.home.state.sessionRecords.get(childId)?.size).toBe(1);
      const imported = f.home.state.importedTranscript.get(childId) ?? [];
      expect(imported).toHaveLength(2);
      for (const row of imported) expect(row).toMatchObject({
        surfaceItemReference: { references: [expect.objectContaining({ sourceItemId: 'original-visual' })] },
      });
      expect(f.launch).toHaveBeenCalledTimes(2);
      expect(f.home.state.unexpected).toEqual([]);
    });
  });

  it.each([['auto', false], ['native', false], ['auto', true]] as const)(
    'handles a native Auggie fork refusal with strategy %s (ambiguous %s)', async (strategy, ambiguous) => {
      await withTempDir('acp-process-fork-', async dir => {
        const sourceId = '2ceb8af9-21f1-46c6-8ca0-482a757654c1';
        const childMetadataRequests: string[] = [];
        const f = await pairedMachine(dir, { sourceId, ambiguous }, app => {
          app.addHook('onRequest', async request => {
            if (request.url.split('?')[0] === '/v2/sessions/created-1'
              && (request.method === 'PATCH' || request.headers['x-happier-request-purpose'] === 'session-detail:session-replay')) {
              childMetadataRequests.push(request.method);
            }
          });
        });
        await f.store({ id: 'retained', writer: f.original, title: 'Source', nativeSourceId: sourceId,
          turns: [['user', 'Retained question'], ['agent', 'Retained answer']] });
        f.home.state.creation = 'commit';
        const outcome = await f.manager.invokeLocal(RPC_METHODS.SESSION_FORK, {
          v: 1, parentSessionId: 'retained', forkPoint: { type: 'latest' }, strategy,
        });
        if (strategy === 'auto' && !ambiguous) {
          expect(outcome).toMatchObject({ ok: true, childSessionId: 'created-1' });
          expect(f.home.state.createdSessions).toHaveLength(1);
          const created = f.home.state.sessions.get('created-1');
          expect(created && tryDecryptSessionOwnerMetadata({ credentials: f.credentials, accountEncryptionMode: 'e2ee',
            rawSession: created })?.history).toMatchObject({
            replaySeedV1: { sourceSessionId: 'retained', seedText: expect.stringContaining('Retained answer') },
            forkV1: { visualCopies: [] },
          });
          expect(childMetadataRequests.at(-1)).toBe('PATCH');
        } else {
          expect(outcome).toMatchObject({ ok: false,
            errorCode: ambiguous ? 'agent_session_error' : 'agent_session_fork_unavailable',
            ...(!ambiguous ? { effectAttempted: false } : {}),
          });
          expect(f.home.state.createdSessions).toHaveLength(0);
        }
      });
    });

  it('opens the retained parent once per fork and writes the child on current custody', async () => {
    await withTempDir('rotated-fork-', async dir => {
      const f = await pairedMachine(dir);
      await f.store({ id: 'retained', writer: f.original, title: 'Retained title',
        turns: [['user', 'RETAINED_QUESTION'], ['agent', 'RETAINED_ANSWER'], ['user', 'RETAINED_SELECTED_DRAFT']] });
      await f.store({ id: 'retained-v0', writer: f.original, title: 'Layout zero title', layout0: true,
        turns: [['user', 'LAYOUT_ZERO_QUESTION'], ['agent', 'LAYOUT_ZERO_ANSWER']] });

      // Parent owner metadata, cutoff and replay seed share one lazy history read; the child opens on current custody.
      const first = await f.fork('retained', 3);
      expect(first).toMatchObject({ outcome: refusedAtCreation, historyReads: 1, child: { opened: { history: {
        forkV1: { parentSessionId: 'retained', parentCutoffSeqInclusive: 2 },
        forkInitialPromptV1: { v: 1, text: 'RETAINED_SELECTED_DRAFT' },
        replaySeedV1: { sourceSessionId: 'retained' } } } } });
      const seed = first.child?.opened?.history?.replaySeedV1;
      const seedText = seed?.seedText ?? '';
      expect(buildProviderPromptWithReplaySeed({
        metadata: { replaySeedV1: seed }, userText: 'Continue the work', allowSeed: true,
      }).providerPrompt).toContain('session.transcript.get {"sessionId":"retained","cursor":"3","direction":"before"}');
      expect(seedText).toContain('RETAINED_QUESTION');
      expect(seedText).toContain('RETAINED_ANSWER');
      expect(seedText).not.toContain('RETAINED_SELECTED_DRAFT');

      // Reads are per fork: a second fork of the same parent takes its own lease and reads history once.
      expect(await f.fork('retained', 2)).toMatchObject({ outcome: refusedAtCreation, historyReads: 1 });

      // A pre-envelope (layout 0) retained parent opens through the same lease.
      const layoutZero = await f.fork('retained-v0', 2);
      expect(layoutZero).toMatchObject({ outcome: refusedAtCreation, historyReads: 1 });
      expect(layoutZero.child?.opened?.history?.replaySeedV1?.seedText).toContain('LAYOUT_ZERO_ANSWER');
      expect(f.home.state.unexpected).toEqual([]);
    });
  });

  it('reads no history for unusable shared metadata or for a sign-in whose keys are withheld', async () => {
    await withTempDir('rotated-fork-', async dir => {
      const f = await pairedMachine(dir);
      await f.store({ id: 'retained', writer: f.original, title: 'Retained title',
        turns: [['user', 'RETAINED_QUESTION'], ['agent', 'RETAINED_ANSWER']] });
      // A current key with shared metadata nothing can open: the retained owner metadata is never worth a history read.
      await f.store({ id: 'unusable', writer: f.credentials, title: 'Unused', sharedMetadata: 'not-a-ciphertext',
        ownerMetadataFrom: 'retained', turns: [['user', 'UNUSABLE_QUESTION'], ['agent', 'UNUSABLE_ANSWER']] });
      expect(await f.fork('unusable', 2)).toMatchObject({ outcome: { ok: false }, historyReads: 0, child: null });

      // Withheld Account keys keep their typed cause through the fork, before any history read or child.
      f.signedIn.mockResolvedValue({ token, encryption: null,
        encryptionUnavailable: { ok: false, errorCode: 'client_required', error: 'Account keys are withheld from this call' } });
      const withheld = await f.fork('retained', 2);
      expect(withheld).toMatchObject({ outcome: { rejected: { ok: false, errorCode: 'client_required' } }, historyReads: 0, child: null });
    });
  });

  it('never opens the recovery history for a requester on another person\'s Machine', async () => {
    await withTempDir('rotated-fork-', async dir => {
      const f = await pairedMachine(dir);
      await f.store({ id: 'retained', writer: f.original, title: 'Retained title',
        turns: [['user', 'RETAINED_QUESTION'], ['agent', 'RETAINED_ANSWER']] });
      // The Machine is signed in as another Account, with its own token and its own keys.
      const installedToken = `e30.${Buffer.from(JSON.stringify({ sub: 'installed-owner', sid: 'installed' })).toString('base64url')}.sig`;
      f.signedIn.mockResolvedValue({ token: installedToken, encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) } });
      const admission = { actorAccountId: accountId, custodianAccountId: 'installed-owner', machineId, installationId: 'installation-1',
        role: 'use' as const, encryptionMode: 'e2ee' as const };
      const attribution = { serverId: configuration.activeServerId, accountId, machineId, installationId: admission.installationId };
      // What the requester's own device sends there, opened as that Machine opens it: a sign-in without any Account key.
      const sent = await prepareRequesterCredentials(f.credentials,
        { machineId, ownMachine: false, serverHttpBaseUrl: f.home.origin });
      const received = persistence.decodeStoredCredentials(sent);
      if (!received) throw new Error('The Machine opens the sign-in it was sent');
      expect(received.encryption).toBeNull();
      const scoped = persistence.bindRequesterSessionCredentialScope(received,
        { serverId: attribution.serverId, serverHttpBaseUrl: f.home.origin });
      const admitted = (boundSessionId: string) => ({ machineAdmission: admission, requesterSessionBootstrap: {
        credentials: scoped, serverHttpBaseUrl: f.home.origin, attribution,
        getBoundSessionId: () => boundSessionId, isCurrent: async () => true,
        savedSecretOperationContext: { readSnapshot: () => ({ settings: accountSettingsParse({}) }) },
      } }) as unknown as Parameters<SessionLifecycleActionHandler>[1]; // the admission facts this hop reads
      f.home.state.bearers.clear();

      expect(await f.fork('retained', 2, admitted('retained'))).toMatchObject({ outcome: { ok: false }, historyReads: 0, child: null });
      expect([...f.home.state.bearers]).toEqual([sent.token]);
      expect(sent.token).not.toBe(token);

      // Another person with no admitted custody, or custody bound to another Session, sends no request as either Account.
      f.home.state.bearers.clear();
      const refused = { outcome: { ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.DAEMON_RPC_UNAVAILABLE }, historyReads: 0, child: null };
      expect(await f.fork('retained', 2, { machineAdmission: admission } as unknown as Parameters<SessionLifecycleActionHandler>[1])).toMatchObject(refused);
      expect(await f.fork('retained', 2, admitted('another-session'))).toMatchObject(refused);
      expect([...f.home.state.bearers]).toEqual([]);
      expect(f.home.state.unexpected).toEqual([]);
    });
  });

  // The creator needs the fork's history lease to copy a visual from the retained parent.
  it.each([true, false])('settles Replay visuals with one child detail read (visual present: %s)', async withVisual => {
    await withTempDir('rotated-fork-', async dir => {
      const childReplayReads: string[] = [];
      const f = await pairedMachine(dir, undefined, app => {
        app.addHook('onRequest', async request => {
          const path = request.url.split('?')[0];
          if (request.method === 'GET' && path.startsWith('/v2/sessions/created-')
            && request.headers['x-happier-request-purpose'] === 'session-detail:session-replay') {
            childReplayReads.push(path);
          }
        });
      });
      const parentCtx = await f.store({ id: 'retained', writer: f.original, title: 'Retained title', turns: [
        ['user', 'VISUAL_QUESTION'],
        ...(withVisual ? visualTurns(configuration.activeServerId, 'retained', 'retained-visual') : []),
        ['agent', 'VISUAL_ANSWER'], ['user', 'AFTER_FORK_POINT'],
      ] });
      f.home.state.sessionRecords.set('retained', new Map([['retained-visual', { id: 'retained-record',
        address: { owner: 'host', namespace: 'surface', kind: 'item.v1', localId: 'retained-visual' },
        content: sealSessionStoredContent({ mode: 'e2ee', ctx: parentCtx, payload: visualItem }), revision: REPLACED_HOME_RECORD_REVISION,
        createdAt: '2026-10-10T00:00:00.000Z', updatedAt: '2026-10-10T00:00:00.000Z' }]]));
      f.home.state.features = { sessions: { enabled: true, board: { enabled: true } } };
      f.home.state.creation = 'commit';

      const forked = await f.fork('retained', withVisual ? 4 : 2);
      expect(forked).toMatchObject({ outcome: { ok: true, childSessionId: expect.any(String) }, historyReads: 1 });
      const childSessionId = (forked.outcome as { childSessionId: string }).childSessionId;

      // The child's stored owner metadata opens with current material alone and records exactly one copied visual.
      const childRow = f.home.state.sessions.get(childSessionId);
      const childMetadata = tryDecryptSessionOwnerMetadata({ credentials: f.credentials, accountEncryptionMode: 'e2ee',
        rawSession: { metadataLayoutVersion: 1, ownerMetadata: childRow?.ownerMetadata } });
      const visualCopies = childMetadata?.history?.forkV1?.visualCopies as readonly Readonly<{ itemId?: string }>[] | undefined;
      expect(childReplayReads).toEqual([`/v2/sessions/${childSessionId}`]);
      if (!withVisual) {
        expect(visualCopies).toEqual([]);
        expect(f.home.state.importedTranscript.get(childSessionId)).toBeUndefined();
        expect(f.home.state.unexpected).toEqual([]);
        return;
      }
      expect(visualCopies).toEqual([expect.objectContaining({ status: 'copied', originSessionId: 'retained', originItemId: 'retained-visual' })]);
      const copiedItemId = visualCopies?.[0]?.itemId;

      // The Board copy opens with the child's current key and equals the source Item; the retained parent key opens none.
      const childRaw = await fetchSessionByIdCompat({ reason: 'session-replay', token: f.credentials.token, sessionId: childSessionId });
      if (!childRaw) throw new Error('The Home serves the child');
      const childCtx = await openSessionEncryptionContextFromCredentials(f.credentials, childRaw);
      if (!childCtx) throw new Error('Current custody opens the child key');
      const childCrypto = { mode: 'e2ee' as const, ctx: childCtx };
      const copies = [...f.home.state.sessionRecords.get(childSessionId)?.values() ?? []];
      expect(copies.map(copy => (copy.address as { localId?: unknown }).localId)).toEqual([copiedItemId]);
      const copiedItem = SessionStoredMessageContentSchema.parse(copies[0]?.content);
      expect(openSessionStoredContent({ ...childCrypto, content: copiedItem })).toEqual(visualItem);
      expect(() => openSessionStoredContent({ mode: 'e2ee', ctx: parentCtx, content: copiedItem })).toThrow();

      // The child's transcript carries the visual's call and result, pointing at its own copy of the retained Item.
      const imported = f.home.state.importedTranscript.get(childSessionId) ?? [];
      expect(imported).toHaveLength(2);
      for (const row of imported) {
        expect(row).toMatchObject({ surfaceItemReference: { v: 1, references: [{ itemId: copiedItemId,
          itemRevision: REPLACED_HOME_RECORD_REVISION, sourceItemId: 'retained-visual', sourceAddress: { sessionId: 'retained' } }] } });
        const sealed = SessionStoredMessageContentSchema.parse((row as { content?: unknown }).content);
        expect(openSessionStoredContent({ ...childCrypto, content: sealed })).toMatchObject({ role: 'agent',
          meta: { forkVisualOriginV1: { sessionId: 'retained' } } });
      }
      expect(f.home.state.unexpected).toEqual([]);
    });
  });
});
