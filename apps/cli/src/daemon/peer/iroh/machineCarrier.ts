import type { MachineCarrierPublication } from '@/api/api';
import { readCliInstalledActiveAccountKeys } from '@/api/client/accountModeAdmission';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';
import { createRequesterAccountKeyProofV1, verifyRequesterAccountKeyProofV1 } from '@happier-dev/protocol/crypto/accountKeyProofV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { ED25519_PUBLIC_KEY_BYTES, ED25519_SECRET_KEY_BYTES, ED25519_SIGNATURE_BYTES, signEd25519Message, verifyEd25519Signature } from '@happier-dev/protocol/crypto/ed25519';
import { readOwnMachineRecipientV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { decodeCanonicalBase64UrlFixedLength, encodeCanonicalBase64Url } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';
import type { SessionRuntimeCarrierFailureV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { PeerTcpTunnelStreamConnection } from '@happier-dev/peer-transport';
import { MACHINE_ALPN, type IrohNodeMachineHttpHandshakeRefusal, type IrohNodeStartMachineHttpTunnelRequest } from '@happier-dev/iroh-native/node';
import { IrohMachineHandshakeV1Schema } from '@happier-dev/protocol/connectivity/iroh/machineHandshakeV1';
import { MACHINE_ENDPOINT_PROOF_REQUIRED, MACHINE_ENDPOINT_PROOF_REQUIRED_MESSAGE } from '@happier-dev/protocol/connectivity/iroh/endpointDescriptorV1';
import type { IrohProviderBrokerHandshake } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import type { IrohMachineCarrierFlowV1, PeerFlowKindV1, RunnerBrokerReadinessRequestV1 } from '@happier-dev/protocol';
import {
    verifyDirectRouteGrantV2,
    type DirectRouteGrantTrustRoot,
} from '../mediation/verifyDirectRouteGrant';

export const MACHINE_CARRIER_ALPN_V1 = MACHINE_ALPN;
export type MachineCarrierOperationKind = IrohMachineCarrierFlowV1;
export type MachineCarrierRole = 'initiator' | 'acceptor';
export const MACHINE_CARRIER_UNAVAILABLE_CODE = 'machine_carrier_unavailable' as const;
export const MACHINE_CARRIER_ROUTE_MISMATCH_CODE = 'machine_carrier_route_mismatch' as const;

export class MachineCarrierError extends Error {
    constructor(readonly code: string, message: string, readonly httpRefusal?: IrohNodeMachineHttpHandshakeRefusal) {
        super(message); this.name = 'MachineCarrierError';
    }
}

type MachineEndpointFacts = Readonly<{ accountId: string; machineId: string; endpointId: string }>;

const machineEndpointStatement = (facts: MachineEndpointFacts) => ({ purpose: 'machine_iroh_endpoint', ...facts });
const machineInstallationEndpointSigningInput = (facts: MachineEndpointFacts) =>
    new TextEncoder().encode(createCanonicalJsonSigningInput({
        domain: 'happier:machine-iroh-endpoint:installation:v1', statement: machineEndpointStatement(facts),
    }));

export function createMachineEndpointProof(
    facts: MachineEndpointFacts,
    credentials: StoredCredentials | undefined,
    readInstallationPrivateKey: () => string | undefined,
) {
    const accountProof = credentials && createRequesterAccountKeyProofV1(machineEndpointStatement(facts), resolveAccountProofKeys(credentials));
    if (accountProof) return accountProof;
    const encodedKey = readInstallationPrivateKey();
    const secretKey = encodedKey && decodeCanonicalBase64UrlFixedLength(encodedKey, ED25519_SECRET_KEY_BYTES);
    if (!secretKey) return undefined;
    try {
        return { installationSignature: encodeCanonicalBase64Url(signEd25519Message(machineInstallationEndpointSigningInput(facts), secretKey)) };
    } finally {
        secretKey.fill(0);
    }
}

type MachineEndpointReader = Readonly<{ credentials: StoredCredentials; homeId?: string | null }>;

/** Open and verify with the same live Account custody, without re-reading the Machine row. */
export async function readMachineCarrierPublication(input: Readonly<{
    client: Readonly<{
        getMachine(machineId: string, options: Readonly<{ carrierPublication: true; signal?: AbortSignal; accountKeys?: StoredCredentials }>):
            Promise<MachineCarrierPublication | null>;
    }>;
    machineId: string;
    actingAccountId: string;
    reader: MachineEndpointReader & Readonly<{ activeKeys?: StoredCredentials }>;
    retainedSourceCustodianAccountId?: string;
    signal?: AbortSignal;
}>) {
    const { client, machineId, actingAccountId, reader, retainedSourceCustodianAccountId, signal } = input;
    const activeKeys = 'activeKeys' in reader ? reader.activeKeys : readAccountIdFromToken(reader.credentials.token) === actingAccountId
        ? await readCliInstalledActiveAccountKeys(reader.credentials) : undefined;
    const publication = await client.getMachine(machineId, { carrierPublication: true, signal, accountKeys: activeKeys });
    const expectedRemoteEndpointId = readExpectedMachineEndpoint(
        publication, actingAccountId, { ...reader, activeKeys }, retainedSourceCustodianAccountId);
    return { publication, expectedRemoteEndpointId };
}

/** Retained source custody takes precedence when the ingress owner has it. */
export function readExpectedMachineEndpoint(
    publication: MachineCarrierPublication | null,
    actingAccountId: string,
    reader: MachineEndpointReader & Readonly<{ activeKeys: StoredCredentials | undefined }>,
    retainedSourceCustodianAccountId?: string,
): string | null | undefined {
    if (publication?.accountMode === 'plain') return undefined;
    const custodian = retainedSourceCustodianAccountId ?? publication?.access?.custodian.accountId;
    const own = custodian === undefined || custodian === actingAccountId;
    const opened = publication?.opened;
    const iroh = opened?.encryptionMode === 'e2ee' ? opened.daemonState?.peerMediation?.iroh : undefined;
    if (!publication || !iroh) return own ? null : undefined;
    const { endpoint: { endpointId }, endpointProof } = iroh;
    const { credentials, homeId, activeKeys } = reader;
    if (!own || readAccountIdFromToken(credentials.token) !== actingAccountId
        || (!credentials.encryption && readRestrictedMachineCredentialScope(credentials.token))) return endpointId;

    const facts = { accountId: actingAccountId, machineId: publication.id, endpointId };
    if (endpointProof && 'installationSignature' in endpointProof) {
        const contentRoot = activeKeys && resolveCliAccountScopedCryptoMaterial(activeKeys, 'exclude')?.contentRoot;
        const recipient = contentRoot && homeId && readOwnMachineRecipientV1({
            homeId, accountId: actingAccountId, contentRoot,
            machine: { id: publication.id, ...publication.installation },
        });
        const key = recipient && decodeCanonicalBase64UrlFixedLength(recipient.installationPublicKey, ED25519_PUBLIC_KEY_BYTES);
        const signature = decodeCanonicalBase64UrlFixedLength(endpointProof.installationSignature, ED25519_SIGNATURE_BYTES);
        if (key && signature && verifyEd25519Signature(machineInstallationEndpointSigningInput(facts), signature, key)) return endpointId;
    } else if (activeKeys && verifyRequesterAccountKeyProofV1({
        request: machineEndpointStatement(facts), proof: endpointProof, accepts: resolveAccountProofKeys(activeKeys),
    })) {
        return endpointId;
    }
    throw new MachineCarrierError(MACHINE_ENDPOINT_PROOF_REQUIRED, MACHINE_ENDPOINT_PROOF_REQUIRED_MESSAGE);
}

export function assertMachineCarrierEndpointIdentity(
    remoteEndpointId: string,
    expectedRemoteEndpointId: string | null | undefined,
): void {
    if (expectedRemoteEndpointId !== undefined && expectedRemoteEndpointId !== remoteEndpointId) {
        throw new MachineCarrierError(
            'transport_identity_mismatch',
            'Authenticated transport endpoint identity does not match the machine handshake.',
        );
    }
}

/** `reason` says which check failed; people and callers keep deciding by the one code. */
export function machineCarrierUnavailableError(
    reason?: 'source_machine_mismatch' | 'target_endpoint_unavailable' | 'local_runtime_unavailable' | 'target_endpoint_changed',
): MachineCarrierError & Readonly<{ reason?: string }> {
    return Object.assign(new MachineCarrierError(
        MACHINE_CARRIER_UNAVAILABLE_CODE,
        `Authenticated Iroh machine carrier is unavailable${reason ? ` (${reason})` : ''}`,
    ), reason ? { reason } : {});
}

/** Both Machines are up, but no connection between them came about. Only without a relay does asking for one help. */
export const MACHINES_UNREACHABLE_CODES: ReadonlySet<unknown> = new Set(['machines_unreachable', 'machines_unreachable_no_relay']);

/** The native dial's own word for "no way there", or the broker's deadline for opening it (`expired_request`). */
const DIAL_UNREACHABLE_CODES: ReadonlySet<unknown> = new Set(['transport_timeout', 'home_unreachable', 'expired_request']);

export function readMachinesUnreachableCode(remote: Readonly<{ relayUrls?: readonly string[] }>, error: unknown): string | null {
    if (!(error instanceof Error && 'code' in error && DIAL_UNREACHABLE_CODES.has(error.code))) return null;
    return remote.relayUrls?.length ? 'machines_unreachable' : 'machines_unreachable_no_relay';
}

export function machineCarrierRouteMismatchError(): MachineCarrierError {
    return new MachineCarrierError(
        MACHINE_CARRIER_ROUTE_MISMATCH_CODE,
        'Iroh machine carrier is required for this operation',
    );
}

function machineCarrierAbortReason(signal: AbortSignal): unknown {
    return signal.reason ?? Object.assign(new Error('The machine carrier operation was aborted.'), { name: 'AbortError' });
}

export async function awaitMachineCarrierControlPlane<T>(
    pending: Promise<T>,
    signal: AbortSignal | undefined,
): Promise<T> {
    if (!signal) return await pending;
    if (signal.aborted) {
        void pending.catch(() => undefined);
        throw machineCarrierAbortReason(signal);
    }
    return await new Promise<T>((resolve, reject) => {
        let settled = false;
        const onAbort = () => {
            if (settled) return;
            settled = true;
            signal.removeEventListener('abort', onAbort);
            reject(machineCarrierAbortReason(signal));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        pending.then(
            (value) => {
                if (settled) return;
                settled = true;
                signal.removeEventListener('abort', onAbort);
                resolve(value);
            },
            (error: unknown) => {
                if (settled) return;
                settled = true;
                signal.removeEventListener('abort', onAbort);
                reject(error);
            },
        );
    });
}

export async function awaitMachineCarrierTunnelOpen<T extends Readonly<{ close: () => Promise<void> }>>(
    pending: Promise<T>,
    signal: AbortSignal | undefined,
): Promise<T> {
    if (!signal) return await pending;
    if (signal.aborted) {
        void pending.then(async (late) => await late.close()).catch(() => undefined);
        throw machineCarrierAbortReason(signal);
    }
    return await new Promise<T>((resolve, reject) => {
        let settled = false;
        const onAbort = () => {
            if (settled) return;
            settled = true;
            signal.removeEventListener('abort', onAbort);
            void pending.then(async (late) => await late.close()).catch(() => undefined);
            reject(machineCarrierAbortReason(signal));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        pending.then(
            (tunnel) => {
                if (settled) return;
                settled = true;
                signal.removeEventListener('abort', onAbort);
                resolve(tunnel);
            },
            (error: unknown) => {
                if (settled) return;
                settled = true;
                signal.removeEventListener('abort', onAbort);
                reject(error);
            },
        );
    });
}

/**
 * Transport boundary input. `remoteEndpointId` is the dial/peer hint derived
 * from the validated handshake — it is never treated as transport identity.
 */
export type MachineCarrierTransportOpenInput = Readonly<{
    alpn: typeof MACHINE_CARRIER_ALPN_V1;
    remoteEndpointId: string;
    flow: MachineCarrierOperationKind;
    /** Present only when the target consumes a signed operation identity. */
    operationId?: string;
    /** Exact canonical handshake bytes parsed and verified by `verifyMachineCarrierHandshakeV1`. */
    handshake: ReturnType<typeof IrohMachineHandshakeV1Schema.parse>;
}>;

/** Fixed carrier facts, with no peer identities, URLs or native messages. */
export type MachineCarrierFailureDiagnostic = Readonly<SessionRuntimeCarrierFailureV1>;

/**
 * Provider-broker machine/1 opens deliberately have no same-account flow or
 * operation id. They are carried by the existing native framing and are
 * admitted by the target daemon's provider-broker branch. Keeping this shape
 * separate prevents the ordinary V1 verifier from gaining a cross-account
 * escape hatch.
 */
export type ProviderBrokerMachineCarrierTransportOpenInput = Readonly<{
    alpn: typeof MACHINE_CARRIER_ALPN_V1;
    remoteEndpointId: string;
    flow: 'provider_broker';
    handshake: IrohProviderBrokerHandshake;
    handshakeProvider?: () => Promise<IrohProviderBrokerHandshake>;
    httpObserver?: IrohNodeStartMachineHttpTunnelRequest['httpObserver'];
    observedResponseHeaders?: readonly string[];
}>;

/** Pre-Session, content-free readiness uses the same carrier but a distinct
 * purpose and closed proof. It can never be passed to the inference handler. */
export type RunnerBrokerReadinessMachineCarrierTransportOpenInput = Readonly<{
    alpn: typeof MACHINE_CARRIER_ALPN_V1;
    remoteEndpointId: string;
    flow: 'provider_broker_readiness';
    handshake: RunnerBrokerReadinessRequestV1;
}>;

/**
 * Transport boundary result. `remoteEndpointId` is the authenticated remote
 * Iroh endpoint identity observed by the Iroh transport (QUIC/TLS peer
 * identity) — evidence supplied by the transport, never caller text.
 */
export type MachineCarrierTransportConnection = Readonly<{
    remoteEndpointId: string;
    observedPath: 'direct' | 'relay' | 'unknown';
    stream: PeerTcpTunnelStreamConnection;
    close: () => Promise<void>;
}>;

export type MachineCarrierHandshakeVerificationInput = Readonly<{
    handshake: unknown;
    accountId: string;
    machineId: string;
    localEndpointId: string;
    role: MachineCarrierRole;
    trustRoots: readonly DirectRouteGrantTrustRoot[];
    nowMs: number;
    /** Authenticated Iroh peer identity from the transport/header, when already available. */
    authenticatedRemoteEndpointId?: string;
    /** Endpoint from opened daemon state. Null means the required publication could not supply one. */
    expectedRemoteEndpointId?: string | null;
}>;

export type MachineCarrierVerifiedHandshake = Readonly<{
    handshake: ReturnType<typeof IrohMachineHandshakeV1Schema.parse>;
    remoteEndpointId: string;
}>;

/**
 * Pure admission verifier shared by dial-side setup and the accept-side HTTP
 * admission route. It never opens transport. Acceptors pass the authenticated
 * `X-Happier-Iroh-Remote-Endpoint-Id` value as
 * `authenticatedRemoteEndpointId`; a mismatch fails before a stream is exposed.
 */
export function verifyMachineCarrierHandshakeV1(
    input: MachineCarrierHandshakeVerificationInput,
): MachineCarrierVerifiedHandshake {
    const parsedHandshake = IrohMachineHandshakeV1Schema.safeParse(input.handshake);
    if (!parsedHandshake.success) {
        throw new MachineCarrierError(
            'handshake_invalid',
            'Machine carrier requires a well-formed happier/machine/1 handshake.',
        );
    }
    const handshake = parsedHandshake.data;
    const localIsMachineInitiator = handshake.initiator.kind === 'machine'
        && handshake.initiator.machineId === input.machineId;
    const localIsTarget = handshake.target.machineId === input.machineId;
    if (localIsMachineInitiator === localIsTarget) {
        throw new MachineCarrierError('handshake_local_machine_mismatch', 'Machine handshake does not bind the local machine.');
    }
    const localRole: MachineCarrierRole = localIsMachineInitiator ? 'initiator' : 'acceptor';
    if (localRole !== input.role) {
        throw new MachineCarrierError('handshake_role_mismatch', 'Machine handshake role does not match the local side of its absolute orientation.');
    }
    const localEndpointId = localIsMachineInitiator
        ? handshake.initiator.endpointId
        : handshake.target.endpointId;
    const remoteEndpointId = localIsMachineInitiator
        ? handshake.target.endpointId
        : handshake.initiator.endpointId;
    if (handshake.accountId !== input.accountId) {
        throw new MachineCarrierError('handshake_account_mismatch', 'Machine handshake account mismatch.');
    }
    if (localEndpointId !== input.localEndpointId) {
        throw new MachineCarrierError('handshake_local_endpoint_mismatch', 'Machine handshake does not bind the local endpoint identity.');
    }
    const verification = verifyDirectRouteGrantV2({
        grant: handshake.grant,
        proof: handshake.proof,
        trustRoots: input.trustRoots,
        nowMs: input.nowMs,
        expected: {
            accountId: input.accountId,
            machineId: handshake.target.machineId,
            flowKind: handshake.grant.payload.flowKind as PeerFlowKindV1,
            routeKind: 'iroh_peer',
            endpointFingerprint: handshake.target.endpointId,
            iroh: {
                initiator: handshake.initiator,
                target: handshake.target,
                operationKind: handshake.flow,
            },
        },
    });
    if (!verification.valid) {
        throw new MachineCarrierError(verification.reasonCode, `Machine route grant rejected: ${verification.reasonCode}.`);
    }
    assertMachineCarrierEndpointIdentity(remoteEndpointId, input.authenticatedRemoteEndpointId);
    assertMachineCarrierEndpointIdentity(remoteEndpointId, input.expectedRemoteEndpointId);
    return { handshake, remoteEndpointId };
}
