import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { EnvironmentSecretBindingV1Schema, environmentSecretBindingIdentityV1, type EnvironmentSecretBindingV1, type EnvironmentVariableBindingV1 } from '@happier-dev/deployments/contracts/v1';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { captureDeploymentBindingSavedSecretRevisionsV1 } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';
import { machineSecretGrantSubjectKey, type MachineSecretGrantSubjectV1, type MachineSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { CanonicalHttpOriginSchema } from '@happier-dev/protocol/http/canonicalHttpOrigin';
import { isLiteralLoopbackHostname } from '@happier-dev/protocol/server/urls/loopbackHostname';
import { environmentSecretBindingInstallationsV1, type EnvironmentSecretRequiredUseV1 } from './projectEnvironmentSecretBindingRequiredUsesV1.js';

/** The origin policy for credentials handed to Docker's registry transport. */
export function readRegistryCredentialOriginV1(value: string): URL | null {
    const parsed = CanonicalHttpOriginSchema.safeParse(value);
    if (!parsed.success) return null;
    const origin = new URL(parsed.data);
    return origin.protocol === 'https:' || isLiteralLoopbackHostname(origin.hostname) ? origin : null;
}

/** Compare the exact admitted binding vocabulary, independent of object property order. */
function sameBinding(left: EnvironmentSecretBindingV1, right: EnvironmentSecretBindingV1): boolean {
    if (environmentSecretBindingIdentityV1(left) !== environmentSecretBindingIdentityV1(right)) return false;
    if (left.purpose === 'variable' && (right.purpose !== 'variable' || left.grantRef !== right.grantRef)) return false;
    if (left.purpose === 'registry' && (right.purpose !== 'registry' || left.access !== right.access)) return false;
    if (left.purpose === 'backupDestination'
        && (right.purpose !== 'backupDestination' || left.managedTargetLinkId !== right.managedTargetLinkId)) return false;
    const a = left.source, b = right.source;
    switch (a.kind) {
        case 'secret': return b.kind === 'secret' && a.ref === b.ref && a.resourceRevision === b.resourceRevision;
        case 'value': return b.kind === 'value' && a.value === b.value;
        case 'reference': return b.kind === 'reference' && a.environmentId === b.environmentId && a.export === b.export
            && a.via === b.via && a.component === b.component;
        case 'deploymentFact': return b.kind === 'deploymentFact' && a.fact === b.fact
            && (a.fact !== 'domainUrl' || b.fact === 'domainUrl' && a.domainId === b.domainId);
    }
}
function sameUses(left: readonly EnvironmentSecretBindingV1[], right: readonly EnvironmentSecretBindingV1[]): boolean {
    return left.length === right.length && left.every((binding, index) => sameBinding(binding, right[index]!));
}

export type EnvironmentOperationalSecretBinding = Exclude<EnvironmentSecretBindingV1, { purpose: 'variable' }>;
/** `publicKey` is the installation signer; `xWingPublicKey` is its `machine-secret-grant` recipient. */
export type EnvironmentSecretInstallation = Readonly<{ machineId: string; installationId: string; publicKey: Uint8Array;
    xWingPublicKey: Uint8Array }>;
export type EnvironmentDomainSecretDestinationsV1 = Readonly<{
    status: 'complete' | 'incomplete';
    domains: readonly Readonly<{ domainId: string; installations: readonly EnvironmentSecretInstallation[] }>[];
}>;
type OperationalDestination = Readonly<{
    binding: EnvironmentOperationalSecretBinding;
    /** Produced by the destination/Domain/data owner under the same admitted mutation. */
    installations: readonly EnvironmentSecretInstallation[];
}>;
type Destinations = Readonly<{
    runtimeInstallations: readonly EnvironmentSecretInstallation[];
    buildInstallation?: EnvironmentSecretInstallation;
    managedBackupInstallations?: ReadonlyMap<string, EnvironmentSecretInstallation>;
    operationalDestinations?: readonly OperationalDestination[];
    domainDestinations?: EnvironmentDomainSecretDestinationsV1;
}>;

function refuse(code: 'secret_missing' | 'client_required' | 'personal_secret_requires_promotion' | 'invalid_request', phase?: string): never {
    throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code,
        ...(phase ? { failureCause: { phase, errorClass: 'Error', errorCode: code, httpStatus: null } } : {}) });
}
function sharedResourceId(binding: EnvironmentSecretBindingV1): string {
    if (binding.source.kind !== 'secret') return refuse('secret_missing');
    const parsed = parseSavedSecretRefV1(binding.source.ref);
    if (parsed.kind !== 'shared_resource') return refuse('personal_secret_requires_promotion');
    return parsed.resourceId;
}
function orderedUses(bindings: readonly EnvironmentSecretBindingV1[]) {
    if (bindings.length <= 1) return [...bindings];
    const keyed = bindings.map((binding) => ({
        binding,
        identity: environmentSecretBindingIdentityV1(binding),
        serialized: null as string | null,
    }));
    keyed.sort((a, b) => {
        const byIdentity = a.identity.localeCompare(b.identity);
        if (byIdentity !== 0) return byIdentity;
        a.serialized ??= JSON.stringify(a.binding);
        b.serialized ??= JSON.stringify(b.binding);
        return a.serialized.localeCompare(b.serialized);
    });
    return keyed.map((entry) => entry.binding);
}
function destinationsFor(binding: EnvironmentSecretBindingV1, destinations: Destinations,
    operational: readonly OperationalDestination[]) {
    if (binding.purpose === 'variable' || binding.purpose === 'backupDestination') return (environmentSecretBindingInstallationsV1(binding, destinations) ?? [])
        .map(installation => ({ installation, use: binding }));
    if (binding.purpose === 'registry') {
        const pull = { ...binding, access: 'pull' as const };
        return [
            ...environmentSecretBindingInstallationsV1(binding, destinations)!.map(installation => ({ installation, use: pull })),
            ...(destinations.buildInstallation && binding.access === 'pushPull'
                ? [{ installation: destinations.buildInstallation, use: binding }] : []),
        ];
    }
    if (binding.purpose === 'domainCredential') {
        const domains = destinations.domainDestinations;
        return (domains?.status === 'complete'
            ? domains.domains.find(domain => domain.domainId === binding.domainId)?.installations ?? [] : [])
            .map(installation => ({ installation, use: binding }));
    }
    // A replaced role names both its incumbent and its new use; each binding takes only its own exact destination.
    return (operational.find(destination => sameBinding(destination.binding, binding))?.installations ?? [])
        .map(installation => ({ installation, use: binding }));
}

