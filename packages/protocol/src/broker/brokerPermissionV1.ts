import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { DeploymentStageLogsReadInputV1Schema } from '../deployments/deploymentReadsV1.js';
import { DEPLOYMENT_LOGS_READ_ACTION_ID_V1 } from '../deployments/deploymentActionIdsV1.js';
import { MaintenanceWindowV1Schema } from '../machines/maintenanceWindowV1.js';
import { BROKER_MACHINE_REPAIR_AUTOMATIC_ACTION_ID_V1, BrokerMachineRepairTargetV1Schema } from './brokerMachineRepairV1.js';
import { ManagedSep3415WebhookSaveResultV1Schema } from '../automations/automationEventSetupResultV1.js';
import { ApiTokenUuidV4Schema } from '../auth/accountApiTokenCredentialV1.js';
import { ActionExecuteFailureSchema } from '../actions/actionExecutionResult.js';
import { derivePrivateBrokerOccurrenceIdV1 } from '../deployments/privateBrokerOccurrenceIdV1.js';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '../machines/managed/actionIdsV1.js';
import { AutomationOverlapPolicyV1Schema, AutomationScheduleSchema } from '../automations/automationSchedule.js';
import { AutomationTriggerIdSchema, AutomationTriggerRevisionSchema } from '../automations/automationTriggerIdentity.js';
import { ACCOUNT_ML_DSA_65_SIGNATURE_BYTES } from '../crypto/accountMlDsa65WireSizes.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { PrivateLabelReadV1Schema } from '../crypto/privateLabelSchemaV1.js';
import { DeploymentIdentifierV1Schema, DeploymentRevisionV1Schema, DeploymentTimestampV1Schema } from '../deployments/deploymentIdentifiersV1.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { decodeCanonicalBase64UrlFixedLength } from '../machines/peer/mediation/strictBase64Url.js';
import { MachineInstallationBindingV1Schema } from '../machines/identity/installationKeySchemas.js';
import { TeamIdSchema } from '../teams/membership.js';
import { HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1 } from '../dataViews/hostedDataViewActionIdsV1.js';
import { BrokerDataViewDeliveryInputV1Schema } from '../dataViews/brokerDataViewDeliveryPinV1.js';
import { BrokerDataViewDeliveryReadingAnswerV1Schema, BrokerDataViewManualSealedReadingV1Schema } from '../dataViews/brokerDataViewDeliveryReadingV1.js';
import { WorkflowCheckReadingV1Schema, WorkflowPublicCheckReadingV1Schema } from '../workflows/workflowReadingV1.js';
import { z } from '../zodRuntimePolicy.js';
import {
    BrokerJobV1Schema, BrokerPermissionRefV1Schema, BrokerPressV1Schema,
    BrokerRentalRoutingV1Schema, BrokerScopedAddressV1Schema, BrokerSealedSecretV1Schema,
    SignedBrokerDataViewDeliverySchedulePressV1Schema,
    computeBrokerSealedSecretDigestV1, type BrokerPermissionRefV1, type BrokerPressV1, type BrokerSealedSecretV1,
} from './brokerJobV1.js';
import {
    BrokerEventWorkflowTriggerV1Schema, BrokerPermissionPublicKeyV1Schema, BrokerWebhookVerifierEndpointV1Schema,
} from './brokerPermissionReferenceV1.js';
export {
    BrokerEventWorkflowTriggerV1Schema, BrokerPermissionPublicKeyV1Schema, type BrokerEventWorkflowTriggerV1,
} from './brokerPermissionReferenceV1.js';

export const BROKER_PERMISSIONS_PATH_V1 = '/v1/private/broker/permissions';
export const BROKER_WITHDRAW_PERMISSION_PATH_V1 = '/v1/private/broker/permissions/withdraw';
export const HOME_BROKER_PERMISSIONS_PATH_V1 = '/v1/broker/permissions';
export const HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1 = '/v1/broker/permissions/withdraw';

const fixedBytes = (size: number) => z.string().check(z.refine(value => decodeCanonicalBase64UrlFixedLength(value, size) !== null));
const signature = () => fixedBytes(ACCOUNT_ML_DSA_65_SIGNATURE_BYTES);
const scope = () => z.pick(BrokerPressV1Schema, { v: true, brokerId: true, homeId: true });
const timestamp = DeploymentTimestampV1Schema;

