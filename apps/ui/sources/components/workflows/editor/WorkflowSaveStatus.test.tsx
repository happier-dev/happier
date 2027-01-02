import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installTimerCensus } from '@/dev/testkit/performance/timerCensus';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { formatRelativeTime, formatRelativeTimeShort } from '@/utils/time/formatShortRelativeTime';
import { applyWorkflowDefinitionEditsV1, WorkflowDefinitionEditOpV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { UserProfileSchema } from '@happier-dev/protocol/social/friends';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key, params) => params ? `${key}:${JSON.stringify(params)}` : key });
});
// Radix owns the DOM boundary; Compare's modal custody and chrome stay real.
vi.mock('@/utils/web/radixCjs', async () => {
    const { createRadixCjsModuleMock } = await import('@/dev/testkit/mocks/radixCjs');
    return createRadixCjsModuleMock();
});

// Module transform is paid once, outside any single case's time budget.
beforeAll(async () => {
    await import('./WorkflowSaveStatus');
}, 300_000);

afterEach(async () => {
    await standardCleanup();
});

const draft = {
    draftId: 'local-draft',
    name: 'Review',
    version: 1 as const,
    defaults: {},
    inputs: [],
    blocks: [{
        kind: 'step' as const,
        id: 'review',
        document: { text: 'Review local changes', references: [], attachments: [] },
        input: [],
        result: { kind: 'text' as const },
    }],
};

