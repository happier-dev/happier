import { networkInterfaces } from "node:os";

import type { ServerConfigEnv } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import { HomeConnectionDescriptorV1Schema, HomeConnectionEndpointV1Schema, type HomeConnectionDescriptorV1, type HomeConnectionEndpointV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { isLoopbackHostname } from '@happier-dev/protocol/server/urls/loopbackHostname';
import { parseProviderIpAddress } from '@happier-dev/protocol/providers/safety/locality';
import { IrohRelayUrlsV1Schema, type IrohEndpointDescriptorV1 } from '@happier-dev/protocol/connectivity/iroh/endpointDescriptorV1';
import {
    getHomeIrohEndpointState,
    readHomeIrohEndpointLifecycleState,
    type HomeIrohEndpointState,
} from "@/app/iroh/homeIrohEndpoint";
import { readHomeIrohEndpointConfigFromEnv } from "@/app/iroh/homeIrohEndpointConfig";
import { readHomeIrohTopology } from "@/app/iroh/topology";
import {
    getOrCreateServerIdentityId,
    readCachedServerIdentityIdForHotPath,
} from "@/app/serverIdentity/serverIdentity";
import {
    resolveConfiguredCanonicalServerUrl,
    resolveConfiguredPublicServerUrl,
} from "@/app/serverUrls/effectiveServerUrls";
import { log } from "@/utils/logging/log";
import type { Tx } from "@/storage/inTx";
import {
    createHomeConnectionDescriptorContentKey,
    homeConnectionDescriptorContentKeyCarriesIroh,
    HomeConnectionDescriptorContinuityMalformedError,
    type HomeConnectionDescriptorContinuity,
    type HomeConnectionDescriptorContinuityStore,
} from './homeConnectionDescriptorContinuity';

/**
 * Canonical owner of the current Home transport descriptor composition.
 *
 * It consumes only explicit transport facts and never infers them:
 * - the stable canonical authentication origin (`resolveConfiguredCanonicalServerUrl`),
 * - the explicitly configured public server URL (`resolveConfiguredPublicServerUrl`)
 *   — an HTTPS endpoint is published only when this explicit ingress fact
 *   exists and is HTTPS or loopback HTTP, never merely because the canonical
 *   auth origin is an eligible URL,
 * - the current Iroh endpoint lifecycle (`getHomeIrohEndpointState`), included
 *   only while that owner reports active endpoint facts,
 * - the durable outer-descriptor continuity fact owned by this module. It
 *   covers the complete endpoint set, including HTTPS-only retirement, and
 *   retains the last published native/service EndpointId for key-loss/drift
 *   detection. No carrier owns or supplies an outer descriptor revision.
 *
 * Public and authenticated feature projections are derived from this one
 * composition. The public projection redacts direct-address hints; an
 * authenticated Home client may receive the full current descriptor. Home
 * login redemption does not carry a descriptor.
 */

export type HomeDescriptorPublicationFacts = Readonly<{
    homeServerIdentityId: string | null;
    canonicalServerUrl: string | undefined;
    /** Explicitly configured public server URL (actual ingress fact); null means none. */
    publicServerUrl: string | null;
    /** Explicit relocation revision floor, when present. */
    minimumOuterRevisionExclusive: number | null;
    persistedOuterRevisionOwner: HomeConnectionDescriptorContinuity | null;
    iroh: HomeIrohEndpointState;
    /** Home-configured Iroh relay URLs distributed as lowest-precedence defaults for Machines. */
    machineRelayUrls?: readonly string[];
}>;

/**
 * Resolves the Home's configured Iroh relay URLs for Machine distribution,
 * independent of whether the Home's own Iroh acceptor is active. Invalid relay
 * env configuration fails closed on `machineRelayUrls` only so ordinary HTTPS
 * Home descriptor publication continues unaffected.
 */
function resolveConfiguredMachineRelayUrls(env: ServerConfigEnv): readonly string[] | undefined {
    let relayConfig: ReturnType<typeof readHomeIrohEndpointConfigFromEnv>;
    try {
        relayConfig = readHomeIrohEndpointConfigFromEnv(env);
    } catch (error) {
        log(
            {
                module: "iroh",
                level: "warn",
                diagnostic: "home_machine_relay_urls_invalid",
                detail: error instanceof Error ? error.message : undefined,
            },
            "Ignoring invalid Home Iroh relay configuration for machineRelayUrls publication",
        );
        return undefined;
    }
    if (relayConfig.relayPolicy !== "automatic" || relayConfig.relayUrls.length === 0) {
        return undefined;
    }
    const sorted = [...relayConfig.relayUrls].sort();
    const parsed = IrohRelayUrlsV1Schema.safeParse(sorted);
    if (!parsed.success) {
        log(
            {
                module: "iroh",
                level: "warn",
                diagnostic: "home_machine_relay_urls_invalid",
            },
            "Ignoring Home Iroh relay URLs that failed protocol descriptor validation",
        );
        return undefined;
    }
    return parsed.data;
}

type RevisionOwnerState = Readonly<{
    revision: number;
    contentKey: string;
    irohEndpointId?: string;
}>;

let revisionOwner: RevisionOwnerState | null = null;
/** Last full descriptor committed by this process; public reads may only project this fact. */
let committedDescriptor: HomeConnectionDescriptorV1 | null = null;

/**
 * Durable continuity, refreshed before composition when multiple processes serve the Home.
 * `unreadable` is a fail-closed
 * terminal state: a corrupt durable record must never be replaced by a fresh first
 * revision, which would silently regress every already-adopted descriptor.
 */
type ContinuityPrime =
    | Readonly<{ status: "ready"; persisted: HomeConnectionDescriptorContinuity | null }>
    | Readonly<{ status: "unreadable" }>
    | Readonly<{ status: "transient" }>;

let continuityPrime: ContinuityPrime | null = null;
let continuityPrimeInFlight: Promise<ContinuityPrime> | null = null;
let supersededLocalContentKey: string | null = null;

/**
 * Non-poisoning serialization chain for the complete publication transaction:
 * endpoint observation, composition, revision allocation, durable commit,
 * in-memory commit, and projection. Serializing only file writes would let a
 * later observation allocate first and an older observation subsequently move
 * memory and disk to a higher revision carrying stale facts.
 */
let publicationTransactionChain: Promise<void> = Promise.resolve();
let pendingPublicationTransactions = 0;

function enqueuePublicationTransaction<T>(run: () => Promise<T>): Promise<T> {
    pendingPublicationTransactions += 1;
    const turn = publicationTransactionChain.then(run);
    publicationTransactionChain = turn.then(() => undefined, () => undefined);
    return turn.finally(() => {
        pendingPublicationTransactions = Math.max(0, pendingPublicationTransactions - 1);
    });
}

/** Test-only reset of the in-process monotonic revision owner. */
export function resetHomeConnectionDescriptorRevisionOwnerForTests(): void {
    revisionOwner = null;
    committedDescriptor = null;
    continuityPrime = null;
    continuityPrimeInFlight = null;
    supersededLocalContentKey = null;
    publicationTransactionChain = Promise.resolve();
    pendingPublicationTransactions = 0;
}

/**
 * Monotonic outer revision calculation. Production primes the in-process
 * state from the durable outer continuity fact before composing a descriptor.
 * Effective endpoint-set and pinned-identity changes publish a strictly greater revision. Only
 * an explicit relocation or legacy storage-transfer floor may raise the canonical outer frontier.
 */
function nextMonotonicOuterRevision(params: Readonly<{
    contentKey: string;
    irohEndpointId: string | undefined;
    minimumOuterRevisionExclusive: number | null;
}>): number | null {
    const lastRevision = revisionOwner?.revision ?? 0;
    const continuityChanged = revisionOwner?.contentKey !== params.contentKey
        || (revisionOwner?.irohEndpointId !== undefined && params.irohEndpointId === undefined);
    let revision = revisionOwner === null || continuityChanged
        ? lastRevision + 1
        : lastRevision;
    const floor = params.minimumOuterRevisionExclusive ?? 0;
    if (revision <= floor) revision = floor + 1;
    if (continuityChanged && revision <= lastRevision) revision = lastRevision + 1;
    return Number.isSafeInteger(revision) && revision > 0 ? revision : null;
}

function httpsEndpointFromIngress(publicServerUrl: string | null): Extract<HomeConnectionEndpointV1, { kind: "https" }> | null {
    if (!publicServerUrl) return null;
    const parsed = HomeConnectionEndpointV1Schema.safeParse({ kind: "https", url: publicServerUrl });
    return parsed.success && parsed.data.kind === "https" ? parsed.data : null;
}

/**
 * Composes the full-fidelity current descriptor from explicit facts, or
 * undefined when the Home can present no strict endpoint set.
 */
export function composeHomeConnectionDescriptor(
    facts: HomeDescriptorPublicationFacts,
): HomeConnectionDescriptorV1 | undefined {
    if (revisionOwner === null && facts.persistedOuterRevisionOwner) {
        revisionOwner = facts.persistedOuterRevisionOwner;
    }
    const iroh = facts.iroh.status === "active" && facts.iroh.snapshot ? facts.iroh.snapshot : null;
    const priorEndpointId = revisionOwner?.irohEndpointId;
    // An in-progress transition does not settle the carrier set. A settled
    // optional-carrier failure does: publish the remaining ingress without
    // retiring its pinned EndpointId, so ordinary Home access stays available
    // and recovery can rejoin only the original native identity.
    if (!iroh
        && facts.iroh.status !== "retired"
        && facts.iroh.status !== "unavailable"
        && facts.iroh.status !== "failed"
        && homeConnectionDescriptorContentKeyCarriesIroh(revisionOwner?.contentKey)) {
        return undefined;
    }
    if (iroh && priorEndpointId && priorEndpointId !== iroh.endpoint.endpointId) {
        return undefined;
    }
    const homeServerIdentityId = facts.homeServerIdentityId;
    if (!homeServerIdentityId) return undefined;
    const canonicalServerUrl = facts.canonicalServerUrl;
    if (!canonicalServerUrl) return undefined;

    const endpoints: HomeConnectionEndpointV1[] = [];
    const httpsEndpoint = httpsEndpointFromIngress(facts.publicServerUrl);
    if (httpsEndpoint) endpoints.push(httpsEndpoint);
    if (iroh) {
        endpoints.push({
            kind: "iroh",
            endpointId: iroh.endpoint.endpointId,
            ...(iroh.endpoint.relayUrls ? { relayUrls: iroh.endpoint.relayUrls } : {}),
            ...(iroh.endpoint.directAddresses ? { directAddresses: iroh.endpoint.directAddresses } : {}),
        });
    }
    if (endpoints.length === 0) return undefined;

    const machineRelayUrls = facts.machineRelayUrls && facts.machineRelayUrls.length > 0
        ? [...facts.machineRelayUrls].sort()
        : undefined;
    const contentKey = createHomeConnectionDescriptorContentKey({
        homeServerIdentityId,
        canonicalServerUrl,
        endpoints,
        ...(machineRelayUrls ? { machineRelayUrls } : {}),
    });
    // Only retirement withdraws an existing pin. A settled startup or cleanup failure retains it.
    const irohEndpointId = facts.iroh.status === "retired" ? undefined : iroh?.endpoint.endpointId ?? priorEndpointId;
    const revision = nextMonotonicOuterRevision({
        contentKey,
        irohEndpointId,
        minimumOuterRevisionExclusive: facts.minimumOuterRevisionExclusive,
    });
    if (revision === null) return undefined;
    const parsed = HomeConnectionDescriptorV1Schema.safeParse({
        v: 1,
        homeServerIdentityId,
        canonicalServerUrl,
        revision,
        endpoints,
        ...(machineRelayUrls ? { machineRelayUrls } : {}),
    });
    if (!parsed.success) return undefined;
    revisionOwner = { revision, contentKey, ...(irohEndpointId ? { irohEndpointId } : {}) };
    return parsed.data;
}

/**
 * Projects one composed descriptor for a visibility. The public projection
 * redacts direct-address hints and omits any Iroh endpoint that has no relay
 * URLs left to dial (ambient discovery is forbidden, so an endpoint with zero
 * direct addresses and zero relay URLs is unreachable). Both visibilities
 * require the descriptor to be bound to the stable Home identity this server
 * process advertises.
 */
function projectComposedHomeConnectionDescriptor(
    composed: HomeConnectionDescriptorV1 | undefined,
    facts: HomeDescriptorPublicationFacts,
    visibility: HomeConnectionDescriptorVisibility,
): HomeConnectionDescriptorV1 | undefined {
    if (!composed || composed.homeServerIdentityId !== facts.homeServerIdentityId) return undefined;
    return visibility === "authenticated" ? composed : withoutDirectAddresses(composed);
}

function withoutDirectAddresses(composed: HomeConnectionDescriptorV1): HomeConnectionDescriptorV1 | undefined {
    const publicEndpoints = composed.endpoints.flatMap((endpoint): HomeConnectionEndpointV1[] => {
        if (endpoint.kind !== "iroh") return [endpoint];
        if (!endpoint.relayUrls || endpoint.relayUrls.length === 0) return [];
        return [{
            kind: "iroh",
            endpointId: endpoint.endpointId,
            relayUrls: endpoint.relayUrls,
        }];
    });
    if (publicEndpoints.length === 0) return undefined;
    return {
        ...composed,
        endpoints: publicEndpoints,
    };
}

/** Networks a container engine or a virtual machine host makes inside this computer; no other device reaches them. */
const INTERNAL_NETWORK_NAME = /^(?:docker|podman|cni|veth|virbr|br-[0-9a-f]{12}$)/;

function withoutInternalNetworkAddresses(descriptor: HomeConnectionDescriptorV1): HomeConnectionDescriptorV1 {
    const reachable = new Set(Object.entries(networkInterfaces()).flatMap(([name, addresses]) =>
        INTERNAL_NETWORK_NAME.test(name) ? [] : (addresses ?? []).map(({ address }) => address)));
    return {
        ...descriptor,
        endpoints: descriptor.endpoints.map((endpoint) => {
            if (endpoint.kind !== "iroh" || !endpoint.directAddresses) return endpoint;
            // The system does not list a container network whose containers are stopped, so a private address counts
            // only when a real network carries it. A public one may be the router's and stays.
            const directAddresses = endpoint.directAddresses.filter((direct) => {
                const address = direct.slice(0, direct.lastIndexOf(":")).replace(/^\[|(?:%[^\]]*)?\]$/g, "");
                return reachable.has(address) || parseProviderIpAddress(address)?.locality === "public";
            });
            return directAddresses.length > 0 ? { ...endpoint, directAddresses } : endpoint;
        }),
    };
}

