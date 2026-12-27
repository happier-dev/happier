import { afterEach, expect, it, vi } from 'vitest';
import { AutomationTriggerDefinitionInputSchema } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { renderHook } from '@/dev/testkit';
import { createWorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useWorkflowDeviceDraft, WORKFLOW_DEVICE_DRAFT_PREFIX, type WorkflowDeviceDraft } from './useWorkflowDeviceDraft';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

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

afterEach(() => { for (const key of storedKeys()) getPersistenceStorage().delete(key); });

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
    const editor = await renderHook(() => useWorkflowDeviceDraft(lifetime, 'new'));
    editor.getCurrent().write({ ...draft, snapshot: {
        ...draft.snapshot,
        draft: { ...draft.snapshot.draft, inputs: [{ name: 'payload', valueType: 'json', required: false, default: value }],
            onRunFailure: [{ ...action, execution: { environmentVariables: { API_KEY: privateValue } } }] },
        triggers: { ...draft.snapshot.triggers, rows: [{ identity: { clientId: 'existing' }, trigger, enabled: true }] },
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
    expect(recovered?.snapshot.draft.onRunFailure?.[0]).toEqual({ ...action, execution: {}, input: { public: { ...action.input.public, path: [] } } });
    expect(recovered?.snapshot.triggers.rows[0]?.trigger).toBeNull();
    expect(recovered?.snapshot.incompleteTriggers.pending[0]?.eventSeed?.setupInput).toEqual({});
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
