import * as React from 'react';
import { act } from 'react-test-renderer';
import tweetnacl from 'tweetnacl';
import { afterEach, expect, it, vi } from 'vitest';
import { TaskAccessGrantsListResponseV1Schema, TaskResourcesListResponseV1Schema, TaskResourceV1Schema } from '@happier-dev/protocol/actions/internalTaskActions';
import {
    DiscussionCreateRequestV1Schema, DiscussionCreateResponseV1Schema, DiscussionPostRequestV1Schema, DiscussionPostResponseV1Schema,
    type DiscussionCreateResponseV1,
} from '@happier-dev/protocol/discussions/api';
import { DISCUSSION_REVIEWED_AUDIENCE_HEADER_V1, DiscussionAudiencePreviewV1Schema } from '@happier-dev/protocol/discussions/participants';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { TriageEntryRefV1Schema, buildTriageEntryPageV1 } from '@happier-dev/triage-protocol/v1';

import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginPageRoute';
import { renderScreen } from '@/dev/testkit';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { encodeBase64 } from '@/encryption/base64';
import { t } from '@/text';
import { ArtifactVersionShareChoice } from './ArtifactVersionShare';

const navigation = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: navigation }).module;
});
// Vitest substitutes Metro's lazy loader. The mounted Actions run normally.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
    return { ...original, createFrontDoorActionExecute: createFrontDoorActionExecuteForVitest(original) };
});

const me = 'artifact-account';
const keys = tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(5));
const header = { title: 'Checkout report', kind: 'markdown' };
let fixture: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
afterEach(async () => { await fixture?.dispose(); fixture = undefined; navigation.push.mockReset(); });

type TaskRow = Readonly<{ taskId: string; ownerAccountId: string; title: string; responsible: string }>;
const own: TaskRow = { taskId: 'mine', ownerAccountId: me, title: 'My own list', responsible: me };
const elsewhere: TaskRow = { taskId: 'other', ownerAccountId: 'sarah', title: 'Somebody else does it', responsible: 'mira' };
const given: TaskRow = { taskId: 'task-7', ownerAccountId: 'sarah', title: 'Checkout figures', responsible: me };

