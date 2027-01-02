import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkflowInvocationListResultV1Schema, WorkflowRunGetResultV1Schema, type WorkflowRunUpdateRequestV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowProgressEnvelopeV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WorkflowDefinitionV1Schema, type WorkflowBlock, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

const boundary = vi.hoisted(() => ({
    execute: vi.fn<(actionId: string, input: Record<string, unknown>) => Promise<unknown>>(),
}));

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    useWindowDimensions: () => ({ width: 1440, height: 900 }),
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({ splitStreamingRevealTextParts: () => [] }));
// The Account server answers behind the Action front door; everything in front of it is real.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
    createFrontDoorActionExecute: () => async (actionId: string, input: Record<string, unknown>) =>
        ({ ok: true, result: await boundary.execute(actionId, input) }),
}));

const RUN = 'run-release-notes';
const P = 'workflow-run-steps-editor';
const definition: WorkflowDefinitionV1 = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, blocks: [
    { kind: 'wait', id: 'approve', name: 'Look it over', document: { text: 'Ready to write?' } },
    { kind: 'step', id: 'write', name: 'Write notes', document: { text: 'Write the release notes' }, retry: { maxAttempts: 2, allowSideEffects: true } },
    { kind: 'step', id: 'tell', name: 'Tell the team', document: { text: 'Tell the team' } },
] });
const triesOf = (update: Pick<WorkflowRunUpdateRequestV1, 'definition'> | null | undefined) => update?.definition.blocks
    .flatMap(block => block.kind === 'step' ? [block.retry?.maxAttempts] : [])[0];

type Run = { state: 'waiting_for_review' | 'running' | 'succeeded'; revision: number; definition: WorkflowDefinitionV1 };
let run: Run;

/** The App started from nothing but what this device kept. */
async function startApp(accountId = 'account-1') {
    const before = await import('@/sync/domains/state/persistenceStorage');
    const kept = before.getPersistenceStorage();
    const device = Object.fromEntries(kept.getAllKeys().flatMap(key => { const value = kept.getString(key); return value === undefined ? [] : [[key, value]]; }));
    vi.resetModules();
    const { getPersistenceStorage } = await import('@/sync/domains/state/persistenceStorage');
    for (const [key, value] of Object.entries(device)) getPersistenceStorage().set(key, value);
    const { renderScreen } = await import('@/dev/testkit/render/renderScreen');
    const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
    const { WorkflowRunStepsEditor } = await import('./WorkflowRunStepsEditor');
    const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
    const held = await import('@/components/experiments/experimentHeldChanges');
    const { createWorkflowRunStepsFixture } = await import('@/dev/testkit/fixtures/workflowRunStepsFixture');
    const { createWorkflowInvocationIndexFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
    const { WORKFLOW_DEVICE_DRAFT_PREFIX } = await import('./useWorkflowDeviceDraft');
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const { t } = await import('@/text');
    const scope = { serverId: 'home-1', accountId };
    boundary.execute.mockImplementation(async (actionId) => {
        if (actionId === 'workflow.run.update') return { kind: 'coordinator_unavailable' };
        if (actionId === 'workflow.run.invocations.list') {
            const index = createWorkflowInvocationIndexFixture({ id: 'question-1', runId: RUN, lifecycle: 'waiting_for_review' });
            const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', attempt: index.attempt,
                logicalInvocationRecordId: index.id, invocationPath: { blockId: 'approve', scope: [] }, blockKind: 'wait' });
            const asks = run.state === 'waiting_for_review';
            return WorkflowInvocationListResultV1Schema.parse({ invocations: asks ? [index] : [], parentRevision: 4, invocationDetails: asks ? [{ index, progress, parentRevision: 4 }] : [] });
        }
        if (actionId !== 'workflow.run.get') throw new Error(`Unexpected ${actionId}`);
        const opened = createWorkflowRunStepsFixture({ runId: RUN, title: 'Release notes', revision: run.revision, definition: run.definition, authored: definition,
            remaining: { approve: 0, write: 1, tell: 1 }, ...(run.state === 'succeeded' ? { unavailable: 'ineligible_state' as const } : {}) });
        return WorkflowRunGetResultV1Schema.parse({ ...opened, run: { ...opened.run, state: run.state } });
    });
    const open = async () => {
        const lifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
        const screen = await renderScreen(<AppPaneProvider><WorkflowRunStepsEditor runId={RUN} lifetime={lifetime} onBackToRun={vi.fn()} /></AppPaneProvider>);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(run.state === 'succeeded' ? t('workflows.run.stepsEdit.ended') : 'Write notes'));
        return screen;
    };
    type Screen = Awaited<ReturnType<typeof open>>;
    return {
        open,
        /** One more try, saved while the Run waits for its answer. */
        keep: async () => {
            const screen = await open();
            await screen.pressByTestIdAsync(`${P}-step-write-label`);
            await screen.pressByTestIdAsync(`${P}-step-write-customize`);
            await screen.pressByTestIdAsync(`${P}-inspector-retry.increment`);
            await screen.pressByTestIdAsync(`${P}-save`);
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('workflows.run.stepsEdit.keptForAnswer')));
            return screen;
        },
        /** The steps as the editor's own controls change them. */
        editSteps: (screen: Screen, blocks: (now: readonly WorkflowBlock[]) => readonly WorkflowBlock[]) => act(async () => {
            const { draftStore, onChange } = screen.findByType(WorkflowEditorBody).props as React.ComponentProps<typeof WorkflowEditorBody>;
            const draft = draftStore.get();
            onChange({ ...draft, blocks: [...blocks(draft.blocks)] });
        }),
        asksForPrivateValues: (screen: Screen) => screen.getTextContent().includes(t('workflows.save.deviceDraftPrivateValues')),
        saysKept: (screen: Screen) => screen.getTextContent().includes(t('workflows.run.stepsEdit.keptForAnswer')),
        movedFor: (count: number) => t('workflows.run.stepsEdit.movedFor', { count }),
        answer: (question = 'question-1') => held.readHeldRunUpdate({ runId: RUN, key: `${RUN}:${question}:0`, scope }),
        stored: () => getPersistenceStorage().getAllKeys().filter(key => key.startsWith(WORKFLOW_DEVICE_DRAFT_PREFIX)),
        runChanged: () => act(async () => publishHomeAccountChange('home-1', ['workflow-run:' + RUN])),
    };
}

