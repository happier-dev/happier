import { PluginUiHostReadReferenceV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { WorkflowInvocationListResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { afterEach, expect, it, vi } from 'vitest';

import { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storageStore';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

import { getAccountPluginHostReadEntry } from './accountPluginHostReadResources';

const { sendAction } = vi.hoisted(() => ({ sendAction: vi.fn() }));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', () => ({ createFrontDoorActionExecute: () => sendAction }));

afterEach(() => { sendAction.mockReset(); });

it('only reads the demanded Run and opens one new committed result per push', async () => {
    const runId = '1283b2cc-47fb-4324-b19a-3053514b5001';
    const invocationId = 'c0dd63be-eb6b-47b6-9c75-4f1439f529ac';
    const at = '2026-12-01T10:00:00Z';
    const serverId = 'workflow-test-home';
    const previous = storage.getState();
    const applied = getAppliedActiveServerSnapshot();
    const available = isAppliedActiveServerRuntimeAvailable();
    const reference = PluginUiHostReadReferenceV1Schema.safeParse({ hostRead: 'workflow.run.invocations.list', input: { runId, includeContent: true } });
    expect(reference.success).toBe(true);
    if (!reference.success) return;

    publishAppliedActiveServerSnapshot({ serverId, serverUrl: 'https://workflow-host-read.test', generation: 1 });
    storage.setState({ profileScope: { serverId, accountId: 'requester' } });
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the applied Account to have a lifetime');
    let unsubscribe: (() => void) | undefined;
    try {
        function committedVariant(id: string, ordinal: number, artifactId: string) {
            const index = { id, runId, parentRecordId: null, memberOrdinal: String(ordinal), sequence: String(ordinal), attempt: '0',
                lifecycle: 'completed', contentRevision: '1', createdAt: at, updatedAt: at };
            const result = { variant: { serverId, artifactId, revision: { headerVersion: 1, bodyVersion: 1 } }, frameIds: ['hero'] };
            const progress = { kind: 'happier.workflow-progress.v1', blockKind: 'action',
                invocationPath: { blockId: 'variant', scope: [{ kind: 'iteration', blockId: 'variants', index: ordinal }] },
                attempt: '0', logicalInvocationRecordId: id, result };
            return { index, progress };
        }
        const first = committedVariant(invocationId, 0, 'committed-during-open');
        const second = committedVariant('636c27c2-c528-45b5-a3d5-fd9c6381ca0a', 1, 'committed-during-watch');
        let page = WorkflowInvocationListResultV1Schema.parse({ parentRevision: 1, invocations: [], invocationDetails: [] });
        sendAction.mockImplementation(async () => ({ ok: true, result: page }));
        const entry = getAccountPluginHostReadEntry(lifetime, reference.data);
        expect(entry).toBeDefined();
        if (!entry) return;
        const assertVariants = (parentRevision: number, ...variants: Array<typeof first>) => {
            const bytes = entry.getSnapshot().value?.bytes;
            const result = bytes && JSON.parse(new TextDecoder().decode(bytes));
            expect(result).toMatchObject({ parentRevision, invocationDetails: variants.map(({ progress }) => ({ progress: { result: progress.result } })) });
        };
        expect(sendAction).toHaveBeenCalledTimes(0);
        unsubscribe = entry.subscribe(() => undefined, true);
        expect(entry.getSnapshot().subscription).toBe('establishing');
        // The Home commits while the watch is still opening. Its live baseline must see this result.
        page = WorkflowInvocationListResultV1Schema.parse({ parentRevision: 2, invocations: [first.index],
            invocationDetails: [{ ...first, parentRevision: 2 }] });
        publishHomeAccountChange(serverId, [`workflow-run:${runId}`]);
        await vi.waitFor(() => {
            expect(entry.getSnapshot()).toMatchObject({ subscription: 'live', pending: 'idle' });
            assertVariants(2, first);
        });
        expect(sendAction).toHaveBeenCalledTimes(1);
        expect(sendAction.mock.calls[0]?.slice(0, 2)).toEqual([
            'workflow.run.invocations.list', { runId, includeContent: true, knownContentRevisions: {} },
        ]);

        page = WorkflowInvocationListResultV1Schema.parse({ parentRevision: 3, invocations: [first.index, second.index],
            invocationDetails: [{ ...second, parentRevision: 3 }] });
        publishHomeAccountChange(serverId, ['workflow-run:unrelated']);
        publishHomeAccountChange('another-home', [`workflow-run:${runId}`]);
        expect(sendAction).toHaveBeenCalledTimes(1);
        publishHomeAccountChange(serverId, [`workflow-run:${runId}`]);
        await vi.waitFor(() => assertVariants(3, first, second));
        expect(sendAction).toHaveBeenCalledTimes(2);
        unsubscribe();
        unsubscribe = undefined;
        publishHomeAccountChange(serverId, [`workflow-run:${runId}`]);
        await Promise.resolve();
        expect(sendAction).toHaveBeenCalledTimes(2);
    } finally {
        unsubscribe?.();
        retireActiveServerAccountScopeLifetime();
        storage.setState(previous);
        publishAppliedActiveServerSnapshot(applied, available);
    }
});
