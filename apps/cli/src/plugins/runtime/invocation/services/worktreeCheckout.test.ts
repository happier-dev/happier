import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import axios from 'axios';
import { expect, it, onTestFinished, vi } from 'vitest';

import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { createPlainProjectAccountRefRow, projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { OS_USER_FILESYSTEM_ACCESS_POLICY } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { createPluginInvocationHostPolicyResolver } from '../../hostAccess/resolve';
import { bindWorktreeCheckoutAdmission } from './worktreeCheckout';
import { openLocalWorktreeCheckout } from '@/rpc/handlers/fileSystem/worktreeCheckout';
import { createWorktreeReadTransferHost } from '@/transfers/worktreeReadTransfer';
import { TransferSessionStore } from '@happier-dev/transfers/node';
import { configuration } from '@/configuration';
import type { ActionExecutorContext } from '@happier-dev/protocol';

async function guestCheckoutFixture() {
    const root = await mkdtemp(join(tmpdir(), 'happier-worktree-checkout-'));
    onTestFinished(async () => { vi.restoreAllMocks(); await rm(root, { force: true, recursive: true }); });
    const serverId = 'home';
    const machineId = 'machine';
    const target = { kind: 'machine', machineId } as const;
    const requesterId = 'guest';
    const workspaceId = 'checkout';
    const checkout = join(root, 'guest');
    const alternate = join(root, 'alternate');
    const custodian = join(root, 'custodian');
    for (const [path, content] of [[checkout, 'guest work'], [alternate, 'other work'], [custodian, 'private work']] as const) {
        await mkdir(path);
        await writeFile(join(path, 'work.json'), content);
    }
    await symlink(custodian, join(checkout, 'outside'), process.platform === 'win32' ? 'junction' : 'dir');
    const rows = [
        createPlainProjectAccountRefRow({ id: workspaceId, serverId, machineId, rootPath: checkout, createdAtMs: 1 }),
        createPlainProjectAccountRefRow({ id: 'alternate', serverId, machineId, rootPath: alternate, createdAtMs: 1 }),
    ];
    // The Home row read is the HTTP boundary: each bearer sees only its own Account's checkout rows.
    const rowsByBearer: Record<string, typeof rows> = { 'Bearer guest': rows, 'Bearer owner': [
        createPlainProjectAccountRefRow({ id: 'owner-checkout', serverId, machineId, rootPath: custodian, createdAtMs: 1 }),
    ] };
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, request) => {
        expect(request?.headers?.Authorization).toBe('Bearer guest');
        return projectAccountRowsReadHttpResponse(rowsByBearer[String(request?.headers?.Authorization)] ?? [], String(url), body);
    });
    const actionId = 'action.invoke';
    const requestId = 'checkout-action';
    const proof = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'verified-fixture', binding: {
        accountId: requesterId, custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 },
        accountEncryptionMode: 'plain', serverIdentityId: serverId, machineId, installationId: 'install', actionId,
        requestId, admittedMachineRole: 'use', target,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input: {} }),
    } });
    const authorization = { ...proof, requesterAccountProjection: { serverId, accountId: requesterId,
        accountEncryptionMode: 'plain' as const, projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain', material: null,
            randomBytes: bytes => new Uint8Array(bytes) }), isCurrent: async () => true, readArtifact: async () => null },
    requesterHttpProjection: { serverId, serverIdentityId: serverId, serverHttpBaseUrl: 'https://worktree.test', accountId: requesterId,
        isCurrent: async () => true, createRequestHeaders: async () => ({ Authorization: 'Bearer guest' }) } };
    const signal = new AbortController().signal;
    const opened: string[] = [];
    const store = new TransferSessionStore({ ttlMs: configuration.filesTransferSessionTtlMs });
    onTestFinished(() => store.dispose());
    const transfers = createWorktreeReadTransferHost(store);
    const checkoutContext: ActionExecutorContext = { surface: 'agent', authority: 'account_automation',
        runtimeAccountId: 'owner', externalActionTarget: target, externalActionExecutionAuthorization: authorization };
    const select = (access: ('read' | 'write')[]) => createPluginInvocationHostPolicyResolver()({ pluginId: 'test.worktree',
        qualifiedId: 'test.worktree/write', occurrenceId: 'occurrence' }, { surface: 'agent', hostAccessRequests: [{ required: true,
            request: { id: 'checkout', reason: 'Edit the work', capability: 'filesystem', scope: { access, locations: [{ root: 'workspace' }] } },
        }] }).serviceBinding;
    const bind = (access: ('read' | 'write')[], workspaceWrites?: ActionExecutorContext['workspaceWrites'],
        authorizeWorkspaceWrite?: () => Promise<void>, readSessionWorkspaceRef?: Parameters<typeof bindWorktreeCheckoutAdmission>[0]['readSessionWorkspaceRef']) => bindWorktreeCheckoutAdmission({ machineId,
        readSessionWorkspaceRef,
        seed: { signal, authorizeWorkspaceWrite, approvalContext: { ...checkoutContext, workspaceWrites },
            retainCleanup: cleanup => onTestFinished(() => cleanup.dispose()) },
        binding: select(access), readAccount: async () => ({ account: { authorization, effectActionId: actionId }, serverId,
            homeServerId: serverId, serverHttpBaseUrl: 'https://worktree.test' }),
        openFilesystem: async ({ rootPath, context, signal: checkoutSignal, retainCleanup }) => {
            opened.push(rootPath);
            expect(context.externalActionExecutionAuthorization).toBe(authorization);
            return transfers.open({ context, signal: checkoutSignal, retainCleanup: retainCleanup!,
                open: transferSignal => openLocalWorktreeCheckout({ rootPath, signal: transferSignal, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY }) });
        },
    });

    return { root, machineId, workspaceId, checkout, alternate, custodian, post, bind, opened, transfers, checkoutContext };
}

