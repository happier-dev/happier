import type { AutomationArmingGrantV1 } from '@happier-dev/protocol/automations/automationApiV3';
import {
    ArmedWorkflowRunMaterialV1Schema,
    prepareAutomationArmingGrantV1,
    type ArmedWorkflowRunMaterialScopeV1,
    type PrepareAutomationArmingGrantV1Input,
} from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { verifyAccountPqCurrentBinding, type AccountPqCurrentBindingProof } from '@happier-dev/protocol/crypto/accountPqCurrentBinding';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import {
    AutomationArmingResourceV1Schema,
    RestrictedArmingDelegationScopeV1Schema,
    signRestrictedArmingDelegationV1,
    verifyControllerArmingKeyProofV1,
    type RestrictedArmingDelegationScopeV1,
    type RestrictedArmingDelegationV1,
    type TeamControllerArmingKeyProof,
} from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';

import { AccountRecipientKeyUnavailableError } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

import type { readAccountResourceSealRecipient } from '@/sync/api/account/readAccountResourceSealRecipient';
import { readCredentialAuthorityKind } from '@/auth/context/credentialAuthority';
import { isLegacyAuthCredentials, readAccountE2eeCustody, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { getRandomBytes } from '@/platform/cryptoRandom';

type AccountCustodyFacts = 'randomBytes' | 'signDelegation' | 'requesterBinding' | 'requesterXWingPublicKey';

export type ScopedAutomationArmingGrantInput =
    | Omit<Extract<PrepareAutomationArmingGrantV1Input, { kind: 'personal-device' | 'team-device' }>, AccountCustodyFacts>
    | Omit<Extract<PrepareAutomationArmingGrantV1Input, { kind: 'hosted-workflow' }>, AccountCustodyFacts>;

type AccountArmingAuthority = Readonly<{
    homeId: string | undefined;
    accountId: string;
    credentials: AuthCredentials;
    isCurrent: () => boolean;
}>;

function readArmingAuthority(authority: AccountArmingAuthority) {
    const { credentials, homeId, accountId } = authority;
    if (!homeId || !authority.isCurrent() || readCredentialAuthorityKind(credentials.token) !== 'account'
        || !isLegacyAuthCredentials(credentials) || readAccountE2eeCustody(credentials) !== 'active') return null;
    return { credentials, homeId, accountId };
}

type ExpectedArmingScope = Readonly<{
    scope: ArmedWorkflowRunMaterialScopeV1;
    resources: RestrictedArmingDelegationScopeV1['resources'];
    expiresAtMs: number;
    nowMs: number;
    requesterBinding: AccountPqCurrentBindingProof;
    installation?: TeamControllerArmingKeyProof['installation'];
}>;

/** The captured Account client is the sole custodian of the recovery signing key. */
export async function signScopedAutomationArmingDelegation(
    authority: AccountArmingAuthority,
    expected: ExpectedArmingScope,
    requested: RestrictedArmingDelegationScopeV1,
    proof?: TeamControllerArmingKeyProof,
): Promise<RestrictedArmingDelegationV1 | null> {
    const admitted = readArmingAuthority(authority);
    if (!admitted) return null;
    const { credentials, homeId, accountId } = admitted;

    const parsed = RestrictedArmingDelegationScopeV1Schema.safeParse(requested);
    if (!parsed.success) return null;
    const { delegate, sealedContentDigest, ...scope } = parsed.data;
    const exactScope = { v: 1, ...expected.scope, resources: expected.resources, expiresAtMs: expected.expiresAtMs,
        capability: 'restrictedEnrollmentAndFirstRun' };
    if (scope.homeId !== homeId || scope.accountId !== accountId || scope.expiresAtMs <= expected.nowMs
        || createCanonicalJsonSigningInput(scope) !== createCanonicalJsonSigningInput(exactScope)) return null;

    if (expected.installation) {
        if (!sealedContentDigest || proof?.installation.installationEd25519Pk !== expected.installation.installationEd25519Pk
            || delegate.kind !== 'teamController' || expected.installation.homeId !== homeId
            || delegate.accountId !== expected.installation.accountId || delegate.machineId !== expected.installation.machineId
            || delegate.installationId !== expected.installation.installationId
            || !verifyControllerArmingKeyProofV1(parsed.data, proof)) return null;
    } else if (proof || sealedContentDigest || delegate.kind !== 'home' || delegate.keyId !== scope.armingGrantId) {
        return null;
    }

    const recoverySecret = decodeCanonicalBase64UrlFixedLength(credentials.secret, 32);
    if (!recoverySecret) return null;
    try {
        let ed25519Pk = credentials.recoveryLocator;
        if (!ed25519Pk) {
            const keys = deriveEd25519KeyPair(recoverySecret);
            try { ed25519Pk = encodeBase64(keys.publicKey, 'base64url'); }
            finally { keys.secretKey.fill(0); }
        }
        const binding = await verifyAccountPqCurrentBinding(expected.requesterBinding, { homeId, accountId, ed25519Pk });
        if (!binding || !authority.isCurrent()) return null;

        const delegation = await signRestrictedArmingDelegationV1({ scope: parsed.data, recoverySecret, randomBytes: getRandomBytes,
            accountMlDsa65Pk: binding.binding.mlDsa65Pk, teamControllerProof: proof });
        return authority.isCurrent() ? delegation : null;
    } finally {
        recoverySecret.fill(0);
    }
}

export async function prepareScopedAutomationArmingGrant(
    authority: AccountArmingAuthority,
    input: ScopedAutomationArmingGrantInput,
    readOwnRecipient: () => ReturnType<typeof readAccountResourceSealRecipient>,
): Promise<AutomationArmingGrantV1 | null> {
    const admitted = readArmingAuthority(authority);
    const material = ArmedWorkflowRunMaterialV1Schema.safeParse(input.material);
    if (!admitted || !material.success || material.data.scope.homeId !== admitted.homeId
        || material.data.scope.accountId !== admitted.accountId) return null;
    const resources: RestrictedArmingDelegationScopeV1['resources'] = [];
    for (const resource of input.resources) {
        const parsed = AutomationArmingResourceV1Schema.safeParse(resource);
        if (!parsed.success) return null;
        resources.push(parsed.data);
    }
    const own = await readOwnRecipient().catch(error => {
        if (error instanceof AccountRecipientKeyUnavailableError) return null;
        throw error;
    });
    if (!own || !authority.isCurrent()) return null;

    const requesterBinding = own.signedXWingRecipient;
    const installation = input.kind === 'hosted-workflow' ? undefined : { ...input.installation };
    const expected = { scope: material.data.scope, resources, installation, expiresAtMs: input.expiresAtMs,
        nowMs: input.nowMs, requesterBinding };
    const signDelegation = (scope: RestrictedArmingDelegationScopeV1, proof?: TeamControllerArmingKeyProof) =>
        signScopedAutomationArmingDelegation(authority, expected, scope, proof);
    const prepared = await prepareAutomationArmingGrantV1({
        ...input, material: material.data, resources, requesterBinding, requesterXWingPublicKey: own.recipient.publicKey,
        randomBytes: getRandomBytes, signDelegation,
    });
    return authority.isCurrent() ? prepared : null;
}
