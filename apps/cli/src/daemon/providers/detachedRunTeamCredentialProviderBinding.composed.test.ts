import { createRequesterHopFixture } from '@/testkit/auth/requesterHop';
import { randomBytes } from 'node:crypto';
import axios from 'axios';
import { expect, it, vi } from 'vitest';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import {
  computeTeamCredentialSourceMemberKeyV1, createTeamCredentialDirectMaterialOtherV1, createTeamCredentialDirectMaterialStoredV1,
  TeamCredentialDirectMaterialPayloadV1Schema,
} from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { matchesTeamCredentialProviderApplicationV1 } from '@happier-dev/protocol/teams/credentials/providerModelCatalogV1';
import { TeamCredentialResourceDiscoverInputV1Schema, TeamCredentialResourceDiscoveryPageV1Schema, TeamCredentialResourceEntitledPageV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';

import { prepareExecutionRunRuntimeProviderLaunch } from '@/agent/runtime/bridges/executionRun/runtime/providerPreparation';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { createManagedRunLaunchFixture } from '@/providers/lifecycle/managedRunLaunch.testkit';
import { readSessionTeamCredentialApplications } from '@/session/services/sessionTeamCredentialProviderCatalog';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';

import {
  createDetachedRunTeamCredentialProviderBindingPreparer,
  openDaemonSessionTeamCredentialProviderBinding,
} from './sessionTeamCredentialProviderBindingComposition';

const identities = createRequesterHopFixture({
  installed: { accountId: 'custodian' }, requester: { accountId: 'guest' },
  foreign: { accountId: 'outsider' }, sessionId: 'session',
});

it.each([
  { surface: 'detached Run', requester: 'guest', audience: 'guest', admitted: true },
  { surface: 'detached Run', requester: 'custodian', audience: 'custodian', admitted: true },
  { surface: 'detached Run', requester: 'guest', audience: 'custodian', admitted: false },
  { surface: 'detached Run', requester: 'guest', audience: 'custodian', admitted: false, teamHidden: true },
  { surface: 'detached Run', requester: 'guest', audience: 'guest', admitted: false, noModels: true },
  { surface: 'detached Run', requester: 'guest', audience: 'guest', admitted: false, modelDenied: true },
  { surface: 'Session', requester: 'guest', audience: 'guest', admitted: true },
  { surface: 'Session', requester: 'custodian', audience: 'custodian', admitted: true, encrypted: true },
  // On another person's Machine only the key their own device opened counts; without it nothing else is asked.
  { surface: 'Session', requester: 'guest', audience: 'guest', admitted: true, lentKey: 'held' },
  { surface: 'Session', requester: 'guest', audience: 'guest', admitted: false, lentKey: 'gone' },
  // The admitted guest's key and selected model suffice even without their sign-in or a model list.
  { surface: 'Session', requester: 'custodian', audience: 'guest', admitted: true, lentKey: 'held', signedStart: true },
  { surface: 'detached Run', requester: 'guest', audience: 'outsider', admitted: false },
  // The key an encrypted person sent along opens their Run; a loan withdrawn since then refuses it all the same.
  { surface: 'detached Run', requester: 'guest', audience: 'guest', admitted: true, lentKey: 'held' },
  { surface: 'detached Run', requester: 'guest', audience: 'custodian', admitted: false, lentKey: 'held' },
  { surface: 'detached Run', requester: 'guest', audience: 'guest', admitted: false, modelDenied: true, lentKey: 'held' },
  // A Review of an encrypted person brings no sign-in: the key their device opened for it suffices, and nobody is asked.
  { surface: 'detached Run', requester: 'custodian', audience: 'guest', admitted: true, lentKey: 'held', signedStart: true },
  // A Workflow step signed for its model brings the key along: it opens while the share is the one that key belongs to.
  { surface: 'detached Run', requester: 'custodian', audience: 'guest', admitted: true, lentKey: 'held', signedStep: true },
  { surface: 'detached Run', requester: 'custodian', audience: 'guest', admitted: false, lentKey: 'held', signedStep: true, changed: 'key' },
  { surface: 'detached Run', requester: 'custodian', audience: 'guest', admitted: false, lentKey: 'held', signedStep: true, changed: 'share' },
  { surface: 'detached Run', requester: 'custodian', audience: 'guest', admitted: false, lentKey: 'held', signedStep: true, changed: 'member' },
  // The same open serves a single Run that brings a sign-in and the key, so it stops there as well.
  { surface: 'detached Run', requester: 'guest', audience: 'guest', admitted: false, lentKey: 'held', changed: 'key' },
  { surface: 'detached Run', requester: 'guest', audience: 'guest', admitted: false, lentKey: 'held', changed: 'share' },
])('opens a $surface as $requester against the $audience-only Team offer ($admitted/$teamHidden/$noModels/$modelDenied/$lentKey/$encrypted, signed step: $signedStep, changed: $changed)', async ({
  surface, requester, audience, admitted, teamHidden, noModels, modelDenied, lentKey, signedStart, encrypted, signedStep, changed,
}) => {
  const controller = createPluginReloadController();
  const fixture = await createManagedRunLaunchFixture({ controller, catalogModels: [{
    id: 'model-a', name: 'Model A', capabilities: { imageInput: 'unsupported' },
  }] });
  const home = vi.spyOn(axios, 'request');
  const material = vi.spyOn(axios, 'post');
  const encryption = vi.spyOn(axios, 'get');
  try {
    const { machineId, agentTargetKey, agentId, happyHomeDir } = fixture;
    const application = readSessionTeamCredentialApplications(fixture)
      .filter(row => 'implementationIdentity' in row)
      .find(row => row.implementationIdentity.pluginId === 'acme.managed-run');
    if (!application) throw new Error('Fixture Agent does not support the offered application');
    const selection = {
      kind: 'team_credential_provider_model' as const, teamId: 'team', resourceId: `${audience}-offer`,
      // The key was prepared at revision 1. An edit of the share before the Start keeps that key and moves the revision.
      expectedResourceRevision: signedStart || signedStep ? 2 : 1, agentTargetKey, modelId: 'model-a', deliveryMode: 'direct' as const,
    };
    const sourceMember = { kind: 'provider_credential_slot' as const, connectionId: ProviderConnectionIdSchema.parse('run-gateway'), credentialSlotId: 'apiKey' };
    const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(sourceMember);
    const sourceVersion = 'fixture-source-version';
    const credentialTransport = { id: 'bearer', protocols: [application.protocol] as const, uses: ['runtime'] as const,
      destination: { kind: 'httpHeader' as const, name: 'authorization', format: 'bearer' as const } };
    const offered = TeamCredentialResourceEntitledPageV1Schema.parse({ resources: [{
      id: selection.resourceId, teamId: selection.teamId, resourceRevision: selection.expectedResourceRevision,
      displayName: null, readiness: { kind: 'available' }, recoveryAction: null, mayBroker: false, mayReceiveDirect: true,
      directMaterialState: 'current', sessionUsePolicy: 'personal_allowed', sourcePresentation: null,
      providerModels: [{ selection, application, descriptor: { id: selection.modelId, name: 'Model A' },
        sourceRevision: 'fixture-catalog', availability: 'available',
        sourceFacts: { endpoint: { id: application.endpointTemplateId, protocol: application.protocol,
          capabilities: { streaming: 'supported', toolRoundTrips: 'supported', statefulResponses: 'supported', reasoningControls: 'supported' } },
          credential: { kind: 'apiKey', required: true, slotId: 'apiKey',
          transports: [credentialTransport] } },
        direct: { sourceMemberKey, sourceVersion } }],
    }] });
    const publishChange = () => {
      const [resource] = offered.resources;
      const row = resource?.providerModels[0];
      if (!resource || !row?.direct) throw new Error('Expected the offered Direct model');
      if (changed === 'key') {
        row.direct = { ...row.direct, sourceVersion: 'replaced-source-version' };
        return;
      }
      if (changed === 'member') {
        row.direct = { ...row.direct, sourceMemberKey: computeTeamCredentialSourceMemberKeyV1({ ...sourceMember, connectionId: ProviderConnectionIdSchema.parse('other-gateway') }) };
        return;
      }
      resource.resourceRevision = selection.expectedResourceRevision + 1;
      row.selection = { ...row.selection, expectedResourceRevision: selection.expectedResourceRevision + 1 };
    };
    const offeredPage = (applications: Parameters<typeof matchesTeamCredentialProviderApplicationV1>[0][], data = offered) =>
      TeamCredentialResourceDiscoveryPageV1Schema.parse({ resources: [], nextCursor: null, failures: [],
        applicationPages: applications.map(query => ({
          resources: data.resources.map(resource => ({
            ...resource,
            sourcePresentation: resource.sourcePresentation ?? { kind: 'provider', provider: null },
            providerModels: resource.providerModels.filter(row => matchesTeamCredentialProviderApplicationV1(query, row.application)),
          })),
          nextCursor: null,
        })) });
    const signedReads: unknown[] = [];
    const daemonHome = 'https://installed-home.example';
    const serverHttpBaseUrl = requester === 'guest' ? 'https://requester-home.example' : daemonHome;
    const providerUrl = 'https://provider.example/v1';
    const offerOwner = audience === 'guest' ? identities.requester : audience === 'custodian' ? identities.installed : identities.foreign;
    const recipientBearer = `Bearer ${offerOwner.credentials.token}`;
    // The Home HTTP boundary exposes the offer to exactly one bearer.
    home.mockImplementation(async config => {
      expect(config.url).toBe(`${serverHttpBaseUrl}/v1/teams/credential-resources/entitled/discover`);
      expect(config.data).toMatchObject({ resourceIds: [selection.resourceId], executionMachineId: machineId });
      const applications = (config.data as { applications: Parameters<typeof matchesTeamCredentialProviderApplicationV1>[0][] }).applications;
      if (config.headers?.Authorization === recipientBearer) {
        if (modelDenied && config.data.brokerModel?.resourceId === selection.resourceId
          && config.data.brokerModel.modelId === selection.modelId) {
          return { status: 403, data: { error: 'model_not_allowed' } };
        }
        const data = noModels || modelDenied ? TeamCredentialResourceEntitledPageV1Schema.parse({ resources: [{ ...offered.resources[0],
          sourcePresentation: { kind: 'connected_service', service: { pluginId: 'acme.managed-run', localId: 'accounts' } },
          providerModels: [],
        }] }) : offered;
        return { status: 200, data: offeredPage(applications, data) };
      }
      return teamHidden
        ? { status: 404, data: { error: 'not_found_or_not_visible' } }
        : { status: 200, data: { resources: [], applicationPages: applications.map(() => ({ resources: [], nextCursor: null })), nextCursor: null, failures: [] } };
    });
    const payload = TeamCredentialDirectMaterialPayloadV1Schema.parse({
      v: 1, domain: 'happier.team-credential-direct-material', homeServerIdentityId: 'home',
      teamId: selection.teamId, resourceId: selection.resourceId, resourceRevision: 1,
      recipientAccountId: audience, sourceMember, sourceVersion,
      material: { kind: 'provider_api_key', value: 'fixture-direct-material',
        runtimeBinding: { provider: { identity: application.implementationIdentity, definitionRevision: 1 },
          endpoints: [{ endpointTemplateId: application.endpointTemplateId, normalizedUrl: providerUrl,
            protocol: application.protocol, publicHeaders: {}, credentialTransport }] } },
    });
    const installedSecret = encrypted ? new Uint8Array(32).fill(23) : undefined;
    const recipientMode = installedSecret ? 'e2ee' : 'plain';
    const stored = installedSecret
      ? createTeamCredentialDirectMaterialOtherV1({ payload, kem: await loadXWingDraft11(), randomBytes,
          recipientPublicKey: (await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(installedSecret)))).publicKey })
      : createTeamCredentialDirectMaterialStoredV1({ payload, recipientMode: 'plain' });
    material.mockImplementation(async (url, body, config) => {
      if (url !== `${serverHttpBaseUrl}/v2/teams/team/credential-resources/${selection.resourceId}/direct-material`
        || config?.headers?.Authorization !== recipientBearer) {
        return { status: 200, data: { status: 'unavailable', reason: 'access_removed' } };
      }
      expect(body).toMatchObject({ resourceId: selection.resourceId, sourceMemberKey,
        consumer: surface === 'Session' ? { kind: 'session', sessionId: identities.agentSession.sessionId }
          : { kind: 'execution_run', executionRunId: 'run', workerMachineId: machineId } });
      return { status: 200, data: {
        status: 'ready', recipientMode, stored,
        expected: { homeServerIdentityId: payload.homeServerIdentityId, teamId: payload.teamId,
          resourceId: payload.resourceId, resourceRevision: payload.resourceRevision, recipientAccountId: audience,
          sourceMemberKey, sourceVersion },
      } };
    });
    encryption.mockImplementation(async (url, config) => url === `${serverHttpBaseUrl}/v1/account/encryption`
      && config?.headers?.Authorization === recipientBearer
      ? { status: 200, data: { mode: recipientMode, updatedAt: 1 } }
      : { status: 403, data: {} });
    const operation = requester === 'guest' ? createInvocationSavedSecretOperationContextV1({
      credentials: identities.atHop.credentials, serverHttpBaseUrl,
      snapshot: { ...fixture.snapshot, scopeKey: resolveAccountSettingsScopeKey({ token: identities.atHop.credentials.token }) },
      isCurrent: async () => true,
    }) : undefined;
    const { accountId, credentials } = identities.installed;
    const openBinding = (input: Parameters<typeof openDaemonSessionTeamCredentialProviderBinding>[0]) =>
      openDaemonSessionTeamCredentialProviderBinding(input, {
        machineId, accountId, serverId: 'home', serverHttpBaseUrl: daemonHome, happyHomeDir,
        credentials: installedSecret ? { ...credentials, encryption: { type: 'legacy', secret: installedSecret } } : credentials,
        controller, resolveTrustRoots: () => [],
      });
    if (surface === 'Session') {
      const opened = openBinding({ ...selection, agentId, sessionId: identities.agentSession.sessionId,
        ...(lentKey ? { lentDirectMaterial: lentKey === 'held' ? payload : null } : {}),
        ...(signedStart ? { homeDomainAction: async asked => { signedReads.push(asked.input); return { resources: [], nextCursor: null }; } } : {}),
        providerSettingsOperationContext: operation, signal: new AbortController().signal });
      if (lentKey) {
        if (admitted) {
          const binding = await opened;
          try {
            expect(binding.providerBinding.model).toMatchObject({ id: selection.modelId, name: 'Model A',
              capabilities: { imageInput: 'unsupported' } });
            expect(binding.providerBinding.upstream).toMatchObject({ normalizedUrl: providerUrl });
            expect(binding.additionalRedactionValues).toContain('fixture-direct-material');
          } finally {
            await binding.cleanup();
          }
        } else {
          await expect(opened).rejects.toMatchObject({ code: 'lent_accounts_session_restart_required' });
        }
        expect(signedReads).toEqual([]);
        expect(home).not.toHaveBeenCalled();
        expect(material).not.toHaveBeenCalled();
        return;
      }
      const binding = await opened;
      try {
        expect(binding.providerBinding.model).toMatchObject({ id: selection.modelId });
        expect(binding.providerBinding.upstream).toMatchObject({ normalizedUrl: providerUrl });
        expect(binding.additionalRedactionValues).toContain('fixture-direct-material');
        expect(material).toHaveBeenCalledTimes(1);
        expect(encryption).toHaveBeenCalledTimes(1);
      } finally {
        await binding.cleanup();
      }
      return;
    }
    const prepareRun = createDetachedRunTeamCredentialProviderBindingPreparer(openBinding, () => machineId);
    const launchStep = () => prepareExecutionRunRuntimeProviderLaunch({
      scope: 'detached', runId: 'run', agentId, machineId, happyHomeDir,
      backendTarget: buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: 'acme.managed-run', localId: 'agent' } }),
      teamCredentialModel: selection,
      prepareTeamCredentialProviderBinding: lentKey === 'held' ? request => prepareRun({ ...request, lentDirectMaterial: payload,
        ...(signedStep ? { homeDomainAction: async asked => {
          signedReads.push(asked.input);
          return offeredPage(TeamCredentialResourceDiscoverInputV1Schema.parse(asked.input).applications ?? []);
        } } : {}),
        ...(signedStart ? { acceptedDirectSelection: { agentTargetKey: selection.agentTargetKey, modelId: selection.modelId } } : {}) }) : prepareRun,
      resolveAccountSettingsSnapshot: Object.assign(async () => operation?.readSnapshot() ?? fixture.snapshot,
        { readOperationContext: () => operation ?? null }),
    });
    if (changed) {
      // The step before the change opens the key; the next one doesn't get it any more.
      const before = await launchStep();
      expect(before.environment.RUN_PROVIDER_TOKEN).toBe('fixture-direct-material');
      await before.cleanupOnExit?.();
      publishChange();
      await expect(launchStep().then(async launch => { await launch.cleanupOnExit?.(); })).rejects.toMatchObject({
        code: 'session_team_credential_binding_rejected', reason: 'resource_changed' });
      expect(material).not.toHaveBeenCalled();
      return;
    }
    const result = launchStep();
    if (!admitted) {
      const expectedRefusal = noModels
        ? { code: 'team_credential_provider_selection_not_current' }
        : modelDenied
          ? { code: 'session_team_credential_binding_rejected', reason: 'model_not_allowed' }
          : { code: 'session_team_credential_binding_rejected',
              failureCause: { failureReason: 'permission_denied', providerErrorCode: 'access_removed' } };
      await expect(result.then(async launch => { await launch.cleanupOnExit?.(); })).rejects.toMatchObject(expectedRefusal);
      expect(home).toHaveBeenCalled();
      for (const [request] of home.mock.calls) {
        expect(request.headers?.Authorization).toBe(`Bearer ${identities.atHop.credentials.token}`);
      }
      if (modelDenied) expect(home).toHaveBeenCalledTimes(1);
      expect(material).not.toHaveBeenCalled();
      expect(encryption).not.toHaveBeenCalled();
      return;
    }
    const launch = await result;
    try {
      expect(launch.providerBinding?.source).toMatchObject({ kind: 'team_resource', resourceId: selection.resourceId });
      expect(launch.environment.RUN_PROVIDER_TOKEN).toBe('fixture-direct-material');
      if (signedStart || signedStep) expect(home).not.toHaveBeenCalled();
      if (signedStep) expect(signedReads).not.toEqual([]);
      expect(material).toHaveBeenCalledTimes(lentKey ? 0 : 1);
      expect(encryption).toHaveBeenCalledTimes(lentKey ? 0 : 1);
    } finally {
      await launch.cleanupOnExit?.();
    }
  } finally {
    home.mockRestore();
    material.mockRestore();
    encryption.mockRestore();
    await fixture.cleanup();
  }
});
