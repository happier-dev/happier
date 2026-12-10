import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import * as nodeFs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deriveAgentIsolationMemberIdentity } from './agentIsolation/provisioning';
import { writeAgentIsolationMemberBinding } from './agentIsolation/memberBindings';
import { resolveAgentLaunchCwd } from './agentIsolation/agentLaunchShim';
import { assertNativeComposeSharedDataPaths, createNativeComposeIncumbentBindReader, projectNativeComposeSharedData } from './local/services/launch/nativeComposeSharedData';
import { runHostGitPush } from '@/scm/gitHostTransport';
import { materializeGitRepositoryCheckpoint } from '@/scm/checkpoints/materializeGitRepositoryCheckpoint';

const cleanupDirs: string[] = [];
async function makeTempDir(prefix: string): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  cleanupDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(cleanupDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe('W80 Sandbox, Isolation, Compose & SCM Transport cost contracts', () => {
  it('T12: writeAgentIsolationMemberBinding reads retained bindings concurrently', async () => {
    const dir = await makeTempDir('w80-member-bindings-');
    const makeId = (accountId: string, uid: number) => ({
      ...deriveAgentIsolationMemberIdentity({
        homeServerIdentityId: 'home-w80',
        requester: { serverId: 'srv-1', accountId, machineId: 'm1', installationId: 'i1' },
      }),
      agentUid: uid,
      agentGid: uid,
    });
    for (let i = 0; i < 4; i += 1) {
      await writeAgentIsolationMemberBinding(dir, makeId(`acct-${i}`, 3100 + i));
    }

    // Verify source uses Promise.all when reading retained bindings inside writeAgentIsolationMemberBinding
    const src = nodeFs.readFileSync(join(new URL('../', import.meta.url).pathname, 'daemon/agentIsolation/memberBindings.ts'), 'utf8');
    const start = src.indexOf('export async function writeAgentIsolationMemberBinding(');
    const end = src.indexOf('export async function readAgentIsolationMemberBinding(');
    const body = src.slice(start, end);
    expect(body).toContain('Promise.all(');
    expect(body).not.toMatch(/for\s*\([^)]+\)\s*\{[^}]*await\s+readBinding/);

    // Functional check: writing a 5th distinct UID succeeds and a colliding UID still fails closed.
    await writeAgentIsolationMemberBinding(dir, makeId('acct-4', 3104));
    await expect(writeAgentIsolationMemberBinding(dir, makeId('acct-dup', 3101)))
      .rejects.toMatchObject({ code: 'agent_isolation_unavailable' });
  });

  it('T13: resolveAgentLaunchCwd resolves multiple workspaceRoots concurrently while preserving first-failure index', async () => {
    const roots = ['/w/root-0', '/w/root-1', '/w/root-2', '/w/root-3'];
    let inFlight = 0;
    let maxInFlight = 0;
    const gates: Array<() => void> = [];

    const fsMock = {
      realpath: async (p: string) => {
        if (p === '/w/root-0/sub') return p;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise<void>((resolve) => {
          gates.push(resolve);
          if (gates.length === roots.length) {
            for (const done of gates) done();
          } else {
            setTimeout(resolve, 60);
          }
        });
        inFlight -= 1;
        return p;
      },
      stat: async () => ({ isDirectory: () => true }) as any,
      access: async () => {},
    };

    const res = await resolveAgentLaunchCwd(
      { v: 1, action: 'resolve_cwd', nativeIdentity: { username: 'w80', agentUid: 1000, agentGid: 1000, home: '/w' }, cwd: '/w/root-0/sub', workspaceRoots: roots },
      new AbortController().signal,
      fsMock as any,
    );
    expect(res).toEqual({ status: 'resolved', cwd: '/w/root-0/sub', workspaceRoots: roots });
    expect(maxInFlight).toBeGreaterThanOrEqual(roots.length);
  });

  it('T14: nativeComposeSharedData resolves paths concurrently and avoids double lstat on directories', async () => {
    const envRoot = await makeTempDir('w80-compose-shared-');
    const sharedDir = join(envRoot, 'shared');
    await mkdir(sharedDir, { recursive: true });
    for (const p of ['a', 'b', 'c', 'd']) {
      await mkdir(join(sharedDir, p), { recursive: true });
    }

    const ancestorMod = await import('@/utils/path/physicalAncestorPath');
    const origRealpath = ancestorMod.realpathWithAbsentSuffix;
    let inFlight = 0;
    let maxInFlight = 0;
    const gates: Array<() => void> = [];
    vi.spyOn(ancestorMod, 'realpathWithAbsentSuffix').mockImplementation(async (p) => {
      if (p === sharedDir) return origRealpath(p);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise<void>((resolve) => {
        gates.push(resolve);
        if (gates.length === 4) {
          for (const done of gates) done();
        } else {
          setTimeout(resolve, 60);
        }
      });
      inFlight -= 1;
      return origRealpath(p);
    });

    await assertNativeComposeSharedDataPaths({
      storage: { environmentRoot: envRoot },
      paths: ['a', 'b', 'c', 'd'],
    });
    expect(maxInFlight).toBeGreaterThanOrEqual(4);

    // Also verify bindSources() resolves container mounts concurrently
    inFlight = 0;
    maxInFlight = 0;
    gates.length = 0;
    const id = 'b'.repeat(64);
    const reader = createNativeComposeIncumbentBindReader({
      projectName: 'proj',
      async run(args) {
        if (args[0] === 'ps') return { exitCode: 0, stdout: id };
        return {
          exitCode: 0,
          stdout: JSON.stringify([{
            Id: id,
            Config: { Labels: { 'com.docker.compose.project': 'proj', 'com.docker.compose.service': 'app' } },
            State: { Status: 'running' },
            Mounts: ['a', 'b', 'c', 'd'].map((p) => ({ Type: 'bind', Source: join(sharedDir, p), Destination: `/${p}`, RW: true })),
          }]),
        };
      },
    });
    const sources = await reader.bindSources();
    expect(sources).toHaveLength(4);
    expect(maxInFlight).toBeGreaterThanOrEqual(4);

    // Verify no double lstat(target) expression in projectNativeComposeSharedData
    const src = nodeFs.readFileSync(join(new URL('../', import.meta.url).pathname, 'daemon/local/services/launch/nativeComposeSharedData.ts'), 'utf8');
    expect(src).not.toContain('(await lstat(target)).isFile() || (await lstat(target)).isDirectory()');
    expect(typeof projectNativeComposeSharedData).toBe('function');
  });

  it('T15: gitHostTransport.runHostGitPush removes blocking mkdirSync/writeFileSync and checks bare URLs concurrently', async () => {
    const src = nodeFs.readFileSync(join(new URL('../', import.meta.url).pathname, 'scm/gitHostTransport.ts'), 'utf8');
    expect(src).not.toContain('mkdirSync');
    expect(src).not.toContain('writeFileSync');

    const repoDir = await makeTempDir('w80-git-transport-');
    const bareUrls = Array.from({ length: 4 }, (_, i) => join(repoDir, `bare-${i}.git`));
    let inFlight = 0;
    let maxInFlight = 0;
    const gates: Array<() => void> = [];
    const sha = 'a'.repeat(40);

    const result = await runHostGitPush(
      { bin: 'git', args: ['push', 'origin'], cwd: repoDir },
      async (cmd) => {
        if (cmd.args[0] === 'rev-parse' && cmd.args[1] === '--git-path') return { success: true, stdout: `${join(repoDir, 'objects')}\nsha1\n`, stderr: '', exitCode: 0 };
        if (cmd.args[0] === 'for-each-ref') return { success: true, stdout: `${sha} refs/heads/main\n`, stderr: '', exitCode: 0 };
        if (cmd.args[0] === 'symbolic-ref') return { success: true, stdout: 'refs/heads/main\n', stderr: '', exitCode: 0 };
        if (cmd.args[0] === 'rev-parse' && cmd.args[1] === '--verify') return { success: true, stdout: `${sha}\n`, stderr: '', exitCode: 0 };
        if (cmd.args[0] === 'config') return { success: true, stdout: '', stderr: '', exitCode: 0 };
        if (cmd.args[0] === 'remote' && cmd.args[1] === 'get-url') return { success: true, stdout: `${bareUrls.join('\n')}\n`, stderr: '', exitCode: 0 };
        if (cmd.args[0] === 'rev-parse' && cmd.args[1] === '--is-bare-repository') {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise<void>((resolve) => {
            gates.push(resolve);
            if (gates.length === bareUrls.length) {
              for (const done of gates) done();
            } else {
              setTimeout(resolve, 60);
            }
          });
          inFlight -= 1;
          return { success: true, stdout: 'true\n', stderr: '', exitCode: 0 };
        }
        return { success: true, stdout: '', stderr: '', exitCode: 0 };
      },
    );
    expect(result?.success).toBe(true);
    expect(maxInFlight).toBeGreaterThanOrEqual(bareUrls.length);
  });

  it('T16: materializeGitRepositoryCheckpoint installs and verifies multiple symlinks concurrently', async () => {
    const src = nodeFs.readFileSync(join(new URL('../', import.meta.url).pathname, 'scm/checkpoints/materializeGitRepositoryCheckpoint.ts'), 'utf8');
    const linkSection = src.slice(src.indexOf('// Install links only after all ordinary files are written'));
    expect(linkSection).not.toMatch(/for\s*\(\s*const\s+file\s+of\s+symlinkFiles\s*\)/);

    const workspaceSourceMod = await import('@/workspaces/source/workspaceSource');
    const gitCmdMod = await import('@/scm/checkpoints/gitCheckpointCommands');
    const dest = await makeTempDir('w80-checkpoint-');

    const oidA = '1'.repeat(40);
    const linkOids = ['2'.repeat(40), '3'.repeat(40), '4'.repeat(40), '5'.repeat(40)];
    vi.spyOn(gitCmdMod, 'runGitCheckpointCommand').mockImplementation(async (cmd) => {
      if (cmd.args[0] === 'ls-tree') {
        const lines = [
          `100644 blob ${oidA}       5\ttarget.txt`,
          ...linkOids.map((oid, i) => `120000 blob ${oid}      10\tlink-${i}`),
        ];
        await writeFile(cmd.stdoutFilePath!, `${lines.join('\0')}\0`);
        return { success: true, stdout: '', stderr: '', exitCode: 0 };
      }
      if (cmd.args[0] === 'cat-file') {
        const payload = [
          `${oidA} blob 5\nhello\n`,
          ...linkOids.map((oid) => `${oid} blob 10\ntarget.txt\n`),
        ].join('');
        cmd.stdoutConsumer?.(Buffer.from(payload));
        return { success: true, stdout: '', stderr: '', exitCode: 0 };
      }
      throw new Error(`Unexpected git command: ${cmd.args[0]}`);
    });

    const realSource = workspaceSourceMod.currentWorkspaceSource();
    let symlinkInFlight = 0;
    let symlinkMax = 0;
    const symlinkGates: Array<() => void> = [];
    let readlinkInFlight = 0;
    let readlinkMax = 0;
    const readlinkGates: Array<() => void> = [];

    vi.spyOn(workspaceSourceMod, 'currentWorkspaceSource').mockReturnValue({
      ...realSource,
      symlink: async (target, path) => {
        symlinkInFlight += 1;
        symlinkMax = Math.max(symlinkMax, symlinkInFlight);
        await new Promise<void>((resolve) => {
          symlinkGates.push(resolve);
          if (symlinkGates.length === linkOids.length) {
            for (const done of symlinkGates) done();
          } else {
            setTimeout(resolve, 60);
          }
        });
        symlinkInFlight -= 1;
        await realSource.symlink(target, path);
      },
      readlink: async (path) => {
        readlinkInFlight += 1;
        readlinkMax = Math.max(readlinkMax, readlinkInFlight);
        await new Promise<void>((resolve) => {
          readlinkGates.push(resolve);
          if (readlinkGates.length === linkOids.length) {
            for (const done of readlinkGates) done();
          } else {
            setTimeout(resolve, 60);
          }
        });
        readlinkInFlight -= 1;
        return await realSource.readlink(path);
      },
    });

    await materializeGitRepositoryCheckpoint({ cwd: dest, endpoint: 'a'.repeat(40), directory: dest });
    expect(symlinkMax).toBeGreaterThanOrEqual(linkOids.length);
    expect(readlinkMax).toBeGreaterThanOrEqual(linkOids.length);
  });
});
