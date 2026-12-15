import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm/operationError';

import type { ScmCommandInput, ScmCommandRunner, ScmExecResult } from './runtime';

function hasUrlUserInfo(url: string): boolean {
    // Git also accepts proxy addresses without a URL scheme.
    return /^(?:[a-z][a-z0-9+.-]*:\/\/)?[^/?#]*@/i.test(url.trim());
}

function conflictsWithRelay(key: string, value: string): boolean {
    if (!value) return false;
    if (/^http\.(?:.+\.)?(?:extraheader|cookiefile|sslcert|sslkey|proxysslcert|proxysslkey|delegation)$/i.test(key)) return true;
    if (/^(?:http(?:\..+)?\.proxy|remote\..+\.(?:url|pushurl|proxy))$/i.test(key)) return hasUrlUserInfo(value);
    const rewrite = /^url\.(.+)\.(?:insteadof|pushinsteadof)$/i.exec(key);
    // A repository rewrite into HTTP can bypass the host relay, which owns the only HTTP destination.
    return rewrite !== null && (/^http:/i.test(rewrite[1]!) || hasUrlUserInfo(rewrite[1]!));
}

/** Git reads repository and linked-worktree includes even with personal and system config disabled. */
export async function readRequesterGitRelayConfig(input: ScmCommandInput, run: ScmCommandRunner): Promise<ScmExecResult | null> {
    const config = await run({ bin: input.bin, installableKey: input.installableKey, cwd: input.cwd,
        env: input.env, signal: input.signal, timeoutMs: input.timeoutMs,
        args: ['config', '--includes', '--show-scope', '--null', '--list'] });
    if (config.aborted || config.timedOut || config.executableMissing || config.workingDirectoryMissing) {
        return { ...config, stdout: '', stderr: 'Git configuration inspection did not complete.' };
    }
    // Only the operation's own command overlay can produce this entry if Git read its usual config.
    // In particular, a legacy GIT_CONFIG redirect cannot be taken as repo-local evidence.
    const fields = config.stdout.split('\0');
    let inspected = false;
    let conflict = false;
    for (let index = 0; index + 1 < fields.length; index += 2) {
        const scope = fields[index];
        const entry = fields[index + 1]!;
        if (scope === 'command' && entry === 'safe.directory\n') inspected = true;
        // Git older than 2.32 may accept the probe but ignore GIT_CONFIG_GLOBAL.
        if (scope === 'global' || scope === 'system') conflict = true;
        if (scope !== 'local' && scope !== 'worktree') continue;
        const split = entry.indexOf('\n');
        conflict ||= conflictsWithRelay(split < 0 ? entry : entry.slice(0, split), split < 0 ? 'true' : entry.slice(split + 1));
    }
    if (config.success && inspected && !conflict) return null;
    return { success: false, stdout: '', exitCode: 128,
        stderr: 'Git repository configuration could not be used with the requester’s Git access.',
        errorCode: SCM_OPERATION_ERROR_CODES.REMOTE_AUTH_REQUIRED };
}
