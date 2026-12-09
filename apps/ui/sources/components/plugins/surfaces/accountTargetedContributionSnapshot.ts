import { PluginError } from '@happier-dev/plugin-sdk';
import {
    resolveManifestTargetedContributions,
    type TargetedContributionManifestDeclaration,
    type TargetedContributionManifestSnapshot,
} from '@happier-dev/cli-common/plugins/registration';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import {
    PLUGIN_UI_TARGETED_CONTRIBUTIONS_MAX_V1,
    projectPluginUiTargetedContributionIdentityV1,
    projectPluginUiTargetedContributionsV1,
} from '@happier-dev/protocol/plugins/ui/targetedContributions';
import { pluginSourceCustodyV1Equal, type PluginSourceCustodyV1 } from '@happier-dev/protocol/plugins/runtime/sourceCustody';
import type { PluginUiAccountExecutableOrigin } from '../reactNative/executableModuleHost';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { createPluginSurfaceTargetedDeclarationSource } from './pluginSurfaceTargetedDeclarations';

type AccountTargetedContributionInput = Parameters<typeof createPluginSurfaceTargetedDeclarationSource>[0]
    & Readonly<{ origin: PluginUiAccountExecutableOrigin }>;

type CachedDeclarationFingerprint = Readonly<{
    manifest: TargetedContributionManifestDeclaration['manifest'];
    pluginId: string;
    pluginContributionPoints: readonly TargetedManifest['contributes']['pluginContributionPoints'][number][];
    targetedPluginContributions: readonly TargetedManifest['contributes']['targetedPluginContributions'][number][];
    actions: readonly TargetedManifest['contributes']['actions'][number][];
    renderers: readonly TargetedManifest['contributes']['ui']['renderers'][number][];
    actionResultContractIds: readonly string[] | undefined;
    occurrenceId: string;
    sourceCustody: PluginSourceCustodyV1;
    targetSourceCustody: PluginSourceCustodyV1 | undefined;
    operationSourcesKey: string;
}>;

type CachedTargetedAdmissionEntry = Readonly<{
    scopeKey: string | null;
    declarations: readonly CachedDeclarationFingerprint[];
    unavailablePlugins: TargetedContributionManifestSnapshot['unavailablePlugins'];
    result: ReturnType<typeof resolveManifestTargetedContributions>;
}>;

export type TargetedContributionAdmissionScope = Readonly<{
    targetPluginId: string;
    pointId?: string;
    protocol?: Readonly<{ id: string; version: number }>;
}>;

type TargetedManifest = TargetedContributionManifestDeclaration['manifest'];
const EMPTY_CONTRIBUTION_POINTS = Object.freeze([]) as unknown as TargetedManifest['contributes']['pluginContributionPoints'];
const EMPTY_TARGETED_CONTRIBUTIONS = Object.freeze([]) as unknown as TargetedManifest['contributes']['targetedPluginContributions'];
const EMPTY_ACTIONS = Object.freeze([]) as unknown as TargetedManifest['contributes']['actions'];
const EMPTY_RENDERERS = Object.freeze([]) as unknown as TargetedManifest['contributes']['ui']['renderers'];
const scopedManifestProjectionCache = new WeakMap<
    TargetedContributionManifestDeclaration['manifest'],
    Map<string, TargetedContributionManifestDeclaration['manifest']>
>();

function buildAdmissionScopeKey(scope: TargetedContributionAdmissionScope | undefined): string | null {
    if (!scope) return null;
    if (scope.protocol) {
        return `${scope.targetPluginId}\u0000${scope.pointId ?? '*'}\u0000${scope.protocol.id}\u0000${scope.protocol.version}`;
    }
    return `${scope.targetPluginId}\u0000${scope.pointId ?? '*'}`;
}