/** Host preparation only: the caller commits the complete set through P40's one bindings CAS. */
export async function prepareEnvironmentSecretBindingsV1(input: Destinations & Readonly<{
    environmentId: string;
    bindings: readonly EnvironmentSecretBindingV1[];
    previousBindings: readonly EnvironmentSecretBindingV1[];
    /** Placement mutations supply the prior admitted assignment for exact retained-use comparison. */
    previousDestinations?: Destinations;
    existingGrants: readonly MachineSecretGrantV1[];
    resolveSecret?: (binding: Extract<EnvironmentSecretBindingV1['source'], { kind: 'secret' }>) => Promise<string>;
    sealGrant: (input: Readonly<{ subject: MachineSecretGrantSubjectV1; installationXWingPublicKey: Uint8Array;
        content: Readonly<{ kind: 'secret'; value: string }>
            | Readonly<{ kind: 'environmentValues'; binding: Pick<EnvironmentVariableBindingV1,
                'purpose' | 'phase' | 'name' | 'grantRef'>;
                definition: Exclude<EnvironmentSecretBindingV1['source'], { kind: 'secret' }> }> }>) => Promise<MachineSecretGrantV1>;
    /** Canonical admission rechecks principal, exact purpose owners, resources, installations and approval. */
    assertCurrent: () => Promise<void>;
}>) {
    await input.assertCurrent();
    const bindings = input.bindings.map(value => {
        const parsed = EnvironmentSecretBindingV1Schema.safeParse(value);
        if (!parsed.success) return refuse('secret_missing');
        const binding = parsed.data;
        // Retained legacy bindings can survive unrelated edits. Native custody still refuses their use.
        if (binding.purpose === 'registry' && !readRegistryCredentialOriginV1(binding.registryOrigin)
            && !input.previousBindings.some(previous => sameBinding(previous, binding))) return refuse('invalid_request');
        return binding;
    });
    let captures: ReturnType<typeof captureDeploymentBindingSavedSecretRevisionsV1>;
    try { captures = captureDeploymentBindingSavedSecretRevisionsV1(bindings); }
    catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'deployment_invalid') return refuse('secret_missing');
        throw error;
    }
    const operational = input.operationalDestinations ?? [];
    const previousDestinations = input.previousDestinations ?? input;
    const previousOperational = previousDestinations.operationalDestinations ?? [];
    const groups = new Map<string, { subject: MachineSecretGrantSubjectV1; installation: EnvironmentSecretInstallation; uses: EnvironmentSecretBindingV1[] }>();
    const previousUses = new Map<string, EnvironmentSecretBindingV1[]>();
    const subjectFor = (binding: EnvironmentSecretBindingV1, installation: EnvironmentSecretInstallation): MachineSecretGrantSubjectV1 => {
        const common = { v: 1 as const, machineId: installation.machineId, installationId: installation.installationId, environmentId: input.environmentId };
        if (binding.source.kind === 'secret') return { ...common, kind: 'secret', resourceId: sharedResourceId(binding), resourceRevision: binding.source.resourceRevision };
        if (binding.purpose !== 'variable' || !binding.grantRef) return refuse('secret_missing');
        return { ...common, kind: 'environmentValues', binding: { purpose: 'variable', phase: binding.phase, grantRef: binding.grantRef } };
    };
    const addUse = (uses: EnvironmentSecretBindingV1[], use: EnvironmentSecretBindingV1) => {
        if (!uses.some(existing => sameBinding(existing, use))) uses.push(use);
    };
    for (const binding of input.previousBindings.filter(binding => binding.purpose !== 'variable' || binding.source.kind === 'secret' || binding.grantRef)) for (const { installation, use } of destinationsFor(binding, previousDestinations, previousOperational)) {
        const key = machineSecretGrantSubjectKey(subjectFor(use, installation));
        const uses = previousUses.get(key) ?? [];
        addUse(uses, use);
        previousUses.set(key, uses);
    }
    for (const binding of bindings) {
        const destinations = destinationsFor(binding, input, operational);
        // Runtime variables and backup references may be authored before placement;
        // their current installations alone determine whether anything is sealed.
        const needsBackupController = binding.purpose === 'backupDestination' && binding.managedTargetLinkId !== undefined;
        if (!destinations.length && (binding.purpose !== 'backupDestination' || needsBackupController)
            && (binding.purpose !== 'variable' || binding.phase !== 'runtime')) return refuse('secret_missing', 'deployment.bindings.prepare.destination');
        for (const { installation, use } of destinations) {
            const subject = subjectFor(use, installation);
            const key = machineSecretGrantSubjectKey(subject);
            const group = groups.get(key) ?? { subject, installation, uses: [] };
            addUse(group.uses, use);
            groups.set(key, group);
        }
    }
    const existing = new Map(input.existingGrants.map(grant => [machineSecretGrantSubjectKey(grant), grant]));
    const resolved = new Map<string, string>();
    const grants: MachineSecretGrantV1[] = [];
    try {
        const toResolve = new Map<string, Extract<EnvironmentSecretBindingV1['source'], { kind: 'secret' }>>();
        for (const [key, { subject, uses }] of groups) {
            if (subject.kind !== 'secret' || existing.has(key)) continue;
            if (!input.resolveSecret) return refuse('client_required');
            const first = uses[0];
            if (!first || first.source.kind !== 'secret') return refuse('secret_missing');
            const resourceKey = JSON.stringify([subject.resourceId, subject.resourceRevision]);
            if (!toResolve.has(resourceKey)) toResolve.set(resourceKey, first.source);
        }
        if (toResolve.size > 0) {
            const resolveSecret = input.resolveSecret!;
            const entries = Array.from(toResolve.entries());
            const values = await Promise.all(entries.map(([, source]) => resolveSecret(source)));
            for (let index = 0; index < entries.length; index++) {
                resolved.set(entries[index]![0], values[index]!);
            }
            await input.assertCurrent();
        }
        for (const [key, { subject, installation, uses }] of groups) {
            const retained = existing.get(key);
            const previous = previousUses.get(key) ?? [];
            // Secret ciphertext authenticates only the exact resource subject;
            // the current binding owns its names, phase and use permissions.
            // Non-secret ciphertext still contains its exact source definition.
            const retainsContent = subject.kind === 'secret' || sameUses(orderedUses(previous), orderedUses(uses));
            if (retained && retainsContent) {
                grants.push(retained);
                continue;
            }
            if (subject.kind === 'secret') {
                const resourceKey = JSON.stringify([subject.resourceId, subject.resourceRevision]);
                const value = resolved.get(resourceKey);
                if (value === undefined) return refuse('secret_missing');
                grants.push(await input.sealGrant({ subject, installationXWingPublicKey: installation.xWingPublicKey, content: { kind: 'secret', value } }));
            } else if (subject.kind === 'environmentValues') {
                const binding = uses[0];
                if (binding.source.kind === 'secret' || binding.purpose !== 'variable' || !binding.grantRef) return refuse('secret_missing');
                grants.push(await input.sealGrant({ subject, installationXWingPublicKey: installation.xWingPublicKey,
                    content: { kind: 'environmentValues', binding: { purpose: 'variable', phase: binding.phase,
                        name: binding.name, grantRef: binding.grantRef }, definition: binding.source } }));
            }
        }
        const requiredSecretUses: EnvironmentSecretRequiredUseV1[] = [];
        for (const { subject } of groups.values()) if (subject.kind === 'secret') requiredSecretUses.push({
            resourceId: subject.resourceId, resourceRevision: subject.resourceRevision,
            machineId: subject.machineId, installationId: subject.installationId,
        });
        return { grants, referencedSavedSecretRevisions: captures, requiredSecretUses };
    } finally { resolved.clear(); }
}
