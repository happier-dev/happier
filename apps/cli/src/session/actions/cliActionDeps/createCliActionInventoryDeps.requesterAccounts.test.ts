import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import axios from 'axios';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { createHappierToolInventory } from '@/agent/tools/happierTools/listBuiltInHappierTools';
import { prepareHappierMcpToolInventory, registerHappierMcpBuiltInTools } from '@/mcp/server/registerHappierMcpBuiltInTools';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACTION_OPTIONS_RESOLVE_ACTION_ID_V1 as optionsId, SESSION_SPAWN_CONNECTED_SERVICES_LIST_ACTION_ID_V1 as listId, SESSION_SPAWN_NEW_ACTION_ID_V1 as spawnId, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createDaemonSessionAccountActionExecutor } from '@/daemon/agentRuntime/createDaemonSessionAccountActionExecutor';
import { buildSessionMetadataEnvelopeCreateFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { abbreviateConnectedAccountId } from '@happier-dev/protocol/connect/connectedServiceProfilePreferences';
import {
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  ExternalActionExecutionAuthorizationV1Schema,
  ExternalActionRequestEnvelopeV1Schema,
} from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { isExternalActionConnectedAccountInventoryHttpPurpose } from '../../../../../../apps/server/sources/app/auth/externalActionConnectedAccountInventoryPurpose';
import * as installationStore from '@/daemon/identity/store';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createCliActionDeps } from '../createCliActionDeps';

const serverId = 'inventory-home';
const home = 'https://requester-inventory.example.test';
const target = { kind: 'machine', machineId: 'owner-computer' } as const;
const owner = 'computer-owner';
const installationId = 'owner-installation';
const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
const serviceId = `${service.pluginId}/${service.localId}`;
const profilePath = '/v1/account/profile';
const signing = installationKeyPairFixture(new Uint8Array(32).fill(41));

afterEach(() => vi.restoreAllMocks());

function profileFor(accountId: string, poolName: string) {
  function account(id: string, status: 'connected' | 'needs_reauth', displayName?: string) {
    return {
      ref: { service, accountId: id }, kind: 'oauth', status, authenticationModeId: 'oauth',
      configurationReady: false, configurationRevision: null, revisionSemantics: 'revisioned',
      credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', scopes: [],
      ...(displayName ? { displayName } : {}),
      providerIdentity: { email: `${id}@example.test` },
    };
  }
  return {
    id: accountId,
    connectedAccountsV4: [
      account(`${accountId}-main`, 'connected'),
      account(`${accountId}-sign-in`, 'needs_reauth', `${accountId}-sign-in@example.test`),
    ],
    connectedAccountGroupsV4: [{
      v: 1, ref: { service, groupId: 'work' }, displayName: poolName, incarnation: 'work:1',
      generation: 1, runtimeStateRevision: 1, policy: { autoSwitch: false },
      activeConnectedAccountId: `${accountId}-main`, state: {}, createdAt: 0, updatedAt: 0,
      members: [{
        v: 1, connectedAccountId: `${accountId}-main`, priority: 0, enabled: true,
        state: {}, createdAt: 0, updatedAt: 0,
      }],
    }],
  };
}

