import { posix } from 'node:path';
import { ExecFileTerminationError, execFileWithDeadline } from '@happier-dev/cli-common/process';
import { WORKSPACE_FILE_RPC_MAX_RESPONSE_UTF8_BYTES, type DaemonWorkspaceFileExecResult } from '@happier-dev/protocol/machines/workspaceFiles';
import { RpcError } from '@happier-dev/protocol/rpcErrors';
import { confineWorkspaceTargetPath } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemPathAuthorization';
import { workspaceTargetUnavailable, type WorkspaceChildProcess, type WorkspaceSource } from './workspaceSource';

const outputEnvelope = { exitCode: -2147483648, stdout: '', stderr: '', stdoutTruncated: false, stderrTruncated: false };
// Two tails share the reply budget. JSON can escape a captured byte as six bytes.
export const WORKSPACE_SHELL_OUTPUT_TAIL_BYTES = Math.floor(
  (WORKSPACE_FILE_RPC_MAX_RESPONSE_UTF8_BYTES - Buffer.byteLength(JSON.stringify(outputEnvelope))) / (2 * 6),
);

export async function executeWorkspaceShell(input: Readonly<{
  source: WorkspaceSource;
  rootPath: string;
  cwd?: string;
  command: string;
  signal: AbortSignal;
}>): Promise<DaemonWorkspaceFileExecResult> {
  const { source, rootPath, signal } = input;
  signal.throwIfAborted();
  if (source.kind !== 'target') throw workspaceTargetUnavailable();
  if (input.cwd && posix.isAbsolute(input.cwd)) throw new RpcError('Choose a directory relative to the workspace', 'path_not_allowed');
  const cwd = await confineWorkspaceTargetPath({ targetPath: input.cwd ?? '.', rootPath, facts: source, platform: 'linux' });
  if (!cwd.valid) throw new RpcError(cwd.error, cwd.errorCode);
  const command = await source.resolveExecutable('bash', {});
  if (!command) throw new RpcError('Shell is unavailable in the Session workspace', 'workspace_shell_unavailable');
  let child: WorkspaceChildProcess | undefined;
  const projectOutput = (exitCode: number, output: Partial<ReturnType<typeof readOutput>>) => ({
    exitCode, stdout: output.stdout?.toString() ?? '', stderr: output.stderr?.toString() ?? '',
    stdoutTruncated: output.stdoutTruncated === true, stderrTruncated: output.stderrTruncated === true,
  });
  try {
    const output = await execFileWithDeadline(command, ['-c', input.command], {
      cwd: cwd.resolvedPath, signal, encoding: 'utf8', inputBytes: Buffer.alloc(0),
      outputTailMaxBytes: WORKSPACE_SHELL_OUTPUT_TAIL_BYTES,
      spawnChild: (file, args) => (child = source.spawn({ command: file, args, cwd: cwd.resolvedPath })),
      terminateOnAbort: async () => { await child?.terminateTree(); },
    });
    return projectOutput(0, output);
  } catch (error) {
    if (error instanceof ExecFileTerminationError) throw error;
    signal.throwIfAborted();
    const output = readOutput(error);
    if (typeof output.code === 'number') return projectOutput(output.code, output);
    throw error;
  }
}

function readOutput(error: unknown): Partial<{
  code: number;
  stdout: Buffer | string;
  stderr: Buffer | string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
}> {
  if (!(error instanceof Error)) return {};
  const code: unknown = Reflect.get(error, 'code');
  const stdout: unknown = Reflect.get(error, 'stdout');
  const stderr: unknown = Reflect.get(error, 'stderr');
  return {
    ...(typeof code === 'number' ? { code } : {}),
    ...(typeof stdout === 'string' || Buffer.isBuffer(stdout) ? { stdout } : {}),
    ...(typeof stderr === 'string' || Buffer.isBuffer(stderr) ? { stderr } : {}),
    stdoutTruncated: Reflect.get(error, 'stdoutTruncated') === true,
    stderrTruncated: Reflect.get(error, 'stderrTruncated') === true,
  };
}
