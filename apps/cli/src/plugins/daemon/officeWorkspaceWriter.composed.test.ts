import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it } from 'vitest';
import { revisionFromWorkspaceStat } from '@happier-dev/protocol/plugins/openableContent';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';

import { bindWorktreeCheckoutAdmission } from '@/plugins/runtime/invocation/services/worktreeCheckout';
import { openLocalWorktreeCheckout } from '@/rpc/handlers/fileSystem/worktreeCheckout';
import { OS_USER_FILESYSTEM_ACCESS_POLICY } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import * as officeEngine from '../../../../../packages/plugins/document-previews/src/office/engine';

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

it('opens and reopens the named Workspace edition and refuses to replace a newer edition', async ({ onTestFinished }) => {
    const directory = await mkdtemp(join(tmpdir(), 'office-workspace-writer-'));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    const stage = await mkdtemp(join(tmpdir(), 'office-workspace-stage-'));
    onTestFinished(() => rm(stage, { recursive: true, force: true }));
    const source = { kind: 'workspaceFile', workspaceId: 'workspace-1', machineId: 'machine-1', path: 'report.docx' } as const;
    const path = join(directory, source.path);
    const original = Buffer.from('opened edition');
    const saved = Buffer.from('saved edition');
    const competing = Buffer.from('competing edition');
    await writeFile(path, original);

    const serverId = 'srv_home';
    const signal = new AbortController().signal;
    const ownerRef = { id: source.workspaceId, machineId: source.machineId, serverId, rootPath: directory,
        createdAtMs: 1, projectKey: 'owner-project' };
    const contact = (accountId: string, workspaceRefs: readonly (typeof ownerRef)[]) => ({
        requesterAccount: { accountId }, surface: 'ui', signal,
        services: { fs: { getPluginDataDirectory: async () => stage }, logger: { warn() {} }, worktreeEnvironment: {
            admitCheckout: bindWorktreeCheckoutAdmission({
                machineId: source.machineId,
                seed: { approvalContext: { externalActionTarget: { kind: 'machine', machineId: source.machineId },
                    runtimeAccountId: accountId }, signal },
                binding: { kind: 'plugin_invocation_service_binding_v1', id: 'office', occurrenceId: 'live',
                    worktreeCheckoutAccess: { read: true, write: true } },
                async readAccount() {
                    return { serverId, homeServerId: serverId, serverHttpBaseUrl: 'https://home.test',
                        account: { carriedProject: { accountId, accountMode: 'e2ee',
                            rows: { workspaceRefs: [...workspaceRefs] }, async assertCurrent() {} } } };
                },
                openFilesystem: ({ rootPath, signal }) =>
                    openLocalWorktreeCheckout({ rootPath, signal, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY }),
            }),
        } },
    } as unknown as PluginInvocationContext); // The real checkout runs with the admitted test Account and temporary filesystem.
    const guest = contact('guest', [{ ...ownerRef, id: 'guest-workspace', projectKey: 'guest-project' }]);
    // The guest has a different admitted Workspace. Naming the owner's file must not read its bytes.
    await expect(officeEngine.admitWorkspaceOfficeDocument(guest, source, digest(original)))
        .rejects.toMatchObject({ code: 'office_checkout_unavailable' });
    const context = contact('owner', [ownerRef]);

    const admission = await officeEngine.admitWorkspaceOfficeDocument(context, source, digest(original));
    expect(admission.opened).toEqual({ bytes: original, head: { revision: revisionFromWorkspaceStat(original.length, digest(original)), sha256: digest(original) } });
    const result = await admission.write(saved, admission.opened.head);
    expect(result).toEqual({ ok: true, head: { revision: revisionFromWorkspaceStat(saved.length, digest(saved)), sha256: digest(saved) } });
    if (!result.ok) throw new Error(result.reason);

    await expect(officeEngine.admitWorkspaceOfficeDocument(context, source, digest(original)))
        .rejects.toMatchObject({ code: 'hash_mismatch' });
    const reopened = await officeEngine.admitWorkspaceOfficeDocument(context, source, result.head.sha256);
    expect(reopened.opened.bytes).toEqual(saved);

    await writeFile(path, competing);
    expect(await reopened.write(original, reopened.opened.head)).toEqual({ ok: false, reason: 'hash_mismatch', recovery: { id: expect.any(String) } });
    expect(await readFile(path)).toEqual(competing);
    const newest = await officeEngine.admitWorkspaceOfficeDocument(context, source, digest(competing));
    expect(newest.opened).toEqual({
        bytes: competing,
        head: { revision: revisionFromWorkspaceStat(competing.length, digest(competing)), sha256: digest(competing) },
    });
});
