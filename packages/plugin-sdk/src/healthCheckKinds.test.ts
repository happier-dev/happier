import { expect, it } from 'vitest';
import { createPluginTestkit } from './testing/host.js';
import { createExternalHealthKind } from '../examples/public-authoring/healthChecks.js';
import { parsePluginManifest } from './manifest.js';
import { assertDefinePluginCatalogFamilyPolicyClosure, DEFINE_PLUGIN_FAMILY_POLICY_V2 } from './definePlugin.js';
import { PLUGIN_CONTRIBUTION_CATALOG_V2 } from '@happier-dev/protocol/plugins/contributions/catalog';
import { createHealthCheckSourceInstanceIdV1, HealthCheckSourceConfigV1ProtocolSchema,
    type HealthCheckSubjectV1 } from './healthCheckKinds.js';

it('observes the selected saved check for both subjects through the public Action owner', async () => {
    const observed: HealthCheckSubjectV1[] = [];
    const plugin = createExternalHealthKind(async (subject, expected) => {
        observed.push(subject);
        return { status: expected === 'ready' ? 'up' : 'down', observedAt: 1,
            evidence: { v: 1, items: [{ source: { kind: 'alert', label: 'External observation' },
                author: { kind: 'process' }, text: 'Finite observation completed.' }] } };
    });
    const parsed = parsePluginManifest(plugin.manifest);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
    expect(parsed.manifest.contributes.healthCheckKinds).toMatchObject([{ id: 'endpoint', action: 'observe-health' }]);
    expect(() => assertDefinePluginCatalogFamilyPolicyClosure(PLUGIN_CONTRIBUTION_CATALOG_V2, DEFINE_PLUGIN_FAMILY_POLICY_V2)).not.toThrow();
    const subjects: HealthCheckSubjectV1[] = [
        { kind: 'environment', environmentId: 'env-1' },
        { kind: 'machineService', machineId: 'machine-1', serviceId: 'service-1' },
    ];
    const savedCheck = { kind: { pluginId: plugin.manifest.id, localId: 'endpoint' },
        binding: { kind: 'healthCheck' }, periodMs: 1000, consecutiveFailuresBeforeAlerting: 1 };
    const sources = new Map(subjects.map(subject => [createHealthCheckSourceInstanceIdV1(subject),
        HealthCheckSourceConfigV1ProtocolSchema.parse({ v: 1, subject, checks: [
            { ...savedCheck, checkId: 'decoy', config: { expected: 'offline' } },
            { ...savedCheck, checkId: 'selected', config: { expected: 'ready' } },
        ] })]));
    const unexpectedHealthCall = async () => { throw new Error('Unexpected health check service call'); };
    const testkit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: {
        healthChecks: {
            listKinds: unexpectedHealthCall,
            manageHeartbeat: unexpectedHealthCall,
            setup: unexpectedHealthCall,
            read: unexpectedHealthCall,
            readSource: async ({ sourceInstanceId }) => {
                const source = sources.get(sourceInstanceId);
                if (!source) throw new Error(`Unexpected health check source ${sourceInstanceId}`);
                return source;
            },
        },
    } });
    try {
        for (const sourceInstanceId of sources.keys()) {
            await expect(testkit.invokeAction('observe-health', { sourceInstanceId, checkId: 'selected' }))
                .resolves.toMatchObject({ status: 'up' });
        }
        await expect(testkit.invokeAction('observe-health', { subject: subjects[0], config: { expected: 'ready' } }))
            .rejects.toMatchObject({ code: 'plugin_action_input_schema_invalid' });
        await expect(testkit.invokeAction('observe-health', {
            sourceInstanceId: createHealthCheckSourceInstanceIdV1(subjects[0]!), checkId: 'missing',
        })).rejects.toMatchObject({ code: 'health_check_kind_unavailable' });
        expect(observed).toEqual(subjects);
    } finally {
        await testkit.dispose();
    }
});