/**
 * What a link may carry (invitation, sign-in, password). The person who opens it is usually on another network, and
 * the Home's own network addresses (every local and container interface) only make the link long and its QR code
 * unreadable. When nothing else in the descriptor reaches the Home from another device, those of its real networks
 * stay. After sign-in the App replaces the link's descriptor with the authenticated one.
 */
export function projectHomeConnectionDescriptorForLink(descriptor: HomeConnectionDescriptorV1): HomeConnectionDescriptorV1 {
    const reduced = withoutDirectAddresses(descriptor);
    return reduced?.endpoints.some((endpoint) => endpoint.kind === "iroh" || !isLoopbackHostname(new URL(endpoint.url).hostname))
        ? reduced
        : withoutInternalNetworkAddresses(descriptor);
}

export type HomeConnectionDescriptorVisibility = "public" | "authenticated";

export class HomeConnectionDescriptorPublicationUnavailableError extends Error {
    readonly code = "home_connection_descriptor_publication_unavailable" as const;

    constructor() {
        super("Home connection descriptor publication is unavailable");
        this.name = "HomeConnectionDescriptorPublicationUnavailableError";
    }
}

/** Public projection of the composed descriptor: direct-address hints are redacted. */
export function resolvePublishedHomeConnectionDescriptor(
    facts: HomeDescriptorPublicationFacts,
): HomeConnectionDescriptorV1 | undefined {
    return projectComposedHomeConnectionDescriptor(composeHomeConnectionDescriptor(facts), facts, "public");
}