it('admits a guest Agent’s exact checkout once and enforces the declared access', async () => {
    const { machineId, workspaceId, alternate, custodian, post, bind, transfers, checkoutContext } = await guestCheckoutFixture();
    await expect(bind(['read'])({ workspaceId, machineId, access: 'write' })).rejects.toMatchObject({ code: 'access_denied' });
    await expect(bind(['read', 'write'], 'deny')({ workspaceId, machineId, access: 'write' })).rejects.toMatchObject({ code: 'access_denied' });
    await expect(bind(['read'])({ workspaceId, machineId: 'offline', access: 'read' })).resolves.toBeUndefined();
    expect(post).not.toHaveBeenCalled();

    const port = await bind(['read', 'write'])({ workspaceId, machineId, access: 'write' });
    expect(await port?.readFiles(['work.json', 'absent.html'])).toEqual([Buffer.from('guest work'), undefined]);
    expect(await port?.listDirectory('.')).toEqual([{ name: 'work.json', kind: 'file' }]);
    await expect(port?.readFiles(['outside/work.json'])).rejects.toMatchObject({ code: 'access_denied' });
    await expect(port?.replaceFile?.({ path: 'outside/work.json', expectedHash: null, bytes: Buffer.from('unsafe') }))
        .resolves.toMatchObject({ success: false, errorCode: 'access_denied' });
    const expectedHash = createHash('sha256').update('guest work').digest('hex');
    await expect(port?.replaceFile?.({ path: 'work.json', expectedHash, bytes: Buffer.from('updated') }))
        .resolves.toMatchObject({ success: true });
    expect(await readFile(join(alternate, 'work.json'), 'utf8')).toBe('other work');
    expect(await readFile(join(custodian, 'work.json'), 'utf8')).toBe('private work');
    const transfer = await port!.openReadTransfer!({ paths: ['work.json'] });
    expect(await transfers.read(checkoutContext, { id: transfer.id, path: 'work.json', offset: 0, length: 3 }))
        .toEqual({ bytes: Buffer.from('upd'), sizeBytes: 7 });
    expect(await transfers.read(checkoutContext, { id: transfer.id, path: 'work.json', offset: 3, length: 4 }))
        .toEqual({ bytes: Buffer.from('ated'), sizeBytes: 7 });
    await transfers.close(checkoutContext, transfer);
    expect(post).toHaveBeenCalledTimes(1);
    const later = await bind(['read'])({ workspaceId: 'alternate', machineId, access: 'read' });
    expect(await later?.readFiles(['work.json'])).toEqual([Buffer.from('other work')]);
    await expect(bind(['read'])({ workspaceId: 'custodian-only', machineId, access: 'read' })).resolves.toBeUndefined();
});

it('refuses another Account’s checkout through the requester’s own row read without opening it', async () => {
    const { machineId, custodian, post, bind, opened } = await guestCheckoutFixture();

    await expect(bind(['read', 'write'])({ workspaceId: 'owner-checkout', machineId, access: 'write' })).resolves.toBeUndefined();
    expect(post).toHaveBeenCalledTimes(1);
    expect(opened).toEqual([]);
    expect(await readFile(join(custodian, 'work.json'), 'utf8')).toBe('private work');
});

it('waits for the Role’s answer only before opening a writable checkout', async () => {
    const { machineId, workspaceId, bind, opened } = await guestCheckoutFixture();
    let answer!: () => void;
    const authorize = vi.fn(() => new Promise<void>(resolve => { answer = resolve; }));
    const admit = bind(['read', 'write'], 'ask', authorize);
    expect(await admit({ workspaceId, machineId, access: 'read' })).not.toHaveProperty('replaceFile');
    expect(authorize).not.toHaveBeenCalled();
    await expect(admit({ workspaceId: 'missing', machineId, access: 'write' })).resolves.toBeUndefined();
    expect(authorize).not.toHaveBeenCalled();

    const pending = admit({ workspaceId, machineId, access: 'write' });
    await vi.waitFor(() => expect(authorize).toHaveBeenCalledOnce());
    expect(opened).toHaveLength(1);
    answer();
    expect(await pending).toHaveProperty('replaceFile');
    await expect(bind(['read', 'write'], 'ask')({ workspaceId, machineId, access: 'write' }))
        .rejects.toMatchObject({ code: 'access_denied' });
});

it('waits for the Role’s answer for a Session Project checkout without reading Account rows', async () => {
    const { machineId, workspaceId, checkout, bind, opened, post } = await guestCheckoutFixture();
    let answer!: () => void;
    const authorize = vi.fn(() => new Promise<void>(resolve => { answer = resolve; }));
    const admit = bind(['read', 'write'], 'ask', authorize, async () => ({
        id: workspaceId, serverId: 'home', projectKey: workspaceId, machineId, rootPath: checkout, createdAtMs: 1,
    }));

    const pending = admit({ workspaceId, machineId, access: 'write' });
    await vi.waitFor(() => expect(authorize).toHaveBeenCalledOnce());
    expect(opened).toEqual([]);
    expect(post).not.toHaveBeenCalled();
    answer();
    expect(await pending).toHaveProperty('replaceFile');
});
