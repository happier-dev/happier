import { createActionExecuteFailureError } from '../actions/actionExecutionResult.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { DeploymentEnvironmentContentCasV1Schema } from './deploymentArtifactContentReferenceV1.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { parseSavedSecretRefV1 } from '../account/settings/savedSecretReferenceV1.js';
import { DeploymentIdentifierV1Schema, DeploymentRevisionV1Schema } from './deploymentIdentifiersV1.js';
import { DeploymentEventsPublicKeyV1Schema, DeploymentTelemetryCapabilitiesV1Schema, DeploymentTelemetryCollectorPinV1Schema,
    DeploymentTelemetryTokenHashV1Schema } from './deploymentTelemetryV1.js';
import { DeploymentPlainVariableBindingSourceV1Schema, EnvironmentVariableBindingInputV1Schema,
    EnvironmentSecretBindingInputV1Schema, EnvironmentSecretBindingIdentityV1Schema, EnvironmentSecretBindingV1Schema,
    EnvironmentVariableBindingGrantReferenceV1Schema, DeploymentBackupDestinationBindingIdentityV1Schema,
    environmentSecretBindingIdentityV1, type EnvironmentSecretBindingIdentityV1,
    type EnvironmentSecretBindingInputV1, type EnvironmentSecretBindingV1 } from './storedAppInputV1.js';

/** Deploy launches these purposes. Domain credentials and data roles have their own destinations. */
export const DEPLOYMENT_SECRET_SCOPE_PURPOSES_V1 = ['variable', 'registry', 'backupDestination'] as const satisfies readonly EnvironmentSecretBindingRoutingV1['purpose'][];

/** Value-free coverage of current required Environment grants, under Environment read admission. */
export const DeploymentEnvironmentSecretScopeV1Schema = lazyZodSchema(() => z.strictObject({
    status: z.enum(['ready', 'actionNeeded', 'unavailable']), reason: DeploymentIdentifierV1Schema,
    requiredGrantCount: z.number().check(z.int(), z.nonnegative()),
    missingGrantCount: z.number().check(z.int(), z.nonnegative()),
    affectedPurposes: z.optional(z.array(z.enum(DEPLOYMENT_SECRET_SCOPE_PURPOSES_V1))),
    viewerCanUseAffectedSecrets: z.optional(z.boolean()),
}));
export type DeploymentEnvironmentSecretScopeV1 = z.infer<typeof DeploymentEnvironmentSecretScopeV1Schema>;

/** Server-visible routing only; binding names, origins and service selectors stay private. */
export const EnvironmentSecretBindingRoutingV1Schema = lazyZodSchema(() => z.union([
    z.strictObject({ purpose: z.literal('variable'), phase: z.enum(['build', 'runtime']) }),
    z.strictObject({ purpose: z.literal('registry'), targetLinkId: DeploymentIdentifierV1Schema, access: z.enum(['pull', 'pushPull']) }),
    z.strictObject({ purpose: z.literal('backupDestination'), role: z.optional(DeploymentBackupDestinationBindingIdentityV1Schema.shape.role),
        managedTargetLinkId: z.optional(DeploymentIdentifierV1Schema) })
        .check(z.refine(binding => binding.managedTargetLinkId === undefined || binding.role !== undefined)),
    z.strictObject({ purpose: z.literal('domainCredential') }),
    z.strictObject({ purpose: z.literal('dataRole'), targetLinkId: z.optional(DeploymentIdentifierV1Schema) }),
]));
export type EnvironmentSecretBindingRoutingV1 = z.infer<typeof EnvironmentSecretBindingRoutingV1Schema>;

function routingFor(binding: EnvironmentSecretBindingRoutingV1): EnvironmentSecretBindingRoutingV1 {
    switch (binding.purpose) {
        case 'variable': return { purpose: 'variable', phase: binding.phase };
        case 'registry': return { purpose: 'registry', targetLinkId: binding.targetLinkId, access: binding.access };
        case 'backupDestination': return { purpose: binding.purpose, ...(binding.role ? { role: binding.role } : {}),
            ...(binding.managedTargetLinkId ? { managedTargetLinkId: binding.managedTargetLinkId } : {}) };
        case 'dataRole': return { purpose: binding.purpose, ...(binding.targetLinkId ? { targetLinkId: binding.targetLinkId } : {}) };
        default: return { purpose: binding.purpose };
    }
}
const routingKey = (binding: EnvironmentSecretBindingRoutingV1) => JSON.stringify(routingFor(binding));