beforeEach(() => { run = { state: 'waiting_for_review', revision: 4, definition }; });
afterEach(async () => {
    await (await import('@/dev/testkit/cleanup/standardCleanup')).standardCleanup();
    (await import('@/sync/domains/state/persistenceStorage')).clearPersistenceStorage();
});

describe('a change kept for the answer, after the App started again', () => {
    it('stands in the steps as before and goes in with the answer', async () => {
        const first = await startApp();
        await (await first.keep()).unmount();
        const again = await startApp();
        const screen = await again.open();
        expect(again.saysKept(screen)).toBe(true);
        expect(screen.findByTestId(`${P}-save`)).toBeNull();
        const update = await again.answer();
        expect(update).toMatchObject({ expectedRevision: 4 });
        expect(triesOf(update)).toBe(3);
        // It went with that answer, and no later one takes it along after another start.
        expect(await (await startApp()).answer('question-2')).toBeUndefined();
    });

    it('keeps a moved step in its new place', async () => {
        const first = await startApp();
        const before = await first.open();
        await before.pressByTestIdAsync(`${P}-step-write-actions`);
        await vi.waitFor(() => expect(before.findHostByTestId(`${P}-step-write-actions-moveDown`)).not.toBeNull());
        await before.pressByTestIdAsync(`${P}-step-write-actions-moveDown`);
        await vi.waitFor(() => expect(before.findByTestId(`${P}-save`)).not.toBeNull());
        await before.pressByTestIdAsync(`${P}-save`);
        await vi.waitFor(() => expect(first.saysKept(before)).toBe(true));
        await before.unmount();
        const again = await startApp();
        const screen = await again.open();
        expect(again.saysKept(screen)).toBe(true);
        expect(screen.getTextContent()).toContain(again.movedFor(1));
        expect((await again.answer())?.definition.blocks.map(({ id }) => id)).toEqual(['approve', 'tell', 'write']);
    });

    it('goes in with the answer also where nobody opened the steps again', async () => {
        await (await (await startApp()).keep()).unmount();
        expect(triesOf(await (await startApp()).answer())).toBe(3);
    });

    describe('with a new Action step whose inputs this device never keeps', () => {
        const branch = (...fields: string[]): WorkflowBlock => ({ kind: 'action', id: 'branch', actionId: 'happier.deploy.neon/actions/branches-create',
            input: Object.fromEntries(fields.map(field => [field, { kind: 'literal' as const, value: `own ${field}` }])) });
        const withBranch = (...fields: string[]) => (now: readonly WorkflowBlock[]) => [...now.filter(({ id }) => id !== 'branch'), branch(...fields)];
        const recover = async () => {
            const first = await startApp();
            const screen = await first.open();
            await first.editSteps(screen, withBranch('targetLinkId', 'note'));
            await screen.pressByTestIdAsync(`${P}-save`);
            await vi.waitFor(() => expect(first.saysKept(screen)).toBe(true));
            await screen.unmount();
            const again = await startApp();
            const reopened = await again.open();
            expect(again.asksForPrivateValues(reopened)).toBe(true);
            return { again, screen: reopened };
        };
        const save = async (screen: Awaited<ReturnType<typeof recover>>['screen']) => {
            const id = [`${P}-save`, `${P}-save-retry`].find(id => screen.findByTestId(id) !== null);
            expect(id).toBeDefined();
            await screen.pressByTestIdAsync(id!);
        };

        it('holds it again only once every input is back, also one the Action can do without', async () => {
            const { again, screen } = await recover();
            await again.editSteps(screen, withBranch('targetLinkId'));
            const asked = boundary.execute.mock.calls.length;
            await save(screen);
            expect(boundary.execute).toHaveBeenCalledTimes(asked);
            expect(again.asksForPrivateValues(screen)).toBe(true);
            expect(await again.answer()).toBeUndefined();

            await again.editSteps(screen, withBranch('targetLinkId', 'note'));
            await save(screen);
            await vi.waitFor(() => expect(again.saysKept(screen)).toBe(true));
            expect((await again.answer())?.definition.blocks.at(-1)).toMatchObject(branch('targetLinkId', 'note'));
        });

        it('takes the other changes once that step is removed again', async () => {
            const { again, screen } = await recover();
            await again.editSteps(screen, now => now.flatMap((block): WorkflowBlock[] => block.id === 'branch' ? []
                : [block.kind === 'step' ? { ...block, retry: { maxAttempts: 3, allowSideEffects: true } } : block]));
            await save(screen);
            await vi.waitFor(() => expect(again.saysKept(screen)).toBe(true));
            expect(triesOf(await again.answer())).toBe(3);
        });
    });

    it('is not there for another Account on this device', async () => {
        await (await (await startApp()).keep()).unmount();
        const other = await startApp('account-2');
        expect(other.saysKept(await other.open())).toBe(false);
        expect(await other.answer()).toBeUndefined();
        expect(triesOf(await (await startApp()).answer())).toBe(3);
    });

    it('is gone from this device once it is taken back', async () => {
        await (await (await startApp()).keep()).unmount();
        const again = await startApp();
        const screen = await again.open();
        await screen.pressByTestIdAsync(`${P}-step-write-label`);
        await screen.pressByTestIdAsync(`${P}-step-write-customize`);
        await screen.pressByTestIdAsync(`${P}-inspector-retry.decrement`);
        expect(again.saysKept(screen)).toBe(false);
        expect(again.stored()).toEqual([]);
    });

    it.each(['the Run has it', 'the Run ended'])('is gone from this device once %s', async (what) => {
        await (await (await startApp()).keep()).unmount();
        const answering = await startApp();
        const update = await answering.answer();
        run = what === 'the Run ended' ? { ...run, state: 'succeeded' } : { state: 'running', revision: 5, definition: update!.definition };
        const again = await startApp();
        expect(again.stored()).toHaveLength(1);
        const screen = await again.open();
        expect(again.saysKept(screen)).toBe(false);
        expect(again.stored()).toEqual([]);
    });

    it('is this person\'s to save where somebody else answered while the App was closed', async () => {
        await (await (await startApp()).keep()).unmount();
        run = { ...run, state: 'running' };
        const again = await startApp();
        const screen = await again.open();
        expect(again.saysKept(screen)).toBe(false);
        expect(screen.findByTestId(`${P}-save`)).not.toBeNull();
    });
});
