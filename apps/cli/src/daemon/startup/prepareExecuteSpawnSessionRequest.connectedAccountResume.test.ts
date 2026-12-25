import axios from 'axios';
import { buildSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StoredProfileRecordV1Schema } from '@happier-dev/protocol/profiles/profileRecordSchemaV1';
import type { ProfileCatalogSnapshotV1 } from '@happier-dev/protocol/profiles/profileCatalogV1';
import { prepareRetainedProfileAttachmentsV1 } from '@happier-dev/protocol/profiles/convertRetainedProfileAttachmentsV1';
import { readRoleInlineInstructionsV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';

import {
  createPlainSessionOwnerMetadataEnvelopeV1,
  createSessionOwnerMetadataV1,
  projectSessionSharedMetadataV1,
} from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { captureSessionLaunchControlMetadata, createSessionMetadata } from '@/agent/runtime/createSessionMetadata';
import { HAPPIER_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY } from '@/agent/runtime/sessionConnectedServicesBindingsEnv';
import { HAPPIER_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_ENV_KEY } from '@/agent/runtime/sessionConnectedServiceMaterializationIdentityEnv';
import { buildInactiveSessionResumeSpawnOptions } from '@/daemon/sessions/runtimeSnapshot/buildInactiveSessionResumeSpawnOptions';
import { buildMachineResumeRequest } from '@/session/services/requestInactiveSessionResume';
import { readProfilesFromAccountSettings } from '@/settings/profiles/readProfilesFromAccountSettings';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { validateEnvVarRecordStrict } from '@/terminal/runtime/envVarSanitization';
import { prepareExecuteSpawnSessionRequest } from './prepareExecuteSpawnSessionRequest';

// Only Home HTTP reads are replaced. Creation, metadata envelopes, resume
// projection, Agent catalog, and daemon admission use their real owners.
const network = vi.hoisted(() => ({ fetchSessionByIdCompat: vi.fn() }));
vi.mock('@/session/transport/http/sessionsHttp', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/session/transport/http/sessionsHttp')>(),
  fetchSessionByIdCompat: network.fetchSessionByIdCompat,
}));
describe('connected-account session creation → inactive resume admission', () => {
  beforeEach(() => {
    network.fetchSessionByIdCompat.mockReset();
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      expect(new URL(String(url)).pathname).toBe(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1);
      return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it('opens the released Preset once after restoring incumbent Session controls', async () => {
    const { metadata } = createSessionMetadata({
      flavor: 'codex', machineId: 'old-machine', directory: '/project', startedBy: 'daemon',
      launchControlMetadata: captureSessionLaunchControlMetadata({ processEnvironment: {} }),
      permissionMode: 'read-only', permissionModeUpdatedAt: 200,
    });
    network.fetchSessionByIdCompat.mockResolvedValue({
      id: 'legacy-session', seq: 1, active: false, encryptionMode: 'plain', metadataVersion: 1,
      agentStateVersion: 0, agentState: null, dataEncryptionKey: null,
      metadata: JSON.stringify({ ...metadata, profileId: 'legacy-profile' }),
    });
    const ref = { kind: 'doc', artifactId: 'instructions' } as const;
    const record = StoredProfileRecordV1Schema.parse({
      v: 1, id: 'legacy-profile', enabled: true, secretBindings: { TOKEN: 'saved-token' },
      promptStack: [{ id: 'guidance', ref, enabled: true, required: true, placement: 'system_append' }],
      definition: { kind: 'inline', profile: {
        v: 2, id: 'legacy-profile', name: 'Retained Preset', createdAt: 10, updatedAt: 20,
        defaultPermissionModeByTargetKey: { 'agent:happier.agent.codex/codex': 'acceptEdits' },
        extraEnvironmentVariables: [{ name: 'LEGACY', value: '  retained value  ', isSecret: true }],
        envVarRequirements: [{ name: 'TOKEN', kind: 'secret', required: true }],
      } },
    });
    const converted = await prepareRetainedProfileAttachmentsV1(record, {
      accountId: 'account',
      artifactStore: { read: async () => null, create: async () => { throw new Error('Unexpected Role write'); } },
      readArtifactHeaders: async () => [],
    });
    if (!converted?.roleArtifact) throw new Error('Expected the released guidance to convert');
    const { artifactId, role } = converted.roleArtifact;
    const catalog: ProfileCatalogSnapshotV1 = { status: 'ready', authority: 'active', source: 'destination', control: null,
      controlRevision: 'absent', referenceGuardRevision: 'absent', diagnostics: [], records: [{ record: converted.record, revision: 1 }] };
    const readRetainedPreset = vi.fn(async () => ({
      ok: true as const, facts: { rawSettings: {}, profileCatalog: catalog,
        profilesSnapshot: readProfilesFromAccountSettings({}, undefined, undefined, catalog),
        readRole: async (id: string) => {
          expect(id).toBe(artifactId);
          return { ok: true as const, selection: { ...role, roleId: id } };
        } },
    }));
    const result = await prepareExecuteSpawnSessionRequest({
      request: { credentials: { token: 'synthetic-owner', encryption: null },
        options: { directory: '/project', existingSessionId: 'legacy-session' }, readRetainedPreset },
      validateEnvVarRecordStrict,
    });
    expect(readRetainedPreset).toHaveBeenCalledExactlyOnceWith('legacy-profile');
    expect(result).toMatchObject({
      profileId: 'legacy-profile', permissionMode: 'read-only', permissionModeUpdatedAt: 200,
      retainedPresetLaunch: { environment: { LEGACY: '  retained value  ' },
        admittedPreset: { bindings: { TOKEN: { ref: 'saved-token' } } } },
    });
    expect(result).not.toHaveProperty('retainedPresetLaunch.options.environmentVariables');
    if ('type' in result) throw new Error('Expected admitted cold restore');
    const resolved = result.retainedPresetLaunch?.retainedRole;
    expect(resolved?.instructions).toEqual([{ id: 'guidance', ref, enabled: true, required: true, kind: 'reference', scope: 'user_prompt' }]);
    // The guidance stays a library reference: the Role block repeats none of it.
    expect(readRoleInlineInstructionsV1(resolved?.instructions ?? [])).toBe('');
  });

  it('restores the admitted guest target on a sparse inactive resume', async () => {
    const inPlaceWorkspace = { v: 2 as const, kind: 'managed' as const, serverId: 'home', workspaceId: 'guest-ref',
      managedId: 'guest', rootPath: '/guest/project', controller: { machineId: 'machine-connected', installationId: 'install' } };
    const correspondence = buildSessionCreationCorrespondence({
      identity: { callerCreationNamespace: 'user', creationKey: 'managed-project' },
      recipe: { execution: { machineId: 'machine-connected', directory: { kind: 'managed' } },
        organization: { folderId: null, tagIds: [] }, inPlaceWorkspace,
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
    });
    const { metadata } = createSessionMetadata({
      flavor: 'codex', machineId: 'machine-connected', directory: '/controller/session-scratch', startedBy: 'daemon',
      runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: {} },
      launchControlMetadata: captureSessionLaunchControlMetadata({ processEnvironment: {} }),
    });
    const currentMetadata = { ...metadata, sessionCreationCorrespondenceV1: correspondence };
    const owner = createSessionOwnerMetadataV1({ metadata: currentMetadata });
    if (!owner.ok) throw new Error('Invalid resume fixture metadata');
    network.fetchSessionByIdCompat.mockResolvedValue({ id: 'in-place-resume', active: false, seq: 1, encryptionMode: 'plain',
      metadataVersion: 1, agentStateVersion: 0, agentState: null, dataEncryptionKey: null, metadataLayoutVersion: 1,
      metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata: currentMetadata })),
      ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata),
    });
    expect(await prepareExecuteSpawnSessionRequest({
      request: { credentials: { token: 'synthetic-owner', encryption: null }, options: {
        directory: '/controller/session-scratch', existingSessionId: 'in-place-resume',
      } }, validateEnvVarRecordStrict,
    })).toMatchObject({ directory: '/controller/session-scratch', directoryKind: 'managed',
      managedTargetPlacement: { managedId: 'guest', workspaceRoot: '/guest/project' },
    });
  });

  it.each([
    ['chosen by the Machine policy', {}, { managedId: 'guest', workspaceRoot: '/controller/project', projectFiles: { kind: 'copy_once' } }],
    ['named at its start', {}, { managedId: 'guest', workspaceRoot: '/guest/project' }],
    ['handed off since', { managedPlacementEnded: true as const }, undefined],
    ['being handed off', { directory: '/controller/other', attachMetadataIdentityPolicy: 'replace_with_runtime_identity' as const,
      handoffStateTransfer: 'transfer' as const }, undefined],
    ['opened in a chosen folder', { directory: '/controller/other', attachMetadataIdentityPolicy: 'replace_with_runtime_identity' as const },
      { managedId: 'guest', workspaceRoot: '/controller/project', projectFiles: { kind: 'copy_once' } }],
  ] as const)('reopens a Session in the sandbox it ran in (%s)', async (origin, moved, expected) => {
    const placed = origin === 'named at its start'
      ? { managedTargetPlacement: { managedId: 'guest', workspaceRoot: '/guest/project' } }
      : { managedCreation: { homeId: 'home', managedId: 'guest', controller: { machineId: 'machine-connected', installationId: 'install' } },
        managedCreationOrigin: 'machine_policy' as const, projectFiles: { kind: 'copy_once' as const } };
    const correspondence = buildSessionCreationCorrespondence({
      identity: { callerCreationNamespace: 'user', creationKey: 'sandboxed' },
      recipe: { execution: { machineId: 'machine-connected', directory: { kind: 'path', path: '/controller/project' } },
        organization: { folderId: null, tagIds: [] }, ...placed,
        ...('managedPlacementEnded' in moved ? moved : {}),
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
    });
    const { metadata } = createSessionMetadata({
      flavor: 'codex', machineId: 'machine-connected', directory: '/controller/project', startedBy: 'daemon',
      runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: {} },
      launchControlMetadata: captureSessionLaunchControlMetadata({ processEnvironment: {} }),
    });
    const currentMetadata = { ...metadata, sessionCreationCorrespondenceV1: correspondence };
    const owner = createSessionOwnerMetadataV1({ metadata: currentMetadata });
    if (!owner.ok) throw new Error('Invalid resume fixture metadata');
    network.fetchSessionByIdCompat.mockResolvedValue({ id: 'sandboxed-resume', active: false, seq: 1, encryptionMode: 'plain',
      metadataVersion: 1, agentStateVersion: 0, agentState: null, dataEncryptionKey: null, metadataLayoutVersion: 1,
      metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata: currentMetadata })),
      ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata),
    });
    const prepared = await prepareExecuteSpawnSessionRequest({
      request: { credentials: { token: 'synthetic-owner', encryption: null }, options: {
        directory: '/controller/project', existingSessionId: 'sandboxed-resume',
        ...('directory' in moved ? moved : {}),
      } }, validateEnvVarRecordStrict,
    });
    if ('type' in prepared) throw new Error(`Reopening refused: ${JSON.stringify(prepared)}`);
    expect(prepared.managedTargetPlacement).toEqual(expected);
    expect(prepared.directory).toBe(origin === 'being handed off' ? '/controller/other' : '/controller/project');
    expect(prepared.leavesPlacement).toBe(origin === 'being handed off' ? true : undefined);
  });

  // The record of a guest's own Session is the guest's to write, so the Machine's current policy decides as well.
  it.each([
    ['a guest whose record names no sandbox', { managedPlacementEnded: true }, 'use', 'sandbox', false],
    ['a guest whose record names its sandbox', {}, 'use', 'sandbox', true],
    ['a guest, while the Machine runs Sessions directly', { managedPlacementEnded: true }, 'use', 'directly', true],
    ['a guest who may manage the Machine', { managedPlacementEnded: true }, 'manage', 'sandbox', true],
  ] as const)('keeps to the Machine policy when a Session is reopened by %s', async (_who, ended, role, choice, starts) => {
    const correspondence = buildSessionCreationCorrespondence({
      identity: { callerCreationNamespace: 'user', creationKey: 'guest-sandboxed' },
      recipe: { execution: { machineId: 'machine-connected', directory: { kind: 'path', path: '/controller/project' } },
        organization: { folderId: null, tagIds: [] }, managedCreationOrigin: 'machine_policy', ...ended,
        managedCreation: { homeId: 'home', managedId: 'guest', controller: { machineId: 'machine-connected', installationId: 'install' } },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
    });
    const { metadata } = createSessionMetadata({
      flavor: 'codex', machineId: 'machine-connected', directory: '/controller/project', startedBy: 'daemon',
      runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: {} },
      launchControlMetadata: captureSessionLaunchControlMetadata({ processEnvironment: {} }),
    });
    const currentMetadata = { ...metadata, sessionCreationCorrespondenceV1: correspondence };
    const owner = createSessionOwnerMetadataV1({ metadata: currentMetadata });
    if (!owner.ok) throw new Error('Invalid resume fixture metadata');
    network.fetchSessionByIdCompat.mockResolvedValue({ id: 'guest-resume', active: false, seq: 1, encryptionMode: 'plain',
      metadataVersion: 1, agentStateVersion: 0, agentState: null, dataEncryptionKey: null, metadataLayoutVersion: 1,
      metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata: currentMetadata })),
      ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata),
    });
    const credentials = { token: 'synthetic-guest', encryption: null };
    const sessions = choice === 'sandbox' ? { kind: 'sandbox', configuredSandboxId: 'container', lifecycle: 'fresh' } : { kind: 'directly' };
    const prepared = await prepareExecuteSpawnSessionRequest({
      request: { credentials, options: { directory: '/controller/project', existingSessionId: 'guest-resume' },
        operationContext: createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: 'https://home.test',
          snapshot: null, isCurrent: async () => true,
          machineAdmission: { actorAccountId: 'guest-account', custodianAccountId: 'owner-account', role } }),
        readMachineMetadataSnapshot: () => ({ status: 'ready', metadataVersion: 1, metadata: { isolationPolicyV1: {
          configuredSandboxes: { container: { provisioner: { pluginId: 'happier.docker', localId: 'docker' }, presetId: 'default' } },
          workKinds: { sessions, botsChannels: { kind: 'directly' }, automationsWorkflows: { kind: 'directly' } },
        } } }),
      }, validateEnvVarRecordStrict,
    });
    expect('type' in prepared ? prepared : 'starts').toEqual(starts ? 'starts'
      : expect.objectContaining({ type: 'error', errorDetail: expect.objectContaining({ code: 'target_unavailable' }) }));
  });

  it.each(['flat', 'owner'] as const)('restores the accepted Team binding and current person permission on sparse %s resume and stale recovery', async layout => {
    const agentTargetKey = 'agent:happier.agent.codex/codex';
    const acceptedTeamCredentialBinding = { v: 1 as const, slot: { kind: 'provider_model' as const },
      resourceId: 'team-pool', expectedResourceRevision: 2, deliveryMode: 'brokered' as const, teamId: 'team-1' };
    const { metadata } = createSessionMetadata({
      flavor: 'codex', machineId: 'machine-connected', directory: '/project', startedBy: 'daemon',
      runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: {} },
      launchControlMetadata: captureSessionLaunchControlMetadata({ processEnvironment: {} }),
      permissionMode: 'read-only', permissionModeUpdatedAt: 200,
      modelSelectionIntent: { v: 1, updatedAt: 100,
        selection: { agentTargetKey, providerConnectionId: null, modelId: 'gpt-5.6-luna' } },
    });
    const row = (currentMetadata: typeof metadata) => {
      const owner = createSessionOwnerMetadataV1({ metadata: currentMetadata });
      if (!owner.ok) throw new Error('Invalid resume fixture metadata');
      return { id: 'session-team-resume', seq: 1, active: false, encryptionMode: 'plain',
        metadataVersion: 1, agentStateVersion: 0, agentState: null, dataEncryptionKey: null,
        acceptedTeamCredentialBinding,
        ...(layout === 'owner' ? { metadataLayoutVersion: 1,
          metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata: currentMetadata })),
          ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata),
        } : { metadata: JSON.stringify(currentMetadata) }) };
    };
    network.fetchSessionByIdCompat.mockResolvedValue(row(metadata));
    const resume = (controls = {}) => prepareExecuteSpawnSessionRequest({
      request: { credentials: { token: 'synthetic-owner', encryption: null }, options: {
        directory: '/project', existingSessionId: 'session-team-resume', ...controls,
      } }, validateEnvVarRecordStrict,
    });
    const first = await resume();
    expect(first).toMatchObject({ normalizedExistingSessionId: 'session-team-resume',
      permissionMode: 'read-only', permissionModeUpdatedAt: 200,
      modelSelection: { v: 1, updatedAt: 100, ref: { agentTargetKey, providerConnectionId: null, modelId: 'gpt-5.6-luna' } },
      teamCredentialBindings: [acceptedTeamCredentialBinding] });
    // A later person choice must also beat an automatic child using the prior
    // launch's permission; runtime publication retains this original timestamp.
    network.fetchSessionByIdCompat.mockResolvedValue(row({ ...metadata, permissionMode: 'yolo', permissionModeUpdatedAt: 300 }));
    expect(await resume({ permissionMode: 'read-only', permissionModeUpdatedAt: 200 })).toMatchObject({
      permissionMode: 'yolo', permissionModeUpdatedAt: 300,
      teamCredentialBindings: [acceptedTeamCredentialBinding],
    });
    // An explicit new choice still wins. This is not a blanket persisted-wins rule.
    expect(await resume({ permissionMode: 'read-only', permissionModeUpdatedAt: 400 })).toMatchObject({
      permissionMode: 'read-only', permissionModeUpdatedAt: 400,
    });
    network.fetchSessionByIdCompat.mockResolvedValue({ ...row(metadata), acceptedTeamCredentialBinding: null });
    expect(await resume()).not.toHaveProperty('teamCredentialBindings');
  });

  it.each([
    ['claude', 'happier.agent.claude/claude-subscription', 'flat', false],
    ['claude', 'happier.agent.claude/claude-subscription', 'owner', false],
    ['codex', 'happier.agent.codex/openai-codex', 'flat', false],
    ['codex', 'happier.agent.codex/openai-codex', 'owner', false],
    ['claude', 'happier.agent.claude/claude-subscription', 'owner', true],
    ['codex', 'happier.agent.codex/openai-codex', 'owner', true],
  ] as const)('restores %s account %s before its first provider turn (layout=%s, sparse request=%s)', async (agentId, serviceKey, layout, sparse) => {
    const connectedServices = { v: 2, bindingsByServiceId: {
      [serviceKey]: { source: 'connected', selection: 'profile', profileId: 'work-account' },
    } };
    const identity = { v: 1, id: 'csm_first_connected_launch', createdAt: 123, source: 'first_spawn' };
    const { metadata } = createSessionMetadata({
      flavor: agentId, machineId: 'machine-connected', directory: '/project', startedBy: 'daemon',
      runtimeDescriptorV1: { v: 1, agentId, agent: {} },
      launchControlMetadata: captureSessionLaunchControlMetadata({ processEnvironment: {
        [HAPPIER_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY]: JSON.stringify(connectedServices),
        [HAPPIER_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_ENV_KEY]: JSON.stringify(identity),
      } }),
    });
    const owner = createSessionOwnerMetadataV1({ metadata });
    if (!owner.ok) throw new Error(`Invalid creation metadata: ${owner.unsupportedFields.join(',')}`);
    const row = {
      id: 'session-connected', seq: 1, active: false, encryptionMode: 'plain',
      metadataVersion: 1, agentStateVersion: 0, agentState: null, dataEncryptionKey: null,
      ...(layout === 'owner' ? {
        metadataLayoutVersion: 1,
        metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata })),
        ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata),
      } : { metadata: JSON.stringify(metadata) }),
    };
    network.fetchSessionByIdCompat.mockResolvedValue(row);

    const clientOptions = buildInactiveSessionResumeSpawnOptions({ sessionId: row.id, rawSession: row, metadata });
    expect(clientOptions).not.toBeNull();
    if (!clientOptions) return;
    const request = buildMachineResumeRequest(clientOptions, row.id);
    const prepared = await prepareExecuteSpawnSessionRequest({
      request: { credentials: { token: 'synthetic-owner', encryption: null }, options: {
        directory: request.directory, existingSessionId: request.sessionId,
        backendTarget: request.backendTarget, agentTarget: request.agentTarget,
        ...(sparse ? {} : { connectedServices: request.connectedServices }),
        runtimeDescriptorV1: request.runtimeDescriptorV1,
      } },
      validateEnvVarRecordStrict,
    });
    expect(prepared).toMatchObject({
      normalizedExistingSessionId: row.id, effectiveResume: '',
      connectedServices: metadata.connectedServices,
      connectedServiceMaterializationIdentityV1: identity,
    });
  });
});
