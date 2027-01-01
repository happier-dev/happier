import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, onTestFinished } from 'vitest';
import { TransferSessionStore } from '@happier-dev/transfers/node';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import type { PluginInvocationContext, PluginServices, WorktreeEnvironmentServiceV1 } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { admitWorkspaceOfficeDocument, readConnectedRecovery } from '../../../../packages/plugins/office-editor/src/workspaceDocument';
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

it.each(['acknowledged', 'reply-lost', 'ordinary-write'] as const)(
    'settles a %s write when Stop arrives before the helper reply', async outcome => {
        const root = await mkdtemp(join(tmpdir(), 'worktree-write-outcome-'));
        const path = join(root, 'draft');
        const initial = Buffer.from('initial');
        const edited = Buffer.from('edited');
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
                    invocation.abort();
                    const result = await local.replaceFile(params);
                    if (outcome === 'reply-lost') throw replyLost;
                    return result;
                } };
            },
        });
        if (!checkout?.replaceFile || !cleanup) throw new Error('Fixture write not available');
        try {
            const write = checkout.replaceFile({ path: 'draft', expectedHash: digest(initial), bytes: edited,
                ...(outcome === 'ordinary-write' ? {} : { finishOnCancel: true as const }) });
            if (outcome === 'ordinary-write') {
                await expect(write).rejects.toMatchObject({ name: 'AbortError' });
                expect(await readFile(path)).toEqual(initial);
            } else {
                if (outcome === 'acknowledged') {
                    await expect(write).resolves.toEqual({ success: true, hash: digest(edited) });
                } else {
                    await expect(write).rejects.toBe(replyLost);
                }
                expect(await readFile(path)).toEqual(edited);
            }
            await expect(checkout.readFiles(['draft'])).rejects.toMatchObject({ name: 'AbortError' });
        } finally {
            await cleanup.dispose();
        }
    },
);

it.each([
    { bytesOnDisk: 'identical', error: new Error('writer reply lost'), reason: 'office_editor_write_unconfirmed' },
    { bytesOnDisk: 'different', error: new Error('writer reply lost'), reason: 'office_editor_write_unconfirmed' },
    { bytesOnDisk: 'identical', error: new PluginError({ code: 'access_denied' }), reason: 'access_denied' },
])('recovers the Office draft on reopen after $reason with $bytesOnDisk bytes from another writer', async ({ bytesOnDisk, error, reason }) => {
    const root = await mkdtemp(join(tmpdir(), 'worktree-office-recovery-'));
    const store = new TransferSessionStore({ ttlMs: configuration.filesTransferSessionTtlMs });
    onTestFinished(async () => { await store.dispose(); await rm(root, { force: true, recursive: true }); });
    const host = createWorktreeReadTransferHost(store);
    const source = { kind: 'workspaceFile' as const, workspaceId: 'ws', machineId: 'machine', path: 'draft.docx' };
    const path = join(root, source.path);
    const initial = Buffer.from('opened');
    const draft = Buffer.from('prepared edit');
    const independentEdit = bytesOnDisk === 'identical' ? Buffer.from(draft) : Buffer.from('a different edit');
    const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
    await writeFile(path, initial);

    let attempts = 0;
    function context() {
        const { signal } = new AbortController();
        const services = {
            logger: { warn() {} },
            fs: { async getPluginDataDirectory() { return join(root, 'office'); } },
            worktreeEnvironment: {
                async admitCheckout({ access }) {
                    return host.open({
                        context: { surface: 'ui', authority: 'account_automation', runtimeAccountId: 'requester' },
                        signal, retainCleanup: cleanup => onTestFinished(() => cleanup.dispose()),
                        async open(checkoutSignal) {
                            const local = await openLocalWorktreeCheckout({
                                rootPath: root, signal: checkoutSignal, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY,
                            });
                            if (!local || access === 'read') return local;
                            return { ...local, async replaceFile() {
                                attempts++;
                                // The writer's transport fails while an independent writer publishes this edition.
                                await writeFile(path, independentEdit);
                                throw error;
                            } };
                        },
                    });
                },
            },
        } satisfies {
            fs: Pick<PluginServices['fs'], 'getPluginDataDirectory'>;
            logger: Pick<PluginServices['logger'], 'warn'>;
            worktreeEnvironment: Pick<WorktreeEnvironmentServiceV1, 'admitCheckout'>;
        };
        return { requesterAccount: { accountId: 'requester' }, surface: 'ui', signal, services } as unknown as PluginInvocationContext; // The Office owner reads only these services.
    }

    const writer = await admitWorkspaceOfficeDocument(context(), source, digest(initial));
    const result = await writer.write(draft, writer.opened.head);
    expect(result).toMatchObject({ ok: false, reason, recovery: { id: expect.any(String) } });
    expect(attempts).toBe(1);

    const reopened = await admitWorkspaceOfficeDocument(context(), source, digest(independentEdit));
    expect(reopened.opened.bytes).toEqual(independentEdit);
    const { revision, sha256 } = reopened.opened.head;
    expect(await readConnectedRecovery({
        source, observedRevision: revision, observedSha256: sha256, recovery: {},
    }, context())).toEqual({
        kind: 'connected_recovery',
        recovery: { id: expect.any(String), opened: writer.opened.head, bytesBase64: draft.toString('base64') },
    });
});
