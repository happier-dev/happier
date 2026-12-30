import { log } from '@/log';
import { assertOrganizationPolicyEndpointAllowed } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { initializeMobileOrganizationPolicy, readOrganizationCertificate, readOrganizationPolicy, subscribeToMobileHomeCertificateConnectionChange } from '@/sync/domains/organizationPolicy/organizationPolicy';
import { resolveHomeClientCertificateOrigin } from '@/sync/domains/server/url/serverUrlCanonical';
import { throwIfAborted } from '@/utils/runtime/abortSignals';

import { assertHomeCertificateDispatchActive, createHomeCertificateEndpointSupervisor, type HomeCertificateEndpoint } from './endpoint';
import { homeClientCertificateNative } from './native';
import { resolveDesktopCertificateNative } from './desktop';
import { readHomeCertificateAttempt, type HomeCertificateAttempt } from './selection';
import { HomeClientCertificateTransportError, type HomeClientCertificateBindingRead, type HomeClientCertificateFailure } from './types';
import type { NativeLoopbackTunnelRuntimeActivity } from '@/sync/runtime/nativeLoopbackTunnels/runtime';

export type PreparedHomeCertificateEndpoint = Readonly<{
    origin: string;
    bindingId: string;
    endpoint: HomeCertificateEndpoint;
}>;

const native = homeClientCertificateNative ?? resolveDesktopCertificateNative();
const startEndpoint = native?.startEndpoint?.bind(native);
const supervisor = startEndpoint && native?.stopEndpoint && native.isEndpointListening
    ? createHomeCertificateEndpointSupervisor({
        async startEndpoint(origin, bindingId, desktopGrant) {
            const opened = desktopGrant
                ? await startEndpoint(origin, bindingId, desktopGrant)
                : await startEndpoint(origin, bindingId);
            if ('status' in opened) throw new HomeClientCertificateTransportError(opened.code);
            return opened;
        },
        stopEndpoint: native.stopEndpoint.bind(native),
        isEndpointListening: native.isEndpointListening.bind(native),
        retireUpstreamConnections: native.retireUpstreamConnections?.bind(native),
    }) : null;

export const supportsHomeClientCertificateTransport = supervisor !== null;

export function resolveHomeClientCertificateControlNative() {
    return supportsHomeClientCertificateTransport ? native : null;
}

type CertificateConnectionChange =
    | Readonly<{ kind: 'endpoint_lost'; leaseId: string }>
    | Readonly<{ kind: 'binding_committed' | 'binding_removed' | 'binding_policy_changed' | 'binding_available' | 'binding_reconfirmed'; origin: string }>;
const recoveryListeners = new Set<(change: CertificateConnectionChange) => void>();
let nativeClosureSubscription: Readonly<{ remove(): void }> | undefined;
let nativeBindingSubscription: Readonly<{ remove(): void }> | undefined;
let unsubscribeCertificatePolicy: (() => void) | undefined;

function publishCertificateEndpointLoss(leaseId: string): void {
    for (const listener of recoveryListeners) listener({ kind: 'endpoint_lost', leaseId });
}

async function recoverClosedCertificateEndpoint(leaseId: string, publishRecovery = true): Promise<void> {
    if (await supervisor?.retireClosed(leaseId) && publishRecovery) publishCertificateEndpointLoss(leaseId);
}

export function subscribeHomeClientCertificateEndpointRecovery(
    listener: (change: CertificateConnectionChange) => void,
): () => void {
    recoveryListeners.add(listener);
    if (!unsubscribeCertificatePolicy && supervisor) {
        unsubscribeCertificatePolicy = subscribeToMobileHomeCertificateConnectionChange((origin, kind) => {
            for (const listener of recoveryListeners) listener({ kind, origin });
        });
    }
    if (!nativeClosureSubscription && supervisor) {
        nativeClosureSubscription = native?.addListener?.('endpointClosed', ({ leaseId }) => {
            void recoverClosedCertificateEndpoint(leaseId)
                .catch(() => console.warn('[homeClientCertificate] Could not retire a closed certificate endpoint'));
        });
    }
    if (!nativeBindingSubscription && supervisor) {
        nativeBindingSubscription = native?.addListener?.('bindingChanged', ({ origin, managedHomeGrantAvailable }) => {
            if (managedHomeGrantAvailable === true) {
                for (const listener of recoveryListeners) listener({ kind: 'binding_available', origin });
            }
        });
    }
    return () => {
        recoveryListeners.delete(listener);
        if (recoveryListeners.size === 0) {
            nativeClosureSubscription?.remove();
            nativeClosureSubscription = undefined;
            nativeBindingSubscription?.remove();
            nativeBindingSubscription = undefined;
            unsubscribeCertificatePolicy?.();
            unsubscribeCertificatePolicy = undefined;
        }
    };
}

