import type { PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { createPackageAssetArchiveV1 } from '@happier-dev/protocol/plugins/availability';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import { createPluginContextualResourceReadClient, type PluginSurfaceResourceReadTransport } from '@/components/plugins/surfaces/pluginSurfaceResourceRead';
import {
    publishActivePluginAccountPackageAssets,
    type ActivePluginAccountHostedArtifactPublisher,
    type ActivePluginAccountPackageAssetsPublishResult,
} from '@/sync/api/plugins/availability/activePluginAccountHostedArtifactRead';
import { log } from '@/log';
import { selectActiveServerAccountScopeForServer, type ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';

import type { PluginAccountAvailabilityReader } from './reader';

export type PluginAccountPackageAssetPublicationInput = Readonly<{
    pluginId: string;
    reader: PluginAccountAvailabilityReader;
    accountLifetime: ActiveServerAccountScopeLifetime;
    projection: PluginProjectionV2;
    daemon: Readonly<{ serverId: string | null; serverIdentityId: string; machineId: string }>;
    isCurrent: () => boolean;
    signal?: AbortSignal;
}>;

export type PluginAccountPackageAssetPublicationDependencies = Readonly<{
    resourceRead?: PluginSurfaceResourceReadTransport;
    publisher?: Pick<ActivePluginAccountHostedArtifactPublisher, 'publishPackageAssets'>;
}>;

function readPublicationSource(input: PluginAccountPackageAssetPublicationInput) {
    if (!input.isCurrent() || input.signal?.aborted) return null;
    if (!input.accountLifetime.isCurrent()) return { kind: 'blocked', code: 'account_scope_retired' } as const;
    if (!selectActiveServerAccountScopeForServer(input.accountLifetime.scope, input.daemon.serverId)) {
        return { kind: 'blocked', code: 'server_scope_mismatch' } as const;
    }
    const admitted = input.reader.readCurrentHostedPackageAssetPublicationTarget({ pluginId: input.pluginId });
    if (admitted.kind !== 'available') return null;
    const installed = input.projection.installedPackagesById[input.pluginId];
    if (!installed?.enabled || installed.id !== input.pluginId || !installed.immutableGenerationId || !installed.occurrenceId || installed.source.kind === 'path'
        || installed.version !== admitted.target.release.version) return null;
    const inventory = input.reader.readMaterializations();
    if (inventory.kind !== 'available') return null;
    // Filter only by the supplied origin, never by whichever candidate is
    // newest, trusted or content-matched. Ambiguous origin stays unavailable.
    const exact = inventory.materializations.filter((materialization) => (
        materialization.serverIdentityId === input.daemon.serverIdentityId
        && materialization.machineId === input.daemon.machineId
        && materialization.pluginId === input.pluginId
    ));
    if (exact.length !== 1) return null;
    const materialization = exact[0]!;
    if (!materialization.enabled || !materialization.portableRelease || materialization.trustState !== 'trusted'
        || materialization.version !== admitted.target.release.version) return null;
    const classification = input.reader.classifyRelease(materialization);
    if (classification.validation.kind !== 'admitted' || classification.releaseContent !== 'matched') return null;
    return {
        kind: 'ready' as const,
        target: admitted.target,
        materializationId: materialization.materializationId,
        installedGeneration: installed.immutableGenerationId,
        occurrenceId: installed.occurrenceId,
    };
}

function samePublicationSource(
    left: ReturnType<typeof readPublicationSource>,
    right: ReturnType<typeof readPublicationSource>,
): boolean {
    if (!left || !right) return left === right;
    if (left.kind === 'blocked') return right.kind === 'blocked' && left.code === right.code;
    if (right.kind !== 'ready') return false;
    return left.installedGeneration === right.installedGeneration && left.occurrenceId === right.occurrenceId
        && left.materializationId === right.materializationId
        && left.target.release.version === right.target.release.version
        && left.target.descriptor.archiveDigestSha256 === right.target.descriptor.archiveDigestSha256;
}

type PublicationFailure = Readonly<{ kind: 'failed'; stage: 'resource' | 'archive' | 'publish'; code: string }>;

function safeFailureCode(code: unknown): string {
    return typeof code === 'string' && /^[a-z][a-z0-9_.-]{0,80}$/i.test(code) ? code : 'unexpected_error';
}

function reportPublicationFailure(stage: string, code: string): void {
    log.log(`Plugin Account package asset publication stopped at ${stage} (${safeFailureCode(code)})`);
}

/**
 * The present-client producer for declared package assets. Availability owns
 * hosting admission; the exact selected daemon owns Resource reads; Protocol
 * owns archive construction/integrity; the Account publisher owns envelopes
 * and transport. Rendering never calls this producer or falls back to a daemon.
 */
export async function acquireAndPublishPluginAccountPackageAssets(
    input: PluginAccountPackageAssetPublicationInput,
    dependencies: PluginAccountPackageAssetPublicationDependencies = {},
): Promise<ActivePluginAccountPackageAssetsPublishResult | PublicationFailure
    | Extract<ReturnType<typeof readPublicationSource>, { kind: 'blocked' }> | void> {
    const source = readPublicationSource(input);
    if (!source) return;
    if (source.kind === 'blocked') return source;
    const sourceIsCurrent = () => samePublicationSource(source, readPublicationSource(input));

    const cancellation = new AbortController();
    const merged = mergeAbortSignals([cancellation.signal, input.signal]);
    const signal = merged.signal;
    const retirement = input.accountLifetime.onRetire(() => cancellation.abort());
    const unsubscribe = input.reader.subscribe(() => {
        if (!sourceIsCurrent()) cancellation.abort();
    });
    const isCurrent = () => !signal?.aborted && sourceIsCurrent();
    let stage: PublicationFailure['stage'] = 'resource';
    try {
        const client = createPluginContextualResourceReadClient({
            pluginId: input.pluginId,
            resource: {
                machineId: input.daemon.machineId,
                serverId: input.daemon.serverId,
                accountId: input.accountLifetime.scope.accountId,
                expectedCallerOccurrenceId: source.occurrenceId,
                ...(dependencies.resourceRead ? { read: dependencies.resourceRead } : {}),
            },
            isCurrent,
        });
        const files = new Map<string, Uint8Array>();
        for (const resource of source.target.descriptor.resources) {
            if (!isCurrent()) return;
            const read = await client.readResource(resource.resourceId, { signal });
            if (!isCurrent() || read.contentType !== resource.mimeType
                || read.digest !== resource.digestSha256 || read.bytes.byteLength !== resource.byteSize) return;
            files.set(resource.path, read.bytes);
        }
        stage = 'archive';
        const archive = createPackageAssetArchiveV1({
            manifest: source.target.normalizedManifest,
            files: [...files].map(([path, bytes]) => ({ path, bytes })),
        });
        if (!archive || !sameStrictJsonValue(archive.descriptor, source.target.descriptor) || !isCurrent()) return;
        stage = 'publish';
        const publish = dependencies.publisher?.publishPackageAssets ?? publishActivePluginAccountPackageAssets;
        const result = await publish({ accountLifetime: input.accountLifetime, release: source.target.release, archive, signal });
        return isCurrent() ? result : undefined;
    } catch (error) {
        const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
        return { kind: 'failed', stage, code: safeFailureCode(code) };
    } finally {
        unsubscribe();
        retirement.dispose();
        merged.dispose();
    }
}

/** One mounted attempt per material source/admission change; no automatic retry. */
export function observePluginAccountPackageAssetPublication(
    input: PluginAccountPackageAssetPublicationInput,
    dependencies: PluginAccountPackageAssetPublicationDependencies = {},
): () => void {
    let previous: ReturnType<typeof readPublicationSource> = null;
    let acquisition: AbortController | null = null;
    const update = () => {
        const next = readPublicationSource(input);
        if (samePublicationSource(previous, next)) return;
        previous = next;
        acquisition?.abort();
        acquisition = null;
        if (!next) return;
        if (next.kind === 'blocked') {
            reportPublicationFailure('source', next.code);
            return;
        }
        const controller = new AbortController();
        acquisition = controller;
        const merged = mergeAbortSignals([controller.signal, input.signal]);
        void acquireAndPublishPluginAccountPackageAssets({ ...input, signal: merged.signal }, dependencies)
            .then((result) => {
                if (!result || merged.signal?.aborted) return;
                if (result.kind === 'failed') reportPublicationFailure(result.stage, result.code);
                if (result.kind === 'unavailable') reportPublicationFailure('publish', result.code);
                if (result.kind === 'blocked') reportPublicationFailure('source', result.code);
            })
            .finally(() => merged.dispose());
    };
    const unsubscribe = input.reader.subscribe(update);
    update();
    return () => {
        acquisition?.abort();
        unsubscribe();
    };
}