const captureShape = () => ({
    resourceId: DeploymentIdentifierV1Schema, revision: DeploymentRevisionV1Schema,
    // Absence is retained incomplete metadata, never proof of no required use.
    requiredBindings: z.optional(z.array(EnvironmentSecretBindingRoutingV1Schema).check(z.minLength(1),
        z.refine(bindings => new Set(bindings.map(routingKey)).size === bindings.length,
            { message: 'Required binding routing summaries must be unique.' }))),
});
const uniqueResources = (captures: readonly Readonly<{ resourceId: string }>[]) =>
    new Set(captures.map(capture => capture.resourceId)).size === captures.length;
export const DeploymentBindingSavedSecretRevisionsV1Schema = lazyZodSchema(() => z.array(z.strictObject(captureShape()))
    .check(z.refine(uniqueResources,
    { message: 'Saved Secret captures must have unique resource identities.' })));
export type DeploymentBindingSavedSecretRevisionV1 = z.infer<typeof DeploymentBindingSavedSecretRevisionsV1Schema>[number];
// Retained storage may contain unrelated additive fields. They never acquire
// routing meaning; known routing and resource identities remain schema-bound.
const storedCapturesSchema = lazyZodSchema(() => z.array(z.object(captureShape())).check(z.refine(uniqueResources)));

export function readDeploymentBindingSavedSecretRevisionsV1(value: unknown): DeploymentBindingSavedSecretRevisionV1[] | null {
    const parsed = storedCapturesSchema.safeParse(value);
    return parsed.success ? normalizeDeploymentBindingSavedSecretRevisionsV1(parsed.data) : null;
}

export function normalizeDeploymentBindingSavedSecretRevisionsV1(captures: readonly DeploymentBindingSavedSecretRevisionV1[]) {
    return captures.map(capture => ({ resourceId: capture.resourceId, revision: capture.revision,
        ...(capture.requiredBindings ? { requiredBindings: capture.requiredBindings.map(routingFor)
            .sort((a, b) => routingKey(a).localeCompare(routingKey(b))) } : {}),
    })).sort((a, b) => a.resourceId.localeCompare(b.resourceId));
}

// The pre-role producer collapsed all backup credentials to one purpose-only routing row.
// It remains incomplete metadata; a supplied known role must still cover every actual use.
function matchesRequiredRouting(expected: readonly EnvironmentSecretBindingRoutingV1[], supplied: readonly EnvironmentSecretBindingRoutingV1[]): boolean {
    const expectedKeys = new Set(expected.map(routingKey));
    const suppliedKeys = new Set(supplied.map(routingKey));
    const legacyBackupKey = routingKey({ purpose: 'backupDestination' });
    const hasLegacyBackup = suppliedKeys.has(legacyBackupKey);
    const legacyDataRoleKey = routingKey({ purpose: 'dataRole' });
    const hasLegacyDataRole = suppliedKeys.has(legacyDataRoleKey);
    return supplied.every(binding => expectedKeys.has(routingKey(binding))
        || (binding.purpose === 'backupDestination' && binding.role === undefined && binding.managedTargetLinkId === undefined
            && expected.some(binding => binding.purpose === 'backupDestination' && binding.managedTargetLinkId === undefined))
        || (binding.purpose === 'dataRole' && binding.targetLinkId === undefined
            && expected.some(binding => binding.purpose === 'dataRole' && binding.targetLinkId !== undefined)))
        && expected.every(binding => suppliedKeys.has(routingKey(binding))
            || (hasLegacyBackup && binding.purpose === 'backupDestination' && binding.managedTargetLinkId === undefined)
            || (hasLegacyDataRole && binding.purpose === 'dataRole'));
}