export { BrokerPermissionRefV1Schema, type BrokerPermissionRefV1 } from './brokerJobV1.js';

export const BrokerPermissionKeyChangeDetailsV1Schema = lazyZodSchema(() => z.strictObject({
    previousPermission: BrokerPermissionRefV1Schema,
}));

const scheduledSubject = () => z.strictObject({
    kind: z.literal('schedule'),
    requester: BrokerPressV1Schema.shape.requester,
    automationId: BrokerPressV1Schema.shape.requester.shape.accountId,
    triggerId: AutomationTriggerIdSchema,
    triggerRevision: AutomationTriggerRevisionSchema,
    schedule: AutomationScheduleSchema,
});

const personSubject = () => z.strictObject({
    kind: z.literal('person'),
    rule: z.literal('entry_hosted_operations'),
    teamId: TeamIdSchema,
    resourceId: z.string().check(z.minLength(1)),
    accountId: BrokerPressV1Schema.shape.requester.shape.accountId,
    savedSecret: z.optional(z.strictObject({
        resourceId: DeploymentIdentifierV1Schema,
        resourceRevision: DeploymentRevisionV1Schema,
        name: PrivateLabelReadV1Schema,
    })),
    signingPublicKey: BrokerPermissionPublicKeyV1Schema,
});

const apiKeySubject = () => z.strictObject({
    kind: z.literal('apiKey'),
    rule: personSubject().shape.rule,
    accountId: personSubject().shape.accountId,
    signingPublicKey: personSubject().shape.signingPublicKey,
    tokenId: ApiTokenUuidV4Schema,
});
export type BrokerApiKeyPermissionSubjectV1 = z.output<ReturnType<typeof apiKeySubject>>;

const machineSubject = () => z.strictObject({
    kind: z.literal('machine'),
    binding: MachineInstallationBindingV1Schema,
});

export type BrokerMachinePermissionSubjectV1 = z.output<ReturnType<typeof machineSubject>>;
export type BrokerScheduledPermissionSubjectV1 = z.output<ReturnType<typeof scheduledSubject>>;
export type BrokerPersonPermissionSubjectV1 = z.output<ReturnType<typeof personSubject>>;

const permissionFields = () => ({
    ...scope().shape,
    permissionId: z.uuid(),
    ownerAccountId: BrokerPressV1Schema.shape.requester.shape.accountId,
    entries: BrokerPressV1Schema.shape.entries,
    replaces: z.optional(BrokerPermissionRefV1Schema),
    issuedAt: timestamp,
    startsAt: timestamp,
    withdrawalPublicKey: BrokerPermissionPublicKeyV1Schema,
    receiptPublicKey: BrokerPermissionPublicKeyV1Schema,
    sealedDelegateDigest: BrokerPressV1Schema.shape.inputDigest,
});

const privateAnalyticsAddress = () => z.strictObject({
    projectId: DeploymentIdentifierV1Schema,
    environmentId: DeploymentIdentifierV1Schema,
});
export const BrokerPrivateAnalyticsAddressV1Schema = lazyZodSchema(privateAnalyticsAddress);
export type BrokerPrivateAnalyticsAddressV1 = z.output<typeof BrokerPrivateAnalyticsAddressV1Schema>;

const scheduledPermission = () => z.strictObject({
    ...permissionFields(),
    subject: scheduledSubject(),
    entries: z.union([BrokerPressV1Schema.shape.entries, z.tuple([])]),
    privateAnalytics: z.optional(z.extend(BrokerPrivateAnalyticsAddressV1Schema, { signingPublicKey: BrokerPermissionPublicKeyV1Schema })),
    actions: z.array(z.strictObject({
        actionId: BrokerPressV1Schema.shape.actionId,
        rule: z.strictObject({ kind: z.literal('exact'), inputDigest: BrokerPressV1Schema.shape.inputDigest }),
    })).check(z.minLength(1), z.refine(actions => actions.every((action, index) =>
        index === 0 || actions[index - 1]!.actionId < action.actionId))),
    /** The exact acquire action digest binds the signed computer request. */
    computer: z.optional(z.strictObject({ renterSigningPublicKey: BrokerPermissionPublicKeyV1Schema })),
    endsAt: timestamp,
    /** The enrolling caller owns withdrawal of this scheduled permission's predecessor. */
    withdrawsPredecessor: z.optional(z.literal(true)),
});

