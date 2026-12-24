import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { expect, it } from 'vitest';

import { projectWorkspaceSyncRpcError } from './workspaceSyncRpcErrors';

// The asking computer reads this to tell a definite failure from an unconfirmed one.
it('keeps the target\'s word that a failed preparation wrote nothing', () => {
  const failure = Object.assign(new Error('Files never arrived'), { code: 'target_bootstrap_offline' });
  const project = (error: Error) => projectWorkspaceSyncRpcError(error, RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE);

  expect(project(failure)).not.toHaveProperty('effectAttempted');
  expect(project(Object.assign(failure, { effectAttempted: false })))
    .toMatchObject({ rpcErrorCode: 'target_bootstrap_offline', effectAttempted: false });
});
