import { createHash, randomUUID } from "node:crypto";
import { deriveMlDsa65PublicKey, signMlDsa65 } from '@happier-dev/protocol/crypto/mlDsa65';
import { PEER_ROUTE_EPHEMERAL_ML_DSA_65_KIND_V2, DirectRouteGrantScopeV2Schema, DirectRouteGrantPayloadV2Schema, createDirectRouteGrantSigningInputV2, type DirectRouteGrantPayloadV2, type DirectRouteGrantScopeV2, type DirectRouteGrantSignatureV2, type IrohPeerRouteBindingV2, type SignedDirectRouteGrantV2 } from '@happier-dev/protocol/machines/peer/mediation/directRouteGrantV2';
import { PEER_MEDIATION_RECEIPTS } from '@happier-dev/protocol/machines/peer/mediation/receipts';
import { validateMachineRpcGrantAllowedMethods } from '@happier-dev/protocol/machines/peer/mediation/rpc/routePolicyV1';
import { type AuthorizedPeerEndpointRouteKindV1 } from '@happier-dev/protocol/machines/peer/mediation/routeKind';
import { type PeerFlowKindV1 } from '@happier-dev/protocol/machines/peer/mediation/flowKind';

import { createServerAuthPurposeKeyReader, readLegacyServerMasterSecret } from "@/modules/serverKeyring";
import { deriveEd25519SigningSeed as deriveSigningSeed } from "@/app/crypto/derivedEd25519SigningKey";

const PEER_MEDIATION_ROUTE_GRANT_SIGNING_DOMAIN = "happier.machine-route-grant.v2";
const readPurposeKeys = createServerAuthPurposeKeyReader(PEER_MEDIATION_ROUTE_GRANT_SIGNING_DOMAIN);

type SigningKeyCapability = Readonly<{
    keyId: string;
    publicKey: string;
    expiresAt: number | null;
}>;

type SigningConfig = Extract<PeerMediationGrantSigningConfig, { ok: true }>;

// Single-entry cache keyed by exact secret material so rotated secrets are dropped immediately.
let memoizedDerivedSigningConfig: Readonly<{
    ring: ReturnType<typeof readPurposeKeys>;
    legacy: string | undefined;
    signing: SigningConfig;
}> | undefined;

export type PeerMediationGrantSigningConfig =
    | Readonly<{
        ok: true;
        keyId: string;
        /** The 32-byte ML-DSA-65 seed. */
        secretKey: Uint8Array;
        capability: SigningKeyCapability;
        /** Every key this Home's permissions may be signed with: the active one first, then the retained ones. */
        trustRoots: readonly SigningKeyCapability[];
    }>
    | Readonly<{ ok: false; reasonCode: "missing_server_secret" }>;

export type MintDirectRouteGrantV2Input = Readonly<{
    accountId: string;
    machineId: string;
    flowKind: PeerFlowKindV1;
    routeKind: AuthorizedPeerEndpointRouteKindV1 | "server_relay";
    callerAuthority?: "present_user" | "account_automation";
    scope: DirectRouteGrantScopeV2;
    endpointFingerprint?: string;
    nowMs: number;
    ttlMs: number | null;
    serverGateEnabled: boolean;
    signingKey: Readonly<{ keyId: string; secretKey: Uint8Array }>;
    /** Required for `iroh_peer` grants: the signed machine/1 initiator/target relationship. */
    iroh?: IrohPeerRouteBindingV2;
    ephemeralPublicKeyBase64Url: string;
}>;

export type MintDirectRouteGrantV2Result =
    | Readonly<{
        ok: true;
        grant: SignedDirectRouteGrantV2;
        receipt: typeof PEER_MEDIATION_RECEIPTS.routeGrantMinted;
    }>
    | Readonly<{
        ok: false;
        reasonCode:
        | "blocked_by_server_policy"
        | "server_relay_not_grantable"
        | "machine_rpc_requires_pms5_classification"
        | "machine_rpc_method_server_required"
        | "invalid_scope"
        | "invalid_ttl";
        receipt: typeof PEER_MEDIATION_RECEIPTS.routeGrantRejected;
    }>;

