import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SessionAuthoringDraft } from '@/components/sessions/authoring/draft/sessionAuthoringDraft';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { DEFAULT_NEW_SESSION_AUTOMATION_DRAFT, type NewSessionAutomationDraft } from '@/sync/domains/automations/automationDraft';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createNewSessionPromptStore } from './newSessionPromptStore';
import { useNewSessionAutomationCreation } from './useNewSessionAutomationCreation';
import { useNewSessionComposerDocument } from './useNewSessionComposerDocument';
import { useNewSessionPromptAutomationState } from './useNewSessionPromptAutomationState';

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

async function renderCreation(draft: SessionAuthoringDraft, presetRule?: string) {
    const promptStore = createNewSessionPromptStore('Check the inbox');
    const buildAuthoringDraft = () => draft;
    return await renderHook(() => {
        const composerDocument = useNewSessionComposerDocument({ promptStore, persistedAttachments: [],
            composerAttachmentEntriesById: {}, scopeKey: 'server-a/account-a', canSubmitRef: { current: true }, isSubmitting: false });
        return useNewSessionAutomationCreation({ availability: 'available', draft: automation, setDraft, accountLifetime,
            buildAuthoringDraft, presetRule, readComposer: composerDocument.readCurrentDocumentSnapshot, composerDocument, router });
    });
}

const machine = { kind: 'machine' as const, target: { serverId: 'server-a', machineId: 'machine-a' } };

describe('New session automation creation', () => {
    afterEach(() => standardCleanup());

    it.each([
        { entry: 'route', automationParam: '1', hydratedDraft: null },
        { entry: 'saved draft', automationParam: undefined, hydratedDraft: {
            automation: { enabled: true, name: 'Nightly notes', description: 'Every night', triggers: [] },
        } },
    ])('opens the editor once when a legacy $entry gets its machine in the same composer', async ({ automationParam, hydratedDraft }) => {
        const navigation = { push: vi.fn() };
        const canSubmitRef = { current: true };
        const hook = await renderHook(({ selected }: { selected: boolean }) => {
            const { promptStore, automationDraft, setAutomationDraft, automationRequestedByRoute } = useNewSessionPromptAutomationState({
                dataId: undefined, automationParam, persistedDraftEntryIntent: null,
                hydratedTempAuthoringDraft: null, hydratedPersistedAuthoringDraft: hydratedDraft,
            });
            const composerDocument = useNewSessionComposerDocument({ promptStore, persistedAttachments: [],
                composerAttachmentEntriesById: {}, scopeKey: 'server-a/account-a', canSubmitRef, isSubmitting: false });
            const buildAuthoringDraft = React.useCallback(() => authoring({ executionTarget: selected ? machine : null, directoryKind: 'path' }), [selected]);
            return useNewSessionAutomationCreation({ availability: 'available',
                legacyAutomationRequested: automationRequestedByRoute, draft: automationDraft,
                setDraft: setAutomationDraft, accountLifetime, buildAuthoringDraft,
                readComposer: composerDocument.readCurrentDocumentSnapshot, composerDocument, router: navigation });
        }, { initialProps: { selected: false } });
        expect(hook.getCurrent().status).toEqual({ kind: 'needs', missing: 'placement_required' });
        expect(navigation.push).not.toHaveBeenCalled();
        await hook.rerender({ selected: true });
        expect(navigation.push).toHaveBeenCalledOnce();
        expect(navigation.push).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/workflows/new' }));
        await hook.rerender({ selected: true });
        expect(navigation.push).toHaveBeenCalledOnce();
        await hook.unmount();
    });

    it('says before Create which rule its computers follow, once nothing else is missing', async () => {
        const ready = await renderCreation(authoring({ executionTarget: machine, directoryKind: 'path' }), 'the preset rule');
        expect(ready.getCurrent().status).toEqual({ kind: 'presetRule', message: 'the preset rule' });
        await ready.unmount();
        const incomplete = await renderCreation(authoring({ executionTarget: null }), 'the preset rule');
        expect(incomplete.getCurrent().status).toEqual({ kind: 'needs', missing: 'placement_required' });
        await incomplete.unmount();
    });

    it.each([
        ['a machine', { executionTarget: null }, 'placement_required'],
    ] as const)('names a draft without %s before Create and never reports it as a failure', async (_name, choice, missing) => {
        const hook = await renderCreation(authoring(choice));
        expect(hook.getCurrent().automationSubmit?.disabled).toBe(true);
        expect(hook.getCurrent().status).toEqual({ kind: 'needs', missing });
        await act(async () => { await hook.getCurrent().automationSubmit?.submit(); });
        expect(hook.getCurrent().status).toEqual({ kind: 'needs', missing });
        await hook.unmount();
    });

    it.each(['path', 'managed'] as const)('lets a complete %s draft create', async directoryKind => {
        const hook = await renderCreation(authoring({ executionTarget: machine, directoryKind }));
        expect(hook.getCurrent().automationSubmit?.disabled).toBe(false);
        expect(hook.getCurrent().status).toBeNull();
        await hook.unmount();
    });
});
