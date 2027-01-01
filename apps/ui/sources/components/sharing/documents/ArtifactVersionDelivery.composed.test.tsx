import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { DISCUSSION_REVIEWED_AUDIENCE_HEADER_V1 } from '@happier-dev/protocol/discussions/participants';
import { deriveDiscussionIdV1 } from '@happier-dev/protocol/discussions/sealedIdentityV1';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { shareArtifactFrom } from '@/components/artifacts/useArtifactOperations';
import { readPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Modal, ModalProvider } from '@/modal';
import { t } from '@/text';

const navigation = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: navigation }).module;
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ renderCustomModals: true }).module;
});

const accountId = 'keeper';
let dispose: (() => Promise<void>) | undefined;
afterEach(async () => {
    Modal.hideAll();
    await standardCleanup();
    await dispose?.();
    dispose = undefined;
    retirePresentationNotice();
    navigation.push.mockReset();
});

const firstMessage = { id: 'first', localId: 'first', seq: 1, authorAccountId: accountId, accountActor: { v: 1, accountId, profile: null }, producerV1: null,
    content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Hello' }] } }, createdAt: 1 };
const discussionRow = { id: 'shop-crew', ownerAccountId: accountId, encryptionMode: 'plain', anchor: null, access: 'owner', keyReadiness: true, dataEncryptionKey: null,
    creationLocalId: 'crew', titleContent: { t: 'plain', v: { v: 1, title: 'Shop crew' } }, latestMessage: firstMessage,
    messageSeq: 1, lastReadSeq: 1, unreadCount: 0, unreadMentionCount: 0, recentAuthorAccountIds: [accountId], archivedAt: null,
    capabilities: { postMessages: true, rename: true, archive: true, restore: false, askAgent: false, sendToSession: false, manageAccess: true, leave: false } };

/** Version 2 is on screen, 3 is the newest; then the window is opened from the document's own Share. */
async function openVersionTwo(url: string) {
    const features = createRootLayoutFeaturesResponse();
    if (!tryWriteServerEnabledBitInPlace(features, 'sessions.conversations', true)) throw new Error('No Conversations feature');
    const answers = { archived: false };
    const messages: unknown[] = [];
    const started: Readonly<{ participants: unknown; content: unknown }>[] = [];
    const home = await createPlainArtifactHomeFixture(url, { accountId, currentAccount: true, serverFeatures: features, handleRequest: async (path, init) => {
        const { pathname } = new URL(path, url);
        const posted = init?.method === 'POST' ? JSON.parse(String(init.body)) : null;
        if (pathname === '/v1/artifacts/report/revisions/2') return Response.json({
            bodyVersion: 2, body: encodePlainArtifactStoredContent({ body: 'Two customers replied.' }), createdAt: 2, sizeBytes: 11 });
        if (pathname === '/v1/artifact-signed-in-links') return !posted ? Response.json({ publicShares: [] })
            : Response.json({ publicShare: { id: 'link', subject: { kind: 'artifact', id: posted.artifactId }, audience: 'signed_in', expiresAt: null,
                maxUses: null, useCount: 0, isConsentRequired: false, createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' }, viewerOrigin: 'https://public.example.test' });
        if (pathname === '/v1/user/search') return Response.json({ nextCursor: null, users: [{ id: 'sam', firstName: 'Sam', lastName: null,
            username: 'sam', avatar: null, bio: null, status: 'friend', publicKey: null }] });
        if (pathname === '/v1/discussions' && !posted) return Response.json({ discussions: [discussionRow], nextCursor: null });
        if (pathname === '/v1/discussions') {
            const { creationLocalId, titleContent, participants, firstMessage: { localId, content } } = posted;
            started.push({ participants, content });
            const id = deriveDiscussionIdV1({ createdByAccountId: accountId, creationLocalId })!;
            const latestMessage = { ...firstMessage, localId, content };
            return Response.json({ firstMessage: { ...latestMessage, discussionId: id, mentionedAccountIds: [] },
                discussion: { ...discussionRow, id, creationLocalId, titleContent, latestMessage } });
        }
        if (pathname === '/v1/discussions/shop-crew') return Response.json({ discussion: discussionRow });
        if (pathname === '/v1/discussions/shop-crew/participants') {
            const reviewed = new Headers(init?.headers).get(DISCUSSION_REVIEWED_AUDIENCE_HEADER_V1);
            return Response.json({ discussionId: 'shop-crew', ownerAccountId: accountId, access: 'owner', participants: [],
                grants: [{ principal: { kind: 'account', accountId: 'sam' }, accessLevel: 'view', createdAt: 1, createdByAccountId: accountId, display: { name: 'Sam' } }],
                audiencePreview: { reviewedAudience: 'sam', ...(reviewed ? { matchesReviewedAudience: reviewed === 'sam' } : {}), homeReadable: true,
                    hasUnnamedReaders: false, includesFutureTeamMembers: false, namedReaders: [{ accountId: 'sam', name: 'Sam' }] } });
        }
        if (pathname === '/v1/discussions/shop-crew/messages') {
            if (!posted) return Response.json({ messages: [], messageSeq: 1, hasMoreOlder: false });
            if (answers.archived) return Response.json({ error: 'discussion_archived' }, { status: 409 });
            messages.push(posted.content);
            return Response.json({ message: { ...firstMessage, id: 'posted', discussionId: 'shop-crew', seq: 2, localId: posted.localId, content: posted.content, mentionedAccountIds: [] }, messageSeq: 2 });
        }
        return null;
    } });
    dispose = () => home.dispose();
    const store = (title: string, text: string, version: number) => home.boundary.replaceStoredRow({ id: 'report', ownerAccountId: accountId, access: 'owner',
        encryptionMode: 'plain', publicAudience: 'none', header: encodePlainArtifactStoredContent({ title, kind: 'markdown' }), headerVersion: version,
        body: encodePlainArtifactStoredContent({ body: text }), bodyVersion: version, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: version, createdAt: 1, updatedAt: version });
    store('Customer update', 'Nine customers replied.', 3);
    const document = { id: 'report', title: 'Customer update', header: { title: 'Customer update', kind: 'markdown' }, headerVersion: 3, access: 'owner' as const,
        isDecrypted: true as const, seq: 3, createdAt: 1, updatedAt: 3 };
    const screen = await renderScreen(<ModalProvider />);
    await act(async () => shareArtifactFrom({ serverId: home.home.id, accountId }, { ...document, revision: { headerVersion: 3, bodyVersion: 3 } }, undefined,
        { ...document, bodyVersion: 2, body: 'Two customers replied.' }));
    expect(screen.getTextContent()).toContain('Two customers replied.');
    // Somebody goes on writing, and renames it, while the window is open.
    store('Customer update, final', 'Twelve customers replied.', 4);
    const copies = () => home.boundary.list().filter(row => row.id !== 'report').map(row => ({ id: row.id, text: home.boundary.readPlainBody(row.id),
        title: (decodePlainArtifactStoredContent(row.header) as { title?: string }).title, readers: home.boundary.readGrants(row.id).map(grant => grant.principal) }));
    const menu = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'document-share-version.where.menu')!;
    const choose = async (id: string) => {
        await vi.waitFor(() => expect(menu()?.props.items.some((row: { id: string }) => row.id === id)).toBe(true));
        await act(async () => menu().props.onSelect(id));
    };
    return { screen, home, answers, messages, started, copies, menu, choose };
}

const sam = { kind: 'account', accountId: 'sam' };

it('gives out the version on screen, also when the document changed while the window was open', async () => {
    const { screen, copies } = await openVersionTwo('https://version-link.test');
    const link = () => screen.find(node => node.props.testID === 'document-share-version:document-share-signed-in-link' && typeof node.props.onValueChange === 'function');
    await vi.waitFor(() => expect(link().props.disabled).toBeFalsy());
    await act(async () => { link().props.onValueChange(true); });
    await screen.pressByTestIdAsync('document-share-submit');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('shareSheet.documents.version.shared')));
    expect(copies()).toEqual([expect.objectContaining({ text: 'Two customers replied.', title: 'Customer update' })]);
});

it('posts that version into a Discussion, and a refused post goes on with the copy its readers have', async () => {
    const { screen, home, answers, messages, copies, menu, choose } = await openVersionTwo('https://version-discussion.test');
    await choose('shop-crew');
    expect(menu().props.items.map((row: { title: string }) => row.title)).toEqual(['People or a link', 'Shop crew', 'A message to Sam']);
    await vi.waitFor(() => expect(screen.findByTestId('document-share-send')?.props.disabled).toBe(false));
    const words = screen.getTextContent();
    for (const said of ['own copy of version 2', 'Visible to Sam', 'Everybody in Shop crew sees it']) expect(words).toContain(said);
    expect(copies()).toEqual([]);

    answers.archived = true;
    await screen.pressByTestIdAsync('document-share-send');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(`${t('session.collaboration.discussion.archivedNotice')} People in Shop crew can open the copy already`));
    const [copy] = copies();
    expect(messages).toEqual([]);

    answers.archived = false;
    await vi.waitFor(() => expect(screen.findByTestId('document-share-send')?.props.disabled).toBe(false));
    await screen.pressByTestIdAsync('document-share-send');
    await vi.waitFor(() => expect(readPresentationNotice()).toMatchObject({ severity: 'info', message: 'Version 2 is in Shop crew' }));
    expect(copies()).toEqual([{ id: copy!.id, text: 'Two customers replied.', title: 'Customer update', readers: [sam] }]);
    expect(messages).toHaveLength(1);
    expect(JSON.stringify(messages)).toContain(copy!.id);
    expect(JSON.stringify(messages)).not.toContain('report');
    expect(home.boundary.readGrants('report')).toEqual([]);
    expect(screen.findByTestId('document-share-send')).toBeNull();
    readPresentationNotice()!.action!.run();
    expect(String(navigation.push.mock.calls[0]?.[0])).toContain('shop-crew');
});

it('sends that version to one person as a message, and keeps whom it was going to before', async () => {
    const { screen, started, copies, choose } = await openVersionTwo('https://version-person.test');
    const link = () => screen.find(node => node.props.testID === 'document-share-version:document-share-signed-in-link' && typeof node.props.onValueChange === 'function');
    await vi.waitFor(() => expect(link().props.disabled).toBeFalsy());
    await act(async () => { link().props.onValueChange(true); });
    await choose('person:sam');
    await choose('only-you');
    expect(link().props.value).toBe(true);
    expect(screen.findByTestId('document-share-send')).toBeNull();
    await choose('person:sam');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Only Sam sees it'));
    await screen.pressByTestIdAsync('document-share-send');
    await vi.waitFor(() => expect(readPresentationNotice()).toMatchObject({ message: 'Version 2 went to Sam' }));
    const [copy] = copies();
    expect(copies()).toEqual([{ id: copy!.id, text: 'Two customers replied.', title: 'Customer update', readers: [sam] }]);
    expect(started).toEqual([{ participants: [sam], content: expect.anything() }]);
    expect(JSON.stringify(started)).toContain(copy!.id);
});
