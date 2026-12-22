import { createHash } from "node:crypto";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { createPluginInstallationManifestPublisherSigningInputV1, PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1, PluginInstallationManifestPublisherHeaderV1Schema, stringifyPluginInstallationManifestCanonicalJsonV1, writePluginInstallationManifestCanonicalJsonV1, type PluginInstallationManifestPublisherHeaderV1 } from '@happier-dev/protocol/plugins/installations/manifests';
import tweetnacl from "tweetnacl";

import { db } from "@/storage/db";
import { matchesDecodedJsonCanonicalSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import type { PluginUiArtifactDigestV1 } from '@happier-dev/protocol/plugins/ui/artifactIntegrity';
import type { AutomationEventActionHttpCallerV1 } from '@happier-dev/protocol/automations/event';
import type { verifyExternalActionMachinePublicationRequester } from '@/app/auth/externalActionExecutionAuthorization';

type RequesterOperationPurpose = Pick<Parameters<typeof verifyExternalActionMachinePublicationRequester>[0],
    'previewCreate' | 'onVerifiedRequesterAuthentication'>;

const DEFAULT_PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_PROOF_MAX_AGE_MS = 5 * 60_000;
const DEFAULT_PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_PROOF_CLOCK_SKEW_MS = 60_000;

export class PluginInstallationPublisherProofError extends Error {
    readonly code:
        | "required"
        | "invalid"
        | "expired";

    constructor(code: PluginInstallationPublisherProofError["code"], message: string) {
        super(message);
        this.name = "PluginInstallationPublisherProofError";
        this.code = code;
    }
}

export type VerifiedPluginInstallationPublisher = Readonly<{
    machineId: string;
    installationId: string;
    readClaimManifestDigest?: (wireManifest: unknown, admittedManifest: unknown) => PluginUiArtifactDigestV1 | undefined;
    requesterOperation?: Readonly<{ accountId: string; custodianAccountId: string; requestId: string }>;
}>;

export type VerifiedPluginInstallationPublisherMachine = Readonly<{
    accountId: string;
    kind: string;
    encryptionMode: string | null;
}>;

/**
 * Authority established from the signed publisher header before a route
 * allocates or parses its body. The expected body hash stays coupled to that
 * exact verified header until the route binds the parsed body.
 */
export type VerifiedPluginInstallationPublisherPreBody = Readonly<{
    publisher: VerifiedPluginInstallationPublisher;
    expectedBodySha256Base64Url: string;
}>;

export function readPluginInstallationPublisherHeaderValue(
    headers: Record<string, string | string[] | undefined> | undefined,
): string | null {
    const value = headers?.[PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]
        ?? headers?.[PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1.toLowerCase()];
    if (Array.isArray(value)) {
        return value[0] ?? null;
    }
    return typeof value === "string" && value.trim().length > 0 ? value : null;
}

export function readPluginInstallationPublisherHeader(
    headers: Record<string, string | string[] | undefined> | undefined,
): PluginInstallationManifestPublisherHeaderV1 | null {
    const raw = readPluginInstallationPublisherHeaderValue(headers);
    if (!raw) return null;
    try {
        const decoded = Buffer.from(raw, "base64url").toString("utf8");
        return PluginInstallationManifestPublisherHeaderV1Schema.parse(JSON.parse(decoded));
    } catch {
        throw new PluginInstallationPublisherProofError(
            "invalid",
            "Invalid plugin installation publisher proof",
        );
    }
}

function readPositiveIntegerEnv(name: string, fallback: number): number {
    const raw = process.env[name];
    if (!raw) return fallback;
    const parsed = Number(raw);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function createPublisherBodyHash(body: unknown): string {
    return createHash("sha256")
        .update(stringifyPluginInstallationManifestCanonicalJsonV1(body ?? null))
        .digest("base64url");
}

export function resolvePluginInstallationPublisherProofExpiresAt(
    proof: PluginInstallationManifestPublisherHeaderV1["proof"],
): Date {
    const maxAgeMs = readPositiveIntegerEnv(
        "HAPPIER_PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_PROOF_MAX_AGE_MS",
        DEFAULT_PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_PROOF_MAX_AGE_MS,
    );
    return new Date(proof.issuedAt + maxAgeMs);
}

function assertPublisherProofFresh(proof: PluginInstallationManifestPublisherHeaderV1["proof"]): void {
    const now = Date.now();
    const expiresAt = resolvePluginInstallationPublisherProofExpiresAt(proof);
    const clockSkewMs = readPositiveIntegerEnv(
        "HAPPIER_PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_PROOF_CLOCK_SKEW_MS",
        DEFAULT_PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_PROOF_CLOCK_SKEW_MS,
    );
    if (proof.issuedAt > now + clockSkewMs || now > expiresAt.getTime()) {
        throw new PluginInstallationPublisherProofError(
            "expired",
            "Plugin installation publisher proof is expired",
        );
    }
}

export async function verifyPluginInstallationPublisherHeaderBeforeBody(params: Readonly<{
    accountId: string | null;
    machineReader?: Pick<typeof db, "machine">;
    expectedMachineId?: string;
    onResolvedMachineAccountId?: (accountId: string) => void;
    onResolvedVerifiedMachine?: (machine: VerifiedPluginInstallationPublisherMachine) => void;
    onVerifiedInstallationPublicKey?: (publicKey: Uint8Array) => void;
    request: Readonly<{
        method?: string;
        headers?: Record<string, string | string[] | undefined>;
    }>;
    path: string;
    required?: boolean;
}>): Promise<VerifiedPluginInstallationPublisherPreBody | null> {
    const header = readPluginInstallationPublisherHeader(params.request.headers);
    if (!header) {
        if (params.required) {
            throw new PluginInstallationPublisherProofError(
                "required",
                "Plugin installation publisher proof is required",
            );
        }
        return null;
    }
    const { proof } = header;
    assertPublisherProofFresh(proof);
    if (proof.method !== params.request.method || proof.path !== params.path) {
        throw new PluginInstallationPublisherProofError(
            "invalid",
            "Plugin installation publisher proof request binding is invalid",
        );
    }
    if (params.expectedMachineId !== undefined && proof.machineId !== params.expectedMachineId) {
        throw new PluginInstallationPublisherProofError(
            "invalid",
            "Plugin installation publisher proof machine mismatch",
        );
    }
    const resolveAccountId = params.accountId === null
        || params.onResolvedMachineAccountId !== undefined
        || params.onResolvedVerifiedMachine !== undefined;
    const includeVerifiedMachine = params.onResolvedVerifiedMachine !== undefined;
    const machine = await (params.machineReader ?? db).machine.findFirst({
        where: params.accountId === null
            ? { id: proof.machineId }
            : {
                accountId: params.accountId,
                id: proof.machineId,
            },
        select: {
            ...(resolveAccountId ? { accountId: true } : {}),
            ...(includeVerifiedMachine ? { kind: true, account: { select: { encryptionMode: true } } } : {}),
            installationId: true,
            installationPublicKey: true,
            replacedByMachineId: true,
            revokedAt: true,
        },
    });
    if (
        !machine
        || machine.revokedAt
        || machine.replacedByMachineId
        || machine.installationId !== proof.installationId
        || !machine.installationPublicKey
    ) {
        throw new PluginInstallationPublisherProofError(
            "invalid",
            "Plugin installation publisher proof machine is not trusted",
        );
    }
    const publicKey = new Uint8Array(machine.installationPublicKey);
    const signature = Buffer.from(proof.signatureBase64Url, "base64url");
    if (
        publicKey.length !== tweetnacl.sign.publicKeyLength
        || signature.length !== tweetnacl.sign.signatureLength
    ) {
        throw new PluginInstallationPublisherProofError(
            "invalid",
            "Plugin installation publisher proof signature is invalid",
        );
    }
    const verified = tweetnacl.sign.detached.verify(
        createPluginInstallationManifestPublisherSigningInputV1({
            proof: {
                v: proof.v,
                alg: proof.alg,
                machineId: proof.machineId,
                installationId: proof.installationId,
                issuedAt: proof.issuedAt,
                nonce: proof.nonce,
                method: proof.method,
                path: proof.path,
                bodySha256Base64Url: proof.bodySha256Base64Url,
            },
        }),
        new Uint8Array(signature),
        publicKey,
    );
    if (!verified) {
        throw new PluginInstallationPublisherProofError(
            "invalid",
            "Plugin installation publisher proof signature is invalid",
        );
    }
    params.onVerifiedInstallationPublicKey?.(publicKey);
    if (params.onResolvedMachineAccountId) {
        params.onResolvedMachineAccountId((machine as Readonly<{ accountId: string }>).accountId);
    }
    if (params.onResolvedVerifiedMachine) {
        const verifiedRow = machine as unknown as Readonly<{
            accountId: string;
            kind: string;
            account?: Readonly<{ encryptionMode: string | null }> | null;
        }>;
        params.onResolvedVerifiedMachine({
            accountId: verifiedRow.accountId,
            kind: verifiedRow.kind,
            encryptionMode: verifiedRow.account?.encryptionMode ?? null,
        });
    }
    return {
        publisher: {
            machineId: proof.machineId,
            installationId: proof.installationId,
        },
        expectedBodySha256Base64Url: proof.bodySha256Base64Url,
    };
}

/**
 * Binds one already-authorized publisher header to the canonical parsed body.
 * It intentionally performs no second authority decision: callers that need
 * pre-body admission carry the prepared proof from their onRequest hook.
 */
export function verifyPluginInstallationPublisherBodyBinding(params: Readonly<{
    proof: VerifiedPluginInstallationPublisherPreBody;
    body?: unknown;
}>): VerifiedPluginInstallationPublisher {
    return bindPublisherBodyDigest(params.proof, createPublisherBodyHash(params.body));
}

function bindPublisherBodyDigest(
    proof: VerifiedPluginInstallationPublisherPreBody,
    digest: string,
): VerifiedPluginInstallationPublisher {
    if (proof.expectedBodySha256Base64Url !== digest) {
        throw new PluginInstallationPublisherProofError(
            "invalid",
            "Plugin installation publisher proof body binding is invalid",
        );
    }
    return proof.publisher;
}

/** The value whose canonical JSON computePluginManifestDigestV2 hashes; its keys stay in canonical order. */
function manifestDigestPreimage(value: unknown): unknown {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
        return value;
    }
    const manifest = value as Readonly<Record<string, unknown>>;
    const contributes = manifest.contributes;
    if (contributes === null || typeof contributes !== "object" || Array.isArray(contributes)) {
        return value;
    }
    const contributions = contributes as Readonly<Record<string, unknown>>;
    const modelPacks = contributions.modelPacks;
    if (
        !Array.isArray(modelPacks)
        || !modelPacks.every(pack => pack !== null && typeof pack === "object"
            && (pack as Readonly<Record<string, unknown>>).task === undefined)
    ) {
        return value;
    }
    const { modelPacks: _ignored, ...otherContributions } = contributions;
    const renamed = Object.entries({ ...otherContributions, voiceModelPacks: modelPacks });
    return { ...manifest, contributes: Object.fromEntries(renamed.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) };
}

async function bindPublisherBodyCooperatively(
    proof: VerifiedPluginInstallationPublisherPreBody,
    body: unknown,
    collectClaimManifestDigests: boolean,
): Promise<VerifiedPluginInstallationPublisher> {
    const hash = createHash("sha256");
    const bindings = collectClaimManifestDigests
        ? new WeakMap<object, { preimage: unknown; digest: PluginUiArtifactDigestV1 }>()
        : undefined;
    await writePluginInstallationManifestCanonicalJsonV1(body, chunk => { hash.update(chunk); }, yieldToEventLoop,
        bindings ? manifest => ({
            write() {},
            finish(normalizedManifest) {
                // Hash the stored identity's spelling, not the wire's: they differ in the legacy
                // voiceModelPacks name, and a mismatch makes every claim canonicalize its body again.
                const preimage = manifestDigestPreimage(normalizedManifest);
                bindings.set(manifest, { preimage,
                    digest: `sha256:${createHash("sha256").update(JSON.stringify(preimage)).digest("hex")}` });
            },
        }) : undefined);
    const publisher = bindPublisherBodyDigest(proof, hash.digest("base64url"));
    if (!bindings) return publisher;
    return {
        ...publisher,
        readClaimManifestDigest(wireManifest, admittedManifest) {
            if (wireManifest === null || typeof wireManifest !== "object") return undefined;
            const binding = bindings.get(wireManifest);
            bindings.delete(wireManifest);
            // Admission may normalize the body further; reuse only an identical preimage.
            return binding && matchesDecodedJsonCanonicalSigningInput(binding.preimage, manifestDigestPreimage(admittedManifest))
                ? binding.digest : undefined;
        },
    };
}

/**
 * Legacy one-call consumers retain the same behavior while delegating both
 * proof phases to the one canonical owner.
 */
export async function verifyPluginInstallationPublisherHeader(params: RequesterOperationPurpose & Readonly<{
    accountId: string | null;
    machineReader?: Pick<typeof db, "machine">;
    expectedMachineId?: string;
    onResolvedMachineAccountId?: (accountId: string) => void;
    onResolvedVerifiedMachine?: (machine: VerifiedPluginInstallationPublisherMachine) => void;
    onVerifiedInstallationPublicKey?: (publicKey: Uint8Array) => void;
    requesterOperation?: AutomationEventActionHttpCallerV1['requesterOperation'];
    allowsRequesterAdmittedAction?: (actionId: string) => boolean;
    settlement?: PluginInstallationPublisherSettlementCaller;
    request: Readonly<{
        method?: string;
        headers?: Record<string, string | string[] | undefined>;
        body?: unknown;
    }>;
    path: string;
    required?: boolean;
    cooperativeBodyBinding?: true | 'decoded-collection-claims';
}>): Promise<VerifiedPluginInstallationPublisher | null> {
    let resolvedMachineAccountId: string | undefined;
    const trackResolvedMachineAccountId = params.accountId === null || params.onResolvedMachineAccountId !== undefined;
    const preBodyProof = await verifyPluginInstallationPublisherHeaderBeforeBody({
        ...params,
        ...(trackResolvedMachineAccountId
            ? {
                onResolvedMachineAccountId: (accountId: string) => {
                    resolvedMachineAccountId = accountId;
                    params.onResolvedMachineAccountId?.(accountId);
                },
            }
            : {}),
    });
    if (!preBodyProof) return null;
    const publisher = params.cooperativeBodyBinding
        ? await bindPublisherBodyCooperatively(preBodyProof, params.request.body, params.cooperativeBodyBinding === 'decoded-collection-claims')
        : verifyPluginInstallationPublisherBodyBinding({ proof: preBodyProof, body: params.request.body });
    const effectiveAccountId = params.accountId ?? resolvedMachineAccountId;
    if (!effectiveAccountId) {
        if (params.requesterOperation) {
            throw new PluginInstallationPublisherProofError(
                "invalid",
                "Plugin installation publisher account is required",
            );
        }
        return publisher;
    }
    return await verifyPluginInstallationPublisherRequesterOperation({
        publisher, accountId: effectiveAccountId, requesterOperation: params.requesterOperation,
        previewCreate: params.previewCreate, onVerifiedRequesterAuthentication: params.onVerifiedRequesterAuthentication,
        ...(params.allowsRequesterAdmittedAction ? { allowsAdmittedAction: params.allowsRequesterAdmittedAction } : {}),
        ...(params.settlement ? { settlement: params.settlement } : {}),
    });
}

/** The Event-host caller whose settlement of the admitted operation a route publishes. */
export type PluginInstallationPublisherSettlementCaller = Readonly<{
    pluginId: string;
    materializationId: string;
    /** An Event admission settles only through the exact Event it publishes. */
    eventRef?: Readonly<{ pluginId: string; localId: string }>;
}>;

/** The installation proves the physical writer and Home's signed root selects its requester.
 * Event settlement and finite preview Create reads consume the admitted role. */
export async function verifyPluginInstallationPublisherRequesterOperation(params: RequesterOperationPurpose & Readonly<{
    publisher: VerifiedPluginInstallationPublisher;
    accountId: string;
    requesterOperation?: AutomationEventActionHttpCallerV1['requesterOperation'];
    allowsAdmittedAction?: (actionId: string) => boolean;
    settlement?: PluginInstallationPublisherSettlementCaller;
}>): Promise<VerifiedPluginInstallationPublisher> {
    if (!params.requesterOperation) return params.publisher;
    const { verifyExternalActionMachinePublicationRequester } = await import('@/app/auth/externalActionExecutionAuthorization');
    // An Event admission names its own plugin's Event; a foreign Event never settles here.
    const settlement = params.settlement && (!params.settlement.eventRef
        || params.settlement.eventRef.pluginId === params.settlement.pluginId) ? params.settlement : undefined;
    const accountId = await verifyExternalActionMachinePublicationRequester({
        authorizationToken: params.requesterOperation.authorizationToken,
        requestId: params.requesterOperation.requestId,
        custodianAccountId: params.accountId,
        machineId: params.publisher.machineId,
        installationId: params.publisher.installationId,
        previewCreate: params.previewCreate, onVerifiedRequesterAuthentication: params.onVerifiedRequesterAuthentication,
        ...(params.allowsAdmittedAction ? { allowsAdmittedAction: params.allowsAdmittedAction } : {}),
        ...(settlement ? { completesAdmittedAction: async (actionId: string) => {
            const [{ doesCurrentAutomationEventCallerCompleteActionTx }, { getOrCreateServerIdentityId }] = await Promise.all([
                import('@/app/automations/automationEventCurrentness'), import('@/app/serverIdentity/serverIdentity')]);
            return await doesCurrentAutomationEventCallerCompleteActionTx({ tx: db,
                serverIdentityId: await getOrCreateServerIdentityId(process.env), actionId,
                ...(settlement.eventRef ? { eventLocalId: settlement.eventRef.localId } : {}),
                caller: { pluginId: settlement.pluginId, materializationId: settlement.materializationId,
                    machineId: params.publisher.machineId, machineInstallationId: params.publisher.installationId,
                    materializationAccountId: params.accountId } });
        } } : {}),
    });
    if (!accountId) throw new PluginInstallationPublisherProofError('invalid', 'Invalid admitted requester publication');
    return { ...params.publisher, requesterOperation: { accountId, custodianAccountId: params.accountId,
        requestId: params.requesterOperation.requestId } };
}
