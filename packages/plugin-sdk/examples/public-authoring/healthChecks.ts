import { definePlugin, HealthCheckResultV1ProtocolSchema, PluginError, SavedHealthCheckSelectorV1ProtocolSchema,
    type HealthCheckSubjectV1, type HealthCheckResultV1 } from '@happier-dev/plugin-sdk';
import { defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import type { PluginActionDeclaration, PluginActionDefinition } from '@happier-dev/plugin-sdk/actions';

/** Finite metadata read through the public HTTP owner; no second TLS connection. */
export async function readEndpointMetadata(http: HttpService, url: string, signal: AbortSignal) {
    const response = await http.request({ url, method: 'GET', redirect: 'error',
        responseBody: 'discard', observeTlsPeer: true }, { signal });
    return { status: response.status, tlsPeer: response.tlsPeer };
}

const config = defineProtocolObject({ expected: defineProtocolString() }, { policy: 'closed' });

/** Unreleased source example. The adapter supplies a finite observation after
 * host subject/network admission; it owns no scheduling, cursor or registry. */
export function createExternalHealthKind(observe: (
    subject: HealthCheckSubjectV1,
    expected: string,
    signal: AbortSignal,
) => Promise<HealthCheckResultV1>) {
    const observeHealth: PluginActionDefinition<Extract<PluginActionDeclaration, { execution?: { target: 'daemon' } }>> = {
        title: 'Observe external health', scopes: ['machine', 'global'], surfaces: ['plugin'],
        dangerLevel: 'safe', readOnly: true, execution: { target: 'daemon' },
        inputSchema: SavedHealthCheckSelectorV1ProtocolSchema, resultSchema: HealthCheckResultV1ProtocolSchema,
        run: async (value, context) => {
            const selector = SavedHealthCheckSelectorV1ProtocolSchema.parse(value);
            const source = await context.services.healthChecks.readSource({ sourceInstanceId: selector.sourceInstanceId }, { signal: context.signal });
            const check = source.checks.find(item => item.checkId === selector.checkId);
            if (!check) throw new PluginError({ code: 'health_check_kind_unavailable' });
            const { expected } = config.parse(check.config);
            return HealthCheckResultV1ProtocolSchema.parse(await observe(source.subject, expected, context.signal));
        },
    };
    return definePlugin({
        id: 'com.example.external-health', version: '0.1.0', displayName: 'External health kind',
        healthCheckKinds: {
            endpoint: { title: 'External endpoint', configSchema: config.jsonSchema, action: 'observe-health' },
        },
        actions: {
            'observe-health': observeHealth,
        },
    });
}
