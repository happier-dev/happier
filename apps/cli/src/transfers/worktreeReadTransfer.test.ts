import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, onTestFinished } from 'vitest';
import { TransferSessionStore } from '@happier-dev/transfers/node';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { configuration } from '@/configuration';
import { openLocalWorktreeCheckout } from '@/rpc/handlers/fileSystem/worktreeCheckout';
import { OS_USER_FILESYSTEM_ACCESS_POLICY } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { createWorktreeReadTransferHost } from './worktreeReadTransfer';

it('promotes one admitted checkout into the finite owner, refuses another requester and closes native cleanup once', async () => {
    const root = await mkdtemp(join(tmpdir(), 'worktree-transfer-'));
    const store = new TransferSessionStore({ ttlMs: configuration.filesTransferSessionTtlMs });
    onTestFinished(async () => { await store.dispose(); await rm(root, { recursive: true, force: true }); });
    await writeFile(join(root, 'asset'), 'abcdef');
    await writeFile(join(root, 'private'), 'private');
    const host = createWorktreeReadTransferHost(store);
    const controller = new AbortController();
    const context: ActionExecutorContext = { surface: 'agent', authority: 'account_automation', runtimeAccountId: 'installed-owner', serverIdentityId: 'home',
        machineAdmission: { actorAccountId: 'guest', custodianAccountId: 'installed-owner', machineId: 'machine', installationId: 'installation', role: 'use', encryptionMode: 'plain' } };
    let cleanup: { dispose(): void | Promise<void> } | undefined;
    let nativeCloses = 0;
    const checkout = await host.open({ context, signal: controller.signal, retainCleanup: value => { cleanup = value; },
        async open(signal, retainCleanup) {
            retainCleanup({ async dispose() { nativeCloses += 1; } });
            return openLocalWorktreeCheckout({ rootPath: root, signal, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
        } });
    const transfer = await checkout?.openReadTransfer?.({ paths: ['asset'] });
    expect(transfer).toBeDefined();
    controller.abort();
    await cleanup?.dispose();
    expect(nativeCloses).toBe(0);
    const read = { id: transfer!.id, path: 'asset', offset: 0, length: 3 };
    const foreign = { ...context, machineAdmission: { ...context.machineAdmission!, actorAccountId: 'installed-owner' } };
    await expect(host.read(foreign, read)).rejects.toMatchObject({ code: 'FILESYSTEM_TRANSFER_SCOPE_MISMATCH' });
    await expect(host.close(foreign, transfer!)).rejects.toMatchObject({ code: 'FILESYSTEM_TRANSFER_SCOPE_MISMATCH' });
    await expect(host.read({ ...context, serverIdentityId: 'other-home' }, read))
        .rejects.toMatchObject({ code: 'FILESYSTEM_TRANSFER_SCOPE_MISMATCH' });
    await expect(host.read(context, { ...read, path: 'private' })).rejects.toMatchObject({ code: 'access_denied' });
    expect(await host.read(context, read)).toEqual({ bytes: Buffer.from('abc'), sizeBytes: 6 });
    expect(await host.read(context, { ...read, offset: 3 })).toEqual({ bytes: Buffer.from('def'), sizeBytes: 6 });
    await host.close(context, transfer!);
    expect(nativeCloses).toBe(1);
    await expect(host.read(context, read)).rejects.toMatchObject({ code: 'source_unavailable' });
    await host.close(context, transfer!);
    expect(nativeCloses).toBe(1);
});

it.each(['cancelled', 'closed-store', 'missing-requester'] as const)('releases the real checkout after %s issuance without promoting cleanup', async cause => {
    const root = await mkdtemp(join(tmpdir(), 'worktree-transfer-'));
    const store = new TransferSessionStore({ ttlMs: configuration.filesTransferSessionTtlMs });
    const host = createWorktreeReadTransferHost(store);
    onTestFinished(async () => { await store.dispose(); await rm(root, { force: true, recursive: true }); });
    const context: ActionExecutorContext = { surface: 'agent', authority: 'account_automation', runtimeAccountId: 'installed-owner', serverId: 'home',
        ...(cause === 'missing-requester' ? {} : { machineAdmission: { actorAccountId: 'guest', custodianAccountId: 'installed-owner', machineId: 'machine', installationId: 'installation', role: 'use', encryptionMode: 'plain' } as const }) };
    const controller = new AbortController();
    let closes = 0;
    let cleanup: { dispose(): void | Promise<void> } | undefined;
    const checkout = await host.open({ context, signal: controller.signal, retainCleanup: value => { cleanup = value; },
        async open(signal, retainCleanup) {
            retainCleanup({ async dispose() { closes += 1; } });
            return openLocalWorktreeCheckout({ rootPath: root, signal, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
        } });
    if (cause === 'cancelled') controller.abort();
    if (cause === 'closed-store') await store.dispose();
    const issuance = checkout!.openReadTransfer!({ paths: ['asset'] });
    if (cause === 'cancelled') await expect(issuance).rejects.toMatchObject({ name: 'AbortError' });
    else if (cause === 'missing-requester') await expect(issuance).rejects.toMatchObject({
        code: 'filesystem_identity_custody_unavailable', message: 'Requester-bound checkout access is unavailable',
    });
    else await expect(issuance).rejects.toThrow();
    await cleanup?.dispose();
    await cleanup?.dispose();
    expect(closes).toBe(1);
});

it.each(['committed', 'replaced-by-another-writer', 'ordinary-write'] as const)(
    'settles a %s write when Stop arrives before the helper reply', async outcome => {
        const root = await mkdtemp(join(tmpdir(), 'worktree-write-outcome-'));
        const path = join(root, 'draft');
        const initial = Buffer.from('initial');
        const edited = Buffer.from('edited');
        const competing = Buffer.from('new workspace edit');
        const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
        const store = new TransferSessionStore({ ttlMs: configuration.filesTransferSessionTtlMs });
        const host = createWorktreeReadTransferHost(store);
        onTestFinished(async () => { await store.dispose(); await rm(root, { force: true, recursive: true }); });
        await writeFile(path, initial);
        const context: ActionExecutorContext = { surface: 'ui', authority: 'account_automation', runtimeAccountId: 'owner' };
        const invocation = new AbortController();
        const replyLost = new Error('native helper reply lost');
        let cleanup: { dispose(): Promise<void> } | undefined;
        const checkout = await host.open({
            context, signal: invocation.signal, retainCleanup: value => { cleanup = value; },
            async open(signal) {
                const local = await openLocalWorktreeCheckout({ rootPath: root, signal, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
                if (!local) throw new Error('Fixture checkout unavailable');
                return { ...local, async replaceFile(params) {
                    const result = await local.replaceFile(params);
                    expect(result.success).toBe(true);
                    if (outcome === 'replaced-by-another-writer') await writeFile(path, competing);
                    invocation.abort();
                    throw replyLost;
                } };
            },
        });
        if (!checkout?.replaceFile || !cleanup) throw new Error('Fixture write not available');
        try {
            const write = checkout.replaceFile({ path: 'draft', expectedHash: digest(initial), bytes: edited,
                ...(outcome === 'ordinary-write' ? {} : { confirmOnError: true as const }) });
            if (outcome === 'committed') {
                await expect(write).resolves.toEqual({ success: true, hash: digest(edited) });
            } else {
                await expect(write).rejects.toBe(replyLost);
            }
            await expect(checkout.readFiles(['draft'])).rejects.toMatchObject({ name: 'AbortError' });
        } finally {
            await cleanup.dispose();
        }
    },
);
