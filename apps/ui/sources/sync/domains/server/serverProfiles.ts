import { MMKV } from 'react-native-mmkv';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { isHomeApplicationTransportDowngrade, isHttpHomeApplicationUrl, isPrivateHttpHomeApplicationUrl } from '@happier-dev/protocol/auth/homeApplicationOriginV1';
import { HomeConnectionDescriptorV1Schema, StoredHomeConnectionDescriptorV1Schema, type HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { normalizeServerIdentityIdCapability, areServerProfileIdentifiersEquivalent as areProfileIdentifiersEquivalent } from '@happier-dev/protocol/features/payload/capabilities/serverIdentityCapabilities';
import { resolveHomeCertificateTarget, type HomeCertificateTarget } from '@happier-dev/cli-common/homeTarget';
import { DEFAULT_HAPPIER_CLOUD_SERVER_URL, isHappierCloudAlphaWebapp, isHappierCloudServerUrl, resolveBuildDefaultProfile } from '@happier-dev/cli-common/happierCloud';
import { readStorageScopeFromEnv, scopedStorageId } from '@/utils/system/storageScope';
import type { PreparedHomeCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';
import { homeTransportFields, type HomeCarrier, type HomeTransportFields } from '@/sync/runtime/homeCarrier';
import { normalizeAccountDirectoryEndpoint } from '@/sync/domains/accountDirectory/accountDirectoryEndpoint';
import { isStackContext } from './serverContext';
import { canonicalizeServerUrl, createServerUrlComparableKey, resolveHomeClientCertificateOrigin } from './url/serverUrlCanonical';
import { isLoopbackServerUrl } from './url/serverUrlClassification';
import { createRelayOriginComparableKey } from './relayDrift/relayDriftModel';
import { readWebServerUrlOverrideFromLocation } from './url/webServerUrlOverride';
import { sanitizeServerUrlForShareableLink } from './url/shareableServerUrl';
import { readConfiguredServerUrlEnv, readConfiguredServerUrlEnvRaw } from './readConfiguredServerUrlEnv';
import { resolveSetupSurfacePolicy } from './setup/setupSurfacePolicy';
import { retireIrohHomeTransportDiagnostics } from '@/sync/runtime/irohHomeTransportDiagnostics';
import { retireHomeMachineStorageViews } from '@/sync/domains/machines/storage/machineStorageViewState';
import { ALL_HOMES_MINIMUM_HOME_COUNT, isAllHomesSelectionTargetId } from './selection/allHomesSelectionTarget';
import { normalizeStoredServerSelectionGroups } from './selection/serverSelectionMutations';
import type { ServerSelectionGroup } from './selection/serverSelectionTypes';
import { withHomeMutationAuthority, type HomeMutationAuthority } from './homeMutationLock';
import { parseHomeAddressSelection, readHomeAddressSelection, resolveHomeConnectionAddress, resolveRetainedHomeAddresses, type HomeAddressSelection } from './homeAddressSelection';
import { readOrganizationPolicy, assertOrganizationHomeSelectionAllowed, subscribeToMobileOrganizationHomeSelection } from '@/sync/domains/organizationPolicy/organizationPolicy';
import { assertOrganizationPolicyEndpointAllowed, getOrganizationPolicyLock } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { resolveDescriptorApplicationOrigin, resolveHomeCarrierPreferredTransport } from '@happier-dev/cli-common/homeEnrollment';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { retainIfEqual } from '@/sync/domains/state/structuralSharing';
import { throwIfAborted } from '@/utils/runtime/abortSignals';

export type ServerProfileSource =
    | 'manual' | 'qr' | 'account-directory' | 'desktop-personal-home' | 'legacy'
    | 'url' | 'stack-env' | 'notification' | 'preconfigured';

export type AccountServiceEndpointV1 = Readonly<{
    url: string;
    serverIdentityId?: string;
    displayName?: string;
    source: 'default' | 'user';
}>;

type LegacyManualHomeDescriptor = Readonly<{
    serverUrl: string;
    canonicalServerUrl?: string;
    publicServerUrl?: string | null;
    homeServerIdentityId?: string;
    displayName?: string;
}>;

export const HAPPIER_CLOUD_SERVER_URL = DEFAULT_HAPPIER_CLOUD_SERVER_URL;

export type ServerProfile = Readonly<{
    id: string;
    name: string;
    serverUrl: string;
    shareableServerUrl?: string | null;
    shareableServerUrlValidatedAgainstServerUrl?: string | null;
    serverIdentityId?: string | null;
    legacyServerIds?: readonly string[];
    createdAt: number;
    updatedAt: number;
    lastUsedAt: number;
    source?: ServerProfileSource;
    /** Original unknown persisted source retained for lossless downgrade/round-trip. */
    legacySource?: string;
    canonicalServerUrl?: string;
    addressSelection?: HomeAddressSelection;
    publicServerUrl?: string | null;
    /** Exact server-published outer descriptor retained for transport and share flows. */
    homeConnectionDescriptor?: HomeConnectionDescriptorV1;
    /**
     * This device completed and verified managed Personal Home bootstrap for this exact Home
     * identity. It is deliberately separate from mutable adoption provenance and live health.
     */
    personalHomeBootstrapCompleted?: true;
    /**
     * Single descriptor-provenance marker: present only on advisory-only Directory
     * placeholders whose connection facts were never established by a Home/user
     * authority. Absent means established.
     */
    descriptorProvenance?: 'advisory-only';
}>;

export type PortableServerIdentityProfileResolution =
    | Readonly<{
        kind: 'resolved';
        serverIdentityId: string;
        profile: ServerProfile;
    }>
    | Readonly<{
        kind: 'missing';
        serverIdentityId: string;
    }>
    | Readonly<{
        kind: 'ambiguous';
        serverIdentityId: string;
        profiles: readonly ServerProfile[];
    }>;

export type ActiveServerSnapshot = Readonly<{
    serverId: string;
    serverUrl: string;
    activeShareableServerUrl?: string | null;
    activeShareableServerUrlValidatedAgainstServerUrl?: string | null;
    activeLocalRelayUrl?: string | null;
    /** Selected address when it differs from the canonical URL, independent of the applied lease. */
    selectedConnectionAddress?: string;
    selectedHomeApplicationOrigin?: string;
    runtimeOrigin?: string;
    carrier?: 'https' | 'iroh';
    connectionDescriptorRevision?: number;
    connectionEndpoints?: HomeConnectionDescriptorV1['endpoints'];
    isSelectionExplicit?: boolean;
    isSelectionPolicyProvided?: boolean;
    generation: number;
}>;

export type ActiveServerRuntimeTarget = Readonly<{
    serverId: string;
    generation: number;
}>;

type PersistedServerState = {
    activeServerIdIsExplicit?: boolean;
    activeServerId?: string;
    servers?: Record<string, ServerProfile>;
    accountServiceEndpoint?: AccountServiceEndpointV1 | null;
    homeViewState?: HomeViewStateV1 | null;
    /**
     * Explicit initialization/version marker for `homeViewState`. Absent/false means the
     * legacy pre-marker world where a missing payload still permits the one-time scoped
     * migration; true means the payload is authoritative and corruption repairs to the
     * normalized focused fallback instead of re-consulting scoped settings.
     */
    homeViewStateInitialized?: boolean;
};

export type HomeViewStateV1 = Readonly<{
    version: 1;
    groups: readonly ServerSelectionGroup[];
    activeTargetKind: 'server' | 'group' | null;
    activeTargetId: string | null;
}>;

type PreconfiguredServer = Readonly<{
    name: string;
    source: ServerProfileSource;
    url: string;
    idSeed?: string;
}>;

const SESSION_STORAGE_ACTIVE_ID_KEY = 'activeServerId';
const STATE_KEY = 'server-state-v1';
const HOME_DESCRIPTOR_CACHE_KEY = 'home-descriptor-cache-v1';

let activeServerGeneration = 0;
// Profile mutations advance this only when the material focused snapshot changes;
// explicit selection operations may force a publication. This remains separate
// from the native publication generation, whose narrower lease target excludes
// shareable/presentation facts from its release fencing.
let activeRuntimeTargetGeneration = 0;
/** Another tab chose the Home this one now follows: nobody asked for it here. */
type ActiveServerChange = Readonly<{ followsOtherTab: boolean }>;
const activeServerListeners = new Set<(snapshot: ActiveServerSnapshot, change?: ActiveServerChange) => void>();
// A getter can see another tab's write before storage event delivery.
let lastPublishedActiveServerSnapshot: ActiveServerSnapshot | null = null;
let activeServerSnapshotCache: ActiveServerSnapshot | null = null;
/**
 * The one focused-Home transport publication. It is either URL-addressed (an
 * independent HTTPS origin, or the loopback origin a native Iroh lease binds)
 * or a semantic carrier that owns its own bytes and has no origin at all. A
 * browser Iroh Home is the second case: fabricating a loopback origin for it
 * would put an untrue value into request URLs, reachability keys, and logs.
 */
type ActiveRuntimeOriginLease = Readonly<{
    target: ActiveServerRuntimeTarget;
    leaseId: string;
    runtimeOrigin: string | null;
    homeCarrier: HomeCarrier | null;
    certificateEndpoint: PreparedHomeCertificateEndpoint | null;
    carrier: 'https' | 'iroh';
    verifiedHttpsBindingId?: string | null;
}>;
let activeRuntimeOriginLease: ActiveRuntimeOriginLease | null = null;
// URL cleanup retires the admission command, not the Home/address chosen for this load.
// A deliberate focus change retires this entry context; nothing is persisted.
let admittedWebServerEntry: Readonly<{ profileId: string; serverUrl: string }> | null = null;
let activeServerSnapshotBasis: Readonly<{
    state: Required<PersistedServerState>;
    tabId: string | null;
    webOrigin: string | null;
    webHref: string | null;
    web: boolean;
    desktop: boolean;
    stack: boolean;
    generation: number;
    runtimeTargetGeneration: number;
    runtimeOriginLease: ActiveRuntimeOriginLease | null;
    organizationHome: string | null;
}> | null = null;
const runtimeOriginListeners = new Set<(snapshot: ActiveServerSnapshot) => void>();

let serverProfilesGeneration = 0;
const serverProfilesListeners = new Set<(generation: number) => void>();
const homeViewStateListeners = new Set<() => void>();
let webPersistedStateObserverInstalled = false;

function notifyIndependentListeners<TArgs extends readonly unknown[]>(
    listeners: ReadonlySet<(...args: TArgs) => void>,
    args: TArgs,
    eventName: string,
): void {
    for (const listener of listeners) {
        try {
            listener(...args);
        } catch (error) {
            // Persistence/state mutation is already committed before notification.
            // One observer must neither reclassify that commit as a failure nor
            // prevent independent observers from seeing the same publication.
            console.error(`[serverProfiles] ${eventName} observer failed`, error);
        }
    }
}

function emitServerProfilesChanged(): void {
    serverProfilesGeneration += 1;
    notifyIndependentListeners(serverProfilesListeners, [serverProfilesGeneration], 'profiles_changed');
}

function emitHomeViewStateChanged(): void {
    notifyIndependentListeners(homeViewStateListeners, [], 'home_view_changed');
}

function ensureWebPersistedStateObserver(): void {
    if (isEmbedWindowContext()) return;
    if (webPersistedStateObserverInstalled || !isWebRuntime()) return;
    const eventTarget = globalThis.window;
    if (!eventTarget || typeof eventTarget.addEventListener !== 'function') return;
    webPersistedStateObserverInstalled = true;
    eventTarget.addEventListener('storage', (event: StorageEvent) => {
        const key = event.key === `${storageId()}:${STATE_KEY}` ? STATE_KEY
            : event.key === `${storageId()}:${HOME_DESCRIPTOR_CACHE_KEY}` ? HOME_DESCRIPTOR_CACHE_KEY : null;
        if (!key) return;

        const cached = persistedStateParseCache;
        const previousSnapshot = activeServerSnapshotCache;
        const nextState = readPersistedState();

        // A read can advance the cache before this event arrives, even if a later write
        // has since landed. Compare from before the event; publish from current storage.
        const cachedValue = key === STATE_KEY ? cached?.raw : cached?.observationsRaw;
        const previousState = event.newValue !== undefined && event.oldValue !== event.newValue
            && event.oldValue !== (cachedValue ?? null)
            ? readPersistedState({ key, oldValue: event.oldValue })
            : cached?.state ?? null;

        const serversChanged = !previousState
            || JSON.stringify(previousState.servers) !== JSON.stringify(nextState.servers);
        if (serversChanged) {
            emitServerProfilesChanged();
        }
        if (!previousState || JSON.stringify(previousState.homeViewState) !== JSON.stringify(nextState.homeViewState)) {
            emitHomeViewStateChanged();
        }
        if (!previousState || JSON.stringify(previousState.accountServiceEndpoint) !== JSON.stringify(nextState.accountServiceEndpoint)) {
            const endpoint = nextState.accountServiceEndpoint ?? null;
            notifyIndependentListeners(accountServiceEndpointListeners, [endpoint], 'account_service_endpoint_changed');
        }
        if (
            !previousState
            || serversChanged
            || previousState.activeServerId !== nextState.activeServerId
            || previousState.activeServerIdIsExplicit !== nextState.activeServerIdIsExplicit
        ) {
            emitActiveServerChanged(lastPublishedActiveServerSnapshot ?? previousSnapshot, { fromOtherTab: true });
        }
    });
}

function isWebRuntime(): boolean {
    return typeof window !== 'undefined' && typeof document !== 'undefined';
}

function normalizeUrl(raw: string): string {
    return canonicalizeServerUrl(raw);
}

function normalizeServerId(raw: unknown): string | null {
    const id = String(raw ?? '').trim();
    return id || null;
}

function normalizeServerIdentityId(raw: unknown): string | null {
    return normalizeServerIdentityIdCapability(raw) ?? null;
}

function uniqueServerIds(ids: readonly unknown[]): string[] {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const raw of ids) {
        const id = normalizeServerId(raw);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        result.push(id);
    }
    return result;
}

export function resolveServerProfileScopeId(profile: Pick<ServerProfile, 'id' | 'serverIdentityId'>): string {
    return profile.serverIdentityId ?? profile.id;
}

function comparableUrlKey(rawUrl: string): string {
    return createServerUrlComparableKey(rawUrl);
}

function deriveServerIdFromUrl(serverUrl: string): string {
    const normalized = normalizeUrl(serverUrl);
    try {
        const url = new URL(normalized);
        const host = url.hostname.toLowerCase();
        const port = url.port ? `-${url.port}` : '';
        const base = `${host}${port}`;
        const sanitized = base.replace(/[^a-z0-9._-]/g, '_').replace(/_+/g, '_');
        return sanitized || 'custom';
    } catch {
        const fallback = normalized.toLowerCase().replace(/[^a-z0-9._-]/g, '_').replace(/_+/g, '_');
        return fallback || 'custom';
    }
}

export function defaultHomeNameForAddress(serverUrl: string): string {
    const normalized = normalizeUrl(serverUrl);
    try {
        const parsed = new URL(normalized);
        const host = parsed.hostname;
        if (!host) return normalized;
        return parsed.port ? `${host}:${parsed.port}` : host;
    } catch {
        return normalized;
    }
}

/**
 * Whether a stored name is only an address (a URL, IP, `host:port`, `localhost`, or a dotted host
 * name) and so not a name at all. Names are defaulted to addresses, and the place may since have
 * moved, so the address need not match its current URL. Single words ("devbox") and phrases stay
 * names. The one rule for every surface that names a Home or a sign-in service.
 */
export function isAddressOnlyName(nameRaw: string): boolean {
    const name = nameRaw.trim();
    if (!name) return false;
    if (/\s/.test(name)) return false;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(name)) return true;
    if (/^\[[0-9a-f:.]+\](?::\d{1,5})?$/i.test(name)) return true;
    if (/^[0-9a-f]*:[0-9a-f]*:[0-9a-f:.]*$/i.test(name)) return true;
    const withoutPort = name.replace(/:\d{1,5}$/, '');
    const hasPort = withoutPort !== name;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(withoutPort)) return true;
    if (withoutPort.toLowerCase() === 'localhost') return true;
    const labels = withoutPort.split('.');
    if (!labels.every((label) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label))) return false;
    return hasPort || (labels.length > 1 && /^[a-z]{2,}$/i.test(labels[labels.length - 1]!));
}

/**
 * The name a person or Home gave this profile, or null when the stored name is only an address
 * (the one it was defaulted from, or any other: see `isAddressOnlyName`).
 */
export function readServerProfileHomeName(profile: Pick<ServerProfile, 'name' | 'serverUrl' | 'canonicalServerUrl' | 'publicServerUrl'>): string | null {
    const name = profile.name.trim();
    if (!name) return null;
    if (isAddressOnlyName(name)) return null;
    const comparable = name.toLocaleLowerCase();
    for (const url of [profile.serverUrl, profile.canonicalServerUrl, profile.publicServerUrl]) {
        if (!url) continue;
        if (comparable === defaultHomeNameForAddress(url).toLocaleLowerCase()) return null;
        if (comparable === normalizeUrl(url).toLocaleLowerCase()) return null;
    }
    return name;
}

function nowMs(): number {
    return Date.now();
}

function storageId(): string {
    const scope = readStorageScopeFromEnv();
    return scopedStorageId('server-profiles', scope);
}

/**
 * Runs the complete latest-read/mutate/write operation under one browser-wide
 * lock. Native and other single-JS-runtime owners execute the same callback
 * directly, before the returned Promise settles, preserving their existing
 * immediate observable semantics.
 */
function withPersistedStateMutation<T>(
    mutate: () => T,
    authority?: HomeMutationAuthority,
): Promise<T> {
    return withHomeMutationAuthority(authority, mutate);
}

type PersistedStateStorage = Readonly<{
    getString: (key: string) => string | undefined;
    set: (key: string, value: string) => boolean;
}>;

let persistedStateStorage: PersistedStateStorage | null = null;

function resolveWebStorageBackend(): Storage | null {
    const windowStorage = (globalThis as any).window?.localStorage;
    if (windowStorage && typeof windowStorage.getItem === 'function') return windowStorage as Storage;
    const localStorage = (globalThis as any).localStorage;
    if (localStorage && typeof localStorage.getItem === 'function') return localStorage as Storage;
    const sessionStorage = (globalThis as any).sessionStorage;
    if (sessionStorage && typeof sessionStorage.getItem === 'function') return sessionStorage as Storage;
    return null;
}

function createWebPersistedStateStorage(): PersistedStateStorage {
    const storage = resolveWebStorageBackend();
    const fallback = new Map<string, string>();
    const prefix = `${storageId()}:`;
    const resolveKey = (key: string) => `${prefix}${key}`;

    return {
        getString: (key: string) => {
            const resolvedKey = resolveKey(key);
            try {
                const value = storage?.getItem(resolvedKey) ?? null;
                return typeof value === 'string' ? value : fallback.get(resolvedKey);
            } catch {
                return fallback.get(resolvedKey);
            }
        },
        set: (key: string, value: string) => {
            const resolvedKey = resolveKey(key);
            if (!storage) {
                fallback.set(resolvedKey, value);
                return true;
            }
            try {
                storage.setItem(resolvedKey, value);
            } catch {
                return false;
            }
            fallback.set(resolvedKey, value);
            return true;
        },
    };
}

function createNativePersistedStateStorage(): PersistedStateStorage {
    const storage = new MMKV({ id: storageId() });
    return {
        getString: (key: string) => storage.getString(key),
        set: (key: string, value: string) => {
            try {
                storage.set(key, value);
                return true;
            } catch {
                return false;
            }
        },
    };
}

function getPersistedStateStorage(): PersistedStateStorage {
    if (persistedStateStorage) return persistedStateStorage;
    if (isEmbedWindowContext()) {
        persistedStateStorage = createInMemoryPersistedStateStorage(undefined);
        return persistedStateStorage;
    }
    persistedStateStorage = isWebRuntime() ? createWebPersistedStateStorage() : createNativePersistedStateStorage();
    return persistedStateStorage;
}

function createInMemoryPersistedStateStorage(seed: string | undefined): PersistedStateStorage {
    const values = new Map<string, string>();
    if (seed !== undefined) values.set(STATE_KEY, seed);
    return {
        getString: (key: string) => values.get(key),
        set: (key: string, value: string) => {
            values.set(key, value);
            return true;
        },
    };
}