/** Tasks, their readers and Discussions over the Home's HTTP; the document store is the shared fixture's. */
async function openSheet(tasks: readonly TaskRow[], people: Readonly<{
    closedTo?: readonly string[];
    /** The Session whose Agent made this version; absent, the person wrote it by hand. */
    madeBy?: string;
    tasksDown?: boolean;
    discussionReaders?: readonly Readonly<{ accountId: string; name: string }>[];
    audienceFailure?: 'Discussion' | 'Task grants' | 'missing preview' | 'discussion_archived' | 'discussion_publication_read_only';
}> = {}) {
    const home = {
        taskReads: 0, tasksDown: people.tasksDown === true, responsible: undefined as string | undefined, losesAnswer: false, refusesPost: false,
        readersWait: undefined as Promise<void> | undefined, copiesAtPost: 0, posts: [] as string[], postReceipts: [] as (string | undefined)[],
        audienceFailure: people.audienceFailure,
        namedReaders: people.discussionReaders ?? [{ accountId: 'sarah', name: 'Sarah' }, { accountId: 'mira', name: 'Mira' }],
        stored: undefined as DiscussionCreateResponseV1 | undefined,
    };
    const receipt = () => home.namedReaders.map(reader => reader.accountId).join(',');
    const message = (input: Pick<DiscussionCreateResponseV1['firstMessage'], 'localId' | 'content' | 'mentionedAccountIds'>, seq: number) => ({
        localId: input.localId, content: input.content, mentionedAccountIds: input.mentionedAccountIds,
        id: `message-${seq}`, discussionId: 'activity', seq, authorAccountId: me,
        accountActor: { v: 1 as const, accountId: me, profile: null }, producerV1: null, createdAt: 10 + seq,
    });
    const creation = (body: Pick<DiscussionCreateResponseV1['discussion'], 'creationLocalId' | 'titleContent'> & {
        anchor?: DiscussionCreateResponseV1['discussion']['anchor'];
    }, firstMessage: DiscussionCreateResponseV1['firstMessage']) => {
        const { discussionId: _id, mentionedAccountIds: _mentions, ...latestMessage } = firstMessage;
        return DiscussionCreateResponseV1Schema.parse({ discussion: { id: 'activity', ownerAccountId: 'sarah', encryptionMode: 'plain',
            anchor: body.anchor ?? null, access: 'edit', keyReadiness: true, dataEncryptionKey: null, creationLocalId: body.creationLocalId,
            titleContent: body.titleContent, latestMessage, messageSeq: 1, lastReadSeq: 1, unreadCount: 0, unreadMentionCount: 0,
            recentAuthorAccountIds: [me], archivedAt: null, capabilities: { postMessages: true, rename: false, archive: false, restore: false,
                askAgent: false, sendToSession: false, manageAccess: false, leave: false } }, firstMessage });
    };
    const messages: DiscussionCreateResponseV1['firstMessage'][] = [];
    if (people.discussionReaders) {
        home.stored = creation({
            anchor: { kind: 'task', entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(given.taskId, given.ownerAccountId) } },
            creationLocalId: 'original-activity', titleContent: { t: 'plain', v: { v: 1, title: 'Checkout figures' } },
        }, message({ localId: 'original-message', content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Ready to review.' }] } },
            mentionedAccountIds: [] }, 1));
        messages.push(home.stored.firstMessage);
    }
    const row = (task: TaskRow) => TaskResourceV1Schema.parse({ ownerAccountId: task.ownerAccountId, taskId: task.taskId,
        ownerDisplayName: task.ownerAccountId === me ? null : 'Sarah', access: task.ownerAccountId === me ? 'owner' : 'edit',
        encryptionMode: 'plain', encryptedDataKey: null, version: 1,
        content: { t: 'plain', v: { id: task.taskId, title: task.title, done: false, createdAt: 1, updatedAt: 1, owner: home.responsible ?? task.responsible } } });
    const store = fixture = await createPlainArtifactHomeFixture('https://return-version.test', { ...(people.closedTo ? { credentials: { token: createAccountTokenForTests(me), encryption: {
        publicKey: encodeBase64(keys.publicKey), machineKey: encodeBase64(keys.secretKey) } } } : {}), serverFeatures: createRootLayoutFeaturesResponse(), handleRequest: async (path, init) => {
        const url = new URL(path, 'https://return-version.test');
        const method = init?.method ?? 'GET';
        if (path === '/v1/artifacts/report/revisions/2') return Response.json({
            bodyVersion: 2, body: encodePlainArtifactStoredContent({ body: 'Two customers replied.' }), createdAt: 2, sizeBytes: 11 });
        if (path.startsWith('/v1/artifact-signed-in-links?')) return Response.json({ publicShares: [] });
        if (url.pathname === '/v1/kv/bulk') return Response.json({ values: [] });
        if (url.pathname === '/v1/kv') return Response.json({ items: [] });
        const person = /^\/v1\/user\/([^/]+)$/.exec(url.pathname)?.[1];
        if (person) return Response.json({ user: { id: person, firstName: person, lastName: null, avatar: null, username: person, bio: null, status: 'friend', publicKey: null,
            recipientEnvelopeReadiness: people.closedTo?.includes(person) ? { status: 'unavailable', reason: 'plain_account' } : { status: 'available' } } });
        if (url.pathname === '/v1/tasks' && home.tasksDown) return Response.json({ error: 'unavailable' }, { status: 503 });
        if (url.pathname === '/v1/tasks') home.taskReads += 1;
        if (url.pathname === '/v1/tasks') return Response.json(TaskResourcesListResponseV1Schema.parse({ tasks: tasks.map(row) }));
        for (const task of tasks) {
            const base = `/v1/tasks/${task.ownerAccountId}/${task.taskId}`;
            if (url.pathname === base) return Response.json(row(task));
            if (url.pathname === `${base}/grants`) await home.readersWait;
            if (url.pathname === `${base}/grants` && home.audienceFailure === 'Task grants') {
                return Response.json({ error: 'unavailable' }, { status: 503 });
            }
            if (url.pathname === `${base}/grants`) return Response.json(TaskAccessGrantsListResponseV1Schema.parse({
                ownerAccountId: task.ownerAccountId, taskId: task.taskId, access: 'edit', grants: [
                    { principal: { kind: 'account', accountId: me }, accessLevel: 'edit', createdByAccountId: 'sarah', createdAt: 1, display: { name: null } },
                    { principal: { kind: 'account', accountId: 'mira' }, accessLevel: 'view', createdByAccountId: 'sarah', createdAt: 1, display: { name: 'Mira' } }] }));
        }
        if (url.pathname === '/v1/discussions/task-audience' && method === 'GET') {
            if (home.audienceFailure === 'Discussion') return Response.json({ error: 'unavailable' }, { status: 503 });
            if (home.audienceFailure?.startsWith('discussion_')) return Response.json({ error: home.audienceFailure }, { status: 409 });
            const anchor = TriageEntryRefV1Schema.parse(JSON.parse(url.searchParams.get('anchorTask') ?? 'null'));
            const task = tasks.find(candidate => {
                const expected = TriageEntryRefV1Schema.parse({ source: INTERNAL_TASK_SOURCE_V1,
                    ...internalTaskLocalRefV1(candidate.taskId, candidate.ownerAccountId) });
                return JSON.stringify(anchor) === JSON.stringify(expected);
            });
            if (!task) return Response.json({ error: 'task_not_found' }, { status: 404 });
            const reviewed = new Headers(init?.headers).get(DISCUSSION_REVIEWED_AUDIENCE_HEADER_V1);
            if (home.audienceFailure === 'missing preview') return Response.json({});
            return Response.json(DiscussionAudiencePreviewV1Schema.parse({
                reviewedAudience: receipt(), ...(reviewed === null ? {} : { matchesReviewedAudience: reviewed === receipt() }),
                namedReaders: home.namedReaders, homeReadable: true, hasUnnamedReaders: false, includesFutureTeamMembers: false,
            }));
        }
        if (url.pathname === '/v1/discussions' && method === 'GET') {
            const wanted = url.searchParams.get('creationLocalId');
            const hit = home.stored && (!wanted || wanted === home.stored.discussion.creationLocalId);
            return Response.json({ discussions: hit ? [home.stored!.discussion] : [], nextCursor: null });
        }
        if (url.pathname === '/v1/discussions' && method === 'POST') {
            const body = DiscussionCreateRequestV1Schema.parse(JSON.parse(String(init?.body)));
            if (home.refusesPost) return Response.json({ error: 'discussion_archived' }, { status: 409 });
            const reviewed = body.firstMessage.reviewedAudience;
            if (reviewed && reviewed !== receipt()) return Response.json({ error: 'discussion_audience_changed' }, { status: 409 });
            if (body.firstMessage.returnedEdition) {
                const { artifactId, recipients } = body.firstMessage.returnedEdition;
                for (const principal of recipients) await store.boundary.handle(`/v1/artifacts/${artifactId}/access/grants`, {
                    method: 'PUT', body: JSON.stringify({ artifactId, principal, accessLevel: 'view' }),
                });
            }
            home.postReceipts.push(reviewed);
            home.posts.push(JSON.stringify(body.firstMessage.content));
            home.copiesAtPost = store.boundary.list().length - 1;
            home.stored = creation(body, message(body.firstMessage, 1));
            messages.push(home.stored.firstMessage);
            if (home.losesAnswer) throw new TypeError('answer lost after the post');
            return Response.json(home.stored);
        }
        if (home.stored && url.pathname === '/v1/discussions/activity') return Response.json({ discussion: home.stored.discussion });
        if (home.stored && url.pathname === '/v1/discussions/activity/messages') {
            if (method === 'POST') {
                const body = DiscussionPostRequestV1Schema.parse(JSON.parse(String(init?.body)));
                if (body.reviewedAudience && body.reviewedAudience !== receipt()) {
                    return Response.json({ error: 'discussion_audience_changed' }, { status: 409 });
                }
                if (body.returnedEdition) {
                    const { artifactId, recipients } = body.returnedEdition;
                    for (const principal of recipients) await store.boundary.handle(`/v1/artifacts/${artifactId}/access/grants`, {
                        method: 'PUT', body: JSON.stringify({ artifactId, principal, accessLevel: 'view' }),
                    });
                }
                home.postReceipts.push(body.reviewedAudience);
                home.posts.push(JSON.stringify(body.content));
                home.copiesAtPost = store.boundary.list().length - 1;
                const posted = message(body, messages.length + 1);
                messages.push(posted);
                if (home.losesAnswer) throw new TypeError('answer lost after the post');
                return Response.json(DiscussionPostResponseV1Schema.parse({ message: posted, messageSeq: messages.length }));
            }
            const localId = url.searchParams.get('localId');
            return Response.json({ messageSeq: messages.length, hasMoreOlder: false,
                messages: localId ? messages.filter(row => row.localId === localId) : messages });
        }
        return null;
    } });
    store.boundary.replaceStoredRow({ id: 'report', ownerAccountId: me, access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
        header: encodePlainArtifactStoredContent(header), headerVersion: 1, body: encodePlainArtifactStoredContent({ body: 'Nine customers replied.' }),
        bodyVersion: 3, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: 3, createdAt: 1, updatedAt: 3 });
    const screen = await renderScreen(<ArtifactVersionShareChoice kind="markdown" scope={{ serverId: store.home.id, accountId: me }} onRequestClose={() => {}}
        onSubjectChange={() => {}} version={{ artifact: { id: 'report', title: header.title, headerVersion: 1, header,
            ...(people.madeBy ? { provenance: { savedBy: { kind: 'agent', accountId: me, sessionId: people.madeBy } } } : {}) }, bodyVersion: 2,
            body: 'Two customers replied.', latest: true }}>{null}</ArtifactVersionShareChoice>);
    const copies = () => store.boundary.list().filter(stored => stored.id !== 'report').map(stored => stored.id);
    return { home, store, screen, copies };
}

