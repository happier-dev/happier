import {
    BrokerPermissionConfirmationSuccessV1Schema, BrokerPermissionListSuccessV1Schema, HOME_BROKER_ENTRIES_PATH_V1,
    computeBrokerPermissionListDigestV1, createBrokerPermissionConfirmationSigningInputV1, createBrokerPermissionListSealContextV1,
    createBrokerPermissionListSigningInputV1, createBrokerSignerChangeSigningInputV1,
    type BrokerSignerChangeDeliveryV1, type BrokerSignerChangeV1, type SignedBrokerSignerChangeV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import { openBrokerAnswerV1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import {
    BROKER_PERMISSION_LIST_ANSWER_KIND_V1, BrokerPermissionListAnswerV1Schema, createBrokerPermissionSigningInputV1,
    type BrokerPermissionListAnswerV1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';

import { withAccountE2eeCustody, type AccountE2eeAuthCredentials } from '@/auth/storage/tokenStorage';
import { getRandomBytes } from '@/platform/cryptoRandom';
import type { ServerFetch } from '@/sync/http/client';
import { sealInstalledBrokerOperand, withInstalledBrokerJobSigningSeed, type InstalledBrokerJobAuthority } from '@/sync/ops/actions/actionAccountAutomationArming';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { plainInstalledBrokerSignerKey, renewPlainInstalledBrokerSigningSeed } from '@/sync/ops/actions/plainInstalledBrokerSigner';
import { bindUiBrokerAccount, connectedAccountBrokerFailure, inspectUiDeploymentBrokerCustody, postUiBrokerRequest } from '@/sync/ops/connectedAccounts/connectedAccountBroker';

type Broker = Readonly<{
    pin: Readonly<{ brokerId: string; homeId: string; proofLifetimeMs: number; wrappingKey: Readonly<{ keyId: string; publicKey: string }> }>;
    post: (path: string, value: unknown) => Promise<unknown>;
}>;

/** `formerKeyElsewhere`: this device doesn't have the former key or can't keep the next one. What another device enrolled there must be connected again. */
export type BrokerSignerChangeOutcome = BrokerSignerChangeDeliveryV1 | Readonly<{ status: 'formerKeyElsewhere' }>;

/** The person's answer: digests of the permissions that continue. Null stops the switch. Every other permission is paused. */
export type ChooseContinuedBrokerPermissions = (
    permissions: BrokerPermissionListAnswerV1['permissions'],
) => Promise<readonly string[] | null>;

/** The Broker that keeps this Account's entries; null for a Home without one. */
export function bindSwitchBroker(custody: ReturnType<typeof inspectUiDeploymentBrokerCustody>,
    { request, token, signal }: Readonly<{ request: ServerFetch; token: string; signal?: AbortSignal }>): Broker | null {
    return custody.kind === 'bound'
        ? { pin: custody.pin, post: (path, value) => postUiBrokerRequest(request, token, path, value, undefined, signal) } : null;
}

const readPublicKey = async (seed: Uint8Array) => encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url');
const sign = async (bytes: Uint8Array, seed: Uint8Array) => encodeBase64(await signAccountMlDsa65(bytes, seed, getRandomBytes), 'base64url');

/** What the Broker holds under this signing key. Only this device can open the answer, so the Home can't add to it. */
export async function readBrokerHoldings({ pin, post }: Broker, accountId: string, seed: Uint8Array): Promise<BrokerPermissionListAnswerV1> {
    const { brokerId, homeId, wrappingKey, proofLifetimeMs } = pin;
    const issuedAt = Date.now();
    const scope = {
        v: 1 as const, brokerId, homeId, accountId, signingPublicKey: await readPublicKey(seed), issuedAt, expiresAt: issuedAt + proofLifetimeMs,
    };
    const key = getRandomBytes(32);
    try {
        const answerKey = await sealInstalledBrokerOperand(wrappingKey,
            createBrokerPermissionListSealContextV1(scope, wrappingKey.keyId), encodeBase64(key, 'base64url'));
        if (!answerKey) return connectedAccountBrokerFailure('broker_operation_unavailable');
        const request = { ...scope, answerKey };
        const answer = BrokerPermissionListSuccessV1Schema.safeParse(await post(HOME_BROKER_ENTRIES_PATH_V1, {
            permissionList: { request, signature: await sign(createBrokerPermissionListSigningInputV1(request), seed) },
        }));
        const opened = answer.success ? openBrokerAnswerV1(key, computeBrokerPermissionListDigestV1(request),
            BROKER_PERMISSION_LIST_ANSWER_KIND_V1, answer.data.sealedAnswer, BrokerPermissionListAnswerV1Schema) : null;
        return opened ?? connectedAccountBrokerFailure('broker_operation_unavailable');
    } finally {
        key.fill(0);
    }
}

/** The former key names its successor. Undefined when the Broker holds nothing; null when the person stopped the switch. */
export async function prepareBrokerSignerChange(broker: Broker, { accountId, seed, nextSeed, choose, continueUnread }: Readonly<{
    accountId: string; seed: Uint8Array; nextSeed: Uint8Array; choose?: ChooseContinuedBrokerPermissions;
    /** The Broker can't be asked what it holds. True hands everything over as soon as it can, with every permission paused. */
    continueUnread?: () => Promise<boolean>;
}>): Promise<SignedBrokerSignerChangeV1 | null | undefined> {
    const { brokerId, homeId } = broker.pin;
    const held = await readBrokerHoldings(broker, accountId, seed).catch(async (error: unknown): Promise<BrokerPermissionListAnswerV1> => {
        if (!await continueUnread?.()) throw error;
        return { holdsAnything: true, permissions: [], lastSignerChangeIssuedAt: null };
    });
    if (!held.holdsAnything) return undefined;
    const chosen = choose && held.permissions.length ? await choose(held.permissions) : [];
    if (!chosen) return null;
    const continued = held.permissions.filter(({ confirmable, permissionDigest }) => confirmable && chosen.includes(permissionDigest));
    const statement: BrokerSignerChangeV1 = {
        v: 1, brokerId, homeId, accountId, signingPublicKey: await readPublicKey(seed), nextSigningPublicKey: await readPublicKey(nextSeed),
        confirmed: continued.map(({ permissionDigest }) => permissionDigest),
        issuedAt: Math.max(Date.now(), (held.lastSignerChangeIssuedAt ?? -1) + 1),
    };
    const confirmations: SignedBrokerSignerChangeV1['confirmations'] = [];
    for (const { permission, permissionDigest } of continued) {
        confirmations.push({ permissionId: permission.permissionId, permissionDigest,
            signature: await sign(createBrokerPermissionSigningInputV1(permission), nextSeed) });
    }
    return { statement, signature: await sign(createBrokerSignerChangeSigningInputV1(statement), seed), confirmations };
}

/**
 * Turning encryption on or off replaces the signing key. Off always makes a new key on this device: a key that came back
 * would bring its earlier signatures with it.
 */
export async function prepareModeSwitchBrokerSignerChange(broker: Broker, from: InstalledBrokerJobAuthority,
    targetCredentials: AccountE2eeAuthCredentials | undefined, choose?: ChooseContinuedBrokerPermissions,
): Promise<SignedBrokerSignerChangeV1 | null | undefined | 'formerKeyElsewhere'> {
    const { accountId } = from;
    const prepare = async (nextSeed: Uint8Array) => {
        const prepared = await withInstalledBrokerJobSigningSeed(from, false, async (_homeId, seed) =>
            ({ change: await prepareBrokerSignerChange(broker, { accountId, seed, nextSeed, choose }) }));
        return prepared ? prepared.change : 'formerKeyElsewhere' as const;
    };
    if (from.encryptionMode === 'plain') {
        if (!targetCredentials) return 'formerKeyElsewhere';
        const prepared = await withInstalledBrokerJobSigningSeed({
            ...from, encryptionMode: 'e2ee', credentials: withAccountE2eeCustody(targetCredentials, 'active'),
        }, false, async (_homeId, nextSeed) => ({ change: await prepare(nextSeed) }));
        return prepared ? prepared.change : 'formerKeyElsewhere';
    }
    const nextSeed = await renewPlainInstalledBrokerSigningSeed(await plainInstalledBrokerSignerKey(broker.pin.homeId, accountId));
    if (!nextSeed) return 'formerKeyElsewhere';
    try {
        return await prepare(nextSeed);
    } finally {
        nextSeed.fill(0);
    }
}

async function withCurrentSigner<T>(account: LazyActionAccountContext, signal: AbortSignal | undefined,
    use: (broker: Broker, seed: Uint8Array) => Promise<T>): Promise<T> {
    const binding = bindUiBrokerAccount(account, signal);
    if (binding.kind !== 'bound') return connectedAccountBrokerFailure('broker_operation_unavailable');
    const { broker } = binding;
    const result = await withInstalledBrokerJobSigningSeed(await broker.authority(), false, (_homeId, seed) => use(broker, seed));
    return result === null ? connectedAccountBrokerFailure('broker_signer_unavailable') : result;
}

/** A saved permission can be reused while the current Broker still holds it, including an Allow again candidate. */
export function readReusableScheduledBrokerPermission(account: LazyActionAccountContext, permissionDigest: string, signal?: AbortSignal) {
    return withCurrentSigner(account, signal, async (broker, seed) => {
        const { permissions } = await readBrokerHoldings(broker, account.accountId, seed);
        return permissions.find(({ permission, permissionDigest: digest, paused, confirmable }) =>
            digest === permissionDigest && permission.subject.kind === 'schedule' && (!paused || confirmable))?.permission;
    });
}

/** Permissions the last switch paused. One that isn't `confirmable` continues only as a new permission. */
export function readPausedBrokerPermissions(account: LazyActionAccountContext, signal?: AbortSignal): Promise<BrokerPermissionListAnswerV1['permissions']> {
    return withCurrentSigner(account, signal, async (broker, seed) =>
        (await readBrokerHoldings(broker, account.accountId, seed)).permissions.filter(({ paused }) => paused));
}

/** The person allows paused permissions again. Returns the digests that work now; a withdrawn or ended one is missing. */
export function allowPausedBrokerPermissions(account: LazyActionAccountContext, permissionDigests: readonly string[],
    signal?: AbortSignal): Promise<readonly string[]> {
    return withCurrentSigner(account, signal, async (broker, seed) => {
        const { accountId } = account;
        const { brokerId, homeId } = broker.pin;
        const { lastSignerChangeIssuedAt } = await readBrokerHoldings(broker, accountId, seed);
        if (lastSignerChangeIssuedAt === null) return [];
        const statement = { v: 1 as const, brokerId, homeId, accountId, signingPublicKey: await readPublicKey(seed),
            confirmed: [...new Set(permissionDigests)], signerChangeIssuedAt: lastSignerChangeIssuedAt };
        const answer = BrokerPermissionConfirmationSuccessV1Schema.safeParse(await broker.post(HOME_BROKER_ENTRIES_PATH_V1, {
            permissionConfirmation: { statement, signature: await sign(createBrokerPermissionConfirmationSigningInputV1(statement), seed) },
        }));
        return answer.success ? answer.data.confirmed : connectedAccountBrokerFailure('broker_operation_unavailable');
    });
}
