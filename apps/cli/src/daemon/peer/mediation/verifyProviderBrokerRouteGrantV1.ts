import { SignedProviderBrokerQuotaRouteGrantV4Schema, createProviderBrokerQuotaRouteGrantSigningInputV4, type SignedProviderBrokerQuotaRouteGrantV4 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { SignedProviderBrokerActionRouteGrantV3Schema, createProviderBrokerActionRouteGrantSigningInputV3, type SignedProviderBrokerActionRouteGrantV3 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { isDeepStrictEqual } from 'node:util';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { SignedProviderBrokerRouteGrantV1Schema, SignedProviderBrokerRouteGrantV2Schema, createProviderBrokerRouteGrantSigningInputV1, createProviderBrokerRouteGrantSigningInputV2 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import type { SignedProviderBrokerRouteGrantV2 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import type { ProviderBrokerModelRouteGrantPayloadV1, ProviderBrokerWatcherRouteGrantPayloadV1,
    SignedProviderBrokerModelRouteGrantV1, SignedProviderBrokerWatcherRouteGrantV1,
    SignedProviderBrokerRouteGrantV1 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { findRouteGrantTrustRoot, isRouteGrantIssuedTooFarInFuture, verifyRouteGrantSignature, type DirectRouteGrantTrustRoot } from './verifyRouteGrantSignature';

type ProviderBrokerModelRouteGrantExpectedBindingV1 = Pick<ProviderBrokerModelRouteGrantPayloadV1,
    'teamId' | 'resourceId' | 'sourceRevision' | 'brokerPlacementFingerprint' | 'initiator' | 'target' | 'consumer' | 'application' | 'connectedPool' | 'poolRequest'>;
type ProviderBrokerWatcherRouteGrantExpectedBindingV1 = Pick<ProviderBrokerWatcherRouteGrantPayloadV1,
    'scope' | 'teamId' | 'resourceId' | 'resourceRevision' | 'source' | 'initiator' | 'target' | 'consumer' | 'activationBinding' | 'preview'>;
export type ProviderBrokerRouteGrantExpectedBindingV1 =
    ProviderBrokerModelRouteGrantExpectedBindingV1 | ProviderBrokerWatcherRouteGrantExpectedBindingV1;

/** The signed identity of one broker operation, as every carrier and handler
 * binds it. The model is deliberately not part of it: it is a current request
 * fact (`04-private-iroh-broker-transport.md:270`). */
export function providerBrokerRouteGrantExpectedBindingV1(
    authority: SignedProviderBrokerModelRouteGrantV1,
): ProviderBrokerModelRouteGrantExpectedBindingV1;
export function providerBrokerRouteGrantExpectedBindingV1(
    authority: SignedProviderBrokerWatcherRouteGrantV1,
): ProviderBrokerWatcherRouteGrantExpectedBindingV1;
export function providerBrokerRouteGrantExpectedBindingV1(
    authority: SignedProviderBrokerRouteGrantV1,
): ProviderBrokerRouteGrantExpectedBindingV1;
export function providerBrokerRouteGrantExpectedBindingV1(
    authority: SignedProviderBrokerRouteGrantV1,
): ProviderBrokerRouteGrantExpectedBindingV1 {
    const { payload } = authority;
    if ('scope' in payload) return {
        scope: payload.scope,
        teamId: payload.teamId,
        resourceId: payload.resourceId,
        resourceRevision: payload.resourceRevision,
        source: payload.source,
        initiator: payload.initiator,
        target: payload.target,
        consumer: payload.consumer,
        ...(payload.activationBinding ? { activationBinding: payload.activationBinding } : {}),
        ...(payload.preview ? { preview: payload.preview } : {}),
    };
    return {
        teamId: payload.teamId,
        resourceId: payload.resourceId,
        sourceRevision: payload.sourceRevision,
        brokerPlacementFingerprint: payload.brokerPlacementFingerprint,
        ...(payload.connectedPool ? { connectedPool: payload.connectedPool } : {}),
        ...(payload.poolRequest ? { poolRequest: payload.poolRequest } : {}),
        initiator: payload.initiator,
        target: payload.target,
        consumer: payload.consumer,
        application: payload.application,
    };
}
export type ProviderBrokerRouteGrantVerificationResultV1 =
    | Readonly<{ valid: true; authority: SignedProviderBrokerRouteGrantV1 }>
    | Readonly<{ valid: false; reasonCode: 'grant_invalid' | 'grant_unknown_key' | 'grant_bad_signature' | 'grant_expired' | 'grant_not_yet_valid' | 'grant_binding_mismatch' | 'transport_identity_mismatch' }>;

/** Transport admission only. Current Home resource/consumer admission must precede
 * application dispatch. The handler must retain this exact admitted authority
 * in trusted stream context and compare the request authority to it.
 *
 * QUIC authenticates possession of the signed initiator EndpointId. Existing
 * generic V2 peer proofs and their consumers remain unchanged.
 * Repeated admission is intentional: each HTTP connection opens another stream.
 */
export function verifyProviderBrokerRouteGrantV1(input: Readonly<{
    authority: unknown;
    trustRoots: readonly DirectRouteGrantTrustRoot[];
    nowMs: number;
    /** Carrier admission checks expiry once. Application requests on that
     * already-authenticated stream retain signature/binding checks without
     * turning the grant TTL into an operation or request lifetime. */
    enforceExpiry?: boolean;
    expected: ProviderBrokerRouteGrantExpectedBindingV1;
    /** Required transport-observed initiator identity, never a request claim. */
    authenticatedRemoteEndpointId: string;
}>): ProviderBrokerRouteGrantVerificationResultV1 {
    const parsed = SignedProviderBrokerRouteGrantV1Schema.safeParse(input.authority);
    if (!parsed.success) return { valid: false, reasonCode: 'grant_invalid' };
    const authority = parsed.data;
    const publicKey = findRouteGrantTrustRoot(input.trustRoots, authority.signature.keyId, input.nowMs);
    if (!publicKey) return { valid: false, reasonCode: 'grant_unknown_key' };
    if (!verifyRouteGrantSignature({ signingInput: createProviderBrokerRouteGrantSigningInputV1(authority.payload), signatureBase64Url: authority.signature.valueBase64Url, publicKey })) {
        return { valid: false, reasonCode: 'grant_bad_signature' };
    }
    if (input.enforceExpiry !== false && input.nowMs >= authority.payload.expiresAt) {
        return { valid: false, reasonCode: 'grant_expired' };
    }
    if (isRouteGrantIssuedTooFarInFuture(authority.payload.issuedAt, input.nowMs)) return { valid: false, reasonCode: 'grant_not_yet_valid' };
    const payload = authority.payload;
    const expected = input.expected;
    if ('scope' in payload || 'scope' in expected) {
        if (!('scope' in payload && 'scope' in expected)
            || !sameStrictJsonValue(providerBrokerRouteGrantExpectedBindingV1(authority), expected)) {
            return { valid: false, reasonCode: 'grant_binding_mismatch' };
        }
    } else if (
        payload.teamId !== expected.teamId
        || payload.resourceId !== expected.resourceId
        || payload.sourceRevision !== expected.sourceRevision
        || payload.brokerPlacementFingerprint !== expected.brokerPlacementFingerprint
        || payload.connectedPool !== expected.connectedPool
        || !isDeepStrictEqual(payload.poolRequest, expected.poolRequest)
        || payload.initiator.accountId !== expected.initiator.accountId
        || payload.initiator.machineId !== expected.initiator.machineId
        || payload.initiator.endpointId !== expected.initiator.endpointId
        || payload.target.custodianAccountId !== expected.target.custodianAccountId
        || payload.target.machineId !== expected.target.machineId
        || payload.target.endpointId !== expected.target.endpointId
        || payload.application.agentTargetKey !== expected.application.agentTargetKey
        || payload.application.implementationIdentity.pluginId !== expected.application.implementationIdentity.pluginId
        || payload.application.implementationIdentity.localId !== expected.application.implementationIdentity.localId
        || payload.application.endpointTemplateId !== expected.application.endpointTemplateId
        || payload.application.protocol !== expected.application.protocol
        || payload.consumer.kind !== expected.consumer.kind
        || (payload.consumer.kind === 'session'
            && (expected.consumer.kind !== 'session' || payload.consumer.sessionId !== expected.consumer.sessionId))
        || (payload.consumer.kind === 'execution_run'
            && (expected.consumer.kind !== 'execution_run' || payload.consumer.executionRunId !== expected.consumer.executionRunId))
    ) {
        return { valid: false, reasonCode: 'grant_binding_mismatch' };
    }
    if (input.authenticatedRemoteEndpointId !== payload.initiator.endpointId) {
        return { valid: false, reasonCode: 'transport_identity_mismatch' };
    }
    return { valid: true, authority };
}

export type ProviderBrokerRouteGrantExpectedBindingV2 = Omit<SignedProviderBrokerRouteGrantV2['payload'],
    'v' | 'grantId' | 'aud' | 'issuedAt' | 'expiresAt'>;

export function providerBrokerRouteGrantExpectedBindingV2(authority: SignedProviderBrokerRouteGrantV2): ProviderBrokerRouteGrantExpectedBindingV2 {
    const { v: _v, grantId: _grantId, aud: _aud, issuedAt: _issuedAt, expiresAt: _expiresAt, ...binding } = authority.payload;
    return binding;
}

/** The same signature/transport owner, with a distinct closed authority epoch.
 * The Account catalog is deliberately not interpreted at this boundary. */
export function verifyProviderBrokerRouteGrantV2(input: Readonly<{
    authority: unknown;
    trustRoots: readonly DirectRouteGrantTrustRoot[];
    nowMs: number;
    enforceExpiry?: boolean;
    expected: ProviderBrokerRouteGrantExpectedBindingV2;
    authenticatedRemoteEndpointId: string;
}>): Readonly<{ valid: true; authority: SignedProviderBrokerRouteGrantV2 }> | Extract<ProviderBrokerRouteGrantVerificationResultV1, { valid: false }> {
    const parsed = SignedProviderBrokerRouteGrantV2Schema.safeParse(input.authority);
    if (!parsed.success) return { valid: false, reasonCode: 'grant_invalid' };
    const authority = parsed.data;
    const publicKey = findRouteGrantTrustRoot(input.trustRoots, authority.signature.keyId, input.nowMs);
    if (!publicKey) return { valid: false, reasonCode: 'grant_unknown_key' };
    if (!verifyRouteGrantSignature({ signingInput: createProviderBrokerRouteGrantSigningInputV2(authority.payload), signatureBase64Url: authority.signature.valueBase64Url, publicKey })) {
        return { valid: false, reasonCode: 'grant_bad_signature' };
    }
    if (input.enforceExpiry !== false && input.nowMs >= authority.payload.expiresAt) return { valid: false, reasonCode: 'grant_expired' };
    if (isRouteGrantIssuedTooFarInFuture(authority.payload.issuedAt, input.nowMs)) return { valid: false, reasonCode: 'grant_not_yet_valid' };
    if (!isDeepStrictEqual(providerBrokerRouteGrantExpectedBindingV2(authority), input.expected)) return { valid: false, reasonCode: 'grant_binding_mismatch' };
    if (input.authenticatedRemoteEndpointId !== authority.payload.initiator.endpointId) return { valid: false, reasonCode: 'transport_identity_mismatch' };
    return { valid: true, authority };
}

export type ProviderBrokerActionRouteGrantExpectedBindingV3 = Omit<SignedProviderBrokerActionRouteGrantV3['payload'],
    'v' | 'grantId' | 'aud' | 'issuedAt' | 'expiresAt'>;
export function providerBrokerActionRouteGrantExpectedBindingV3(authority: SignedProviderBrokerActionRouteGrantV3): ProviderBrokerActionRouteGrantExpectedBindingV3 {
    const { v: _v, grantId: _grantId, aud: _aud, issuedAt: _issuedAt, expiresAt: _expiresAt, ...binding } = authority.payload;
    return binding;
}
/** Finite Action grants carry Home's one declaration/resource admission. */
export function verifyProviderBrokerActionRouteGrantV3(input: Readonly<{
    authority: unknown;
    trustRoots: readonly DirectRouteGrantTrustRoot[];
    nowMs: number;
    enforceExpiry?: boolean;
    expected?: ProviderBrokerActionRouteGrantExpectedBindingV3;
    authenticatedRemoteEndpointId: string;
}>): Readonly<{ valid: true; authority: SignedProviderBrokerActionRouteGrantV3 }> | Extract<ProviderBrokerRouteGrantVerificationResultV1, { valid: false }> {
    const parsed = SignedProviderBrokerActionRouteGrantV3Schema.safeParse(input.authority);
    if (!parsed.success) return { valid: false, reasonCode: 'grant_invalid' };
    const authority = parsed.data;
    const publicKey = findRouteGrantTrustRoot(input.trustRoots, authority.signature.keyId, input.nowMs);
    if (!publicKey) return { valid: false, reasonCode: 'grant_unknown_key' };
    if (!verifyRouteGrantSignature({ signingInput: createProviderBrokerActionRouteGrantSigningInputV3(authority.payload),
        signatureBase64Url: authority.signature.valueBase64Url, publicKey })) return { valid: false, reasonCode: 'grant_bad_signature' };
    if (input.enforceExpiry !== false && input.nowMs >= authority.payload.expiresAt) return { valid: false, reasonCode: 'grant_expired' };
    if (isRouteGrantIssuedTooFarInFuture(authority.payload.issuedAt, input.nowMs)) return { valid: false, reasonCode: 'grant_not_yet_valid' };
    if (input.expected && !isDeepStrictEqual(providerBrokerActionRouteGrantExpectedBindingV3(authority), input.expected)) return { valid: false, reasonCode: 'grant_binding_mismatch' };
    if (input.authenticatedRemoteEndpointId !== authority.payload.initiator.endpointId) return { valid: false, reasonCode: 'transport_identity_mismatch' };
    return { valid: true, authority };
}

export function verifyProviderBrokerQuotaRouteGrantV4(input: Readonly<{
    authority: unknown;
    trustRoots: readonly DirectRouteGrantTrustRoot[];
    nowMs: number;
    authenticatedRemoteEndpointId: string;
}>): Readonly<{ valid: true; authority: SignedProviderBrokerQuotaRouteGrantV4 }> | Extract<ProviderBrokerRouteGrantVerificationResultV1, { valid: false }> {
    const parsed = SignedProviderBrokerQuotaRouteGrantV4Schema.safeParse(input.authority);
    if (!parsed.success) return { valid: false, reasonCode: 'grant_invalid' };
    const authority = parsed.data;
    const publicKey = findRouteGrantTrustRoot(input.trustRoots, authority.signature.keyId, input.nowMs);
    if (!publicKey) return { valid: false, reasonCode: 'grant_unknown_key' };
    if (!verifyRouteGrantSignature({ signingInput: createProviderBrokerQuotaRouteGrantSigningInputV4(authority.payload),
        signatureBase64Url: authority.signature.valueBase64Url, publicKey })) return { valid: false, reasonCode: 'grant_bad_signature' };
    if (input.nowMs >= authority.payload.expiresAt) return { valid: false, reasonCode: 'grant_expired' };
    if (isRouteGrantIssuedTooFarInFuture(authority.payload.issuedAt, input.nowMs)) return { valid: false, reasonCode: 'grant_not_yet_valid' };
    if (input.authenticatedRemoteEndpointId !== authority.payload.initiator.endpointId) return { valid: false, reasonCode: 'transport_identity_mismatch' };
    return { valid: true, authority };
}
