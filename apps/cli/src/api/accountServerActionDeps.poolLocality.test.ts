import { expect, it } from 'vitest';
import fastify from 'fastify';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { MachinePoolResolveInputV1Schema } from '@happier-dev/protocol/machines/pools/v1';
import { WorkspaceRefV1WriteSchema } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { createAccountServerActionDeps } from './accountServerActionDeps';

it('derives repository locality at the shared Pool Action transport without confusing repositories or Homes', async () => {
    const app = fastify();
    const restore = installAxiosFastifyAdapter({ app, origin: 'https://pool-locality.test' });
    const serverId = 'pool-locality-home';
    const poolId = '99d55938-f860-4af8-8023-01fecec86f35';
    const repository = { kind: 'github' as const, deployment: 'https://github.com', repository: 'Happier-Dev/Happier' };
    const refs = [
        { id: 'local', machineId: 'warm', repositoryIdentity: { ...repository, repository: 'happier-dev/happier' } },
        { id: 'duplicate', machineId: 'warm', repositoryIdentity: repository },
        { id: 'other-repo', machineId: 'cold', repositoryIdentity: { ...repository, repository: 'other/repository' } },
        { id: 'other-forge', machineId: 'other-forge', repositoryIdentity: { ...repository, deployment: 'https://github.example.com' } },
        { id: 'other-home', machineId: 'foreign', serverId: 'foreign-home', repositoryIdentity: repository },
    ].map(ref => WorkspaceRefV1WriteSchema.parse({ serverId, rootPath: `/repos/${ref.id}`, createdAtMs: 1, ...ref }));
    let rowReads = 0;
    const bodies: unknown[] = [];
    app.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 0 }));
    app.post('/v1/account/project-rows/list', async request => {
        expect(request.headers.authorization).toBe('Bearer locality-requester');
        rowReads += 1;
        return projectAccountRowsReadHttpResponse(refs.map(value => {
            const key = { kind: 'workspace-ref', serverId: value.serverId, id: value.id };
            return { key, revision: 1, content: { t: 'plain', v: { key, value } } };
        }), '/list', request.body).data;
    });
    app.post('/v1/machines/pools/resolve', async request => {
        expect(request.headers.authorization).toBe('Bearer locality-requester');
        bodies.push(MachinePoolResolveInputV1Schema.parse(request.body));
        return { kind: 'resolved', poolId, machineId: 'warm', priorityTier: 0 };
    });
    const executor = createActionExecutor(createAccountServerActionDeps({ token: 'locality-requester',
        serverId, serverHttpBaseUrl: 'https://pool-locality.test' }));
    const resolve = async (input: unknown) => {
        expect(await executor.execute('machines.pools.resolve', input, { surface: 'cli', serverId }))
            .toMatchObject({ ok: true, result: { kind: 'resolved', machineId: 'warm' } });
    };
    try {
        const start = { poolId, requestKey: 'repository-start', repository };
        await resolve(start);
        expect(bodies.at(-1)).toEqual({ ...start, localRepositoryMachineIds: ['warm'] });
        const missing = { ...start, requestKey: 'missing-repository', repository: { ...repository, repository: 'missing/repo' } };
        await resolve(missing);
        expect(bodies.at(-1)).toEqual({ ...missing, localRepositoryMachineIds: [] });
        const withoutRepository = { poolId, requestKey: 'no-repository' };
        await resolve(withoutRepository);
        expect(bodies.at(-1)).toEqual(withoutRepository);
        const replay = { ...start, localRepositoryMachineIds: ['already-admitted'] };
        await resolve(replay);
        expect(bodies.at(-1)).toEqual(replay);
        expect(rowReads).toBe(2); // Only repository selections lacking an admitted hint need rows.
    } finally {
        restore();
        await app.close();
    }
});
