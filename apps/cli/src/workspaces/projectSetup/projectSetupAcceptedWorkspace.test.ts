import { mkdir, symlink } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { withTempDir } from '@/testkit/fs/tempDir';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { configuration } from '@/configuration';
import { readProjectAccountRows, withdrawActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { readAcceptedWorkspaceRequesterRefusal, resolveProjectSetupAcceptedWorkspace } from './projectSetupAcceptedWorkspace';
import { createUnassociatedProjectAgentNativeLaunch, preflightProjectAgentLaunch } from './projectAgentLaunch';
import { createPlainProjectAccountRefRow, mockProjectAccountRowsHttpBoundary } from '../projectAccountRows.testkit';

describe('preparation accepted workspace association', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        withdrawActiveProjectAccountRowsSnapshot();
    });
    const address = { serverId: 'home', workspaceId: 'accepted', machineId: 'teammate', rootPath: '/repo' };
    const workspace = { id: 'accepted', serverId: 'home', machineId: 'teammate', rootPath: '/repo', createdAtMs: 1, projectKey: 'stable-project' };
    const input = { address, credentials: { token: 'requester', encryption: null }, serverId: 'home', serverHttpBaseUrl: 'https://requester.example' };

    it('keeps ordinary roots usable on a predecessor Home without treating failed Project reads as empty', async () => {
        vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { mode: 'plain', updatedAt: 1 } });
        const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 404, data: { error: 'not_found' } });
        const launch = { ...input, address: { serverId: 'home', machineId: 'teammate', rootPath: '/ordinary-folder' },
            allowUnassociated: true as const };
        await expect(resolveProjectSetupAcceptedWorkspace(launch)).resolves.toBeNull();
        await expect(resolveProjectSetupAcceptedWorkspace(input)).rejects.toMatchObject({ code: 'project_account_rows_unsupported' });
        post.mockResolvedValue({ status: 403, data: { error: 'forbidden' } });
        await expect(resolveProjectSetupAcceptedWorkspace(launch)).rejects.toMatchObject({ code: 'forbidden', response: { status: 403 } });
        post.mockResolvedValue({ status: 500, data: { error: 'internal' } });
        await expect(resolveProjectSetupAcceptedWorkspace(launch)).rejects.toMatchObject({ code: 'internal', response: { status: 500 } });
        post.mockResolvedValue({ status: 400, data: { error: 'invalid-params' } });
        await expect(resolveProjectSetupAcceptedWorkspace(launch)).rejects.toMatchObject({ code: 'invalid-params', response: { status: 400 } });
    });

    it('refuses pending birth when an unsupported Home cannot establish Project placement', async () => {
        vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { mode: 'plain', updatedAt: 1 } });
        vi.spyOn(axios, 'post').mockResolvedValue({ status: 404, data: { error: 'not_found' } });
        const launch = { machineId: address.machineId, cwd: '/ordinary-folder', serverId: input.serverId,
            serverHttpBaseUrl: input.serverHttpBaseUrl, account: { credentials: input.credentials } };
        await expect(preflightProjectAgentLaunch(launch)).resolves.toEqual({ kind: 'notAssociated' });
        await expect(preflightProjectAgentLaunch({ ...launch, requireBirthPlacement: true }))
            .resolves.toMatchObject({ kind: 'refused', code: 'project_association_unavailable' });
    });

    it.each([400, 500, 503])('keeps undeclared HTTP %i body fields out of the Project failure cause', async status => {
        vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { mode: 'plain', updatedAt: 1 } });
        vi.spyOn(axios, 'post').mockResolvedValue({ status, data: { error: status === 503 ? 'private-code upstream text' : 'private-code', authorizationRefusal: 'private-phase' } });
        const error = await resolveProjectSetupAcceptedWorkspace(input).then(() => null, (error: unknown) => error);
        expect(error).toMatchObject({ code: 'project_account_rows_unavailable', response: { status } });
        expect(JSON.stringify(error)).not.toMatch(/private-code|private-phase/);
    });

    it('distinguishes an unassociated cold launch root from unavailable Account rows', async () => {
        vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { mode: 'plain', updatedAt: 1 } });
        const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200,
            data: { status: 'listed', coverage: 'complete', rows: [] } });
        const launch = { ...input, address: { serverId: 'home', machineId: 'teammate', rootPath: '/ordinary-folder' },
            allowUnassociated: true as const };
        await expect(resolveProjectSetupAcceptedWorkspace(launch)).resolves.toBeNull();
        const transportFailure = Object.assign(new Error('Home transport unavailable'), { code: 'ECONNREFUSED' });
        post.mockRejectedValue(transportFailure);
        await expect(resolveProjectSetupAcceptedWorkspace(launch)).rejects.toBe(transportFailure);
    });

    it('keeps an unassociated launch from entering a child Project on the admitted Machine', async () => {
        await withTempDir('foreground-project-child-', async folder => {
            const child = join(folder, 'accepted');
            const otherMachine = join(folder, 'other-machine');
            await Promise.all([mkdir(child), mkdir(otherMachine)]);
            mockProjectAccountRowsHttpBoundary([
                createPlainProjectAccountRefRow({ ...workspace, rootPath: child }),
                createPlainProjectAccountRefRow({ ...workspace, id: 'other', machineId: 'other', rootPath: otherMachine }),
            ]);
            const launch = { machineId: address.machineId, cwd: folder, serverId: input.serverId,
                serverHttpBaseUrl: input.serverHttpBaseUrl, account: { credentials: input.credentials } };
            const gitIdentity = { isCustodian: true, person: { name: 'Session person', email: 'person@example.test' } };
            await expect(preflightProjectAgentLaunch(launch)).resolves.toEqual({ kind: 'notAssociated' });
            const prepare = createUnassociatedProjectAgentNativeLaunch(launch, gitIdentity);
            const signal = new AbortController().signal;
            await expect(prepare(signal, folder)).resolves.toEqual({ gitIdentity });
            await expect(prepare(signal, otherMachine)).resolves.toEqual({ gitIdentity });
            await expect(prepare(signal, child)).rejects.toMatchObject({ code: 'project_finite_execution_unavailable' });
        });
    });

    it.skipIf(process.platform === 'win32')('accepts a Unix child folder with a literal backslash', async () => {
        await withTempDir('foreground-project-literal-', async folder => {
            const admitted = join(folder, 'admitted');
            const child = join(admitted, 'literal\\child');
            const outside = join(folder, 'outside');
            await Promise.all([mkdir(child, { recursive: true }), mkdir(outside)]);
            await symlink(relative(dirname(join(admitted, 'literal')), outside), join(admitted, 'literal'));
            const gitIdentity = { isCustodian: true, person: null };
            mockProjectAccountRowsHttpBoundary([]);
            const prepare = createUnassociatedProjectAgentNativeLaunch({
                machineId: address.machineId, cwd: admitted, serverId: input.serverId,
                serverHttpBaseUrl: input.serverHttpBaseUrl, account: { credentials: input.credentials },
            }, gitIdentity);
            const signal = new AbortController().signal;
            await expect(prepare(signal, join(admitted, 'literal'))).rejects.toMatchObject({ code: 'outside_root' });
            await expect(prepare(signal, child)).resolves.toEqual({ gitIdentity });
        });
    });

    it('opens the already-admitted ordinary directory during an outage and honors changed Home rows', async () => {
        const workspaceForLaunch = { ...workspace, rootPath: '/launch' };
        const post = mockProjectAccountRowsHttpBoundary([createPlainProjectAccountRefRow(workspaceForLaunch)]);
        const transport = post.getMockImplementation()!;
        const failure = Object.assign(new Error('Home transport unavailable'), { code: 'ECONNREFUSED' });
        post.mockRejectedValue(failure);
        let placement: import('@/workspaces/resolveSessionProjectKey').SessionBirthProjectPlacement | undefined = { projectKey: null };
        const launch = { ...input, address: { serverId: 'home', machineId: address.machineId, rootPath: '/launch' },
            allowUnassociated: true as const, readAdmittedProjectPlacement: () => placement };
        await expect(resolveProjectSetupAcceptedWorkspace(launch)).resolves.toBeNull();

        placement = { projectKey: 'stable-project', workspaceId: workspace.id };
        await expect(resolveProjectSetupAcceptedWorkspace(launch)).rejects.toBe(failure);
        placement = undefined;
        await expect(resolveProjectSetupAcceptedWorkspace(launch)).rejects.toBe(failure);

        placement = { projectKey: null };
        post.mockResolvedValue({ status: 403, data: { error: 'forbidden' } });
        await expect(resolveProjectSetupAcceptedWorkspace(launch)).rejects.toMatchObject({ code: 'forbidden' });
        post.mockImplementation(transport);
        await expect(resolveProjectSetupAcceptedWorkspace(launch)).resolves.toMatchObject({ workspace: workspaceForLaunch });
    });

    it('preflights an ordinary directory from the accepted installed Account rows while Home is unavailable', async () => {
        const serverId = configuration.activeServerId;
        const post = mockProjectAccountRowsHttpBoundary([createPlainProjectAccountRefRow({ ...workspace, serverId })]);
        await readProjectAccountRows({ credentials: input.credentials, serverId, publication: 'installed' });
        post.mockRejectedValue(Object.assign(new Error('Home transport unavailable'), { code: 'ECONNREFUSED' }));
        const launch = { machineId: address.machineId, cwd: '/ordinary-folder', serverId,
            serverHttpBaseUrl: input.serverHttpBaseUrl, account: { credentials: input.credentials } };
        await expect(preflightProjectAgentLaunch(launch)).resolves.toEqual({ kind: 'notAssociated' });

        await expect(preflightProjectAgentLaunch({ ...launch, account: {
            credentials: { token: 'other-account', encryption: null },
        } })).resolves.toEqual({ kind: 'refused', code: 'ECONNREFUSED' });

        const controller = new AbortController();
        controller.abort();
        await expect(preflightProjectAgentLaunch({ ...launch, signal: controller.signal }))
            .resolves.toEqual({ kind: 'refused', code: 'cancelled' });
    });

    it('keeps cancellation authoritative when an unsupported cold-root read settles after abort', async () => {
        const controller = new AbortController();
        vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { mode: 'plain', updatedAt: 1 } });
        vi.spyOn(axios, 'post').mockImplementation(async () => {
            controller.abort();
            return { status: 404, data: { error: 'not_found' } };
        });
        await expect(resolveProjectSetupAcceptedWorkspace({ ...input,
            address: { serverId: 'home', machineId: 'teammate', rootPath: '/ordinary-folder' },
            allowUnassociated: true, signal: controller.signal })).rejects.toMatchObject({ code: 'cancelled' });
    });

    it('resolves an explicitly selected self Project without activating an ordinary cold root', async () => {
        const key = { kind: 'workspace-ref', serverId: 'home', id: 'ordinary-workspace' };
        mockProjectAccountRowsHttpBoundary([{
            key, revision: 1, content: { t: 'plain', v: { key, value: {
                id: key.id, serverId: 'home', machineId: 'teammate', rootPath: '/ordinary-folder', createdAtMs: 1,
            } } },
        }]);
        const launch = { ...input, address: { serverId: 'home', machineId: 'teammate', rootPath: '/ordinary-folder' },
            allowUnassociated: true as const };
        await expect(resolveProjectSetupAcceptedWorkspace(launch)).resolves.toBeNull();
        await expect(resolveProjectSetupAcceptedWorkspace({ ...input, address: { ...launch.address, workspaceId: key.id } }))
            .resolves.toMatchObject({ workspace: { id: key.id }, project: { serverId: 'home', projectId: key.id } });
        await expect(resolveProjectSetupAcceptedWorkspace({ ...launch, allowProjectless: true })).resolves.toMatchObject({
            workspace: { id: key.id, rootPath: '/ordinary-folder' }, project: null,
        });
    });

    it('uses the requester Home row and refuses a caller-swapped Machine or directory', async () => {
        const key = { kind: 'workspace-ref' as const, serverId: 'home', id: 'accepted' };
        const rows: unknown[] = [{ key, revision: 1, content: { t: 'plain', v: { key, value: workspace } } }];
        const post = mockProjectAccountRowsHttpBoundary(rows);
        vi.mocked(axios.get).mockImplementation(async (url, options) => {
            expect(url).toBe('https://requester.example/v1/account/encryption');
            expect(options?.headers?.Authorization).toBe('Bearer requester');
            return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        });
        const transport = post.getMockImplementation()!;
        post.mockImplementation(async (...args) => {
            const [url, body, options] = args;
            expect(url).toBe('https://requester.example/v1/account/project-rows/read');
            expect(body).toEqual({ key });
            expect(options?.headers?.Authorization).toBe('Bearer requester');
            return await transport(...args);
        });
        expect(await resolveProjectSetupAcceptedWorkspace(input)).toEqual({ workspace, project: { serverId: 'home', projectId: 'stable-project' } });
        await expect(resolveProjectSetupAcceptedWorkspace({ ...input, address: { ...address, machineId: 'custodian' } })).rejects.toMatchObject({ code: 'project_workspace_changed' });
        await expect(resolveProjectSetupAcceptedWorkspace({ ...input, address: { ...address, rootPath: '/elsewhere' } })).rejects.toMatchObject({ code: 'project_workspace_changed' });
        rows[0] = { key, revision: 2, content: null };
        await expect(resolveProjectSetupAcceptedWorkspace(input)).rejects.toMatchObject({ code: 'project_workspace_unavailable' });
    });

    it('accepts equivalent target-platform root spellings without changing the accepted checkout', async () => {
        const windowsWorkspace = { ...workspace, rootPath: 'C:\\Users\\alice\\repo' };
        const key = { kind: 'workspace-ref', serverId: 'home', id: 'accepted' };
        mockProjectAccountRowsHttpBoundary([
            { key, revision: 1, content: { t: 'plain', v: { key, value: windowsWorkspace } } },
        ]);

        await expect(resolveProjectSetupAcceptedWorkspace({
            ...input, address: { ...address, rootPath: 'c:/Users/alice/repo/' },
        })).resolves.toEqual({ workspace: windowsWorkspace, project: { serverId: 'home', projectId: 'stable-project' } });
    });

    it('carries Home\'s typed grant-scope refusal as the requester cause, never as an absent Workspace', async () => {
        vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { mode: 'plain', updatedAt: 1 } });
        const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 403,
            data: { error: 'credential_scope_denied', details: { reason: 'target_not_granted' } } });
        const refusal = async () => readAcceptedWorkspaceRequesterRefusal(
            await resolveProjectSetupAcceptedWorkspace(input).then(() => null, (error: unknown) => error));
        expect(await refusal()).toBe('credential_scope_denied');
        // An untyped Rows failure stays no Workspace for the caller.
        post.mockResolvedValue({ status: 500, data: { error: 'internal' } });
        expect(await refusal()).toBeNull();
    });
});
