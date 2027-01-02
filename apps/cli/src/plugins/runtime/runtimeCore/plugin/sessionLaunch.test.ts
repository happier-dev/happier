import { afterEach, describe, expect, it, vi } from 'vitest';

import { projectSessionModelSelectionV2ToV1, SessionModelSelectionV2Schema, sessionModelSelectionV2TeamBindingIntent } from '@happier-dev/protocol/providers/selection/v2';
import { resolvePublicSessionModelSelection } from './session';

import type { StoredCredentials } from '@/persistence';
import * as persistence from '@/persistence';
import { bindRequesterSessionCredentialScope, decodeStoredCredentials } from '@/persistence';
import { readMcpExecutionSource } from '@/mcp/runtime/mcpExecutionSource';

import {
  buildPluginHostSessionRuntimeOptions,
  buildPluginSessionBindingInput,
} from './sessionLaunch';

const credentials = {
  token: 'test-token',
  encryption: {
    type: 'legacy' as const,
    secret: new Uint8Array([1, 2, 3]),
  },
} satisfies StoredCredentials;

afterEach(() => vi.restoreAllMocks());

describe('plugin session launch binding', () => {
  describe.each(['native', 'account_provider_connection', 'team_resource'] as const)('session.spawn_new V2 %s', source => {
    const ref = { agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'selected-model' };
    const selection = SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: 7, ref: {
      ...ref, source,
      ...(source === 'account_provider_connection' ? { providerConnectionId: 'pc_work' } : {}),
      ...(source === 'team_resource' ? { teamId: 'team-1', resourceId: 'resource-1',
        expectedResourceRevision: 3, deliveryMode: 'brokered' } : {}),
    } });
    const binding = sessionModelSelectionV2TeamBindingIntent(selection);
    const raw = { credentials, backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      modelSelection: selection, ...(source === 'team_resource' ? { teamCredentialBindings: [binding] } : {}) };
    const tuple = projectSessionModelSelectionV2ToV1(selection) ?? {
      v: 1, updatedAt: selection.updatedAt, ref: { ...ref, providerConnectionId: null },
    };

    it('retains source identity through launch and resolves the native tuple', () => {
      // V1 is the known-good control at exactly the same launch ingress.
      expect(buildPluginSessionBindingInput({ ...raw, modelSelection: tuple }).runtimePreferences.modelSelection).toEqual(tuple);
      const input = buildPluginSessionBindingInput(raw);
      expect(buildPluginHostSessionRuntimeOptions(input).modelSelection).toEqual(selection);
      expect(resolvePublicSessionModelSelection({ sessionInput: input, metadata: {} })).toEqual(selection);
      if (source === 'team_resource') {
        expect(input.teamCredentialBindings).toEqual([binding]);
        expect(() => resolvePublicSessionModelSelection({
          sessionInput: buildPluginSessionBindingInput({ ...raw, teamCredentialBindings: [{ ...binding, resourceId: 'other-resource' }] }), metadata: {},
        })).toThrow();
      }
    });

    it('resolves persisted V2 intent through the existing converter and accepted Team binding', () => {
      const input = buildPluginSessionBindingInput({ ...raw, modelSelection: tuple });
      expect(resolvePublicSessionModelSelection({ sessionInput: input, metadata: { modelSelectionIntentV2: selection } })).toEqual(selection);
    });
  });

  it.each([undefined, 'team-1'])('retains the Home-accepted personal share in a new Session of Team %s', primaryTeamId => {
    const selection = SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: 7, ref: {
      source: 'team_resource', teamId: null, resourceId: 'personal-fixture', expectedResourceRevision: 0,
      deliveryMode: 'brokered', agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'fixture',
    } });
    const input = buildPluginSessionBindingInput({
      credentials, backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      modelSelection: selection, teamCredentialBindings: [sessionModelSelectionV2TeamBindingIntent(selection)],
    });
    expect(resolvePublicSessionModelSelection({ sessionInput: { ...input, primaryTeamId }, metadata: {} })).toEqual(selection);
  });

  it.each(['brokered', 'direct', 'vendor-native'] as const)('reconciles restored Team model intent for %s delivery', deliveryMode => {
    const retained = SessionModelSelectionV2Schema.parse({
      v: 2, updatedAt: 7, ref: {
        source: 'team_resource', teamId: 'team-1', resourceId: 'resource-1', expectedResourceRevision: 2,
        deliveryMode, agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'selected-model',
      },
    });
    const restored = SessionModelSelectionV2Schema.parse({
      ...retained, ref: { ...retained.ref, expectedResourceRevision: 4 },
    });
    const input = (selection: typeof retained) => buildPluginSessionBindingInput({
      credentials, backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      modelSelection: selection, teamCredentialBindings: [sessionModelSelectionV2TeamBindingIntent(selection)],
    });
    const metadata = { modelSelectionIntentV2: retained };
    expect(resolvePublicSessionModelSelection({ sessionInput: input(retained), metadata })).toEqual(retained);
    if (deliveryMode === 'vendor-native') {
      expect(() => resolvePublicSessionModelSelection({ sessionInput: input(restored), metadata }))
        .toThrow(expect.objectContaining({ code: 'team_credential_provider_selection_not_current' }));
    } else {
      expect(resolvePublicSessionModelSelection({ sessionInput: input(restored), metadata })).toEqual(restored);
    }
    expect(() => resolvePublicSessionModelSelection({
      sessionInput: input(retained), metadata: { modelSelectionIntentV2: restored },
    })).toThrow(expect.objectContaining({ code: 'team_credential_provider_selection_not_current' }));
  });

  it.each(['child', 'local', 'server-only', 'authored-scope', 'authored-getter'])('preserves only actual host credential context through Session normalization (%s)', async kind => {
    let sourceCredentials = decodeStoredCredentials({ token: 'normalizer-fixture' });
    if (!sourceCredentials) throw new Error('Invalid stored credential fixture');
    const scope = { serverId: 'profile-normalizer', serverHttpBaseUrl: 'https://normalizer.example.test',
      requesterSession: { sessionId: 'session-1', homeServerIdentityId: 'srv_normalizer', attribution: {
        serverId: 'profile-normalizer', accountId: 'member', machineId: 'm1', installationId: 'install',
      } } };
    // Device settings I/O is the boundary; retained Home and exact profile
    // qualification still pass through their actual canonical owners.
    vi.spyOn(persistence, 'readSettingsWithServerProfileObservations').mockResolvedValue({ schemaVersion: 6, onboardingCompleted: true,
      servers: { 'profile-normalizer': { id: 'profile-normalizer', name: 'Normalizer',
        serverUrl: scope.serverHttpBaseUrl, webappUrl: scope.serverHttpBaseUrl, createdAt: 1, updatedAt: 1,
        homeConnectionDescriptor: { v: 1, homeServerIdentityId: 'srv_normalizer', canonicalServerUrl: scope.serverHttpBaseUrl,
          revision: 1, endpoints: [{ kind: 'https', url: scope.serverHttpBaseUrl }] },
      } } });
    if (kind === 'child') sourceCredentials = bindRequesterSessionCredentialScope(sourceCredentials, scope);
    if (kind === 'server-only') sourceCredentials = bindRequesterSessionCredentialScope(sourceCredentials, {
      serverId: scope.serverId, serverHttpBaseUrl: scope.serverHttpBaseUrl,
    });
    if (kind === 'authored-scope') sourceCredentials = { ...sourceCredentials, requesterSessionCredentialScope: scope };
    if (kind === 'authored-getter') Object.defineProperty(sourceCredentials, 'requesterSessionCredentialScope', { get: () => scope });
    const options = buildPluginHostSessionRuntimeOptions(buildPluginSessionBindingInput({ credentials: sourceCredentials }));
    const selected = readMcpExecutionSource({ credentials: options.credentials, localWorkflow: kind !== 'child',
      sessionId: 'session-1', machineId: 'm1', serverHttpBaseUrl: scope.serverHttpBaseUrl });
    if (kind !== 'child' && kind !== 'local') await expect(selected).rejects.toMatchObject({ code: 'agent_isolation_unavailable' });
    else if (kind === 'child') await expect(selected).resolves.toMatchObject({ kind: 'requester', identity: { kind: 'isolated' } });
    else await expect(selected).resolves.toEqual({ kind: 'local_user' });
  });
  it('rejects Pool origin containing private definition fields', () => {
    expect(() => buildPluginSessionBindingInput({
      credentials,
      placementOrigin: {
        kind: 'machine_pool',
        poolId: '0191f11b-4ab2-7ef2-8dd2-268abc9c191f',
        name: 'Private pool',
      },
    })).toThrow();
  });

  it('passes the rotated Account credential and its admitted scope to the Session runtime', () => {
    const encryption = { type: 'rotatedContent' as const, contentRoot: new Uint8Array(32).fill(17),
      recoveryLocator: new Uint8Array(32).fill(23) };
    const scope = { serverId: 'rotated-profile', serverHttpBaseUrl: 'https://rotated.example.test',
      requesterSession: { sessionId: 'rotated-session', attribution: {
        serverId: 'rotated-profile', accountId: 'owner', machineId: 'machine', installationId: 'installation',
      } } };
    const source = bindRequesterSessionCredentialScope({ token: 'rotated-fixture', encryption }, scope);
    const runtime = buildPluginHostSessionRuntimeOptions(buildPluginSessionBindingInput({ credentials: source }));
    expect(runtime.credentials.encryption).toEqual(encryption);
    expect(runtime.credentials.requesterSessionCredentialScope).toBe(source.requesterSessionCredentialScope);
    expect(() => buildPluginSessionBindingInput({ credentials: { token: source.token, encryption: {
      ...encryption, recoveryLocator: new Uint8Array(0),
    } } })).toThrow();
  });

  it('preserves historical Account custody for a rotated plugin launch credential', () => {
    const source = {
      token: 'historical-rotated-fixture',
      encryption: { type: 'rotatedContent' as const, contentRoot: new Uint8Array(32).fill(17),
        recoveryLocator: new Uint8Array(32).fill(21) },
      accountE2eeCustody: 'historical' as const,
    };
    const runtime = buildPluginHostSessionRuntimeOptions(buildPluginSessionBindingInput({ credentials: source }));
    expect(runtime.credentials).toMatchObject(source);
  });

  it('rejects malformed access instead of silently dropping creation authority', () => {
    expect(() => buildPluginSessionBindingInput({
      credentials, initialAccess: { grants: [], extra: true },
    })).toThrow();
  });

  it('rejects initial access on an existing Happier Session', () => {
    for (const context of [
      { initialAccess: { grants: [] } },
      { primaryTeamId: null },
      {
        teamCredentialBindings: [{
          v: 1, slot: { kind: 'provider_model' }, resourceId: 'resource-1', expectedResourceRevision: 1,
        }],
      },
    ]) {
      for (const attach of [{ existingSessionId: 'session-1' }, { sessionAttachFilePath: '/private/attach.json' }]) {
        expect(() => buildPluginSessionBindingInput({ credentials, ...context, ...attach })).toThrow();
      }
    }
  });

  it.each(['', 42, false, {}])('rejects malformed explicit Team context %j', (primaryTeamId) => {
    expect(() => buildPluginSessionBindingInput({ credentials, primaryTeamId })).toThrow();
  });

  it('preserves an initial title through the host runtime options', () => {
    const input = buildPluginSessionBindingInput({
      credentials,
      initialTitle: ' CLI live QA ',
    });
    const options = buildPluginHostSessionRuntimeOptions(input);

    expect(options).toMatchObject({ initialTitle: 'CLI live QA' });
  });

  it('preserves the exact Team credential binding into the host Session runtime', () => {
    const teamCredentialBinding = {
      v: 1 as const,
      slot: { kind: 'provider_model' as const },
      resourceId: 'resource-1',
      expectedResourceRevision: 3,
      deliveryMode: 'brokered' as const,
    };
    const input = buildPluginSessionBindingInput({
      credentials,
      teamCredentialBindings: [teamCredentialBinding],
    });

    expect(input.teamCredentialBindings).toEqual([teamCredentialBinding]);
    expect(buildPluginHostSessionRuntimeOptions(input).teamCredentialBindings)
      .toEqual([teamCredentialBinding]);
  });

  it('admits an attached Runner Team binding only with the host-scoped exact-binding authority', () => {
    const teamCredentialBinding = {
      v: 1 as const,
      slot: { kind: 'provider_model' as const },
      resourceId: 'resource-1',
      expectedResourceRevision: 3,
      deliveryMode: 'brokered' as const,
    };
    expect(buildPluginSessionBindingInput({
      credentials,
      existingSessionId: 'session-1',
      teamCredentialBindings: [teamCredentialBinding],
      allowAttachedTeamCredentialBinding: true,
    }).teamCredentialBindings).toEqual([teamCredentialBinding]);
  });
});
