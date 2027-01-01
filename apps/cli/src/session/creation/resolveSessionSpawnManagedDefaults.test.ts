import { AdmittedAgentAccountSettingsV1Schema, readAgentAccountStartSettingsV1 } from '@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1';
import { readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { openSignedStart, reviewPreset, teamWithDefaults } from './teamAsk.testkit';
import { createActionExecutor, DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, type ActionExecutorDeps } from '@happier-dev/protocol';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { CliAccountModeDowngradeUnverifiedError } from '@/api/client/accountModeAdmission';
import { ConnectedServicesDefaultUnavailableError } from '@/session/services/spawnConnectedServicesDefaults';
import axios from 'axios';
import { EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, ExternalActionExecutionAuthorizationV1Schema, projectExternalActionProjectSessionDefaultsAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { prepareApiTokenDeploymentAccountProjection, projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { rebindRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { accountSettingsParse, QualifiedConnectedAccountGroupV4Schema, QualifiedConnectedAccountListResponseV4Schema,
  SessionSpawnNewInputV2Schema, SessionSpawnNewResultV1Schema } from '@happier-dev/protocol';
import type { SessionSpawnNewActionAuthoringInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { deriveSessionCreationTagV1, SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { buildManagedSessionDefaultsContext, ManagedSessionDefaultsV1Schema, projectSessionMessageCollectBirthV1 } from '@happier-dev/protocol/teams/managedDefaults';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { configuration } from '@/configuration';
import type { StoredCredentials } from '@/persistence';
import { ConnectedServiceBindingsV2IngressSchema } from '@happier-dev/protocol/connect/connectedServiceBindings';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { ConnectedPurposeCatalogV1Schema } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import { resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn } from '@/daemon/connectedServices/requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { SpawnDaemonSessionRequest } from '@/rpc/handlers/spawnSessionOptionsContract';
import { ActionExecuteFailureSchema, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createCodexAgentRuntime } from '../../../../../packages/plugins/codex/src/agent/runtime/engine';
import { resolveActionApprovalRouting } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { bindApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { ASK_ME_APPROVAL_PROFILE_ID, buildAskMeApprovalProfileIdV1, parseApprovalProfileIdV1, readSessionApprovalInvolvementV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { projectSessionSpawnStartV1 } from '@happier-dev/protocol/sessions/creation/projectSessionSpawnStartV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { resolveSessionSpawnManagedDefaults } from './resolveSessionSpawnManagedDefaults';
import { resolveForkInheritedOverridesFromMetadata } from '@/session/fork/resolveForkInheritedOverridesFromMetadata';
import { buildTrackedSessionFromMarker } from '@/daemon/sessions/trackedSessionFromMarker';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { keepSessionStartLimits } from '@/api/session/keepSessionStartLimits';
import { buildCommittedLaunchMetadata } from '@/agent/runtime/createSessionMetadata';
import { createSessionOwnerMetadataV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { ApiClient } from '@/api/api';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import { admitMultiProviderPoolLaunchRoute } from './admitMultiProviderPoolLaunchRoute';

const target = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
const targetKey = 'agent:happier.agent.codex/codex';
const purpose = resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn({ agentId: 'codex', contributions: readCurrentContributionRegistry() })?.authorizedPurposes[0];
if (!purpose?.serviceRefs[0]) throw new Error('Expected real Codex purpose');
const service = purpose.serviceRefs[0];
const serviceId = buildQualifiedPluginContributionKey(service);
const requesterPool = { id: 'requester-pool', label: 'Requester private fallback', legs: [
  { group: { service, groupId: 'requester-primary-group' }, fallback: { agentTarget: target, modelId: 'pool-model', effort: { optionId: 'effort', valueId: 'high' } } },
  { group: { service, groupId: 'requester-secondary-group' }, fallback: { agentTarget: target, modelId: 'pool-model', effort: { optionId: 'effort', valueId: 'high' } } },
], models: [] };
const model = (modelId: string) => ({ v: 1 as const, updatedAt: 1, ref: { agentTargetKey: targetKey, providerConnectionId: null, modelId } });
const values = (permissionMode: 'read-only' | 'safe-yolo' | 'yolo', modelId: string) => ManagedSessionDefaultsV1Schema.parse({
  permissionModeByAgentTargetKey: { [targetKey]: permissionMode }, modelByAgentTargetKey: { [targetKey]: model(modelId) },
  connectedServicesByAgentTargetKey: { [targetKey]: [{ purpose: purpose.purpose, service, target: { kind: 'account', account: { service, accountId: modelId.replace('-model', '-account') } }, teamResource: null }] },
});
const team = () => teamWithDefaults({
  managedDefaults: { team: values('safe-yolo', 'team-model'), groups: { group: values('yolo', 'group-model') } },
  homeDefaults: values('read-only', 'home-model'),
});

function buildCommittedApprovalMetadata(options: Parameters<typeof buildCommittedLaunchMetadata>[0]['options']) {
  const { permissionMode, approvalProfileId, approvalProfileTeamOrGroupDerived } = buildCommittedLaunchMetadata({ options });
  return { permissionMode, approvalProfileId, approvalProfileTeamOrGroupDerived };
}

const initialPolicy = configuration.organizationPolicy;
afterEach(() => { Object.defineProperty(configuration, 'organizationPolicy', { value: initialPolicy, configurable: true }); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('Session spawn defaults at admission', () => {
  it.each([
    ['claude', { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }],
    ['cursor', { kind: 'agent', identity: { pluginId: 'happier.agent.cursor', localId: 'cursor' } }],
    ['custom-acp', { kind: 'agent', identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId: 'review-bot' }],
  ] as const)('keeps the admitted level and its mode for %s when the member saved the opposite choice', async (agentId, agentTarget) => {
    const executionTarget = { serverId: 'home', machineId: 'machine' };
    const key = buildBackendTargetKeyV2(agentTarget);
    for (const from of ['New Session', 'a Preset'] as const) {
      const seen = [];
      for (const [picked, saved] of [['ask', 'own'], ['own', 'ask']] as const) {
        const managed = { memberDefaults: { settings: { approvalInvolvement: saved } } };
        const settings = { approvalInvolvement: picked };
        const projected = projectSessionSpawnStartV1({
          creationKey: SessionCreationKeyV1Schema.parse(picked), agentTarget, executionTarget, ...(from === 'New Session' ? { startSettings: settings } : {}),
        }, { routingFor: () => ({ target: agentTarget, key }), managed: {}, ...(from === 'a Preset' ? { documents: { preset: LaunchProfileV2Schema.parse({
          v: SESSION_PRESET_BODY_VERSION, id: 'preset', name: 'Preset', createdAt: 1, updatedAt: 1, settings }) } } : {}) });
        if (!projected.ok) throw new Error(JSON.stringify(projected.refusal));
        const defaults = await resolveSessionSpawnManagedDefaults({
          agentTarget, executionTarget,
          permissionMode: projected.input.permissionMode, approvalProfileId: projected.input.approvalProfileId,
        }, { agentId, accountSettings: null, organizationPolicy: { status: 'absent' }, capturedContext: managed,
          admittedInput: projected.input });
        const metadata = buildCommittedApprovalMetadata({
          permissionMode: defaults.permissionMode, approvalProfileId: defaults.approvalProfileId, startProvenance: projected.provenance,
        });
        seen.push([metadata.permissionMode, metadata.approvalProfileId, readSessionApprovalInvolvementV1(metadata)]);
      }
      expect(seen, from).toEqual([['default', ASK_ME_APPROVAL_PROFILE_ID, 'ask'], ['safe-yolo', null, 'own']]);
    }
  });

  it('writes null for an unchosen approval profile and reads the committed level as important', async () => {
    const executionTarget = { serverId: 'home', machineId: 'machine' };
    const projected = projectSessionSpawnStartV1({ creationKey: SessionCreationKeyV1Schema.parse('default-birth'), agentTarget: target, executionTarget },
      { routingFor: () => ({ target, key: buildBackendTargetKeyV2(target) }), managed: {} });
    if (!projected.ok) throw new Error(JSON.stringify(projected.refusal));
    const defaults = await resolveSessionSpawnManagedDefaults({ agentTarget: target, executionTarget }, {
      agentId: 'codex', accountSettings: null, organizationPolicy: { status: 'absent' },
    });
    const metadata = buildCommittedApprovalMetadata({
      approvalProfileId: defaults.approvalProfileId, startProvenance: projected.provenance,
    });
    expect(metadata.approvalProfileId).toBeNull();
    expect(readSessionApprovalInvolvementV1(metadata)).toBe('imp');
  });

  it('starts exactly as before where nobody chose how much it asks', async () => {
    const executionTarget = { serverId: 'home', machineId: 'machine' };
    const projected = projectSessionSpawnStartV1({ creationKey: SessionCreationKeyV1Schema.parse('nobody-chose'), agentTarget: target, executionTarget, directory: { kind: 'path', path: '/tmp' } },
      { routingFor: () => ({ target, key: targetKey }), managed: {} });
    if (!projected.ok) throw new Error(JSON.stringify(projected.refusal));
    let bytes = '';
    const result = await createActionExecutor({ sessionSpawnNew: async birth => {
      const { context, ...args } = birth;
      const defaults = await resolveSessionSpawnManagedDefaults(birth, { agentId: 'codex', accountSettings: null,
        organizationPolicy: { status: 'absent' }, admittedInput: birth.admittedInput, startContext: context });
      const metadata = buildCommittedLaunchMetadata({ options: { ...defaults,
        sessionMessageCollect: projectSessionMessageCollectBirthV1(defaults.sessionMessageCollect),
        modelSelection: undefined, connectedServices: undefined, permissionMode: defaults.permissionMode, startProvenance: projected.provenance } });
      bytes = JSON.stringify({ input: projected.input, args, metadata });
      return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
    } }).execute('session.spawn_new', projected.input, { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home' });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    // The bytes v0.3 sent and wrote down before anybody could choose a level.
    expect(bytes).toBe(String.raw`{"input":{"creationKey":"nobody-chose","agentTarget":{"kind":"agent","identity":{"pluginId":"happier.agent.codex","localId":"codex"}},"executionTarget":{"serverId":"home","machineId":"machine"},"directory":{"kind":"path","path":"/tmp"},"sessionPlacement":{"kind":"machine","target":{"serverId":"home","machineId":"machine"}}},"args":{"executionTarget":{"serverId":"home","machineId":"machine"},"directory":{"kind":"path","path":"/tmp"},"agentTarget":{"kind":"agent","identity":{"pluginId":"happier.agent.codex","localId":"codex"}},"creationKey":"nobody-chose","sessionPlacement":{"kind":"machine","target":{"serverId":"home","machineId":"machine"}},"sessionCreationTag":"create:v1:Ur6uroNTKo7Hl9bVbtFiY-acPJfo-yAp4O6oOkrtHOE","actionCaller":{"kind":"host"},"callerSurface":"cli","admittedInput":{"executionTarget":{"serverId":"home","machineId":"machine"},"directory":{"kind":"path","path":"/tmp"},"agentTarget":{"kind":"agent","identity":{"pluginId":"happier.agent.codex","localId":"codex"}},"creationKey":"nobody-chose","sessionPlacement":{"kind":"machine","target":{"serverId":"home","machineId":"machine"}}}},"metadata":{"sessionMessageCollect":{"afterMinutes":2},"approvalProfileId":null,"approvalProfileTeamOrGroupDerived":false,"work":{"sessionStartProvenanceV1":{"target":"composer","model":"none","permission":"none","approval":"none","placement":"composer","directory":"composer"},"sessionStartSettingsV1":{"[\"happier.agent.codex\",\"codex\",\"codexReasoningSummaries\"]":{"value":"default","source":"member","agent":{"identity":{"pluginId":"happier.agent.codex","localId":"codex"},"fieldId":"codexReasoningSummaries","decision":{"status":"unavailable","source":"member","lock":null,"groupConflict":false,"failure":{"ok":false,"errorCode":"requester_account_material_unavailable","error":"requester_account_material_unavailable","effectAttempted":false,"details":{"requirement":"requester_account_settings"},"failureCause":{"phase":"requester.settings","errorClass":"Error","errorCode":"requester_account_material_unavailable","nativeErrorReason":"requester_account_settings","httpStatus":null}}}}}},"memoryEnabled":false}}}`);
  });

  it.each([['ask', 'default'], ['imp', 'default'], ['own', 'safe-yolo']] as const)(
    'keeps a stricter choice under a locked organization level %s where the Session opens', async (level, limit) => {
      const executionTarget = { serverId: 'home', machineId: 'machine' };
      const sessionDefaults = { locked: true, values: { settings: { approvalInvolvement: level } } };
      const actionId = 'session.status.set_reason';
      const open = async (chosen: Pick<SessionSpawnNewActionAuthoringInputV2, 'permissionMode' | 'approvalProfileId'>,
        documents?: Parameters<typeof projectSessionSpawnStartV1>[1]['documents']) => {
        const sent = projectSessionSpawnStartV1({ creationKey: SessionCreationKeyV1Schema.parse('limited'), agentTarget: target, executionTarget, ...chosen }, {
          routingFor: () => ({ target, key: targetKey }), documents,
          managed: { policyDefaults: { organization: 'Example', ...sessionDefaults } } });
        if (!sent.ok) throw new Error(JSON.stringify(sent.refusal));
        // The sender may know the policy or not: the computer that opens the Session comes to the same.
        const results = [];
        for (const input of [sent.input, { agentTarget: target, executionTarget, ...chosen }]) {
          const { permissionMode, approvalProfileId, approvalProfileTeamOrGroupDerived } = await resolveSessionSpawnManagedDefaults({
            agentTarget: target, executionTarget, permissionMode: input.permissionMode, approvalProfileId: input.approvalProfileId,
          }, { agentId: 'codex', accountSettings: null, admittedInput: input,
            organizationPolicy: { status: 'loaded', policy: { schemaVersion: 2, organization: 'Example', sessionDefaults } } });
          // The person saved Allowed for this Action.
          const asks = resolveActionApprovalRouting({ actionId, spec: getActionSpec(actionId),
            settings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] } }),
            context: { surface: 'agent', authority: 'account_automation', approvalProfileId, approvalProfileTeamOrGroupDerived,
              ...(approvalProfileId ? { approvalProfile: bindApprovalProfileV1([{ id: 'mine', profile: { id: 'mine', name: 'Mine' } }], approvalProfileId) } : {}) },
          }).required;
          results.push({ permissionMode, profileId: parseApprovalProfileIdV1(approvalProfileId).profileId, ...(level === 'ask' ? { asks } : {}) });
        }
        expect(results[1]).toEqual(results[0]);
        return results[0];
      };
      const asks = level === 'ask' ? { asks: true } : {};
      expect(await open({ permissionMode: 'read-only' })).toEqual({ permissionMode: 'read-only', profileId: null, ...asks });
      expect(await open({ permissionMode: 'plan' })).toEqual({ permissionMode: 'plan', profileId: null, ...asks });
      expect(await open({ approvalProfileId: 'builtin:read_only' })).toEqual({ permissionMode: limit, profileId: 'builtin:read_only', ...asks });
      expect(await open({ approvalProfileId: 'mine' })).toEqual({ permissionMode: limit, profileId: 'mine', ...asks });
      expect(await open({ permissionMode: 'yolo' })).toEqual({ permissionMode: limit, profileId: null, ...asks });
      // A helper that is explicitly Read only, started by a Session that may do more.
      expect(await open({ permissionMode: 'read-only' }, { parent: { agentTarget: target, permissionMode: 'yolo' } }))
        .toEqual({ permissionMode: 'read-only', profileId: null, ...asks });
    });

  it('asks when a locked organization level meets a start that brought a looser one', async () => {
    const defaults = await resolveSessionSpawnManagedDefaults({ agentTarget: target, executionTarget: { serverId: 'home', machineId: 'machine' } }, {
      agentId: 'codex', accountSettings: null, admittedInput: { startSettings: { approvalInvolvement: 'own' } },
      organizationPolicy: { status: 'loaded', policy: { schemaVersion: 2, organization: 'Example',
        sessionDefaults: { locked: true, values: { settings: { approvalInvolvement: 'ask' } } } } },
    });
    expect(defaults).toMatchObject({ approvalProfileId: ASK_ME_APPROVAL_PROFILE_ID, permissionMode: 'default' });
  });

  it.each(['account', 'pool', 'team'] as const)('takes the %s chosen for the place the Agent runs', async kind => {
    const vendor = { pluginId: 'happier.agent.droid', localId: 'factory-cloud' };
    const consumer = { pluginId: vendor.pluginId, localId: 'droid' };
    const read = async (place: 'local' | 'cloud', chosenFor: readonly ('factory-api-key' | 'factory-cloud')[]) => {
      const chosen = chosenFor.map(name => ({ purpose: { consumer, purpose: name }, name }));
      const value = ConnectedPurposeCatalogV1Schema.parse({ v: 1,
        bindings: kind === 'team' ? [] : chosen.map(({ purpose, name }) => ({ purpose, target: kind === 'pool'
          ? { kind: 'group', service: vendor, groupId: name } : { kind: 'account', account: { service: vendor, accountId: name } } })),
        ...(kind === 'team' ? { teamResourceSelections: chosen.map(({ purpose, name }) => ({ purpose, teamId: 'team',
          selection: { source: 'team_resource', resourceId: name, deliveryMode: 'brokered' } })) } : {}),
      });
      const result = await resolveSessionSpawnManagedDefaults({ executionTarget: { serverId: 'home', machineId: 'machine' },
        agentTarget: { kind: 'agent', identity: consumer } }, {
        agentId: 'droid', sessionSource: place, accountSettings: {}, organizationPolicy: { status: 'absent' },
        capturedContext: buildManagedSessionDefaultsContext({}),
        purposeCatalog: { status: 'ready', revision: 1, record: { key: 'purposes', value } },
        resolveTeamCredentialResourceCatalog: async () => ({ serverId: 'home', accountId: 'member', resources: chosen.map(({ name }) => ({
          id: name, teamId: 'team', displayName: { content: { t: 'plain' as const, v: name }, recipientEnvelope: null }, sourceOwnerDisplayName: null,
          resourceRevision: 1, readiness: { kind: 'available' as const }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
          directMaterialState: 'never_delivered' as const, sessionUsePolicy: 'personal_allowed' as const, providerModels: [],
          connectedServiceSelections: [{ source: 'team_resource' as const, resourceId: name, deliveryMode: 'brokered' as const }],
          sourcePresentation: { kind: 'connected_service' as const, service: vendor },
        })) }),
      });
      return result.connectedServices.bindingsByServiceId[buildQualifiedPluginContributionKey(vendor)];
    };
    const binding = (name: string) => kind === 'team' ? { source: 'team_resource', resourceId: name, deliveryMode: 'brokered' }
      : kind === 'pool' ? { source: 'connected', selection: 'group', groupId: name } : { source: 'connected', selection: 'profile', profileId: name };
    const both = ['factory-api-key', 'factory-cloud'] as const;
    expect(await read('cloud', both)).toEqual(binding('factory-cloud'));
    expect(await read('local', both)).toEqual(binding('factory-api-key'));
    expect(await read('cloud', ['factory-api-key'])).toBeUndefined();
    expect(await read('local', ['factory-cloud'])).toBeUndefined();
  });

  it('keeps the saved GitHub CLI purpose beside an exact Team model at Session admission', async () => {
    const modelSelection = { v: 2 as const, updatedAt: 1, ref: {
      source: 'team_resource' as const, agentTargetKey: targetKey, modelId: 'team-model',
      teamId: 'team', resourceId: 'model-resource', expectedResourceRevision: 3, deliveryMode: 'brokered' as const,
    } };
    const github = { pluginId: 'happier.scm.forge.github', localId: 'github-account' };
    const catalog = ConnectedPurposeCatalogV1Schema.parse({ v: 1, bindings: [{
      purpose: { consumer: { pluginId: github.pluginId, localId: 'gh' }, purpose: 'github.cli' },
      target: { kind: 'account', account: { service: github, accountId: 'requester-github' } },
    }] });
    const result = await resolveSessionSpawnManagedDefaults({
      executionTarget: { serverId: 'home', machineId: 'machine' }, agentTarget: target, modelSelection,
    }, {
      agentId: 'codex', accountSettings: {}, organizationPolicy: { status: 'absent' },
      capturedContext: buildManagedSessionDefaultsContext({}),
      readPurposeCatalog: async () => ({ status: 'ready', revision: 1, record: { key: 'purposes', value: catalog } }),
    });
    expect(result.modelSelection).toEqual(modelSelection);
    expect(result.connectedServices.bindingsByServiceId['happier.scm.forge.github/github-account']).toEqual({
      source: 'connected', selection: 'profile', profileId: 'requester-github',
    });
  });

  it.each([
    { locked: false, catalogReason: 'unreachable' }, { locked: true, catalogReason: 'unreachable' },
    { locked: false, catalogReason: 'account-mode-mismatch' }, { locked: true, catalogReason: 'account-mode-mismatch' },
  ] as const)('uses an exact Team model without optional member defaults unless the model is locked ($locked, $catalogReason)', async ({ locked, catalogReason }) => {
    const modelSelection = { v: 2 as const, updatedAt: 1, ref: {
      source: 'team_resource' as const, agentTargetKey: targetKey, modelId: 'team-model',
      teamId: 'team', resourceId: 'model-resource', expectedResourceRevision: 3, deliveryMode: 'brokered' as const,
    } };
    // The purpose read passes an unconfirmed encryption change on as its own refusal.
    const catalogUnavailable = catalogReason === 'account-mode-mismatch' ? new CliAccountModeDowngradeUnverifiedError()
      : new ConnectedServicesDefaultUnavailableError('connected_account_purpose_catalog_unavailable', 'purpose_binding', catalogReason);
    const readPurposeCatalog = vi.fn(async () => { throw catalogUnavailable; });
    const result = resolveSessionSpawnManagedDefaults({
      executionTarget: { serverId: 'home', machineId: 'machine' }, agentTarget: target, modelSelection,
    }, {
      agentId: 'codex', accountSettings: {}, organizationPolicy: locked
        ? { status: 'loaded', policy: { schemaVersion: 2, organization: 'Example', sessionDefaults: {
            locked: true, values: { modelByAgentTargetKey: { [targetKey]: model('organization-model') } },
          } } }
        : { status: 'absent' },
      capturedContext: buildManagedSessionDefaultsContext({}), readPurposeCatalog,
    });
    if (locked) {
      await expect(result).rejects.toBe(catalogUnavailable);
    } else {
      await expect(result).resolves.toMatchObject({ modelSelection, connectedServices: { v: 2, bindingsByServiceId: {} } });
      await expect(result).resolves.toMatchObject({ connectedServicesDefaultWarning: {
        reason: 'connected_account_purpose_catalog_unavailable', catalogReason,
      } });
    }
  });

  it.each(['brokered', 'direct'] as const)('carries the requester’s saved %s service to their Machine on a signed spawn', async deliveryMode => {
    const executionTarget = { serverId: 'home', machineId: 'machine' };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-proof', binding: {
      accountId: 'requester', custodianAccountId: 'requester', authentication: { kind: 'account', tokenEpoch: 0 },
      accountEncryptionMode: 'e2ee', serverIdentityId: 'home', machineId: 'machine', installationId: 'installation',
      actionId: 'session.spawn_new', requestId: 'unscoped-spawn', target: { kind: 'machine', machineId: 'machine' },
      requestEnvelopeDigest: 'a'.repeat(43),
    } });
    const apiKeyPurpose = resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn({
      agentId: 'codex', contributions: readCurrentContributionRegistry(),
    })?.authorizedPurposes.find(declaration => declaration.purpose.purpose === 'openai-api-key');
    if (!apiKeyPurpose?.serviceRefs[0]) throw new Error('Expected the Codex OpenAI API-key purpose');
    const shared = { source: 'team_resource', resourceId: 'resource' } as const;
    const selection = deliveryMode === 'direct'
      ? { ...shared, deliveryMode, disclosedMember: { service: apiKeyPurpose.serviceRefs[0], accountId: 'source' } }
      : { ...shared, deliveryMode };
    const value = ConnectedPurposeCatalogV1Schema.parse({ v: 1, bindings: [],
      teamResourceSelections: [{ purpose: apiKeyPurpose.purpose, teamId: 'saved-team', selection }],
    });
    await expect(resolveSessionSpawnManagedDefaults({ executionTarget, agentTarget: target }, {
      agentId: 'codex', accountSettings: {}, organizationPolicy: { status: 'absent' },
      startContext: { surface: 'api', externalActionExecutionAuthorization: authorization },
      capturedContext: buildManagedSessionDefaultsContext({}),
      purposeCatalog: { status: 'ready', revision: 1, record: { key: 'purposes', value } },
    })).resolves.toMatchObject({ connectedServices: { v: 2,
      bindingsByServiceId: { [buildQualifiedPluginContributionKey(apiKeyPurpose.serviceRefs[0])]: selection },
    } });
  });

  it.each([false, true])('prepares a signed spawn without querying a Team credential default outside its admission (locked=%s)', async locked => {
    const executionTarget = { serverId: 'home', machineId: 'machine' };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-proof', binding: {
      accountId: 'requester', custodianAccountId: 'custodian', authentication: { kind: 'account', tokenEpoch: 0 },
      accountEncryptionMode: 'plain', serverIdentityId: 'home', machineId: 'machine', installationId: 'installation',
      actionId: 'session.spawn_new', requestId: 'unscoped-spawn', target: { kind: 'machine', machineId: 'machine' },
      requestEnvelopeDigest: 'a'.repeat(43),
    } });
    const teamDefault = { purpose: purpose.purpose, service, target: null,
      teamResource: { teamId: 'saved-team', selection: { source: 'team_resource' as const, resourceId: 'resource', deliveryMode: 'brokered' as const } } };
    const homeDefaults = { connectedServicesByAgentTargetKey: { [targetKey]: [teamDefault] } };
    const readCatalog = vi.fn(async () => { throw new Error('The signed request would receive 401 not_authenticated'); });
    const preparation = resolveSessionSpawnManagedDefaults({ executionTarget, agentTarget: target }, {
      agentId: 'codex', accountSettings: {}, organizationPolicy: locked
        ? { status: 'loaded', policy: { schemaVersion: 2, organization: 'Example', sessionDefaults: { locked: true, values: homeDefaults } } }
        : { status: 'absent' },
      startContext: { surface: 'voice', externalActionExecutionAuthorization: authorization },
      readHome: async () => ({ homeDefaults }),
      resolveTeamCredentialResourceCatalog: readCatalog,
    });
    if (locked) {
      await expect(preparation).rejects.toMatchObject({ code: 'resource_unavailable',
        reason: 'connected_services_team_default_requires_current_resource' });
    } else {
      await expect(preparation).resolves.toMatchObject({ connectedServices: { v: 2, bindingsByServiceId: {} } });
      expect((await preparation).teamCredentialBindings).toBeUndefined();
    }
    expect(readCatalog).not.toHaveBeenCalled();
  });

  it.each(['personal', 'team-source', 'explicit'] as const)(
    'uses the %s Project profile over the broader Account default for a fresh Workflow Session', async layer => {
      const executionTarget = { serverId: 'home', machineId: 'machine' };
      const workflowSessionProjectWorkspace = {
        machineId: 'machine', checkoutRootPath: '/run-project', workspaceRefId: 'checkout',
      };
      const ownedProfile = 'builtin:read_only';
      const sourceProfile = 'builtin:external_restricted';
      const explicitProfile = 'builtin:apply-safe';
      const defaultProfile = 'builtin:full-trust';
      const resolved = await resolveSessionSpawnManagedDefaults({
        executionTarget, agentTarget: target,
        ...(layer === 'explicit' ? { projectContext: { projectRef: { serverId: 'home', projectKey: 'other' } } } : {}),
      }, {
        agentId: 'codex', organizationPolicy: { status: 'absent' },
        accountSettings: accountSettingsParse({ actionsSettingsV1: { v: 1, actions: {},
          machineApprovalProfiles: { machine: defaultProfile } } }),
        startContext: { surface: 'api', workflowSessionProjectWorkspace },
        readWorkspaceRefs: async () => [{ id: 'checkout', serverId: 'home', projectKey: 'run-project',
          machineId: 'machine', rootPath: '/run-project', createdAtMs: 1,
          source: { sourceId: 'run-source', revision: 1 } }],
        readPersonalDefaults: async ({ projectKey }) => projectKey === 'other'
          ? { revision: 1, defaults: { approvalProfileId: explicitProfile } }
          : layer === 'personal' ? { revision: 1, defaults: { approvalProfileId: ownedProfile } } : null,
        readSource: async ({ sourceId }) => ({ ok: true, source: { id: sourceId, name: 'Run Project', revision: 1,
          owner: { kind: 'team', teamId: 'team' } }, canManage: false,
          ...(layer !== 'personal' ? { sessionDefaults: { revision: 1, defaults: { approvalProfileId: sourceProfile } } } : {}) }),
        readTeam: async () => team(),
        readHome: async () => ({ homeDefaults: null }),
      });
      expect(resolved.approvalProfileId).toBe(layer === 'explicit' ? explicitProfile
        : layer === 'personal' ? ownedProfile : sourceProfile);
    },
  );

  it.each([undefined, 'custom:team-profile'])('retains inherited approval provenance only for an omitted choice (%s)', async approvalProfileId => {
    const executionTarget = { serverId: 'home', machineId: 'machine' };
    const admittedInput = SessionSpawnNewInputV2Schema.parse({
      executionTarget, directory: { kind: 'path', path: '/tmp' }, agentTarget: target, approvalProfileId,
    });
    const resolverContext = {
      agentId: 'codex', accountSettings: {}, organizationPolicy: { status: 'absent' as const },
      capturedContext: buildManagedSessionDefaultsContext({}), admittedInput,
      startContext: { surface: 'cli' as const, defaultSessionId: 'parent', approvalProfileId: 'custom:team-profile',
        approvalProfileTeamOrGroupDerived: true },
    };
    const resolved = await resolveSessionSpawnManagedDefaults({ executionTarget, agentTarget: target,
      approvalProfileId: 'custom:team-profile' }, resolverContext);
    expect(resolved).toMatchObject({ approvalProfileId: 'custom:team-profile',
      approvalProfileTeamOrGroupDerived: approvalProfileId === undefined });
  });

  it.each(['authored', 'workflow'] as const)('keeps an in-place Session outside controller isolation policy (%s)', async origin => {
    const executionTarget = { serverId: 'home', machineId: 'controller' };
    const sessionPlacement = { kind: 'in_place' as const, workspace: {
      v: 2 as const, kind: 'managed' as const, serverId: 'home', workspaceId: 'project-checkout',
      managedId: 'guest', controller: { machineId: 'controller', installationId: 'installation' }, rootPath: '/guest/project',
    } };
    const sandbox = { provisioner: { pluginId: 'example.sandbox', localId: 'sandbox' }, presetId: 'development-preset' };
    const choice = { kind: 'sandbox' as const, configuredSandboxId: 'development', lifecycle: 'fresh' as const };
    const resolved = await resolveSessionSpawnManagedDefaults({
      executionTarget, agentTarget: target, ...(origin === 'authored' ? { sessionPlacement } : {}),
    }, {
      agentId: 'codex', accountSettings: {}, organizationPolicy: { status: 'absent' },
      openedMachineMetadata: { isolationPolicyV1: {
        configuredSandboxes: { development: sandbox },
        workKinds: { sessions: choice, botsChannels: choice, automationsWorkflows: choice },
      } },
      ...(origin === 'workflow' ? { admittedWorkflowPlacement: sessionPlacement } : {}),
      readTeam: async () => team(), readHome: async () => ({ homeDefaults: null }),
    });
    expect(resolved.resolveIsolation()).toBeNull();
  });

  // Only a person who manages the Machine may take earlier work out of the sandbox its policy names, not their Agent.
  it.each([['manage', 'host', true], ['use', 'host', false], ['manage', 'session', false]] as const)(
    'continues an earlier Session on a Machine someone may %s, asked by a %s caller', async (role, caller, direct) => {
    const configured = { provisioner: { pluginId: 'example.sandbox', localId: 'sandbox' }, presetId: 'development-preset' };
    const choice = { kind: 'sandbox', configuredSandboxId: 'development', lifecycle: 'fresh' } as const;
    const machineAdmission = { actorAccountId: 'member', custodianAccountId: 'owner', machineId: 'machine',
      installationId: 'installation', role, encryptionMode: 'plain' as const };
    const input = { executionTarget: { serverId: 'home', machineId: 'machine' }, agentTarget: target,
      sourceContext: { v: 1 as const, kind: 'session_replay' as const, sourceSessionId: 'earlier', forkPoint: { type: 'latest' as const } } };
    const { resolveIsolation } = await resolveSessionSpawnManagedDefaults(input, {
      agentId: 'codex', accountSettings: {}, organizationPolicy: { status: 'absent' },
      openedMachineMetadata: { isolationPolicyV1: { configuredSandboxes: { development: configured },
        workKinds: { sessions: choice, botsChannels: choice, automationsWorkflows: choice } } },
      startContext: { machineAdmission, actionCaller: caller === 'session' ? { kind: caller, sessionId: 'asking', starterDepth: 0, turnDepth: 0 } : { kind: caller } },
      readTeam: async () => team(), readHome: async () => ({ homeDefaults: null }),
    });
    expect(resolveIsolation()).toEqual(direct ? null : expect.objectContaining({ choice, configuredSandbox: configured }));
  });

  it('uses explicit Session placement without switching to Workflow policy', async () => {
    const configured = { provisioner: { pluginId: 'example.sandbox', localId: 'sandbox' }, presetId: 'development-preset' };
    const input = { executionTarget: { serverId: 'home', machineId: 'machine' }, agentTarget: target,
      sessionPlacement: { kind: 'machine' as const, target: { serverId: 'home', machineId: 'machine' },
        configuredSandbox: { kind: 'sandbox' as const, configuredSandboxId: 'development', lifecycle: 'shared-kept' as const, ...configured } } };
    const resolved = await resolveSessionSpawnManagedDefaults(input, {
      agentId: 'codex', accountSettings: {}, organizationPolicy: { status: 'absent' },
      openedMachineMetadata: { isolationPolicyV1: { configuredSandboxes: { development: configured },
        workKinds: { sessions: { kind: 'directly' }, botsChannels: { kind: 'directly' }, automationsWorkflows: { kind: 'directly' } } } },
      readTeam: async () => team(), readHome: async () => ({ homeDefaults: null }),
    });
    expect(resolved.resolveIsolation()).toMatchObject({ workKind: 'sessions',
      choice: { kind: 'sandbox', configuredSandboxId: 'development', lifecycle: 'shared-kept' } });
  });

  it('uses ordinary Machine sandbox policy for a fresh Cloud environment and retains the profile for an exact Cloud thread', async () => {
    const executionTarget = { serverId: 'home', machineId: 'machine' };
    const provisioner = { pluginId: 'example.sandbox', localId: 'sandbox' };
    const configured = { provisioner, presetId: 'development-preset' };
    const choice = { kind: 'sandbox', configuredSandboxId: 'development', lifecycle: 'shared-kept' } as const;
    const defaults = {
      agentId: 'codex', accountSettings: {}, organizationPolicy: { status: 'absent' as const },
      openedMachineMetadata: { isolationPolicyV1: {
        configuredSandboxes: { development: configured },
        workKinds: { sessions: choice, botsChannels: choice, automationsWorkflows: choice },
      } },
      readTeam: async () => team(), readHome: async () => ({ homeDefaults: null }),
    };
    const request = {
      executionTarget, agentTarget: target,
      sessionPlacement: { kind: 'machine', target: executionTarget, projectFiles: { kind: 'none' } },
      directory: { kind: 'managed' }, initialInput: { text: 'Read the README' },
    };
    const configuration = {
      mode: { value: null, updatedAtMs: 1 }, model: { value: null, updatedAtMs: 1 },
      permissionIntent: { value: null, updatedAtMs: 1 }, options: {},
    };
    const fresh = SessionSpawnNewInputV2Schema.parse({ ...request, configuration: {
      ...configuration, providerEnvironment: { selection: { savedEnvironmentId: 'env' } },
    } });
    const retained = SessionSpawnNewInputV2Schema.parse({ ...request, configuration: {
      ...configuration, providerSessionResume: { kind: 'provider_session.v1', source: 'cloud', providerSessionId: 'thread' },
    } });
    expect((await resolveSessionSpawnManagedDefaults(fresh, defaults)).resolveIsolation())
      .toMatchObject({ workKind: 'sessions', choice, configuredSandbox: configured });
    expect((await resolveSessionSpawnManagedDefaults(retained, defaults)).resolveIsolation()).toBeNull();
  });

  it.each(['configured', 'missing', 'preset-mismatch', 'machine'] as const)(
    'honors an admitted Workflow selection through Machine policy (%s)', async scenario => {
    const configured = { provisioner: { pluginId: 'example.sandbox', localId: 'sandbox' }, presetId: 'development-preset' };
    const resolved = await resolveSessionSpawnManagedDefaults({
      executionTarget: { serverId: 'home', machineId: 'machine' }, agentTarget: target,
    }, {
      agentId: 'codex', accountSettings: {}, organizationPolicy: { status: 'absent' },
      openedMachineMetadata: { isolationPolicyV1: {
        configuredSandboxes: scenario === 'missing' ? {} : { development: configured },
        workKinds: { sessions: { kind: 'directly' }, botsChannels: { kind: 'directly' },
          automationsWorkflows: scenario === 'machine'
            ? { kind: 'sandbox', configuredSandboxId: 'development', lifecycle: 'fresh' } : { kind: 'directly' } },
      } },
      startContext: { authority: 'account_automation', actionCaller: { kind: 'workflowRun', runId: 'run',
        authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } } },
      admittedWorkflowPlacement: { kind: 'machine', target: { serverId: 'home', machineId: 'machine' },
        ...(scenario !== 'machine' ? { configuredSandbox: { kind: 'sandbox' as const, configuredSandboxId: 'development',
          lifecycle: 'shared-kept' as const, ...configured, presetId: scenario === 'preset-mismatch' ? 'other-preset' : configured.presetId } } : {}) },
      readTeam: async () => team(), readHome: async () => ({ homeDefaults: null }),
    });
    if (scenario === 'missing' || scenario === 'preset-mismatch') {
      expect(resolved.resolveIsolation).toThrowError(expect.objectContaining({ errorCode: 'target_unavailable' }));
    } else expect(resolved.resolveIsolation()).toMatchObject({ workKind: 'automationsWorkflows',
      choice: { kind: 'sandbox', configuredSandboxId: 'development', lifecycle: scenario === 'machine' ? 'fresh' : 'shared-kept' },
      configuredSandbox: configured });
  });
  it('preserves explicit native authentication instead of reapplying a saved connected account', async () => {
    const resolved = await resolveSessionSpawnManagedDefaults({ executionTarget: { serverId: 'home', machineId: 'machine' },
      agentTarget: target, connectedServices: null }, {
      agentId: 'codex', organizationPolicy: { status: 'absent' }, accountSettings: accountSettingsParse({
        connectedServicesDefaultAuthByAgentIdV1: { v: 1, bindingsByAgentId: { codex: { v: 2, bindingsByServiceId: {
          [serviceId]: { source: 'connected', profileId: 'saved-account' },
        } } } },
      }), readTeam: async () => team(), readHome: async () => ({ homeDefaults: null }),
    });
    expect(resolved.connectedServices.bindingsByServiceId).not.toHaveProperty(serviceId);
  });
  it('uses the admitted Pool entry for the selected Agent, including an unavailable fallback for a missing entry', async () => {
    const otherAgent = { pluginId: 'happier.agent.claude', localId: 'claude' };
    const decision = AdmittedAgentAccountSettingsV1Schema.parse({ agent: target.identity, v: 1, decisions: { codexReasoningSummaries: {
      value: 'disabled', decision: { status: 'available', source: 'team', lock: null, groupConflict: false },
    } } });
    const other = AdmittedAgentAccountSettingsV1Schema.parse({ agent: otherAgent, v: 1, decisions: {} });
    const readPluginAccountSettings = vi.fn(async () => ({ values: { codexReasoningSummaries: 'enabled' } }));
    const result = async (entries: Record<string, typeof decision | typeof other>, retained = false) => (await resolveSessionSpawnManagedDefaults({
      executionTarget: { serverId: 'home', machineId: 'machine' }, agentTarget: target,
      ...(retained ? { configuration: { providerSessionResume: { kind: 'provider_session.v1', providerSessionId: 'original' },
        mode: { value: null, updatedAtMs: 1 }, model: { value: null, updatedAtMs: 1 },
        permissionIntent: { value: 'default', updatedAtMs: 1 }, options: {} } } : {}),
    }, {
      agentId: 'codex', organizationPolicy: { status: 'absent' }, accountSettings: {},
      readPluginAccountSettings, preparedAgentAccountSettings: entries,
    })).agentAccountSettings;
    const entries = { [buildQualifiedPluginContributionKey(otherAgent)]: other };
    const admitted = { ...entries, [buildQualifiedPluginContributionKey(target.identity)]: decision };
    expect.soft(await result(admitted)).toEqual(decision);
    expect.soft(await result(admitted, true)).toEqual(decision);
    expect.soft(await result(entries, true)).toBeUndefined();
    expect.soft((await result(entries))?.decisions.codexReasoningSummaries).toMatchObject({
      value: 'default', decision: { status: 'unavailable', source: 'member', failure: { errorCode: 'requester_account_material_unavailable' } },
    });
    expect(readPluginAccountSettings).not.toHaveBeenCalled();
  });
  it('admits only the selected Agent’s settings with fixed Team, Preset and explicit Me provenance', async () => {
    const field = 'codexReasoningSummaries';
    const id = 'happier.agent.codex/settings/account/agent-settings/fields/codexReasoningSummaries';
    const failure = { ok: false, effectAttempted: false, errorCode: 'permission_denied', error: 'Team defaults access denied' } as const;
    const readPluginAccountSettings = vi.fn(async (_model: { identity: { pluginId: string } }) => ({ values: { [field]: 'enabled' } }));
    const start = ({
      fixed, preset, unreadable, agent = target.identity,
    }: { fixed?: boolean; preset?: boolean; unreadable?: boolean; agent?: typeof target.identity }) => {
      const currentTeam = team();
      return resolveSessionSpawnManagedDefaults({
        executionTarget: { serverId: 'home', machineId: 'machine' },
        agentTarget: { kind: 'agent', identity: agent }, primaryTeamId: currentTeam.id,
      }, {
        agentId: agent.localId, organizationPolicy: { status: 'absent' }, accountSettings: {},
        readPluginAccountSettings,
        ...(preset ? { nearerSettings: [{ source: 'preset', settings: { [id]: 'default' } }] } : {}),
        readTeam: async () => unreadable ? failure : { ...currentTeam, policy: { ...currentTeam.policy,
          managedDefaults: { ...currentTeam.policy.managedDefaults,
            team: { ...currentTeam.policy.managedDefaults?.team, ...(fixed ? { fixedSettings: { [id]: 'disabled' } } : {}) },
          },
        } },
        readHome: async () => ({ homeDefaults: null }),
      });
    };
    const result = async (choice: Parameters<typeof start>[0]) => (await start(choice)).agentAccountSettings?.decisions[field];

    const fixed = await start({ fixed: true, preset: true });
    expect(fixed.agentAccountSettings?.decisions[field]).toMatchObject({
      decision: { status: 'available', source: 'team', lock: { organization: 'Team' } }, value: 'disabled',
    });
    const ownerMetadata = createSessionOwnerMetadataV1({
      metadata: buildCommittedLaunchMetadata({ options: { agentAccountSettings: fixed.agentAccountSettings } }),
    });
    if (!ownerMetadata.ok) throw new Error(ownerMetadata.unsupportedFields.join(', '));

    const { withAdmittedAgentAccountSettings } = await import('@/plugins/runtime/agentPluginSettings');
    const signal = new AbortController().signal;
    const runtime = createCodexAgentRuntime({ plugin: { id: target.identity.pluginId, version: '0.0.0' },
      agent: { id: target.identity.localId }, signal });
    const open = runtime.sessions?.open;
    if (!open) throw new Error('Codex Session runtime is unavailable');
    const providerArguments: string[][] = [];
    const openAcp = async (_request: unknown, options: { transport: { args: readonly string[] } }) => {
      providerArguments.push([...options.transport.args]);
      return {
        async send() { return { status: 'admitted' as const }; },
        watch() { return { dispose() {} }; },
        async dispose() {},
      };
    };
    const services = createUnavailablePluginServices();
    const accountService = services.settings.forScope({ kind: 'account' });
    const currentAccountRead = vi.fn(async () => 'enabled');
    const liveAccount = { ...accountService, get: currentAccountRead } as typeof accountService;
    const context = (admission: typeof fixed.agentAccountSettings) => ({
      signal,
      protocols: { acp: { open: openAcp } },
      services: { ...services,
        exec: { ...services.exec, readEnvironment: () => ({}) },
        connectedAccounts: { ...services.connectedAccounts, getBinding: async () => null, watch: () => ({ dispose() {} }) },
        settings: { forScope: () => withAdmittedAgentAccountSettings(liveAccount, target.identity, admission) } },
    } as unknown as AgentSessionRuntimeContext);
    const launch = { sessionId: 'codex-session', cwd: '/repo',
      launchEnvironment: { values: { HAPPIER_CODEX_BACKEND_MODE: 'acp' }, unset: [] } };
    const fresh = await open({ ...launch, kind: 'create' }, context(fixed.agentAccountSettings));
    await fresh.dispose();
    const reopened = await open({ ...launch, kind: 'resume', providerSessionId: 'retained-codex-thread' },
      context(readAgentAccountStartSettingsV1(ownerMetadata.ownerMetadata.work)));
    await reopened.dispose();
    expect(providerArguments.map(args => args.filter(arg => arg.startsWith('model_reasoning_summary='))))
      .toEqual([['model_reasoning_summary="none"'], ['model_reasoning_summary="none"']]);
    const fork = resolveForkInheritedOverridesFromMetadata(ownerMetadata.ownerMetadata, readBackendTargetRefV2(target));
    const child = await open({ ...launch, sessionId: 'forked-codex-session', kind: 'create' },
      context(fork.spawn.agentAccountSettings));
    await child.dispose();
    expect.soft(providerArguments.at(-1)?.filter(arg => arg.startsWith('model_reasoning_summary=')))
      .toEqual(['model_reasoning_summary="none"']);
    const claudeTarget = readBackendTargetRefV2({ kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } });
    expect.soft(resolveForkInheritedOverridesFromMetadata(ownerMetadata.ownerMetadata, claudeTarget).spawn.agentAccountSettings)
      .toBeUndefined();

    const sessionKeyMetadata = keepSessionStartLimits(ownerMetadata.ownerMetadata, { work: undefined });
    const tracked = buildTrackedSessionFromMarker({ startedByFallback: 'reattached', reattachedFromDiskMarker: true,
      marker: { trackingKey: legacyPidSessionTrackingKey(123), pid: 123, happySessionId: launch.sessionId,
        happyHomeDir: '/tmp/happier', createdAt: 1, updatedAt: 1, metadata: sessionKeyMetadata } });
    const afterRestart = await open({ ...launch, kind: 'resume', providerSessionId: 'reattached-codex-thread' },
      context(tracked.agentAccountSettings));
    await afterRestart.dispose();
    expect.soft(providerArguments.at(-1)?.filter(arg => arg.startsWith('model_reasoning_summary=')))
      .toEqual(['model_reasoning_summary="none"']);
    expect(currentAccountRead).not.toHaveBeenCalled();
    expect(await result({ preset: true })).toMatchObject({
      decision: { status: 'available', source: 'preset' }, value: 'default',
    });
    expect(await result({})).toMatchObject({
      decision: { status: 'available', source: 'member' }, value: 'enabled',
    });
    expect(await result({ unreadable: true, preset: true })).toMatchObject({
      decision: { status: 'unavailable', source: 'team', failure }, value: 'default',
    });
    expect(await result({ agent: { pluginId: 'happier.agent.claude', localId: 'claude' } })).toBeUndefined();
    expect(readPluginAccountSettings.mock.calls.map(([model]) => model.identity.pluginId)).toEqual([target.identity.pluginId]);
  });

  it('keeps the typed Team failure without choosing the Account quiet value at Session birth', async () => {
    const failure = { ok: false, effectAttempted: false, errorCode: 'permission_denied', error: 'Team defaults access denied' } as const;
    const rawAccountSettings = { coordinationHelperQuietReport: { afterMinutes: 5 } };
    const resolved = await resolveSessionSpawnManagedDefaults({
      executionTarget: { serverId: 'home', machineId: 'machine' }, agentTarget: target, primaryTeamId: 'team',
    }, {
      agentId: 'codex', organizationPolicy: { status: 'absent' },
      accountSettings: accountSettingsParse(rawAccountSettings), rawAccountSettings,
      readTeam: async () => failure, readHome: async () => ({ homeDefaults: null }),
    });
    expect(resolved.quietReport).toMatchObject({ status: 'unavailable', source: 'team', failure });
    expect(resolved.unavailableDefaults).toContainEqual(failure);
  });

  it('uses only an authorized value when the requester Account settings are withheld', async () => {
    const field = 'codexReasoningSummaries';
    const id = 'happier.agent.codex/settings/account/agent-settings/fields/codexReasoningSummaries';
    const requesterTeam = team();
    const start = async (preset?: 'disabled') => (await resolveSessionSpawnManagedDefaults({
      executionTarget: { serverId: 'home', machineId: 'borrowed-machine' }, agentTarget: target, primaryTeamId: requesterTeam.id,
    }, {
      agentId: 'codex', organizationPolicy: { status: 'absent' }, accountSettings: null,
      ...(preset ? { nearerSettings: [{ source: 'preset', settings: { [id]: preset } }] } : {}),
      readTeam: async () => requesterTeam, readHome: async () => ({ homeDefaults: null }),
    })).agentAccountSettings?.decisions[field];

    expect(await start('disabled')).toMatchObject({ decision: { status: 'available', source: 'preset' }, value: 'disabled' });
    expect(await start()).toMatchObject({ decision: { status: 'unavailable', source: 'member', failure: {
      errorCode: 'requester_account_material_unavailable', details: { requirement: 'requester_account_settings' },
    } }, value: 'default' });
  });

  it('uses the admitted settings published while a cold purpose is loaded', async () => {
    let settings = accountSettingsParse({});
    const resolved = await resolveSessionSpawnManagedDefaults({ executionTarget: { serverId: 'home', machineId: 'machine' },
      agentTarget: target }, {
      agentId: 'codex', organizationPolicy: { status: 'absent' },
      get accountSettings() { return settings; },
      readPurposeCatalog: async () => {
        settings = accountSettingsParse({ sessionDefaultPermissionModeByTargetKey: { [targetKey]: 'read-only' } });
        return { status: 'ready', revision: 1, record: { key: 'purposes', value: { v: 1, bindings: [] } } };
      },
      readTeam: async () => team(), readHome: async () => ({ homeDefaults: null }),
    });
    expect(resolved.permissionMode).toBe('read-only');
  });
  it.each([
    { caller: { kind: 'host' } as const, workKind: 'sessions', id: 'session' },
    { caller: { kind: 'workflowRun', runId: 'run', authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } } as const, workKind: 'automationsWorkflows', id: 'workflow' },
    { caller: { kind: 'plugin', pluginId: 'example.channels' } as const, workKind: 'botsChannels', id: 'bot', attestedContext: { externalPrincipalId: 'sender', sourceMessageId: 'message' } },
    // An audience /new carries no single-sender attestation; its unattended ingress origin still decides.
    { caller: { kind: 'plugin', pluginId: 'example.channels', originSurface: 'background' } as const, workKind: 'botsChannels', id: 'bot' },
    { caller: { kind: 'plugin', pluginId: 'example.triage', originSurface: 'ui' } as const, workKind: 'sessions', id: 'session' },
  ])('enforces the $workKind placement from admitted origin before caller-selected placement', async ({ caller, workKind, id, attestedContext }) => {
    const resolved = await resolveSessionSpawnManagedDefaults({ executionTarget: { serverId: 'home', machineId: 'machine' },
      agentTarget: target, ...(attestedContext ? { attestedContext } : {}) }, {
      agentId: 'codex', accountSettings: accountSettingsParse({}), organizationPolicy: { status: 'absent' },
      openedMachineMetadata: { isolationPolicyV1: {
        configuredSandboxes: Object.fromEntries(['session', 'bot', 'workflow'].map(key => [key, {
          provisioner: { pluginId: 'example.sandbox', localId: 'sandbox' }, presetId: `preset-${key}`,
        }])), workKinds: {
          sessions: { kind: 'sandbox', configuredSandboxId: 'session', lifecycle: 'fresh' },
          botsChannels: { kind: 'sandbox', configuredSandboxId: 'bot', lifecycle: 'shared-kept' },
          automationsWorkflows: { kind: 'sandbox', configuredSandboxId: 'workflow', lifecycle: 'fresh' },
        },
      } }, startContext: { actionCaller: caller, authority: 'account_automation' },
      readTeam: async () => team(), readHome: async () => ({ homeDefaults: null }),
    });
    expect(resolved.resolveIsolation()).toMatchObject({ workKind, choice: { kind: 'sandbox', configuredSandboxId: id },
      configuredSandbox: { presetId: `preset-${id}` } });
  });
  it.each(['malformed', 'unattested-bot', 'noninteractive-override', 'use-override', 'interactive-manage-override'] as const)(
    'admits only a verified interactive Manage override ($0)', async scenario => {
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-proof', binding: {
        accountId: 'requester', custodianAccountId: 'custodian', authentication: { kind: 'account', tokenEpoch: 0 },
        accountEncryptionMode: 'plain', serverIdentityId: 'home', machineId: 'machine', installationId: 'installation',
        admittedMachineRole: scenario === 'use-override' ? 'use' : 'manage', actionId: 'session.spawn_new', requestId: 'policy-start',
        target: { kind: 'machine', machineId: 'machine' }, requestEnvelopeDigest: 'a'.repeat(43),
      } });
      const promise = resolveSessionSpawnManagedDefaults({ executionTarget: { serverId: 'home', machineId: 'machine' }, agentTarget: target,
        ...(scenario === 'unattested-bot' ? { identity: { bot: { kind: 'bot' as const } } } : {}),
        ...(scenario.endsWith('override') ? { isolationOverride: 'directly' as const } : {}) }, {
        agentId: 'codex', accountSettings: {}, organizationPolicy: { status: 'absent' },
        openedMachineMetadata: { isolationPolicyV1: scenario === 'malformed' ? { agentNativeSandboxEnabled: 'yes' } : {
          configuredSandboxes: { sandbox: { provisioner: { pluginId: 'example.sandbox', localId: 'sandbox' }, presetId: 'preset' } },
          workKinds: { sessions: { kind: 'sandbox', configuredSandboxId: 'sandbox', lifecycle: 'fresh' }, botsChannels: { kind: 'directly' },
            automationsWorkflows: { kind: 'directly' } },
        } }, startContext: { surface: 'ui', authority: scenario === 'noninteractive-override' ? 'account_automation' : 'present_user',
          actionCaller: { kind: 'host' }, externalActionExecutionAuthorization: authorization,
          presentUserApproval: { actionId: 'session.spawn_new', requestId: 'policy-start', inputDigest: 'a'.repeat(43), decidedAtMs: 1 } },
        readTeam: async () => team(), readHome: async () => ({ homeDefaults: null }),
      });
      if (scenario === 'interactive-manage-override') {
        expect((await promise).resolveIsolation()?.choice).toEqual({ kind: 'directly' });
      } else await expect(promise.then(value => value.resolveIsolation())).rejects.toMatchObject({ errorCode: scenario === 'noninteractive-override' ? 'present_user_required' : scenario.endsWith('override') ? 'permission_denied' : 'target_unavailable' });
    });
  it.each([
    { explicit: undefined, available: true, resume: false, expected: 'off' },
    { explicit: 'on' as const, available: true, resume: false, expected: 'on' },
    { explicit: undefined, available: false, resume: false, expected: undefined },
    { explicit: undefined, available: true, resume: true, expected: undefined },
    { explicit: 'on' as const, available: true, resume: true, expected: 'on' },
  ])('keeps sandbox intent separate from permission defaults (available=$available, resume=$resume, explicit=$explicit)', async ({ explicit, available, resume, expected }) => {
    const resolved = await resolveSessionSpawnManagedDefaults({ executionTarget: { serverId: 'home', machineId: 'machine' },
      agentTarget: target, permissionMode: 'read-only', ...(explicit || resume ? { configuration: {
        ...(explicit ? { nativeSandbox: explicit } : {}),
        ...(resume ? { providerSessionResume: { kind: 'provider_session.v1' as const, providerSessionId: 'retained-native-session' } } : {}),
        mode: { value: null, updatedAtMs: 1 }, model: { value: null, updatedAtMs: 1 },
        permissionIntent: { value: null, updatedAtMs: 1 }, options: {},
      } } : {}) }, {
      agentId: 'codex', accountSettings: accountSettingsParse({}), organizationPolicy: { status: 'absent' },
      machineIsolation: { environment: 'managed-guest', provisionerId: 'example.machine/guest' },
      sandboxTypeSupportsNativeSandbox: true,
      nativeSandboxAvailable: available, readTeam: async () => team(), readHome: async () => ({ homeDefaults: null }),
    });
    expect(resolved.nativeSandbox).toBe(expected);
    expect(resolved.permissionMode).toBe('read-only');
  });
  it.each(['home', 'team'] as const)('retains authored choices and notes unreadable optional %s defaults', async scope => {
    const details = { requiredFact: 'governance_access', remedy: 'request_access' };
    const failureCause = projectActionFailureCauseV1({ name: 'Error', code: 'permission_denied', status: 403 },
      scope === 'home' ? 'home.governance.get' : 'teams.get');
    const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'permission_denied',
      error: 'Governance access refused', details, failureCause, effectAttempted: false });
    const refuse = async () => failure;
    const resolved = await resolveSessionSpawnManagedDefaults({ executionTarget: { serverId: 'home', machineId: 'machine' },
      agentTarget: target, approvalProfileId: 'explicit-profile', permissionMode: 'read-only',
      modelSelection: model('explicit-model'), ...(scope === 'team' ? { primaryTeamId: 'team' } : {}) }, {
      agentId: 'codex', accountSettings: accountSettingsParse({}), organizationPolicy: initialPolicy,
      readTeam: refuse, readHome: refuse,
    });
    expect(resolved).toMatchObject({ permissionMode: 'read-only', modelSelection: model('explicit-model'),
      approvalProfileId: 'explicit-profile', unavailableDefaults: [failure, ...(scope === 'team' ? [failure] : [])] });
  });

  it.each([
    { name: 'agent Session launch pins the requester pool and admits its first route', surface: 'mcp' as const, layer: 'multi-pool', permission: 'read-only', modelId: 'pool-model' },
    { name: 'agent Session launch passes an exhausted first group and pins the admitted second group', surface: 'mcp' as const, layer: 'multi-pool-next-leg', permission: 'read-only', modelId: 'pool-model' },
    { name: 'agent Session launch refuses a sibling Account pool before birth', surface: 'mcp' as const, layer: 'multi-pool-forbidden', permission: 'read-only', modelId: 'pool-model' },
    { name: 'signed helper keeps Claude and read-only', surface: 'agent' as const, layer: 'helper', permission: 'read-only', modelId: '' },
    { name: 'signed helper keeps Claude and read-only on approval replay', surface: 'agent' as const, layer: 'helper-replay', permission: 'read-only', modelId: '' },
    { name: 'signed Crew row takes the new Team profile for an empty lead', surface: 'cli' as const, layer: 'crew-empty', permission: 'read-only', modelId: '' },
    { name: 'signed Crew row keeps Ask me on top of the lead profile', surface: 'cli' as const, layer: 'crew-ask', permission: 'read-only', modelId: '' },
    { name: 'signed Crew row keeps the existing lead profile', surface: 'cli' as const, layer: 'crew-profile', permission: 'read-only', modelId: '' },
    { name: 'cross-Account signed spawn uses only acting Account settings and credentials', surface: 'mcp' as const, layer: 'requester', permission: 'read-only', modelId: 'member-model' },
    { name: 'admitted requester retains private For me above public defaults', surface: 'mcp' as const, layer: 'requester-project', permission: 'safe-yolo', modelId: 'personal-project-model' },
    { name: 'in-place signed spawn opens the accepted guest root', surface: 'mcp' as const, layer: 'in-place', permission: 'read-only', modelId: 'member-model' },
    { name: 'in-place PAT spawn opens the accepted guest root', surface: 'api' as const, layer: 'in-place-pat', permission: 'read-only', modelId: 'member-model' },
    { name: 'in-place signed spawn refuses a changed guest root', surface: 'mcp' as const, layer: 'in-place-changed', permission: 'read-only', modelId: 'member-model' },
    { name: 'unadmitted cross-Account request refuses', surface: 'mcp' as const, layer: 'unadmitted', permission: 'read-only', modelId: 'member-model' },
    { name: 'retired requester snapshot refuses', surface: 'mcp' as const, layer: 'retired', permission: 'read-only', modelId: 'member-model' },
    { name: 'MCP Team defaults', surface: 'mcp' as const, layer: 'team', permission: 'safe-yolo', modelId: 'team-model' },
    { name: 'attached native recovery retains approval provenance and authored facets without Account defaults', surface: 'mcp' as const, layer: 'recovery', permission: 'read-only', modelId: 'retained-model' },
    { name: 'saved member defaults', surface: 'mcp' as const, layer: 'member', permission: 'read-only', modelId: 'member-model' },
    { name: 'CLI creation preparation reaches saved member defaults', surface: 'cli' as const, layer: 'member', permission: 'read-only', modelId: 'member-model' },
    { name: 'cold CLI preparation shares one Account settings read with admission', surface: 'cli' as const, layer: 'member', cold: true, permission: 'read-only', modelId: 'member-model' },
    { name: 'cold explicit authentication does not request saved purposes', surface: 'mcp' as const, layer: 'explicit-source', cold: true, permission: 'safe-yolo', modelId: 'team-model' },
    { name: 'cold direct admission establishes the Account settings read baseline', surface: 'mcp' as const, layer: 'member', cold: true, permission: 'read-only', modelId: 'member-model' },
    { name: 'CLI Team Project defaults precede general member defaults', surface: 'cli' as const, layer: 'member', project: true, permission: 'safe-yolo', modelId: 'project-model' },
    { name: 'Machine approval profile is captured at Session birth', surface: 'cli' as const, layer: 'approval-machine', permission: 'safe-yolo', modelId: 'team-model' },
    { name: 'explicit null clears the Machine approval profile at Session birth', surface: 'cli' as const, layer: 'approval-null', permission: 'safe-yolo', modelId: 'team-model' },
    { name: 'Team approval profile is captured with derived provenance at Session birth', surface: 'cli' as const, layer: 'approval-team', permission: 'safe-yolo', modelId: 'team-model' },
    { name: 'Voice spawn binding reaches saved member model and service defaults', surface: 'voice' as const, layer: 'member', permission: 'read-only', modelId: 'member-model' },
    { name: 'explicit OpenAI source excludes the saved Codex pool', surface: 'mcp' as const, layer: 'explicit-source', permission: 'safe-yolo', modelId: 'team-model' },
    { name: 'no explicit source retains the saved Codex pool', surface: 'mcp' as const, layer: 'pool-default', permission: 'safe-yolo', modelId: 'team-model' },
    { name: 'explicit Automatic', surface: 'mcp' as const, layer: 'automatic', permission: 'safe-yolo', modelId: 'team-model' },
    { name: 'V2 native Team model', surface: 'mcp' as const, layer: 'v2', permission: 'safe-yolo', modelId: 'team-model' },
    { name: 'V2 Team resource model', surface: 'mcp' as const, layer: 'team-resource', permission: 'safe-yolo', modelId: 'team-model' },
    { name: 'Group defaults', surface: 'mcp' as const, layer: 'group', permission: 'yolo', modelId: 'group-model' },
    { name: 'locked file policy', surface: 'mcp' as const, layer: 'policy', permission: 'yolo', modelId: 'policy-model' },
    { name: 'conflicting locked placement', surface: 'mcp' as const, layer: 'placement', permission: 'yolo', modelId: 'policy-model' },
    { name: 'Home without Team', surface: 'mcp' as const, layer: 'home', permission: 'read-only', modelId: 'home-model' },
    { name: 'isolated Machine sandbox default preserves Team approvals', surface: 'mcp' as const, layer: 'isolated', permission: 'safe-yolo', modelId: 'team-model' },
    { name: 'isolated Machine refuses unavailable explicit native sandbox', surface: 'mcp' as const, layer: 'isolated-explicit', permission: 'safe-yolo', modelId: 'team-model' },
    { name: 'isolated Machine refuses malformed native sandbox policy', surface: 'mcp' as const, layer: 'isolated-invalid-policy', permission: 'safe-yolo', modelId: 'team-model' },
  ])('$name', async testCase => {
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.signature`;
    const inPlace = testCase.layer.startsWith('in-place');
    const pat = testCase.layer === 'in-place-pat';
    let projectReads = 0;
    const isMultiPool = testCase.layer.startsWith('multi-pool');
    const helper = testCase.layer.startsWith('helper');
    const crew = testCase.layer.startsWith('crew-');
    const crossAccount = helper || crew || inPlace || isMultiPool || ['requester', 'requester-project', 'unadmitted', 'retired'].includes(testCase.layer);
    const custodianToken = `e30.${Buffer.from(JSON.stringify({ sub: 'custodian' })).toString('base64url')}.signature`;
    const reads: string[] = [];
    let settingsReads = 0;
    let purposeReads = 0;
    const launched: SpawnDaemonSessionRequest[] = [];
    const groupsRead: string[] = [];
    let launchPool: SpawnSessionOptions['multiProviderPoolLaunchAdmission'];
    const preparedDirectories: unknown[] = [];
    const workspace = { v: 2 as const, kind: 'managed' as const, serverId: 'home',
      workspaceId: 'accepted-folder', managedId: 'attached-workspace',
      controller: { machineId: 'machine', installationId: 'installation' }, rootPath: '/only-in-guest/work' };

    const settings = accountSettingsParse({ memoryUpkeepInNewBots: false,
      ...(helper ? { defaultMultiProviderPoolIdV1: requesterPool.id } : {}),
      ...(helper || isMultiPool ? { multiProviderPoolsV1: [requesterPool] } : {}),
      ...(testCase.layer === 'approval-machine' || testCase.layer === 'approval-null'
        ? { actionsSettingsV1: { v: 1, actions: {}, machineApprovalProfiles: { machine: 'custom:machine-profile' } } } : {}),
      ...(testCase.layer === 'member' || testCase.layer === 'policy' || crossAccount ? {
        sessionDefaultPermissionModeByTargetKey: { [targetKey]: 'read-only' },
        providerDefaultModelSelectionsByAgentTargetKeyV1: { [targetKey]: model('member-model') },
        connectedServicesDefaultAuthByAgentIdV1: { v: 1, bindingsByAgentId: { codex: { v: 2, bindingsByServiceId: { [serviceId]: { source: 'connected', profileId: 'member-account' } } } } },
      } : {}),
    });
    Object.defineProperty(configuration, 'organizationPolicy', { configurable: true, value: testCase.layer === 'policy' || testCase.layer === 'placement' ? {
      status: 'loaded', policy: { schemaVersion: 2, organization: 'Example', sessionDefaults: { values: { ...values('yolo', 'policy-model'),
        placement: { kind: 'machine', target: { serverId: 'home', machineId: testCase.layer === 'placement' ? 'different-machine' : 'machine' } } }, locked: true } },
    } : { status: 'absent' } });
    // HTTP and the native launch are real system boundaries; all Action,
    // precedence, correspondence, Team parsing and launch preparation stay real.
    vi.spyOn(axios, 'request').mockImplementation(async config => {
      const path = new URL(String(config.url)).pathname;
      reads.push(path);
      if (('project' in testCase || helper) && path === '/v1/projects/sources/selected') return { status: 200, data: { ok: true,
        source: { id: 'selected', name: 'Shared', revision: 1, owner: { kind: 'team', teamId: 'team' },
          audience: [], createdByAccountId: 'owner' }, canManage: false,
        sessionDefaults: { revision: 1, defaults: { ...values('safe-yolo', 'project-model'), ...(helper ? { defaultAgentTarget: target } : {}) } },
      } };
      if (crossAccount) {
        const headers = config.headers;
        expect(Object.keys(headers ?? {}).map(name => name.toLowerCase())).not.toContain('authorization');
        expect(verifyExternalActionMachineRequestV1({ authorizationToken: 'admitted-root-proof',
          effectActionId: path === '/v1/teams/get' ? 'teams.get' : 'home.governance.get',
          target: { kind: 'machine', machineId: 'machine' }, installationId: 'installation',
          requestId: `defaults-${testCase.layer}`, method: String(config.method).toUpperCase(), path, body: config.data,
          publicKey: installationKeyPairFixture(new Uint8Array(32).fill(7)).publicKey,
          signature: String(headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]) })).toBe(true);
      }
      if (path === '/v1/teams/get') {
        const projection = { ...team(), viewerJoinedAt: 1700000000000, hasSetup: true };
        if (crew) projection.policy.managedDefaults!.team.approvalProfileId = 'team-policy';
        if (testCase.layer === 'approval-team') projection.policy.managedDefaults!.team.approvalProfileId = 'custom:team-profile';
        if (testCase.layer === 'group') projection.managedDefaultsGroupIds = ['group'];
        if (testCase.layer === 'v2' || testCase.layer === 'team-resource') projection.policy.managedDefaults!.team.modelByAgentTargetKey = {
          [targetKey]: testCase.layer === 'v2' ? { v: 2, updatedAt: 1, ref: { source: 'native', agentTargetKey: targetKey, modelId: 'team-model' } }
            : { v: 2, updatedAt: 1, ref: { source: 'team_resource', resourceId: 'model-resource', teamId: 'team', expectedResourceRevision: 3,
              deliveryMode: 'brokered', agentTargetKey: targetKey, modelId: 'team-model' } },
        };
        return { status: 200, data: projection };
      }
      if (path === '/v1/home/governance/get') return { status: 200, data: { homeDefaults: values('read-only', 'home-model') } };
      throw new Error(`Unexpected Home Action read: ${path}`);
    });
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      if ('cold' in testCase && String(url).endsWith('/v2/account/settings')) {
        settingsReads++;
        return { status: 200, data: { version: 1, content: { t: 'plain', v: settings } } };
      }
      if ('cold' in testCase && String(url).endsWith('/v1/account/entity-rows/connected-accounts/purposes')) {
        purposeReads++;
        return { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: {
          key: 'purposes', value: ConnectedPurposeCatalogV1Schema.parse({ v: 1, bindings: [
            { purpose: purpose.purpose, target: { kind: 'account', account: { service, accountId: 'member-account' } } },
          ] }),
        } } } };
      }
      if ((helper || crew || inPlace || testCase.layer === 'requester-project') && String(url).endsWith('/v1/account/encryption')) {
        expect(config?.headers?.Authorization).toBe(`Bearer ${token}`);
        return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      }
      if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if ((helper || crew) && String(url).includes('profile')) return { status: 404, data: {} };
      if ((helper || crew) && String(url).endsWith('/v2/sessions/parent-session')) return { status: 200, data: {
        session: createSessionRecordFixture({ id: 'parent-session', active: true, machineId: 'machine',
          encryptionMode: 'plain', dataEncryptionKey: null, metadata: JSON.stringify({ path: '/tmp', machineId: 'machine' }) }),
      } };
      throw new Error(`Unexpected Home read: ${url}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
      if ((helper || crew) && String(url).includes('profile')) return { status: 404, data: {} };
      if (inPlace && String(url).endsWith('/v1/account/project-rows/read')) {
        const key = { kind: 'workspace-ref' as const, serverId: 'home', id: workspace.workspaceId };
        expect(body).toEqual({ key });
        projectReads++;
        if (pat) {
          expect(config?.headers?.Authorization).toBeUndefined();
          expect(verifyExternalActionMachineRequestV1({ authorizationToken: 'admitted-root-proof',
            effectActionId: 'session.spawn_new', target: { kind: 'machine', machineId: 'machine' },
            installationId: 'installation', requestId: 'defaults-in-place-pat', method: 'POST',
            path: '/v1/account/project-rows/read', body,
            publicKey: installationKeyPairFixture(new Uint8Array(32).fill(7)).publicKey,
            signature: String(config?.headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]) })).toBe(true);
        } else {
          expect(config?.headers?.Authorization).toBe(`Bearer ${token}`);
        }
        const cipher = createProjectAccountRowCipherV1({ mode: 'plain', material: null, randomBytes: n => new Uint8Array(n) });
        return { status: 200, data: { status: 'present', row: { key, revision: 1, content: cipher.seal({ key, value: {
          v: 2, kind: 'managed', id: workspace.workspaceId, serverId: workspace.serverId,
          managedId: workspace.managedId, controller: workspace.controller, rootPath: workspace.rootPath, createdAtMs: 1,
        } }) } } };
      }

      if (testCase.layer === 'requester-project' && String(url).endsWith('/v1/account/project-rows/read')) {
        const key = { kind: 'project-session-defaults' as const, serverId: 'home', projectKey: 'personal-project' };
        expect(body).toEqual({ key });
        expect(config?.headers?.Authorization).toBe(`Bearer ${token}`);
        const cipher = createProjectAccountRowCipherV1({ mode: 'plain', material: null, randomBytes: n => new Uint8Array(n) });
        return { status: 200, data: { status: 'present', row: { key, revision: 1, content: cipher.seal({ key, value: {
          permissionModeByAgentTargetKey: { [targetKey]: 'safe-yolo' }, modelByAgentTargetKey: { [targetKey]: model('personal-project-model') },
        } }) } } };
      }
      if (String(url).endsWith('/v2/sessions/lookup-by-tags')) return { status: 200, data: { sessions: [] } };
      throw new Error(`Unexpected Home write: ${url}`);
    });
    const invokeNative = async (method: string): Promise<unknown> => {
        if (method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT || method === RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE) return { ok: true, directory: '/tmp', directoryKind: 'path', directoryCreationRequired: false, checkout: null };
        if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return { protocolVersion: 1, projection: { v: 2, generation: 1,
          familiesById: {}, agentsById: { codex: { id: 'codex', title: 'Codex', capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } } } } };
        if (method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: { 'cli.codex': { ok: true, checkedAt: 1, data: {
          installed: true, version: '1.0', latestVersion: null, update: { supported: false, command: null }, signIn: { status: 'signedIn', loginSupport: 'unsupported' },
          platform: { supported: true }, install: { available: false, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [] } } } };
        throw new Error(`Unexpected native read: ${method}`);
    };
    vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async request => invokeNative(request.method));
    vi.spyOn(machineRpc, 'callMachineRpc').mockImplementation(async request => invokeNative(request.method));
    const credentials: StoredCredentials = { token, encryption: null, credentialProvenance: 'stored_session' };
    const params = { credentials, token, sessionId: '', mode: 'plain', ctx: null,
      serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://home.test',
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: settings }),
      savedSecretOperationContext: createInvocationSavedSecretOperationContextV1({ credentials: { token, encryption: null, credentialProvenance: 'stored_session' },
        ...(testCase.layer === 'recovery' ? { readSourceSnapshot: () => null } : {}),
        serverHttpBaseUrl: 'https://home.test', isCurrent: async () => true,
        snapshot: { settings, settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], source: 'network',
          scopeKey: resolveAccountSettingsScopeKey({ token: token }),
          connectedPurposeCatalog: { status: 'ready', revision: 1, record: { key: 'purposes',
            value: ConnectedPurposeCatalogV1Schema.parse({ v: 1, bindings: testCase.layer === 'explicit-source' || testCase.layer === 'pool-default'
              ? [{ purpose: purpose.purpose, target: { kind: 'group', service, groupId: 'saved-codex-pool' } }]
              : testCase.layer === 'member' || testCase.layer === 'policy' || crossAccount
              ? [{ purpose: purpose.purpose, target: { kind: 'account', account: { service, accountId: 'member-account' } } }] : [] }) } } } }),
      sessionSpawnDirectTargetTransport: { machineId: 'machine',
        admitMultiProviderPoolLaunchRoute: async candidate => {
          expect(candidate.requesterAccountId).toBe('requester');
          return await admitMultiProviderPoolLaunchRoute(candidate, {
            credentials,
            // Only account-mode observation is reached at this API boundary.
            api: { getAccountEncryptionMode: async () => 'plain' } as unknown as ApiClient,
            nowMs: () => 1_000,
            qualifiedConnectedAccountApi: {
              readGroup: async ({ service, groupId }) => {
                groupsRead.push(groupId);
                const exhausted = testCase.layer === 'multi-pool-next-leg' && groupId === requesterPool.legs[0]!.group.groupId;
                return QualifiedConnectedAccountGroupV4Schema.parse({ v: 1, ref: { service, groupId }, incarnation: 'birth-group',
                  displayName: 'Requester group', policy: { autoSwitch: true }, activeConnectedAccountId: 'requester-profile',
                  generation: 7, runtimeStateRevision: 0, state: {}, createdAt: 1, updatedAt: 1,
                  members: [{ v: 1, connectedAccountId: 'requester-profile', priority: 0, enabled: true, createdAt: 1, updatedAt: 1,
                    state: exhausted ? { modelUnavailableUntilMsByModelId: { 'pool-model': 50_000 } } : {} }],
                });
              },
              listAccounts: async ({ service }) => QualifiedConnectedAccountListResponseV4Schema.parse({ service, accounts: [{
                ref: { service, accountId: 'requester-profile' }, status: 'connected', authenticationModeId: 'oauth',
                revisionSemantics: 'revisioned', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
                configurationReady: true, configurationRevision: null, scopes: [],
              }] }),
            },
          });
        },
        readMachineMetadataSnapshot: () => ({ status: 'ready', metadataVersion: 1,
        metadata: testCase.layer.startsWith('isolated') ? { isolationV1: { environment: 'managed-guest', provisionerId: 'example.machine/guest' },
          ...(testCase.layer === 'isolated-invalid-policy' ? { isolationPolicyV1: { agentNativeSandboxEnabled: 'yes' } } : {}) } : {} }),
        prepare: async request => {
          preparedDirectories.push(request.directory);
          return { ok: true, directory: '/tmp', directoryKind: 'path', directoryCreationRequired: false, checkout: null };
        },
        spawnedSession: { spawn: async (request, options) => {
          launched.push(request);
          launchPool = options?.multiProviderPoolLaunchAdmission;
          return { type: 'success', sessionId: 'created',
          sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } }; },
        resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }) } },
      machineActionDirectTargetTransport: { machineId: 'machine', invoke: invokeNative },
    } satisfies Parameters<typeof createCliActionDeps>[0];
    // Only the Team's Project can name a default Agent. Team-wide defaults can name its permission and profile.
    const startTeam = { primaryTeamId: 'team',
      ...(helper ? { projectContext: { sourceRef: { serverId: 'home', sourceId: 'selected' } } } : {}) };
    let externalAuthorization;
    if (pat) {
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-root-proof', binding: {
        accountId: 'requester', custodianAccountId: 'requester', principalId: 'requester',
        credentialId: '11111111-1111-4111-8111-111111111111', grant: API_TOKEN_FULL_GRANT_V1,
        accountEncryptionMode: 'plain', serverIdentityId: 'home', machineId: 'machine', installationId: 'installation',
        admittedMachineRole: 'manage', actionId: 'session.spawn_new', requestId: 'defaults-in-place-pat',
        target: { kind: 'machine', machineId: 'machine' }, requestEnvelopeDigest: 'a'.repeat(43),
      } });
      const projected = await projectExternalActionRequesterHttpAuthorization({
        authorization, serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://home.test',
        target: authorization.binding.target, installationId: 'installation',
        privateKey: installationKeyPairFixture(new Uint8Array(32).fill(7)).secretKey, rootAdmitted: true,
      });
      if (!projected) throw new Error('Expected requester HTTP projection');
      externalAuthorization = { ...projected };
      Object.defineProperties(externalAuthorization, Object.getOwnPropertyDescriptors(projected));
      const projection = await prepareApiTokenDeploymentAccountProjection(externalAuthorization);
      if (!projection) throw new Error('Expected PAT Account projection');
      onTestFinished(projection.dispose);
    } else if (crossAccount) {
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-root-proof', binding: {
        accountId: 'requester', custodianAccountId: 'custodian', authentication: { kind: 'account', tokenEpoch: 0 },
        accountEncryptionMode: 'plain', serverIdentityId: 'home', machineId: 'machine', installationId: 'installation',
        admittedMachineRole: 'manage', actionId: 'session.spawn_new', requestId: `defaults-${testCase.layer}`,
        ...(helper || crew ? { projectSessionDefaultsAdmission: projectExternalActionProjectSessionDefaultsAdmissionV1('session.spawn_new', startTeam) } : {}),
        target: { kind: 'machine', machineId: 'machine' }, requestEnvelopeDigest: 'a'.repeat(43),
      } });
      const projected = await projectRequesterAccountActionAuthorization({ authorization, serverIdentityId: 'home', bootstrap: {
        credentials: { token, encryption: null }, serverHttpBaseUrl: 'https://home.test', isCurrent: async () => true,
        attribution: { serverId: 'home', accountId: 'requester', machineId: 'machine', installationId: 'installation' },
      } });
      if (!projected) throw new Error('Expected requester projection');
      const snapshot = params.savedSecretOperationContext.readSnapshot();
      if (!snapshot) throw new Error('Expected captured settings');
      const requesterOperation = createInvocationSavedSecretOperationContextV1({ credentials: { token, encryption: null },
        snapshot, serverHttpBaseUrl: 'https://home.test', isCurrent: async () => true,
        ...(testCase.layer === 'retired' ? { readSourceSnapshot: () => null } : {}),
      });
      // Model the already-admitted host-local custody boundary. The production
      // projection and custody selector remain real; no wire input can set it.
      externalAuthorization = testCase.layer === 'unadmitted' ? projected : rebindRequesterAccountActionContext(projected, projected, {
        credentials: { token, encryption: null }, savedSecretOperationContext: requesterOperation,
        accountSettingsContext: { ...snapshot, whenRefreshed: null }, accountEncryptionCurrentness: { mode: 'plain', version: 1,
          signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 },
        authorization: projected, serverHttpBaseUrl: 'https://home.test', resolveEncryption: async () => null,
        isCurrent: async () => true, refreshAccountSettings: async () => true,
        subscribeEnvironmentAccess: () => () => undefined, retain: () => async () => undefined, dispose: async () => undefined,
      });
      params.credentials = { token: custodianToken, encryption: null };
      params.token = custodianToken;
      params.actionsSettingsProvider = createActionSettingsProvider({ accountSettings: accountSettingsParse({
        ...(isMultiPool ? { multiProviderPoolsV1: [{ ...requesterPool, id: 'custodian-pool', label: 'Custodian pool' }] } : {}),
        sessionDefaultPermissionModeByTargetKey: { [targetKey]: 'yolo' },
        providerDefaultModelSelectionsByAgentTargetKeyV1: { [targetKey]: model('custodian-model') },
      }) });
      // A distinct daemon snapshot makes accidental fallback observable.
      params.savedSecretOperationContext = createInvocationSavedSecretOperationContextV1({ credentials: params.credentials,
        snapshot: { ...snapshot, scopeKey: resolveAccountSettingsScopeKey({ token: custodianToken }),
          settings: params.actionsSettingsProvider.getAccountSettings()! }, serverHttpBaseUrl: 'https://home.test', isCurrent: async () => true });
    }
    const invocationParams = 'cold' in testCase ? { ...params, savedSecretOperationContext: undefined,
      isCredentialCurrent: async () => true } : params;
    const deps = createCliActionDeps({ ...invocationParams, externalActionMachineInstallationId: 'installation',
      externalActionMachineRequestPrivateKey: installationKeyPairFixture(new Uint8Array(32).fill(7)).secretKey });
    const executor = createCliActionExecutor(invocationParams);
    const input = SessionSpawnNewInputV2Schema.parse({ creationKey: `defaults-${testCase.layer}`,
      executionTarget: { serverId: 'home', machineId: 'machine' }, directory: { kind: 'path', path: '/tmp' }, agentTarget: target,
      ...(isMultiPool ? { multiProviderPoolId: testCase.layer === 'multi-pool-forbidden' ? 'custodian-pool' : requesterPool.id } : {}),
      ...(inPlace ? { sessionPlacement: { kind: 'in_place', workspace: testCase.layer === 'in-place-changed'
        ? { ...workspace, rootPath: '/only-in-guest/other-checkout' } : workspace } } : {}),
      ...(testCase.layer === 'approval-null' ? { approvalProfileId: null } : {}),
      ...(testCase.layer === 'requester-project' ? { projectContext: { projectRef: { serverId: 'home', projectKey: 'personal-project' } } } : {}),
      ...('project' in testCase ? { projectContext: { sourceRef: { serverId: 'home', sourceId: 'selected' } } } : {}),
      ...(testCase.layer === 'home' || pat ? {} : { primaryTeamId: 'team' }),
      ...(testCase.layer === 'recovery' ? { permissionMode: 'read-only', modelSelection: model('retained-model'),
        configuration: { providerSessionResume: { kind: 'provider_session.v1', providerSessionId: 'existing-provider-session' },
          mode: { value: null, updatedAtMs: 1 }, model: { value: null, updatedAtMs: 1, selectionSource: 'inherited' },
          permissionIntent: { value: null, updatedAtMs: 1 }, options: {} } } : {}),
      ...(testCase.layer === 'automatic' ? { configuration: { mode: { value: null, updatedAtMs: 1 },
        model: { value: null, updatedAtMs: 1, selectionSource: 'explicit' },
        permissionIntent: { value: null, updatedAtMs: 1 }, options: {} } } : {}),
      ...(testCase.layer === 'isolated-explicit' ? { configuration: { nativeSandbox: 'on',
        mode: { value: null, updatedAtMs: 1 }, model: { value: null, updatedAtMs: 1, selectionSource: 'inherited' },
        permissionIntent: { value: null, updatedAtMs: 1 }, options: {} } } : {}),
      ...(testCase.layer === 'policy' ? { permissionMode: 'safe-yolo', modelSelection: model('explicit-model') } : {}),
      connectedServices: { v: 2, bindingsByServiceId: testCase.layer === 'explicit-source'
        ? { 'happier.voice.openai/openai': { source: 'connected', selection: 'profile', profileId: 'own-openai' } }
        : testCase.layer === 'policy' ? { [serviceId]: { source: 'connected', profileId: 'explicit-account' } } : {} }, memoryEnabled: false });
    if (helper || crew) {
      if (!externalAuthorization) throw new Error('Missing signed requester');
      const authorization = externalAuthorization;
      const claude = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
      let saved: Awaited<ReturnType<NonNullable<ActionExecutorDeps['approvalsGet']>>> = null;
      const replay = testCase.layer === 'helper-replay';
      const leadProfile = testCase.layer === 'crew-profile' ? 'lead-profile'
        : testCase.layer === 'crew-ask' ? buildAskMeApprovalProfileIdV1('lead-profile') : null;
      let openedStart: { defaults?: unknown; profile?: string | null } | undefined;
      const caller = { kind: 'session', sessionId: 'parent-session', starterDepth: 0, turnDepth: 0 } as const;
      const agentStartContext = { caller, callerPermissionCeiling: 'read-only', roles: {}, ledSubtreeSessionIds: [], workDepthLimit: 4,
        baseline: { machineId: 'machine', directory: '/tmp', configuration: { agentTarget: target } } } as const;
      const sender = createActionExecutor({
        resolveAgentStartContext: async () => agentStartContext,
        readSessionStartAgentRouting: key => [target, claude].map(target => ({ key: buildBackendTargetKeyV2(target), target })).find(row => row.key === key),
        readPersonSessionCrewStart: async sessionId => ({
          roles: { v: 1, overrides: {}, sessionRoles: {}, notes: '', crew: { source: { kind: 'session_edit', sessionId }, rows: [
            { rowId: 'review', label: 'Review', as: 'session', job: 'Read the diff', setup: { kind: 'preset', presetId: 'my-review', presetName: 'Review' } },
          ] } }, parent: { agentTarget: target, approvalProfileId: leadProfile, approvalProfileTeamOrGroupDerived: Boolean(leadProfile) },
        }),
        profileActionExecute: reviewPreset(buildBackendTargetKeyV2(claude), testCase.layer === 'crew-ask' ? undefined : 'imp'),
        approvalsCreate: async ({ request }) => { saved = request; return { artifactId: 'review' }; },
        sessionSendMessage: async args => ({ status: 'accepted', localId: args.localId }),
        approvalsGet: async () => saved,
        approvalsUpdate: async ({ request }) => { saved = request; return { ok: true }; },
        isApprovalExecutionOriginCurrent: async () => true,
        sessionSpawnNew: async birth => {
          const { caller, ...context } = openSignedStart(birth.context, authorization, token);
          openedStart = { defaults: context.sessionCreationDefaults, profile: birth.approvalProfileId };
          return deps.sessionSpawnNew!({ ...birth, context: { ...context, actionCaller: caller, serverId: 'home',
            actionRequestId: authorization.binding.requestId, externalActionExecutionAuthorization: authorization,
            externalActionTarget: authorization.binding.target } });
        },
      });
      const result = await sender.execute('session.spawn_new', {
        creationKey: input.creationKey, executionTarget: input.executionTarget, directory: input.directory,
        permissionMode: 'read-only', ...startTeam,
        ...(crew ? { crewRowId: 'review', manager: { sessionId: caller.sessionId } } : { profileId: 'my-review' }),
      }, crew ? { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home' } : {
        surface: 'agent', authority: 'account_automation', serverId: 'home', runtimeAccountId: 'requester',
        defaultSessionId: caller.sessionId, actionCaller: caller, callerPermissionMode: 'read-only',
        agentStartContext,
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' },
        sessionInputSource: { sourceSessionId: caller.sessionId, sourceTurnId: 'turn', via: 'action' },
        sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        ...(replay ? { approvalRequired: true as const } : {}), actionsSettings: normalizeActionsSettingsV1(replay ? undefined : { v: 1, approvalWaivedSurfaces: { 'session.spawn_new': ['agent'] } }),
      });
      if (replay) expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
      const settled = replay ? await sender.execute('approval.request.decide', { artifactId: 'review', decision: 'approve' },
        { surface: 'cli', authority: 'present_user', serverId: 'home', runtimeAccountId: 'requester' }) : result;
      expect(openedStart, JSON.stringify(settled)).toBeDefined();
      expect(reads).toContain('/v1/teams/get');
      if (helper) {
        expect(reads).toContain('/v1/projects/sources/selected');
        expect(openedStart?.defaults).toBeUndefined();
      }
      if (crew && !leadProfile) expect(openedStart?.profile).toBeUndefined();
      expect(launched, JSON.stringify(settled)).toHaveLength(1);
      expect(launched[0]).toMatchObject({ permissionMode: 'read-only',
        sessionCreationCorrespondence: { recipe: { agentTarget: claude } },
        ...(crew ? { approvalProfileId: leadProfile ?? 'team-policy', approvalProfileTeamOrGroupDerived: true } : {}) });
      expect(launchPool).toBeUndefined();
      return;
    }
    // Voice preserves the authoring input for ordinary creation preparation.
    // Leave model/services unset: supplying them here would hide a defaults bypass.
    // Keep the UI module in its owning compiler program, as other cross-app
    // compositions do; Vitest still loads its real implementation.
    const voiceBinderSource = '../../../../ui/sources/voice/tools/actionImpl/bindSessionSpawnInput';
    const voiceBinder = testCase.surface === 'voice' ? await vi.importActual<{
      bindVoiceSessionSpawnInput(input: unknown):
        { ok: true; input: SessionSpawnNewActionAuthoringInputV2 } | ActionExecuteFailure;
    }>(voiceBinderSource) : null;
    const voiceInput = voiceBinder
      ? voiceBinder.bindVoiceSessionSpawnInput(input)
      : null;
    if (voiceInput && !voiceInput.ok) throw new Error(voiceInput.errorCode);
    const spawn = testCase.layer.startsWith('approval-') || testCase.surface === 'cli' && testCase.layer === 'member'
      ? executor.execute('session.spawn_new', input, { surface: testCase.surface, authority: 'present_user',
        serverId: 'home', actionRequestId: `defaults-${testCase.layer}`, bypassApprovals: true })
      : testCase.surface === 'voice' && voiceInput?.ok
      ? executor.execute('session.spawn_new', voiceInput.input, { surface: 'voice', authority: 'present_user',
        serverId: 'home', actionRequestId: 'voice-member-defaults', bypassApprovals: true })
      : deps.sessionSpawnNew!({ ...input, creationKey: input.creationKey,
      ...(testCase.layer === 'recovery' ? { admittedInput: input, approvalProfileId: 'custom:team-profile' } : {}),
      invokeAgentReadinessAction: (actionId, request) => executor.execute(actionId, request, { surface: 'cli',
        authority: 'present_user', serverId: 'home', bypassApprovals: true }), actionCaller: isMultiPool
          ? { kind: 'session', sessionId: 'parent-session', starterDepth: 0, turnDepth: 0 } : { kind: 'host' }, callerSurface: testCase.surface,
      sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: input.creationKey! }),
      context: { surface: testCase.surface, authority: 'present_user', actionCaller: isMultiPool
        ? { kind: 'session', sessionId: 'parent-session', starterDepth: 0, turnDepth: 0 } : { kind: 'host' },
        serverId: 'home', actionRequestId: `defaults-${testCase.layer}`, bypassApprovals: true,
        ...(testCase.layer === 'recovery' ? { defaultSessionId: 'parent', approvalProfileId: 'custom:team-profile',
          approvalProfileTeamOrGroupDerived: true } : {}),
        ...(externalAuthorization ? { externalActionExecutionAuthorization: externalAuthorization } : {}),
        ...(externalAuthorization && testCase.layer !== 'unadmitted'
          ? { externalActionTarget: { kind: 'machine' as const, machineId: 'machine' } } : {}) } });
    if (testCase.layer === 'unadmitted') {
      await expect(spawn).rejects.toMatchObject({ details: { authorizationRefusalReason: 'target_missing' } });
      expect(launched).toEqual([]);
      expect(reads).toEqual([]);
      return;
    }
    if (testCase.layer === 'isolated-invalid-policy') {
      await expect(spawn).rejects.toMatchObject({ errorCode: 'target_unavailable',
        details: { reason: 'machine_isolation_policy_unreadable' } });
      expect(launched).toEqual([]);
      return;
    }
    const result = await spawn;
    if ('cold' in testCase) expect(purposeReads).toBe(testCase.layer === 'explicit-source' ? 0 : 1);
    if (testCase.layer === 'multi-pool-forbidden') {
      expect(result).toMatchObject({ type: 'error', code: 'target_unavailable',
        failureCause: { errorCode: 'multi_provider_pool_unavailable' } });
      expect(launched).toHaveLength(0);
      expect(groupsRead).toEqual([]);
      return;
    }
    if (isMultiPool) {
      expect(launched, JSON.stringify(result)).toHaveLength(1);
      const request = launched[0]!;
      const activeLegIndex = testCase.layer === 'multi-pool-next-leg' ? 1 : 0;
      const groupId = requesterPool.legs[activeLegIndex]!.group.groupId;
      expect(groupsRead).toEqual(requesterPool.legs.slice(0, activeLegIndex + 1).map(leg => leg.group.groupId));
      expect(request).toMatchObject({ modelSelection: { ref: { modelId: 'pool-model' } },
        connectedServices: { v: 2, bindingsByServiceId: { [serviceId]: { source: 'connected', selection: 'group', groupId } } },
        sessionConfigOptionOverrides: { overrides: { effort: { value: 'high' } } } });
      expect(request).not.toHaveProperty('multiProviderPoolLaunchAdmission');
      const metadata = buildCommittedLaunchMetadata({ options: { ...request, multiProviderPoolLaunchAdmission: launchPool } });
      expect(createSessionOwnerMetadataV1({ metadata })).toMatchObject({ ok: true,
        ownerMetadata: { connectedServices: { multiProviderPoolPinV1: { v: 1, pool: requesterPool, activeLegIndex } } } });
      expect(JSON.stringify(projectSessionSharedMetadataV1({ metadata }))).not.toContain(requesterPool.label);
      return;
    }
    if (testCase.layer === 'in-place-changed') {
      expect(result).toMatchObject({ type: 'error', code: 'target_unavailable' });
      expect(launched).toEqual([]);
      expect(preparedDirectories).toEqual([]);
      return;
    }
    if (testCase.layer === 'in-place' || pat) {
      expect(launched, JSON.stringify(result)).toHaveLength(1);
      expect(preparedDirectories).toEqual([{ kind: 'managed' }]);
      expect(launched[0]).toMatchObject({
        managedTargetPlacement: { managedId: workspace.managedId, workspaceRoot: workspace.rootPath },
      });
      expect(launched[0]).not.toHaveProperty('projectFiles');
      expect(projectReads).toBe(1);
      return;
    }
    if (testCase.layer === 'isolated-explicit') {
      expect(SessionSpawnNewResultV1Schema.parse(result)).toMatchObject({ type: 'error', code: 'target_unavailable', retryable: false,
        failureCause: { nativeErrorReason: 'not_available_in_sandbox_type' } });
      expect(launched).toEqual([]);
      return;
    }
    if (testCase.layer === 'placement' || testCase.layer === 'retired') {
      expect(result).toMatchObject({ type: 'error', code: 'permission_denied' });
      expect(launched).toHaveLength(0);
      if (crossAccount) expect(reads).toEqual([]);
      return;
    }
    expect(launched, JSON.stringify(result)).toHaveLength(1);
    expect(launched[0]).toMatchObject({ permissionMode: testCase.permission,
      ...(testCase.layer === 'team-resource' || testCase.layer === 'automatic' || testCase.layer === 'v2' ? {} : { modelSelection: model(testCase.modelId) }),
    });
    // A current destination row can satisfy demand without re-reading Account settings.
    if ('cold' in testCase) expect(settingsReads).toBe(1);
    if ('project' in testCase) {
      expect(reads.filter(path => path.startsWith('/v1/projects/sources')))
        .toEqual(['/v1/projects/sources/selected']);
    }
    expect(launched[0]).not.toHaveProperty('accountSettingsContext');
    if (testCase.layer === 'recovery') {
      expect(launched[0]).toMatchObject({ approvalProfileId: 'custom:team-profile', approvalProfileTeamOrGroupDerived: true,
        sessionCreationCorrespondence: { recipe: { approvalProfileId: 'custom:team-profile', approvalProfileTeamOrGroupDerived: true } } });
      expect(reads).toEqual([]);
      return;
    }
    if (testCase.layer.startsWith('approval-')) {
      const approvalProfileId = testCase.layer === 'approval-null' ? null
        : testCase.layer === 'approval-team' ? 'custom:team-profile' : 'custom:machine-profile';
      const approvalProfileTeamOrGroupDerived = testCase.layer === 'approval-team';
      expect(launched[0]).toMatchObject({ approvalProfileId, approvalProfileTeamOrGroupDerived,
        sessionCreationCorrespondence: { recipe: { approvalProfileId, approvalProfileTeamOrGroupDerived } } });
    }
    if (testCase.layer.startsWith('isolated')) {
      const nativeSandbox = testCase.layer === 'isolated' ? 'off' : 'on';
      expect(launched[0]).toMatchObject({ nativeSandbox, sessionCreationCorrespondence: { recipe: { configuration: { nativeSandbox } } } });
    }
    const expectedBindings = testCase.layer === 'explicit-source'
      ? { 'happier.voice.openai/openai': { source: 'connected', selection: 'profile', profileId: 'own-openai' } }
      : testCase.layer === 'pool-default'
        ? { [serviceId]: { source: 'connected', selection: 'group', groupId: 'saved-codex-pool' } }
        : { [serviceId]: { source: 'connected', profileId: testCase.layer === 'requester-project'
          ? 'member-account' : testCase.modelId.replace('-model', '-account') } };
    if (testCase.layer === 'explicit-source' || testCase.layer === 'pool-default') {
      const services = ConnectedServiceBindingsV2IngressSchema.parse(launched[0]?.connectedServices);
      const connectedBindings = Object.fromEntries(Object.entries(services.bindingsByServiceId)
        .filter(([, binding]) => binding.source !== 'native'));
      expect(connectedBindings).toEqual(expectedBindings);
    } else {
      expect(launched[0]?.connectedServices).toMatchObject({ v: 2, bindingsByServiceId: expectedBindings });
    }
    if (testCase.layer === 'automatic') expect(launched[0]?.modelSelection).toBeUndefined();
    if (testCase.layer === 'v2') expect(launched[0]?.modelSelection).toEqual({ v: 2, updatedAt: 1,
      ref: { source: 'native', agentTargetKey: targetKey, modelId: 'team-model' } });
    if (testCase.layer === 'team-resource') {
      expect(launched[0]?.modelSelection).toEqual({ v: 2, updatedAt: 1, ref: { source: 'team_resource',
        resourceId: 'model-resource', teamId: 'team', expectedResourceRevision: 3, deliveryMode: 'brokered',
        agentTargetKey: targetKey, modelId: 'team-model' } });
      expect(launched[0]?.teamCredentialBindings).toEqual([expect.objectContaining({ slot: { kind: 'provider_model' },
        resourceId: 'model-resource', expectedResourceRevision: 3, providerModelSelection: { agentTargetKey: targetKey, modelId: 'team-model' } })]);
    }
    const governanceReads = reads.filter(path => path === '/v1/teams/get' || path === '/v1/home/governance/get');
    expect(governanceReads).toEqual([testCase.layer === 'home' ? '/v1/home/governance/get' : '/v1/teams/get']);
  });
});
