import { execFile as execFileCallback } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';

import { runWithBackendRuntimeServices } from '@happier-dev/plugin-sdk/scm/backend';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { readGitWorkspaceWatchInputs } from './watchInputs.js';
import { createRealGitScmBackendRuntimeServices, runWithRealGitScmRuntime } from './testkit/scmRuntime.test-support.js';

const execFile = promisify(execFileCallback);

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
    vi.unstubAllEnvs();
    for (const dispose of cleanup.splice(0).reverse()) {
        await dispose();
    }
});

async function createTempGitRepo(): Promise<{ parent: string; repoDir: string }> {
    const parent = await realpath(await mkdtemp(join(tmpdir(), 'happier-w94g2-watch-inputs-')));
    cleanup.push(() => rm(parent, { recursive: true, force: true }));
    const repoDir = join(parent, 'repo');
    await mkdir(repoDir, { recursive: true });
    await execFile('git', ['init', '-q', '-b', 'main', repoDir]);
    await execFile('git', ['-C', repoDir, 'config', 'user.email', 'test@example.com']);
    await execFile('git', ['-C', repoDir, 'config', 'user.name', 'Happier Test']);
    return { parent, repoDir };
}

describe('readGitWorkspaceWatchInputs W94-G2 partitioning', { timeout: 20_000 }, () => {
    it('partitions config/HEAD paths, ignore/index paths, and volatile statusPaths into disjoint sets', async () => {
        const { parent, repoDir } = await createTempGitRepo();
        const globalConfig = join(parent, 'global.gitconfig');
        const systemConfig = join(parent, 'system.gitconfig');
        const customExcludes = join(parent, 'custom.gitignore');
        await writeFile(globalConfig, '[core]\n', 'utf8');
        await writeFile(customExcludes, 'ignored-custom/\n', 'utf8');
        await execFile('git', ['-C', repoDir, 'config', 'core.excludesFile', customExcludes]);

        vi.stubEnv('GIT_CONFIG_GLOBAL', globalConfig);
        vi.stubEnv('GIT_CONFIG_SYSTEM', systemConfig);
        vi.stubEnv('GIT_CONFIG_NOSYSTEM', '0');

        const result = await runWithRealGitScmRuntime(() => readGitWorkspaceWatchInputs({
            context: {
                cwd: repoDir,
                projectKey: `test:${repoDir}`,
                detection: { isRepo: true, rootPath: repoDir, mode: '.git' },
            },
        }));

        const gitDir = join(repoDir, '.git');
        const configPaths = new Set(result.paths);
        const ignorePaths = new Set(result.ignorePaths ?? []);
        const statusPaths = new Set(result.statusPaths ?? []);

        expect(result.workspaceFileNames).toEqual(['.gitignore', '.git']);

        // Config and HEAD remain in `paths` (full metadata + ignore refresh).
        expect(configPaths.has(join(gitDir, 'HEAD'))).toBe(true);
        expect(configPaths.has(join(gitDir, 'config'))).toBe(true);
        expect(configPaths.has(join(gitDir, 'config.worktree'))).toBe(true);
        expect(configPaths.has(globalConfig)).toBe(true);
        expect(configPaths.has(systemConfig)).toBe(true);

        // Index and exclude files go to `ignorePaths` (ignore refresh only, 0 watchInputs calls).
        expect(ignorePaths.has(join(gitDir, 'index'))).toBe(true);
        expect(ignorePaths.has(join(gitDir, 'info', 'exclude'))).toBe(true);
        expect(ignorePaths.has(customExcludes)).toBe(true);
        expect(configPaths.has(join(gitDir, 'index'))).toBe(false);
        expect(configPaths.has(join(gitDir, 'info', 'exclude'))).toBe(false);
        expect(configPaths.has(customExcludes)).toBe(false);

        // Volatile refs go to `statusPaths` (onChange only, 0 ignoredPaths & 0 watchInputs calls).
        expect(statusPaths.has(join(gitDir, 'refs', 'heads', 'main'))).toBe(true);
        expect(statusPaths.has(join(gitDir, 'refs', 'stash'))).toBe(true);
        expect(statusPaths.has(join(gitDir, 'packed-refs'))).toBe(true);
        expect(configPaths.has(join(gitDir, 'refs', 'heads', 'main'))).toBe(false);
        expect(configPaths.has(join(gitDir, 'refs', 'stash'))).toBe(false);
        expect(configPaths.has(join(gitDir, 'packed-refs'))).toBe(false);

        // All three sets must be strictly pairwise disjoint.
        for (const path of configPaths) {
            expect(ignorePaths.has(path)).toBe(false);
            expect(statusPaths.has(path)).toBe(false);
        }
        for (const path of ignorePaths) {
            expect(statusPaths.has(path)).toBe(false);
        }
    });

    it('keeps HEAD in paths and omits branch ref from statusPaths on detached HEAD', async () => {
        const { repoDir } = await createTempGitRepo();
        await writeFile(join(repoDir, 'README.md'), 'hello\n', 'utf8');
        await execFile('git', ['-C', repoDir, 'add', 'README.md']);
        await execFile('git', ['-C', repoDir, 'commit', '-m', 'init']);
        await execFile('git', ['-C', repoDir, 'checkout', '--detach', 'HEAD']);

        const result = await runWithRealGitScmRuntime(() => readGitWorkspaceWatchInputs({
            context: {
                cwd: repoDir,
                projectKey: `test:${repoDir}`,
                detection: { isRepo: true, rootPath: repoDir, mode: '.git' },
            },
        }));

        const gitDir = join(repoDir, '.git');
        expect(result.paths).toContain(join(gitDir, 'HEAD'));
        expect(result.statusPaths).toEqual(expect.arrayContaining([
            join(gitDir, 'packed-refs'),
            join(gitDir, 'refs', 'stash'),
        ]));
        expect(result.statusPaths?.some((p) => p.includes('/refs/heads/'))).toBe(false);
    });

    it('preserves workspace_root_unsafe containment across paths, ignorePaths, and statusPaths', async () => {
        const { parent, repoDir } = await createTempGitRepo();
        const outsideGlobalConfig = join(parent, 'outside.gitconfig');
        const outsideExcludes = join(parent, 'outside.gitignore');
        await writeFile(outsideGlobalConfig, '[core]\n', 'utf8');
        await writeFile(outsideExcludes, 'secret/\n', 'utf8');
        await execFile('git', ['-C', repoDir, 'config', 'core.excludesFile', outsideExcludes]);

        vi.stubEnv('GIT_CONFIG_GLOBAL', outsideGlobalConfig);
        vi.stubEnv('GIT_CONFIG_SYSTEM', join(parent, 'outside-system.gitconfig'));
        vi.stubEnv('GIT_CONFIG_NOSYSTEM', '0');

        const realServices = createRealGitScmBackendRuntimeServices();
        const mappedPrefix = '/virtual-host';
        const boundedServices = {
            ...realServices,
            repositoryFileSystem: {
                ...realServices.repositoryFileSystem,
                commandPaths: {
                    toCommandPath: (path: string) => path,
                    fromCommandPath: (path: string) => {
                        if (path === repoDir || path.startsWith(`${repoDir}/`)) {
                            return `${mappedPrefix}${path}`;
                        }
                        throw Object.assign(new Error(`Outside workspace root: ${path}`), {
                            code: 'workspace_root_unsafe',
                        });
                    },
                },
            },
        };

        const result = await runWithBackendRuntimeServices(boundedServices, () => readGitWorkspaceWatchInputs({
            context: {
                cwd: repoDir,
                projectKey: `test:${repoDir}`,
                detection: { isRepo: true, rootPath: repoDir, mode: '.git' },
            },
        }));

        const mappedGitDir = `${mappedPrefix}${join(repoDir, '.git')}`;
        expect(result.paths).toContain(join(mappedGitDir, 'HEAD'));
        expect(result.paths).toContain(join(mappedGitDir, 'config'));
        expect(result.paths).not.toContain(outsideGlobalConfig);
        expect(result.ignorePaths).toContain(join(mappedGitDir, 'index'));
        expect(result.ignorePaths).toContain(join(mappedGitDir, 'info', 'exclude'));
        expect(result.ignorePaths).not.toContain(outsideExcludes);
        expect(result.statusPaths).toEqual(expect.arrayContaining([
            join(mappedGitDir, 'refs', 'heads', 'main'),
            join(mappedGitDir, 'refs', 'stash'),
            join(mappedGitDir, 'packed-refs'),
        ]));
    });

    // Git 2.42 introduced `git var GIT_CONFIG_*`; current long-term distributions still ship older versions.
    it.skipIf(process.platform === 'win32')('still watches the checkout when Git cannot name its config candidates', async () => {
        const { parent, repoDir } = await createTempGitRepo();
        const globalConfig = join(parent, 'global.gitconfig');
        await writeFile(globalConfig, '[core]\n\tautocrlf = false\n', 'utf8');
        const realGit = (await execFile('which', ['git'])).stdout.trim();
        const olderGitDir = join(parent, 'older-git');
        await mkdir(olderGitDir);
        await writeFile(join(olderGitDir, 'git'),
            `#!/bin/sh\nfor arg in "$@"; do [ "$arg" = var ] && exit 129; done\nexec "${realGit}" "$@"\n`, { mode: 0o755 });
        vi.stubEnv('PATH', `${olderGitDir}${delimiter}${process.env.PATH ?? ''}`);
        vi.stubEnv('GIT_CONFIG_GLOBAL', globalConfig);

        const result = await runWithRealGitScmRuntime(() => readGitWorkspaceWatchInputs({
            context: {
                cwd: repoDir,
                projectKey: `test:${repoDir}`,
                detection: { isRepo: true, rootPath: repoDir, mode: '.git' },
            },
        }));

        expect(result.paths).toContain(join(repoDir, '.git', 'HEAD'));
        expect(result.paths).toContain(globalConfig);
    });
});
