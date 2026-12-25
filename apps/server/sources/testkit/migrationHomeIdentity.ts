import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import tweetnacl from 'tweetnacl';

import {
    ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1,
    ACCOUNT_ENCRYPTION_SEAL_QUERY_V1,
    AccountEncryptionCurrentnessResponseSchema,
} from '@happier-dev/protocol/account/encryptionMode';
import {
    ACCOUNT_RECOVERY_HISTORY_PATH_V1,
    ACCOUNT_RECOVERY_ROTATION_PATH_V1,
    AccountRecoveryRotationResponseV1Schema,
    computeAccountRecoveryHistoryDigestV1,
    createAccountRecoveryRotationContinuationV1,
    createAccountRecoveryRotationPossessionSigningInputV1,
    readVerifiedAccountRecoveryHistoryCapsuleV1,
    type AccountRecoveryRotationFactsV1,
} from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { createKeyChallengeProofSigningInputV3, KeyChallengeV2IssueResponseSchema } from '@happier-dev/protocol/auth/keyChallenge';
import { openAccountRecoveryHistoryV1, sealAccountRecoveryHistoryV1 } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import {
    AccountPqEnrollmentMutationResponseV1Schema,
    enrollAccountFromRecoverySecretV1,
} from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';

const toWire = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');

function requestHome(baseUrl: string) {
    return async (path: string, method: 'GET' | 'POST' | 'PATCH', payload?: object, token?: string) => {
        const response = await fetch(new URL(path, baseUrl), {
            method, redirect: 'error',
            headers: {
                ...(payload ? { 'content-type': 'application/json' } : {}),
                ...(token ? { authorization: `Bearer ${token}` } : {}),
            },
            body: payload ? JSON.stringify(payload) : undefined,
        });
        // What a Home answers. The checks below read it.
        const body: any = await response.json();
        return { status: response.status, body };
    };
}

type RequestHome = ReturnType<typeof requestHome>;

async function signIn(request: RequestHome, original: Uint8Array, contentSecret: Uint8Array,
    current?: Readonly<{ secret: Uint8Array; accountId: string }>) {
    const incumbent = tweetnacl.sign.keyPair.fromSeed(original);
    const locator = incumbent.publicKey;
    const issued = await request('/v1/auth/challenge', 'POST', current ? { expectedAccountId: current.accountId } : {});
    assert.equal(issued.status, 200, 'The fixture must issue a real sign-in challenge');
    const challenge = KeyChallengeV2IssueResponseSchema.parse(issued.body);
    const proofSuite = current ? 'ml-dsa-65' : 'ed25519';
    const proof = createKeyChallengeProofSigningInputV3({
        proofSuite, purpose: 'account', credentialKind: 'account', locator,
        challenge: { ...challenge, ...(current ? { expectedAccountId: current.accountId, requireExistingAccount: true } : {}) },
    });
    const contentPublicKey = tweetnacl.box.keyPair.fromSecretKey(contentSecret).publicKey;
    const response = await request('/v1/auth', 'POST', {
        challengeId: challenge.challengeId,
        proofSuite,
        publicKey: Buffer.from(locator).toString('base64'),
        ...(current ? { expectedAccountId: current.accountId, requireExistingAccount: true } : {
            contentPublicKey: Buffer.from(contentPublicKey).toString('base64'),
            contentPublicKeySig: Buffer.from(signAccountContentKeyBindingV1({
                accountSigningSecretKey: incumbent.secretKey, contentPublicKey,
            })).toString('base64'),
        }),
        signature: Buffer.from(current
            ? await signAccountMlDsa65(proof, deriveAccountSigningSeedV2(current.secret), randomBytes)
            : tweetnacl.sign.detached(proof, incumbent.secretKey)).toString('base64'),
    });
    assert.equal(response.status, 200, `Recovery-key sign-in failed: ${response.body?.error ?? response.status}`);
    assert.equal(typeof response.body.token, 'string', 'Expected a signed-in Account');
    return { token: String(response.body.token), locator };
}

export async function readMigrationHomeIdentity(baseUrl: string): Promise<string> {
    const { status, body } = await requestHome(baseUrl)('/v1/features', 'GET');
    assert.equal(status, 200);
    const id = body.capabilities?.serverIdentity?.serverIdentityId;
    assert.equal(typeof id, 'string', 'Normal startup must publish the Home identity');
    return id;
}

