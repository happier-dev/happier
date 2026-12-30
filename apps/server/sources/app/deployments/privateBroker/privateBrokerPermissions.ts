import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod/mini';

import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import {
    hasValidBrokerPressTime, isAfterBrokerRestore, verifyBrokerOwnerSignatureV1, sameBrokerOwnerV1, readBrokerOwnerV1,
    type BrokerPressTimeSettings, type BrokerPressV1, type BrokerSealedSecretV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import {
    BROKER_PERMISSIONS_PATH_V1, BROKER_WITHDRAW_PERMISSION_PATH_V1,
    BrokerPermissionAdmissionV1Schema, SignedBrokerPermissionWithdrawalV1Schema, type BrokerScopedPermissionV1,
    BrokerPermissionEndRequestV1Schema,
    BrokerPersonJobInputV1Schema, createBrokerPersonInputContextV1, createBrokerPersonPressSigningInputV1,
    type BrokerPersonJobV1,
    computeBrokerPermissionDelegateDigestV1, computeBrokerPermissionDigestV1,
    createBrokerPermissionDelegateContextV1, createBrokerPermissionSigningInputV1,
    createBrokerPermissionWithdrawalReceiptSigningInputV1, createBrokerPermissionWithdrawalSigningInputV1,
    type BrokerPermissionRefV1, type BrokerPermissionV1, type BrokerScheduledPermissionSubjectV1, type BrokerPermissionWithdrawalReceiptV1, type BrokerScheduledJobV1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { deriveBrokerScheduledJobOperationIdV1 } from '@happier-dev/protocol/broker/brokerScheduledJobOperationIdV1';

import { admitBrokerAccount } from './privateBrokerAccountStore';
import { openBrokerEntrySecret, readBrokerEntryWrappingKey, type BrokerEntryKeyring } from './privateBrokerEntrySecret';
import { readPinnedBrokerReceiptSeed, signBrokerReceipt } from './privateBrokerReceiptSigning';
import { isPrivateBrokerDueOccurrence } from './privateBrokerSchedule';
import type { connectPrivateBrokerStore } from './privateBrokerStore';
import { brokerFailure, brokerUnavailable } from './runPrivateBrokerOperation';

type ScheduleOccurrenceIdentity = Readonly<{ permissionId: string; triggerRevision: number }>;

type Store = Awaited<ReturnType<typeof connectPrivateBrokerStore>>;
type PermissionRow = Readonly<{
    scope: { homeId: string; accountId: string; brokerId: string };
    target: {
        permission: BrokerPermissionV1;
        digest: string;
        receipt?: BrokerPermissionWithdrawalReceiptV1;
        occurrenceOperationId?: string | ScheduleOccurrenceIdentity;
        manualOperations?: Record<string, string>;
    };
    signing_public_key: string;
    envelope: BrokerSealedSecretV1 | null;
    withdrawn: boolean;
}>;

const signerUnavailable = () => brokerFailure('broker_signer_unavailable');
const withdrawn = () => brokerFailure('broker_credential_withdrawn');
const permissionResourceId = (id: string) => `permission:${id}`;
const delegate = z.strictObject({ receiptSeed: z.string() });

function scheduledOperationId(
    permission: Extract<BrokerPermissionV1, { endsAt: number }>, scheduledFor: number,
    actionId: BrokerPressV1['actionId'], origin?: ScheduleOccurrenceIdentity,
): string {
    const { subject, homeId, brokerId } = permission;
    return deriveBrokerScheduledJobOperationIdV1({
        brokerId, homeId, accountId: subject.requester.accountId, permissionId: origin?.permissionId ?? permission.permissionId,
        triggerId: subject.triggerId, triggerRevision: origin?.triggerRevision ?? subject.triggerRevision, actionId, scheduledFor,
    });
}

/** A signed early press can point only to its own enrolled occurrence and entries. */
export async function admitPrivateBrokerSchedulePress(store: Store, press: BrokerPressV1): Promise<string | undefined> {
    const ref = press.schedulePermission;
    if (!ref) return undefined;
    const row = await readPermission(store, ref.permissionId);
    if (!matchesPermission(row, ref, { ...press, ownerAccountId: press.requester.accountId })) return undefined;
    const { permission } = row.target;
    if (!('endsAt' in permission) || permission.subject.schedule.kind !== 'once' || permission.actions[0]?.actionId !== press.actionId
        || permission.subject.requester.sessionId !== press.requester.sessionId
        || !press.entries.every(entry => permission.entries.some(pin => pin.entryDigest === entry.entryDigest))) return undefined;
    return permissionResourceId(ref.permissionId);
}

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
    supportsAction: (actionId: BrokerPressV1['actionId'], kind: BrokerScheduledPermissionSubjectV1['schedule']['kind']) => boolean | Promise<boolean>;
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
        const { permissionId, homeId, brokerId, ownerAccountId: accountId, entries, subject, replaces, issuedAt } = permission;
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
            || ('endsAt' in permission && (
                subject.kind !== 'schedule'
                || subject.requester.accountId !== accountId
                || permission.endsAt <= now
                || (subject.schedule.kind === 'once'
                    && (subject.schedule.scheduledAt < permission.startsAt || subject.schedule.scheduledAt >= permission.endsAt))
                || permission.actions.length !== 1 || !await settings.supportsAction(permission.actions[0]!.actionId, subject.schedule.kind)
            ))) {
            return reply.code(403).send(brokerUnavailable());
        }
        const digests = entries.map(pin => pin.entryDigest);
        const pins = await store.readEntries(digests);
        const computer = 'endsAt' in permission ? permission.computer : undefined;
        const scheduledActionId = 'endsAt' in permission ? permission.actions[0]!.actionId : undefined;
        if (Boolean(computer) !== (scheduledActionId === MANAGED_ACQUIRE_ACTION_ID_V1)) return reply.code(403).send(brokerUnavailable());
        const ownerKey = computer?.renterSigningPublicKey ?? pins[0]?.scope.ownerSigningPublicKey;
        if (!ownerKey || pins.length !== digests.length
            || !pins.every(({ scope }) => scope.homeId === homeId && scope.brokerId === brokerId
                && (computer || (sameBrokerOwnerV1(readBrokerOwnerV1(scope), { kind: 'account', accountId }) && scope.ownerSigningPublicKey === ownerKey)))
            || !await verifyBrokerOwnerSignatureV1(ownerKey, signature, signingBytes)) {
            return reply.code(403).send(signerUnavailable());
        }
        if (pins.some(pin => pin.withdrawn)) return reply.code(403).send(withdrawn());
        const receiptSeed = await openReceiptSeed(permission, sealedDelegate, settings);
        if (!receiptSeed) return reply.code(403).send(brokerUnavailable());
        receiptSeed.fill(0);

        const scope = { homeId, accountId, brokerId };
        const stagedReplacement = 'endsAt' in permission && permission.withdrawsPredecessor ? permission : undefined;
        let occurrenceOperationId: PermissionRow['target']['occurrenceOperationId'];
        if (stagedReplacement && replaces) {
            const { actionId } = stagedReplacement.actions[0]!;
            const schedule = stagedReplacement.subject;
            const predecessor = await readPermission(store, replaces.permissionId);
            if (!matchesPermission(predecessor, replaces, permission)) return reply.code(403).send(brokerUnavailable());
            const prior = predecessor.target.permission;
            if (!('endsAt' in prior)) return reply.code(403).send(brokerUnavailable());
            const previous = prior.subject;
            if (prior.actions[0]?.actionId !== actionId || previous.schedule.kind !== schedule.schedule.kind
                || previous.automationId !== schedule.automationId || previous.triggerId !== schedule.triggerId
                || previous.requester.sessionId !== schedule.requester.sessionId) return reply.code(403).send(brokerUnavailable());
            occurrenceOperationId = predecessor.target.occurrenceOperationId
                ?? (previous.schedule.kind === 'once'
                    ? scheduledOperationId(prior, previous.schedule.scheduledAt, actionId)
                    : { permissionId: prior.permissionId, triggerRevision: previous.triggerRevision });
        }
        // Person revisions record enrollment order under the existing owner Account lock.
        // Signed time orders only the legacy rows which all started at revision 1.
        type EnrollmentResult = { resource_id: string | null; previous_permission: BrokerPermissionRefV1 | null };
        const write = await admitBrokerAccount(store.pool, scope, client => client.query<EnrollmentResult>(`
            WITH person_permissions AS (
                SELECT resource_id, revision, target,
                    target #>> '{permission,subject,signingPublicKey}' AS member_key,
                    target #>> '{permission,subject,resourceId}' AS share_id
                FROM broker_credential_binding
                WHERE $8 = 'person' AND scope = $2::jsonb AND target->>'kind' = 'permission'
                  AND target #>> '{permission,subject,kind}' = 'person'
                  AND target #>> '{permission,subject,accountId}' = $9
                  AND target #>> '{permission,subject,teamId}' = $10
            ), latest_person AS (
                SELECT * FROM person_permissions
                ORDER BY revision DESC, (target #>> '{permission,issuedAt}')::bigint DESC, resource_id DESC
                LIMIT 1
            ), predecessor AS (
                SELECT resource_id FROM broker_credential_binding
                WHERE resource_id = $6 AND scope = $2::jsonb AND target->>'kind' = 'permission'
                  AND target->>'digest' = $7 AND target #>> '{permission,subject,kind}' = $8
                  AND ($8 <> 'person' OR resource_id IN (SELECT resource_id FROM person_permissions))
            ), key_change AS (
                SELECT * FROM latest_person WHERE member_key <> $11
            ), enrolled AS (
                INSERT INTO broker_credential_binding (resource_id, revision, scope, target, signing_public_key, envelope)
                SELECT $1, COALESCE((SELECT revision + 1 FROM latest_person), 1), $2::jsonb, $3::jsonb, $4, $5::jsonb
                WHERE ($6::text IS NULL OR EXISTS (SELECT 1 FROM predecessor))
                  AND NOT EXISTS (SELECT 1 FROM key_change WHERE resource_id NOT IN (SELECT resource_id FROM predecessor))
                ON CONFLICT (resource_id) DO NOTHING RETURNING resource_id
            ), replaced AS (
                UPDATE broker_credential_binding SET withdrawn = true
                WHERE NOT withdrawn AND EXISTS (SELECT 1 FROM enrolled)
                  AND ((NOT $13::boolean AND resource_id IN (SELECT resource_id FROM predecessor))
                    OR resource_id IN (SELECT resource_id FROM person_permissions WHERE share_id = $12))
            )
            SELECT resource_id, NULL::jsonb AS previous_permission FROM enrolled
            UNION ALL
            SELECT NULL::text, jsonb_build_object(
                'permissionId', target #>> '{permission,permissionId}', 'permissionDigest', target->>'digest'
            ) FROM key_change WHERE NOT EXISTS (SELECT 1 FROM enrolled)
        `, [permissionResourceId(permissionId), scope, { kind: 'permission', permission, digest: permissionDigest,
            ...(occurrenceOperationId ? { occurrenceOperationId } : {}) },
            ownerKey, sealedDelegate, replaces ? permissionResourceId(replaces.permissionId) : null, replaces?.permissionDigest ?? null,
            subject.kind, subject.kind === 'person' ? subject.accountId : null, subject.kind === 'person' ? subject.teamId : null,
            subject.kind === 'person' ? subject.signingPublicKey : null, subject.kind === 'person' ? subject.resourceId : null, Boolean(stagedReplacement)]));
        const result = write?.rows[0];
        if (result?.resource_id) return reply.code(201).send({ ok: true, ...ref });
        if (write && matchesPermission(await readPermission(store, permissionId), ref, permission)) {
            return reply.code(200).send({ ok: true, ...ref });
        }
        if (result?.previous_permission) {
            return reply.code(403).send({ ...signerUnavailable(), details: { previousPermission: result.previous_permission } });
        }
        return reply.code(403).send(brokerUnavailable());
    });

    app.post(BROKER_WITHDRAW_PERMISSION_PATH_V1, async (request, reply) => {
        const parsed = BrokerPermissionEndRequestV1Schema.safeParse(request.body);
        if (!parsed.success || !matchesHome(parsed.data.request, request)) return reply.code(403).send(brokerUnavailable());
        const { request: withdrawal } = parsed.data;
        const { v, brokerId, homeId, permissionId, permissionDigest } = withdrawal;
        const row = await readPermission(store, permissionId);
        if (!row && 'kind' in parsed.data) return reply.code(404).send(brokerFailure('broker_permission_not_found'));
        if (!matchesPermission(row, withdrawal, withdrawal)) return reply.code(403).send(brokerUnavailable());
        const { permission, receipt } = row.target;
        if ('kind' in parsed.data) {
            const { subject } = permission;
            const { teamId, memberAccountId } = parsed.data.request;
            if (subject.kind !== 'person' || subject.teamId !== teamId || subject.accountId !== memberAccountId) {
                return reply.code(403).send(signerUnavailable());
            }
        } else {
            const { request: signedWithdrawal, signature } = parsed.data;
            const signedBytes = createBrokerPermissionWithdrawalSigningInputV1(signedWithdrawal);
            if (!await verifyBrokerOwnerSignatureV1(permission.withdrawalPublicKey, signature, signedBytes)
                && !await verifyBrokerOwnerSignatureV1(row.signing_public_key, signature, signedBytes)) {
                return reply.code(403).send(signerUnavailable());
            }
            const { issuedAt } = signedWithdrawal;
            if (!receipt && !hasValidBrokerPressTime({ issuedAt, expiresAt: issuedAt + settings.proofLifetimeMs }, Date.now(), settings)) {
                return reply.code(403).send(brokerUnavailable());
            }
        }
        if (receipt) return receipt;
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
    const admitted = await store.readScopedPermission(scope);
    if (!admitted?.permission.actions.includes(scope.actionId)) return brokerUnavailable();
    const { permission, ...entry } = admitted;
    return { ok: true as const, permission, entry, permissionResourceId: permissionResourceId(scope.permissionId) };
}

/** Resolve the signed subject once before opening the member operand or any entry. */
export async function admitPrivateBrokerPersonPermission(
    store: Store, job: BrokerPersonJobV1, settings: BrokerPressTimeSettings & BrokerEntryKeyring,
) {
    const { press: { request, signature }, permission: ref, sealedInput } = job;
    const row = await readPermission(store, ref.permissionId);
    if (!row || !matchesPermission(row, ref, { ...request, ownerAccountId: row.scope.accountId })) return signerUnavailable();
    const { permission } = row.target;
    const { subject, startsAt, issuedAt, entries } = permission;
    const now = Date.now();
    if (subject.kind !== 'person' || subject.teamId !== job.teamId || subject.resourceId !== job.resourceId || subject.accountId !== request.requester.accountId
        || entries.length !== request.entries.length
        || entries.some(({ entryDigest }, index) => entryDigest !== request.entries[index]?.entryDigest)) {
        return signerUnavailable();
    }
    const signingInput = createBrokerPersonPressSigningInputV1(request, ref, sealedInput);
    if (!await verifyBrokerOwnerSignatureV1(subject.signingPublicKey, signature, signingInput)) return signerUnavailable();
    if (row.withdrawn) return withdrawn();
    if (now < startsAt || !isAfterBrokerRestore(issuedAt, settings.restoredAt)
        || !hasValidBrokerPressTime(request, now, settings)) return brokerUnavailable();
    const wrapping = readBrokerEntryWrappingKey(settings, sealedInput.keyId);
    if (!wrapping) return brokerUnavailable();
    const operand = await openBrokerEntrySecret(wrapping, createBrokerPersonInputContextV1(request, wrapping.keyId),
        sealedInput, BrokerPersonJobInputV1Schema);
    const answerKey = operand && decodeCanonicalBase64UrlFixedLength(operand.answerKey, 32);
    if (!operand || !answerKey) return brokerUnavailable();
    return {
        ok: true as const, answerKey, input: operand.input, now, signingInput,
        ownerAccountId: permission.ownerAccountId, permissionResourceId: permissionResourceId(ref.permissionId),
    };
}

async function readScheduledManualOperationIds(store: Store, { scope, target }: PermissionRow): Promise<string[]> {
    const { permission, manualOperations } = target;
    const ownOperationIds = Object.values(manualOperations ?? {});
    if (!('endsAt' in permission) || !permission.withdrawsPredecessor || !permission.replaces) return [...new Set(ownOperationIds)];

    // Staged predecessors keep their receipts after withdrawal, including presses that finish after enrollment.
    const { rows } = await store.pool.query<{ operation_id: string }>(`
        WITH RECURSIVE staged_predecessors AS (
            SELECT target, 1 AS depth FROM broker_credential_binding
            WHERE resource_id = $1 AND target->>'digest' = $2 AND scope = $3::jsonb
                AND target->>'kind' = 'permission'
            UNION ALL
            SELECT predecessor.target, successor.depth + 1
            FROM staged_predecessors successor
            JOIN broker_credential_binding predecessor
                ON predecessor.resource_id = 'permission:' || (successor.target #>> '{permission,replaces,permissionId}')
                AND predecessor.target->>'digest' = successor.target #>> '{permission,replaces,permissionDigest}'
                AND predecessor.scope = $3::jsonb AND predecessor.target->>'kind' = 'permission'
            WHERE successor.target #> '{permission,withdrawsPredecessor}' = 'true'::jsonb
        )
        SELECT operation_id FROM staged_predecessors
        CROSS JOIN LATERAL jsonb_each_text(COALESCE(target->'manualOperations', '{}'::jsonb)) AS manual(entry_digest, operation_id)
        ORDER BY depth DESC
    `, [permissionResourceId(permission.replaces.permissionId), permission.replaces.permissionDigest, scope]);
    // The action sees the latest checkpoint last when an entry was pressed on multiple revisions.
    return [...new Set([...rows.map(row => row.operation_id), ...ownOperationIds])];
}

export async function admitPrivateBrokerScheduledJob(
    store: Store, { occurrence, input }: BrokerScheduledJobV1, settings: Pick<BrokerPressTimeSettings, 'restoredAt'>,
    { allowsSessionRequester, computer }: Readonly<{ allowsSessionRequester?: boolean; computer?: { renterSigningPublicKey: string } }>,
) {
    const row = await readPermission(store, occurrence.permission.permissionId);
    if (!matchesPermission(row, occurrence.permission, occurrence)) return brokerUnavailable();
    if (row.withdrawn && computer) return withdrawn();
    const { permission } = row.target;
    if (!('endsAt' in permission)) return signerUnavailable();
    if (permission.computer?.renterSigningPublicKey !== computer?.renterSigningPublicKey) return signerUnavailable();
    const { subject, startsAt, endsAt, issuedAt } = permission;
    if (subject.kind !== 'schedule' || (subject.requester.sessionId !== null && !allowsSessionRequester)) return signerUnavailable();
    const now = Date.now();
    const { actionId, scheduledFor } = occurrence;
    if (!isAfterBrokerRestore(issuedAt, settings.restoredAt) || now >= endsAt) return brokerUnavailable();
    if (now < startsAt || scheduledFor > now) return brokerFailure('not_due');
    if (scheduledFor >= endsAt || !isPrivateBrokerDueOccurrence({ schedule: subject.schedule, startsAt }, scheduledFor, now)) {
        return brokerFailure('scheduled_occurrence_mismatch');
    }
    const inputDigest = computeActionInputApprovalDigestV1(actionId, input);
    if (permission.actions.find(action => action.actionId === actionId)?.rule.inputDigest !== inputDigest) {
        return brokerFailure('scheduled_parts_mismatch');
    }
    const origin = row.target.occurrenceOperationId;
    const operationId = typeof origin === 'string' ? origin : scheduledOperationId(permission, scheduledFor, actionId, origin);
    const digest = computeCanonicalDomainSeparatedDigest('happier:broker:scheduled-job:v1', [
        occurrence.permission.permissionDigest, actionId, String(scheduledFor), inputDigest,
    ]);
    // A withdrawn permission can still name an already-consumed occurrence.
    const replay = { operationId, digest };
    if (row.withdrawn) return { ...withdrawn(), replay };
    const digests = permission.entries.map(pin => pin.entryDigest);
    const entries = computer ? await store.readEntries(digests).catch(() => undefined) : [];
    if (!entries || (computer && entries.length !== digests.length)) return brokerUnavailable();
    const manualOperationIds = subject.schedule.kind === 'once'
        ? await readScheduledManualOperationIds(store, row).catch(() => undefined)
        : [];
    if (!manualOperationIds) return brokerUnavailable();
    return {
        ok: true as const, operationId, digest, entries, digests,
        subject, requester: subject.requester, permissionResourceId: permissionResourceId(permission.permissionId),
        issuedAt, operandId: permission.permissionId,
        manualOperationIds,
    };
}
