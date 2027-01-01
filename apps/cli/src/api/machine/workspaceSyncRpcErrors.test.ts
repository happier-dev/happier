import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { expect, it } from 'vitest';

import { MachineCarrierError } from '@/daemon/peer/iroh/machineCarrier';
import { WorkspaceSyncPreparationRefusal } from '@/workspaces/sync/workspaceSyncRelationshipOwner';

import { projectWorkspaceSyncRpcError } from './workspaceSyncRpcErrors';

// The asking computer reads this to tell a definite failure from an unconfirmed one.
it('keeps the target\'s word that a failed preparation wrote nothing', () => {
  const failure = Object.assign(new Error('Files never arrived'), { code: 'target_bootstrap_offline' });
  const project = (error: Error) => projectWorkspaceSyncRpcError(error, RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE);

  expect(project(failure)).not.toHaveProperty('effectAttempted');
  expect(project(Object.assign(failure, { effectAttempted: false })))
    .toMatchObject({ rpcErrorCode: 'target_bootstrap_offline', effectAttempted: false });
});

it('tells the asking computer where earlier files of the folder wait', () => {
  const waiting = Object.assign(new Error('They are in /home/me/project-before.'), { code: 'workspace_previous_files_set_aside' });

  expect(projectWorkspaceSyncRpcError(waiting, RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_RELEASE))
    .toMatchObject({ rpcErrorCode: 'workspace_previous_files_set_aside', message: 'They are in /home/me/project-before.' });
});

it('keeps the authenticated endpoint refusal through relationship cleanup', () => {
  const carrier = new MachineCarrierError('transport_identity_mismatch', 'The Machine endpoint did not match');
  const failure = new WorkspaceSyncPreparationRefusal(carrier.code, carrier);
  expect(projectWorkspaceSyncRpcError(failure, RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIP_CREATE))
    .toMatchObject({
      rpcErrorCode: 'transport_identity_mismatch',
      failureCause: { errorCode: 'transport_identity_mismatch' },
    });
});
