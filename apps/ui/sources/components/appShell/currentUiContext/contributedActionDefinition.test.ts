import { describe, expect, it } from 'vitest';

import { PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';

import { projectedActionToDefinition } from './contributedActionDefinition';

describe('projectedActionToDefinition', () => {
    it('carries the question, the verb and the finality an Action declares, without its hidden operands', () => {
        const action = PluginProjectedActionV2Schema.parse({
            pluginId: 'acme.preview', id: 'clear', occurrenceId: 'occurrence-1', title: 'Clear preview', description: 'For agents only.',
            scopes: ['global'], surfaces: ['ui'], execution: { target: 'daemon' }, available: true, dangerLevel: 'destructive',
            confirmVerb: { key: 'acme.clear', fallback: 'Clear' }, irreversible: true, secretInputPaths: ['token'],
            confirmation: {
                title: { key: 'acme.clearQuestion', fallback: 'Clear this preview?' },
                body: { key: 'acme.clearBody', fallback: 'It stops loading for everybody.' },
                inputFields: [{ path: 'name', title: { key: 'acme.name', fallback: 'Preview' } }, { path: 'token', title: 'Token' }],
            },
        });

        expect(projectedActionToDefinition(action, null)).toMatchObject({
            confirmVerb: 'Clear', irreversible: true, sideEffectClass: 'danger',
            confirmation: { title: 'Clear this preview?', body: 'It stops loading for everybody.', inputFields: [{ path: 'name', title: 'Preview' }] },
        });
    });
});