function collectReferencedActionAndRendererIds(
    targeted: readonly TargetedManifest['contributes']['targetedPluginContributions'][number][],
    extraActionIds: ReadonlySet<string> | undefined,
): Readonly<{ actionIds: Set<string> | undefined; rendererIds: Set<string> | undefined }> {
    let referencedActionIds: Set<string> | undefined = extraActionIds && extraActionIds.size > 0
        ? new Set(extraActionIds)
        : undefined;
    let referencedRendererIds: Set<string> | undefined;
    for (let i = 0; i < targeted.length; i += 1) {
        const entry = targeted[i]!;
        const ops = entry.operations;
        if (ops) {
            for (const role in ops) {
                if (!Object.hasOwn(ops, role)) continue;
                const localId = ops[role];
                if (typeof localId === 'string') {
                    (referencedActionIds ??= new Set()).add(localId);
                }
            }
        }
        const surfaces = entry.surfaces;
        if (surfaces) {
            for (const role in surfaces) {
                if (!Object.hasOwn(surfaces, role)) continue;
                const binding = surfaces[role];
                if (!binding) continue;
                if (typeof binding.renderer === 'string') {
                    (referencedRendererIds ??= new Set()).add(binding.renderer);
                }
                const fallbacks = binding.fallbackRenderers;
                if (fallbacks) {
                    for (let f = 0; f < fallbacks.length; f += 1) {
                        const fallbackId = fallbacks[f];
                        if (typeof fallbackId === 'string') {
                            (referencedRendererIds ??= new Set()).add(fallbackId);
                        }
                    }
                }
            }
        }
    }
    return { actionIds: referencedActionIds, rendererIds: referencedRendererIds };
}

function projectManifestForTargetedScope(
    manifest: TargetedContributionManifestDeclaration['manifest'],
    scope: TargetedContributionAdmissionScope,
    scopeKey: string,
    extraActionIds?: ReadonlySet<string>,
): TargetedContributionManifestDeclaration['manifest'] {
    const isTarget = manifest.id === scope.targetPluginId;
    const originalPoints = manifest.contributes.pluginContributionPoints;
    const originalTargeted = manifest.contributes.targetedPluginContributions;
    const originalActions = manifest.contributes.actions;
    const originalRenderers = manifest.contributes.ui.renderers;
    const cacheKey = extraActionIds && extraActionIds.size > 0
        ? `${scopeKey}\u0001${[...extraActionIds].sort().join('\u0002')}`
        : scopeKey;
    let byScope = scopedManifestProjectionCache.get(manifest);
    const cached = byScope?.get(cacheKey);
    if (cached) return cached;
    let pointsChanged = false;
    let points: TargetedManifest['contributes']['pluginContributionPoints'];
    if (!isTarget) {
        points = EMPTY_CONTRIBUTION_POINTS;
        pointsChanged = originalPoints.length > 0;
    } else if (scope.pointId === undefined && scope.protocol === undefined) {
        points = originalPoints;
    } else {
        const filteredPoints: TargetedManifest['contributes']['pluginContributionPoints'][number][] = [];
        for (let i = 0; i < originalPoints.length; i += 1) {
            const point = originalPoints[i]!;
            if (scope.pointId !== undefined && point.id !== scope.pointId) {
                pointsChanged = true;
                continue;
            }
            if (scope.protocol !== undefined) {
                const matchingProtocols = point.protocols.filter((p) => (
                    p.id === scope.protocol!.id && p.version === scope.protocol!.version
                ));
                if (matchingProtocols.length !== point.protocols.length) {
                    pointsChanged = true;
                    filteredPoints.push(Object.freeze({
                        ...point,
                        protocols: Object.freeze(matchingProtocols),
                    }) as TargetedManifest['contributes']['pluginContributionPoints'][number]);
                    continue;
                }
            }
            filteredPoints.push(point);
        }
        points = pointsChanged
            ? (filteredPoints.length === 0 ? EMPTY_CONTRIBUTION_POINTS : Object.freeze(filteredPoints) as unknown as TargetedManifest['contributes']['pluginContributionPoints'])
            : originalPoints;
    }
    const targeted = originalTargeted.length === 0
        ? EMPTY_TARGETED_CONTRIBUTIONS
        : originalTargeted.filter((entry) => (
            entry.target.pluginId === scope.targetPluginId
            && (scope.pointId === undefined || entry.target.pointId === scope.pointId)
            && (scope.protocol === undefined
                || (entry.protocol.id === scope.protocol.id && entry.protocol.version === scope.protocol.version))
        ));
    const targetedChanged = targeted.length !== originalTargeted.length;
    // Prune actions and UI renderers not referenced by any scoped targeted contribution
    // (or cross-occurrence operationSourcesByContributionId binding) so admission never
    // projects unrelated plugin catalogs.
    let actions: TargetedManifest['contributes']['actions'] = originalActions;
    let renderers: TargetedManifest['contributes']['ui']['renderers'] = originalRenderers;
    if (targeted.length === 0 && (!extraActionIds || extraActionIds.size === 0)) {
        actions = EMPTY_ACTIONS;
        renderers = EMPTY_RENDERERS;
    } else {
        const { actionIds: referencedActionIds, rendererIds: referencedRendererIds } = collectReferencedActionAndRendererIds(
            targeted,
            extraActionIds,
        );
        if (originalActions.length > 0) {
            if (!referencedActionIds) {
                actions = EMPTY_ACTIONS;
            } else {
                const kept = originalActions.filter((action) => referencedActionIds.has(action.id));
                if (kept.length !== originalActions.length) {
                    actions = kept.length === 0 ? EMPTY_ACTIONS : Object.freeze(kept) as unknown as TargetedManifest['contributes']['actions'];
                }
            }
        }
        if (originalRenderers.length > 0) {
            if (!referencedRendererIds) {
                renderers = EMPTY_RENDERERS;
            } else {
                const kept = originalRenderers.filter((renderer) => referencedRendererIds.has(renderer.id));
                if (kept.length !== originalRenderers.length) {
                    renderers = kept.length === 0 ? EMPTY_RENDERERS : Object.freeze(kept) as unknown as TargetedManifest['contributes']['ui']['renderers'];
                }
            }
        }
    }
    const actionsChanged = actions !== originalActions;
    const renderersChanged = renderers !== originalRenderers;
    const projected: TargetedManifest = !pointsChanged && !targetedChanged && !actionsChanged && !renderersChanged
        ? manifest
        : Object.freeze({
            ...manifest,
            contributes: Object.freeze({
                ...manifest.contributes,
                pluginContributionPoints: points,
                targetedPluginContributions: targetedChanged
                    ? (targeted.length === 0 ? EMPTY_TARGETED_CONTRIBUTIONS : Object.freeze(targeted)) as unknown as TargetedManifest['contributes']['targetedPluginContributions']
                    : originalTargeted,
                actions,
                ui: renderersChanged
                    ? Object.freeze({ ...manifest.contributes.ui, renderers })
                    : manifest.contributes.ui,
            }),
        }) as TargetedManifest;
    if (!byScope) {
        byScope = new Map();
        scopedManifestProjectionCache.set(manifest, byScope);
    }
    byScope.set(cacheKey, projected);
    return projected;
}

