import { afterEach, expect, it, vi } from 'vitest';
import type { TaskPersonTopProps } from '@happier-dev/plugin-ui/components';
import { DiscussionPostRequestV1Schema } from '@happier-dev/protocol/discussions/api';
import { DiscussionSummaryV1Schema } from '@happier-dev/protocol/discussions/models';
import { TaskResourceMutateRequestV1Schema, type TaskResourceV1 } from '@happier-dev/protocol/todos/taskResourceV1';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';

import { discussionDraftFocusKey, readCurrentDiscussionComposer } from '@/components/discussions/useDiscussionDraft';
import { itemDiscussionDraftAddress, useItemDiscussion } from '@/components/discussions/useItemDiscussion';
import { installSessionPaneRuntimeTestHarness } from '@/components/sessions/panes/sessionPaneRuntimeTestHarness';
import { registerLocalDraftComposerFocus } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { waitForTestEvent } from '@/dev/testkit/hooks/waitForTestEvent';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { writeDiscussionSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';

import { t } from '@/text';

import { TaskPersonTop } from './TaskPersonTop';
import { useTaskPersonTop } from './useTaskPersonTop';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

// Vitest supplies the Metro loader while keeping the ordinary Action executor and HTTP paths.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
    return { ...original, createFrontDoorActionExecute: createFrontDoorActionExecuteForVitest(original) };
});

const accountId = 'account-a';
const submissions: string[] = [];
let answerRequest: ((url: URL, init?: RequestInit) => Response | null) | undefined;
const runtime = installSessionPaneRuntimeTestHarness({
    credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) },
    features: () => createRootLayoutFeaturesResponse({
        features: { sharing: { session: { enabled: true } }, sessions: { enabled: true, conversations: { enabled: true } } },
    }),
    async request(url, init) {
        const target = new URL(String(url));
        const response = answerRequest?.(target, init);
        if (response) return response;
        const { pathname } = target;
        if (pathname !== '/v1/discussions') return null;
        if ((init?.method ?? 'GET') !== 'GET') submissions.push(pathname);
        return Response.json({ discussions: [], nextCursor: null });
    },
});
afterEach(() => {
    submissions.length = 0;
    answerRequest = undefined;
    standardCleanup();
});

it('writes and focuses one mention in the existing Task Activity draft while waiting, without sending', async () => {
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const scope = lifetime.scope;
    const taskRef = { scope, ownerAccountId: scope.accountId, taskId: 'running-task' };
    const anchor = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskRef.taskId, taskRef.ownerAccountId) };
    const address = itemDiscussionDraftAddress(anchor);
    const props: TaskPersonTopProps = { taskRef, title: 'Running job', state: 'started', done: false,
        version: 1, responsible: scope.accountId, hasAgentClaim: false, canEdit: true, onFoot: vi.fn() };
    const hook = await renderHook((input: TaskPersonTopProps) => ({
        top: useTaskPersonTop(input),
        activity: useItemDiscussion(lifetime, anchor),
    }), { initialProps: props, wrapper: runtime.Wrapper });
    expect(hook.getCurrent().top.person).toBeNull();
    await hook.rerender({ ...props, ask: { to: 'colleague', by: scope.accountId, at: 1 } });
    await waitForTestEvent(hook.subscribe, () => expect(hook.getCurrent().activity.list?.status).toBe('ready'));
    expect(hook.getCurrent().top.person).toEqual({ kind: 'waiting', accountId: 'colleague' });
    expect(hook.getCurrent().top.agents).toEqual([]);
    expect(hook.getCurrent().top.agentId).toBeNull();

    const text = 'Please check the deploy first.';
    writeDiscussionSessionDraft({ scope, address, patch: { text, mentions: [] } });
    const focus = vi.fn(() => true);
    const unregister = registerLocalDraftComposerFocus(discussionDraftFocusKey(scope, address), {
        focusComposer: focus, isCurrent: () => lifetime.isCurrent(),
    });
    try {
        await act(async () => {
            hook.getCurrent().top.write();
            hook.getCurrent().top.write();
        });
        const draft = readCurrentDiscussionComposer(scope, address);
        expect(draft.text).toBe(text + ' ' + draft.mentions[0]?.tokenText);
        expect(draft.mentions).toHaveLength(1);
        expect(draft.mentions[0]).toMatchObject({ start: text.length + 1 });
        expect(focus).toHaveBeenCalled();
        expect(submissions).toEqual([]);
    } finally {
        unregister();
        await hook.unmount();
    }
});

it.each([
    { read: 'failed', respond: () => new Response(null, { status: 503 }), name: 'detailPages.approval.requester.anotherPerson' as const },
    { read: 'answered without them', respond: () => Response.json({ users: [] }), name: 'message.accountActorFormerMember' as const },
])('calls the person a former member only when the Home said so (read $read)', async ({ respond, name }) => {
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const { scope } = lifetime;
    let reads = 0;
    answerRequest = ({ pathname }) => {
        if (pathname !== '/v1/user/profiles') return null;
        reads += 1;
        return respond();
    };
    const screen = await renderScreen(<runtime.Wrapper><TaskPersonTop accountLifetime={lifetime}
        taskRef={{ scope, ownerAccountId: scope.accountId, taskId: `name-${name}` }} title="Review deploy" state="started" done={false} version={1}
        responsible="colleague" ask={{ to: 'colleague', by: scope.accountId, at: 1 }} hasAgentClaim={false} canEdit onFoot={() => {}} /></runtime.Wrapper>);
    await vi.waitFor(async () => {
        await act(async () => {});
        expect(reads).toBeGreaterThan(0);
        expect(screen.getTextContent()).toContain(t(name));
    });
    const other = name === 'message.accountActorFormerMember' ? 'detailPages.approval.requester.anotherPerson' : 'message.accountActorFormerMember';
    expect(screen.getTextContent()).not.toContain(t(other));
});

