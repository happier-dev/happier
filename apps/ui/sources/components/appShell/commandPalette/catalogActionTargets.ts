import type { ActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { SessionBoundActionToolContext } from '@happier-dev/protocol/actions/actionToolContext';
import { openCatalogAction } from '@/components/sessions/actions/openCatalogAction';
import type { InputTypePickerHostContext } from '@/components/sessions/actions/InputTypePickerHostProvider';
import { t } from '@/text';
import type { Command } from './types';
import { getKeyboardCommand } from '@/keyboard/commands';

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
    if (params.targetLabel && (spec.contextualDefaults?.sessionId === 'current_session'
        || spec.inputHints?.fields.some(field => field.path === 'sessionId'))) {
        command.subtitle = t('commandPalette.onTarget', { target: params.targetLabel });
    }
    command.chooseTarget = () => openCatalogAction({ spec, context: params.context,
        pickerContext: params.pickerContext, targetMode: 'ask', execute: params.execute });
    const runCurrent = command.action;
    command.action = invocation => invocation?.targetMode === 'ask' ? command.chooseTarget!() : runCurrent();
}
