import * as React from 'react';
import { afterEach, expect, it } from 'vitest';
import { AgentStateSchema } from '@happier-dev/session-core/state';

import { createTestSessionTranscriptSource, renderWithSessionTranscriptSource, standardCleanup } from '@/dev/testkit';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import type { PendingPermissionRequest } from '@/utils/sessions/sessionUtils';
import { UserActionPromptCard } from './UserActionPromptCard';

afterEach(standardCleanup);

const SESSION = 'conversation-session';
const asked = {
    tool: 'AskUserQuestion', kind: 'user_action' as const, source: 'session.needs_you.raise', turnId: 'turn-1', createdAt: 1,
    arguments: { questions: [{ id: 'broken', required: true, selection: 'single', allowCustom: true, question: 'What if it arrives broken?', options: [{ id: 'new', label: 'Send a new one' }] }] },
    questionV1: { mode: 'wait' as const, type: 'decision' as const, lasting: false },
};

async function renderCard(questionPresentation: 'transcript' | 'surface') {
    await import('@/components/tools/shell/views/ToolInlineBody');
    return renderWithSessionTranscriptSource(
        <AppPaneProvider><UserActionPromptCard request={{ id: 'question', ...asked } as unknown as PendingPermissionRequest} location={null} sessionId={SESSION}
            metadata={null} canApprovePermissions questionPresentation={questionPresentation} /></AppPaneProvider>,
        createTestSessionTranscriptSource({ sessionId: SESSION, agentState: AgentStateSchema.parse({ requests: { question: asked } }),
            interaction: { canSendMessages: true, canApprovePermissions: true },
            actions: { respondToPermission: async () => {}, answerUserAction: async () => {}, abort: async () => {}, submitMessage: async () => {} } }),
    );
}

it('leads with the question itself in the conversation, and says elsewhere that an answer is awaited', async () => {
    const conversation = await renderCard('transcript');
    expect(conversation.getTextContent().split('What if it arrives broken?')).toHaveLength(2);
    expect(conversation.findByTestId('ask-user-question.submit')).toBeTruthy();
    expect(conversation.findByTestId('user-action-prompt-card.waits')).toBeNull();
    expect(conversation.findByTestId('ask-user-question.hint')).toBeNull();
    await conversation.unmount();

    const elsewhere = await renderCard('surface');
    expect(elsewhere.findByTestId('user-action-prompt-card.waits')).toBeTruthy();
    expect(elsewhere.findByTestId('ask-user-question.hint')).toBeTruthy();
});
