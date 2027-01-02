import * as React from 'react';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1, WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '@happier-dev/protocol/actions/actionIds';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/invocation';
import { AutomationTriggerDefinitionInputSchema } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { setWorkflowInputs } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { resolveWorkflowRunStartInputsV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import { WorkflowDefinitionV1Schema, type WorkflowBlock, type WorkflowStep } from '@happier-dev/protocol/workflows/workflowV1';
import { validateWorkflowEditorDraft } from '@/sync/domains/workflows/workflowAuthoring';
import { listWorkflowDraftDifferences } from '@/sync/domains/workflows/workflowDraftDifferences';
import { WorkflowInputsEditor } from '../editor/WorkflowInputsEditor';
import { createWorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import {
    hasMissingRecoveredActionInputs, readWorkflowRunStepsDeviceDraft, restoreDeviceDraftActionInputs, useWorkflowDeviceDraft, writeWorkflowRunStepsDeviceDraft,
    WORKFLOW_DEVICE_DRAFT_PREFIX, type WorkflowDeviceDraft,
} from './useWorkflowDeviceDraft';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const lifetime: ServerAccountScopeLifetime = {
    scope: { serverId: 'home', accountId: 'person' }, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }),
};
const storedKeys = () => getPersistenceStorage().getAllKeys().filter((key) => key.startsWith(WORKFLOW_DEVICE_DRAFT_PREFIX));
const deviceDraft = (name: string): WorkflowDeviceDraft => ({
    baseRevision: null,
    snapshot: {
        draft: { ...createWorkflowEditorDraft({ draftId: 'draft' }), name }, description: '', projectTarget: null, executionTarget: 'session',
        triggers: { rows: [], project: null, inputs: {} }, incompleteTriggers: { pending: [], edits: {} },
    },
});

afterEach(async () => {
    await standardCleanup();
    for (const key of storedKeys()) getPersistenceStorage().delete(key);
});

it.each([false, true])('recovers a suite sign-in after remount (pending Run = %s)', async (pending) => {
    const draft = deviceDraft('Checks');
    const defaults = { browserProfileId: 'member' };
    const stored: WorkflowDeviceDraft = {
        ...draft,
        snapshot: {
            ...draft.snapshot,
            draft: { ...draft.snapshot.draft, purpose: 'suite', defaults },
        },
        ...(pending ? {
            pendingComputerRunId: 'pending-run',
            pendingComputerRunPlace: { machineId: 'test-machine', directory: '/test' },
            pendingComputerRunDefaults: defaults,
        } : {}),
    };
    const mounted = await renderHook(() => useWorkflowDeviceDraft(lifetime, 'saved:suite'));
    mounted.getCurrent().write(stored);
    await mounted.unmount();

    const reopened = await renderHook(() => useWorkflowDeviceDraft(lifetime, 'saved:suite'));
    expect(reopened.getCurrent().recovered).toMatchObject(stored);
    await reopened.unmount();
});

it('clears the draft a first Save moved, before the editor has rendered under its saved identity', async () => {
    const editor = await renderHook((props: { sourceKey: string }) => useWorkflowDeviceDraft(lifetime, props.sourceKey), { initialProps: { sourceKey: 'new' } });
    const saving = editor.getCurrent();
    saving.write(deviceDraft('Edited'));
    expect(storedKeys()).toHaveLength(1);
    const savedKey = saving.moveTo('saved:created', deviceDraft('Edited'));
    expect(storedKeys()).toEqual([savedKey]);
    // The rest of that Save still holds the render it started from.
    saving.write(null);
    expect(storedKeys()).toEqual([]);

    // An edit made in the same gap belongs to the saved Workflow too, never to a fresh New.
    saving.write(deviceDraft('Edited after Save'));
    expect(storedKeys()).toEqual([savedKey]);
    await editor.rerender({ sourceKey: 'saved:created' });
    expect(editor.getCurrent().recovered?.snapshot.draft.name).toBe('Edited after Save');

    await editor.rerender({ sourceKey: 'new' });
    const newKey = editor.getCurrent().key;
    editor.getCurrent().write(deviceDraft('Different New Workflow'));
    expect(storedKeys()).toEqual(expect.arrayContaining([savedKey, newKey]));
    await editor.rerender({ sourceKey: 'saved:created' });
    expect(editor.getCurrent().recovered?.snapshot.draft.name).toBe('Edited after Save');
    await editor.rerender({ sourceKey: 'new' });
    expect(editor.getCurrent().recovered?.snapshot.draft.name).toBe('Different New Workflow');
    await editor.unmount();
});

