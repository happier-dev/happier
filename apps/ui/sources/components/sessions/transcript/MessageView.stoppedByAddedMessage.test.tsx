import * as React from 'react';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { normalizeRawMessage } from '@happier-dev/session-core/raw';
import { afterEach, expect, it } from 'vitest';

import { standardCleanup } from '@/dev/testkit';
import { renderWithSessionTranscriptSource as renderScreen } from '@/dev/testkit/sessionTranscriptSource';
import { t } from '@/text';
import { installMessageViewCommonModuleMocks } from './messageViewTestHelpers';

installMessageViewCommonModuleMocks({ text: async () => (await import('vitest')).vi.importActual<typeof import('@/text')>('@/text') });
const { MessageView } = await import('./MessageView');

afterEach(() => standardCleanup());

const HALF = 'I read the first three files and';

/** An answer as the Session host stores it (`projectRuntimeTranscriptEvent.ts`). */
function storedAnswer(segment: Record<string, unknown>) {
    const normalized = normalizeRawMessage('answer-1', 'answer-1', 1_000, {
        role: 'agent', content: { type: 'codex', data: { type: 'message', message: HALF } },
        meta: { happierStreamSegmentV1: { v: 1, segmentKind: 'assistant', segmentLocalId: 'answer-1', updatedAtMs: 1_000, ...segment } },
    }, { seq: 1 });
    return reducer(createReducer(), [normalized!]).messages[0]!;
}

it.each([
    [{ segmentState: 'interrupted', interruptedReason: 'added-message' }, true],
    [{ segmentState: 'streaming' }, false],
    [{ segmentState: 'complete' }, false],
    [{ segmentState: 'interrupted' }, false],
] as const)('says beneath a half answer that the added message ended it (%j)', async (segment, said) => {
    const screen = await renderScreen(<MessageView sessionId="s1" metadata={null} message={storedAnswer(segment)} />);
    const text = screen.getTextContent();
    expect(text).toContain(HALF);
    expect(text.includes(t('session.transcriptLines.stoppedByAddedMessage'))).toBe(said);
});