/** Refresh the held grant or system route. A manual Retry already owns focused recovery. */
export async function refreshHeldDesktopHomeClientCertificate(
    prepared: PreparedHomeCertificateEndpoint | null,
    publishRecovery = false,
): Promise<boolean> {
    if (!prepared?.endpoint.host || !supervisor) return false;
    const { leaseId } = prepared.endpoint;
    const retired = await native?.retireUpstreamConnections?.([leaseId]);
    if (!Array.isArray(retired) || !retired.includes(leaseId)) return false;
    await recoverClosedCertificateEndpoint(leaseId, publishRecovery);
    return true;
}

export const homeClientCertificateEndpointActivity: NativeLoopbackTunnelRuntimeActivity = {
    markSuspended: () => { supervisor?.markSuspended(); },
    async markForeground() {
        if (!supervisor) return;
        const failedHandles = await supervisor.markForeground();
        for (const handle of failedHandles) publishCertificateEndpointLoss(handle);
    },
};

async function publishChangedBinding(
    origin: string,
    previousBindingId: string | null,
    kind: 'binding_committed' | 'binding_removed' | 'binding_reconfirmed',
): Promise<void> {
    if (previousBindingId) await supervisor?.retire({ origin, bindingId: previousBindingId });
    for (const listener of recoveryListeners) listener({ kind, origin });
}

function awaitCertificatePreparation<T>(
    work: Promise<T>,
    signal?: AbortSignal,
    releaseAbandoned?: (value: T) => Promise<void>,
): Promise<T> {
    if (!signal) return work;
    return new Promise<T>((resolve, reject) => {
        function abort() {
            signal?.removeEventListener('abort', abort);
            try { throwIfAborted(signal); }
            catch (error) { reject(error); }
        }
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
        void work.then(value => {
            signal.removeEventListener('abort', abort);
            if (!signal.aborted) resolve(value);
            else if (releaseAbandoned) return releaseAbandoned(value);
        }, error => {
            signal.removeEventListener('abort', abort);
            reject(error);
        }).catch(() => console.warn('[homeClientCertificate] Could not release an abandoned certificate endpoint'));
    });
}

export async function prepareHomeClientCertificateEndpoint(
    address: string,
    attempt: HomeCertificateAttempt | null | undefined,
    signal?: AbortSignal,
    scope: 'home' | 'accountService' = 'home',
): Promise<PreparedHomeCertificateEndpoint | null> {
    const origin = resolveHomeClientCertificateOrigin(address);
    const attemptId = origin ? readHomeCertificateAttempt(attempt, origin) : null;
    if (attempt && !attemptId) throw new HomeClientCertificateTransportError('client_certificate_unavailable');
    throwIfAborted(signal);
    const policy = initializeMobileOrganizationPolicy();
    if (policy) await awaitCertificatePreparation(policy, signal);
    const observation = readOrganizationPolicy();
    if (observation.status === 'invalid') assertOrganizationPolicyEndpointAllowed(observation, scope, address);
    if (!origin) return null;
    const managed = readOrganizationCertificate(address, scope);
    // The Home's lock covers its whole address, also when a sign-in service answers there.
    const locked = managed?.locked === true || isManagedHomeClientCertificateLocked(address);
    if (locked && attemptId) throw new HomeClientCertificateTransportError('client_certificate_locked');
    if (!native) {
        if (managed || attemptId) throw new HomeClientCertificateTransportError('client_certificate_unsupported');
        return null;
    }
    const personal = locked ? null
        : await awaitCertificatePreparation(native.prepareBinding(origin, attemptId), signal);
    const usesManaged = managed !== undefined && (managed.policy != null || native.hostReadsPolicy === true)
        && !attemptId && (!personal || personal.status === 'unbound');
    const binding = usesManaged
        ? await awaitCertificatePreparation(
            native.prepareManagedBinding?.(origin, managed.reference, managed.locked, managed.policy, scope)
                ?? Promise.resolve({ status: 'failed', code: 'client_certificate_unavailable' } as const),
            signal,
        )
        : personal;
    throwIfAborted(signal);
    if (!binding) {
        if (managed?.locked) throw new HomeClientCertificateTransportError('client_certificate_unsupported');
        return null;
    }
    if (binding.status === 'unbound') return null;
    if (binding.status === 'failed') throw new HomeClientCertificateTransportError(binding.code);
    if (!supervisor) throw new HomeClientCertificateTransportError('client_certificate_unsupported');
    assertHomeCertificateDispatchActive();
    const desktopGrant = native.hostReadsPolicy && usesManaged ? { address: managed.address, reference: managed.reference } : undefined;
    const endpoint = await awaitCertificatePreparation(
        supervisor.acquire({ origin, bindingId: binding.bindingId, desktopGrant }), signal, abandoned => abandoned.release(),
    );
    try {
        throwIfAborted(signal);
        assertHomeCertificateDispatchActive();
    } catch (error) {
        await endpoint.release();
        throw error;
    }
    // The managed selector stays stable when its OS key rotates. Readiness is
    // valid for the admitted desktop lease, whose identity changes on rotation.
    return { origin, bindingId: endpoint.host ? endpoint.leaseId : binding.bindingId, endpoint };
}

