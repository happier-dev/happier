import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { DeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import type { NativeUsageCaptureAuthority } from './nativeUsageCaptureState';

type NativeUsageAccountingIdentityScope = Readonly<{
    authority: NativeUsageCaptureAuthority;
    storage: DeviceLocalSecretStorage;
    agent: PluginContributionIdentityV1;
}>;

export type NativeUsageAccountingIdentityInput = NativeUsageAccountingIdentityScope & Readonly<{
    sourceKey: string;
    nativeSessionId?: string;
    inferenceId?: string;
}>;

function accountingIdentityScope(input: NativeUsageAccountingIdentityScope) {
    return [input.authority.serverId, input.authority.accountId, input.authority.machineId,
        input.agent.pluginId, input.agent.localId];
}

function deriveAccountingKey(storage: DeviceLocalSecretStorage, parts: readonly string[]): string {
    return storage.deriveOpaqueIdentity({ purpose: 'usage_accounting_identity', value: JSON.stringify(parts) });
}

export function deriveNativeUsageOverlapIdentity(input: NativeUsageAccountingIdentityScope & {
    nativeSessionId: string; inferenceId?: string; observationId?: string; publication?: 'observation';
    derivedNativeSessionKey?: string;
}): { nativeSessionKey: string; responseKey?: string; publicationKey?: string } {
    const scope = [...accountingIdentityScope(input), input.nativeSessionId];
    const responseKey = input.inferenceId ? deriveAccountingKey(input.storage, ['overlap-response', ...scope, input.inferenceId]) : undefined;
    return {
        nativeSessionKey: input.derivedNativeSessionKey ?? deriveAccountingKey(input.storage, ['overlap-session', ...scope]),
        ...(responseKey ? { responseKey } : {}),
        ...(input.observationId ? { publicationKey: (input.publication === 'observation' ? undefined : responseKey)
            ?? deriveAccountingKey(input.storage, ['overlap-checkpoint', ...scope, input.observationId]) } : {}),
    };
}

export function deriveNativeUsageAccountingIdentity(input: NativeUsageAccountingIdentityInput): {
    sourceRootKey: string; nativeSessionKey?: string; externalKey?: string;
} {
    const derive = (parts: readonly string[]) => deriveAccountingKey(input.storage, parts);
    const scope = [...accountingIdentityScope(input), input.sourceKey];
    const sourceRootKey = derive(['root', ...scope]);
    const nativeSessionKey = input.nativeSessionId ? derive(['session', ...scope, input.nativeSessionId]) : undefined;
    const externalKey = input.nativeSessionId && input.inferenceId
        ? derive(['inference', ...scope, input.nativeSessionId, input.inferenceId]) : undefined;
    return { sourceRootKey, ...(nativeSessionKey ? { nativeSessionKey } : {}), ...(externalKey ? { externalKey } : {}) };
}

/** Per-collector bounded memoizer sharing the exact same HMAC primitives without redundant per-row derivations. */
export function createNativeUsageAccountingIdentityCache(input: Readonly<{
    authority: NativeUsageCaptureAuthority;
    storage: DeviceLocalSecretStorage;
}>) {
    type SourceScopeCache = {
        readonly scope: readonly string[];
        readonly agentScope: readonly string[];
        sourceRootKey?: string;
        readonly sessionKeys: Map<string, string>;
        readonly overlapSessionKeys: Map<string, string>;
        readonly externalKeys: Map<string, string>;
    };
    const bySource = new Map<string, SourceScopeCache>();
    const entryFor = (agent: PluginContributionIdentityV1, sourceKey: string): SourceScopeCache => {
        const cacheKey = JSON.stringify([agent.pluginId, agent.localId, sourceKey]);
        let entry = bySource.get(cacheKey);
        if (!entry) {
            const agentScope = accountingIdentityScope({ authority: input.authority, storage: input.storage, agent });
            entry = {
                scope: [...agentScope, sourceKey],
                agentScope,
                sessionKeys: new Map(),
                overlapSessionKeys: new Map(),
                externalKeys: new Map(),
            };
            bySource.set(cacheKey, entry);
        }
        return entry;
    };
    return {
        sourceRootKey(agent: PluginContributionIdentityV1, sourceKey: string): string {
            const entry = entryFor(agent, sourceKey);
            return (entry.sourceRootKey ??= deriveAccountingKey(input.storage, ['root', ...entry.scope]));
        },
        nativeSessionKey(agent: PluginContributionIdentityV1, sourceKey: string, nativeSessionId: string | undefined): string | undefined {
            if (!nativeSessionId) return undefined;
            const entry = entryFor(agent, sourceKey);
            let derived = entry.sessionKeys.get(nativeSessionId);
            if (derived === undefined) {
                derived = deriveAccountingKey(input.storage, ['session', ...entry.scope, nativeSessionId]);
                entry.sessionKeys.set(nativeSessionId, derived);
            }
            return derived;
        },
        externalKey(
            agent: PluginContributionIdentityV1,
            sourceKey: string,
            nativeSessionId: string | undefined,
            inferenceId: string | undefined,
        ): string | undefined {
            if (!nativeSessionId || !inferenceId) return undefined;
            const entry = entryFor(agent, sourceKey);
            const composite = `${nativeSessionId}\0${inferenceId}`;
            let derived = entry.externalKeys.get(composite);
            if (derived === undefined) {
                derived = deriveAccountingKey(input.storage, ['inference', ...entry.scope, nativeSessionId, inferenceId]);
                entry.externalKeys.set(composite, derived);
            }
            return derived;
        },
        overlapIdentity(
            agent: PluginContributionIdentityV1,
            sourceKey: string,
            nativeSessionId: string,
            inferenceId?: string,
        ) {
            const entry = entryFor(agent, sourceKey);
            let overlapSessionKey = entry.overlapSessionKeys.get(nativeSessionId);
            if (overlapSessionKey === undefined) {
                overlapSessionKey = deriveAccountingKey(input.storage, ['overlap-session', ...entry.agentScope, nativeSessionId]);
                entry.overlapSessionKeys.set(nativeSessionId, overlapSessionKey);
            }
            return deriveNativeUsageOverlapIdentity({
                authority: input.authority,
                storage: input.storage,
                agent,
                nativeSessionId,
                inferenceId,
                derivedNativeSessionKey: overlapSessionKey,
            });
        },
        prunePending(
            agent: PluginContributionIdentityV1,
            sourceKey: string,
            pending: readonly { nativeSessionId: string; inferenceId?: string; observation: { key?: string | null } }[],
        ): void {
            const entry = bySource.get(JSON.stringify([agent.pluginId, agent.localId, sourceKey]));
            if (!entry) return;
            if (pending.length === 0) {
                entry.externalKeys.clear();
                entry.sessionKeys.clear();
                entry.overlapSessionKeys.clear();
                return;
            }
            if (entry.externalKeys.size > pending.length + 64) {
                const liveExternal = new Set<string>();
                const liveSessions = new Set<string>();
                for (const row of pending) {
                    liveSessions.add(row.nativeSessionId);
                    const id = row.inferenceId ?? row.observation.key ?? undefined;
                    if (id) liveExternal.add(`${row.nativeSessionId}\0${id}`);
                }
                for (const key of entry.externalKeys.keys()) {
                    if (!liveExternal.has(key)) entry.externalKeys.delete(key);
                }
                for (const key of entry.sessionKeys.keys()) {
                    if (!liveSessions.has(key)) entry.sessionKeys.delete(key);
                }
                for (const key of entry.overlapSessionKeys.keys()) {
                    if (!liveSessions.has(key)) entry.overlapSessionKeys.delete(key);
                }
            }
        },
        clear(): void {
            bySource.clear();
        },
    };
}
