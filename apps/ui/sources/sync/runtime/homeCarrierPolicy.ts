import { HttpsOrLoopbackApplicationOriginV1Schema } from '@happier-dev/protocol/auth/homeApplicationOriginV1';
import {
    acquireHomeCarrierByPolicy,
    createOwnedHomeCarrierRelease,
    HomeCarrierPolicyError,
    drainRetainedHomeCarrierReleases,
    resolveDescriptorApplicationOrigin,
    resolveHomeCarrierPreferredTransport,
    type HomeApplicationCarrierEligibility,
} from '@happier-dev/cli-common/homeEnrollment';
import {
    classifyIrohHomeCarrierFailure,
    IrohError,
    IROH_HOME_TUNNEL_PROBE_FAILED_ERROR,
    type IrohHomeCarrierFailureClassification,
} from '@happier-dev/iroh-native';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { isLiteralLoopbackHostname, isLoopbackHostname } from '@happier-dev/protocol/server/urls/loopbackHostname';
import { readRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { getSavedHomeConnectionSnapshot, readWebBrowserPageOrigin, resolveSelectedHomeApplicationOrigin } from '@/sync/domains/server/serverProfiles';
import { resolveHomeClientCertificateOrigin, resolveIndependentHttpsServerOrigin } from '@/sync/domains/server/url/serverUrlCanonical';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { HomeCarrierAuthenticationRefusal } from '@/sync/runtime/homeCarrier';
import {
    acquireBrowserIrohHomeCarrier,
    resolveBrowserIrohHomeCarrierEligibility,
    type BrowserIrohHomeCarrier,
    type BrowserIrohHomeCarrierRequest,
} from '@/sync/runtime/browserIroh/homeCarrier/browserHomeCarrier';
import { resolveBrowserIrohHostDecision } from '@/sync/runtime/browserIroh/hostEligibility';
import { acquireIrohHomeRuntimeOrigin } from '@/sync/runtime/nativeIrohTunnels/runtime';
import { probeIrohHomeTunnelOrigin } from '@/sync/runtime/nativeIrohTunnels/probe';
import { LoopbackTunnelPostAcquisitionError } from '@/sync/runtime/nativeLoopbackTunnels/supervisor';
import { prepareHomeClientCertificateEndpoint, type PreparedHomeCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';
import type { HomeCertificateAttempt } from '@/sync/runtime/homeClientCertificates/selection';
import { readHomeClientCertificateFailure, type HomeClientCertificateRepair } from '@/sync/runtime/homeClientCertificates/types';
import type { ServerReachabilityLease } from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import type {
    IrohHomeRuntimeOriginLease,
    IrohHomeTunnelAcquireInput,
    IrohHomeTunnelVerification,
    RefusedHomeSignInScope,
} from '@/sync/runtime/nativeIrohTunnels/types';

export { createOwnedHomeCarrierRelease, drainRetainedHomeCarrierReleases };

export type AcquiredHomeCarrier =
    | Readonly<{ kind: 'browser_iroh'; carrier: BrowserIrohHomeCarrier; release: () => Promise<void> }>
    | Readonly<{ kind: 'native_iroh'; lease: IrohHomeRuntimeOriginLease; release: () => Promise<void> }>
    | Readonly<{ kind: 'https'; runtimeOrigin: string; verifiedHttpsBindingId?: string | null }>
    | Readonly<{ kind: 'unavailable'; error: unknown; reason?: 'relays_missing' }>
    | Readonly<{ kind: 'fail_closed'; error: unknown; fallbackAllowed: boolean; certificateRepair?: HomeClientCertificateRepair }>;

export function isTransientHomeCarrierFailure(verdict: AcquiredHomeCarrier): boolean {
    return verdict.kind === 'unavailable' && isTransientHomeCarrierError(verdict.error);
}

export function isTransientHomeCarrierError(error: unknown): boolean {
    if (error instanceof LoopbackTunnelPostAcquisitionError) return error.transient;
    return error instanceof IrohError
        && (error.code === 'home_unreachable' || error.code === 'transport_timeout'
            || error.code === 'transport_closed' || error.code === 'transport');
}

function homeCarrierFailure(
    error: unknown,
    classification?: IrohHomeCarrierFailureClassification,
): unknown {
    return classification?.authRefusal ? new HomeCarrierAuthenticationRefusal(classification.authRefusal, error) : error;
}

export type HomeCarrierAcquisitionInput = Readonly<{
    applicationCarrierEligibility?: HomeApplicationCarrierEligibility;
    descriptor: HomeConnectionDescriptorV1;
    verification: IrohHomeTunnelVerification;
    credentials?: AuthCredentials;
    renewRefusedSignIn?: RefusedHomeSignInScope;
    certificateScope?: 'home' | 'accountService';
    directoryEnrollment?: true;
    /** This operation has already selected the descriptor's application address. */
    applicationOriginFromDescriptor?: true;
    certificate?: Readonly<{ attempt?: HomeCertificateAttempt; signal?: AbortSignal }>;
    acquireNative?: (input: IrohHomeTunnelAcquireInput) => Promise<IrohHomeRuntimeOriginLease>;
    /** Optional consumer-owned handoff for the verified HTTPS origin readiness lease. */
    onReadyLease?: (lease: ServerReachabilityLease) => void;
    probeReadinessOnce?: true;
}>;

/** The device-local setting is authoritative even for callers that request automatic selection. */
export function readHomeApplicationCarrierEligibility(): HomeApplicationCarrierEligibility {
    return readRegisteredStorageState()?.localSettings?.homeApplicationCarrierEligibility ?? 'automatic';
}

type UiIrohCarrierValue =
    | Readonly<{ kind: 'browser'; carrier: BrowserIrohHomeCarrier }>
    | Readonly<{ kind: 'native'; lease: IrohHomeRuntimeOriginLease }>;

class BrowserHomeRelaysMissing extends IrohError {
    constructor() {
        super('unavailable', 'Browser Iroh Home carrier ineligible: relays_missing');
    }
}

function browserRequestFor(input: HomeCarrierAcquisitionInput): BrowserIrohHomeCarrierRequest {
    const endpoint = input.descriptor.endpoints.find((candidate) => candidate.kind === 'iroh');
    if (!endpoint) throw new IrohError('unavailable', 'Home descriptor declares no Iroh endpoint');
    return input.verification.kind === 'enrollment'
        ? {
            purpose: 'enrollment', homeServerIdentityId: input.descriptor.homeServerIdentityId,
            endpoint, canonicalServerUrl: input.descriptor.canonicalServerUrl,
        }
        : {
            purpose: 'authenticated_home', credentials: input.credentials ?? { token: input.verification.token },
            homeServerIdentityId: input.descriptor.homeServerIdentityId,
            endpoint, canonicalServerUrl: input.descriptor.canonicalServerUrl,
        };
}

/** A certificate the gateway turned away is its answer, not an outage another route may cover. */
function classifyBrowserHomeFailure(error: unknown): IrohHomeCarrierFailureClassification {
    const code = readHomeClientCertificateFailure(error)?.code;
    return code === 'client_certificate_rejected' || code === 'client_certificate_expired' || code === 'client_certificate_revoked'
        ? { fallbackAllowed: false, failureClass: 'identity-auth' }
        : classifyIrohHomeCarrierFailure(error);
}

function isPlainHttpOrigin(origin: string): boolean {
    try {
        return new URL(origin).protocol === 'http:';
    } catch {
        return false;
    }
}

async function verifyApplicationOrigin(input: Readonly<{
    runtimeOrigin: string;
    canonicalServerUrl: string;
    serverIdentityId: string;
    verification: IrohHomeTunnelVerification;
    certificateEndpoint: PreparedHomeCertificateEndpoint | null;
    onReadyLease?: (lease: ServerReachabilityLease) => void;
    redirect?: 'error';
    reuseVerifiedHttps?: true;
    signal?: AbortSignal;
    probeReadinessOnce?: true;
    renewRefusedSignIn?: RefusedHomeSignInScope;
}>): Promise<void> {
    const result = await probeIrohHomeTunnelOrigin(input.runtimeOrigin, {
        remoteHostId: input.serverIdentityId,
        homeServerIdentityId: input.serverIdentityId,
        canonicalServerUrl: input.canonicalServerUrl,
        verification: input.verification,
    }, {
        ...(input.certificateEndpoint ? { certificateEndpoint: input.certificateEndpoint } : {}),
        ...(input.onReadyLease ? { onReadyLease: input.onReadyLease } : {}),
        ...(input.redirect ? { redirect: input.redirect } : {}),
        ...(input.reuseVerifiedHttps ? { reuseVerifiedHttps: input.reuseVerifiedHttps } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
        ...(input.probeReadinessOnce ? { probeReadinessOnce: true } : {}),
        renewRefusedSignIn: input.renewRefusedSignIn,
    });
    if (result.ok) return;
    const message = `${IROH_HOME_TUNNEL_PROBE_FAILED_ERROR}:${result.reason}`;
    if (result.reason === 'identity-mismatch') throw new HomeCarrierPolicyError('identity_mismatch', message);
    if (result.transient) throw new IrohError('home_unreachable', message);
    throw new Error(message);
}

export type ApprovedHomeCertificateDispatchInput = Readonly<{
    target: Readonly<{ status: 'ready'; applicationUrl: string }>;
    canonicalAuthUrl: string;
    expectedHome?: Readonly<{ serverIdentityId: string; verification: IrohHomeTunnelVerification }>;
    credentials: AuthCredentials | null;
    certificateAttempt?: HomeCertificateAttempt | null;
    certificateScope?: 'home' | 'accountService';
    signal?: AbortSignal;
}>;

type ApprovedHomeCertificateRequest = <T>(path: string, init: RequestInit, consumeResponse: (response: Response) => Promise<T>) => Promise<T>;

/**
 * Operates on M14's approved HTTPS target. Supply expectedHome when admission still needs the
 * established Home's identity check. The operation retains its listener through response parsing.
 */
export async function withApprovedHomeCertificateDispatch<T>(
    input: ApprovedHomeCertificateDispatchInput,
    operation: (
        request: ApprovedHomeCertificateRequest,
        transport: Readonly<{ runtimeOrigin: string; certificateEndpoint?: PreparedHomeCertificateEndpoint }>,
    ) => Promise<T>,
): Promise<T> {
    throwIfAborted(input.signal);
    const target = new URL(input.target.applicationUrl);
    if (target.protocol !== 'https:' || target.username || target.password || target.search || target.hash) {
        throw new TypeError('Invalid approved Home certificate address');
    }
    const runtimeOrigin = target.href.replace(/\/+$/, '');
    const certificateEndpoint = await prepareHomeClientCertificateEndpoint(runtimeOrigin, input.certificateAttempt, input.signal, input.certificateScope);
    let active = true;
    try {
        if (input.expectedHome) {
            await verifyApplicationOrigin({
                runtimeOrigin,
                canonicalServerUrl: input.canonicalAuthUrl,
                certificateEndpoint,
                ...input.expectedHome,
                redirect: 'error',
                reuseVerifiedHttps: true,
                ...(input.signal ? { signal: input.signal } : {}),
            });
        }
        throwIfAborted(input.signal);
        const request = createServerFetchAtEndpoint({
            endpointUrl: input.canonicalAuthUrl,
            runtimeOrigin,
            credentials: input.credentials,
            isCurrent: () => active,
            ...(input.expectedHome ? { serverId: input.expectedHome.serverIdentityId } : {}),
            ...(certificateEndpoint ? { certificateEndpoint } : {}),
            ...(input.signal ? { signal: input.signal } : {}),
        });
        return await operation(async (path, init, consumeResponse) => {
            const url = new URL(runtimeOrigin + path);
            if (!path.startsWith('/') || url.origin !== target.origin || !url.href.startsWith(runtimeOrigin + '/') || url.hash) {
                throw new TypeError('Certificate request must stay within its approved Home address');
            }
            return await request(url.href, { ...init, redirect: 'error' }, { retry: 'none', recoveryRead: false }, consumeResponse);
        }, { runtimeOrigin, ...(certificateEndpoint ? { certificateEndpoint } : {}) });
    } finally {
        active = false;
        await certificateEndpoint?.endpoint.release();
    }
}

/** UI platform adapter for the one owner-neutral carrier selection/recovery policy. */
export async function acquireEligibleHomeCarrier(input: HomeCarrierAcquisitionInput): Promise<AcquiredHomeCarrier> {
    const { attempt, signal } = input.certificate ?? {};
    throwIfAborted(signal);
    const selected = input.applicationOriginFromDescriptor ? null : getSavedHomeConnectionSnapshot({
        serverIdentityId: input.descriptor.homeServerIdentityId, canonicalServerUrl: input.descriptor.canonicalServerUrl,
    });
    const browserHost = resolveBrowserIrohHostDecision();
    const browser = browserHost.eligible || browserHost.reason === 'shared_worker_unsupported';
    const preferredTransport = resolveHomeCarrierPreferredTransport(input.descriptor);
    if (selected?.runtimeOrigin && preferredTransport !== 'iroh' && !isPlainHttpOrigin(selected.runtimeOrigin)) {
        return { kind: 'https', runtimeOrigin: selected.runtimeOrigin };
    }
    let certificateRefusal: { error: unknown; repair: HomeClientCertificateRepair } | undefined;
    let applicationOriginFailure: unknown;
    let verifiedApplication: Readonly<{ origin: string; certificateBindingId: string | null }> | null = null;
    let verifiedLease: ServerReachabilityLease | null = null;
    let verifiedLeaseOrigin: string | null = null;
    const releaseVerifiedLease = async (): Promise<void> => {
        const lease = verifiedLease;
        verifiedLease = null;
        verifiedLeaseOrigin = null;
        if (lease) await lease.release().catch(() => {});
    };
    const handOffVerifiedLease = (origin: string): void => {
        if (!verifiedLease || verifiedLeaseOrigin !== origin || !input.onReadyLease) return;
        const lease = verifiedLease;
        verifiedLease = null;
        verifiedLeaseOrigin = null;
        input.onReadyLease(lease);
    };
    const probeApplicationOrigin = async (runtimeOrigin: string): Promise<void> => {
        throwIfAborted(signal);
        let certificateEndpoint: PreparedHomeCertificateEndpoint | null = null;
        let transferred = false;
        try {
            certificateEndpoint = await prepareHomeClientCertificateEndpoint(runtimeOrigin, attempt, signal, input.certificateScope);
            const heldEndpoint = certificateEndpoint;
            await verifyApplicationOrigin({
                runtimeOrigin,
                canonicalServerUrl: input.descriptor.canonicalServerUrl,
                serverIdentityId: input.descriptor.homeServerIdentityId,
                verification: input.verification,
                renewRefusedSignIn: input.renewRefusedSignIn,
                certificateEndpoint,
                ...(input.probeReadinessOnce ? { probeReadinessOnce: true } : {}),
                ...(resolveIndependentHttpsServerOrigin(runtimeOrigin) ? { redirect: 'error' } : {}),
                ...(signal ? { signal } : {}),
                ...(input.onReadyLease ? {
                    onReadyLease: (lease: ServerReachabilityLease) => {
                        const previous = verifiedLease;
                        verifiedLease = heldEndpoint ? {
                            async release() {
                                try { await lease.release(); }
                                finally { await heldEndpoint.endpoint.release(); }
                            },
                        } : lease;
                        transferred = true;
                        verifiedLeaseOrigin = runtimeOrigin;
                        if (previous) void previous.release().catch(() => {});
                    },
                } : {}),
            });
            verifiedApplication = { origin: runtimeOrigin, certificateBindingId: certificateEndpoint?.bindingId ?? null };
        } catch (error) {
            applicationOriginFailure = error;
            const failure = readHomeClientCertificateFailure(error);
            if (failure && resolveHomeClientCertificateOrigin(runtimeOrigin)) {
                certificateRefusal = { error, repair: { address: runtimeOrigin, failure } };
            }
            throw error;
        } finally {
            if (!transferred) await certificateEndpoint?.endpoint.release();
        }
    };
    // HTTPS is the same Home only once this origin proves it. A Home with no Iroh endpoint
    // keeps the certificate trust model over HTTPS; over plain HTTP, which has none, its saved
    // public identity is compared first. That catches a different Home, not an impostor.
    const admitApplicationOrigin = async (runtimeOrigin: string): Promise<AcquiredHomeCarrier> => {
        if ((preferredTransport === 'iroh' || isPlainHttpOrigin(runtimeOrigin)) && runtimeOrigin !== verifiedApplication?.origin) {
            try {
                await probeApplicationOrigin(runtimeOrigin);
            } catch (error) {
                if (readHomeClientCertificateFailure(error)) {
                    const certificateRepair = certificateRefusal && certificateRefusal.error === error ? certificateRefusal.repair : undefined;
                    return { kind: 'fail_closed', error, fallbackAllowed: false, certificateRepair };
                }
                const classification = classifyIrohHomeCarrierFailure(error);
                return classification.fallbackAllowed
                    ? { kind: 'unavailable', error }
                    : { kind: 'fail_closed', error: homeCarrierFailure(error, classification), fallbackAllowed: false };
            }
        }
        handOffVerifiedLease(runtimeOrigin);
        return {
            kind: 'https', runtimeOrigin,
            ...(runtimeOrigin === verifiedApplication?.origin && resolveIndependentHttpsServerOrigin(runtimeOrigin)
                ? { verifiedHttpsBindingId: verifiedApplication.certificateBindingId } : {}),
        };
    };
    try {
    // The address the person kept or entered through is the chosen route, not proof of the Home.
    const declaredApplicationOrigin = resolveDescriptorApplicationOrigin(input.descriptor);
    const selectedApplicationOrigin = resolveSelectedHomeApplicationOrigin(input.descriptor, selected);
    if (selectedApplicationOrigin && (!input.directoryEnrollment
        || HttpsOrLoopbackApplicationOriginV1Schema.safeParse(selectedApplicationOrigin).success)) {
        return await admitApplicationOrigin(selectedApplicationOrigin);
    }
    // A Home saved at its plain-HTTP address declares no origin the policy may carry; that address is its route.
    const canonicalServerUrl = input.descriptor.canonicalServerUrl;
    if (preferredTransport !== 'iroh' && isPlainHttpOrigin(canonicalServerUrl)
        && !declaredApplicationOrigin) {
        return await admitApplicationOrigin(canonicalServerUrl.replace(/\/+$/, ''));
    }
    // The device's managed Home receipt admits this local candidate without publishing
    // a loopback address in the descriptor other devices use. Check the current listener's
    // public Home identity before using it, just as we do for an independently declared
    // fallback; this catches a different Home, not an impostor (local-machine trust).
    if (selected?.personalHomeBootstrapCompleted && !browserHost.eligible && browserHost.reason === 'desktop_host'
        && input.verification.kind === 'authenticated') {
        const canonical = new URL(input.descriptor.canonicalServerUrl);
        if (canonical.protocol === 'http:' && isLiteralLoopbackHostname(canonical.hostname)) {
            try {
                await probeApplicationOrigin(canonical.origin);
                handOffVerifiedLease(canonical.origin);
                return { kind: 'https', runtimeOrigin: canonical.origin };
            } catch (error) {
                const classification = classifyIrohHomeCarrierFailure(error);
                if (!classification.fallbackAllowed) {
                    return { kind: 'fail_closed', error: homeCarrierFailure(error, classification), fallbackAllowed: false };
                }
            }
        }
    }
    const result = await acquireHomeCarrierByPolicy<UiIrohCarrierValue, IrohHomeCarrierFailureClassification>({
        applicationCarrierEligibility: readHomeApplicationCarrierEligibility() === 'standard_only'
            ? 'standard_only'
            : input.applicationCarrierEligibility ?? 'automatic',
        descriptor: input.descriptor,
        preferredTransport,
        classifyFailure: classifyBrowserHomeFailure,
        ...(browser ? { probeApplicationOrigin } : {}),
        acquireIroh: async ({ endpoint }) => {
            throwIfAborted(signal);
            if (browserHost.eligible) {
                const request = browserRequestFor(input);
                const eligibility = resolveBrowserIrohHomeCarrierEligibility(request, browserHost);
                if (!eligibility.eligible) {
                    if (eligibility.reason === 'relays_missing') throw new BrowserHomeRelaysMissing();
                    throw new IrohError('invalid_descriptor', `Browser Iroh Home carrier ineligible: ${eligibility.reason}`);
                }
                const carrier = await acquireBrowserIrohHomeCarrier(request);
                return {
                    homeServerIdentityId: carrier.homeServerIdentityId,
                    endpointId: carrier.endpointId,
                    status: 'ready', release: carrier.release,
                    value: { kind: 'browser', carrier },
                };
            }
            if (browserHost.reason !== 'not_web' && browserHost.reason !== 'desktop_host') {
                throw new IrohError('unavailable', `Browser Iroh Home carrier unavailable: ${browserHost.reason}`);
            }
            const lease = await (input.acquireNative ?? acquireIrohHomeRuntimeOrigin)({
                homeServerIdentityId: input.descriptor.homeServerIdentityId,
                endpoint,
                canonicalServerUrl: input.descriptor.canonicalServerUrl,
                verification: input.verification,
                ...(input.renewRefusedSignIn ? { renewRefusedSignIn: input.renewRefusedSignIn } : {}),
                ...(signal ? { signal } : {}),
                ...(input.probeReadinessOnce ? { probeReadinessOnce: true } : {}),
            });
            return {
                homeServerIdentityId: lease.homeServerIdentityId,
                endpointId: lease.endpointId,
                status: lease.status === 'ready' ? 'ready' : 'degraded', release: lease.release,
                value: { kind: 'native', lease },
            };
        },
    });

    if (result.kind === 'https') return await admitApplicationOrigin(result.runtimeOrigin);
    if (result.kind === 'fail_closed') {
        return {
            kind: result.kind,
            error: homeCarrierFailure(result.error, result.classification),
            fallbackAllowed: result.fallbackAllowed,
            ...(certificateRefusal && certificateRefusal.error === result.error ? { certificateRepair: certificateRefusal.repair } : {}),
        };
    }
    if (result.kind === 'unavailable') {
        // A missing Iroh carrier must not hide a temporary failure on the verified-origin path.
        if (result.error instanceof IrohError && result.error.code === 'unavailable'
            && isTransientHomeCarrierError(applicationOriginFailure)) {
            return { kind: 'unavailable', error: applicationOriginFailure };
        }
        if (!declaredApplicationOrigin && result.error instanceof BrowserHomeRelaysMissing) {
            // A page this computer served may come from exactly this Home, which then needs no private connection.
            const page = readWebBrowserPageOrigin();
            if (page?.protocol === 'http:' && isLoopbackHostname(page.hostname)) {
                const local = await admitApplicationOrigin(page.origin);
                if (local.kind === 'https' || isTransientHomeCarrierFailure(local)
                    || (local.kind === 'fail_closed' && local.error instanceof HomeCarrierAuthenticationRefusal)) return local;
            }
            return { ...result, reason: 'relays_missing' };
        }
        return result;
    }
    if (result.carrier.value.kind === 'browser') {
        const carrier = { ...result.carrier.value.carrier, release: result.release };
        return { kind: 'browser_iroh', carrier, release: result.release };
    }
    const lease = { ...result.carrier.value.lease, release: result.release };
    return { kind: 'native_iroh', lease, release: result.release };
    } finally {
        await releaseVerifiedLease();
    }
}
