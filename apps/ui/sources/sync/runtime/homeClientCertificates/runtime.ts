import { log } from '@/log';
import { randomUUID } from '@/platform/randomUUID';
import { assertOrganizationPolicyEndpointAllowed } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { initializeMobileOrganizationPolicy, readOrganizationCertificate, readOrganizationPolicy } from '@/sync/domains/organizationPolicy/organizationPolicy';
import { resolveHomeClientCertificateOrigin } from '@/sync/domains/server/url/serverUrlCanonical';
import { throwIfAborted } from '@/utils/runtime/abortSignals';

import { assertHomeCertificateDispatchActive, createHomeCertificateEndpointSupervisor, type HomeCertificateEndpoint } from './endpoint';
import { homeClientCertificateNative } from './native';
import { resolveDesktopManagedCertificateNative } from './desktop';
import { createHomeCertificateAttempt, readHomeCertificateAttempt, type HomeCertificateAttempt } from './selection';
import { HomeClientCertificateTransportError, type HomeClientCertificateFailure } from './types';
import type { NativeLoopbackTunnelRuntimeActivity } from '@/sync/runtime/nativeLoopbackTunnels/runtime';

export type PreparedHomeCertificateEndpoint = Readonly<{
    origin: string;
    bindingId: string;
    endpoint: HomeCertificateEndpoint;
}>;

const native = homeClientCertificateNative ?? resolveDesktopManagedCertificateNative();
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
export const supportsHomeClientCertificateChoice = supportsHomeClientCertificateTransport && !native?.managedOnly;
export const supportsHomeClientCertificateReuse = supervisor !== null && typeof native?.stageReuse === 'function';

export function resolveHomeClientCertificateControlNative(address: string | null) {
    if (!supportsHomeClientCertificateTransport || !native) return null;
    if (!native.managedOnly) return native;
    return address && readOrganizationCertificate(address, 'home') ? native : null;
}

type EndpointChange = 'recover' | 'removed';
const recoveryListeners = new Set<(leaseId: string, change: EndpointChange) => void>();
let nativeClosureSubscription: Readonly<{ remove(): void }> | undefined;

async function recoverClosedCertificateEndpoint(leaseId: string): Promise<void> {
    if (await supervisor?.retireClosed(leaseId)) {
        for (const listener of recoveryListeners) listener(leaseId, 'recover');
    }
}

export function subscribeHomeClientCertificateEndpointRecovery(
    listener: (leaseId: string, change: EndpointChange) => void,
): () => void {
    recoveryListeners.add(listener);
    if (!nativeClosureSubscription && supervisor) {
        nativeClosureSubscription = native?.addListener?.('endpointClosed', ({ leaseId }) => {
            void recoverClosedCertificateEndpoint(leaseId)
                .catch(() => console.warn('[homeClientCertificate] Could not retire a closed certificate endpoint'));
        });
    }
    return () => {
        recoveryListeners.delete(listener);
        if (recoveryListeners.size === 0) {
            nativeClosureSubscription?.remove();
            nativeClosureSubscription = undefined;
        }
    };
}

/** A user Retry can pick up a repaired grant or system route without restarting the app. */
export async function refreshHeldDesktopHomeClientCertificate(prepared: PreparedHomeCertificateEndpoint | null): Promise<void> {
    if (!prepared?.endpoint.host || !supervisor) return;
    const { leaseId } = prepared.endpoint;
    const retired = await native?.retireUpstreamConnections?.([leaseId]);
    if (Array.isArray(retired) && retired.includes(leaseId)) await supervisor.retireClosed(leaseId);
}

export const homeClientCertificateEndpointActivity: NativeLoopbackTunnelRuntimeActivity = {
    markSuspended: () => { supervisor?.markSuspended(); },
    async markForeground() {
        if (!supervisor) return;
        const failedHandles = await supervisor.markForeground();
        for (const handle of failedHandles) {
            for (const listener of recoveryListeners) listener(handle, 'recover');
        }
    },
};

