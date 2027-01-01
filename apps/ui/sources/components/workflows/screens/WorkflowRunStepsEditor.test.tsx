import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';

import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createWorkflowRunStepsFixture } from '@/dev/testkit/fixtures/workflowRunStepsFixture';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { MultiTextInput } from '@/components/ui/forms/MultiTextInput';
import { AgentInputChipPickerPopover } from '@/components/sessions/agentInput/components/AgentInputChipPickerPopover';
import { workflowRunRowFromSummary } from '@/sync/store/domains/workflowRuns';
import { getStorage } from '@/sync/domains/state/storageStore';
import { localSettingsDefaults } from '@/sync/domains/settings/localSettings';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

import { WorkflowRunStepsEditor } from './WorkflowRunStepsEditor';

const boundary = vi.hoisted(() => ({
    window: { width: 1440, height: 900 },
    execute: vi.fn<(actionId: string, input: Record<string, unknown>) => Promise<unknown>>(),
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ useWindowDimensions: () => boundary.window });
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({ splitStreamingRevealTextParts: () => [] }));
// The Account server answers behind the Action front door; everything in front of it is real.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
    createFrontDoorActionExecute: () => async (actionId: string, input: Record<string, unknown>) => ({ ok: true, result: await boundary.execute(actionId, input) }),
}));

const RUN = 'run-release-notes';
const P = 'workflow-run-steps-editor';
const retry = { maxAttempts: 2, allowSideEffects: true };
const definition = (tries = 2, check = 'Check every link') => WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, blocks: [
    { kind: 'step', id: 'collect', name: 'Collect changes', document: { text: 'List what changed since the last release' }, retry },
    { kind: 'step', id: 'write', name: 'Write notes', document: { text: 'Write the release notes' }, retry: { ...retry, maxAttempts: tries } },
    { kind: 'step', id: 'check', name: 'Check links', document: { text: check }, retry },
    { kind: 'wait', id: 'approve', name: 'Look it over', document: { text: 'Ready to publish?' } },
    { kind: 'action', id: 'tell', actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Release ready' } } },
] });
type Answer = Readonly<{ kind: string; revision?: number }>;
/** Somebody or the Run itself moved on: the Run's row announces its next revision. */
const moveOn = (revision: number) => act(async () => {
    getStorage().getState().upsertWorkflowRuns([workflowRunRowFromSummary(createWorkflowRunSummaryFixture({ id: RUN, revision, state: 'running' }))], { serverId: 'home-1', accountId: 'account-1' });
});
type Opened = Pick<Parameters<typeof createWorkflowRunStepsFixture>[0], 'revision' | 'definition' | 'history' | 'unavailable' | 'ownerAccountId' | 'held'>;

function serve(state: { run: Opened; answer?: (input: Record<string, unknown>) => Answer }) {
    boundary.execute.mockImplementation(async (actionId, input) => {
        if (actionId === 'workflow.run.update') return state.answer!(input);
        if (actionId !== 'workflow.run.get') throw new Error(`Unexpected ${actionId}`);
        return createWorkflowRunStepsFixture({ runId: RUN, title: 'Release notes', ...state.run,
            remaining: { collect: 0, write: 3, check: null, tell: 1 } });
    });
}

