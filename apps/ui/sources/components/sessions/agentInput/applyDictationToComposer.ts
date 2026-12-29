import type {
    MultiTextInputHandle,
    TextInputState,
} from '@/components/ui/forms/MultiTextInput';

import { insertTextAtSelection } from './insertTextAtSelection';

const UNSPACED_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

function permitsDictationSeparator(left: string, right: string): boolean {
    const leftCharacter = left.slice(-2).match(/.$/su)?.[0] ?? '';
    const rightCharacter = right.match(/^./su)?.[0] ?? '';
    return !UNSPACED_SCRIPT.test(leftCharacter) && !UNSPACED_SCRIPT.test(rightCharacter);
}

export function applyDictationToComposer(params: Readonly<{
    input: Pick<MultiTextInputHandle, 'focus' | 'setTextAndSelection'> | null;
    state: TextInputState;
    text: string;
    /** False while the field is hidden: the person is typing somewhere else. */
    focus?: boolean;
}>): TextInputState {
    const prefix = params.state.text.slice(0, Math.max(0, params.state.selection.start));
    const suffix = params.state.text.slice(Math.max(0, params.state.selection.start, params.state.selection.end));
    const leadingSeparator = params.text.length > 0 && /\S$/u.test(prefix) && !/^\s/u.test(params.text)
        && permitsDictationSeparator(prefix, params.text) ? ' ' : '';
    const trailingSeparator = /[\p{L}\p{M}\p{N}]$/u.test(params.text) && /^[\p{L}\p{M}\p{N}]/u.test(suffix)
        && permitsDictationSeparator(params.text, suffix) ? ' ' : '';
    const nextState = insertTextAtSelection({
        text: params.state.text,
        selection: params.state.selection,
        insertedText: `${leadingSeparator}${params.text}${trailingSeparator}`,
    });
    params.input?.setTextAndSelection(nextState.text, nextState.selection);
    if (params.focus !== false) params.input?.focus();
    return nextState;
}
