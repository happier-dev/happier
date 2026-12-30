import { readCurrentBackendRuntimeServices } from '@happier-dev/plugin-sdk/scm/backend';
import { join, resolve } from 'node:path';

import { inspectGitCheckoutIdentity } from './checkoutIdentity.js';
import { buildScmNonInteractiveEnv } from './providers/shared/nonInteractiveEnv.js';
import { readGitPathOutput } from './readGitPathOutput.js';
import { readScmEnvironment, runScmCommand } from './runtime.js';
import type { ScmBackend } from './types.js';

/** Git owns both checkout metadata resolution and ignore configuration sources. */
export const readGitWorkspaceWatchInputs: NonNullable<NonNullable<ScmBackend['workspaceIntegration']>['watchInputs']> = async ({ context }) => {
    const identity = await inspectGitCheckoutIdentity({ cwd: context.cwd });
    if (!identity) throw Object.assign(new Error('Git checkout metadata is unavailable.'), { code: 'COMMAND_FAILED' });
    const env = buildScmNonInteractiveEnv();
    const environment = readScmEnvironment();
    const branchRef = identity.branchName ? `refs/heads/${identity.branchName}` : null;
    const [origins, excludes, globalConfig, systemConfig, upstream] = await Promise.all([
        runScmCommand({ bin: 'git', cwd: context.cwd, env,
            args: ['config', '--show-origin', '--name-only', '--null', '--list', '--includes'] }),
        runScmCommand({ bin: 'git', cwd: context.cwd, env,
            args: ['config', '--path', '--default', `${environment.XDG_CONFIG_HOME || '~/.config'}/git/ignore`, '--get', 'core.excludesFile'] }),
        runScmCommand({ bin: 'git', cwd: context.cwd, env, args: ['var', 'GIT_CONFIG_GLOBAL'] }),
        runScmCommand({ bin: 'git', cwd: context.cwd, env, args: ['var', 'GIT_CONFIG_SYSTEM'] }),
        branchRef ? runScmCommand({ bin: 'git', cwd: context.cwd, env,
            args: ['for-each-ref', '--count=1', '--format=%(refname)%09%(upstream)', branchRef] }) : null,
    ]);
    if (!origins.success || !excludes.success) {
        throw Object.assign(new Error('Git ignore configuration sources are unavailable.'), { code: 'COMMAND_FAILED' });
    }
    const commandPaths = readCurrentBackendRuntimeServices()?.repositoryFileSystem?.commandPaths;
    const commandDirectory = commandPaths?.toCommandPath(context.cwd) ?? context.cwd;
    const toHostPath = (path: string) => commandPaths?.fromCommandPath(path) ?? path;
    const configMetadata = [
        join(identity.gitDirPath, 'HEAD'),
        join(identity.gitDirPath, 'config.worktree'),
        join(identity.commonDirPath, 'config'),
    ];
    // `.git/index` can alter tracked vs untracked-ignored directory visibility (`git add -f` / `git rm --cached`),
    // and repo/global exclude files alter ignore rules, without ever changing Git config or watched input paths.
    const ignoreMetadata = [
        join(identity.gitDirPath, 'index'),
        join(identity.commonDirPath, 'info', 'exclude'),
    ];
    // Branch refs, upstream, stash, and packed refs affect status without changing ignore rules.
    const statusMetadata = [
        join(identity.commonDirPath, 'packed-refs'),
        join(identity.commonDirPath, 'refs', 'stash'),
    ];
    if (branchRef) statusMetadata.push(join(identity.commonDirPath, branchRef));
    const paths = new Set(configMetadata.map(toHostPath));
    const ignorePaths = new Set(ignoreMetadata.map(toHostPath));
    const statusPaths = new Set(statusMetadata.map(toHostPath));
    function addWatchPath(target: Set<string>, path: string): void {
        const absolute = resolve(commandDirectory, path);
        try {
            target.add(toHostPath(absolute));
        } catch (error) {
            // Paths outside the admitted workspace are not observable here.
            if (error instanceof Error && 'code' in error && error.code === 'workspace_root_unsafe') return;
            throw error;
        }
    }
    const [trackedBranchRef, upstreamRef] = upstream?.success ? upstream.stdout.trimEnd().split('	') : [];
    if (trackedBranchRef === branchRef && upstreamRef?.startsWith('refs/')) {
        const upstreamPath = await runScmCommand({ bin: 'git', cwd: context.cwd, env,
            args: ['rev-parse', '--git-path', upstreamRef] });
        const path = readGitPathOutput(upstreamPath.stdout);
        if (upstreamPath.success && path) addWatchPath(statusPaths, path);
    }
    const fields = origins.stdout.split('\0');
    for (let index = 0; index + 1 < fields.length; index += 2) {
        const origin = fields[index];
        if (origin.startsWith('file:')) addWatchPath(paths, origin.slice('file:'.length));
    }
    // Origins omit absent files. Git's own candidates keep first creation observable too.
    // Git before 2.42 cannot name them; the files that exist are already watched from the origins.
    for (const config of [globalConfig, systemConfig]) {
        if (!config.success) continue;
        for (const path of config.stdout.split(/\r?\n/u).filter(Boolean)) addWatchPath(paths, path);
    }
    const excludePath = excludes.stdout.trim();
    if (excludePath) addWatchPath(ignorePaths, excludePath);
    for (const path of paths) {
        ignorePaths.delete(path);
        statusPaths.delete(path);
    }
    for (const path of ignorePaths) {
        statusPaths.delete(path);
    }
    return {
        paths: [...paths],
        ignorePaths: [...ignorePaths],
        statusPaths: [...statusPaths],
        workspaceFileNames: ['.gitignore', '.git'],
    };
};
