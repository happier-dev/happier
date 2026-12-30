import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod/mini';

import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SEP3415_MCP_EVENTS_PLUGIN_ID_V1, SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { derivePrivateBrokerOccurrenceIdV1 } from '@happier-dev/protocol/deployments/privateBrokerOccurrenceIdV1';
import type { BrokerWebhookVerifierReferenceV1 } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import {
    createBrokerPressSigningInputV1, hasValidBrokerPressTime, isAfterBrokerRestore, verifyBrokerOwnerSignatureV1, sameBrokerOwnerV1, readBrokerOwnerV1,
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
    isBrokerEventPermissionV1, type BrokerDataViewDeliverySchedulePressJobV1, type BrokerEventPermissionV1, type BrokerPermissionRefV1, type BrokerStandingPermissionV1, type BrokerScheduledPermissionSubjectV1, type BrokerPermissionWithdrawalReceiptV1, type BrokerScheduledJobV1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { deriveBrokerScheduledJobOperationIdV1 } from '@happier-dev/protocol/broker/brokerScheduledJobOperationIdV1';
import { HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';

import { openPrivateBrokerDataViewDeliveryOperand } from './privateBrokerDataViewDelivery';
import { admitBrokerAccount } from './privateBrokerAccountStore';
import { openBrokerEntrySecret, readBrokerEntryWrappingKey, type BrokerEntryKeyring } from './privateBrokerEntrySecret';
import { readPinnedBrokerReceiptSeed, signBrokerReceipt } from './privateBrokerReceiptSigning';
import { readPrivateWebhookVerifierEntry } from './privateWebhookBroker';
import { isPrivateBrokerDueOccurrence } from './privateBrokerSchedule';
import type { connectPrivateBrokerStore } from './privateBrokerStore';
import { brokerFailure, brokerUnavailable } from './runPrivateBrokerOperation';

type ScheduleOccurrenceIdentity = Readonly<{ permissionId: string; triggerRevision: number }>;

type Store = Awaited<ReturnType<typeof connectPrivateBrokerStore>>;
type PermissionRow = Readonly<{
    revision: number;
    scope: { homeId: string; accountId: string; brokerId: string };
    target: {
        permission: BrokerStandingPermissionV1;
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
const eventDelegate = z.extend(delegate, { target: StrictJsonValueSchema });

function scheduledOperationId(
    permission: Extract<BrokerStandingPermissionV1, { endsAt: number }>, scheduledFor: number,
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
    if (isBrokerEventPermissionV1(permission) || !('endsAt' in permission) || permission.subject.schedule.kind !== 'once' || permission.actions[0]?.actionId !== press.actionId
        || permission.subject.requester.sessionId !== press.requester.sessionId
        || !press.entries.every(entry => permission.entries.some(pin => pin.entryDigest === entry.entryDigest))) return undefined;
    return permissionResourceId(ref.permissionId);
}

/** Admit the separate empty-entry data-view look against its named Analytics permission. */
export async function admitPrivateBrokerDataViewDeliverySchedulePress(
    store: Store, job: BrokerDataViewDeliverySchedulePressJobV1, settings: BrokerPressTimeSettings,
) {
    const { press: { request, signature }, input } = job;
    const ref = request.schedulePermission;
    const row = await readPermission(store, ref.permissionId);
    if (!matchesPermission(row, ref, { ...request, ownerAccountId: request.requester.accountId })) return signerUnavailable();
    const { permission } = row.target;
    if (isBrokerEventPermissionV1(permission) || !('endsAt' in permission)) return signerUnavailable();
    const { subject, startsAt, endsAt, issuedAt, privateAnalytics } = permission;
    const [action] = permission.actions;
    if (subject.kind !== 'schedule' || !privateAnalytics || permission.entries.length !== 0 || permission.actions.length !== 1
        || action?.actionId !== HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1 || action.rule.kind !== 'exact'
        || row.signing_public_key !== privateAnalytics.signingPublicKey) {
        return signerUnavailable();
    }
    const signingInput = createBrokerPressSigningInputV1(request);
    if (!await verifyBrokerOwnerSignatureV1(privateAnalytics.signingPublicKey, signature, signingInput)) return signerUnavailable();
    if (row.withdrawn) return withdrawn();
    const now = Date.now();
    if (now < startsAt || now >= endsAt || !isAfterBrokerRestore(issuedAt, settings.restoredAt)
        || !hasValidBrokerPressTime(request, now, settings)
        || computeActionInputApprovalDigestV1(request.actionId, input) !== request.inputDigest
        || action.rule.inputDigest !== request.inputDigest) {
        return brokerUnavailable();
    }
    // A re-signed retry can refresh the proof of the same admitted request.
    const { issuedAt: _issuedAt, expiresAt: _expiresAt, ...scope } = request;
    const digest = computeCanonicalDomainSeparatedDigest('happier:broker:data-view-press-scope:v1', [
        createCanonicalJsonSigningInput(scope),
    ]);
    return {
        ok: true as const, digest, operationId: request.operationId, requester: request.requester, subject,
        permissionResourceId: permissionResourceId(permission.permissionId), permissionRevision: row.revision,
        operandId: permission.permissionId, scheduledFor: now,
    };
}

async function readPermission(store: Store, permissionId: string): Promise<PermissionRow | undefined> {
    const { rows } = await store.pool.query<PermissionRow>(`
        SELECT revision, scope, target, signing_public_key, envelope, withdrawn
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

async function openPermissionDelegate<T extends z.ZodMiniType>(
    permission: BrokerStandingPermissionV1, envelope: BrokerSealedSecretV1 | null, keyring: BrokerEntryKeyring, schema: T,
) {
    if (!envelope || computeBrokerPermissionDelegateDigestV1(envelope) !== permission.sealedDelegateDigest) return null;
    const key = readBrokerEntryWrappingKey(keyring, envelope.keyId);
    if (!key) return null;
    const { sealedDelegateDigest: _digest, ...header } = permission;
    return openBrokerEntrySecret(key, createBrokerPermissionDelegateContextV1(header, envelope.keyId), envelope, schema);
}

async function openReceiptSeed(permission: BrokerStandingPermissionV1, envelope: BrokerSealedSecretV1 | null, keyring: BrokerEntryKeyring) {
    const opened = await openPermissionDelegate(permission, envelope, keyring, isBrokerEventPermissionV1(permission) ? eventDelegate : delegate);
    return opened ? readPinnedBrokerReceiptSeed(opened.receiptSeed, permission.receiptPublicKey) : null;
}

function readVerifierReference(permission: BrokerEventPermissionV1): BrokerWebhookVerifierReferenceV1 {
    const { v, brokerId, homeId, ownerAccountId: accountId, subject: { endpoint, verifierEntryDigest } } = permission;
    return { v, brokerId, homeId, accountId, endpoint, verifierEntryDigest };
}

function supportsWorkflowEvent(permission: BrokerEventPermissionV1, target: unknown): boolean {
    const { actions: [{ actionId }], subject: { trigger, requester }, ownerAccountId } = permission;
    return actionId === WORKFLOW_RUN_START_ACTION_ID_V1 && !!trigger
        && requester.accountId === ownerAccountId && requester.sessionId === null
        && createCanonicalJsonSigningInput(trigger) === createCanonicalJsonSigningInput(target);
}

async function openEventTarget(permission: BrokerEventPermissionV1, envelope: BrokerSealedSecretV1 | null, keyring: BrokerEntryKeyring) {
    const opened = await openPermissionDelegate(permission, envelope, keyring, eventDelegate);
    const [{ actionId, rule }] = permission.actions;
    if (!opened || computeActionInputApprovalDigestV1(actionId, opened.target) !== rule.targetDigest) return null;
    return opened;
}

export function registerPrivateBrokerPermissionRoutes(app: FastifyInstance, store: Store, settings: BrokerPressTimeSettings & Readonly<{
    brokerId: string;
    authenticatedHome: (request: FastifyRequest) => string | undefined;
    supportsAction: (actionId: BrokerPressV1['actionId'], kind: BrokerScheduledPermissionSubjectV1['schedule']['kind']) => boolean | Promise<boolean>;
    supportsScopedAction: (actionId: BrokerPressV1['actionId']) => Promise<boolean>;
    supportsEvent?: (permission: BrokerEventPermissionV1, projected: unknown) => boolean;
    analyticsHomeId?: string;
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
        const { permission, signature, sealedDelegate, privateAnalyticsInput } = parsed.data;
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

        const scheduled = !isBrokerEventPermissionV1(permission) && 'endsAt' in permission ? permission : undefined;
        const now = Date.now();
        if (!hasValidBrokerPressTime({ issuedAt, expiresAt: issuedAt + settings.proofLifetimeMs }, now, settings)
            || (subject.kind !== 'person' && subject.requester.accountId !== accountId)
            || ('endsAt' in permission && permission.endsAt !== undefined && permission.endsAt <= now)
            || (scheduled && (
                (scheduled.subject.schedule.kind === 'once'
                    && (scheduled.subject.schedule.scheduledAt < scheduled.startsAt || scheduled.subject.schedule.scheduledAt >= scheduled.endsAt))
                || scheduled.actions.length !== 1
                || !await settings.supportsAction(scheduled.actions[0]!.actionId, scheduled.subject.schedule.kind)
            ))) {
            return reply.code(403).send(brokerUnavailable());
        }
        const digests = entries.map(pin => pin.entryDigest);
        const pins = digests.length ? await store.readEntries(digests) : [];
        const computer = scheduled?.computer;
        const scheduledActionId = scheduled?.actions[0]?.actionId;
        if (Boolean(computer) !== (scheduledActionId === MANAGED_ACQUIRE_ACTION_ID_V1)) return reply.code(403).send(brokerUnavailable());
        const analytics = scheduled?.privateAnalytics;
        const ownerKey = computer?.renterSigningPublicKey ?? pins[0]?.scope.ownerSigningPublicKey ?? analytics?.signingPublicKey;
        if (!ownerKey || pins.length !== digests.length
            || !pins.every(({ scope }) => scope.homeId === homeId && scope.brokerId === brokerId
                && (computer || (sameBrokerOwnerV1(readBrokerOwnerV1(scope), { kind: 'account', accountId }) && scope.ownerSigningPublicKey === ownerKey)))
            || !await verifyBrokerOwnerSignatureV1(ownerKey, signature, signingBytes)) {
            return reply.code(403).send(signerUnavailable());
        }
        if (pins.some(pin => pin.withdrawn)) return reply.code(403).send(withdrawn());
        if (scheduled && analytics && privateAnalyticsInput) {
            const { actionId, rule } = scheduled.actions[0]!;
            if (computeActionInputApprovalDigestV1(actionId, { sealedOperand: privateAnalyticsInput }) !== rule.inputDigest) {
                return reply.code(403).send(brokerUnavailable());
            }
            const operand = await openPrivateBrokerDataViewDeliveryOperand(settings, { homeId, permissionId }, privateAnalyticsInput);
            if (operand?.source.kind !== 'analytics_view' || operand.delivery.kind !== 'alert' || operand.telegram
                || operand.source.projectId !== analytics.projectId || operand.source.environmentId !== analytics.environmentId
                || operand.source.definition.input.serverId !== homeId
                || operand.source.definition.input.environmentId !== analytics.environmentId) {
                return reply.code(403).send(brokerUnavailable());
            }
        }
        let receiptSeed;
        if (isBrokerEventPermissionV1(permission)) {
            const credential = await readPrivateWebhookVerifierEntry(store, readVerifierReference(permission));
            const opened = await openEventTarget(permission, sealedDelegate, settings);
            const ref = credential?.row.scope.ref;
            const sep3415 = ref && 'service' in ref && ref.service.pluginId === SEP3415_MCP_EVENTS_PLUGIN_ID_V1
                && ref.service.localId === SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1;
            if (!opened || !(sep3415 ? supportsWorkflowEvent(permission, opened.target)
                : credential?.verifier.projectEvent && settings.supportsEvent?.(permission, opened.target))) {
                return reply.code(403).send(brokerUnavailable());
            }
            receiptSeed = await readPinnedBrokerReceiptSeed(opened.receiptSeed, permission.receiptPublicKey);
        } else {
            receiptSeed = await openReceiptSeed(permission, sealedDelegate, settings);
        }
        if (!receiptSeed) return reply.code(403).send(brokerUnavailable());
        receiptSeed.fill(0);

        const scope = { homeId, accountId, brokerId };
        const stagedReplacement = 'withdrawsPredecessor' in permission && permission.withdrawsPredecessor ? permission : undefined;
        let occurrenceOperationId: PermissionRow['target']['occurrenceOperationId'];
        if (stagedReplacement && replaces) {
            const { actionId } = stagedReplacement.actions[0]!;
            const schedule = stagedReplacement.subject;
            const predecessor = await readPermission(store, replaces.permissionId);
            if (!matchesPermission(predecessor, replaces, permission)) return reply.code(403).send(brokerUnavailable());
            const prior = predecessor.target.permission;
            if (isBrokerEventPermissionV1(prior) || !('endsAt' in prior)) return reply.code(403).send(brokerUnavailable());
            const previous = prior.subject;
            if (prior.actions[0]?.actionId !== actionId
                || (previous.schedule.kind === 'once') !== (schedule.schedule.kind === 'once')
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
                SELECT resource_id, target FROM broker_credential_binding
                WHERE resource_id = $6 AND scope = $2::jsonb AND target->>'kind' = 'permission'
                  AND target->>'digest' = $7 AND target #>> '{permission,subject,kind}' = $8
                  AND ($8 <> 'person' OR resource_id IN (SELECT resource_id FROM person_permissions))
                  AND ($8 <> 'event' OR signing_public_key = $4)
            ), event_successor AS (
                SELECT successor.target FROM broker_credential_binding AS successor
                JOIN predecessor ON successor.target #>> '{permission,replaces,permissionId}' = predecessor.target #>> '{permission,permissionId}'
                WHERE $8 = 'event' AND successor.scope = $2::jsonb AND successor.signing_public_key = $4
                  AND successor.target->>'kind' = 'permission' AND successor.target #>> '{permission,subject,kind}' = 'event'
                  AND successor.target #>> '{permission,replaces,permissionDigest}' = $7
                LIMIT 1
            ), key_change AS (
                SELECT * FROM latest_person WHERE member_key <> $11
            ), enrolled AS (
                INSERT INTO broker_credential_binding (resource_id, revision, scope, target, signing_public_key, envelope)
                SELECT $1, COALESCE((SELECT revision + 1 FROM latest_person), 1), $2::jsonb, $3::jsonb, $4, $5::jsonb
                WHERE ($6::text IS NULL OR EXISTS (SELECT 1 FROM predecessor))
                  AND NOT EXISTS (SELECT 1 FROM key_change WHERE resource_id NOT IN (SELECT resource_id FROM predecessor))
                  AND NOT EXISTS (SELECT 1 FROM event_successor)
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
            ) FROM (SELECT target FROM key_change UNION ALL SELECT target FROM event_successor) AS refusal
            WHERE NOT EXISTS (SELECT 1 FROM enrolled)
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

/** Paid Start and Wake consume an already enrolled B7 grant for the exact signed offer and renter. */
export async function admitPrivateBrokerRentalPerson(
    database: Pool | PoolClient, settings: BrokerPressTimeSettings,
    { homeId, brokerId, ownerAccountId, teamId, accountId, signingPublicKey, entryDigest }: Readonly<{
        homeId: string; brokerId: string; ownerAccountId: string; teamId: string;
        accountId: string; signingPublicKey: string; entryDigest: string;
    }>,
) {
    const { rows } = await database.query<{ resource_id: string; withdrawn: boolean; issued_at: string }>(`
        SELECT resource_id, withdrawn, target #>> '{permission,issuedAt}' AS issued_at
        FROM broker_credential_binding
        WHERE scope = $1::jsonb AND target->>'kind' = 'permission'
          AND target->'permission' @> $2::jsonb
          AND (target #>> '{permission,startsAt}')::bigint <= $3
        ORDER BY withdrawn, (target #>> '{permission,issuedAt}')::bigint DESC, resource_id
        LIMIT 1 FOR UPDATE
    `, [{ homeId, brokerId, accountId: ownerAccountId }, {
        computerStart: true, subject: { kind: 'person', teamId, accountId, signingPublicKey },
        entries: [{ entryDigest }],
    }, Date.now()]);
    const grant = rows[0];
    if (!grant) return signerUnavailable();
    if (grant.withdrawn) return withdrawn();
    if (!isAfterBrokerRestore(Number(grant.issued_at), settings.restoredAt)) return brokerUnavailable();
    return { ok: true as const, permissionResourceId: grant.resource_id };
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
    if (subject.kind !== 'person' || ('computerStart' in permission && permission.computerStart === true)
        || subject.teamId !== job.teamId || subject.resourceId !== job.resourceId || subject.accountId !== request.requester.accountId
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
    if (isBrokerEventPermissionV1(permission) || !('endsAt' in permission) || !permission.withdrawsPredecessor || !permission.replaces) return [...new Set(ownOperationIds)];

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
    if (isBrokerEventPermissionV1(permission) || !('endsAt' in permission)) return signerUnavailable();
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
        issuedAt, operandId: permission.permissionId, permissionRevision: row.revision,
        manualOperationIds,
        // A replacement may reuse an occurrence receipt. Its reading belongs to the grant that holds the key.
        readGrantOperationId: () => origin === undefined ? operationId : scheduledOperationId(permission, scheduledFor, actionId),
    };
}

export async function admitPrivateBrokerWebhookEvent(
    store: Store, reference: BrokerWebhookVerifierReferenceV1, ref: BrokerPermissionRefV1,
    evidence: Readonly<{ occurrenceId: string; signedAt?: number }>,
    event: Readonly<{ kind: string; facts: Readonly<Record<string, unknown>> }>,
    now: number, settings: BrokerEntryKeyring & Pick<BrokerPressTimeSettings, 'restoredAt'>,
) {
    const row = await readPermission(store, ref.permissionId);
    if (!matchesPermission(row, ref, { ...reference, ownerAccountId: reference.accountId }) || row.withdrawn) return;
    const { permission } = row.target;
    if (!isBrokerEventPermissionV1(permission)) return;
    const pinned = readVerifierReference(permission);
    if (pinned.endpoint.routeId !== reference.endpoint.routeId || pinned.endpoint.endpointId !== reference.endpoint.endpointId) return;
    const entries = await store.readEntries([pinned.verifierEntryDigest, reference.verifierEntryDigest]);
    if (entries.length === 0 || entries.some(entry => entry.withdrawn || entry.entry_digest !== entries[0]!.entry_digest)
        || (pinned.verifierEntryDigest !== reference.verifierEntryDigest && entries.length !== 2)) return;
    const { issuedAt, startsAt, endsAt, subject, actions: [{ actionId }] } = permission;
    if (!isAfterBrokerRestore(issuedAt, settings.restoredAt) || now < startsAt || (endsAt !== undefined && now >= endsAt)
        || (evidence.signedAt !== undefined && evidence.signedAt < issuedAt)
        || !subject.events.includes(event.kind)
        || Object.entries(subject.filter).some(([key, value]) => !Object.hasOwn(event.facts, key)
            || createCanonicalJsonSigningInput(event.facts[key]) !== createCanonicalJsonSigningInput(value))) return;
    const opened = await openEventTarget(permission, row.envelope, settings);
    if (!opened) return;
    const source = createCanonicalJsonSigningInput([permission.permissionId, subject.trigger ?? null, evidence.occurrenceId]);
    const operationId = derivePrivateBrokerOccurrenceIdV1('happier:broker:webhook-event:v1', permission.homeId,
        permission.ownerAccountId, source, 0);
    const digest = computeCanonicalDomainSeparatedDigest('happier:broker:webhook-event-body:v1', [
        ref.permissionDigest, actionId, evidence.occurrenceId,
    ]);
    return { permission, target: opened.target, operationId, digest,
        digests: permission.entries.map(entry => entry.entryDigest),
        permissionResourceId: permissionResourceId(permission.permissionId) };
}