describe('WorkflowSaveStatus', () => {
    it.each([['tablet', true], ['phone', false]] as const)('on a %s, Save names its key: %s', async (device, shown) => {
        const { WorkflowSaveStatus } = await import('./WorkflowSaveStatus');
        const { KeyboardShortcutLabelsContext } = await import('@/keyboard/shortcutLabels');
        const { createStore } = await import('zustand/vanilla');
        const { Dimensions } = await import('react-native');
        const size = vi.spyOn(Dimensions, 'get').mockReturnValue(device === 'phone'
            ? { width: 390, height: 844, scale: 1, fontScale: 1 } : { width: 1280, height: 900, scale: 1, fontScale: 1 });
        try {
            const screen = await renderScreen(React.createElement(KeyboardShortcutLabelsContext.Provider,
                { value: createStore(() => ({ 'workflow.save': '⌘S' })) },
                React.createElement(WorkflowSaveStatus, { state: { kind: 'unsaved' }, localDraft: draft, onSave: vi.fn(),
                    onSaveAsCopy: vi.fn(), testIDPrefix: 'workflow-editor' })));
            expect(screen.findByTestId('workflow-editor-save')).not.toBeNull();
            expect(screen.getTextContent().includes('⌘S')).toBe(shown);
            await screen.unmount();
        } finally { size.mockRestore(); }
    });

    it.each(['local', 'current', 'identical', 'non-role'] as const)(
        'compares canonical authored definitions after a %s edit', async (change) => {
            const { WorkflowSaveStatus } = await import('./WorkflowSaveStatus');
            const role = { roleId: 'reviewer', name: 'Reviewer', instructions: roleInstructionsFromTextV1('Review'), runsAs: { kind: 'session' } };
            const base = applyWorkflowDefinitionEditsV1<WorkflowEditorDraft>(draft, [WorkflowDefinitionEditOpV1Schema.parse({ kind: 'upsert_role', role })]);
            if (!base.ok) throw new Error('role_edit_failed');
            const edited = applyWorkflowDefinitionEditsV1(base.draft, [WorkflowDefinitionEditOpV1Schema.parse(change === 'non-role'
                ? { kind: 'rename', name: 'Changed' }
                : { kind: 'upsert_role', role: { ...role, instructions: roleInstructionsFromTextV1('Check') } })]);
            if (!edited.ok) throw new Error('role_edit_failed');
            const localDraft = change === 'local' || change === 'identical' ? edited.draft : base.draft;
            const currentDraft = { ...(change === 'local' ? base.draft : edited.draft), draftId: 'current' };
            const { ModalProvider } = await import('@/modal/ModalProvider');
            // Compare opens the two documents in the canonical card, which the modal host renders.
            const screen = await renderScreen(<ModalProvider><WorkflowSaveStatus
                state={{ kind: 'conflict', conflict: { currentDraft, currentRevision: { headerVersion: 2, bodyVersion: 2 } } }}
                localDraft={localDraft} onSaveAsCopy={() => {}} testIDPrefix="roles" /></ModalProvider>);
            const documents = () => screen.findAll(node => typeof node.type === 'string' && node.props.selectable === true)
                .map(node => String(node.props.children)).filter(text => text.startsWith('{'));
            // Comparison content is only materialized while the person asks to inspect it.
            expect(documents()).toHaveLength(0);
            await screen.pressByTestIdAsync('roles-compare');
            // The exact documents sit behind the sheet's Technical details.
            await screen.pressByTestIdAsync('roles-comparison-sheet-technical');
            const panes = documents();
            expect(panes).toHaveLength(2);
            const local: unknown = JSON.parse(panes[0]!);
            const current: unknown = JSON.parse(panes[1]!);
            const rolesMatch = (value: unknown, expected: unknown) => value !== null && typeof value === 'object'
                && 'roles' in value && JSON.stringify(value.roles) === JSON.stringify(expected);
            // Boolean assertions keep authored content out of failure diagnostics.
            if (change === 'local' || change === 'current') {
                expect(rolesMatch(local, localDraft.roles)).toBe(true);
                expect(rolesMatch(current, currentDraft.roles)).toBe(true);
            }
            expect(panes[0] === panes[1]).toBe(change === 'identical');
            if (change === 'non-role') {
                expect(typeof current === 'object' && current !== null && 'name' in current && current.name === edited.draft.name).toBe(true);
            }
            // Closing the card is WorkflowSaveStatus.compare.test's toggle case.
        },
    );

    it('installs no saved-age clock while its retained editor is hidden, then resumes current age on presentation', async () => {
        const { WorkflowSaveStatus } = await import('./WorkflowSaveStatus');
        vi.useFakeTimers();
        const now = Math.ceil(Date.now() / 60_000) * 60_000;
        vi.setSystemTime(now);
        const census = installTimerCensus(stack => /sessionListRuntimeClock\.ts/.test(stack) ? 'save-age' : null);
        const content = <WorkflowSaveStatus state={{ kind: 'saved', savedAtMs: now - 120_000 }} localDraft={draft}
            onSave={() => {}} onSaveAsCopy={() => {}} testIDPrefix="clock" />;
        const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active={false}>{content}</PluginSurfaceFocusEligibilityProvider>);
        try {
            expect(census.read().filter(timer => timer.consumer === 'save-age')).toEqual([]);
            expect(vi.getTimerCount()).toBe(0);
            await act(async () => { vi.advanceTimersByTime(60_000); });
            // A visible second pane still ages even when it does not own keyboard focus.
            await screen.update(<PluginSurfaceFocusEligibilityProvider active={false} presentationActive>{content}</PluginSurfaceFocusEligibilityProvider>);
            expect(census.read().filter(timer => timer.consumer === 'save-age')).toEqual([
                { kind: 'timeout', delayMs: 60_000, consumer: 'save-age' },
            ]);
            expect(screen.getTextContent()).toContain('workflows.page.saveStatus.savedAge');
            expect(screen.getTextContent()).toContain(JSON.stringify({ age: formatRelativeTimeShort(now - 120_000, now + 60_000) }));
            await act(async () => { vi.advanceTimersByTime(60_000); });
            await screen.update(<PluginSurfaceFocusEligibilityProvider active={false}>{content}</PluginSurfaceFocusEligibilityProvider>);
            expect(census.read().filter(timer => timer.consumer === 'save-age')).toEqual([]);
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            await screen.unmount();
            census.stop();
            vi.useRealTimers();
        }
    });

    it('stops the saved-age clock when discarding edits keeps the saved timestamp', async () => {
        const { WorkflowSaveStatus } = await import('./WorkflowSaveStatus');
        vi.useFakeTimers();
        const now = Math.ceil(Date.now() / 60_000) * 60_000;
        vi.setSystemTime(now);
        const census = installTimerCensus(stack => /WorkflowSaveStatus\.tsx|sessionListRuntimeClock\.ts/.test(stack) ? 'save-age' : null);
        const status = (discarded: boolean) => <WorkflowSaveStatus
            state={{ kind: 'saved', savedAtMs: now - 120_000, discarded }} localDraft={draft}
            onSaveAsCopy={() => {}} testIDPrefix="clock" />;
        const screen = await renderScreen(status(false));
        try {
            expect(census.read().filter(timer => timer.consumer === 'save-age')).toHaveLength(1);
            await screen.update(status(true));
            expect(screen.getTextContent()).toBe('workflows.page.saveStatus.discarded');
            expect(census.read().filter(timer => timer.consumer === 'save-age')).toEqual([]);
        } finally {
            await screen.unmount();
            census.stop();
            vi.useRealTimers();
        }
    });

    it('is its own receipt: one element reads Unsaved changes with Save, then Saving…, then Saved just now', async () => {
        const { WorkflowSaveStatus } = await import('./WorkflowSaveStatus');
        const onSave = vi.fn();
        const now = Date.UTC(2026, 8, 30, 12, 0, 0);
        type State = React.ComponentProps<typeof WorkflowSaveStatus>['state'];
        let setState: (state: State) => void = () => {};
        function Harness() {
            const [state, set] = React.useState<State>({ kind: 'unsaved' });
            setState = set;
            return React.createElement(WorkflowSaveStatus, {
                state,
                localDraft: draft,
                onSave,
                onSaveAsCopy: vi.fn(),
                nowMs: now,
                testIDPrefix: 'workflow-editor',
            });
        }
        const screen = await renderScreen(React.createElement(Harness));
        const update = async (state: State) => { await act(async () => { setState(state); }); };

        const status = () => screen.findByTestId('workflow-editor-save-status');
        expect(status()).not.toBeNull();
        expect(screen.getTextContent()).toContain('workflows.page.saveStatus.unsaved');
        await screen.pressByTestIdAsync('workflow-editor-save');
        expect(onSave).toHaveBeenCalledTimes(1);

        await update({ kind: 'saving' });
        expect(status()).not.toBeNull();
        expect(screen.getTextContent()).toContain('workflows.page.saveStatus.saving');
        // While saving, Save is not repeatable.
        expect(screen.findByTestId('workflow-editor-save')).toBeNull();

        await update({ kind: 'saved', savedAtMs: now - 10_000 });
        expect(screen.getTextContent()).toContain('workflows.page.saveStatus.savedJustNow');
        // No raw revision ("h1 · b2") is ever the receipt.
        expect(screen.getTextContent()).not.toMatch(/h\d+ · b\d+/);

        await update({ kind: 'saved', savedAtMs: now - 3 * 60_000 });
        expect(screen.getTextContent()).toContain('workflows.page.saveStatus.savedAge');
    });

    it('reads Not saved yet for a pristine draft, with no Save and no validation text', async () => {
        const { WorkflowSaveStatus } = await import('./WorkflowSaveStatus');
        const screen = await renderScreen(React.createElement(WorkflowSaveStatus, {
            state: { kind: 'notSaved' },
            localDraft: draft,
            onSave: vi.fn(),
            onSaveAsCopy: vi.fn(),
            testIDPrefix: 'workflow-editor',
        }));
        expect(screen.getTextContent()).toBe('workflows.page.saveStatus.notSaved');
        expect(screen.findByTestId('workflow-editor-save')).toBeNull();
    });

    it('keeps edits after a failed save and offers Try again through the same Save', async () => {
        const { WorkflowSaveStatus } = await import('./WorkflowSaveStatus');
        const onSave = vi.fn();
        const screen = await renderScreen(React.createElement(WorkflowSaveStatus, {
            state: { kind: 'failed', reason: 'The server did not answer.' },
            localDraft: draft,
            onSave,
            onSaveAsCopy: vi.fn(),
            testIDPrefix: 'workflow-editor',
        }));
        expect(screen.getTextContent()).toContain('workflows.page.saveStatus.failed');
        await screen.pressByTestIdAsync('workflow-editor-save-retry');
        expect(onSave).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['two answers', { choices: [{ id: 'trigger-use', label: 'Use it' }, { id: 'trigger-keep', label: 'Keep as is' }] }],
        ['another try', {}],
    ] as const)('says only what was not done once the Workflow itself was saved, then offers %s', async (_way, { choices }: { choices?: readonly { id: string; label: string }[] }) => {
        const { WorkflowSaveStatus } = await import('./WorkflowSaveStatus');
        const reason = 'Workflow saved · The trigger now runs something else';
        const onSave = vi.fn();
        const answers = choices?.map(choice => ({ ...choice, onPress: vi.fn() }));
        const screen = await renderScreen(React.createElement(WorkflowSaveStatus, { localDraft: draft, onSave, onSaveAsCopy: vi.fn(),
            testIDPrefix: 'workflow-editor', state: { kind: 'failed', workflowSaved: true, reason, ...(answers === undefined ? {} : { choices: answers }) } }));
        const text = screen.getTextContent();
        // "Could not save" beside "Workflow saved" can't both be true.
        expect(text).not.toContain('workflows.page.saveStatus.failed');
        expect(text.split(reason)).toHaveLength(2);
        for (const answer of answers ?? [{ id: 'save-retry', label: 'workflows.retry', onPress: onSave }]) {
            expect(text.indexOf(answer.label)).toBeGreaterThan(text.indexOf(reason));
            await screen.pressByTestIdAsync(`workflow-editor-${answer.id}`);
            expect(answer.onPress).toHaveBeenCalledTimes(1);
        }
        expect(screen.findByTestId('workflow-editor-save-retry') === null).toBe(answers !== undefined);
        await screen.unmount();
    });

    it('keeps a one-line band to its line when the host says the reason elsewhere', async () => {
        const { WorkflowSaveStatus } = await import('./WorkflowSaveStatus');
        const reason = 'Workflow saved · Triggers not updated: the computer must be online.';
        const screen = await renderScreen(React.createElement(WorkflowSaveStatus, { localDraft: draft, onSave: vi.fn(), onSaveAsCopy: vi.fn(),
            testIDPrefix: 'workflow-editor', hideReason: true, state: { kind: 'failed', reason } }));
        expect(screen.getTextContent()).toContain('workflows.page.saveStatus.failed');
        expect(screen.getTextContent()).not.toContain(reason);
        expect(screen.findByTestId('workflow-editor-save-retry')).not.toBeNull();
        await screen.unmount();
    });

    it('retains the local document in a conflict and offers comparison plus save-as-copy recovery', async () => {
        const { WorkflowSaveStatus } = await import('./WorkflowSaveStatus');
        const saveAsCopy = vi.fn();
        const currentDraft = { ...draft, draftId: 'current-draft', blocks: [{ ...draft.blocks[0], document: { ...draft.blocks[0].document, text: 'Review remote changes' } }] };
        const { ModalProvider } = await import('@/modal/ModalProvider');
        const screen = await renderScreen(<ModalProvider>{React.createElement(WorkflowSaveStatus, {
            state: { kind: 'conflict', conflict: { currentDraft, currentRevision: { headerVersion: 3, bodyVersion: 3 } } },
            localDraft: draft,
            onSave: vi.fn(),
            onSaveAsCopy: saveAsCopy,
            testIDPrefix: 'workflow-editor',
        })}</ModalProvider>);

        expect(screen.getTextContent()).toContain('workflows.save.conflictTitle');
        expect(screen.getTextContent()).toContain('workflows.save.conflictBody');
        await screen.pressByTestIdAsync('workflow-editor-compare');
        await screen.pressByTestIdAsync('workflow-editor-comparison-sheet-technical');
        expect(screen.getTextContent()).toContain('Review local changes');
        expect(screen.getTextContent()).toContain('Review remote changes');
        await screen.pressByTestIdAsync('workflow-editor-save-as-copy');
        expect(saveAsCopy).toHaveBeenCalledTimes(1);
    });

    it.each(['both facts', 'no author', 'no timestamp'] as const)('opens Compare with %s for the newer revision', async (facts) => {
        const { WorkflowSaveStatus } = await import('./WorkflowSaveStatus');
        const { ModalProvider } = await import('@/modal/ModalProvider');
        const now = Date.UTC(2026, 8, 30, 12);
        const savedAt = now - 20_000;
        const person = UserProfileSchema.parse({ id: 'compare-saver', name: 'Mara Novak', firstName: 'Mara', lastName: 'Novak',
            avatar: null, username: 'mara', bio: null, status: 'friend', publicKey: null });
        const home = await serveAccountHomes({
            homes: [{ key: 'compare', serverUrl: 'https://workflow-save-comparison.test', accountId: 'viewer' }],
            route: request => request.path === '/v1/user/profiles' ? Response.json({ users: [person] }) : undefined,
        });
        onTestFinished(home.dispose);
        const attribution = {
            ...(facts === 'no author' ? {} : { savedBy: { kind: 'person' as const, accountId: person.id } }),
            ...(facts === 'no timestamp' ? {} : { savedAt }),
        };
        const screen = await renderScreen(<ModalProvider><WorkflowSaveStatus
            state={{ kind: 'conflict', conflict: { ...attribution, currentDraft: { ...draft, name: 'Newer name' },
                currentRevision: { headerVersion: 2, bodyVersion: 1 } } }}
            localDraft={draft} onSaveAsCopy={() => {}} nowMs={now} testIDPrefix="compare-author" /></ModalProvider>);
        await screen.pressByTestIdAsync('compare-author-compare');
        // The shared relative-time phrase: a save seconds ago reads "just now", not the compact "now".
        expect(formatRelativeTime(savedAt, now)).toBe('time.justNow');
        const label = `workflows.page.saveStatus.compareSavedBy:${JSON.stringify({ name: 'Mara Novak', age: formatRelativeTime(savedAt, now) })}`;
        if (facts === 'both facts') {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(label));
        } else {
            expect(screen.getTextContent()).toContain('workflows.page.saveStatus.compareIntro');
            expect(screen.getTextContent()).not.toContain('workflows.page.saveStatus.compareSavedBy');
        }
        await screen.unmount();
    });

    it('says what differs in step names and words, with the exact documents only behind Technical details (R14 MUST 5)', async () => {
        const { WorkflowSaveStatus } = await import('./WorkflowSaveStatus');
        const step = (id: string, name: string, text: string) => ({ kind: 'step' as const, id, name,
            document: { text, references: [], attachments: [] }, input: [], result: { kind: 'text' as const } });
        const localDraft = { ...draft, blocks: [step('review', 'Check the diff', 'Look closely'), step('notify', 'Tell the team', 'Post it'),
            step('tag', 'Tag the release', 'Tag it')] };
        const currentDraft = { ...draft, draftId: 'current-draft', name: 'Review v2',
            blocks: [step('review', 'Check the diff', 'Skim it'), step('archive', 'Archive the branch', 'Archive'), step('tag', 'Tag the release', 'Tag it')] };
        const { ModalProvider } = await import('@/modal/ModalProvider');
        const screen = await renderScreen(<ModalProvider><WorkflowSaveStatus
            state={{ kind: 'conflict', conflict: { currentDraft, currentRevision: { headerVersion: 7, bodyVersion: 9 } } }}
            localDraft={localDraft} onSaveAsCopy={() => {}} testIDPrefix="diff" /></ModalProvider>);
        await screen.pressByTestIdAsync('diff-compare');
        const text = screen.getTextContent();
        // The differing parts, named as the editor names them, each with what differs about it.
        for (const expected of ['workflows.page.saveStatus.compareName', 'Review v2', 'Check the diff', 'Look closely', 'Skim it',
            'Tell the team', 'workflows.page.saveStatus.compareOnlyYours', 'Archive the branch', 'workflows.page.saveStatus.compareOnlyNewer']) {
            expect(text).toContain(expected);
        }
        // An unchanged step is not listed; no raw definition or revision at rest.
        expect(text).not.toContain('Tag the release');
        expect(text).not.toContain('"kind"');
        expect(text).not.toContain('h7');
        // The exact documents and revision stay one press away.
        await screen.pressByTestIdAsync('diff-comparison-sheet-technical');
        expect(screen.getTextContent()).toContain('"kind"');
        expect(screen.getTextContent()).toContain('h7 · b9');
    });

    it('shows both descriptions when the saved description is the only difference', async () => {
        const { WorkflowSaveStatus } = await import('./WorkflowSaveStatus');
        const { ModalProvider } = await import('@/modal/ModalProvider');
        const localDescription = 'Review all changes';
        const currentDescription = 'Review published changes';
        const screen = await renderScreen(<ModalProvider><WorkflowSaveStatus
            state={{ kind: 'conflict', conflict: { currentDraft: draft, currentDescription,
                currentRevision: { headerVersion: 2, bodyVersion: 1 } } }}
            localDraft={draft} localDescription={localDescription} onSaveAsCopy={() => {}} testIDPrefix="description" /></ModalProvider>);
        await screen.pressByTestIdAsync('description-compare');
        const text = screen.getTextContent();
        expect(text).toContain('workflows.page.descriptionLabel');
        expect(text).toContain(localDescription);
        expect(text).toContain(currentDescription);
        expect(text).not.toContain('workflows.page.saveStatus.compareSame');
        await screen.pressByTestIdAsync('description-comparison-sheet-technical');
        expect(screen.getTextContent()).toContain(`"description": "${localDescription}"`);
        expect(screen.getTextContent()).toContain(`"description": "${currentDescription}"`);
    });

    it('names a renamed lane and shows yours against saved (R15 SHOULD 3)', async () => {
        const { WorkflowSaveStatus } = await import('./WorkflowSaveStatus');
        const step = (id: string) => ({ kind: 'step' as const, id, name: id,
            document: { text: id, references: [], attachments: [] }, input: [], result: { kind: 'text' as const } });
        const group = (laneName?: string) => ({ kind: 'parallel' as const, id: 'group', failurePolicy: 'fail_stop' as const,
            branches: [{ id: 'lane-1', ...(laneName ? { name: laneName } : {}), blocks: [step('draft')] },
                { id: 'lane-2', blocks: [step('wait')] }] });
        const longName = 'R18 Alpha renamed locally to describe both the original review and its follow-up';
        const localDraft = { ...draft, blocks: [group(longName)] };
        const currentDraft = { ...draft, draftId: 'current-draft', blocks: [group()] };
        const { ModalProvider } = await import('@/modal/ModalProvider');
        const screen = await renderScreen(<ModalProvider><WorkflowSaveStatus
            state={{ kind: 'conflict', conflict: { currentDraft, currentRevision: { headerVersion: 2, bodyVersion: 3 } } }}
            localDraft={localDraft} onSaveAsCopy={() => {}} testIDPrefix="lane" /></ModalProvider>);
        await screen.pressByTestIdAsync('lane-compare');
        const text = screen.getTextContent();
        expect(text).toContain(`workflows.page.saveStatus.compareFieldOf:${JSON.stringify({ part: 'workflows.editor.addParallel',
            field: 'workflows.page.saveStatus.compareLaneName:{"position":1}' })}`);
        expect(text).toContain(`workflows.page.saveStatus.compareYours:${JSON.stringify({ value: longName })}`);
        expect(text).toContain(`workflows.page.saveStatus.compareSaved:${JSON.stringify({ value: 'workflows.page.inspector.lane:{"position":1}' })}`);
        // The values say the difference, so the bare "Different" does not repeat it.
        expect(text).not.toContain('workflows.page.saveStatus.compareChanged');
        // Both values can wrap in the body of Compare.
        for (const side of ['yours', 'saved']) {
            const values = screen.findAllByTestId(`lane-comparison-sheet-block:group-${side}`);
            expect(values.length).toBeGreaterThan(0);
            expect(values.every(node => node.props.numberOfLines !== 1)).toBe(true);
        }
        await screen.unmount();
    });

    it('omits Compare when the current Artifact cannot be read while keeping save-as-copy available', async () => {
        const { WorkflowSaveStatus } = await import('./WorkflowSaveStatus');
        const screen = await renderScreen(React.createElement(WorkflowSaveStatus, {
            state: { kind: 'conflict', conflict: { currentDraft: null, currentRevision: null } },
            localDraft: draft,
            onSave: vi.fn(),
            onSaveAsCopy: vi.fn(),
            testIDPrefix: 'workflow-editor',
        }));

        expect(screen.findByTestId('workflow-editor-compare')).toBeNull();
        expect(screen.findByTestId('workflow-editor-save-as-copy')).not.toBeNull();
    });
});