it('omits nested plugin readings from a native backtest device draft', async () => {
    const draft = deviceDraft('Backtest');
    const token = 'example-private-depot-token';
    const source = { kind: 'literal', value: {
        action: { pluginId: 'example.dispatch-board', localId: 'read-series' },
        inputs: { connection: { token }, depot: 'east' }, measure: 'dispatched', unit: 'parcels',
        subject: 'east', granularity: 'day', rangeInput: 'window',
    } } as const;
    const viewRef = { kind: 'literal', value: { artifactId: 'view', revision: { headerVersion: 1, bodyVersion: 1 } } } as const;
    const threshold = { kind: 'literal', value: 25 } as const;
    const editor = await renderHook(() => useWorkflowDeviceDraft(lifetime, 'backtest'));
    editor.getCurrent().write({ ...draft, snapshot: { ...draft.snapshot, draft: { ...draft.snapshot.draft, blocks: [
        { kind: 'action', id: 'plugin-backtest', actionId: WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1, input: { source, threshold } },
        { kind: 'action', id: 'analytics-backtest', actionId: WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1, input: { viewRef, threshold } },
    ] } } });
    expect(getPersistenceStorage().getString(editor.getCurrent().key!) ?? '').not.toContain(token);
    await editor.unmount();

    const reopened = await renderHook(() => useWorkflowDeviceDraft(lifetime, 'backtest'));
    expect(reopened.getCurrent().recovered).toMatchObject({
        omittedPrivateValues: true,
        snapshot: { draft: { blocks: [{ input: { threshold } }, { input: { viewRef, threshold } }] } },
    });
    expect(reopened.getCurrent().recovered?.snapshot.draft.blocks[0]).not.toHaveProperty('input.source');
});

it('restores unchanged private Action inputs and asks again for an edited input after remount', async () => {
    const draft = deviceDraft('Review');
    const savedValue = 'saved-private-input';
    const editedValue = 'edited-private-input';
    const unchangedValue = 'unchanged-private-input';
    const literal = (value: string) => ({ kind: 'literal' as const, value });
    const makeAction = (value: string) => ({
        kind: 'action' as const, id: 'check', actionId: 'plugin.fixture.do_work',
        input: { edited: literal(value), unchanged: literal(unchangedValue) },
    });
    const saved = { ...draft.snapshot.draft, blocks: [makeAction(savedValue)] };
    const edited = { ...draft.snapshot.draft, blocks: [makeAction(editedValue)] };

    const editor = await renderHook(() => useWorkflowDeviceDraft(lifetime, 'saved:private-inputs'));
    editor.getCurrent().write({
        ...draft, baseRevision: { headerVersion: 1, bodyVersion: 1 },
        snapshot: { ...draft.snapshot, draft: edited },
    }, saved);
    const raw = getPersistenceStorage().getString(editor.getCurrent().key!);
    expect(raw).toBeDefined();
    for (const secret of [savedValue, editedValue, unchangedValue]) expect(raw).not.toContain(secret);
    await editor.unmount();

    const reopened = await renderHook(() => useWorkflowDeviceDraft(lifetime, 'saved:private-inputs'));
    const recovered = restoreDeviceDraftActionInputs(reopened.getCurrent().recovered!, saved, true);
    expect(recovered.snapshot.draft.blocks).toMatchObject([{ input: { unchanged: literal(unchangedValue) } }]);
    expect.soft(recovered.snapshot.draft.blocks[0]).not.toHaveProperty('input.edited');
    expect(hasMissingRecoveredActionInputs(recovered.snapshot.draft, recovered)).toBe(true);
    expect(hasMissingRecoveredActionInputs(edited, recovered)).toBe(false);
    reopened.getCurrent().write(recovered, saved);
    await reopened.unmount();

    const openedAgain = await renderHook(() => useWorkflowDeviceDraft(lifetime, 'saved:private-inputs'));
    const recoveredAgain = restoreDeviceDraftActionInputs(openedAgain.getCurrent().recovered!, saved, true);
    expect(recoveredAgain.snapshot.draft.blocks[0]).not.toHaveProperty('input.edited');
    expect(hasMissingRecoveredActionInputs(recoveredAgain.snapshot.draft, recoveredAgain)).toBe(true);
    await openedAgain.unmount();
});

