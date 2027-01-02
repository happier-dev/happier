import {
    computeAccountPqBindingDigestV1,
    computeAccountRecoveryHistoryDigestV1,
    computeAccountRecoveryPasswordEnvelopeDigestV1,
    createAccountRecoveryRotationContinuationV1,
    verifyAccountRecoveryRotationBindingV1,
    type AccountRecoveryHistoryReadRequestV1,
    type AccountRecoveryHistoryReadResponseV1,
    type AccountRecoveryRotationErrorCodeV1,
    type AccountRecoveryRotationRequestV1,
    type AccountRecoveryRotationResponseV1,
} from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { isNextAccountRecoveryHistoryCapsuleV1Length } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';

import { auth } from '@/app/auth/auth';
import { retireRecoveryRotatedScheduleStartsInTx } from '@/app/automations/retireRecoveryRotatedScheduleStarts';
import { issueKeyChallengeV2, readAccountContinuationProof } from '@/app/auth/keyChallengeV2';
import { PasswordHashOverloadedError } from '@/app/auth/password/passwordHashAdmission';
import {
    readPasswordCredentialForRecoveryRotationInTx,
    replacePasswordEnvelopeForRecoveryRotationInTx,
    verifyPasswordForRecoveryRotation,
} from '@/app/auth/password/recoveryRotationPasswordCredential';
import { inTx, type Tx } from '@/storage/inTx';
import { readAccountRecoveryHistoryInTx, readCurrentAccountPqBindingInTx, readRotatedAccountPqBindingProofInTx } from './accountContentKeyAdmission';
import { acquireAccountSessionOwnerMetadataFenceInTx, AccountSessionOwnerMetadataFenceAccountNotFoundError } from './accountSessionOwnerMetadataFence';
import { completeAccountContentRootUpgradeInTx } from './completeAccountContentRootUpgrade';
import { publishSessionRecipientReadinessAfterTx } from './accountEncryptionCurrentness';
import { adoptBrokerSignerChangeInTx, readConfirmedBrokerPermissions } from './brokerSignerChange';

export class AccountRecoveryRotationRevisionConflict extends Error {}

type RotationResult = AccountRecoveryRotationResponseV1
    | Readonly<{ status: 'unavailable' | Exclude<AccountRecoveryRotationErrorCodeV1, 'not_found'> }>;

type RotationPrincipal = Readonly<{ accountId: string; tokenEpoch: number; signInId: string }>;

export async function readAccountRecoveryHistoryForSignedCredentialInTx(
    tx: Tx,
    principal: RotationPrincipal,
    demand: AccountRecoveryHistoryReadRequestV1,
): Promise<AccountRecoveryHistoryReadResponseV1 | null> {
    if (principal.accountId !== demand.accountId) return null;
    const { accountId, tokenEpoch, signInId } = principal;
    try {
        await acquireAccountSessionOwnerMetadataFenceInTx(tx, accountId, 'content');
    } catch (error) {
        if (error instanceof AccountSessionOwnerMetadataFenceAccountNotFoundError) return null;
        throw error;
    }
    if (!await auth.isSignedCredentialCurrent(tx, { accountId, tokenEpoch, signInId })) return null;
    const proof = await readRotatedAccountPqBindingProofInTx(tx, accountId);
    if (!proof || proof.binding.v !== 2 || proof.binding.homeId !== demand.homeId
        || demand.locator !== undefined && proof.binding.ed25519Pk !== demand.locator) return null;
    const capsule = await readAccountRecoveryHistoryInTx(tx, proof);
    if (!capsule || !('previousBindingDigest' in proof.binding)) return null;
    return { binding: proof.binding, possessionSignature: proof.possessionSignature,
        historyCapsule: encodeBase64(capsule, 'base64url') };
}

