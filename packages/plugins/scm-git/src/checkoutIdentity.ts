import { canonicalAbsolutePathsEqual } from '@happier-dev/plugin-sdk/fs';
import { readCurrentBackendRuntimeServices } from '@happier-dev/plugin-sdk/scm/backend';
import { readRepositoryFileSystem } from './repositoryFileSystem.js';
import { repositoryDirname as dirname, repositoryIsAbsolute as isAbsolute,
    repositoryJoin as join, repositoryResolve as resolve } from './repositoryPath.js';

import { getScmCommandIndeterminateErrorCode, runScmCommand } from './runtime.js';
import { buildScmNonInteractiveEnv } from './providers/shared/nonInteractiveEnv.js';
import { parseGitWorktreeListRecords, type GitWorktreeRecord } from './worktreeListParser.js';
import { readGitPathOutput } from './readGitPathOutput.js';

/** Git lists the main checkout (or bare repository) first, independently of path sorting. */
export async function resolveGitMainWorktreePath(input: Readonly<{
    worktreesOutput: string;
    currentWorktreePath: string | null;
    signal?: AbortSignal;
}>): Promise<string | null> {
    const main = parseGitWorktreeListRecords(input.worktreesOutput)[0];
    if (!main) return null;
    const paths = readCurrentBackendRuntimeServices()?.repositoryFileSystem?.commandPaths;
    const addressedPath = paths?.fromCommandPath(main.path) ?? main.path;
    if (main.bare || addressedPath === input.currentWorktreePath || main.path === input.currentWorktreePath) return addressedPath;
    const proof = await runScmCommand({ bin: 'git', cwd: addressedPath,
        args: ['rev-parse', '--show-toplevel'], signal: input.signal,
        env: buildScmNonInteractiveEnv({ LC_ALL: 'C' }) });
    if (proof.success) return readGitPathOutput(proof.stdout) === main.path ? addressedPath : null;
    // Separate-git-dir administration is not proof of a main checkout.
    if (/not a git repository|must be run in a work tree/i.test(proof.stderr)) return null;
    throw new Error(`Git main checkout inspection unavailable: ${proof.stderr}`);
}

export async function inspectGitMainWorktreePath(input: Readonly<{
    cwd: string;
    currentWorktreePath: string;
    signal?: AbortSignal;
}>): Promise<string | null> {
    const listed = await runScmCommand({ bin: 'git', cwd: input.cwd,
        args: ['worktree', 'list', '--porcelain', '-z'], signal: input.signal,
        env: buildScmNonInteractiveEnv({ LC_ALL: 'C' }) });
    if (!listed.success) {
        if (/not a git repository/i.test(listed.stderr)) return null;
        throw new Error(`Git worktree inspection unavailable: ${listed.stderr}`);
    }
    return resolveGitMainWorktreePath({ ...input, worktreesOutput: listed.stdout });
}

export type GitCheckoutPaths = Readonly<{
    gitDirPath: string;
    commonDirPath: string;
    worktreePath: string;
    registeredWorktreePath: string;
}>;

export type GitCheckoutIdentity = GitCheckoutPaths & Readonly<{
    branchName: string | null;
    headRevision: string | null;
}>;

export function isGitLinkedWorktreeIdentity(
    identity: Pick<GitCheckoutPaths, 'gitDirPath' | 'commonDirPath'>,
): boolean {
    return identity.gitDirPath !== identity.commonDirPath;
}

function readGitCommand(cwd: string, args: string[]) {
    return runScmCommand({
        bin: 'git',
        cwd,
        args,
        timeoutMs: 10_000,
        env: buildScmNonInteractiveEnv(),
    });
}

async function readGitPath(cwd: string, args: string[]): Promise<string | null> {
    const result = await readGitCommand(cwd, args);
    if (!result.success) {
        return null;
    }

    const value = readGitPathOutput(result.stdout);
    return value.length > 0 ? value : null;
}

function toGitCommandPath(path: string): string {
    return readCurrentBackendRuntimeServices()?.repositoryFileSystem?.commandPaths?.toCommandPath(path) ?? path;
}

async function readGitAdminFile(path: string): Promise<string> {
    const fileSystem = readRepositoryFileSystem();
    const addressedPath = fileSystem.commandPaths?.fromCommandPath(path) ?? path;
    return Buffer.from(await fileSystem.readFile(addressedPath)).toString('utf8');
}