/**
 * Authenticated current-Home projection. It preserves every canonical endpoint
 * fact, but only when the descriptor is bound to the same stable Home identity
 * advertised by this server process.
 */
export function resolveAuthenticatedHomeConnectionDescriptor(
    facts: HomeDescriptorPublicationFacts,
): HomeConnectionDescriptorV1 | undefined {
    return projectComposedHomeConnectionDescriptor(composeHomeConnectionDescriptor(facts), facts, "authenticated");
}

async function primeDescriptorContinuity(
    store: HomeConnectionDescriptorContinuityStore,
    tx?: Tx,
    refresh = false,
): Promise<ContinuityPrime> {
    if (continuityPrime && (!refresh || continuityPrime.status === "unreadable")) return continuityPrime;
    continuityPrimeInFlight ??= store.read(tx)
        .then((persisted): ContinuityPrime => ({ status: "ready", persisted }))
        .catch((error): ContinuityPrime => {
            log(
                { module: "iroh", level: "warn", detail: error instanceof Error ? error.message : undefined },
                error instanceof HomeConnectionDescriptorContinuityMalformedError
                    ? "Home connection descriptor continuity is malformed; publishing no descriptor"
                    : "Home connection descriptor continuity is temporarily unavailable; publishing no descriptor",
            );
            return error instanceof HomeConnectionDescriptorContinuityMalformedError
                ? { status: "unreadable" }
                : { status: "transient" };
        })
        .then((prime) => {
            continuityPrimeInFlight = null;
            if (prime.status !== "transient") continuityPrime = prime;
            return prime;
        });
    return await continuityPrimeInFlight;
}

