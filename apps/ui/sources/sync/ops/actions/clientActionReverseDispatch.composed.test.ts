import * as React from 'react';
import type { Socket } from 'socket.io-client';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { ScopeActionOutputSchemas } from '@happier-dev/protocol/actions/scopeActionFamily';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createActionExecutor} from '@happier-dev/protocol/actions/actionExecutor';
import { type ActionExecutorDeps} from '@happier-dev/protocol/actions/executor/types';
import { RPC_METHODS} from '@happier-dev/protocol/rpc/methods';
import { sessionUiActionClientRpcMethod, SIDE_CHAT_CURRENT_UI_CLIENT_RPC_METHOD, UiActionChildExecuteRequestV1Schema, UiActionDispatchRequestV1Schema} from '@happier-dev/protocol/actions/clientDispatchV1';
import { ACTION_INVOKE_ACTION_ID_V1, ActionIdSchema, BILLING_REFRESH_ACTION_ID_V1, CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID, CURRENT_UI_CONTEXT_READ_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { SessionAuthoringOpenResultV1Schema } from '@happier-dev/protocol/plugins/ui';
import { SESSION_CONSUMPTION_REPLACE_EVENT, SessionConsumptionReplaceV1Schema } from '@happier-dev/protocol/sessions';
import { SessionResumeRequestV1Schema } from '@happier-dev/protocol/sessions/control/sessionResumeRequestV1';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineActivityForTest } from '@/dev/testkit/harness/machinePresence';
import { createSessionFixture, createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { buildSessionDetailAccessProjectionQuery } from '@/sync/api/session/sessionDetailAccessProjection';
import { SessionMetadataTuplePatchV1Schema, SessionMetadataTuplePatchSuccessV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { voiceSettingsParse } from '@/sync/domains/settings/voiceSettings';
import { voiceSessionBindingStore } from '@/voice/binding/voiceConversationBindingStore';
import { createLocalConversationVoiceAdapter } from '@/voice/adapters/localConversation/localConversationAdapter';
import { getVoiceAdapterRegistry, registerVoiceAdapters } from '@/voice/session/voiceAdapterRegistry';
import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import { pressTestInstanceAsync, renderScreen } from '@/dev/testkit/render/renderScreen';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import type { SessionSelectionPageReader } from '@/components/sessions/selection/readSessionSelectionPage';
import type { CurrentUiContextReader } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import type { PluginUiContributionOriginV1 } from '@/sync/domains/plugins/ui/projectionOrigins';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowReadRequestV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { TEAM_SETUP_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/teams/actionIdsV1';
import { seedAdmittedArtifactRows } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createEmptyActionAutomationPortV1 } from '../../../../../../packages/protocol/src/actions/executor/actionAutomationAdmission.testkit';
import { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID } from '../../../../../../packages/plugins/social/src/actionIds';
import { machineAdministrationTargetPreferencesFixture, readMachineAdministrationTargetPreferencesFixture } from '@/dev/testkit/fixtures/machineAdministrationFixture';

const navigation = vi.hoisted(() => ({ push: vi.fn(), segments: [] as string[], sessionId: '' }));
// The cross-package daemon dispatcher can import Socket before the UI installs
// its transport; every consumer must retain the same canonical boundary.
vi.mock('socket.io-client', async (importOriginal) =>
  (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock({ router: navigation, segments: () => navigation.segments,
    params: () => navigation.sessionId ? { id: navigation.sessionId } : {} }).module;
});

const clientSockets: Socket[] = [];
let configureSideChatSocket: ((socket: Socket) => void) | undefined;
let answerDaemonRpc: (method: string, params: unknown, serverUrl: string | undefined) => unknown;
installDisconnectedServerSocketBoundary((socket, serverUrl) => {
  clientSockets.push(socket);
  // The real scoped-RPC pool can retain a socket across test Account restores.
  // This Home accepts every dial; individual daemon methods answer below.
  configureConnectedServerSocketBoundary(socket);
  socket.timeout = vi.fn<typeof socket.timeout>(() => socket);
  // Retain real Socket listeners for the reverse receiver above; only the
  // external daemon's outgoing RPC acknowledgement is synthetic.
  socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(async (event, payload: unknown) => {
    if (event === SESSION_CONSUMPTION_REPLACE_EVENT) return { ok: true, ...SessionConsumptionReplaceV1Schema.parse(payload) };
    if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
    if (!payload || typeof payload !== 'object' || !('method' in payload)
      || typeof payload.method !== 'string' || !('params' in payload)) throw new Error('Malformed daemon RPC');
    return { ok: true, result: await answerDaemonRpc(payload.method, payload.params, serverUrl) };
  });
  const auth = socket.auth;
  if (typeof auth === 'object' && auth.clientType === 'user-scoped' && auth.clientPurpose === 'sync') {
    configureSideChatSocket?.(socket);
  }
});
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { storage } = await import('@/sync/domains/state/storage');
const { apiSocket } = await import('@/sync/api/session/apiSocket');
await loadSyncSingletonForTests();
const { createFindSurfaceRegistry } = await import('@/keyboard/findSurfaceRegistry');
const { registerFindActionRuntime } = await import('@/keyboard/findActionRuntime');
const { registerPendingNavigationRuntime } = await import('@/activity/source/pendingNavigationRuntime');
const { registerMountedWorkspaceAction } = await import('@/components/appShell/workspace/workspaceActionRuntime');
const { createWorkspaceState, createWorkspaceEmptyTab } = await import('@/components/appShell/workspace/workspaceState');
const { projectWorkspaceTabsList } = await import('@/components/appShell/workspace/workspaceActions');
const { createClientActionReverseDispatcher } = await import('../../../../../cli/src/session/actions/clientActionReverseDispatch');
const { listNewSessionDraftProjections } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
const { readNewSessionDraftProjectionFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
const { createUiClientActionReverseHandler } = await import('./clientActionReverseDispatch');
const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
const { clearMachineRequestReachabilityForTest } = await import('@/sync/domains/machines/reachability/machineReachability');
const releases: (() => void)[] = [];
let serverId: string;
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;
beforeEach(async () => {
  navigation.segments = [];
  navigation.sessionId = '';
  clientSockets.length = 0;
  answerDaemonRpc = () => { throw Object.assign(new Error('RPC method not available'), { code: 'RPC_METHOD_NOT_AVAILABLE' }); };
  await homes.reset();
  serverId = await homes.addHome({ name: 'Home', serverUrl: 'https://relay.test', accountId: 'relay-account' });
  // Let the real Sync bootstrap settle against the same external Session facts
  // used by the tests; an unclaimed active census is not an older Home here.
  const sessions = createSessionMetadataHttpBoundary(() => Object.fromEntries(
    Object.entries(storage.getState().sessions).filter(([, session]) => session.serverId === serverId)));
  for (const path of ['/v2/sessions', '/v2/sessions/active', '/v2/session-organization']) {
    homes.answer(serverId, `GET ${path}`, { select: async () => {
      const response = sessions.handle(new URL(path, 'https://relay.test'));
      if (!response) throw new Error(`Missing Session bootstrap fixture: ${path}`);
      return { status: response.status, body: await response.json() };
    } });
  }
  for (const path of ['/v2/sessions/metadata-upgrades', AUTOMATION_ACTION_INDEX_HTTP_PATH_V1]) {
    homes.answer(serverId, `GET ${path}`, { select: async () => {
      const response = createEmptyAccountBootstrapHttpResponse(path);
      if (!response) throw new Error(`Missing empty Account fixture: ${path}`);
      return { body: await response.json() };
    } });
  }
  connection = await restoreServerAccountForTest({ serverUrl: 'https://relay.test', accountId: 'relay-account', request: homes.request });
  installHomeGovernanceBoundaries(homes);
  const features = createRootLayoutFeaturesResponse();
  if (!tryWriteServerEnabledBitInPlace(features, 'sessions.following', true)) throw new Error('Following feature is undeclared');
  homes.answer(serverId, '/v1/features', { body: features });
  homes.answer(serverId, '/v1/features/authenticated', { body: features });
  const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
  primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
  storage.setState({ settings: { ...storage.getState().settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1 }) } });
  // Restoring the Account withdraws its Machines' presence as module state; each test seeds its own Machines as live.
  clearMachineRequestReachabilityForTest();
});
afterEach(async () => {
  for (const release of releases.splice(0)) release();
  standardCleanup();
  if (connection) { await connection.dispose(); connection = null; installHomeGovernanceBoundaries(homes); }
});

describe('admitted app Actions and daemon-to-app continuations', () => {
  it('returns a refunded Team checkout refusal in the receipt shape the requesting Machine accepts', async () => {
    const receipt = { ok: true, checkoutReceipt: { status: 'refused', reason: 'checkout_failed' } };
    homes.answer(serverId, 'POST /v1/billing/refresh', { body: { ...receipt, checkoutRefunded: true } });
    const receive = createUiClientActionReverseHandler({ serverId, accountId: 'relay-account', isCurrent: () => true });
    const input = { teamId: 'blue-team', checkoutId: 'c505e71d-4c29-4045-86aa-ec921383884a' };
    const result = await receive({ v: 1, actionId: BILLING_REFRESH_ACTION_ID_V1, input,
      context: { surface: 'cli', authority: 'present_user' } }, { signal: new AbortController().signal });
    expect(result).toEqual({ v: 1, execution: { ok: true, result: receipt } });
    expect(homes.requestsFor('/v1/billing/refresh').map(request => request.input)).toEqual([input]);
  });

  it('returns the mounted Social edit to its Session when the Machine is explicitly selected', async () => {
    const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
    const { SideChatHost } = await import('@/components/sessions/sideChat/SideChatHost');
    const { useSideChat } = await import('@/components/sessions/sideChat/SideChatProvider');
    const { NewSessionEmbeddedHostProvider } = await import('@/components/sessions/new/navigation/newSessionHost');
    const { deriveSessionInputActionRequestAttributionV1 } = await import('@happier-dev/protocol/actions/actionRequestAttributionV1');
    const { useCurrentUiContextMountPublisher } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
    const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { createBoundPluginSurfaceController } = await import('@/components/plugins/surfaces/boundPluginSurfaceController');
    const { createCanonicalPluginReactNativeHostApiAdapter } = await import('@/components/plugins/reactNative/hostApi');
    const { createSurfaceContextFixture } = await import('@happier-dev/plugin-sdk/testing');
    const { PluginUiExecuteActionRequestV1Schema } = await import('@happier-dev/protocol/plugins/ui');
    const { renderSurface: renderSocialPosts } = await import('../../../../../../packages/plugins/social/src/ui/SocialPostsSurface');
    const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
    const { PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY } = await import('@/sync/domains/plugins/ui/projectionOrigins');
    const { PluginProjectedActionV2Schema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
    const { executeAdmittedClientActionChild } = await import('../../../../../cli/src/session/actions/admittedClientActionChildren');
    const accountId = 'relay-account';
    const sessionId = 'social-edit-session';
    const source = createMachineFixture({ id: 'session-machine', activeAt: Date.now(),
      storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER });
    const targetMachineId = 'social-machine';
    const occurrenceId = 'social-edit-occurrence';
    const scope = { serverId, accountId };
    publishMachineActivityForTest([source]);
    storage.setState({ machines: { [source.id]: source }, machineListByServerId: {} });
    homes.answer(serverId, `/v1/machines/${source.id}`, { body: { machine: createPlainMachineRowFixture({ id: source.id, accountId }) } });
    const socket = clientSockets.slice().reverse().find(candidate => candidate.listeners(SOCKET_RPC_EVENTS.REQUEST).length > 0);
    if (!socket) throw new Error('Account transport did not install its reverse receiver');
    socket.id = 'social-post-window';

    const otherHomeId = await homes.addHome({ serverUrl: 'https://other-social-home.test', name: 'Other Home', accountId, active: false });
    const action = { pluginId: SOCIAL_PLUGIN_ID, localId: SOCIAL_ACTIONS.scheduledUpdate };
    const record = { kind: `${SOCIAL_PLUGIN_ID}/scheduled-post`, id: 'selected-post' };
    const neighbor = { ...record, id: 'neighbor-post' };
    const account = { service: { pluginId: SOCIAL_PLUGIN_ID, localId: 'x' }, accountId: 'posting-account' };
    const authoredInput = { scheduledPostId: record.id, expectedRevision: 3, account };
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Social fixture requires its restored Account');
    const surface = createSurfaceContextFixture({ locale: 'en-US', accountScope: scope, accountEncryptionMode: 'plain' });
    const guestLifetime = new AbortController();
    let mountedRecordPin: typeof record | undefined;
    function MountedSocialPosts() {
      const publisher = useCurrentUiContextMountPublisher();
      const sideChat = useSideChat();
      const [guest, setGuest] = React.useState<React.ReactElement | null>(null);
      React.useLayoutEffect(() => {
        if (!publisher || !sideChat) return;
        const mount = publisher.createMount();
        const controller = createBoundPluginSurfaceController({
          sideChat,
          facts: { pluginId: SOCIAL_PLUGIN_ID, contributionId: 'posts', surfaceId: 'social-posts',
            placement: 'browserSurface', platform: 'web', serverId, accountLifetime: lifetime,
            interactionEnabled: true, daemonInteractionEnabled: false },
          binding: { createMountedHostApiHandlers: () => ({
            handlers: {},
            currentUiContext: { ...mount, restore: () => true,
              publish: enrichment => {
                mountedRecordPin = enrichment?.recordRef;
                mount.publish(enrichment && { ...enrichment, recordScope: scope });
              } },
          }) },
        });
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
          surface, requestSurface: controller.surfaceContext,
          installedMethods: Array.from(new Set([...controller.installedMethods, 'executeAction' as const])),
          isCurrent: controller.isCurrent,
          handleRequest: (request, options) => {
            // Supply only reads from the external provider and scheduled-post store.
            if (request.method === 'executeAction') {
              const { action: read } = PluginUiExecuteActionRequestV1Schema.parse(request.payload);
              if (read === 'connectedServices.accounts.list') {
                return { accounts: [{ account: { ref: account, displayName: 'Posting Account', status: 'connected' } }] };
              }
              if (typeof read !== 'string' && read.pluginId === SOCIAL_PLUGIN_ID && read.localId === SOCIAL_ACTIONS.scheduledList) {
                return { items: [record, neighbor].map((post, index) => ({
                  id: post.id, account, revision: 3, scheduledAt: Date.now() + (index + 1) * 60_000,
                  parts: [{ text: post.id }], automation: { enabled: true }, outcome: null,
                })), nextCursor: null };
              }
            }
            return controller.hostApi.handleRequest(request, options);
          },
        });
        setGuest(renderSocialPosts({ plugin: { id: SOCIAL_PLUGIN_ID, version: '0.0.0' },
          surface, hostApi: adapter.api, signal: guestLifetime.signal, activity: { active: true } }));
        return () => { guestLifetime.abort(); adapter.dispose(); controller.dispose(); };
      }, [publisher, sideChat]);
      return guest;
    }
    const projection = { ...EMPTY_PLUGIN_UI_PROJECTION, actionsById: {
      [`${action.pluginId}/${action.localId}`]: {
        ...PluginProjectedActionV2Schema.parse({ pluginId: action.pluginId, id: action.localId, title: 'Update a scheduled post',
          occurrenceId, execution: { target: 'daemon' }, scopes: ['global'], surfaces: ['agent', 'plugin'],
          dangerLevel: 'writesRemote', available: true, confirmation: { title: 'Update this scheduled post?' } }),
        [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: { machineId: targetMachineId, serverId, phase: 'current' as const,
          interactionEnabled: true, executionOrigin: { serverIdentityId: 'srv_reverse', materializationRef: {
            pluginId: action.pluginId, machineId: targetMachineId, materializationId: 'social-installation',
          } } },
      },
    } };
    releases.push(publishCommittedAppShellPluginUiProjection(read =>
      read?.scope.serverId === serverId && read.scope.accountId === accountId ? projection : null));
    const runtime = await renderMountedCurrentUiContext(React.createElement(SideChatHost, { enabled: true },
      React.createElement(MountedSocialPosts)));
    try {
      await vi.waitFor(() => expect(runtime.findHostByTestId(`social.post.${record.id}`)).toBeTruthy());
      await pressTestInstanceAsync(runtime.findHostByTestId(`social.post.${record.id}`), 'the mounted scheduled Social post');
      await pressTestInstanceAsync(runtime.findHostByTestId('social.detail.editWithAgent'), 'Edit with Agent');
      const sideChatUiRouteV1 = await vi.waitFor(() => {
        const route = runtime.findByType(NewSessionEmbeddedHostProvider).props.host.sideChatUiRouteV1;
        expect(route).toEqual({ rendererId: socket.id, recordPin: record });
        return route;
      });
      const pending = { kind: 'approval_request_created', artifactId: 'social-edit-approval', actionId: ACTION_INVOKE_ACTION_ID_V1 };
      const requestId = 'pinned-social-edit';
      const parts = [{ text: 'Updated scheduled copy' }];
      const childInput = { action, input: { ...authoredInput, parts }, expectedContributorOccurrenceId: occurrenceId };
      const children: Array<ReturnType<typeof UiActionChildExecuteRequestV1Schema.parse>> = [];
      answerDaemonRpc = (method, payload, serverUrl) => {
        expect(method).toBe(`${source.id}:${RPC_METHODS.UI_ACTION_CHILD_EXECUTE}`);
        expect(serverUrl).toBe('https://relay.test');
        const child = UiActionChildExecuteRequestV1Schema.parse(payload);
        children.push(child);
        return executeAdmittedClientActionChild(child, { machineAdmission: { actorAccountId: accountId,
          custodianAccountId: 'installed-account', machineId: source.id, installationId: 'installation',
          role: 'manage', encryptionMode: 'plain' } });
      };
      let receiverScope = scope;
      const reverse = createClientActionReverseDispatcher(() => ({
        hasConnectedClientRpcHandler: method => method === SIDE_CHAT_CURRENT_UI_CLIENT_RPC_METHOD,
        callConnectedClientRpc: async (method, payload, options) => {
          expect(method).toBe(SIDE_CHAT_CURRENT_UI_CLIENT_RPC_METHOD);
          expect(options.answeringClient?.clientId).toBe(socket.id);
          options.onIssued();
          const receive = createUiClientActionReverseHandler({ ...receiverScope, machineId: source.id, isCurrent: () => true });
          if (!options.signal) throw new Error('The caller did not forward its signal');
          return { ok: true, result: await receive(JSON.parse(JSON.stringify(payload)), { signal: options.signal }) };
        },
      }));
      const caller = createActionExecutor({ clientActionExecute: reverse });
      const persona = { serverId, sessionId };
      const messageId = 'committed-social-edit-input';
      // The Home is the transport boundary here. Derive the requester exactly as an admitted Agent input does.
      const actionRequestAttributionV1 = deriveSessionInputActionRequestAttributionV1({
        requestRef: messageId, messageRole: 'user', persona,
        inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: accountId, sessionRelationship: 'owner' },
        origin: { kind: 'session', session: persona, messageId },
      });
      expect(actionRequestAttributionV1?.requester).toEqual({ serverId, accountId });
      const context = { surface: 'agent', authority: 'account_automation', serverId, runtimeAccountId: accountId,
        signal: new AbortController().signal, actionRequestId: requestId, defaultSessionId: sessionId, actionRequestAttributionV1,
        actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
        sideChatUiRouteV1,
        executeOrdinaryChildAction: async (actionId: string, input: unknown, options?: { externalActionTarget?: unknown }) => {
          expect(actionId).toBe(ACTION_INVOKE_ACTION_ID_V1);
          expect(input).toEqual(childInput);
          expect(options?.externalActionTarget).toEqual({ kind: 'machine', machineId: targetMachineId });
          return { ok: true as const, result: pending };
        },
      } as const;
      await pressTestInstanceAsync(runtime.findHostByTestId(`social.post.${neighbor.id}`), 'the neighboring scheduled Social post');
      await vi.waitFor(() => expect(mountedRecordPin).toEqual(neighbor));
      await expect(caller.execute(CURRENT_UI_CONTEXT_READ_ACTION_ID, {}, context))
        .resolves.toMatchObject({ ok: false, errorCode: 'client_not_available' });
      await pressTestInstanceAsync(runtime.findHostByTestId(`social.post.${record.id}`), 'return to the original scheduled Social post');

      const read = await vi.waitFor(async () => {
        const result = await caller.execute(CURRENT_UI_CONTEXT_READ_ACTION_ID, {}, context);
        expect(result, result.ok ? 'mounted Social record command' : `pinned Social read: ${result.errorCode}`).toMatchObject({
          ok: true, result: { commands: [{ title: 'Edit post…' }] },
        });
        return result;
      });
      if (!read.ok || !read.result || typeof read.result !== 'object') throw new Error('Pinned Social context was unavailable');
      const commandId = Reflect.get(read.result, 'commands')?.[0]?.id;
      if (typeof commandId !== 'string') throw new Error('Mounted Social edit command was unavailable');
      const invoke = (machineId = targetMachineId) => caller.execute(
        CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID, { commandId, input: { parts } },
        { ...context, externalActionTarget: { kind: 'machine', machineId } });
      receiverScope = { serverId, accountId: 'another-account' };
      await expect(invoke()).resolves.toMatchObject({ ok: false, errorCode: 'action_account_scope_changed' });
      receiverScope = { serverId: otherHomeId, accountId };
      await expect(invoke()).resolves.toMatchObject({ ok: false, errorCode: 'client_not_available' });
      expect(children).toHaveLength(0);
      receiverScope = scope;
      await expect(invoke()).resolves.toEqual({ ok: true, result: pending });
      expect(children).toEqual([{ v: 1, parentRequestId: requestId, sessionId, actionId: ACTION_INVOKE_ACTION_ID_V1,
        targetMachineId, input: childInput }]);
      await expect(invoke('different-machine')).resolves.toMatchObject({ ok: false, errorCode: 'plugin_action_generation_retired' });
      expect(children).toHaveLength(1);
    } finally {
      await runtime.unmount();
    }
  });

  it.each([
    ['machines.cli.update', 'success'],
    ['updates.batch.start', 'success'],
    ['machines.cli.update', 'foreign'],
    ['updates.batch.start', 'cancel-before-retry'],
    ['updates.batch.start', 'cancel-during-retry'],
  ] as const)('returns %s managed work to the admitted Session (%s)', async (actionId, outcome) => {
    const { registerUpdatesActionOwner } = await import('@/updates/updatesActionRuntime');
    const { executeAdmittedClientActionChild } =
      await import('../../../../../cli/src/session/actions/admittedClientActionChildren');
    const accountId = 'relay-account';
    const installedAccountId = 'installed-account';
    const sessionId = 'requester-session';
    const sourceMachineId = 'shared-machine';
    const machineId = 'enrolled-guest';
    const source = createMachineFixture({ id: sourceMachineId, activeAt: Date.now(),
      storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER });
    publishMachineActivityForTest([source]);
    storage.setState({ machines: { [source.id]: source }, machineListByServerId: {} });
    homes.answer(serverId, `/v1/machines/${source.id}`, { body: { machine: createPlainMachineRowFixture({
      id: source.id, accountId,
    }) } });
    const managedMachineRef = { homeId: 'srv_retained', managedId: 'retained' };
    const item = { id: `${machineId}:happier-cli`, machineId, subject: { kind: 'happier-cli' as const },
      title: 'Happier CLI', currentVersion: '0.2.0', latestVersion: '0.3.0', state: 'available' as const,
      progressPercent: null, step: null, managedBy: 'happier' as const, failure: null,
      action: { kind: 'run' as const, verb: 'update' as const }, skipped: false };
    releases.push(registerUpdatesActionOwner(() => ({
      scope: { serverId, accountId },
      groups: [{ id: machineId, kind: 'machine', machineId, machineName: 'Guest', online: true, lastSeenAt: null,
        managedMachineRef, items: [item] }],
      check: async () => {},
      executeItem: async () => { throw new Error('managed work reached the standalone updater'); },
    })));
    const controller = new AbortController();
    const requestId = 'session-update-request';
    const deliveries: { method: string; accountId: string | undefined; signal: AbortSignal | undefined }[] = [];
    let updated = 0;
    let daemonRetryCancelled = false;
    const provider = { pluginId: 'happier.machine.vercel', localId: 'vercel' };
    const admitted = { actorAccountId: outcome === 'foreign' ? installedAccountId : accountId,
      custodianAccountId: installedAccountId, machineId: sourceMachineId, installationId: 'installation',
      role: 'manage', encryptionMode: 'plain' };
    answerDaemonRpc = (method, payload) => {
      expect(method).toBe(`${sourceMachineId}:${RPC_METHODS.UI_ACTION_CHILD_EXECUTE}`);
      return executeAdmittedClientActionChild(payload, { machineAdmission: admitted });
    };
    const receive = createUiClientActionReverseHandler({ serverId, accountId, machineId: sourceMachineId, isCurrent: () => true });
    const dispatch = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
      callConnectedClientRpc: async (method, payload, options) => {
        deliveries.push({ method, accountId: options.principalAccountId, signal: options.signal });
        options.onIssued();
        return { ok: true, result: await receive(JSON.parse(JSON.stringify(payload)), { signal: options.signal }) };
      },
    }));
    const caller = createActionExecutor({ clientActionExecute: dispatch });
    const result = await caller.execute(actionId,
      actionId === 'machines.cli.update' ? { target: { kind: 'machine', machineId } } : { groupId: machineId, itemIds: [item.id] }, {
      serverId, surface: 'agent', authority: 'account_automation', runtimeAccountId: accountId,
      actionRequestId: requestId, defaultSessionId: sessionId,
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {}, approvalWaivedSurfaces: { [actionId]: ['agent'] } }),
      actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
      signal: controller.signal,
      // The daemon's ordinary child port re-enters Session admission for this
      // requester. Capture its effect transport only, after the real relay.
      executeOrdinaryChildAction: async (childId, input, options) => {
        expect(options?.actionRequestId).toBeTruthy();
        expect(options?.actionRequestId).not.toBe(requestId);
        if (childId === 'machines.managed.get') {
          expect(input).toEqual(managedMachineRef);
          if (outcome === 'cancel-before-retry') controller.abort();
          return { ok: true, result: { id: managedMachineRef.managedId, homeId: managedMachineRef.homeId,
            custodianAccountId: accountId, enrolledMachineId: machineId,
            launch: { provider, schemaVersion: 1, name: 'Guest', choices: {} },
            resource: { contributionRef: provider, schemaVersion: 1, value: { id: 'guest-instance' } },
            allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 7,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } };
        }
        expect(childId).toBe('machines.managed.bootstrap.retry');
        expect(input).toEqual({ ...managedMachineRef, expectedIntentRevision: 7 });
        updated++;
        if (outcome === 'cancel-during-retry') {
          expect(options?.signal).toBe(controller.signal);
          options!.signal!.addEventListener('abort', () => { daemonRetryCancelled = true; }, { once: true });
          controller.abort();
          return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
        }
        return { ok: true, result: { managedId: managedMachineRef.managedId } };
      },
    });
    expect(deliveries.map(({ method, accountId: requester }) => ({ method, requester }))).toEqual([
      { method: RPC_METHODS.UI_ACTION_EXECUTE, requester: accountId },
    ]);
    expect(deliveries[0]?.signal).toBe(controller.signal);
    expect(result, JSON.stringify(result)).toMatchObject(outcome === 'success'
      ? { ok: true, result: { status: 'requested' } }
      : { ok: false, errorCode: outcome === 'foreign' ? 'admission_unavailable' : 'cancelled' });
    expect(updated).toBe(outcome === 'success' || outcome === 'cancel-during-retry' ? 1 : 0);
    expect(daemonRetryCancelled).toBe(outcome === 'cancel-during-retry');
  });

  it.each(['agent', 'cli'] as const)('runs the same reviewed Team Setup batch for Joined Setup and a %s caller on the requester App', async surface => {
    const actionId = TEAM_SETUP_RUN_ACTION_ID_V1;
    const machine = createMachineFixture({ id: 'selected-machine', activeAt: Date.now(),
      storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER });
    publishMachineActivityForTest([machine]);
    storage.setState({ machines: { [machine.id]: machine }, machineListByServerId: {} });
    homes.answer(serverId, `/v1/machines/${machine.id}`, { body: { machine: createPlainMachineRowFixture({
      id: machine.id, accountId: 'relay-account',
    }) } });
    const rows = createPlainProjectAccountRowListFixture({
      workspaceRefs: [{ id: 'repo', machineId: machine.id, serverId, rootPath: '/ready', createdAtMs: 1 }],
    });
    homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: rows });
    homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`, { select: input => {
      const { key } = ProjectAccountRowReadRequestV1Schema.parse(input);
      const row = rows.rows.find(candidate => candidate.key.kind === 'workspace-ref'
        && key.kind === 'workspace-ref' && candidate.key.id === key.id && candidate.key.serverId === key.serverId);
      return { body: row ? { status: 'present', row } : { status: 'absent' } };
    } });
    const openPaths: string[] = [];
    answerDaemonRpc = (method, request) => {
      if (method !== `${machine.id}:${RPC_METHODS.PROJECTS_OPEN}` && method !== RPC_METHODS.PROJECTS_OPEN) {
        throw new Error(`Unexpected RPC ${method}`);
      }
      const { source } = request as { source: { path: string } };
      openPaths.push(source.path);
      return source.path === '/waiting' ? { kind: 'refused', code: 'folder_missing' } : {
        kind: 'opened', setup: 'notRequired', directory: source.path,
        workspace: { serverId, machineId: machine.id, workspaceId: 'repo', rootPath: source.path },
      };
    };
    const input = { serverId, homeId: serverId, machineId: machine.id, repositories: ['/waiting', '/ready'].map(path => ({
      id: path, input: { serverId, machineId: machine.id, source: { kind: 'folder', path }, materialization: { kind: 'attach' } },
    })) };
    const app = createDefaultActionExecutor();
    const signal = new AbortController().signal;
    const accepted = { ok: true, result: { completed: false, repositories: [
      { id: '/waiting', result: { ok: false, errorCode: 'folder_missing' } },
      { id: '/ready', result: { ok: true, result: { kind: 'opened', directory: '/ready' } } },
    ] } };
    expect(await app.executeConfirmed(actionId, input, { surface: 'ui', serverId, expectedAccountId: 'relay-account', signal }))
      .toMatchObject(accepted);
    expect(openPaths).toEqual(['/waiting', '/ready']);
    openPaths.length = 0;
    const { Modal } = await import('@/modal');
    const review = vi.spyOn(Modal, 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    try {
      const receive = createUiClientActionReverseHandler({ serverId, accountId: 'relay-account', isCurrent: () => true });
      const reverse = createClientActionReverseDispatcher(() => ({
        hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
        callConnectedClientRpc: async (method, payload, options) => {
          expect(method).toBe(RPC_METHODS.UI_ACTION_EXECUTE);
          expect(options.principalAccountId).toBe('relay-account');
          options.onIssued();
          return { ok: true, result: await receive(JSON.parse(JSON.stringify(payload)), { signal }) };
        },
      }));
      const caller = createActionExecutor({ clientActionExecute: reverse });
      const requestReview = (actionRequestId: string) => caller.execute(actionId, input, {
        surface, authority: surface === 'cli' ? 'present_user' : 'account_automation', runtimeAccountId: 'relay-account',
        ...(surface === 'agent' ? { defaultSessionId: 'background-session' } : {}), serverId, actionRequestId, signal,
      });
      expect(await receive({ v: 1, actionId, input, context: { surface: 'ui', authority: 'present_user' } }, { signal }))
        .toMatchObject({ execution: { ok: false, errorCode: 'admission_unavailable' } });
      expect(await requestReview('decline')).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
      expect(openPaths).toEqual([]);
      expect(await requestReview('accept')).toMatchObject(accepted);
      expect(review).toHaveBeenCalledTimes(2);
      expect(openPaths).toEqual(['/waiting', '/ready']);
    } finally {
      review.mockRestore();
    }
  });

  it('delivers background Agent desktop Actions and acknowledges a native window whose renderer never readies', async () => {
    const { ClientActionReverseRuntime } = await import('@/components/appShell/runtime/ClientActionReverseRuntime');
    const { selectRpcTarget } = await import('../../../../../server/sources/app/api/socket/rpc/rpcTargetSelection');
    const { registerDesktopAppWindowWorkspace } = await import('@/desktop/window/appWindowRuntime');
    const { registerMountedDesktopOverlayPresentation } = await import('@/components/appShell/workspace/desktopOverlayPresentationRuntime');
    const accountId = 'relay-account';
    const sessionId = 'agent-in-background';
    const machine = createMachineFixture({ id: 'desktop-action-machine', activeAt: Date.now(),
      storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER });
    publishMachineActivityForTest([machine]);
    storage.setState({ machines: { [machine.id]: machine }, machineListByServerId: {},
      sessions: { [sessionId]: createSessionFixture({ id: sessionId, serverId }) } });
    const socket = clientSockets.slice().reverse().find(candidate => candidate.listeners(SOCKET_RPC_EVENTS.REQUEST).length > 0);
    if (!socket) throw new Error('Account reverse receiver absent');
    const registered = new Set<string>();
    const emit = vi.spyOn(socket, 'emit').mockImplementation((event, ...args) => {
      const payload: unknown = args[0];
      if (payload && typeof payload === 'object' && 'method' in payload && typeof payload.method === 'string') {
        if (event === SOCKET_RPC_EVENTS.REGISTER) registered.add(payload.method);
        if (event === SOCKET_RPC_EVENTS.UNREGISTER) registered.delete(payload.method);
      }
      return socket;
    });
    releases.push(() => emit.mockRestore());
    const browserRuntime = await renderScreen(React.createElement(ClientActionReverseRuntime));
    const browserRooms = new Set(registered);
    await browserRuntime.unmount();
    const { mockIPC, clearMocks } = await import('@tauri-apps/api/mocks');
    const { createDesktopSecureStorageBoundary } = await import('@/dev/testkit/mocks/desktopSecureStorage');
    const secureStorage = createDesktopSecureStorageBoundary();
    const displays = { displays: [], automaticResolvesTo: null };
    const frame = { x: 32, y: 48, width: 960, height: 720 };
    const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
      switch (command) {
        case 'plugin:event|listen': return Number(args?.handler);
        case 'plugin:event|unlisten': return null;
        case 'desktop_secure_storage_read':
        case 'desktop_secure_storage_write':
        case 'desktop_secure_storage_remove': return await secureStorage.invoke(command, args);
        case 'desktop_host_get_availability':
          return { activity: { kind: 'available' }, pet: { kind: 'available' }, windows: { kind: 'available' } };
        case 'desktop_app_window_restore': return [];
        case 'desktop_app_window_placement': return { frame: null, previousFrame: null, workArea: null };
        case 'desktop_activity_overlay_request_presentation': return;
        case 'desktop_displays_list': return displays;
        case 'desktop_app_window_open': {
          const record = args?.record;
          if (!record || typeof record !== 'object' || !('windowId' in record)) throw new Error('Window record missing');
          return { windowId: record.windowId, windowLabel: `destination_${record.windowId}`, frame, ready: false, reused: false };
        }
        default: throw new Error(`Unexpected native command: ${command}`);
      }
    });
    if (typeof window === 'undefined') vi.stubGlobal('window', { location: new URL('https://relay.test/'),
      addEventListener() {}, removeEventListener() {} });
    Object.assign(window, { crypto: globalThis.crypto });
    mockIPC((command, args) => invoke(command, args as Record<string, unknown> | undefined));
    const nativeWindow = window as unknown as { __TAURI_INTERNALS__: { metadata?: { currentWindow: { label: string } } } };
    nativeWindow.__TAURI_INTERNALS__.metadata = { currentWindow: { label: 'main' } };
    vi.stubGlobal('__TAURI_INTERNALS__', nativeWindow.__TAURI_INTERNALS__);
    releases.push(() => { clearMocks(); vi.unstubAllGlobals(); });
    const scope = { serverId, accountId };
    const workspace = createWorkspaceState(createWorkspaceEmptyTab('desktop-test-tab'));
    const releaseWorkspace = registerDesktopAppWindowWorkspace({ windowId: 'main', scope, getState: () => workspace,
      dispatch: () => {}, catalog: [], activateTab: () => {}, placementMetrics: { cascadeOffset: 24, screenInset: 24 } });
    const pinned: unknown[] = [];
    // Mount the overlay presentation port. The real route renders independently of the reverse responder.
    releases.push(registerMountedDesktopOverlayPresentation(async target => { pinned.push(target); return { ok: true }; }));

    const desktop = { id: 'desktop', data: { uiLastFocusedAt: 1 }, timeout: () => ({
      emitWithAck: async (_event: string, payload: unknown) => await new Promise<unknown>(resolve => {
        for (const receive of socket.listeners(SOCKET_RPC_EVENTS.REQUEST)) receive(payload, resolve);
      }),
    }) };
    const browserDelivery = vi.fn(async (_event: string, _payload: unknown) => ({
      v: 1, execution: { ok: false, errorCode: 'unavailable', error: 'desktop_overlay_unavailable' },
    }));
    const browser = { id: 'browser', data: { uiLastFocusedAt: 2 }, timeout: () => ({ emitWithAck: browserDelivery }) };
    const reverse = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: () => false,
      callConnectedClientRpc: async (method, payload, options) => {
        const wireMethod = `${machine.id}:${method}`;
        const selection = selectRpcTarget({ targets: [
          ...(registered.has(wireMethod) ? [desktop] : []),
          ...(browserRooms.has(wireMethod) ? [browser] : []),
        ], answeringClient: options.answeringClient });
        if (selection.type !== 'target') return { ok: false, errorCode: 'RPC_CLIENT_NOT_AVAILABLE' };
        options.onIssued();
        return { ok: true, result: await selection.target.timeout(0).emitWithAck(SOCKET_RPC_EVENTS.REQUEST,
          { method: wireMethod, params: JSON.parse(JSON.stringify(payload)) }) };
      },
    }));
    const caller = createActionExecutor({ clientActionExecute: reverse,
      resolveSessionReference: async () => ({ kind: 'unique', address: { serverId, sessionId } }) });
    const context = { surface: 'agent', authority: 'account_automation', defaultSessionId: sessionId, serverId,
      runtimeAccountId: accountId } as const;
    const runtime = await renderScreen(React.createElement(ClientActionReverseRuntime));
    try {
      const notch = await caller.execute('desktop.notch.set', { state: 'open' }, context);
      const displayList = await caller.execute('desktop.displays.list', {}, context);
      const overlay = await caller.execute('session.open', { sessionId, presentation: 'overlay' }, context);
      expect.soft(notch).toEqual({ ok: true, result: { applied: true } });
      expect.soft(displayList).toEqual({ ok: true, result: displays });
      expect.soft(overlay).toMatchObject({ ok: true, result: { ok: true } });
      expect(pinned).toEqual([{ ...scope, sessionId }]);
      expect(browserDelivery).not.toHaveBeenCalled();
      expect(invoke).toHaveBeenCalledWith('desktop_activity_overlay_request_presentation', { requestedState: 'open' });
      let receipt: unknown;
      void caller.execute('desktop.windows.open', { chrome: 'full',
        target: { kind: 'session', ...scope, sessionId } }, context).then(value => { receipt = value; });
      await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('desktop_app_window_open',
        expect.objectContaining({ record: expect.objectContaining({ chrome: 'full' }) })));
      await vi.waitFor(() => expect(receipt).toMatchObject({
        ok: true, result: { status: 'opened', windowId: expect.any(String), rect: frame },
      }));
    } finally {
      await runtime.unmount();
      await act(async () => { releaseWorkspace(); });
    }
  });

  it.each(['cli', 'agent'] as const)('detail-navigation.T6 %s lists a large mounted catalog once and selects only the addressed client and column', async surface => {
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { selectRpcTarget } = await import('../../../../../server/sources/app/api/socket/rpc/rpcTargetSelection');
    const { usePluginDetailNavigation } = await import('@/components/plugins/pages/pluginDetailNavigation');
    const { PresentedDetailNavigationProvider } = await import('@/components/appShell/rightSidebar/usePresentedDetailNavigation');
    const { registerShellColumnActionOwner } = await import('./scopeActionFamily');
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Restored Account lifetime is unavailable');
    // Stress input only, never a host limit. The normal descriptor, placement and
    // mounted Action owners consume every entry; no synthetic per-item transport.
    const items = Array.from({ length: 1000 }, (_, index) => ({ value: `page-${index}`, title: `Page ${index}`, kind: 'page' as const, phonePlacement: 'bar' as const }));
    let selections = 0;
    let bodyLoads = 0;
    let sideEffects = 0;
    let delivered = 0;
    let issued = 0;
    let otherDeliveries = 0;
    function Body({ value }: Readonly<{ value: string }>) {
      React.useEffect(() => { bodyLoads++; }, []);
      return React.createElement('span', { testID: 'column-selected-body' }, value);
    }
    function Detail() {
      const [activeId, setActiveId] = React.useState('page-0');
      const host = usePluginDetailNavigation({ identity: 't-close/detail', lifetime, scope: lifetime!.scope,
        live: true, presented: true, title: 'Detail' });
      React.useEffect(() => {
        host.owner.setPageNavigation({ navigation: { pageKind: { pluginId: 'acme.catalog', localId: 'detail' }, value: activeId, items } });
      }, [host.owner, activeId]);
      const request = host.projection?.request;
      React.useEffect(() => { if (request) { selections++; setActiveId(request); } }, [request]);
      return React.createElement(Body, { key: activeId, value: activeId });
    }
    const screen = await renderScreen(React.createElement(PresentedDetailNavigationProvider, {
      children: React.createElement(Detail),
    }));
    releases.push(registerShellColumnActionOwner('side', () => ({ present: true, visible: true, available: true,
      tabs: ['other-scope'], activeTab: 'other-scope', selectTab: () => { sideEffects++; }, setVisible: () => { sideEffects++; } })));
    const initialBodyLoads = bodyLoads;
    const receive = createUiClientActionReverseHandler({ serverId, accountId: lifetime.scope.accountId, isCurrent: lifetime.isCurrent });
    const chosen = { id: 'chosen-detail', timeout: () => ({ emitWithAck: async (_event: string, payload: unknown) => {
      delivered++;
      return await receive(JSON.parse(JSON.stringify(payload)), { signal: new AbortController().signal });
    } }) };
    const other = { id: 'other-account-detail', timeout: () => ({ emitWithAck: async () => {
      otherDeliveries++; throw new Error('Unaddressed detail received the request');
    } }) };
    const reverse = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
      callConnectedClientRpc: async (method, payload, options) => {
        expect(method).toBe(RPC_METHODS.UI_ACTION_EXECUTE);
        const selected = selectRpcTarget({ targets: [chosen, other], answeringClient: options.answeringClient });
        if (selected.type === 'ambiguous') return { ok: false, errorCode: 'RPC_CLIENT_AMBIGUOUS', answeringClients: selected.clients };
        if (selected.type !== 'target') return { ok: false, errorCode: 'RPC_CLIENT_NOT_AVAILABLE' };
        options.onIssued(); issued++;
        return { ok: true, result: await selected.target.timeout(0).emitWithAck(SOCKET_RPC_EVENTS.REQUEST, payload) };
      },
    }));
    const caller = createActionExecutor({ clientActionExecute: reverse });
    const context = { surface, authority: 'account_automation', bypassApprovals: true } as const;
    try {
      expect(await caller.execute('shell.column.set', { column: 'main', visible: true, tab: 'page-999' }, context))
        .toMatchObject({ ok: false, errorCode: 'client_ambiguous' });
      expect([issued, delivered, selections, bodyLoads - initialBodyLoads, sideEffects, otherDeliveries]).toEqual([0, 0, 0, 0, 0, 0]);
      const read = await caller.execute('shell.column.get', { column: 'main', clientId: chosen.id }, context);
      expect(read.ok, read.ok ? undefined : JSON.stringify(read)).toBe(true);
      expect(read).toMatchObject({ ok: true, result: { activeTab: 'page-0', tabs: items.map(item => item.value) } });
      expect([issued, delivered, selections, bodyLoads - initialBodyLoads]).toEqual([1, 1, 0, 0]);
      let selection: Awaited<ReturnType<typeof caller.execute>> | undefined;
      await act(async () => { selection = await caller.execute('shell.column.set', { column: 'main', visible: true, tab: 'page-999', clientId: chosen.id }, context); });
      expect(selection).toEqual({ ok: true, result: { ok: true } });
      expect(screen.findHostByTestId('column-selected-body')?.props.children).toBe('page-999');
      expect([issued, delivered, selections, bodyLoads - initialBodyLoads, sideEffects, otherDeliveries]).toEqual([2, 2, 1, 1, 0, 0]);
      expect(await caller.execute('shell.column.get', { column: 'main', clientId: chosen.id }, context))
        .toMatchObject({ ok: true, result: { activeTab: 'page-999' } });
      expect([issued, delivered, selections, bodyLoads - initialBodyLoads]).toEqual([3, 3, 1, 1]);
    } finally { await screen.unmount(); }
  });
  it('advertises remote mounted methods through the Home responder and withdraws them without removing local owners', async () => {
    const { ClientActionReverseRuntime } = await import('@/components/appShell/runtime/ClientActionReverseRuntime');
    const desktopHost = await import('@/utils/platform/desktopHost');
    const { observeDesktopAppWindowSurfaces } = await import('@/desktop/window/appWindowSurface');
    const { workflowDraftClientRpcMethod } = await import('@happier-dev/protocol/actions/workflowAuthoringAction');
    const { mountedWorkReadClientRpcMethod, currentUiContextCommandClientRpcMethod } = await import('@happier-dev/protocol/actions/clientDispatchV1');
    const { registerMountedWorkflowDraftOwner } = await import('./workflowAuthoringAction');
    type Surface = import('@/desktop/window/appWindowSurface').DesktopAppWindowSurface;
    const scope = { serverId, accountId: 'relay-account' };
    const localAddress = { scope, draftId: 'local-review' };
    const remoteAddress = { scope, draftId: 'window-workflow' };
    const localMethod = workflowDraftClientRpcMethod(localAddress);
    const sharedScopeMethod = workflowDraftClientRpcMethod({ scope });
    // A window's opaque command id selects that window locally; it is never a Socket room.
    const windowCommandMethod = currentUiContextCommandClientRpcMethod('window.command');
    const remoteMethods = [workflowDraftClientRpcMethod(remoteAddress), sharedScopeMethod,
      mountedWorkReadClientRpcMethod('session.work.get', 'window-session')];
    const foreignMethod = currentUiContextCommandClientRpcMethod('other-account.command');
    const surfaceListeners = new Set<(surface: Surface) => void>();
    // Only the native snapshot/event boundary is synthetic; its projection,
    // mounted-owner registries and machine-scoped Socket registration stay real.
    const snapshot = vi.spyOn(desktopHost, 'invokeDesktopHost').mockResolvedValue([]);
    const nativeEvents = vi.spyOn(desktopHost, 'listenDesktopHostEvent').mockImplementation(async (event, handler) => {
      if (event !== 'desktopAppWindow://surface') throw new Error(`Unexpected native event: ${event}`);
      // Native SDK callbacks are generic; this fixture supplies the real surface payload.
      const receive = handler as unknown as (surface: Surface) => void;
      surfaceListeners.add(receive);
      return () => { surfaceListeners.delete(receive); };
    });
    releases.push(() => snapshot.mockRestore(), () => nativeEvents.mockRestore());
    const stopObserving = await observeDesktopAppWindowSurfaces();
    const removeLocal = registerMountedWorkflowDraftOwner({ kind: 'review', getAddress: () => localAddress,
      execute: async () => ({ status: 'unavailable' }) });
    const machine = createMachineFixture({ id: 'window-method-machine', activeAt: Date.now() });
    publishMachineActivityForTest([machine]);
    await act(async () => {
      storage.setState(state => ({ profile: { ...state.profile!, id: scope.accountId },
        machines: { [machine.id]: machine }, machineListByServerId: {} }));
    });
    const socket = clientSockets.slice().reverse().find(candidate => candidate.listeners(SOCKET_RPC_EVENTS.REQUEST).length > 0);
    if (!socket) throw new Error('Account reverse receiver absent');
    const registered = new Set<string>();
    const emit = vi.spyOn(socket, 'emit').mockImplementation((event, ...args) => {
      const payload: unknown = args[0];
      if (payload && typeof payload === 'object' && 'method' in payload && typeof payload.method === 'string') {
        if (event === SOCKET_RPC_EVENTS.REGISTER) registered.add(payload.method);
        if (event === SOCKET_RPC_EVENTS.UNREGISTER) registered.delete(payload.method);
      }
      return socket;
    });
    releases.push(() => emit.mockRestore());
    const runtime = await renderScreen(React.createElement(ClientActionReverseRuntime));
    const wireMethod = (method: string) => `${machine.id}:${method}`;
    const surface = { windowId: 'workflow-window', homeId: serverId, accountId: scope.accountId,
      sessionId: 'window-session', focused: false, methods: [...remoteMethods, windowCommandMethod] };
    try {
      expect(registered.has(wireMethod(localMethod))).toBe(true);
      await act(async () => { for (const receive of surfaceListeners) receive(surface); });
      expect([...registered]).toEqual(expect.arrayContaining(remoteMethods.map(wireMethod)));
      expect(registered.has(wireMethod(windowCommandMethod))).toBe(false);
      await act(async () => { for (const receive of surfaceListeners) receive({ ...surface,
        windowId: 'other-account-window', accountId: 'other-account', methods: [foreignMethod] }); });
      expect(registered.has(wireMethod(foreignMethod))).toBe(false);
      await act(async () => { for (const receive of surfaceListeners) receive({ ...surface, methods: [] }); });
      for (const method of remoteMethods.filter(method => method !== sharedScopeMethod)) {
        expect(registered.has(wireMethod(method))).toBe(false);
      }
      expect([...registered]).toEqual(expect.arrayContaining([
        wireMethod(localMethod), wireMethod(sharedScopeMethod), wireMethod(RPC_METHODS.UI_ACTION_EXECUTE),
      ]));
    } finally { await runtime.unmount(); removeLocal(); stopObserving(); }
  });
  it.each([
    ['cli', 'agents'], ['agent', 'agents'], ['cli', 'machines.managed'], ['agent', 'machines.managed'],
  ] as const)('changes the answering device Administration target through the %s reverse-dispatch path for %s', async (surface, selectionKey) => {
    const target = { serverIdentityId: 'srv_administration_destination', machineId: 'chosen-machine' };
    const sibling = { serverIdentityId: 'srv_other_destination', machineId: 'other-machine' };
    storage.setState(state => ({ settings: { ...state.settings,
      ...machineAdministrationTargetPreferencesFixture({ preserved: sibling })} }));
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Restored Account lifetime is unavailable');
    const receive = createUiClientActionReverseHandler({ serverId, accountId: 'relay-account', isCurrent: lifetime.isCurrent });
    const { selectRpcTarget } = await import('../../../../../server/sources/app/api/socket/rpc/rpcTargetSelection');
    let multipleClients = true;
    let unrelatedEffects = 0;
    // Only the daemon-to-App network hop is synthetic. Placement, strict envelopes,
    // receiving Account admission and the device preference owner remain real.
    const reverse = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
      callConnectedClientRpc: async (method, payload, options) => {
        expect(method).toBe(RPC_METHODS.UI_ACTION_EXECUTE);
        expect(options.answeringClient).toMatchObject({ requireSingle: true });
        const target = { id: 'chosen-app', timeout: () => ({ emitWithAck: async () => await receive(JSON.parse(JSON.stringify(payload)),
          { signal: options.signal ?? new AbortController().signal }) }) };
        const unrelated = { id: 'other-app', timeout: () => ({ emitWithAck: async () => {
          unrelatedEffects++; throw new Error('Unselected client executed an Action');
        } }) };
        const selection = selectRpcTarget({ targets: multipleClients ? [target, unrelated] : [target], answeringClient: options.answeringClient });
        if (selection.type === 'ambiguous') return { ok: false, errorCode: 'RPC_CLIENT_AMBIGUOUS', answeringClients: selection.clients };
        if (selection.type !== 'target') return { ok: false, errorCode: 'RPC_CLIENT_NOT_AVAILABLE' };
        options.onIssued();
        return { ok: true, result: await selection.target.timeout(0).emitWithAck(SOCKET_RPC_EVENTS.REQUEST, payload) };
      },
    }));
    const caller = createActionExecutor({ clientActionExecute: reverse });
    const context = { surface, authority: 'account_automation',
      ...(surface === 'agent' ? { defaultSessionId: 'background-agent-session' } : {}) } as const;
    const { rememberMachineAdministrationTargetObservation, readMachineAdministrationTargetObservation } = await import('@/sync/domains/state/machineAdministrationUiState');
    const scope = storage.getState().settingsScope;
    if (!scope) throw new Error('Restored settings scope is unavailable');
    rememberMachineAdministrationTargetObservation(scope, selectionKey, sibling);
    const input = { anchor: 'machines.administrationTarget', key: selectionKey, value: target, clientId: 'chosen-app' };
    expect(await caller.execute('settings.get', { anchor: input.anchor, key: input.key }, context))
      .toMatchObject({ ok: false, errorCode: 'client_ambiguous', details: {
        clients: [{ id: 'chosen-app', deviceLabel: null }, { id: 'other-app', deviceLabel: null }],
        recovery: { inputField: 'clientId' },
      } });
    expect(await caller.execute('settings.set', input, context)).toEqual({ ok: true, result: { anchor: input.anchor, value: target } });
    const { readMachineAdministrationTargetSelection } = await import('@/sync/domains/machines/administration/selectionPreferences');
    expect(readMachineAdministrationTargetSelection(scope, selectionKey)).toEqual({ available: true, target });
    const { loadAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
    const reloaded = loadAccountSettings(scope);
    storage.setState(state => ({ settings: { ...state.settings, ...reloaded.settings } }));
    expect(await caller.execute('settings.get', { anchor: input.anchor, key: input.key, clientId: input.clientId }, context))
      .toEqual({ ok: true, result: { anchor: input.anchor, value: target } });
    expect(await caller.execute('settings.set', { ...input, value: null }, context))
      .toEqual({ ok: true, result: { anchor: input.anchor, value: null } });
    expect(readMachineAdministrationTargetPreferencesFixture()).toEqual({ preserved: sibling });
    if (selectionKey === 'machines.managed') expect(readMachineAdministrationTargetObservation(scope, selectionKey)).toEqual(sibling);
    multipleClients = false;
    expect(await caller.execute('settings.get', { anchor: input.anchor, key: input.key }, context))
      .toEqual({ ok: true, result: { anchor: input.anchor, value: null } });
    expect(unrelatedEffects).toBe(0);
  });
  it('admits a deliberate managed default through settings.set without overwriting the last-pick observation', async () => {
    const scope = storage.getState().settingsScope;
    if (!scope) throw new Error('Restored settings scope is unavailable');
    const { rememberMachineAdministrationTargetObservation, readMachineAdministrationTargetObservation } = await import('@/sync/domains/state/machineAdministrationUiState');
    const { readMachineAdministrationTargetSelection } = await import('@/sync/domains/machines/administration/selectionPreferences');
    const lastPick = { serverIdentityId: 'srv_last_pick', machineId: 'last-machine' };
    const namedDefault = { serverIdentityId: 'srv_named_default', machineId: 'default-machine' };
    rememberMachineAdministrationTargetObservation(scope, 'machines.managed', lastPick);
    const input = { anchor: 'machines.administrationTarget', key: 'machines.managed', value: namedDefault };
    const context = { surface: 'ui', serverId, expectedAccountId: 'relay-account' } as const;
    await homes.setActionPolicy(serverId, 'settings.set', 'ui', 'off');
    expect(await createDefaultActionExecutor().execute('settings.set', input, context)).toMatchObject({ ok: false });
    expect(readMachineAdministrationTargetSelection(scope, input.key)).toEqual({ available: true, target: null });
    await homes.setActionPolicy(serverId, 'settings.set', 'ui', 'allowed');
    expect(await createDefaultActionExecutor().execute('settings.set', input, context))
      .toEqual({ ok: true, result: { anchor: input.anchor, value: namedDefault } });
    expect(readMachineAdministrationTargetSelection(scope, input.key)).toEqual({ available: true, target: namedDefault });
    const { loadAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
    const reloaded = loadAccountSettings(scope);
    storage.setState(state => ({ settings: { ...state.settings, ...reloaded.settings } }));
    expect(readMachineAdministrationTargetSelection(scope, input.key)).toEqual({ available: true, target: namedDefault });
    expect(readMachineAdministrationTargetObservation(scope, input.key)).toEqual(lastPick);
  });
  it('delivers Next source unavailability and All-Machines search from CLI and background Sessions through the requester’s Account app', async () => {
    const { ClientActionReverseRuntime } = await import('@/components/appShell/runtime/ClientActionReverseRuntime');
    const { NextPendingNavigationHost } = await import('@/components/sessions/pendingNavigation/NextPendingNavigationHost');
    const { KeyboardShortcutProvider } = await import('@/keyboard/KeyboardShortcutProvider');
    const { selectRpcTarget } = await import('../../../../../server/sources/app/api/socket/rpc/rpcTargetSelection');
    const machine = createMachineFixture({ id: 'account-action-machine', activeAt: Date.now(),
      storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER });
    const offline = createMachineFixture({ id: 'account-action-offline', active: false, activeAt: 1 });
    publishMachineActivityForTest([machine, offline]);
    storage.setState(state => ({ profile: { ...state.profile!, id: 'relay-account' },
      machines: { [machine.id]: machine, [offline.id]: offline }, machineListByServerId: {},
      sessions: {}, sessionListRowsByServerId: {}, artifactsLoaded: true }));
    seedAdmittedArtifactRows([], storage);
    homes.answer(serverId, '/v2/account/session-follows', { body: { follows: [] } });
    const socket = clientSockets.slice().reverse().find(candidate => candidate.listeners(SOCKET_RPC_EVENTS.REQUEST).length > 0);
    if (!socket) throw new Error('Account reverse receiver absent');
    const registered = new Set<string>();
    const emit = vi.spyOn(socket, 'emit').mockImplementation((event, ...args) => {
      const payload: unknown = args[0];
      if (payload && typeof payload === 'object' && 'method' in payload && typeof payload.method === 'string') {
        if (event === SOCKET_RPC_EVENTS.REGISTER) registered.add(payload.method);
        if (event === SOCKET_RPC_EVENTS.UNREGISTER) registered.delete(payload.method);
      }
      return socket;
    });
    releases.push(() => emit.mockRestore());
    const receiver = { id: 'connected-app', timeout: () => ({ emitWithAck: async (_event: string, payload: unknown) =>
      await new Promise<unknown>(resolve => {
        for (const receive of socket.listeners(SOCKET_RPC_EVENTS.REQUEST)) receive(payload, resolve);
      }) }) };
    const reverse = createClientActionReverseDispatcher(() => ({
      // Drop the advertisement, not the real server registration. Only the
      // network hop is synthetic; registration, selection and both executors run.
      hasConnectedClientRpcHandler: () => false,
      callConnectedClientRpc: async (method, payload, options) => {
        const selection = selectRpcTarget({ targets: options.principalAccountId === 'relay-account' && registered.has(`${machine.id}:${method}`) ? [receiver] : [],
          answeringClient: options.answeringClient });
        if (selection.type !== 'target') return { ok: false, errorCode: 'RPC_CLIENT_NOT_AVAILABLE' };
        options.onIssued();
        return { ok: true, result: await selection.target.timeout(0).emitWithAck(SOCKET_RPC_EVENTS.REQUEST,
          { method: `${machine.id}:${method}`, params: JSON.parse(JSON.stringify(payload)) }) };
      },
    }));
    const caller = createActionExecutor({ clientActionExecute: reverse } as unknown as ActionExecutorDeps);
    const context = { surface: 'mcp', authority: 'account_automation', runtimeAccountId: 'relay-account', defaultSessionId: 'cli-global' } as const;
    expect(await caller.execute('session.pending.next', {}, context))
      .toEqual({ ok: true, result: { status: 'unavailable', reason: 'noClient' } });
    const searchInput = { query: { v: 1, query: 'owned-phrase', scope: { type: 'global' }, mode: 'deep' }, mode: 'indexed' };
    const cli = { ...context, surface: 'cli' } as const;
    const backgroundMcp = { ...context, defaultSessionId: 'background-agent-session',
      actionCaller: { kind: 'session', sessionId: 'background-agent-session', starterDepth: 0, turnDepth: 0 } } as const;
    const backgroundAgent = { ...backgroundMcp, surface: 'agent' } as const;
    const unavailable = { ok: false, errorCode: 'unavailable', error: 'noClient' };
    expect(await caller.execute('search.conversations', searchInput, cli)).toMatchObject(unavailable);
    expect(await caller.execute('search.conversations', searchInput, backgroundMcp)).toMatchObject(unavailable);
    const runtime = await renderScreen(React.createElement(KeyboardShortcutProvider, {},
      React.createElement(ClientActionReverseRuntime), React.createElement(NextPendingNavigationHost)));
    try {
      expect([...registered].some(method => method.includes('.session.'))).toBe(false);
      // Voice History lists current and archived conversations through the Session owner.
      const { SessionListQueryResponseV1Schema } = await import('@happier-dev/protocol/sessions/listing/response');
      homes.answer(serverId, '/v2/sessions/archived', {
        body: SessionListQueryResponseV1Schema.parse({ sessions: [], nextCursor: null, hasNext: false,
          attentionNextCursor: null, attentionHasNext: false }),
      });
      expect(await caller.execute('ui.voice_global.history.search', { refresh: true }, backgroundAgent))
        .toEqual({ ok: true, result: { sessionId: null, loadedRowCount: 0, hasMore: null, rows: [] } });
      const voice = await caller.execute('ui.voice_global.get', {}, backgroundAgent);
      expect(voice).toMatchObject({ ok: true, result: { voice: { status: 'disconnected', attemptId: null } } });
      // This connected fixture has no complete Discussion/plugin census: empty Sessions alone cannot certify none.
      expect(await caller.execute('session.pending.next', {}, context))
        .toEqual({ ok: true, result: { status: 'unavailable', reason: 'details_unavailable' } });
      const result = await caller.execute('search.conversations', searchInput, cli);
      expect(result).toMatchObject({ ok: true, result: { hits: [], machines: expect.arrayContaining([
        { machineId: machine.id, status: 'partial' }, { machineId: offline.id, status: 'offline' },
      ]) } });
      expect(await caller.execute('search.conversations', searchInput, backgroundMcp)).toEqual(result);
      expect(await caller.execute('search.conversations', searchInput, backgroundAgent)).toEqual(result);
      expect(await caller.execute('search.conversations', searchInput, { ...backgroundMcp, runtimeAccountId: 'other-account' }))
        .toMatchObject(unavailable);
      // Secure storage is an external boundary. Preserve the content-free cause.
      const { TokenStorage } = await import('@/auth/storage/tokenStorage');
      const credentials = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl');
      try {
        credentials.mockRejectedValueOnce(new TypeError('private credential-store detail'));
        expect(await caller.execute('search.conversations', searchInput, backgroundMcp))
          .toMatchObject({ ok: false, errorCode: 'action_failed', details: {
            reason: 'client_execution_exception', errorClass: 'TypeError', errorCode: null, httpStatus: null,
          } });
      } finally { credentials.mockRestore(); }
      expect(await caller.execute('ui.find', { op: 'read' }, context))
        .toEqual({ ok: true, result: { status: 'noMountedSurface' } });
    } finally { await runtime.unmount(); }
    expect(await caller.execute('session.pending.next', {}, context))
      .toEqual({ ok: true, result: { status: 'unavailable', reason: 'noClient' } });
    expect(await caller.execute('ui.voice_global.history.search', {}, { ...context, defaultSessionId: 'background-agent-session' }))
      .toMatchObject({ ok: false, errorCode: 'unavailable', details: { reason: 'client_unavailable' } });
  });
  it('keeps reverse binding renders and in-flight Actions independent of executable-only AppShell publications', async () => {
    const { ClientActionReverseRuntime } = await import('@/components/appShell/runtime/ClientActionReverseRuntime');
    const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
    const [{ PluginProjectedActionV2Schema}, { PluginMachineExecutionOriginV1Schema}] = await Promise.all([import('@happier-dev/protocol/daemon/contributionRegistryProjection'), import('@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1')]);
    const { PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY } = await import('@/sync/domains/plugins/ui/projectionUnion');
    const { createDeferred, flushHookEffects } = await import('@/dev/testkit');
    const machine = createMachineFixture({ id: 'declaration-bound-machine', activeAt: Date.now() });
    const other = createMachineFixture({ id: 'next-declaration-machine', activeAt: Date.now() });
    publishMachineActivityForTest([machine, other]);
    await act(async () => {
      storage.setState(state => ({ profile: { ...state.profile!, id: 'relay-account' },
        machines: { [machine.id]: machine, [other.id]: other }, machineListByServerId: {} }));
    });
    const lifetime = captureActiveServerAccountScopeLifetime();
    expect(lifetime?.isCurrent()).toBe(true);
    const executionOrigin = PluginMachineExecutionOriginV1Schema.parse({ serverIdentityId: 'srv_reverse', materializationRef: { machineId: machine.id,
      pluginId: 'test.reverse', materializationId: 'reverse-installation' } });
    const action = PluginProjectedActionV2Schema.parse({ id: 'inspect', pluginId: 'test.reverse', occurrenceId: 'test-reverse-occurrence',
      title: 'Inspect', scopes: ['global'], surfaces: ['agent'], dangerLevel: 'safe', available: true,
      execution: { target: 'client', client: { artifactId: 'reverse-client', exportName: 'inspect' }, platforms: ['web'] },
      executionOrigin,
      authorization: { generation: { targetGeneration: 'test-reverse-occurrence', desiredGeneration: 'test-reverse-occurrence',
        appliedGeneration: 'test-reverse-occurrence' }, resourceSelections: [], scopedGrants: [], serviceAvailability: [], operatingSystemAuthorization: [] } });
    const origin = { machineId: machine.id, serverId, interactionEnabled: true, phase: 'current' as const,
      executionOrigin };
    let bindingRenders = 0;
    const project = (hostOrigin: PluginUiContributionOriginV1) => ({ ...EMPTY_PLUGIN_UI_PROJECTION,
      actionsById: { 'test.reverse/inspect': { ...action, executionOrigin: hostOrigin.executionOrigin ?? executionOrigin,
        get [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]() {
        // Observe the real render's consumed input, not a mocked hook/component.
        // An ancestor Profiler misses context-only descendant updates in this renderer.
        if (new Error().stack?.includes('ClientActionReverseRuntime')) bindingRenders++;
        return hostOrigin;
      } } } });
    const projection = project(origin);
    const value = { pluginUiProjection: projection, pluginBrowserProjection: null, phase: 'current' as const,
      interactionEnabled: true, machineId: machine.id, serverId, platform: 'web' as const, accountLifetime: lifetime,
      clientExecutableActivation: { status: 'ready' as const }, reloadClientExecutables() {}, reloadConnectedAccountProjection() {} };
    const socket = clientSockets.slice().reverse().find(candidate => candidate.listeners(SOCKET_RPC_EVENTS.REQUEST).length > 0);
    if (!socket) throw new Error('Account reverse receiver absent');
    const methods = new Set<string>();
    const registrations: string[] = [];
    const emit = vi.spyOn(socket, 'emit').mockImplementation((event, ...args) => {
      const payload: unknown = args[0];
      if (payload && typeof payload === 'object' && 'method' in payload && typeof payload.method === 'string') {
        if (event === SOCKET_RPC_EVENTS.REGISTER) { methods.add(payload.method); registrations.push(payload.method); }
        if (event === SOCKET_RPC_EVENTS.UNREGISTER) methods.delete(payload.method);
      }
      return socket;
    });
    releases.push(() => emit.mockRestore());
    const registered = vi.spyOn(apiSocket, 'registerMachineScopedRpcHandler');
    releases.push(() => registered.mockRestore());
    const child = React.createElement(ClientActionReverseRuntime);
    const render = (next: React.ComponentProps<typeof AppShellPluginUiProjectionValueProvider>['value']) =>
      React.createElement(AppShellPluginUiProjectionValueProvider, { value: next, children: child });
    const screen = await renderScreen(render(value));
    const pendingNavigation = createDeferred<Readonly<{ status: 'none' }>>();
    let navigationStarted = false;
    releases.push(registerPendingNavigationRuntime(async () => { navigationStarted = true; return await pendingNavigation.promise; }));
    try {
      await flushHookEffects();
      const receive = registered.mock.calls.find(([id, method]) => id === machine.id && method === RPC_METHODS.UI_ACTION_EXECUTE)?.[2];
      if (!receive) throw new Error('Mounted Action registration absent');
      const request = { v: 1, actionId: 'session.pending.next', input: {}, context: { surface: 'agent', authority: 'account_automation' } };
      const pending = receive(request, { signal: new AbortController().signal });
      await vi.waitFor(() => expect(navigationStarted).toBe(true));
      const settledRenders = bindingRenders;
      const settledRegistrations = [...registrations];
      for (let revision = 1; revision <= 5; revision++) {
        await screen.update(render({ ...value, connectedAccountProjectionRevision: revision,
          clientExecutableActivation: { status: 'establishing' } }));
      }
      expect(bindingRenders - settledRenders).toBe(0);
      expect(registrations).toEqual(settledRegistrations);
      expect(methods.has(`${machine.id}:${RPC_METHODS.UI_CONTRIBUTED_ACTION_EXECUTE}`)).toBe(true);
      pendingNavigation.resolve({ status: 'none' });
      expect(await pending).toMatchObject({ execution: { ok: true, result: { status: 'none' } } });
      // Which plugins are loaded, and from where, decides the answer to a call, never whether the App listens.
      for (const next of [project({ ...origin, phase: 'retainedOffline' }), project({ ...origin, interactionEnabled: false }),
        project({ ...origin, serverId: 'another-home' }), EMPTY_PLUGIN_UI_PROJECTION, null]) {
        await screen.update(render({ ...value, pluginUiProjection: next }));
      }
      expect(methods.has(`${other.id}:${RPC_METHODS.UI_CONTRIBUTED_ACTION_EXECUTE}`)).toBe(true);
      expect(registrations).toEqual(settledRegistrations);
      expect(bindingRenders).toBe(settledRenders);
      await act(async () => { storage.getState().clearProfileScope(); });
      expect(lifetime?.isCurrent()).toBe(false);
      expect(methods.size).toBe(0);
      expect(await receive(request, { signal: new AbortController().signal }))
        .toMatchObject({ execution: { ok: false, errorCode: 'target_unavailable' } });
    } finally { pendingNavigation.resolve({ status: 'none' }); await screen.unmount(); }
  });
  it('keeps Agent Next, Find, picker and composer on the viewed Session with unrelated generic clients', async () => {
    const { ClientActionReverseRuntime } = await import('@/components/appShell/runtime/ClientActionReverseRuntime');
    const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
    const { setFocusedSessionId } = await import('@/sync/domains/session/sessionSurfaceVisibility');
    const { createFileViewerFindModel } = await import('@/components/workspaces/files/details/useFileViewerFind');
    const { registerSessionComposerPresentationTarget } = await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
    const { ComposerSnapshotV1Schema } = await import('@happier-dev/protocol/plugins/ui/composer');
    const { selectRpcTarget } = await import('../../../../../server/sources/app/api/socket/rpc/rpcTargetSelection');
    // Only native scheduling is replaced; the notification Action and its captured Account stay real.
    const notifications = await import('expo-notifications');
    const scheduleNotification = vi.spyOn(notifications, 'scheduleNotificationAsync').mockResolvedValue('viewed-client-preview');
    releases.push(() => scheduleNotification.mockRestore());
    const sessionId = 'viewed-session';
    navigation.segments = ['session', '[id]'];
    navigation.sessionId = sessionId;
    const machine = createMachineFixture({ id: 'viewed-machine', activeAt: Date.now(), storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER });
    publishMachineActivityForTest([machine]);
    storage.setState(state => ({ profile: { ...state.profile!, id: 'relay-account' }, machines: { [machine.id]: machine },
      sessions: { [sessionId]: createSessionFixture({ id: sessionId, serverId }) }, machineListByServerId: {} }));
    setFocusedSessionId(sessionId, serverId);
    releases.push(() => setFocusedSessionId(null));
    const socket = clientSockets.slice().reverse().find(candidate => candidate.listeners(SOCKET_RPC_EVENTS.REQUEST).length > 0);
    if (!socket) throw new Error('Account reverse receiver absent');
    const registered = new Set<string>();
    const nextReceiptOrder: string[] = [];
    const emit = vi.spyOn(socket, 'emit').mockImplementation((event, ...args) => {
      const payload: unknown = args[0];
      if (payload && typeof payload === 'object' && 'method' in payload && typeof payload.method === 'string') {
        if (event === SOCKET_RPC_EVENTS.REGISTER) registered.add(payload.method);
        if (event === SOCKET_RPC_EVENTS.UNREGISTER) {
          registered.delete(payload.method);
          if (payload.method === `${machine.id}:${sessionUiActionClientRpcMethod()}`) nextReceiptOrder.push('unregistered');
        }
      }
      return socket;
    });
    releases.push(() => emit.mockRestore());
    const find = createFindSurfaceRegistry();
    const model = createFileViewerFindModel(() => ({ path: 'notes.md', mode: 'file', text: 'needle\nneedle' }));
    releases.push(registerFindActionRuntime(find));
    releases.push(find.register({ surfaceId: 'file:notes', controller: model, open: model.open,
      containsFocus: () => true, isOpen: () => model.getSnapshot().open, isInputFocused: () => true }));
    let draft = ComposerSnapshotV1Schema.parse({ revision: 1, ref: { kind: 'session', sessionId }, text: 'draft', references: [], attachments: [],
      layout: 'wrap', capabilities: { text: true, references: false, attachments: false, submit: false },
      state: { focused: true, editable: true, submittable: false, submitting: false, running: false } });
    let pickerOpened = false;
    releases.push(registerSessionComposerPresentationTarget({ serverId, sessionId }, {
      readRevision: () => draft.revision, readSnapshot: () => draft, readScope: () => ({ serverId, accountId: 'relay-account' }),
      replace: () => { throw new Error('Use the revision-bound transaction'); },
      openPromptPicker: () => { pickerOpened = true; return true; },
      commitDocument: ({ expectedRevision, mutation }) => {
        if (expectedRevision !== draft.revision) return { status: 'conflict', currentRevision: draft.revision };
        draft = ComposerSnapshotV1Schema.parse({ ...draft, ...mutation, revision: draft.revision + 1 });
        return { status: 'applied', revision: draft.revision };
      },
    }));
    let foreignEffects = 0;
    let alsoViewing = false;
    let deliveredMethod: string | null = null;
    const foreign = { id: 'a-foreign-client', data: { get uiSessionIds() { return alsoViewing ? [sessionId] : []; } }, timeout: () => ({ emitWithAck: async () => {
      foreignEffects++; return { v: 1, execution: { ok: true, result: { status: 'noMountedSurface' } } };
    } }) };
    const unrelated = { ...foreign, id: 'b-unrelated-generic-client' };
    const viewed = { id: 'z-viewed-client', data: { get uiSessionIds() { return navigation.sessionId ? [navigation.sessionId] : []; } }, timeout: () => ({ emitWithAck: async (_event: string, payload: unknown) => {
      if (!payload || typeof payload !== 'object' || !('method' in payload) || !('params' in payload)) throw new Error('Malformed Socket request');
      return await new Promise<unknown>(resolve => {
        for (const receive of socket.listeners(SOCKET_RPC_EVENTS.REQUEST)) receive(payload, (result: unknown) => {
          nextReceiptOrder.push('receipt');
          resolve(result);
        });
      });
    } }) };
    const reverse = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: () => false,
      callConnectedClientRpc: async (method, payload, options) => {
        deliveredMethod = method;
        // Only Socket.IO is replaced. Use the real server selection owner over the
        // clients' actual method memberships, then the actual app receiver.
        // Two unrelated generic clients must neither receive nor block this call.
        const targets = [...(method === RPC_METHODS.UI_ACTION_EXECUTE ? [foreign, unrelated] : alsoViewing ? [foreign] : []),
          ...(registered.has(`${machine.id}:${method}`) ? [viewed] : [])];
        const selection = selectRpcTarget({ targets, answeringClient: options.answeringClient });
        if (selection.type === 'ambiguous') return { ok: false, errorCode: 'RPC_CLIENT_AMBIGUOUS' };
        if (selection.type !== 'target') return { ok: false, errorCode: 'RPC_CLIENT_NOT_AVAILABLE' };
        options.onIssued();
        return { ok: true, result: await selection.target.timeout(0).emitWithAck(SOCKET_RPC_EVENTS.REQUEST,
          { method: `${machine.id}:${method}`, params: JSON.parse(JSON.stringify(payload)) }) };
      },
    }));
    const caller = createActionExecutor({ clientActionExecute: reverse } as unknown as ActionExecutorDeps);
    const context = { surface: 'agent', authority: 'account_automation', defaultSessionId: sessionId } as const;
    releases.push(registerPendingNavigationRuntime(async () => {
      await act(async () => {
        navigation.sessionId = 'next-question';
        setFocusedSessionId('next-question', serverId);
      });
      return { status: 'opened' };
    }));
    const runtime = await renderMountedCurrentUiContext(React.createElement(ClientActionReverseRuntime));
    try {
      const preview = await caller.execute('notifications.sounds.preview', {}, context);
      expect(deliveredMethod).toBe(sessionUiActionClientRpcMethod());
      expect(preview).toEqual({ ok: true, result: { notificationId: 'viewed-client-preview' } });
      expect(scheduleNotification).toHaveBeenCalledTimes(1);
      expect(foreignEffects).toBe(0);
      expect(await caller.execute('ui.find', { op: 'set', query: 'needle' }, context))
        .toMatchObject({ ok: true, result: { status: 'results', current: 1, total: 2 } });
      expect(await caller.execute('ui.find', { op: 'read' }, context)).toMatchObject({ ok: true, result: { current: 1, total: 2 } });
      expect(await caller.execute('ui.find', { op: 'step', direction: 1 }, context)).toMatchObject({ ok: true, result: { current: 2, total: 2 } });
      expect(await caller.execute('ui.prompts.picker.open', {}, context)).toMatchObject({ ok: true, result: { status: 'opened' } });
      expect(pickerOpened).toBe(true);
      expect(draft.text).toBe('draft');
      expect(await caller.execute('composer.transaction.apply', { scope: { serverId, accountId: 'relay-account' }, ref: draft.ref,
        transaction: { expectedRevision: draft.revision, operations: [{ kind: 'text.insert', position: { offset: 0 }, text: 'needle ' }] } }, context))
        .toEqual({ ok: true, result: { status: 'applied', revision: 2 } });
      expect(draft.text).toBe('needle draft');
      expect(foreignEffects).toBe(0);
      alsoViewing = true;
      expect(await caller.execute('notifications.sounds.preview', {}, context))
        .toMatchObject({ ok: false, errorCode: 'client_ambiguous' });
      expect(scheduleNotification).toHaveBeenCalledTimes(1);
      expect(await caller.execute('ui.find', { op: 'step', direction: -1 }, context))
        .toMatchObject({ ok: false, errorCode: 'client_ambiguous' });
      expect(model.status).toMatchObject({ current: 2 });
      expect(await caller.execute('session.pending.next', {}, context))
        .toMatchObject({ ok: false, errorCode: 'client_ambiguous' });
      expect(foreignEffects).toBe(0);
      alsoViewing = false;
      // Secure storage is an external boundary. A delivered request can fail
      // there before its mounted owner runs; retain a content-free cause in
      // the receipt instead of erasing it as a generic Action failure.
      const { TokenStorage } = await import('@/auth/storage/tokenStorage');
      const credentials = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl');
      const diagnostic = { reason: 'client_execution_exception', errorClass: 'TypeError', errorCode: null, httpStatus: null };
      try {
        credentials.mockRejectedValueOnce(new TypeError('private credential-store detail'));
        expect(await caller.execute('composer.transaction.apply', { scope: { serverId, accountId: 'relay-account' }, ref: draft.ref,
          transaction: { expectedRevision: draft.revision, operations: [{ kind: 'text.insert', position: { offset: 0 }, text: 'unapplied ' }] } }, context))
          .toMatchObject({ ok: false, errorCode: 'outcome_uncertain', details: diagnostic });
        expect(draft.text).toBe('needle draft');
      } finally { credentials.mockRestore(); }
      nextReceiptOrder.length = 0;
      expect(await caller.execute('session.pending.next', {}, context))
        .toEqual({ ok: true, result: { status: 'opened' } });
      expect(nextReceiptOrder[0]).toBe('receipt');
      await act(async () => { setFocusedSessionId(null); });
      expect(await caller.execute('notifications.sounds.preview', {}, context))
        .toMatchObject({ ok: false, errorCode: 'unavailable', error: 'noClient' });
      expect(scheduleNotification).toHaveBeenCalledTimes(1);
      expect(await caller.execute('ui.find', { op: 'read' }, context))
        .toEqual({ ok: true, result: { status: 'unavailable', reason: 'noClient' } });
      expect(await caller.execute('session.pending.next', {}, context))
        .toEqual({ ok: true, result: { status: 'unavailable', reason: 'noClient' } });
      expect(foreignEffects).toBe(0);
    } finally { await runtime.unmount(); }
    expect(await caller.execute('ui.find', { op: 'read' }, context)).toEqual({ ok: true, result: { status: 'unavailable', reason: 'noClient' } });
    expect(foreignEffects).toBe(0);
  });
  it('keeps Usage view, period and filter changes at zero binding mounts and command registrations across 46 Machines', async () => {
    const { ClientActionReverseRuntime } = await import('@/components/appShell/runtime/ClientActionReverseRuntime');
    const { currentUiContextCommandClientRpcMethod, currentUiContextReadClientRpcMethod } = await import('@happier-dev/protocol/actions/clientDispatchV1');
    const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
    const { useUsageWidgetPageContext, usePublishUsageWidgetPageContext } = await import('@/components/settings/usage/useUsageWidgetPageContext');
    const { useOptionalCurrentUiContextReader } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { executeCurrentUiContextAction } = await import('@/components/appShell/currentUiContext/currentUiContextActionRuntime');
    const { getUsagePeriodDefinition } = await import('@/sync/api/account/usagePeriods');
    const { t } = await import('@/text');
    // P03-WEB-PERF observed about 46 selectable Machines in the affected Account.
    const machines = Array.from({ length: 46 }, (_, index) => createMachineFixture({
      id: `usage-command-machine-${index}`, activeAt: Date.now(), storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
    }));
    publishMachineActivityForTest(machines);
    await act(async () => { storage.setState(state => ({ profile: { ...state.profile!, id: 'relay-account' },
      machines: Object.fromEntries(machines.map(machine => [machine.id, machine])), machineListByServerId: {} })); });
    const authority = captureActiveServerAccountScopeLifetime();
    let reader: CurrentUiContextReader | null = null;
    let page: ReturnType<typeof useUsageWidgetPageContext> | undefined;
    let selectView: ((view: string) => void) | undefined;
    let addFilter: (() => void) | undefined;
    let removeFilter: (() => void) | undefined;
    let latestInvocation = '';
    function UsageCommands(): React.ReactElement {
      const [layoutId, setLayoutId] = React.useState('costs');
      const [extraFilter, setExtraFilter] = React.useState(false);
      // The full-page route echoes page-owned filters back through its URL params.
      const [initialFilters, setInitialFilters] = React.useState<Parameters<typeof useUsageWidgetPageContext>[0]['initialFilters']>();
      selectView = setLayoutId;
      addFilter = () => setExtraFilter(true);
      removeFilter = () => setExtraFilter(false);
      page = useUsageWidgetPageContext({ authority, nowMs: 1_790_000_000_000, initialFilters, onFiltersChange: setInitialFilters });
      const published = usePublishUsageWidgetPageContext({ authority, page, layoutId, costBasisOptions: ['auto', 'reported'],
        layouts: [{ id: 'costs', name: 'Costs' }, { id: 'plans', name: 'Plans' }],
        selectLayout: next => { setLayoutId(next); return true; },
        filterCommands: [{ field: 'agents', id: 'codex', title: 'Agent: Codex',
          invoke: () => { latestInvocation = layoutId; return true; } },
          ...(extraFilter ? [
            { field: 'agents', id: 'claude', title: 'Agent: Claude', invoke: () => true },
            { field: 'agents', id: 'gemini', title: 'Agent: Gemini', invoke: () => true },
          ] : [])] });
      reader = useOptionalCurrentUiContextReader();
      return React.createElement(React.Fragment, null, published.publication, React.createElement(ClientActionReverseRuntime));
    }
    const registrations = vi.spyOn(apiSocket, 'registerMachineScopedRpcHandler');
    releases.push(() => registrations.mockRestore());
    const socket = clientSockets.slice().reverse().find(candidate => candidate.listeners(SOCKET_RPC_EVENTS.REQUEST).length > 0);
    if (!socket) throw new Error('Account reverse receiver absent');
    const emissions = vi.spyOn(socket, 'emit');
    releases.push(() => emissions.mockRestore());
    const unregisteredMethods = () => emissions.mock.calls.flatMap(([event, payload]) =>
      event === SOCKET_RPC_EVENTS.UNREGISTER && payload && typeof payload === 'object'
        && 'method' in payload && typeof payload.method === 'string' && payload.method.startsWith('usage-command-machine-')
        ? [payload.method] : []);
    const runtime = await renderMountedCurrentUiContext(React.createElement(UsageCommands));
    const machineIds = new Set(machines.map(machine => machine.id));
    // Count the runtime's actual descendants, independent of component names or props.
    const bindingNodes = () => runtime.findByType(ClientActionReverseRuntime).children;
    const initialBindings = new Set(bindingNodes());
    expect(initialBindings.size, 'RPC registration must not mount React bindings').toBe(0);
    expect(new Set(registrations.mock.calls.map(([machineId]) => machineId))).toEqual(machineIds);
    const originalCommands = reader!.readCurrentUiContext()!.commands;
    const originalIds = originalCommands.map(command => command.id);
    const commandPairs = (ids: readonly string[]) => machines.flatMap(machine =>
      ids.map(id => `${machine.id}:${currentUiContextCommandClientRpcMethod(id)}`));
    // Commands travel in the one per-Machine current-context room; an opaque
    // command id is never its own Socket room (P03-SESSION-E2E: 1,889 register
    // + 1,806 unregister frames in 320 s when every id was a room per Machine).
    expect(registrations.mock.calls.map(([machineId, method]) => `${machineId}:${method}`))
      .not.toEqual(expect.arrayContaining(commandPairs(originalIds.slice(0, 1))));
    expect(registrations.mock.calls.filter(([, method]) => method === currentUiContextReadClientRpcMethod()))
      .toHaveLength(machines.length);
    // A reconnect re-joins every inbound room: one replay per (Machine, room),
    // never per command (P03-FOREGROUND2: ~2,400 frames per reconnect).
    const registeredMethods = () => emissions.mock.calls.flatMap(([event, payload]) =>
      event === SOCKET_RPC_EVENTS.REGISTER && payload && typeof payload === 'object'
        && 'method' in payload && typeof payload.method === 'string' && payload.method.startsWith('usage-command-machine-')
        ? [payload.method] : []);
    const connectListeners = socket.listeners('connect');
    expect(connectListeners.length).toBeGreaterThan(0);
    emissions.mockClear();
    await act(async () => { for (const listener of connectListeners) listener(); });
    const replayed = registeredMethods();
    console.info('[P03-UI-CHURN] reconnect replay registrations', { machines: machines.length, replayed: replayed.length,
      commandRooms: replayed.filter(method => method.includes('.current-context.command.')).length,
      mountRegistrations: registrations.mock.calls.length });
    expect(replayed.filter(method => method.includes('.current-context.command.'))).toEqual([]);
    expect(replayed.length).toBe(registrations.mock.calls.length);
    emissions.mockClear();
    const filterId = originalCommands.find(command => command.title === 'Agent: Codex')!.id;
    const originalSignal = reader!.resolveCurrentUiCommand(filterId)!.retirementSignal;
    const invoke = (commandId: string) => executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
      input: { commandId }, context: { surface: 'ui' } });
    try {
      // A view switch retires the page's command addresses (b2a01780cd7); period
      // and scope changes keep the view's addresses. Neither touches Socket rooms.
      let viewIds: readonly string[] = originalIds;
      for (const [switchContext, retiresCommands] of [[() => selectView?.('plans'), true],
        [() => page?.setPeriod('today'), false], [() => page?.setScope({ agents: ['codex'] }), false]] as const) {
        registrations.mockClear();
        emissions.mockClear();
        await act(async () => { switchContext(); });
        const ids = reader!.readCurrentUiContext()!.commands.map(command => command.id);
        if (retiresCommands) {
          expect.soft(ids.filter(id => viewIds.includes(id)), 'a view switch retires every former address').toEqual([]);
          expect.soft(ids).toHaveLength(viewIds.length);
          viewIds = ids;
        } else {
          expect.soft(ids).toEqual(viewIds);
        }
        expect.soft(bindingNodes().filter(node => !initialBindings.has(node)), 'context changes mount no bindings').toHaveLength(0);
        expect.soft(registrations.mock.calls, 'context changes register no methods').toHaveLength(0);
        expect.soft(unregisteredMethods(), 'context changes withdraw no methods').toHaveLength(0);
      }
      expect(reader!.readCurrentUiContext()!.entity?.summary).toBe(t(getUsagePeriodDefinition('today').translationKey));
      expect(originalSignal.aborted).toBe(true);
      await act(async () => { expect(await invoke(filterId)).toMatchObject({ ok: false, errorCode: 'unsupported_action' }); });
      expect(latestInvocation).toBe('');
      const viewFilterId = reader!.readCurrentUiContext()!.commands.find(command => command.title === 'Agent: Codex')!.id;
      const viewSignal = reader!.resolveCurrentUiCommand(viewFilterId)!.retirementSignal;
      expect(viewSignal.aborted).toBe(false);
      await act(async () => { expect(await invoke(viewFilterId)).toMatchObject({ ok: true }); });
      expect(latestInvocation).toBe('plans');
      registrations.mockClear();
      emissions.mockClear();
      await act(async () => { addFilter?.(); });
      const added = reader!.readCurrentUiContext()!.commands.filter(command => !viewIds.includes(command.id));
      expect(added).toHaveLength(2);
      // RED before the fix: 2 commands × 46 Machines = 92 registrations here, and 92 withdrawals below.
      expect({ registrations: registrations.mock.calls.length, withdrawals: unregisteredMethods().length })
        .toEqual({ registrations: 0, withdrawals: 0 });
      await act(async () => { expect(await invoke(added[0]!.id)).toMatchObject({ ok: true }); });
      expect(bindingNodes().filter(node => !initialBindings.has(node)), 'new commands reuse mounted Machine bindings').toHaveLength(0);
      registrations.mockClear();
      emissions.mockClear();
      await act(async () => { removeFilter?.(); });
      expect({ registrations: registrations.mock.calls.length, withdrawals: unregisteredMethods().length })
        .toEqual({ registrations: 0, withdrawals: 0 });
      for (const command of added) expect(reader!.resolveCurrentUiCommand(command.id)).toBeNull();
      expect(reader!.resolveCurrentUiCommand(viewFilterId)?.retirementSignal.aborted).toBe(false);
      await act(async () => { storage.getState().clearProfileScope(); });
      expect(viewSignal.aborted).toBe(true);
      expect(await invoke(viewFilterId)).toMatchObject({ ok: false });
    } finally { await runtime.unmount(); }
  });
  it('keeps reverse registrations stable across current-UI publications and retires replaced commands', async () => {
    const insertionUpdates: Error[] = [];
    const originalConsoleError = console.error;
    const diagnostics = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      if (args[0] === 'useInsertionEffect must not schedule updates.') {
        insertionUpdates.push(new Error('Current-UI subscription scheduled an insertion-phase update'));
      }
      originalConsoleError(...args);
    });
    releases.push(() => diagnostics.mockRestore());
    const { ClientActionReverseRuntime } = await import('@/components/appShell/runtime/ClientActionReverseRuntime');
    const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
    const { useOptionalCurrentUiContextReader, usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
    const { currentUiContextCommandClientRpcMethod, currentUiContextReadClientRpcMethod } = await import('@happier-dev/protocol/actions/clientDispatchV1');
    const machine = createMachineFixture({ id: 'stable-context-machine', activeAt: Date.now(), storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER });
    const offline = createMachineFixture({ id: 'offline-machine', active: false, activeAt: 1 });
    const revoked = createMachineFixture({ id: 'revoked-machine', activeAt: Date.now(), revokedAt: 1 });
    const replaced = createMachineFixture({ id: 'replaced-machine', activeAt: Date.now(), replacedByMachineId: machine.id });
    const foreign = createMachineFixture({ id: 'foreign-home-machine', activeAt: Date.now() });
    publishMachineActivityForTest([machine, offline, revoked, replaced, foreign]);
    await act(async () => {
      storage.setState(state => ({ profile: { ...state.profile!, id: 'relay-account' },
        machines: { [machine.id]: machine, [offline.id]: offline, [revoked.id]: revoked, [replaced.id]: replaced },
        machineListByServerId: { 'foreign-home': [foreign] } }));
    });
    const socket = clientSockets.slice().reverse().find(candidate => candidate.listeners(SOCKET_RPC_EVENTS.REQUEST).length > 0);
    if (!socket) throw new Error('Account transport did not install its reverse receiver');
    const registered = new Set<string>();
    const registrations: string[] = [];
    const emit = vi.spyOn(socket, 'emit').mockImplementation((event, ...args) => {
      const payload: unknown = args[0];
      if (payload && typeof payload === 'object' && 'method' in payload && typeof payload.method === 'string') {
        if (event === SOCKET_RPC_EVENTS.REGISTER) { registered.add(payload.method); registrations.push(payload.method); }
        if (event === SOCKET_RPC_EVENTS.UNREGISTER) registered.delete(payload.method);
      }
      return socket;
    });
    releases.push(() => emit.mockRestore());
    let readContext: CurrentUiContextReader['readCurrentUiContext'] | undefined;
    let subscribeContext: CurrentUiContextReader['subscribe'] | undefined;
    let replaceCommand: (() => void) | undefined;
    let refreshDeclaration: (() => void) | undefined;
    function CurrentContextOwner(): React.ReactElement {
      const reader = useOptionalCurrentUiContextReader();
      readContext = reader?.readCurrentUiContext;
      subscribeContext = reader?.subscribe;
      const [version, setVersion] = React.useState(0);
      const [revision, setRevision] = React.useState(0);
      replaceCommand = () => setVersion(value => value + 1);
      refreshDeclaration = () => setRevision(value => value + 1);
      const enrichment = React.useMemo(() => ({ detail: { revision }, commands: [{ title: 'Open issue', command: {
        kind: 'openSurface' as const, destination: { pluginId: 'triage', localId: 'issues' }, input: { issueNumber: version },
      } }] }), [version, revision]);
      usePublishCurrentUiContext(enrichment);
      return React.createElement(ClientActionReverseRuntime);
    }
    const runtime = await renderMountedCurrentUiContext(React.createElement(CurrentContextOwner));
    let retirementNotified = false;
    const unsubscribe = subscribeContext?.(() => {
      if (readContext?.() === null) retirementNotified = true;
    });
    try {
      const snapshot = readContext?.();
      expect(snapshot?.commands).toHaveLength(1);
      // The owner reuses its qualified snapshot until the publication changes.
      expect(readContext?.()).toBe(snapshot);
      const command = snapshot!.commands[0]!;
      const method = (id: string) => `${machine.id}:${currentUiContextCommandClientRpcMethod(id)}`;
      expect(registered.has(`${machine.id}:${RPC_METHODS.UI_ACTION_EXECUTE}`)).toBe(true);
      expect(registered.has(`${machine.id}:${currentUiContextReadClientRpcMethod()}`)).toBe(true);
      expect(registered.has(method(command.id))).toBe(false);
      expect([...new Set([...registered].map(method => method.slice(0, method.indexOf(':'))))]).toEqual([machine.id]);
      const beforeRefresh = [...registrations];
      await act(async () => { refreshDeclaration?.(); });
      expect(readContext?.()?.detail).toEqual({ revision: 1 });
      expect(readContext?.()?.commands[0]?.id).toBe(command.id);
      expect(registrations).toEqual(beforeRefresh);
      await act(async () => {
        publishMachineActivityForTest([offline], { active: true, activeAt: Date.now() });
      });
      expect(registered.has(`${offline.id}:${currentUiContextReadClientRpcMethod()}`)).toBe(true);
      const stableRegistrations = registrations.filter(method => method.startsWith(`${machine.id}:`));
      await act(async () => {
        storage.setState(state => ({ machines: { ...state.machines, [offline.id]: { ...offline, revokedAt: 1 } } }));
      });
      expect([...registered].some(method => method.startsWith(`${offline.id}:`))).toBe(false);
      expect(registrations.filter(method => method.startsWith(`${machine.id}:`))).toEqual(stableRegistrations);
      await act(async () => { replaceCommand?.(); });
      const replacement = readContext?.()?.commands[0];
      expect(replacement?.id).not.toBe(command.id);
      expect(registered.has(method(replacement!.id))).toBe(false);
      expect(registrations.filter(method => method.startsWith(`${machine.id}:`))).toEqual(stableRegistrations);
    } finally {
      await runtime.unmount();
      unsubscribe?.();
    }
    expect(registered.size).toBe(0);
    expect(retirementNotified).toBe(true);
    expect(insertionUpdates.map(error => error.stack)).toEqual([]);
  });
  it('routes current UI context through the mounted app and keeps Side Chat on the opener after a reconnect', async () => {
    const { ClientActionReverseRuntime } = await import('@/components/appShell/runtime/ClientActionReverseRuntime');
    const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
    const { usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
    const machine = createMachineFixture({ id: 'current-ui-machine', activeAt: Date.now(), storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER });
    publishMachineActivityForTest([machine]);
    await act(async () => {
      storage.setState(state => ({ ...state, profile: { ...state.profile!, id: 'relay-account' },
        machines: { [machine.id]: machine }, machineListByServerId: {} }));
    });
    const socket = clientSockets.slice().reverse().find(candidate => candidate.listeners(SOCKET_RPC_EVENTS.REQUEST).length > 0);
    if (!socket) throw new Error('Account transport did not install its reverse receiver');
    socket.id = 'opener-connection';
    const registered = new Set<string>();
    const emit = vi.spyOn(socket, 'emit').mockImplementation((event, ...args) => {
      const payload: unknown = args[0];
      if (payload && typeof payload === 'object' && 'method' in payload && typeof payload.method === 'string') {
        if (event === SOCKET_RPC_EVENTS.REGISTER) registered.add(payload.method);
        if (event === SOCKET_RPC_EVENTS.UNREGISTER) registered.delete(payload.method);
      }
      return socket;
    });
    let invoked = 0;
    let updateHomeResponder: ((value: boolean) => void) | undefined;
    let updateCommandTitle: ((value: string) => void) | undefined;
    let reverseCommits = 0;
    function CommandOwner(): null {
      const [title, setTitle] = React.useState('Choose Studio Home');
      React.useEffect(() => { updateCommandTitle = setTitle; return () => { updateCommandTitle = undefined; }; }, []);
      const enrichment = React.useMemo(() => ({ recordRef: { kind: 'studio', id: 'a' }, commands: [{ title, command: {
        kind: 'hostLocal' as const,
        invoke: () => { invoked++; return { ok: true as const }; },
      } }] }), [title]);
      usePublishCurrentUiContext(enrichment);
      return null;
    }
    function CurrentContextOwner(): React.ReactElement {
      const [homeResponder, setHomeResponder] = React.useState(true);
      React.useEffect(() => { updateHomeResponder = setHomeResponder; return () => { updateHomeResponder = undefined; }; }, []);
      return React.createElement(React.Fragment, null,
        React.createElement(CommandOwner),
        React.createElement(React.Profiler, { id: 'reverse-rooms', onRender: () => { reverseCommits += 1; } },
          React.createElement(ClientActionReverseRuntime, { sideChatOnly: !homeResponder })));
    }
    // The generic response models the earlier-sorting background App socket from
    // QA. Only the mounted provider registers the capability-specific methods.
    const reverse = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE
        || registered.has(`${machine.id}:${method}`),
      callConnectedClientRpc: async (method, payload, options) => {
        if (!registered.has(`${machine.id}:${method}`) || (options.answeringClient?.clientId !== undefined
          && options.answeringClient?.clientId !== socket.id)) return { ok: false, errorCode: 'RPC_CLIENT_NOT_AVAILABLE' };
        options.onIssued();
        if (method === RPC_METHODS.UI_ACTION_EXECUTE) return { ok: true, result: { v: 1, execution: {
          ok: false, errorCode: 'unsupported_action', error: 'current_ui_context_unavailable',
        } } };
        const wire = UiActionDispatchRequestV1Schema.parse(JSON.parse(JSON.stringify(payload)));
        const result = await new Promise<unknown>(resolve => {
          for (const receive of socket.listeners(SOCKET_RPC_EVENTS.REQUEST)) {
            receive({ method: `${machine.id}:${method}`, params: wire }, resolve);
          }
        });
        return { ok: true, result };
      },
    }));
    const caller = createActionExecutor({ clientActionExecute: reverse } as unknown as ActionExecutorDeps);
    const context = { surface: 'agent', authority: 'account_automation', serverId } as const;
    expect(await caller.execute('ui.current_context.read', {}, context))
      .toEqual({ ok: false, errorCode: 'unavailable', error: 'noClient' });
    const runtime = await renderMountedCurrentUiContext(React.createElement(CurrentContextOwner));
    try {
      const read = await caller.execute('ui.current_context.read', {}, context);
      expect(read).toMatchObject({ ok: true, result: { commands: [{ title: 'Choose Studio Home' }] } });
      if (!read.ok || !read.result || typeof read.result !== 'object') throw new Error('Current UI context was not returned');
      const commandId = Reflect.get(read.result, 'commands')?.[0]?.id;
      expect(typeof commandId).toBe('string');
      expect(await caller.execute('ui.current_context.command.invoke', { commandId }, context)).toMatchObject({ ok: true });
      expect(invoked).toBe(1);
      const sideChat = { ...context, sideChatUiRouteV1: { rendererId: 'opener-connection', recordPin: { kind: 'studio', id: 'a' } } };
      expect(registered.has(`${machine.id}:${SIDE_CHAT_CURRENT_UI_CLIENT_RPC_METHOD}`)).toBe(true);
      await expect(caller.execute('ui.current_context.read', {}, sideChat)).resolves.toEqual(read);
      // Another window won ordinary Home-response selection. The opener's exact room survives.
      await act(async () => { updateHomeResponder?.(false); });
      expect(registered.has(`${machine.id}:${RPC_METHODS.UI_ACTION_EXECUTE}`)).toBe(false);
      await expect(caller.execute('ui.current_context.read', {}, sideChat)).resolves.toEqual(read);
      const changedRecord = { ...sideChat, sideChatUiRouteV1: { ...sideChat.sideChatUiRouteV1, recordPin: { kind: 'studio', id: 'b' } } };
      await expect(caller.execute('ui.current_context.read', {}, changedRecord)).resolves.toMatchObject({ ok: false, errorCode: 'client_not_available' });
      await expect(caller.execute('ui.current_context.command.invoke', { commandId }, changedRecord))
        .resolves.toMatchObject({ ok: false, errorCode: 'client_not_available' });
      socket.id = 'reconnected-opener';
      await expect(caller.execute('ui.current_context.command.invoke', { commandId }, sideChat))
        .resolves.toMatchObject({ ok: false, errorCode: 'client_not_available' });
      const reclaimed = { ...sideChat, sideChatUiRouteV1: { ...sideChat.sideChatUiRouteV1, rendererId: socket.id } };
      await expect(caller.execute('ui.current_context.command.invoke', { commandId }, reclaimed)).resolves.toMatchObject({ ok: true });
      expect(invoked).toBe(2);
      reverseCommits = 0;
      await act(async () => { updateCommandTitle?.('Choose a different target'); });
      const latest = await caller.execute('ui.current_context.read', {}, reclaimed);
      expect(latest).toMatchObject({ ok: true, result: { commands: [{ title: 'Choose a different target' }] } });
      expect(registered.has(`${machine.id}:${SIDE_CHAT_CURRENT_UI_CLIENT_RPC_METHOD}`)).toBe(true);
      expect(reverseCommits).toBe(0);
    } finally {
      await runtime.unmount();
      emit.mockRestore();
    }
    expect(await caller.execute('ui.current_context.read', {}, context))
      .toEqual({ ok: false, errorCode: 'unavailable', error: 'noClient' });
  });
  it('routes real phone Side Chat open and Reclaim producers through persisted current-context handles', async () => {
    const { ClientActionReverseRuntime } = await import('@/components/appShell/runtime/ClientActionReverseRuntime');
    const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
    const { usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
    const { SideChatHost } = await import('@/components/sessions/sideChat/SideChatHost');
    const { useSideChat } = await import('@/components/sessions/sideChat/SideChatProvider');
    const { readSessionOwnerMetadataView } = await import('@/sync/domains/session/readSessionOwnerMetadataView');
    const { sync } = await import('@/sync/sync');
    const machine = createMachineFixture({ id: 'current-ui-side-chat-machine', activeAt: Date.now(), storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER });
    publishMachineActivityForTest([machine]);
    const machineRow = createPlainMachineRowFixture({ id: machine.id, accountId: 'relay-account', machine });
    homes.answer(serverId, '/v1/machines', { body: [machineRow] });
    homes.answer(serverId, `/v1/machines/${machine.id}`, { body: { machine: machineRow } });
    await act(async () => {
      storage.setState(state => ({ ...state, profile: { ...state.profile!, id: 'relay-account' },
        machines: { [machine.id]: machine }, machineListByServerId: {} }));
    });
    const socket = clientSockets.slice().reverse().find(candidate => candidate.listeners(SOCKET_RPC_EVENTS.REQUEST).length > 0);
    if (!socket) throw new Error('Account transport did not install its reverse receiver');
    let rendererId = 'first-window';
    const rooms = new Map<Socket, Set<string>>();
    configureSideChatSocket = candidate => {
      candidate.id = rendererId;
      const methods = new Set<string>();
      rooms.set(candidate, methods);
      const emit = candidate.emit.bind(candidate);
      const spy = vi.spyOn(candidate, 'emit').mockImplementation((event, ...args) => {
        const payload: unknown = args[0];
        if (payload && typeof payload === 'object' && 'method' in payload && typeof payload.method === 'string') {
          if (event === SOCKET_RPC_EVENTS.REGISTER) methods.add(payload.method);
          if (event === SOCKET_RPC_EVENTS.UNREGISTER) methods.delete(payload.method);
        }
        return emit(event, ...args);
      });
      const withdraw = () => methods.clear();
      candidate.on('disconnect', withdraw);
      releases.push(() => {
        candidate.off('disconnect', withdraw);
        spy.mockRestore();
      });
    };
    releases.push(() => { configureSideChatSocket = undefined; });
    configureSideChatSocket(socket);
    const connectedClient = (method: string, id?: string) =>
      [...rooms].find(([candidate, methods]) => candidate.connected
        && (id === undefined || candidate.id === id) && methods.has(method))?.[0];
    const target = { serverId, accountId: 'relay-account', sessionId: 'side-chat-route-session' };
    const firstRecord = { kind: 'studio' as const, id: 'first-record' };
    const secondRecord = { kind: 'studio' as const, id: 'second-record' };
    const routeSession = createSessionFixture({ id: target.sessionId, serverId, encryptionMode: 'plain' });
    const endpoint = `/v2/sessions/${target.sessionId}`;
    const sessionHttp = createSessionMetadataHttpBoundary(() => ({ [routeSession.id]: routeSession }));
    async function answerSessionMetadata(method: 'GET' | 'PATCH', input: unknown) {
      const response = sessionHttp.handle(new URL(endpoint, 'https://relay.test'), {
        method, ...(method === 'PATCH' ? { body: JSON.stringify(input) } : {}),
      });
      if (!response) throw new Error('Missing Session metadata fixture');
      return { status: response.status, body: await response.json() };
    }
    homes.answer(serverId, `GET ${endpoint}`, { select: input => answerSessionMetadata('GET', input) });
    const { createDeferred } = await import('@/dev/testkit');
    const interruptedRenewal = createDeferred<void>();
    let renewalStarted = false;
    homes.answer(serverId, `PATCH ${endpoint}`, { select: async input => {
      if (rendererId === 'interrupted-window') {
        renewalStarted = true;
        await interruptedRenewal.promise;
        return { status: 503, body: {} };
      }
      return answerSessionMetadata('PATCH', input);
    } });
    homes.answer(serverId, `GET /v1/sessions/${target.sessionId}/messages`, {
      body: { messages: [], hasMore: false },
    });
    const sessionBatch = createSessionReadBatchHttpBoundary(request => request.path === '/v2/sessions/read-batch' ? undefined
      : homes.request(request.url, { method: request.method, headers: request.headers, signal: request.signal }));
    homes.answer(serverId, 'POST /v2/sessions/read-batch', { select: async (body, request) => {
      const url = new URL(request.url);
      const response = await sessionBatch.handle({ url, path: url.pathname, home: serverId, accountId: target.accountId,
        method: 'POST', headers: new Headers(request.init?.headers), signal: request.signal, body });
      if (!response) throw new Error('Missing Session batch fixture');
      return { status: response.status, body: await response.json() };
    } });
    async function readPersistedRoute() {
      const hydrated = await sync.ensureSessionVisibleForMessageRoute(target.sessionId, { serverId, forceRefresh: true, hydrateMessages: false });
      expect(hydrated.kind).toBe('available');
      const session = storage.getState().sessions[target.sessionId];
      if (!session) throw new Error('Side Chat Session missing after hydration');
      const route = readSessionOwnerMetadataView(session)?.sideChatUiRouteV1;
      if (!route) throw new Error('Side Chat route missing from the persisted Session');
      return route;
    }
    type RecordRef = Readonly<{ kind: 'studio'; id: string }>;
    const invoked: string[] = [];
    let sideChat: ReturnType<typeof useSideChat> = null;
    let showRecord: ((record: RecordRef) => void) | undefined;
    function CurrentContextOwner({ initialRecord }: Readonly<{ initialRecord: RecordRef }>): React.ReactElement {
      const [record, setRecord] = React.useState(initialRecord);
      showRecord = setRecord;
      sideChat = useSideChat();
      const enrichment = React.useMemo(() => ({ recordRef: record, commands: [{ title: `Choose ${record.id}`, command: {
        kind: 'hostLocal' as const,
        invoke: () => { invoked.push(record.id); return { ok: true as const }; },
      } }] }), [record]);
      usePublishCurrentUiContext(enrichment);
      return React.createElement(ClientActionReverseRuntime, { sideChatOnly: true });
    }
    const renderHost = (record: RecordRef) => renderMountedCurrentUiContext(React.createElement(SideChatHost, { enabled: true },
      React.createElement(CurrentContextOwner, { initialRecord: record })));
    const reverse = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE
        || connectedClient(`${machine.id}:${method}`) !== undefined,
      callConnectedClientRpc: async (method, payload, options) => {
        const qualifiedMethod = `${machine.id}:${method}`;
        const receiver = connectedClient(qualifiedMethod, options.answeringClient?.clientId);
        if (!receiver) return { ok: false, errorCode: 'RPC_CLIENT_NOT_AVAILABLE' };
        options.onIssued();
        if (method === RPC_METHODS.UI_ACTION_EXECUTE) return { ok: true, result: { v: 1, execution: {
          ok: false, errorCode: 'unsupported_action', error: 'current_ui_context_unavailable',
        } } };
        const wire = UiActionDispatchRequestV1Schema.parse(JSON.parse(JSON.stringify(payload)));
        const [receive] = receiver.listeners(SOCKET_RPC_EVENTS.REQUEST);
        if (!receive) throw new Error('Registered reverse RPC transport has no request receiver');
        const result = await new Promise<unknown>((resolve, reject) => {
          void Promise.resolve(receive({ method: qualifiedMethod, params: wire }, resolve)).catch(reject);
        });
        return { ok: true, result };
      },
    }));
    // This is the suite's real protocol Action executor and client reverse-dispatch boundary;
    // only its external Socket transport remains fixture-controlled.
    const caller = createActionExecutor({ clientActionExecute: reverse } as unknown as ActionExecutorDeps);
    const context = { surface: 'agent', authority: 'account_automation', serverId } as const;
    const readCommandId = async (route: Awaited<ReturnType<typeof readPersistedRoute>>, record: RecordRef) => {
      const read = await caller.execute('ui.current_context.read', {}, { ...context, sideChatUiRouteV1: route });
      expect(read, read.ok ? undefined : JSON.stringify(read)).toMatchObject({
        ok: true, result: { commands: [{ title: `Choose ${record.id}` }] },
      });
      if (!read.ok || !read.result || typeof read.result !== 'object') throw new Error('Current UI context was not returned');
      const commandId = Reflect.get(read.result, 'commands')?.[0]?.id;
      if (typeof commandId !== 'string') throw new Error('Current UI context command was not returned');
      return commandId;
    };
    expect(await caller.execute('ui.current_context.read', {}, context))
      .toEqual({ ok: false, errorCode: 'unavailable', error: 'noClient' });
    const firstRuntime = await renderHost(firstRecord);
    let firstUnmounted = false;
    let secondRuntime: Awaited<ReturnType<typeof renderHost>> | null = null;
    try {
      const firstControls = sideChat as NonNullable<ReturnType<typeof useSideChat>> | null;
      if (!firstControls) throw new Error('First mounted Side Chat Host was unavailable');
      await act(async () => {
        await expect(firstControls.open(target, firstRecord)).resolves.toEqual({ status: 'applied' });
      });
      expect(firstRuntime.findAllHostsByTestId('side-chat-sheet')).toHaveLength(1);
      const firstRoute = await readPersistedRoute();
      expect(firstRoute).toEqual({ rendererId: 'first-window', recordPin: firstRecord });
      const firstCommandId = await readCommandId(firstRoute, firstRecord);
      await expect(caller.execute('ui.current_context.command.invoke', { commandId: firstCommandId }, {
        ...context, sideChatUiRouteV1: firstRoute,
      })).resolves.toMatchObject({ ok: true });
      expect(invoked).toEqual(['first-record']);

      const reconnect = (nextRenderer: string) => act(async () => {
        const currentSocket = [...rooms.keys()].reverse().find(candidate => candidate.connected
          && candidate.id === apiSocket.getSocketId() && candidate.listeners(SOCKET_RPC_EVENTS.REQUEST).length > 0);
        if (!currentSocket) throw new Error('Account transport did not retain a reverse receiver');
        rendererId = nextRenderer;
        currentSocket.connected = false;
        delete currentSocket.id;
        for (const listener of currentSocket.listeners('disconnect')) listener('transport close');
        currentSocket.id = rendererId;
        currentSocket.connect();
      });
      try {
        await reconnect('interrupted-window');
        await vi.waitFor(() => expect(renewalStarted).toBe(true));
        expect(await readPersistedRoute()).toEqual(firstRoute);
      } finally {
        interruptedRenewal.resolve(undefined);
      }
      await reconnect('reconnected-first-window');
      const reconnectedRoute = { rendererId: 'reconnected-first-window', recordPin: firstRecord };
      await vi.waitFor(() => {
        expect(readSessionOwnerMetadataView(storage.getState().sessions[target.sessionId]!)?.sideChatUiRouteV1)
          .toEqual(reconnectedRoute);
      });
      expect(await readPersistedRoute()).toEqual(reconnectedRoute);
      await readCommandId(reconnectedRoute, firstRecord);

      await firstRuntime.unmount();
      firstUnmounted = true;
      const secondWindowSocket = [...rooms.keys()].find(candidate => candidate.connected
        && candidate.id === apiSocket.getSocketId() && candidate.listeners(SOCKET_RPC_EVENTS.REQUEST).length > 0);
      if (!secondWindowSocket) throw new Error('Account transport did not retain a reverse receiver');
      rendererId = 'second-window';
      secondWindowSocket.id = rendererId;
      sideChat = null;
      secondRuntime = await renderHost(secondRecord);
      const secondControls = sideChat as NonNullable<ReturnType<typeof useSideChat>> | null;
      if (!secondControls) throw new Error('Second mounted Side Chat Host was unavailable');
      await act(async () => {
        await expect(secondControls.open(target, secondRecord)).resolves.toEqual({ status: 'unavailable', reason: 'route_claim_refused' });
      });
      expect(secondRuntime.findAllHostsByTestId('side-chat-sheet')).toHaveLength(1);
      expect(await readPersistedRoute()).toEqual(reconnectedRoute);
      await expect(caller.execute('ui.current_context.read', {}, { ...context, sideChatUiRouteV1: firstRoute }))
        .resolves.toMatchObject({ ok: false, errorCode: 'client_not_available' });
      await expect(caller.execute('ui.current_context.command.invoke', { commandId: firstCommandId }, {
        ...context, sideChatUiRouteV1: firstRoute,
      })).resolves.toMatchObject({ ok: false, errorCode: 'client_not_available' });

      const { t } = await import('@/text');
      const reclaim = secondRuntime.findAll(node => node.props.accessibilityLabel === t('sideChat.reclaim'))
        .find(node => typeof node.props.onPress === 'function');
      if (!reclaim) throw new Error('Mounted Side Chat Reclaim control was unavailable');
      expect(secondRuntime.findAllHostsByTestId('side-chat-context-unavailable')).toHaveLength(1);
      await act(async () => { await reclaim.props.onPress(); });
      const reclaimed = await readPersistedRoute();
      expect(reclaimed).toEqual({ rendererId: 'second-window', recordPin: firstRecord });
      expect(secondRuntime.findAllHostsByTestId('side-chat-context-unavailable')).toHaveLength(0);
      expect(secondRuntime.findAllHostsByTestId('side-chat-window-context')).toHaveLength(1);
      await expect(caller.execute('ui.current_context.read', {}, {
        ...context, sideChatUiRouteV1: reclaimed,
      })).resolves.toMatchObject({ ok: false, errorCode: 'client_not_available' });
      await expect(caller.execute('ui.current_context.command.invoke', { commandId: firstCommandId }, {
        ...context, sideChatUiRouteV1: reclaimed,
      })).resolves.toMatchObject({ ok: false });

      if (!showRecord) throw new Error('Second mounted context owner was unavailable');
      const setRecord = showRecord;
      await act(async () => setRecord(firstRecord));
      const reclaimedCommandId = await readCommandId(reclaimed, firstRecord);
      expect(reclaimedCommandId).not.toEqual(firstCommandId);
      await expect(caller.execute('ui.current_context.command.invoke', { commandId: reclaimedCommandId }, {
        ...context, sideChatUiRouteV1: reclaimed,
      })).resolves.toMatchObject({ ok: true });
      await act(async () => {
        setRecord(secondRecord);
        await expect(secondControls.open(target, secondRecord)).resolves.toEqual({ status: 'applied' });
      });
      const switched = await readPersistedRoute();
      expect(switched).toEqual({ rendererId: 'second-window', recordPin: secondRecord });
      const secondCommandId = await readCommandId(switched, secondRecord);
      await expect(caller.execute('ui.current_context.command.invoke', { commandId: secondCommandId }, {
        ...context, sideChatUiRouteV1: switched,
      })).resolves.toMatchObject({ ok: true });
      expect(invoked).toEqual(['first-record', 'first-record', 'second-record']);
    } finally {
      if (secondRuntime) await secondRuntime.unmount();
      if (!firstUnmounted) await firstRuntime.unmount();
    }
    expect(await caller.execute('ui.current_context.read', {}, context))
      .toEqual({ ok: false, errorCode: 'unavailable', error: 'noClient' });
  });
  it('routes Work reads to the mounted Session owner instead of another connected client', async () => {
    const { ClientActionReverseRuntime } = await import('@/components/appShell/runtime/ClientActionReverseRuntime');
    const { registerMountedWorkReadOwner } = await import('./mountedWorkReadAction');
    const { projectWork } = await import('@/components/sessions/work/workProjection');
    const machine = createMachineFixture({ id: 'work-machine', activeAt: Date.now(), storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER });
    publishMachineActivityForTest([machine]);
    await act(async () => {
      storage.setState(state => ({ ...state, profile: { ...state.profile!, id: 'relay-account' },
        machines: { [machine.id]: machine }, machineListByServerId: {} }));
    });
    const socket = clientSockets.slice().reverse().find(candidate => candidate.listeners(SOCKET_RPC_EVENTS.REQUEST).length > 0);
    if (!socket) throw new Error('Account transport did not install its reverse receiver');
    const registered = new Set<string>();
    const emit = vi.spyOn(socket, 'emit').mockImplementation((event, ...args) => {
      const payload: unknown = args[0];
      if (payload && typeof payload === 'object' && 'method' in payload && typeof payload.method === 'string') {
        if (event === SOCKET_RPC_EVENTS.REGISTER) registered.add(payload.method);
        if (event === SOCKET_RPC_EVENTS.UNREGISTER) registered.delete(payload.method);
      }
      return socket;
    });
    releases.push(() => emit.mockRestore());
    // Socket.IO is the only synthetic hop. An earlier-sorting connected browser
    // has the generic handler but no Work owner; exact mounted registration must win.
    const reverse = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE || registered.has(`${machine.id}:${method}`),
      callConnectedClientRpc: async (method, payload, options) => {
        options.onIssued();
        if (method === RPC_METHODS.UI_ACTION_EXECUTE) return { ok: true,
          result: { v: 1, execution: { ok: true, result: { status: 'unavailable' } } } };
        const wire = UiActionDispatchRequestV1Schema.parse(JSON.parse(JSON.stringify(payload)));
        const result = await new Promise<unknown>(resolve => {
          for (const receive of socket.listeners(SOCKET_RPC_EVENTS.REQUEST)) receive({ method: `${machine.id}:${method}`, params: wire }, resolve);
        });
        return { ok: true, result };
      },
    }));
    const caller = createActionExecutor({ clientActionExecute: reverse } as unknown as ActionExecutorDeps);
    const projection = projectWork({ sessionId: 'work-lead', reportSessions: [], agentEntries: [],
      workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(), describeAgentStatus: () => '', describeProgress: () => '' });
    const runtime = await renderScreen(React.createElement(ClientActionReverseRuntime));
    let remove = () => {};
    try {
      await act(async () => {
        remove = registerMountedWorkReadOwner({ scope: { serverId, accountId: 'relay-account' }, sessionId: 'work-lead',
          isCurrent: () => true, read: () => ({ projection, transcriptLoaded: true,
            managedRuns: { phase: 'loaded', refreshFailed: false } }) });
      });
      const context = { surface: 'cli', authority: 'present_user', serverId } as const;
      expect(await caller.execute('session.work.get', { sessionId: 'work-lead' }, context))
        .toMatchObject({ ok: true, result: { status: 'ready', sessionId: 'work-lead', summary: projection.summary, items: [] } });
      expect(await caller.execute('session.work.get', { sessionId: 'unmounted' }, context))
        .toEqual({ ok: true, result: { status: 'unavailable' } });
      await act(async () => { remove(); });
      expect(await caller.execute('session.work.get', { sessionId: 'work-lead' }, context))
        .toEqual({ ok: true, result: { status: 'unavailable' } });
    } finally { await act(async () => { remove(); }); await runtime.unmount(); }
  });
  it('routes driver Library Actions through the mounted client registration and strict receiver', async () => {
    const { ClientActionReverseRuntime } = await import('@/components/appShell/runtime/ClientActionReverseRuntime');
    const { useWorkflowLibraryView } = await import('@/components/workflows/library/useWorkflowLibraryView');
    const { getBuiltinWorkflowCatalogV1 } = await import('@happier-dev/protocol/workflows/builtins/catalog');
    let offeredViews: ReturnType<typeof useWorkflowLibraryView>['offeredViews'] = [];
    function LibraryOwner() {
      offeredViews = useWorkflowLibraryView(true).offeredViews;
      return null;
    }
    const machine = createMachineFixture({ id: 'driver-machine', activeAt: Date.now(), storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER });
    publishMachineActivityForTest([machine]);
    await act(async () => {
      storage.setState(state => ({ ...state, profile: { ...state.profile!, id: 'relay-account' },
        machines: { [machine.id]: machine }, machineListByServerId: {} }));
    });
    const socket = clientSockets.slice().reverse().find(candidate => candidate.listeners(SOCKET_RPC_EVENTS.REQUEST).length > 0);
    if (!socket) throw new Error('Account transport did not install its reverse receiver');
    const registered = new Set<string>();
    // Socket.IO delivery is the external boundary. Production Runtime registration,
    // ApiSocket decoding, both Action executors and the Library controller stay real.
    const emit = vi.spyOn(socket, 'emit').mockImplementation((event, ...args) => {
      const payload: unknown = args[0];
      if (payload && typeof payload === 'object' && 'method' in payload && typeof payload.method === 'string') {
        if (event === SOCKET_RPC_EVENTS.REGISTER) registered.add(payload.method);
        if (event === SOCKET_RPC_EVENTS.UNREGISTER) registered.delete(payload.method);
      }
      return socket;
    });
    releases.push(() => emit.mockRestore());
    const reverse = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: method => registered.has(`${machine.id}:${method}`),
      callConnectedClientRpc: async (method, payload, options) => {
        const wire = UiActionDispatchRequestV1Schema.parse(JSON.parse(JSON.stringify(payload)));
        options.onIssued();
        const result = await new Promise<unknown>(resolve => {
          for (const receive of socket.listeners(SOCKET_RPC_EVENTS.REQUEST)) {
            receive({ method: `${machine.id}:${method}`, params: wire }, resolve);
          }
        });
        return { ok: true, result };
      },
    }));
    const caller = createActionExecutor({ clientActionExecute: reverse } as unknown as ActionExecutorDeps);
    // This Account-level MCP driver has no Session view or Session fixture.
    const context = { surface: 'mcp' as const, authority: 'account_automation' as const,
      defaultSessionId: 'cli-global', defaultSessionMachineId: machine.id };
    const library = await renderScreen(React.createElement(LibraryOwner));
    // A mounted Library alone cannot answer a driver: its client transport must be bound.
    expect(await caller.execute('workflow.library.view.get', {}, context))
      .toMatchObject({ ok: false, errorCode: 'unavailable', error: 'noClient' });
    expect(await caller.execute('home.runtime.get', { force: true }, context))
      .toMatchObject({ ok: false, errorCode: 'unavailable', error: 'noClient' });
    const runtime = await renderScreen(React.createElement(ClientActionReverseRuntime));
    expect(await caller.execute('home.runtime.get', { force: true }, context))
      .toMatchObject({ ok: true, result: { status: 'ready' } });
    const libraryRead = await caller.execute('workflow.library.view.get', {}, context);
    expect(libraryRead.ok).toBe(true);
    if (!libraryRead.ok) throw new Error(libraryRead.errorCode);
    // Validate the complete actual DTO, not a hand-built retired fixture shape.
    expect(ScopeActionOutputSchemas['workflow.library.view.get'].parse(libraryRead.result)).toMatchObject({
      view: 'all', searchQuery: '', offeredViews, visibleKeys: getBuiltinWorkflowCatalogV1().map(entry => entry.id) });
    await act(async () => {
      expect(await caller.execute('workflow.library.view.set', { searchQuery: 'QA-FIN35c' }, context))
        .toEqual({ ok: true, result: { ok: true } });
    });
    expect(await caller.execute('workflow.library.view.get', {}, context)).toMatchObject({ ok: true, result: { searchQuery: 'QA-FIN35c' } });
    await library.unmount();
    expect(await caller.execute('workflow.library.view.get', {}, context))
      .toMatchObject({ ok: false, errorCode: 'client_surface_unavailable' });
    await runtime.unmount();
    expect(await caller.execute('workflow.library.view.get', {}, context))
      .toMatchObject({ ok: false, errorCode: 'unavailable', error: 'noClient' });
  });
  it('reaches the captured Home registry owner through the public app Settings executor after focus changes', async () => {
    const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
    const key = 'HAPPIER_API_CORS_MAX_AGE_SECONDS';
    const anchor = `homeAdministration.serverSettings.${key}`;
    const otherServerId = await homes.addHome({ name: 'Other', serverUrl: 'https://other.test', accountId: 'other-account', active: false });
    const projection = (value: number) => ({ revision: 3, startedAt: null, entries: [{ key, value,
      source: 'home', fixed: false, editable: 'home', apply: 'restart', declaration: { type: 'int', section: 'server' } }] });
    homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {
      actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'home.settings.set': ['ui'] } },
    } }, version: 1 } });
    homes.answer(serverId, '/v1/home/settings/get', { select: async () => {
      await setActiveServerId(otherServerId, { scope: 'device' });
      return { body: projection(600) };
    } });
    homes.answer(serverId, '/v1/home/settings/set', { body: projection(900) });
    const result = await createDefaultActionExecutor().execute('settings.set', { anchor, value: 900 }, {
      surface: 'ui', serverId, expectedAccountId: 'relay-account',
    });
    expect(result).toEqual({ ok: true, result: { anchor, value: 900 } });
    expect(homes.requestsFor('/v1/home/settings/get').map(request => request.serverId)).toEqual([serverId]);
    expect(homes.requestsFor('/v1/home/settings/set')).toEqual([expect.objectContaining({ serverId,
      input: { expectedRevision: 3, values: { [key]: 900 } } })]);
  });
  it.each([
    { owner: 'Home', anchor: 'homeAdministration.serverSettings.HAPPIER_API_CORS_MAX_AGE_SECONDS', value: 900, actionId: 'home.settings.set' },
    { owner: 'Follow', anchor: 'coordination.autoFollowAssigned', value: true, actionId: 'follow.preferences.set' },
  ] as const)('never turns an outer Settings-only credential grant into ambient $owner administrative authority', async ({ anchor, value, actionId }) => {
    const key = 'HAPPIER_API_CORS_MAX_AGE_SECONDS';
    const projection = (value: number) => ({ revision: 3, startedAt: null, entries: [{ key, value,
      source: 'home', fixed: false, editable: 'home', apply: 'restart', declaration: { type: 'int', section: 'server' } }] });
    // A legitimate domain policy waiver must not waive the requester's credential grant.
    const actionsSettingsV1 = ActionsSettingsV1Schema.parse({ v: 1,
      approvalWaivedSurfaces: { [actionId]: ['agent'] },
    });
    storage.setState({ settings: { ...storage.getState().settings, actionsSettingsV1 } });
    homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {
      actionsSettingsV1,
    } }, version: 1 } });
    homes.answer(serverId, '/v1/home/settings/get', { body: projection(600) });
    homes.answer(serverId, '/v1/home/settings/set', { body: projection(900) });
    const followPath = getActionSpec('follow.preferences.get').serverTransport?.path;
    if (!followPath) throw new Error('Follow preference transport is undeclared');
    homes.answer(serverId, `GET ${followPath}`, { body: { assigned: false, direct: true, team: false, group: true } });
    homes.answer(serverId, `PUT ${followPath}`, { body: { assigned: true, direct: true, team: false, group: true } });
    // Home/Follow declarations now execute at their owning host. The strict
    // reverse-dispatch schema rejects them because they are no longer client-placed.
    const caller = createDefaultActionExecutor();
    const result = await caller.execute('settings.set', { anchor, value }, {
      surface: 'agent', authority: 'account_automation', serverId, bypassApprovals: true,
      actionRequestId: 'restricted-settings-root', externalActionCredential: {
        accountId: 'relay-account', principalId: 'limited-principal', credentialId: 'limited-credential',
        grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['settings.set'] } },
      },
    });
    expect(result).toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
    expect(homes.requestsFor('/v1/home/settings/get')).toEqual([]);
    expect(homes.requestsFor('/v1/home/settings/set')).toEqual([]);
    expect(homes.requestsFor(followPath)).toEqual([]);
    expect(homes.artifacts(serverId).list()).toEqual([]);
  });
  it.each([
    { anchor: 'homeAdministration.serverSettings.HAPPIER_API_CORS_MAX_AGE_SECONDS', value: 900, ownerId: 'home.settings.set' },
    { anchor: 'coordination.autoFollowAssigned', value: true, ownerId: 'follow.preferences.set' },
  ] as const)('routes admitted $ownerId Settings aliases through their captured domain owner', async ({ anchor, value, ownerId }) => {
    const key = 'HAPPIER_API_CORS_MAX_AGE_SECONDS';
    const projection = (value: number) => ({ revision: 3, startedAt: null, entries: [{ key, value,
      source: 'home', fixed: false, editable: 'home', apply: 'restart', declaration: { type: 'int', section: 'server' } }] });
    homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {
      actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { [ownerId]: ['ui'] } },
    } }, version: 1 } });
    storage.setState({ settings: { ...storage.getState().settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
      v: 1, approvalWaivedSurfaces: { [ownerId]: ['ui'] },
    }) } });
    homes.answer(serverId, '/v1/home/settings/get', { body: projection(600) });
    homes.answer(serverId, '/v1/home/settings/set', { body: projection(900) });
    const followPath = getActionSpec('follow.preferences.get').serverTransport?.path;
    if (!followPath) throw new Error('Follow preference transport is undeclared');
    homes.answer(serverId, `GET ${followPath}`, { body: { assigned: false, direct: true, team: false, group: true } });
    homes.answer(serverId, `PUT ${followPath}`, { body: { assigned: true, direct: true, team: false, group: true } });
    const caller = createDefaultActionExecutor();
    const result = await caller.execute('settings.set', { anchor, value }, {
      surface: 'ui', authority: 'present_user', serverId, bypassApprovals: true, actionRequestId: 'settings-alias-request',
    });
    expect(result).toEqual({ ok: true, result: { anchor, value } });
    const isHomeSetting = ownerId === 'home.settings.set';
    const requests = homes.requestsFor(isHomeSetting ? '/v1/home/settings/set' : followPath);
    expect(requests.every(request => request.serverId === serverId)).toBe(true);
    const method = isHomeSetting ? 'POST' : 'PUT';
    expect(requests.filter(request => request.method === method).map(request => request.input)).toEqual([
      isHomeSetting ? { expectedRevision: 3, values: { [key]: 900 } }
        : { defaultRules: { assigned: true } },
    ]);
  });
  it('presents nested Account Home confirmation with the original requester and honors cancellation', async () => {
    const key = 'HAPPIER_API_CORS_MAX_AGE_SECONDS';
    const anchor = `homeAdministration.serverSettings.${key}`;
    // UI danger writes are normally direct; this Home policy explicitly requires
    // approval and must survive the outer Settings Action's approved bypass.
    // Seed the captured Account's policy through its owner, including hydration.
    await homes.requireUiApproval(serverId, 'home.settings.set');
    homes.answer(serverId, '/v1/home/settings/get', { body: { revision: 3, startedAt: null, entries: [{ key, value: 600,
      source: 'home', fixed: false, editable: 'home', apply: 'restart', declaration: { type: 'int', section: 'server' } }] } });
    const confirm = vi.fn<NonNullable<ActionExecutorDeps['presentUserActionConfirmation']>>(async () => false);
    const caller = createDefaultActionExecutor({ presentUserActionConfirmation: confirm });
    const result = await caller.execute('settings.set', { anchor, value: 900 }, {
      surface: 'ui', authority: 'present_user', serverId, bypassApprovals: true, actionRequestId: 'nested-home-request',
    });
    expect(homes.requestsFor('/v1/home/settings/set').map(request => request.path)).toEqual([]);
    expect(result).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
    expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      actionId: 'home.settings.set', context: expect.objectContaining({
        actionRequestId: 'nested-home-request', surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      }),
    }));
    expect(homes.artifacts(serverId).list()).toEqual([]);
  });
  it('opens one canonical editable authoring draft through the real answering-client owner', async () => {
    const actionId = ActionIdSchema.parse('session.authoring.open');
    const scope = { serverId, accountId: 'relay-account' };
    const before = listNewSessionDraftProjections(scope).length;
    const sessionsBefore = storage.getState().sessions;
    const receive = createUiClientActionReverseHandler({ ...scope, isCurrent: () => true });
    const result = await receive({ v: 1, actionId, input: { seed: {
      prompt: 'Help me author this checkout.', profileId: 'profile-review',
      placement: { kind: 'exactTarget', serverId, machineId: 'machine-authoring', directory: '/checkout' },
    } }, context: { surface: 'agent', authority: 'account_automation' } }, { signal: new AbortController().signal });
    expect(result).toMatchObject({ v: 1, execution: { ok: true, result: { kind: 'opened', destination: 'newSession' } } });
    const execution = result.execution;
    if (!execution.ok || !('result' in execution)) throw new Error('Authoring did not open');
    const acknowledgement = SessionAuthoringOpenResultV1Schema.parse(execution.result);
    if (acknowledgement.kind !== 'opened') throw new Error('Authoring did not open');
    const draft = readNewSessionDraftProjectionFromRepository({ scope, draftId: acknowledgement.draftId });
    expect(draft?.draft).toMatchObject({
      input: 'Help me author this checkout.', selectedProfileId: 'profile-review',
      selectedMachineId: 'machine-authoring', targetServerId: serverId, selectedPath: '/checkout',
      executionTarget: { kind: 'machine', target: { serverId, machineId: 'machine-authoring' } },
    });
    expect(listNewSessionDraftProjections(scope)).toHaveLength(before + 1);
    expect(navigation.push).toHaveBeenLastCalledWith({ pathname: '/new', params: {
      draftId: acknowledgement.draftId, draftServerId: scope.serverId, draftAccountId: scope.accountId,
      spawnServerId: serverId, machineId: 'machine-authoring',
    } });
    expect(storage.getState().sessions).toBe(sessionsBefore);
  });
  it('opens a New Session draft from an extension tab without creating a Session', async () => {
    const { captureBrowserContext } = await import('../../../../../cli/src/daemon/browser/extensionBridge/captureBrowserContext');
    const scope = { serverId, accountId: 'relay-account' };
    const browserTab = { machineId: 'browser-machine', connectionId: 'originating-profile', tabId: 7 };
    const afterResponse = vi.fn<(effect: () => Promise<void>) => void>();
    const sessionsBefore = storage.getState().sessions;
    const receive = createUiClientActionReverseHandler({ ...scope, isCurrent: () => true });
    const request = {
      v: 1, actionId: 'session.authoring.open', input: { browserTab,
        browserContext: captureBrowserContext({ mode: 'tab', destination: 'active_session', url: 'https://example.test/', title: 'Source tab', payload: {} }) },
      context: { surface: 'ui', authority: 'account_automation' },
    };
    const signal = new AbortController().signal;
    expect(await receive(request, { signal, afterResponse })).toMatchObject({
      execution: { ok: true, result: { kind: 'browser_tab_handoff_opened' } },
    });
    expect(afterResponse).toHaveBeenCalledOnce();
    expect(storage.getState().sessions).toBe(sessionsBefore);
    expect(await receive({ ...request, context: { surface: 'agent', authority: 'account_automation' } }, { signal, afterResponse }))
      .toMatchObject({ execution: { ok: true, result: { kind: 'unavailable', reason: 'origin_unavailable' } } });
    expect(afterResponse).toHaveBeenCalledOnce();

    const { Modal } = await import('@/modal');
    const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
    const show = vi.spyOn(Modal, 'show').mockReturnValue('session-picker');
    releases.push(() => { alert.mockRestore(); show.mockRestore(); });
    const present = afterResponse.mock.calls[0]![0];
    navigation.push.mockClear();
    await present();
    expect(alert).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pathname: '/new' }));

    const session = createSessionFixture({ id: 'tab-session', serverId, active: true });
    storage.getState().applySessions([session]);
    navigation.push.mockClear();
    const choosing = present();
    await vi.waitFor(() => expect(show).toHaveBeenCalledOnce());
    const picker = show.mock.calls[0]![0].props as Readonly<{
      readPage: SessionSelectionPageReader; onResolve(selection: null): void;
    }>;
    expect(picker.readPage.serverId).toBe(serverId);
    expect((await picker.readPage.read(null, signal)).rows.map(row => row.address.sessionId)).toEqual(['tab-session']);
    picker.onResolve(null);
    await choosing;
    expect(alert).not.toHaveBeenCalled();
    expect(navigation.push).not.toHaveBeenCalled();
  });
  it('routes CLI Find to its mounted surface and preserves no-surface and no-client results', async () => {
    const { createFileViewerFindModel } = await import('@/components/workspaces/files/details/useFileViewerFind');
    const { listActionCliCommandDeclarations } = await import('@happier-dev/protocol/actions/actionSpecs');
    const find = createFindSurfaceRegistry();
    const model = createFileViewerFindModel(() => ({ path: 'ci.log', mode: 'file', text: 'needle\nneedle' }));
    releases.push(registerFindActionRuntime(find));
    releases.push(find.register({ surfaceId: 'file:ci-log', controller: model, open: model.open,
      containsFocus: () => false, isOpen: () => model.getSnapshot().open, isInputFocused: () => false }));
    const receive = createUiClientActionReverseHandler({ serverId, accountId: 'relay-account', isCurrent: () => true });
    let connected = true;
    let transportAvailable = true;
    // Replace only the network hop; both Action executors and the mounted Find model stay real.
    const clientActionExecute = createClientActionReverseDispatcher(() => transportAvailable ? {
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (_method, payload, options) => {
        if (!connected) return { ok: false, errorCode: 'RPC_CLIENT_NOT_AVAILABLE' };
        options.onIssued();
        return { ok: true, result: await receive(payload, { signal: options.signal ?? new AbortController().signal }) };
      },
    } : null);
    const caller = createActionExecutor({ clientActionExecute });
    const context = { surface: 'cli', authority: 'account_automation', defaultSessionId: 'caller-session' } as const;
    expect(await caller.execute('ui.find', { op: 'set', query: 'needle', target: 'file:ci-log' }, context))
      .toMatchObject({ ok: true, result: { status: 'results', current: 1, total: 2 } });
    expect(await caller.execute('ui.find', { op: 'step', direction: 1, target: 'file:ci-log' }, context))
      .toMatchObject({ ok: true, result: { current: 2, total: 2 } });
    expect(await caller.execute('ui.find', { op: 'read', target: 'not-mounted' }, context))
      .toEqual({ ok: true, result: { status: 'noMountedSurface' } });
    connected = false;
    expect(await caller.execute('ui.find', { op: 'read', target: 'file:ci-log' }, context))
      .toEqual({ ok: true, result: { status: 'unavailable', reason: 'noClient' } });
    transportAvailable = false;
    expect(await caller.execute('ui.find', { op: 'read', target: 'file:ci-log' }, context))
      .toMatchObject({ ok: false, errorCode: 'machine_transport_unavailable' });
    expect(model.query).toBe('needle');
    expect(listActionCliCommandDeclarations().filter(({ spec }) => spec.id === 'ui.find').map(({ binding }) => binding.path))
      .toEqual([['ui', 'find']]);
  });
  it.each(['agent', 'mcp'] as const)('executes Find, Next and workspace list through the real app executor on %s', async surface => {
    const find = createFindSurfaceRegistry();
    releases.push(registerFindActionRuntime(find));
    find.register({ surfaceId: 'chat:caller-session', containsFocus: () => true,
      open() {}, isOpen: () => true, isInputFocused: () => true, controller: {
        query: 'private corpus query', options: { regex: false, matchCase: false },
        status: { kind: 'results', current: 0, total: 2, coverage: 'loaded' }, capabilities: { regex: true, stop: true },
        setQuery() {}, setOptions() {}, step() {}, stop() {}, close() {},
      } });
    let navigatedHome: string | null | undefined;
    // The mounted navigation effect is the UI boundary; Account capture, policy,
    // schemas, Action executor and runtime registry above it remain real.
    releases.push(registerPendingNavigationRuntime(async options => {
      navigatedHome = options.expectedServerId; return { status: 'opened' };
    }));
    const state = createWorkspaceState(createWorkspaceEmptyTab('visible-tab'));
    releases.push(registerMountedWorkspaceAction(async ({ actionId }) => {
      if (actionId !== 'workspace.tabs.list') throw new Error('unexpected Action');
      return projectWorkspaceTabsList(state);
    }));
    // Only the network hop is replaced. Both dispatchers and both canonical
    // executors run, including the real credential/store/network testkit.
    const receive = createUiClientActionReverseHandler({ serverId, accountId: 'relay-account', isCurrent: () => true });
    const clientActionExecute = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE
        || method === sessionUiActionClientRpcMethod(),
      callConnectedClientRpc: async (_method, payload, options) => {
        expect(UiActionDispatchRequestV1Schema.parse(payload).context).toMatchObject({ surface, authority: 'account_automation' });
        options.onIssued();
        return { ok: true, result: await receive(payload, { signal: options.signal ?? new AbortController().signal }) };
      },
    }));
    const caller = createActionExecutor({ clientActionExecute } as unknown as ActionExecutorDeps);
    const context = { surface, authority: 'account_automation' as const, defaultSessionId: 'caller-session' };
    expect(await caller.execute('ui.find', { op: 'read' }, context)).toEqual({ ok: true,
      result: { status: 'results', current: 0, total: 2, coverage: 'loaded' } });
    expect(await caller.execute('session.pending.next', {}, context)).toEqual({ ok: true, result: { status: 'opened' } });
    expect(navigatedHome).toBe(serverId);
    expect(await caller.execute('workspace.tabs.list', {}, context)).toEqual({ ok: true, result: projectWorkspaceTabsList(state) });
  });

  it.each(['ui', 'agent', 'mcp'] as const)('reuses a same-Home Voice carrier through the admitted client continuation on %s', async (surface) => {
    const previousAdapters = getVoiceAdapterRegistry().list();
    registerVoiceAdapters([createLocalConversationVoiceAdapter()]);
    releases.push(() => registerVoiceAdapters(previousAdapters));
    const rootId = 'teleport-root';
    const carrierId = 'teleport-carrier';
    let expectedCarrierId = carrierId;
    const machine = createMachineFixture({ id: 'teleport-machine', activeAt: Date.now(),
      storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER });
    publishMachineActivityForTest([machine]);
    const machineRow = createPlainMachineRowFixture({ id: machine.id, accountId: 'relay-account' });
    homes.answer(serverId, '/v1/machines', { body: [machineRow] });
    homes.answer(serverId, `/v1/machines/${machine.id}`, { body: { machine: machineRow } });
    const resumedCarrierIds: string[] = [];
    answerDaemonRpc = (qualifiedMethod, params, serverUrl) => {
      expect(serverUrl?.replace(/\/+$/, '')).toBe('https://relay.test');
      const separator = qualifiedMethod.indexOf(':');
      expect(qualifiedMethod.slice(0, separator)).toBe(machine.id);
      const method = qualifiedMethod.slice(separator + 1);
      if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
        // This daemon has no optional installed-plugin projection. Bundled
        // Agent identity is resolved by the real canonical catalog owner.
        return { error: 'RPC method not found', errorCode: 'RPC_METHOD_NOT_FOUND' };
      }
      if (method !== RPC_METHODS.SPAWN_HAPPY_SESSION && method !== RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE) {
        throw new Error('Unexpected Voice daemon method: ' + method);
      }
      const resume = SessionResumeRequestV1Schema.parse(params);
      expect(resume).toMatchObject({ type: 'resume-session', sessionId: expectedCarrierId,
        directory: '/Users/tester/project', agentTarget: { kind: 'agent',
          identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } });
      resumedCarrierIds.push(resume.sessionId);
      return { type: 'success', sessionId: resume.sessionId };
    };
    const voice = voiceSettingsParse({ providerId: 'local_conversation', providers: {
      local_conversation: { schemaVersion: 1, config: {
        conversationMode: 'agent', agent: { stayInVoiceHome: false, teleportEnabled: true },
      } },
    } });
    // The restored Account's first settings application can land after restore
    // resolves; seed Voice once it has, so the settings owner keeps the seed.
    await vi.waitFor(() => expect(storage.getState().settingsVersion).not.toBeNull());
    const previousVoice = storage.getState().settings.voice;
    releases.push(() => storage.setState(state => ({ settings: { ...state.settings, voice: previousVoice } })));
    storage.setState(state => ({ ...state,
      settings: { ...state.settings, voice },
      machines: { [machine.id]: machine }, machineListByServerId: { [serverId]: [machine] },
    }));
    const metadata = { path: '/Users/tester/project', homeDir: '/Users/tester',
      host: 'tester.local', machineId: machine.id, flavor: 'codex',
      codexBackendMode: 'appServer', codexSessionId: 'teleport-root-thread' };
    const carrierMetadata = { ...metadata,
      codexSessionId: 'teleport-carrier-thread',
      // Reuse requires the carrier's admitted permission to match the Voice recipe.
      permissionMode: 'read-only' as const,
      systemSessionV1: { v: 1 as const, key: 'voice_conversation', hidden: true },
      voiceConversationScopeV1: { v: 1 as const, kind: 'session_root' as const, sessionRootId: rootId },
    };
    storage.getState().applySessions([
      createSessionFixture({ id: rootId, serverId, metadata }),
      createSessionFixture({ id: carrierId, serverId, metadata: carrierMetadata }),
    ]);
    const root = createPlainSessionCurrentProjectionRecordFixture({ id: rootId, metadata });
    homes.answer(serverId, `GET /v2/sessions/${rootId}${buildSessionDetailAccessProjectionQuery(serverId)}`, { body: { session: root } });
    const carrierPath = `/v2/sessions/${carrierId}`;
    const sessionBatch = createSessionReadBatchHttpBoundary(request => request.path === '/v2/sessions/read-batch' ? undefined
      : homes.request(request.url, { method: request.method, headers: request.headers, signal: request.signal }));
    homes.answer(serverId, 'POST /v2/sessions/read-batch', { select: async (body, request) => {
      const url = new URL(request.url);
      const response = await sessionBatch.handle({ url, path: url.pathname, home: serverId, accountId: 'relay-account',
        method: 'POST', headers: new Headers(request.init?.headers), signal: request.signal, body });
      if (!response) throw new Error('Expected the canonical Session batch fixture to respond');
      return { status: response.status, body: await response.json() };
    } });
    const serveCarrier = (id: string, carriedMetadata: typeof carrierMetadata) => {
      let carrier = createPlainSessionCurrentProjectionRecordFixture({ id, metadata: carriedMetadata });
      const path = `/v2/sessions/${id}`;
      homes.answer(serverId, `GET ${path}${buildSessionDetailAccessProjectionQuery(serverId)}`, { select: () => ({ body: { session: carrier } }) });
      homes.answer(serverId, `PATCH ${path}`, { select: input => {
        // Only the Home's HTTP tuple storage/ACK is replaced; Sync's parser,
        // privacy projection, binding and carrier custody remain real.
        const patch = SessionMetadataTuplePatchV1Schema.parse(input);
        if (patch.mode !== 'owner') throw new Error('Expected an owner metadata tuple');
        expect(patch.sharedMetadata.expectedVersion).toBe(carrier.metadataVersion);
        expect(patch.agentState.expectedVersion).toBe(carrier.agentStateVersion);
        carrier = { ...carrier, metadata: patch.sharedMetadata.ciphertext,
          metadataVersion: carrier.metadataVersion + 1, ownerMetadata: patch.ownerMetadata,
          agentState: patch.agentState.ciphertext, agentStateVersion: carrier.agentStateVersion + 1 };
        return { body: SessionMetadataTuplePatchSuccessV1Schema.parse({ success: true,
          metadataLayoutVersion: 1, sharedMetadata: { version: carrier.metadataVersion },
          agentState: { version: carrier.agentStateVersion } }) };
      } });
      releases.push(() => voiceSessionBindingStore.getState().unbind(id));
      return () => carrier;
    };
    const readCarrier = serveCarrier(carrierId, carrierMetadata);
    const receive = createUiClientActionReverseHandler({ serverId, accountId: 'relay-account', isCurrent: () => true });
    const clientActionExecute = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
      callConnectedClientRpc: async (_method, payload, options) => {
        options.onIssued();
        return { ok: true, result: await receive(payload, { signal: options.signal ?? new AbortController().signal }) };
      },
    }));
    const caller = createActionExecutor({ clientActionExecute });
    const result = await caller.execute('ui.voice_agent.teleport', { sessionId: rootId },
      { surface, authority: surface === 'ui' ? 'present_user' : 'account_automation',
        ...(surface === 'agent' ? { defaultSessionId: rootId } : {}) });
    expect(result)
      .toEqual({ ok: true, result: { ok: true, sessionId: rootId } });
    expect(resumedCarrierIds).toEqual([carrierId]);
    expect(voiceSessionBindingStore.getState().getByControlSessionId(VOICE_AGENT_GLOBAL_SESSION_ID))
      .toMatchObject({ conversationSessionAddress: { serverId, sessionId: carrierId },
        targetSessionAddress: { serverId, sessionId: rootId } });
    expect(readCarrier().metadataVersion).toBeGreaterThan(1);
    expect(homes.requestsFor(carrierPath).every(request => request.serverId === serverId)).toBe(true);
    if (surface === 'agent') {
      // An Agent acts on any Session its person can view, not only its own
      // (b98bf81b619, owner ruling 12-10). Voice continues that Session's own conversation there.
      expectedCarrierId = 'another-carrier';
      const anotherMetadata = { ...carrierMetadata, codexSessionId: 'another-carrier-thread',
        voiceConversationScopeV1: { v: 1 as const, kind: 'session_root' as const, sessionRootId: 'another-root' } };
      serveCarrier(expectedCarrierId, anotherMetadata);
      storage.getState().applySessions([createSessionFixture({ id: 'another-root', serverId, metadata }),
        createSessionFixture({ id: expectedCarrierId, serverId, metadata: anotherMetadata })]);
      expect(await caller.execute('ui.voice_agent.teleport', { sessionId: 'another-root' }, {
        surface, authority: 'account_automation', defaultSessionId: rootId,
      })).toEqual({ ok: true, result: { ok: true, sessionId: 'another-root' } });
      expect(voiceSessionBindingStore.getState().getByControlSessionId(VOICE_AGENT_GLOBAL_SESSION_ID))
        .toMatchObject({ conversationSessionAddress: { serverId, sessionId: expectedCarrierId },
          targetSessionAddress: { serverId, sessionId: 'another-root' } });
    }
  });

  it('refuses Voice teleport before carrier publication when the target, provider, binding or relay is unavailable', async () => {
    const previousVoice = storage.getState().settings.voice;
    releases.push(() => storage.setState(state => ({ settings: { ...state.settings, voice: previousVoice } })));
    const receive = createUiClientActionReverseHandler({ serverId, accountId: 'relay-account', isCurrent: () => true });
    const connected = () => ({
      hasConnectedClientRpcHandler: (method: string) => method === RPC_METHODS.UI_ACTION_EXECUTE,
      callConnectedClientRpc: async (_method: string, payload: unknown, options: { onIssued(): void; signal?: AbortSignal }) => {
        options.onIssued();
        return { ok: true as const, result: await receive(payload, { signal: options.signal ?? new AbortController().signal }) };
      },
    });
    const caller = createActionExecutor({ clientActionExecute: createClientActionReverseDispatcher(connected) });
    const context = { surface: 'ui' as const, authority: 'present_user' as const };
    expect(await caller.execute('ui.voice_agent.teleport', {}, context)).toMatchObject({ ok: false, errorCode: 'session_not_selected' });
    for (const [agent, code] of [
      [{ stayInVoiceHome: false, teleportEnabled: false }, 'VOICE_TELEPORT_DISABLED'],
      [{ stayInVoiceHome: true, teleportEnabled: true }, 'VOICE_TELEPORT_BLOCKED_BY_HOME'],
    ] as const) {
      storage.setState(state => ({ settings: { ...state.settings, voice: voiceSettingsParse({
        providerId: 'local_conversation', providers: { local_conversation: { schemaVersion: 1,
          config: { conversationMode: 'agent', agent } } },
      }) } }));
      expect(await caller.execute('ui.voice_agent.teleport', { sessionId: 'unbound-root' }, context))
        .toMatchObject({ ok: false, errorCode: code });
    }
    const previousAdapters = getVoiceAdapterRegistry().list();
    registerVoiceAdapters([]);
    releases.push(() => registerVoiceAdapters(previousAdapters));
    storage.setState(state => ({ settings: { ...state.settings, voice: voiceSettingsParse({
      providerId: 'local_conversation', providers: { local_conversation: { schemaVersion: 1,
        config: { conversationMode: 'agent', agent: { stayInVoiceHome: false, teleportEnabled: true } } } },
    }) } }));
    expect(await caller.execute('ui.voice_agent.teleport', { sessionId: 'unbound-root' }, context))
      .toMatchObject({ ok: false, errorCode: 'VOICE_TELEPORT_UNAVAILABLE' });
    storage.setState(state => ({ settings: { ...state.settings, voice: voiceSettingsParse({ providerId: 'off' }) } }));
    expect(await caller.execute('ui.voice_agent.teleport', { sessionId: 'unbound-root' }, context))
      .toMatchObject({ ok: false, errorCode: 'VOICE_TELEPORT_UNAVAILABLE' });
    const unavailable = createActionExecutor({ clientActionExecute: createClientActionReverseDispatcher(() => null) });
    expect(await unavailable.execute('ui.voice_agent.teleport', { sessionId: 'unbound-root' }, context))
      .toMatchObject({ ok: false, errorCode: 'machine_transport_unavailable' });
    expect(homes.requests.some(request => request.path.startsWith('/v2/sessions/unbound-root'))).toBe(false);
  });

  it.each(['homes.switch', 'homes.connect_and_focus', 'homes.forget'] as const)(
    'settles %s on the named requester client before changing its device',
    async (id) => {
      const actionId = ActionIdSchema.parse(id);
      const address = 'https://d26-target.test';
      const target = await homes.addHome({ name: 'Target', serverUrl: address, accountId: null, active: false });
      const profiles = await import('@/sync/domains/server/serverProfiles');
      if (id === 'homes.connect_and_focus') await profiles.removeServerProfile(target);
      const { selectRpcTarget } = await import('../../../../../server/sources/app/api/socket/rpc/rpcTargetSelection');
      const { Modal } = await import('@/modal');
      const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
      releases.push(() => confirm.mockRestore());
      const signal = new AbortController().signal;
      const requester = { id: 'requester-client', accountId: 'relay-account' };
      const installed = { id: 'installed-account-client', accountId: 'installed-account' };
      const receive = createUiClientActionReverseHandler({ serverId, accountId: requester.accountId, isCurrent: () => true });
      const received: { afterReply?: () => Promise<void> } = {};
      const deliveryContext = { signal, afterResponse: (effect: () => Promise<void>) => { received.afterReply = effect; } };
      const dispatch = createClientActionReverseDispatcher(() => ({
        hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
        callConnectedClientRpc: async (method, request, options) => {
          expect(method).toBe(RPC_METHODS.UI_ACTION_EXECUTE);
          expect(options.principalAccountId).toBe(requester.accountId);
          // Socket.IO boundary: the server has already selected the authenticated Account's eligible sockets.
          const eligible = [requester, installed].filter(client => client.accountId === options.principalAccountId);
          const selection = selectRpcTarget({
            targets: eligible.map(client => ({ id: client.id, timeout: () => ({
              emitWithAck: async () => await receive(JSON.parse(JSON.stringify(request)), deliveryContext),
            }) })),
            answeringClient: options.answeringClient,
          });
          if (selection.type !== 'target') return { ok: false, errorCode: 'RPC_CLIENT_NOT_AVAILABLE' };
          options.onIssued();
          return { ok: true, result: await selection.target.timeout(0).emitWithAck(SOCKET_RPC_EVENTS.REQUEST, request) };
        },
      }));
      const caller = createActionExecutor({ clientActionExecute: dispatch,
        actionAutomations: createEmptyActionAutomationPortV1(requester.accountId) });
      const invocation = {
        surface: 'agent', authority: 'account_automation', runtimeAccountId: installed.accountId, serverId,
        actionCaller: { kind: 'session', sessionId: 'requester-session', starterDepth: 0, turnDepth: 0 }, defaultSessionId: 'requester-session',
        actionRequestId: 'change-home',
        externalActionExecutionAuthorization: {
          v: 1, token: 'fixture-requester-authorization', binding: {
            accountId: requester.accountId, custodianAccountId: installed.accountId,
            authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: serverId,
            machineId: 'shared-machine', installationId: 'shared-machine-installation', actionId,
            requestId: 'change-home', requestEnvelopeDigest: 'a'.repeat(43),
            target: { kind: 'machine', machineId: 'shared-machine' },
          },
        },
      } as const;
      const input = id === 'homes.connect_and_focus' ? { address, scope: 'device' }
        : id === 'homes.switch' ? { targetHomeId: target, scope: 'device' } : { targetHomeId: target };
      expect(await caller.execute(actionId, input, invocation)).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
      expect(await caller.execute(actionId, { ...input, clientId: installed.id }, invocation))
        .toMatchObject({ ok: false, errorCode: 'client_not_available' });
      expect(await caller.execute(actionId, { ...input, clientId: 'disconnected-app' }, invocation))
        .toMatchObject({ ok: false, errorCode: 'client_not_available' });
      expect(received.afterReply).toBeUndefined();
      if (id !== 'homes.connect_and_focus') {
        expect(await caller.execute(actionId, { ...input, clientId: requester.id, targetHomeId: 'missing-home' }, invocation))
          .toMatchObject({ ok: false, errorCode: 'home_unknown' });
      }
      if (id === 'homes.forget') {
        confirm.mockResolvedValueOnce(false);
        expect(await caller.execute(actionId, { ...input, clientId: requester.id }, invocation))
          .toMatchObject({ ok: false, errorCode: 'approval_canceled' });
        expect(received.afterReply).toBeUndefined();
      }
      expect(await caller.execute(actionId, { ...input, clientId: requester.id }, invocation))
        .toMatchObject({ ok: true, result: { status: 'accepted', serverId: target } });
      expect(profiles.getActiveServerId()).toBe(serverId);
      expect(profiles.getServerProfileById(target)).toBeTruthy();
      expect(received.afterReply).toBeTypeOf('function');
      await received.afterReply?.();
      if (id === 'homes.forget') expect(profiles.getServerProfileById(target)).toBeNull();
      else expect(profiles.getActiveServerId()).toBe(target);
    },
  );

  it('does not create a second approval at the trusted continuation', async () => {
    homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {
      actionsSettingsV1: { v: 1, actions: { 'ui.find': { approvalRequiredSurfaces: ['mcp'] } } },
    } }, version: 1 } });
    const receive = createUiClientActionReverseHandler({ serverId, accountId: 'relay-account', isCurrent: () => true });
    expect(await receive({ v: 1, actionId: 'ui.find', input: { op: 'read' }, context: { surface: 'mcp', authority: 'account_automation' } },
      { signal: new AbortController().signal })).toEqual({ v: 1, execution: { ok: true, result: { status: 'noMountedSurface' } } });
    expect(homes.artifacts(serverId).list()).toEqual([]);
  });

  it('refuses a caller-authored bypass or another Account before disclosure', async () => {
    const receive = createUiClientActionReverseHandler({ serverId, accountId: 'another-account', isCurrent: () => true });
    const request = { v: 1, actionId: 'ui.find', input: { op: 'read' }, context: { surface: 'agent', authority: 'account_automation' } };
    expect(await receive({ ...request, context: { ...request.context, bypassApprovals: true } }, { signal: new AbortController().signal }))
      .toMatchObject({ execution: { ok: false, errorCode: 'invalid_action_input' } });
    expect(await receive(request, { signal: new AbortController().signal }))
      .toMatchObject({ execution: { ok: false, errorCode: 'action_account_scope_changed' } });
  });

  it('withholds a retired Account read without claiming that an effect may have happened', async () => {
    let current = true;
    const state = createWorkspaceState(createWorkspaceEmptyTab('private-tab'));
    releases.push(registerMountedWorkspaceAction(async ({ actionId }) => {
      if (actionId !== 'workspace.tabs.list') throw new Error('Unexpected Action');
      current = false;
      return projectWorkspaceTabsList(state);
    }));
    const receive = createUiClientActionReverseHandler({ serverId, accountId: 'relay-account', isCurrent: () => current });
    expect(await receive({ v: 1, actionId: 'workspace.tabs.list', input: {},
      context: { surface: 'agent', authority: 'account_automation' } }, { signal: new AbortController().signal }))
      .toEqual({ v: 1, execution: { ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' } });
  });

  it('keeps a content-free cause when an issued client effect loses its Account before its receipt', async () => {
    let current = true;
    releases.push(registerPendingNavigationRuntime(async () => {
      current = false;
      return { status: 'none' };
    }));
    const receive = createUiClientActionReverseHandler({ serverId, accountId: 'relay-account', isCurrent: () => current });
    expect(await receive({ v: 1, actionId: 'session.pending.next', input: {},
      context: { surface: 'agent', authority: 'account_automation' } }, { signal: new AbortController().signal }))
      .toEqual({ v: 1, execution: { ok: false, errorCode: 'outcome_uncertain', error: 'outcome_uncertain',
        details: { reason: 'client_account_scope_changed' } } });
  });

  it('keeps a mounted Machine continuation current when another Machine appears, and retires it on unmount', async () => {
    const { ClientActionReverseRuntime } = await import('@/components/appShell/runtime/ClientActionReverseRuntime');
    const machine = createMachineFixture({ id: 'machine-one', activeAt: Date.now() });
    const another = createMachineFixture({ id: 'machine-two', activeAt: Date.now() });
    publishMachineActivityForTest([machine]);
    await act(async () => {
      storage.setState(state => ({ ...state, profile: { ...(state.profile ?? {}), id: 'relay-account' },
        machines: { [machine.id]: machine }, machineListByServerId: {} }));
    });
    // Observe the real registry, not a replacement for its retirement behavior.
    const registered = vi.spyOn(apiSocket, 'registerMachineScopedRpcHandler');
    releases.push(() => registered.mockRestore());
    const screen = await renderScreen(React.createElement(ClientActionReverseRuntime));
    const initial = registered.mock.calls.find(([id, method]) => id === machine.id && method === RPC_METHODS.UI_ACTION_EXECUTE);
    if (!initial) throw new Error('Mounted client did not register its Action handler');
    const receive = initial[2];
    const request = { v: 1, actionId: 'ui.find', input: { op: 'read' }, context: { surface: 'agent', authority: 'account_automation' } };
    expect(await receive(request, { signal: new AbortController().signal }))
      .toEqual({ v: 1, execution: { ok: true, result: { status: 'noMountedSurface' } } });
    await act(async () => {
      publishMachineActivityForTest([another]);
      storage.setState(state => ({ ...state, machines: { [machine.id]: machine, [another.id]: another } }));
    });
    expect(await receive(request, { signal: new AbortController().signal }))
      .toMatchObject({ execution: { ok: true, result: { status: 'noMountedSurface' } } });
    await screen.unmount();
    expect(await receive(request, { signal: new AbortController().signal }))
      .toMatchObject({ execution: { ok: false, errorCode: 'target_unavailable' } });
  });

  it('advertises window-mounted Session and Work handlers through the sole main reverse responder', async () => {
    const { ClientActionReverseRuntime } = await import('@/components/appShell/runtime/ClientActionReverseRuntime');
    const { observeDesktopAppWindowSurfaces } = await import('@/desktop/window/appWindowSurface');
    const desktop = await import('@/utils/platform/desktopHost');
    const { sessionUiActionClientRpcMethod, mountedWorkReadClientRpcMethod } = await import('@happier-dev/protocol/actions/clientDispatchV1');
    const scope = { serverId, accountId: 'relay-account' };
    // Native reports committed mounted membership, not a persisted restore target.
    // The surface projection and reverse registrations remain real.
    const listen = vi.spyOn(desktop, 'listenDesktopHostEvent').mockResolvedValue(() => {});
    const invoke = vi.spyOn(desktop, 'invokeDesktopHost').mockResolvedValue([{
      windowId: 'rpc-window', homeId: serverId, accountId: scope.accountId, sessionId: 'window-session', focused: false,
      methods: [sessionUiActionClientRpcMethod(), mountedWorkReadClientRpcMethod('session.work.get', 'window-session')],
    }]);
    let stopObserving: (() => void) | undefined;
    const machine = createMachineFixture({ id: 'window-actions-machine', activeAt: Date.now() });
    publishMachineActivityForTest([machine]);
    await act(async () => storage.setState(current => ({ profile: { ...current.profile!, id: scope.accountId },
      machines: { [machine.id]: machine }, machineListByServerId: {} })));
    const registered = vi.spyOn(apiSocket, 'registerMachineScopedRpcHandler');
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
      stopObserving = await observeDesktopAppWindowSurfaces();
      screen = await renderScreen(React.createElement(ClientActionReverseRuntime));
      const methods = registered.mock.calls.filter(([id]) => id === machine.id).map(([, method]) => method);
      expect(methods).toContain(sessionUiActionClientRpcMethod());
      expect(methods).toContain(mountedWorkReadClientRpcMethod('session.work.get', 'window-session'));
      expect(methods.filter(method => method === RPC_METHODS.UI_ACTION_EXECUTE)).toHaveLength(1);
    } finally {
      await screen?.unmount(); stopObserving?.(); registered.mockRestore(); listen.mockRestore(); invoke.mockRestore();
    }
  });
});
