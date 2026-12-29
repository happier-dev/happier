import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import {
    BrokerPermissionEnrollmentV1Schema, BrokerPermissionWithdrawalReceiptV1Schema, BrokerPermissionWithdrawalV1Schema,
    computeBrokerPermissionDelegateDigestV1, computeBrokerPermissionDigestV1, createBrokerPermissionDelegateContextV1,
    createBrokerPermissionSigningInputV1, createBrokerPermissionWithdrawalReceiptSigningInputV1,
    createBrokerPermissionWithdrawalSigningInputV1, type BrokerPermissionRefV1, type BrokerPermissionV1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { verifyBrokerOwnerSignatureV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { sealXWingBoxV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { StrictJsonValueSchema, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';


import { getRandomBytes } from '@/platform/cryptoRandom';
import { randomUUID } from '@/platform/randomUUID';
import {
    verifySelectedBrokerEntry, withInstalledBrokerJobSigningSeed,
    type InstalledBrokerJobAuthority, type SelectedBrokerEntry,
} from './actionAccountAutomationArming';

type PermissionScope = Pick<BrokerPermissionV1, 'v' | 'homeId' | 'brokerId'>;
type PermissionReceiptPin = BrokerPermissionRefV1 & PermissionScope & Pick<BrokerPermissionV1, 'receiptPublicKey'>;

export async function prepareInstalledBrokerPermission(authority: InstalledBrokerJobAuthority, input: Readonly<{
    brokerId: string;
    wrappingKey: Readonly<{ keyId: string; publicKey: string }>;
    entries: readonly SelectedBrokerEntry[];
    subject: Omit<BrokerPermissionV1['subject'], 'requester'>;
    actionId: BrokerPermissionV1['actions'][number]['actionId'];
    input: JsonValue;
    replaces?: BrokerPermissionRefV1;
    endsAt: number;
    sessionId?: BrokerPermissionV1['subject']['requester']['sessionId'];
}>) {
    const body = StrictJsonValueSchema.safeParse(input.input);
    const { keyId, publicKey } = input.wrappingKey;
    const recipientPublicKey = decodeCanonicalBase64UrlFixedLength(publicKey, XWING_DRAFT11_PUBLIC_KEY_BYTES);
    if (!body.success || !recipientPublicKey) return null;
    return withInstalledBrokerJobSigningSeed(authority, false, async (homeId, signingSeed) => {
        const { brokerId, actionId } = input;
        const accountId = authority.accountId;
        const accountPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url');
        const verified = await Promise.all(input.entries.map(selected =>
            verifySelectedBrokerEntry(selected, { homeId, brokerId, accountId }, accountPublicKey)));
        if (!verified.length || verified.some(entry => entry === null)) return null;
        const digests = [...new Set(verified.flatMap(entry => entry ? [entry.entryDigest] : []))].sort();
        const receiptSeed = getRandomBytes(32);
        const withdrawalSeed = getRandomBytes(32);
        try {
            const issuedAt = Date.now();
            const header: Omit<BrokerPermissionV1, 'sealedDelegateDigest'> = {
                v: 1, brokerId, homeId, permissionId: randomUUID(), ownerAccountId: accountId,
                entries: digests.map(entryDigest => ({ entryDigest })),
                subject: { ...input.subject, requester: { accountId, sessionId: input.sessionId ?? null } },
                actions: [{ actionId, rule: { kind: 'exact', inputDigest: computeActionInputApprovalDigestV1(actionId, body.data) } }],
                ...(input.replaces ? { replaces: input.replaces } : {}),
                issuedAt, startsAt: issuedAt, endsAt: input.endsAt,
                withdrawalPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(withdrawalSeed), 'base64url'),
                receiptPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(receiptSeed), 'base64url'),
            };
            const kem = await loadXWingDraft11();
            const plaintext = new TextEncoder().encode(createCanonicalJsonSigningInput({
                receiptSeed: encodeBase64(receiptSeed, 'base64url'),
            }));
            let ciphertext: string;
            try {
                ciphertext = encodeBase64(sealXWingBoxV1({ plaintext, recipientPublicKey, purpose: 'private-deployment-broker',
                    context: createBrokerPermissionDelegateContextV1(header, keyId), kem, randomBytes: getRandomBytes }), 'base64url');
            } finally {
                plaintext.fill(0);
            }
            const sealedDelegate = { keyId, ciphertext };
            const permission = { ...header, sealedDelegateDigest: computeBrokerPermissionDelegateDigestV1(sealedDelegate) };
            const signature = encodeBase64(await signAccountMlDsa65(
                createBrokerPermissionSigningInputV1(permission), signingSeed, getRandomBytes), 'base64url');
            const parsed = BrokerPermissionEnrollmentV1Schema.safeParse({ permission, signature, sealedDelegate });
            if (!parsed.success) return null;
            return {
                enrollment: parsed.data,
                ref: { permissionId: permission.permissionId, permissionDigest: computeBrokerPermissionDigestV1(permission) },
                receiptPublicKey: permission.receiptPublicKey,
                withdrawalSeed: encodeBase64(withdrawalSeed, 'base64url'),
            };
        } finally {
            receiptSeed.fill(0);
            withdrawalSeed.fill(0);
        }
    });
}

export async function signInstalledBrokerPermissionWithdrawal(
    scope: PermissionScope & BrokerPermissionRefV1 & Pick<BrokerPermissionV1, 'ownerAccountId'>, encodedSeed: string,
) {
    const request = BrokerPermissionWithdrawalV1Schema.safeParse({ ...scope, issuedAt: Date.now() });
    const seed = decodeCanonicalBase64UrlFixedLength(encodedSeed, 32);
    if (!seed || !request.success) {
        seed?.fill(0);
        return null;
    }
    try {
        const signature = await signAccountMlDsa65(createBrokerPermissionWithdrawalSigningInputV1(request.data), seed, getRandomBytes);
        return { request: request.data, signature: encodeBase64(signature, 'base64url') };
    } finally {
        seed.fill(0);
    }
}

export async function verifyInstalledBrokerPermissionWithdrawal(pin: PermissionReceiptPin, input: unknown): Promise<boolean> {
    const parsed = BrokerPermissionWithdrawalReceiptV1Schema.safeParse(input);
    if (!parsed.success) return false;
    const { receiptSignature, ...receipt } = parsed.data;
    const { permissionId, permissionDigest, homeId, brokerId, v } = pin;
    return receipt.permissionId === permissionId && receipt.permissionDigest === permissionDigest
        && receipt.homeId === homeId && receipt.brokerId === brokerId && receipt.v === v
        && await verifyBrokerOwnerSignatureV1(pin.receiptPublicKey, receiptSignature, createBrokerPermissionWithdrawalReceiptSigningInputV1(receipt));
}