/** Narrow a declaration census to one target (and optional point/protocol) before canonical admission. */
function scopeTargetedDeclarations(
    declarations: readonly TargetedContributionManifestDeclaration[],
    scope: TargetedContributionAdmissionScope,
): readonly TargetedContributionManifestDeclaration[] {
    const scopeKey = buildAdmissionScopeKey(scope)!;
    // Collect any cross-occurrence action bindings (e.g. an Account contribution whose
    // operationSourcesByContributionId resolves an action from a sibling Machine row).
    let extraActionsByOccurrence: Map<string, Set<string>> | undefined;
    const matchesScope = (entry: TargetedManifest['contributes']['targetedPluginContributions'][number]) => (
        entry.target.pluginId === scope.targetPluginId
        && (scope.pointId === undefined || entry.target.pointId === scope.pointId)
        && (scope.protocol === undefined
            || (entry.protocol.id === scope.protocol.id && entry.protocol.version === scope.protocol.version))
    );
    const hasMatch: boolean[] = new Array(declarations.length);
    for (let i = 0; i < declarations.length; i += 1) {
        const row = declarations[i]!;
        const list = row.manifest.contributes.targetedPluginContributions;
        let matched = false;
        const opSources = row.operationSourcesByContributionId;
        for (let j = 0; j < list.length; j += 1) {
            const entry = list[j]!;
            if (!matchesScope(entry)) continue;
            matched = true;
            const roleSources = opSources && Object.hasOwn(opSources, entry.id) ? opSources[entry.id] : undefined;
            if (!roleSources) continue;
            for (const role in roleSources) {
                if (!Object.hasOwn(roleSources, role)) continue;
                const source = roleSources[role];
                if (!source) continue;
                const occKey = `${row.manifest.id}\u0000${source.occurrenceId}`;
                extraActionsByOccurrence ??= new Map();
                let set = extraActionsByOccurrence.get(occKey);
                if (!set) {
                    set = new Set();
                    extraActionsByOccurrence.set(occKey, set);
                }
                set.add(source.localId);
            }
        }
        hasMatch[i] = matched;
    }
    const scoped: TargetedContributionManifestDeclaration[] = [];
    for (let i = 0; i < declarations.length; i += 1) {
        const row = declarations[i]!;
        const isTarget = row.manifest.id === scope.targetPluginId;
        const extraActionIds = extraActionsByOccurrence?.get(`${row.manifest.id}\u0000${row.occurrenceId}`);
        if (!isTarget && !hasMatch[i] && !extraActionIds) continue;
        const manifest = projectManifestForTargetedScope(row.manifest, scope, scopeKey, extraActionIds);
        scoped.push(manifest === row.manifest ? row : { ...row, manifest });
    }
    return scoped;
}

