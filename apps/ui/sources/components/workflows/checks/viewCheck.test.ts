import { describe, expect, it } from 'vitest';
import { decideWorkflowMetricAlertObservation } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { buildCheckMessage, buildViewCheckCondition, buildViewCheckWrite, checkLimitStep, defaultCheckSchedule, readCheckTellings, readViewChecks,
    renderCheckMessage, roundToStep, suggestCheckLimit, type ViewCheckValue } from './viewCheck';

const day = 86_400_000;
const start = Date.UTC(2026, 1, 23);
const source = { viewRef: { artifactId: 'view-1', revision: { headerVersion: 1, bodyVersion: 2 } }, granularity: 'day' as const };
const value: ViewCheckValue = { side: 'below', limit: 50, title: 'Baskets below 50', sendTo: [], when: defaultCheckSchedule('day'),
    message: buildCheckMessage(number => `${number}. You wanted to know below 50.`, 'Value') };
const readings = (values: readonly number[]) => ({
    periods: values.map((entry, index) => ({ period: { from: start + index * day, to: start + (index + 1) * day }, value: entry })),
    previewRange: { from: start, to: start + values.length * day },
});
const saved = (check: ViewCheckValue): WorkflowTriggerSetV1 => {
    const built = buildViewCheckWrite(source, check, 'machine-1');
    if (!built.ready) throw new Error(built.missing);
    return { automationId: 'check-1', revision: 1, enabled: true, health: 'available', target: built.write.target, project: built.write.project,
        triggers: [{ ...built.write.trigger, id: 'trigger-1', enabled: true, revision: 1, nextRunAt: null }] } as unknown as WorkflowTriggerSetV1;
};

describe('a check of a saved Data View', () => {
    it('saves the checked View as the notification destination', () => {
        const set = saved(value);
        expect(set.target).toMatchObject({ definition: { blocks: [expect.anything(), { input: {
            open: { kind: 'literal', value: { kind: 'data_view', artifactId: 'view-1', revision: 2 } },
        } }] } });
    });

    it('opens a saved check with the same sentence, message and schedule', () => {
        const [record] = readViewChecks([saved(value)], 'view-1');
        expect(record).toMatchObject({ kind: 'window', triggerId: 'trigger-1', machineId: 'machine-1', value });
        expect(readViewChecks([saved(value)], 'view-2')).toEqual([]);
    });

    it('leaves a check somebody added a step to for the trigger window', () => {
        const set = saved(value);
        if (set.target?.kind !== 'inline') throw new Error('Expected steps');
        const notice = set.target.definition.blocks[1]!;
        const changed = { ...set, target: { ...set.target, definition: { ...set.target.definition, blocks: [...set.target.definition.blocks, { ...notice, id: 'again' }] } } };
        expect(readViewChecks([changed], 'view-1')).toMatchObject([{ kind: 'other', triggerId: 'trigger-1' }]);
    });

    it('names what is missing', () => {
        expect(buildViewCheckWrite(source, { ...value, limit: null }, null)).toMatchObject({ missing: 'limit' });
        expect(buildViewCheckWrite(source, value, null)).toMatchObject({ missing: 'machine' });
    });

    it('tells once per breach, and again only after a normal day', () => {
        const told = readCheckTellings(readings([60, 48, 47, 46, 62, 49, 70]), 'below', 50);
        expect(told.map(entry => entry.value)).toEqual([48, 49]);
        expect(readCheckTellings(readings([60, 50, 60]), 'below', 50)).toEqual([]);
        // The saved rule stays quiet for as long as the breach lasts, like the preview says.
        const condition = buildViewCheckCondition('below', 50);
        const first = decideWorkflowMetricAlertObservation({ condition, evaluation: { kind: 'anomaly' }, periodTo: start, prior: null, now: start });
        if (first.kind !== 'deliver') throw new Error('Expected a notice');
        expect(decideWorkflowMetricAlertObservation({ condition, evaluation: { kind: 'anomaly' }, periodTo: start + 400 * day,
            prior: { ...first.state, lastDeliveredAt: start }, now: start + 400 * day }).kind).toBe('cooldown');
    });

    it('writes the number it read into the message', () => {
        expect(renderCheckMessage(value.message, 47)).toBe('47. You wanted to know below 50.');
    });

    it('starts at a round number the chart can show', () => {
        const { periods } = readings([61, 59, 63, 60, 48, 62, 71, 70, 47, 66]);
        expect(suggestCheckLimit(periods, 'below')).toBe(48);
        expect(suggestCheckLimit([], 'below')).toBeNull();
        expect(checkLimitStep(47, 71)).toBe(0.5);
        expect(roundToStep(0.30000000000000004, 0.1)).toBe(0.3);
    });
});
