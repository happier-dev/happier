import { getPluginMachineExecutionOriginRef } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { computePluginUiArtifactSha256DigestV1 } from '@happier-dev/protocol/plugins/ui';
import { createPluginContextualResourceReadClient, type PluginSurfaceResourceReadTransport } from '@/components/plugins/surfaces/pluginSurfaceResourceRead';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import { machinePluginUiResourceRead } from '@/sync/ops/machineContributionRegistryProjection';
import { readPluginUiResourceProjection, type PluginUiProjectionModel } from '../ui/projection';
import {
    PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY,
    readPluginUiAccountExecutableOrigin,
    readPluginUiContributionOrigin,
    readPluginUiProjectionEntryExecutionOrigin,
} from '../ui/projectionOrigins';
import { SUPPORTED_LANGUAGES, type SupportedLanguage } from '@/text/_all';
import { preloadLocaleBundle, readBundledPluginLocaleMessages, readLocaleBundle } from '@/text/localeBundlesSync';
import { readBundledPluginUiAppArtifactAssetBytes } from './bundledPluginUiArtifactAssetReader';
import type { BundledPluginPackagedResource } from './bundledPluginUiArtifactInventory';
import { loadBundledPluginUiArtifacts } from './bundledPluginUiArtifactsLoader';
import { acquirePluginSelectedPackageAssetLease, type PluginProtectedAccountPackageAssetSource } from './packageAssetLease';
import type { PluginAccountAvailabilityReader } from './reader';

/** Resource transport only. Locale choice and JSON interpretation belong to UI i18n. */
export function createPluginUiTranslationResourceByteReader(input: Readonly<{
    accountLifetime: ActiveServerAccountScopeLifetime;
    readCurrentProjection: () => PluginUiProjectionModel | null;
    resourceRead?: PluginSurfaceResourceReadTransport;
    bundledResources?: readonly BundledPluginPackagedResource[];
    packageAssets?: Readonly<{ reader: PluginAccountAvailabilityReader; source: PluginProtectedAccountPackageAssetSource }>;
}>) {
    return async (projection: PluginUiProjectionModel, pluginId: string, resourceId: string, callerSignal?: AbortSignal): Promise<Uint8Array | null> => {
        const resource = readPluginUiResourceProjection(projection.resourcesById, { pluginId, localId: resourceId });
        const installed = projection.installedPackagesById[pluginId];
        if (!resource || !installed?.enabled || installed.id !== pluginId || !installed.occurrenceId
            || resource.resourceKind !== 'asset'
            || !resource.path || resource.contentType !== 'application/json') return null;
        const current = () => {
            const latest = input.readCurrentProjection();
            return input.accountLifetime.isCurrent() && !callerSignal?.aborted
                && latest?.installedPackagesById[pluginId] === installed
                && readPluginUiResourceProjection(latest?.resourcesById, { pluginId, localId: resourceId }) === resource;
        };
        if (!current()) return null;
        const controller = new AbortController();
        const retirement = input.accountLifetime.onRetire(() => controller.abort());
        const merged = mergeAbortSignals([controller.signal, callerSignal]);
        try {
            const accountOrigin = readPluginUiAccountExecutableOrigin(resource);
            if (accountOrigin) {
                // The Account's own copy: a Machine that runs the plugin has an occurrence and version of its own.
                if (!areServerAccountScopesEqual(accountOrigin, input.accountLifetime.scope)
                    || accountOrigin.custodyId !== resource.occurrenceId) return null;
                if (accountOrigin.sourceCustody.kind === 'bundled_first_party') {
                    const bundledResources = input.bundledResources
                        ?? (await loadBundledPluginUiArtifacts()).BUNDLED_PLUGIN_PACKAGED_RESOURCES
                        ?? [];
                    if (!current()) return null;
                    const exact = bundledResources.find(candidate =>
                        candidate.pluginId === pluginId
                        && candidate.resourceId === resourceId && (!resource.digest || candidate.digest === resource.digest));
                    if (exact) {
                        const bytes = await readBundledPluginUiAppArtifactAssetBytes(exact.asset);
                        return current() && bytes && computePluginUiArtifactSha256DigestV1(bytes) === exact.digest ? bytes : null;
                    }
                    if (!input.bundledResources && !resource.digest) {
                        const refs = projection.translationsByPluginId[pluginId]?.resourceIdsByLocale;
                        const locale = refs
                            ? Object.entries(refs).find(([code, id]) => id === resourceId && Object.hasOwn(SUPPORTED_LANGUAGES, code))?.[0]
                            : undefined;
                        if (locale) {
                            await preloadLocaleBundle(locale as SupportedLanguage);
                            if (!current()) return null;
                            const messages = readBundledPluginLocaleMessages(
                                readLocaleBundle(locale as SupportedLanguage),
                                pluginId,
                            );
                            if (messages) return new TextEncoder().encode(JSON.stringify(messages));
                        }
                    }
                    return null;
                }
                if (accountOrigin.sourceCustody.pluginId !== pluginId || accountOrigin.sourceCustody.version !== installed.version) return null;
                if (!input.packageAssets) return null;
                const { reader, source } = input.packageAssets;
                const admission = reader.readCurrentPackageAsset({ pluginId });
                if (admission.kind !== 'available' || admission.packageAsset.releaseVersion !== installed.version) return null;
                const descriptor = admission.packageAsset.descriptor.resources.find(candidate => candidate.resourceId === resourceId);
                if (!descriptor || descriptor.path !== resource.path || descriptor.mimeType !== resource.contentType
                    || (resource.digest && descriptor.digestSha256 !== resource.digest)) return null;
                const acquired = await acquirePluginSelectedPackageAssetLease({ reader, pluginId, source });
                if (acquired.kind !== 'available') return null;
                try {
                    const bytes = current() ? await acquired.lease.readDeclaredAsset(resource.path) : null;
                    return current() && acquired.lease.isCurrent() ? bytes : null;
                } finally { acquired.lease.dispose(); }
            }
            if (resource.occurrenceId !== installed.occurrenceId) return null;
            const { serverId } = input.accountLifetime.scope;
            const origin = readPluginUiContributionOrigin(resource);
            let machineId: string;
            if (origin) {
                if (origin.phase !== 'current' || !origin.interactionEnabled || origin.serverId !== serverId) return null;
                machineId = origin.machineId;
            } else {
                // Exact Machine projections carry the daemon's execution origin directly.
                if (Object.hasOwn(resource, PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY)) return null;
                const directOrigin = readPluginUiProjectionEntryExecutionOrigin(resource);
                if (!directOrigin || !areServerProfileIdentifiersEquivalent(directOrigin.serverIdentityId, serverId)) return null;
                machineId = getPluginMachineExecutionOriginRef(directOrigin).machineId;
            }
            const read = input.resourceRead ?? machinePluginUiResourceRead;
            const packagedAsset = { accountLifetime: input.accountLifetime, path: resource.path,
                contentType: resource.contentType, ...(resource.digest ? { digest: resource.digest } : {}) };
            const client = createPluginContextualResourceReadClient({ pluginId, isCurrent: current, resource: {
                machineId, serverId, expectedCallerOccurrenceId: installed.occurrenceId,
                read: (target, options) => read(target, { ...options, accountId: input.accountLifetime.scope.accountId, packagedAsset }),
            } });
            const value = await client.readResource(resourceId, { signal: merged.signal });
            return current() && value.contentType === 'application/json'
                && (!resource.digest || value.digest === resource.digest) ? value.bytes : null;
        } catch {
            return null;
        } finally {
            retirement.dispose();
            merged.dispose();
        }
    };
}