/**
 * Protocol-level scoping is semantically identical to point-level admission whenever no cross-protocol
 * interaction can trigger on this point: total candidates fit within the point snapshot cap, no
 * contributor exceeds `maxContributionsPerContributor` across protocols, and no duplicate contribution
 * id appears across protocols from the same contributor.
 */
function canScopePointToProtocol(
    declarations: readonly TargetedContributionManifestDeclaration[],
    targetPluginId: string,
    pointId: string,
): boolean {
    let maxPerContributor: number | undefined;
    for (let i = 0; i < declarations.length; i += 1) {
        const row = declarations[i]!;
        if (row.manifest.id !== targetPluginId) continue;
        const point = row.manifest.contributes.pluginContributionPoints.find((candidate) => candidate.id === pointId);
        if (point) {
            maxPerContributor = point.maxContributionsPerContributor;
            break;
        }
    }
    let totalCandidates = 0;
    let countsByContributor: Map<string, number> | undefined;
    const seenIds = new Set<string>();
    for (let i = 0; i < declarations.length; i += 1) {
        const row = declarations[i]!;
        const list = row.manifest.contributes.targetedPluginContributions;
        for (let j = 0; j < list.length; j += 1) {
            const entry = list[j]!;
            if (entry.target.pluginId !== targetPluginId || entry.target.pointId !== pointId) continue;
            totalCandidates += 1;
            if (totalCandidates > PLUGIN_UI_TARGETED_CONTRIBUTIONS_MAX_V1) return false;
            const identity = `${row.manifest.id}\u0000${entry.id}`;
            if (seenIds.has(identity)) return false;
            seenIds.add(identity);
            if (maxPerContributor !== undefined) {
                countsByContributor ??= new Map();
                const nextCount = (countsByContributor.get(row.manifest.id) ?? 0) + 1;
                if (nextCount > maxPerContributor) return false;
                countsByContributor.set(row.manifest.id, nextCount);
            }
        }
    }
    return true;
}

const MAX_CACHED_TARGETED_ADMISSION_ENTRIES = 32;
const cachedTargetedAdmissions: CachedTargetedAdmissionEntry[] = [];

const serializedOperationSourcesCache = new WeakMap<object, string>();

function serializeOperationSources(
    sources: TargetedContributionManifestDeclaration['operationSourcesByContributionId'],
): string {
    if (!sources) return '';
    const cached = serializedOperationSourcesCache.get(sources);
    if (cached !== undefined) return cached;
    const contributionIds = Object.keys(sources).sort();
    const serialized = contributionIds.length === 0
        ? ''
        : contributionIds.map((contributionId) => {
            const roles = sources[contributionId]!;
            const entries = Object.keys(roles).sort().map((role) => {
                const op = roles[role]!;
                return `${role}:${op.occurrenceId}:${op.localId}:${op.unavailable ? '1' : '0'}`;
            }).join(',');
            return `${contributionId}=${entries}`;
        }).join(';');
    serializedOperationSourcesCache.set(sources, serialized);
    return serialized;
}