function parsePreconfiguredServersFromEnv(): PreconfiguredServer[] {
    const organizationPolicy = readOrganizationPolicy();
    const homePolicy = organizationPolicy.status === 'loaded' ? organizationPolicy.policy.home : undefined;
    // Build defaults are startup hints, not saved choices against which a supplied
    // Home should require alias consent. Seed only that entry's matching default;
    // persisted Homes remain untouched and a locked policy still owns startup.
    const suppliedHome = homePolicy?.locked ? null : readWebServerUrlOverrideFromLocation();

    const entries: PreconfiguredServer[] = [];
    const seenUrlKeys = new Set<string>();
    const setupPolicy = resolveSetupSurfacePolicy();

    const append = (
        urlRaw: unknown,
        nameRaw: unknown,
        source: ServerProfileSource,
        opts: Readonly<{ idSeed?: string }> = {},
    ): void => {
        const url = normalizeUrl(String(urlRaw ?? ''));
        if (!url) return;
        const key = comparableUrlKey(url);
        if (suppliedHome && key !== comparableUrlKey(suppliedHome.serverUrl)) return;
        if (seenUrlKeys.has(key)) return;
        seenUrlKeys.add(key);
        const name = String(nameRaw ?? '').trim();
        entries.push({ name, source, url, ...(opts.idSeed ? { idSeed: opts.idSeed } : {}) });
    };

    const rawPreconfigured = String(process.env.EXPO_PUBLIC_HAPPY_PRECONFIGURED_SERVERS ?? '').trim();
    if (rawPreconfigured) {
        try {
            const parsed = JSON.parse(rawPreconfigured);
            if (Array.isArray(parsed)) {
                for (const entry of parsed) {
                    if (typeof entry === 'string') {
                        append(entry, '', 'preconfigured');
                        continue;
                    }
                    if (!entry || typeof entry !== 'object') continue;
                    const record = entry as Record<string, unknown>;
                    append(record.url ?? record.serverUrl ?? '', record.name ?? '', 'preconfigured');
                }
            }
        } catch {
            // ignore malformed preconfigured JSON
        }
    }

    const rawSingleUrl = normalizeUrl(readConfiguredServerUrlEnvRaw());
    const singleUrl = normalizeUrl(readConfiguredServerUrlEnv());
    if (singleUrl) {
        const inStack = isStackContext();
        const idSeed = rawSingleUrl && rawSingleUrl !== singleUrl ? deriveServerIdFromUrl(rawSingleUrl) : undefined;
        append(singleUrl, '', inStack ? 'stack-env' : 'url', inStack ? { idSeed } : {});
    }

    // On web with no explicitly configured server, fall back to same-origin so that
    // self-hosted deployments (e.g. https://happier.example.com) get a server profile
    // without needing EXPO_PUBLIC_HAPPIER_SERVER_URL set at build time.
    if (entries.length === 0) {
        const origin = getWebSameOriginServerUrl();
        if (origin) {
            append(origin, '', 'url');
        }
    }

    // Native/source clients only seed a Home when their build explicitly supplies one.
    const defaultHome = resolveBuildDefaultProfile().home;
    if (entries.length === 0 && defaultHome
        && (!isHappierCloudServerUrl(defaultHome.url) || setupPolicy.relay.allowHappierCloud)) {
        append(defaultHome.url, '', 'preconfigured');
    }

    return entries;
}

/** A loopback address is relative to each Home's machine. Unidentified profiles still claim it. */
export function isOtherIdentifiedHomeAtLoopbackUrl(
    serverUrl: string,
    serverIdentityId: string | null | undefined,
    profile: Pick<ServerProfile, 'serverIdentityId' | 'legacyServerIds'>,
): boolean {
    const aliases = profile.legacyServerIds;
    return Boolean(serverIdentityId && (profile.serverIdentityId || aliases?.length)
        && profile.serverIdentityId !== serverIdentityId && !aliases?.includes(serverIdentityId)
        && isLoopbackServerUrl(serverUrl));
}

function findProfileByEquivalentUrl(
    servers: Record<string, ServerProfile>,
    serverUrl: string,
    serverIdentityId?: string | null,
): ServerProfile | null {
    const matches = findProfilesByEquivalentUrl(servers, serverUrl);
    if (!serverIdentityId || matches.length === 0 || !isLoopbackServerUrl(serverUrl)) return matches[0] ?? null;
    return matches.find((profile) => profile.serverIdentityId === serverIdentityId || profile.legacyServerIds?.includes(serverIdentityId))
        ?? matches.find((profile) => !isOtherIdentifiedHomeAtLoopbackUrl(serverUrl, serverIdentityId, profile))
        ?? null;
}

function findProfilesByEquivalentUrl(servers: Record<string, ServerProfile>, serverUrl: string): ServerProfile[] {
    const targetKey = comparableUrlKey(serverUrl);
    if (!targetKey) return [];
    return Object.values(servers).filter(
        (profile) => comparableUrlKey(profile.canonicalServerUrl ?? profile.serverUrl) === targetKey,
    );
}

function findProfileByServerIdentifier(
    servers: Record<string, ServerProfile>,
    idRaw: string | null | undefined,
): ServerProfile | null {
    const id = normalizeServerId(idRaw);
    if (!id) return null;
    return readProfileIdentifierProjection(servers).get(id)?.profile ?? null;
}

type ProfileIdentifier = Readonly<{ profile: ServerProfile; scopeId: string }>;
export type ProfileScopeResolver = (idRaw: string | null | undefined) => string;

let profileIdentifierProjectionCache: {
    servers: Record<string, ServerProfile>;
    byIdentifier: ReadonlyMap<string, ProfileIdentifier>;
    resolveScopeId: ProfileScopeResolver;
} | null = null;

function createProfileScopeResolver(byIdentifier: ReadonlyMap<string, ProfileIdentifier>): ProfileScopeResolver {
    return idRaw => {
        const id = normalizeServerId(idRaw);
        return id ? resolveScopeIdFromIdentifiers(byIdentifier, id) : '';
    };
}

/**
 * The scope each identifier of a forgotten Home named. Whatever is kept under one of them is withdrawn after the
 * profile is gone, so its identifiers go on naming that one Home; a saved profile always wins.
 */
const forgottenIdentifierScopes = new Map<string, string>();

function resolveScopeIdFromIdentifiers(byIdentifier: ReadonlyMap<string, ProfileIdentifier>, id: string): string {
    return byIdentifier.get(id)?.scopeId ?? forgottenIdentifierScopes.get(id) ?? id;
}

function readProfileIdentifierProjection(servers: Record<string, ServerProfile>) {
    // Only the canonical parsed snapshot is immutable. Mutation working copies
    // also use this classifier, but must never retain a projection while edited.
    const retain = persistedStateParseCache?.state.servers === servers;
    if (retain && profileIdentifierProjectionCache?.servers === servers) {
        return profileIdentifierProjectionCache.byIdentifier;
    }
    const byIdentifier = new Map<string, ProfileIdentifier>();
    for (const [id, profile] of Object.entries(servers)) {
        byIdentifier.set(id, { profile, scopeId: resolveServerProfileScopeId(profile) });
    }
    // Direct ids win over every alias; otherwise preserve first-profile order.
    for (const entry of [...byIdentifier.values()]) {
        for (const alias of [entry.profile.serverIdentityId, ...entry.profile.legacyServerIds ?? []]) {
            if (alias && !byIdentifier.has(alias)) byIdentifier.set(alias, entry);
        }
    }
    if (retain) profileIdentifierProjectionCache = { servers, byIdentifier, resolveScopeId: createProfileScopeResolver(byIdentifier) };
    return byIdentifier;
}

/** One current identity snapshot for a bulk, synchronous descriptive resolution. */
export function captureServerProfileScopeResolver(): ProfileScopeResolver {
    const servers = readPersistedState().servers;
    const byIdentifier = readProfileIdentifierProjection(servers);
    return profileIdentifierProjectionCache?.servers === servers
        ? profileIdentifierProjectionCache.resolveScopeId
        : createProfileScopeResolver(byIdentifier);
}

function createUniqueServerId(
    servers: Record<string, ServerProfile>,
    baseIdRaw: string,
    serverUrl: string,
    serverIdentityId?: string | null,
): string {
    const targetUrlKey = comparableUrlKey(serverUrl);
    const baseId = String(baseIdRaw ?? '').trim() || 'custom';
    let id = baseId;
    let suffix = 2;
    while (servers[id] && (comparableUrlKey(servers[id]!.serverUrl) !== targetUrlKey
        || isOtherIdentifiedHomeAtLoopbackUrl(serverUrl, serverIdentityId, servers[id]!))) {
        id = `${baseId}-${suffix}`;
        suffix += 1;
    }
    return id;
}

function applyRuntimeSeedPolicy(servers: Record<string, ServerProfile>, configuredServers = parsePreconfiguredServersFromEnv()): Record<string, ServerProfile> {
    const next = { ...servers };
    for (const configured of configuredServers) {
        const existing = findProfileByEquivalentUrl(next, configured.url);
        if (existing) continue;

        const idSeed = String(configured.idSeed ?? '').trim();
        if (idSeed && idSeed in next) {
            const current = next[idSeed]!;
            if (
                current.source === 'stack-env'
                && configured.source === 'stack-env'
                && comparableUrlKey(current.serverUrl) !== comparableUrlKey(configured.url)
            ) {
                const now = nowMs();
                next[idSeed] = {
                    ...current,
                    serverUrl: configured.url,
                    updatedAt: now,
                };
                continue;
            }
        }

        const id = createUniqueServerId(next, idSeed || deriveServerIdFromUrl(configured.url), configured.url);
        const now = nowMs();
        next[id] = {
            id,
            name: configured.name || defaultHomeNameForAddress(configured.url) || id,
            serverUrl: configured.url,
            createdAt: now,
            updatedAt: now,
            lastUsedAt: 0,
            source: configured.source,
        };
    }
    return next;
}

function getPrimaryPreconfiguredServerId(servers: Record<string, ServerProfile>): string | null {
    for (const configured of parsePreconfiguredServersFromEnv()) {
        const existing = findProfileByEquivalentUrl(servers, configured.url);
        if (existing) return existing.id;
    }
    return null;
}

function resolvePrimaryActiveServerId(servers: Record<string, ServerProfile>, desiredId: string | null): string {
    if (desiredId && desiredId in servers) return desiredId;
    const preconfiguredId = getPrimaryPreconfiguredServerId(servers);
    if (preconfiguredId) return preconfiguredId;
    const first = Object.keys(servers)[0];
    return first ?? '';
}

function parseProfile(id: string, value: unknown): ServerProfile | null {
    if (!value || typeof value !== 'object') return null;
    const record = value as Record<string, unknown>;
    const sid = String(record.id ?? id).trim();
    const name = String(record.name ?? '').trim();
    const serverUrl = normalizeUrl(String(record.serverUrl ?? ''));
    if (!sid || !name || !serverUrl) return null;

    const rawSource = typeof record.source === 'string' ? record.source : '';
    const normalizedSource = rawSource.trim().toLowerCase();
    const source: ServerProfileSource | undefined =
        normalizedSource === 'manual'
            || normalizedSource === 'url'
            || normalizedSource === 'stack-env'
            || normalizedSource === 'notification'
            || normalizedSource === 'preconfigured'
            || normalizedSource === 'qr'
            || normalizedSource === 'account-directory'
            || normalizedSource === 'desktop-personal-home'
            || normalizedSource === 'legacy'
            ? normalizedSource
            : normalizedSource ? 'legacy' : undefined;
    const legacySource = source === 'legacy' && normalizedSource !== 'legacy' ? rawSource : undefined;
    // `desktop-personal-home` was the previous durable completion receipt.  Read it
    // once into the identity-bound scalar so later adoption may freely update source.
    const serverIdentityId = normalizeServerIdentityId(record.serverIdentityId);
    const personalHomeBootstrapCompleted = serverIdentityId
        && (record.personalHomeBootstrapCompleted === true || source === 'desktop-personal-home')
        ? true as const
        : undefined;

    const canonicalServerUrl = typeof record.canonicalServerUrl === 'string'
        ? normalizeUrl(record.canonicalServerUrl) : '';
    const publicServerUrl = record.publicServerUrl === null
        ? null
        : typeof record.publicServerUrl === 'string' ? normalizeUrl(record.publicServerUrl) : undefined;
    const addressSelection = parseHomeAddressSelection(record.addressSelection);
    // Only the exact server-published descriptor owns transport facts. The
    // never-released scalar endpoint/revision drafts are not persistence inputs.
    const homeConnectionDescriptorResult = StoredHomeConnectionDescriptorV1Schema.safeParse(
        record.homeConnectionDescriptor,
    );
    // Tolerant, additive provenance read: unknown values are dropped, never trusted.
    const descriptorProvenance = homeConnectionDescriptorResult.success
        && record.descriptorProvenance === 'advisory-only'
        ? 'advisory-only' as const
        : undefined;

    return {
        id: sid,
        name,
        serverUrl,
        ...(canonicalServerUrl ? { canonicalServerUrl } : {}),
        ...(addressSelection ? { addressSelection } : {}),
        ...(publicServerUrl !== undefined ? { publicServerUrl } : {}),
        ...(homeConnectionDescriptorResult.success
            ? { homeConnectionDescriptor: homeConnectionDescriptorResult.data }
            : {}),
        ...(descriptorProvenance ? { descriptorProvenance } : {}),
        ...(typeof record.shareableServerUrl === 'string'
            ? { shareableServerUrl: sanitizeServerUrlForShareableLink(record.shareableServerUrl) }
            : {}),
        ...(typeof record.shareableServerUrlValidatedAgainstServerUrl === 'string'
            ? { shareableServerUrlValidatedAgainstServerUrl: normalizeUrl(String(record.shareableServerUrlValidatedAgainstServerUrl)) }
            : {}),
        ...(serverIdentityId
            ? { serverIdentityId }
            : {}),
        ...(Array.isArray(record.legacyServerIds)
            ? { legacyServerIds: uniqueServerIds(record.legacyServerIds).filter((legacyId) => legacyId !== sid) }
            : {}),
        createdAt: Number(record.createdAt ?? 0) || 0,
        updatedAt: Number(record.updatedAt ?? 0) || 0,
        lastUsedAt: Number(record.lastUsedAt ?? 0) || 0,
        source,
        ...(legacySource ? { legacySource } : {}),
        ...(personalHomeBootstrapCompleted ? { personalHomeBootstrapCompleted } : {}),
    };
}

function pickPreferredEquivalentProfile(
    profiles: readonly ServerProfile[],
    opts: Readonly<{ sameOriginServerUrl: string | null; preferredServerId: string | null }>,
): ServerProfile {
    if (profiles.length === 1) return profiles[0]!;

    // Directory projections are advisory metadata only. When persisted state
    // contains both an established Home profile and an advisory placeholder for
    // the same identity/URL, choose the established authority before applying
    // origin, focus, source, or recency tie-breakers.
    const establishedProfiles = profiles.filter((profile) => profile.descriptorProvenance !== 'advisory-only');
    const candidates = establishedProfiles.length > 0 ? establishedProfiles : profiles;

    const sameOrigin = opts.sameOriginServerUrl ? normalizeUrl(opts.sameOriginServerUrl) : '';
    if (sameOrigin) {
        const sameOriginMatch = candidates.find((p) => normalizeUrl(p.serverUrl) === sameOrigin);
        if (sameOriginMatch) return sameOriginMatch;
    }

    const preferredId = normalizeServerId(opts.preferredServerId);
    if (preferredId) {
        const preferredMatch = candidates.find((p) => normalizeServerId(p.id) === preferredId);
        if (preferredMatch) return preferredMatch;
    }

    const sourceRank: Record<ServerProfileSource, number> = {
        'stack-env': 0,
        preconfigured: 1,
        url: 2,
        notification: 3,
        manual: 4,
        qr: 2,
        'account-directory': 2,
        'desktop-personal-home': 1,
        legacy: 10,
    };

    return [...candidates].sort((a, b) => {
        const aRevision = a.homeConnectionDescriptor?.revision ?? -1;
        const bRevision = b.homeConnectionDescriptor?.revision ?? -1;
        if (aRevision !== bRevision) return bRevision - aRevision;

        const aRank = a.source ? (sourceRank[a.source] ?? 10) : 10;
        const bRank = b.source ? (sourceRank[b.source] ?? 10) : 10;
        if (aRank !== bRank) return aRank - bRank;

        const aUsed = Number(a.lastUsedAt ?? 0) || 0;
        const bUsed = Number(b.lastUsedAt ?? 0) || 0;
        if (aUsed !== bUsed) return bUsed - aUsed;

        const aUpdated = Number(a.updatedAt ?? 0) || 0;
        const bUpdated = Number(b.updatedAt ?? 0) || 0;
        if (aUpdated !== bUpdated) return bUpdated - aUpdated;

        const aCreated = Number(a.createdAt ?? 0) || 0;
        const bCreated = Number(b.createdAt ?? 0) || 0;
        return aCreated - bCreated;
    })[0]!;
}

function mergeProfileIdentityMetadata(
    profiles: readonly ServerProfile[],
    preferred: ServerProfile,
): Pick<ServerProfile, 'serverIdentityId' | 'legacyServerIds'> {
    const establishedProfiles = profiles.filter((profile) => profile.descriptorProvenance !== 'advisory-only');
    const preferredIsEstablished = preferred.descriptorProvenance !== 'advisory-only';
    // Advisory Directory rows may explain why two local rows share a URL, but
    // they cannot establish identity on the retained established profile. If
    // every row is advisory, retain only the selected placeholder's own
    // identity; never import another advisory row's identity or aliases.
    const identity = preferredIsEstablished
        ? preferred.serverIdentityId
            ?? establishedProfiles.find((profile) => profile.serverIdentityId)?.serverIdentityId
            ?? null
        : preferred.serverIdentityId ?? null;
    const legacyIds = uniqueServerIds([
        preferred.id,
        ...profiles.map((profile) => profile.id),
        ...establishedProfiles.map((profile) => profile.serverIdentityId),
        ...establishedProfiles.flatMap((profile) => profile.legacyServerIds ?? []),
    ]).filter((id) => id !== preferred.id && id !== identity);

    return {
        ...(identity ? { serverIdentityId: identity } : {}),
        ...(legacyIds.length > 0 ? { legacyServerIds: legacyIds } : {}),
    };
}

export function isServerProfilePersonalHomeBootstrapCompleted(
    profile: ServerProfile | null | undefined,
): profile is ServerProfile & Readonly<{
    serverIdentityId: string;
    personalHomeBootstrapCompleted: true;
}> {
    return profile?.personalHomeBootstrapCompleted === true
        && normalizeServerIdentityId(profile.serverIdentityId) != null;
}

function personalHomeBootstrapCompletionForIdentity(
    profiles: readonly ServerProfile[],
    identityRaw: string | null | undefined,
): true | undefined {
    const identity = normalizeServerIdentityId(identityRaw);
    if (!identity) return undefined;
    return profiles.some((profile) => (
        profile.serverIdentityId === identity
        && profile.personalHomeBootstrapCompleted === true
    )) ? true : undefined;
}

/**
 * Returns this device's one managed Personal Home completion profile. Multiple
 * identity-bound receipts are ambiguous rather than a basis for readiness or controls.
 */
export function findPersonalHomeBootstrapCompletedProfile(
    profiles: readonly ServerProfile[],
): ServerProfile | null {
    const completed = profiles.filter(isServerProfilePersonalHomeBootstrapCompleted);
    return completed.length === 1 ? completed[0]! : null;
}

/** Retires verified readiness only for the Home whose data was irreversibly erased. */
export function retirePersonalHomeBootstrapCompletion(serverIdentityId: string): Promise<void> {
    const identity = normalizeServerIdentityId(serverIdentityId);
    if (!identity) throw new Error('A stable Home identity is required to retire bootstrap completion');
    return withPersistedStateMutation(() => {
        const state = readPersistedState();
        const servers = { ...state.servers };
        let changed = false;
        for (const profile of Object.values(servers)) {
            if (profile.serverIdentityId !== identity || !isServerProfilePersonalHomeBootstrapCompleted(profile)) continue;
            const { personalHomeBootstrapCompleted: _completed, ...retained } = profile;
            // The legacy source is also a receipt on read; clear both representations
            // so a later parse cannot recreate completion after a cleanup refusal.
            servers[profile.id] = { ...retained, ...(profile.source === 'desktop-personal-home' ? { source: 'manual' as const } : {}) };
            changed = true;
        }
        if (!changed) return;
        const previousSnapshot = getActiveServerSnapshot();
        writePersistedState({ ...state, servers });
        emitServerProfilesChanged();
        emitActiveServerChanged(previousSnapshot);
    });
}

/**
 * Equivalent-profile merges select one exact descriptor atomically, after
 * established Home authority outranks advisory Directory placeholders. Never
 * splice endpoints or revisions across snapshots. Groups do not span identities.
 */
type HomeConnectionDescriptorFacts = Pick<
    ServerProfile,
    'homeConnectionDescriptor' | 'descriptorProvenance'
>;

function copyHomeConnectionDescriptorFacts(
    source: ServerProfile | null | undefined,
): HomeConnectionDescriptorFacts {
    if (!source?.homeConnectionDescriptor) {
        return {
            homeConnectionDescriptor: undefined,
            descriptorProvenance: undefined,
        };
    }
    return {
        homeConnectionDescriptor: source.homeConnectionDescriptor,
        descriptorProvenance: source.descriptorProvenance,
    };
}

function coalesceHomeConnectionDescriptor(
    group: readonly ServerProfile[],
    preferred: ServerProfile,
): Pick<ServerProfile, 'homeConnectionDescriptor' | 'descriptorProvenance' | 'serverUrl' | 'canonicalServerUrl' | 'publicServerUrl'> {
    const establishedProfiles = group.filter((profile) => profile.descriptorProvenance !== 'advisory-only');
    const candidates = establishedProfiles.length > 0 ? establishedProfiles : group;
    let source = candidates.includes(preferred) ? preferred : candidates[0]!;
    for (const profile of candidates) {
        if (
            profile.homeConnectionDescriptor !== undefined
            && (source.homeConnectionDescriptor === undefined
                || profile.homeConnectionDescriptor.revision > source.homeConnectionDescriptor.revision)
        ) {
            source = profile;
        }
    }
    const descriptor = source.homeConnectionDescriptor;
    return descriptor
        ? {
            ...copyHomeConnectionDescriptorFacts(source),
            serverUrl: normalizeUrl(descriptor.canonicalServerUrl),
            canonicalServerUrl: normalizeUrl(descriptor.canonicalServerUrl),
            publicServerUrl: descriptor.endpoints.find((endpoint) => endpoint.kind === 'https')?.url ?? null,
        }
        : {
            ...copyHomeConnectionDescriptorFacts(source),
            serverUrl: source.serverUrl,
            canonicalServerUrl: source.canonicalServerUrl,
            publicServerUrl: source.publicServerUrl,
        };
}

