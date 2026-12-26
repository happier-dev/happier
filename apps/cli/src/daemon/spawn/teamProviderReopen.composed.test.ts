import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { createModelIntentV2MetadataCasCandidate } from '@happier-dev/agents/session/state/metadataWriters';
import { projectPrivateLabelForRecipientV1, sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { TeamCredentialResourceCatalogEntryV1Schema, teamCredentialDisplayNamePrivateLabelBindingV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';

import type { ApiClient } from '@/api/api';
import { buildCommittedLaunchMetadata } from '@/agent/runtime/createSessionMetadata';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { projectAgentProviderBrokerApplications, resolveManagedProviderBrokerPurpose } from '@/providers/broker/applicationProjection';
import { createProviderLaunchResourceScope } from '@/providers/lifecycle/resourceScope';
import { normalizeSessionTeamCredentialLaunch } from '@/session/services/sessionTeamCredentialLaunch';
import { generateConnectedServiceMaterializationIdentityV1 } from '../connectedServices/materialization/identity';
import { resolveSessionRuntimeSnapshot } from '../sessions/runtimeSnapshot/resolveSessionRuntimeSnapshot';
import { prepareDaemonConnectedServices } from './prepareDaemonConnectedServices';
import { prepareDaemonProviderLaunch } from './prepareDaemonProviderLaunch';

describe('Team Provider reopen after a personal gateway', () => {
  it.each([
    ['pi', 'piSessionId'],
    ['opencode', 'opencodeSessionId'],
  ] as const)('reopens the same %s conversation with the shared model', async (agentId, resumeKey) => {
    const runtime = await createAdmittedPluginRuntimeFixture({
      runtimeOptions: { pluginIds: [`happier.agent.${agentId}`, 'happier.provider.cliproxyapi', 'happier.provider.openrouter'] },
    });
    const scope = createProviderLaunchResourceScope();
    try {
      const directory = runtime.happyHomeDir;
      const contributions = runtime.registry.contributes;
      const agent = contributions.agentDefinitionsById.get(agentId);
      if (!agent?.definition.providerRequirements) throw new Error('Missing Agent Provider requirements');
      const backendTarget = { kind: 'agent', identity: agent.identity } as const;
      const agentTargetKey = buildBackendTargetKeyV2(backendTarget);
      const service = { pluginId: 'happier.provider.openrouter', localId: 'openrouter-api-key' };
      const applications = projectAgentProviderBrokerApplications({ registry: contributions, agentTargetKey,
        acceptedProtocols: agent.definition.providerRequirements.acceptsProtocols });
      const application = applications.find(candidate =>
        resolveManagedProviderBrokerPurpose({ registry: contributions, application: candidate, service })?.purpose === 'openrouter-upstream');
      if (!application) throw new Error('Missing OpenRouter gateway application');
      const purpose = { consumer: application.implementationIdentity, purpose: 'openrouter-upstream' };
      const connectedServices = { v: 2 as const, bindingsByServiceId: {
        'happier.provider.openrouter/openrouter-api-key': { source: 'connected' as const, selection: 'group' as const, groupId: 'own-gateway-pool' },
      } };
      const originalMetadata = buildCommittedLaunchMetadata({
        directory, materializationIdentity: generateConnectedServiceMaterializationIdentityV1(),
        options: { backendTarget, connectedServices, modelSelection: { v: 2, updatedAt: 1, ref: {
          source: 'connected_account', agentTargetKey, purpose, modelId: 'personal-model',
        } } },
      });
      const row = {
        application, sourceRevision: 'fixture-source', availability: 'available',
        descriptor: { id: 'shared-model', name: 'Shared model' },
        selection: { kind: 'team_credential_provider_model', resourceId: 'team-resource', teamId: 'team',
          expectedResourceRevision: 7, deliveryMode: 'brokered', agentTargetKey, modelId: 'shared-model' },
      } as const;
      const offer = TeamCredentialResourceCatalogEntryV1Schema.parse({
        id: row.selection.resourceId, teamId: row.selection.teamId, resourceRevision: 7,
        displayName: projectPrivateLabelForRecipientV1({ recipientAccountId: 'recipient',
          stored: sealPrivateLabelV1({ mode: 'plain', binding: teamCredentialDisplayNamePrivateLabelBindingV1(row.selection.resourceId),
            value: 'Shared Provider' }) }),
        readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
        directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
        connectedServiceSelections: [], sourcePresentation: { kind: 'connected_service', service }, providerModels: [row],
      });
      const { kind: _kind, ...teamRef } = row.selection;
      const switchModel = createModelIntentV2MetadataCasCandidate({ nowMs: () => 2,
        selection: { v: 2, updatedAt: 0, ref: { source: 'team_resource', ...teamRef } } });
      const resumeId = 'original-vendor-conversation';
      const persistedMetadata = switchModel.update({ ...originalMetadata, [resumeKey]: resumeId });
      expect(switchModel.readState().accepted).toBe(true);
      const reopened = resolveSessionRuntimeSnapshot({
        incomingOptions: { directory, backendTarget, existingSessionId: 'existing-session' },
        persistedMetadata,
      });
      expect(reopened.snapshot.vendorResumeId?.value).toBe(resumeId);
      expect(reopened.snapshot.connectedServices).toEqual(connectedServices);
      const normalize = (resources: readonly typeof offer[]) => normalizeSessionTeamCredentialLaunch({
        options: reopened.spawnOptions, agentId, agentTargetKey, contributions, applications,
        readCatalog: async () => resources,
      });
      // The Home's entitlement response is the only substituted admission boundary.
      await expect(normalize([])).rejects.toMatchObject({ code: 'resource_unavailable', phase: 'resource_selection' });
      const team = await normalize([offer]);
      const launch = await prepareDaemonProviderLaunch({
        options: team.options, effectiveBackendTarget: backendTarget, catalogAgentId: agentId,
        modelSelection: team.options.modelSelection, teamModelRow: team.teamModelRow ?? undefined,
        profileEnvironmentVariables: {}, daemonSpawnHooks: null, persistedProviderBinding: null,
        normalizedExistingSessionId: 'existing-session',
        pluginRuntimeLease: { currentRegistry: runtime.registry, acquire: async () => runtime.lease, release: async () => {} },
        launchResourceScope: scope, providerRuntimeHomeDir: directory, accountSettingsSnapshot: null, processEnv: {},
      });
      if (!launch.ok) throw new Error(JSON.stringify(launch.result));
      const api = new Proxy({} as ApiClient, {
        get() { throw new Error('The previous gateway must not be used by the Agent'); },
      });
      const connected = await prepareDaemonConnectedServices({
        options: launch.options, normalizedExistingSessionId: 'existing-session', requestedSessionId: 'existing-session',
        effectiveResume: resumeId, catalogAgentId: agentId, credentials: { token: 'fixture', encryption: null }, api,
        connectedServiceRefreshCoordinator: null, processEnv: {}, pluginRuntimeRegistry: runtime.registry,
        connectedServicesMaterializationBaseDir: join(directory, 'connected-materialized'),
      });
      expect(connected, JSON.stringify(connected)).toMatchObject({ ok: true, auth: null,
        options: { modelSelection: { ref: { source: 'team_resource', ...teamRef } } } });
      expect(launch.retainedConnectedServices).toEqual(connectedServices);
    } finally {
      await scope.release();
      await runtime.dispose();
    }
  });
});
