import { expect, it } from 'vitest';

import { TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions';
import { ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEW_ARTIFACT_KIND_V1, ANALYTICS_VIEWS_PLUGIN_ID } from '@happier-dev/plugin-sdk/resources';

import { createProductionPluginInvocationServiceOwners } from '@/plugins/runtime/invocation/services/production';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { createTargetActionCurrentIntentAdapter } from '@/session/actions/approvals/targetActionCurrentIntent';

import { createDaemonExternalActionContributedApprovalReplay, createDaemonExternalActionContributedInvoker } from './createDaemonExternalActionContributedInvoker';
import { createExternalActionRuntime } from './externalActionRuntime.testkit';

it('creates an Analytics View from its approved development Action with the immediate plugin caller', async () => {
    const approvalId = 'analytics-view-create-approval';
    const artifactId = '801966f3-d5b5-48ed-ac17-4bdfb457dd53';
    const sourceCustody = { kind: 'development', registeredRootId: 'analytics-views-fixture' } as const;
    const source = { kind: 'database-query', savedQuery: { ownerAccountId: 'account-1', rowId: 'query', revision: 1 } };
    const presentation = { kind: 'table' };
    const title = 'Recent orders';
    const write = {
        header: { kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1, title },
        body: JSON.stringify({ v: 1, source, presentation }),
    };
    const writes: unknown[] = [];
    const callers: ActionExecutorContext['actionCaller'][] = [];
    const artifactExecutor = createActionExecutor({ artifactAction: async ({ input }) => {
        writes.push(input);
        return { artifactId, revision: { headerVersion: 1, bodyVersion: 1 } };
    } });
    const services = createProductionPluginInvocationServiceOwners({
        invokeContributedAction: async () => { throw new Error('Unexpected nested plugin Action'); },
        actionExecutor: {
            execute: async (id, input, context) => {
                callers.push(context?.actionCaller);
                return artifactExecutor.execute(id, input, context);
            },
        },
    });
    const runtime = createExternalActionRuntime('global', ANALYTICS_VIEWS_PLUGIN_ID,
        async context => { await context.services.actions.execute('artifact.create', write); },
        undefined, undefined, undefined, services, 'writesRemote', undefined,
        { localId: ANALYTICS_VIEW_ACTION_IDS.create, sourceCustody });
    const acquireRuntimeRegistryLease = async (): Promise<PluginRuntimeRegistryLease> => ({
        registry: runtime, source: 'ephemeral', durableRevision: -1, release: async () => {},
    });
    let stored: TargetActionApprovalRequestV1 | null = null;
    const read = async () => stored;
    const invoke = createDaemonExternalActionContributedInvoker({ acquireRuntimeRegistryLease,
        requestCurrentIntent: createTargetActionCurrentIntentAdapter({
            create: async request => { stored = request; return { artifactId: approvalId }; }, read,
        }),
    });
    const replay = createDaemonExternalActionContributedApprovalReplay({
        credentials: { token: 'fixture', encryption: null }, acquireRuntimeRegistryLease,
        isApprovalExecutionOriginCurrent: async () => true,
        targetActionApprovals: {
            targetActionApprovalsGet: read,
            targetActionApprovalsUpdate: async ({ request }) => {
                stored = TargetActionApprovalRequestV1Schema.parse(request);
                return { ok: true };
            },
        },
    });
    const executor = createActionExecutor({ invokeContributedAction: invoke, approvalsGet: read, targetActionApprovalReplay: replay });
    try {
        await expect(executor.execute('action.invoke', {
            action: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.create },
            input: { title, source, presentation },
        }, {
            surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' },
            serverId: 'server-external', serverIdentityId: 'srv_home', runtimeAccountId: 'account-1',
            executionRunTargetMachineId: 'machine-local',
        })).resolves.toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: approvalId } });
        expect(writes).toEqual([]);
        const result = await executor.execute('approval.request.decide', { artifactId: approvalId, decision: 'approve' }, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, runtimeAccountId: 'account-1',
        });
        const evidence = JSON.stringify({ result, execution: (await read())?.execution });
        expect(callers, evidence).toMatchObject([{
            kind: 'plugin', pluginId: ANALYTICS_VIEWS_PLUGIN_ID, contributionLocalId: ANALYTICS_VIEW_ACTION_IDS.create, sourceCustody,
        }]);
        expect(result, evidence).toMatchObject({ ok: true, result: { status: 'executed' } });
        expect(writes).toEqual([write]);
    } finally {
        await runtime.dispose();
        await services.dispose();
    }
});
