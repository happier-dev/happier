import { chmod, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parseHomeRelayAccessRecord, readHomeRelayAccessRecord, type LocalRelayAccessConfig, type RelayAccessConfig } from '@happier-dev/cli-common/relayAccess';
import type { RelayAccessTaskTarget, SystemTaskSshConnectionConfig } from '@happier-dev/cli-common/systemTasks';

type RemoteTextResult = Readonly<{
  status: number;
  stdout: string;
  stderr: string;
}>;

export type RelayAccessConfigStore = Readonly<{
  readConfig: (params: Readonly<{ target: RelayAccessTaskTarget }>) => Promise<LocalRelayAccessConfig | null>;
  writeConfig: (params: Readonly<{ target: RelayAccessTaskTarget; config: RelayAccessConfig | null; route?: LocalRelayAccessConfig['route'] }>) => Promise<void>;
}>;

type RelayAccessConfigStoreSshDeps = Readonly<{
  runRemoteText: (params: Readonly<{ ssh: SystemTaskSshConnectionConfig; remoteCommand: string }>) => Promise<RemoteTextResult>;
  copyLocalFileToRemote: (params: Readonly<{ ssh: SystemTaskSshConnectionConfig; localPath: string; remotePath: string }>) => Promise<void>;
}>;

const REMOTE_CONFIG_DIR = '$HOME/.happier/relay/access';
const REMOTE_CONFIG_PATH = '$HOME/.happier/relay/access/local.json';

function resolveConfigPathForLocalMachine(happyHomeDir: string): Readonly<{ dir: string; path: string }> {
  const dir = join(happyHomeDir, 'relay', 'access');
  return {
    dir,
    path: join(dir, 'local.json'),
  };
}

function stringifyPersistedRelayAccessConfig(config: RelayAccessConfig, route: LocalRelayAccessConfig['route']): string {
  return `${JSON.stringify({ ...config, ...(route ? { route } : {}) }, null, 2)}\n`;
}

export function createRelayAccessConfigStore(params: Readonly<{
  resolveHappyHomeDir: () => string;
  ssh?: RelayAccessConfigStoreSshDeps;
}>): RelayAccessConfigStore {
  const resolveHappyHomeDir = params.resolveHappyHomeDir;

  return {
    readConfig: async ({ target }) => {
      if (target.kind !== 'ssh') {
        return await readHomeRelayAccessRecord(resolveHappyHomeDir());
      }

      if (!params.ssh) return null;
      const result = await params.ssh.runRemoteText({
        ssh: target.ssh,
        // A file that is there but cannot be read has to fail, not to look absent.
        remoteCommand: `if test -e ${REMOTE_CONFIG_PATH}; then cat ${REMOTE_CONFIG_PATH}; fi`,
      });
      if (result.status !== 0) throw new Error(result.stderr.trim() || 'SSH command failed');
      return await parseHomeRelayAccessRecord(result.stdout);
    },

    writeConfig: async ({ target, config, route }) => {
      if (target.kind !== 'ssh') {
        const happyHomeDir = resolveHappyHomeDir();
        const { dir, path } = resolveConfigPathForLocalMachine(happyHomeDir);
        if (!config) {
          await rm(path, { force: true });
          return;
        }

        await mkdir(dir, { recursive: true, mode: 0o700 });
        await writeFile(path, stringifyPersistedRelayAccessConfig(config, route), { encoding: 'utf8', mode: 0o600 });
        await chmod(path, 0o600).catch(() => undefined);
        return;
      }

      if (!params.ssh) {
        throw new Error('ssh relay access requires ssh dependencies');
      }

      if (!config) {
        await params.ssh.runRemoteText({
          ssh: target.ssh,
          remoteCommand: `rm -f ${REMOTE_CONFIG_PATH}`,
        });
        return;
      }

      const tmpRoot = await mkdtemp(join(tmpdir(), 'hsetup-relay-access-'));
      const localPath = join(tmpRoot, 'local.json');
      try {
        await writeFile(localPath, stringifyPersistedRelayAccessConfig(config, route), { encoding: 'utf8', mode: 0o600 });
        await chmod(localPath, 0o600).catch(() => undefined);

        await params.ssh.runRemoteText({
          ssh: target.ssh,
          remoteCommand: `mkdir -p ${REMOTE_CONFIG_DIR} && chmod 700 $HOME/.happier $HOME/.happier/relay ${REMOTE_CONFIG_DIR} || true`,
        });

        await params.ssh.copyLocalFileToRemote({
          ssh: target.ssh,
          localPath,
          remotePath: REMOTE_CONFIG_PATH,
        });

        await params.ssh.runRemoteText({
          ssh: target.ssh,
          remoteCommand: `chmod 600 ${REMOTE_CONFIG_PATH} || true`,
        });
      } finally {
        await rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
      }
    },
  };
}
