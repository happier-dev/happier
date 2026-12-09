import { describe, expect, it, vi, beforeEach } from 'vitest';

import type { Credentials } from '@/persistence';

const readAgentCatalogSnapshotMock = vi.hoisted(() => vi.fn());

vi.mock('@/agent/catalog/snapshot', () => ({
  readAgentCatalogSnapshot: readAgentCatalogSnapshotMock,
}));

import { resolveSessionForkBackendTarget } from './backendTarget';

describe('resolveSessionForkBackendTarget', () => {
  const credentials = {
    token: 'token',
    encryption: { type: 'legacy', secret: new Uint8Array([1, 2, 3]) },
  } satisfies Credentials;

  beforeEach(() => {
    vi.clearAllMocks();
    readAgentCatalogSnapshotMock.mockReturnValue({
      agentDefinitionsById: new Map(),
      catalogEntriesById: {
        claude: { id: 'claude', cliSubcommand: 'claude' },
      },
    });
  });

  it('rejects the nested customAcp placeholder instead of resolving it as a configured backend', async () => {
    const result = await resolveSessionForkBackendTarget({
      credentials,
      parentMetadata: {
        flavor: 'acp:customAcp',
      },
    });

    expect(result).toEqual({
      ok: false,
      errorMessage: 'Session metadata missing agent flavor',
    });
  });

  it('resolves built-in fork targets from session metadata when no configured ACP backend is present', async () => {
    const result = await resolveSessionForkBackendTarget({
      credentials,
      parentMetadata: { flavor: 'claude' },
    });

    expect(result).toMatchObject({
      ok: true,
      catalogAgentId: 'claude',
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      agentHintAgentId: 'claude',
      backendTargetV2: {
        kind: 'backend',
        backendId: 'claude',
        sourceKind: 'built_in',
      },
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      replayFlavor: 'claude',
      metadataOverlay: {},
    });
  });

  it('resolves an installed external Agent from session metadata through the active catalog', async () => {
    const agentId = 'acme.agent/example';
    readAgentCatalogSnapshotMock.mockReturnValueOnce({
      agentDefinitionsById: new Map(),
      catalogEntriesById: {
        [agentId]: { id: agentId, cliSubcommand: 'acme-agent' },
      },
    });

    await expect(resolveSessionForkBackendTarget({
      credentials,
      parentMetadata: { flavor: agentId },
    })).resolves.toMatchObject({
      ok: true,
      catalogAgentId: agentId,
      agentTarget: { kind: 'agent', identity: { pluginId: 'acme.agent', localId: 'example' } },
      agentHintAgentId: agentId,
      backendTargetV2: {
        kind: 'backend',
        backendId: agentId,
        sourceKind: 'built_in',
      },
      backendTarget: { kind: 'builtInAgent', agentId },
      replayFlavor: agentId,
    });
  });

  it('rejects a parent whose canonical and rollback links require reconciliation before backend resolution', async () => {
    const result = await resolveSessionForkBackendTarget({
      credentials,
      parentMetadata: {
        flavor: 'opencode',
        externalSessionV1: {
          v: 1,
          agentId: 'opencode',
          machineId: 'machine_source',
          remoteSessionId: 'opencode_conflict',
          source: { kind: 'opencodeServer', directory: '/repo/current' },
          linkedAtMs: 1,
        },
        directSessionV1: {
          v: 1,
          providerId: 'opencode',
          machineId: 'machine_source',
          remoteSessionId: 'opencode_conflict',
          source: { kind: 'opencodeServer', directory: '/repo/stale' },
          linkedAtMs: 1,
        },
      },
    });

    expect(result).toEqual({
      ok: false,
      errorMessage: 'linked_session_reconciliation_required',
    });
  });

  it('fails closed when session metadata does not expose a known agent flavor', async () => {
    const result = await resolveSessionForkBackendTarget({
      credentials,
      parentMetadata: {},
    });

    expect(result).toEqual({
      ok: false,
      errorMessage: 'Session metadata missing agent flavor',
    });
  });
});
