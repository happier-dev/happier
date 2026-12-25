import { describe, expect, it } from 'vitest';
import { createActionExecutor} from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { createHomeHubArtifactPortV1, type HomeHubLayoutValue } from '@happier-dev/protocol/home';
import type { WorkBoardArtifactRevisionV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { createWidgetActionInputResolverV1 } from '@happier-dev/protocol/widgets';
import { createWorkBoardArtifactBoundary } from '@/dev/testkit/harness/workBoardArtifactBoundary';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { createHomeHubAccountStore } from './homeHubAccountStore';
import { executeHomeHubLayoutIntent } from './homeHubActionWriter';
import { createActionApprovalContinuationObserver } from '@/components/approvals/actionApprovalContinuation';

// The ACK/recovery cases run under the user's persisted waiver, not an unwired
// policy hook that must fail closed before reaching the Artifact transport.
const actionsSettings = normalizeActionsSettingsV1({ v: 1,
    approvalWaivedSurfaces: { 'widgets.item.size.set': ['ui'] },
});

function mountHomeLayout(boundary: ReturnType<typeof createWorkBoardArtifactBoundary>, accountId: string) {
    const transport = boundary.forAccount(accountId);
    const owner = createHomeHubArtifactPortV1(transport, { accountId });
    let accept: ((layout: HomeHubLayoutValue, revision: WorkBoardArtifactRevisionV1) => void) | undefined;
    const actionOwner = createHomeHubArtifactPortV1(transport, {
        accountId,
        onLayout: (layout, revision) => { if (revision) accept?.(layout, revision); },
    });
    function mount(execute: Parameters<typeof createHomeHubAccountStore>[0]['execute']) {
        const store = createHomeHubAccountStore({ accountId, transport, isCurrent: () => true, execute });
        accept = store.acceptArtifactLayout;
        return store;
    }
    return { owner, actionOwner, mount };
}

describe('Home mounted size Action adapter', () => {
    it('uses the universal Action and retains a failed size for retry before reconciling the committed layout', async () => {
        const boundary = createWorkBoardArtifactBoundary({ v: 1, boards: [] });
        const scope = { serverId: 'home', accountId: 'one' };
        const { owner, actionOwner, mount } = mountHomeLayout(boundary, scope.accountId);
        await owner.apply({ kind: 'widget_add', instance: { v: 1, id: 'checks', definition: { kind: 'installed',
            surface: { pluginId: 'acme.checks', localId: 'summary' } }, bindings: {} } });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({ homeHubArtifacts: actionOwner, widgetAccountScope: () => scope,
            widgetInputs: createWidgetActionInputResolverV1({ readDescriptor: async () => ({
                sizeDeclaration: { sizes: ['medium', 'tall'], defaultSize: 'medium' }, inputs: { fields: [] },
                inputSchema: { type: 'object', additionalProperties: false } }), readContext: async () => ({}),
                readViewerValues: async () => ({ values: {} }), validateValue: async () => ({ status: 'valid' }), resolveOptions: async () => [] }),
        }));
        const requests: string[] = [];
        // This observer delegates every request to the real executor; only Artifact I/O is simulated.
        const execute: typeof executor.execute = (id, args, context) => {
            requests.push(id);
            return executor.execute(id, args, { ...context, actionsSettings });
        };
        const store = mount(intent => executeHomeHubLayoutIntent({ intent, scope, execute,
            onApprovalPending: createActionApprovalContinuationObserver({ onExecuted: () => {} }).requestApproval }));
        await store.refresh();
        const previous = store.getSnapshot().layout;
        const intent = { kind: 'widget_size', instanceId: 'checks', size: 'tall' } as const;
        boundary.offline(true);
        await store.dispatch(intent);
        expect(store.getSnapshot()).toMatchObject({ status: 'error', failedIntent: intent, layout: previous });
        boundary.offline(false);
        await store.retry();
        expect(requests).toEqual(['widgets.item.size.set', 'widgets.item.size.set']);
        expect(store.getSnapshot()).toMatchObject({ status: 'ready', layout: { items: expect.arrayContaining([{ kind: 'widget', instance: expect.objectContaining({ id: 'checks' }), size: 'tall' }]) } });
        expect(store.getSnapshot().failedIntent).toBeUndefined();
        expect(store.getSnapshot().layout).toEqual(await owner.read());
    });
    it('keeps the child refusal from the shared group Action and preserves the acknowledged Home layout', async () => {
        const boundary = createWorkBoardArtifactBoundary({ v: 1, boards: [] });
        const scope = { serverId: 'home', accountId: 'one' };
        const { owner, actionOwner, mount } = mountHomeLayout(boundary, scope.accountId);
        await owner.apply({ kind: 'widget_add', instance: { v: 1, id: 'daily', definition: { kind: 'installed',
            surface: { pluginId: 'acme.usage', localId: 'daily' } }, bindings: { period: { kind: 'context', slot: 'period' } } } });
        await owner.apply({ kind: 'group_create', groupId: 'summary', instanceIds: ['daily'] });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({ homeHubArtifacts: actionOwner, widgetAccountScope: () => scope,
            widgetInputs: createWidgetActionInputResolverV1({
                readDescriptor: async () => ({
                    inputs: { fields: [{ path: 'period', title: 'Period', widget: 'text', contextMode: 'follow' }] },
                    inputSchema: { type: 'object', properties: { period: { type: 'string', enum: ['Today'] } } },
                }), readContext: async () => ({}),
                readViewerValues: async () => ({ values: {} }), validateValue: async () => ({ status: 'valid' }),
                resolveOptions: async () => [],
            }),
        }));
        const settings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'widgets.group.inputs.set': ['ui'] } });
        const store = mount(intent => executeHomeHubLayoutIntent({ scope, intent,
            execute: (id, args, ctx) => executor.execute(id, args, { ...ctx, actionsSettings: settings }), onApprovalPending: () => {} }));
        await store.refresh();
        const save = (period: string) => store.dispatch({ kind: 'group_inputs', instanceId: 'summary',
            bindings: { period: { kind: 'value', value: period } } }, { rethrow: true });
        await save('Today');
        const acknowledged = store.getSnapshot().layout;
        await expect(save('Yesterday')).rejects.toMatchObject({ code: 'widget_inputs_invalid', details: { blockingChildId: 'daily' } });
        expect(await owner.read()).toEqual(acknowledged);
    });

    it('changes a Home copy\u2019s network access through the universal network Action, not a Home layout update', async () => {
        const boundary = createWorkBoardArtifactBoundary({ v: 1, boards: [] });
        const scope = { serverId: 'home', accountId: 'one' };
        const { owner, actionOwner, mount } = mountHomeLayout(boundary, scope.accountId);
        await owner.apply({ kind: 'widget_add', instance: { v: 1, id: 'status', definition: { kind: 'artifact', artifactId: 'status-page' }, bindings: {} } });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({ homeHubArtifacts: actionOwner, widgetAccountScope: () => scope }));
        const requests: string[] = [];
        const settings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'widgets.item.network.set': ['ui'] } });
        const execute: typeof executor.execute = (id, args, context) => {
            requests.push(id);
            return executor.execute(id, args, { ...context, actionsSettings: settings });
        };
        const store = mount(intent => executeHomeHubLayoutIntent({ intent, scope, execute,
            onApprovalPending: createActionApprovalContinuationObserver({ onExecuted: () => {} }).requestApproval }));
        await store.refresh();
        await store.dispatch({ kind: 'network', instanceId: 'status', network: { networkOrigins: ['https://status.example.com'] } }, { rethrow: true });
        expect(requests).toEqual(['widgets.item.network.set']);
        const status = (await owner.read()).items.find(item => item.kind === 'widget' && item.instance.id === 'status');
        expect(status?.kind === 'widget' ? status.instance.networkOverride : null).toEqual({ networkOrigins: ['https://status.example.com'] });
        expect(store.getSnapshot().layout).toEqual(await owner.read());
    });
});
