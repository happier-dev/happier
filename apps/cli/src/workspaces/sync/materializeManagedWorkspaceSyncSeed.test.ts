import { execFile as execFileCallback, spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { once } from 'node:events';
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { Duplex } from 'node:stream';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it } from 'vitest';
import { safeBashSingleQuote } from '@happier-dev/cli-common/ssh';
import { ManagedMachineControllerError } from '@happier-dev/cli-common/machines/managed';
import { computeWorkspaceSyncPolicyDigest, type WorkspaceContentPolicyV1 } from '@happier-dev/protocol';
import type { WorkspaceManifest } from '@happier-dev/protocol/workspaces/manifestSchema';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm/operationError';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { prepareSessionTargetWorkspace, projectSessionTargetLaunchFailure } from '@/daemon/spawn/prepareSessionTargetPlacement';

import { createScmBackendRegistry } from '@/scm/registry';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { resolveNativeCustodyTarget } from '@/test-setup';
import { createDeferred } from '@/testkit/async/deferred';
import { createLocalScmRepositoryFixture, runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';
import { createGitScmBackendRuntimeRegistration } from '../../../../../packages/plugins/scm-git/src/backend';
import type { ActionOperationProgressUpdate } from '@/daemon/actionOperations/actionOperationTypes';

import { materializeManagedWorkspaceSyncSeed, type ManagedWorkspaceSyncSeedTarget } from './materializeManagedWorkspaceSyncSeed';

const execFile = promisify(execFileCallback);
const { executablePath: helperPath } = resolveNativeCustodyTarget(resolve('.'));

function createContentPolicy(fields: Pick<WorkspaceContentPolicyV1, 'extraIgnorePatterns' | 'contentOnly'>): WorkspaceContentPolicyV1 {
  const policy = { v: 1 as const, selection: 'git_worktree' as const, extraIncludePatterns: [], ...fields };
  return { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) };
}

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true }))); });

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'managed-workspace-seed-'));
  directories.push(root);
  const source = join(root, 'source');
  await mkdir(source);
  // Only the provider's command/file transport is substituted. Every selection,
  // Git export and materialization step runs through the real workspace owners.
  const target = {
    exec: async (command, signal) => {
      signal.throwIfAborted();
      try {
        const result = await execFile('/bin/sh', ['-c', command], { signal, env: { ...process.env, PATH: '/usr/bin:/bin' } });
        return { status: 0, stdout: result.stdout, stderr: result.stderr };
      } catch (error) {
        const result = error as Error & { code?: number; stdout?: string; stderr?: string };
        return { status: typeof result.code === 'number' ? result.code : 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
      }
    },
    helperPath,
    openChannel(argv: readonly string[], signal: AbortSignal) {
      const child = spawn(argv[0]!, argv.slice(1), { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, PATH: '/usr/bin:/bin' } });
      const channel = Duplex.from({ readable: child.stdout, writable: child.stdin });
      const abort = () => child.stdin.end();
      signal.addEventListener('abort', abort, { once: true });
      child.once('close', () => signal.removeEventListener('abort', abort));
      child.once('error', error => channel.destroy(error));
      return channel;
    },
  } satisfies ManagedWorkspaceSyncSeedTarget;
  return { root, source, target, targetPath: join(root, 'guest', 'project'), signal: new AbortController().signal };
}