const personPermission = () => z.strictObject({
    ...permissionFields(),
    subject: personSubject(),
    /** The entry owner explicitly grants this member paid Computer Start. */
    computerStart: z.optional(z.literal(true)),
});

const apiKeyPermission = () => z.strictObject({
    ...permissionFields(),
    subject: apiKeySubject(),
    entries: BrokerPressV1Schema.shape.entries.check(z.maxLength(1)),
    replaces: z.optional(z.never()),
});

const machinePermission = () => z.strictObject({
    ...permissionFields(),
    subject: machineSubject(),
    replaces: z.optional(z.never()),
    entries: BrokerPressV1Schema.shape.entries.check(z.maxLength(1)),
});

const repairPermission = () => z.strictObject({
    ...permissionFields(),
    subject: z.strictObject({
        kind: z.literal('repair'),
        actionId: z.literal(BROKER_MACHINE_REPAIR_AUTOMATIC_ACTION_ID_V1),
        machineId: z.string().check(z.minLength(1)),
        installationId: z.string().check(z.minLength(1)),
        target: BrokerMachineRepairTargetV1Schema,
        window: z.nullable(MaintenanceWindowV1Schema),
    }),
    entries: z.tuple([]),
});
export type BrokerRepairPermissionV1 = z.output<ReturnType<typeof repairPermission>>;
export const isBrokerRepairPermissionV1 = (permission: BrokerStandingPermissionV1): permission is BrokerRepairPermissionV1 =>
    permission.subject.kind === 'repair';

const validPermission = (permission: z.output<ReturnType<typeof scheduledPermission> | ReturnType<typeof personPermission> | ReturnType<typeof machinePermission> | ReturnType<typeof apiKeyPermission> | ReturnType<typeof repairPermission>>) =>
    permission.issuedAt <= permission.startsAt
    && (!('endsAt' in permission) || (permission.startsAt < permission.endsAt
        && (!permission.withdrawsPredecessor || permission.replaces !== undefined)
        && (permission.entries.length > 0 || permission.privateAnalytics !== undefined)
        && (!permission.privateAnalytics || (!permission.computer
            && permission.actions.length === 1 && permission.actions[0]?.actionId === HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1))))
    && (permission.subject.kind !== 'machine' || (permission.subject.binding.accountId === permission.ownerAccountId
        && permission.subject.binding.homeId === permission.homeId))
    && permission.permissionId !== permission.replaces?.permissionId
    && permission.withdrawalPublicKey !== permission.receiptPublicKey;

export const BrokerPermissionV1Schema = lazyZodSchema(() =>
    z.union([scheduledPermission(), personPermission(), machinePermission(), apiKeyPermission(), repairPermission()]).check(z.refine(validPermission)));
export type BrokerPermissionV1 = z.output<typeof BrokerPermissionV1Schema>;

