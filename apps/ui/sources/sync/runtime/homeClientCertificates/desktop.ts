import { log } from '@/log';
import { readWebRuntimeConfig } from '@/sync/runtime/webRuntimeConfig';
import { t } from '@/text';
import { desktopHostKind, invokeDesktopHost, listenDesktopHostEvent } from '@/utils/platform/desktopHost';

import {
    readHomeClientCertificateFailureCode,
    type DesktopCertificateIdentity,
    type HomeClientCertificateDisplay,
    type HomeClientCertificateNative,
    type NativeCertificateChoice,
    type NativeCertificateFailure,
} from './types';

type ChosenIdentity = Pick<HomeClientCertificateDisplay, 'label' | 'issuer' | 'expiresAt' | 'status'>;

const unavailable = { status: 'failed', code: 'client_certificate_unavailable' } as const;

function asFailure(error: unknown): NativeCertificateFailure {
    const failure = readHomeClientCertificateFailureCode(typeof error === 'string' ? error : undefined);
    return failure ? { status: 'failed', ...failure } : unavailable;
}

function personal(chosen: ChosenIdentity): HomeClientCertificateDisplay {
    return { ...chosen, managed: false, locked: false };
}

/** The answer of one host command, or why the host refused it. */
async function ask<Answer, Result>(
    command: string,
    args: Record<string, unknown>,
    present: (answer: Answer) => Result,
): Promise<Result | NativeCertificateFailure> {
    try {
        return present(await invokeDesktopHost<Answer>(command, args));
    } catch (error) {
        return asFailure(error);
    }
}

/** Runs one listener on a host event; the host sends these for a change made by any window. */
function observe<Payload>(event: string, listener: (payload: Payload) => void) {
    const subscription = listenDesktopHostEvent<Payload>(event, listener);
    subscription.catch(() => log.log('[homeClientCertificate] Could not observe certificate changes in other windows'));
    return { remove() { void subscription.then(stop => stop(), () => {}); } };
}

export function resolveDesktopCertificateNative(): HomeClientCertificateNative | null {
    if (desktopHostKind() !== 'tauri' || readWebRuntimeConfig()?.homeClientCertificates !== true) return null;
    const choosing = new Map<string, AbortController>();

    async function pick(origin: string, attempt: string, signal: AbortSignal): Promise<NativeCertificateChoice> {
        const { identities, files } = await invokeDesktopHost<Readonly<{
            identities: readonly DesktopCertificateIdentity[]; files: boolean;
        }>>('desktop_home_certificate_identities');
        let choice: Readonly<{ reference: string | null }> | null = { reference: null };
        // With nothing to list, the person's files are the only choice left.
        if (identities.length > 0 || !files) {
            const { chooseDesktopCertificateIdentity } = await import('@/components/homes/add/HomeAddressDecisionQuestion');
            choice = await chooseDesktopCertificateIdentity({ origin, identities, files, signal });
        }
        if (!choice || signal.aborted) return { status: 'cancelled' };
        const chosen = await invokeDesktopHost<ChosenIdentity | null>('desktop_home_certificate_choose', {
            origin, attempt, ...choice, filesTitle: t('homesJourneys.certificate.importCertificate'),
        });
        if (!chosen) return { status: 'cancelled' };
        if (signal.aborted) {
            // The host's file dialog can answer after the person cancelled here.
            await invokeDesktopHost('desktop_home_certificate_cancel', { origin, attempt });
            return { status: 'cancelled' };
        }
        return { status: 'selected', binding: personal(chosen) };
    }

    return {
        hostReadsPolicy: true,
        prepareBinding: (origin, attempt) => ask<string | null, Awaited<ReturnType<HomeClientCertificateNative['prepareBinding']>>>(
            'desktop_home_certificate_binding_id', { origin, attempt },
            bindingId => bindingId ? { status: 'ready', bindingId } : attempt ? unavailable : { status: 'unbound' },
        ),
        readBinding: origin => ask<ChosenIdentity | null, HomeClientCertificateDisplay | null>(
            'desktop_home_certificate_saved', { origin }, saved => saved && personal(saved),
        ),
        async prepareManagedBinding(_origin, _reference, _locked, _policy, scope) {
            // Installed desktop policy is immutable within this process. The host resolves the grant
            // when the existing endpoint supervisor first admits socket or HTTP demand for the scope.
            return { status: 'ready', bindingId: scope };
        },
        readManagedBinding: (_origin, reference, locked) => ask<{ expiresAt: number }, HomeClientCertificateDisplay>(
            'desktop_home_certificate_read', { reference },
            ({ expiresAt }) => ({ label: '', issuer: null, expiresAt, status: 'available', managed: true, locked }),
        ),
        startEndpoint: (origin, scope, grant) => ask<{ handle: string; port: number; host: true }, { handle: string; port: number; host: true }>(
            'desktop_home_certificate_prepare', { origin, scope, ...grant }, endpoint => endpoint,
        ),
        isEndpointListening: (origin, scope, port) => invokeDesktopHost('desktop_home_certificate_is_listening', { origin, scope, port }),
        stopEndpoint: handle => invokeDesktopHost('desktop_home_certificate_release', { handle }),
        retireUpstreamConnections: handles => invokeDesktopHost<readonly string[]>('desktop_home_certificate_refresh', { handles }),
        async choose(origin, attempt) {
            const cancelled = new AbortController();
            choosing.set(attempt, cancelled);
            try {
                return await pick(origin, attempt, cancelled.signal);
            } catch (error) {
                return asFailure(error);
            } finally {
                choosing.delete(attempt);
            }
        },
        async cancel(origin, attempt) {
            choosing.get(attempt)?.abort();
            await invokeDesktopHost('desktop_home_certificate_cancel', { origin, attempt });
        },
        commitTrial: (origin, attempt) => ask<
            { status: 'unchanged' } | { binding: ChosenIdentity; previousBindingId: string | null },
            Awaited<ReturnType<HomeClientCertificateNative['commitTrial']>>
        >('desktop_home_certificate_commit', { origin, attempt }, result =>
            'status' in result ? result : {
                status: 'committed', binding: personal(result.binding), previousBindingId: result.previousBindingId,
            },
        ),
        removeBinding: origin => ask<string | null, Awaited<ReturnType<HomeClientCertificateNative['removeBinding']>>>(
            'desktop_home_certificate_remove', { origin },
            previousBindingId => ({ status: 'removed', previousBindingId }),
        ),
        addListener(event: 'managedOrganizationPolicyChanged' | 'bindingChanged' | 'endpointClosed',
            listener: (() => void) | ((event: Readonly<{ origin: string }>) => void) | ((event: Readonly<{ leaseId: string }>) => void),
        ) {
            if (event === 'bindingChanged') {
                return observe<string>('desktopHomeCertificate://changed',
                    origin => (listener as (event: Readonly<{ origin: string }>) => void)({ origin }));
            }
            if (event === 'endpointClosed') {
                return observe<string>('desktopHomeCertificate://closed',
                    leaseId => (listener as (event: Readonly<{ leaseId: string }>) => void)({ leaseId }));
            }
            return { remove() {} };
        },
    };
}
