import { expect, it, vi } from 'vitest';
import type { PluginWorktreeDatabaseMemberV1 } from '@happier-dev/plugin-sdk/database';
import type { CapturedDatabaseFindingV1 } from '@happier-dev/database-protocol';

import { getDaemonServiceDatabaseFindingPublisher, installDaemonMachineAdmissionTransport } from '@/daemon/machineAdmissionTransport';
import { createWorktreeDatabaseFindingPublisher } from './openWorktreeDatabaseFindingPublication';
import { bindServiceDatabaseFindingPublication } from './serviceDatabaseFindingPublication';

it('opens and reports on the Machine socket for the checkout’s authenticated Home', async () => {
    const homeId = 'home-identity';
    const workspace = { serverId: homeId, machineId: 'borrowed-machine' };
    const member: PluginWorktreeDatabaseMemberV1 = {
        kind: 'worktree', accountId: 'requester', installationId: 'installation', projectKey: 'project',
        workspace: { ...workspace, workspaceId: 'workspace', rootPath: '/project' },
        source: { kind: 'service', serviceId: 'service', variable: 'DATABASE_URL' },
    };
    const authorization = {
        token: 'signed-start',
        binding: { accountId: 'requester', accountEncryptionMode: 'plain' as const, requestId: 'start-1' },
    };
    const finding = { observation: { evidenceIdentity: 'finding-1' } } as CapturedDatabaseFindingV1;
    const service = new AbortController();
    const send = vi.fn<Parameters<typeof bindServiceDatabaseFindingPublication>[0]['send']>(async command =>
        command.kind === 'open' ? { kind: 'opened', id: 'report-1' } : { kind: 'reported' });
    const release = installDaemonMachineAdmissionTransport({
        serverId: 'local-profile',
        resolveServiceFindingHomeIdentity: () => homeId,
        transport: async () => { throw new Error('ordinary admission is not this report'); },
        openServiceDatabaseFinding: createWorktreeDatabaseFindingPublisher((request, serviceSignal) =>
            bindServiceDatabaseFindingPublication({
                request, serviceSignal, send, isConnected: () => true, subscribe: () => () => {},
            })),
    });
    try {
        expect(getDaemonServiceDatabaseFindingPublisher('another-home')).toBeUndefined();
        expect(getDaemonServiceDatabaseFindingPublisher('local-profile')).toBeUndefined();
        const open = getDaemonServiceDatabaseFindingPublisher(homeId)?.({
            workspace, authorization, sealedFindingStart: undefined,
        });
        expect(open).toBeDefined();
        const report = await open!(member, service.signal);
        expect(report).toBeDefined();
        await report!(finding, 'SELECT id FROM widgets');
        expect(send.mock.calls).toEqual([
            [{ kind: 'open', member, authorizationToken: 'signed-start', requestId: 'start-1' }],
            [{ kind: 'report', id: 'report-1', finding }],
        ]);
    } finally {
        service.abort();
        release();
    }
});