it('returns the chosen version to a colleague’s Task, and shares nothing while somebody else is Responsible', async () => {
    const { home, store, screen, copies } = await openSheet([own, elsewhere, given]);
    const submit = () => screen.find(node => node.props.testID === 'document-share-submit' && typeof node.props.onPress === 'function');
    await waitForHomeGovernance(() => expect(screen.findByTestId('document-share:subject:task')).toBeTruthy());
    await screen.pressByTestIdAsync('document-share:subject:task');
    // The one Task is chosen already, with everybody who will read it; a sentence is still needed.
    const promised = t('sessionWork.cameBack.toTask.willRead', { names: 'Sarah and Mira', count: 2 });
    // Who can open it now is only its owner. The others stand apart until they really can.
    const beforeAccess = () => {
        const shown = screen.getTextContent();
        const [has, gains, sarah] = [t('shareSheet.whoHasAccess'), t('shareSheet.folders.moveOut.gains'), 'Sarah'].map(words => shown.lastIndexOf(words));
        expect(has).toBeGreaterThan(-1);
        expect(gains).toBeGreaterThan(has!);
        expect(sarah).toBeGreaterThan(gains!);
        expect(shown).toContain(promised);
        expect(shown).toContain(t('session.collaboration.discussion.reviewedAudience.visibleTo', { who: 'Sarah and Mira' }));
    };
    await waitForHomeGovernance(beforeAccess);
    expect(screen.getTextContent()).toContain('Checkout figures');
    expect(submit().props.disabled).toBe(true);
    await act(async () => { screen.changeTextByTestId('document-return:words', 'The drop starts on step two.'); });
    expect(submit().props.disabled).toBeFalsy();

    // Given to somebody else meanwhile: what is written stays, and sending it says why it can't go there.
    home.responsible = 'mira';
    const reads = home.taskReads;
    await act(async () => { publishHomeAccountChange(store.home.id, [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1]); });
    await waitForHomeGovernance(() => expect(home.taskReads).toBeGreaterThan(reads));
    await screen.pressByTestIdAsync('document-share-submit');
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('sessionWork.cameBack.toTask.givenAway')));
    expect(copies()).toEqual([]);
    expect(home.posts).toEqual([]);
    beforeAccess();
    expect(screen.find(node => node.props.testID === 'document-return:words' && 'value' in node.props).props.value).toBe('The drop starts on step two.');

    // Responsible again, but the Home's answer is lost: sending again finishes the same return.
    home.responsible = me;
    home.losesAnswer = true;
    await screen.pressByTestIdAsync('document-share-submit');
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('sessionWork.cameBack.toTask.unknown')));
    home.namedReaders = [...home.namedReaders, { accountId: 'lena', name: 'Lena' }];
    home.audienceFailure = 'Discussion';
    await screen.pressByTestIdAsync('document-share-submit');
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('sessionWork.cameBack.toTask.done', { title: 'Checkout figures' })));
    expect(home.postReceipts).toEqual(['sarah,mira']);
    expect(screen.getTextContent()).not.toContain(t('shareSheet.folders.moveOut.gains'));
    expect(home.posts).toHaveLength(1);
    expect(home.posts[0]).toContain('The drop starts on step two.');
    expect(home.copiesAtPost).toBe(1);
    expect(copies()).toHaveLength(1);
    expect(store.boundary.readPlainBody(copies()[0]!)).toBe('Two customers replied.');

    await screen.pressByTestIdAsync('document-return:open-task');
    expect(navigation.push).toHaveBeenLastCalledWith(buildPluginAppPageRoutePath(buildTriageEntryPageV1({
        source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('task-7', 'sarah') })));
    await screen.unmount();
});

