import { INSTALLABLE_KEYS } from '@happier-dev/protocol/installables/keys';
// Same specifiers as the leaves this source replaced, so OS-boundary test doubles keep applying.
import { spawn } from 'child_process';
import { accessSync, closeSync, constants as fsConstants, existsSync, openSync, writeSync } from 'node:fs';
import { access, copyFile, symlink, lstat, mkdir, open, readdir, readFile, readlink, realpath, rename, rm, rmdir, stat, unlink, utimes, writeFile, type FileHandle } from 'fs/promises';
import path, { delimiter as PATH_DELIMITER } from 'node:path';

import { resolveWindowsCommandOnPath } from '@happier-dev/cli-common/process';
import { copyFileExclusiveWithReflink } from '@happier-dev/cli-common/scm/gitTemporaryIndex';
import { startDirectoryTopologyWatchers } from '@/integrations/watcher/startDirectoryTopologyWatcher';
import { startFileWatcher } from '@/integrations/watcher/startFileWatcher';
import { resolveCliRuntimeAssetPath } from '@/packagedRuntime/assets/resolveCliRuntimeAssetPath';
import { projectPath } from '@/projectPath';
import { requireJavaScriptRuntimeExecutable } from '@/packagedRuntime/js/requireJavaScriptRuntimeExecutable';
import { commitGuardedFileReplace } from '@/rpc/handlers/fileSystem/commitGuardedFileReplace';
import { applyBackgroundChildPriority, prepareBackgroundSpawn } from '@/processes/backgroundProcessPriority';
import { terminateProcessTree } from '@/processes/terminate/terminateProcessTree';
import { mapWithConcurrency } from '@/utils/async/mapWithConcurrency';
import { isBun } from '@/utils/runtime';

import type { WorkspaceChildProcess, WorkspaceSource } from './workspaceSource';

function withTreeTermination(child: ReturnType<typeof spawn>): WorkspaceChildProcess {
  return Object.assign(child, { terminateTree: () => terminateProcessTree(child) }) as unknown as WorkspaceChildProcess;
}

function isSafeCommandName(command: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(command);
}

