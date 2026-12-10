import fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createCliActionDeps } from './createCliActionDeps';
import { registerAccountHomeHttp, registerPlainArtifactRoutes } from './widgetApproval.testkit';

// A Home Widget write reads the Machine catalog (Home layout evidence), even for an inline definition.
// The Machine's unreadable answer reaches the person as its own typed code and named step, not as a generic action failure.
it('names an unreadable Machine projection when an inline Widget is added to Home', async () => {
    const app = fastify();
    const home = 'http://widget-catalog-unreadable.test';
    const restore = installAxiosFastifyAdapter({ app, origin: home });
    const account = { serverId: 'srv_widget_catalog', accountId: 'widget-owner' };
    const token = `header.${Buffer.from(JSON.stringify({ sub: account.accountId })).toString('base64url')}.signature`;
    registerAccountHomeHttp(app, account);
    registerPlainArtifactRoutes(app, account.accountId);
    // The only replaced boundary is the receiving daemon's local Machine RPC answer.
    const invoke = vi.fn(async () => ({ protocolVersion: 2, projection: { v: 2, generation: 1 } }));
    const deps = createCliActionDeps({ token, credentials: { token, encryption: null },
        sessionId: '', mode: 'plain', ctx: null, serverId: account.serverId,
        serverIdentityId: account.serverId, serverHttpBaseUrl: home,
        machineActionDirectTargetTransport: { machineId: 'widget-machine', invoke } });
    const executor = createActionExecutor(deps);
    const context = { surface: 'cli', authority: 'present_user', serverId: account.serverId, bypassApprovals: true } as const;
    const definition = { kind: 'inline', definition: { v: 1, id: 'inline-count', name: 'Inline count',
        sizeDeclaration: { sizes: ['small', 'medium'], defaultSize: 'medium' },
        inputs: { fields: [] }, inputSchema: { type: 'object', additionalProperties: false },
        provenance: { source: { kind: 'authored' } },
        body: { kind: 'declarative', document: { version: 1, root: { kind: 'metric', label: 'Count',
            data: { kind: 'value', value: 42 }, value: { path: [], type: 'number' } } } } } } as const;
    try {
        const surface = { ...account, owner: { kind: 'home' as const } };
        const added = await executor.execute('widgets.item.add', { surface, instance: { v: 1, id: 'inline-1', definition, bindings: {} } }, context);
        expect(invoke).toHaveBeenCalled();
        expect(added, JSON.stringify(added)).toMatchObject({ ok: false, errorCode: 'widget_catalog_unavailable',
            error: expect.stringContaining('Machine projection reply is unreadable') });
    } finally { restore(); vi.restoreAllMocks(); await app.close(); }
});
