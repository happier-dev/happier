import { systemTasks } from '@happier-dev/cli-common';
import { reportTempDirCleanupFailure } from '@happier-dev/cli-common/tempDirOwnership';
import { SSH_TUNNEL_SYSTEM_TASK_KIND_IDS, SSH_TUNNEL_SYSTEM_TASK_KINDS } from '@happier-dev/protocol/ssh/tunnels';
import { SYSTEM_TASK_PROTOCOL_VERSION, SystemTaskResultSchema, type SystemTaskJsonObject } from '@happier-dev/protocol/system/tasks/spec';
import { runLocalHappierJsonCommand } from '../happierCli.js';

/** The installed CLI owns tunnel tasks and daemon selection; hsetup only bridges the process boundary. */
export function createDaemonSshTunnelRegistryEntries(): systemTasks.SystemTaskRegistryEntry[] {
  return SSH_TUNNEL_SYSTEM_TASK_KIND_IDS.map((kind) => ({
    kind,
    handler: systemTasks.createExecutionRunnerFromKind({
      async run(ctx) {
        let params = ctx.params;
        let cleanup: (() => Promise<void>) | undefined;
        if (kind === SSH_TUNNEL_SYSTEM_TASK_KINDS.ensure && params && typeof params === 'object' && !Array.isArray(params)) {
          const request = params as SystemTaskJsonObject;
          const ssh = request.ssh;
          if (ssh && typeof ssh === 'object' && !Array.isArray(ssh) && 'identityPrivateKey' in ssh) {
            const { identityPrivateKey, ...settings } = ssh as SystemTaskJsonObject;
            let connection: SystemTaskJsonObject = settings;
            if (connection.auth === 'keyfile' && !connection.identityFile
                && typeof identityPrivateKey === 'string' && identityPrivateKey.trim()) {
              const materialized = await systemTasks.materializeSshIdentityPrivateKeyToTempFile({ privateKey: identityPrivateKey });
              cleanup = materialized.cleanup;
              connection = { ...connection, identityFile: materialized.identityFilePath };
            }
            params = { ...request, ssh: connection };
          }
        }
        try {
          const result = SystemTaskResultSchema.parse(await runLocalHappierJsonCommand({
            args: ['daemon', 'system-task', '--json'],
            stdinText: JSON.stringify({ protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION, kind, params }),
            signal: ctx.signal,
            allowJsonFailure: true,
          }));
          if (!result.ok) throw new systemTasks.SystemTaskExecutionError(result.error.code, result.error.message);
          return result.data ?? null;
        } finally {
          if (cleanup) await cleanup().catch(reportTempDirCleanupFailure);
        }
      },
    }),
  }));
}
