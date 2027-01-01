import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import type { BrokerSealedSecretV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import type { BrokerPrivateAnalyticsAddressV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import {
    BROKER_PERSON_JOB_ANSWER_KIND_V1, BrokerPersonJobV1Schema, BrokerPersonJobSealedAnswerV1Schema,
    createBrokerPersonPressSigningInputV1, createBrokerPersonInputContextV1,
    BrokerEventPermissionV1Schema, BrokerPermissionEnrollmentV1Schema, BrokerPersonPermissionEnrollmentV1Schema, BrokerPermissionV1Schema, BrokerPermissionWithdrawalReceiptV1Schema, BrokerPermissionWithdrawalV1Schema,
    SignedBrokerPermissionV1Schema, type SignedBrokerPermissionV1,
    type BrokerEventPermissionV1, type BrokerPermissionEnrollmentV1, type BrokerPersonPermissionEnrollmentV1,
    computeBrokerPermissionDelegateDigestV1, computeBrokerPermissionDigestV1, createBrokerPermissionDelegateContextV1,
    createBrokerPermissionSigningInputV1, createBrokerPermissionWithdrawalReceiptSigningInputV1,
    createBrokerPermissionWithdrawalSigningInputV1, type BrokerPermissionRefV1, type BrokerPermissionV1,
    type BrokerApiKeyPermissionSubjectV1, type BrokerMachinePermissionSubjectV1, type BrokerPersonPermissionSubjectV1, type BrokerScheduledPermissionSubjectV1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { BrokerPressV1Schema, SignedBrokerEntryV1Schema, verifyBrokerOwnerSignatureV1, type BrokerPressV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { openBrokerAnswerV1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { sealXWingBoxV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { StrictJsonValueSchema, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';

import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/acquireActionIdV1';

import { getRandomBytes } from '@/platform/cryptoRandom';
import { randomUUID } from '@/platform/randomUUID';
import {
    plainBrokerSignerOnAnotherDevice, prepareInstalledBrokerPress, verifySelectedBrokerEntry, withInstalledBrokerJobSigningSeed,
    type InstalledBrokerJobAuthority, type SelectedBrokerEntry,
} from './actionAccountAutomationArming';

type PermissionScope = Pick<BrokerPermissionV1, 'v' | 'homeId' | 'brokerId'>;
type PermissionReceiptPin = BrokerPermissionRefV1 & PermissionScope & Pick<BrokerPermissionV1, 'receiptPublicKey'>;

// The credential keeps the exact permission ref and verification key. The Broker
// receives the per-permission signing seed, scoped away from the Account key.
function deriveComputerPermissionReceiptSeed(seed: Uint8Array, permissionId: string): Uint8Array {
    return hmac(sha256, seed, new TextEncoder().encode(`happier:broker:computer-permission-receipt:v1:${permissionId}`));
}

type PermissionEntries = Readonly<{
    brokerId: string;
    wrappingKey: Readonly<{ keyId: string; publicKey: string }>;
    entries: readonly SelectedBrokerEntry[];
}>;
type PermissionTerms = Readonly<{ replaces?: BrokerPermissionRefV1 }> & (Readonly<{
    subject: Omit<BrokerScheduledPermissionSubjectV1, 'requester'>;
    actionId: BrokerPressV1['actionId'];
    input: JsonValue;
    withdrawsPredecessor?: true;
    permissionId?: string;
    startsAt?: number;
    endsAt: number;
    privateAnalytics?: Readonly<{ address: BrokerPrivateAnalyticsAddressV1; sealedInput: BrokerSealedSecretV1 }>;
    computer?: Readonly<{ permissionId: string; startsAt?: number; withdrawalPublicKey: string }>;
    sessionId?: BrokerScheduledPermissionSubjectV1['requester']['sessionId'];
}> | Readonly<{
    subject: Omit<BrokerPersonPermissionSubjectV1, 'rule'>;
    computerStart?: true;
}> | Readonly<{
    subject: BrokerMachinePermissionSubjectV1;
}> | Readonly<{
    subject: Extract<BrokerPermissionV1, { subject: { kind: 'repair' } }>['subject'];
}> | Readonly<{
    subject: Omit<BrokerApiKeyPermissionSubjectV1, 'rule'>;
}> | Readonly<{
    event: Omit<BrokerEventPermissionV1['subject'], 'requester' | 'kind'>;
    actionId: BrokerPressV1['actionId'];
    target: JsonValue;
    /** An event that starts a rented computer: the arming id, and the providers the permission may use. */
    permissionId?: string;
    rentalProviderDigests?: readonly string[];
}>);

type PreparePermission = PermissionEntries & PermissionTerms;
type PersonPermissionTerms = Extract<PermissionTerms, { subject: Omit<BrokerPersonPermissionSubjectV1, 'rule'> }>;
export type PrepareEventPermission = Extract<PreparePermission, { event: unknown }>;
type PreparedPermission<Permission extends BrokerPermissionEnrollmentV1['permission'] = BrokerPermissionEnrollmentV1['permission']> = {
    enrollment: Omit<BrokerPermissionEnrollmentV1, 'permission'> & { permission: Permission };
    ref: BrokerPermissionRefV1;
    receiptPublicKey: string;
    withdrawalSeed?: string;
};

export function prepareInstalledBrokerPermission(
    authority: InstalledBrokerJobAuthority, input: PrepareEventPermission,
): Promise<PreparedPermission<BrokerEventPermissionV1> | null>;
export function prepareInstalledBrokerPermission(
    authority: InstalledBrokerJobAuthority, input: Exclude<PreparePermission, PrepareEventPermission>,
): Promise<PreparedPermission<BrokerPermissionV1> | null>;
export function prepareInstalledBrokerPermission(
    authority: InstalledBrokerJobAuthority, input: PreparePermission,
): Promise<PreparedPermission | null>;
export async function prepareInstalledBrokerPermission(
    authority: InstalledBrokerJobAuthority, input: PreparePermission,
): Promise<PreparedPermission | null> {
    const prepared = await prepareInstalledBrokerPermissions(authority, input, [input], BrokerPermissionEnrollmentV1Schema);
    return prepared?.[0] ?? null;
}

export function prepareInstalledBrokerPersonPermissions(authority: InstalledBrokerJobAuthority,
    entries: PermissionEntries, permissions: readonly PersonPermissionTerms[],
): Promise<PreparedPermission<BrokerPersonPermissionEnrollmentV1['permission']>[] | null> {
    return prepareInstalledBrokerPermissions(authority, entries, permissions, BrokerPersonPermissionEnrollmentV1Schema);
}

async function prepareInstalledBrokerPermissions<Permission extends BrokerPermissionEnrollmentV1['permission']>(
    authority: InstalledBrokerJobAuthority, entries: PermissionEntries, permissions: readonly PermissionTerms[],
    enrollmentSchema: { safeParse(input: unknown):
        { success: true; data: PreparedPermission<Permission>['enrollment'] } | { success: false } },
): Promise<PreparedPermission<Permission>[] | null> {
    if (!permissions.length) return [];
    const { keyId, publicKey } = entries.wrappingKey;
    const recipientPublicKey = decodeCanonicalBase64UrlFixedLength(publicKey, XWING_DRAFT11_PUBLIC_KEY_BYTES);
    const first = permissions[0]!;
    const schedule = 'actionId' in first && !('event' in first) ? first : undefined;
    const computer = schedule?.computer;
    const privateAnalytics = schedule?.privateAnalytics;
    if (!recipientPublicKey || (computer && schedule?.actionId !== MANAGED_ACQUIRE_ACTION_ID_V1)) return null;
    if (entries.entries.length === 0 && !privateAnalytics && !('subject' in first && first.subject.kind === 'repair')
        && !('event' in first && first.event.teamDeployment)) return null;
    return withInstalledBrokerJobSigningSeed(authority, Boolean(privateAnalytics), async (homeId, signingSeed) => {
        const { brokerId } = entries;
        const accountId = authority.accountId;
        const accountPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url');
        const verified = await Promise.all(entries.entries.map(selected => {
            if (!computer) return verifySelectedBrokerEntry(selected, { homeId, brokerId, accountId });
            const signed = SignedBrokerEntryV1Schema.safeParse(selected.signedEntry);
            if (!signed.success) return null;
            const entry = signed.data.entry;
            return verifySelectedBrokerEntry(selected, { homeId, brokerId, accountId: entry.accountId });
        }));
        if (verified.some(entry => entry === null)) return null;
        const kem = await loadXWingDraft11();
        const digests = [...new Set(verified.flatMap(entry => entry ? [entry.entryDigest] : []))].sort();
        const prepare = async (input: PermissionTerms): Promise<PreparedPermission<Permission> | null> => {
            const terms = (() => {
                if ('event' in input) {
                    return {
                        subject: { ...input.event, kind: 'event' as const, requester: { accountId: authority.accountId, sessionId: null } },
                        actions: [{ actionId: input.actionId, rule: { kind: 'event' as const,
                            targetDigest: computeActionInputApprovalDigestV1(input.actionId, input.target) } }],
                    };
                }
                if (!('actionId' in input)) {
                    if (input.subject.kind === 'machine' || input.subject.kind === 'repair') return { subject: input.subject };
                    return { subject: { ...input.subject, rule: 'entry_hosted_operations' as const },
                        ...('computerStart' in input && input.computerStart ? { computerStart: input.computerStart } : {}) };
                }
                const body = StrictJsonValueSchema.safeParse(input.input);
                if (!body.success) return null;
                return {
                    subject: { ...input.subject, requester: { accountId: authority.accountId, sessionId: input.sessionId ?? null } },
                    actions: [{ actionId: input.actionId, rule: { kind: 'exact' as const, inputDigest: computeActionInputApprovalDigestV1(input.actionId, body.data) } }],
                    endsAt: input.endsAt,
                    ...(input.withdrawsPredecessor ? { withdrawsPredecessor: input.withdrawsPredecessor } : {}),
                };
            })();
            if (!terms) return null;
            const permissionId = computer?.permissionId ?? ('permissionId' in input ? input.permissionId : undefined) ?? randomUUID();
            if (terms.subject.kind === 'apiKey' && terms.subject.accountId !== accountId) return null;
            const accountWithdraws = terms.subject.kind === 'machine' || terms.subject.kind === 'apiKey' || terms.subject.kind === 'repair';
            const receiptSeed = accountWithdraws ? deriveComputerPermissionReceiptSeed(signingSeed, permissionId) : getRandomBytes(32);
            const withdrawalSeed = !accountWithdraws && !computer && !('event' in input) ? getRandomBytes(32) : undefined;
            try {
                const issuedAt = 'event' in input ? Math.floor(Date.now() / 1000) * 1000 : Date.now();
                const header = {
                    v: 1 as const, brokerId, homeId, permissionId, ownerAccountId: accountId,
                    entries: [...new Set([...digests, ...('event' in input ? input.rentalProviderDigests ?? [] : []),
                        ...('event' in input && input.event.teamDeployment ? [input.event.teamDeployment.entryDigest] : [])])]
                        .sort().map(entryDigest => ({ entryDigest })),
                    ...terms,
                    ...(input.replaces ? { replaces: input.replaces } : {}),
                    ...(computer ? { computer: { renterSigningPublicKey: accountPublicKey } } : {}),
                    ...(privateAnalytics ? { privateAnalytics: { ...privateAnalytics.address, signingPublicKey: accountPublicKey } } : {}),
                    issuedAt, startsAt: computer?.startsAt ?? ('startsAt' in input ? input.startsAt : undefined) ?? issuedAt,
                    withdrawalPublicKey: withdrawalSeed
                        ? encodeBase64(await deriveAccountMlDsa65PublicKey(withdrawalSeed), 'base64url')
                        : computer?.withdrawalPublicKey ?? accountPublicKey,
                    receiptPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(receiptSeed), 'base64url'),
                };
                const plaintext = new TextEncoder().encode(createCanonicalJsonSigningInput({
                    receiptSeed: encodeBase64(receiptSeed, 'base64url'),
                    ...('event' in input ? { target: input.target } : {}),
                }));
                let ciphertext: string;
                try {
                    ciphertext = encodeBase64(sealXWingBoxV1({ plaintext, recipientPublicKey, purpose: 'private-deployment-broker',
                        context: createBrokerPermissionDelegateContextV1(header, keyId), kem, randomBytes: getRandomBytes }), 'base64url');
                } finally {
                    plaintext.fill(0);
                }
                const sealedDelegate = { keyId, ciphertext };
                const permissionResult = ('event' in input ? BrokerEventPermissionV1Schema : BrokerPermissionV1Schema).safeParse({
                    ...header, sealedDelegateDigest: computeBrokerPermissionDelegateDigestV1(sealedDelegate),
                });
                if (!permissionResult.success) return null;
                const permission = permissionResult.data;
                const signature = encodeBase64(await signAccountMlDsa65(
                    createBrokerPermissionSigningInputV1(permission), signingSeed, getRandomBytes), 'base64url');
                const parsed = enrollmentSchema.safeParse({ permission, signature, sealedDelegate,
                    ...(privateAnalytics ? { privateAnalyticsInput: privateAnalytics.sealedInput } : {}) });
                if (!parsed.success) return null;
                return {
                    enrollment: parsed.data,
                    ref: { permissionId: permission.permissionId, permissionDigest: computeBrokerPermissionDigestV1(permission) },
                    receiptPublicKey: permission.receiptPublicKey,
                    ...(withdrawalSeed ? { withdrawalSeed: encodeBase64(withdrawalSeed, 'base64url') } : {}),
                };
            } finally {
                receiptSeed.fill(0);
                withdrawalSeed?.fill(0);
            }
        };
        const prepared: PreparedPermission<Permission>[] = [];
        for (const permission of permissions) {
            const item = await prepare(permission);
            if (!item) return null;
            prepared.push(item);
        }
        return prepared;
    });
}

function openInstalledBrokerJobResult(answerKey: Uint8Array, operationId: string, value: unknown) {
    const answer = BrokerPersonJobSealedAnswerV1Schema.safeParse(value);
    return answer.success ? openBrokerAnswerV1(answerKey, operationId, BROKER_PERSON_JOB_ANSWER_KIND_V1, answer.data.sealedAnswer, {
        safeParse(value) {
            const parsed = StrictJsonValueSchema.safeParse(value);
            return parsed.success ? { success: true, data: { result: parsed.data } } : { success: false };
        },
    }) : null;
}

export async function prepareInstalledSealedResultBrokerPress(authority: InstalledBrokerJobAuthority,
    input: Omit<Parameters<typeof prepareInstalledBrokerPress>[1], 'seal' | 'schedulePermission'> & Readonly<{
        operationId: string;
        wrappingKey: Readonly<{ keyId: string; publicKey: string }>;
    }>,
) {
    const { wrappingKey, ...press } = input;
    const answerKey = getRandomBytes(32);
    let returned = false;
    try {
        const job = await prepareInstalledBrokerPress(authority, {
            ...press, seal: { wrappingKey, value: encodeBase64(answerKey, 'base64url') },
        });
        if (!job) return null;
        returned = true;
        return {
            job,
            openResult: (value: unknown) => openInstalledBrokerJobResult(answerKey, input.operationId, value),
            close: () => answerKey.fill(0),
        };
    } finally {
        if (!returned) answerKey.fill(0);
    }
}


export async function prepareInstalledBrokerPersonPress(authority: InstalledBrokerJobAuthority, input: Readonly<{
    enrollment: SignedBrokerPermissionV1;
    ownerSigningPublicKey: string;
    wrappingKey: Readonly<{ keyId: string; publicKey: string }>;
    actionId: BrokerPressV1['actionId'];
    operationId: string;
    sessionId: BrokerPressV1['requester']['sessionId'];
    input: JsonValue;
    expiresAt: number;
}>) {
    const parsed = SignedBrokerPermissionV1Schema.safeParse({
        permission: input.enrollment.permission, signature: input.enrollment.signature,
    });
    const recipientPublicKey = decodeCanonicalBase64UrlFixedLength(input.wrappingKey.publicKey, XWING_DRAFT11_PUBLIC_KEY_BYTES);
    const body = StrictJsonValueSchema.safeParse(input.input);
    if (!parsed.success || !recipientPublicKey || !body.success) return null;
    const { permission, signature } = parsed.data;
    const { subject, entries, brokerId } = permission;
    if (subject.kind !== 'person' || subject.accountId !== authority.accountId || permission.homeId !== authority.homeId
        || !await verifyBrokerOwnerSignatureV1(input.ownerSigningPublicKey, signature, createBrokerPermissionSigningInputV1(permission))) {
        return null;
    }
    const now = Date.now();
    if (now < permission.startsAt || now >= input.expiresAt) return null;
    const request = BrokerPressV1Schema.safeParse({
        v: 1, brokerId, homeId: permission.homeId, entries, inputDigest: computeActionInputApprovalDigestV1(input.actionId, body.data),
        actionId: input.actionId, operationId: input.operationId, requester: { accountId: authority.accountId, sessionId: input.sessionId },
        issuedAt: now, expiresAt: input.expiresAt,
    });
    if (!request.success) return null;

    const answerKey = getRandomBytes(32);
    let returned = false;
    try {
        const prepared = await withInstalledBrokerJobSigningSeed(authority, false, async (_homeId, signingSeed) => {
            const publicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url');
            if (publicKey !== subject.signingPublicKey) return 'signer_mismatch' as const;
            const ref = { permissionId: permission.permissionId, permissionDigest: computeBrokerPermissionDigestV1(permission) };
            const { keyId } = input.wrappingKey;
            const kem = await loadXWingDraft11();
            const plaintext = new TextEncoder().encode(createCanonicalJsonSigningInput({
                input: body.data, answerKey: encodeBase64(answerKey, 'base64url'),
            }));
            let ciphertext: string;
            try {
                ciphertext = encodeBase64(sealXWingBoxV1({
                    plaintext, recipientPublicKey, purpose: 'private-deployment-broker',
                    context: createBrokerPersonInputContextV1(request.data, keyId), kem, randomBytes: getRandomBytes,
                }), 'base64url');
            } finally {
                plaintext.fill(0);
            }
            const sealedInput = { keyId, ciphertext };
            const memberSignature = encodeBase64(await signAccountMlDsa65(
                createBrokerPersonPressSigningInputV1(request.data, ref, sealedInput), signingSeed, getRandomBytes,
            ), 'base64url');
            const job = BrokerPersonJobV1Schema.safeParse({
                press: { request: request.data, signature: memberSignature }, permission: ref,
                teamId: subject.teamId, resourceId: subject.resourceId, sealedInput,
            });
            if (!job.success || Date.now() >= input.expiresAt) return false as const;
            return {
                job: job.data,
                openResult: (value: unknown) => openInstalledBrokerJobResult(answerKey, input.operationId, value),
                close: () => answerKey.fill(0),
            };
        });
        if (prepared === false) return null;
        if (prepared === 'signer_mismatch' || prepared === null) {
            if (authority.encryptionMode === 'plain' && authority.isCurrent() && Date.now() < input.expiresAt) {
                return plainBrokerSignerOnAnotherDevice(authority);
            }
            return null;
        }
        returned = true;
        return prepared;
    } finally {
        if (!returned) answerKey.fill(0);
    }
}

type PermissionWithdrawalScope = PermissionScope & BrokerPermissionRefV1 & Pick<BrokerPermissionV1, 'ownerAccountId'>;

async function signPermissionWithdrawal(scope: PermissionWithdrawalScope, seed: Uint8Array) {
    const request = BrokerPermissionWithdrawalV1Schema.safeParse({ ...scope, issuedAt: Date.now() });
    if (!request.success) return null;
    const signature = await signAccountMlDsa65(createBrokerPermissionWithdrawalSigningInputV1(request.data), seed, getRandomBytes);
    return { request: request.data, signature: encodeBase64(signature, 'base64url') };
}

export async function signInstalledBrokerPermissionWithdrawal(scope: PermissionWithdrawalScope, withdrawalSeed: string) {
    const seed = decodeCanonicalBase64UrlFixedLength(withdrawalSeed, 32);
    if (!seed) return null;
    try {
        return await signPermissionWithdrawal(scope, seed);
    } finally {
        seed.fill(0);
    }
}

export async function withdrawInstalledBrokerComputerPermission(authority: InstalledBrokerJobAuthority,
    target: BrokerPermissionRefV1 & Pick<PermissionScope, 'brokerId'> & Readonly<{ receiptPublicKey?: string }>,
    post: (withdrawal: NonNullable<Awaited<ReturnType<typeof signPermissionWithdrawal>>>) => Promise<unknown>,
): Promise<boolean | null> {
    return withInstalledBrokerJobSigningSeed(authority, false, async (homeId, seed) => {
        const { receiptPublicKey: pinnedKey, ...address } = target;
        const scope = { ...address, v: 1 as const, homeId, ownerAccountId: authority.accountId };
        const withdrawal = await signPermissionWithdrawal(scope, seed);
        if (!withdrawal) return false;
        if (pinnedKey) return verifyInstalledBrokerPermissionWithdrawal({ ...scope, receiptPublicKey: pinnedKey }, await post(withdrawal));
        const receiptSeed = deriveComputerPermissionReceiptSeed(seed, target.permissionId);
        try {
            const receiptPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(receiptSeed), 'base64url');
            return await verifyInstalledBrokerPermissionWithdrawal({ ...scope, receiptPublicKey }, await post(withdrawal));
        } finally {
            receiptSeed.fill(0);
        }
    });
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
