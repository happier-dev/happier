import { expect, it } from 'vitest';

import { TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol';
import { createActionExecutor, isHostAdmittedReviewedChildPolicyV1, readHostReviewedChildOperationV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { createProductionPluginInvocationServiceOwners } from '@/plugins/runtime/invocation/services/production';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { createTargetActionCurrentIntentAdapter } from '@/session/actions/approvals/targetActionCurrentIntent';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';

import { createDaemonExternalActionContributedApprovalReplay, createDaemonExternalActionContributedInvoker } from './createDaemonExternalActionContributedInvoker';
import { createExternalActionRuntime } from './externalActionRuntime.testkit';

it('keeps another contributed Action behind its own review when a person-approved Action is replayed', async () => {
    const approvalId = 'replay-grandchild-approval';
    const grandchild = { pluginId: 'acme.other', localId: 'grandchild' };
    const admittedArrivals: boolean[] = [];
    const services = createProductionPluginInvocationServiceOwners({
        invokeContributedAction: async () => { throw new Error('Unexpected direct dispatch'); },
        actionExecutor: createActionExecutor({
            ...createUnavailableActionTransportDeps(),
            // As in the committed bridge, a contributed child skips its own Ask only when
            // the issuer admitted this exact child.
            invokeContributedAction: async ({ action, input, context }) => {
                const childId = formatQualifiedPluginActionId(action);
                admittedArrivals.push(isHostAdmittedReviewedChildPolicyV1(
                    readHostReviewedChildOperationV1(context, childId, input), childId, input));
                return { ok: true, result: {} };
            },
        }),
    });
    const runtime = createExternalActionRuntime('global', 'acme.external',
        async context => { await context.services.actions.execute(grandchild, {}); },
        undefined, undefined, undefined, services, 'writesRemote');
    const acquireRuntimeRegistryLease = async (): Promise<PluginRuntimeRegistryLease> => ({
        registry: runtime, source: 'ephemeral', durableRevision: -1, release: async () => {},
    });
    let stored: TargetActionApprovalRequestV1 | null = null;
    const read = async () => stored;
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
    const executor = createActionExecutor({
        invokeContributedAction: createDaemonExternalActionContributedInvoker({ acquireRuntimeRegistryLease,
            requestCurrentIntent: createTargetActionCurrentIntentAdapter({
                create: async request => { stored = request; return { artifactId: approvalId }; }, read,
            }) }),
        approvalsGet: read, targetActionApprovalReplay: replay,
    });
    try {
        await expect(executor.execute('action.invoke', {
            action: { pluginId: 'acme.external', localId: 'inspect' }, input: {},
        }, {
            surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' },
            serverId: 'server-external', serverIdentityId: 'srv_home', runtimeAccountId: 'account-1',
            executionRunTargetMachineId: 'machine-local',
        })).resolves.toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: approvalId } });
        expect(admittedArrivals).toEqual([]);
        // The person approves the Action itself; its durable replay runs the handler.
        const result = await executor.execute('approval.request.decide', { artifactId: approvalId, decision: 'approve' }, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, runtimeAccountId: 'account-1',
        });
        const evidence = JSON.stringify({ result, execution: (await read())?.execution });
        // The grandchild is reached, and not as a reviewed child: it keeps its own review.
        expect(admittedArrivals, evidence).toEqual([false]);
    } finally {
        await runtime.dispose();
        await services.dispose();
    }
});
