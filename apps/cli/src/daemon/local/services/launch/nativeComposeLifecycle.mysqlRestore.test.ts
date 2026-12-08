import { describe, expect, it } from 'vitest';

import { createNativeComposeLifecycle, ownServerMysqlRestoreIdentity } from './nativeComposeLifecycle';
import { machineNativeEffectAdmission } from './machineNativeEffectAdmission';
import { withFiniteComposeFixture } from './serviceExec.testkit';
import { readPluginExecProcessCustodyForHost } from '@/plugins/runtime/invocation/services/exec';

describe('native Compose MySQL restore target', () => {
    it.each(['mysql', 'mariadb'] as const)('keeps the %s restore private and refuses to reuse its volume', async family => {
        const prefix = family === 'mysql' ? 'MYSQL' : 'MARIADB';
        const secret = `${family}-fixture-private-password`;
        const operationId = `${family}-prepare`;
        await withFiniteComposeFixture(async fixture => {
            const registered = await fixture.docker.registerImage('worker', 'candidate-b', { registryReferences: [family] });
            const image = { ...registered, registryReference: `${family}@${registered.manifestDigest}` };
            const identity = ownServerMysqlRestoreIdentity(operationId);
            let targetEnvironment: Record<string, string> | undefined;
            let targetService: Record<string, unknown> | undefined;
            const project = createNativeComposeLifecycle({ kind: 'environmentProject', source: fixture.source, sourceKind: 'stored',
                files: ['compose.yaml'], services: ['worker'], images: [image], exec: fixture.exec, envPort: fixture.envPort,
                settleNative: readPluginExecProcessCustodyForHost(fixture.exec).waitForSettlement,
                io: { ...fixture.io, async run(request) {
                    const { args } = request;
                    const targetUp = args.includes(identity.targetName) && args.includes('up');
                    if (targetUp) {
                        expect(args.join(' ')).not.toContain(secret);
                        const model = JSON.parse(Buffer.from(request.stdin!).toString('utf8'));
                        targetService = model.services.worker;
                        targetEnvironment = model.services.worker.environment;
                    }
                    const output = await fixture.io.run(request);
                    // Docker boundary fixture keeps structural configuration for
                    // status tests, but omits HostConfig.NetworkMode in inspect.
                    if (args[0] === 'inspect' && args[2] === 'container' && output.exitCode === 0) {
                        const rows = JSON.parse(output.stdout);
                        for (const row of rows) if (row.Config.Labels['com.docker.compose.project'] === identity.targetName) {
                            row.HostConfig.NetworkMode = targetService?.network_mode;
                        }
                        return { ...output, stdout: JSON.stringify(rows) };
                    }
                    return output;
                } },
            });
            try {
                const render = await project.render();
                const restore = () => machineNativeEffectAdmission.run({
                    operation: { operationId: `${family}-confirm`, kind: 'restore' }, keys: render.keys,
                }, context => project.openMysqlRestoreTarget({ ...identity, operationId, render, context, sourceService: 'worker',
                    family, database: 'app', imageConfigDigest: image.configDigest }));
                const target = await restore();
                await target.dispose();
                expect(targetEnvironment).toEqual({ [`${prefix}_USER`]: 'app_user', [`${prefix}_PASSWORD`]: secret,
                    [`${prefix}_ROOT_PASSWORD`]: 'fixture-root-password', [`${prefix}_DATABASE`]: 'app' });
                expect(targetService).toMatchObject({ network_mode: 'none', pull_policy: 'never',
                    command: family === 'mysql' ? ['--event-scheduler=OFF', '--disable-log-bin'] : ['--event-scheduler=OFF'] });
                expect(targetService?.ports).toBeUndefined();
                expect(targetService?.volumes).toEqual([expect.objectContaining({ source: 'restoreData', target: '/var/lib/mysql' })]);
                await expect(restore()).rejects.toMatchObject({ code: 'service_admission_unavailable', details: { reason: 'native_mysql_restore_target_not_fresh' } });
            } finally { await project.dispose(); }
        }, { namedVolume: true, nativeExecutableIo: true, runtimeSecrets: { DB_PASSWORD: secret, DB_ROOT_PASSWORD: 'fixture-root-password' },
            serviceEnvironment: { [`${prefix}_USER`]: 'app_user', [`${prefix}_PASSWORD`]: '${DB_PASSWORD}',
                [`${prefix}_ROOT_PASSWORD`]: '${DB_ROOT_PASSWORD}', [`${prefix}_DATABASE`]: 'incumbent' } });
    });
});