export const BrokerEventPermissionV1Schema = lazyZodSchema(() => z.strictObject({
    ...permissionFields(),
    endsAt: z.optional(timestamp),
    subject: z.strictObject({
        kind: z.literal('event'),
        requester: BrokerPressV1Schema.shape.requester,
        verifierEntryDigest: BrokerPressV1Schema.shape.inputDigest,
        /** The verified installation of the pinned Home-owned GitHub App. */
        githubInstallationId: z.optional(z.string().check(z.regex(/^[1-9][0-9]*$/u))),
        endpoint: BrokerWebhookVerifierEndpointV1Schema,
        events: z.array(z.string().check(z.minLength(1))).check(z.minLength(1), z.refine(events =>
            events.every((event, index) => index === 0 || events[index - 1]! < event))),
        filter: z.record(z.string(), StrictJsonValueSchema),
        trigger: z.optional(BrokerEventWorkflowTriggerV1Schema),
        teamDeployment: z.optional(z.strictObject({
            teamId: personSubject().shape.teamId,
            resourceId: personSubject().shape.resourceId,
            repositoryId: DeploymentIdentifierV1Schema,
            permission: BrokerPermissionRefV1Schema,
            entryDigest: BrokerPressV1Schema.shape.inputDigest,
        })),
    }),
    actions: z.tuple([z.strictObject({
        actionId: BrokerPressV1Schema.shape.actionId,
        rule: z.strictObject({ kind: z.literal('event'), targetDigest: BrokerPressV1Schema.shape.inputDigest }),
    })]),
}).check(z.refine(permission => permission.issuedAt <= permission.startsAt
    && (permission.endsAt === undefined ? permission.subject.trigger !== undefined : permission.startsAt < permission.endsAt)
    && permission.permissionId !== permission.replaces?.permissionId
    && permission.withdrawalPublicKey !== permission.receiptPublicKey), z.refine(({ entries, subject }) =>
    entries.some(entry => entry.entryDigest === subject.verifierEntryDigest) === (subject.githubInstallationId === undefined)
    && (subject.githubInstallationId === undefined || subject.trigger !== undefined)
    && (!subject.teamDeployment || (subject.trigger !== undefined
        && subject.events.length === 1 && subject.events[0] === 'push'
        && typeof subject.filter.ref === 'string' && /^refs\/heads\/.+/u.test(subject.filter.ref)
        && subject.teamDeployment.entryDigest !== subject.verifierEntryDigest
        && entries.length === (subject.githubInstallationId === undefined ? 2 : 1)
        && entries.some(entry => entry.entryDigest === subject.teamDeployment!.entryDigest))))));
export type BrokerEventPermissionV1 = z.output<typeof BrokerEventPermissionV1Schema>;
export type BrokerStandingPermissionV1 = BrokerPermissionV1 | BrokerEventPermissionV1;

export function isBrokerMachinePermissionV1(permission: BrokerStandingPermissionV1): permission is
    Extract<BrokerPermissionV1, { subject: BrokerMachinePermissionSubjectV1 }> {
    return permission.subject.kind === 'machine';
}

export function isBrokerEventPermissionV1(permission: BrokerStandingPermissionV1): permission is BrokerEventPermissionV1 {
    return permission.subject.kind === 'event';
}

/** The owner's signing key changed and this permission was left out. Only the owner's current key allows it again. */
export const BROKER_PERMISSION_UNCONFIRMED_V1 = 'broker_permission_unconfirmed';
export const BROKER_PERMISSION_LIST_ANSWER_KIND_V1 = 'permission-list';
/** What the Broker holds under one signing key, before that key names its successor. */
export const BrokerPermissionListAnswerV1Schema = lazyZodSchema(() => z.strictObject({
    /** False when no entry, rental or permission would move: no signer change is needed. */
    holdsAnything: z.boolean(),
    /** The next signer change must be newer. */
    lastSignerChangeIssuedAt: z.nullable(timestamp),
    permissions: z.array(z.strictObject({
        permission: z.union([BrokerPermissionV1Schema, BrokerEventPermissionV1Schema]),
        permissionDigest: BrokerPermissionRefV1Schema.shape.permissionDigest,
        paused: z.boolean(),
        /** False when the body or its certificate names the former key. That permission continues only as a new one. */
        confirmable: z.boolean(),
    })),
}));
export type BrokerPermissionListAnswerV1 = z.output<typeof BrokerPermissionListAnswerV1Schema>;

export const SignedBrokerPermissionV1Schema = lazyZodSchema(() => z.strictObject({
    permission: BrokerPermissionV1Schema, signature: signature(),
}));
export type SignedBrokerPermissionV1 = z.output<typeof SignedBrokerPermissionV1Schema>;

export const BrokerPermissionEnrollmentV1Schema = lazyZodSchema(() =>
    z.extend(SignedBrokerPermissionV1Schema, {
        permission: z.union([BrokerPermissionV1Schema, BrokerEventPermissionV1Schema]),
        sealedDelegate: BrokerSealedSecretV1Schema,
        privateAnalyticsInput: z.optional(BrokerSealedSecretV1Schema),
    }).check(z.refine(({ permission, privateAnalyticsInput }) =>
        (!isBrokerEventPermissionV1(permission) && 'endsAt' in permission && permission.privateAnalytics !== undefined) === (privateAnalyticsInput !== undefined))));
