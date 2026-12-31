import * as privacyKit from "privacy-kit";
import tweetnacl from "tweetnacl";
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod/mini";
import { canonicalizeKeyChallengeV2AudienceOrigin, createKeyChallengeProofSigningInputV3, type KeyChallengeContinuationV1, type KeyChallengeProofSuite, type KeyChallengeV2IssueResponse } from '@happier-dev/protocol/auth/keyChallenge';
import { verifyAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { decodePasswordCredentialFieldV1 } from '@happier-dev/protocol/auth/accountPasswordCredential';
import { ACCOUNT_RECOVERY_ROTATION_CONTINUATION_KIND_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { createPasswordCredentialMutationDigestV1, createPasswordMutationChallengeSigningInputV1, createPasswordMutationChallengeSigningInputV3, PasswordMutationChallengeV1Schema, PASSWORD_CREDENTIAL_MUTATION_OPERATION_V1, type PasswordCredentialMutationV1, type PasswordMutationChallengeProofV1, type PasswordMutationChallengeV1 } from '@happier-dev/protocol/auth/passwordMutationChallenge';
import { db } from "@/storage/db";
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { isActiveHomeAccountStatus } from '@happier-dev/protocol/home/governance';
import { SERVER_CONFIG } from "@happier-dev/protocol/serverConfig/registry";
import { readHomeConfigValueSource } from "@/app/home/settings/homeConfigProvenance";
import { resolveConfiguredCanonicalServerUrl, resolveConfiguredPublicServerUrl } from "@/app/serverUrls/effectiveServerUrls";
import { getOrCreateServerIdentityId, readCurrentServerIdentityId } from "@/app/serverIdentity/serverIdentity";

const KEY_CHALLENGE_V2_TTL_MS = 5 * 60_000;
const ACCOUNT_DIRECTORY_CHALLENGE_ID_PREFIX = "account_directory:";

export type KeyChallengeV2LoginPurpose = "account" | "account_directory";

type KeyChallengeV2Operation = KeyChallengeContinuationV1 | Readonly<{
    kind: typeof PASSWORD_CREDENTIAL_MUTATION_OPERATION_V1;
    digest: string;
}>;

/**
 * The stored form of "this Home has no configured address". The column takes no null, and a canonical
 * origin always has a scheme, so this value never equals one.
 */
const NO_AUDIENCE_ORIGIN = "no-origin";

export type IssuedKeyChallengeV2 = Omit<KeyChallengeV2IssueResponse, "audience"> & {
    audience: { origin: string | null; serverIdentityId: string };
};

/** The default audience and the only audience for Account Directory challenges. */
export function resolveStableKeyChallengeV2AudienceOrigin(env: NodeJS.ProcessEnv): string | null {
    return canonicalizeKeyChallengeV2AudienceOrigin(resolveConfiguredCanonicalServerUrl(env));
}

/** Only addresses configured by the Home or deployment can be selected as public proof audiences. */
function resolvePublicKeyChallengeV2AudienceOrigin(
    env: NodeJS.ProcessEnv,
    purpose: KeyChallengeV2LoginPurpose,
): string | null {
    if (purpose === "account_directory"
        || readHomeConfigValueSource(env, SERVER_CONFIG.HAPPIER_PUBLIC_SERVER_URL.key) === "inferred") return null;
    return canonicalizeKeyChallengeV2AudienceOrigin(resolveConfiguredPublicServerUrl(env));
}

function isChallengeIdForPurpose(challengeId: string, purpose: KeyChallengeV2LoginPurpose): boolean {
    const directory = challengeId.startsWith(ACCOUNT_DIRECTORY_CHALLENGE_ID_PREFIX);
    return purpose === "account_directory" ? directory : !directory;
}

/**
 * The only native method whose verifier runs before the challenge is issued.
 * Widening this is a product decision, not a mechanical one: every value here
 * becomes credential provenance the Team policy owner trusts.
 */
export type KeyChallengeV2VerifiedNativeMethodId = "email_password";
const VERIFIED_NATIVE_PASSWORD_EVIDENCE_PREFIX = "email_password:v1:";

// Native identities are generated CUIDs by AccountIdentityLifecycle (25 characters).
// Together with the maximum credential revision this encodes to 98 characters,
// within the existing MySQL VARCHAR(191) challenge evidence column.
const VerifiedNativePasswordEvidenceV1Schema = z.strictObject({
    nativeIdentityId: z.string().check(z.minLength(1), z.maxLength(256)),
    credentialRevision: z.number().check(z.int(), z.minimum(1), z.maximum(2_147_483_647)),
});
export type VerifiedNativePasswordEvidenceV1 = z.infer<typeof VerifiedNativePasswordEvidenceV1Schema>;

export function encodeVerifiedNativePasswordEvidenceV1(evidence: VerifiedNativePasswordEvidenceV1): string {
    return `${VERIFIED_NATIVE_PASSWORD_EVIDENCE_PREFIX}${JSON.stringify(VerifiedNativePasswordEvidenceV1Schema.parse(evidence))}`;
}

export function decodeVerifiedNativePasswordEvidenceV1(value: string | null): VerifiedNativePasswordEvidenceV1 | null {
    if (!value?.startsWith(VERIFIED_NATIVE_PASSWORD_EVIDENCE_PREFIX)) return null;
    try {
        const parsed = VerifiedNativePasswordEvidenceV1Schema.safeParse(JSON.parse(value.slice(VERIFIED_NATIVE_PASSWORD_EVIDENCE_PREFIX.length)));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

type KeyChallengeV2IssueParams = Readonly<{
    purpose: KeyChallengeV2LoginPurpose;
    expectedAccountId?: string;
    env: NodeJS.ProcessEnv;
    requestedAudienceOrigin?: string | null;
    passwordMutation?: PasswordCredentialMutationV1;
    continuation?: KeyChallengeContinuationV1;
    /**
     * Set only by a server-side verifier that has already proven this exact
     * Account's native factor. It is never derived from request input.
     */
    verifiedNativeMethodId?: KeyChallengeV2VerifiedNativeMethodId;
    verifiedNativePasswordEvidence?: VerifiedNativePasswordEvidenceV1;
    /** Keep verified-factor issuance in the caller's Account-fenced transaction. */
    writer?: Pick<Tx, "keyChallengeV2" | "simpleCache">;
}>;

/**
 * Issues the incumbent five-minute challenge and is the sole writer of its rows. A Home without a configured
 * address says so instead of taking one from the request. Only the Account directory needs an address.
 */
export async function issueKeyChallengeV2(params: KeyChallengeV2IssueParams): Promise<IssuedKeyChallengeV2 | null> {
    const publicAudience = params.requestedAudienceOrigin
        ? resolvePublicKeyChallengeV2AudienceOrigin(params.env, params.purpose)
        : null;
    const audienceOrigin = publicAudience !== null && publicAudience === params.requestedAudienceOrigin
        ? publicAudience
        : resolveStableKeyChallengeV2AudienceOrigin(params.env);
    if (audienceOrigin === null && params.purpose === "account_directory") return null;
    if (params.passwordMutation && (params.purpose !== "account"
        || params.expectedAccountId !== params.passwordMutation.accountId || params.continuation)) {
        throw new Error("Password mutation challenge Account/purpose mismatch");
    }
    if ((params.verifiedNativeMethodId || params.verifiedNativePasswordEvidence !== undefined)
        && (!params.expectedAccountId || params.passwordMutation
            || (params.continuation && params.continuation.kind !== ACCOUNT_RECOVERY_ROTATION_CONTINUATION_KIND_V1))) {
        // Native evidence belongs on an ordinary Account-bound login challenge
        // or on the recovery rotation whose commit requires it. A password
        // mutation challenge mints no token, and a challenge with no expected
        // Account could be redeemed for a different one.
        throw new Error("Verified native method evidence requires an Account-bound login or recovery rotation challenge");
    }
    if (params.verifiedNativeMethodId === "email_password"
        && params.verifiedNativePasswordEvidence === undefined) {
        throw new Error("Verified native password evidence requires its identity lifetime and credential revision");
    }
    const issuedAt = new Date();
    const writer = params.writer ?? db;
    const audienceServerIdentityId = params.writer
        ? await readCurrentServerIdentityId(params.env, params.writer)
        : await getOrCreateServerIdentityId(params.env);
    if (!audienceServerIdentityId) return null;
    const nonce = privacyKit.encodeBase64(new Uint8Array(randomBytes(32)));
    const expiresAt = new Date(issuedAt.getTime() + KEY_CHALLENGE_V2_TTL_MS);
    const challenge = await writer.keyChallengeV2.create({
        data: {
            ...(params.purpose === "account_directory"
                ? { id: `${ACCOUNT_DIRECTORY_CHALLENGE_ID_PREFIX}${randomUUID()}` } : {}),
            nonce,
            issuedAt,
            expiresAt,
            audienceOrigin: audienceOrigin ?? NO_AUDIENCE_ORIGIN,
            audienceServerIdentityId,
            expectedAccountId: params.expectedAccountId ?? null,
            operationKind: params.passwordMutation ? PASSWORD_CREDENTIAL_MUTATION_OPERATION_V1 : params.continuation?.kind ?? null,
            operationDigest: params.passwordMutation
                ? createPasswordCredentialMutationDigestV1(params.passwordMutation) : params.continuation?.digest ?? null,
            verifiedNativeMethodId: params.verifiedNativeMethodId === "email_password"
                ? encodeVerifiedNativePasswordEvidenceV1(params.verifiedNativePasswordEvidence!)
                : null,
        },
        select: { id: true },
    });
    return {
        challengeId: challenge.id,
        nonce,
        issuedAt: issuedAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
        audience: {
            origin: audienceOrigin,
            serverIdentityId: audienceServerIdentityId,
        },
    };
}

/** Loads only the exact current operation, Home and Account-bound challenge. */
async function readCurrentKeyChallengeV2(reader: Pick<Tx, "keyChallengeV2" | "simpleCache">, params: Readonly<{
    challengeId: string;
    expectedAccountId?: string;
    purpose: KeyChallengeV2LoginPurpose;
    env: NodeJS.ProcessEnv;
    operation?: KeyChallengeV2Operation;
}>) {
    if (!isChallengeIdForPurpose(params.challengeId, params.purpose)) return null;
    const challenge = await reader.keyChallengeV2.findUnique({ where: { id: params.challengeId } });
    const audienceOrigin = challenge?.audienceOrigin === NO_AUDIENCE_ORIGIN ? null : challenge?.audienceOrigin;
    const currentServerIdentityId = await readCurrentServerIdentityId(params.env, reader);
    if (!challenge
        || challenge.consumedAt
        || challenge.operationKind !== (params.operation?.kind ?? null)
        || challenge.operationDigest !== (params.operation?.digest ?? null)
        || challenge.expiresAt.getTime() <= Date.now()
        || audienceOrigin === undefined
        || (audienceOrigin !== resolveStableKeyChallengeV2AudienceOrigin(params.env)
            && (audienceOrigin === null
                || audienceOrigin !== resolvePublicKeyChallengeV2AudienceOrigin(params.env, params.purpose)))
        || !currentServerIdentityId
        || challenge.audienceServerIdentityId !== currentServerIdentityId
        || (challenge.expectedAccountId ?? undefined) !== params.expectedAccountId
    ) return null;
    return { ...challenge, audienceOrigin, audienceServerIdentityId: currentServerIdentityId };
}

export function readKeyChallengeV2ForLogin(params: Readonly<{
    challengeId: string;
    expectedAccountId?: string;
    purpose: KeyChallengeV2LoginPurpose;
    env: NodeJS.ProcessEnv;
}>) {
    return readCurrentKeyChallengeV2(db, params);
}

/** A guarded claim rejects replays and purpose substitution even after the read. */
async function consumeKeyChallengeV2(
    reader: Pick<Tx, "keyChallengeV2">,
    challengeId: string,
    operation: KeyChallengeV2Operation | null,
): Promise<boolean> {
    const now = new Date();
    const result = await reader.keyChallengeV2.updateMany({
        where: {
            id: challengeId,
            consumedAt: null,
            operationKind: operation?.kind ?? null,
            operationDigest: operation?.digest ?? null,
            expiresAt: { gt: now },
        },
        data: { consumedAt: now },
    });
    return result.count === 1;
}

export function consumeLoginKeyChallengeV2(reader: Pick<Tx, "keyChallengeV2">, challengeId: string): Promise<boolean> {
    return consumeKeyChallengeV2(reader, challengeId, null);
}

/** Loads a proof that can authorize only this exact continuation and credential role. */
export async function readAccountContinuationProof(params: Readonly<{
    challengeId: string;
    expectedAccountId?: string;
    operation: KeyChallengeContinuationV1;
    credentialKind: "account" | "terminal" | "account_directory";
    proofSuite: KeyChallengeProofSuite;
    locator: Uint8Array;
    signature: Uint8Array;
    env: NodeJS.ProcessEnv;
    reader?: Pick<Tx, "keyChallengeV2" | "simpleCache">;
}>): Promise<Readonly<{
    verify: (pqSigningPublicKey: Uint8Array | null) => Promise<boolean>;
    consumeInTx: (tx: Tx) => Promise<boolean>;
    /** The password confirmation its issuer recorded on this exact challenge, if any. */
    verifiedNativePasswordEvidence: VerifiedNativePasswordEvidenceV1 | null;
}> | null> {
    if (params.locator.length !== tweetnacl.sign.publicKeyLength) return null;
    const challenge = await readCurrentKeyChallengeV2(params.reader ?? db, { ...params, purpose: "account" });
    if (!challenge || (challenge.audienceOrigin === null && params.credentialKind === "account_directory")) return null;
    const signingInput = createKeyChallengeProofSigningInputV3({
        proofSuite: params.proofSuite,
        purpose: params.operation.kind,
        credentialKind: params.credentialKind,
        locator: params.locator,
        continuation: params.operation.digest,
        challenge: {
            challengeId: challenge.id,
            nonce: challenge.nonce,
            issuedAt: challenge.issuedAt.toISOString(),
            expiresAt: challenge.expiresAt.toISOString(),
            audience: { origin: challenge.audienceOrigin, serverIdentityId: challenge.audienceServerIdentityId },
            ...(challenge.expectedAccountId === null ? {} : { expectedAccountId: challenge.expectedAccountId }),
        },
    });
    return {
        verify: pqSigningPublicKey => verifyAccountKeyChallengeProof({ ...params, signingInput, pqSigningPublicKey }),
        consumeInTx: tx => consumeKeyChallengeV2(tx, challenge.id, params.operation),
        verifiedNativePasswordEvidence: decodeVerifiedNativePasswordEvidenceV1(challenge.verifiedNativeMethodId),
    };
}

/** Issues a password-only proof over the same challenge row, with no login authority. */
export async function issuePasswordMutationKeyChallengeV1(params: Readonly<{
    mutation: PasswordCredentialMutationV1;
    env: NodeJS.ProcessEnv;
}>): Promise<PasswordMutationChallengeV1 | null> {
    const challenge = await issueKeyChallengeV2({
        purpose: "account",
        expectedAccountId: params.mutation.accountId,
        passwordMutation: params.mutation,
        env: params.env,
    });
    return challenge ? PasswordMutationChallengeV1Schema.parse({
        ...challenge,
        v: 1,
        expectedAccountId: params.mutation.accountId,
        operationKind: PASSWORD_CREDENTIAL_MUTATION_OPERATION_V1,
        operationDigest: createPasswordCredentialMutationDigestV1(params.mutation),
    }) : null;
}

/**
 * Verifies and claims only the exact password mutation in its caller's Account-fenced
 * transaction. The caller must commit the revision-conditional credential write in
 * this same transaction, or throw so proof consumption rolls back with it.
 */
export async function consumePasswordMutationKeyChallengeInTx(tx: Tx, params: Readonly<{
    mutation: PasswordCredentialMutationV1;
    proof: PasswordMutationChallengeProofV1;
    env: NodeJS.ProcessEnv;
}>): Promise<boolean> {
    const operationDigest = createPasswordCredentialMutationDigestV1(params.mutation);
    const operation = { kind: PASSWORD_CREDENTIAL_MUTATION_OPERATION_V1, digest: operationDigest };
    const challenge = await readCurrentKeyChallengeV2(tx, {
        challengeId: params.proof.challengeId,
        expectedAccountId: params.mutation.accountId,
        purpose: "account",
        operation,
        env: params.env,
    });
    if (!challenge) return false;
    const account = await tx.account.findUnique({
        where: { id: params.mutation.accountId },
        select: { publicKey: true, pqSigningPublicKey: true, encryptionMode: true, status: true },
    });
    if (!account?.publicKey || !isActiveHomeAccountStatus(account.status)) return false;
    if (account.encryptionMode !== "e2ee"
        && !(account.encryptionMode === "plain" && params.mutation.action === "connect")) return false;
    let publicKey: Uint8Array;
    let signature: Uint8Array;
    try {
        publicKey = decodePasswordCredentialFieldV1(params.proof.publicKey);
        signature = decodePasswordCredentialFieldV1(params.proof.signature);
    } catch {
        return false;
    }
    if (publicKey.length !== tweetnacl.sign.publicKeyLength
        || privacyKit.encodeHex(new Uint8Array(publicKey)) !== account.publicKey) return false;
    const proofSuite = params.proof.proofSuite ?? "ed25519";
    const facts: PasswordMutationChallengeV1 = {
        v: 1,
        challengeId: challenge.id,
        nonce: challenge.nonce,
        issuedAt: challenge.issuedAt.toISOString(),
        expiresAt: challenge.expiresAt.toISOString(),
        audience: { origin: challenge.audienceOrigin, serverIdentityId: challenge.audienceServerIdentityId },
        expectedAccountId: params.mutation.accountId,
        operationKind: PASSWORD_CREDENTIAL_MUTATION_OPERATION_V1,
        operationDigest,
    };
    const signingInput = proofSuite === "ml-dsa-65"
        ? createPasswordMutationChallengeSigningInputV3(facts, publicKey)
        : createPasswordMutationChallengeSigningInputV1(facts);
    if (!await verifyAccountKeyChallengeProof({
        proofSuite,
        signingInput,
        signature,
        locator: publicKey,
        pqSigningPublicKey: account.pqSigningPublicKey,
    })) return false;
    return consumeKeyChallengeV2(tx, challenge.id, operation);
}

/** The stored verifier, never the requested suite, determines Account proof authority. */
export function verifyAccountKeyChallengeProof(params: Readonly<{
    proofSuite: KeyChallengeProofSuite;
    signingInput: Uint8Array;
    signature: Uint8Array;
    locator: Uint8Array;
    pqSigningPublicKey: Uint8Array | null;
}>): Promise<boolean> {
    if (params.pqSigningPublicKey !== null) {
        return params.proofSuite === "ml-dsa-65"
            ? verifyAccountMlDsa65(params.signingInput, params.signature, params.pqSigningPublicKey)
            : Promise.resolve(false);
    }
    return params.proofSuite === "ed25519"
        ? verifyKeyChallengeSignature(params.signingInput, params.signature, params.locator)
        : Promise.resolve(false);
}

/**
 * Sweeps expired `KeyChallengeV2` rows asynchronously on the intrinsic-expiry
 * retention cadence instead of running a table-wide DELETE on every issuance.
 */
export async function pruneExpiredKeyChallengesV2(params: Readonly<{
    batchSize: number;
    now: Date;
}>): Promise<Readonly<{ deleted: number; hasMore: boolean }>> {
    const limit = Math.max(1, Math.floor(params.batchSize));
    const expired = await db.keyChallengeV2.findMany({
        where: { expiresAt: { lte: params.now } },
        orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
        select: { id: true },
        take: limit,
    });
    if (expired.length === 0) return { deleted: 0, hasMore: false };
    let deleted = 0;
    for (const chunk of portableQueryChunks({ values: expired.map((row) => row.id), bindingsPerValue: 1, fixedBindings: 4 })) {
        const result = await db.keyChallengeV2.deleteMany({
            where: { id: { in: [...chunk] }, expiresAt: { lte: params.now } },
        });
        deleted += result.count;
    }
    return { deleted, hasMore: expired.length >= limit };
}

/** One Ed25519 verification boundary serves incumbent login and password proofs. */
export async function verifyKeyChallengeSignature(
    signingInput: Uint8Array,
    signature: Uint8Array,
    publicKey: Uint8Array,
): Promise<boolean> {
    if (signature.length !== tweetnacl.sign.signatureLength || publicKey.length !== tweetnacl.sign.publicKeyLength) return false;
    return tweetnacl.sign.detached.verify(signingInput, signature, publicKey);
}