function dedupeEquivalentProfiles(params: Readonly<{
    servers: Record<string, ServerProfile>;
    sameOriginServerUrl: string | null;
    preferredServerId: string | null;
}>): Readonly<{
    servers: Record<string, ServerProfile>;
    idRewrite: Map<string, string>;
    changed: boolean;
}> {
    const groupsByKey = new Map<string, ServerProfile[]>();
    const profilesByUrl = new Map<string, ServerProfile[]>();
    for (const profile of Object.values(params.servers)) {
        const key = comparableUrlKey(profile.canonicalServerUrl ?? profile.serverUrl) || `id:${profile.id}`;
        const group = profilesByUrl.get(key);
        if (group) group.push(profile);
        else profilesByUrl.set(key, [profile]);
    }
    for (const [urlKey, profiles] of profilesByUrl) {
        const identities = new Set(profiles.map((profile) => profile.serverIdentityId).filter(Boolean));
        const allProfilesPrecedeCanonicalHomeIdentity = profiles.every(
            (profile) => !profile.canonicalServerUrl,
        );
        if (identities.size <= 1 || allProfilesPrecedeCanonicalHomeIdentity) {
            groupsByKey.set(urlKey, profiles);
            continue;
        }
        // Stable identities outrank URL equality. Keep conflicting Homes
        // separate. Persisted profiles from before canonical Home URLs existed
        // are the migration exception: those duplicate rows represented the
        // same URL-selected Home, so the preferred row keeps the other
        // identities as aliases rather than manufacturing distinct Homes.
        for (const profile of profiles) {
            const identityKey = profile.serverIdentityId ?? `legacy:${profile.id}`;
            const key = `${urlKey}|identity:${identityKey}`;
            const group = groupsByKey.get(key);
            if (group) group.push(profile);
            else groupsByKey.set(key, [profile]);
        }
    }

    let changed = false;
    const idRewrite = new Map<string, string>();
    const next: Record<string, ServerProfile> = {};

    for (const group of groupsByKey.values()) {
        if (group.length === 1) {
            const only = group[0]!;
            next[only.id] = only;
            continue;
        }

        changed = true;
        const preferred = pickPreferredEquivalentProfile(group, {
            sameOriginServerUrl: params.sameOriginServerUrl,
            preferredServerId: params.preferredServerId,
        });
        const merged: ServerProfile = group.reduce<ServerProfile>((acc, current) => {
            if (current.id === acc.id) return acc;
            return {
                ...acc,
                createdAt: Math.min(acc.createdAt, current.createdAt),
                updatedAt: Math.max(acc.updatedAt, current.updatedAt),
                lastUsedAt: Math.max(acc.lastUsedAt, current.lastUsedAt),
                ...(acc.shareableServerUrl ?? current.shareableServerUrl
                    ? { shareableServerUrl: acc.shareableServerUrl ?? current.shareableServerUrl ?? null }
                    : {}),
                ...(acc.shareableServerUrlValidatedAgainstServerUrl ?? current.shareableServerUrlValidatedAgainstServerUrl
                    ? {
                        shareableServerUrlValidatedAgainstServerUrl:
                            acc.shareableServerUrlValidatedAgainstServerUrl
                            ?? current.shareableServerUrlValidatedAgainstServerUrl
                            ?? null,
                    }
                    : {}),
                ...(acc.canonicalServerUrl ?? current.canonicalServerUrl ? { canonicalServerUrl: acc.canonicalServerUrl ?? current.canonicalServerUrl } : {}),
                ...(acc.publicServerUrl !== undefined || current.publicServerUrl !== undefined
                    ? { publicServerUrl: acc.publicServerUrl ?? current.publicServerUrl ?? null } : {}),
                ...coalesceHomeConnectionDescriptor(group, acc),
            };
        }, preferred);

        const identityMetadata = mergeProfileIdentityMetadata(group, merged);

        next[merged.id] = {
            ...merged,
            ...identityMetadata,
            ...(personalHomeBootstrapCompletionForIdentity(group, identityMetadata.serverIdentityId)
                ? { personalHomeBootstrapCompleted: true as const }
                : {}),
        };

        for (const current of group) {
            if (current.id === merged.id) continue;
            idRewrite.set(current.id, merged.id);
        }
    }

    return { servers: next, idRewrite, changed };
}

function dedupeIdentityProfiles(params: Readonly<{
    servers: Record<string, ServerProfile>;
    sameOriginServerUrl: string | null;
    preferredServerId: string | null;
}>): Readonly<{
    servers: Record<string, ServerProfile>;
    idRewrite: Map<string, string>;
    changed: boolean;
}> {
    const groupsByIdentity = new Map<string, ServerProfile[]>();
    for (const profile of Object.values(params.servers)) {
        const identity = profile.serverIdentityId;
        if (!identity) continue;
        const group = groupsByIdentity.get(identity);
        if (group) group.push(profile);
        else groupsByIdentity.set(identity, [profile]);
    }

    let changed = false;
    const idRewrite = new Map<string, string>();
    const next: Record<string, ServerProfile> = { ...params.servers };

    for (const group of groupsByIdentity.values()) {
        if (group.length <= 1) continue;
        changed = true;

        const preferred = pickPreferredEquivalentProfile(group, {
            sameOriginServerUrl: params.sameOriginServerUrl,
            preferredServerId: params.preferredServerId,
        });
        const merged: ServerProfile = group.reduce<ServerProfile>((acc, current) => {
            if (current.id === acc.id) return acc;
            return {
                ...acc,
                createdAt: Math.min(acc.createdAt, current.createdAt),
                updatedAt: Math.max(acc.updatedAt, current.updatedAt),
                lastUsedAt: Math.max(acc.lastUsedAt, current.lastUsedAt),
                ...(acc.shareableServerUrl ?? current.shareableServerUrl
                    ? { shareableServerUrl: acc.shareableServerUrl ?? current.shareableServerUrl ?? null }
                    : {}),
                ...(acc.shareableServerUrlValidatedAgainstServerUrl ?? current.shareableServerUrlValidatedAgainstServerUrl
                    ? {
                        shareableServerUrlValidatedAgainstServerUrl:
                            acc.shareableServerUrlValidatedAgainstServerUrl
                            ?? current.shareableServerUrlValidatedAgainstServerUrl
                            ?? null,
                    }
                    : {}),
                ...(acc.canonicalServerUrl ?? current.canonicalServerUrl ? { canonicalServerUrl: acc.canonicalServerUrl ?? current.canonicalServerUrl } : {}),
                ...(acc.publicServerUrl !== undefined || current.publicServerUrl !== undefined
                    ? { publicServerUrl: acc.publicServerUrl ?? current.publicServerUrl ?? null } : {}),
                ...coalesceHomeConnectionDescriptor(group, acc),
            };
        }, preferred);
        const identityMetadata = mergeProfileIdentityMetadata(group, merged);

        for (const current of group) {
            if (current.id !== merged.id) {
                delete next[current.id];
                idRewrite.set(current.id, merged.id);
            }
        }
        next[merged.id] = {
            ...merged,
            ...identityMetadata,
            ...(personalHomeBootstrapCompletionForIdentity(group, identityMetadata.serverIdentityId)
                ? { personalHomeBootstrapCompleted: true as const }
                : {}),
        };
    }

    return { servers: next, idRewrite, changed };
}

// Parse cache keyed by the raw persisted string: readPersistedState sits on hot selector
// paths and re-parsing the whole blob per call costs CPU and breaks referential stability.
// Re-read storage and the managed Home seed so cross-tab writes and late-arriving
// native policy cannot leave the cached profile projection stale.
type HomeDescriptorObservation = Readonly<{
    profileCreatedAt: number;
    descriptor: HomeConnectionDescriptorV1;
}>;

let persistedStateParseCache: {
    raw: string;
    managedHomeUrl: string | undefined;
    base: Required<PersistedServerState>;
    observationsRaw: string | undefined;
    observations: ReadonlyMap<string, HomeDescriptorObservation>;
    state: Required<PersistedServerState>;
} | null = null;
let homeViewStateProjectionCache: {
    storage: PersistedStateStorage;
    source: HomeViewStateV1 | null;
    value: HomeViewStateV1 | null;
} | null = null;

function parseAccountServiceEndpoint(value: unknown): AccountServiceEndpointV1 | null {
    if (!value || typeof value !== 'object') return null;
    const record = value as Record<string, unknown>;
    const url = typeof record.url === 'string'
        ? normalizeAccountDirectoryEndpoint(record.url)
        : null;
    const source = record.source;
    if (!url || source !== 'default' && source !== 'user') return null;
    const identity = normalizeServerIdentityId(record.serverIdentityId);
    if (Object.prototype.hasOwnProperty.call(record, 'serverIdentityId') && !identity) return null;
    return {
        url,
        ...(identity ? { serverIdentityId: identity } : {}),
        ...(typeof record.displayName === 'string' && record.displayName.trim() ? { displayName: record.displayName.trim() } : {}),
        source,
    };
}

function parseHomeViewState(value: unknown): HomeViewStateV1 | null {
    if (!value || typeof value !== 'object') return null;
    const record = value as Record<string, unknown>;
    if (record.version !== 1) return null;
    const kind = record.activeTargetKind === 'server' || record.activeTargetKind === 'group'
        ? record.activeTargetKind : null;
    const id = typeof record.activeTargetId === 'string' && record.activeTargetId.trim()
        ? record.activeTargetId.trim() : null;
    return {
        version: 1,
        groups: normalizeStoredServerSelectionGroups(record.groups).map((group) => ({ ...group })),
        activeTargetKind: kind,
        activeTargetId: id,
    };
}

function normalizeHomeViewStateAgainstProfiles(
    state: HomeViewStateV1,
    servers: Readonly<Record<string, ServerProfile>>,
    activeServerId: string,
): HomeViewStateV1 {
    const scopeIdByAlias = new Map<string, string>();
    for (const profile of Object.values(servers)) {
        const scopeId = resolveServerProfileScopeId(profile);
        if (!scopeId) continue;
        scopeIdByAlias.set(profile.id, scopeId);
        scopeIdByAlias.set(scopeId, scopeId);
        for (const legacyId of profile.legacyServerIds ?? []) {
            const normalizedLegacyId = normalizeServerId(legacyId);
            if (normalizedLegacyId) scopeIdByAlias.set(normalizedLegacyId, scopeId);
        }
    }

    const groups = state.groups
        .map((group) => {
            const seen = new Set<string>();
            const serverIds: string[] = [];
            for (const rawId of group.serverIds) {
                const id = normalizeServerId(rawId);
                if (!id) continue;
                const mapped = scopeIdByAlias.get(id) ?? id;
                if (seen.has(mapped)) continue;
                seen.add(mapped);
                serverIds.push(mapped);
            }
            return serverIds.length === group.serverIds.length
                && serverIds.every((id, index) => id === group.serverIds[index])
                ? group
                : { ...group, serverIds };
        })
        .filter((group) => group.serverIds.length > 0);

    const targetId = state.activeTargetId ? normalizeServerId(state.activeTargetId) : null;
    let activeTargetKind = state.activeTargetKind;
    let activeTargetId = targetId;
    let targetIsValid = activeTargetKind === null && activeTargetId === null;
    if (activeTargetKind === 'server' && activeTargetId) {
        const mapped = scopeIdByAlias.get(activeTargetId) ?? activeTargetId;
        // A persisted Home scope may arrive before its profile (for example while
        // Account Directory adoption is still reconciling). Keep that explicit
        // target until an authoritative removal says otherwise.
        targetIsValid = true;
        activeTargetId = mapped;
    } else if (activeTargetKind === 'group' && isAllHomesSelectionTargetId(activeTargetId)) {
        // "All Homes" is virtual: it stands while there are Homes enough to gather.
        targetIsValid = new Set(scopeIdByAlias.values()).size >= ALL_HOMES_MINIMUM_HOME_COUNT;
    } else if (activeTargetKind === 'group' && activeTargetId) {
        targetIsValid = groups.some((group) => group.id === activeTargetId && group.serverIds.length > 0);
    }

    if (!targetIsValid) {
        const focused = activeServerId ? servers[activeServerId] : null;
        const fallbackId = focused ? resolveServerProfileScopeId(focused) : null;
        activeTargetKind = fallbackId ? 'server' : null;
        activeTargetId = fallbackId;
    }

    return {
        version: 1,
        groups,
        activeTargetKind,
        activeTargetId,
    };
}

function rewriteHomeViewStateIdentity(state: HomeViewStateV1 | null, rewrites: ReadonlyMap<string, string>): HomeViewStateV1 | null {
    if (!state || rewrites.size === 0) return state;
    const rewrite = (id: string | null): string | null => id ? (rewrites.get(id) ?? id) : null;
    return {
        ...state,
        groups: normalizeStoredServerSelectionGroups(state.groups.map((group) => ({
            ...group,
            serverIds: group.serverIds.map((id) => rewrites.get(id) ?? id),
        }))),
        activeTargetId: state.activeTargetKind === 'server' ? rewrite(state.activeTargetId) : state.activeTargetId,
    };
}

/**
 * Corruption repair for an initialized (marker-present) `homeViewState`: normalized
 * empty groups and the current focused profile scope as target, or no target when no
 * focused profile exists. Never derived from scoped account settings.
 */
function createRepairedHomeViewState(
    servers: Readonly<Record<string, ServerProfile>>,
    activeServerId: string,
): HomeViewStateV1 {
    const focused = activeServerId ? servers[activeServerId] : null;
    const focusedScopeId = focused ? resolveServerProfileScopeId(focused) : null;
    return {
        version: 1,
        groups: [],
        activeTargetKind: focusedScopeId ? 'server' : null,
        activeTargetId: focusedScopeId,
    };
}

function addProfileScopeIdentityRewrites(
    rewrites: Map<string, string>,
    servers: Readonly<Record<string, ServerProfile>>,
): void {
    for (const profile of Object.values(servers)) {
        const scopeId = resolveServerProfileScopeId(profile);
        rewrites.set(profile.id, scopeId);
        for (const legacyId of profile.legacyServerIds ?? []) rewrites.set(legacyId, scopeId);
    }
}

function readHomeDescriptorObservations(raw: string | undefined): ReadonlyMap<string, HomeDescriptorObservation> {
    const observations = new Map<string, HomeDescriptorObservation>();
    if (!raw) return observations;
    try {
        const entries: unknown = JSON.parse(raw);
        if (!entries || typeof entries !== 'object' || Array.isArray(entries)) return observations;
        for (const [id, value] of Object.entries(entries as Record<string, unknown>)) {
            if (!value || typeof value !== 'object' || !('profileCreatedAt' in value)
                || typeof value.profileCreatedAt !== 'number' || !('descriptor' in value)) continue;
            const descriptor = StoredHomeConnectionDescriptorV1Schema.safeParse(value.descriptor);
            if (descriptor.success) observations.set(id, { profileCreatedAt: value.profileCreatedAt, descriptor: descriptor.data });
        }
    } catch {
        console.warn('[serverProfiles] Could not read the Home descriptor cache');
    }
    return observations;
}

function cacheProfileState(
    raw: string,
    base: Required<PersistedServerState>,
    observationsRaw: string | undefined,
    managedHomeUrl: string | undefined,
    remember: boolean,
): Required<PersistedServerState> {
    const previous = persistedStateParseCache;
    const observations = previous && previous.observationsRaw === observationsRaw
        ? previous.observations
        : readHomeDescriptorObservations(observationsRaw);
    let servers = base.servers;
    for (const [id, { profileCreatedAt, descriptor }] of observations) {
        const profile = base.servers[id];
        if (!profile?.homeConnectionDescriptor
            || profile.descriptorProvenance === 'advisory-only'
            || profile.createdAt !== profileCreatedAt
            || profile.serverIdentityId !== descriptor.homeServerIdentityId
            || profile.canonicalServerUrl !== normalizeUrl(descriptor.canonicalServerUrl)
            || descriptor.revision <= profile.homeConnectionDescriptor.revision) continue;

        const prior = previous?.base.servers[id] === profile ? previous.state.servers[id] : undefined;
        const publicUrl = descriptor.endpoints.find(endpoint => endpoint.kind === 'https')?.url;
        const projected = prior && descriptorSnapshotMatchesProfile(descriptor, prior)
            ? prior
            : {
                ...profile,
                homeConnectionDescriptor: descriptor,
                publicServerUrl: publicUrl ? normalizeUrl(publicUrl) : null,
            };
        if (servers === base.servers) servers = { ...servers };
        servers[id] = projected;
    }
    const state = servers === base.servers ? base : { ...base, servers };
    if (remember) persistedStateParseCache = { raw, managedHomeUrl, base, observationsRaw, observations, state };
    return state;
}

function readPersistedState(previous?: Readonly<{
    key: typeof STATE_KEY | typeof HOME_DESCRIPTOR_CACHE_KEY;
    oldValue: string | null;
}>): Required<PersistedServerState> {
    const storage = getPersistedStateStorage();
    const raw = previous?.key === STATE_KEY ? previous.oldValue : storage.getString(STATE_KEY);
    if (!raw) {
        const seeded = applyRuntimeSeedPolicy({});
        return {
            activeServerIdIsExplicit: false,
            activeServerId: resolvePrimaryActiveServerId(seeded, null),
            servers: seeded,
            accountServiceEndpoint: null,
            homeViewState: null,
            homeViewStateInitialized: false,
        };
    }
    const observationsRaw = previous?.key === HOME_DESCRIPTOR_CACHE_KEY
        ? previous.oldValue ?? undefined
        : storage.getString(HOME_DESCRIPTOR_CACHE_KEY);
    const organizationPolicy = readOrganizationPolicy();
    const managedHomeUrl = organizationPolicy.status === 'loaded' ? organizationPolicy.policy.home?.url : undefined;
    if (persistedStateParseCache?.raw === raw && persistedStateParseCache.managedHomeUrl === managedHomeUrl) {
        if (persistedStateParseCache.observationsRaw === observationsRaw) return persistedStateParseCache.state;
        return cacheProfileState(raw, persistedStateParseCache.base, observationsRaw, managedHomeUrl, !previous);
    }

    try {
        const parsed = JSON.parse(raw) as PersistedServerState;
        const serversRaw = parsed?.servers && typeof parsed.servers === 'object' ? parsed.servers : {};
        const servers: Record<string, ServerProfile> = {};
        for (const [id, value] of Object.entries(serversRaw)) {
            const profile = parseProfile(id, value);
            if (!profile) continue;
            servers[profile.id] = profile;
        }
        const desiredActive = normalizeServerId(parsed.activeServerId);
        const activeServerIdIsExplicit = parsed.activeServerIdIsExplicit === true;

        // Stable Home identity is authoritative. Deduplicate by identity first,
        // then use canonical URL only for remaining compatible legacy entries.
        const dedupedIdentity = dedupeIdentityProfiles({
            servers,
            sameOriginServerUrl: getWebSameOriginServerUrl(),
            preferredServerId: desiredActive,
        });
        const rewrittenAfterEquivalent =
            desiredActive && dedupedIdentity.idRewrite.has(desiredActive)
                ? dedupedIdentity.idRewrite.get(desiredActive)!
                : desiredActive;
        const deduped = dedupeEquivalentProfiles({
            servers: dedupedIdentity.servers,
            sameOriginServerUrl: getWebSameOriginServerUrl(),
            preferredServerId: rewrittenAfterEquivalent,
        });

        const rewrittenDesiredActive =
            rewrittenAfterEquivalent && deduped.idRewrite.has(rewrittenAfterEquivalent)
                ? deduped.idRewrite.get(rewrittenAfterEquivalent)!
                : rewrittenAfterEquivalent;
        const activeServerId = resolvePrimaryActiveServerId(deduped.servers, rewrittenDesiredActive);
        const accountServiceEndpoint = parseAccountServiceEndpoint(parsed.accountServiceEndpoint);
        const combinedIdRewrite = new Map<string, string>();
        for (const [from, intermediate] of dedupedIdentity.idRewrite) {
            combinedIdRewrite.set(from, deduped.idRewrite.get(intermediate) ?? intermediate);
        }
        for (const [from, to] of deduped.idRewrite) combinedIdRewrite.set(from, to);
        addProfileScopeIdentityRewrites(combinedIdRewrite, deduped.servers);
        const rewrittenHomeViewState = rewriteHomeViewStateIdentity(parseHomeViewState(parsed.homeViewState), combinedIdRewrite);
        const parsedHomeViewState = rewrittenHomeViewState
            ? normalizeHomeViewStateAgainstProfiles(rewrittenHomeViewState, deduped.servers, activeServerId)
            : null;

        // The initialization marker separates the legacy pre-marker world (missing/invalid
        // payload still permits the one-time scoped migration) from the initialized world
        // (marker + invalid payload is corruption: repair to the normalized focused
        // fallback and never consult stale scoped state again).
        const persistedHomeViewStateInitialized = parsed.homeViewStateInitialized === true;
        let homeViewState = parsedHomeViewState;
        let homeViewStateInitialized = persistedHomeViewStateInitialized;
        if (parsedHomeViewState === null) {
            if (persistedHomeViewStateInitialized) {
                homeViewState = createRepairedHomeViewState(deduped.servers, activeServerId);
                homeViewStateInitialized = true;
            }
            // No marker: keep the store eligible for the legacy one-time migration.
        } else if (!persistedHomeViewStateInitialized) {
            // A valid pre-marker Home view state is preserved as-is; it acquires the
            // marker through this ordinary canonical read/write path.
            homeViewStateInitialized = true;
        }

        const effectiveServers = managedHomeUrl
            ? applyRuntimeSeedPolicy(deduped.servers, [{ url: managedHomeUrl, name: '', source: 'preconfigured' }])
            : deduped.servers;
        const state: Required<PersistedServerState> = {
            activeServerIdIsExplicit,
            activeServerId,
            servers: effectiveServers,
            accountServiceEndpoint,
            homeViewState,
            homeViewStateInitialized,
        };

        // Cache even a not-yet-persisted canonical projection: mounted external-store
        // readers require stable identity for unchanged bytes. Reads stay side-effect
        // free; the next explicit mutation persists it under the existing write lock.
        return cacheProfileState(raw, state, observationsRaw, managedHomeUrl, !previous);
    } catch (error) {
        if (error instanceof ServerProfilesPersistenceError) throw error;
        const seeded = applyRuntimeSeedPolicy({});
        return {
            activeServerIdIsExplicit: false,
            activeServerId: resolvePrimaryActiveServerId(seeded, null),
            servers: seeded,
            accountServiceEndpoint: null,
            homeViewState: null,
            homeViewStateInitialized: false,
        };
    }
}

