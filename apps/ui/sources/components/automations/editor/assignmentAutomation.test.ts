import { describe, expect, it } from 'vitest';

import { projectAssignmentEvents, prepareAssignmentAutomationSeed } from './assignmentAutomation';

const service = { pluginId: 'example.tracker', localId: 'tracker' };
const eventRef = { pluginId: service.pluginId, localId: 'assignment' };
const connectedAccount = { service, accountId: 'bound-connection' };
const profile = {
    ref: connectedAccount,
    displayName: 'BoundViewer',
    providerIdentity: { accountId: 'tracker-viewer-id' },
};

describe('assignment Automation source setup', () => {
    it('offers any contributed assignment event without treating neighboring events as assignments', () => {
        const event = { event: { identity: eventRef, automation: { source: { assignment: {
            connectedAccountInputPath: 'account',
            assignee: { kind: 'filter', field: '/assignment/login', viewer: 'lowercaseDisplayName' } as const,
        } } } } };
        const opened = { event: { identity: { ...eventRef, localId: 'opened' }, automation: { source: {} } } };
        expect(projectAssignmentEvents([opened, event])).toEqual([event]);
    });

    it('seeds the editor with only the exact connected login and retains other filters', () => {
        const assignment = {
            connectedAccountInputPath: 'account',
            assignee: { kind: 'filter', field: '/assignment/login', viewer: 'lowercaseDisplayName' } as const,
        };
        const seed = {
            eventRef, connectedAccount, setupInput: { project: 'Tools' },
            initialFilter: { v: 1 as const, all: [{ field: '/project', op: 'eq' as const, value: 'Tools' }] },
        };
        expect(prepareAssignmentAutomationSeed(assignment, seed, {
            ...profile, ref: { ...connectedAccount, accountId: 'different-connection' },
        })).toEqual({ kind: 'viewerUnavailable' });
        expect(prepareAssignmentAutomationSeed(assignment, seed, profile)).toEqual({
            kind: 'ready',
            viewer: { id: 'tracker-viewer-id', name: 'BoundViewer' },
            seed: { ...seed, setupInput: { ...seed.setupInput, account: connectedAccount }, initialFilter: {
                v: 1, all: [
                    { field: '/project', op: 'eq', value: 'Tools' },
                    { field: '/assignment/login', op: 'eq', value: 'boundviewer' },
                ],
            } },
        });
    });

    it('sends an ID-based source the exact viewer ID in the existing editor setup input', () => {
        expect(prepareAssignmentAutomationSeed({
            connectedAccountInputPath: 'credentialRef',
            assignee: { kind: 'setupInput', path: 'assigneeId', viewer: 'providerAccountId' },
        }, { eventRef, connectedAccount, setupInput: { team: 'Tools', assigneeId: 'someone-else' } }, profile)).toEqual({
            kind: 'ready',
            viewer: { id: 'tracker-viewer-id', name: 'BoundViewer' },
            seed: { eventRef, connectedAccount,
                setupInput: { team: 'Tools', assigneeId: 'tracker-viewer-id', credentialRef: connectedAccount } },
        });
    });
});
