import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createSessionListSourceFixture, createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import 'fake-indexeddb/auto';
import { createExistingSessionDirectoryPreflightResult, createPlainSessionCurrentProjectionRecordFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import React from 'react';
import { createNewSessionPromptStore } from '@/components/sessions/new/hooks/screenModel/newSessionPromptStore';
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION} from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { MACHINE_PLAIN_DATA_KEY_MARKER} from '@happier-dev/protocol/machines/machineStoredContent';
import { RPC_ERROR_CODES} from '@happier-dev/protocol/rpcErrors';
import { SessionSpawnNewInputV2Schema, type SessionSpawnNewInputV2} from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { type SessionSpawnNewResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import type { PermissionMode, ModelMode } from '@/sync/domains/permissions/permissionTypes';
import type { Settings } from '@/sync/domains/settings/settings';
import type { UseMachineEnvPresenceResult } from '@/hooks/machine/useMachineEnvPresence';
import { createDeferred, renderHook, renderScreen } from '@/dev/testkit';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createEmptyActionAutomationIndexHttpResponse } from '@/dev/testkit/fixtures/actionAutomationIndex';
import { installNewSessionScreenModelCommonModuleMocks, selectNewSessionTestHome } from './newSessionScreenModelTestHelpers';
import type { HandleCreateSessionOptions } from './useCreateNewSession';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { BROWSER_BRIDGE_ATTACH_TAB_ACTION_ID } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { BrowserBridgeAttachTabInputV1Schema } from '@happier-dev/protocol/actions/browserBridgeActions';
import { TRIAGE_APP_PAGE_LOCAL_ID_V1, TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1 } from '@happier-dev/triage-protocol/v1';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1 } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { createArtifactStoreBoundary, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1, AccountNoticeArtifactBodyV1Schema, AccountNoticeArtifactHeaderV1Schema }
  from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { createUnservedHttpReadLedger } from '@/dev/testkit/harness/unservedHttpReads';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { createPromptDocInLibrary } from '@happier-dev/protocol/prompts/library/promptLibraryActionOperations';
import type { HomeCredentialWriteRollback } from '@/auth/storage/tokenStorage';
import { ACTION_OPERATION_RPC_METHODS_V2, ActionOperationGetV2RequestSchema, ActionOperationGetV1ResponseSchema,
  type ActionOperationGetV2Request, type ActionOperationGetV1Response } from '@happier-dev/protocol/actions/operations/v1';

const unservedReads = createUnservedHttpReadLedger();
const localStorageBoundary = installLocalStorageMock();

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
installDisconnectedServerSocketBoundary(socket => { configureConnectedServerSocketBoundary(socket); });

const newSessionPush = vi.hoisted(() => vi.fn<(route: unknown) => void>());
const modalAlertSpy = vi.hoisted(() => vi.fn());
const modalAlertAsyncSpy = vi.hoisted(() => vi.fn<import('@/modal').IModal['alertAsync']>(async () => {}));
const modalConfirmSpy = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => false));
const nativeSpawnReview = vi.hoisted(() => ({ respond: false }));
const designPanelReview = vi.hoisted(() => ({ pendingTitle: undefined as string | undefined }));
const modalShowSpy = vi.hoisted(() => vi.fn((dialog: {
  props?: { onCancel?: () => void; onConfirm?: () => void; onAnswer?: (confirmed: boolean) => void; confirmLabel?: string };
  chrome?: { testID?: string; title?: string; subtitle?: string };
}) => {
  if (dialog.chrome?.testID === 'actions.confirmation-review.modal' && nativeSpawnReview.respond) {
    queueMicrotask(() => dialog.props?.onAnswer?.(false));
    return 'test-spawn-confirmation';
  }
  if (dialog.chrome?.testID !== 'app-shell-transient-interaction-dialog') return '';
  if (designPanelReview.pendingTitle !== undefined && dialog.chrome.title === designPanelReview.pendingTitle) {
    designPanelReview.pendingTitle = undefined;
    queueMicrotask(() => dialog.props?.onConfirm?.());
  } else {
    queueMicrotask(() => dialog.props?.onCancel?.());
  }
  return 'test-action-confirmation';
}));
const scopedSocketEmitWithAckSpy = vi.hoisted(() => vi.fn());
const withdrawals: ((path: string) => Response)[] = [];
const taskPendingWrite = vi.hoisted(() => ({ handle: undefined as ((body: unknown) => Response | undefined) | undefined }));
const outsideIssueHttp = { handle: undefined as ((url: URL, init?: RequestInit) => Promise<Response | null>) | undefined };
const sourceMachineRpc = { handle: undefined as ((machineId: string, method: string, input: unknown) => unknown) | undefined };
const taskHomeHttp = {
  handle: undefined as ((url: URL, init?: RequestInit) => Response | Promise<Response> | undefined) | undefined,
};
const sourceReadOverrides = new Map<string, () => Response>();
const sourceQueue: string[] = [];
const nativeTriageActionHost = vi.hoisted(() => ({ enabled: false }));

vi.mock('@/utils/platform/tauri/transferFetch', async importOriginal => {
  const actual = await importOriginal<typeof import('@/utils/platform/tauri/transferFetch')>();
  return {
    ...actual,
    resolveTauriRuntimeFetch: async (...args: Parameters<typeof actual.resolveTauriRuntimeFetch>) =>
      nativeTriageActionHost.enabled ? (input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init)
        : actual.resolveTauriRuntimeFetch(...args),
  };
});

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/createEphemeralServerSocketClient', async () => {
  // The canonical socket boundary stub keeps the client's lifecycle surface (on/off/disconnect);
  // only its acknowledged RPC emission is answered by this suite.
  const { createSocketIoBoundaryStub } = await import('@/dev/testkit/mocks/socketIo');
  return {
    createEphemeralServerSocketClient: vi.fn(async () => Object.assign(createSocketIoBoundaryStub().socket, {
      connected: true,
      timeout: () => ({ emitWithAck: scopedSocketEmitWithAckSpy }),
      emitWithAck: scopedSocketEmitWithAckSpy,
    })),
  };
});

installNewSessionScreenModelCommonModuleMocks({
  routerConfig: { router: { push: newSessionPush } },
  text: async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    const { getTranslationValue } = await import('@/text/i18n');
    return createTextModuleMock({ getTranslationValue });
  },
  modal: async () => ({
    Modal: {
      alert: modalAlertSpy,
      alertAsync: modalAlertAsyncSpy,
      confirm: modalConfirmSpy,
      hide: vi.fn(),
      hideAll: vi.fn(),
      prompt: vi.fn(async () => null),
      show: modalShowSpy,
      update: vi.fn(),
    },
  }),

});