it('keeps the field the person types in while the Task’s readers are still being read', async () => {
    const { home, screen } = await openSheet([given]);
    let answer = () => {};
    home.readersWait = new Promise(resolve => { answer = resolve; });
    await waitForHomeGovernance(() => expect(screen.findByTestId('document-share:subject:task')).toBeTruthy());
    await screen.pressByTestIdAsync('document-share:subject:task');
    const field = () => screen.find(node => node.props.testID === 'document-return:words' && 'value' in node.props);
    const first = field();
    await act(async () => { answer(); });
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('sessionWork.cameBack.toTask.willRead', { names: 'Sarah and Mira', count: 2 })));
    // The same input: a new one would drop the focus and whatever is typed next.
    expect(field() === first).toBe(true);
    await screen.unmount();
});

it('keeps the copy private after Home refuses the post, and finishes with that same copy', async () => {
    const { home, store, screen, copies } = await openSheet([given]);
    const submitLabel = () => screen.getTextContent(screen.findByTestId('document-share-submit')!);
    await waitForHomeGovernance(() => expect(screen.findByTestId('document-share:subject:task')).toBeTruthy());
    await screen.pressByTestIdAsync('document-share:subject:task');
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('sessionWork.cameBack.toTask.willRead', { names: 'Sarah and Mira', count: 2 })));
    await act(async () => { screen.changeTextByTestId('document-return:words', 'The drop starts on step two.'); });
    expect(screen.findByTestId('document-share:version-open')).toBeFalsy();

    home.refusesPost = true;
    await screen.pressByTestIdAsync('document-share-submit');
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('shareSheet.documents.version.saved')));
    expect(screen.findByTestId('document-share:version-open')).toBeTruthy();
    expect(screen.getTextContent()).toContain(t('sessionWork.cameBack.toTask.willRead', { names: 'Sarah and Mira', count: 2 }));
    expect(store.boundary.readGrants(copies()[0]!)).toEqual([]);
    expect(home.posts).toEqual([]);
    expect(submitLabel()).toContain(t('common.retry'));
    expect(screen.getTextContent(screen.findByTestId('document-share-error')!)).toContain(t('sessionWork.cameBack.toTask.failed'));
    expect(copies()).toHaveLength(1);

    // Other words are another post, never another copy.
    home.refusesPost = false;
    await act(async () => { screen.changeTextByTestId('document-return:words', 'It starts on step three.'); });
    await screen.pressByTestIdAsync('document-share-submit');
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('sessionWork.cameBack.toTask.done', { title: 'Checkout figures' })));
    expect(home.posts).toHaveLength(1);
    expect(home.posts[0]).toContain('It starts on step three.');
    expect(home.posts[0]).toContain(copies()[0]!);
    expect(copies()).toHaveLength(1);
    await screen.unmount();
});

