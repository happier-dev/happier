import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';

import { runScmCommand } from '../../runtime';
import { buildScmNonInteractiveEnv } from '../shared/nonInteractiveEnv';
import { parseGitWorktreeListRecords } from './worktreeListParser';
import { logger } from '@/ui/logger';

type GitPathCommandInput = Readonly<{
    cwd: string;
    args: string[];
    timeoutMs?: number;
    env?: Record<string, string | undefined>;
}>;

type GitPathCommandResult = Readonly<{ success: true; path: string }> | Readonly<{ success: false; stderr: string }>;

async function runGitPathCommand(input: GitPathCommandInput): Promise<GitPathCommandResult> {
    const result = await runScmCommand({ ...input, bin: 'git' });
    if (!result.success) return { success: false, stderr: result.stderr };

    // Git terminates this record with LF. Earlier whitespace can belong to the directory name.
    const path = result.stdout.endsWith('\n') ? result.stdout.slice(0, -1) : result.stdout;
    return { success: true, path };
}

export function readGitWorktreeRoot(input: Omit<GitPathCommandInput, 'args'>): Promise<GitPathCommandResult> {
    return runGitPathCommand({ ...input, args: ['rev-parse', '--show-toplevel'] });
}

/** A separate git-dir can occupy the first registration without being a checkout. */
export async function resolveGitMainWorktreePath(input: Readonly<{
    worktreesOutput: string;
    currentWorktreePath: string | null;
}>): Promise<string | null> {
    const main = parseGitWorktreeListRecords(input.worktreesOutput)[0];
    if (!main) return null;
    if (main.bare || main.path === input.currentWorktreePath) return main.path;
    const proof = await readGitWorktreeRoot({ cwd: main.path, env: buildScmNonInteractiveEnv({ LC_ALL: 'C' }) });
    if (proof.success) return proof.path === main.path ? main.path : null;
    if (!/not a git repository|must be run in a work tree/i.test(proof.stderr)) {
        logger.infoFile('[sessionRepository] Main checkout inspection unavailable', { path: main.path, error: proof.stderr });
    }
    return null;
}

export async function inspectGitRepositoryIdentity(params: Readonly<{ cwd: string }>): Promise<Readonly<{
    rootPath: string;
    worktreePath: string;
}> | null> {
    const env = buildScmNonInteractiveEnv({ LC_ALL: 'C' });
    const listed = await runScmCommand({ bin: 'git', cwd: params.cwd,
        args: ['worktree', 'list', '--porcelain', '-z'], env });
    if (!listed.success) {
        if (/not a git repository/i.test(listed.stderr)) return null;
        throw new Error(`Git repository inspection unavailable: ${listed.stderr}`);
    }
    const checkout = await readGitWorktreeRoot({ cwd: params.cwd, env });
    let worktreePath: string;
    if (checkout.success) {
        worktreePath = checkout.path;
    } else {
        const bare = await runScmCommand({ bin: 'git', cwd: params.cwd,
            args: ['rev-parse', '--is-bare-repository'], env });
        const main = parseGitWorktreeListRecords(listed.stdout)[0];
        if (!bare.success || bare.stdout.trim() !== 'true' || !main?.bare) {
            throw new Error(`Git checkout inspection unavailable: ${checkout.stderr}`);
        }
        worktreePath = main.path;
    }
    const rootPath = await resolveGitMainWorktreePath({ worktreesOutput: listed.stdout, currentWorktreePath: worktreePath });
    return rootPath ? { rootPath, worktreePath } : null;
}

export type GitCheckoutIdentity = Readonly<{
    branchName: string | null;
    headRevision: string | null;
    gitDirPath: string;
    commonDirPath: string;
    worktreePath: string;
    registeredWorktreePath: string;
}>;

export function isGitLinkedWorktreeIdentity(identity: GitCheckoutIdentity): boolean {
    return identity.gitDirPath !== identity.commonDirPath;
}

async function readGitValue(cwd: string, args: string[]): Promise<string | null> {
    const result = await runScmCommand({
        bin: 'git',
        cwd,
        args,
        timeoutMs: 10_000,
        env: buildScmNonInteractiveEnv(),
    });
    if (!result.success) {
        return null;
    }

    const value = result.stdout.trim();
    return value.length > 0 ? value : null;
}

