import { releaseCompletedServerRequest } from '@/sync/runtime/orchestration/serverScopedRpc/releaseCompletedServerRequest';
import { doesPluginCollectionContractMatchRefV1, type PluginCollectionContractRefV1 } from '@happier-dev/protocol/plugins/data/collectionContractRefV1';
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
import { createActivePluginCollectionClientForContractRef } from '@/sync/api/plugins/data/activePluginCollectionClient';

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
const utf8Encoder = new TextEncoder();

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

type DigestClaimComputation = Readonly<{
    digest: PluginUiArtifactDigestV1;
    /** Exact canonical JSON string of the digest preimage when computed via `createCanonicalJsonSigningInput`. */
    canonicalPreimageJson?: string;
    /** Whether `preimage.contributes` renamed `modelPacks` to `voiceModelPacks`. */
    rewrittenForVoiceModelPacks?: boolean;
}>;

async function computeManifestDigestAsync(
    manifest: Parameters<typeof computePluginManifestDigestV2>[0],
): Promise<DigestClaimComputation> {
    const precomputed = readPrecomputedDeclarationField(manifest, 'canonicalDeclarationDigest');
    if (precomputed && typeof precomputed.value === 'string' && isPluginUiArtifactDigestV1(precomputed.value)) {
        return { digest: precomputed.value };
    }
    const subtle = globalThis.crypto?.subtle;
    if (typeof subtle?.digest === 'function') {
        const { modelPacks, ...otherContributions } = manifest.contributes;
        const rewrittenForVoiceModelPacks = Boolean(modelPacks?.every(pack => pack.task === undefined));
        const preimage = rewrittenForVoiceModelPacks
            ? { ...manifest, contributes: { ...otherContributions, voiceModelPacks: modelPacks } }
            : manifest;
        const canonicalJson = createCanonicalJsonSigningInput(preimage);
        const bytes = utf8Encoder.encode(canonicalJson);
        const digest = await computePluginUiArtifactSha256DigestV1(bytes, async (input) => {
            const buffer = input.byteOffset === 0 && input.byteLength === input.buffer.byteLength
                ? input.buffer as ArrayBuffer
                : input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength) as ArrayBuffer;
            return new Uint8Array(await subtle.digest('SHA-256', buffer));
        });
        return { digest, canonicalPreimageJson: canonicalJson, rewrittenForVoiceModelPacks };
    }
    return { digest: computePluginManifestDigestV2(manifest) };
}