/**
 * The one production read path for the Home connection descriptor. It resolves
 * the current endpoint facts, reads the durable outer revision as needed,
 * and persists a changed revision before the descriptor is published.
 * Persisting first matters: handing out a revision that a restart cannot
 * reproduce would leave clients rejecting the Home's real descriptor as stale.
 */
export async function readHomeConnectionDescriptor(params: Readonly<{
    env?: ServerConfigEnv;
    /** Optional live environment resolver evaluated inside the serialized publication turn. */
    resolveEnv?: () => ServerConfigEnv | Promise<ServerConfigEnv>;
    continuityStore: HomeConnectionDescriptorContinuityStore;
    visibility: HomeConnectionDescriptorVisibility;
    tx?: Tx;
    /** Narrow injected Iroh lifecycle boundary; production reads the live owner. */
    resolveIrohEndpointState?: () => HomeIrohEndpointState | Promise<HomeIrohEndpointState>;
}>): Promise<HomeConnectionDescriptorV1 | undefined> {
    return await enqueuePublicationTransaction(async () => {
        return await readHomeConnectionDescriptorTransaction(params, false);
    });
}

function matchesPublishedDescriptor(
    descriptor: HomeConnectionDescriptorV1,
    continuity: HomeConnectionDescriptorContinuity,
    identity: string | null,
    canonicalServerUrl: string | undefined,
    httpsUrl: string | undefined,
): boolean {
    return descriptor.endpoints.find((endpoint) => endpoint.kind === "https")?.url === httpsUrl
        && descriptor.revision === continuity.revision
        && descriptor.homeServerIdentityId === identity
        && descriptor.canonicalServerUrl === canonicalServerUrl
        && createHomeConnectionDescriptorContentKey(descriptor) === continuity.contentKey;
}

/** Only a follower whose Home advertises Iroh needs the holder's copy. */
function followerIrohContinuity(
    follower: boolean,
    continuity: HomeConnectionDescriptorContinuity | null,
): HomeConnectionDescriptorContinuity | null {
    return follower && continuity && homeConnectionDescriptorContentKeyCarriesIroh(continuity.contentKey)
        ? continuity
        : null;
}

