import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import * as databaseConnection from '../targets/ownServer/databaseConnection';
import { createDeploymentDataSizeActionForHost } from './dataSize';

afterEach(() => vi.restoreAllMocks());

function createHostFixture(options: { template?: NonNullable<ReturnType<typeof createDeploymentEnvironmentDetailV1>['content']>['template'] } = {}) {
    const detail = createDeploymentEnvironmentDetailV1();
    detail.environment.serverId = 'home';
    detail.environment.id = 'env-1';
    detail.environment.revision = 2;
    const link = detail.targetLinks[0]!.targetLink;
    link.environmentId = detail.environment.id;
    detail.environment.runtimeTargetLinkId = link.id;
    detail.content = { ...detail.content, template: options.template };

    const readEnvironment = vi.fn(async () => detail);
    const action = createDeploymentDataSizeActionForHost({
        serverId: 'home',
        machineId: 'machine-a',
        credentials: { token: 'token', encryption: null },
        serverHttpBaseUrl: 'https://home.test',
        assertCurrent: async () => {},
        readEnvironment,
        readReceipt: async () => { throw new Error('unexpected readReceipt'); },
    });

    const input = {
        serverId: 'home',
        environmentId: detail.environment.id,
        expectedRevision: detail.environment.revision,
        targetLinkId: link.id,
        deploymentId: 'deploy-raw',
        machineId: 'machine-a',
        installationId: 'install-1',
        service: 'database',
    };

    return { detail, link, readEnvironment, action, input };
}

function statsSizeResult(bytes: string, engine: 'postgresql' | 'mysql', observedAtMs = 1000) {
    return {
        ok: true as const,
        operation: 'stats.read' as const,
        observation: {
            v: 1 as const,
            observedAtMs,
            engineId: engine,
            scope: { database: 'app_db' },
            intervalBasis: { bindingKey: 'selected', databaseIdentity: 'app_db', selectionKey: 'size' },
            status: 'available' as const,
            group: 'size' as const,
            coverage: { status: 'complete' as const },
            completeness: { complete: true as const },
            data: {
                bytes,
                measurement: engine === 'mysql' ? 'table_bytes_estimate' as const : 'database_bytes' as const,
            },
        },
    };
}