function fixture(input: Readonly<{
  accountId: string; mode?: 'plain' | 'e2ee'; actionId?: typeof listId | typeof optionsId;
  refuse?: boolean; canSign?: boolean; throughSession?: boolean; poolName?: string;
}>) {
  const actionId = input.actionId ?? listId;
  let authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
    v: 1, token: `test-root-${input.accountId}`, binding: {
      accountId: input.accountId, custodianAccountId: owner, authentication: { kind: 'account', tokenEpoch: 0 },
      accountEncryptionMode: input.mode ?? 'plain', serverIdentityId: serverId, machineId: target.machineId,
      installationId: installationId, actionId, requestId: 'requester-inventory',
      requestEnvelopeDigest: 'a'.repeat(43), target,
    },
  });
  const credentials = { token: 'fixture-installed-account', encryption: null };
  const caller = { kind: 'session', sessionId: 'requester-session', starterDepth: 0, turnDepth: 0 } as const;
  const attribution = { requestRef: 'requester-turn', requester: { serverId, accountId: input.accountId },
    persona: { serverId, sessionId: caller.sessionId }, origin: null };
  const settings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [listId]: ['agent'] } });
  const sessionCredentials = { token: 'fixture-session-admission', encryption: null };
  const sessionMetadata = input.throughSession ? buildSessionMetadataEnvelopeCreateFields({
    writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
    credentials: sessionCredentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
    metadata: createTestMetadata({ machineId: target.machineId, permissionMode: 'default' }), agentState: null,
  }) : undefined;
  // Only Home HTTP is substituted. The Action, requester signing and inventory all run in the CLI.
  const http = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    if (sessionMetadata && new URL(String(url)).pathname.endsWith('/sessions/' + caller.sessionId)) {
      expect(config?.headers?.Authorization).toBe('Bearer ' + sessionCredentials.token);
      return { status: 200, data: { session: {
        ...createSessionRecordFixture({ id: caller.sessionId, share: null }), encryptionMode: 'plain',
        effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
          capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
        metadataLayoutVersion: sessionMetadata.metadataLayoutVersion, metadata: sessionMetadata.sharedMetadata.ciphertext,
        ownerMetadata: sessionMetadata.ownerMetadata,
      } } };
    }
    expect(String(url)).toBe(home + profilePath);
    expect(config?.headers?.Authorization).toBeUndefined();
    expect(config?.headers?.Accept).toBe('application/json;happier-account-profile-projection=connected-accounts-v1');
    expect(config?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(authorization.token);
    expect(verifyExternalActionMachineRequestV1({
      authorizationToken: authorization.token, effectActionId: actionId, target, installationId,
      requestId: authorization.binding.requestId, method: 'GET', path: profilePath,
      signature: String(config?.headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]), publicKey: signing.publicKey,
    })).toBe(true);
    if (!isExternalActionConnectedAccountInventoryHttpPurpose(authorization.binding, actionId, { method: 'GET', path: profilePath })) {
      return { status: 403, data: { error: 'action_forbidden' } };
    }
    if (input.refuse) return { status: 403, data: { error: 'action_forbidden' } };
    return { status: 200, data: profileFor(input.accountId, input.poolName ?? 'Work pool') };
  });
  if (input.canSign === false) {
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue(null);
  }
  const deps = createCliActionDeps({
    token: credentials.token, credentials, sessionId: 'requester-session', mode: 'plain', ctx: null,
    serverId, serverIdentityId: serverId, serverHttpBaseUrl: home,
    externalActionMachineInstallationId: installationId,
    ...(input.canSign === false ? {} : { externalActionMachineRequestPrivateKey: signing.secretKey }),
  });
  const executor = createActionExecutor({ ...deps, readActionsSettings: () => settings });
  if (input.throughSession) {
    const executeSessionAction = createDaemonSessionAccountActionExecutor({
      serverId, serverHttpBaseUrl: home, machineId: target.machineId, anotherAccountSession: true,
      token: sessionCredentials.token, credentials: sessionCredentials, readAccountEncryptionMode: async () => 'plain',
      // Supply the Home reply for this operation. The Session daemon produces the origin and uses it to dispatch.
      prepareExternalActionAuthorization: async ({ operation, sessionActionOrigin }) => {
        expect(sessionActionOrigin.actionRequestAttributionV1?.requester).toEqual(attribution.requester);
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse({
          v: 1, requestId: operation.requestId, target, input: operation.input,
        });
        authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ ...authorization, binding: {
          ...authorization.binding, actionId: operation.actionId, requestId: operation.requestId, sessionActionOrigin,
          sessionActionSource: { machineId: target.machineId, installationId },
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        } });
        return { target, authorization };
      },
      createExecutor: () => executor,
    });
    const runSessionAction = (id: ActionId, args: unknown, requestId: string) => executeSessionAction({
      kind: 'action.execute', requestId, actionId: id, input: StrictJsonValueSchema.parse(args), surface: 'agent',
      witness: { turnId: 'requester-turn', inputId: 'requester-input', userMessageSeq: 1, userMessageSeqs: [1],
        workDepth: 0, agentStartCaller: caller, actionRequestAttributionV1: attribution },
    }, { sessionId: caller.sessionId, isCurrent: async () => true });
    return { http, runSessionAction, execute: (args: Record<string, unknown> = {}) =>
      runSessionAction(actionId, args, 'requester-inventory') };
  }
  const execute = (args: Record<string, unknown> = {}) => executor.execute(actionId, args, {
    surface: 'agent', serverId, runtimeAccountId: owner, defaultSessionId: 'requester-session',
    approvalProfileId: null,
    actionsSettings: settings,
    defaultSessionMachineId: target.machineId,
    actionCaller: caller,
    actionRequestAttributionV1: attribution,
    externalActionTarget: target, externalActionExecutionAuthorization: authorization,
  });
  return { execute, http };
}

