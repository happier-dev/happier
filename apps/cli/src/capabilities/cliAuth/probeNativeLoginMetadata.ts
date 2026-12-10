import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import type { PluginAgentCliMetadata } from '@happier-dev/protocol';

import { hasEnvironmentCredential } from './shared';
import type { CliAuthStatusDraft } from './types';

type AuthMetadata = PluginAgentCliMetadata['auth'];
type LoginRecord = NonNullable<AuthMetadata['nativeLoginRecord']>;

function asRecord(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null;
}

async function readRecordedLogin(record: LoginRecord, processEnv: NodeJS.ProcessEnv): Promise<boolean | null> {
    try {
        const { resolveConfiguredNativeHomePath } = await import('@happier-dev/plugin-sdk/fs');
        const path = join(resolveConfiguredNativeHomePath(record.nativeHome, processEnv), record.filename);
        const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
        try {
            if (!(await file.stat()).isFile()) return null;
            const root = asRecord((await import('json5')).default.parse<unknown>(await file.readFile('utf8')));
            const accounts = root && Object.hasOwn(root, record.accountsField) ? root[record.accountsField] : undefined;
            if (!Array.isArray(accounts)) return null;
            if (accounts.length === 0) return false;
            const hasLogin = accounts.some((account: unknown) => {
                const entry = asRecord(account);
                const login = entry && Object.hasOwn(entry, record.loginField) ? entry[record.loginField] : undefined;
                return typeof login === 'string' && login.trim().length > 0;
            });
            return hasLogin ? true : null;
        } finally { await file.close(); }
    } catch { return null; }
}

function githubCliHostname(host: string): string | null {
    try { return new URL(host.includes('://') ? host : `https://${host}`).hostname || null; }
    catch { return null; }
}

/** Run in the OS user that owns the credentials. No labels or secret bytes leave this probe. */
export async function probeNativeLoginMetadata(auth: AuthMetadata, processEnv: NodeJS.ProcessEnv,
    options: Readonly<{ cwd?: string; timeoutMs?: number; signal?: AbortSignal }> = {}): Promise<CliAuthStatusDraft> {
    options.signal?.throwIfAborted();
    if (hasEnvironmentCredential(auth.environmentVariables ?? [], processEnv)) {
        return { state: 'logged_in', method: 'api_key_env', source: 'env' };
    }
    const recorded = auth.nativeLoginRecord ? await readRecordedLogin(auth.nativeLoginRecord, processEnv) : null;
    if (recorded === true) return { state: 'logged_in', method: 'oauth_cli', source: 'file' };
    if (auth.githubCliFallback) {
        const [{ resolveGithubCliFallback }, { runGhCommand }, { resolveCliSnapshotProbeTimeoutMs }] = await Promise.all([
            import('./githubCliFallback'),
            import('@happier-dev/cli-common/agents'),
            import('@/capabilities/snapshots/cliSnapshotProbeTimeout'),
        ]);
        const host = auth.githubCliFallback.hostEnvironmentVariables.map((key) => processEnv[key]?.trim()).find(Boolean);
        const hostname = githubCliHostname(host || 'github.com');
        const tool = await resolveGithubCliFallback(processEnv, options.cwd);
        if (hostname && tool.executable) {
            const result = await runGhCommand({
                binPath: tool.executable, args: ['auth', 'token', '--hostname', hostname],
                env: { ...processEnv, ...tool.pathEnvironment }, cwd: options.cwd, signal: options.signal,
                timeoutMs: options.timeoutMs ?? resolveCliSnapshotProbeTimeoutMs(true, processEnv),
            });
            if (result.ok && result.stdout.trim()) return { state: 'logged_in', method: 'oauth_cli', source: 'command' };
            if (result.exitCode === 1) return { state: 'logged_out', reason: 'missing_credentials', source: 'command' };
        }
    }
    return recorded === false
        ? { state: 'logged_out', reason: 'missing_credentials', source: 'file' }
        : { state: 'unknown', reason: 'probe_failed' };
}
