import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { PluginInvocationContext, PluginServices } from '@happier-dev/plugin-sdk';
import { ConnectedOfficeRecoveryDiscardInputSchema, ConnectedOfficeRecoveryReadInputSchema } from '../../src/office/contracts.js';
import * as office from '../../src/office/engine.js';

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const original = Buffer.from('opened');
const winner = Buffer.from('newest');
const draft = Buffer.from('unsaved');
const source = { kind: 'workspaceFile' as const, workspaceId: 'ws', machineId: 'machine', path: 'example.xlsx' };

async function fixture(cleanup: (finallyRun: () => Promise<void>) => void, fault: {
    beforeWrite?(): void;
} = {}) {
    const root = await mkdtemp(join(tmpdir(), 'happier-connected-office-'));
    cleanup(() => rm(root, { force: true, recursive: true }));
    const file = join(root, source.path);
    await writeFile(file, original);
    const services = {
        logger: { warn() {} },
        fs: { async getPluginDataDirectory() { return join(root, 'office'); } },
        worktreeEnvironment: { async admitCheckout() { return {
            async readFiles(paths: string[]) { return Promise.all(paths.map(path => readFile(join(root, path)))); },
            async replaceFile(params: { path: string; expectedHash: string; bytes: Uint8Array }) {
                const target = join(root, params.path);
                if (digest(await readFile(target)) !== params.expectedHash) return { success: false, errorCode: 'hash_mismatch' };
                fault.beforeWrite?.();
                await writeFile(target, params.bytes);
                return { success: true, hash: digest(params.bytes) };
            },
        }; } },
    } as unknown as PluginServices;
    function context(accountId = 'account') {
        return { requesterAccount: { accountId }, surface: 'ui', signal: new AbortController().signal, services } as PluginInvocationContext;
    }
    function recover(current: typeof source, edition: Uint8Array, id?: string, request = context()) {
        const sha256 = digest(edition);
        const observedRevision = `workspace-file:${edition.byteLength}:${sha256}`;
        return office.readConnectedRecovery(ConnectedOfficeRecoveryReadInputSchema.parse({
            source: current, observedRevision, observedSha256: sha256, recovery: id ? { id } : {},
        }), request);
    }
    return {
        file, context, recover, root,
    };
}

test('keeps refused Workspace bytes across reopening beside the exact current edition, isolated by requester and source, then discards through TYPE', async ({ onTestFinished }) => {
    const disk = await fixture(onTestFinished);
    const writer = await office.admitWorkspaceOfficeDocument(disk.context(), source, digest(original));
    await writeFile(disk.file, winner);
    const refusal = await writer.write(draft, writer.opened.head);
    expect(refusal).toMatchObject({ ok: false, reason: 'hash_mismatch', recovery: { id: expect.any(String) } });
    if (refusal.ok || !refusal.recovery) throw new Error('Workspace conflict did not preserve the stage');
    expect(await readFile(disk.file)).toEqual(winner);
    const id = refusal.recovery.id;
    expect(await disk.recover(source, winner)).toEqual({ kind: 'connected_recovery', recovery: {
        id, opened: writer.opened.head, bytesBase64: draft.toString('base64'),
    } });
    expect(await disk.recover({ ...source, workspaceId: 'another-workspace' }, winner, id)).toEqual({ kind: 'no_connected_recovery' });
    expect(await disk.recover(source, winner, id, disk.context('other-account'))).toEqual({ kind: 'no_connected_recovery' });
    await expect(disk.recover(source, original, id)).rejects.toMatchObject({ code: 'hash_mismatch' });
    const discard = ConnectedOfficeRecoveryDiscardInputSchema.parse({ source,
        observedRevision: `workspace-file:${winner.byteLength}:${digest(winner)}`, observedSha256: digest(winner), discardRecovery: { id },
    });
    await expect(office.discardConnectedRecovery(discard, disk.context('other-account'))).resolves.toEqual({ kind: 'connected_recovery_discarded' });
    expect(await disk.recover(source, winner, id)).toMatchObject({ kind: 'connected_recovery' });
    await expect(office.discardConnectedRecovery(discard, disk.context())).resolves.toEqual({ kind: 'connected_recovery_discarded' });
    expect(await disk.recover(source, winner)).toEqual({ kind: 'no_connected_recovery' });
    expect(await readdir(join(disk.root, 'office', digest(Buffer.from('account'))))).toEqual([]);
});

test('keeps only the latest unconfirmed edit from an opening until a save is confirmed', async ({ onTestFinished }) => {
    let fail = true;
    const disk = await fixture(onTestFinished, { beforeWrite() { if (fail) throw new Error('write helper exited'); } });
    const writer = await office.admitWorkspaceOfficeDocument(disk.context(), source, digest(original));
    const first = await writer.write(draft, writer.opened.head);
    expect(first).toMatchObject({ ok: false, reason: 'office_editor_write_unconfirmed', recovery: { id: expect.any(String) } });
    if (first.ok || !first.recovery) throw new Error('First edit did not leave recovery');
    const newerDraft = Buffer.from('new unsaved change');
    const second = await writer.write(newerDraft, writer.opened.head);
    if (second.ok || !second.recovery) throw new Error('Second edit did not leave recovery');
    expect(await disk.recover(source, original, first.recovery.id)).toEqual({ kind: 'no_connected_recovery' });
    expect(await disk.recover(source, original)).toMatchObject({
        kind: 'connected_recovery', recovery: { id: second.recovery.id, bytesBase64: newerDraft.toString('base64') },
    });
    fail = false;
    await expect(writer.write(newerDraft, writer.opened.head)).resolves.toMatchObject({ ok: true });
    expect(await disk.recover(source, newerDraft)).toEqual({ kind: 'no_connected_recovery' });
});
