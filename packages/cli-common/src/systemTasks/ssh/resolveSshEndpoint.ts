import { runOpenSshCommand } from '../../ssh/openSshRunner.js';
import { normalizeOpenSshDestination } from '../../ssh/openSshTransport.js';

import { sshCommandFailure } from './sshCommandFailure.js';

export async function resolveSshEndpoint(params: Readonly<{
  ssh: Readonly<{ target: string; port?: number; sshConfigFile?: string }>;
  signal?: AbortSignal;
}>): Promise<Readonly<{ target: string; host: string; port?: number }>> {
  const { target, host, port } = normalizeOpenSshDestination(params.ssh);
  if (!host) throw new Error('Missing required SSH host.');
  const configFile = params.ssh.sshConfigFile?.trim();
  let result: Awaited<ReturnType<typeof runOpenSshCommand>>;
  try {
    result = await runOpenSshCommand({
      command: 'ssh',
      args: ['-G', ...(configFile ? ['-F', configFile] : []), ...(port ? ['-p', String(port)] : []), '--', target],
      signal: params.signal, timeoutMs: null, rejectOnNonZero: false,
      errorPrefix: 'SSH configuration failed',
    });
  } catch (error) {
    params.signal?.throwIfAborted();
    throw sshCommandFailure(error instanceof Error ? error : '');
  }
  if (result.status !== 0) {
    const { status, stdout, stderr } = result;
    throw sshCommandFailure(stderr ?? '', typeof status === 'number'
      ? { status, stdout: stdout ?? '', stderr: stderr ?? '' }
      : undefined);
  }

  const settings = new Map<string, string>();
  for (const line of String(result.stdout ?? '').split(/\r?\n/u)) {
    const match = /^(hostname|port)\s+(\S+)$/iu.exec(line.trim());
    if (match) settings.set(match[1]!.toLowerCase(), match[2]!);
  }
  const configPort = Number(settings.get('port'));
  const endpointPort = port ?? (Number.isFinite(configPort) && configPort > 0 ? configPort : undefined);
  return { target, host: settings.get('hostname') ?? host, port: endpointPort };
}
