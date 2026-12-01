import { afterEach, expect, it, vi } from 'vitest';
import { getStorage } from '@/sync/domains/state/storage';
import { createSessionFixture, createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createUiActionExecutionOriginContextPreparer } from './prepareActionExecutionOriginContext';

const initialState = getStorage().getState();
afterEach(() => getStorage().setState(initialState, true));

it('retains only the exact Home Project context from admitted Session rows', async () => {
    getStorage().setState({ sessionListRowsByServerId: {
        'home-a': { same: createSessionListRenderableSessionFixture({ id: 'same', projectKey: 'project-a' }) },
        'home-b': { same: createSessionListRenderableSessionFixture({ id: 'same', projectKey: 'project-b' }) },
    } });
    const prepare = createUiActionExecutionOriginContextPreparer({ serverId: 'home-b', serverIdentityId: 'identity-b' });
    expect(await prepare({ targetSessionId: 'same' })).toMatchObject({ automationSubjects: [
        { role: 'context', subject: { kind: 'project', serverId: 'identity-b', projectKey: 'project-b' } },
        { role: 'context', subject: { kind: 'machine', serverId: 'identity-b', machineId: 'machine-1' } },
    ] });
    expect(await prepare({ targetSessionId: 'missing' })).not.toHaveProperty('automationSubjects');
    expect(await prepare({ targetSessionId: null })).not.toHaveProperty('automationSubjects');
});

it('includes only an available approval profile subject for the exact target Session', async () => {
    const profileId = 'profile-shared-1';
    const session = createSessionFixture({
        id: 'sess-profile',
        serverId: 'home-b',
        projectKey: 'project-b',
        metadata: { path: '/repo', host: 'host', machineId: 'machine-1', approvalProfileId: profileId },
    });
    getStorage().setState({ sessions: { 'sess-profile': session } });
    const readArtifactContents = vi.fn(async (ids: readonly string[]) => {
        if (ids[0] === profileId) {
            return [{
                status: 'fulfilled' as const,
                value: {
                    id: profileId,
                    artifactId: profileId,
                    header: { v: 1, kind: 'approval-profile.v1', name: 'Shared checks', title: 'Shared checks' },
                    headerVersion: 1,
                    body: JSON.stringify({ kind: 'approval-profile.v1', profile: { name: 'Shared checks' } }),
                    bodyVersion: 1,
                    revision: { headerVersion: 1, bodyVersion: 1 },
                    access: 'owner' as const,
                    seq: 1,
                    createdAt: 1,
                    updatedAt: 1,
                    isDecrypted: true,
                },
            }];
        }
        return [{ status: 'fulfilled' as const, value: null }];
    });
    const account = {
        serverId: 'home-b',
        serverIdentityId: 'identity-b',
        assertCurrent: vi.fn(),
        readArtifactContents,
    };
    const prepare = createUiActionExecutionOriginContextPreparer(account as never);
    expect(await prepare({ targetSessionId: 'sess-profile' })).toMatchObject({
        automationSubjects: [
            { role: 'context', subject: { kind: 'project', serverId: 'identity-b', projectKey: 'project-b' } },
            { role: 'context', subject: { kind: 'machine', serverId: 'identity-b', machineId: 'machine-1' } },
            { role: 'context', subject: { kind: 'approvalProfile', serverId: 'identity-b', profileId } },
        ],
    });

    // Unavailable/unreadable approval profile must be omitted rather than matched unverified.
    getStorage().setState({
        sessions: {
            'sess-missing-profile': createSessionFixture({
                id: 'sess-missing-profile',
                serverId: 'home-b',
                metadata: { path: '/repo', host: 'host', machineId: 'machine-1', approvalProfileId: 'revoked-profile' },
            }),
        },
    });
    expect(await prepare({ targetSessionId: 'sess-missing-profile' })).toMatchObject({
        automationSubjects: [
            { role: 'context', subject: { kind: 'machine', serverId: 'identity-b', machineId: 'machine-1' } },
        ],
    });
});
