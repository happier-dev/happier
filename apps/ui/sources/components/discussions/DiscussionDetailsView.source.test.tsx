import 'fake-indexeddb/auto';
// Enter the shared Action graph through its policy owner; the current catalog/request cycle
// evaluates declaration-derived policy arrays while initializing the opposite import direction.
import '@happier-dev/protocol/actions/actionApprovalPolicy';
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, createDeferred, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, answerDiscussionThreadForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest, settleInitialHomeReadsForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { SessionCurrentProjectionRecordV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { SessionOrganizationSnapshotResponseSchema } from '@happier-dev/protocol/sessions/organization/snapshot';
import { DISCUSSION_HTTP_PATHS_V1 } from '@happier-dev/protocol/discussions/api';
import { DiscussionParticipantsListResponseV1Schema } from '@happier-dev/protocol/discussions/participants';

const pushed = vi.hoisted(() => vi.fn());
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: pushed } }).module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
// The vendor's browser Markdown adapter is outside this native platform harness.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: (text: string) => [{ text, reveal: false }],
}));
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { DiscussionDetailsView } = await import('./DiscussionDetailsView');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { SurfaceStateSizeProvider } = await import('@/components/ui/surfaces/surfaceStateSize');
const { createDiscussionClient } = await import('@/sync/api/discussions/discussionActions');
const { getStorage } = await import('@/sync/domains/state/storage');
const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
const { t } = await import('@/text');
const { Modal } = await import('@/modal');
const { normalizeActionsSettingsV1 } = await import('@happier-dev/protocol/actions/actionSettings');
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
afterEach(async () => {
    await standardCleanup();
    await connection?.dispose();
    connection = undefined;
    await homes.reset();
    pushed.mockClear();
});

it.each(['decline', 'approve', 'direct'] as const)('removes Discussion access with a single press, respecting an explicit Ask (%s)', async decision => {
    const ask = decision !== 'direct';
    const serverUrl = 'https://discussion-remove-declined.test';
    const serverIdentityId = 'srv_discussion_remove_declined';
    const serverId = resolveServerProfileScopeIdForIdentifier(
        await homes.addHome({ name: 'Review Home', serverUrl, serverIdentityId, accountId: 'alice', currentAccount: true }));
    const features = createRootLayoutFeaturesResponse({ features: { sessions: { enabled: true, conversations: { enabled: true } } } });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    homes.answer(serverId, '/v2/cursor', { body: { cursor: 0, changesFloor: 0 } });
    answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    let removed = false;
    const grantsPath = '/v1/discussions/committed-thread/access/grants';
    const roster = () => DiscussionParticipantsListResponseV1Schema.parse({
        discussionId: 'committed-thread', ownerAccountId: 'alice', access: 'owner', participants: [],
        grants: removed ? [] : [{ principal: { kind: 'account', accountId: 'bob' }, accessLevel: 'edit',
            createdByAccountId: 'alice', createdAt: 1, display: { name: 'Bob' } }],
    });
    homes.answer(serverId, '/v1/discussions/committed-thread/participants', { select: () => ({ body: roster() }) });
    homes.answer(serverId, `DELETE ${grantsPath}`, { select: () => {
        removed = true;
        const { participants: _participants, ...access } = roster();
        return { body: { ...access, changed: true } };
    } });
    connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId, accountId: 'alice', request: createSessionReadBatchFetchBoundary(homes.request) });
    await prepareSessionDraftPersistenceStorage();
    // This policy is written straight into the store: the Home's first settings answer would replace it.
    await settleInitialHomeReadsForTest();
    getStorage().getState().applySettingsLocal({ actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: ask ? {
        'discussion.access.grants.remove': { approvalRequiredSurfaces: ['ui'] },
    } : {} }) });
    const created = await createDiscussionClient({ scope: { serverId, accountId: 'alice' }, availability: 'available' }).create({
        creationLocalId: 'remove-room', messageLocalId: 'remove-first', title: 'Release discussion',
        content: { v: 1, parts: [{ t: 'text', text: 'Hello.' }] } });
    if (created.kind !== 'succeeded') throw new Error(JSON.stringify(created));
    if (ask) vi.mocked(Modal.confirm).mockResolvedValueOnce(decision === 'approve');
    const screen = await renderScreen(<AppPaneProvider><SurfaceStateSizeProvider size="pane"><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId }, discussionId: created.value.discussion.id }} active /></SurfaceStateSizeProvider></AppPaneProvider>);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Release discussion'));
    await screen.pressByTestIdAsync('discussion-participants-toggle');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Bob'));
    const bob = (kind: string) => screen.findAll(node => typeof node.type === 'string' && typeof node.props.testID === 'string'
        && node.props.testID.includes(kind) && node.props.testID.endsWith('bob')).map(node => String(node.props.testID))[0];
    if (!bob('-remove:')) await screen.pressByTestIdAsync(bob('-level:') ?? 'no-row-for-bob');
    await screen.pressByTestIdAsync(bob('-remove:') ?? 'no-remove-for-bob');
    const removals = () => homes.requestsFor(grantsPath).filter(request => request.method === 'DELETE');
    if (ask) await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalledTimes(1));
    if (decision === 'decline') {
        await flushHookEffects();
        expect(removals()).toHaveLength(0);
        expect(screen.getTextContent()).toContain('Bob');
        expect(bob('-retry:')).toBeUndefined();
    } else {
        await vi.waitFor(() => expect(removals()).toHaveLength(1));
        await vi.waitFor(() => expect(screen.getTextContent()).not.toContain('Bob'));
        expect(Modal.confirm).toHaveBeenCalledTimes(ask ? 1 : 0);
        expect(bob('-retry:')).toBeUndefined();
        expect(removals()).toHaveLength(1);
    }
});