async function readGitAbsolutePathValue(input: Readonly<{
    cwd: string;
    pathArgs: string[];
}>): Promise<string | null> {
    const absoluteValue = await readGitPath(input.cwd, ['rev-parse', '--path-format=absolute', ...input.pathArgs]);
    if (absoluteValue) {
        return absoluteValue;
    }

    const fallbackValue = await readGitPath(input.cwd, ['rev-parse', ...input.pathArgs]);
    if (!fallbackValue) {
        return null;
    }

    return isAbsolute(fallbackValue) ? fallbackValue : resolve(toGitCommandPath(input.cwd), fallbackValue);
}

const CHECKOUT_PATH_ARGS = ['--git-dir', '--git-common-dir', '--show-toplevel'] as const;

type RawGitCheckoutPaths = Readonly<{
    gitDirPath: string;
    commonDirPath: string;
    worktreePath: string;
}>;

function parseCombinedGitCheckoutPaths(
    stdout: string,
    resolveRelativeToCwd: string | null,
): RawGitCheckoutPaths | null {
    const output = readGitPathOutput(stdout);
    if (!output) {
        return null;
    }

    const lines = output.split('\n');
    if (lines.length !== CHECKOUT_PATH_ARGS.length) {
        return null;
    }

    const [rawGitDir, rawCommonDir, rawWorktreePath] = lines;
    if (!rawGitDir || !rawCommonDir || !rawWorktreePath) {
        return null;
    }

    if (resolveRelativeToCwd === null) {
        return {
            gitDirPath: rawGitDir,
            commonDirPath: rawCommonDir,
            worktreePath: rawWorktreePath,
        };
    }

    return {
        gitDirPath: isAbsolute(rawGitDir) ? rawGitDir : resolve(resolveRelativeToCwd, rawGitDir),
        commonDirPath: isAbsolute(rawCommonDir) ? rawCommonDir : resolve(resolveRelativeToCwd, rawCommonDir),
        worktreePath: isAbsolute(rawWorktreePath) ? rawWorktreePath : resolve(resolveRelativeToCwd, rawWorktreePath),
    };
}

async function readGitCheckoutRawPathsSeparately(cwd: string): Promise<RawGitCheckoutPaths | null> {
    const [gitDirPath, commonDirPath, worktreePath] = await Promise.all([
        readGitAbsolutePathValue({ cwd, pathArgs: ['--git-dir'] }),
        readGitCommonDirPath({ cwd }),
        readGitAbsolutePathValue({ cwd, pathArgs: ['--show-toplevel'] }),
    ]);
    return gitDirPath && commonDirPath && worktreePath
        ? { gitDirPath, commonDirPath, worktreePath }
        : null;
}

async function readGitCheckoutRawPaths(cwd: string): Promise<RawGitCheckoutPaths | null> {
    const absoluteResult = await readGitCommand(cwd, ['rev-parse', '--path-format=absolute', ...CHECKOUT_PATH_ARGS]);
    if (absoluteResult.success) {
        return parseCombinedGitCheckoutPaths(absoluteResult.stdout, null)
            ?? await readGitCheckoutRawPathsSeparately(cwd);
    }

    if (
        getScmCommandIndeterminateErrorCode(absoluteResult)
        || /not a git repository|must be run in a work tree/i.test(absoluteResult.stderr)
    ) {
        return null;
    }

    // Older Git (< 2.31) does not support `--path-format=absolute`.
    const fallbackResult = await readGitCommand(cwd, ['rev-parse', ...CHECKOUT_PATH_ARGS]);
    if (!fallbackResult.success) {
        return null;
    }

    return parseCombinedGitCheckoutPaths(fallbackResult.stdout, toGitCommandPath(cwd))
        ?? await readGitCheckoutRawPathsSeparately(cwd);
}