async function retireChangedBinding(origin: string, bindingId: string | null, change: EndpointChange): Promise<void> {
    if (!supervisor || !bindingId) return;
    const leaseId = await supervisor.retire({ origin, bindingId });
    if (leaseId) {
        for (const listener of recoveryListeners) listener(leaseId, change);
    }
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
    if (managed?.locked && attemptId) throw new HomeClientCertificateTransportError('client_certificate_locked');
    if (!native) {
        if (managed || attemptId) throw new HomeClientCertificateTransportError('client_certificate_unsupported');
        return null;
    }
    const personal = managed?.locked ? null
        : await awaitCertificatePreparation(native.prepareBinding(origin, attemptId), signal);
    const binding = managed && (managed.policy != null || native.managedOnly) && !attemptId && (!personal || personal.status === 'unbound')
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
    const desktopGrant = native.managedOnly && managed ? { address: managed.address, reference: managed.reference } : undefined;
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

export function isManagedHomeClientCertificateLocked(origin: string): boolean {
    return readOrganizationCertificate(origin, 'home')?.locked === true;
}

export async function readHomeClientCertificateBinding(origin: string) {
    await initializeMobileOrganizationPolicy();
    const managed = readOrganizationCertificate(origin, 'home');
    if (!native) return managed ? { status: 'failed', code: 'client_certificate_unsupported' } as const : null;
    const personal = managed?.locked ? null : await native.readBinding(origin);
    if (personal || !managed || (managed.policy == null && !native.managedOnly)) return personal;
    return native.readManagedBinding?.(origin, managed.reference, managed.locked, managed.policy, 'home')
        ?? { status: 'failed', code: 'client_certificate_unavailable' } as const;
}

export async function stageHomeClientCertificateReuse(
    source: PreparedHomeCertificateEndpoint,
    destination: string,
    signal?: AbortSignal,
): Promise<Readonly<{ attempt: HomeCertificateAttempt; cancel(): Promise<void> }>> {
    const origin = resolveHomeClientCertificateOrigin(destination);
    if (isManagedHomeClientCertificateLocked(destination)) {
        throw new HomeClientCertificateTransportError('client_certificate_locked');
    }
    if (!origin || origin === source.origin || !native?.stageReuse || !supervisor) {
        throw new HomeClientCertificateTransportError('client_certificate_unavailable');
    }
    throwIfAborted(signal);
    const attemptId = randomUUID();
    const cancel = () => native.cancel(origin, attemptId);
    const choice = await awaitCertificatePreparation(
        native.stageReuse(source.origin, source.bindingId, origin, attemptId),
        signal,
        async abandoned => { if (abandoned.status === 'selected') await cancel(); },
    );
    if (choice.status !== 'selected') {
        throw new HomeClientCertificateTransportError(choice.status === 'failed' ? choice.code : 'client_certificate_unavailable');
    }
    return { attempt: createHomeCertificateAttempt(origin, attemptId), cancel };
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
    await retireChangedBinding(origin, result.previousBindingId, 'recover');
    if (result.cleanupFailed) log.log('[homeClientCertificate] Could not remove retired certificate material');
    return null;
}

export async function removeHomeClientCertificate(address: string): Promise<HomeClientCertificateFailure | null> {
    const origin = resolveHomeClientCertificateOrigin(address);
    if (!origin || !native) return { code: 'client_certificate_unavailable' };
    const result = await native.removeBinding(origin);
    if (result.status === 'failed') return { code: result.code };
    await retireChangedBinding(origin, result.previousBindingId, 'removed');
    if (result.cleanupFailed) log.log('[homeClientCertificate] Could not remove retired certificate material');
    return null;
}

/** Profile removal calls this after its final reference to the exact origin is gone. */
export async function forgetUnusedHomeClientCertificate(origin: string): Promise<void> {
    if (!native) return;
    const failure = await removeHomeClientCertificate(origin);
    if (failure) throw new HomeClientCertificateTransportError(failure.code);
}