function toBase64Url(bytes: Uint8Array): string {
    return Buffer.from(bytes).toString("base64url");
}

function deriveGrantSigner(seed: Uint8Array) {
    const publicKey = deriveMlDsa65PublicKey(seed);
    const capability = {
        keyId: createHash("sha256").update(publicKey).digest("hex"),
        publicKey: toBase64Url(publicKey),
        expiresAt: null,
    };
    return { secretKey: seed, capability };
}

function readDerivedSigningConfig(env: NodeJS.ProcessEnv): SigningConfig | undefined {
    const ring = readPurposeKeys(env);
    const legacy = readLegacyServerMasterSecret(env);
    if (!ring && !legacy) {
        memoizedDerivedSigningConfig = undefined;
        return undefined;
    }
    if (memoizedDerivedSigningConfig && memoizedDerivedSigningConfig.ring === ring && memoizedDerivedSigningConfig.legacy === legacy) {
        return memoizedDerivedSigningConfig.signing;
    }
    const legacySeed = legacy && deriveSigningSeed(legacy, PEER_MEDIATION_ROUTE_GRANT_SIGNING_DOMAIN);
    const activeSeed = ring?.active || legacySeed;
    if (!activeSeed) return undefined;
    const { secretKey, capability } = deriveGrantSigner(activeSeed);
    const retained = new Map<string, SigningKeyCapability>();
    for (const seed of [...(ring?.previous ?? []), ...(ring && legacySeed ? [legacySeed] : [])]) {
        const previous = deriveGrantSigner(seed).capability;
        if (previous.keyId !== capability.keyId) retained.set(previous.keyId, previous);
    }
    const signing: SigningConfig = {
        ok: true, keyId: capability.keyId, secretKey, capability, trustRoots: [capability, ...retained.values()],
    };
    memoizedDerivedSigningConfig = { ring, legacy, signing };
    return signing;
}

export function resolvePeerMediationGrantSigningConfig(env: NodeJS.ProcessEnv): PeerMediationGrantSigningConfig {
    const signing = readDerivedSigningConfig(env);
    return signing
        ? { ...signing, secretKey: new Uint8Array(signing.secretKey) }
        : { ok: false, reasonCode: "missing_server_secret" };
}

type MintDirectRouteGrantFailure = Extract<MintDirectRouteGrantV2Result, Readonly<{ ok: false }>>;

function rejectMint(reasonCode: MintDirectRouteGrantFailure["reasonCode"]): MintDirectRouteGrantFailure {
    return {
        ok: false,
        reasonCode,
        receipt: PEER_MEDIATION_RECEIPTS.routeGrantRejected,
    };
}

function validateDirectRouteGrantMintEnvelope(input: MintDirectRouteGrantV2Input & Readonly<{ ttlMs: number }>):
    | Readonly<{ ok: true; grantExpiresAt: number }>
    | MintDirectRouteGrantFailure {
    if (!input.serverGateEnabled) {
        return rejectMint("blocked_by_server_policy");
    }
    if (input.routeKind === "server_relay") {
        return rejectMint("server_relay_not_grantable");
    }
    if (!Number.isFinite(input.ttlMs) || input.ttlMs <= 0) {
        return rejectMint("invalid_ttl");
    }
    const grantExpiresAt = input.nowMs + input.ttlMs;
    if (!Number.isSafeInteger(grantExpiresAt)) {
        return rejectMint("invalid_ttl");
    }
    return { ok: true, grantExpiresAt };
}

/** The native stream opens only a prepared Sync target; it is not a Machine RPC. */
export function isWorkspaceSyncMachineCarrierGrant(input: Pick<MintDirectRouteGrantV2Input, 'routeKind' | 'iroh' | 'scope'>): boolean {
    const scope = input.scope;
    return scope.kind === 'machine_rpc'
        && input.routeKind === 'iroh_peer'
        && input.iroh?.operationKind === 'workspace_sync'
        && input.iroh.initiator.kind === 'machine'
        && scope.allowedMethods.length === 1
        && scope.allowedMethods[0] === 'workspace.sync'
        && scope.sessionId === undefined
        && scope.highRiskSingleUseMethods?.length === 1
        && scope.highRiskSingleUseMethods[0] === 'workspace.sync';
}

