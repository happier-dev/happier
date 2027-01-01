import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createElement, useEffect } from 'react';
import { renderScreen } from '@/dev/testkit';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { resolveSessionSpawnNewResultFailureMessage } from '@/sync/ops/actions/sessionSpawnFailurePresentation';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, answerDiscussionThreadForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { DiscussionInviteRequestV1Schema, DiscussionParticipantsListResponseV1Schema } from '@happier-dev/protocol/discussions/participants';
import { DiscussionAccessGrantMutationResponseV1Schema, DiscussionAccessGrantSetRequestV1Schema, DiscussionLeaveResponseV1Schema } from '@happier-dev/protocol/discussions/access';
import { DiscussionModelParticipantLaunchV1Schema } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import { DiscussionErrorResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import type { DiscussionCrewPickerMember } from './useDiscussionCrewPicker';
import { resolveSessionModelLabel } from '@/sync/domains/models/modelOptions';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
// Resolve the real Action and review graphs before per-case interaction deadlines.
const restoreActionExecutorLoader = await (await import('@/dev/testkit/harness/actionHomesHttpHarness')).installRealActionExecutorModuleLoader();
await import('@/components/approvals/ActionConfirmationReview');
afterAll(restoreActionExecutorLoader);
installDisconnectedServerSocketBoundary();
const { createDiscussionClient } = await import('@/sync/api/discussions/discussionActions');
const { createDiscussionRepository } = await import('@/sync/ops/discussions/discussionRepository');
const { useServerCredentialAccountScopeBindings } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { reconcileDiscussionParticipantRoster, useDiscussionParticipantManagement } = await import('./useDiscussionParticipantManagement');
const { carryDraftDiscussionAgents, useDraftDiscussionAgents, useInviteDraftDiscussionAgents } = await import('./draftDiscussionAgents');
const { useNewDiscussionCreate } = await import('./useNewDiscussionCreate');
const { getStorage } = await import('@/sync/domains/state/storage');
const { Modal } = await import('@/modal');
const initial = getStorage().getState();
beforeEach(async () => { await homes.reset(); });
afterEach(() => { getStorage().setState(initial, true); standardCleanup(); });

it('publishes an Account accessibility change when the participant and grant rows are otherwise unchanged', () => {
    const current = DiscussionParticipantsListResponseV1Schema.parse({ discussionId: 'discussion', ownerAccountId: 'alice',
        access: 'owner', grants: [{ principal: { kind: 'account', accountId: 'bob' }, accessLevel: 'edit',
            createdByAccountId: 'alice', createdAt: 1, display: { name: 'Retained Bob' } }], participants: [],
        accountActors: [{ v: 1, accountId: 'alice', accessibility: 'current', profile: null },
            { v: 1, accountId: 'bob', accessibility: 'current', profile: { name: 'Retained Bob', firstName: 'Retained',
                lastName: 'Bob', username: 'bob', avatarUrl: 'https://management.test/bob.png' } }],
    });
    const former = DiscussionParticipantsListResponseV1Schema.parse({ ...current, accountActors: current.accountActors?.map(actor =>
        actor.accountId === 'bob' ? { ...actor, accessibility: 'former' as const } : actor) });

    expect(reconcileDiscussionParticipantRoster(current, former).accountActors?.find(actor => actor.accountId === 'bob')?.accessibility)
        .toBe('former');
});

async function fixture(watch = true, crewQueue = false) {
    const serverId = await homes.addHome({ name: 'Review', serverUrl: 'https://management.test', accountId: 'alice', currentAccount: true });
    const features = createRootLayoutFeaturesResponse({ features: { sessions: { enabled: true, conversations: { enabled: true } } } });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    const scope = { serverId, accountId: 'alice' };
    const thread = answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    const client = createDiscussionClient({ scope, availability: 'available' });
    const created = await client.create({ creationLocalId: 'creation', messageLocalId: 'first', title: 'Review',
        content: { v: 1, parts: [{ t: 'text', text: 'Ready?' }] } });
    if (created.kind !== 'succeeded') throw new Error(JSON.stringify(created));
    const discussionId = created.value.discussion.id;
    const path = `/v1/discussions/${discussionId}`;
    let ownerAccountId = 'alice';
    let participants: ReturnType<typeof DiscussionParticipantsListResponseV1Schema.parse>['participants'] = [
        { participant: { kind: 'session', sessionId: 'independent-session' }, answerPolicy: 'when_addressed', createdAt: 1 },
    ];
    const roster = () => DiscussionParticipantsListResponseV1Schema.parse({ discussionId, ownerAccountId,
        access: ownerAccountId === 'alice' ? 'owner' : 'admin', grants: [{ principal: { kind: 'account', accountId: 'bob' },
            accessLevel: 'edit', createdByAccountId: 'alice', createdAt: 1, display: { name: 'Bob' } }],
        participants });
    homes.answer(serverId, `${path}/participants`, { select: () => ({ body: roster() }) });
    const repository = createDiscussionRepository({ scope, address: { serverId }, client });
    await repository.refreshDiscussion(discussionId);
    let enabled = true;
    const mount = async (initialDiscussionId = discussionId) => {
        await repository.refreshDiscussion(initialDiscussionId);
        return renderHook((selectedDiscussionId: string) => {
            const bindings = useServerCredentialAccountScopeBindings([serverId]);
            const accountLifetime = bindings.get(serverId) ?? null;
            const summary = repository.getSnapshot().threads[selectedDiscussionId]?.summary ?? null;
            const management = useDiscussionParticipantManagement({ accountLifetime, discussionId: selectedDiscussionId, repository, enabled, summary });
            const { watchRoster } = management;
            useEffect(() => enabled && watch ? watchRoster() : undefined, [enabled, watchRoster]);
            const queue = useInviteDraftDiscussionAgents(scope, crewQueue ? selectedDiscussionId : null, management,
                enabled && summary?.capabilities.manageAccess === true);
            return { ...(crewQueue ? queue.management : management), queue };
        }, { initialProps: initialDiscussionId });
    };
    const hook = await mount();
    if (watch) await vi.waitFor(() => expect(hook.getCurrent().roster?.discussionId).toBe(discussionId));
    const mutation = (changed = true) => {
        const { participants: _participants, ...grants } = roster();
        return DiscussionAccessGrantMutationResponseV1Schema.parse({ ...grants, changed });
    };
    return { serverId, path, scope, hook, mount, roster, mutation, thread, setOwner: (value: string) => { ownerAccountId = value; },
        setParticipants: (value: typeof participants) => { participants = value; }, setEnabled: (value: boolean) => { enabled = value; } };
}

function modelParticipant(serverId: string, participantSlotId = 'retained-slot', sessionId: string | null = null) {
    const launch = DiscussionModelParticipantLaunchV1Schema.parse({ executionTarget: { serverId, machineId: 'model-machine' },
        directory: { kind: 'path', path: '/workspace' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        configuration: { mode: { value: null, updatedAtMs: 1 }, model: { value: 'gpt-6-luna', updatedAtMs: 1 },
            permissionIntent: { value: 'read-only', updatedAtMs: 1 }, options: {} },
    });
    return { participant: { kind: 'model' as const, participantSlotId }, launch,
        sessionId, answerPolicy: 'when_addressed' as const, createdAt: 1 };
}

it('re-admits equal rosters without loading or publishing unchanged participants, while policy, membership and revocation stay current', async () => {
    const f = await fixture();
    const { publishMountedDiscussionChanges } = await import('@/sync/domains/discussions/discussionChangeWatch');
    const rows = Array.from({ length: 1000 }, (_, index) => ({ participant: { kind: 'session' as const, sessionId: `session-${index}` },
        answerPolicy: 'when_addressed' as const, createdAt: 1 }));
    f.setParticipants(rows);
    await act(async () => { await f.hook.getCurrent().refresh(); });
    const baseline = f.hook.getCurrent().roster!;
    let rosterPublications = 0;
    const statuses: string[] = [];
    const unsubscribe = f.hook.subscribe(() => {
        const value = f.hook.getCurrent();
        statuses.push(value.status);
        if (value.roster !== baseline) rosterPublications++;
    });
    const invalidate = (cursor: number, discussionId = baseline.discussionId) => publishMountedDiscussionChanges({
        serverId: f.serverId, accountId: 'alice', changes: [{ kind: 'discussion', entityId: discussionId, cursor, changedAt: cursor, hint: null }],
    });
    const reads = () => homes.requestsFor(`${f.path}/participants`).length;
    try {
        const before = reads();
        await act(async () => invalidate(1, 'other-discussion'));
        expect(reads()).toBe(before);
        for (let cursor = 1; cursor <= 8; cursor++) {
            await act(async () => invalidate(cursor));
            await vi.waitFor(() => expect(reads()).toBe(before + cursor));
            await vi.waitFor(() => expect(f.hook.getCurrent().status).toBe('ready'));
        }
        expect(statuses).not.toContain('loading');
        expect(rosterPublications).toBe(0);
        unsubscribe();
        f.setParticipants([{ ...rows[1]!, answerPolicy: 'reads_only' }, rows[0]!]);
        f.setOwner('bob');
        await act(async () => invalidate(10));
        await vi.waitFor(() => expect(f.hook.getCurrent().roster?.ownerAccountId).toBe('bob'));
        const changed = f.hook.getCurrent().roster!;
        expect(changed.access).toBe('admin');
        expect(changed.participants).toHaveLength(2);
        expect(changed.participants[0]?.answerPolicy).toBe('reads_only');
        expect(changed.participants[1]).toBe(baseline.participants[0]);
        expect(changed.grants).toBe(baseline.grants);
        homes.answer(f.serverId, `${f.path}/participants`, { status: 403,
            body: DiscussionErrorResponseV1Schema.parse({ error: 'discussion_read_denied' }) });
        await act(async () => invalidate(11));
        await vi.waitFor(() => expect(f.hook.getCurrent().status).toBe('error'));
        expect(f.hook.getCurrent().roster).toBeNull();
    } finally {
        unsubscribe();
        await f.hook.unmount();
    }
});

it('reads a failed roster again when the Home is back, and leaves a current one alone', async () => {
    const f = await fixture();
    const { publishMountedDiscussionChanges } = await import('@/sync/domains/discussions/discussionChangeWatch');
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const discussionId = f.roster().discussionId;
    const reads = () => homes.requestsFor(`${f.path}/participants`).length;
    const reconnect = () => act(async () => publishHomeAccountChange(f.serverId, undefined, { source: 'connected', changesCatchUp: true }));
    try {
        const current = reads();
        await reconnect();
        expect(reads()).toBe(current);

        homes.answer(f.serverId, `${f.path}/participants`, { status: 503, body: { error: 'unavailable' } });
        await act(async () => publishMountedDiscussionChanges({ serverId: f.serverId, accountId: 'alice',
            changes: [{ kind: 'discussion', entityId: discussionId, cursor: 1, changedAt: 1, hint: null }] }));
        await vi.waitFor(() => expect(f.hook.getCurrent().status).toBe('error'));

        f.setOwner('bob');
        homes.answer(f.serverId, `${f.path}/participants`, { select: () => ({ body: f.roster() }) });
        await reconnect();
        await vi.waitFor(() => expect(f.hook.getCurrent().status).toBe('ready'));
        expect(f.hook.getCurrent().roster?.ownerAccountId).toBe('bob');
    } finally {
        await f.hook.unmount();
    }
});

it('does not publish Machine inventory updates to a roster that names no model participant', async () => {
    const f = await fixture();
    let publications = 0;
    const unsubscribe = f.hook.subscribe(() => { publications += 1; });
    try {
        const machine = createMachineFixture({ id: 'inventory-machine' });
        await act(async () => { getStorage().setState({ machineListByServerId: { [f.serverId]: [machine] } }); });
        await act(async () => { getStorage().setState({ machineListByServerId: { [f.serverId]: [{ ...machine,
            metadataVersion: machine.metadataVersion + 1, metadata: { ...machine.metadata!, displayName: 'Renamed' } }] } }); });
        expect(f.hook.getCurrent().modelParticipants).toEqual([]);
        expect(publications).toBe(0);
    } finally {
        unsubscribe();
        await f.hook.unmount();
    }
});

it('does not restore a removed participant when an older invalidation read arrives late', async () => {
    const f = await fixture();
    const { publishMountedDiscussionChanges } = await import('@/sync/domains/discussions/discussionChangeWatch');
    const held = createDeferred<void>();
    const previous = f.roster();
    let reads = 0;
    homes.answer(f.serverId, `${f.path}/participants`, { select: () => ++reads === 1
        ? { body: previous, respondAfter: held.promise } : { body: f.roster() } });
    const invalidate = (cursor: number) => publishMountedDiscussionChanges({ serverId: f.serverId, accountId: 'alice',
        changes: [{ kind: 'discussion', entityId: previous.discussionId, cursor, changedAt: cursor, hint: null }] });
    try {
        await act(async () => invalidate(1));
        await vi.waitFor(() => expect(reads).toBe(1));
        f.setParticipants([]);
        await act(async () => invalidate(2));
        await vi.waitFor(() => expect(f.hook.getCurrent().roster?.participants).toEqual([]));
        expect(reads).toBe(2);
        await act(async () => { held.resolve(); await held.promise; });
        await vi.waitFor(() => expect(f.hook.getCurrent().roster?.participants).toEqual([]));
    } finally {
        held.resolve();
        await f.hook.unmount();
    }
});

it.each([true, false])('answers a pending roster demand from the newer membership read (watching: %s)', async watch => {
    const f = await fixture(watch);
    const { publishMountedDiscussionChanges } = await import('@/sync/domains/discussions/discussionChangeWatch');
    const before = createDeferred<void>();
    const after = createDeferred<void>();
    const requestedBefore = createDeferred<void>();
    let latestRequested = false;
    const stale = f.roster();
    const actor = { v: 1 as const, accessibility: 'current' as const, accountId: 'bob', profile: null };
    homes.answer(f.serverId, `${f.path}/participants`, { select: () => {
        requestedBefore.resolve();
        return { body: stale, respondAfter: before.promise };
    } });
    const invalidate = (cursor: number) => publishMountedDiscussionChanges({ serverId: f.serverId, accountId: 'alice',
        changes: [{ kind: 'discussion', entityId: stale.discussionId, cursor, changedAt: cursor, hint: null }] });
    try {
        if (watch) await act(async () => { invalidate(1); await requestedBefore.promise; });
        let demanded!: ReturnType<ReturnType<typeof f.hook.getCurrent>['ensureRoster']>;
        await act(async () => {
            demanded = f.hook.getCurrent().ensureRoster();
            await requestedBefore.promise;
        });
        homes.answer(f.serverId, `${f.path}/participants`, { select: () => {
            latestRequested = true;
            return { body: { ...stale, accountActors: [actor] }, respondAfter: after.promise };
        } });
        await act(async () => { invalidate(2); });
        // The outstanding composer request is itself enough demand to keep the read current.
        await vi.waitFor(() => expect(latestRequested).toBe(true));
        await act(async () => { before.resolve(); });
        await act(async () => { after.resolve(); await demanded; });
        expect((await demanded)?.accountActors).toEqual([actor]);
    } finally {
        before.resolve();
        after.resolve();
        await f.hook.unmount();
    }
});

it('names a saved model choice without treating an unwitnessed null binding as starting', async () => {
    const f = await fixture();
    const model = modelParticipant(f.serverId);
    const machine = createMachineFixture({ id: 'model-machine', metadata: { ...createMachineFixture().metadata!, host: 'QA workstation' } });
    await act(async () => { getStorage().setState({ machineListByServerId: { [f.serverId]: [machine] } }); });
    f.setParticipants([model]);
    await act(async () => { await f.hook.getCurrent().refresh(); });
    const modelLabel = resolveSessionModelLabel('codex', null, 'gpt-6-luna') ?? 'gpt-6-luna';
    expect(Reflect.get(f.hook.getCurrent(), 'modelParticipants')).toMatchObject([{ participantSlotId: 'retained-slot',
        display: { modelLabel, machineLabel: 'QA workstation', displayLabel: expect.stringContaining(modelLabel) },
        birth: { kind: 'unknown', reason: 'not_observed' }, canRetry: true }]);
    expect(Reflect.get(f.hook.getCurrent(), 'modelParticipants')).toMatchObject([
        { display: { displayLabel: expect.stringContaining('QA workstation') } },
    ]);
    // Started from a saved Preset or Role, it goes by that name instead of its model.
    f.setParticipants([{ ...model, launch: { ...model.launch, title: 'Harbor reader' } }]);
    await act(async () => { await f.hook.getCurrent().refresh(); });
    const [saved] = Reflect.get(f.hook.getCurrent(), 'modelParticipants');
    expect(saved.display).toMatchObject({ name: 'Harbor reader', displayLabel: expect.stringContaining('Harbor reader') });
    expect(saved.display.displayLabel).not.toContain(modelLabel);
    expect(homes.requests.filter(request => /models|capabilities|machine.*detect/.test(request.path))).toEqual([]);
    await f.hook.unmount();
});

it('reopens Participants with distinct Group names and removes only the selected grant', async () => {
    const f = await fixture();
    const { DiscussionParticipantsSheet } = await import('./DiscussionInviteSheet');
    const { sharePrincipalKey } = await import('@/components/sharing/sharePrincipalPresentation');
    const { t } = await import('@/text');
    const group = (groupId: string, name: string | null) => ({
        principal: { kind: 'group' as const, teamId: 'team-a', groupId }, accessLevel: 'view' as const,
        createdByAccountId: 'alice', createdAt: 1, display: { name: null },
        groupName: name === null ? { kind: 'unavailable' as const } : {
            kind: 'available' as const, label: { content: { t: 'plain' as const, v: name }, recipientEnvelope: null },
        },
    });
    const writers = group('writers', 'Release writers');
    const reviewers = group('reviewers', 'Night reviewers');
    const unreadable = group('unreadable', null);
    let grants = [unreadable];
    const { discussionId, ownerAccountId, access } = f.roster();
    const scope = { serverId: f.serverId, accountId: 'alice' };
    const response = () => ({ discussionId, ownerAccountId, access, grants });
    const path = `${f.path}/access/grants`;
    homes.answer(f.serverId, path, { select: () => ({ body: response() }) });
    homes.answer(f.serverId, `PUT ${path}`, { select: input => {
        const { principal, accessLevel } = DiscussionAccessGrantSetRequestV1Schema.parse(input);
        expect(accessLevel).toBe('edit');
        const grant = [writers, reviewers].find(group => sharePrincipalKey(group.principal) === sharePrincipalKey(principal));
        if (!grant) return { status: 400, body: { error: 'invalid_principal' } };
        grants = [...grants, grant];
        return { body: DiscussionAccessGrantMutationResponseV1Schema.parse({ ...response(), changed: true }) };
    } });
    homes.answer(f.serverId, `DELETE ${path}`, { select: input => {
        expect(input).toEqual({ principal: reviewers.principal });
        grants = [writers, unreadable];
        return { body: DiscussionAccessGrantMutationResponseV1Schema.parse({ ...response(), changed: true }) };
    } });
    const client = createDiscussionClient({ scope, availability: 'available' });
    for (const grant of [writers, reviewers]) {
        expect(await client.setGrant({ discussionId, principal: grant.principal, accessLevel: 'edit' })).toMatchObject({ kind: 'succeeded' });
    }
    const screen = await renderScreen(createElement(DiscussionParticipantsSheet, {
        scope, discussionId, discussionTitle: 'Review',
        roster: null, management: null, afterAccess: [], principalTags: () => [], notes: [], onRequestClose: () => {},
    }));
    try {
        await vi.waitFor(() => {
            expect(screen.getTextContent()).toContain('Release writers');
            expect(screen.getTextContent()).toContain('Night reviewers');
            const row = screen.findByTestId(`discussion-participants-share:discussion-participants-grant-${sharePrincipalKey(unreadable.principal)}`);
            expect(row?.props.accessibilityLabel).toContain(t('shareSheet.group'));
        });
        const prefix = 'discussion-participants-share:discussion-participants';
        const key = sharePrincipalKey(reviewers.principal);
        await screen.pressByTestIdAsync(`${prefix}-level:${key}`);
        await screen.pressByTestIdAsync(`${prefix}-remove:${key}`);
        await vi.waitFor(() => expect(screen.getTextContent()).not.toContain('Night reviewers'));
        expect(screen.getTextContent()).toContain('Release writers');
        expect(homes.requestsFor(path).filter(request => request.method === 'DELETE').map(request => request.input))
            .toEqual([{ principal: reviewers.principal }]);
    } finally { await screen.unmount(); await f.hook.unmount(); }
});

it('offers one share action for the missing Session reader and completes the retained invitation', async () => {
    const f = await fixture();
    const invitePath = `${f.path}/participants/invite`;
    const sharePath = `${f.path}/access/grants`;
    homes.answer(f.serverId, 'POST /v1/user/profiles', { body: { users: [{
        id: 'cara', name: 'Cara Nguyen', firstName: 'Cara', lastName: 'Nguyen', username: 'cara',
        avatar: null, bio: null, status: 'friend', publicKey: null,
    }] } });
    let shared = false;
    homes.answer(f.serverId, `POST ${invitePath}`, { select: () => shared
        ? { body: f.mutation() }
        : { status: 403, body: { error: 'discussion_access_forbidden', missingAccountIds: ['cara'] } } });
    homes.answer(f.serverId, sharePath, { body: { discussionId: f.path.split('/').at(-1), ownerAccountId: 'alice', access: 'owner', grants: [] } });
    homes.answer(f.serverId, `PUT ${sharePath}`, { select: input => {
        expect(input).toEqual({ principal: { kind: 'account', accountId: 'cara' }, accessLevel: 'view' });
        shared = true;
        return { body: f.mutation() };
    } });
    const { DiscussionParticipantOperationLine } = await import('./DiscussionInviteSheet');
    await act(async () => { await f.hook.getCurrent().inviteExecutable({ kind: 'session', session: { serverId: f.serverId, sessionId: 'review-session' } }); });
    expect(shared).toBe(false);
    const management = f.hook.getCurrent();
    expect(management.operation).toMatchObject({ kind: 'failed', missingAccountIds: ['cara'] });
    const line = await renderScreen(createElement(DiscussionParticipantOperationLine, { management, serverId: f.serverId }));
    try {
        await vi.waitFor(() => expect(line.getTextContent()).toContain('Cara Nguyen'));
        await line.pressByTestIdAsync('discussion-participants-retry');
        expect(f.hook.getCurrent().operation).toMatchObject({ kind: 'succeeded', action: 'invite' });
        expect(homes.requestsFor(sharePath).filter(request => request.method === 'PUT')).toHaveLength(1);
        expect(homes.requestsFor(invitePath).map(request => request.input)).toEqual([
            { participant: { kind: 'session', sessionId: 'review-session' } },
            { participant: { kind: 'session', sessionId: 'review-session' } },
        ]);
    } finally { await line.unmount(); await f.hook.unmount(); }
});

it('shows committed removal and the open Session when the reviewer cannot be stopped', async () => {
    const f = await fixture();
    const reviewer = modelParticipant(f.serverId, 'reviewer-slot', 'reviewer-session');
    f.setParticipants([reviewer]);
    await act(async () => { await f.hook.getCurrent().refresh(); });
    const ownedSession = { discussionId: f.roster().discussionId,
        participantSlotId: reviewer.participant.participantSlotId, sessionId: reviewer.sessionId };
    homes.answer(f.serverId, `DELETE ${f.path}/participants`, { select: input => {
        expect(input).toEqual({ participant: reviewer.participant });
        f.setParticipants([]);
        return { body: { ...f.mutation(), ownedSession } };
    } });
    homes.answer(f.serverId, 'GET /v2/sessions/reviewer-session', { status: 404, body: { error: 'Session not found' } });
    const { DiscussionParticipantOperationLine } = await import('./DiscussionInviteSheet');
    try {
        await act(async () => { await f.hook.getCurrent().remove(reviewer.participant); });
        const line = await renderScreen(createElement(DiscussionParticipantOperationLine, {
            management: f.hook.getCurrent(), serverId: f.serverId,
        }));
        try {
            expect(line.getTextContent()).toContain('Removed from this discussion. Its session may still be open.');
            expect(f.hook.getCurrent().roster?.participants).toEqual([]);
            expect(line.findByTestId('discussion-participants-retry')).toBeTruthy();
        } finally { await line.unmount(); }
    } finally { await f.hook.unmount(); }
});

it('refreshes an uncertain reserved model and retries its exact row slot without pretending it started', async () => {
    const f = await fixture();
    const model = modelParticipant(f.serverId);
    homes.answer(f.serverId, `POST ${f.path}/participants/invite`, { select: input => {
        const request = DiscussionInviteRequestV1Schema.parse(input);
        expect(request.participant).toMatchObject(model.participant);
        f.setParticipants([model]);
        return { dispatchThenFail: true };
    } });
    await act(async () => { await f.hook.getCurrent().inviteExecutable({ kind: 'model', launch: model.launch },
        { participantSlotId: model.participant.participantSlotId }); });
    expect(Reflect.get(f.hook.getCurrent(), 'modelParticipants')).toMatchObject([{ participantSlotId: 'retained-slot',
        birth: { kind: 'unknown', reason: 'outcome_unknown' }, canRetry: true }]);
    await act(async () => { await f.hook.getCurrent().retry(); });
    expect(homes.requestsFor(`${f.path}/participants/invite`).map(request => request.input)).toEqual([
        { participant: { ...model.participant, launch: model.launch } }, { participant: { ...model.participant, launch: model.launch } },
    ]);
    f.setParticipants([{ ...model, sessionId: 'bound-elsewhere' }]);
    await act(async () => { await f.hook.getCurrent().refresh(); });
    expect(Reflect.get(f.hook.getCurrent(), 'modelParticipants')).toMatchObject([{ birth: { kind: 'started',
        session: { serverId: f.serverId, sessionId: 'bound-elsewhere' } }, canRetry: false }]);
    await f.hook.unmount();
});

it('projects the latest failed model attempt, retires superseded facts and lets a bound roster Session win', async () => {
    const f = await fixture();
    const first = modelParticipant(f.serverId, 'first-slot');
    const second = modelParticipant(f.serverId, 'second-slot');
    homes.answer(f.serverId, `POST ${f.path}/participants/invite`, { select: input => {
        const request = DiscussionInviteRequestV1Schema.parse(input);
        if (request.participant.kind !== 'model') throw new Error('Expected model invitation');
        f.setParticipants([first, second]);
        return { body: { ...f.mutation(), modelParticipant: request.participant.participantSlotId === 'first-slot' ? first : second } };
    } });
    await act(async () => { await f.hook.getCurrent().inviteExecutable({ kind: 'model', launch: first.launch }, { participantSlotId: 'first-slot' }); });
    const firstOperation = f.hook.getCurrent().operation;
    expect(firstOperation.kind).toBe('failed');
    // Alice may not start anything on that Machine; the same start can't succeed later.
    expect(Reflect.get(f.hook.getCurrent(), 'modelParticipants')).toMatchObject([
        { participantSlotId: 'first-slot', birth: { kind: 'failed', errorCode: 'errorCode' in firstOperation ? firstOperation.errorCode : null,
            sessionStart: { type: 'error', code: 'permission_denied', retryable: false } }, canRetry: false },
        { participantSlotId: 'second-slot', birth: { kind: 'unknown', reason: 'not_observed' } },
    ]);
    const management = f.hook.getCurrent();
    const birth = management.modelParticipants[0]?.birth;
    if (birth?.kind !== 'failed' || !birth.sessionStart) throw new Error('Expected the typed launch refusal');
    const accountLifetime = { scope: { serverId: f.serverId, accountId: 'alice' }, isCurrent: () => true,
        onRetire: () => ({ dispose: () => undefined }) };
    const { DiscussionAgentsPanel } = await import('./DiscussionParticipantsPopover');
    const screen = await renderScreen(createElement(InjectedAuthProvider, { credentials: null,
        children: createElement(DiscussionAgentsPanel, { accountLifetime, serverId: f.serverId,
            roster: management.roster, management, canManage: false }) }));
    try {
        expect(screen.getTextContent()).toContain(resolveSessionSpawnNewResultFailureMessage(birth.sessionStart));
    } finally { await screen.unmount(); }
    // The line below the list offers no retry that would do nothing; other failures keep it.
    const { DiscussionParticipantOperationLine } = await import('./DiscussionInviteSheet');
    const readRetry = async (current: typeof management) => {
        const line = await renderScreen(createElement(DiscussionParticipantOperationLine, { management: current, serverId: f.serverId }));
        try { return line.findByTestId('discussion-participants-retry'); } finally { await line.unmount(); }
    };
    expect(await readRetry(management)).toBeNull();
    await act(async () => { await f.hook.getCurrent().inviteExecutable({ kind: 'model', launch: second.launch }, { participantSlotId: 'second-slot' }); });
    expect(Reflect.get(f.hook.getCurrent(), 'modelParticipants')).toMatchObject([
        { participantSlotId: 'first-slot', birth: { kind: 'unknown', reason: 'not_observed' } },
        { participantSlotId: 'second-slot', birth: { kind: 'failed' } },
    ]);
    // A row retry uses that row's retained launch/slot, not the latest other-row intent.
    await act(async () => { await f.hook.getCurrent().inviteExecutable({ kind: 'model', launch: first.launch }, { participantSlotId: 'first-slot' }); });
    expect(homes.requestsFor(`${f.path}/participants/invite`).map(request => DiscussionInviteRequestV1Schema.parse(request.input).participant))
        .toEqual([first, second, first].map(row => ({ ...row.participant, launch: row.launch })));
    f.setParticipants([{ ...first, sessionId: 'bound-session' }, second]);
    await act(async () => { await f.hook.getCurrent().refresh(); });
    expect(Reflect.get(f.hook.getCurrent(), 'modelParticipants')).toMatchObject([{ birth: { kind: 'started',
        session: { serverId: f.serverId, sessionId: 'bound-session' } }, canRetry: false },
        { participantSlotId: 'second-slot', birth: { kind: 'unknown', reason: 'not_observed' } }]);
    await act(async () => { f.setEnabled(false); await f.hook.rerender(); });
    f.setParticipants([first, second]);
    await act(async () => { f.setEnabled(true); await f.hook.rerender(); });
    await vi.waitFor(() => expect(f.hook.getCurrent().roster?.participants).toHaveLength(2));
    expect(Reflect.get(f.hook.getCurrent(), 'modelParticipants')).toMatchObject([
        { birth: { kind: 'unknown', reason: 'not_observed' } }, { birth: { kind: 'unknown', reason: 'not_observed' } },
    ]);
    await f.hook.unmount();
});

it.each(['account', 'discussion'] as const)('retires local starting evidence when the captured %s changes', async boundary => {
    const f = await fixture();
    const model = modelParticipant(f.serverId);
    f.setParticipants([model]);
    await act(async () => { await f.hook.getCurrent().refresh(); });
    const held = createDeferred<void>();
    homes.answer(f.serverId, `POST ${f.path}/participants/invite`, { respondAfter: held.promise, dispatchThenFail: true });
    let invitation: ReturnType<ReturnType<typeof f.hook.getCurrent>['inviteExecutable']> | undefined;
    await act(async () => { invitation = f.hook.getCurrent().inviteExecutable({ kind: 'model', launch: model.launch },
        { participantSlotId: model.participant.participantSlotId }); });
    try {
        await vi.waitFor(() => expect(homes.requestsFor(`${f.path}/participants/invite`)).toHaveLength(1));
        expect(Reflect.get(f.hook.getCurrent(), 'modelParticipants')).toMatchObject([{ birth: { kind: 'starting' }, canRetry: false }]);
        if (boundary === 'account') await act(async () => { await homes.switchAccount(f.serverId, 'bob', { currentAccount: true }); });
        else await f.hook.rerender('another-discussion');
        held.resolve();
        await act(async () => { await invitation; });
        expect(Reflect.get(f.hook.getCurrent(), 'modelParticipants')).toEqual([]);
        expect(f.hook.getCurrent().operation).toEqual({ kind: 'idle' });
    } finally {
        held.resolve();
        await act(async () => { await invitation; });
        await f.hook.unmount();
    }
});

it('ignores a late retired HTTP rejection after the same Discussion is reopened and another slot is retried', async () => {
    const f = await fixture();
    const first = modelParticipant(f.serverId, 'first-slot');
    const second = modelParticipant(f.serverId, 'second-slot');
    f.setParticipants([first, second]);
    await act(async () => { await f.hook.getCurrent().refresh(); });
    const held = createDeferred<void>();
    // The remote operation outlives local cancellation; only this genuine HTTP
    // boundary ignores AbortSignal, then rejects once the test releases it.
    homes.answer(f.serverId, `POST ${f.path}/participants/invite`, { select: async input => {
        const request = DiscussionInviteRequestV1Schema.parse(input);
        if (request.participant.kind === 'model' && request.participant.participantSlotId === 'first-slot') {
            await held.promise;
            throw new TypeError('Connection lost after cancellation');
        }
        return { dispatchThenFail: true };
    } });
    let retired: ReturnType<ReturnType<typeof f.hook.getCurrent>['inviteExecutable']> | undefined;
    await act(async () => { retired = f.hook.getCurrent().inviteExecutable({ kind: 'model', launch: first.launch }, { participantSlotId: 'first-slot' }); });
    try {
        await vi.waitFor(() => expect(homes.requestsFor(`${f.path}/participants/invite`)).toHaveLength(1));
        f.setEnabled(false); await f.hook.rerender();
        f.setEnabled(true); await f.hook.rerender();
        await act(async () => { await f.hook.getCurrent().inviteExecutable({ kind: 'model', launch: second.launch }, { participantSlotId: 'second-slot' }); });
        held.resolve();
        await act(async () => { await retired; });
        expect(Reflect.get(f.hook.getCurrent(), 'modelParticipants')).toMatchObject([
            { participantSlotId: 'first-slot', birth: { kind: 'unknown', reason: 'not_observed' } },
            { participantSlotId: 'second-slot', birth: { kind: 'unknown', reason: 'outcome_unknown' } },
        ]);
    } finally {
        held.resolve();
        await act(async () => { await retired; });
        await f.hook.unmount();
    }
});

it('offers owner resolution and never leaves after an unknown transfer until its exact retry is acknowledged', async () => {
    const f = await fixture();
    const writes: string[] = [];
    let first = true;
    homes.answer(f.serverId, `PUT ${f.path}/owner`, { select: () => {
        writes.push('transfer'); f.setOwner('bob');
        if (first) { first = false; return { dispatchThenFail: true }; }
        return { body: f.mutation(false) };
    } });
    homes.answer(f.serverId, `POST ${f.path}/leave`, { select: () => {
        writes.push('leave');
        return { body: DiscussionLeaveResponseV1Schema.parse({ discussionId: 'committed-thread', access: null, changed: true }) };
    } });
    await act(async () => { await f.hook.getCurrent().requestLeave(); });
    expect(f.hook.getCurrent().ownerLeave).toMatchObject({ kind: 'transfer_or_archive', canArchive: true,
        transferCandidates: [{ accountId: 'bob' }] });
    expect(writes).toEqual([]);
    await act(async () => { expect(f.hook.getCurrent().cancelLeave()).toBe(true); });
    expect(f.hook.getCurrent().ownerLeave.kind).toBe('closed');
    const { DiscussionParticipantsPanel } = await import('./DiscussionParticipantsPopover');
    const participants = () => {
        const management = f.hook.getCurrent();
        return createElement(InjectedAuthProvider, { credentials: null, children: createElement(DiscussionParticipantsPanel, {
            scope: { serverId: f.serverId, accountId: 'alice' }, discussionId: 'committed-thread', discussionTitle: 'Review',
            viewerAccountId: 'alice', roster: management.roster, accountActors: new Map(), presentAccountIds: new Set<string>(),
            resolveAccountLabel: id => id === 'bob' ? 'Bob' : null,
            onLeave: () => { void management.requestLeave(); }, management,
        }) });
    };
    const screen = await renderScreen(participants());
    try {
        await screen.pressByTestIdAsync('discussion-participants-leave');
        await screen.update(participants());
        await screen.pressByTestIdAsync('discussion-owner-transfer-bob');
        await vi.waitFor(() => expect(f.hook.getCurrent().operation).toMatchObject({
            kind: 'checking', action: 'transfer', errorCode: 'outcome_unknown',
        }));
        expect(writes).toEqual(['transfer']);
        await act(async () => { expect(f.hook.getCurrent().cancelLeave()).toBe(false); });
        expect(f.hook.getCurrent().ownerLeave.kind).toBe('transfer_or_archive');
        await screen.update(participants());
        await screen.pressByTestIdAsync('discussion-participants-retry');
        await vi.waitFor(() => expect(f.hook.getCurrent().operation).toMatchObject({ kind: 'succeeded', action: 'leave' }));
    } finally {
        await screen.unmount();
        await f.hook.unmount();
    }
    expect(writes).toEqual(['transfer', 'transfer', 'leave']);
    expect(homes.requestsFor(`${f.path}/owner`).map(row => row.input)).toEqual([{ accountId: 'bob', e2ee: null }, { accountId: 'bob', e2ee: null }]);
});

it('confirms the current owner\'s Asked transfer in place, then transfers and leaves', async () => {
    const f = await fixture();
    const writes: string[] = [];
    homes.answer(f.serverId, `PUT ${f.path}/owner`, { select: () => {
        writes.push('transfer'); f.setOwner('bob'); return { body: f.mutation() };
    } });
    homes.answer(f.serverId, `POST ${f.path}/leave`, { select: () => {
        writes.push('leave');
        return { body: DiscussionLeaveResponseV1Schema.parse({ discussionId: 'committed-thread', access: null, changed: true }) };
    } });
    await homes.requireUiApproval(f.serverId, 'discussion.owner.transfer');
    const confirmsBefore = vi.mocked(Modal.confirm).mock.calls.length;
    await act(async () => { await f.hook.getCurrent().requestLeave(); await f.hook.getCurrent().transferAndLeave('bob'); });
    // The present owner's own press under Ask is confirmed in place; the transfer follows that consent.
    expect(vi.mocked(Modal.confirm).mock.calls.length - confirmsBefore).toBe(1);
    expect(writes).toEqual(['transfer', 'leave']);
    expect(f.hook.getCurrent().operation).toMatchObject({ kind: 'succeeded', action: 'leave' });
    await f.hook.unmount();
});

it('retries only Leave after ownership transfer was acknowledged but the Leave response was lost', async () => {
    const f = await fixture();
    const writes: string[] = [];
    let loseLeave = true;
    homes.answer(f.serverId, `PUT ${f.path}/owner`, { select: () => {
        writes.push('transfer'); f.setOwner('bob'); return { body: f.mutation() };
    } });
    homes.answer(f.serverId, `POST ${f.path}/leave`, { select: () => {
        writes.push('leave');
        if (loseLeave) { loseLeave = false; return { dispatchThenFail: true }; }
        return { body: DiscussionLeaveResponseV1Schema.parse({ discussionId: 'committed-thread', access: null, changed: false }) };
    } });
    await act(async () => { await f.hook.getCurrent().transferAndLeave('bob'); });
    expect(f.hook.getCurrent().operation).toMatchObject({ kind: 'checking', action: 'leave' });
    await act(async () => { await f.hook.getCurrent().retry(); });
    expect(writes).toEqual(['transfer', 'leave', 'leave']);
    expect(f.hook.getCurrent().operation).toMatchObject({ kind: 'succeeded', action: 'leave', remainingAccess: null });
    await f.hook.unmount();
});

it('does not treat an unchanged owner as an acknowledged transfer', async () => {
    const f = await fixture();
    homes.answer(f.serverId, `PUT ${f.path}/owner`, { body: f.mutation(false) });
    await act(async () => { await f.hook.getCurrent().requestLeave(); await f.hook.getCurrent().transferAndLeave('alice'); });
    expect(f.hook.getCurrent().operation).toMatchObject({ kind: 'failed', action: 'transfer', errorCode: 'discussion_owner_transfer_required' });
    expect(homes.requestsFor(`${f.path}/leave`)).toEqual([]);
    await f.hook.unmount();
});

it('opens an independently invited Session by captured address and removes only its Discussion binding', async () => {
    const f = await fixture();
    homes.answer(f.serverId, `DELETE ${f.path}/participants`, { body: f.mutation() });
    const participant = f.hook.getCurrent().roster!.participants[0]!;
    expect(f.hook.getCurrent().sessionAddress(participant)).toEqual({ serverId: f.serverId, sessionId: 'independent-session' });
    await act(async () => { await f.hook.getCurrent().remove(participant.participant); });
    expect(f.hook.getCurrent().operation).toMatchObject({ kind: 'succeeded', action: 'remove' });
    expect(homes.requestsFor(`${f.path}/participants`).filter(row => row.input !== null).map(row => row.input))
        .toEqual([{ participant: { kind: 'session', sessionId: 'independent-session' } }]);
    expect(homes.requests.filter(row => /\/sessions\/independent-session/.test(row.path))).toEqual([]);
    await f.hook.unmount();
});

it('archives as an explicit owner alternative without pretending the owner left', async () => {
    const f = await fixture();
    const discussion = f.thread.stored()!.discussion;
    homes.answer(f.serverId, `POST ${f.path}/archive`, { body: { discussion: { ...discussion,
        archivedAt: 2, capabilities: { ...discussion.capabilities, archive: false, restore: true } } } });
    await act(async () => { await f.hook.getCurrent().requestLeave(); await f.hook.getCurrent().archiveInsteadOfLeave(); });
    expect(f.hook.getCurrent().operation).toMatchObject({ kind: 'succeeded', action: 'archive' });
    expect(f.hook.getCurrent().ownerLeave.kind).toBe('closed');
    expect(homes.requestsFor(`${f.path}/leave`)).toEqual([]);
    expect(homes.requestsFor(`${f.path}/owner`)).toEqual([]);
    await f.hook.unmount();
});

it('reports inherited access after a nonowner leaves their direct invitation', async () => {
    const f = await fixture();
    f.setOwner('bob');
    await act(async () => { await f.hook.getCurrent().refresh(); });
    homes.answer(f.serverId, `POST ${f.path}/leave`, { body: DiscussionLeaveResponseV1Schema.parse({
        discussionId: 'committed-thread', access: 'view', changed: true,
    }) });
    await act(async () => { await f.hook.getCurrent().requestLeave(); });
    expect(f.hook.getCurrent().operation).toMatchObject({ kind: 'succeeded', action: 'leave', remainingAccess: 'view' });
    expect(f.hook.getCurrent().roster?.discussionId).toBe('committed-thread');
    expect(f.hook.getCurrent().ownerLeave.kind).toBe('closed');
    await f.hook.unmount();
});

it('keeps one model slot across an uncertain reservation retry and does not acknowledge an unstarted Session', async () => {
    const f = await fixture();
    const { buildExecutableModelParticipantSelectionFromAuthoringDraft } = await import('@/components/sessions/authoring/executableParticipantPicker');
    const { buildNewSessionAuthoringDraftFromTempData } = await import('@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters');
    const draft = buildNewSessionAuthoringDraftFromTempData({ prompt: '', directory: '/workspace',
        executionTarget: { kind: 'machine', target: { serverId: f.serverId, machineId: 'unavailable-machine' } },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } });
    const selection = buildExecutableModelParticipantSelectionFromAuthoringDraft({ draft, permissionMode: 'read-only', configurationUpdatedAtMs: 1 });
    homes.answer(f.serverId, `POST ${f.path}/participants/invite`, { dispatchThenFail: true });
    await act(async () => { await f.hook.getCurrent().inviteExecutable(selection); });
    expect(f.hook.getCurrent().operation).toMatchObject({ kind: 'checking', action: 'invite' });
    await act(async () => { await f.hook.getCurrent().retry(); });
    expect(f.hook.getCurrent().operation).toMatchObject({ kind: 'checking', action: 'invite' });
    const requests = homes.requestsFor(`${f.path}/participants/invite`);
    expect(requests).toHaveLength(2);
    expect(requests[0]!.input).toEqual(requests[1]!.input);
    expect(requests[0]!.input).toMatchObject({ participant: { kind: 'model', participantSlotId: expect.any(String),
        launch: JSON.parse(JSON.stringify(selection.launch)) } });
    await f.hook.unmount();
});

function crewMembers() {
    return ['first', 'second', 'third'].map(crewRowId => {
        const name = `Member ${crewRowId}`;
        return { crewRowId, name, job: 'Review', agentId: 'codex', machineId: null, state: 'ready',
            launch: { kind: 'crew_member', crewId: 'review-crew', crewRowId,
                display: { name, agentIdentity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
        } satisfies DiscussionCrewPickerMember;
    });
}

function answerCrewInvites(f: Awaited<ReturnType<typeof fixture>>, discussionId: string,
    respond: (rowId: string) => { status: 403; body: { error: 'discussion_manage_denied' } } | { respondAfter: Promise<void> } | undefined = () => undefined) {
    const path = `/v1/discussions/${discussionId}/participants`;
    let participants: ReturnType<typeof f.roster>['participants'] = [];
    const attempts: Array<{ rowId: string; slotId: string }> = [];
    const roster = () => ({ ...f.roster(), discussionId, participants });
    homes.answer(f.serverId, path, { select: () => ({ body: roster() }) });
    homes.answer(f.serverId, `POST ${path}/invite`, { select: async input => {
        const { participant } = DiscussionInviteRequestV1Schema.parse(input);
        if (participant.kind !== 'model' || !('kind' in participant.launch) || participant.launch.kind !== 'crew_member') {
            throw new Error('Expected a Crew member reservation');
        }
        attempts.push({ rowId: participant.launch.crewRowId, slotId: participant.participantSlotId });
        const response = respond(participant.launch.crewRowId);
        if (response && 'status' in response) return response;
        if (response) await response.respondAfter;
        const { launch, ...ref } = participant;
        const modelParticipant = { participant: ref, launch, sessionId: null, answerPolicy: 'when_addressed' as const, createdAt: 1 };
        participants = [...participants, modelParticipant];
        const { participants: _participants, ...grants } = roster();
        return { body: { ...grants, changed: true, modelParticipant } };
    } });
    return { attempts };
}

it('keeps the failed Crew invite at the head across reopening and reuses its slot on Try again', async () => {
    const f = await fixture(true, true);
    const members = crewMembers();
    const held = createDeferred<void>();
    let acceptSecond = false;
    const { attempts } = answerCrewInvites(f, f.roster().discussionId, rowId => rowId === 'first'
        ? { respondAfter: held.promise }
        : rowId === 'second' && !acceptSecond
            ? { status: 403, body: { error: 'discussion_manage_denied' } } : undefined);
    const input = { crewId: 'review-crew', crewRowIds: members.map(member => member.crewRowId), startNow: false };
    const failure = { kind: 'failed', action: 'invite', errorCode: 'discussion_manage_denied' };
    let opened = f.hook;
    try {
        await act(async () => { opened.getCurrent().queue.inviteCrew(input, members); });
        await vi.waitFor(() => expect({
            attempted: attempts.map(attempt => attempt.rowId),
            requested: homes.requestsFor(`${f.path}/participants/invite`).length,
        }, JSON.stringify(opened.getCurrent().operation)).toEqual({ attempted: ['first'], requested: 1 }));
        await act(async () => { held.resolve(); });
        await vi.waitFor(() => expect(f.hook.getCurrent().operation).toMatchObject(failure));
        expect(attempts.map(attempt => attempt.rowId)).toEqual(['first', 'second']);

        await opened.unmount();
        opened = await f.mount();
        await vi.waitFor(() => expect(opened.getCurrent().status).toBe('ready'));
        expect(attempts.map(attempt => attempt.rowId)).toEqual(['first', 'second']);
        expect(opened.getCurrent().operation).toMatchObject(failure);
        expect(opened.getCurrent().queue.queuedAgents[0]?.participantSlotId).toBe(attempts[1]?.slotId);

        acceptSecond = true;
        await act(async () => { await opened.getCurrent().retry(); });
        await vi.waitFor(() => expect(opened.getCurrent().queue.queuedAgents).toEqual([]));
        expect(attempts.map(attempt => attempt.rowId)).toEqual(['first', 'second', 'second', 'third']);
        expect(attempts[2]).toEqual(attempts[1]);
        await opened.unmount();
        opened = await f.mount();
        await vi.waitFor(() => expect(opened.getCurrent().roster?.participants).toHaveLength(3));
        expect(attempts.map(attempt => attempt.rowId)).toEqual(['first', 'second', 'second', 'third']);
    } finally { held.resolve(); await opened.unmount(); }
});

it('carries edited Crew choices through New Discussion creation and does not invite them again on reopening', async () => {
    const f = await fixture(true, true);
    await f.hook.unmount();
    const discussionId = 'created-with-crew';
    const draftId = 'crew-draft';
    answerDiscussionThreadForTests(homes, f.serverId, { discussionId, loseCreate: false, loseFirstRejoin: false });
    const { attempts } = answerCrewInvites(f, discussionId);
    const bindings = await renderHook(() => useServerCredentialAccountScopeBindings([f.serverId]), { initialProps: undefined });
    const accountLifetime = bindings.getCurrent().get(f.serverId);
    if (!accountLifetime) throw new Error('Expected an active Account');
    const onCreated = vi.fn((discussion: { id: string }) => carryDraftDiscussionAgents(f.scope, draftId, discussion.id));
    const draft = await renderHook(() => ({
        agents: useDraftDiscussionAgents(f.scope, draftId),
        create: useNewDiscussionCreate({ scope: f.scope, address: { serverId: f.serverId }, accountLifetime, draftId, onCreated }),
    }), { initialProps: undefined });
    const members = crewMembers();
    let retainedSlots: string[] = [];
    try {
        await act(async () => { draft.getCurrent().agents.setCrewMembers({
            crewId: 'review-crew', crewRowIds: ['first', 'second', 'third'], startNow: true,
        }, members); });
        retainedSlots = draft.getCurrent().agents.queuedAgents.filter((_, index) => index !== 1).map(agent => agent.participantSlotId);
        await act(async () => { draft.getCurrent().agents.setCrewMembers({
            crewId: 'review-crew', crewRowIds: ['first', 'third'], startNow: false,
        }, members); });
        expect(attempts).toEqual([]);
        await act(async () => { await draft.getCurrent().create.submit({ v: 1, parts: [{ t: 'text', text: 'Review this' }] }); });
        await vi.waitFor(() => expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: discussionId }), undefined));
        expect(draft.getCurrent().agents.queuedAgents).toEqual([]);
    } finally { await draft.unmount(); await bindings.unmount(); }
    const expected = [{ rowId: 'first', slotId: retainedSlots[0] }, { rowId: 'third', slotId: retainedSlots[1] }];
    const opened = await f.mount(discussionId);
    try {
        await vi.waitFor(() => expect(opened.getCurrent().queue.queuedAgents).toEqual([]));
        expect(attempts).toEqual(expected);
        expect(opened.getCurrent().roster?.participants).toHaveLength(2);
    } finally { await opened.unmount(); }
    const reopened = await f.mount(discussionId);
    try {
        await vi.waitFor(() => expect(reopened.getCurrent().roster?.participants).toHaveLength(2));
        expect(attempts).toEqual(expected);
    } finally { await reopened.unmount(); }
});