export async function readGitCommonDirPath(params: Readonly<{ cwd: string }>): Promise<string | null> {
    return readGitAbsolutePathValue({ cwd: params.cwd, pathArgs: ['--git-common-dir'] });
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
        const rawGitFilePath = (await readGitAdminFile(join(input.gitDirPath, 'gitdir'))).trim();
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

export function resolveGitAdminPath(cwd: string, rawGitFileContents: string): string | null {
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

async function inspectGitCheckoutPathsFromAdminFiles(cwd: string): Promise<GitCheckoutPaths | null> {
    try {
        const worktreePath = toGitCommandPath(cwd);
        const gitFileContents = await readGitAdminFile(join(worktreePath, '.git'));
        const gitDirPath = resolveGitAdminPath(worktreePath, gitFileContents.trim());
        if (!gitDirPath) {
            return null;
        }

        const commonDirValue = (await readGitAdminFile(join(gitDirPath, 'commondir'))).trim();
        const commonDirPath = commonDirValue
            ? (isAbsolute(commonDirValue) ? commonDirValue : resolve(gitDirPath, commonDirValue))
            : gitDirPath;
        const registeredWorktreePath = await readRegisteredWorktreePath({
            gitDirPath,
            commonDirPath,
            worktreePath,
        });

        return {
            gitDirPath,
            commonDirPath,
            worktreePath,
            registeredWorktreePath,
        };
    } catch {
        return null;
    }
}

/** Sections that can give a checkout another upstream or remote. */
const BRANCH_CONFIG_SECTION = /\[(?:branch|remote|url|include|includeif)[\s\].]/iu;

/**
 * Whether this checkout's `config.worktree` can change its branches or remotes (git-worktree
 * "Configuration file"). Sparse checkouts keep one that holds only `core` settings, and they
 * still read both as the rest of the repository does.
 */
export async function hasOwnGitBranchConfig(gitDirPath: string): Promise<boolean> {
    try {
        return BRANCH_CONFIG_SECTION.test(await readGitAdminFile(join(gitDirPath, 'config.worktree')));
    } catch { return false; }
}

/** The same answer for a checkout known only by its path. */
export async function checkoutHasOwnGitBranchConfig(cwd: string): Promise<boolean> {
    const paths = await inspectGitCheckoutPathsFromAdminFiles(cwd);
    return await hasOwnGitBranchConfig(paths?.gitDirPath ?? join(toGitCommandPath(cwd), '.git'));
}

async function inspectGitCheckoutIdentityFromAdminFiles(cwd: string): Promise<GitCheckoutIdentity | null> {
    try {
        const paths = await inspectGitCheckoutPathsFromAdminFiles(cwd);
        if (!paths) {
            return null;
        }

        const headValue = (await readGitAdminFile(join(paths.gitDirPath, 'HEAD'))).trim();
        const branchName = headValue.startsWith('ref: refs/heads/')
            ? headValue.slice('ref: refs/heads/'.length)
            : null;
        const headRevision = branchName
            ? (await readGitAdminFile(join(paths.commonDirPath, 'refs', 'heads', branchName))).trim() || null
            : /^[0-9a-f]{40}$/i.test(headValue)
                ? headValue
                : null;

        return {
            branchName,
            headRevision,
            ...paths,
        };
    } catch {
        return null;
    }
}

/**
 * Identity of a linked worktree whose branch and commit its repository just listed, without
 * another Git process. Null unless the checkout's own files name that registration.
 */
export async function readRegisteredGitCheckoutIdentity(input: Readonly<{
    cwd: string;
    commonDirPath: string;
    registrations: readonly GitWorktreeRecord[];
}>): Promise<GitCheckoutIdentity | null> {
    const commandPath = toGitCommandPath(input.cwd);
    const registration = input.registrations.find(({ path }) => path === commandPath);
    if (!registration) return null;
    const paths = await inspectGitCheckoutPathsFromAdminFiles(input.cwd);
    if (!paths || !canonicalAbsolutePathsEqual(paths.commonDirPath, input.commonDirPath)
        || !canonicalAbsolutePathsEqual(paths.registeredWorktreePath, registration.path)) return null;
    return { ...paths, branchName: registration.branch, headRevision: registration.headRevision };
}

export async function inspectGitCheckoutPaths(params: Readonly<{
    cwd: string;
}>): Promise<GitCheckoutPaths | null> {
    const rawPaths = await readGitCheckoutRawPaths(params.cwd);
    if (!rawPaths) {
        return await inspectGitCheckoutPathsFromAdminFiles(params.cwd);
    }

    const registeredWorktreePath = await readRegisteredWorktreePath(rawPaths);

    return {
        ...rawPaths,
        registeredWorktreePath,
    };
}

export async function inspectGitCheckoutIdentity(params: Readonly<{
    cwd: string;
}>): Promise<GitCheckoutIdentity | null> {
    const [head, branch, rawPaths] = await Promise.all([
        readGitCommand(params.cwd, ['rev-parse', '--verify', 'HEAD']),
        readGitCommand(params.cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']),
        readGitCheckoutRawPaths(params.cwd),
    ]);
    // A command that never completed cannot establish an unborn or detached checkout.
    if (getScmCommandIndeterminateErrorCode(head) || getScmCommandIndeterminateErrorCode(branch)) return null;

    if (!rawPaths) {
        return await inspectGitCheckoutIdentityFromAdminFiles(params.cwd);
    }

    const registeredWorktreePath = await readRegisteredWorktreePath(rawPaths);

    return {
        branchName: branch.success ? branch.stdout.trim() || null : null,
        headRevision: head.success ? head.stdout.trim() || null : null,
        ...rawPaths,
        registeredWorktreePath,
    };
}
