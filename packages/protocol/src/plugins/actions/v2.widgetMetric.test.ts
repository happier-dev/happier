import { describe, expect, it } from 'vitest';

import { PluginActionContributionV2Schema } from './v2.js';

const read = {
    id: 'chart/read', title: 'Chart', dangerLevel: 'safe', readOnly: true,
    execution: { target: 'daemon' }, scopes: ['global'], surfaces: ['ui'], placementBindings: [],
    resultSchema: { type: 'object' },
    widgetMetric: { template: 'figure', unit: { kind: 'currency', code: 'EUR' }, dataPath: 'value' },
};

describe('phone widget metric contributions', () => {
    it('retains the typed projection of an admitted read-only UI Action', () => {
        expect(PluginActionContributionV2Schema.parse(read).widgetMetric).toEqual(read.widgetMetric);
    });

    it.each([
        { readOnly: false },
        { dangerLevel: 'writesRemote' },
        { surfaces: ['agent'] },
        { resultSchema: undefined },
        { confirmation: { title: 'Confirm', body: 'Continue?' } },
    ])('refuses a widget metric on an ineligible Action (%j)', (overrides) => {
        const result = PluginActionContributionV2Schema.safeParse({ ...read, ...overrides });
        expect(result.error?.issues).toEqual(expect.arrayContaining([expect.objectContaining({ path: ['widgetMetric'] })]));
    });
});