class ServerProfilesPersistenceError extends Error {
    constructor() {
        super('Failed to persist Home profiles');
        this.name = 'ServerProfilesPersistenceError';
    }
}

function serializePersistedState(state: Required<PersistedServerState>): string {
    const cache = persistedStateParseCache;
    const servers = Object.fromEntries(Object.entries(state.servers).map(([id, effectiveProfile]) => {
        const base = cache?.base.servers[id];
        const projected = cache?.state.servers[id];
        // An unrelated choice or rename must not copy the observed transport snapshot into the profile.
        const profile = base && projected && base !== projected
            && effectiveProfile.homeConnectionDescriptor === projected.homeConnectionDescriptor
            && effectiveProfile.createdAt === base.createdAt
            && effectiveProfile.serverIdentityId === base.serverIdentityId
            && effectiveProfile.canonicalServerUrl === base.canonicalServerUrl
            ? { ...effectiveProfile, homeConnectionDescriptor: base.homeConnectionDescriptor, publicServerUrl: base.publicServerUrl }
            : effectiveProfile;
        if (profile.source !== 'legacy' || !profile.legacySource) return [id, profile];
        const { legacySource, ...persisted } = profile;
        return [id, { ...persisted, source: legacySource }];
    }));
    return JSON.stringify({ ...state, servers });
}

function writePersistedState(state: Required<PersistedServerState>): void {
    try {
        if (!getPersistedStateStorage().set(STATE_KEY, serializePersistedState(state))) {
            throw new ServerProfilesPersistenceError();
        }
    } catch (error) {
        if (error instanceof ServerProfilesPersistenceError) throw error;
        throw new ServerProfilesPersistenceError();
    }
    // Invalidate rather than prime: the next read re-parses so the parse path stays the
    // single canonicalization owner for cached state shapes.
    persistedStateParseCache = null;
}

/**
 * A read may project a supported legacy/corrupt payload into the canonical
 * in-memory shape, but reads themselves stay side-effect free. When a
 * successful explicit mutation is otherwise a semantic no-op, persist that
 * projection here while the caller still owns the browser-wide mutation lock.
 */
function persistCanonicalStateAfterNoop(state: Required<PersistedServerState>): void {
    const serialized = serializePersistedState(state);
    if (getPersistedStateStorage().getString(STATE_KEY) === serialized) return;
    writePersistedState(state);
}

export function loadHomeViewState(): HomeViewStateV1 | null {
    const storage = getPersistedStateStorage();
    const state = readPersistedState().homeViewState;
    const cached = homeViewStateProjectionCache;
    if (cached?.storage === storage && cached.source === state) {
        return cached.value;
    }
    const value = cached?.storage === storage
        ? retainIfEqual(cached.value, state)
        : state;
    homeViewStateProjectionCache = { storage, source: state, value };
    return value;
}

/**
 * Returns the effective Home view for this runtime. Group definitions always come
 * from device-global state; only the active target may be overridden by a web tab.
 */
export function saveHomeViewState(state: HomeViewStateV1): Promise<void> {
    const parsed = parseHomeViewState(state);
    if (!parsed) throw new Error('invalid Home view state');
    return withPersistedStateMutation(() => {
        const current = readPersistedState();
        const normalized = normalizeHomeViewStateAgainstProfiles(parsed, current.servers, current.activeServerId);
        if (JSON.stringify(current.homeViewState) === JSON.stringify(normalized) && current.homeViewStateInitialized) {
            persistCanonicalStateAfterNoop(current);
            return;
        }
        // Any save is itself initialization evidence: write the marker so the legacy
        // one-time scoped migration can never re-run over this store.
        writePersistedState({ ...current, homeViewState: normalized, homeViewStateInitialized: true });
        emitHomeViewStateChanged();
    });
}

export function updateHomeViewState(
    update: (current: HomeViewStateV1) => HomeViewStateV1,
): Promise<HomeViewStateV1> {
    return withPersistedStateMutation(() => {
        const persisted = readPersistedState();
        const current = persisted.homeViewState ?? {
            version: 1,
            groups: [],
            activeTargetKind: null,
            activeTargetId: null,
        };
        const parsed = parseHomeViewState(update(current));
        if (!parsed) throw new Error('invalid Home view state');
        const normalized = normalizeHomeViewStateAgainstProfiles(parsed, persisted.servers, persisted.activeServerId);
        if (JSON.stringify(persisted.homeViewState) !== JSON.stringify(normalized) || !persisted.homeViewStateInitialized) {
            writePersistedState({ ...persisted, homeViewState: normalized, homeViewStateInitialized: true });
            emitHomeViewStateChanged();
        } else {
            persistCanonicalStateAfterNoop(persisted);
        }
        return normalized;
    });
}

export function subscribeHomeViewState(listener: () => void): () => void {
    homeViewStateListeners.add(listener);
    ensureWebPersistedStateObserver();
    return () => {
        homeViewStateListeners.delete(listener);
    };
}

/** One-time migration from focused account settings into device-global server state. */
export function migrateHomeViewStateFromSettings(settings: Readonly<Record<string, unknown>>): Promise<HomeViewStateV1 | null> {
    return withPersistedStateMutation(() => {
        const current = readPersistedState();
        if (current.homeViewState) {
            persistCanonicalStateAfterNoop(current);
            return current.homeViewState;
        }
        const state = normalizeHomeViewStateAgainstProfiles({
            version: 1,
            groups: normalizeStoredServerSelectionGroups(settings.serverSelectionGroups),
            activeTargetKind:
                settings.serverSelectionActiveTargetKind === 'server' || settings.serverSelectionActiveTargetKind === 'group'
                    ? settings.serverSelectionActiveTargetKind : null,
            activeTargetId:
                typeof settings.serverSelectionActiveTargetId === 'string' && settings.serverSelectionActiveTargetId.trim()
                    ? settings.serverSelectionActiveTargetId.trim() : null,
        }, current.servers, current.activeServerId);
        writePersistedState({ ...current, homeViewState: state, homeViewStateInitialized: true });
        emitHomeViewStateChanged();
        return state;
    });
}

function readTabActiveServerId(): string | null {
    if (isEmbedWindowContext()) return null;
    if (!isWebRuntime()) return null;
    try {
        const value = (globalThis as any).sessionStorage?.getItem?.(SESSION_STORAGE_ACTIVE_ID_KEY);
        const normalized = typeof value === 'string' ? value.trim() : '';
        return normalizeServerId(normalized);
    } catch {
        return null;
    }
}

function writeTabActiveServerId(id: string | null): void {
    if (isEmbedWindowContext()) return;
    if (!isWebRuntime()) return;
    try {
        const sessionStorage = (globalThis as any).sessionStorage;
        if (!sessionStorage) return;
        if (id) sessionStorage.setItem(SESSION_STORAGE_ACTIVE_ID_KEY, id);
        else sessionStorage.removeItem(SESSION_STORAGE_ACTIVE_ID_KEY);
    } catch {
        // ignore
    }
}

/** The browser's page origin, including when a static App serves a different Home. */
export function readWebBrowserPageOrigin(): URL | null {
    // A desktop webview displays its bundled App.
    if (!isWebRuntime() || isDesktopHost()) return null;
    const origin = globalThis.window?.location?.origin;
    if (!origin || origin === 'null') return null;
    try {
        const parsed = new URL(origin);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : null;
    } catch {
        return null;
    }
}

function getWebSameOriginServerUrl(): string | null {
    const parsed = readWebBrowserPageOrigin();
    if (!parsed) return null;
    try {
        const home = resolveBuildDefaultProfile().home;
        if (home?.webappUrl && new URL(home.webappUrl).origin === parsed.origin) {
            return home.url;
        }
        if (isHappierCloudAlphaWebapp(parsed.origin)) return null;
        // In stack context, the UI can be served by an Expo/Metro dev server (e.g. http://localhost:8081).
        // Do not treat the UI origin as a relay server. Only allow same-origin fallback for stack-served
        // hosts (happier-<stack>.localhost).
        if (isStackContext()) {
            const host = parsed.hostname.toLowerCase();
            const isStackServedOrigin = host.startsWith('happier-') && host.endsWith('.localhost');
            if (!isStackServedOrigin) {
                return null;
            }
        }
        return parsed.origin;
    } catch {
        return null;
    }
}

function buildActiveSnapshotFromState(
    state: Required<PersistedServerState>,
    tabId: string | null,
    policyHome: Readonly<{ url: string; locked: boolean }> | undefined,
): ActiveServerSnapshot {
    const lockedHome = policyHome?.locked ? findProfileByEquivalentUrl(state.servers, policyHome.url) : null;
    const tabProfile = lockedHome ?? findProfileByServerIdentifier(state.servers, tabId);
    const tabExplicit = Boolean(tabProfile);
    const implicitPolicyHome = policyHome && !tabProfile && !state.activeServerIdIsExplicit
        ? findProfileByEquivalentUrl(state.servers, policyHome.url) : null;
    const selectedId = tabProfile
        ? tabProfile.id
        : implicitPolicyHome?.id ?? resolvePrimaryActiveServerId(state.servers, state.activeServerId);
    const selected = selectedId ? state.servers[selectedId] : null;
    const suppliedHome = lockedHome ? null : readWebServerUrlOverrideFromLocation();
    const entryOrigin = selected ? resolveWebServerEntryOrigin(selected, suppliedHome) : null;
    if (suppliedHome && !(selected && readWebServerEntryAddress(selected, suppliedHome))) {
        // Retain the saved selection, but publish no ambient request authority
        // until the mounted Home-connect flow admits the supplied address.
        return { serverId: '', serverUrl: '', isSelectionExplicit: false, generation: activeServerGeneration };
    }
    const sameOriginUrl = getWebSameOriginServerUrl();
    // Navigating to a Home's own web UI names that Home, just as ?server= does.
    // Static Cloud/Metro and desktop bundle origins are not serving Homes.
    // This is ephemeral entry context; it does not persist another selection.
    // The web deployment can name its Home under a path on the same origin. Match that whole
    // address, so a sibling Home never inherits the selection.
    const configuredHome = readConfiguredServerUrlEnv();
    const servingHomeKeys = sameOriginUrl === null || comparableUrlKey(sameOriginUrl) !== comparableUrlKey(window.location.origin) ? []
        : [sameOriginUrl, ...(resolveHomeClientCertificateOrigin(configuredHome) === window.location.origin ? [configuredHome] : [])].map(comparableUrlKey);
    const servingHomeSelected = servingHomeKeys.includes(comparableUrlKey(selected?.canonicalServerUrl ?? selected?.serverUrl ?? ''));
    const isSelectionExplicit = tabExplicit || state.activeServerIdIsExplicit === true || servingHomeSelected;

    if (selected) {
        const runtimeLease = activeRuntimeOriginLease?.target.serverId === resolveServerProfileScopeId(selected)
            && activeRuntimeOriginLease.target.generation === activeRuntimeTargetGeneration
            ? activeRuntimeOriginLease
            : null;
        const connectionDescriptor = selected.homeConnectionDescriptor && resolveHomeCarrierDescriptor(selected);
        const canonicalUrl = selected.canonicalServerUrl ?? selected.serverUrl;
        const isBareOriginOfSelectedHome = sameOriginUrl !== null && sameOriginUrl === window.location.origin
            && createRelayOriginComparableKey(sameOriginUrl) === createRelayOriginComparableKey(canonicalUrl);
        const selectedAddress = projectHomeRuntimeOrigin(selected, entryOrigin);
        const connectionAddress = selectedAddress.runtimeOrigin ?? canonicalUrl;
        const selectedHomeApplicationOrigin = connectionDescriptor
            ? resolveProfileSelectedHomeApplicationOrigin(selected, connectionDescriptor)
            : undefined;
        const provesAddress = connectionDescriptor?.endpoints.some((endpoint) => endpoint.kind === 'iroh') === true
            || reachesSavedIdentityOverPlainHttp(selected, entryOrigin);
        return {
            serverId: resolveServerProfileScopeId(selected),
            serverUrl: canonicalUrl,
            ...(connectionAddress !== canonicalUrl ? { selectedConnectionAddress: connectionAddress } : {}),
            ...(selectedHomeApplicationOrigin ? { selectedHomeApplicationOrigin } : {}),
            activeShareableServerUrl: selected.shareableServerUrl ?? null,
            activeShareableServerUrlValidatedAgainstServerUrl: selected.shareableServerUrlValidatedAgainstServerUrl ?? null,
            activeLocalRelayUrl: sameOriginUrl && !isBareOriginOfSelectedHome && comparableUrlKey(sameOriginUrl) !== comparableUrlKey(selected.serverUrl)
                ? sameOriginUrl
                : null,
            isSelectionExplicit,
            ...(implicitPolicyHome ? { isSelectionPolicyProvided: true } : {}),
            ...(connectionDescriptor
                ? { connectionDescriptorRevision: connectionDescriptor.revision, connectionEndpoints: connectionDescriptor.endpoints }
                : {}),
            // An address is only a candidate for a Home that declares Iroh, or that was saved with its
            // identity and is reached over plain HTTP: its carrier policy checks the Home there first,
            // then publishes it through the lease.
            ...(!provesAddress && (entryOrigin || !runtimeLease) ? selectedAddress : runtimeLease ? {
                ...(runtimeLease.runtimeOrigin ? { runtimeOrigin: runtimeLease.runtimeOrigin } : {}),
                carrier: runtimeLease.carrier,
            } : {}),
            generation: activeServerGeneration,
        };
    }

    return {
        serverId: selectedId || '',
        serverUrl: sameOriginUrl ?? '',
        activeShareableServerUrl: null,
        activeShareableServerUrlValidatedAgainstServerUrl: null,
        activeLocalRelayUrl: sameOriginUrl,
        isSelectionExplicit,
        generation: activeServerGeneration,
    };
}

/** Capture the focused Home basis to which a native runtime-origin lease may publish. */
export function captureActiveServerRuntimeTarget(): ActiveServerRuntimeTarget {
    return {
        serverId: getActiveServerSnapshot().serverId,
        generation: activeRuntimeTargetGeneration,
    };
}

/**
 * Publish only for the still-focused Home and make the acquiring lease the
 * clearing authority. Exactly one transport form is published: a `runtimeOrigin`
 * a request can be addressed to, or a `homeCarrier` that moves the bytes itself.
 */
export function publishActiveServerRuntimeOrigin(params: Readonly<{
    target: ActiveServerRuntimeTarget;
    leaseId: string;
    runtimeOrigin?: string;
    homeCarrier?: HomeCarrier;
    certificateEndpoint?: PreparedHomeCertificateEndpoint;
    carrier: 'https' | 'iroh';
    /** Certificate binding used by the exact HTTPS identity probe, or null for direct TLS. */
    verifiedHttpsBindingId?: string | null;
}>): boolean {
    const runtimeOrigin = String(params.runtimeOrigin ?? '').trim();
    const homeCarrier = params.homeCarrier ?? null;
    const certificateEndpoint = params.certificateEndpoint ?? null;
    const leaseId = params.leaseId.trim();
    const current = captureActiveServerRuntimeTarget();
    // A semantic carrier is Iroh-only: HTTPS is addressable by definition, and a
    // publication naming both forms would leave two transports for one Home.
    const publishesExactlyOneTransport = runtimeOrigin.length > 0 !== (homeCarrier !== null);
    if (
        !publishesExactlyOneTransport
        || (homeCarrier !== null && params.carrier !== 'iroh')
        || (certificateEndpoint !== null && (params.carrier !== 'https'
            || certificateEndpoint.origin !== resolveHomeClientCertificateOrigin(runtimeOrigin)
            || certificateEndpoint.endpoint.leaseId !== leaseId))
        || !leaseId
        || current.serverId !== params.target.serverId
        || current.generation !== params.target.generation
    ) {
        return false;
    }
    const verifiedHttpsBindingId = params.carrier === 'https' ? params.verifiedHttpsBindingId : undefined;
    const previous = readCurrentRuntimeOriginLease();
    if (previous?.leaseId === leaseId && previous.runtimeOrigin === (runtimeOrigin || null)
        && previous.carrier === params.carrier && previous.homeCarrier === homeCarrier
        && previous.certificateEndpoint === certificateEndpoint && previous.verifiedHttpsBindingId === verifiedHttpsBindingId) return true;
    activeRuntimeOriginLease = {
        target: params.target,
        leaseId,
        runtimeOrigin: runtimeOrigin || null,
        homeCarrier,
        certificateEndpoint,
        carrier: params.carrier,
        ...(verifiedHttpsBindingId !== undefined ? { verifiedHttpsBindingId } : {}),
    };
    activeServerSnapshotCache = null;
    const snapshot = getActiveServerSnapshot();
    publishActiveServerSnapshot(snapshot);
    notifyIndependentListeners(runtimeOriginListeners, [snapshot], 'runtime_origin_changed');
    return true;
}

/** Clear only the runtime origin still owned by this focused-Home lease. */
export function releaseActiveServerRuntimeOrigin(params: Readonly<{
    target: ActiveServerRuntimeTarget;
    leaseId: string;
}>): boolean {
    const owner = activeRuntimeOriginLease;
    if (
        !owner
        || owner.leaseId !== params.leaseId
        || owner.target.serverId !== params.target.serverId
        || owner.target.generation !== params.target.generation
    ) {
        return false;
    }
    activeRuntimeOriginLease = null;
    activeServerSnapshotCache = null;
    const snapshot = getActiveServerSnapshot();
    publishActiveServerSnapshot(snapshot);
    notifyIndependentListeners(runtimeOriginListeners, [snapshot], 'runtime_origin_changed');
    return true;
}

/**
 * The semantic carrier owned by the current focused-Home publication, if any.
 * It is read alongside the snapshot rather than embedded in it: the snapshot is
 * a compared, cached, logged value, and a carrier is a live handle.
 */
function readCurrentRuntimeOriginLease(): ActiveRuntimeOriginLease | null {
    const lease = activeRuntimeOriginLease;
    if (!lease) return null;
    const current = captureActiveServerRuntimeTarget();
    return current.serverId === lease.target.serverId && current.generation === lease.target.generation
        ? lease
        : null;
}

export function getActiveServerHomeCarrier(): HomeCarrier | null {
    return readCurrentRuntimeOriginLease()?.homeCarrier ?? null;
}

export function getActiveServerCertificateEndpoint(): PreparedHomeCertificateEndpoint | null {
    return readCurrentRuntimeOriginLease()?.certificateEndpoint ?? null;
}

/** How requests reach the focused Home now: its address, carrier and certificate from one publication. */
export function readActiveServerTransportFields(): HomeTransportFields {
    const lease = readCurrentRuntimeOriginLease();
    return homeTransportFields({
        runtimeOrigin: getActiveServerSnapshot().runtimeOrigin,
        homeCarrier: lease?.homeCarrier,
        certificateEndpoint: lease?.certificateEndpoint,
    });
}

/**
 * The transport the connection owner has published for the focused Home, only when
 * the target is exactly that Home: the same stable identity and canonical URL. The
 * owner keeps custody of any `homeCarrier`: a borrower must not retain it beyond
 * the request it serves, because the owner releases it on retry, switch or sign-out.
 */
export function readActiveHomeTransport(target: Readonly<{
    serverIdentityId: string | null | undefined;
    canonicalServerUrl: string;
}>): Readonly<{
    runtimeOrigin?: string;
    carrier?: 'https' | 'iroh';
    homeCarrier: HomeCarrier | null;
    certificateEndpoint?: PreparedHomeCertificateEndpoint;
    verifiedHttpsBindingId?: string | null;
}> | null {
    const serverIdentityId = target.serverIdentityId?.trim();
    const active = getActiveServerSnapshot();
    if (!serverIdentityId || active.serverId !== serverIdentityId
        || comparableUrlKey(active.serverUrl) !== comparableUrlKey(target.canonicalServerUrl)) return null;
    const lease = readCurrentRuntimeOriginLease();
    const homeCarrier = lease?.homeCarrier ?? null;
    const certificateEndpoint = lease?.certificateEndpoint;
    const verifiedHttpsBindingId = lease?.runtimeOrigin === active.runtimeOrigin ? lease?.verifiedHttpsBindingId : undefined;
    if (!homeCarrier && !active.runtimeOrigin) return null;
    return {
        ...(active.runtimeOrigin ? { runtimeOrigin: active.runtimeOrigin } : {}),
        ...(active.carrier ? { carrier: active.carrier } : {}),
        ...(verifiedHttpsBindingId !== undefined ? { verifiedHttpsBindingId } : {}),
        ...(certificateEndpoint ? { certificateEndpoint } : {}),
        homeCarrier,
    };
}