it('offers no return without a colleague’s Task to return to, and asks which when there are several', async () => {
    const none = await openSheet([own, elsewhere]);
    await waitForHomeGovernance(() => expect(none.store.requests.map(request => request.path)).toContainEqual(expect.stringMatching(/^\/v1\/tasks(\?|$)/)));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(none.screen.findByTestId('document-share:subject:version')).toBeTruthy();
    expect(none.screen.findByTestId('document-share:subject:task')).toBeFalsy();
    await none.screen.unmount();
    await fixture?.dispose();

    const several = await openSheet([given, { ...given, taskId: 'task-8', title: 'Refund wording' }]);
    await waitForHomeGovernance(() => expect(several.screen.findByTestId('document-share:subject:task')).toBeTruthy());
    await several.screen.pressByTestIdAsync('document-share:subject:task');
    expect(several.screen.getTextContent()).toContain(t('sessionWork.cameBack.toTask.chooseTask'));
    await several.screen.unmount();
});

const closed = () => t('shareSheet.tasks.readiness.homeManaged');
const howOften = (text: string, words: string) => text.split(words).length - 1;

it('says before Return who can’t open an encrypted copy, and names only the others as readers', async () => {
    const { screen } = await openSheet([given], { closedTo: ['mira'] });
    await waitForHomeGovernance(() => expect(screen.findByTestId('document-share:subject:task')).toBeTruthy());
    await screen.pressByTestIdAsync('document-share:subject:task');
    await waitForHomeGovernance(() => expect(howOften(screen.getTextContent(), closed())).toBe(1));
    const said = screen.getTextContent(screen.findByTestId('document-return:readers')!);
    expect(said).toContain(t('sessionWork.cameBack.toTask.cantOpen', { names: 'Mira', count: 1 }));
    expect(said).toContain(t('sessionWork.cameBack.toTask.willRead', { names: 'Sarah', count: 1 }));
    // No question and no block: with the words, it can go.
    await act(async () => { screen.changeTextByTestId('document-return:words', 'The drop starts on step two.'); });
    expect(screen.find(node => node.props.testID === 'document-share-submit' && typeof node.props.onPress === 'function').props.disabled).toBeFalsy();
    await screen.unmount();
});

