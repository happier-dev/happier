import * as React from 'react';
import type { PluginProjectionInstalledPackageV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { materializeHappierRenderableImage } from '@happier-dev/plugin-ui/advanced';

import {
    createPluginContextualResourceReadClient,
} from '@/components/plugins/surfaces/pluginSurfaceResourceRead';
import { captureActiveServerAccountScopeLifetime, type ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import {
    acquirePluginSelectedPackageAssetLease,
    sameSelectedPackageAsset,
    type PluginSelectedPackageAssetIdentity,
    type PluginProtectedAccountPackageAssetSource,
} from '@/sync/domains/plugins/availability/packageAssetLease';
import { getActivePluginAccountPackageAssetSource } from '@/sync/api/plugins/availability/activePluginAccountPackageAssetRead';
import { useActivePluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/projection';
import type { PluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/reader';
import type { BundledPluginBrandMark } from '@/sync/domains/plugins/availability/bundledPluginUiArtifactInventory';
import {
    loadBundledPluginUiArtifacts,
    markBundledPluginUiArtifactsConsumerLoaded,
    peekLoadedBundledPluginUiArtifacts,
} from '@/sync/domains/plugins/availability/bundledPluginUiArtifactsLoader';

markBundledPluginUiArtifactsConsumerLoaded();
import { getAgentUiConfig } from '@/agents/registry/registryUi';
import { resolveBundledAgentIdFromPluginId } from '@/agents/catalog/resolveBundledAgentIdFromContributionIdentity';
import type { HostCatalogMark } from '@/components/ui/media/HappierBrandMark';
import { LruMap } from '@/utils/cache/lruMap';

/** A host-safe packaged brand fact: name is always projection-owned; bytes are optional. */
export type InstalledPluginBrandPresentation = HostCatalogMark;

/**
 * The portable branch receives only Availability currentness and the one
 * protected Account Artifact source. It cannot select a second byte source.
 */
export type InstalledPluginBrandPackageAssets = Readonly<{
    reader: Pick<PluginAccountAvailabilityReader, 'readCurrentPackageAsset' | 'subscribe'>;
    source: PluginProtectedAccountPackageAssetSource;
}>;

/**
 * Exact host binding captured by an already-admitted placement. This accepts no
 * raw plugin id, file path, URL, or custom Resource authority: the package
 * projection supplies the only Resource identity. Portable packages use the
 * protected Account Artifact source; local-path packages use the contextual
 * daemon Resource owner.
 */
export type InstalledPluginBrandPresentationInput = Readonly<{
    installedPackage: PluginProjectionInstalledPackageV2 | null | undefined;
    machineId: string | null | undefined;
    serverId?: string | null;
    signal: AbortSignal;
    accountLifetime: ActiveServerAccountScopeLifetime | null | undefined;
    /** An already-admitted routed credential binding; its view lifetime is not Account custody. */
    credentialAccountScope?: ServerAccountScope;
    isCurrent: () => boolean;
    /** Present only for portable releases; local installed packages retain daemon Resource reads. */
    packageAssets?: InstalledPluginBrandPackageAssets | null;
}>;

function usesDaemonBrandResource(source: PluginProjectionInstalledPackageV2['source']): boolean {
    return source.kind === 'path' || source.kind === 'localPath';
}

/**
 * A package the App itself ships: the Machine reports it `bundled`; the Account catalog reports the same package
 * `bundledFirstParty` while the Machine is away. Either way its mark is the App's own artwork.
 */
function usesAppBundledArtwork(source: PluginProjectionInstalledPackageV2['source'] | undefined): boolean {
    return source?.kind === 'bundled' || source?.kind === 'bundledFirstParty';
}

function readRequiredString(value: string | null | undefined): string | null {
    const normalized = value?.trim();
    return normalized ? normalized : null;
}

function isCurrent(input: InstalledPluginBrandPresentationInput): boolean {
    if (input.signal.aborted || !input.accountLifetime) return false;
    try {
        return input.accountLifetime.isCurrent() && input.isCurrent();
    } catch {
        return false;
    }
}

/**
 * Admit acquired mark bytes for rendering, off the render path.
 *
 * The shared image owner decides the renderable type and the product size and
 * decode ceilings, and records the platform source for exactly these bytes.
 * Presentation can only read what an owner admitted, so bytes that never reach
 * this call — or that a ceiling refuses — become the neutral text identity
 * rather than a render that pays to convert them or a mark that silently fails
 * to appear.
 *
 * A refusal here is not an author-reportable event: the canonical brand
 * Resource owner already decodes the mark and enforces stricter type, square,
 * pixel and byte bounds before any projection can call it `available`. Host
 * chrome therefore falls back to the neutral text identity instead of naming a
 * surface it does not have.
 */
function admittedBrandPresentation(
    displayName: string,
    bytes: Uint8Array | null | undefined,
    monochrome?: boolean,
    opticalScale?: number,
): InstalledPluginBrandPresentation | null {
    if (!bytes || bytes.byteLength === 0) return null;
    return materializeHappierRenderableImage(bytes).admitted
        ? Object.freeze({ displayName, bytes, ...(monochrome ? { monochrome: true } : {}), ...(opticalScale ? { opticalScale } : {}) })
        : null;
}

/** Exact first-party package identity, using only bytes emitted by the app byte publisher. */
function readBundledAgentArtwork(pluginId: string | null | undefined, displayName?: string, iconAgentId?: string | null): InstalledPluginBrandPresentation | null {
    const agentId = iconAgentId ?? resolveBundledAgentIdFromPluginId(pluginId);
    const artwork = agentId ? getAgentUiConfig(agentId).brandArtwork : undefined;
    return artwork && displayName ? Object.freeze({ displayName, ...artwork }) : null;
}

const MAX_ADMITTED_BUNDLED_BRANDS = 128;
const admittedBundledBrands = new LruMap<string, InstalledPluginBrandPresentation>({ maxEntries: MAX_ADMITTED_BUNDLED_BRANDS });
const pendingBundledBrandBytes = new Map<string, Promise<Uint8Array | null>>();
const bundledBrandKey = (pluginId: string | null | undefined, displayName?: string, iconAgentId?: string | null) =>
    JSON.stringify([pluginId ?? null, displayName ?? null, iconAgentId ?? null]);

/** Test boundary: resets admitted bundled brand cache between isolated tests. */
export function clearAdmittedBundledBrandsForTests(): void {
    admittedBundledBrands.clear();
    pendingBundledBrandBytes.clear();
}

function findUniqueBundledBrandMark(
    marks: readonly BundledPluginBrandMark[] | undefined,
    pluginId: string | null | undefined,
): BundledPluginBrandMark | null {
    if (!marks || !pluginId) return null;
    const matches = marks.filter((mark) => mark.pluginId === pluginId);
    return matches.length === 1 ? matches[0]! : null;
}

async function readBundledBrandMarkBytes(mark: BundledPluginBrandMark): Promise<Uint8Array | null> {
    if (mark.bytes) return mark.bytes;
    if (!mark.loadBytes) return null;
    const inflightKey = `${mark.pluginId}\u001f${mark.digest}`;
    const existing = pendingBundledBrandBytes.get(inflightKey);
    if (existing) return existing;
    const pending = Promise.resolve()
        .then(() => mark.loadBytes!())
        .then(async (bytes) => {
            if (!bytes || bytes.byteLength === 0) return null;
            if (mark.digest) {
                const { computePluginUiArtifactSha256DigestV1 } = await import('@happier-dev/protocol/plugins/ui');
                if (computePluginUiArtifactSha256DigestV1(bytes) !== mark.digest) return null;
            }
            return bytes;
        })
        .catch(() => null)
        .finally(() => {
            if (pendingBundledBrandBytes.get(inflightKey) === pending) {
                pendingBundledBrandBytes.delete(inflightKey);
            }
        });
    pendingBundledBrandBytes.set(inflightKey, pending);
    return pending;
}

export function hasBundledPluginBrandMark(pluginId: string | null | undefined, displayName?: string, iconAgentId?: string | null): boolean {
    if (readBundledPluginBrandPresentation(pluginId, displayName, iconAgentId) !== null) return true;
    return findUniqueBundledBrandMark(peekLoadedBundledPluginUiArtifacts()?.BUNDLED_PLUGIN_BRAND_MARKS, pluginId) !== null;
}

export function readBundledPluginBrandPresentation(pluginId: string | null | undefined, displayName?: string, iconAgentId?: string | null): InstalledPluginBrandPresentation | null {
    const cached = admittedBundledBrands.get(bundledBrandKey(pluginId, displayName, iconAgentId));
    if (cached) return cached;
    const mark = findUniqueBundledBrandMark(peekLoadedBundledPluginUiArtifacts()?.BUNDLED_PLUGIN_BRAND_MARKS, pluginId);
    return (mark?.bytes ? admittedBrandPresentation(mark.displayName, mark.bytes, mark.monochrome, mark.opticalScale) : null)
        ?? readBundledAgentArtwork(pluginId, displayName, iconAgentId);
}

async function loadBundledPluginBrandPresentation(
    pluginId: string | null | undefined,
    displayName?: string,
    iconAgentId?: string | null,
): Promise<InstalledPluginBrandPresentation | null> {
    const key = bundledBrandKey(pluginId, displayName, iconAgentId);
    const cached = admittedBundledBrands.get(key);
    if (cached) return cached;
    const loaded = await loadBundledPluginUiArtifacts().catch(() => null);
    const mark = findUniqueBundledBrandMark(loaded?.BUNDLED_PLUGIN_BRAND_MARKS, pluginId);
    let presentation: InstalledPluginBrandPresentation | null = null;
    if (mark) {
        const bytes = await readBundledBrandMarkBytes(mark);
        presentation = admittedBrandPresentation(mark.displayName, bytes, mark.monochrome, mark.opticalScale);
    }
    presentation ??= readBundledAgentArtwork(pluginId, displayName, iconAgentId);
    if (presentation) admittedBundledBrands.set(key, presentation);
    return presentation;
}

/**
 * Admission stays off the render path, including chrome without a machine projection. A mark already admitted
 * for these facts is drawn on the first render: a mark that mounts again (a list returning, a second page) never
 * flashes its neutral text identity before its artwork.
 */
export function useBundledPluginBrandPresentation(pluginId: string | null | undefined, displayName?: string, iconAgentId?: string | null): InstalledPluginBrandPresentation | null {
    return useBundledPluginBrandPresentationResolution(pluginId, displayName, iconAgentId).presentation;
}

/** Resolving artwork is distinct from a settled package without artwork; consumers keep the mark slot blank. */
export function useBundledPluginBrandPresentationResolution(pluginId: string | null | undefined, displayName?: string, iconAgentId?: string | null): Readonly<{
    presentation: InstalledPluginBrandPresentation | null;
    resolving: boolean;
}> {
    const [state, setState] = React.useState<Readonly<{ pluginId: typeof pluginId; displayName: typeof displayName; iconAgentId: typeof iconAgentId; presentation: InstalledPluginBrandPresentation | null }> | null>(null);
    const cached = admittedBundledBrands.get(bundledBrandKey(pluginId, displayName, iconAgentId)) ?? null;
    React.useEffect(() => {
        let cancelled = false;
        const key = bundledBrandKey(pluginId, displayName, iconAgentId);
        // Already admitted: the render drew that same mark, so a remount neither re-admits nor re-renders.
        if (cached) return;
        // A sibling may have admitted it since this consumer rendered without the mark.
        const immediate = admittedBundledBrands.get(key) ?? readBundledPluginBrandPresentation(pluginId, displayName, iconAgentId);
        if (immediate) {
            admittedBundledBrands.set(key, immediate);
            setState({ pluginId, displayName, iconAgentId, presentation: immediate });
            return;
        }
        if (!pluginId) return;
        void loadBundledPluginBrandPresentation(pluginId, displayName, iconAgentId).then((presentation) => {
            if (cancelled) return;
            setState({ pluginId, displayName, iconAgentId, presentation });
        });
        return () => {
            cancelled = true;
        };
    }, [pluginId, displayName, iconAgentId, cached]);
    const settled = state && state.pluginId === pluginId && state.displayName === displayName && state.iconAgentId === iconAgentId ? state : null;
    return { presentation: settled?.presentation ?? cached, resolving: !!pluginId && !cached && !settled };
}

function matchesInstalledBundledBrandMark(
    installedPackage: PluginProjectionInstalledPackageV2,
    mark: BundledPluginBrandMark,
): boolean {
    if (installedPackage.version !== mark.releaseVersion) return false;
    const brand = installedPackage.brand;
    if (brand && (brand.state !== 'available'
        || brand.resource.pluginId !== mark.pluginId
        || brand.resource.localId !== mark.resourceId
        || brand.digest !== mark.digest)) return false;
    return true;
}

function readImmediateInstalledBundledBrandPresentation(
    installedPackage: PluginProjectionInstalledPackageV2,
): InstalledPluginBrandPresentation | null | undefined {
    const loaded = peekLoadedBundledPluginUiArtifacts();
    const artwork = readBundledAgentArtwork(installedPackage.id, installedPackage.displayName);
    if (!loaded) {
        // Bundled inventory chunk is not loaded yet; built-in agent artwork still resolves immediately.
        return artwork ?? undefined;
    }
    const mark = loaded.BUNDLED_PLUGIN_BRAND_MARKS?.find((entry) => entry.pluginId === installedPackage.id);
    if (!mark || !matchesInstalledBundledBrandMark(installedPackage, mark)) return artwork;
    const cached = admittedBundledBrands.get(bundledBrandKey(installedPackage.id));
    if (cached) return Object.freeze({ ...cached, displayName: installedPackage.displayName });
    if (mark.bytes) {
        const presentation = readBundledPluginBrandPresentation(installedPackage.id);
        return presentation ? Object.freeze({ ...presentation, displayName: installedPackage.displayName }) : null;
    }
    return mark.loadBytes ? undefined : artwork;
}

async function loadInstalledBundledBrandPresentation(
    installedPackage: PluginProjectionInstalledPackageV2,
): Promise<InstalledPluginBrandPresentation | null> {
    const loaded = await loadBundledPluginUiArtifacts().catch(() => null);
    const artwork = readBundledAgentArtwork(installedPackage.id, installedPackage.displayName);
    const mark = loaded?.BUNDLED_PLUGIN_BRAND_MARKS?.find((entry) => entry.pluginId === installedPackage.id);
    if (!mark || !matchesInstalledBundledBrandMark(installedPackage, mark)) return artwork;
    const presentation = await loadBundledPluginBrandPresentation(installedPackage.id);
    return presentation ? Object.freeze({ ...presentation, displayName: installedPackage.displayName }) : null;
}

/** Whether a package names artwork this client can still be reading; without any, its letter is already the answer. */
function declaresBrandArtwork(installedPackage: PluginProjectionInstalledPackageV2 | null | undefined): boolean {
    return usesAppBundledArtwork(installedPackage?.source) || installedPackage?.brand?.state === 'available';
}

function resolvingFallback(input: InstalledPluginBrandPresentationInput): InstalledPluginBrandPresentation | null {
    const fallback = neutralFallback(input);
    return fallback && declaresBrandArtwork(input.installedPackage) ? Object.freeze({ ...fallback, resolving: true }) : fallback;
}

function neutralFallback(input: InstalledPluginBrandPresentationInput): InstalledPluginBrandPresentation | null {
    const installedPackage = input.installedPackage;
    if (!installedPackage || installedPackage.enabled !== true || !isCurrent(input)) return null;
    return Object.freeze({ displayName: installedPackage.displayName });
}

/** Undefined alone means an admitted Resource still needs asynchronous acquisition. */
function readImmediateInstalledPluginBrandPresentation(
    input: InstalledPluginBrandPresentationInput,
): InstalledPluginBrandPresentation | null | undefined {
    const installedPackage = input.installedPackage;
    const fallback = neutralFallback(input);
    if (installedPackage && isCurrent(input)
        && (!fallback || usesAppBundledArtwork(installedPackage.source) || installedPackage.brand?.state !== 'available')) {
        readAccountBrandRequests(input, false)?.requests.delete(requestSlot(input));
    }
    if (!installedPackage || !fallback) return null;
    if (usesAppBundledArtwork(installedPackage.source)) {
        const immediate = readImmediateInstalledBundledBrandPresentation(installedPackage);
        return immediate === undefined ? undefined : (immediate ?? fallback);
    }
    return installedPackage.brand?.state === 'available' ? undefined : fallback;
}

function presentationKey(input: InstalledPluginBrandPresentationInput): string {
    const installedPackage = input.installedPackage;
    const brand = installedPackage?.brand;
    return JSON.stringify([
        installedPackage?.id ?? null,
        installedPackage?.displayName ?? null,
        installedPackage?.enabled ?? null,
        brand?.state ?? null,
        brand?.state === 'available' ? brand.resource.pluginId : null,
        brand?.state === 'available' ? brand.resource.localId : null,
        brand?.state === 'available' ? brand.digest : null,
        brand?.state === 'available' ? brand.monochrome === true : null,
        readRequiredString(input.machineId),
        input.serverId ?? null,
        installedPackage?.occurrenceId ?? null,
        installedPackage?.version ?? null,
        installedPackage?.source ?? null,
        input.packageAssets === undefined ? 'daemon' : input.packageAssets === null ? 'unavailable' : 'account',
    ]);
}

type InstalledPluginBrandPresentationState = Readonly<{
    key: string;
    accountLifetime: ActiveServerAccountScopeLifetime | null | undefined;
    signal: AbortSignal;
    packageAsset: PluginSelectedPackageAssetIdentity | null;
    packageAssetSource: PluginProtectedAccountPackageAssetSource | undefined;
    presentation: InstalledPluginBrandPresentation | null;
}>;

function readSelectedBrandPackageAsset(input: InstalledPluginBrandPresentationInput): PluginSelectedPackageAssetIdentity | null {
    const installedPackage = input.installedPackage;
    if (!input.packageAssets || installedPackage?.enabled !== true || installedPackage.brand?.state !== 'available') return null;
    const admission = input.packageAssets.reader.readCurrentPackageAsset({ pluginId: installedPackage.id });
    return admission.kind === 'available' ? admission.packageAsset : null;
}

function findDeclaredPortableBrandPath(
    packageAsset: PluginSelectedPackageAssetIdentity | null,
    resourceId: string,
    digest: string,
): string | null {
    const matches = packageAsset?.descriptor.resources.filter((resource) => (
        resource.resourceId === resourceId
        && resource.mimeType === 'image/png'
        && resource.digestSha256 === digest
    ));
    return matches?.length === 1 ? matches[0]!.path : null;
}

async function readPortableBrandPresentation(input: Readonly<{
    presentation: InstalledPluginBrandPresentationInput;
    packageAssets: InstalledPluginBrandPackageAssets;
    pluginId: string;
    displayName: string;
    path: string;
    monochrome?: boolean;
}>): Promise<InstalledPluginBrandPresentation | null> {
    const acquired = await acquirePluginSelectedPackageAssetLease({
        reader: input.packageAssets.reader,
        pluginId: input.pluginId,
        source: input.packageAssets.source,
    });
    if (acquired.kind !== 'available') return neutralFallback(input.presentation);
    try {
        const bytes = await acquired.lease.readDeclaredAsset(input.path);
        if (!isCurrent(input.presentation)) return null;
        return admittedBrandPresentation(input.displayName, bytes, input.monochrome)
            ?? neutralFallback(input.presentation);
    } finally {
        acquired.lease.dispose();
    }
}

/**
 * Resolve one admitted package brand through its source-class-specific owner.
 * Portable packages can only use the selected Account Package Asset lease;
 * local-path packages retain their mounted daemon Resource authority.
 */
async function resolveInstalledPluginBrandPresentation(
    input: InstalledPluginBrandPresentationInput,
    portablePath: string | null,
): Promise<InstalledPluginBrandPresentation | null> {
    const fallback = neutralFallback(input);
    const installedPackage = input.installedPackage;
    if (!fallback || !installedPackage) return fallback;
    if (installedPackage.brand?.state !== 'available') return fallback;

    const brand = installedPackage.brand;
    // The daemon independently rejects this too. Keeping the local bind makes
    // an invalid projection a neutral fallback without ever starting a read.
    if (brand.resource.pluginId !== installedPackage.id) return fallback;

    if (input.packageAssets !== undefined) {
        if (!input.packageAssets || portablePath === null) return fallback;
        try {
            return await readPortableBrandPresentation({
                presentation: input,
                packageAssets: input.packageAssets,
                pluginId: installedPackage.id,
                displayName: installedPackage.displayName,
                path: portablePath,
                monochrome: brand.monochrome,
            });
        } catch {
            return neutralFallback(input);
        }
    }

    if (!usesDaemonBrandResource(installedPackage.source)) return fallback;

    const machineId = readRequiredString(input.machineId);
    const expectedCallerOccurrenceId = readRequiredString(installedPackage.occurrenceId);
    if (!machineId || !expectedCallerOccurrenceId) return fallback;

    try {
        const client = createPluginContextualResourceReadClient({
            pluginId: installedPackage.id,
            resource: {
                machineId,
                serverId: input.serverId ?? null,
                expectedCallerOccurrenceId,
            },
            isCurrent: () => isCurrent(input),
        });
        const resource = await client.readResource(brand.resource, { signal: input.signal });
        if (!isCurrent(input)) return null;
        if (resource.contentType !== 'image/png' || resource.digest !== brand.digest) {
            return fallback;
        }
        return admittedBrandPresentation(
            installedPackage.displayName,
            resource.bytes,
            brand.monochrome,
        ) ?? fallback;
    } catch {
        // The package remains current, but its optional visual Resource did not
        // arrive through the admitted owner. Preserve its canonical text-only
        // identity rather than retaining or inventing any bytes.
        return neutralFallback(input);
    }
}

type SharedBrandRequest = Readonly<{
    key: string;
    packageAsset: PluginSelectedPackageAssetIdentity | null;
    packageAssetSource: PluginProtectedAccountPackageAssetSource | undefined;
    result: Promise<InstalledPluginBrandPresentation | null>;
}>;

// One owner for pending and settled package marks. Account retirement releases
// every retained result; a view's abort only withdraws that view's observation.
type AccountBrandRequests = Readonly<{
    lifetime: ActiveServerAccountScopeLifetime;
    requests: Map<string, SharedBrandRequest>;
}>;
const accountBrandRequests = new Map<ActiveServerAccountScopeLifetime | string, AccountBrandRequests>();

function requestSlot(input: InstalledPluginBrandPresentationInput): string {
    return JSON.stringify([input.installedPackage?.id, readRequiredString(input.machineId), input.serverId ?? null]);
}

function readAccountBrandRequests(input: InstalledPluginBrandPresentationInput, create = true): AccountBrandRequests | null {
    let lifetime = input.accountLifetime;
    if (!lifetime) return null;
    const credentialScope = input.credentialAccountScope;
    if (credentialScope && (!areServerAccountScopesEqual(credentialScope, lifetime.scope)
        || !areServerProfileIdentifiersEquivalent(credentialScope.serverId, input.serverId))) return null;
    const activeLifetime = captureActiveServerAccountScopeLifetime();
    if (activeLifetime && areServerAccountScopesEqual(activeLifetime.scope, lifetime.scope)) lifetime = activeLifetime;
    const routed = credentialScope && lifetime !== activeLifetime;
    const key = routed ? serverAccountScopeKeySuffix(credentialScope) : lifetime;
    const retained = accountBrandRequests.get(key);
    if (retained) return retained;
    if (!create) return null;

    let subscribeRetirement: (retire: () => void) => void;
    if (routed) {
        // Routed bindings belong to views. The canonical credential writer's
        // exact-Home wake, not a view unmount, retires reconstructible marks.
        const controller = new AbortController();
        lifetime = {
            scope: credentialScope,
            isCurrent: () => !controller.signal.aborted,
            onRetire(retire) {
                if (controller.signal.aborted) retire();
                else controller.signal.addEventListener('abort', retire, { once: true });
                return { dispose: () => controller.signal.removeEventListener('abort', retire) };
            },
        };
        subscribeRetirement = (retire) => {
            const unsubscribe = subscribeHomeCredentialChange((event) => {
                if (!areServerProfileIdentifiersEquivalent(event.serverId, credentialScope.serverId)) return;
                controller.abort();
                retire();
                unsubscribe();
            });
        };
    } else {
        const accountLifetime = lifetime;
        subscribeRetirement = (retire) => { accountLifetime.onRetire(retire); };
    }
    const owned = { lifetime, requests: new Map<string, SharedBrandRequest>() };
    accountBrandRequests.set(key, owned);
    subscribeRetirement(() => {
        owned.requests.clear();
        accountBrandRequests.delete(key);
    });
    return owned;
}

export async function readInstalledPluginBrandPresentation(
    input: InstalledPluginBrandPresentationInput,
): Promise<InstalledPluginBrandPresentation | null> {
    const immediate = readImmediateInstalledPluginBrandPresentation(input);
    if (immediate !== undefined) return immediate;
    const fallback = neutralFallback(input);
    const installedPackage = input.installedPackage;
    if (!fallback || !installedPackage) return fallback;
    if (usesAppBundledArtwork(installedPackage.source)) {
        const resolved = await loadInstalledBundledBrandPresentation(installedPackage);
        if (!isCurrent(input)) return null;
        return resolved ?? fallback;
    }
    const brand = installedPackage.brand;
    if (brand?.state !== 'available') return fallback;
    const packageAsset = readSelectedBrandPackageAsset(input);
    const packageAssetSource = input.packageAssets?.source;
    const portablePath = findDeclaredPortableBrandPath(packageAsset, brand.resource.localId, brand.digest);
    if (input.packageAssets && portablePath === null) {
        readAccountBrandRequests(input, false)?.requests.delete(requestSlot(input));
        return fallback;
    }

    const owned = readAccountBrandRequests(input);
    if (!owned) return null;
    const { lifetime, requests } = owned;
    const key = presentationKey(input);
    const slot = requestSlot(input);
    let request = requests.get(slot);
    if (!request
        || request.key !== key
        || !sameSelectedPackageAsset(request.packageAsset, packageAsset)
        || request.packageAssetSource !== packageAssetSource) {
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        request = {
            key,
            packageAsset,
            packageAssetSource,
            result: resolveInstalledPluginBrandPresentation({
                ...input,
                signal: controller.signal,
                accountLifetime: lifetime,
                isCurrent: () => lifetime.isCurrent(),
            }, portablePath).finally(() => retirement.dispose()),
        };
        // Replacement drops only the owner's retention. Captured pending callers
        // may still settle, and Account retirement still aborts every acquisition.
        requests.set(slot, request);
    }
    const presentation = await new Promise<InstalledPluginBrandPresentation | null>((resolve) => {
        const abort = () => {
            input.signal.removeEventListener('abort', abort);
            resolve(null);
        };
        input.signal.addEventListener('abort', abort, { once: true });
        if (input.signal.aborted) abort();
        void request.result.then((value) => {
            input.signal.removeEventListener('abort', abort);
            resolve(value);
        });
    });
    return isCurrent(input) ? presentation : null;
}

/**
 * The view-local observation of the shared Account/package presentation. Its
 * retirement and AbortSignal withdraw only this view, not the shared request.
 */
export function useInstalledPluginBrandPresentation(
    input: InstalledPluginBrandPresentationInput,
): InstalledPluginBrandPresentation | null {
    // Only a portable installed package reads its brand through Account Package Assets. Without one
    // (a built-in Agent's mark) there is no plugin to observe, and an unkeyed reader would follow
    // every Account-wide availability publication.
    const readsPackageAssets = input.packageAssets === undefined && input.installedPackage != null
        && !usesDaemonBrandResource(input.installedPackage.source) && !usesAppBundledArtwork(input.installedPackage.source);
    const availabilityReader = useActivePluginAccountAvailabilityReader(input.installedPackage?.id, { enabled: readsPackageAssets, exact: true });
    const effectiveInput = React.useMemo<InstalledPluginBrandPresentationInput>(() => {
        if (!readsPackageAssets) return input;
        return {
            ...input,
            packageAssets: availabilityReader
                ? Object.freeze({
                    reader: availabilityReader,
                    source: getActivePluginAccountPackageAssetSource(),
                })
                : null,
        };
    }, [availabilityReader, input, readsPackageAssets]);
    const key = presentationKey(effectiveInput);
    const fallback = resolvingFallback(effectiveInput);
    const selectedAsset = readSelectedBrandPackageAsset(effectiveInput);
    const packageAssetSource = effectiveInput.packageAssets?.source;
    const inputRef = React.useRef({ input: effectiveInput, key, packageAsset: selectedAsset, packageAssetSource });
    // The availability observer also refreshes on inventory changes. Retain the selected
    // asset's reference when only that wider observation changed.
    const previousAsset = inputRef.current.packageAsset;
    const packageAsset = sameSelectedPackageAsset(previousAsset, selectedAsset) ? previousAsset : selectedAsset;
    inputRef.current = { input: effectiveInput, key, packageAsset, packageAssetSource };
    const [state, setState] = React.useState<InstalledPluginBrandPresentationState>(() => ({
        key,
        accountLifetime: effectiveInput.accountLifetime,
        signal: effectiveInput.signal,
        packageAsset,
        packageAssetSource,
        presentation: fallback,
    }));

    React.useEffect(() => {
        let retired = false;
        const capturedInput = effectiveInput;
        const capturedFallback = neutralFallback(capturedInput);
        const immediate = readImmediateInstalledPluginBrandPresentation(capturedInput);
        // Bundled/neutral identity marks have no admitted package to resolve
        // or withdraw. Do not dispatch one empty state update per mounted row.
        if (capturedFallback === null) return;
        const capturedState = {
            key,
            accountLifetime: capturedInput.accountLifetime,
            signal: capturedInput.signal,
            packageAsset,
            packageAssetSource,
        };
        const isLatestCapturedIdentity = (): boolean => {
            const latest = inputRef.current;
            return latest.input.accountLifetime === capturedState.accountLifetime
                && latest.input.signal === capturedState.signal
                && latest.packageAsset === capturedState.packageAsset
                && latest.packageAssetSource === capturedState.packageAssetSource
                && latest.key === capturedState.key;
        };
        const isCapturedCurrent = (): boolean => {
            return !retired
                && isLatestCapturedIdentity()
                && isCurrent(inputRef.current.input);
        };
        const publish = (presentation: InstalledPluginBrandPresentation | null) => {
            setState((current) => {
                if (!isCapturedCurrent()) return current;
                // Resolution may return the same neutral identity as the initial
                // state. Preserve it rather than scheduling a render per row.
                if (current.key === capturedState.key
                    && current.accountLifetime === capturedState.accountLifetime
                    && current.signal === capturedState.signal
                    && current.packageAsset === capturedState.packageAsset
                    && current.packageAssetSource === capturedState.packageAssetSource
                    && current.presentation?.displayName === presentation?.displayName
                    && current.presentation?.resolving === presentation?.resolving
                    && current.presentation?.bytes === presentation?.bytes
                    && current.presentation?.light === presentation?.light
                    && current.presentation?.dark === presentation?.dark
                    && current.presentation?.monochrome === presentation?.monochrome) return current;
                return {
                    ...capturedState,
                    presentation,
                };
            });
        };
        const retire = () => {
            if (retired) return;
            retired = true;
            setState((current) => (
                current.key === capturedState.key
                && current.accountLifetime === capturedState.accountLifetime
                && current.signal === capturedState.signal
                && current.presentation !== null
                    ? {
                        ...capturedState,
                        presentation: null,
                    }
                    : current
            ));
        };

        // Bundled bytes and neutral identities have no asynchronous Resource
        // boundary. Admit them in this commit instead of scheduling one Promise
        // publication per newly mounted mark.
        publish(immediate === undefined ? resolvingFallback(capturedInput) : immediate);
        const retirement = capturedInput.accountLifetime?.onRetire(retire);
        capturedInput.signal.addEventListener('abort', retire, { once: true });
        if (capturedInput.signal.aborted) retire();

        if (immediate === undefined) {
            void readInstalledPluginBrandPresentation({
                ...capturedInput,
                isCurrent: isCapturedCurrent,
            }).then((presentation) => {
                if (isCapturedCurrent()) publish(presentation);
            });
        }

        return () => {
            retired = true;
            retirement?.dispose();
            capturedInput.signal.removeEventListener('abort', retire);
        };
    }, [effectiveInput.accountLifetime, effectiveInput.signal, key, packageAsset, packageAssetSource]);

    return state.key === key
        && state.accountLifetime === effectiveInput.accountLifetime
        && state.signal === effectiveInput.signal
        && state.packageAsset === packageAsset
        && state.packageAssetSource === packageAssetSource
        && isCurrent(effectiveInput)
        ? state.presentation
        : fallback;
}
