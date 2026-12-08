import { spawn } from 'child_process';
import { isAbsolute, relative, sep } from 'path';
import path from 'node:path';
import { realpathSync } from 'node:fs';

import { createScmCapabilities, type ScmWorkingSnapshot } from '@happier-dev/protocol';

import type { FilesystemAccessPolicy } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { authorizeFilesystemPath } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemPathAuthorization';
import { validatePath } from '@/rpc/handlers/pathSecurity';
import { expandHomeDirPath } from '@/utils/path/expandHomeDirPath';

import { killProcessTree } from '@/agent/runtime/process/killProcessTree';
import { toRepoRootLiteralPathspec } from './backends/git/literalPathspec';
import { diffMayRefreshIndex, runDiffWithPrivateIndex } from './privateDiffIndex';

export type ScmExecResult = {
    success: boolean;
    stdout: string;
    stderr: string;
    exitCode: number;
    timedOut?: boolean;
    outputLimitExceeded?: boolean;
};

const DEFAULT_SCM_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const DEFAULT_SCM_COMMAND_TIMEOUT_MS = 15_000;

export type ScmFilesystemAccessPolicy = FilesystemAccessPolicy;

function authorizeScmCwd(
    rawCwd: string,
    defaultDirectory: string,
    accessPolicy: ScmFilesystemAccessPolicy
): { ok: true; cwd: string } | { ok: false; error: string } {
    const validation = authorizeFilesystemPath({
        targetPath: rawCwd,
        defaultDirectory,
        accessPolicy,
    });
    if (!validation.valid) {
        return { ok: false, error: validation.error || `Invalid path: ${rawCwd}` };
    }
    return { ok: true, cwd: validation.resolvedPath };
}

function resolveScmMaxOutputBytes(inputMaxOutputBytes: number | undefined): number {
    if (typeof inputMaxOutputBytes === 'number' && Number.isFinite(inputMaxOutputBytes) && inputMaxOutputBytes > 0) {
        return Math.floor(inputMaxOutputBytes);
    }

    const envValue = process.env.HAPPIER_SCM_MAX_OUTPUT_BYTES;
    if (!envValue) return DEFAULT_SCM_MAX_OUTPUT_BYTES;
    const parsed = Number(envValue);
    if (!Number.isFinite(parsed) || parsed <= 0) {
        return DEFAULT_SCM_MAX_OUTPUT_BYTES;
    }
    return Math.floor(parsed);
}

type ChildStdinLike = {
    writable?: boolean;
    destroyed?: boolean;
    once?: (event: 'error', listener: (error: unknown) => void) => void;
    write: (chunk: string) => void;
    end: () => void;
};

function writeChildStdin(childStdin: ChildStdinLike | null | undefined, stdin: string | undefined): void {
    if (!childStdin) return;
    childStdin.once?.('error', () => {
        // Best-effort: stdin can be closed if command exits early.
    });
    if (childStdin.destroyed) return;

    try {
        if (stdin !== undefined) {
            childStdin.write(stdin);
        }
    } catch {
        return;
    }

    if (childStdin.destroyed || childStdin.writable === false) return;
    try {
        childStdin.end();
    } catch {
        // Best-effort cleanup.
    }
}

type ScmCommandInput = {
    bin: 'git' | 'sl';
    cwd: string;
    args: string[];
    timeoutMs?: number;
    stdin?: string;
    maxOutputBytes?: number;
    env?: Record<string, string | undefined>;
};

export function runScmCommand(input: ScmCommandInput): Promise<ScmExecResult> {
    if (input.bin !== 'git' || !diffMayRefreshIndex(input.args)) return spawnScmCommand(input);
    return runDiffWithPrivateIndex({
        cwd: input.cwd,
        args: input.args,
        timeoutMs: input.timeoutMs ?? DEFAULT_SCM_COMMAND_TIMEOUT_MS,
        run: (args, timeoutMs, indexFile) => spawnScmCommand({
            ...input, args, timeoutMs,
            env: indexFile === undefined ? input.env : { ...input.env, GIT_INDEX_FILE: indexFile },
        }),
        probe: timeoutMs => spawnScmCommand({
            bin: 'git', cwd: input.cwd, env: input.env,
            args: ['rev-parse', '--git-path', 'index'],
            timeoutMs, maxOutputBytes: DEFAULT_SCM_MAX_OUTPUT_BYTES,
        }),
    });
}