it.each(['by hand', 'by a Session'] as const)('names nobody as a reader when nobody can open the copy, for a version made %s', async made => {
    const { screen } = await openSheet([given], { closedTo: ['mira', 'sarah'], ...(made === 'by a Session' ? { madeBy: 'own-session' } : {}) });
    await waitForHomeGovernance(() => expect(screen.findByTestId('document-share:subject:task')).toBeTruthy());
    await screen.pressByTestIdAsync('document-share:subject:task');
    await waitForHomeGovernance(() => expect(howOften(screen.getTextContent(), closed())).toBe(2));
    expect(screen.getTextContent(screen.findByTestId('document-return:readers')!)).toBe(
        [t('sessionWork.cameBack.toTask.cantOpen', { names: 'Sarah and Mira', count: 2 }),
            ...(made === 'by a Session' ? [t('sessionWork.cameBack.toTask.ownBody')] : [])].join(' '));
    await screen.unmount();
});

it.each(['the Home is back', 'Retry is pressed'] as const)('reads the Tasks again after a failed read once %s', async how => {
    const { home, store, screen } = await openSheet([given], { tasksDown: true });
    await waitForHomeGovernance(() => expect(screen.findByTestId('document-share:tasks-failed')).toBeTruthy());
    expect(screen.findByTestId('document-share:subject:task')).toBeFalsy();
    // Still down: the notice stays, with nothing in between.
    await screen.pressByTestIdAsync('document-share:tasks-retry');
    expect(screen.findByTestId('document-share:tasks-failed')).toBeTruthy();
    home.tasksDown = false;
    if (how === 'Retry is pressed') await screen.pressByTestIdAsync('document-share:tasks-retry');
    else await act(async () => { publishHomeAccountChange(store.home.id, undefined, { source: 'connected', changesCatchUp: true, firstConnect: true }); });
    await waitForHomeGovernance(() => expect(screen.findByTestId('document-share:subject:task')).toBeTruthy());
    expect(screen.findByTestId('document-share:tasks-failed')).toBeFalsy();
    await screen.unmount();
});

