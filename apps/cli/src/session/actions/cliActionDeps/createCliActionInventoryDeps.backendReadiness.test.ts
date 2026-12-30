import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { AgentsBackendsListOutputSchema } from '@happier-dev/protocol/actions/agentBackendInventory';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { projectPrivateLabelForRecipientV1, sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { TeamCredentialResourceReadInputV1Schema, teamCredentialDisplayNamePrivateLabelBindingV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';

import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn } from '@/daemon/connectedServices/requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { createAdmittedRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createRequesterHopAccount } from '@/testkit/auth/requesterHop';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createCapabilitiesService } from '@/capabilities/service';
import { createAcpAgentInventoryCapability } from '@/capabilities/registry/machineAgentsInventory';
import type { CapabilitiesDetectRequest } from '@/capabilities/types';
import { readAgentPurposeDefaults } from '@/session/services/spawnConnectedServicesDefaults';
import { createCliActionDeps } from '../createCliActionDeps';

vi.mock('@/api/session/sockets', async importOriginal => ({
  ...await importOriginal<typeof import('@/api/session/sockets')>(),
  createUserScopedSocketConnection: () => {
    const socket = createApiSessionSocketStub();
    return { socket, transport: createSocketTransportAdapter(socket) };
  },
}));

const actionId = 'agents.backends.list';
const machineId = 'shared-machine';
const installationId = 'installation';
const serverId = 'home';
const serverHttpBaseUrl = 'https://requester-inventory.example.test';
const target = { kind: 'machine', machineId } as const;
const actionRequestId = 'backend-inventory';
const caller = { kind: 'session', sessionId: 'requester-session', starterDepth: 0, turnDepth: 0 } as const;
const currentness = { mode: 'plain', version: 1, settingsVersion: 7,
  signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
  recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } as const;

afterEach(() => {
  vi.restoreAllMocks();
  resetActiveAccountSettingsSnapshotForTests();
});

describe('agents.backends.list Team defaults on a shared Machine', () => {
  it.each([
    { accountId: 'requester', availability: 'ready', readiness: 'ready', enabled: true },
    { accountId: 'requester', availability: 'missing', readiness: 'unknown', enabled: true },
    { accountId: 'requester', availability: 'unavailable', readiness: 'unknown', enabled: true },
    { accountId: 'owner', availability: 'ready', readiness: 'ready', enabled: false },
    { accountId: 'owner', availability: 'offline', readiness: undefined, enabled: false },
    { accountId: 'requester', availability: 'shared', readiness: 'ready', enabled: true },
    { accountId: 'requester', availability: 'mixed', readiness: 'unknown', enabled: true },
    { accountId: 'requester', availability: 'withheld', readiness: 'unknown', enabled: true },
  ])('uses the $accountId catalogue for a $availability default', async ({ accountId, availability, readiness, enabled }) => {
    const owner = createRequesterHopAccount({ accountId: 'owner', encryption: null }).credentials;
    const requester = createRequesterHopAccount({ accountId: 'requester', encryption: null }).credentials;
    const registry = readCurrentContributionRegistry();
    const scope = resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn({ agentId: 'codex', contributions: registry })
      ?.authorizedPurposes.find(entry => entry.serviceRefs[0]?.localId === 'openai-codex');
    const identity = registry.agentDefinitionsById.get('codex')?.identity;
    const service = scope?.serviceRefs[0];
    if (!scope || !service || !identity) throw new Error('Missing bundled Codex test inputs');
    const targetKey = buildBackendTargetKeyV2({ kind: 'agent', identity });
    const checkBatch = availability === 'shared' || availability === 'mixed';
    const agents = [{ agentId: 'codex', identity, purpose: scope.purpose, service }];
    if (checkBatch) {
      for (const [agentId, definition] of registry.agentDefinitionsById) {
        if (agentId === 'codex' || agents.length === 5) continue;
        const [purpose] = readAgentPurposeDefaults({ agentId, purposeDemand: 'agent' });
        if (definition.identity && purpose?.service) agents.push({ agentId, identity: definition.identity, purpose: purpose.purpose, service: purpose.service });
      }
      expect(agents).toHaveLength(5);
    }
    const teamFor = (recipient: string, agentId: string) => availability === 'mixed' && agentId === 'codex'
      ? 'unavailable-team' : `${recipient}-team`;
    const settings = (credentials: typeof owner, rawSettings: Record<string, unknown>) => ({
      source: 'network' as const, scopeKey: resolveAccountSettingsScopeKey(credentials),
      settings: accountSettingsParse(rawSettings), rawSettings, settingsVersion: 7, loadedAtMs: 1, settingsSecretsReadKeys: [],
    });
    const ownerSettings = settings(owner, { backendEnabledByTargetKey: { [targetKey]: false } });
    setActiveAccountSettingsSnapshot(ownerSettings);
    const isCurrent = async () => true;
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'requester-admission', binding: {
      accountId: 'requester', custodianAccountId: 'owner', accountEncryptionMode: 'plain', serverIdentityId: serverId,
      authentication: { kind: 'terminal', tokenEpoch: 1 }, actionId, requestId: actionRequestId,
      machineId, installationId, admittedMachineRole: 'use', target, requestEnvelopeDigest: 'a'.repeat(43),
      sessionActionOrigin: { v: 1, sourceTurnId: 'turn', callerPermissionMode: 'default', requestId: actionRequestId, caller },
      sessionActionSource: { machineId, installationId },
    } });
    const observation = acquireRequesterAccountEncryptionCurrentness({
      accountId: 'requester', token: requester.token, serverBaseUrl: serverHttpBaseUrl,
    });
    const admitted = createAdmittedRequesterAccountActionContext({
      input: { credentials: requester, serverIdentityId: serverId, serverHttpBaseUrl, isCurrent },
      authorization: { ...authorization, requesterAccountProjection: {
        accountId: 'requester', serverId, accountEncryptionMode: 'plain', isCurrent,
        readArtifact: async () => null, projectAccountRowCipher: { open: () => { throw new Error('Unexpected artifact read'); } },
      } },
      currentness, accountSettingsContext: null, observation, onRetire: () => observation.dispose(),
      savedSecretOperationContext: createInvocationSavedSecretOperationContextV1({
        credentials: requester, snapshot: settings(requester, {}), serverHttpBaseUrl, isCurrent,
      }),
    });

    const selection = (recipient: string, agentId: string) => ({
      source: 'team_resource' as const, resourceId: `${recipient}-${agentId}-resource`, deliveryMode: 'brokered' as const,
    });
    const recipientOf = (header: unknown) => header === `Bearer ${requester.token}` ? 'requester'
      : header === `Bearer ${owner.token}` ? 'owner' : 'unexpected';
    const purposeReaders: string[] = [];
    const acpReaders: string[] = [];
    vi.spyOn(axios, 'get').mockImplementation(async (input, config) => {
      const url = new URL(String(input));
      expect(url.origin).toBe(serverHttpBaseUrl);
      const recipient = recipientOf(config?.headers?.Authorization ?? config?.headers?.authorization);
      if (url.pathname.endsWith('/currentness')) return { status: 200, data: currentness };
      if (url.pathname.endsWith('/entity-rows/acp')) {
        acpReaders.push(recipient);
        if (availability === 'offline') throw new Error('Home offline');
        return { status: 200, data: {
          status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, definitions: availability === 'shared' ? [{
            id: `${recipient}-configured`, name: `${recipient}-configured`, title: `${recipient} ACP`,
            launch: { kind: 'command', command: 'happier-test-missing-requester-agent-117', args: [] }, env: {},
            capabilities: { supportsLoadSession: true, supportsModes: 'yes', supportsModels: 'yes',
              supportsConfigOptions: 'unknown', promptImageSupport: 'no' }, createdAt: 1, updatedAt: 2,
          }] : [] } },
        } };
      }
      if (url.pathname.endsWith('/connected-accounts/purposes')) {
        purposeReaders.push(recipient);
        return { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: {
          key: 'purposes', value: { v: 1, bindings: [], teamResourceSelections: agents.map(agent => ({
            purpose: agent.purpose, teamId: teamFor(recipient, agent.agentId), selection: selection(recipient, agent.agentId),
          })) },
        } } } };
      }
      throw new Error(`Unexpected Home GET ${url.pathname}`);
    });
    const catalogReads: unknown[] = [];
    vi.spyOn(axios, 'request').mockImplementation(async config => {
      const url = new URL(String(config.url));
      expect(url.origin).toBe(serverHttpBaseUrl);
      expect(url.pathname).toBe('/v1/teams/credential-resources/entitled/list');
      const recipient = recipientOf(config.headers?.Authorization ?? config.headers?.authorization);
      const request = TeamCredentialResourceReadInputV1Schema.parse(config.data);
      catalogReads.push({ recipient, input: config.data });
      if (request.teamId === 'unavailable-team') throw new Error('Team catalogue unavailable');
      const resources = availability === 'missing' ? [] : agents
        .filter(agent => teamFor(recipient, agent.agentId) === request.teamId)
        .map(agent => {
          const selected = selection(recipient, agent.agentId);
          const displayName = projectPrivateLabelForRecipientV1({ stored: sealPrivateLabelV1({
            mode: 'plain', binding: teamCredentialDisplayNamePrivateLabelBindingV1(selected.resourceId), value: 'Shared credential',
          }), recipientAccountId: recipient });
          return {
            id: selected.resourceId, teamId: request.teamId, displayName, resourceRevision: 1, sourceOwnerDisplayName: null,
            readiness: { kind: availability === 'unavailable' ? 'resource_unavailable' : 'available' },
            recoveryAction: null, mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered',
            sessionUsePolicy: 'personal_allowed', providerModels: [], connectedServiceSelections: [selected],
            sourcePresentation: { kind: 'connected_service', service: agent.service },
          };
        });
      return { status: 200, data: { nextCursor: null, resources } };
    });
    const capability = createCapabilitiesService({ capabilities: [createAcpAgentInventoryCapability({ accountId: 'owner' })],
      checklists: { 'machine-details': [], 'new-session': [] }, buildContext: async () => ({ cliSnapshot: null }) });
    const invoke = async (method: string, request: unknown) => {
      if (availability === 'offline') throw new Error('Machine offline');
      if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return {
        protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: Object.fromEntries(agents.map(({ agentId }) => [
          agentId, { id: agentId, title: agentId, capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true } } },
        ])) },
      };
      if (method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: {
        ...(availability === 'shared' ? (await capability.detect(request as CapabilitiesDetectRequest)).results : {}),
        ...Object.fromEntries(agents.map(({ agentId }) => [
        `cli.${agentId}`, { ok: true, checkedAt: 1, data: { installed: true, version: null, latestVersion: null,
          update: { supported: false, command: null }, signIn: {
            status: availability === 'ready' || checkBatch ? 'signedOut' : 'signedIn', loginSupport: 'login_terminal',
          },
          platform: { supported: true }, install: { available: true, mode: 'manual', sizeBytes: null, guideUrl: null },
          dependencies: [] } },
      ])) } };
      throw new Error(`Unexpected Machine RPC ${method}`);
    };
    vi.spyOn(machineRpc, 'callMachineRpc').mockImplementation(async input => invoke(input.method, input.request));

    try {
      const executor = createActionExecutor(createCliActionDeps({
        token: owner.token, credentials: owner, serverId, serverHttpBaseUrl, mode: 'plain', sessionId: caller.sessionId, ctx: null,
        savedSecretOperationContext: createInvocationSavedSecretOperationContextV1({
          credentials: owner, snapshot: ownerSettings, serverHttpBaseUrl, isCurrent,
        }),
        readHostedSessionMetadata: sessionId => sessionId === caller.sessionId ? { machineId, path: '/project' } : undefined,
        getCurrentSessionMetadata: () => ({ machineId, path: '/project' }),
        externalActionMachineInstallationId: installationId, externalActionMachineRequestPrivateKey: new Uint8Array(64),
        machineActionDirectTargetTransport: { machineId, invoke },
      }));
      const result = await executor.execute(actionId, { machineId, includeDisabled: true }, accountId === 'requester' ? {
        surface: 'agent', authority: 'account_automation', actionRequestId, actionCaller: caller, defaultSessionId: caller.sessionId,
        externalRequesterPolicy: { actionId, requestId: actionRequestId, approvalRequired: false },
        serverId, externalActionExecutionAuthorization: availability === 'withheld' ? authorization : admitted.authorization,
        externalActionTarget: target,
        machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'owner', machineId, installationId, role: 'use', encryptionMode: 'plain' },
      } : { surface: 'cli', authority: 'present_user', serverId });
      if (!result.ok) throw new Error(JSON.stringify(result));
      const items = AgentsBackendsListOutputSchema.parse(result.result).items;
      const item = items.find(row => row.targetKey === targetKey);
      expect(item).toMatchObject({ enabled });
      expect(item?.readiness).toBe(readiness);
      if (availability === 'shared') {
        expect(items.find(row => row.label === 'requester ACP')).toMatchObject({ readiness: 'notInstalled' });
        expect(items.some(row => row.label === 'owner ACP')).toBe(false);
      }
      for (const agent of agents.slice(1)) {
        const key = buildBackendTargetKeyV2({ kind: 'agent', identity: agent.identity });
        expect(items.find(row => row.targetKey === key)).toMatchObject({ readiness: 'ready' });
      }
      const readsPrivateAccount = availability !== 'withheld' && availability !== 'offline';
      expect(purposeReaders).toEqual(readsPrivateAccount ? [accountId] : []);
      const catalogRead = (teamId: string) => ({
        recipient: accountId, input: expect.objectContaining({ teamId, executionMachineId: machineId }),
      });
      const expectedReads = !readsPrivateAccount ? [] : availability === 'mixed'
        ? [catalogRead('unavailable-team'), catalogRead(`${accountId}-team`)] : [catalogRead(`${accountId}-team`)];
      expect(catalogReads).toHaveLength(expectedReads.length);
      expect(catalogReads).toEqual(expect.arrayContaining(expectedReads));
      expect(acpReaders).toEqual(availability === 'withheld' ? [] : [accountId]);
    } finally {
      await admitted.dispose();
    }
  });
});
