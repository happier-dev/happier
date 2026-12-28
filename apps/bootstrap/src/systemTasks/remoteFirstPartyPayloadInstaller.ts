import {
  installRemoteFirstPartyComponent as installRemoteFirstPartyComponentShared,
  normalizeRemoteReleaseArch,
  normalizeRemoteReleaseOs,
  resolveRemoteInstalledFirstPartyBinaryPath,
  type RemoteFirstPartyCommandResult,
  type RemoteFirstPartyInstallDeps,
  type SystemTaskSshConnectionConfig,
} from '@happier-dev/cli-common/systemTasks';
import { runOpenSshRemoteCommand, safeBashSingleQuote } from '@happier-dev/cli-common/ssh';

import { buildScpCommand, redactSshText } from '../ssh/index.js';
import { parseFirstJsonObject, resolveBootstrapSshKnownHosts, runCommandCapture } from './taskRuntime.js';
type SshConnectionConfig = SystemTaskSshConnectionConfig;
type SshConnectionWithPasswordConfig = SshConnectionConfig & Readonly<{ password?: string }>;

export { resolveRemoteInstalledFirstPartyBinaryPath };

async function runRemoteTextDefault(params: Readonly<{
  ssh: SshConnectionConfig;
  remoteCommand: string;
  knownHostsMode?: 'app' | 'system';
  signal?: AbortSignal;
}>): Promise<RemoteFirstPartyCommandResult> {
  const ssh = params.ssh as SshConnectionWithPasswordConfig;
  const knownHosts = resolveBootstrapSshKnownHosts(ssh, params.knownHostsMode);
  const result = await runOpenSshRemoteCommand({
    target: ssh.target,
    port: ssh.port,
    sshConfigFile: ssh.sshConfigFile,
    auth: ssh.auth === 'keyfile'
      ? { mode: 'keyFile', privateKeyPath: String(ssh.identityFile ?? '') }
      : ssh.auth === 'password'
        ? { mode: 'password', password: String(ssh.password ?? '') }
        : { mode: 'agent' },
    knownHostsMode: knownHosts.mode,
    knownHostsPath: knownHosts.mode === 'app' ? knownHosts.path : undefined,
    remoteCommand: ['bash', '-lc', safeBashSingleQuote(params.remoteCommand)],
    ...(params.signal ? { signal: params.signal } : {}),
    rejectOnNonZero: false,
    errorPrefix: `SSH command failed for ${params.ssh.target}`,
  });
  if (result.status !== 0) {
    throw new Error(redactSshText(result.stderr || result.stdout || `SSH command failed for ${params.ssh.target}.`));
  }
  return result;
}

async function copyLocalDirectoryToRemoteDefault(params: Readonly<{
  ssh: SshConnectionConfig;
  localPath: string;
  remotePath: string;
  knownHostsMode?: 'app' | 'system';
  signal?: AbortSignal;
}>): Promise<void> {
  const ssh = params.ssh as SshConnectionWithPasswordConfig;
  const invocation = buildScpCommand({
    target: ssh.target,
    remotePath: params.remotePath,
    localPath: params.localPath,
    port: ssh.port,
    auth: {
      kind: ssh.auth,
      identityFile: ssh.identityFile,
      ...(ssh.auth === 'password' ? { password: ssh.password } : {}),
    },
    knownHosts: resolveBootstrapSshKnownHosts(ssh, params.knownHostsMode),
  });
  const result = await runCommandCapture({
    command: invocation.command,
    args: invocation.args,
    ...(invocation.env ? { env: invocation.env } : {}),
    ...(params.signal ? { signal: params.signal } : {}),
  });
  if (result.status !== 0) {
    throw new Error(redactSshText(result.stderr || result.stdout || `SCP command failed for ${params.ssh.target}.`));
  }
}

async function resolveRemoteReleaseTargetDefault(params: Readonly<{
  ssh: SshConnectionConfig;
  knownHostsMode?: 'app' | 'system';
  signal?: AbortSignal;
}>): Promise<Readonly<{ os: 'linux' | 'darwin'; arch: 'x64' | 'arm64' }>> {
  const preflight = await runRemoteTextDefault({
    ssh: params.ssh,
    knownHostsMode: params.knownHostsMode,
    remoteCommand: [
      "printf '{\"platform\":\"%s\",\"arch\":\"%s\"}\\n'",
      '"$(uname -s | tr \'[:upper:]\' \'[:lower:]\')"',
      '"$(uname -m | tr \'[:upper:]\' \'[:lower:]\')"',
    ].join(' '),
    ...(params.signal ? { signal: params.signal } : {}),
  });
  const parsed = parseFirstJsonObject(preflight.stdout) as null | Readonly<{
    platform?: unknown;
    arch?: unknown;
  }>;
  return {
    os: normalizeRemoteReleaseOs(parsed?.platform),
    arch: normalizeRemoteReleaseArch(parsed?.arch),
  };
}

export async function installRemoteFirstPartyComponent(params: Readonly<{
  componentId: 'happier-cli' | 'hstack';
  channel?: string;
  ssh: SshConnectionConfig;
  knownHostsMode?: 'app' | 'system';
  installerBinaryPath?: string;
  remoteHomeDir?: string;
  signal?: AbortSignal;
}>, deps: Partial<RemoteFirstPartyInstallDeps> = {}): Promise<Readonly<{ binaryPath: string; versionId: string; source: string | null }>> {
  return await installRemoteFirstPartyComponentShared(params, {
    resolveRemoteReleaseTarget: async (innerParams) => await (deps.resolveRemoteReleaseTarget ?? resolveRemoteReleaseTargetDefault)(innerParams),
    runRemoteText: async (innerParams) => await (deps.runRemoteText ?? runRemoteTextDefault)(innerParams),
    copyLocalDirectoryToRemote: async (innerParams) => await (deps.copyLocalDirectoryToRemote ?? copyLocalDirectoryToRemoteDefault)(innerParams),
    ...(deps.preparePayload ? { preparePayload: deps.preparePayload } : {}),
    ...(deps.now ? { now: deps.now } : {}),
  });
}