it('offers Team sign-in when a retained Discussion message needs a different credential', async () => {
    const serverUrl = 'https://discussion-team-credential.test';
    const serverIdentityId = 'srv_discussion_team_credential';
    const accountId = 'alice';
    const serverId = resolveServerProfileScopeIdForIdentifier(
        await homes.addHome({ name: 'Team Home', serverUrl, serverIdentityId, accountId, currentAccount: true }));
    const features = createRootLayoutFeaturesResponse({ features: { sessions: { enabled: true, conversations: { enabled: true } } } });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    homes.answer(serverId, '/v2/cursor', { body: { cursor: 0, changesFloor: 0 } });
    answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId, accountId, request: createSessionReadBatchFetchBoundary(homes.request) });
    await prepareSessionDraftPersistenceStorage();
    const client = createDiscussionClient({ scope: { serverId, accountId }, availability: 'available' });
    const created = await client.create({
        creationLocalId: 'team-credential-room', messageLocalId: 'team-credential-root', title: 'Release discussion',
        content: { v: 1, parts: [{ t: 'text', text: 'Ready for review.' }] },
    });
    if (created.kind !== 'succeeded') throw new Error(JSON.stringify(created));
    const { discussion, firstMessage } = created.value;
    const screen = await renderScreen(<AppPaneProvider><SurfaceStateSizeProvider size="pane"><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId }, discussionId: discussion.id }} active /></SurfaceStateSizeProvider></AppPaneProvider>);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Release discussion'));
    await vi.waitFor(() => expect(homes.requestsFor(`/v1/discussions/${discussion.id}/messages`).some(request => request.method === 'GET')).toBe(true));
    await flushHookEffects();

    const teamId = 'release-team';
    const refusal = { status: 403, body: { error: 'team_authentication_required', signInTeamId: teamId } };
    const expected = { kind: 'failed', errorCode: 'team_authentication_required', signInTeamId: teamId };
    const blobId = 'afc137a3-5474-45c1-8c68-7612bbfbe931';
    const messagePath = `/v1/discussions/${discussion.id}/messages/${firstMessage.id}`;
    homes.answer(serverId, `GET ${messagePath}/attachments/${blobId}`, refusal);
    homes.answer(serverId, `PUT ${messagePath}/reactions`, refusal);
    homes.answer(serverId, `POST ${DISCUSSION_HTTP_PATHS_V1.exactMessages}`, refusal);
    const attachment = await client.readAttachmentBytes({
        discussionId: discussion.id, messageId: firstMessage.id, keyContext: discussion,
        reference: { blobId, mime: 'text/plain', sizeBytes: 3, sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' },
    });
    expect.soft(attachment).toMatchObject(expected);
    const reaction = await client.mutateReaction(discussion, firstMessage.id, { operation: 'add', reaction: { kind: 'unicode', emoji: '👍' } });
    expect.soft(reaction).toMatchObject(expected);

    const { publishMountedDiscussionChanges } = await import('@/sync/domains/discussions/discussionChangeWatch');
    await act(async () => publishMountedDiscussionChanges({ serverId, accountId, changes: [
        { kind: 'discussion', entityId: discussion.id, cursor: 1, changedAt: 1,
            hint: { v: 1, discussions: true, changes: { resource: true },
                messageChanges: { latestSeq: firstMessage.seq, previousResourceCursor: 0, previous: [] } } },
    ] }));
    await vi.waitFor(() => expect(screen.findHostByTestId('session-discussion-team-sign-in-required')).not.toBeNull());
    expect(screen.getTextContent()).toContain(t('teams.entry.signInToTeam'));
});

