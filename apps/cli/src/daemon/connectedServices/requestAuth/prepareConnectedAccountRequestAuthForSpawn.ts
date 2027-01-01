import { qualifiedPurposeKey } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { isSessionModelRefSourceBound, type SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import type { ConnectedAccountServiceKey, ConnectedServiceBindingsV2, QualifiedConnectedAccountPurposeBindingV1, QualifiedConnectedAccountPurposeV1, QualifiedConnectedAccountRequestAuthUseV1 } from '@happier-dev/protocol';

import { isLegacyServiceKeyedCompatibilityCatalogAgent } from '@/agent/catalog/registry';
import type { AgentCatalogEntry } from '@/agent/catalog/types';
import type { ConnectedServiceResolvedSelection } from '../materialization/materializer';
import type { ProviderLaunchResourceScope } from '@/providers/lifecycle/resourceScope';

import type {
    ConnectedAccountRequestAuthSubject,
} from './ConnectedAccountRequestAuthService';
import type {
    ConnectedAccountRequestAuthCapabilityDescriptor,
} from './capabilityFile';
import type {
    ConnectedAccountRequestAuthSubjectRegistry,
} from './ConnectedAccountRequestAuthSubjectRegistry';
import {
    projectConnectedServiceBindingsToQualifiedPurposeBindingSnapshot,
    type QualifiedPurposeTeamDirectMaterialOrigin,
} from './firstPartyConnectedAccountRequestAuthAdapter';
import type {
    ConnectedAccountPurposeAuthorizationScope,
} from '../purposeBindings/ConnectedAccountPurposeBindingOwner';

import { assertLaunchPurposeDeliverySupported, resolveLaunchPurposeDeclarations, mergeLaunchPurposeDeclarationSnapshots, readNativeModelConnectedAccountServiceId } from './agentPurposeDeclarations';
import type { AgentSpawnPurposeAuthorizationScope, AgentSpawnPurposeContributions, AgentSpawnPurposeCatalogEntry, AgentSpawnQualifiedFileEnvironmentUse, AgentSpawnQualifiedEnvironmentUse } from './agentPurposeDeclarations';
export { resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn } from './agentPurposeDeclarations';
export type { AgentSpawnPurposeContributions, AgentSpawnQualifiedPurposeDeclarationSnapshot, AgentSpawnQualifiedFileEnvironmentUse, AgentSpawnQualifiedEnvironmentUse } from './agentPurposeDeclarations';

export type AgentSpawnQualifiedPurposeBindingSnapshot = Readonly<{
    purposes: readonly QualifiedConnectedAccountPurposeV1[];
    bindings: readonly QualifiedConnectedAccountPurposeBindingV1[];
    directMaterialOrigins?: readonly QualifiedPurposeTeamDirectMaterialOrigin[];
    authorizedPurposes?: readonly AgentSpawnPurposeAuthorizationScope[];
    fileMaterializationPurposes?: readonly ConnectedAccountPurposeAuthorizationScope[];
    requestAuthUses?: readonly QualifiedConnectedAccountRequestAuthUseV1[];
    fileEnvironmentUses?: readonly AgentSpawnQualifiedFileEnvironmentUse[];
    environmentUses?: readonly AgentSpawnQualifiedEnvironmentUse[];
    environmentUnsetUses?: readonly AgentSpawnQualifiedEnvironmentUse[];
}>;

/** Bind only this launch's materialization to the selected Pool member. The Session keeps the authored Pool. */
export function bindSpawnPurposeSelections(
    bindings: AgentSpawnQualifiedPurposeBindingSnapshot['bindings'],
    selectionsByServiceId: ReadonlyMap<ConnectedAccountServiceKey, ConnectedServiceResolvedSelection>,
): AgentSpawnQualifiedPurposeBindingSnapshot['bindings'] {
    return bindings.map(binding => {
        if (binding.target.kind !== 'group') return binding;
        const { service } = binding.target;
        const selection = selectionsByServiceId.get(buildQualifiedPluginContributionKey(service));
        return selection?.kind === 'group'
            ? { ...binding, target: { kind: 'account', account: { service, accountId: selection.activeProfileId } } }
            : binding;
    });
}

/**
 * Live compatibility ingress for released Agent/session `connectedServices`. The cold manifest is
 * the sole purpose declaration owner; the released service-keyed selection is translated in
 * memory and is never persisted or written back from the qualified-purpose path.
 */
export function resolveQualifiedPurposeBindingsForAgentSpawn(input: Readonly<{
    agentId: string;
    bindings: ConnectedServiceBindingsV2;
    contributions: AgentSpawnPurposeContributions;
}>): readonly QualifiedConnectedAccountPurposeBindingV1[] {
    return resolveQualifiedPurposeBindingSnapshotForAgentSpawn(input)?.bindings
        ?? Object.freeze([]);
}

export function resolveQualifiedRequestAuthPurposeBindingsForAgentSpawn(
    input: Readonly<{
        agentId: string;
        bindings: ConnectedServiceBindingsV2;
        contributions: AgentSpawnPurposeContributions;
    }>,
): readonly QualifiedConnectedAccountPurposeBindingV1[] {
    const snapshot =
        resolveQualifiedPurposeBindingSnapshotForAgentSpawn(input);
    return resolveQualifiedRequestAuthPurposeBindingsFromSnapshot(snapshot);
}

export function resolveQualifiedRequestAuthPurposeBindingsFromSnapshot(
    snapshot: AgentSpawnQualifiedPurposeBindingSnapshot | null,
): readonly QualifiedConnectedAccountPurposeBindingV1[] {
    if (!snapshot?.requestAuthUses?.length) return Object.freeze([]);
    const requestAuthPurposeKeys = new Set(
        snapshot.requestAuthUses.map((use) =>
            qualifiedPurposeKey(use.purpose),
        ),
    );
    return Object.freeze(snapshot.bindings.filter((binding) =>
        requestAuthPurposeKeys.has(qualifiedPurposeKey(binding.purpose))));
}

export function resolveQualifiedPurposeBindingSnapshotForAgentSpawn(input: Readonly<{
    agentId: string;
    bindings: ConnectedServiceBindingsV2;
    contributions: AgentSpawnPurposeContributions;
    catalogEntry?: AgentSpawnPurposeCatalogEntry | null;
    purposeDemand?: 'agent';
    sessionSource?: 'local' | 'cloud';
    teamCredentialBindings?: import('@happier-dev/protocol/teams').SessionTeamCredentialBindingIntentListV1;
}>): AgentSpawnQualifiedPurposeBindingSnapshot | null {
    const declarations = resolveLaunchPurposeDeclarations(input);
    return projectQualifiedPurposeBindingSnapshot(input, declarations);
}

/** Request-auth material and its HTTP listener need the same foreground owner. */
export function foregroundLaunchNeedsRequestAuthService(input: Readonly<{
    agentId: string;
    contributions: AgentSpawnPurposeContributions;
    catalogEntry: AgentCatalogEntry;
    bindings?: ConnectedServiceBindingsV2 | null;
    modelSelection?: SessionModelSelection | null;
    hasPreviousBinding: boolean;
    hasPreset: boolean;
}>): boolean {
    const { bindings, catalogEntry, modelSelection } = input;
    const declarations = resolveLaunchPurposeDeclarations({ ...input, bindings: bindings ?? undefined });
    if (!declarations.some(({ snapshot }) => snapshot.requestAuthUses?.length)) return false;
    // These choices can still supply a binding when the launch is prepared.
    if (input.hasPreviousBinding || input.hasPreset || (modelSelection && isSessionModelRefSourceBound(modelSelection.ref))) return true;
    // The released service-keyed ingress already resolved defaults to native when no bindings were supplied.
    // Qualified Agent defaults can instead be opened later by the service's purpose owner.
    if (!bindings) return !isLegacyServiceKeyedCompatibilityCatalogAgent(catalogEntry);
    const snapshot = projectQualifiedPurposeBindingSnapshot({ ...input, bindings }, declarations);
    return resolveQualifiedRequestAuthPurposeBindingsFromSnapshot(snapshot).length > 0;
}

function projectQualifiedPurposeBindingSnapshot(
    input: Parameters<typeof resolveQualifiedPurposeBindingSnapshotForAgentSpawn>[0],
    declarations: ReturnType<typeof resolveLaunchPurposeDeclarations>,
): AgentSpawnQualifiedPurposeBindingSnapshot | null {
    if (!declarations.length) return null;
    assertLaunchPurposeDeliverySupported({ declarations, readDeliveryMode: scope => {
        for (const service of scope.serviceRefs) {
            const selection = input.bindings.bindingsByServiceId[buildQualifiedPluginContributionKey(service)];
            if (selection?.source === 'team_resource') return selection.deliveryMode;
        }
        return null;
    } });
    const snapshots = declarations.map(declaration => {
        return projectConnectedServiceBindingsToQualifiedPurposeBindingSnapshot({ consumer: declaration.consumer,
            declarations: declaration.declarations, bindings: input.bindings });
    });
    const snapshot = { purposes: snapshots.flatMap(value => value.purposes), bindings: snapshots.flatMap(value => value.bindings),
        ...(snapshots.some(value => value.directMaterialOrigins) ? { directMaterialOrigins: snapshots.flatMap(value => value.directMaterialOrigins ?? []) } : {}) };
    const launch = mergeLaunchPurposeDeclarationSnapshots(declarations.map(declaration => declaration.snapshot));
    return {
        ...snapshot,
        ...(snapshot.directMaterialOrigins ? { directMaterialOrigins: snapshot.directMaterialOrigins.map(origin => {
            const binding = input.teamCredentialBindings?.find(binding => binding.slot.kind === 'connected_service_purpose'
                && qualifiedPurposeKey(binding.slot.purpose) === qualifiedPurposeKey(origin.purpose)
                && binding.resourceId === origin.resourceId && binding.deliveryMode === 'direct');
            return binding && 'teamId' in binding ? { ...origin, teamId: binding.teamId } : origin;
        }) } : {}),
        authorizedPurposes: launch.authorizedPurposes,
        fileMaterializationPurposes: launch.fileMaterializationPurposes,
        ...(launch.requestAuthUses
            ? { requestAuthUses: launch.requestAuthUses }
            : {}),
        ...(launch.fileEnvironmentUses
            ? { fileEnvironmentUses: launch.fileEnvironmentUses }
            : {}),
        ...(launch.environmentUses
            ? { environmentUses: launch.environmentUses }
            : {}),
        ...(launch.environmentUnsetUses
            ? { environmentUnsetUses: launch.environmentUnsetUses }
            : {}),
    };
}

/** A model/catalog probe demands Agent authentication, never credentials for
 * optional machine CLIs saved alongside the Agent's selection. Narrow the
 * compatibility ingress and its snapshot together before credential admission. */
export function resolveQualifiedPurposeBindingsForAgentProbe(input: Readonly<{
    agentId: string;
    bindings: ConnectedServiceBindingsV2;
    contributions: AgentSpawnPurposeContributions;
    catalogEntry?: AgentSpawnPurposeCatalogEntry | null;
}>): Readonly<{
    bindings: ConnectedServiceBindingsV2;
    snapshot: AgentSpawnQualifiedPurposeBindingSnapshot | null;
}> {
    const declarations = resolveLaunchPurposeDeclarations({ ...input, purposeDemand: 'agent' });
    const serviceKeys = new Set(declarations.flatMap(declaration => declaration.snapshot.authorizedPurposes
        .flatMap(scope => scope.serviceRefs.map(buildQualifiedPluginContributionKey))));
    const bindings: ConnectedServiceBindingsV2 = { v: 2, bindingsByServiceId: Object.fromEntries(
        Object.entries(input.bindings.bindingsByServiceId).filter(([key]) => serviceKeys.has(key)),
    ) };
    return { bindings, snapshot: projectQualifiedPurposeBindingSnapshot({ ...input, bindings }, declarations) };
}

export function readNativeModelAuthSelection(input: Parameters<typeof resolveQualifiedPurposeBindingsForAgentProbe>[0]
    & Readonly<{ modelId?: string }>) {
    const { bindings, snapshot } = resolveQualifiedPurposeBindingsForAgentProbe(input);
    const serviceId = readNativeModelConnectedAccountServiceId({
        modelId: input.modelId,
        configuredServiceIds: Object.keys(bindings.bindingsByServiceId),
        authorizedPurposes: snapshot?.authorizedPurposes,
    });
    const group = snapshot?.bindings.find(({ target }) => target.kind === 'group'
        && (!serviceId || buildQualifiedPluginContributionKey(target.service) === serviceId))?.target;
    if (group?.kind === 'group') return group;
    const usesOwnSignIn = Object.entries(bindings.bindingsByServiceId).some(([key, binding]) =>
        (!serviceId || key === serviceId)
        && (binding.source === 'native' || (binding.source === 'connected' && binding.selection === 'profile')));
    return usesOwnSignIn ? { kind: 'own_sign_in' } as const : undefined;
}

export async function activateConnectedAccountRequestAuthForSpawn(input: Readonly<{
    materializationId: string;
    materializedRootDir: string;
    httpPort: number;
    subject: ConnectedAccountRequestAuthSubject;
    registry: Pick<
        ConnectedAccountRequestAuthSubjectRegistry,
        'activate' | 'retire'
    >;
    launchResourceScope: Pick<ProviderLaunchResourceScope, 'register'>;
}>): Promise<ConnectedAccountRequestAuthCapabilityDescriptor> {
    const descriptor = await input.registry.activate({
        subject: input.subject,
        materializedRootDir: input.materializedRootDir,
        materializationId: input.materializationId,
        httpPort: input.httpPort,
    });
    let retired = false;
    const retire = async () => {
        if (retired) return;
        retired = true;
        await input.registry.retire(descriptor);
    };
    try {
        input.launchResourceScope.register({
            onFailure: retire,
            onExit: retire,
        });
    } catch (error) {
        await retire();
        throw error;
    }
    return descriptor;
}