describe('requester connected accounts without saved-secret custody', () => {
  it.each([
    { title: 'owner', accountId: owner, mode: 'plain' },
    { title: 'guest Agent through the Session daemon on the owner computer', accountId: 'visitor', mode: 'plain', throughSession: true },
    { title: 'encrypted Account without readable labels', accountId: 'encrypted-requester', mode: 'e2ee' },
  ] as const)('shows the signed-in $title only their writable choices, pool and sign-in state', async (scenario) => {
    const { accountId } = scenario;
    const { execute } = fixture(scenario);
    const answer = await execute({ agentId: 'codex', includeDefaults: false, includeUnavailable: true });
    expect(answer, answer.ok ? undefined : answer.errorCode).toMatchObject({ ok: true, result: {
      profileOptionsByServiceId: { [serviceId]: [
        { profileId: `${accountId}-main`, status: 'connected',
          label: expect.stringContaining(abbreviateConnectedAccountId(`${accountId}-main`)!),
        },
        { profileId: `${accountId}-sign-in`, status: 'needs_reauth',
          label: expect.stringContaining(abbreviateConnectedAccountId(`${accountId}-sign-in`)!),
        },
      ] },
      groupOptionsByServiceId: { [serviceId]: [{ groupId: 'work', label: 'Work pool', value: `${serviceId}:group:work` }] },
      items: expect.arrayContaining([{ value: `${serviceId}:profile:${accountId}-main`,
        label: expect.stringContaining(abbreviateConnectedAccountId(`${accountId}-main`)!),
      }]),
    } });
    expect(JSON.stringify(answer)).not.toContain('@');
  });

  it('keeps addresses out of the Session Agent tool response for unnamed accounts and address-shaped pool names', async () => {
    const { runSessionAction } = fixture({ accountId: 'visitor', throughSession: true, poolName: 'pool@example.test' });
    if (!runSessionAction) throw new Error('Expected the Session daemon fixture');
    const bridge = createActionToolExecutorBridge({ surface: 'agent', executor: {
      execute: (actionId, input, context) => runSessionAction(actionId, input, context?.actionRequestId ?? 'tool-inventory'),
    } });
    const inventory = createHappierToolInventory({ surface: 'agent' });
    const server = new McpServer({ name: 'connected-account-inventory', version: '1' });
    registerHappierMcpBuiltInTools(server, { sessionId: 'requester-session', surface: 'agent',
      toolInventory: prepareHappierMcpToolInventory({ sessionId: 'requester-session', inventory: {
        ...inventory, tools: inventory.tools.filter(tool => tool.name === 'action_execute'),
      } }), deps: { ...bridge, changeTitle: async () => ({ success: true }),
        resolveActionOptions: args => bridge.resolveActionOptions(args, 'requester-session') } });
    const client = new Client({ name: 'inventory-agent', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      const answer = await client.callTool({ name: 'action_execute', arguments: {
        actionId: listId, input: { agentId: 'codex', includeDefaults: false },
      } });
      expect(answer.isError, JSON.stringify(answer)).toBe(false);
      expect(JSON.stringify(answer)).not.toContain('@');
      const content = answer.content;
      if (!Array.isArray(content) || content[0]?.type !== 'text') throw new Error('Missing inventory tool text');
      expect(JSON.parse(content[0].text)).toMatchObject({
        profileOptionsByServiceId: { [serviceId]: expect.arrayContaining([
          { profileId: 'visitor-main', label: expect.stringContaining(abbreviateConnectedAccountId('visitor-main')!), status: 'connected', kind: 'oauth' },
        ]) },
        groupOptionsByServiceId: { [serviceId]: [{ groupId: 'work', label: 'work', value: `${serviceId}:group:work` }] },
      });
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('passes through the Home’s refusal', async () => {
    const { execute } = fixture({ accountId: 'visitor', refuse: true });
    expect(await execute({ agentId: 'codex', includeDefaults: false })).toMatchObject({ ok: false, errorCode: 'action_forbidden' });
  });

  it('readers asking for defaults get a typed refusal and a way to ask for just the accounts', async () => {
    const { execute } = fixture({ accountId: 'visitor' });
    expect(await execute({ agentId: 'codex' })).toMatchObject({ ok: false,
      errorCode: 'connected_services_default_unavailable', error: expect.stringContaining('includeDefaults: false'),
    });
  });

  it('points a Session Agent asking for account options to the direct list', async () => {
    const { execute, http } = fixture({ accountId: 'visitor', actionId: optionsId });
    expect(await execute({
      optionsSourceId: 'sessions.spawn.connected_services.available',
      draftInput: { agentId: 'codex' },
    })).toMatchObject({ ok: false, errorCode: 'client_required', error: expect.stringContaining(listId) });
    expect(http).not.toHaveBeenCalled();
  });

  it('refuses when this installation cannot sign and never reads the owner’s Account', async () => {
    const { execute, http } = fixture({ accountId: 'visitor', canSign: false });
    expect(await execute({ agentId: 'codex', includeDefaults: false })).toMatchObject({ ok: false,
      error: expect.stringContaining('Open Connected Accounts in the App'),
    });
    expect(http).not.toHaveBeenCalled();
  });
});

function unsignedInventory() {
  const subject = Buffer.from(JSON.stringify({ sub: owner })).toString('base64url');
  const credentials = { token: `e30.${subject}.fixture`, encryption: null };
  const operation = createInvocationSavedSecretOperationContextV1({
    credentials, serverHttpBaseUrl: home, isCurrent: async () => true,
    snapshot: { settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1,
      source: 'network', settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) },
  });
  const readHome = vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === profilePath) return { status: 200, data: profileFor(owner, 'Work pool') };
    if (path === '/v1/account/encryption/currentness') {
      return { status: 200, data: { mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    }
    if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    if (path.startsWith('/v1/account/entity-rows/')) return { status: 200, data: { status: 'absent' } };
    throw new Error(`Unexpected Home GET: ${path}`);
  });
  vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { homeDefaults: null } });
  const caller = { kind: 'session', sessionId: 'owner-session', starterDepth: 0, turnDepth: 0 } as const;
  const cause = (accountId: string) => ({ requestRef: 'turn-input', requester: { serverId, accountId },
    persona: { serverId, sessionId: caller.sessionId }, origin: null });
  const deps = createCliActionDeps({
    credentials, token: credentials.token, sessionId: caller.sessionId, mode: 'plain', ctx: null,
    serverId, serverIdentityId: serverId, serverHttpBaseUrl: home, savedSecretOperationContext: operation,
  });
  const context = { authority: 'account_automation', serverId, runtimeAccountId: owner,
    defaultSessionId: caller.sessionId, defaultSessionMachineId: target.machineId,
    actionCaller: caller } as const;
  return { deps, context, cause, readHome };
}

