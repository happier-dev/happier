import { readHostedPushAutomaticRefusalV1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import type { BrokerWebhookFilterRejectedTriggerV1, BrokerWebhookTriggerOccurrenceV1 } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod/mini';

import { HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1, readBrokerSavedSecretConsentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { APPROVAL_REQUEST_CREATE_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { buildSep3415EventDedupeKeyV1, SEP3415_MCP_EVENTS_PLUGIN_ID_V1, SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { BrokerHomeComputeTermsV1Schema } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import {
    AutomationEventTriggerDefinitionStoredPayloadV1Schema,
    evaluateAutomationEventFilterResultV1, isAutomationEventObservationFreshV1,
} from '@happier-dev/protocol/automations/event';
import { AutomationOverlapPolicyV1Schema } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { buildAutomationPluginEventOccurrenceEvidenceV1, deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationRunPluginEventTriggerEvidenceV1Schema } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import type { BrokerMachineRepairRestartV1 } from '@happier-dev/protocol/broker/brokerMachineRepairV1';
import { brokerRentalOperandContext, BrokerRentalStartV1Schema } from '@happier-dev/protocol/broker/brokerRentalStartV1';
import type { McpEventEnvelopeV1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { derivePrivateBrokerOccurrenceIdV1 } from '@happier-dev/protocol/deployments/privateBrokerOccurrenceIdV1';
import type { BrokerWebhookVerifierReferenceV1 } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import {
    createBrokerPressSigningInputV1, hasValidBrokerPressTime, isAfterBrokerRestore, verifyBrokerOwnerSignatureV1, sameBrokerOwnerV1, readBrokerOwnerV1, HOME_BROKER_JOBS_PATH_V1,
    createBrokerApiKeyPressSigningInputV1, BrokerApiKeyPressDetailsV1Schema, type SignedBrokerApiKeyPressV1,
    type BrokerPressTimeSettings, type BrokerPressV1, type BrokerSealedSecretV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import {
    BROKER_PERMISSIONS_PATH_V1, BROKER_PERMISSION_UNCONFIRMED_V1, BROKER_WITHDRAW_PERMISSION_PATH_V1,
    createBrokerRentalEventSigningInputV1, deriveBrokerRentalEventIdsV1,
    type BrokerRentalEventJobV1, type BrokerRentalEventProofV1,
    BrokerPersonPermissionBatchV1Schema, BrokerPersonPermissionEnrollmentV1Schema,
    BrokerPermissionAdmissionV1Schema, SignedBrokerPermissionWithdrawalV1Schema, type BrokerScopedPermissionV1,
    BrokerPermissionEndRequestV1Schema,
    BrokerPersonJobInputV1Schema, createBrokerPersonInputContextV1, createBrokerPersonPressSigningInputV1,
    type BrokerPersonJobV1,
    computeBrokerPermissionDelegateDigestV1, computeBrokerPermissionDigestV1,
    createBrokerPermissionDelegateContextV1, createBrokerPermissionSigningInputV1,
    createBrokerPermissionWithdrawalReceiptSigningInputV1, createBrokerPermissionWithdrawalSigningInputV1,
    isBrokerEventPermissionV1, isBrokerMachinePermissionV1, isBrokerRepairPermissionV1, type BrokerDataViewDeliverySchedulePressJobV1, type BrokerPermissionEnrollmentV1, type BrokerEventPermissionV1, type BrokerPermissionRefV1, type BrokerStandingPermissionV1, type BrokerScheduledPermissionSubjectV1, type BrokerPermissionWithdrawalReceiptV1, type BrokerScheduledJobV1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { readBrokerMachineRepairBinding, rememberBrokerMachineRepairTarget } from './privateBrokerMachineRepairStore';
import type { BrokerMachineCredentialJobV1 } from '@happier-dev/protocol/broker/brokerMachineCredentialV1';
import { readMachineInstallationBindingPayloadV1, verifyMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { deriveBrokerScheduledJobOperationIdV1 } from '@happier-dev/protocol/broker/brokerScheduledJobOperationIdV1';
import { HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';

import { createPublisherBodyHash, isPluginInstallationPublisherProofFresh, parseEncodedPluginInstallationPublisherProof, verifyPluginInstallationPublisherSignature } from '@/app/plugins/installations/publisherProofSignature';
import { openPrivateBrokerDataViewDeliveryOperand } from './privateBrokerDataViewDelivery';
import { admitBrokerAccount } from './privateBrokerAccountStore';
import { openBrokerEntrySecret, readBrokerEntryWrappingKey, sealBrokerEntrySecret, type BrokerEntryKeyring } from './privateBrokerEntrySecret';
import { deriveBrokerRentalEventId } from './brokerRentalEventId';
import { readPinnedBrokerReceiptSeed, signBrokerReceipt } from './privateBrokerReceiptSigning';
import { readPrivateWebhookVerifierEntry, readSharedGitHubWebhookVerifierEntry } from './privateWebhookBroker';
import { isPrivateBrokerDueOccurrence } from './privateBrokerSchedule';
import { BROKER_TEAM_COMPUTE_PERMISSIONS_PATH, BrokerTeamComputePermissionRequestV1Schema } from './privateBrokerTeamStartPermissionWire';
import type { BrokerPinnedEntryRow, connectPrivateBrokerStore } from './privateBrokerStore';
import { brokerFailure, brokerUnavailable } from './runPrivateBrokerOperation';
import { readScheduledRentalCredentialBinding } from './privateBrokerScheduledRental';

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
        /** Left out when the owner's signing key changed. `withdrawn` holds it back; only a confirmation clears both. */
        signerChange?: true;
    };
    signing_public_key: string;
    envelope: BrokerSealedSecretV1 | null;
    withdrawn: boolean;
}>;

const signerUnavailable = () => brokerFailure('broker_signer_unavailable');
const withdrawn = () => brokerFailure('broker_credential_withdrawn');
const unconfirmed = () => brokerFailure(BROKER_PERMISSION_UNCONFIRMED_V1);
/** Why a permission with `withdrawn` set does not work. */
const heldBack = ({ target }: { target: Pick<PermissionRow['target'], 'signerChange'> }) => target.signerChange ? unconfirmed() : withdrawn();
/** A real withdrawal or replacement takes the mark away, so no later confirmation opens the permission again. */
const endPermission = (binding = '') => `withdrawn = true, target = ${binding}target - 'signerChange'`;
const canStillEnd = (binding = '') => `(NOT ${binding}withdrawn OR ${binding}target ? 'signerChange')`;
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
export async function admitPrivateBrokerSchedulePress(store: Store, press: BrokerPressV1) {
    const ref = press.schedulePermission;
    if (!ref) return undefined;
    const row = await readPermission(store, ref.permissionId);
    if (!matchesPermission(row, ref, { ...press, ownerAccountId: press.requester.accountId })) return undefined;
    const { permission } = row.target;
    if (isBrokerEventPermissionV1(permission) || !('endsAt' in permission) || permission.subject.schedule.kind !== 'once' || permission.actions[0]?.actionId !== press.actionId
        || permission.subject.requester.sessionId !== press.requester.sessionId
        || !press.entries.every(entry => permission.entries.some(pin => pin.entryDigest === entry.entryDigest))) return undefined;
    const manualOperationIds = await readScheduledManualOperationIds(store, row).catch(() => undefined);
    if (!manualOperationIds) return undefined;
    return { resourceId: permissionResourceId(ref.permissionId), manualOperationIds };
}

/** Admit the separate empty-entry data-view look against its named Analytics permission. */
export async function admitPrivateBrokerDataViewDeliverySchedulePress(
    store: Store, job: BrokerDataViewDeliverySchedulePressJobV1, settings: BrokerPressTimeSettings,
) {
    const { press: { request, signature }, input } = job;
    const ref = request.schedulePermission;
    const row = await readPermission(store, ref.permissionId);
    if (!matchesPermission(row, ref, { ...request, ownerAccountId: request.requester.accountId })) return signerUnavailable();
    if (row.target.signerChange) return unconfirmed();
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

async function readPermissions(database: Pool | PoolClient, ids: readonly string[]) {
    const { rows } = await database.query<PermissionRow & { resource_id: string }>(`
        SELECT resource_id, revision, scope, target, signing_public_key, envelope, withdrawn
        FROM broker_credential_binding WHERE resource_id = ANY($1::text[]) AND target->>'kind' = 'permission'
    `, [ids.map(permissionResourceId)]);
    return rows;
}

async function readPermission(store: Store, permissionId: string): Promise<PermissionRow | undefined> {
    return (await readPermissions(store.pool, [permissionId]))[0];
}

function matchesPermission(row: PermissionRow | undefined, ref: BrokerPermissionRefV1,
    { homeId, brokerId, ownerAccountId }: { homeId: string; brokerId: string; ownerAccountId: string },
): row is PermissionRow {
    return row !== undefined && row.target.digest === ref.permissionDigest
        && row.scope.homeId === homeId && row.scope.brokerId === brokerId && row.scope.accountId === ownerAccountId;
}

export async function recordPrivateBrokerRepairTarget(
    store: Store,
    press: Pick<BrokerMachineRepairRestartV1, 'brokerId' | 'homeId' | 'accountId' | 'machineId' | 'installationId' | 'target'>,
) {
    const { brokerId, homeId, accountId, machineId, installationId, target } = press;
    return admitBrokerAccount(store.pool, press, async client => {
        await rememberBrokerMachineRepairTarget(client, press);
        await client.query(`
            UPDATE broker_credential_binding SET ${endPermission()}
            WHERE scope = $1::jsonb AND target->>'kind' = 'permission'
                AND target #>> '{permission,subject,kind}' = 'repair'
                AND target #>> '{permission,subject,machineId}' = $2 AND ${canStillEnd()}
                AND (target #>> '{permission,subject,installationId}' <> $3
                    OR target #> '{permission,subject,target}' <> $4::jsonb)
        `, [{ brokerId, homeId, accountId }, machineId, installationId, target]);
        return true;
    });
}

export async function admitPrivateBrokerRepairJob(
    store: Store,
    settings: BrokerPressTimeSettings,
    occurrence: BrokerScheduledJobV1['occurrence'],
    target: { machineId: string; installationId: string },
) {
    const ref = occurrence.permission;
    const row = await readPermission(store, ref.permissionId);
    if (!matchesPermission(row, ref, occurrence)) return signerUnavailable();
    if (row.withdrawn) return heldBack(row);
    const { permission } = row.target;
    if (!isBrokerRepairPermissionV1(permission) || permission.subject.actionId !== occurrence.actionId
        || permission.subject.machineId !== target.machineId || permission.subject.installationId !== target.installationId
        || permission.startsAt > Date.now() || !isAfterBrokerRestore(permission.issuedAt, settings.restoredAt)) return brokerUnavailable();
    const binding = await readBrokerMachineRepairBinding(store.pool,
        { homeId: permission.homeId, accountId: permission.ownerAccountId, machineId: target.machineId });
    if (binding?.signing_public_key !== row.signing_public_key
        || !sameMachineRepairTarget(binding.target.repair, permission.subject)) return brokerFailure('target_mismatch');
    return { ok: true as const, permission, permissionResourceId: permissionResourceId(ref.permissionId), revision: row.revision };
}

function sameMachineRepairTarget(
    current: { installationId: string; target: import('@happier-dev/protocol/broker/brokerMachineRepairV1').BrokerMachineRepairTargetV1 } | undefined,
    proposed: { installationId: string; target: import('@happier-dev/protocol/broker/brokerMachineRepairV1').BrokerMachineRepairTargetV1 },
) {
    return current !== undefined && current.installationId === proposed.installationId
        && current.target.address === proposed.target.address && current.target.port === proposed.target.port
        && current.target.hostKey === proposed.target.hostKey && current.target.fingerprint === proposed.target.fingerprint
        && current.target.publicKey === proposed.target.publicKey;
}

export async function admitPrivateBrokerMachinePermission(
    store: Store,
    { delivery, publisher }: BrokerMachineCredentialJobV1,
    settings: Pick<BrokerPressTimeSettings, 'restoredAt'> & BrokerEntryKeyring,
) {
    const { proof } = parseEncodedPluginInstallationPublisherProof(publisher) ?? {};
    const now = Date.now();
    if (!proof || proof.method !== 'POST' || proof.path !== HOME_BROKER_JOBS_PATH_V1
        || !isPluginInstallationPublisherProofFresh(proof, now)
        || proof.bodySha256Base64Url !== createPublisherBodyHash(delivery)) return null;

    const row = await readPermission(store, delivery.permission.permissionId);
    if (!matchesPermission(row, delivery.permission, { ...delivery, ownerAccountId: delivery.accountId })) return null;
    const { permission } = row.target;
    const { subject } = permission;
    if (permission.startsAt > now || !isAfterBrokerRestore(permission.issuedAt, settings.restoredAt)) return null;
    const forRun = 'run' in delivery;
    const schedule = 'computer' in permission && permission.computer ? permission : null;
    const rental = forRun && (schedule || isRentalEventPermission(permission))
        ? await readScheduledRentalCredentialBinding(store, delivery, now) : null;
    const binding = forRun ? rental?.binding
        : subject.kind === 'machine' && permission.entries[0]?.entryDigest === delivery.entryDigest ? subject.binding : null;
    if (!binding || proof.machineId !== binding.machineId || proof.installationId !== binding.installationId
        || !verifyPluginInstallationPublisherSignature(proof, Buffer.from(binding.installationMlDsa65Pk, 'base64url'))) return null;
    if (rental) {
        if (!rental.active || (schedule && now >= schedule.endsAt)) return brokerFailure('run_not_found');
        if (row.withdrawn) return heldBack(row);
    } else if (row.withdrawn) return row.target.signerChange ? unconfirmed() : null;
    return {
        ok: true as const, binding, placement: rental ? 'rented' as const : 'own' as const,
        permissionResourceId: permissionResourceId(delivery.permission.permissionId),
        requester: subject.kind === 'schedule' ? subject.requester : { accountId: delivery.accountId, sessionId: null },
        openDeliverySigningSeed: () => openReceiptSeed(permission, row.envelope, settings),
    };
}

/** Use the enrolled person key, including the existing withdrawal and replacement rules. */
export async function readPrivateBrokerValueRecipientKeys(store: Store, input: Readonly<{
    homeId: string; brokerId: string; ownerAccountId: string; teamId: string; resourceId: string;
    entryDigest: string; restoredAt?: number; ownerSigningPublicKey: string;
    recipients: readonly Readonly<{ accountId: string; permissionRef?: BrokerPermissionRefV1; signingPublicKey: string }>[];
}>): Promise<{ ok: true; keys: ReadonlyMap<string, string> }
    | ReturnType<typeof brokerUnavailable> | ReturnType<typeof heldBack> | ReturnType<typeof signerUnavailable>> {
    const accounts = input.recipients.map(({ accountId }) => accountId);
    if (new Set(accounts).size !== accounts.length) return brokerUnavailable();
    const directOnly = input.recipients.filter(({ permissionRef }) => !permissionRef);
    if (directOnly.length) {
        // Once this owner allowed a member's key in the Team, the value goes only to that key, whatever key the Home names.
        const history = groupPersonRows(await readPersonRows(store.pool, {
            homeId: input.homeId, brokerId: input.brokerId, accountId: input.ownerAccountId,
        }, input.teamId, directOnly.map(({ accountId }) => accountId)));
        for (const { accountId, signingPublicKey } of directOnly) {
            const latest = history.get(accountId)?.find(row => row.signing_public_key === input.ownerSigningPublicKey);
            if (latest && readPinnedRecipientKey(latest) !== signingPublicKey) return signerUnavailable();
        }
    }
    const ids = input.recipients.flatMap(({ permissionRef }) => permissionRef ? [permissionRef.permissionId] : []);
    const rows = new Map((await readPermissions(store.pool, ids)).map(row => [row.target.permission.permissionId, row]));
    const now = Date.now();
    const keys = new Map<string, string>();
    for (const { accountId, permissionRef } of input.recipients) {
        if (!permissionRef) continue;
        const row = rows.get(permissionRef.permissionId);
        if (!matchesPermission(row, permissionRef, input)) return brokerUnavailable();
        const { permission } = row.target;
        const { subject, entries, issuedAt, startsAt } = permission;
        if (('computerStart' in permission && permission.computerStart === true) || subject.kind !== 'person' || subject.accountId !== accountId || subject.teamId !== input.teamId
            || subject.resourceId !== input.resourceId || now < startsAt || !isAfterBrokerRestore(issuedAt, input.restoredAt)
            || entries.length !== 1 || entries[0]?.entryDigest !== input.entryDigest) return brokerUnavailable();
        if (row.withdrawn) return heldBack(row);
        keys.set(accountId, subject.signingPublicKey);
    }
    return { ok: true, keys };
}

/** What an owner's signing key still allows, or allowed until its last change. Ended, used and withdrawn permissions are not in it. */
export async function listStandingBrokerPermissions(
    client: PoolClient, scope: PermissionScope, signingPublicKey: string, settings: Pick<BrokerPressTimeSettings, 'restoredAt'>,
) {
    const { rows } = await client.query<PermissionRow & { resource_id: string }>(`
        SELECT resource_id, revision, scope, target, signing_public_key, envelope, withdrawn FROM broker_credential_binding
        WHERE scope = $1::jsonb AND target->>'kind' = 'permission' AND signing_public_key = $2
            AND envelope IS NOT NULL AND ${canStillEnd()}
        ORDER BY resource_id FOR UPDATE
    `, [scope, signingPublicKey]);
    const now = Date.now();
    const standing = rows.flatMap(({ resource_id: resourceId, target: { permission, digest, occurrenceOperationId: origin, signerChange } }) => {
        if (!isAfterBrokerRestore(permission.issuedAt, settings.restoredAt)
            || ('endsAt' in permission && permission.endsAt !== undefined && permission.endsAt <= now)) return [];
        const scheduled = !isBrokerEventPermissionV1(permission) && 'endsAt' in permission ? permission : undefined;
        const { schedule } = scheduled?.subject ?? {};
        const onceOperationId = !scheduled || schedule?.kind !== 'once' ? undefined
            : typeof origin === 'string' ? origin : scheduledOperationId(scheduled, schedule.scheduledAt, scheduled.actions[0]!.actionId, origin);
        return [{ resourceId, permission, permissionDigest: digest, paused: signerChange === true, onceOperationId,
            // These bodies, or the certificate inside, name the owner's former key.
            confirmable: !isBrokerMachinePermissionV1(permission) && !isRentalEventPermission(permission)
                && !scheduled?.computer && !scheduled?.privateAnalytics }];
    });
    const { rows: used } = await client.query<{ operation_id: string }>('SELECT operation_id FROM broker_operation WHERE operation_id = ANY($1::uuid[])',
        [standing.flatMap(({ onceOperationId }) => onceOperationId ?? [])]);
    const usedOperationIds = new Set(used.map(row => row.operation_id));
    return standing.filter(({ onceOperationId }) => !onceOperationId || !usedOperationIds.has(onceOperationId));
}

/** The mark and `withdrawn` change together, so every existing check of `withdrawn` holds a paused permission back. */
export async function setBrokerPermissionsPaused(client: PoolClient, resourceIds: readonly string[], paused: boolean): Promise<void> {
    await client.query(`UPDATE broker_credential_binding SET withdrawn = $2,
        target = CASE WHEN $2 THEN target || '{"signerChange":true}' ELSE target - 'signerChange' END
        WHERE resource_id = ANY($1::text[])`, [resourceIds, paused]);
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

const { eventRef, sourceSelectorId, sourceInstanceId, sourceContractVersion } = AutomationRunPluginEventTriggerEvidenceV1Schema.shape;
const { filter, maximumObservationAgeMs, defaultApprovalProfileId } = AutomationEventTriggerDefinitionStoredPayloadV1Schema.shape;
const rentalEventTarget = z.strictObject({
    input: BrokerRentalStartV1Schema,
    source: z.strictObject({ eventRef, sourceSelectorId, sourceInstanceId, sourceContractVersion }),
    sourceIdentity: z.string().check(z.minLength(1)),
    filter, maximumObservationAgeMs, defaultApprovalProfileId,
    overlapPolicy: AutomationOverlapPolicyV1Schema,
});

/** An event that starts a rented computer itself, instead of handing the Home a Workflow start. */
function isRentalEventPermission(permission: BrokerStandingPermissionV1): permission is BrokerEventPermissionV1 {
    return isBrokerEventPermissionV1(permission) && permission.actions[0].actionId === MANAGED_ACQUIRE_ACTION_ID_V1;
}

function readRentalEventTarget(permission: BrokerEventPermissionV1, value: unknown) {
    const { subject: { trigger, requester, verifierEntryDigest }, ownerAccountId, entries } = permission;
    const parsed = rentalEventTarget.safeParse(value);
    if (!parsed.success) {
        return parsed.error.issues.some(issue => issue.path[0] === 'overlapPolicy') ? 'automation_rearm_required' as const : null;
    }
    const target = parsed.data;
    if (!trigger?.automationTemplateVersion || target.input.retention.kind !== 'scheduled-run'
        || requester.accountId !== ownerAccountId || requester.sessionId !== null) return null;
    const signed = entries.map(pin => pin.entryDigest).sort();
    const needed = [verifierEntryDigest, ...target.input.entries.map(pin => pin.entryDigest)].sort();
    return createCanonicalJsonSigningInput(signed) === createCanonicalJsonSigningInput(needed) ? target : null;
}

async function openEventTarget(permission: BrokerEventPermissionV1, envelope: BrokerSealedSecretV1 | null, keyring: BrokerEntryKeyring) {
    const opened = await openPermissionDelegate(permission, envelope, keyring, eventDelegate);
    const [{ actionId, rule }] = permission.actions;
    if (!opened || computeActionInputApprovalDigestV1(actionId, opened.target) !== rule.targetDigest) return null;
    return opened;
}

type PersonEnrollment = z.output<typeof BrokerPersonPermissionEnrollmentV1Schema>;
type PersonPermission = PersonEnrollment['permission'];
type PersonRow = Omit<PermissionRow, 'target'> & Readonly<{
    revision: string;
    target: {
        permission: PersonPermission; digest: string; signerChange?: true;
        /** The member's own signed key change moves the pin. The signed permission keeps naming the former key. */
        recipientSigningPublicKey?: string;
    };
}>;
type PersonEnrollmentFailure = ReturnType<typeof signerUnavailable | typeof brokerUnavailable | typeof heldBack>
    & { details?: { previousPermission: BrokerPermissionRefV1 } };
type PersonEnrollmentResult =
    | { status: 200 | 201; body: { ok: true; permissionId: string; permissionDigest: string } }
    | { status: 403; body: PersonEnrollmentFailure };
type PermissionScope = PermissionRow['scope'];

function samePersonScope(permission: PersonPermission, scope: PermissionScope, teamId: string) {
    return permission.homeId === scope.homeId && permission.brokerId === scope.brokerId
        && permission.ownerAccountId === scope.accountId && permission.subject.teamId === teamId;
}

async function readPersonRows(client: Pick<PoolClient, 'query'>, scope: PermissionScope, teamId: string,
    accountIds: string[], permissionIds: string[] = []) {
    const { rows } = await client.query<PersonRow>(`
        SELECT revision, scope, target, signing_public_key, envelope, withdrawn
        FROM broker_credential_binding WHERE target->>'kind' = 'permission'
            AND target #>> '{permission,subject,kind}' = 'person' AND scope = $1::jsonb
            AND target #>> '{permission,subject,teamId}' = $2
            AND (target #>> '{permission,subject,accountId}' = ANY($3::text[]) OR resource_id = ANY($4::text[]))
        ORDER BY revision DESC, (target #>> '{permission,issuedAt}')::bigint DESC, resource_id DESC
    `, [scope, teamId, accountIds, permissionIds]);
    return rows;
}

const readPinnedRecipientKey = ({ target }: PersonRow) => target.recipientSigningPublicKey ?? target.permission.subject.signingPublicKey;

function readPersonRef(row: PersonRow): BrokerPermissionRefV1 {
    return { permissionId: row.target.permission.permissionId, permissionDigest: row.target.digest };
}

function groupPersonRows(rows: PersonRow[]) {
    const byAccount = new Map<string, PersonRow[]>();
    for (const row of rows) {
        const accountId = row.target.permission.subject.accountId;
        const list = byAccount.get(accountId);
        if (list) list.push(row);
        else byAccount.set(accountId, [row]);
    }
    return byAccount;
}

/** One owner lock, one entry read, one grant read and one set write per batch. */
export async function enrollPrivateBrokerPersonPermissions(store: Store, settings: BrokerPressTimeSettings & BrokerEntryKeyring,
    items: readonly PersonEnrollment[], scope: PermissionScope, teamId: string,
    teamOffer?: Readonly<{ client: PoolClient; entry: BrokerPinnedEntryRow }>,
): Promise<PersonEnrollmentResult[] | null> {
    if (!items.length) return [];
    const accountIds = items.map(({ permission }) => permission.subject.accountId);
    const ids = items.map(({ permission }) => permissionResourceId(permission.permissionId));
    if (new Set(accountIds).size !== items.length || new Set(ids).size !== items.length
        || !items.every(({ permission }) => samePersonScope(permission, scope, teamId))) return null;

    const digests = [...new Set(items.flatMap(({ permission }) => permission.entries.map(pin => pin.entryDigest)))];
    const now = Date.now();
    const admit = async (client: PoolClient): Promise<PersonEnrollmentResult[]> => {
        // Under the Account lock, so a signer change can't come between the key that is checked and the one that is stored.
        const pins = teamOffer ? [teamOffer.entry] : await store.readEntries(digests, { client });
        const byDigest = new Map(pins.map(pin => [pin.pinned_digest, pin]));
        const rows = await readPersonRows(client, scope, teamId, accountIds, ids);
        const byAccount = groupPersonRows(rows);
        const existingById = new Map(rows.map(row => [row.target.permission.permissionId, row]));
        const decisions = await Promise.all(items.map(async (item) => {
            const { permission, signature, sealedDelegate } = item;
            const subject = permission.subject;
            const permissionDigest = computeBrokerPermissionDigestV1(permission);
            const ref = { permissionId: permission.permissionId, permissionDigest };
            const signing = createBrokerPermissionSigningInputV1(permission);
            const reject = (body: PersonEnrollmentFailure = signerUnavailable()) => ({ status: 403, body } as const);
            const existing = existingById.get(permission.permissionId);
            if (existing) {
                if (!matchesPermission(existing, ref, permission)
                    || computeBrokerPermissionDelegateDigestV1(sealedDelegate) !== permission.sealedDelegateDigest
                    || !await verifyBrokerOwnerSignatureV1(existing.signing_public_key, signature, signing)) return reject();
                if (existing.target.signerChange) return reject(unconfirmed());
                return { status: 200, body: { ok: true, ...ref } } as const;
            }
            if (!hasValidBrokerPressTime({ issuedAt: permission.issuedAt, expiresAt: permission.issuedAt + settings.proofLifetimeMs },
                now, settings)) return reject(brokerUnavailable());
            const entries = permission.entries.map(pin => byDigest.get(pin.entryDigest));
            if (permission.computerStart === true && (entries.length !== 1 || !entries[0]
                || !teamComputePermissionsMatch([item], entries[0], teamId, subject.resourceId))) return reject();
            const savedRefs = entries.flatMap(entry => {
                const ref = entry?.scope.ref;
                return ref && 'savedSecret' in ref ? [ref] : [];
            });
            const savedRef = savedRefs[0];
            if (savedRef ? entries.length !== 1 || permission.computerStart
                || subject.savedSecret?.resourceId !== savedRef.savedSecret
                // The permission signs the current Saved Secret row and the exact entry digest.
                // Metadata updates may advance the row beyond the entry's issuance revision.
                || subject.savedSecret.resourceRevision < savedRef.revision
                || readBrokerSavedSecretConsentV1(savedRef).purpose !== HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1.purpose
                : subject.savedSecret !== undefined) {
                return reject(brokerUnavailable());
            }
            const ownerKey = entries[0]?.scope.ownerSigningPublicKey;
            if (!ownerKey || !entries.every(entry => entry && entry.scope.homeId === scope.homeId && entry.scope.brokerId === scope.brokerId
                && sameBrokerOwnerV1(readBrokerOwnerV1(entry.scope), { kind: 'account', accountId: scope.accountId })
                && entry.scope.ownerSigningPublicKey === ownerKey)
                || !await verifyBrokerOwnerSignatureV1(ownerKey, signature, signing)) return reject();
            if (entries.some(entry => entry?.withdrawn)) return reject(withdrawn());
            const seed = await openReceiptSeed(permission, sealedDelegate, settings);
            if (!seed) return reject(brokerUnavailable());
            seed.fill(0);

            const history = (byAccount.get(subject.accountId) ?? []).filter(row => row.signing_public_key === ownerKey);
            const latest = history[0];
            const predecessor = permission.replaces && history.find(row =>
                row.target.permission.permissionId === permission.replaces?.permissionId && row.target.digest === permission.replaces.permissionDigest);
            if (latest && readPinnedRecipientKey(latest) !== subject.signingPublicKey && latest !== predecessor) {
                return reject({ ...signerUnavailable(), details: { previousPermission: readPersonRef(latest) } });
            }
            if (latest && permission.replaces && !predecessor) return reject(brokerUnavailable());
            return {
                status: 201, body: { ok: true, ...ref },
                write: {
                    resource_id: permissionResourceId(permission.permissionId), revision: String(BigInt(latest?.revision ?? 0) + 1n),
                    target: { kind: 'permission', permission, digest: permissionDigest },
                    signing_public_key: ownerKey, envelope: sealedDelegate,
                    supersedes: history.filter(row => {
                        if (row === predecessor) return true;
                        const prior = row.target.permission;
                        if (prior.subject.resourceId !== subject.resourceId) return false;
                        return permission.computerStart !== true || prior.computerStart !== true
                            || prior.subject.signingPublicKey !== subject.signingPublicKey
                            || prior.entries.some(entry => permission.entries.some(pin => pin.entryDigest === entry.entryDigest));
                    })
                        .map(row => permissionResourceId(row.target.permission.permissionId)),
                },
            } as const;
        }));
        // A provider offer changes the exact entry and its permissions as one operation.
        if (teamOffer && decisions.some(decision => decision.status === 403)) return decisions.map(decision =>
            decision.status === 201 ? { status: decision.status, body: decision.body } : decision);
        const writes = decisions.flatMap(decision => decision.status === 201 ? [decision.write] : []);
        if (!writes.length) return decisions;
        const { rows: added } = await client.query<{ resource_id: string }>(`
            WITH submitted AS (
                SELECT * FROM jsonb_to_recordset($2::jsonb) AS person_grant(
                    resource_id text, revision bigint, target jsonb, signing_public_key text, envelope jsonb, supersedes text[])
            ), enrolled AS (
                INSERT INTO broker_credential_binding (resource_id, revision, scope, target, signing_public_key, envelope)
                SELECT resource_id, revision, $1::jsonb, target, signing_public_key, envelope FROM submitted
                ON CONFLICT (resource_id) DO NOTHING RETURNING resource_id
            ), replaced AS (
                UPDATE broker_credential_binding AS old SET ${endPermission('old.')}
                FROM enrolled JOIN submitted USING (resource_id)
                WHERE ${canStillEnd('old.')} AND old.resource_id = ANY(submitted.supersedes)
            ) SELECT resource_id FROM enrolled
        `, [scope, JSON.stringify(writes)]);
        const accepted = new Set(added.map(row => row.resource_id));
        return decisions.map<PersonEnrollmentResult>(decision => {
            if (decision.status !== 201) return decision;
            return accepted.has(decision.write.resource_id)
                ? { status: decision.status, body: decision.body } : { status: 403, body: signerUnavailable() };
        });
    };
    return teamOffer ? admit(teamOffer.client) : admitBrokerAccount(store.pool, scope, admit);
}

export class TeamComputeOfferRefusal extends Error {
    constructor(readonly refusal: PersonEnrollmentFailure) { super(refusal.errorCode); }
}

export function teamComputePermissionsMatch(items: readonly PersonEnrollment[], entry: BrokerPinnedEntryRow, teamId: string, providerId: string): boolean {
    const terms = BrokerHomeComputeTermsV1Schema.safeParse(entry.scope.settings.rental);
    return entry.entry_digest === entry.pinned_digest && entry.scope.entryId === providerId
        && entry.scope.settings.rentalTeamId === teamId && terms.success && terms.data.authority === 'team'
        && terms.data.provider.id === providerId && items.every(({ permission }) => permission.computerStart === true
            && permission.ownerAccountId === entry.scope.accountId && permission.subject.teamId === teamId
            && permission.subject.resourceId === providerId && permission.entries.length === 1
            && permission.entries[0]?.entryDigest === entry.entry_digest);
}

async function enrollMachinePermissions(
    store: Store,
    settings: BrokerEntryKeyring & Parameters<typeof hasValidBrokerPressTime>[2],
    requestScope: { homeId: string; brokerId: string; ownerAccountId: string },
    enrollments: readonly BrokerPermissionEnrollmentV1[],
) {
    const { homeId, brokerId, ownerAccountId: accountId } = requestScope;
    const scope = { homeId, brokerId, accountId };
    const now = Date.now();
    const requested = enrollments.map(enrollment => ({
        ...enrollment,
        ref: {
            permissionId: enrollment.permission.permissionId,
            permissionDigest: computeBrokerPermissionDigestV1(enrollment.permission),
        },
    }));
    const ids = requested.map(({ ref }) => ref.permissionId);
    const conflict = Symbol();
    try {
        return await admitBrokerAccount(store.pool, scope, async database => {
            const saved = new Map((await readPermissions(database, ids)).map(row => [row.resource_id, row]));
            const newDigests = new Set(requested.flatMap(({ permission, ref }) =>
                saved.has(permissionResourceId(ref.permissionId)) ? [] : permission.entries.map(entry => entry.entryDigest)));
            const pinned = new Map(newDigests.size
                ? (await store.readEntries([...newDigests], { client: database })).map(row => [row.pinned_digest, row]) : []);

            const candidates = await Promise.all(requested.map(async ({ permission, signature, sealedDelegate, ref }) => {
                if (!isBrokerMachinePermissionV1(permission) || permission.homeId !== homeId
                    || permission.brokerId !== brokerId || permission.ownerAccountId !== accountId) return { error: brokerUnavailable() };
                const existing = saved.get(permissionResourceId(ref.permissionId));
                const signingBytes = createBrokerPermissionSigningInputV1(permission);
                if (existing) {
                    if (!matchesPermission(existing, ref, permission)
                        || computeBrokerPermissionDelegateDigestV1(sealedDelegate) !== permission.sealedDelegateDigest
                        || !await verifyBrokerOwnerSignatureV1(existing.signing_public_key, signature, signingBytes)) {
                        return { error: signerUnavailable() };
                    }
                    if (existing.withdrawn) return { error: heldBack(existing) };
                    return {};
                }
                const issuedAt = permission.issuedAt;
                if (!hasValidBrokerPressTime({ issuedAt, expiresAt: issuedAt + settings.proofLifetimeMs }, now, settings)) {
                    return { error: brokerUnavailable() };
                }
                const pin = pinned.get(permission.entries[0]!.entryDigest);
                const ownerKey = pin?.scope.ownerSigningPublicKey;
                if (!pin || !ownerKey || pin.entry_digest !== pin.pinned_digest
                    || pin.scope.homeId !== homeId || pin.scope.brokerId !== brokerId
                    || !sameBrokerOwnerV1(readBrokerOwnerV1(pin.scope), { kind: 'account', accountId })
                    || !await verifyBrokerOwnerSignatureV1(ownerKey, signature, signingBytes)
                    || !await verifyMachineInstallationBindingV1({
                        binding: permission.subject.binding,
                        expected: readMachineInstallationBindingPayloadV1(permission.subject.binding),
                        accountMlDsa65Pk: ownerKey,
                    })) return { error: signerUnavailable() };
                if (pin.withdrawn) return { error: withdrawn() };
                const receiptSeed = await openReceiptSeed(permission, sealedDelegate, settings);
                if (!receiptSeed) return { error: brokerUnavailable() };
                receiptSeed.fill(0);
                return { binding: {
                    resource_id: permissionResourceId(ref.permissionId),
                    target: { kind: 'permission', permission, digest: ref.permissionDigest },
                    signing_public_key: ownerKey,
                    envelope: sealedDelegate,
                } };
            }));
            const refusal = candidates.find(({ error }) => error)?.error;
            if (refusal) return { error: refusal };
            const bindings = candidates.flatMap(({ binding }) => binding ? [binding] : []);
            if (bindings.length) {
                const inserted = await database.query(`
                    INSERT INTO broker_credential_binding (resource_id, revision, scope, target, signing_public_key, envelope)
                    SELECT resource_id, 1, $1::jsonb, target, signing_public_key, envelope
                    FROM jsonb_to_recordset($2::jsonb) AS binding(resource_id text, target jsonb, signing_public_key text, envelope jsonb)
                    ON CONFLICT (resource_id) DO NOTHING
                `, [scope, JSON.stringify(bindings)]);
                // A conflicting resource belonging to another Account can race this Account's admission.
                if (inserted.rowCount !== bindings.length) throw conflict;
            }
            return { permissions: requested.map(({ ref }) => ref), created: bindings.length > 0 };
        });
    } catch (error) {
        if (error === conflict) return { error: signerUnavailable() };
        throw error;
    }
}


export function registerPrivateBrokerPermissionRoutes(app: FastifyInstance, store: Store, settings: BrokerPressTimeSettings & Readonly<{
    brokerId: string;
    authenticatedHome: (request: FastifyRequest) => string | undefined;
    supportsAction: (actionId: BrokerPressV1['actionId'], kind: BrokerScheduledPermissionSubjectV1['schedule']['kind']) => boolean | Promise<boolean>;
    supportsScopedAction: (actionId: BrokerPressV1['actionId']) => Promise<boolean>;
    supportsEvent?: (permission: BrokerEventPermissionV1, projected: unknown,
        grant?: Awaited<ReturnType<typeof readPersonGrant>> & { ok: true }) => boolean;
    readRepositoryWebhookProjector?: import('./privateWebhookBroker').ReadRepositoryWebhookProjector;
    analyticsHomeId?: string;
}> & BrokerEntryKeyring) {
    const matchesHome = (input: Pick<BrokerPressV1, 'homeId' | 'brokerId'>, request: FastifyRequest) =>
        input.brokerId === settings.brokerId && input.homeId === settings.authenticatedHome(request);

    app.post(BROKER_TEAM_COMPUTE_PERMISSIONS_PATH, async (request, reply) => {
        const homeId = settings.authenticatedHome(request);
        const parsed = BrokerTeamComputePermissionRequestV1Schema.safeParse(request.body);
        if (!homeId || !parsed.success) return reply.code(403).send(brokerUnavailable());
        const input = parsed.data;
        if (input.kind === 'withdraw') {
            await store.pool.query(`
                UPDATE broker_credential_binding SET ${endPermission()}
                WHERE ${canStillEnd()} AND scope->>'homeId' = $1 AND scope->>'brokerId' = $2
                    AND target->>'kind' = 'permission' AND target #>> '{permission,subject,kind}' = 'person'
                    AND target #>> '{permission,computerStart}' = 'true' AND target #>> '{permission,subject,teamId}' = $3
                    AND ($4::text[] IS NULL OR EXISTS (SELECT 1 FROM jsonb_array_elements(target #> '{permission,entries}') AS pin
                        JOIN broker_credential_binding AS entry ON entry.entry_digest = pin->>'entryDigest'
                        WHERE entry.entry_digest = ANY($4::text[]) OR entry.replaced_by_digest = ANY($4::text[])))
                    AND ($5::text[] IS NULL OR target #>> '{permission,subject,accountId}' = ANY($5::text[]))
            `, [homeId, settings.brokerId, input.teamId, input.entryDigests ?? null, input.accountIds ?? null]);
            return { ok: true };
        }
        const scope = { homeId, brokerId: settings.brokerId, accountId: input.ownerAccountId };
        if (input.kind === 'prepare') {
            let ownerKey = input.ownerSigningPublicKey;
            if (input.entryDigest) {
                const entry = await store.readAccountEntryScope(input.entryDigest);
                if (!entry || entry.homeId !== homeId || entry.brokerId !== settings.brokerId || entry.accountId !== scope.accountId
                    || entry.entryId !== input.providerId || entry.settings.rentalTeamId !== input.teamId) {
                    return reply.code(403).send(signerUnavailable());
                }
                ownerKey = entry.ownerSigningPublicKey;
            }
            if (!ownerKey) return reply.code(403).send(signerUnavailable());
            const rows = await readPersonRows(store.pool, scope, input.teamId, input.accountIds);
            const pins = [...groupPersonRows(rows.filter(row => row.signing_public_key === ownerKey))].map(([accountId, [latest, ...history]]) => {
                const current = input.entryDigest && [latest!, ...history].find(row => !row.withdrawn
                    && row.target.permission.computerStart === true && row.target.permission.subject.resourceId === input.providerId
                    && row.target.permission.entries.some(pin => pin.entryDigest === input.entryDigest));
                return { accountId, previousSigningPublicKey: latest!.target.permission.subject.signingPublicKey,
                    previousPermission: readPersonRef(latest!), ...(current ? { current: readPersonRef(current) } : {}) };
            });
            return { ok: true, pins };
        }
        try {
            const result = await admitBrokerAccount(store.pool, scope, async client => {
                const [entry] = await store.readEntries([input.entryDigest], { client });
                if (!entry || entry.withdrawn || !teamComputePermissionsMatch(input.permissions, entry, input.teamId, input.providerId)) {
                    return signerUnavailable();
                }
                const results = await enrollPrivateBrokerPersonPermissions(store, settings, input.permissions, scope, input.teamId, { client, entry });
                const refusal = results?.find(result => result.status === 403);
                if (refusal) throw new TeamComputeOfferRefusal(refusal.body);
                return results ? { ok: true as const } : signerUnavailable();
            });
            return result?.ok ? result : reply.code(403).send(result ?? signerUnavailable());
        } catch (error) {
            if (!(error instanceof TeamComputeOfferRefusal)) throw error;
            return reply.code(403).send(error.refusal);
        }
    });

    app.post(BROKER_PERMISSIONS_PATH_V1, async (request, reply) => {
        const parsed = z.union([BrokerPermissionAdmissionV1Schema, BrokerPersonPermissionBatchV1Schema]).safeParse(request.body);
        if (!parsed.success) return reply.code(403).send(brokerUnavailable());
        if ('permissions' in parsed.data) {
            const [first] = parsed.data.permissions;
            if (!first || !matchesHome(first.permission, request) || parsed.data.permissions.some(({ permission }) => permission.computerStart)) return reply.code(403).send(brokerUnavailable());
            const { homeId, brokerId, ownerAccountId: accountId, subject } = first.permission;
            const results = await enrollPrivateBrokerPersonPermissions(store, settings, parsed.data.permissions,
                { homeId, brokerId, accountId }, subject.teamId);
            return results ? reply.code(200).send({ ok: true, results }) : reply.code(403).send(signerUnavailable());
        }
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
        if ('machinePermissions' in parsed.data || isBrokerMachinePermissionV1(parsed.data.permission)) {
            const isBatch = 'machinePermissions' in parsed.data;
            const enrollments = 'machinePermissions' in parsed.data ? parsed.data.machinePermissions : [parsed.data];
            const permission = enrollments[0]!.permission;
            if (!matchesHome(permission, request)) return reply.code(403).send(brokerUnavailable());
            const result = await enrollMachinePermissions(store, settings, permission, enrollments);
            if (!result?.permissions) return reply.code(403).send(result?.error ?? brokerUnavailable());
            return reply.code(result.created ? 201 : 200).send(isBatch
                ? { ok: true, permissions: result.permissions }
                : { ok: true, ...result.permissions[0]! });
        }
        if (!matchesHome(parsed.data.permission, request)) return reply.code(403).send(brokerUnavailable());
        const person = BrokerPersonPermissionEnrollmentV1Schema.safeParse(parsed.data);
        if (person.success) {
            if (person.data.permission.computerStart) return reply.code(403).send(brokerUnavailable());
            const { homeId, brokerId, ownerAccountId: accountId, subject } = person.data.permission;
            const results = await enrollPrivateBrokerPersonPermissions(store, settings, [person.data], { homeId, brokerId, accountId }, subject.teamId);
            const result = results?.[0];
            return result ? reply.code(result.status).send(result.body) : reply.code(403).send(signerUnavailable());
        }
        const { permission, signature, sealedDelegate, privateAnalyticsInput } = parsed.data;
        const { permissionId, homeId, brokerId, ownerAccountId: accountId, entries, subject, replaces, issuedAt } = permission;
        const permissionDigest = computeBrokerPermissionDigestV1(permission);
        if (subject.kind === 'apiKey' && subject.accountId !== accountId) return reply.code(403).send(signerUnavailable());
        const ref = { permissionId, permissionDigest };
        const signingBytes = createBrokerPermissionSigningInputV1(permission);
        const existing = await readPermission(store, permissionId);
        if (existing) {
            if (!matchesPermission(existing, ref, permission)
                || computeBrokerPermissionDelegateDigestV1(sealedDelegate) !== permission.sealedDelegateDigest
                || !await verifyBrokerOwnerSignatureV1(existing.signing_public_key, signature, signingBytes)) {
                return reply.code(403).send(signerUnavailable());
            }
            if (existing.target.signerChange) return reply.code(403).send(unconfirmed());
            return reply.code(200).send({ ok: true, ...ref });
        }

        const scheduled = !isBrokerEventPermissionV1(permission) && 'endsAt' in permission ? permission : undefined;
        const now = Date.now();
        if (!hasValidBrokerPressTime({ issuedAt, expiresAt: issuedAt + settings.proofLifetimeMs }, now, settings)
            || ((subject.kind === 'schedule' || subject.kind === 'event') && subject.requester.accountId !== accountId)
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
        // The providers belong to their operator, so the person's own verifier entry names who signs.
        const eventVerifier = isRentalEventPermission(permission)
            ? pins.find(pin => pin.pinned_digest === permission.subject.verifierEntryDigest) : undefined;
        const repair = subject.kind === 'repair' ? { ...subject, homeId, accountId } : undefined;
        const repairBinding = repair && await readBrokerMachineRepairBinding(store.pool, repair);
        const teamDeployment = subject.kind === 'event' ? subject.teamDeployment : undefined;
        const grant = teamDeployment && await readPersonGrant(store, teamDeployment.permission, {
            homeId, brokerId, teamId: teamDeployment.teamId, resourceId: teamDeployment.resourceId,
            accountId, entries: [{ entryDigest: teamDeployment.entryDigest }],
        }, now, settings);
        if (grant && !grant.ok) return reply.code(403).send(grant);
        const ownerKey = grant?.subject.signingPublicKey
            ?? computer?.renterSigningPublicKey ?? (eventVerifier ?? pins[0])?.scope.ownerSigningPublicKey
            ?? analytics?.signingPublicKey ?? repairBinding?.signing_public_key;
        if (!ownerKey || (analytics && analytics.signingPublicKey !== ownerKey) || pins.length !== digests.length
            || !pins.every(pin => pin.scope.homeId === homeId && pin.scope.brokerId === brokerId
                && (grant && pin.pinned_digest === teamDeployment?.entryDigest
                    ? sameBrokerOwnerV1(readBrokerOwnerV1(pin.scope), { kind: 'account', accountId: grant.ownerAccountId })
                    : computer || (eventVerifier && pin !== eventVerifier)
                        || (sameBrokerOwnerV1(readBrokerOwnerV1(pin.scope), { kind: 'account', accountId }) && pin.scope.ownerSigningPublicKey === ownerKey)))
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
            if (operand?.source.kind !== 'analytics_view'
                || operand.source.projectId !== analytics.projectId || operand.source.environmentId !== analytics.environmentId
                || operand.source.definition.input.serverId !== homeId
                || operand.source.definition.input.environmentId !== analytics.environmentId) {
                return reply.code(403).send(brokerUnavailable());
            }
        }
        let receiptSeed;
        if (isBrokerEventPermissionV1(permission)) {
            const reference = readVerifierReference(permission);
            const sharedInstallation = permission.subject.githubInstallationId !== undefined;
            const credential = sharedInstallation
                ? await readSharedGitHubWebhookVerifierEntry(store, { homeId, brokerId, entryDigest: reference.verifierEntryDigest })
                : await readPrivateWebhookVerifierEntry(store, reference);
            const opened = await openEventTarget(permission, sealedDelegate, settings);
            const ref = credential?.row.scope.ref;
            const sep3415 = ref && 'service' in ref && ref.service.pluginId === SEP3415_MCP_EVENTS_PLUGIN_ID_V1
                && ref.service.localId === SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1;
            const isRental = isRentalEventPermission(permission);
            const rental = opened && sep3415 && isRental ? readRentalEventTarget(permission, opened.target) : null;
            if (rental === 'automation_rearm_required') return reply.code(403).send(brokerFailure(rental));
            const supported = opened && sep3415 && !grant && (isRental
                ? rental?.input.renterSigningPublicKey === ownerKey
                : supportsWorkflowEvent(permission, opened.target));
            const deployment = opened && !sep3415 && credential && settings.supportsEvent?.(permission, opened.target, grant)
                && (credential.verifier.projectEvent || (ref && 'service' in ref
                    && await settings.readRepositoryWebhookProjector?.(ref.service, credential.verifier.kind)));
            if (!credential || !opened || (!supported && !deployment)) {
                return reply.code(403).send(brokerUnavailable());
            }
            if ('homeToken' in credential && credential.homeToken && permission.actions[0]?.actionId !== APPROVAL_REQUEST_CREATE_ACTION_ID_V1) {
                const refusal = readHostedPushAutomaticRefusalV1(credential.verifier.kind);
                return reply.code(403).send(refusal ? brokerFailure(refusal) : brokerUnavailable());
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
            if (!matchesPermission(predecessor, replaces, permission) || predecessor.signing_public_key !== ownerKey) {
                return reply.code(403).send(brokerUnavailable());
            }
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
        type EnrollmentResult = { resource_id: string | null; previous_permission: BrokerPermissionRefV1 | null };
        const write = await admitBrokerAccount(store.pool, scope, async client => {
            const held = digests.length ? await store.readEntries(digests, { client }) : [];
            if (held.some((pin, index) => pin.scope.ownerSigningPublicKey !== pins[index]?.scope.ownerSigningPublicKey)) {
                return 'signer_changed' as const;
            }
            if (repair) {
                const binding = await readBrokerMachineRepairBinding(client, repair);
                if (binding?.signing_public_key !== ownerKey
                    || (binding.target.repair && !sameMachineRepairTarget(binding.target.repair, repair))) return 'signer_changed' as const;
                if (!binding.target.repair) await rememberBrokerMachineRepairTarget(client, repair);
            }
            if (subject.kind === 'apiKey') {
                const rows = await readApiKeyPermissionRows(client, scope, subject.tokenId, entries[0]!.entryDigest);
                if (rows.some(row => !row.withdrawn)) return 'duplicate_api_key_permission' as const;
                await client.query(`UPDATE broker_credential_binding SET ${endPermission()} WHERE ${apiKeyPermission} AND target ? 'signerChange'`,
                    readApiKeyPermissionArgs(scope, subject.tokenId, entries[0]!.entryDigest));
            }
            return client.query<EnrollmentResult>(`
            WITH predecessor AS (
                SELECT resource_id, target FROM broker_credential_binding
                WHERE resource_id = $6 AND scope = $2::jsonb AND target->>'kind' = 'permission'
                  AND target->>'digest' = $7 AND target #>> '{permission,subject,kind}' = $8
                  AND signing_public_key = $4
                  AND ($8 <> 'repair' OR target #>> '{permission,subject,machineId}' = $3::jsonb #>> '{permission,subject,machineId}')
            ), current_repair AS (
                SELECT resource_id, target FROM broker_credential_binding
                WHERE $8 = 'repair' AND scope = $2::jsonb AND ${canStillEnd()}
                    AND target->>'kind' = 'permission' AND target #>> '{permission,subject,kind}' = 'repair'
                    AND target #>> '{permission,subject,machineId}' = $3::jsonb #>> '{permission,subject,machineId}'
            ), event_successor AS (
                SELECT successor.resource_id, successor.target, successor.withdrawn FROM broker_credential_binding AS successor
                JOIN predecessor ON successor.target #>> '{permission,replaces,permissionId}' = predecessor.target #>> '{permission,permissionId}'
                WHERE $8 = 'event' AND successor.scope = $2::jsonb AND successor.signing_public_key = $4
                  AND successor.target->>'kind' = 'permission' AND successor.target #>> '{permission,subject,kind}' = 'event'
                  AND successor.target #>> '{permission,replaces,permissionDigest}' = $7
                ORDER BY ${canStillEnd('successor.')} DESC, (successor.target #>> '{permission,issuedAt}')::bigint DESC
                LIMIT 1
            ), superseded_event AS (
                SELECT resource_id FROM event_successor
                WHERE ${canStillEnd()}
                  AND (target #>> '{permission,issuedAt}')::bigint < ($3::jsonb #>> '{permission,issuedAt}')::bigint
                  AND target #> '{permission,subject,endpoint}' = $3::jsonb #> '{permission,subject,endpoint}'
                  AND target #>> '{permission,subject,githubInstallationId}' IS NOT DISTINCT FROM $3::jsonb #>> '{permission,subject,githubInstallationId}'
                  AND target #>> '{permission,subject,trigger,automationId}' = $3::jsonb #>> '{permission,subject,trigger,automationId}'
                  AND target #>> '{permission,subject,trigger,triggerId}' = $3::jsonb #>> '{permission,subject,trigger,triggerId}'
            ), enrolled AS (
                INSERT INTO broker_credential_binding (resource_id, revision, scope, target, signing_public_key, envelope)
                SELECT $1, 1, $2::jsonb, $3::jsonb, $4, $5::jsonb
                WHERE ($6::text IS NULL OR EXISTS (SELECT 1 FROM predecessor))
                  AND NOT EXISTS (SELECT 1 FROM current_repair
                      WHERE (target #>> '{permission,issuedAt}')::bigint >= ($3::jsonb #>> '{permission,issuedAt}')::bigint)
                  AND (NOT EXISTS (SELECT 1 FROM event_successor) OR EXISTS (SELECT 1 FROM superseded_event))
                ON CONFLICT (resource_id) DO NOTHING RETURNING resource_id
            ), replaced AS (
                UPDATE broker_credential_binding SET ${endPermission()}
                WHERE ${canStillEnd()} AND EXISTS (SELECT 1 FROM enrolled)
                  AND NOT $9::boolean AND resource_id IN (
                      SELECT resource_id FROM predecessor
                      UNION ALL
                      SELECT resource_id FROM superseded_event
                      UNION ALL
                      SELECT resource_id FROM current_repair
                  )
            )
            SELECT resource_id, NULL::jsonb AS previous_permission FROM enrolled
            UNION ALL
            SELECT NULL::text, jsonb_build_object(
                'permissionId', target #>> '{permission,permissionId}', 'permissionDigest', target->>'digest'
            ) FROM event_successor WHERE NOT EXISTS (SELECT 1 FROM enrolled)
        `, [permissionResourceId(permissionId), scope, { kind: 'permission', permission, digest: permissionDigest,
            ...(occurrenceOperationId ? { occurrenceOperationId } : {}) },
            ownerKey, sealedDelegate, replaces ? permissionResourceId(replaces.permissionId) : null, replaces?.permissionDigest ?? null,
            subject.kind, Boolean(stagedReplacement)]);
        });
        if (write === 'signer_changed') return reply.code(403).send(signerUnavailable());
        const result = write === 'duplicate_api_key_permission' ? undefined : write?.rows[0];
        if (result?.resource_id) return reply.code(201).send({ ok: true, ...ref });
        const concurrent = (write || subject.kind === 'apiKey') ? await readPermission(store, permissionId) : undefined;
        if (matchesPermission(concurrent, ref, permission) && concurrent.signing_public_key === ownerKey) {
            return reply.code(200).send({ ok: true, ...ref });
        }
        if (result?.previous_permission) {
            return reply.code(403).send({ ...signerUnavailable(), details: { previousPermission: result.previous_permission } });
        }
        if (write === 'duplicate_api_key_permission') {
            return reply.code(403).send({ ...brokerUnavailable(), effectAttempted: false });
        }
        return reply.code(403).send(brokerUnavailable());
    });

    app.post(BROKER_WITHDRAW_PERMISSION_PATH_V1, async (request, reply) => {
        const parsed = BrokerPermissionEndRequestV1Schema.safeParse(request.body);
        if (!parsed.success || !matchesHome(parsed.data.request, request)) return reply.code(403).send(brokerUnavailable());
        const { request: withdrawal } = parsed.data;
        const { v, brokerId, homeId, permissionId, permissionDigest } = withdrawal;
        const row = await readPermission(store, permissionId);
        if (!row) return reply.code(404).send(brokerFailure('broker_permission_not_found'));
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
                target = jsonb_set(target - 'signerChange', '{receipt}', COALESCE(target->'receipt', $2::jsonb))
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
    const { rows } = await database.query<{ resource_id: string; withdrawn: boolean; target: PersonRow['target'] }>(`
        SELECT resource_id, withdrawn, target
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
    if (!grant) return brokerFailure('share_again_required');
    if (grant.withdrawn) return heldBack(grant);
    if (!isAfterBrokerRestore(grant.target.permission.issuedAt, settings.restoredAt)) return brokerUnavailable();
    return { ok: true as const, permissionResourceId: grant.resource_id };
}

const apiKeyPermission = `scope = $1::jsonb AND target->>'kind' = 'permission' AND target->'permission' @> $2::jsonb`;
const readApiKeyPermissionArgs = (scope: PermissionScope, tokenId: string, entryDigest: string) =>
    [scope, { subject: { kind: 'apiKey', accountId: scope.accountId, tokenId }, entries: [{ entryDigest }] }];

async function readApiKeyPermissionRows(
    database: Pool | PoolClient, scope: PermissionScope, tokenId: string, entryDigest: string,
) {
    const { rows } = await database.query<Pick<PermissionRow, 'withdrawn' | 'target'> & { resource_id: string }>(`
        SELECT resource_id, withdrawn, target FROM broker_credential_binding
        WHERE ${apiKeyPermission}
        ORDER BY withdrawn, (target #>> '{permission,issuedAt}')::bigint DESC, resource_id
        LIMIT 2
    `, readApiKeyPermissionArgs(scope, tokenId, entryDigest));
    return rows;
}

/** Unsigned discovery returns only a live pin for this Account's own entry. */
export async function readPrivateBrokerApiKeyPressDetails(
    store: Store, settings: BrokerPressTimeSettings & { brokerId: string },
    { homeId, accountId, tokenId }: Readonly<{ homeId: string; accountId: string; tokenId: string }>,
    matches: (row: BrokerPinnedEntryRow) => boolean,
): Promise<z.output<typeof BrokerApiKeyPressDetailsV1Schema> | null> {
    const { brokerId } = settings;
    const issuedAt = Date.now();
    const scope = { homeId, brokerId, accountId };
    const { rows } = await store.pool.query<{ entry_digest: string }>(`
        SELECT target #>> '{permission,entries,0,entryDigest}' AS entry_digest
        FROM broker_credential_binding
        WHERE scope = $1::jsonb AND NOT withdrawn AND target->>'kind' = 'permission'
          AND target->'permission' @> $2::jsonb
          AND (target #>> '{permission,startsAt}')::bigint <= $3
    `, [scope, { subject: { kind: 'apiKey', accountId, tokenId } }, issuedAt]);
    const digests = rows.map(row => row.entry_digest);
    if (!digests.length) return null;
    const entries = await store.readEntries(digests);
    const candidates = entries.filter(row => !row.withdrawn && row.envelope
        && row.scope.homeId === homeId && row.scope.brokerId === brokerId && row.scope.destination === null
        && sameBrokerOwnerV1(readBrokerOwnerV1(row.scope), { kind: 'account', accountId }) && matches(row));
    if (candidates.length !== 1) return null;
    const entryDigest = candidates[0]!.pinned_digest;
    if (digests.indexOf(entryDigest) !== digests.lastIndexOf(entryDigest)) return null;
    return { brokerId, entries: [{ entryDigest }], issuedAt, expiresAt: issuedAt + settings.proofLifetimeMs };
}

export async function admitPrivateBrokerApiKeyPermission(
    store: Store, press: SignedBrokerApiKeyPressV1, settings: BrokerPressTimeSettings,
    authenticatedHome: string | undefined,
) {
    const { request, signature, tokenId } = press;
    const { homeId, brokerId, requester: { accountId } } = request;
    if (homeId !== authenticatedHome) return signerUnavailable();
    const [row, duplicate] = await readApiKeyPermissionRows(store.pool, { homeId, brokerId, accountId },
        tokenId, request.entries[0].entryDigest);
    if (!row || (duplicate && !duplicate.withdrawn)) return signerUnavailable();
    const { permission } = row.target;
    const signingInput = createBrokerApiKeyPressSigningInputV1(press);
    if (permission.subject.kind !== 'apiKey'
        || !await verifyBrokerOwnerSignatureV1(permission.subject.signingPublicKey, signature, signingInput)) {
        return signerUnavailable();
    }
    if (row.withdrawn) return heldBack(row);
    const now = Date.now();
    if (now < permission.startsAt || !isAfterBrokerRestore(permission.issuedAt, settings.restoredAt)
        || !hasValidBrokerPressTime(request, now, settings)) return brokerUnavailable();
    return { ok: true as const, ownerAccountId: accountId, signingInput, permissionResourceId: row.resource_id };
}

/** Resolve the signed subject once before opening the member operand or any entry. */
async function readPersonGrant(
    store: Store, ref: BrokerPermissionRefV1, scope: Readonly<{
        homeId: string; brokerId: string; accountId: string; teamId: string; resourceId: string;
        entries: readonly { entryDigest: string }[];
    }>, now: number, settings: Pick<BrokerPressTimeSettings, 'restoredAt'>,
    options: Readonly<{ allowWithdrawn?: boolean; verifyRecipient?: (publicKey: string) => Promise<boolean> }> = {},
) {
    const row = await readPermission(store, ref.permissionId);
    if (!row || !matchesPermission(row, ref, { ...scope, ownerAccountId: row.scope.accountId })) return signerUnavailable();
    const { permission } = row.target;
    const { subject, startsAt, issuedAt, entries } = permission;
    if (subject.kind !== 'person' || ('computerStart' in permission && permission.computerStart === true)
        || subject.teamId !== scope.teamId || subject.resourceId !== scope.resourceId || subject.accountId !== scope.accountId
        || entries.length !== scope.entries.length
        || entries.some(({ entryDigest }, index) => entryDigest !== scope.entries[index]?.entryDigest)) {
        return signerUnavailable();
    }
    if (options.verifyRecipient && !await options.verifyRecipient(subject.signingPublicKey)) return signerUnavailable();
    const withdrawal = row.withdrawn ? heldBack(row) : undefined;
    if (withdrawal && !options.allowWithdrawn) return withdrawal;
    if (now < startsAt || !isAfterBrokerRestore(issuedAt, settings.restoredAt)) return brokerUnavailable();
    return { ok: true as const, subject, ownerAccountId: permission.ownerAccountId,
        permissionResourceId: permissionResourceId(ref.permissionId), withdrawal };
}

export async function admitPrivateBrokerPersonPermission(
    store: Store, job: BrokerPersonJobV1, settings: BrokerPressTimeSettings & BrokerEntryKeyring,
    { allowWithdrawn = false }: Readonly<{ allowWithdrawn?: boolean }> = {},
) {
    const { press: { request, signature }, permission: ref, sealedInput } = job;
    const now = Date.now();
    const signingInput = createBrokerPersonPressSigningInputV1(request, ref, sealedInput);
    const grant = await readPersonGrant(store, ref, { ...request, teamId: job.teamId, resourceId: job.resourceId,
        accountId: request.requester.accountId }, now, settings, {
        allowWithdrawn,
        verifyRecipient: publicKey => verifyBrokerOwnerSignatureV1(publicKey, signature, signingInput),
    });
    if (!grant.ok) return grant;
    const { withdrawal, ownerAccountId, permissionResourceId: resourceId, subject } = grant;
    if (!hasValidBrokerPressTime(request, now, settings)) return brokerUnavailable();
    const operand = await openPrivateBrokerPersonInput(job, settings);
    const answerKey = operand && decodeCanonicalBase64UrlFixedLength(operand.answerKey, 32);
    if (!operand || !answerKey) return brokerUnavailable();
    return {
        ok: true as const, answerKey, input: operand.input, now, signingInput,
        ownerAccountId, permissionResourceId: resourceId, withdrawal, subject,
    };
}

/** Only call after verifying person authority or matching the exact consumed press. */
export async function openPrivateBrokerPersonInput(job: BrokerPersonJobV1, keyring: BrokerEntryKeyring) {
    const { press: { request }, sealedInput } = job;
    const wrapping = readBrokerEntryWrappingKey(keyring, sealedInput.keyId);
    return wrapping ? openBrokerEntrySecret(wrapping, createBrokerPersonInputContextV1(request, wrapping.keyId),
        sealedInput, BrokerPersonJobInputV1Schema) : null;
}

async function readScheduledManualOperationIds(store: Store, { scope, target, signing_public_key: signingPublicKey }: PermissionRow): Promise<string[]> {
    const { permission, manualOperations } = target;
    const ownOperationIds = Object.values(manualOperations ?? {});
    if (isBrokerEventPermissionV1(permission) || !('endsAt' in permission) || !permission.withdrawsPredecessor || !permission.replaces) return [...new Set(ownOperationIds)];

    // Staged predecessors keep their receipts after withdrawal, including presses that finish after enrollment.
    const { rows } = await store.pool.query<{ operation_id: string }>(`
        WITH RECURSIVE staged_predecessors AS (
            SELECT target, 1 AS depth FROM broker_credential_binding
            WHERE resource_id = $1 AND target->>'digest' = $2 AND scope = $3::jsonb
                AND target->>'kind' = 'permission' AND signing_public_key = $4
            UNION ALL
            SELECT predecessor.target, successor.depth + 1
            FROM staged_predecessors successor
            JOIN broker_credential_binding predecessor
                ON predecessor.resource_id = 'permission:' || (successor.target #>> '{permission,replaces,permissionId}')
                AND predecessor.target->>'digest' = successor.target #>> '{permission,replaces,permissionDigest}'
                AND predecessor.scope = $3::jsonb AND predecessor.target->>'kind' = 'permission'
                AND predecessor.signing_public_key = $4
            WHERE successor.target #> '{permission,withdrawsPredecessor}' = 'true'::jsonb
        )
        SELECT operation_id FROM staged_predecessors
        CROSS JOIN LATERAL jsonb_each_text(COALESCE(target->'manualOperations', '{}'::jsonb)) AS manual(entry_digest, operation_id)
        ORDER BY depth DESC
    `, [permissionResourceId(permission.replaces.permissionId), permission.replaces.permissionDigest, scope, signingPublicKey]);
    // The action sees the latest checkpoint last when an entry was pressed on multiple revisions.
    return [...new Set([...rows.map(row => row.operation_id), ...ownOperationIds])];
}

export async function admitPrivateBrokerScheduledJob(
    store: Store, { occurrence, input }: BrokerScheduledJobV1, settings: Pick<BrokerPressTimeSettings, 'restoredAt'>,
    { allowsSessionRequester, computer }: Readonly<{ allowsSessionRequester?: boolean; computer?: { renterSigningPublicKey: string } }>,
) {
    const row = await readPermission(store, occurrence.permission.permissionId);
    if (!matchesPermission(row, occurrence.permission, occurrence)) return brokerUnavailable();
    if (row.withdrawn && computer) return heldBack(row);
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
    if (row.withdrawn) return { ...heldBack(row), replay };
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
        manualOperationIds, privateAnalytics: permission.privateAnalytics, receiptPublicKey: permission.receiptPublicKey,
        // A replacement may reuse an occurrence receipt. Its reading belongs to the grant that holds the key.
        readGrantOperationId: () => origin === undefined ? operationId : scheduledOperationId(permission, scheduledFor, actionId),
    };
}

export async function admitPrivateBrokerWebhookEvent(
    store: Store, reference: BrokerWebhookVerifierReferenceV1, ref: BrokerPermissionRefV1,
    evidence: Readonly<{ occurrenceId: string; signedAt?: number; homeApprovalOnly?: true }>,
    event: Readonly<{ kind: string; facts: Readonly<Record<string, unknown>>; sep3415?: McpEventEnvelopeV1 }>,
    now: number, settings: BrokerEntryKeyring & Pick<BrokerPressTimeSettings, 'restoredAt'>,
) {
    const row = await readPermission(store, ref.permissionId);
    if (!matchesPermission(row, ref, { ...reference, ownerAccountId: reference.accountId })) return;
    const { permission } = row.target;
    if (!isBrokerEventPermissionV1(permission)) return;
    const pinned = readVerifierReference(permission);
    if (pinned.endpoint.routeId !== reference.endpoint.routeId || pinned.endpoint.endpointId !== reference.endpoint.endpointId) return;
    const { issuedAt, startsAt, endsAt, subject, actions: [{ actionId }] } = permission;
    if (row.withdrawn && !subject.teamDeployment) return;
    if (evidence.homeApprovalOnly && actionId !== APPROVAL_REQUEST_CREATE_ACTION_ID_V1) return;
    if (subject.githubInstallationId !== undefined) {
        if (pinned.verifierEntryDigest !== reference.verifierEntryDigest
            || event.facts.githubInstallationId !== subject.githubInstallationId) return;
    } else {
        const entries = await store.readEntries([pinned.verifierEntryDigest, reference.verifierEntryDigest]);
        if (entries.length === 0 || entries.some(entry => entry.withdrawn || entry.entry_digest !== entries[0]!.entry_digest)
            || (pinned.verifierEntryDigest !== reference.verifierEntryDigest && entries.length !== 2)) return;
    }
    if (!isAfterBrokerRestore(issuedAt, settings.restoredAt) || now < startsAt || (endsAt !== undefined && now >= endsAt)
        || (evidence.signedAt !== undefined && evidence.signedAt < issuedAt)
        || !subject.events.includes(event.kind)
        || Object.entries(subject.filter).some(([key, value]) => !Object.hasOwn(event.facts, key)
            || createCanonicalJsonSigningInput(event.facts[key]) !== createCanonicalJsonSigningInput(value))) return;
    const source = createCanonicalJsonSigningInput([permission.permissionId, subject.trigger ?? null, evidence.occurrenceId]);
    const operationId = derivePrivateBrokerOccurrenceIdV1('happier:broker:webhook-event:v1', permission.homeId,
        permission.ownerAccountId, source, 0);
    const digest = computeCanonicalDomainSeparatedDigest('happier:broker:webhook-event-body:v1', [
        ref.permissionDigest, actionId, evidence.occurrenceId,
    ]);
    const teamDeployment = subject.teamDeployment;
    const trigger = subject.trigger;
    let sharePermissionResourceId: string | undefined;
    if (teamDeployment && trigger) {
        const repository = event.facts.repository;
        if (!repository || typeof repository !== 'object' || !('repositoryId' in repository)
            || repository.repositoryId !== teamDeployment.repositoryId) return;
        const refusal = async (failure: ReturnType<typeof brokerFailure>) => {
            const opened = await openEventTarget(permission, row.envelope, settings);
            return { operationId, digest, target: opened?.target, hostedPushRefusal: {
                trigger, accountId: reference.accountId, endpointId: reference.endpoint.endpointId, failure,
            } };
        };
        if (row.withdrawn) return refusal(heldBack(row));
        const grant = await readPersonGrant(store, teamDeployment.permission, {
            ...reference, teamId: teamDeployment.teamId, resourceId: teamDeployment.resourceId,
            entries: [{ entryDigest: teamDeployment.entryDigest }],
        }, now, settings);
        if (!grant.ok) return refusal(grant);
        sharePermissionResourceId = grant.permissionResourceId;
    }
    const opened = await openEventTarget(permission, row.envelope, settings);
    if (!opened) return;
    if (actionId === MANAGED_ACQUIRE_ACTION_ID_V1) return signRentalEvent(permission, ref, opened, event.sep3415, now, settings);
    return { permission, target: opened.target, operationId, digest,
        digests: permission.entries.map(entry => entry.entryDigest),
        permissionResourceId: permissionResourceId(permission.permissionId), sharePermissionResourceId };
}

/**
 * The Home asks for the computer only after it holds the funds, so it carries this signed occurrence back.
 * Without it a Home could start a paid computer by naming the trigger alone.
 */
async function signRentalEvent(
    permission: BrokerEventPermissionV1, ref: BrokerPermissionRefV1,
    opened: NonNullable<Awaited<ReturnType<typeof openEventTarget>>>, event: McpEventEnvelopeV1 | undefined,
    now: number, settings: BrokerEntryKeyring,
): Promise<{ triggerOccurrence: BrokerWebhookTriggerOccurrenceV1 } & (
    { rentalEvent: BrokerRentalEventProofV1 } | { filterRejectedTrigger: BrokerWebhookFilterRejectedTriggerV1 }
) | undefined> {
    const target = readRentalEventTarget(permission, opened.target);
    const { trigger, endpoint: { endpointId } } = permission.subject;
    if (!event || !target || target === 'automation_rearm_required' || !trigger) return;
    const { filter, maximumObservationAgeMs, source, sourceIdentity, overlapPolicy } = target;
    const eventId = deriveBrokerRentalEventId(endpointId, event.eventId);
    const evidence = AutomationRunPluginEventTriggerEvidenceV1Schema.safeParse({
        v: 1, kind: 'pluginEvent', ...source,
        occurrenceId: buildSep3415EventDedupeKeyV1(sourceIdentity, event.eventId), occurredAt: Date.parse(event.timestamp),
        observationReceivedAt: now, filter: { version: filter?.v ?? null, result: 'matched' },
        payload: { ...event, trust: 'untrustedExternalEvent', sourceIdentity, receivedAtMs: now },
    }).data;
    if (!evidence || !isAutomationEventObservationFreshV1({
        occurredAt: evidence.occurredAt, observationReceivedAt: now, maximumObservationAgeMs,
    })) return;
    const { automationId, triggerId, triggerRevision } = trigger;
    const { eventRef, sourceSelectorId, occurrenceId, occurredAt } = evidence;
    const triggerOccurrence = { triggerId, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId,
        evidence: buildAutomationPluginEventOccurrenceEvidenceV1({ eventRef, sourceSelectorId, occurrenceId, occurredAt, payload: {} }),
    }) };
    const filterResult = evaluateAutomationEventFilterResultV1(filter, evidence.payload);
    if (!filterResult.matched) {
        const { filterRuleIndex } = filterResult;
        return { triggerOccurrence, filterRejectedTrigger: {
            automationId, triggerId, triggerRevision,
            ...(filterRuleIndex === undefined ? {} : { filterRuleIndex }),
        } };
    }
    const seed = await readPinnedBrokerReceiptSeed(opened.receiptSeed, permission.receiptPublicKey);
    if (!seed) return;
    const { v, homeId, brokerId, ownerAccountId } = permission;
    const occurrence = {
        v, kind: 'event', actionId: MANAGED_ACQUIRE_ACTION_ID_V1, homeId, brokerId, ownerAccountId, permission: ref, trigger,
        eventId, verifiedAt: now, occurredAt: evidence.occurredAt, overlapPolicy,
        sealedEvidence: await sealBrokerEntrySecret(settings.key, brokerRentalOperandContext(eventId, settings.key.keyId), evidence),
    } satisfies BrokerRentalEventProofV1['occurrence'];
    return { triggerOccurrence, rentalEvent: {
        occurrence, signature: await signBrokerReceipt(createBrokerRentalEventSigningInputV1(occurrence), seed),
    } };
}

export async function admitPrivateBrokerRentalEvent(
    store: Store, { occurrence, signature, input }: BrokerRentalEventJobV1,
    settings: BrokerEntryKeyring & Pick<BrokerPressTimeSettings, 'restoredAt'>,
) {
    const { permission: ref, eventId, actionId } = occurrence;
    const row = await readPermission(store, ref.permissionId);
    if (!matchesPermission(row, ref, occurrence)) return brokerUnavailable();
    if (row.withdrawn) return heldBack(row);
    const { permission } = row.target;
    // Only this service holds the receipt key, so its signature covers the trigger, the event and the time it was verified.
    if (!isRentalEventPermission(permission) || !isAfterBrokerRestore(permission.issuedAt, settings.restoredAt)
        || !await verifyBrokerOwnerSignatureV1(permission.receiptPublicKey, signature, createBrokerRentalEventSigningInputV1(occurrence))) {
        return signerUnavailable();
    }
    const opened = await openEventTarget(permission, row.envelope, settings);
    const target = opened && readRentalEventTarget(permission, opened.target);
    if (target === 'automation_rearm_required') return brokerFailure(target);
    if (!target || computeActionInputApprovalDigestV1(actionId, target.input) !== computeActionInputApprovalDigestV1(actionId, input)) {
        return brokerFailure('scheduled_parts_mismatch');
    }
    const wrapping = readBrokerEntryWrappingKey(settings, occurrence.sealedEvidence.keyId);
    const evidence = wrapping && await openBrokerEntrySecret(wrapping, brokerRentalOperandContext(eventId, wrapping.keyId),
        occurrence.sealedEvidence, AutomationRunPluginEventTriggerEvidenceV1Schema);
    const digests = target.input.entries.map(pin => pin.entryDigest);
    const entries = await store.readEntries(digests);
    if (!evidence || entries.length !== digests.length) return brokerUnavailable();
    return {
        ok: true as const, ...deriveBrokerRentalEventIdsV1(occurrence), entries, digests,
        digest: computeCanonicalDomainSeparatedDigest('happier:broker:rental-event-job:v1', [ref.permissionDigest, eventId]),
        subject: occurrence.trigger, requester: permission.subject.requester,
        permissionResourceId: permissionResourceId(ref.permissionId), operandId: ref.permissionId,
        receiptPublicKey: permission.receiptPublicKey,
        trigger: { evidence, triggerApproval: target.defaultApprovalProfileId === undefined ? {}
            : { defaultApprovalProfileId: target.defaultApprovalProfileId } },
    };
}