function sameOptionalSourceCustody(
    left: PluginSourceCustodyV1 | undefined,
    right: PluginSourceCustodyV1 | undefined,
): boolean {
    if (left === right) return true;
    if (!left || !right) return false;
    return pluginSourceCustodyV1Equal(left, right);
}

function sameUnavailablePlugins(
    left: TargetedContributionManifestSnapshot['unavailablePlugins'],
    right: TargetedContributionManifestSnapshot['unavailablePlugins'],
): boolean {
    if (left === right) return true;
    const leftCount = left?.length ?? 0;
    const rightCount = right?.length ?? 0;
    if (leftCount === 0 && rightCount === 0) return true;
    if (!left || !right || leftCount !== rightCount) return false;
    return sameStrictJsonValue(left, right);
}

function sameArrayElements<T>(left: readonly T[] | undefined, right: readonly T[] | undefined): boolean {
    if (left === right) return true;
    if (!left || !right || left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
        if (left[i] !== right[i]) return false;
    }
    return true;
}

function matchesCachedTargetedAdmission(
    entry: CachedTargetedAdmissionEntry,
    declarations: readonly TargetedContributionManifestDeclaration[],
    unavailablePlugins: TargetedContributionManifestSnapshot['unavailablePlugins'],
): boolean {
    if (entry.declarations.length !== declarations.length) return false;
    if (!sameUnavailablePlugins(entry.unavailablePlugins, unavailablePlugins)) return false;
    for (let i = 0; i < declarations.length; i += 1) {
        const cached = entry.declarations[i]!;
        const current = declarations[i]!;
        if (cached.occurrenceId !== current.occurrenceId) return false;
        if (cached.manifest !== current.manifest) {
            // `mergeTargetedContributionManifestDeclarations` wraps machine manifests in a fresh
            // shallow object per merge; compare the exact immutable declaration arrays instead.
            if (cached.pluginId !== current.manifest.id) return false;
            if (!sameArrayElements(cached.pluginContributionPoints, current.manifest.contributes.pluginContributionPoints)) return false;
            if (!sameArrayElements(cached.targetedPluginContributions, current.manifest.contributes.targetedPluginContributions)) return false;
            if (!sameArrayElements(cached.actions, current.manifest.contributes.actions)) return false;
            if (!sameArrayElements(cached.renderers, current.manifest.contributes.ui.renderers)) return false;
        }
        if (!sameArrayElements(cached.actionResultContractIds, current.actionResultContractIds)) return false;
        if (cached.sourceCustody !== current.sourceCustody
            && !pluginSourceCustodyV1Equal(cached.sourceCustody, current.sourceCustody)) return false;
        if (!sameOptionalSourceCustody(cached.targetSourceCustody, current.targetSourceCustody)) return false;
        if (cached.operationSourcesKey !== serializeOperationSources(current.operationSourcesByContributionId)) return false;
    }
    return true;
}

function findCachedTargetedAdmissionByScope(
    scopeKey: string | null,
    effectiveDeclarations: readonly TargetedContributionManifestDeclaration[],
    unavailablePlugins: TargetedContributionManifestSnapshot['unavailablePlugins'],
): ReturnType<typeof resolveManifestTargetedContributions> | null {
    for (let i = cachedTargetedAdmissions.length - 1; i >= 0; i -= 1) {
        const entry = cachedTargetedAdmissions[i]!;
        if (entry.scopeKey !== scopeKey) continue;
        if (!matchesCachedTargetedAdmission(entry, effectiveDeclarations, unavailablePlugins)) continue;
        if (i !== cachedTargetedAdmissions.length - 1) {
            cachedTargetedAdmissions.splice(i, 1);
            cachedTargetedAdmissions.push(entry);
        }
        return entry.result;
    }
    return null;
}