function spawnScmCommand(input: ScmCommandInput): Promise<ScmExecResult> {
    return new Promise((resolvePromise) => {
        // Git can skip optional index refreshes while still taking locks required by writes.
        const args = input.bin === 'git' ? ['--no-optional-locks', ...input.args] : input.args;
        const child = spawn(input.bin, args, {
            cwd: input.cwd,
            env: input.env ? { ...process.env, ...input.env } : process.env,
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
        });

        let stdout = '';
        let stderr = '';
        let resolved = false;
        let timedOut = false;
        let outputLimitExceeded = false;
        let outputBytes = 0;
        const timeoutMs = input.timeoutMs ?? DEFAULT_SCM_COMMAND_TIMEOUT_MS;
        const maxOutputBytes = resolveScmMaxOutputBytes(input.maxOutputBytes);

        const done = (result: ScmExecResult) => {
            if (resolved) return;
            resolved = true;
            resolvePromise(result);
        };

        let terminating = false;
        const stop = () => {
            if (terminating) return;
            terminating = true;
            void killProcessTree(child).catch(() => {
                // The custody owner reports cleanup failures. Preserve the command result.
            });
        };

        const appendOutput = (channel: 'stdout' | 'stderr', chunk: Buffer) => {
            if (outputLimitExceeded) return;

            const remaining = maxOutputBytes - outputBytes;
            if (remaining <= 0) {
                outputLimitExceeded = true;
                stderr += `\nSCM command output limit exceeded (${maxOutputBytes} bytes)`;
                stop();
                return;
            }

            if (chunk.length > remaining) {
                const slice = chunk.subarray(0, remaining);
                if (channel === 'stdout') {
                    stdout += slice.toString();
                } else {
                    stderr += slice.toString();
                }
                outputBytes = maxOutputBytes;
                outputLimitExceeded = true;
                stderr += `\nSCM command output limit exceeded (${maxOutputBytes} bytes)`;
                stop();
                return;
            }

            if (channel === 'stdout') {
                stdout += chunk.toString();
            } else {
                stderr += chunk.toString();
            }
            outputBytes += chunk.length;
        };

        const timer = setTimeout(() => {
            timedOut = true;
            stop();
        }, timeoutMs);

        child.stdout.on('data', (chunk) => {
            appendOutput('stdout', Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });

        child.stderr.on('data', (chunk) => {
            appendOutput('stderr', Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });

        child.on('error', (error) => {
            clearTimeout(timer);
            done({
                success: false,
                stdout,
                stderr: error.message,
                exitCode: -1,
                timedOut,
                outputLimitExceeded,
            });
        });

        child.on('close', (exitCode) => {
            clearTimeout(timer);
            const code = typeof exitCode === 'number' ? exitCode : -1;
            done({
                success: code === 0 && !timedOut && !outputLimitExceeded,
                stdout,
                stderr,
                exitCode: code,
                timedOut,
                outputLimitExceeded,
            });
        });

        writeChildStdin(child.stdin, input.stdin);
    });
}

export function resolveCwd(
    rawCwd: string | undefined,
    workingDirectory: string,
    accessPolicy: ScmFilesystemAccessPolicy = { kind: 'osUser' }
): { ok: true; cwd: string } | { ok: false; error: string } {
    const normalizedWorkingDirectory = resolveTildePath(workingDirectory);
    if (!rawCwd) return authorizeScmCwd(normalizedWorkingDirectory, normalizedWorkingDirectory, accessPolicy);

    const normalizedRawCwd = rawCwd.trim().startsWith('~') ? resolveTildePath(rawCwd) : rawCwd;
    return authorizeScmCwd(normalizedRawCwd, normalizedWorkingDirectory, accessPolicy);
}

export function normalizePathspec(rawPath: string, cwd: string): { ok: true; pathspec: string } | { ok: false; error: string } {
    const canonicalCwd = (() => {
        try {
            return realpathSync(path.resolve(cwd));
        } catch {
            return path.resolve(cwd);
        }
    })();

    const validation = validatePath(rawPath, canonicalCwd);
    if (!validation.valid || !validation.resolvedPath) {
        return { ok: false, error: validation.error || `Invalid path: ${rawPath}` };
    }
    const rel = relative(canonicalCwd, validation.resolvedPath);
    if (rel === '' || rel === '.') {
        return { ok: true, pathspec: '.' };
    }
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        return { ok: false, error: `Path outside working directory: ${rawPath}` };
    }
    return { ok: true, pathspec: rel.split(sep).join('/') };
}

export function normalizeRepoRootRelativePath(
    rawPath: string
): { ok: true; relativePath: string; pathspec: string } | { ok: false; error: string } {
    const requestedPath = String(rawPath ?? '');
    if (!requestedPath.trim()) {
        return { ok: false, error: 'Path cannot be empty' };
    }
    if (requestedPath.includes('\0')) {
        return { ok: false, error: 'Path contains null bytes' };
    }
    if (requestedPath.startsWith('-')) {
        return { ok: false, error: 'Path cannot start with "-"' };
    }
    if (requestedPath.startsWith(':')) {
        // Prevent injecting git pathspec magic like :(icase) or :(exclude)
        return { ok: false, error: 'Path contains unsupported syntax' };
    }
    if (isAbsolute(requestedPath)) {
        return { ok: false, error: 'Absolute paths are not supported' };
    }

    const normalized = requestedPath.split(sep).join('/').replace(/^\.\/+/, '').replace(/^\/+/, '');
    const parts = normalized.split('/');
    if (parts.some((part) => part === '..')) {
        return { ok: false, error: `Path contains unsupported ".." segment: ${rawPath}` };
    }
    if (!normalized || normalized === '.') {
        return { ok: true, relativePath: '.', pathspec: toRepoRootLiteralPathspec('.') };
    }
    return { ok: true, relativePath: normalized, pathspec: toRepoRootLiteralPathspec(normalized) };
}

// The UI sends repo-root-relative paths (from status snapshots), but sessions can run from subdirectories.
// Use git pathspec magic to anchor the path to the repository top-level so diffs work from any cwd.
export function normalizeRepoRootPathspec(rawPath: string): { ok: true; pathspec: string } | { ok: false; error: string } {
    const normalized = normalizeRepoRootRelativePath(rawPath);
    if (!normalized.ok) return normalized;
    return { ok: true, pathspec: normalized.pathspec };
}

const SAFE_COMMIT_REF_REGEX = /^(?:[0-9a-fA-F]{7,64}|[A-Za-z0-9._/-]+)$/;

export function normalizeCommitRef(rawCommit: string): { ok: true; commit: string } | { ok: false; error: string } {
    const commit = rawCommit.trim();
    if (!commit) {
        return { ok: false, error: 'Commit reference cannot be empty' };
    }
    if (/\s/.test(commit)) {
        return { ok: false, error: 'Commit reference must not contain whitespace' };
    }
    if (commit.startsWith('-')) {
        return { ok: false, error: 'Commit reference cannot start with "-"' };
    }
    if (commit.startsWith('.') || commit.startsWith('/')) {
        return { ok: false, error: 'Commit reference contains unsupported syntax' };
    }
    if (commit.includes('..') || commit.includes('@{') || commit.includes(':')) {
        return { ok: false, error: 'Commit reference contains unsupported syntax' };
    }
    if (!SAFE_COMMIT_REF_REGEX.test(commit)) {
        return { ok: false, error: 'Commit reference contains invalid characters' };
    }
    return { ok: true, commit };
}

export function createNonRepositorySnapshot(input: {
    projectKey: string;
    fetchedAt: number;
}): ScmWorkingSnapshot {
    return {
        projectKey: input.projectKey,
        fetchedAt: input.fetchedAt,
        repo: {
            isRepo: false,
            rootPath: null,
            backendId: null,
            mode: null,
            worktrees: [],
            remotes: [],
        },
        capabilities: createScmCapabilities({
            writeRepositoryInit: true,
        }),
        branch: {
            head: null,
            upstream: null,
            ahead: 0,
            behind: 0,
            detached: false,
        },
        stashCount: 0,
        operationState: null,
        hasConflicts: false,
        entries: [],
        totals: {
            includedFiles: 0,
            pendingFiles: 0,
            untrackedFiles: 0,
            includedAdded: 0,
            includedRemoved: 0,
            pendingAdded: 0,
            pendingRemoved: 0,
        },
    };
}

export function resolveTildePath(inputPath: string): string {
    return expandHomeDirPath(inputPath);
}
