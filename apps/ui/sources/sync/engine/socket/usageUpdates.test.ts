import { afterEach, describe, expect, it } from 'vitest';
import { USAGE_SOURCES_INVALIDATION_EVENT_V1 } from '@happier-dev/protocol/usage/usageSources';

import { subscribeHomeAccountChange, type HomeAccountChangeEvent } from '@/sync/runtime/orchestration/homeAccountChange';
import { applyUsageSocketUpdate } from './usageUpdates';

describe('applyUsageSocketUpdate (W8-FIN-02)', () => {
    const unsubscribes: Array<() => void> = [];

    afterEach(() => {
        for (const dispose of unsubscribes.splice(0)) dispose();
    });

    it.each([
        { type: 'usage' as const, id: 'usage-1', timestamp: 1, key: 'k', tokens: {}, cost: {} },
        { type: USAGE_SOURCES_INVALIDATION_EVENT_V1, machineId: 'machine-1', installationId: 'installation-1' },
    ])('does not invalidate workflow triggers, definitions, plugin sources, or automation runs on ephemeral $type updates', (update) => {
        const events: HomeAccountChangeEvent[] = [];
        unsubscribes.push(subscribeHomeAccountChange(event => { events.push(event); }));

        applyUsageSocketUpdate(update, 'home-1', 'acc-1');

        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({
            serverId: 'home-1',
            workflowTriggersAffect: false,
            workflowDefinitionsAffect: false,
            workflowPluginSourcesAffect: false,
            automationRunsAffect: false,
        });
    });
});
