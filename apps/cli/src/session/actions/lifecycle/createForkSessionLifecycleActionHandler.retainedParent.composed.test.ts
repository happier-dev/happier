import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { buildSessionWorkspaceLocationV1 } from '@happier-dev/protocol/sessions/metadata/sessionWorkspaceLocationV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { SPAWN_SESSION_ERROR_CODES } from '@/session/shared/spawnSessionContract';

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
    changedPluginIds: ['happier.agent.claude'], durableRevision: 1, runningSessionDisposition: 'retainRunningSessions' });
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
async function pairedMachine(dir: string) {
  const account = await createTwiceReplacedRecoveryAccount({ homeId, accountId });
  const home = await startReplacedRecoveryHome({ homeId, accountId, account });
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
    layout0?: boolean; sharedMetadata?: string; ownerMetadataFrom?: string }>) => {
    const key = await createResourceDataKey({ credentials: input.writer, mode: 'e2ee', suite: 'self', purpose: 'session' });
    if (key.mode !== 'e2ee') throw new Error('Expected an encrypted Session producer');
    const ctx = { encryptionKey: key.dataKey, encryptionVariant: 'dataKey' as const };
    const fields = buildSessionMetadataEnvelopeCreateFields({ credentials: input.writer, accountEncryptionMode: 'e2ee',
      storedContentMode: 'e2ee', ...ctx, writePolicy, metadata: metadata(input.title), agentState: null });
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

  const machineHandlers = {
    // The daemon attaches the committed child the creator names.
    spawnSession: async (options: Readonly<{ existingSessionId?: string }>) => {
      if (!options.existingSessionId) throw new Error('A replay fork launches only a committed child');
      return { type: 'success' as const, sessionId: options.existingSessionId };
    },
    stopSession: async () => { throw new Error('A fork never stops its parent'); },
    requestShutdown: () => undefined,
  };
  const manager = createRpcHandlerManager({ scopePrefix: machineId, scopeKind: 'machine', localMachineId: machineId,
    encryptionKey: new Uint8Array(32).fill(9), encryptionVariant: 'legacy', encryptionMode: 'plain' });
  registerMachineSessionRpcHandlers({ rpcHandlerManager: manager, handlers: machineHandlers, deps: { currentMachineId: machineId } });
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
    handlers: machineHandlers, deps: { currentMachineId: machineId } });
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
  return { home, credentials, original, signedIn, store, fork };
}

const refusedAtCreation = { ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
  errorMessage: 'Unexpected status from /v1/sessions: 503' };

describe('forking a Session written before two recovery-key replacements, through the lifecycle RPC', () => {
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
      const seedText = first.child?.opened?.history?.replaySeedV1?.seedText ?? '';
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

  // The whole replay fork through the lifecycle RPC, with a Home that commits the child: the canonical creator seeds the
  // child's visual copies inside the fork's one history lease. A creator that seeds without that lease opens the
  // retained parent to nothing, so the child would settle `forkV1.visualCopies: []` before the handler's leased seed
  // runs, and the handler would then leave that settled empty seed in place.
  it('creates the child and copies a retained parent visual on current custody, with one history read', async () => {
    await withTempDir('rotated-fork-', async dir => {
      const f = await pairedMachine(dir);
      const parentCtx = await f.store({ id: 'retained', writer: f.original, title: 'Retained title', turns: [
        ['user', 'VISUAL_QUESTION'], ...visualTurns(configuration.activeServerId, 'retained', 'retained-visual'),
        ['agent', 'VISUAL_ANSWER'], ['user', 'AFTER_FORK_POINT'],
      ] });
      f.home.state.sessionRecords.set('retained', new Map([['retained-visual', { id: 'retained-record',
        address: { owner: 'host', namespace: 'surface', kind: 'item.v1', localId: 'retained-visual' },
        content: sealSessionStoredContent({ mode: 'e2ee', ctx: parentCtx, payload: visualItem }), revision: REPLACED_HOME_RECORD_REVISION,
        createdAt: '2026-10-10T00:00:00.000Z', updatedAt: '2026-10-10T00:00:00.000Z' }]]));
      f.home.state.features = { sessions: { enabled: true, board: { enabled: true } } };
      f.home.state.creation = 'commit';

      const forked = await f.fork('retained', 4);
      expect(forked).toMatchObject({ outcome: { ok: true, childSessionId: expect.any(String) }, historyReads: 1 });
      const childSessionId = (forked.outcome as { childSessionId: string }).childSessionId;

      // The child's stored owner metadata opens with current material alone and records exactly one copied visual.
      const childRow = f.home.state.sessions.get(childSessionId);
      const childMetadata = tryDecryptSessionOwnerMetadata({ credentials: f.credentials, accountEncryptionMode: 'e2ee',
        rawSession: { metadataLayoutVersion: 1, ownerMetadata: childRow?.ownerMetadata } });
      const visualCopies = childMetadata?.history?.forkV1?.visualCopies as readonly Readonly<{ itemId?: string }>[] | undefined;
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
