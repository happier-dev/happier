import { describe, expect, it } from 'vitest';
import { repositoryWorkflowTriggerSet, workflowTriggerQueryKey, workflowTriggerRequestForQueryKey } from './workflowTriggerQuery';

describe('trigger query identity', () => {
    it('keeps an exact Automation separate from the Account roster and private review queries', () => {
        const input = { automationId: 'selected-check' };
        const key = workflowTriggerQueryKey(input);
        expect(workflowTriggerRequestForQueryKey(key)).toEqual(input);
        expect(key).not.toBe(workflowTriggerQueryKey({ automationId: 'other-check' }));
        expect(key).not.toBe(workflowTriggerQueryKey({ scope: 'account_all' }));
        expect(key).not.toBe(workflowTriggerQueryKey({ ...input, review: true }));
    });

    it('retains selected Action phase and paging without a resource identity', () => {
        const request = { actionId: 'session.archive', phase: 'after' as const, limit: 1 };
        const query = workflowTriggerQueryKey(request);
        expect(query).toMatch(/^selected:/);
        expect(workflowTriggerRequestForQueryKey(query)).toEqual(request);
        expect(workflowTriggerQueryKey({ ...request, phase: 'before' })).not.toBe(query);
    });
    it('keeps the selected Environment address when Settings reopens the enrollment read', () => {
        const request = { deploymentPreviewEnrollment: { serverId: 'home', environmentId: 'preview-env' } };
        const key = workflowTriggerQueryKey(request);
        expect(workflowTriggerRequestForQueryKey(key)).toEqual(request);
        expect(workflowTriggerQueryKey({ deploymentPreviewEnrollment: { ...request.deploymentPreviewEnrollment, environmentId: 'other-env' } }))
            .not.toBe(key);
    });

    it('refreshes a lifetime Session query without turning it into a watched subject query', () => {
        const request = { lifetimeSession: { sessionId: 'lifetime-session' } };
        expect(workflowTriggerQueryKey(request)).toBe('session:lifetime-session');
        expect(workflowTriggerRequestForQueryKey('session:lifetime-session')).toEqual(request);
        expect(workflowTriggerQueryKey({ subject: { kind: 'session', serverId: 'home', sessionId: 'lifetime-session' } }))
            .not.toBe(workflowTriggerQueryKey(request));
    });

    it('finds the schedules of the open checkout among the same file on other computers, by its opened target', () => {
        const file = 'repo:.happier/workflows/nightly.yaml';
        const set = (automationId: string, machineId: string, workspaceRefId: string, ref = file) => ({ automationId, scopeSessionId: null, health: 'available' as const,
            target: { kind: 'workflow' as const, ref }, project: { machineId, workspaceRefId, directory: '/repository' } });
        const sets = [set('laptop', 'laptop', 'main'), set('branch', 'desktop', 'branch'),
            set('another-file', 'desktop', 'main', 'repo:.happier/workflows/release.yaml'), set('desktop', 'desktop', 'main')];
        expect(repositoryWorkflowTriggerSet(sets, file, { machineId: 'desktop', workspaceRefId: 'main' })?.automationId).toBe('desktop');
        expect(repositoryWorkflowTriggerSet(sets, file, { machineId: 'desktop', workspaceRefId: 'elsewhere' })).toBeNull();
        expect(repositoryWorkflowTriggerSet([{ ...set('unreadable', 'desktop', 'main'), target: undefined }], file,
            { machineId: 'desktop', workspaceRefId: 'main' })).toBeNull();
    });

    it('keeps the schedule an editor shows when its computer or file goes away', () => {
        const file = 'repo:.happier/workflows/nightly.yaml';
        const gone = (automationId: string) => ({ automationId, scopeSessionId: null, health: 'source_unavailable' as const });
        const checkout = { machineId: 'desktop', workspaceRefId: 'main' };
        expect(repositoryWorkflowTriggerSet([gone('other'), gone('shown')], file, checkout, 'shown')?.automationId).toBe('shown');
        expect(repositoryWorkflowTriggerSet([gone('other')], file, checkout)).toBeNull();
    });
});
