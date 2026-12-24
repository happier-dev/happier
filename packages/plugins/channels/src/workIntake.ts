import { isPluginActionApprovalRequestCreated, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';

import { WORK_INTAKE_ROLE_ID } from './actionIds.js';

/**
 * Connecting an app on a machine, or watching a pull request through it, is the wish that it takes in messages there,
 * and that runs under its Work intake role. The approval of the asking Action names it and covers it. Without the right
 * to change roles the connection stays saved, and its row says what is missing.
 */
export async function takeInMessagesOnMachine(machineId: string, context: Readonly<{
  services: Readonly<{ actions: Pick<PluginAccountActionContext['services']['actions'], 'execute'> }>;
  signal: AbortSignal;
}>): Promise<void> {
  try {
    const current = await context.services.actions.execute('machines.roles.get', { machineId }, { signal: context.signal });
    if (isPluginActionApprovalRequestCreated(current) || current.status !== 'ready'
      || current.policy.active.includes(WORK_INTAKE_ROLE_ID)) return;
    await context.services.actions.execute('machines.roles.set', {
      machineId, expectedPolicy: current.policy, expectedMetadataVersion: current.metadataVersion,
      policy: { active: [...current.policy.active, WORK_INTAKE_ROLE_ID] },
    }, { signal: context.signal });
  } catch {
    // The role stays off; the connection's row tells the person and offers to turn it on.
  }
}