it('starts an unsigned owner Session Agent request with the chosen connected account', async () => {
  const { deps, context, cause } = unsignedInventory();
  const spawn = vi.fn<NonNullable<typeof deps.sessionSpawnNew>>(async () => ({
    type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted',
  }));
  const executor = createActionExecutor({
    prepareSessionSpawnNewInput: deps.prepareSessionSpawnNewInput,
    sessionSpawnNew: spawn,
    readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [spawnId]: ['agent'] } }),
  });
  const directory = '/repo';
  const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
  const answer = await executor.execute(spawnId, {
    creationKey: 'owner-start-with-account',
    executionTarget: { serverId, machineId: target.machineId },
    directory: { kind: 'path', path: directory },
    agentTarget,
    connectedServicesAuthIntent: { kind: 'connected', id: `${owner}-main`, selection: null, serviceId: null },
  }, { ...context, surface: 'agent', actionRequestAttributionV1: cause(owner), agentStartContext: {
    caller: context.actionCaller, baseline: { machineId: target.machineId, directory, configuration: { agentTarget } },
    roles: {}, ledSubtreeSessionIds: [], workDepthLimit: 4, callerPermissionCeiling: 'default',
  } });
  expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
  expect(spawn.mock.calls[0]?.[0].connectedServices).toMatchObject({ v: 2, bindingsByServiceId: {
    [serviceId]: { source: 'connected', selection: 'profile', profileId: `${owner}-main` },
  } });
});

it.each(['another Account', 'a person without an Account'] as const)('refuses unsigned MCP inventory for %s before reading Home', async (requester) => {
  const { deps, context, cause, readHome } = unsignedInventory();
  await expect(deps.spawnConnectedServicesList!({ agentId: 'codex', includeDefaults: false }, {
    ...context, surface: 'mcp',
    actionRequestAttributionV1: requester === 'another Account' ? cause('visitor')
      : { ...cause(owner), requester: null, fromAnotherPerson: true },
  })).rejects.toMatchObject({ errorCode: 'client_required' });
  expect(readHome).not.toHaveBeenCalled();
});

it('lists the owner accounts when the Session goes on by itself and the turn names nobody', async () => {
  const { deps, context } = unsignedInventory();
  const answer = await deps.spawnConnectedServicesList!({ agentId: 'codex', includeDefaults: false }, { ...context, surface: 'agent' });
  expect(JSON.stringify(answer)).toContain(`${owner}-main`);
  expect(JSON.stringify(answer)).not.toContain('@');
});
