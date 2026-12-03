import type { ComposerTransactionV1 } from '@happier-dev/protocol/plugins/ui/composer';

export type PromptLinkDraftChoice = 'keep' | 'append' | 'replace';

export function resolvePromptLinkDraftState(draft: Readonly<{
    text: string;
    hasAttachments: boolean;
    editable: boolean;
}> | null): 'waiting' | 'conflict' | 'empty' {
    if (!draft?.editable) return 'waiting';
    return draft.text.length > 0 || draft.hasAttachments ? 'conflict' : 'empty';
}

export function buildPromptLinkDraftOperations(
    choice: PromptLinkDraftChoice,
    draft: string,
    text: string,
): ComposerTransactionV1['operations'] {
    if (choice === 'keep' || text.length === 0) return [];
    if (choice === 'append') {
        return [{ kind: 'text.insert', position: { offset: draft.length }, text: draft ? `\n\n${text}` : text }];
    }
    return [{ kind: 'text.replaceRange', range: { start: 0, end: draft.length }, text }];
}