/** Authorize and apply an exact recovery-key replacement through the Account mutation fence. */
export async function applyAccountRecoveryRotation(
    principal: RotationPrincipal,
    request: AccountRecoveryRotationRequestV1,
    env: NodeJS.ProcessEnv,
): Promise<RotationResult> {
    let verifiedPasswordDigest: string | null = null;
    if (request.operation === 'challenge' && request.facts.expectedPasswordRevision !== null && request.passwordAuthKey) {
        try {
            verifiedPasswordDigest = await verifyPasswordForRecoveryRotation(
                principal.accountId, request.facts.expectedPasswordRevision, request.passwordAuthKey,
            );
        } catch (error) {
            if (error instanceof PasswordHashOverloadedError) return { status: 'challenge_unavailable' };
            throw error;
        }
    }
    return inTx(tx => applyAccountRecoveryRotationInTx(tx, principal, request, env, verifiedPasswordDigest));
}

async function applyAccountRecoveryRotationInTx(
    tx: Tx,
    principal: RotationPrincipal,
    request: AccountRecoveryRotationRequestV1,
    env: NodeJS.ProcessEnv,
    verifiedPasswordDigest: string | null,
): Promise<RotationResult> {
    const { accountId, tokenEpoch, signInId } = principal;
    try {
        await acquireAccountSessionOwnerMetadataFenceInTx(tx, accountId,
            request.operation === 'read' ? 'content' : 'exclusive');
    } catch (error) {
        if (error instanceof AccountSessionOwnerMetadataFenceAccountNotFoundError) return { status: 'unavailable' };
        throw error;
    }
    const credential = await auth.isSignedCredentialCurrent(tx, { accountId, tokenEpoch, signInId });
    if (!credential) return { status: 'unavailable' };
    if (credential.signIn?.machineId !== null) return { status: 'present_user_required' };
    const current = await readCurrentAccountPqBindingInTx(tx, accountId);
    if (!current) return { status: 'unavailable' };

    const { homeId, ed25519Pk: locator, mlDsa65Pk, xWingDraft11Pk } = current.binding;
    const bindingDigest = computeAccountPqBindingDigestV1(current.proof);
    const password = await readPasswordCredentialForRecoveryRotationInTx(tx, {
        accountId, homeId, locator, mlDsa65Pk, rotated: current.binding.v === 2,
    });
    if (!password) return { status: 'unavailable' };

    if (request.operation === 'read') {
        const previousHistory = await readAccountRecoveryHistoryInTx(tx, current.proof);
        if (current.binding.v === 2 && !previousHistory) return { status: 'unavailable' };
        return { status: 'ready', homeId, accountId, locator, mlDsa65Pk, xWingDraft11Pk, bindingDigest,
            passwordRevision: password.revision, historyCapsule: previousHistory ? encodeBase64(previousHistory, 'base64url') : null };
    }
    const facts = request.operation === 'challenge' ? request.facts : request.binding;
    if (facts.homeId !== homeId || facts.accountId !== accountId || facts.ed25519Pk !== locator
        || facts.previousBindingDigest !== bindingDigest || facts.mlDsa65Pk === mlDsa65Pk
        || facts.xWingDraft11Pk === xWingDraft11Pk) return { status: 'stale_binding' };
    if (facts.expectedPasswordRevision !== password.revision) return { status: 'credential_revision_conflict' };
    const operation = createAccountRecoveryRotationContinuationV1(facts);
    if (request.operation === 'challenge') {
        if (password.revision !== null && verifiedPasswordDigest !== password.credential.authVerifier.hash.digest) {
            return { status: 'rotation_password_required' };
        }
        // The public issuer can mint this continuation too; only this one records the confirmation commit requires.
        const challenge = await issueKeyChallengeV2({ purpose: 'account', expectedAccountId: accountId, env, writer: tx, continuation: operation,
            ...(password.revision === null ? {} : { verifiedNativeMethodId: 'email_password' as const, verifiedNativePasswordEvidence: {
                nativeIdentityId: password.nativeIdentityId, credentialRevision: password.revision } }) });
        return challenge ? { status: 'challenge', challenge } : { status: 'challenge_unavailable' };
    }

    const { challengeId, historyCapsule, passwordEnvelope, possessionSignature, signature, brokerSignerChange } = request;
    const previousHistory = await readAccountRecoveryHistoryInTx(tx, current.proof);
    if (current.binding.v === 2 && !previousHistory) return { status: 'unavailable' };
    const incomingHistoryBytes = decodeBase64(historyCapsule, 'base64url');
    if (!isNextAccountRecoveryHistoryCapsuleV1Length(previousHistory?.byteLength ?? null, incomingHistoryBytes.byteLength)
        || facts.historyDigest !== computeAccountRecoveryHistoryDigestV1(incomingHistoryBytes)) return { status: 'invalid_proof' };
    if (password.revision === null ? passwordEnvelope !== null
        : passwordEnvelope === null || passwordEnvelope.accountId !== accountId || passwordEnvelope.homeId !== homeId
            || passwordEnvelope.accountSigningPublicKey !== locator || passwordEnvelope.mlDsa65Pk !== facts.mlDsa65Pk
            || createCanonicalJsonSigningInput(password.credential.envelope.kdf) !== createCanonicalJsonSigningInput(passwordEnvelope.kdf)
            || facts.passwordEnvelopeDigest !== computeAccountRecoveryPasswordEnvelopeDigestV1(passwordEnvelope)) {
        return { status: 'invalid_proof' };
    }

    const proof = await readAccountContinuationProof({
        challengeId, operation, expectedAccountId: accountId, credentialKind: 'account', proofSuite: 'ml-dsa-65', reader: tx,
        locator: decodeBase64(locator, 'base64url'), signature: decodeBase64(signature, 'base64url'), env,
    });
    if (!proof) return { status: 'invalid_proof' };
    // Commit owns the password rule: only the confirmation recorded on this exact challenge authorizes it.
    const confirmed = proof.verifiedNativePasswordEvidence;
    if (password.revision !== null && (!confirmed || confirmed.nativeIdentityId !== password.nativeIdentityId
        || confirmed.credentialRevision !== password.revision)) return { status: 'rotation_password_required' };
    if (!await proof.verify(decodeBase64(mlDsa65Pk, 'base64url'))
        || !await verifyAccountRecoveryRotationBindingV1({ binding: facts, possessionSignature }, { homeId, accountId, ed25519Pk: locator })
        || !await proof.consumeInTx(tx)) return { status: 'invalid_proof' };

    if (passwordEnvelope !== null && password.revision !== null
        && !await replacePasswordEnvelopeForRecoveryRotationInTx(tx, { accountId, password, envelope: passwordEnvelope })) {
        throw new AccountRecoveryRotationRevisionConflict();
    }
    await tx.account.update({ where: { id: accountId }, data: {
        pqSigningPublicKey: decodeBase64(facts.mlDsa65Pk, 'base64url'),
        xWingContentPublicKey: decodeBase64(facts.xWingDraft11Pk, 'base64url'),
        accountScopedResealComplete: false,
        pqRecoveryRotationProofV1: { binding: facts, possessionSignature },
        pqRecoveryHistoryCapsule: incomingHistoryBytes,
    }, select: { id: true } });
    await adoptBrokerSignerChangeInTx(tx, { accountId, change: brokerSignerChange, follows: true });
    // Pairing approvers re-check their signed credential under this same fence.
    await tx.authPairingSession.deleteMany({ where: { accountId, flow: 'direct_qr' } });
    await tx.accountAuthRequest.deleteMany({ where: { responseAccountId: accountId } });
    await tx.terminalAuthRequest.deleteMany({ where: { responseAccountId: accountId } });
    await retireRecoveryRotatedScheduleStartsInTx(tx, accountId, new Date());
    await auth.revokeAllAccountCredentialsInTx(tx, accountId, {
        preserveEmbedSetup: true, confirmedBrokerPermissions: readConfirmedBrokerPermissions(brokerSignerChange),
    });
    // The Q11 owner linearizes write-mode admission against the same Account fence.
    if (!await completeAccountContentRootUpgradeInTx(tx, accountId, undefined, 'recovery_rotation')) {
        throw new AccountRecoveryRotationRevisionConflict();
    }
    publishSessionRecipientReadinessAfterTx(tx, accountId);
    return { status: 'rotated' };
}
