import { computeCanonicalDomainSeparatedDigest, createCanonicalJsonSigningInput, HealthCheckResultV1ProtocolSchema,
    SavedHealthCheckSelectorV1ProtocolSchema, type HealthCheckResultV1, type HealthCheckSourceConfigV1,
    type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { defineProtocolNumber, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import { requireAccountStorage } from '@happier-dev/plugin-sdk/storage';
import { decodePluginWebhookActionRawBody, PluginWebhookActionInputSchema, PluginWebhookActionResultSchema } from '@happier-dev/plugin-sdk/webhooks';
import { monitorDefinitions, monitorKinds, type MonitorKind } from './monitorDefinitions.js';
import { MACHINE_SERVICES_PLUGIN_ID } from './healthSetup.js';
import { normalizeGatusInput, normalizeUptimeKumaInput } from './monitorInputs.js';

const UTF8_DECODER_FATAL = new TextDecoder('utf-8', { fatal: true });
const EMIT_CONCURRENCY = 6;
const retainedSchema = defineProtocolObject({ basis: defineProtocolString(), deliveryId: defineProtocolString(),
    receivedAt: defineProtocolNumber({ integer: true, minimum: 0 }), result: HealthCheckResultV1ProtocolSchema }, { policy: 'closed' });
const keyFor = (source: string, check: string) => `health-monitor:${computeCanonicalDomainSeparatedDigest('happier.health.monitor.v1', [source, check])}`;
const basisFor = (source: HealthCheckSourceConfigV1) => createCanonicalJsonSigningInput(source);
const mapping = (kind: MonitorKind, check: HealthCheckSourceConfigV1['checks'][number]) =>
    check.kind.pluginId === MACHINE_SERVICES_PLUGIN_ID && check.kind.localId === kind
        ? monitorDefinitions[kind].configSchema.parse(check.config) : null;
function unknown(kind: MonitorKind, context: PluginInvocationContext,
    reason: 'monitor_mapping_unavailable' | 'monitor_webhook_missing' | 'monitor_observation_missing'): HealthCheckResultV1 {
    const title = monitorDefinitions[kind].title;
    const disclosure = reason === 'monitor_mapping_unavailable' ? `The saved ${title} mapping is unavailable.`
        : reason === 'monitor_webhook_missing' ? `Connect the ${title} webhook to receive results.`
        : `Waiting for ${title} to send its first result.`;
    const observerMachineId = context.chosenMachine?.machineId;
    return {
        status: 'unknown',
        observedAt: context.invokedAtMs,
        ...(observerMachineId ? { cause: { kind: { pluginId: MACHINE_SERVICES_PLUGIN_ID, localId: kind },
            vantage: 'outside', observerMachineId, reason, disclosure } } : {}),
        evidence: { v: 1, items: [{ source: { kind: 'alert', label: title }, author: { kind: 'process' },
            text: disclosure }] },
    };
}
const settled = (disposition: 'accepted' | 'ignored') => ({ kind: 'settled' as const, disposition });

const readAction = (kind: MonitorKind) => ({
    title: { key: `plugins.machine.services.actions.health.${kind}`, fallback: `Read saved ${monitorDefinitions[kind].title}` }, execution: { target: 'daemon' as const },
    scopes: ['global', 'machine'] as const, surfaces: ['plugin', 'ui', 'cli', 'agent', 'mcp'] as const,
    dangerLevel: 'safe' as const, readOnly: true, returnsContent: 'none' as const,
    inputSchema: SavedHealthCheckSelectorV1ProtocolSchema, resultSchema: HealthCheckResultV1ProtocolSchema,
    async run(value: unknown, context: PluginInvocationContext): Promise<HealthCheckResultV1> {
        const selector = SavedHealthCheckSelectorV1ProtocolSchema.parse(value);
        const source = await context.services.healthChecks.readSource({ sourceInstanceId: selector.sourceInstanceId }, { signal: context.signal });
        const check = source.checks.find(item => item.checkId === selector.checkId);
        const config = check ? mapping(kind, check) : null;
        if (!config) return unknown(kind, context, 'monitor_mapping_unavailable');
        if (!config.webhookEndpointId) return unknown(kind, context, 'monitor_webhook_missing');
        const entry = await requireAccountStorage(context, { code: 'health_check_storage_unavailable', message: 'Health status storage is unavailable' }).kv.get(keyFor(selector.sourceInstanceId, selector.checkId), { signal: context.signal });
        const retained = entry && !('deleted' in entry) ? retainedSchema.parse(entry.value) : null;
        return retained?.basis === basisFor(source) ? retained.result : unknown(kind, context, 'monitor_observation_missing');
    },
});
const receiveAction = (kind: MonitorKind) => ({
    title: `Receive ${monitorDefinitions[kind].title}`, execution: { target: 'daemon' as const },
    scopes: ['global', 'machine'] as const, surfaces: ['plugin'] as const, dangerLevel: 'safe' as const, readOnly: false,
    inputSchema: PluginWebhookActionInputSchema.jsonSchema, resultSchema: PluginWebhookActionResultSchema.jsonSchema,
    async run(value: unknown, context: PluginInvocationContext) {
        const input = PluginWebhookActionInputSchema.parse(value);
        const definition = monitorDefinitions[kind];
        if (input.verified.verifier !== 'capabilityUrl_v1' || input.endpoint.webhookContribution.pluginId !== MACHINE_SERVICES_PLUGIN_ID
            || input.endpoint.webhookContribution.localId !== definition.webhookContributionId || !input.endpoint.webhookEndpointId) return settled('ignored');
        let body: unknown;
        try { body = JSON.parse(UTF8_DECODER_FATAL.decode(decodePluginWebhookActionRawBody(input))); }
        catch { return settled('ignored'); }
        const normalized = (kind === 'uptime-kuma' ? normalizeUptimeKumaInput : normalizeGatusInput)(body, input.delivery.receivedAtMs);
        if (!normalized) return settled('ignored');
        const source = await context.services.healthChecks.readSource({ sourceInstanceId: input.endpoint.sourceInstanceId }, { signal: context.signal });
        const selected = source.checks.flatMap(check => {
            const config = mapping(kind, check);
            if (!config || config.webhookEndpointId !== input.endpoint.webhookEndpointId
                || typeof config.observingSince !== 'number' || input.delivery.receivedAtMs < config.observingSince) return [];
            const monitorId = 'monitorId' in config ? config.monitorId : JSON.stringify([config.endpointGroup, config.endpointName]);
            return monitorId === normalized.monitorId ? [check] : [];
        });
        if (!selected.length) return settled('ignored');
        const kv = requireAccountStorage(context, { code: 'health_check_storage_unavailable', message: 'Health status storage is unavailable' }).kv;
        const basis = basisFor(source);
        const uniqueChecks: typeof selected = [];
        const seenCheckIds = new Set<string>();
        for (const check of selected) {
            if (!seenCheckIds.has(check.checkId)) {
                seenCheckIds.add(check.checkId);
                uniqueChecks.push(check);
            }
        }
        const acceptedCheckIds = await kv.transaction(async store => {
            const keys = uniqueChecks.map(check => keyFor(input.endpoint.sourceInstanceId, check.checkId));
            const entries = await Promise.all(keys.map(key => store.get(key, { signal: context.signal })));
            const accepted: string[] = [];
            const writes: Promise<unknown>[] = [];
            for (let i = 0; i < uniqueChecks.length; i++) {
                const check = uniqueChecks[i]!;
                const key = keys[i]!;
                const entry = entries[i] ?? null;
                const previous = entry && !('deleted' in entry) ? retainedSchema.parse(entry.value) : null;
                if (previous?.basis === basis) {
                    // Re-emit the wake after an interrupted emit; the observer owns result dedupe.
                    if (previous.deliveryId === input.delivery.deliveryId) {
                        accepted.push(check.checkId);
                        continue;
                    }
                    if (previous.receivedAt > input.delivery.receivedAtMs
                        || previous.result.observedAt > normalized.result.observedAt
                        || previous.result.observedAt === normalized.result.observedAt && previous.result.status === normalized.result.status) {
                        continue;
                    }
                }
                writes.push(store.set(key, { basis, deliveryId: input.delivery.deliveryId,
                    receivedAt: input.delivery.receivedAtMs, result: normalized.result },
                    { expectedVersion: entry?.version ?? 'absent', signal: context.signal }));
                accepted.push(check.checkId);
            }
            if (writes.length) await Promise.all(writes);
            return accepted;
        }, { signal: context.signal });
        const webhookEndpointId = input.endpoint.webhookEndpointId;
        let nextEmit = 0;
        await Promise.all(Array.from({ length: Math.min(EMIT_CONCURRENCY, acceptedCheckIds.length) }, async () => {
            while (nextEmit < acceptedCheckIds.length) {
                const checkId = acceptedCheckIds[nextEmit++]!;
                await context.services.events.plugin.emit(definition.observedEventId, {
                    sourceInstanceId: input.endpoint.sourceInstanceId, checkId,
                    webhookEndpointId,
                }, { signal: context.signal });
            }
        }));
        return settled('accepted');
    },
});
export const monitorActions = Object.fromEntries(monitorKinds.flatMap(kind => [
    [`health/${kind}`, readAction(kind)], [`health/${kind}/receive`, receiveAction(kind)],
]));
