import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { createWorkflowAccountRunActionOwner } from '@happier-dev/protocol/actions';
import { WorkflowInvocationListResultV1Schema, WorkflowRunGetRequestV1Schema, WorkflowRunGetResultV1Schema, WorkflowRunUpdateRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { WorkflowRunRevisionRangeV1Schema, WorkflowRunRevisionRecordV1Schema, workflowActionApprovalIdV1, type WorkflowRunRevisionRecordV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import {
    sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
    sealWorkflowCheckpointStoredEnvelopeV1,
    sealWorkflowProgressStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1,
} from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { applyWorkflowInvocationFactV1, WorkflowProgressEnvelopeV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { walkWorkflowBlocks } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { WorkflowDefinitionV1Schema, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createWorkflowRunStepsFixture } from '@/dev/testkit/fixtures/workflowRunStepsFixture';
import { createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { MultiTextInput } from '@/components/ui/forms/MultiTextInput';
import { AgentInputChipPickerPopover } from '@/components/sessions/agentInput/components/AgentInputChipPickerPopover';
import { AgentInputSelectionListPopover } from '@/components/sessions/agentInput/components/AgentInputSelectionListPopover';
import { Text } from '@/components/ui/text/Text';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { getStorage } from '@/sync/domains/state/storageStore';
import { localSettingsDefaults } from '@/sync/domains/settings/localSettings';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

import { formatWorkflowTimeLimit } from '../editor/WorkflowNumberField';
import { formatWorkflowLoopSentence } from '../presentation/workflowContainerSentences';
import { readHeldRunUpdate } from '@/components/experiments/experimentHeldChanges';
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
    createFrontDoorActionExecute: () => async (actionId: string, input: Record<string, unknown>) => {
        const result = await boundary.execute(actionId, input);
        return Object(result).ok === false ? result : { ok: true, result };
    },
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
type Answer = Readonly<{ kind: string; revision?: number }> | Readonly<{ ok: false; errorCode: string; error: string; details: unknown }>;
const announceRunChange = () => act(async () => publishHomeAccountChange('home-1', ['workflow-run:' + RUN]));
type Opened = Pick<Parameters<typeof createWorkflowRunStepsFixture>[0], 'revision' | 'definition' | 'history' | 'unavailable' | 'ownerAccountId' | 'held' | 'authored' | 'omitted' | 'startedBy'>;

/** What a Run without a worker is at, and the steps of it that wait for somebody. */
type At = Readonly<{ state: 'waiting_for_review' | 'paused' | 'queued' | 'running'; asks?: readonly string[]; approval?: true }>;
const asking = (recordId: string, approval?: true) => {
    const id = approval ? workflowActionApprovalIdV1(recordId) : recordId;
    const index = createWorkflowInvocationIndexFixture({ id, runId: RUN, lifecycle: 'waiting_for_review', ...(approval ? { parentRecordId: recordId } : {}) });
    return { index, parentRevision: 4, progress: WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', attempt: index.attempt,
        logicalInvocationRecordId: id, invocationPath: { blockId: 'approve', scope: [] }, blockKind: 'wait' }) };
};
function serve(state: { run: Opened; at?: At; answer?: (input: Record<string, unknown>) => Answer; remaining?: Readonly<Record<string, number | null>> }) {
    boundary.execute.mockImplementation(async (actionId, input) => {
        if (actionId === 'workflow.run.update') return state.answer!(input);
        if (actionId === 'workflow.run.invocations.list') {
            const invocationDetails = (state.at?.asks ?? []).map(recordId => asking(recordId, state.at?.approval));
            return WorkflowInvocationListResultV1Schema.parse({ invocations: invocationDetails.map(({ index }) => index), parentRevision: 4, invocationDetails });
        }
        if (actionId !== 'workflow.run.get') throw new Error(`Unexpected ${actionId}`);
        const opened = createWorkflowRunStepsFixture({ runId: RUN, title: 'Release notes', ...state.run,
            remaining: state.remaining ?? { collect: 0, write: 3, check: null, approve: 1, tell: 1 } });
        return state.at === undefined ? opened : WorkflowRunGetResultV1Schema.parse({ ...opened, run: { ...opened.run, state: state.at.state } });
    });
}

async function open(runId = RUN) {
    const lifetime = { scope: { serverId: 'home-1', accountId: 'account-1' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const screen = await renderScreen(<AppPaneProvider><WorkflowRunStepsEditor runId={runId} lifetime={lifetime} onBackToRun={vi.fn()} /></AppPaneProvider>);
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
        expect(screen.findByTestId(`${P}-save`)).toBeNull();
        await screen.pressByTestIdAsync(`${P}-step-collect-customize`);
        expect(screen.findByTestId(`${P}-inspector-retry.increment`)).toBeNull();
        expect(screen.findByTestId(`${P}-inspector-timeout-switch`)).toBeNull();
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

    it('opens only the repetition limits given by the Run and reads the saved limits again', async () => {
        const runId = '37407750-df6d-44d1-82fb-87dc81fded72';
        const accountId = 'account-1';
        const machineId = 'machine-1';
        const step = (id: string, name: string) => ({ kind: 'step', id, name, document: { text: name } });
        const stopWhen = (blockId: string) => ({ kind: 'exists', value: { kind: 'result', producer: { blockId, scope: { kind: 'current' } }, path: [] } });
        const untimed = { kind: 'loop', id: 'untimed', name: 'Untimed', body: [step('untimed-step', 'Untimed work')], repetition: {
            kind: 'until', stopWhen: stopWhen('untimed-step'), maxIterations: 8,
        } };
        const authored = WorkflowDefinitionV1Schema.parse({
            version: 1,
            defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
            inputs: [
                { name: 'tries', valueType: 'number', required: true },
                { name: 'duration', valueType: 'number', required: true },
            ],
            blocks: [
                step('write', 'Write notes'),
                { kind: 'loop', id: 'timed', name: 'Timed', body: [step('timed-step', 'Timed work'), untimed], repetition: {
                    kind: 'until', stopWhen: stopWhen('timed-step'), maxIterations: { kind: 'input', name: 'tries' },
                    maxElapsedMs: { kind: 'input', name: 'duration' },
                } },
                { kind: 'loop', id: 'list', name: 'List', body: [step('list-step', 'List work')], repetition: {
                    kind: 'items', items: { kind: 'literal', value: ['first'] }, execution: 'sequential', failurePolicy: 'fail_stop',
                } },
                { kind: 'wait', id: 'look', name: 'Look it over', document: { text: 'Ready?' } },
                { kind: 'loop', id: 'count', name: 'Count', body: [step('count-step', 'Counted work')], repetition: {
                    kind: 'count', count: { kind: 'literal', value: 3 },
                } },
            ],
        });
        const accepted = await materializeWorkflowAcceptedSnapshotV1({
            definition: authored,
            admission: { kind: 'user' },
            effects: { resolveTargetAvailability: async () => true },
            context: {
                source: { kind: 'inline' }, metadata: { title: 'Open day' }, inputs: { tries: 9, duration: 60_000 }, machineId,
                executionTarget: { kind: 'detached_run' },
                workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
                origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } },
            },
        });
        if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));

        const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted.snapshot,
        }));
        const currentness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
        const records: WorkflowRunRevisionRecordV1[] = [];
        const rootRecordId = 'd87a7068-ced4-4614-a5ca-ccdec3660882';
        let writeIndex = createWorkflowInvocationIndexFixture({
            id: '90d50029-70fa-4a56-87cb-f5cf0969787c', runId, parentRecordId: rootRecordId, sequence: '1', lifecycle: 'pending',
        });
        let writeProgress = WorkflowProgressEnvelopeV1Schema.parse({
            kind: 'happier.workflow-progress.v1', logicalInvocationRecordId: writeIndex.id,
            invocationPath: { blockId: 'write', scope: [] }, blockKind: 'step', attempt: '0',
        });
        const owner = createWorkflowAccountRunActionOwner({
            resolveAccountId: async () => accountId,
            resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
            resolveRunReportPolicy: async () => ({ preset: 'important' }),
            definitions: { get: async () => { throw new Error('The Run owns its definition'); } },
            normalizeAbsolutePath: path => path.startsWith('/') ? path : null,
            randomBytes: () => { throw new Error('Plain Run'); },
            // Only the storage transport is substituted. Persist the Action's opaque revision and reopen it through Get.
            storage: { execute: async operation => {
                if (operation.operation === 'get') {
                    const revision = records.length;
                    const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(
                        sealWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain', binding: { v: 1, purpose: 'checkpoint', accountId, runId },
                            checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId,
                                nextSequence: '2', frontier: { nextBlockOrdinal: 0, paused: false }, definitionRevision: revision },
                        }),
                    );
                    return {
                        run: createWorkflowRunSummaryFixture({ id: runId, revision, origin: { kind: 'direct' } }),
                        managedCreationId: null, acceptedEnvelope, checkpointEnvelope, resultEnvelope: null,
                        keyCensus: { runId, ownerAccountId: accountId, visibleTeamId: null, encryptionMode: 'plain', access: 'owner',
                            ownerAccountCurrentness: currentness, dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [] },
                    };
                }
                if (operation.operation === 'invocations.current' && operation.parentRecordId === rootRecordId && operation.memberOrdinal === '0') {
                    const { id: recordId, sequence, parentRecordId, memberOrdinal, attempt } = writeIndex;
                    return { invocation: { index: writeIndex, parentRevision: records.length,
                        contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                            mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId, runId,
                                recordId, sequence, parentRecordId, memberOrdinal, attempt }, progress: writeProgress,
                        })),
                    } };
                }
                if (operation.operation === 'run-revisions.read') {
                    const range = WorkflowRunRevisionRangeV1Schema.safeParse(operation.selector);
                    if (range.success) return { revisionRecords: records.filter(({ revision }) =>
                        revision > range.data.afterRevision && revision <= range.data.throughRevision) };
                    const { recordId } = operation.selector as { recordId: string };
                    return { revisionRecord: records.find(record => record.id === recordId) ?? null };
                }
                if (operation.operation === 'run-revisions.submit') {
                    const record = WorkflowRunRevisionRecordV1Schema.parse(operation.revisionRecord);
                    records.push(record);
                    return { kind: 'accepted', revision: record.revision };
                }
                throw new Error(`Unexpected storage operation ${operation.operation}`);
            } },
        });
        const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default',
            serverId: 'home-1', runtimeAccountId: accountId, workflowRunUsageMode: 'summary_only',
        } as const;
        const read = async (input: Record<string, unknown>) => WorkflowRunGetResultV1Schema.parse(await owner.execute({
            actionId: 'workflow.run.get', input: WorkflowRunGetRequestV1Schema.parse(input), context,
        }));
        boundary.execute.mockImplementation(async (actionId, input) => {
            if (actionId === 'workflow.run.get') return read(input);
            if (actionId === 'workflow.run.update') return owner.execute({
                actionId, input: WorkflowRunUpdateRequestV1Schema.parse(input), context,
            });
            throw new Error(`Unexpected ${actionId}`);
        });
        const opened = await read({ runId, includeEditableSteps: true });
        if (opened.editor?.kind !== 'available') throw new Error(JSON.stringify(opened.editor));
        expect(opened.editor.steps).toEqual(expect.arrayContaining([
            expect.objectContaining({ blockId: 'timed', fields: ['maxIterations', 'maxElapsedMs'], loopLimits: { maxIterations: 9, maxElapsedMs: 60_000 } }),
            expect.objectContaining({ blockId: 'untimed', fields: ['maxIterations'], loopLimits: { maxIterations: 8 } }),
            // Nothing of a wait changes, yet it can be left out until it begins.
            { blockId: 'look', fields: [], remainingPieces: 1 },
        ]));
        expect(opened.editor.steps.some(({ blockId }) => blockId === 'list' || blockId === 'count')).toBe(false);

        const screen = await open(runId);
        const limit = (blockId: string, field: string) => screen.findByTestId(`${P}-inspector-loop-${blockId}-${field}`);
        const settings = (blockId: string) => screen.pressByTestIdAsync(`${P}-loop-${blockId}-summary`);
        await settings('timed');
        expect(limit('timed', 'max-iterations')?.props.value).toBe('9');
        expect(limit('timed', 'max-elapsed')?.props.value).toBe(formatWorkflowTimeLimit(60_000));
        // The header says the whole sentence; the settings name the rule, as the ordinary editor does.
        expect(screen.getTextContent().split(formatWorkflowLoopSentence(authored, authored.blocks[1] as Parameters<typeof formatWorkflowLoopSentence>[1])).length - 1).toBe(1);
        expect(screen.getTextContent()).toContain(t('workflows.condition.stopWhen'));
        await act(async () => limit('timed', 'max-elapsed')!.props.onChangeText('0'));
        expect(limit('timed', 'max-elapsed.error')).not.toBeNull();
        await save(screen);
        expect(sent()).toEqual([]);
        await act(async () => limit('timed', 'max-elapsed')!.props.onChangeText('2m'));
        await settings('untimed');
        expect(limit('untimed', 'max-iterations')?.props.value).toBe('8');
        expect(limit('untimed', 'max-elapsed')).toBeNull();
        await act(async () => limit('untimed', 'max-iterations')!.props.onChangeText('3'));
        expect(screen.findByTestId(`${P}-loop-list-summary`)?.props.onPress).toBeUndefined();
        expect(screen.findHostByTestId(`${P}-loop-count-summary`)).toBeNull();

        const interveningDefinition = { ...opened.editor.definition, blocks: opened.editor.definition.blocks.map(block =>
            block.kind === 'step' && block.id === 'write'
                ? { ...block, document: { ...block.document, text: 'Write the updated notes' } } : block) };
        expect(await owner.execute({
            actionId: 'workflow.run.update', context,
            input: { runId, expectedRevision: 0, requestId: '36a6795e-c1ec-4423-9c20-d145bb85ab81', definition: interveningDefinition },
        })).toMatchObject({ kind: 'accepted', revision: 1 });
        await save(screen);
        expect(sent()[0]).toMatchObject({ expectedRevision: 0 });
        await vi.waitFor(() => expect(screen.findByTestId(`${P}-keep-mine`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${P}-keep-mine`);
        await save(screen);
        const submitted = WorkflowRunUpdateRequestV1Schema.parse(sent()[1]);
        expect(submitted.expectedRevision).toBe(1);
        expect(submitted.definition.blocks).toEqual(interveningDefinition.blocks.map(block => {
            if (block.id !== 'timed' || block.kind !== 'loop' || block.repetition.kind !== 'until') return block;
            return { ...block, repetition: { ...block.repetition, maxElapsedMs: 120_000 },
                body: block.body.map(child => child.kind === 'loop' && child.repetition.kind === 'until'
                    ? { ...child, repetition: { ...child.repetition, maxIterations: 3 } } : child) };
        }));
        const saved = await read({ runId, includeEditableSteps: true });
        expect(saved.editor).toMatchObject({ kind: 'available', revision: 2, steps: expect.arrayContaining([
            expect.objectContaining({ blockId: 'timed', loopLimits: { maxIterations: 9, maxElapsedMs: 120_000 } }),
            expect.objectContaining({ blockId: 'untimed', loopLimits: { maxIterations: 3 } }),
        ]) });
        expect(screen.getTextContent()).toContain('Open day');
        await vi.waitFor(() => expect(screen.findByTestId(`${P}-timed-edited`)).not.toBeNull());
        expect(screen.findByTestId(`${P}-untimed-edited`)).not.toBeNull();
        expect(screen.findByTestId(`${P}-save`)).toBeNull();
        expect(reach(screen, 'write')).toBe(t('workflows.run.stepsEdit.reaches', { count: 1 }));

        // A leaf lifecycle publication need not change the Run summary revision.
        writeProgress = applyWorkflowInvocationFactV1(writeProgress, {}, {
            previousLifecycle: 'pending', lifecycle: 'running', observedAtMs: 1_790_000_000_000,
        });
        writeIndex = { ...writeIndex, lifecycle: 'running', contentRevision: '1' };
        const begun = await read({ runId, includeEditableSteps: true });
        expect(begun.run.revision).toBe(saved.run.revision);
        expect(begun.editor).toMatchObject({ kind: 'available', steps: expect.arrayContaining([
            expect.objectContaining({ blockId: 'write', remainingPieces: 0, fields: [] }),
        ]) });
        await act(async () => publishHomeAccountChange('home-1', ['workflow-run:other-run']));
        expect(reach(screen, 'write')).toBe(t('workflows.run.stepsEdit.reaches', { count: 1 }));
        await act(async () => publishHomeAccountChange('home-1', ['workflow-run:' + runId]));
        await vi.waitFor(() => expect(reach(screen, 'write')).toBe(t('workflows.run.stepsEdit.tooLate')));
    });

    it('refuses to save an unreadable step time limit after its settings close', async () => {
        boundary.window = { width: 390, height: 844 };
        serve({ run: { revision: 4, definition: definition() }, answer: () => ({ kind: 'invalid_input' }) });
        const screen = await open();
        await screen.pressByTestIdAsync(`${P}-step-write-open`);
        await screen.pressByTestIdAsync(`${P}-step-io-tabs:settings`);
        const timeout = `${P}-inspector-timeout`;
        await act(async () => { screen.findByTestId(`${timeout}-switch`)!.props.onValueChange(true); });
        await act(async () => { screen.changeTextByTestId(timeout, '0'); });
        expect(screen.findByTestId(`${timeout}.error`)).not.toBeNull();
        await screen.pressByTestIdAsync(`${P}-step-io-close`);
        await save(screen);
        expect(sent()).toEqual([]);
        const reason = t('workflows.issue.fieldInvalid', { field: t('workflows.editor.timeoutTitle') });
        expect(screen.getTextContent()).toContain(`Write notes · ${reason}`);
    });

    it('lets an Action that has not begun change how long it may take, and only that kind of thing', async () => {
        serve({ run: { revision: 4, definition: definition() } });
        const screen = await open();
        expect(reach(screen, 'tell')).toBe(t('workflows.run.stepsEdit.reaches', { count: 1 }));
        await screen.pressByTestIdAsync(`${P}-action-tell-options`);
        expect(screen.findByTestId(`${P}-inspector-timeout-switch`)).not.toBeNull();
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
        await announceRunChange();
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('workflows.run.stepsEdit.ended')));
        const reads = boundary.execute.mock.calls.length;
        boundary.execute.mockRejectedValue(new Error('offline'));
        await announceRunChange();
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

    const leaveOut = async (screen: Screen, blockId: string, kind = 'step') => {
        await screen.pressByTestIdAsync(`${P}-${kind}-${blockId}-actions`);
        await vi.waitFor(() => expect(screen.findHostByTestId(`${P}-${kind}-${blockId}-actions-remove`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${P}-${kind}-${blockId}-actions-remove`);
        await vi.waitFor(() => expect(screen.findByTestId(`${P}-${blockId}-putBack`)).not.toBeNull());
    };
    /** What a step's menu offers, and nothing where it has none. */
    const stepMenu = async (screen: Screen, step: string): Promise<readonly string[]> => {
        const menu = `${P}-${step}-actions`;
        if (screen.findHostByTestId(menu) === null) return [];
        const offers = () => ['moveUp', 'moveIn', 'moveDown', 'moveOut', 'remove'].filter(id => screen.findHostByTestId(`${menu}-${id}`) !== null);
        await screen.pressByTestIdAsync(menu);
        await vi.waitFor(() => expect(offers()).not.toEqual([]));
        const offered = offers();
        await screen.pressByTestIdAsync(menu);
        await vi.waitFor(() => expect(offers()).toEqual([]));
        return offered;
    };
    const stepOrder = (screen: Screen) => screen.findAll(node => typeof node.type === 'string' && /-step-[a-z]+-actions$/.test(String(node.props.testID)))
        .map(node => String(node.props.testID));
    const idsOf = (input: Record<string, unknown>) => (input.definition as ReturnType<typeof definition>).blocks.map(block => block.id);

    it('offers to leave out only a step that has not begun and that the Run can do without', async () => {
        const result = (blockId: string) => ({ kind: 'result', producer: { blockId, scope: { kind: 'current' } }, path: [] });
        const only = { kind: 'loop', id: 'shops', name: 'Tell every shop', body: [{ kind: 'step', id: 'shop', name: 'Write to the shop', document: { text: 'Write' }, retry }],
            repetition: { kind: 'count', count: { kind: 'literal', value: 3 } } };
        serve({ run: { revision: 4, definition: WorkflowDefinitionV1Schema.parse({ ...definition(), blocks: [...definition().blocks, only], finalOutput: result('check') }) },
            remaining: { collect: 0, write: 3, check: 1, approve: 1, tell: 1, shop: 3 } });
        const screen = await open();
        const offered = async (kind: string, blockId: string) => (await stepMenu(screen, `${kind}-${blockId}`)).includes('remove');
        expect({ write: await offered('step', 'write'), approve: await offered('wait', 'approve'), tell: await offered('action', 'tell') })
            .toEqual({ write: true, approve: true, tell: true });
        // Begun everywhere; what the Run returns; a container; the only step of a container.
        expect({ collect: await offered('step', 'collect'), check: await offered('step', 'check'), shops: await offered('loop', 'shops'), shop: await offered('step', 'shop') })
            .toEqual({ collect: false, check: false, shops: false, shop: false });
        await screen.pressByTestIdAsync(`${P}-step-write-actions`);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('workflows.run.stepsEdit.leaveOut')));
    });

    it.each([1440, 390])('keeps a step left out in its place until the Run has the change, with Put back and Undo (%i)', async (width) => {
        boundary.window = { width, height: 900 };
        const authored = definition();
        const state = { run: { revision: 4, definition: authored } as Opened, answer: (input: Record<string, unknown>): Answer => {
            state.run = { revision: 5, definition: input.definition as Opened['definition'], authored, omitted: [{ blockId: 'write', remainingPieces: 2 }],
                history: [{ revision: 5, blockIds: ['write'], omittedBlockIds: ['write'], attribution: { editorAccountId: 'account-1', editedAtMs: 1_790_000_000_000 } }] };
            return { kind: 'accepted', revision: 5 };
        } };
        serve(state);
        const screen = await open();
        const order = () => screen.getTextContent().split('Collect changes').at(-1)!;
        await leaveOut(screen, 'write');
        expect(order().indexOf('Write notes')).toBeLessThan(order().indexOf('Check links'));
        expect(reach(screen, 'write')).toBe(t('workflows.run.stepsEdit.leftOutFor', { count: 3 }));
        await screen.pressByTestIdAsync(`${P}-write-putBack`);
        expect(reach(screen, 'write')).toBe(t('workflows.run.stepsEdit.reaches', { count: 3 }));
        expect(screen.findByTestId(`${P}-save`)).toBeNull();
        // Undo takes Put back away again, and a second one brings the step back; a phone has it in the page's menu.
        for (const isOut of width === 1440 ? [true, false] : []) {
            await screen.pressByTestIdAsync(`${P}-undo`);
            expect(screen.findByTestId(`${P}-write-putBack`) !== null).toBe(isOut);
        }
        await leaveOut(screen, 'write');
        await save(screen);
        expect(idsOf(sent()[0]!)).toEqual(['collect', 'check', 'approve', 'tell']);
        // The Run has it now: it still stands there, with who and when, and can't come back.
        // It reaches nobody any more: who took it out says it all.
        await vi.waitFor(() => expect(screen.findByTestId(`${P}-write-edited`)?.props.children)
            .toBe(t('workflows.run.stepsEdit.leftOutByYou', { time: formatAsOfTime(1_790_000_000_000) })));
        expect(reach(screen, 'write')).toBeNull();
        expect(order().indexOf('Write notes')).toBeLessThan(order().indexOf('Check links'));
        expect(screen.findByTestId(`${P}-write-putBack`)).toBeNull();
        expect(screen.findHostByTestId(`${P}-step-write-actions`)).toBeNull();
        expect(screen.findByTestId(`${P}-save`)).toBeNull();
    });

    it('keeps both when somebody else left out another step meanwhile', async () => {
        const authored = definition();
        const state = { run: { revision: 4, definition: authored } as Opened, answer: (input: Record<string, unknown>): Answer => {
            if (input.expectedRevision === 5) return { kind: 'accepted', revision: 6 };
            state.run = { revision: 5, definition: { ...authored, blocks: authored.blocks.filter(block => block.id !== 'check') }, authored,
                omitted: [{ blockId: 'check', remainingPieces: null }] };
            return { kind: 'stale_revision', revision: 5 };
        } };
        serve(state);
        const screen = await open();
        await leaveOut(screen, 'write');
        await save(screen);
        await vi.waitFor(() => expect(screen.findByTestId(`${P}-keep-mine`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${P}-keep-mine`);
        expect(screen.findByTestId(`${P}-write-putBack`)).not.toBeNull();
        expect(screen.findByTestId(`${P}-check-putBack`)).toBeNull();
        await save(screen);
        expect(idsOf(sent()[1]!)).toEqual(['collect', 'approve', 'tell']);
    });

    it('says at the step that still needs it why a step can\'t be left out, and keeps both as written', async () => {
        const reading = WorkflowDefinitionV1Schema.parse({ ...definition(), blocks: definition().blocks.map(block => block.id !== 'check' ? block
            : { ...block, input: [{ kind: 'result', producer: { blockId: 'write', scope: { kind: 'current' } }, path: [] }] }) });
        serve({ run: { revision: 4, definition: reading }, answer: () => ({ ok: false, errorCode: 'invalid_input', error: 'invalid_input', details: { issues: [
            { code: 'missing_reference', path: '/blocks/1/input/0/producer/blockId', message: 'No block named "write" is available here.', severity: 'error' },
        ] } }) });
        const screen = await open();
        await leaveOut(screen, 'write');
        await save(screen);
        expect(screen.findByTestId(`${P}-check-still-uses`)?.props.children).toBe(t('workflows.run.stepsEdit.stillUses', { step: 'Write notes' }));
        expect(screen.findByTestId(`${P}-write-still-uses`)).toBeNull();
        expect(screen.findByTestId(`${P}-save`) ?? screen.findByTestId(`${P}-save-retry`)).not.toBeNull();
        // Putting it back answers the sentence.
        await screen.pressByTestIdAsync(`${P}-write-putBack`);
        expect(screen.findByTestId(`${P}-check-still-uses`)).toBeNull();
    });

    const claude = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
    const pieces = (tail = true) => WorkflowDefinitionV1Schema.parse({ ...definition(), defaults: { agentTarget: claude }, blocks: [...definition().blocks.slice(0, 2),
        { kind: 'loop', id: 'shops', name: 'Tell every shop', repetition: { kind: 'items', items: { kind: 'literal', value: ['a', 'b', 'c'] }, execution: 'sequential', failurePolicy: 'fail_stop' },
            body: [{ kind: 'step', id: 'draft', name: 'Draft it', document: { text: 'Draft' } }, { kind: 'step', id: 'send', name: 'Send it', document: { text: 'Send' } }] },
        ...(tail ? definition().blocks.slice(2) : [])] });
    const piecesLeft = { collect: 0, write: 1, draft: 1, send: 2, check: 1, approve: 1, tell: 1 };
    const addAfter = async (screen: Screen, place: string, kind: string) => {
        await screen.pressByTestIdAsync(`${P}-${place}`);
        await vi.waitFor(() => expect(screen.findByTestId(`${P}-${place}-menu`) ?? screen.findByTestId(`${P}-${place}-${kind}`)).not.toBeNull());
        const option = menuOption(screen, `${P}-${place}-${kind}`);
        await act(async () => { await option!.onSelect!(); });
    };
    type MenuOption = Readonly<{ id: string; label: string; disabled?: boolean; subtitle?: string; onSelect?: () => unknown }>;
    const menuOptions = (screen: Screen): readonly MenuOption[] => {
        const popover = screen.findAllByType(AgentInputSelectionListPopover).find(node => node.props.open);
        return (popover?.props.rootStep.sections ?? []).flatMap((section: { options?: readonly MenuOption[] }) => section.options ?? []);
    };
    const menuOption = (screen: Screen, id: string) => menuOptions(screen).find(option => option.id === id);
    /** Somebody writes the words of the step that just came in. */
    const writeStep = async (screen: Screen, words: string) => {
        const mark = screen.findAllByType(Text).find(node => [t('workflows.run.stepsEdit.newInRun'), t('workflows.run.stepsEdit.newInRunFor', { count: 1 })].includes(node.props.children))!;
        const prompt = () => screen.findByTestId(`${P}-step-${String(mark.props.testID).slice(`${P}-`.length, -'-reach'.length)}-prompt`)!;
        const preview = prompt().findAllByProps({ testID: 'agent-input-document-preview-field' }).find(node => typeof node.props.onPress === 'function');
        if (preview !== undefined) await act(async () => preview.props.onPress());
        await act(async () => prompt().findByType(MultiTextInput).props.onChangeText(words));
    };
    const newIds = (input: Record<string, unknown>, known: WorkflowDefinitionV1) => {
        const before = new Set(walkWorkflowBlocks(known.blocks).map(({ id }) => id));
        return walkWorkflowBlocks((input.definition as WorkflowDefinitionV1).blocks).filter(({ id }) => !before.has(id));
    };

    it('takes a new step only where the Run still comes by, and offers only the kinds it takes', async () => {
        serve({ run: { revision: 4, definition: pieces(), ownerAccountId: 'account-1' }, remaining: { ...piecesLeft, write: 0 } });
        const screen = await open();
        // Collect and Write began, so nothing comes by a step between them; behind Write it does.
        expect(screen.findByTestId(`${P}-insert-after-collect`)).toBeNull();
        expect(screen.findByTestId(`${P}-insert-after-write`)).not.toBeNull();
        expect(screen.findByTestId(`${P}-insert-after-draft`)).not.toBeNull();
        expect(screen.findByTestId(`${P}-add-loopBody`)).not.toBeNull();
        expect(screen.findByTestId(`${P}-add-root-examples`)).toBeNull();
        await screen.pressByTestIdAsync(`${P}-add-root`);
        const place = `${P}-add-root-`;
        const offered = menuOptions(screen).filter(option => !option.disabled).map(option => option.id.replace(place, ''));
        expect(offered).toEqual(expect.arrayContaining(['step', 'action', 'code', 'wait']));
        for (const kind of ['workflow', 'if', 'loop', 'parallel', 'group', 'check-first', 'finish']) expect(menuOption(screen, place + kind)).toBeUndefined();
    });

    it('offers no place for a new step in a Run that takes none there', async () => {
        serve({ run: { revision: 4, ownerAccountId: 'account-1', definition: WorkflowDefinitionV1Schema.parse({ ...pieces(),
            alwaysAtEnd: [{ kind: 'step', id: 'tidy', name: 'Tidy up', document: { text: 'Tidy' } }] }) }, remaining: piecesLeft });
        const screen = await open();
        expect(screen.findByTestId(`${P}-add-root`)).toBeNull();
        expect(screen.findByTestId(`${P}-insert-after-write`)).toBeNull();
        // Inside the repetition it does.
        expect(screen.findByTestId(`${P}-insert-after-draft`)).not.toBeNull();
    });

    it('shows a new step in its place with the pieces it still comes for, takes it away again, and sends it whole', async () => {
        const authored = pieces();
        const state = { run: { revision: 4, definition: authored, ownerAccountId: 'account-1' } as Opened, remaining: piecesLeft as Record<string, number>, answer: (input: Record<string, unknown>): Answer => {
            const [block] = newIds(input, authored);
            state.run = { ...state.run, revision: 5, authored, definition: input.definition as WorkflowDefinitionV1,
                history: [{ revision: 5, blockIds: [block!.id], attribution: { editorAccountId: 'account-1', editedAtMs: 1_790_000_000_000 } }] };
            state.remaining = { ...piecesLeft, [block!.id]: 2 };
            return { kind: 'accepted', revision: 5 };
        } };
        serve(state);
        const screen = await open();
        await addAfter(screen, 'insert-after-draft', 'wait');
        const mark = screen.findAllByType(Text).find(node => node.props.children === t('workflows.run.stepsEdit.newInRunFor', { count: 2 }));
        const id = String(mark?.props.testID).slice(`${P}-`.length, -'-reach'.length);
        expect(screen.findByTestId(`${P}-save`)).not.toBeNull();
        await screen.pressByTestIdAsync(`${P}-wait-${id}-actions`);
        await vi.waitFor(() => expect(screen.findHostByTestId(`${P}-wait-${id}-actions-remove`)).not.toBeNull());
        expect(screen.getTextContent()).not.toContain(t('workflows.run.stepsEdit.leaveOut'));
        await screen.pressByTestIdAsync(`${P}-wait-${id}-actions-remove`);
        await vi.waitFor(() => expect(screen.findByTestId(`${P}-save`)).toBeNull());

        await addAfter(screen, 'insert-after-draft', 'wait');
        await save(screen);
        expect(sent()).toEqual([]);
        // A question without words is no step yet, as in every Workflow.
        const added = screen.findAllByType(Text).find(node => node.props.children === t('workflows.run.stepsEdit.newInRunFor', { count: 2 }))!;
        const addedId = String(added.props.testID).slice(`${P}-`.length, -'-reach'.length);
        await act(async () => screen.findAllByType(MultiTextInput).at(-1)!.props.onChangeText('Is the draft right?'));
        await save(screen);
        expect(newIds(sent()[0]!, authored)).toMatchObject([{ kind: 'wait', document: { text: 'Is the draft right?' } }]);
        const loop = (sent()[0]!.definition as WorkflowDefinitionV1).blocks.find(({ id: blockId }) => blockId === 'shops');
        expect(loop?.kind === 'loop' && loop.body.map(({ id: blockId }) => blockId)).toEqual(['draft', addedId, 'send']);
        await vi.waitFor(() => expect(screen.findByTestId(`${P}-${addedId}-edited`)?.props.children)
            .toBe(t('workflows.run.stepsEdit.addedByYou', { time: formatAsOfTime(1_790_000_000_000) })));
        expect(reach(screen, addedId)).toBe(t('workflows.run.stepsEdit.reaches', { count: 2 }));
        expect(screen.findByTestId(`${P}-save`)).toBeNull();
    });

    it('lets somebody who did not start the Run add a question, or an Agent step with what the Run holds', async () => {
        const execution = { agentTarget: claude, permissionMode: 'read-only' };
        const authored = WorkflowDefinitionV1Schema.parse(JSON.parse(JSON.stringify(pieces(), (_key, value) => value?.kind === 'step' ? { ...value, execution } : value)));
        serve({ run: { revision: 4, definition: authored, ownerAccountId: 'account-nora' }, remaining: piecesLeft, answer: () => ({ kind: 'accepted', revision: 5 }) });
        const screen = await open();
        await screen.pressByTestIdAsync(`${P}-add-root`);
        const place = `${P}-add-root-`;
        for (const kind of ['action', 'code']) expect(menuOption(screen, place + kind)).toMatchObject({ disabled: true, subtitle: t('workflows.run.stepsEdit.needsNewStart') });
        expect(menuOption(screen, place + 'wait')?.disabled).not.toBe(true);
        await act(async () => { menuOption(screen, place + 'step')!.onSelect!(); });
        await writeStep(screen, 'Count the links');
        // What the starter's sign-in would have to fetch isn't offered; a file and a chat are, and the inputs beside them.
        const limited = screen.findAll(node => Array.isArray(node.props.suggestionKinds));
        expect(limited.length).toBeGreaterThan(0);
        for (const node of limited) expect([node.props.suggestionKinds, node.props.attachmentsEnabled]).toEqual([['file', 'session'], false]);
        await save(screen);
        expect(newIds(sent()[0]!, authored)).toMatchObject([{ kind: 'step', document: { text: 'Count the links' }, execution }]);
    });

    it.each([1440, 390])('names the Agent of somebody else\'s Run also where the reader has turned that Agent off (%i)', async (width) => {
        boundary.window = { width, height: 900 };
        getStorage().setState({ settings: { ...settingsDefaults, backendEnabledByTargetKey: { [resolveBackendTargetKeyV2(claude as never)]: false } } });
        serve({ run: { revision: 4, definition: pieces(), ownerAccountId: 'account-nora' }, remaining: piecesLeft });
        const screen = await open();
        expect(screen.getTextContent()).toContain('Claude');
        expect(screen.getTextContent()).not.toContain(t('workflows.input.unavailable'));
    });

    it.each([['account-nora', false], ['account-1', true]] as const)('calls an Agent somebody set up themselves gone only in the reader\'s own Run (%s)', async (ownerAccountId, gone) => {
        const ownAgent = { kind: 'agent', identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId: 'letter-agent' };
        serve({ run: { revision: 4, definition: WorkflowDefinitionV1Schema.parse({ ...pieces(), defaults: { agentTarget: ownAgent } }), ownerAccountId }, remaining: piecesLeft });
        const screen = await open();
        expect(screen.getTextContent()).toContain(t('crews.customAgent'));
        expect(screen.getTextContent().includes(t('workflows.input.unavailable'))).toBe(gone);
    });

    it('says before anything is written that an Agent\'s Run takes only a question', async () => {
        serve({ run: { revision: 4, definition: pieces(), ownerAccountId: 'account-1', startedBy: 'agent' }, remaining: piecesLeft });
        const screen = await open();
        await screen.pressByTestIdAsync(`${P}-add-root`);
        for (const kind of ['step', 'action', 'code']) expect(menuOption(screen, `${P}-add-root-${kind}`)).toMatchObject({ disabled: true, subtitle: t('workflows.run.stepsEdit.needsNewStart') });
        expect(menuOption(screen, `${P}-add-root-wait`)?.disabled).not.toBe(true);
    });

    it('says at the new step why the Run refused it, and keeps it as written', async () => {
        const authored = pieces();
        serve({ run: { revision: 4, definition: authored, ownerAccountId: 'account-1' }, remaining: piecesLeft,
            answer: input => ({ kind: 'needs_new_start', blockId: newIds(input, authored)[0]!.id }) });
        const screen = await open();
        await addAfter(screen, 'insert-after-write', 'wait');
        await act(async () => screen.findAllByType(MultiTextInput).at(-1)!.props.onChangeText('Is it right?'));
        await save(screen);
        const id = newIds(sent()[0]!, authored)[0]!.id;
        expect(reach(screen, id)).toBe(t('workflows.run.stepsEdit.needsNewStart'));
        expect(screen.findByTestId(`${P}-${id}-refused`)?.props.children).toBe(t('workflows.run.stepsEdit.newStepRefused'));
        expect(screen.findByTestId(`${P}-save`)).not.toBeNull();
    });

    it('gives a new Agent step nothing from a step the Run does without', async () => {
        const authored = pieces();
        serve({ run: { revision: 4, definition: authored, ownerAccountId: 'account-1' }, remaining: piecesLeft, answer: () => ({ kind: 'accepted', revision: 5 }) });
        const screen = await open();
        await leaveOut(screen, 'write');
        await addAfter(screen, 'insert-after-write', 'step');
        await writeStep(screen, 'Write it shorter');
        await save(screen);
        expect(newIds(sent()[0]!, authored)).toMatchObject([{ kind: 'step', input: [] }]);
        expect((sent()[0]!.definition as WorkflowDefinitionV1).blocks.map(({ id }) => id)).not.toContain('write');
    });

    const offeredMoves = async (screen: Screen, step: string) => (await stepMenu(screen, step)).filter(id => id !== 'remove');
    const move = async (screen: Screen, step: string, direction: 'moveUp' | 'moveDown') => {
        await screen.pressByTestIdAsync(`${P}-${step}-actions`);
        await vi.waitFor(() => expect(screen.findHostByTestId(`${P}-${step}-actions-${direction}`)).not.toBeNull());
        const before = stepOrder(screen);
        await screen.pressByTestIdAsync(`${P}-${step}-actions-${direction}`);
        await vi.waitFor(() => expect(stepOrder(screen)).not.toEqual(before));
    };

    it('offers only the places the Run still takes a step to', async () => {
        serve({ run: { revision: 4, definition: pieces(), ownerAccountId: 'account-nora' }, remaining: { ...piecesLeft, check: 1 } });
        const screen = await open();
        // Collect has begun for every piece, so nothing goes in front of it, and it stays where it is itself.
        expect(await offeredMoves(screen, 'step-collect')).toEqual([]);
        expect(await offeredMoves(screen, 'step-write')).toEqual(['moveDown']);
        // The Run takes no step into or out of a repetition, only to another place in the same list.
        expect(await offeredMoves(screen, 'step-check')).toEqual(['moveUp', 'moveDown']);
        expect(await offeredMoves(screen, 'step-draft')).toEqual(['moveDown']);
        expect(await offeredMoves(screen, 'step-send')).toEqual(['moveUp']);
    });

    it('offers no other place where the Run takes none', async () => {
        serve({ run: { revision: 4, ownerAccountId: 'account-1', definition: WorkflowDefinitionV1Schema.parse({ ...pieces(),
            alwaysAtEnd: [{ kind: 'step', id: 'tidy', name: 'Tidy up', document: { text: 'Tidy' } }] }) }, remaining: piecesLeft });
        const screen = await open();
        expect(await offeredMoves(screen, 'step-check')).toEqual([]);
        expect(await offeredMoves(screen, 'step-draft')).toEqual(['moveDown']);
    });

    it.each([1440, 390])('shows a moved step in its new place for the pieces it still comes in time for, and says who moved it once the Run has it (%i)', async (width) => {
        boundary.window = { width, height: 900 };
        const authored = definition();
        const state = { run: { revision: 4, definition: authored } as Opened, answer: (input: Record<string, unknown>): Answer => {
            state.run = { revision: 5, definition: input.definition as Opened['definition'], authored,
                history: [{ revision: 5, blockIds: ['write', 'check'], movedBlockIds: width === 1440 ? ['check'] : ['check', 'write'], attribution: { editorAccountId: 'account-1', editedAtMs: 1_790_000_000_000 } }] };
            return { kind: 'accepted', revision: 5 };
        } };
        serve(state);
        const screen = await open();
        const order = () => screen.getTextContent().split('Collect changes').at(-1)!;
        await move(screen, 'step-write', 'moveDown');
        expect(order().indexOf('Check links')).toBeLessThan(order().indexOf('Write notes'));
        expect(reach(screen, 'write')).toBe(t('workflows.run.stepsEdit.movedFor', { count: 3 }));
        // The step it changed places with was not moved by anybody.
        expect(reach(screen, 'check')).toBeNull();
        // Back in its old place there is nothing to save.
        await move(screen, 'step-write', 'moveUp');
        expect(reach(screen, 'write')).toBe(t('workflows.run.stepsEdit.reaches', { count: 3 }));
        expect(screen.findByTestId(`${P}-save`)).toBeNull();

        await move(screen, 'step-write', 'moveDown');
        if (width === 1440) {
            await tryOnceMore(screen);
            expect(reach(screen, 'write')).toBe(t('workflows.run.stepsEdit.movedChangedFor', { count: 3 }));
        }
        await save(screen);
        expect(idsOf(sent()[0]!)).toEqual(['collect', 'check', 'write', 'approve', 'tell']);
        expect(triesOf(sent()[0]!)).toBe(width === 1440 ? 3 : 2);
        await vi.waitFor(() => expect(screen.findByTestId(`${P}-write-edited`)?.props.children)
            .toBe(t(width === 1440 ? 'workflows.run.stepsEdit.changedByYou' : 'workflows.run.stepsEdit.movedByYou', { time: formatAsOfTime(1_790_000_000_000) })));
        expect(screen.findByTestId(`${P}-check-edited`)?.props.children)
            .toBe(t('workflows.run.stepsEdit.movedByYou', { time: formatAsOfTime(1_790_000_000_000) }));
        expect(reach(screen, 'write')).toBe(t('workflows.run.stepsEdit.reaches', { count: 3 }));
        expect(screen.findByTestId(`${P}-save`)).toBeNull();
    });

    it('puts a moved step on a newer version somebody else saved, and keeps what they changed', async () => {
        const state = { run: { revision: 4, definition: definition() } as Opened, answer: (input: Record<string, unknown>): Answer => {
            if (input.expectedRevision === 5) return { kind: 'accepted', revision: 6 };
            state.run = { revision: 5, definition: definition(4, 'Check every link and picture') };
            return { kind: 'stale_revision', revision: 5 };
        } };
        serve(state);
        const screen = await open();
        await move(screen, 'step-write', 'moveDown');
        await save(screen);
        await vi.waitFor(() => expect(screen.findByTestId(`${P}-keep-mine`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${P}-keep-mine`);
        expect(reach(screen, 'write')).toBe(t('workflows.run.stepsEdit.movedFor', { count: 3 }));
        await save(screen);
        expect(idsOf(sent()[1]!)).toEqual(['collect', 'check', 'write', 'approve', 'tell']);
        expect(triesOf(sent()[1]!)).toBe(4);
    });

    it('says at the step that reads it why a step can\'t stand behind it, and keeps the new order', async () => {
        const reading = WorkflowDefinitionV1Schema.parse({ ...definition(), blocks: definition().blocks.map(block => block.id !== 'check' ? block
            : { ...block, input: [{ kind: 'result', producer: { blockId: 'write', scope: { kind: 'current' } }, path: [] }] }) });
        serve({ run: { revision: 4, definition: reading }, answer: () => ({ ok: false, errorCode: 'invalid_input', error: 'invalid_input', details: { issues: [
            { code: 'missing_reference', path: '/blocks/1/input/0/producer/blockId', message: 'No block named "write" is available here.', severity: 'error' },
        ] } }) });
        const screen = await open();
        await move(screen, 'step-write', 'moveDown');
        await save(screen);
        expect(screen.findByTestId(`${P}-check-still-uses`)?.props.children).toBe(t('workflows.run.stepsEdit.usesLater', { step: 'Write notes' }));
        expect(reach(screen, 'write')).toBe(t('workflows.run.stepsEdit.movedFor', { count: 3 }));
        await move(screen, 'step-check', 'moveDown');
        expect(screen.findByTestId(`${P}-check-still-uses`)).toBeNull();
    });

    it('says at a moved step that began meanwhile what can still be done', async () => {
        const state = { run: { revision: 4, definition: definition() } as Opened, answer: (): Answer => ({ kind: 'needs_new_start', blockId: 'write' } as Answer) };
        serve(state);
        const screen = await open();
        await move(screen, 'step-write', 'moveDown');
        await save(screen);
        expect(reach(screen, 'write')).toBe(t('workflows.run.stepsEdit.tooLate'));
        expect(screen.findByTestId(`${P}-write-refused`)?.props.children).toBe(t('workflows.run.stepsEdit.needsNewStartBody'));
        expect(screen.findByTestId(`${P}-save`)).not.toBeNull();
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

    describe('while the Run has no worker', () => {
        const away = (): Answer => ({ kind: 'coordinator_unavailable' });
        const scope = { serverId: 'home-1', accountId: 'account-1' };
        const QUESTION = 'question-1';
        const goesWith = (question = QUESTION) => readHeldRunUpdate({ runId: RUN, key: `${RUN}:${question}:0`, scope });
        const kept = (screen: Screen) => screen.getTextContent().includes(t('workflows.run.stepsEdit.keptForAnswer'));
        const saveRow = (screen: Screen) => screen.findByTestId(`${P}-save`);
        afterEach(async () => {
            // Held for as long as the App is open; these cases share one Run.
            const { dropHeldRunSteps } = await import('@/components/experiments/experimentHeldChanges');
            dropHeldRunSteps(RUN, scope);
        });

        it('keeps the change for the answer to the question the Run waits on, and says so', async () => {
            serve({ run: { revision: 4, definition: definition() }, at: { state: 'waiting_for_review', asks: [QUESTION] }, answer: away });
            const screen = await open();
            await tryOnceMore(screen);
            await save(screen);
            await vi.waitFor(() => expect(kept(screen)).toBe(true));
            expect(screen.getTextContent()).not.toContain(t('workflows.run.stepsEdit.computerAway'));
            expect(saveRow(screen)).toBeNull();
            const update = await goesWith();
            expect(update).toMatchObject({ expectedRevision: 4 });
            expect(triesOf(update!)).toBe(3);
            // A lost answer given again is the same request.
            expect((await goesWith())!.requestId).toBe(update!.requestId);
        });

        it('shows the kept change again after the page was left, and lets it be taken back', async () => {
            serve({ run: { revision: 4, definition: definition() }, at: { state: 'waiting_for_review', asks: [QUESTION] }, answer: away });
            const first = await open();
            await tryOnceMore(first);
            await save(first);
            await vi.waitFor(() => expect(kept(first)).toBe(true));
            await first.unmount();
            const again = await open();
            expect(kept(again)).toBe(true);
            expect(saveRow(again)).toBeNull();
            await again.pressByTestIdAsync(`${P}-step-write-label`);
            await again.pressByTestIdAsync(`${P}-step-write-customize`);
            await again.pressByTestIdAsync(`${P}-inspector-retry.decrement`);
            expect(kept(again)).toBe(false);
            expect(await goesWith()).toBeUndefined();
        });

        it('gives the change back to Save when the question was answered somewhere else', async () => {
            const state: Parameters<typeof serve>[0] = { run: { revision: 4, definition: definition() }, at: { state: 'waiting_for_review', asks: [QUESTION] }, answer: away };
            serve(state);
            const screen = await open();
            await tryOnceMore(screen);
            await save(screen);
            await vi.waitFor(() => expect(kept(screen)).toBe(true));
            state.at = { state: 'running' };
            state.answer = () => ({ kind: 'accepted', revision: 5 });
            await announceRunChange();
            await vi.waitFor(() => expect(kept(screen)).toBe(false));
            await save(screen);
            expect(triesOf(sent().at(-1)!)).toBe(3);
            await vi.waitFor(() => expect(screen.findByTestId(`${P}-accepted`)).not.toBeNull());
            expect(await goesWith('question-2')).toBeUndefined();
        });

        it('says that the change is in once the Run took it with the answer, and sends it with no later answer', async () => {
            const state: Parameters<typeof serve>[0] = { run: { revision: 4, definition: definition() }, at: { state: 'waiting_for_review', asks: [QUESTION] }, answer: away };
            serve(state);
            const screen = await open();
            await tryOnceMore(screen);
            await save(screen);
            await vi.waitFor(() => expect(kept(screen)).toBe(true));
            const update = await goesWith();
            expect(await goesWith('question-2')).toBeUndefined();
            state.at = { state: 'running' };
            state.run = { revision: 5, definition: update!.definition };
            await announceRunChange();
            await vi.waitFor(() => expect(screen.findByTestId(`${P}-accepted`)).not.toBeNull());
            expect(saveRow(screen)).toBeNull();
            expect(screen.findByTestId(`${P}-keep-mine`)).toBeNull();
        });

        it.each<readonly [string, At]>([
            ['paused', { state: 'paused' }],
            ['waiting for a place or its computer', { state: 'queued' }],
            ['waiting for an Action to be allowed', { state: 'waiting_for_review', asks: [QUESTION], approval: true }],
        ])('says of a Run that is %s that it does not work now, and takes the change when it goes on', async (_name, at) => {
            const state: Parameters<typeof serve>[0] = { run: { revision: 4, definition: definition() }, at, answer: away };
            serve(state);
            const screen = await open();
            await tryOnceMore(screen);
            await save(screen);
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('workflows.run.stepsEdit.notWorkingNow')));
            expect(screen.getTextContent()).not.toContain(t('workflows.run.stepsEdit.computerAway'));
            expect(kept(screen)).toBe(false);
            expect(await goesWith()).toBeUndefined();
            state.at = { state: 'running' };
            state.answer = () => ({ kind: 'accepted', revision: 5 });
            await screen.pressByTestIdAsync(`${P}-save-retry`);
            await vi.waitFor(() => expect(screen.findByTestId(`${P}-accepted`)).not.toBeNull());
            expect(sent()[1]!.requestId).toBe(sent()[0]!.requestId);
        });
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
