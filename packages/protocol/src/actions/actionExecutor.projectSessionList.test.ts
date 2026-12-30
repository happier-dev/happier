import { describe, expect, it } from 'vitest';
import { SessionListActionInputV1Schema } from './actionSpecs.js';
import { createActionExecutor, type ActionExecutorDeps } from './actionExecutor.js';
import { searchActionDiscoveryDefinitionsForSurface } from './actionCatalog.js';
import { SESSION_LIST_ACTION_ID_V1 } from './actionIds.js';

const project = { serverId: 'home-a', projectKey: 'anchor' };
describe('session.list Project selection', () => {
    it('finds the existing list Action when an agent asks about peers', () => {
        const results = searchActionDiscoveryDefinitionsForSurface({ surface: 'agent',
            query: 'is somebody already working on this here?', limit: 1 });
        expect(results.map(result => result.id)).toEqual([SESSION_LIST_ACTION_ID_V1]);
    });
    it('uses the attested calling Session for current Project discovery', async () => {
        const executor = createActionExecutor({ sessionList: async args => args.project === 'current'
            ? { sessions: [], nextCursor: null, hasNext: false, project }
            : { sessions: [{ id: 'outside-project' }], nextCursor: null, hasNext: false } });
        const context = { surface: 'agent', serverId: 'home-a', defaultSessionId: 'caller',
            actionCaller: { kind: 'session', sessionId: 'caller', starterDepth: 0, turnDepth: 0 } } as const;
        expect(await executor.execute('session.list', { project: 'current' }, context))
            .toMatchObject({ ok: true, result: { project, sessions: [] } });
        expect(await executor.execute('session.list', { project: 'current' }, { ...context, actionCaller: undefined }))
            .toMatchObject({ ok: false, errorCode: 'session_list_project_caller_required' });
        expect(await executor.execute('session.list', { project: 'current' }, { ...context, sessionListAccess: 'current_session' }))
            .toMatchObject({ ok: false, errorCode: 'session_list_project_filter_unsupported' });
    });
    it('admits a qualified Project on the existing Action and rejects an unqualified identity', () => {
        expect(SessionListActionInputV1Schema.safeParse({ project }).success).toBe(true);
        expect(SessionListActionInputV1Schema.safeParse({ project: { projectKey: 'anchor' } }).success).toBe(false);
    });
    it('admits the canonical Home behind a saved local profile and still refuses another Home', async () => {
        // Session-list transport is the boundary; Action admission and projection remain real.
        const executor = createActionExecutor({ sessionList: async args => ({ sessions: [], nextCursor: null,
            hasNext: false, project: args.project }) });
        const context = { surface: 'ui' as const, authority: 'present_user' as const,
            serverId: 'local-profile', serverIdentityId: project.serverId };
        expect(await executor.execute('session.list', { project }, context))
            .toMatchObject({ ok: true, result: { project, sessions: [] } });
        expect(await executor.execute('session.list', { project: { ...project, serverId: 'foreign-home' } }, context))
            .toMatchObject({ ok: false, errorCode: 'server_scope_mismatch' });
    });
    it('refuses a host that ignored the selection and a different Home', async () => {
        const ignored = createActionExecutor({ sessionList: async () => ({ sessions: [], nextCursor: null, hasNext: false }) } as ActionExecutorDeps);
        expect(await ignored.execute('session.list', { project }, { surface: 'ui', authority: 'present_user', serverId: 'home-a' }))
            .toMatchObject({ ok: false, errorCode: 'session_list_project_filter_unsupported' });
        expect(await ignored.execute('session.list', { project }, { surface: 'ui', authority: 'present_user', serverId: 'home-b' }))
            .toMatchObject({ ok: false, errorCode: 'server_scope_mismatch' });
        const admitted = createActionExecutor({ sessionList: async args => ({ sessions: [], nextCursor: null, hasNext: false,
            project: args.project }) } as ActionExecutorDeps);
        expect(await admitted.execute('session.list', { project }, { surface: 'ui', authority: 'present_user', serverId: 'home-a' }))
            .toMatchObject({ ok: true, result: { project, sessions: [] } });
    });
});
