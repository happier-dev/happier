import { readWebRuntimeConfig } from '@/sync/runtime/webRuntimeConfig';
import { desktopHostKind, invokeDesktopHost } from '@/utils/platform/desktopHost';

import { readHomeClientCertificateFailureCode, type HomeClientCertificateNative, type NativeCertificateFailure } from './types';

const unavailable = { status: 'failed', code: 'client_certificate_unsupported' } as const;

function asFailure(error: unknown): NativeCertificateFailure {
    const failure = readHomeClientCertificateFailureCode(typeof error === 'string' ? error : undefined);
    return failure ? { status: 'failed', ...failure } : unavailable;
}

export function resolveDesktopManagedCertificateNative(): HomeClientCertificateNative | null {
    if (desktopHostKind() !== 'tauri' || readWebRuntimeConfig()?.desktopManagedHomeCertificates !== true) return null;
    return {
        managedOnly: true,
        async prepareBinding() { return { status: 'unbound' }; },
        async readBinding() { return null; },
        async prepareManagedBinding(_origin, _reference, _locked, _policy, scope) {
            // Installed desktop policy is immutable within this process. The host resolves the grant
            // when the existing endpoint supervisor first admits socket or HTTP demand for the scope.
            return { status: 'ready', bindingId: scope };
        },
        async readManagedBinding(_origin, reference, locked) {
            try {
                const { expiresAt } = await invokeDesktopHost<{ expiresAt: number }>('desktop_home_certificate_read', { reference });
                return { label: '', issuer: null, expiresAt, status: 'available', managed: true, locked };
            } catch (error) {
                return asFailure(error);
            }
        },
        async startEndpoint(origin, scope, grant) {
            if (!grant) return unavailable;
            try {
                return await invokeDesktopHost<{ handle: string; port: number; host: true }>(
                    'desktop_home_certificate_prepare', { origin, scope, ...grant },
                );
            } catch (error) {
                return asFailure(error);
            }
        },
        isEndpointListening: (origin, scope, port) => invokeDesktopHost('desktop_home_certificate_is_listening', { origin, scope, port }),
        stopEndpoint: handle => invokeDesktopHost('desktop_home_certificate_release', { handle }),
        retireUpstreamConnections: handles => invokeDesktopHost<readonly string[]>('desktop_home_certificate_refresh', { handles }),
        async choose() { return unavailable; },
        async cancel() {},
        async commitTrial() { return unavailable; },
        async removeBinding() { return { status: 'removed', previousBindingId: null }; },
        addListener: () => ({ remove() {} }),
    };
}
