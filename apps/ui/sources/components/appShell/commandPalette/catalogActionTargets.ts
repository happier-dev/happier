import type { ActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { readActionSchemaTopLevelFieldNames } from '@happier-dev/protocol/actions/actionCliProjection';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { SessionBoundActionToolContext } from '@happier-dev/protocol/actions/actionToolContext';
import { openCatalogAction } from '@/components/sessions/actions/openCatalogAction';
import type { InputTypePickerHostContext } from '@/components/sessions/actions/InputTypePickerHostProvider';
import { t } from '@/text';
import type { Command } from './types';
import { getKeyboardCommand } from '@/keyboard/commands';

/**
 * Checks whether an Action targets `sessionId` without forcing lazy JSON-Schema
 * compilation via `spec.inputHints` when the input schema's top-level fields are
 * directly readable.
 */
export function isSessionScopedActionSpec(spec: ActionSpec): boolean {
    if (spec.contextualDefaults?.sessionId === 'current_session') return true;
    if (spec.sessionTarget?.field === 'sessionId') return true;
    const ownHints = Object.getOwnPropertyDescriptor(spec, 'inputHints');
    if (ownHints && 'value' in ownHints) {
        return spec.inputHints?.fields.some(field => field.path === 'sessionId') === true;
    }
    const topLevelFields = readActionSchemaTopLevelFieldNames(spec.inputSchema);
    if (topLevelFields !== null) return topLevelFields.has('sessionId');
    return spec.inputHints?.fields.some(field => field.path === 'sessionId') === true;
}

/** The catalog decorates its admitted rows; both key modes still use the ordinary Action owner. */
export function addCatalogActionTargetChoice(params: Readonly<{
    command: Command;
    spec: ActionSpec;
    context: SessionBoundActionToolContext;
    pickerContext: InputTypePickerHostContext;
    targetLabel: string | null;
    execute: (input: unknown) => Promise<ActionExecuteResult>;
}>): void {
    const { command, spec } = params;
    command.shortcutCommandId = getKeyboardCommand(`action:${spec.id}`)?.id;
    if (params.targetLabel && isSessionScopedActionSpec(spec)) {
        command.subtitle = t('commandPalette.onTarget', { target: params.targetLabel });
    }
    command.chooseTarget = () => openCatalogAction({ spec, context: params.context,
        pickerContext: params.pickerContext, targetMode: 'ask', execute: params.execute });
    const runCurrent = command.action;
    command.action = invocation => invocation?.targetMode === 'ask' ? command.chooseTarget!() : runCurrent();
}
