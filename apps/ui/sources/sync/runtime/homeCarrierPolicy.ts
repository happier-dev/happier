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
import { isLiteralLoopbackHostname } from '@happier-dev/protocol/server/urls/loopbackHostname';
import { readRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { getSavedHomeConnectionSnapshot } from '@/sync/domains/server/serverProfiles';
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
import type { ServerReachabilityLease } from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import type {
    IrohHomeRuntimeOriginLease,
    IrohHomeTunnelAcquireInput,
    IrohHomeTunnelVerification,
} from '@/sync/runtime/nativeIrohTunnels/types';

export { createOwnedHomeCarrierRelease, drainRetainedHomeCarrierReleases };

export type AcquiredHomeCarrier =
    | Readonly<{ kind: 'browser_iroh'; carrier: BrowserIrohHomeCarrier; release: () => Promise<void> }>
    | Readonly<{ kind: 'native_iroh'; lease: IrohHomeRuntimeOriginLease; release: () => Promise<void> }>
    | Readonly<{ kind: 'https'; runtimeOrigin: string }>
    | Readonly<{ kind: 'unavailable'; error: unknown }>
    | Readonly<{ kind: 'fail_closed'; error: unknown; fallbackAllowed: boolean }>;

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
    acquireNative?: (input: IrohHomeTunnelAcquireInput) => Promise<IrohHomeRuntimeOriginLease>;
    /** Optional consumer-owned handoff for the verified HTTPS origin readiness lease. */
    onReadyLease?: (lease: ServerReachabilityLease) => void;
}>;

/** The device-local setting is authoritative even for callers that request automatic selection. */
export function readHomeApplicationCarrierEligibility(): HomeApplicationCarrierEligibility {
    return readRegisteredStorageState()?.localSettings?.homeApplicationCarrierEligibility ?? 'automatic';
}

type UiIrohCarrierValue =
    | Readonly<{ kind: 'browser'; carrier: BrowserIrohHomeCarrier }>
    | Readonly<{ kind: 'native'; lease: IrohHomeRuntimeOriginLease }>;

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

function isPlainHttpOrigin(origin: string): boolean {
    try {
        return new URL(origin).protocol === 'http:';
    } catch {
        return false;
    }
}

/** UI platform adapter for the one owner-neutral carrier selection/recovery policy. */
export async function acquireEligibleHomeCarrier(input: HomeCarrierAcquisitionInput): Promise<AcquiredHomeCarrier> {
    const selected = getSavedHomeConnectionSnapshot({ serverIdentityId: input.descriptor.homeServerIdentityId,
        canonicalServerUrl: input.descriptor.canonicalServerUrl });
    const browserHost = resolveBrowserIrohHostDecision();
    const browser = browserHost.eligible || browserHost.reason === 'shared_worker_unsupported';
    const preferredTransport = resolveHomeCarrierPreferredTransport(input.descriptor);
    if (selected?.runtimeOrigin && preferredTransport !== 'iroh' && !isPlainHttpOrigin(selected.runtimeOrigin)) {
        return { kind: 'https', runtimeOrigin: selected.runtimeOrigin };
    }
    let verifiedApplicationOrigin: string | null = null;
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
    const verifyApplicationOrigin = async (runtimeOrigin: string): Promise<void> => {
        const result = await probeIrohHomeTunnelOrigin(runtimeOrigin, {
            remoteHostId: input.descriptor.homeServerIdentityId,
            homeServerIdentityId: input.descriptor.homeServerIdentityId,
            canonicalServerUrl: input.descriptor.canonicalServerUrl,
            verification: input.verification,
        }, input.onReadyLease ? {
            onReadyLease: (lease) => {
                const previous = verifiedLease;
                verifiedLease = lease;
                verifiedLeaseOrigin = runtimeOrigin;
                if (previous) void previous.release().catch(() => {});
            },
        } : undefined);
        const message = `${IROH_HOME_TUNNEL_PROBE_FAILED_ERROR}:${result.reason}`;
        if (!result.ok) {
            throw result.reason === 'identity-mismatch' ? new HomeCarrierPolicyError('identity_mismatch', message) : new Error(message);
        }
        verifiedApplicationOrigin = runtimeOrigin;
    };
    // HTTPS is the same Home only once this origin proves it. A Home with no Iroh endpoint
    // keeps the certificate trust model over HTTPS; over plain HTTP, which has none, its saved
    // public identity is compared first. That catches a different Home, not an impostor.
    const admitApplicationOrigin = async (runtimeOrigin: string): Promise<AcquiredHomeCarrier> => {
        if ((preferredTransport === 'iroh' || isPlainHttpOrigin(runtimeOrigin)) && runtimeOrigin !== verifiedApplicationOrigin) {
            try {
                await verifyApplicationOrigin(runtimeOrigin);
            } catch (error) {
                const classification = classifyIrohHomeCarrierFailure(error);
                return classification.fallbackAllowed
                    ? { kind: 'unavailable', error }
                    : { kind: 'fail_closed', error: homeCarrierFailure(error, classification), fallbackAllowed: false };
            }
        }
        handOffVerifiedLease(runtimeOrigin);
        return { kind: 'https', runtimeOrigin };
    };
    try {
    // The address the person kept or entered through is the chosen route, not proof of the Home.
    if (selected?.runtimeOrigin) return await admitApplicationOrigin(selected.runtimeOrigin);
    // A Home saved at its plain-HTTP address declares no origin the policy may carry; that address is its route.
    const canonicalServerUrl = input.descriptor.canonicalServerUrl;
    if (preferredTransport !== 'iroh' && isPlainHttpOrigin(canonicalServerUrl)
        && !resolveDescriptorApplicationOrigin(input.descriptor)) {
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
                await verifyApplicationOrigin(canonical.origin);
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
        classifyFailure: classifyIrohHomeCarrierFailure,
        ...(browser ? { probeApplicationOrigin: verifyApplicationOrigin } : {}),
        acquireIroh: async ({ endpoint }) => {
            if (browserHost.eligible) {
                const request = browserRequestFor(input);
                const eligibility = resolveBrowserIrohHomeCarrierEligibility(request, browserHost);
                if (!eligibility.eligible) {
                    throw new IrohError(
                        eligibility.reason === 'relays_missing' ? 'unavailable' : 'invalid_descriptor',
                        `Browser Iroh Home carrier ineligible: ${eligibility.reason}`,
                    );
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
        };
    }
    if (result.kind === 'unavailable') return result;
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