it('offers the way back once a Task becomes the person’s while the sheet is open', async () => {
    const { home, store, screen } = await openSheet([elsewhere]);
    await waitForHomeGovernance(() => expect(home.taskReads).toBeGreaterThan(0));
    expect(screen.findByTestId('document-share:subject:task')).toBeFalsy();
    home.responsible = me;
    await act(async () => { publishHomeAccountChange(store.home.id, [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1]); });
    await waitForHomeGovernance(() => expect(screen.findByTestId('document-share:subject:task')).toBeTruthy());
    await screen.unmount();
});

it('shows who reads the Discussion alongside the copy recipients and preserves the draft when the Discussion grows', async () => {
    const { home, screen, copies } = await openSheet([given], {
        discussionReaders: [{ accountId: 'lena', name: 'Lena' }, { accountId: 'sarah', name: 'Sarah' }],
    });
    const submit = () => screen.find(node => node.props.testID === 'document-share-submit' && typeof node.props.onPress === 'function');
    const words = 'The drop starts on step two.';
    const visibleTo = (who: string) => t('session.collaboration.discussion.reviewedAudience.visibleTo', { who });
    const versionReaders = t('sessionWork.cameBack.toTask.willRead', { names: 'Sarah and Mira', count: 2 });
    await waitForHomeGovernance(() => expect(screen.findByTestId('document-share:subject:task')).toBeTruthy());
    await screen.pressByTestIdAsync('document-share:subject:task');
    await waitForHomeGovernance(() => {
        expect(screen.getTextContent()).toContain(visibleTo('Lena and Sarah'));
        expect(screen.getTextContent()).toContain(versionReaders);
    });
    await act(async () => { screen.changeTextByTestId('document-return:words', words); });
    expect(submit().props.disabled).toBeFalsy();

    home.namedReaders = [...home.namedReaders, { accountId: 'nia', name: 'Nia' }];
    await screen.pressByTestIdAsync('document-share-submit');
    await waitForHomeGovernance(() => {
        expect(screen.getTextContent()).toContain(t('session.collaboration.discussion.reviewedAudience.changed'));
        expect(screen.getTextContent()).toContain(visibleTo('Lena, Sarah, and Nia'));
    });
    expect(home.posts).toHaveLength(0);
    expect(copies()).toHaveLength(0);
    expect(screen.find(node => node.props.testID === 'document-return:words' && 'value' in node.props).props.value).toBe(words);
    expect(screen.getTextContent()).toContain(versionReaders);

    expect(submit().props.disabled).toBeFalsy();
    await screen.pressByTestIdAsync('document-share-submit');
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('sessionWork.cameBack.toTask.done', { title: 'Checkout figures' })));
    expect(home.posts).toHaveLength(1);
    expect(home.posts[0]).toContain(words);
    expect(home.postReceipts).toEqual(['lena,sarah,nia']);
    expect(copies()).toHaveLength(1);
    await screen.unmount();
});