export type BrokerPermissionEnrollmentV1 = z.output<typeof BrokerPermissionEnrollmentV1Schema>;

export const BrokerPersonPermissionEnrollmentV1Schema = lazyZodSchema(() => z.strictObject({
    permission: personPermission().check(z.refine(validPermission)),
    signature: signature(),
    sealedDelegate: BrokerSealedSecretV1Schema,
}));
export type BrokerPersonPermissionEnrollmentV1 = z.output<typeof BrokerPersonPermissionEnrollmentV1Schema>;
export const BrokerPersonPermissionBatchV1Schema = lazyZodSchema(() => z.strictObject({
    permissions: z.array(BrokerPersonPermissionEnrollmentV1Schema),
}));

export const BrokerScopedPermissionV1Schema = lazyZodSchema(() => z.extend(BrokerScopedAddressV1Schema, {
    permissionId: z.uuid(),
    entryDigest: BrokerPressV1Schema.shape.inputDigest,
    signingPublicKey: BrokerPermissionPublicKeyV1Schema,
    actions: z.array(BrokerPressV1Schema.shape.actionId).check(z.minLength(1), z.refine(actions =>
        actions.every((action, index) => index === 0 || actions[index - 1]! < action))),
}));
export type BrokerScopedPermissionV1 = z.output<typeof BrokerScopedPermissionV1Schema>;

export const BrokerMachinePermissionBatchV1Schema = lazyZodSchema(() => z.strictObject({
    machinePermissions: z.array(BrokerPermissionEnrollmentV1Schema).check(z.minLength(1), z.refine(enrollments =>
        enrollments.every(({ permission }) => isBrokerMachinePermissionV1(permission))
        && new Set(enrollments.map(({ permission }) => permission.permissionId)).size === enrollments.length)),
}));

export const BrokerPermissionAdmissionV1Schema = lazyZodSchema(() => z.union([
    BrokerPermissionEnrollmentV1Schema,
    BrokerMachinePermissionBatchV1Schema,
    z.strictObject({ scopedPermission: BrokerScopedPermissionV1Schema, signature: signature() }),
]));

/** The Home can attempt provider registration after publishing a Broker permission. */
export const HomeBrokerPermissionEnrollmentSuccessV1Schema = lazyZodSchema(() =>
  z.extend(BrokerPermissionEnrollmentSuccessV1Schema, {
    managedSep3415Webhook: z.optional(ManagedSep3415WebhookSaveResultV1Schema),
  }));

export const BrokerPermissionEnrollmentSuccessV1Schema = lazyZodSchema(() =>
    z.extend(BrokerPermissionRefV1Schema, { ok: z.literal(true) }));

export const BrokerPersonPermissionBatchResultV1Schema = lazyZodSchema(() => z.strictObject({
    ok: z.literal(true),
    results: z.array(z.union([
        z.strictObject({ status: z.union([z.literal(200), z.literal(201)]), body: BrokerPermissionEnrollmentSuccessV1Schema }),
        z.strictObject({ status: z.literal(403), body: ActionExecuteFailureSchema }),
    ])),
}));

export const BrokerMachinePermissionBatchSuccessV1Schema = lazyZodSchema(() => z.strictObject({
    ok: z.literal(true),
    permissions: z.array(BrokerPermissionRefV1Schema).check(z.minLength(1)),
}));


export const BrokerPermissionWithdrawalV1Schema = lazyZodSchema(() => z.extend(scope(), {
    ...BrokerPermissionRefV1Schema.shape,
    ownerAccountId: BrokerPressV1Schema.shape.requester.shape.accountId,
    issuedAt: timestamp,
}));
export type BrokerPermissionWithdrawalV1 = z.output<typeof BrokerPermissionWithdrawalV1Schema>;

export const SignedBrokerPermissionWithdrawalV1Schema = lazyZodSchema(() => z.strictObject({
    request: BrokerPermissionWithdrawalV1Schema, signature: signature(),
}));