/** Whether the App holds a connection to this address that presents a client certificate. */
export function isHomeClientCertificateConnected(address: string): boolean {
    const origin = resolveHomeClientCertificateOrigin(address);
    return origin !== null && supervisor?.holds(origin) === true;
}

export function isManagedHomeClientCertificateLocked(address: string, scope: 'home' | 'accountService' = 'home'): boolean {
    return readOrganizationCertificate(address, scope)?.locked === true
        || (scope === 'accountService' && readOrganizationCertificate(address, 'home')?.locked === true);
}

export async function readSavedHomeClientCertificateBindingId(origin: string): Promise<string | null> {
    const binding = await native?.prepareBinding(origin, null).catch(() => null);
    return binding?.status === 'ready' ? binding.bindingId : null;
}

export async function readHomeClientCertificateBinding(
    address: string,
    scope: 'home' | 'accountService' = 'home',
): Promise<HomeClientCertificateBindingRead> {
    await initializeMobileOrganizationPolicy();
    const origin = resolveHomeClientCertificateOrigin(address);
    if (!origin) return null;
    const managed = readOrganizationCertificate(address, scope);
    const locked = isManagedHomeClientCertificateLocked(address, scope);
    if (!native) return managed ? { status: 'failed', code: 'client_certificate_unsupported' } as const : null;
    const personal = locked ? null : await native.readBinding(origin);
    if (personal || !managed || (managed.policy == null && !native.hostReadsPolicy)) return personal;
    const binding = await (native.readManagedBinding?.(origin, managed.reference, locked, managed.policy, scope)
        ?? { status: 'failed', code: 'client_certificate_unavailable' } as const);
    // The personal binding is already absent or masked by policy, even if the managed read fails.
    return binding?.status === 'failed' ? { ...binding, binding: null } : binding;
}

export async function cancelHomeClientCertificateAttempt(address: string, attempt: HomeCertificateAttempt): Promise<void> {
    const origin = resolveHomeClientCertificateOrigin(address);
    const attemptId = origin ? readHomeCertificateAttempt(attempt, origin) : null;
    if (origin && attemptId && native) await native.cancel(origin, attemptId);
}

/** Called only after readiness verified this exact candidate against the intended Home. */
export async function commitVerifiedHomeClientCertificate(
    address: string,
    attempt: HomeCertificateAttempt,
): Promise<HomeClientCertificateFailure | null> {
    const origin = resolveHomeClientCertificateOrigin(address);
    const attemptId = origin ? readHomeCertificateAttempt(attempt, origin) : null;
    if (!origin || !attemptId || !native) return { code: 'client_certificate_unavailable' };
    if (isManagedHomeClientCertificateLocked(address)) return { code: 'client_certificate_locked' };
    const result = await native.commitTrial(origin, attemptId);
    if (result.status === 'failed') return { code: result.code };
    if (result.status === 'unchanged') {
        await publishChangedBinding(origin, null, 'binding_reconfirmed');
        return null;
    }
    await publishChangedBinding(origin, result.previousBindingId, 'binding_committed');
    if (result.cleanupFailed) log.log('[homeClientCertificate] Could not remove retired certificate material');
    return null;
}

export async function removeHomeClientCertificate(address: string): Promise<HomeClientCertificateFailure | null> {
    const origin = resolveHomeClientCertificateOrigin(address);
    if (!origin || !native) return { code: 'client_certificate_unavailable' };
    const result = await native.removeBinding(origin);
    if (result.status === 'failed') return { code: result.code };
    if (result.previousBindingId) await publishChangedBinding(origin, result.previousBindingId, 'binding_removed');
    if (result.cleanupFailed) log.log('[homeClientCertificate] Could not remove retired certificate material');
    return null;
}

/** Profile removal calls this after its final reference to the exact origin is gone. */
export async function forgetUnusedHomeClientCertificate(origin: string): Promise<void> {
    if (!native) return;
    const failure = await removeHomeClientCertificate(origin);
    if (failure) throw new HomeClientCertificateTransportError(failure.code);
}
