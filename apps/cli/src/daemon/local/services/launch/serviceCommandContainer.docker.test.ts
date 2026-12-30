import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, symlink } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { createOwnServerNativeRuntime } from '@/deployments/targets/ownServer/nativeRuntime';
import { withTempDir } from '@/testkit/fs/tempDir';
import { machineNativeEffectAdmission } from './machineNativeEffectAdmission';
import { executeAdmittedServiceCommand } from './serviceCommand';
import { admitServiceCommandContainerForHost } from './serviceCommandContainer';

const dockerExecutable = process.env.HAPPIER_TEST_SERVICE_COMMAND_DOCKER_EXECUTABLE;
const execute = promisify(execFile);
const image = 'postgres:17';
const dataPath = '/var/lib/postgresql/data';

it.skipIf(!dockerExecutable).each(['cancelled before start', 'completed'] as const)(
    'removes the helper’s anonymous image volume and preserves mounted data when %s', async outcome => {
        await withTempDir('service-helper-volumes-', async root => {
            const prefix = `happier-service-helper-volumes-${randomUUID()}`;
            const app = `${prefix}-app`;
            const helper = `${prefix}-helper`;
            const probe = `${prefix}-probe`;
            const namedVolume = `${prefix}-named`;
            const docker = async (args: string[]) => (await execute(dockerExecutable!, args, {
                env: { ...process.env, HOME: userInfo().homedir },
            })).stdout.trim();
            const volumeAt = (container: string, destination: string) => docker(['container', 'inspect', '--format',
                `{{range .Mounts}}{{if eq .Destination "${destination}"}}{{.Name}}{{end}}{{end}}`, container]);
            const tools = join(root, 'bin');
            await mkdir(tools);
            await symlink(dockerExecutable!, join(tools, 'docker'));
            vi.stubEnv('PATH', `${tools}${delimiter}${process.env.PATH ?? ''}`);
            const lifetime = new AbortController();
            const operation = new AbortController();
            const runtime = createOwnServerNativeRuntime({ cwd: root, signal: lifetime.signal, isCurrent: () => true });
            let appVolume: string | undefined;
            let helperVolume: string | undefined;
            try {
                await docker(['volume', 'create', namedVolume]);
                await docker(['create', '--pull=never', '--name', app, '--entrypoint', '/bin/sh',
                    '--mount', `type=volume,source=${namedVolume},target=/named`, image, '-ec',
                    'printf app-data > "$PGDATA/sentinel"; printf named-data > /named/sentinel']);
                appVolume = await volumeAt(app, dataPath);
                expect(appVolume).toMatch(/^[a-f0-9]{64}$/u);
                await docker(['start', '--attach', app]);

                const io = { ...runtime.nativeIo, async run(input: Parameters<typeof runtime.nativeIo.run>[0]) {
                    const result = await runtime.nativeIo.run(input);
                    if (input.args[0] === 'create' && result.exitCode === 0) {
                        helperVolume = await volumeAt(helper, dataPath);
                        expect(helperVolume).toMatch(/^[a-f0-9]{64}$/u);
                        expect(helperVolume).not.toBe(appVolume);
                        expect(await docker(['container', 'inspect', '--format', '{{.State.Status}}', helper])).toBe('created');
                        if (outcome === 'cancelled before start') operation.abort();
                    }
                    return result;
                } };
                await machineNativeEffectAdmission.run({
                    operation: { operationId: randomUUID(), kind: 'backup', signal: operation.signal }, keys: [],
                }, async context => {
                    const command = await admitServiceCommandContainerForHost({
                        context, signal: operation.signal, cwd: root, name: helper, redactNativeOutput: true,
                        async assertCurrent() {},
                        createArgs: ['create', '--pull=never', '--interactive', '--name', helper, '--entrypoint', '/bin/sh',
                            '--mount', `type=volume,source=${appVolume},target=/app-data,readonly,volume-nocopy`,
                            '--mount', `type=volume,source=${namedVolume},target=/named,readonly,volume-nocopy`,
                            image, '-ec', 'cat /app-data/sentinel /named/sentinel'],
                    }, { exec: runtime.exec, io });
                    const result = executeAdmittedServiceCommand(command);
                    if (outcome === 'cancelled before start') {
                        await expect(result).rejects.toMatchObject({ name: 'AbortError' });
                    } else {
                        await expect(result).resolves.toMatchObject({
                            kind: 'completed', exitCode: 0, stdout: 'app-datanamed-data',
                        });
                    }
                });

                await expect(docker(['container', 'inspect', helper])).rejects.toMatchObject({ code: 1 });
                await docker(['volume', 'inspect', appVolume, namedVolume]);
                await expect(docker(['run', '--rm', '--pull=never', '--name', probe, '--entrypoint', '/bin/sh',
                    '--mount', `type=volume,source=${appVolume},target=${dataPath},readonly,volume-nocopy`,
                    '--mount', `type=volume,source=${namedVolume},target=/named,readonly,volume-nocopy`,
                    image, '-ec', 'cat "$PGDATA/sentinel" /named/sentinel'])).resolves.toBe('app-datanamed-data');
                const volumes = await docker(['volume', 'ls', '--format', '{{.Name}}', '--filter', `name=${helperVolume}`]);
                expect(volumes.split('\n'), 'the helper’s exact anonymous volume must be removed').not.toContain(helperVolume);
            } finally {
                try {
                    await runtime.settleNative();
                } finally {
                    try {
                        for (const name of [helper, probe, app]) {
                            await docker(['container', 'rm', '--force', '--volumes', name]).catch(error => {
                                if (!String(error.stderr).includes('No such container')) throw error;
                            });
                        }
                        for (const volume of [helperVolume, appVolume, namedVolume]) {
                            if (!volume) continue;
                            await docker(['volume', 'rm', volume]).catch(error => {
                                if (!String(error.stderr).includes('no such volume')) throw error;
                            });
                        }
                    } finally {
                        vi.unstubAllEnvs();
                    }
                }
            }
        });
    },
    60_000,
);
