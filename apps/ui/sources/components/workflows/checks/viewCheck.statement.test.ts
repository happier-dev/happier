import { manifest as installedManifest } from '@happier-dev/plugins-database-workbench/manifest';
import { expect, it } from 'vitest';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest';
import { WorkflowTriggerSetV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { executeWorkflowAnomalyBacktestV1 } from '@happier-dev/protocol/workflows/workflowAnomalyBacktestV1';

import { createDatabaseStatementCheckSource } from '@happier-dev/plugins-database-workbench/statement-check';
import { listPluginCheckReadings } from './checkPluginReadings';
import { buildScriptCheckWrite, readScriptCheck } from './scriptCheck';
import { AT_ONCE, CHECK_LOOK_STEP_ID, buildCheckMessage, buildViewCheckWrite, defaultCheckSchedule, readViewChecks,
    type CheckLookStep, type ViewCheckInvestigation, type ViewCheckValue } from './viewCheck';

const manifest = PluginManifestV2Schema.parse(installedManifest);

it('schedules an ordinary check for the chosen statement and begins with two fresh looks', async () => {
    const target = { kind: 'connection', ownerAccountId: 'owner', connectionId: 'warehouse' } as const;
    const source = createDatabaseStatementCheckSource({
        target, placement: { serverId: 'home', accountId: 'reader', machineId: 'database-machine', installationId: 'installation' },
    }, 'chosen-statement');
    if (!source) throw new Error('Expected the saved connection to offer a statement check');
    const declaredActions = manifest.contributes.actions;
    if (!declaredActions) throw new Error('Expected the installed plugin to declare Actions');
    const actions = declaredActions.map(entry => ({ ...entry, pluginId: manifest.id, available: true }));
    const readings = listPluginCheckReadings(actions, 'database-machine');
    expect(readings).toHaveLength(1);
    const [reading] = readings;
    if (!reading) throw new Error('Expected the installed statement reading');
    expect(reading.canPreview).toBe(false);
    expect(reading.select({ target })).toBeUndefined();
    const picked = reading.select({ target, statementKey: 'chosen-statement' });
    expect(picked).toEqual(source);
    if (!picked?.machineId) throw new Error('Expected the selected operands to make a source on its Machine');
    // Losing the installed Action removes the offer. An existing selection is still writable for repair.
    expect(listPluginCheckReadings(actions.map(entry => ({ ...entry, available: false })), 'database-machine')).toEqual([]);
    expect(listPluginCheckReadings([], 'database-machine')).toEqual([]);
    const draft = buildViewCheckWrite(picked, {
        side: 'above', limit: 30, title: 'Slow statement', sendTo: [], when: defaultCheckSchedule('hour'), care: AT_ONCE,
        message: buildCheckMessage(value => value, 'Duration', ['reading', 'value']),
    }, picked.machineId);
    expect(draft).toMatchObject({ ready: true, write: {
        project: { machineId: 'database-machine' },
        target: { definition: { blocks: [
            { report: { kind: 'reading', previousSampleInput: 'previousSample' }, input: {
                action: { kind: 'literal', value: source.binding.action },
                requiredReadOnly: { kind: 'literal', value: true },
                input: { kind: 'object', fields: {
                    target: { kind: 'literal', value: target },
                    statementKey: { kind: 'literal', value: 'chosen-statement' },
                } },
            } },
            { onlyWhen: { kind: 'threshold', direction: 'above', threshold: 30, series: { path: ['reading'] } } },
        ] } },
    } });
    if (!draft.ready) throw new Error('Expected the check to be ready');
    const look = draft.write.target.definition.blocks[0];
    if (look?.kind !== 'action') throw new Error('Expected a first look');
    expect(look.input.input).toMatchObject({
        kind: 'object',
        fields: { operation: { kind: 'literal', value: 'statement.mean_time' } },
    });
    if (look.input.input?.kind !== 'object') throw new Error('Expected source operands');
    expect(look.input.input.fields).not.toHaveProperty('previousSample');
    expect(look.input.input.fields).not.toHaveProperty('range');
    await expect(executeWorkflowAnomalyBacktestV1({
        source: picked.binding, previewTo: Date.UTC(2026, 11, 1),
        kind: 'threshold', direction: 'above', threshold: 30, seasonality: 'none',
    }, async () => { throw new Error('No historical database counters can be requested'); })).resolves.toEqual({
        ok: true, result: { kind: 'unavailable', reason: 'previous_sample_required' },
    });
});

const qualified = createDatabaseStatementCheckSource({
    target: { kind: 'connection', ownerAccountId: 'owner', connectionId: 'warehouse' },
    placement: { serverId: 'home', accountId: 'reader', machineId: 'computer', installationId: 'installation' },
}, 'chosen-statement');
const workspace = { serverId: 'home', workspaceId: 'checkout', machineId: 'computer', rootPath: '/project' };
const script = { workspace, name: 'benchmark', expectedReading: { measure: 'checkout time', unit: 'seconds', subject: 'checkout' } };
const step: CheckLookStep = { kind: 'step', id: CHECK_LOOK_STEP_ID, document: { text: 'Read the crossing', references: [], attachments: [] },
    input: [], result: { kind: 'text' } };
const crossingInputs = { current: 'value', allowed: 'limit', when: 'period' } as const;
const workflowRef = 'b6b846ff-ec80-414c-99b9-f9a14457a29d';
const responses: ViewCheckInvestigation[] = [
    { name: 'Agent', step },
    { name: 'Workflow', workflowRef, inputs: {}, crossingInputs },
    { name: 'Prompt', savedResponse: { kind: 'prompt', step, promptArtifactId: '4bf00e99-d323-4d02-8701-b05929130b94', crossingInputs } },
    { name: 'Automation', savedResponse: { kind: 'automation', automationId: '874dde09-d23f-402f-a586-531092a4f563', crossingInputs } },
    { name: 'Script', savedResponse: { kind: 'script', workspace, scriptName: 'follow-up', crossingInputs } },
    { name: 'Experiment', workflowRef, inputs: { objective: 'Reduce latency' }, project: { machineId: 'computer', directory: '/project' } },
];

it.each(responses)('reopens and edits the $name response for either chartless source', investigation => {
    if (!qualified) throw new Error('Expected the statement source');
    const source = qualified;
    const value: ViewCheckValue = { side: 'above', limit: 30, title: 'Latency', sendTo: [], when: defaultCheckSchedule('hour'),
        care: AT_ONCE, message: buildCheckMessage(token => `Latency is ${token}`, 'Duration', ['reading', 'value']), investigation };
    for (const kind of ['qualified', 'script']) {
        const write = (value: ViewCheckValue) => kind === 'qualified'
            ? buildViewCheckWrite(source, value, 'computer') : buildScriptCheckWrite(script, value, 'computer');
        const open = (draft: ReturnType<typeof write>) => {
            if (!draft.ready) throw new Error(draft.missing);
            const set = WorkflowTriggerSetV1Schema.parse({ automationId: 'check-1', revision: 1, enabled: true, health: 'available',
                target: draft.write.target, project: draft.write.project, triggers: [{ ...draft.write.trigger, id: 'trigger-1',
                    revision: 1, enabled: true, createdAt: 0, updatedAt: 0, nextRunAt: null, triggerDefinitionEnvelope: null }] });
            if (kind === 'qualified') {
                const record = readViewChecks([set], source)[0];
                if (record?.kind !== 'window' || record.looker !== 'computer') throw new Error('The qualified check did not reopen');
                return record.value;
            }
            const record = readScriptCheck(set);
            if (!record) throw new Error('The script check did not reopen');
            return record.value;
        };
        const written = write(value);
        if (!written.ready) throw new Error(written.missing);
        expect(written.write.target.definition.blocks[1]).not.toHaveProperty('input.open');
        const reopened = open(written);
        expect(reopened.investigation).toEqual(investigation);
        expect(open(write({ ...reopened, limit: 42 }))).toMatchObject({ limit: 42, investigation });
    }
});

it('advertises the statement reading in the installed Action catalog', () => {
    expect(manifest.contributes.actions).toContainEqual(expect.objectContaining({
        workflowReading: expect.objectContaining({ measure: 'database.statement.mean_time', previousSampleInput: 'previousSample' }),
    }));
});

it('declares dependent Action options for choosing a statement', () => {
    const reading = manifest.contributes.actions?.find(entry => entry.workflowReading);
    expect(reading?.inputHints?.fields).toEqual(expect.arrayContaining([
        expect.objectContaining({ path: 'target', inputType: { pluginId: manifest.id, localId: 'statement-check-target' } }),
        expect.objectContaining({ path: 'statementKey', optionsDraftDependencies: ['target'] }),
    ]));
});
