/**
 * Row activation logic shared by every render path of the SelectionList
 * orchestrator (plain rows, virtualized rows, keyboard-driven Enter).
 *
 * R14 extracted this from the inline press handler in `SelectionList.tsx` so
 * the activation contract is single-source-of-truth and can be unit tested
 * without booting the React tree.
 *
 * Activation order:
 *   1. Disabled options short-circuit silently (UI may still render the row
 *      but presses must do nothing — the keyboard hook also filters disabled
 *      ids out of `flatVisibleOptionIds`).
 *   2. `requiresInputValue` rows do NOT select/navigate — they ask the
 *      orchestrator to draw attention to the input (focus + shake) so the user
 *      types a value first. Checked before `openStep`/`onSelect`.
 *   3. `openStep` wins over `onSelect`; the type-level discriminated union
 *      already enforces mutual exclusion, but the runtime check matches the
 *      type contract for safety.
 *   4. A collapsible section's disclosure row only toggles its section.
 *   5. Otherwise: invoke the option-level `onSelect` first, then bubble to
 *      the orchestrator's top-level `onSelect` if the row accepts the choice.
 *      An explicit false consumes activation while keeping the list open.
 */

import type { GestureResponderEvent } from 'react-native';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { CurrentUiContextCommandInvocation } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import type { SelectionListOption, SelectionListProps, SelectionListStep } from './_types';
import { readSelectionListSectionDisclosureSectionId } from './selectionListSectionDisclosure';

export type ActivateSelectionListRowArgs = Readonly<{
    option: SelectionListOption;
    event?: GestureResponderEvent;
    onSelect: SelectionListProps['onSelect'];
    context?: ActionExecutorContext;
    invocation?: CurrentUiContextCommandInvocation;
    onPushStep: (step: SelectionListStep) => void;
    /**
     * Invoked instead of select/navigate when the option declares
     * `requiresInputValue`. The orchestrator wires this to focus + shake the
     * input field. Optional: paths that never render `requiresInputValue` rows
     * (dynamic/virtualized sections) may omit it.
     */
    onRequiresInput?: () => void;
}>;

export function activateSelectionListRow(args: ActivateSelectionListRowArgs) {
    const { option, onSelect, onPushStep, onRequiresInput } = args;
    if (option.disabled === true) return false;
    if (option.requiresInputValue === true) {
        onRequiresInput?.();
        return true;
    }
    if (option.openStep !== undefined) {
        onPushStep(option.openStep);
        return true;
    }
    // A collapsible section's own row (synthesized by the list) opens or closes it; no consumer value was picked.
    if (readSelectionListSectionDisclosureSectionId(option.id) !== null) {
        option.onSelect?.(args.event);
        return true;
    }
    if (args.context || args.invocation) {
        const rowResult: unknown = option.onSelect?.(args.event, args.context, args.invocation);
        if (rowResult === false) return true;
        const result = onSelect(option.id, option, args.context, args.invocation);
        if (result instanceof Promise) return result;
    } else {
        const rowResult: unknown = option.onSelect?.(args.event);
        if (rowResult === false) return true;
        onSelect(option.id, option);
    }
    return true;
}
