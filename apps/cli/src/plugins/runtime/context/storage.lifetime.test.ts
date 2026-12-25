import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir, uptime } from 'node:os';
import { dirname, join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { withJsonOwnerFileLock } from '@/utils/fs/jsonOwnerFileLock';
import { writeJsonAtomic } from '@/utils/fs/writeJsonAtomic';

import { createDaemonPluginSecretCustodyRouter, createDeclaredPluginSecretsService } from './secrets';
import { createPluginStorageOwner, createStablePluginStorageService } from './storage';

vi.mock('node:fs/promises', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    return { ...actual, stat: vi.fn(actual.stat) };
});

describe('daemon storage read cost', () => {
    it('checks one snapshot for 50 exact keys and observes a replaced dismissal file', async () => {
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-plugin-storage-selection-'));
        const paths = resolvePluginStorePaths({ happyHomeDir });
        const pluginId = 'acme.plugin';
        const file = join(paths.storageDir, pluginId, 'daemon.v1.json');
        const storage = createStablePluginStorageService({
            paths, pluginId, occurrenceId: 'selection', signal: new AbortController().signal, isOccurrenceCurrent: () => true,
        }).daemon;
        const keys = Array.from({ length: 49 }, (_, index) => `finding/target/content-${index}`).concat('constructor');
        const replace = async (dismissed: string) => await writeJsonAtomic(file, {
            t: 'happier_plugin_storage_scope_v1',
            values: { [dismissed]: true, 'finding/other-target/content-0': true },
        });
        const statSelection = () => vi.mocked(stat).mock.calls.filter(([path]) => path === file).length;
        try {
            await replace(keys[0]!);
            vi.mocked(stat).mockClear();
            expect(await storage.getMany(keys)).toEqual(keys.map((_, index) => index === 0 ? true : null));
            expect(statSelection()).toBe(1);
            await replace(keys[1]!);
            expect(await storage.getMany(keys)).toEqual(keys.map((_, index) => index === 1 ? true : null));
            expect(statSelection()).toBe(2);
            await expect(storage.getMany(['finding/target/content-1', '@happier/private']))
                .rejects.toMatchObject({ code: 'plugin_storage_reserved_key' });
            expect(await storage.getMany([])).toEqual([]);
            expect(statSelection()).toBe(2);
        } finally {
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    });

    it('parses one unchanged file across invocation readers and observes an external atomic replacement', async () => {
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-plugin-storage-read-'));
        const paths = resolvePluginStorePaths({ happyHomeDir });
        const pluginId = 'acme.plugin';
        const file = join(paths.storageDir, pluginId, 'daemon.v1.json');
        const scope = (occurrenceId: string) => createStablePluginStorageService({
            paths, pluginId, occurrenceId, signal: new AbortController().signal, isOccurrenceCurrent: () => true,
        }).daemon;
        const keys = Array.from({ length: 24 }, (_, index) => `finding/${index}`);
        const replace = async (dismissed: string) => await writeJsonAtomic(file, {
            t: 'happier_plugin_storage_scope_v1',
            values: Object.fromEntries(keys.map(key => [key, { marker: 'parse-storage-fixture', dismissed }])),
        });
        const parse = JSON.parse;
        let parses = 0;
        const observer = vi.spyOn(JSON, 'parse').mockImplementation((text, reviver) => {
            if (text.includes('parse-storage-fixture')) parses += 1;
            return parse(text, reviver);
        });
        try {
            await replace('yes');
            const a = scope('one');
            const b = scope('two');
            const reads = async () => await Promise.all(keys.map((key, index) =>
                (index % 2 === 0 ? a : b).get(key)));
            expect(await reads()).toEqual(keys.map(() => ({ marker: 'parse-storage-fixture', dismissed: 'yes' })));
            expect(parses).toBe(1);
            await replace('new');
            expect(await reads()).toEqual(keys.map(() => ({ marker: 'parse-storage-fixture', dismissed: 'new' })));
            expect(parses).toBe(2);
        } finally {
            observer.mockRestore();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    });
});

describe('plugin file mutation lifetime', () => {
    it.each(['storage', 'secrets'] as const)('%s retains an old lock whose owner cannot be proven dead', async (kind) => {
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'plugin-unknown-lock-'));
        const paths = resolvePluginStorePaths({ happyHomeDir });
        const controller = new AbortController();
        const pluginId = 'acme.plugin';
        const lockPath = kind === 'storage'
            ? join(paths.storageDir, pluginId, 'daemon.v1.json.lock')
            : join(paths.secretsDir, pluginId, 'secrets.v1.json.lock');
        const unknownOwner = '{"incomplete":"owner"}';
        await mkdir(dirname(lockPath), { recursive: true });
        await writeFile(lockPath, unknownOwner);
        // Old, but written since this computer started: only a record from before has no possible owner.
        const sinceBoot = Date.now() / 1_000 - Math.min(uptime() / 2, 3_600);
        await utimes(lockPath, sinceBoot, sinceBoot);
        const service = kind === 'storage'
            ? createStablePluginStorageService({ paths, pluginId, occurrenceId: 'occurrence', signal: controller.signal, isOccurrenceCurrent: () => true }).daemon
            : createDeclaredPluginSecretsService({
                pluginId, declarations: [{ id: 'token', custody: 'daemon' }],
                resolveCustody: createDaemonPluginSecretCustodyRouter({ paths,
                    resolveDeviceLocalSecretStorage: async () => ({ deriveSecretKey: () => new Uint8Array(32).fill(7) }),
                }).resolve,
                signal: controller.signal, isOccurrenceCurrent: () => true, registerRawForRedaction: () => {},
            });
        const pending = service.set('token', 'must-not-write').then(
            () => ({ ok: true }), (error: unknown) => ({ ok: false, error }),
        );
        try {
            await new Promise((resolve) => setTimeout(resolve, 100));
            controller.abort();
            expect(await pending).toMatchObject({ ok: false });
            expect(await readFile(lockPath, 'utf8')).toBe(unknownOwner);
        } finally {
            controller.abort();
            await pending;
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    });

    it.each(['storage', 'secrets'] as const)('%s waits for a healthy writer beyond five seconds', async (kind) => {
        await exerciseLockWait(kind, null);
    });

    for (const cancellation of ['operation', 'occurrence'] as const) {
        it.each(['storage', 'secrets'] as const)(`%s cancels a queued mutation on ${cancellation} retirement`, async (kind) => {
            await exerciseLockWait(kind, cancellation);
        });
    }
});

async function exerciseLockWait(kind: 'storage' | 'secrets', cancellation: 'operation' | 'occurrence' | null): Promise<void> {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'plugin-lock-lifetime-'));
    const paths = resolvePluginStorePaths({ happyHomeDir });
    const occurrence = new AbortController();
    const operation = new AbortController();
    const pluginId = 'acme.plugin';
    const storage = createStablePluginStorageService({
        paths, pluginId, occurrenceId: 'occurrence', signal: occurrence.signal, isOccurrenceCurrent: () => true,
    });
    const custody = createDaemonPluginSecretCustodyRouter({
        paths, resolveDeviceLocalSecretStorage: async () => ({ deriveSecretKey: () => new Uint8Array(32).fill(7) }),
    });
    const secrets = createDeclaredPluginSecretsService({
        pluginId, declarations: [{ id: 'token', custody: 'daemon' }], resolveCustody: custody.resolve,
        signal: occurrence.signal, isOccurrenceCurrent: () => true, registerRawForRedaction: () => {},
    });
    const lockPath = kind === 'storage'
        ? join(paths.storageDir, pluginId, 'daemon.v1.json.lock')
        : join(paths.secretsDir, pluginId, 'secrets.v1.json.lock');
    let release!: () => void;
    let acquired = false;
    let pendingMutation: Promise<unknown> | undefined;
    const holder = withJsonOwnerFileLock({
        lockPath, timeoutMs: Infinity, staleAfterMs: 30_000, errorCode: 'test_lock_unavailable',
    }, async () => {
        acquired = true;
        await new Promise<void>((resolve) => { release = resolve; });
    });
    try {
        await vi.waitFor(() => expect(acquired).toBe(true));
        let settled = false;
        const mutation = (kind === 'storage'
            ? storage.daemon.set('token', 'new-value', { signal: operation.signal })
            : secrets.set('token', 'new-value', { signal: operation.signal }))
            .then(() => ({ ok: true as const }), (error: unknown) => ({ ok: false as const, error }))
            .finally(() => { settled = true; });
        pendingMutation = mutation;
        if (cancellation) {
            // The explicit operation signal must not mask occurrence retirement.
            (cancellation === 'occurrence' ? occurrence : operation).abort();
            await vi.waitFor(() => expect(settled).toBe(true), { timeout: 1_000 });
            expect(await mutation).toMatchObject({ ok: false });
            release();
            await holder;
            const reader = kind === 'storage' ? createPluginStorageOwner({ paths, pluginId }).daemon.get('token')
                : custody.resolve({ pluginId, declaration: { id: 'token', custody: 'daemon' } })!.get('token');
            expect(await reader).toBeNull();
        } else {
            await new Promise((resolve) => setTimeout(resolve, 5_100));
            expect(settled).toBe(false);
            release();
            await holder;
            expect(await mutation).toEqual({ ok: true });
            expect(await (kind === 'storage' ? storage.daemon.get('token') : secrets.get('token'))).toBe('new-value');
        }
    } finally {
        release?.();
        await holder;
        await pendingMutation;
        await rm(happyHomeDir, { recursive: true, force: true });
    }
}