async function readFollowerPublishedDescriptor(
    store: HomeConnectionDescriptorContinuityStore,
    continuity: HomeConnectionDescriptorContinuity,
    identity: string | null,
    canonicalServerUrl: string | undefined,
    httpsUrl: string | undefined,
    tx?: Tx,
): Promise<HomeConnectionDescriptorV1 | null | undefined> {
    // Only absence allows HTTPS recovery. An unreadable or mismatched copy
    // could still belong to a holder and must not trigger publication.
    try {
        const descriptor = await store.readPublishedDescriptor?.(tx) ?? null;
        if (descriptor === null) return null;
        return matchesPublishedDescriptor(descriptor, continuity, identity, canonicalServerUrl, httpsUrl)
            ? descriptor
            : undefined;
    } catch {
        return undefined;
    }
}

function projectMatchingCommittedDescriptor(
    continuity: HomeConnectionDescriptorContinuity,
    identity: string,
    canonicalServerUrl: string,
    httpsUrl: string | undefined,
): HomeConnectionDescriptorV1 | undefined {
    if (!committedDescriptor
        || !matchesPublishedDescriptor(committedDescriptor, continuity, identity, canonicalServerUrl, httpsUrl)) {
        return undefined;
    }
    return projectComposedHomeConnectionDescriptor(committedDescriptor, {
        homeServerIdentityId: identity,
        canonicalServerUrl,
        publicServerUrl: null,
        minimumOuterRevisionExclusive: null,
        persistedOuterRevisionOwner: continuity,
        iroh: { status: "unavailable", snapshot: null, failureReason: null },
    }, "public");
}

/**
 * Read-only public projection. A public feature probe must never allocate a
 * revision or write continuity. Followers read the holder's matching Iroh
 * publication. Other reads project only local facts that match continuity.
 */
export async function readCommittedHomeConnectionDescriptor(params: Readonly<{
    env?: ServerConfigEnv;
    continuityStore: HomeConnectionDescriptorContinuityStore;
    resolveIrohEndpointState?: () => HomeIrohEndpointState | Promise<HomeIrohEndpointState>;
}>): Promise<HomeConnectionDescriptorV1 | undefined> {
    let continuity: HomeConnectionDescriptorContinuity | null;
    try {
        continuity = await params.continuityStore.read();
    } catch (error) {
        log(
            {
                module: "iroh",
                level: "warn",
                diagnostic: "home_connection_descriptor_continuity_read_failed",
                detail: error instanceof Error ? error.message : undefined,
            },
            "Public Home connection descriptor omitted: continuity read failed",
        );
        return undefined;
    }
    if (!continuity) return undefined;
    const env = params.env ?? process.env;
    const identity = readCachedServerIdentityIdForHotPath(env);
    const canonicalServerUrl = resolveConfiguredCanonicalServerUrl(env);
    if (!identity || !canonicalServerUrl) return undefined;
    const https = httpsEndpointFromIngress(resolveConfiguredPublicServerUrl(env) ?? null);
    const httpsUrl = https?.url;
    const sharedIroh = followerIrohContinuity(readHomeIrohTopology(env) === "follower", continuity);
    if (sharedIroh) {
        const saved = await readFollowerPublishedDescriptor(params.continuityStore, sharedIroh, identity, canonicalServerUrl, httpsUrl);
        return saved ? withoutDirectAddresses(saved) : undefined;
    }
    const cachedProjection = projectMatchingCommittedDescriptor(continuity, identity, canonicalServerUrl, httpsUrl);
    if (cachedProjection) return cachedProjection;

    const iroh = await (params.resolveIrohEndpointState ? params.resolveIrohEndpointState() : getHomeIrohEndpointState());
    const activeIroh = iroh.status === "active" && iroh.snapshot ? iroh.snapshot : null;
    const endpoints: HomeConnectionEndpointV1[] = [];
    if (https) endpoints.push(https);
    if (activeIroh) endpoints.push({ kind: "iroh", ...activeIroh.endpoint });
    if (endpoints.length === 0) return undefined;
    const machineRelayUrls = resolveConfiguredMachineRelayUrls(env);
    const contentKey = createHomeConnectionDescriptorContentKey({
        homeServerIdentityId: identity,
        canonicalServerUrl,
        endpoints,
        ...(machineRelayUrls ? { machineRelayUrls } : {}),
    });
    if (contentKey !== continuity.contentKey) {
        // Never write continuity from a public probe. If a server-owned publication
        // is already in flight (for example, triggered by an active endpoint state
        // change observed above), await its commit and project the committed result.
        let awaitedInFlightPublication = false;
        if (pendingPublicationTransactions > 0) {
            awaitedInFlightPublication = true;
            for (let attempt = 0; attempt < 2 && pendingPublicationTransactions > 0; attempt += 1) {
                await publicationTransactionChain;
            }
            try {
                const refreshedContinuity = await params.continuityStore.read();
                if (refreshedContinuity) {
                    const refreshedProjection = projectMatchingCommittedDescriptor(
                        refreshedContinuity,
                        identity,
                        canonicalServerUrl,
                        httpsUrl,
                    );
                    if (refreshedProjection) return refreshedProjection;
                    continuity = refreshedContinuity;
                }
            } catch (error) {
                log(
                    {
                        module: "iroh",
                        level: "warn",
                        diagnostic: "home_connection_descriptor_continuity_read_failed",
                        detail: error instanceof Error ? error.message : undefined,
                    },
                    "Public Home connection descriptor omitted: continuity re-read failed after in-flight publication",
                );
                return undefined;
            }
        }
        log(
            {
                module: "iroh",
                level: "warn",
                diagnostic: "home_connection_descriptor_continuity_mismatch",
                continuityRevision: continuity.revision,
                continuityCarriesIroh: homeConnectionDescriptorContentKeyCarriesIroh(continuity.contentKey),
                observedCarriesIroh: activeIroh !== null,
                irohStatus: iroh.status,
                hasCommittedDescriptor: committedDescriptor !== null,
                committedRevision: committedDescriptor?.revision ?? null,
                awaitedInFlightPublication,
            },
            "Public Home connection descriptor omitted: current endpoint facts do not match committed continuity",
        );
        return undefined;
    }
    const parsed = HomeConnectionDescriptorV1Schema.safeParse({
        v: 1,
        homeServerIdentityId: identity,
        canonicalServerUrl,
        revision: continuity.revision,
        endpoints,
        ...(machineRelayUrls ? { machineRelayUrls } : {}),
    });
    return parsed.success
        ? projectComposedHomeConnectionDescriptor(parsed.data, {
            homeServerIdentityId: identity,
            canonicalServerUrl,
            publicServerUrl: null,
            minimumOuterRevisionExclusive: null,
            persistedOuterRevisionOwner: continuity,
            iroh,
        }, "public")
        : undefined;
}

