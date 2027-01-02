import { manifest as installedManifest } from '@happier-dev/plugins-database-workbench/manifest';
import { expect, it } from 'vitest';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest';
import { executeWorkflowAnomalyBacktestV1 } from '@happier-dev/protocol/workflows/workflowAnomalyBacktestV1';

import { createDatabaseStatementCheckSource } from '@happier-dev/plugins-database-workbench/statement-check';
import { listPluginCheckReadings } from './checkPluginReadings';
import { AT_ONCE, buildCheckMessage, buildViewCheckWrite, defaultCheckSchedule } from './viewCheck';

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
