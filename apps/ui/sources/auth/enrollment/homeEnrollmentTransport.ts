import { AccountDirectoryHomeConnectionDescriptorV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { HomeCarrierPolicyError } from '@happier-dev/cli-common/homeEnrollment';
import {
    HomeApplicationOriginV1Schema,
    HomeConnectionDescriptorV1Schema,
    type HomeConnectionDescriptorV1,
    type HomeCredentialDestinationSelectionV1,
} from '@happier-dev/protocol/auth/accountDirectory';
import { HttpsOrLoopbackApplicationOriginV1Schema, isHomeApplicationTransportDowngrade } from '@happier-dev/protocol/auth/homeApplicationOriginV1';
import { createHomeAddressMismatchFailure, isHomeIdentityMismatch } from '@/auth/flows/authenticationFailure';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { normalizeAccountDirectoryEndpoint } from '@/sync/domains/accountDirectory/accountDirectoryEndpoint';
import { isSelectedHomeConnectionAddress } from '@/sync/domains/server/homeAddressSelection';
import { buildHomeConnectionDescriptorForProfile, getSavedHomeConnectionAddress, getSavedHomeConnectionSnapshot, getServerProfileById, resolveAccountServiceOperationAddress, resolveLinkOnlyHomeDescriptor, resolveServerProfileForPortableIdentity } from '@/sync/domains/server/serverProfiles';
import { isLoopbackServerUrl } from '@/sync/domains/server/url/serverUrlClassification';
import { createServerFetchAtEndpoint, type ServerResponseRequest } from '@/sync/http/client';
import { HomeCarrierAuthenticationRefusal, ServerScopedTransportUnavailableError, type HomeCarrier } from '@/sync/runtime/homeCarrier';
import { acquireEligibleHomeCarrier, readHomeApplicationCarrierEligibility, type HomeCarrierAcquisitionInput } from '@/sync/runtime/homeCarrierPolicy';
import type { IrohHomeTunnelVerification } from '@/sync/runtime/nativeIrohTunnels/types';
import { HappyError } from '@/utils/errors/errors';
import { waitForRuntimeActive } from '@/utils/runtime/isRuntimeActive';
import { prepareHomeClientCertificateEndpoint, type PreparedHomeCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';
import { HomeClientCertificateTransportError, readHomeClientCertificateFailure, type HomeClientCertificateRepair } from '@/sync/runtime/homeClientCertificates/types';

const HOME_ENROLLMENT_TRANSPORT_FAILURE_REASONS = [
    'no_approved_application_origin',
    'iroh_transport_unavailable',
    'relays_missing',
    'iroh_transport_failed_closed',
    'client_certificate',
] as const;

export type HomeEnrollmentTransportFailureReason = typeof HOME_ENROLLMENT_TRANSPORT_FAILURE_REASONS[number];

export function readHomeEnrollmentTransportFailure(error: unknown): HomeEnrollmentTransportFailureReason | undefined {
    if (error instanceof HappyError) {
        return HOME_ENROLLMENT_TRANSPORT_FAILURE_REASONS.find(reason => reason === error.code);
    }
    return undefined;
}

export type HomeEnrollmentTransport = Readonly<{
    descriptor: HomeConnectionDescriptorV1;
    canonicalServerUrl: string;
    homeServerIdentityId: string;
    endpointUrl: string;
    /** URL-addressable transport origin; null when a semantic carrier owns bytes. */
    runtimeOrigin: string | null;
    carrier: 'https' | 'iroh';
    /** Exact descriptor destination authenticated by the selected carrier, when this resolver owns that proof. */
    authenticatedCredentialDestination: HomeCredentialDestinationSelectionV1 | null;
    /** Semantic carrier for browser Iroh, where no loopback runtime origin exists. */
    homeCarrier?: HomeCarrier | null;
    certificateEndpoint?: PreparedHomeCertificateEndpoint;
    createRequest: (options?: Readonly<{
        serverId?: string | null;
        credentials?: AuthCredentials | null;
    }>) => ServerResponseRequest;
    /** Release the selected carrier. Idempotent; HTTPS owns no runtime resource. */
    close: () => Promise<void>;
}>;

export type HomeEnrollmentTransportResolution =
    | Readonly<{ ok: true; transport: HomeEnrollmentTransport }>
    | Readonly<{
        ok: false;
        homeServerIdentityId: string;
        reason: HomeEnrollmentTransportFailureReason;
        certificateRepair?: HomeClientCertificateRepair;
        cause?: HomeCarrierPolicyError | HomeCarrierAuthenticationRefusal;
    }>;

/**
 * Transport-only descriptor for a Home this device has already established by URL and
 * pinned identity, used when the Home itself publishes no outer connection descriptor.
 *
 * A Home reachable only over loopback HTTP publishes none: the server emits an application
 * endpoint only for an explicitly configured HTTPS ingress
 * (`apps/server/sources/app/features/homeConnectionDescriptorPublication.ts`), while the CLI
 * still issues identity-bearing URL-only pairing links for exactly those Homes. Without this,
 * such a link can never be approved even by the browser that is signed into that Home.
 *
 * These are this device's own connection facts, never a shareable claim — the result is used
 * for one request and must never be persisted onto a profile or advertised to another device,
 * which is why the profile owner still refuses to synthesize a descriptor of its own. The
 * revision is the local floor rather than a published one, and an origin the Home application
 * policy does not approve yields null instead of a forged endpoint.
 */
export function buildEstablishedHomeTransportDescriptor(params: Readonly<{
    canonicalServerUrl: string;
    homeServerIdentityId: string;
}>): HomeConnectionDescriptorV1 | null {
    const canonicalServerUrl = String(params.canonicalServerUrl ?? '').trim().replace(/\/+$/, '');
    if (!canonicalServerUrl) return null;
    const parsed = HomeConnectionDescriptorV1Schema.safeParse({
        v: 1,
        homeServerIdentityId: params.homeServerIdentityId,
        canonicalServerUrl,
        revision: 1,
        endpoints: [{ kind: 'https', url: canonicalServerUrl }],
    });
    return parsed.success ? parsed.data : null;
}

function approvedApplicationOrigin(rawUrl: string): string | null {
    const parsed = HomeApplicationOriginV1Schema.safeParse(rawUrl);
    return parsed.success
        ? new URL(parsed.data).toString().replace(/\/+$/, '')
        : null;
}

/**
 * Canonical application transport for one immutable Home descriptor. It selects an approved
 * descriptor endpoint or acquires Lane06's verified lifecycle-neutral Iroh origin, while the
 * stable canonical URL remains the request identity/audience in either case.
 */
export async function resolveHomeEnrollmentTransport(
    descriptor: HomeConnectionDescriptorV1,
    options: Readonly<{
        runtimeOrigin?: string | null;
        runtimeCarrier?: 'https' | 'iroh';
        /** Already verified by the caller's exact Home connection; its owner retains the lease. */
        homeCarrier?: HomeCarrier | null;
        verification?: IrohHomeTunnelVerification;
        certificateScope?: 'home' | 'accountService';
        directoryEnrollment?: true;
        applicationOriginFromDescriptor?: true;
        certificate?: HomeCarrierAcquisitionInput['certificate'];
    }> = {},
): Promise<HomeEnrollmentTransportResolution> {
    if (options.directoryEnrollment && !AccountDirectoryHomeConnectionDescriptorV1Schema.safeParse(descriptor).success) {
        return { ok: false, homeServerIdentityId: descriptor.homeServerIdentityId, reason: 'no_approved_application_origin' };
    }
    const canonicalEndpointUrl = approvedApplicationOrigin(descriptor.canonicalServerUrl);
    const irohEndpoint = descriptor.endpoints.find((endpoint) => endpoint.kind === 'iroh') ?? null;
    const runtimeCarrier = options.runtimeCarrier ?? (irohEndpoint ? 'iroh' : 'https');
    if (options.runtimeOrigin) {
        const strictRuntime = runtimeCarrier === 'iroh' || options.directoryEnrollment || options.certificateScope === 'accountService';
        if (strictRuntime ? !HttpsOrLoopbackApplicationOriginV1Schema.safeParse(options.runtimeOrigin).success
            : isHomeApplicationTransportDowngrade(descriptor.canonicalServerUrl, options.runtimeOrigin)) {
            const profile = strictRuntime ? null : getServerProfileById(descriptor.homeServerIdentityId);
            if (!profile || !isSelectedHomeConnectionAddress(profile, options.runtimeOrigin)) {
                return { ok: false, homeServerIdentityId: descriptor.homeServerIdentityId, reason: 'no_approved_application_origin' };
            }
        }
    }
    const resolvedRuntimeOrigin = options.runtimeOrigin
        ? approvedApplicationOrigin(options.runtimeOrigin)
        : null;
    if ((resolvedRuntimeOrigin || options.homeCarrier)
        && readHomeApplicationCarrierEligibility() === 'standard_only'
        && (options.homeCarrier || (options.runtimeCarrier ?? (irohEndpoint ? 'iroh' : 'https')) === 'iroh')) {
        return { ok: false, homeServerIdentityId: descriptor.homeServerIdentityId, reason: 'iroh_transport_unavailable' };
    }

    let endpointUrl: string | null = null;
    let runtimeOrigin: string | null = null;
    let carrier: 'https' | 'iroh' = 'https';
    let authenticatedCredentialDestination: HomeCredentialDestinationSelectionV1 | null = null;
    let homeCarrier: HomeCarrier | null = null;
    let close = async (): Promise<void> => {};

    if (options.homeCarrier) {
        endpointUrl = canonicalEndpointUrl;
        homeCarrier = options.homeCarrier;
        carrier = 'iroh';
        authenticatedCredentialDestination = { kind: 'iroh', endpointId: homeCarrier.endpointId };
    } else if (resolvedRuntimeOrigin) {
        endpointUrl = canonicalEndpointUrl;
        runtimeOrigin = resolvedRuntimeOrigin;
        carrier = runtimeCarrier;
        if (carrier === 'https') {
            authenticatedCredentialDestination = { kind: 'https', applicationUrl: resolvedRuntimeOrigin };
        }
    } else if (canonicalEndpointUrl) {
        const acquired = await acquireEligibleHomeCarrier({
            descriptor,
            verification: options.verification ?? { kind: 'enrollment' },
            ...(options.certificateScope ? { certificateScope: options.certificateScope } : {}),
            certificate: options.certificate,
            directoryEnrollment: options.directoryEnrollment,
            applicationOriginFromDescriptor: options.applicationOriginFromDescriptor,
        });
        if (acquired.kind === 'fail_closed' || acquired.kind === 'unavailable') {
            if (acquired.kind === 'fail_closed' && acquired.certificateRepair) {
                return {
                    ok: false, homeServerIdentityId: descriptor.homeServerIdentityId, reason: 'client_certificate',
                    certificateRepair: acquired.certificateRepair,
                };
            }
            const cause = acquired.error instanceof HomeCarrierAuthenticationRefusal
                || (acquired.error instanceof HomeCarrierPolicyError && isHomeIdentityMismatch(acquired.error))
                ? acquired.error : undefined;
            return {
                ok: false,
                homeServerIdentityId: descriptor.homeServerIdentityId,
                reason: acquired.kind === 'unavailable' ? acquired.reason ?? 'iroh_transport_unavailable'
                    : acquired.fallbackAllowed ? 'iroh_transport_unavailable' : 'iroh_transport_failed_closed',
                ...(cause ? { cause } : {}),
            };
        }
        endpointUrl = canonicalEndpointUrl;
        if (acquired.kind === 'https') {
            runtimeOrigin = acquired.runtimeOrigin;
            authenticatedCredentialDestination = {
                kind: 'https',
                applicationUrl: acquired.runtimeOrigin,
            };
        } else if (acquired.kind === 'browser_iroh') {
            homeCarrier = acquired.carrier;
            carrier = 'iroh';
            close = acquired.release;
            authenticatedCredentialDestination = {
                kind: 'iroh',
                endpointId: acquired.carrier.endpointId,
            };
        } else {
            runtimeOrigin = approvedApplicationOrigin(acquired.lease.runtimeOrigin);
            carrier = 'iroh';
            close = acquired.release;
            if (!runtimeOrigin || !HttpsOrLoopbackApplicationOriginV1Schema.safeParse(runtimeOrigin).success) {
                await close().catch(() => {});
                return {
                    ok: false,
                    homeServerIdentityId: descriptor.homeServerIdentityId,
                    reason: 'iroh_transport_failed_closed',
                };
            }
            authenticatedCredentialDestination = {
                kind: 'iroh',
                endpointId: acquired.lease.endpointId,
            };
        }
    }

    if (!endpointUrl || (!runtimeOrigin && !homeCarrier)) {
        return {
            ok: false,
            homeServerIdentityId: descriptor.homeServerIdentityId,
            reason: irohEndpoint
                ? 'iroh_transport_unavailable'
                : 'no_approved_application_origin',
        };
    }

    let certificateEndpoint: PreparedHomeCertificateEndpoint | null = null;
    // Every HTTPS route carries this device's certificate for the Home, whether or not the caller expects one.
    if (authenticatedCredentialDestination?.kind === 'https') {
        const address = authenticatedCredentialDestination.applicationUrl;
        try {
            certificateEndpoint = await prepareHomeClientCertificateEndpoint(address, options.certificate?.attempt, options.certificate?.signal, options.certificateScope);
        } catch (error) {
            const failure = readHomeClientCertificateFailure(error);
            if (!failure) throw error;
            return {
                ok: false, homeServerIdentityId: descriptor.homeServerIdentityId, reason: 'client_certificate',
                certificateRepair: { address, failure },
            };
        }
    } else if (options.certificate?.attempt) {
        await close().catch(() => {});
        return { ok: false, homeServerIdentityId: descriptor.homeServerIdentityId, reason: 'no_approved_application_origin' };
    }
    const transport: HomeEnrollmentTransport = {
        descriptor,
        canonicalServerUrl: descriptor.canonicalServerUrl,
        homeServerIdentityId: descriptor.homeServerIdentityId,
        endpointUrl,
        runtimeOrigin,
        carrier,
        authenticatedCredentialDestination,
        homeCarrier,
        ...(certificateEndpoint ? { certificateEndpoint } : {}),
        createRequest: (requestOptions = {}) => {
            const serverId = requestOptions.serverId === undefined
                ? descriptor.homeServerIdentityId
                : requestOptions.serverId;
            return createServerFetchAtEndpoint({
                endpointUrl,
                ...(runtimeOrigin ? { runtimeOrigin } : {}),
                ...(homeCarrier ? { homeCarrier } : {}),
                ...(certificateEndpoint ? { certificateEndpoint } : {}),
                ...(serverId ? { serverId } : {}),
                ...('credentials' in requestOptions ? { credentials: requestOptions.credentials } : {}),
            });
        },
        close: certificateEndpoint ? certificateEndpoint.endpoint.release : close,
    };
    return { ok: true, transport };
}

export type HomeAuthenticationTransport = Readonly<{
    runtimeOrigin?: string | null;
    homeCarrier?: HomeCarrier;
    certificateEndpoint?: PreparedHomeCertificateEndpoint;
}>;

type HomeAuthenticationTarget = (
    | Readonly<{
        serverIdentityId: string;
        canonicalServerUrl: string;
        /** Reach a saved Home at exactly this address instead of the way its connection policy picks. */
        savedAddress?: string;
        /** Address used to discover and verify this Account Service operation. */
        endpoint?: string;
        /** Contact address to use when the device has no saved connection. */
        fallbackAddress?: string;
    }>
    | Readonly<{ runtimeOrigin: string }>
) & Readonly<{
    certificateScope: 'home' | 'accountService';
    signal?: AbortSignal;
}>;

/** Admit the exact carrier for one authentication operation. A supplied carrier or certificate
 * endpoint is borrowed. The caller owns the returned lease through response reads and cleanup.
 */
export async function acquireHomeAuthenticationTransport(
    target: HomeAuthenticationTarget,
    transport?: HomeAuthenticationTransport,
): Promise<Readonly<{ transport: HomeAuthenticationTransport; close: () => Promise<void> }>> {
    const { certificateScope, signal } = target;
    const enteredServiceAddress = certificateScope === 'accountService' && 'endpoint' in target ? target.endpoint : undefined;
    const directoryEnrollment = certificateScope === 'accountService' ? true : undefined;
    // A link opened from another app mounts its screen before this app is active, and certificates are refused until then.
    await waitForRuntimeActive(signal);
    signal?.throwIfAborted();
    if (transport?.homeCarrier || transport?.certificateEndpoint) {
        return {
            transport: enteredServiceAddress && !transport.runtimeOrigin
                ? { ...transport, runtimeOrigin: enteredServiceAddress } : transport,
            close: async () => {},
        };
    }
    // A Home known only from a link is reached where the link leads, never at the address it merely claims.
    const saved = 'canonicalServerUrl' in target ? getServerProfileById(target.serverIdentityId) : null;
    const linked = saved && resolveLinkOnlyHomeDescriptor(saved);
    const normalizeEndpoint = certificateScope === 'accountService'
        ? normalizeAccountDirectoryEndpoint : approvedApplicationOrigin;
    const canonicalEndpoint = 'canonicalServerUrl' in target ? normalizeEndpoint(target.canonicalServerUrl) : null;
    // A connection of this device to an HTTPS Home can end at a local listener. Its address says nothing about the
    // Home and can outlive it, so the Home is reached anew, with its identity checked, and never at that address.
    const localListener = !('runtimeOrigin' in target) && !!canonicalEndpoint && !!transport?.runtimeOrigin
        && isLoopbackServerUrl(transport.runtimeOrigin) && isHomeApplicationTransportDowngrade(canonicalEndpoint, transport.runtimeOrigin)
        && (!saved || !isSelectedHomeConnectionAddress(saved, transport.runtimeOrigin));
    const suppliedAddress = localListener ? undefined : transport?.runtimeOrigin;
    const savedAddress = 'canonicalServerUrl' in target && !enteredServiceAddress && !linked && !localListener
        ? target.savedAddress : undefined;
    let address = 'runtimeOrigin' in target ? target.runtimeOrigin : suppliedAddress || savedAddress;
    let checkedOrigin: string | undefined;
    if ('canonicalServerUrl' in target && !address) {
        const profile = resolveServerProfileForPortableIdentity(target.serverIdentityId);
        const established = profile.kind === 'resolved' ? buildHomeConnectionDescriptorForProfile(profile.profile) : null;
        let descriptor = linked ?? established;
        let serviceAddress: string | undefined;
        if (enteredServiceAddress) {
            const { address: operationAddress, kept } = resolveAccountServiceOperationAddress(enteredServiceAddress, target);
            const permittedAddress = normalizeAccountDirectoryEndpoint(operationAddress);
            serviceAddress = permittedAddress ?? enteredServiceAddress;
            // Keep the established Iroh policy. If it can fall back to HTTPS, use the operation's address.
            const irohEndpoints = established?.endpoints.filter(endpoint => endpoint.kind === 'iroh') ?? [];
            descriptor = null;
            if (established && irohEndpoints.length > 0 && !(kept && permittedAddress)) {
                descriptor = {
                    ...established,
                    endpoints: established.endpoints.some(endpoint => endpoint.kind === 'https')
                        ? [...irohEndpoints, { kind: 'https', url: serviceAddress }]
                        : irohEndpoints,
                };
            }
        }
        if (descriptor && canonicalEndpoint && normalizeEndpoint(descriptor.canonicalServerUrl) === canonicalEndpoint
            && (certificateScope !== 'accountService' || descriptor.endpoints.every(endpoint =>
                endpoint.kind !== 'https' || normalizeAccountDirectoryEndpoint(endpoint.url) !== null))) {
            const resolved = await resolveHomeEnrollmentTransport(descriptor, {
                certificateScope, directoryEnrollment, certificate: { signal },
                ...(serviceAddress ? { applicationOriginFromDescriptor: true as const } : {}),
            });
            if (!resolved.ok) {
                if (resolved.certificateRepair) {
                    const { address, failure } = resolved.certificateRepair;
                    throw new HomeClientCertificateTransportError(failure.code, address);
                }
                if (resolved.cause) throw resolved.cause;
                throw new HappyError('Authentication transport unavailable', resolved.reason === 'iroh_transport_unavailable', {
                    kind: resolved.reason === 'iroh_transport_unavailable' ? 'network' : 'config',
                    code: resolved.reason,
                });
            }
            const route = resolved.transport;
            if (signal?.aborted) {
                await route.close();
                signal.throwIfAborted();
            }
            // A carrier without a listener uses the service address to compose its requests.
            const runtimeOrigin = route.runtimeOrigin ?? (route.homeCarrier ? enteredServiceAddress : undefined);
            return {
                transport: {
                    ...(runtimeOrigin ? { runtimeOrigin } : {}),
                    ...(route.homeCarrier ? { homeCarrier: route.homeCarrier } : {}),
                    ...(route.certificateEndpoint ? { certificateEndpoint: route.certificateEndpoint } : {}),
                },
                close: route.close,
            };
        }
        // A Home saved with only its identity has no shareable descriptor; over plain HTTP its carrier
        // policy still compares that identity first, and the address it answered at is the one used below.
        const identityBound = !serviceAddress && profile.kind === 'resolved' && !profile.profile.homeConnectionDescriptor
            ? getSavedHomeConnectionSnapshot(target)?.homeConnectionDescriptor : undefined;
        if (identityBound) {
            const acquired = await acquireEligibleHomeCarrier({ descriptor: identityBound, directoryEnrollment, verification: { kind: 'enrollment' } });
            if (acquired.kind === 'fail_closed') {
                if (acquired.certificateRepair) {
                    const { address, failure } = acquired.certificateRepair;
                    throw new HomeClientCertificateTransportError(failure.code, address);
                }
                throw acquired.error;
            }
            if (acquired.kind !== 'https') throw new ServerScopedTransportUnavailableError();
            signal?.throwIfAborted();
            checkedOrigin = acquired.runtimeOrigin;
        }
        address = serviceAddress ?? checkedOrigin ?? getSavedHomeConnectionAddress(target,
            target.fallbackAddress ?? (localListener && !linked ? target.savedAddress : undefined));
    }
    if (!address || !normalizeEndpoint(address)) {
        throw new ServerScopedTransportUnavailableError();
    }
    if (canonicalEndpoint && isHomeApplicationTransportDowngrade(canonicalEndpoint, address)
        && !('runtimeOrigin' in target) && (!saved || !isSelectedHomeConnectionAddress(saved, address))) {
        throw createHomeAddressMismatchFailure();
    }
    const certificateEndpoint = await prepareHomeClientCertificateEndpoint(address, null, signal, certificateScope).catch((error: unknown) => {
        if (error instanceof HomeClientCertificateTransportError) {
            throw new HomeClientCertificateTransportError(error.code, address);
        }
        throw error;
    });
    return {
        transport: {
            ...('runtimeOrigin' in target || suppliedAddress || savedAddress || enteredServiceAddress || localListener
                || checkedOrigin || address !== target.canonicalServerUrl ? { runtimeOrigin: address } : {}),
            ...(certificateEndpoint ? { certificateEndpoint } : {}),
        },
        close: certificateEndpoint?.endpoint.release ?? (async () => {}),
    };
}