describe.skipIf(process.platform === 'win32')('managed target workspace seed', () => {
  it('delivers a 200-file tree with one guest stream and a constant number of guest calls', async () => {
    const f = await fixture();
    for (let index = 0; index < 40; index++) {
      const directory = join(f.source, `folder-${index}`);
      await mkdir(directory);
      await Promise.all(Array.from({ length: 5 }, (_, file) => writeFile(join(directory, `file-${file}`), `${index}:${file}`)));
    }
    let commands = 0;
    let streams = 0;
    const target = {
      ...f.target,
      exec: async (...args: Parameters<typeof f.target.exec>) => { commands++; return await f.target.exec(...args); },
      openChannel: (...args: Parameters<typeof f.target.openChannel>) => { streams++; return f.target.openChannel(...args); },
    };
    const result = await materializeManagedWorkspaceSyncSeed({ ...f, target, sourcePath: f.source,
      activeServerDir: f.root, registry: createScmBackendRegistry([]) });
    expect(await readFile(join(result.targetRoot, 'folder-39', 'file-4'), 'utf8')).toBe('39:4');
    expect({ commands, streams }).toEqual({ commands: 1, streams: 1 });
  });

  it('streams plain-folder seeds directly without /tmp staging and compresses remote SSH targets with gzip', async () => {
    const f = await fixture();
    await mkdir(join(f.source, 'src'));
    await writeFile(join(f.source, 'src', 'index.ts'), 'export const value = 42;\n'.repeat(200));
    await writeFile(join(f.source, 'ignored.log'), 'do not copy\n');

    const beforeTmpEntries = new Set((await readdir(tmpdir())).filter(name => name.startsWith('happier-managed-seed-')));
    let commands = 0;
    let streams = 0;
    let sawTempStagingDir = false;
    let capturedUnpackArgv: readonly string[] = [];
    const firstChunks: Buffer[] = [];

    const target: ManagedWorkspaceSyncSeedTarget = {
      transportKind: 'ssh',
      helperPath,
      exec: async (...args) => { commands++; return await f.target.exec(...args); },
      openChannel: (argv, signal) => {
        streams++;
        capturedUnpackArgv = argv;
        const inner = f.target.openChannel(argv, signal);
        const origWrite = inner.write.bind(inner);
        inner.write = ((chunk: unknown, ...rest: unknown[]) => {
          if (firstChunks.length === 0 && Buffer.isBuffer(chunk)) firstChunks.push(Buffer.from(chunk));
          return (origWrite as (...args: unknown[]) => boolean)(chunk, ...rest);
        }) as typeof inner.write;
        void readdir(tmpdir()).then(entries => {
          if (entries.some(name => name.startsWith('happier-managed-seed-') && !beforeTmpEntries.has(name))) {
            sawTempStagingDir = true;
          }
        });
        return inner;
      },
    };

    const result = await materializeManagedWorkspaceSyncSeed({
      ...f,
      target,
      sourcePath: f.source,
      activeServerDir: f.root,
      registry: createScmBackendRegistry([]),
      contentPolicy: createContentPolicy({ extraIgnorePatterns: ['ignored.log'] }),
    });

    expect({ commands, streams, sawTempStagingDir }).toEqual({ commands: 1, streams: 1, sawTempStagingDir: false });
    expect(capturedUnpackArgv.join(' ')).toContain('-xzpf');
    expect(firstChunks[0]?.subarray(0, 2)).toEqual(Buffer.from([0x1f, 0x8b]));
    expect(await readFile(join(result.targetRoot, 'src', 'index.ts'), 'utf8')).toBe('export const value = 42;\n'.repeat(200));
    await expect(lstat(join(result.targetRoot, 'ignored.log'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('archives literal @-prefixed filenames without tar archive-list expansion and excludes out-of-manifest files and symlinks', async () => {
    const f = await fixture();
    const { create: createTarFile } = await import('tar');
    const secretDir = join(f.root, 'outside-secret');
    await mkdir(secretDir);
    await writeFile(join(secretDir, 'leaked-from-excluded-archive.txt'), 'SECRET_ARCHIVE_ENTRY\n');
    // Create an excluded tar archive inside hostRoot AND a manifest-selected file named @excluded.tar
    await createTarFile(
      { cwd: secretDir, file: join(f.source, 'excluded.tar'), portable: true },
      ['leaked-from-excluded-archive.txt'],
    );
    await writeFile(join(f.source, '@excluded.tar'), 'literal-at-file-contents');
    await writeFile(join(f.source, 'out-of-manifest.txt'), 'must-not-be-copied');
    await symlink(join(secretDir, 'leaked-from-excluded-archive.txt'), join(f.source, 'out-of-manifest-link'));

    const result = await materializeManagedWorkspaceSyncSeed({
      ...f,
      sourcePath: f.source,
      activeServerDir: f.root,
      registry: createScmBackendRegistry([]),
      contentPolicy: createContentPolicy({
        extraIgnorePatterns: ['excluded.tar', 'out-of-manifest.txt', 'out-of-manifest-link'], contentOnly: true,
      }),
    });

    expect(await readFile(join(result.targetRoot, '@excluded.tar'), 'utf8')).toBe('literal-at-file-contents');
    await expect(lstat(join(result.targetRoot, 'leaked-from-excluded-archive.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(lstat(join(result.targetRoot, 'excluded.tar'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(lstat(join(result.targetRoot, 'out-of-manifest.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(lstat(join(result.targetRoot, 'out-of-manifest-link'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses a relative symlink escaping the workspace root before opening any guest channel', async () => {
    const f = await fixture();
    await writeFile(join(f.root, 'outside.txt'), 'outside-secret');
    await symlink('../outside.txt', join(f.source, 'escape-link'));
    let guestStreams = 0;
    const target = { ...f.target, openChannel: (...args: Parameters<typeof f.target.openChannel>) => {
      guestStreams++;
      return f.target.openChannel(...args);
    } };
    const failure = await materializeManagedWorkspaceSyncSeed({
      ...f,
      target,
      sourcePath: f.source,
      activeServerDir: f.root,
      registry: createScmBackendRegistry([]),
    }).catch(error => error);
    expect(failure).toMatchObject({ code: 'project_files_copy_failed' });
    expect(guestStreams).toBe(0);
    await expect(lstat(f.targetPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('aborts publication without transmitting mutated bytes over the guest channel if a manifest file changes on disk before streaming', async () => {
    const f = await fixture();
    const targetFile = join(f.source, 'mutable.txt');
    await writeFile(targetFile, 'original');
    const { writeFileSync } = await import('node:fs');
    const capturedWireBytes: Buffer[] = [];
    const deterministicTarget = {
      ...f.target,
      openChannel: (argv: readonly string[], signal: AbortSignal) => {
        // Mutate same-size bytes after manifest build, right before streaming begins.
        writeFileSync(targetFile, 'tampered');
        const inner = f.target.openChannel(argv, signal);
        const origWrite = inner.write.bind(inner);
        inner.write = ((chunk: unknown, ...rest: unknown[]) => {
          if (Buffer.isBuffer(chunk)) capturedWireBytes.push(Buffer.from(chunk));
          else if (chunk instanceof Uint8Array) capturedWireBytes.push(Buffer.from(chunk));
          return (origWrite as (...args: unknown[]) => boolean)(chunk, ...rest);
        }) as typeof inner.write;
        return inner;
      },
    };
    const failure = await materializeManagedWorkspaceSyncSeed({
      ...f,
      target: deterministicTarget,
      sourcePath: f.source,
      activeServerDir: f.root,
      registry: createScmBackendRegistry([]),
    }).catch(error => error);
    expect(failure).toMatchObject({ code: 'project_files_copy_failed' });
    await expect(lstat(f.targetPath)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(Buffer.concat(capturedWireBytes).toString('utf8')).not.toContain('tampered');
  });

  it('aborts without transmitting bytes if a parent directory is swapped with a symlink after manifest build', async () => {
    const f = await fixture();
    const subDir = join(f.source, 'sub');
    const outsideDir = join(f.root, 'outside-swap');
    await mkdir(subDir);
    await mkdir(outsideDir);
    await writeFile(join(subDir, 'data.txt'), 'original');
    await writeFile(join(outsideDir, 'data.txt'), 'outside!');
    const { renameSync, symlinkSync } = await import('node:fs');
    const capturedWireBytes: Buffer[] = [];
    const swapTarget = {
      ...f.target,
      openChannel: (argv: readonly string[], signal: AbortSignal) => {
        renameSync(subDir, join(f.root, 'sub-moved'));
        symlinkSync(outsideDir, subDir);
        const inner = f.target.openChannel(argv, signal);
        const origWrite = inner.write.bind(inner);
        inner.write = ((chunk: unknown, ...rest: unknown[]) => {
          if (Buffer.isBuffer(chunk)) capturedWireBytes.push(Buffer.from(chunk));
          else if (chunk instanceof Uint8Array) capturedWireBytes.push(Buffer.from(chunk));
          return (origWrite as (...args: unknown[]) => boolean)(chunk, ...rest);
        }) as typeof inner.write;
        return inner;
      },
    };
    const failure = await materializeManagedWorkspaceSyncSeed({
      ...f,
      target: swapTarget,
      sourcePath: f.source,
      activeServerDir: f.root,
      registry: createScmBackendRegistry([]),
    }).catch(error => error);
    expect(failure).toMatchObject({ code: 'project_files_copy_failed' });
    await expect(lstat(f.targetPath)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(Buffer.concat(capturedWireBytes).toString('utf8')).not.toContain('outside!');
  });

  it('refuses a hardlinked file without transmitting its bytes over the guest channel', async () => {
    const f = await fixture();
    const outsideSecret = join(f.root, 'outside-hardlink-secret.txt');
    await writeFile(outsideSecret, 'HARDLINK_SECRET_BYTES');
    const { linkSync } = await import('node:fs');
    linkSync(outsideSecret, join(f.source, 'hardlink.txt'));
    const capturedWireBytes: Buffer[] = [];
    const wireTarget = {
      ...f.target,
      openChannel: (argv: readonly string[], signal: AbortSignal) => {
        const inner = f.target.openChannel(argv, signal);
        const origWrite = inner.write.bind(inner);
        inner.write = ((chunk: unknown, ...rest: unknown[]) => {
          if (Buffer.isBuffer(chunk)) capturedWireBytes.push(Buffer.from(chunk));
          else if (chunk instanceof Uint8Array) capturedWireBytes.push(Buffer.from(chunk));
          return (origWrite as (...args: unknown[]) => boolean)(chunk, ...rest);
        }) as typeof inner.write;
        return inner;
      },
    };
    const failure = await materializeManagedWorkspaceSyncSeed({
      ...f,
      target: wireTarget,
      sourcePath: f.source,
      activeServerDir: f.root,
      registry: createScmBackendRegistry([]),
    }).catch(error => error);
    expect(failure).toMatchObject({ code: 'project_files_copy_failed' });
    await expect(lstat(f.targetPath)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(Buffer.concat(capturedWireBytes).toString('utf8')).not.toContain('HARDLINK_SECRET_BYTES');
  });

  it.each(['darwin', 'win32'] as const)('falls back to private /tmp staging on %s instead of direct host streaming', async (platform) => {
    const f = await fixture();
    await writeFile(join(f.source, 'note.txt'), `platform-${platform}`);
    const beforeTmpEntries = new Set((await readdir(tmpdir())).filter(name => name.startsWith('happier-managed-seed-')));
    let sawTempStagingDir = false;
    let commands = 0;
    let streams = 0;
    const target: ManagedWorkspaceSyncSeedTarget = {
      helperPath,
      exec: async (...args) => { commands++; return await f.target.exec(...args); },
      openChannel: (argv, signal) => {
        streams++;
        void readdir(tmpdir()).then(entries => {
          if (entries.some(name => name.startsWith('happier-managed-seed-') && !beforeTmpEntries.has(name))) {
            sawTempStagingDir = true;
          }
        });
        return f.target.openChannel(argv, signal);
      },
    };
    const result = await materializeManagedWorkspaceSyncSeed({
      ...f,
      target,
      sourcePath: f.source,
      activeServerDir: f.root,
      platform,
      registry: createScmBackendRegistry([]),
    });
    expect({ commands, streams, sawTempStagingDir }).toEqual({ commands: 1, streams: 1, sawTempStagingDir: true });
    expect(await readFile(join(result.targetRoot, 'note.txt'), 'utf8')).toBe(`platform-${platform}`);
  });

  it.skipIf(process.platform !== 'linux')('rejects a parent-directory symlink swap in the Linux check-to-open interval without leaking bytes', async () => {
    const f = await fixture();
    const subDir = join(f.source, 'sub');
    const outsideDir = join(f.root, 'outside-interval');
    await mkdir(subDir);
    await mkdir(outsideDir);
    await writeFile(join(subDir, 'data.txt'), 'original');
    await writeFile(join(outsideDir, 'data.txt'), 'OUTSIDE_INTERVAL_SECRET');
    const { renameSync, symlinkSync } = await import('node:fs');
    const capturedWireBytes: Buffer[] = [];
    const wireTarget = {
      ...f.target,
      openChannel: (argv: readonly string[], signal: AbortSignal) => {
        const inner = f.target.openChannel(argv, signal);
        const origWrite = inner.write.bind(inner);
        inner.write = ((chunk: unknown, ...rest: unknown[]) => {
          if (Buffer.isBuffer(chunk)) capturedWireBytes.push(Buffer.from(chunk));
          else if (chunk instanceof Uint8Array) capturedWireBytes.push(Buffer.from(chunk));
          return (origWrite as (...args: unknown[]) => boolean)(chunk, ...rest);
        }) as typeof inner.write;
        return inner;
      },
    };
    let swapped = false;
    const failure = await materializeManagedWorkspaceSyncSeed({
      ...f,
      target: wireTarget,
      sourcePath: f.source,
      activeServerDir: f.root,
      platform: 'linux',
      beforeEntryOpen: (relativePath) => {
        if (relativePath === 'sub/data.txt' && !swapped) {
          swapped = true;
          renameSync(subDir, join(f.root, 'sub-interval-moved'));
          symlinkSync(outsideDir, subDir);
        }
      },
      registry: createScmBackendRegistry([]),
    }).catch(error => error);
    expect(swapped).toBe(true);
    expect(failure).toMatchObject({ code: 'project_files_copy_failed' });
    await expect(lstat(f.targetPath)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(Buffer.concat(capturedWireBytes).toString('utf8')).not.toContain('OUTSIDE_INTERVAL_SECRET');
  });

  it('publishes one tree and one baseline when two managed starts reach publication together', async () => {
    const f = await fixture();
    await Promise.all([
      writeFile(join(f.source, 'first.txt'), 'first workspace'),
      writeFile(join(f.source, 'second.txt'), 'second workspace'),
    ]);
    const shell = [
      'wait_for_publication() { printf "ready\n" >&3; read -r release <&3; }',
      'mv() { wait_for_publication; command mv "$@"; }',
      `publish() { wait_for_publication; ${safeBashSingleQuote(helperPath)} "$@"; }`,
    ].join('\n');
    const firstReady = createDeferred<Duplex>();
    const secondReady = createDeferred<Duplex>();
    const lifetime = new AbortController();
    const baselines: (WorkspaceManifest | null)[] = [];
    const start = (sessionKey: string, ignoreFile: string, ready: ReturnType<typeof createDeferred<Duplex>>) => prepareSessionTargetWorkspace({
      sessionKey,
      target: {
        ...f.target, helperPath: 'publish', id: 'guest', holderPath: '', socketDirectory: '',
        home: f.root, lifetime: f.signal, platform: { os: 'linux', arch: 'x64', home: f.root },
        putFile: async () => { throw new Error('unexpected guest file write'); },
        ensureWorkspaceRuntime: async () => { throw new Error('unexpected guest runtime install'); },
        openChannel: (argv, signal) => {
          // Pause the guest at the OS publication boundary with its own complete stage.
          const child = spawn('sh', ['-c', `${shell}\n${argv[2]}`], { signal, stdio: ['pipe', 'pipe', 'ignore', 'pipe'] });
          const gate = child.stdio[3];
          if (!(gate instanceof Duplex)) throw new Error('Missing publication gate');
          const channel = Duplex.from({ readable: child.stdout, writable: child.stdin });
          child.once('error', error => channel.destroy(error));
          void once(gate, 'data').then(() => ready.resolve(gate), ready.reject);
          return channel;
        },
      },
      workspace: { hostRoot: f.source, targetRoot: f.root },
      projectFiles: { activeServerDir: f.root, selection: { kind: 'copy_once',
        contentPolicy: createContentPolicy({ extraIgnorePatterns: [ignoreFile] }) },
        resolveScmRegistry: async () => createScmBackendRegistry([]),
        onWorkspaceSeed: baseline => { if (baseline !== undefined) baselines.push(baseline); },
      },
    }, lifetime.signal);
    const first = start('first', 'second.txt', firstReady);
    const second = start('second', 'first.txt', secondReady);
    const settled = Promise.allSettled([first, second]);
    try {
      const [firstGate, secondGate] = await Promise.all([
        Promise.race([firstReady.promise, first.then(() => { throw new Error('First start bypassed publication'); })]),
        Promise.race([secondReady.promise, second.then(() => { throw new Error('Second start bypassed publication'); })]),
      ]);
      firstGate.end('publish\n');
      const { directory } = await first;
      secondGate.end('publish\n');

      const [, rejected] = await settled;
      expect(rejected).toMatchObject({ status: 'rejected', reason: { code: 'project_files_copy_failed' } });
      expect(await readdir(dirname(directory))).toEqual([basename(directory)]);
      expect(await readdir(directory)).toEqual(['first.txt']);
      expect(await readFile(join(directory, 'first.txt'), 'utf8')).toBe('first workspace');
      expect(baselines).toEqual([expect.objectContaining({ entries: [
        expect.objectContaining({ relativePath: 'first.txt' }),
      ] })]);
    } finally {
      lifetime.abort();
      await settled;
    }
  });

  it('publishes a seed through a linked guest home using the physical storage parent', async () => {
    const f = await fixture();
    const guestHome = join(f.root, 'guest');
    const physicalHome = join(f.root, 'physical "guest"\n');
    const targetPath = join(guestHome, 'workspaces', 'project');
    await mkdir(physicalHome);
    await symlink(physicalHome, guestHome);
    await writeFile(join(f.source, 'work.txt'), 'copied workspace file');

    const result = await materializeManagedWorkspaceSyncSeed({
      ...f, sourcePath: f.source, targetPath, activeServerDir: f.root, registry: createScmBackendRegistry([]),
    });

    expect(result).toMatchObject({
      outcome: 'copied',
      targetRoot: targetPath,
      workspace: { hostRoot: f.source, targetRoot: targetPath },
      baseline: { entries: [expect.objectContaining({ relativePath: 'work.txt' })] },
    });
    expect(await readFile(join(physicalHome, 'workspaces', 'project', 'work.txt'), 'utf8')).toBe('copied workspace file');
    expect(await readdir(join(physicalHome, 'workspaces'))).toEqual(['project']);
  });

  it('cleans a staged guest seed when its caller cancels before publication', async () => {
    const f = await fixture();
    const parent = dirname(f.targetPath);
    await mkdir(parent, { recursive: true });
    await writeFile(join(f.source, 'archive-data'), Buffer.alloc(1024 * 1024));
    const lifetime = new AbortController();
    const cancellation = new Error('cancelled workspace seed');
    const watcher = watch(parent, (_event, name) => {
      if (name?.startsWith('.happier-project-')) lifetime.abort(cancellation);
    });
    try {
      await expect(materializeManagedWorkspaceSyncSeed({ ...f, sourcePath: f.source, activeServerDir: f.root,
        signal: lifetime.signal, registry: createScmBackendRegistry([]) })).rejects.toBe(cancellation);
    } finally {
      watcher.close();
    }
    expect(lifetime.signal.aborted).toBe(true);
    expect(await readdir(parent)).toEqual([]);
  });

  it('copies a chosen folder with binary files, executable files and contained links into an empty destination', async () => {
    const f = await fixture();
    await mkdir(f.targetPath, { recursive: true });
    await mkdir(join(f.source, 'nested'));
    await writeFile(join(f.source, 'nested', 'uncommitted.bin'), Buffer.from([0, 255, 1]));
    await writeFile(join(f.source, 'run'), '#!/bin/sh\nexit 0\n');
    await chmod(join(f.source, 'run'), 0o755);
    await symlink('nested/uncommitted.bin', join(f.source, 'link'));
    const progress: ActionOperationProgressUpdate[] = [];
    const target = { ...f.target, openChannel: (...args: Parameters<typeof f.target.openChannel>) => {
      expect(progress.at(-1)?.phase).toBe('project_files_copy');
      expect(progress.at(-1)?.label).toMatch(/Copying project files · [\d,]+ bytes/);
      return f.target.openChannel(...args);
    } };
    const result = await materializeManagedWorkspaceSyncSeed({ ...f, sourcePath: f.source, activeServerDir: f.root,
      target, onProgress: event => { progress.push(event); }, registry: createScmBackendRegistry([]) });
    const measuredBytes = result.baseline?.entries.reduce((sum, entry) => sum + (entry.kind === 'file' ? entry.sizeBytes : 0), 0);
    expect(progress.at(-1)?.label).toBe(`Copying project files · ${measuredBytes?.toLocaleString('en-US')} bytes`);
    expect(result).toMatchObject({ targetRoot: f.targetPath, outcome: 'copied' });
    expect(result.baseline).toMatchObject({ entries: expect.arrayContaining([
      expect.objectContaining({ relativePath: 'nested/uncommitted.bin', kind: 'file', sizeBytes: 3 }),
    ]) });
    expect(await readFile(join(result.targetRoot, 'nested', 'uncommitted.bin'))).toEqual(Buffer.from([0, 255, 1]));
    expect((await lstat(join(result.targetRoot, 'run'))).mode & 0o111).not.toBe(0);
    expect(await readlink(join(result.targetRoot, 'link'))).toBe('nested/uncommitted.bin');
  });

  it('projects an absolute contained source link refusal before guest file writes without exposing source paths', async () => {
    const f = await fixture();
    const bytes = Buffer.from([0, 255, 1]);
    await mkdir(join(f.source, 'private'));
    await writeFile(join(f.source, 'sentinel.bin'), bytes);
    const linkPath = join(f.source, 'private', 'app-server.sock');
    await symlink('../sentinel.bin', linkPath);
    let guestStreams = 0;
    const target = { ...f.target, openChannel: (...args: Parameters<typeof f.target.openChannel>) => {
      guestStreams++;
      return f.target.openChannel(...args);
    } };
    const input = { ...f, target, sourcePath: f.source, activeServerDir: f.root, registry: createScmBackendRegistry([]) };
    const copied = await materializeManagedWorkspaceSyncSeed(input);
    expect(await readFile(join(copied.targetRoot, 'private', 'app-server.sock'))).toEqual(bytes);
    expect(guestStreams).toBe(1);

    await rm(linkPath);
    await symlink(join(f.source, 'sentinel.bin'), linkPath);
    guestStreams = 0;
    const refusedTarget = join(f.root, 'guest', 'refused');
    const failure = await materializeManagedWorkspaceSyncSeed({ ...input, targetPath: refusedTarget }).catch(error => error);
    expect(failure).toMatchObject({ code: 'project_files_copy_failed' });
    expect(guestStreams).toBe(0);
    await expect(lstat(refusedTarget)).rejects.toMatchObject({ code: 'ENOENT' });
    const launch = projectSessionTargetLaunchFailure(failure);
    expect(launch).toMatchObject({ errorDetail: { code: 'project_files_copy_failed', failureCause: {
      actionCause: { phase: 'workspace.materialization.path', errorClass: 'Error', errorCode: SCM_OPERATION_ERROR_CODES.INVALID_PATH, httpStatus: null },
    } } });
    expect(JSON.stringify(launch)).not.toContain(f.source);
    expect(JSON.stringify(launch)).not.toContain('app-server.sock');
  });

  it('keeps the existing shared target work even when the host folder has changed', async () => {
    const f = await fixture();
    await mkdir(f.targetPath, { recursive: true });
    await writeFile(join(f.targetPath, 'agent.txt'), 'agent edit');
    await writeFile(join(f.source, 'agent.txt'), 'host version');
    const progress: ActionOperationProgressUpdate[] = [];
    expect(await materializeManagedWorkspaceSyncSeed({ ...f, sourcePath: f.source, activeServerDir: f.root,
      onProgress: event => { progress.push(event); }, registry: createScmBackendRegistry([]) }))
      .toMatchObject({ targetRoot: f.targetPath, outcome: 'reused' });
    expect(progress).toEqual([]);
    expect(await readFile(join(f.targetPath, 'agent.txt'), 'utf8')).toBe('agent edit');
  });

  it('copies a chosen folder from a nested Git cwd with the whole repository mapping', async () => {
    const f = await fixture();
    const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'managed-seed-nested-' });
    directories.push(repository.rootPath);
    const registration = createGitScmBackendRuntimeRegistration();
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
      definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git',
      executableDefinition: registration.runtime!, registration,
    })]);
    const result = await materializeManagedWorkspaceSyncSeed({ ...f, sourcePath: repository.nestedPath,
      activeServerDir: f.root, registry });
    expect(result.workspace).toEqual({ hostRoot: repository.rootPath, targetRoot: f.targetPath });
    expect(result.targetRoot).toBe(join(f.targetPath, 'nested'));
    expect(await readFile(join(f.targetPath, 'tracked.txt'), 'utf8')).toBe('base\n');
  });

  it.each(['linux', 'darwin'] as const)('copies content from the chosen nested Git folder on %s', async platform => {
    const f = await fixture();
    const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'managed-seed-content-only-' });
    directories.push(repository.rootPath);
    await writeFile(join(repository.nestedPath, 'tracked.txt'), 'nest\n');
    await writeFile(join(repository.nestedPath, 'nested-only.txt'), 'only in the selected folder');
    const registration = createGitScmBackendRuntimeRegistration();
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
      definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git',
      executableDefinition: registration.runtime!, registration,
    })]);
    const result = await materializeManagedWorkspaceSyncSeed({
      ...f, platform, sourcePath: repository.nestedPath, activeServerDir: f.root, registry,
      contentPolicy: createContentPolicy({ extraIgnorePatterns: [], contentOnly: true }),
      targetPath: sourceRoot => join(f.root, 'guest', sourceRoot === repository.nestedPath ? 'nested' : 'repository'),
    });
    const targetRoot = join(f.root, 'guest', 'nested');
    expect(result.workspace).toEqual({ hostRoot: repository.nestedPath, targetRoot });
    expect(result.targetRoot).toBe(targetRoot);
    expect(await readdir(result.targetRoot)).toEqual(['nested-only.txt', 'tracked.txt']);
    expect(await readFile(join(result.targetRoot, 'tracked.txt'), 'utf8')).toBe('nest\n');
    expect(await readFile(join(result.targetRoot, 'nested-only.txt'), 'utf8')).toBe('only in the selected folder');
  });

  it('reconstructs linked-worktree Git independently and includes dirty and untracked files', async () => {
    const f = await fixture();
    const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'managed-seed-git-' });
    directories.push(repository.rootPath);
    runScmExecutable(repository.rootPath, 'git', ['worktree', 'add', '-b', 'sandbox-work', f.source]);
    await writeFile(join(f.source, 'tracked.txt'), 'dirty worktree\n');
    await writeFile(join(f.source, 'sentinel.txt'), 'untracked sentinel\n');
    const registration = createGitScmBackendRuntimeRegistration();
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
      definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git',
      executableDefinition: registration.runtime!, registration,
    })]);
    const result = await materializeManagedWorkspaceSyncSeed({ ...f, sourcePath: f.source, activeServerDir: f.root, registry });
    expect(await readFile(join(result.targetRoot, 'sentinel.txt'), 'utf8')).toBe('untracked sentinel\n');
    expect(await readFile(join(result.targetRoot, 'tracked.txt'), 'utf8')).toBe('dirty worktree\n');
    expect((await lstat(join(result.targetRoot, '.git'))).isDirectory()).toBe(true);
    expect(runScmExecutable(result.targetRoot, 'git', ['rev-parse', 'HEAD'])).toBe(repository.headCommit);
    expect(runScmExecutable(result.targetRoot, 'git', ['status', '--porcelain'])).toContain('M tracked.txt');
    expect(runScmExecutable(result.targetRoot, 'git', ['status', '--porcelain'])).toContain('?? sentinel.txt');
    await writeFile(join(result.targetRoot, 'tracked.txt'), 'guest edit\n');
    expect(await readFile(join(f.source, 'tracked.txt'), 'utf8')).toBe('dirty worktree\n');
  });

  it('reports a typed copy failure without publishing a partial target root', async () => {
    const f = await fixture();
    await writeFile(join(f.source, 'sentinel.txt'), 'copy');
    const failureCause = projectActionFailureCauseV1(Object.assign(new Error('PRIVATE_PROVIDER_OUTPUT'), { code: 'EACCES', status: 503 }),
      'machines.native.stream');
    const refusal = ManagedMachineControllerError.fromActionFailure({ ok: false, errorCode: 'provider_unavailable',
      error: 'PRIVATE_PROVIDER_OUTPUT', failureCause }, 'machines.managed.acquire');
    const target = { ...f.target, openChannel: () => { throw refusal; } };
    const failure = await materializeManagedWorkspaceSyncSeed({ ...f, target, sourcePath: f.source, activeServerDir: f.root,
      registry: createScmBackendRegistry([]) }).catch(error => error);
    expect(failure).toMatchObject({ code: 'project_files_copy_failed' });
    const launch = projectSessionTargetLaunchFailure(failure);
    expect(launch).toMatchObject({ errorDetail: { code: 'project_files_copy_failed', failureCause: { actionCause: failureCause } } });
    expect(JSON.stringify(launch)).not.toContain('PRIVATE_PROVIDER_OUTPUT');
    await expect(lstat(f.targetPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
