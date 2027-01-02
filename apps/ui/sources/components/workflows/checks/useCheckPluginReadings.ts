import * as React from 'react';
import { readInputPath } from '@happier-dev/protocol/inputs';
import { resolveEffectiveInputFields } from '@happier-dev/protocol/inputs/inputFieldRuntime';
import { readInputFieldOptionsSourceId } from '@happier-dev/protocol/inputs/runtime';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { useInputFieldOptions } from '@/components/sessions/actions/useInputFieldOptions';
import { resolvePluginProjectedActionPresentation } from '@/sync/domains/plugins/ui/actionPresentation';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { WORKFLOW_STEP_ACTION_CATALOG_SECTIONS } from '@/sync/domains/plugins/ui/projectionSections';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { listPluginCheckReadings, type PluginCheckReadingChoice } from './checkPluginReadings';

const EMPTY: readonly PluginCheckReadingChoice[] = [];
const SECTIONS = [...WORKFLOW_STEP_ACTION_CATALOG_SECTIONS, 'familiesById.inputTypes'] as const;

export function useCheckPluginReadings(lifetime: ServerAccountScopeLifetime, machineId: string | null, enabled: boolean) {
    const { phase, inputs } = useDaemonMergedProjectionInputs({
        machineId, serverId: lifetime.scope.serverId, accountLifetime: lifetime, enabled,
        sections: SECTIONS,
    });
    const projection = phase === 'ready' ? inputs?.pluginUiProjection ?? null : null;
    const readings = React.useMemo(() => projection && machineId
        ? listPluginCheckReadings(Object.values(projection.actionsById), machineId)
        : EMPTY, [projection, machineId]);
    return { phase, projection, readings };
}

/** The next field to fill in, with its choices from the Action's options reader on that reading's own Machine. */
export function useCheckPluginReadingOptions({ choice, projection, lifetime, draftInput }: Readonly<{
    choice: PluginCheckReadingChoice | null;
    projection: PluginUiProjectionModel | null;
    lifetime: ServerAccountScopeLifetime;
    draftInput: Readonly<Record<string, unknown>>;
}>) {
    const presentation = React.useMemo(() => choice && resolvePluginProjectedActionPresentation({
        pluginId: choice.action.pluginId, presentation: choice.presentation, projection,
    }), [choice, projection]);
    const operands = React.useMemo(() => ({ ...draftInput, ...choice?.reading.fixedInputs }), [choice, draftInput]);
    const fields = React.useMemo(() => resolveEffectiveInputFields({ inputHints: presentation?.inputHints ?? undefined }, operands)
        .filter(field => field.options !== undefined || readInputFieldOptionsSourceId(field) !== undefined || field.connectedAccountOptions),
    [presentation, operands]);
    const isFilled = (path: string) => readInputPath(operands, path) !== undefined;
    const field = fields.find(entry => !entry.disabled && !isFilled(entry.path) && (entry.optionsDraftDependencies ?? []).every(isFilled));
    const requests = choice && field
        ? [{ field, actionId: formatQualifiedPluginActionId(choice.action), draftInput: operands }] : [];
    const options = useInputFieldOptions({ requests, enabled: requests.length > 0, machineId: choice?.machineId,
        serverId: lifetime.scope.serverId, accountLifetime: lifetime, pluginUiProjection: projection });
    return {
        field,
        state: field && requests.length > 0 ? options.state(field) : undefined,
        retry: field && requests.length > 0 ? () => options.retry() : undefined,
        loadMore: field && requests.length > 0 ? () => options.loadMore(field) : undefined,
    };
}
