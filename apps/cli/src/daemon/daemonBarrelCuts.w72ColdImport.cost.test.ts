import { afterEach, describe, expect, it, vi } from 'vitest';

describe('W72 clean daemon leaf-import cold-start & runtime cost contracts', () => {
    afterEach(() => {
        vi.doUnmock('@happier-dev/protocol/actions/actionSpecs');
        vi.doUnmock('../controlHttp');
        vi.resetModules();
    }, 60_000);

    it('loads projectAccountRows, projectServiceMoveChildren, projectServiceRelocationRoute, and signedRootActionClient without monolithic @happier-dev/protocol/actions/actionSpecs', async () => {
        vi.resetModules();
        vi.doMock('@happier-dev/protocol/actions/actionSpecs', () => {
            throw new Error('daemon leaf modules must not eagerly import monolithic @happier-dev/protocol/actions/actionSpecs');
        });

        const [
            projectRows,
            moveChildren,
            relocationRoute,
            signedRootClient,
        ] = await Promise.all([
            import('@/workspaces/projectAccountRows'),
            import('@/daemon/local/services/actions/projectServiceMoveChildren'),
            import('@/daemon/local/services/actions/projectServiceRelocationRoute'),
            import('@/daemon/externalActions/signedRootActionClient'),
        ]);

        expect(typeof projectRows.readInstalledProjectAccountRowsSnapshot).toBe('function');
        expect(typeof moveChildren.prepareProjectServiceMoveChildren).toBe('function');
        expect(typeof moveChildren.projectServiceMoveOriginalAccountChildren).toBe('function');
        expect(typeof relocationRoute.createProjectServiceRelocationRoute).toBe('function');
        expect(typeof signedRootClient.requestDaemonSignedRootActionExecution).toBe('function');
    }, 90_000);

    it('executes requestDaemonSignedRootActionExecution via loadActionSpecAsync without importing monolithic @happier-dev/protocol/actions/actionSpecs', async () => {
        vi.resetModules();
        vi.doMock('@happier-dev/protocol/actions/actionSpecs', () => {
            throw new Error('signedRootActionClient must resolve action specs via actionSpecsAsync');
        });
        const daemonPost = vi.fn(async () => ({ ok: true, result: { ok: true } }));
        vi.doMock('@/daemon/controlHttp', () => ({ daemonPost }));

        const { requestDaemonSignedRootActionExecution } = await import('@/daemon/externalActions/signedRootActionClient');
        const result = await requestDaemonSignedRootActionExecution({
            actionId: 'projects.inspect',
            input: { workspace: { serverId: 'srv-1', refId: 'ws-1' } },
        });
        expect(result).toEqual({ ok: true, result: { ok: true } });
        expect(daemonPost).toHaveBeenCalledTimes(1);
    }, 90_000);
});