/** Shares the canonical `resolveManifestTargetedContributions` result across identical declaration snapshots. */
export function resolveCachedManifestTargetedContributions(
    declarations: readonly TargetedContributionManifestDeclaration[],
    unavailablePlugins?: TargetedContributionManifestSnapshot['unavailablePlugins'],
    scope?: TargetedContributionAdmissionScope,
): ReturnType<typeof resolveManifestTargetedContributions> {
    const scopeKey = buildAdmissionScopeKey(scope);
    const effectiveDeclarations = scope ? scopeTargetedDeclarations(declarations, scope) : declarations;
    const hit = findCachedTargetedAdmissionByScope(scopeKey, effectiveDeclarations, unavailablePlugins);
    if (hit) return hit;
    const result = resolveManifestTargetedContributions(effectiveDeclarations, unavailablePlugins);
    cachedTargetedAdmissions.push({
        scopeKey,
        declarations: effectiveDeclarations.map((row) => ({
            manifest: row.manifest,
            pluginId: row.manifest.id,
            pluginContributionPoints: [...row.manifest.contributes.pluginContributionPoints],
            targetedPluginContributions: [...row.manifest.contributes.targetedPluginContributions],
            actions: [...row.manifest.contributes.actions],
            renderers: [...row.manifest.contributes.ui.renderers],
            actionResultContractIds: row.actionResultContractIds ? [...row.actionResultContractIds] : undefined,
            occurrenceId: row.occurrenceId,
            sourceCustody: row.sourceCustody,
            targetSourceCustody: row.targetSourceCustody,
            operationSourcesKey: serializeOperationSources(row.operationSourcesByContributionId),
        })),
        unavailablePlugins: unavailablePlugins ? [...unavailablePlugins] : undefined,
        result,
    });
    if (cachedTargetedAdmissions.length > MAX_CACHED_TARGETED_ADMISSION_ENTRIES) {
        cachedTargetedAdmissions.shift();
    }
    return result;
}

/** Admits only the requested target point & its contributors through the canonical owner. */
export function resolveCachedPointTargetedContribution(
    declarations: readonly TargetedContributionManifestDeclaration[],
    query: Readonly<{ targetPluginId: string; pointId: string; protocol: Readonly<{ id: string; version: number }> }>,
    unavailablePlugins?: TargetedContributionManifestSnapshot['unavailablePlugins'],
): ReturnType<ReturnType<typeof resolveManifestTargetedContributions>['read']> {
    if (cachedTargetedAdmissions.length > 0) {
        const pointScopeKey = `${query.targetPluginId}\u0000${query.pointId}`;
        const targetScopeKey = `${query.targetPluginId}\u0000*`;
        let hasPointEntry = false;
        let hasTargetEntry = false;
        let hasFullEntry = false;
        for (let i = cachedTargetedAdmissions.length - 1; i >= 0; i -= 1) {
            const key = cachedTargetedAdmissions[i]!.scopeKey;
            if (key === pointScopeKey) hasPointEntry = true;
            else if (key === targetScopeKey) hasTargetEntry = true;
            else if (key === null) hasFullEntry = true;
        }
        if (hasPointEntry) {
            const pointDeclarations = scopeTargetedDeclarations(declarations, {
                targetPluginId: query.targetPluginId,
                pointId: query.pointId,
            });
            const pointHit = findCachedTargetedAdmissionByScope(pointScopeKey, pointDeclarations, unavailablePlugins);
            if (pointHit) return pointHit.read(query);
        }
        if (hasTargetEntry) {
            const targetDeclarations = scopeTargetedDeclarations(declarations, { targetPluginId: query.targetPluginId });
            const targetHit = findCachedTargetedAdmissionByScope(targetScopeKey, targetDeclarations, unavailablePlugins);
            if (targetHit) return targetHit.read(query);
        }
        if (hasFullEntry) {
            const fullHit = findCachedTargetedAdmissionByScope(null, declarations, unavailablePlugins);
            if (fullHit) return fullHit.read(query);
        }
    }
    const scope: TargetedContributionAdmissionScope = canScopePointToProtocol(declarations, query.targetPluginId, query.pointId)
        ? { targetPluginId: query.targetPluginId, pointId: query.pointId, protocol: query.protocol }
        : { targetPluginId: query.targetPluginId, pointId: query.pointId };
    return resolveCachedManifestTargetedContributions(declarations, unavailablePlugins, scope).read(query);
}

