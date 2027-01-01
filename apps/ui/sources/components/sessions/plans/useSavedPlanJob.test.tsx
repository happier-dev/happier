import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { buildWorkBoardItemKeyV1, type BoardItemRefV1 } from '@happier-dev/protocol/boards/workBoardV1';
import type { PluginWorkItemV1 } from '@happier-dev/protocol/plugins/contributions/workItems';
import { buildTriageEntryRouteSegmentV1 } from '@happier-dev/triage-protocol/v1';

import { PresentedSessionTaskItemsContext, type PresentedSessionTaskItems } from '@/components/sessions/work/sessionWorkTaskItems';
import { renderHook, standardCleanup } from '@/dev/testkit';

import { useSavedPlanJob } from './useSavedPlanJob';

afterEach(standardCleanup);

it('reads tracked and untracked saved jobs from the same existing Work subscription', async () => {
    const scope = { accountId: 'owner', serverId: 'home' };
    const account = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const ref = (id: string): BoardItemRefV1 => ({ kind: 'task', qualifiedId: { serverId: scope.serverId, id }, pluginId: 'happier.triage' });
    const destination = {
        source: { pluginId: 'happier.linear', localId: 'issues' }, kindId: 'issue',
        sourceInstanceId: '199bcf49-ad27-419a-9954-7a2c661b313d',
    };
    const issueId = buildTriageEntryRouteSegmentV1({
        source: destination.source, kindId: destination.kindId, collisionScope: 'workspace', entryId: 'opaque',
    });
    const workTask = (id: string, title: string, facts: Partial<NonNullable<PluginWorkItemV1['task']>> = {}): PluginWorkItemV1 => ({
        title, category: null, linkedSessions: [],
        task: { address: { ownerAccountId: scope.accountId, taskId: id }, ...facts },
    });
    const rows = new Map<string, PluginWorkItemV1>([
        ['ordinary', workTask('ordinary', 'Untracked job', { group: true })],
        ['ordinary-part', workTask('ordinary-part', 'Ordinary part', { parent: { itemId: 'ordinary', title: 'Untracked job' } })],
        ['tracked', workTask('tracked', 'Tracked job', {
            group: true, sourceItemId: issueId, creationIntent: 'tracker_copy', savedPlanJobTaskId: 'tracked',
            trackerCopyAttempt: { ...destination, id: '39b209ca-cb55-4619-b89b-da329c057ad6' },
        })],
        ['tracked-part', {
            ...workTask('tracked-part', 'Tracked part', {
                state: 'completed', savedPlanJobTaskId: 'tracked',
                trackerCopyAttempt: { ...destination, id: 'f04b0748-cc47-4a2d-b5a3-030b12300fd7' },
                parent: { itemId: 'tracked', title: 'Tracked job' },
            }),
            categoryLabel: 'Done', page: { pageId: 'tasks', subPath: 'selected-task' },
        }],
        ['local', workTask('local', 'Never-sent plan part', { savedPlanJobTaskId: 'tracked', parent: { itemId: 'tracked', title: 'Tracked job' } })],
        ['manual', workTask('manual', 'Hand-added part', { parent: { itemId: 'tracked', title: 'Tracked job' } })],
        [issueId, { title: 'Outside job', category: null, linkedSessions: [], source: { tracker: 'Linear', designation: 'SHOP-44', url: 'https://linear.app/happier/issue/SHOP-44' } }],
    ]);
    const refs = [...rows.keys()].map(ref);
    const value: PresentedSessionTaskItems = {
        sessionId: 'chat', scope, links: [],
        items: { refs, linkedRefs: refs, items: new Map(refs.map(row => [buildWorkBoardItemKeyV1(row), rows.get(row.qualifiedId.id)!])),
            complete: true, settled: true },
    };
    const trackerPress = { press: null, send: vi.fn() };
    const { getCurrent, rerender } = await renderHook(
        (jobTaskId: string) => useSavedPlanJob({ sessionId: 'chat', account, jobTaskId, trackerPress }),
        {
            initialProps: 'ordinary',
            wrapper: ({ children }) => <PresentedSessionTaskItemsContext.Provider value={value}>{children}</PresentedSessionTaskItemsContext.Provider>,
        },
    );
    expect(getCurrent()).toMatchObject({
        job: { taskId: 'ordinary', title: 'Untracked job', issue: undefined },
        parts: [{ taskId: 'ordinary-part', title: 'Ordinary part', issue: undefined }],
        tracker: undefined,
    });
    const tracked = await rerender('tracked');
    expect(tracked).toMatchObject({
        job: { taskId: 'tracked', title: 'Tracked job', issue: { kind: 'made', number: 'SHOP-44' } },
        parts: [{ taskId: 'tracked-part', title: 'Tracked part', workState: 'done', statusLine: 'Done',
            href: expect.stringContaining('/tasks/selected-task'), issue: { kind: 'unknown' } },
        { taskId: 'local', title: 'Never-sent plan part', issue: undefined },
        { taskId: 'manual', title: 'Hand-added part', issue: undefined }],
        tracker: { place: 'Linear', pluginId: 'happier.linear', total: 3, made: 1, news: [{ kind: 'unknown', titles: ['Tracked part'], url: 'https://linear.app/happier/issue/SHOP-44' }] },
    });
    expect(tracked?.tracker?.news?.[0]).not.toEqual(expect.objectContaining({ onSend: expect.any(Function) }));
});
