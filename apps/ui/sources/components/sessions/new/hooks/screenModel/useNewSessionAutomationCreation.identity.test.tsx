import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';

import { buildNewSessionAuthoringDraftFromTempData } from '@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import type { NewSessionAutomationDraft } from '@/sync/domains/automations/automationDraft';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { resetSessionDraftRepositoryForTests, writeNewSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';

import { createNewSessionPromptStore } from './newSessionPromptStore';
import { useNewSessionAutomationCreation } from './useNewSessionAutomationCreation';
import { useNewSessionComposerDocument } from './useNewSessionComposerDocument';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

afterEach(async () => {
    resetSessionDraftRepositoryForTests();
    await standardCleanup();
});

const automation: NewSessionAutomationDraft = {
    creationMode: 'composer',
    pendingAutomationId: '11111111-1111-4111-8111-111111111111',
    enabled: true,
    name: '',
    description: '',
    triggers: [{
        clientId: '22222222-2222-4222-8222-222222222222',
        definition: { kind: 'schedule', enabled: true, schedule: { kind: 'cron', scheduleExpr: '0 9 * * 1-5', everyMs: null, timezone: 'UTC' } },
    }],
};

describe('useNewSessionAutomationCreation identity', () => {
    it('retains the Automation submit model across two real Composer document revisions', async () => {
        await prepareSessionDraftPersistenceStorage();
        const scope = { serverId: 'schedule-draft-home', accountId: 'schedule-draft-owner' };
        const account = await activateStorageAccountScope(scope);
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        expect(accountLifetime).not.toBeNull();
        const draftId = 'new-scheduled-draft';
        const promptStore = createNewSessionPromptStore('First draft');
        writeNewSessionDraft({ scope, draftId, patch: { text: promptStore.getPrompt() }, materializationIntent: 'userEdit' });
        const attachmentEntries = {};
        const attachments = [] as const;
        const canSubmitRef = { current: true };
        const router = { push: vi.fn() };
        const authoringDraft = buildNewSessionAuthoringDraftFromTempData({
            prompt: promptStore.getPrompt(),
            directory: '/workspace',
            executionTarget: { kind: 'machine', target: { serverId: scope.serverId, machineId: 'schedule-draft-machine' } },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        });
        const buildAuthoringDraft = () => authoringDraft;
        const hook = await renderHook(() => {
            const [draft, setDraft] = React.useState(automation);
            const composerDocument = useNewSessionComposerDocument({
                draftId, draftScope: scope, scopeKey: scope.accountId, promptStore,
                persistedAttachments: attachments, composerAttachmentEntriesById: attachmentEntries,
                canSubmitRef, isSubmitting: false,
            });
            return {
                composerDocument,
                ...useNewSessionAutomationCreation({
                    availability: 'available', draft, setDraft, accountLifetime,
                    buildAuthoringDraft, readComposer: composerDocument.readCurrentDocumentSnapshot, composerDocument, router,
                }),
            };
        });
        try {
            expect(hook.getCurrent().automationSubmit?.disabled).toBe(false);
            const identities = new Set([hook.getCurrent().automationSubmit]);
            const revisions = new Set([hook.getCurrent().composerDocument.readCurrentDocumentSnapshot()?.revision]);
            for (const text of ['Second draft', 'Third draft']) {
                await act(async () => { promptStore.setPrompt(text); });
                await hook.rerender();
                const snapshot = hook.getCurrent().composerDocument.readCurrentDocumentSnapshot();
                expect(snapshot?.text).toBe(text);
                revisions.add(snapshot?.revision);
                identities.add(hook.getCurrent().automationSubmit);
            }
            expect(revisions.size).toBe(3);
            expect(identities.size).toBe(1);
        } finally {
            await hook.unmount();
            account.dispose();
        }
    });
});
