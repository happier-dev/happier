import { describe, expect, it } from 'vitest';
import { SessionSpawnNewActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { createCliApprovalActionDeps } from './cliActionDeps';

describe('Session creation approval preview', () => {
  it('accepts authoring intent before placement selects an execution target', async () => {
    const deps = createCliApprovalActionDeps({ requesterSessionBootstrap: {
      attribution: { serverId: 'home', accountId: 'requester', machineId: 'machine', installationId: 'installation' },
      isCurrent: async () => true,
    } }, {
      approvalsStore: null, managedMachineReferences: async () => { throw new Error('unexpected_machine_reference_read'); },
      normalizeStringValue: value => typeof value === 'string' ? value : null,
      pluginInstallApprovalChangeServices: {}, readRecord: () => ({}),
      resolvePluginInstallWorkspaceRoot: async () => undefined,
      resolvePluginInstallRegistry: async () => ({ ok: true, registry: null }),
    });
    const input = SessionSpawnNewActionInputV2Schema.parse({ directory: { kind: 'path', path: '/repo' } });
    const preview = { actionId: 'session.spawn_new' as const, actionArgs: input, summary: 'Start Session' };
    await expect(deps.buildApprovalPreview!({ actionId: 'session.spawn_new', input,
      context: { surface: 'cli' }, defaultPreview: preview })).resolves.toEqual(preview);
  });
});
