import { describe, expect, it } from 'vitest';
import { DATABASE_TARGETS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';

import { projectAutomationSubjectPickerActionPage, resolveAutomationSubjectPickerListRead } from './automationSubjectPicker';

describe('automation subject picker read ownership', () => {
    it('normalizes an omitted Session continuation while preserving incomplete owner pages', () => {
        const project = (result: unknown) => projectAutomationSubjectPickerActionPage({
            kind: { kind: 'session' }, serverId: 'home-a', result,
        });
        expect(project({ sessions: [], hasNext: false })).toEqual({ items: [], nextCursor: null, coverage: 'complete' });
        expect(project({ sessions: [], hasNext: true })).toEqual({ items: [], nextCursor: null, coverage: 'partial' });
        expect(project({ sessions: [], nextCursor: 'next-session' })).toEqual({ items: [], nextCursor: 'next-session', coverage: 'partial' });
    });
    it('preserves the Environment identity owner’s portable Home instead of a routing alias', () => {
        const environment = createDeploymentEnvironmentHeaderV1({ serverId: 'portable-home' });
        for (const kind of ['environment', 'backup'] as const) {
            expect(projectAutomationSubjectPickerActionPage({ kind: { kind }, serverId: 'routing-alias',
                result: { ok: true, items: [{ ...environment, name: 'Private title' }], nextCursor: null },
            }).items[0]?.subject).toEqual({ kind, serverId: environment.serverId, environmentId: environment.id });
        }
    });
    it('selects saved health-check identities from the saved-source owner without synthesizing checks', () => {
        const subject = { kind: 'healthCheck' as const, serverId: 'home-a', sourceInstanceId: 'saved-source', checkId: 'check-a' };
        expect(projectAutomationSubjectPickerActionPage({ kind: { kind: 'healthCheck' }, serverId: 'home-a', result: {
            subjects: [{ subject, source: { automationId: 'automation-a', triggerId: '00000000-0000-4000-8000-000000000001' }, label: 'Saved check' }],
            nextCursor: 'next-source',
        } })).toEqual({ items: [{ subject, label: 'Saved check' }], nextCursor: 'next-source', coverage: 'partial' });
        expect(resolveAutomationSubjectPickerListRead({ kind: { kind: 'healthCheck' }, serverId: 'home-a', cursor: 'next-source', limit: 3 }))
            .toEqual({ kind: 'action', actionId: 'workflow.subjects.list', serverId: 'home-a',
                input: { kind: 'healthCheck', cursor: 'next-source', limit: 3 } });
    });
    it('keeps Environment coverage incomplete even when there is no continuation cursor', () => {
        const page = { ok: true, items: [], nextCursor: null, coverage: 'partial' };
        expect(projectAutomationSubjectPickerActionPage({ kind: { kind: 'environment' }, serverId: 'home-a', result: page }).coverage).toBe('partial');
        expect(projectAutomationSubjectPickerActionPage({ kind: { kind: 'backup' }, serverId: 'home-a',
            result: { ok: true, items: [], nextCursor: null } }).coverage).toBe('unknown');
    });
    it('preserves a Project key and incomplete incumbent coverage without substituting its App id', () => {
        expect(projectAutomationSubjectPickerActionPage({ kind: { kind: 'project' }, serverId: 'home-a', result: {
            items: [{ project: { serverId: 'home-a', projectKey: 'opaque-project-key' }, sourceId: 'different-app-id',
                label: 'Checkout', rootPath: '/repo' },
            { project: { serverId: 'home-a', projectKey: 'opaque-project-key' }, label: 'Second checkout', rootPath: '/other/repo' }],
            truncated: true, coverage: 'partial',
        } })).toEqual({ items: [{ label: 'Checkout', subject: { kind: 'project', serverId: 'home-a', projectKey: 'opaque-project-key' } }],
            nextCursor: null, coverage: 'partial' });
    });

    it('projects Machine resource identities without claiming completeness absent from the input owner', () => {
        expect(projectAutomationSubjectPickerActionPage({ kind: { kind: 'machine' }, serverId: 'home-b', result: {
            items: [{ machineId: 'machine-1', installationId: 'installation-other', label: 'Workbench', presence: 'offline' }],
        } })).toEqual({ items: [{ label: 'Workbench', subject: { kind: 'machine', serverId: 'home-b', machineId: 'machine-1' } }],
            nextCursor: null, coverage: 'unknown' });
    });
    it('asks the Machine Action for its existing UI input acquisition instead of the Voice disclosure projection', () => {
        expect(resolveAutomationSubjectPickerListRead({ kind: { kind: 'machine' }, serverId: 'home-a' }))
            .toEqual({ kind: 'action', actionId: 'machines.list', serverId: 'home-a', input: { serverId: 'home-a', refresh: true } });
    });
    it('offers a Project that only the person’s Sessions brought, not just the ones they added', () => {
        expect(resolveAutomationSubjectPickerListRead({ kind: { kind: 'project' }, serverId: 'home-a' }))
            .toEqual({ kind: 'action', actionId: 'projects.list', serverId: 'home-a', input: { serverId: 'home-a', includeUnlisted: true } });
    });
    it('preserves a Source owner’s partial page and qualifies every App identity with its Home', () => {
        expect(projectAutomationSubjectPickerActionPage({ kind: { kind: 'app' }, serverId: 'home-b', result: {
            ok: true, sources: [{ id: 'source-1', revision: 1, name: 'Store', owner: { kind: 'account', accountId: 'author' }, audience: [], createdByAccountId: 'author' }],
            coverage: { complete: false, nextCursor: 'continue-here' },
        } })).toEqual({ items: [{ label: 'Store', subject: { kind: 'app', serverId: 'home-b', projectSourceId: 'source-1' } }],
            nextCursor: 'continue-here', coverage: 'partial' });
    });

    it('uses the acknowledged profile identity and rejects another policy reply instead of an empty ready page', () => {
        expect(projectAutomationSubjectPickerActionPage({ kind: { kind: 'approvalProfile' }, serverId: 'home-a',
            result: { profiles: [{ id: 'reviewed', profile: { id: 'reviewed', name: 'Reviewed' },
                access: 'view', revision: { headerVersion: 1, bodyVersion: 1 } }] } })).toEqual({ items: [{ label: 'Reviewed',
                subject: { kind: 'approvalProfile', serverId: 'home-a', profileId: 'reviewed' } }], nextCursor: null, coverage: 'unknown' });
        expect(() => projectAutomationSubjectPickerActionPage({ kind: { kind: 'approvalProfile' }, serverId: 'home-a',
            result: { actionId: 'actions.policy.get', audience: 'ui', mode: 'allowed', actionEnabled: true, enabled: true } })).toThrow();
    });
    it('uses Environment pages for both Environment identities and backup streams, never backup attempts', () => {
        const environment = resolveAutomationSubjectPickerListRead({ kind: { kind: 'environment' }, serverId: 'home-a', cursor: 'next-page' });
        const backup = resolveAutomationSubjectPickerListRead({ kind: { kind: 'backup' }, serverId: 'home-a', cursor: 'next-page' });
        expect(environment).toEqual({ kind: 'action', actionId: 'deployments.environments.list', serverId: 'home-a',
            input: { serverId: 'home-a', cursor: 'next-page' } });
        expect(backup).toEqual(environment);
    });

    it('keeps plugin qualification and Home when resolving a contributed list owner', () => {
        const first = resolveAutomationSubjectPickerListRead({ kind: { kind: 'plugin', pluginId: 'example.one', subjectKindId: 'ticket' }, serverId: 'home-a' });
        const second = resolveAutomationSubjectPickerListRead({ kind: { kind: 'plugin', pluginId: 'example.two', subjectKindId: 'ticket' }, serverId: 'home-b' });
        expect(first).toEqual({ kind: 'plugin_contribution', serverId: 'home-a', pluginId: 'example.one', subjectKindId: 'ticket' });
        expect(second).toEqual({ kind: 'plugin_contribution', serverId: 'home-b', pluginId: 'example.two', subjectKindId: 'ticket' });
        const subjectKinds = [{ pluginId: 'example.one', definition: { id: 'ticket', label: 'Ticket',
            listAction: 'tickets.list', identitySchema: { type: 'object' as const, additionalProperties: false,
                required: ['ticketId'], properties: { ticketId: { type: 'string' as const } } } } }];
        expect(projectAutomationSubjectPickerActionPage({ kind: { kind: 'plugin', pluginId: 'example.one', subjectKindId: 'ticket' },
            serverId: 'home-a', subjectKinds, result: { items: [{ identity: { ticketId: 'same-id' }, label: 'Ticket' }], nextCursor: 'page-2' } }))
            .toEqual({ items: [{ label: 'Ticket', subject: { kind: 'plugin', serverId: 'home-a', pluginId: 'example.one',
                subjectKindId: 'ticket', identity: { ticketId: 'same-id' } } }], nextCursor: 'page-2', coverage: 'partial' });
        expect(() => projectAutomationSubjectPickerActionPage({ kind: { kind: 'plugin', pluginId: 'example.two', subjectKindId: 'ticket' },
            serverId: 'home-b', subjectKinds, result: { items: [{ identity: { ticketId: 'same-id' }, label: 'Ticket' }], nextCursor: null } }))
            .toThrow(expect.objectContaining({ code: 'subject_kind_unavailable' }));
        expect(() => projectAutomationSubjectPickerActionPage({ kind: { kind: 'plugin', pluginId: 'example.one', subjectKindId: 'ticket' },
            serverId: 'home-a', subjectKinds, result: { items: [{ identity: { otherId: 'same-id' }, label: 'Ticket' }], nextCursor: null } }))
            .toThrow(expect.objectContaining({ code: 'invalid_subject_identity' }));
    });

    it('keeps database scope at the database owner instead of fabricating a Home inventory', () => {
        expect(resolveAutomationSubjectPickerListRead({ kind: { kind: 'database' }, serverId: 'home-a' }))
            .toEqual({ kind: 'database_scope_required' });
        const scope = { kind: 'environment' as const,
            environment: { serverId: 'home-a', environmentId: 'environment-a', projectSourceId: 'source-a' } };
        expect(resolveAutomationSubjectPickerListRead({ kind: { kind: 'database' }, serverId: 'home-a', databaseScope: scope }))
            .toEqual({ kind: 'database', actionId: DATABASE_TARGETS_LIST_ACTION_ID_V1, input: { scope } });
    });

    it('offers only the Database subjects published by the scoped targets read', () => {
        const descriptor = createDatabaseDescriptorV1Fixture();
        const subject = { kind: 'database', serverId: 'home-a', target: {
            kind: 'environment', environmentId: 'environment-a', service: 'data',
        } } as const;
        expect(projectAutomationSubjectPickerActionPage({ kind: { kind: 'database' }, serverId: 'home-a', result: {
            targets: [
                { ...descriptor, label: 'Published Database', automationSubject: { ok: true, subject } },
                { ...descriptor, label: 'Unavailable identity', automationSubject: { ok: false, code: 'subject_kind_unavailable' } },
            ],
            completeness: { complete: true },
        } })).toEqual({ items: [{ subject, label: 'Published Database' }], nextCursor: null, coverage: 'partial' });
    });

    it('does not pass Home or paging keys into the profile owner’s strict profiles request', () => {
        expect(resolveAutomationSubjectPickerListRead({ kind: { kind: 'approvalProfile' }, serverId: 'home-a', cursor: 'irrelevant' }))
            .toEqual({ kind: 'action', actionId: 'actions.policy.get', serverId: 'home-a', input: { profiles: true } });
    });
});