/** Older prepared callers may omit routing; supplied routing must match the opened content. */
export function matchesDeploymentBindingSavedSecretCapturesV1(
    expected: readonly DeploymentBindingSavedSecretRevisionV1[], captured: readonly DeploymentBindingSavedSecretRevisionV1[],
): boolean {
    const canonical = normalizeDeploymentBindingSavedSecretRevisionsV1(expected);
    const supplied = normalizeDeploymentBindingSavedSecretRevisionsV1(captured);
    return canonical.length === supplied.length && supplied.every((capture, index) => {
        const reference = canonical[index]!;
        if (capture.resourceId !== reference.resourceId || capture.revision !== reference.revision) return false;
        if (!capture.requiredBindings) return !reference.requiredBindings?.some(binding => binding.purpose === 'backupDestination'
            && binding.managedTargetLinkId !== undefined);
        return reference.requiredBindings !== undefined && matchesRequiredRouting(reference.requiredBindings, capture.requiredBindings);
    });
}

/** Complete exact captures, shared by authored and prepared binding callers. */
export function captureDeploymentBindingSavedSecretRevisionsV1(bindings: readonly EnvironmentSecretBindingV1[]) {
    const captures = new Map<string, { revision: number; bindings: Map<string, EnvironmentSecretBindingRoutingV1> }>();
    const refuse = (code: string): never => { throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code }); };
    // Managed backup is the only delivery purpose that needs a link-scoped data-role summary.
    const managedBackupLinks = new Set(bindings.flatMap(binding => binding.purpose === 'backupDestination'
        && binding.managedTargetLinkId ? [binding.managedTargetLinkId] : []));
    for (const binding of bindings) {
        if (binding.source.kind !== 'secret') continue;
        const ref = parseSavedSecretRefV1(binding.source.ref);
        if (ref.kind !== 'shared_resource') return refuse('personal_secret_requires_promotion');
        const previous = captures.get(ref.resourceId);
        if (previous && previous.revision !== binding.source.resourceRevision) return refuse('deployment_invalid');
        const capture = previous ?? { revision: binding.source.resourceRevision, bindings: new Map<string, EnvironmentSecretBindingRoutingV1>() };
        const routing = routingFor(binding.purpose === 'dataRole' && 'targetLinkId' in binding
            && !managedBackupLinks.has(binding.targetLinkId) ? { purpose: 'dataRole' } : binding);
        capture.bindings.set(routingKey(routing), routing);
        captures.set(ref.resourceId, capture);
    }
    return [...captures].map(([resourceId, capture]) => ({ resourceId, revision: capture.revision,
        requiredBindings: [...capture.bindings.values()].sort((a, b) => routingKey(a).localeCompare(routingKey(b))) }))
        .sort((a, b) => a.resourceId.localeCompare(b.resourceId));
}

/** Returns only wholly withdrawn resources dedicated to data roles, preserving all surviving routing. */
export function readRemovedDataRoleSecretResourcesV1(
    previous: readonly DeploymentBindingSavedSecretRevisionV1[], candidate: readonly DeploymentBindingSavedSecretRevisionV1[],
): ReadonlySet<string> | null {
    const retained = new Set(candidate.map(capture => capture.resourceId));
    const removed = previous.filter(capture => !retained.has(capture.resourceId));
    if (!removed.length || removed.some(capture => capture.requiredBindings?.length !== 1
        || capture.requiredBindings[0]?.purpose !== 'dataRole')) return null;
    const previousRetained = previous.filter(capture => retained.has(capture.resourceId));
    return sameStrictJsonValue(normalizeDeploymentBindingSavedSecretRevisionsV1(previousRetained),
        normalizeDeploymentBindingSavedSecretRevisionsV1(candidate))
        ? new Set(removed.map(capture => capture.resourceId)) : null;
}

/** An own-server role removal preserves every other binding, including its private definition. */
export function isOwnServerDataRoleBindingRemovalV1(
    previous: readonly EnvironmentSecretBindingV1[], candidate: readonly EnvironmentSecretBindingV1[],
    removedResources: ReadonlySet<string>,
): boolean {
    const retained = previous.filter(binding => {
        if (binding.purpose !== 'dataRole' || !('service' in binding) || binding.source.kind !== 'secret') return true;
        const ref = parseSavedSecretRefV1(binding.source.ref);
        return ref.kind !== 'shared_resource' || !removedResources.has(ref.resourceId);
    });
    return sameStrictJsonValue(retained, candidate);
}

