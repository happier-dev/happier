import { describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { QualifiedConnectedAccountGroupV4Schema, QualifiedConnectedAccountListResponseV4Schema } from '@happier-dev/protocol';
import { createSpawnBindingAccountApi } from '../spawnBindingAccountApi';

import { isExecutionRunConnectedServiceGenerationCurrent, readExecutionRunConnectedServiceGenerationCurrent } from './executionRunGenerationAdmission';
import { ConnectedServiceRuntimeRegistry } from '../runtimeRegistry/registry';
import { parseConnectedServiceProjectionSnapshot } from '../accountGroups/generation/connectedServiceProjectionSnapshot';

const projection = {
  groups: [{ serviceId: 'openai-codex', groupId: 'default', activeProfileId: 'work', generation: 4 }],
  credentialRevisions: [{ serviceId: 'openai-codex', profileId: 'work', credentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb' }],
  resolveCredentialRevision: (_serviceId: string, _profileId: string) => 'csr_bbbbbbbbbbbbbbbbbbbbbb',
} as any;

describe('isExecutionRunConnectedServiceGenerationCurrent', () => {
  it('reads qualified plugin credential generations through the selected requester Account', async () => {
    const service = { pluginId: 'acme.project-launch', localId: 'upstream' };
    const serviceId = 'acme.project-launch/upstream';
    const revision = 'csr_0123456789ABCDEFGHJKMNPQRS';
    let currentRevision = revision;
    // Only Home HTTP is substituted; the qualified API parses the real response.
    const get = vi.spyOn(axios, 'get').mockImplementation(async (_url, config) => {
      expect(config?.headers?.Authorization).toBe('Bearer guest-token');
      return { status: 200, data: QualifiedConnectedAccountListResponseV4Schema.parse({ service, accounts: [{
        ref: { service, accountId: 'guest-profile' }, status: 'connected', authenticationModeId: 'token',
        revisionSemantics: 'revisioned', credentialRevision: currentRevision, configurationReady: true,
        configurationRevision: null, scopes: [],
      }] }) };
    });
    try {
      const registry = new ConnectedServiceRuntimeRegistry();
      const target = { ...registry.registerRunTarget({ runKey: 'guest-run', pid: process.pid,
        materializationKey: 'guest-run', connectedServicesBindingsRaw: null, connectedServiceSelectionsEnv: {} }),
        activeBindings: [{ serviceId, groupId: null, groupGeneration: null, profileId: 'guest-profile', credentialRevision: revision }] };
      const input = { runId: 'guest-run', target, api: createSpawnBindingAccountApi({ token: 'guest-token' }) };
      expect(await readExecutionRunConnectedServiceGenerationCurrent(input)).toEqual({ ok: true, current: true });
      currentRevision = 'csr_1123456789ABCDEFGHJKMNPQRS';
      expect(await readExecutionRunConnectedServiceGenerationCurrent(input)).toEqual({ ok: true, current: false });
      get.mockRejectedValue(Object.assign(new Error('Home unreachable'), { code: 'ECONNREFUSED' }));
      expect(await readExecutionRunConnectedServiceGenerationCurrent(input)).toMatchObject({ ok: false, failureCause: { errorCode: 'ECONNREFUSED' } });
    } finally { get.mockRestore(); }
  });
  it('distinguishes removing the last account from switching accounts during start', async () => {
    const service = { pluginId: 'acme.project-launch', localId: 'upstream' };
    const revision = 'csr_0123456789ABCDEFGHJKMNPQRS';
    const group = QualifiedConnectedAccountGroupV4Schema.parse({
      v: 1, ref: { service, groupId: 'pool' }, incarnation: 'pool-row', displayName: 'Pool',
      activeConnectedAccountId: 'replacement', generation: 8, runtimeStateRevision: 0, policy: { autoSwitch: true },
      state: {}, createdAt: 1, updatedAt: 1, members: [
        { v: 1, connectedAccountId: 'replacement', state: {}, createdAt: 1, updatedAt: 1 },
      ],
    });
    let currentGroup = group;
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      expect(config?.headers?.Authorization).toBe('Bearer guest-token');
      return { status: 200, data: url.includes('/qualified/group?') ? { group: currentGroup } : { service, accounts: [] } };
    });
    try {
      const registry = new ConnectedServiceRuntimeRegistry();
      const target = { ...registry.registerRunTarget({ runKey: 'guest-run', pid: process.pid,
        materializationKey: 'guest-run', connectedServicesBindingsRaw: null, connectedServiceSelectionsEnv: {} }),
        activeBindings: [{ serviceId: 'acme.project-launch/upstream', groupId: 'pool', groupGeneration: 7,
          profileId: 'previous', credentialRevision: revision }] };
      const input = { runId: 'guest-run', target, api: createSpawnBindingAccountApi({ token: 'guest-token' }) };
      expect(await readExecutionRunConnectedServiceGenerationCurrent(input)).toEqual({ ok: true, current: false, personalPoolChanged: true });
      currentGroup = { ...group, activeConnectedAccountId: null, generation: 9, members: [] };
      expect(await readExecutionRunConnectedServiceGenerationCurrent(input))
        .toEqual({ ok: true, current: false, refusal: 'no_eligible_member' });
    } finally { get.mockRestore(); }
  });

  it('accepts only the exact materialized group generation and credential revision', () => {
    const target = {
      materializationKey: 'run-1',
      activeBindings: [{
        serviceId: 'openai-codex', groupId: 'default', profileId: 'work',
        groupGeneration: 4, credentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb',
      }],
    } as any;
    expect(isExecutionRunConnectedServiceGenerationCurrent({ runId: 'run-1', target, projection })).toBe(true);
    expect(isExecutionRunConnectedServiceGenerationCurrent({
      runId: 'run-1',
      target: { ...target, activeBindings: [{ ...target.activeBindings[0], groupGeneration: 3 }] },
      projection,
    })).toBe(false);
  });

  it('rejects a direct profile after its credential revision changes', () => {
    expect(isExecutionRunConnectedServiceGenerationCurrent({
      runId: 'run-direct',
      target: {
        materializationKey: 'run-direct',
        activeBindings: [{
          serviceId: 'openai-codex', groupId: null, profileId: 'work',
          groupGeneration: null, credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
        }],
      } as any,
      projection,
    })).toBe(false);
  });

  it.each(['direct', 'brokered'] as const)('checks only locally materialized profiles for an admitted %s Team route', deliveryMode => {
    const registry = new ConnectedServiceRuntimeRegistry();
    const bindings = { v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': {
      source: 'team_resource', resourceId: 'resource', deliveryMode,
      ...(deliveryMode === 'direct' ? { disclosedMember: {
        service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'team-source',
      } } : {}),
    } } } as const;
    const target = registry.registerRunTarget({ runKey: 'team-run', pid: process.pid, agentId: 'codex',
      materializationKey: 'team-run', connectedServicesBindingsRaw: bindings, connectedServiceSelectionsEnv: {} });
    const emptyProjection = parseConnectedServiceProjectionSnapshot({ connectedServicesV2: [], connectedServiceCredentialRevisionsV1: [] });
    expect(isExecutionRunConnectedServiceGenerationCurrent({ runId: 'team-run', target, projection: emptyProjection })).toBe(true);
    expect(isExecutionRunConnectedServiceGenerationCurrent({ runId: 'another-run', target, projection: emptyProjection })).toBe(false);
    for (const raw of [null, { v: 2, bindingsByServiceId: {} }, { v: 2, bindingsByServiceId: {
      'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: 'unmaterialized' },
    } }]) {
      const unproven = registry.registerRunTarget({ runKey: 'team-run', pid: process.pid,
        materializationKey: 'team-run', connectedServicesBindingsRaw: raw, connectedServiceSelectionsEnv: {} });
      expect(isExecutionRunConnectedServiceGenerationCurrent({ runId: 'team-run', target: unproven, projection: emptyProjection })).toBe(false);
    }
    const mixed = registry.registerRunTarget({ runKey: 'team-run', pid: process.pid, materializationKey: 'team-run',
      connectedServicesBindingsRaw: { ...bindings, bindingsByServiceId: { ...bindings.bindingsByServiceId,
        'happier.agent.claude/anthropic': { source: 'connected', selection: 'profile', profileId: 'local' },
      } }, connectedServiceSelectionsEnv: {} });
    expect(isExecutionRunConnectedServiceGenerationCurrent({ runId: 'team-run', target: mixed, projection: emptyProjection })).toBe(false);
  });
});