export async function createMigrationHomeAccount(baseUrl: string) {
    const request = requestHome(baseUrl);
    const original = randomBytes(32);
    const contentSecret = new Uint8Array(randomBytes(32));
    const { token, locator } = await signIn(request, original, contentSecret);
    const prepare = await request('/v1/account/encryption', 'PATCH', { operation: 'prepare_pq_enrollment' }, token);
    assert.equal(prepare.status, 200);
    const ready = AccountPqEnrollmentMutationResponseV1Schema.parse(prepare.body);
    assert.equal(ready.status, 'ready');
    await enrollAccountFromRecoverySecretV1({
        homeId: ready.homeId, accountId: ready.accountId, recoverySecret: original, randomBytes,
        credentialIsCurrent: async () => true,
        mutate: async payload => {
            const response = await request('/v1/account/encryption', 'PATCH', payload, token);
            assert.equal(response.status, 200, `Enrollment failed: ${response.body?.error ?? response.status}`);
            return AccountPqEnrollmentMutationResponseV1Schema.parse(response.body);
        },
    });
    const scope = { homeId: ready.homeId, accountId: ready.accountId, locator };
    let currentSecret: Uint8Array = original;
    const predecessorContentRoots: Uint8Array[] = [];
    let currentToken = token;
    for (let epoch = 0; epoch < 2; epoch += 1) {
        const read = await request(ACCOUNT_RECOVERY_ROTATION_PATH_V1, 'POST', { operation: 'read' }, currentToken);
        assert.equal(read.status, 200, 'Expected current rotation preparation');
        const prepared = AccountRecoveryRotationResponseV1Schema.parse(read.body);
        assert.equal(prepared.status, 'ready');
        assert.equal(prepared.passwordRevision, null);
        const replacement = randomBytes(32);
        const seed = deriveAccountSigningSeedV2(replacement);
        predecessorContentRoots.push(deriveAccountContentRootV2(currentSecret));
        const history = sealAccountRecoveryHistoryV1({
            scope, recoverySecret: replacement, legacyContentKey: contentSecret, legacySecretboxKey: original,
            predecessorContentRoots, randomBytes,
        });
        const facts: AccountRecoveryRotationFactsV1 = {
            v: 2, homeId: prepared.homeId, accountId: prepared.accountId, ed25519Pk: prepared.locator,
            mlDsa65Pk: toWire(await deriveAccountMlDsa65PublicKey(seed)),
            xWingDraft11Pk: toWire(await deriveAccountXWingDraft11PublicKey(
                deriveAccountContentRootV2(replacement),
            )),
            previousBindingDigest: prepared.bindingDigest, historyDigest: computeAccountRecoveryHistoryDigestV1(history),
            expectedPasswordRevision: null, passwordEnvelopeDigest: null,
        };
        const issued = await request(ACCOUNT_RECOVERY_ROTATION_PATH_V1, 'POST', { operation: 'challenge', facts }, currentToken);
        assert.equal(issued.status, 200);
        const challenge = KeyChallengeV2IssueResponseSchema.parse(issued.body.challenge);
        const continuation = createAccountRecoveryRotationContinuationV1(facts);
        const proof = createKeyChallengeProofSigningInputV3({
            proofSuite: 'ml-dsa-65', purpose: continuation.kind, credentialKind: 'account', locator,
            continuation: continuation.digest, challenge: { ...challenge, expectedAccountId: scope.accountId },
        });
        const commit = await request(ACCOUNT_RECOVERY_ROTATION_PATH_V1, 'POST', {
            operation: 'commit', binding: facts, challengeId: challenge.challengeId,
            historyCapsule: toWire(history), passwordEnvelope: null,
            signature: toWire(await signAccountMlDsa65(proof, deriveAccountSigningSeedV2(currentSecret), randomBytes)),
            possessionSignature: toWire(await signAccountMlDsa65(createAccountRecoveryRotationPossessionSigningInputV1(facts), seed, randomBytes)),
        }, currentToken);
        assert.equal(commit.status, 200, `Rotation failed: ${commit.body?.error ?? commit.status}`);
        assert.equal(commit.body.status, 'rotated');
        currentSecret = replacement;
        currentToken = (await signIn(request, original, contentSecret, { secret: currentSecret, accountId: scope.accountId })).token;
    }
    return { scope, original, contentSecret, currentSecret, predecessorContentRoots, token: currentToken };
}

export async function reopenMigrationHomeAccount(baseUrl: string, account: Awaited<ReturnType<typeof createMigrationHomeAccount>>) {
    const request = requestHome(baseUrl);
    // Inspect both consumers using the retained signed session before attempting a fresh sign-in.
    const currentness = await request(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 + ACCOUNT_ENCRYPTION_SEAL_QUERY_V1, 'GET', undefined, account.token);
    const history = await request(ACCOUNT_RECOVERY_HISTORY_PATH_V1, 'POST', {
        homeId: account.scope.homeId, accountId: account.scope.accountId, locator: toWire(account.scope.locator),
    }, account.token);
    const recipient = AccountEncryptionCurrentnessResponseSchema.safeParse(currentness.body);
    assert.ok(
        currentness.status === 200 && recipient.success && recipient.data.signedXWingRecipient && history.status === 200,
        `Expected current recipient and signed history (recipient=${currentness.status}/${currentness.body?.recipientEnvelopeReadiness?.status ?? 'absent'}, history=${history.status})`,
    );
    const verified = await readVerifiedAccountRecoveryHistoryCapsuleV1(history.body, account.scope);
    assert.ok(verified, 'Retained history must verify against the original Home');
    assert.deepEqual(openAccountRecoveryHistoryV1({
        scope: verified.scope, capsule: verified.capsule, contentRoot: deriveAccountContentRootV2(account.currentSecret),
    }), { legacyContentKey: account.contentSecret, predecessorContentRoots: account.predecessorContentRoots });
    await signIn(request, account.original, account.contentSecret, { secret: account.currentSecret, accountId: account.scope.accountId });
}