type VariableBinding = Extract<EnvironmentSecretBindingV1, { purpose: 'variable' }>;
type BindingPhaseOptions = Readonly<{ railpack?: boolean }>;

export function defaultEnvironmentPlainVariablePhasesV1(options: BindingPhaseOptions): readonly VariableBinding['phase'][] {
    return options.railpack ? Object.values(EnvironmentVariableBindingInputV1Schema.shape.phase.def.entries) : ['runtime'];
}

/** Uses the same admitted phase for name-only review and host-private materialization. */
export function selectEnvironmentVariableBindingsForPhaseV1(bindings: readonly EnvironmentSecretBindingV1[],
    phase: VariableBinding['phase'], options: BindingPhaseOptions = {}): VariableBinding[] {
    return bindings.filter((binding): binding is VariableBinding => binding.purpose === 'variable' && binding.phase === phase
        && isEnvironmentVariableBindingPhaseAllowedV1(binding, options));
}

export function isEnvironmentVariableBindingPhaseAllowedV1(binding: Pick<VariableBinding, 'phase'> & {
    source: { kind: VariableBinding['source']['kind'] };
}, options: BindingPhaseOptions): boolean {
    return !options.railpack || binding.phase === 'runtime' || binding.source.kind !== 'secret';
}

const unphasedPlainBindingSchema = lazyZodSchema(() => z.strictObject({
    purpose: EnvironmentVariableBindingInputV1Schema.shape.purpose,
    name: EnvironmentVariableBindingInputV1Schema.shape.name,
    source: DeploymentPlainVariableBindingSourceV1Schema,
}));
const bindingPatchSetEntrySchema = lazyZodSchema(() => z.union([EnvironmentSecretBindingInputV1Schema, unphasedPlainBindingSchema]));
type BindingPatchSetEntry = z.infer<typeof bindingPatchSetEntrySchema>;

function isUnphasedPlainBinding(binding: BindingPatchSetEntry): binding is z.infer<typeof unphasedPlainBindingSchema> {
    return binding.purpose === 'variable' && !('phase' in binding);
}

type BindingPatch = Readonly<{
    set: readonly BindingPatchSetEntry[];
    remove: readonly EnvironmentSecretBindingIdentityV1[];
}>;
type BindingPatchOptions = BindingPhaseOptions & Readonly<{ upgradeRetainedVariableRefs?: boolean }>;

/** Applies a settled patch and gives a new variable one opaque Machine-grant reference per phase. */
export function applyEnvironmentSecretBindingsPatchV1(
    bindings: readonly EnvironmentSecretBindingV1[], patch: BindingPatch, createVariableGrantReference: () => string,
    options?: BindingPhaseOptions & Readonly<{ upgradeRetainedVariableRefs?: true }>,
): z.infer<typeof EnvironmentSecretBindingV1Schema>[];
export function applyEnvironmentSecretBindingsPatchV1(
    bindings: readonly EnvironmentSecretBindingV1[], patch: BindingPatch, createVariableGrantReference: () => string,
    options: BindingPatchOptions,
): EnvironmentSecretBindingV1[];
export function applyEnvironmentSecretBindingsPatchV1(
    bindings: readonly EnvironmentSecretBindingV1[], patch: BindingPatch, createVariableGrantReference: () => string,
    options: BindingPatchOptions = {},
): EnvironmentSecretBindingV1[] {
    const current = new Map(bindings.map(binding => [environmentSecretBindingIdentityV1(binding), binding]));
    const removed = new Set(patch.remove.map(environmentSecretBindingIdentityV1));
    const explicit = new Map<string, EnvironmentSecretBindingInputV1>();
    const defaults: z.infer<typeof unphasedPlainBindingSchema>[] = [];
    for (const binding of patch.set.map(value => bindingPatchSetEntrySchema.parse(value))) {
        if (isUnphasedPlainBinding(binding)) {
            if (!options.railpack) refuseInvalidBindingPhase();
            defaults.push(binding);
        } else {
            if (binding.purpose === 'variable' && !isEnvironmentVariableBindingPhaseAllowedV1(binding, options)) refuseInvalidBindingPhase();
            explicit.set(environmentSecretBindingIdentityV1(binding), binding);
        }
    }
    const phases = defaultEnvironmentPlainVariablePhasesV1(options);
    for (const binding of defaults) {
        for (const phase of phases) {
            const phased = { ...binding, phase };
            const identity = environmentSecretBindingIdentityV1(phased);
            if (!explicit.has(identity) && !removed.has(identity)) explicit.set(identity, phased);
        }
    }
    const replacements = new Map([...explicit.values()].map(binding => {
        const identity = environmentSecretBindingIdentityV1(binding);
        const previous = current.get(identity);
        if (binding.purpose !== 'variable') return [identity, EnvironmentSecretBindingV1Schema.parse(binding)] as const;
        const grantRef = previous?.purpose === 'variable' && previous.grantRef ? previous.grantRef
            : EnvironmentVariableBindingGrantReferenceV1Schema.parse(createVariableGrantReference());
        return [identity, EnvironmentSecretBindingV1Schema.parse({ ...binding, grantRef })] as const;
    }));
    const result: EnvironmentSecretBindingV1[] = [];
    for (const binding of bindings) {
        const identity = environmentSecretBindingIdentityV1(binding);
        if (removed.has(identity)) continue;
        const replacement = replacements.get(identity);
        const saved = replacement && !sameStrictJsonValue(binding, replacement) ? replacement : binding;
        result.push(options.upgradeRetainedVariableRefs !== false && saved.purpose === 'variable' && !saved.grantRef
            ? EnvironmentSecretBindingV1Schema.parse({ ...saved, grantRef: createVariableGrantReference() }) : saved);
        replacements.delete(identity);
    }
    result.push(...replacements.values());
    return result;
}

