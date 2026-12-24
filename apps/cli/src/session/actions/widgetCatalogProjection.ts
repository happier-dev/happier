import { z } from 'zod/mini';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { PluginJsonSchemaV2Schema } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { PluginContributionIdentityV1Schema } from '@happier-dev/protocol/plugins/contribution-identity';
import type { PluginProjectionV2 } from '@happier-dev/protocol';
import { LocalizedInputHintsSchema, normalizeInputHintsText } from '@happier-dev/protocol/inputs/inputFields';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { InputPathSchema } from '@happier-dev/protocol/inputs/inputPredicates';
import { defineProtocolArray } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { PluginUiSurfaceBindingV1Schema } from '@happier-dev/protocol/plugins/contributions/ui/surfaceRegistry';
import { selectPluginUiWidgetEntriesV1 } from '@happier-dev/protocol/plugins/contributions/ui/widgetInventory';
import { PluginDeclarativeDocumentSourceV1Schema, PluginUiWidgetHomeV1Schema } from '@happier-dev/protocol/plugins/contributions/ui/v2';
import { BUILTIN_WIDGET_DESCRIPTORS_V1, isSameWidgetDefinitionV1, readBuiltinWidgetDescriptorV1, readUsageBreakdownsInstanceTitleV1, widgetCandidateDefinitionV1 } from '@happier-dev/protocol/widgets/builtinWidgetDescriptorV1';
import { WidgetConnectedAccountPurposeBindingV1Schema } from '@happier-dev/protocol/widgets/widgetConnectedAccountPurposeBindingV1';
import { WidgetSizeDeclarationV1Schema } from '@happier-dev/protocol/widgets/widgetPresentationV1';
import type { WidgetCatalogSourceEntryV1, WidgetInstanceV1, WidgetDefinitionArtifactPortV1, WidgetCandidateIdentityV1 } from '@happier-dev/protocol/widgets';
import { WidgetPublicSnapshotPresentationV1Schema } from '@happier-dev/protocol/widgets/widgetPublicSnapshotV1';

const display = z.looseObject({ title: z.optional(z.string().check(z.trim(), z.minLength(1))), developerFallback: z.optional(z.string().check(z.trim(), z.minLength(1))) });
const ResourceIdentityArraySchema = defineProtocolArray(PluginContributionIdentityV1Schema);

/** The daemon has admitted these rows; role/identity selection shares the Gallery selector. */
export function readCliWidgetCatalogProjectionV1(projection: PluginProjectionV2) {
    const rows = Object.values(projection.familiesById.pluginUi?.entriesById ?? {}).flatMap(entry => {
        if (entry.contributionKind !== 'surfacePlacement') return [];
        const binding = PluginUiSurfaceBindingV1Schema.safeParse(entry.binding);
        return binding.success ? [{ ...entry, binding: binding.data }] : [];
    });
    const selectedWidgets = selectPluginUiWidgetEntriesV1(rows);
    const connectedAccountDescriptors = selectedWidgets.length > 0
        ? Object.values(projection.familiesById.connectedAccounts?.entriesById ?? {})
        : [];
    let resourcesByKey: Map<string, (typeof projection.resourcesById)[string][]> | null = null;
    const readResourceDeclarations = (identities: readonly { pluginId: string; localId: string }[]) => {
        if (identities.length === 0) return [];
        if (resourcesByKey === null) {
            resourcesByKey = new Map();
            for (const resource of Object.values(projection.resourcesById)) {
                const key = `${resource.pluginId}\0${resource.id}`;
                const list = resourcesByKey.get(key);
                if (list) list.push(resource);
                else resourcesByKey.set(key, [resource]);
            }
        }
        const matched: (typeof projection.resourcesById)[string][] = [];
        const seenKeys = new Set<string>();
        for (const candidate of identities) {
            const key = `${candidate.pluginId}\0${candidate.localId}`;
            if (seenKeys.has(key)) continue;
            seenKeys.add(key);
            const list = resourcesByKey.get(key);
            if (list) matched.push(...list);
        }
        return matched;
    };
    const installed = selectedWidgets.flatMap(entry => {
        const title = display.safeParse(entry.display);
        const inputs = LocalizedInputHintsSchema.safeParse(entry.inputs);
        const inputSchema = PluginJsonSchemaV2Schema.safeParse(entry.inputSchema);
        const sessionInputPath = InputPathSchema.safeParse(entry.sessionInputPath);
        const headerInputPath = InputPathSchema.safeParse(entry.headerInputPath);
        const defaultHome = PluginUiWidgetHomeV1Schema.safeParse(entry.home);
        const purposeBindings = Array.isArray(entry.connectedAccountPurposeBindings)
            ? entry.connectedAccountPurposeBindings.map(value => WidgetConnectedAccountPurposeBindingV1Schema.safeParse(value)) : [];
        const resources = ResourceIdentityArraySchema.safeParse(entry.resources ?? []);
        const sizeDeclaration = WidgetSizeDeclarationV1Schema.safeParse(entry.sizeDeclaration);
        const publicPresentation = WidgetPublicSnapshotPresentationV1Schema.safeParse(entry.publicPresentation);
        const documentSource = entry.renderer && typeof entry.renderer === 'object' && Reflect.get(entry.renderer, 'kind') === 'declarative'
            ? PluginDeclarativeDocumentSourceV1Schema.safeParse(Reflect.get(entry.renderer, 'documentSource')) : null;
        if (!sizeDeclaration.success) return [];
        if (!title.success || entry.inputs !== undefined && !inputs.success || entry.inputSchema !== undefined && !inputSchema.success) return [];
        if (entry.connectedAccountPurposeBindings !== undefined && !Array.isArray(entry.connectedAccountPurposeBindings)
            || purposeBindings.some(value => !value.success)) return [];
        const technical = entry.availability;
        const unconditional = technical !== null && typeof technical === 'object' && !Array.isArray(technical)
            && Reflect.get(technical, 'when') === undefined && Reflect.get(technical, 'disabledWhen') === undefined;
        const state = unconditional ? Reflect.get(technical, 'state') : undefined;
        const available = technical === undefined || state === 'available';
        // A hosted renderer can be unavailable on this daemon and still have a
        // complete installed descriptor for validating what the Board stores.
        const hostedFallback = state === 'fallback' && entry.renderer !== null && typeof entry.renderer === 'object'
            && Reflect.get(entry.renderer, 'kind') === 'hostedWeb';
        const inputHints = inputs.success ? normalizeInputHintsText(inputs.data, resolvePluginLocalizedStringV2Text) : undefined;
        return [{ surface: entry.binding.surface, key: buildQualifiedPluginContributionKey(entry.binding.surface),
            sizeDeclaration: sizeDeclaration.data,
            ...(publicPresentation.success ? { publicPresentation: publicPresentation.data } : {}),
            ...(documentSource?.success ? { documentSource: documentSource.data } : {}),
            title: title.data.title ?? title.data.developerFallback ?? entry.binding.surface.localId,
            fields: inputHints?.fields ?? [],
            ...(inputHints ? { inputs: inputHints } : {}),
            ...(inputSchema.success ? { inputSchema: inputSchema.data } : {}),
            ...(sessionInputPath.success ? { sessionInputPath: sessionInputPath.data } : {}),
            ...(headerInputPath.success ? { headerInputPath: headerInputPath.data } : {}),
            connectedAccountPurposeBindings: purposeBindings.flatMap(value => value.success ? [value.data] : []),
            connectedAccountDescriptors,
            ...(resources.success ? { resources: resources.data, resourceDeclarations: readResourceDeclarations(resources.data) } : {}),
            homeDefault: defaultHome.success ? defaultHome.data.default : 'available' as const,
            target: entry.binding.targetKind,
            // Without mounted host facts a conditional row remains discoverable but unavailable.
            availability: available ? 'available' as const : 'unavailable' as const,
            ...(hostedFallback ? { configurationAvailable: true as const } : {}),
        }];
    });
    return [...BUILTIN_WIDGET_DESCRIPTORS_V1.map(descriptor => ({ ...descriptor, fields: descriptor.inputs?.fields ?? [], connectedAccountPurposeBindings: [] })), ...installed];
}

