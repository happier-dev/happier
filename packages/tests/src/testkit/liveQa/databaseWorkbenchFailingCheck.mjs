import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { HEALTH_CHECK_EVENT_REFS_V1, HEALTH_CHECK_SETUP_ACTION_REF_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';

/**
 * Save one Environment check through the signed setup and Workflow Actions. Its private endpoint answers 200 where the
 * check expects 204, so the observing Machine reports it as failing. Returns how to close that endpoint.
 */
export async function saveFailingEnvironmentCheck({ action, address, projectSourceId, machineId, checkName }) {
    const { serverId, environmentId } = address;
    const probe = createServer((request, response) => {
        response.writeHead(request.url === '/health' ? 200 : 404).end('reconciliation worker');
    });
    probe.listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const close = () => new Promise((resolve, reject) => { probe.close(error => error ? reject(error) : resolve()); });
    try {
        const { pluginId, localId } = HEALTH_CHECK_SETUP_ACTION_REF_V1;
        const eventRef = HEALTH_CHECK_EVENT_REFS_V1.status;
        const { events } = await action('workflow.events.list', { serverId, machineId });
        const observer = events.find(({ event: { identity } }) => identity.pluginId === eventRef.pluginId && identity.localId === eventRef.localId)
            ?.observationBinding?.materializationRef;
        assert.equal(observer?.machineId, machineId, 'The signed Machine must observe Health Checks');
        const prepared = await action(`${pluginId}/actions/${localId}`, {
            v: 1, subject: { kind: 'environment', environmentId }, alerts: { channels: [], phases: ['open', 'recovered'] },
            checks: [{ checkId: randomUUID(), name: checkName, kind: { pluginId, localId: 'http' }, binding: { kind: 'healthCheck' },
                config: { endpoint: `http://127.0.0.1:${probe.address().port}/health`, expectStatus: 204 },
                periodMs: 60_000, consecutiveFailuresBeforeAlerting: 1 }],
        });
        const { sourceInstanceId, sourceContractVersion, sourceConfig, displayLabel } = prepared;
        const saved = await action('workflow.trigger.add', {
            name: checkName, observationOnly: { kind: 'observationOnly', deploymentEnvironment: { serverId, projectSourceId, environmentId } },
            trigger: { kind: 'pluginEvent', enabled: true, eventRef, sourceInstanceId, sourceContractVersion, sourceConfig, displayLabel,
                filter: null, maximumObservationAgeMs: null,
                observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: observer } },
        });
        assert(saved.triggerId, 'The signed Workflow Action must save the check');
        return close;
    } catch (error) {
        await close();
        throw error;
    }
}
