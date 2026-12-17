import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SessionAuthoringDraft } from '@/components/sessions/authoring/draft/sessionAuthoringDraft';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { DEFAULT_NEW_SESSION_AUTOMATION_DRAFT, type NewSessionAutomationDraft } from '@/sync/domains/automations/automationDraft';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createNewSessionPromptStore } from './newSessionPromptStore';
import { useNewSessionAutomationCreation } from './useNewSessionAutomationCreation';
import { useNewSessionComposerDocument } from './useNewSessionComposerDocument';

const automation: NewSessionAutomationDraft = {
    ...DEFAULT_NEW_SESSION_AUTOMATION_DRAFT,
    creationMode: 'composer', enabled: true, pendingAutomationId: 'automation-1',
    triggers: [{ clientId: 'weekdays-9', definition: { kind: 'schedule', enabled: true,
        schedule: { kind: 'cron', scheduleExpr: '0 9 * * 1-5', everyMs: null, timezone: 'UTC' } } }],
};
const accountLifetime: ServerAccountScopeLifetime = {
    scope: { serverId: 'server-a', accountId: 'account-a' },
    isCurrent: () => true,
    onRetire: () => ({ dispose() {} }),
};
const router = { push: vi.fn() };
const setDraft = vi.fn();

// Only the fields a creation prerequisite reads; the composer's own draft owner fills the rest.
function authoring(choice: Pick<SessionAuthoringDraft, 'executionTarget' | 'directoryKind'>) {
    return { targetType: 'new_session', prompt: 'Check the inbox', displayText: 'Check the inbox', permissionMode: 'default',
        directory: '/repo', agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        ...choice } as SessionAuthoringDraft;
}

async function renderCreation(draft: SessionAuthoringDraft) {
    const promptStore = createNewSessionPromptStore('Check the inbox');
    const buildAuthoringDraft = () => draft;
    return await renderHook(() => {
        const composerDocument = useNewSessionComposerDocument({ promptStore, persistedAttachments: [],
            composerAttachmentEntriesById: {}, scopeKey: 'server-a/account-a', canSubmitRef: { current: true }, isSubmitting: false });
        return useNewSessionAutomationCreation({ availability: 'available', draft: automation, setDraft, accountLifetime,
            buildAuthoringDraft, readComposer: composerDocument.readCurrentDocumentSnapshot, composerDocument, router });
    });
}

const machine = { kind: 'machine' as const, target: { serverId: 'server-a', machineId: 'machine-a' } };

describe('New session automation creation', () => {
    afterEach(() => standardCleanup());

    it.each([
        ['a machine', { executionTarget: null }, 'placement_required'],
        ['a project folder', { executionTarget: machine, directoryKind: 'managed' as const }, 'folder_required'],
    ] as const)('names a draft without %s before Create and never reports it as a failure', async (_name, choice, missing) => {
        const hook = await renderCreation(authoring(choice));
        expect(hook.getCurrent().automationSubmit?.disabled).toBe(true);
        expect(hook.getCurrent().status).toEqual({ kind: 'needs', missing });
        await act(async () => { await hook.getCurrent().automationSubmit?.submit(); });
        expect(hook.getCurrent().status).toEqual({ kind: 'needs', missing });
        await hook.unmount();
    });

    it('lets a complete draft create', async () => {
        const hook = await renderCreation(authoring({ executionTarget: machine }));
        expect(hook.getCurrent().automationSubmit?.disabled).toBe(false);
        expect(hook.getCurrent().status).toBeNull();
        await hook.unmount();
    });
});