type HarnessOptions = Readonly<{
  storageState?: Record<string, unknown>;
  promptTemplateBehavior?: 'insert' | 'insert_and_send';
  /** The Home's prompt-library rows never answer (a saturated server); everything else responds. */
  promptLibraryRowsNeverAnswer?: boolean;
  browserAutomation?: boolean;
  taskPendingInput?: boolean;
  issueMachineId?: string;
  taskHomeId?: string;
  destinationCodexSettings?: { scopedMode: 'acp' | null; reasoningSummaries?: 'disabled' };
}>;
let currentHarnessOptions: HarnessOptions | undefined;
async function createHarness() {
  const options = currentHarnessOptions;
  const fixedServerNowMs = Date.parse('2026-02-05T00:00:00.000Z');
  const createdSessions = new Map<string, ReturnType<typeof createPlainSessionCurrentProjectionRecordFixture>>();
  const temporaryDestinationSessions = new Map<string, ReturnType<typeof createPlainSessionCurrentProjectionRecordFixture>>();
  const temporaryDestinationCredentials: HomeCredentialWriteRollback[] = [];
  const sessionReadRequests: string[] = [];
  const sessionMetadataWrites: string[] = [];
  const destinationPluginSettingsReads: string[] = [];
  let temporaryDestinationToken: string | null = null;
  const artifactBoundary = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
  let promptLibraryBoundary = createPromptLibraryCatalogBoundary();
  const sessionSpawnNewRpcSpy = vi.fn(async (input: SessionSpawnNewInputV2): Promise<SessionSpawnNewResultV1> => ({
    type: 'success',
    disposition: 'created',
    sessionId: 'sess_new',
    executionTarget: input.executionTarget,
    organizationPlacement: input.organizationPlacement ?? { folderId: null, tagIds: [] },
    initialInput: input.initialInput
      ? { status: 'accepted', localId: 'pending-1' }
      : { status: 'notRequested' },
  }));
  const actionOperationGetRpcSpy = vi.fn(async (_input: ActionOperationGetV2Request): Promise<ActionOperationGetV1Response> => ({ kind: 'not_found' }));
  vi.doUnmock('@/sync/domains/state/storage');
  vi.doUnmock('@/sync/domains/state/persistence');
  const persistence = await import('@/sync/domains/state/persistence');
  const clearNewSessionDraftSpy = vi.spyOn(persistence, 'clearNewSessionDraft');
  await loadSyncSingletonForTests();
  const restoreAccount = () => restoreServerAccountForTest({
    serverUrl: 'https://server-a', accountId: 'account-a',
    serverIdentityId: currentHarnessOptions?.taskHomeId,
    additionalRequestOrigins: ['https://server-b'],
    request: createSessionReadBatchFetchBoundary(async (url, init) => {
      const target = new URL(String(url));
      const path = target.pathname;
      const issueResponse = await outsideIssueHttp.handle?.(target, init);
      if (issueResponse) return issueResponse;
      const taskHomeResponse = taskHomeHttp.handle?.(target, init);
      if (taskHomeResponse) return await taskHomeResponse;
      const sessionRows = target.origin === 'https://server-b' ? temporaryDestinationSessions : createdSessions;
      const artifactResponse = artifactBoundary.handle(path, init);
      if (artifactResponse) return await artifactResponse;
      if (currentHarnessOptions?.promptLibraryRowsNeverAnswer && path.startsWith('/v1/account/entity-rows/prompt-library')) {
        return await new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true }));
      }
      const automationIndexResponse = createEmptyActionAutomationIndexHttpResponse(path);
      if (automationIndexResponse) return automationIndexResponse;
      const promptLibraryResponse = await promptLibraryBoundary.handle(path, init);
      if (promptLibraryResponse) return promptLibraryResponse;
      if (path === '/v1/features' || path === '/v1/features/authenticated') {
        const features = createRootLayoutFeaturesResponse();
        if (currentHarnessOptions?.browserAutomation) {
          for (const id of ['browser', 'browser.viewTargets', 'browser.internal', 'browser.automation'] as const) {
            tryWriteServerEnabledBitInPlace(features, id, true);
          }
        }
        // This manually added Home has no portable identity. Its real profile
        // scope stays server-a, matching the authenticated authoring fixture.
        return Response.json({ ...features, capabilities: { ...features.capabilities,
          ...(currentHarnessOptions?.taskPendingInput ? { session: { ...features.capabilities.session, pendingInput: { protocolVersion: 5 } } } : {}),
          serverIdentity: { serverIdentityId: target.origin === 'https://server-b'
          && currentHarnessOptions?.destinationCodexSettings ? 'srv_codex_destination' : null } } });
      }
      if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
      if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
      if (path === '/v1/account/profile') return Response.json({ id: target.origin === 'https://server-b' ? 'account-b' : 'account-a' });
      if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
      if (path === '/v1/home/governance/get' && JSON.parse(String(init?.body)).projection === 'session_defaults') return Response.json({ homeDefaults: null });
      if (target.origin === 'https://server-b' && path === '/v1/account/plugin-settings/happier.agent.codex'
        && currentHarnessOptions?.destinationCodexSettings) {
        destinationPluginSettingsReads.push(path);
        const { scopedMode, reasoningSummaries } = currentHarnessOptions.destinationCodexSettings;
        return Response.json(scopedMode || reasoningSummaries ? { status: 'present', revision: 1,
          content: { t: 'plain', v: { v: 1, values: {
            ...(scopedMode ? { codexBackendMode: scopedMode } : {}),
            ...(reasoningSummaries ? { codexReasoningSummaries: reasoningSummaries } : {}),
          } } },
        } : { status: 'absent' });
      }
      if (path === '/v2/cursor') return Response.json({ cursor: 0, changesFloor: 0 });
      if (path === '/v2/sessions' || path === '/v2/sessions/active') return Response.json(createSessionListSourceFixture({
        sessions: [...sessionRows.values()], nextCursor: null, hasNext: false,
      }));
      if (currentHarnessOptions?.taskPendingInput && path === '/v1/sessions/sess_new/turns') {
        return Response.json({ v: 1, sessionId: 'sess_new', updatedAt: 1, turns: [] });
      }
      if (currentHarnessOptions?.taskPendingInput && path === '/v1/sessions/sess_new/messages') {
        return Response.json({ messages: [], hasMore: false, nextAfterSeq: null });
      }
      if (currentHarnessOptions?.taskPendingInput && path === '/v2/sessions/sess_new/pending') {
        if (init?.method !== 'POST') return Response.json({ pendingCount: 0, pendingVersion: 1, pending: [] });
        const body = JSON.parse(String(init.body));
        const refusal = taskPendingWrite.handle?.(body);
        if (refusal) return refusal;
        return Response.json({ didWrite: true, pending: { localId: body.localId },
          requestedAction: body.requestedAction ?? { v: 1, kind: 'enqueue' }, pendingCount: 1, pendingVersion: 1 });
      }
      const sourceRead = sourceReadOverrides.get(path + target.search);
      if (sourceRead) return sourceRead();
      if (path === '/v2/sessions/old/pending') return Response.json({ pendingVersion: 3, pending: sourceQueue.map((localId, position) => ({
        localId, position, status: 'queued', content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: localId } } },
        createdAt: 1, updatedAt: 1, discardedAt: null, discardedReason: null })) });
      if (path.startsWith('/v2/sessions/old/messages/by-local-id/')) return Response.json({ error: 'not-found' }, { status: 404 });
      const withdrawal = /^\/v2\/sessions\/(.+)\/withdraw$/.exec(path);
      if (withdrawal) {
        return withdrawals.shift()!(withdrawal[1]);
      }
      const sessionRead = /^\/v2\/sessions\/([^/]+)$/.exec(path);
      if (sessionRead) {
        if (target.origin === 'https://server-b'
          && new Headers(init?.headers).get('authorization') !== `Bearer ${temporaryDestinationToken}`) {
          return Response.json({ error: 'unauthorized' }, { status: 401 });
        }
        if (init?.method === 'PATCH') {
          sessionMetadataWrites.push(String(init.body));
          return Response.json({ success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 2 }, agentState: { version: 1 } });
        }
        sessionReadRequests.push(`${target.origin}${target.pathname}`);
        const session = sessionRows.get(decodeURIComponent(sessionRead[1]));
        return session ? Response.json({ session }) : Response.json({ error: 'not_found' }, { status: 404 });
      }
      if (path === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body,
        id => id === 'm1' || id === currentHarnessOptions?.issueMachineId ? createPlainMachineRowFixture({ id, accountId: target.origin === 'https://server-b' ? 'account-b' : 'account-a' }) : null);
      const machineAccountId = target.origin === 'https://server-b' && currentHarnessOptions?.destinationCodexSettings
        ? 'account-b' : 'account-a';
      if (path === '/v1/machines' && currentHarnessOptions?.issueMachineId) {
        return Response.json(['m1', currentHarnessOptions.issueMachineId].map(id =>
          createPlainMachineRowFixture({ id, accountId: machineAccountId })));
      }
      const machine = /^\/v1\/machines\/([^/]+)(\/access)?$/.exec(path);
      if (machine && (machine[1] === 'm1' || machine[1] === currentHarnessOptions?.issueMachineId)) {
        const id = machine[1];
        if (!machine[2]) return Response.json({ machine: createPlainMachineRowFixture({ id, accountId: machineAccountId }) });
        const custodian = { accountId: machineAccountId, displayName: 'Machine custodian' };
        return Response.json({ machineId: id, custodian,
          access: { custodian, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
          canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [],
        });
      }
      return unservedReads.refuse(init?.method ?? 'GET', String(url));
    }),
  });
  let account = await restoreAccount();
  const { storage } = await import('@/sync/domains/state/storageStore');
  storage.getState().activateProfileScope({ serverId: 'server-a', accountId: 'account-a' });
  storage.getState().activateSettingsScope({ serverId: 'server-a', accountId: 'account-a' });
  storage.getState().applySettings({
    ...storage.getState().settings,
    ...options?.storageState?.settings as Partial<Settings>,
  }, 1);
  storage.getState().applyMachines([createMachineFixture({ id: 'm1' })], true, { sourceServerId: 'server-a' });
  for (const sessionId of Object.keys(options?.storageState?.sessions ?? {})) {
    storage.getState().applySessions([createSessionFixture({ id: sessionId })]);
  }
  if (options?.storageState?.artifacts) {
    storage.setState({ artifacts: options.storageState.artifacts as ReturnType<typeof storage.getState>['artifacts'] });
  }

  const { sync } = await import('@/sync/syncEngine');
  const publishModeSpy = vi.spyOn(sync, 'publishSessionAcpSessionModeOverrideToMetadata');
  const sendMessageSpy = vi.spyOn(sync, 'sendMessage');

  vi.doMock('@/sync/runtime/time', () => ({
    nowServerMs: vi.fn(() => fixedServerNowMs),
  }));

  // Exercise the real Action executor and custody owner through the daemon transport boundary.
  let reviewIssued = false;
  const spawn = async (raw: unknown) => {
    const input = SessionSpawnNewInputV2Schema.parse(raw);
    if (nativeSpawnReview.respond && !reviewIssued) {
      reviewIssued = true;
      return { ok: false, errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required',
        details: { reviewDigest: 'a'.repeat(43), review: { actionArgs: input, preview: { kind: 'session_spawn' } } } };
    }
    const result = await sessionSpawnNewRpcSpy(input);
    if (result.type === 'success') createdSessions.set(result.sessionId, {
      ...createPlainSessionCurrentProjectionRecordFixture({ id: result.sessionId,
        metadata: { path: '/tmp', host: 'test-machine', machineId: result.executionTarget.machineId } }),
      ...(currentHarnessOptions?.taskPendingInput ? { active: true, activeAt: fixedServerNowMs, pendingCount: 0, pendingVersion: 0 } : {}),
    });
    return result;
  };
  const { apiSocket } = await import('@/sync/api/session/apiSocket');
  vi.spyOn(apiSocket, 'machineRPC').mockImplementation(async (_machineId, method, input, options) => {
    // This transport accepts the request before awaiting the daemon result.
    options?.onIssued?.();
    const source = sourceMachineRpc.handle?.(_machineId, method, input);
    if (source !== undefined) return source as never;
    if (method === ACTION_OPERATION_RPC_METHODS_V2.get) return await actionOperationGetRpcSpy(ActionOperationGetV2RequestSchema.parse(input));
    return method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT
      ? createExistingSessionDirectoryPreflightResult(input)
      : await spawn(input);
  });
  await import('@/sync/ops/actions/defaultActionExecutor');
  const { useCreateNewSession: useCreateNewSessionOwner } = await import('./useCreateNewSession');
  const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
  let authProjection: Awaited<ReturnType<typeof renderScreen>> | null = null;
  const useCreateNewSession: typeof useCreateNewSessionOwner = (params) => useCreateNewSessionOwner({
    ...params,
    draftScope: params.draftScope ?? { serverId: 'server-a', accountId: 'account-a' },
  });
  const initialStore = storage.getState();
  const defaultSpawn = sessionSpawnNewRpcSpy.getMockImplementation()!;
  return {
    async disposeAuth() { await authProjection?.unmount(); authProjection = null; },
    async dispose() {
      await authProjection?.unmount(); authProjection = null;
      for (const write of temporaryDestinationCredentials.splice(0).reverse()) await write.rollback();
      await account.dispose();
    },
    destinationPluginSettingsReads,
    seedOwnedSession(sessionId: string) {
      createdSessions.set(sessionId, createPlainSessionCurrentProjectionRecordFixture({ id: sessionId }));
    },
    async seedTemporaryDestination(sessionId: string, serverIdentityId?: string) {
      const { upsertServerProfileOnly } = await import('@/sync/domains/server/serverRuntime');
      const { TokenStorage } = await import('@/auth/storage/tokenStorage');
      const home = await upsertServerProfileOnly({ serverUrl: 'https://server-b', name: 'Temporary destination' });
      const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'account-b' })).toString('base64url')}.signature` };
      const write = await TokenStorage.setCredentialsForServerUrlWithRollback(home.serverUrl, { serverId: home.id }, credentials);
      if (!write) throw new Error('Temporary destination Account credentials could not be stored');
      temporaryDestinationCredentials.push(write);
      temporaryDestinationToken = credentials.token;
      temporaryDestinationSessions.set(sessionId, createPlainSessionCurrentProjectionRecordFixture({ id: sessionId }));
      if (serverIdentityId) {
        const { setServerProfileIdentityForUrl } = await import('@/sync/domains/server/serverProfiles');
        await setServerProfileIdentityForUrl(home.serverUrl, serverIdentityId);
      }
      return { serverId: serverIdentityId ?? home.id, accountId: 'account-b' };
    },
    async reset(options?: HarnessOptions) {
      await authProjection?.unmount();
      authProjection = null;
      // Each test's global cleanup retires its HTTP boundary. Re-enter the
      // canonical Account fixture before exercising another real launch.
      await account.dispose();
      for (const write of temporaryDestinationCredentials.splice(0).reverse()) await write.rollback();
      temporaryDestinationSessions.clear();
      temporaryDestinationToken = null;
      sessionReadRequests.length = 0;
      sessionMetadataWrites.length = 0;
      destinationPluginSettingsReads.length = 0;
      artifactBoundary.clear();
      promptLibraryBoundary = createPromptLibraryCatalogBoundary();
      currentHarnessOptions = options;
      account = await restoreAccount();
      createdSessions.clear();
      reviewIssued = false;
      nativeSpawnReview.respond = false;
      sessionSpawnNewRpcSpy.mockReset().mockImplementation(defaultSpawn);
      actionOperationGetRpcSpy.mockReset().mockResolvedValue({ kind: 'not_found' });
      scopedSocketEmitWithAckSpy.mockImplementation(async (event, input) => {
        expect(event).toBe('rpc-call');
        const request = input as Readonly<{ method: string; params: unknown }>;
        const separator = request.method.indexOf(':');
        const machineId = request.method.slice(0, separator);
        const method = request.method.slice(separator + 1);
        const source = sourceMachineRpc.handle?.(machineId, method, request.params);
        if (source !== undefined) return { ok: true, result: source };
        expect([ 'm1', options?.issueMachineId ]).toContain(machineId);
        if (method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT) {
          return { ok: true, result: createExistingSessionDirectoryPreflightResult(request.params) };
        }
        if (method === ACTION_OPERATION_RPC_METHODS_V2.get) {
          return { ok: true, result: await actionOperationGetRpcSpy(ActionOperationGetV2RequestSchema.parse(request.params)) };
        }
        expect(method).toBe(RPC_METHODS.SESSION_SPAWN_NEW);
        return { ok: true, result: await spawn(request.params) };
      });
      publishModeSpy.mockClear();
      sendMessageSpy.mockClear();
      // Keep the Account lifetime just restored above; replaying the complete
      // initial snapshot would resurrect its retired credential authority.
      storage.setState({ sessions: {}, sessionPending: {}, artifacts: {} });
      const machines = ['m1', ...(options?.issueMachineId ? [options.issueMachineId] : [])];
      storage.getState().applyMachines(machines.map(id => createMachineFixture({ id })), true, { sourceServerId: account.serverId });
      storage.getState().applySettings(
        { ...initialStore.settings, ...options?.storageState?.settings as Partial<Settings> },
        (storage.getState().settingsVersion ?? 0) + 1,
      );
      if (options?.promptTemplateBehavior) {
        const { withUiPromptLibraryArtifactStore } = await import('@/sync/ops/promptLibrary/promptLibraryArtifactStore');
        // Store the document through its actual writer; only the Account's
        // Artifact and catalog HTTP endpoints are supplied by this fixture.
        const created = await withUiPromptLibraryArtifactStore(store => createPromptDocInLibrary({
          store, request: { title: 'QA Template', markdown: 'Expanded QA Template' },
        }), { serverId: account.serverId });
        promptLibraryBoundary = createPromptLibraryCatalogBoundary({ records: [{ key: 'invocations', value: {
          v: 1, entries: [{ id: 'tmpl_1', token: '/qa-check', title: 'QA Template',
            target: { kind: 'doc', artifactId: created.artifactId }, behavior: options.promptTemplateBehavior,
            allowArgs: true, availableIn: 'global' }],
        } }] });
      }
      for (const sessionId of Object.keys(options?.storageState?.sessions ?? {})) {
        storage.getState().applySessions([createSessionFixture({ id: sessionId })]);
      }
      if (options?.storageState?.artifacts) {
        storage.setState({ artifacts: options.storageState.artifacts as ReturnType<typeof storage.getState>['artifacts'] });
      }
      const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
      actionOperationStore.reset();
      await selectNewSessionTestHome();
      // Sync transport restoration and the rendered UI's Action identity are
      // separate owners. Publish the same genuine Account to both.
      authProjection = await renderScreen(React.createElement(InjectedAuthProvider, {
        credentials: account.credentials, children: null,
      }));
    },
    useCreateNewSession,
    publishModeSpy,
    sendMessageSpy,
    sessionSpawnNewRpcSpy,
    actionOperationGetRpcSpy,
    sessionReadRequests,
    sessionMetadataWrites,
    clearNewSessionDraftSpy,
    artifactBoundary,
  };
}

let harness: Awaited<ReturnType<typeof createHarness>>;
let restoreActionExecutorModuleLoader: (() => void) | undefined;
async function setupHarness(options?: HarnessOptions) {
  await harness.reset(options);
  return harness;
}

async function installFirstTurnComposerAdmissionBoundary() {
  const { apiSocket } = await import('@/sync/api/session/apiSocket');
  const { SESSION_RPC_METHODS } = await import('@happier-dev/protocol/rpc');
  const {
    SessionPendingMessageComposerAdmissionPrepareRequestV1Schema,
    SessionPendingMessageComposerAdmissionPrepareResponseV1Schema,
  } = await import('@happier-dev/protocol/sessions/userMessageRpc');
  // The daemon admits the supplied Composer input at the Session RPC boundary.
  const daemon = vi.spyOn(apiSocket, 'sessionRPC').mockImplementation(async (sessionId, method, input) => {
    expect(sessionId).toBe('sess_new');
    if (method === SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_ACCEPTED_V1) {
      return { ok: true } as never;
    }
    expect(method).toBe(SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_PREPARE_V1);
    const { text, structuredInput } = SessionPendingMessageComposerAdmissionPrepareRequestV1Schema.parse(input);
    return SessionPendingMessageComposerAdmissionPrepareResponseV1Schema.parse({
      ok: true, text, structuredInput, stagedMediaHandles: [],
    }) as never;
  });
  onTestFinished(() => { daemon.mockRestore(); });
}

function buildCreateSessionHookParams(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const machineEnvPresence: UseMachineEnvPresenceResult = {
    isPreviewEnvSupported: false,
    isLoading: false,
    meta: {},
    refreshedAt: null,
    refresh: () => {},
  };

  return {
    launchIntentSignature: 'test-launch-intent',
    router: { push: vi.fn(), replace: vi.fn() },
    selectedMachineId: 'm1',
    selectedPath: '/tmp',
    selectedMachine: createMachineFixture({ id: 'm1' }),
    setIsCreating: vi.fn(),
    setIsResumeSupportChecking: vi.fn(),
    selectedProfileId: null,
    profileMap: new Map(),
    agentType: 'codex' as any,
    permissionMode: 'default' as PermissionMode,
    modelMode: 'default' as ModelMode,
    promptStore: createNewSessionPromptStore(''),
    resumeSessionId: '',
    agentNewSessionOptions: null,
    machineEnvPresence,
    secretBindingsByProfileId: {},
    selectedSecretIdByProfileIdByEnvVarName: {},
    sessionOnlySecretValueByProfileIdByEnvVarName: {},
    selectedMachineCapabilities: null,
    targetServerId: undefined,
    allowedTargetServerIds: ['server-a'],
    ...overrides,
  };
}

// The cold Sync/Action module graph belongs to collection; the per-case reset
// below restores real Account custody before exercising each launch.
restoreActionExecutorModuleLoader = await installRealActionExecutorModuleLoader();
harness = await createHarness();
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
await prepareSessionDraftPersistenceStorage();
afterAll(async () => {
  await harness?.dispose();
  restoreActionExecutorModuleLoader?.();
  vi.restoreAllMocks();
  localStorageBoundary.restore();
});

describe('useCreateNewSession (ACP mode seeding)', () => {
  beforeEach(() => {
    sourceReadOverrides.clear();
    taskHomeHttp.handle = undefined;
    taskPendingWrite.handle = undefined;
    unservedReads.reset();
    unservedReads.reportOnFailure();
    modalAlertSpy.mockReset();
    modalAlertAsyncSpy.mockReset();
    modalConfirmSpy.mockReset();
    modalConfirmSpy.mockResolvedValue(false);
    scopedSocketEmitWithAckSpy.mockReset();
  });

  afterEach(async () => {
    await harness?.disposeAuth();
    vi.useRealTimers();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each(['lost acknowledgement', 'uncommitted write', 'revision conflict', 'rejected turn', 'deferred turn'] as const)(
    'links only a confirmed first turn and retries only the link after %s', async scenario => {
    const deferred = scenario === 'deferred turn';
    const { useCreateNewSession, sessionSpawnNewRpcSpy, artifactBoundary } =
      await setupHarness(deferred ? { taskPendingInput: true } : undefined);
    const { openWorkSuggestion } = await import('@/sync/ops/actions/workSuggestionStart');
    const { getPreferredLanguage, preloadTranslationsForSettings, setPreferredLanguageFromSettings } =
      await import('@/text/i18n');
    const previousLanguage = getPreferredLanguage();
    await preloadTranslationsForSettings('fr');
    setPreferredLanguageFromSettings('fr');
    onTestFinished(() => setPreferredLanguageFromSettings(previousLanguage));
    const { readNewSessionDraftFromRepository, writeNewSessionAuthoringDraftToRepository } =
      await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
    const { readPresentationNotice, retirePresentationNotice } =
      await import('@/components/sessions/presentation/presentationNotices');
    const scope = { serverId: 'server-a', accountId: 'account-a' };
    const artifactId = 'private-work-suggestion';
    const draftId = 'edited-work-suggestion';
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const body = AccountNoticeArtifactBodyV1Schema.parse({
      v: 1, type: 'update', resolved: false,
      source: { kind: 'host', topic: 'work_suggestion', sourceInstanceId: 'source-session-id', subject: 'production-regression',
        operation: { kind: 'new_session', target: { serverId: scope.serverId, machineId: 'm1', directory: '/tmp' } } },
      suggestion: { fingerprint: 'confirmed', observation: { runId: 'run-1', stepId: 'read' },
        itemTitle: 'Réparer le déploiement', sessionTitle: 'Bilan de mise en production',
        reason: { kind: 'item_blocked', sinceMs: 1, statusReason: 'usageLimited' }, observedAtMs: 1 },
    });
    const header = AccountNoticeArtifactHeaderV1Schema.parse({ ...body, kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1,
      title: 'Review regression', status: 'open' });
    artifactBoundary.replaceStoredRow(createPlainArtifactHttpFixture({
      id: artifactId, isDecrypted: true, title: header.title, header: null, rawHeader: header, body: JSON.stringify(body),
      ...revision, seq: 1, createdAt: 1, updatedAt: 1,
    }, scope.accountId));
    onTestFinished(() => retirePresentationNotice());
    const source = { scope, artifactId, revision };
    if (scenario === 'lost acknowledgement') {
      expect(await openWorkSuggestion({ ...source, scope: { ...scope, accountId: 'another-account' } },
        { isCurrent: () => true, createDraftId: () => draftId })).toEqual({
        kind: 'refused', errorCode: 'action_account_scope_changed',
      });
    }
    expect(await openWorkSuggestion(source, { isCurrent: () => true, createDraftId: () => draftId })).toMatchObject({ kind: 'opened' });
    const draft = readNewSessionDraftFromRepository({ scope, draftId });
    if (!draft) throw new Error('Expected the ordinary draft');
    expect(draft.input).toMatch(/^Aide à débloquer /);
    expect(draft.input).toContain('Réparer le déploiement');
    expect(draft.input).toContain('Bilan de mise en production');
    expect(draft.input).not.toContain('production-regression');
    expect(draft.input).not.toContain('source-session-id');
    const editedPrompt = 'Inspect the release job and compare its failing checks.';
    writeNewSessionAuthoringDraftToRepository({ scope, draftId, draft: { ...draft, input: editedPrompt } });
    expect(sessionSpawnNewRpcSpy).not.toHaveBeenCalled();
    expect(artifactBoundary.read(artifactId)).toMatchObject(revision);

    let writes = 0;
    taskHomeHttp.handle = (url, init) => {
      if (url.pathname !== '/v1/artifacts/private-work-suggestion' || init?.method !== 'POST') return;
      writes++;
      if (writes !== 1) return;
      if (scenario === 'uncommitted write') return Response.json({ error: 'temporarily_unavailable' }, { status: 503 });
      if (scenario !== 'lost acknowledgement') return;
      return artifactBoundary.handle(url.pathname, init)?.then(response => {
        if (!response.ok) return response;
        return Response.json({ error: 'acknowledgement_unavailable' }, { status: 503 });
      });
    };
    if (scenario === 'revision conflict') artifactBoundary.beforeNextUpdate(async () => {
      const row = artifactBoundary.read(artifactId);
      if (!row) throw new Error('Expected the private notice');
      artifactBoundary.replaceStoredRow({ ...row, headerVersion: 2, bodyVersion: 2, seq: 2, updatedAt: 2 });
    });
    if (scenario === 'rejected turn') {
      const spawn = sessionSpawnNewRpcSpy.getMockImplementation()!;
      sessionSpawnNewRpcSpy.mockImplementationOnce(async input => {
        const result = await spawn(input);
        return result.type === 'success' ? { ...result, initialInput: { status: 'rejected', code: 'session_input_muted' } } : result;
      });
    }
    const hook = await renderHook(() => useCreateNewSession(buildCreateSessionHookParams({
      draftId, draftScope: scope, targetServerId: scope.serverId,
      promptStore: createNewSessionPromptStore(editedPrompt),
    }) as never));
    const { followUpSpawnedSessionWithServerScope } =
      await import('@/sync/runtime/orchestration/serverScopedRpc/followUpSpawnedSession');
    const pendingInputs: unknown[] = [];
    if (deferred) taskPendingWrite.handle = body => { pendingInputs.push(body); return undefined; };
    await act(async () => {
      await hook.getCurrent().handleCreateSession(deferred ? {
        initialMessage: 'skip',
        afterCreated: ({ sessionId, effectiveSpawnServerId, launchAttempt, onFirstTurnAccepted }) =>
          followUpSpawnedSessionWithServerScope({
            sessionId, targetServerId: effectiveSpawnServerId, initialMessageText: editedPrompt,
            messageLocalId: launchAttempt.attachmentMessageLocalId,
            onFirstTurnAccepted,
          }),
      } : undefined);
    });
    if (deferred) {
      expect(sessionSpawnNewRpcSpy.mock.calls[0]?.[0].initialInput).toBeUndefined();
      expect(pendingInputs).toEqual([expect.objectContaining({ content: { t: 'plain', v: expect.objectContaining({
        content: expect.objectContaining({ text: editedPrompt }),
      }) } })]);
    } else {
      expect(sessionSpawnNewRpcSpy.mock.calls).toEqual([[expect.objectContaining({ initialInput: expect.objectContaining({ text: editedPrompt }) })]]);
    }
    const readLinkedWork = () => AccountNoticeArtifactBodyV1Schema.parse(
      JSON.parse(artifactBoundary.readPlainBody(artifactId) ?? '{}'),
    ).suggestion?.linkedWork;
    if (scenario === 'rejected turn') {
      expect(writes).toBe(0);
      expect(readLinkedWork()).toBeUndefined();
    } else if (deferred) {
      await vi.waitFor(() => expect(readLinkedWork()).toEqual({ serverId: scope.serverId, sessionId: 'sess_new' }));
      expect(writes).toBe(1);
    } else {
      await vi.waitFor(() => {
        expect(writes).toBe(1);
        expect(readPresentationNotice()?.action).toBeDefined();
      });
      const warning = readPresentationNotice();
      await act(async () => { warning?.action?.run(); });
      if (scenario === 'lost acknowledgement' || scenario === 'uncommitted write') {
        await vi.waitFor(() => expect(readPresentationNotice()?.key).not.toBe(warning?.key));
        expect(readLinkedWork()).toEqual({ serverId: scope.serverId, sessionId: 'sess_new' });
      } else {
        expect(warning?.code).toBe('version_mismatch');
        await vi.waitFor(() => expect(readPresentationNotice()?.code).toBe('usage_notice_changed'));
        expect(readLinkedWork()).toBeUndefined();
      }
      expect(writes).toBe(scenario === 'uncommitted write' ? 2 : 1);
    }
    expect(sessionSpawnNewRpcSpy).toHaveBeenCalledOnce();
    await hook.unmount();
  });

  it('stops Send when the chosen reviewers lost their issue, and offers both ways back', async () => {
    const { useCreateNewSession, sessionSpawnNewRpcSpy } = await setupHarness();
    const { TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1 } = await import('@happier-dev/triage-protocol/v1');
    const { PortableComposerAttachmentV1Schema } = await import('@happier-dev/protocol/runtime/input/composerAttachmentV1');
    const { confirmIssueReviewers, readMissingReviewerIssue } = await import('../starters/issueReviewers');
    const source = { pluginId: 'acme.ledger', localId: 'ledger' };
    const issue = PortableComposerAttachmentV1Schema.parse({
      v: 1, instanceId: 'issue-42', attachment: TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1, key: '42',
      value: { v: 1, entryRef: { source, kindId: 'ticket', collisionScope: 'acme/ledger', entryId: '42' },
        sourceInstance: { source, sourceInstanceId: 'b6226e41-f641-4c38-9af0-f08551555070' } },
      presentation: { label: 'Issue #42', typeLabel: 'Issue' },
    });
    const initialTriggers = confirmIssueReviewers([], [issue], issue, [{
      kind: 'agent', choice: { kind: 'role', roleId: 'reviewer' },
      placement: { executionTarget: { serverId: 'server-a', machineId: 'm1' }, directory: { kind: 'path', path: '/tmp' } },
    }])!;
    const addIssueAgain = vi.fn();
    const remove = vi.fn();
    const params = buildCreateSessionHookParams({ targetServerId: 'server-a' });
    const hook = await renderHook(() => useCreateNewSession({
      ...params,
      authoringDraft: { ...(params.authoringDraft as object), initialTriggers },
      issueReviewers: { requiresProject: false, read: () => null, confirm: () => 'subjectChanged',
        missingIssue: () => readMissingReviewerIssue([], initialTriggers), addIssueAgain, remove },
    } as never));
    await act(async () => { await hook.getCurrent().handleCreateSession(); });
    expect(sessionSpawnNewRpcSpy).not.toHaveBeenCalled();
    const buttons = modalAlertSpy.mock.lastCall?.[2] as ReadonlyArray<{ text: string; style?: string; onPress?: () => void }>;
    expect(modalAlertSpy).toHaveBeenCalledOnce();
    expect(buttons).toHaveLength(3);
    buttons[0]!.onPress?.();
    expect(addIssueAgain).toHaveBeenCalledOnce();
    buttons[1]!.onPress?.();
    expect(remove).toHaveBeenCalledOnce();
    await hook.unmount();
  });

  it('sends an attached issue only once when its first message needs the Session', async () => {
    const { useCreateNewSession, sessionSpawnNewRpcSpy } = await setupHarness({ taskPendingInput: true });
    const { useNewSessionAttachmentsController } = await import('../attachments/useNewSessionAttachmentsController');
    const request = 'Compare the old and new search results after a rename.';
    const promptStore = createNewSessionPromptStore(request);
    const source = { pluginId: 'acme.ledger', localId: 'ledger' };
    const issue = {
      v: 1,
      entryRef: { source, kindId: 'ticket', collisionScope: 'acme/ledger', entryId: '42' },
      sourceInstance: { source, sourceInstanceId: 'b6226e41-f641-4c38-9af0-f08551555070' },
    };
    await installFirstTurnComposerAdmissionBoundary();
    const creationSettled = createDeferred<void>();
    const pendingInputs: unknown[] = [];
    taskPendingWrite.handle = body => { pendingInputs.push(body); return undefined; };
    const hook = await renderHook(() => {
      const creation = useCreateNewSession(buildCreateSessionHookParams({
        targetServerId: 'server-a',
        promptStore,
      }) as never);
      return useNewSessionAttachmentsController({
        firstMessageRequiresSession: true,
        isCreating: false,
        promptStore,
        handleCreateSession: async opts => {
          try {
            await creation.handleCreateSession(opts);
          } finally {
            creationSettled.resolve(undefined);
          }
        },
        selectedProfileId: null,
        selectedMachineId: 'm1',
        targetServerId: 'server-a',
      });
    });
    try {
      await act(async () => {
        hook.getCurrent().handleSend({
          structuredInputMetaOverrides: {
            [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: {
              v: 1,
              composerAttachments: [{
                v: 1,
                instanceId: 'issue-42',
                attachment: TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1,
                key: '42',
                value: issue,
                presentation: { label: 'Issue #42', typeLabel: 'Issue' },
              }],
            },
          },
        });
      });
      await vi.waitFor(() => expect(sessionSpawnNewRpcSpy).toHaveBeenCalledOnce());
      expect(sessionSpawnNewRpcSpy.mock.calls[0]?.[0].initialInput).toBeUndefined();
      await act(async () => { await creationSettled.promise; });
      expect(pendingInputs, JSON.stringify(modalAlertSpy.mock.calls)).toEqual([expect.objectContaining({
        content: { t: 'plain', v: expect.objectContaining({
          content: expect.objectContaining({ text: request }),
          meta: expect.objectContaining({
            [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: expect.objectContaining({
              composerAttachments: [expect.objectContaining({ value: issue })],
            }),
          }),
        }) },
      })]);
    } finally {
      await hook.unmount();
    }
  });

  it('keeps a Temporary computer Composer submission pending until its real first input is admitted', async () => {
    const { useCreateNewSession, sessionSpawnNewRpcSpy, seedTemporaryDestination, sessionReadRequests } = await setupHarness();
    const creatorSettlements: Array<Readonly<{
      attachmentMessageLocalId: string;
      firstTurnLocalId: string;
      present(sessionId: string): Promise<void>;
      complete(sessionId: string, uploaded: readonly []): Promise<void>;
      reject(): void;
    }>> = [];
    const temporaryComputerLaunch = vi.fn(async (_submission, settlement) => {
      creatorSettlements.push(settlement);
    });
    const onAfterCreatedSettled = vi.fn();
    let followUpSignal: AbortSignal | undefined;
    const afterCreated = vi.fn(async (created: Parameters<NonNullable<HandleCreateSessionOptions['afterCreated']>>[0]) => {
      followUpSignal = created.signal;
      // Accepted first-input work belongs to creation custody, not the route
      // which presented the materialized Session.
      await hook.unmount();
    });
    const router = { push: vi.fn(), replace: vi.fn() };
    const draftScope = { serverId: 'server-a', accountId: 'account-a' } as const;
    // The active authoring Account and temporary destination are deliberately
    // different Homes and Accounts.
    const targetScope = await seedTemporaryDestination('runner-session-1');
    const prepareTemporaryComputerLaunchDraft = vi.fn(async () => undefined);
    const draftId = 'temporary-computer-completion-draft';
    const { getSessionComposerDraftSnapshot, writeNewSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
    writeNewSessionDraft({
      scope: draftScope,
      draftId,
      patch: { text: 'reviewed prompt' },
      materializationIntent: 'userEdit',
    });
    const submission = {
      composer: { text: 'reviewed prompt' },
      attachmentDrafts: [],
      attachmentDestination: {
        uploadLocation: 'workspace',
        workspaceRelativeDir: '.happier/uploads',
        vcsIgnoreStrategy: 'git_info_exclude',
        vcsIgnoreWritesEnabled: true,
      },
      maxFileBytes: 1024,
    } as never;
    const hook = await renderHook(() => useCreateNewSession(buildCreateSessionHookParams({
      authoringDraft: {
        executionTarget: { kind: 'temporary_computer', artifactTarget: 'linux-x64' },
        automation: null,
      },
      temporaryComputerLaunch,
      router,
      draftScope,
      temporaryComputerTargetScope: targetScope,
      prepareTemporaryComputerLaunchDraft,
      targetServerId: targetScope.serverId,
      allowedTargetServerIds: [targetScope.serverId],
      draftId,
    }) as never));

    await act(async () => {
      await hook.getCurrent().handleCreateSession({
        initialMessage: 'skip',
        temporaryComputerSubmission: submission,
        afterCreated,
        onAfterCreatedSettled,
        deferAcceptedDraftClearToDocument: true,
      });
    });

    expect(sessionSpawnNewRpcSpy).not.toHaveBeenCalled();
    expect(prepareTemporaryComputerLaunchDraft).toHaveBeenCalledWith({
      sourceScope: draftScope,
      targetScope,
      draftId,
    });
    expect(prepareTemporaryComputerLaunchDraft.mock.invocationCallOrder[0])
      .toBeLessThan(temporaryComputerLaunch.mock.invocationCallOrder[0]);
    expect(temporaryComputerLaunch).toHaveBeenCalledTimes(1);
    expect(onAfterCreatedSettled).not.toHaveBeenCalled();

    const creatorSettlement = creatorSettlements[0];
    if (!creatorSettlement) throw new Error('Expected Temporary computer creator settlement');

    await act(async () => {
      await creatorSettlement.present('runner-session-1');
    });
    expect(router.replace).toHaveBeenCalledTimes(1);
    expect(sessionReadRequests).toContain('https://server-b/v2/sessions/runner-session-1');
    expect(afterCreated).not.toHaveBeenCalled();
    expect(onAfterCreatedSettled).not.toHaveBeenCalled();
    expect(getSessionComposerDraftSnapshot(draftScope, { kind: 'newSession', draftId })?.composer.text.value)
      .toBe('reviewed prompt');

    await expect(creatorSettlement.complete('runner-session-2', []))
      .rejects.toThrow('runner_creator_materialized_session_changed');
    expect(afterCreated).not.toHaveBeenCalled();
    expect(router.replace).toHaveBeenCalledTimes(1);

    await act(async () => {
      await creatorSettlement.complete('runner-session-1', []);
    });
    expect(onAfterCreatedSettled).toHaveBeenCalledWith({
      status: 'accepted',
      sessionId: 'runner-session-1',
    });
    expect(afterCreated).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'runner-session-1',
      effectiveSpawnServerId: targetScope.serverId,
      preuploadedAttachments: [],
    }));
    expect(followUpSignal).toBeInstanceOf(AbortSignal);
    expect(followUpSignal?.aborted).toBe(false);
    expect(router.replace).toHaveBeenCalledTimes(1);
    expect(getSessionComposerDraftSnapshot(draftScope, { kind: 'newSession', draftId })?.composer.text.value)
      .toBe('reviewed prompt');
    await hook.unmount();
  });

  it('launches a prompt that cannot be an invocation without waiting for the prompt-library catalog', async () => {
    const { useCreateNewSession, sessionSpawnNewRpcSpy } = await setupHarness({ promptLibraryRowsNeverAnswer: true });
    let handleCreateSession: null | (() => Promise<void>) = null;
    function Test() {
      handleCreateSession = useCreateNewSession(buildCreateSessionHookParams({
        promptStore: createNewSessionPromptStore('hello'),
      }) as any).handleCreateSession as () => Promise<void>;
      return React.createElement('View');
    }
    await renderScreen(React.createElement(Test));

    await act(async () => { void handleCreateSession?.(); });

    await vi.waitFor(() => expect(sessionSpawnNewRpcSpy, JSON.stringify(modalAlertSpy.mock.calls)).toHaveBeenCalledWith(
      expect.objectContaining({ initialInput: expect.objectContaining({ text: 'hello' }) }),
    ));
  });

  it('creates through the strict V2 Action with its existing attempt identity and initial input', async () => {
    const {
      useCreateNewSession,
      sessionSpawnNewRpcSpy,
      publishModeSpy,
      sendMessageSpy,
      } = await setupHarness();


    let handleCreateSession: null | (() => Promise<void>) = null;
    const settings = { experiments: false } as unknown as Settings;
    const machineEnvPresence: UseMachineEnvPresenceResult = {
      isPreviewEnvSupported: false,
      isLoading: false,
      meta: {},
      refreshedAt: null,
      refresh: () => {},
    };

    function Test() {
      const hook = useCreateNewSession({
        launchIntentSignature: 'test-launch-intent',
        router: { push: vi.fn(), replace: vi.fn() },
        selectedMachineId: 'm1',
        selectedPath: '/tmp',
        selectedMachine: createMachineFixture({ id: 'm1' }),
        setIsCreating: vi.fn(),
        setIsResumeSupportChecking: vi.fn(),
        selectedProfileId: null,
        profileMap: new Map(),
        agentType: 'codex' as any,
        permissionMode: 'default' as PermissionMode,
        modelMode: 'default' as ModelMode,
        acpSessionModeId: 'plan',
        promptStore: createNewSessionPromptStore('hello'),
        resumeSessionId: '',
        agentNewSessionOptions: null,
        machineEnvPresence,
        secretBindingsByProfileId: {},
        selectedSecretIdByProfileIdByEnvVarName: {},
        sessionOnlySecretValueByProfileIdByEnvVarName: {},
        selectedMachineCapabilities: null,
        targetServerId: undefined,
        allowedTargetServerIds: ['server-a'],
      } as any);

      handleCreateSession = hook.handleCreateSession as () => Promise<void>;
      return React.createElement('View');
    }

    await renderScreen(React.createElement(Test));

    await act(async () => {
      await handleCreateSession?.();
    });

    expect(publishModeSpy).not.toHaveBeenCalled();
    expect(sessionSpawnNewRpcSpy, JSON.stringify(modalAlertSpy.mock.calls)).toHaveBeenCalledWith(expect.objectContaining({
      creationKey: expect.any(String),
      executionTarget: { serverId: 'server-a', machineId: 'm1' },
      directory: { kind: 'path', path: '/tmp' },
      agentTarget: {
        kind: 'agent',
        identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
      },
      agentModeId: 'plan',
      initialInput: expect.objectContaining({ text: 'hello' }),
    }));
    expect(sessionSpawnNewRpcSpy.mock.calls[0]?.[0].creationKey).toMatch(/^manual:.+/);
    expect(sendMessageSpy).not.toHaveBeenCalled();
  });

  it('binds a first-use Design panel to the created Session before requesting Workflow execution', async () => {
    const { useCreateNewSession, sessionSpawnNewRpcSpy, sessionReadRequests } = await setupHarness();
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { createPluginOpenNewSessionHandler } = await import('@/components/plugins/surfaces/pluginOpenNewSessionHostApi');
    const { readNewSessionDraftFromRepository } = await import('../../composer/newSessionDraftRepositoryAdapter');
    const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
    const { PLUGIN_MANIFEST, activateAccount } = await import('../../../../../../../packages/plugins/design/src/manifest');
    const { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } = await import('../../../../../../../packages/plugins/design/src/actions/designActionIds');
    const { DESIGN_STUDIO_ID } = await import('../../../../../../../packages/plugins/design/src/ui/designPage');
    const { designPanelStartInput } = await import('../../../../../../../packages/plugins/design/src/ui/designWorkIntents');
    const { designPanelStartAction } = await import('../../../../../../../packages/plugins/design/src/actions/designPanelActions');
    const { designPanelNewSessionPrompt } = await import('../../../../../../../packages/plugins/design/src/artifacts/designExplore');
    const confirmationTitle = designPanelStartAction.confirmation?.title;
    const reviewTitle = typeof confirmationTitle === 'string' ? confirmationTitle : confirmationTitle?.fallback;
    if (!reviewTitle) throw new Error('Expected the authored Design panel confirmation');
    const { createPricingWork } = await import('../../../../../../../packages/plugins/design/src/testkit/pricingWork');
    const { WORKFLOW_RUN_START_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
    const { WorkflowRunStartRequestV1Schema } = await import('@happier-dev/protocol/workflows/actionsV1');
    const { parseWorkflowLiteralEngineSelectionV1 } = await import('@happier-dev/plugin-sdk/automations');
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    if (!accountLifetime) throw new Error('Expected creator Account custody');
    const scope = accountLifetime.scope;
    const work = createPricingWork();
    const frameId = Object.keys(work.frames)[0]!;
    const engines = ['agent:happier.agent.claude/claude', 'agent:happier.agent.codex/codex'];
    const panelInput = designPanelStartInput({ brief: 'A bolder hero',
      ref: { serverId: scope.serverId, artifactId: 'new-design-work' }, revision: { headerVersion: 1, bodyVersion: 4 },
      frame: { frameId, frameRevision: work.frames[frameId]!.frameRevision }, engines });
    const sentPrompt = designPanelNewSessionPrompt('A calmer hero');
    const workflowRequests: Array<ReturnType<typeof WorkflowRunStartRequestV1Schema.parse>> = [];
    const invokedSessions: unknown[] = [];
    const installed = await installPortableAccountPluginReleaseForTest({ manifest: PLUGIN_MANIFEST,
      accountLifetime, publishProjection: true,
      activate(api) {
        return activateAccount({ ...api, actions: { register(id, handler, options) {
          if (id !== DESIGN_ACTION_IDS.panelStart) return api.actions.register(id, handler, options);
          api.actions.register(id, async (value, context) => {
            invokedSessions.push({ value, targets: context.sessionTargetsV1, scope: context.accountScope });
            // Observe the Workflow input while preserving every public execute overload.
            const execute = new Proxy(context.services.actions.execute, {
              apply(target, receiver, args: unknown[]) {
                const [action, input] = args;
                if (action === WORKFLOW_RUN_START_ACTION_ID_V1) workflowRequests.push(WorkflowRunStartRequestV1Schema.parse(input));
                return Reflect.apply(target, receiver, args);
              },
            });
            return await handler(value, { ...context, services: { ...context.services,
              actions: { ...context.services.actions, execute },
            } });
          }, options);
        } } });
      },
    });
    let unmountHook: (() => Promise<void>) | undefined;
    try {
      nativeTriageActionHost.enabled = true;
      const open = createPluginOpenNewSessionHandler({ pluginId: DESIGN_PLUGIN_ID, contributionLocalId: DESIGN_STUDIO_ID,
        accountLifetime, isCurrent: accountLifetime.isCurrent,
        executeSelectedOperation: async () => { throw new Error('No workspace preparation is requested'); } });
      newSessionPush.mockClear();
      expect(await open({ placement: { kind: 'exactTarget', serverId: scope.serverId, machineId: 'm1', directory: '/tmp' },
        postCreateAction: { action: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.panelStart },
          input: panelInput, sessionIdPath: 'sessionId', promptPath: 'brief' } })).toBeNull();
      const route = newSessionPush.mock.calls[0]?.[0];
      if (!route || typeof route !== 'object' || !('params' in route) || !route.params || typeof route.params !== 'object'
          || !('draftId' in route.params) || typeof route.params.draftId !== 'string') throw new Error('Expected the authored Design draft route');
      const draftId = route.params.draftId;
      const draft = readNewSessionDraftFromRepository({ scope, draftId });
      expect(draft).toMatchObject({ selectedMachineId: 'm1', selectedPath: '/tmp',
        postCreateAction: { pluginId: DESIGN_PLUGIN_ID, contributionLocalId: DESIGN_STUDIO_ID,
          intent: { input: panelInput, sessionIdPath: 'sessionId', promptPath: 'brief' } } });
      expect(sessionSpawnNewRpcSpy).not.toHaveBeenCalled();
      expect(invokedSessions).toEqual([]);
      if (!draft?.selectedMachineId || !draft.selectedPath) throw new Error('Expected the placement authored by openNewSession');
      const hook = await renderHook(() => useCreateNewSession(buildCreateSessionHookParams({ draftId, draftScope: scope,
        targetServerId: scope.serverId, selectedMachineId: draft.selectedMachineId, selectedPath: draft.selectedPath,
        // The person rewrites the brief before sending it.
        promptStore: createNewSessionPromptStore(sentPrompt),
      }) as never));
      unmountHook = () => hook.unmount();
      modalShowSpy.mockClear();
      await act(async () => { await hook.getCurrent().handleCreateSession(); });
      // Send was the person's yes. Nothing asks them again whether to draw.
      expect(modalShowSpy.mock.calls.map(([dialog]) => dialog.chrome?.title)).not.toContain(reviewTitle);
      const spawned = sessionSpawnNewRpcSpy.mock.results[0];
      if (spawned?.type !== 'return') throw new Error('Expected the daemon create response');
      const created = await spawned.value;
      if (created.type !== 'success') throw new Error('Expected a created Session at the daemon transport boundary');
      expect(created.disposition).toBe('created');
      expect(sessionSpawnNewRpcSpy.mock.calls[0]?.[0]).toMatchObject({
        executionTarget: { serverId: scope.serverId, machineId: draft.selectedMachineId },
        directory: { kind: 'path', path: draft.selectedPath },
      });
      expect(sessionReadRequests).toContain(`https://server-a/v2/sessions/${created.sessionId}`);
      expect(invokedSessions, JSON.stringify({ alerts: modalAlertSpy.mock.calls,
        confirmationDialogs: modalShowSpy.mock.calls.map(([dialog]) => dialog.chrome?.testID),
        retainedIntent: !!readNewSessionDraftFromRepository({ scope, draftId })?.postCreateAction,
      })).toEqual([{ value: { ...panelInput, brief: sentPrompt, sessionId: created.sessionId },
        targets: expect.objectContaining({ targets: [{ serverId: scope.serverId, sessionId: created.sessionId }] }), scope }]);
      const selectedEngines = engines.map(engine => {
        const parsed = parseWorkflowLiteralEngineSelectionV1(engine);
        if (!parsed.success) throw new Error('Expected an available panel engine');
        return parsed.data;
      });
      expect(workflowRequests).toHaveLength(1);
      const [workflowRequest] = workflowRequests;
      expect(workflowRequest?.runId).toBe(panelInput.runId);
      expect(workflowRequest?.executionTarget?.kind).toBe('session');
      expect<unknown>(workflowRequest?.inputs?.request).toMatchObject({ brief: 'A calmer hero' });
      expect<unknown>(workflowRequest?.inputs?.target).toEqual(panelInput.target);
      expect<unknown>(workflowRequest?.inputs?.engines).toEqual(selectedEngines);
      expect<unknown>(workflowRequest?.inputs?.publication).toEqual(expect.objectContaining({
        source: expect.objectContaining({ instance: expect.objectContaining({
          bindings: expect.objectContaining({ session: { kind: 'value', value: { serverId: scope.serverId, sessionId: created.sessionId } } }),
        }) }),
      }));
      // This ends at the real Design Action's typed Workflow request. The daemon's
      // admitted Run, board publication and loaded Studio attachment remain live QA.
      expect(readNewSessionDraftFromRepository({ scope, draftId })?.postCreateAction).toBeUndefined();
    } finally {
      designPanelReview.pendingTitle = undefined;
      await unmountHook?.();
      nativeTriageActionHost.enabled = false;
      await installed.dispose();
    }
  });

  it.each([
    { target: 'its own Action', requester: 'the person' },
    { target: "another plugin's Action", requester: 'nobody' },
    { target: 'its own Action before the first message', requester: 'the person' },
  ] as const)('starts $target after creation for $requester', async ({ target, requester }) => {
    const beforeFirstMessage = target === 'its own Action before the first message';
    const ownAction = requester === 'the person';
    const { useCreateNewSession, sessionSpawnNewRpcSpy } = await setupHarness({ taskPendingInput: beforeFirstMessage });
    if (beforeFirstMessage) await installFirstTurnComposerAdmissionBoundary();
    const effects: unknown[] = [];
    if (beforeFirstMessage) taskPendingWrite.handle = body => { effects.push({ send: body }); };
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { createPluginOpenNewSessionHandler } = await import('@/components/plugins/surfaces/pluginOpenNewSessionHostApi');
    const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
    const { PLUGIN_MANIFEST, activateAccount } = await import('../../../../../../../packages/plugins/design/src/manifest');
    const { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } = await import('../../../../../../../packages/plugins/design/src/actions/designActionIds');
    const { designPanelStartInput } = await import('../../../../../../../packages/plugins/design/src/ui/designWorkIntents');
    const { designPanelStartAction } = await import('../../../../../../../packages/plugins/design/src/actions/designPanelActions');
    const { createActionExecutorWithEmptyAutomationPort } = await import('../../../../../../../packages/protocol/src/actions/executor/actionAutomationAdmission.testkit');
    const { createSessionMembershipReadFixture } = await import('../../../../../../../packages/protocol/src/sessions/read/sessionReadBatchV1.testkit');
    const machineTransport = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const { buildDeferredDaemonProjectionSections, PluginProjectedActionV2Schema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
    const external = await import('@/sync/api/externalActionAccountTransport');
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    if (!accountLifetime) throw new Error('Expected creator Account custody');
    const { scope } = accountLifetime;
    const localId = beforeFirstMessage ? DESIGN_ACTION_IDS.builtAccept : DESIGN_ACTION_IDS.panelStart;
    const authoredTitle = designPanelStartAction.confirmation?.title;
    const reviewTitle = typeof authoredTitle === 'string' ? authoredTitle : authoredTitle?.fallback;
    const installed = await installPortableAccountPluginReleaseForTest({ manifest: PLUGIN_MANIFEST, accountLifetime,
      publishProjection: true, activate: activateAccount });
    // The person's Machine is reachable and offers the same Design Action the App has installed.
    await publishMachineInventoryForTest(scope, [createMachineFixture({ id: 'm1', active: true, activeAt: Date.now(),
      access: createPlainMachineRowFixture({ id: 'm1', accountId: scope.accountId }).access })]);
    const { hostAccountOrigin: _origin, accountActionDeclaration: _declaration, ...offered }
      = installed.projection.actionsById[`${DESIGN_PLUGIN_ID}/${localId}`]!;
    const offer = buildDeferredDaemonProjectionSections({ protocolVersion: 1, projectionDigest: 'a'.repeat(64), projection: {
      v: 2, generation: 1, installedPackagesById: {}, agentsById: {}, resourcesById: {}, settingsById: {}, familiesById: {}, diagnostics: [],
      actionsById: { [`${DESIGN_PLUGIN_ID}/${localId}`]: PluginProjectedActionV2Schema.parse(offered) },
    } });
    const callMachine = machineTransport.machineRpcWithServerScope;
    const offers = vi.spyOn(machineTransport, 'machineRpcWithServerScope').mockImplementation(async request => {
      if (request.method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return callMachine(request);
      const read = (request.payload as { sectionRead?: Readonly<{ digest: string; offset: number; includeDigests?: readonly string[] }> }).sectionRead;
      return (read ? offer.read(read.digest, read.offset, read.includeDigests) : offer.manifest) as never;
    });
    // The signed Machine transport is the boundary: what the App sends there is admitted by the real executor.
    const requesters: unknown[] = [];
    const machine = vi.spyOn(external, 'executeOriginalAccountMachineAction').mockImplementation(async request => {
      const { invocation, machineId } = request;
      if (!invocation) throw new Error('Expected the requester invocation');
      const executor = createActionExecutorWithEmptyAutomationPort({
        listContributedActionDefinitions: () => [{
          kindVersion: 1, inputHints: null, id: `${DESIGN_PLUGIN_ID}/actions/${localId}`, title: 'Start', description: 'Start',
          safety: 'safe', sideEffectClass: 'write', placements: [], slash: null, bindings: null, examples: null,
          surfaces: { ui: true, voice: false, agent: false, mcp: false, cli: false, rpc: false, api: false, plugin: true },
          ...(!beforeFirstMessage ? { sessionTarget: { field: 'sessionId', cardinality: 'one' } as const } : {}),
          inputSchema: { type: 'object' },
        }],
        resolveSessionReference: async ({ sessionId }) => sessionId
          ? { kind: 'unique', address: { serverId: scope.serverId, sessionId } } : { kind: 'none' },
        sessionRead: async ({ sessionIds }) => createSessionMembershipReadFixture(sessionIds, sessionIds),
        invokeContributedAction: async ({ input, context }) => {
          requesters.push(context.actionRequestAttributionV1?.requester);
          effects.push({ action: input });
          return { ok: true, result: null };
        },
      });
      return await executor.execute(ActionIdSchema.parse(request.actionId), request.input, {
        surface: invocation.surface, authority: invocation.authority, actionCaller: invocation.caller,
        presentUserConfirmation: invocation.presentUserConfirmation,
        ...(invocation.mountedHostedUiAction ? { mountedHostedUiAction: true } : {}),
        serverId: scope.serverId, serverIdentityId: scope.serverId, runtimeAccountId: scope.accountId, actionRequestId: request.requestId,
        externalActionExecutionAuthorization: { v: 1, token: 'verified-home-receipt', binding: {
          actionId: request.actionId, requestId: request.requestId, accountId: scope.accountId, custodianAccountId: scope.accountId,
          authentication: { kind: 'account', tokenEpoch: 1 }, serverIdentityId: scope.serverId, machineId, installationId: 'installed',
          accountEncryptionMode: 'plain', admittedMachineRole: 'manage', requestEnvelopeDigest: 'a'.repeat(43),
          target: { kind: 'machine', machineId },
        } },
      });
    });
    let unmountHook: (() => Promise<void>) | undefined;
    try {
      const open = createPluginOpenNewSessionHandler({ contributionLocalId: 'design-studio',
        pluginId: ownAction ? DESIGN_PLUGIN_ID : 'com.acme.other',
        accountLifetime, isCurrent: accountLifetime.isCurrent,
        executeSelectedOperation: async () => { throw new Error('No workspace preparation is requested'); } });
      newSessionPush.mockClear();
      expect(await open({ placement: { kind: 'exactTarget', serverId: scope.serverId, machineId: 'm1', directory: '/tmp' },
        postCreateAction: beforeFirstMessage ? {
          action: { pluginId: DESIGN_PLUGIN_ID, localId }, sessionIdPath: 'update.sessionId',
          beforeFirstMessage: true, firstInputIdPath: 'update.inputId',
          input: { designArtifactRef: { kind: 'artifact', serverId: scope.serverId, artifactId: 'design' },
            number: 1, update: { kind: 'change', observationId: 'gap' } },
        } : { action: { pluginId: DESIGN_PLUGIN_ID, localId }, sessionIdPath: 'sessionId',
          input: designPanelStartInput({ brief: 'A bolder hero', ref: { serverId: scope.serverId, artifactId: 'design' },
            revision: { headerVersion: 1, bodyVersion: 4 }, frame: { frameId: 'home', frameRevision: 1 },
            engines: ['agent:happier.agent.claude/claude'] }) } })).toBeNull();
      const route = newSessionPush.mock.calls[0]?.[0] as { params: { draftId: string } };
      const hook = await renderHook(() => useCreateNewSession(buildCreateSessionHookParams({ draftId: route.params.draftId,
        draftScope: scope, targetServerId: scope.serverId, selectedMachineId: 'm1', selectedPath: '/tmp',
        ...(beforeFirstMessage ? { promptStore: createNewSessionPromptStore('Leave everything else as it is.') } : {}),
      }) as never));
      unmountHook = () => hook.unmount();
      // Send was the person's yes for the plugin's own Action. Another plugin's Action still asks them.
      designPanelReview.pendingTitle = ownAction ? undefined : reviewTitle;
      await act(async () => { await hook.getCurrent().handleCreateSession(); });
      expect(designPanelReview.pendingTitle).toBeUndefined();
      if (beforeFirstMessage) {
        // Built is a global Account Action, so check the signed caller at the Machine boundary.
        expect(machine).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
          account: expect.objectContaining({ accountLifetime: expect.objectContaining({ scope }) }),
          invocation: expect.objectContaining({ authority: 'present_user', caller: { kind: 'host' } }),
        }));
        expect(sessionSpawnNewRpcSpy).toHaveBeenCalledOnce();
        expect(sessionSpawnNewRpcSpy.mock.calls[0]?.[0].initialInput).toBeUndefined();
        expect(effects).toMatchObject([
          { action: { update: { kind: 'change', observationId: 'gap', sessionId: 'sess_new', inputId: expect.any(String) } } },
          { send: { localId: expect.any(String),
            content: { t: 'plain', v: { content: { text: 'Leave everything else as it is.' } } },
          } },
        ]);
        expect(effects[0]).toMatchObject({
          action: { update: { inputId: (effects[1] as { send: { localId: string } }).send.localId } },
        });
      } else {
        expect(requesters, JSON.stringify(modalAlertSpy.mock.calls)).toEqual([
          ownAction ? { serverId: scope.serverId, accountId: scope.accountId } : undefined,
        ]);
      }
    } finally {
      designPanelReview.pendingTitle = undefined;
      await unmountHook?.();
      machine.mockRestore();
      offers.mockRestore();
      await installed.dispose();
    }
  });

  it.each([
    ...(['Add instructions', 'saved composer', 'unsettled fallback', 'settled fallback'] as const).flatMap(entry => [
      { entry, competingTake: false }, { entry, competingTake: true },
    ]),
    { entry: 'Only link it', competingTake: false },
    { entry: 'Ask', competingTake: false },
    { entry: 'Investigate', competingTake: false },
  ])('sends an outside entry from the authored composer ($entry, competing Take $competingTake)', async ({ entry, competingTake }) => {
    const { useCreateNewSession, sessionSpawnNewRpcSpy, seedOwnedSession } = await setupHarness({ taskPendingInput: true });
    await installFirstTurnComposerAdmissionBoundary();
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
    const { createPluginOpenNewSessionHandler } = await import('@/components/plugins/surfaces/pluginOpenNewSessionHostApi');
    const { readNewSessionDraftFromRepository } = await import('../../composer/newSessionDraftRepositoryAdapter');
    const { TRIAGE_PLUGIN } = await import('../../../../../../../packages/plugins/triage/src/definition');
    const { createTriageEntrySessionStartController } = await import('../../../../../../../packages/plugins/triage/src/sessions/entrySessionStartController');
    const { applyTriageActionLaunchModeV1, TRIAGE_DEFAULT_ACTIONS_V1 } =
      await import('../../../../../../../packages/plugins/triage/src/settings/actions');
    const { TRIAGE_DEFAULT_FIX_ACTION_ID_V1, TRIAGE_DEFAULT_INVESTIGATE_ACTION_ID_V1 } = await import('@happier-dev/triage-protocol/v1');
    const { TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1, TriageLinkEntryToSessionActionResultV1Schema } =
      await import('../../../../../../../packages/plugins/triage/src/actions/sessionLinksProtocol');
    const { createTestkitCorpusCollections } = await import('../../../../../../../packages/plugins/triage/src/corpus/testkit/corpusCollections.test-support');
    const { testkitEntryRef, testkitLocator, testkitSnapshot, testkitViewer } =
      await import('../../../../../../../packages/plugins/triage/src/corpus/testkit/observations.test-support');
    const { testkitConfiguredInstance, testkitReadOnlySourceSnapshot, TESTKIT_LINK_DISPLAY, TESTKIT_SPAWN_REQUEST } =
      await import('../../../../../../../packages/plugins/triage/src/sessions/testkit/entrySessionTestkit.test-support');
    const { CORPUS_SOURCE_INSTANCES_COLLECTION_ID, CORPUS_SOURCE_INSTANCE_LIFECYCLE, CORPUS_SESSION_LINKS_COLLECTION_ID,
      CORPUS_SESSION_LINKS_INDEX_ID, CORPUS_USER_MARKS_COLLECTION_ID } =
      await import('../../../../../../../packages/plugins/triage/src/corpus/collections/ids');
    const { toCorpusStoredValue } = await import('../../../../../../../packages/plugins/triage/src/corpus/collections/rowCodec');
    const { executeInternalTaskAction } = await import('@happier-dev/protocol/todos/todoActionOperationsV1');

    const accountLifetime = captureActiveServerAccountScopeLifetime();
    if (!accountLifetime) throw new Error('Expected creator Account custody');
    const { scope } = accountLifetime;
    const { manifest } = TRIAGE_PLUGIN;
    const { collections, control } = createTestkitCorpusCollections();
    const isTaking = entry !== 'Only link it' && entry !== 'Ask' && entry !== 'Investigate';
    const entryRef = testkitEntryRef({ kindId: entry === 'Investigate' ? 'error' : 'issue' });
    const selected = testkitConfiguredInstance({ accountId: 'other-tracker-account' });
    const sourceInstance = { ...selected.instance, sourceInstanceId: '22222222-2222-4222-8222-222222222222' };
    for (const [instanceTag, configured] of [
      ['a'.repeat(43), testkitConfiguredInstance()],
      ['b'.repeat(43), { ...selected, instance: sourceInstance, localInstanceKey: 'example/other-repository' }],
    ] as const) {
      control.sourceInstances.seed(toCorpusStoredValue({
        instanceTag, configured, lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active, configuredAtMs: 1,
        sourceQualifiedId: entryRef.source.pluginId + '/' + entryRef.source.localId,
      }));
    }

    type Row = import('@happier-dev/protocol/todos/todoActionOperationsV1').AccountJsonKvRow;
    const rows = new Map<string, Row>();
    const port = {
      read: async (key: string) => rows.get(key) ?? { value: null, version: -1 },
      list: async (prefix: string) => [...rows.values()].filter(row => row.key.startsWith(prefix)),
      mutate: async (updates: readonly Row[]) => {
        const errors = updates.flatMap(row => {
          const prior = rows.get(row.key) ?? { key: row.key, value: null, version: -1 };
          return prior.version === row.version ? [] : [prior];
        });
        if (errors.length) return { success: false as const, errors };
        const results = updates.map(row => ({ ...row, version: row.version + 1 }));
        for (const row of results) rows.set(row.key, row);
        return { success: true as const, results };
      },
    };
    const taskRows = () => [...rows.values()].filter(row => row.key !== 'todo.index');
    let nextTaskId = 0;
    const createTask = (input: unknown) => executeInternalTaskAction({
      actionId: 'tasks.internal.create', input, scope, port, requireCurrent() {}, createId: () => 'outside-task-' + ++nextTaskId,
    });
    const sourceReads: unknown[] = [];
    const admittedMessages: unknown[] = [];
    taskPendingWrite.handle = body => { admittedMessages.push({ body, tasks: taskRows() }); };
    const installed = await installPortableAccountPluginReleaseForTest({
      manifest,
      accountLifetime,
      publishProjection: true,
      activate(api) {
        return TRIAGE_PLUGIN.activateAccount({ ...api, actions: {
          register(id, handler, options) {
            if (id !== TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1) {
              api.actions.register(id, handler, options);
              return;
            }
            api.actions.register(id, (value, context) => {
              // Supply the Account database and external tracker at their service ports.
              const collection = ((definition: { id: string }) => {
                if (definition.id === CORPUS_SOURCE_INSTANCES_COLLECTION_ID) return collections.sourceInstances;
                if (definition.id === CORPUS_SESSION_LINKS_COLLECTION_ID) return collections.sessionLinks;
                if (definition.id === CORPUS_USER_MARKS_COLLECTION_ID) return collections.userMarks;
                throw new Error('Unexpected Collection ' + definition.id);
              }) as typeof context.services.storage.account.collection;
              const execute = (async (actionId: string, input: unknown, ...args: unknown[]) => {
                if (actionId === 'tasks.internal.create') return createTask(input);
                return Reflect.apply(context.services.actions.execute, context.services.actions, [actionId, input, ...args]);
              }) as typeof context.services.actions.execute;
              const executeAdmittedTargetedOperation = (async (operation: unknown, input: { instance: unknown; localRef: unknown }) => {
                expect(operation).toBe('get-issue');
                sourceReads.push(input.instance);
                return { kind: 'present', localRef: input.localRef,
                  locator: testkitLocator(), snapshot: testkitSnapshot(), viewer: testkitViewer() };
              }) as typeof context.services.actions.executeAdmittedTargetedOperation;
              return handler(value, { ...context, services: { ...context.services,
                actions: { ...context.services.actions, execute, executeAdmittedTargetedOperation },
                storage: { account: { ...context.services.storage.account, collection } },
                targetedContributions: { observeForSelf<TContribution>() {
                  const contributions: readonly unknown[] = testkitReadOnlySourceSnapshot().contributions.map(source => ({
                    ...source, operations: { ...source.operations, get: 'get-issue' },
                    descriptor: { ...source.descriptor, kinds: [
                      ...source.descriptor.kinds.map(kind => kind.workflowSubject === 'issue' ? { ...kind, task: true } : kind),
                      { id: 'error', workflowSubject: 'errorIssue', displayName: 'Error' },
                    ] },
                  }));
                  return {
                    readCurrent: async () => ({ occurrenceId: 'triage-release',
                      sourceCustody: { kind: 'development' as const, registeredRootId: 'triage-root' },
                      contributions: contributions as readonly TContribution[] }),
                    dispose() {},
                  };
                } },
              } });
            }, options);
          },
        } });
      },
    });

    nativeTriageActionHost.enabled = true;
    const openNewSession = createPluginOpenNewSessionHandler({
      pluginId: manifest.id, contributionLocalId: TRIAGE_APP_PAGE_LOCAL_ID_V1,
      accountLifetime, isCurrent: accountLifetime.isCurrent,
      executeSelectedOperation: async () => { throw new Error('Unexpected workspace preparation'); },
    });
    const starts: unknown[] = [];
    const controller = createTriageEntrySessionStartController({
      version: () => ({ methods: ['openNewSession'] }),
      openNewSession,
      async executeAction(_action: unknown, input: unknown) {
        if (typeof _action === 'string' && _action === 'projects.list') return { items: [], truncated: false };
        if (entry !== 'settled fallback') throw new Error('Unexpected one-click start');
        starts.push(input);
        return { v: 1, type: 'creationFailed', failureCode: 'machine_target_not_current' };
      },
    } as unknown as import('../../../../../../../packages/plugins/triage/src/sessions/entrySessionStartController').TriageStartHostV1);
    try {
      if (entry === 'Only link it') {
        const { PluginHostApiProvider } = await import('@happier-dev/plugin-ui/advanced');
        const { createSurfaceContextFixture } = await import('@happier-dev/plugin-sdk/testing');
        const { createCanonicalPluginReactNativeHostApiAdapter } = await import('@/components/plugins/reactNative/hostApi');
        const { PluginUiExecuteActionRequestV1Schema } = await import('@happier-dev/protocol/plugins/ui');
        const { useTriageLinkEntryOnly } = await import('../../../../../../../packages/plugins/triage/src/ui/detail/useLinkEntryOnly');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { createPluginActionCallerContext } = await import('@/components/plugins/surfaces/pluginActionCallerContext');
        const { ACTION_INVOKE_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
        const sessionId = 'existing-session';
        seedOwnedSession(sessionId);
        const executor = createDefaultActionExecutor();
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
          surface: createSurfaceContextFixture({
            mount: { kind: 'destination', destination: { pluginId: manifest.id, localId: TRIAGE_APP_PAGE_LOCAL_ID_V1 }, container: 'appPage' },
            target: { kind: 'app' },
          }),
          requestSurface: {
            pluginId: manifest.id, contributionId: TRIAGE_APP_PAGE_LOCAL_ID_V1, surfaceId: 'triage-link-only',
            placement: 'appSurface', platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [],
          },
          installedMethods: ['selectActionInput', 'executeAction'],
          async handleRequest(request, options) {
            if (request.method === 'selectActionInput') {
              return { kind: 'sessionAddress', session: { serverId: scope.serverId, sessionId } };
            }
            if (request.method !== 'executeAction') throw new Error(`Unexpected host method: ${request.method}`);
            const { action: localId, input } = PluginUiExecuteActionRequestV1Schema.parse(request.payload);
            if (localId !== TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1) throw new Error('Expected the link-only Action');
            const result = await executor.execute(ACTION_INVOKE_ACTION_ID_V1, { action: { pluginId: manifest.id, localId }, input }, {
              ...createPluginActionCallerContext({ pluginId: manifest.id, contributionLocalId: TRIAGE_APP_PAGE_LOCAL_ID_V1 }),
              surface: 'ui', serverId: scope.serverId, runtimeAccountId: scope.accountId, signal: options?.signal,
            });
            if (!result.ok) throw new Error(result.errorCode ?? result.error);
            return TriageLinkEntryToSessionActionResultV1Schema.parse(result.result);
          },
        });
        onTestFinished(() => adapter.dispose());
        const link = await renderHook(() => useTriageLinkEntryOnly({
          entry: { entryRef, sourceInstanceId: sourceInstance.sourceInstanceId },
          display: TESTKIT_LINK_DISPLAY, onLinked() {},
        }), { wrapper: ({ children }: React.PropsWithChildren) => React.createElement(PluginHostApiProvider, { hostApi: adapter.api, children }) });
        try {
          act(() => link.getCurrent().link());
          await vi.waitFor(() => expect(link.getCurrent().outcome).toEqual({ status: 'linked', sessionId }));
          const links = await collections.sessionLinks.query({
            index: CORPUS_SESSION_LINKS_INDEX_ID.bySession, prefix: [sessionId], order: 'asc',
          });
          expect(links.rows).toHaveLength(1);
          expect(rows.size).toBe(0);
          expect(sessionSpawnNewRpcSpy).not.toHaveBeenCalled();
          expect(admittedMessages).toEqual([]);
          return;
        } finally {
          await link.unmount();
        }
      }
      const actionId = entry === 'Ask' ? 'ask' : entry === 'Investigate' ? TRIAGE_DEFAULT_INVESTIGATE_ACTION_ID_V1 : TRIAGE_DEFAULT_FIX_ACTION_ID_V1;
      const defaultAction = TRIAGE_DEFAULT_ACTIONS_V1.find(action => action.actionId === actionId)!;
      const startFix = applyTriageActionLaunchModeV1(defaultAction, 'start')!;
      const action = entry === 'Add instructions' ? applyTriageActionLaunchModeV1(startFix, 'review')!
        : entry.endsWith('fallback') ? startFix : defaultAction;
      newSessionPush.mockClear();
      controller.getSnapshot().start({
        action, entryRef, sourceInstance,
        workflowSubject: entry === 'Investigate' ? 'errorIssue' : 'issue',
        presentation: { label: 'The issue' }, display: { ...TESTKIT_LINK_DISPLAY, title: 'The issue' },
        resolvedReferences: { status: 'resolved' },
        ...(isTaking ? { fixButton: 'button' as const } : {}),
        ...(entry === 'Add instructions' ? { savedAction: startFix, launchMode: 'review' as const,
          pageOwned: { title: 'Fix #17' } } : {}),
        ...(entry === 'settled fallback' ? { settlement: { ...TESTKIT_SPAWN_REQUEST,
          executionTarget: { serverId: scope.serverId, machineId: 'm1' },
          directory: { kind: 'path', path: '/tmp' },
        } } : {}),
      });
      const { phase } = await controller.waitForSettled();
      expect(starts).toHaveLength(entry === 'settled fallback' ? 1 : 0);
      if (starts.length) expect(starts[0]).toMatchObject({ take: { kind: 'outside' }, sourceInstanceId: sourceInstance.sourceInstanceId });
      expect(newSessionPush.mock.calls[0]?.[0], JSON.stringify(phase)).toMatchObject({
        pathname: '/new', params: { draftId: expect.any(String), draftAccountId: scope.accountId },
      });
      const { params: { draftId } } = newSessionPush.mock.calls[0][0] as { params: { draftId: string } };
      const address = { scope, draftId };
      const draft = readNewSessionDraftFromRepository(address);
      expect(draft?.postCreateAction).toMatchObject({ intent: { input: { entryRef, sourceInstanceId: sourceInstance.sourceInstanceId } } });
      expect(rows.size).toBe(0);
      expect(sessionSpawnNewRpcSpy).not.toHaveBeenCalled();
      expect(admittedMessages).toEqual([]);

      const winner = { sessionId: 'winning-session' };
      if (competingTake) {
        await expect(createTask({ fields: { title: 'The issue', about: entryRef },
          claim: { kind: 'take', attemptBinding: winner, takeKey: 'competing-press' },
        })).resolves.toMatchObject({ status: 'applied', todo: { attemptBinding: winner } });
      }
      const previousTasks = taskRows();
      const editedText = 'Check the cache and add a regression case.';
      const promptStore = createNewSessionPromptStore(draft?.input ?? '');
      const router = { push: vi.fn(), replace: vi.fn() };
      const hook = await renderHook(() => useCreateNewSession(buildCreateSessionHookParams({
        draftId, draftScope: scope, targetServerId: scope.serverId, router, promptStore,
      }) as never));
      const { useNewSessionComposerDocument } = await import('./screenModel/useNewSessionComposerDocument');
      const { ingestPluginManifestV2 } = await import('@happier-dev/protocol/plugins/manifest/ingest');
      const { compilePluginJsonSchema } = await import('@happier-dev/protocol/plugins/actions/json-schema-validation');
      const parsed = ingestPluginManifestV2(manifest);
      if (!parsed.ok) throw new Error('Expected the Triage manifest');
      const attachmentCatalog = Object.fromEntries(parsed.manifest.contributes.composerAttachments.map(definition => {
        const id = manifest.id + '/' + definition.id;
        return [id, { id, pluginId: manifest.id, identity: { pluginId: manifest.id, localId: definition.id },
          occurrenceId: 'triage-release', definition, valueValidator: compilePluginJsonSchema(definition.valueSchema) }];
      }));
      const persistedAttachments = [] as const;
      const composer = await renderHook(() => useNewSessionComposerDocument({
        draftId, draftScope: scope, promptStore, scopeKey: draftId, persistedAttachments,
        persistedAttachmentSeeds: draft?.composerAttachmentSeeds,
        composerAttachmentEntriesById: attachmentCatalog,
        canSubmitRef: React.useRef(true), isSubmitting: false,
      }));
      try {
        act(() => { promptStore.setPrompt(editedText); });
        const snapshot = composer.getCurrent().captureSubmissionSnapshot();
        expect(snapshot).toMatchObject({ text: editedText });
        await act(async () => { await hook.getCurrent().handleCreateSession({
          afterSend: 'open', inputTextOverride: snapshot!.text,
        }); });
        expect(sessionSpawnNewRpcSpy, JSON.stringify(modalAlertSpy.mock.calls)).toHaveBeenCalledTimes(1);
        const [spawn] = sessionSpawnNewRpcSpy.mock.calls[0];
        const links = await collections.sessionLinks.query({
          index: CORPUS_SESSION_LINKS_INDEX_ID.bySession, prefix: ['sess_new'], order: 'asc',
        });
        expect(links.rows).toHaveLength(1);
        if (!isTaking) {
          expect(spawn.initialInput).toMatchObject({ text: editedText });
          expect(rows.size).toBe(0);
          expect(admittedMessages).toEqual([]);
          return;
        }

        expect(spawn.initialInput).toBeUndefined();
        expect(sourceReads).toEqual([expect.objectContaining({ instance: sourceInstance, binding: selected.binding })]);
        if (competingTake) {
          expect(taskRows()).toEqual(previousTasks);
          expect(admittedMessages).toEqual([]);
          expect(composer.getCurrent().captureSubmissionSnapshot()?.text).toBe(editedText);
          expect(readNewSessionDraftFromRepository(address)).toMatchObject({ input: editedText, postCreateAction: draft?.postCreateAction });
          expect(router.replace).not.toHaveBeenCalled();
          hook.getCurrent().startFailureLine?.secondaryAction?.onPress();
          expect(modalAlertSpy.mock.lastCall?.join(' ')).toContain('task_claimed');
          return;
        }
        expect(taskRows()).toHaveLength(1);
        expect(admittedMessages).toEqual([{
          body: expect.objectContaining({ content: { t: 'plain', v: expect.objectContaining({
            content: expect.objectContaining({ text: editedText }),
            meta: expect.objectContaining({
              [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: expect.objectContaining({
                composerAttachments: [expect.objectContaining({
                  attachment: TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1,
                  value: expect.objectContaining({ entryRef: expect.objectContaining({ entryId: 'outside-task-1' }) }),
                })],
              }),
            }),
          }) } }),
          tasks: [expect.objectContaining({ value: expect.objectContaining({
            about: entryRef, attemptBinding: { sessionId: 'sess_new' },
          }) })],
        }]);
      } finally {
        await composer.unmount();
        await hook.unmount();
      }
    } finally {
      nativeTriageActionHost.enabled = false;
      controller.dispose();
      await installed.dispose();
    }
  });

  it.each([
    'agent', 'linked', 'refused', 'confirmation', 'account-mismatch',
    'docked-fix-start', 'docked-add-instructions', 'docked-outside-issue', 'docked-outside-issue-source-refused', 'docked-investigate', 'docked-refused', 'docked-plain',
    'docked-fix-review', 'docked-add-instructions-review', 'docked-walkthrough',
    'docked-task', 'docked-task-base-unavailable', 'docked-task-ref-unavailable', 'docked-task-deferred-input-refused', 'docked-task-file-input-refused', 'docked-task-home-input-rejected',
    'docked-task-home-release-refused', 'docked-task-home-input-unknown', 'docked-task-conflict', 'docked-task-claimed', 'docked-task-claimed-handoff', 'docked-task-hold', 'docked-task-lost-reply', 'docked-task-early-change',
    'docked-task-early-claimed', 'docked-task-early-waiting', 'docked-task-early-review', 'docked-task-early-finished',
  ] as const)('settles a New Session draft with an ordinary Triage Action (%s)', async scenario => {
    const docked = scenario.startsWith('docked-');
    const task = scenario.startsWith('docked-task');
    const missingTaskBase = scenario === 'docked-task-base-unavailable';
    const missingMachineRef = scenario === 'docked-task-ref-unavailable';
    const sourceRefused = scenario === 'docked-outside-issue-source-refused';
    const outsideIssue = scenario === 'docked-outside-issue' || sourceRefused;
    const issueMachineId = outsideIssue ? 'issue-session-machine' : undefined;
    const composerMachineId = issueMachineId ?? 'm1';
    const homeId = scenario.startsWith('docked-task-home-') ? 'srv_composer_task' : undefined;
    const unknownHomeInput = scenario === 'docked-task-home-input-unknown';
    const refusedHomeRelease = scenario === 'docked-task-home-release-refused';
    const { useCreateNewSession, sessionSpawnNewRpcSpy, actionOperationGetRpcSpy, seedOwnedSession, seedTemporaryDestination } =
      await setupHarness(task || outsideIssue ? { taskPendingInput: true, taskHomeId: homeId, issueMachineId } : undefined);
    if (outsideIssue) await installFirstTurnComposerAdmissionBoundary();
    const handoff = scenario === 'docked-task-claimed-handoff' ? {
      reachedTake: createDeferred<void>(), finishTake: createDeferred<void>(),
    } : undefined;
    const fileInputRefused = scenario === 'docked-task-file-input-refused';
    const deferredInputRefused = scenario === 'docked-task-deferred-input-refused' || fileInputRefused;
    const competingTake = scenario === 'docked-task-conflict';
    const earlyTakeRefusal = scenario.startsWith('docked-task-early-');
    const earlyTakeWords: Readonly<Partial<Record<typeof scenario, string>>> = {
      'docked-task-early-change': 'This task changed meanwhile. Nothing was sent. Look at it, then try again.',
      'docked-task-early-claimed': 'Someone else took this task first. Nothing was sent.',
      'docked-task-early-waiting': 'This task still waits for another one. Nothing was sent.',
      'docked-task-early-review': 'Ready for review',
      'docked-task-early-finished': 'Done',
    };
    const alreadyClaimed = scenario === 'docked-task-claimed' || handoff !== undefined;
    const takeRefusal = alreadyClaimed ? 'task_claimed' : competingTake ? 'task_version_conflict'
      : scenario === 'docked-task-hold' ? 'on_hold' : undefined;
    const takeReasons = {
      task_claimed: 'Someone else took this task first. Nothing was sent.',
      task_version_conflict: 'This task changed meanwhile. Nothing was sent. Look at it, then try again.',
      on_hold: 'New work is paused on this task. Nothing was sent.',
    };
    const refusalLine = takeRefusal && takeReasons[takeRefusal];
    const editedRequest = outsideIssue ? 'Fix issue 36 and explain the regression' : 'The edited Task request';
    const refused = scenario === 'refused' || scenario === 'docked-refused';
    const plain = scenario === 'docked-plain';
    const startsAnother = scenario === 'docked-add-instructions' || scenario === 'docked-add-instructions-review';
    const reviewCopy = scenario === 'docked-fix-review'
      ? { title: 'Direct fix', body: 'Start a new Session' }
      : scenario === 'docked-add-instructions-review'
        ? { title: 'Add instructions', body: 'Create a Session for Direct fix with the instructions from this draft.' }
        : undefined;
    const linksEntry = scenario === 'agent' || scenario === 'linked'
      || scenario === 'docked-fix-start' || scenario === 'docked-add-instructions' || scenario === 'docked-investigate'
      || scenario === 'docked-walkthrough' || outsideIssue;
    const comparison = { kind: 'pullRequest', locator: { providerId: 'forge', repository: 'example/repository',
      number: 17, baseOid: 'a'.repeat(40), headOid: 'b'.repeat(40) } } as const;
    const { seedAndOpenNewSession } = await import('../newSessionSeedComposer');
    const { readNewSessionDraftFromRepository } = await import('../../composer/newSessionDraftRepositoryAdapter');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
    const { TRIAGE_PLUGIN } = await import('../../../../../../../packages/plugins/triage/src/definition');
    const { requestTriageNewSessionAuthoringV1 } = await import('../../../../../../../packages/plugins/triage/src/sessions/newSessionAuthoring');
    const { TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1, TriageLinkEntryToSessionInputV1Schema } =
      await import('../../../../../../../packages/plugins/triage/src/actions/sessionLinksProtocol');
    const { createTestkitCorpusCollections } = await import('../../../../../../../packages/plugins/triage/src/corpus/testkit/corpusCollections.test-support');
    const { testkitEntryRef, testkitObservation } = await import('../../../../../../../packages/plugins/triage/src/corpus/testkit/observations.test-support');
    const { TRIAGE_RUN_CONFIGURED_ACTION_LOCAL_ID_V1: configuredActionId } =
      await import('../../../../../../../packages/plugins/triage/src/actions/configuredActionRunProtocol');
    const { TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1: entryDetailId } =
      await import('../../../../../../../packages/plugins/triage/src/actions/entryDetailProtocol');
    const { TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1: reobserveId } =
      await import('../../../../../../../packages/plugins/triage/src/actions/reobserveEntryProtocol');
    const { TRIAGE_READ_ACTIONS_ACTION_LOCAL_ID_V1: readActionsId } =
      await import('../../../../../../../packages/plugins/triage/src/actions/actionsCatalogProtocol');
    const { testkitConfiguredInstance, testkitReadOnlySourceSnapshot, TESTKIT_LINK_DISPLAY } =
      await import('../../../../../../../packages/plugins/triage/src/sessions/testkit/entrySessionTestkit.test-support');
    const { TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1 } =
      await import('../../../../../../../packages/plugins/triage/src/targetedContributions');
    const { CORPUS_SOURCE_INSTANCES_COLLECTION_ID, CORPUS_SOURCE_INSTANCE_LIFECYCLE,
      CORPUS_SESSION_LINKS_COLLECTION_ID, CORPUS_SESSION_LINKS_INDEX_ID, CORPUS_USER_MARKS_COLLECTION_ID } =
      await import('../../../../../../../packages/plugins/triage/src/corpus/collections/ids');
    const { toCorpusStoredValue } = await import('../../../../../../../packages/plugins/triage/src/corpus/collections/rowCodec');

    const actionId = TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1;
    const manifest = TRIAGE_PLUGIN.manifest;
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    if (!accountLifetime) throw new Error('Expected creator Account custody');
    const scope = accountLifetime.scope;
    const draftScope = scenario === 'account-mismatch' ? await seedTemporaryDestination('unused-session') : scope;
    let draftId = '00000000-0000-4000-8000-000000000058';
    const { collections, control } = createTestkitCorpusCollections();
    const github = outsideIssue ? await import('../../../../../../../packages/plugins/scm-github/src/manifest') : undefined;
    const githubSource = github ? { pluginId: github.PLUGIN_MANIFEST.id, localId: 'github-forge' } : undefined;
    const entryRef = githubSource ? testkitEntryRef({ source: githubSource, kindId: 'issue', collisionScope: 'github:42', entryId: '36' })
      : task ? { source: { pluginId: 'happier.triage', localId: 'internal' },
      kindId: 'task', collisionScope: 'personal', entryId: 'task-1' }
      : scenario === 'agent' ? testkitEntryRef({ kindId: 'issue' }) : testkitEntryRef();
    const { executeInternalTaskAction } = await import('@happier-dev/protocol/todos/todoActionOperationsV1');
    const taskRows = new Map<string, { key: string; version: number; value: unknown }>([
      ['todo.task-1', { key: 'todo.task-1', version: earlyTakeRefusal ? 5 : 4, value: {
        id: 'task-1', title: scenario === 'docked-task-early-change' ? 'Renamed Task' : 'The Task',
        done: false, state: 'started', createdAt: 1, updatedAt: 1,
        ...(!alreadyClaimed && (!earlyTakeRefusal || scenario === 'docked-task-early-change' || scenario === 'docked-task-early-claimed') ? { attemptBinding: { sessionId: 'earlier-session' }, assignee: { kind: 'session', sessionId: 'earlier-session' } } : {}),
        ...(alreadyClaimed ? { state: 'unstarted' } : {}),
        ...(scenario === 'docked-task-early-waiting' ? { state: 'unstarted', blockedBy: ['predecessor'] } : {}),
        ...(scenario === 'docked-task-early-review' ? { state: 'ready_for_review' } : {}),
        ...(scenario === 'docked-task-early-finished' ? { state: 'completed', done: true } : {}),
        ...(missingTaskBase || missingMachineRef
          ? { blockedBy: ['predecessor'], planWorker: { baseFromTaskId: 'predecessor' } } : {}),
      } }],
      ['todo.index', { key: 'todo.index', version: 1, value: { undoneOrder: ['task-1'], completedOrder: [] } }],
    ]);
    const admittedMessages: unknown[] = [];
    let refuseDeferredInput = deferredInputRefused;
    let readClaimedIssueTask: (() => unknown) | undefined;
    if (task || outsideIssue) taskPendingWrite.handle = body => {
      if (refuseDeferredInput) {
        refuseDeferredInput = false;
        expect(taskRows.get('todo.task-1')?.value).toMatchObject({ attemptBinding: { sessionId: 'sess_new' } });
        return Response.json({ error: 'forbidden', code: 'session_access_forbidden' }, { status: 403 });
      }
      admittedMessages.push({ body, task: outsideIssue ? readClaimedIssueTask?.() : taskRows.get('todo.task-1')?.value });
    };
    const homeStarts: string[] = [];
    let homeAuthoringDraft: ReturnType<
      typeof import('@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters').buildNewSessionAuthoringDraftFromResolvedInputs
    > | undefined;
    if (homeId) {
      const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
      const { createUiConnectedAccountCredentialPersistence } = await import('@/sync/ops/connectedAccounts/connectedAccountCredentialPersistence');
      const { prepareInstalledBrokerOAuthEntry } = await import('@/sync/ops/actions/actionAccountAutomationArming');
      const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
      const { encodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
      const { createDesktopSecureStorageBoundary } = await import('@/dev/testkit/mocks/desktopSecureStorage');
      vi.stubGlobal('__TAURI_INTERNALS__', { invoke: createDesktopSecureStorageBoundary().invoke });
      vi.stubGlobal('location', new URL('tauri://localhost/'));
      const { buildNewSessionAuthoringDraftFromResolvedInputs } = await import('@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters');
      const { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } = await import('@happier-dev/agents/agent-ids');
      const { SESSION_SPAWN_NEW_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
      const { ExternalActionRequestEnvelopeV1Schema, projectExternalActionResponseEnvelopeV1 } =
        await import('@happier-dev/protocol/actions/externalActionApi');
      const account = await captureLazyActionAccountContext(scope.serverId);
      onTestFinished(account.dispose);
      const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(22));
      const pin = { v: 1 as const, homeId, homeOrigin: 'https://server-a/', brokerId: 'private-broker', proofLifetimeMs: 55_000,
        wrappingKey: { keyId: 'test-wrap', publicKey: encodeBase64(recipient.publicKey, 'base64url') },
        callbackUrl: 'https://broker.test/v1/broker/oauth/callback',
        appCallbackUrl: 'https://app.test/oauth/connected-account/callback',
      };
      vi.stubEnv('APP_MANIFEST', JSON.stringify({ extra: { app: { happierCloudBrokerPin: pin } } }));
      const ref = { service: { pluginId: 'happier.agent.cursor', localId: 'cursor-account' }, accountId: 'cursor-profile' };
      const enrolled = await prepareInstalledBrokerOAuthEntry({
        homeId, accountId: scope.accountId, credentials: account.credentials, isCurrent: accountLifetime.isCurrent, encryptionMode: 'plain',
      }, { ...pin, authorizeOrigin: 'https://cursor.test', configurationValues: {},
        entry: { entryId: 'a57eb631-7faa-40ec-92ba-75937e0dcaef', entryVersion: 1, authenticationModeId: 'subscription',
          ref, destination: null, settings: {} },
      });
      if (!enrolled) throw new Error('Expected the Account to sign its Broker enrollment');
      onTestFinished(enrolled.close);
      const { signedEntry, entryDigest } = enrolled;
      const credential = { ref, authenticationModeId: 'subscription', revisionSemantics: 'revisioned',
        credentialRevision: 'csr_123456789ABCDEFGHJKMNPQRST', configurationRevision: null,
        metadata: { kind: 'oauth', secretLocation: 'broker' },
        content: await createUiConnectedAccountCredentialPersistence(account).content.seal('credential', undefined, {
          v: 1, signedEntry, entryDigest, completion: { accountId: 'cursor-owner', displayName: null },
        }),
      };
      homeAuthoringDraft = buildNewSessionAuthoringDraftFromResolvedInputs({
        prompt: editedRequest, directory: '', directoryKind: 'managed',
        agentTarget: { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.cursor },
        providerEnvironment: { selection: { savedEnvironmentId: 'cursor-environment' } },
        connectedServices: { v: 2, bindingsByServiceId: {
          'happier.agent.cursor/cursor-account': { source: 'connected', selection: 'profile', profileId: ref.accountId },
        } },
        transcriptStorage: 'persisted', capabilitySelection: {},
      });
      taskHomeHttp.handle = (url, init) => {
        if (url.pathname === '/v4/connect/qualified/credential') return Response.json(credential);
        if (url.pathname !== '/v1/actions/' + SESSION_SPAWN_NEW_ACTION_ID_V1 || init?.method !== 'POST') return;
        const { requestId, input, brokerPress } = ExternalActionRequestEnvelopeV1Schema.parse(JSON.parse(String(init.body)));
        expect(input).toMatchObject({ initialInput: { text: editedRequest } });
        const sessionId = brokerPress?.request.requester.sessionId;
        if (!sessionId) throw new Error('Expected signed Start to name the Session claimed by Triage');
        expect(taskRows.get('todo.task-1')?.value).toMatchObject({ attemptBinding: { sessionId } });
        seedOwnedSession(sessionId);
        homeStarts.push(sessionId);
        return Response.json(projectExternalActionResponseEnvelopeV1({
          v: 1, actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, requestId,
          execution: { ok: true, result: { type: 'success', disposition: 'created', sessionId,
            executionTarget: { kind: 'home', homeId }, organizationPlacement: { sectionId: null, tagIds: [] },
            initialInput: unknownHomeInput ? { status: 'outcomeUnknown', localId: 'home-first-input', code: 'outcome_unknown' }
              : homeStarts.length === 1 ? { status: 'rejected', code: 'session_input_muted' }
                : { status: 'accepted', localId: 'home-first-input' },
          } },
        }));
      };
    }
    if (missingTaskBase || missingMachineRef || scenario === 'docked-task-early-waiting') {
      taskRows.set('todo.predecessor', { key: 'todo.predecessor', version: 1, value: {
        id: 'predecessor', title: 'The predecessor', done: false, state: scenario === 'docked-task-early-waiting' ? 'unstarted' : 'ready_for_review', createdAt: 1, updatedAt: 1,
        ...(missingMachineRef ? { branch: 'the-returned-branch' } : {}),
      } });
    }
    if (task) {
      const { encodeBase64StoredJsonContentEnvelope } = await import('@/sync/encryption/base64StoredJsonContent');
      const homeBoundary = taskHomeHttp.handle;
      taskHomeHttp.handle = (url, init) => {
        if (url.pathname.startsWith('/v1/tasks/') && (init?.method ?? 'GET') === 'GET') {
          return Response.json({ error: 'Not found', method: 'GET', path: url.pathname }, { status: 404 });
        }
        if (url.pathname === '/v1/kv/bulk') {
          const { keys } = JSON.parse(String(init?.body)) as { keys: string[] };
          return Response.json({ values: keys.flatMap(key => {
            const row = taskRows.get(key);
            return row ? [{ ...row, value: encodeBase64StoredJsonContentEnvelope({ t: 'plain', v: row.value }) }] : [];
          }) });
        }
        return homeBoundary?.(url, init);
      };
    }
    let loseTaskReply = scenario === 'docked-task-lost-reply';
    let refusedRelease = false;
    let firstTake = true;
    const port = {
      read: async (key: string) => taskRows.get(key) ?? { value: null, version: -1 },
      list: async (prefix: string) => [...taskRows.values()].filter(row => row.key.startsWith(prefix)),
      mutate: async (rows: readonly { key: string; value: unknown; version: number }[]) => {
        const errors = rows.filter(row => (taskRows.get(row.key)?.version ?? -1) !== row.version)
          .map(row => taskRows.get(row.key)!);
        if (errors.length) return { success: false as const, errors };
        const release = rows.find(row => row.key === 'todo.task-1' && row.version === 5);
        if (refusedHomeRelease && release) {
          refusedRelease = true;
          return { success: false as const, errors: [taskRows.get(release.key)!] };
        }
        const results = rows.map(row => ({ ...row, version: row.version + 1 }));
        for (const row of results) taskRows.set(row.key, row);
        if (loseTaskReply) {
          loseTaskReply = false;
          throw new Error('Task write reply lost');
        }
        return { success: true as const, results };
      },
    };
    const configuredFixture = testkitConfiguredInstance();
    const configured = githubSource ? {
      ...configuredFixture,
      instance: { ...configuredFixture.instance, source: githubSource },
      binding: {
        source: 'native' as const,
        purpose: (await import('../../../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts')).GITHUB_CONNECTED_ACCOUNT_PURPOSE,
        service: (await import('../../../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts')).GITHUB_CONNECTED_ACCOUNT_SERVICE,
      },
      localInstanceKey: 'github.com',
      configuration: { v: 1 as const, token: (await import('../../../../../../../packages/plugins/scm-github/src/triage/configuration'))
        .encodeGithubTriageConfiguration({ v: 1, scope: { kind: 'account' } })! },
    } : configuredFixture;
    const sourceReads: string[] = [];
    const cachedSpawnPlacement: unknown[] = [];
    let onReadSessionPlacement: ((sessionId: string) => void) | undefined;
    if (github && issueMachineId) {
      const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
      await publishMachineInventoryForTest(scope, ['m1', issueMachineId].map(id => createMachineFixture({
        id, active: true, activeAt: Date.now(), access: createPlainMachineRowFixture({ id, accountId: scope.accountId }).access,
      })));
      const { createAccountKvHttpFixture } = await import('@/dev/testkit/fixtures/accountKvHttpFixture');
      const { decodeBase64StoredJsonContentEnvelope } = await import('@/sync/encryption/base64StoredJsonContent');
      const { compilePluginJsonSchema } = await import('@happier-dev/protocol/plugins/actions/json-schema-validation');
      const { encodePluginCollectionLogicalValueV1 } = await import('@happier-dev/protocol/plugins/data/collectionLogicalCodecV1');
      const {
        normalizePluginAccountCollectionContractsV1, PluginCollectionContractReadRequestV1Schema,
        PluginCollectionGetRequestV1Schema, PluginCollectionMutationRequestV1Schema, PluginCollectionQueryRequestV1Schema,
      } = await import('@happier-dev/protocol/plugins/data/collectionsV1');
      const { ingestPluginManifestV2 } = await import('@happier-dev/protocol/plugins/manifest');
      const { PluginProjectionV2Schema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
      const { DaemonPluginStructuredMessageActionExecuteRequestSchema } = await import('@happier-dev/protocol/plugins/actions/daemonInvocationV1');
      const { githubNativeActionId } = await import('../../../../../../../packages/plugins/scm-github/src/actions/actionIds');
      const { readMachineTargetForSession } = await import('@/sync/ops/sessionMachineTarget');
      const { testkitPresentOutcome } = await import('../../../../../../../packages/plugins/triage/src/corpus/testkit/observations.test-support');
      const parsed = ingestPluginManifestV2(github.PLUGIN_MANIFEST);
      if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
      const triage = ingestPluginManifestV2(manifest);
      if (!triage.ok) throw new Error(JSON.stringify(triage.diagnostics));
      const contracts = normalizePluginAccountCollectionContractsV1({
        pluginId: manifest.id, contributions: triage.manifest.contributes.accountCollections,
      });
      const sourceContract = contracts.find(contract => contract.collectionId === CORPUS_SOURCE_INSTANCES_COLLECTION_ID)!;
      const encoded = encodePluginCollectionLogicalValueV1({
        writePolicy: null, contract: sourceContract, isValidLogicalValue: compilePluginJsonSchema(sourceContract.schema),
        value: { instanceTag: 'a'.repeat(43), sourceQualifiedId: `${entryRef.source.pluginId}/${entryRef.source.localId}`,
          lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active, configuredAtMs: 1, configured },
        encryptionMode: 'plain', material: null, randomBytes: length => new Uint8Array(length),
      });
      if (encoded.status !== 'encoded') throw new Error(encoded.reason);
      const sourceRow = { rowId: encoded.rowId, content: encoded.content, projection: encoded.projection, revision: 1 };
      const kvRows = new Map<string, import('@/sync/api/account/apiKv').KvItem>();
      const kv = createAccountKvHttpFixture({ rows: kvRows });
      readClaimedIssueTask = () => [...kvRows.values()].map(({ value }) => {
        const row = decodeBase64StoredJsonContentEnvelope(value);
        return row?.t === 'plain' ? row.v : undefined;
      }).find(value => value && typeof value === 'object' && 'attemptBinding' in value);
      outsideIssueHttp.handle = async (url, init) => {
        if (url.pathname === '/v1/tasks' && init?.method === 'GET') return Response.json({ tasks: [] });
        if (!url.pathname.startsWith('/v1/plugins/data/')) return kv.handleFetch(url, init);
        const body: unknown = JSON.parse(String(init?.body));
        if (url.pathname === '/v1/plugins/data/contract') {
          const { ref } = PluginCollectionContractReadRequestV1Schema.parse(body);
          return Response.json({ access: 'writable', contract: contracts.find(contract => contract.collectionId === ref.collectionId) });
        }
        if (url.pathname === '/v1/plugins/data/query') {
          const { collectionId } = PluginCollectionQueryRequestV1Schema.parse(body);
          return Response.json({ rows: collectionId === sourceContract.collectionId ? [sourceRow] : [], changeCursor: 1 });
        }
        if (url.pathname === '/v1/plugins/data/get') {
          const { collectionId, rowId } = PluginCollectionGetRequestV1Schema.parse(body);
          return Response.json({ row: collectionId === sourceContract.collectionId && rowId === sourceRow.rowId ? sourceRow : null, absenceEpoch: 0 });
        }
        if (url.pathname === '/v1/plugins/data/mutate') {
          const { operations } = PluginCollectionMutationRequestV1Schema.parse(body);
          return Response.json({ status: 'updated', changeCursor: 2, results: operations.map(operation => ({
            rowId: operation.rowId, revision: 1, deleted: operation.kind === 'delete',
          })) });
        }
        throw new Error(`Unexpected issue fixture request ${url.pathname}`);
      };
      const sourceManifest = parsed.manifest;
      const get = sourceManifest.contributes.actions.find(action => action.id === githubNativeActionId(github.GITHUB_TRIAGE_ACTION_IDS_V1.get))!;
      const occurrenceId = 'github-source-on-issue-machine';
      const qualifiedActionId = `${sourceManifest.id}/${get.id}`;
      const sourceProjection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
        installedPackagesById: { [sourceManifest.id]: { id: sourceManifest.id, displayName: 'GitHub',
          version: sourceManifest.version, enabled: true, source: { kind: 'local', locator: '/plugins/github' }, occurrenceId } },
        actionsById: { [qualifiedActionId]: { id: get.id, pluginId: sourceManifest.id, title: get.title,
          scopes: get.scopes, surfaces: get.surfaces, execution: get.execution, dangerLevel: get.dangerLevel,
          available: true, readOnly: get.readOnly, occurrenceId } }, familiesById: {},
      });
      const { source: _source, ...localRef } = entryRef;
      sourceMachineRpc.handle = (machineId, method, input) => {
        if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
          return { protocolVersion: 1, projection: sourceProjection };
        }
        if (method === RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ) return {
          status: 'sourceDeclarations', pluginId: manifest.id, sourceDeclarations: [],
        };
        if (method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) {
          return { ok: true, inputSchema: get.inputSchema, outputSchema: get.resultSchema };
        }
        if (method !== RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) return;
        const request = DaemonPluginStructuredMessageActionExecuteRequestSchema.parse(input);
        expect(request).toMatchObject({ qualifiedActionId, machineId, input: { localRef } });
        sourceReads.push(machineId);
        if (sourceRefused) return { ok: true, result: { kind: 'unresolved', localRef,
          failure: { class: 'transient', code: 'github_server_error' } } };
        return { ok: true, result: { ...testkitPresentOutcome(), localRef } };
      };
      onTestFinished(() => { sourceMachineRpc.handle = undefined; outsideIssueHttp.handle = undefined; });
      // Inspect the App's live projection when the daemon child is selected, not its stored Home row.
      onReadSessionPlacement = sessionId => {
        cachedSpawnPlacement.push(readMachineTargetForSession({ ...scope, sessionId }));
      };
    }
    if (!refused && !outsideIssue) {
      control.sourceInstances.seed(toCorpusStoredValue({ instanceTag: 'a'.repeat(43),
        lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active, configuredAtMs: 1,
        sourceQualifiedId: entryRef.source.pluginId + '/' + entryRef.source.localId, configured }));
    }

    const invocations: unknown[] = [];
    let linkRequestId: string | undefined;
    const installed = await installPortableAccountPluginReleaseForTest({
      manifest: scenario === 'confirmation' ? {
        ...manifest,
        contributes: { ...manifest.contributes, actions: manifest.contributes?.actions?.map(action => action.id === actionId
          ? { ...action, dangerLevel: 'writesRemote' as const,
            confirmation: { title: 'Link this Triage entry?' },
            confirmationWhen: { presentUserUi: { op: 'eq' as const, path: 'sessionId', value: 'sess_new' } } }
          : action) },
      } : manifest,
      accountLifetime,
      publishProjection: true,
      additionalPlugins: github ? [{ manifest: github.PLUGIN_MANIFEST, activate: github.GITHUB_PLUGIN.activateAccount }] : undefined,
      activate(api) {
        return TRIAGE_PLUGIN.activateAccount({ ...api, actions: {
          register(id, handler, options) {
            if (scenario === 'agent' && id === configuredActionId) {
              api.actions.register(id, (value, context) => {
                const ui = context.ui;
                if (!ui) throw new Error('Expected the invoking App to provide UI authoring');
                // The source, Account catalog and project inventory are external reads.
                // Keep the configured Action, mounted openNewSession and spawn/link real.
                const executeAction = (async (reference: import('@happier-dev/plugin-sdk').PluginReference) => {
                  if (typeof reference !== 'string' && reference.localId === reobserveId) {
                    return { kind: 'observed', entryRef, observation: testkitObservation() };
                  }
                  if (typeof reference !== 'string' && reference.localId === entryDetailId) {
                    return { kind: 'read', instance: configured, linkedSessions: [] };
                  }
                  if (typeof reference !== 'string' && reference.localId === readActionsId) {
                    return { v: 1, availability: 'parsed', revision: '1', actions: [
                      { actionId: 'custom-fix', label: 'Fix', enabled: true, appliesTo: ['issue'], profileId: null,
                        workspaceMode: 'reference_only', target: { kind: 'agent', promptInvocationId: null,
                          seededFallbackInstruction: 'Fix this issue.', delivery: 'compose' } },
                    ] };
                  }
                  if (reference === 'projects.list') return { items: [], truncated: false };
                  throw new Error('Unexpected read: ' + JSON.stringify(reference));
                }) as typeof ui.executeAction;
                return handler(value, { ...context, ui: { ...ui,
                  async context() {
                    const point = TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1;
                    const target = { pluginId: manifest.id, occurrenceId: 'triage-release',
                      sourceCustody: { kind: 'development' as const, registeredRootId: 'triage-root' } };
                    return { accountScope: context.accountScope, targetedContributions: { target, points: [{
                      pointId: point.id, protocols: [{ protocol: point.protocol,
                        contributions: testkitReadOnlySourceSnapshot().contributions.map(source => ({
                          contributor: { ...source.contributor, occurrenceId: 'test-source',
                            sourceCustody: { kind: 'development' as const, registeredRootId: 'test-source-root' } },
                          protocol: point.protocol, descriptor: source.descriptor, operations: [], surfaces: [],
                        })),
                      }],
                    }] } };
                  },
                  executeAction,
                } });
              }, options);
              return;
            }
            if (id !== actionId) {
              api.actions.register(id, handler, options);
              return;
            }
            api.actions.register(id, (value, context) => {
              const input = TriageLinkEntryToSessionInputV1Schema.parse(value);
              const sessionId = 'sessionId' in input ? input.sessionId : input.claimSessionId;
              invocations.push({ sessionId, accountScope: context.accountScope });
              linkRequestId = context.requestId;
              if (outsideIssue) {
                if (!('claimSessionId' in input)) throw new Error('Expected the new Session claim');
                onReadSessionPlacement?.(input.claimSessionId);
                return handler(value, context);
              }
              // Supply the source census and Account Collections at their service boundaries.
              const collection = ((definition: { id: string }) => {
                if (definition.id === CORPUS_SOURCE_INSTANCES_COLLECTION_ID) return collections.sourceInstances;
                if (definition.id === CORPUS_SESSION_LINKS_COLLECTION_ID) return collections.sessionLinks;
                if (definition.id === CORPUS_USER_MARKS_COLLECTION_ID) return collections.userMarks;
                throw new Error('Unexpected Collection ' + definition.id);
              }) as typeof context.services.storage.account.collection;
              const execute = (async (id: string, input: unknown, ...args: unknown[]) => {
                if (id === 'tasks.internal.transition') {
                  if (handoff) {
                    handoff.reachedTake.resolve();
                    await handoff.finishTake.promise;
                  }
                  // FIRST predates the Hold writer. Exercise its typed refusal at the Account Action boundary.
                  if (scenario === 'docked-task-hold') return { status: 'refused', reason: 'on_hold' };
                  if (firstTake && (competingTake || alreadyClaimed)) {
                    firstTake = false;
                    const row = taskRows.get('todo.task-1')!;
                    taskRows.set(row.key, { ...row, version: row.version + 1,
                      value: { ...(row.value as Record<string, unknown>), ...(alreadyClaimed ? {
                        state: 'started', attemptBinding: { sessionId: 'competing-session' },
                        assignee: { kind: 'session', sessionId: 'competing-session' },
                      } : {}) },
                    });
                  }
                  return executeInternalTaskAction({ actionId: id, input, scope, port, requireCurrent: () => {},
                    createId: () => 'unused', ...(args[0] as { admittedTaskStart?: import('@happier-dev/protocol/actions/internalTaskActions').InternalTaskStartAdmissionV1 }), });
                }
                return Reflect.apply(context.services.actions.execute, context.services.actions, [id, input, ...args]);
              }) as typeof context.services.actions.execute;
              return handler(value, { ...context, services: { ...context.services, actions: task
                ? { ...context.services.actions, execute } : context.services.actions, storage: {
                account: { ...context.services.storage.account, collection },
              }, targetedContributions: { observeForSelf<TContribution>(point: import('@happier-dev/cli-common/plugins/registration/contracts').TargetedContributionPointRef<TContribution>) {
                const expected = TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1;
                if (point.targetPluginId !== expected.targetPluginId || point.id !== expected.id
                  || point.protocol.id !== expected.protocol.id || point.protocol.version !== expected.protocol.version) {
                  throw new Error('Unexpected Targeted Contribution point');
                }
                // The synthetic registry selects the concrete fixture by the point's runtime identity.
                const contributions: readonly unknown[] = testkitReadOnlySourceSnapshot().contributions;
                return {
                  readCurrent: async () => ({
                    occurrenceId: 'triage-release',
                    sourceCustody: { kind: 'development' as const, registeredRootId: 'triage-root' },
                    contributions: contributions as readonly TContribution[],
                  }),
                  dispose() {},
                };
              } } } });
            }, options);
          },
        } });
      },
    });

    try {
      // Exercise the normal desktop Account Action placement at its platform boundary.
      nativeTriageActionHost.enabled = true;
      const open = (seed: unknown) => {
        expect(seedAndOpenNewSession({ scope: draftScope, seed, pluginId: manifest.id, isCurrent: () => true,
          createDraftId: () => draftId, navigateToNewSession: () => {} }).kind).toBe('opened');
      };
      if (scenario === 'agent') {
        const callerSessionId = 'agent-session';
        seedOwnedSession(callerSessionId);
        const { createCurrentUiContributedActionRpcHandler } =
          await import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const declaration = installed.projection.actionsById[manifest.id + '/' + configuredActionId];
        if (!declaration) throw new Error('Expected the configured Triage Action in the installing Account');
        const receive = createCurrentUiContributedActionRpcHandler({
          machineId: 'm1', ...scope, readProjection: () => installed.projection,
          isCurrent: accountLifetime.isCurrent, execute: createDefaultActionExecutor().execute,
        });
        const entry = { entryRef, sourceInstanceId: configured.instance.sourceInstanceId };
        newSessionPush.mockClear();
        const opened = await receive({
          v: 1, action: { pluginId: manifest.id, localId: configuredActionId }, surface: 'agent',
          input: { v: 1, handoff: { task: 'fix', configuredActionId: 'custom-fix',
            context: { kind: 'entry', entry }, evidence: [{ kind: 'entry', entry }],
            sessionChoice: { kind: 'new' }, agentChoice: { kind: 'configured' }, delivery: 'compose' } },
          actionRequestId: 'agent-configured-triage', expectedContributorOccurrenceId: declaration.occurrenceId,
          invokingAccountAction: { accountId: scope.accountId,
            caller: { kind: 'session', sessionId: callerSessionId, starterDepth: 0, turnDepth: 0 }, callerPermissionMode: 'default' },
        });
        expect(opened, JSON.stringify(opened)).toMatchObject({
          ok: true, result: { handoff: { kind: 'composed', destination: { kind: 'newSessionDraft' } } },
        });
        const route = newSessionPush.mock.calls[0]?.[0];
        expect(route).toMatchObject({ pathname: '/new', params: { draftAccountId: scope.accountId, draftId: expect.any(String) } });
        if (!route || typeof route !== 'object' || !('params' in route) || !route.params || typeof route.params !== 'object'
            || !('draftId' in route.params) || typeof route.params.draftId !== 'string') throw new Error('Expected the authored draft route');
        draftId = route.params.draftId;
        expect(sessionSpawnNewRpcSpy).not.toHaveBeenCalled();
      } else if (plain) open({ prompt: 'Address this entry' });
      else {
        const { INTERNAL_TASK_SOURCE_INSTANCE_ID_V1 } = await import('@happier-dev/triage-protocol/v1');
        const authoring = {
          entries: takeRefusal || earlyTakeRefusal || deferredInputRefused || homeId ? [{ entryRef,
            sourceInstance: { source: entryRef.source, sourceInstanceId: INTERNAL_TASK_SOURCE_INSTANCE_ID_V1 },
            presentation: { label: 'The Task' },
          }] : [],
          linkEntry: { entryRef, display: TESTKIT_LINK_DISPLAY, ...(task ? {} : { sourceInstance: configured.instance }) },
          ...(outsideIssue ? { take: { kind: 'outside' as const, title: 'Fix GitHub issue 36' } } : {}),
          ...(task ? { take: { expectedVersion: 4,
            ...(!alreadyClaimed && (!earlyTakeRefusal || scenario === 'docked-task-early-change')
              ? { replaceAttempt: { sessionId: 'earlier-session' } } : {}) } } : {}),
          ...(scenario === 'docked-walkthrough' ? {
            comparisonDestination: { kind: 'scmReview', comparison, view: 'walkthrough' } as const,
          } : {}),
          ...(reviewCopy === undefined ? {} : {
            creationReview: reviewCopy,
            actionDefault: { pluginId: manifest.id, configuredActionId: 'custom-fix', label: 'Direct fix', launchMode: 'start' as const },
          }),
          promptText: scenario === 'docked-investigate' ? 'Investigate this entry'
            : startsAnother ? 'Add instructions for this entry' : 'Fix this entry',
          profileId: null,
          checkoutIntent: 'none' as const,
          placement: outsideIssue ? { executionTarget: { serverId: scope.serverId, machineId: 'm1' }, directory: '/tmp' } : null,
          candidates: [],
        };
        expect(await requestTriageNewSessionAuthoringV1({
          version: () => ({ methods: ['openNewSession'] }),
          openNewSession: async seed => {
            if (!reviewCopy && scenario !== 'docked-fix-start' && !outsideIssue) return open(seed);
            if (outsideIssue) expect(seed.placement).toMatchObject({ machineId: 'm1' });
            const { createPluginOpenNewSessionHandler } = await import('@/components/plugins/surfaces/pluginOpenNewSessionHostApi');
            const caller = { pluginId: manifest.id, contributionLocalId: TRIAGE_APP_PAGE_LOCAL_ID_V1 };
            const handler = createPluginOpenNewSessionHandler({
              ...caller, accountLifetime, isCurrent: accountLifetime.isCurrent,
              executeSelectedOperation: async () => { throw new Error('No preparation is requested'); },
            });
            newSessionPush.mockClear();
            expect(await handler(seed)).toBeNull();
            const route = newSessionPush.mock.calls[0]?.[0];
            expect(route).toMatchObject({ pathname: '/new', params: { draftId: expect.any(String) } });
            draftId = (route as { params: { draftId: string } }).params.draftId;
          },
          selectActionInput: async () => { throw new Error('No preparation is requested'); },
        }, authoring))
          .toEqual({ status: 'seeded' });
      }
      expect(invocations).toEqual([]);
      const postCreateAction = readNewSessionDraftFromRepository({ scope: draftScope, draftId })?.postCreateAction;
      expect(Boolean(postCreateAction)).toBe(!plain);
      if (scenario === 'agent') {
        expect(postCreateAction).toMatchObject({ pluginId: manifest.id, contributionLocalId: configuredActionId });
      }
      const createRequestId = 'triage-docked-create';
      const operationId = 'triage-docked-spawn';
      const presentedWithInvocationCounts: number[] = [];
      const router = { push: vi.fn(), replace: vi.fn((_href: unknown) => presentedWithInvocationCounts.push(invocations.length)) };
      const { NewSessionEmbeddedHostProvider } = await import('../navigation/newSessionHost');
      const host = { kind: 'docked' as const, params: {}, demanded: true, createdSessionPresentation: 'inPlace' as const,
        setParams: vi.fn(), openDraft: vi.fn(), onHandedOff: vi.fn() };
      const terminal = sessionSpawnNewRpcSpy.getMockImplementation()!;
      if (missingMachineRef) {
        sessionSpawnNewRpcSpy.mockResolvedValueOnce({ type: 'error', code: 'spawn_failed', retryable: false,
          failureCause: { phase: 'session.target_preparation', errorClass: 'Error', errorCode: 'ref_unavailable', httpStatus: null },
        });
      }
      if (docked && !homeId && !outsideIssue) {
        sessionSpawnNewRpcSpy.mockImplementationOnce(async input => {
          const result = await terminal(input);
          if (result.type !== 'success' || !input.observeSessionCommit) return result;
          seedOwnedSession(result.sessionId);
          const operation = { ...input.executionTarget, operationId };
          actionOperationGetRpcSpy.mockResolvedValueOnce(ActionOperationGetV1ResponseSchema.parse({
            kind: 'found', operation: {
              version: 1, operationId, revision: 2, actionId: 'session.spawn_new', state: 'succeeded',
              scope: { accountId: scope.accountId, machineId: input.executionTarget.machineId }, title: 'Create session',
              requestId: input.creationKey?.slice('manual:'.length) ?? createRequestId,
              createdAt: 1, startedAt: 1, settledAt: 2, cancellation: 'supported', result,
            },
          }));
          return { type: 'pending', outcome: 'accepted', retryWithSameCreationKey: true, operation, sessionId: result.sessionId };
        });
      }
      const promptStore = createNewSessionPromptStore(editedRequest);
      const params = buildCreateSessionHookParams({ draftId, draftScope, targetServerId: scope.serverId, router,
        ...(task || outsideIssue ? { promptStore } : {}),
        ...(missingMachineRef ? { checkoutCreationDraft: {
          kind: 'git_worktree' as const, displayName: 'task-worktree', baseRef: null, automatic: true,
        } } : {}),
        ...(outsideIssue ? { allowedTargetServerIds: [scope.serverId] } : {}),
        onStartAnother: () => presentedWithInvocationCounts.push(invocations.length),
        ...(docked ? { launchUserAttemptId: createRequestId, selectedMachineId: composerMachineId, selectedMachine: createMachineFixture({ id: composerMachineId,
          operationProtocolCapabilities: { sessionSpawn: { protocolVersions: [1, 2, 3] } },
        }) } : {}),
        ...(homeId ? { selectedMachineId: null, selectedMachine: null, selectedPath: '', directoryKind: 'managed', agentType: 'cursor',
          authoringDraft: homeAuthoringDraft, allowedTargetServerIds: [scope.serverId], launchUserAttemptId: undefined } : {}),
      });
      let drawNow: ((change: () => void) => void) | undefined;
      const hook = await renderHook(() => {
        // The screen holds the launch id and draws itself again as soon as this start lets go of it.
        const [launchUserAttemptId, setLaunchUserAttemptId] = React.useState(params.launchUserAttemptId);
        return useCreateNewSession((fileInputRefused || missingMachineRef ? { ...params, launchUserAttemptId,
          onLaunchUserAttemptIdChange: (next: string | null) => drawNow?.(() => setLaunchUserAttemptId(next)) } : params) as never);
      }, docked ? {
        wrapper: ({ children }: React.PropsWithChildren) => React.createElement(NewSessionEmbeddedHostProvider, { host, children }),
      } : undefined);
      // `act` would hold the new drawing back until the whole start is over.
      drawNow = Reflect.get(hook.tree, 'unstable_flushSync') as typeof drawNow;
      const { useNewSessionComposerDocument } = await import('./screenModel/useNewSessionComposerDocument');
      const { ingestPluginManifestV2 } = await import('@happier-dev/protocol/plugins/manifest/ingest');
      const { compilePluginJsonSchema } = await import('@happier-dev/protocol/plugins/actions/json-schema-validation');
      const parsed = ingestPluginManifestV2(manifest);
      const attachmentCatalog = Object.fromEntries((parsed.ok ? parsed.manifest.contributes.composerAttachments : []).map(definition => {
        const id = manifest.id + '/' + definition.id;
        return [id, { id, pluginId: manifest.id, identity: { pluginId: manifest.id, localId: definition.id },
          occurrenceId: 'triage-release', definition, valueValidator: compilePluginJsonSchema(definition.valueSchema) }];
      }));
      const composer = takeRefusal || earlyTakeRefusal ? await renderHook(() => useNewSessionComposerDocument({
        draftId, draftScope, promptStore, scopeKey: draftId,
        persistedAttachments: [],
        persistedAttachmentSeeds: readNewSessionDraftFromRepository({ scope: draftScope, draftId })?.composerAttachmentSeeds,
        composerAttachmentEntriesById: attachmentCatalog,
        canSubmitRef: React.useRef(true), isSubmitting: false,
      })) : undefined;
      try {
        if (composer) {
          await vi.waitFor(() => expect(composer.getCurrent().attachmentRowItems).toMatchObject([{ label: 'The Task' }]));
          act(() => { promptStore.setPrompt(editedRequest); });
          expect(composer.getCurrent().captureSubmissionSnapshot()).toMatchObject({
            text: editedRequest, attachments: [{ value: { entryRef }, availability: { status: 'ready' } }],
          });
        }
        nativeSpawnReview.respond = reviewCopy !== undefined;
        const { newSessionBackgroundLaunches } = await import('../modules/newSessionBackgroundLaunches');
        if (handoff) newSessionBackgroundLaunches.resetForTests();
        const { followUpSpawnedSessionWithServerScope } = await import('@/sync/runtime/orchestration/serverScopedRpc/followUpSpawnedSession');
        // A file that travels over the computer is uploaded into the new Session, which then gets its message.
        const fileSend = {
          initialMessage: 'skip', afterCreated: ({ sessionId, effectiveSpawnServerId, launchAttempt }) => followUpSpawnedSessionWithServerScope({
            sessionId, targetServerId: effectiveSpawnServerId, initialMessageText: editedRequest,
            messageLocalId: launchAttempt.attachmentMessageLocalId,
          }),
        } satisfies Parameters<ReturnType<typeof useCreateNewSession>['handleCreateSession']>[0];
        const reportSettlement = vi.fn();
        const openSend = { afterSend: 'open' as const, ...(fileInputRefused ? fileSend : {}),
          ...(missingTaskBase || missingMachineRef ? { onAfterCreatedSettled: reportSettlement } : {}) };
        await act(async () => {
          const creation = hook.getCurrent().handleCreateSession(docked && !startsAnother ? openSend : undefined);
          if (handoff) {
            await handoff.reachedTake.promise;
            hook.getCurrent().handOffLaunchToBackground();
            handoff.finishTake.resolve();
          }
          await creation;
        });
        if (earlyTakeRefusal) {
          expect(sessionSpawnNewRpcSpy).not.toHaveBeenCalled();
          expect(admittedMessages).toEqual([]);
          expect(router.replace).not.toHaveBeenCalled();
          expect(hook.getCurrent().startFailureLine?.text).toBe(earlyTakeWords[scenario]);
          expect(composer?.getCurrent().attachmentRowItems).toMatchObject([
            { label: scenario === 'docked-task-early-change' ? 'Renamed Task' : 'The Task' },
          ]);
          expect(promptStore.getPrompt()).toBe(editedRequest);
          const retained = readNewSessionDraftFromRepository({ scope, draftId });
          expect(retained?.postCreateAction).toMatchObject({ intent: { input: { take: { expectedVersion: 5 } } } });
          if (scenario === 'docked-task-early-change') {
            expect(retained?.composerAttachments).toMatchObject([{ presentation: { label: 'Renamed Task' } }]);
            await act(async () => { await hook.getCurrent().startFailureLine?.action?.onPress(); });
            expect(sessionSpawnNewRpcSpy).toHaveBeenCalledOnce();
            expect(admittedMessages).toHaveLength(1);
            expect(JSON.stringify(admittedMessages[0])).toContain(editedRequest);
          }
          return;
        }
        if (missingTaskBase) {
          expect(sessionSpawnNewRpcSpy).not.toHaveBeenCalled();
          expect(reportSettlement).toHaveBeenCalledWith(expect.objectContaining({
            status: 'rejected', errorCode: 'task_base_unavailable',
            failure: expect.objectContaining({ details: {
              status: 'refused', reason: 'task_base_unavailable',
              baseUnavailable: {
                predecessor: { ownerAccountId: scope.accountId, taskId: 'predecessor' },
                title: 'The predecessor', choices: ['branch', 'default'],
              },
            } }),
          }));
          expect(admittedMessages).toEqual([]);
          expect(promptStore.getPrompt()).toBe(editedRequest);
          expect(readNewSessionDraftFromRepository({ scope, draftId })?.postCreateAction).toEqual(postCreateAction);
          const failure = hook.getCurrent().startFailureLine;
          expect(failure?.action?.label).toBe('plugins.triage.tasks.give.base.useProject');
          expect(failure?.detailsAction?.label).toBe('approvals.technicalDetails');
          await act(async () => { await failure?.action?.onPress(); });
          expect(sessionSpawnNewRpcSpy).toHaveBeenCalledOnce();
          expect(sessionSpawnNewRpcSpy.mock.calls[0]?.[0].checkoutCreationDraft).toBeUndefined();
          expect(admittedMessages).toHaveLength(1);
          expect(JSON.stringify(admittedMessages[0])).toContain(editedRequest);
          expect(hook.getCurrent().startFailureLine).toBeNull();
          return;
        }
        if (missingMachineRef) {
          const first = sessionSpawnNewRpcSpy.mock.calls[0]?.[0];
          expect(first?.checkoutCreationDraft).toMatchObject({ baseRef: 'the-returned-branch', required: true });
          expect(reportSettlement).toHaveBeenLastCalledWith(expect.objectContaining({
            status: 'rejected', errorCode: 'task_base_unavailable',
            failure: expect.objectContaining({ details: {
              status: 'refused', reason: 'task_base_unavailable',
              baseUnavailable: {
                predecessor: { ownerAccountId: scope.accountId, taskId: 'predecessor' }, choices: ['branch', 'default'],
              },
            } }),
          }));
          expect(admittedMessages).toEqual([]);
          expect(promptStore.getPrompt()).toBe(editedRequest);
          expect(readNewSessionDraftFromRepository({ scope, draftId })?.postCreateAction).toEqual(postCreateAction);
          const failure = hook.getCurrent().startFailureLine;
          expect(failure?.action?.label).toBe('plugins.triage.tasks.give.base.useProject');
          expect(failure?.detailsAction?.label).toBe('approvals.technicalDetails');
          await act(async () => { await failure?.action?.onPress(); });
          expect(sessionSpawnNewRpcSpy).toHaveBeenCalledTimes(2);
          expect(sessionSpawnNewRpcSpy.mock.calls[1]?.[0].creationKey).not.toBe(first?.creationKey);
          expect(sessionSpawnNewRpcSpy.mock.calls[1]?.[0].checkoutCreationDraft)
            .toMatchObject({ baseRef: null, displayName: 'task-worktree', required: true });
          expect(admittedMessages).toHaveLength(1);
          expect(JSON.stringify(admittedMessages[0])).toContain(editedRequest);
          expect(taskRows.get('todo.task-1')?.value, JSON.stringify({
            alerts: modalAlertSpy.mock.calls, settlement: reportSettlement.mock.calls,
          })).toMatchObject({ attemptBinding: { sessionId: 'sess_new' } });
          expect(admittedMessages).toHaveLength(1);
          return;
        }
        if (reviewCopy) {
          expect(modalShowSpy).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            chrome: expect.objectContaining({ testID: 'actions.confirmation-review.modal',
              title: reviewCopy.title, subtitle: expect.stringContaining(reviewCopy.body) }),
            props: expect.objectContaining({ confirmLabel: reviewCopy.title }),
          }));
          // A dismissed review never creates a Session or consumes the draft's post-create link.
          expect(sessionSpawnNewRpcSpy).not.toHaveBeenCalled();
          expect(invocations).toEqual([]);
          expect(readNewSessionDraftFromRepository({ scope: draftScope, draftId })?.postCreateAction).toEqual(postCreateAction);
          return;
        }
        if (homeId) {
          expect(homeStarts, JSON.stringify(modalAlertSpy.mock.calls)).toHaveLength(1);
          if (unknownHomeInput) {
            expect(taskRows.get('todo.task-1')).toMatchObject({
              version: 5, value: { attemptBinding: { sessionId: homeStarts[0] } },
            });
            expect(refusedRelease).toBe(false);
            const alerts = modalAlertSpy.mock.calls.map(args => args.join(' '));
            expect(alerts.join(' ')).not.toContain('newSession.initialInputNotConfirmed');
            const { getSessionComposerDraftSnapshot } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
            const retainedSessionDraft = getSessionComposerDraftSnapshot(scope, { kind: 'session', sessionId: homeStarts[0] });
            expect(retainedSessionDraft?.composer?.text?.value).toBe(editedRequest);
            expect(retainedSessionDraft?.localSupplement.undeliveredFirstMessage).toMatchObject({
              localId: 'home-first-input', taskFirstTurn: expect.any(Object),
            });
            await vi.waitFor(() => expect(router.replace.mock.calls[0]?.[0]).toBe(
              `/session/${homeStarts[0]}?serverId=${encodeURIComponent(scope.serverId)}`,
            ));
            expect(router.replace).toHaveBeenCalledTimes(1);
            expect(promptStore.getPrompt()).toBe(editedRequest);
            return;
          }
          if (refusedHomeRelease) {
            expect(taskRows.get('todo.task-1')).toMatchObject({
              version: 5, value: { attemptBinding: { sessionId: homeStarts[0] } },
            });
            expect(refusedRelease).toBe(refusedHomeRelease);
            const alerts = modalAlertSpy.mock.calls.map(args => args.join(' '));
            expect(alerts).toEqual(expect.arrayContaining([
              expect.stringMatching(/plugins\.triage\.tasks\.write\.versionConflict[\s\S]*task_version_conflict/),
              expect.stringContaining('session_input_muted'),
            ]));
            expect(promptStore.getPrompt()).toBe(editedRequest);
            expect(router.replace).not.toHaveBeenCalled();
            return;
          }
          expect(taskRows.get('todo.task-1')?.version).toBe(6);
          expect(modalAlertSpy.mock.calls.flat().join(' ')).toContain('session_input_muted');
          expect(promptStore.getPrompt()).toBe(editedRequest);
          const retainedDraft = readNewSessionDraftFromRepository({ scope, draftId });
          expect(retainedDraft?.composerAttachmentSeeds?.find(seed => seed.attachmentLocalId === 'entry')?.value)
            .toMatchObject({ value: { entryRef } });
          expect(retainedDraft?.postCreateAction).toMatchObject({ intent: { input: { take: { expectedVersion: 6 } } } });
          expect(router.replace).not.toHaveBeenCalled();
          await act(async () => { await hook.getCurrent().handleCreateSession({ afterSend: 'open' }); });
          expect(homeStarts).toHaveLength(2);
          expect(homeStarts[1]).not.toBe(homeStarts[0]);
          expect(taskRows.get('todo.task-1')?.version).toBe(7);
          expect(sessionSpawnNewRpcSpy).not.toHaveBeenCalled();
          return;
        }
        expect(sessionSpawnNewRpcSpy).toHaveBeenCalledTimes(1);
        if (outsideIssue) {
          expect(sessionSpawnNewRpcSpy.mock.calls[0]?.[0]).toMatchObject({ executionTarget: { machineId: issueMachineId } });
          expect(sessionSpawnNewRpcSpy.mock.calls[0]?.[0].initialInput).toBeUndefined();
          expect(cachedSpawnPlacement).toEqual([null]);
          if (sourceRefused) {
            expect(sourceReads).toEqual([issueMachineId]);
            expect(admittedMessages).toEqual([]);
            const failure = hook.getCurrent().startFailureLine;
            expect(failure?.text).toBe('inbox.actionOperations.followUpNeedsAttention\nGitHub could not be read.');
            const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
            expect([...actionOperationStore.getSnapshot().followUpAttentionByRequestKey.values()]).toContain(failure?.text);
            failure?.secondaryAction?.onPress();
            expect(modalAlertSpy.mock.lastCall?.[0]).toBe('approvals.technicalDetails');
            expect(modalAlertSpy.mock.lastCall?.[1]).toContain('github_server_error');
            expect(modalAlertSpy.mock.lastCall?.[1]).toContain('retryable: true');
            expect(modalAlertSpy.mock.lastCall?.[1]).toContain(':postCreate');
            return;
          }
          if (!admittedMessages.length) hook.getCurrent().startFailureLine?.secondaryAction?.onPress();
          expect(sourceReads, JSON.stringify({
            alerts: modalAlertSpy.mock.calls, failure: hook.getCurrent().startFailureLine,
          })).toEqual([issueMachineId]);
          expect(admittedMessages, JSON.stringify(modalAlertSpy.mock.calls)).toEqual([expect.objectContaining({
            body: expect.objectContaining({ content: { t: 'plain', v: expect.objectContaining({
              content: expect.objectContaining({ text: editedRequest }),
            }) } }),
            task: expect.objectContaining({ about: entryRef, attemptBinding: { sessionId: 'sess_new' } }),
          })]);
          return;
        }
        if (deferredInputRefused) {
          expect(refuseDeferredInput, JSON.stringify(modalAlertSpy.mock.calls)).toBe(false);
          expect(taskRows.get('todo.task-1')?.version).toBe(6);
          expect(taskRows.get('todo.task-1')?.value).not.toHaveProperty('attemptBinding');
          expect(admittedMessages).toEqual([]);
          expect(modalAlertSpy.mock.calls.flat()).toContain('session.pendingMessages.admissionRejected.steerAccessRequired');
          expect(modalAlertSpy.mock.calls.flat().join(' ')).not.toContain('session_access_forbidden');
          expect(modalAlertSpy.mock.calls.flat()).toContain('newSession.initialInputRejectedTitle');
          expect(promptStore.getPrompt()).toBe(editedRequest);
          const retainedDraft = readNewSessionDraftFromRepository({ scope, draftId });
          expect(retainedDraft?.composerAttachmentSeeds?.find(seed => seed.attachmentLocalId === 'entry')?.value)
            .toMatchObject({ value: { entryRef } });
          expect(retainedDraft?.postCreateAction).toMatchObject({ intent: { input: { take: { expectedVersion: 6 } } } });
          expect(router.replace).not.toHaveBeenCalled();
          await act(async () => { await hook.getCurrent().handleCreateSession(openSend); });
          expect(taskRows.get('todo.task-1')?.version).toBe(7);
          expect(admittedMessages).toEqual([expect.objectContaining({
            body: expect.objectContaining({ content: { t: 'plain', v: expect.objectContaining({
              content: expect.objectContaining({ text: editedRequest }),
            }) } }),
            task: expect.objectContaining({ attemptBinding: { sessionId: 'sess_new' } }),
          })]);
          return;
        }
        if (task) {
          expect(taskRows.get('todo.task-1')?.value).toMatchObject({
            attemptBinding: { sessionId: alreadyClaimed ? 'competing-session' : takeRefusal ? 'earlier-session' : 'sess_new' },
          });
          expect(sessionSpawnNewRpcSpy.mock.calls[0]?.[0].initialInput).toBeUndefined();
          if (takeRefusal) {
            expect(admittedMessages).toEqual([]);
            expect(promptStore.getPrompt()).toBe(editedRequest);
            expect(composer?.getCurrent().attachmentRowItems).toMatchObject([{ label: 'The Task' }]);
            expect(readNewSessionDraftFromRepository({ scope, draftId })?.composerAttachments)
              .toMatchObject([{ value: { entryRef } }]);
            expect(router.push).not.toHaveBeenCalled();
            expect(router.replace).not.toHaveBeenCalled();
            if (handoff) {
              const { useNewSessionBackgroundLaunchStatus } = await import('../components/useNewSessionBackgroundLaunchStatus');
              const openDraft = vi.fn();
              const status = await renderHook(() => useNewSessionBackgroundLaunchStatus({ openSession: router.push, openDraft }));
              try {
                const failure = status.getCurrent();
                expect(failure?.text.split('\n')[0]).toBe(refusalLine);
                expect(failure?.text).toContain(takeRefusal);
                expect(failure?.secondaryAction?.testID).toBe('new-session-start-failure-open-session');
                await act(async () => { failure?.secondaryAction?.onPress(); });
                await vi.waitFor(() => expect(router.push).toHaveBeenCalledWith(
                  `/session/sess_new?serverId=${encodeURIComponent(scope.serverId)}`,
                ));
                expect(readNewSessionDraftFromRepository({ scope, draftId })).toBeDefined();
                act(() => { failure?.action?.onPress(); });
                expect(openDraft).toHaveBeenCalledWith(draftId);
              } finally {
                await status.unmount();
                newSessionBackgroundLaunches.resetForTests();
              }
              return;
            }
            const failure = hook.getCurrent().startFailureLine;
            expect(failure?.text).toBe(refusalLine);
            expect(failure?.action?.testID).toBe('new-session-start-failure-open-session');
            failure?.secondaryAction?.onPress();
            expect(modalAlertSpy.mock.lastCall?.join(' ')).toContain(takeRefusal);
            await act(async () => { failure?.action?.onPress(); });
            await vi.waitFor(() => expect(router.push).toHaveBeenCalledWith(
              `/session/sess_new?serverId=${encodeURIComponent(scope.serverId)}`,
            ));
            expect(readNewSessionDraftFromRepository({ scope, draftId })).toBeDefined();
            if (competingTake) {
              const { flushSessionDraftLocally, reloadSessionDraftFromLocalPersistence } =
                await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
              const { createExistingSessionComposerDocumentOwner } = await import('../../composer/existingSessionComposerDocumentOwner');
              const { buildStructuredInputMetaOverrides } = await import('@/components/sessions/agentInput/structuredInputMentions');
              const { submitSessionUserMessage } = await import('@/sync/domains/session/input/submitSessionUserMessage');
              const { createSyncBackedSubmitPort } = await import('@/sync/domains/session/input/syncBackedSubmitPort');
              const { storage } = await import('@/sync/domains/state/storageStore');
              const { sync } = await import('@/sync/syncEngine');
              const address = { kind: 'session' as const, sessionId: 'sess_new' };
              await sync.ensureSessionVisibleForMessageRoute(address.sessionId, { serverId: scope.serverId, hydrateMessages: false });
              await flushSessionDraftLocally({ scope, address });
              await reloadSessionDraftFromLocalPersistence({ scope, address });
              const { document } = createExistingSessionComposerDocumentOwner({ scope, ref: address }).read();
              expect(document).toMatchObject({ text: editedRequest, composerAttachments: [
                { presentation: { label: 'The Task' }, value: { entryRef } },
              ] });
              expect(admittedMessages).toEqual([]);
              const takeCount = invocations.length;
              const session = storage.getState().sessions[address.sessionId];
              if (!session) throw new Error('Expected the opened Session from Home');
              // The standalone Action's Home credential is outside this Session draft fixture.
              // Use the ordinary Send owner with a test boundary for the remote Pending write.
              const enqueue = vi.fn(async () => ({ accepted: true, localId: 'recovered-task-message' }));
              const submitted = await submitSessionUserMessage({ ...createSyncBackedSubmitPort(), enqueuePendingMessage: enqueue }, {
                session, sessionId: address.sessionId, serverId: scope.serverId, accountLifetime,
                text: document.text, metaOverrides: buildStructuredInputMetaOverrides({
                  text: document.text, mentions: document.structuredInputMentions, composerAttachments: document.composerAttachments,
                }), configuredMode: 'server_pending', requestedAction: { v: 1, kind: 'enqueue' },
                sessionInactiveResumePolicy: 'manual', resumeCapabilityOptions: {},
              });
              expect(submitted).toMatchObject({
                type: 'wake_pending',
                persistence: 'pending',
                localId: 'recovered-task-message',
              });
              expect(invocations).toHaveLength(takeCount);
              expect(taskRows.get('todo.task-1')?.version).toBe(5);
              expect(admittedMessages).toEqual([]);
              expect(enqueue).toHaveBeenCalledExactlyOnceWith(address.sessionId, editedRequest, undefined,
                expect.objectContaining({ happierStructuredInputV1: expect.objectContaining({ composerAttachments: [
                  expect.objectContaining({
                    presentation: expect.objectContaining({ label: 'The Task' }),
                    value: expect.objectContaining({ entryRef }),
                  }),
                ] }) }), expect.objectContaining({ serverId: scope.serverId }));
            }
          } else {
            expect(taskRows.get('todo.task-1')?.version).toBe(5);
            expect(admittedMessages, JSON.stringify(modalAlertSpy.mock.calls)).toEqual([expect.objectContaining({
              body: expect.objectContaining({ content: { t: 'plain', v: expect.objectContaining({
                content: expect.objectContaining({ text: editedRequest }),
              }) } }),
              task: expect.objectContaining({ attemptBinding: { sessionId: 'sess_new' } }),
            })]);
          }
          return;
        }
        if (docked) expect(presentedWithInvocationCounts).toEqual([plain ? 0 : 1]);
        if (plain) expect(actionOperationGetRpcSpy).toHaveBeenCalledWith({ operationId, waitForTerminal: true });
        if (plain || scenario === 'docked-walkthrough') {
          const href = new URL(String(router.replace.mock.calls[0]?.[0]), 'https://app.example');
          expect(href.pathname).toBe('/session/sess_new');
          const { parseSessionPaneUrlState } = await import('@/components/sessions/panes/url/sessionPaneUrlState');
          const details = parseSessionPaneUrlState(Object.fromEntries(href.searchParams))?.details;
          if (plain) expect(details).toBeUndefined();
          else expect(details).toMatchObject({ kind: 'scmReview', view: 'walkthrough', comparison: { locator: comparison.locator } });
        }
        expect(invocations, JSON.stringify({ alerts: modalAlertSpy.mock.calls, confirms: modalConfirmSpy.mock.calls,
          retainedIntent: Boolean(readNewSessionDraftFromRepository({ scope, draftId })?.postCreateAction) }))
          .toEqual(linksEntry || refused ? [{ sessionId: 'sess_new', accountScope: scope }] : []);
        const rows = await collections.sessionLinks.query({
          index: CORPUS_SESSION_LINKS_INDEX_ID.bySession, prefix: ['sess_new'], order: 'asc',
        });
        expect(rows.rows).toHaveLength(linksEntry ? 1 : 0);
        expect(readNewSessionDraftFromRepository({ scope: draftScope, draftId })?.postCreateAction).toBeUndefined();
        if (scenario === 'docked-fix-start') {
          // Exercise the browser relay with the reloaded seed and the Session
          // that actually settled. Only the final Account transport is a fixture.
          if (!postCreateAction || !('pluginId' in postCreateAction)) throw new Error('Expected the host-authored post-create Action');
          const { createUiAccountActionTransport } = await import('@/sync/ops/actions/accountActionTransport');
          const { createPluginActionCallerContext } = await import('@/components/plugins/surfaces/pluginActionCallerContext');
          const { bindPluginUiNewSessionPostCreateActionV1 } = await import('@happier-dev/protocol/plugins/ui');
          const { ACTION_INVOKE_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
          const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
          const account = await captureLazyActionAccountContext(scope.serverId);
          const receipt = { kind: 'accepted' };
          const relay = vi.fn(async () => receipt);
          const execute = createUiAccountActionTransport({
            account, resolveFallbackMachineId: () => 'm1', transport: relay,
          });
          const { pluginId, contributionLocalId } = postCreateAction;
          const input = bindPluginUiNewSessionPostCreateActionV1(postCreateAction.intent, 'sess_new', 'hello');
          const executeLink = (caller: Parameters<typeof createPluginActionCallerContext>[0]) => execute({
            actionId: ACTION_INVOKE_ACTION_ID_V1, input,
            context: { ...createPluginActionCallerContext(caller), surface: 'ui', serverId: account.serverId,
              runtimeAccountId: scope.accountId, actionRequestId: linkRequestId },
          });
          try {
            await expect(executeLink({ pluginId })).resolves.toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
            expect(relay).not.toHaveBeenCalled();
            await expect(executeLink({ pluginId, contributionLocalId })).resolves.toBe(receipt);
            expect(relay).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
              accountId: scope.accountId, requestId: linkRequestId,
              payload: expect.objectContaining({ input: expect.objectContaining({ sessionId: 'sess_new' }) }),
              invocation: expect.objectContaining({ authority: 'account_automation',
                caller: expect.objectContaining({ kind: 'plugin', pluginId, contributionLocalId: TRIAGE_APP_PAGE_LOCAL_ID_V1 }),
              }),
            }));
          } finally {
            account.dispose();
          }
        }
        if (scenario === 'confirmation') expect(modalShowSpy).toHaveBeenCalledWith(expect.objectContaining({
          chrome: expect.objectContaining({ testID: 'app-shell-transient-interaction-dialog' }),
        }));
        if (linksEntry || scenario === 'account-mismatch') {
          expect(modalConfirmSpy).not.toHaveBeenCalled();
          expect(modalShowSpy).not.toHaveBeenCalled();
        }
        if (scenario === 'account-mismatch') {
          expect(modalAlertSpy).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('action_account_scope_changed'), undefined);
        }
        if (refused) {
          expect(linkRequestId).toBeTruthy();
          expect(linkRequestId).not.toBe(createRequestId);
          const notice = modalAlertSpy.mock.calls.find(([, message]) =>
            typeof message === 'string' && message.includes('sessionLinksSourceInstanceUnavailable'));
          expect(notice?.[1]).toContain(linkRequestId);
        }
      } finally {
        await composer?.unmount();
        await hook.unmount();
      }
    } finally {
      nativeTriageActionHost.enabled = false;
      await installed.dispose();
    }
  });

  it.each([
    'current', 'reconnected', 'popup selection', 'closed in draft', 'closed after popup selection',
  ] as const)('reports the popup tab handoff outcome with %s', async scenario => {
    const { useCreateNewSession, sessionSpawnNewRpcSpy, seedOwnedSession } = await setupHarness({ browserAutomation: true });
    const scope = { serverId: 'server-a', accountId: 'account-a' };
    const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    await getServerFeaturesSnapshot({ serverId: scope.serverId, force: true });
    const { createUiClientActionReverseHandler } = await import('@/sync/ops/actions/clientActionReverseDispatch');
    const { readNewSessionDraftFromRepository } = await import('../../composer/newSessionDraftRepositoryAdapter');
    const { createMockChrome } = await import('../../../../../../cli/src/daemon/browser/extensionBridge/extension.testkit');
    const { createExtensionController } = await import('../../../../../../browser-extension/background.js');
    const { createExtensionCdpControlTransport, ExtensionBridgeTransportError } = await import('../../../../../../cli/src/daemon/browser/extensionBridge/extensionCdpControlTransport');
    const { createExtensionTabHandoff } = await import('../../../../../../cli/src/daemon/browser/extensionBridge/extensionTabHandoff');
    const { createClientActionReverseDispatcher } = await import('../../../../../../cli/src/session/actions/clientActionReverseDispatch');
    const browser = createMockChrome();
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: scope.accountId });
    const receive = createUiClientActionReverseHandler({ ...scope, isCurrent: () => true });
    const accepted: { effect?: () => Promise<void> } = {};
    const dispatch = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: () => true,
      async callConnectedClientRpc(_method, request, options) {
        options.onIssued();
        const result = await receive(request, { signal: new AbortController().signal,
          afterResponse: effect => { accepted.effect = effect; } });
        return { ok: true, result };
      },
    }));
    bridge.setTabHandoff(createExtensionTabHandoff({ machineId: 'm1', dispatch, context: {
      surface: 'ui', authority: 'account_automation', runtimeAccountId: scope.accountId, serverId: scope.serverId,
    } }));
    const disconnectOriginal = bridge.attachBridgeWriter(browser.emitNativeMessage, { id: 'original-profile', close: () => {} });
    browser.nativePort.postMessage.mockImplementation(message => {
      if (!message || typeof message !== 'object') return;
      if ('kind' in message && message.kind === 'tab_handoff' && 'requestId' in message) {
        void bridge.handleTabHandoff(message).then(result => browser.emitNativeMessage({
          kind: 'tab_handoff_ack', requestId: message.requestId, ...result,
        }));
      } else {
        bridge.handleIncomingBridgeMessage(message);
      }
    });
    const external = await import('@/sync/api/externalActionAccountTransport');
    const executeMachineAction = external.executeOriginalAccountMachineAction;
    const machine = vi.spyOn(external, 'executeOriginalAccountMachineAction').mockImplementation(async input => {
      if (input.actionId !== BROWSER_BRIDGE_ATTACH_TAB_ACTION_ID) return executeMachineAction(input);
      const { browserSessionId, ...tab } = BrowserBridgeAttachTabInputV1Schema.parse(input.input);
      try {
        const attached = await bridge.attachTab({ ...tab, browserSessionId,
          requester: { actorAccountId: scope.accountId, custodianAccountId: scope.accountId } });
        const { targetId, sessionId } = attached;
        return { ok: true, result: { status: 'attached', targetId, ...(sessionId ? { sessionId } : {}), mine: false } };
      } catch (error) {
        if (!(error instanceof ExtensionBridgeTransportError)) throw error;
        return { ok: true, result: { status: 'failed', errorCode: error.code, message: error.message } };
      }
    });
    newSessionPush.mockClear();
    modalConfirmSpy.mockResolvedValue(true);
    try {
      const extension = createExtensionController(browser.chrome);
      await extension.init();
      await browser.sendPopupMessage({ kind: 'popup_connect' });
      await extension.handleNativeMessage({ kind: 'bridge_ready' });
      const tab = await browser.chrome.tabs.create({ url: 'https://example.test/first-message' });
      const selectedSession = scenario === 'popup selection' || scenario === 'closed after popup selection'
        ? 'popup-selected' : undefined;
      if (selectedSession) seedOwnedSession(selectedSession);
      const receipt = await browser.sendPopupMessage({ kind: 'popup_new_group', ...(selectedSession ? { sessionId: selectedSession } : {}) });
      expect(receipt, JSON.stringify(receipt)).toMatchObject({ ok: true });
      expect(accepted.effect).toBeTypeOf('function');
      if (scenario === 'closed after popup selection') browser.emitTabRemoved(tab.id);
      await act(async () => { await accepted.effect?.(); });
      if (selectedSession) {
        expect(sessionSpawnNewRpcSpy).not.toHaveBeenCalled();
        expect(newSessionPush).not.toHaveBeenCalled();
        if (scenario === 'closed after popup selection') {
          const message = modalAlertSpy.mock.calls.map(([, message]) => message).join('\n');
          expect(message).toContain('tab_not_found');
          expect(message).toContain('browserSurface.targetSwitcher.tabClosed');
          expect(browser.groups.size).toBe(0);
        } else {
          expect(browser.groups.has(browser.tabs.get(tab.id)?.groupId ?? -1), JSON.stringify(modalAlertSpy.mock.calls)).toBe(true);
        }
        expect(machine).toHaveBeenCalledWith(expect.objectContaining({ actionId: BROWSER_BRIDGE_ATTACH_TAB_ACTION_ID,
          machineId: 'm1', input: expect.objectContaining({ browserSessionId: selectedSession }) }));
        return;
      }
      const route = newSessionPush.mock.calls.at(-1)?.[0];
      expect(route).toMatchObject({ pathname: '/new', params: { draftId: expect.any(String) } });
      const draftId = (route as { params: { draftId: string } }).params.draftId;
      const draft = readNewSessionDraftFromRepository({ scope, draftId });
      expect(draft?.composerAttachments).toHaveLength(1);
      expect(draft?.postCreateAction).toMatchObject({ browserTab: { machineId: 'm1', connectionId: 'original-profile', tabId: tab.id } });
      expect(sessionSpawnNewRpcSpy).not.toHaveBeenCalled();
      expect(browser.groups.size).toBe(0);
      if (scenario === 'closed in draft') browser.emitTabRemoved(tab.id);
      if (scenario === 'reconnected') {
        disconnectOriginal();
        bridge.attachBridgeWriter(browser.emitNativeMessage, { id: 'replacement-profile', close: () => {} });
      }
      const params = buildCreateSessionHookParams({ draftId, draftScope: scope, targetServerId: scope.serverId,
        promptStore: createNewSessionPromptStore('Open this tab with the Session') });
      const hook = await renderHook(() => useCreateNewSession(params as never));
      try {
        await act(async () => { await hook.getCurrent().handleCreateSession(); });
        expect(sessionSpawnNewRpcSpy).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
          initialInput: expect.objectContaining({ text: expect.stringContaining('Open this tab with the Session') }),
        }));
        expect(readNewSessionDraftFromRepository({ scope, draftId })?.postCreateAction).toBeUndefined();
        if (scenario === 'current') {
          expect(browser.groups.size, JSON.stringify(modalAlertSpy.mock.calls)).toBe(1);
          expect(browser.groups.has(browser.tabs.get(tab.id)?.groupId ?? -1)).toBe(true);
        } else {
          expect(browser.groups.size).toBe(0);
          const message = modalAlertSpy.mock.calls.map(([, message]) => message).join('\n');
          if (scenario === 'closed in draft') {
            expect(message).toContain('tab_not_found');
            expect(message).toContain('browserSurface.targetSwitcher.tabClosed');
          } else {
            expect(message).toContain('adapter_unavailable');
          }
        }
      } finally {
        await hook.unmount();
      }
    } finally {
      machine.mockRestore();
      bridge.dispose();
    }
  });

  it('preserves the authored Team context and access in the final spawn payload', async () => {
    const { useCreateNewSession, sessionSpawnNewRpcSpy } = await setupHarness();
    const access = {
      grants: [{ subject: { kind: 'team' as const, teamId: 'team-acme' }, accessLevel: 'view' as const, canApprovePermissions: false }],
    };
    const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    expect(await getServerFeaturesSnapshot({ serverId: 'server-a', force: true })).toMatchObject({
      status: 'ready', features: { features: { sharing: { session: { enabled: true } } } },
    });
    const hook = await renderHook(() => useCreateNewSession(buildCreateSessionHookParams({
      authoringDraft: { access, primaryTeamId: 'team-acme' },
      targetServerId: 'server-a',
    }) as never));

    await act(async () => { await hook.getCurrent().handleCreateSession(); });

    expect(sessionSpawnNewRpcSpy).toHaveBeenCalledWith(expect.objectContaining({
      primaryTeamId: 'team-acme',
      initialAccess: access,
    }));
  });

  it('projects accepted post-create follow-up settlement once without changing the create return contract', async () => {
    const { useCreateNewSession, sessionSpawnNewRpcSpy } = await setupHarness();
    const afterCreated = vi.fn(async () => {});
    const onAfterCreatedSettled = vi.fn();
    let handleCreateSession: null | ((options?: Record<string, unknown>) => Promise<void>) = null;
    const machineEnvPresence: UseMachineEnvPresenceResult = {
      isPreviewEnvSupported: false,
      isLoading: false,
      meta: {},
      refreshedAt: null,
      refresh: () => {},
    };

    function Test() {
      const hook = useCreateNewSession({
        launchIntentSignature: 'test-launch-intent',
        router: { push: vi.fn(), replace: vi.fn() },
        selectedMachineId: 'm1',
        selectedPath: '/tmp',
        selectedMachine: createMachineFixture({ id: 'm1' }),
        setIsCreating: vi.fn(),
        setIsResumeSupportChecking: vi.fn(),
        selectedProfileId: null,
        profileMap: new Map(),
        agentType: 'codex' as any,
        permissionMode: 'default' as PermissionMode,
        modelMode: 'default' as ModelMode,
        promptStore: createNewSessionPromptStore(''),
        resumeSessionId: '',
        agentNewSessionOptions: null,
        machineEnvPresence,
        secretBindingsByProfileId: {},
        selectedSecretIdByProfileIdByEnvVarName: {},
        sessionOnlySecretValueByProfileIdByEnvVarName: {},
        selectedMachineCapabilities: null,
        targetServerId: undefined,
        allowedTargetServerIds: ['server-a'],
      } as any);

      handleCreateSession = hook.handleCreateSession as (options?: Record<string, unknown>) => Promise<void>;
      return React.createElement('View');
    }

    await renderScreen(React.createElement(Test));
    await act(async () => {
      await handleCreateSession?.({
        initialMessage: 'skip',
        afterCreated,
        onAfterCreatedSettled,
      });
    });

    expect(sessionSpawnNewRpcSpy).toHaveBeenCalledTimes(1);
    expect(afterCreated).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'sess_new' }));
    expect(onAfterCreatedSettled).toHaveBeenCalledTimes(1);
    expect(onAfterCreatedSettled).toHaveBeenCalledWith({
      status: 'accepted',
      sessionId: 'sess_new',
    });
  });

  const waitingFileToken = '[one.ts](happier-ref:file:one.ts)';
  it.each([
    { name: 'started', outcomes: ['removed', 'removed'], withdrawn: ['one', 'two'], starts: 1, left: [], text: 'one\n\ntwo\n\nmine' },
    { name: 'first paragraph appears twice', repeated: true, outcomes: ['already_delivered', 'removed'], withdrawn: ['one'], starts: 0, left: ['two'], text: `${waitingFileToken}\n\n${waitingFileToken}\n\ntwo\n\nmine` },
    { name: 'first one already with the Agent', outcomes: ['already_delivered', 'removed'], withdrawn: ['one'], starts: 0, left: ['two'], text: 'two\n\nmine' },
    { name: 'answer for the first one lost, the Home no longer has it', outcomes: ['delivery_unknown', 'removed'], withdrawn: ['one', 'two'], starts: 1, left: [], text: 'one\n\ntwo\n\nmine' },
    { name: 'first one just being handed over', queued: ['one', 'two'], outcomes: ['delivery_unknown', 'removed'], withdrawn: ['one'], starts: 0, left: ['two'], text: 'two\n\nmine' },
    { name: 'second one already with the Agent', outcomes: ['removed', 'already_delivered'], withdrawn: ['one', 'two'], starts: 0, left: ['one'], text: 'one\n\nmine' },
    { name: 'only this App still shows the first one awaiting confirmation', localEcho: true, outcomes: ['delivery_unknown', 'removed'], withdrawn: ['local-one', 'two'], starts: 1, left: [], text: 'one\n\ntwo\n\nmine' },
    { name: 'the first device Send is still settling', localEcho: true, sending: true, outcomes: ['delivery_unknown', 'removed'], withdrawn: ['local-one', 'two'], starts: 1, left: [], text: 'one\n\ntwo\n\nmine' },
  ] satisfies readonly { name: string; repeated?: boolean; localEcho?: boolean; sending?: boolean; queued?: string[]; outcomes: string[]; withdrawn: string[]; starts: number; left: string[]; text: string }[],
  )('takes the waiting messages out of the continued Session before it starts anything ($name)', async ({ name, repeated = false, localEcho = false, sending = false, queued = [], outcomes, withdrawn, starts, left, text }) => {
    const { useCreateNewSession, sessionSpawnNewRpcSpy } = await setupHarness({ storageState: { sessions: { sess_new: { id: 'sess_new' } } } });
    const { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
    const scope = { serverId: 'server-a', accountId: 'account-a' };
    const draftId = `continued-${name}`;
    const firstWaitingId = localEcho ? 'local-one' : 'one';
    const firstWaitingText = repeated ? waitingFileToken : 'one';
    const input = repeated ? text : 'one\n\ntwo\n\nmine';
    sourceQueue.splice(0, Infinity, ...queued);
    if (localEcho) {
      const [{ storage }, { createPendingMessageFixture }] = await Promise.all([
        import('@/sync/domains/state/storage'), import('@/dev/testkit/fixtures/transcriptFixtures'),
      ]);
      storage.getState().upsertPendingMessage('old', createPendingMessageFixture({
        id: firstWaitingId, localId: firstWaitingId, source: 'local_outbound', deliveryStatus: 'queued', sendState: 'unconfirmed',
      }));
    }
    writeNewSessionDraftToRepository({ scope, draftId, materializationIntent: 'seeded', draft: {
      input, selectedMachineId: 'm1', selectedPath: '/tmp', entryIntent: 'session', selectedProfileId: null,
      selectedSecretId: null, agentType: 'codex', permissionMode: 'default', acpSessionModeId: null, updatedAt: 1,
      continuedSession: { sourceContext: { v: 1, kind: 'session_replay', sourceSessionId: 'old', forkPoint: { type: 'latest' }, continuation: true },
        waiting: { someStay: false, messages: [{ localId: firstWaitingId, text: firstWaitingText }, { localId: 'two', text: 'two' }] } },
    } });
    const { createNewSessionComposerDocumentOwner } = await import('@/components/sessions/composer/newSessionComposerDocumentOwner');
    const owner = createNewSessionComposerDocumentOwner({ scope, ref: { kind: 'newSession', instanceId: draftId } });
    const mentions = repeated ? [0, waitingFileToken.length + 2].map(start => ({
      kind: 'happier.file', ref: 'file:one.ts', label: 'one.ts',
      tokenText: waitingFileToken, start, end: start + waitingFileToken.length,
    })) : [];
    if (repeated) {
      owner.replaceDocument({ ...owner.read().document, structuredInputMentions: mentions });
      expect(owner.read().document.structuredInputMentions).toEqual(mentions);
    }

    const order: string[] = [];
    withdrawals.length = 0;
    withdrawals.push(...outcomes.map(outcome => (path: string) => { order.push(path); return Response.json({ ok: true, outcome }); }));
    sessionSpawnNewRpcSpy.mockImplementation(async () => { order.push('start'); return { type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'no' } as never; });
    const hook = await renderHook(() => useCreateNewSession(buildCreateSessionHookParams({
      draftScope: scope, draftId, promptStore: createNewSessionPromptStore(input),
    }) as never));
    if (sending) {
      const { createExistingSessionComposerDocumentOwner } = await import('@/components/sessions/composer/existingSessionComposerDocumentOwner');
      const original = createExistingSessionComposerDocumentOwner({ scope, ref: { kind: 'session', sessionId: 'old' } });
      original.replaceDocument({ text: firstWaitingText, structuredInputMentions: [], composerAttachments: [] });
      const currentness = original.captureCurrentness();
      expect(original.holdSubmitted(currentness, firstWaitingId)).toBe(true);
      let start: Promise<unknown> | undefined;
      await act(async () => { start = hook.getCurrent().handleCreateSession(); });
      expect(order).toEqual([]);
      await act(async () => { original.clearAccepted(currentness); await start; });
    } else {
      await act(async () => { await hook.getCurrent().handleCreateSession(); });
    }
    expect(order).toEqual([...withdrawn.map(id => `old/pending/${id}`), ...Array(starts).fill('start')]);
    if (starts) {
      expect(sessionSpawnNewRpcSpy.mock.calls[0]?.[0]).toMatchObject({ initialInput: { text } });
    }
    const kept = readNewSessionDraftFromRepository({ scope, draftId });
    expect(kept?.input).toBe(text);
    if (localEcho) {
      const { storage } = await import('@/sync/domains/state/storage');
      expect(storage.getState().sessionPending.old?.messages).not.toContainEqual(expect.objectContaining({ localId: firstWaitingId }));
    }
    expect(owner.read().document.structuredInputMentions).toEqual(mentions);
    if (repeated) {
      const { t } = await import('@/text');
      expect(modalAlertSpy.mock.lastCall?.[1]).toBe(t('session.sourceContext.mayHaveArrivedEdited', { message: firstWaitingText }));
    }
    // What left the old Session is noted, so Send again doesn't ask for it twice.
    expect(kept?.continuedSession?.waiting?.messages.map(message => [message.localId, message.takenOut === true]))
      .toEqual(starts ? [[firstWaitingId, true], ['two', true]] : left.map(id => [id, withdrawn.length === 2]));
    expect(modalAlertSpy).toHaveBeenCalledTimes(starts ? 0 : 1);
    order.length = 0;
    withdrawals.length = 0;
    const stillWaiting = withdrawn.length === 1 ? ['two'] : [];
    withdrawals.push(...stillWaiting.map(() => (path: string) => { order.push(path); return Response.json({ ok: true, outcome: 'removed' }); }));
    await act(async () => { await hook.getCurrent().handleCreateSession(); });
    expect(order).toEqual([...stillWaiting.map(id => `old/pending/${id}`), 'start']);
    await hook.unmount();
  });

  it.each([
    { name: 'a colliding projection from a different Account', collision: true, reply: () => Response.json({ ok: true, outcome: 'removed' }) },
    { name: 'truncated JSON', reply: () => new Response('{"ok":true,"outcome":') },
    { name: 'broken stream', reply: () => new Response(new ReadableStream({
      start(controller) { controller.error(new TypeError('connection closed during response')); },
    })) },
    { name: 'an acknowledgement without an outcome', reply: () => Response.json({ ok: true }) },
    { name: 'a retained undelivered transcript row', moved: true, reply: () => new Response('{"ok":') },
    { name: 'a message already with the Agent', delivered: true, reply: () => new Response('{"ok":') },
    { name: 'a failed confirming read', retry: true, reply: () => new Response('{"ok":') },
    { name: 'a connection lost before status', retry: true, reply: () => { throw new TypeError('connection closed'); } },
    { name: 'an older Home without the withdraw route', queued: true, reply: () => new Response(null, { status: 404 }) },
    { name: 'a 404 from a Home that cannot read the source Session', missing: true, reply: () => new Response(null, { status: 404 }) },
  ] satisfies readonly {
    name: string; moved?: boolean; delivered?: boolean; retry?: boolean; queued?: boolean; missing?: boolean; collision?: boolean; reply: () => Response;
  }[])('keeps waiting message custody through $name', async ({ name, reply, moved, delivered, retry, queued, missing, collision }) => {
    const { useCreateNewSession, sessionSpawnNewRpcSpy } = await setupHarness();
    const { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
    const { t } = await import('@/text');
    const { SESSION_MESSAGE_MOVED_TO_NEW_SESSION_REASON_V1 } =
      await import('@happier-dev/protocol/sessions/messages/sessionMessageDeliveryResolutionV1');
    const scope = { serverId: 'server-a', accountId: 'account-a' };
    const draftId = `custody-${name}`;
    const draft = { scope, draftId };
    const localId = 'waiting';
    const text = 'Take these words along';
    sourceQueue.splice(0, Infinity, localId);
    const { storage } = await import('@/sync/domains/state/storage');
    if (collision) {
      const { createPendingMessageFixture } = await import('@/dev/testkit/fixtures/transcriptFixtures');
      storage.getState().upsertPendingMessage('old', createPendingMessageFixture({
        id: localId, localId, source: 'local_outbound', deliveryStatus: 'queued', sendState: 'unconfirmed',
        pendingOutboxScope: { ...scope, accountId: 'other-account' },
      }));
    }
    writeNewSessionDraftToRepository({ ...draft, materializationIntent: 'seeded', draft: {
      input: text, selectedMachineId: 'm1', selectedPath: '/tmp', entryIntent: 'session', selectedProfileId: null,
      selectedSecretId: null, agentType: 'codex', permissionMode: 'default', acpSessionModeId: null, updatedAt: 1,
      continuedSession: { sourceContext: { v: 1, kind: 'session_replay', sourceSessionId: 'old', forkPoint: { type: 'latest' }, continuation: true },
        waiting: { someStay: false, messages: [{ localId, text }] } },
    } });
    const confirmingQueue = '/v2/sessions/old/pending?includeDiscarded=1&includeNativeAnswers=1';
    if (retry || missing) sourceReadOverrides.set(confirmingQueue, () => new Response(null, { status: missing ? 404 : 403 }));
    const agentMessages: string[] = [];
    const publishTranscript = () => sourceReadOverrides.set(`/v2/sessions/old/messages/by-local-id/${localId}`, () => Response.json({
      message: { id: 'transcript-message', localId, seq: 1, messageRole: 'user', accountActor: null,
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text } } }, createdAt: 1, updatedAt: 2,
        ...(moved ? { notDelivered: { reason: SESSION_MESSAGE_MOVED_TO_NEW_SESSION_REASON_V1 } } : {}) },
    }));
    if (delivered) {
      // The old Agent takes the message between opening the draft and pressing Send.
      sourceQueue.length = 0;
      agentMessages.push(text);
      publishTranscript();
    }
    const withdraw = vi.fn(() => {
      // Commit the Home's mutation before the client gets the response stream.
      if (!queued && !missing && !delivered) {
        expect(sourceQueue.pop()).toBe(localId);
        if (moved) publishTranscript();
      }
      return reply();
    });
    withdrawals.splice(0, Infinity, withdraw);
    sessionSpawnNewRpcSpy.mockImplementation(async ({ initialInput }) => {
      if (initialInput?.text) agentMessages.push(initialInput.text);
      return { type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'no' } as never;
    });
    const hook = await renderHook(() => useCreateNewSession(buildCreateSessionHookParams({
      draftScope: scope, draftId, promptStore: createNewSessionPromptStore(text),
    }) as never));
    const send = async () => { await act(async () => { await hook.getCurrent().handleCreateSession(); }); };
    expect(sessionSpawnNewRpcSpy).not.toHaveBeenCalled();
    await send();
    const kept = () => readNewSessionDraftFromRepository(draft);
    if (collision) {
      expect(kept()?.input).toBe(text);
      expect(kept()?.continuedSession?.waiting?.messages).toEqual([{ localId, text }]);
      expect(sourceQueue).toEqual([localId]);
      expect(withdraw).not.toHaveBeenCalled();
      expect(sessionSpawnNewRpcSpy).not.toHaveBeenCalled();
      expect(modalAlertSpy).toHaveBeenCalledExactlyOnceWith(t('common.error'), expect.any(String));
      storage.getState().removePendingMessage('old', localId);
      await send();
    }
    expect(withdraw).toHaveBeenCalledExactlyOnceWith(`old/pending/${localId}`);
    if (delivered || queued) {
      expect(kept()?.input).toBe('');
      expect(modalAlertSpy).toHaveBeenCalledExactlyOnceWith(t('session.sourceContext.mayHaveArrivedTitle'),
        t('session.sourceContext.mayHaveArrivedRemoved', { message: text }));
      expect(sessionSpawnNewRpcSpy).not.toHaveBeenCalled();
      expect(agentMessages).toEqual(delivered ? [text] : []);
      expect(sourceQueue).toEqual(queued ? [localId] : []);
      await hook.unmount();
      return;
    }
    expect(kept()?.input).toBe(text);
    expect(sourceQueue).toEqual(missing ? [localId] : []);
    if (retry || missing) {
      expect(kept()?.continuedSession?.waiting?.messages).toEqual([{ localId, text }]);
      expect(modalAlertSpy).toHaveBeenCalledExactlyOnceWith(t('common.error'), expect.any(String));
      expect(sessionSpawnNewRpcSpy).not.toHaveBeenCalled();
      expect(agentMessages).toEqual([]);
      if (missing) {
        await hook.unmount();
        return;
      }
      sourceReadOverrides.delete(confirmingQueue);
      const replay = vi.fn(() => Response.json({ ok: true, outcome: 'delivery_unknown' }));
      withdrawals.push(replay);
      await send();
      expect(replay).toHaveBeenCalledExactlyOnceWith(`old/pending/${localId}`);
    }
    expect(kept()?.continuedSession?.waiting?.messages).toEqual([{ localId, text, takenOut: true }]);
    expect(sessionSpawnNewRpcSpy).toHaveBeenCalledTimes(1);
    expect(agentMessages).toEqual([text]);
    await hook.unmount();
  });

  it('leaves accepted draft clearing to the semantic document coordinator when requested', async () => {
    const {
      useCreateNewSession,
      clearNewSessionDraftSpy,
      sessionSpawnNewRpcSpy,
    } = await setupHarness({
      storageState: { sessions: { sess_new: { id: 'sess_new' } } },
    });
    sessionSpawnNewRpcSpy.mockResolvedValue({
        type: 'success' as const,
        disposition: 'created' as const,
        sessionId: 'sess_new',
        executionTarget: { serverId: 'server-a', machineId: 'm1' },
        organizationPlacement: { folderId: null, tagIds: [] },
        initialInput: { status: 'notRequested' as const },
    });
    const disableDraftPersistence = vi.fn();
    const afterCreated = vi.fn(async () => {});
    const hook = await renderHook(() => useCreateNewSession(buildCreateSessionHookParams({
      disableDraftPersistence,
    }) as any));
    const handleCreateSession = hook.getCurrent().handleCreateSession as unknown as (
      options?: HandleCreateSessionOptions,
    ) => Promise<void>;

    await act(async () => {
      await handleCreateSession({
        initialMessage: 'skip',
        afterCreated,
        deferAcceptedDraftClearToDocument: true,
      });
    });

    expect(afterCreated).toHaveBeenCalledTimes(1);
    expect(disableDraftPersistence).not.toHaveBeenCalled();
    expect(clearNewSessionDraftSpy).not.toHaveBeenCalled();
    await hook.unmount();
  });

  it('projects one rejected settlement when its post-create follow-up fails terminally', async () => {
    const { useCreateNewSession, sessionSpawnNewRpcSpy } = await setupHarness();
    const afterCreated = vi.fn(async () => {
      throw new Error('attachment upload was rejected');
    });
    const onAfterCreatedSettled = vi.fn();
    const hook = await renderHook(() => useCreateNewSession(buildCreateSessionHookParams() as any));
    const handleCreateSession = hook.getCurrent().handleCreateSession as unknown as (
      options?: HandleCreateSessionOptions,
    ) => Promise<void>;

    await act(async () => {
      await handleCreateSession({
        initialMessage: 'skip',
        afterCreated,
        onAfterCreatedSettled,
      });
    });

    expect(sessionSpawnNewRpcSpy).toHaveBeenCalledTimes(1);
    expect(afterCreated).toHaveBeenCalledTimes(1);
    expect(onAfterCreatedSettled).toHaveBeenCalledTimes(1);
    expect(onAfterCreatedSettled).toHaveBeenCalledWith({ status: 'rejected', personTold: true });
    await hook.unmount();
  });

  it('settles accepted only after a retryable post-create follow-up retry succeeds', async () => {
    const {
      useCreateNewSession,
      sessionSpawnNewRpcSpy,
      clearNewSessionDraftSpy,
    } = await setupHarness({
      storageState: { sessions: { sess_new: { id: 'sess_new' } } },
    });
    sessionSpawnNewRpcSpy.mockResolvedValue({
        type: 'success' as const,
        disposition: 'created' as const,
        sessionId: 'sess_new',
        executionTarget: { serverId: 'server-a', machineId: 'm1' },
        organizationPlacement: { folderId: null, tagIds: [] },
        initialInput: { status: 'notRequested' as const },
    });
    const disableDraftPersistence = vi.fn();
    const afterCreated = vi.fn()
      .mockRejectedValueOnce({ code: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE })
      .mockResolvedValueOnce(undefined);
    const onAfterCreatedSettled = vi.fn();
    const hook = await renderHook(() => useCreateNewSession(buildCreateSessionHookParams({
      disableDraftPersistence,
    }) as any));
    const handleCreateSession = hook.getCurrent().handleCreateSession as unknown as (
      options?: HandleCreateSessionOptions,
    ) => Promise<void>;
    const dialog = createDeferred<Parameters<import('@/modal').IModal['alertAsync']>[2]>();
    const dismissed = createDeferred<void>();
    modalAlertAsyncSpy.mockImplementationOnce(async (_title, _message, buttons) => {
      dialog.resolve(buttons);
      await dismissed.promise;
    });

    const launch = { initialMessage: 'skip', afterCreated, onAfterCreatedSettled, deferAcceptedDraftClearToDocument: true } as const;
    const createPromise = handleCreateSession(launch);
    const buttons = await Promise.race([dialog.promise, createPromise.then(() => {
      throw new Error('The launch settled before showing the Retry dialog');
    })]);
    const retry = buttons?.find((button) => button.text === 'common.retry');
    expect(retry?.onPress).toBeTypeOf('function');
    expect(onAfterCreatedSettled).not.toHaveBeenCalled();

    await act(async () => {
      retry?.onPress?.();
      dismissed.resolve();
      await createPromise;
    });

    expect(sessionSpawnNewRpcSpy).toHaveBeenCalledTimes(1);
    expect(afterCreated).toHaveBeenCalledTimes(2);
    const firstAfterCreatedContext = afterCreated.mock.calls[0]?.[0] as
      | Readonly<{ launchAttempt?: Readonly<{ firstTurnLocalId?: string }> }>
      | undefined;
    const retryAfterCreatedContext = afterCreated.mock.calls[1]?.[0] as
      | Readonly<{ launchAttempt?: Readonly<{ firstTurnLocalId?: string }> }>
      | undefined;
    expect(retryAfterCreatedContext?.launchAttempt?.firstTurnLocalId)
      .toBe(firstAfterCreatedContext?.launchAttempt?.firstTurnLocalId);
    expect(onAfterCreatedSettled).toHaveBeenCalledTimes(1);
    expect(onAfterCreatedSettled).toHaveBeenCalledWith({
      status: 'accepted',
      sessionId: 'sess_new',
    });
    expect(disableDraftPersistence).not.toHaveBeenCalled();
    expect(clearNewSessionDraftSpy).not.toHaveBeenCalled();
    await hook.unmount();
  });

  it('projects rejected when its New Session scope retires during the post-create follow-up', async () => {
    const {
      useCreateNewSession,
      sessionSpawnNewRpcSpy,
      clearNewSessionDraftSpy,
    } = await setupHarness();
    const disableDraftPersistence = vi.fn();
    let resolveAfterCreated: (() => void) | null = null;
    const afterCreated = vi.fn(() => new Promise<void>((resolve) => {
      resolveAfterCreated = resolve;
    }));
    const onAfterCreatedSettled = vi.fn();
    const hook = await renderHook(
      ({ selectedPath }: Readonly<{ selectedPath: string }>) => useCreateNewSession(buildCreateSessionHookParams({
        selectedPath,
        disableDraftPersistence,
      }) as any),
      { initialProps: { selectedPath: '/tmp' } },
    );
    const handleCreateSession = hook.getCurrent().handleCreateSession as unknown as (
      options?: HandleCreateSessionOptions,
    ) => Promise<void>;
    let createPromise: Promise<void> | null = null;

    await act(async () => {
      createPromise = handleCreateSession({
        initialMessage: 'skip',
        afterCreated,
        onAfterCreatedSettled,
        deferAcceptedDraftClearToDocument: true,
      });
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(afterCreated).toHaveBeenCalledTimes(1);
    });

    await hook.rerender({ selectedPath: '/other' });
    await act(async () => {
      resolveAfterCreated?.();
      await createPromise;
    });

    expect(sessionSpawnNewRpcSpy).toHaveBeenCalledTimes(1);
    expect(onAfterCreatedSettled).toHaveBeenCalledTimes(1);
    expect(onAfterCreatedSettled).toHaveBeenCalledWith({ status: 'rejected' });
    expect(disableDraftPersistence).not.toHaveBeenCalled();
    expect(clearNewSessionDraftSpy).not.toHaveBeenCalled();
    await hook.unmount();
  });

  it('projects rejected when unmounted during the post-create follow-up', async () => {
    const { useCreateNewSession, sessionSpawnNewRpcSpy } = await setupHarness();
    let resolveAfterCreated: (() => void) | null = null;
    const afterCreated = vi.fn(() => new Promise<void>((resolve) => {
      resolveAfterCreated = resolve;
    }));
    const onAfterCreatedSettled = vi.fn();
    const hook = await renderHook(() => useCreateNewSession(buildCreateSessionHookParams() as any));
    const handleCreateSession = hook.getCurrent().handleCreateSession as unknown as (
      options?: HandleCreateSessionOptions,
    ) => Promise<void>;
    let createPromise: Promise<void> | null = null;

    await act(async () => {
      createPromise = handleCreateSession({
        initialMessage: 'skip',
        afterCreated,
        onAfterCreatedSettled,
      });
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(afterCreated).toHaveBeenCalledTimes(1);
    });

    await hook.unmount();
    await act(async () => {
      resolveAfterCreated?.();
      await createPromise;
    });

    expect(sessionSpawnNewRpcSpy).toHaveBeenCalledTimes(1);
    expect(onAfterCreatedSettled).toHaveBeenCalledTimes(1);
    expect(onAfterCreatedSettled).toHaveBeenCalledWith({ status: 'rejected' });
  });

  it('finishes post-create follow-up and clears the persisted draft without navigating when unmounted before tracked spawn settles', async () => {
    const {
      useCreateNewSession,
      sessionSpawnNewRpcSpy,
    } = await setupHarness({
      storageState: { sessions: { sess_detached: { id: 'sess_detached' } } },
    });
    const spawn = createDeferred<SessionSpawnNewResultV1>();
    sessionSpawnNewRpcSpy.mockReturnValueOnce(spawn.promise);
    const routerReplace = vi.fn();
    const afterCreated = vi.fn(async () => {});
    const draftScope = { serverId: 'server-a', accountId: 'account-a' };
    const draftId = 'detached-post-create-draft';
    const { getSessionComposerDraftSnapshot, writeNewSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
    writeNewSessionDraft({
      scope: draftScope,
      draftId,
      patch: { text: 'skip' },
      materializationIntent: 'userEdit',
    });
    const disableDraftPersistence = vi.fn();
    const hook = await renderHook(() => useCreateNewSession(buildCreateSessionHookParams({
      router: { push: vi.fn(), replace: routerReplace },
      draftScope,
      draftId,
      disableDraftPersistence,
    }) as any));
    let createPromise: Promise<void> | null = null;
    await act(async () => {
      createPromise = hook.getCurrent().handleCreateSession({
        initialMessage: 'skip',
        afterCreated,
      }) as unknown as Promise<void>;
      await Promise.resolve();
    });

    await vi.waitFor(() => {
      expect(sessionSpawnNewRpcSpy).toHaveBeenCalledTimes(1);
    });
    await hook.unmount();
    await act(async () => {
      spawn.resolve({
          type: 'success',
          disposition: 'created',
          sessionId: 'sess_detached',
          executionTarget: { serverId: 'server-a', machineId: 'm1' },
          organizationPlacement: { folderId: null, tagIds: [] },
          initialInput: { status: 'notRequested' },
      });
      await Promise.resolve();
      await Promise.resolve();
      await createPromise;
    });

    expect(afterCreated).toHaveBeenCalledTimes(1);
    expect(getSessionComposerDraftSnapshot(
      draftScope,
      { kind: 'newSession', draftId },
    )?.composer.text?.value ?? '').toBe('');
    expect(disableDraftPersistence).not.toHaveBeenCalled();
    expect(routerReplace).not.toHaveBeenCalled();
    await hook.unmount();
  });


  it.each(['accepted', 'unavailable', 'missing', 'failed'] as const)(
    'preserves canonical daemon custody across observer socket loss (%s)', async (operationState) => {
    const {
      useCreateNewSession,
      sessionSpawnNewRpcSpy,
    } = await setupHarness();
    const { markRpcRequestDisposition } = await import('@happier-dev/sync-client');
    const observer = createDeferred<never>();
    sessionSpawnNewRpcSpy.mockReturnValueOnce(observer.promise);
    const requestId = `request-owned-by-daemon-${operationState}`;
    const operationId = `operation-owned-by-daemon-${operationState}`;
    const setIsCreating = vi.fn();
    const onAfterCreatedSettled = vi.fn();
    const hook = await renderHook(() => useCreateNewSession(buildCreateSessionHookParams({
      setIsCreating,
      draftScope: { serverId: 'server-a', accountId: 'account-a' },
      launchUserAttemptId: requestId,
    }) as any));

    let createPromise: Promise<void> | null = null;
    await act(async () => {
      createPromise = hook.getCurrent().handleCreateSession({
        initialMessage: 'skip',
        onAfterCreatedSettled,
      }) as unknown as Promise<void>;
      await Promise.resolve();
    });
    await vi.waitFor(() => expect(sessionSpawnNewRpcSpy).toHaveBeenCalledTimes(1));

    const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
    if (operationState !== 'missing') {
      act(() => actionOperationStore.mergeSnapshots({ serverId: 'server-a', snapshots: [{
        version: 1,
        operationId,
        revision: 1,
        actionId: 'session.spawn_new',
        state: operationState === 'failed' ? 'failed' : 'accepted',
        scope: { accountId: 'account-a', machineId: 'm1' },
        title: 'Create session',
        requestId,
        createdAt: 1,
        cancellation: 'supported',
        ...(operationState === 'failed' ? {
          settledAt: 2, error: { errorCode: 'spawn_failed', error: 'spawn_failed' },
        } : {}),
      }] }));
      if (operationState === 'unavailable') {
        act(() => actionOperationStore.setMachineObservation({ serverId: 'server-a', machineId: 'm1' }, 'unavailable'));
      }
    }
    expect(sessionSpawnNewRpcSpy.mock.calls[0]?.[0].creationKey).toBe(`manual:${requestId}`);
    const { readManualSessionSpawnOperation } = await import('@/sync/domains/session/spawn/manualSessionSpawnOperation');
    const readOperation = () => readManualSessionSpawnOperation(
      { serverId: 'server-a', accountId: 'account-a' },
      requestId,
    );
    if (operationState === 'missing') expect(readOperation()).toBeNull();
    else expect(readOperation()).toMatchObject({ operationId, state: operationState === 'failed' ? 'failed' : 'accepted' });
    await hook.unmount();
    await act(async () => {
      // This is loss of an already-issued observation, not an unsent request
      // that the real transport may safely retry through another route.
      observer.reject(markRpcRequestDisposition(new Error('Socket not connected'), 'outcomeUnknown'));
      await createPromise;
    });

    expect(sessionSpawnNewRpcSpy).toHaveBeenCalledTimes(1);
    expect(modalAlertSpy).not.toHaveBeenCalled();
    if (operationState === 'accepted' || operationState === 'unavailable') {
      expect(onAfterCreatedSettled).not.toHaveBeenCalledWith({ status: 'rejected' });
      expect(readOperation()).toMatchObject({ operationId, state: 'accepted' });
    } else {
      expect(onAfterCreatedSettled).toHaveBeenCalledTimes(1);
      expect(onAfterCreatedSettled).toHaveBeenCalledWith({ status: 'rejected' });
      if (operationState === 'missing') expect(readOperation()).toBeNull();
      else expect(readOperation()).toMatchObject({ operationId, state: 'failed' });
    }
    actionOperationStore.reset();
    await hook.unmount();
  });

  it.each(['running', 'failed'] as const)('says why above the composer when the start is refused while its operation reads %s', async state => {
    const { useCreateNewSession, sessionSpawnNewRpcSpy } = await setupHarness();
    const requestId = 'request-refused-with-settled-operation';
    const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
    sessionSpawnNewRpcSpy.mockImplementationOnce(async () => {
      actionOperationStore.mergeSnapshots({ serverId: 'server-a', snapshots: [{
        version: 1, operationId: 'operation-refused', revision: 1, actionId: 'session.spawn_new', state,
        scope: { accountId: 'account-a', machineId: 'm1' }, title: 'Create session', requestId,
        createdAt: 1, cancellation: 'supported',
        ...(state === 'failed' ? { settledAt: 2, error: { errorCode: 'REMOTE_RATE_LIMITED', error: 'REMOTE_RATE_LIMITED' } } : { startedAt: 1 }),
      }] });
      // The Machine answers with the Action envelope of the refusal.
      return { ok: false, error: 'REMOTE_RATE_LIMITED', errorCode: 'REMOTE_RATE_LIMITED' } as never;
    });
    const hook = await renderHook(() => useCreateNewSession(buildCreateSessionHookParams({
      draftScope: { serverId: 'server-a', accountId: 'account-a' },
      launchUserAttemptId: requestId,
    }) as any));
    await act(async () => { await hook.getCurrent().handleCreateSession({ initialMessage: 'skip' }); });
    expect(hook.getCurrent().startFailureLine).toMatchObject({ text: 'projects.open.githubRateLimited' });
    actionOperationStore.reset();
    await hook.unmount();
  });

  it.each(['unmount', 'edit'] as const)('retains canonical custody when the observer retires during an accepted operation (%s)', async (retire) => {
    const { useCreateNewSession, sessionSpawnNewRpcSpy, actionOperationGetRpcSpy } = await setupHarness();
    const requestId = 'request-owned-by-accepted-operation';
    const operationId = 'accepted-operation-observer';
    const operationReply = createDeferred<ActionOperationGetV1Response>();
    actionOperationGetRpcSpy.mockReturnValueOnce(operationReply.promise);
    sessionSpawnNewRpcSpy.mockResolvedValueOnce({ type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' });
    const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
    const operation = {
      version: 1 as const, operationId, revision: 1, actionId: 'session.spawn_new', state: 'accepted' as const,
      scope: { accountId: 'account-a', machineId: 'm1' }, title: 'Create session', requestId,
      createdAt: 1, cancellation: 'supported' as const,
    };
    act(() => actionOperationStore.mergeSnapshots({ serverId: 'server-a', snapshots: [operation] }));
    const afterCreated = vi.fn();
    const onAfterCreatedSettled = vi.fn();
    const router = { push: vi.fn(), replace: vi.fn() };
    let launchIntentSignature = 'test-launch-intent';
    const hook = await renderHook(() => {
      const [isCreating, setIsCreating] = React.useState(false);
      const creator = useCreateNewSession(buildCreateSessionHookParams({
        router, launchUserAttemptId: requestId, launchIntentSignature, setIsCreating,
      }) as any);
      return { ...creator, isCreating };
    });
    let createPromise: Promise<void> | undefined;
    try {
      await act(async () => {
        createPromise = Promise.resolve(hook.getCurrent().handleCreateSession({ initialMessage: 'skip', afterCreated, onAfterCreatedSettled }));
        await Promise.resolve();
      });
      await vi.waitFor(() => expect(actionOperationGetRpcSpy).toHaveBeenCalledWith({ operationId, waitForTerminal: true }));
      expect(sessionSpawnNewRpcSpy.mock.calls[0]?.[0].creationKey).toBe(`manual:${requestId}`);
      expect(hook.getCurrent().isCreating).toBe(true);
      if (retire === 'unmount') {
        await hook.unmount();
      } else {
        launchIntentSignature = 'updated-launch-intent';
        await hook.rerender();
      }
      await act(async () => {
        operationReply.resolve(ActionOperationGetV1ResponseSchema.parse({ kind: 'found', operation: { ...operation, revision: 2, state: 'succeeded', startedAt: 1, settledAt: 2,
          result: { type: 'success', disposition: 'created', sessionId: 'pending-created-session',
            executionTarget: { serverId: 'server-a', machineId: 'm1' }, organizationPlacement: { folderId: null, tagIds: [] },
            initialInput: { status: 'notRequested' } },
        } }));
        await createPromise;
      });
      expect(sessionSpawnNewRpcSpy).toHaveBeenCalledTimes(1);
      expect(afterCreated).not.toHaveBeenCalled();
      expect(router.replace).not.toHaveBeenCalled();
      expect(modalAlertSpy).not.toHaveBeenCalled();
      expect(onAfterCreatedSettled).not.toHaveBeenCalledWith({ status: 'rejected' });
      if (retire === 'edit') expect(hook.getCurrent().isCreating).toBe(false);
      const { readManualSessionSpawnOperation } = await import('@/sync/domains/session/spawn/manualSessionSpawnOperation');
      expect(readManualSessionSpawnOperation({ serverId: 'server-a', accountId: 'account-a' }, requestId))
        // The unmounted launcher consumed nothing (asserted above); the canonical record keeps the
        // operation and mirrors its received terminal snapshot.
        .toMatchObject({ operationId, state: 'succeeded' });
    } finally {
      await hook.unmount();
      operationReply.resolve({ kind: 'not_found' });
      await createPromise;
      actionOperationStore.reset();
    }
  });

  it('shows daemon reachability guidance when Home cannot route session.spawn_new', async () => {
    const { useCreateNewSession, sessionSpawnNewRpcSpy } = await setupHarness();
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const activeServer = getActiveServerSnapshot();
    const accountToken = `header.${btoa(JSON.stringify({ sub: 'account-a' }))}.signature`;
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    expect(await TokenStorage.setCredentialsForServerUrl(
      activeServer.serverUrl,
      { serverId: activeServer.serverId },
      { token: accountToken },
    )).toBe(true);
    const fetchSpy = vi.fn(async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes('/v1/machines/m1')) {
        return Response.json({ machine: { id: 'm1', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER } });
      }
      if (url.includes('/v1/auth/ping')) {
        return Response.json({ ok: true });
      }
      return Response.json({
        features: {},
        capabilities: {
          accountStoredContentCompatibility: {
            v: 1,
            minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
            currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
            declarationTransport: 'http-header-and-socket-auth-v1',
          },
        },
      });
    });
    vi.stubGlobal('fetch', fetchSpy);
    sessionSpawnNewRpcSpy.mockRejectedValue(Object.assign(new Error('RPC method not available'), {
      rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
    }));
    scopedSocketEmitWithAckSpy.mockImplementation(async (_event, input) => {
      const request = input as Readonly<{ method: string; params: unknown }>;
      if (request.method === `m1:${RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT}`) {
        return { ok: true, result: createExistingSessionDirectoryPreflightResult(request.params) };
      }
      await sessionSpawnNewRpcSpy(SessionSpawnNewInputV2Schema.parse(request.params)).catch(() => undefined);
      return { ok: false, error: 'RPC method not available', errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE };
    });

    let handleCreateSession: null | (() => Promise<void>) = null;
    let startFailureLine: unknown = null;
    const machineEnvPresence: UseMachineEnvPresenceResult = {
      isPreviewEnvSupported: false,
      isLoading: false,
      meta: {},
      refreshedAt: null,
      refresh: () => {},
    };

    function Test() {
      const hook = useCreateNewSession({
        launchIntentSignature: 'test-launch-intent',
        router: { push: vi.fn(), replace: vi.fn() },
        selectedMachineId: 'm1',
        selectedPath: '/tmp',
        selectedMachine: createMachineFixture({ id: 'm1' }),
        setIsCreating: vi.fn(),
        setIsResumeSupportChecking: vi.fn(),
        selectedProfileId: null,
        profileMap: new Map(),
        agentType: 'codex' as any,
        permissionMode: 'default' as PermissionMode,
        modelMode: 'default' as ModelMode,
        acpSessionModeId: null,
        promptStore: createNewSessionPromptStore('hello'),
        resumeSessionId: '',
        agentNewSessionOptions: null,
        machineEnvPresence,
        secretBindingsByProfileId: {},
        selectedSecretIdByProfileIdByEnvVarName: {},
        sessionOnlySecretValueByProfileIdByEnvVarName: {},
        selectedMachineCapabilities: null,
        targetServerId: undefined,
        allowedTargetServerIds: ['server-a'],
      } as any);

      handleCreateSession = hook.handleCreateSession as () => Promise<void>;
      startFailureLine = hook.startFailureLine;
      return React.createElement('View');
    }

    await renderScreen(React.createElement(Test));

    await act(async () => {
      await handleCreateSession?.();
    });

    // Both active and scoped transports reach this daemon boundary. An issued
    // strict request is not replayed through an incidental alternative route.
    expect(sessionSpawnNewRpcSpy).toHaveBeenCalledTimes(1);
    for (const [event, input] of scopedSocketEmitWithAckSpy.mock.calls) {
      expect(event).toBe('rpc-call');
      // Socket.IO is the untyped transport boundary; payload schemas stay real.
      const request = input as Readonly<{ method: string; params: unknown }>;
      if (request.method === `m1:${RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT}`) {
        createExistingSessionDirectoryPreflightResult(request.params);
      } else {
        expect(request.method).toBe(`m1:${RPC_METHODS.SESSION_SPAWN_NEW}`);
        SessionSpawnNewInputV2Schema.parse(request.params);
      }
    }
    // The refusal keeps its Technical details action (e5c68e969e6), on the line above the composer.
    expect(startFailureLine).toMatchObject({ text: 'newSession.daemonRpcUnavailableBody',
      action: { label: 'common.retry' }, secondaryAction: { label: 'approvals.technicalDetails' } });
    expect(modalAlertSpy).not.toHaveBeenCalled();
    expect(await TokenStorage.removeCredentialsForServerUrl(
      activeServer.serverUrl,
      { serverId: activeServer.serverId },
    )).toBe(true);
  });

  it.each(['/swarm', '/crew'])('starts %s in Plan with ordinary first input, then launches the next draft normally', async (word) => {
    const { useCreateNewSession, sessionSpawnNewRpcSpy } = await setupHarness();
    const promptStore = createNewSessionPromptStore(word + ' prepare the winter sale');
    const params = buildCreateSessionHookParams({ promptStore });
    const mounted = await renderHook(() => useCreateNewSession(params as Parameters<typeof useCreateNewSession>[0]));
    await act(async () => { await mounted.getCurrent().handleCreateSession(); });
    expect(sessionSpawnNewRpcSpy, JSON.stringify(modalAlertSpy.mock.calls)).toHaveBeenLastCalledWith(expect.objectContaining({
      agentModeId: 'plan', initialInput: expect.objectContaining({ text: 'prepare the winter sale' }),
    }));
    const next = await renderHook(() => useCreateNewSession(buildCreateSessionHookParams({
      promptStore: createNewSessionPromptStore('another session'),
    }) as Parameters<typeof useCreateNewSession>[0]));
    await act(async () => { await next.getCurrent().handleCreateSession(); });
    expect(sessionSpawnNewRpcSpy).toHaveBeenLastCalledWith(expect.objectContaining({
      initialInput: expect.objectContaining({ text: 'another session' }),
    }));
    expect(sessionSpawnNewRpcSpy.mock.lastCall?.[0].agentModeId).toBeFalsy();
  });

  it('passes the prepared Plan-first text to deferred file admission', async () => {
    const { useCreateNewSession, sessionSpawnNewRpcSpy } = await setupHarness();
    const draft = '/crew read notes.txt';
    const mounted = await renderHook(() => useCreateNewSession(buildCreateSessionHookParams({
      promptStore: createNewSessionPromptStore(draft),
    }) as Parameters<typeof useCreateNewSession>[0]));
    const afterCreated = vi.fn();
    await act(async () => {
      await mounted.getCurrent().handleCreateSession({
        initialMessage: 'skip',
        firstTurnComposerInput: { text: draft, prepareText: text => text },
        afterCreated,
      });
    });
    expect(sessionSpawnNewRpcSpy).toHaveBeenCalledWith(expect.objectContaining({ agentModeId: 'plan' }));
    expect(sessionSpawnNewRpcSpy.mock.lastCall?.[0].initialInput).toBeUndefined();
    expect(afterCreated).toHaveBeenCalledWith(expect.objectContaining({ planFirstText: 'read notes.txt' }));
  });

  it('keeps the submitted alias when the selected Agent declares no Plan mode', async () => {
    const { useCreateNewSession, sessionSpawnNewRpcSpy } = await setupHarness();
    const text = '/crew read notes.txt';
    const promptStore = createNewSessionPromptStore(text);
    const params = buildCreateSessionHookParams({ promptStore });
    const mounted = await renderHook(() => useCreateNewSession({
      ...params, sessionModeDescriptor: null,
    } as Parameters<typeof useCreateNewSession>[0]));
    await act(async () => { await mounted.getCurrent().handleCreateSession(); });
    expect(sessionSpawnNewRpcSpy).not.toHaveBeenCalled();
    expect(promptStore.getPrompt()).toBe(text);
  });

  it('keeps an empty Plan-first draft without launching', async () => {
    const { useCreateNewSession, sessionSpawnNewRpcSpy } = await setupHarness();
    const promptStore = createNewSessionPromptStore('/swarm');
    const params = buildCreateSessionHookParams({ promptStore });
    const mounted = await renderHook(() => useCreateNewSession(params as Parameters<typeof useCreateNewSession>[0]));
    await act(async () => { await mounted.getCurrent().handleCreateSession(); });
    expect(sessionSpawnNewRpcSpy).not.toHaveBeenCalled();
    expect(promptStore.getPrompt()).toBe('/swarm');
  });

  it('carries agent mode through the strict V2 Action for staticAgentModes (Claude)', async () => {
    const { useCreateNewSession, sessionSpawnNewRpcSpy, publishModeSpy, sendMessageSpy } = await setupHarness();
    // Claude installs through its vendor's recipe: Create asks once before an Agent the Machine lacks.
    modalConfirmSpy.mockResolvedValueOnce(true);

    let handleCreateSession: null | (() => Promise<void>) = null;
    const settings = { experiments: false } as unknown as Settings;
    const machineEnvPresence: UseMachineEnvPresenceResult = {
      isPreviewEnvSupported: false,
      isLoading: false,
      meta: {},
      refreshedAt: null,
      refresh: () => {},
    };

    function Test() {
      const hook = useCreateNewSession({
        launchIntentSignature: 'test-launch-intent',
        router: { push: vi.fn(), replace: vi.fn() },
        selectedMachineId: 'm1',
        selectedPath: '/tmp',
        selectedMachine: createMachineFixture({ id: 'm1' }),
        setIsCreating: vi.fn(),
        setIsResumeSupportChecking: vi.fn(),
        selectedProfileId: null,
        profileMap: new Map(),
        agentType: 'claude' as any,
        permissionMode: 'default' as PermissionMode,
        modelMode: 'default' as ModelMode,
        acpSessionModeId: 'plan',
        promptStore: createNewSessionPromptStore('hello'),
        resumeSessionId: '',
        agentNewSessionOptions: null,
        machineEnvPresence,
        secretBindingsByProfileId: {},
        selectedSecretIdByProfileIdByEnvVarName: {},
        sessionOnlySecretValueByProfileIdByEnvVarName: {},
        selectedMachineCapabilities: null,
        targetServerId: undefined,
        allowedTargetServerIds: ['server-a'],
      } as any);

      handleCreateSession = hook.handleCreateSession as () => Promise<void>;
      return React.createElement('View');
    }

    await renderScreen(React.createElement(Test));

    await act(async () => {
      await handleCreateSession?.();
    });

    expect(publishModeSpy).not.toHaveBeenCalled();
    expect(sessionSpawnNewRpcSpy).toHaveBeenCalledWith(expect.objectContaining({
      agentModeId: 'plan',
    }));
    expect(sendMessageSpy).not.toHaveBeenCalled();
  });

  it('carries agent mode through the strict V2 Action for Codex', async () => {
    const { useCreateNewSession, sessionSpawnNewRpcSpy, publishModeSpy, sendMessageSpy } = await setupHarness();

    let handleCreateSession: null | (() => Promise<void>) = null;
    const settings = { codexBackendMode: 'appServer' } as unknown as Settings;
    (await import('@/sync/domains/state/storageStore')).storage.getState().applySettingsLocal(settings);
    const machineEnvPresence: UseMachineEnvPresenceResult = {
      isPreviewEnvSupported: false,
      isLoading: false,
      meta: {},
      refreshedAt: null,
      refresh: () => {},
    };

    function Test() {
      const hook = useCreateNewSession({
        launchIntentSignature: 'test-launch-intent',
        router: { push: vi.fn(), replace: vi.fn() },
        selectedMachineId: 'm1',
        selectedPath: '/tmp',
        selectedMachine: createMachineFixture({ id: 'm1' }),
        setIsCreating: vi.fn(),
        setIsResumeSupportChecking: vi.fn(),
        selectedProfileId: null,
        profileMap: new Map(),
        agentType: 'codex' as any,
        permissionMode: 'default' as PermissionMode,
        modelMode: 'default' as ModelMode,
        acpSessionModeId: 'plan',
        promptStore: createNewSessionPromptStore('hello'),
        resumeSessionId: '',
        agentNewSessionOptions: null,
        machineEnvPresence,
        secretBindingsByProfileId: {},
        selectedSecretIdByProfileIdByEnvVarName: {},
        sessionOnlySecretValueByProfileIdByEnvVarName: {},
        selectedMachineCapabilities: null,
        targetServerId: undefined,
        allowedTargetServerIds: ['server-a'],
      } as any);

      handleCreateSession = hook.handleCreateSession as () => Promise<void>;
      return React.createElement('View');
    }

    await renderScreen(React.createElement(Test));

    await act(async () => {
      await handleCreateSession?.();
    });

    expect(publishModeSpy).not.toHaveBeenCalled();
    expect(sessionSpawnNewRpcSpy).toHaveBeenCalledWith(expect.objectContaining({
      agentModeId: 'plan',
    }));
    expect(sendMessageSpy).not.toHaveBeenCalled();
  });

  it('carries transient ACP config option overrides through the strict V2 Action and keeps the Modes the Agent reported', async () => {
    const { useCreateNewSession, sessionSpawnNewRpcSpy, sendMessageSpy, sessionMetadataWrites } = await setupHarness();

    let handleCreateSession: null | (() => Promise<void>) = null;
    const settings = { codexBackendMode: 'appServer' } as unknown as Settings;
    (await import('@/sync/domains/state/storageStore')).storage.getState().applySettingsLocal(settings);
    const machineEnvPresence: UseMachineEnvPresenceResult = {
      isPreviewEnvSupported: false,
      isLoading: false,
      meta: {},
      refreshedAt: null,
      refresh: () => {},
    };

    function Test() {
      const hook = useCreateNewSession({
        launchIntentSignature: 'test-launch-intent',
        router: { push: vi.fn(), replace: vi.fn() },
        selectedMachineId: 'm1',
        selectedPath: '/tmp',
        selectedMachine: createMachineFixture({ id: 'm1' }),
        setIsCreating: vi.fn(),
        setIsResumeSupportChecking: vi.fn(),
        selectedProfileId: null,
        profileMap: new Map(),
        agentType: 'codex' as any,
        permissionMode: 'default' as PermissionMode,
        modelMode: 'default' as ModelMode,
        acpSessionModeId: null,
        sessionConfigOptionOverrides: {
          v: 1,
          updatedAt: 123,
          overrides: {
            speed: { updatedAt: 123, value: 'fast' },
          },
        },
        preflightSessionModes: { availableModes: [{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan' }] },
        promptStore: createNewSessionPromptStore('hello'),
        resumeSessionId: '',
        agentNewSessionOptions: null,
        machineEnvPresence,
        secretBindingsByProfileId: {},
        selectedSecretIdByProfileIdByEnvVarName: {},
        sessionOnlySecretValueByProfileIdByEnvVarName: {},
        selectedMachineCapabilities: null,
        targetServerId: undefined,
        allowedTargetServerIds: ['server-a'],
      } as any);

      handleCreateSession = hook.handleCreateSession as () => Promise<void>;
      return React.createElement('View');
    }

    await renderScreen(React.createElement(Test));

    await act(async () => {
      await handleCreateSession?.();
    });

    expect(sessionSpawnNewRpcSpy).toHaveBeenCalledWith(expect.objectContaining({
      configuration: expect.objectContaining({
        options: expect.objectContaining({
          speed: { updatedAtMs: 123, value: 'fast' },
        }),
      }),
    }));
    expect(sendMessageSpy).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(sessionMetadataWrites.map(body => JSON.parse(body).ownerMetadata?.v?.runtime?.sessionModesV2)).toContainEqual({
      v: 2, agentId: 'codex', updatedAt: expect.any(Number), currentModeId: null,
      availableModes: [{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan' }],
    }));
  });

  it.each([
    { scopedMode: null, focusedMode: 'acp', withSnapshot: true },
    { scopedMode: 'acp', focusedMode: 'appServer', withSnapshot: true },
    { scopedMode: null, focusedMode: 'acp', withSnapshot: false },
  ] as const)('launches Codex with the destination Home preference ($scopedMode, snapshot $withSnapshot)', async ({ scopedMode, focusedMode, withSnapshot }) => {
    const { useCreateNewSession, sessionSpawnNewRpcSpy, seedTemporaryDestination, destinationPluginSettingsReads } = await setupHarness({
      storageState: { settings: { codexBackendMode: focusedMode } },
      destinationCodexSettings: { scopedMode, ...(withSnapshot ? { reasoningSummaries: 'disabled' } : {}) },
    });
    const { NewSessionEmbeddedHostProvider } = await import('../navigation/newSessionHost');
    const target = await seedTemporaryDestination('sess_new', 'srv_codex_destination');
    const { saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
    const { settingsParse } = await import('@/sync/domains/settings/settings');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { getBundledAgentDeclaration } = await import('@/agents/registry/registryCore');
    const { useAgentScopedPluginSettingsSnapshot } = await import('@/agents/registry/useAgentScopedPluginSettingsSnapshot');
    const { publishDaemonMergedProjectionInputs } = await import('@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters');
    const { PluginProjectionV2Schema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
    const declaration = getBundledAgentDeclaration('codex')!;
    const group = declaration.accountSettings.find(group => group.fields.some(field => field.id === 'codexBackendMode'))!;
    const fields = group.fields.filter(field => field.id === 'codexBackendMode' || field.id === 'codexReasoningSummaries');
    const agentId = `${declaration.identity.pluginId}/${declaration.identity.localId}`;
    const projectionInputs = publishDaemonMergedProjectionInputs({ projection: PluginProjectionV2Schema.parse({
      v: 2, generation: 1,
      installedPackagesById: { [declaration.identity.pluginId]: {
        id: declaration.identity.pluginId, enabled: true, displayName: 'Codex',
        source: { kind: 'builtin', locator: declaration.identity.pluginId },
      } },
      settingsById: { [group.id]: {
        id: group.id, pluginId: declaration.identity.pluginId, version: group.version, title: group.title,
        scope: { kind: 'account' }, presentation: group.presentation, target: { kind: 'agent', agent: declaration.identity },
        fields: fields.map(field => ({ id: field.id, kind: 'settings.field', version: '1', valueSchema: field.schema,
          valueType: 'string', control: 'select', secretCustody: null, displayKey: field.title, defaultValue: field.default,
          ...(field.levels ? { levels: field.levels } : {}) })),
      } },
    }) });
    const { storage } = await import('@/sync/domains/state/storageStore');
    const focused = storage.getState();
    focused.applySettings(settingsParse({ ...focused.settings, codexBackendMode: focusedMode }), (focused.settingsVersion ?? 0) + 1);
    expect((storage.getState().settings as Record<string, unknown>).codexBackendMode).toBe(focusedMode);
    saveAccountSettings(target, settingsParse({ codexBackendMode: 'appServer' }), 2);
    const captured = await captureLazyActionAccountContext(target.serverId);
    try {
      const params = buildCreateSessionHookParams({ targetServerId: target.serverId,
        allowedTargetServerIds: [target.serverId], targetAccountScope: target });
      const host: React.ComponentProps<typeof NewSessionEmbeddedHostProvider>['host'] = {
        params: {}, demanded: true, targetServerId: target.serverId,
        setParams: vi.fn(), openDraft: vi.fn(), onHandedOff: vi.fn(),
        executeSpawnAction: async input => ({
          ok: true, result: await sessionSpawnNewRpcSpy(SessionSpawnNewInputV2Schema.parse(input)),
        }),
      };
      const hook = await renderHook(() => {
        const pluginSettings = useAgentScopedPluginSettingsSnapshot({ agentId, projectionInputs, machineId: 'm1',
          serverId: target.serverId, accountLifetime: captured.accountLifetime, enabled: true });
        return { pluginSettings, launch: useCreateNewSession({ ...params, pluginSettings: withSnapshot ? pluginSettings.snapshot : undefined } as never) };
      }, { wrapper: ({ children }: React.PropsWithChildren) =>
        React.createElement(NewSessionEmbeddedHostProvider, { host, children }) });
      try {
        await vi.waitFor(() => expect(hook.getCurrent().pluginSettings.ready).toBe(true));
        expect(hook.getCurrent().pluginSettings.snapshot?.account?.codexBackendMode).toBe(scopedMode ?? 'appServer');
        if (withSnapshot) {
          const { prepareBorrowedAgentAccountSettings } = await import('@/sync/ops/actions/prepareBorrowedAgentAccountSettings');
          const { buildManagedSessionDefaultsContext } = await import('@happier-dev/protocol/teams/managedDefaults');
          const settings = { agent: declaration.identity, mounted: hook.getCurrent().pluginSettings.startSettingsSource,
            defaults: { context: buildManagedSessionDefaultsContext({}), authoredChoices: {} } };
          expect(destinationPluginSettingsReads).toHaveLength(1);
          await expect(prepareBorrowedAgentAccountSettings({ ...settings, scope: target })).resolves.toMatchObject({
            agent: declaration.identity, decisions: { codexReasoningSummaries: { decision: { source: 'member', status: 'available' }, value: 'disabled' } },
          });
          await expect(prepareBorrowedAgentAccountSettings({ ...settings, scope: { ...target, accountId: 'account-a' } })).resolves.toMatchObject({
            agent: declaration.identity, decisions: { codexReasoningSummaries: { decision: { source: 'member', status: 'unavailable' }, value: 'default' } },
          });
          expect(destinationPluginSettingsReads).toHaveLength(1);
        }
        await act(async () => { await hook.getCurrent().launch.handleCreateSession(); });
        expect(sessionSpawnNewRpcSpy).toHaveBeenCalledWith(expect.objectContaining({
          executionTarget: { serverId: target.serverId, machineId: 'm1' },
          configuration: expect.objectContaining({ options: expect.objectContaining({
            codexBackendMode: expect.objectContaining({ value: scopedMode ?? 'appServer' }),
          }) }),
        }));
      } finally { await hook.unmount(); }
    } finally { captured.dispose(); }
  });

  it('carries the descriptor-owned Codex backend mode through strict V2 configuration', async () => {
    const { useCreateNewSession, sessionSpawnNewRpcSpy } = await setupHarness();

    let handleCreateSession: null | (() => Promise<void>) = null;
    const settings = {} as Settings;
    const machineEnvPresence: UseMachineEnvPresenceResult = {
      isPreviewEnvSupported: false,
      isLoading: false,
      meta: {},
      refreshedAt: null,
      refresh: () => {},
    };

    function Test() {
      const hook = useCreateNewSession({
        launchIntentSignature: 'test-launch-intent',
        router: { push: vi.fn(), replace: vi.fn() },
        selectedMachineId: 'm1',
        selectedPath: '/tmp',
        selectedMachine: createMachineFixture({ id: 'm1' }),
        setIsCreating: vi.fn(),
        setIsResumeSupportChecking: vi.fn(),
        pluginSettings: { account: { codexBackendMode: 'acp' } },
        selectedProfileId: null,
        profileMap: new Map(),
        agentType: 'codex' as any,
        permissionMode: 'default' as PermissionMode,
        modelMode: 'default' as ModelMode,
        acpSessionModeId: null,
        promptStore: createNewSessionPromptStore('hello'),
        resumeSessionId: '',
        agentNewSessionOptions: null,
        machineEnvPresence,
        secretBindingsByProfileId: {},
        selectedSecretIdByProfileIdByEnvVarName: {},
        sessionOnlySecretValueByProfileIdByEnvVarName: {},
        selectedMachineCapabilities: null,
        targetServerId: undefined,
        allowedTargetServerIds: ['server-a'],
      } as any);

      handleCreateSession = hook.handleCreateSession as () => Promise<void>;
      return React.createElement('View');
    }

    await renderScreen(React.createElement(Test));

    await act(async () => {
      await handleCreateSession?.();
    });

    expect(sessionSpawnNewRpcSpy).toHaveBeenCalledWith(expect.objectContaining({
      configuration: expect.objectContaining({
        options: expect.objectContaining({
          codexBackendMode: expect.objectContaining({
            value: 'acp',
            updatedAtMs: expect.any(Number),
          }),
        }),
      }),
    }));
  });

  it('expands prompt templates before admitting the initial input in the strict V2 Action', async () => {
    const { useCreateNewSession, sessionSpawnNewRpcSpy, sendMessageSpy } = await setupHarness({
      promptTemplateBehavior: 'insert_and_send',
    });

    let handleCreateSession: null | (() => Promise<void>) = null;
    const { storage } = await import('@/sync/domains/state/storageStore');
    const settings = storage.getState().settings;
    const machineEnvPresence: UseMachineEnvPresenceResult = {
      isPreviewEnvSupported: false,
      isLoading: false,
      meta: {},
      refreshedAt: null,
      refresh: () => {},
    };

    function Test() {
      const hook = useCreateNewSession({
        launchIntentSignature: 'test-launch-intent',
        router: { push: vi.fn(), replace: vi.fn() },
        selectedMachineId: 'm1',
        selectedPath: '/tmp',
        selectedMachine: createMachineFixture({ id: 'm1' }),
        setIsCreating: vi.fn(),
        setIsResumeSupportChecking: vi.fn(),
        selectedProfileId: null,
        profileMap: new Map(),
        agentType: 'codex' as any,
        permissionMode: 'default' as PermissionMode,
        modelMode: 'default' as ModelMode,
        acpSessionModeId: null,
        promptStore: createNewSessionPromptStore('/qa-check this is a UI QA check'),
        resumeSessionId: '',
        agentNewSessionOptions: null,
        machineEnvPresence,
        secretBindingsByProfileId: {},
        selectedSecretIdByProfileIdByEnvVarName: {},
        sessionOnlySecretValueByProfileIdByEnvVarName: {},
        selectedMachineCapabilities: null,
        targetServerId: undefined,
        allowedTargetServerIds: ['server-a'],
      } as any);

      handleCreateSession = hook.handleCreateSession as () => Promise<void>;
      return React.createElement('View');
    }

    await renderScreen(React.createElement(Test));

    await act(async () => {
      await handleCreateSession?.();
    });

    expect(sessionSpawnNewRpcSpy).toHaveBeenCalledWith(expect.objectContaining({
      initialInput: expect.objectContaining({
        text: 'Expanded QA Template\n\nthis is a UI QA check',
      }),
    }));
    expect(sendMessageSpy).not.toHaveBeenCalled();
  });

  it('inserts prompt templates without creating a new session when behavior is insert', async () => {
    const { useCreateNewSession, sessionSpawnNewRpcSpy, sendMessageSpy } = await setupHarness({
      promptTemplateBehavior: 'insert',
    });

    let handleCreateSession: null | (() => Promise<void>) = null;
    const setSessionPrompt = vi.fn();
    const { storage } = await import('@/sync/domains/state/storageStore');
    const settings = storage.getState().settings;
    const machineEnvPresence: UseMachineEnvPresenceResult = {
      isPreviewEnvSupported: false,
      isLoading: false,
      meta: {},
      refreshedAt: null,
      refresh: () => {},
    };

    function Test() {
      const hook = useCreateNewSession({
        launchIntentSignature: 'test-launch-intent',
        router: { push: vi.fn(), replace: vi.fn() },
        selectedMachineId: 'm1',
        selectedPath: '/tmp',
        selectedMachine: createMachineFixture({ id: 'm1' }),
        setIsCreating: vi.fn(),
        setIsResumeSupportChecking: vi.fn(),
        selectedProfileId: null,
        profileMap: new Map(),
        agentType: 'codex' as any,
        permissionMode: 'default' as PermissionMode,
        modelMode: 'default' as ModelMode,
        acpSessionModeId: null,
        promptStore: createNewSessionPromptStore('/qa-check this is a UI QA check'),
        setSessionPrompt,
        resumeSessionId: '',
        agentNewSessionOptions: null,
        machineEnvPresence,
        secretBindingsByProfileId: {},
        selectedSecretIdByProfileIdByEnvVarName: {},
        sessionOnlySecretValueByProfileIdByEnvVarName: {},
        selectedMachineCapabilities: null,
        targetServerId: undefined,
        allowedTargetServerIds: ['server-a'],
      } as any);

      handleCreateSession = hook.handleCreateSession as () => Promise<void>;
      return React.createElement('View');
    }

    await renderScreen(React.createElement(Test));

    await act(async () => {
      await handleCreateSession?.();
    });

    expect(setSessionPrompt).toHaveBeenCalledWith('Expanded QA Template\n\nthis is a UI QA check');
    expect(sessionSpawnNewRpcSpy).not.toHaveBeenCalled();
    expect(sendMessageSpy).not.toHaveBeenCalled();
  });
});

/**
 * Render-to-spawn parity for an INSTALLED (non-bundled) Agent.
 *
 * The composer renders an installed Agent's declared new-session options from
 * the descriptor its machine projected (proved descriptor-side in
 * `registryUiBehavior.externalAgentParity.test.ts`). This is the other half:
 * the spawn envelope has to be built for that same Agent, on that same machine.
 * An Agent whose options are rendered and then dropped before
 * `session.spawn_new` is assembled silently launches with a configuration the
 * user did not choose.
 */
describe('useCreateNewSession (installed Agent render-to-spawn parity)', () => {
  const EXTERNAL_AGENT_ID = 'acme.review.agent';

  beforeEach(() => {
    modalAlertSpy.mockReset();
    modalAlertAsyncSpy.mockReset();
    modalConfirmSpy.mockReset();
    modalConfirmSpy.mockResolvedValue(false);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('spawns an installed Agent with the options it declared, resolved on the selected machine', async () => {
    const { useCreateNewSession, sessionSpawnNewRpcSpy } = await setupHarness();

    const {
      clearProjectedAgentUiBehaviorDescriptors,
      publishProjectedAgentUiBehaviorDescriptors,
    } = await import('@/agents/registry/agentUiBehaviorProjection');
    publishProjectedAgentUiBehaviorDescriptors({
      machineId: 'm1',
      descriptorsByAgentId: {
        [EXTERNAL_AGENT_ID]: {
          kind: 'plugin.ui.v1',
          pluginId: 'acme.tools',
          agentId: EXTERNAL_AGENT_ID,
          version: 1,
          behavior: {
            newSession: {
              agentOptions: [{ key: 'allowIndexing', kind: 'boolean', spawnConfigOption: true }],
            },
          },
        },
      },
    });

    const hook = await renderHook(() => useCreateNewSession(buildCreateSessionHookParams({
      agentType: EXTERNAL_AGENT_ID,
      runtimeCarrierAgentId: EXTERNAL_AGENT_ID,
      agentNewSessionOptions: { allowIndexing: true },
      promptStore: createNewSessionPromptStore('hello'),
      // The daemon projection is what makes an installed Agent addressable at
      // the strict Action boundary; without it there is no Agent to spawn.
      daemonMergedProjectionInputs: {
        mergedBackendProjectionById: {},
        mergedProviderProjectionById: {
          [EXTERNAL_AGENT_ID]: {
            agentId: EXTERNAL_AGENT_ID,
            identity: { pluginId: 'acme.tools', localId: 'review-agent' },
          },
        },
      },
    }) as any));
    const handleCreateSession = hook.getCurrent().handleCreateSession as unknown as (
      options?: HandleCreateSessionOptions,
    ) => Promise<void>;

    await act(async () => {
      await handleCreateSession({ initialMessage: 'skip' });
    });

    expect(sessionSpawnNewRpcSpy).toHaveBeenCalledWith(expect.objectContaining({
      configuration: expect.objectContaining({
        options: expect.objectContaining({
          allowIndexing: expect.objectContaining({ value: true }),
        }),
      }),
    }));
    clearProjectedAgentUiBehaviorDescriptors();
    await hook.unmount();
  }, 300_000);
});
