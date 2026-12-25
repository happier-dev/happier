import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { createOwnerMachineRpcTestClient } from '@/rpc/handlers/encryptedRpc.testkit';
import { registerMachineRpcHandlers, type MachineRpcLifecycleRegistration } from './rpcHandlers';

describe('machine agent install job transport', () => {
  let home = '';
  let envScope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'PATH']);
  let call: ReturnType<typeof createOwnerMachineRpcTestClient>['call'];
  let registration: MachineRpcLifecycleRegistration;

  beforeEach(async () => {
    home = await createTempDir('happier-machine-agent-install-jobs-');
    envScope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'PATH']);
    envScope.patch({ HAPPIER_HOME_DIR: home, PATH: '' });
    reloadConfiguration();
    ({ call } = createOwnerMachineRpcTestClient({
      machineId: 'machine-install-jobs',
      registerHandlers: (rpcHandlerManager, filesystemEffectAdmission) => {
        registration = registerMachineRpcHandlers({
          rpcHandlerManager,
          deps: { filesystemEffectAdmission },
          handlers: {
            spawnSession: async () => ({ type: 'success', sessionId: 'unused' }),
            stopSession: async () => ({ status: 'not_found' }),
            requestShutdown: () => {},
          },
        });
      },
    }));
  });

  afterEach(async () => {
    await registration?.dispose();
    envScope.restore();
    reloadConfiguration();
    await removeTempDir(home);
  });

  it('exposes the daemon job inventory through the real machine RPC registration', async () => {
    await expect(call(RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST, {})).resolves.toEqual({ ok: true, jobs: [] });
  });

  it('rejects invalid start/read/cancel/list requests before reaching the job owner', async () => {
    for (const method of [
      RPC_METHODS.DAEMON_AGENTS_INSTALL_START,
      RPC_METHODS.DAEMON_AGENTS_INSTALL_READ,
      RPC_METHODS.DAEMON_AGENTS_INSTALL_CANCEL,
      RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST,
    ]) {
      await expect(call(method, { callerCommand: 'unsafe' })).resolves.toMatchObject({ ok: false, errorCode: 'invalid_request' });
    }
    await expect(call(RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST, {})).resolves.toEqual({ ok: true, jobs: [] });
  });
});