it('keeps public JSON intact while omitting typed Workflow secrets', async () => {
    const draft = deviceDraft('Review');
    const privateValue = ['workflow', 'private', 'setup', 'fixture'].join('-');
    const eventRef = { pluginId: 'fixture.workflow-events', localId: 'updated' };
    const trigger = AutomationTriggerDefinitionInputSchema.parse({
        kind: 'pluginEvent', enabled: true, eventRef, sourceInstanceId: 'source', sourceContractVersion: 1,
        sourceConfig: { token: privateValue }, displayLabel: 'Updated', filter: null, maximumObservationAgeMs: null,
        observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
            machineId: 'machine-a', pluginId: eventRef.pluginId, materializationId: 'materialization',
        } },
    });
    const actionId = 'plugin.fixture.do_work';
    const value = { kind: 'action', actionId, input: { note: 'Public' },
        sourceConfig: 'blue', setupInput: { count: 2 }, environmentVariables: ['public'] };
    const action = { kind: 'action', id: 'check', actionId, input: {
        secret: { kind: 'literal', value: privateValue },
        public: { kind: 'input', name: 'payload' },
    } } as const;
    const series = { kind: 'action', id: 'series',
        actionId: formatQualifiedPluginActionId(WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1),
        input: { viewRef: { kind: 'literal', value: { artifactId: 'view', revision: {
            headerVersion: 1, bodyVersion: 1,
        }, token: privateValue } } },
    } as const;
    const editor = await renderHook(() => useWorkflowDeviceDraft(lifetime, 'new'));
    editor.getCurrent().write({ ...draft, snapshot: {
        ...draft.snapshot,
        draft: { ...draft.snapshot.draft, inputs: [{ name: 'payload', valueType: 'json', required: false, default: value }],
            blocks: [series], onRunFailure: [{ ...action, execution: { environmentVariables: { API_KEY: privateValue } } }] },
        triggers: { ...draft.snapshot.triggers, rows: [{
            identity: { clientId: 'existing', triggerId: AutomationTriggerIdSchema.parse('saved-event') }, trigger, enabled: true,
        }] },
        incompleteTriggers: { edits: {}, pending: [{ clientId: 'unfinished',
            when: { kind: 'pluginEvent', value: null, eventRef }, eventSeed: { eventRef, setupInput: { token: privateValue } },
        }] },
    } });
    const key = editor.getCurrent().key;
    expect(key).not.toBeNull();
    expect(getPersistenceStorage().getString(key!)?.includes(privateValue)).toBe(false);
    await editor.unmount();

    const reopened = await renderHook(() => useWorkflowDeviceDraft(lifetime, 'new'));
    const recovered = reopened.getCurrent().recovered;
    expect(recovered?.omittedPrivateValues).toBe(true);
    expect(recovered?.snapshot.draft.inputs[0]?.default).toEqual(value);
    expect(recovered?.snapshot.draft.blocks[0]).toEqual({ ...series, input: {} });
    expect(recovered?.snapshot.draft.onRunFailure?.[0]).toEqual({ ...action, execution: {}, input: { public: { ...action.input.public, path: [] } } });
    expect(recovered?.snapshot.triggers.rows[0]?.trigger).toBeNull();
    expect(recovered?.snapshot.incompleteTriggers.pending[0]?.eventSeed?.setupInput).toEqual({});
    await reopened.unmount();
});