/**
 * Required authenticated read for security-sensitive issuance/bootstrap paths.
 * An authoritative absence still returns undefined (the runtime is not acting
 * as a Home); continuity or publication failures throw a typed retryable error.
 */
export async function readRequiredAuthenticatedHomeConnectionDescriptor(params: Readonly<{
    env?: ServerConfigEnv;
    continuityStore: HomeConnectionDescriptorContinuityStore;
    tx?: Tx;
    resolveIrohEndpointState?: () => HomeIrohEndpointState | Promise<HomeIrohEndpointState>;
}>): Promise<HomeConnectionDescriptorV1 | undefined> {
    return await enqueuePublicationTransaction(async () => {
        return await readHomeConnectionDescriptorTransaction({
            ...params,
            visibility: "authenticated",
        }, true);
    });
}

/**
 * Final credential-destination observation after required publication has
 * prepared native status and durable continuity outside the DB transaction.
 * The holder checks live lifecycle facts. A follower checks the shared
 * publication in the token transaction. Neither path polls native status or
 * does file IO.
 */
export async function readPreparedHomeCredentialDestination(params: Readonly<{
    env: ServerConfigEnv;
    prepared: HomeConnectionDescriptorV1;
    continuityStore?: HomeConnectionDescriptorContinuityStore;
    tx?: Tx;
}>): Promise<HomeConnectionDescriptorV1 | undefined> {
    const identity = readCachedServerIdentityIdForHotPath(params.env);
    const canonicalServerUrl = resolveConfiguredCanonicalServerUrl(params.env);
    const follower = readHomeIrohTopology(params.env) === "follower";
    const https = httpsEndpointFromIngress(resolveConfiguredPublicServerUrl(params.env) ?? null);
    let continuity: HomeConnectionDescriptorContinuity | null = null;
    if (follower && params.continuityStore) {
        continuity = await params.continuityStore.read(params.tx);
        const sharedIroh = followerIrohContinuity(follower, continuity);
        if (sharedIroh) {
            const saved = await readFollowerPublishedDescriptor(
                params.continuityStore, sharedIroh, identity, canonicalServerUrl, https?.url, params.tx,
            );
            if (!saved) throw new HomeConnectionDescriptorPublicationUnavailableError();
            return saved;
        }
    }
    if (continuityPrime?.status !== "ready" || !revisionOwner || supersededLocalContentKey) {
        throw new HomeConnectionDescriptorPublicationUnavailableError();
    }
    if (!identity || !canonicalServerUrl) return undefined;
    const iroh = readHomeIrohEndpointLifecycleState();
    if (params.prepared.endpoints.some(endpoint => endpoint.kind === "iroh")
        && iroh.status !== "active" && iroh.status !== "retired") {
        throw new HomeConnectionDescriptorPublicationUnavailableError();
    }
    const endpoints: HomeConnectionEndpointV1[] = [];
    if (https) endpoints.push(https);
    if (iroh.status === "active" && iroh.snapshot) endpoints.push({ kind: "iroh", ...iroh.snapshot.endpoint });
    const machineRelayUrls = resolveConfiguredMachineRelayUrls(params.env);
    const descriptor = HomeConnectionDescriptorV1Schema.safeParse({
        v: 1, homeServerIdentityId: identity, canonicalServerUrl,
        revision: continuity?.revision ?? params.prepared.revision, endpoints,
        ...(machineRelayUrls ? { machineRelayUrls } : {}),
    });
    if (!descriptor.success) return undefined;
    if (follower && (!continuity || !matchesPublishedDescriptor(descriptor.data, continuity, identity, canonicalServerUrl, https?.url))) {
        throw new HomeConnectionDescriptorPublicationUnavailableError();
    }
    return descriptor.data;
}