const BrokerTeamPermissionEndV1Schema = lazyZodSchema(() => z.strictObject({
    kind: z.literal('team'),
    request: z.extend(scope(), {
        ...BrokerPermissionRefV1Schema.shape,
        ownerAccountId: BrokerPressV1Schema.shape.requester.shape.accountId,
        teamId: TeamIdSchema,
        memberAccountId: BrokerPressV1Schema.shape.requester.shape.accountId,
        actorAccountId: BrokerPressV1Schema.shape.requester.shape.accountId,
    }),
}));
export const BrokerPermissionEndRequestV1Schema = lazyZodSchema(() =>
    z.union([SignedBrokerPermissionWithdrawalV1Schema, BrokerTeamPermissionEndV1Schema]));

const withdrawalReceipt = () => z.extend(scope(), {
    ...BrokerPermissionRefV1Schema.shape,
    state: z.literal('withdrawn'),
});
export const BrokerPermissionWithdrawalReceiptV1Schema = lazyZodSchema(() => z.extend(withdrawalReceipt(), {
    receiptSignature: signature(),
}));
export type BrokerPermissionWithdrawalReceiptV1 = z.output<typeof BrokerPermissionWithdrawalReceiptV1Schema>;

export const BrokerScheduledJobV1Schema = lazyZodSchema(() => z.strictObject({
    occurrence: z.extend(scope(), {
        kind: z.literal('schedule'),
        permission: BrokerPermissionRefV1Schema,
        ownerAccountId: BrokerPressV1Schema.shape.requester.shape.accountId,
        actionId: BrokerPressV1Schema.shape.actionId,
        scheduledFor: timestamp,
    }),
    input: StrictJsonValueSchema,
    rentalRouting: z.optional(BrokerRentalRoutingV1Schema),
    runtime: z.optional(StrictJsonValueSchema),
}));
export type BrokerScheduledJobV1 = z.output<typeof BrokerScheduledJobV1Schema>;
export const BrokerRepairJobInputV1Schema = lazyZodSchema(() => z.pick(repairPermission().shape.subject, {
    machineId: true, installationId: true,
}));
const brokerRentalEventOccurrence = () => z.extend(scope(), {
    kind: z.literal('event'),
    actionId: z.literal(MANAGED_ACQUIRE_ACTION_ID_V1),
    ownerAccountId: BrokerPressV1Schema.shape.requester.shape.accountId,
    permission: BrokerPermissionRefV1Schema,
    trigger: BrokerEventWorkflowTriggerV1Schema,
    eventId: BrokerPressV1Schema.shape.inputDigest,
    verifiedAt: timestamp,
    occurredAt: timestamp,
    overlapPolicy: AutomationOverlapPolicyV1Schema,
    sealedEvidence: BrokerSealedSecretV1Schema,
});
type BrokerRentalEventOccurrenceV1 = z.output<ReturnType<typeof brokerRentalEventOccurrence>>;

export const BrokerRentalEventProofV1Schema = lazyZodSchema(() => z.strictObject({
    occurrence: brokerRentalEventOccurrence(),
    signature: signature(),
}));
export type BrokerRentalEventProofV1 = z.output<typeof BrokerRentalEventProofV1Schema>;

export const BrokerRentalEventJobV1Schema = lazyZodSchema(() => z.extend(BrokerRentalEventProofV1Schema, {
    input: StrictJsonValueSchema,
    rentalRouting: BrokerRentalRoutingV1Schema,
}));
export type BrokerRentalEventJobV1 = z.output<typeof BrokerRentalEventJobV1Schema>;

export function createBrokerRentalEventSigningInputV1(occurrence: BrokerRentalEventOccurrenceV1): Uint8Array {
    return new TextEncoder().encode(createCanonicalJsonSigningInput({
        domain: 'happier:broker:rental-event-admission:v1', occurrence,
    }));
}

export function deriveBrokerRentalEventIdsV1({ homeId, ownerAccountId, trigger, eventId, brokerId }: BrokerRentalEventOccurrenceV1) {
    const source = createCanonicalJsonSigningInput([brokerId, trigger.automationId, trigger.triggerId, eventId]);
    return {
        operationId: derivePrivateBrokerOccurrenceIdV1('happier:broker:rental-event:v1', homeId, ownerAccountId, source, 0),
        runId: derivePrivateBrokerOccurrenceIdV1('happier:broker:rental-event-run:v1', homeId, ownerAccountId, source, 0),
    };
}

