import { describe, expect, it } from 'vitest';

import type { Message, UserTextMessage } from "@happier-dev/session-core/messages";
import type { Metadata } from '@happier-dev/session-core/state';

import { prepareTranscriptMessageBody } from '../messageDisplayText';
import { resolveTranscriptSelectionToolbarMessages } from './resolveTranscriptSelectionToolbarMessages';

function message(input: Readonly<{ id: string; kind: Message['kind']; text: string; displayText?: string; meta?: unknown; isThinking?: boolean; localId?: string }>): Message {
    // Narrow fixture: the resolver only reads these stable message fields.
    return {
        id: input.id,
        kind: input.kind,
        text: input.text,
        displayText: input.displayText,
        meta: input.meta,
        isThinking: input.isThinking,
        localId: input.localId,
    } as unknown as Message;
}

describe('resolveTranscriptSelectionToolbarMessages', () => {
    it('returns selectable user and assistant messages in transcript order', () => {
        const resolved = resolveTranscriptSelectionToolbarMessages([
            message({ id: 'tool', kind: 'tool-call', text: 'ignored' }),
            message({ id: 'u1', kind: 'user-text', text: 'hello' }),
            message({ id: 'a1', kind: 'agent-text', text: 'hi' }),
        ], undefined, undefined, undefined, undefined);

        expect(resolved).toEqual([
            { id: 'u1', role: 'user', text: 'hello' },
            { id: 'a1', role: 'assistant', text: 'hi' },
        ]);
    });

    it('copies the visible prompt and omits messages containing only attachment instructions', () => {
        const meta = {
            happier: {
                kind: 'attachments.v1',
                payload: { attachments: [
                    { name: 'file.txt', path: '.happier/uploads/messages/m1/file.txt', mimeType: 'text/plain', sizeBytes: 10, sha256: 'hash' },
                ] },
            },
        };
        const instructions = '[attachments]\n- .happier/uploads/messages/m1/file.txt\n[/attachments]';
        const prompt: UserTextMessage = {
            id: 'prompt', kind: 'user-text', localId: null, createdAt: 1, text: `Read this\n\n${instructions}`, meta,
        };
        const attachmentOnly: UserTextMessage = { ...prompt, id: 'attachment', text: instructions };
        expect(prepareTranscriptMessageBody(prompt, { ownerAccountId: undefined }).text).toBe('Read this');
        expect(resolveTranscriptSelectionToolbarMessages([prompt, attachmentOnly], undefined, undefined, undefined, undefined)).toEqual([
            { id: 'prompt', role: 'user', text: 'Read this' },
        ]);
    });

    it('skips hidden thinking messages', () => {
        const resolved = resolveTranscriptSelectionToolbarMessages([
            message({ id: 'thinking', kind: 'agent-text', text: '*Thinking...*\n\n*private reasoning*', isThinking: true }),
            message({ id: 'answer', kind: 'agent-text', text: 'done' }),
        ], null, { sessionThinkingDisplayMode: 'hidden' }, undefined, undefined);

        expect(resolved).toEqual([{ id: 'answer', role: 'assistant', text: 'done' }]);
    });

    it('skips discarded and still-streaming assistant messages', () => {
        const resolved = resolveTranscriptSelectionToolbarMessages([
            message({ id: 'discarded', kind: 'user-text', text: 'discarded', localId: 'local-discarded' }),
            message({ id: 'streaming', kind: 'agent-text', text: 'partial', meta: { happierStreamSegmentV1: { v: 1, segmentKind: 'assistant', segmentState: 'streaming', segmentLocalId: 'seg-1', updatedAtMs: 1 } } }),
            message({ id: 'done', kind: 'agent-text', text: 'complete' }),
        ], { path: '/', host: 'localhost', discardedCommittedMessageLocalIds: ['local-discarded'] } as Metadata, undefined, undefined, undefined);

        expect(resolved).toEqual([{ id: 'done', role: 'assistant', text: 'complete' }]);
    });

    it('drops agent placeholders that the transcript does not render when diagnostics are disabled', () => {
        const resolved = resolveTranscriptSelectionToolbarMessages([
            message({
                id: 'unsupported',
                kind: 'agent-text',
                text: '[Unsupported agent output: future-type]',
                meta: { happierUnsupportedContentV1: 'unsupported-agent-output' } as never,
            }),
            message({ id: 'answer', kind: 'agent-text', text: 'done' }),
        ], undefined, undefined, undefined, undefined);

        expect(resolved.map((entry) => entry.id)).toEqual(['answer']);
    });

    it('keeps the raw diagnostic selectable when developer diagnostics are enabled', () => {
        const resolved = resolveTranscriptSelectionToolbarMessages([
            message({
                id: 'unsupported',
                kind: 'agent-text',
                text: '[Unsupported agent output: future-type]',
                meta: { happierUnsupportedContentV1: 'unsupported-agent-output' } as never,
            }),
        ], null, { debugInformationEnabled: true }, undefined, undefined);

        expect(resolved[0]?.text).toBe('[Unsupported agent output: future-type]');
    });
});
