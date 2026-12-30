import type { PluginAccountApi } from '@happier-dev/plugin-sdk';
import { managedCustodyDefaultActionIds } from '../../plugins/runtime/invocation/actions/managedCustody.actionIds.testkit';

/** Authored native effect boundary; foreground inspection and deletion keep Home settlement real. */
export function activate(api: PluginAccountApi) {
    for (const id of managedCustodyDefaultActionIds) {
        api.actions.register(id, async (): Promise<Record<string, string | number>> => {
            if (id === 'inspect') return { observedAt: 12, availability: 'present', power: 'stopped', storage: 'retained' };
            if (id !== 'destroy') throw new Error(`Unexpected native role: ${id}`);
            return { kind: 'confirmed' };
        });
    }
}
