import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { openAutomationKeptStartMaterialV1, prepareAutomationKeptStartGrantV1, projectArmedWorkflowLaunchFactsV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { readWorkflowRunSignInNeedsV1 } from '@happier-dev/protocol/workflows/workflowRunLaunchProfilesV1';
import { withWorkflowRunPermissionDefaultsV1, type WorkflowRunSignInsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';
import { bindHeldRunKey, bindKeptStartToCredentials, bindPressedRestrictedStartToCredentials } from '@/daemon/workflows/restrictedWorkflowRunClaimPlaintext';
import { createWithheldRequesterAccountSettings } from '@/settings/accountSettings/withheldRequesterAccountSettings';
import { resolvePermissionModeSeedForAgentStart } from '@/settings/permissions/permissionModeSeed';
import { observeForRunStart } from '@/daemon/workflows/missingAgentInstall';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { SessionDetailInvalidResponseError } from '@/session/transport/http/sessionDetailInvalidResponse';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
// Collect the real Session resolver graph before timing individual admission cases.
import '@/daemon/workflows/authorizedSession';
import { DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } from '@happier-dev/protocol/account/settings/sessionAgentStartAllowListsV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { bindHeldWorkflowRun } from '@/persistence';
import { RpcError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { DaemonContributionRegistryProjectionDescribeResponseSchema, resolveRoleSelectionV1, materializeWorkflowAcceptedSnapshotV1, admitAgentStartV1, DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, WorkflowActionFailureV1Schema, API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol';
import type { ReadWorkflowFixedReadConnectedAccountV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { createCredentialedWorkflowMaterializationHostV1, createRestrictedWorkflowMaterializationHostV1, createWorkflowMaterializationHostV1, projectWorkflowConversationRoleSelection, type WorkflowMaterializationHostDeps } from './workflowMaterializationHost';
import { resolveWorkflowStepSelectionV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ArtifactReadBatchInputV1Schema, ArtifactReadBatchResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import type { RequesterRolesV1 } from '@happier-dev/protocol/prompts/roles/requesterRolesV1';
import { RoleArtifactV1Schema } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { ProviderConnectionV1Schema } from '@happier-dev/protocol';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';

const credentials = { token: 'workflow-session-admission', encryption: null } as const;
const sessionId = 'c123456789012345678901234';

function sessionAdmissionHost(machineId: string, readHostActionContract?: WorkflowMaterializationHostDeps['readHostActionContract'],
  readAcpCatalog?: WorkflowMaterializationHostDeps['readAcpCatalog'], nativeSignIn: 'unknown' | 'signedOut' = 'unknown',
  sessionMetadata: Readonly<Record<string, unknown>> | ((authorization: unknown) => Readonly<Record<string, unknown>>) = {}) {
  // Only authenticated HTTP and daemon RPC are replaced; Session resolution,
  // owner-metadata opening, Machine authority and the materializer stay real.
  vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    expect(String(url).startsWith('http://127.0.0.1:41371/')).toBe(true);
    if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
    } };
    if (String(url).endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: {
      id: sessionId, seq: 0, createdAt: 0, updatedAt: 0, active: true, activeAt: 0,
      metadataVersion: 0, agentStateVersion: 0, agentState: null, dataEncryptionKey: null,
      encryptionMode: 'plain', metadata: JSON.stringify({ machineId, path: '/repo', ...(typeof sessionMetadata === 'function'
        ? sessionMetadata(config?.headers?.Authorization) : sessionMetadata) }),
    } } };
    throw new Error(`unexpected_session_read:${url}`);
  });
  return createWorkflowMaterializationHostV1({
    credentials, serverId: 'workflow-home', serverIdentityId: 'srv_workflow_home', serverHttpBaseUrl: 'http://127.0.0.1:41371',
    readRoleSelection: async () => ({}), readLaunchProfile: async () => null,
    readWorkflowDefinition: async () => null,
    ...(readAcpCatalog ? { readAcpCatalog } : {}),
    readHostActionContract: readHostActionContract ?? (async () => ({ inputSchema: { type: 'object' }, outputSchema: {} })),
    callMachineAction: async ({ method }) => {
      if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return {
        protocolVersion: 1, projection: { v: 2, generation: 1, agentsById: { installed: {
          id: 'installed', identity: { pluginId: 'test.agent', localId: 'agent' },
          capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
        }, 'custom-acp': {
          id: 'custom-acp', identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1,
          capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
        } } },
      };
      if (method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: {
        'cli.installed': { ok: true, data: { installed: true, version: '1', latestVersion: null,
          update: { supported: false, command: null }, signIn: { status: nativeSignIn, loginSupport: 'unsupported' },
          platform: { supported: true }, install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [] } },
      } };
      throw new Error('unexpected_machine_method');
    },
  });
}

describe('exact-machine workflow materialization effects', () => {
  it.each(['plain', 'e2ee'] as const)('reviews a %s guest’s own fixed read using only Connected Account metadata', async mode => {
    const guest = 'guest-account';
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: guest })).toString('base64url')}.fixture`;
    const credentials = mode === 'plain' ? { token, encryption: null }
      : { token, encryption: { type: 'legacy' as const, secret: new Uint8Array(32) } };
    const service = { pluginId: 'happier.sentry', localId: 'sentry-account' };
    const own = { service, accountId: 'guest-source' };
    const foreign = { service, accountId: 'custodian-source' };
    const actionId = 'happier.sentry/actions/sentry/scan-issues';
    const source = (account: typeof own) => ({ actionId, input: { v: 1,
      instance: { v: 1, instance: { source: { pluginId: service.pluginId, localId: 'sentry-issues' },
        sourceInstanceId: '2f1c9c4e-8c1f-4a53-9c2a-4c9a7b1d3e05' },
      binding: { purpose: 'sentry-account-use', account }, localInstanceKey: 'sentry-org', configuration: { v: 1, token: 'config' } },
      page: { kind: 'initial', limit: 3 } } } satisfies Parameters<ReadWorkflowFixedReadConnectedAccountV1>[0]);
    const http = vi.spyOn(axios, 'get').mockImplementation(async (raw, config) => {
      const url = new URL(raw);
      expect(url.origin).toBe('http://127.0.0.1:41371');
      expect(url.pathname).toBe('/v4/connect/qualified/accounts');
      expect(config?.headers?.Authorization).toBe(`Bearer ${token}`);
      const refs = JSON.parse(url.searchParams.get('accounts') ?? '[]');
      expect(refs).toEqual([refs[0]?.accountId === own.accountId ? own : foreign]);
      return { status: 200, data: { accounts: refs[0]?.accountId === own.accountId ? [{
        ref: own, status: 'connected', authenticationModeId: 'token', configurationReady: true,
        configurationRevision: null, revisionSemantics: 'revisioned', credentialRevision: 'csr_123456789ABCDEFGHJKMNPQRST',
      }] : [] } };
    });
    try {
      const host = createWorkflowMaterializationHostV1({ credentials, serverHttpBaseUrl: 'http://127.0.0.1:41371',
        readRoleSelection: async () => ({}), readLaunchProfile: async () => null, readWorkflowDefinition: async () => null,
        callMachineAction: async () => { throw new Error('fixed_read_reached_custodian_machine'); },
      });
      const target = { machineId: 'custodian-machine', directory: '/repo', fixedReadActionId: actionId };
      const { effects } = await host({ ...target, caller: { surface: 'cli', runtimeAccountId: guest } });
      await expect(effects.readActionContract!(actionId)).resolves.not.toBeNull();
      await expect(effects.readFixedReadConnectedAccount!(source(own))).resolves.toEqual({ account: own, ownerAccountId: guest });
      await expect(effects.readFixedReadConnectedAccount!(source(foreign)))
        .rejects.toMatchObject({ code: 'plugin_host_access_resource_not_selected' });
      await expect(effects.readFixedReadConnectedAccount!({ ...source(own), input: { v: 1 } }))
        .rejects.toMatchObject({ code: 'plugin_host_access_resource_not_selected' });
      await expect(effects.readFixedReadConnectedAccount!({ actionId, input: { ...source(own).input, page: {} } }))
        .rejects.toMatchObject({ code: 'plugin_action_input_schema_invalid' });
      const custodian = await host({ ...target, caller: { surface: 'cli', runtimeAccountId: 'custodian-account' } });
      await expect(custodian.effects.readFixedReadConnectedAccount!(source(own)))
        .rejects.toMatchObject({ code: 'plugin_host_access_resource_not_selected' });
      expect(http).toHaveBeenCalledTimes(2);
    } finally {
      http.mockRestore();
    }
  });

  it.each([
    { mode: 'plain', kind: 'pressed' }, { mode: 'plain', kind: 'kept' },
    { mode: 'e2ee', kind: 'pressed' }, { mode: 'e2ee', kind: 'kept' },
    { mode: 'plain', kind: 'kept', missingSettings: true },
    { mode: 'plain', kind: 'pressed', explicit: 'safe-yolo' },
  ] as const)('starts a $mode $kind guest Create Session step with the guest permission (%j)', async (scenario) => {
    const { mode, kind } = scenario;
    const explicit = 'explicit' in scenario ? scenario.explicit : undefined;
    const missingSettings = 'missingSettings' in scenario;
    const homeId = 'srv_workflow_home';
    const machineId = 'run-machine';
    const directory = '/repo';
    const runId = '11111111-1111-4111-8111-111111111111';
    const holder = { homeId, machineId, accountId: 'guest', automationId: 'automation', installationId: 'installation' };
    const installed = { token: `fixture.${Buffer.from(JSON.stringify({ sub: 'installed-account' })).toString('base64url')}.fixture`, encryption: null };
    const identity = { pluginId: 'happier.agent.claude', localId: 'claude' };
    const agentTarget = { kind: 'agent' as const, identity };
    const agentTargetKey = buildBackendTargetKeyV2(agentTarget);
    const settingsWithPermission = (mode: 'read-only' | 'safe-yolo') => accountSettingsParse({
      sessionDefaultPermissionModeByTargetKey: { [agentTargetKey]: mode },
    });
    const guestSettings = settingsWithPermission('read-only');
    const installedSettings = settingsWithPermission('safe-yolo');
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: { agentTarget }, blocks: [{
      kind: 'action', id: 'start', actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, input: {
        executionTarget: { kind: 'literal', value: { serverId: homeId, machineId } },
        directory: { kind: 'literal', value: { kind: 'path', path: directory } },
        ...(explicit ? { permissionMode: { kind: 'literal', value: explicit } } : {}),
      },
    }] });
    const needs = readWorkflowRunSignInNeedsV1({ request: { source: { kind: 'inline', definition } }, savedSources: [] });
    const guestSignIns = withWorkflowRunPermissionDefaultsV1(undefined, needs.permissionDefaultAgentTargetKeys,
      missingSettings ? undefined : { ...guestSettings.sessionDefaultPermissionModeByTargetKey, 'agent:codex': 'yolo' });
    expect(guestSignIns?.managedDefaults?.memberDefaults?.permissionModeByAgentTargetKey)
      .toEqual(explicit || missingSettings ? undefined : { [agentTargetKey]: 'read-only' });
    const key = Buffer.alloc(32, 1).toString('base64');
    const launchFacts = projectArmedWorkflowLaunchFactsV1(guestSettings);
    const encryptedBirth = { dataEncryptionKey: key, runDataKey: key, launchFacts, signIns: guestSignIns };
    const scoped = mode === 'e2ee'
      ? kind === 'pressed'
        ? bindPressedRestrictedStartToCredentials(installed, runId, holder.accountId, {
          birth: encryptedBirth, accountXWingPublicKey: key,
          accountXWingPublicKeyFingerprint: computeContentPublicKeyFingerprint(Buffer.alloc(32, 1)),
        })
        : bindHeldRunKey(installed, { runId, requesterAccountId: holder.accountId, birth: encryptedBirth,
          accountXWingPublicKey: Buffer.alloc(32, 1) })
      : kind === 'pressed' ? bindPressedRestrictedStartToCredentials(installed, runId, holder.accountId, null, undefined, guestSignIns)
      : await (async () => {
        const save = (templateVersion: number, signIns: WorkflowRunSignInsV1 | undefined, keepStartContent: boolean) =>
          prepareAutomationKeptStartGrantV1({ mode: 'plain', computer: holder, settings: guestSettings, keepStartContent,
            armingGrantId: '39a83d13-855f-48ae-be88-d67404f2f47d', start: { automationId: holder.automationId, templateVersion,
              content: { workspace: { directory }, executionTarget: { kind: 'session' }, inlineDefinition: definition },
              workflowCopy: { children: {} }, signIns } });
        const oldSignIns = withWorkflowRunPermissionDefaultsV1(undefined, needs.permissionDefaultAgentTargetKeys,
          installedSettings.sessionDefaultPermissionModeByTargetKey);
        const saved = (await save(1, oldSignIns, false)).keptMaterial;
        const renewed = (await save(2, guestSignIns, true)).keptMaterial;
        if (saved.mode !== 'plain' || renewed.mode !== 'plain' || saved.partB === 'keep_saved') throw new Error('Expected Plain kept material');
        const opened = await openAutomationKeptStartMaterialV1({ holder, keptMaterial: { ...renewed, partB: saved.partB } });
        if (opened?.mode !== 'plain') throw new Error('Expected the saved guest start');
        return bindKeptStartToCredentials(installed, runId, holder.accountId, { mode: 'plain', ...opened.material });
      })();
    const host = createRestrictedWorkflowMaterializationHostV1({ credentials: scoped, serverId: homeId,
      readHostActionContract: async () => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(SESSION_SPAWN_NEW_ACTION_ID_V1))),
      machineTransport: { machineId, invoke: async method => {
        if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return {
          protocolVersion: 1, projection: { v: 2, generation: 1, agentsById: { claude: {
            id: 'claude', identity, capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
          } } },
        };
        if (method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: { 'cli.claude': {
          ok: true, data: { installed: true, version: '1', latestVersion: null, update: { supported: false, command: null },
            signIn: { status: 'signedIn', loginSupport: 'unsupported' }, platform: { supported: true },
            install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [] },
        } } };
        throw new Error(`Unexpected Machine boundary: ${method}`);
      } },
    });
    const { effects } = await host({ machineId, directory });
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition, effects, admission: { kind: 'user' },
      context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } }, origin: { kind: 'direct' },
        authorization: { principal: { kind: 'host' } } } });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
    const seed = (explicitPermissionMode: unknown, accountSettings: unknown) =>
      resolvePermissionModeSeedForAgentStart({ agentId: 'claude', backendTarget: agentTarget, explicitPermissionMode, accountSettings }).mode;
    expect(seed(undefined, guestSettings)).toBe('read-only');
    expect(seed(undefined, installedSettings)).toBe('safe-yolo');
    expect(seed(undefined, {})).toBe('default');
    expect(seed(accepted.snapshot.materializedLeaves[0]?.actionInput?.permissionMode,
      createWithheldRequesterAccountSettings(scoped, 0).settings)).toBe(explicit ?? (missingSettings ? 'default' : 'read-only'));
  });
  it('defers an uncarried Session Agent only for a guest on a Restricted computer', async () => {
    const homeId = 'srv_workflow_home';
    const machineId = 'run-machine';
    const directory = '/repo';
    const runId = '11111111-1111-4111-8111-111111111111';
    const owner = 'installed-account';
    const installed = { token: `fixture.${Buffer.from(JSON.stringify({ sub: owner })).toString('base64url')}.fixture`, encryption: null };
    const identity = CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1;
    const agentTarget = { kind: 'agent', identity, definitionId: 'uncarried' };
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, blocks: [{
      kind: 'step', id: 'work', document: { text: 'Do the work' }, execution: { agentTarget },
    }] });

    const materialize = async (requesterAccountId: string) => {
      const host = createRestrictedWorkflowMaterializationHostV1({
        credentials: bindPressedRestrictedStartToCredentials(installed, runId, requesterAccountId, null),
        serverId: homeId,
        machineTransport: { machineId, invoke: async method => {
          if (method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            throw new Error(`Unexpected Machine boundary: ${method}`);
          }
          return { protocolVersion: 1, projection: { v: 2, generation: 1, agentsById: { 'custom-acp': {
            id: 'custom-acp', identity, capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
          } } } };
        } },
      });
      const { effects } = await host({ machineId, directory });
      return materializeWorkflowAcceptedSnapshotV1({ definition, effects, admission: { kind: 'user' },
        context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
          workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } }, origin: { kind: 'direct' },
          authorization: { principal: { kind: 'host' } } } });
    };

    await expect(materialize('guest')).resolves.toMatchObject({ ok: true, snapshot: { materializedLeaves: [{
      blockId: 'work', executionTarget: { kind: 'session' }, selection: { agentTarget },
    }] } });
    await expect(materialize(owner)).resolves.toMatchObject({ ok: false,
      error: { code: 'target_unavailable', reason: 'selection_unavailable', blockId: 'work' } });
  });

  it.each(['account Session', 'external requester without content custody'] as const)(
    'uses one exact Session observation for Goal sourcing and target resolution for %s', async (requester) => {
      const goal = { id: 'installed-goal', kind: 'goal', title: 'Measure page load', status: 'active', origin: 'happier',
        revision: 'goal-revision', updatedAt: 1 };
      try {
        const host = sessionAdmissionHost('run-machine', undefined, undefined, 'unknown', {
          sessionWorkStateV1: { v: 1, backendId: 'claude', updatedAt: 1, items: [goal] },
        });
        const originSession = requester === 'account Session' ? undefined : {
          caller: { surface: 'api' as const, defaultSessionId: sessionId, externalActionCredential: {
            accountId: 'another-account', principalId: 'token', credentialId: 'credential', grant: API_TOKEN_FULL_GRANT_V1,
          } },
        };
        const admission = await host({ machineId: 'run-machine', directory: '/repo', originSession });
        const [observed, resolved] = await Promise.all([
          admission.effects.readOriginGoal?.(sessionId), admission.effects.resolveSessionTarget?.(sessionId),
        ]);
        if (requester === 'account Session') expect(observed).toMatchObject({ id: goal.id, revision: goal.revision });
        else expect(observed).toBeNull();
        expect(resolved).toMatchObject({ address: { sessionId }, machineId: 'run-machine' });
        const sessionReads = vi.mocked(axios.get).mock.calls.filter(([url]) => url.endsWith(`/v2/sessions/${sessionId}`));
        expect(sessionReads).toHaveLength(1);
      } finally {
        vi.restoreAllMocks();
      }
    },
  );

  it('reads the admitted Agent Session Goal with the requester Account rather than the installed Account', async () => {
    const requesterAccountId = 'agent-account';
    const requesterCredentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: requesterAccountId })).toString('base64url')}.fixture`, encryption: null };
    const caller = { kind: 'session', sessionId, starterDepth: 0, turnDepth: 1 } as const;
    const target = { kind: 'machine', machineId: 'run-machine' } as const;
    const installationId = 'run-installation';
    const serverIdentityId = 'srv_workflow_home';
    const requestId = 'workflow-admission';
    const bearer = `Bearer ${requesterCredentials.token}`;
    const host = sessionAdmissionHost(target.machineId, undefined, undefined, 'unknown', authorization => ({
      sessionWorkStateV1: { v: 1, backendId: 'claude', updatedAt: 1, items: [{
        id: authorization === bearer ? 'requester-goal' : 'installed-goal', kind: 'goal', title: 'Measure page load', status: 'active',
        origin: 'happier', revision: 'goal-revision', updatedAt: 1,
      }] },
    }));
    try {
      const signed = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-workflow', binding: {
        serverIdentityId, accountId: requesterAccountId, custodianAccountId: 'installed-account',
        authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain', target,
        machineId: target.machineId, installationId, actionId: 'workflow.run.start', requestId, requestEnvelopeDigest: 'A'.repeat(43),
        sessionActionOrigin: { v: 1, requestId, caller, sourceTurnId: 'agent-turn', callerPermissionMode: 'yolo',
          causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' } },
        sessionActionSource: { machineId: target.machineId, installationId },
      } });
      const authorization = await projectRequesterAccountActionAuthorization({ authorization: signed, serverIdentityId,
        bootstrap: { credentials: requesterCredentials, serverHttpBaseUrl: 'http://127.0.0.1:41371', isCurrent: async () => true,
          getBoundSessionId: () => sessionId, attribution: { serverId: serverIdentityId, accountId: requesterAccountId,
            machineId: target.machineId, installationId } },
      });
      if (!authorization) throw new Error('Requester custody was refused in the fixture');
      const admission = await host({ machineId: target.machineId, directory: '/repo', originSession: { caller: {
        surface: 'agent', actionCaller: caller, defaultSessionId: sessionId, externalActionExecutionAuthorization: authorization,
      } } });
      await expect(admission.effects.readOriginGoal?.(sessionId)).resolves.toMatchObject({ id: 'requester-goal', revision: 'goal-revision' });
      const sessionReads = vi.mocked(axios.get).mock.calls.filter(([url]) => url.endsWith(`/v2/sessions/${sessionId}`));
      expect(sessionReads.map(([, config]) => config?.headers?.Authorization)).toEqual([bearer]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('preserves an exact Session read refusal rather than reporting an absent Session', async () => {
    const { createServer } = await import('node:http');
    const server = createServer((_request, response) => {
      response.writeHead(401, { 'Content-Type': 'application/json' }).end('{"error":"not_authenticated"}');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected loopback server');
    try {
      const host = createWorkflowMaterializationHostV1({ credentials, serverId: 'workflow-home',
        serverHttpBaseUrl: `http://127.0.0.1:${address.port}`,
        readRoleSelection: async () => ({}), readLaunchProfile: async () => null,
        readWorkflowDefinition: async () => null, callMachineAction: async () => null,
      });
      const admission = await host({ machineId: 'run-machine', directory: '/repo' });
      await expect(admission.effects.resolveSessionTarget?.(sessionId)).rejects.toMatchObject({ code: 'not_authenticated' });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it.each(['roster', 'capabilities', 'action-schema'] as const)(
    'preserves a failed %s transport observation rather than inventing target absence', async boundary => {
      const refused = new RpcError('Machine read refused', RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE);
      const host = createWorkflowMaterializationHostV1({
        credentials, readRoleSelection: async () => ({}), readLaunchProfile: async () => null,
        readWorkflowDefinition: async () => null,
        callMachineAction: async ({ method }) => {
          if (boundary === 'roster') throw refused;
          if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return {
            protocolVersion: 1, projection: { v: 2, generation: 1, agentsById: { installed: {
              id: 'installed', identity: { pluginId: 'test.agent', localId: 'agent' },
              capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
            } },
              actionsById: { 'test.action/invoke': { id: 'test.action/invoke', pluginId: 'test.action', occurrenceId: 'test-occurrence',
                title: 'Invoke', scopes: ['machine'], surfaces: ['cli'], execution: { target: 'daemon' }, dangerLevel: 'safe' } } },
          };
          throw refused;
        },
      });
      const admission = await host({ machineId: 'run-machine', directory: '/repo' });
      if (boundary === 'action-schema' || boundary === 'roster') {
        await expect(admission.effects.readActionContract?.('test.action/actions/invoke')).rejects.toBe(refused);
      } else {
        await expect(admission.effects.resolveTargetAvailability({
          blockId: 'writer', kind: 'step', selection: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'test.agent', localId: 'agent' } },
          }, executionTarget: { kind: 'session' },
        }, { sessionIds: [] })).rejects.toBe(refused);
      }
    },
  );

  it('carries Session baseline selections into same-Machine Workflow leaves through the shared selection owner', () => {
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'test.agent', localId: 'agent' } };
    const connectedServices = { v: 2 as const, bindingsByServiceId: {
      'test.agent/auth': { source: 'connected' as const, selection: 'profile' as const, profileId: 'parent-account' },
    } };
    const origin = { sessionId, machineId: 'origin-machine', directory: '/repo', agentTarget,
      runtimeSelection: { agentTarget, profileId: 'parent-launch', connectedServices } };
    const selection = (machineId: string) => resolveWorkflowStepSelectionV1({ defaults: { agentTarget },
      roleSelection: projectWorkflowConversationRoleSelection(origin, machineId) }).selection;
    expect(selection('origin-machine')).toMatchObject({ profileId: 'parent-launch', connectedServices });
    expect(selection('other-machine').profileId).toBeUndefined();
    expect(selection('other-machine').connectedServices).toBeUndefined();
  });

  it('gives a Role that names no engine the model of its Session together with the account it belongs to', () => {
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'test.agent', localId: 'agent' } };
    const agentTargetKey = buildBackendTargetKeyV2(agentTarget);
    const reviewer = (engine?: { agentTargetKey: string; modelId: string }) => ({ name: 'Reviewer', instructions: roleInstructionsFromTextV1('Review.'),
      runsAs: { kind: 'background_run' as const, intent: 'review' as const }, enabled: true, workspaceWrites: 'allow' as const,
      secondOpinion: 'off' as const, ...(engine ? { engine } : {}) });
    const select = (runtimeSnapshot: NonNullable<Parameters<typeof projectWorkflowConversationRoleSelection>[0]['runtimeSnapshot']>, machineId: string, roleId: string) =>
      resolveWorkflowStepSelectionV1({ defaults: {}, step: { roleId }, roleSelection: {
        settingsRoles: { plain: reviewer(), named: reviewer({ agentTargetKey, modelId: 'role-model' }) },
        ...projectWorkflowConversationRoleSelection({ sessionId, machineId: 'origin-machine', directory: '/repo', agentTarget, runtimeSnapshot }, machineId),
      } }).selection.modelSelection;
    const modelSelection = { agentTargetKey, providerConnectionId: ProviderConnectionIdSchema.parse('session-provider'), modelId: 'session-model' };
    const personal = { permissionMode: null, teamCredentialBindings: null, teamModelSelection: null, modelSelection: { source: 'metadata' as const, updatedAt: 1, value: modelSelection } };
    // The Session's copy of a Role that names none holds the Session's Agent and model without the account.
    const copied = projectWorkflowConversationRoleSelection({ sessionId, machineId: 'origin-machine', directory: '/repo', agentTarget, runtimeSnapshot: personal,
      sessionRoles: { overrides: {}, notes: '', sessionRoles: {
        plain: { ...reviewer({ agentTargetKey, modelId: 'session-model' }), roleId: 'plain' }, named: { ...reviewer({ agentTargetKey, modelId: 'role-model' }), roleId: 'named' } } } }, 'origin-machine');
    expect(['plain', 'named'].map(roleId => resolveWorkflowStepSelectionV1({ defaults: {}, step: { roleId }, roleSelection: copied }).selection.modelSelection?.ref))
      .toEqual([modelSelection, { agentTargetKey, providerConnectionId: null, modelId: 'role-model' }]);
    for (const machineId of ['origin-machine', 'other-machine']) {
      expect(select(personal, machineId, 'plain')?.ref).toEqual(modelSelection);
      expect(select(personal, machineId, 'named')?.ref).toEqual({ agentTargetKey, providerConnectionId: null, modelId: 'role-model' });
    }
    const team = { v: 2 as const, updatedAt: 1, ref: { source: 'team_resource' as const, resourceId: 'resource', teamId: 'team',
      expectedResourceRevision: 2, agentTargetKey, modelId: 'team-model', deliveryMode: 'brokered' as const } };
    const shared = { permissionMode: null, teamCredentialBindings: null, teamModelSelection: team,
      modelSelection: { source: 'metadata' as const, updatedAt: 1, value: { agentTargetKey, providerConnectionId: null, modelId: 'team-model' } } };
    expect(select(shared, 'origin-machine', 'plain')).toEqual(team);
    // A Team credential stays with the Session's computer, so its model doesn't go elsewhere without it.
    expect(select(shared, 'other-machine', 'plain')).toBeUndefined();
  });

  it.each([
    ['enabled everywhere', 'account', true], ['enabled on that computer', 'step-machine', true], ['enabled only on another computer', 'origin-machine', false],
  ] as const)("runs a step on another computer on the Session's Provider only where the Account enabled it: %s", async (_name, enabledOn, keeps) => {
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'test.agent', localId: 'agent' } };
    const agentTargetKey = buildBackendTargetKeyV2(agentTarget);
    const connection = ProviderConnectionV1Schema.parse({ v: 1, id: 'pc_session', role: 'named', displayName: 'Session', displayNameMode: 'custom',
      revision: 0, createdAt: 1, updatedAt: 1, source: { kind: 'custom', template: { v: 1, name: 'Session',
        endpointTemplates: [{ id: 'chat', protocol: 'openai-chat', baseUrl: 'https://provider.example/v1',
          capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
        catalog: { source: 'manual', manualModelPolicy: 'allowed' } } } });
    const connectionId = connection.id;
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
    const grant = { v: 1 as const, connectionId, connectionSecurityFingerprint: 'sha256:' + 'a'.repeat(64), confirmedAt: 1 };
    const snapshot = { source: 'network' as const, scopeKey: runWithServerHttpBaseUrl('http://127.0.0.1:41371', () => resolveAccountSettingsScopeKey({ token: token })),
      settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
      providerConnectionsCatalog: { status: 'ready', catalog: { ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, connections: [connection],
        accountGrants: enabledOn === 'account' ? [grant] : [],
        machineGrants: enabledOn === 'account' ? [] : [{ ...grant, machineId: enabledOn, endpointSetFingerprint: 'sha256:' + 'b'.repeat(64) }] } } };
    // The Account's opened settings and the step's computer are the boundaries.
    const resolve = createCredentialedWorkflowMaterializationHostV1({ credentials: { token, encryption: null }, serverHttpBaseUrl: 'http://127.0.0.1:41371',
      savedSecretOperationContext: { credentials: { token, encryption: null }, serverHttpBaseUrl: 'http://127.0.0.1:41371',
        readSnapshot: () => snapshot, isCurrent: async () => true } as unknown as SavedSecretOperationContextV1,
      readWorkflowDefinition: async () => null, callMachineAction: async () => null });
    const modelSelection = { agentTargetKey, providerConnectionId: connectionId, modelId: 'session-model' };
    const materialization = await resolve({ machineId: 'step-machine', directory: '/repo', roleSelection: projectWorkflowConversationRoleSelection({
      sessionId, machineId: 'origin-machine', directory: '/repo', agentTarget,
      runtimeSnapshot: { permissionMode: null, teamCredentialBindings: null, teamModelSelection: null, modelSelection: { updatedAt: 1, value: modelSelection } } }, 'step-machine') });
    expect(materialization.roleSelection?.defaultEngine).toEqual({ agentTargetKey, modelId: 'session-model', ...(keeps ? { providerConnectionId: connectionId } : {}) });
  });

  it('resolves Me from the Workflow requester on another Account’s Machine', async () => {
    const { setActiveAccountSettingsSnapshot } = await import('@/settings/accountSettings/activeAccountSettingsSnapshot');
    const { createInvocationSavedSecretOperationContextV1 } = await import('@/settings/secrets/savedSecretOperationContext');
    const { resolveLeveledSettingV1 } = await import('@happier-dev/protocol/teams/managedDefaults');
    const serverHttpBaseUrl = 'http://127.0.0.1:41371';
    const login = (accountId: string) => ({
      token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
      encryption: null,
    });
    const guest = login('workflow-quiet-guest');
    const installed = login('workflow-quiet-machine-owner');
    const snapshot = (token: string, afterMinutes: number | null) => ({
      source: 'network' as const, scopeKey: resolveAccountSettingsScopeKey({ token: token }),
      settings: accountSettingsParse({}), rawSettings: { coordinationHelperQuietReport: { afterMinutes } },
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
    });
    await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
      setActiveAccountSettingsSnapshot(snapshot(installed.token, 17));
      const resolve = createCredentialedWorkflowMaterializationHostV1({
        credentials: guest, serverId: 'workflow-home', serverHttpBaseUrl,
        savedSecretOperationContext: createInvocationSavedSecretOperationContextV1({
          credentials: guest, snapshot: snapshot(guest.token, null), serverHttpBaseUrl, isCurrent: async () => true,
        }),
        readWorkflowDefinition: async () => null, callMachineAction: async () => null,
      });
      const workspace = { machineId: 'owner-machine', directory: '/repo', checkoutRootPath: '/repo' };
      const materialization = await resolve(workspace);
      const managed = await materialization.effects.readScheduledRoleManagedDefaults!(workspace);
      expect(resolveLeveledSettingV1({ ...managed, id: 'coordinationHelperQuietReport' })).toMatchObject({
        status: 'available', source: 'member', value: { afterMinutes: null },
      });
    });
  });

  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); resetInMemoryAccountSettingsContextForTests(); });

  it('reads only an explicitly consumed unfrozen Role without preparing the unrelated Artifact inventory', async () => {
    const accountId = 'workflow-role-demand';
    const scopedCredentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null };
    const roleId = 'selected-workflow-role';
    let instructions = 'Original Role instructions';
    let readable = true;
    const artifactReads: string[] = [];
    const storedRole = () => {
      const role = RoleArtifactV1Schema.parse({ name: 'Selected', instructions: roleInstructionsFromTextV1(instructions), runsAs: { kind: 'session' },
        engine: { agentTargetKey: 'agent:test.agent/agent' }, workspaceWrites: 'deny', enabled: true, secondOpinion: 'off' });
      return { id: roleId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
        header: encodePlainArtifactStoredContent({ kind: 'role.v1', name: role.name }),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(role) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    };
    const unrelated = Array.from({ length: 501 }, (_, index) => ({ ...storedRole(), id: `unrelated-${index}`,
      header: encodePlainArtifactStoredContent({ kind: 'document.v1', title: 'Unrelated document' }) }));
    // Only authenticated HTTP and daemon RPC are replaced. Settings, source
    // selection, Artifact opening, Role layering and materialization stay real.
    vi.spyOn(axios, 'get').mockImplementation(async input => {
      const url = new URL(String(input));
      expect(url.origin).toBe('http://127.0.0.1:41371');
      if (url.pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (url.pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (url.pathname === '/v2/account/settings') return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
      if (url.pathname === '/v1/account/entity-rows/prompt-library') return { status: 200, data: { status: 'listed',
        rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1,
          content: { t: 'plain', v: emptyPromptLibraryRecordV1(key, 1) } })) } };
      if (url.pathname === '/v1/account/entity-rows/profiles/transfer') return { status: 200, data: { status: 'absent' } };
      if (url.pathname === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
      if (url.pathname === '/v1/artifacts') {
        artifactReads.push(url.pathname);
        const inventory = [...unrelated, storedRole()];
        const items = url.searchParams.has('cursor') ? inventory.slice(500) : inventory.slice(0, 500);
        return { status: 200, data: url.searchParams.has('kind') ? { items, hasUnclassified: false } : items };
      }
      if (url.pathname === `/v1/artifacts/${roleId}`) {
        artifactReads.push(url.pathname);
        return readable ? { status: 200, data: storedRole() } : { status: 403, data: { error: 'forbidden' } };
      }
      if (url.pathname === `/v1/artifacts/${roleId}/access/grants`) {
        artifactReads.push(url.pathname);
        return { status: 200, data: { artifactId: roleId, ownerAccountId: accountId, access: 'owner', grants: [] } };
      }
      if (url.pathname === `/v1/artifacts/${roleId}/access/recipients`) {
        artifactReads.push(url.pathname);
        return { status: 200, data: { artifactId: roleId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain',
          dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, callerDataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
          provenanceDataEncryptionKey: null, callerProvenanceDataEncryptionKey: null, recipients: [] } };
      }
      throw new Error(`Unexpected Workflow Role HTTP boundary: ${url.pathname}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (input, body) => {
      const path = new URL(String(input)).pathname;
      expect(path).toBe('/v1/artifacts/read');
      artifactReads.push(path);
      return { status: 200, data: ArtifactReadBatchResponseV1Schema.parse({ items:
        ArtifactReadBatchInputV1Schema.parse(body).artifactIds.map(artifactId => ({ artifactId, ok: true,
          artifact: storedRole(), recipientCensus: null })) }) };
    });
    const resolve = createCredentialedWorkflowMaterializationHostV1({ credentials: scopedCredentials, accountId,
      serverHttpBaseUrl: 'http://127.0.0.1:41371', readWorkflowDefinition: async () => null,
      callMachineAction: async ({ method }) => {
        if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return {
          protocolVersion: 1, projection: { v: 2, generation: 1, agentsById: { installed: {
            id: 'installed', identity: { pluginId: 'test.agent', localId: 'agent' },
            capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
          }, claude: { id: 'claude', identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
            capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
          } } } };
        if (method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: {
          'tool.executionRuns': { ok: true, data: { available: true, features: { detachedScope: true }, backends: { claude: { available: true } } } },
          ...Object.fromEntries(['cli.installed', 'cli.claude'].map(id => [id, { ok: true, data: { installed: true, version: '1', latestVersion: null,
            update: { supported: false, command: null }, signIn: { status: 'unknown', loginSupport: 'unsupported' },
            platform: { supported: true }, install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [] } }])),
        } };
        throw new Error(`Unexpected Workflow machine boundary: ${method}`);
      },
    });
    const target = { machineId: 'run-machine', directory: '/repo' };
    const context = { source: { kind: 'inline' as const }, inputs: {}, machineId: target.machineId,
      executionTarget: { kind: 'session' as const },
      workspaceTarget: { project: { ...target, checkoutRootPath: target.directory } }, authorization: { principal: { kind: 'host' as const } } };
    const authored = { version: 1, defaults: {}, blocks: [{ kind: 'step', id: 'work',
      document: { text: 'Work', references: [], attachments: [] },
      execution: { agentTarget: { kind: 'agent', identity: { pluginId: 'test.agent', localId: 'agent' } } } }] };
    for (let index = 0; index < 3; index++) {
      expect(await materializeWorkflowAcceptedSnapshotV1({ ...await resolve(target), definition: authored,
        context, admission: { kind: 'user' } })).toMatchObject({ ok: true });
    }
    const host = await resolve(target);
    expect(artifactReads).toEqual([]);
    // An unattended Run starts a Role nobody gave an Agent as the CLI starts a Session: with its default Agent.
    const unattended = await materializeWorkflowAcceptedSnapshotV1({ ...host, context, admission: { kind: 'user' },
      definition: { ...authored, blocks: [{ ...authored.blocks[0], execution: { roleId: 'scout' } }] } });
    expect(unattended, JSON.stringify(unattended)).toMatchObject({ ok: true, snapshot: { materializedLeaves: [{ role: { roleId: 'scout' },
      selection: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } }] } });
    artifactReads.length = 0;
    instructions = 'Freshly updated before first use';
    const withRole = { ...authored, blocks: [{ ...authored.blocks[0], execution: { roleId: roleId } }] };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ ...host, definition: withRole, context, admission: { kind: 'user' } });
    expect(accepted).toMatchObject({ ok: true, snapshot: { materializedLeaves: [{ role: { roleId, instructions: roleInstructionsFromTextV1(instructions) } }] } });
    expect(artifactReads.filter(path => path === `/v1/artifacts/${roleId}`)).toHaveLength(1);
    expect(artifactReads).not.toContain('/v1/artifacts');
    expect(artifactReads).not.toContain('/v1/artifacts/read');
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
    const acceptedReads = [...artifactReads];
    readable = false;
    const replay = await materializeWorkflowAcceptedSnapshotV1({ ...await resolve(target), definition: withRole, context,
      replay: { snapshot: accepted.snapshot }, admission: { kind: 'user' } });
    expect(replay).toMatchObject({ ok: true, snapshot: { materializedLeaves: accepted.snapshot.materializedLeaves } });
    expect(artifactReads).toEqual(acceptedReads);
    await expect(materializeWorkflowAcceptedSnapshotV1({ ...await resolve(target), definition: withRole, context,
      admission: { kind: 'user' } })).rejects.toMatchObject({ response: { status: 403 } });
    expect(artifactReads.filter(path => path === `/v1/artifacts/${roleId}`)).toHaveLength(2);
    const controller = new AbortController();
    const cancelledHost = await resolve({ ...target, signal: controller.signal });
    const cancelled = new Error('Workflow Role demand cancelled');
    controller.abort(cancelled);
    await expect(materializeWorkflowAcceptedSnapshotV1({ ...cancelledHost, definition: withRole, context,
      admission: { kind: 'user' } })).rejects.toBe(cancelled);
    expect(artifactReads.filter(path => path === `/v1/artifacts/${roleId}`)).toHaveLength(2);
  });

  it('resolves typed Session inputs from exact authorized metadata rather than the coordinator Machine', async () => {
    const host = sessionAdmissionHost('review-machine');
    const admission = await host({ machineId: 'coordinator-machine', directory: '/repo' });
    const resolve = admission.effects.resolveSessionTarget;
    expect(await resolve?.(sessionId)).toEqual({
      address: { serverId: 'srv_workflow_home', sessionId }, machineId: 'review-machine',
    });
    // Repeated references in this admission share its authorized observation;
    // replay constructs a fresh host rather than retaining this observation.
    vi.mocked(axios.get).mockRejectedValue(new Error('later_session_observation_unavailable'));
    expect(await resolve?.({ serverId: 'workflow-home', sessionId })).toEqual({
      address: { serverId: 'workflow-home', sessionId }, machineId: 'review-machine',
    });
    expect(await resolve?.({ serverId: 'foreign-home', sessionId })).toBeNull();
  });

  it('refuses a typed Session input when its exact identity or authoritative Machine is unavailable', async () => {
    const host = sessionAdmissionHost('');
    const admission = await host({ machineId: 'coordinator-machine', directory: '/repo' });
    expect(await admission.effects.resolveSessionTarget?.({ serverId: 'srv_workflow_home', sessionId })).toBeNull();
    // Even a successful exact-detail transport cannot substitute a record with a different ID.
    sessionAdmissionHost('review-machine');
    const read = vi.mocked(axios.get).getMockImplementation()!;
    const prefix = 'c123456789012345';
    vi.mocked(axios.get).mockImplementation((url, config) => read(String(url).replace(prefix, sessionId), config));
    await expect(admission.effects.resolveSessionTarget?.({ serverId: 'srv_workflow_home', sessionId: prefix }))
      .rejects.toBeInstanceOf(SessionDetailInvalidResponseError);
  });

  it('admits a model target for a fresh Session on its Run Machine or another one, and refuses a background Run elsewhere or a foreign Home', async () => {
    const admission = await sessionAdmissionHost('run-machine')({ machineId: 'run-machine', directory: '/repo' });
    const launch = { executionTarget: { serverId: 'srv_workflow_home', machineId: 'run-machine' },
      directory: { kind: 'path' as const, path: '/review' },
      agentTarget: { kind: 'agent' as const, identity: { pluginId: 'test.agent', localId: 'agent' } },
      configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
        permissionIntent: { value: null, updatedAtMs: 0 }, options: {} },
      connectedServices: { v: 2 as const, bindingsByServiceId: {} },
    };
    const leaf = { blockId: 'participant', selection: {}, executionTarget: { kind: 'session' as const },
      participant: { kind: 'model' as const, launch } };
    await expect(admission.effects.resolveTargetAvailability(leaf, { sessionIds: [] })).resolves.toBe(true);
    const elsewhere = { ...leaf, participant: { kind: 'model' as const, launch: { ...launch,
      executionTarget: { ...launch.executionTarget, machineId: 'replacement-machine' } } } };
    // The other Machine's own Session start decides who may start there.
    await expect(admission.effects.resolveTargetAvailability({ ...elsewhere, kind: 'step' }, { sessionIds: [] })).resolves.toBe(true);
    await expect(admission.effects.resolveTargetAvailability({ ...elsewhere, kind: 'step',
      executionTarget: { kind: 'detached_run' } }, { sessionIds: [] }))
      .resolves.toMatchObject({ reason: 'selection_unavailable' });
    await expect(admission.effects.resolveTargetAvailability({ ...leaf,
      participant: { kind: 'model', launch: { ...launch, executionTarget: { ...launch.executionTarget,
        serverId: 'foreign-home' } } } }, { sessionIds: [] }))
      .resolves.toMatchObject({ reason: 'selection_unavailable' });
  });

  it.each([true, false])('admits a contributed Session input through production materialization (context default: %s)', async (contextDefault) => {
    const ownerMachine = contextDefault ? 'run-machine' : 'review-machine';
    const selectedHome = contextDefault ? 'srv_workflow_home' : 'workflow-home';
    const host = sessionAdmissionHost(ownerMachine);
    const admitted = await materializeWorkflowAcceptedSnapshotV1({
      ...await host({ machineId: 'run-machine', directory: '/repo' }), admission: { kind: 'user' },
      definition: { version: 1, inputs: [{ name: 'source', valueType: 'json', required: true,
        defaultFrom: 'origin_session', inputType: { hostType: 'session' } }],
        defaults: { conversation: { kind: 'input', name: 'source' } },
        blocks: [{ kind: 'step', id: 'continue', document: { text: 'Continue', references: [], attachments: [] } }] },
      context: { source: { kind: 'catalog', ref: 'plugin:test.workflow/source', version: 1 },
        inputs: contextDefault ? {} : { source: { serverId: selectedHome, sessionId } }, machineId: 'run-machine',
        executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'run-machine', directory: '/repo', checkoutRootPath: '/repo' } },
        ...(contextDefault ? { origin: { kind: 'direct' as const, originSessionId: sessionId } } : {}),
        authorization: { principal: { kind: 'host' } } },
    });
    expect(admitted).toMatchObject({ ok: true, snapshot: {
      inputs: { source: { serverId: selectedHome, sessionId } },
      materializedLeaves: [{ selection: { conversation: { kind: 'existing_session', sessionId, machineId: ownerMachine } } }],
    } });
  });

  it.each(['finish', 'code'] as const)('admits a Session-origin %s without an Agent selection', async (kind) => {
    const host = sessionAdmissionHost('run-machine');
    const admitted = await materializeWorkflowAcceptedSnapshotV1({
      ...await host({ machineId: 'run-machine', directory: '/repo' }), admission: { kind: 'user' },
      definition: { version: 1, defaults: {}, blocks: [kind === 'finish'
        ? { kind, id: 'done-quiet', outcome: 'no_work' }
        : { kind, id: 'code-inline', code: 'return { checked: true };' }] },
      context: { source: { kind: 'inline' }, inputs: {}, machineId: 'run-machine',
        executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'run-machine', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct', originSessionId: sessionId }, authorization: { principal: { kind: 'host' } } },
    });
    expect(admitted, JSON.stringify(admitted)).toMatchObject({ ok: true,
      snapshot: { materializedLeaves: [{ kind, selection: {} }] } });
    if (!admitted.ok) throw new Error(JSON.stringify(admitted));
    expect(admitted.snapshot.materializedLeaves[0]?.selection.agentTarget).toBeUndefined();
  });

  it.each([
    { kind: 'finish', session: 'unavailable' }, { kind: 'code', session: 'unavailable' },
    { kind: 'finish', session: 'other-machine' }, { kind: 'code', session: 'other-machine' },
  ] as const)('refuses a Session-origin $kind when its Session is $session', async ({ kind, session }) => {
    const host = sessionAdmissionHost(session === 'other-machine' ? 'other-machine' : 'run-machine');
    if (session === 'unavailable') {
      const readHttp = vi.mocked(axios.get).getMockImplementation()!;
      // Home hides inaccessible Sessions from exact reads and tag/prefix lookup.
      vi.mocked(axios.get).mockImplementation(async (url, config) => {
        const path = new URL(String(url)).pathname;
        if (path === `/v2/sessions/${sessionId}`) return { status: 404, data: { error: 'Session not found' } };
        if (path === '/v2/sessions' || path === '/v2/sessions/archived') {
          return { status: 200, data: { sessions: [], nextCursor: null, hasNext: false } };
        }
        return readHttp(url, config);
      });
      vi.spyOn(axios, 'post').mockImplementation(async (url) => {
        expect(String(url).startsWith('http://127.0.0.1:41371/')).toBe(true);
        if (String(url).endsWith('/v2/sessions/lookup-by-tags')) return { status: 200, data: { sessions: [] } };
        if (String(url).endsWith('/v2/sessions/query')) return { status: 200, data: {
          sessions: [], nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
        } };
        throw new Error(`unexpected_session_lookup:${url}`);
      });
    }
    const admitted = await materializeWorkflowAcceptedSnapshotV1({
      ...await host({ machineId: 'run-machine', directory: '/repo' }), admission: { kind: 'user' },
      definition: { version: 1, defaults: {}, blocks: [kind === 'finish'
        ? { kind, id: 'done-quiet', outcome: 'no_work' }
        : { kind, id: 'code-inline', code: 'return { checked: true };' }] },
      context: { source: { kind: 'inline' }, inputs: {}, machineId: 'run-machine',
        executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'run-machine', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct', originSessionId: sessionId }, authorization: { principal: { kind: 'host' } } },
    });
    expect(admitted, JSON.stringify(admitted)).toMatchObject({ ok: false,
      error: { code: 'target_unavailable', reason: 'session_unavailable' } });
  });

  it('still requires an Agent selection for a Session-origin Agent step that creates a Session', async () => {
    const host = sessionAdmissionHost('run-machine');
    const admitted = await materializeWorkflowAcceptedSnapshotV1({
      ...await host({ machineId: 'run-machine', directory: '/repo' }), admission: { kind: 'user' },
      definition: { version: 1, defaults: {}, blocks: [{ kind: 'step', id: 'agent-missing',
        document: { text: 'Start new work', references: [], attachments: [] },
        execution: { conversation: { kind: 'fresh' } } }] },
      context: { source: { kind: 'inline' }, inputs: {}, machineId: 'run-machine',
        executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'run-machine', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct', originSessionId: sessionId }, authorization: { principal: { kind: 'host' } } },
    });
    expect(admitted, JSON.stringify(admitted)).toMatchObject({ ok: false,
      error: { code: 'target_unavailable', reason: 'selection_unavailable', blockId: 'agent-missing' } });
  });

  it('keeps a connected authentication override on admission and replay despite native sign-out', async () => {
    const connectedServices = { v: 2 as const, bindingsByServiceId: {
      'test.agent/auth': { source: 'connected' as const, selection: 'profile' as const, profileId: 'step-profile' },
    } };
    const definition = { version: 1, defaults: { agentTarget: { kind: 'agent' as const,
      identity: { pluginId: 'test.agent', localId: 'agent' } }, connectedServices: { v: 2 as const, bindingsByServiceId: {
        'test.agent/auth': { source: 'connected' as const, selection: 'group' as const, groupId: 'workflow-pool' },
      } } }, blocks: [{ kind: 'step' as const, id: 'reply', document: { text: 'Reply', references: [], attachments: [] },
        execution: { connectedServices } }] };
    const context = { source: { kind: 'inline' as const }, inputs: {}, machineId: 'run-machine',
      executionTarget: { kind: 'session' as const },
      workspaceTarget: { project: { machineId: 'run-machine', directory: '/repo', checkoutRootPath: '/repo' } },
      authorization: { principal: { kind: 'host' as const } } };
    const host = sessionAdmissionHost('run-machine', undefined, undefined, 'signedOut');
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ ...await host({ machineId: 'run-machine', directory: '/repo' }),
      definition, context, admission: { kind: 'user' } });
    expect(accepted).toMatchObject({ ok: true, snapshot: { materializedLeaves: [{ selection: { connectedServices } }] } });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted));
    const replay = await materializeWorkflowAcceptedSnapshotV1({ ...await host({ machineId: 'run-machine', directory: '/repo' }),
      definition, context, replay: { snapshot: accepted.snapshot }, admission: { kind: 'user' } });
    expect(replay).toMatchObject({ ok: true, snapshot: { materializedLeaves: [{ selection: { connectedServices } }] } });
  });

  it('does not install ordinary OpenCode for a fresh Session step using a Preset program', async () => {
    const machineId = 'run-machine';
    const directory = '/repo';
    const identity = { pluginId: 'happier.agent.opencode', localId: 'opencode' };
    const preset = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'alternate-program',
      name: 'Alternate program', createdAt: 1, updatedAt: 1,
      extraEnvironmentVariables: [{ name: 'HAPPIER_OPENCODE_PATH', value: '/local/walk29-preset-opencode', isSecret: false }] });
    const install = vi.fn(async () => ({ ok: false, errorCode: 'install_unavailable' }));
    const resolveHost = createWorkflowMaterializationHostV1({
      credentials, readRoleSelection: async () => ({}), readLaunchProfile: async id => id === preset.id ? preset : null,
      readWorkflowDefinition: async () => null,
      callMachineAction: async ({ method }) => {
        if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return {
          protocolVersion: 1, projection: { v: 2, generation: 1, agentsById: { opencode: {
            id: 'opencode', identity, capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
          } } },
        };
        if (method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: {
          'cli.opencode': { ok: true, data: { installed: false, version: null, latestVersion: null,
            update: { supported: false, command: null }, signIn: { status: 'unknown', loginSupport: 'unsupported' },
            platform: { supported: true }, install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [] } },
        } };
        throw new Error(`Unexpected Machine request: ${method}`);
      },
    });
    const definition = { version: 1, defaults: {}, blocks: [{ kind: 'step', id: 'reply',
      document: { text: 'Reply', references: [], attachments: [] },
      execution: { agentTarget: { kind: 'agent', identity }, profileId: preset.id },
    }] };
    const host = await observeForRunStart({ observe: () => resolveHost({ machineId, directory }), machineId,
      transport: { machineId, invoke: install }, owner: async () => 'home_delegated', admitted: true });
    const admitted = await materializeWorkflowAcceptedSnapshotV1({ ...host, definition, admission: { kind: 'user' },
      context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } },
        authorization: { principal: { kind: 'host' } } },
    });
    expect(install, JSON.stringify(admitted)).not.toHaveBeenCalled();
    expect(admitted, JSON.stringify(admitted)).toMatchObject({ ok: true, snapshot: { materializedLeaves: [{ selection: { profileId: preset.id } }] } });
    if (!admitted.ok) throw new Error('Expected the first Run to be admitted');

    // Repeating the Run neither reopens the Preset nor asks for the ordinary program.
    const replay = await materializeWorkflowAcceptedSnapshotV1({ ...host, definition, admission: { kind: 'user' },
      effects: { ...host.effects, readLaunchProfile: async () => { throw new Error('Replay opened the Preset'); } },
      context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } },
        authorization: { principal: { kind: 'host' } } },
      replay: { snapshot: admitted.snapshot },
    });
    expect(replay, JSON.stringify(replay)).toMatchObject({ ok: true, snapshot: { materializedLeaves: [{ selection: { profileId: preset.id } }] } });
  });

  it('preserves the failed Agent observation through materialization and the Workflow Action refusal', async () => {
    const host = createWorkflowMaterializationHostV1({
      credentials, readRoleSelection: async () => ({}), readLaunchProfile: async () => null,
      readWorkflowDefinition: async () => null,
      callMachineAction: async ({ method }) => method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
        ? { protocolVersion: 1, projection: { v: 2, generation: 1, agentsById: { claude: {
          id: 'claude', identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
          capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
        } } } }
        : { protocolVersion: 1, results: { 'cli.claude': { ok: false, error: { code: 'cli-detection-failed', message: 'private diagnostics' } } } },
    });
    const context = await host({ machineId: 'run-machine', directory: '/repo' });
    const result = await materializeWorkflowAcceptedSnapshotV1({ ...context, admission: { kind: 'user' },
      definition: { version: 1, defaults: {}, blocks: [{ kind: 'step', id: 'writer', document: { text: 'reply', references: [], attachments: [] },
        execution: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } }] },
      context: { source: { kind: 'inline' }, inputs: {}, machineId: 'run-machine', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'run-machine', directory: '/repo', checkoutRootPath: '/repo' } },
        authorization: { principal: { kind: 'host' } } },
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'target_unavailable', blockId: 'writer',
      reason: 'agent_probe_failed', agentId: 'claude', errorCode: 'cli-detection-failed' } });
    if (result.ok) throw new Error('Expected a pre-effect refusal');
    expect(WorkflowActionFailureV1Schema.parse({ ok: false, errorCode: result.error.code, error: result.error.code, details: result.error }))
      .toMatchObject({ details: { reason: 'agent_probe_failed', agentId: 'claude', errorCode: 'cli-detection-failed' } });
  });

  it('freezes one Action catalog observation per admission, but rechecks availability on replay', async () => {
    const contract = { inputSchema: { type: 'object' }, outputSchema: { type: 'string' } };
    let observed = false;
    // The executing machine's catalog transport yields one observation; a
    // redundant fetch would no longer be available. No domain logic is mocked.
    const host = sessionAdmissionHost('run-machine', async () => {
      if (observed) return null;
      observed = true;
      return contract;
    });
    const definition = { version: 1, defaults: {}, blocks: [
      { kind: 'action', id: 'first', actionId: 'notify_me', input: {} },
      { kind: 'action', id: 'second', actionId: 'notify_me', input: {} },
    ] };
    const context = { source: { kind: 'inline' as const }, inputs: {}, machineId: 'run-machine',
      executionTarget: { kind: 'session' as const },
      workspaceTarget: { project: { machineId: 'run-machine', directory: '/repo', checkoutRootPath: '/repo' } },
      authorization: { principal: { kind: 'host' as const } } };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ ...await host({ machineId: 'run-machine', directory: '/repo' }),
      definition, context, admission: { kind: 'user' } });
    expect(accepted).toMatchObject({ ok: true, snapshot: { materializedLeaves: [
      { actionContract: contract }, { actionContract: contract },
    ] } });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted));

    const unavailableHost = sessionAdmissionHost('run-machine', async () => null);
    const replay = await materializeWorkflowAcceptedSnapshotV1({
      ...await unavailableHost({ machineId: 'run-machine', directory: '/repo' }),
      definition, context, replay: { snapshot: accepted.snapshot }, admission: { kind: 'user' },
    });
    expect(replay).toMatchObject({ ok: false, error: { code: 'target_unavailable' } });
  });

  it.each(['origin_session', 'existing_session', 'existing_session_with_agent', 'session_context', 'origin_session_id', 'condition', 'default_origin'] as const)
    ('refuses a cross-Machine %s before the accepted program can run its earlier Action', async (reference) => {
      const host = sessionAdmissionHost('other-machine');
      const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'test.agent', localId: 'agent' } };
      const leaf = reference === 'origin_session_id' || reference === 'default_origin'
        ? { kind: 'action', id: 'bound', actionId: 'session.goal.set', input: reference === 'origin_session_id'
          ? { sessionId: { kind: 'origin_session_id' } } : {} }
        : reference === 'condition'
          ? { kind: 'if', id: 'condition', when: { kind: 'exists', value: { kind: 'session_context_field', field: 'goal.tokenBudget' } },
              then: [{ kind: 'wait', id: 'held', document: { text: 'Wait', references: [], attachments: [] } }], otherwise: [] }
          : { kind: 'step', id: 'bound', document: { text: 'Continue', references: [], attachments: [] }, input: reference === 'session_context'
              ? [{ kind: 'session_context', recentTurns: 0 }] : [],
            execution: { ...(reference === 'session_context' || reference === 'existing_session_with_agent' ? { agentTarget } : {}),
              ...(reference === 'session_context' ? {} : { conversation: reference === 'origin_session' ? { kind: 'origin_session' }
                : { kind: 'existing_session', sessionId, machineId: 'run-machine' } }) } };
      const effect = vi.fn();
      await runWithServerHttpBaseUrl('http://127.0.0.1:41371', async () => {
        const materialization = await host({ machineId: 'run-machine', directory: '/repo' });
        const accepted = await materializeWorkflowAcceptedSnapshotV1({ ...materialization,
          definition: { version: 1, inputs: [], defaults: {}, blocks: [
            { kind: 'action', id: 'earlier', actionId: 'notify_me', input: {} }, leaf,
          ] }, admission: { kind: 'user' }, context: { source: { kind: 'inline' }, inputs: {},
            machineId: 'run-machine', executionTarget: { kind: 'session' },
            workspaceTarget: { project: { machineId: 'run-machine', directory: '/repo', checkoutRootPath: '/repo' } },
            origin: { kind: 'direct', originSessionId: sessionId }, authorization: { principal: { kind: 'host' } } },
        });
        if (accepted.ok) effect();
        expect(accepted, JSON.stringify(accepted)).toMatchObject({ ok: false, error: { code: 'target_unavailable' } });
        expect(effect).not.toHaveBeenCalled();
      });
    });

  it.each([
    { source: 'direct', ownerMachine: 'run-machine', available: true },
    { source: 'trigger', ownerMachine: 'run-machine', available: true },
    { source: 'trigger', ownerMachine: 'other-machine', available: false },
  ] as const)('checks $source retained Session Machine authority: $available', async ({ source, ownerMachine, available }) => {
    const host = sessionAdmissionHost(ownerMachine);
    const context = await host({ machineId: 'run-machine', directory: '/repo' });
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'uninstalled.agent', localId: 'agent' } };
    const admitted = await materializeWorkflowAcceptedSnapshotV1({ ...context,
      definition: { version: 1, defaults: {}, blocks: [{ kind: 'step', id: 'bound',
        document: { text: 'Continue', references: [], attachments: [] },
        execution: { agentTarget, conversation: { kind: 'existing_session', sessionId, machineId: 'run-machine' } },
      }] }, context: { source: source === 'direct' ? { kind: 'inline' } : { kind: 'automation', automationId: 'automation' },
        inputs: {}, machineId: 'run-machine', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'run-machine', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct', originSessionId: sessionId }, authorization: { principal: { kind: 'host' } } },
      admission: source === 'direct' ? { kind: 'user' } : { kind: 'trigger', workDepth: 0,
        admitLeaf: async (leaf) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, { kind: 'workflow_run_leaf', leaf }, {
          caller: { kind: 'originless', runId: 'run', runDepth: 0, runOriginSessionId: sessionId },
          baseline: { machineId: 'run-machine', directory: '/repo', configuration: { agentTarget, permissionMode: 'default' } },
          callerPermissionCeiling: 'yolo', workDepthLimit: 8, roles: {}, ledSubtreeSessionIds: [],
        }) },
    });
    expect(admitted, JSON.stringify(admitted)).toMatchObject(available ? { ok: true } : { ok: false, error: { code: 'target_unavailable' } });
    const sessionReads = vi.mocked(axios.get).mock.calls.filter(([url]) => String(url).endsWith(`/v2/sessions/${sessionId}`));
    expect(sessionReads).toHaveLength(1);
  });

  it('checks the supplied Action default origin and preserves cancellation from the Session read', async () => {
    const host = sessionAdmissionHost('other-machine');
    const controller = new AbortController();
    const aborted = new Error('session_admission_aborted');
    const readHttp = vi.mocked(axios.get).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation(async (url, config) => {
      // Cancel the Session read while the independent currentness read succeeds.
      if (String(url).endsWith(`/v2/sessions/${sessionId}`)) {
        controller.abort(aborted);
        throw aborted;
      }
      return readHttp(url, config);
    });
    const context = await host({ machineId: 'run-machine', directory: '/repo', signal: controller.signal });
    await expect(materializeWorkflowAcceptedSnapshotV1({ ...context,
      definition: { version: 1, defaults: {}, blocks: [{ kind: 'action', id: 'notify', actionId: 'notify_me', input: {} }] },
      context: { source: { kind: 'inline' }, inputs: {}, machineId: 'run-machine', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'run-machine', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct', originSessionId: sessionId }, authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'user' },
    })).rejects.toBe(aborted);
  });

  it('does not admit with invented policy defaults when Account settings are unavailable', async () => {
    resetInMemoryAccountSettingsContextForTests();
    vi.stubEnv('HAPPIER_ACCOUNT_SETTINGS_MODE', 'never');
    // The HTTP transport is unavailable; the real settings owner must not be
    // replaced by the caller's environment opt-out or a factory-local policy.
    vi.spyOn(axios, 'get').mockRejectedValue(new Error('account_settings_network_unavailable'));
    const resolve = createCredentialedWorkflowMaterializationHostV1({
      credentials: { token: 'unavailable-workflow-account', encryption: null },
      serverHttpBaseUrl: 'http://127.0.0.1:41371',
      readWorkflowDefinition: async () => null, callMachineAction: async () => { throw new Error('must_not_probe_unadmitted_account'); },
    });
    await expect(resolve({ machineId: 'run-machine', directory: '/repo' })).rejects.toMatchObject({ code: 'source_unavailable' });
  });
  it('starts an encrypted guest\'s Run with the start rules its own device sealed, and asks for neither Account\'s Settings', async () => {
    const reads = vi.spyOn(axios, 'get').mockRejectedValue(new Error('a held Run reads no Settings'));
    const launchFacts = { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 7, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 };
    const held = (roles?: RequesterRolesV1) => createCredentialedWorkflowMaterializationHostV1({
      credentials: bindHeldWorkflowRun({ token: 'guest-token', encryption: null }, { runId: 'guest-run',
        birth: { runDataKey: 'unused', dataEncryptionKey: 'unused', launchFacts, ...(roles ? { roles } : {}) } }),
      serverHttpBaseUrl: 'http://127.0.0.1:41371',
      readWorkflowDefinition: async () => null,
      // Through Home the computer's own content key would be needed, which a guest's sign-in never opens.
      callMachineAction: async () => { throw Object.assign(new Error('machine_content_key_unavailable'), { code: 'machine_content_key_unavailable' }); },
      heldRunMachineTransport: { machineId: 'run-machine', invoke: async (method: string) => {
        if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return {
          protocolVersion: 1, projection: { v: 2, generation: 3, agentsById: { installed: {
            id: 'installed', identity: { pluginId: 'test.agent', localId: 'agent' }, catalogAgentId: 'installed',
            capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
          } } },
        };
        if (method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: {
          'cli.installed': { ok: true, data: { installed: true, version: '1', latestVersion: null,
            update: { supported: false, command: null }, signIn: { status: 'unknown', loginSupport: 'unsupported' },
            platform: { supported: true }, install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [] } },
        } };
        throw new Error('unexpected_machine_method');
      } },
    });
    const resolve = held();
    const host = await resolve({ machineId: 'run-machine', directory: '/repo' });
    expect(host.agentStartPolicySnapshot).toEqual(launchFacts);
    await expect(host.effects.resolveTargetAvailability({ blockId: 'work', executionTarget: { kind: 'session' },
      selection: { agentTarget: { kind: 'agent', identity: { pluginId: 'test.agent', localId: 'agent' } } } }, { sessionIds: [] })).resolves.toBe(true);
    // Another computer isn't reachable with what this Run holds.
    const elsewhere = await resolve({ machineId: 'other-machine', directory: '/repo' });
    await expect(elsewhere.effects.resolveTargetAvailability({ blockId: 'work', executionTarget: { kind: 'session' },
      selection: { agentTarget: { kind: 'agent', identity: { pluginId: 'test.agent', localId: 'agent' } } } }, { sessionIds: [] }))
      .rejects.toMatchObject({ code: 'source_unavailable' });
    // A start that says nothing about Roles is a refusal, not the computer owner's Roles and not the built-in text.
    await expect(host.effects.readRoleSelection?.('reviewer')).rejects.toMatchObject({ code: 'account_role_overrides_unavailable' });
    // With the Roles their start brought, a step runs as the guest's own reviewer, and a Role left behind says why it can't.
    const instructions = roleInstructionsFromTextV1('Guest review rules');
    const guidedPlanner = { roleId: 'planner', name: 'Planner', reason: 'library_document' as const };
    const brought = await held({ changes: { status: 'ready', overrides: { reviewer: { roleId: 'reviewer', instructionsOverride: instructions } } },
      own: { status: 'ready', entries: [] }, leftOut: [guidedPlanner] })({ machineId: 'run-machine', directory: '/repo' });
    const read = async (roleId: string) => resolveRoleSelectionV1({ ...await brought.effects.readRoleSelection!(roleId), roleId });
    expect(await read('reviewer')).toMatchObject({ ok: true, selection: { instructions } });
    expect(await read('planner')).toEqual({ ok: false, refusal: { code: 'role_target_unavailable', roleId: 'planner', roleLeftOut: guidedPlanner } });
    expect(reads).not.toHaveBeenCalled();
  });
  it('lets a guest Workflow inherit the origin Session pool for the step to admit', async () => {
    const agentTargetKey = 'agent:happier.agent.codex/codex';
    const connectedServices = { v: 2 as const, bindingsByServiceId: {
      'happier.agent.codex/codex-subscription': { source: 'connected' as const, selection: 'group' as const, groupId: 'desk' },
    } };
    const resolve = createCredentialedWorkflowMaterializationHostV1({
      credentials: bindHeldWorkflowRun({ token: 'guest-token', encryption: null }, { runId: 'guest-run',
        birth: { runDataKey: 'unused', dataEncryptionKey: 'unused', launchFacts: {
          policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 7, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1,
        }, originSelection: { agentTargetKey, roleIds: [], connectedServices },
        signIns: { defaultsByAgentTargetKey: {}, accounts: [], pools: [{
          service: { pluginId: 'happier.agent.codex', localId: 'codex-subscription' }, groupId: 'desk', poolName: 'Desk pool', models: [],
        }] } },
      }),
      readWorkflowDefinition: async () => null,
      callMachineAction: async () => { throw new Error('an origin selection requires no Machine read'); },
    });
    const host = await resolve({ machineId: 'run-machine', directory: '/repo' });
    expect(host.roleSelection).toMatchObject({ defaultEngine: { agentTargetKey }, defaultConnectedServices: connectedServices });
  });

  it.each([true, false])('uses native run machine readiness despite unavailable optional ACP authority: %s', async (detachedAvailable) => {
    const calls: string[] = [];
    const resolve = createWorkflowMaterializationHostV1({
      credentials,
      readRoleSelection: async () => ({}), readLaunchProfile: async () => null, readWorkflowDefinition: async () => null,
      // The real catalog refresh returns an unavailable snapshot on a failed
      // resource read, rather than rejecting or returning no reader at all.
      readAcpCatalog: async () => ({ status: 'unavailable', reason: 'unreachable' }),
      callMachineAction: async ({ machineId, method }) => {
        expect(machineId).toBe('run-machine');
        calls.push(method);
        if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return {
          protocolVersion: 1, projection: { v: 2, generation: 3, agentsById: { writes: {
            // Listed first and installed, but nothing keeps it from changing files.
            id: 'writes', identity: { pluginId: 'writing.agent', localId: 'agent' }, catalogAgentId: 'writes',
            capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
          }, installed: {
            id: 'installed', identity: { pluginId: 'test.agent', localId: 'agent' }, catalogAgentId: 'installed',
            capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true, workspaceWrites: 'deny' } },
          }, nativeOnly: {
            id: 'nativeOnly', identity: { pluginId: 'native.agent', localId: 'agent' }, catalogAgentId: 'nativeOnly',
            capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true } },
          }, 'custom-acp': {
            id: 'custom-acp', identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1,
            capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
          } } },
        };
        const installedCli = { ok: true, data: { installed: true, version: '1', latestVersion: null,
          update: { supported: false, command: null }, signIn: { status: 'unknown', loginSupport: 'unsupported' },
          platform: { supported: true }, install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [] } };
        if (method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: {
          'cli.writes': installedCli,
          'cli.installed': installedCli,
          'tool.executionRuns': { ok: true, data: { available: detachedAvailable, features: { detachedScope: true }, backends: { installed: { available: true }, nativeOnly: { available: true } } } },
        } };
        throw new Error('unexpected_machine_method');
      },
    });
    const context = await resolve({ machineId: 'run-machine', directory: '/repo', roleSelection: async () => ({
      defaultEngine: { agentTargetKey: 'agent:native.agent/agent', modelId: 'caller-model' },
    }) });
    // Catalog effects occur in the materializer's availability phase, after policy.
    const ambient = await context.effects.readRoleSelection?.();
    const secondOpinion = resolveRoleSelectionV1({ ...ambient, roleId: 'second_opinion' });
    expect(secondOpinion).toMatchObject({ ok: true, selection: { engine: { agentTargetKey: 'agent:test.agent/agent' } } });
    if (secondOpinion.ok) expect(secondOpinion.selection.engine?.modelId).toBeUndefined();
    const leaf = { blockId: 'work', selection: { agentTarget: { kind: 'agent' as const, identity: { pluginId: 'test.agent', localId: 'agent' } } } };
    await expect(context.effects.resolveTargetAvailability({ ...leaf, executionTarget: { kind: 'session' } }, { sessionIds: [] })).resolves.toBe(true);
    expect(await context.effects.resolveTargetAvailability({ ...leaf, executionTarget: { kind: 'detached_run' } }, { sessionIds: [] }))
      .toEqual(detachedAvailable ? true : { code: 'target_unavailable', reason: 'detached_execution_unavailable', agentId: 'installed' });
    const nativeLeaf = { ...leaf, selection: { agentTarget: { kind: 'agent' as const, identity: { pluginId: 'native.agent', localId: 'agent' } } } };
    await expect(context.effects.resolveTargetAvailability({ ...nativeLeaf, executionTarget: { kind: 'session' } }, { sessionIds: [] })).resolves.toMatchObject({ reason: 'session_creation_unavailable', agentId: 'nativeOnly' });
    expect(await context.effects.resolveTargetAvailability({ ...nativeLeaf, executionTarget: { kind: 'detached_run' } }, { sessionIds: [] }))
      .toEqual(detachedAvailable ? true : { code: 'target_unavailable', reason: 'detached_execution_unavailable', agentId: 'nativeOnly' });
    for (const kind of ['session', 'detached_run'] as const) {
      await expect(context.effects.resolveTargetAvailability({ blockId: 'configured', executionTarget: { kind },
        selection: { agentTarget: { kind: 'agent', identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId: 'selected' } },
      }, { sessionIds: [] })).rejects.toMatchObject({ code: 'ACP_CATALOG_UNAVAILABLE' });
    }
    await expect(context.effects.resolveTargetAvailability({ ...leaf, selection: { agentTarget: { kind: 'agent', identity: { pluginId: 'relay.agent', localId: 'agent' } } }, executionTarget: { kind: 'session' } }, { sessionIds: [] })).resolves.toMatchObject({ reason: 'selection_unavailable' });
    // Projected Action starts are not retained-Session steps, even when their
    // ambient selection names a Session already checked by the materializer.
    await expect(context.effects.resolveTargetAvailability({ ...leaf, selection: {
      agentTarget: { kind: 'agent', identity: { pluginId: 'uninstalled.agent', localId: 'agent' } },
      conversation: { kind: 'existing_session', sessionId, machineId: 'run-machine' },
    }, executionTarget: { kind: 'session' } }, { sessionIds: [] })).resolves.toMatchObject({ reason: 'selection_unavailable' });
    expect(calls).toEqual([RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, RPC_METHODS.CAPABILITIES_DETECT]);
  });

  it.each([['knows the Agent', { 'agent:happier.agent.custom-acp/custom-acp:definition:selected': { available: true } }],
    ['belongs to somebody else and never heard of it', {}]] as const)(
    'admits only the selected concrete Custom ACP definition from the Account catalog on a computer that %s', async (_name, backends) => {
    const identity = CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1;
    const resolve = createWorkflowMaterializationHostV1({
      credentials,
      acpCatalogSnapshot: { status: 'ready', revision: 1, record: AcpCatalogRecordV1Schema.parse({ v: 1,
        definitions: [{ id: 'selected', name: 'selected', title: 'Selected', launch: { kind: 'command' as const, command: 'selected', args: [] }, createdAt: 1, updatedAt: 1 }],
      }) },
      readRoleSelection: async () => ({}), readLaunchProfile: async () => null, readWorkflowDefinition: async () => null,
      callMachineAction: async ({ method }) => method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
        ? { protocolVersion: 1, projection: { v: 2, generation: 1, agentsById: { 'custom-acp': {
          id: 'custom-acp', identity, capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
        } } } }
        : { protocolVersion: 1, results: {
          'cli.custom-acp': { ok: true, data: { installed: false, version: null, latestVersion: null,
            update: { supported: false, command: null }, signIn: { status: 'unknown', loginSupport: 'unsupported' },
            platform: { supported: true }, install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [] } },
          'tool.executionRuns': { ok: true, data: { available: true, features: { detachedScope: true }, backends } },
        } },
    });
    const context = await resolve({ machineId: 'run-machine', directory: '/repo' });
    for (const kind of ['session', 'detached_run'] as const) {
      await expect(context.effects.resolveTargetAvailability({ blockId: 'work', executionTarget: { kind },
        selection: { agentTarget: { kind: 'agent', identity, definitionId: 'selected' } },
      }, { sessionIds: [] })).resolves.toBe(true);
      await expect(context.effects.resolveTargetAvailability({ blockId: 'work', executionTarget: { kind },
        selection: { agentTarget: { kind: 'agent', identity, definitionId: 'deleted' } },
      }, { sessionIds: [] })).resolves.toMatchObject({ reason: 'selection_unavailable' });
    }
  });

  it('admits a native Agent without demanding unavailable ACP authority', async () => {
    const host = sessionAdmissionHost('run-machine', undefined, async () => {
      throw new Error('acp_catalog_unavailable');
    });
    const context = await host({ machineId: 'run-machine', directory: '/repo' });
    await expect(context.effects.resolveTargetAvailability({ blockId: 'native', executionTarget: { kind: 'session' },
      selection: { agentTarget: { kind: 'agent', identity: { pluginId: 'test.agent', localId: 'agent' } } },
    }, { sessionIds: [] })).resolves.toBe(true);
  });

  it.each(['source_retired', 'reader_aborted', 'snapshot_aborted'] as const)
    ('preserves contextual ACP admission failure: %s', async (failure) => {
      const controller = new AbortController();
      const retired = Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
      const aborted = new Error('workflow_catalog_aborted');
      const host = sessionAdmissionHost('run-machine', undefined, async () => {
        if (failure === 'source_retired') throw retired;
        controller.abort(aborted);
        if (failure === 'reader_aborted') throw aborted;
        return { status: 'unavailable', reason: 'cancelled' };
      });
      const context = await host({ machineId: 'run-machine', directory: '/repo', signal: controller.signal,
        roleSelection: { defaultEngine: { agentTargetKey: 'agent:test.agent/agent' } },
      });
      await expect(context.effects.readRoleSelection?.()).rejects.toBe(failure === 'source_retired' ? retired : aborted);
    });

  it('preserves a failed Machine observation at the leaf boundary', async () => {
    const resolve = createWorkflowMaterializationHostV1({
      credentials,
      readRoleSelection: async () => ({}), readLaunchProfile: async () => null, readWorkflowDefinition: async () => null,
      callMachineAction: async () => { throw new Error('machine_offline'); },
    });
    const context = await resolve({ machineId: 'offline-machine', directory: '/repo' });
    await expect(context.effects.resolveTargetAvailability({ blockId: 'work', selection: { agentTarget: { kind: 'agent', identity: { pluginId: 'test.agent', localId: 'agent' } } }, executionTarget: { kind: 'session' } }, { sessionIds: [] })).rejects.toThrow('machine_offline');
  });

  it('freezes the requester Home’s Account Action schema even when the Machine lists it as unavailable', async () => {
    const actionId = 'test.action/actions/check';
    const contract = { inputSchema: { type: 'object', required: ['starterInput'] }, outputSchema: {} };
    const resolve = createWorkflowMaterializationHostV1({
      credentials,
      readRoleSelection: async () => ({}), readLaunchProfile: async () => null, readWorkflowDefinition: async () => null,
      readHostActionContract: async id => id === actionId ? contract : null,
      callMachineAction: async ({ method }) => {
        if (method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
          throw new Error('Account contracts do not use a Machine schema RPC');
        }
        return { protocolVersion: 1, projection: { v: 2, generation: 1, actionsById: {
          'test.action/check': { id: 'test.action/check', pluginId: 'test.action', occurrenceId: 'action-occurrence',
            title: 'Check', scopes: ['agent'], surfaces: ['agent'], execution: { target: 'account',
              account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
            dangerLevel: 'safe', available: false },
        } } };
      },
    });
    const context = await resolve({ machineId: 'shared-machine', directory: '/repo' });
    await expect(context.effects.readActionContract!(actionId)).resolves.toEqual(contract);
  });

  it.each(['schema_rejected', 'schema_malformed', 'core_rejected', 'schema_aborted', 'core_aborted'])
    ('distinguishes a malformed Action contract from failed or cancelled reads: %s', async (failure) => {
      const controller = new AbortController();
      const aborted = new Error('caller_aborted_action_schema_read');
      const actionId = failure.startsWith('core_') ? 'session.inspect' : 'test.action/actions/check';
      const roster = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
        protocolVersion: 1, projection: { v: 2, generation: 1, actionsById: {
          'test.action/check': { id: 'test.action/check', pluginId: 'test.action', occurrenceId: 'action-occurrence',
            title: 'Check', scopes: ['machine'], surfaces: ['cli'], execution: { target: 'daemon' }, dangerLevel: 'safe' },
        } },
      });
      const unavailable = () => {
        if (failure.endsWith('aborted')) { controller.abort(aborted); throw aborted; }
        throw new Error('action_contract_transport_unavailable');
      };
      const resolve = createWorkflowMaterializationHostV1({
        credentials,
        readRoleSelection: async () => ({}), readLaunchProfile: async () => null, readWorkflowDefinition: async () => null,
        readHostActionContract: async () => unavailable(),
        callMachineAction: async ({ method }) => {
          if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return roster;
          if (method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: {} };
          if (method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) {
            return failure === 'schema_malformed' ? { ok: true, inputSchema: 'not_a_schema' } : unavailable();
          }
          throw new Error('unexpected_machine_method');
        },
      });
      const context = await resolve({ machineId: 'run-machine', directory: '/repo', signal: controller.signal });
      const result = context.effects.readActionContract!(actionId);
      if (failure.endsWith('aborted')) await expect(result).rejects.toBe(aborted);
      else if (failure === 'schema_malformed') await expect(result).resolves.toBeNull();
      else await expect(result).rejects.toThrow('action_contract_transport_unavailable');
    });

  it('W3B-02c: reuses warm pushed active settings without HTTP refreshes and forces refresh only for a newer minSettingsVersion', async () => {
    const accountId = 'workflow-settings-warm';
    const scopedCredentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null };
    const { bootstrapAccountSettingsContext } = await import('@/settings/accountSettings/bootstrapAccountSettingsContext');
    const { getActiveAccountSettingsSnapshot } = await import('@/settings/accountSettings/activeAccountSettingsSnapshot');
    let serverVersion = 1;
    let workDepthLimit = 3;
    const settingsReads: string[] = [];
    vi.spyOn(axios, 'get').mockImplementation(async input => {
      const url = new URL(String(input));
      if (url.pathname === '/v2/account/settings') {
        settingsReads.push(url.pathname);
        return { status: 200, data: { version: serverVersion, content: { t: 'plain', v: { workDepthLimit } } } };
      }
      if (url.pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (url.pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'plain', version: 1, settingsVersion: serverVersion, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      if (url.pathname === '/v1/account/entity-rows/prompt-library') return { status: 200, data: { status: 'listed',
        rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1,
          content: { t: 'plain', v: emptyPromptLibraryRecordV1(key, 1) } })) } };
      if (url.pathname === '/v1/account/entity-rows/profiles/transfer') return { status: 200, data: { status: 'absent' } };
      if (url.pathname === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
      throw new Error(`Unexpected HTTP boundary: ${url.pathname}`);
    });
    await bootstrapAccountSettingsContext({ credentials: scopedCredentials, mode: 'blocking', refresh: 'force',
      honorAccountSettingsModeEnv: false });
    expect(getActiveAccountSettingsSnapshot()?.settingsVersion).toBe(1);
    settingsReads.length = 0;

    const resolve = createCredentialedWorkflowMaterializationHostV1({
      credentials: scopedCredentials, accountId,
      serverHttpBaseUrl: 'http://127.0.0.1:41371',
      readWorkflowDefinition: async () => null,
      callMachineAction: async ({ method }) => {
        if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
          return { protocolVersion: 1, projection: { v: 2, generation: 1, agentsById: {} } };
        }
        if (method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: {} };
        throw new Error(`Unexpected machine RPC: ${method}`);
      },
    });

    for (let step = 0; step < 4; step++) {
      const resolved = await resolve({ machineId: 'run-machine', directory: '/repo' });
      expect(resolved.agentStartPolicySnapshot.workDepthLimit).toBe(3);
    }
    expect(settingsReads).toHaveLength(0);

    serverVersion = 2;
    workDepthLimit = 5;
    const upgraded = await (resolve as (target: { machineId: string; directory: string; minSettingsVersion?: number }) => ReturnType<typeof resolve>)({
      machineId: 'run-machine', directory: '/repo', minSettingsVersion: 2,
    });
    expect(upgraded.agentStartPolicySnapshot.workDepthLimit).toBe(5);
    expect(settingsReads).toHaveLength(1);

    const reusedAfter = await resolve({ machineId: 'run-machine', directory: '/repo' });
    expect(reusedAfter.agentStartPolicySnapshot.workDepthLimit).toBe(5);
    expect(settingsReads).toHaveLength(1);
  });
});