it.each(['Discussion', 'missing preview'] as const)('holds the return while the readers cannot be checked (%s)', async audienceFailure => {
    const { home, screen, copies } = await openSheet([given], { audienceFailure });
    const submit = () => screen.find(node => node.props.testID === 'document-share-submit' && typeof node.props.onPress === 'function');
    await waitForHomeGovernance(() => expect(screen.findByTestId('document-share:subject:task')).toBeTruthy());
    await screen.pressByTestIdAsync('document-share:subject:task');
    await act(async () => { screen.changeTextByTestId('document-return:words', 'The drop starts on step two.'); });
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('session.collaboration.discussion.reviewedAudience.unavailable')));
    expect(submit().props.disabled).toBe(true);
    expect(home.posts).toHaveLength(0);
    expect(copies()).toHaveLength(0);

    home.audienceFailure = undefined;
    await screen.pressByTestIdAsync('document-return:visible-to-retry');
    await waitForHomeGovernance(() => expect(submit().props.disabled).toBeFalsy());
    expect(screen.getTextContent()).toContain(t('session.collaboration.discussion.reviewedAudience.visibleTo', { who: 'Sarah and Mira' }));
    expect(home.posts).toHaveLength(0);
    await screen.unmount();
});

it.each([
    ['discussion_archived', () => t('session.collaboration.discussion.archivedNotice')],
    ['discussion_publication_read_only', () => t('errors.permissionDenied')],
] as const)('says why nothing can be posted there, without a Retry that can’t help (%s)', async (audienceFailure, why) => {
    const { home, screen, copies } = await openSheet([given], { audienceFailure });
    const submit = () => screen.find(node => node.props.testID === 'document-share-submit' && typeof node.props.onPress === 'function');
    await waitForHomeGovernance(() => expect(screen.findByTestId('document-share:subject:task')).toBeTruthy());
    await screen.pressByTestIdAsync('document-share:subject:task');
    await act(async () => { screen.changeTextByTestId('document-return:words', 'The drop starts on step two.'); });
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(why()));
    expect(screen.getTextContent()).not.toContain(t('session.collaboration.discussion.reviewedAudience.unavailable'));
    expect(screen.findByTestId('document-return:visible-to-retry')).toBeFalsy();
    expect(submit().props.disabled).toBe(true);
    expect(home.posts).toHaveLength(0);
    expect(copies()).toHaveLength(0);
    await screen.unmount();
});

it('returns to the Task’s owner when the others it is shared with can’t be suggested', async () => {
    const { home, screen, copies } = await openSheet([given], { audienceFailure: 'Task grants' });
    const submit = () => screen.find(node => node.props.testID === 'document-share-submit' && typeof node.props.onPress === 'function');
    await waitForHomeGovernance(() => expect(screen.findByTestId('document-share:subject:task')).toBeTruthy());
    await screen.pressByTestIdAsync('document-share:subject:task');
    await act(async () => { screen.changeTextByTestId('document-return:words', 'The drop starts on step two.'); });
    await waitForHomeGovernance(() => expect(submit().props.disabled).toBeFalsy());
    expect(screen.getTextContent()).toContain(t('session.collaboration.discussion.reviewedAudience.visibleTo', { who: 'Sarah and Mira' }));
    expect(screen.getTextContent()).toContain(t('sessionWork.cameBack.toTask.willRead', { names: 'Sarah', count: 1 }));
    await screen.pressByTestIdAsync('document-share-submit');
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('sessionWork.cameBack.toTask.done', { title: 'Checkout figures' })));
    expect(home.posts).toHaveLength(1);
    expect(copies()).toHaveLength(1);
    await screen.unmount();
});

it.each([['made by a Session', 'own-session'], ['written by hand', undefined]] as const)(
    'says that the Session stays private only for a version %s', async (_how, madeBy) => {
        const { screen } = await openSheet([given], { madeBy });
        await waitForHomeGovernance(() => expect(screen.findByTestId('document-share:subject:task')).toBeTruthy());
        await screen.pressByTestIdAsync('document-share:subject:task');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('sessionWork.cameBack.toTask.willRead', { names: 'Sarah and Mira', count: 2 })));
        expect(screen.getTextContent().includes(t('sessionWork.cameBack.toTask.sessionPrivate'))).toBe(madeBy !== undefined);
        await screen.unmount();
    });