/** PATH lookup on this Machine; the local source's executable resolution. */
export function resolveLocalExecutableOnPath(command: string, env: NodeJS.ProcessEnv): string | null {
  if (!isSafeCommandName(command)) return null;
  if (process.platform === 'win32') return resolveWindowsCommandOnPath(command, env);
  const pathRaw = typeof env.PATH === 'string' ? env.PATH.trim() : '';
  if (!pathRaw) return null;
  for (const dir of pathRaw.split(PATH_DELIMITER).map((entry) => entry.trim()).filter(Boolean)) {
    const candidate = path.join(dir, command);
    try {
      accessSync(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // Keep searching PATH entries.
    }
  }
  return null;
}

/**
 * Workspace bytes come only from regular files (directories keep their EISDIR
 * reads). A member can plant a FIFO or a device link in a folder this daemon
 * reads for other people; opening non-blocking and checking the opened handle
 * settles both as `workspace_file_not_regular` instead of parking a filesystem
 * thread on the FIFO or streaming an endless device into memory.
 */
async function openWorkspaceFile(target: string, options?: Readonly<{ noFollow?: boolean }>): Promise<FileHandle> {
  const handle = await open(target, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0)
    | (options?.noFollow ? fsConstants.O_NOFOLLOW ?? 0 : 0));
  try {
    const stats = await handle.stat();
    if (stats.isFile() || stats.isDirectory()) return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
  await handle.close();
  throw Object.assign(new Error('Workspace path is not a regular file'), { code: 'workspace_file_not_regular' });
}

const WINDOWS_CREATE_PROCESS_MAX_CHARS = 32_767;

function isExecutableFile(candidate: string, platform: NodeJS.Platform): boolean {
  if (platform === 'win32') return existsSync(candidate);
  try {
    accessSync(candidate, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function resolveLocalRipgrepBinaryPath(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const binaryName = platform === 'win32' ? 'rg.exe' : 'rg';
  const bundled = resolveCliRuntimeAssetPath('tools', 'unpacked', binaryName);
  if (isExecutableFile(bundled, platform)) return bundled;
  const projectBinary = path.resolve(path.join(projectPath(), 'tools', 'unpacked', binaryName));
  if (projectBinary !== bundled && isExecutableFile(projectBinary, platform)) return projectBinary;

  const onPath = resolveLocalExecutableOnPath('rg', env);
  if (onPath) return onPath;

  const commonPaths = platform === 'win32'
    ? ['C:\\Program Files\\ripgrep\\rg.exe', 'C:\\Program Files (x86)\\ripgrep\\rg.exe']
    : platform === 'darwin'
      ? ['/opt/homebrew/bin/rg', '/usr/local/bin/rg']
      : platform === 'linux'
        ? ['/usr/bin/rg', '/usr/local/bin/rg', '/opt/homebrew/bin/rg']
        : [];
  for (const candidate of commonPaths) {
    if (isExecutableFile(candidate, platform)) return candidate;
  }
  return null;
}

function windowsQuotedArgLength(arg: string): number {
  return arg && !/[ \t"]/.test(arg)
    ? arg.length
    : 2 + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1').length;
}

/**
 * Resolve a direct native rg invocation without spawning the Node launcher script
 * whenever the packaged/system rg binary is available and all operands fit in one
 * portable CreateProcessW command line. Multi-batch and empty-path requests
 * continue through ripgrep_launcher.cjs.
 */
function tryResolveDirectLocalRipgrepLaunch(
  request: Readonly<{ args: readonly string[]; paths?: readonly string[] }>,
  binaryPath: string | null,
): Readonly<{ command: string; args: readonly string[]; stdin?: string }> | null {
  if (!Array.isArray(request?.args)) return null;
  if (request.paths !== undefined && request.paths.length === 0) return null;
  if (!binaryPath) return null;

  // rg's pattern-file input accepts the same newline-separated regexes as -e.
  // Carry them on stdin, avoiding Windows escaping amplification.
  const patterns: string[] = [];
  const nativeArgs: string[] = [];
  let operands = false;
  for (let i = 0; i < request.args.length; i += 1) {
    const arg = request.args[i]!;
    if (arg === '--') operands = true;
    if (!operands && (arg === '-e' || arg === '--regexp') && i + 1 < request.args.length) {
      patterns.push(request.args[++i]!);
    } else if (!operands && arg.startsWith('--regexp=')) {
      patterns.push(arg.slice('--regexp='.length));
    } else {
      nativeArgs.push(arg);
    }
  }
  if (patterns.length > 0) nativeArgs.unshift('--file', '-');
  if (request.paths !== undefined) {
    if (!operands) nativeArgs.push('--');
    let commandLength = windowsQuotedArgLength(binaryPath) + 1;
    for (const arg of nativeArgs) commandLength += 1 + windowsQuotedArgLength(arg);
    for (const operand of request.paths) {
      commandLength += 1 + windowsQuotedArgLength(operand);
      if (commandLength > WINDOWS_CREATE_PROCESS_MAX_CHARS) return null;
    }
    nativeArgs.push(...request.paths);
  }

  return {
    command: binaryPath,
    args: nativeArgs,
    ...(patterns.length > 0 ? { stdin: `${patterns.join('\n')}\n` } : {}),
  };
}

/** This process's disk: today's native leaves, unchanged. */
export const localWorkspaceSource: WorkspaceSource = Object.freeze<WorkspaceSource>({
  kind: 'local' as const,
  id: 'local',
  filePublication: {
    async copyFileExclusive(from, to) {
      const { atime, mtime } = await stat(from);
      await copyFileExclusiveWithReflink(from, to, copyFile);
      return { atime, mtime };
    },
    setFileTimes: utimes,
    accessExecutable: target => access(target, fsConstants.X_OK),
    async openExclusiveFile(target) {
      const handle = await open(target, 'wx');
      try {
        const { mode } = await handle.stat();
        return {
          mode,
          async writeFrom(sourcePath, mode) {
            if (mode !== undefined) await handle.chmod(mode);
            await handle.writeFile(await readFile(sourcePath));
            await handle.sync();
          },
          close: () => handle.close(),
        };
      } catch (error) {
        await handle.close();
        await unlink(target);
        throw error;
      }
    },
  },
  stat: (target: string) => stat(target),
  lstat: (target: string) => lstat(target),
  async readdir(target, options) {
    const entries = await readdir(target, { withFileTypes: true });
    if (options?.fileStatConcurrency === undefined) return entries;
    return await mapWithConcurrency(entries, options.fileStatConcurrency, async (entry) =>
      entry.isFile() ? Object.assign(entry, { stats: await lstat(path.join(target, entry.name)) }) : entry);
  },
  realpath: (target: string) => realpath(target),
  readlink: (target: string) => readlink(target),
  readFile: async (target: string) => {
    const handle = await openWorkspaceFile(target);
    try { return await readFile(handle); } finally { await handle.close(); }
  },
  open: (target: string, options?: Readonly<{ noFollow?: boolean }>) => openWorkspaceFile(target, options),
  writeFile,
  mkdir: async (target: string, options?: Readonly<{ recursive?: boolean; mode?: number }>) => { await mkdir(target, options); },
  rmdir: target => rmdir(target),
  rename: (from: string, to: string) => rename(from, to),
  rm: (target: string, options?: Readonly<{ recursive?: boolean; force?: boolean }>) => rm(target, options),
  copyFile: (from: string, to: string) => copyFile(from, to),
  symlink: (target: string, path: string) => symlink(target, path),
  openWrite: (target: string, options?: Readonly<{ mode?: number }>) => {
    const descriptor = openSync(target, 'wx', options?.mode ?? 0o644);
    return {
      write: (bytes: Uint8Array) => { let offset = 0; while (offset < bytes.byteLength) offset += writeSync(descriptor, bytes, offset); },
      close: () => closeSync(descriptor),
    };
  },
  replaceFile: commitGuardedFileReplace as WorkspaceSource['replaceFile'],
  resolveExecutable: (command: string, env: NodeJS.ProcessEnv) => resolveLocalExecutableOnPath(command, env),
  spawn: (request) => {
    const env = (request.env ?? process.env) as NodeJS.ProcessEnv;
    const prepared = request.scheduling === 'background'
      ? prepareBackgroundSpawn({
        command: request.command,
        args: request.args,
        env,
        resolveExecutable: resolveLocalExecutableOnPath,
      })
      : { command: request.command, args: request.args };
    const child = spawn(prepared.command, [...prepared.args], {
      ...(request.cwd !== undefined ? { cwd: request.cwd } : {}),
      // Node accepts sparse child environments even when an app augments ProcessEnv.
      ...(request.env ? { env: request.env as NodeJS.ProcessEnv } : {}),
      stdio: ['pipe', request.stdoutFd ?? 'pipe', 'pipe'],
      windowsHide: true,
    });
    if (request.scheduling === 'background') {
      applyBackgroundChildPriority(child.pid, {
        env,
        resolveExecutable: resolveLocalExecutableOnPath,
      });
    }
    return withTreeTermination(child);
  },
  toolLaunch: async (request) => {
    if (request.tool === 'difftastic') {
      // Loaded on use: the difftastic integration graph must not load with every workspace consumer.
      return { command: await (await import('@/integrations/difftastic/index')).resolveDifftasticBinaryPath(), args: request.args };
    }
    const binaryPath = request.paths?.length === 0 ? null
      : resolveLocalRipgrepBinaryPath() ?? await (await import('@/packagedRuntime/installables/optionalRuntimes'))
        .ensureOptionalRuntime(INSTALLABLE_KEYS.RIPGREP);
    const direct = tryResolveDirectLocalRipgrepLaunch(request, binaryPath);
    if (direct) return direct;
    return {
      command: await requireJavaScriptRuntimeExecutable({ isBunRuntime: isBun(), targetLabel: 'ripgrep launcher' }),
      args: [resolveCliRuntimeAssetPath('scripts', 'ripgrep_launcher.cjs'), '--stdin'],
      // Payload size is governed by the caller, never an OS argv limit.
      stdin: JSON.stringify({ args: request.args, ...(request.paths ? { paths: request.paths } : {}), ...(binaryPath ? { binaryPath } : {}) }),
    };
  },
  watchTree: (targets, options) => startDirectoryTopologyWatchers(targets, options),
  watchFile: (target, onChange, options) => startFileWatcher(target, onChange, options),
});