/**
 * Commits a relocation destination's exact outer descriptor before the
 * stopped destination reports materialization success. The endpoint owner
 * supplies only facts; this publisher alone applies the source revision floor
 * and persists the resulting descriptor generation.
 */
export async function reserveRelocatedHomeConnectionDescriptor(params: Readonly<{
    env: ServerConfigEnv;
    continuityStore: HomeConnectionDescriptorContinuityStore;
    minimumOuterRevisionExclusive: number;
    irohEndpoint: IrohEndpointDescriptorV1 | null;
}>): Promise<HomeConnectionDescriptorV1> {
    const canonicalServerUrl = resolveConfiguredCanonicalServerUrl(params.env);
    if (!canonicalServerUrl) throw new HomeConnectionDescriptorPublicationUnavailableError();
    let homeServerIdentityId: string;
    try {
        homeServerIdentityId = await getOrCreateServerIdentityId(params.env);
    } catch {
        throw new HomeConnectionDescriptorPublicationUnavailableError();
    }
    // This explicit stopped relocation selects the destination's carrier set.
    // A null endpoint explicitly retires the native identity. Ordinary carrier
    // failures only withdraw its route and keep the pinned identity recoverable.
    const iroh: HomeIrohEndpointState = params.irohEndpoint ? {
        status: "active",
        snapshot: { endpoint: params.irohEndpoint },
        failureReason: null,
    } : { status: "retired", snapshot: null, failureReason: null };
    const descriptor = await enqueuePublicationTransaction(async () => await readHomeConnectionDescriptorTransaction({
        env: params.env,
        continuityStore: params.continuityStore,
        visibility: "authenticated",
        resolveIrohEndpointState: () => iroh,
        publicationIdentity: { homeServerIdentityId, canonicalServerUrl },
        minimumOuterRevisionExclusive: params.minimumOuterRevisionExclusive,
    }, true));
    if (!descriptor) throw new HomeConnectionDescriptorPublicationUnavailableError();
    return descriptor;
}

function commitDescriptorAndProject(
    composed: HomeConnectionDescriptorV1,
    committedRevision: number,
    facts: HomeDescriptorPublicationFacts,
    visibility: HomeConnectionDescriptorVisibility,
): HomeConnectionDescriptorV1 | undefined {
    const committed = committedRevision === composed.revision
        ? composed
        : { ...composed, revision: committedRevision };
    if (committed.homeServerIdentityId === facts.homeServerIdentityId) {
        committedDescriptor = committed;
    }
    return projectComposedHomeConnectionDescriptor(committed, facts, visibility);
}

