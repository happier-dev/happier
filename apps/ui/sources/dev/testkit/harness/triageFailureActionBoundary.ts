import { onTestFinished } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { PluginClientActionContext } from '@happier-dev/plugin-sdk/actions';
import type { AccountKvEntry } from '@happier-dev/plugin-sdk/storage';
import { createPluginClientTestkit } from '@happier-dev/plugin-sdk/testing';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-triage/manifest';
import { activate } from '@happier-dev/plugins-triage/happier-plugin-ui/triage-mounted-ui-action-native';
import { getActionSpec, type ActionExecutorDeps } from '@happier-dev/protocol/actions';
import { PluginAccountStorageReadResponseV1Schema } from '@happier-dev/protocol/plugins/data/accountKvV1';
import { PluginActionContributionV2Schema } from '@happier-dev/protocol/plugins/actions/v2';
import { TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1 } from '../../../../../../packages/plugins/triage/src/settings/actions';
import type { HomeGovernanceHarness } from './homeGovernanceHarness';
import { createActionExecutorBoundaryFixture } from '../fixtures/actionExecutorBoundary';

export const TRIAGE_FAILURE_TEST_BINDING = { pluginId: PLUGIN_MANIFEST.id, action: 'native-failure/handle-v1' };

/** The invoking UI runs the registered Triage catalog Action against Account storage. */
export function answerTriageFailureCatalogForHome(
    homes: Pick<HomeGovernanceHarness, 'answer'>,
    serverId: string,
    entry: AccountKvEntry,
    respondAfter: PromiseLike<void>,
): string {
    const path = `/v1/account/plugin-storage/${encodeURIComponent(PLUGIN_MANIFEST.id)}`;
    homes.answer(serverId, `GET ${path}`, {
        body: PluginAccountStorageReadResponseV1Schema.parse({
            status: 'present',
            revision: 1,
            content: { t: 'plain', v: { v: 1, values: { [TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1]: entry } } },
        }),
        respondAfter,
    });
    return path;
}

/** Keep the declared client Action and its retained owner real beneath the realm transport. */
export function createTriageFailureActionBoundaryFixture(overrides: Partial<ActionExecutorDeps> = {},
    ui: Partial<PluginClientActionContext['ui']> = {}): ActionExecutorDeps {
    const boundary = createActionExecutorBoundaryFixture(overrides);
    if (!overrides.invokeContributedAction) return boundary;
    const rawDeclaration = PLUGIN_MANIFEST.contributes.actions?.find(action => action.id === TRIAGE_FAILURE_TEST_BINDING.action);
    const declaration = rawDeclaration ? PluginActionContributionV2Schema.parse(rawDeclaration) : undefined;
    if (declaration?.execution.target !== 'client') throw new Error('Missing native failure client Action');
    const client = createPluginClientTestkit({ manifest: PLUGIN_MANIFEST,
        target: { ...declaration.execution.client, platform: 'web' }, activate });
    let current = true;
    const retire = new Set<() => void>();
    const accountLifetime = {
        scope: { serverId: 'server-a', accountId: `failure-test-${crypto.randomUUID()}` },
        isCurrent: () => current,
        onRetire(listener: () => void) { retire.add(listener); return { dispose: () => { retire.delete(listener); } }; },
    };
    // The app graph behind this scope reaches the callers of the front door this fixture replaces. Loading it while the
    // replacement is still being built would hand those callers the original front door.
    let shared: Promise<PluginClientActionContext['ephemeralSharedScope']> | null = null;
    const readShared = () => shared ??= import('@/components/plugins/surfaces/pluginUiEphemeralSharedScope').then(owner =>
        owner.getPluginUiEphemeralSharedScope({ accountLifetime, pluginId: PLUGIN_MANIFEST.id,
            occurrenceId: 'client-action', pluginGenerationId: 'test-generation',
            artifactDigest: `sha256:${'a'.repeat(64)}`, isCurrent: () => current }));
    onTestFinished(async () => {
        current = false;
        for (const listener of retire) listener();
        await (await client).dispose();
    });
    return { ...boundary, invokeContributedAction: async request => {
        if (request.action.localId !== TRIAGE_FAILURE_TEST_BINDING.action) {
            if (!boundary.invokeContributedAction) throw new Error('Unexpected contributed Action');
            return boundary.invokeContributedAction(request);
        }
        const handler = (await client).registration('actions', declaration.id);
        if (!handler) throw new Error('Native failure client Action was not registered');
        // This fixture installs only the external UI/Action transport ports used by native failures.
        const context = { plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
            signal: request.signal ?? new AbortController().signal, ephemeralSharedScope: await readShared(),
            ui: { ...ui, context: async () => ({ accountScope: { serverId: request.context.serverId, accountId: request.context.expectedAccountId } }),
                executeAction: async (actionId: string, payload: Readonly<{ action: typeof request.action; input: unknown }>) => {
                    if (actionId === 'session.open') {
                        const { serverId, sessionId, presentation, tabId, destination } = getActionSpec('session.open').inputSchema.parse(payload);
                        if (!boundary.sessionOpen || !serverId || typeof sessionId !== 'string') {
                            throw new Error('Expected a Session open boundary and exact Session address');
                        }
                        return boundary.sessionOpen({ serverId, sessionId, presentation, tabId, destination }, request.context);
                    }
                    if (!boundary.invokeContributedAction) throw new Error('Unexpected contributed Action');
                    const answer = await boundary.invokeContributedAction({ ...request, action: payload.action, input: payload.input });
                    if (!answer.ok) throw new PluginError({ code: answer.errorCode ?? 'action_failed', message: answer.error,
                        details: { effectAttempted: answer.effectAttempted === true } });
                    return answer.result;
                },
            },
        } as unknown as PluginClientActionContext;
        return { ok: true, result: await handler(request.input as Parameters<typeof handler>[0], context) };
    } };
}

/** The native client realm stays real; nested Account Actions use the screen's Home transport. */
export function createTriageFailureFrontDoorForTest(
    original: typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor'),
    options: Readonly<{
        invoke?: NonNullable<ActionExecutorDeps['invokeContributedAction']>;
        ui?: Partial<PluginClientActionContext['ui']>;
    }> = {},
): typeof original.createFrontDoorActionExecute {
    return (...args) => {
        const real = original.createFrontDoorActionExecute(...args);
        let boundary: ActionExecutorDeps | null = null;
        const execute: typeof real = Object.assign(async (...[actionId, input, context]: Parameters<typeof real>) => {
            const invocation = input as { action?: { pluginId: string; localId: string }; input?: unknown } | undefined;
            if (actionId !== 'action.invoke' || invocation?.action?.pluginId !== TRIAGE_FAILURE_TEST_BINDING.pluginId
                || invocation.action.localId !== TRIAGE_FAILURE_TEST_BINDING.action) return real(actionId, input, context);
            if (!boundary) {
                boundary = createTriageFailureActionBoundaryFixture({ invokeContributedAction: options.invoke
                    ?? (request => real('action.invoke', { action: request.action, input: request.input }, request.context)) }, options.ui);
                onTestFinished(() => { boundary = null; });
            }
            return boundary.invokeContributedAction!({ action: invocation.action, input: invocation.input,
                context: context ?? {}, signal: context?.signal });
        }, { prepare: real.prepare, confirmed: real.confirmed });
        return execute;
    };
}