function refuseInvalidBindingPhase(): never {
    throw createActionExecuteFailureError({ ok: false, errorCode: 'deployment_invalid', error: 'deployment_invalid' });
}

const bindingPatchShape = () => ({
    set: z.array(bindingPatchSetEntrySchema), remove: z.array(EnvironmentSecretBindingIdentityV1Schema),
});
const uniqueBindingPatchIdentities = (input: { set: readonly BindingPatchSetEntry[];
    remove: readonly EnvironmentSecretBindingIdentityV1[] }) => {
    const authored = input.set.map(binding => isUnphasedPlainBinding(binding)
        ? JSON.stringify([binding.purpose, binding.name]) : environmentSecretBindingIdentityV1(binding));
    const identities = [...authored, ...input.remove.map(environmentSecretBindingIdentityV1)];
    return new Set(identities).size === identities.length;
};
/** One ordinary binding patch also participates in a reviewed Environment definition update. */
export const DeploymentBindingsPatchV1Schema = lazyZodSchema(() => z.strictObject(bindingPatchShape())
    .check(z.refine(uniqueBindingPatchIdentities, { message: 'Each binding identity may occur once in a patch.' })));
/** Authored binding intent is a leaf: Copy continuations must not import the Action catalog. */
export const DeploymentBindingsPatchInputV1Schema = lazyZodSchema(() => z.strictObject({
    serverId: DeploymentIdentifierV1Schema, environmentId: DeploymentIdentifierV1Schema,
    expectedRevision: DeploymentRevisionV1Schema, ...bindingPatchShape(),
    telemetryMachineId: z.optional(z.nullable(DeploymentIdentifierV1Schema)),
    telemetry: z.optional(DeploymentTelemetryCapabilitiesV1Schema),
    telemetryCollector: z.optional(z.nullable(DeploymentTelemetryCollectorPinV1Schema)),
    eventsPublicKey: z.optional(z.nullable(DeploymentEventsPublicKeyV1Schema)),
    providerVariables: z.optional(z.strictObject({
        useOurs: z.array(DeploymentIdentifierV1Schema), keepTheirs: z.array(DeploymentIdentifierV1Schema),
    })),
}).check(z.refine(uniqueBindingPatchIdentities, { message: 'Each binding identity may occur once in a patch.' })));
export type DeploymentBindingsPatchInputV1 = z.infer<typeof DeploymentBindingsPatchInputV1Schema>;