async function readHomeConnectionDescriptorTransaction(params: Readonly<{
    env?: ServerConfigEnv;
    resolveEnv?: () => ServerConfigEnv | Promise<ServerConfigEnv>;
    continuityStore: HomeConnectionDescriptorContinuityStore;
    visibility: HomeConnectionDescriptorVisibility;
    tx?: Tx;
    resolveIrohEndpointState?: () => HomeIrohEndpointState | Promise<HomeIrohEndpointState>;
    publicationIdentity?: Readonly<{ homeServerIdentityId: string; canonicalServerUrl: string }>;
    minimumOuterRevisionExclusive?: number;
}>, required: boolean): Promise<HomeConnectionDescriptorV1 | undefined> {
    const env = params.resolveEnv ? await params.resolveEnv() : (params.env ?? process.env);
    // Stopped relocation reserves an explicit destination. Ordinary publication
    // follows the serving process's configured Iroh ownership.
    const topology = params.publicationIdentity === undefined ? readHomeIrohTopology(env) : "standalone";
    const follower = topology === "follower";
    const shared = topology !== "standalone";
    const [iroh, prime] = await Promise.all([
        params.resolveIrohEndpointState ? params.resolveIrohEndpointState() : getHomeIrohEndpointState(),
        primeDescriptorContinuity(params.continuityStore, params.tx, shared),
    ]);
    if (prime.status !== "ready") {
        if (required) throw new HomeConnectionDescriptorPublicationUnavailableError();
        return undefined;
    }

    const machineRelayUrls = resolveConfiguredMachineRelayUrls(env);
    const facts: HomeDescriptorPublicationFacts = {
        homeServerIdentityId: params.publicationIdentity?.homeServerIdentityId
            ?? readCachedServerIdentityIdForHotPath(env),
        canonicalServerUrl: params.publicationIdentity?.canonicalServerUrl
            ?? resolveConfiguredCanonicalServerUrl(env),
        publicServerUrl: resolveConfiguredPublicServerUrl(env) ?? null,
        minimumOuterRevisionExclusive: params.minimumOuterRevisionExclusive ?? null,
        persistedOuterRevisionOwner: prime.persisted,
        iroh,
        ...(machineRelayUrls ? { machineRelayUrls } : {}),
    };
    const sharedIroh = followerIrohContinuity(follower, prime.persisted);
    if (sharedIroh) {
        const saved = await readFollowerPublishedDescriptor(
            params.continuityStore, sharedIroh, facts.homeServerIdentityId, facts.canonicalServerUrl,
            httpsEndpointFromIngress(facts.publicServerUrl)?.url, params.tx,
        );
        if (saved !== null) {
            if (!saved && required) throw new HomeConnectionDescriptorPublicationUnavailableError();
            return projectComposedHomeConnectionDescriptor(saved, facts, params.visibility);
        }
    }

    // The first transaction after restart has the same committed predecessor
    // in durable continuity even though the process-local frontier is empty.
    // Required readers must not classify its unavailable Iroh endpoint as an
    // authoritative absence of Home service.
    const previouslyCommittedOwner = shared ? prime.persisted : revisionOwner ?? prime.persisted;
    revisionOwner = previouslyCommittedOwner;
    const composed = composeHomeConnectionDescriptor(facts);
    const candidateOwner = revisionOwner;
    // Composition calculates against the committed frontier, but the new
    // in-memory frontier becomes visible only after its durable write lands.
    revisionOwner = previouslyCommittedOwner;
    if (!composed && topology === "holder" && iroh.status === "retired") {
        // Retirement without HTTPS cannot compose a replacement. Withdraw the
        // saved descriptor while retaining the existing continuity semantics.
        try {
            await params.continuityStore.clearPublishedDescriptor?.(params.tx);
        } catch {
            log({ module: "iroh", level: "warn" }, "Home connection descriptor withdrawal failed");
            if (required) throw new HomeConnectionDescriptorPublicationUnavailableError();
        }
    }
    if (
        required
        && !composed
        && iroh.status !== "retired"
        && homeConnectionDescriptorContentKeyCarriesIroh(previouslyCommittedOwner?.contentKey)
    ) {
        throw new HomeConnectionDescriptorPublicationUnavailableError();
    }
    if (composed && candidateOwner) {
        // A live follower with superseded local facts must let the winner
        // stand. The holder and HTTPS recovery from a missing copy can retry.
        const canRetrySuperseded = topology === "holder" || sharedIroh !== null;
        if (follower && !canRetrySuperseded && prime.persisted && prime.persisted.contentKey !== candidateOwner.contentKey
            && committedDescriptor && createHomeConnectionDescriptorContentKey(committedDescriptor) === candidateOwner.contentKey) {
            if (required) throw new HomeConnectionDescriptorPublicationUnavailableError();
            return undefined;
        }
        const holderDescriptor = topology === "holder" && homeConnectionDescriptorContentKeyCarriesIroh(candidateOwner.contentKey)
            ? composed
            : undefined;
        try {
            if (!canRetrySuperseded && supersededLocalContentKey === candidateOwner.contentKey) {
                const current = follower ? prime.persisted : await params.continuityStore.read(params.tx);
                if (!current) {
                    if (required) throw new HomeConnectionDescriptorPublicationUnavailableError();
                    return undefined;
                }
                continuityPrime = { status: "ready", persisted: current };
                revisionOwner = current;
                if (current.contentKey !== candidateOwner.contentKey) {
                    if (required) throw new HomeConnectionDescriptorPublicationUnavailableError();
                    return undefined;
                }
                supersededLocalContentKey = null;
                return commitDescriptorAndProject(composed, current.revision, facts, params.visibility);
            }
            const result = await params.continuityStore.write(candidateOwner, params.tx, holderDescriptor);
            continuityPrime = { status: "ready", persisted: result.continuity };
            if (result.status === "superseded" && result.continuity.contentKey !== candidateOwner.contentKey) {
                revisionOwner = result.continuity;
                supersededLocalContentKey = candidateOwner.contentKey;
                if (required) throw new HomeConnectionDescriptorPublicationUnavailableError();
                return undefined;
            }
            revisionOwner = result.continuity;
            supersededLocalContentKey = null;
            return commitDescriptorAndProject(composed, result.continuity.revision, facts, params.visibility);
        } catch (error) {
            if (error instanceof HomeConnectionDescriptorContinuityMalformedError) {
                continuityPrime = { status: "unreadable" };
            }
            log(
                { module: "iroh", level: "warn", detail: error instanceof Error ? error.message : undefined },
                "Home connection descriptor continuity commit failed; publishing no descriptor",
            );
            if (required) throw new HomeConnectionDescriptorPublicationUnavailableError();
            return undefined;
        }
    }
    revisionOwner = candidateOwner;
    if (!composed && !follower) committedDescriptor = null;
    return projectComposedHomeConnectionDescriptor(composed, facts, params.visibility);
}