it('reopens a new private Event for source setup with its label filter intact', async () => {
    const draft = deviceDraft('Labelled queue');
    const privateValue = 'private-queue-source-fixture';
    const eventRef = { pluginId: 'fixture.workflow-events', localId: 'labels-changed' };
    const filter = { v: 1, all: [{ op: 'contains', field: '/labels', value: 'ship-it' }] };
    const trigger = AutomationTriggerDefinitionInputSchema.parse({
        kind: 'pluginEvent', enabled: true, eventRef, sourceInstanceId: 'source', sourceContractVersion: 1,
        sourceConfig: { token: privateValue }, displayLabel: 'Labels changed', filter, maximumObservationAgeMs: null,
        observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
            machineId: 'machine-a', pluginId: eventRef.pluginId, materializationId: 'materialization',
        } },
    });
    const editor = await renderHook(() => useWorkflowDeviceDraft(lifetime, 'new'));
    editor.getCurrent().write({ ...draft, snapshot: { ...draft.snapshot,
        triggers: { ...draft.snapshot.triggers, rows: [{ identity: { clientId: 'queue' }, trigger, enabled: true }] },
    } });
    const raw = getPersistenceStorage().getString(editor.getCurrent().key!);
    expect(raw).toBeDefined();
    expect(raw).not.toContain(privateValue);
    await editor.unmount();

    const reopened = await renderHook(() => useWorkflowDeviceDraft(lifetime, 'new'));
    const snapshot = reopened.getCurrent().recovered?.snapshot;
    expect(snapshot?.triggers.rows).toEqual([]);
    expect(snapshot?.incompleteTriggers.pending).toEqual([{
        clientId: 'queue', enabled: true, when: { kind: 'pluginEvent', value: null, eventRef },
        eventSeed: { eventRef, setupInput: {}, initialFilter: filter },
    }]);
    await reopened.unmount();
});

it('reopens an unsaved Store copy still knowing the listing it came from', async () => {
    const draft = deviceDraft('Custom review');
    const storeCopy = { lineage: { source: { sourceId: 'community', itemId: 'custom-review', version: '1' }, baseContentHash: 'a'.repeat(64) }, automations: [] };
    const editor = await renderHook(() => useWorkflowDeviceDraft(lifetime, 'new'));
    editor.getCurrent().write({ ...draft, snapshot: { ...draft.snapshot, draft: { ...draft.snapshot.draft, storeCopy } } });
    await editor.unmount();
    const reopened = await renderHook(() => useWorkflowDeviceDraft(lifetime, 'new'));
    expect(reopened.getCurrent().recovered?.snapshot.draft.storeCopy).toEqual(storeCopy);
    await reopened.unmount();
});

