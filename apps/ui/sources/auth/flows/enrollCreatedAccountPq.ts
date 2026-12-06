import {
    AccountPqEnrollmentMutationResponseV1Schema,
    createAccountPqEnrollmentSigningInput,
    createAccountPqPossessionSigningInput,
    verifyAccountPqEnrollmentV1,
    type AccountPqEnrollmentMutationRequestV1,
    type AccountPqEnrollmentMutationResponseV1,
} from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveEd25519KeyPair, signEd25519Message } from '@happier-dev/protocol/crypto/ed25519';
import {
    deriveAccountContentRootV2,
    deriveAccountSigningSeedV2,
    deriveAccountXWingSeedV1,
} from '@happier-dev/protocol/crypto/keyDerivation';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { parseToken } from '@/utils/auth/parseToken';

export type CreatedAccountHome = Pick<Parameters<typeof createServerFetchAtEndpoint>[0],
    'endpointUrl' | 'homeCarrier'> & Readonly<{
        runtimeOrigin?: string | null;
        canonicalServerUrl: string;
        serverId: string;
        serverIdentityId: string;
    }>;

/** Entered by the creating credential commit after the existing launch gate. */
export async function enrollCreatedAccountPq(home: CreatedAccountHome, token: string): Promise<void> {
    const readCredential = () => TokenStorage.getCredentialsForServerUrl(home.canonicalServerUrl, { serverId: home.serverId });
    const credentials = await readCredential();
    if (credentials?.token !== token || !('secret' in credentials) || credentials.custody === 'historical') return;

    const accountId = parseToken(token);
    const request = createServerFetchAtEndpoint({
        endpointUrl: home.endpointUrl, serverId: home.serverId, credentials,
        ...(home.runtimeOrigin ? { runtimeOrigin: home.runtimeOrigin } : {}),
        ...(home.homeCarrier ? { homeCarrier: home.homeCarrier } : {}),
    });
    const mutate = (body: AccountPqEnrollmentMutationRequestV1): Promise<AccountPqEnrollmentMutationResponseV1 | null> =>
        request('/v1/account/encryption', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        }, { retry: 'none' }, async response => {
            if (response.status === 409 && body.operation === 'enroll_pq'
                && (await response.json().catch(() => null))?.error === 'account_pq_enrollment_conflict') return null;
            if (!response.ok) throw new Error(`Account proof enrollment returned HTTP ${response.status}`);
            return AccountPqEnrollmentMutationResponseV1Schema.parse(await response.json());
        });

    const prepare = async () => {
        const response = await mutate({ operation: 'prepare_pq_enrollment' });
        if (!response) throw new Error('Account proof enrollment could not prepare');
        return response;
    };
    const prepared = await prepare();
    const recoverySecret = decodeBase64(credentials.secret, 'base64url');
    let incumbent: ReturnType<typeof deriveEd25519KeyPair> | undefined;
    let signingSeed: Uint8Array | undefined;
    let contentRoot: Uint8Array | undefined;
    let recipientSeed: Uint8Array | undefined;
    try {
        incumbent = deriveEd25519KeyPair(recoverySecret);
        const expected = { homeId: home.serverIdentityId, accountId, ed25519Pk: encodeBase64(incumbent.publicKey, 'base64url') };
        const readAdmittedFacts = (response: AccountPqEnrollmentMutationResponseV1) => {
            const facts = response.status === 'ready' ? response : response.enrollment.binding;
            if (facts.homeId !== expected.homeId || facts.accountId !== accountId || facts.ed25519Pk !== expected.ed25519Pk) {
                throw new Error('Account proof enrollment returned different Home, Account or locator pins');
            }
            return facts;
        };
        const firstFacts = readAdmittedFacts(prepared);

        const { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
        const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
        contentRoot = deriveAccountContentRootV2(recoverySecret);
        signingSeed = deriveAccountSigningSeedV2(recoverySecret);
        recipientSeed = deriveAccountXWingSeedV1(contentRoot);
        const mlDsa65Pk = encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url');
        const recipient = await createXWingDraft11Recipient(recipientSeed);
        const xWingDraft11Pk = encodeBase64(recipient.publicKey, 'base64url');
        recipient.secretKey.fill(0);

        const credentialIsCurrent = async () => {
            const current = await readCredential();
            return current?.token === token && 'secret' in current
                && current.secret === credentials.secret && current.custody !== 'historical';
        };
        const { secretKey: incumbentSecretKey } = incumbent;
        const possessionSigningSeed = signingSeed;
        const submit = async (predecessorInstallations: typeof firstFacts.predecessorInstallations) => {
            const binding = { v: 1 as const, ...expected, predecessorInstallations, mlDsa65Pk, xWingDraft11Pk };
            const incumbentSignature = signEd25519Message(createAccountPqEnrollmentSigningInput(binding), incumbentSecretKey);
            const possessionSignature = await signAccountMlDsa65(createAccountPqPossessionSigningInput(binding), possessionSigningSeed, getRandomBytes);
            if (!await credentialIsCurrent()) return 'retired' as const;
            return await mutate({
                operation: 'enroll_pq', mlDsa65Pk, xWingDraft11Pk,
                incumbentSignature: encodeBase64(incumbentSignature, 'base64url'),
                possessionSignature: encodeBase64(possessionSignature, 'base64url'),
            });
        };
        let result = prepared.status === 'enrolled' ? prepared : await submit(firstFacts.predecessorInstallations);
        if (result === 'retired') return;
        if (!result) {
            if (!await credentialIsCurrent()) return;
            const refreshed = await prepare();
            const { predecessorInstallations } = readAdmittedFacts(refreshed);
            const changed = predecessorInstallations.length !== firstFacts.predecessorInstallations.length
                || predecessorInstallations.some((id, index) => id !== firstFacts.predecessorInstallations[index]);
            if (refreshed.status === 'enrolled') result = refreshed;
            else if (changed) result = await submit(predecessorInstallations);
        }
        if (result === 'retired') return;
        const admitted = result?.status === 'enrolled' && await verifyAccountPqEnrollmentV1(result.enrollment, expected);
        if (!admitted || admitted.binding.mlDsa65Pk !== mlDsa65Pk || admitted.binding.xWingDraft11Pk !== xWingDraft11Pk) {
            throw new Error('Account proof enrollment did not admit the derived verification and recipient keys');
        }
    } finally {
        incumbent?.secretKey.fill(0);
        signingSeed?.fill(0);
        contentRoot?.fill(0);
        recipientSeed?.fill(0);
        recoverySecret.fill(0);
    }
}
