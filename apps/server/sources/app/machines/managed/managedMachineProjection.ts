import { HOSTED_BOOTSTRAP_LOGIN_RETIREMENT } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { isManagedPowerAsleepV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';
import * as z from 'zod/mini';

import { MANAGED_POWER_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { LRUTtlMap } from '@/utils/collections/lru';
import { lazyDefinition } from '@happier-dev/protocol/lazyZodSchema';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { ManagedMachineFullV1Schema, ManagedOpaqueMachineSetupStateV1Schema, ManagedOpaquePresetMachineV1Schema,
    type ManagedMachineV1, type ManagedMachineFullV1, type ManagedOpaquePresetMachineV1, type ManagedControllerV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ManagedOpaquePresetObservationV1Schema, SharedSavedSecretRefV1Schema } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { deriveManagedDevcontainerChildProjectionV1 } from '@happier-dev/protocol/machines/managed/devcontainerV1';
import { ManagedMachinePresetContentV1Schema, ManagedMachinePresetEnvelopeV1Schema, type ManagedMachinePresetEnvelopeV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { WorkflowRunEndEffectV1Schema, type ManagedMachinePresetV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { RetentionV1Schema, type RetentionV1 } from '@happier-dev/protocol/machines/managed/retentionV1';
import type { ManagedDeclaration, StoredManagedAdmission, StoredManagedMachine } from './managedRows';

/**
 * The outer mode is the author-admitted persistence binding.  The inner tag is
 * transport shape only: accepting it as the mode would let a reader infer a
 * different authority after an Account-mode change.
 */
export type StoredOpaquePresetLaunch = ManagedMachinePresetEnvelopeV1 & Readonly<{
    contentEncryptionMode: 'plain' | 'e2ee';
    stopWhenQuiet?: boolean;
    workflowRunEndEffect?: ManagedMachinePresetV1['workflowRunEndEffect'];
}>;

const StoredPresetEnvelopeSchema = lazyDefinition(() => z.extend(ManagedMachinePresetEnvelopeV1Schema, {
    stopWhenQuiet: z.optional(z.boolean()),
    workflowRunEndEffect: z.optional(WorkflowRunEndEffectV1Schema),
}));

function requireStoredPresetMode(contentEncryptionMode: 'plain' | 'e2ee', content: ManagedMachinePresetEnvelopeV1['content']): void {
    if ((contentEncryptionMode === 'plain') !== (content.t === 'plain')) {
        throw new Error('Stored opaque preset content mode does not match its persisted binding');
    }
}

/** Presence selects the current carrier even when malformed; never downgrade it to legacy raw. */
export function hasStoredOpaquePresetEnvelope(value: unknown): boolean {
    return value !== null && typeof value === 'object'
        && ('contentEncryptionMode' in value || 'content' in value || 'recipients' in value);
}

export function isStoredOpaquePresetMachine<Row extends Pick<StoredManagedMachine, 'presetId' | 'launch'>>(row: Row): row is Row & { presetId: string } {
    return row.presetId !== null && hasStoredOpaquePresetEnvelope(row.launch);
}

export function readStoredOpaquePresetLaunch(value: unknown): StoredOpaquePresetLaunch {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error('Expected stored opaque preset launch');
    }
    const { contentEncryptionMode, ...envelope } = value as Readonly<Record<string, unknown>>;
    if (contentEncryptionMode !== 'plain' && contentEncryptionMode !== 'e2ee') {
        throw new Error('Expected persisted opaque preset content mode');
    }
    const parsed = StoredPresetEnvelopeSchema.parse(envelope);
    requireStoredPresetMode(contentEncryptionMode, parsed.content);
    return { contentEncryptionMode, ...parsed };
}

/** Project a retained pre-opaque raw preset row as plain opaque content; malformed envelopes still fail closed. */
export function readStoredPresetLaunch(row: Readonly<{ name: string; launch: unknown; setup?: unknown }>): StoredOpaquePresetLaunch {
    if (hasStoredOpaquePresetEnvelope(row.launch)) return readStoredOpaquePresetLaunch(row.launch);
    if (row.launch !== null && (typeof row.launch !== 'object' || Array.isArray(row.launch))) {
        throw new Error('Expected stored opaque preset launch');
    }
    const { controllerPoolId, controllerDisplayName, ...launch } = (row.launch ?? {}) as Readonly<Record<string, unknown>>;
    if (controllerPoolId !== undefined && typeof controllerPoolId !== 'string') {
        throw new Error('Expected stored opaque preset launch');
    }
    const launchName = typeof launch.name === 'string' ? launch.name.trim() : '';
    const name = row.name.trim() || launchName;
    const parsed = ManagedMachinePresetContentV1Schema.safeParse({
        v: 1,
        name,
        ...(row.launch === null ? {} : { launch }),
        ...(row.setup !== undefined && row.setup !== null ? { setup: row.setup } : {}),
        ...(controllerDisplayName === undefined ? {} : { controllerDisplayName }),
    });
    if (!parsed.success) throw new Error('Expected stored opaque preset launch');
    return storeOpaquePresetLaunch({
        contentEncryptionMode: 'plain',
        recipients: [],
        content: { t: 'plain', v: parsed.data },
        ...(controllerPoolId === undefined ? {} : { controllerPoolId }),
    });
}

/** The Account-owned allocation was written by storeOpaquePresetLaunch. Check its mode before disclosure. */
export function readAdmittedOpaquePresetLaunch(value: unknown): StoredOpaquePresetLaunch {
    const launch = value as StoredOpaquePresetLaunch | null;
    if (launch?.contentEncryptionMode !== 'plain' && launch?.contentEncryptionMode !== 'e2ee') {
        throw new Error('Expected persisted opaque preset content mode');
    }
    const tag = launch.content?.t;
    if (tag !== 'plain' && tag !== 'encrypted') throw new Error('Expected stored opaque preset content');
    requireStoredPresetMode(launch.contentEncryptionMode, launch.content);
    return launch;
}

export function storeOpaquePresetLaunch(input: Readonly<{
    contentEncryptionMode: 'plain' | 'e2ee';
    content: ManagedMachinePresetEnvelopeV1['content'];
    recipients: ManagedMachinePresetEnvelopeV1['recipients'];
    controllerPoolId?: ManagedMachinePresetEnvelopeV1['controllerPoolId'];
    stopWhenQuiet?: boolean;
    workflowRunEndEffect?: ManagedMachinePresetV1['workflowRunEndEffect'];
}>): StoredOpaquePresetLaunch {
    const envelope = StoredPresetEnvelopeSchema.parse({
        content: input.content,
        recipients: input.recipients,
        ...(input.controllerPoolId === undefined ? {} : { controllerPoolId: input.controllerPoolId }),
        ...(input.stopWhenQuiet === undefined ? {} : { stopWhenQuiet: input.stopWhenQuiet }),
        ...(input.workflowRunEndEffect === undefined ? {} : { workflowRunEndEffect: input.workflowRunEndEffect }),
    });
    requireStoredPresetMode(input.contentEncryptionMode, envelope.content);
    return { contentEncryptionMode: input.contentEncryptionMode, ...envelope };
}

/** The persisted pair is absent for Account-controlled cloud resources. */
export function readManagedController(row: Readonly<{ controllerMachineId: string | null; controllerInstallationId: string | null }>): ManagedControllerV1 | undefined {
    return row.controllerMachineId && row.controllerInstallationId
        ? { machineId: row.controllerMachineId, installationId: row.controllerInstallationId } : undefined;
}

/** Server-owned JSON written only after acquire/control/policy or native-result admission.
 * Carry those admitted types rather than re-admitting every retained request on reads.
 * Historical acquisitions preserve the absence of enrollment identity.
 */
export function readManagedAdmissionState(value: unknown): StoredManagedAdmission {
    return value as StoredManagedAdmission;
}

export function readManagedBrokerRental(admitted: StoredManagedAdmission) {
    return admitted.computeInput && 'brokerRental' in admitted.computeInput ? admitted.computeInput.brokerRental : undefined;
}

/** Wake of a retained Broker rental is a signed control by its original renter. */
export function readSignedManagedBrokerRentalWake(admitted: StoredManagedAdmission) {
    const rental = admitted.brokerRentalAnswer && readManagedBrokerRental(admitted);
    return rental?.input.retention.kind === 'computer' ? rental : undefined;
}

export function readManagedRentalWakeOwner(row: Pick<StoredManagedMachine, 'admittedInput'>): string | undefined {
    return readSignedManagedBrokerRentalWake(readManagedAdmissionState(row.admittedInput))?.press.request.requester.accountId;
}

/** Persisted fields consumed by the checked Machine projections. */
export const managedMachineProjectionSelect = {
    id: true, homeId: true, custodianAccountId: true, controllerMachineId: true,
    controllerInstallationId: true, admittedInput: true, presetId: true, presetRevision: true,
    presetConfigurationRevision: true, presetSetupRevision: true, launch: true, reviewedFacts: true,
    machineSetup: true, allocation: true, creationState: true, resource: true,
    nativeOperationRef: true, recovery: true, bootstrapCredentialRef: true, enrolledMachineId: true,
    desired: true, desiredWhen: true, desiredAfterMs: true, intentRevision: true, archivedAt: true,
    retention: true, wakeOnAcceptedMessage: true, observation: true, cleanup: true,
} satisfies Partial<Record<keyof StoredManagedMachine, true>>;
type ManagedMachineProjectionRow = Pick<StoredManagedMachine, keyof typeof managedMachineProjectionSelect>;

/** Home owns a controllerless Broker-funded row's Start, Stop, Delete and Cancel, with or without a Broker receipt. */
export function hasManagedHomeLifecycle(row: Pick<StoredManagedMachine, 'controllerMachineId'>, admitted: Pick<StoredManagedAdmission, 'privateProvisionBroker' | 'homeFunding'>): boolean {
    return row.controllerMachineId === null && (admitted.privateProvisionBroker !== undefined || admitted.homeFunding !== undefined);
}

/** Home alone runs a controllerless preset computer: funded, or created with a provider key its owner let the Home use. */
export function isHomeRunManagedMachine(row: Pick<StoredManagedMachine, 'controllerMachineId' | 'presetId' | 'bootstrapCredentialRef' | 'admittedInput' | 'launch'>): boolean {
    if (row.controllerMachineId !== null || row.presetId === null) return false;
    return hasManagedHomeLifecycle(row, readManagedAdmissionState(row.admittedInput))
        || isHomeProvidedMachine(row)
        || (row.bootstrapCredentialRef as { kind?: unknown } | null)?.kind === 'shared_resource';
}

/** What opens the provider for a computer the Home runs: the Home's own key, or the one its owner let the Home use. */
export type HostedCredentialRef = Readonly<{ kind: 'home' } | { kind: 'saved_secret'; resourceId: string; resourceRevision: number }>;
export function readHostedCredentialRef(row: Pick<StoredManagedMachine, 'bootstrapCredentialRef'> & Parameters<typeof isHomeProvidedMachine>[0]): HostedCredentialRef | undefined {
    if (isHomeProvidedMachine(row)) return { kind: 'home' };
    const ref = SharedSavedSecretRefV1Schema.safeParse(row.bootstrapCredentialRef).data;
    return ref?.resourceRevision === undefined ? undefined
        : { kind: 'saved_secret', resourceId: ref.resourceId, resourceRevision: ref.resourceRevision };
}

/** The Home pays for this one and made it with one of its own providers. */
export function isHomeProvidedMachine(row: Pick<StoredManagedMachine, 'launch'> & Partial<Pick<StoredManagedMachine, 'admittedInput'>>): boolean {
    if (row.admittedInput != null && readManagedAdmissionState(row.admittedInput).homeFunding) return true;
    const launch = row.launch as { content?: { t?: unknown; v?: { funding?: { kind?: unknown } } } } | null;
    return launch?.content?.t === 'plain' && launch.content.v?.funding?.kind === 'home';
}

/** The Home funds both its own provider launches and computers made through the Broker. */
export function isFundedHostedMachine(row: Pick<StoredManagedMachine, 'admittedInput' | 'launch'>): boolean {
    return readManagedAdmissionState(row.admittedInput).privateProvisionBroker !== undefined || isHomeProvidedMachine(row);
}

export function isManagedMachineObservedAsleep(row: Pick<StoredManagedMachine, 'observation'>): boolean {
    return isManagedPowerAsleepV1((row.observation as { power?: unknown } | null)?.power);
}

/** The Home can start a computer it runs only when it can read which one it is: from plain content, or with the key it holds for one it made for a Run of an encrypted Account. */
export function canHomeStartManagedMachine(row: Parameters<typeof isHomeRunManagedMachine>[0]): boolean {
    return isHomeRunManagedMachine(row) && (hasManagedHomeLifecycle(row, readManagedAdmissionState(row.admittedInput))
        || (row.launch as { contentEncryptionMode?: unknown } | null)?.contentEncryptionMode === 'plain'
        || readManagedAdmissionState(row.admittedInput).hostedTeardownCopyDataKeySealed !== undefined);
}

/** An enrolled computer's saved Start is ready for the Home's owner-key sweep. */
export function isHomeManagedStartUnderway(row: Parameters<typeof canHomeStartManagedMachine>[0] & Pick<StoredManagedMachine,
    'controllerInstallationId' | 'enrolledMachineId' | 'creationState' | 'archivedAt' | 'allocation' | 'cleanup'
    | 'desired' | 'desiredWhen' | 'observation'>): boolean {
    const observation = row.observation as { availability?: unknown; storage?: unknown } | null;
    const { currentAdmission, homeCreation } = readManagedAdmissionState(row.admittedInput);
    return row.desired === 'start' && row.desiredWhen === 'now' && row.archivedAt === null && row.cleanup === null
        && row.creationState === 'active' && row.allocation === 'bound' && row.enrolledMachineId !== null
        && row.controllerInstallationId === null && observation?.availability === 'present' && observation.storage !== 'lost'
        && isManagedMachineObservedAsleep(row) && canHomeStartManagedMachine(row) && !isFundedHostedMachine(row)
        // A Run claiming a parked computer also saves start/now, but owns that start itself.
        && !homeCreation?.pending && currentAdmission?.kind === 'control'
        && currentAdmission.request.action === MANAGED_POWER_SET_ACTION_ID_V1;
}

/** The Home's own worker deletes these, so whoever asks for it leaves the provider to the Home. */
export function doesHomeDeleteManagedMachine(row: Parameters<typeof canHomeStartManagedMachine>[0]): boolean {
    const admitted = readManagedAdmissionState(row.admittedInput);
    return hasManagedHomeLifecycle(row, admitted) || canHomeStartManagedMachine(row) || admitted.homeCreation !== undefined;
}

const StoredManagedRetentionSchema = createStoredReadSchema(RetentionV1Schema);

export function readStoredManagedRetention(value: unknown): RetentionV1 {
    return StoredManagedRetentionSchema.parse(value);
}

/** The ended scope activates the ordinary unused/drain policy for this computer. */
export function projectManagedEffectiveRetention(
    row: Pick<StoredManagedMachine, 'admittedInput' | 'retention'>,
    { creationScopeRetention: scope } = readManagedAdmissionState(row.admittedInput),
): RetentionV1 {
    return scope?.endedAt === undefined
        ? readStoredManagedRetention(row.retention)
        : { kind: 'unused', afterMs: scope.afterMs ?? 0, effect: scope.effect };
}

/** Resolve the opt-in only for an unadmitted direct Workflow placement. */
export function resolveWorkflowRunPresetMachine(preset: Pick<StoredOpaquePresetLaunch, 'workflowRunEndEffect'> | undefined, runId: string | undefined) {
    const effect = preset?.workflowRunEndEffect;
    return runId && effect ? { runId, effect } : null;
}

function projectManagedMachineStructural(row: ManagedMachineProjectionRow) {
    const admission = readManagedAdmissionState(row.admittedInput);
    const submitted = admission.submittedEffect;
    const enrollmentIdentity = admission.computeInput?.enrollmentIdentity;
    const controller = readManagedController(row);
    const structural = {
        id: row.id, homeId: row.homeId, custodianAccountId: row.custodianAccountId,
        ...(admission.enrollmentAccountId ? { enrollmentAccountId: admission.enrollmentAccountId } : {}),
        ...(admission.guestCli ? { guestCli: admission.guestCli } : {}),
        ...(admission.acquisitionMode ? { acquisitionMode: admission.acquisitionMode } : {}),
        ...(row.presetId && row.presetRevision !== null ? { preset: {
            id: row.presetId,
            revision: row.presetRevision,
            ...(row.presetConfigurationRevision === null ? {} : { configurationRevision: row.presetConfigurationRevision }),
            ...(row.presetSetupRevision === null ? {} : { setupRevision: row.presetSetupRevision }),
        } } : {}),
        ...(controller ? { controller } : {}),
        allocation: row.allocation, creationState: row.creationState,
        ...(row.bootstrapCredentialRef !== null ? { bootstrapCredentialRef: row.bootstrapCredentialRef } : {}),
        ...(admission.bootstrapInstalled ? { bootstrapInstalled: admission.bootstrapInstalled } : {}),
        ...(row.enrolledMachineId !== null ? { enrolledMachineId: row.enrolledMachineId } : {}),
        desired: row.desired, desiredWhen: row.desiredWhen,
        ...(row.desiredAfterMs !== null ? { desiredAfterMs: Number(row.desiredAfterMs) } : {}),
        intentRevision: row.intentRevision,
        ...(submitted ? { submittedNativeEffect: { intentRevision: submitted.expectedIntentRevision, requestId: submitted.requestId,
            intent: submitted.intent, controller: submitted.controller,
            ...(submitted.reviewedEffectDigest ? { reviewedEffectDigest: submitted.reviewedEffectDigest } : {}) } } : {}),
        ...(row.archivedAt !== null ? { archivedAt: row.archivedAt.getTime() } : {}),
        ...(admission.hostedLifecycle ? { hostedLifecycle: admission.hostedLifecycle } : {}),
        retention: projectManagedEffectiveRetention(row, admission),
        wakeOnAcceptedMessage: admission.creationScopeRetention?.endedAt !== undefined && admission.creationScopeRetention.effect === 'delete'
            ? false : row.wakeOnAcceptedMessage,
        ...(admission.workflowRunId ? { workflowRunId: admission.workflowRunId } : {}),
        ...(admission.creationScopeRetention ? { creationScopeRetention: admission.creationScopeRetention } : {}),
        ...(row.cleanup !== null ? { cleanup: row.cleanup } : {}),
    };
    const homeStop = hasManagedHomeLifecycle(row, admission);
    // Home, not sealed content, holds a funded row's native identity: the Broker receipt it verified at enrollment, or what its own provider made.
    const brokerResult = admission.privateProvisionBroker?.receipt?.nativeResult;
    const fundedResource = !homeStop || row.allocation !== 'bound' ? undefined
        : brokerResult?.kind === 'bound' ? brokerResult.resource : admission.homeResource;
    return { structural, enrollmentIdentity, workspaceAttachment: admission.workspaceAttachment, homeStop,
        homeCreation: admission.homeCreation,
        startRefusal: admission.refusedStart?.intentRevision === row.intentRevision ? admission.refusedStart.errorCode : undefined,
        ...(fundedResource ? { fundedResource } : {}) };
}

// Retain at most 2 MiB of declaration text (including the parsed projection).
// Larger declarations still use the same stored reader on every call.
const reviewedProvisioners = new LRUTtlMap<string, string>({ maxSize: 16 });
const maxReviewedProvisionerEntryCodeUnits = 64 * 1024;

const managedMachineFullReadSchema = lazyDefinition(() => {
    const reviewedFacts = ManagedMachineFullV1Schema.shape.reviewedFacts.def.innerType;
    const provisioner = createStoredReadSchema(reviewedFacts.shape.provisioner.def.innerType);
    return createStoredReadSchema(z.safeExtend(ManagedMachineFullV1Schema, {
        reviewedFacts: z.optional(z.safeExtend(reviewedFacts, {
            provisioner: z.optional(z.transform((value: z.input<typeof provisioner>, context) => {
                // These declarations come from a Prisma JSON column. The exact
                // text retains member order and is independent of row identity.
                let key: string | undefined;
                try { key = JSON.stringify(value); } catch { /* Use the canonical parser. */ }
                const cached = key === undefined ? undefined : reviewedProvisioners.get(key);
                if (cached !== undefined) return JSON.parse(cached) as z.output<typeof provisioner>;

                const parsed = provisioner.safeParse(value);
                if (!parsed.success) {
                    for (const issue of parsed.error.issues) {
                        context.issues.push({ ...issue, input: value } as z.core.$ZodRawIssue);
                    }
                    return z.NEVER;
                }
                if (key !== undefined && key.length < maxReviewedProvisionerEntryCodeUnits) {
                    const projection = JSON.stringify(parsed.data);
                    if (key.length + projection.length <= maxReviewedProvisionerEntryCodeUnits) {
                        reviewedProvisioners.set(key, projection);
                    }
                }
                return parsed.data;
            })),
        })),
    }));
});

/** Compose a raw snapshot. The owning Account's admitted one-off inventory can use it directly. */
export function projectManagedMachineFull(row: ManagedMachineProjectionRow, admission?: 'owned-inventory'): ManagedMachineFullV1 {
    const { structural, enrollmentIdentity, workspaceAttachment, startRefusal } = projectManagedMachineStructural(row);
    const storedReviewedFacts = row.reviewedFacts as (Omit<NonNullable<ManagedMachineFullV1['reviewedFacts']>, 'provisioner'> & {
        provisioner?: ManagedDeclaration['provisioner'] | Pick<ManagedDeclaration, 'provisioner'>;
    }) | null;
    const storedProvisioner = storedReviewedFacts?.provisioner;
    // Bound reports once stored the server's lookup wrapper around the admitted declaration.
    const reviewedFacts = storedProvisioner && 'provisioner' in storedProvisioner
        ? { ...storedReviewedFacts, provisioner: storedProvisioner.provisioner }
        : storedReviewedFacts;
    const resource = row.resource === null ? undefined : row.resource as ManagedMachineFullV1['resource'];
    const controller = structural.controller;
    const devcontainerChild = controller ? deriveManagedDevcontainerChildProjectionV1({ managedMachineId: row.id,
        controllerMachineId: controller.machineId, enrolledMachineId: row.enrolledMachineId ?? undefined, resource }) : undefined;
    const projection = {
        ...structural,
        ...(structural.preset ? { preset: { ...structural.preset, contentEncryptionMode: 'plain' } } : {}),
        ...(enrollmentIdentity ? { enrollmentIdentity } : {}),
        ...(workspaceAttachment ? { workspaceAttachment } : {}),
        ...(startRefusal ? { startRefusal } : {}),
        ...(resource ? { resource } : {}),
        ...(devcontainerChild ? { devcontainerChild } : {}),
        ...(row.nativeOperationRef !== null ? { nativeOperationRef: row.nativeOperationRef } : {}),
        ...(row.recovery !== null ? { recovery: row.recovery } : {}),
        ...(row.observation !== null ? { observation: row.observation } : {}),
        launch: row.launch,
        ...(reviewedFacts !== null ? { reviewedFacts } : {}),
        ...(row.machineSetup !== null ? { machineSetup: row.machineSetup } : {}),
    };
    return admission === 'owned-inventory' ? projection as ManagedMachineFullV1
        : managedMachineFullReadSchema.parse(projection);
}

// Retain the stored reader's structural projection and enforce the two opaque
// fields' closed shapes in the same traversal before they can be disclosed.
const managedOpaquePresetReadSchema = lazyDefinition(() =>
    z.safeExtend(createStoredReadSchema(ManagedOpaquePresetMachineV1Schema), {
        machineSetup: z.optional(ManagedOpaqueMachineSetupStateV1Schema),
        observation: z.optional(ManagedOpaquePresetObservationV1Schema),
    }));

/** Project an already selected opaque row without opening its private content. */
export function projectManagedMachineOpaque(row: ManagedMachineProjectionRow, admittedLaunch?: StoredOpaquePresetLaunch): ManagedOpaquePresetMachineV1 {
    const storedOpaquePreset = admittedLaunch ?? readStoredOpaquePresetLaunch(row.launch);
    const { structural, homeStop, fundedResource, homeCreation, startRefusal } = projectManagedMachineStructural(row);
    const projection = {
        ...structural,
        ...(homeStop ? { homeStop: true as const } : canHomeStartManagedMachine(row) ? { homePower: true as const } : {}),
        ...(homeCreation ? { homeCreation: {
            ...(homeCreation.pending && row.desired === 'start' ? { pending: true as const } : {}),
            ...(homeCreation.errorCode ? { errorCode: homeCreation.errorCode } : {}),
        } } : {}),
        ...(startRefusal ? { startRefusal } : {}),
        ...(fundedResource ? { resource: fundedResource } : {}),
        ...(structural.preset ? { preset: { ...structural.preset, contentEncryptionMode: storedOpaquePreset.contentEncryptionMode } } : {}),
    };
    const withLifecycle = {
        ...projection,
        ...(row.observation !== null ? { observation: row.observation } : {}),
        ...(row.machineSetup !== null ? { machineSetup: row.machineSetup } : {}),
    };
    return admittedLaunch ? withLifecycle as ManagedOpaquePresetMachineV1 : managedOpaquePresetReadSchema.parse(withLifecycle);
}

/** Project admitted storage through the generic stored reader, never today's provider declaration. */
export function projectManagedMachine(row: StoredManagedMachine): ManagedMachineV1 {
    return isStoredOpaquePresetMachine(row) ? projectManagedMachineOpaque(row) : projectManagedMachineFull(row);
}

/** The Home owns this setup operation. */
export function isHostedBootstrapLoginRetirement(setup: unknown): boolean {
    const parsed = ManagedOpaqueMachineSetupStateV1Schema.safeParse(setup);
    return parsed.success && parsed.data.operation?.operationId === HOSTED_BOOTSTRAP_LOGIN_RETIREMENT;
}

/** The computer signed in, but its Happier never told this Home anything. */
export const NEVER_REPORTED_MACHINE = { daemonStateVersion: 0, active: false } as const;
export function isNeverReportedMachine(machine: Readonly<{ daemonStateVersion: number; active: boolean }>): boolean {
    return machine.daemonStateVersion === NEVER_REPORTED_MACHINE.daemonStateVersion && !machine.active;
}
