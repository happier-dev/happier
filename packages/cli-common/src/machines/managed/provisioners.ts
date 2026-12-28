import type { PluginAccountExecutionSelectionV1 } from '@happier-dev/protocol/plugins/availability';
import type { GuestCliIdentityV1 } from '@happier-dev/protocol/features';
import type { MachineProvisionersListResultV1, MachineProvisionerContributionV1, MachineProvisionerCheckResultV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import type { ManagedAcquireInputV1, ManagedMachineActionInputV1, ManagedMachineActionOutputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorDeps, HostReviewedChildrenPlanV1 } from '@happier-dev/protocol/actions/executor/types';
import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { isManagedResizeActionIdV1, MANAGED_CANCEL_ACTION_ID_V1, MANAGED_DELETE_ACTION_ID_V1, MANAGED_INSPECT_ACTION_ID_V1, MANAGED_POWER_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { compilePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import type { ValidatedLaunchSnapshotV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';

import { usesManagedGuestCliHomePayload } from '../../systemTasks/ssh/managedGuestCliSupplier.js';

export type ManagedProvisionerDiscoveryAction = 'machines.provisioners.list' | 'machines.provisioners.check' | 'machines.provisioners.options';
export type ManagedProvisionerDiscoveryEntry = MachineProvisionersListResultV1['provisioners'][number];
export type ManagedProvisionerSelection = readonly ManagedProvisionerDiscoveryEntry[] | ActionExecuteFailure | null;
export type ManagedProvisionerSelectionRead = (pluginId: string) => Promise<ManagedProvisionerSelection>;
export type ManagedOpaquePresetProvisionerCandidateV1 = Pick<ManagedProvisionerDiscoveryEntry, 'contribution' | 'descriptor'>;

type RetainedProvisionerEntry = ManagedOpaquePresetProvisionerCandidateV1 | Readonly<{
    identity: ManagedOpaquePresetProvisionerCandidateV1['contribution'];
    definition: Pick<MachineProvisionerContributionV1, 'schemaVersion'>;
}>;

/** Resolve the declaration that can interpret this retained provider's launch or resource bytes. */
export function resolveRetainedMachineProvisioner<T extends RetainedProvisionerEntry>(
    provisioners: readonly T[] | undefined,
    retained: Pick<ValidatedLaunchSnapshotV1, 'provider' | 'schemaVersion'>
        | Pick<NonNullable<ManagedMachineV1['resource']>, 'contributionRef' | 'schemaVersion'>,
): T | null {
    const provider = 'provider' in retained ? retained.provider : retained.contributionRef;
    return provisioners?.find(entry => {
        const identity = 'identity' in entry ? entry.identity : entry.contribution;
        const descriptor = 'definition' in entry ? entry.definition : entry.descriptor;
        return identity.pluginId === provider.pluginId && identity.localId === provider.localId
            && descriptor.schemaVersion === retained.schemaVersion;
    }) ?? null;
}

export function readManagedOpaquePresetProvisionerV1(params: Readonly<{
    launch: Pick<ValidatedLaunchSnapshotV1, 'provider' | 'schemaVersion'>;
    provisioners: readonly ManagedOpaquePresetProvisionerCandidateV1[];
}>): MachineProvisionerContributionV1 | null {
    return resolveRetainedMachineProvisioner(params.provisioners, params.launch)?.descriptor ?? null;
}

type ManagedOpaquePresetProvisionerQualificationV1 =
    | Readonly<{ kind: 'qualified'; provisioner: MachineProvisionerContributionV1 }>
    | Readonly<{ kind: 'refused'; code: 'invalid_request' | 'provider_unavailable' }>;

/**
 * One keyholding-host qualification for an opened opaque preset launch.
 * Callers supply their installed declaration view; this helper neither reads
 * a newer preset nor decides credentials or child authority.
 */
export function qualifyManagedOpaquePresetProvisionerV1(params: Readonly<{
    launch: Pick<ValidatedLaunchSnapshotV1, 'provider' | 'schemaVersion' | 'choices'>;
    provisioners: readonly ManagedOpaquePresetProvisionerCandidateV1[];
}>): ManagedOpaquePresetProvisionerQualificationV1 {
    const selected = readManagedOpaquePresetProvisionerV1(params);
    if (!selected?.actions.acquire) return { kind: 'refused', code: 'provider_unavailable' };
    try {
        return compilePluginJsonSchema(selected.launchSchema)(params.launch.choices)
            ? { kind: 'qualified', provisioner: selected }
            : { kind: 'refused', code: 'invalid_request' };
    } catch {
        return { kind: 'refused', code: 'provider_unavailable' };
    }
}

/** Omitting the provisioner qualifies CLI delivery before an opaque preset can expose its declaration. */
export function readMachineProvisionerHostAvailability(input: Readonly<{
    host: 'browser' | 'native'; provisioner?: Pick<MachineProvisionerContributionV1, 'browserReachable'>;
    acquireExecutionTarget?: ManagedProvisionerDiscoveryEntry['acquireExecutionTarget'];
    controller?: ManagedMachineV1['controller'];
    guestCli?: Pick<GuestCliIdentityV1, 'source' | 'payloads'>;
    localPayloadAvailable?: boolean;
    /** This consumer installs the archive pinned by the enrollment admission. */
    remotePayloadAvailable?: boolean;
    /** A person copies this command and runs the installer on the destination. */
    personRunsInstaller?: true;
}>): Pick<MachineProvisionerCheckResultV1, 'available' | 'code'> & Readonly<{
    executionTarget: 'account' | 'daemon'; controller?: ManagedMachineV1['controller']; requiresController: boolean;
}> {
    if (!input.provisioner && !input.guestCli) return { available: false, code: 'guest_cli_identity_unavailable',
        executionTarget: 'account', requiresController: false };
    // Machine placement runs the same Account role with native host services; it does not change its declaration.
    const usesHomePayload = usesManagedGuestCliHomePayload(input.guestCli, input.personRunsInstaller);
    const payloadRequiresController = usesHomePayload && input.localPayloadAvailable !== true
        && !(input.remotePayloadAvailable === true && input.guestCli?.payloads?.length);
    const executionTarget = input.acquireExecutionTarget === 'daemon' || payloadRequiresController
        || input.provisioner && input.host === 'browser' && input.provisioner.browserReachable !== true && input.controller
        ? 'daemon' : 'account';
    const controller = executionTarget === 'daemon' ? input.controller : undefined;
    const unavailable = !controller && (payloadRequiresController || input.provisioner && input.host === 'browser' && input.provisioner.browserReachable !== true);
    return { executionTarget, requiresController: executionTarget === 'daemon' && !controller, ...(controller ? { controller } : {}),
        ...(unavailable ? { available: false, code: payloadRequiresController ? 'guest_payload_missing' as const : 'provider_unavailable' as const }
            : { available: true }) };
}

/** Account declaration custody already includes bundled and explicitly selected releases. */
export function projectAccountManagedProvisioners(
    selections: readonly Extract<PluginAccountExecutionSelectionV1, { kind: 'available' }>[],
): readonly ManagedProvisionerDiscoveryEntry[] {
    return selections.flatMap(selection => (selection.manifest.contributes.machineProvisioners ?? []).map(descriptor => ({
            contribution: { pluginId: selection.manifest.id, localId: descriptor.id },
            occurrenceId: selection.custodyId,
            // Manifest admission already proved every role is an Account or daemon Action.
            acquireExecutionTarget: selection.manifest.contributes.actions!.find(action => action.id === descriptor.actions.acquire)!
                .execution.target as ManagedProvisionerDiscoveryEntry['acquireExecutionTarget'],
            descriptor,
        })));
}

/** Account roles use selected Account declarations; native roles retain the controller's registry owner. */
export async function prepareManagedAcquireProvisionerAdmissionV1(
    request: Parameters<NonNullable<ActionExecutorDeps['prepareHostReviewedChildren']>>[0],
    readSelected: ManagedProvisionerSelectionRead,
): Promise<ActionExecuteFailure | null> {
    if (request.actionId !== 'machines.managed.acquire') return null;
    const { loadActionSpecAsync, resolveActionExecutionPlacementForInput } = await import('@happier-dev/protocol/actions/actionSpecsAsync');
    const actionSpec = await loadActionSpecAsync(request.actionId)
        ?? (await import('@happier-dev/protocol/actions/actionSpecs')).getActionSpec(request.actionId);
    if (resolveActionExecutionPlacementForInput(actionSpec, request.input, request.context.actionCaller, request.context.surface ?? 'ui') !== 'account') return null;
    const acquisition = request.input as ManagedAcquireInputV1;
    const facts = 'reviewedFacts' in acquisition ? acquisition.reviewedFacts : undefined;
    if (!facts?.provisioner) return null;
    const entries = await readSelected(facts.launch.provider.pluginId);
    if (entries && 'ok' in entries) return entries;
    return matchesSelectedProvisioner(facts.launch.provider, facts.provisioner, entries) ? null
        : { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
}

function matchesSelectedProvisioner(provider: ManagedProvisionerDiscoveryEntry['contribution'],
    descriptor: MachineProvisionerContributionV1, entries: readonly ManagedProvisionerDiscoveryEntry[] | null): boolean {
    const selected = entries?.find(entry => sameStrictJsonValue(entry.contribution, provider));
    return Boolean(selected && sameStrictJsonValue(selected.descriptor, descriptor));
}

/** Review facts name roles only; a denied read leaves control permission to Home admission. */
export async function prepareManagedPowerProvisionerAdmissionV1(machine: ManagedMachineV1 | ActionExecuteFailure,
    readSelected: ManagedProvisionerSelectionRead,
    actionId: 'machines.managed.power.set' | 'machines.managed.inspect' | 'machines.managed.bootstrap.retry'
        | 'machines.managed.delete' | 'machines.managed.cancel' | 'machines.managed.resize' = 'machines.managed.power.set',
    options?: Readonly<{ includeGuestDiagnostics?: true }>,
): Promise<HostReviewedChildrenPlanV1 | ActionExecuteFailure | null> {
    if ('ok' in machine) return machine.errorCode === 'permission_denied' ? { children: [] } : machine;
    if (machine.controller) return null;
    const { isManagedOpaquePresetMachineV1 } = await import('@happier-dev/protocol/machines/managed/managedMachineV1');
    if (isManagedOpaquePresetMachineV1(machine)) return { ok: false, errorCode: 'content_unavailable', error: 'content_unavailable' };
    if (actionId === MANAGED_INSPECT_ACTION_ID_V1 && !options?.includeGuestDiagnostics) {
        const { canInspectManagedMachineWithoutProvider } = await import('./reconcile.js');
        if (canInspectManagedMachineWithoutProvider(machine)) return { children: [] };
    }
    const resize = isManagedResizeActionIdV1(actionId);
    const entries = await readSelected(machine.launch.provider.pluginId);
    const providerUnavailable = async () => new (await import('./controllerErrors.js')).ManagedMachineControllerError('provider_unavailable')
        .toActionFailure(actionId);
    if (entries && 'ok' in entries) {
        return entries.errorCode === 'plugin_account_execution_unavailable' ? await providerUnavailable() : entries;
    }
    const provisioner = resolveRetainedMachineProvisioner(entries ?? undefined, machine.launch)?.descriptor;
    if (!provisioner) return await providerUnavailable();
    const { readMachineProvisionerActionRolesV1, readManagedLifecycleProvisionerRolesV1 } = await import('@happier-dev/protocol/plugins/contributions/machineProvisioners');
    // Account Cancel reviews the same cleanup children as Delete.
    const roles = readManagedLifecycleProvisionerRolesV1(actionId === MANAGED_CANCEL_ACTION_ID_V1 ? MANAGED_DELETE_ACTION_ID_V1 : actionId,
        options?.includeGuestDiagnostics ? { includeLocalGuestDiagnostics: true } : undefined);
    const needsNativeGuestStart = Boolean(machine.enrolledMachineId) && machine.enrollmentIdentity?.kind !== 'dedicatedDaemonUser'
        && provisioner.bootstrapTransport?.kind === 'native';
    return { children: readMachineProvisionerActionRolesV1(provisioner)
        .filter(({ role }) => roles?.includes(role) && (
            !(resize || actionId === MANAGED_POWER_SET_ACTION_ID_V1) || (role !== 'bootstrap' && role !== 'exec') || needsNativeGuestStart))
        .map(({ action, role }) => ({ action: { pluginId: machine.launch.provider.pluginId, localId: action }, role })) };
}

/** Shared discovery semantics; each host supplies its existing catalog and invocation adapter. */
export async function executeManagedProvisionerDiscovery<T extends ManagedProvisionerDiscoveryAction>(input: Readonly<{
    actionId: T;
    value: ManagedMachineActionInputV1<T>;
    entries: readonly ManagedProvisionerDiscoveryEntry[];
    controller?: MachineProvisionersListResultV1['controller'];
    readCredentialPurposes?(entry: ManagedProvisionerDiscoveryEntry): Promise<ManagedProvisionerDiscoveryEntry['credentialPurposes']>;
    invoke?(entry: ManagedProvisionerDiscoveryEntry, role: 'check' | 'options', value: unknown): Promise<unknown>;
}>): Promise<ManagedMachineActionOutputV1<T>> {
    const parsed = input.value;
    if (input.actionId === 'machines.provisioners.list') {
        const requested = 'contribution' in parsed ? parsed.contribution : undefined;
        const selected = input.entries.filter(entry => !requested || entry.contribution.pluginId === requested.pluginId
            && entry.contribution.localId === requested.localId);
        const provisioners = await Promise.all(selected.map(async entry => {
            const credentialPurposes = await input.readCredentialPurposes?.(entry);
            return credentialPurposes === undefined ? entry : { ...entry, credentialPurposes };
        }));
        const result = {
            ...(input.controller ? { controller: input.controller } : {}), provisioners,
        } satisfies MachineProvisionersListResultV1;
        return result as ManagedMachineActionOutputV1<T>;
    }
    const requested = 'contribution' in parsed ? parsed.contribution : undefined;
    const entry = input.entries.find(candidate => candidate.contribution.pluginId === requested?.pluginId
        && candidate.contribution.localId === requested.localId);
    const role = input.actionId === 'machines.provisioners.check' ? 'check' : 'options';
    if (!entry || !entry.descriptor.actions[role] || !input.invoke) throw Object.assign(new Error('provider_unavailable'), { code: 'provider_unavailable' });
    const result = await input.invoke(entry, role, role === 'options' && 'selectors' in parsed ? parsed.selectors ?? {} : {});
    const { ManagedMachineActionOutputSchemasV1 } = await import('@happier-dev/protocol/machines/managed/actionsV1');
    return ManagedMachineActionOutputSchemasV1[input.actionId].parse(result) as ManagedMachineActionOutputV1<T>;
}