describe('createDeploymentDataSizeActionForHost', () => {
    it('measures raw Compose own-server PostgreSQL and MySQL services when content.template is undefined', async () => {
        const { action, input } = createHostFixture({ template: undefined });
        const close = vi.fn(async () => {});
        const execute = vi.fn(async () => statsSizeResult('8192', 'postgresql', 1000));
        const openSpy = vi.spyOn(databaseConnection, 'openOwnServerDatabaseConnectionForHost').mockResolvedValue({
            engine: 'postgresql',
            database: 'app_db',
            execute,
            close,
        } as never);

        const first = await action(input, { authority: 'present_user', runtimeAccountId: 'acct-1', actionRequestId: 'req-1' });
        expect(first).toEqual({
            ok: true,
            size: {
                service: 'database',
                deploymentId: 'deploy-raw',
                size: { status: 'available', bytes: 8192, measurement: 'database_bytes', observedAtMs: 1000 },
                growth: { status: 'unavailable', reason: 'previous_sample_required' },
            },
        });
        expect(openSpy).toHaveBeenCalledTimes(1);
        expect(execute).toHaveBeenCalledTimes(1);
        expect(close).toHaveBeenCalledTimes(1);

        // Passing the previous sample computes growth through the shared readDeploymentDatabaseSizesV1 owner.
        execute.mockResolvedValueOnce(statsSizeResult('10240', 'postgresql', 2000));
        const second = await action(
            { ...input, previous: first.ok ? first.size : undefined },
            { authority: 'present_user', runtimeAccountId: 'acct-1', actionRequestId: 'req-2' },
        );
        expect(second).toEqual({
            ok: true,
            size: {
                service: 'database',
                deploymentId: 'deploy-raw',
                size: { status: 'available', bytes: 10240, measurement: 'database_bytes', observedAtMs: 2000 },
                growth: { status: 'available', bytes: 2048, fromMs: 1000, toMs: 2000 },
            },
        });

        // Raw Compose MySQL service also measures via the same owner.
        execute.mockResolvedValueOnce(statsSizeResult('4096', 'mysql', 3000));
        openSpy.mockResolvedValueOnce({
            engine: 'mysql',
            database: 'app_db',
            execute,
            close,
        } as never);
        const mysql = await action(input, { authority: 'present_user', runtimeAccountId: 'acct-1', actionRequestId: 'req-3' });
        expect(mysql).toEqual({
            ok: true,
            size: {
                service: 'database',
                deploymentId: 'deploy-raw',
                size: { status: 'available', bytes: 4096, measurement: 'table_bytes_estimate', observedAtMs: 3000 },
                growth: { status: 'unavailable', reason: 'previous_sample_required' },
            },
        });
    });

    it('projects typed errors from openOwnServerDatabaseConnectionForHost unchanged for non-template services', async () => {
        const { action, input } = createHostFixture({ template: undefined });
        vi.spyOn(databaseConnection, 'openOwnServerDatabaseConnectionForHost').mockRejectedValue(
            new PluginError({ code: 'read_role_setup_required' }),
        );

        const result = await action(input, { authority: 'present_user', runtimeAccountId: 'acct-1' });
        expect(result).toMatchObject({
            ok: false,
            errorCode: 'read_role_setup_required',
        });
    });

    it('preserves template-declared unsupported-engine and supported-engine behavior', async () => {
        const template = {
            templateRef: { sourceId: 'catalog', itemId: 'stack', version: '1', ref: { kind: 'version' as const, version: '1' } },
            definition: { kind: 'stored' as const, contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}` },
            services: ['database', 'cache'],
            data: [
                { service: 'database', engine: 'postgres' as const },
                { service: 'cache', engine: 'redis' as const },
            ],
        };
        const { action, input } = createHostFixture({ template });
        const close = vi.fn(async () => {});
        const execute = vi.fn(async () => statsSizeResult('2048', 'postgresql', 5000));
        const openSpy = vi.spyOn(databaseConnection, 'openOwnServerDatabaseConnectionForHost').mockResolvedValue({
            engine: 'postgresql',
            database: 'app_db',
            execute,
            close,
        } as never);

        const unsupported = await action({ ...input, service: 'cache' }, { authority: 'present_user', runtimeAccountId: 'acct-1' });
        expect(unsupported).toEqual({
            ok: true,
            size: {
                service: 'cache',
                size: { status: 'unavailable', reason: 'unsupported_engine' },
                growth: { status: 'unavailable', reason: 'unsupported_engine' },
            },
        });
        expect(openSpy).not.toHaveBeenCalled();

        const supported = await action(input, { authority: 'present_user', runtimeAccountId: 'acct-1' });
        expect(supported).toEqual({
            ok: true,
            size: {
                service: 'database',
                deploymentId: 'deploy-raw',
                size: { status: 'available', bytes: 2048, measurement: 'database_bytes', observedAtMs: 5000 },
                growth: { status: 'unavailable', reason: 'previous_sample_required' },
            },
        });
        expect(openSpy).toHaveBeenCalledTimes(1);
        expect(close).toHaveBeenCalledTimes(1);
    });

    it('returns target_mismatch for mismatched serverId or machineId without reading the environment', async () => {
        const { action, input, readEnvironment } = createHostFixture({ template: undefined });
        const openSpy = vi.spyOn(databaseConnection, 'openOwnServerDatabaseConnectionForHost');

        expect(await action({ ...input, serverId: 'other-server' }, {})).toEqual({
            ok: false,
            errorCode: 'target_mismatch',
            error: 'target_mismatch',
        });
        expect(await action({ ...input, machineId: 'other-machine' }, {})).toEqual({
            ok: false,
            errorCode: 'target_mismatch',
            error: 'target_mismatch',
        });
        expect(readEnvironment).not.toHaveBeenCalled();
        expect(openSpy).not.toHaveBeenCalled();
    });
});
