import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentTemplateInstantiationForHost } from './instantiate';

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

afterEach(() => vi.restoreAllMocks());

it('overlaps readProjectSource, readEnvironment, and readInstallation concurrently and preserves validation order', async () => {
    const detail = createDeploymentEnvironmentDetailV1();
    detail.environment.serverId = 'home';
    detail.environment.projectSourceId = 'source-1';
    detail.environment.controllerMachineId = 'machine-1';
    detail.environment.capabilities.manage = true;
    detail.environment.capabilities.manageBindings = true;

    const sourceGate = deferred<void>();
    const envGate = deferred<void>();
    const installGate = deferred<void>();
    let inFlight = 0;
    let maxInFlight = 0;

    vi.spyOn(axios, 'request').mockImplementation(async (config: any) => {
        const url = String(config?.url ?? '');
        if (url.includes('/v1/projects/sources/source-1')) {
            inFlight++;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await sourceGate.promise;
            inFlight--;
            return {
                status: 200,
                data: {
                    ok: true,
                    canManage: true,
                    source: {
                        id: 'source-1',
                        revision: 1,
                        name: 'App',
                        owner: { kind: 'account', accountId: 'owner' },
                        audience: [],
                        createdByAccountId: 'owner',
                    },
                },
            } as any;
        }
        return { status: 404, data: { error: 'not_found' } } as any;
    });

    const host = createDeploymentTemplateInstantiationForHost({
        credentials: { token: 'token', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
        serverId: 'home',
        machineId: 'machine-1',
        serverHttpBaseUrl: 'https://home.test',
        async assertCurrent() {},
        async headers() { return {}; },
        async storage() { return { ok: false, errorCode: 'unexpected', error: 'unexpected' }; },
        async readEnvironment() {
            inFlight++;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await envGate.promise;
            inFlight--;
            return detail;
        },
        async readInstallation() {
            inFlight++;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await installGate.promise;
            inFlight--;
            return 'wrong-installation';
        },
        async readCreationDefaultInputs() { throw new Error('must not read defaults on target_mismatch'); },
        async createContent() { throw new Error('must not create content on target_mismatch'); },
    });

    const targetLink = detail.targetLinks[0]!.targetLink;
    const promise = host.instantiate({
        mode: 'preview',
        serverId: 'home',
        machineId: 'machine-1',
        projectSourceId: 'source-1',
        templateRef: {
            sourceId: 'builtin:apps',
            itemId: 'nonexistent-app',
            version: '1',
            ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` },
        },
        environment: {
            kind: 'existing',
            environmentId: detail.environment.id,
            expectedRevision: detail.environment.revision,
        },
        target: {
            kind: 'existing',
            targetLinkId: targetLink.id,
            expectedRevision: targetLink.revision,
            installationId: 'expected-installation',
        },
        destination: { kind: 'stored' },
        bindings: [],
    }, { surface: 'cli', runtimeAccountId: 'owner', actionCaller: { kind: 'host' } });

    await vi.waitFor(() => expect(maxInFlight).toBe(3));
    installGate.resolve();
    envGate.resolve();
    sourceGate.resolve();
    const result = await promise;
    // Installation mismatch (target_mismatch) must win over template fetch failure.
    expect(result).toMatchObject({ ok: false, errorCode: 'target_mismatch' });
});
