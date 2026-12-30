import { expect, it } from 'vitest';
import { executeWorkflowAnomalyBacktestV1 } from '@happier-dev/protocol/workflows/workflowAnomalyBacktestV1';

import { createDatabaseStatementCheckSource } from '@happier-dev/plugins-database-workbench/statement-check';
import { AT_ONCE, buildCheckMessage, buildViewCheckWrite, defaultCheckSchedule } from './viewCheck';

it('schedules an ordinary check for the chosen statement and begins with two fresh looks', async () => {
    const target = { kind: 'connection', ownerAccountId: 'owner', connectionId: 'warehouse' } as const;
    const source = createDatabaseStatementCheckSource({
        target, placement: { serverId: 'home', accountId: 'reader', machineId: 'database-machine', installationId: 'installation' },
    }, 'chosen-statement');
    if (!source) throw new Error('Expected the saved connection to offer a statement check');
    const draft = buildViewCheckWrite(source, {
        side: 'above', limit: 30, title: 'Slow statement', sendTo: [], when: defaultCheckSchedule('hour'), care: AT_ONCE,
        message: buildCheckMessage(value => value, 'Duration', ['reading', 'value']),
    }, source.machineId);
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
        source: source.binding, previewTo: Date.UTC(2026, 11, 1),
        kind: 'threshold', direction: 'above', threshold: 30, seasonality: 'none',
    }, async () => { throw new Error('No historical database counters can be requested'); })).resolves.toEqual({
        ok: true, result: { kind: 'unavailable', reason: 'previous_sample_required' },
    });
});
