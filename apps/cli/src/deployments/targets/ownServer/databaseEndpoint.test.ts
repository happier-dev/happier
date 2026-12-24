import { describe, expect, it } from 'vitest';
import { readOwnServerDatabaseEndpointForHost } from './databaseEndpoint';
import { readOwnServerTemporaryOriginEndpoint } from './dockerEndpoint';
import { normalizeActionExecutorThrownError, settleActionOutput } from '@happier-dev/protocol/actions/executor/resultProjection';
import type { ProjectNativeDockerPort } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';

const signal = new AbortController().signal;
const port = { target: 5432, published: 32123, protocol: 'tcp', bindAddress: '127.0.0.1' };
// Docker is the external boundary; locality and endpoint selection stay real.
const docker = (endpoint: string): ProjectNativeDockerPort => ({ engineId: 'selected-engine', async run() {
    return { exitCode: 0, stdout: JSON.stringify(endpoint) };
} });
describe('selected native database endpoint', () => {
    it('reports malformed Docker endpoint JSON privately while retaining the transport refusal', async () => {
        let caught: unknown;
        try { await readOwnServerDatabaseEndpointForHost({ docker: { engineId: 'selected-engine', async run() {
            return { exitCode: 0, stdout: 'PRIVATE invalid endpoint JSON' };
        } }, ports: [port], containerPort: 5432, signal }); } catch (error) { caught = error; }
        const diagnostics: unknown[] = [];
        const result = settleActionOutput('deployments.deploy', { ok: false, ...normalizeActionExecutorThrownError(caught) },
            undefined, undefined, diagnostic => diagnostics.push(diagnostic));
        expect(result).toMatchObject({ ok: false, errorCode: 'database_transport_unavailable' });
        expect(diagnostics).toMatchObject([{ phase: 'deployment.database.endpoint_parse',
            failureCause: { errorClass: 'SyntaxError' } }]);
        expect(JSON.stringify([result, diagnostics])).not.toContain('PRIVATE');
    });
    it('uses the assigned port only when the retained Docker context is local', async () => {
        expect(await readOwnServerDatabaseEndpointForHost({ docker: docker('unix:///var/run/docker.sock'),
            ports: [port, { ...port, target: 3000 }], containerPort: 5432, signal })).toEqual({ host: '127.0.0.1', port: 32123 });
        await expect(readOwnServerDatabaseEndpointForHost({ docker: docker('ssh://remote-engine'),
            ports: [port], containerPort: 5432, signal })).rejects.toMatchObject({ code: 'database_transport_unavailable' });
    });
    it('refuses public, unbound, neighboring and ambiguous ports', async () => {
        for (const ports of [[{ ...port, bindAddress: '0.0.0.0' }], [{ ...port, published: null }],
            [{ ...port, target: 3000 }], [port, port]]) {
            await expect(readOwnServerDatabaseEndpointForHost({ docker: docker('npipe:////./pipe/docker_engine'),
                ports, containerPort: 5432, signal })).rejects.toMatchObject({ code: 'database_transport_unavailable' });
        }
    });
});

describe('origin of a temporary address', () => {
    const web = { target: 80, protocol: 'tcp', published: null, bindAddress: null };
    const container = { id: 'a'.repeat(64), composeProject: 'project', service: 'web' };
    const engine = (facts: Partial<ProjectNativeDockerPort>, address = '172.23.0.3'): ProjectNativeDockerPort => ({
        engineId: 'selected-engine', ...facts, async run(args) {
            return { exitCode: 0, stdout: JSON.stringify(args[0] === 'context' ? 'unix:///var/run/docker.sock'
                : { project_default: { IPAddress: address } }) };
        } });
    const read = (docker: ProjectNativeDockerPort, ports: Parameters<typeof readOwnServerTemporaryOriginEndpoint>[0]['ports'],
        platform: NodeJS.Platform = 'linux') => readOwnServerTemporaryOriginEndpoint({ docker, ports, containers: [container],
        containerPort: 80, platform, signal });

    it('uses the port that Compose opens on every address, over loopback', async () => {
        expect(await read(engine({ engineKind: 'dockerDesktop' }), [{ ...web, published: 8080, bindAddress: '0.0.0.0' },
            { ...web, published: 8080, bindAddress: '::' }], 'darwin')).toEqual({ kind: 'ready', host: '127.0.0.1', port: 8080 });
    });
    it('reaches a service without any published port through its container on a native Linux engine', async () => {
        expect(await read(engine({ engineKind: 'native' }), [web])).toEqual({ kind: 'ready', host: '172.23.0.3', port: 80 });
    });
    it('stays unavailable where the host cannot reach a container directly', async () => {
        expect(await read(engine({ engineKind: 'dockerDesktop' }), [web])).toEqual({ kind: 'unavailable' });
        expect(await read(engine({ engineKind: 'native', engineRootless: true }), [web])).toEqual({ kind: 'unavailable' });
        expect(await read(engine({ engineKind: 'native' }), [web], 'darwin')).toEqual({ kind: 'unavailable' });
        expect(await read(engine({ engineKind: 'native' }, ''), [web])).toEqual({ kind: 'unavailable' });
    });
});