it('recovers unfinished JSON as an input repair without mistaking it for a null default', async () => {
    const source = deviceDraft('Review');
    const baseline: WorkflowDeviceDraft['snapshot'] = { ...source.snapshot, description: 'Unpublished notes', draft: {
        ...createWorkflowEditorDraft({ draftId: 'draft', name: 'Review', blocks: [{ kind: 'finish', id: 'finish', outcome: 'no_work' }] }),
        inputs: [{ name: 'payload', valueType: 'json', required: false, default: null }] as const,
    } };
    const field = 'wf-input-0-default';
    let snapshot = baseline;
    function Host() {
        const device = useWorkflowDeviceDraft(lifetime, 'json-input');
        const [current, setCurrent] = React.useState(() => device.recovered?.snapshot ?? baseline);
        snapshot = current;
        return <WorkflowInputsEditor testIDPrefix="wf" inputs={current.draft.inputs} onChange={(inputs) => {
            const updated = { ...current, draft: setWorkflowInputs(current.draft, inputs) };
            setCurrent(updated);
            device.write({ baseRevision: null, snapshot: updated });
        }} />;
    }
    const inputLabel = (screen: Awaited<ReturnType<typeof renderScreen>>) =>
        screen.findHostByTestId(field)?.props.accessibilityLabel;
    let screen = await renderScreen(<Host />);
    const expectedLabel = inputLabel(screen);
    const unfinished = '{"amount":';
    await act(async () => screen.changeTextByTestId(field, unfinished));
    expect(validateWorkflowEditorDraft(snapshot.draft)).toMatchObject({
        valid: false, issues: expect.arrayContaining([expect.objectContaining({ path: '/inputs/0/default' })]),
    });
    expect.soft(listWorkflowDraftDifferences(snapshot.draft, baseline.draft).settings).toBe(true);
    await screen.unmount();

    screen = await renderScreen(<Host />);
    expect.soft(screen.findHostByTestId(field)?.props.value).toBe(unfinished);
    expect.soft(inputLabel(screen)).not.toBe(expectedLabel);
    expect.soft(snapshot.description).toBe('Unpublished notes');
    expect.soft(validateWorkflowEditorDraft(snapshot.draft)).toMatchObject({
        valid: false, issues: expect.arrayContaining([expect.objectContaining({ path: '/inputs/0/default' })]),
    });
    const object = { sourceConfig: 'blue' };
    for (const value of [null, object]) {
        await act(async () => screen.changeTextByTestId(field, JSON.stringify(value)));
        const validation = validateWorkflowEditorDraft(snapshot.draft);
        expect(validation.valid).toBe(true);
        expect(resolveWorkflowRunStartInputsV1(validation.normalizedDefinition!, undefined)).toEqual({ payload: value });
        expect(inputLabel(screen)).toBe(expectedLabel);
    }
    await screen.unmount();
});

const decision = (decisionMode: NonNullable<WorkflowStep['decisionMode']>): WorkflowStep => ({
    kind: 'step', id: 'decide', document: { text: 'Classify it', references: [], attachments: [] },
    input: [], result: { kind: 'text' }, decisionMode,
});
const loop = (maxIterations: number): WorkflowBlock => ({
    kind: 'loop', id: 'repeat', repetition: { kind: 'until', maxIterations,
        stopWhen: { kind: 'exists', value: { kind: 'literal', value: true } } },
    body: [{ kind: 'wait', id: 'check', document: { text: 'Check the result', references: [], attachments: [] } }],
});