export function subscribeActiveServerRuntimeOrigin(listener: (snapshot: ActiveServerSnapshot) => void): () => void {
    runtimeOriginListeners.add(listener);
    return () => runtimeOriginListeners.delete(listener);
}

function getStableActiveServerSnapshot(next: ActiveServerSnapshot): ActiveServerSnapshot {
    const cached = activeServerSnapshotCache;
    if (
        cached
        && cached.serverId === next.serverId
        && cached.serverUrl === next.serverUrl
        && cached.selectedConnectionAddress === next.selectedConnectionAddress
        && cached.selectedHomeApplicationOrigin === next.selectedHomeApplicationOrigin
        && (cached.activeShareableServerUrl ?? null) === (next.activeShareableServerUrl ?? null)
        && (cached.activeShareableServerUrlValidatedAgainstServerUrl ?? null) === (next.activeShareableServerUrlValidatedAgainstServerUrl ?? null)
        && (cached.activeLocalRelayUrl ?? null) === (next.activeLocalRelayUrl ?? null)
        && (cached.runtimeOrigin ?? null) === (next.runtimeOrigin ?? null)
        && (cached.carrier ?? null) === (next.carrier ?? null)
        && (cached.connectionDescriptorRevision ?? null) === (next.connectionDescriptorRevision ?? null)
        && (cached.isSelectionExplicit ?? null) === (next.isSelectionExplicit ?? null)
        && cached.isSelectionPolicyProvided === next.isSelectionPolicyProvided
        && cached.generation === next.generation
    ) {
        return cached;
    }
    activeServerSnapshotCache = next;
    return next;
}

/**
 * A first descriptor may change the signed audience while the selected Home keeps
 * the exact address that supplied it. Holders of that Home can follow this publication.
 */
export function captureAcceptedHomeDescriptorSuccessor(
    previous: ActiveServerSnapshot,
    reachedAddress = previous.runtimeOrigin ?? previous.selectedConnectionAddress ?? previous.serverUrl,
): (current: ActiveServerSnapshot) => boolean {
    const revision = getServerProfileById(previous.serverId)?.homeConnectionDescriptor?.revision;
    return current => current.serverId === previous.serverId
        && (current.serverUrl === previous.serverUrl
            || (revision === undefined && current.selectedConnectionAddress === reachedAddress))
        && current.generation === previous.generation + 1
        && (getServerProfileById(current.serverId)?.homeConnectionDescriptor?.revision ?? 0) > (revision ?? 0);
}

function publishActiveServerSnapshot(...args: [snapshot: ActiveServerSnapshot, change?: ActiveServerChange]): void {
    lastPublishedActiveServerSnapshot = args[0];
    notifyIndependentListeners(activeServerListeners, args, 'active_server_changed');
}

function emitActiveServerChanged(
    previous: ActiveServerSnapshot | null,
    options: Readonly<{ force?: boolean; fromOtherTab?: boolean }> = {},
): void {
    let next = getActiveServerSnapshot();
    const revisionChanged = previous !== null
        && (previous.connectionDescriptorRevision ?? null) !== (next.connectionDescriptorRevision ?? null);
    // A newer revision that reaches the Home the same way is no other target. Applying it again would close open work.
    // A verified transport at the canonical loopback address does not use the advertised application endpoint.
    const usesCanonicalLoopback = previous?.carrier === 'https' && previous.runtimeOrigin === previous.serverUrl
        && previous.serverUrl === next.serverUrl && isHttpHomeApplicationUrl(previous.serverUrl) && isLoopbackServerUrl(previous.serverUrl);
    const waysToReach = (endpoints: HomeConnectionDescriptorV1['endpoints']) => endpoints
        .filter(endpoint => !usesCanonicalLoopback || endpoint.kind !== 'https')
        // Direct Iroh hints only matter when the current carrier uses Iroh.
        .map(endpoint => previous?.carrier === 'https' && endpoint.kind === 'iroh'
            ? { ...endpoint, directAddresses: undefined } : endpoint);
    const endpointsChanged = revisionChanged && !(previous.connectionEndpoints && next.connectionEndpoints
        && sameStrictJsonValue(waysToReach(previous.connectionEndpoints), waysToReach(next.connectionEndpoints), { omitUndefinedObjectMembers: true }));
    const targetChanged = Boolean(
        previous
        && (
            previous.serverId !== next.serverId
            || previous.serverUrl !== next.serverUrl
            || previous.selectedConnectionAddress !== next.selectedConnectionAddress
            || previous.selectedHomeApplicationOrigin !== next.selectedHomeApplicationOrigin
            || endpointsChanged
        )
    );
    const invalidateRuntimeOrigin = targetChanged;
    // A runtime origin belongs to one focused Home generation. Never carry an ephemeral
    // loopback listener across an active-profile/descriptor change; the native
    // lease is reacquired and publishes against the next authoritative generation.
    if (invalidateRuntimeOrigin) {
        activeRuntimeTargetGeneration += 1;
        activeRuntimeOriginLease = null;
        activeServerSnapshotCache = null;
        next = getActiveServerSnapshot();
    }
    const materiallyChanged = !previous
        || previous.serverId !== next.serverId
        || previous.serverUrl !== next.serverUrl
        || (previous.activeShareableServerUrl ?? null) !== (next.activeShareableServerUrl ?? null)
        || (previous.activeShareableServerUrlValidatedAgainstServerUrl ?? null) !== (next.activeShareableServerUrlValidatedAgainstServerUrl ?? null)
        || (previous.activeLocalRelayUrl ?? null) !== (next.activeLocalRelayUrl ?? null)
        || (previous.isSelectionExplicit ?? null) !== (next.isSelectionExplicit ?? null)
        || previous.isSelectionPolicyProvided !== next.isSelectionPolicyProvided
        || invalidateRuntimeOrigin;
    if (!materiallyChanged && !options.force) {
        if (revisionChanged) publishActiveServerSnapshot(next);
        return;
    }
    activeServerGeneration += 1;
    const emitted: ActiveServerSnapshot = getStableActiveServerSnapshot({ ...next, generation: activeServerGeneration });
    const followsOtherTab = options.fromOtherTab === true && previous !== null
        && !areServerProfileIdentifiersEquivalent(previous.serverId, emitted.serverId);
    publishActiveServerSnapshot(emitted, { followsOtherTab });
}

export function listServerProfiles(): ServerProfile[] {
    return Object.values(readPersistedState().servers);
}

export type SavedServerProfileUrlResolution =
    | Readonly<{ kind: 'resolved'; profile: ServerProfile }>
    | Readonly<{ kind: 'missing' | 'ambiguous' }>;

function serverProfileMatchesUrlKey(profile: Pick<ServerProfile, 'serverUrl'> & Partial<ServerProfile>, targetKey: string, includeCanonicalServerUrl: boolean): boolean {
    return comparableUrlKey(profile.serverUrl) === targetKey
        || (includeCanonicalServerUrl && comparableUrlKey(profile.canonicalServerUrl ?? '') === targetKey)
        || comparableUrlKey(readHomeAddressSelection(profile)?.enteredUrl ?? '') === targetKey;
}

/** URL-only intents may select a saved Home only when that address names exactly one profile. */
export function resolveSavedServerProfileByUrl(
    serverUrl: string,
    options: Readonly<{ includeCanonicalServerUrl?: boolean; includeAnnouncedEndpoints?: boolean }> = {},
): SavedServerProfileUrlResolution {
    const targetKey = comparableUrlKey(serverUrl);
    if (!targetKey) return { kind: 'missing' };
    const matches = listServerProfiles().filter((profile) => (
        serverProfileMatchesUrlKey(profile, targetKey, options.includeCanonicalServerUrl === true)
        || (options.includeAnnouncedEndpoints && profile.homeConnectionDescriptor?.endpoints.some(
            (endpoint) => endpoint.kind === 'https' && comparableUrlKey(endpoint.url) === targetKey,
        ))
    ));
    if (matches.length === 0) return { kind: 'missing' };
    if (matches.length > 1) return { kind: 'ambiguous' };
    return { kind: 'resolved', profile: matches[0]! };
}

export function resolveUniqueServerProfileByUrl(
    serverUrl: string,
    options: Readonly<{ includeCanonicalServerUrl?: boolean }> = {},
): ServerProfile | null {
    const resolution = resolveSavedServerProfileByUrl(serverUrl, options);
    return resolution.kind === 'resolved' ? resolution.profile : null;
}

type SavedHomeConnectionTarget = Readonly<{
    canonicalServerUrl: string;
    serverIdentityId?: string | null;
}>;

function resolveSavedHomeConnectionProfile(target: SavedHomeConnectionTarget): ServerProfile | null {
    const isTarget = (profile: ServerProfile) => (profile.canonicalServerUrl ?? profile.serverUrl) === target.canonicalServerUrl;
    if (target.serverIdentityId) {
        const profile = getServerProfileById(target.serverIdentityId);
        return profile && isTarget(profile) ? profile : null;
    }
    // Another Home that is only reached at this address does not make its own Home ambiguous:
    // losing the Home here would also lose the identity its address is checked against.
    const matches = listServerProfiles().filter(isTarget);
    return matches.length === 1 ? matches[0]! : null;
}

/** The carrier policy consumes the profile owner's one selected-address reader. */
export function getSavedHomeConnectionAddress(target: SavedHomeConnectionTarget, fallbackAddress = target.canonicalServerUrl): string {
    const profile = resolveSavedHomeConnectionProfile(target);
    return profile ? resolveSavedProfileConnectionAddress(profile) : fallbackAddress;
}

export function resolveSavedProfileConnectionAddress(profile: ServerProfile): string {
    return readChosenHomeRuntimeOrigin(profile) ?? resolveLinkedHomeApplicationOrigin(profile)
        ?? resolveHomeConnectionAddress(profile);
}

/** The address the web app was opened with for this Home, whether or not the Home is reached there. */
function readWebServerEntryAddress(
    profile: Pick<ServerProfile, 'id' | 'serverUrl'> & Partial<ServerProfile>,
    supplied = readWebServerUrlOverrideFromLocation(),
): string | null {
    const entryAddress = supplied?.serverUrl
        ?? (admittedWebServerEntry?.profileId === profile.id ? admittedWebServerEntry.serverUrl : null);
    if (!entryAddress) return null;
    const key = comparableUrlKey(entryAddress);
    const matchesProfile = serverProfileMatchesUrlKey(profile, key, true);
    if (supplied) {
        if (!matchesProfile) return null;
        // A canonical-only match cannot take the entry from a Home saved at the supplied address.
        if (!serverProfileMatchesUrlKey(profile, key, false)
            && resolveSavedServerProfileByUrl(entryAddress).kind !== 'missing') return null;
    }
    // An admitted link follows the saved choice. Without one, the address must
    // still name this Home after its profile changes.
    const choice = readHomeAddressSelection(profile);
    if (choice) return choice.useCanonical ? choice.canonicalServerUrl : choice.enteredUrl;
    return matchesProfile ? entryAddress : null;
}

function resolveWebServerEntryOrigin(
    profile: Pick<ServerProfile, 'id' | 'serverUrl'> & Partial<ServerProfile>,
    supplied = readWebServerUrlOverrideFromLocation(),
): string | null {
    const entry = readWebServerEntryAddress(profile, supplied);
    // The address a link claims names its Home; it is no choice to be reached there.
    return entry && readUnconfirmedLink(profile)
        && [profile.serverUrl, profile.canonicalServerUrl ?? ''].some((claimed) => comparableUrlKey(claimed) === comparableUrlKey(entry))
        ? null : entry;
}

function projectHomeRuntimeOrigin(
    profile: ServerProfile,
    entryOrigin = resolveWebServerEntryOrigin(profile),
): Readonly<{ runtimeOrigin?: string; carrier?: 'https' }> {
    const runtimeOrigin = entryOrigin ?? resolveHomeConnectionAddress(profile);
    return entryOrigin || runtimeOrigin !== (profile.canonicalServerUrl ?? profile.serverUrl)
        ? { runtimeOrigin, carrier: 'https' } : {};
}

function resolveLinkedHomeApplicationOrigin(profile: ServerProfile): string | undefined {
    if (!profile.homeConnectionDescriptor || readHomeAddressSelection(profile)
        || (profile.source !== 'qr' && profile.source !== 'url' && profile.source !== 'account-directory')) return undefined;
    const origin = resolveDescriptorApplicationOrigin(profile.homeConnectionDescriptor);
    return origin && isHomeApplicationTransportDowngrade(origin, profile.serverUrl) ? origin : undefined;
}

function readAnnouncedHomeAddress(profile: ServerProfile): string | null {
    return profile.homeConnectionDescriptor ? resolveHomeRequestOrigin(profile.homeConnectionDescriptor) : null;
}

function followsDeclaredHomeAddress(profile: ServerProfile, address: string, declaredOrigin: string | null): boolean {
    return address === declaredOrigin && isHomeApplicationTransportDowngrade(address, profile.serverUrl);
}

export function isKeptHomeAddress(profile: ServerProfile, address: string | undefined): boolean {
    const selection = readHomeAddressSelection(profile);
    if (selection?.useCanonical !== false || selection.enteredUrl !== address) return false;
    return selection.selectedBy
        ? selection.selectedBy === 'person'
        : !followsDeclaredHomeAddress(profile, selection.enteredUrl, readAnnouncedHomeAddress(profile));
}

function readChosenHomeRuntimeOrigin(profile: ServerProfile): string | undefined {
    return projectHomeRuntimeOrigin(profile).runtimeOrigin
        ?? (readHomeAddressSelection(profile) ? resolveHomeConnectionAddress(profile) : undefined);
}

/** The saved application route that takes precedence over descriptor carrier selection. */
export function resolveSelectedHomeApplicationOrigin(
    descriptor: HomeConnectionDescriptorV1,
    selected: Readonly<{ chosenRuntimeOrigin?: string; runtimeOriginWasKept?: boolean }> | null,
): string | undefined {
    const origin = selected?.chosenRuntimeOrigin;
    if (origin && (selected?.runtimeOriginWasKept || resolveHomeCarrierPreferredTransport(descriptor) !== 'iroh'
        || origin !== resolveDescriptorApplicationOrigin(descriptor) || new URL(origin).protocol === 'http:')) {
        return origin;
    }
}

export function resolveProfileSelectedHomeApplicationOrigin(
    profile: ServerProfile,
    descriptor = resolveHomeCarrierDescriptor(profile),
): string | undefined {
    if (!descriptor) return;
    const chosenRuntimeOrigin = readChosenHomeRuntimeOrigin(profile);
    return resolveSelectedHomeApplicationOrigin(descriptor, {
        chosenRuntimeOrigin, runtimeOriginWasKept: isKeptHomeAddress(profile, chosenRuntimeOrigin),
    });
}

/** Secondary targets consume the saved descriptor or the focused snapshot's URL-only projection. */
export function getSavedHomeConnectionSnapshot(target: SavedHomeConnectionTarget): Readonly<{
    homeConnectionDescriptor?: HomeConnectionDescriptorV1;
    runtimeOrigin?: string;
    chosenRuntimeOrigin?: string;
    runtimeOriginWasKept?: true;
    personalHomeBootstrapCompleted?: true;
}> | null {
    const profile = resolveSavedHomeConnectionProfile(target);
    if (!profile) return null;
    const homeConnectionDescriptor = resolveHomeCarrierDescriptor(profile);
    const chosenRuntimeOrigin = readChosenHomeRuntimeOrigin(profile);
    const runtimeOrigin = chosenRuntimeOrigin ?? resolveLinkedHomeApplicationOrigin(profile);
    return {
        ...(homeConnectionDescriptor ? { homeConnectionDescriptor } : {}),
        ...(runtimeOrigin ? { runtimeOrigin } : {}),
        ...(chosenRuntimeOrigin ? { chosenRuntimeOrigin } : {}),
        ...(isKeptHomeAddress(profile, chosenRuntimeOrigin) ? { runtimeOriginWasKept: true as const } : {}),
        ...(isServerProfilePersonalHomeBootstrapCompleted(profile) && profile.serverIdentityId === target.serverIdentityId
            ? { personalHomeBootstrapCompleted: true as const }
            : {}),
    };
}

export function getServerProfilesGeneration(): number {
    return serverProfilesGeneration;
}

export function subscribeServerProfiles(listener: (generation: number) => void): () => void {
    serverProfilesListeners.add(listener);
    ensureWebPersistedStateObserver();
    return () => {
        serverProfilesListeners.delete(listener);
    };
}

const accountServiceEndpointListeners = new Set<(endpoint: AccountServiceEndpointV1 | null) => void>();

/**
 * Owner-defined selected sign-in service used until the user explicitly selects another one.
 * Frozen and shared so `resolveSelectedAccountServiceEndpoint()` stays referentially stable for
 * `useSyncExternalStore` consumers.
 */
export const DEFAULT_ACCOUNT_SERVICE_ENDPOINT: AccountServiceEndpointV1 = Object.freeze({
    url: resolveBuildDefaultProfile().accountService?.url ?? '',
    source: 'default',
});

export function getAccountServiceEndpointSnapshot(): AccountServiceEndpointV1 | null {
    return readPersistedState().accountServiceEndpoint ?? null;
}

/**
 * The selected sign-in service, which exists before any Home profile or focused Home. This is a
 * pure selection read: it never creates a `ServerProfile`, group member, or Home runtime.
 */
export function resolveSelectedAccountServiceEndpoint(): AccountServiceEndpointV1 {
    const organizationPolicy = readOrganizationPolicy();
    const policyEndpoint = organizationPolicy.status === 'loaded' ? organizationPolicy.policy.accountService : undefined;
    const selected = getAccountServiceEndpointSnapshot();
    if (policyEndpoint && (policyEndpoint.locked || !selected || selected.source === 'default')) {
        if (organizationAccountServiceEndpoint?.url !== policyEndpoint.url) {
            organizationAccountServiceEndpoint = Object.freeze({ url: policyEndpoint.url, source: 'default' });
        }
        return organizationAccountServiceEndpoint;
    }
    return selected ?? DEFAULT_ACCOUNT_SERVICE_ENDPOINT;
}

let organizationAccountServiceEndpoint: AccountServiceEndpointV1 | null = null;

export function subscribeAccountServiceEndpoint(listener: (endpoint: AccountServiceEndpointV1 | null) => void): () => void {
    accountServiceEndpointListeners.add(listener);
    ensureWebPersistedStateObserver();
    return () => accountServiceEndpointListeners.delete(listener);
}

export function setAccountServiceEndpoint(endpoint: AccountServiceEndpointV1): Promise<'managed' | 'saved'> {
    return prepareAccountServiceEndpointSelection(endpoint)();
}

// Check the endpoint before credential custody changes. Publish the selection only when the caller commits it.
export function prepareAccountServiceEndpointSelection(
    endpoint: AccountServiceEndpointV1,
): () => Promise<'managed' | 'saved'> {
    const policy = readOrganizationPolicy();
    assertOrganizationPolicyEndpointAllowed(policy, 'accountService', endpoint.url);
    const parsed = parseAccountServiceEndpoint(endpoint);
    if (!parsed) throw new Error('Invalid Account Service endpoint');
    // The policy already selects this service. Keep the underlying preference for policy removal.
    if (getOrganizationPolicyLock(policy, 'accountService')) return () => Promise.resolve('managed');
    return () => withPersistedStateMutation(() => {
        const state = readPersistedState();
        writePersistedState({ ...state, accountServiceEndpoint: parsed });
        notifyIndependentListeners(accountServiceEndpointListeners, [parsed], 'account_service_endpoint_changed');
        return 'saved' as const;
    });
}

/**
 * Plain HTTP has no certificate to trust, so a Home saved with its public identity and reached
 * that way is compared with that identity before the sign-in leaves. It catches a different Home,
 * not an impostor. A Home saved without an identity (older profiles) keeps its address as before.
 */
function reachesSavedIdentityOverPlainHttp(profile: ServerProfile, entryOrigin = resolveWebServerEntryOrigin(profile)): boolean {
    if (!profile.serverIdentityId) return false;
    try {
        return new URL(entryOrigin ?? resolveHomeConnectionAddress(profile)).protocol === 'http:';
    } catch {
        return false;
    }
}

/**
 * What this Home's carrier is selected with: its saved descriptor, reduced to the address the person chose over a
 * link's, or, for a Home saved with only
 * its identity and reached over plain HTTP, that identity and address. Null: the saved address is
 * used as it is.
 */
export function resolveHomeCarrierDescriptor(profile: ServerProfile): HomeConnectionDescriptorV1 | null {
    if (profile.homeConnectionDescriptor) {
        // The person's own address replaces the ways a link named. The Account directory's ways stay.
        return profile.descriptorProvenance === 'advisory-only' && profile.source !== 'account-directory' && !resolveLinkOnlyHomeDescriptor(profile)
            ? { ...profile.homeConnectionDescriptor, endpoints: [{ kind: 'https', url: resolveWebServerEntryOrigin(profile) ?? resolveHomeConnectionAddress(profile) }] }
            : profile.homeConnectionDescriptor;
    }
    if (!profile.serverIdentityId || !reachesSavedIdentityOverPlainHttp(profile)) return null;
    const canonicalServerUrl = profile.canonicalServerUrl ?? profile.serverUrl;
    return { v: 1, homeServerIdentityId: profile.serverIdentityId, canonicalServerUrl, revision: 1,
        endpoints: [{ kind: 'https', url: canonicalServerUrl }] };
}

