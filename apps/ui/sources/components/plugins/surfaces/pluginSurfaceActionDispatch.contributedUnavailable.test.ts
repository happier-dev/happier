import { describe, expect, it } from 'vitest';
import { PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';

import { dispatchPluginSurfaceAction } from './pluginSurfaceActionDispatch';

const CODE = 'plugin_surface_contributed_action_unavailable';
const action = { pluginId: 'acme.provider', localId: 'read' };
const daemonAction = PluginProjectedActionV2Schema.parse({
    id: action.localId, pluginId: action.pluginId, occurrenceId: 'provider-1',
    title: 'Read', scopes: ['global'], surfaces: ['ui'],
    execution: { target: 'daemon' }, dangerLevel: 'safe', available: true,
});
const machine = { machineId: 'machine-a', execute: async () => ({ supported: true as const, result: { ok: true as const, result: null } }) };

describe('contributed daemon Action binding refusal', () => {
    it('names the missing Machine binding', async () => {
        const outcome = await dispatchPluginSurfaceAction({ action, resolveContributedAction: () => daemonAction });
        expect(outcome).toMatchObject({ ok: false, reason: CODE, diagnostics: [CODE, `${CODE}:binding_missing`] });
    });

    it('names the missing binding when the Action reads a Session operand', async () => {
        const session = PluginProjectedActionV2Schema.parse({ ...daemonAction, sessionTarget: { field: 'sessionId', cardinality: 'one' } });
        const outcome = await dispatchPluginSurfaceAction({ action, input: { sessionId: 'session-a' },
            resolveContributedAction: () => session });
        expect(outcome).toMatchObject({ ok: false, reason: CODE, diagnostics: [CODE, `${CODE}:binding_missing`] });
    });

    it('names a mount whose Machine interaction is disabled, even with a binding present', async () => {
        const outcome = await dispatchPluginSurfaceAction({ action, resolveContributedAction: () => daemonAction,
            contributedAction: machine, isContributedActionAvailable: () => false });
        expect(outcome).toMatchObject({ ok: false, reason: CODE, diagnostics: [CODE, `${CODE}:interaction_disabled`] });
    });
});
