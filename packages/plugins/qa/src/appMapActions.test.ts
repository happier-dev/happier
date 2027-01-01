import { mkdir, mkdtemp, readdir, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';

import { APP_MAP_ACTION_IDS } from './appMapActionIds.js';
import * as qa from './index.js';

const address = { workspaceId: 'ledger', machineId: 'computer' };
const folder = '.happier/app';
const installer = { accountId: 'installer' };
const requester = { accountId: 'requester' };
const invocation = { requesterAccount: requester, chosenMachine: { machineId: address.machineId, installationId: 'machine-installation' }, surface: 'plugin' } as const;
const bytes = (text: string) => new TextEncoder().encode(text);

function fixture(account: { accountId: string }, count: number, status: 'ok' | 'absent' | 'unreadable' | 'managed' = 'ok') {
    const files = Array.from({ length: count }, (_, n) => [
        [`feature-${n}.md`, bytes(`# ${account.accountId} feature ${n}\n![Picture](feature-${n}.png)`)],
        [`feature-${n}.png`, new Uint8Array([0x89, 0x50, 0x4e, 0x47])],
    ] as const).flat();
    const byName = new Map<string, Uint8Array>(files);
    const listDirectory = vi.fn(async () => {
        if (status === 'unreadable') throw new Error('EACCES');
        return status === 'absent' ? undefined : files.map(([name]) => ({ name, kind: 'file' as const }));
    });
    const readFiles = vi.fn(async (paths: readonly string[]) => paths.map(path => byName.get(path.slice(folder.length + 1))));
    const admitCheckout = vi.fn(async () => status === 'managed' ? undefined : { listDirectory, readFiles });
    return { listDirectory, readFiles, admitCheckout, readDotenv: async () => undefined, listDotenv: async () => undefined };
}

describe('app-map/read', () => {
    it.each([2, 20])('reads %s pages once across two picture batches', async count => {
        const installedCheckout = fixture(installer, count);
        const checkout = fixture(requester, count);
        const kit = await createPluginTestkit({
            manifest: qa.manifest, module: qa, services: { worktreeEnvironment: installedCheckout },
        });
        onTestFinished(() => kit.dispose());
        const read = (pictures?: string[]) => kit.invokeAction(APP_MAP_ACTION_IDS.read, { ...address, ...(pictures ? { pictures } : {}) },
            { ...invocation, services: { worktreeEnvironment: checkout } });
        const catalog = await read();
        expect(catalog).toMatchObject({
            state: 'ready', unreadable: 0,
            pages: Array.from({ length: count }, (_, n) => ({ title: `requester feature ${n}` })),
        });
        expect(checkout.listDirectory).toHaveBeenCalledExactlyOnceWith(folder);
        const first = await read(['feature-0']);
        const second = await read(['feature-1']);
        const batches = [first, second];
        expect(batches).toMatchObject(['feature-0', 'feature-1'].map(name => ({
            state: 'ready', pictures: [{ name, pngBase64: 'iVBORw==' }],
        })));
        expect(installedCheckout.admitCheckout).not.toHaveBeenCalled();
        expect(checkout.admitCheckout.mock.calls).toEqual(Array.from({ length: 3 }, () => [{ ...address, access: 'read' }]));
        const readPaths = checkout.readFiles.mock.calls.flatMap(([paths]) => paths);
        const markdown = readPaths.filter(path => path.endsWith('.md'));
        const pngs = readPaths.filter(path => path.endsWith('.png'));
        const wireBytes = bytes(JSON.stringify(catalog)).length + batches.reduce((total, batch) => total + bytes(JSON.stringify(batch)).length, 0);
        const catalogReplies = [catalog, ...batches].filter(reply => reply && typeof reply === 'object'
            && 'pages' in reply && Array.isArray(reply.pages) && reply.pages.length > 0).length;
        console.info(`MAP8 pages=${count} actions=3 listings=${checkout.listDirectory.mock.calls.length} md=${markdown.length} png=${pngs.length} catalogs=${catalogReplies} wireBytes=${wireBytes}`);
        expect(markdown).toHaveLength(count);
        expect(pngs).toEqual([`${folder}/feature-0.png`, `${folder}/feature-1.png`]);
        expect(catalogReplies).toBe(1);
    });

    it('serves regular pictures only from the map folder and omits a vanished picture', async () => {
        const root = await mkdtemp(join(tmpdir(), 'qa-app-map-'));
        onTestFinished(() => rm(root, { force: true, recursive: true }));
        await mkdir(join(root, folder), { recursive: true });
        await writeFile(join(root, 'outside.png'), 'outside the map');
        for (const name of ['regular', 'linked']) {
            await writeFile(join(root, folder, `${name}.md`), `# ${name}\n![Picture](${name}.png)`);
        }
        const regular = join(root, folder, 'regular.png');
        await writeFile(regular, new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
        await symlink(join(root, 'outside.png'), join(root, folder, 'linked.png'), 'file');
        // The admitted checkout exposes regular directory entries only, while its file
        // reader can follow a link to another file within this same checkout.
        const readFiles = vi.fn(async (paths: readonly string[]) => Promise.all(paths.map(path => readFile(join(root, path)))));
        const checkout = {
            listDirectory: async (path: string) => (await readdir(join(root, path), { withFileTypes: true }))
                .filter(entry => entry.isFile()).map(entry => ({ name: entry.name, kind: 'file' as const })),
            readFiles,
        };
        const kit = await createPluginTestkit({ manifest: qa.manifest, module: qa, services: {
            worktreeEnvironment: { admitCheckout: async () => checkout, readDotenv: async () => undefined, listDotenv: async () => undefined },
        } });
        onTestFinished(() => kit.dispose());
        const read = (pictures: string[]) => kit.invokeAction(APP_MAP_ACTION_IDS.read, { ...address, pictures }, invocation);

        await expect(read(['regular', 'linked'])).resolves.toMatchObject({
            state: 'ready', pictures: [{ name: 'regular', pngBase64: 'iVBORw==' }],
        });
        for (const outside of ['../../outside', '..\\..\\outside']) {
            await expect(read([outside])).rejects.toMatchObject({ code: 'plugin_action_input_schema_invalid' });
        }
        expect(readFiles.mock.calls.flatMap(([paths]) => paths)).not.toContain(`${folder}/linked.png`);
        await unlink(regular);
        await expect(read(['regular', 'linked'])).resolves.toMatchObject({ state: 'ready', pictures: [] });
    });

    it.each([
        ['absent', { state: 'ready', pages: [], unreadable: 0 }],
        ['unreadable', { state: 'unavailable', reason: 'unreadable' }],
        ['managed', { state: 'unavailable', reason: 'no_checkout' }],
    ] as const)('distinguishes a missing map from an unavailable checkout (%s)', async (status, result) => {
        const checkout = fixture(requester, 0, status);
        const kit = await createPluginTestkit({ manifest: qa.manifest, module: qa, services: { worktreeEnvironment: checkout } });
        onTestFinished(() => kit.dispose());
        await expect(kit.invokeAction(APP_MAP_ACTION_IDS.read, address,
            invocation)).resolves.toEqual(result);
        expect(checkout.readFiles).not.toHaveBeenCalled();
    });
});