/**
 * Returns the exact server-published outer descriptor retained by the profile owner.
 * Shareable QR/link producers must not synthesize endpoint membership or revisions from
 * profile scalars: absence means the server has not published an exact shareable descriptor.
 */
export function buildHomeConnectionDescriptorForProfile(profile: ServerProfile): HomeConnectionDescriptorV1 | null {
    if (profile.descriptorProvenance === 'advisory-only') return null;
    const parsed = StoredHomeConnectionDescriptorV1Schema.safeParse(profile.homeConnectionDescriptor);
    return parsed.success ? parsed.data : null;
}

/** Project sign-in and certificate destinations from the saved Home's chosen address. */
export function resolveSavedHomeAuthenticationAddresses(
    profile: ServerProfile,
    currentObservation?: (endpointUrl: string) => HomeConnectionDescriptorV1 | undefined,
): Readonly<{
    endpointUrl: string;
    certificateTarget: HomeCertificateTarget;
    certificateTargetFromObservation?: true;
}> {
    const endpointUrl = resolveSavedProfileConnectionAddress(profile);
    const selection = readHomeAddressSelection(profile);
    const savedDescriptor = buildHomeConnectionDescriptorForProfile(profile);
    const observed = currentObservation?.(endpointUrl);
    const useObservation = observed !== undefined && observed.homeServerIdentityId === profile.serverIdentityId
        && comparableUrlKey(observed.canonicalServerUrl) === comparableUrlKey(profile.canonicalServerUrl ?? profile.serverUrl)
        && (!savedDescriptor || observed.revision > savedDescriptor.revision);
    const descriptor = useObservation ? observed : savedDescriptor;
    const advisoryOnly = profile.descriptorProvenance === 'advisory-only' && !useObservation;
    const keptEnteredAddress = selection?.enteredUrl === endpointUrl
        && (!selection.useCanonical || selection.canonicalServerUrl === endpointUrl);
    const declaredCertificateTarget = descriptor ? resolveHomeCertificateTarget({ descriptor }) : null;
    const applicationUrlWasKept = isKeptHomeAddress(profile, endpointUrl);
    const useKeptHttps = keptEnteredAddress && resolveHomeClientCertificateOrigin(endpointUrl) !== null
        && (advisoryOnly || (endpointUrl !== selection.canonicalServerUrl
            && (!descriptor || declaredCertificateTarget?.status !== 'ready'
                || (normalizeUrl(declaredCertificateTarget.applicationUrl) === normalizeUrl(descriptor.canonicalServerUrl)
                    && resolveHomeCarrierPreferredTransport(descriptor) === 'https'
                    && (!applicationUrlWasKept || descriptor.endpoints.length > 1)))));
    return {
        endpointUrl,
        ...(useObservation && !useKeptHttps ? { certificateTargetFromObservation: true as const } : {}),
        certificateTarget: resolveHomeCertificateTarget({
            applicationUrl: advisoryOnly && !useKeptHttps ? null : endpointUrl,
            descriptor: useKeptHttps ? null : descriptor,
            applicationUrlWasKept,
        }),
    };
}

/** The saved descriptor’s approved certificate gateway, if distinct from the chosen connection origin. */
export function resolveAdditionalSavedHomeCertificateAddress(profile: ServerProfile): string | null {
    const descriptor = buildHomeConnectionDescriptorForProfile(profile);
    if (!descriptor || descriptor.homeServerIdentityId !== profile.serverIdentityId) return null;
    const target = resolveHomeCertificateTarget({ descriptor });
    if (target.status !== 'ready') return null;
    const selected = resolveHomeClientCertificateOrigin(resolveHomeConnectionAddress(profile));
    return resolveHomeClientCertificateOrigin(target.applicationUrl) === selected ? null : target.applicationUrl;
}

/** Origins still associated with a saved Home, even if a different address is in use. */
export function resolveRetainedHomeCertificateAddresses(profile: ServerProfile): readonly string[] {
    const addresses = resolveRetainedHomeAddresses(profile);
    const gateway = resolveAdditionalSavedHomeCertificateAddress(profile);
    return gateway ? [...addresses, gateway] : addresses;
}

/** The link of a Home known only from it, unless the person chose the address to use. Read from the profile alone. */
function readUnconfirmedLink(profile: Pick<ServerProfile, 'id' | 'serverUrl'> & Partial<ServerProfile>): HomeConnectionDescriptorV1 | null {
    const link = profile.descriptorProvenance === 'advisory-only' ? profile.homeConnectionDescriptor : undefined;
    const address = resolveHomeConnectionAddress(profile);
    if (!link || address !== (profile.canonicalServerUrl ?? profile.serverUrl)) return null;
    if (!readHomeAddressSelection(profile)) return link;
    // The existing address selection records the person's consent for HTTP.
    if (isHttpHomeApplicationUrl(address)) return null;
    // Opening an HTTPS link saves the exact address that answered.
    const linked = link.endpoints.find((endpoint) => endpoint.kind === 'https');
    return profile.source === 'url' && linked && comparableUrlKey(linked.url) === comparableUrlKey(address) ? link : null;
}

/**
 * What the link says about a Home known only from it: such a Home is reached, and shown, where the link leads. Null for
 * a Home that confirmed its own address, and once the person chose the address to use.
 */
export function resolveLinkOnlyHomeDescriptor(profile: Pick<ServerProfile, 'id' | 'serverUrl'> & Partial<ServerProfile>): HomeConnectionDescriptorV1 | null {
    return resolveWebServerEntryOrigin(profile) ? null : readUnconfirmedLink(profile);
}

/**
 * Explicit descriptor provenance states at this canonical profile owner. Callers must
 * declare authority here rather than inferring it from descriptor revision or source name.
 */
export type HomeProfileDescriptorAuthority =
    | 'advisory'
    | 'current_connection_observation';

type HomeProfileAdoptionParams = Readonly<{
    descriptor: HomeConnectionDescriptorV1 | LegacyManualHomeDescriptor;
    source: ServerProfileSource;
    preserveUserLabel?: boolean;
    preserveProfileSource?: boolean;
    descriptorAuthority?: HomeProfileDescriptorAuthority;
    suggestedName?: string;
    addressSelection?: HomeAddressSelection;
    reachedApplicationOrigin?: string;
}>;

export type HomeProfileAdoptionPreflight = Readonly<{
    canonicalServerUrl: string;
    serverIdentityId: string | null;
    /**
     * Advisory discovery may authenticate a signed-out, already-established Home,
     * but it must not replace an established credential. An unknown/advisory-only
     * Home first requires a current identity-bound observation.
     */
    credentialWrite: 'required' | 'preserveExisting' | 'requiresCurrentObservation';
}>;

export type HomeConnectionDescriptorReconciliationResult =
    | Readonly<{ kind: 'applied' | 'unchanged' | 'stale'; profile: ServerProfile }>
    | Readonly<{
        kind: 'conflict';
        code: 'invalid_descriptor' | 'identity_mismatch' | 'profile_missing' | 'equal_revision_conflict';
        profile: ServerProfile | null;
    }>;

export type HomeProfileAdoptionConflictCode = 'equal_revision_conflict' | 'address_selection_mismatch' | 'identity_mismatch';

export class HomeProfileAdoptionConflictError extends Error {
    readonly code: HomeProfileAdoptionConflictCode;

    constructor(code: HomeProfileAdoptionConflictCode, readonly home?: string) {
        super(code === 'identity_mismatch' ? 'Home identity conflicts with URL' : 'Home profile adoption conflicts with the persisted Home');
        this.name = 'HomeProfileAdoptionConflictError';
        this.code = code;
    }
}

function descriptorSnapshotMatchesProfile(
    descriptor: HomeConnectionDescriptorV1,
    profile: ServerProfile,
): boolean {
    return profile.homeConnectionDescriptor !== undefined
        && JSON.stringify(descriptor) === JSON.stringify(profile.homeConnectionDescriptor);
}

type DescriptorRevisionAdjudication =
    | 'apply'
    | 'unchanged'
    | 'stale'
    | 'equal_revision_conflict';

function adjudicateDescriptorRevision(
    descriptor: HomeConnectionDescriptorV1,
    profile: ServerProfile,
): DescriptorRevisionAdjudication {
    const currentRevision = profile.homeConnectionDescriptor?.revision;
    if (currentRevision === undefined || descriptor.revision > currentRevision) return 'apply';
    if (descriptor.revision < currentRevision) return 'stale';
    return descriptorSnapshotMatchesProfile(descriptor, profile)
        ? 'unchanged'
        : 'equal_revision_conflict';
}

const resolveHomeRequestOrigin = (descriptor: HomeConnectionDescriptorV1): string =>
    resolveDescriptorApplicationOrigin(descriptor) ?? descriptor.canonicalServerUrl;

export const getServerProfileConnectionChoice = (profile: ServerProfile): string =>
    JSON.stringify([profile.createdAt, profile.serverUrl, profile.canonicalServerUrl, profile.serverIdentityId,
        profile.descriptorProvenance, profile.homeConnectionDescriptor, profile.addressSelection]);

type HomeConnectionDescriptorObservation = Readonly<{
    serverUrl: string;
    observedServerIdentityId: string;
    descriptor: HomeConnectionDescriptorV1;
    observation?: 'exact' | 'public';
    /** Read over the direct connection, which depends on none of the Home's addresses. */
    reachedDirectly?: boolean;
}>;

/**
 * Reconciles the exact descriptor published by a Home after the ordinary
 * feature probe has established that Home's server identity. Profile storage,
 * focus, grouping, labels, and runtime invalidation remain owned here; callers
 * only supply the observed identity and snapshot.
 */
function reconcileServerProfileHomeConnectionDescriptorUnlocked(
    params: HomeConnectionDescriptorObservation,
    askAnnouncedAddress?: (runtimeOrigin: string, profile: ServerProfile) => void,
): HomeConnectionDescriptorReconciliationResult {
    const parsed = HomeConnectionDescriptorV1Schema.safeParse(params.descriptor);
    const observedIdentity = normalizeServerIdentityId(params.observedServerIdentityId);
    const state = readPersistedState();
    const profile = findProfileByEquivalentUrl(state.servers, normalizeUrl(params.serverUrl), observedIdentity)
        ?? (observedIdentity ? findProfileByServerIdentifier(state.servers, observedIdentity) : null);
    if (!parsed.success) {
        return { kind: 'conflict', code: 'invalid_descriptor', profile };
    }
    const descriptor = parsed.data;
    if (!observedIdentity || descriptor.homeServerIdentityId !== observedIdentity) {
        return { kind: 'conflict', code: 'identity_mismatch', profile };
    }
    if (!profile) {
        return { kind: 'conflict', code: 'profile_missing', profile: null };
    }
    if (profile.serverIdentityId !== observedIdentity) {
        return { kind: 'conflict', code: 'identity_mismatch', profile };
    }
    if (profile.homeConnectionDescriptor && isHomeApplicationTransportDowngrade(
        profile.homeConnectionDescriptor.canonicalServerUrl, descriptor.canonicalServerUrl,
    )) {
        return { kind: 'unchanged', profile };
    }
    if (params.observation === 'public') {
        // Public features are first-contact verification only. A redacted public
        // projection can never establish or replace an exact outer generation.
        return descriptor.revision < (profile.homeConnectionDescriptor?.revision ?? 0)
            ? { kind: 'stale', profile }
            : { kind: 'unchanged', profile };
    }

    // Observation authority establishes an advisory-only placeholder wholesale; the
    // Directory-authored revision can never make the Home's own descriptor stale.
    if (profile.descriptorProvenance !== 'advisory-only') {
        const adjudication = adjudicateDescriptorRevision(descriptor, profile);
        if (adjudication === 'stale') return { kind: 'stale', profile };
        if (adjudication === 'unchanged') return { kind: 'unchanged', profile };
        if (adjudication === 'equal_revision_conflict') {
            return { kind: 'conflict', code: 'equal_revision_conflict', profile };
        }
    }

    // An address the person chose stays the one in use, whatever address the Home announces.
    const selection = readHomeAddressSelection(profile);
    const retainedAddress = selection?.useCanonical === false ? selection.enteredUrl : null;
    const announcesAnotherAddress = normalizeUrl(descriptor.canonicalServerUrl) !== (profile.canonicalServerUrl ?? profile.serverUrl);
    // The Home names the address it was configured with, which need not be reachable from here. The saved one
    // works, so it stays until the announced one has answered as this Home.
    const announcedOrigin = resolveHomeRequestOrigin(descriptor);
    const previousOrigin = readAnnouncedHomeAddress(profile);
    const followsNewOrigin = retainedAddress !== null && !isKeptHomeAddress(profile, retainedAddress)
        && previousOrigin !== null && announcedOrigin !== previousOrigin && announcedOrigin !== retainedAddress
        && resolveHomeClientCertificateOrigin(retainedAddress) !== null
        && !isHomeApplicationTransportDowngrade(retainedAddress, announcedOrigin);
    if (askAnnouncedAddress && previousOrigin && (followsNewOrigin
        || (!retainedAddress && !params.reachedDirectly && (announcesAnotherAddress || announcedOrigin !== previousOrigin)))) {
        if (announcesAnotherAddress) assertOrganizationHomeSelectionAllowed(descriptor.canonicalServerUrl);
        askAnnouncedAddress(announcedOrigin, profile);
        return { kind: 'unchanged', profile };
    }

    // First authenticated discovery establishes the canonical audience; it does
    // not replace the address this device already admitted and connected to.
    const retainEnteredAddress = profile.homeConnectionDescriptor === undefined
        && !selection
        && normalizeUrl(params.serverUrl) === profile.serverUrl
        && profile.serverUrl !== descriptor.canonicalServerUrl
        && (!isPrivateHttpHomeApplicationUrl(profile.serverUrl) || previouslyChosePrivateHttpHomeAddress(profile));
    // The Home just answered at this computer's own address, however that address was first opened.
    const answeredOnThisComputer = !profile.homeConnectionDescriptor && !selection && !params.reachedDirectly
        && !announcesAnotherAddress && normalizeUrl(params.serverUrl) === profile.serverUrl && isLoopbackServerUrl(profile.serverUrl);
    const addressInUse = followsNewOrigin ? announcedOrigin
        : retainEnteredAddress || answeredOnThisComputer ? profile.serverUrl : announcesAnotherAddress ? retainedAddress : null;
    const updated = adoptHomeProfileWithOptionsUnlocked({
        descriptor,
        source: profile.source ?? 'manual',
        preserveUserLabel: true,
        preserveProfileSource: true,
        descriptorAuthority: 'current_connection_observation',
        ...(addressInUse ? {
            addressSelection: {
                serverIdentityId: observedIdentity,
                enteredUrl: addressInUse,
                canonicalServerUrl: descriptor.canonicalServerUrl,
                useCanonical: answeredOnThisComputer,
                ...(retainEnteredAddress ? {} : {
                    selectedBy: isKeptHomeAddress(profile, addressInUse) ? 'person' : 'automatic',
                }),
            },
        } : {}),
    }, { cacheObservedDescriptor: true });
    return { kind: 'applied', profile: updated };
}

export async function reconcileServerProfileHomeConnectionDescriptor(
    params: HomeConnectionDescriptorObservation,
): Promise<HomeConnectionDescriptorReconciliationResult> {
    return await withPersistedStateMutation(() => reconcileServerProfileHomeConnectionDescriptorUnlocked(params,
        // Nobody waits for the answer: an address that never answers must not hold up the one that works.
        // When it does not answer as this Home, the next observation asks again.
        (runtimeOrigin, askedFor) => fireAndForget((async () => {
            const { verifyHomeEndpointIdentity } = await import('@/sync/api/capabilities/serverFeaturesClient');
            const answer = await verifyHomeEndpointIdentity({
                canonicalServerUrl: params.descriptor.canonicalServerUrl, runtimeOrigin,
                serverIdentityId: params.descriptor.homeServerIdentityId, force: true,
            });
            if (answer.kind !== 'verified') return;
            await withPersistedStateMutation(() => {
                // The answer can take long. What the person did with this Home meanwhile outranks the announcement.
                const current = getServerProfileById(askedFor.id);
                if (current && getServerProfileConnectionChoice(current) === getServerProfileConnectionChoice(askedFor)) {
                    reconcileServerProfileHomeConnectionDescriptorUnlocked(params);
                }
            });
        })(), { tag: 'announcedHomeAddress' })));
}

type ResolvedHomeProfileAdoption = Readonly<{
    descriptor: HomeConnectionDescriptorV1 | LegacyManualHomeDescriptor;
    canonicalServerUrl: string;
    serverIdentityId: string | null;
    state: Required<PersistedServerState>;
    existing: ServerProfile | null;
    reachedAddressSelection?: HomeAddressSelection;
    descriptorAdjudication: DescriptorRevisionAdjudication | null;
}>;

function resolveHomeProfileAdoption(
    params: HomeProfileAdoptionParams,
): ResolvedHomeProfileAdoption {
    if (
        params.descriptorAuthority !== undefined
        && params.descriptorAuthority !== 'advisory'
        && params.descriptorAuthority !== 'current_connection_observation'
    ) {
        throw new Error('Invalid Home descriptor authority');
    }
    let descriptor = params.descriptor;
    if (!descriptor || typeof descriptor !== 'object') {
        throw new Error('Invalid Home connection descriptor');
    }
    const strictDescriptor = params.source === 'qr' || params.source === 'account-directory'
        || 'endpoints' in descriptor || 'revision' in descriptor || 'v' in descriptor;
    if (strictDescriptor) {
        const parsed = HomeConnectionDescriptorV1Schema.safeParse(descriptor);
        if (!parsed.success) throw new Error('Invalid Home connection descriptor');
        descriptor = parsed.data;
    }
    const endpointUrl = 'endpoints' in descriptor
        ? descriptor.endpoints.find((endpoint) => endpoint.kind === 'https')?.url
        : undefined;
    // canonicalServerUrl is the stable auth/profile origin; serverUrl is retained
    // only as a legacy/manual alias when no canonical value is supplied.
    const url = normalizeUrl(descriptor.canonicalServerUrl ?? ('serverUrl' in descriptor ? descriptor.serverUrl : undefined) ?? endpointUrl ?? '');
    if (!url) throw new Error('Invalid Home connection URL');
    const identity = normalizeServerIdentityId(descriptor.homeServerIdentityId);
    if (strictDescriptor && (!identity || !normalizeUrl(descriptor.canonicalServerUrl ?? ''))) {
        throw new Error('Home identity is required for strict adoption');
    }
    const state = readPersistedState();
    const byIdentity = identity ? Object.values(state.servers).filter((p) => p.serverIdentityId === identity || (p.legacyServerIds ?? []).includes(identity)) : [];
    const byUrlProfiles = findProfilesByEquivalentUrl(state.servers, url).filter(
        (profile) => !isOtherIdentifiedHomeAtLoopbackUrl(url, identity, profile),
    );
    const reached = params.reachedApplicationOrigin ? normalizeUrl(params.reachedApplicationOrigin) : '';
    const reachedHttps = identity && strictDescriptor && params.descriptorAuthority !== 'advisory'
        && isHomeApplicationTransportDowngrade(reached, url) ? reached : undefined;
    if (reachedHttps) {
        const savedAtReached = findProfilesByEquivalentUrl(state.servers, reachedHttps);
        byUrlProfiles.push(...savedAtReached);
        if (savedAtReached.length && byUrlProfiles.length > 1) {
            throw new HomeProfileAdoptionConflictError('identity_mismatch');
        }
    }
    const byUrl = byUrlProfiles[0] ?? null;
    if (identity && byIdentity.length > 1) throw new Error('Ambiguous Home identity');
    const conflictingProfile = identity ? byUrlProfiles.find((profile) => (
        (profile.serverIdentityId && profile.serverIdentityId !== identity)
        || (byIdentity.length === 1 && profile.id !== byIdentity[0]!.id)
    )) : undefined;
    if (conflictingProfile) throw new HomeProfileAdoptionConflictError('identity_mismatch', conflictingProfile.name);
    const existing = byIdentity[0] ?? byUrl;
    // An authenticated refresh of the same Home is not a new selection. A new
    // profile or canonical audience still goes through selection admission.
    if (params.descriptorAuthority !== 'current_connection_observation' || !existing
        || comparableUrlKey(url) !== comparableUrlKey(existing.canonicalServerUrl ?? existing.serverUrl)) {
        assertOrganizationHomeSelectionAllowed(url);
    }
    const parsedCanonicalDescriptor = HomeConnectionDescriptorV1Schema.safeParse(descriptor);
    if (
        existing?.homeConnectionDescriptor
        && !parsedCanonicalDescriptor.success
        && comparableUrlKey(url) !== comparableUrlKey(existing.homeConnectionDescriptor.canonicalServerUrl)
    ) {
        throw new Error('Exact Home descriptor is required to change this Home connection');
    }
    // Enrollment can confirm the saved HTTPS route or reach a moved gateway that was selected automatically.
    const previousSelection = existing ? readHomeAddressSelection(existing) : undefined;
    const reachedAddressSelection: HomeAddressSelection | undefined = !params.addressSelection && identity && reachedHttps && existing
        && (comparableUrlKey(resolveHomeConnectionAddress(existing)) === comparableUrlKey(reachedHttps)
            || (previousSelection?.selectedBy === 'automatic' && previousSelection.useCanonical === false
                && resolveHomeClientCertificateOrigin(previousSelection.enteredUrl) !== null
                && 'endpoints' in descriptor && reachedHttps === resolveHomeRequestOrigin(descriptor)))
        ? {
            serverIdentityId: identity, canonicalServerUrl: url, enteredUrl: reachedHttps, useCanonical: false,
            selectedBy: isKeptHomeAddress(existing, reachedHttps) ? 'person' : 'automatic',
        }
        : undefined;
    const addressSelection = params.addressSelection ?? reachedAddressSelection;
    let descriptorAdjudication: DescriptorRevisionAdjudication | null;
    const selectedUrl = resolveHomeConnectionAddress({
        serverUrl: url,
        serverIdentityId: identity,
        addressSelection: addressSelection ?? existing?.addressSelection,
    });
    // An address passed with the adoption is the person's choice; only an offered one may not lower the transport.
    if (existing && ((!params.addressSelection && isHomeApplicationTransportDowngrade(resolveHomeConnectionAddress(existing), selectedUrl))
        || (!reachedAddressSelection && existing.homeConnectionDescriptor
            && isHomeApplicationTransportDowngrade(existing.homeConnectionDescriptor.canonicalServerUrl, url)))) {
        descriptorAdjudication = 'unchanged';
    } else if (parsedCanonicalDescriptor.success && existing) {
        if (params.descriptorAuthority === 'advisory') {
            // Advisory data never retargets an established Home or one the Account directory named. A Home known
            // only from an earlier link follows the link the person just opened.
            descriptorAdjudication = (params.source === 'qr' || params.source === 'url') && existing.descriptorProvenance === 'advisory-only'
                && existing.source !== 'account-directory' ? 'apply' : 'unchanged';
        } else if (existing.descriptorProvenance === 'advisory-only') {
            // Any Home/user authority outranks advisory-authored placeholder facts: a
            // Directory revision can never block the authority that establishes the Home.
            descriptorAdjudication = 'apply';
        } else {
            // current_connection_observation and the established default retain the
            // existing revision-adjudicated reconciliation authority.
            descriptorAdjudication = adjudicateDescriptorRevision(parsedCanonicalDescriptor.data, existing);
        }
    } else {
        descriptorAdjudication = parsedCanonicalDescriptor.success ? 'apply' : null;
    }
    if (descriptorAdjudication === 'equal_revision_conflict') {
        throw new HomeProfileAdoptionConflictError('equal_revision_conflict');
    }
    // A declined descriptor move must not leave an address answer for the new
    // canonical audience on the retained Home. Preflight uses this same admission
    // before credential mutation, and persistence consumes its admitted result.
    const retainedCanonicalUrl = existing && (descriptorAdjudication === 'unchanged' || descriptorAdjudication === 'stale')
        ? existing.canonicalServerUrl ?? existing.serverUrl
        : url;
    if (addressSelection && !readHomeAddressSelection({
        serverUrl: retainedCanonicalUrl,
        serverIdentityId: identity,
        addressSelection,
    })) {
        throw new HomeProfileAdoptionConflictError('address_selection_mismatch');
    }
    return {
        descriptor,
        canonicalServerUrl: url,
        serverIdentityId: identity,
        state,
        existing,
        reachedAddressSelection,
        descriptorAdjudication,
    };
}