export const BrokerPersonJobV1Schema = lazyZodSchema(() => z.strictObject({
    press: z.strictObject({ request: BrokerPressV1Schema, signature: signature() }),
    permission: BrokerPermissionRefV1Schema,
    teamId: z.string().check(z.minLength(1)),
    resourceId: z.string().check(z.minLength(1)),
    sealedInput: BrokerSealedSecretV1Schema,
}));
export type BrokerPersonJobV1 = z.output<typeof BrokerPersonJobV1Schema>;
export const BrokerPersonJobInputV1Schema = lazyZodSchema(() => z.strictObject({
    input: StrictJsonValueSchema,
    answerKey: fixedBytes(32),
}));
export const BrokerPersonJobSealedAnswerV1Schema = lazyZodSchema(() => z.strictObject({
    sealedAnswer: z.string().check(z.minLength(1)),
}));
export const BROKER_PERSON_JOB_ANSWER_KIND_V1 = 'person-job';
/** The only empty-entry press; private Broker JSON jobs dispatch it before the generic job parser. */
export const BrokerDataViewDeliverySchedulePressJobV1Schema = lazyZodSchema(() => z.strictObject({
    press: SignedBrokerDataViewDeliverySchedulePressV1Schema,
    input: BrokerDataViewDeliveryInputV1Schema,
}));
export type BrokerDataViewDeliverySchedulePressJobV1 = z.output<typeof BrokerDataViewDeliverySchedulePressJobV1Schema>;
export { BrokerDataViewDeliveryReadingAnswerV1Schema as BrokerDataViewDeliverySchedulePressAnswerV1Schema }
    from '../dataViews/brokerDataViewDeliveryReadingV1.js';
export type BrokerDataViewDeliverySchedulePressAnswerV1 = z.output<typeof BrokerDataViewDeliveryReadingAnswerV1Schema>;
export const BrokerDataViewDeliverySchedulePressResultV1Schema = lazyZodSchema(() => z.union([
    z.strictObject({ reading: WorkflowPublicCheckReadingV1Schema, sealedReading: BrokerDataViewManualSealedReadingV1Schema }),
    z.strictObject({ reading: WorkflowCheckReadingV1Schema, sealedReading: z.optional(z.never()) }),
]));
export type BrokerDataViewDeliverySchedulePressResultV1 = z.output<typeof BrokerDataViewDeliverySchedulePressResultV1Schema>;
export const BROKER_DATA_VIEW_DELIVERY_SCHEDULE_PRESS_ANSWER_KIND_V1 = 'data-view-delivery-schedule-press';
export const BrokerJobRequestWithScheduleV1Schema = lazyZodSchema(() => z.union([BrokerJobV1Schema, BrokerScheduledJobV1Schema]));
export const BrokerJobSubmissionV1Schema = lazyZodSchema(() =>
    z.union([BrokerJobRequestWithScheduleV1Schema, BrokerPersonJobV1Schema, BrokerRentalEventJobV1Schema]));

export const BROKER_BUILD_LOG_READ_PATH_V1 = '/v1/private/broker/deployments/build-log';
export const BROKER_BUILD_LOG_ANSWER_KIND_V1 = 'deployment-build-log';

const buildLogOwnerRequest = lazyZodSchema(() => z.strictObject({
    ...scope().shape,
    accountId: BrokerPressV1Schema.shape.requester.shape.accountId,
    issuedAt: timestamp, expiresAt: timestamp,
    selection: DeploymentStageLogsReadInputV1Schema,
}));
type BuildLogOwnerRequest = z.output<typeof buildLogOwnerRequest>;
const buildLogReader = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({
        kind: z.literal('owner'), request: buildLogOwnerRequest, signature: signature(), sealedInput: BrokerSealedSecretV1Schema,
    }),
    z.strictObject({ kind: z.literal('person'), job: BrokerPersonJobV1Schema }),
]));
export const DeploymentHostedBuildLogHttpInputV1Schema = lazyZodSchema(() => z.extend(DeploymentStageLogsReadInputV1Schema, {
    brokerRead: z.optional(buildLogReader),
}));
export type DeploymentHostedBuildLogHttpInputV1 = z.output<typeof DeploymentHostedBuildLogHttpInputV1Schema>;
export const BrokerBuildLogReadV1Schema = lazyZodSchema(() => z.strictObject({
    reader: buildLogReader,
    selection: DeploymentStageLogsReadInputV1Schema,
    original: z.union([BrokerJobV1Schema, BrokerPersonJobV1Schema,
        z.strictObject({ operationId: DeploymentIdentifierV1Schema })]),
}));
export type BrokerBuildLogReadV1 = z.output<typeof BrokerBuildLogReadV1Schema>;
export const BrokerBuildLogAnswerKeyV1Schema = lazyZodSchema(() => z.strictObject({ answerKey: fixedBytes(32) }));
export const BrokerBuildLogReadSuccessV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
    ok: z.literal(true), sealedAnswer: z.string().check(z.minLength(1)),
})));

