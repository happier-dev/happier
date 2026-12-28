import { AccountRecipientKeyUnavailableResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { TerminalApprovalSuccessSchema, TerminalAuthRequestStatusSchema, type TerminalAuthRequestStatus } from '@happier-dev/protocol/auth/terminalApproval';
import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';
import type { TerminalProvisioningV2Response } from '@happier-dev/protocol/crypto/terminalProvisioningV2';
import type { MachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { readExplicitServerTlsOrigin } from '@happier-dev/protocol/server/urls/serverUrlComparableKey';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { isLoopbackServerUrl } from '@/sync/domains/server/url/serverUrlClassification';
import { prepareHomeClientCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';
import { resolveServerScopedTransport } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerScopedTransport';
import { fireAndForget } from '@/utils/system/fireAndForget';
import type { HomeEnrollmentTransport } from '@/auth/enrollment/homeEnrollmentTransport';

export type AuthApproveResult = 'approved' | 'approved_without_team_access' | 'already_authorized' | 'not_found';

type AuthRequestFetcher = (
    path: string,
    init?: RequestInit,
    options?: { includeAuth: boolean },
) => Promise<Response>;

export async function readAuthRequestStatus(fetchAt: AuthRequestFetcher, publicKeyBase64: string, signal?: AbortSignal): Promise<TerminalAuthRequestStatus> {
    const statusResponse = await fetchAt(`/v1/auth/request/status?publicKey=${encodeURIComponent(publicKeyBase64)}`, {
        method: 'GET',
        signal,
    }, { includeAuth: false });
    if (!statusResponse.ok) {
        throw new Error(`Failed to check auth status: ${statusResponse.status}`);
    }
    return TerminalAuthRequestStatusSchema.parse(await statusResponse.json());
}

export type AdmittedTerminalAuthRequest = Readonly<Pick<TerminalAuthRequestStatus, 'installationBindingCandidate'>>;
export type AuthApproveOutcome = Readonly<{ status: AuthApproveResult; machineId?: string }>;

export class TerminalApprovalRefusal extends Error {
    constructor(readonly code: string, readonly reason?: string) {
        super(code);
    }
}

type AuthApprovePayload = Readonly<{
    /** Bearer for the target Home only; it authorizes the POST and is never sent as payload. */
    token: string;
    publicKeyBase64: string;
    /** Opaque response, optionally sealed after authenticating the installation candidate. */
    responseBase64: string | ((accountMlDsa65PublicKey?: Uint8Array) => string);
    /** Canonical provisioning discriminant; must match the sealed v3 payload bytes. */
    responseKind: TerminalProvisioningV2Response['type'];
    /** Signs the relayed installation candidate; only a device holding the recovery key provides it. */
    prepareInstallationApproval?: (candidate: unknown) => Promise<Readonly<{
        installationBinding: MachineInstallationBindingV1;
        accountMlDsa65PublicKey?: Uint8Array;
        installationKeySelfBindingV1?: string;
    }> | null>;
    admittedRequest?: AdmittedTerminalAuthRequest;
    /** The created computer this answers for restricted, or with nobody asked: Home leaves the rest to its member. */
    admittedManagedMachine?: Readonly<{ homeId: string; managedId: string }>;
    /** A foreground-hosted Restricted request correlated by the Home at terminal registration. */
    foregroundManagedPairing?: Readonly<{ managedId: string; requestId: string; terminalAuthRequestId: string }>;
    signal?: AbortSignal;
}>;

export type AuthApproveAtEndpointParams = AuthApprovePayload & Readonly<{
    /** Explicit target endpoint; never selected from the focused Home. */
    endpointUrl: string;
    serverId?: string;
}>;

export type AuthApproveWithTransportParams = AuthApprovePayload & Readonly<{
    transport: Pick<HomeEnrollmentTransport, 'createRequest'>;
}>;

async function authApproveWithRequest(
    fetchAt: AuthRequestFetcher,
    params: AuthApprovePayload,
): Promise<AuthApproveOutcome> {
    params.signal?.throwIfAborted();
    const publicKeyBase64 = params.publicKeyBase64.trim();
    if (!publicKeyBase64) {
        throw new Error('Failed to approve auth request: missing public key');
    }

    const statusData = params.admittedRequest ?? await readAuthRequestStatus(fetchAt, publicKeyBase64, params.signal);
    params.signal?.throwIfAborted();
    if ('status' in statusData) {
        if (statusData.status === 'not_found') return { status: 'not_found' };
        if (statusData.status === 'authorized') return { status: 'already_authorized' };
    }

    const installationApproval = statusData.installationBindingCandidate !== undefined && params.prepareInstallationApproval
        ? await params.prepareInstallationApproval(statusData.installationBindingCandidate)
        : null;
    const restricted = params.responseKind === 'restricted';
    // Only the Account's own signature lets a computer start without its key.
    if (restricted && !installationApproval) throw new TerminalApprovalRefusal('controller_pairing_required');
    const foreground = params.foregroundManagedPairing;
    const selfBinding = installationApproval?.installationKeySelfBindingV1;
    if (foreground && (!restricted || !selfBinding)) {
        throw new TerminalApprovalRefusal('controller_pairing_required');
    }
    params.signal?.throwIfAborted();
    const responseBase64 = typeof params.responseBase64 === 'string'
        ? params.responseBase64 : params.responseBase64(installationApproval?.accountMlDsa65PublicKey);
    const response = await fetchAt('/v1/auth/response', {
        method: 'POST',
        signal: params.signal,
        headers: {
            'Authorization': `Bearer ${params.token}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            publicKey: publicKeyBase64,
            response: responseBase64,
            responseKind: params.responseKind,
            // Approving this terminal is the explicit unattended-use decision;
            // ordinary device pairing/recovery use their separate endpoints.
            ...(restricted ? { accessClass: 'restricted' } : { authorizeUnattendedTeamAccess: true }),
            ...(installationApproval ? { installationBinding: installationApproval.installationBinding } : {}),
            ...(params.admittedManagedMachine ? { admittedManagedMachine: { ...params.admittedManagedMachine,
                ...(selfBinding ? { installationKeySelfBindingV1: selfBinding } : {}) } } : {}),
            ...(foreground && selfBinding ? { foregroundManagedPairing: { ...foreground, installationKeySelfBindingV1: selfBinding } } : {}),
        }),
    }, { includeAuth: false });
    if (!response.ok) {
        if (response.status === 404) return { status: 'not_found' };
        const failure: unknown = await response.json().catch(() => null);
        if (response.status === 409) {
            const recipientRefusal = AccountRecipientKeyUnavailableResponseSchema.safeParse(failure);
            if (recipientRefusal.success && recipientRefusal.data.reason === 'encryption_inconsistent') {
                throw new PairingContentRelinkRequiredError();
            }
        }
        if (failure && typeof failure === 'object' && 'error' in failure && typeof failure.error === 'string') {
            throw new TerminalApprovalRefusal(failure.error,
                'reason' in failure && typeof failure.reason === 'string' ? failure.reason : undefined);
        }
        throw new Error(`Failed to approve auth request: ${response.status}`);
    }
    const receipt = TerminalApprovalSuccessSchema.safeParse(await response.json().catch(() => null));
    return {
        status: receipt.data?.unattendedTeamAccess === 'authentication_evidence_unavailable'
            ? 'approved_without_team_access' : 'approved',
        ...(receipt.data?.machineId ? { machineId: receipt.data.machineId } : {}),
    };
}

/** Approve through the already-resolved canonical Home transport. */
export async function authApproveWithTransport(
    params: AuthApproveWithTransportParams,
): Promise<AuthApproveOutcome> {
    return await authApproveWithRequest(
        params.transport.createRequest({ credentials: null }),
        params,
    );
}

/** Approve a setup prompt over the saved Home's own connection. A Home on this computer is asked directly. */
export async function authApproveAtEndpoint(params: AuthApproveAtEndpointParams): Promise<AuthApproveResult> {
    const profile = params.serverId && !isLoopbackServerUrl(params.endpointUrl) ? getServerProfileById(params.serverId) : null;
    const transport = profile ? await resolveServerScopedTransport({
        profile,
        credentials: { token: params.token },
        signal: params.signal,
    }) : null;
    const directCertificate = !transport && readExplicitServerTlsOrigin(params.endpointUrl)
        ? await prepareHomeClientCertificateEndpoint(params.endpointUrl, null, params.signal)
        : null;
    try {
        const fetchAt = createServerFetchAtEndpoint({
            endpointUrl: transport?.canonicalServerUrl ?? params.endpointUrl,
            runtimeOrigin: transport?.runtimeOrigin,
            homeCarrier: transport?.homeCarrier,
            certificateEndpoint: transport?.certificateEndpoint ?? directCertificate ?? undefined,
            ...(params.serverId ? { serverId: params.serverId } : {}),
            credentials: null,
        });
        return (await authApproveWithRequest(fetchAt, params)).status;
    } finally {
        await (transport?.release() ?? directCertificate?.endpoint.release())?.catch(error => {
            fireAndForget(Promise.reject(error), { tag: 'setup-approval-transport-release' });
        });
    }
}