/**
 * Read-only adoption validation for authority-bearing callers that must verify
 * the exact Home target before an asynchronous credential write. The mutating
 * owner reuses the same resolver and therefore revalidates before persistence.
 */
export function preflightHomeProfileAdoption(
    params: HomeProfileAdoptionParams,
): HomeProfileAdoptionPreflight {
    const resolved = resolveHomeProfileAdoption(params);
    const existingEstablished = resolved.existing !== null
        && resolved.existing.descriptorProvenance !== 'advisory-only';
    const preserveExisting = existingEstablished
        && params.descriptorAuthority === 'advisory';
    const requiresCurrentObservation = !existingEstablished
        && params.descriptorAuthority === 'advisory';
    const existingServerUrl = resolved.existing
        ? normalizeUrl(resolved.existing.canonicalServerUrl ?? resolved.existing.serverUrl)
        : resolved.canonicalServerUrl;
    return {
        canonicalServerUrl: resolved.existing?.descriptorProvenance === 'advisory-only'
            ? existingServerUrl
            : (preserveExisting ? existingServerUrl : resolved.canonicalServerUrl),
        serverIdentityId: resolved.serverIdentityId,
        credentialWrite: requiresCurrentObservation
            ? 'requiresCurrentObservation'
            : preserveExisting
                ? 'preserveExisting'
                : 'required',
    };
}

function previouslyChosePrivateHttpHomeAddress(profile: ServerProfile): boolean {
    return profile.lastUsedAt > 0 || profile.source === 'manual' || profile.source === 'legacy' || profile.source === 'preconfigured'
        || resolveWebServerEntryOrigin(profile) === resolveHomeConnectionAddress(profile);
}

function retainFirstHomeApplicationAddress(params: Readonly<{
    serverIdentityId: string;
    canonicalServerUrl: string;
    reachedApplicationOrigin?: string;
    existing: ServerProfile | null;
    applicationOrigin: string | null;
}>): { addressSelection?: HomeAddressSelection } {
    const savedOrigin = params.existing ? resolveHomeConnectionAddress(params.existing) : undefined;
    // Anonymous identity discovery also writes URL-only profiles. An address the device used
    // or the person configured can retain HTTP when its first descriptor arrives.
    const keepsSavedHttp = params.existing && savedOrigin && (isPrivateHttpHomeApplicationUrl(savedOrigin) || isLoopbackServerUrl(savedOrigin))
        && previouslyChosePrivateHttpHomeAddress(params.existing)
        // On this computer the Home stays reachable without its private connection.
        && (params.applicationOrigin ? isHomeApplicationTransportDowngrade(params.applicationOrigin, savedOrigin) : isLoopbackServerUrl(savedOrigin))
        && !(params.reachedApplicationOrigin && isHomeApplicationTransportDowngrade(params.reachedApplicationOrigin, savedOrigin));
    const reachedOrigin = params.reachedApplicationOrigin ?? savedOrigin;
    const applicationOrigin = reachedOrigin && isHomeApplicationTransportDowngrade(reachedOrigin, params.canonicalServerUrl)
        ? reachedOrigin : params.applicationOrigin;
    const enteredUrl = normalizeUrl((keepsSavedHttp ? savedOrigin : applicationOrigin) ?? '');
    if (!enteredUrl || (!keepsSavedHttp && !isHomeApplicationTransportDowngrade(enteredUrl, params.canonicalServerUrl))) return {};
    return { addressSelection: {
        serverIdentityId: params.serverIdentityId,
        canonicalServerUrl: params.canonicalServerUrl,
        enteredUrl,
        useCanonical: enteredUrl === params.canonicalServerUrl,
        ...(keepsSavedHttp ? {} : { selectedBy: 'automatic' }),
    } };
}

function adoptHomeProfileWithOptionsUnlocked(
    params: HomeProfileAdoptionParams,
    options: Readonly<{ completePersonalHomeBootstrap?: true; cacheObservedDescriptor?: true }> = {},
): ServerProfile {
    const {
        descriptor,
        canonicalServerUrl: url,
        serverIdentityId: identity,
        state,
        existing,
        reachedAddressSelection,
        descriptorAdjudication,
    } = resolveHomeProfileAdoption(params);
    // A refresh of an established address only advances observed transport facts.
    // Initial authority and address changes still commit to the saved profile.
    if (options.cacheObservedDescriptor && !params.addressSelection && descriptorAdjudication === 'apply' && 'endpoints' in descriptor
        && existing?.homeConnectionDescriptor && existing.descriptorProvenance !== 'advisory-only'
        && existing.canonicalServerUrl === url && existing.serverUrl === url) {
        const previousSnapshot = getActiveServerSnapshot();
        const observations = new Map(persistedStateParseCache?.observations);
        for (const [id, entry] of observations) {
            if (state.servers[id]?.createdAt !== entry.profileCreatedAt) observations.delete(id);
        }
        observations.set(existing.id, { profileCreatedAt: existing.createdAt, descriptor });
        const stored = JSON.stringify(Object.fromEntries(observations));
        if (!getPersistedStateStorage().set(HOME_DESCRIPTOR_CACHE_KEY, stored)) {
            throw new ServerProfilesPersistenceError();
        }
        const observedProfile = readPersistedState().servers[existing.id]!;
        emitServerProfilesChanged();
        emitActiveServerChanged(previousSnapshot);
        return observedProfile;
    }
    const displayNameRaw = ('displayName' in descriptor ? descriptor.displayName : undefined)
        ?? params.suggestedName;
    const displayName = typeof displayNameRaw === 'string' && displayNameRaw.trim()
        ? displayNameRaw.trim()
        : undefined;
    const profile = existing ?? buildUpsertedServerProfile(state, {
        serverUrl: url,
        serverIdentityId: identity,
        name: displayName,
        source: params.source,
        replaceEquivalentStoredUrl: true,
    });
    // The exact outer descriptor is the only persisted transport snapshot.
    // Endpoint selection and revision projection read it directly; manual URL
    // adoption cannot invent a partial descriptor generation.
    const descriptorEndpoints = 'endpoints' in descriptor ? descriptor.endpoints : undefined;
    const adoptedPublicEndpoint = descriptorEndpoints?.find((endpoint) => endpoint.kind === 'https');
    if (
        (descriptorAdjudication === 'unchanged' || descriptorAdjudication === 'stale')
        && options.completePersonalHomeBootstrap !== true
        && params.addressSelection === undefined
    ) {
        persistCanonicalStateAfterNoop(state);
        return profile;
    }
    if (options.completePersonalHomeBootstrap === true && !identity) {
        throw new Error('Personal Home bootstrap completion requires a stable Home identity');
    }
    // Revisioned descriptor snapshots are monotonic at this single writer. Only
    // a strictly newer generation may replace snapshot-owned identity/transport
    // facts; equal is idempotent and lower is stale. Revision-less manual/legacy
    // adoption retains its established classification behavior but has no
    // authority over persisted revisioned transport facts.
    const acceptsDescriptorSnapshot = descriptorAdjudication === null || descriptorAdjudication === 'apply';
    const transportFacts = 'endpoints' in descriptor && acceptsDescriptorSnapshot
        ? { homeConnectionDescriptor: descriptor }
        : {};
    const publicEndpointFacts = 'endpoints' in descriptor
        ? acceptsDescriptorSnapshot
            ? { publicServerUrl: adoptedPublicEndpoint ? normalizeUrl(adoptedPublicEndpoint.url) : null }
            : {}
        : profile.homeConnectionDescriptor
            ? {}
            : 'publicServerUrl' in descriptor && descriptor.publicServerUrl === null
                ? { publicServerUrl: null }
                : 'publicServerUrl' in descriptor && descriptor.publicServerUrl
                    ? { publicServerUrl: normalizeUrl(descriptor.publicServerUrl) }
                    : {};
    // Answering an address prompt for an already identity-bound Home cannot
    // replace descriptor facts (including advisory provenance) through an alias.
    // An unbound configured URL still needs its first identity adoption, and a newly opened link brings its own facts.
    const selectionOnly = existing && existing.serverIdentityId === identity && params.addressSelection
        && !(params.descriptorAuthority === 'advisory' && acceptsDescriptorSnapshot)
        && !(options.cacheObservedDescriptor && descriptorAdjudication === 'apply')
        && comparableUrlKey(existing.canonicalServerUrl ?? existing.serverUrl) === comparableUrlKey(url);
    const updated: ServerProfile = selectionOnly ? {
        ...profile, addressSelection: params.addressSelection,
        // The person now reaches this Home by its address, no longer by the link it was known from.
        ...(profile.source === 'url' && params.source === 'manual' ? { source: params.source } : {}),
    } : {
        ...profile,
        ...(params.addressSelection ? { addressSelection: params.addressSelection } : {}),
        // Adoption source is mutable provenance. Durable managed-Home readiness lives
        // on the identity-bound completion scalar preserved by the profile itself.
        ...(acceptsDescriptorSnapshot
            ? {
                source: profile.legacySource
                    ? 'legacy'
                    : params.preserveProfileSource
                        ? profile.source
                        : params.source,
                legacySource: profile.legacySource,
                ...(existing ? { serverUrl: url } : {}),
                ...((!existing || !params.preserveUserLabel) && displayName
                    ? { name: displayName }
                    : {}),
                ...(identity ? { serverIdentityId: identity } : {}),
                ...(descriptor.canonicalServerUrl ? { canonicalServerUrl: normalizeUrl(descriptor.canonicalServerUrl) } : {}),
            }
            : {}),
        ...publicEndpointFacts,
        ...transportFacts,
        ...(reachedAddressSelection && acceptsDescriptorSnapshot ? { addressSelection: reachedAddressSelection } : {}),
        ...(!reachedAddressSelection && !params.addressSelection && !readHomeAddressSelection(profile) && !profile.homeConnectionDescriptor
            && identity && acceptsDescriptorSnapshot && descriptorEndpoints
            && params.descriptorAuthority !== 'advisory' && !options.completePersonalHomeBootstrap
            ? retainFirstHomeApplicationAddress({
                serverIdentityId: identity,
                canonicalServerUrl: url,
                reachedApplicationOrigin: params.reachedApplicationOrigin,
                existing,
                applicationOrigin: resolveDescriptorApplicationOrigin({ endpoints: descriptorEndpoints, canonicalServerUrl: url }),
            })
            : {}),
        // Provenance marker: advisory authority minting a fresh placeholder records it; an establishing
        // authority clears it with the description it brings. An address alone, or the stored description
        // handed back, confirms nothing about what a link said.
        descriptorProvenance: params.descriptorAuthority === 'advisory'
            ? (existing ? profile.descriptorProvenance : 'advisory-only')
            : params.descriptorAuthority === undefined && (!('endpoints' in descriptor)
                || JSON.stringify(descriptor) === JSON.stringify(profile.homeConnectionDescriptor))
                ? profile.descriptorProvenance
                : undefined,
        ...(options.completePersonalHomeBootstrap === true
            ? { personalHomeBootstrapCompleted: true as const }
            : {}),
    };
    if (!existing || JSON.stringify(updated) !== JSON.stringify(profile)) {
        const previousSnapshot = getActiveServerSnapshot();
        const next = { ...state, servers: { ...state.servers, [updated.id]: updated } };
        writePersistedState(next);
        emitServerProfilesChanged();
        emitActiveServerChanged(previousSnapshot);
    }
    return updated;
}

export async function adoptHomeProfile(params: HomeProfileAdoptionParams, signal?: AbortSignal): Promise<ServerProfile> {
    return await withPersistedStateMutation(() => {
        throwIfAborted(signal);
        return adoptHomeProfileWithOptionsUnlocked(params);
    });
}

/** Used only by a composition that already owns the shared Home mutation authority. */
export async function adoptHomeProfileUnderMutationAuthority(
    params: HomeProfileAdoptionParams,
    authority: HomeMutationAuthority,
): Promise<ServerProfile> {
    return await withPersistedStateMutation(
        () => adoptHomeProfileWithOptionsUnlocked(params),
        authority,
    );
}

/**
 * Commits the verified Personal Home identity, mutable adoption provenance, and
 * durable completion scalar through the profile owner's one persistence mutation.
 * Callers must reach this operation only after their live refusal/authenticated
 * readback checks; this owner binds the receipt to the descriptor's stable identity.
 */
export async function adoptPersonalHomeProfileAndComplete(
    params: Omit<HomeProfileAdoptionParams, 'source'> & Readonly<{
        source: 'desktop-personal-home';
    }>,
): Promise<ServerProfile> {
    return await withPersistedStateMutation(() => (
        adoptHomeProfileWithOptionsUnlocked(params, { completePersonalHomeBootstrap: true })
    ));
}

export function getServerProfileById(idRaw: string): ServerProfile | null {
    const id = normalizeServerId(idRaw);
    if (!id) return null;
    return findProfileByServerIdentifier(readPersistedState().servers, id);
}

/**
 * Resolves only a portable server identity to the current device-local profile
 * that can be used for routing. Profile ids themselves are intentionally not
 * accepted here: they must never be promoted into Account-synced selections.
 */
export function resolveServerProfileForPortableIdentity(
    serverIdentityIdRaw: string | null | undefined,
): PortableServerIdentityProfileResolution {
    const serverIdentityId = normalizeServerIdentityId(serverIdentityIdRaw) ?? '';
    if (!serverIdentityId) {
        return { kind: 'missing', serverIdentityId: '' };
    }

    const profiles = Object.values(readPersistedState().servers);
    const matchingProfiles = profiles.filter((profile) => (
        profile.serverIdentityId === serverIdentityId
        || (profile.legacyServerIds ?? []).includes(serverIdentityId)
    ));
    if (matchingProfiles.length === 1) {
        return {
            kind: 'resolved',
            serverIdentityId,
            profile: matchingProfiles[0]!,
        };
    }
    if (matchingProfiles.length > 1) {
        return {
            kind: 'ambiguous',
            serverIdentityId,
            profiles: matchingProfiles,
        };
    }
    return { kind: 'missing', serverIdentityId };
}

/** The saved Home that adopting this main address would give its first identity, if there is one. */
export function findServerProfileAwaitingIdentity(canonicalServerUrl: string): ServerProfile | null {
    return findProfilesByEquivalentUrl(readPersistedState().servers, canonicalServerUrl)
        .find((profile) => !profile.serverIdentityId) ?? null;
}

export function resolveServerProfileScopeIdForIdentifier(idRaw: string | null | undefined): string {
    const id = normalizeServerId(idRaw);
    if (!id) return '';
    return resolveScopeIdFromIdentifiers(readProfileIdentifierProjection(readPersistedState().servers), id);
}

export function areServerProfileIdentifiersEquivalent(
    leftRaw: string | null | undefined,
    rightRaw: string | null | undefined,
    resolveScopeId?: ProfileScopeResolver,
): boolean {
    if (resolveScopeId) return areProfileIdentifiersEquivalent(leftRaw, rightRaw, resolveScopeId);
    let state: ReturnType<typeof readPersistedState> | undefined;
    return areProfileIdentifiersEquivalent(leftRaw, rightRaw, id => {
        state ??= readPersistedState();
        return readProfileIdentifierProjection(state.servers).get(id)?.scopeId ?? forgottenIdentifierScopes.get(id) ?? null;
    });
}

type UpsertServerProfileParams = Readonly<{
    serverUrl: string;
    name?: string;
    source?: ServerProfileSource;
    replaceEquivalentStoredUrl?: boolean;
}>;

function buildUpsertedServerProfile(
    state: Required<PersistedServerState>,
    params: UpsertServerProfileParams & { serverIdentityId?: string | null },
): ServerProfile {
    const url = normalizeUrl(params.serverUrl);
    if (!url) throw new Error('serverUrl is required');

    const existingEquivalent = findProfileByEquivalentUrl(state.servers, url, params.serverIdentityId);
    const id = existingEquivalent?.id
        ?? createUniqueServerId(state.servers, deriveServerIdFromUrl(url), url, params.serverIdentityId);
    const existing = state.servers[id];
    const now = nowMs();
    const descriptorSource = existingEquivalent?.homeConnectionDescriptor
        ? existingEquivalent
        : existing?.homeConnectionDescriptor
            ? existing
            : null;

    const profile: ServerProfile = {
        id,
        name: String(
            existingEquivalent?.name
            ?? params.name
            ?? existing?.name
            ?? defaultHomeNameForAddress(url)
            ?? id,
        ).trim() || id,
        serverUrl:
            existingEquivalent && params.replaceEquivalentStoredUrl !== true
                ? existingEquivalent.serverUrl
                : url,
        ...(existingEquivalent?.shareableServerUrl
            ? { shareableServerUrl: existingEquivalent.shareableServerUrl }
            : existing?.shareableServerUrl
                ? { shareableServerUrl: existing.shareableServerUrl }
                : {}),
        ...(existingEquivalent?.shareableServerUrlValidatedAgainstServerUrl
            ? { shareableServerUrlValidatedAgainstServerUrl: existingEquivalent.shareableServerUrlValidatedAgainstServerUrl }
            : existing?.shareableServerUrlValidatedAgainstServerUrl
                ? { shareableServerUrlValidatedAgainstServerUrl: existing.shareableServerUrlValidatedAgainstServerUrl }
                : {}),
        ...(existingEquivalent?.serverIdentityId ?? existing?.serverIdentityId
            ? { serverIdentityId: existingEquivalent?.serverIdentityId ?? existing?.serverIdentityId ?? null }
            : {}),
        ...(existingEquivalent?.canonicalServerUrl ?? existing?.canonicalServerUrl
            ? { canonicalServerUrl: existingEquivalent?.canonicalServerUrl ?? existing?.canonicalServerUrl }
            : {}),
        ...(existingEquivalent?.publicServerUrl !== undefined || existing?.publicServerUrl !== undefined
            ? { publicServerUrl: existingEquivalent?.publicServerUrl ?? existing?.publicServerUrl ?? null }
            : {}),
        ...copyHomeConnectionDescriptorFacts(descriptorSource),
        ...((existingEquivalent?.legacyServerIds ?? existing?.legacyServerIds)?.length
            ? { legacyServerIds: existingEquivalent?.legacyServerIds ?? existing?.legacyServerIds ?? [] }
            : {}),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        lastUsedAt: existing?.lastUsedAt ?? 0,
        source: params.source ?? existingEquivalent?.source ?? existing?.source ?? 'manual',
        ...(personalHomeBootstrapCompletionForIdentity(
            [existingEquivalent, existing].filter((value): value is ServerProfile => value != null),
            existingEquivalent?.serverIdentityId ?? existing?.serverIdentityId,
        ) ? { personalHomeBootstrapCompleted: true as const } : {}),
        ...(existing?.legacySource ? { legacySource: existing.legacySource } : {}),
    };

    return profile;
}