export function createBrokerBuildLogSealContextV1(request: BuildLogOwnerRequest, keyId: string): Uint8Array {
    return canonicalBytes({ domain: 'happier:broker:build-log-operand:v1', request, keyId });
}

export function createBrokerBuildLogSigningInputV1(request: BuildLogOwnerRequest, sealedInput: BrokerSealedSecretV1): Uint8Array {
    return canonicalBytes({ domain: 'happier:broker:build-log-read:v1', request,
        sealedInputDigest: computeBrokerSealedSecretDigestV1(sealedInput) });
}

export function computeBrokerBuildLogAnswerBindingV1(signature: string): string {
    return computeCanonicalDomainSeparatedDigest('happier:broker:build-log-answer:v1', [signature]);
}

export function readBrokerBuildLogReaderAddressV1(reader: z.output<typeof buildLogReader>) {
    if (reader.kind === 'owner') return { accountId: reader.request.accountId, homeId: reader.request.homeId };
    const { request } = reader.job.press;
    if (request.actionId === DEPLOYMENT_LOGS_READ_ACTION_ID_V1 && request.requester.sessionId === null
        && request.schedulePermission === undefined) {
        return { accountId: request.requester.accountId, homeId: request.homeId };
    }
}

const encoder = new TextEncoder();
const canonicalBytes = (value: unknown) => encoder.encode(createCanonicalJsonSigningInput(value));

export function createBrokerPersonPressSigningInputV1(
    request: BrokerPressV1, permission: BrokerPermissionRefV1, sealedInput: BrokerSealedSecretV1,
): Uint8Array {
    return canonicalBytes({
        domain: 'happier:broker:delegated-press:v1', request, permission,
        sealedInputDigest: computeBrokerSealedSecretDigestV1(sealedInput),
    });
}

export function createBrokerPersonInputContextV1(request: BrokerPressV1, keyId: string): Uint8Array {
    return canonicalBytes({ domain: 'happier:broker:person-operand:v1', request, keyId });
}

export function createBrokerPermissionSigningInputV1(permission: BrokerStandingPermissionV1 | BrokerScopedPermissionV1): Uint8Array {
    return canonicalBytes({ domain: 'happier:broker:permission:v1', permission });
}

export function computeBrokerPermissionDigestV1(permission: BrokerStandingPermissionV1 | BrokerScopedPermissionV1): string {
    return computeCanonicalDomainSeparatedDigest('happier:broker:permission-digest:v1', [createBrokerPermissionSigningInputV1(permission)]);
}

export function createBrokerPermissionDelegateContextV1(permission: Omit<BrokerStandingPermissionV1, 'sealedDelegateDigest'>, keyId: string): Uint8Array {
    return canonicalBytes({ domain: 'happier:broker:permission-delegate:v1', permission, keyId });
}

export function computeBrokerPermissionDelegateDigestV1({ keyId, ciphertext }: BrokerSealedSecretV1): string {
    return computeCanonicalDomainSeparatedDigest('happier:broker:permission-delegate-digest:v1', [keyId, ciphertext]);
}

export function createBrokerPermissionWithdrawalSigningInputV1(request: BrokerPermissionWithdrawalV1): Uint8Array {
    return canonicalBytes({ domain: 'happier:broker:permission-withdrawal:v1', request });
}

export function createBrokerPermissionWithdrawalReceiptSigningInputV1(receipt: Omit<BrokerPermissionWithdrawalReceiptV1, 'receiptSignature'>): Uint8Array {
    return canonicalBytes({ domain: 'happier:broker:permission-withdrawal-receipt:v1', receipt });
}
