import { describe, expect, it } from 'vitest';
import { BUILT_IN_ROLES_V1 } from '../../prompts/roles/builtInRolesV1.js';
import {
  writeSessionRoleConfigurationV1ToMetadata,
  writeSessionRoleIdV1ToMetadata,
} from '../../prompts/roles/sessionRolesSnapshot.js';
import { createWorkflowMaterializationHostV1 } from './workflowMaterializationHost.js';

describe('Workflow materialization Session write policy', () => {
  it.each(['allow', 'deny'] as const)('uses retained Role policy (%s) when the Account Role source is unavailable', async workspaceWrites => {
    const roleId = 'retained-role';
    const metadata = writeSessionRoleIdV1ToMetadata(writeSessionRoleConfigurationV1ToMetadata({}, {
      overrides: {},
      sessionRoles: { [roleId]: { ...BUILT_IN_ROLES_V1.builder, roleId, workspaceWrites } },
      notes: '',
    }), roleId);
    const host = createWorkflowMaterializationHostV1({
      serverId: 'home',
      isHomeEquivalent: () => true,
      readAuthorizedSession: async sessionId => sessionId === 'fixer'
        ? { target: { sessionId }, machineId: 'machine', metadata }
        : null,
      readRoleSelection: async () => { throw new Error('role_source_unavailable'); },
      readLaunchProfile: async () => null,
      readWorkflowDefinition: async () => null,
      callMachineAction: async () => { throw new Error('unexpected_machine_call'); },
    });

    const materialization = await host({ machineId: 'machine', directory: '/project' });
    expect(await materialization.effects.readSessionWorkspaceWrites?.('fixer')).toBe(workspaceWrites);
  });
});