async function readGitAbsolutePathValue(input: Readonly<{
    cwd: string;
    pathArgs: string[];
}>): Promise<string | null> {
    const options = { cwd: input.cwd, timeoutMs: 10_000, env: buildScmNonInteractiveEnv() };
    const absolute = await runGitPathCommand({ ...options, args: ['rev-parse', '--path-format=absolute', ...input.pathArgs] });
    if (absolute.success && absolute.path) {
        return absolute.path;
    }

    const fallback = await runGitPathCommand({ ...options, args: ['rev-parse', ...input.pathArgs] });
    if (!fallback.success || !fallback.path) {
        return null;
    }

    return isAbsolute(fallback.path) ? fallback.path : resolve(input.cwd, fallback.path);
}

async function readRegisteredWorktreePath(input: Readonly<{
    gitDirPath: string;
    commonDirPath: string;
    worktreePath: string;
}>): Promise<string> {
    if (input.gitDirPath === input.commonDirPath) {
        return input.worktreePath;
    }

    try {
        const rawGitFilePath = (await readFile(join(input.gitDirPath, 'gitdir'), 'utf8')).trim();
        if (!rawGitFilePath) {
            return input.worktreePath;
        }

        const gitFilePath = isAbsolute(rawGitFilePath)
            ? rawGitFilePath
            : resolve(input.gitDirPath, rawGitFilePath);
        return dirname(gitFilePath);
    } catch {
        return input.worktreePath;
    }
}

function resolveGitAdminPath(cwd: string, rawGitFileContents: string): string | null {
    const gitdirPrefix = 'gitdir:';
    if (!rawGitFileContents.startsWith(gitdirPrefix)) {
        return null;
    }

    const gitDirValue = rawGitFileContents.slice(gitdirPrefix.length).trim();
    if (!gitDirValue) {
        return null;
    }

    return isAbsolute(gitDirValue) ? gitDirValue : resolve(cwd, gitDirValue);
}

async function inspectGitCheckoutIdentityFromAdminFiles(cwd: string): Promise<GitCheckoutIdentity | null> {
    try {
        const gitFileContents = await readFile(join(cwd, '.git'), 'utf8');
        const gitDirPath = resolveGitAdminPath(cwd, gitFileContents.trim());
        if (!gitDirPath) {
            return null;
        }

        const commonDirValue = (await readFile(join(gitDirPath, 'commondir'), 'utf8')).trim();
        const commonDirPath = commonDirValue
            ? (isAbsolute(commonDirValue) ? commonDirValue : resolve(gitDirPath, commonDirValue))
            : gitDirPath;
        const headValue = (await readFile(join(gitDirPath, 'HEAD'), 'utf8')).trim();
        const branchName = headValue.startsWith('ref: refs/heads/')
            ? headValue.slice('ref: refs/heads/'.length)
            : null;
        const headRevision = branchName
            ? (await readFile(join(commonDirPath, 'refs', 'heads', branchName), 'utf8')).trim() || null
            : /^[0-9a-f]{40}$/i.test(headValue)
                ? headValue
                : null;
        const registeredWorktreePath = await readRegisteredWorktreePath({
            gitDirPath,
            commonDirPath,
            worktreePath: cwd,
        });

        return {
            branchName,
            headRevision,
            gitDirPath,
            commonDirPath,
            worktreePath: cwd,
            registeredWorktreePath,
        };
    } catch {
        return null;
    }
}

export async function inspectGitCheckoutIdentity(params: Readonly<{
    cwd: string;
}>): Promise<GitCheckoutIdentity | null> {
    const [headRevision, rawBranchName, gitDirPath, commonDirPath, worktree] = await Promise.all([
        readGitValue(params.cwd, ['rev-parse', '--verify', 'HEAD']),
        readGitValue(params.cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']),
        readGitAbsolutePathValue({ cwd: params.cwd, pathArgs: ['--git-dir'] }),
        readGitAbsolutePathValue({ cwd: params.cwd, pathArgs: ['--git-common-dir'] }),
        readGitWorktreeRoot({ cwd: params.cwd, timeoutMs: 10_000, env: buildScmNonInteractiveEnv() }),
    ]);

    if (!gitDirPath || !commonDirPath || !worktree.success || !worktree.path) {
        return await inspectGitCheckoutIdentityFromAdminFiles(params.cwd);
    }

    const worktreePath = worktree.path;
    const registeredWorktreePath = await readRegisteredWorktreePath({
        gitDirPath,
        commonDirPath,
        worktreePath,
    });

    return {
        branchName: rawBranchName,
        headRevision,
        gitDirPath,
        commonDirPath,
        worktreePath,
        registeredWorktreePath,
    };
}
