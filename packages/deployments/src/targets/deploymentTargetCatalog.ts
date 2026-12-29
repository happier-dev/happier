import { z } from '@happier-dev/protocol/zodRuntimePolicy';
import { DeploymentOwnServerTargetMachinesV1Schema } from '@happier-dev/protocol/deployments/deploymentEnvironmentCreateV1';
import type { DeploymentReceiptHeaderV1, DeploymentTargetLinkHeaderV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DEPLOYMENT_SKIPPED_STATE_V1 } from '@happier-dev/protocol/deployments/deploymentStateV1';
import { readDeploymentTargetReferenceRolesV1 } from '@happier-dev/protocol/plugins/contributions/v2';
import { buildQualifiedPluginContributionKey, qualifyPluginContributionReferenceV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { resolvePluginActionConnectedAccountUseRequestsV2 } from '@happier-dev/protocol/plugins/manifest/v2';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { resolveDeploymentTargetPlansTextV1, type DeploymentTargetContributionV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargets';
import { isRecord } from '@happier-dev/protocol/common/records';
import { DeploymentTargetLinkProviderContentV1Schema, type DeploymentTargetLinkProviderContentV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contributionIdentity';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/publicTypes';
import type { DeploySuggestionCatalogV1, DeploySuggestionTargetPortRowV1 } from '@happier-dev/protocol/deployments/suggestions/deploySuggestionsV1';
import type { PluginPortableReleaseManifestV1 } from '@happier-dev/protocol/plugins/availability';

export type DeploymentTargetDeclarationV1 = Readonly<{ pluginId: string; identity: PluginContributionIdentityV1; definition: DeploymentTargetContributionV1 }>;
import { DeploymentOwnServerTargetLinkContentV1Schema, DeploymentTargetV1Schema, type DeploymentTargetV1 } from '@happier-dev/deployments/contracts/v1';

/**
 * The name a person knows a linked provider resource by, as the provider recorded it: a Preview's name, else the
 * project or Worker name captured at preparation, else the selected target's declared presentation name.
 */
export function readPlatformResourceName(content: Partial<DeploymentTargetLinkProviderContentV1> | undefined,
    providerName?: string | null): string | null {
  const environment = content?.providerEnvironment?.selection;
  if (environment?.kind === 'preview' && typeof environment.previewName === 'string') return environment.previewName;
  return content?.preparedNative?.projectName
    ?? (environment?.kind === 'script' && typeof environment.scriptName === 'string' ? environment.scriptName : null)
    ?? providerName ?? null;
}

/** A name acknowledged by the provider for a resource Happier created. */
export function readCreatedPlatformResourceName(provider: DeploymentTargetLinkProviderContentV1 | undefined): string | null {
  return provider?.providerResourceOrigin === 'created' ? readPlatformResourceName(provider) : null;
}

/** Project the provider's acknowledged database identity and its presentation into link content. */
export function readManagedDataLinkProviderContentV1(credentialPrincipal: unknown, value: unknown, requestedName?: unknown) {
    if (!isRecord(value) || value.status === 'outcome_unknown' || value.status === 'unavailable' || value.status === 'adoption_required') return null;
    const name = typeof value.serviceName === 'string' && value.serviceName ? value.serviceName
        : typeof requestedName === 'string' && requestedName ? requestedName : undefined;
    const parsed = DeploymentTargetLinkProviderContentV1Schema.safeParse({ credentialPrincipal,
        providerIdentity: value.providerIdentity, providerEnvironment: value.providerEnvironment,
        ...(value.providerResourceOrigin === undefined ? {} : { providerResourceOrigin: value.providerResourceOrigin }),
        ...(name ? { preparedNative: { projectName: name } } : {}),
        ...(typeof value.engine === 'string' ? { data: { engine: value.engine,
            ...(typeof value.engineVersion === 'number' || typeof value.engineVersion === 'string' ? { version: String(value.engineVersion) }
                : typeof value.version === 'string' ? { version: value.version } : {}),
            ...(value.providerConsole === undefined ? {} : { providerConsole: value.providerConsole }) } } : {}) });
    return parsed.success ? parsed.data : null;
}

/** The consumed S0 daemon contribution. Role references use the public Action front door. */
export const OWN_SERVER_DEPLOYMENT_TARGET_V1: DeploymentTargetV1 = DeploymentTargetV1Schema.parse({
    v: 1, id: 'own-server', ...readOwnServerDeploymentTargetDeclarationV1(),
    role: 'runtime', targetKind: 'ownServer', title: 'Own server', icon: 'server-outline',
    accepts: ['static', 'server', 'container', 'compose'], needs: [],
    sources: { gitIntegration: ['github', 'gitlab', 'bitbucket', 'azure-devops'], upload: false },
    targetSchema: z.toJSONSchema(DeploymentOwnServerTargetLinkContentV1Schema, { target: 'draft-7', io: 'input' }),
    linkSchema: z.toJSONSchema(z.strictObject({ machines: DeploymentOwnServerTargetMachinesV1Schema }),
        { target: 'draft-7', io: 'input' }),
});

const hostCatalog = createDeploymentTargetCatalogV1([OWN_SERVER_DEPLOYMENT_TARGET_V1]);

/** Qualifies the admitted declaration's local references at the host projection boundary. */
function normalizeTarget(entry: DeploymentTargetDeclarationV1): DeploymentTargetV1 {
    const roles: Record<string, unknown> = {};
    for (const binding of readDeploymentTargetReferenceRolesV1(entry.definition)) {
        const ref = binding.targetFamily === 'actions'
            ? { kind: 'plugin', actionId: formatQualifiedPluginActionId({ pluginId: entry.pluginId, localId: binding.reference }) }
            : { kind: 'plugin', resourceId: buildQualifiedPluginContributionKey({ pluginId: entry.pluginId, localId: binding.reference }) };
        const group = binding.path[1]!;
        const leaf = binding.path[2];
        if (leaf === undefined) roles[group] = ref;
        else {
            const existing = roles[group];
            const nested = existing && typeof existing === 'object' ? existing : {};
            Object.assign(nested, { [leaf]: ref });
            roles[group] = nested;
        }
    }
    if (entry.definition.role === 'data' && entry.definition.dataV1?.database !== undefined) {
        roles.database = entry.definition.dataV1.database;
    }
    if (entry.definition.role === 'data') {
        if (entry.definition.dataV1?.branches?.previewChoices) {
            roles.branches = Object.assign(roles.branches ?? {}, { previewChoices: true });
        }
        if (entry.definition.dataV1?.branches?.providerNativePreview) {
            roles.branches = Object.assign(roles.branches ?? {}, { providerNativePreview: true });
        }
        if (entry.definition.dataV1?.connectionSecret?.previewSaveDuringBranchCreate) {
            roles.connectionSecret = Object.assign(roles.connectionSecret ?? {}, { previewSaveDuringBranchCreate: true });
        }
        for (const group of ['branches', 'connectionSecret'] as const) {
            const previewInput = entry.definition.dataV1?.[group]?.previewInput;
            if (previewInput !== undefined) roles[group] = Object.assign(roles[group] ?? {}, { previewInput });
        }
    }
    const normalizedRoles = entry.definition.role === 'runtime' ? { actions: roles }
        : entry.definition.dataV1 === undefined ? {} : { dataV1: roles };
    return DeploymentTargetV1Schema.parse({ ...entry.definition, v: 1,
        ...(entry.definition.plans === undefined ? {} : { plans: resolveDeploymentTargetPlansTextV1(entry.definition.plans) }),
        source: { kind: 'plugin', contribution: entry.identity }, ...normalizedRoles,
    });
}

/** One catalog owns host identity; consumers never branch on a target/provider id. */
export function readDeploymentTargetV1(source: DeploymentTargetV1['source'],
    declarations: readonly DeploymentTargetDeclarationV1[] = [],
): DeploymentTargetV1 | null {
    if (source.kind === 'host') return hostCatalog.read(source);
    const declaration = declarations.find(entry => entry.identity.pluginId === source.contribution.pluginId
        && entry.identity.localId === source.contribution.localId);
    return declaration ? createDeploymentTargetCatalogV1([normalizeTarget(declaration)]).read(source) : null;
}

export function listDeploymentTargetsV1(declarations: readonly DeploymentTargetDeclarationV1[] = []): readonly DeploymentTargetV1[] {
    return declarations.length === 0 ? hostCatalog.list()
        : createDeploymentTargetCatalogV1([OWN_SERVER_DEPLOYMENT_TARGET_V1, ...declarations.map(normalizeTarget)]).list();
}

/** Account clients and Machine hosts normalize the same admitted deployment-target declarations. */
export function listDeploymentTargetsFromManifestsV1(declarations: readonly Readonly<{ manifest: PluginPortableReleaseManifestV1 }>[]): readonly DeploymentTargetV1[] {
    return listDeploymentTargetsV1(declarations.flatMap(({ manifest }) => (manifest.contributes.deploymentTargets ?? []).map(definition => ({
        pluginId: manifest.id, identity: { pluginId: manifest.id, localId: definition.id }, definition,
    }))));
}


/** Readable during cyclic host initialization: this declaration uses no module-initialized values. */
export function readOwnServerDeploymentTargetDeclarationV1() {
    return {
        source: { kind: 'host', id: 'own-server' },
        actions: {
            inspect: { kind: 'host', actionId: 'deployments.environments.get' },
            link: { kind: 'host', actionId: 'deployments.targets.link' },
            deploy: { kind: 'host', actionId: 'deployments.deploy' },
            observe: { kind: 'host', actionId: 'deployments.receipts.get' },
            rollback: { kind: 'host', actionId: 'deployments.rollback' },
            teardown: { kind: 'host', actionId: 'deployments.teardown' },
        },
    } as const satisfies Pick<Extract<DeploymentTargetV1, { role: 'runtime' }>, 'source' | 'actions'>;
}

// One name per export: the CLI's declaration bundler can't read a destructured one.
const ownServerDeploymentTargetDeclaration = readOwnServerDeploymentTargetDeclarationV1();
export const OWN_SERVER_DEPLOYMENT_TARGET_SOURCE_V1 = ownServerDeploymentTargetDeclaration.source;
/** Native runtime Actions shared by the target declaration and its capability projections. */
export const OWN_SERVER_DEPLOYMENT_TARGET_ACTIONS_V1 = ownServerDeploymentTargetDeclaration.actions;

/** Resource removal follows the target's declared teardown role; an unlinked record has no workload to stop. */
export function selectDeploymentTargetTeardownAvailableV1(
    source: DeploymentTargetV1['source'] | undefined,
    targets: readonly Readonly<{ pluginId: string; targetId: string; teardown?: true; branchTeardown?: true }>[],
): boolean {
    if (!source) return true;
    if (source.kind === 'host') return source.id === OWN_SERVER_DEPLOYMENT_TARGET_SOURCE_V1.id
        && Boolean(OWN_SERVER_DEPLOYMENT_TARGET_ACTIONS_V1.teardown);
    return targets.some(target => target.pluginId === source.contribution.pluginId
        && target.targetId === source.contribution.localId && target.teardown === true);
}

/** One removal choice owner for app and Action preparation; only Happier-created plugin resources or branches allow provider delete. */
export function selectDeploymentTargetRemovalChoicesV1(
    source: DeploymentTargetV1['source'] | undefined,
    targets: Parameters<typeof selectDeploymentTargetTeardownAvailableV1>[1],
    origin?: DeploymentTargetLinkProviderContentV1['providerResourceOrigin'],
): Readonly<{ choices: readonly ('unlink' | 'delete')[]; defaultChoice: 'unlink' | 'delete' }> {
    const canDelete = source?.kind === 'plugin'
        ? origin === 'created'
            ? selectDeploymentTargetTeardownAvailableV1(source, targets)
            : origin === 'createdBranch'
                ? targets.some(target => target.pluginId === source.contribution.pluginId
                    && target.targetId === source.contribution.localId && target.branchTeardown === true)
                : false
        : selectDeploymentTargetTeardownAvailableV1(source, targets);
    return { choices: canDelete ? ['unlink', 'delete'] : ['unlink'],
        defaultChoice: canDelete && (origin === 'created' || origin === 'createdBranch') ? 'delete' : 'unlink' };
}

/**
 * A native rollout must publish running before any build or activation.
 * A settled first-deploy refusal on a fresh own-server link never held native custody (DR4 D27).
 */
export function isUnstartedDeploymentFirstDeployFailureV1(input: Readonly<{
    isOwnServer: boolean;
    predecessorTargetLinkId?: string | null | undefined;
    latest: Readonly<{ operation: string; state: string; started: boolean; settled: boolean }>;
    hasEarlierNonSkipped: boolean;
}>): boolean {
    return input.isOwnServer && !input.predecessorTargetLinkId
        && input.latest.operation === 'deploy' && input.latest.state === 'failed'
        && input.latest.settled && !input.latest.started && !input.hasEarlierNonSkipped;
}

export type DeploymentTargetDispositionReceiptV1 = Pick<
    DeploymentReceiptHeaderV1,
    'id' | 'targetLinkId' | 'operation' | 'state' | 'startedAtMs' | 'settledAtMs'
>;

/** An unlinked or detached predecessor passed nothing on to this link. One missing from the retained headers still counts. */
export function selectHeldDeploymentPredecessorIdV1(predecessorTargetLinkId: string | null | undefined,
    retainedLinks: readonly Pick<DeploymentTargetLinkHeaderV1, 'id' | 'deletedAtMs' | 'detachedAtMs'>[],
): string | undefined {
    const predecessor = retainedLinks.find(link => link.id === predecessorTargetLinkId);
    return predecessor && (predecessor.deletedAtMs !== undefined || predecessor.detachedAtMs !== undefined)
        ? undefined : predecessorTargetLinkId ?? undefined;
}

/**
 * Whether removing a retained target link requires native teardown (Stop and remove) before unlink/delete.
 * Shares the canonical custody predicate with the server disposition owner.
 */
export function deploymentTargetLinkRequiresTeardownV1(
    link: Pick<DeploymentTargetLinkHeaderV1, 'id' | 'state' | 'source' | 'targetKind' | 'activeDeploymentId' | 'predecessorTargetLinkId' | 'deletedAtMs' | 'detachedAtMs'>,
    history: Readonly<{ items: readonly DeploymentTargetDispositionReceiptV1[]; complete: boolean }> | null,
    retainedLinks: readonly Pick<DeploymentTargetLinkHeaderV1, 'id' | 'deletedAtMs' | 'detachedAtMs'>[] = [],
): boolean {
    if (link.state === 'detached' || link.detachedAtMs !== undefined || link.deletedAtMs !== undefined) return false;
    if (link.activeDeploymentId !== undefined || link.state !== 'configured') return true;
    if (!history || !history.complete) return true;
    const attempts = history.items.filter(receipt => receipt.targetLinkId === link.id && receipt.state !== DEPLOYMENT_SKIPPED_STATE_V1);
    if (attempts.length === 0) return false;
    const latest = attempts[0]!;
    return !isUnstartedDeploymentFirstDeployFailureV1({
        isOwnServer: link.source.kind === 'host' && link.targetKind === 'ownServer',
        predecessorTargetLinkId: selectHeldDeploymentPredecessorIdV1(link.predecessorTargetLinkId, retainedLinks),
        latest: {
            operation: latest.operation,
            state: latest.state,
            started: latest.startedAtMs !== undefined,
            settled: latest.settledAtMs !== undefined,
        },
        hasEarlierNonSkipped: attempts.length > 1,
    });
}

export interface DeploymentTargetCatalogV1 {
    list(): readonly DeploymentTargetV1[];
    read(source: DeploymentTargetV1['source']): DeploymentTargetV1 | null;
}

function sourceKey(source: DeploymentTargetV1['source']): string {
    return source.kind === 'host' ? JSON.stringify(['host', source.id])
        : JSON.stringify(['plugin', source.contribution.pluginId, source.contribution.localId]);
}

/** Consumes admitted normalized targets; declaration and invocation admission stay with their owners. */
export function createDeploymentTargetCatalogV1(targets: readonly DeploymentTargetV1[]): DeploymentTargetCatalogV1 {
    const bySource = new Map<string, DeploymentTargetV1>();
    for (const target of targets) {
        const key = sourceKey(target.source);
        if (bySource.has(key)) throw new TypeError('Duplicate admitted deployment target identity.');
        bySource.set(key, target);
    }
    const list = Object.freeze([...targets]);
    return Object.freeze({
        list: () => list,
        read: (source: DeploymentTargetV1['source']) => bySource.get(sourceKey(source)) ?? null,
    });
}


type ConnectedAccountManifest = Parameters<typeof resolvePluginActionConnectedAccountUseRequestsV2>[0];

/** An Action's declared `credentialRef` purpose and the connected service its HostAccess scope names. */
export function readPluginActionCredentialPurposeV1(manifest: ConnectedAccountManifest, localId: string) {
    const action = manifest.contributes.actions.find(entry => entry.id === localId);
    const purpose = action?.connectedAccountPurposeBindings?.find(entry => entry.path === 'credentialRef')?.purpose;
    if (!purpose) return null;
    const request = resolvePluginActionConnectedAccountUseRequestsV2(manifest, localId)?.find(entry => entry.request.id === purpose);
    const reference = request?.request.scope.serviceRefs[0];
    return reference ? { purpose, service: qualifyPluginContributionReferenceV1(reference, manifest.id) } : null;
}

/** The connected service a contributed runtime target needs: its inspect Action's credential service. */
function readDeploymentTargetConnectedServiceV1(target: DeploymentTargetV1, manifests: readonly Readonly<{ manifest: ConnectedAccountManifest }>[]) {
    if (target.source.kind !== 'plugin' || target.role !== 'runtime') return null;
    const { pluginId, localId } = target.source.contribution;
    const manifest = manifests.find(entry => entry.manifest.id === pluginId)?.manifest;
    const declaration = manifest?.contributes.deploymentTargets?.find(entry => entry.id === localId);
    const inspect = declaration?.role === 'runtime' ? declaration.actions.inspect : undefined;
    return manifest && typeof inspect === 'string' ? readPluginActionCredentialPurposeV1(manifest, inspect)?.service ?? null : null;
}

/** A provider's presentation name comes from its declaration; qualified identities are selectors. */
export function readDeploymentTargetDisplayNameV1(target: Pick<DeploymentTargetV1, 'title'>): string {
    return resolvePluginLocalizedStringV2Text(target.title);
}

/** Reference Actions can join Links backed by the same declared Connected Account service. */
export function readDeploymentDatabaseReferenceV1(runtime: DeploymentTargetV1, data: DeploymentTargetV1,
    manifests: readonly Readonly<{ manifest: PluginPortableReleaseManifestV1 }>[],
): Readonly<{ actionId: string; providerName: string }> | null {
    if (data.role !== 'data' || data.source.kind !== 'plugin') return null;
    const reference = data.dataV1?.connectionSecret?.reference;
    if (reference?.kind !== 'plugin') return null;
    const service = readDeploymentTargetConnectedServiceV1(runtime, manifests);
    const { pluginId, localId } = data.source.contribution;
    const manifest = manifests.find(entry => entry.manifest.id === pluginId)?.manifest;
    const declaration = manifest?.contributes.deploymentTargets?.find(entry => entry.id === localId);
    const action = declaration?.role === 'data' ? declaration.dataV1?.connectionSecret?.reference : undefined;
    const dataService = action && manifest ? readPluginActionCredentialPurposeV1(manifest, action)?.service : null;
    if (!service || !dataService || buildQualifiedPluginContributionKey(service) !== buildQualifiedPluginContributionKey(dataService)) return null;
    return { actionId: reference.actionId, providerName: readDeploymentTargetDisplayNameV1(runtime) };
}

/** Both hosts consume the normalized catalog; no suggestion-specific target list is maintained. */
export function projectDeploymentSuggestionTargetsV1(targets: readonly DeploymentTargetV1[],
    manifests: readonly Readonly<{ manifest: ConnectedAccountManifest }>[] = [],
): Readonly<{ targets: DeploySuggestionTargetPortRowV1[]; stores: DeploySuggestionCatalogV1['stores'] }> {
    return {
        targets: targets.flatMap(target => target.role === 'runtime' ? [{
            id: target.source.kind === 'host' ? target.source.id
                : buildQualifiedPluginContributionKey(target.source.contribution),
            title: readDeploymentTargetDisplayNameV1(target),
            targetClass: target.source.kind === 'host' ? 'ownServer' as const : 'platform' as const,
            availability: 'available' as const,
            ...(() => {
                const service = readDeploymentTargetConnectedServiceV1(target, manifests);
                return service ? { connectedService: service } : {};
            })(),
            ...(target.accepts === undefined ? {} : { accepts: target.accepts }),
            ...(target.needs === undefined ? {} : { needs: target.needs }),
            ...(target.sources === undefined ? {} : { sources: target.sources }),
            ...(target.plans === undefined ? {} : { plans: target.plans }),
        }] : []),
        // A store is a managed database the person can create on a data target that declares its engine. A saved
        // store's own identity stays with the selected-target owner; the recommendation names the target and engine.
        stores: targets.flatMap(target => target.role === 'data' && target.source.kind === 'plugin' && target.dataV1?.database ? [{
            id: buildQualifiedPluginContributionKey(target.source.contribution),
            engine: target.dataV1.database.engineId,
            title: readDeploymentTargetDisplayNameV1(target),
        }] : []),
    };
}
