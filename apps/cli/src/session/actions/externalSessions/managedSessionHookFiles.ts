import { isUtf8 } from 'node:buffer';
import { readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';

import type { ManagedSessionHookInventoryRowV1 } from '@happier-dev/protocol/sessions/external/hookManagementV1';
import { computeSha256HexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import type { AgentAcpRuntimeDefinition, AgentSessionRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import { PluginJsonValueV2Schema, type PluginJsonValueV2 } from '@happier-dev/protocol/plugins/contributions/jsonSchema';

import { commitGuardedFileReplace } from '@/rpc/handlers/fileSystem/commitGuardedFileReplace';
import { MAX_AGENT_HOOK_CONFIGURATION_BYTES, readAgentHookConfigurationBytes, resolveExternalSessionHookPhysicalTargetPath } from './hookInstallationConfiguration';

type HookFiles = NonNullable<AgentAcpRuntimeDefinition['managedHookFiles']>;

type HookEntry = NonNullable<ReturnType<NonNullable<HookFiles['readDocument']>>>[number];
type ReadOnlyReason = NonNullable<ManagedSessionHookInventoryRowV1['readOnlyReason']>;
type HookLocation = ReturnType<HookFiles['locations']>[number];
type HookFile = Readonly<{
    location: HookLocation;
    path: string;
    bytes: Buffer;
    document?: PluginJsonValueV2;
    entries: readonly HookEntry[];
    readOnlyReason?: ReadOnlyReason;
}>;

const canceled = { ok: false, diagnostic: { code: 'canceled', retryable: false } } as const;
const failed = { ok: false, diagnostic: { code: 'operation_failed', retryable: false } } as const;

function missingFile(error: unknown): boolean {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function unavailableHookFile(location: HookLocation, path: string): HookFile {
    return {
        location, path, bytes: Buffer.alloc(0),
        entries: [{ key: 'invalid-file', name: basename(path), event: '', enabled: null, definition: {} }],
        readOnlyReason: 'unreadable',
    };
}

/** Apply vendor hook configuration within the resolved Session's native config scopes. */
export function createManagedSessionHookFileOperations(input: Readonly<{
    definition: HookFiles;
    launchScope: Parameters<HookFiles['locations']>[0];
}>): NonNullable<AgentSessionRuntime['managedSessionHooks']> {
    const { definition: hookFiles, launchScope } = input;
    const { key: stateKey, enabledValue, cascading } = hookFiles.booleanState ?? { key: 'enabled', enabledValue: true };
    const restartRequired = hookFiles.restartRequired ?? true;

    async function readHookFile(location: HookLocation, declaredPath: string): Promise<HookFile | null> {
        let path = declaredPath;
        try {
            const physical = await resolveExternalSessionHookPhysicalTargetPath(declaredPath);
            if (!physical) return unavailableHookFile(location, path);
            path = physical;
            const read = await readAgentHookConfigurationBytes(path);
            if (read.kind === 'missing') return null;
            if (read.kind !== 'found' || !isUtf8(read.bytes)) return unavailableHookFile(location, path);
            const bytes = read.bytes;
            const text = bytes.toString('utf8');
            if (hookFiles.readTextDocument) {
                const entries = hookFiles.readTextDocument(text, declaredPath);
                return entries === null ? unavailableHookFile(location, path) : { location, path, bytes, entries };
            }

            let document: PluginJsonValueV2;
            let readOnlyReason: ReadOnlyReason | undefined;
            try {
                document = PluginJsonValueV2Schema.parse(JSON.parse(text));
            } catch {
                const { default: json5 } = await import('json5');
                document = PluginJsonValueV2Schema.parse(json5.parse(text));
                readOnlyReason = 'edit_in_file';
            }
            const entries = location.stateScope === 'all_hooks'
                ? readGlobalSetting(document, declaredPath)
                : hookFiles.readDocument(document, declaredPath);
            if (entries === null || entries.some(({ definition }) =>
                definition[stateKey] !== undefined && typeof definition[stateKey] !== 'boolean'
            )) return unavailableHookFile(location, path);
            return { location, path, bytes, document, entries, readOnlyReason };
        } catch {
            return unavailableHookFile(location, path);
        }
    }

    function readGlobalSetting(document: PluginJsonValueV2, path: string): readonly HookEntry[] | null {
        if (typeof document !== 'object' || document === null || Array.isArray(document)) return null;
        const state = document[stateKey];
        if (state === undefined) return [];
        return [{ key: 'global-hook-setting', name: basename(path), event: '', definition: { [stateKey]: state } }];
    }

    async function readHookLocation(location: HookLocation, signal?: AbortSignal): Promise<readonly (HookFile | null)[]> {
        if (location.kind === 'file') {
            const current = await readHookFile(location, location.path);
            if (current || !location.legacyPath) return [current];
            const legacy = await readHookFile(location, location.legacyPath);
            return [legacy && {
                ...legacy, readOnlyReason: legacy.readOnlyReason === 'unreadable' ? 'unreadable' : 'legacy_file',
            }];
        }

        const directory = await readdir(location.path, { withFileTypes: true })
            .catch(error => missingFile(error) ? [] : null);
        signal?.throwIfAborted();
        if (directory === null) return [unavailableHookFile(location, location.path)];
        const extension = hookFiles.readTextDocument ? '.toml' : '.json';
        const paths = directory.filter(entry => entry.isFile() && entry.name.endsWith(extension))
            .map(entry => join(location.path, entry.name)).sort();
        return Promise.all(paths.map(path => readHookFile(location, path)));
    }

    async function readHooks(signal?: AbortSignal) {
        signal?.throwIfAborted();
        let cwd = launchScope.cwd;
        let hasWorkspaceScope = true;
        if (hookFiles.workspaceRoot) {
            const { resolveGitCheckpointBackendContext } = await import('@/scm/checkpoints/gitCheckpointAdapter');
            const root = (await resolveGitCheckpointBackendContext({ cwd }))?.detection.rootPath;
            hasWorkspaceScope = !!root || hookFiles.workspaceRoot === 'git_worktree_or_cwd';
            cwd = root ?? cwd;
        }
        signal?.throwIfAborted();
        const locations = hookFiles.locations({ ...launchScope, cwd, launchCwd: launchScope.cwd })
            .filter(location => hasWorkspaceScope || location.scope !== 'workspace');
        const files = (await Promise.all(locations.map(location => readHookLocation(location, signal)))).flat();
        signal?.throwIfAborted();
        const records = files.flatMap(file => file?.entries.map(entry => ({ file, entry })) ?? []);
        type HookRecord = (typeof records)[number];

        const globallyConfigured = records.find(({ file, entry }) =>
            file.location.stateScope === 'all_hooks' && typeof entry.definition[stateKey] === 'boolean');
        const globallyDisabled = globallyConfigured && globallyConfigured.entry.definition[stateKey] !== enabledValue;
        const cascadingDecider = cascading
            ? records.find(({ entry }) => typeof entry.definition[stateKey] === 'boolean')
            : undefined;
        const cascadeTarget = cascadingDecider ?? (cascading
            ? records.find(({ file }) => !file.readOnlyReason && file.document !== undefined)
            : undefined);

        const disabledEvents = new Set<string>();
        let managedOnly = false;
        for (const { file, entry } of records) {
            if (file.location.scope !== 'managed') continue;
            if (entry.policyEffect === 'disable_event') disabledEvents.add(entry.event);
            if (entry.policyEffect === 'managed_only') managedOnly = true;
        }

        function readOnlyReasonFor({ file }: HookRecord): ReadOnlyReason | undefined {
            if (file.readOnlyReason) return file.readOnlyReason;
            if (file.location.scope === 'managed' || file.location.scope === 'plugin') return 'policy';
            if (hookFiles.readTextDocument || file.location.readOnly || file.location.stateScope === 'all_hooks') return 'edit_in_file';
            return undefined;
        }

        return records.map(record => {
            const { file, entry } = record;
            const { [stateKey]: state, ...identity } = entry.definition;
            const target = cascadeTarget ?? record;
            const allHooksSetting = file.location.stateScope === 'all_hooks';
            const disabledByPolicy = !entry.policyEffect
                && (disabledEvents.has(entry.event) || (managedOnly && file.location.scope !== 'managed'));
            const disabledByAllHooksSetting = globallyDisabled && !allHooksSetting;
            const reason = file.readOnlyReason
                ?? (disabledByPolicy ? 'policy' : undefined)
                ?? (disabledByAllHooksSetting ? 'all_hooks_setting' : undefined)
                ?? readOnlyReasonFor(record)
                ?? readOnlyReasonFor(target);
            const stateToShow = cascadingDecider?.entry.definition[stateKey] ?? state;
            const row: ManagedSessionHookInventoryRowV1 = {
                id: computeSha256HexDigest(JSON.stringify([file.path, entry.key, identity])),
                name: entry.name, event: entry.event, source: file.path, scope: file.location.scope,
                enabled: entry.enabled === null ? null
                    : !disabledByPolicy && !disabledByAllHooksSetting
                        && (entry.enabled ?? (stateToShow === undefined || stateToShow === enabledValue)),
                restartRequired,
                policyReadOnly: reason !== undefined,
                ...(reason && { readOnlyReason: reason }),
                ...(allHooksSetting && entry.key === 'global-hook-setting' && { kind: 'all_hooks_setting' }),
            };
            return { target, row };
        });
    }

    const operations: NonNullable<AgentSessionRuntime['managedSessionHooks']> = {
        async list(options) {
            try {
                const entries = await readHooks(options?.signal);
                return { ok: true, hooks: entries.map(({ row }) => row) };
            } catch {
                return options?.signal?.aborted ? canceled : failed;
            }
        },
    };
    if (hookFiles.readTextDocument) return operations;

    return {
        ...operations,
        async setEnabled(request, options) {
            try {
                const match = (await readHooks(options?.signal)).find(({ row }) => row.id === request.hookId);
                if (!match) return { ok: false, diagnostic: { code: 'hook_not_found', retryable: false } };
                const { row, target: { file, entry } } = match;
                if (row.policyReadOnly || file.document === undefined) {
                    return { ok: false, diagnostic: { code: 'permission_denied', retryable: false } };
                }
                const result = { ok: true, enabled: request.enabled, restartRequired } as const;
                if (row.enabled === request.enabled) return result;
                entry.definition[stateKey] = request.enabled === enabledValue;
                const updated = Buffer.from(`${JSON.stringify(file.document, null, 2)}\n`);
                if (updated.byteLength > MAX_AGENT_HOOK_CONFIGURATION_BYTES) return failed;
                const write = await commitGuardedFileReplace({
                    destPath: file.path, expectation: computeSha256HexDigest(file.bytes),
                    source: { kind: 'bytes', bytes: updated },
                    prepareCommit: async () => options?.signal?.throwIfAborted(),
                });
                if (write.success) return result;
                if (options?.signal?.aborted) return canceled;
                if (write.errorCode === 'hash_mismatch' || write.errorCode === 'expected_file_missing') {
                    return { ok: false, diagnostic: { code: 'operation_failed', retryable: true } };
                }
                return { ok: false, diagnostic: { code: 'outcome_unknown', retryable: false } };
            } catch {
                return options?.signal?.aborted ? canceled : failed;
            }
        },
    };
}