it.each(['readable', 'deferred', 'alias', 'foreign_home', 'archived', 'missing', 'denied', 'key_unavailable', 'retired', 'phone'] as const)(
    'keeps shared Discussion navigation and cold source behavior (%s)', async mode => {
    const serverUrl = `https://cold-discussion-source-${mode}.test`;
    const serverIdentityId = `srv_cold_discussion_source_${mode}`;
    const localServerId = await homes.addHome({ name: 'Review Home', serverUrl, serverIdentityId, accountId: 'alice', currentAccount: true });
    const serverId = resolveServerProfileScopeIdForIdentifier(localServerId);
    const features = createRootLayoutFeaturesResponse({ features: { sessions: { enabled: true, conversations: { enabled: true } } } });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    homes.answer(serverId, '/v2/cursor', { body: { cursor: 0, changesFloor: 0 } });
    homes.answer(serverId, '/v2/sessions', { body: { sessions: [], nextCursor: null, hasNext: false } });
    homes.answer(serverId, '/v2/sessions/active', { body: { sessions: [], nextCursor: null, hasNext: false } });
    homes.answer(serverId, '/v2/sessions/metadata-upgrades', { body: { sessionIds: [] } });
    homes.answer(serverId, '/v2/session-organization', { body: SessionOrganizationSnapshotResponseSchema.parse({ snapshot: {
        schemaVersion: 1, version: 0, pins: [], folders: [], folderAssignments: [], tags: [], tagAssignments: [], orderEntries: [], labels: [],
    } }) });
    const sourceId = 'never-opened-source';
    let source = createPlainSessionCurrentProjectionRecordFixture({ id: sourceId,
        metadata: { name: 'Release review', path: '/release', host: 'review-box' } });
    if (mode === 'archived') source = { ...source, archivedAt: 1 };
    if (mode === 'key_unavailable') {
        const { ownerMetadata: _ownerMetadata, ...recipientSource } = source;
        source = SessionCurrentProjectionRecordV1Schema.parse({ ...recipientSource,
        encryptionMode: 'e2ee', metadata: 'unopenable-encrypted-metadata', dataEncryptionKey: null,
        share: { accessLevel: 'view', canApprovePermissions: false },
        effectiveAccess: { v: 1, level: 'view', sources: [{ kind: 'direct', shareId: 'source-share' }],
            capabilities: projectSessionAccessCapabilitiesV1({ owner: false, grants: [{ accessLevel: 'view', canApprovePermissions: false }] }) },
        });
    }
    const entered = createDeferred<void>();
    const release = createDeferred<void>();
    homes.answer(serverId, `/v2/sessions/${sourceId}`, { select: () => {
        entered.resolve();
        return { ...(['retired', 'deferred'].includes(mode) ? { respondAfter: release.promise } : {}),
            ...(mode === 'missing' ? { status: 404, body: { error: 'Session not found' } }
                : mode === 'denied' ? { status: 403, body: { error: 'forbidden' } } : { body: { session: source } }) };
    } });
    homes.answer(serverId, `/v1/sessions/${sourceId}/messages`, { body: { messages: [], hasMore: false } });
    const thread = answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    homes.answer(serverId, '/v1/discussions/committed-thread/participants', { body: DiscussionParticipantsListResponseV1Schema.parse({
        discussionId: 'committed-thread', ownerAccountId: 'alice', access: 'owner', grants: [], participants: [],
    }) });
    connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId, accountId: 'alice', request: createSessionReadBatchFetchBoundary(homes.request) });
    await prepareSessionDraftPersistenceStorage();
    const client = createDiscussionClient({ scope: { serverId, accountId: 'alice' }, availability: 'available' });
    const created = await client.create({ creationLocalId: 'cold-source-room', messageLocalId: 'cold-source-quote', title: 'Release discussion',
        anchor: { kind: 'session', sessionId: sourceId, messageId: 'exact/answer' },
        content: { v: 1, parts: [{ t: 'text', text: 'The original answer.' }] } });
    if (created.kind !== 'succeeded') throw new Error(JSON.stringify(created));
    expect(thread.stored()?.discussion.anchor).toMatchObject({ sessionId: sourceId });
    expect(getStorage().getState().sessions[sourceId]).toBeUndefined();
    expect(getStorage().getState().sessionListRowsByServerId[serverId]?.[sourceId]).toBeUndefined();
    if (mode === 'foreign_home') getStorage().setState({ sessions: { [sourceId]: createSessionFixture({ id: sourceId, serverId: 'another-home',
        metadata: { name: 'Other Home secret', path: '/other', host: 'other' } }) } });
    const screen = await renderScreen(<AppPaneProvider><SurfaceStateSizeProvider size={mode === 'phone' ? 'phone' : 'pane'}><DiscussionDetailsView target={{ kind: 'discussion', address: { serverId: mode === 'alias' ? localServerId : serverId }, discussionId: created.value.discussion.id }} active standaloneSurface={mode === 'phone'} /></SurfaceStateSizeProvider></AppPaneProvider>);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Release discussion'));
    if (mode === 'phone') {
        await vi.waitFor(() => expect(screen.findHostByTestId('session-discussion-invite')).not.toBeNull());
        expect(screen.findHostByTestId('session-discussion-header')).not.toBeNull();
        return;
    }
    try {
    // The roster is acquired when Participants opens, independently of the source Session read.
    await screen.pressByTestIdAsync('discussion-participants-toggle');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('session.collaboration.discussion.participants.invitedOnly')));
    // Who can read it stays open at the panel's foot (lab coordination-v3 c2-foot), not behind a Details row.
    await vi.waitFor(() => expect(screen.findHostByTestId('discussion-participants-share:discussion-participants-help:note:0')).not.toBeNull());
    await screen.pressByTestIdAsync('discussion-participants-done');
    await vi.waitFor(() => expect(homes.requests.some(request => new URL(request.path, serverUrl).pathname === `/v2/sessions/${sourceId}`)).toBe(true));
    await entered.promise;
    if (mode === 'deferred') {
        await flushHookEffects();
        expect(screen.findHostByTestId('session-discussion-anchor')).toBeNull();
        expect(screen.getTextContent()).not.toContain(t('session.collaboration.discussion.quote.unavailable'));
        await act(async () => { release.resolve(); });
    }
    if (mode === 'retired') {
        await act(async () => { await connection?.dispose(); connection = undefined; release.resolve(); });
        await flushHookEffects();
        expect(getStorage().getState().sessions[sourceId]).toBeUndefined();
    }
    if (['archived', 'missing', 'denied', 'key_unavailable', 'retired'].includes(mode)) {
        if (mode === 'archived') await vi.waitFor(() => expect(getStorage().getState().sessions[sourceId]?.archivedAt).toBe(1));
        if (mode === 'key_unavailable') await vi.waitFor(() => expect(getStorage().getState().sessions[sourceId]?.encryptedContentAvailability).toBe('recipient_encryption_setup_required'));
        await flushHookEffects();
        expect(screen.findHostByTestId('session-discussion-anchor')).toBeNull();
        if (mode !== 'retired') await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('session.collaboration.discussion.quote.unavailable')));
        expect(pushed).not.toHaveBeenCalled();
        return;
    }
    await vi.waitFor(() => expect(screen.findHostByTestId('session-discussion-anchor')).not.toBeNull());
    expect(screen.getTextContent()).not.toContain('Other Home secret');
    await screen.pressByTestIdAsync('session-discussion-anchor');
    expect(pushed).toHaveBeenLastCalledWith(`/session/${sourceId}/message/server%3Aexact%2Fanswer?serverId=${serverId}`);
    // This Home has no connection to ask for the Session's Runs, so their stored records are read, once.
    await vi.waitFor(() => expect(homes.requests.filter(request => request.path.includes(`/sessions/${sourceId}/messages`))).toHaveLength(1));
    if (mode === 'readable') {
        const retainedPress = screen.findHostByTestId('session-discussion-anchor')?.props.onPress;
        expect(typeof retainedPress).toBe('function');
        const opened = getStorage().getState().sessions[sourceId];
        if (!opened) throw new Error('Expected the authorized cold source to be hydrated');
        await act(async () => { getStorage().getState().applySessions([{ ...opened, archivedAt: 2 }]); });
        expect(screen.findHostByTestId('session-discussion-anchor')).toBeNull();
        pushed.mockClear();
        await act(async () => { retainedPress(); });
        expect(pushed).not.toHaveBeenCalled();
    }
    } finally { release.resolve(); }
});
