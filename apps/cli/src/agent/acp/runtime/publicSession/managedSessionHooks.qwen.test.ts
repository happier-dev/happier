import { expect, it } from 'vitest';

import { QWEN_ACP_RUNTIME_DEFINITION } from '../../../../../../../packages/plugins/qwen/src/agent/acp/definition';
import { createManagedSessionHookControl } from '@/session/actions/externalSessions/pluginSessionHookManagementHost';
import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';
import { createAcpManagedSessionHooks } from './managedSessionHooks';

it('lists Qwen hooks from the exact native Session and preserves read-only controls', async () => {
    const definition: AgentAcpRuntimeDefinition = QWEN_ACP_RUNTIME_DEFINITION;
    if (!definition.managedHooks) throw new Error('Qwen Session hook inventory is unavailable');
    const requests: unknown[] = [];
    let returnedSessionId = 'vendor-session';
    let vendorErrors = false;
    const hooks = createAcpManagedSessionHooks(definition.managedHooks, {
        getProviderSessionId: () => 'vendor-session',
        async requestExtension(methods, params) {
            requests.push({ methods, params });
            return {
                v: 1, sessionId: returnedSessionId, workspaceCwd: '/workspace', disabled: false,
                hooks: [{ kind: 'hook', eventName: 'Stop', source: 'session', enabled: true,
                    config: { type: 'command', name: 'review', command: 'internal command' }, hookId: 'native-hook' }],
                ...(vendorErrors ? { errors: [{ key: 'session_hooks', error: 'vendor private error' }] } : {}),
            };
        },
    });
    const control = createManagedSessionHookControl({ sessionId: 'managed-session', operations: hooks });
    const result = await control({ operation: 'list' });
    expect(result).toMatchObject({ ok: true, sessionId: 'managed-session', hooks: [{
        id: 'native-hook', name: 'review', event: 'Stop', scope: 'session', enabled: true, policyReadOnly: true,
    }] });
    expect(JSON.stringify(result)).not.toContain('internal command');
    await expect(control({ operation: 'set_enabled', hookId: 'native-hook', enabled: false }))
        .resolves.toMatchObject({ ok: false, diagnostic: { code: 'unsupported' } });
    expect(requests).toEqual([{ methods: ['qwen/status/session/hooks'], params: { sessionId: 'vendor-session' } }]);
    returnedSessionId = 'other-vendor-session';
    await expect(control({ operation: 'list' }))
        .resolves.toMatchObject({ ok: false, diagnostic: { code: 'session_unavailable' } });
    returnedSessionId = 'vendor-session';
    vendorErrors = true;
    await expect(control({ operation: 'list' }))
        .resolves.toMatchObject({ ok: false, diagnostic: { code: 'operation_failed' } });
});