export function cliWidgetCatalogEntryV1(candidate: ReturnType<typeof readCliWidgetCatalogProjectionV1>[number], instanceCount: number): WidgetCatalogSourceEntryV1 {
    return { definition: widgetCandidateDefinitionV1(candidate), title: candidate.title,
        target: candidate.target,
        sizeDeclaration: candidate.sizeDeclaration, fields: [...candidate.fields],
        ...('publicPresentation' in candidate && candidate.publicPresentation ? { publicPresentation: candidate.publicPresentation } : {}),
        ...(candidate.inputSchema ? { inputSchema: candidate.inputSchema } : {}), availability: candidate.availability, instanceCount };
}

/** The Project writer supplies unnamed instances; unavailable metadata never becomes a persisted fallback. */
export async function readCliWidgetInstanceTitlesV1(input: Readonly<{
    instances: readonly WidgetInstanceV1[];
    readSummaries: WidgetDefinitionArtifactPortV1['summaries'];
    readCandidates(signal?: AbortSignal, requiredPluginId?: string): Promise<readonly (WidgetCandidateIdentityV1 & Readonly<{ title: string }>)[]>;
    signal?: AbortSignal;
}>): Promise<ReadonlyMap<string, string>> {
    const artifactIds = [...new Set(input.instances.flatMap(instance => instance.definition.kind === 'artifact' ? [instance.definition.artifactId] : []))];
    const pluginIds = [...new Set(input.instances.flatMap(instance => instance.definition.kind === 'installed' ? [instance.definition.surface.pluginId] : []))];
    const [summaries, projections] = await Promise.all([
        artifactIds.length ? input.readSummaries(artifactIds, input.signal) : [],
        Promise.all(pluginIds.map(pluginId => input.readCandidates(input.signal, pluginId))),
    ]);
    input.signal?.throwIfAborted();
    const names = new Map(summaries.map(summary => [summary.artifactId, summary.name]));
    const candidates = projections.flat();
    const installedTitleBySurfaceKey = new Map<string, string>();
    for (const candidate of candidates) {
        const candidateDef = widgetCandidateDefinitionV1(candidate);
        if (candidateDef.kind === 'installed') {
            const surfaceKey = buildQualifiedPluginContributionKey(candidateDef.surface);
            if (!installedTitleBySurfaceKey.has(surfaceKey)) {
                installedTitleBySurfaceKey.set(surfaceKey, candidate.title);
            }
        }
    }
    const titles = new Map<string, string>();
    for (const instance of input.instances) {
        const definition = instance.definition;
        const title = definition.kind === 'artifact' ? names.get(definition.artifactId)
            : definition.kind === 'inline' ? definition.definition.name
                : definition.kind === 'builtin' ? (readUsageBreakdownsInstanceTitleV1(instance) ?? readBuiltinWidgetDescriptorV1(definition))?.title
                    : installedTitleBySurfaceKey.get(buildQualifiedPluginContributionKey(definition.surface))
                        ?? candidates.find(candidate => isSameWidgetDefinitionV1(widgetCandidateDefinitionV1(candidate), definition))?.title;
        if (title !== undefined) titles.set(instance.id, title);
    }
    return titles;
}