function validateDirectRouteGrantV2MintInput(input: MintDirectRouteGrantV2Input):
    | Readonly<{ ok: true; scope: DirectRouteGrantScopeV2; grantExpiresAt: number | null }>
    | MintDirectRouteGrantFailure {
    const scope = DirectRouteGrantScopeV2Schema.safeParse(input.scope);
    if (!scope.success || scope.data.kind !== input.flowKind) {
        return rejectMint("invalid_scope");
    }
    if (input.ttlMs === null) {
        if (scope.data.kind !== 'tcp_tunnel' || !scope.data.preview || input.routeKind !== 'iroh_peer') return rejectMint('invalid_ttl');
        if (!input.serverGateEnabled) return rejectMint('blocked_by_server_policy');
        return { ok: true, scope: scope.data, grantExpiresAt: null };
    }
    const envelope = validateDirectRouteGrantMintEnvelope({ ...input, ttlMs: input.ttlMs });
    if (!envelope.ok) return envelope;
    if (scope.data.kind === "machine_rpc") {
        // workspace.sync labels the native Mutagen stream, not a dispatchable
        // Machine RPC. Admit only its existing single-operation machine/1
        // envelope; ordinary RPC grants still use the canonical RPC policy.
        const workspaceCarrier = isWorkspaceSyncMachineCarrierGrant({ ...input, scope: scope.data });
        if (!workspaceCarrier) {
            const methods = validateMachineRpcGrantAllowedMethods(scope.data.allowedMethods);
            if (!methods.ok) return rejectMint(methods.reasonCode);
        }
    }
    return { ok: true, scope: scope.data, grantExpiresAt: envelope.grantExpiresAt };
}

/** Neutral signing primitive. Key custody and public-root projection remain in
 * resolvePeerMediationGrantSigningConfig; application owners validate payloads.
 */
export function signRouteGrantPayload(input: Readonly<{
    signingInput: string;
    signingKey: Readonly<{ keyId: string; secretKey: Uint8Array }>;
}>): DirectRouteGrantSignatureV2 {
    return {
        keyId: input.signingKey.keyId,
        alg: "ml-dsa-65",
        valueBase64Url: toBase64Url(signMlDsa65(Buffer.from(input.signingInput, "utf8"), input.signingKey.secretKey)),
    };
}

export function mintDirectRouteGrantV2(input: MintDirectRouteGrantV2Input): MintDirectRouteGrantV2Result {
    const validated = validateDirectRouteGrantV2MintInput(input);
    if (!validated.ok) return validated;
    if (input.routeKind === "server_relay") return rejectMint("server_relay_not_grantable");

    const candidate: DirectRouteGrantPayloadV2 = {
        v: 2,
        grantId: `grant_${randomUUID()}`,
        grantFamilyId: `grant_family_${randomUUID()}`,
        accountId: input.accountId,
        machineId: input.machineId,
        flowKind: input.flowKind,
        routeKind: input.routeKind,
        scope: validated.scope,
        ...(input.callerAuthority ? { callerAuthority: input.callerAuthority } : {}),
        iat: input.nowMs,
        exp: validated.grantExpiresAt,
        aud: "happier-daemon-route-grant",
        ...(input.endpointFingerprint ? { endpointFingerprint: input.endpointFingerprint } : {}),
        ...(input.iroh ? { iroh: input.iroh } : {}),
        proofKind: PEER_ROUTE_EPHEMERAL_ML_DSA_65_KIND_V2,
        ephemeralPublicKeyBase64Url: input.ephemeralPublicKeyBase64Url,
    };
    const parsed = DirectRouteGrantPayloadV2Schema.safeParse(candidate);
    if (!parsed.success) {
        return {
            ok: false,
            reasonCode: "invalid_scope",
            receipt: PEER_MEDIATION_RECEIPTS.routeGrantRejected,
        };
    }
    return {
        ok: true,
        grant: {
            payload: parsed.data,
            signature: signRouteGrantPayload({ signingInput: createDirectRouteGrantSigningInputV2(parsed.data), signingKey: input.signingKey }),
        },
        receipt: PEER_MEDIATION_RECEIPTS.routeGrantMinted,
    };
}
