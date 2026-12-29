import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod/mini';

import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import {
    hasValidBrokerPressTime, isAfterBrokerRestore, verifyBrokerOwnerSignatureV1, sameBrokerOwnerV1, readBrokerOwnerV1,
    type BrokerPressTimeSettings, type BrokerPressV1, type BrokerSealedSecretV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import {
    BROKER_PERMISSIONS_PATH_V1, BROKER_WITHDRAW_PERMISSION_PATH_V1,
    BrokerPermissionAdmissionV1Schema, SignedBrokerPermissionWithdrawalV1Schema, type BrokerScopedPermissionV1,
    computeBrokerPermissionDelegateDigestV1, computeBrokerPermissionDigestV1,
    createBrokerPermissionDelegateContextV1, createBrokerPermissionSigningInputV1,
    createBrokerPermissionWithdrawalReceiptSigningInputV1, createBrokerPermissionWithdrawalSigningInputV1,
    type BrokerPermissionRefV1, type BrokerPermissionV1, type BrokerPermissionWithdrawalReceiptV1, type BrokerScheduledJobV1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { deriveBrokerScheduledJobOperationIdV1 } from '@happier-dev/protocol/broker/brokerScheduledJobOperationIdV1';

import { admitBrokerAccount } from './privateBrokerAccountStore';
import { openBrokerEntrySecret, readBrokerEntryWrappingKey, type BrokerEntryKeyring } from './privateBrokerEntrySecret';
import { readPinnedBrokerReceiptSeed, signBrokerReceipt } from './privateBrokerReceiptSigning';
import { isPrivateBrokerDueOccurrence } from './privateBrokerSchedule';
import type { connectPrivateBrokerStore } from './privateBrokerStore';
import { brokerFailure, brokerUnavailable } from './runPrivateBrokerOperation';

type Store = Awaited<ReturnType<typeof connectPrivateBrokerStore>>;
type PermissionRow = Readonly<{
    scope: { homeId: string; accountId: string; brokerId: string };
    target: {
        permission: BrokerPermissionV1;
        digest: string;
        receipt?: BrokerPermissionWithdrawalReceiptV1;
    };
    signing_public_key: string;
    envelope: BrokerSealedSecretV1 | null;
    withdrawn: boolean;
}>;

const signerUnavailable = () => brokerFailure('broker_signer_unavailable');
const withdrawn = () => brokerFailure('broker_credential_withdrawn');
const permissionResourceId = (id: string) => `permission:${id}`;
const delegate = z.strictObject({ receiptSeed: z.string() });

async function readPermission(store: Store, permissionId: string): Promise<PermissionRow | undefined> {
    const { rows } = await store.pool.query<PermissionRow>(`
        SELECT scope, target, signing_public_key, envelope, withdrawn
        FROM broker_credential_binding WHERE resource_id = $1 AND target->>'kind' = 'permission'
    `, [permissionResourceId(permissionId)]);
    return rows[0];
}

function matchesPermission(row: PermissionRow | undefined, ref: BrokerPermissionRefV1,
    { homeId, brokerId, ownerAccountId }: { homeId: string; brokerId: string; ownerAccountId: string },
): row is PermissionRow {
    return row !== undefined && row.target.digest === ref.permissionDigest
        && row.scope.homeId === homeId && row.scope.brokerId === brokerId && row.scope.accountId === ownerAccountId;
}

async function openReceiptSeed(permission: BrokerPermissionV1, envelope: BrokerSealedSecretV1 | null, keyring: BrokerEntryKeyring) {
    if (!envelope || computeBrokerPermissionDelegateDigestV1(envelope) !== permission.sealedDelegateDigest) return null;
    const key = readBrokerEntryWrappingKey(keyring, envelope.keyId);
    if (!key) return null;
    const { sealedDelegateDigest: _digest, ...header } = permission;
    const opened = await openBrokerEntrySecret(key, createBrokerPermissionDelegateContextV1(header, envelope.keyId), envelope, delegate);
    return opened ? readPinnedBrokerReceiptSeed(opened.receiptSeed, permission.receiptPublicKey) : null;
}

export function registerPrivateBrokerPermissionRoutes(app: FastifyInstance, store: Store, settings: BrokerPressTimeSettings & Readonly<{
    brokerId: string;
    authenticatedHome: (request: FastifyRequest) => string | undefined;
    supportsAction: (actionId: BrokerPressV1['actionId']) => boolean;
    supportsScopedAction: (actionId: BrokerPressV1['actionId']) => Promise<boolean>;
}> & BrokerEntryKeyring) {
    const matchesHome = (input: Pick<BrokerPressV1, 'homeId' | 'brokerId'>, request: FastifyRequest) =>
        input.brokerId === settings.brokerId && input.homeId === settings.authenticatedHome(request);

    app.post(BROKER_PERMISSIONS_PATH_V1, async (request, reply) => {
        const parsed = BrokerPermissionAdmissionV1Schema.safeParse(request.body);
        if (!parsed.success) return reply.code(403).send(brokerUnavailable());
        if ('scopedPermission' in parsed.data) {
            const { scopedPermission: permission, signature } = parsed.data;
            if (!matchesHome(permission, request)
                || (await Promise.all(permission.actions.map(settings.supportsScopedAction))).includes(false)) {
                return reply.code(403).send(brokerUnavailable());
            }
            if (!await verifyBrokerOwnerSignatureV1(permission.signingPublicKey, signature, createBrokerPermissionSigningInputV1(permission))) {
                return reply.code(403).send(signerUnavailable());
            }
            const permissionDigest = computeBrokerPermissionDigestV1(permission);
            if (!await store.enrollScopedPermission(permission, permissionDigest, signature)) {
                return reply.code(403).send(signerUnavailable());
            }
            return reply.code(201).send({ ok: true, permissionId: permission.permissionId, permissionDigest });
        }
        if (!matchesHome(parsed.data.permission, request)) return reply.code(403).send(brokerUnavailable());
        const { permission, signature, sealedDelegate } = parsed.data;
        const { permissionId, homeId, brokerId, ownerAccountId: accountId, entries, subject, actions, replaces, issuedAt, endsAt } = permission;
        const permissionDigest = computeBrokerPermissionDigestV1(permission);
        const ref = { permissionId, permissionDigest };
        const signingBytes = createBrokerPermissionSigningInputV1(permission);
        const existing = await readPermission(store, permissionId);
        if (existing) {
            if (!matchesPermission(existing, ref, permission)
                || computeBrokerPermissionDelegateDigestV1(sealedDelegate) !== permission.sealedDelegateDigest
                || !await verifyBrokerOwnerSignatureV1(existing.signing_public_key, signature, signingBytes)) {
                return reply.code(403).send(signerUnavailable());
            }
            return reply.code(200).send({ ok: true, ...ref });
        }

        const now = Date.now();
        if (!hasValidBrokerPressTime({ issuedAt, expiresAt: issuedAt + settings.proofLifetimeMs }, now, settings)
            || endsAt <= now || subject.requester.accountId !== accountId
            || subject.schedule.kind !== 'once'
            || subject.schedule.scheduledAt < permission.startsAt || subject.schedule.scheduledAt >= endsAt
            || actions.length !== 1 || !settings.supportsAction(actions[0]!.actionId)) {
            return reply.code(403).send(brokerUnavailable());
        }
        const digests = entries.map(pin => pin.entryDigest);
        const pins = await store.readEntries(digests);
        const ownerKey = pins[0]?.scope.ownerSigningPublicKey;
        if (!ownerKey || pins.length !== digests.length
            || !pins.every(({ scope }) => scope.homeId === homeId && scope.brokerId === brokerId
                && sameBrokerOwnerV1(readBrokerOwnerV1(scope), { kind: 'account', accountId })
                && scope.ownerSigningPublicKey === ownerKey)
            || !await verifyBrokerOwnerSignatureV1(ownerKey, signature, signingBytes)) {
            return reply.code(403).send(signerUnavailable());
        }
        if (pins.some(pin => pin.withdrawn)) return reply.code(403).send(withdrawn());
        const receiptSeed = await openReceiptSeed(permission, sealedDelegate, settings);
        if (!receiptSeed) return reply.code(403).send(brokerUnavailable());
        receiptSeed.fill(0);

        const scope = { homeId, accountId, brokerId };
        const write = await admitBrokerAccount(store.pool, scope, client => client.query<{ resource_id: string }>(`
            WITH predecessor AS (
                SELECT resource_id FROM broker_credential_binding
                WHERE resource_id = $6 AND scope = $2::jsonb AND target->>'kind' = 'permission'
                  AND target->>'digest' = $7
            ), enrolled AS (
                INSERT INTO broker_credential_binding (resource_id, revision, scope, target, signing_public_key, envelope)
                SELECT $1, 1, $2::jsonb, $3::jsonb, $4, $5::jsonb
                WHERE $6::text IS NULL OR EXISTS (SELECT 1 FROM predecessor)
                ON CONFLICT (resource_id) DO NOTHING RETURNING resource_id
            ), replaced AS (
                UPDATE broker_credential_binding SET withdrawn = true
                WHERE resource_id IN (SELECT resource_id FROM predecessor)
                  AND NOT withdrawn AND EXISTS (SELECT 1 FROM enrolled)
            ) SELECT resource_id FROM enrolled
        `, [permissionResourceId(permissionId), scope, { kind: 'permission', permission, digest: permissionDigest },
            ownerKey, sealedDelegate, replaces ? permissionResourceId(replaces.permissionId) : null, replaces?.permissionDigest ?? null]));
        if (write?.rowCount) return reply.code(201).send({ ok: true, ...ref });
        if (write && matchesPermission(await readPermission(store, permissionId), ref, permission)) {
            return reply.code(200).send({ ok: true, ...ref });
        }
        return reply.code(403).send(brokerUnavailable());
    });

    app.post(BROKER_WITHDRAW_PERMISSION_PATH_V1, async (request, reply) => {
        const parsed = SignedBrokerPermissionWithdrawalV1Schema.safeParse(request.body);
        if (!parsed.success || !matchesHome(parsed.data.request, request)) return reply.code(403).send(brokerUnavailable());
        const { request: withdrawal, signature } = parsed.data;
        const { v, brokerId, homeId, permissionId, permissionDigest, issuedAt } = withdrawal;
        const row = await readPermission(store, permissionId);
        if (!matchesPermission(row, withdrawal, withdrawal)) return reply.code(403).send(brokerUnavailable());
        const { permission, receipt } = row.target;
        const signedBytes = createBrokerPermissionWithdrawalSigningInputV1(withdrawal);
        if (!await verifyBrokerOwnerSignatureV1(permission.withdrawalPublicKey, signature, signedBytes)
            && !await verifyBrokerOwnerSignatureV1(row.signing_public_key, signature, signedBytes)) {
            return reply.code(403).send(signerUnavailable());
        }
        if (receipt) return receipt;
        if (!hasValidBrokerPressTime({ issuedAt, expiresAt: issuedAt + settings.proofLifetimeMs }, Date.now(), settings)) {
            return reply.code(403).send(brokerUnavailable());
        }
        const seed = await openReceiptSeed(permission, row.envelope, settings);
        if (!seed) return reply.code(403).send(brokerUnavailable());
        const body = { v, brokerId, homeId, permissionId, permissionDigest, state: 'withdrawn' as const };
        const receiptSignature = await signBrokerReceipt(createBrokerPermissionWithdrawalReceiptSigningInputV1(body), seed);
        const signed: BrokerPermissionWithdrawalReceiptV1 = { ...body, receiptSignature };
        const stored = await store.pool.query<{ receipt: BrokerPermissionWithdrawalReceiptV1 }>(`
            UPDATE broker_credential_binding SET withdrawn = true, envelope = NULL,
                target = jsonb_set(target, '{receipt}', COALESCE(target->'receipt', $2::jsonb))
            WHERE resource_id = $1 AND (envelope IS NOT NULL OR target ? 'receipt')
            RETURNING target->'receipt' AS receipt
        `, [permissionResourceId(permissionId), signed]);
        return stored.rows[0]?.receipt ?? reply.code(403).send(brokerUnavailable());
    });
}

/** The consumer supplies its fixed action and the entry selected by its own authenticated flow. */
export async function admitPrivateBrokerScopedPermission(
    store: Store,
    scope: Readonly<Pick<BrokerScopedPermissionV1, 'homeId' | 'brokerId' | 'owner' | 'entryDigest'>
        & BrokerPermissionRefV1 & { actionId: BrokerPressV1['actionId'] }>,
) {
    const permission = await store.readScopedPermission(scope);
    if (!permission || !permission.actions.includes(scope.actionId)) return brokerUnavailable();
    return { ok: true as const, permission, permissionResourceId: permissionResourceId(scope.permissionId) };
}

export async function admitPrivateBrokerScheduledJob(
    store: Store, { occurrence, input }: BrokerScheduledJobV1, settings: Pick<BrokerPressTimeSettings, 'restoredAt'>,
    { allowsSessionRequester }: Readonly<{ allowsSessionRequester?: boolean }>,
) {
    const row = await readPermission(store, occurrence.permission.permissionId);
    if (!matchesPermission(row, occurrence.permission, occurrence)) return brokerUnavailable();
    const { permission } = row.target;
    const { subject, startsAt, endsAt, issuedAt } = permission;
    if (subject.requester.sessionId !== null && !allowsSessionRequester) return signerUnavailable();
    const now = Date.now();
    const { actionId, scheduledFor, homeId, brokerId } = occurrence;
    if (!isAfterBrokerRestore(issuedAt, settings.restoredAt) || now >= endsAt) return brokerUnavailable();
    if (now < startsAt || scheduledFor > now) return brokerFailure('not_due');
    if (scheduledFor >= endsAt || !isPrivateBrokerDueOccurrence({ schedule: subject.schedule, startsAt }, scheduledFor, now)) {
        return brokerFailure('scheduled_occurrence_mismatch');
    }
    const inputDigest = computeActionInputApprovalDigestV1(actionId, input);
    if (permission.actions.find(action => action.actionId === actionId)?.rule.inputDigest !== inputDigest) {
        return brokerFailure('scheduled_parts_mismatch');
    }
    const operationId = deriveBrokerScheduledJobOperationIdV1({
        brokerId, homeId, accountId: subject.requester.accountId, permissionId: permission.permissionId,
        triggerId: subject.triggerId, triggerRevision: subject.triggerRevision, actionId, scheduledFor,
    });
    const digest = computeCanonicalDomainSeparatedDigest('happier:broker:scheduled-job:v1', [
        occurrence.permission.permissionDigest, actionId, String(scheduledFor), inputDigest,
    ]);
    // A withdrawn permission can still name an already-consumed occurrence.
    const replay = { operationId, digest };
    if (row.withdrawn) return { ...withdrawn(), replay };
    const digests = permission.entries.map(pin => pin.entryDigest);
    const entries = await store.readEntries(digests).catch(() => undefined);
    if (!entries || entries.length !== digests.length) return brokerUnavailable();
    if (entries.some(entry => entry.withdrawn)) return { ...withdrawn(), replay };
    return {
        ok: true as const, operationId, digest, entries, digests,
        subject, requester: subject.requester, permissionResourceId: permissionResourceId(permission.permissionId),
        issuedAt, operandId: permission.permissionId,
    };
}