async function open() {
    const lifetime = { scope: { serverId: 'home-1', accountId: 'account-1' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const screen = await renderScreen(<AppPaneProvider><WorkflowRunStepsEditor runId={RUN} lifetime={lifetime} onBackToRun={vi.fn()} /></AppPaneProvider>);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Write notes'));
    return screen;
}
type Screen = Awaited<ReturnType<typeof open>>;
const reach = (screen: Screen, blockId: string) => screen.findByTestId(`${P}-${blockId}-reach`)?.props.children ?? null;
async function tryOnceMore(screen: Screen, blockId = 'write') {
    await screen.pressByTestIdAsync(`${P}-step-${blockId}-label`);
    await screen.pressByTestIdAsync(`${P}-step-${blockId}-customize`);
    await screen.pressByTestIdAsync(`${P}-inspector-retry.increment`);
}
const save = (screen: Screen) => screen.pressByTestIdAsync(`${P}-save`);
const sent = () => boundary.execute.mock.calls.filter(([actionId]) => actionId === 'workflow.run.update').map(([, input]) => input);
const triesOf = (input: Record<string, unknown>, blockId = 'write') => (input.definition as ReturnType<typeof definition>).blocks
    .flatMap(block => block.kind === 'step' && block.id === blockId ? [block.retry?.maxAttempts] : [])[0];

beforeEach(() => {
    boundary.execute.mockReset();
    boundary.window = { width: 1440, height: 900 };
    getStorage().setState({ settings: settingsDefaults, localSettings: localSettingsDefaults, workflowRunsById: {}, workflowRunDetailsById: {} });
});
afterEach(async () => { await standardCleanup(); });

describe('WorkflowRunStepsEditor', () => {
    it('says at each step what a change still reaches, and changes nothing about a begun step', async () => {
        serve({ run: { revision: 4, definition: definition() } });
        const screen = await open();
        expect(reach(screen, 'collect')).toBe(t('workflows.run.stepsEdit.tooLate'));
        expect(reach(screen, 'write')).toBe(t('workflows.run.stepsEdit.reaches', { count: 3 }));
        // No count is known here, so none is claimed.
        expect(reach(screen, 'check')).toBeNull();
        expect(reach(screen, 'approve')).toBe(t('workflows.run.stepsEdit.fixed'));
        expect(screen.findByTestId(`${P}-add-root`)).toBeNull();
        expect(screen.findByTestId(`${P}-save`)).toBeNull();
        await screen.pressByTestIdAsync(`${P}-step-collect-customize`);
        expect(screen.findByTestId(`${P}-inspector-retry.increment`)).toBeNull();
        expect(screen.findByTestId(`${P}-inspector-timeout`)).toBeNull();
    });

    it('says on a phone too who changed a step and what a change still reaches, and lets the step be changed', async () => {
        boundary.window = { width: 390, height: 844 };
        serve({ run: { revision: 4, definition: definition(),
            history: [{ revision: 4, blockIds: ['write'], attribution: { editorAccountId: 'account-1', editedAtMs: 1_790_000_000_000 } }] } });
        const screen = await open();
        expect(reach(screen, 'write')).toBe(t('workflows.run.stepsEdit.reaches', { count: 3 }));
        expect(screen.findByTestId(`${P}-write-edited`)).not.toBeNull();
        // A phone's step opens on what it is told; how often it tries stands on its Settings tab, as in every Workflow.
        await screen.pressByTestIdAsync(`${P}-step-write-open`);
        await screen.pressByTestIdAsync(`${P}-step-io-tabs:settings`);
        await screen.pressByTestIdAsync(`${P}-inspector-retry.increment`);
        expect(screen.findByTestId(`${P}-save`)).not.toBeNull();
    });

    it('never says that a running Run has no Machine', async () => {
        serve({ run: { revision: 4, definition: definition() } });
        const screen = await open();
        expect(screen.getTextContent()).toContain(t('workflows.editor.targetOtherMachine'));
        expect(screen.getTextContent()).not.toContain(t('workflows.page.sections.howWhereNoMachineSession', { agent: null }));
    });

    it('sends the changed steps with the revision they were opened from, and says from when they count', async () => {
        const state = { run: { revision: 4, definition: definition() } as Opened, answer: (input: Record<string, unknown>): Answer => {
            state.run = { revision: 5, definition: input.definition as Opened['definition'],
                history: [{ revision: 5, blockIds: ['write'], attribution: { editorAccountId: 'account-1', editedAtMs: 1_790_000_000_000 } }] };
            return { kind: 'accepted', revision: 5 };
        } };
        serve(state);
        const screen = await open();
        await tryOnceMore(screen);
        await save(screen);
        expect(sent()).toHaveLength(1);
        expect(sent()[0]).toMatchObject({ runId: RUN, expectedRevision: 4 });
        expect(triesOf(sent()[0]!)).toBe(3);
        expect(screen.findByTestId(`${P}-accepted`)).not.toBeNull();
        // The Run page reads the same opened Run.
        await vi.waitFor(() => expect(Object.values(getStorage().getState().workflowRunDetailsById)[0]?.definitionRevisionHistory?.[0]?.blockIds).toEqual(['write']));
        expect(screen.findByTestId(`${P}-save`)).toBeNull();
    });

    it('shows a newer version somebody else saved and puts the person\'s own change on the same step', async () => {
        const state = { run: { revision: 4, definition: definition() } as Opened, answer: (input: Record<string, unknown>): Answer => {
            if (input.expectedRevision === 4) {
                state.run = { revision: 5, definition: definition(2, 'Check every link and picture'),
                    history: [{ revision: 5, blockIds: ['check'], attribution: { editorAccountId: 'account-1', editedAtMs: 1_790_000_000_000 } }] };
                return { kind: 'stale_revision', revision: 5 };
            }
            return { kind: 'accepted', revision: 6 };
        } };
        serve(state);
        const screen = await open();
        await tryOnceMore(screen, 'check');
        await save(screen);
        await vi.waitFor(() => expect(screen.findByTestId(`${P}-keep-mine`)).not.toBeNull());
        expect(screen.findByTestId(`${P}-compare`)).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('workflows.run.stepsEdit.changedByYou', { time: formatAsOfTime(1_790_000_000_000) }));
        await screen.pressByTestIdAsync(`${P}-keep-mine`);
        await save(screen);
        expect(sent()[1]).toMatchObject({ expectedRevision: 5 });
        expect(triesOf(sent()[1]!, 'check')).toBe(3);
        const check = (sent()[1]!.definition as Opened['definition']).blocks.find(block => block.id === 'check');
        expect(check).toMatchObject({ document: { text: 'Check every link and picture' } });
    });

    it('lets an Action that has not begun change how long it may take, and only that kind of thing', async () => {
        serve({ run: { revision: 4, definition: definition() } });
        const screen = await open();
        expect(reach(screen, 'tell')).toBe(t('workflows.run.stepsEdit.reaches', { count: 1 }));
        await screen.pressByTestIdAsync(`${P}-action-tell-options`);
        expect(screen.findByTestId(`${P}-inspector-timeout`)).not.toBeNull();
        expect(screen.findByTestId(`${P}-inspector-on-failure-stop`)).toBeNull();
    });

    it('offers somebody else exactly the choices the Run gives for a step, and none where it gives none', async () => {
        serve({ run: { revision: 4, definition: definition(), ownerAccountId: 'account-nora', held: { write: [{ roleId: 'reviewer' }], check: [] } }, answer: () => ({ kind: 'accepted', revision: 5 }) });
        const screen = await open();
        await screen.pressByTestIdAsync(`${P}-step-check-label`);
        expect(screen.findByTestId(`${P}-step-check-engine-held.trigger`)).toBeNull();
        await screen.pressByTestIdAsync(`${P}-step-write-label`);
        await screen.pressByTestIdAsync(`${P}-step-write-engine-held.trigger`);
        await vi.waitFor(() => expect(screen.findByTestId(`${P}-step-write-engine-held:0`)).not.toBeNull());
        expect(screen.findByTestId(`${P}-step-write-engine-held:1`)).toBeNull();
        await screen.pressByTestIdAsync(`${P}-step-write-engine-held:0`);
        // The menu closes first and hands over its choice a frame later.
        await vi.waitFor(() => expect(screen.findByTestId(`${P}-save`)).not.toBeNull());
        await save(screen);
        expect((sent()[0]!.definition as ReturnType<typeof definition>).blocks[1]).toMatchObject({ execution: { roleId: 'reviewer' } });
    });

    it('puts only my own setting on a step somebody else changed, and forgets the conflict once mine is undone', async () => {
        const told = (text: string) => { const value = definition(); return { ...value, blocks: value.blocks.map(block =>
            block.kind === 'step' && block.id === 'write' ? { ...block, document: { ...block.document, text } } : block) }; };
        const state = { run: { revision: 4, definition: definition() } as Opened, answer: (input: Record<string, unknown>): Answer => {
            if (input.expectedRevision === 5) return { kind: 'accepted', revision: 6 };
            state.run = { revision: 5, definition: told('Write the release notes for Nora') };
            return { kind: 'stale_revision', revision: 5 };
        } };
        serve(state);
        const screen = await open();
        await tryOnceMore(screen);
        await save(screen);
        await vi.waitFor(() => expect(screen.findByTestId(`${P}-keep-mine`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${P}-inspector-retry.decrement`);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Write the release notes for Nora'));
        await screen.pressByTestIdAsync(`${P}-inspector-retry.increment`);
        expect(screen.findByTestId(`${P}-keep-mine`)).toBeNull();
        await save(screen);
        expect(sent()[1]).toMatchObject({ expectedRevision: 5 });
        expect(triesOf(sent()[1]!)).toBe(3);
        expect((sent()[1]!.definition as ReturnType<typeof definition>).blocks[1]).toMatchObject({ document: { text: 'Write the release notes for Nora' } });
    });

    it('keeps what was written when the Run ends and its next read fails', async () => {
        const state = { run: { revision: 4, definition: definition() } as Opened };
        serve(state);
        const screen = await open();
        const words = 'Mention the API change in the release notes';
        await screen.pressByTestIdAsync(`${P}-step-write-label`);
        const prompt = () => screen.findByTestId(`${P}-step-write-prompt`)!;
        const preview = prompt().findAllByProps({ testID: 'agent-input-document-preview-field' })
            .find(node => typeof node.props.onPress === 'function');
        if (preview !== undefined) await act(async () => preview.props.onPress());
        await act(async () => prompt().findByType(MultiTextInput).props.onChangeText(words));
        await vi.waitFor(() => expect(screen.findByTestId(`${P}-save`)).not.toBeNull());
        state.run = { ...state.run, revision: 5, unavailable: 'ineligible_state' };
        await moveOn(5);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('workflows.run.stepsEdit.ended')));
        const reads = boundary.execute.mock.calls.length;
        boundary.execute.mockRejectedValue(new Error('offline'));
        await moveOn(6);
        await vi.waitFor(() => expect(boundary.execute.mock.calls.length).toBeGreaterThan(reads));
        await act(async () => { await Promise.resolve(); });
        expect(screen.findByTestId(`${P}-state`)).toBeNull();
        const editor = prompt().findAllByType(MultiTextInput)[0];
        expect(editor?.props.value ?? screen.getTextContent()).toContain(words);
        expect(screen.getTextContent()).toContain(t('workflows.run.stepsEdit.ended'));
    });

    it('offers the person who started the Run no Agent from an input', async () => {
        const inputs = [{ name: 'who', valueType: 'string', required: true, optionsSourceId: 'execution.backends.enabled' }];
        serve({ run: { revision: 4, ownerAccountId: 'account-1', definition: WorkflowDefinitionV1Schema.parse({ ...definition(), inputs }) } });
        const screen = await open();
        await screen.pressByTestIdAsync(`${P}-step-write-label`);
        await screen.pressByTestIdAsync(`${P}-step-write-engine-agentTarget`);
        const picker = await vi.waitFor(() => {
            const open = screen.findAllByType(AgentInputChipPickerPopover).find(node => node.props.open);
            if (!open) throw new Error('Expected the Agent picker');
            return open;
        });
        const options: readonly { id: string }[] = picker.props.options;
        expect(options.length).toBeGreaterThan(0);
        expect(options.map(option => option.id)).not.toContain('workflow-engine-input:who');
    });

    it('says at the step that its change needs a new start, and keeps the change', async () => {
        serve({ run: { revision: 4, definition: definition() }, answer: () => ({ kind: 'needs_new_start' }) });
        const screen = await open();
        await tryOnceMore(screen);
        await save(screen);
        expect(reach(screen, 'write')).toBe(t('workflows.run.stepsEdit.needsNewStart'));
        expect(screen.findByTestId(`${P}-needs-new-start`)).not.toBeNull();
        expect(screen.findByTestId(`${P}-save`)).not.toBeNull();
    });

    it('keeps a change the computer could not take yet, and asks for the same change again', async () => {
        serve({ run: { revision: 4, definition: definition() }, answer: () => ({ kind: 'coordinator_unavailable' }) });
        const screen = await open();
        await tryOnceMore(screen);
        await save(screen);
        expect(screen.getTextContent()).toContain(t('workflows.run.stepsEdit.computerAway'));
        await screen.pressByTestIdAsync(`${P}-save-retry`);
        expect(sent()).toHaveLength(2);
        expect(sent()[1]!.requestId).toBe(sent()[0]!.requestId);
    });

    it('tells somebody who may only look why there is nothing to change', async () => {
        serve({ run: { revision: 4, definition: definition(), unavailable: 'run_access_denied' } });
        const lifetime = { scope: { serverId: 'home-1', accountId: 'account-1' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
        const screen = await renderScreen(<AppPaneProvider><WorkflowRunStepsEditor runId={RUN} lifetime={lifetime} onBackToRun={vi.fn()} /></AppPaneProvider>);
        await act(async () => { await Promise.resolve(); });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('workflows.run.stepsEdit.notAllowed')));
        expect(screen.findByTestId(`${P}-save`)).toBeNull();
        expect(screen.findByType(SurfaceStateCard).props.kind).toBe('denied');
    });

    it('shows how the Run ended where its steps can no longer change', async () => {
        serve({ run: { revision: 4, definition: definition(), unavailable: 'ineligible_state' } });
        const lifetime = { scope: { serverId: 'home-1', accountId: 'account-1' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
        const screen = await renderScreen(<AppPaneProvider><WorkflowRunStepsEditor runId={RUN} lifetime={lifetime} onBackToRun={vi.fn()} /></AppPaneProvider>);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('workflows.run.stepsEdit.ended')));
        expect(screen.findByType(SurfaceStateCard).props).toMatchObject({ kind: 'empty', iconName: 'check-circle' });
    });

    it('keeps how and where the Run works folded, and reads it as names and values that nobody can press', async () => {
        serve({ run: { revision: 4, definition: definition() } });
        const screen = await open();
        expect(screen.findByTestId(`${P}-how-where-each-step`)).toBeNull();
        await screen.pressByTestIdAsync(`${P}-how-where-toggle`);
        await screen.pressByTestIdAsync(`${P}-more-settings-toggle`);
        const card = screen.findHostByTestId(`${P}-how-where`)!;
        expect(screen.getTextContent()).toContain(t('workflows.page.sections.agentTitle'));
        // The folds and the list of Roles open; no value does.
        const pressable = new Set(card.findAll(node => typeof node.props.onPress === 'function' && typeof node.props.testID === 'string').map(node => node.props.testID as string));
        expect([...pressable].filter(id => !/-(toggle|caret)$/.test(id) && id !== `${P}-more-settings-roles`)).toEqual([]);
        expect(card.findAll(node => typeof node.props.onChangeText === 'function')).toEqual([]);
        // The Run was started without inputs, so nothing is asked for.
        expect(screen.findByTestId(`${P}-how-where-asks`)).toBeNull();
    });

    it('reads a step\'s closed settings as names and values, on a phone too, beside the limits that can still change', async () => {
        boundary.window = { width: 390, height: 844 };
        serve({ run: { revision: 4, definition: definition() } });
        const screen = await open();
        await screen.pressByTestIdAsync(`${P}-step-write-open`);
        await screen.pressByTestIdAsync(`${P}-step-io-tabs:settings`);
        const settings = screen.findHostByTestId(`${P}-inspector-control`)!;
        // Nobody set the tools, so the field says that; it never shows the sample of an empty input.
        expect(screen.findHostByTestId(`${P}-inspector-control-allowedTools`)?.props.children).toContain(t('workflows.page.blocks.notSet'));
        expect(screen.getTextContent(settings)).toContain(t('workflows.page.sections.agentTitle'));
        expect(settings.findAll(node => typeof node.props.onPress === 'function' || typeof node.props.onChangeText === 'function')
            .map(node => node.props.testID)).toEqual([]);
        expect(screen.findByTestId(`${P}-inspector-retry.increment`)).not.toBeNull();
    });

    it('says what is not chosen for the Run instead of repeating the field\'s name, and what the Run reports without a menu', async () => {
        serve({ run: { revision: 4, definition: { ...definition(), defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } } } });
        const screen = await open();
        await screen.pressByTestIdAsync(`${P}-how-where-toggle`);
        await screen.pressByTestIdAsync(`${P}-more-settings-toggle`);
        expect(screen.findHostByTestId(`${P}-more-settings-session-capabilitySelection-mcp-select`)?.props.children).toBe(t('workflows.page.blocks.notSet'));
        const reports = screen.findHostByTestId(`${P}-result-final-output-editor`)!;
        expect(screen.getTextContent(reports)).toBe(t('workflows.finalOutput.none'));
        expect(reports.findAll(node => typeof node.props.onPress === 'function')).toEqual([]);
    });

    it('says where a step\'s output is, and offers no test that would start work beside the Run', async () => {
        serve({ run: { revision: 4, definition: definition() } });
        const screen = await open();
        await screen.pressByTestIdAsync(`${P}-step-collect-customize`);
        expect(screen.findByTestId(`${P}-step-io-output-empty`)?.props.children).toBe(t('workflows.run.stepsEdit.outputOnRunPage'));
        expect(screen.findByTestId(`${P}-step-io-test-step`)).toBeNull();
    });
});
