import type { PluginCollectionContractRefV1 } from '@happier-dev/protocol/plugins/data/collectionContractRefV1';
import { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityCollectionWritersClaimActionOutputV1Schema } from '@happier-dev/protocol/plugins/availability';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { readPrecomputedDeclarationField } from '@happier-dev/protocol/plugins/contributions/deferredDeclarationFields';
import { normalizePluginAccountCollectionContractV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { computePluginManifestDigestV2 } from '@happier-dev/protocol/plugins/manifest/digest';
import {
    computePluginUiArtifactSha256DigestV1,
    isPluginUiArtifactDigestV1,
    type PluginUiArtifactDigestV1,
} from '@happier-dev/protocol/plugins/ui/artifactIntegrity';
import { apiSocket } from '@/sync/api/session/apiSocket';
import { captureServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { sync } from '@/sync/sync';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { PluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/reader';

type BootstrapRequestAuthority = Readonly<{
    request: (path: string, init?: RequestInit) => Promise<Response>;
    release?: () => Promise<void>;
}>;

export type PluginAccountCollectionContractBootstrapDependencies = Readonly<{
    captureRequestAuthority: (scope: ServerAccountScope) => Promise<BootstrapRequestAuthority>;
    refreshAvailability: (pluginId: string) => Promise<void>;
}>;

export type EnsureActivePluginAccountCollectionContractInput = Readonly<{
    pluginId: string;
    accountLifetime: ActiveServerAccountScopeLifetime;
    signal?: AbortSignal;
    isCurrent?: () => boolean;
    readAvailability: () => PluginAccountAvailabilityReader;
}> & (Readonly<{ ref: PluginCollectionContractRefV1; collectionId?: never }>
    | Readonly<{ ref?: never; collectionId: string }>);

type AccountCollectionContribution = Parameters<typeof normalizePluginAccountCollectionContractV1>[0]['contribution'];
const normalizedContractByManifest = new WeakMap<object, Map<string, ReturnType<typeof normalizePluginAccountCollectionContractV1>>>();
const digestClaimBodyByManifest = new WeakMap<object, Promise<string>>();

function readNormalizedManifestContract(
    pluginId: string,
    manifest: object,
    contribution: AccountCollectionContribution,
): ReturnType<typeof normalizePluginAccountCollectionContractV1> {
    let byId = normalizedContractByManifest.get(manifest);
    if (!byId) {
        byId = new Map();
        normalizedContractByManifest.set(manifest, byId);
    }
    const cached = byId.get(contribution.id);
    if (cached) return cached;
    const normalized = normalizePluginAccountCollectionContractV1({ pluginId, contribution });
    byId.set(contribution.id, normalized);
    return normalized;
}

async function computeManifestDigestAsync(
    manifest: Parameters<typeof computePluginManifestDigestV2>[0],
): Promise<PluginUiArtifactDigestV1> {
    const precomputed = readPrecomputedDeclarationField(manifest, 'canonicalDeclarationDigest');
    if (precomputed && typeof precomputed.value === 'string' && isPluginUiArtifactDigestV1(precomputed.value)) {
        return precomputed.value;
    }
    const subtle = globalThis.crypto?.subtle;
    if (typeof subtle?.digest === 'function') {
        const { modelPacks, ...otherContributions } = manifest.contributes;
        const preimage = modelPacks?.every(pack => pack.task === undefined)
            ? { ...manifest, contributes: { ...otherContributions, voiceModelPacks: modelPacks } }
            : manifest;
        const bytes = new TextEncoder().encode(createCanonicalJsonSigningInput(preimage));
        return await computePluginUiArtifactSha256DigestV1(bytes, async (input) => {
            const buffer = input.byteOffset === 0 && input.byteLength === input.buffer.byteLength
                ? input.buffer as ArrayBuffer
                : input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength) as ArrayBuffer;
            return new Uint8Array(await subtle.digest('SHA-256', buffer));
        });
    }
    return computePluginManifestDigestV2(manifest);
}

function readDigestClaimBody(manifest: Parameters<typeof computePluginManifestDigestV2>[0]): Promise<string> {
    const cached = digestClaimBodyByManifest.get(manifest);
    if (cached !== undefined) return cached;
    const pending = computeManifestDigestAsync(manifest)
        .catch(() => computePluginManifestDigestV2(manifest))
        .then((manifestDigestSha256) => JSON.stringify({ pluginId: manifest.id, manifestDigestSha256 }));
    digestClaimBodyByManifest.set(manifest, pending);
    void pending.catch(() => {
        if (digestClaimBodyByManifest.get(manifest) === pending) digestClaimBodyByManifest.delete(manifest);
    });
    return pending;
}

export function createPluginAccountCollectionContractBootstrap(
    dependencies: PluginAccountCollectionContractBootstrapDependencies,
): (input: EnsureActivePluginAccountCollectionContractInput) => Promise<boolean> {
    // Only pending work is shared. Currentness and the admitted writer remain
    // facts read afresh from Availability, never a second retained claim store.
    const pending = new Map<string, Readonly<{ lifetime: ActiveServerAccountScopeLifetime; promise: Promise<boolean> }>>();
    const current = (input: EnsureActivePluginAccountCollectionContractInput) => input.accountLifetime.isCurrent()
        && !input.signal?.aborted && input.isCurrent?.() !== false;
    const admitted = (input: EnsureActivePluginAccountCollectionContractInput) => input.readAvailability().readCurrentCollectionContract({
        pluginId: input.pluginId, collectionId: input.ref?.collectionId ?? input.collectionId!,
        ...(input.ref ? { ref: input.ref } : {}),
    }).kind === 'available';
    return async input => {
        if (!current(input)) return false;
        if (admitted(input)) return true;
        const selected = await input.readAvailability().ensureCurrentAccountExecution(input.pluginId);
        if (!current(input)) return false;
        if (selected.kind !== 'available' || selected.release !== null || selected.sourceCustody.kind !== 'bundled_first_party'
            || selected.sourceCustody.packagedRuntime.kind !== 'source_declaration') return false;
        const targetCollectionId = input.ref?.collectionId ?? input.collectionId!;
        if (input.ref && input.ref.pluginId !== input.pluginId) return false;
        const contribution = selected.manifest.contributes.accountCollections.find(candidate => candidate.id === targetCollectionId);
        if (!contribution) return false;
        if (input.ref) {
            if (contribution.schemaVersion !== input.ref.schemaVersion) return false;
            const normalized = readNormalizedManifestContract(input.pluginId, selected.manifest, contribution);
            if (normalized.contractDigest !== input.ref.contractDigest || normalized.pluginId !== input.ref.pluginId) return false;
        }
        const key = `${input.accountLifetime.scope.serverId}\0${input.accountLifetime.scope.accountId}\0${input.pluginId}\0${selected.custodyId}`;
        const incumbent = pending.get(key);
        let operation = incumbent?.lifetime === input.accountLifetime ? incumbent.promise : undefined;
        if (!operation) {
            operation = (async () => {
                const controller = new AbortController();
                const retirement = input.accountLifetime.onRetire(() => controller.abort());
                let authority: BootstrapRequestAuthority | null = null;
                try {
                    authority = await dependencies.captureRequestAuthority(input.accountLifetime.scope);
                    const selection = input.readAvailability().readCurrentAccountExecution(input.pluginId);
                    if (!input.accountLifetime.isCurrent() || selection.kind !== 'available' || selection.custodyId !== selected.custodyId) return false;
                    const { request } = authority;
                    const sendClaim = (body: string) => request(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.collectionWriters.claim'], {
                        method: 'POST', headers: { 'Content-Type': 'application/json' },
                        body, signal: controller.signal,
                    });
                    const claimBody = await readDigestClaimBody(selected.manifest);
                    if (!input.accountLifetime.isCurrent()) return false;
                    let response = await sendClaim(claimBody);
                    if (response.status === 404 && (await response.json())?.error === 'plugin_declaration_not_found') {
                        if (!input.accountLifetime.isCurrent()) return false;
                        response = await sendClaim(JSON.stringify({ manifest: selected.manifest }));
                    }
                    if (!response.ok) return false;
                    const result = PluginAvailabilityCollectionWritersClaimActionOutputV1Schema.safeParse(await response.json());
                    if (!result.success || result.data.intent.pluginId !== input.pluginId || !input.accountLifetime.isCurrent()) return false;
                    // The server derives and publishes the writer. Only the incumbent
                    // sync refresh can make that result visible to Data admission.
                    await dependencies.refreshAvailability(input.pluginId);
                    return input.accountLifetime.isCurrent();
                } catch {
                    return false;
                } finally {
                    retirement.dispose();
                    await authority?.release?.();
                }
            })();
            pending.set(key, { lifetime: input.accountLifetime, promise: operation });
            const completed = operation;
            void completed.finally(() => { if (pending.get(key)?.promise === completed) pending.delete(key); }).catch(() => {});
        }
        const shared = operation;
        const signal = input.signal;
        if (!signal) return await shared && current(input) && admitted(input);
        return await new Promise<boolean>(resolve => {
            const abort = () => { signal.removeEventListener('abort', abort); resolve(false); };
            signal.addEventListener('abort', abort, { once: true });
            if (signal.aborted) { abort(); return; }
            void shared.then(result => { signal.removeEventListener('abort', abort); resolve(result && current(input) && admitted(input)); }, abort);
        });
    };
}

export const ensureActivePluginAccountCollectionContract = createPluginAccountCollectionContractBootstrap({
    captureRequestAuthority: async scope => {
        const authority = await captureServerRequestAuthorityForServerAccountScope({ scope,
            activeRequest: (path, init) => apiSocket.request(path, init) });
        return { request: authority.request, release: authority.release };
    },
    refreshAvailability: async pluginId => { await sync.refreshPluginAccountAvailability([pluginId]); },
});