/** The finite Account semantic projection shared by Actions and mounted UI.
 * Reading this snapshot does not discover or mount a renderer or Resource. */
export async function readAccountTargetedContributionSnapshot(input: AccountTargetedContributionInput,
    onAccountReady?: (snapshot: ReturnType<typeof projectAccountTargetedContributionSnapshot>) => Promise<void>,
) {
    const availability = readPluginAccountAvailability(input.accountLifetime.scope);
    await availability.ensureCurrentAccountExecution(input.pluginId);
    const assertCurrent = () => {
        input.signal.throwIfAborted();
        const selected = availability.readCurrentAccountExecution(input.pluginId);
        if (!input.isCurrent() || !input.accountLifetime.isCurrent()
            || input.origin.serverId !== input.accountLifetime.scope.serverId
            || input.origin.accountId !== input.accountLifetime.scope.accountId
            || selected.kind !== 'available' || selected.custodyId !== input.origin.custodyId
            || !pluginSourceCustodyV1Equal(selected.sourceCustody, input.origin.sourceCustody)) {
            throw new PluginError({ code: 'plugin_action_generation_retired' });
        }
    };
    assertCurrent();
    const source = createPluginSurfaceTargetedDeclarationSource(input);
    const declarations = await source.readCurrentDeclarations(input.signal, onAccountReady
        ? async declarations => { await onAccountReady(projectAccountTargetedContributionSnapshot(input, availability, declarations, assertCurrent)); }
        : undefined);
    assertCurrent();
    return projectAccountTargetedContributionSnapshot(input, availability, declarations, assertCurrent);
}

function projectAccountTargetedContributionSnapshot(input: AccountTargetedContributionInput,
    availability: ReturnType<typeof readPluginAccountAvailability>,
    { declarations, unavailablePlugins }: TargetedContributionManifestSnapshot, assertCurrent: () => void,
) {
    const admitted = resolveCachedManifestTargetedContributions(declarations, unavailablePlugins, { targetPluginId: input.pluginId });
    const readSourceCustody = (pluginId: string, occurrenceId: string) => declarations.find(row => (
        row.manifest.id === pluginId && row.occurrenceId === occurrenceId
    ))?.sourceCustody;
    const projectIdentity = <TIdentity extends Readonly<{ pluginId: string; occurrenceId: string }>>(identity: TIdentity) => (
        projectPluginUiTargetedContributionIdentityV1({ identity, readSourceCustody })
    );
    const readSnapshots = (pluginId: string, occurrenceId: string) => {
        const declaration = declarations.find(row => row.manifest.id === pluginId && row.occurrenceId === occurrenceId);
        if (!declaration) throw new PluginError({ code: 'plugin_targeted_contributions_unavailable' });
        return declaration.manifest.contributes.pluginContributionPoints.flatMap(point => [...point.protocols]
            .sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : left.version - right.version)
            .map(protocol => {
                const snapshot = admitted.read({ targetPluginId: pluginId, pointId: point.id, protocol });
                if (!snapshot || snapshot.target.occurrenceId !== occurrenceId) {
                    throw new PluginError({ code: 'plugin_targeted_contributions_unavailable' });
                }
                return { point: { pointId: point.id, protocol: { id: protocol.id, version: protocol.version } }, snapshot };
            }));
    };
    const snapshots = readSnapshots(input.pluginId, input.origin.custodyId);
    const projected = projectPluginUiTargetedContributionsV1({
        target: { pluginId: input.pluginId, occurrenceId: input.origin.custodyId }, snapshots, readSourceCustody,
    });
    const targetSourceCustody = declarations.find(row => row.manifest.id === input.pluginId
        && row.occurrenceId === input.origin.custodyId)?.targetSourceCustody;
    const targetedContributions = targetSourceCustody ? Object.freeze({ ...projected,
        target: Object.freeze({ ...projected.target, sourceCustody: targetSourceCustody }),
    }) : projected;
    assertCurrent();
    return { availability, assertCurrent, projectIdentity, readSnapshots, readSourceCustody, snapshots, targetedContributions };
}
