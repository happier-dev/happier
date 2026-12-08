import { describe, expect, it } from 'vitest';

import { resolvePromptLinkDraftState, buildPromptLinkDraftOperations } from './promptLinkDraftOffer';

describe('prompt link draft protection', () => {
    it('waits for the editable mounted draft and treats attachments and references as authored content', () => {
        expect(resolvePromptLinkDraftState(null)).toBe('waiting');
        expect(resolvePromptLinkDraftState({ text: '', hasAttachments: false, editable: false })).toBe('waiting');
        expect(resolvePromptLinkDraftState({ text: '', hasAttachments: true, editable: true })).toBe('conflict');
        expect(resolvePromptLinkDraftState({ text: ' ', hasAttachments: false, editable: true })).toBe('conflict');
        expect(resolvePromptLinkDraftState({ text: '', hasAttachments: false, editable: true })).toBe('empty');
    });

    it('appends at the end so existing text ranges stay valid and makes Keep a zero-write choice', () => {
        expect(buildPromptLinkDraftOperations('keep', 'unsent', 'incoming')).toEqual([]);
        expect(buildPromptLinkDraftOperations('append', 'unsent', 'incoming')).toEqual([
            { kind: 'text.insert', position: { offset: 6 }, text: '\n\nincoming' },
        ]);
        expect(buildPromptLinkDraftOperations('replace', 'unsent', 'incoming')).toEqual([
            { kind: 'text.replaceRange', range: { start: 0, end: 6 }, text: 'incoming' },
        ]);
    });
});
