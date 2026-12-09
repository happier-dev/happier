import { PluginError } from '@happier-dev/plugin-sdk';
import {
    resolveManifestTargetedContributions,
    type TargetedContributionManifestDeclaration,
    type TargetedContributionManifestSnapshot,
} from '@happier-dev/cli-common/plugins/registration';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import {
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
    occurrenceId: string;
    sourceCustody: PluginSourceCustodyV1;
    targetSourceCustody: PluginSourceCustodyV1 | undefined;
    operationSourcesKey: string;
}>;

type CachedTargetedAdmissionEntry = Readonly<{
    declarations: readonly CachedDeclarationFingerprint[];
    unavailablePlugins: TargetedContributionManifestSnapshot['unavailablePlugins'];
    result: ReturnType<typeof resolveManifestTargetedContributions>;
}>;

const MAX_CACHED_TARGETED_ADMISSION_ENTRIES = 16;
const cachedTargetedAdmissions: CachedTargetedAdmissionEntry[] = [];

function serializeOperationSources(
    sources: TargetedContributionManifestDeclaration['operationSourcesByContributionId'],
): string {
    if (!sources) return '';
    const contributionIds = Object.keys(sources).sort();
    if (contributionIds.length === 0) return '';
    return contributionIds.map((contributionId) => {
        const roles = sources[contributionId]!;
        const entries = Object.keys(roles).sort().map((role) => {
            const op = roles[role]!;
            return `${role}:${op.occurrenceId}:${op.localId}:${op.unavailable ? '1' : '0'}`;
        }).join(',');
        return `${contributionId}=${entries}`;
    }).join(';');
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
        if (cached.manifest !== current.manifest) return false;
        if (cached.occurrenceId !== current.occurrenceId) return false;
        if (cached.sourceCustody !== current.sourceCustody
            && !pluginSourceCustodyV1Equal(cached.sourceCustody, current.sourceCustody)) return false;
        if (!sameOptionalSourceCustody(cached.targetSourceCustody, current.targetSourceCustody)) return false;
        if (cached.operationSourcesKey !== serializeOperationSources(current.operationSourcesByContributionId)) return false;
    }
    return true;
}

/** Shares the canonical `resolveManifestTargetedContributions` result across identical declaration snapshots. */
export function resolveCachedManifestTargetedContributions(
    declarations: readonly TargetedContributionManifestDeclaration[],
    unavailablePlugins?: TargetedContributionManifestSnapshot['unavailablePlugins'],
): ReturnType<typeof resolveManifestTargetedContributions> {
    for (let i = cachedTargetedAdmissions.length - 1; i >= 0; i -= 1) {
        const entry = cachedTargetedAdmissions[i]!;
        if (!matchesCachedTargetedAdmission(entry, declarations, unavailablePlugins)) continue;
        if (i !== cachedTargetedAdmissions.length - 1) {
            cachedTargetedAdmissions.splice(i, 1);
            cachedTargetedAdmissions.push(entry);
        }
        return entry.result;
    }
    const result = resolveManifestTargetedContributions(declarations, unavailablePlugins);
    cachedTargetedAdmissions.push({
        declarations: declarations.map((row) => ({
            manifest: row.manifest,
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
    const admitted = resolveCachedManifestTargetedContributions(declarations, unavailablePlugins);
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