/** The hosted writer changes platform Variables only. Other binding purposes and telemetry keep their placement. */
export function isDeploymentVariableOnlyBindingPatchV1(input: unknown): boolean {
    const parsed = DeploymentBindingsPatchInputV1Schema.safeParse(input);
    if (!parsed.success) return false;
    const { set, remove, telemetry, telemetryMachineId, telemetryCollector, eventsPublicKey } = parsed.data;
    return telemetry === undefined && telemetryMachineId === undefined && telemetryCollector === undefined
        && eventsPublicKey === undefined && set.every(binding => binding.purpose === 'variable')
        && remove.every(binding => binding.purpose === 'variable');
}

/** Prepared callers retain the complete Artifact/capture contract. */
export const DeploymentBindingsPreparedInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...DeploymentEnvironmentContentCasV1Schema.shape,
  telemetryMachineId: z.optional(z.nullable(DeploymentIdentifierV1Schema)),
  telemetryCapabilities: z.optional(DeploymentTelemetryCapabilitiesV1Schema),
  eventsPublicKeyHash: z.optional(DeploymentTelemetryTokenHashV1Schema),
  referencedSavedSecretRevisions: DeploymentBindingSavedSecretRevisionsV1Schema,
}));
export type DeploymentBindingsPreparedInputV1 = z.infer<typeof DeploymentBindingsPreparedInputV1Schema>;
/** A cross-Machine Data Move seals the source's backup credential for its destination data installation.
 * The source's existing backup grants and content are unchanged; only that installation gains its own seal. */
export const DeploymentBindingsCopyRestoreSealInputV1Schema = lazyZodSchema(() => z.strictObject({
  serverId: DeploymentIdentifierV1Schema, environmentId: DeploymentIdentifierV1Schema,
  expectedRevision: DeploymentRevisionV1Schema,
  copyRestoreSeal: z.strictObject({ machineId: DeploymentIdentifierV1Schema, installationId: DeploymentIdentifierV1Schema }),
}));
export type DeploymentBindingsCopyRestoreSealInputV1 = z.infer<typeof DeploymentBindingsCopyRestoreSealInputV1Schema>;
export const DeploymentBindingsSetInputV1Schema = lazyZodSchema(() => z.union([
  DeploymentBindingsPreparedInputV1Schema, DeploymentBindingsPatchInputV1Schema, DeploymentBindingsCopyRestoreSealInputV1Schema,
]));
export type DeploymentBindingsSetInputV1 = z.infer<typeof DeploymentBindingsSetInputV1Schema>;

export function isManagedDeploymentDataRoleBindingV1<T extends Pick<EnvironmentSecretBindingIdentityV1, 'purpose'>>(binding: T):
    binding is Extract<T, { purpose: 'dataRole'; targetLinkId: string }> {
    return binding.purpose === 'dataRole' && 'targetLinkId' in binding;
}

/** Managed database custody is independent of the selected runtime's Variables writer. */
export function isManagedDeploymentDataRoleBindingPatchV1(input: DeploymentBindingsSetInputV1): boolean {
    return 'set' in input && input.providerVariables === undefined && input.telemetry === undefined
        && input.telemetryMachineId === undefined && input.telemetryCollector === undefined
        && input.set.length + input.remove.length > 0
        && input.set.every(isManagedDeploymentDataRoleBindingV1) && input.remove.every(isManagedDeploymentDataRoleBindingV1);
}

/** Keep theirs drops the local desired value while the provider keeps its own value. */
export function keepsAuthoredDeploymentVariableBindingV1(binding: EnvironmentSecretBindingV1, keepTheirs: ReadonlySet<string>) {
    return binding.purpose !== 'variable' || !keepTheirs.has(binding.name);
}

/** A rejected removal keeps the authored row available for the next conflict choice. */
export function readConflictedDeploymentVariableRemovalNamesV1(
    failures: readonly { key: string; code: string }[],
    removedNames: readonly string[],
    remainingBindings: readonly EnvironmentSecretBindingV1[],
): ReadonlySet<string> {
    const removed = new Set(removedNames);
    const remaining = new Set(remainingBindings.filter(binding => binding.purpose === 'variable').map(binding => binding.name));
    return new Set(failures.filter(({ code, key }) => code === 'deployment_conflict' && removed.has(key) && !remaining.has(key))
        .map(({ key }) => key));
}
