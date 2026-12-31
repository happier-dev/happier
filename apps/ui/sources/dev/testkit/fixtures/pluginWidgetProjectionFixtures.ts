import type { PluginProjectionV2, PluginProjectedResourceV2, PluginProjectedFamilyEntryV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { PluginJsonSchemaV2} from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import type { PluginContributionIdentityV1} from '@happier-dev/protocol/plugins/contribution-identity';
import type { LocalizedInputHints } from '@happier-dev/protocol/inputs';
import { normalizePluginUiInlineSurfaceBindingV1 } from '@happier-dev/protocol/plugins/ui';
import { WIDGET_SIZE_ORDER_V1, type WidgetSizeDeclarationV1 } from '@happier-dev/protocol/widgets';
import type { PluginMachineExecutionOriginV1 } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';

import {
    normalizePluginUiProjection,
    type PluginUiProjectionModel,
    type PluginUiSurfaceAvailabilityProjection,
} from '@/sync/domains/plugins/ui/projection';
import type { WidgetHomeDefault, WidgetTargetKind } from '@/sync/domains/plugins/ui/widgetContract';
import { WIDGET_ROLE } from '@/sync/domains/plugins/ui/widgetContract';

/**
 * Projected plugin widget placements for host tests (Board picker, Home, the installed-widget arm),
 * through the real Protocol binding normalizer and UI projection normalizer. App widgets carry the
 * `home` default exactly as the daemon projects it onto the row.
 */

export type WidgetFixtureEntry = Readonly<{
    pluginId: string;
    localId: string;
    title?: string;
    /** The widget's purpose line, as a manifest declares it (a literal or a localized key). */
    description?: string | Readonly<{ key: string; fallback: string }>;
    target?: WidgetTargetKind;
    homeDefault?: WidgetHomeDefault;
    inputs?: LocalizedInputHints;
    inputSchema?: PluginJsonSchemaV2;
    headerInputPath?: string;
    sizeDeclaration?: WidgetSizeDeclarationV1;
    sessionInputPath?: string;
    role?: typeof WIDGET_ROLE | 'sessionSubagentDetails';
    entryId?: string;
    availability?: 'available' | 'unavailable';
    executionOrigin?: PluginMachineExecutionOriginV1;
    featureGate?: string;
    disabledWhen?: PluginUiSurfaceAvailabilityProjection['disabledWhen'];
    requiredPermissionIds?: readonly string[];
    capabilityIds?: readonly string[];
    platforms?: readonly ('web' | 'desktop' | 'ios' | 'android')[];
    occurrenceId?: string;
    resources?: readonly PluginContributionIdentityV1[];
    /** How the widget is drawn; a document unless the plugin's own code draws it. */
    rendererKind?: 'declarative' | 'reactNative';
}>;

function entryId(input: WidgetFixtureEntry): string {
    return input.entryId ?? `surfacePlacement:${input.pluginId}:${input.localId}`;
}

export function widgetProjectionEntry(input: WidgetFixtureEntry): Extract<PluginProjectedFamilyEntryV2, { occurrenceId: string }> {
    const sessionWidget = (input.target ?? 'session') === 'session' && (input.role ?? WIDGET_ROLE) === WIDGET_ROLE;
    const inputs = input.inputs ?? (sessionWidget ? { fields: [{ path: 'session', title: 'Session', widget: 'json' as const, required: true }] } : undefined);
    const inputSchema: PluginJsonSchemaV2 | undefined = input.inputSchema ?? (sessionWidget ? {
        type: 'object', properties: { session: { type: 'object', properties: { serverId: { type: 'string', minLength: 1 }, sessionId: { type: 'string', minLength: 1 } }, required: ['serverId', 'sessionId'], additionalProperties: false } }, required: ['session'], additionalProperties: false,
    } : undefined);
    const binding = normalizePluginUiInlineSurfaceBindingV1({
        pluginId: input.pluginId,
        surfaceId: input.localId,
        rendererId: 'widget-native',
        role: input.role ?? WIDGET_ROLE,
        target: { kind: input.target ?? 'session' },
    });
    if (!binding) throw new Error('fixture must use an admitted inline binding');
    return {
        id: entryId(input),
        pluginId: input.pluginId,
        contributionKind: 'surfacePlacement',
        descriptorId: input.localId,
        // The daemon producer stamps every projected UI entry with its exact plugin-slot
        // occurrence; a fixture without one is not a projection the product can produce.
        occurrenceId: input.occurrenceId ?? `${input.pluginId}#1`,
        ...(input.executionOrigin ? { executionOrigin: input.executionOrigin } : {}),
        binding: { ...binding, rendererChain: [...binding.rendererChain], platforms: [...binding.platforms] },
        target: binding.target,
        renderer: { kind: input.rendererKind ?? 'declarative', contributionId: 'widget-native' },
        display: { title: input.title ?? input.localId, ...(input.description === undefined ? {} : { description: input.description }) },
        ...((input.role ?? WIDGET_ROLE) === WIDGET_ROLE ? { sizeDeclaration: input.sizeDeclaration ?? { sizes: [...WIDGET_SIZE_ORDER_V1], defaultSize: 'medium' } } : {}),
        ...(input.homeDefault ? { home: { default: input.homeDefault } } : {}),
        ...(inputs ? { inputs } : {}),
        ...(inputSchema ? { inputSchema } : {}),
        ...(input.headerInputPath ? { headerInputPath: input.headerInputPath } : {}),
        ...(input.resources ? { resources: [...input.resources] } : {}),
        ...((input.sessionInputPath ?? (sessionWidget ? 'session' : undefined)) ? { sessionInputPath: input.sessionInputPath ?? 'session' } : {}),
        availability: {
            state: input.availability === 'unavailable' ? 'disabled' : 'available',
            reason: input.availability === 'unavailable' ? 'plugin_disabled' : 'available',
            diagnostics: [],
            ...(input.disabledWhen ? { disabledWhen: input.disabledWhen } : {}),
            ...(input.featureGate || input.platforms || input.capabilityIds ? { when: { all: [
                ...(input.featureGate ? [{ fact: 'host.feature', operator: 'enabled', value: input.featureGate }] : []),
                ...(input.platforms ? [{ any: input.platforms.map(platform => ({ fact: 'host.platform', operator: 'equals', value: platform })) }] : []),
                ...(input.capabilityIds?.map(value => ({ fact: 'session.capability', operator: 'contains', value })) ?? []),
            ] } } : {}),
        },
    };
}

export function widgetInstalledPackage(id: string, displayName: string) {
    return { id, displayName, enabled: true, source: { kind: 'local' as const, locator: `/plugins/${id}` } };
}

/** Exact Administration-selected producer for tests that compose the Account union. */
export function widgetExecutionOrigin(pluginId: string, machineId: string): PluginMachineExecutionOriginV1 {
    return { serverIdentityId: 'srv_widgets_test', materializationRef: {
        pluginId, machineId, materializationId: `${pluginId}-installation`,
    } };
}

/** A projection holding exactly these widget entries and installed packages. */
export function widgetProjectionOf(
    entries: readonly WidgetFixtureEntry[],
    installedPackagesById: Readonly<Record<string, unknown>> = {},
    resourcesById: Readonly<Record<string, PluginProjectedResourceV2>> = {},
): PluginUiProjectionModel {
    const raw = entries.map(widgetProjectionEntry);
    return normalizePluginUiProjection({
        v: 2,
        generation: 1,
        installedPackagesById,
        actionsById: {},
        resourcesById,
        familiesById: {
            pluginUi: { entriesById: Object.fromEntries(raw.map((entry) => [entry.id, entry])) },
        },
    } as unknown as PluginProjectionV2, undefined, undefined, { resourceDeclarations: 'complete' });
}
