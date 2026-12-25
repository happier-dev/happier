import type {
  ScmChangeDiscardRequest,
  ScmChangeDiscardResponse,
} from '@happier-dev/plugin-sdk/scm';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/plugin-sdk/scm';

import { normalizePathspec, runScmCommand } from '../runtime.js';
import type { ScmBackendContext } from '../types.js';
import { toLiteralPathspec } from '../literalPathspec.js';

export async function gitChangeDiscard(input: {
    context: ScmBackendContext;
    request: ScmChangeDiscardRequest;
}): Promise<ScmChangeDiscardResponse> {
    const { context, request } = input;
    const entries = request.entries ?? [];
    if (entries.length === 0) {
        return {
            success: false,
            errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
            error: '`entries` must be provided',
        };
    }

    const outputs: string[] = [];
    const errors: string[] = [];
    const missing: string[] = [];

    for (const entry of entries) {
        const normalized = normalizePathspec(entry.path, context.cwd);
        if (!normalized.ok) {
            return {
                success: false,
                errorCode: SCM_OPERATION_ERROR_CODES.INVALID_PATH,
                error: normalized.error,
            };
        }

        const pathspec = toLiteralPathspec(normalized.pathspec);

        const shouldRemove = entry.kind === 'untracked' || entry.kind === 'added';
        let shouldRestore = true;
        if (shouldRemove) {
            // Request kind can be stale: inspect the index instead of treating every
            // restore failure as evidence that this is an untracked file.
            const tracked = await runScmCommand({
                bin: 'git',
                cwd: context.cwd,
                args: ['ls-files', '--cached', '-z', '--', pathspec],
                timeoutMs: 10_000,
            });
            if (!tracked.success) {
                return {
                    success: false,
                    errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
                    error: tracked.stderr || 'Failed to inspect file before discard',
                    stderr: tracked.stderr,
                };
            }
            shouldRestore = tracked.stdout.length > 0;
        }

        if (shouldRestore) {
            const restore = await runScmCommand({
                bin: 'git',
                cwd: context.cwd,
                args: ['restore', '--staged', '--worktree', '--', pathspec],
                timeoutMs: 10_000,
            });
            if (restore.stdout) outputs.push(restore.stdout);
            if (!restore.success) {
                return {
                    success: false,
                    errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
                    error: restore.stderr || 'Failed to discard file',
                    stderr: restore.stderr,
                };
            }
            if (restore.stderr) errors.push(restore.stderr);
        }

        if (shouldRemove) {
            const clean = await runScmCommand({
                bin: 'git',
                cwd: context.cwd,
                args: ['clean', '-f', '--', pathspec],
                timeoutMs: 10_000,
            });
            if (clean.stdout) outputs.push(clean.stdout);
            if (!clean.success) {
                return {
                    success: false,
                    errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
                    error: clean.stderr || 'Failed to discard file',
                    stderr: clean.stderr,
                };
            }
            // Git says nothing about a path where it found no file to remove.
            if (!shouldRestore && !clean.stdout) missing.push(entry.path);
        }
    }

    return {
        ...(missing.length ? { success: false, errorCode: SCM_OPERATION_ERROR_CODES.NOT_FOUND, error: `There is no such file: ${missing.join(', ')}` }
            : { success: true }),
        stdout: outputs.join(''),
        stderr: errors.join(''),
    };
}