it('reuses the posted line ID when Take retries a newer Task version and gives a different Task its own ID', async () => {
    const scope = captureActiveServerAccountScopeLifetime()!.scope;
    const ownerAccountId = 'owner';
    const ask = { to: scope.accountId, by: ownerAccountId, at: 1 };
    const task = (taskId: string) => ({
        version: 1,
        content: { t: 'plain', v: { id: taskId, title: 'Review deploy', done: false,
            owner: scope.accountId, ask, createdAt: 1, updatedAt: 1 } } as TaskResourceV1['content'],
        discussion: DiscussionSummaryV1Schema.parse({
            id: `thread-${taskId}`, ownerAccountId, encryptionMode: 'plain', dataEncryptionKey: null, keyReadiness: true,
            anchor: { kind: 'task', entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, ownerAccountId) } },
            access: 'edit', creationLocalId: null, titleContent: { t: 'plain', v: { v: 1, title: 'Task discussion' } },
            latestMessage: { id: 'existing', localId: null, seq: 1, authorAccountId: ownerAccountId,
                accountActor: null, producerV1: null, createdAt: 1 },
            messageSeq: 1, lastReadSeq: 1, unreadCount: 0, unreadMentionCount: 0,
            recentAuthorAccountIds: [], archivedAt: null,
            capabilities: { postMessages: true, rename: false, archive: false, restore: false, askAgent: false,
                sendToSession: false, manageAccess: false, leave: false },
        }),
    });
    const tasks = new Map([['deploy', task('deploy')], ['other', task('other')]]);
    const posts: { taskId: string; localId: string }[] = [];
    const edits: { taskId: string; version: number }[] = [];
    answerRequest = ({ pathname, searchParams }, init) => {
        if (pathname === '/v1/discussions' && searchParams.has('anchorTask')) {
            const { entryId } = JSON.parse(searchParams.get('anchorTask')!);
            const summary = tasks.get(entryId)?.discussion;
            return Response.json({ discussions: summary ? [summary] : [], nextCursor: null });
        }
        for (const [taskId, current] of tasks) {
            const thread = `/v1/discussions/${current.discussion.id}`;
            if (pathname === thread) return Response.json({ discussion: current.discussion });
            if (pathname === `${thread}/messages`) {
                if (init?.method !== 'POST') return Response.json({ messages: [], hasMoreOlder: false, messageSeq: 1 });
                const post = DiscussionPostRequestV1Schema.parse(JSON.parse(String(init.body)));
                posts.push({ taskId, localId: post.localId });
                // A concurrent edit lands after this line was posted, before Take reads the Task.
                if (posts.length === 1) current.version++;
                return Response.json({ message: { id: post.localId, discussionId: current.discussion.id, localId: post.localId,
                    seq: 2, authorAccountId: scope.accountId, accountActor: null, producerV1: null,
                    content: post.content, mentionedAccountIds: post.mentionedAccountIds, createdAt: 2 }, messageSeq: 2 });
            }
            if (pathname === `/v1/tasks/${ownerAccountId}/${taskId}`) {
                if (init?.method === 'PUT') {
                    const edit = TaskResourceMutateRequestV1Schema.parse(JSON.parse(String(init.body)));
                    edits.push({ taskId, version: edit.expectedVersion });
                    expect(edit.ask).toEqual({ kind: 'taken', accountId: ownerAccountId });
                    expect(edit.expectedVersion).toBe(current.version);
                    if (edit.content.t !== 'plain') throw new Error('Expected a plain Task');
                    current.content = edit.content;
                    current.version++;
                }
                return Response.json({ ownerAccountId, taskId, version: current.version, content: current.content,
                    access: 'edit', encryptionMode: 'plain', encryptedDataKey: null });
            }
        }
        return null;
    };
    const props: TaskPersonTopProps = { taskRef: { scope, ownerAccountId, taskId: 'deploy' },
        ask, title: 'Review deploy', state: 'backlog', done: false, version: 1, responsible: scope.accountId,
        hasAgentClaim: false, canEdit: true, onFoot: vi.fn() };
    const hook = await renderHook(useTaskPersonTop, { initialProps: props, wrapper: runtime.Wrapper });
    const take = async () => {
        const input = { by: 'hand', line: 'I can run the checks.' } as const;
        let result: Awaited<ReturnType<ReturnType<typeof useTaskPersonTop>['take']>> | undefined;
        await act(async () => { result = await hook.getCurrent().take(input); });
        return result;
    };
    try {
        expect(await take()).toMatchObject({ ok: false, errorCode: 'task_version_conflict' });
        expect(posts).toHaveLength(1);
        expect(edits).toEqual([]);
        await hook.rerender({ ...props, version: 2 });
        expect(await take()).toMatchObject({ status: 'applied', todo: { version: 3 } });
        expect(edits).toEqual([{ taskId: 'deploy', version: 2 }]);
        expect(posts).toEqual([posts[0], posts[0]]);

        await hook.rerender({ ...props, taskRef: { ...props.taskRef, taskId: 'other' } });
        expect(await take()).toMatchObject({ status: 'applied' });
        expect(posts.at(-1)).toMatchObject({ taskId: 'other' });
        expect(posts.at(-1)?.localId).not.toBe(posts[0]?.localId);
    } finally {
        await hook.unmount();
    }
});