function upsertServerProfileUnlocked(params: UpsertServerProfileParams): ServerProfile {
    assertOrganizationHomeSelectionAllowed(params.serverUrl);
    const state = readPersistedState();
    const profile = buildUpsertedServerProfile(state, params);

    const previousSnapshot = getActiveServerSnapshot();
    writePersistedState({
        ...state,
        servers: {
            ...state.servers,
            [profile.id]: profile,
        },
    });
    emitServerProfilesChanged();
    emitActiveServerChanged(previousSnapshot);
    return profile;
}

export function upsertServerProfile(params: UpsertServerProfileParams): Promise<ServerProfile> {
    return withPersistedStateMutation(() => upsertServerProfileUnlocked(params));
}

export function getOrCreateHappierCloudServerProfile(): Promise<ServerProfile> {
    return withPersistedStateMutation(() => {
        if (!HAPPIER_CLOUD_SERVER_URL) throw new Error('No build default Home is configured');
        const state = readPersistedState();
        const existing = findProfileByEquivalentUrl(state.servers, HAPPIER_CLOUD_SERVER_URL);
        if (existing) {
            persistCanonicalStateAfterNoop(state);
            return existing;
        }

        return upsertServerProfileUnlocked({
            serverUrl: HAPPIER_CLOUD_SERVER_URL,
            source: 'preconfigured',
        });
    });
}

function setServerProfileIdentityForUrlUnlocked(
    serverUrlRaw: string,
    identityRaw: string | null | undefined,
    expectedServerId?: string,
): ServerProfile | null {
    const url = normalizeUrl(serverUrlRaw);
    const serverIdentityId = normalizeServerIdentityId(identityRaw);
    if (!url || !serverIdentityId) return null;

    const state = readPersistedState();
    const expectedProfile = expectedServerId ? findProfileByServerIdentifier(state.servers, expectedServerId) : null;
    if (expectedProfile && isOtherIdentifiedHomeAtLoopbackUrl(url, serverIdentityId, expectedProfile)) return null;
    const existing = findProfileByEquivalentUrl(state.servers, url, serverIdentityId);
    if ((existing?.serverIdentityId && existing.serverIdentityId !== serverIdentityId)
        || (!existing && findProfileByEquivalentUrl(state.servers, url))) {
        return null;
    }
    // Public feature discovery may learn an identity only for the URL it
    // actually contacted. Once another profile owns that stable identity,
    // relocating it is an authoritative adoption transaction, not an
    // unauthenticated identity-learning merge.
    if (Object.values(state.servers).some((profile) => (
        profile.id !== existing?.id && profile.serverIdentityId === serverIdentityId
    ))) {
        return null;
    }
    const hasCompetingIdentityProfile = Object.values(state.servers).some((profile) => (
        profile.id !== existing?.id
        && (
            profile.serverIdentityId === serverIdentityId
            || (comparableUrlKey(profile.serverUrl) === comparableUrlKey(url)
                && !isOtherIdentifiedHomeAtLoopbackUrl(url, serverIdentityId, profile))
        )
    ));
    if (
        existing?.serverIdentityId === serverIdentityId
        && !hasCompetingIdentityProfile
    ) {
        persistCanonicalStateAfterNoop(state);
        return existing;
    }
    const id = existing?.id ?? createUniqueServerId(state.servers, deriveServerIdFromUrl(url), url);
    const now = nowMs();
    const profile: ServerProfile = {
        ...(existing ?? {}),
        id,
        name: existing?.name ?? defaultHomeNameForAddress(url) ?? id,
        serverUrl: existing?.serverUrl ?? url,
        ...(existing?.shareableServerUrl ? { shareableServerUrl: existing.shareableServerUrl } : {}),
        ...(existing?.shareableServerUrlValidatedAgainstServerUrl
            ? { shareableServerUrlValidatedAgainstServerUrl: existing.shareableServerUrlValidatedAgainstServerUrl }
            : {}),
        serverIdentityId,
        legacyServerIds: uniqueServerIds([...(existing?.legacyServerIds ?? []), existing?.serverIdentityId, id]).filter(
            (legacyId) => legacyId !== serverIdentityId,
        ),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        lastUsedAt: existing?.lastUsedAt ?? 0,
        source: existing?.source ?? 'url',
        ...(existing?.legacySource ? { legacySource: existing.legacySource } : {}),
    };

    const previousSnapshot = getActiveServerSnapshot();
    const withIdentity: Record<string, ServerProfile> = {
        ...state.servers,
        [id]: profile,
    };
    const deduped = dedupeIdentityProfiles({
        servers: withIdentity,
        sameOriginServerUrl: getWebSameOriginServerUrl(),
        preferredServerId: state.activeServerId,
    });
    const activeServerId =
        deduped.idRewrite.has(state.activeServerId)
            ? deduped.idRewrite.get(state.activeServerId)!
            : resolvePrimaryActiveServerId(deduped.servers, state.activeServerId);
    const tabId = readTabActiveServerId();
    if (tabId && deduped.idRewrite.has(tabId)) {
        writeTabActiveServerId(deduped.idRewrite.get(tabId)!);
    }

    const selectionRewrites = new Map(deduped.idRewrite);
    addProfileScopeIdentityRewrites(selectionRewrites, deduped.servers);
    const nextState: Required<PersistedServerState> = {
        ...state,
        activeServerId,
        servers: deduped.servers,
        homeViewState: rewriteHomeViewStateIdentity(state.homeViewState, selectionRewrites),
    };
    writePersistedState(nextState);
    if (nextState.homeViewState !== state.homeViewState) emitHomeViewStateChanged();
    emitServerProfilesChanged();
    emitActiveServerChanged(previousSnapshot);
    return findProfileByServerIdentifier(nextState.servers, serverIdentityId);
}

export function setServerProfileIdentityForUrl(
    serverUrlRaw: string,
    identityRaw: string | null | undefined,
    expectedServerId?: string,
): Promise<ServerProfile | null> {
    return withPersistedStateMutation(() => (
        setServerProfileIdentityForUrlUnlocked(serverUrlRaw, identityRaw, expectedServerId)
    ));
}

export function getServerProfileLegacyServerIds(idRaw: string): string[] {
    const state = readPersistedState();
    const profile = findProfileByServerIdentifier(state.servers, idRaw);
    if (!profile) return [];
    return uniqueServerIds([
        profile.id,
        ...(profile.legacyServerIds ?? []),
    ]).filter((id) => id !== profile.serverIdentityId);
}

export function setActiveServerId(
    idRaw: string,
    opts: Readonly<{ scope: 'tab' | 'device' }> = { scope: 'device' },
): Promise<void> {
    const id = normalizeServerId(idRaw);
    if (!id) throw new Error('server id is required');

    if (opts.scope === 'tab') {
        const state = readPersistedState();
        const profile = findProfileByServerIdentifier(state.servers, id);
        if (profile) {
            try { assertOrganizationHomeSelectionAllowed(profile.canonicalServerUrl ?? profile.serverUrl); }
            catch (error) { return Promise.reject(error); }
        }
        if (!profile) {
            const previousSnapshot = getActiveServerSnapshot();
            writeTabActiveServerId(null);
            emitActiveServerChanged(previousSnapshot, { force: true });
            return Promise.resolve();
        }
        if (readWebServerUrlOverrideFromLocation() && !getPersistedStateStorage().getString(STATE_KEY)) {
            // On a first visit this Home is only derived from the link in the address bar. Save it before the link
            // is consumed, or the selection falls back to the Home the build names. Another tab may have saved its
            // own list meanwhile, so the selection looks this Home up again under the lock.
            return withHomeMutationAuthority(undefined, () => {
                const current = readPersistedState();
                if (findProfileByServerIdentifier(current.servers, id)) persistCanonicalStateAfterNoop(current);
                return setActiveServerId(id, opts);
            });
        }
        const previousSnapshot = getActiveServerSnapshot();
        writeTabActiveServerId(profile.id);
        if (admittedWebServerEntry?.profileId !== profile.id) admittedWebServerEntry = null;
        emitActiveServerChanged(previousSnapshot, { force: true });
        return Promise.resolve();
    }

    return withPersistedStateMutation(() => {
        const state = readPersistedState();
        const profile = findProfileByServerIdentifier(state.servers, id);
        if (profile) assertOrganizationHomeSelectionAllowed(profile.canonicalServerUrl ?? profile.serverUrl);
        if (!profile) {
            persistCanonicalStateAfterNoop(state);
            return;
        }
        const previousSnapshot = getActiveServerSnapshot();
        const now = nowMs();
        const existing = state.servers[profile.id]!;
        if (admittedWebServerEntry?.profileId !== profile.id) admittedWebServerEntry = null;
        writePersistedState({
            ...state,
            activeServerIdIsExplicit: true,
            activeServerId: profile.id,
            servers: {
                ...state.servers,
                [profile.id]: { ...existing, lastUsedAt: now, updatedAt: now },
            },
        });
        emitServerProfilesChanged();
        emitActiveServerChanged(previousSnapshot);
    });
}

/**
 * Makes a newly adopted local Home the implicit default only while no user-owned
 * device or tab selection exists. This is the one first-local activation policy;
 * ordinary profile adoption remains non-focusing.
 */
export function activateServerProfileIfSelectionImplicit(idRaw: string): Promise<boolean> {
    const id = normalizeServerId(idRaw);
    if (!id) return Promise.resolve(false);
    return withPersistedStateMutation(() => {
        const state = readPersistedState();
        const profile = findProfileByServerIdentifier(state.servers, id);
        if (profile) assertOrganizationHomeSelectionAllowed(profile.canonicalServerUrl ?? profile.serverUrl);
        if (!profile || state.activeServerIdIsExplicit || findProfileByServerIdentifier(state.servers, readTabActiveServerId())) {
            persistCanonicalStateAfterNoop(state);
            return false;
        }
        if (state.activeServerId === profile.id) {
            persistCanonicalStateAfterNoop(state);
            return true;
        }

        const previousSnapshot = getActiveServerSnapshot();
        writePersistedState({
            ...state,
            activeServerId: profile.id,
            activeServerIdIsExplicit: false,
        });
        emitActiveServerChanged(previousSnapshot, { force: true });
        return true;
    });
}

export function getResetToDefaultServerId(): string | null {
    const state = readPersistedState();
    const preconfiguredId = getPrimaryPreconfiguredServerId(state.servers);
    if (preconfiguredId) return preconfiguredId;
    return Object.keys(state.servers)[0] ?? null;
}

export function getTabActiveServerId(): string | null {
    return readTabActiveServerId();
}

export function clearTabActiveServerId(): void {
    if (!readTabActiveServerId()) return;
    const previousSnapshot = getActiveServerSnapshot();
    writeTabActiveServerId(null);
    emitActiveServerChanged(previousSnapshot, { force: true });
}

export function getDeviceDefaultServerId(): string {
    const state = readPersistedState();
    return resolvePrimaryActiveServerId(state.servers, state.activeServerId);
}

export function getDeviceDefaultServerScopeId(): string {
    const state = readPersistedState();
    const profileId = resolvePrimaryActiveServerId(state.servers, state.activeServerId);
    const profile = profileId ? state.servers[profileId] : null;
    return profile ? resolveServerProfileScopeId(profile) : profileId;
}

export function getActiveServerId(): string {
    return getActiveServerSnapshot().serverId;
}

export function isActiveServerSelectionExplicit(): boolean {
    const state = readPersistedState();
    const tab = readTabActiveServerId();
    if (findProfileByServerIdentifier(state.servers, tab)) return true;
    return state.activeServerIdIsExplicit === true;
}

export function getActiveServerUrl(): string {
    return getActiveServerSnapshot().serverUrl;
}

/** One entry result for sign-in routing and onboarding, including after admission consumes the query. */
export function readWebServerEntry(): Readonly<{ serverUrl: string; isAdmitted: boolean }> | null {
    const supplied = readWebServerUrlOverrideFromLocation();
    if (!supplied && !admittedWebServerEntry) return null;
    const snapshot = getActiveServerSnapshot();
    const profile = getServerProfileById(snapshot.serverId);
    if (supplied) {
        return {
            serverUrl: (profile && readWebServerEntryAddress(profile, supplied)) ?? (snapshot.serverId ? snapshot.serverUrl : supplied.serverUrl),
            isAdmitted: Boolean(snapshot.serverId),
        };
    }
    const serverUrl = profile ? readWebServerEntryAddress(profile, null) : null;
    return serverUrl ? { serverUrl, isAdmitted: true } : null;
}

/** Release the current Home's admitted launch hint so that it cannot veto the next focus. */
export function releaseAdmittedWebServerEntry(): void {
    const supplied = readWebServerUrlOverrideFromLocation();
    if (!supplied) return;
    const profile = getServerProfileById(getActiveServerSnapshot().serverId);
    if (profile && readWebServerEntryAddress(profile, supplied)) {
        consumeWebServerUrlOverrideFromLocation({ serverUrl: supplied.serverUrl, retainSelection: true });
    }
}

/** Consume an admitted or dismissed URL intent and publish the resulting Home selection. */
export function consumeWebServerUrlOverrideFromLocation(params: Readonly<{
    serverUrl: string;
    signal?: AbortSignal;
    retainSelection?: boolean;
}>): void {
    if (params.signal?.aborted) return;
    const current = readWebServerUrlOverrideFromLocation();
    if (current?.serverUrl !== params.serverUrl) return;
    const previous = getActiveServerSnapshot();
    const profile = getServerProfileById(previous.serverId);
    const entryAddress = profile && readWebServerEntryAddress(profile, current);
    if (params.retainSelection && profile && entryAddress) {
        admittedWebServerEntry = { profileId: profile.id, serverUrl: entryAddress };
    }
    window.history.replaceState(window.history.state, '', current.cleanedRelativeUrl);
    emitActiveServerChanged(previous);
}

subscribeToMobileOrganizationHomeSelection(() => {
    if (activeServerSnapshotCache) emitActiveServerChanged(activeServerSnapshotCache);
});

export function getActiveServerSnapshot(): ActiveServerSnapshot {
    const state = readPersistedState();
    const organizationPolicy = readOrganizationPolicy();
    const policyHome = organizationPolicy.status === 'loaded' ? organizationPolicy.policy.home : undefined;
    const organizationHome = policyHome ? `${policyHome.locked}:${policyHome.url}` : null;
    const tabId = readTabActiveServerId();
    const webOrigin = typeof window !== 'undefined' ? window.location?.origin ?? null : null;
    const webHref = typeof window !== 'undefined' ? window.location?.href ?? null : null;
    const web = isWebRuntime();
    const desktop = isDesktopHost();
    const stack = isStackContext();
    const previous = activeServerSnapshotBasis;
    if (activeServerSnapshotCache && previous?.state === state && previous.tabId === tabId
        && previous.webOrigin === webOrigin && previous.webHref === webHref && previous.web === web && previous.desktop === desktop
        && previous.stack === stack && previous.generation === activeServerGeneration
        && previous.organizationHome === organizationHome
        && previous.runtimeTargetGeneration === activeRuntimeTargetGeneration
        && previous.runtimeOriginLease === activeRuntimeOriginLease) return activeServerSnapshotCache;
    // Reuse the existing snapshot before URL/profile derivation, not only after
    // deriving an equal result for every external-store read and notification.
    const snapshot = getStableActiveServerSnapshot(buildActiveSnapshotFromState(state, tabId, policyHome));
    activeServerSnapshotBasis = { state, tabId, webOrigin, webHref, web, desktop, stack,
        generation: activeServerGeneration, runtimeTargetGeneration: activeRuntimeTargetGeneration,
        runtimeOriginLease: activeRuntimeOriginLease, organizationHome };
    return snapshot;
}

export function subscribeActiveServer(listener: (snapshot: ActiveServerSnapshot, change?: ActiveServerChange) => void): () => void {
    // The first listener starts from the current Home. Later subscribers leave
    // any pending storage event for the existing listeners to observe.
    const snapshot = getActiveServerSnapshot();
    if (activeServerListeners.size === 0) lastPublishedActiveServerSnapshot = snapshot;
    activeServerListeners.add(listener);
    ensureWebPersistedStateObserver();
    return () => {
        activeServerListeners.delete(listener);
    };
}

export function removeServerProfile(idRaw: string, authority?: HomeMutationAuthority): Promise<void> {
    const id = normalizeServerId(idRaw);
    if (!id) throw new Error('server id is required');

    return withPersistedStateMutation(() => {
        const state = readPersistedState();
        if (!(id in state.servers)) throw new Error(`Server profile not found: ${id}`);

        const previousSnapshot = getActiveServerSnapshot();
        const { [id]: removed, ...rest } = state.servers;
        const nextActive = state.activeServerId === id
            ? resolvePrimaryActiveServerId(rest, null)
            : resolvePrimaryActiveServerId(rest, state.activeServerId);
        const tab = readTabActiveServerId();
        if (tab === id) writeTabActiveServerId(null);

        const removedIds = new Set(uniqueServerIds([
            removed.id,
            removed.serverIdentityId,
            ...(removed.legacyServerIds ?? []),
        ]));
        const groups = (state.homeViewState?.groups ?? [])
            .map((group) => ({
                ...group,
                // Explicit removal owns pruning for this Home only. Other unresolved
                // scope IDs may represent profiles that have not been adopted yet.
                serverIds: group.serverIds.filter((serverId) => !removedIds.has(serverId)),
            }))
            .filter((group) => group.serverIds.length > 0);
        const removedWasActiveTarget = state.homeViewState?.activeTargetKind === 'server'
            && state.homeViewState.activeTargetId !== null
            && removedIds.has(state.homeViewState.activeTargetId);
        const fallbackTargetId = nextActive ? resolveServerProfileScopeId(rest[nextActive]!) : null;
        const nextHomeViewState = state.homeViewState
            ? normalizeHomeViewStateAgainstProfiles({
                ...state.homeViewState,
                groups,
                ...(removedWasActiveTarget
                    ? {
                        activeTargetKind: fallbackTargetId ? 'server' as const : null,
                        activeTargetId: fallbackTargetId,
                    }
                    : {}),
            }, rest, nextActive)
            : null;

        writePersistedState({
            ...state,
            activeServerId: nextActive,
            activeServerIdIsExplicit: true,
            servers: rest,
            homeViewState: nextHomeViewState,
        });
        const forgottenScopeId = resolveServerProfileScopeId(removed);
        for (const removedId of removedIds) forgottenIdentifierScopes.set(removedId, forgottenScopeId);
        for (const removedId of removedIds) retireIrohHomeTransportDiagnostics(removedId);
        retireHomeMachineStorageViews(removedIds);
        if (nextHomeViewState !== state.homeViewState) emitHomeViewStateChanged();
        emitServerProfilesChanged();
        emitActiveServerChanged(previousSnapshot);
    }, authority);
}

export function setServerProfileShareableUrl(
    idRaw: string,
    shareableServerUrl: string | null | undefined,
    options: Readonly<{ validatedAgainstServerUrl?: string | null | undefined }> = {},
): Promise<void> {
    const id = normalizeServerId(idRaw);
    if (!id) return Promise.resolve();

    const normalized = sanitizeServerUrlForShareableLink(shareableServerUrl ?? null);
    const validatedAgainstServerUrl = normalized
        ? normalizeUrl(String(options.validatedAgainstServerUrl ?? '')) || null
        : null;
    return withPersistedStateMutation(() => {
        const state = readPersistedState();
        const existing = state.servers[id];
        if (!existing) {
            persistCanonicalStateAfterNoop(state);
            return;
        }
        if (
            (existing.shareableServerUrl ?? null) === normalized
            && (existing.shareableServerUrlValidatedAgainstServerUrl ?? null) === validatedAgainstServerUrl
        ) {
            persistCanonicalStateAfterNoop(state);
            return;
        }

        const previousSnapshot = getActiveServerSnapshot();
        writePersistedState({
            ...state,
            servers: {
                ...state.servers,
                [id]: {
                    ...existing,
                    shareableServerUrl: normalized,
                    shareableServerUrlValidatedAgainstServerUrl: validatedAgainstServerUrl,
                    updatedAt: nowMs(),
                },
            },
        });
        emitServerProfilesChanged();
        emitActiveServerChanged(previousSnapshot);
    });
}

/** Resets fixture caches; integrated suites may retain the connection owner's generation lifetime. */
export function resetServerProfilesRuntimeForTests(options?: Readonly<{ preserveGenerations?: boolean }>): void {
    if (!options?.preserveGenerations) {
        activeServerGeneration = 0;
        activeRuntimeTargetGeneration = 0;
        serverProfilesGeneration = 0;
    }
    activeServerSnapshotCache = null;
    lastPublishedActiveServerSnapshot = null;
    activeServerSnapshotBasis = null;
    activeRuntimeOriginLease = null;
    admittedWebServerEntry = null;
    persistedStateStorage = null;
    persistedStateParseCache = null;
    homeViewStateProjectionCache = null;
    activeServerListeners.clear();
    runtimeOriginListeners.clear();
    serverProfilesListeners.clear();
    homeViewStateListeners.clear();
    accountServiceEndpointListeners.clear();
}
