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
    const select = (access: ('read' | 'write')[]) => createPluginInvocationHostPolicyResolver()({ pluginId: 'test.worktree',
        qualifiedId: 'test.worktree/write', occurrenceId: 'occurrence' }, { surface: 'agent', hostAccessRequests: [{ required: true,
            request: { id: 'checkout', reason: 'Edit the work', capability: 'filesystem', scope: { access, locations: [{ root: 'workspace' }] } },
        }] }).serviceBinding;
    const bind = (access: ('read' | 'write')[], workspaceWrites?: 'deny') => bindWorktreeCheckoutAdmission({ machineId,
        seed: { signal, approvalContext: { surface: 'agent', authority: 'account_automation', workspaceWrites,
            externalActionTarget: target, externalActionExecutionAuthorization: authorization } },
        binding: select(access), readAccount: async () => ({ account: { authorization, effectActionId: actionId }, serverId,
            homeServerId: serverId, serverHttpBaseUrl: 'https://worktree.test' }),
        openFilesystem: async ({ rootPath, context }) => {
            opened.push(rootPath);
            expect(context.externalActionExecutionAuthorization).toBe(authorization);
            return openLocalWorktreeCheckout({ rootPath, signal, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
        },
    });

    return { root, machineId, workspaceId, checkout, alternate, custodian, post, bind, opened };
}

it('admits a guest Agent’s exact checkout once and enforces the declared access', async () => {
    const { machineId, workspaceId, alternate, custodian, post, bind } = await guestCheckoutFixture();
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
    expect(post).toHaveBeenCalledTimes(1);
    await expect(bind(['read'])({ workspaceId: 'custodian-only', machineId, access: 'read' })).resolves.toBeUndefined();
});

it('refuses another Account’s checkout through the requester’s own row read without opening it', async () => {
    const { machineId, custodian, post, bind, opened } = await guestCheckoutFixture();

    await expect(bind(['read', 'write'])({ workspaceId: 'owner-checkout', machineId, access: 'write' })).resolves.toBeUndefined();
    expect(post).toHaveBeenCalledTimes(1);
    expect(opened).toEqual([]);
    expect(await readFile(join(custodian, 'work.json'), 'utf8')).toBe('private work');
});
