import 'fake-indexeddb/auto';
import * as React from 'react';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';

import {
    RemoveSessionAccessGrantRequestV1Schema,
    SessionAccessCandidatesInspectRequestV1Schema,
    SessionAccessGrantsListRequestV1Schema,
    SessionAccessGrantsListResponseV1Schema,
    SetSessionAccessGrantRequestV1Schema,
    type SessionAccessGrantRowV1,
} from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import { projectLegacySessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { TaskAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/todos/taskResourceV1';

import { act, pressTestInstanceAsync, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainSessionWithDisplayRecordFixture } from '@/dev/testkit/fixtures/sessionDisplayFixtures';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { Modal } from '@/modal';
import { t } from '@/text';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

afterEach(async () => {
    standardCleanup();
    await homes.reset();
});

const accountId = 'sam';
const taskId = 'review-task';
const sessionId = 'review-session';
const nora = { kind: 'account', accountId: 'nora' } as const;
const eli = { kind: 'account', accountId: 'eli' } as const;
const mira = { kind: 'account', accountId: 'mira' } as const;
const kim = { kind: 'account', accountId: 'kim' } as const;
const ren = { kind: 'account', accountId: 'ren' } as const;
const team = { kind: 'team', teamId: 'design' } as const;
const otherTeam = { kind: 'team', teamId: 'other-team' } as const;
const transitions = { accessLevels: ['view', 'edit', 'admin'], canChangePermissionDelegation: false, canRemove: true } as const;

function directView(subject: Extract<SessionAccessGrantRowV1['grant']['subject'], { kind: 'account' }>, name: string): SessionAccessGrantRowV1 {
    return {
        grant: { subject, accessLevel: 'view', canApprovePermissions: false },
        principal: { ...subject, name, firstName: name, lastName: null, username: subject.accountId, avatarUrl: null },
        allowedTransitions: { ...transitions, accessLevels: [...transitions.accessLevels] },
    };
}

it('rereads the audience after reopening, Stop and a partially refused Share Again', async () => {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const serverUrl = 'https://task-audience.test';
    const serverId = await homes.addHome({ name: 'Task Home', serverUrl, accountId, currentAccount: true });
    const features = createRootLayoutFeaturesResponse({ features: { sharing: { sessionMinimumView: { enabled: true } } } });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId });
    if (!credentials) throw new Error('Expected the Session owner’s Home credentials');
    await restoreConnectionToActiveServer(credentials);
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the signed-in Session owner lifetime');
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const taskRef = { scope: lifetime.scope, ownerAccountId: nora.accountId, taskId };
    let taskPeople = [eli, mira, ren];
    homes.answer(serverId, 'GET /v1/tasks/nora/review-task/grants', {
        select() {
            return { body: TaskAccessGrantsListResponseV1Schema.parse({
                ownerAccountId: nora.accountId, taskId, ownerDisplayName: 'Nora', access: 'edit',
                grants: [
                    ...taskPeople.map(principal => ({ principal, display: { name: principal.accountId }, accessLevel: 'view',
                        createdByAccountId: nora.accountId, createdAt: 1 })),
                    ...[team, otherTeam].map(principal => ({ principal, display: { name: principal.teamId }, accessLevel: 'view',
                        createdByAccountId: nora.accountId, createdAt: 2 })),
                ],
            }) };
        },
    });
    homes.answer(serverId, `GET /v2/sessions/${sessionId}/data-key/envelopes`, { body: { status: 'not_required' } });
    const session = { body: { session: createPlainSessionWithDisplayRecordFixture({ id: sessionId, active: true }) } };
    homes.answer(serverId, `/v2/sessions/${sessionId}`, session);
    homes.answer(serverId, `/v2/sessions/${sessionId}?accessProjectionVersion=1`, session);

    let grants: SessionAccessGrantRowV1[] = [];
    let loseRemoveResponse = false;
    homes.answer(serverId, 'POST /v2/sessions/access-grants/list', {
        select(input) {
            expect(SessionAccessGrantsListRequestV1Schema.parse(input).sessionId).toBe(sessionId);
            return { body: SessionAccessGrantsListResponseV1Schema.parse({
                visibility: 'complete',
                owner: { kind: 'account', accountId, firstName: 'Sam', lastName: null, username: accountId, avatarUrl: null },
                effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
                    capabilities: projectLegacySessionAccessCapabilitiesV1({ level: 'owner' }) },
                primaryTeamId: null,
                grants,
            }) };
        },
    });
    let unreadableCandidate = false;
    const inspect = {
        select(input: unknown) {
            const request = SessionAccessCandidatesInspectRequestV1Schema.parse(input);
            expect(request).toMatchObject({ sessionId, includeRecipientReadAccess: true });
            return { body: { v: 1, context: null, candidates: request.subjects.map(subject => {
                if (subject.kind !== 'account' || (unreadableCandidate && subject.accountId === eli.accountId)) return { subject, reason: null };
                if (subject.accountId === eli.accountId && grants.some(({ grant }) => grant.subject.kind === 'team'
                    && grant.subject.teamId === otherTeam.teamId)) return { subject, reason: null, canReadSessionAfterTeamSignIn: true };
                return { subject, reason: null, canReadSession: grants.some(({ grant }) => grant.subject.kind === 'account'
                    && grant.subject.accountId === subject.accountId) };
            }) } };
        },
    };
    homes.answer(serverId, 'POST /v2/sessions/access-candidates/inspect', inspect);
    homes.answer(serverId, 'POST /v2/sessions/access-candidates/inspect?includeTeamSignIn=1', inspect);
    homes.answer(serverId, 'POST /v2/sessions/access-grants/remove', {
        select(input) {
            const removal = RemoveSessionAccessGrantRequestV1Schema.parse(input);
            expect(removal).toMatchObject({ sessionId, onlyUnapprovedView: true });
            const { subject } = removal;
            const prior = grants.length;
            grants = grants.filter(({ grant }) => {
                const same = subject.kind === 'account' && grant.subject.kind === 'account' && grant.subject.accountId === subject.accountId
                    || subject.kind === 'team' && grant.subject.kind === 'team' && grant.subject.teamId === subject.teamId;
                return !same || grant.accessLevel !== 'view' || grant.canApprovePermissions;
            });
            if (loseRemoveResponse) return { dispatchThenFail: true };
            return { body: { changed: prior !== grants.length, subject } };
        },
    });

    const renEdit = { ...directView(ren, 'Ren'), grant: { subject: ren, accessLevel: 'edit' as const, canApprovePermissions: true } };
    homes.answer(serverId, 'POST /v2/sessions/access-grants/set', {
        select(input) {
            const { subject, accessLevel, canApprovePermissions, atLeastView } = SetSessionAccessGrantRequestV1Schema.parse(input);
            expect({ accessLevel, canApprovePermissions }).toEqual({ accessLevel: 'view', canApprovePermissions: false });
            if (subject.kind === 'team') return { status: 403, body: { error: 'session_access_subject_ineligible' } };
            if (subject.kind !== 'account') throw new Error('Unexpected group');
            if (subject.accountId === ren.accountId) grants.push(renEdit);
            if (atLeastView && subject.accountId === eli.accountId) return { body: { changed: false, alreadyHadAccess: true, subject } };
            if (atLeastView && subject.accountId === ren.accountId) return { body: { changed: false, grant: renEdit.grant } };
            const row = directView(subject, 'Nora');
            grants = [...grants.filter(({ grant }) => grant.subject.kind !== 'account' || grant.subject.accountId !== subject.accountId), row];
            return { body: { changed: true, grant: row.grant } };
        },
    });

    const { useTaskSessionAudience } = await import('./useTaskSessionAudience');
    const mount = () => renderHook(() => useTaskSessionAudience({ taskRef, sessionId, availability: 'available', lifetime }));
    const removes = () => homes.requests.filter(({ method, path }) => method === 'POST' && path === '/v2/sessions/access-grants/remove');
    const first = await mount();
    expect(first.getCurrent().failed).toBe(false);
    await vi.waitFor(() => {
        const requested = homes.requests.map(({ method, path }) => [method, path]);
        expect(first.getCurrent().audience?.recipients, JSON.stringify(requested)).toEqual([]);
    });
    expect(removes()).toEqual([]);
    await first.unmount();

    const kimView = directView(kim, 'Kim');
    grants = [directView(nora, 'Nora'), directView(mira, 'Mira'), ...[team, otherTeam].map(subject => ({
        grant: { subject, accessLevel: subject === team ? 'view' as const : 'edit' as const,
            canApprovePermissions: false, requiredByTeamPolicy: false },
        principal: { ...subject, name: subject.teamId },
        allowedTransitions: { ...transitions, accessLevels: [...transitions.accessLevels] },
    }))];
    const reopened = await mount();
    const recipients = () => reopened.getCurrent().audience?.recipients.map(({ principal }) => principal);
    const leftOut = () => reopened.getCurrent().audience?.leftOut;
    const losesView = () => (reopened.getCurrent().audience?.losesView ?? []).map(({ principal }) => principal);
    const stop = () => reopened.getCurrent().stopSharing(losesView());
    await vi.waitFor(() => {
        expect(recipients()).toEqual(expect.arrayContaining([nora, eli, mira, team]));
        expect(reopened.getCurrent().audience?.sharedWithOthers).toBe(false);
    });
    // Everybody with a plain View of their own, also by hand; not who gets in another way, or may do more.
    expect(losesView()).toHaveLength(3);
    expect(losesView()).toEqual(expect.arrayContaining([nora, mira, team]));
    // Exactly whom the question named loses it: Mira, who left the Task since, and not Kim, who got it since.
    taskPeople = [eli, ren];
    grants.push(kimView);
    await act(async () => { await expect(stop()).resolves.toMatchObject({ kind: 'stopped' }); });
    await vi.waitFor(() => {
        expect(recipients()).not.toContainEqual(nora);
        expect(recipients()).toContainEqual(eli);
        expect(recipients()).not.toContainEqual(team);
        expect(recipients()).not.toContainEqual(mira);
        expect(reopened.getCurrent().audience?.sharedWithOthers).toBe(true);
        expect(leftOut()).toContainEqual(expect.objectContaining({ principal: team, reason: 'not_shared' }));
        expect(leftOut()).toContainEqual(expect.objectContaining({ principal: nora, reason: 'not_shared' }));
        expect(leftOut()).not.toContainEqual(expect.objectContaining({ principal: eli, reason: 'not_shared' }));
    });
    expect(removes()).toHaveLength(3);
    expect(removes().map(({ input }) => input)).toEqual(expect.arrayContaining([
        { sessionId, subject: nora, onlyUnapprovedView: true },
        { sessionId, subject: mira, onlyUnapprovedView: true },
        { sessionId, subject: team, onlyUnapprovedView: true },
    ]));
    expect(grants.map(({ grant }) => grant.subject)).toEqual([otherTeam, kim]);
    expect(grants).toContainEqual(kimView);
    await act(async () => {
        await expect(reopened.getCurrent().shareAgain()).resolves.toEqual({ kind: 'notShared', reason: 'session_access_subject_ineligible' });
    });
    expect(grants).toContainEqual(renEdit);
    expect(grants.some(({ grant }) => grant.subject.kind === 'account' && grant.subject.accountId === eli.accountId)).toBe(false);
    expect(grants).toContainEqual(directView(nora, 'Nora'));
    expect(homes.requests.filter(({ method, path }) => method === 'POST' && path === '/v2/sessions/access-grants/set')
        .map(({ input }) => SetSessionAccessGrantRequestV1Schema.parse(input).subject)).toEqual([nora, eli, ren, team]);

    await act(async () => publishHomeAccountChange(serverId, [sessionId]));
    await vi.waitFor(() => {
        expect(recipients()).toContainEqual(nora);
        expect(leftOut()).not.toContainEqual(expect.objectContaining({ principal: nora, reason: 'not_shared' }));
    });

    loseRemoveResponse = true;
    await act(async () => { await expect(stop()).resolves.toMatchObject({ kind: 'notStopped' }); });
    await vi.waitFor(() => {
        expect(recipients()).not.toContainEqual(nora);
        expect(recipients()).toContainEqual(eli);
        expect(leftOut()).toContainEqual(expect.objectContaining({ principal: nora, reason: 'not_shared' }));
    });
    unreadableCandidate = true;
    await act(async () => publishHomeAccountChange(serverId, [sessionId]));
    await vi.waitFor(() => expect(reopened.getCurrent()).toMatchObject({ audience: null, failed: true }));
    await reopened.unmount();

    // After they stopped working on it, or lost their computer, only the Session's own sharing decides.
    unreadableCandidate = false;
    loseRemoveResponse = false;
    grants = [directView(nora, 'Nora')];
    const { FormerTaskSession } = await import('./FormerTaskSession');
    const page = () => <FormerTaskSession taskRef={taskRef} sessionId={sessionId} availability="available" lifetime={lifetime} onSharing={() => {}} />;
    const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
    onTestFinished(() => confirm.mockRestore());
    const former = await renderScreen(page());
    const said = () => former.getTextContent();
    await vi.waitFor(() => expect(said()).toContain(t('sessionWork.cameBack.person.stillShared')));
    unreadableCandidate = true;
    await act(async () => publishHomeAccountChange(serverId, [sessionId]));
    await vi.waitFor(() => expect(former.findByTestId('task-person:sharing')).not.toBeNull());
    expect(said()).not.toContain(t('sessionWork.cameBack.person.stillShared'));
    unreadableCandidate = false;
    await act(async () => publishHomeAccountChange(serverId, [sessionId]));
    await vi.waitFor(() => expect(former.findByTestId('task-person:stop-sharing')).not.toBeNull());
    await pressTestInstanceAsync(former.findHostByTestId('task-person:stop-sharing'));
    await vi.waitFor(() => expect(former.findByTestId('task-person:still-shared')).toBeNull());
    expect(confirm.mock.calls.map(([, , options]) => options?.people?.[0]?.people.map(({ name }) => name))).toEqual([['Nora']]);
    expect(grants).toEqual([]);
});
