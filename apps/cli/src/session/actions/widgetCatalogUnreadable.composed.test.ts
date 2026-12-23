import fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { createActionExecutor, AutomationDefinitionDetailSchema, AutomationSourceSelectorIdV1Schema, AutomationTriggerIdSchema,
    sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol';
import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, HEALTH_CHECK_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { DEPLOYMENT_STATUS_WIDGET_ID_V1, WidgetInstanceActionOutputSchemasV1, type WidgetSurfaceRefV1 } from '@happier-dev/protocol/widgets';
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

it('offers Status after the first saved Check and skips Automation definitions on a public profile', async () => {
    const app = fastify();
    const home = 'http://widget-catalog-admission.test';
    const restore = installAxiosFastifyAdapter({ app, origin: home });
    const account = { serverId: 'srv_widget_catalog', accountId: 'widget-owner' };
    const token = `header.${Buffer.from(JSON.stringify({ sub: account.accountId })).toString('base64url')}.signature`;
    const features = registerAccountHomeHttp(app, account);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(features));
    registerPlainArtifactRoutes(app, account.accountId);
    app.get('/v1/machines', async () => []);
    const automationId = 'catalogue-health-check';
    const eventRef = HEALTH_CHECK_EVENT_REFS_V1.status;
    const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse('22222222-2222-4222-8222-222222222222');
    const triggerId = AutomationTriggerIdSchema.parse('33333333-3333-4333-8333-333333333333');
    const definition = AutomationDefinitionDetailSchema.parse({
        id: automationId, name: 'Checkout health', description: null, enabled: true,
        targetType: null, existingSessionId: null, templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
        assignments: [], managedTarget: null, observationOnly: { kind: 'observationOnly', templateVersion: 1 },
        triggers: [{
            id: triggerId, revision: 1, enabled: true, createdAt: 1, updatedAt: 1, kind: 'pluginEvent',
            eventRef, sourceSelectorId, sourceContractVersion: 1, observation: { kind: 'checkpointedPull', watcher: null },
            sourceStatus: null, sourceCatalogStatus: null,
            triggerDefinitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: 'plain',
                binding: { v: 1, automationId, triggerId, triggerRevision: 1, triggerKind: 'pluginEvent', eventRef, sourceSelectorId },
                definition: {
                    v: 1, sourceInstanceId: 'health:checkout', displayLabel: 'Checkout health',
                    sourceConfig: {
                        v: 1, subject: { kind: 'environment', environmentId: 'env-checkout' },
                        checks: [{
                            checkId: 'checkout-health', kind: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'http' },
                            config: { endpoint: 'https://checkout.example.test/health', expectStatus: 200 },
                            binding: { kind: 'healthCheck' }, periodMs: 60_000, consecutiveFailuresBeforeAlerting: 1,
                        }],
                    },
                    filter: null, maximumObservationAgeMs: null,
                },
            })),
        }],
    });
    let saved = false;
    let definitionReads = 0;
    app.post('/v3/automations/query', async request => {
        if (typeof request.body === 'object' && request.body && 'details' in request.body && request.body.details === true) definitionReads += 1;
        return { automations: saved ? [definition] : [], nextCursor: null };
    });
    const executor = createActionExecutor(createCliActionDeps({ token, credentials: { token, encryption: null },
        sessionId: '', mode: 'plain', ctx: null, serverId: account.serverId, serverIdentityId: account.serverId, serverHttpBaseUrl: home }));
    const context = { surface: 'cli', authority: 'present_user', serverId: account.serverId, bypassApprovals: true } as const;
    const listedDefinitions = async (owner: WidgetSurfaceRefV1['owner']) => {
        const result = await executor.execute('widgets.catalog.list', { surface: { ...account, owner } }, context);
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
        if (!result.ok) throw new Error(result.error);
        return WidgetInstanceActionOutputSchemasV1['widgets.catalog.list'].parse(result.result).entries.map(entry => entry.definition);
    };
    const status = { kind: 'builtin', id: DEPLOYMENT_STATUS_WIDGET_ID_V1 };
    try {
        expect(await listedDefinitions({ kind: 'home' })).not.toContainEqual(status);
        saved = true;
        expect(await listedDefinitions({ kind: 'home' })).toContainEqual(status);
        expect(definitionReads).toBeGreaterThan(0);
        const beforePublicProfile = definitionReads;
        const publicOffers = await listedDefinitions({ kind: 'corePage', pageId: 'public-profile', area: 'main' });
        expect(publicOffers).toContainEqual({ kind: 'builtin', id: 'store_published' });
        expect(publicOffers).not.toContainEqual(status);
        expect(definitionReads - beforePublicProfile).toBe(0);
    } finally { restore(); vi.restoreAllMocks(); await app.close(); }
});
