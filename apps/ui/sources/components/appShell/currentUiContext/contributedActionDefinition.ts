import type { ActionDefinitionSummaryV1 } from '@happier-dev/protocol/actions/actionDefinitionV1';
import type { PluginProjectedActionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { projectPluginActionSideEffectClass } from '@happier-dev/protocol/plugins/actions/readOnly';
import { readPluginActionApprovalScopeSubjectKindV1 } from '@happier-dev/protocol/plugins/actions/approvalScope';
import { resolvePluginActionExecutionPlacementV2, type PluginActionConfirmationV2 } from '@happier-dev/protocol/plugins/actions/v2';
import type { PluginLocalizedStringV2 } from '@happier-dev/protocol/plugins/contributions/publicTypes';
import { resolvePluginProjectedActionPresentation } from '@/sync/domains/plugins/ui/actionPresentation';
import { createPluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { getPreferredLanguage } from '@/text';
import { readCurrentAppShellPluginUiTranslationRuntime } from '../plugins/committedPluginUiProjection';

type ConfirmationWording = Pick<PluginActionConfirmationV2, 'title' | 'body' | 'confirmLabel' | 'inputFields'>;

/** The declared question in the reader's language; an operand the Action hides stays out of it. */
function localizeConfirmation(action: PluginProjectedActionV2, text: (value: PluginLocalizedStringV2) => string): PluginActionConfirmationV2 | undefined {
    const localize = ({ title, body, confirmLabel, inputFields }: ConfirmationWording): ConfirmationWording => ({
        title: text(title), ...(body === undefined ? {} : { body: text(body) }), ...(confirmLabel === undefined ? {} : { confirmLabel: text(confirmLabel) }),
        ...(inputFields === undefined ? {} : { inputFields: inputFields.filter(field => !action.secretInputPaths?.includes(field.path)).map(field => ({
            ...field, title: text(field.title), ...(field.valueLabels ? { valueLabels: Object.fromEntries(
                Object.entries(field.valueLabels).map(([value, label]) => [value, text(label)])) } : {}) })) }),
    });
    const { confirmation } = action;
    return confirmation ? { ...localize(confirmation), ...(confirmation.variant
        ? { variant: { when: confirmation.variant.when, ...localize(confirmation.variant) } } : {}) } : undefined;
}

/** One declaration projector for discovery and an exact in-process invocation. */
export function projectedActionToDefinition(action: PluginProjectedActionV2, projection: PluginUiProjectionModel | null): ActionDefinitionSummaryV1 {
    const localize = createPluginLocalizedTextResolver({ projection,
        runtime: readCurrentAppShellPluginUiTranslationRuntime(projection), locale: getPreferredLanguage() });
    const presentation = resolvePluginProjectedActionPresentation({
        pluginId: action.pluginId, presentation: action, projection, locale: getPreferredLanguage(), localize,
    });
    const subjectKind = readPluginActionApprovalScopeSubjectKindV1({ declaration: action.approvalScope,
        pluginId: action.pluginId, subjectKinds: Object.values(projection?.subjectKindsById ?? {}) });
    const sideEffectClass = projectPluginActionSideEffectClass(action);
    const confirmation = localizeConfirmation(action, value => localize(action.pluginId, value));
    const approval: NonNullable<ActionDefinitionSummaryV1['approval']> = action.dangerLevel === 'safe'
        ? { result: 'none' } : { result: 'required', flow: 'blocking' };
    return Object.freeze({
        id: formatQualifiedPluginActionId({ pluginId: action.pluginId, localId: action.id }),
        // An agent reads this one, so it carries the declared description whoever it was written for.
        title: presentation.title, description: action.description == null ? null : localize(action.pluginId, action.description),
        safety: action.dangerLevel === 'safe' ? 'safe' : 'danger', approval,
        ...(action.confirmVerb === undefined ? {} : { confirmVerb: localize(action.pluginId, action.confirmVerb) }),
        ...(action.irreversible ? { irreversible: true as const } : {}),
        ...(confirmation ? { confirmation } : {}),
        executionPlacement: resolvePluginActionExecutionPlacementV2(action.execution),
        placements: [], slash: action.slash ?? null, bindings: null, examples: null,
        surfaces: { ui: action.surfaces.includes('ui'), voice: action.surfaces.includes('voice'),
            agent: action.surfaces.includes('agent'), mcp: action.surfaces.includes('mcp'), cli: action.surfaces.includes('cli'),
            rpc: false, api: false, plugin: action.surfaces.includes('plugin') },
        inputHints: presentation.inputHints,
        ...(action.sessionTarget === undefined ? {} : { sessionTarget: action.sessionTarget }),
        ...(action.approvalScope === undefined ? {} : { approvalScope: action.approvalScope }),
        ...(subjectKind.ok && subjectKind.subjectKind?.kind === 'plugin' ? { subjectKindDefinition: subjectKind.subjectKind.definition } : {}),
        ...(sideEffectClass ? { sideEffectClass } : {}),
        ...(action.returnsContent === undefined ? {} : { returnsContent: action.returnsContent }),
        ...(action.operation === undefined ? {} : { operation: action.operation }),
    });
}
