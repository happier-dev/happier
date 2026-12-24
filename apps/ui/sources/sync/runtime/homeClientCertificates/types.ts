import type { RefAttributes } from 'react';
import type { ViewProps } from 'react-native';

import type { HomeCertificateEndpointAdapter } from './endpoint';

export type HomeClientCertificateDisplay = Readonly<{
    label: string;
    issuer: string | null;
    expiresAt: number | null;
    status: 'available' | 'expired' | 'unavailable';
    managed: boolean;
    locked: boolean;
}>;

const homeClientCertificateFailureCodes = [
    'client_certificate_required',
    'client_certificate_rejected',
    'client_certificate_expired',
    'client_certificate_unavailable',
    'client_certificate_locked',
    'client_certificate_revoked',
    'client_certificate_unsupported',
    'client_certificate_import_invalid',
    'client_certificate_import_authentication',
    'client_certificate_import_no_identity',
    'client_certificate_proxy_required',
    'server_certificate_untrusted',
    'http_bad_request',
] as const;
export type HomeClientCertificateFailureCode = (typeof homeClientCertificateFailureCodes)[number];

export type HomeClientCertificateFailure = Readonly<{ code: HomeClientCertificateFailureCode }>;

export type HomeClientCertificateRepair = Readonly<{ address: string; failure: HomeClientCertificateFailure }>;

export class HomeClientCertificateTransportError extends Error implements HomeClientCertificateFailure {
    readonly retryable = false;

    constructor(readonly code: HomeClientCertificateFailureCode) {
        super(code);
        this.name = 'HomeClientCertificateTransportError';
    }
}

export function readHomeClientCertificateFailureCode(code: string | undefined): HomeClientCertificateFailure | undefined {
    const knownCode = homeClientCertificateFailureCodes.find(candidate => candidate === code);
    return knownCode ? { code: knownCode } : undefined;
}

/**
 * What a gateway's 400 says about the certificate. nginx, the common one, answers a missing or refused certificate
 * with its own page instead of ending the connection; any other 400 names no cause.
 */
export async function readHomeClientCertificateRefusal(response: Response): Promise<HomeClientCertificateFailure> {
    const page = response.headers.get('content-type')?.startsWith('text/html') ? await response.text() : '';
    if (page.includes('No required SSL certificate was sent')) return { code: 'client_certificate_required' };
    if (page.includes('The SSL certificate error')) return { code: 'client_certificate_rejected' };
    return { code: 'http_bad_request' };
}

export function readHomeClientCertificateFailure(
    error: unknown,
): HomeClientCertificateFailure | undefined {
    return error instanceof HomeClientCertificateTransportError ? { code: error.code } : undefined;
}
export type NativeCertificateFailure = HomeClientCertificateFailure & Readonly<{ status: 'failed' }>;

export type NativeCertificateChoice =
    | NativeCertificateFailure
    | Readonly<{ status: 'cancelled' | 'password_required' }>
    | Readonly<{ status: 'selected'; binding: HomeClientCertificateDisplay }>;

export type NativeCertificateCommit =
    | NativeCertificateFailure
    | Readonly<{ status: 'committed'; binding: HomeClientCertificateDisplay; previousBindingId: string | null; cleanupFailed?: boolean }>;

export type NativeCertificateRemove = NativeCertificateFailure | Readonly<{ status: 'removed'; previousBindingId: string | null; cleanupFailed?: boolean }>;

export type HomeCertificatePasswordInput = Readonly<{
    submitImportPassword(origin: string, attempt: string): Promise<NativeCertificateChoice>;
}>;

export type HomeCertificatePasswordProps = ViewProps & RefAttributes<HomeCertificatePasswordInput> & Readonly<{
    accessibilityLabel: string;
}>;

export type HomeCertificateBindingResolution =
    | NativeCertificateFailure
    | Readonly<{ status: 'unbound' }>
    | Readonly<{ status: 'ready'; bindingId: string }>;

/** One of the person's identities on this computer. The reference means something only to the desktop host. */
export type DesktopCertificateIdentity = Readonly<{ reference: string; label: string; issuer: string | null; expiresAt: number }>;

export type HomeClientCertificateNative = Partial<Omit<HomeCertificateEndpointAdapter, 'startEndpoint'>> & Readonly<{
    /** The desktop host reads the installed policy itself, so a managed certificate carries no policy text. */
    hostReadsPolicy?: true;
    startEndpoint?(...args: Parameters<HomeCertificateEndpointAdapter['startEndpoint']>): Promise<
        Awaited<ReturnType<HomeCertificateEndpointAdapter['startEndpoint']>> | NativeCertificateFailure
    >;
    readManagedOrganizationPolicy?(): Promise<string | null>;
    prepareManagedBinding?(origin: string, reference: string, locked: boolean, policy: string | null,
        scope: 'home' | 'accountService'): Promise<HomeCertificateBindingResolution>;
    readManagedBinding?(origin: string, reference: string, locked: boolean, policy: string | null,
        scope: 'home' | 'accountService'): Promise<HomeClientCertificateDisplay | NativeCertificateFailure | null>;
    prepareBinding(origin: string, attempt: string | null): Promise<HomeCertificateBindingResolution>;
    readBinding(origin: string): Promise<HomeClientCertificateDisplay | NativeCertificateFailure | null>;
    choose(origin: string, attempt: string): Promise<NativeCertificateChoice>;
    stageReuse?(sourceOrigin: string, sourceBindingId: string, targetOrigin: string, attempt: string): Promise<NativeCertificateChoice>;
    cancel(origin: string, attempt: string): Promise<void>;
    commitTrial(origin: string, attempt: string): Promise<NativeCertificateCommit>;
    removeBinding(origin: string): Promise<NativeCertificateRemove>;
    addListener(event: 'managedOrganizationPolicyChanged', listener: () => void): { remove(): void };
    addListener(event: 'bindingChanged', listener: (event: Readonly<{ origin: string }>) => void): { remove(): void };
    addListener(event: 'endpointClosed', listener: (event: Readonly<{ leaseId: string }>) => void): { remove(): void };
}>;
