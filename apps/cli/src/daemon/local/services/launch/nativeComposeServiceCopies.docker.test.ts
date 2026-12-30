import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { readNativeComposeEndpointCopiesRefusal } from './nativeComposeStartFirst';
import { hasNativeComposeWritableVolume } from './nativeComposeStorage';

const binary = process.env.HAPPIER_TEST_SERVICE_COPIES_DOCKER_EXECUTABLE;
const image = process.env.HAPPIER_TEST_SERVICE_COPIES_DOCKER_IMAGE;
const execute = promisify(execFile);

it.skipIf(!binary || !image)('keeps one container for the restricted models and honors copies authored in Compose', async () => {
    const project = `happier-w77-${randomUUID().slice(0, 8)}`;
    const root = await mkdtemp(join(tmpdir(), 'happier-service-copies-'));
    const path = join(root, 'compose.json');
    const run = async (...args: string[]) => (await execute(binary!, args, {
        env: { ...process.env, HOME: userInfo().homedir },
    })).stdout.trim();
    const compose = (...args: string[]) => run('compose', '-p', project, '-f', path, ...args);
    const service = { image, entrypoint: ['sleep', '120'], network_mode: 'none' };
    const composeFile = { services: {
        stored: { ...service, volumes: ['data:/data'] },
        fixed: { ...service, container_name: `${project}-fixed` },
        authored: { ...service, scale: 2, volumes: ['author-data:/data'] },
    }, volumes: { data: {}, 'author-data': {} } };
    try {
        await writeFile(path, JSON.stringify(composeFile));
        const normalized = JSON.parse(await compose('config', '--format', 'json'));
        expect(hasNativeComposeWritableVolume(normalized.services.stored)).toBe(true);
        expect(readNativeComposeEndpointCopiesRefusal(normalized.services.fixed)).toBe('container_name');

        await compose('up', '--detach', '--pull', 'never');
        const ids = async (name: string) => (await compose('ps', '--quiet', '--status', 'running', name)).split(/\s+/u).filter(Boolean);
        const stored = await ids('stored');
        expect(stored).toHaveLength(1);
        expect(await ids('fixed')).toHaveLength(1);
        expect(await ids('authored')).toHaveLength(2);
        const mounts = JSON.parse(await run('inspect', '--format', '{{json .Mounts}}', stored[0]));
        expect(mounts).toContainEqual(expect.objectContaining({ Type: 'volume', Name: `${project}_data`, Destination: '/data', RW: true }));
    } finally {
        try {
            await compose('down', '--volumes');
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    }
}, 60_000);
