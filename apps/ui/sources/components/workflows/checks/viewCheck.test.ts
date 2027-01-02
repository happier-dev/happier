import { describe, expect, it } from 'vitest';
import { bindProductAnalyticsReadingV1 } from '@happier-dev/database-protocol/v1';
import { NOTIFICATION_NOTIFY_ME_ACTION_ID } from '@happier-dev/protocol/actions/notificationConfigurationActionIds';
import { DISCUSSION_READ_ACTION_ID_V1 } from '@happier-dev/protocol/discussions/actionIds';
import { WorkflowTriggerAddRequestV1Schema, type WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import type { HostedDataViewAutomationDelivery } from '@/sync/domains/workflows/hostedDataViewDeliveryBroker';

import { AT_ONCE, buildCheckMessage, buildDiscussionListCheckWrite, buildHomeCheckWrite, buildViewCheckWrite, checkDomain, checkLimitStep, defaultCheckSchedule, readCheckDays, readComputerCheck, readCheckGaps, readHomeCheckImproveSetup, readViewCheckLimits, readViewChecks,
    renderCheckMessage, roundToStep, suggestCheckLimit, suggestCheckSide, CHECK_LOOK_STEP_ID, type CheckSavedResponse, type ViewCheckValue } from './viewCheck';

const day = 86_400_000;
const start = Date.UTC(2026, 1, 23);
const source = { viewRef: { artifactId: 'view-1', revision: { headerVersion: 1, bodyVersion: 2 } }, granularity: 'day' as const };
const value: ViewCheckValue = { side: 'below', limit: 50, title: 'Baskets below 50', sendTo: [], when: defaultCheckSchedule('day'), care: AT_ONCE,
    message: buildCheckMessage(number => `${number}. You wanted to know below 50.`, 'Value') };
const readings = (values: readonly number[], counts?: readonly number[]) => ({
    series: { periods: values.map((entry, index) => ({ period: { from: start + index * day, to: start + (index + 1) * day }, value: entry,
        ...(counts ? { sampleCount: counts[index]! } : {}) })), provenance: { queryRef: { rowId: 'baskets' }, completeness: { complete: true } } },
    previewRange: { from: start, to: start + values.length * day },
});
const saved = (check: ViewCheckValue): WorkflowTriggerSetV1 => {
    const built = buildViewCheckWrite(source, check, 'machine-1');
    if (!built.ready) throw new Error(built.missing);
    return { automationId: 'check-1', revision: 1, enabled: true, health: 'available', target: built.write.target, project: built.write.project,
        triggers: [{ ...built.write.trigger, id: 'trigger-1', enabled: true, revision: 1, nextRunAt: null }] } as unknown as WorkflowTriggerSetV1;
};

it('saves the chosen Discussion list, rule and delivery as an ordinary Workflow trigger', () => {
    const source = { kind: 'discussion_list', discussionId: '018f768d-7a8a-7aa0-8d11-111111111111',
        askedRequestFields: ['question', 'createdAt'], change: 'new_unanswered' } as const;
    const message = { kind: 'text', document: { text: 'Open the new request in your Inbox.', references: [] }, input: [] } satisfies ViewCheckValue['message'];
    const built = buildDiscussionListCheckWrite(source, { title: 'Unanswered requests', message,
        sendTo: [{ channelId: 'push' }], when: defaultCheckSchedule('hour') }, 'discussion-reader');
    if (!built.ready) throw new Error(built.missing);
    const request = WorkflowTriggerAddRequestV1Schema.parse(built.write);
    expect(request).toMatchObject({
        project: { machineId: 'discussion-reader' }, trigger: { kind: 'schedule', schedule: { kind: 'interval', everyMs: 3_600_000 } },
        target: { kind: 'inline', definition: { blocks: [
            { id: 'requests', actionId: DISCUSSION_READ_ACTION_ID_V1, input: {
                discussionId: { kind: 'literal', value: source.discussionId },
                askedRequestFields: { kind: 'literal', value: source.askedRequestFields },
            } },
            { actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID, onlyWhen: {
                kind: 'list_changed', producer: { blockId: 'requests', scope: { kind: 'current' } }, change: source.change,
            }, input: { title: { kind: 'literal', value: 'Unanswered requests' }, message,
                channels: { kind: 'literal', value: ['push'] } } },
        ] } },
    });
});

it('writes the selected chart and reopens its rule and delivery for the exact selection', () => {
    const machineId = 'selected-collector';
    const binding = bindProductAnalyticsReadingV1({
        source: { kind: 'product-analytics', collectorMachineId: machineId, query: { operation: 'trend', input: {
            serverId: 'home', environmentId: 'checkout-production', since: start, until: start + day,
            bucketMs: 14_400_000, event: 'checkout_started',
        } } },
        presentation: { kind: 'chart', measure: 'uniqueActors' },
    });
    if (!binding) throw new Error('Expected the selected Analytics chart to offer a reading');
    const source = { kind: 'qualified' as const, machineId, binding };
    const check = { ...value, notifyOnMissingUpdates: true,
        message: buildCheckMessage(number => `You asked for ${number}.`, 'Value', ['reading', 'value']),
    };
    const built = buildViewCheckWrite(source, check, source.machineId);
    if (!built.ready) throw new Error(built.missing);
    expect(built).toMatchObject({ ready: true, write: {
        project: { machineId: source.machineId },
        target: { definition: { blocks: [
            { report: { kind: 'reading' }, input: {
                action: { kind: 'literal', value: source.binding.action },
                requiredReadOnly: { kind: 'literal', value: true },
                input: { kind: 'object', fields: {
                    selection: { kind: 'literal', value: source.binding.inputs.selection },
                    range: { kind: 'metric_series_range', granularity: source.binding.granularity },
                } },
            } },
            { onlyWhen: { notifyOnMissingUpdates: true, series: { path: ['reading'] } }, input: {
                message: { input: [{ path: ['reading', 'value'] }] },
            } },
        ] } },
    } });
    const set = { ...saved(check), target: built.write.target, project: built.write.project };
    expect(readViewChecks([set], source)).toMatchObject([{ kind: 'window', looker: 'computer', value: check }]);
    expect(readComputerCheck(set)).toMatchObject({ kind: 'window', looker: 'computer', machineId, value: check });
    expect(readViewChecks([set], { ...source, binding: { ...binding, granularity: 'day' } })).toEqual([]);
});

it('aims back from the warning limit and leaves either direction for the person', () => {
    const setup = { name: 'Checkout time', limit: 12.5, unit: 'ms',
        mustStay: ['The receipt stays readable'], note: 'Change the cache' } as const;
    expect(readHomeCheckImproveSetup({ ...setup, side: 'above' })).toEqual({
        objective: 'Checkout time', goodEnough: '12.5', comparator: 'lt', unit: 'ms',
        mustStay: ['The receipt stays readable'], note: 'Change the cache',
    });
    expect(readHomeCheckImproveSetup({ ...setup, side: 'below' }).comparator).toBe('gt');
    expect(readHomeCheckImproveSetup({ ...setup, side: 'either' }).comparator).toBeNull();
});

describe('a check of a saved Data View', () => {
    it('pins the exact chart on the saved Check trigger', () => {
        const built = buildViewCheckWrite(source, value, 'machine-1');
        if (!built.ready) throw new Error(built.missing);
        expect(WorkflowTriggerAddRequestV1Schema.parse(built.write).trigger).toMatchObject({ chartRef: source.viewRef });
    });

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

    it('reopens the explicitly saved Agent step with its target and inputs', () => {
        const check = { ...value, notifyOnMissingUpdates: true, investigation: { name: 'Basket count', step: {
            kind: 'step', id: 'investigate', execution: { agentTarget: {
                kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
            } }, document: { text: 'Explain what changed', references: [], attachments: [] },
            input: [{ kind: 'literal', value: 'Compare this with the store opening hours.' }], result: { kind: 'text' },
        } } } satisfies ViewCheckValue;
        const [record] = readViewChecks([saved(check)], 'view-1');
        expect(record).toMatchObject({ kind: 'window', looker: 'computer', value: check });
    });

    const savedResponses: readonly CheckSavedResponse[] = [
        { kind: 'prompt', promptArtifactId: '4bf00e99-d323-4d02-8701-b05929130b94',
            step: { kind: 'step', id: CHECK_LOOK_STEP_ID, execution: { agentTarget: {
                kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
            } }, document: { text: '', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
            crossingInputs: { total: 'value' } },
        { kind: 'script', scriptName: 'orders',
            workspace: { serverId: 'home', workspaceId: 'orders', machineId: 'machine-1', rootPath: '/repo' },
            crossingInputs: { low: 'limit' } },
        { kind: 'automation', automationId: '874dde09-d23f-402f-a586-531092a4f563' },
    ];
    it.each(savedResponses)('reopens the saved $kind choice from an ordinary Computer check', savedResponse => {
        const check = { ...value, investigation: { name: 'Basket count', savedResponse } } satisfies ViewCheckValue;
        const record = saved(check);
        const built = buildViewCheckWrite(source, check, 'machine-1');
        if (!built.ready) throw new Error(built.missing);
        WorkflowTriggerAddRequestV1Schema.parse(built.write);
        expect(readViewChecks([record], 'view-1')).toMatchObject([{ kind: 'window', looker: 'computer', value: check }]);
    });

    it('saves and reopens an ordinary Workflow companion with fixed inputs', () => {
        const check = { ...value, investigation: { name: 'Basket experiment', workflowRef: '018f768d-7a8a-7aa0-8d11-111111111111',
            inputs: { objective: 'More baskets', goodEnough: 10, mustStay: ['checkout'] } } } satisfies ViewCheckValue;
        const set = saved(check);
        expect(set.target).toMatchObject({ kind: 'inline', definition: { blocks: [
            {}, {}, { kind: 'workflow', workflowRef: check.investigation.workflowRef, runWhen: 'always',
                metricReaction: { name: check.investigation.name, notifyBlockId: 'notify' }, input: {
                    objective: { kind: 'literal', value: 'More baskets' }, goodEnough: { kind: 'literal', value: 10 },
                    mustStay: { kind: 'literal', value: ['checkout'] },
                } },
        ] } });
        expect(readViewChecks([set], 'view-1')).toMatchObject([{ kind: 'window', looker: 'computer', value: check }]);
    });

    it('saves and changes the crossing bindings on its own check without writing the chosen Workflow', () => {
        const investigation = { name: 'Basket count', workflowRef: '018f768d-7a8a-7aa0-8d11-111111111111',
            inputs: { message: 'Stock check' }, crossingInputs: { count: 'value', date: 'period', chart: 'view' } } as const;
        const check = { ...value, investigation };
        const first = saved(check);
        const [opened] = readViewChecks([first], 'view-1');
        if (opened?.kind !== 'window' || opened.looker !== 'computer') throw new Error('Expected to reopen the check');
        expect(opened.value.investigation).toEqual(investigation);
        const changed = { ...investigation, crossingInputs: { count: 'limit' as const } };
        expect(readViewChecks([saved({ ...opened.value, investigation: changed })], 'view-1'))
            .toMatchObject([{ kind: 'window', value: { investigation: changed } }]);
        const removed = saved({ ...opened.value, investigation: undefined });
        expect(removed.target).toMatchObject({ kind: 'inline', definition: { blocks: [expect.anything(), expect.anything()] } });
        expect(readViewChecks([removed], 'view-1')).toMatchObject([{ kind: 'window', value: { limit: value.limit } }]);
    });

    it('leaves a check somebody added a step to for the trigger window', () => {
        const set = saved(value);
        if (set.target?.kind !== 'inline') throw new Error('Expected steps');
        const notice = set.target.definition.blocks[1]!;
        const changed = { ...set, target: { ...set.target, definition: { ...set.target.definition, blocks: [...set.target.definition.blocks, { ...notice, id: 'again' }] } } };
        expect(readViewChecks([changed], 'view-1')).toMatchObject([{ kind: 'other', triggerId: 'trigger-1' }]);
    });

    it('opens a check of the Home with its rule and times, and leaves what it can’t show to the trigger window', () => {
        const built = buildHomeCheckWrite(value, source.viewRef);
        if (!built.ready) throw new Error(built.missing);
        expect(built.trigger).toMatchObject({ schedule: { kind: 'cron', timezone: 'UTC' } });
        const set = { automationId: 'home-1', revision: 1, enabled: true, health: 'available', hostedDataViewArtifactId: 'view-1',
            observationOnly: { kind: 'observationOnly', brokerDelivery: { input: {} }, brokerDeliveryReview: 'review' },
            triggers: [{ ...built.trigger, id: 'trigger-1', enabled: true, revision: 1, nextRunAt: null }] } as unknown as WorkflowTriggerSetV1;
        const read = (delivery: HostedDataViewAutomationDelivery | null) => readViewChecks([set], 'view-1', () => delivery);
        expect(read(built.delivery)).toMatchObject([{ kind: 'window', looker: 'home', triggerId: 'trigger-1', value: { side: 'below', limit: 50, care: AT_ONCE } }]);
        expect(readViewCheckLimits([set], 'view-1', () => built.delivery)).toEqual([{ automationId: 'home-1', enabled: true, side: 'below', limit: 50 }]);
        expect(read({ kind: 'alert', condition: {
            kind: 'anomaly', series: built.delivery.condition.series, cooldownMs: day,
            robustScoreThreshold: 3, minAbsoluteChange: 5, minPercentChange: 10, seasonality: 'weekday',
        } })).toMatchObject([{ kind: 'other' }]);
        const withTelegram = buildHomeCheckWrite({ ...value, telegram: {
            destination: { connectionId: 'orders-telegram', endpoint: { kind: 'direct', audience: 'direct', id: '61894' } },
            credential: { resourceId: '4aba6c97-0885-4efe-a3ab-588ca6768cf2', resourceRevision: 3 },
        } }, source.viewRef);
        if (!withTelegram.ready) throw new Error(withTelegram.missing);
        const [opened] = read(withTelegram.delivery);
        if (opened?.kind !== 'window' || opened.looker !== 'home') throw new Error('Expected the Home check with Telegram to open');
        expect(buildHomeCheckWrite(opened.value, source.viewRef)).toEqual(withTelegram);
        // A readable historical review after turning encryption back off must still open through the editor.
        const ended = { ...set, observationOnly: { ...set.observationOnly!, brokerDelivery: {} } } as WorkflowTriggerSetV1;
        expect(readViewChecks([ended], 'view-1', () => built.delivery)).toMatchObject([{ kind: 'sealed' }]);
        // An encrypted Account's list can't say what it sends; the window opens it.
        expect(read(null)).toMatchObject([{ kind: 'sealed' }]);
        expect(readViewChecks([set], 'view-1')).toHaveLength(1);
        expect(readViewChecks([set], 'view-2')).toEqual([]);
    });

    it('keeps the missing-update choice off on older checks and reopens it after opt-in', () => {
        const optedIn = { ...value, notifyOnMissingUpdates: true };
        expect(readViewChecks([saved(value)], 'view-1')).toMatchObject([{ kind: 'window', value: { notifyOnMissingUpdates: false } }]);
        expect(readViewChecks([saved(optedIn)], 'view-1')).toMatchObject([{ kind: 'window', value: { notifyOnMissingUpdates: true } }]);
        const home = buildHomeCheckWrite(optedIn, source.viewRef);
        if (!home.ready) throw new Error(home.missing);
        expect(home.delivery.condition).toMatchObject({ notifyOnMissingUpdates: true });
        const set = { automationId: 'home-1', revision: 1, enabled: true, health: 'available', hostedDataViewArtifactId: 'view-1',
            observationOnly: { kind: 'observationOnly', brokerDelivery: { input: {} }, brokerDeliveryReview: 'review' },
            triggers: [{ ...home.trigger, id: 'trigger-1', enabled: true, revision: 1, nextRunAt: null }] } as unknown as WorkflowTriggerSetV1;
        const delivery = { ...home.delivery, condition: { ...home.delivery.condition, cooldownMs: 2 * day } };
        const [opened] = readViewChecks([set], 'view-1', () => delivery);
        expect(opened).toMatchObject({ kind: 'window', looker: 'home', value: { notifyOnMissingUpdates: true, cooldownMs: 2 * day } });
        if (opened?.kind !== 'window' || opened.looker !== 'home') throw new Error('Expected the Home check to open');
        expect(buildHomeCheckWrite(opened.value, source.viewRef)).toMatchObject({ ready: true, delivery });
    });

    it('asks the Home for no more than one look in fifteen minutes', () => {
        const every = (minutes: number) => buildHomeCheckWrite({ ...value, when: { kind: 'schedule', schedule: null, expression: '', timezone: null, everyMs: minutes * 60_000 } }, source.viewRef);
        expect(every(14)).toMatchObject({ missing: 'too_often' });
        expect(every(15)).toMatchObject({ ready: true });
    });

    it('names what is missing', () => {
        expect(buildViewCheckWrite(source, { ...value, limit: null }, null)).toMatchObject({ missing: 'limit' });
        expect(buildViewCheckWrite(source, value, null)).toMatchObject({ missing: 'machine' });
    });

    it('tells once per breach, and again only after a normal day', () => {
        const told = readCheckDays(readings([60, 48, 47, 46, 62, 49, 70]), 'below', 50).told;
        expect(told.map(entry => entry.value)).toEqual([48, 49]);
        expect(readCheckDays(readings([60, 50, 60]), 'below', 50).told).toEqual([]);
    });

    it('waits for days in a row, passes over days with too small a count, and tells right away at the second limit', () => {
        const values = [60, 48, 60, 48, 47, 39, 38, 62];
        const told = (care: Partial<typeof AT_ONCE>, counts?: readonly number[]) =>
            readCheckDays(readings(values, counts), 'below', 50, { ...AT_ONCE, ...care }).told.map(entry => entry.value);
        expect(told({})).toEqual([48, 48]);
        expect(told({ readings: 2 })).toEqual([47]);
        expect(told({ readings: 3, secondLimit: 40 })).toEqual([39]);
        expect(told({ secondLimit: 40 })).toEqual([48, 48, 39]);
        // One that is closer than the first can't be saved, so it changes nothing.
        expect(told({ readings: 2, secondLimit: 60 })).toEqual([47]);
        // The first dip and the 47 have too few behind them: neither counts, and neither starts the count again.
        expect(told({ readings: 2, atLeast: 10 }, [90, 3, 90, 90, 3, 90, 90, 90])).toEqual([39]);
    });

    it('knows the days that wait, and the ones nobody could count between those that told', () => {
        const preview = readings([60, 48, 60, 48, 47, 39, 38, 62], [90, 90, 90, 90, 3, 90, 90, 90]);
        const care = { ...AT_ONCE, readings: 2, atLeast: 10 };
        const days = readCheckDays(preview, 'below', 50, care);
        expect(days.told.map(entry => entry.value)).toEqual([39]);
        // The 38 after it is the same breach, not a new wait.
        expect(days.waiting.map(entry => entry.value)).toEqual([48, 48]);
        expect(days.uncounted.map(entry => entry.value)).toEqual([47]);
        expect(readCheckGaps(preview, days, care)).toEqual([{ from: start + 4 * day, to: start + 5 * day }]);
        expect(readCheckGaps(preview, readCheckDays(preview, 'below', 50), AT_ONCE)).toEqual([]);
    });

    it('keeps how long it waits, the least count and the second limit through a Save', () => {
        const check = { ...value, care: { readings: 2, atLeast: 100, secondLimit: 40 } };
        expect(readViewChecks([saved(check)], 'view-1')).toMatchObject([{ kind: 'window', value: check }]);
        expect(buildViewCheckWrite(source, { ...value, care: { ...AT_ONCE, secondLimit: 60 } }, 'machine-1')).toMatchObject({ missing: 'second_limit' });
    });

    it('asks for one reading at once, also for a check saved before it could wait', () => {
        const set = saved(value);
        if (set.target?.kind !== 'inline') throw new Error('Expected steps');
        const [numbers, notice] = set.target.definition.blocks;
        if (notice?.kind !== 'action' || notice.onlyWhen?.kind !== 'threshold') throw new Error('Expected a notice');
        const { consecutiveReadings, ...before } = notice.onlyWhen;
        expect(consecutiveReadings).toBe(1);
        const older = { ...set, target: { ...set.target, definition: { ...set.target.definition, blocks: [numbers!, { ...notice, onlyWhen: before }] } } };
        expect(readViewChecks([older], 'view-1')).toMatchObject([{ kind: 'window', value }]);
    });

    it('writes the number it read into the message', () => {
        expect(renderCheckMessage(value.message, 47)).toBe('47. You wanted to know below 50.');
    });

    it('starts above when the numbers rest on zero, which nothing could go below', () => {
        expect(suggestCheckSide(readings([0, 0, 3, 0, 0]).series.periods)).toBe('above');
        expect(suggestCheckSide(readings([0, -4, 3, -2, 0]).series.periods)).toBe('below');
        expect(suggestCheckSide(readings([61, 59, 63]).series.periods)).toBe('below');
        expect(suggestCheckSide([])).toBe('below');
    });

    it('starts at a round number the chart can show', () => {
        const { series: { periods } } = readings([61, 59, 63, 60, 48, 62, 71, 70, 47, 66]);
        expect(suggestCheckLimit(periods, 'below')).toBe(48);
        expect(suggestCheckLimit([], 'below')).toBeNull();
        expect(checkLimitStep(47, 71)).toBe(0.5);
        expect(roundToStep(0.30000000000000004, 0.1)).toBe(0.3);
        // A limit far under the numbers still has its own side to be drawn on.
        expect(checkDomain(readings([70, 69, 67, 63]).series.periods, 50).min).toBeLessThan(50);
        expect(checkDomain(readings([61, 30]).series.periods, 50).min).toBe(0);
    });
});
