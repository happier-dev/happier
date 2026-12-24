import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { userInfo } from 'node:os';
import { expect, it } from 'vitest';
import { readEarlierRestoreCopiesV1 } from '@happier-dev/deployments';
import { readOwnServerTeardownVolumes, settleOwnServerTeardownVolumes } from '@/deployments/targets/ownServer/teardownVolumes';
import { buildNativeComposeRestoreVolumeCreateArgs, readNativeComposeReplacedVolumes, removeNativeComposeReplacedVolume } from './nativeComposeVolumes';

// The canonical test Home hides Docker; an explicit opt-in lends the installed executable.
const dockerExecutable = process.env.HAPPIER_TEST_RESTORE_VOLUMES_DOCKER_EXECUTABLE ?? '';

it.skipIf(!dockerExecutable)('tells the volumes restores left from everything else, and removes them alone and with the Environment', async () => {
    const run = (args: readonly string[]) => new Promise<{ exitCode: number; stdout: string; stderr: string }>((resolve, reject) => {
        const child = execFile(dockerExecutable, [...args], { env: { ...process.env, HOME: userInfo().homedir }, encoding: 'utf8' }, (error, stdout, stderr) => {
            if (error && typeof error.code !== 'number') { reject(error); return; }
            resolve({ exitCode: typeof error?.code === 'number' ? error.code : 0, stdout, stderr });
        });
        child.stdin?.end();
    });
    const project = `happier-restore-volumes-${randomUUID().slice(0, 8)}`;
    const [original, first, second, third, neighbour, foreign] = ['data', 'first', 'second', 'third', 'neighbour', 'foreign'].map(name => `${project}_${name}`) as
        [string, string, string, string, string, string];
    const checked = async (args: readonly string[]) => {
        const result = await run(args);
        expect(result.exitCode, result.stderr).toBe(0);
        return result.stdout.trim();
    };
    const present = async () => (await checked(['volume', 'ls', '--filter', `name=${project}`, '--format', '{{.Name}}'])).split(/\r?\n/u).filter(Boolean).sort();
    try {
        const compose = ['--label', `com.docker.compose.project=${project}`];
        await checked(['volume', 'create', ...compose, original]);
        await checked(['volume', 'create', ...compose, neighbour]);
        await checked(['volume', 'create', foreign]);
        await checked(buildNativeComposeRestoreVolumeCreateArgs({ name: first, operationId: 'one', project, replaces: original }));
        await checked(buildNativeComposeRestoreVolumeCreateArgs({ name: second, operationId: 'two', project, replaces: first }));

        // Restore two just replaced `first`: only what restore one had replaced may go.
        const replaced = await readNativeComposeReplacedVolumes({ project, run });
        expect(readEarlierRestoreCopiesV1(first, replaced)).toEqual([{ name: original, restoredAt: expect.stringMatching(/^20\d\d-.*Z$/u) }]);
        expect(readEarlierRestoreCopiesV1(neighbour, replaced)).toEqual([]);
        // A volume outside the project is named as the person's own.
        await checked(buildNativeComposeRestoreVolumeCreateArgs({ name: third, operationId: 'three', project, replaces: foreign }));
        expect(readEarlierRestoreCopiesV1(third, await readNativeComposeReplacedVolumes({ project, run }))).toMatchObject([{ name: foreign, external: true }]);
        await checked(['volume', 'rm', third]);

        await removeNativeComposeReplacedVolume({ name: original, run });
        expect(await present()).toEqual([first, foreign, neighbour, second].sort());
        // Gone copies are no longer named.
        expect(readEarlierRestoreCopiesV1(second, await readNativeComposeReplacedVolumes({ project, run }))).toMatchObject([{ name: first }]);

        // Deleting the Environment with its data takes the kept copy along.
        const resources = await readOwnServerTeardownVolumes({ projects: [project], machineId: 'machine', run });
        expect(resources.map(resource => resource.id)).toEqual([first, neighbour, second].sort());
        expect(await settleOwnServerTeardownVolumes({ resources: resources.map(resource => ({ ...resource, disposition: 'remove' as const })), run })).toBeNull();
        expect(await present()).toEqual([foreign]);
    } finally {
        await run(['volume', 'rm', '--force', original, first, second, third, neighbour, foreign]);
    }
}, 60_000);