it.each([
    { kind: 'zero retry attempts', unfinished: { ...decision({ kind: 'yesno' }), retry: { maxAttempts: 0 } },
        corrected: decision({ kind: 'yesno' }), path: '/blocks/0/retry/maxAttempts' },
    { kind: 'an unfinished timeout', unfinished: { ...decision({ kind: 'yesno' }), timeoutMs: Number.NaN },
        corrected: decision({ kind: 'yesno' }), path: '/blocks/0/timeoutMs' },
    { kind: 'empty Choice', unfinished: decision({ kind: 'choice', choices: [] }),
        corrected: decision({ kind: 'choice', choices: ['Pass', 'Fail'] }), path: '/blocks/0/decisionMode/choices' },
    { kind: 'one Choice', unfinished: decision({ kind: 'choice', choices: ['Pass'] }),
        corrected: decision({ kind: 'choice', choices: ['Pass', 'Fail'] }), path: '/blocks/0/decisionMode/choices' },
    { kind: 'one Score bound', unfinished: decision({ kind: 'score', min: 0, max: Number.NaN }),
        corrected: decision({ kind: 'score', min: 0, max: 10 }), path: '/blocks/0/decisionMode/max' },
    { kind: 'a cleared loop bound', unfinished: loop(Number.NaN), corrected: loop(2), path: '/blocks/0/repetition/maxIterations' },
    { kind: 'a cleared condition limit', unfinished: {
        ...decision({ kind: 'yesno' }), onlyWhen: {
            kind: 'not', condition: {
                kind: 'threshold', direction: 'below', threshold: Number.NaN, seasonality: 'none', cooldownMs: 0,
                series: { kind: 'result', producer: { blockId: 'earlier', scope: { kind: 'current' } }, path: [] },
            },
        },
    } satisfies WorkflowBlock, corrected: decision({ kind: 'yesno' }), path: '/blocks/0/onlyWhen/condition/threshold' },
])('recovers unrelated edits beside $kind and still requires a repair', async ({ unfinished, corrected, path }) => {
    const original = deviceDraft('Triage');
    const draft = { ...original, snapshot: {
        ...original.snapshot, description: 'Keep my description',
        draft: createWorkflowEditorDraft({ draftId: 'draft', name: 'Triage', blocks: [unfinished],
            defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
        }),
    } };
    const editor = await renderHook(() => useWorkflowDeviceDraft(lifetime, 'decision'));
    editor.getCurrent().write(draft);
    await editor.unmount();

    const reopened = await renderHook(() => useWorkflowDeviceDraft(lifetime, 'decision'));
    expect(reopened.getCurrent().failed).toBe(false);
    const recovered = reopened.getCurrent().recovered!.snapshot;
    expect(recovered.description).toBe('Keep my description');
    expect(recovered.draft.blocks).toMatchObject([unfinished]);
    expect(validateWorkflowEditorDraft(recovered.draft)).toMatchObject({
        valid: false, issues: expect.arrayContaining([expect.objectContaining({ path })]),
    });
    expect(validateWorkflowEditorDraft({ ...recovered.draft, blocks: [corrected] }).valid).toBe(true);
    await reopened.unmount();
});

it('keeps changed steps of a Run without their private values, and says when a new step lost some', () => {
    const secret = 'not-for-this-device';
    const running = { kind: 'step', id: 'write', document: { text: 'Write it' }, execution: { environmentVariables: { TOKEN: secret } } };
    const definitionOf = (...blocks: readonly unknown[]) => WorkflowDefinitionV1Schema.parse({ version: 1, defaults: { environmentVariables: { TOKEN: secret } }, blocks });
    const seen = definitionOf(running);
    const edited = definitionOf({ ...running, document: { text: 'Write it well' } });
    writeWorkflowRunStepsDeviceDraft(lifetime.scope, 'run-1', { change: { seen, edited, leftOut: ['write'], moved: ['write'] }, question: 'asked' });
    expect(storedKeys().map(key => getPersistenceStorage().getString(key)).join()).not.toContain(secret);
    const kept = readWorkflowRunStepsDeviceDraft(lifetime.scope, 'run-1');
    expect(kept).toMatchObject({ change: { edited: { blocks: [{ document: { text: 'Write it well' } }] }, leftOut: ['write'], moved: ['write'] }, question: 'asked' });
    // The Run still holds what its own steps lost here.
    expect(kept?.omittedPrivateValues).toBeUndefined();
    expect(readWorkflowRunStepsDeviceDraft({ ...lifetime.scope, accountId: 'somebody-else' }, 'run-1')).toBeNull();

    const added = { kind: 'action', id: 'post', actionId: 'example.unknown/post', input: { token: { kind: 'literal', value: secret } } };
    writeWorkflowRunStepsDeviceDraft(lifetime.scope, 'run-1', { change: { seen, edited: definitionOf(running, added), leftOut: [], moved: [] } });
    expect(storedKeys().map(key => getPersistenceStorage().getString(key)).join()).not.toContain(secret);
    expect(readWorkflowRunStepsDeviceDraft(lifetime.scope, 'run-1')?.omittedPrivateValues).toBe(true);
    writeWorkflowRunStepsDeviceDraft(lifetime.scope, 'run-1', null);
    expect(storedKeys()).toEqual([]);
});