function readDigestClaimBody(
    manifest: Parameters<typeof computePluginManifestDigestV2>[0],
    onCanonicalPreimage?: (json: string, rewrittenForVoiceModelPacks: boolean) => void,
): Promise<string> {
    const cached = digestClaimBodyByManifest.get(manifest);
    if (cached !== undefined) return cached;
    const pending = computeManifestDigestAsync(manifest)
        .catch((): DigestClaimComputation => ({ digest: computePluginManifestDigestV2(manifest) }))
        .then(({ digest, canonicalPreimageJson, rewrittenForVoiceModelPacks }) => {
            if (canonicalPreimageJson !== undefined) {
                onCanonicalPreimage?.(canonicalPreimageJson, rewrittenForVoiceModelPacks === true);
            }
            return JSON.stringify({ pluginId: manifest.id, manifestDigestSha256: digest });
        });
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
    const readAdmission = (input: EnsureActivePluginAccountCollectionContractInput) => input.readAvailability().readCurrentCollectionContract({
        pluginId: input.pluginId, collectionId: input.ref?.collectionId ?? input.collectionId!,
        ...(input.ref ? { ref: input.ref } : {}),
    });
    const admitted = (input: EnsureActivePluginAccountCollectionContractInput) => readAdmission(input).kind === 'available';
    return async input => {
        if (!current(input)) return false;
        const admission = readAdmission(input);
        if (admission.kind === 'available') {
            const intent = input.readAvailability().readCurrentAccountIntent(input.pluginId);
            const writer = intent?.desiredVersion === null
                ? intent.writableCollections.find(ref => ref.collectionId === admission.ref.collectionId)
                : undefined;
            // Versioned updates have their own owner. A same-version compiled
            // reader can be available before its declaration has been claimed.
            if (!writer || writer.schemaVersion !== admission.ref.schemaVersion
                || doesPluginCollectionContractMatchRefV1(writer, admission.ref)) return true;
        }
        const selected = await input.readAvailability().ensureCurrentAccountExecution(input.pluginId);
        if (!current(input)) return false;
        if (selected.kind !== 'available' || selected.release !== null || selected.sourceCustody.kind !== 'bundled_first_party'
            || selected.sourceCustody.packagedRuntime.kind !== 'source_declaration') return admission.kind === 'available';
        const requested = admission.kind === 'available' ? admission.ref : input.ref;
        const targetCollectionId = requested?.collectionId ?? input.collectionId!;
        if (requested && requested.pluginId !== input.pluginId) return admission.kind === 'available';
        const contribution = selected.manifest.contributes.accountCollections.find(candidate => candidate.id === targetCollectionId);
        if (!contribution) return admission.kind === 'available';
        if (requested) {
            if (contribution.schemaVersion !== requested.schemaVersion) return admission.kind === 'available';
            const normalized = readNormalizedManifestContract(input.pluginId, selected.manifest, contribution);
            if (!doesPluginCollectionContractMatchRefV1(normalized, requested)) return admission.kind === 'available';
        }
        if (admission.kind === 'available') {
            // A retained bundle can already read through a newer writer. Only
            // Home's exact update refusal can send this reader through claim.
            const result = await createActivePluginCollectionClientForContractRef({ ref: admission.ref,
                accountLifetime: input.accountLifetime, ...(input.signal ? { options: { signal: input.signal } } : {}) });
            if (!current(input)) return false;
            if (result.status !== 'rejected' || result.code !== 'collection_update_required') return true;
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
                    // Hold any transiently computed canonical JSON only for this in-flight claim's
                    // optional 404 fallback so we never walk deferred manifest fields twice and never
                    // retain large JSON strings in a module-global cache.
                    let transientCanonicalPreimageJson: string | undefined;
                    let transientRewrittenForVoiceModelPacks = false;
                    const claimBodyPromise = readDigestClaimBody(selected.manifest, (json, rewritten) => {
                        transientCanonicalPreimageJson = json;
                        transientRewrittenForVoiceModelPacks = rewritten;
                    });
                    const [capturedAuthority, claimBody] = await Promise.all([
                        dependencies.captureRequestAuthority(input.accountLifetime.scope),
                        claimBodyPromise,
                    ]);
                    authority = capturedAuthority;
                    const selection = input.readAvailability().readCurrentAccountExecution(input.pluginId);
                    if (!input.accountLifetime.isCurrent() || selection.kind !== 'available' || selection.custodyId !== selected.custodyId) return false;
                    const { request } = authority;
                    const sendClaim = (body: string) => request(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.collectionWriters.claim'], {
                        method: 'POST', headers: { 'Content-Type': 'application/json' },
                        body, signal: controller.signal,
                    });
                    let response = await sendClaim(claimBody);
                    if (response.status === 404 && (await response.json())?.error === 'plugin_declaration_not_found') {
                        if (!input.accountLifetime.isCurrent()) return false;
                        let fullBody: string;
                        if (transientCanonicalPreimageJson !== undefined) {
                            if (!transientRewrittenForVoiceModelPacks) {
                                fullBody = `{"manifest":${transientCanonicalPreimageJson}}`;
                            } else {
                                const parsed = JSON.parse(transientCanonicalPreimageJson) as {
                                    contributes?: Record<string, unknown>;
                                };
                                if (parsed.contributes && Object.hasOwn(parsed.contributes, 'voiceModelPacks')) {
                                    parsed.contributes.modelPacks = parsed.contributes.voiceModelPacks;
                                    delete parsed.contributes.voiceModelPacks;
                                }
                                fullBody = JSON.stringify({ manifest: parsed });
                            }
                        } else {
                            fullBody = JSON.stringify({ manifest: selected.manifest });
                        }
                        response = await sendClaim(fullBody);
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
                    await releaseCompletedServerRequest(authority);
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
