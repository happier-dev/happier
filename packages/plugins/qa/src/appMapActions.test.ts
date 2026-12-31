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
    it.each([2, 20])('lists and reads once for %s pages and includes only named pictures', async count => {
        const installedCheckout = fixture(installer, count);
        const checkout = fixture(requester, count);
        const kit = await createPluginTestkit({
            manifest: qa.manifest, module: qa, services: { worktreeEnvironment: installedCheckout },
        });
        onTestFinished(() => kit.dispose());
        const read = (pictures?: string[]) => kit.invokeAction(APP_MAP_ACTION_IDS.read, { ...address, ...(pictures ? { pictures } : {}) },
            { ...invocation, services: { worktreeEnvironment: checkout } });
        await expect(read()).resolves.toMatchObject({
            state: 'ready', unreadable: 0,
            pages: Array.from({ length: count }, (_, n) => ({ title: `requester feature ${n}` })),
        });
        expect(installedCheckout.admitCheckout).not.toHaveBeenCalled();
        expect(checkout.admitCheckout).toHaveBeenCalledExactlyOnceWith({ ...address, access: 'read' });
        expect(checkout.listDirectory).toHaveBeenCalledExactlyOnceWith(folder);
        expect(checkout.readFiles).toHaveBeenCalledTimes(1);
        expect(checkout.readFiles.mock.calls[0][0]).toHaveLength(count);
        expect(checkout.readFiles.mock.calls[0][0].every(path => path.endsWith('.md'))).toBe(true);
        await expect(read(['feature-1'])).resolves.toMatchObject({ state: 'ready',
            pictures: [{ name: 'feature-1', pngBase64: 'iVBORw==' }] });
        expect(checkout.listDirectory.mock.calls).toHaveLength(2);
        expect(checkout.readFiles.mock.calls).toHaveLength(2);
        expect(checkout.readFiles.mock.calls[1][0].filter(path => path.endsWith('.png'))).toEqual([`${folder}/feature-1.png`]);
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
