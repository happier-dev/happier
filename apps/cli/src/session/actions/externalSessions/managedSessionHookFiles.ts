import { isUtf8 } from 'node:buffer';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { computeSha256HexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import type { AgentAcpRuntimeDefinition, AgentSessionRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import { PluginJsonValueV2Schema } from '@happier-dev/protocol/plugins/contributions/jsonSchema';

import { commitGuardedFileReplace } from '@/rpc/handlers/fileSystem/commitGuardedFileReplace';
import { MAX_AGENT_HOOK_CONFIGURATION_BYTES, readAgentHookConfigurationBytes, resolveExternalSessionHookPhysicalTargetPath } from './hookInstallationConfiguration';

type HookFiles = NonNullable<AgentAcpRuntimeDefinition['managedHookFiles']>;

const canceled = { ok: false, diagnostic: { code: 'canceled', retryable: false } } as const;
const failed = { ok: false, diagnostic: { code: 'operation_failed', retryable: false } } as const;

function missingFile(error: unknown): boolean {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

/** Apply existing vendor JSON hooks within the resolved Session's native config scopes. */
export function createManagedSessionHookFileOperations(input: Readonly<{
    definition: HookFiles;
    launchScope: Parameters<HookFiles['locations']>[0];
}>): NonNullable<AgentSessionRuntime['managedSessionHooks']> {
    const { definition: hookFiles, launchScope } = input;
    const { key: stateKey, enabledValue } = hookFiles.booleanState ?? { key: 'enabled', enabledValue: true };

    async function* readHooks(signal?: AbortSignal) {
        signal?.throwIfAborted();
        const cwd = hookFiles.workspaceRoot === 'git_worktree'
            ? await import('@/scm/checkpoints/gitCheckpointAdapter').then(async ({ resolveGitCheckpointBackendContext }) =>
                (await resolveGitCheckpointBackendContext({ cwd: launchScope.cwd }))?.detection.rootPath)
            : launchScope.cwd;
        if (!cwd) return;
        const locations = hookFiles.locations({ ...launchScope, cwd });
        const locationPathOutcomes = await Promise.allSettled(locations.map(async (location) => (
            location.kind === 'file' ? [location.path]
                : await readdir(location.path, { withFileTypes: true }).then(entries => entries
                    .filter(entry => entry.isFile() && entry.name.endsWith('.json'))
                    .map(entry => join(location.path, entry.name)).sort(), error => {
                    if (missingFile(error)) return [];
                    throw error;
                })
        )));
        const fileRequests: Array<{ location: (typeof locations)[number]; declaredPath: string }> = [];
        for (let i = 0; i < locations.length; i += 1) {
            signal?.throwIfAborted();
            const outcome = locationPathOutcomes[i]!;
            if (outcome.status === 'rejected') throw outcome.reason;
            for (const declaredPath of outcome.value) {
                fileRequests.push({ location: locations[i]!, declaredPath });
            }
        }
        const fileReadOutcomes = await Promise.allSettled(fileRequests.map(async ({ declaredPath }) => {
            const path = await resolveExternalSessionHookPhysicalTargetPath(declaredPath);
            if (!path) throw new Error('Unresolved native hook config');
            const read = await readAgentHookConfigurationBytes(path);
            return { path, read };
        }));
        for (let i = 0; i < fileRequests.length; i += 1) {
            signal?.throwIfAborted();
            const outcome = fileReadOutcomes[i]!;
            if (outcome.status === 'rejected') throw outcome.reason;
            const { location, declaredPath } = fileRequests[i]!;
            const { path, read } = outcome.value;
            if (read.kind === 'missing') continue;
            if (read.kind !== 'found' || !isUtf8(read.bytes)) throw new Error('Unreadable native hook config');
            const { bytes } = read;
            const document = PluginJsonValueV2Schema.parse(JSON.parse(bytes.toString('utf8')));
            const entries = hookFiles.readDocument(document, declaredPath);
            if (entries === null) throw new Error('Unrecognized native hook config');
            for (const entry of entries) {
                const { [stateKey]: state, ...identity } = entry.definition;
                if (state !== undefined && typeof state !== 'boolean') throw new Error('Invalid hook enabled state');
                yield { path, bytes, document, definition: entry.definition, row: {
                    id: computeSha256HexDigest(JSON.stringify([path, entry.key, identity])),
                    name: entry.name, event: entry.event, source: path, scope: location.scope,
                    enabled: state === undefined || state === enabledValue, restartRequired: true,
                    policyReadOnly: location.scope === 'managed' || location.scope === 'plugin',
                } };
            }
        }
    }

    return {
        async list(options) {
            try {
                const hooks = [];
                for await (const { row } of readHooks(options?.signal)) hooks.push(row);
                return { ok: true, hooks };
            } catch {
                return options?.signal?.aborted ? canceled : failed;
            }
        },
        async setEnabled(request, options) {
            try {
                for await (const { path, bytes, document, definition, row } of readHooks(options?.signal)) {
                    if (row.id !== request.hookId) continue;
                    if (row.policyReadOnly) return { ok: false, diagnostic: { code: 'permission_denied', retryable: false } };
                    const result = { ok: true, enabled: request.enabled, restartRequired: row.restartRequired } as const;
                    if (row.enabled === request.enabled) return result;
                    definition[stateKey] = request.enabled === enabledValue;
                    const updated = Buffer.from(`${JSON.stringify(document, null, 2)}\n`);
                    if (updated.byteLength > MAX_AGENT_HOOK_CONFIGURATION_BYTES) return failed;
                    const write = await commitGuardedFileReplace({
                        destPath: path, expectation: computeSha256HexDigest(bytes),
                        source: { kind: 'bytes', bytes: updated },
                        prepareCommit: async () => options?.signal?.throwIfAborted(),
                    });
                    if (write.success) return result;
                    if (options?.signal?.aborted) return canceled;
                    if (write.errorCode === 'hash_mismatch' || write.errorCode === 'expected_file_missing') {
                        return { ok: false, diagnostic: { code: 'operation_failed', retryable: true } };
                    }
                    return { ok: false, diagnostic: { code: 'outcome_unknown', retryable: false } };
                }
                return { ok: false, diagnostic: { code: 'hook_not_found', retryable: false } };
            } catch {
                return options?.signal?.aborted ? canceled : failed;
            }
        },
    };
}
